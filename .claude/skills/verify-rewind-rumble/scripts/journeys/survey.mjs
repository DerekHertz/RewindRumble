// Journey: the Unhinged Survey — /submit step 4 on the SUBMIT port, then GM Studio → 🔥 Survey on the GM port.
import { Proof, gmUrl, http, openBrowser, readDataJson, setupMember, submitUrl } from "../lib.mjs";

const WYR_PICK = "Lick the airport TSA security bin";
const WYR_NOTE = "rr-verify: TSA bins build character";
const SCENARIO_PRESET = "Floor it — you're already committed";
const SECRET = "rr-verify-secret: hand the cop a slice of pie and ask about his mother";
const ROAST = "rr-verify roast: the raccoon incident";
const EDITED_PREFIX = "rr-verify edited: ";
const NEW_PROMPT = "rr-verify new: Socks with sandals OR crocs at a wedding?";
// D-27: the step pill wears the show's spice, not the deck: `gm-invites`' Load Demo Family leaves it Cozy.
const PILL = /Unhinged Survey|Cozy Family Survey/;
const PILL_LABEL = { unhinged: "Unhinged Survey", cozy: "Cozy Family Survey" };

export default async function survey(s) {
  const proof = new Proof(s, "survey");
  const stamp = Date.now().toString(36);
  const me = await setupMember(s, `Survey Sam ${stamp}`, "Sam");
  const other = await setupMember(s, `Blind Bea ${stamp}`, "");
  proof.note(`setup: members "${me.member.name}" and "${other.member.name}" created via GM API`);
  const { page, close } = await openBrowser(proof);
  const steps = () => page.getByRole("navigation", { name: "Steps" });
  const card = (n, total = 11) => page.getByRole("region", { name: `Question ${n} of ${total}` });
  const savedIn = (c) => c.getByRole("status").filter({ hasText: "Saved ✓" }).waitFor();
  const answersOnDisk = () => (readDataJson(s, "survey-answers.json") ?? []).filter((a) => a.memberId === me.member.id);
  const mine = (qid) => answersOnDisk().find((a) => a.questionId === qid);
  let editedPrompt = "";

  try {
    await proof.step("open the survey step", async () => {
      await page.goto(submitUrl(s, `/submit?invite=${me.token}`));
      await page.getByRole("heading", { name: /Hey Sam! 👋/ }).waitFor();
      const pill = steps().getByRole("button", { name: PILL });
      await pill.getByText("0/11").waitFor();
      const spice = (await http(gmUrl(s, "/api/gm/spice"))).json?.spice;
      const pillText = (await pill.textContent()) ?? "";
      proof.check(`step 4 pill reads "${PILL_LABEL[spice]}" for the server's ${spice} spice and shows a 0/11 badge`, Boolean(PILL_LABEL[spice]) && pillText.includes(PILL_LABEL[spice]), pillText);
      await pill.click();
      await card(11).waitFor();
      const count = await page.getByRole("region", { name: /^Question \d+ of 11$/ }).count();
      proof.check("player sees all 11 survey questions", count === 11, `${count} cards`);
      const q = readDataJson(s, "survey-questions.json") ?? [];
      proof.check("survey-questions.json holds the 11-question Unhinged deck", q.length === 11 && q[0]?.id === "unhinged-01" && q[10]?.kind === "most-likely", q.map((x) => x.kind).join(","));
      await proof.capture("survey-start");
    });

    await proof.step("answer a Would You Rather + defense note", async () => {
      const c = card(1);
      await c.getByRole("button", { name: new RegExp(WYR_PICK) }).click();
      await savedIn(c);
      await c.getByLabel(/Defend yourself/).fill(WYR_NOTE);
      await c.getByRole("button", { name: "Save note" }).click();
      await c.getByRole("button", { name: "Save note" }).waitFor({ state: "detached" });
      const a = mine("unhinged-01");
      proof.check("survey-answers.json: WYR pick is choice #2 with the defense note", a?.selectedChoice === 1 && a?.note === WYR_NOTE && a?.customAnswer === null, a);
      proof.check("picked WYR button is pressed", (await c.getByRole("button", { name: new RegExp(WYR_PICK) }).getAttribute("aria-pressed")) === "true");
      await proof.capture("wyr-answered", c);
    });

    await proof.step("write a custom Scenario answer (switching from a preset)", async () => {
      const c = card(3);
      const preset = c.getByRole("button", { name: new RegExp(SCENARIO_PRESET) });
      await preset.click();
      await savedIn(c);
      proof.check("preset tap saved first (selectedChoice 3)", mine("unhinged-03")?.selectedChoice === 3, mine("unhinged-03"));
      const toggle = c.getByRole("button", { name: "✏️ Or write my own answer" });
      await toggle.click();
      proof.check("`✏️ Or write my own answer` toggle is pressed", (await toggle.getAttribute("aria-pressed")) === "true");
      await c.getByRole("textbox", { name: "Your own answer" }).fill(SECRET);
      await c.getByRole("button", { name: "Save my answer ✨" }).click();
      await c.getByRole("button", { name: "✓ Your answer is saved" }).waitFor();
      const a = mine("unhinged-03");
      proof.check("survey-answers.json: custom answer replaced the preset (selectedChoice null)", a?.customAnswer === SECRET && a?.selectedChoice === null, a);
      proof.check("preset button is no longer pressed", (await preset.getAttribute("aria-pressed")) !== "true");
      await proof.capture("scenario-custom", c);
    });

    await proof.step("pick a family member on Most Likely To + roast", async () => {
      const c = card(7);
      await c.getByRole("button", { name: new RegExp(other.member.name) }).click();
      await savedIn(c);
      await c.getByLabel(/Roast them/).fill(ROAST);
      await c.getByLabel(/Roast them/).press("Enter");
      await c.getByRole("button", { name: "Save note" }).waitFor({ state: "detached" });
      const a = mine("unhinged-07");
      proof.check("survey-answers.json: Most Likely To targets the other member, with the roast", a?.targetMemberId === other.member.id && a?.note === ROAST, a);
      await steps().getByRole("button", { name: PILL }).getByText("3/11").waitFor();
      proof.check("step pill badge updates to 3/11", true);
      await proof.capture("most-likely", c);
    });

    await proof.step("answers persist across reload", async () => {
      await page.reload();
      await steps().getByRole("button", { name: PILL }).click();
      await card(1).waitFor();
      const wyr = await card(1).getByRole("button", { name: new RegExp(WYR_PICK) }).getAttribute("aria-pressed");
      const custom = await card(3).getByRole("textbox", { name: "Your own answer" }).inputValue();
      const who = await card(7).getByRole("button", { name: new RegExp(other.member.name) }).getAttribute("aria-pressed");
      const note = await card(1).getByLabel(/Defend yourself/).inputValue();
      proof.check("after reload: WYR pick, custom answer, family pick and note are all restored", wyr === "true" && custom === SECRET && who === "true" && note === WYR_NOTE, { wyr, custom, who, note });
      await proof.capture("reloaded");
    });

    await proof.step("blind drop: the other player sees none of it", async () => {
      const sess = await http(submitUrl(s, `/api/submit/${other.token}/session`));
      proof.check("other member's session (submit port) has 0 survey answers", sess.status === 200 && Array.isArray(sess.json?.mySurveyAnswers) && sess.json.mySurveyAnswers.length === 0, `HTTP ${sess.status}, ${sess.json?.mySurveyAnswers?.length} answers`);
      proof.check("other member's session body never contains the custom answer or the roast", !sess.text.includes(SECRET) && !sess.text.includes(ROAST));
      const del = await http(submitUrl(s, `/api/submit/${other.token}/survey/unhinged-03`), { method: "DELETE" });
      proof.check("other member's token cannot clear this answer (404)", del.status === 404, `HTTP ${del.status}`);
      proof.check("answer still on disk after the foreign DELETE", mine("unhinged-03")?.customAnswer === SECRET);
      const gmOnSubmit = await http(submitUrl(s, "/api/gm/overview"));
      proof.check("GM overview (all answers) is not served on the submit port (404)", gmOnSubmit.status === 404 && !gmOnSubmit.text.includes(SECRET), `HTTP ${gmOnSubmit.status}`);
      await page.goto(submitUrl(s, `/submit?invite=${other.token}`));
      await steps().getByRole("button", { name: PILL }).getByText("0/11").waitFor();
      await steps().getByRole("button", { name: PILL }).click();
      await card(11).waitFor();
      const html = await page.content();
      const answeredBadges = await page.getByText("✓ Answered").count();
      proof.check("other member's survey page shows 0 answered cards and none of the first member's text", answeredBadges === 0 && !html.includes(SECRET) && !html.includes(ROAST), `${answeredBadges} answered badges`);
      await proof.capture("other-player-blind");
    });

    await proof.step("GM Studio sees the answers behind Blind Box", async () => {
      await page.goto(gmUrl(s, "/gm/studio"));
      await page.getByRole("button", { name: "🔥 Survey" }).click();
      const progress = page.getByRole("region", { name: "Survey progress" });
      await progress.getByRole("list", { name: "Answers per player" }).getByText(me.member.name).waitFor();
      const row = progress.getByRole("listitem").filter({ hasText: me.member.name });
      proof.check("progress lists the player with 3/11", (await row.innerText()).includes("3/11"), await row.innerText());
      const sw = page.getByRole("switch", { name: "Blind Box Mode" });
      if ((await sw.getAttribute("aria-checked")) !== "true") await sw.click();
      await page.getByRole("switch", { name: "Blind Box Mode", checked: true }).waitFor();
      const resp = page.getByRole("group", { name: "Responses to question 3" });
      await resp.getByText("🙈 Hidden in Blind Box Mode").waitFor();
      const blurred = !(await page.content()).includes(SECRET);
      proof.check("Blind Box ON: the custom answer is not in the GM page at all (blurred placeholder only)", blurred);
      await proof.capture("gm-blind", resp);
      await resp.getByRole("button", { name: "👀 Peek" }).click();
      await resp.getByText(SECRET).waitFor();
      proof.check("`👀 Peek` on question 3 reveals the player's custom answer", true);
      const q1 = page.getByRole("group", { name: "Responses to question 1" });
      proof.check("other questions stay hidden after peeking one", (await q1.getByText("🙈 Hidden in Blind Box Mode").count()) === 1);
      await proof.capture("gm-peek", resp);
    });

    await proof.step("GM edits a question and adds a new one", async () => {
      const editor = page.getByRole("region", { name: "Question editor" });
      const p1 = editor.getByRole("textbox", { name: "Question 1 prompt" });
      editedPrompt = EDITED_PREFIX + (await p1.inputValue());
      await p1.fill(editedPrompt);
      await editor.getByRole("button", { name: "➕ Would You Rather" }).click();
      await editor.getByRole("textbox", { name: "Question 12 prompt" }).fill(NEW_PROMPT);
      await editor.getByRole("textbox", { name: "Question 12 choice 1" }).fill("Socks + sandals");
      await editor.getByRole("textbox", { name: "Question 12 choice 2" }).fill("Wedding crocs");
      await proof.capture("gm-editing", editor);
      await editor.getByRole("button", { name: "💾 Save questions" }).click();
      await page.getByRole("status").filter({ hasText: "Survey questions saved! 🎉" }).waitFor();
      const q = readDataJson(s, "survey-questions.json") ?? [];
      proof.check("survey-questions.json: 12 questions, Q1 re-worded, Q12 is the new WYR with a server id", q.length === 12 && q[0]?.prompt === editedPrompt && q[11]?.prompt === NEW_PROMPT && q[11]?.kind === "wyr" && /^[0-9a-f-]{36}$/.test(q[11]?.id ?? ""), q[11]);
      proof.check("re-wording Q1 kept the player's answer", mine("unhinged-01")?.selectedChoice === 1 && answersOnDisk().length === 3, answersOnDisk().map((a) => a.questionId));
    });

    await proof.step("the edit shows up on /submit immediately", async () => {
      await page.goto(submitUrl(s, `/submit?invite=${me.token}`));
      const pill = steps().getByRole("button", { name: PILL });
      await pill.getByText("3/12").waitFor();
      await pill.click();
      await card(12, 12).getByRole("heading", { name: NEW_PROMPT }).waitFor();
      await card(1, 12).getByRole("heading", { name: editedPrompt }).waitFor();
      proof.check("player portal shows the edited Q1 and the new Q12 (3/12 answered)", true);
      await card(12, 12).getByRole("button", { name: /Wedding crocs/ }).click();
      await savedIn(card(12, 12));
      const newId = (readDataJson(s, "survey-questions.json") ?? [])[11]?.id;
      proof.check("player can answer the brand-new question", mine(newId)?.selectedChoice === 1, mine(newId));
      await proof.capture("submit-after-edit", card(12, 12));
    });

    await proof.step("create, answer and peek an open write-in", async () => {
      const studio = async () => {
        await page.goto(gmUrl(s, "/gm/studio"));
        await page.getByRole("button", { name: "🔥 Survey" }).click();
      };
      await studio();
      const editor = page.getByRole("region", { name: "Question editor" });
      await editor.getByRole("button", { name: "➕ Open Write-In" }).click();
      await editor.getByRole("textbox", { name: "Question 13 prompt" }).fill("What made you laugh?");
      await editor.getByRole("button", { name: "💾 Save questions" }).click();
      await page.getByRole("status").filter({ hasText: "Survey questions saved! 🎉" }).waitFor();
      const q = readDataJson(s, "survey-questions.json")[12];
      proof.check("open question has no choices", q.kind === "open" && !q.choices.length && !q.allowCustomAnswer);
      await page.goto(submitUrl(s, `/submit?invite=${me.token}`));
      await steps().getByRole("button", { name: PILL }).click();
      const c = card(13, 13);
      const input = c.getByRole("textbox", { name: "Your answer", exact: true });
      proof.check("open question has exactly one textbox", await c.getByRole("textbox").count() === 1);
      const full = "a".repeat(138) + "😀😀";
      await input.fill(full + "😀");
      proof.check("open answer keeps exactly 140 code points including both emoji", await input.inputValue() === full);
      proof.check("open answer counter shows 140 / 140", await c.getByText("140 / 140", { exact: true }).isVisible());
      const answer = "The runaway pumpkin";
      await input.fill(answer);
      await input.press("Enter");
      await savedIn(c);
      proof.check("open response saved without a note", mine(q.id)?.customAnswer === answer && mine(q.id)?.note === null);
      await studio();
      const sw = page.getByRole("switch", { name: "Blind Box Mode" });
      if ((await sw.getAttribute("aria-checked")) !== "true") await sw.click();
      const resp = page.getByRole("group", { name: "Responses to question 13" });
      await resp.getByText("🙈 Hidden in Blind Box Mode").waitFor();
      proof.check("open answer hidden in Blind Box", !(await page.content()).includes(answer));
      await resp.getByRole("button", { name: "👀 Peek" }).click();
      await resp.getByText(answer).waitFor();
      proof.check("peek reveals the open write-in", true);
    });
  } finally {
    await close();
  }
  return proof.finish({ memberId: me.member.id, otherId: other.member.id });
}
