/**
 * Act 1 — Receipts! The witness stand: a family photo, video or quote goes up as evidence and the room
 * votes on who sent it in, what the caption was, or (with no receipts submitted) the crowd's pick.
 */
import type { ShowMedia } from "@rewind-rumble/protocol";
import { Gavel, Receipt } from "lucide-react";
import type { ActModule, PlayActProps, TvActProps } from "../types";
import { AdvanceCountdown } from "../shared/AdvanceCountdown";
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

  return (
    <section className="rr-act rr-receipts" data-testid="act1-stage" data-step={show.step} data-round={prompt.roundId} data-has-media={!!prompt.media}>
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
