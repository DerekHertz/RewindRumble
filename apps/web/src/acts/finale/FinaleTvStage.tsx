/**
 * Finale on `/tv`: the 2026 Wrapped Awards podium. The Overall Champion gets the gold trophy block on a 2-1-3
 * podium; every other superlative sits in a grid below with gold/silver/bronze place pills. One cel-shaded HTML
 * panel docked top-right so the chibis keep celebrating on the live island (D-18). No extra canvas (D-17).
 */
import { useEffect, useRef, type CSSProperties } from "react";
import type { Award, LobbySnapshot } from "@rewind-rumble/protocol";
import { StickerAvatar } from "@rewind-rumble/design-system";
import { AWARD_ICON, championAward, medalFor, ordinal, podiumSlots, rankedWinners, superlatives, type AwardWinner } from "./model";
import type { FinaleTvProps } from "./types";
import "./finale.css";

export function FinaleTvStage({ show, snapshot }: FinaleTvProps) {
  const champ = championAward(show.awards);
  const rest = superlatives(show.awards);
  const empty = !champ && rest.length === 0;
  return (
    <section className="fin fin-tv" data-testid="finale-tv" data-step={show.step} aria-live="polite">
      <div className="fin-card">
        <header className="fin-head">
          <h2 className="fin-title">The 2026 Wrapped Awards</h2>
          {rest.length > 0 ? <span className="fin-chip rr-numeral">{rest.length + (champ ? 1 : 0)} trophies</span> : null}
        </header>
        {empty ? (
          <p className="fin-empty" data-testid="finale-empty">
            The trophies are still being polished. Everybody take a bow!
          </p>
        ) : null}
        {champ && champ.winners.length > 0 ? <ChampionPodium award={champ} snapshot={snapshot} /> : null}
        {rest.length > 0 ? <SuperlativeGrid awards={rest} snapshot={snapshot} /> : null}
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
          {golds.map((w) => w.name).join(" & ")}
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

/** Slowly pans an overflowing list down and back on the TV (nobody can scroll a TV); still when it fits. */
function useTvAutoScroll<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let raf = 0;
    let dir = 1;
    let holdUntil = performance.now() + 2500;
    let last = performance.now();
    // Track the position as a float: per-frame steps are sub-pixel and scrollTop may round them away.
    let pos = 0;
    const tick = (now: number) => {
      const dt = now - last;
      last = now;
      const max = el.scrollHeight - el.clientHeight;
      // Flag overflow so the CSS fades the clipped edge (more trophies below).
      el.toggleAttribute("data-overflow", max > 2);
      if (!reduced && max > 2 && now >= holdUntil) {
        pos = Math.min(max, Math.max(0, pos + dir * dt * 0.03));
        el.scrollTop = pos;
        if ((dir > 0 && pos >= max) || (dir < 0 && pos <= 0)) {
          dir = -dir;
          holdUntil = now + 3000;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return ref;
}

function SuperlativeGrid({ awards, snapshot }: { awards: Award[]; snapshot: LobbySnapshot }) {
  const ref = useTvAutoScroll<HTMLUListElement>();
  return (
    <ul className="fin-grid" ref={ref} data-testid="finale-awards" aria-label="Family superlatives">
      {awards.map((award, i) => {
        const Icon = AWARD_ICON[award.id];
        return (
          <li key={award.id} className="fin-award" data-award={award.id} style={{ "--fin-i": i } as CSSProperties}>
            <header className="fin-award-head">
              <span className="fin-award-icon" aria-hidden>
                <Icon size={20} strokeWidth={2.5} />
              </span>
              <h3>{award.title}</h3>
            </header>
            <p className="fin-award-blurb">{award.blurb}</p>
            <ul className="fin-winners">
              {rankedWinners(award.winners).map((w, j) => {
                const avatar = avatarFor(snapshot, w);
                return (
                  <li key={`${w.seatId ?? w.name}-${j}`} data-medal={medalFor(w.place)}>
                    <span className="fin-place rr-numeral">{w.place}</span>
                    <StickerAvatar name={w.name} imageUrl={avatar?.selfieUrl} color={avatar?.bodyColor} size={20} />
                    <span className="fin-winner-name">{w.name}</span>
                    <b className="rr-numeral">{w.value.toLocaleString("en-US")}</b>
                  </li>
                );
              })}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}
