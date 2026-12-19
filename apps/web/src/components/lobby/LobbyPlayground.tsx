import { RigidBody, CuboidCollider } from "@react-three/rapier";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { DECK_TOP, type Cuboid, type DeckLayout } from "../../kit3d/Island";
import { cuboidCollider, slickSkins, lobbyObstacles } from "../../kit3d/islandColliders";
import { merge, part, makeToonMaterial } from "../../kit3d/toon";
import { Particles3D, type Burst } from "../../kit3d/Particles3D";

export function toyBlocks({ room: [dx, dz] }: DeckLayout): Cuboid[] {
  return [
    [-4.6 + dx, DECK_TOP + 0.45, -3.1 + dz, 0.92, 0.45, 0.79],
    [-4.6 + dx, DECK_TOP + 0.06, -1.85 + dz, 0.66, 0.06, 0.42],
    [-0.3, DECK_TOP + 0.42, -4.1, 0.46, 0.42, 0.45],
  ];
}
export function toyColliders(deck: DeckLayout) {
  const boxes = toyBlocks(deck);
  const obstacles = [...boxes, ...lobbyObstacles(deck)];
  return boxes.flatMap((b) => [cuboidCollider(b, 0.8), ...slickSkins(b, obstacles)]);
}
export function landing(x: number, z: number, h: number, vy: number, remaining: number) {
  if (Math.abs(x + 4.2) < 0.73 && Math.abs(z - 1.5) < 2.15 && Math.abs(h - 1.09) < 0.1 && vy < -3.5) return 11.2;
  if (Math.abs(x + 4.6) < 0.68 && Math.abs(z + 1.85) < 0.44 && Math.abs(h - 0.12) < 0.11 && remaining <= 0) return 10.5;
  return 0;
}
export function orbit(x: number, z: number) {
  return Math.hypot(x + 1.6, z - 6.9) < 1.3 ? { x: (6.9 - z) * 1.6, z: (x + 1.6) * 1.6 } : null;
}
export const trigger = (x: number, z: number, elapsed: number) => Math.hypot(x - 0.8, z + 3.7) < 0.65 && elapsed >= 2500;
export const restack = (moved: number, elapsed: number, occupied: boolean) => moved >= 2 && elapsed >= 10000 && !occupied;
export interface Playground {
  room: DeckLayout["room"];
  fired: number;
  spawn: Burst;
  sound: (s: "boing" | "pop") => void;
}

const gold = "#FFC54A";
function buildToy(kind: "vinyl" | "barrel" | "base") {
  const parts: THREE.BufferGeometry[] = [];
  function disk(r: number, h: number, c: string, y: number, x = 0, z = 0, glow = 1) {
    parts.push(part(new THREE.CylinderGeometry(r, r, h, 48), c, [x, y, z], undefined, glow));
  }
  function rim(r: number, c: string, y: number, x = 0, z = 0, width = 0.016) {
    parts.push(part(new THREE.TorusGeometry(r, width, 6, 56), c, [x, y, z], [Math.PI / 2, 0, 0], 2));
  }
  if (kind === "vinyl") {
    disk(1.35, 0.03, "#231E40", 0.015);
    for (let i = 0; i < 8; i++) rim(0.48 + i * 0.099, ["#422C64", "#22475F", "#6D3659"][i % 3]!, 0.03, 0, 0, 0.007);
    rim(1.29, "#58FFEC", 0.04, 0, 0, 0.038);
    rim(1.19, gold, 0.04);
    disk(0.42, 0.018, "#F15F83", 0.04);
    disk(0.13, 0.08, gold, 0.08);
    parts.push(part(new THREE.BoxGeometry(0.24, 0.015, 0.07), gold, [0.24, 0.055, 0]));
  } else if (kind === "barrel") {
    disk(0.39, 1.5, "#E44037", 0);
    disk(0.32, 0.02, "#41203B", 0.76);
    for (const y of [-0.64, 0.46, 0.71]) disk(0.43, 0.09, gold, y);
  } else {
    for (const x of [-0.7, 0.1]) parts.push(part(new THREE.CylinderGeometry(0.4, 0.4, 0.18, 20), "#8D3640", [x, 0.41, -4.1], [0, 0, Math.PI / 2]));
    disk(0.65, 0.06, gold, 0.03, 0.8, -3.7);
    disk(0.54, 0.09, "#F52627", 0.09, 0.8, -3.7);
    rim(0.56, "#FF962D", 0.1, 0.8, -3.7, 0.04);
    parts.push(part(new THREE.BoxGeometry(0.08, 0.08, 0.86), gold, [-0.68, 0.14, 6.5], [0, -0.42, 0]));
  }
  return merge(parts);
}

export function LobbyPlayground({ play, deck }: { play: Playground; deck: DeckLayout }) {
  const blocks = useMemo(() => toyColliders(deck), [deck]);
  const record = useRef<THREE.Mesh>(null),
    gun = useRef<THREE.Mesh>(null);
  const art = useMemo(() => ({ vinyl: buildToy("vinyl"), base: buildToy("base"), barrel: buildToy("barrel"), mat: makeToonMaterial() }), []);
  useEffect(() => () => Object.values(art).forEach((a) => a.dispose()), [art]);
  useFrame((_, dt) => {
    if (record.current) record.current.rotation.y -= 1.6 * dt;
    if (gun.current) {
      const kick = 0.32 * Math.exp(-Math.max(0, performance.now() - play.fired) / 100);
      gun.current.position.set(-0.3 - kick, 1 - kick, -4.1 - kick);
    }
  });
  return (
    <>
      <RigidBody type="fixed" colliders={false}>
        {blocks.map((c, i) => (
          <CuboidCollider key={i} {...c} />
        ))}
      </RigidBody>
      <group position-y={DECK_TOP}>
        <mesh ref={record} position={[-1.6, 0, 6.9]} geometry={art.vinyl} material={art.mat} />
        <mesh castShadow geometry={art.base} material={art.mat} />
        <mesh castShadow ref={gun} rotation={[0.64, 0.3, -0.53]} geometry={art.barrel} material={art.mat} />
      </group>
      <Particles3D play={play} />
    </>
  );
}
