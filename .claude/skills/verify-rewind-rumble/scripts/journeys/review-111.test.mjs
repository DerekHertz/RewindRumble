// #111: the TV reveal's who-picked-what check (`pickerFails`) and the option C write-in parade check (`paradeFails`:
// at most 4 bubbles, 2 whole long answers, one "+N more write-ins" with the rest's faces), pinned with the failures
// they must catch.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-111.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { UNBROKEN_WRITE_IN, advanceInsideOf, feudTvSize, longWriteIn, paradeFails, pickerFails, revealLayoutFails, scoresInsideOf } from "./feud.mjs";
import { boardCutOf, fitFails, startsRtl } from "./hotseat-fit.mjs";

const group = (forId, seats, extra = {}) => ({ for: forId, seats, faces: seats.length, more: 0, onScreen: true, ...extra });
const expected = { sam: "c1", rose: "c2" };

test("each seat once, beside its own pick, inside the panel: no failures", () => {
  assert.deepEqual(pickerFails([group("c1", ["sam"]), group("c2", ["rose"])], expected), []);
});

test("a missing picker fails", () => {
  assert.deepEqual(pickerFails([group("c1", ["sam"])], expected), ["rose shows 0 times"]);
});

test("a picker beside the wrong option, or twice, fails", () => {
  assert.deepEqual(pickerFails([group("c1", ["sam", "rose"])], expected), ["rose sits beside c1, not c2"]);
  assert.deepEqual(pickerFails([group("c1", ["sam"]), group("c2", ["rose", "sam"])], expected), ["sam shows 2 times"]);
});

test("a face outside the panel, a +N that doesn't add up, or a stranger fails", () => {
  assert.deepEqual(pickerFails([group("c1", ["sam"], { onScreen: false }), group("c2", ["rose"])], expected), ["c1: a face sits outside the TV panel"]);
  assert.deepEqual(pickerFails([group("c1", ["sam"]), group("c2", ["rose"], { faces: 0 })], expected), ["c2: 0 faces + 0 ≠ 1 pickers"]);
  assert.deepEqual(pickerFails([group("c1", ["sam"]), group("c2", ["rose", "ghost"], { faces: 2 })], expected), ["ghost shows but never picked"]);
});

const words = { s0: "Nana", s1: "Tita", s2: "Lolo", s3: "Pops", s4: "Mimi", s5: "Abby" };
const writers = Object.fromEntries(Object.entries(words).map(([seat, w]) => [seat, longWriteIn(w)]));
const bubble = (seat, extra = {}) => ({ text: writers[seat], seats: [seat], faces: [seat], more: false, inside: true, clipped: false, facesInside: true, faceClear: true, ...extra });
const moreBubble = (n, seats, extra = {}) => ({ text: `+${n} more write-${n === 1 ? "in" : "ins"}`, seats, faces: seats, more: true, inside: true, clipped: false, facesInside: true, faceClear: true, ...extra });
/** Six long answers and 2 anonymous survey ones: s0 and s1 whole, the other 4 authors' faces in "+6 more write-ins". */
const good = () => ({ bubbles: [bubble("s0"), bubble("s1"), moreBubble(6, ["s2", "s3", "s4", "s5"])], hidden: 0 });

test("the long write-ins are 140 characters and differ only in their last word; the unbroken one has no spaces", () => {
  const [a, b] = [longWriteIn("Nana"), longWriteIn("Tita")];
  assert.equal(a.length, 140);
  assert.equal(b.length, 140);
  assert.equal(a.slice(0, -4), b.slice(0, -4));
  assert.equal(UNBROKEN_WRITE_IN.length, 140);
  assert.doesNotMatch(UNBROKEN_WRITE_IN, /s/);
});

test("two whole long answers plus one '+N more write-ins' wearing the rest's faces: no failures", () => {
  assert.deepEqual(paradeFails(good(), writers, 2), []);
  // Nothing left over: no "+N more" needed.
  assert.deepEqual(paradeFails({ bubbles: [bubble("s0"), bubble("s1")] }, { s0: writers.s0, s1: writers.s1 }, 0), []);
});

