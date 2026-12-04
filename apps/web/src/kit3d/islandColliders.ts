/**
 * The island's fixed Rapier colliders, as the exact `<CuboidCollider>` props `IslandBody` (LobbyScene) renders.
 * One source for the shapes, their grip and how that grip combines: the Rapier tests (`sofaSnag.test.ts`) build
 * their world from this same list, so a change here changes both the game and what the tests step.
 */
import { CoefficientCombineRule, interactionGroups, type RapierContext, type RapierRigidBody } from "@react-three/rapier";
import { BASE_DECK, DECK_TOP, LOBBY_COLLIDERS, lobbyColliders, type Cuboid, type DeckLayout } from "./Island";
import { CHIBI_RADIUS, type Ledge } from "../components/lobby/layout";

/** One `<CuboidCollider>`'s props. `IslandBody` spreads them as they are; the tests apply every one of them. */
export interface IslandCollider {
  readonly args: [number, number, number];
  readonly position: [number, number, number];
  readonly friction: number;
  readonly frictionCombineRule: CoefficientCombineRule;
  readonly collisionGroups: number;
}

/** Rapier's 16 collision groups. Masks are kept unsigned (`>>> 0`), as Rapier reads them back. */
const ALL_GROUPS = Array.from({ length: 16 }, (_, g) => g);
/** The group only the slick skins belong to. */
const SKIN_GROUP = 1;
/** Rapier's default: member of every group, collides with every group. The deck, posts, furniture blocks, ledge. */
export const SOLID_GROUPS = interactionGroups(ALL_GROUPS) >>> 0;
/** The skins: members of `SKIN_GROUP` alone, still colliding with every group (chibis, props: all default). */
export const SKIN_GROUPS = interactionGroups(SKIN_GROUP, ALL_GROUPS) >>> 0;
/**
 * The ground queries' filter (`groundGap`, `supportGap`): they hit every group but `SKIN_GROUP`. A skin is a 2 cm sliver beside a block,
 * not ground: a chibi resting on a rim with its centre past the edge must read the deck under it, as on master,
 * not the skin's top 5 cm under the tabletop (issue #68: that flipped the grounded check and lifted the shadow).
 */
export const GROUND_RAY_GROUPS = interactionGroups(ALL_GROUPS, ALL_GROUPS.filter((g) => g !== SKIN_GROUP)) >>> 0;

/** Grip of the deck and the furniture blocks: chibis and props stop and stand there. */
export const FURNITURE_GRIP = 0.8;
/** The cloud ledge is soft: no friction to cling to, its top is the crown chibis bounce on. */
export const LEDGE_GRIP = 0.2;

/** Thickness of a furniture side's slick skin, where nothing stands close across the side. */
export const SKIN_THICK = 0.02;
/**
 * How far below a block's top its skins end. A chibi resting on the rim with its centre past the edge sits on the
 * block's corner, its curve dipping over the skin by at most `SKIN_THICK` × 0.75 (μ 0.75 holds it up to 37°).
 * Ending the skins 5 cm down keeps them out of reach of anything standing or landing on a top, so every top
 * behaves exactly as on master (PR #66 re-check). It stays well short of the 13 cm at which a chibi hopping up a
 * side, held a skin's thickness off it, could press its flank into the grippy band above the skin.
 */
export const SKIN_TOP_GAP = 0.05;

/**
 * The props for a box [x, y, z, hx, hy, hz] with `friction`, combined with the other body's by `rule`, in
 * collision `groups`.
 */
export function cuboidCollider(
  [x, y, z, hx, hy, hz]: Cuboid,
  friction: number,
  rule: CoefficientCombineRule = CoefficientCombineRule.Average,
  groups: number = SOLID_GROUPS,
): IslandCollider {
  return { args: [hx, hy, hz], position: [x, y, z], friction, frictionCombineRule: rule, collisionGroups: groups };
}

