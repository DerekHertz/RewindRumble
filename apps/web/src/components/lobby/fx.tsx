/** Short-lived cartoon VFX for the lobby: confetti, toot puff clouds and the comic YEET starburst. */
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { Billboard } from "@react-three/drei";
import * as THREE from "three";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { Ink, LINE_THIN, Toon } from "../toy/toyParts";

export type FxKind = "confetti" | "puff" | "mega-puff" | "starburst";

export interface FxItem {
  id: number;
  kind: FxKind;
  position: [number, number, number];
}

export const FX_LIFETIME_MS: Record<FxKind, number> = { confetti: 1800, puff: 1300, "mega-puff": 1700, starburst: 1200 };

const CONFETTI_COLORS = [TOY_RAMPS.coral[500], TOY_RAMPS.sunbeam[500], TOY_RAMPS.mint[500], TOY_RAMPS.sky[500], TOY_RAMPS.lavender[500], TOY_RAMPS.berry[500]];
const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const e = new THREE.Euler();
const s = new THREE.Vector3();

function Confetti({ position }: { position: [number, number, number] }) {
  const N = 48;
  const mesh = useRef<THREE.InstancedMesh>(null);
  const parts = useMemo(
    () =>
      Array.from({ length: N }, () => ({
        p: new THREE.Vector3(...position).add(new THREE.Vector3(0, 1.6, 0)),
        v: new THREE.Vector3((Math.random() - 0.5) * 7, 5 + Math.random() * 5, (Math.random() - 0.5) * 7),
        r: new THREE.Vector3(Math.random() * 6, Math.random() * 6, Math.random() * 6),
      })),
    [position],
  );
  const age = useRef(0);
  useEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const c = new THREE.Color();
    for (let i = 0; i < N; i++) m.setColorAt(i, c.set(CONFETTI_COLORS[i % CONFETTI_COLORS.length]!));
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, []);
  useFrame((_, delta) => {
    const m = mesh.current;
    if (!m) return;
    const dt = Math.min(delta, 0.05);
    age.current += dt;
    const fade = Math.max(0, 1 - age.current / 1.8);
    parts.forEach((pt, i) => {
      pt.v.y -= 14 * dt;
      pt.v.multiplyScalar(1 - 1.2 * dt);
      pt.p.addScaledVector(pt.v, dt);
      e.set(pt.r.x * age.current * 3, pt.r.y * age.current * 3, pt.r.z * age.current * 3);
      m4.compose(pt.p, q.setFromEuler(e), s.set(0.16 * fade, 0.1 * fade, 0.02));
      m.setMatrixAt(i, m4);
    });
    m.instanceMatrix.needsUpdate = true;
  });
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, N]} frustumCulled={false}>
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial color="#FFFFFF" toneMapped={false} side={THREE.DoubleSide} />
    </instancedMesh>
  );
}

