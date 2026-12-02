import type { ChibiLook } from "../look";

export interface ChibiPreviewProps {
  look: ChibiLook;
  /** Cropped selfie (see `cropSelfie`); null shows the illustrated face. */
  selfie: CanvasImageSource | null;
  /** Changes whenever the player customises something: the chibi hops. */
  bounceKey: number;
  onTap?: () => void;
}