test("paging, too many bubbles, or more than 2 whole long answers fails", () => {
  assert.deepEqual(paradeFails({ ...good(), hidden: 2 }, writers, 2), ["2 hidden bubble list(s): the parade pages"]);
  const five = { bubbles: [bubble("s0"), bubble("s1"), bubble("s2"), bubble("s3"), moreBubble(4, ["s4", "s5"])] };
  assert.deepEqual(paradeFails(five, writers, 2), ["5 bubbles on screen, at most 4", "4 long answers in full, at most 2"]);
});

test("a whole answer beside the wrong face, a wrong count, a missing face, or a second '+N more' fails", () => {
  const swapped = { bubbles: [bubble("s0", { seats: ["s1"], faces: ["s1"] }), bubble("s1", { seats: ["s0"], faces: ["s0"] }), moreBubble(6, ["s2", "s3", "s4", "s5"])] };
  assert.equal(paradeFails(swapped, writers, 2).length, 2);
  assert.deepEqual(paradeFails({ bubbles: [bubble("s0"), bubble("s1"), moreBubble(4, ["s2", "s3", "s4", "s5"])] }, writers, 2), ['the "+N more" bubble reads "+4 more write-ins", not "+6 more write-ins"']);
  assert.deepEqual(paradeFails({ bubbles: [bubble("s0"), bubble("s1"), moreBubble(6, ["s2", "s3", "s4", "s5"], { faces: ["s2", "s3"] })] }, writers, 2), ['the "+N more" bubble draws faces ["s2","s3"], not ["s2","s3","s4","s5"]']);
  assert.deepEqual(paradeFails({ bubbles: [bubble("s0"), bubble("s1"), moreBubble(6, ["s2", "s3"]), moreBubble(6, ["s4", "s5"])] }, writers, 2), ['2 "+N more" bubbles for 6 answers past the room']);
});

test("a clipped answer, a bubble off the panel, a stray face, or a face over the text fails", () => {
  const tail = `"…${writers.s1.slice(-14)}"`;
  const one = (extra) => ({ bubbles: [bubble("s0"), bubble("s1", extra), moreBubble(6, ["s2", "s3", "s4", "s5"])] });
  assert.deepEqual(paradeFails(one({ clipped: true }), writers, 2), [`${tail} is cut off`]);
  assert.deepEqual(paradeFails(one({ inside: false }), writers, 2), [`${tail} sits outside the TV panel`]);
  assert.deepEqual(paradeFails(one({ facesInside: false }), writers, 2), [`${tail}: a face sits outside its bubble`]);
  assert.deepEqual(paradeFails(one({ faceClear: false }), writers, 2), [`${tail}: a face covers the text`]);
});

test("the same author whole in two bubbles fails (Codex P3 on 7e24840)", () => {
  const twice = { bubbles: [bubble("s0"), bubble("s0"), moreBubble(5, ["s1", "s2", "s3", "s4", "s5"])] };
  assert.deepEqual(paradeFails(twice, writers, 0), ["s0 shows whole in 2 bubbles"]);
});

test("RR_FEUD_TV picks the TV size of the auto-advance write-in reveal (1280×720 by default)", () => {
  assert.deepEqual(feudTvSize("1920x1080"), { width: 1920, height: 1080 });
  assert.deepEqual(feudTvSize(undefined), { width: 1280, height: 720 });
  assert.deepEqual(feudTvSize("big"), { width: 1280, height: 720 });
});

// `rr-verify fit` (PR #116 fit round): the verdict on one measured TV panel.
const fitCase = { writers: { s0: "Hide in the garage", s1: "Hide in the garage", s2: "مرحبا 123!" }, anonymous: ["Blame the dog"] };
const fitBubble = (text, seats, extra = {}) => ({ text, seats, faces: seats.slice(0, 4), moreFaces: Math.max(0, seats.length - 4), more: false, dir: "ltr", faceClear: true, ...extra });
const fitGood = () => ({
  panelOut: 0,
  clipped: [],
  cut: [],
  scores: { count: 6, hidden: 0 },
  bubbles: [fitBubble("Hide in the garage", ["s0", "s1"]), fitBubble("مرحبا 123!", ["s2"], { dir: "rtl" }), fitBubble("+1 more write-in", [], { more: true })],
  feudRows: [{ label: "Grandma's lasagna", labelWidth: 200, labelNatural: 200, rowWidth: 700, pickers: 2, pickersOut: 0 }],
  countdown: { visible: true, bottom: 674, panelBottom: 692 },
});

