import { act, createRoot, type ReconcilerRoot } from "@react-three/fiber";
import type * as THREE from "three";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useOrderDeadline } from "./useOrderClock";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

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
  } as unknown as THREE.WebGLRenderer;
}

let seen: (number | null)[] = [];
function Probe({ id, ms }: { id?: string; ms?: number }) {
  seen.push(useOrderDeadline(id, ms));
  return null;
}

describe("useOrderDeadline", () => {
  let root: ReconcilerRoot<HTMLCanvasElement> | null = null;
  const show = async (props: { id?: string; ms?: number }) => {
    await act(async () => root!.render(<Probe {...props} />));
    return seen.at(-1);
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(0);
    seen = [];
    const canvas = { style: {}, addEventListener: () => {}, removeEventListener: () => {} } as unknown as HTMLCanvasElement;
    root = createRoot(canvas);
    await root.configure({ gl: fakeRenderer(), frameloop: "never", size: { width: 1, height: 1, top: 0, left: 0 }, events: undefined });
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    vi.useRealTimers();
  });

  it("keeps one order's deadline across re-renders until a frame or a new order arrives", async () => {
    expect(await show({ id: "o1", ms: 3000 })).toBe(3000);

    vi.setSystemTime(900);
    expect(await show({ id: "o1", ms: 3000 })).toBe(3000);
    vi.setSystemTime(1400);
    expect(await show({ id: "o1", ms: 3000 })).toBe(3000);
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(new Set(seen)).toEqual(new Set([3000]));

    expect(await show({ id: "o1", ms: 2000 })).toBe(3400);
    vi.setSystemTime(2000);
    expect(await show({ id: "o1", ms: 2000 })).toBe(3400);

    expect(await show({ id: "o2", ms: 2000 })).toBe(4000);
    vi.setSystemTime(2500);
    expect(await show({ id: "o2", ms: 2000 })).toBe(4000);

    expect(await show({})).toBeNull();
    expect(await show({ id: "o2", ms: 2000 })).toBe(4500);
  });
});
