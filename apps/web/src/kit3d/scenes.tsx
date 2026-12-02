/** The two R3F scenes of the /3d-kit showcase: the cel_01 lobby diorama and the chibi studio. */
import { useEffect, useMemo } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import type { ToyHatId } from "@rewind-rumble/protocol";
import { Chibi } from "./Chibi";
import { FxCard, SkyClouds } from "./Fx";
import { DECK_TOP, Island } from "./Island";
import { chaosQuaternion, QrSlab } from "./QrSlab";
import { CAMERA_POSITION, fromRef, RIGHT, UP, VIEW_HEIGHT } from "./stage";
import { outlineUniform, hullGeometry, makeOutlineMaterial, makeToonMaterial, merge, part } from "./toon";
import type { ChibiLook, ChibiPose } from "./look";
import { paintDeck, paintRug, toTexture } from "./paintings";

/** Ortho iso camera: fixed 20-unit view height, so world sizes read the same at any resolution. */
export function StageCamera() {
  const camera = useThree((s) => s.camera) as THREE.OrthographicCamera;
  const size = useThree((s) => s.size);
  useEffect(() => {
    camera.position.copy(CAMERA_POSITION);
    camera.near = 1;
    camera.far = 400;
    camera.zoom = size.height / VIEW_HEIGHT;
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    outlineUniform.value = 1 / camera.zoom;
  }, [camera, size]);
  return null;
}

function useAspect() {
  const size = useThree((s) => s.size);
  return size.width / Math.max(1, size.height);
}

const LOOKS = {
  tooter: { shirt: "lavender", skin: "peach", hair: "tuft", hairColor: "ink", hat: "none", face: "mischievous" },
  crown: { shirt: "lavender", skin: "honey", hair: "tuft", hairColor: "chestnut", hat: "crown", face: "happy" },
  beanie: { shirt: "sunbeam", skin: "caramel", hair: "tuft", hairColor: "ink", hat: "beanie", face: "idle" },
  chef: { shirt: "coral", skin: "honey", hair: "tuft", hairColor: "ink", hat: "chef", face: "shocked", outfit: "chef-coat" },
  cone: { shirt: "sky", skin: "peach", hair: "spiky", hairColor: "chestnut", hat: "cone", face: "happy" },
} satisfies Record<string, ChibiLook>;

