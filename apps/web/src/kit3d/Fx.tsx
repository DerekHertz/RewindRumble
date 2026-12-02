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

export type FxKind = "toot" | "burst" | "speed";

interface FxCardProps {
  kind: FxKind;
  position: THREE.Vector3 | [number, number, number];
  height: number;
  /** Screen-plane roll in radians. */
  roll?: number;
  /** Mirror horizontally. */
  flip?: boolean;
  phase?: number;
}

function useAtlasMaterial(texture: THREE.Texture) {
  const mat = useMemo(
    () => new THREE.MeshBasicMaterial({ map: texture, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide }),
    [texture],
  );
  useEffect(() => () => mat.dispose(), [mat]);
  return mat;
}

export function FxCard({ kind, position, height, roll = 0, flip = false, phase = 0 }: FxCardProps) {
  const atlas = fxAtlas();
  const cell: CloudCell = atlas.cells[kind];
  const geometry = useMemo(() => cellQuad(cell, height), [cell, height]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const material = useAtlasMaterial(atlas.texture);
  const card = useRef<THREE.Group>(null);
  const mesh = useRef<THREE.Mesh>(null);

  useFrame((state) => {
    const t = state.clock.elapsedTime + phase;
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
    } else {
      dx = -((t * 2.4) % 1) * 0.25;
    }
    m.scale.set((flip ? -1 : 1) * s, s, 1);
    m.position.x = dx;
    if (kind !== "burst") m.rotation.z = roll;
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

export function SkyClouds({ aspect }: { aspect: number }) {
  const atlas = cloudAtlas();
  const geometry = useMemo(() => {
    const parts = CLOUDS.map(([cell, px, py, hPx, mirror]) => {
      const h = (hPx / 768) * 20;
      const g = cellQuad(atlas.cells[cell]!, h);
      if (mirror) g.scale(-1, 1, 1);
      g.applyQuaternion(CAMERA_QUAT);
      const p = fromRef(px, py, -50, aspect);
      g.translate(p.x, p.y, p.z);
      return g;
    });
    const merged = mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    return merged!;
  }, [atlas, aspect]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const material = useAtlasMaterial(atlas.texture);
  const ref = useRef<THREE.Mesh>(null);
  useFrame((state) => {
    if (ref.current) ref.current.position.x = Math.sin(state.clock.elapsedTime * 0.12) * 0.25;
  });
  return <mesh ref={ref} geometry={geometry} material={material} renderOrder={-1} />;
}
