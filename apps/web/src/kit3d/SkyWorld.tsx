import * as THREE from "three";
import { useMemo, useRef, useEffect } from "react";
import { useFrame } from "@react-three/fiber";
import { fromRef, CAMERA_QUAT } from "./stage";
import { hullGeometry, makeOutlineMaterial, makeToonMaterial, merge, part, sceneTimeUniform } from "./toon";

export function skyArt() {
  const stars = [],
    lines = [];
  for (let i = 0; i < 165; i++) {
    const p = fromRef((i * 521) % 1376, (i * i * 73 + 13 * i) % 500, -70, 16 / 9);
    stars.push(p);
  }
  for (const [x, y] of [
    [160, 80],
    [882, 85],
    [1190, 162],
  ] as const) {
    let last = fromRef(x, y, -70, 16 / 9);
    for (let i = 0; i < 5; i++) {
      const p = fromRef(x + 30 * (i + 1), y + 26 * Math.sin(i * 1.9), -70, 16 / 9);
      lines.push(last, p);
      stars.push(p);
      last = p;
    }
  }
  const rock = merge([
    part(new THREE.CylinderGeometry(1, 0.32, 1, 8), "#856078", [0, -0.55, 0]),
    part(new THREE.CylinderGeometry(0.95, 1, 0.23, 8), "#95B566", [0, 0, 0]),
    ...[-0.35, 0.23].map((x) => part(new THREE.ConeGeometry(0.4, x + 0.9, 7), "#418A70", [x, 0.45, 0])),
  ]);
  return {
    dome: new THREE.SphereGeometry(104, 32, 20),
    mote: new THREE.OctahedronGeometry(0.026),
    dust: new THREE.MeshBasicMaterial({ color: "#FFE490" }),
    line: new THREE.LineBasicMaterial({ color: "#FFEAD1", transparent: true, opacity: 0.25, depthWrite: false }),
    gradient: new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader: `
 varying float h;
 void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);h=gl_Position.y/gl_Position.w*.5+.5;}
 `,
      fragmentShader: `
 varying float h;
 void main(){vec3 dusk=mix(vec3(155.,107.,124.),vec3(88.,72.,126.),smoothstep(0.,.23,h));
 dusk=mix(dusk,vec3(47.,49.,98.),smoothstep(.22,.63,h));
 gl_FragColor=vec4(mix(dusk,vec3(24.,26.,56.),smoothstep(.63,1.,h))/255.,1.);}
 `,
    }),
    twinkle: new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { time: sceneTimeUniform },
      vertexShader: `
 uniform float time;varying float a;
 void main(){a=.62+.35*sin(position.x*8.+time*2.);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);gl_PointSize=2.+4.*a;}
 `,
      fragmentShader: `
 varying float a;
 void main(){vec2 d=abs(gl_PointCoord-.5);gl_FragColor=vec4(1.,.92,.78,a*max(0.,1.-2.*(max(d.x,d.y)+3.*min(d.x,d.y))));}
 `,
    }),
    rock,
    hull: hullGeometry(rock),
    ink: makeOutlineMaterial(1.6),
    mat: makeToonMaterial(),
    stars: new THREE.BufferGeometry().setFromPoints(stars),
    lines: new THREE.BufferGeometry().setFromPoints(lines),
  };
}

export function SkyWorld({ center }: { center: readonly [number, number, number] }) {
  const art = useMemo(skyArt, []);
  const islands = useRef<THREE.Group>(null),
    dust = useRef<THREE.InstancedMesh>(null);
  const tmp = useMemo(() => new THREE.Matrix4(), []);
  useEffect(() => () => Object.values(art).forEach((a) => a.dispose()), [art]);
  useFrame(({ clock }) => {
    const t = (sceneTimeUniform.value = clock.elapsedTime);
    islands.current?.children.forEach((m, i) => {
      m.position.y = m.userData.base + 0.18 * Math.sin(i + t * 0.7);
    });
    const d = dust.current;
    if (!d) return;
    for (let i = 0; i < 64; i++)
      d.setMatrixAt(i, tmp.makeTranslation(10 * Math.sin(i * 71) + Math.sin(t * 0.5 + i), ((i * 3.81 + t * 0.31) % 11) - 3, 10 * Math.cos(i * 13)));
    d.instanceMatrix.needsUpdate = true;
  });
  return (
    <>
      <group position={[...center]}>
        <mesh renderOrder={-100} quaternion={CAMERA_QUAT} geometry={art.dome} material={art.gradient} />
        <points geometry={art.stars} material={art.twinkle} />
        <lineSegments geometry={art.lines} material={art.line} />
        <group ref={islands}>
          {[
            [779, 244],
            [1060, 501],
            [126, 238],
          ].map(([x = 0, y = 0], i) => {
            const p = fromRef(x, y, -62, 16 / 9);
            return (
              <mesh key={i} geometry={art.rock} material={art.mat} position={p} scale={1 - i * 0.22} userData={{ base: p.y }}>
                <mesh geometry={art.hull} material={art.ink} />
              </mesh>
            );
          })}
        </group>
      </group>
      <instancedMesh ref={dust} args={[art.mote, art.dust, 64]} frustumCulled={false} />
    </>
  );
}
