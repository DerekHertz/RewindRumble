/**
 * Act 1 — Receipts! Award family photos, match them to meme prompts and crown the photo of the year.
 * Small decks also support individual receipts, quotes and crowd picks.
 */
import { useState, type CSSProperties } from "react";
import type { RevealData, ShowMedia, ShowPrompt } from "@rewind-rumble/protocol";
import { Gavel, Receipt } from "lucide-react";
import type { ActModule, PlayActProps, TvActProps } from "../types";
import { SentencePlay } from "../hotSeat/HotSeatPlayView";
import { SentenceStage } from "../hotSeat/HotSeatTvStage";
import { memberIndex } from "../hotSeat/model";
import { Gallery, PhotoPad, zoomOrigin } from "./photos";
import { StagePhoto } from "../shared/StagePhoto";
import { AdvanceCountdown } from "../shared/AdvanceCountdown";
import { HowToPlay } from "../shared/howToPlay";
import type { RoomyScale } from "../shared/roomyFit";
import { roomyReceiptsFit } from "./roomyFit";
import { dayOfYearPercent, dayOfYearToLabel, MONTH_TICKS } from "./timelineDate";
import "./timeline.css";
import { Face, faceOf, AnsweredCounter, ChoiceBoard, KIND_HINT, nameGuessLine, PointsStrip, QuizAnswerPad, RoundPlate, TallyBoard, TextAnswers, winningChoiceIds } from "./quiz";

function Exhibit({ media, zoom, paused }: { media: ShowMedia; zoom: boolean; paused?: boolean }) {
  return (
    <figure className="rr-receipts-exhibit" data-kind={media.kind}>
      {media.kind === "video" ? (
        <video src={media.url} muted loop autoPlay playsInline preload="auto" aria-label="Exhibit video" />
      ) : (
        <div className="rr-zoom-frame" data-zoom={zoom} style={{ "--zoom-origin": zoomOrigin(media.mediaId), "--zoom-play": paused ? "paused" : "running" } as CSSProperties}>
          <StagePhoto url={media.url} alt="Exhibit photo" />
        </div>
      )}
      <figcaption className="rr-receipts-tag">Exhibit A</figcaption>
    </figure>
  );
}

/** DER-72: the most question + body text (code points) a roomy (bigger-type) TV question card may carry. */
export const ROOMY_PROMPT_CHARS = 100;
const chars = (s: string | undefined) => (s ? Array.from(s).length : 0);

/**
 * DER-72: the roomy TV scale for an open Receipts card on a big screen (acts.css), or null to keep the standard
 * sizing: no exhibit, ≤100 chars of question, 2–6 choices of ≤20 chars, and the largest scales `roomyFit.ts` finds
 * that keep the card inside the stage zone at every laptop size and, on a 16:9 TV, in the sky right of the 3D deck,
 * with every word whole.
 */
export function roomyReceiptsScale(prompt: ShowPrompt): RoomyScale | null {
  if (prompt.media || prompt.choices.some((c) => c.media) || chars(prompt.title) + chars(prompt.body) > ROOMY_PROMPT_CHARS) return null;
  const n = prompt.choices.length;
  if (n < 2 || n > 6 || !prompt.choices.every((c) => chars(c.label) <= 20)) return null;
  return roomyReceiptsFit(prompt);
}

/** DER-72: true when an open Receipts card goes roomy (see `roomyReceiptsScale`). */
export function roomyReceipts(prompt: ShowPrompt): boolean {
  return roomyReceiptsScale(prompt) !== null;
}

