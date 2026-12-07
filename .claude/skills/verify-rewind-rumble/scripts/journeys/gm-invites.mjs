// Journey: GM Studio roster & personalized invite generation (/gm/studio on the GM port).
import { Proof, gmUrl, http, openBrowser, overview, readDataJson, submitUrl } from "../lib.mjs";

const NAME = "Verify Vera";
const NICK = "Vee";
// A permanent tunnel host beats every Quick Tunnel (DER-71 priority 1).
const TUNNEL_INPUT = "rr-verify.example.com/";
const TUNNEL_BASE = "https://rr-verify.example.com";
// A hand-saved temporary Quick Tunnel URL (DER-71 priority 3: no supervised tunnel runs in verify).
const QUICK_TUNNEL_INPUT = "rr-verify-example.trycloudflare.com";
const QUICK_TUNNEL_BASE = "https://rr-verify-example.trycloudflare.com";

export default async function gmInvites(s) {
  const proof = new Proof(s, "gm-invites");
  const before = await overview(s);
  proof.check("precondition: fresh run (empty roster)", before.members.length === 0, `${before.members.length} members`);
  const { page, context, close } = await openBrowser(proof);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: gmUrl(s) });
  const row = () => page.locator(".rr-roster-row", { hasText: NAME });
  const status = (text) => page.getByRole("status").filter({ hasText: text });
  const rosterHeading = (n) => page.getByRole("heading", { name: `👪 Family roster (${n})` });
  let token1 = null;
  let token2 = null;

  try {
    await proof.step("open GM Studio", async () => {
      await page.goto(gmUrl(s, "/gm/studio"));
      await page.getByRole("navigation", { name: "GM Studio sections" }).waitFor();
      await page.getByText("🔐 Localhost only").waitFor();
      proof.check("GM Studio loads on the GM port with live backend (no Demo ribbon)", (await page.getByText("Demo Mode").count()) === 0);
      await proof.capture("studio-empty");
    });

    await proof.step("load demo family", async () => {
      await page.getByRole("button", { name: /Load Demo Family/ }).click();
      await status("Demo family loaded").waitFor();
      await rosterHeading(8).waitFor();
      const o = await overview(s);
      proof.check("demo family seeded: 8 members, 8 invites", o.members.length === 8 && o.invites.length === 8, `${o.members.length}/${o.invites.length}`);
      await proof.capture("demo-loaded");
    });

    await proof.step("demo reload asks for confirmation and keeps roster on decline", async () => {
      await page.getByText(/Roster active · 8 players/).waitFor();
      await page.getByRole("button", { name: /Load Demo Family/ }).click();
      const g = page.getByRole("group", { name: "Replace roster with the demo family" });
      await g.waitFor();
      proof.check("reseed asks for inline confirmation with no raw force=true error", (await page.getByText(/force=true/).count()) === 0);
      await g.getByRole("button", { name: "Keep my roster" }).click();
      proof.check("roster unchanged after declining reseed", (await overview(s)).members.length === 8);
    });

    await proof.step("add member", async () => {
      await page.getByLabel("Name", { exact: false }).first().fill(NAME);
      await page.getByPlaceholder("Nana").fill(NICK);
      await page.getByRole("button", { name: "Add & Create Invite" }).click();
      await status(`Added ${NAME}! Their personal link is ready.`).waitFor();
      await rosterHeading(9).waitFor();
      const link = (await row().locator("code.rr-link-preview").innerText()).trim();
      const m = link.match(new RegExp(`^http://127\\.0\\.0\\.1:${s.submitPort}/submit\\?invite=([A-Za-z0-9_-]{43})$`));
      proof.check("invite link targets this run's submit port with a 43-char token", !!m, link);
      token1 = m?.[1] ?? null;
      const invites = readDataJson(s, "invites.json") ?? [];
      const rec = invites.find((i) => i.token === token1);
      proof.check("invites.json on disk holds the token for the new member", rec?.memberName === NAME, rec ? { memberId: rec.memberId, revoked: rec.revoked } : "missing");
      const sess = await http(submitUrl(s, `/api/submit/${token1}/session`));
      proof.check("token opens a submit session for that member", sess.status === 200 && sess.json?.member?.name === NAME, `HTTP ${sess.status}`);
      await proof.capture("member-added", page.getByRole("region", { name: "Family roster" }));
    });

    await proof.step("copy text message", async () => {
      await row().getByRole("button", { name: /Copy Text Message/ }).click();
      await status("Text message copied! 📋").waitFor();
      const clip = await page.evaluate(() => navigator.clipboard.readText());
      const link = submitUrl(s, `/submit?invite=${token1}`);
      proof.check(
        "clipboard holds the personalized invite text",
        clip === `Hey ${NAME}! Tap your personal link to drop 2026 photos & make your toy avatar for Rewind Rumble: ${link}`,
        clip,
      );
    });

    await proof.step("rotate token", async () => {
      await row().getByRole("button", { name: /Rotate Token/ }).click();
      await row().getByText("Old link stops working.").waitFor();
      await row().getByRole("button", { name: "Yes, new link" }).click();
      await status(`New link made for ${NAME}. Send it to them!`).waitFor();
      const link = (await row().locator("code.rr-link-preview").innerText()).trim();
      token2 = link.split("invite=")[1];
      proof.check("rotated link has a different token", token2 && token2 !== token1, `${token1?.slice(0, 6)}… → ${token2?.slice(0, 6)}…`);
      const oldS = await http(submitUrl(s, `/api/submit/${token1}/session`));
      const newS = await http(submitUrl(s, `/api/submit/${token2}/session`));
      proof.check("old token is dead (404), new token works (200)", oldS.status === 404 && newS.status === 200, `${oldS.status}/${newS.status}`);
      await proof.capture("token-rotated", page.getByRole("region", { name: "Family roster" }));
    });

    await proof.step("tunnel URL switches invite links to HTTPS (Quick Tunnel, then permanent)", async () => {
      await page.getByLabel(/Tunnel base URL/).fill(QUICK_TUNNEL_INPUT);
      await page.getByRole("button", { name: "Save URL" }).click();
      await status("Tunnel URL saved — invite links now use it.").waitFor();
      await page.getByText(/Links use: 🌐 Temporary Quick Tunnel — update if you restart cloudflared/).waitFor();
      const quick = (await row().locator("code.rr-link-preview").innerText()).trim();
      proof.check("a hand-saved trycloudflare.com URL is accepted as a temporary invite base", quick === `${QUICK_TUNNEL_BASE}/submit?invite=${token2}`, quick);
      proof.check("settings.json stores the Quick Tunnel URL", readDataJson(s, "settings.json")?.tunnelSubmitBaseUrl === QUICK_TUNNEL_BASE);
      await page.getByLabel(/Tunnel base URL/).fill(TUNNEL_INPUT);
      await page.getByRole("button", { name: "Save URL" }).click();
      await status("Tunnel URL saved — invite links now use it.").waitFor();
      await page.getByText(`Links use: 🔒 Permanent HTTPS tunnel — ${TUNNEL_BASE}`).waitFor();
      const link = (await row().locator("code.rr-link-preview").innerText()).trim();
      proof.check("invite link uses the normalized tunnel base", link === `${TUNNEL_BASE}/submit?invite=${token2}`, link);
      proof.check("settings.json stores tunnelSubmitBaseUrl", readDataJson(s, "settings.json")?.tunnelSubmitBaseUrl === TUNNEL_BASE);
      await proof.capture("tunnel-links");
      await page.getByLabel(/Tunnel base URL/).fill("");
      await page.getByRole("button", { name: "Save URL" }).click();
      await status("Tunnel URL cleared — invite links use your live Quick Tunnel when it's running.").waitFor();
      const lan = (await row().locator("code.rr-link-preview").innerText()).trim();
      proof.check("clearing the tunnel restores LAN links", lan === submitUrl(s, `/submit?invite=${token2}`), lan);
      // Verify binds the submit port on 127.0.0.1: GM Studio must say phones can't open that.
      await page.getByText("⚠️ This PC only — start Quick Tunnel or enter a tunnel URL so phones can open it", { exact: false }).waitFor();
      proof.check("a loopback LAN base is flagged as this-PC-only", true);
      proof.check("settings.json tunnelSubmitBaseUrl cleared", !readDataJson(s, "settings.json")?.tunnelSubmitBaseUrl);
    });

    await proof.step("remove member", async () => {
      await row().getByRole("button", { name: /Remove/ }).click();
      await row().getByRole("button", { name: "Yes, remove" }).click();
      await status(`${NAME} removed.`).waitFor();
      await rosterHeading(8).waitFor();
      const gone = await http(submitUrl(s, `/api/submit/${token2}/session`));
      proof.check("removed member's invite stops working (404)", gone.status === 404, `HTTP ${gone.status}`);
      await proof.capture("member-removed");
    });
  } finally {
    await close();
  }
  return proof.finish();
}
