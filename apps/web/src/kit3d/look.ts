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
  peach: { base: "#FBCDA6", shade: "#E5A27D", light: "#FFE4CC" },
  honey: { base: "#E9AD7D", shade: "#C9845A", light: "#F6CCA6" },
  caramel: { base: "#C98756", shade: "#A0633B", light: "#E0A779" },
  cocoa: { base: "#93603D", shade: "#6E4329", light: "#B27E58" },
  umber: { base: "#64412C", shade: "#472C1D", light: "#84593F" },
};

export const HAIR_COLORS: Record<HairColorId, Tone> = {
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
export const HAIR_STYLE_IDS: readonly HairStyleId[] = ["tuft", "bob", "bun", "curly", "spiky", "bald"];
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
    skin: avatar.skinTone ?? SKIN_TONE_IDS[h % SKIN_TONE_IDS.length]!,
    // Bald is a choice, never a surprise default.
    hair: avatar.hairStyle ?? HAIR_STYLE_IDS[(h >>> 8) % (HAIR_STYLE_IDS.length - 1)]!,
    hairColor: avatar.hairColor ?? HAIR_COLOR_IDS[(h >>> 16) % 4]!,
    face: "happy",
  };
}

/** Some poses read best with a matching face; the lobby opts in, the studio keeps the chosen face. */
export const POSE_FACE: Partial<Record<ChibiPose, ChibiFace>> = { toot: "mischievous", yeet: "shocked" };
