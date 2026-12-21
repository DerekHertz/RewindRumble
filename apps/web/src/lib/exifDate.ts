// TIFF offsets are relative to the header inside this APP1 segment.
function tiffDate(bytes: Uint8Array): string | null {
  if (bytes.length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const order = view.getUint16(0);
  const little = order === 0x4949;
  if (!little && order !== 0x4d4d) return null;
  const u16 = (at: number) => view.getUint16(at, little);
  const u32 = (at: number) => view.getUint32(at, little);
  if (u16(2) !== 42) return null;
  const dates = new Map<number, string>();
  const root = u32(4);
  let directory = root;
  // Read only IFD0 and its direct Exif child. Ignore all next-IFD links.
  for (let depth = 0; depth < 2; depth++) {
    if (directory < 8 || directory + 2 > bytes.length) return null;
    const count = u16(directory);
    if (count > 512 || directory + 6 + count * 12 > bytes.length) return null;
    let child = 0;
    for (let i = 0; i < count; i++) {
      const entry = directory + 2 + i * 12;
      const tag = u16(entry);
      const type = u16(entry + 2);
      const size = u32(entry + 4);
      const offset = u32(entry + 8);
      if (tag === 0x8769 && depth === 0 && type === 4 && size === 1) {
        if (offset === root) return null;
        child = offset;
      }
      if (depth === 0 ? tag !== 0x0132 : tag !== 0x9003 && tag !== 0x9004) continue;
      if (type !== 2 || size < 10 || size > 20 || offset + size > bytes.length) continue;
      const stamp = String.fromCharCode(...bytes.subarray(offset, offset + size));
      if (!/^2026:\d\d:\d\d(?: \d\d:\d\d:\d\d)?\0?$/.test(stamp)) continue;
      const date = stamp.slice(0, 10).replaceAll(":", "-");
      const parsed = new Date(date);
      if (Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(date)) dates.set(tag, date);
    }
    if (!child) break;
    directory = child;
  }
  return dates.get(0x9003) ?? dates.get(0x9004) ?? dates.get(0x0132) ?? null;
}

export function extractExifDateFromJpeg(bytes: Uint8Array): string | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let pos = 2;
  while (bytes[pos] === 0xff) {
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++];
    if (marker === 0xda || marker === 0xd9 || pos + 2 > bytes.length) break;
    const length = bytes[pos] * 256 + bytes[pos + 1];
    if (length < 2 || pos + length > bytes.length) break;
    if (marker === 0xe1 && length >= 8 && String.fromCharCode(...bytes.subarray(pos + 2, pos + 8)) === "Exif\0\0") {
      const date = tiffDate(bytes.subarray(pos + 8, pos + length));
      if (date) return date;
    }
    pos += length;
  }
  return null;
}

export function fallback2026Date(lastModifiedMs: number): string {
  const d = new Date(lastModifiedMs);
  if (!Number.isFinite(d.getTime()) || d.getFullYear() < 2026) return "2026-01-01";
  if (d.getFullYear() > 2026) return "2026-12-31";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `2026-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export async function detectExif2026Date(file: File): Promise<string | null> {
  if (file.type !== "image/jpeg" && !/\.jpe?g$/i.test(file.name)) return null;
  try {
    return extractExifDateFromJpeg(new Uint8Array(await file.slice(0, 131072).arrayBuffer()));
  } catch {
    return null;
  }
}
