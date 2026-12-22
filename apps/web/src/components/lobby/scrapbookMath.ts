export const SCRAPBOOK_INTERVAL = 6500;

export function stepPhoto(index: number, delta: number, count: number) {
  return count > 0 ? ((index + delta) % count + count) % count : 0;
}

export function photoMonth(date?: string) {
  if (!date || !/^2026-\d{2}-\d{2}$/.test(date)) return null;
  const utc = new Date(date);
  if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date) return null;
  return utc.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

export function autoAdvance(count: number, paused: boolean, reduced: boolean) {
  return count > 1 && !paused && !reduced;
}
