import { useEffect, useState, type CSSProperties } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Award, LobbySnapshot } from "@rewind-rumble/protocol";
import { StickerAvatar } from "@rewind-rumble/design-system";
import {
  AWARD_ICON,
  autoAdvances,
  capTie,
  TIE_AVATARS,
  tieNames,
  championAward,
  medalFor,
  ordinal,
  PAGE_HOLD_MS,
  pageCount,
  pageItems,
  placeRows,
  podiumSlots,
  superlatives,
  wrapPage,
  type AwardWinner,
} from "./model";
import { usePrefersReducedMotion } from "./reducedMotion";
import type { FinaleTvProps } from "./types";
import "./finale.css";

export function FinaleTvStage({ show, snapshot }: FinaleTvProps) {
  const champ = championAward(show.awards);
  const rest = superlatives(show.awards);
  const credits = show.superlatives?.length || show.highlights?.length || show.lore?.length;
  const empty = !champ && rest.length === 0 && !credits;
  return (
    <section className="fin fin-tv" data-testid="finale-tv" data-step={show.step} aria-live="polite">
      <div className="fin-card" data-credits={credits ? true : undefined}>
        <header className="fin-head">
          <h2 className="fin-title">The 2026 Wrapped Awards</h2>
          {rest.length > 0 ? <span className="fin-chip rr-numeral">{rest.length + (champ ? 1 : 0)} trophies</span> : null}
        </header>
        {empty ? (
          <p className="fin-empty" data-testid="finale-empty">
            The trophies are still being polished. Everybody take a bow!
          </p>
        ) : null}
        {champ ? <ChampionPodium award={champ} snapshot={snapshot} /> : null}
        {rest.length > 0 ? <SuperlativeGrid awards={rest} snapshot={snapshot} /> : null}
        {credits ? <div className="fin-credits">
          {show.superlatives?.length ? <section>
            <h3>Family Superlatives</h3>
            {show.superlatives.map((a, i) => <p key={i}>🏆 {a.award} — <b>{a.nomineeName}</b> (nominated by {a.nominatorName})</p>)}
          </section> : null}
          {show.highlights?.length ? <section>
            <h3>2026 Highlights &amp; Disasters</h3>
            {show.highlights.map((h, i) => <p key={i}><b>{h.authorName}</b> · {h.text}</p>)}
          </section> : null}
          {show.lore?.length ? <section>
            <h3>2026 Lore Vault</h3>
            {show.lore.map((line, i) => <p key={i}>{line}</p>)}
          </section> : null}
        </div> : null}
      </div>
    </section>
  );
}

function avatarFor(snapshot: LobbySnapshot, w: AwardWinner) {
  return w.seatId ? snapshot.players.find((p) => p.memberId === w.seatId)?.avatar : undefined;
}