export function ReceiptsTvStage({ show, snapshot, membersById }: TvActProps<"act1_receipts">) {
  if (show.step === "intro") {
    return (
      <section className="rr-act rr-receipts is-intro" data-testid="act1-stage" data-step="intro">
        <HowToPlay phase="act1_receipts">
          <span className="rr-howto-chip">
            {show.totalRounds} {show.totalRounds === 1 ? "exhibit" : "exhibits"} · phones out
          </span>
        </HowToPlay>
      </section>
    );
  }

  const { prompt } = show;
  const reveal = show.step === "reveal" ? show.revealData : null;
  const gallery = !!show.photoMeme || !!prompt.choices[0]?.media;
  const writeIn = prompt.allowText && !prompt.choices.length;
  const winners = reveal ? winningChoiceIds(reveal) : [];
  const winnerLabels = prompt.choices.filter((c) => winners.includes(c.id)).map((c) => c.label);
  const roomy = show.step === "prompt" && show.totalRounds < 100 ? roomyReceiptsScale(prompt) : null;

  return (
    <section
      className="rr-act rr-receipts"
      data-testid="act1-stage"
      data-step={show.step}
      data-gallery={gallery || undefined}
      data-zoom-round={prompt.kind === "zoom_roulette" || undefined}
      data-round={prompt.roundId}
      data-has-media={!!prompt.media}
      data-roomy={roomy !== null ? "true" : undefined}
      style={roomy !== null ? ({ "--rr-fit": roomy.fit, "--rr-tv-fit": roomy.tv } as CSSProperties) : undefined}
    >
      <RoundPlate icon={<Receipt aria-hidden size={22} strokeWidth={2.5} />} act="Receipts!" roundIndex={show.roundIndex} totalRounds={show.totalRounds} hint={KIND_HINT[prompt.kind]} />
      <div className={`rr-receipts-body${prompt.media ? " has-media" : ""}`}>
        {prompt.media && <Exhibit key={prompt.roundId} media={prompt.media} zoom={!reveal && prompt.kind === "zoom_roulette"} paused={show.roundTimer?.paused} />}
        <div className="rr-receipts-case">
          {gallery ? <Gallery key={prompt.roundId} prompt={prompt} meme={show.photoMeme} reveal={reveal} /> : show.sentence ? (
            <SentenceStage kind={prompt.kind} title={prompt.title} sentence={show.sentence} snapshot={snapshot}
              members={memberIndex(snapshot, membersById, reveal ?? undefined)} />
          ) : <>
          {!(reveal && prompt.kind === "zoom_roulette") && <h2 className="rr-act-title">{prompt.title}</h2>}
          {prompt.body && <p className="rr-act-body">{prompt.body}</p>}
          {prompt.kind === "photo_date" ? <Timeline snapshot={snapshot} reveal={reveal} /> : writeIn ? null : reveal ? <TallyBoard prompt={prompt} reveal={reveal} snapshot={snapshot} /> : <ChoiceBoard prompt={prompt} snapshot={snapshot} />}
          </>}
        </div>
      </div>
      {reveal ? (
        <footer className="rr-act-reveal">
          {!show.photoMeme && !show.sentence && !writeIn && prompt.kind !== "photo_date" && <p className="rr-act-verdict" data-testid="act-verdict">
            <Gavel aria-hidden size={26} strokeWidth={2.5} />
            <span>
              {reveal.correctChoiceId ? "The receipts say" : "The crowd says"}: <b>{winnerLabels.join(" & ") || "nobody!"}</b>
            </span>
          </p>}
          {!gallery && prompt.kind !== "zoom_roulette" && reveal.note && <p className="rr-act-note">{reveal.note}</p>}
          {!show.photoMeme && !show.sentence && <TextAnswers reveal={reveal} />}
          <PointsStrip reveal={reveal} snapshot={snapshot} />
          <AdvanceCountdown timer={show.advanceTimer} />
        </footer>
      ) : (
        !show.sentence && <AnsweredCounter snapshot={snapshot} answered={show.answeredSeatIds} />
      )}
    </section>
  );
}

export function ReceiptsPlayView({ show, snapshot, simpleMode, sendShow, ...props }: PlayActProps<"act1_receipts">) {
  if (show.step !== "prompt") {
    return (
      <p className="rr-quiz-wait" data-testid="quiz-wait">
        Eyes on the TV!
      </p>
    );
  }
  if (show.photoMeme || show.prompt.choices[0]?.media) return (
    <PhotoPad prompt={show.prompt} meme={show.photoMeme} seatId={props.seatId} sendShow={sendShow} />
  );
  if (show.sentence) return (
    <section className={`rr-hsp${simpleMode ? " is-simple" : ""}`}>
      <SentencePlay {...props} key={show.prompt.roundId} show={show} sentence={show.sentence}
        snapshot={snapshot} simpleMode={simpleMode} sendShow={sendShow} />
    </section>
  );
  if (show.prompt.kind === "photo_date") return <TimelineSliderPad key={show.prompt.roundId} roundId={show.prompt.roundId} sendShow={sendShow} />;
  return <QuizAnswerPad key={show.prompt.roundId} prompt={show.prompt} snapshot={snapshot} simpleMode={simpleMode} sendShow={sendShow} />;
}

