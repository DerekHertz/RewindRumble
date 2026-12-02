// Journey: offline local group-chat stats parser (GM Studio → 📊 Chat Stats).
import fs from "node:fs";
import path from "node:path";
import { Proof, gmUrl, openBrowser, pickFile, readDataJson, walk } from "../lib.mjs";

const SECRET = "RRVERIFY-PRIVATE-LINE secret lasagna recipe";

/** Fictional WhatsApp (iOS-style) export: 20 messages in 2026 + 4 in 2025 that the year filter must drop. */
function fixture() {
  const line = (m, d, h, min, who, text, y = 26) => {
    const hr12 = h % 12 === 0 ? 12 : h % 12;
    return `[${m}/${d}/${y}, ${hr12}:${String(min).padStart(2, "0")}:00 ${h < 12 ? "AM" : "PM"}] ${who}: ${text}`;
  };
  const out = [];
  for (let i = 0; i < 12; i++) out.push(line(3, 14, 18, i, "Nana", i === 0 ? SECRET : `Who is bringing pie 🥧 ${i}`));
  for (let i = 0; i < 6; i++) out.push(line(5, 2, 12, i, "Pops", "LOL 😂😂"));
  out.push(line(7, 4, 2, 15, "Zoe", "cannot sleep 🦉"));
  out.push(line(7, 4, 9, 0, "Zoe", "<Media omitted>"));
  for (let i = 0; i < 4; i++) out.push(line(12, 25, 10, i, "Pops", "old year message", 25));
  return out.join("\n") + "\n";
}

export default async function chatStats(s) {
  const proof = new Proof(s, "chat-stats");
  const text = fixture();
  fs.writeFileSync(proof.file("fixture-whatsapp.txt"), text);
  const { page, close } = await openBrowser(proof);
  const region = () => page.getByRole("region", { name: "Wrapped stats preview" });
  let summary = null;

  try {
    await proof.step("open Chat Stats tab", async () => {
      await page.goto(gmUrl(s, "/gm/studio"));
      await page.getByRole("navigation", { name: "GM Studio sections" }).getByRole("button", { name: "📊 Chat Stats" }).click();
      await page.getByRole("status").filter({ hasText: "100% Local & Offline" }).waitFor();
      proof.check("Chat Stats tab shows the local-only privacy banner", true);
      proof.check("live mode hides the demo-only sample button", (await page.getByRole("button", { name: /Try a made-up sample chat/ }).count()) === 0);
      await proof.capture("chat-tab");
    });

    await proof.step("upload WhatsApp export filtered to 2026", async () => {
      await page.getByRole("radiogroup", { name: "Chat format" }).getByRole("radio", { name: "WhatsApp (.txt)" }).click();
      await page.getByLabel(/Only count messages from year/).fill("2026");
      await pickFile(page, page.getByRole("button", { name: "Choose File" }), { name: "family-chat.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
      await region().waitFor({ timeout: 20_000 });
      await region().getByText("🏅 Chattiest family members").waitFor();
      await proof.capture("wrapped-preview", region());
    });

    await proof.step("verify stats", async () => {
      summary = readDataJson(s, "chat-stats.json");
      proof.writeJson("chat-stats.json", summary);
      proof.check("chat-stats.json persisted with sourceFormat whatsapp and yearFilter 2026", summary?.sourceFormat === "whatsapp" && summary?.yearFilter === 2026);
      proof.check("2025 lines are filtered out: 20 messages counted", summary?.totalMessages === 20, `totalMessages=${summary?.totalMessages}`);
      proof.check("<Media omitted> counted as 1 media mention", summary?.totalMediaMentions === 1, `totalMediaMentions=${summary?.totalMediaMentions}`);
      const top = summary?.participants?.[0];
      proof.check("Nana leads the leaderboard with 12", top?.name === "Nana" && top?.messageCount === 12, top && `${top.name}=${top.messageCount}`);
      const zoe = summary?.participants?.find((p) => p.name === "Zoe");
      proof.check("Zoe has a night-owl message (2:15 AM)", zoe?.nightOwlMessages >= 1, zoe && `nightOwlMessages=${zoe.nightOwlMessages}`);
      const shown = (await region().innerText()).replace(/\s+/g, " ");
      proof.check("UI shows the same message total and leader", shown.includes("20") && shown.includes("Nana"), shown.slice(0, 160));
      proof.check("UI lists top emojis", (summary?.topEmojis?.length ?? 0) > 0 && shown.includes(summary.topEmojis[0].emoji), summary?.topEmojis?.slice(0, 3));
    });

    await proof.step("raw chat is never stored", async () => {
      const files = walk(s.dataDir);
      const leaks = files.filter((f) => fs.readFileSync(path.join(s.dataDir, f)).includes(Buffer.from("RRVERIFY-PRIVATE-LINE")));
      proof.check("no file in the data dir contains a raw chat line", leaks.length === 0, leaks.length ? leaks : `${files.length} files scanned`);
      proof.check("upload tmp dir is empty", walk(path.join(s.dataDir, "tmp")).length === 0);
    });

    await proof.step("unparseable export is rejected and stats survive", async () => {
      const before = JSON.stringify(readDataJson(s, "chat-stats.json"));
      await page.getByRole("radiogroup", { name: "Chat format" }).getByRole("radio", { name: "Discord (JSON)" }).click();
      await pickFile(page, page.getByRole("button", { name: "Choose File" }), { name: "broken.json", mimeType: "application/json", buffer: Buffer.from("this is not json") });
      await page.getByRole("status").filter({ hasText: "Couldn't read that chat" }).waitFor();
      proof.check("bad Discord JSON shows \"Couldn't read that chat\"", true);
      proof.check("previous chat-stats.json is untouched", JSON.stringify(readDataJson(s, "chat-stats.json")) === before);
      await proof.capture("bad-file");
    });
  } finally {
    await close();
  }
  return proof.finish({ totalMessages: summary?.totalMessages ?? null });
}
