/**
 * D-28: the snapped QR's Moon medallion. Its craters, bevel, tree, flag and stars all stay strictly outside the
 * QR sheet (code + full quiet zone), and the real frame + decor geometry, rasterized face-on with the canonical
 * face painted on top exactly as the TV shows it, still decodes cleanly with jsQR.
 */
import { describe, expect, it } from "vitest";
import jsQR from "jsqr";
import * as THREE from "three";
import { QR_QUIET_ZONE } from "../lib/lobbyMath";
import { INK } from "./look";
import { cityMatrix, frameDecorScale, MOON_FRAME, moonFrameRadius, QR_SHEET } from "./qrCity";
import { cardGeometry, FRAME_DECOR_PIVOT, moonFrameDecorGeometry, QR_FACE_BG, SLAB } from "./QrSlab";

const JOIN = "http://192.168.1.20:5173/play?room=RR26";
const LONG_JOIN = `http://${["a", "b", "c", "d"].map((ch) => ch.repeat(52)).join(".")}.test/play`;
const HALF = QR_SHEET / 2;
const outsideSheet = (x: number, z: number, margin = 0) => Math.max(Math.abs(x), Math.abs(z)) > HALF + margin;

describe("D-28 Moon frame layout", () => {
  it("the squircle face holds the whole sheet, corners included, with rim to spare", () => {
    // Diagonal: the sheet corner sits inside the face.
    expect(moonFrameRadius(Math.PI / 4)).toBeGreaterThan(HALF * Math.SQRT2 + 0.15);
    expect(MOON_FRAME.r - HALF).toBeGreaterThan(0.9);
  });

  it("every crater scallop sits in the rim band: outside the sheet and inside the face", () => {
    for (const [x, z, r] of MOON_FRAME.craters) {
      // Nearest point of the sheet square to the crater centre.
      const nx = THREE.MathUtils.clamp(x, -HALF, HALF);
      const nz = THREE.MathUtils.clamp(z, -HALF, HALF);
      expect(Math.hypot(x - nx, z - nz)).toBeGreaterThan(r * 1.15 + 0.05);
      const far = Math.hypot(x, z) + r * 1.15;
      expect(far).toBeLessThan(moonFrameRadius(Math.atan2(z, x)) + 0.02);
    }
  });

  it("the tree, '26 flag and stars (every vertex of the real decor mesh) stay outside the sheet", () => {
    const g = moonFrameDecorGeometry();
    const pos = g.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) + FRAME_DECOR_PIVOT[0];
      const z = pos.getZ(i) + FRAME_DECOR_PIVOT[2];
      expect(outsideSheet(x, z, 0.1)).toBe(true);
    }
    // The tree perches toward the top-right corner (slab +X, −Z: screen right and up in the flat pose).
    expect(MOON_FRAME.tree.x).toBeGreaterThan(0);
    expect(MOON_FRAME.tree.z).toBeLessThan(-HALF);
  });

  it("the decor springs in only at the end of the snap and settles at full size", () => {
    expect(frameDecorScale(0)).toBe(0);
    expect(frameDecorScale(0.7)).toBe(0);
    expect(frameDecorScale(1)).toBeCloseTo(1, 10);
    expect(Math.max(...Array.from({ length: 30 }, (_, i) => frameDecorScale(0.72 + i * 0.01)))).toBeGreaterThan(1);
  });

  it("still fits the flat view: the medallion is bigger than the old card but the sheet is unchanged", () => {
    expect(QR_SHEET).toBe(7.7);
    expect(SLAB).toBeCloseTo(8.4, 6);
  });
});

/** Rasterizes flat geometry seen from +Y (x → right, z → down) into `img`, in draw order (painter's). */
function rasterize(img: Uint8ClampedArray, side: number, ppu: number, g: THREE.BufferGeometry, off: readonly [number, number] = [0, 0]) {
  const geo = g.index ? g.toNonIndexed() : g;
  const pos = geo.getAttribute("position");
  const col = geo.getAttribute("color");
  const c = new THREE.Color();
  const toPx = (x: number, z: number): [number, number] => [(x + off[0]) * ppu + side / 2, (z + off[1]) * ppu + side / 2];
  // Decor stands toward the camera (+Y): draw lower triangles first so the nearest win.
  const order = Array.from({ length: pos.count / 3 }, (_, t) => t).sort(
    (a, b) => (pos.getY(a * 3) + pos.getY(a * 3 + 1) + pos.getY(a * 3 + 2)) - (pos.getY(b * 3) + pos.getY(b * 3 + 1) + pos.getY(b * 3 + 2)),
  );
  for (const t of order) {
    const p = [0, 1, 2].map((k) => toPx(pos.getX(t * 3 + k), pos.getZ(t * 3 + k)));
    c.setRGB(col.getX(t * 3), col.getY(t * 3), col.getZ(t * 3), THREE.LinearSRGBColorSpace);
    const hex = c.getHex(THREE.SRGBColorSpace);
    const [r, gg, b] = [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
    const xs = p.map((q) => q[0]);
    const ys = p.map((q) => q[1]);
    const [a, bq, cq] = p as [[number, number], [number, number], [number, number]];
    const area = (bq[0] - a[0]) * (cq[1] - a[1]) - (cq[0] - a[0]) * (bq[1] - a[1]);
    if (Math.abs(area) < 1e-9) continue;
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(side - 1, Math.ceil(Math.max(...ys))); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(...xs))); x <= Math.min(side - 1, Math.ceil(Math.max(...xs))); x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const w0 = ((bq[0] - px) * (cq[1] - py) - (cq[0] - px) * (bq[1] - py)) / area;
        const w1 = ((cq[0] - px) * (a[1] - py) - (a[0] - px) * (cq[1] - py)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const i = (y * side + x) * 4;
        img[i] = r;
        img[i + 1] = gg;
        img[i + 2] = b;
        img[i + 3] = 255;
      }
    }
  }
}

