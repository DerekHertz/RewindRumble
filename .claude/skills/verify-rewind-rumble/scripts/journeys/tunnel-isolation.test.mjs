// #137 round 1: the tunnel-isolation journey's http-probes.json must not keep the live room join code or an
// invite token (proof folders get attached to PRs and shared).
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/tunnel-isolation.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { redactProbe } from "./tunnel-isolation.mjs";

const SECRETS = ["K7M2Q9XA", "tok_abcdefghijklmnop"];

test("room and invite query values are redacted from the url", () => {
  const e = redactProbe({ url: "http://127.0.0.1:4002/play?room=K7M2Q9XA&x=1", body: "" }, SECRETS);
  assert.equal(e.url, "http://127.0.0.1:4002/play?room=<redacted>&x=1");
  const i = redactProbe({ url: "http://127.0.0.1:4002/submit?invite=tok_abcdefghijklmnop", body: "" }, SECRETS);
  assert.equal(i.url, "http://127.0.0.1:4002/submit?invite=<redacted>");
});

test("a wrong code in the url is redacted too (it is still a code-shaped value)", () => {
  assert.equal(redactProbe({ url: "/api/room/info?room=00000000", body: "" }, SECRETS).url, "/api/room/info?room=<redacted>");
});

test("tokens in a path and the code or joinUrl in a body are redacted", () => {
  const e = redactProbe(
    {
      url: "http://127.0.0.1:4002/api/submit/tok_abcdefghijklmnop/session",
      body: '{"code":"K7M2Q9XA","epoch":1,"joinUrl":"http://192.168.1.10:3002/play?room=K7M2Q9XA"}',
    },
    SECRETS,
  );
  assert.equal(e.url, "http://127.0.0.1:4002/api/submit/<redacted>/session");
  assert.ok(!e.body.includes("K7M2Q9XA"), e.body);
  assert.ok(!e.body.includes("192.168.1.10"), e.body);
  assert.match(e.body, /"code":"<redacted>"/);
  assert.match(e.body, /"joinUrl":"<redacted>"/);
});

test("an empty joinUrl (guest listener) stays visibly empty", () => {
  assert.match(redactProbe({ url: "/x", body: '{"joinUrl":""}' }, SECRETS).body, /"joinUrl":""/);
});

test("other fields are kept as they are", () => {
  const e = redactProbe({ label: "l", url: "/api/health", method: "GET", status: 200, body: '{"mode":"gm"}' }, SECRETS);
  assert.deepEqual(e, { label: "l", url: "/api/health", method: "GET", status: 200, body: '{"mode":"gm"}' });
});
