/** The TV page ↔ 3D lobby scene contract (kept free of three.js so the page bundle stays small). */
import type { MutableRefObject } from "react";
import type { LobbyEmoteKind, LobbyPlayer } from "@rewind-rumble/protocol";
import type { ArcadeSfxName } from "@rewind-rumble/design-system";
import type { QrMorphState } from "../../lib/lobbyMath";

export interface LobbySceneHandle {
  move(memberId: string, x: number, y: number): void;
  jump(memberId: string): void;
  emote(memberId: string, kind: LobbyEmoteKind): void;
  /** Parachute every bobblehead gently back above the deck. */
  unstickAll(): void;
  /** Launch everyone on or near the QR slab; returns how many were launched. */
  yeet(): number;
}

export interface LobbySceneProps {
  /** Avatars to spawn (hat swaps already merged in). */
  players: LobbyPlayer[];
  joinUrl: string;
  year: number;
  qrSnapped: boolean;
  /** Hide the floating slab (and its collider) while an act card owns the TV; a GM snap still shows it. */
  qrTucked: boolean;
  handleRef: MutableRefObject<LobbySceneHandle | null>;
  /** Member ids currently riding the QR slab (reported when the set changes). */
  onRiders: (memberIds: string[]) => void;
  onMorph: (state: QrMorphState) => void;
  /** Physics + first frame are up. */
  onReady: () => void;
  /** Scene-originated sounds (boing, whoosh, honk…); the page applies TV mute. */
  onSfx: (name: ArcadeSfxName) => void;
}
