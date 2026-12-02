/** Bakes every pose frame of one chibi look into a single atlas canvas (one texture, one draw call). */
import { POSE_FACE, type ChibiFace, type ChibiLook, type ChibiPose } from "../look";
import { CELL_UNITS_H, CELL_UNITS_W, drawChibi, FRAME_IDS, FRAME_RIGS, type FrameId } from "./drawChibi";

export const ATLAS_COLS = 4;
export const ATLAS_ROWS = 3;

const FRAME_POSE: Record<FrameId, ChibiPose> = {
  idle: "idle",
  blink: "idle",
  run0: "run",
  run1: "run",
  run2: "run",
  run3: "run",
  jump: "jump",
  toot0: "toot",
  toot1: "toot",
  yeet: "yeet",
  cling0: "cling",
  cling1: "cling",
};

export function frameIndex(id: FrameId): number {
  return FRAME_IDS.indexOf(id);
}

/** UV offset (bottom-left origin, flipY texture) of an atlas cell. */
export function frameUv(index: number): [number, number] {
  const col = index % ATLAS_COLS;
  const row = Math.floor(index / ATLAS_COLS);
  return [col / ATLAS_COLS, 1 - (row + 1) / ATLAS_ROWS];
}

export function faceFor(look: ChibiLook, frame: FrameId, autoFace: boolean): ChibiFace {
  if (!autoFace) return look.face;
  return POSE_FACE[FRAME_POSE[frame]] ?? look.face;
}

export function bakeChibiAtlas(look: ChibiLook, cellPx: number, autoFace: boolean, selfie: CanvasImageSource | null = null): HTMLCanvasElement {
  const scale = cellPx / CELL_UNITS_W;
  const cellH = Math.round(CELL_UNITS_H * scale);
  const canvas = document.createElement("canvas");
  canvas.width = cellPx * ATLAS_COLS;
  canvas.height = cellH * ATLAS_ROWS;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas unavailable");
  FRAME_IDS.forEach((id, i) => {
    const col = i % ATLAS_COLS;
    const row = Math.floor(i / ATLAS_COLS);
    ctx.save();
    ctx.translate(col * cellPx, row * cellH);
    ctx.beginPath();
    ctx.rect(0, 0, cellPx, cellH);
    ctx.clip();
    ctx.scale(scale, scale);
    drawChibi(ctx, look, FRAME_RIGS[id], faceFor(look, id, autoFace), selfie);
    ctx.restore();
  });
  return canvas;
}

export function lookKey(look: ChibiLook): string {
  return `${look.shirt}|${look.skin}|${look.hair}|${look.hairColor}|${look.hat}|${look.face}|${look.outfit ?? "tee"}`;
}