export const receiptsModule: ActModule<"act1_receipts"> = {
  phase: "act1_receipts",
  title: "Act 1 · Receipts!",
  TvStage: ReceiptsTvStage,
  PlayView: ReceiptsPlayView,
  revealLine: (show, seatId) => {
    if (show.step !== "reveal") return null;
    const { prompt, revealData } = show;
    if (prompt.allowText && !prompt.choices.length) return nameGuessLine(revealData, seatId);
    if (prompt.kind !== "photo_award" && prompt.kind !== "photo_of_the_year") return null;
    const pick = revealData.seatPicks[seatId];
    if (pick?.kind !== "choice") return null;
    const caption = prompt.choices.find((c) => c.id === pick.choiceId)?.media?.caption;
    if (!caption) return null;
    const points = revealData.points[seatId];
    return points ? `+${points.toLocaleString()} points! “${caption}”` : `“${caption}”`;
  },
};

export function TimelineSliderPad({ roundId, sendShow }: Pick<PlayActProps, "sendShow"> & { roundId: string }) {
  const [day, setDay] = useState(182);
  const label = dayOfYearToLabel(day);
  return (
    <section className="rr-quiz rr-date-pad" data-testid="quiz-pad">
      <h2 className="rr-quiz-title">When in 2026 did this happen?</h2>
      <output htmlFor="photo-day">📅 {label}, 2026</output>
      <input id="photo-day" type="range" aria-label="Date in 2026" aria-valuetext={label}
        min={1} max={365} value={day} onChange={(event) => setDay(event.target.valueAsNumber)} />
      <div>Jan 1 → Dec 31, 2026</div>
      <div className="rr-date-steps">
        <button disabled={day === 1} onClick={() => setDay(Math.max(1, day - 7))}>-7d</button>
        <button disabled={day === 365} onClick={() => setDay(Math.min(365, day + 7))}>+7d</button>
      </div>
      <button onClick={() => sendShow({ type: "show-submit-answer", roundId, dayOfYear: day })}>Lock in {label} 📅</button>
    </section>
  );
}

function Timeline({ snapshot, reveal }: Pick<TvActProps, "snapshot"> & { reveal: RevealData | null }) {
  const actual = reveal?.actualValue;
  const pins = Object.entries(reveal?.seatPicks ?? {}).flatMap(([id, pick]) =>
    pick.kind === "date" ? [{ id, day: pick.dayOfYear }] : []).sort((a, b) => a.day - b.day);
  return (
    <div className="rr-timeline">
      {actual ? <strong data-testid="act-verdict">🎯 {dayOfYearToLabel(actual)}, 2026</strong> : "Drag your phone slider to guess!"}
      <div className="rr-date-track">
        {MONTH_TICKS.map(({ day, label }) => <span key={day}>{label}</span>)}
        {actual && <i style={{ left: dayOfYearPercent(actual) + "%" }} />}
      </div>
      {actual && <div className="rr-date-pins">
        {pins.map(({ id, day }, i) => {
          const diff = Math.abs(day - actual);
          const face = faceOf(snapshot, id) ?? reveal?.departedSeats?.[id] ?? { name: id };
          const x = dayOfYearPercent(day);
          const row = i % 3;
          const col = Math.floor(i / 3);
          const columns = Math.ceil(pins.length / 3);
          // Keep labels in separate lanes even when every player picked the same day.
          const width = Math.min(25, 100 / columns);
          const center = Math.min(100 - (columns - col - 0.5) * width, Math.max((col + 0.5) * width, x));
          return <div key={id} className="rr-date-pin" style={{ left: center + "%", top: row * 33.33 + "%", width: width + "%" }}>
            <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" style={{height: (row + 0.2) * 100 + "%"}}>
              <line x1={50 + (x - center) * 100 / width} y1="0" x2="50" y2="100" stroke="currentColor" vectorEffect="non-scaling-stroke" />
            </svg>
            <Face face={face} size={28} /><span>{face.name}<br />{diff ? diff + "d off" : "🎯 BULLSEYE!"}</span>
          </div>;
        })}
      </div>}
    </div>
  );
}
