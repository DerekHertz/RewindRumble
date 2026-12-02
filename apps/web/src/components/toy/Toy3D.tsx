/**
 * The cel-shaded, ink-outlined 3D bobblehead toy. Loaded lazily (three.js is big) by `ToyPreview`.
 * Everything is procedural geometry — no network assets, so it works fully offline.
 *
 * Look (D-12): stepped toon shading from a nearest-filtered gradient ramp, bold plum-ink inverted-hull
 * outlines, white comic highlight pills, and an unlit face plate so family selfies stay bright.
 */
import { useEffect, useMemo, useRef, type RefObject } from "react";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import type { ToyColorId, ToyHatId } from "@rewind-rumble/protocol";
import { frameToy, measureReach, TOY_FOV, type PoseLimits } from "./toyFraming";
import { HEAD_LIFT, NECK_Y, ToyFigure } from "./toyParts";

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

/** Squash may flatten the head by 25%, but stretch is capped so tall hats stay framed. */
const MAX_SQUASH = 0.25;
const MAX_STRETCH = 0.15;
/** Head tilt is clamped to this (radians) so the framing bound below always holds. */
const MAX_TILT = 0.6;
const POSE: PoseLimits = { maxTilt: MAX_TILT, maxStretch: MAX_STRETCH, maxBulge: MAX_SQUASH * 0.5 };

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
      <ToyFigure color={color} hat={hat} faceCanvas={faceCanvas} faceVersion={faceVersion} headRef={head} headInnerRef={headInner} />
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
