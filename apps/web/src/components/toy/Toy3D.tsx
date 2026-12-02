/**
 * The glossy 3D isometric bobblehead toy. Loaded lazily (three.js is big) by `ToyPreview`.
 * Everything is procedural geometry — no network assets, so it works fully offline.
 */
import { useEffect, useMemo, useRef } from "react";
import { Canvas, useFrame, type ThreeEvent } from "@react-three/fiber";
import { ContactShadows, OrbitControls, RoundedBox } from "@react-three/drei";
import * as THREE from "three";
import type { ToyColorId, ToyHatId } from "@rewind-rumble/protocol";
import { TOY_COLORS } from "@rewind-rumble/design-system";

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

function Glossy({ color, rough = 0.32 }: { color: string; rough?: number }) {
  return <meshPhysicalMaterial color={color} roughness={rough} clearcoat={1} clearcoatRoughness={0.12} />;
}

function Matte({ color }: { color: string }) {
  return <meshStandardMaterial color={color} roughness={0.75} />;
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
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 240, 0.035, 10, false);
  }, []);
  useEffect(() => () => geom.dispose(), [geom]);
  return (
    <mesh geometry={geom} position={[0, NECK_Y - 0.2, 0]}>
      <meshStandardMaterial color="#C9CEDD" metalness={0.85} roughness={0.25} />
    </mesh>
  );
}

