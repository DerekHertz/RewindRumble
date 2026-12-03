/**
 * D-26 review fix: the baked set furniture belongs to the scene (`useBakedSet`), not to `StageSet`. Mounts the
 * real `StageSet` under R3F's own reconciler (no WebGL: a stand-in renderer, physics bodies stubbed) and swaps the
 * deck tier mid-act the way `LobbyScene` does, by re-keying the set with `stageSetKey`.
 */
import { act, createRoot, extend, useThree, type ReconcilerRoot } from "@react-three/fiber";
import type { ReactNode } from "react";
import * as THREE from "three";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { deckLayout, type DeckLayout } from "../Island";
import { LOBBY_CUE } from "./cue";
import { newClock, SET_DEFS, type SetDef } from "./defs";
import type { SetBuild } from "./kit";
import { StageSet, stageSetKey, useBakedSet, type StaticSet } from "./StageSet";

// Rapier needs its WASM world; the set's colliders are not what this test is about.
vi.mock("@react-three/rapier", () => ({
  RigidBody: ({ children }: { children?: ReactNode }) => <>{children}</>,
  CuboidCollider: () => null,
  CylinderCollider: () => null,
}));
// Floor and sign paintings draw on a 2D canvas; the texture is all the set needs from them.
vi.mock("./floor", () => ({ paintFloor: () => {}, paintSign: () => ({}) }));
vi.mock("../paintings", () => ({ toTexture: () => new THREE.Texture() }));

beforeAll(() => {
  // `<Canvas>` registers the THREE namespace; a bare root has to. No DOM here: the set only asks for a canvas.
  extend(THREE as unknown as Parameters<typeof extend>[0]);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as { document?: unknown }).document ??= { createElement: () => ({}) };
});

/** Just enough of a WebGLRenderer for R3F to mount a scene graph without a GPU. */
function fakeRenderer(): THREE.WebGLRenderer {
  const noop = () => {};
  return {
    render: noop,
    setPixelRatio: noop,
    getPixelRatio: () => 1,
    setSize: noop,
    dispose: noop,
    forceContextLoss: noop,
    setAnimationLoop: noop,
    renderLists: { dispose: noop },
    shadowMap: { enabled: false, type: 0, needsUpdate: false },
    xr: { enabled: false, isPresenting: false, addEventListener: noop, removeEventListener: noop, setAnimationLoop: noop },
    info: { memory: { geometries: 0, textures: 0 }, render: {} },
    domElement: { style: {}, addEventListener: noop, removeEventListener: noop },
    outputColorSpace: THREE.SRGBColorSpace,
    toneMapping: THREE.NoToneMapping,
  } as unknown as THREE.WebGLRenderer;
}

/** `LobbyScene`'s ownership, in miniature: the scene bakes, the keyed set borrows. */
let graph: THREE.Scene | null = null;

function Scene({ def, build, deck, onBake }: { def: SetDef; build: SetBuild; deck: DeckLayout; onBake: (b: StaticSet) => void }) {
  graph = useThree((s) => s.scene);
  const baked = useBakedSet(build);
  if (baked) onBake(baked);
  return baked ? <StageSet key={stageSetKey(def, deck)} def={def} baked={baked} colliders={[]} markers={[]} cue={LOBBY_CUE} clock={newClock()} deck={deck} /> : null;
}

const disposed = (b: StaticSet) => {
  const seen = { body: false, hull: false, creases: false };
  for (const k of ["body", "hull", "creases"] as const) b[k].addEventListener("dispose", () => void (seen[k] = true));
  return seen;
};

describe("D-26 baked set ownership", () => {
  let root: ReconcilerRoot<HTMLCanvasElement> | null = null;
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
  });

  it("a mid-act deck-tier remount keeps the live bake; a set swap and unmount dispose it (no leak)", async () => {
    const canvas = { style: {}, addEventListener: () => {}, removeEventListener: () => {} } as unknown as HTMLCanvasElement;
    root = createRoot(canvas);
    await root.configure({ gl: fakeRenderer(), frameloop: "never", size: { width: 1280, height: 720, top: 0, left: 0 }, events: undefined });
    const hot = SET_DEFS.act3_hot_seat;
    const hotBuild = hot.build!();
    const bakes: StaticSet[] = [];
    const onBake = (b: StaticSet) => void (bakes.includes(b) || bakes.push(b));

    await act(async () => root!.render(<Scene def={hot} build={hotBuild} deck={deckLayout(1)} onBake={onBake} />));
    expect(bakes).toHaveLength(1);
    const first = bakes[0]!;
    const seen = disposed(first);

    // A 9th guest joins mid-act: the tier grows (1 → 1.12) and the set remounts under a new key.
    await act(async () => root!.render(<Scene def={hot} build={hotBuild} deck={deckLayout(1.12)} onBake={onBake} />));
    expect(bakes).toEqual([first]);
    expect(seen).toEqual({ body: false, hull: false, creases: false });

    // The remounted set really draws the same, still-live bake.
    const drawn: THREE.BufferGeometry[] = [];
    graph!.traverse((o) => void ((o as THREE.Mesh).geometry && drawn.push((o as THREE.Mesh).geometry)));
    expect(drawn).toContain(first.body);
    expect(drawn).toContain(first.hull);

    // The next act swaps the build: the old bake is freed, the new one is live.
    const vault = SET_DEFS.act4_save_2026;
    await act(async () => root!.render(<Scene def={vault} build={vault.build!()} deck={deckLayout(1.12)} onBake={onBake} />));
    expect(seen).toEqual({ body: true, hull: true, creases: true });
    expect(bakes).toHaveLength(2);
    const second = disposed(bakes[1]!);

    await act(async () => root!.unmount());
    root = null;
    expect(second).toEqual({ body: true, hull: true, creases: true });
  });
});
