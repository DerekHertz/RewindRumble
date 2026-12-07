/**
 * Act 1 — Receipts! The witness stand: a family photo, video or quote goes up as evidence and the room
 * votes on who sent it in, what the caption was, or (with no receipts submitted) the crowd's pick.
 */
import type { CSSProperties } from "react";
import type { ShowMedia, ShowPrompt } from "@rewind-rumble/protocol";
import { Gavel, Receipt } from "lucide-react";
import type { ActModule, PlayActProps, TvActProps } from "../types";
import { AdvanceCountdown } from "../shared/AdvanceCountdown";
import type { RoomyScale } from "../shared/roomyFit";
import { roomyReceiptsFit } from "./roomyFit";
import { AnsweredCounter, ChoiceBoard, KIND_HINT, PointsStrip, QuizAnswerPad, RoundPlate, TallyBoard, TextAnswers, winningChoiceIds } from "./quiz";

function Exhibit({ media }: { media: ShowMedia }) {
  return (
    <figure className="rr-receipts-exhibit" data-kind={media.kind}>
      {media.kind === "video" ? (
        <video src={media.url} muted loop autoPlay playsInline preload="auto" aria-label="Exhibit video" />
      ) : (
        <img src={media.url} alt="Exhibit photo" decoding="async" />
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
 * with every word whole (#100).
 */
export function roomyReceiptsScale(prompt: ShowPrompt): RoomyScale | null {
  if (prompt.media || chars(prompt.title) + chars(prompt.body) > ROOMY_PROMPT_CHARS) return null;
  const n = prompt.choices.length;
  if (n < 2 || n > 6 || !prompt.choices.every((c) => chars(c.label) <= 20)) return null;
  return roomyReceiptsFit(prompt);
}

/** DER-72: true when an open Receipts card goes roomy (see `roomyReceiptsScale`). */
export function roomyReceipts(prompt: ShowPrompt): boolean {
  return roomyReceiptsScale(prompt) !== null;
}

export function ReceiptsTvStage({ show, snapshot }: TvActProps<"act1_receipts">) {
  if (show.step === "intro") {
    return (
      <section className="rr-act rr-receipts is-intro" data-testid="act1-stage" data-step="intro">
        <div className="rr-act-intro">
          <Receipt aria-hidden className="rr-act-intro-icon" strokeWidth={2.25} />
          <h2 className="rr-act-intro-title">Receipts!</h2>
          <p className="rr-act-intro-copy">The family's year, entered into evidence. Look at the photo, then point fingers on your phone.</p>
          <p className="rr-act-intro-meta">
            {show.totalRounds} {show.totalRounds === 1 ? "exhibit" : "exhibits"} · phones out
          </p>
        </div>
      </section>
    );
  }

  const { prompt } = show;
  const reveal = show.step === "reveal" ? show.revealData : null;
  const winners = reveal ? winningChoiceIds(reveal) : [];
  const winnerLabels = prompt.choices.filter((c) => winners.includes(c.id)).map((c) => c.label);
  const roomy = show.step === "prompt" ? roomyReceiptsScale(prompt) : null;

  return (
    <section
      className="rr-act rr-receipts"
      data-testid="act1-stage"
      data-step={show.step}
      data-round={prompt.roundId}
      data-has-media={!!prompt.media}
      data-roomy={roomy !== null ? "true" : undefined}
      style={roomy !== null ? ({ "--rr-fit": roomy.fit, "--rr-tv-fit": roomy.tv } as CSSProperties) : undefined}
    >
      <RoundPlate icon={<Receipt aria-hidden size={22} strokeWidth={2.5} />} act="Receipts!" roundIndex={show.roundIndex} totalRounds={show.totalRounds} hint={KIND_HINT[prompt.kind]} />
      <div className={`rr-receipts-body${prompt.media ? " has-media" : ""}`}>
        {prompt.media && <Exhibit media={prompt.media} />}
        <div className="rr-receipts-case">
          <h2 className="rr-act-title">{prompt.title}</h2>
          {prompt.body && <p className="rr-act-body">{prompt.body}</p>}
          {reveal ? <TallyBoard prompt={prompt} reveal={reveal} snapshot={snapshot} /> : <ChoiceBoard prompt={prompt} snapshot={snapshot} />}
        </div>
      </div>
      {reveal ? (
        <footer className="rr-act-reveal">
          <p className="rr-act-verdict" data-testid="act-verdict">
            <Gavel aria-hidden size={26} strokeWidth={2.5} />
            <span>
              {reveal.correctChoiceId ? "The receipts say" : "The crowd says"}: <b>{winnerLabels.join(" & ") || "nobody!"}</b>
            </span>
          </p>
          {reveal.note && <p className="rr-act-note">{reveal.note}</p>}
          <TextAnswers reveal={reveal} />
          <PointsStrip reveal={reveal} snapshot={snapshot} />
          <AdvanceCountdown timer={show.advanceTimer} />
        </footer>
      ) : (
        <AnsweredCounter snapshot={snapshot} answered={show.answeredSeatIds} />
      )}
    </section>
  );
}

export function ReceiptsPlayView({ show, snapshot, simpleMode, sendShow }: PlayActProps<"act1_receipts">) {
  if (show.step !== "prompt") {
    return (
      <p className="rr-quiz-wait" data-testid="quiz-wait">
        Eyes on the TV!
      </p>
    );
  }
  return <QuizAnswerPad key={show.prompt.roundId} prompt={show.prompt} snapshot={snapshot} simpleMode={simpleMode} sendShow={sendShow} />;
}

export const receiptsModule: ActModule<"act1_receipts"> = {
  phase: "act1_receipts",
  title: "Act 1 · Receipts!",
  TvStage: ReceiptsTvStage,
  PlayView: ReceiptsPlayView,
};
