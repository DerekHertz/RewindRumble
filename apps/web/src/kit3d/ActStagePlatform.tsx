import { useEffect, useMemo } from "react";
import { useFrame } from "@react-three/fiber";
import { furnish } from "./actStageDecor";
import * as T from "three";
import { DECK_TOP, type DeckLayout } from "./Island";
import { galaColumn, actOutline, actSurface } from "./actStageColliders";
import type { StageSetId } from "./sets/cue";
import { hullGeometry, makeOutlineMaterial, makeToonMaterial, merge, part } from "./toon";

type Act = Exclude<StageSetId, "lobby">;
type V = [number, number, number];
const gold = "#EDB449",
  ivory = "#FFE9BB",
  plum = "#49385F",
  amber = "#FFDA75";
const palettes = {
  act1_receipts: ["#844531", "#EEC99C"],
  act2_freeze_frame: ["#EFBF92", "#FFF0CB"],
  act4_save_2026: ["#403958", "#AB7B45"],
  act3_hot_seat: ["#116572", gold],
  act5_wrapped_bingo: ["#CF6142", ivory],
  finale_awards: ["#FFE0AB", gold],
} as const;

export function buildPlatform(id: Act, deck: DeckLayout) {
  const cinema = id === "act2_freeze_frame",
    fiesta = id === "act5_wrapped_bingo";
  const launch = id === "act4_save_2026",
    studio = id === "act3_hot_seat";
  const gala = id === "finale_awards";
  const [base, trim] = palettes[id];
  const { cx, cz, w, d } = deck.plane;
  const { x0, z0 } = deck.bounds;
  const pieces: T.BufferGeometry[] = [],
    outlines: T.BufferGeometry[] = [];
  function add(g: T.BufferGeometry, color: string, at: V, rotation: V = [0, 0, 0], ink = true, light = 1) {
    const piece = part(g, color, at, rotation, light);
    g.dispose();
    pieces.push(piece);
    if (ink) outlines.push(piece);
  }
  function box(at: V, size: V, color: string, angle = 0, ink = true) {
    add(new T.BoxGeometry(...size), color, at, [0, 0, angle], ink);
  }
  function drum(at: V, top: number, bottom: number, height: number, color: string, ink = true) {
    add(new T.CylinderGeometry(top, bottom, height, 8), color, at, undefined, ink);
  }
  function bulb(at: V, r: number, color = amber) {
    add(new T.IcosahedronGeometry(r), color, at, undefined, false, 1.65);
  }
  function rod(a: V, b: V, radius: number, color: string) {
    const dir = new T.Vector3(...b).sub(new T.Vector3(...a));
    const g = new T.CylinderGeometry(radius, radius, dir.length(), 5, 1, true);
    g.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), dir.normalize()));
    add(g, color, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], undefined, false);
  }

  const court = id === "act1_receipts";
  const rim = actOutline(id, deck);
  const surface = cinema ? "#5BBF6A" : fiesta ? ivory : launch ? "#D3A26A" : studio ? "#B9875A" : gala ? "#E9B658" : "#DEA253";

  // The cloud lies in front of the east face. Pull each successive
  // stratum farther west so the silhouette clears its projected edge.
  function ring(y: number, scale: number, rough = 0): V[] {
    return rim.map(([x, z], i) => {
      const bump = Math.sin(i * 17) * rough;
      const h = y + bump * 0.42;
      return [Math.min(cx + (x - cx) * scale + bump, 6.86 + 1.24 * h), h, cz + (z - cz) * scale - bump * 0.55];
    });
  }
  function along(t: number, y: number, scale = 1): V {
    const n = rim.length - 4,
      raw = ((t + 1) % 1) * n;
    const u = raw < 1 ? 3 * raw : raw > n - 1 ? n + 1 + 3 * (raw - n + 1) : raw + 2,
      i = Math.floor(u);
    const [x, z] = rim[i]!,
      [a, b] = rim[(i + 1) % rim.length]!;
    return [cx + (x + (a - x) * (u - i) - cx) * scale, y, cz + (z + (b - z) * (u - i) - cz) * scale];
  }
  function band(a: V[], b: V[], color: string, horizontal = false) {
    const vertices: number[] = [];
    a.forEach((p, i) => {
      const j = (i + 1) % a.length;
      if (horizontal) {
        vertices.push(...p, ...b[i]!, ...a[j]!);
        if (b[j] !== b[i]) vertices.push(...b[i]!, ...b[j]!, ...a[j]!);
      } else {
        vertices.push(...p, ...a[j]!, ...b[i]!);
        if (b[j] !== b[i]) vertices.push(...b[i]!, ...a[j]!, ...b[j]!);
      }
    });
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(vertices, 3));
    g.computeVertexNormals();
    add(g, color, [0, 0, 0]);
  }
  const top = DECK_TOP - 0.002;
  const cap = ring(top, 1),
    inset = ring(top, 0.968);
  band(inset, Array<V>(rim.length).fill([cx, top, cz]), surface, true);
  band(cap, inset, trim, true);
  const bevel = ring(0.08, 1.014),
    foot = ring(-0.5, 0.99);
  const step = ring(-0.68, studio || court ? 1.018 : 0.97);
  const rock = ring(-1.02, 0.91),
    shelf = ring(-1.85, 0.79, 0.28);
  const core = ring(-3.35, 0.51, 0.44);
  band(cap, bevel, trim);
  band(bevel, foot, cinema ? "#728F59" : base);
  band(foot, step, trim);
  band(step, rock, studio ? base : plum);
  band(rock, shelf, launch ? "#9B6153" : "#C58565");
  band(shelf, core, launch ? "#504068" : "#83516A");
  band(core, Array<V>(rim.length).fill([cx - 1.5, launch ? -6.7 : -6.1, cz]), plum);

  for (let i = 0; i < 28; i++) {
    const t = i / 28,
      low = i % 3 === 1;
    const p = along(t, low ? -2.38 : -1.52, low ? 0.77 : 0.91);
    const r = 0.92 + 0.23 * Math.sin(i * 19);
    p[0] = Math.min(p[0], 6.7 + 1.24 * p[1] - 2.16 * r);
    add(new T.IcosahedronGeometry(r).scale(1.16, low ? 1.38 : 1, 1.32), low ? plum : i % 2 ? "#885475" : launch ? "#9E6155" : "#D48B65", p, [
      i,
      0.7 * i,
      0,
    ]);
  }
  for (const side of [-1, 1]) {
    const x = cx + side * w * 0.41 - 2.55,
      z = cz - side * d * 0.34;
    drum([x, -3.6, z], 0.62, 0.03, 1.7, plum);
    drum([x, -2.62, z], 0.38, 0.62, 0.27, cinema ? "#73B95A" : gold);
    if (gala) for (const k of [-1, 1]) add(new T.OctahedronGeometry(0.42).scale(1, 1.8, 1), k > 0 ? "#8BE3EE" : gold, [x + k * 0.58, -3.6, z + 0.55]);
  }

  // Wrap the trim on the same path as the parapet, including the bays.
  const count = studio ? 48 : 36;
  for (let i = 0; i < count; i++) {
    const t = i / count,
      p = along(t, -0.23, 1.005);
    if (studio || cinema || gala) bulb(p, studio ? 0.145 : 0.1);
    if (launch) {
      bulb(p, 0.085, ivory);
      if (t > 0.49 && t < 0.76) {
        rod(along(t, 0.31), along(t + 1 / count, 0.31), 0.11, gold);
        rod(along(t, 0.31), along(t + 0.012, 0.65), 0.075, trim);
      }
    }
    if ((court || fiesta) && i % 2 === 0) {
      drum(p, 0.17, 0.12, 0.54, trim, false);
      for (let k = 0; k < 4; k++) {
        const arch = (n: number) => along(t + n / (2 * count), -0.36 + 0.32 * Math.sin((n * Math.PI) / 4), 1.012);
        rod(arch(k), arch(k + 1), 0.065, ivory);
      }
    }
    if ((fiesta || cinema) && i % 3 === 1 && t < 0.74 && Math.abs(t - 0.25) > 0.045) {
      add(new T.IcosahedronGeometry(0.46).scale(1.25, 0.72, 1.25), fiesta ? base : "#449859", p);
      for (let k = 0; k < 4; k++) {
        const leaf = along(t + 0.005 * Math.sin(k * 2), -0.34 - k * 0.23, 1.04 - k * 0.022);
        add(new T.OctahedronGeometry(0.22).scale(1, 1.5, 1), k % 2 ? "#85BD48" : "#36865A", leaf, undefined, false);
      }
      for (const k of [-1, 0, 1]) bulb(along(t + k * 0.006, 0.065, 1.02), 0.145, k ? gold : "#FF6265");
    }
  }
  if (launch) {
    for (const t of [0.065, 0.185, 0.39]) {
      const p = along(t, -0.54);
      add(new T.CylinderGeometry(1.08, 0.81, 1.21, 6), base, p);
      drum(along(t, -1.22), 0.69, 0.83, 0.26, trim);
      bulb(along(t, -1.4), 0.52, "#68DEFF");
    }
    const dome: V = [cx + 3.05, 0.28, z0 - 1.24];
    drum(dome, 1.04, 1.17, 0.39, base);
    add(new T.SphereGeometry(1, 10, 4, 0, Math.PI * 2, 0, Math.PI / 2), "#61B4C8", [dome[0], 0.46, dome[2]]);
  }
  for (const t of [0.045, 0.125, 0.188, 0.39, 0.57, 0.69]) {
    const y = -1.86 + 0.27 * Math.cos(t * 24);
    const at = (h: number) => along(t, h, 1.008);
    rod(at(-0.42), at(y), 0.042, gold);
    add(new T.CylinderGeometry(0.22, 0.18, 0.51, 6), fiesta ? "#FF9961" : amber, at(y), undefined, false, 1.6);
    for (const sign of [-1, 1]) drum(at(y + sign * 0.28), 0.15, 0.31, 0.14, gold);
    if (gala)
      for (const dx of [-0.35, 0.35]) {
        const p = at(y);
        p[0] += dx;
        rod(at(y - 0.25), p, 0.04, gold);
        bulb(p, 0.13, ivory);
      }
  }

  const rear = z0 - 0.44;
  const height = gala ? 3.9 : studio ? 4.8 : launch ? 4.1 : 3.4;
  const wood = "#985337";
  for (const [i, post] of deck.posts.entries()) {
    const [x, z] = gala && i === 1 ? galaColumn(deck) : post;
    const pillarZ = gala ? z - 0.19 : rear;
    const h = i === 0 ? (court ? 0.6 : 1.05) : height;
    const color = cinema || fiesta ? wood : studio ? "#862D59" : base;
    box([x, h / 2, z], [0.36, h, 0.36], color);
    for (const y of [0.4, h - 0.12]) box([x, y, z], [0.48, 0.21, 0.48], trim);
    if (cinema || fiesta) {
      if (i !== 0) box([x, h, rear], [1.23, 0.22, 0.31], wood);
      const planterX = i === 0 ? x + 0.62 : x;
      const planterZ = z + (i === 0 ? 0.25 : -0.25);
      drum([planterX, 0.61, planterZ], 0.4, 0.29, 0.62, fiesta ? base : "#BC593F");
      for (let k = -1; k <= 1; k++) {
        add(
          new T.IcosahedronGeometry(0.31).scale(0.74, 1.65, 0.72),
          k ? "#31846A" : "#93C651",
          [planterX + k * 0.22, 0.98, planterZ],
          [0, 0, -k * 0.53],
        );
      }
    } else if (launch || studio) {
      bulb([x, h + 0.15, z], 0.24, "#FF6858");
      if (i === 0) continue;
      const dx = i === 1 ? 0.68 : -0.68;
      box([x + dx, h / 2, rear], [0.13, h, 0.13], trim);
      for (let k = 0; k < 5; k++) {
        rod([x + (k % 2) * dx, (k * h) / 5, rear], [x + (1 - (k % 2)) * dx, ((k + 1) * h) / 5, rear], 0.075, trim);
      }
    } else if (gala) {
      if (i === 0) {
        bulb([x, h + 0.1, z], 0.18);
        continue;
      }
      for (let k = 0; k < 5; k++) {
        const a = (k * 2 * Math.PI) / 5;
        add(new T.ConeGeometry(0.23, 0.56, 4), gold, [x - 0.28 * Math.sin(a), h + 0.5 + 0.28 * Math.cos(a), pillarZ], [0, 0, a]);
      }
      bulb([x, h + 0.5, pillarZ + 0.14], 0.24, ivory);
      for (const k of [-1, 0, 1]) {
        const p: V = [x + k * 0.44, k === 0 ? 3.52 : 2.7 + k * 0.25, pillarZ - 0.35];
        rod([x, 0.5, pillarZ], p, 0.02, gold);
        add(new T.IcosahedronGeometry(0.39).scale(1, 1.3, 1), k < 0 ? "#D34372" : k === 0 ? "#6457BB" : gold, p);
      }
    } else {
      for (const y of [0.57, h - 0.32]) drum([x, y, z], 0.24, 0.2, 0.12, gold);
      drum([x, h + 0.23, z], 0.055, 0.09, 0.46, gold);
      bulb([x, h + 0.43, z], 0.17);
      add(new T.CylinderGeometry(0.18, 0.29, 0.59, 8).scale(1, 1, 0.7), "#26785D", [x, h + 0.59, z], [0, 0, Math.PI / 2]);
    }
  }

  if (launch) {
    const x = x0 + 3.36;
    rod([x, 0, rear], [x, 3.5, rear], 0.11, trim);
    add(new T.CylinderGeometry(0.93, 0.17, 0.44, 10), "#AEACC6", [x, 3.56, rear - 0.6], [0.4, 0, -0.65]);
    rod([x, 3.56, rear - 0.6], [x + 0.62, 4.33, rear - 0.3], 0.045, gold);
    bulb([x + 0.62, 4.33, rear - 0.3], 0.15, "#FF665C");
  }
  if (cinema || fiesta || studio || gala) {
    const left = gala ? x0 + 3.75 : deck.posts[1]![0],
      right = deck.posts[2]![0];
    const anchor = (i: number): V => {
      const t = i / 12,
        arc = Math.sin(t * Math.PI);
      return [
        left + (right - left) * t,
        studio ? height + arc * 0.68 : gala ? 0.62 - 0.16 * Math.abs(Math.sin(t * 3 * Math.PI)) : height - 0.75 * arc,
        gala ? rear - 0.45 * arc : rear,
      ];
    };
    for (let i = 0; i <= 12; i++) {
      const p = anchor(i);
      if (i) rod(anchor(i - 1), p, studio ? 0.1 : 0.045, gala ? "#AC2445" : studio ? gold : plum);
      if (gala && i % 4 === 0) drum([p[0], 0.31, p[2]], 0.06, 0.12, 0.62, gold);
      if (fiesta) add(new T.CylinderGeometry(0.28, 0, 0.53, 4), ["#F64A62", "#49C2BD", gold][i % 3]!, [p[0], p[1] - 0.25, rear]);
      else if (!gala || i % 4 === 0) bulb(p, 0.14);
      if (studio && i) {
        const prev = anchor(i - 1);
        const lower: V = [p[0], p[1] - 0.34, rear];
        rod([prev[0], prev[1] - 0.34, rear], lower, 0.054, gold);
        rod(prev, lower, 0.043, gold);
      }
    }
  }

  // Moving wire and beacon details are unoutlined. Update only their
  // contiguous vertex ranges, leaving both merged draws intact.
  const motions: Array<{ type: "spin" | "pulse"; center: V; start: number; end: number }> = [];
  const cursor = () => pieces.reduce((n, p) => n + p.getAttribute("position").count, 0);
  const decorStart = cursor();
  furnish(id, deck, add, rod, (type, center) => {
    const start = cursor();
    return () => {
      motions.push({ type, center, start, end: cursor() });
    };
  });
  const body = merge(pieces),
    shell = merge(outlines);
  const hull = hullGeometry(shell);
  body.userData.decorStart = decorStart;
  for (const { type, center, start, end } of motions) {
    const attr = body.getAttribute(type === "spin" ? "position" : "color") as T.BufferAttribute;
    const original = attr.array.slice(start * 3, end * 3);
    body.userData.animate = (time: number) => {
      const a = time * 0.84,
        c = Math.cos(a),
        s = Math.sin(a);
      for (let i = start; i < end; i++) {
        const j = 3 * (i - start);
        if (type === "pulse") attr.setX(i, original[j]! * (1.2 + 0.74 * Math.sin(time * 6)));
        else {
          const y = original[j + 1]! - center[1],
            z = original[j + 2]! - center[2];
          attr.setY(i, center[1] + c * y - s * z);
          attr.setZ(i, center[2] + s * y + c * z);
        }
      }
      attr.clearUpdateRanges();
      attr.addUpdateRange(start * 3, original.length);
      attr.needsUpdate = true;
    };
  }
  for (const g of [...pieces, shell]) g.dispose();
  return {
    body,
    hull,
    toon: makeToonMaterial(),
    ink: makeOutlineMaterial(2.35),
    receiver: actSurface(id, deck, DECK_TOP + 0.006),
    shadow: new T.ShadowMaterial({ color: "#281C44", opacity: 0.2, transparent: true, depthWrite: false }),
  };
}

export function disposePlatform(art: ReturnType<typeof buildPlatform>) {
  for (const resource of Object.values(art)) resource.dispose();
}

export function ActStagePlatform({ setId, deck }: { setId: Act; deck: DeckLayout }) {
  const art = useMemo(() => buildPlatform(setId, deck), [setId, deck]);
  useFrame(({ clock }) => art.body.userData.animate?.(clock.elapsedTime));
  useEffect(() => () => disposePlatform(art), [art]);
  return (
    <group dispose={null}>
      <mesh castShadow geometry={art.body} material={art.toon} />
      <mesh geometry={art.hull} material={art.ink} />
      <mesh receiveShadow geometry={art.receiver} material={art.shadow} />
    </group>
  );
}
