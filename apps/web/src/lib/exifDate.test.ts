import { expect, it, vi } from "vitest";
import { detectExif2026Date, extractExifDateFromJpeg, fallback2026Date } from "./exifDate";

function jpeg(little: boolean, date = "2026:04:02") {
  const bytes = new Uint8Array(140);
  bytes.set([255, 216, 255, 225, 0, 136, 69, 120, 105, 102, 0, 0]);
  const view = new DataView(bytes.buffer, 12);
  const word = (i: number, n: number) => view.setUint16(i, n, little);
  const long = (i: number, n: number) => view.setUint32(i, n, little);
  const entry = (i: number, tag: number, offset: number, text?: string) => {
    word(i, tag);
    word(i + 2, text ? 2 : 4);
    long(i + 4, text ? 20 : 1);
    long(i + 8, offset);
    if (text) bytes.set(new TextEncoder().encode(text + " 11:22:33"), offset + 12);
  };
  word(0, little ? 0x4949 : 0x4d4d);
  word(2, 42);
  long(4, 8);
  word(8, 2);
  entry(10, 0x132, 68, "2026:01:01");
  entry(22, 0x8769, 38);
  word(38, 2);
  entry(40, 0x9004, 88, "2026:02:02");
  entry(52, 0x9003, 108, date);
  return bytes;
}

it.each([true, false])("prefers Original, then Digitized, then IFD0 (little endian %s)", (little) => {
  const bytes = jpeg(little);
  expect(extractExifDateFromJpeg(bytes)).toBe("2026-04-02");
  bytes[120] = 0;
  expect(extractExifDateFromJpeg(bytes)).toBe("2026-02-02");
  bytes[100] = 0;
  expect(extractExifDateFromJpeg(bytes)).toBe("2026-01-01");
});

it("rejects impossible dates, other years, truncation, cycles and oversized directories", () => {
  for (const date of ["2026:02:30", "2025:03:01", "2027:01:01"]) {
    const bytes = jpeg(false, date);
    bytes.fill(0, 80, 120);
    expect(extractExifDateFromJpeg(bytes)).toBeNull();
  }
  const bytes = jpeg(true);
  for (let n = 0; n < bytes.length; n++) expect(extractExifDateFromJpeg(bytes.slice(0, n))).toBeNull();
  bytes[42] = 8;
  expect(extractExifDateFromJpeg(bytes)).toBeNull();
  bytes[21] = 255;
  expect(extractExifDateFromJpeg(bytes)).toBeNull();
});

it("reads at most 128 KiB from JPEGs", async () => {
  const file = new File([jpeg(true)], "camera.JPG");
  const slice = vi.spyOn(file, "slice");
  expect(await detectExif2026Date(file)).toBe("2026-04-02");
  expect(slice).toHaveBeenCalledWith(0, 131072);
  expect(await detectExif2026Date(new File([jpeg(true)], "other.png"))).toBeNull();
});

it("clamps local calendar days", () => {
  expect(fallback2026Date(new Date(2026, 5, 7, 23).getTime())).toBe("2026-06-07");
  expect(fallback2026Date(new Date(2025, 11, 31).getTime())).toBe("2026-01-01");
  expect(fallback2026Date(new Date(2027, 0, 1).getTime())).toBe("2026-12-31");
  expect(fallback2026Date(NaN)).toBe("2026-01-01");
});
