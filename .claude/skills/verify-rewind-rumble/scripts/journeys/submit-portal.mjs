// Journey: blind-drop pre-submission portal (/submit?invite=<token> on the SUBMIT port).
import fs from "node:fs";
import path from "node:path";
import { EXIF_MARKER, Proof, http, openBrowser, overview, pickFile, readDataJson, renderImage, setupMember, submitUrl, withExif } from "../lib.mjs";

const CAPTION = "rr-verify pumpkin showdown";
const TRIVIA = "Which beach was this?";
const QUOTE = "rr-verify: I don't need GPS, I have instincts.";

export default async function submitPortal(s) {
  const proof = new Proof(s, "submit-portal");
  const stamp = Date.now().toString(36);
  const me = await setupMember(s, `Portal Pat ${stamp}`, "Pat");
  const other = await setupMember(s, `Other Olive ${stamp}`, "");
  proof.note(`setup: members "${me.member.name}" and "${other.member.name}" created via GM API`);
  const { page, close } = await openBrowser(proof);
  const status = (text) => page.getByRole("status").filter({ hasText: text });
  let item = null;

  try {
    await proof.step("bad links show friendly errors", async () => {
      await page.goto(submitUrl(s, "/submit"));
      await page.getByRole("heading", { name: "Oops — this link is missing a piece" }).waitFor();
      await page.goto(submitUrl(s, "/submit?invite=not-a-real-token"));
      await page.getByRole("heading", { name: "This link doesn't open anymore" }).waitFor();
      proof.check("missing and unknown invite tokens show the two friendly error screens", true);
      await proof.capture("invalid-link");
    });

    await proof.step("open personal portal", async () => {
      await page.goto(submitUrl(s, `/submit?invite=${me.token}`));
      await page.getByRole("heading", { name: /Hey Pat! 👋 Ready to drop your 2026 moments/ }).waitFor();
      proof.check("portal greets the invited member by nickname on the submit port", true, page.url());
      await proof.capture("portal-welcome");
    });

    await proof.step("drop a photo with caption + trivia", async () => {
      await page.getByRole("navigation", { name: "Steps" }).getByRole("button", { name: /Drop Photos & Videos/ }).click();
      const jpeg = withExif(await renderImage(page, "beach", "image/jpeg"));
      proof.check("fixture JPEG carries an EXIF GPS marker before upload", jpeg.includes(Buffer.from(EXIF_MARKER)));
      fs.writeFileSync(proof.file("fixture-upload.jpg"), jpeg);
      await pickFile(page, page.getByRole("button", { name: /Add Photos & Videos/ }), { name: "verify-beach.jpg", mimeType: "image/jpeg", buffer: jpeg });
      const staged = page.getByRole("region", { name: "Ready to drop" });
      await staged.getByRole("heading", { name: "Ready to drop (1)" }).waitFor();
      const date = staged.getByLabel("📅 When in 2026?");
      proof.check("date defaults to 2026", /^2026-\d{2}-\d{2}$/.test(await date.inputValue()));
      await date.fill("2026-05-19");
      proof.check("player can edit the date", await date.inputValue() === "2026-05-19");
      await staged.getByLabel(/What's happening here/).fill(CAPTION);
      await staged.getByLabel(/Make it a trivia question/).check();
      await staged.getByPlaceholder("Where was this taken?").fill(TRIVIA);
      await proof.capture("staged");
      await page.getByRole("button", { name: /Drop It!/ }).click();
      const drops = page.getByRole("region", { name: /My Drops/ });
      await drops.getByRole("img", { name: CAPTION }).waitFor({ timeout: 20_000 });
      await drops.getByText(`🧠 ${TRIVIA}`).waitFor();
      await drops.getByText("📅 2026-05-19").waitFor();
      await proof.capture("my-drops", drops);
    });

    await proof.step("verify stored media side effects", async () => {
      const media = readDataJson(s, "media.json") ?? [];
      item = media.find((m) => m.memberId === me.member.id);
      proof.check("media.json has the drop: caption, trivia, pending, exifStripped", item?.caption === CAPTION && item?.triviaPrompt === TRIVIA && item?.status === "pending" && item?.exifStripped === true, item && { id: item.id, status: item.status, exifStripped: item.exifStripped });
      proof.check("media.json keeps the edited date", item?.happenedAt === "2026-05-19");
      const stored = path.join(s.dataDir, "submissions", me.member.id, item.fileName);
      const bytes = fs.readFileSync(stored);
      fs.copyFileSync(stored, proof.file("stored-on-server.jpg"));
      proof.check("stored file exists under submissions/<memberId>/", bytes.length > 1000, `${item.fileName} ${bytes.length} bytes`);
      proof.check("EXIF GPS marker was stripped from the stored file", !bytes.includes(Buffer.from(EXIF_MARKER)));
      const own = await http(submitUrl(s, `/api/submit/${me.token}/media/${item.id}/file`));
      proof.check("owner can fetch their file (200 image/jpeg, no-store, no-referrer)", own.status === 200 && own.headers["content-type"] === "image/jpeg" && own.headers["cache-control"] === "no-store" && own.headers["referrer-policy"] === "no-referrer", `${own.status} ${own.headers["content-type"]}`);
      proof.check("served bytes are EXIF-free too", !own.buf.includes(Buffer.from(EXIF_MARKER)));
    });

    await proof.step("blind-drop isolation", async () => {
      const foreign = await http(submitUrl(s, `/api/submit/${other.token}/media/${item.id}/file`));
      proof.check("another member's token cannot fetch this drop (404)", foreign.status === 404, `HTTP ${foreign.status}`);
      const otherSess = await http(submitUrl(s, `/api/submit/${other.token}/session`));
      proof.check("another member's session lists none of this member's drops", otherSess.status === 200 && otherSess.json.myMedia.length === 0 && otherSess.json.myPrompts.length === 0);
      const del = await http(submitUrl(s, `/api/submit/${other.token}/media/${item.id}`), { method: "DELETE" });
      proof.check("another member's token cannot delete this drop (404)", del.status === 404, `HTTP ${del.status}`);
    });

    await proof.step("answer a prompt", async () => {
      await page.getByRole("button", { name: /Next: 💬 Quick Prompts/ }).click();
      const box = page.getByRole("textbox", { name: "Funny Quote Someone Said" });
      await box.waitFor();
      proof.check("Quick Prompts has neither pitch card", await page.getByRole("heading", { name: /Pitch a (Family Feud|Finish the Sentence)/ }).count() === 0);
      await box.fill(QUOTE);
      const card = page.locator(".rr-prompt-card", { has: box });
      await card.getByRole("button", { name: "Send it in ✨" }).click();
      await card.getByRole("status").filter({ hasText: "Saved! 🎉" }).waitFor();
      await card.getByRole("list", { name: "Your answers" }).getByText(QUOTE).waitFor();
      await proof.capture("prompt-saved", card);
      const p = (readDataJson(s, "prompts.json") ?? []).find((x) => x.memberId === me.member.id);
      proof.check("prompts.json stores the answer as pending", p?.answerText === QUOTE && p?.category === "quote" && p?.status === "pending", p && { category: p.category, status: p.status });
    });

    await proof.step("finish", async () => {
      await page.getByRole("button", { name: "🎉 I'm all done!" }).click();
      await page.getByRole("heading", { name: "You're in the 2026 show! 🎉" }).waitFor();
      await page.getByText("📸 1 photo/video drop", { exact: true }).waitFor();
      await page.getByText("💬 1 prompt answer", { exact: true }).waitFor();
      await proof.capture("done");
      const inv = (await overview(s)).invites.find((i) => i.memberId === me.member.id);
      proof.check("GM overview counts 2 submissions with a lastSubmittedAt", inv?.submissionCount === 2 && !!inv?.lastSubmittedAt, inv && { submissionCount: inv.submissionCount });
    });

    await proof.step("persists across reload", async () => {
      await page.reload();
      await page.getByRole("navigation", { name: "Steps" }).getByRole("button", { name: /Drop Photos & Videos/ }).click();
      await page.getByRole("region", { name: /My Drops/ }).getByRole("img", { name: CAPTION }).waitFor();
      proof.check("drop is still listed after reopening the same link", true);
    });
  } finally {
    await close();
  }
  return proof.finish({ memberId: me.member.id, mediaId: item?.id ?? null });
}