/** Green cartoon puff cloud with little yellow stars spinning out of it. */
function Puff({ position, mega }: { position: [number, number, number]; mega: boolean }) {
  const group = useRef<THREE.Group>(null);
  const stars = useRef<THREE.Group>(null);
  const age = useRef(0);
  const life = mega ? 1.7 : 1.3;
  const scale = mega ? 1.7 : 1;
  const blobs = useMemo(
    () => Array.from({ length: mega ? 9 : 6 }, (_, i) => ({ a: (i / (mega ? 9 : 6)) * Math.PI * 2, r: 0.35 + Math.random() * 0.35, y: Math.random() * 0.5, s: 0.32 + Math.random() * 0.25 })),
    [mega],
  );
  useFrame((_, delta) => {
    age.current += Math.min(delta, 0.05);
    const k = age.current / life;
    const grow = Math.min(1, k * 4);
    const fade = Math.max(0, 1 - Math.max(0, k - 0.55) / 0.45);
    if (group.current) group.current.scale.setScalar(scale * (0.4 + 0.8 * grow) * fade + 1e-4);
    if (stars.current) {
      stars.current.rotation.y = age.current * 5;
      stars.current.scale.setScalar(scale * (0.5 + k * 1.6) + 1e-4);
      stars.current.visible = fade > 0.05;
    }
  });
  return (
    <group position={[position[0], position[1] + 0.6, position[2]]}>
      <group ref={group}>
        {blobs.map((b, i) => (
          <mesh key={i} position={[Math.cos(b.a) * b.r, b.y, Math.sin(b.a) * b.r]}>
            <sphereGeometry args={[b.s, 14, 10]} />
            <Toon color={i % 3 === 0 ? TOY_RAMPS.mint[300] : "#8BD96B"} />
            <Ink w={LINE_THIN} />
          </mesh>
        ))}
      </group>
      <group ref={stars}>
        {[0, 1, 2, 3].map((i) => (
          <mesh key={i} position={[Math.cos((i / 4) * Math.PI * 2) * 0.9, 0.5 + (i % 2) * 0.3, Math.sin((i / 4) * Math.PI * 2) * 0.9]}>
            <octahedronGeometry args={[0.14, 0]} />
            <meshBasicMaterial color={TOY_RAMPS.sunbeam[500]} toneMapped={false} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

function burstShape(points = 12): THREE.ShapeGeometry {
  const sh = new THREE.Shape();
  for (let i = 0; i < points * 2; i++) {
    const a = (i / (points * 2)) * Math.PI * 2;
    const r = i % 2 === 0 ? 1 : 0.58 + (i % 4 === 1 ? 0.08 : 0);
    if (i === 0) sh.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else sh.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  sh.closePath();
  return new THREE.ShapeGeometry(sh);
}

/** Comic-book starburst facing the camera, popping out and fading. */
function Starburst({ position }: { position: [number, number, number] }) {
  const ref = useRef<THREE.Group>(null);
  const outer = useMemo(() => burstShape(12), []);
  const inner = useMemo(() => burstShape(12), []);
  useEffect(
    () => () => {
      outer.dispose();
      inner.dispose();
    },
    [outer, inner],
  );
  const age = useRef(0);
  useFrame((_, delta) => {
    age.current += Math.min(delta, 0.05);
    const k = age.current / 1.2;
    const pop = k < 0.25 ? (k / 0.25) * 1.2 : 1.2 - (k - 0.25) * 0.3;
    const fade = k > 0.8 ? Math.max(0, 1 - (k - 0.8) / 0.2) : 1;
    if (ref.current) {
      ref.current.scale.setScalar(Math.max(1e-4, pop * fade * 2.6));
      ref.current.rotation.z = k * 0.6;
    }
  });
  return (
    <Billboard position={[position[0], position[1] + 2, position[2]]}>
      <group ref={ref}>
        <mesh geometry={outer} position={[0, 0, -0.02]} scale={1.08}>
          <meshBasicMaterial color={TOY_RAMPS.coral[500]} toneMapped={false} side={THREE.DoubleSide} />
        </mesh>
        <mesh geometry={inner}>
          <meshBasicMaterial color={TOY_RAMPS.sunbeam[500]} toneMapped={false} side={THREE.DoubleSide} />
        </mesh>
        <mesh position={[0, 0, 0.02]}>
          <circleGeometry args={[0.32, 24]} />
          <meshBasicMaterial color="#FFFFFF" toneMapped={false} />
        </mesh>
      </group>
    </Billboard>
  );
}

export function Fx({ item, onDone }: { item: FxItem; onDone: (id: number) => void }) {
  useEffect(() => {
    const t = setTimeout(() => onDone(item.id), FX_LIFETIME_MS[item.kind]);
    return () => clearTimeout(t);
  }, [item.id, item.kind, onDone]);
  switch (item.kind) {
    case "confetti":
      return <Confetti position={item.position} />;
    case "puff":
      return <Puff position={item.position} mega={false} />;
    case "mega-puff":
      return <Puff position={item.position} mega />;
    case "starburst":
      return <Starburst position={item.position} />;
  }
}
