// Unit tests for the fail-closed WebGL renderer classifier (issue #58). Run: node --test scripts/lib.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkSceneGpu, classifyWebGL, envFlag, GpuFailure, guardGpu, isHeaded, Proof, SOFTWARE_GL_DEFAULT_ARGS, until, watchGpuContext } from "./lib.mjs";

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

// ---------------------------------------------------------------------------
// PR #62 round 2 (Codex re-check)
// ---------------------------------------------------------------------------

test("P1: OpenSWR/SWR, LLVM and ANGLE Unknown renderers fail; only real GPU vendors pass", () => {
  for (const r of [
    "SWR (LLVM 12.0.1, 256 bits)",
    "OpenSWR (LLVM 12.0.1, 256 bits)",
    "Gallium 0.4 on SWR",
    "LLVM",
    "ANGLE (Unknown, Unknown, OpenGL)",
    "ANGLE (Unknown, NVIDIA GeForce RTX 3060 Ti Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (NVIDIA, Unknown, D3D11)",
    "ANGLE (Vendor X, Device Y, OpenGL)",
    "Some Future Rasterizer 1.0",
  ]) {
    assert.equal(classifyWebGL(probe(r)).ok, false, r);
  }
  for (const r of [
    "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Ti (0x00002489) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (ATI Technologies Inc., AMD Radeon Pro 5500M OpenGL Engine, OpenGL 4.1)",
    "AMD Radeon RX 6800 XT",
    "Adreno (TM) 740",
    "ANGLE (Qualcomm, Adreno (TM) 690 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "Mali-G78 MC24",
    "ANGLE (ARM, Mali-G710, OpenGL ES 3.2)",
    "Apple GPU",
  ]) {
    assert.equal(classifyWebGL(probe(r)).ok, true, r);
  }
});

/** A fake proof recorder that runs `Proof.prototype.step` without touching the evidence folder. */
function fakeProof() {
  return { checks: [], notes: [], check(name, ok, detail) { this.checks.push({ name, ok: !!ok, detail }); return !!ok; }, note(m) { this.notes.push(m); }, capture: async () => {}, step: Proof.prototype.step };
}
const softwarePage = (renderer = "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)") => ({
  on() {},
  evaluate: async () => ({ kind: "webgl2", lost: false, debugInfo: true, renderer }),
});

test("P1: a software renderer on the live /tv scene aborts the journey instead of recording one failed check", async () => {
  const proof = fakeProof();
  await assert.rejects(checkSceneGpu(proof, softwarePage(), "TV"), GpuFailure);
  const ran = [];
  await assert.rejects(
    (async () => {
      await proof.step("TV renders", async () => {
        ran.push("tv");
        await checkSceneGpu(proof, softwarePage(), "TV");
      });
      await proof.step("journey keeps rendering", async () => ran.push("next"));
    })(),
    GpuFailure,
  );
  assert.deepEqual(ran, ["tv"], "no step runs after a GPU failure");
  assert.ok(proof.checks.some((c) => !c.ok && /software renderer/.test(c.detail)), "the failure is reported");
  assert.equal(proof.checks.filter((c) => !c.ok).length, 2, "one failing check per probe, not a duplicate from step()");
});

/** A Playwright-page mock that records the GPU watcher's hooks and can be closed. */
function mockPage() {
  const handlers = {};
  return {
    exposed: {},
    initScripts: [],
    on(evt, cb) { (handlers[evt] ??= []).push(cb); },
    exposeFunction: async function (name, fn) { this.exposed[name] = fn; },
    addInitScript: async function (fn) { this.initScripts.push(fn); },
    close() { for (const cb of handlers.close ?? []) cb(); },
  };
}
/** A browser-window mock with WebGL canvases, enough for `installGpuLossProbe`. */
function mockWindow(page) {
  class GL {
    constructor(canvas) {
      this.canvas = canvas;
      this.ext = { loseContext: () => canvas.dispatchEvent(new Event("webglcontextlost")) };
    }
    getExtension(name) { return name === "WEBGL_lose_context" ? this.ext : null; }
  }
  class GL2 extends GL {}
  class Canvas extends EventTarget {
    isConnected = true;
    getContext(type) { return type === "2d" ? {} : (this.gl ??= new GL2(this)); }
  }
  const w = { HTMLCanvasElement: Canvas, WebGLRenderingContext: GL, WebGL2RenderingContext: GL2, location: { pathname: "/tv" }, __rrGpuContextLost: page.exposed.__rrGpuContextLost };
  for (const fn of page.initScripts) fn(w);
  return w;
}

