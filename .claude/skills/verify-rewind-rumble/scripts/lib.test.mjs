// Unit tests for the fail-closed WebGL renderer classifier (issue #58). Run: node --test scripts/lib.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyWebGL, SOFTWARE_GL_DEFAULT_ARGS } from "./lib.mjs";

const probe = (renderer, extra = {}) => ({ kind: "webgl2", lost: false, debugInfo: true, renderer, ...extra });

test("hardware renderers pass and report the unmasked string", () => {
  for (const r of [
    "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Laptop GPU (0x00002820) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)",
    "Mesa Intel(R) Xe Graphics (TGL GT2)",
  ]) {
    assert.deepEqual(classifyWebGL(probe(r)), { ok: true, renderer: r }, r);
  }
  assert.equal(classifyWebGL(probe("ANGLE (AMD, Radeon RX 7600, D3D11)", { kind: "webgl" })).ok, true);
});

test("software renderers fail", () => {
  for (const r of [
    "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
    "Google SwiftShader",
    "llvmpipe (LLVM 15.0.7, 256 bits)",
    "ANGLE (Mesa, llvmpipe (LLVM 17.0.6, 256 bits), OpenGL 4.5)",
    "Microsoft Basic Render Driver",
    "ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "Software Rasterizer",
    "softpipe",
  ]) {
    const v = classifyWebGL(probe(r));
    assert.equal(v.ok, false, r);
    assert.match(v.reason, /software renderer/, r);
  }
});

test("masked, empty, null and generic renderers fail closed", () => {
  for (const r of [null, undefined, "", "   ", "null", "NULL", "undefined", "WebKit WebGL", "WebKit", "WebGL", "WebGL 2.0", "Mozilla", "Google Inc.", "ANGLE", "Unknown", 42]) {
    const v = classifyWebGL(probe(r));
    assert.equal(v.ok, false, String(r));
    assert.match(v.reason, /names no GPU/, String(r));
  }
});

test("a hidden WEBGL_debug_renderer_info fails even with a plausible RENDERER", () => {
  const v = classifyWebGL(probe("WebKit WebGL", { debugInfo: false }));
  assert.equal(v.ok, false);
  assert.match(v.reason, /WEBGL_debug_renderer_info is hidden/);
  assert.equal(classifyWebGL(probe("ANGLE (NVIDIA, RTX 4070, D3D11)", { debugInfo: false })).ok, false);
});

test("a lost context fails as GPU context lost", () => {
  const v = classifyWebGL(probe(null, { lost: true, debugInfo: false }));
  assert.equal(v.ok, false);
  assert.match(v.reason, /GPU context lost/);
  assert.match(classifyWebGL(probe("ANGLE (NVIDIA, RTX 4070, D3D11)", { lost: true })).reason, /GPU context lost/);
});

test("no WebGL at all fails", () => {
  for (const info of [null, undefined, {}, { error: "getContext returned null for webgl2 and webgl" }, { kind: "experimental-webgl", lost: false, debugInfo: true, renderer: "ANGLE (NVIDIA, RTX 4070, D3D11)" }]) {
    const v = classifyWebGL(info);
    assert.equal(v.ok, false, JSON.stringify(info));
    assert.match(v.reason, /WebGL is unavailable/);
  }
});

test("Playwright's software-GL default switch is dropped on every launch", () => {
  assert.deepEqual(SOFTWARE_GL_DEFAULT_ARGS, ["--enable-unsafe-swiftshader"]);
});