/** [centre, half-extent] of `box` along axis `k` (0 x, 1 y, 2 z). */
const span = (box: Cuboid, k: number) => [box[k]!, box[k + 3]!] as const;
const overlaps = (a: Cuboid, b: Cuboid, k: number) => Math.abs(span(a, k)[0] - span(b, k)[0]) < span(a, k)[1] + span(b, k)[1];

/** A skin thinner than this is left off rather than thickened: that face keeps master's grippy side. */
export const SKIN_MIN = 0.001;

/**
 * How thick a skin on `box`'s side facing `sign` along horizontal axis `k` may be: `SKIN_THICK`, or less where
 * that side looks across a gap to another block, straight or corner to corner, so the skins on both sides take
 * at most half the room a chibi (0.84 across) has to spare there. A skin thickens its block by its thickness at
 * most, so the gap always keeps the capsule's width (issue #68). Between the sofa's front and the coffee table a
 * chibi has just 1 cm to spare, and full skins would wedge it on top of them instead of letting it drop to the
 * deck. Below `SKIN_MIN` (a gap with 4 mm or less to spare, or one already too narrow for a chibi) the side
 * gets no skin.
 */
function skinThickness(box: Cuboid, k: 0 | 2, sign: 1 | -1, blocks: readonly Cuboid[]): number {
  const face = box[k] + sign * box[k + 3]!;
  const other = k === 0 ? 2 : 0;
  let gap = Infinity;
  for (const o of blocks) {
    if (o === box || !overlaps(box, o, 1)) continue;
    // A block reaching back past this face is beside the skin, not in front of it: the skin brings it no nearer.
    const ahead = sign * (o[k] - sign * o[k + 3]! - face);
    if (ahead < 0) continue;
    const aside = Math.max(0, Math.abs(o[other] - box[other]) - o[other + 3]! - box[other + 3]!);
    gap = Math.min(gap, Math.hypot(ahead, aside));
  }
  return Math.min(SKIN_THICK, (gap - 2 * CHIBI_RADIUS) / 4);
}

/**
 * Frictionless skins (Min combine: nothing touching them clings) flush against a block's four sides (less any
 * side `skinThickness` leaves bare), from its bottom to `SKIN_TOP_GAP` below its top. A chibi pressed against a side touches only the skin, so it slides
 * along the side and can jump up it. With grippy sides a chibi that a toot knocked behind the sofa was pinned to
 * the back rest whatever the player pressed (issue #63). The block itself stays exactly as on master.
 */
export function slickSkins(box: Cuboid, blocks: readonly Cuboid[] = [box]): IslandCollider[] {
  const [x, y, z, hx, hy, hz] = box;
  const sy = y - SKIN_TOP_GAP / 2;
  const shy = hy - SKIN_TOP_GAP / 2;
  const sides = [
    [0, -1],
    [0, 1],
    [2, -1],
    [2, 1],
  ] as const;
  return sides.flatMap(([k, sign]) => {
    const thick = skinThickness(box, k, sign, blocks);
    if (thick < SKIN_MIN) return [];
    const half = thick / 2;
    const skin: Cuboid =
      k === 0 ? [x + sign * (hx + half), sy, z, half, shy, hz] : [x, sy, z + sign * (hz + half), hx, shy, half];
    return [cuboidCollider(skin, 0, CoefficientCombineRule.Min, SKIN_GROUPS)];
  });
}

/** The base-tier lobby furniture (sofa and coffee table): each block exactly as on master, as grippy as the deck. */
export const LOBBY_FURNITURE_BODIES: readonly IslandCollider[] = LOBBY_COLLIDERS.map((box) => cuboidCollider(box, FURNITURE_GRIP));
/** The lobby furniture blocks on `deck`'s tier (#96: the living room rides `deck.room`). */
export function lobbyFurnitureBodies(deck: DeckLayout): readonly IslandCollider[] {
  const boxes = lobbyColliders(deck);
  return boxes === LOBBY_COLLIDERS ? LOBBY_FURNITURE_BODIES : boxes.map((box) => cuboidCollider(box, FURNITURE_GRIP));
}
/**
 * What a chibi walks between in `deck`'s lobby: the furniture blocks and the deck tier's bunting posts (every base
 * collider standing up from the deck, so never the deck slab under them).
 */
