// Side-effect-free steering for the journeys' walking bots (#121): the lobby's cloud-ledge run-up and the Finale's
// shutter-pad presser. Both cross the deck's east lip, where any chibi a walker shoves toward the brink plants its
// feet (components/lobby/footing.ts) and becomes a wall, so a run-up must pick a lane nothing stands in, by each
// body's real footprint (a beach ball is 0.68 across, not a point).

/** The deck's east lip run-up segment (world x): a walker lines up at `x0`, runs east and jumps before `x1`. */
export const LIP_X0 = 4.0;
export const LIP_X1 = 5.8;

const segDist = (px, pz, ax, az, bx, bz) => {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
};

/**
 * Every body a walker can hit: other chibis (`chibiR`, layout.ts CHIBI_RADIUS) and the set's loose toys, in the
 * `__rrLobby.props` order, each with its own footprint radius (`propRadii`, props.ts footprintRadius).
 */
export function worldBodies({ positions = {}, props = [], selfId, chibiR, propRadii = [] }) {
  const bodies = [];
  for (const [id, p] of Object.entries(positions)) if (id !== selfId && p) bodies.push({ p, r: chibiR, kind: "chibi" });
  props.forEach((p, i) => p && bodies.push({ p, r: propRadii[i] ?? 0.7, kind: "toy" }));
  return bodies;
}

/**
 * Run-up lanes (world z) nothing blocks: no body's footprint within `self` + its radius + `margin` of the lane's
 * segment x ∈ [x0, x1]. With `from` (the walker's position), lanes whose straight approach to (x0, z) is clear come
 * first: walking through a bystander shoves it, and a bystander shoved to the brink plants itself in the lane.
 */
export function clearLanes({ bodies, lanes, self, margin = 0.05, x0 = LIP_X0, x1 = LIP_X1, from = null }) {
  const hits = (ax, az, bx, bz) => bodies.filter(({ p, r }) => segDist(p[0], p[2], ax, az, bx, bz) < self + r + margin).map(({ p }) => p.map((v) => +v.toFixed(2)));
  const out = lanes.map((z) => ({ z, blockers: hits(x0, z, x1, z), approach: from ? hits(from[0], from[2], x0, z) : [] }));
  return out.filter((l) => l.blockers.length === 0).sort((a, b) => (a.approach.length > 0) - (b.approach.length > 0));
}

/**
 * Over the east lip toward `target` (x, z) on a cloud: line up at (x0, lane), run east along the lane, steer for the
 * target once past the lip. The lane is picked from the bodies on the deck when the run-up starts, and re-picked
 * (another lane first) when the walker stalls; a walker that falls off and respawns on the deck runs up again.
 */
export class LipRun {
  constructor({ lanes, target, self, x0 = LIP_X0, x1 = LIP_X1 }) {
    Object.assign(this, { lanes, target, self, x0, x1 });
    this.lane = null;
    this.tried = new Set();
  }

  /** Past the lip (over the gap or on the cloud): head straight for the target. */
  pastLip(p) {
    return p[0] > this.x1 - 0.3;
  }

  goal(p, bodies) {
    if (this.pastLip(p)) return this.target;
    if (this.lane === null) this.pick(p, bodies);
    const aligned = Math.abs(p[2] - this.lane) < 0.45 && p[0] > this.x0 - 0.6;
    return aligned ? [this.target[0], this.lane] : [this.x0, this.lane];
  }

  pick(p, bodies) {
    const fresh = this.lanes.filter((z) => !this.tried.has(z));
    const order = fresh.length ? fresh : this.lanes;
    const clear = clearLanes({ bodies, lanes: order, self: this.self, x0: this.x0, x1: this.x1, from: p });
    this.lane = clear[0]?.z ?? order[0];
    return this.lane;
  }

  /** The walker is stuck: try another lane next. */
  stalled() {
    if (this.lane !== null) this.tried.add(this.lane);
    if (this.tried.size >= this.lanes.length) this.tried.clear();
    this.lane = null;
  }

