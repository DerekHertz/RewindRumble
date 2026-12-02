/**
 * `/tv` 3D lobby (lazy-loaded: three.js + Rapier are big). A fixed isometric camera looks at the
 * floating living-room island, the physical QR slab and one Rapier bobblehead per player. The page
 * drives everything through `handleRef` so live socket traffic never re-renders the canvas.
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Physics } from "@react-three/rapier";
import * as THREE from "three";
import type { LobbyEmoteKind } from "@rewind-rumble/protocol";
import { LobbyAvatar, type AvatarRegistry } from "./LobbyAvatar";
import { Island } from "./Island";
import { QrSlab, SLAB_SIZE, type QrSlabApi } from "./QrSlab";
import { Fx, type FxItem, type FxKind } from "./fx";
import type { LobbySceneProps } from "./sceneTypes";

const CAMERA_TARGET = new THREE.Vector3(3.4, 0.4, 0);
const CAMERA_POS: [number, number, number] = [10.5, 15.5, 23.5];
const FOV = 35;

const tmp = new THREE.Vector3();
const local = new THREE.Vector3();
const center = new THREE.Vector3();

/** Camera right/forward projected on the ground: phone "up" walks into the screen. */
function groundAxes(camera: THREE.Camera) {
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).setY(0).normalize();
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).setY(0).normalize();
  return { right, fwd };
}