test("fit: a panel that fits, each author once, RTL read right to left: no failures", () => {
  assert.deepEqual(fitFails(fitGood(), fitCase), []);
});

test("fit: the panel past the zone, a clipped element, cut text or hidden score chips fail", () => {
  assert.deepEqual(fitFails({ ...fitGood(), panelOut: 50 }, fitCase), ["the panel runs 50px past the stage zone or the screen"]);
  assert.deepEqual(fitFails({ ...fitGood(), clipped: [{ what: "div.rr-hs-scores", side: "bottom", by: 33 }] }, fitCase), ["div.rr-hs-scores runs 33px past the panel's bottom edge"]);
  assert.deepEqual(fitFails({ ...fitGood(), cut: [{ what: "span.rr-hs-bubble-text" }] }, fitCase), ["span.rr-hs-bubble-text is cut off inside its own box"]);
  assert.deepEqual(fitFails({ ...fitGood(), scores: { count: 6, hidden: 2 } }, fitCase), ["2 of 6 score chips sit off the panel"]);
});

test("fit: an author in two bubbles, a fifth bubble, or too many faces in one bubble fail", () => {
  const dup = fitGood();
  dup.bubbles[2] = fitBubble("+2 more write-ins", ["s2"], { more: true });
  dup.bubbles.splice(1, 1, fitBubble("مرحبا 123!", ["s2"], { dir: "rtl" }));
  dup.bubbles.push(fitBubble("Blame the dog", ["s2"]));
  const fails = fitFails(dup, fitCase);
  assert.ok(fails.includes("s2 shows in 3 bubbles"), fails.join("; "));
  const crowd = fitGood();
  crowd.bubbles[0] = { ...crowd.bubbles[0], faces: ["s0", "s1", "s0", "s1", "s0"], moreFaces: -3 };
  assert.ok(fitFails(crowd, fitCase).some((f) => f.endsWith("draws 5 faces, at most 4")));
});

test("fit: RTL text laid out LTR, a face over the text, or a squeezed Survey Says! answer fail", () => {
  const ltr = fitGood();
  ltr.bubbles[1] = { ...ltr.bubbles[1], dir: "ltr" };
  assert.deepEqual(fitFails(ltr, fitCase), ['"مرحبا 123!" is right-to-left text laid out ltr']);
  const covered = fitGood();
  covered.bubbles[0] = { ...covered.bubbles[0], faceClear: false };
  assert.deepEqual(fitFails(covered, fitCase), ['"Hide in the garage": a face covers the text']);
  const squeezed = fitGood();
  squeezed.feudRows = [{ label: "Grandma's lasagna", labelWidth: 0, labelNatural: 200, rowWidth: 700, pickers: 2, pickersOut: 480 }];
  assert.deepEqual(fitFails(squeezed, fitCase), [`"Grandma's lasagna" is squeezed to 0px (needs 200px) by 2 picker chips`, `"Grandma's lasagna": picker chips run 480px out of the row`]);
  assert.equal(startsRtl("123 مرحبا"), true);
  assert.equal(startsRtl("Nana says مرحبا"), false);
});

// Codex review on PR #116 @ f7dc06d (P2): the fit verdict must check WHICH faces a bubble draws and the option C ceiling.
const longFit = Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7].map((i) => [`s${i}`, `${i}`.padEnd(140, "w")]));
const fitPanel = (bubbles) => ({ ...fitGood(), bubbles, feudRows: [] });
const seats8 = Object.keys(longFit);

test("fit: '+8 more' wearing eight copies of s0's face fails", () => {
  const m = fitPanel([fitBubble("+8 more write-ins", seats8, { more: true, faces: seats8.map(() => "s0"), moreFaces: 0 })]);
  assert.deepEqual(fitFails(m, { writers: longFit, anonymous: [] }), ['"+8 more write-ins" draws s0\'s face 8 times']);
  // The honest strip passes.
  assert.deepEqual(fitFails(fitPanel([fitBubble("+8 more write-ins", seats8, { more: true, faces: seats8, moreFaces: 0 })]), { writers: longFit, anonymous: [] }), []);
});

