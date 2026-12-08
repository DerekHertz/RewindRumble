// DER-77: the feud journey's rep checks (`isRep`, `repOf`, `repPhoneFails`), Personal Jeopardy's answer-key spoiler
// check (`jeopardyLeaks`) and payout check (`jeopardyPayoutFails`), and the fit check's Jeopardy verdict
// (`jeopardyFitFails`), pinned with the failures they must catch.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-der77.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { jeopardyLeaks, jeopardyPayoutFails, repOf, repPhoneFails } from "./feud.mjs";
import { FIT_SIZES, JEOPARDY_FIT_SIZES, jeopardyFitFails } from "./hotseat-fit.mjs";
import { isRep } from "./show.mjs";

const faceoff = { faceoffGoldSeatId: "sam", faceoffCoralSeatId: "rose", teams: { gold: ["sam", "hal"], coral: ["rose", "zoe"] } };

test("reps: only the two faceoff seats are reps; no seat or no board is never a rep", () => {
  assert.equal(isRep(faceoff, "sam"), true);
  assert.equal(isRep(faceoff, "rose"), true);
  assert.equal(isRep(faceoff, "hal"), false);
  assert.equal(isRep(faceoff, null), false);
  assert.equal(isRep(undefined, "sam"), false);
  // Before the reps are picked (both unset), an unset seat must not match an unset rep.
  assert.equal(isRep({}, undefined), false);
});

test("reps: each team's rep, or null for an unknown team or an empty board", () => {
  assert.equal(repOf(faceoff, "gold"), "sam");
  assert.equal(repOf(faceoff, "coral"), "rose");
  assert.equal(repOf(faceoff, "purple"), null);
  assert.equal(repOf({}, "gold"), null);
  assert.equal(repOf(undefined, "coral"), null);
});

test("rep phone: a rep with an enabled buzzer and no spectator line passes", () => {
  assert.deepEqual(repPhoneFails({ buzzer: true, enabled: true, spectator: false }, { rep: true }), []);
});

test("rep phone: a rep with no buzzer, a disabled one, or told to cheer fails", () => {
  assert.deepEqual(repPhoneFails({ buzzer: false, spectator: false }, { rep: true }), ["the rep has no buzzer"]);
  assert.deepEqual(repPhoneFails({ buzzer: true, enabled: false }, { rep: true }), ["the rep's buzzer is disabled"]);
  assert.deepEqual(repPhoneFails({ buzzer: false, spectator: true }, { rep: true }), ["the rep has no buzzer", "the rep is told to cheer"]);
});

test("non-rep phone: the spectator line and no buzzer passes; a buzzer or no spectator line fails", () => {
  assert.deepEqual(repPhoneFails({ buzzer: false, spectator: true }, { rep: false }), []);
  assert.deepEqual(repPhoneFails({ buzzer: true, spectator: true }, { rep: false }), ["a non-rep has a buzzer"]);
  assert.deepEqual(repPhoneFails({ buzzer: false, spectator: false }, { rep: false }), ["a non-rep has no spectator line"]);
});

test("subject phone: the clue's subject sees the 'about you' line, not a buzzer or the spectator line", () => {
  assert.deepEqual(repPhoneFails({ buzzer: false, subject: true }, { rep: false, subject: true }), []);
  assert.deepEqual(repPhoneFails({ buzzer: false, spectator: true }, { rep: false, subject: true }), ["the clue's subject is not told it's about them"]);
  assert.deepEqual(repPhoneFails({ buzzer: true, subject: true }, { rep: false, subject: true }), ["a non-rep has a buzzer"]);
});

const publicBoard = (extra = {}) => ({
  phase: "clue",
  cluesLeft: 11,
  categories: [{ title: "Sam Lore", clues: [{ value: 200, solved: false }, { value: 400, solved: true, winnerTeam: "gold" }] }],
  active: { category: 0, row: 0, categoryTitle: "Sam Lore", value: 200, clue: "Who hid the remote?" },
  teams: faceoff.teams,
  teamScores: { gold: 400, coral: 0 },
  ...extra,
});

