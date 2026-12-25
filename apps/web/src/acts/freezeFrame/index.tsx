/**
 * Act 2 — Freeze Frame! The backyard cinema: a family clip plays its lead-in up to `freezeAtSec` and holds
 * there while phones guess what happens next; the reveal unpauses it with sound. Photos and the built-in "imaginary
 * tape" scenes (no clips submitted) get the same frame with a still instead.
 */
import { useEffect, useRef, useState } from "react";
import type { ShowMedia, ShowPrompt } from "@rewind-rumble/protocol";
import { Clapperboard, Pause, Play, VideoOff } from "lucide-react";
import { musicEngine } from "@rewind-rumble/design-system";
import { CLIP_SIGNAL_EVENT, type ClipSignal } from "../../kit3d/sets/cue";
import type { ActModule, PlayActProps, TvActProps } from "../types";
import { AdvanceCountdown } from "../shared/AdvanceCountdown";
import { HowToPlay } from "../shared/howToPlay";
import { SURVEY_TITLE } from "../types";
import { HotSeatPlayView, SentencePlay, revealLine } from "../hotSeat/HotSeatPlayView";
import { HotSeatTvStage, SentenceStage } from "../hotSeat/HotSeatTvStage";
import { memberIndex } from "../hotSeat/model";
import { PointsStrip } from "../receipts/quiz";

/** `4.5` → `"4.5s"`, `65` → `"1:05"`. */
export function formatFreezeAt(sec: number): string {
  if (sec >= 60) {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  }
  return `${Math.round(sec * 10) / 10}s`;
}

export function freezeBadge(media: ShowMedia | undefined): string {
  if (media?.kind === "video") return `PAUSED AT ${formatFreezeAt(media.freezeAtSec ?? 0)} — WHAT HAPPENS NEXT?`;
  return "PAUSED — WHAT HAPPENS NEXT?";
}

/**
 * Plays `v` with sound when `sound`, falling back to muted when the browser refuses unmuted autoplay.
 * Resolves `false` when both are refused (no user gesture on the TV yet).
 */
function tryPlay(v: HTMLVideoElement, sound: boolean): Promise<boolean> {
  v.muted = !sound;
  return v.play().then(
    () => true,
    () => {
      if (!sound) return false;
      v.muted = true;
      return v.play().then(
        () => true,
        () => false,
      );
    },
  );
}

/** Stop the lead-in this close to `freezeAtSec` (about one frame), so it never visibly runs past it. */
const FREEZE_EPSILON_SEC = 1 / 30;

export type ClipState =
  /** Metadata not in yet, or a play attempt still pending. */
  | "loading"
  /** Frozen step: the lead-in is playing up to `freezeAtSec`. */
  | "lead-in"
  /** Held on the freeze frame. */
  | "frozen"
  /** The browser refused playback: a tap on the TV starts it. */
  | "blocked"
  /** Reveal: actually playing. */
  | "rolling"
  /** Reveal: the clip played to its end. */
  | "ended"
  /** Reveal: the browser paused the roll (a tap on the TV rolls it on). */
  | "stopped"
  /** The file failed to load or decode. */
  | "broken";

/**
 * True when the clip is really standing still on its freeze frame (the 3D reel and bulbs freeze with it). A
 * refused autoplay ("blocked") is not: its lead-in hasn't played to `freezeAtSec` yet, it waits for a tap.
 */
export function clipPaused(state: ClipState, playing: boolean): boolean {
  return !playing && (state === "frozen" || state === "broken");
}

/** D-25: the clip is making sound right now, so the show music ducks under it. */
export function clipAudible(state: ClipState): boolean {
  return state === "lead-in" || state === "rolling";
}

export function clipStopped(state: ClipState, ended: boolean): ClipState {
  if (state !== "rolling") return state;
  return ended ? "ended" : "stopped";
}

/**
 * The `<video>`'s `ended`/`pause` handler. `ended` is read now: React nulls `e.currentTarget` once the handler
 * returns, before the queued updater runs.
 */