test("fit: a whole answer wearing someone else's face fails", () => {
  const two = { s0: longFit.s0, s1: longFit.s1 };
  const m = fitPanel([fitBubble(longFit.s0, ["s0"]), fitBubble(longFit.s1, ["s1"], { faces: ["s0"] })]);
  assert.deepEqual(fitFails(m, { writers: two, anonymous: [] }), [`${JSON.stringify(`…${longFit.s1.slice(-16)}`)} draws s0's face, not one of its authors ["s1"]`]);
});

test("fit: three whole long answers plus '+N more' fails the option C ceiling", () => {
  const six = Object.fromEntries(seats8.slice(0, 6).map((s) => [s, longFit[s]]));
  const m = fitPanel([...["s0", "s1", "s2"].map((s) => fitBubble(six[s], [s])), fitBubble("+3 more write-ins", ["s3", "s4", "s5"], { more: true })]);
  assert.deepEqual(fitFails(m, { writers: six, anonymous: [] }), ["3 long answers in full, at most 2"]);
  // Four short whole answers beside a "+N more" is a fifth bubble's worth: at most 3.
  const shorts = Object.fromEntries(["s0", "s1", "s2", "s3", "s4"].map((s, i) => [s, `Short answer ${i}`]));
  const m4 = fitPanel([...["s0", "s1", "s2", "s3"].map((s) => fitBubble(shorts[s], [s])), fitBubble("+1 more write-in", ["s4"], { more: true })]);
  assert.ok(fitFails(m4, { writers: shorts, anonymous: [] }).includes('4 whole answers beside a "+N more" bubble, at most 3'));
});

// Codex Re-Check on PR #116 @ 89f22b9 (P2): every bubble draws exactly the faces the UI renders (`Pickers`: all of them up
// to the cap, else cap − 1 plus `+k`), so a strip that hides every face behind `+k` fails.
test("fit: '+8 more' with no faces and '+8' fails; a whole answer hiding its faces fails", () => {
  const m = fitPanel([fitBubble("+8 more write-ins", seats8, { more: true, faces: [], moreFaces: 8 })]);
  assert.deepEqual(fitFails(m, { writers: longFit, anonymous: [] }), ['"+8 more write-ins" draws 0 faces, not 8']);
  const two = { s0: "Hide in the garage", s1: "Hide in the garage" };
  const hidden = fitPanel([fitBubble("Hide in the garage", ["s0", "s1"], { faces: [], moreFaces: 2 })]);
  assert.deepEqual(fitFails(hidden, { writers: two, anonymous: [] }), ['"Hide in the garage" draws 0 faces, not 2']);
  // Five authors in a whole bubble: 3 faces + "+2" (the cap of 4 keeps a slot for the +k chip).
  const five = Object.fromEntries(["s0", "s1", "s2", "s3", "s4"].map((s) => [s, "Hide in the garage"]));
  const crowd = (faces) => fitPanel([fitBubble("Hide in the garage", Object.keys(five), { faces, moreFaces: 5 - faces.length })]);
  assert.deepEqual(fitFails(crowd(["s0", "s1", "s2"]), { writers: five, anonymous: [] }), []);
  assert.deepEqual(fitFails(crowd(["s0", "s1"]), { writers: five, anonymous: [] }), ['"Hide in the garage" draws 2 faces, not 3']);
});

// Codex review on PR #116 @ 5cfeb13: the face-count check skipped strips past the cap, so 13 authors drawn as 13 faces
// and no "+k" passed although `Pickers` caps the "+N more" strip at 12 (11 faces + "+2").
test("fit: '+13 more' drawing all 13 faces with no '+k' fails the 12-face cap", () => {
  const writers13 = Object.fromEntries([...Array(13).keys()].map((i) => [`s${i}`, `${i}`.padEnd(140, "w")]));
  const seats13 = Object.keys(writers13);
  const over = fitPanel([fitBubble("+13 more write-ins", seats13, { more: true, faces: seats13, moreFaces: 0 })]);
  assert.deepEqual(fitFails(over, { writers: writers13, anonymous: [] }), ['"+13 more write-ins" draws 13 faces, not 11']);
  const capped = fitPanel([fitBubble("+13 more write-ins", seats13, { more: true, faces: seats13.slice(0, 11), moreFaces: 2 })]);
  assert.deepEqual(fitFails(capped, { writers: writers13, anonymous: [] }), []);
});

