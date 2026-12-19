// Journey: live selfie → Chibi Maker (step 1 of the /submit portal): shirt, skin tone, hair style,
// hair colour and hat, with the cropped selfie stitched onto the chibi's head.
import fs from "node:fs";
import path from "node:path";
import { Proof, gmUrl, http, openBrowser, pickFile, readDataJson, renderImage, setupMember, submitUrl, until } from "../lib.mjs";

export default async function bobblehead(s) {
  const proof = new Proof(s, "bobblehead");
  const me = await setupMember(s, `Toy Tess ${Date.now().toString(36)}`, "Tess");
  proof.note(`setup: member "${me.member.name}" created via GM API (bodyColor ${me.member.avatar.bodyColor}, hat ${me.member.avatar.hat})`);
  const { page, close } = await openBrowser(proof);
  const group = (name) => page.getByRole("radiogroup", { name });
  const colorGroup = () => group("2. Shirt color");
  const skinGroup = () => group("3. Skin tone");
  const hairGroup = () => group("4. Hair style");
  const hairColorGroup = () => group("5. Hair color");
  const hatGroup = () => group("6. Pick a hat");
  const stage = () => page.locator(".rr-chibi-stage");
  const checked = async (g, name) => (await g.getByRole("radio", { name }).getAttribute("aria-checked")) === "true";
  const COLOR = me.member.avatar.bodyColor === "berry" ? { id: "mint", label: "Mint Leaf" } : { id: "berry", label: "Berry" };
  // Pick whichever candidate is not already the member's deterministic default, so the save is a real change.
  const pickNew = async (g, options) => {
    for (const o of options) if (!(await checked(g(), o.label))) return o;
    return options[0];
  };

  let SKIN, HAIR, HAIR_COLOR;
  try {
    await proof.step("open chibi maker", async () => {
      await page.goto(submitUrl(s, `/submit?invite=${me.token}`));
      await page.getByRole("heading", { name: "1. Your face" }).waitFor();
      const webgl = await page.evaluate(() => {
        const c = document.createElement("canvas");
        return !!(c.getContext("webgl2") || c.getContext("webgl"));
      });
      proof.note(`WebGL available in this browser: ${webgl} (false → the 2D chibi card renders instead of three.js)`);
      await page.locator(".rr-maker-stage canvas").first().waitFor();
      proof.check("chibi preview canvas renders before any photo", true);
      await page.getByText("No photo yet — your chibi wears a drawn happy face").waitFor();
      proof.check("before a photo the chibi wears the drawn face (data-selfie=drawn)", (await stage().getAttribute("data-selfie")) === "drawn", await stage().getAttribute("data-renderer"));
      for (const [label, g] of [["2. Shirt color", colorGroup], ["3. Skin tone", skinGroup], ["4. Hair style", hairGroup], ["5. Hair color", hairColorGroup], ["6. Pick a hat", hatGroup]]) {
        proof.check(`"${label}" radiogroup has exactly one selected option`, (await g().locator('[role="radio"][aria-checked="true"]').count()) === 1);
      }
      for (const [label, g, expected] of [
        ["skin tones", skinGroup, 12],
        ["hair styles", hairGroup, 16],
        ["hair colors", hairColorGroup, 10],
        ["hats", hatGroup, 8],
      ]) {
        const actual = await g().getByRole("radio").count();
        proof.check(`all ${expected} ${label} are offered`, actual === expected, { actual, expected });
      }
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
      await page.locator('.rr-chibi-stage[data-selfie="stitched"]').waitFor();
      proof.check("the cropped selfie is stitched onto the chibi head live (data-selfie=stitched)", true);
    });

    await proof.step("choose shirt, skin, hair, hair color and hat", async () => {
      SKIN = await pickNew(skinGroup, [{ id: "cocoa", label: "Cocoa" }, { id: "porcelain", label: "Porcelain" }]);
      HAIR = await pickNew(hairGroup, [{ id: "bun", label: /Top Bun/ }, { id: "curly", label: /Curly/ }]);
      HAIR_COLOR = await pickNew(hairColorGroup, [{ id: "bubblegum", label: "Bubblegum" }, { id: "silver", label: "Silver" }]);
      await colorGroup().getByRole("radio", { name: COLOR.label }).click();
      await skinGroup().getByRole("radio", { name: SKIN.label }).click();
      await hairGroup().getByRole("radio", { name: HAIR.label }).click();
      await hairColorGroup().getByRole("radio", { name: HAIR_COLOR.label }).click();
      await hatGroup().getByRole("radio", { name: /Crown/ }).click();
      const all = (await checked(colorGroup(), COLOR.label)) && (await checked(skinGroup(), SKIN.label)) && (await checked(hairGroup(), HAIR.label)) && (await checked(hairColorGroup(), HAIR_COLOR.label)) && (await checked(hatGroup(), /Crown/));
      proof.check(`"${COLOR.label}" shirt, ${SKIN.id} skin, ${HAIR.id} hair, ${HAIR_COLOR.id} hair color and "Crown" hat are aria-checked`, all);
      await proof.capture("maker-customized");
      await page.locator(".rr-maker-stage").screenshot({ path: proof.file("chibi-preview-before-save.png") });
    });

    await proof.step("save chibi", async () => {
      await page.getByRole("button", { name: "💾 Save My Toy" }).click();
      await page.getByRole("status").filter({ hasText: "Your toy is saved! 🎉" }).waitFor({ timeout: 20_000 });
      await page.getByRole("button", { name: "✅ Saved! (tap to save again)" }).waitFor();
      await until(async () => (await page.getByRole("navigation", { name: "Steps" }).getByRole("button", { name: /Make Your Toy/ }).innerText()).includes("✓"), { what: "toy step ✓" });
      proof.check("save confirms and the Make Your Toy step shows ✓", true);
      await proof.capture("toy-saved");
      await page.locator(".rr-maker-stage").screenshot({ path: proof.file("chibi-preview-saved.png") });
    });

    await proof.step("verify persisted avatar", async () => {
      const m = (readDataJson(s, "members.json") ?? []).find((x) => x.id === me.member.id);
      proof.check("members.json: color, hat, crop zoom and selfie recorded", m?.bodyColor === COLOR.id && m?.hat === "crown" && m?.cropCenter?.zoom > 1 && !!m?.selfie, m && { bodyColor: m.bodyColor, hat: m.hat, cropCenter: m.cropCenter, selfie: m.selfie?.fileName });
      proof.check("members.json: skinTone, hairStyle and hairColor recorded", m?.skinTone === SKIN.id && m?.hairStyle === HAIR.id && m?.hairColor === HAIR_COLOR.id, m && { skinTone: m.skinTone, hairStyle: m.hairStyle, hairColor: m.hairColor });
      const session = await http(submitUrl(s, `/api/submit/${me.token}/session`));
      const av = session.json?.member?.avatar;
      proof.check("GET session echoes the chibi look in the avatar", av?.skinTone === SKIN.id && av?.hairStyle === HAIR.id && av?.hairColor === HAIR_COLOR.id, av && { skinTone: av.skinTone, hairStyle: av.hairStyle, hairColor: av.hairColor });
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

    await proof.step("reload keeps the chibi", async () => {
      await page.reload();
      await page.getByRole("heading", { name: "1. Your face" }).waitFor();
      await page.getByLabel("Drag to move your face into the circle").waitFor();
      await page.locator('.rr-chibi-stage[data-selfie="stitched"]').waitFor();
      const restored = {
        color: await checked(colorGroup(), COLOR.label),
        skin: await checked(skinGroup(), SKIN.label),
        hair: await checked(hairGroup(), HAIR.label),
        hairColor: await checked(hairColorGroup(), HAIR_COLOR.label),
        hat: await checked(hatGroup(), /Crown/),
      };
      proof.check("after reload the saved selfie (stitched), shirt, skin, hair, hair color and hat are restored", Object.values(restored).every(Boolean), restored);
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
