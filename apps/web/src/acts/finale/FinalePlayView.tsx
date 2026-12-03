/**
 * Finale on `/play`: this seat's keepsake 2026 Award Badge (icon, title, blurb, final score and rank) plus an
 * Applause button (its `+1` only counts taps the socket took; a dropped one asks for a retry). Simple Mode (D-19) grows every line to ≥ 22px with ink-on-paper contrast.
 */
import { useState } from "react";
import { ArcadeButton } from "@rewind-rumble/design-system";
import { clap, finalRank, keepsakeFor, keepsakeIcon, ordinal } from "./model";
import type { FinalePlayProps } from "./types";
import "./finale.css";

export function FinalePlayView({ show, seatId, simpleMode, sendShow }: FinalePlayProps) {
  const keepsake = keepsakeFor(seatId, show.personalAwards, show.awards);
  const Icon = keepsakeIcon(keepsake);
  const title = keepsake.kind === "personal" ? keepsake.award.title : keepsake.title;
  const blurb = keepsake.kind === "personal" ? keepsake.award.blurb : keepsake.blurb;
  const score = show.scores[seatId];
  const rank = finalRank(show.scores, seatId);
  const [applause, setApplause] = useState({ claps: 0, dropped: false });
  const { claps, dropped } = applause;
  return (
    <section className="fin fin-play" data-testid="finale-play" data-simple={simpleMode || undefined}>
      <article className="fin-badge" data-testid="finale-badge" data-kind={keepsake.kind} data-award={keepsake.kind === "personal" ? keepsake.award.awardId : undefined}>
        <span className="fin-medal" aria-hidden>
          <Icon size={simpleMode ? 64 : 56} strokeWidth={2.3} />
          <span className="fin-ribbon rr-numeral">2026</span>
        </span>
        <h2 className="fin-badge-title" data-testid="finale-badge-title">
          {title}
        </h2>
        <p className="fin-badge-blurb">{blurb}</p>
        {score !== undefined ? (
          <p className="fin-badge-score" data-testid="finale-badge-score">
            <b className="rr-numeral">{score.toLocaleString("en-US")}</b> pts
            {rank ? (
              <span className="fin-badge-rank rr-numeral">
                {ordinal(rank.rank)} of {rank.of}
              </span>
            ) : null}
          </p>
        ) : null}
      </article>
      <FinaleApplause claps={claps} dropped={dropped} onClap={() => setApplause(clap(sendShow, claps))} />
    </section>
  );
}

/**
 * The Applause button plus its dropped-tap feedback. On the live `/play` controller the feedback rides inside
 * the button (`fin-applause-retry`) and the status line is visually hidden, so a retry never adds a row and
 * pushes JUMP below the fold (390×844 Simple Mode); the standalone card keeps the full-width retry line.
 */
export function FinaleApplause({ claps, dropped, onClap }: { claps: number; dropped: boolean; onClap: () => void }) {
  return (
    <>
      <ArcadeButton size="xl" fullWidth variant="sunbeam" className="fin-applause" data-testid="finale-applause" data-dropped={dropped || undefined} haptic onClick={onClap}>
        <span aria-hidden>👏</span> Applause!
        {dropped ? (
          <span className="fin-applause-retry" aria-hidden data-testid="finale-applause-retry">
            Tap again!
          </span>
        ) : null}
        {claps > 0 ? (
          <span key={claps} className="fin-clap-pop" aria-hidden>
            +1
          </span>
        ) : null}
      </ArcadeButton>
      {dropped ? (
        <p className="fin-retry" role="status" data-testid="finale-retry">
          Reconnecting — tap again!
        </p>
      ) : null}
    </>
  );
}
