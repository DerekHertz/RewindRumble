const dateOf = (day: number) => new Date(Date.UTC(2026, 0, day));
const format = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export const dayOfYearToLabel = (day: number) => format.format(dateOf(day));
export const dayOfYearToIso = (day: number) => dateOf(day).toISOString().slice(0, 10);
export const dayOfYearPercent = (day: number) => ((day - 1) / 364) * 100;
export const MONTH_TICKS = Array.from({ length: 12 }, (_, month) => {
  const day = 1 + (Date.UTC(2026, month, 1) - Date.UTC(2026, 0, 1)) / 86400000;
  return { day, label: dayOfYearToLabel(day).split(" ")[0] };
});
