import { useEffect, useMemo } from "react";
import * as T from "three";
import { DECK_TOP, type DeckLayout } from "./Island";
import type { StageSetId } from "./sets/cue";
import { hullGeometry, makeOutlineMaterial, makeToonMaterial, merge, part } from "./toon";

type Act = Exclude<StageSetId, "lobby">;
type V = [number, number, number];
const gold = "#EDB449", ivory = "#FFE9BB", plum = "#49385F", amber = "#FFDA75";
const palettes = {
  act1_receipts: ["#844531", "#EEC99C"],
  act2_freeze_frame: ["#EFBF92", "#FFF0CB"],
  act4_save_2026: ["#403958", "#AB7B45"],
  act3_hot_seat: ["#116572", gold],
  act5_wrapped_bingo: ["#CF6142", ivory],
  finale_awards: ["#FFE0AB", gold],
} as const;

export function buildPlatform(id: Act, deck: DeckLayout) {
  const cinema = id === "act2_freeze_frame", fiesta = id === "act5_wrapped_bingo";
  const launch = id === "act4_save_2026", studio = id === "act3_hot_seat";
  const gala = id === "finale_awards";
  const [base, trim] = palettes[id];
  const { cx, cz, w, d } = deck.plane;
  const { x0, x1, z0, z1 } = deck.bounds;
  const pieces: T.BufferGeometry[] = [], outlines: T.BufferGeometry[] = [];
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
    add(g, color, [(a[0]+b[0])/2, (a[1]+b[1])/2, (a[2]+b[2])/2], undefined, false);
  }

  // Continuous rings keep the apron flush at the floor corners. The lower
  // rings contract toward an off-centre point, breaking into uneven facets.
  const segments = cinema || gala ? 4 : 1;
  function ring(y: number, lip: number, scale = 1, crag = 0): V[] {
    const result: V[] = [];
    const cut = (launch ? 0.92 : cinema ? 1.25 : 0.76) + lip - 0.5;
    for (let q = 0; q < 4; q++) {
      const sx = q === 0 || q === 3 ? 1 : -1, sz = q < 2 ? 1 : -1;
      for (let i = 0; i <= segments; i++) {
        const angle = (q + i / segments) * Math.PI / 2;
        const offset = Math.sin(result.length * 17) * crag;
        result.push([
          cx + scale * (sx * (w/2 + lip - cut) + cut * Math.cos(angle)) + offset,
          y + offset * 0.55,
          cz + scale * (sz * (d/2 + lip - cut) + cut * Math.sin(angle)) - offset * 0.6,
        ]);
      }
    }
    return result;
  }
  function band(a: V[], b: V[], color: string, lid = false) {
    const vertices: number[] = [];
    a.forEach((p, i) => {
      const j = (i+1) % a.length;
      vertices.push(...p, ...a[j]!, ...b[i]!, ...b[i]!, ...a[j]!, ...b[j]!);
      if (lid) vertices.push(cx, p[1], cz, ...a[j]!, ...p);
    });
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(vertices, 3));
    g.computeVertexNormals();
    add(g, color, [0, 0, 0]);
  }
  const lip = studio ? 0.61 : 0.51;
  const cap = ring(DECK_TOP - 0.002, 0.42), bevel = ring(0.11, lip);
  const foot = ring(-0.52, lip), step = ring(-0.68, studio ? 0.69 : 0.44);
  const rock = ring(-0.91, 0.22), shelf = ring(-1.58, 0, 0.85, 0.32);
  const core = ring(-2.72, 0, 0.54, 0.7), tip = ring(launch ? -6.55 : -5.7, 0, 0, 0);
  band(cap, bevel, trim, true);
  band(bevel, foot, base);
  band(foot, step, trim);
  band(step, rock, plum);
  band(rock, shelf, "#C58565");
  band(shelf, core, launch ? "#504068" : "#83516A");
  band(core, tip, plum);
  for (const side of [-1, 1]) {
    const x = cx + side * w * 0.38, z = cz - side * d * 0.24;
    drum([x, -3.3, z], 0.59, 0.03, 1.7, plum);
    drum([x, -2.35, z], 0.33, 0.59, 0.22, "#D58C66");
    if (gala) add(new T.OctahedronGeometry(0.48).scale(1, 1.9, 1), "#8BE3EE", [x, -3.1, z + 0.55]);
  }

  // Detail both camera-facing runs without placing fixtures in the play area.
  for (const front of [true, false]) {
    const at = (t: number, y: number, out: number): V =>
      front ? [x0 + w*t, y, z1 + out] : [x1 + out, y, z0 + d*t];
    for (let i = 1; i < 13; i++) {
      const p = at(i/13, -0.22, lip);
      if (studio || cinema || gala) bulb(p, studio ? 0.14 : 0.095);
      if (fiesta) add(new T.IcosahedronGeometry(1).scale(front ? w/21 : 0.17, 0.4, front ? 0.17 : d/21), i%2 ? ivory : "#FFB24D", p);
      if (launch) for (const sign of [-1, 1]) {
        add(new T.BoxGeometry(0.33, 0.11, 0.04), gold, at(i/13, -0.22 + sign*0.105, lip),
          [0, front ? 0 : Math.PI/2, -sign*0.69], false);
      }
      if (id === "act1_receipts") drum(p, 0.12, 0.08, 0.55, trim, false);
    }
    for (const t of [0.18, 0.53]) {
      const y = t < 0.3 ? -2 : -1.65;
      rod(at(t, -0.6, 0.32), at(t, y, 0.32), 0.035, gold);
      add(new T.CylinderGeometry(0.2, 0.16, 0.47, 6), fiesta ? "#FF9961" : amber, at(t, y, 0.32), undefined, false, 1.6);
      for (const sign of [-1, 1]) drum(at(t, y + sign*0.27, 0.32), 0.15, 0.29, 0.14, gold);
      if (gala) for (const dx of [-0.32, 0.32]) {
        const p = at(t, y, 0.32);
        p[0] += dx;
        rod(at(t, y-0.25, 0.32), p, 0.04, gold);
        bulb(p, 0.13, ivory);
      }
    }
  }

  const rear = z0 - 0.44;
  const height = gala ? 3.9 : studio ? 4.8 : launch ? 4.1 : 3.4;
  const wood = "#985337";
  for (const [i, [x, z]] of deck.posts.entries()) {
    const h = i === 0 ? 1.05 : height;
    const color = cinema || fiesta ? wood : studio ? "#862D59" : base;
    box([x, h/2, z], [0.36, h, 0.36], color);
    for (const y of [0.4, h-0.12]) box([x, y, z], [0.48, 0.21, 0.48], trim);
    if (cinema || fiesta) {
      if (i !== 0) box([x, h, rear], [1.23, 0.22, 0.31], wood);
      const planterX = i === 0 ? x + 0.62 : x;
      const planterZ = z + (i === 0 ? 0.25 : -0.25);
      drum([planterX, 0.61, planterZ], 0.4, 0.29, 0.62, fiesta ? base : "#BC593F");
      for (let k = -1; k <= 1; k++) {
        add(new T.IcosahedronGeometry(0.31).scale(0.74, 1.65, 0.72), k ? "#31846A" : "#93C651",
          [planterX + k*0.22, 1.13, planterZ], [0, 0, -k*0.53]);
      }
    } else if (launch || studio) {
      bulb([x, h+0.15, z], 0.24, "#FF6858");
      if (i === 0) continue;
      const dx = i === 1 ? 0.68 : -0.68;
      box([x+dx, h/2, rear], [0.13, h, 0.13], trim);
      for (let k = 0; k < 5; k++) {
        rod([x + (k%2)*dx, k*h/5, rear], [x + (1-k%2)*dx, (k+1)*h/5, rear], 0.075, trim);
      }
    } else if (gala) {
      if (i === 0) {
        bulb([x, h+0.1, z], 0.18);
        continue;
      }
      for (let k = 0; k < 5; k++) {
        const a = k * 2*Math.PI/5;
        add(new T.ConeGeometry(0.23, 0.56, 4), gold, [x - 0.28*Math.sin(a), h+0.5+0.28*Math.cos(a), rear], [0, 0, a]);
      }
      bulb([x, h+0.5, rear+0.14], 0.24, ivory);
      for (const k of [-1, 1]) {
        const p: V = [x + k*0.33, 2.7+k*0.31, rear-0.35];
        rod([x, 0.5, rear], p, 0.02, gold);
        add(new T.IcosahedronGeometry(0.39).scale(1, 1.3, 1), k < 0 ? "#D34372" : gold, p);
      }
    } else {
      for (const y of [0.57, h-0.32]) drum([x, y, z], 0.24, 0.2, 0.12, gold);
      drum([x, h+0.23, z], 0.055, 0.09, 0.46, gold);
      bulb([x, h+0.43, z], 0.17);
      add(new T.CylinderGeometry(0.18, 0.29, 0.59, 8).scale(1, 1, 0.7), "#26785D", [x, h+0.59, z], [0, 0, Math.PI/2]);
    }
  }

  if (launch) {
    const x = x0+1.55;
    rod([x, 0, rear], [x, 3.5, rear], 0.11, trim);
    add(new T.CylinderGeometry(0.93, 0.17, 0.44, 10), "#AEACC6", [x, 3.56, rear-0.6], [0.4, 0, -0.65]);
    rod([x, 3.56, rear-0.6], [x+0.62, 4.33, rear-0.3], 0.045, gold);
    bulb([x+0.62, 4.33, rear-0.3], 0.15, "#FF665C");
  }
  if (cinema || fiesta || studio || gala) {
    const left = deck.posts[1]![0], right = deck.posts[2]![0];
    const anchor = (i: number): V => {
      const t = i/12, arc = Math.sin(t*Math.PI);
      return [left+(right-left)*t, studio ? height+arc*0.68 : gala ? 1.1-0.29*Math.abs(Math.sin(t*3*Math.PI)) : height-0.75*arc, rear];
    };
    for (let i = 0; i <= 12; i++) {
      const p = anchor(i);
      if (i) rod(anchor(i-1), p, studio ? 0.1 : 0.045, gala ? "#AC2445" : plum);
      if (gala && i%4 === 0) drum([p[0], 0.55, rear], 0.06, 0.12, 1.1, gold);
      if (fiesta) add(new T.CylinderGeometry(0.28, 0, 0.53, 4), ["#F64A62", "#49C2BD", gold][i%3]!, [p[0], p[1]-0.25, rear]);
      else if (!gala || i%4 === 0) bulb(p, 0.14);
      if (studio && i) {
        const prev = anchor(i-1);
        const lower: V = [p[0], p[1]-0.34, rear];
        rod([prev[0], prev[1]-0.34, rear], lower, 0.054, gold);
        rod(prev, lower, 0.043, gold);
      }
    }
  }

  const body = merge(pieces), shell = merge(outlines);
  const hull = hullGeometry(shell);
  for (const g of [...pieces, shell]) g.dispose();
  return {
    body, hull,
    toon: makeToonMaterial(),
    ink: makeOutlineMaterial(2.35),
    receiver: new T.PlaneGeometry(w, d).rotateX(-Math.PI/2).translate(cx, DECK_TOP+0.006, cz),
    shadow: new T.ShadowMaterial({ color: "#281C44", opacity: 0.2, transparent: true, depthWrite: false }),
  };
}

export function disposePlatform(art: ReturnType<typeof buildPlatform>) {
  for (const resource of Object.values(art)) resource.dispose();
}

export function ActStagePlatform({ setId, deck }: { setId: Act; deck: DeckLayout }) {
  const art = useMemo(() => buildPlatform(setId, deck), [setId, deck]);
  useEffect(() => () => disposePlatform(art), [art]);
  return (
    <group dispose={null}>
      <mesh castShadow geometry={art.body} material={art.toon} />
      <mesh geometry={art.hull} material={art.ink} />
      <mesh receiveShadow geometry={art.receiver} material={art.shadow} />
    </group>
  );
}