test("jeopardy: a public board with no answer key leaks nothing; no board leaks nothing", () => {
  assert.deepEqual(jeopardyLeaks(publicBoard()), []);
  assert.deepEqual(jeopardyLeaks(undefined), []);
});

test("jeopardy: an answer, a subject, or the GM's cursor anywhere on the board leaks", () => {
  const leaked = publicBoard({
    active: { ...publicBoard().active, answer: "Grandpa Hal", subjectSeatId: "hal" },
    categories: [{ title: "Sam Lore", subjectName: "Sam", clues: [{ value: 200, solved: false }] }],
    activeCategory: 0,
  });
  assert.deepEqual(jeopardyLeaks(leaked), ["$.categories[0].subjectName", "$.active.answer", "$.active.subjectSeatId", "$.activeCategory"]);
  assert.deepEqual(jeopardyLeaks({ phase: "board", jeopardyBoard: [] }), ["$.jeopardyBoard"]);
});

test("jeopardy: the revealed answer leaks before the clue is over, and is allowed once it is", () => {
  for (const phase of ["clue", "answering", "rebound", "board"]) assert.deepEqual(jeopardyLeaks(publicBoard({ phase, revealedAnswer: "Hal" })), [`$.revealedAnswer while ${phase}`]);
  assert.deepEqual(jeopardyLeaks(publicBoard({ phase: "revealed", revealedAnswer: "Hal" })), []);
});

test("jeopardy payout: each winning-team member gets the team total; a zero team pays nobody", () => {
  const board = { teams: faceoff.teams, teamScores: { gold: 1200, coral: 0 } };
  assert.deepEqual(jeopardyPayoutFails(board, { sam: 1200, hal: 1200 }), []);
  assert.deepEqual(jeopardyPayoutFails({ teams: faceoff.teams, teamScores: { gold: 0, coral: 0 } }, {}), []);
});

test("jeopardy payout: a missing member, a wrong amount, or a seat paid without a winning team fails", () => {
  const board = { teams: faceoff.teams, teamScores: { gold: 1200, coral: 600 } };
  assert.deepEqual(jeopardyPayoutFails(board, { sam: 1200, hal: 1200, rose: 600 }), ["zoe got 0, not 600"]);
  assert.deepEqual(jeopardyPayoutFails(board, { sam: 1200, hal: 600, rose: 600, zoe: 600 }), ["hal got 600, not 1200"]);
  assert.deepEqual(jeopardyPayoutFails({ teams: faceoff.teams, teamScores: { gold: 1200, coral: 0 } }, { sam: 1200, hal: 1200, rose: 200 }), ["rose got 200 without a winning team"]);
});

test("jeopardy fit: checked at 1280×720, 1920×1080 and 4K; the reveal sizes stay at two", () => {
  assert.deepEqual(
    JEOPARDY_FIT_SIZES.map((s) => `${s.width}x${s.height}`),
    ["1280x720", "1920x1080", "3840x2160"],
  );
  assert.equal(FIT_SIZES.length, 2);
});

const panel = (extra = {}) => ({ panel: [40, 700], panelOut: 0, clipped: [], ...extra });
const grid = (extra = {}) => ({ stage: true, phase: "board", board: { top: 100, bottom: 600, left: 0, right: 900 }, squares: 12, squaresOut: 0, cut: [], clue: null, photo: null, answer: false, overlap: 0, final: false, ...extra });
const card = (extra = {}) => grid({ phase: "answering", board: null, squares: 0, clue: { hasPhoto: true }, photo: { loaded: true, inside: true }, ...extra });
const wantBoard = { phase: "board", onBoard: true, squares: 12, photo: false, answer: false };
const wantPhoto = { phase: "answering", onBoard: false, squares: 12, photo: true, answer: false };