test("P2: GPU-loss state is scoped to its page, so a closed lobby page can't poison the next journey", async () => {
  const lobbyPage = mockPage();
  const lobbyWatch = await watchGpuContext(lobbyPage, "/tv");
  const w = mockWindow(lobbyPage);
  const canvas = new w.HTMLCanvasElement();
  canvas.getContext("webgl2");
  canvas.dispatchEvent(new Event("webglcontextlost"));
  await assert.rejects(until(() => true), /GPU context lost on \/tv/);
  assert.ok(lobbyWatch.lost, "the lobby watcher keeps its own record");
  lobbyPage.close(); // the lobby journey closes its browser
  const showPage = mockPage();
  const showWatch = await watchGpuContext(showPage, "/tv");
  assert.equal(await until(() => true), true, "a fresh page is not failed by the previous page's loss");
  assert.equal(showWatch.lost, null);
  showWatch.dispose();
});

test("P2: a canvas that detaches before its webglcontextlost fires is still recorded; deliberate loseContext() is not", async () => {
  const page = mockPage();
  const watch = await watchGpuContext(page, "/tv");
  try {
    const w = mockWindow(page);
    const disposed = new w.HTMLCanvasElement();
    disposed.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext(); // three.js forceContextLoss()
    assert.equal(watch.lost, null, "a deliberate loseContext() is not a GPU failure");
    const scene = new w.HTMLCanvasElement();
    scene.getContext("webgl2");
    scene.isConnected = false; // React unmounted it before the queued event fired
    scene.dispatchEvent(new Event("webglcontextlost"));
    assert.ok(watch.lost, "the loss is recorded even though the canvas is detached");
    assert.equal(watch.lost.path, "/tv");
    assert.ok(w.__rrGpuLoss, "the page keeps its own record too");
  } finally {
    watch.dispose();
  }
});

test("P2: a long wait (e.g. the 45s scene-ready wait) surfaces a GPU loss within ~1s", async () => {
  const page = mockPage();
  const watch = await watchGpuContext(page, "/tv");
  try {
    const w = mockWindow(page);
    const canvas = new w.HTMLCanvasElement();
    canvas.getContext("webgl2");
    const never = new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout 45000ms exceeded")), 45_000).unref());
    setTimeout(() => canvas.dispatchEvent(new Event("webglcontextlost")), 50);
    const t0 = Date.now();
    await assert.rejects(guardGpu(never), (e) => e instanceof GpuFailure && /GPU context lost on \/tv/.test(e.message));
    assert.ok(Date.now() - t0 < 1000, `surfaced in ${Date.now() - t0}ms`);
  } finally {
    watch.dispose();
  }
  assert.equal(await guardGpu(Promise.resolve("ready")), "ready", "with no loss the wait's own result comes back");
});

test("P2: a hardware Mesa radeonsi renderer passes even though it prints its LLVM version; llvmpipe still fails", () => {
  for (const r of [
    "AMD Radeon RX 7600 (radeonsi, navi33, LLVM 17.0.6, DRM 3.57, 6.8.0)",
    "ANGLE (AMD, AMD Radeon RX 7600 (radeonsi navi33 LLVM 17.0.6 DRM 3.57 6.8.0), OpenGL 4.6)",
  ]) {
    assert.deepEqual(classifyWebGL(probe(r)), { ok: true, renderer: r }, r);
  }
  for (const r of ["llvmpipe (LLVM 17.0.6, 256 bits)", "Mesa llvmpipe (LLVM 15.0.7, 256 bits) on AMD host", "LLVM 17.0.6"]) {
    const v = classifyWebGL(probe(r));
    assert.equal(v.ok, false, r);
    assert.match(v.reason, /software renderer/, r);
  }
});

