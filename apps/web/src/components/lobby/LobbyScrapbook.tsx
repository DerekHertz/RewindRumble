import { useEffect, useState } from "react";
import type { ScrapbookPhoto, ScrapbookResponse } from "@rewind-rumble/protocol";
import { resolveDemoFlag } from "../../api/ApiProvider";
import { autoAdvance, photoMonth, SCRAPBOOK_INTERVAL, stepPhoto } from "./scrapbookMath";

export async function loadScrapbook(signal: AbortSignal): Promise<ScrapbookPhoto[]> {
  try {
    if (resolveDemoFlag(window.location.search, window.sessionStorage)) return [];
    const response = await fetch("/api/room/scrapbook", { signal, cache: "no-store" });
    if (!response.ok) return [];
    const data: ScrapbookResponse = await response.json();
    return Array.isArray(data.photos) ? data.photos : [];
  } catch {
    return [];
  }
}

export function useScrapbook(active: boolean) {
  const [photos, setPhotos] = useState<ScrapbookPhoto[]>([]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void loadScrapbook(controller.signal).then((next) => {
      if (!controller.signal.aborted) setPhotos(next);
    });
    return () => {
      controller.abort();
      setPhotos([]);
    };
  }, [active]);
  return photos;
}

export function LobbyScrapbook({ photos }: { photos: ScrapbookPhoto[] }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const count = photos.length;
  const current = stepPhoto(index, 0, count);
  const photo = photos[current];
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!autoAdvance(count, paused, reduced)) return;
    const timer = window.setTimeout(() => setIndex(stepPhoto(current, 1, count)), SCRAPBOOK_INTERVAL);
    return () => window.clearTimeout(timer);
  }, [count, current, paused, reduced]);
  if (!photo) return null;
  const date = photoMonth(photo.happenedAt);
  return (
    <figure className="rr-scrapbook" data-testid="tv-scrapbook">
      <img key={photo.id} src={photo.url} alt="" />
      {date && <time dateTime={photo.happenedAt}>{date}</time>}
      <figcaption>{photo.caption}</figcaption>
      <footer>
        📸 2026 Scrapbook · {current + 1} / {count}
        {count > 1 && <div>
          <button type="button" onClick={() => setIndex(stepPhoto(current, -1, count))}>Prev</button>
          {!reduced && <button type="button" onClick={() => setPaused(!paused)}>{paused ? "Play" : "Pause"}</button>}
          <button type="button" onClick={() => setIndex(stepPhoto(current, 1, count))}>Next</button>
        </div>}
      </footer>
    </figure>
  );
}
