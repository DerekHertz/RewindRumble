import { useEffect, useMemo, type MutableRefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { DECK_TOP, type Rect } from "../../kit3d/Island";
import type { AvatarRegistry, AvatarRuntime } from "./LobbyChibi";
import { pickTomatoTarget, tomatoArc } from "./tomatoMath";
import { tomatoSplatCanvas } from "./tomatoSplat";
import type { LobbySceneProps } from "./sceneTypes";

export function tomatoMeshes(texture: THREE.Texture) {
  texture.colorSpace = THREE.SRGBColorSpace;
  const star = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const angle = (i * Math.PI) / 5,
      r = i % 2 ? 0.19 : 0.55;
    const x = r * Math.cos(angle),
      y = r * Math.sin(angle);
    if (i) star.lineTo(x, y);
    else star.moveTo(x, y);
  }
  const fruit = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.55, 8, 6),
    new THREE.MeshToonMaterial({ color: 0xed1231 }),
    12,
  );
  const leaves = new THREE.InstancedMesh(
    new THREE.ShapeGeometry(star).rotateX(-Math.PI / 2),
    new THREE.MeshToonMaterial({ color: 0x70db25, side: THREE.DoubleSide }),
    12,
  );
  const drops = new THREE.InstancedMesh(
    new THREE.TetrahedronGeometry(0.16),
    new THREE.MeshBasicMaterial({ color: 0xff4226 }),
    48,
  );
  const stains = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }),
    20,
  );
  const meshes = [fruit, leaves, drops, stains];
  for (const mesh of meshes) {
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }
  return {
    fruit,
    leaves,
    drops,
    stains,
    meshes,
    dispose() {
      for (const mesh of meshes) {
        mesh.geometry.dispose();
        mesh.material.dispose();
        mesh.dispose();
      }
      texture.dispose();
    },
  };
}

type Props = {
  registry: AvatarRegistry;
  bounds: Rect;
  launch: MutableRefObject<((a: AvatarRuntime, glass: boolean) => void) | null>;
  sound: LobbySceneProps["onSfx"];
  burst: (at: THREE.Vector3) => void;
  stats: { thrown: number; hits: number; glassSplats: number };
};

function makePool() {
  const slot = () => ({ start: -Infinity, at: new THREE.Vector3(), target: null as AvatarRuntime | null });
  return {
    ...tomatoMeshes(new THREE.CanvasTexture(tomatoSplatCanvas())),
    shots: Array.from({ length: 12 }, () => ({ ...slot(), end: new THREE.Vector3(), ms: 0, lift: 0, glass: false })),
    decals: Array.from({ length: 20 }, slot),
    juice: Array.from({ length: 48 }, () => ({ ...slot(), v: new THREE.Vector3() })),
    shot: 0,
    face: 0,
    floor: 0,
    drop: 0,
    matrix: new THREE.Object3D(),
    forward: new THREE.Vector3(),
  };
}

