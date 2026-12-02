/**
 * The cel-shaded, ink-outlined 3D bobblehead toy. Loaded lazily (three.js is big) by `ToyPreview`.
 * Everything is procedural geometry — no network assets, so it works fully offline.
 *
 * Look (D-12): stepped toon shading from a nearest-filtered gradient ramp, bold plum-ink inverted-hull
 * outlines, white comic highlight pills, and an unlit face plate so family selfies stay bright.
 */
import { useEffect, useMemo, useRef, type RefObject } from "react";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls, Outlines, RoundedBox } from "@react-three/drei";
import * as THREE from "three";
import type { ToyColorId, ToyHatId } from "@rewind-rumble/protocol";
import { NEUTRALS, TOY_COLORS, TOY_RAMPS } from "@rewind-rumble/design-system";
import { frameToy, measureReach, TOY_FOV, type PoseLimits } from "./toyFraming";

export interface ToyRenderProps {
  color: ToyColorId;
  hat: ToyHatId;
  /** 512×512 canvas holding the face plate (selfie or smiley). */
  faceCanvas: HTMLCanvasElement;
  /** Bump whenever faceCanvas pixels change. */
  faceVersion: number;
  /** Bump to make the head bobble (e.g. when the hat or colour changes). */
  bounceKey: number;
  onTap?: () => void;
  height?: number;
}

const HEAD_R = 0.82;
const NECK_Y = 1.42;
/** Head shell centre, relative to the bobble pivot at the top of the spring. */
const HEAD_LIFT = HEAD_R - 0.05;
/** Squash may flatten the head by 25%, but stretch is capped so tall hats stay framed. */
const MAX_SQUASH = 0.25;
const MAX_STRETCH = 0.15;
/** Head tilt is clamped to this (radians) so the framing bound below always holds. */
const MAX_TILT = 0.6;
const POSE: PoseLimits = { maxTilt: MAX_TILT, maxStretch: MAX_STRETCH, maxBulge: MAX_SQUASH * 0.5 };

const INK = NEUTRALS.ink;
/** Ink line widths in CSS pixels (drei's non-screenspace Outlines offset is measured in buffer pixels). */
const LINE = 3.5;
const LINE_THIN = 2;
const GOLD = TOY_RAMPS.sunbeam[500];
const CREAM = NEUTRALS.paper[100];

let toonRamp: THREE.DataTexture | null = null;
/** Three crisp bands (shade · mid · lit). Nearest filtering keeps the steps hard-edged. */
function toonGradient(): THREE.DataTexture {
  if (!toonRamp) {
    const steps = new Uint8Array([95, 175, 255]);
    toonRamp = new THREE.DataTexture(steps, steps.length, 1, THREE.RedFormat);
    toonRamp.minFilter = THREE.NearestFilter;
    toonRamp.magFilter = THREE.NearestFilter;
    toonRamp.generateMipmaps = false;
    toonRamp.needsUpdate = true;
  }
  return toonRamp;
}

function Toon({ color, side }: { color: string; side?: THREE.Side }) {
  return <meshToonMaterial color={color} gradientMap={toonGradient()} side={side} />;
}

function Ink({ w = LINE }: { w?: number }) {
  const dpr = useThree((s) => s.viewport.dpr);
  return <Outlines thickness={w * dpr} color={INK} toneMapped={false} />;
}

const Z_AXIS = new THREE.Vector3(0, 0, 1);

/**
 * White comic highlight pill stuck to a surface: `at` is the surface point, `normal` its outward
 * direction, `roll` tilts the pill around that normal.
 */
