import { useEffect, useRef, useState } from "react";
import type { ScrapbookPhoto, ScrapbookResponse } from "@rewind-rumble/protocol";
import { resolveDemoFlag } from "../../api/ApiProvider";
import { displayPhotoUrl, PHOTO_LIMIT, PhotoCache } from "../../lib/photoCache";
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

type Slide = { displayedIndex: number; src: string };

async function decode(src: string) {
  const image = new Image();
  if (image.decode) {
    image.src = src;
    await image.decode();
  } else {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = reject;
      image.src = src;
    });
  }
}

/** One reel per photo list. An obsolete decode can never publish a slide or restart the timer. */
export function startReel(photos: ScrapbookPhoto[], display: (slide: Slide) => void) {
  const cache = new PhotoCache();
  const count = photos.length;
  let targetIndex = 0;
  let revision = 0;
  let timer: number;
  let playing = false;
  let ready = false;

  function schedule() {
    if (!ready) return;
    window.clearTimeout(timer);
    if (playing) timer = window.setTimeout(() => step(1), SCRAPBOOK_INTERVAL);
  }

  function step(delta: number) {
    window.clearTimeout(timer);
    ready = false;
    const visit = ++revision;
    targetIndex = stepPhoto(targetIndex, delta, count);
    const finish = (src?: string) => {
      if (visit !== revision || ready) return;
      if (src) display({ displayedIndex: targetIndex, src });
      ready = true;
      schedule();
    };
    // A failed or hung decode leaves the last good frame up for one interval.
    timer = window.setTimeout(() => finish(), 12000);
    void cache.prefetch(photos[targetIndex].url, undefined, true).then(async (src) => {
      if (visit !== revision || ready) return;
      await decode(src);
      finish(src);
    }).catch(() => finish());
    for (let i = 1; i <= 2 && i < count; i++) {
      void cache.prefetch(photos[stepPhoto(targetIndex, i, count)].url);
    }
  }

  step(0);
  // Leave space for the current frame and the two ahead, even on very long reels.
  for (const photo of photos.slice(3, PHOTO_LIMIT)) void cache.prefetch(photo.url);
  return {
    step,
    play(enabled: boolean) {
      playing = enabled;
      schedule();
    },
    dispose() {
      revision++;
      window.clearTimeout(timer);
      cache.dispose();
    },
  };
}

export function LobbyScrapbook({ photos }: { photos: ScrapbookPhoto[] }) {
  const [slide, setSlide] = useState<Slide | null>(null);
  const reel = useRef<ReturnType<typeof startReel> | null>(null);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const count = photos.length;
  const current = slide?.displayedIndex ?? 0;
  const photo = photos[current];
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!query) return;
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    setSlide(null);
    if (photos.length === 0) return;
    const active = startReel(photos, setSlide);
    reel.current = active;
    return () => {
      active.dispose();
      reel.current = null;
    };
  }, [photos]);
  useEffect(() => {
    reel.current?.play(autoAdvance(photos.length, paused, reduced));
  }, [photos, paused, reduced]);
  if (!photo) return null;
  // SSR has no Blob cache. On the client avoid a second no-store request for slide one.
  const initial = typeof window === "undefined" || !URL.createObjectURL ? displayPhotoUrl(photo.url) : undefined;
  const date = photoMonth(photo.happenedAt);
  return (
    <figure className="rr-scrapbook" data-testid="tv-scrapbook">
      <img key={photo.id} src={slide?.src ?? initial} decoding="async" alt="" />
      {date && <time dateTime={photo.happenedAt}>{date}</time>}
      <figcaption>{photo.caption}</figcaption>
      <footer>
        📸 2026 Scrapbook · {current + 1} / {count}
        {count > 1 && <div>
          <button type="button" onClick={() => reel.current?.step(-1)}>Prev</button>
          {!reduced && <button type="button" onClick={() => setPaused(!paused)}>{paused ? "Play" : "Pause"}</button>}
          <button type="button" onClick={() => reel.current?.step(1)}>Next</button>
        </div>}
      </footer>
    </figure>
  );
}
