export function displayPhotoUrl(url: string, width: 480 | 960 | 1600 = 1600): string {
  const match = /^(\/api\/(?:room|gm)\/media\/[^/?#]+\/file)(?:\?([^#]*))?(#.*)?$/.exec(url);
  if (!match) return url;
  const params = new URLSearchParams(match[2]);
  params.set("w", String(width));
  return match[1] + "?" + params + (match[3] ?? "");
}

export const PHOTO_LIMIT = 60;

/** Owned by one mounted reel. Only its authorized list is ever queued. */
export class PhotoCache {
  private readonly blobs = new Map<string, string>();
  private readonly pending = new Map<string, Promise<string>>();
  private readonly queue = new Map<string, () => void>();
  private urgent?: string;
  private readonly controller = new AbortController();
  private active = 0;

  prefetch(url: string, signal?: AbortSignal, urgent = false): Promise<string> {
    const src = displayPhotoUrl(url);
    if (typeof window === "undefined" || !URL.createObjectURL || !URL.revokeObjectURL ||
        this.controller.signal.aborted || signal?.aborted) return Promise.resolve(src);
    const cached = this.blobs.get(src);
    if (cached) return Promise.resolve(cached);
    if (urgent) this.urgent = src;
    const pending = this.pending.get(src);
    if (pending) return pending;
    const result = this.load(src, signal);
    this.pending.set(src, result);
    return result;
  }

  private async load(src: string, signal?: AbortSignal) {
    if (this.active >= 2) await new Promise<void>((resume) => this.queue.set(src, resume));
    else this.active++;
    try {
      return await this.fetchBlob(src, signal);
    } finally {
      this.pending.delete(src);
      // Hand the slot directly to the next fetch, prioritizing manual navigation.
      const next = this.urgent && this.queue.has(this.urgent) ? this.urgent : this.queue.keys().next().value;
      if (next !== undefined) {
        this.queue.get(next)!();
        this.queue.delete(next);
      } else this.active--;
    }
  }

  private async fetchBlob(src: string, external?: AbortSignal) {
    if (this.controller.signal.aborted || external?.aborted) return src;
    try {
      const signals = [this.controller.signal, AbortSignal.timeout(12000)];
      if (external) signals.push(external);
      const signal = AbortSignal.any(signals);
      const response = await fetch(src, { cache: "no-store", signal });
      if (!response.ok) return src;
      const blob = await response.blob();
      if (signal.aborted) return src;
      const objectUrl = URL.createObjectURL(blob);
      if (this.blobs.size >= PHOTO_LIMIT) {
        const oldest = this.blobs.keys().next().value!;
        URL.revokeObjectURL(this.blobs.get(oldest)!);
        this.blobs.delete(oldest);
      }
      this.blobs.set(src, objectUrl);
      return objectUrl;
    } catch {
      return src;
    }
  }

  dispose() {
    this.controller.abort();
    for (const url of this.blobs.values()) URL.revokeObjectURL(url);
    this.blobs.clear();
  }
}
