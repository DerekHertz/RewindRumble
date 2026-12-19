import { useMemo, useEffect, useRef } from "react";
import * as T from "three";
import { useFrame } from "@react-three/fiber";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { buildLobbyRoom, DECK_TOP as F, type DeckLayout } from "./Island";
import { RISE, DRUM, PLAZA_CENTER, PIER_RADIUS, plazaRadius } from "./lobbyIslandColliders";
import { makeOutlineMaterial, makeToonMaterial, part, hullGeometry, merge } from "./toon";
import { paintBunting, paintCircularPlaza, toTexture } from "./paintings";
import { INK, CREAM } from "./look";

type V = [number, number, number];
const gold = "#E6A744",
  oak = "#965235",
  honey = "#DE9753",
  stone = "#F6D5A2",
  plum = "#574263",
  sand = "#C38265";
const box = (w: number, h: number, d: number) => new T.BoxGeometry(w, h, d);
const drum = (r: number, h: number, b = r, n = 12) => new T.CylinderGeometry(r, b, h, n);
const ball = (r: number) => new T.SphereGeometry(r, 7, 4);
const tau = Math.PI * 2;
const vector = (p: V) => new T.Vector3(...p);
function cable(points: V[], radius: number) {
  return new T.TubeGeometry(new T.CatmullRomCurve3(points.map(vector)), 16, radius, 5);
}

