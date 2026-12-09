// Class C proof: the versioned-commands rule fails on the real unversioned commands behind #159 / #164 findings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureTree, runRules } from './lib.mjs';
import rule, { pacedTypes } from './rules/versioned-commands.mjs';

// crates/server/src/host.rs at 3170037 (PR #164): the new host-phone command enum copied ShowGmCommand's optional
// versions, so a Start Show tap without one restarted a live show (P2, reported in two reviews).
const PR164_HOST_RS = `
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum HostCommand {
    /// Refused unless the room is in the lobby (PR #164: a late tap never
    /// replaces a run that has begun), checked where the show is mutated.
    ShowStart {
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowNext {
        #[serde(default)]
        expect_version: Option<u64>,
    },
    ShowTimerPause {
        paused: bool,
        expect_version: u64,
    },
}
`;

// packages/protocol/src/show.ts at 3170037 (PR #164): the matching protocol line.
const PR164_SHOW_TS = `
export type ShowGmClientMessage =
  | { type: "show-start"; expectVersion?: number }
  | { type: "show-next"; expectVersion: number };
`;

// crates/server/src/show.rs on master (#159 P2 "ShowJumpAct carries no expectVersion"), as a new enum would copy it.
const PR159_JUMP_ACT = `
pub enum StudioGmCommand {
    ShowJumpAct {
        phase: ShowPhase,
    },
}
`;

// .claude/skills/verify-rewind-rumble/scripts/journeys/act4.mjs:264 on master: the journey drove a raw unversioned
// show-next that no real host page can send.
const ACT4_JOURNEY = `
        gm.send({ type: "show-jump-act", phase: "act4_save_2026" });
        await until(async () => (await showOf(s)).phase === "act4_save_2026", { what: "Act 4", timeout: 10_000 });
        gm.send({ type: "show-next" });
`;

const run = (files) => runRules([rule], fixtureTree(files), {}, { today: '2026-12-08' }).problems;

test('PR #164: a host command enum with optional (or no) versions is refused, pointing at u64', () => {
  const p = run({ 'crates/server/src/host.rs': PR164_HOST_RS });
  assert.equal(p.length, 2, p.join('\n'));
  assert.match(p[0], /^crates\/server\/src\/host\.rs:7: \[versioned-commands\] new instance: `HostCommand::ShowStart` takes `expect_version: Option<u64>`/);
  assert.match(p[1], /HostCommand::ShowNext/);
  assert.match(p[0], /fix: .*expect_version: u64/);
});

test('#159: a show command with no version at all is refused', () => {
  const p = run({ 'crates/server/src/studio.rs': PR159_JUMP_ACT });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /StudioGmCommand::ShowJumpAct` carries no `expect_version`/);
});

test('PR #164: an optional expectVersion in the TypeScript protocol is refused', () => {
  const p = run({ 'packages/protocol/src/show.ts': PR164_SHOW_TS });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /^packages\/protocol\/src\/show\.ts:3: .*`show-start` makes `expectVersion` optional/);
});

test('act4 journey on master: a raw unversioned send of a paced command is refused; a versioned one passes', () => {
  const show = 'export type ShowGmClientMessage =\n  | { type: "show-next"; expectVersion: number }\n  | { type: "show-jump-act"; phase: ShowPhase };\n';
  const journey = '.claude/skills/verify-rewind-rumble/scripts/journeys/act4.mjs';
  const p = run({ 'packages/protocol/src/show.ts': show, [journey]: ACT4_JOURNEY });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /act4\.mjs:4: \[versioned-commands\] new instance: sends `\{ type: "show-next" \}` without `expectVersion`/);
  const fixed = ACT4_JOURNEY.replace('{ type: "show-next" }', '{ type: "show-next", expectVersion: (await showOf(s)).version }');
  assert.deepEqual(run({ 'packages/protocol/src/show.ts': show, [journey]: fixed }), []);
  assert.deepEqual(run({ 'packages/protocol/src/show.ts': show, [journey]: '// gm.send({ type: "show-next" })\n' }), []);
});

test('the paced set is read from the protocol (every message that carries expectVersion)', () => {
  const paced = pacedTypes('  | { type: "show-start" }\n  | { type: "show-next"; expectVersion: number }\n  | { type: "show-feud-reveal"; tile: number; expectVersion: number }\n');
  assert.deepEqual([...paced].sort(), ['show-feud-reveal', 'show-next']);
});

test('test modules, comments and room commands are out of scope', () => {
  const ok = `
pub enum ShowRoomCommand { ShowBuzz { round_id: String } }
// pub enum FakeGmCommand { A }
#[cfg(test)]
mod tests { }
`;
  assert.deepEqual(run({ 'crates/server/src/x.rs': ok }), []);
});

test('an expected value in an assertion is not a send; the send beside it still is', () => {
  const show = 'export type ShowGmClientMessage =\n  | { type: "show-next"; expectVersion: number };\n';
  const bots = 'assert.deepEqual(lastReceived, { type: "show-next" });\nexpect(sent[0]).toEqual({ type: "show-next" });\ngm.send({ type: "show-next" });\n';
  const p = run({ 'packages/protocol/src/show.ts': show, 'scripts/playtest-bots.mjs': bots });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /^scripts\/playtest-bots\.mjs:3: /);
});

test('#[serde(default)] on a u64 expect_version is as optional as Option<u64>', () => {
  const rs = 'pub enum HostCommand {\n    ShowNext {\n        #[serde(default)]\n        expect_version: u64,\n    },\n    ShowSkip {\n        expect_version: u64,\n    },\n}\n';
  const p = run({ 'crates/server/src/host.rs': rs });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /host\.rs:2: .*`HostCommand::ShowNext` takes a `#\[serde\(default\)\]` `expect_version`/);
});