test("jeopardy fit: a whole grid, a photo clue inside its card, a revealed answer and the final board pass", () => {
  assert.deepEqual(jeopardyFitFails(panel(), grid(), wantBoard), []);
  assert.deepEqual(jeopardyFitFails(panel(), card(), wantPhoto), []);
  assert.deepEqual(jeopardyFitFails(panel(), card({ phase: "revealed", answer: true }), { ...wantPhoto, phase: "revealed", answer: true }), []);
  assert.deepEqual(jeopardyFitFails(panel(), card({ clue: { hasPhoto: false }, photo: null, phase: "rebound" }), { ...wantPhoto, phase: "rebound", photo: false }), []);
  assert.deepEqual(jeopardyFitFails(panel(), grid({ phase: "done", final: true }), { ...wantBoard, phase: "done" }), []);
});

test("jeopardy fit: the panel past its zone, a clipped part, cut text, or a missing / short / spilling grid fails", () => {
  assert.deepEqual(jeopardyFitFails({ error: "no TV panel" }, grid(), wantBoard), ["not measured: no TV panel"]);
  assert.deepEqual(jeopardyFitFails(panel(), { stage: false }, wantBoard), ["no Jeopardy stage on the panel"]);
  assert.deepEqual(
    jeopardyFitFails(panel({ panelOut: 30, clipped: [{ what: "p.rr-hs-jp-banner", side: "bottom", by: 12 }] }), grid({ cut: [{ what: 'p.rr-hs-jp-cat "Pop Culture Throwback"' }] }), wantBoard),
    ["the panel runs 30px past the stage zone or the screen", "p.rr-hs-jp-banner runs 12px past the panel's bottom edge", 'p.rr-hs-jp-cat "Pop Culture Throwback" is cut off inside its own box'],
  );
  assert.deepEqual(jeopardyFitFails(panel(), grid({ board: null }), wantBoard), ["the board grid is missing"]);
  assert.deepEqual(jeopardyFitFails(panel(), grid({ squares: 9, squaresOut: 3 }), wantBoard), ["9 squares on the grid, not 12", "3 square(s) sit outside the grid"]);
  assert.deepEqual(jeopardyFitFails(panel(), grid({ phase: "done" }), { ...wantBoard, phase: "done" }), ["the final note is missing"]);
});

test("jeopardy fit: a wrong photo flag, an undrawn or spilling photo, a missing or early answer, or an overlap fails", () => {
  assert.deepEqual(jeopardyFitFails(panel(), card({ clue: null }), wantPhoto), ["the clue card is missing"]);
  assert.deepEqual(jeopardyFitFails(panel(), card({ clue: { hasPhoto: false } }), wantPhoto), ["the clue card says data-has-photo=false, not true"]);
  assert.deepEqual(jeopardyFitFails(panel(), card({ photo: { loaded: false, inside: true } }), wantPhoto), ["the clue's photo is not drawn"]);
  assert.deepEqual(jeopardyFitFails(panel(), card({ photo: null }), wantPhoto), ["the clue's photo is not drawn"]);
  assert.deepEqual(jeopardyFitFails(panel(), card({ photo: { loaded: true, inside: false } }), wantPhoto), ["the photo runs out of the clue card"]);
  assert.deepEqual(jeopardyFitFails(panel(), card({ phase: "revealed" }), { ...wantPhoto, phase: "revealed", answer: true }), ["the revealed answer box is missing"]);
  assert.deepEqual(jeopardyFitFails(panel(), card({ answer: true }), wantPhoto), ["an answer box before the clue is over"]);
  assert.deepEqual(jeopardyFitFails(panel(), card({ overlap: 18 }), wantPhoto), ["the clue card overlaps the reps / status footer by 18px"]);
  assert.deepEqual(jeopardyFitFails(panel(), card({ phase: "board" }), wantPhoto), ["the stage shows phase board, not answering"]);
});
