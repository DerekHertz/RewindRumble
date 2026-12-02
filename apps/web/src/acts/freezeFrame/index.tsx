/**
 * Act 2 — Freeze Frame! The backyard cinema: a family clip plays up to `freezeAtSec` and holds there while
 * phones guess what happens next; the reveal unpauses it with sound. Photos and the built-in "imaginary
 * tape" scenes (no clips submitted) get the same frame with a still instead.
 */
import { useEffect, useRef, useState } from "react";
import type { ShowMedia, ShowPrompt } from "@rewind-rumble/protocol";
import { Clapperboard, Pause, Play } from "lucide-react";
import type { ActModule, PlayActProps, TvActProps } from "../types";
import { AnsweredCounter, ChoiceBoard, PointsStrip, QuizAnswerPad, TallyBoard, TextAnswers, winningChoiceIds } from "../receipts/quiz";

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
 * The clip, held on its freeze frame until `playing`. Seeks once metadata is in (a TV that joins mid-round
 * still lands on the right frame), plays with sound on the reveal and falls back to muted if the browser
 * refuses unmuted autoplay.
 */
function Clip({ media, playing, muted }: { media: ShowMedia; playing: boolean; muted: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const at = Math.max(0, media.freezeAtSec ?? 0);
  const [frozen, setFrozen] = useState(false);

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (!playing) {
      v.pause();
      if (v.readyState >= HTMLMediaElement.HAVE_METADATA) v.currentTime = Math.min(at, v.duration || at);
      return;
    }
    v.muted = muted;
    v.play().catch(() => {
      v.muted = true;
      void v.play().catch(() => {});
    });
  }, [playing, muted, at]);

  return (
    <video
      ref={ref}
      className="rr-cinema-video"
      src={media.url}
      preload="auto"
      playsInline
      muted={!playing || muted}
      data-frozen={!playing && frozen}
      aria-label={playing ? "The clip, playing" : "The clip, paused"}
      onLoadedMetadata={(e) => {
        const v = e.currentTarget;
        v.currentTime = Math.min(at, v.duration || at);
        if (playing) void v.play().catch(() => {});
      }}
      onSeeked={() => setFrozen(true)}
    />
  );
}

function Screen({ prompt, playing, muted }: { prompt: ShowPrompt; playing: boolean; muted: boolean }) {
  const media = prompt.media;
  return (
    <div className="rr-cinema-screen" data-media={media?.kind ?? "tape"} data-playing={playing}>
      {media?.kind === "video" ? (
        <Clip key={prompt.roundId} media={media} playing={playing} muted={muted} />
      ) : media ? (
        <img className="rr-cinema-still" src={media.url} alt="The frozen frame" decoding="async" />
      ) : (
        <div className="rr-cinema-tape">
          <Clapperboard aria-hidden size={56} strokeWidth={2} />
          <p>{prompt.body ?? "Roll the imaginary tape…"}</p>
        </div>
      )}
      {playing ? (
        <span className="rr-cinema-badge is-playing" data-testid="act2-badge">
          <Play aria-hidden size={20} strokeWidth={3} fill="currentColor" /> {media?.kind === "video" ? "ROLLING!" : "UNFROZEN!"}
        </span>
      ) : (
        <span className="rr-cinema-badge" data-testid="act2-badge">
          <Pause aria-hidden size={20} strokeWidth={3} fill="currentColor" /> {freezeBadge(media)}
        </span>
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

export function FreezeFrameTvStage({ show, snapshot }: TvActProps<"act2_freeze_frame">) {
  if (show.step === "intro") {
    return (
      <section className="rr-act rr-cinema is-intro" data-testid="act2-stage" data-step="intro">
        <Marquee totalRounds={show.totalRounds} />
        <div className="rr-act-intro">
          <Clapperboard aria-hidden className="rr-act-intro-icon" strokeWidth={2.25} />
          <h2 className="rr-act-intro-title">Freeze Frame!</h2>
          <p className="rr-act-intro-copy">We pause the family's clips at the worst possible moment. You call what happens next.</p>
          <p className="rr-act-intro-meta">
            {show.totalRounds} {show.totalRounds === 1 ? "reel" : "reels"} · popcorn optional
          </p>
        </div>
      </section>
    );
  }

  const { prompt } = show;
  const reveal = show.step === "unfrozen_reveal" ? show.revealData : null;
  const winners = reveal ? winningChoiceIds(reveal) : [];
  const winnerLabels = prompt.choices.filter((c) => winners.includes(c.id)).map((c) => c.label);

  return (
    <section className="rr-act rr-cinema" data-testid="act2-stage" data-step={show.step} data-round={prompt.roundId}>
      <Marquee roundIndex={show.roundIndex} totalRounds={show.totalRounds} />
      <Screen prompt={prompt} playing={!!reveal} muted={snapshot.tvMuted} />
      <div className="rr-cinema-seats">
        <h2 className="rr-act-title">{prompt.title}</h2>
        {reveal ? <TallyBoard prompt={prompt} reveal={reveal} snapshot={snapshot} /> : <ChoiceBoard prompt={prompt} snapshot={snapshot} />}
        {reveal ? (
          <footer className="rr-act-reveal">
            <p className="rr-act-verdict" data-testid="act-verdict">
              <Play aria-hidden size={24} strokeWidth={3} />
              <span>
                {reveal.correctChoiceId ? "What really happened" : "The crowd called it"}: <b>{winnerLabels.join(" & ") || "nobody saw that coming"}</b>
              </span>
            </p>
            {reveal.note && <p className="rr-act-note">{reveal.note}</p>}
            <TextAnswers reveal={reveal} />
            <PointsStrip reveal={reveal} snapshot={snapshot} />
          </footer>
        ) : (
          <AnsweredCounter snapshot={snapshot} answered={show.answeredSeatIds} />
        )}
      </div>
    </section>
  );
}

export function FreezeFramePlayView({ show, snapshot, simpleMode, sendShow }: PlayActProps<"act2_freeze_frame">) {
  if (show.step !== "frozen") {
    return (
      <p className="rr-quiz-wait" data-testid="quiz-wait">
        Eyes on the TV!
      </p>
    );
  }
  return <QuizAnswerPad key={show.prompt.roundId} prompt={show.prompt} snapshot={snapshot} simpleMode={simpleMode} sendShow={sendShow} />;
}

export const freezeFrameModule: ActModule<"act2_freeze_frame"> = {
  phase: "act2_freeze_frame",
  title: "Act 2 · Freeze Frame!",
  TvStage: FreezeFrameTvStage,
  PlayView: FreezeFramePlayView,
};