export function lobbyObstacles(deck: DeckLayout): Cuboid[] {
  return [...lobbyColliders(deck), ...deck.baseColliders.filter(([, y, , , hy]) => y + hy > DECK_TOP + 0.01)];
}
/** The furniture's `slickSkins` on `deck`, sized against the furniture and that tier's posts. */
export function lobbyFurnitureSkins(deck: DeckLayout): IslandCollider[] {
  const obstacles = lobbyObstacles(deck);
  return lobbyColliders(deck).flatMap((box) => slickSkins(box, obstacles));
}
/** The base deck's furniture skins. */
export const LOBBY_FURNITURE_SKINS: readonly IslandCollider[] = lobbyFurnitureSkins(BASE_DECK);

/** Every collider of the island's fixed body: the deck and posts, the lobby furniture (lobby only), the cloud ledge. */
export function islandColliders(lobby: boolean, deck: DeckLayout, ledge: Ledge): IslandCollider[] {
  return [
    ...deck.baseColliders.map((box) => cuboidCollider(box, FURNITURE_GRIP)),
    ...(lobby ? [...lobbyFurnitureBodies(deck), ...lobbyFurnitureSkins(deck)] : []),
    cuboidCollider([ledge.x, ledge.top - ledge.hy, ledge.z, ledge.hx, ledge.hy, ledge.hz], LEDGE_GRIP),
  ];
}

/** A downward `Ray` (`new rapier.Ray(origin, { x: 0, y: -1, z: 0 })`) the caller reuses every frame. */
type DownRay = InstanceType<RapierContext["rapier"]["Ray"]>;
/** How far over the feet `groundGap`'s ray starts: its `max` is measured from there. */
const RAY_LIFT = 0.2;

/**
 * How far below `body`'s feet the ground is, out to `max` (null: nothing there). Master's (476c865) centre ray,
 * only blind to the skins (`GROUND_RAY_GROUPS`) and the body itself: `LobbyChibi` casts it for the contact
 * shadow's height (`runtime.groundY`), the airborne pose and master's ground rules (`rayGrounded`,
 * `JUMP_RESET_REACH`); the Rapier tests cast the same one. A chibi resting on a rim with its centre past the edge
 * reads the deck under it here: `feetOnTop` is what still holds it up.
 */
export function groundGap(world: RapierContext["world"], ray: DownRay, body: RapierRigidBody, max: number): number | null {
  const p = body.translation();
  ray.origin = { x: p.x, y: p.y + RAY_LIFT, z: p.z };
  const hit = world.castRay(ray, max, true, undefined, GROUND_RAY_GROUPS, undefined, body);
  return hit ? hit.timeOfImpact - RAY_LIFT : null;
}

/** Master's grounded rule: the feet within this of what the centre ray (`groundGap`) finds. */
export const GROUNDED_GAP = 0.12;
/** Master's grounded rule on `groundGap`'s reading: the timing of the cloud bounce, the landing squash and the jump pad. */
export const rayGrounded = (gap: number | null): boolean => gap !== null && gap < GROUNDED_GAP;
/**
 * Master's jump reset: a press gives the air budget back when `groundGap(..., JUMP_RESET_REACH)` hits (the ray
 * starts 0.2 over the feet, so a top up to 0.25 under them), so a tap a frame before touchdown is a ground jump.
 */
export const JUMP_RESET_REACH = 0.45;
/** Whether `groundGap`'s reading `gap` is within master's jump-reset reach (what `groundGap(..., JUMP_RESET_REACH)` hits). */
export const rayInReach = (gap: number | null): boolean => gap !== null && gap + RAY_LIFT <= JUMP_RESET_REACH;