function ChampionPodium({ award, snapshot }: { award: Award; snapshot: LobbySnapshot }) {
  const slots = podiumSlots(award.winners);
  const golds = award.winners.filter((w) => w.place === 1);
  const Icon = AWARD_ICON.champion;
  return (
    <div className="fin-champ" data-testid="finale-champion">
      <div className="fin-trophy-card">
        <span className="fin-trophy" aria-hidden>
          <Icon size={46} strokeWidth={2.4} />
        </span>
        <p className="fin-trophy-label">{award.title}</p>
        <p className="fin-trophy-name" data-testid="finale-champion-name">
          {tieNames(
            golds.map((w) => w.name),
            " & ",
          )}
        </p>
        <p className="fin-trophy-score rr-numeral">{golds[0] ? `${golds[0].value.toLocaleString("en-US")} pts` : null}</p>
      </div>
      <ol className="fin-podium" aria-label="Final podium">
        {slots.map(({ winner, step }, i) => {
          const avatar = avatarFor(snapshot, winner);
          return (
            <li key={`${winner.seatId ?? winner.name}-${i}`} className="fin-step" data-step={step} style={{ "--fin-i": i } as CSSProperties}>
              <StickerAvatar name={winner.name} imageUrl={avatar?.selfieUrl} color={avatar?.bodyColor} hat={avatar?.hat} size={step === 1 ? 58 : 46} status={step === 1 ? "winner" : undefined} />
              <span className="fin-step-name">{winner.name}</span>
              <span className="fin-step-block">
                <b className="rr-numeral">{ordinal(winner.place)}</b>
                <small className="rr-numeral">{winner.value.toLocaleString("en-US")}</small>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function SuperlativeGrid({ awards, snapshot }: { awards: Award[]; snapshot: LobbySnapshot }) {
  const pages = pageCount(awards.length);
  const [rawPage, setRawPage] = useState(0);
  // Set once the grid has flipped: later pages pop in right away instead of waiting out the podium's entrance.
  const [flipped, setFlipped] = useState(false);
  const page = wrapPage(rawPage, pages);
  const reducedMotion = usePrefersReducedMotion();
  const auto = autoAdvances(reducedMotion, pages);
  const goTo = (next: number) => {
    setRawPage(wrapPage(next, pages));
    setFlipped(true);
  };

  // Re-armed on every page change, so a manual flip also gets a full hold before the next auto flip.
  useEffect(() => {
    if (!auto) return;
    const timer = window.setTimeout(() => {
      setRawPage((p) => wrapPage(p + 1, pages));
      setFlipped(true);
    }, PAGE_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [auto, page, pages]);

  return (
    <div className="fin-awards" data-testid="finale-awards-pages" aria-live="off">
      <ul key={page} className="fin-grid" data-testid="finale-awards" data-page={page + 1} data-flipped={flipped || undefined} aria-label={`Family superlatives, page ${page + 1} of ${pages}`}>
        {pageItems(awards, page).map((award, i) => (
          <AwardCard key={award.id} award={award} index={i} snapshot={snapshot} />
        ))}
      </ul>
      {pages > 1 ? (
        <nav className="fin-pager" aria-label="Award pages" data-auto={auto || undefined}>
          <span className="fin-page-badge rr-numeral" data-testid="finale-page-badge">
            Page {page + 1} / {pages}
          </span>
          <span className="fin-pager-controls">
            <button type="button" className="fin-pager-btn" data-testid="finale-page-prev" aria-label="Previous awards page" onClick={() => goTo(page - 1)}>
              <ChevronLeft size={18} strokeWidth={3} aria-hidden />
            </button>
            {Array.from({ length: pages }, (_, i) => (
              <button
                key={i}
                type="button"
                className="fin-dot"
                data-testid={`finale-page-dot-${i + 1}`}
                aria-label={`Awards page ${i + 1}`}
                aria-current={i === page ? "page" : undefined}
                onClick={() => goTo(i)}
              >
                {i === page && auto ? <span key={page} className="fin-dot-fill" style={{ "--fin-hold": `${PAGE_HOLD_MS}ms` } as CSSProperties} /> : null}
              </button>
            ))}
            <button type="button" className="fin-pager-btn" data-testid="finale-page-next" aria-label="Next awards page" onClick={() => goTo(page + 1)}>
              <ChevronRight size={18} strokeWidth={3} aria-hidden />
            </button>
          </span>
        </nav>
      ) : null}
    </div>
  );
}

/** A row's avatars, capped at `TIE_AVATARS` plus a "+N" pill so a big tie never widens its card. */
function TieAvatars({ winners, snapshot }: { winners: readonly AwardWinner[]; snapshot: LobbySnapshot }) {
  const { shown, extra } = capTie(winners, TIE_AVATARS);
  return (
    <span className="fin-avatars" aria-hidden data-extra={extra || undefined}>
      {shown.map((w, j) => {
        const avatar = avatarFor(snapshot, w);
        return <StickerAvatar key={`${w.seatId ?? w.name}-${j}`} name={w.name} imageUrl={avatar?.selfieUrl} color={avatar?.bodyColor} size={20} />;
      })}
      {extra > 0 && <span className="fin-avatars-more rr-numeral">+{extra}</span>}
    </span>
  );
}

function AwardCard({ award, index, snapshot }: { award: Award; index: number; snapshot: LobbySnapshot }) {
  const Icon = AWARD_ICON[award.id];
  return (
    <li className="fin-award" data-award={award.id} style={{ "--fin-i": index } as CSSProperties}>
      <header className="fin-award-head">
        <span className="fin-award-icon" aria-hidden>
          <Icon size={20} strokeWidth={2.5} />
        </span>
        <h3>{award.title}</h3>
      </header>
      <p className="fin-award-blurb">{award.blurb}</p>
      <ul className="fin-winners">
        {placeRows(award.winners).map((row) => (
          <li key={row.place} data-medal={medalFor(row.place)} data-tied={row.winners.length > 1 || undefined}>
            <span className="fin-place rr-numeral">{row.place}</span>
            <TieAvatars winners={row.winners} snapshot={snapshot} />
            <span className="fin-winner-name">{tieNames(row.winners.map((w) => w.name))}</span>
            <b className="rr-numeral">{row.value.toLocaleString("en-US")}</b>
          </li>
        ))}
      </ul>
    </li>
  );
}