export function buildPlaza(deck: DeckLayout) {
  const [cx, cz] = PLAZA_CENTER,
    [dx, dz] = deck.room,
    R = plazaRadius(deck),
    upper = F + RISE;
  const pieces: T.BufferGeometry[] = [],
    ink: T.BufferGeometry[] = [],
    floating: T.BufferGeometry[] = [],
    lights: number[] = [],
    flags: T.BufferGeometry[] = [];
  function add(g: T.BufferGeometry, c: string, p: V, r: V = [0, 0, 0], outline = true, lit = 1) {
    const geo = part(g, c, p, r, lit);
    g.dispose();
    pieces.push(geo);
    if (outline) ink.push(geo);
  }
  function lantern(x: number, y: number, z: number) {
    add(drum(0.034, 0.81, 0.034, 5), oak, [x, y + 0.64, z]);
    add(drum(0.21, 0.43, 0.17, 6), "#FFD771", [x, y, z], undefined, false, 1.65);
    for (const h of [-0.24, 0.24]) add(drum(0.14, 0.13, 0.3, 6), gold, [x, y + h, z]);
    for (let i = 0; i < 4; i++) add(box(0.03, 0.48, 0.03), oak, [x + 0.18 * Math.sin(i * 1.57), y, z + 0.18 * Math.cos(i * 1.57)], undefined, false);
    lights.push(x, y, z);
  }
  function spire(x: number, z: number, r: number, depth: number) {
    // Staggered polygon belts give the rock a broken silhouette all the way down to the tip.
    const widths = [0.99, 0.92, 0.81, 0.55, 0.39, 0.04];
    for (let i = 0; i < 5; i++) {
      const h = depth / 5;
      add(
        drum(r * widths[i]!, h + 0.12, r * widths[i + 1]!, 9),
        [sand, "#98646B", plum, "#795572", "#44375E"][i]!,
        [x + 0.15 * Math.sin(i), -0.26 - (i + 0.5) * h, z],
        [0, i * 0.24, 0],
      );
      for (let j = 0; j < 7; j++) {
        const a = (tau * j) / 7 + i * 0.46;
        const d = r * widths[i + 1]!;
        add(
          new T.IcosahedronGeometry(1).scale(0.19 * r, h * 0.86, 0.18 * r),
          [sand, "#906070", "#785571", plum, "#473756"][i]!,
          [x + d * Math.cos(a), -0.22 - (i + 0.47) * h, z + d * Math.sin(a)],
          [0.1, a, 0.2],
        );
      }
    }
  }
  function ledge(x: number, z: number, r: number) {
    add(drum(r, 0.48, r * 0.95, 16), stone, [x, F - 0.256, z]);
    add(drum(r * 0.95, 0.045, r * 0.95, 16), honey, [x, F - 0.04, z]);
    add(drum(r * 0.98, 0.08, r * 0.98, 16), gold, [x, F - 0.43, z], undefined, false);
  }
  ledge(cx, cz, R);
  spire(cx, cz, R, 4.92);
  ledge(4.05, -4.05, PIER_RADIUS);
  spire(4.05, -4.05, PIER_RADIUS, 2.56);
  lantern(5.44, -1.49, -4.05);
  for (let i = 0; i < 5; i++) {
    const a = -0.33 + i * 0.64;
    lantern(cx + R * Math.cos(a), -1.62, cz + R * Math.sin(a));
  }
  for (const [x, y, z] of [
    [-4.5, -4.34, 4.7],
    [3.28, -3.68, 2.81],
  ] as const)
    floating.push(part(new T.OctahedronGeometry(0.68).scale(0.78, 1.26, 0.85), plum, [x, y, z], [0.26, 0.48, 0.16]));
  // Scalloped stone pockets and trailing foliage.
  for (const a of [0.52, 1.38, 2.24, 3.45]) {
    const x = cx + R * Math.cos(a),
      z = cz + R * Math.sin(a);
    add(drum(0.85, 0.48, 0.57, 9), stone, [x, -0.04, z]);
    for (let i = -1; i <= 1; i++) {
      const u = x + 0.28 * i * Math.sin(a),
        v = z - 0.28 * i * Math.cos(a);
      add(new T.IcosahedronGeometry(0.29), i % 2 ? "#4F9C66" : "#7EB846", [u, 0.31, v]);
      for (let j = 0; j < 5; j++)
        add(
          new T.OctahedronGeometry(0.081),
          i % 2 ? CREAM : "#FF8175",
          [u + 0.09 * Math.cos(j * 1.26), 0.586, v + 0.09 * Math.sin(j * 1.26)],
          undefined,
          false,
        );
      add(ball(0.067), gold, [u, 0.64, v], undefined, false);
    }
    for (let j = 0; j < 9; j++) {
      const d = 0.75 - j * 0.037;
      add(
        new T.OctahedronGeometry(0.21).scale(0.85, 1.36, 0.75),
        j % 2 ? "#318060" : "#66AC48",
        [x + d * Math.cos(a) + 0.14 * Math.sin(j), 0.09 - j * 0.23, z + d * Math.sin(a)],
        [0, 0.3, j % 2 ? 0.38 : -0.38],
      );
    }
  }
  // Chamfered veranda carried on arched supports.
  const vx = dx - 3.75,
    vz = dz + 0.15;
  const shape = new T.Shape();
  const corners = [
    [-2.75, -3.98],
    [-2.22, -4.4],
    [2.22, -4.4],
    [2.75, -3.98],
    [2.75, 3.98],
    [2.22, 4.4],
    [-2.22, 4.4],
    [-2.75, 3.98],
  ] as const;
  corners.forEach(([x, z], i) => (i ? shape.lineTo(x, z) : shape.moveTo(x, z)));
  shape.closePath();
  add(
    new T.ExtrudeGeometry(shape, { depth: 0.38, bevelThickness: 0.059, bevelSize: 0.059, bevelSegments: 1 }),
    oak,
    [vx, upper - 0.48, vz],
    [-Math.PI / 2, 0, 0],
  );
  for (let i = 0; i < 17; i++) {
    const w = 5.5 - Math.max(0, Math.abs(i - 8) - 7) * 0.6;
    add(box(w, 0.09, 0.512), i % 2 ? honey : "#EAAF68", [vx, upper - 0.045, vz + (i - 8) * 0.516], undefined, false);
  }
  for (const side of [-1, 1]) {
    const x = vx + side * 2.57;
    for (const z of [-3.7, 0, 3.7]) {
      add(box(0.39, 2.2, 0.39), oak, [x, 0.1, vz + z]);
      add(box(0.53, 0.2, 0.53), gold, [x, 0.86, vz + z]);
    }
    for (const z of [-1.85, 1.85]) {
      add(
        cable(
          [
            [x, -0.18, vz + z - 1.83],
            [x, 0.81, vz + z],
            [x, -0.18, vz + z + 1.83],
          ],
          0.18,
        ),
        honey,
        [0, 0, 0],
      );
      add(drum(0.25, 0.18), gold, [x, 0.91, vz + z], undefined, false, 1.4);
    }
  }
  for (let i = 0; i < 6; i++) {
    const x = dx - 0.75 + i * 0.5,
      y = upper - i * 0.225;
    add(box(0.52, 0.24, 2.48), i % 2 ? honey : "#EAB068", [x, y - 0.12, dz - 0.78]);
    add(box(0.06, 0.075, 2.48), gold, [x + 0.24, y - 0.05, dz - 0.78], undefined, false);
  }
  const bx = dx + DRUM.x,
    bz = dz + DRUM.z;
  add(drum(DRUM.r, 0.49), oak, [bx, F + 0.215, bz]);
  add(drum(0.69, 0.08), CREAM, [bx, F + 0.485, bz]);
  for (let i = 0; i < 14; i++) {
    const a = (i * tau) / 14;
    add(box(0.078, 0.44, 0.07), gold, [bx + 0.68 * Math.cos(a), F + 0.23, bz + 0.68 * Math.sin(a)], undefined, false);
    add(
      box(0.075, 0.54, 0.1),
      "#ED6059",
      [bx + 0.666 * Math.cos(a + 0.22), F + 0.22, bz + 0.666 * Math.sin(a + 0.22)],
      [i % 2 ? 0.74 : -0.74, -a - 0.22, 0],
      false,
    );
  }
  // Brass floor lamp and overhead festival lights.
  const lamp: V = [dx - 5.91, upper + 1.02, dz + 3.4];
  add(drum(0.056, 2.05), gold, lamp);
  add(drum(0.39, 0.12), oak, [lamp[0], upper + 0.06, lamp[2]]);
  add(drum(0.33, 0.64, 0.57), "#FFE195", [lamp[0], upper + 2, lamp[2]], undefined, true, 1.32);
  const post: V[] = [
    [dx - 6.34, upper + 3.95, dz + 3.91],
    [dx - 6.34, upper + 4.38, dz - 3.72],
    [dx - 1.54, upper + 3.96, dz - 3.78],
  ];
  for (const [x, y, z] of post) {
    add(box(0.24, y - upper, 0.24), oak, [x, (upper + y) / 2, z]);
    add(box(0.37, 0.21, 0.37), gold, [x, y, z]);
  }
  for (let i = 0; i < 2; i++) {
    const a = vector(post[i]!),
      b = vector(post[i + 1]!);
    const points = Array.from({ length: 17 }, (_, j) => {
      const p = a.clone().lerp(b, j / 16);
      p.y -= 0.96 * Math.sin((Math.PI * j) / 16);
      p.x -= 0.31 * Math.sin((Math.PI * j) / 16);
      return p;
    });
    add(new T.TubeGeometry(new T.CatmullRomCurve3(points), 20, 0.09, 6), oak, [0, 0, 0]);
    for (let j = 1; j < 16; j += 2) {
      const p = points[j]!;
      add(ball(0.135), "#FFE694", [p.x, p.y - 0.17, p.z], undefined, true, 1.6);
      lights.push(p.x, p.y - 0.17, p.z);
    }
    if (i === 0)
      for (let n = 0; n < 4; n++) {
        const p = points[5 + 2 * n]!,
          g = new T.PlaneGeometry(0.91, 1.21);
        const uv = g.getAttribute("uv");
        for (let j = 0; j < uv.count; j++) uv.setX(j, (n + uv.getX(j)) / 4);
        flags.push(g.rotateY(Math.PI / 2).translate(p.x + 0.26, p.y - 0.62, p.z));
      }
  }
  // Bridge crown and a clear eastern takeoff lane.
  for (let i = 0; i < 10; i++) {
    const a = 1.93 + i * 0.22;
    add(box(0.308, 0.16, 2.21), i % 2 ? "#D78C50" : "#EDBA77", [a, F - 0.08 + 0.144 * Math.sin((i * Math.PI) / 9), -a], [0, Math.PI / 4, 0]);
  }
  for (const side of [-1, 1]) {
    const s = side * 0.78;
    for (const a of [1.95, 3.76]) add(box(0.15, 0.76, 0.15), oak, [a + s, F + 0.38, -a + s]);
    add(
      cable(
        [
          [1.95 + s, 1.02, -1.95 + s],
          [2.83 + s, 0.81, -2.83 + s],
          [3.76 + s, 1.02, -3.76 + s],
        ],
        0.042,
      ),
      stone,
      [0, 0, 0],
    );
  }
  for (let i = 0; i < 9; i++) add(box(1.9, 0.22, 0.323), i % 2 ? honey : "#F0AD63", [4.48, F - 0.118, -3.34 + i * 0.325]);
  for (const [x, z] of [
    [-6.4, 6.2],
    [1.6, -4.6],
  ] as const) {
    const colors = [TOY_RAMPS.coral[500], TOY_RAMPS.mint[500], TOY_RAMPS.sunbeam[500]];
    for (let i = 0; i < 3; i++) {
      const end: V = [x + (i - 1) * 0.54, 2.21 + (i === 1 ? 0.65 : 0), z + i * 0.19];
      floating.push(part(cable([[x, 0, z], end], 0.024), oak, [0, 0, 0]), part(ball(0.4).scale(1, 1.24, 1), colors[i]!, end));
    }
  }
  // The seat, table and their collision boxes use the same tier offset.
  const room = buildLobbyRoom();
  pieces.push(room.body.translate(dx, RISE, dz));
  const air = merge(floating),
    halos = new T.BufferGeometry();
  halos.setAttribute("position", new T.Float32BufferAttribute(lights, 3));
  const shell = merge(ink);
  const smooth = hullGeometry(shell);
  const surfaces = [smooth.toNonIndexed(), room.hull.translate(dx, RISE, dz).toNonIndexed()];
  const result = {
    floor: new T.CircleGeometry(R * 0.963, 16),
    shadow: new T.CircleGeometry(R, 16),
    body: merge(pieces),
    hull: merge(surfaces),
    air,
    airInk: hullGeometry(air),
    halos,
    flags: merge(flags),
    lines: room.creases.translate(dx, RISE, dz),
  };
  for (const g of [...pieces, ...flags, ...floating, ...surfaces, shell, smooth, room.hull]) g.dispose();
  return result;
}

