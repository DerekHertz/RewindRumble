import * as THREE from "three";
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";

type Kind = "stars" | "confetti" | "sparkle";
export type Burst = (kind: Kind, x: number, y: number, z: number) => void;
const capacity = 96;
const colors = ["#FF635C", "#68FFDE", "#C885FF", "#FFEA69"];

function star() {
  const path = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i * Math.PI) / 5,
      r = i % 2 ? 0.44 : 1;
    if (!i) path.moveTo(r, 0);
    else path.lineTo(r * Math.cos(a), r * Math.sin(a));
  }
  return new THREE.ExtrudeGeometry(path, { depth: 0.18, bevelEnabled: false });
}

export function Particles3D({ play }: { play: { spawn: Burst } }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const pool = useMemo(
    () =>
      Array.from({ length: capacity }, () => ({
        t: 2,
        p: new THREE.Vector3(),
        v: new THREE.Vector3(),
        size: new THREE.Vector3(),
        color: new THREE.Color(),
      })),
    [],
  );
  const tmp = useMemo(() => new THREE.Object3D(), []);
  const shape = useMemo(star, []);
  const material = useMemo(() => new THREE.MeshBasicMaterial(), []);
  useEffect(
    () => () => {
      shape.dispose();
      material.dispose();
    },
    [shape, material],
  );
  useEffect(() => {
    let next = 0;
    play.spawn = (kind, x, y, z) => {
      for (let i = 0; i < (kind === "confetti" ? 40 : 16); i++) {
        const a = i * 2.4,
          r = 1 + Math.random() * 3;
        const b = pool[next++ % capacity]!;
        b.t = 0;
        b.p.set(x, y, z);
        const ribbon = kind === "confetti" && i % 3;
        b.v.set(Math.cos(a) * r + (kind === "confetti" ? 2 : 0), 3 + Math.random() * 5, Math.sin(a) * r);
        b.color.set(ribbon ? colors[i % 4]! : "#FFE073");
        if (ribbon) b.size.set(0.055, 0.29, 0.1);
        else b.size.setScalar(kind === "sparkle" ? 0.085 : 0.16);
      }
    };
    return () => {
      play.spawn = () => {};
    };
  }, [play, pool]);
  useFrame((_, dt) => {
    const m = mesh.current;
    if (!m) return;
    let n = 0;
    for (const b of pool) {
      if ((b.t += dt) > 1.45) continue;
      b.v.y -= 10 * dt;
      b.p.addScaledVector(b.v, dt);
      tmp.position.copy(b.p);
      tmp.rotation.set(b.t * 6, n + b.t * 5, b.t * 8);
      tmp.scale.copy(b.size).multiplyScalar(Math.min(1, (1.45 - b.t) * 3));
      tmp.updateMatrix();
      m.setMatrixAt(n, tmp.matrix);
      m.setColorAt(n++, b.color);
    }
    m.count = n;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  });
  return <instancedMesh ref={mesh} args={[shape, material, capacity]} frustumCulled={false} />;
}