function Hat({ hat, color }: { hat: ToyHatId; color: ToyColorId }) {
  const accent = TOY_COLORS[color].shadow;
  switch (hat) {
    case "none":
      return null;
    case "crown": {
      const gold = "#FFC83D";
      return (
        <group position={[0, HEAD_R - 0.08, 0]} rotation={[0.08, 0, 0.14]}>
          <mesh position={[0, 0.14, 0]}>
            <cylinderGeometry args={[0.44, 0.48, 0.3, 32, 1, true]} />
            <meshStandardMaterial color={gold} metalness={0.7} roughness={0.22} side={THREE.DoubleSide} />
          </mesh>
          {[0, 1, 2, 3, 4].map((i) => {
            const a = (i / 5) * Math.PI * 2;
            return (
              <group key={i} position={[Math.sin(a) * 0.44, 0.38, Math.cos(a) * 0.44]}>
                <mesh>
                  <coneGeometry args={[0.1, 0.22, 16]} />
                  <meshStandardMaterial color={gold} metalness={0.7} roughness={0.22} />
                </mesh>
                <mesh position={[0, 0.14, 0]}>
                  <sphereGeometry args={[0.05, 12, 12]} />
                  <meshStandardMaterial color={gold} metalness={0.7} roughness={0.22} />
                </mesh>
              </group>
            );
          })}
          {[-0.5, 0, 0.5].map((a) => (
            <mesh key={a} position={[Math.sin(a) * 0.475, 0.14, Math.cos(a) * 0.475]}>
              <sphereGeometry args={[0.065, 16, 16]} />
              <Glossy color={a === 0 ? "#FF5C58" : "#3AA6FF"} rough={0.1} />
            </mesh>
          ))}
        </group>
      );
    }
    case "beanie": {
      const cap = 0.72;
      return (
        <group rotation={[-0.12, 0, 0]}>
          <mesh>
            <sphereGeometry args={[HEAD_R * 1.04, 40, 20, 0, Math.PI * 2, 0, cap]} />
            <Matte color="#FF5C58" />
          </mesh>
          <mesh position={[0, HEAD_R * Math.cos(cap) * 1.0, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[HEAD_R * Math.sin(cap) * 1.04, 0.1, 16, 40]} />
            <Matte color="#FFF8EE" />
          </mesh>
          <mesh position={[0, HEAD_R + 0.16, 0]}>
            <sphereGeometry args={[0.17, 20, 20]} />
            <Matte color="#FFF8EE" />
          </mesh>
        </group>
      );
    }
    case "chef":
      return (
        <group position={[0, HEAD_R - 0.12, 0]} rotation={[-0.08, 0, -0.08]}>
          <mesh position={[0, 0.2, 0]}>
            <cylinderGeometry args={[0.4, 0.42, 0.42, 32]} />
            <Matte color="#FFFFFF" />
          </mesh>
          {[0, 1, 2, 3, 4].map((i) => {
            const a = (i / 5) * Math.PI * 2;
            return (
              <mesh key={i} position={[Math.sin(a) * 0.26, 0.52, Math.cos(a) * 0.26]}>
                <sphereGeometry args={[0.24, 20, 20]} />
                <Matte color="#FFFFFF" />
              </mesh>
            );
          })}
          <mesh position={[0, 0.62, 0]}>
            <sphereGeometry args={[0.28, 20, 20]} />
            <Matte color="#FFFFFF" />
          </mesh>
        </group>
      );
    case "cone":
      return (
        <group position={[0, HEAD_R - 0.06, 0]} rotation={[0.05, 0, -0.16]}>
          <RoundedBox args={[0.82, 0.09, 0.82]} radius={0.04} position={[0, 0.02, 0]}>
            <Glossy color="#FF8C2E" />
          </RoundedBox>
          <mesh position={[0, 0.5, 0]}>
            <coneGeometry args={[0.36, 0.92, 32]} />
            <Glossy color="#FF8C2E" />
          </mesh>
          <mesh position={[0, 0.42, 0]}>
            <cylinderGeometry args={[0.215, 0.265, 0.16, 32]} />
            <Glossy color="#FFFFFF" />
          </mesh>
        </group>
      );
    case "sunglasses":
      return (
        <group position={[0, 0.12, 0]}>
          {[-0.25, 0.25].map((x) => (
            <RoundedBox key={x} args={[0.4, 0.26, 0.07]} radius={0.06} position={[x, 0, HEAD_R + 0.04]}>
              <meshPhysicalMaterial color="#1F1D36" roughness={0.05} metalness={0.3} clearcoat={1} />
            </RoundedBox>
          ))}
          <mesh position={[0, 0.04, HEAD_R + 0.05]}>
            <boxGeometry args={[0.16, 0.05, 0.05]} />
            <meshStandardMaterial color="#1F1D36" />
          </mesh>
          {[-0.47, 0.47].map((x) => (
            <mesh key={x} position={[x, 0.04, HEAD_R * 0.45]} rotation={[0, x > 0 ? 0.35 : -0.35, 0]}>
              <boxGeometry args={[0.05, 0.05, 0.8]} />
              <meshStandardMaterial color="#1F1D36" />
            </mesh>
          ))}
        </group>
      );
    case "party":
      return (
        <group position={[0.16, HEAD_R - 0.1, 0]} rotation={[0, 0, -0.32]}>
          <mesh position={[0, 0.42, 0]}>
            <coneGeometry args={[0.3, 0.8, 32]} />
            <Glossy color="#9B7BFF" />
          </mesh>
          {[0.2, 0.42, 0.6].map((y, i) => (
            <mesh key={y} position={[Math.sin(i * 2.1) * (0.27 - y * 0.32), y, Math.cos(i * 2.1) * (0.27 - y * 0.32)]}>
              <sphereGeometry args={[0.05, 12, 12]} />
              <Glossy color={i % 2 ? "#FFD147" : "#2CD18A"} />
            </mesh>
          ))}
          <mesh position={[0, 0.86, 0]}>
            <sphereGeometry args={[0.11, 16, 16]} />
            <Glossy color="#FFD147" />
          </mesh>
        </group>
      );
    case "cat-ears":
      return (
        <group>
          {[-1, 1].map((side) => (
            <group key={side} position={[side * 0.46, HEAD_R * 0.78, 0]} rotation={[0, 0, -side * 0.5]}>
              <mesh>
                <coneGeometry args={[0.22, 0.42, 24]} />
                <Glossy color={accent} />
              </mesh>
              <mesh position={[0, -0.03, 0.09]} scale={[0.6, 0.75, 0.5]}>
                <coneGeometry args={[0.22, 0.42, 24]} />
                <Glossy color="#FFB8C9" />
              </mesh>
            </group>
          ))}
        </group>
      );
  }
}

/** Front sphere cap carrying the face texture (alpha outside the round plate). */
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
      <meshPhysicalMaterial
        map={texture}
        transparent
        alphaTest={0.05}
        roughness={0.3}
        clearcoat={0.8}
        clearcoatRoughness={0.1}
        side={THREE.FrontSide}
      />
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

function Bobblehead({ color, hat, faceCanvas, faceVersion, bounceKey, onTap }: ToyRenderProps) {
  const head = useRef<THREE.Group>(null);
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
      head.current.rotation.x = s.ax * 0.5 + Math.sin(t * 1.7) * 0.025;
      head.current.rotation.z = s.az * 0.5 + Math.sin(t * 1.15) * 0.04;
      const sq = Math.max(-0.25, Math.min(0.25, s.sq * 0.12));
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
      {/* Feet */}
      {[-0.3, 0.3].map((x) => (
        <mesh key={x} position={[x, 0.13, 0.1]} scale={[1, 0.6, 1.25]}>
          <sphereGeometry args={[0.25, 24, 16]} />
          <Glossy color={shadow} />
        </mesh>
      ))}
      {/* Chunky body */}
      <RoundedBox args={[1.25, 1.05, 0.95]} radius={0.34} smoothness={5} position={[0, 0.74, 0]}>
        <Glossy color={hex} />
      </RoundedBox>
      {/* Belly badge */}
      <mesh position={[0, 0.7, 0.476]}>
        <circleGeometry args={[0.2, 32]} />
        <Glossy color="#FFF8EE" />
      </mesh>
      <mesh position={[0, 0.7, 0.48]}>
        <circleGeometry args={[0.1, 5]} />
        <Glossy color={shadow} />
      </mesh>
      {/* Arms */}
      {[-1, 1].map((side) => (
        <mesh key={side} position={[side * 0.68, 0.78, 0.05]} rotation={[0, 0, side * 0.35]} scale={[0.8, 1.2, 0.8]}>
          <sphereGeometry args={[0.2, 20, 16]} />
          <Glossy color={hex} />
        </mesh>
      ))}
      <NeckSpring />
      {/* Bobble head pivots at the top of the spring */}
      <group ref={head} position={[0, NECK_Y, 0]}>
        <group position={[0, HEAD_R - 0.05, 0]}>
          <mesh>
            <sphereGeometry args={[HEAD_R, 48, 48]} />
            <Glossy color={hex} />
          </mesh>
          <FacePlate faceCanvas={faceCanvas} faceVersion={faceVersion} />
          <Hat hat={hat} color={color} />
        </group>
      </group>
    </group>
  );
}

