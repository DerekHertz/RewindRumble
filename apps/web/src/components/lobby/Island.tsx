/**
 * The floating isometric living-room island (D-12 cel-shaded look): wooden plank deck on a grass rim
 * over a plum/earth rock underside, a coral 3-seat couch with lavender cushions, coffee table on a
 * lavender rug, two corner posts carrying glowing "2026" bunting and warm fairy lights, plus puffy
 * cream clouds drifting through the twilight sky. Fixed Rapier colliders make the deck, couch and
 * table solid so bobbleheads can stand on them.
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { RoundedBox } from "@react-three/drei";
import { CuboidCollider, RigidBody } from "@react-three/rapier";
import * as THREE from "three";
import { NEUTRALS, TOY_RAMPS } from "@rewind-rumble/design-system";
import { CREAM, Ink, LINE_THIN, Shine, Toon } from "../toy/toyParts";

export const DECK = { w: 14, d: 10 } as const;

const WOOD = "#C98B55";
const WOOD_DARK = "#9C6235";
const GRASS = "#5CC870";
const EARTH = TOY_RAMPS.peach[800];
const PLUM = TOY_RAMPS.lavender[800];
const COUCH = TOY_RAMPS.coral[500];
const CUSHION = TOY_RAMPS.lavender[300];
const RUG = TOY_RAMPS.lavender[200];
const BULB = "#FFE08A";

const POST_X = DECK.w / 2 - 0.6;
const POST_Z = -DECK.d / 2 + 0.6;
const POST_H = 3.8;

function Deck() {
  const planks = useMemo(() => {
    const out: number[] = [];
    for (let x = -DECK.w / 2 + 1.1; x < DECK.w / 2 - 0.5; x += 1.1) out.push(x);
    return out;
  }, []);
  return (
    <group>
      <RigidBody type="fixed" colliders={false}>
        <CuboidCollider args={[DECK.w / 2, 0.25, DECK.d / 2]} position={[0, -0.25, 0]} friction={0.9} />
      </RigidBody>
      <RoundedBox args={[DECK.w, 0.5, DECK.d]} radius={0.12} position={[0, -0.25, 0]}>
        <Toon color={WOOD} />
        <Ink />
      </RoundedBox>
      {planks.map((x) => (
        <mesh key={x} position={[x, 0.004, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[0.05, DECK.d - 0.3]} />
          <meshBasicMaterial color={WOOD_DARK} toneMapped={false} />
        </mesh>
      ))}
      {/* Grass rim */}
      <RoundedBox args={[DECK.w + 0.9, 0.5, DECK.d + 0.9]} radius={0.2} position={[0, -0.62, 0]}>
        <Toon color={GRASS} />
        <Ink />
      </RoundedBox>
      {/* Earth + plum rock underside (low-poly cones) */}
      <mesh position={[0, -2.1, 0]} scale={[1, 1, DECK.d / DECK.w]}>
        <cylinderGeometry args={[DECK.w / 2 + 0.3, DECK.w / 2 - 2.2, 2.4, 7]} />
        <Toon color={EARTH} />
        <Ink />
      </mesh>
      <mesh position={[0.6, -4.5, 0.2]} scale={[1, 1, DECK.d / DECK.w]}>
        <cylinderGeometry args={[DECK.w / 2 - 2.2, 0.6, 2.6, 7]} />
        <Toon color={PLUM} />
        <Ink />
      </mesh>
    </group>
  );
}

function Couch() {
  const z = -DECK.d / 2 + 1.5;
  return (
    <group position={[-1.2, 0, z]}>
      <RigidBody type="fixed" colliders={false}>
        <CuboidCollider args={[2.3, 0.45, 0.75]} position={[0, 0.45, 0]} />
        <CuboidCollider args={[2.3, 0.9, 0.22]} position={[0, 0.9, -0.62]} />
      </RigidBody>
      <RoundedBox args={[4.6, 0.75, 1.5]} radius={0.22} position={[0, 0.45, 0]}>
        <Toon color={COUCH} />
        <Ink />
      </RoundedBox>
      <RoundedBox args={[4.6, 1.4, 0.45]} radius={0.2} position={[0, 1.05, -0.62]}>
        <Toon color={COUCH} />
        <Ink />
      </RoundedBox>
      {[-1, 1].map((s) => (
        <RoundedBox key={s} args={[0.5, 1.15, 1.55]} radius={0.2} position={[s * 2.3, 0.75, 0]}>
          <Toon color={TOY_RAMPS.coral[600]} />
          <Ink />
        </RoundedBox>
      ))}
      {[-1.35, 0, 1.35].map((x) => (
        <RoundedBox key={x} args={[1.3, 0.28, 1.15]} radius={0.12} position={[x, 0.96, 0.1]}>
          <Toon color={CUSHION} />
          <Ink w={LINE_THIN} />
        </RoundedBox>
      ))}
      <Shine at={[-2.05, 1.62, -0.38]} normal={[-0.3, 0.7, 0.65]} size={[0.06, 0.22]} roll={1.2} />
    </group>
  );
}