export function disposeLobbyResources(resources: Record<string, { dispose(): void }>) {
  for (const resource of Object.values(resources)) resource.dispose();
}

export function buildPlazaMaterials(floor: T.Texture, flags: T.Texture) {
  return {
    floor,
    flags,
    toon: makeToonMaterial(),
    ink: makeOutlineMaterial(2.35),
    lines: new T.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.48 }),
    bunting: new T.MeshBasicMaterial({ map: flags, side: T.DoubleSide, alphaTest: 0.5 }),
    plaza: new T.MeshBasicMaterial({ map: floor }),
    shadow: new T.ShadowMaterial({ transparent: true, depthWrite: false, color: "#281C44", opacity: 0.2 }),
    glow: new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      vertexShader: `void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);gl_PointSize=20.;}`,
      fragmentShader: `void main(){gl_FragColor=vec4(1.,.74,.35,.4*max(0.,1.-2.*length(gl_PointCoord-.5)));}`,
    }),
  };
}

export function LobbyIsland({ deck }: { deck: DeckLayout }) {
  const art = useMemo(() => buildPlaza(deck), [deck]);
  const mats = useMemo(() => buildPlazaMaterials(toTexture(paintCircularPlaza()), toTexture(paintBunting())), []);
  const floating = useRef<T.Group>(null);
  useFrame(({ clock }) => {
    if (floating.current) floating.current.position.y = 0.105 * Math.sin(clock.elapsedTime * 1.6);
  });
  useEffect(() => () => disposeLobbyResources(art), [art]);
  useEffect(() => () => disposeLobbyResources(mats), [mats]);
  return (
    <>
      <mesh castShadow geometry={art.body} material={mats.toon} />
      <mesh geometry={art.hull} material={mats.ink} />
      <lineSegments geometry={art.lines} material={mats.lines} />
      <group ref={floating}>
        <mesh geometry={art.air} material={mats.toon} />
        <mesh geometry={art.airInk} material={mats.ink} />
      </group>
      <mesh geometry={art.flags} material={mats.bunting} />
      <mesh geometry={art.floor} material={mats.plaza} position={[PLAZA_CENTER[0], F + 0.002, PLAZA_CENTER[1]]} rotation={[-Math.PI / 2, 0, 0]} />
      <mesh
        receiveShadow
        geometry={art.shadow}
        material={mats.shadow}
        position={[PLAZA_CENTER[0], F + 0.006, PLAZA_CENTER[1]]}
        rotation={[-Math.PI / 2, 0, 0]}
      />
      <points geometry={art.halos} material={mats.glow} />
    </>
  );
}
