import { expect, it } from "vitest";
import { dayOfYearToLabel, dayOfYearToIso, dayOfYearPercent, MONTH_TICKS } from "./timelineDate";

it("maps 2026 without timezone shifts or leap days", () => {
  expect(dayOfYearToLabel(182)).toBe("Jul 1");
  expect(dayOfYearToIso(60)).toBe("2026-03-01");
  expect(dayOfYearToIso(365)).toBe("2026-12-31");
  expect([1,365].map(dayOfYearPercent)).toEqual([0,100]);
  expect(MONTH_TICKS).toHaveLength(12);
});
