/**
 * Comic FX and sky as camera-facing painted cards: puffy toot cloud, impact starburst, speed lines and the
 * illustrated golden cloud banks (all clouds merged into ONE draw call).
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { cellQuad, type CloudCell } from "./paintings";
import { cloudAtlas, fxAtlas } from "./fxAtlas";
import { CAMERA_QUAT, fromRef } from "./stage";

export type FxKind = "toot" | "burst" | "speed" | "confetti" | "poof" | "dust";

interface FxCardProps {
  kind: FxKind;
  position: THREE.Vector3 | [number, number, number];
  height: number;
  /** Screen-plane roll in radians. */
  roll?: number;
  /** Mirror horizontally. */
  flip?: boolean;
  phase?: number;
  /** One-shot effect: pops in, plays for `life` seconds, shrinks away, then calls `onDone`. */
  life?: number;
  onDone?: () => void;
}

/** Scale envelope of a one-shot effect: overshoot pop-in, hold, quick shrink-out. */
export function oneShotScale(age: number, life: number): number {
  if (age < 0.16) {
    const k = age / 0.16;
    return k * (1.25 - 0.25 * k);
  }
  const out = life - age;
  return out < 0.2 ? Math.max(0, out / 0.2) : 1;
}

function useAtlasMaterial(texture: THREE.Texture) {
  const mat = useMemo(
    () => new THREE.MeshBasicMaterial({ map: texture, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide }),
    [texture],
  );
  useEffect(() => () => mat.dispose(), [mat]);
  return mat;
}

export function FxCard({ kind, position, height, roll = 0, flip = false, phase = 0, life, onDone }: FxCardProps) {
  const atlas = fxAtlas();
  const cell: CloudCell = atlas.cells[kind];
  const geometry = useMemo(() => cellQuad(cell, height), [cell, height]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const material = useAtlasMaterial(atlas.texture);
  const card = useRef<THREE.Group>(null);
  const mesh = useRef<THREE.Mesh>(null);
  const born = useRef<number | null>(null);
  const done = useRef(false);

  useFrame((state) => {
    const t = state.clock.elapsedTime + phase;
    let env = 1;
    if (life !== undefined) {
      born.current ??= state.clock.elapsedTime;
      const age = state.clock.elapsedTime - born.current;
      env = oneShotScale(age, life);
      if (age >= life && !done.current) {
        done.current = true;
        onDone?.();
      }
    }
    if (card.current) card.current.quaternion.copy(CAMERA_QUAT);
    const m = mesh.current;
    if (!m) return;
    let s = 1;
    let dx = 0;
    if (kind === "toot") {
      s = 1 + Math.sin(t * 5.2) * 0.045;
      dx = Math.sin(t * 2.6) * 0.06;
    } else if (kind === "burst") {
      s = 1 + Math.abs(Math.sin(t * 9)) * 0.08;
      m.rotation.z = roll + Math.sin(t * 13) * 0.04;
    } else if (kind === "poof") {
      // Puffs up and drifts upward as it fades: a cartoon vanish.
      const age = life !== undefined ? state.clock.elapsedTime - (born.current ?? 0) : 0;
      s = 1 + age * 0.35;
      m.position.y = age * 0.9;
      m.rotation.z = roll + Math.sin(t * 7) * 0.05;
    } else if (kind === "dust") {
      const age = life !== undefined ? state.clock.elapsedTime - (born.current ?? 0) : 0;
      s = 0.8 + age * 0.9;
    } else if (kind === "confetti") {
      m.position.y = (life !== undefined ? state.clock.elapsedTime - (born.current ?? 0) : 0) * 0.5;
      m.rotation.z = roll + Math.sin(t * 3) * 0.08;
    } else {
      dx = -((t * 2.4) % 1) * 0.25;
    }
    s *= env;
    m.scale.set((flip ? -1 : 1) * Math.max(1e-3, s), Math.max(1e-3, s), 1);
    m.position.x = dx;
    if (kind !== "burst" && kind !== "confetti" && kind !== "poof") m.rotation.z = roll;
  });

  return (
    <group ref={card} position={position}>
      <mesh ref={mesh} geometry={geometry} material={material} />
    </group>
  );
}

/** Reference-frame placements for the golden cloud banks: [cell, px, py, height(px), mirrored]. */
const CLOUDS: Array<[number, number, number, number, boolean]> = [
  [0, 170, 200, 270, false],
  [1, 470, 100, 190, false],
  [0, 1290, 100, 240, true],
  [2, 1090, 690, 330, false],
];

export function SkyClouds({ aspect, center = [0, 0, 0] }: { aspect: number; center?: readonly [number, number, number] }) {
  const atlas = cloudAtlas();
  const geometry = useMemo(() => {
    const parts = CLOUDS.map(([cell, px, py, hPx, mirror]) => {
      const h = (hPx / 768) * 20;
      const g = cellQuad(atlas.cells[cell]!, h);
      if (mirror) g.scale(-1, 1, 1);
      g.applyQuaternion(CAMERA_QUAT);
      const p = fromRef(px, py, -50, aspect);
      g.translate(p.x + center[0], p.y + center[1], p.z + center[2]);
      return g;
    });
    const merged = mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    return merged!;
    // `center` is a stable tuple per scene; spread so a new array with the same values doesn't rebuild.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atlas, aspect, center[0], center[1], center[2]]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const material = useAtlasMaterial(atlas.texture);
  const ref = useRef<THREE.Mesh>(null);
  useFrame((state) => {
    if (ref.current) ref.current.position.x = Math.sin(state.clock.elapsedTime * 0.12) * 0.25;
  });
  return <mesh ref={ref} geometry={geometry} material={material} renderOrder={-1} />;
}