function World({ players, joinUrl, year, qrSnapped, handleRef, onRiders, onMorph, onReady, onSfx }: LobbySceneProps) {
  const camera = useThree((s) => s.camera);
  const registry = useMemo<AvatarRegistry>(() => new Map(), []);
  const slab = useRef<QrSlabApi | null>(null);
  const [fx, setFx] = useState<FxItem[]>([]);
  const fxId = useRef(0);
  const ridersKey = useRef("");
  const riderClock = useRef(0);
  const cb = useRef({ onRiders, onSfx });
  cb.current = { onRiders, onSfx };

  const addFx = useCallback((kind: FxKind, p: { x: number; y: number; z: number }) => {
    const id = ++fxId.current;
    setFx((list) => [...list.slice(-12), { id, kind, position: [p.x, p.y, p.z] }]);
  }, []);
  const doneFx = useCallback((id: number) => setFx((list) => list.filter((f) => f.id !== id)), []);

  // Mounting here means Rapier's WASM resolved: the whole scene is live.
  useEffect(() => onReady(), [onReady]);

  useEffect(() => {
    const { right, fwd } = groundAxes(camera);
    const emote = (memberId: string, kind: LobbyEmoteKind) => {
      const a = registry.get(memberId);
      const b = a?.body();
      if (!a || !b) return;
      const p = b.translation();
      switch (kind) {
        case "honk":
          a.bubble("📢 HONK!");
          a.kick(0.9);
          cb.current.onSfx("honk");
          return;
        case "confetti":
          a.bubble("🎉 POP!");
          addFx("confetti", p);
          cb.current.onSfx("pop");
          return;
        case "toot":
        case "mega-rip": {
          const mega = kind === "mega-rip";
          const fx = Math.sin(a.yaw);
          const fz = Math.cos(a.yaw);
          const v = b.linvel();
          const boost = mega ? 9 : 6;
          b.setLinvel({ x: v.x + fx * boost, y: v.y + (mega ? 5 : 3), z: v.z + fz * boost }, true);
          const radius = mega ? 6 : 3.8;
          const power = mega ? 15 : 9;
          for (const other of registry.values()) {
            if (other === a) continue;
            const ob = other.body();
            if (!ob) continue;
            const op = ob.translation();
            const dx = op.x - p.x;
            const dz = op.z - p.z;
            const d = Math.hypot(dx, dz);
            if (d > radius) continue;
            const k = 1 - d / radius;
            const nx = d > 0.01 ? dx / d : Math.random() - 0.5;
            const nz = d > 0.01 ? dz / d : Math.random() - 0.5;
            const ov = ob.linvel();
            ob.setLinvel({ x: ov.x + nx * power * k, y: ov.y + power * 0.65 * k, z: ov.z + nz * power * k }, true);
            other.kick(1.5);
            other.bubble(mega ? "😵" : "😖", 900);
          }
          addFx(mega ? "mega-puff" : "puff", { x: p.x - fx * 0.7, y: p.y, z: p.z - fz * 0.7 });
          a.bubble(mega ? "💥 MEGA RIP!" : "💨 TOOT!");
          cb.current.onSfx(mega ? "rip" : "toot");
          return;
        }
      }
    };

    handleRef.current = {
      move: (memberId, x, y) => {
        const a = registry.get(memberId);
        if (!a) return;
        a.input.x = right.x * x + fwd.x * y;
        a.input.z = right.z * x + fwd.z * y;
      },
      jump: (memberId) => registry.get(memberId)?.jump(),
      emote,
      unstickAll: () => {
        for (const a of registry.values()) {
          a.input.x = 0;
          a.input.z = 0;
          a.parachute();
          a.bubble("🪂", 1800);
        }
        cb.current.onSfx("boing");
      },
      yeet: () => {
        const s = slab.current;
        if (!s) return 0;
        s.center(center);
        const reach = SLAB_SIZE / 2 + 1.6;
        let launched = 0;
        for (const a of registry.values()) {
          const b = a.body();
          if (!b) continue;
          const p = b.translation();
          s.toLocal(tmp.set(p.x, p.y, p.z), local);
          if (Math.abs(local.x) > reach || Math.abs(local.y) > reach || local.z < -1.5 || local.z > 4.5) continue;
          let dx = p.x - center.x;
          let dz = p.z - center.z;
          const d = Math.hypot(dx, dz);
          if (d < 0.01) {
            dx = 1;
            dz = 0;
          } else {
            dx /= d;
            dz /= d;
          }
          b.setLinvel({ x: dx * 11, y: 15, z: dz * 11 }, true);
          a.kick(2.2);
          a.bubble("😱 YEET!", 1400);
          launched += 1;
        }
        addFx("starburst", center);
        cb.current.onSfx("whoosh");
        setTimeout(() => cb.current.onSfx("boing"), 140);
        return launched;
      },
    };
    return () => {
      handleRef.current = null;
    };
  }, [camera, registry, handleRef, addFx]);

  // 👑 QR Moon Monarch: who is standing on the slab right now (polled a few times a second).
  useFrame((_, delta) => {
    riderClock.current += delta;
    if (riderClock.current < 0.3) return;
    riderClock.current = 0;
    const s = slab.current;
    const riders: string[] = [];
    if (s && s.progress() === 0) {
      const half = SLAB_SIZE / 2 + 0.35;
      for (const a of registry.values()) {
        const b = a.body();
        if (!b) continue;
        const p = b.translation();
        s.toLocal(tmp.set(p.x, p.y, p.z), local);
        if (Math.abs(local.x) <= half && Math.abs(local.y) <= half && local.z > -0.3 && local.z < 2.4) riders.push(a.id);
      }
    }
    riders.sort();
    const key = riders.join("|");
    if (key !== ridersKey.current) {
      ridersKey.current = key;
      cb.current.onRiders(riders);
    }
  });

  return (
    <>
      <Island year={year} />
      <QrSlab joinUrl={joinUrl} snapped={qrSnapped} onMorph={onMorph} apiRef={slab} />
      {players.map((p, i) => (
        <LobbyAvatar key={p.memberId} player={p} index={i} registry={registry} hideLabels={qrSnapped} />
      ))}
      {fx.map((f) => (
        <Fx key={f.id} item={f} onDone={doneFx} />
      ))}
    </>
  );
}

function Lights() {
  return (
    <>
      <ambientLight intensity={1.15} />
      <directionalLight position={[-8, 16, 12]} intensity={2.1} />
    </>
  );
}

export default function LobbyScene(props: LobbySceneProps) {
  return (
    <Canvas
      dpr={[1, 2]}
      flat
      camera={{ position: CAMERA_POS, fov: FOV, near: 0.5, far: 220 }}
      gl={{ antialias: true, alpha: true }}
      onCreated={({ camera }) => {
        camera.lookAt(CAMERA_TARGET);
        camera.updateMatrixWorld();
      }}
    >
      <Lights />
      <Suspense fallback={null}>
        <Physics gravity={[0, -22, 0]}>
          <World {...props} />
        </Physics>
      </Suspense>
    </Canvas>
  );
}