export function clipStopHandler(setState: (update: (s: ClipState) => ClipState) => void) {
  return (e: { readonly currentTarget: { readonly ended: boolean } }) => {
    const ended = e.currentTarget.ended;
    setState((s) => clipStopped(s, ended));
  };
}

/** Tells the TV's 3D stage what the clip is really doing (`CLIP_SIGNAL_EVENT`). */
export function signalClip(detail: ClipSignal) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<ClipSignal>(CLIP_SIGNAL_EVENT, { detail }));
}

/** The parts of the `<video>` the frozen step drives (a fake in unit tests). */
export interface ClipVideo {
  currentTime: number;
  readonly duration: number;
  readonly ended: boolean;
  pause(): void;
}

/** The per-frame scheduler the freeze guard runs on. */
export interface FrameLoop {
  request(cb: () => void): number;
  cancel(id: number): void;
}

const RAF: FrameLoop = { request: (cb) => requestAnimationFrame(cb), cancel: (id) => cancelAnimationFrame(id) };

/**
 * The frozen step: play the lead-in from 0s (`play` resolves whether playback started) and hold exactly on
 * `at`. A refused play shows the freeze frame behind a tap cue ("blocked") until a tap re-runs this. Returns
 * the cleanup.
 */
export function runLeadIn(v: ClipVideo, at: number, play: () => Promise<boolean>, setState: (s: ClipState) => void, frames: FrameLoop = RAF): () => void {
  let cancelled = false;
  let raf = 0;
  const seekToFreeze = () => {
    v.currentTime = Math.min(at, v.duration || at);
  };
  if (at <= 0) {
    v.pause();
    seekToFreeze();
    setState("frozen");
    return () => {};
  }
  v.currentTime = 0;
  setState("loading");
  const guard = () => {
    if (cancelled) return;
    if (v.ended || v.currentTime >= at - FREEZE_EPSILON_SEC) {
      v.pause();
      seekToFreeze();
      setState("frozen");
    } else {
      raf = frames.request(guard);
    }
  };
  void play().then((ok) => {
    if (cancelled) return;
    if (!ok) {
      seekToFreeze();
      setState("blocked");
      return;
    }
    setState("lead-in");
    guard();
  });
  return () => {
    cancelled = true;
    frames.cancel(raf);
  };
}

/**
 * The clip. In the frozen step it plays the lead-in from 0s and pauses exactly at `freezeAtSec` (a TV that
 * joins mid-round replays the lead-in); the reveal rolls on from there with sound. The badge follows what
 * the video is really doing: "ROLLING!" only once playback starts, and a refused autoplay shows a tap cue
 * instead of a silent frozen frame.
 */
