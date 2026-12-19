import * as T from "three";
import { DECK_TOP, type DeckLayout } from "./Island";
import type { StageSetId } from "./sets/cue";

type V = [number, number, number];
type Add = (g: T.BufferGeometry, color: string, p: V, rotation?: V, ink?: boolean, light?: number) => void;
const gold = "#FFBB41",
  cream = "#FFF1C9",
  red = "#EE414C",
  wine = "#922341",
  wood = "#89422B",
  oak = "#C47742",
  ink = "#262542",
  steel = "#627497",
  teal = "#087875",
  cyan = "#52F7FC",
  green = "#47AC66",
  lime = "#A4DC58",
  pink = "#F757A2";
const colors = [red, gold, teal, pink, cyan, green];

export function furnish(
  id: StageSetId,
  deck: DeckLayout,
  add: Add,
  rod: (a: V, b: V, r: number, c: string) => void,
  mark: (type: "spin" | "pulse", center: V) => () => void,
) {
  const { x0, z0, z1 } = deck.bounds,
    { cx, cz } = deck.plane;
  const back = z0 - 1.24,
    left = x0 - 1.05,
    F = DECK_TOP;
  const box = (x: number, y: number, z: number, w: number, h: number, d: number, c: string, line = true, rot: V = [0, 0, 0]) =>
    add(new T.BoxGeometry(w, h, d), c, [x, y, z], rot, line);
  const drum = (x: number, y: number, z: number, r: number, h: number, c: string, b = r, line = true, rot: V = [0, 0, 0]) =>
    add(new T.CylinderGeometry(r, b, h, 8), c, [x, y, z], rot, line);
  const orb = (x: number, y: number, z: number, r: number, c: string, line = false) =>
    add(new T.IcosahedronGeometry(r), c, [x, y, z], undefined, line);
  const wheel = (x: number, y: number, z: number, r: number, c: string) => drum(x, y, z, r, 0.13, c, r, true, [0, 0, Math.PI / 2]);
  const beam = (a: V, b: V, r: number, c: string) => rod(a, b, r, c);
  const hue = (i: number) => colors[i % colors.length]!;
  function star(x: number, y: number, z: number, r: number, n = 5) {
    orb(x, y, z, r * 0.55, gold);
    for (let i = 0; i < n; i++) {
      const a = (i * 2 * Math.PI) / n;
      add(
        new T.ConeGeometry(0.36 * r, 0.85 * r, 4),
        n === 5 ? gold : hue(i),
        [x - 0.61 * r * Math.sin(a), y + 0.61 * r * Math.cos(a), z],
        [0, 0, a],
        false,
      );
    }
  }
  function gift(x: number, y: number, z: number, r: number, c: string) {
    box(x, y + r / 2, z, r, r, r, c);
    box(x, y + r / 2, z, r * 0.2, r + 0.025, r + 0.025, gold, false);
    box(x, y + r / 2, z, r + 0.025, r + 0.03, r * 0.2, gold, false);
    for (const s of [-1, 1]) orb(x + s * r * 0.16, y + r + 0.04, z, r * 0.14, cream);
  }
  function planter(x: number, z: number, kind: "palm" | "rose" | "cactus" | "daisy") {
    const cactus = kind === "cactus";
    drum(x, 0.47, z, 0.35, 0.46, cactus ? teal : wood, 0.26);
    drum(x, 0.66, z, 0.38, 0.1, cactus ? cream : gold, 0.38, false);
    for (let i = 0; i < 5; i++) {
      const a = i * 2.51,
        dx = Math.cos(a),
        dz = Math.sin(a);
      if (kind === "palm") {
        add(
          new T.OctahedronGeometry(1).scale(0.15, 0.48, 0.15),
          i % 2 ? green : lime,
          [x + 0.24 * dx, 1.01, z + 0.24 * dz],
          [dz * 0.82, 0, -dx * 0.82],
          false,
        );
      } else {
        const h = 0.89 + 0.12 * (i % 3);
        beam([x, 0.68, z], [x + 0.22 * dx, h, z + 0.22 * dz], cactus ? 0.115 : 0.044, green);
        orb(x + 0.22 * dx, h + 0.06, z + 0.22 * dz, 0.14, kind === "rose" ? (i % 2 ? pink : red) : cactus ? gold : i % 2 ? cream : gold);
      }
    }
  }
  function lamp(x: number, y: number, z: number, c: string) {
    drum(x, y + 0.23, z, 0.045, 0.46, gold);
    drum(x, y + 0.52, z, 0.16, 0.26, c, 0.32);
    orb(x, y + 0.39, z, 0.13, cream);
  }
  function curtain(x: number, z: number, h: number, c: string) {
    for (let i = -2; i <= 2; i++) {
      const p = x + i * 0.23;
      drum(p, F + h * 0.68, z, 0.18, h * 0.64, i % 2 ? c : wine, 0.085, false);
      drum(p, F + h * 0.18, z, 0.085, h * 0.36, i % 2 ? c : wine, 0.2, false);
    }
    box(x, F + 0.36 * h, z, 1.23, 0.18, 0.37, gold);
  }
  function spot(x: number, y: number, z: number) {
    drum(x, y, z, 0.26, 0.7, ink, 0.21, true, [1.1, 0.4, 0]);
    orb(x + 0.13, y + 0.14, z + 0.29, 0.23, cream);
  }
  // Pixel lettering stays in the merged mesh, with no extra texture or draw.
  function sign(word: string, x: number, y: number, z: number, size: number) {
    const glyph: Record<string, string> = {
      A: "25755",
      P: "65644",
      L: "44447",
      U: "55557",
      S: "74217",
      E: "74647",
      R: "65655",
      C: "74447",
      I: "72227",
      T: "72222",
      "!": "22202",
    };
    const w = word.length * 4 * size;
    box(x, y, z, w + 0.14, 6.8 * size, 0.13, red);
    [...word].forEach((c, i) =>
      [...glyph[c]!].forEach((row, j) => {
        for (let k = 0; k < 3; k++)
          if (Number(row) & (4 >> k))
            add(
              new T.PlaneGeometry(size * 1.01, size * 1.01),
              cream,
              [x - w / 2 + (i * 4 + k + 1) * size, y + (2 - j) * size, z + 0.07],
              undefined,
              false,
              1.5,
            );
      }),
    );
  }
  function stall(c: string) {
    for (const s of [-1, 1]) {
      box(left, 1.58, cz + s * 1.12, 0.11, 2.68, 0.11, wood);
      wheel(left + 0.5, 0.64, cz + s * 0.83, 0.4, gold);
      for (let k = 0; k < 4; k++) {
        const dy = 0.34 * Math.cos(k * 0.785),
          dz = 0.34 * Math.sin(k * 0.785);
        beam([left + 0.58, 0.64 - dy, cz + s * 0.83 - dz], [left + 0.58, 0.64 + dy, cz + s * 0.83 + dz], 0.026, wood);
      }
    }
    box(left, 1.04, cz, 1, 0.98, 2.5, c);
    box(left, 1.56, cz, 1.19, 0.14, 2.69, cream);
    for (let i = -4; i <= 4; i++) {
      box(left, 2.91, cz + i * 0.31, 1.55, 0.18, 0.31, i % 2 ? cream : c, false, [0, 0, -0.18]);
      orb(left + 0.72, 2.72, cz + i * 0.31, 0.18, i % 2 ? cream : c);
    }
  }
  function cup(x: number, y: number, z: number, r: number) {
    drum(x, y + 0.1, z, 0.32 * r, 0.2, gold, 0.48 * r);
    drum(x, y + 0.34, z, 0.09, 0.4, gold);
    drum(x, y + 0.76, z, r, 0.64, gold, 0.17);
    for (const s of [-1, 1]) add(new T.TorusGeometry(0.19, 0.048, 4, 8), gold, [x + s * r, y + 0.84, z], undefined, false);
  }

  if (id === "act1_receipts") {
    for (let i = -2; i <= 2; i++) {
      const x = cx + i * 0.71,
        z = back + i * i * 0.075;
      box(x, 1.01, z, 0.73, 1.54, 0.8, wood);
      box(x, 1.04, z + 0.42, 0.53, 1.04, 0.075, oak, false);
      box(x, 1.83, z, 0.8, 0.17, 1, gold);
      if (Math.abs(i) === 2) lamp(x, 1.92, z, teal);
    }
    for (const s of [-1, 1]) {
      const x = cx + s * 2.72;
      box(x, 1.8, back, 1.66, 3.12, 0.56, wood);
      for (let j = 0; j < 3; j++) {
        box(x, 0.46 + j * 0.94, back + 0.32, 1.63, 0.11, 0.38, oak, false);
        for (let i = 0; i < 6; i++) {
          const xx = x - 0.61 + i * 0.24;
          box(xx, 0.86 + j * 0.94, back + 0.33, 0.215, 0.69, 0.29, hue(i + j), false);
          box(xx, 0.98 + j * 0.94, back + 0.49, 0.15, 0.12, 0.03, cream, false);
        }
      }
      curtain(cx + s * 4.38, z0 - 0.67, 3.78, red);
      drum(cx + s * 3.64, 2, z0 - 0.67, 0.15, 3.53, wood);
    }
    drum(cx, 2.66, back, 0.067, 1.5, gold);
    beam([cx - 1, 3.18, back], [cx + 1, 3.18, back], 0.065, gold);
    star(cx, 3.49, back, 0.33);
    for (const s of [-1, 1]) {
      const x = cx + s * 0.83;
      for (const k of [-1, 1]) beam([x, 3.18, back], [x + k * 0.31, 2.53, back], 0.022, gold);
      drum(x, 2.45, back, 0.39, 0.16, gold, 0.15);
    }
    box(left, 0.93, cz, 0.85, 1.12, 1.54, wood);
    for (const s of [-1, 1]) wheel(left + 0.43, 0.44, cz + s * 0.54, 0.2, ink);
    for (let i = 0; i < 6; i++) {
      drum(left, 1.65 + 0.08 * (i % 2), cz - 0.61 + i * 0.24, 0.11, 0.61, cream, 0.11, false);
      box(left + 0.46, 0.85 + i * 0.09, cz, 0.13, 0.07, 1.13, i % 2 ? gold : cream, false);
    }
    drum(left, 0.99, cz + 2.38, 0.7, 1.5, wood, 0.52);
    drum(left, 1.8, cz + 2.38, 0.79, 0.15, oak);
    for (let i = -4; i <= 4; i++) {
      const x = cx + i * 0.89,
        z = z1 + 1.24 - 0.04 * i * i;
      drum(x, 0.65, z, 0.08, 0.82, wood);
      orb(x, 1.11, z, 0.13, i % 2 ? gold : cream);
      if (i > -4) beam([x - 0.89, 0.97, z1 + 1.24 - 0.04 * (i - 1) ** 2], [x, 0.97, z], 0.08, wood);
    }
    box(cx, 0.47, z1 + 0.59, 2, 0.46, 0.87, wine);
    sign("RECEIPTS!", cx, 0.86, z1 + 0.56, 0.055);
    drum(cx, 1.22, z1 + 0.56, 0.19, 0.39, red, 0.11);
    for (const s of [-1, 1]) planter(cx + s * 2.75, z1 + 0.56, "palm");
  }
  if (id === "act2_freeze_frame") {
    stall(red);
    for (let i = 0; i < 17; i++) orb(left + 0.25 * Math.sin(i * 2), 1.78 + 0.15 * (i % 3), cz - 0.89 + i * 0.085, 0.19, i % 2 ? gold : cream);
    for (let i = 0; i < 3; i++) drum(left + 0.19, 1.86, cz + 0.62 + i * 0.23, 0.127, 0.44, red, 0.09, false);
    box(cx, 1.42, back, 3.2, 2.36, 0.39, ink);
    for (let i = -4; i <= 4; i++) box(cx + 0.34 * i, 2.39, back + 0.21, 0.19, 0.34, 0.04, cream, false, [0, 0, -0.47]);
    box(cx - 0.06, 2.98, back, 3.22, 0.38, 0.31, ink, true, [0, 0, 0.31]);
    for (let i = -4; i <= 4; i++) box(cx - 0.06 + 0.32 * i, 2.98 + 0.103 * i, back + 0.17, 0.19, 0.38, 0.04, cream, false, [0, 0, -0.27]);
    for (let i = 0; i < 3; i++) box(cx, 1.73 - i * 0.43, back + 0.22, 2.7, 0.057, 0.03, cream, false);
    for (let i = 0; i < 3; i++) {
      drum(cx - 2.53, 0.44 + i * 0.4, back, 0.72, 0.39, steel);
      for (let k = 0; k < 6; k++) orb(cx - 2.53 + 0.46 * Math.cos(k * 1.047), 0.64 + i * 0.4, back + 0.46 * Math.sin(k * 1.047), 0.105, ink);
    }
    for (const s of [-1, 0, 1]) beam([cx + 2.5 + s * 0.49, F, back + 0.36 + (s === 0 ? 0.53 : -0.32)], [cx + 2.5, 2.63, back + 0.36], 0.067, gold);
    spot(cx + 2.5, 2.71, back + 0.36);
    for (const s of [-1, 1]) beam([left + s * 0.45, F, cz + 2], [left - s * 0.45, 1.3, cz + 2], 0.07, wood);
    box(left, 1.26, cz + 2, 1.14, 0.12, 1.1, red);
    box(left - 0.51, 1.68, cz + 2, 0.12, 0.89, 1.12, cream);
    for (let i = -3; i <= 3; i++) {
      const x = cx + i * 0.53;
      box(x, 0.69, z1 + 1.04, 0.33, 0.91, 0.14, cream);
      add(new T.ConeGeometry(0.235, 0.24, 4), cream, [x, 1.26, z1 + 1.04], undefined, false);
      orb(x, 0.77, z1 + 1.17, 0.2, green);
    }
    box(cx, 0.71, z1 + 0.95, 3.64, 0.12, 0.12, oak);
    for (let i = -1; i <= 1; i++) planter(cx + i * 1.14, z1 + 0.5, "daisy");
    for (let i = 0; i < 9; i++) orb(cx - 2.61 + 0.59 * Math.cos(i * 0.7), 0.4, z1 + 0.92 + 0.59 * Math.sin(i * 0.7), 0.19, steel);
    for (const s of [-1, 0, 1]) drum(cx - 2.61 + 0.19 * s, 0.81, z1 + 0.92, 0.012, s ? 0.61 : 1, s ? red : gold, 0.23, false);
    for (const s of [-1, 1]) drum(cx - 2.61 + s * 0.89, 0.47, z1 + 0.77, 0.23, 0.46, wood);
    box(cx + 2.87, 0.27, z1 + 0.71, 1.8, 0.055, 1.28, red);
    for (let i = -2; i <= 2; i++) box(cx + 2.87 + i * 0.34, 0.31, z1 + 0.71, 0.09, 0.02, 1.28, cream, false);
    box(cx + 2.87, 0.57, z1 + 0.67, 0.74, 0.53, 0.61, oak);
    add(new T.TorusGeometry(0.27, 0.05, 4, 8), wood, [cx + 2.87, 0.83, z1 + 0.67]);
    for (const s of [-1, 1]) orb(cx + 2.87 + s * 0.66, 0.45, z1 + 0.69, 0.23, cream);
  }

  if (id === "act4_save_2026") {
    const tx = x0 + 1.37,
      tz = z0 - 0.84;
    for (const s of [-1, 1]) box(tx + s * 0.44, 2.61, tz, 0.14, 4.74, 0.32, red);
    for (let i = 0; i < 6; i++) {
      const y = F + i * 0.77;
      beam([tx - 0.44, y, tz], [tx + 0.44, y + 0.77, tz], 0.056, cream);
      beam([tx + 0.44, y, tz], [tx - 0.44, y + 0.77, tz], 0.056, cream);
      box(tx, y + 0.77, tz, 1, 0.12, 0.46, red);
    }
    box(tx + 1.02, 4.34, tz, 2.9, 0.3, 0.54, cream);
    for (let i = 0; i < 5; i++) box(tx + 0.61 + i * 0.39, 4.34, tz + 0.28, 0.15, 0.3, 0.04, red, false);
    const dome = cx + 3.05;
    for (let j = 0; j < 4; j++) add(new T.TorusGeometry(1.015, 0.036, 4, 10, Math.PI), gold, [dome, 0.46, back], [0, (j * Math.PI) / 4, 0], false);
    beam([dome, 1.09, back], [dome + 1, 2.01, back + 0.35], 0.21, steel);
    orb(dome + 1, 2.01, back + 0.35, 0.24, cyan);
    for (let i = -1; i <= 1; i++) {
      const x = cx + i * 1.04,
        z = back + i * i * 0.17;
      box(x, 0.98, z, 1.04, 1.48, 0.75, steel);
      box(x, 1.76, z, 0.98, 0.85, 0.68, ink);
      box(x, 1.77, z + 0.36, 0.77, 0.55, 0.04, [cyan, lime, gold][i + 1]!, false);
      for (let j = -1; j <= 1; j++) orb(x + 0.25 * j, 1.31, z + 0.42, 0.094, j ? red : gold);
    }
    for (const s of [-1, 1]) {
      const z = cz + s * 0.86;
      for (const k of [-1, 1]) beam([left + 0.35 * k, F, z], [left + 0.35 * k, 1.32, z], 0.077, steel);
      orb(left, 1.66, z, 0.81, cream, true);
      drum(left, 1.66, z, 0.74, 0.3, red);
      drum(left, 2.43, z, 0.22, 0.2, steel);
      beam([left + 0.58, 0.64, z], [left + 0.58, 0.64, cz], 0.12, gold);
      for (let i = 0; i < 3; i++) drum(left + 0.58, 0.64, cz + s * i * 0.32, 0.13, 0.13, ink, 0.13, false, [Math.PI / 2, 0, 0]);
      box(left, 0.71, cz + s * 2.44, 0.98, 0.94, 1, oak);
      box(left + 0.5, 0.71, cz + s * 2.44, 0.04, 0.24, 1, steel, false);
    }
    for (let i = -4; i <= 4; i++) {
      const x = cx + i * 0.93,
        z = z1 + 1.28 - 0.04 * i * i;
      box(x, 0.56, z, 0.94, 0.64, 0.48, steel);
      for (const s of [-1, 1]) box(x + s * 0.22, 0.56, z + 0.25, 0.21, 0.57, 0.05, gold, false, [0, 0, -0.38]);
      if (i % 2) spot(x, 1.12, z);
      else drum(x, 1.03, z, 0.17, 0.31, i ? cyan : gold);
    }
    const finish = mark("pulse", [tx, 5.05, tz]);
    for (const s of [-1, 1]) orb(tx + s * 0.44, 5.05, tz, 0.18, red);
    finish();
  }
  if (id === "act3_hot_seat") {
    for (let i = -8; i <= 8; i++) {
      const x = cx + i * 0.47;
      drum(x, 2.41, back, 0.31, 4.34, i % 2 ? teal : wine, 0.3, false);
      if (i % 4 === 0) {
        drum(x, 2.37, back + 0.32, 0.074, 4.26, [cyan, red, gold][(i + 8) % 3]!, 0.074, false);
        spot(x, 4.51, back + 0.2);
      }
      if (i > -8) {
        const swag = (k: number): V => [cx + k * 0.47, 4.4 - 0.56 * Math.abs(Math.sin((k * Math.PI) / 8)), back + 0.37];
        beam(swag(i - 1), swag(i), 0.077, gold);
      }
    }
    box(left, 0.54, cz, 1, 0.28, 1.33, steel);
    for (const s of [-1, 1]) wheel(left + 0.46, 0.41, cz + s * 0.48, 0.17, ink);
    drum(left, 1.18, cz, 0.14, 1.1, steel);
    box(left, 2.04, cz, 0.86, 0.86, 1.23, ink);
    wheel(left + 0.53, 2.04, cz, 0.33, steel);
    wheel(left + 0.71, 2.04, cz, 0.42, ink);
    wheel(left + 0.8, 2.04, cz, 0.28, cyan);
    box(left, 2.19, cz + 0.64, 0.69, 0.45, 0.08, cyan);
    orb(left, 2.59, cz, 0.17, red);
    drum(left, 1.82, cz - 1.83, 0.085, 3.16, steel);
    beam([left, 3.38, cz - 1.83], [left + 0.49, 4.04, cz + 0.72], 0.064, ink);
    orb(left + 0.49, 4.04, cz + 0.72, 0.24, ink, true);
    drum(cx + 2.76, 1.62, back + 0.55, 0.087, 2.76, gold);
    sign("APPLAUSE", cx + 2.76, 3, back + 0.55, 0.115);
    for (const s of [-1, 1]) {
      const x = cx + s * 2.46;
      planter(x + s, z1 + 0.67, "palm");
      box(x, 0.54, z1 + 0.68, 1.24, 0.52, 0.72, ink, true, [-0.28, 0, 0]);
      box(x, 0.57, z1 + 1.04, 0.94, 0.23, 0.04, steel, false);
      drum(left, 0.96, cz + s * 2.76, 0.34, 1.44, gold, 0.52);
      orb(left, 1.67, cz + s * 2.76, 0.35, red, true);
      star(left, 2.28, cz + s * 2.76, 0.48);
    }
    for (let i = -3; i <= 3; i++) spot(cx + i * 0.54, 0.52, z1 + 1.38 - 0.05 * i * i);
  }
  if (id === "act5_wrapped_bingo") {
    stall(teal);
    for (let i = -1; i <= 1; i++) {
      const z = cz + i * 0.71;
      drum(left, 1.97, z, 0.27, 0.68, [pink, lime, cream][i + 1]!, 0.3);
      drum(left, 2.34, z, 0.26, 0.12, gold);
      orb(left + 0.29, 1.89, z, 0.09, steel);
    }
    for (let i = 0; i < 7; i++) box(left + 0.52, 0.98, cz - 0.75 + i * 0.25, 0.07, 0.75, 0.25, hue(i), false);
    box(cx, 0.81, back, 2, 1.14, 1, wood);
    box(cx, 1.42, back, 2.38, 0.17, 1.26, gold);
    for (const s of [-1, 1]) drum(cx + s * 1.14, 2.02, back, 0.09, 1.38, wood);
    const center: V = [cx, 2.59, back];
    const finish = mark("spin", center);
    for (let i = 0; i < 6; i++) add(new T.TorusGeometry(1, 0.049, 3, 12), gold, center, [(i * Math.PI) / 6, 0, 0], false);
    for (let i = -2; i <= 2; i++)
      add(new T.TorusGeometry(Math.sqrt(1 - (i * 0.35) ** 2), 0.041, 3, 12), gold, [cx + i * 0.35, 2.59, back], [0, Math.PI / 2, 0], false);
    finish();
    for (let i = 0; i < 14; i++) orb(cx + 0.64 * Math.cos(i * 2.4), 2.14 + (i % 4) * 0.18, back + 0.51 * Math.sin(i * 2.4), 0.21, hue(i));
    const x = cx + 2.78;
    box(x, 1.28, back, 2.22, 2.08, 0.42, wood);
    for (let j = 0; j < 3; j++) {
      box(x, 0.38 + j * 0.92, back + 0.25, 2.26, 0.12, 0.57, oak);
      if (j === 0) for (let i = -1; i <= 1; i++) gift(x + i * 0.65, 0.44, back + 0.44, 0.51, hue(i + 1));
      if (j === 1) for (let i = 0; i < 6; i++) drum(x - 0.83 + i * 0.32, 1.67, back + 0.43, 0.12, 0.6, hue(i));
    }
    cup(x, 2.28, back, 0.36);
    box(cx - 2.87, 3.39, back, 2.75, 0.18, 0.22, wood);
    for (const s of [-1, 1]) box(cx - 2.87 + s * 1.22, 1.81, back, 0.16, 3.14, 0.22, wood);
    beam([cx - 2.87, 3.39, back], [cx - 2.87, 2.17, back], 0.028, gold);
    star(cx - 2.87, 2.08, back, 0.89, 7);
    for (let i = 0; i < 9; i++) box(cx - 3.95 + i * 0.27, 3.01 - 0.18 * Math.sin(i * 0.39), back + 0.18, 0.23, 0.35, 0.045, hue(i), false);
    for (let i = -3; i <= 3; i++) {
      const x = cx + i * 1.1,
        z = z1 + 0.93 - 0.035 * i * i;
      if (i % 2) planter(x, z, "cactus");
      else {
        drum(x, 0.62, z, 0.27, 0.76, cream, 0.32);
        drum(x, 1.05, z, 0.23, 0.12, red);
        for (const s of [-1, 1]) orb(x + s * 0.11, 0.65, z + 0.25, 0.073, gold);
      }
    }
  }
  if (id === "finale_awards") {
    for (let i = 0; i < 4; i++) {
      const x = 1.04 + i * 0.95,
        z = z0 - 1.19 + 0.08 * i * i;
      drum(x, 1.92, z, 0.16, 3.36, cream, 0.23);
      for (const y of [0.36, 3.58]) drum(x, y, z, 0.32, 0.23, gold);
      if (i < 3) curtain(x + 0.47, z, 3.18, red);
    }
    box(left, 0.79, cz, 1.18, 1.1, 2.4, wine);
    for (let i = 0; i < 3; i++) {
      drum(left, 1.46 + i * 0.51, cz, 0.68 - i * 0.19, 0.12, gold);
      for (let j = 0; j < 5 - i * 2; j++) drum(left, 1.72 + i * 0.51, cz + (j - 2 + i) * 0.29, 0.135, 0.39, cream, 0.059, false);
    }
    orb(left, 3.04, cz, 0.24, gold);
    for (const s of [-1, 1]) {
      const z = cz + s * 2.33;
      drum(left, 1.07, z, 0.54, 1.66, cream, 0.69);
      drum(left, 1.97, z, 0.64, 0.18, gold);
      if (s < 0) cup(left, 2.06, z, 0.53);
      else {
        drum(left, 2.42, z, 0.08, 0.73, gold);
        star(left, 3, z, 0.77);
      }
    }
    for (let i = -5; i <= 5; i++) {
      const anchor = (k: number): V => [cx + k * 0.83, 1.04, z1 + 1.56 - 0.036 * k * k];
      const [x, y, z] = anchor(i);
      drum(x, 0.64, z, 0.055, 0.8, gold, 0.083, false);
      orb(x, y, z, 0.13, gold);
      if (i > -5) {
        const last = anchor(i - 1),
          p: V = [x - 0.415, 0.81, (last[2] + z) / 2];
        beam(last, p, 0.053, red);
        beam(p, [x, y, z], 0.053, red);
      }
      if (Math.abs(i) === 3) planter(x, z1 + 0.55, "rose");
      if (Math.abs(i) === 1) gift(x, F, z1 + 0.54, 0.55, i < 0 ? pink : teal);
      if (Math.abs(i) === 4) spot(x, 0.55, z1 + 0.48);
    }
  }
}
