// Class B proof: the lock-registry rule fails on the real locks behind the PR #164 / #165 race findings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureTree, runRules } from './lib.mjs';
import rule from './rules/lock-registry.mjs';

// crates/server/src/host.rs at 3170037 (PR #164): the pairing epoch lived here and was checked under this mutex
// while the show changed under the lobby lock ("check then drop the lock then act", reported three times).
const PR164_HOST_RS = `
/// The pairing state: at most one pending code and one paired phone.
#[derive(Debug)]
pub struct HostPairing {
    limits: HostLimits,
    state: Mutex<PairState>,
    attempts: RateLimiter,
}

impl HostPairing {
    pub fn new(limits: HostLimits) -> Self {
        Self { limits, state: Mutex::new(PairState::default()), attempts }
    }
}
`;

// crates/server/src/gm_device.rs at e575b7f (PR #165): a revoke waits for every paired request on this gate.
const PR165_GM_DEVICE_RS = `
pub struct GmDevices {
    limits: HostLimits,
    state: Mutex<DeviceState>,
    attempts: RateLimiter,
    /// Read: a paired device's request or \`/ws/gm\` frame in flight. Write: a revoke.
    gate: Arc<RwLock<()>>,
}
`;

const run = (files) => runRules([rule], fixtureTree(files), {}, { today: '2026-12-08' }).problems;

test('PR #164: a pairing mutex beside the lobby lock is refused, pointing at LobbyState', () => {
  const p = run({ 'crates/server/src/host.rs': PR164_HOST_RS });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /^crates\/server\/src\/host\.rs:6: \[lock-registry\] new instance: `state: Mutex/);
  assert.match(p[0], /LobbyState/);
});

test('PR #165: the device mutex and the revoke gate are both refused', () => {
  const p = run({ 'crates/server/src/gm_device.rs': PR165_GM_DEVICE_RS });
  assert.deepEqual(p.map((x) => x.split(':').slice(0, 2).join(':')), ['crates/server/src/gm_device.rs:4', 'crates/server/src/gm_device.rs:7']);
});

test('constructors, locals, comments and test modules are not declarations', () => {
  const ok = `
fn f() { let m = Mutex::new(1); let a = AtomicU64::new(0); }
// state: Mutex<Comment>,
#[cfg(test)]
mod tests { struct T { s: Mutex<u8> } }
`;
  assert.deepEqual(run({ 'crates/server/src/x.rs': ok }), []);
});

test('an exception on the line, with a reason and expiry, lets a deliberate lock through', () => {
  const text = PR164_HOST_RS.replace('    state: Mutex<PairState>,', '    // rr-allow(lock-registry): leaf lock, never held across the lobby lock (expires 2027-01-31)\n    state: Mutex<PairState>,');
  assert.deepEqual(run({ 'crates/server/src/host.rs': text }), []);
});

test('only crates/server/src is in scope', () => {
  assert.deepEqual(run({ 'verification/blind-drop-explorer/src/world.rs': PR164_HOST_RS }), []);
});

test('the fix says what to do with a lock unrelated to the room (a rate limiter, an id counter)', () => {
  const p = run({ 'crates/server/src/limits.rs': 'pub struct Limiter {\n    buckets: Mutex<HashMap<String, u32>>,\n    next_id: AtomicU64,\n}\n' });
  assert.equal(p.length, 2, p.join('\n'));
  assert.match(p[0], /is a second lock \(or atomic\) beside the lobby lock/);
  assert.match(p[0], /State no room or show decision reads \(a rate limiter, an id counter, a config cache\) may keep its own lock: say so in an rr-allow/);
  assert.match(p[0], /rr-allow\(lock-registry\): <why this one is safe>/);
});

test('a lock field declared inline on the struct line is a declaration too', () => {
  const p = run({ 'crates/server/src/x.rs': 'pub struct Pair { limits: HostLimits, state: Mutex<PairState> }\n' });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /x\.rs:1: \[lock-registry\] new instance: `state: Mutex/);
});