function Shine({
  at,
  normal,
  size = [0.07, 0.16],
  roll = 0.5,
}: {
  at: [number, number, number];
  normal: [number, number, number];
  size?: [number, number];
  roll?: number;
}) {
  const quaternion = useMemo(() => {
    const n = new THREE.Vector3(...normal).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(Z_AXIS, n);
    return q.multiply(new THREE.Quaternion().setFromAxisAngle(Z_AXIS, roll));
  }, [normal, roll]);
  return (
    <mesh position={at} quaternion={quaternion} scale={[size[0], size[1], 0.012]}>
      <sphereGeometry args={[1, 16, 12]} />
      <meshBasicMaterial color="#FFFFFF" toneMapped={false} />
    </mesh>
  );
}

/** Shine on a sphere of radius `r` centred at the origin, pointing along `dir`. */
function SphereShine({ r, dir, size, roll }: { r: number; dir: [number, number, number]; size?: [number, number]; roll?: number }) {
  const n = new THREE.Vector3(...dir).normalize();
  return <Shine at={[n.x * (r + 0.004), n.y * (r + 0.004), n.z * (r + 0.004)]} normal={dir} size={size} roll={roll} />;
}

function NeckSpring() {
  const geom = useMemo(() => {
    const pts: THREE.Vector3[] = [];
    const turns = 3.5;
    const steps = 120;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const a = t * turns * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * 0.16, t * 0.32, Math.sin(a) * 0.16));
    }
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 240, 0.04, 10, false);
  }, []);
  useEffect(() => () => geom.dispose(), [geom]);
  return (
    <mesh geometry={geom} position={[0, NECK_Y - 0.2, 0]}>
      <Toon color="#C9CEDD" />
      <Ink w={LINE_THIN} />
    </mesh>
  );
}

/** Solid ring band (rectangular lathe profile) so the crown reads as a chunky toy with a real rim. */
function CrownBand() {
  const geom = useMemo(() => {
    const profile = [
      new THREE.Vector2(0.42, 0),
      new THREE.Vector2(0.5, 0),
      new THREE.Vector2(0.5, 0.3),
      new THREE.Vector2(0.42, 0.3),
      new THREE.Vector2(0.42, 0),
    ];
    return new THREE.LatheGeometry(profile, 48);
  }, []);
  useEffect(() => () => geom.dispose(), [geom]);
  return (
    <mesh geometry={geom}>
      <Toon color={GOLD} side={THREE.DoubleSide} />
      <Ink />
    </mesh>
  );
}