// Merge gate + `rr-verify fit` on PR #116 @ bf1559e: at 1920×1080 the "Next in Ns" pill sat 24px under the panel
// (`countdown.visible: false`) and the fit check passed anyway; at 1280×720 the reveal board clipped the scoreboard
// inside its own box (#127's `overflow: clip`), which only showed once it also ran past the panel.
test("fit: the 'Next in Ns' pill off the panel fails", () => {
  const m = { ...fitGood(), countdown: { visible: false, bottom: 1076, panelBottom: 1052 } };
  assert.deepEqual(fitFails(m, fitCase), ['the "Next in Ns" pill runs 24px past the panel']);
  assert.deepEqual(fitFails({ ...fitGood(), countdown: { visible: true, bottom: 674, panelBottom: 692 } }, fitCase), []);
});

test("fit: a part cut by the reveal board's own clip, or a write-in list past the parade's box, fails", () => {
  const board = { top: 100, bottom: 600, left: 0, right: 576, margin: 6 };
  const footer = 'footer.rr-hs-scores "2 read the room+900 Av…"';
  // The footer runs 66px past the clip; its chip inside goes with it (outermost only).
  const parts = [{ what: footer, rect: { top: 560, bottom: 672, left: 10, right: 500 } }, { what: "li", rect: { top: 640, bottom: 670, left: 20, right: 90 }, within: [0] }];
  assert.deepEqual(fitFails({ ...fitGood(), board, boardParts: parts }, fitCase), [`${footer} is cut 66px by the reveal board's bottom clip`]);
  assert.deepEqual(fitFails({ ...fitGood(), paradeOver: 22 }, fitCase), ["the write-in bubbles run 22px past the parade's box"]);
  assert.deepEqual(fitFails({ ...fitGood(), paradeOver: 2, board, boardParts: [] }, fitCase), []);
});

test("feud: the scoreboard or the 'Next in Ns' pill off the panel, or bubbles past the parade's box, fail the reveal", () => {
  const ok = { scoresInside: true, advanceInside: true, paradeOver: 0 };
  assert.deepEqual(revealLayoutFails(ok), []);
  assert.deepEqual(revealLayoutFails({ ...ok, scoresInside: false }), ["the scoreboard runs off the panel"]);
  assert.deepEqual(revealLayoutFails({ ...ok, advanceInside: false }), ['the "Next in Ns" pill runs off the panel']);
  assert.deepEqual(revealLayoutFails({ ...ok, paradeOver: 30 }), ["the write-in bubbles run 30px past the parade's box"]);
});

// The journey's unbroken answer must be one the TV keeps whole (model.ts keeps the narrowest answers, #136), or the
// "shows whole and wraps" check can never pass: "Aaaaargh…h" ranked widest of the six and always folded.
test("feud: the unbroken 140-character answer is the one the TV keeps whole when it has room for one", async () => {
  const { writeIns, writeInParade } = await import("../../../../../apps/web/src/acts/hotSeat/model.ts");
  const seats = ["grandpa-hal", "mom-claire", "dad-dave", "aunt-maya", "uncle-leo", "cousin-zoe"];
  const lastWords = ["Nana", "Tita", "Lolo", "Pops", "Mimi", "Abby"];
  const reveal = { customAnswers: [], textAnswers: seats.map((seatId, i) => ({ seatId, text: seatId === "aunt-maya" ? UNBROKEN_WRITE_IN : longWriteIn(lastWords[i]) })) };
  for (const room of [1, 2]) assert.ok(writeInParade(writeIns(reveal), room).shown.some((w) => w.text === UNBROKEN_WRITE_IN), `room ${room}`);
  assert.equal(UNBROKEN_WRITE_IN.length, 140);
  assert.doesNotMatch(UNBROKEN_WRITE_IN, /\s/);
});

