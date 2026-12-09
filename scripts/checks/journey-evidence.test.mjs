// Class D proof: the journey-evidence rule fails on the real journey code behind #162, #164 and #165 findings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureTree, runRules } from './lib.mjs';
import rule from './rules/journey-evidence.mjs';

const J = '.claude/skills/verify-rewind-rumble/scripts/journeys/';

// host-remote.mjs at 3170037 (PR #164): "the journey's wait and retry loop masks this first-tap failure" (P2).
const PR164_PACE = `
    const pace = async (what) => {
      const before = where(await showOf(s));
      for (let attempt = 1; ; attempt++) {
        await sleep(150);
        await paceBtn.click();
        const moved = await until(async () => (where(await showOf(s)) !== before ? true : null), { what: \`\${what} moves the show\`, timeout: 2_500 }).catch(() => false);
        if (moved) return attempt;
        if (attempt === 3) throw new Error(\`host bar \${what}: three taps never moved the show (\${before})\`);
      }
    };
`;

// host-remote.mjs at e575b7f (PR #165): "journey calls tablet.reload() before checking" (P2).
const PR165_RELOAD = `
      await gm.getByTestId("gm-device-revoke").click();
      await gm.getByTestId("gm-devices-none").waitFor({ timeout: 8_000 });
      await tablet.reload();
      await tablet.getByTestId("gm-device-pair-page").waitFor();
`;

// feud.mjs at d595c5b^ (PR #162 gate red): Who Wrote That?! pinned to Act 3 index 0, broken by a new deck order.
const PR162_FIXED_INDEX = `
      const sh = await openRound("who_wrote_that");
      proof.check("server: the imported quote is the open Who Wrote That?! round (index 0, Act 3's first opinion slot)", sh.prompt.quote === QUOTE && sh.roundIndex === 0, { roundIndex: sh.roundIndex, quote: sh.prompt.quote });
`;

const run = (files) => runRules([rule], fixtureTree(files), {}, { today: '2026-12-08' }).problems;
const where = (p) => p.map((x) => x.split(': [')[0] + ' ' + /new instance: (\S+)/.exec(x)?.[1]);

test('PR #164: a tap-again loop with a swallowed wait is refused, twice over', () => {
  const p = run({ [`${J}host-remote.mjs`]: PR164_PACE });
  assert.deepEqual(p.map((x) => x.split(': [')[0]), [`${J}host-remote.mjs:7`, `${J}host-remote.mjs:4`]);
  assert.match(p[0], /turns a wait that timed out into a value/);
  assert.match(p[1], /repeats an action until it works/);
  assert.match(p[1], /fix: act once and wait for the server-confirmed result/);
});

test('PR #165: a reload before the check is refused', () => {
  const p = run({ [`${J}host-remote.mjs`]: PR165_RELOAD });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /host-remote\.mjs:4: \[journey-evidence\] new instance: reloads the page/);
});

test('PR #162: a hard-coded round index is refused', () => {
  const p = run({ [`${J}feud.mjs`]: PR162_FIXED_INDEX });
  assert.equal(p.length, 1, where(p).join('\n'));
  assert.match(p[0], /feud\.mjs:3: .*pins a round or card position/);
});

test('acting once and letting the wait fail passes; a catch that rethrows still fails the step', () => {
  const ok = `
    await paceBtn.click();
    await until(async () => (where(await showOf(s)) !== before ? true : null), { what: "moves the show", timeout: 2_500 });
    const steady = await until(() => read(), { timeout }).catch((e) => { if (e instanceof GpuFailure) throw e; return false; });
    for (const seat of SEATS) await phones[seat].getByTestId("go").click();
    await browser.close().catch(() => {});
    const t = await tv.getByTestId("x").textContent().catch(() => null);
    const r = rounds.find((x) => x.kind === "who_wrote_that");
  `;
  assert.deepEqual(run({ [`${J}ok.mjs`]: ok }), []);
});

test('scope: only verify-skill journey scripts, not their tests', () => {
  assert.deepEqual(run({ 'scripts/other.mjs': PR165_RELOAD, [`${J}x.test.mjs`]: PR165_RELOAD }), []);
});

test('a retry counter compared with 0 is not a pinned round; a card index still is', () => {
  const ok = 'const label = retryIndex === 0 ? "first try" : `retry ${retryIndex}`;\nif (attemptIdx === 1) log("again");\n';
  assert.deepEqual(run({ [`${J}ok.mjs`]: ok }), []);
  const p = run({ [`${J}act5.mjs`]: 'const first = sh.cardIndex === 2;\n' });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /act5\.mjs:1: .*pins a round or card position/);
});