export function LobbyScene({ joinUrl, snapped, onProgress }: { joinUrl: string; snapped: boolean; onProgress: (t: number) => void }) {
  const aspect = useAspect();
  const at = (px: number, py: number, depth = 0) => fromRef(px, py, depth, aspect);
  const islandPos = useMemo(() => fromRef(330, 548, 0, aspect), [aspect]);
  const chaos = useMemo(() => ({ position: fromRef(876, 292, 0, aspect), quaternion: chaosQuaternion(), scale: 1.28 }), [aspect]);
  const tooter = islandPos.clone().add(new THREE.Vector3(2.5, DECK_TOP, 0.4));
  const tootCloud = tooter.clone().addScaledVector(RIGHT, 3.3).addScaledVector(UP, 1.55);

  return (
    <>
      <StageCamera />
      <SkyClouds aspect={aspect} />
      <Island position={islandPos} />
      <Chibi look={LOOKS.tooter} pose="toot" facing={-1} position={tooter.toArray()} height={4.3} autoFace />
      <FxCard kind="toot" position={tootCloud} height={3.9} phase={0.4} />

      <QrSlab url={joinUrl} snapped={snapped} chaos={chaos} onProgress={onProgress} />
      <Chibi look={LOOKS.crown} pose="cling" facing={1} position={at(590, 345, 2).toArray()} height={4.2} shadow={false} phase={1.1} />
      <Chibi look={LOOKS.beanie} pose="cling" facing={1} position={at(770, 492, 9).toArray()} height={4.2} shadow={false} phase={0.3} />
      <FxCard kind="burst" position={at(1030, 418, 9)} height={4.6} roll={0.1} />
      <FxCard kind="speed" position={at(1128, 392, 10)} height={1.3} roll={0.42} phase={0.5} />
      <Chibi look={LOOKS.chef} pose="yeet" facing={1} position={at(1150, 482, 11).toArray()} height={4.2} roll={-0.5} shadow={false} autoFace phase={0.8} />
      <FxCard kind="speed" position={at(1140, 318, 10)} height={1.4} roll={0.5} />
      <Chibi look={LOOKS.cone} pose="yeet" facing={1} position={at(1212, 330, 11).toArray()} height={4.2} roll={-1.05} shadow={false} phase={2.2} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Chibi studio
// ---------------------------------------------------------------------------

function Platform({ position }: { position: THREE.Vector3 }) {
  const built = useMemo(() => {
    const parts = [
      part(new THREE.CylinderGeometry(7.6, 7.4, 0.8, 40), "#4CC765", [0, -0.4, 0]),
      part(new THREE.CylinderGeometry(7.3, 6.4, 1.3, 40), "#8E5B3A", [0, -1.45, 0]),
      part(new THREE.CylinderGeometry(6.9, 6.9, 0.25, 40), "#B8742F", [0, 0.12, 0]),
    ];
    const bump = new THREE.SphereGeometry(0.36, 7, 2, 0, Math.PI * 2, 0, Math.PI / 2);
    bump.scale(1, 0.55, 1);
    const lip: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 44; i++) {
      const a = (i / 44) * Math.PI * 2;
      lip.push(part(bump.clone(), "#4CC765", [Math.cos(a) * 7.25, -0.02, Math.sin(a) * 7.25]));
    }
    const body = merge([...parts, ...lip]);
    const hull = hullGeometry(merge(parts));
    const deck = toTexture(paintDeck());
    const rug = toTexture(paintRug());
    return {
      body,
      hull,
      toon: makeToonMaterial(),
      ink: makeOutlineMaterial(2.4),
      deck: new THREE.MeshBasicMaterial({ map: deck }),
      rug: new THREE.MeshBasicMaterial({ map: rug, alphaTest: 0.5, alphaToCoverage: true }),
    };
  }, []);
  useEffect(
    () => () => {
      built.body.dispose();
      built.hull.dispose();
      built.toon.dispose();
      built.ink.dispose();
      built.deck.map?.dispose();
      built.deck.dispose();
      built.rug.map?.dispose();
      built.rug.dispose();
    },
    [built],
  );
  return (
    <group position={position}>
      <mesh geometry={built.body} material={built.toon} />
      <mesh geometry={built.hull} material={built.ink} />
      <mesh material={built.deck} position={[0, 0.252, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[6.9, 40]} />
      </mesh>
      <mesh material={built.rug} position={[0.6, 0.262, 1.2]} rotation={[-Math.PI / 2, 0, 0.5]}>
        <planeGeometry args={[4.6, 5.9]} />
      </mesh>
    </group>
  );
}

const LINEUP: Array<{ look: ChibiLook; pose: ChibiPose; x: number; z: number; facing: 1 | -1 }> = [
  { look: { shirt: "coral", skin: "peach", hair: "tuft", hairColor: "ink", hat: "crown", face: "happy" }, pose: "idle", x: -4.6, z: -1.2, facing: 1 },
  { look: { shirt: "sky", skin: "caramel", hair: "bob", hairColor: "chestnut", hat: "beanie", face: "idle" }, pose: "idle", x: -2.6, z: -3.6, facing: 1 },
  { look: { shirt: "coral", skin: "porcelain", hair: "tuft", hairColor: "auburn", hat: "chef", face: "shocked", outfit: "chef-coat" }, pose: "idle", x: 0.2, z: -4.8, facing: -1 },
  { look: { shirt: "mint", skin: "honey", hair: "spiky", hairColor: "auburn", hat: "cone", face: "happy" }, pose: "jump", x: 3.0, z: -4.2, facing: -1 },
  { look: { shirt: "berry", skin: "cocoa", hair: "curly", hairColor: "ink", hat: "sunglasses", face: "mischievous" }, pose: "idle", x: 4.6, z: -1.6, facing: -1 },
  { look: { shirt: "sunbeam", skin: "umber", hair: "bun", hairColor: "bubblegum", hat: "party", face: "happy" }, pose: "idle", x: -1.2, z: 4.6, facing: 1 },
  { look: { shirt: "tangerine", skin: "porcelain", hair: "bob", hairColor: "silver", hat: "cat-ears", face: "mischievous" }, pose: "idle", x: -5.6, z: 0.2, facing: 1 },
];

export const LINEUP_HATS: readonly ToyHatId[] = LINEUP.map((l) => l.look.hat);

export function StudioScene({ look, pose, facing }: { look: ChibiLook; pose: ChibiPose; facing: 1 | -1 }) {
  const aspect = useAspect();
  const center = useMemo(() => fromRef(470, 520, 0, aspect), [aspect]);
  return (
    <>
      <StageCamera />
      <SkyClouds aspect={aspect} />
      <Platform position={center} />
      {LINEUP.map((c, i) => (
        <Chibi
          key={c.look.hat}
          look={c.look}
          pose={c.pose}
          facing={c.facing}
          position={center.clone().add(new THREE.Vector3(c.x, 0.28, c.z)).toArray()}
          height={3.6}
          travel
          phase={i * 0.7}
          cellPx={240}
        />
      ))}
      <Chibi
        look={look}
        pose={pose}
        facing={facing}
        position={center.clone().add(new THREE.Vector3(2.9, 0.28, 2.9)).toArray()}
        height={6.6}
        travel
        cellPx={420}
      />
    </>
  );
}