export default function Toy3D(props: ToyRenderProps) {
  return (
    <div style={{ width: "100%", height: props.height ?? 340, touchAction: "none" }} data-testid="toy-3d">
      <Canvas
        dpr={[1, 2]}
        camera={{ position: [3.4, 3.0, 4.6], fov: 30 }}
        gl={{ antialias: true, alpha: true }}
        onCreated={({ camera }) => camera.lookAt(0, 1.45, 0)}
      >
        <ambientLight intensity={0.55} />
        <hemisphereLight args={["#FFF8EE", "#FFB98A", 0.7]} />
        <directionalLight position={[4, 7, 5]} intensity={1.8} />
        <directionalLight position={[-5, 3, -2]} intensity={0.5} color="#9BC8FF" />
        <pointLight position={[0, 2.5, 3]} intensity={6} distance={7} color="#FFFFFF" />
        <Bobblehead {...props} />
        <ContactShadows position={[0, 0.001, 0]} opacity={0.35} scale={5} blur={2.4} far={3} resolution={256} />
        <OrbitControls
          target={[0, 1.45, 0]}
          enablePan={false}
          enableZoom={false}
          minPolarAngle={Math.PI * 0.22}
          maxPolarAngle={Math.PI * 0.52}
          rotateSpeed={0.8}
        />
      </Canvas>
    </div>
  );
}
