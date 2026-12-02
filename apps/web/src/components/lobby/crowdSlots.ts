/**
 * Pure bookkeeping for the lobby's batched chibi crowd: how many texture-array layers / instances to
 * allocate for a room, and which layer each player's atlas lives in.
 */

/** Layers and instances grow in blocks of this size (8 roster seats; guests join in batches). */
export const CROWD_BLOCK = 8;

/** Instance + atlas-layer capacity for `players` chibis: always at least one block, rounded up to a block. */
export function crowdCapacity(players: number): number {
  return Math.max(CROWD_BLOCK, Math.ceil(players / CROWD_BLOCK) * CROWD_BLOCK);
}

/** Stable id → layer assignment with reuse of freed layers (lowest free layer first). */
export class LayerSlots {
  private readonly byId = new Map<string, number>();
  private readonly free: number[];

  constructor(readonly capacity: number) {
    this.free = Array.from({ length: capacity }, (_, i) => capacity - 1 - i);
  }

  /** The layer already held by `id`, or a newly claimed one; null when every layer is taken. */
  claim(id: string): number | null {
    const held = this.byId.get(id);
    if (held !== undefined) return held;
    const layer = this.free.pop();
    if (layer === undefined) return null;
    this.byId.set(id, layer);
    return layer;
  }

  /** Releases every layer whose id fails `keep`; returns the released ids. */
  sweep(keep: (id: string) => boolean): string[] {
    const released: string[] = [];
    for (const [id, layer] of this.byId) {
      if (keep(id)) continue;
      this.byId.delete(id);
      this.free.push(layer);
      released.push(id);
    }
    if (released.length > 0) this.free.sort((a, b) => b - a);
    return released;
  }

  get size(): number {
    return this.byId.size;
  }
}