/** The whole snapped medallion as the TV shows it face-on: night sky, Moon frame, canonical face, decor. */
function snappedMoonQr(url: string, ppu = 40) {
  const side = Math.ceil(13 * ppu);
  const img = new Uint8ClampedArray(side * side * 4);
  for (let i = 0; i < side * side; i++) img.set([0x24, 0x2b, 0x4e, 255], i * 4);
  rasterize(img, side, ppu, cardGeometry());
  // The canonical face: cream sheet, ink modules, full quiet zone (paintQrFace).
  const m = cityMatrix(url);
  const cells = m.size + QR_QUIET_ZONE * 2;
  const cream = new THREE.Color(QR_FACE_BG);
  const ink = new THREE.Color(INK);
  const x0 = side / 2 - HALF * ppu;
  for (let y = 0; y < QR_SHEET * ppu; y++) {
    for (let x = 0; x < QR_SHEET * ppu; x++) {
      const r = Math.floor((y / (QR_SHEET * ppu)) * cells) - QR_QUIET_ZONE;
      const cc = Math.floor((x / (QR_SHEET * ppu)) * cells) - QR_QUIET_ZONE;
      const dark = r >= 0 && cc >= 0 && r < m.size && cc < m.size && !!m.dark[r * m.size + cc];
      const hex = (dark ? ink : cream).getHex();
      const i = ((Math.floor(x0) + y) * side + Math.floor(x0) + x) * 4;
      img.set([(hex >> 16) & 255, (hex >> 8) & 255, hex & 255, 255], i);
    }
  }
  rasterize(img, side, ppu, moonFrameDecorGeometry(), [FRAME_DECOR_PIVOT[0], FRAME_DECOR_PIVOT[2]]);
  return { img, side };
}

describe("D-28 Moon-framed snapped QR scans (jsQR)", () => {
  for (const url of [JOIN, "http://10.11.12.16:3001/play", LONG_JOIN]) {
    it(`decodes ${url.length > 60 ? `the ${url.length}-char join URL` : url} off the full medallion`, () => {
      const { img, side } = snappedMoonQr(url);
      expect(jsQR(img, side, side)?.data).toBe(url);
    });
  }

  it("the frame is unmistakably the Moon: warm cream, lavender craters and a gold tree, not a plain grey card", () => {
    const { img, side } = snappedMoonQr(JOIN);
    const seen = new Set<number>();
    for (let i = 0; i < side * side; i++) seen.add((img[i * 4]! << 16) | (img[i * 4 + 1]! << 8) | img[i * 4 + 2]!);
    expect(seen.has(0xfff3dc)).toBe(true); // moon-cream face
    expect(seen.has(0xc9bce6)).toBe(true); // crater scallops
    expect(seen.has(0x1f1d36)).toBe(true); // ink
    expect([...seen].some((h) => h >> 16 > 0xe0 && ((h >> 8) & 255) > 0x90 && (h & 255) < 0x80)).toBe(true); // gold
  });
});

describe("DER-16 the QR sheet melts into the Moon's eggshell face (no harsh square outline)", () => {
  it("the quiet zone, the card under it and the face around it are one eggshell colour", () => {
    expect(new THREE.Color(QR_FACE_BG).getHex()).toBe(0xfff3dc);
    const ppu = 40;
    const side = Math.ceil(13 * ppu);
    const img = new Uint8ClampedArray(side * side * 4);
    rasterize(img, side, ppu, cardGeometry());
    const at = (x: number, z: number) => {
      const i = (Math.floor(z * ppu + side / 2) * side + Math.floor(x * ppu + side / 2)) * 4;
      return (img[i]! << 16) | (img[i + 1]! << 8) | img[i + 2]!;
    };
    // Just inside and just outside the sheet's left and top edges (the sunlit side of the face).
    for (const [x, z] of [[-HALF + 0.1, 0], [-HALF - 0.25, 0], [0, -HALF + 0.1], [0, -HALF - 0.25]] as const) expect(at(x, z).toString(16), `${x},${z}`).toBe("fff3dc");
  });
});
