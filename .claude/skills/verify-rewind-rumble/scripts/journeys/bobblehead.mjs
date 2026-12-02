// Journey: live selfie → 3D bobblehead toy maker (step 1 of the /submit portal).
import fs from "node:fs";
import path from "node:path";
import { Proof, gmUrl, http, openBrowser, pickFile, readDataJson, renderImage, setupMember, submitUrl, until } from "../lib.mjs";

export default async function bobblehead(s) {
  const proof = new Proof(s, "bobblehead");
  const me = await setupMember(s, `Toy Tess ${Date.now().toString(36)}`, "Tess");
  proof.note(`setup: member "${me.member.name}" created via GM API (bodyColor ${me.member.avatar.bodyColor}, hat ${me.member.avatar.hat})`);
  const { page, close } = await openBrowser(proof);
  const colorGroup = () => page.getByRole("radiogroup", { name: "2. Toy color" });
  const hatGroup = () => page.getByRole("radiogroup", { name: "3. Pick a hat" });
  const COLOR = me.member.avatar.bodyColor === "berry" ? { id: "mint", label: "Mint Leaf" } : { id: "berry", label: "Berry" };

  try {
    await proof.step("open toy maker", async () => {
      await page.goto(submitUrl(s, `/submit?invite=${me.token}`));
      await page.getByRole("heading", { name: "1. Your face" }).waitFor();
      const webgl = await page.evaluate(() => {
        const c = document.createElement("canvas");
        return !!(c.getContext("webgl2") || c.getContext("webgl"));
      });
      proof.note(`WebGL available in this browser: ${webgl} (false → the 2D toy fallback renders instead of three.js)`);
      await page.locator(".rr-maker-stage canvas").first().waitFor();
      proof.check("toy preview canvas renders before any photo", true);
      await page.getByText("No photo yet — your toy wears a happy face").waitFor();
      await proof.capture("maker-initial");
    });

    await proof.step("pick a selfie and adjust the crop", async () => {
      const png = await renderImage(page, "face", "image/png");
      fs.writeFileSync(proof.file("fixture-face.png"), png);
      await pickFile(page, page.getByRole("button", { name: "Choose a Photo" }), { name: "verify-face.png", mimeType: "image/png", buffer: png });
      const crop = page.getByLabel("Drag to move your face into the circle");
      await crop.waitFor();
      const box = await crop.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 25, box.y + box.height / 2 + 15, { steps: 5 });
      await page.mouse.up();
      await page.getByRole("button", { name: "Zoom in" }).click();
      await page.getByRole("button", { name: "Zoom in" }).click();
      const zoom = Number(await page.getByRole("slider", { name: "Zoom" }).inputValue());
      proof.check("zoom slider moved above 1 after two Zoom in clicks", zoom > 1, `zoom=${zoom}`);
    });

    await proof.step("choose color and hat", async () => {
      await colorGroup().getByRole("radio", { name: COLOR.label }).click();
      await hatGroup().getByRole("radio", { name: /Crown/ }).click();
      proof.check(`"${COLOR.label}" color and "Crown" hat are aria-checked`, (await colorGroup().getByRole("radio", { name: COLOR.label }).getAttribute("aria-checked")) === "true" && (await hatGroup().getByRole("radio", { name: /Crown/ }).getAttribute("aria-checked")) === "true");
      await proof.capture("maker-customized");
      await page.locator(".rr-maker-stage").screenshot({ path: proof.file("toy-preview-before-save.png") });
    });

    await proof.step("save toy", async () => {
      await page.getByRole("button", { name: "💾 Save My Toy" }).click();
      await page.getByRole("status").filter({ hasText: "Your toy is saved! 🎉" }).waitFor({ timeout: 20_000 });
      await page.getByRole("button", { name: "✅ Saved! (tap to save again)" }).waitFor();
      await until(async () => (await page.getByRole("navigation", { name: "Steps" }).getByRole("button", { name: /Make Your Toy/ }).innerText()).includes("✓"), { what: "toy step ✓" });
      proof.check("save confirms and the Make Your Toy step shows ✓", true);
      await proof.capture("toy-saved");
      await page.locator(".rr-maker-stage").screenshot({ path: proof.file("toy-preview-saved.png") });
    });

    await proof.step("verify persisted avatar", async () => {
      const m = (readDataJson(s, "members.json") ?? []).find((x) => x.id === me.member.id);
      proof.check("members.json: color, hat, crop zoom and selfie recorded", m?.bodyColor === COLOR.id && m?.hat === "crown" && m?.cropCenter?.zoom > 1 && !!m?.selfie, m && { bodyColor: m.bodyColor, hat: m.hat, cropCenter: m.cropCenter, selfie: m.selfie?.fileName });
      const file = path.join(s.dataDir, "submissions", me.member.id, m.selfie.fileName);
      proof.check("selfie file stored under submissions/<memberId>/", fs.existsSync(file), m.selfie.fileName);
      fs.copyFileSync(file, proof.file(`stored-${m.selfie.fileName}`));
      const own = await http(submitUrl(s, `/api/submit/${me.token}/avatar/selfie`));
      proof.check("player can fetch own selfie (200 image)", own.status === 200 && /^image\//.test(own.headers["content-type"]), `${own.status} ${own.headers["content-type"]}`);
      const gm = await http(gmUrl(s, `/api/gm/members/${me.member.id}/selfie`));
      proof.check("GM can fetch the selfie on the GM port", gm.status === 200, `HTTP ${gm.status}`);
      const viaSubmit = await http(submitUrl(s, `/api/gm/members/${me.member.id}/selfie`));
      proof.check("GM selfie route does not exist on the submit port (404)", viaSubmit.status === 404, `HTTP ${viaSubmit.status}`);
    });

    await proof.step("reload keeps the toy", async () => {
      await page.reload();
      await page.getByRole("heading", { name: "1. Your face" }).waitFor();
      await page.getByLabel("Drag to move your face into the circle").waitFor();
      const hat = await hatGroup().getByRole("radio", { name: /Crown/ }).getAttribute("aria-checked");
      const color = await colorGroup().getByRole("radio", { name: COLOR.label }).getAttribute("aria-checked");
      proof.check("after reload the saved selfie, color and hat are restored", hat === "true" && color === "true");
      await proof.capture("after-reload");
    });

    await proof.step("GM roster shows avatar ready", async () => {
      await page.goto(gmUrl(s, "/gm/studio"));
      const row = page.locator(".rr-roster-row", { hasText: me.member.name });
      await row.getByText("🧸 Avatar ready").waitFor();
      proof.check("GM Studio roster row shows 🧸 Avatar ready", true);
      await row.screenshot({ path: proof.file("gm-roster-row.png") });
    });
  } finally {
    await close();
  }
  return proof.finish({ memberId: me.member.id });
}