function CoffeeTable() {
  return (
    <group position={[-1.2, 0, 0.2]}>
      {/* Rug */}
      <mesh position={[0, 0.012, 0]} scale={[1, 1, 0.62]}>
        <cylinderGeometry args={[3, 3, 0.02, 40]} />
        <meshBasicMaterial color={RUG} toneMapped={false} />
      </mesh>
      <mesh position={[0, 0.016, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={[1, 0.62, 1]}>
        <torusGeometry args={[2.65, 0.05, 6, 48]} />
        <meshBasicMaterial color={TOY_RAMPS.lavender[500]} toneMapped={false} />
      </mesh>
      <RigidBody type="fixed" colliders={false}>
        <CuboidCollider args={[1.15, 0.4, 0.6]} position={[0, 0.4, 0]} />
      </RigidBody>
      <RoundedBox args={[2.4, 0.2, 1.25]} radius={0.08} position={[0, 0.78, 0]}>
        <Toon color={WOOD} />
        <Ink />
      </RoundedBox>
      {[
        [-1, -0.45],
        [1, -0.45],
        [-1, 0.45],
        [1, 0.45],
      ].map(([x, z]) => (
        <mesh key={`${x}${z}`} position={[x!, 0.35, z!]}>
          <cylinderGeometry args={[0.08, 0.08, 0.7, 10]} />
          <Toon color={WOOD_DARK} />
          <Ink w={LINE_THIN} />
        </mesh>
      ))}
      {/* A mug and a bowl of popcorn */}
      <mesh position={[-0.6, 1.0, 0.1]}>
        <cylinderGeometry args={[0.16, 0.14, 0.3, 16]} />
        <Toon color={TOY_RAMPS.sky[500]} />
        <Ink w={LINE_THIN} />
      </mesh>
      <mesh position={[0.5, 0.98, -0.05]}>
        <sphereGeometry args={[0.32, 16, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2]} />
        <Toon color={TOY_RAMPS.coral[300]} side={THREE.DoubleSide} />
        <Ink w={LINE_THIN} />
      </mesh>
      {[0, 1, 2, 3, 4].map((i) => (
        <mesh key={i} position={[0.5 + Math.cos(i * 1.3) * 0.16, 1.02, -0.05 + Math.sin(i * 1.3) * 0.14]}>
          <sphereGeometry args={[0.08, 8, 8]} />
          <Toon color={CREAM} />
        </mesh>
      ))}
    </group>
  );
}

/** Sagging rope between the two posts: point at u ∈ [0, 1]. */
function ropePoint(u: number, sag: number, y: number): THREE.Vector3 {
  return new THREE.Vector3(-POST_X + u * POST_X * 2, y - Math.sin(u * Math.PI) * sag, POST_Z);
}

function digitTexture(text: string, bg: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = bg;
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = "#FFFFFF";
  g.strokeStyle = NEUTRALS.ink;
  g.lineWidth = 10;
  g.font = `800 84px "Fredoka Variable", system-ui, sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.strokeText(text, 64, 52);
  g.fillText(text, 64, 52);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const FLAG_COLORS = [TOY_RAMPS.coral[500], TOY_RAMPS.sunbeam[500], TOY_RAMPS.mint[500], TOY_RAMPS.sky[500], TOY_RAMPS.lavender[500], TOY_RAMPS.berry[500]];

function Bunting({ year }: { year: number }) {
  const digits = String(year).split("");
  const flags = useMemo(() => {
    const n = 11;
    const mid = Math.floor((n - digits.length) / 2);
    return Array.from({ length: n }, (_, i) => {
      const u = (i + 0.5) / n;
      const d = i - mid;
      return { u, color: FLAG_COLORS[i % FLAG_COLORS.length]!, digit: d >= 0 && d < digits.length ? digits[d]! : null };
    });
  }, [year]);
  const textures = useMemo(() => flags.map((f) => (f.digit ? digitTexture(f.digit, f.color) : null)), [flags]);
  useEffect(() => () => textures.forEach((t) => t?.dispose()), [textures]);
  const rope = useMemo(() => {
    const pts = Array.from({ length: 24 }, (_, i) => ropePoint(i / 23, 0.7, POST_H - 0.15));
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.03, 6, false);
  }, []);
  const lights = useMemo(() => {
    const pts = Array.from({ length: 24 }, (_, i) => ropePoint(i / 23, 1.05, POST_H - 0.55));
    return { tube: new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.02, 6, false), bulbs: Array.from({ length: 19 }, (_, i) => ropePoint((i + 0.5) / 19, 1.05, POST_H - 0.55)) };
  }, []);
  const bulbRefs = useRef<(THREE.Mesh | null)[]>([]);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    bulbRefs.current.forEach((m, i) => {
      if (m) m.scale.setScalar(0.85 + 0.3 * (0.5 + 0.5 * Math.sin(t * 3 + i * 1.7)));
    });
  });
  return (
    <group>
      <mesh geometry={rope}>
        <meshBasicMaterial color={NEUTRALS.ink} toneMapped={false} />
      </mesh>
      {flags.map((f, i) => {
        const p = ropePoint(f.u, 0.7, POST_H - 0.15);
        const tex = textures[i];
        return (
          <group key={i} position={p}>
            <mesh position={[0, -0.36, 0.01]}>
              <planeGeometry args={[0.62, 0.62]} />
              <meshBasicMaterial
                map={tex ?? undefined}
                color={tex ? "#FFFFFF" : f.color}
                toneMapped={false}
                side={THREE.DoubleSide}
                alphaMap={pennantAlpha()}
                alphaTest={0.5}
              />
            </mesh>
          </group>
        );
      })}
      <mesh geometry={lights.tube}>
        <meshBasicMaterial color={NEUTRALS.ink} toneMapped={false} />
      </mesh>
      {lights.bulbs.map((p, i) => (
        <mesh key={i} position={[p.x, p.y - 0.08, p.z + 0.02]} ref={(m) => void (bulbRefs.current[i] = m)}>
          <sphereGeometry args={[0.075, 10, 8]} />
          <meshBasicMaterial color={i % 3 === 0 ? TOY_RAMPS.coral[200] : BULB} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

let pennant: THREE.DataTexture | null = null;
/** Downward-pointing pennant mask (white = visible) shared by every flag. */
function pennantAlpha(): THREE.DataTexture {
  if (pennant) return pennant;
  const n = 64;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const v = y / (n - 1); // 0 = bottom (tip), 1 = top
      const half = v * 0.5;
      const inside = Math.abs(x / (n - 1) - 0.5) <= half;
      const i = (y * n + x) * 4;
      const a = inside ? 255 : 0;
      data[i] = data[i + 1] = data[i + 2] = a;
      data[i + 3] = 255;
    }
  }
  pennant = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  pennant.needsUpdate = true;
  return pennant;
}

function Posts() {
  return (
    <>
      {[-1, 1].map((s) => (
        <group key={s} position={[s * POST_X, 0, POST_Z]}>
          <RigidBody type="fixed" colliders={false}>
            <CuboidCollider args={[0.18, POST_H / 2, 0.18]} position={[0, POST_H / 2, 0]} />
          </RigidBody>
          <mesh position={[0, POST_H / 2, 0]}>
            <cylinderGeometry args={[0.16, 0.2, POST_H, 10]} />
            <Toon color={WOOD} />
            <Ink />
          </mesh>
          <mesh position={[0, POST_H + 0.12, 0]}>
            <sphereGeometry args={[0.24, 14, 12]} />
            <Toon color={TOY_RAMPS.sunbeam[500]} />
            <Ink />
          </mesh>
        </group>
      ))}
    </>
  );
}

const CLOUDS: { pos: [number, number, number]; s: number; speed: number }[] = [
  { pos: [-13, 4.5, -9], s: 1.3, speed: 0.25 },
  { pos: [4, 8.5, -14], s: 1.6, speed: 0.18 },
  { pos: [-9, -3, 7], s: 1.1, speed: 0.3 },
  { pos: [18, -2.5, 6], s: 1.2, speed: 0.22 },
  { pos: [-18, 1, 2], s: 0.9, speed: 0.35 },
  { pos: [12, 9.5, -6], s: 0.8, speed: 0.28 },
];

function Cloud({ pos, s, speed }: { pos: [number, number, number]; s: number; speed: number }) {
  const ref = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    if (!ref.current) return;
    const t = clock.elapsedTime * speed;
    ref.current.position.set(pos[0] + Math.sin(t) * 1.4, pos[1] + Math.sin(t * 1.7) * 0.25, pos[2]);
  });
  return (
    <group ref={ref} position={pos} scale={s}>
      {[
        [0, 0, 0, 1],
        [-1.1, -0.25, 0.1, 0.75],
        [1.15, -0.2, 0, 0.8],
        [0.5, 0.45, -0.2, 0.7],
        [-0.5, 0.35, 0.2, 0.6],
      ].map(([x, y, z, r], i) => (
        <mesh key={i} position={[x!, y!, z!]}>
          <sphereGeometry args={[r!, 20, 14]} />
          <Toon color={CREAM} />
          <Ink />
        </mesh>
      ))}
    </group>
  );
}

export function Island({ year }: { year: number }) {
  return (
    <group>
      <Deck />
      <Couch />
      <CoffeeTable />
      <Posts />
      <Bunting year={year} />
      {CLOUDS.map((c, i) => (
        <Cloud key={i} {...c} />
      ))}
    </group>
  );
}