function Clip({ roundId, media, playing, muted, fallback }: { roundId: string; media: ShowMedia; playing: boolean; muted: boolean; fallback: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const at = Math.max(0, media.freezeAtSec ?? 0);
  const [ready, setReady] = useState(false);
  const [state, setState] = useState<ClipState>("loading");
  /** Bumped by a tap on the cue: re-runs the play attempt inside that tap's user-activation window. */
  const [attempt, setAttempt] = useState(0);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const onStop = clipStopHandler(setState);
  const paused = clipPaused(state, playing);
  useEffect(() => signalClip({ roundId, paused }), [roundId, paused]);

  // D-25: the show music ducks under the clip while it actually plays (lead-in or roll), and swells back
  // when the roll ends or pauses.
  const audible = clipAudible(state);
  useEffect(() => {
    if (!audible) return;
    musicEngine.duckMusic("freeze-frame-video", true);
    return () => musicEngine.duckMusic("freeze-frame-video", false);
  }, [audible]);

  // Muting is always allowed mid-clip; un-muting waits for the next play.
  useEffect(() => {
    if (muted && ref.current) ref.current.muted = true;
  }, [muted]);

  useEffect(() => {
    const v = ref.current;
    if (!v || !ready) return;
    if (playing) {
      let cancelled = false;
      // `play()` resolves once playback has really started (a lead-in still running just carries on).
      void tryPlay(v, !mutedRef.current).then((ok) => {
        if (!cancelled) setState(ok ? "rolling" : "blocked");
      });
      return () => {
        cancelled = true;
      };
    }
    return runLeadIn(v, at, () => tryPlay(v, !mutedRef.current), setState);
  }, [playing, ready, at, attempt]);

  if (state === "broken") return <MediaFallback text={fallback} playing={playing} />;

  return (
    <>
      <video
        ref={ref}
        className="rr-cinema-video"
        src={media.url}
        preload="auto"
        playsInline
        data-clip-state={state}
        aria-label={state === "rolling" || state === "lead-in" ? "The clip, playing" : "The clip, paused"}
        onLoadedMetadata={() => setReady(true)}
        onEnded={onStop}
        onPause={onStop}
        onError={() => setState("broken")}
      />
      {(state === "blocked" || state === "stopped") && (
        <button type="button" className="rr-cinema-cue" data-testid="act2-play-cue" onClick={() => setAttempt((n) => n + 1)}>
          <Play aria-hidden size={28} strokeWidth={3} fill="currentColor" />
          {playing ? "Tap TV to play clip" : "Play lead-in"}
        </button>
      )}
      {state === "rolling" ? (
        <Badge playing label="ROLLING!" />
      ) : state === "ended" ? (
        <Badge playing={false} label="THAT'S A WRAP!" />
      ) : state === "lead-in" ? (
        <Badge playing label={`WATCH CLOSELY… FREEZES AT ${formatFreezeAt(at)}`} />
      ) : (
        <Badge playing={false} label={playing ? "UNFREEZING…" : freezeBadge(media)} />
      )}
    </>
  );
}

function Badge({ playing, label }: { playing: boolean; label: string }) {
  const Icon = playing ? Play : Pause;
  return (
    <span className={`rr-cinema-badge${playing ? " is-playing" : ""}`} data-testid="act2-badge">
      <Icon aria-hidden size={20} strokeWidth={3} fill="currentColor" /> {label}
    </span>
  );
}

/** The badge for a still, a built-in scene or a reel that didn't load. */
const StillBadge = ({ playing }: { playing: boolean }) => <Badge playing={playing} label={playing ? "UNFROZEN!" : freezeBadge(undefined)} />;

/** A clip or photo that won't load: a clear card instead of a broken frame. */
function MediaFallback({ text, playing }: { text: string; playing: boolean }) {
  return (
    <>
      <div className="rr-cinema-tape is-broken" data-testid="act2-media-broken">
        <VideoOff aria-hidden size={56} strokeWidth={2} />
        <p>{text}</p>
      </div>
      <StillBadge playing={playing} />
    </>
  );
}

function Still({ url, playing, fallback }: { url: string; playing: boolean; fallback: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <MediaFallback text={fallback} playing={playing} />;
  return (
    <>
      <img className="rr-cinema-still" src={url} alt="The frozen frame" decoding="async" onError={() => setBroken(true)} />
      <StillBadge playing={playing} />
    </>
  );
}

function Screen({ prompt, playing, muted }: { prompt: ShowPrompt; playing: boolean; muted: boolean }) {
  const media = prompt.media;
  const fallback = prompt.body ? `This reel won't play. Picture it: ${prompt.body}` : "This reel won't play. Picture it…";
  return (
    <div className="rr-cinema-screen" data-media={media?.kind ?? "tape"} data-playing={playing}>
      {media?.kind === "video" ? (
        <Clip key={prompt.roundId} roundId={prompt.roundId} media={media} playing={playing} muted={muted} fallback={fallback} />
      ) : media ? (
        <Still key={prompt.roundId} url={media.url} playing={playing} fallback={fallback} />
      ) : (
        <>
          <div className="rr-cinema-tape">
            <Clapperboard aria-hidden size={56} strokeWidth={2} />
            <p>{prompt.body ?? "Roll the imaginary tape…"}</p>
          </div>
          <StillBadge playing={playing} />
        </>
      )}
    </div>
  );
}

function Marquee({ roundIndex, totalRounds }: { roundIndex?: number; totalRounds: number }) {
  return (
    <header className="rr-cinema-marquee">
      <span className="rr-cinema-bulbs" aria-hidden />
      <span className="rr-cinema-name">Freeze Frame!</span>
      {roundIndex !== undefined && totalRounds > 0 && (
        <span className="rr-cinema-reel">
          Reel {Math.min(roundIndex + 1, totalRounds)} / {totalRounds}
        </span>
      )}
      <span className="rr-cinema-bulbs" aria-hidden />
    </header>
  );
}

export function FreezeFrameTvStage({ show, snapshot, membersById, reactions }: TvActProps<"act2_freeze_frame">) {
  if (show.surveyMode) {
    if (show.step === "intro") return (
      <section className="rr-act is-intro" data-testid="act2-stage">
        <HowToPlay phase="act2_freeze_frame" survey><span className="rr-howto-chip">{show.totalRounds} rounds</span></HowToPlay>
      </section>
    );
    const survey = show.step === "frozen"
      ? { ...show, phase: "act3_hot_seat" as const, step: "vote" as const }
      : { ...show, phase: "act3_hot_seat" as const, step: "reveal" as const };
    return <HotSeatTvStage show={survey} snapshot={snapshot} membersById={membersById} reactions={reactions} survey />;
  }
  if (show.step === "intro") {
    return (
      <section className="rr-act rr-cinema is-intro" data-testid="act2-stage" data-step="intro">
        <Marquee totalRounds={show.totalRounds} />
        <HowToPlay phase="act2_freeze_frame">
          <span className="rr-howto-chip">
            {show.totalRounds} {show.totalRounds === 1 ? "reel" : "reels"} · popcorn optional
          </span>
        </HowToPlay>
      </section>
    );
  }

  const { prompt } = show;
  const reveal = show.step === "unfrozen_reveal" ? show.revealData : null;
  return (
    <section className="rr-act rr-cinema" data-testid="act2-stage" data-step={show.step} data-round={prompt.roundId}>
      <Marquee roundIndex={show.roundIndex} totalRounds={show.totalRounds} />
      <Screen prompt={prompt} playing={!!reveal} muted={snapshot.tvMuted} />
      <div className="rr-cinema-seats">
        {/* The question, tally and reveal scroll inside the card; the "Next in …" pill stays pinned below. */}
        <div className="rr-cinema-scroll">
          {show.sentence && (
            <SentenceStage kind={prompt.kind} title={prompt.title} sentence={show.sentence} snapshot={snapshot}
              members={memberIndex(snapshot, membersById, reveal ?? undefined)} />
          )}
          {reveal && (
            <footer className="rr-act-reveal">
              {reveal.note && <p className="rr-act-note" data-testid="act-verdict">{reveal.note}</p>}
              <PointsStrip reveal={reveal} snapshot={snapshot} />
            </footer>
          )}
        </div>
        {reveal && <AdvanceCountdown timer={show.advanceTimer} />}
      </div>
    </section>
  );
}

export function FreezeFramePlayView({ show, ...props }: PlayActProps<"act2_freeze_frame">) {
  if (show.surveyMode && show.step === "frozen") return (
    <>
      <strong>{SURVEY_TITLE}</strong>
      <HotSeatPlayView {...props} show={{ ...show, phase: "act3_hot_seat", step: "vote" }} />
    </>
  );
  if (show.step !== "frozen" || !show.sentence) {
    return (
      <p className="rr-quiz-wait" data-testid="quiz-wait">
        Eyes on the TV!
      </p>
    );
  }
  return (
    <section className={`rr-hsp${props.simpleMode ? " is-simple" : ""}`} data-simple={props.simpleMode}>
      <SentencePlay key={show.prompt.roundId} {...props} show={show} sentence={show.sentence} />
    </section>
  );
}

export const freezeFrameModule: ActModule<"act2_freeze_frame"> = {
  phase: "act2_freeze_frame",
  title: "Act 2 · Freeze Frame!",
  TvStage: FreezeFrameTvStage,
  PlayView: FreezeFramePlayView,
  revealLine: (show, seatId) => show.surveyMode && show.step === "unfrozen_reveal"
    ? revealLine({ ...show, phase: "act3_hot_seat", step: "reveal" }, seatId) : null,
};
