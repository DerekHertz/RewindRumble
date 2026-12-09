// Class A proof: the late-attribution rule fails on the real payouts behind PR #164's two P2 findings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureTree, runRules } from './lib.mjs';
import rule from './rules/late-attribution.mjs';

// crates/server/src/show_feud.rs on master (feud_resolve_now): the bank goes to whoever is on the winning team when
// the board resolves. #164 round 1 P2: "Shuffling teams can transfer points already earned".
const FEUD_RESOLVE = `
impl Show {
    pub(super) fn feud_resolve_now(&mut self) {
        let winner = p.winner.filter(|_| p.bank > 0);
        let members: Vec<String> = match winner {
            Some(t) => self.feud_teams.iter().filter(|(_, x)| **x == t).map(|(s, _)| s.clone()).collect(),
            None => vec![],
        };
        let each = i64::from(bank).saturating_mul(FEUD_POINT_SCALE);
        let points: BTreeMap<String, i64> = members.iter().map(|s| (s.clone(), each)).collect();
    }
}
`;

// crates/server/src/show_jeopardy.rs on master (jeopardy_resolve_now). #164 round 2 P2: "A guest replacement can
// still redirect unpaid board points".
const JEOPARDY_RESOLVE = `
impl Show {
    pub(super) fn jeopardy_resolve_now(&mut self) {
        let points: BTreeMap<String, i64> = self.feud_teams.iter().filter(|(_, t)| total(**t) > 0).map(|(s, t)| (s.clone(), total(*t))).collect();
        let winners: Vec<String> = self.feud_teams.iter().filter(|(_, t)| leaders.contains(t)).map(|(s, _)| s.clone()).collect();
    }
}
`;

// crates/server/src/show.rs on master: the safe shape, paying the seats recorded when the points were earned.
const AWARD_TEAM = `
impl Show {
    fn award_team(&mut self, coop: &Coop) {
        for seat in &coop.contributors {
            *self.scores.entry(seat.clone()).or_default() += p;
        }
    }
    fn shuffle(&mut self, ctx: &ShowCtx) {
        for s in ctx.seats { self.feud_teams.insert(s.clone(), FeudTeam::Gold); }
    }
}
`;

const run = (files) => runRules([rule], fixtureTree(files), {}, { today: '2026-12-08' }).problems;

test('#164 P2: the Feud bank paid to the live team map is refused, pointing at earn-time records', () => {
  const p = run({ 'crates/server/src/show_feud.rs': FEUD_RESOLVE });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /^crates\/server\/src\/show_feud\.rs:6: \[late-attribution\] new instance: `feud_resolve_now` pays points and reads `feud_teams`/);
  assert.match(p[0], /fix: record the earning seats when the points are earned/);
});

test('#164 P2: both Jeopardy reads of the live team map are refused', () => {
  const p = run({ 'crates/server/src/show_jeopardy.rs': JEOPARDY_RESOLVE });
  assert.deepEqual(p.map((x) => x.split(':').slice(0, 2).join(':')), ['crates/server/src/show_jeopardy.rs:4', 'crates/server/src/show_jeopardy.rs:5']);
});

test('paying an earn-time record passes; reading the roster outside a payout passes', () => {
  assert.deepEqual(run({ 'crates/server/src/show.rs': AWARD_TEAM }), []);
});

test('a recorded instance passes until a second read of the live map appears in the same payout', () => {
  const key = 'crates/server/src/show_feud.rs | fn feud_resolve_now reads feud_teams | Some(t) => self.feud_teams.iter().filter(|(_, x)| **x == t).map(|(s, _)| s.clone()).collect(),';
  const known = { 'late-attribution': { instances: { [key]: 1 } } };
  const tree = (t) => fixtureTree({ 'crates/server/src/show_feud.rs': t });
  assert.deepEqual(runRules([rule], tree(FEUD_RESOLVE), known, { today: '2026-12-08' }).problems, []);
  const worse = FEUD_RESOLVE.replace('let each', 'let n = self.feud_teams.len();\n        let each');
  const p = runRules([rule], tree(worse), known, { today: '2026-12-08' }).problems;
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /show_feud\.rs:9: \[late-attribution\] new instance/);
});

// Review of #167: a read-only scoreboard that groups the current scores by team is a summary, not a payout.
const SCOREBOARD = `
impl Show {
    pub fn team_scores(&self) -> BTreeMap<String, i64> {
        let mut out: BTreeMap<String, i64> = BTreeMap::new();
        for (seat, team) in &self.feud_teams {
            *out.entry(team.to_string()).or_default() += self.scores.get(seat).copied().unwrap_or(0);
        }
        out
    }
}
`;

test('a read-only (&self) scoreboard that reads the team map passes; the same body taking &mut self fails', () => {
  assert.deepEqual(run({ 'crates/server/src/show.rs': SCOREBOARD }), []);
  const p = run({ 'crates/server/src/show.rs': SCOREBOARD.replace('(&self)', '(&mut self)').replace('let mut out', 'self.scores.entry(String::new());\n        let mut out') });
  assert.equal(p.length, 1, p.join('\n'));
});
