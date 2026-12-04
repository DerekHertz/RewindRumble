/**
 * D-29: keeps the TV's name badges from piling up. Once a frame it projects every badge's natural spot (just over
 * its chibi's head), runs the pure `layoutBadges` pass and eases each badge toward its offset through CSS
 * `translate`, clear of the TV's HTML panels (act card, header, scoreboard, dock: re-read twice a second). Slots are
 * sticky: a badge moves only when its slot is really blocked, and drifts home after its spot has stayed clear for a
 * moment (`layoutBadges`). No React state and no per-frame layout reads (sizes come from each badge's
 * ResizeObserver); under reduced motion the badges snap to the same slots instead of gliding. The pass's cost is published as `window.__rrLobby.badgeMs`.
 */
import { useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { easeOffset, layoutBadges, type BadgeBox, type Offset, type Rect } from "./badgeLayout";
import { BADGE_Y, type AvatarRegistry } from "./LobbyChibi";
import { useLobbyStill } from "./motion";

/** Glide rate (1/s) toward a new badge spot. */
const GLIDE = 14;
/** The TV's HTML panels a badge must not hide under. */
const PANELS = ".rr-tv-card, .rr-tv-act-zone > *, .rr-tv-dock, .rr-tv-soundbar, .rr-tv-toast";
/** How often the panels' rects are re-read (ms): they only move on act / step changes. */
const PANEL_MS = 500;

/** The visible TV panels' rects, relative to the canvas. */
function readPanels(canvas: HTMLElement): Rect[] {
  const root = canvas.closest(".rr-tv") ?? document;
  const c = canvas.getBoundingClientRect();
  const out: Rect[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(PANELS)) {
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    out.push({ x0: r.left - c.left, y0: r.top - c.top, x1: r.right - c.left, y1: r.bottom - c.top });
  }
  return out;
}

export interface BadgeDebug {
  /** Smoothed per-frame cost of the declutter pass (ms) and its worst frame. */
  badgeMs?: number;
  badgeMaxMs?: number;
  /** How many TV panels the pass keeps badges out from. */
  badgePanels?: number;
}

export function BadgeDeclutter({ registry, debug }: { registry: AvatarRegistry; debug: BadgeDebug }) {
  const still = useLobbyStill();
  const canvas = useThree((st) => st.gl.domElement);
  const s = useMemo(() => ({ prev: new Map<string, Offset>(), since: new Map<string, number>(), boxes: [] as BadgeBox[], at: new THREE.Vector3(), ms: 0, max: 0, frames: 0, panels: [] as Rect[], panelsAt: -Infinity }), []);
  useFrame(({ camera, size }, delta) => {
    const t0 = performance.now();
    const boxes = s.boxes;
    boxes.length = 0;
    for (const a of registry.values()) {
      const b = a.badge;
      const anchor = a.anchor();
      if (!b.el || !anchor || b.w === 0) continue;
      anchor.getWorldPosition(s.at);
      s.at.y += BADGE_Y;
      s.at.project(camera);
      boxes.push({ id: a.id, x: ((s.at.x + 1) / 2) * size.width, y: ((1 - s.at.y) / 2) * size.height, w: b.w, h: b.h });
    }
    if (boxes.length === 0) return;
    if (t0 - s.panelsAt > PANEL_MS) {
      s.panelsAt = t0;
      s.panels = readPanels(canvas);
      debug.badgePanels = s.panels.length;
    }
    const target = layoutBadges(boxes, size.width, size.height, s.prev, s.panels, { now: t0, since: s.since });
    s.prev = target;
    const k = still ? 1 : 1 - Math.exp(-delta * GLIDE);
    for (const a of registry.values()) {
      const b = a.badge;
      const to = target.get(a.id);
      if (!b.el || !to) continue;
      if (easeOffset(b.off, to, k)) b.el.style.translate = b.off.dx === 0 && b.off.dy === 0 ? "" : `${b.off.dx.toFixed(1)}px ${b.off.dy.toFixed(1)}px`;
    }
    const ms = performance.now() - t0;
    s.ms = s.frames++ === 0 ? ms : s.ms * 0.95 + ms * 0.05;
    s.max = Math.max(s.max, ms);
    debug.badgeMs = +s.ms.toFixed(3);
    debug.badgeMaxMs = +s.max.toFixed(3);
  });
  return null;
}
