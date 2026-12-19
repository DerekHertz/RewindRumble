/**
 * The 2.5D kit's character + palette contract. Pure data (no three.js, no DOM) so pages, tests and the
 * Canvas2D illustrator all share one source of truth for what a chibi can look like.
 */
import type { AvatarConfig, ChibiHairColorId, ChibiHairStyleId, ChibiSkinId, ToyColorId, ToyHatId } from "@rewind-rumble/protocol";
import { NEUTRALS, TOY_RAMPS } from "@rewind-rumble/design-system";

export type SkinToneId = ChibiSkinId;
export type HairStyleId = ChibiHairStyleId;
export type HairColorId = ChibiHairColorId;
export type ChibiFace = "idle" | "happy" | "mischievous" | "shocked";
export type ChibiPose = "idle" | "run" | "jump" | "toot" | "yeet" | "cling";
export type ChibiOutfit = "tee" | "chef-coat";

export interface ChibiLook {
  shirt: ToyColorId;
  skin: SkinToneId;
  hair: HairStyleId;
  hairColor: HairColorId;
  hat: ToyHatId;
  face: ChibiFace;
  /** Optional costume swap; defaults to a tee in the shirt colour. */
  outfit?: ChibiOutfit;
}

export interface Tone {
  base: string;
  shade: string;
  light: string;
}

export const INK = NEUTRALS.ink;
export const CREAM = NEUTRALS.paper[100];

export const SKIN_TONES: Record<SkinToneId, Tone> = {
  porcelain: { base: "#FFE3CF", shade: "#F2BFA4", light: "#FFF3EA" },
  ivory: { base: "#FFE1DF", shade: "#ECA7A4", light: "#FFF6F2" },
  peach: { base: "#FBCDA6", shade: "#E5A27D", light: "#FFE4CC" },
  sand: { base: "#EAC59A", shade: "#C08F67", light: "#FFE2C1" },
  honey: { base: "#E9AD7D", shade: "#C9845A", light: "#F6CCA6" },
  golden: { base: "#DBA24D", shade: "#B46A31", light: "#FFD58A" },
  olive: { base: "#BF9965", shade: "#916740", light: "#E7C08B" },
  caramel: { base: "#C98756", shade: "#A0633B", light: "#E0A779" },
  sienna: { base: "#AF6344", shade: "#79392D", light: "#E49367" },
  cocoa: { base: "#93603D", shade: "#6E4329", light: "#B27E58" },
  umber: { base: "#64412C", shade: "#472C1D", light: "#84593F" },
  espresso: { base: "#503036", shade: "#391F24", light: "#90595A" },
};

export const HAIR_COLORS: Record<HairColorId, Tone> = {
  cherry: { base: "#EA3452", shade: "#A41545", light: "#FF8795" },
  cobalt: { base: "#4261EF", shade: "#29329E", light: "#88B7FF" },
  emerald: { base: "#18AC82", shade: "#076558", light: "#79EBC2" },
  lavender: { base: "#B08AFF", shade: "#744EC6", light: "#E3CBFF" },
  ink: { base: "#352B4A", shade: "#211A33", light: "#5A4D73" },
  chestnut: { base: "#6B4128", shade: "#4A2A18", light: "#94603D" },
  auburn: { base: "#B4532E", shade: "#82361C", light: "#DB7A4E" },
  blonde: { base: "#F2C45A", shade: "#C9962F", light: "#FFE29A" },
  silver: { base: "#D6D3E6", shade: "#A8A3C2", light: "#F3F1FA" },
  bubblegum: { base: "#F27DB6", shade: "#C24E87", light: "#FFB3D8" },
};

export function shirtTone(id: ToyColorId): Tone {
  const r = TOY_RAMPS[id];
  return { base: r[500], shade: r[600], light: r[300] };
}

export const PANTS: Tone = { base: "#3B4370", shade: "#272D52", light: "#55609A" };
export const SHOE: Tone = { base: "#2A2540", shade: "#17142A", light: "#4A4466" };

export const SKIN_TONE_IDS = Object.keys(SKIN_TONES) as SkinToneId[];
export const HAIR_COLOR_IDS = Object.keys(HAIR_COLORS) as HairColorId[];
// Persisted avatars may lack these fields. Keep their seed mapping independent of picker order.
const CLASSIC_SKINS = ["porcelain", "peach", "honey", "caramel", "cocoa", "umber"] as const;
const CLASSIC_HAIR = ["tuft", "bob", "bun", "curly", "spiky"] as const;
const CLASSIC_DYES = ["ink", "chestnut", "auburn", "blonde"] as const;
export const HAIR_STYLE_OPTIONS: Record<ChibiHairStyleId, { emoji: string; label: string }> = {
  tuft: { emoji: "🌱", label: "Tuft" },
  bob: { emoji: "💇", label: "Bob" },
  bun: { emoji: "🍡", label: "Top Bun" },
  curly: { emoji: "🌀", label: "Curly" },
  spiky: { emoji: "⚡", label: "Spiky" },
  bald: { emoji: "🥚", label: "Bald" },
  afro: { emoji: "🪩", label: "Big Afro" },
  "space-buns": { emoji: "🛸", label: "Space Buns" },
  braids: { emoji: "🎀", label: "Twin Braids" },
  mullet: { emoji: "🎸", label: "Party Mullet" },
  pompadour: { emoji: "🕺", label: "Elvis Swoop" },
  mohawk: { emoji: "🤘", label: "Punk Mohawk" },
  beehive: { emoji: "🐝", label: "Tall Beehive" },
  combover: { emoji: "💨", label: "Heroic Combover" },
  "drama-bob": { emoji: "💅", label: "Drama Bob" },
  bowl: { emoji: "🥣", label: "Bowl Cut" },
};
export const HAIR_STYLE_IDS = Object.keys(HAIR_STYLE_OPTIONS) as HairStyleId[];
export const FACE_IDS: readonly ChibiFace[] = ["idle", "happy", "mischievous", "shocked"];
export const POSE_IDS: readonly ChibiPose[] = ["idle", "run", "jump", "toot", "yeet", "cling"];
export const HAT_IDS: readonly ToyHatId[] = ["none", "crown", "beanie", "chef", "cone", "sunglasses", "party", "cat-ears"];

export const DEFAULT_LOOK: ChibiLook = {
  shirt: "lavender",
  skin: "peach",
  hair: "tuft",
  hairColor: "ink",
  hat: "none",
  face: "happy",
};

/** Stable 32-bit FNV-1a hash of a string (member ids, names). */
export function hashString(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The look a saved avatar wears; fields an older save never set get a stable default from `seed`. */
export function lookForAvatar(avatar: Pick<AvatarConfig, "bodyColor" | "hat" | "skinTone" | "hairStyle" | "hairColor">, seed: string): ChibiLook {
  const h = hashString(seed);
  return {
    shirt: avatar.bodyColor,
    hat: avatar.hat,
    skin: avatar.skinTone ?? CLASSIC_SKINS[h % CLASSIC_SKINS.length]!,
    // Bald is a choice, never a surprise default.
    hair: avatar.hairStyle ?? CLASSIC_HAIR[(h >>> 8) % CLASSIC_HAIR.length]!,
    hairColor: avatar.hairColor ?? CLASSIC_DYES[(h >>> 16) % CLASSIC_DYES.length]!,
    face: "happy",
  };
}

/** Some poses read best with a matching face; the lobby opts in, the studio keeps the chosen face. */
export const POSE_FACE: Partial<Record<ChibiPose, ChibiFace>> = { toot: "mischievous", yeet: "shocked" };
