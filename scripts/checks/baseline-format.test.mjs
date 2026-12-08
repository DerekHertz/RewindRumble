// Class F (generated file copied by hand): the merge-gate baseline has one canonical text, and --print-baseline
// prints it. Four commits only restored its format or stripped a BOM after a floor bump (e245ff9, b4b485d, 0f2cac2,
// d289ee0) because --print-baseline printed pretty JSON with a $comment the committed file never had.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { formatBaseline, baselineFromReceipt } from '../merge-gate-lib.mjs';

const FILE = new URL('../merge-gate.baseline.json', import.meta.url);
const canonical = (text) => formatBaseline(JSON.parse(text.replace(/^﻿/, '')).suites);
// Git stores LF; a Windows checkout may show CRLF. Everything else must match byte for byte.
const committed = () => fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');

test('the committed baseline is exactly what --print-baseline prints', () => {
  const text = committed();
  assert.equal(text, canonical(text), 'rewrite scripts/merge-gate.baseline.json with `node scripts/merge-gate.mjs --print-baseline <receipt>` output (or formatBaseline)');
});

test('d289ee0^ (a BOM) and 0f2cac2^ (pretty-printed suites) both fail the check', () => {
  const bom = '﻿{\n  "suites": {\n    "vitest:web": { "tests": 984, "skipped": 0 },\n    "cargo": { "tests": 294, "skipped": 0 }\n  }\n}\n';
  const pretty = '{\n  "suites": {\n    "vitest:web": {\n      "tests": 1113,\n      "skipped": 0\n    },\n    "cargo": {\n      "tests": 321,\n      "skipped": 0\n    }\n  }\n}\n';
  assert.notEqual(bom, canonical(bom));
  assert.notEqual(pretty, canonical(pretty));
  assert.equal(canonical(pretty), '{\n  "suites": {\n    "vitest:web": { "tests": 1113, "skipped": 0 },\n    "cargo": { "tests": 321, "skipped": 0 }\n  }\n}\n');
});

test('a receipt round-trips through formatBaseline', () => {
  const r = { steps: [{ id: 'node-tests', status: 'pass', counts: { passed: 300, skipped: 0 } }, { id: 'lint', status: 'pass' }] };
  const text = formatBaseline(baselineFromReceipt(r));
  assert.deepEqual(JSON.parse(text).suites, { 'node-tests': { tests: 300, skipped: 0 } });
  assert.equal(text, canonical(text));
});