test("re-check: WARP, separator-hidden software markers, CPU-only vendors and padded ANGLE Unknown fields all fail", () => {
  for (const [r, reason] of [
    ["Intel WARP", /software renderer/],
    ["ANGLE (Intel, wArP, D3D11)", /software renderer/],
    ["ANGLE (AMD, SWR_AVX2 (LLVM 17), OpenGL)", /software renderer/],
    ["ANGLE (AMD, Software  Rasterizer, D3D11)", /software renderer/],
    ["ANGLE (AMD, Software\tRasterizer, D3D11)", /software renderer/],
    ["ANGLE (AMD, Microsoft Basic  Render Driver (0x0000008C), D3D11)", /software renderer/],
    ["ANGLE (Mesa, LLVM 17.0.6 (ARM CPU), OpenGL)", /software renderer/],
    ["ANGLE (Mesa, Software Renderer (AMD host CPU), OpenGL)", /software renderer/],
    ["ANGLE (AMD, Unknown , D3D11)", /Unknown/],
    ["ANGLE (Unknown , NVIDIA GeForce RTX 4070, D3D11)", /Unknown/],
    ["Apple Software Renderer", /software renderer/],
    ["ANGLE (AMD, Swift-Shader Device (Subzero), OpenGL)", /software renderer/],
    ["ANGLE (AMD, LLVM_pipe (LLVM 17), OpenGL)", /software renderer/],
    ["ANGLE (AMD, Soft-Pipe, OpenGL)", /software renderer/],
  ]) {
    const v = classifyWebGL(probe(r));
    assert.equal(v.ok, false, JSON.stringify(r));
    assert.match(v.reason, reason, JSON.stringify(r));
  }
});

test("re-check: real GPUs still pass after normalization (Mesa radeonsi with LLVM, ANGLE D3D11, hyphenated names)", () => {
  for (const r of [
    "AMD Radeon RX 7600 (radeonsi, navi33, LLVM 17.0.6, DRM 3.57, 6.8.0)",
    "ANGLE (AMD, AMD Radeon RX 7600 (radeonsi navi33 LLVM 17.0.6 DRM 3.57 6.8.0), OpenGL 4.6)",
    "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Ti (0x00002489) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (AMD, AMD Radeon RX 6800 XT (0x000073BF) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)",
    "ANGLE (Qualcomm, Adreno (TM) 690 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "Mali-G78 MC24",
  ]) {
    assert.deepEqual(classifyWebGL(probe(r)), { ok: true, renderer: r }, r);
  }
  for (const r of ["ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)", "llvmpipe (LLVM 17.0.6, 256 bits)", "softpipe", "Microsoft Basic Render Driver"]) {
    assert.equal(classifyWebGL(probe(r)).ok, false, r);
  }
});

test("re-check 2: standalone 'software' and separator-split deny tokens reject; real GPUs stay accepted", () => {
  for (const r of [
    "Apple Software Renderer",
    "ANGLE (Apple, Software Rendering, Metal)",
    "ANGLE (AMD, Swift Shader Device (Subzero), OpenGL)",
    "ANGLE (AMD, Open-SWR (LLVM 12), OpenGL)",
    "llvm_pipe (LLVM 17.0.6, 256 bits)",
  ]) {
    const v = classifyWebGL(probe(r));
    assert.equal(v.ok, false, r);
    assert.match(v.reason, /software renderer/, r);
  }
  for (const r of [
    "AMD Radeon RX 7600 (radeonsi, navi33, LLVM 17.0.6, DRM 3.57, 6.8.0)",
    "ANGLE (AMD, AMD Radeon RX 7600 (radeonsi, navi33, LLVM 17.0.6, DRM 3.57, 6.8.0), OpenGL 4.6)",
    "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Ti (0x00002489) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (Intel, Intel(R) UHD Graphics 770 (0x00004680) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "Mesa Intel(R) Iris(R) Xe Graphics (TGL GT2)",
    "Apple M2",
    "ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Max, Unspecified Version)",
    "Adreno (TM) 740",
    "ANGLE (Qualcomm, Adreno (TM) 740, OpenGL ES 3.2)",
    "Mali-G78",
    "ANGLE (ARM, Mali-G78, OpenGL ES 3.2)",
  ]) {
    assert.deepEqual(classifyWebGL(probe(r)), { ok: true, renderer: r }, r);
  }
});

test("P2: RR_VERIFY_HEADED=0/false/empty stays headless; 1/true turn the window on", () => {
  for (const v of [undefined, "", "0", "false", "FALSE", " no ", "off"]) {
    assert.equal(envFlag("X", { X: v }), false, JSON.stringify(v));
    assert.equal(isHeaded({ RR_VERIFY_HEADED: v }), false, JSON.stringify(v));
  }
  for (const v of ["1", "true", "yes", "on"]) assert.equal(isHeaded({ RR_VERIFY_HEADED: v }), true, v);
});
