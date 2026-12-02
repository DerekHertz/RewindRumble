/**
 * Shared cel-shaded toy parts (D-12): stepped toon material, plum-ink outlines, comic highlight pills,
 * hats, the neck spring, the unlit selfie face plate and the whole static figure. Used by the toy maker
 * preview (`Toy3D`) and the live lobby bobbleheads (`components/lobby`).
 */
import { useEffect, useMemo, type RefObject } from "react";
import { useThree } from "@react-three/fiber";
import { Outlines, RoundedBox } from "@react-three/drei";
import * as THREE from "three";
import type { ToyColorId, ToyHatId } from "@rewind-rumble/protocol";
import { NEUTRALS, TOY_COLORS, TOY_RAMPS } from "@rewind-rumble/design-system";

export const HEAD_R = 0.82;
export const NECK_Y = 1.42;
/** Head shell centre, relative to the bobble pivot at the top of the spring. */
export const HEAD_LIFT = HEAD_R - 0.05;

export const INK = NEUTRALS.ink;
/** Ink line widths in CSS pixels (drei's non-screenspace Outlines offset is measured in buffer pixels). */
export const LINE = 3.5;
export const LINE_THIN = 2;
export const GOLD = TOY_RAMPS.sunbeam[500];
export const CREAM = NEUTRALS.paper[100];

let toonRamp: THREE.DataTexture | null = null;
/** Three crisp bands (shade · mid · lit). Nearest filtering keeps the steps hard-edged. */
export function toonGradient(): THREE.DataTexture {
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

export function Toon({ color, side }: { color: string; side?: THREE.Side }) {
  return <meshToonMaterial color={color} gradientMap={toonGradient()} side={side} />;
}

export function Ink({ w = LINE }: { w?: number }) {
  const dpr = useThree((s) => s.viewport.dpr);
  return <Outlines thickness={w * dpr} color={INK} toneMapped={false} />;
}

const Z_AXIS = new THREE.Vector3(0, 0, 1);

/**
 * White comic highlight pill stuck to a surface: `at` is the surface point, `normal` its outward
 * direction, `roll` tilts the pill around that normal.
 */
export function Shine({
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
export function SphereShine({ r, dir, size, roll }: { r: number; dir: [number, number, number]; size?: [number, number]; roll?: number }) {
  const n = new THREE.Vector3(...dir).normalize();
  return <Shine at={[n.x * (r + 0.004), n.y * (r + 0.004), n.z * (r + 0.004)]} normal={dir} size={size} roll={roll} />;
}

export function NeckSpring() {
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

export function Hat({ hat, color }: { hat: ToyHatId; color: ToyColorId }) {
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
export function FacePlate({ faceCanvas, faceVersion }: { faceCanvas: HTMLCanvasElement; faceVersion: number }) {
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

export interface ToyFigureProps {
  color: ToyColorId;
  hat: ToyHatId;
  faceCanvas: HTMLCanvasElement;
  faceVersion: number;
  /** Bobble pivot at the top of the spring (animate rotation/scale for the wobble). */
  headRef?: RefObject<THREE.Group | null>;
  /** Head shell + hat, centred `HEAD_LIFT` above the pivot. */
  headInnerRef?: RefObject<THREE.Group | null>;
  /** Hide the flat sticker drop shadow (e.g. when a physics scene draws its own). */
  noShadow?: boolean;
}

/** The static cel-shaded toy: feet, chunky body, arms, neck spring and the bobble head with face + hat. */
export function ToyFigure({ color, hat, faceCanvas, faceVersion, headRef, headInnerRef, noShadow }: ToyFigureProps) {
  const hex = TOY_COLORS[color].hex;
  const shadow = TOY_COLORS[color].shadow;
  return (
    <>
      {/* Flat ink drop shadow, sticker style */}
      {!noShadow && (
        <mesh position={[0, 0.004, 0.05]} rotation={[-Math.PI / 2, 0, 0]} scale={[1.25, 0.9, 1]}>
          <circleGeometry args={[0.72, 40]} />
          <meshBasicMaterial color={INK} transparent opacity={0.22} depthWrite={false} toneMapped={false} />
        </mesh>
      )}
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
      <group ref={headRef} position={[0, NECK_Y, 0]}>
        <group ref={headInnerRef} position={[0, HEAD_LIFT, 0]}>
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
    </>
  );
}