  /** Jump the gap: on the deck (feet low) inside the lip's last stretch. */
  jump(p) {
    return p[0] > this.x1 - 0.9 && p[0] < this.x1 && p[1] < 0.6;
  }
}

/**
 * The TV's shutter rule (LobbyScene.tsx, Finale): a chibi on the pad's button, or on the cloud right beside it,
 * presses it (`d.shutter.r + 0.35` across, feet between the cloud's crown − 0.3 and the button top + 0.3). `inset`
 * shrinks the radius so a walker that holds still inside it stays inside the TV's own zone.
 */
export const inShutterZone = (p, { shutter, cloudTop }, inset = 0) =>
  !!p && Math.hypot(p[0] - shutter.x, p[2] - shutter.z) < shutter.r + 0.35 - inset && p[1] > cloudTop - 0.3 && p[1] < shutter.top + 0.3;

/** LobbyScene.tsx: one shutter press per 7 s of scene clock. */
export const SHUTTER_COOLDOWN_MS = 7_000;
/**
 * The latest moment a second press can count: the full cooldown after the first press, plus room for a walker
 * that bounced off the cloud to respawn, run up and hop back on (and for a scene clock that runs slow, its dt
 * capped at 0.1 s per frame).
 */
export const secondPressDeadline = (firstAt) => firstAt + SHUTTER_COOLDOWN_MS + 18_000;

/**
 * One bot's closed-loop, crowd-aware stick (the D-22 rider and shutter presser): heads for the goal, is pushed off
 * chibis within 1.5 and slides past the ones ahead (a reveal scatter leaves a pile a straight run can't shove
 * through), and sidesteps + hops whenever it stalls. While `hold(p)` it lets go of the stick and never escapes:
 * standing still on a pad is the goal, not a stall.
 */
export class Walker {
  constructor({ onStall = () => {} } = {}) {
    this.trail = [];
    this.escape = 0;
    this.side = 1;
    this.onStall = onStall;
    this.held = 0;
  }

  /** `all`: every chibi's position by id; returns `{ move: [sx, sz] | null, jump }` (null = let go of the stick). */
  step(p, all, id, [tx, tz], { hold = false, jump = false } = {}) {
    this.trail.push(p);
    if (hold) {
      this.held++;
      this.escape = 0;
      this.trail = [p];
      return { move: null, jump: false };
    }
    const l = Math.hypot(tx - p[0], tz - p[2]) || 1;
    const dx = (tx - p[0]) / l;
    const dz = (tz - p[2]) / l;
    let sx = dx;
    let sz = dz;
    for (const [other, q] of Object.entries(all)) {
      if (other === id || Math.abs(q[1] - p[1]) > 0.9) continue;
      const ox = p[0] - q[0];
      const oz = p[2] - q[2];
      const d = Math.hypot(ox, oz);
      if (d < 1e-3 || d > 1.5) continue;
      const w = (1.5 - d) / 1.5;
      sx += (ox / d) * w * 1.2;
      sz += (oz / d) * w * 1.2;
      const ahead = -(ox * dx + oz * dz) / d;
      if (ahead > 0.2) {
        const s = Math.sign(dx * oz - dz * ox) || 1;
        sx += -dz * s * w * ahead * 1.5;
        sz += dx * s * w * ahead * 1.5;
      }
    }
    let hop = jump;
    const back = this.trail[this.trail.length - 26];
    if (!this.escape && back && Math.hypot(p[0] - back[0], p[2] - back[2]) < 0.25) {
      this.escape = 20;
      this.side = -this.side;
      this.onStall(p);
    }
    if (this.escape) {
      this.escape--;
      sx += -dz * this.side * 1.6;
      sz += dx * this.side * 1.6;
      if (this.escape % 7 === 0) hop = true;
    }
    return { move: [sx, sz], jump: hop };
  }
}
