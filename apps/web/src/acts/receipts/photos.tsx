import { useEffect, useState, useSyncExternalStore } from "react";
import type { PhotoMemeView, RevealData, ShowMedia, ShowPrompt } from "@rewind-rumble/protocol";
import { displayPhotoUrl } from "../../lib/photoCache";
import { useSentenceMine } from "../hotSeat/sentenceMine";
import { StagePhoto } from "../shared/StagePhoto";
import type { PlayActProps } from "../types";

export function zoomOrigin(id: string) {
  let hash = 0;
  for (const char of id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return `${38 + hash % 25}% ${38 + (hash >>> 8) % 25}%`;
}

type Hand = { roundId: string; photos: ShowMedia[] };
let hand: (Hand & { seatId: string }) | null = null;
const listeners = new Set<() => void>();
const snapshot = () => hand;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function noteMemeHand(seatId: string | undefined, msg: Hand) {
  if (!seatId) return;
  hand = { ...msg, seatId };
  for (const listener of listeners) listener();
}

type Photos = { prompt: ShowPrompt; meme?: PhotoMemeView };

function Caption({ media }: { media: ShowMedia }) {
  return media.caption ? <span className="rr-photo-caption">“{media.caption}”</span> : null;
}

export function Gallery({ prompt, meme, reveal }: Photos & { reveal: RevealData | null }) {
  const cards = meme ? meme.entries.map((e, i) => ({
    ...e, label: e.name ?? String(i + 1),
  })) : prompt.choices.map((c) => ({
    ...c, votes: reveal?.tally.find((row) => row.choiceId === c.id)?.count, crowned: reveal?.majorityChoiceIds.includes(c.id),
  }));
  const pages = Math.max(1, Math.ceil(cards.length / 4));
  const [page, setPage] = useState(0);
  useEffect(() => {
    if (pages === 1) return;
    const timer = window.setInterval(() => setPage((p) => p + 1), 5000);
    return () => window.clearInterval(timer);
  }, [pages]);
  const start = (page % pages) * 4;
  return <>
    <h2 className="rr-act-title">{prompt.title}</h2>
    {meme?.stage === "picking" ? <p className="rr-act-body">Pick the funniest match from the photos on your phone.</p> :
      <div className="rr-photo-grid" data-testid="photo-gallery">
        {cards.slice(start, start + 4).map(({ id, label, media, votes, crowned }) => media && (
          <figure key={id} data-winner={crowned || undefined}>
            <StagePhoto url={media.url} alt={label} />
            <figcaption>
              {crowned && "👑 "}{label}{votes !== undefined && ` · ${votes} vote${votes === 1 ? "" : "s"}`}
              <Caption media={media} />
            </figcaption>
          </figure>
        ))}
      </div>}
  </>;
}

export function PhotoPad({ prompt, meme, seatId, sendShow }: Photos & Pick<PlayActProps, "seatId" | "sendShow">) {
  const { roundId } = prompt;
  const deal = useSyncExternalStore(subscribe, snapshot, snapshot);
  const mine = useSentenceMine(seatId, roundId);
  const picking = meme?.stage === "picking";
  const photos = deal?.seatId === seatId && deal.roundId === roundId ? deal.photos : [];
  const cards = picking ? photos.map((media, i) => ({ media, id: media.mediaId, label: String(i + 1) }))
    : meme ? meme.entries.map((e, i) => ({ ...e, label: String(i + 1) })) : prompt.choices;
  if (meme?.spectatorSeatIds.includes(seatId)) return <p>Watch this round on the TV!</p>;
  return <section className="rr-quiz" data-testid="photo-pad">
    <h2 className="rr-quiz-title">{prompt.title}</h2>
    <p>{picking ? "Tap the funniest match" : "Vote for your favorite"}</p>
    <div className="rr-photo-grid" role="group" aria-label="Your answer">
      {cards.map(({ media, id, label }) => media && <button key={id} disabled={mine === id} type="button"
        onClick={() => sendShow(picking ? { type: "show-meme-pick", roundId, mediaId: id }
          : meme ? { type: "show-meme-vote", roundId, entryId: id } : { type: "show-submit-answer", roundId, choiceId: id })}>
        <img src={displayPhotoUrl(media.url, 480)} alt={`Photo ${label}`} />
        <span>{mine === id ? "Your pick" : label}<Caption media={media} /></span>
      </button>)}
    </div>
  </section>;
}