export function TomatoVolley({ registry, launch, sound, burst, stats, bounds }: Props) {
  const camera = useThree((s) => s.camera);
  const pool = useMemo(makePool, []);
  useEffect(() => () => pool.dispose(), [pool]);
  useEffect(() => {
    launch.current = (a, glass) => {
      const pos = a.worldPosition();
      if (!pos) return;
      stats.thrown++;
      a.kick(1.1);
      a.bubble("🍅 INCOMING!");
      sound("whoosh");
      const shot = pool.shots[pool.shot++ % 12]!;
      shot.start = performance.now();
      shot.at.copy(pos);
      shot.at.y += 3.4;
      shot.glass = glass;
      shot.target = null;
      if (glass) {
        shot.end.copy(shot.at).addScaledVector(camera.getWorldDirection(pool.forward), -12);
        shot.end.y += 5;
      } else {
        const others = [];
        for (const other of registry.values()) {
          const p = other.worldPosition();
          if (other !== a && p) others.push({ id: other.id, x: p.x, z: p.z });
        }
        const aim = pickTomatoTarget(pos, a.heading, others);
        shot.target = aim.id ? (registry.get(aim.id) ?? null) : null;
        const p = shot.target?.worldPosition();
        if (p) shot.end.set(p.x, p.y + 3, p.z);
        else
          shot.end.set(
            THREE.MathUtils.clamp(aim.x, bounds.x0 + 1, bounds.x1 - 1),
            DECK_TOP + 0.04,
            THREE.MathUtils.clamp(aim.z, bounds.z0 + 1, bounds.z1 - 1),
          );
      }
      const arc = tomatoArc(shot.at.distanceTo(shot.end), shot.at.y, shot.end.y);
      shot.ms = glass ? 320 : arc.flightMs;
      shot.lift = arc.lift;
    };
    return () => {
      launch.current = null;
    };
  }, [pool, registry, camera, launch, stats, sound, bounds]);

  useFrame(() => {
    const now = performance.now();
    const { fruit, leaves, drops, stains, matrix: m, forward } = pool;
    fruit.count = leaves.count = drops.count = stains.count = 0;
    m.quaternion.identity();
    m.scale.setScalar(1);
    for (let i = 0; i < pool.shots.length; i++) {
      const shot = pool.shots[i]!;
      if (shot.start === -Infinity) continue;
      const { at, end, target } = shot;
      const p = target?.worldPosition();
      if (p) end.set(p.x, p.y + 3, p.z);
      else if (target) end.y = DECK_TOP + 0.04;
      const t = (now - shot.start) / shot.ms;
      if (t < 1) {
        m.position.lerpVectors(at, end, t);
        m.position.y += 4 * t * (1 - t) * shot.lift;
        m.updateMatrix();
        fruit.setMatrixAt(fruit.count++, m.matrix);
        m.position.y += 0.51;
        m.updateMatrix();
        leaves.setMatrixAt(leaves.count++, m.matrix);
        continue;
      }
      shot.start = -Infinity;
      if (shot.glass) continue;
      const body = target?.body();
      const hit = target && p && body;
      const decal = pool.decals[hit ? pool.face++ % 12 : 12 + (pool.floor++ % 8)]!;
      decal.at.copy(end);
      decal.start = now;
      decal.target = hit ? target : null;
      sound("pop");
      if (hit) {
        stats.hits++;
        forward.subVectors(end, at).setY(0).normalize().multiplyScalar(7).setY(4.2);
        hit.setLinvel(forward, true);
        target.kick(1.8);
        target.act("yeet", 650, 0.018);
        target.bubble("🍅 SPLAT!");
        burst(end);
        sound("boing", 320);
      }
      for (let j = 0; j < 8; j++) {
        const d = pool.juice[pool.drop++ % 48]!;
        d.at.copy(end);
        d.start = now;
        d.v.set(4 * Math.cos(j * 0.7854), 3 + (j % 3), 4 * Math.sin(j * 0.7854));
      }
    }
    for (let i = 0; i < pool.juice.length; i++) {
      const d = pool.juice[i]!,
        t = (now - d.start) / 600;
      if (t >= 1) continue;
      m.position.copy(d.at).addScaledVector(d.v, t * 0.6);
      m.position.y -= 3 * t * t;
      m.scale.setScalar(1 - t);
      m.updateMatrix();
      drops.setMatrixAt(drops.count++, m.matrix);
    }
    camera.getWorldDirection(forward);
    for (let i = 0; i < pool.decals.length; i++) {
      const d = pool.decals[i]!,
        t = (now - d.start) / (i < 12 ? 4500 : 3000);
      if (t >= 1) continue;
      if (d.target) {
        const p = d.target.worldPosition();
        if (!p) continue;
        m.position.copy(p).addScaledVector(forward, -0.35);
        m.position.y += 3.5 - t * 0.85;
        m.quaternion.copy(camera.quaternion);
      } else {
        m.position.copy(d.at);
        m.rotation.set(-Math.PI / 2, 0, 0);
      }
      m.scale.setScalar((i < 12 ? 2.7 : 3.4) * Math.min(1, (1 - t) * 5));
      m.updateMatrix();
      stains.setMatrixAt(stains.count++, m.matrix);
    }
    for (let i = 0; i < pool.meshes.length; i++) {
      const mesh = pool.meshes[i]!;
      if (mesh.count) mesh.instanceMatrix.needsUpdate = true;
    }
  });
  return (
    <>
      {pool.meshes.map((mesh) => (
        <primitive key={mesh.uuid} object={mesh} />
      ))}
    </>
  );
}