/** The ball `supportGap` casts (`new rapier.Ball(SUPPORT_BALL_RADIUS)`), made once by the caller. */
type SupportBall = InstanceType<RapierContext["rapier"]["Ball"]>;
/**
 * A little narrower than the chibi's capsule: it finds whatever the capsule's round bottom rests on, a rim
 * included, yet a block (or skin) the capsule only presses against from the side stays `CHIBI_RADIUS` minus this
 * away from it, so never counts.
 */
export const SUPPORT_BALL_RADIUS = 0.9 * CHIBI_RADIUS;
const NO_TURN = { x: 0, y: 0, z: 0, w: 1 };
const DOWN = { x: 0, y: -1, z: 0 };

/**
 * How far below `body`'s feet the ground that would hold it is, out to `max` (null: nothing there). A ball cast
 * down from the capsule's lower sphere, so a chibi standing on the coffee table's rim with its centre just past
 * the edge finds the tabletop (the centre ray misses it and reads the deck a unit down). `feetOnTop` reads it. Like
 * `groundGap` it skips the skins and the body itself.
 */
export function supportGap(world: RapierContext["world"], ball: SupportBall, body: RapierRigidBody, max: number): number | null {
  const p = body.translation();
  const above = CHIBI_RADIUS - SUPPORT_BALL_RADIUS; // the ball's bottom over the feet
  const from = { x: p.x, y: p.y + CHIBI_RADIUS, z: p.z };
  const hit = world.castShape(from, NO_TURN, DOWN, ball, 0, max + above, true, undefined, GROUND_RAY_GROUPS, undefined, body);
  return hit ? hit.time_of_impact - above : null;
}

/**
 * Feet this close to what `supportGap` finds are touching it. A resting capsule reads about 0 (Rapier lets it sink
 * a millimetre), on the coffee table's rim too: wherever a walk leaves a chibi resting there, its round bottom
 * sits a degree or two past the edge, and the ball reads -1 mm. A faller covers more than this in a frame, so it
 * only ever reads true at contact.
 */
export const SUPPORT_CONTACT = 0.01;

/**
 * The rim fallback: `body`'s feet touch a top (`supportGap` within `SUPPORT_CONTACT`; never a skin), whatever its
 * speed. `isGrounded` and `jumpResets` consult it only where the centre ray finds no top within master's reach
 * (`rayInReach`): a chibi on a rim with its centre past the edge, where the ray reads the deck below. The ball's
 * inset leaves out a block the capsule only presses against from the side, or an edge it grazes more than 64°
 * from straight under it.
 */
export function feetOnTop(world: RapierContext["world"], ball: SupportBall, body: RapierRigidBody): boolean {
  return supportGap(world, ball, body, SUPPORT_CONTACT) !== null;
}

/**
 * `LobbyChibi`'s grounded flag, given this frame's `groundGap(..., 40)`. Wherever the centre ray finds a top within
 * master's reach it is master's rule exactly (`rayGrounded`), so the cloud bounce, the landing squash and the jump
 * pad keep master's timing; only where it finds none (a rim, the ray reading the deck far below) the feet on a
 * top (`feetOnTop`) hold the chibi up.
 */
export function isGrounded(world: RapierContext["world"], ball: SupportBall, body: RapierRigidBody, gap: number | null): boolean {
  return rayInReach(gap) ? rayGrounded(gap) : feetOnTop(world, ball, body);
}

/**
 * Whether a jump press now gives the air budget back (`spendJump`): master's rule (the centre ray finds a top within
 * `JUMP_RESET_REACH`), or, where it finds none, the feet on a top (`feetOnTop`: a rim).
 */
export function jumpResets(world: RapierContext["world"], ray: DownRay, ball: SupportBall, body: RapierRigidBody): boolean {
  return groundGap(world, ray, body, JUMP_RESET_REACH) !== null || feetOnTop(world, ball, body);
}
