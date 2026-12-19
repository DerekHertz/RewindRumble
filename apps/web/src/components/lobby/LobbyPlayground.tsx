import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { DECK_TOP, type DeckLayout } from "../../kit3d/Island";
import { CANNON } from "../../kit3d/lobbyIslandColliders";
export { toyBlocks } from "../../kit3d/lobbyIslandColliders";
import { merge, part, makeToonMaterial, makeOutlineMaterial, hullGeometry } from "../../kit3d/toon";
import { Particles3D, type Burst } from "../../kit3d/Particles3D";

// A late arrival used to drop through the relocated cannon carriage.
export function lobbySpawn(p: THREE.Vector3) {
  if (Math.abs(p.x - CANNON.x) < 0.9 && Math.abs(p.z - CANNON.z) < 0.9) p.z = CANNON.z + 1.0;
  return p;
}
export function landing(x: number, z: number, h: number, vy: number, remaining: number) {
  if (Math.abs(x + 4.2) < 0.73 && Math.abs(z - 1.5) < 2.15 && Math.abs(h - 1.09) < 0.1 && vy < -3.5) return 11.2;
  if (Math.abs(x + 3.44) < 0.44 && Math.abs(z + 3.1) < 0.6 && Math.abs(h - 0.62) < 0.14 && remaining <= 0) return 10.5;
  return 0;
}
export const TURNTABLE = { x: -2.9, z: 8.1, r: 1.35 };
const button = { x: 0.95, z: -3.15 };
export function orbit(x: number, z: number) {
  return Math.hypot(x - TURNTABLE.x, z - TURNTABLE.z) < TURNTABLE.r - 0.05 ? { x: (TURNTABLE.z - z) * 1.6, z: (x - TURNTABLE.x) * 1.6 } : null;
}
export const trigger = (x: number, z: number, elapsed: number) => Math.hypot(x - button.x, z - button.z) < 0.65 && elapsed >= 2500;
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
    parts.push(part(new THREE.CylinderGeometry(r, r, h, 32), c, [x, y, z], undefined, glow));
  }
  function rim(r: number, c: string, y: number, x = 0, z = 0, width = 0.009) {
    parts.push(part(new THREE.TorusGeometry(r, width, 4, 32), c, [x, y, z], [Math.PI / 2, 0, 0], 1));
  }
  if (kind === "vinyl") {
    disk(TURNTABLE.r, 0.03, "#231E40", 0.015);
    for (let i = 0; i < 8; i++) rim(0.48 + i * 0.099, ["#422C64", "#22475F", "#6D3659"][i % 3]!, 0.03, 0, 0, 0.007);
    rim(1.29, "#B37335", 0.04, 0, 0, 0.075);
    rim(1.19, gold, 0.04);
    disk(0.42, 0.018, "#F15F83", 0.04);
    disk(0.13, 0.08, gold, 0.08);
    parts.push(part(new THREE.BoxGeometry(0.24, 0.015, 0.07), gold, [0.24, 0.055, 0]));
  } else if (kind === "barrel") {
    disk(0.39, 1.5, "#E44037", 0);
    disk(0.32, 0.02, "#41203B", 0.76);
    for (const y of [-0.64, 0.46, 0.71]) disk(0.43, 0.09, gold, y);
  } else {
    for (const x of [CANNON.x - 0.4, CANNON.x + 0.4])
      parts.push(part(new THREE.CylinderGeometry(0.4, 0.4, 0.18, 20), "#A15A36", [x, 0.41, CANNON.z], [0, 0, Math.PI / 2]));
    disk(0.65, 0.06, gold, 0.03, button.x, button.z);
    disk(0.54, 0.09, "#F52627", 0.09, button.x, button.z);
    rim(0.56, "#FFF8EE", 0.1, button.x, button.z, 0.04);
    parts.push(part(new THREE.BoxGeometry(0.08, 0.08, 0.86), gold, [TURNTABLE.x + 0.92, 0.14, TURNTABLE.z - 0.4], [0, -0.42, 0]));
  }
  const joined = merge(parts);
  for (const piece of parts) piece.dispose();
  return joined;
}

export function LobbyPlayground({ play }: { play: Playground }) {
  const record = useRef<THREE.Mesh>(null),
    gun = useRef<THREE.Mesh>(null);
  const art = useMemo(() => {
    const vinyl = buildToy("vinyl"),
      base = buildToy("base"),
      barrel = buildToy("barrel");
    return {
      vinyl,
      base,
      barrel,
      mat: makeToonMaterial(),
      ink: makeOutlineMaterial(2.3),
      baseInk: hullGeometry(base),
      barrelInk: hullGeometry(barrel),
      bezel: hullGeometry(part(new THREE.CylinderGeometry(1.36, 1.36, 0.05, 48), "#96562F", [0, 0.025, 0])),
    };
  }, []);
  useEffect(() => () => Object.values(art).forEach((a) => a.dispose()), [art]);
  useFrame((_, dt) => {
    if (record.current) record.current.rotation.y -= 1.6 * dt;
    if (gun.current) {
      const kick = 0.32 * Math.exp(-Math.max(0, performance.now() - play.fired) / 100);
      gun.current.position.set(CANNON.x - kick, 1 - kick, CANNON.z - kick);
    }
  });
  return (
    <>
      <group position-y={DECK_TOP}>
        <mesh ref={record} position={[TURNTABLE.x, 0, TURNTABLE.z]} geometry={art.vinyl} material={art.mat} />
        <mesh position={[TURNTABLE.x, 0, TURNTABLE.z]} geometry={art.bezel} material={art.ink} />
        <mesh geometry={art.baseInk} material={art.ink} />
        <mesh castShadow geometry={art.base} material={art.mat} />
        <mesh castShadow ref={gun} rotation={[0.64, 0.3, -0.53]} geometry={art.barrel} material={art.mat}>
          <mesh geometry={art.barrelInk} material={art.ink} />
        </mesh>
      </group>
      <Particles3D play={play} />
    </>
  );
}