function Hat({ hat, color }: { hat: ToyHatId; color: ToyColorId }) {
  const accent = TOY_COLORS[color].shadow;
  switch (hat) {
    case "none":
      return null;
    case "crown":
      return (
        <group position={[0, HEAD_R - 0.1, 0]} rotation={[0.08, 0, 0.14]}>
          <CrownBand />
          {[0, 1, 2, 3, 4].map((i) => {
            const a = (i / 5) * Math.PI * 2;
            return (
              <group key={i} position={[Math.sin(a) * 0.46, 0.4, Math.cos(a) * 0.46]}>
                <mesh>
                  <coneGeometry args={[0.11, 0.24, 16]} />
                  <Toon color={GOLD} />
                  <Ink w={LINE_THIN} />
                </mesh>
                <mesh position={[0, 0.15, 0]}>
                  <sphereGeometry args={[0.055, 12, 12]} />
                  <Toon color={GOLD} />
                  <Ink w={LINE_THIN} />
                </mesh>
              </group>
            );
          })}
          {[-0.5, 0, 0.5].map((a) => (
            <mesh key={a} position={[Math.sin(a) * 0.5, 0.15, Math.cos(a) * 0.5]}>
              <sphereGeometry args={[0.065, 16, 16]} />
              <Toon color={a === 0 ? TOY_RAMPS.coral[500] : TOY_RAMPS.sky[500]} />
              <Ink w={LINE_THIN} />
            </mesh>
          ))}
          <Shine at={[-0.2, 0.2, 0.47]} normal={[-0.4, 0, 1]} size={[0.035, 0.08]} roll={0.2} />
        </group>
      );
    case "beanie": {
      const cap = 0.72;
      return (
        <group rotation={[-0.12, 0, 0]}>
          <mesh>
            <sphereGeometry args={[HEAD_R * 1.04, 40, 20, 0, Math.PI * 2, 0, cap]} />
            <Toon color={TOY_RAMPS.coral[500]} />
            <Ink />
          </mesh>
          <mesh position={[0, HEAD_R * Math.cos(cap), 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[HEAD_R * Math.sin(cap) * 1.04, 0.1, 16, 40]} />
            <Toon color={CREAM} />
            <Ink />
          </mesh>
          <mesh position={[0, HEAD_R + 0.16, 0]}>
            <sphereGeometry args={[0.17, 20, 20]} />
            <Toon color={CREAM} />
            <Ink />
          </mesh>
          <SphereShine r={HEAD_R * 1.04} dir={[-0.45, 0.85, 0.45]} size={[0.06, 0.13]} roll={0.9} />
        </group>
      );
    }
    case "chef":
      return (
        <group position={[0, HEAD_R - 0.12, 0]} rotation={[-0.08, 0, -0.08]}>
          <mesh position={[0, 0.2, 0]}>
            <cylinderGeometry args={[0.4, 0.42, 0.42, 32]} />
            <Toon color="#FFFFFF" />
            <Ink />
          </mesh>
          {[0, 1, 2, 3, 4].map((i) => {
            const a = (i / 5) * Math.PI * 2;
            return (
              <mesh key={i} position={[Math.sin(a) * 0.26, 0.52, Math.cos(a) * 0.26]}>
                <sphereGeometry args={[0.24, 20, 20]} />
                <Toon color="#FFFFFF" />
                <Ink />
              </mesh>
            );
          })}
          <mesh position={[0, 0.62, 0]}>
            <sphereGeometry args={[0.28, 20, 20]} />
            <Toon color="#FFFFFF" />
            <Ink />
          </mesh>
        </group>
      );
    case "cone":
      return (
        <group position={[0, HEAD_R - 0.06, 0]} rotation={[0.05, 0, -0.16]}>
          <RoundedBox args={[0.82, 0.09, 0.82]} radius={0.04} position={[0, 0.02, 0]}>
            <Toon color={TOY_RAMPS.tangerine[500]} />
            <Ink />
          </RoundedBox>
          <mesh position={[0, 0.5, 0]}>
            <coneGeometry args={[0.36, 0.92, 32]} />
            <Toon color={TOY_RAMPS.tangerine[500]} />
            <Ink />
          </mesh>
          <mesh position={[0, 0.36, 0]}>
            <cylinderGeometry args={[0.215, 0.27, 0.14, 32]} />
            <Toon color="#FFFFFF" />
            <Ink w={LINE_THIN} />
          </mesh>
          <mesh position={[0, 0.66, 0]}>
            <cylinderGeometry args={[0.105, 0.15, 0.12, 32]} />
            <Toon color="#FFFFFF" />
            <Ink w={LINE_THIN} />
          </mesh>
          <Shine at={[-0.15, 0.48, 0.17]} normal={[-0.6, 0.35, 0.75]} size={[0.03, 0.12]} roll={-0.35} />
        </group>
      );
    case "sunglasses":
      return (
        <group position={[0, 0.12, 0]}>
          {[-0.25, 0.25].map((x) => (
            <RoundedBox key={x} args={[0.4, 0.26, 0.07]} radius={0.06} position={[x, 0, HEAD_R + 0.04]}>
              <Toon color={INK} />
              <Ink w={LINE_THIN} />
            </RoundedBox>
          ))}
          {[-0.25, 0.25].map((x) => (
            <Shine key={`s${x}`} at={[x - 0.09, 0.05, HEAD_R + 0.078]} normal={[0, 0, 1]} size={[0.035, 0.07]} roll={0.6} />
          ))}
          <mesh position={[0, 0.04, HEAD_R + 0.05]}>
            <boxGeometry args={[0.16, 0.05, 0.05]} />
            <Toon color={INK} />
          </mesh>
          {[-0.47, 0.47].map((x) => (
            <mesh key={x} position={[x, 0.04, HEAD_R * 0.45]} rotation={[0, x > 0 ? 0.35 : -0.35, 0]}>
              <boxGeometry args={[0.05, 0.05, 0.8]} />
              <Toon color={INK} />
            </mesh>
          ))}
        </group>
      );
    case "party":
      return (
        <group position={[0.16, HEAD_R - 0.1, 0]} rotation={[0, 0, -0.32]}>
          <mesh position={[0, 0.42, 0]}>
            <coneGeometry args={[0.3, 0.8, 32]} />
            <Toon color={TOY_RAMPS.lavender[500]} />
            <Ink />
          </mesh>
          {[0.2, 0.42, 0.6].map((y, i) => (
            <mesh key={y} position={[Math.sin(i * 2.1) * (0.27 - y * 0.32), y, Math.cos(i * 2.1) * (0.27 - y * 0.32)]}>
              <sphereGeometry args={[0.05, 12, 12]} />
              <Toon color={i % 2 ? TOY_RAMPS.sunbeam[500] : TOY_RAMPS.mint[500]} />
              <Ink w={LINE_THIN} />
            </mesh>
          ))}
          <mesh position={[0, 0.86, 0]}>
            <sphereGeometry args={[0.11, 16, 16]} />
            <Toon color={TOY_RAMPS.sunbeam[500]} />
            <Ink w={LINE_THIN} />
          </mesh>
          <Shine at={[-0.1, 0.4, 0.15]} normal={[-0.55, 0.3, 0.8]} size={[0.03, 0.1]} roll={-0.3} />
        </group>
      );
    case "cat-ears":
      return (
        <group>
          {[-1, 1].map((side) => (
            <group key={side} position={[side * 0.46, HEAD_R * 0.78, 0]} rotation={[0, 0, -side * 0.5]}>
              <mesh>
                <coneGeometry args={[0.22, 0.42, 24]} />
                <Toon color={accent} />
                <Ink />
              </mesh>
              <mesh position={[0, -0.03, 0.09]} scale={[0.6, 0.75, 0.5]}>
                <coneGeometry args={[0.22, 0.42, 24]} />
                <Toon color={TOY_RAMPS.berry[200]} />
              </mesh>
            </group>
          ))}
        </group>
      );
  }
}

/**
 * Front sphere cap carrying the face texture (alpha outside the round plate). Unlit on purpose:
 * the die-cut white rim and the selfie keep their true colours whatever the toon lighting does.
 */
function FacePlate({ faceCanvas, faceVersion }: { faceCanvas: HTMLCanvasElement; faceVersion: number }) {
  const texture = useMemo(() => {
    const t = new THREE.CanvasTexture(faceCanvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }, [faceCanvas]);
  useEffect(() => {
    texture.needsUpdate = true;
  }, [texture, faceVersion]);
  useEffect(() => () => texture.dispose(), [texture]);
  const a = 0.66;
  return (
    <mesh>
      <sphereGeometry args={[HEAD_R + 0.006, 48, 48, Math.PI / 2 - a, a * 2, Math.PI / 2 - a, a * 2]} />
      <meshBasicMaterial map={texture} transparent alphaTest={0.05} toneMapped={false} side={THREE.FrontSide} />
    </mesh>
  );
}

interface Spring {
  ax: number;
  az: number;
  vx: number;
  vz: number;
  sq: number;
  vs: number;
}

function Bobblehead({
  color,
  hat,
  faceCanvas,
  faceVersion,
  bounceKey,
  onTap,
  reachRef,
}: ToyRenderProps & { reachRef: RefObject<number> }) {
  const head = useRef<THREE.Group>(null);
  const headInner = useRef<THREE.Group>(null);
  const measuredHat = useRef<ToyHatId | null>(null);
  const spring = useRef<Spring>({ ax: 0, az: 0, vx: 0, vz: 0, sq: 0, vs: 0 });
  const hex = TOY_COLORS[color].hex;
  const shadow = TOY_COLORS[color].shadow;

  const kick = (strength = 1) => {
    const s = spring.current;
    s.vx += (Math.random() - 0.35) * 5 * strength;
    s.vz += (Math.random() < 0.5 ? -1 : 1) * (3 + Math.random() * 3) * strength;
    s.vs += 2.6 * strength;
  };

  useEffect(() => {
    if (bounceKey > 0) kick(1);
  }, [bounceKey]);

  useFrame((state, delta) => {
    // Re-measure the head + hat silhouette whenever the hat changes, so the camera can frame it.
    if (measuredHat.current !== hat && headInner.current) {
      const reach = measureReach(headInner.current, HEAD_LIFT, POSE);
      if (Number.isFinite(reach)) {
        reachRef.current = reach;
        measuredHat.current = hat;
      }
    }
    const s = spring.current;
    const dt = Math.min(delta, 1 / 30);
    // Damped spring — big amplitude, slow decay = classic dashboard bobblehead.
    s.vx += (-55 * s.ax - 3.2 * s.vx) * dt;
    s.vz += (-55 * s.az - 3.2 * s.vz) * dt;
    s.vs += (-140 * s.sq - 7 * s.vs) * dt;
    s.ax += s.vx * dt;
    s.az += s.vz * dt;
    s.sq += s.vs * dt;
    const t = state.clock.elapsedTime;
    if (head.current) {
      let rx = s.ax * 0.5 + Math.sin(t * 1.7) * 0.025;
      let rz = s.az * 0.5 + Math.sin(t * 1.15) * 0.04;
      const tilt = Math.hypot(rx, rz);
      if (tilt > MAX_TILT) {
        rx *= MAX_TILT / tilt;
        rz *= MAX_TILT / tilt;
      }
      head.current.rotation.x = rx;
      head.current.rotation.z = rz;
      const sq = Math.max(-MAX_STRETCH, Math.min(MAX_SQUASH, s.sq * 0.12));
      head.current.scale.set(1 + sq * 0.5, 1 - sq, 1 + sq * 0.5);
    }
  });

  const handleTap = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    kick(1.2);
    onTap?.();
  };

  return (
    <group onPointerDown={handleTap}>
      {/* Flat ink drop shadow, sticker style */}
      <mesh position={[0, 0.004, 0.05]} rotation={[-Math.PI / 2, 0, 0]} scale={[1.25, 0.9, 1]}>
        <circleGeometry args={[0.72, 40]} />
        <meshBasicMaterial color={INK} transparent opacity={0.22} depthWrite={false} toneMapped={false} />
      </mesh>
      {/* Feet */}
      {[-0.3, 0.3].map((x) => (
        <mesh key={x} position={[x, 0.13, 0.1]} scale={[1, 0.6, 1.25]}>
          <sphereGeometry args={[0.25, 24, 16]} />
          <Toon color={shadow} />
          <Ink />
        </mesh>
      ))}
      {/* Chunky body */}
      <RoundedBox args={[1.25, 1.05, 0.95]} radius={0.34} smoothness={5} position={[0, 0.74, 0]}>
        <Toon color={hex} />
        <Ink />
      </RoundedBox>
      <Shine at={[-0.452, 1.092, 0.385]} normal={[-0.485, 0.485, 0.728]} size={[0.05, 0.14]} roll={0.8} />
      <Shine at={[-0.543, 0.8, 0.362]} normal={[-0.75, 0, 0.66]} size={[0.035, 0.035]} roll={0} />
      {/* Belly badge */}
      <mesh position={[0, 0.7, 0.477]}>
        <circleGeometry args={[0.2, 32]} />
        <meshBasicMaterial color={CREAM} toneMapped={false} />
      </mesh>
      <mesh position={[0, 0.7, 0.476]}>
        <circleGeometry args={[0.225, 32]} />
        <meshBasicMaterial color={INK} toneMapped={false} />
      </mesh>
      <mesh position={[0, 0.7, 0.48]}>
        <circleGeometry args={[0.1, 5]} />
        <meshBasicMaterial color={shadow} toneMapped={false} />
      </mesh>
      {/* Arms */}
      {[-1, 1].map((side) => (
        <mesh key={side} position={[side * 0.68, 0.78, 0.05]} rotation={[0, 0, side * 0.35]} scale={[0.8, 1.2, 0.8]}>
          <sphereGeometry args={[0.2, 20, 16]} />
          <Toon color={hex} />
          <Ink />
        </mesh>
      ))}
      <NeckSpring />
      {/* Bobble head pivots at the top of the spring */}
      <group ref={head} position={[0, NECK_Y, 0]}>
        <group ref={headInner} position={[0, HEAD_LIFT, 0]}>
          <mesh>
            <sphereGeometry args={[HEAD_R, 48, 48]} />
            <Toon color={hex} />
            <Ink />
          </mesh>
          <SphereShine r={HEAD_R} dir={[-0.62, 0.55, 0.56]} size={[0.065, 0.17]} roll={0.75} />
          <SphereShine r={HEAD_R} dir={[-0.72, 0.28, 0.64]} size={[0.035, 0.035]} roll={0} />
          <FacePlate faceCanvas={faceCanvas} faceVersion={faceVersion} />
          <Hat hat={hat} color={color} />
        </group>
      </group>
    </group>
  );
}

/** Eases the orbit target + distance so the current hat's worst-case bobble always fits in frame. */
function FramingRig({ reachRef }: { reachRef: RefObject<number> }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3; update: () => void } | null;
  const snapped = useRef(false);
  const dir = useMemo(() => new THREE.Vector3(), []);
  useFrame((_, delta) => {
    if (!controls) return;
    const goal = frameToy({ neckY: NECK_Y, reach: reachRef.current });
    const k = snapped.current ? 1 - Math.exp(-Math.min(delta, 0.1) * 5) : 1;
    snapped.current = true;
    dir.copy(camera.position).sub(controls.target).normalize();
    const dist = THREE.MathUtils.lerp(camera.position.distanceTo(controls.target), goal.distance, k);
    controls.target.y = THREE.MathUtils.lerp(controls.target.y, goal.targetY, k);
    camera.position.copy(controls.target).addScaledVector(dir, dist);
    controls.update();
  });
  return null;
}

/**
 * One key light from the upper-left front (where the comic highlight pills sit) so the toon bands
 * fall on the lower-right; the lit band reads as the toy's true token colour.
 */
function Lights() {
  return (
    <>
      <ambientLight intensity={1.2} />
      <directionalLight position={[-4, 7, 6]} intensity={2.1} />
    </>
  );
}

export default function Toy3D(props: ToyRenderProps) {
  // Head + hat reach above the pivot, measured from the real geometry once the hat mounts.
  const reachRef = useRef(2);
  return (
    <div style={{ width: "100%", height: props.height ?? 340, touchAction: "none" }} data-testid="toy-3d">
      <Canvas
        dpr={[1, 2]}
        flat
        camera={{ position: [2.6, 2.4, 7.4], fov: TOY_FOV }}
        gl={{ antialias: true, alpha: true }}
      >
        <Lights />
        <Bobblehead {...props} reachRef={reachRef} />
        <OrbitControls
          makeDefault
          enablePan={false}
          enableZoom={false}
          minPolarAngle={Math.PI * 0.22}
          maxPolarAngle={Math.PI * 0.52}
          rotateSpeed={0.8}
        />
        <FramingRig reachRef={reachRef} />
      </Canvas>
    </div>
  );
}