// Codex on PR #116 @ b7841ce (1): an auto-advance reveal with no "Next in Ns" pill at all (`countdown: null`, no
// `.rr-advance`) passed both the fit check and the feud reveal check.
test("fit: an auto-advance reveal with no 'Next in Ns' pill fails; a reveal that doesn't auto-advance may lack it", () => {
  const missing = ['the "Next in Ns" pill is missing from an auto-advance reveal'];
  assert.deepEqual(fitFails({ ...fitGood(), countdown: null }, fitCase), missing);
  assert.deepEqual(fitFails({ ...fitGood(), countdown: null }, { ...fitCase, advance: true }), missing);
  assert.deepEqual(fitFails({ ...fitGood(), countdown: null }, { ...fitCase, advance: false }), []);
});

const feudGeo = (extra = {}) => ({
  panel: { top: 40, bottom: 700, left: 0, right: 600 },
  bottom: 701,
  clip: { top: 100, bottom: 640, left: 12, right: 576 },
  clipMargin: 6,
  scores: [{ top: 560, bottom: 620, left: 20, right: 570 }],
  advance: { top: 650, bottom: 690, left: 200, right: 400 },
  ...extra,
});

test("feud: an auto-advance reveal with no 'Next in Ns' pill fails", () => {
  assert.equal(advanceInsideOf(feudGeo()), true);
  assert.equal(advanceInsideOf(feudGeo({ advance: null })), false);
  assert.deepEqual(revealLayoutFails({ scoresInside: true, advanceInside: advanceInsideOf(feudGeo({ advance: null })) }), ['the "Next in Ns" pill runs off the panel']);
});

// Codex on PR #116 @ b7841ce (2): both checks compared only top/bottom against the reveal board's clip, so a chip cut
// off past the board's right (576 + 6px clip margin vs 596) or left edge passed.
test("fit: a part past the reveal board's right or left clip fails; within the clip margin passes", () => {
  const board = { top: 100, bottom: 640, left: 12, right: 576, margin: 6 };
  const chip = (left, right) => [{ what: "li", rect: { top: 580, bottom: 610, left, right } }];
  assert.deepEqual(boardCutOf(board, chip(500, 596)), [{ what: "li", side: "right", by: 14 }]);
  assert.deepEqual(boardCutOf(board, chip(-10, 80)), [{ what: "li", side: "left", by: 16 }]);
  assert.deepEqual(boardCutOf(board, chip(6, 582)), []);
  assert.deepEqual(fitFails({ ...fitGood(), board, boardParts: chip(500, 596) }, fitCase), ["li is cut 14px by the reveal board's right clip"]);
  assert.deepEqual(fitFails({ ...fitGood(), board, boardParts: chip(-10, 80) }, fitCase), ["li is cut 16px by the reveal board's left clip"]);
  assert.deepEqual(fitFails({ ...fitGood(), board, boardParts: chip(6, 582) }, fitCase), []);
  // A board that doesn't clip cuts nothing.
  assert.deepEqual(boardCutOf(null, chip(500, 596)), []);
});

test("feud: a score chip past the reveal board's right or left clip fails; within the clip margin passes", () => {
  const chip = (left, right) => feudGeo({ scores: [{ top: 560, bottom: 620, left: 20, right: 570 }, { top: 580, bottom: 610, left, right }] });
  assert.equal(scoresInsideOf(feudGeo()), true);
  assert.equal(scoresInsideOf(chip(500, 596)), false);
  assert.equal(scoresInsideOf(chip(-10, 80)), false);
  assert.equal(scoresInsideOf(chip(6, 582)), true);
  assert.deepEqual(revealLayoutFails({ scoresInside: scoresInsideOf(chip(500, 596)), advanceInside: true }), ["the scoreboard runs off the panel"]);
  // Past the clip's bottom still fails; no scoreboard at all passes.
  assert.equal(scoresInsideOf(feudGeo({ scores: [{ top: 560, bottom: 660, left: 20, right: 570 }] })), false);
  assert.equal(scoresInsideOf(feudGeo({ scores: [] })), true);
});
