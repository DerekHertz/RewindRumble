//! Pure-Rust metadata scrubbing. No re-encoding: we remove metadata containers
//! structurally so image pixels stay byte-identical.
//!
//! * JPEG: drop APP1 (EXIF/XMP), APP3–APP13, APP15, COM and anything after EOI
//!   (MPF secondary images); keep JFIF, ICC profile and Adobe segments. The EXIF
//!   orientation is preserved via a freshly built, orientation-only EXIF segment.
//! * PNG: drop `eXIf`, `tEXt`, `zTXt`, `iTXt`, `tIME` chunks.
//! * WebP: drop `EXIF` / `XMP ` chunks and clear their VP8X flags.
//! * HEIC/HEIF: zero out `Exif` and XMP items in place (located via `iinf`/`iloc`).
//! * MP4/MOV: zero GPS location atoms (`©xyz`, `com.apple.quicktime.location.*`).

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum StripError {
    #[error("malformed {0} structure")]
    Malformed(&'static str),
    #[error("unsupported image type {0}")]
    Unsupported(String),
}

type Result<T> = std::result::Result<T, StripError>;

fn be16(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(b.get(at..at + 2)?.try_into().ok()?))
}
fn be32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}
fn be64(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(b.get(at..at + 8)?.try_into().ok()?))
}
fn le32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

/// Strips metadata from an image, returning the cleaned bytes.
pub fn strip_image(mime: &str, data: &[u8]) -> Result<Vec<u8>> {
    match mime {
        "image/jpeg" => strip_jpeg(data),
        "image/png" => strip_png(data),
        "image/webp" => strip_webp(data),
        "image/heic" | "image/heif" => {
            let mut out = data.to_vec();
            strip_heif_in_place(&mut out)?;
            Ok(out)
        }
        other => Err(StripError::Unsupported(other.to_string())),
    }
}

// ---------------------------------------------------------------------------
// JPEG
// ---------------------------------------------------------------------------

/// Reads the EXIF orientation (tag 0x0112) from an APP1 payload (after the marker+length).
fn exif_orientation(app1: &[u8]) -> Option<u16> {
    let tiff = app1.strip_prefix(b"Exif\0\0")?;
    let le = match tiff.get(0..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let r16 = |at: usize| -> Option<u16> {
        let b: [u8; 2] = tiff.get(at..at + 2)?.try_into().ok()?;
        Some(if le { u16::from_le_bytes(b) } else { u16::from_be_bytes(b) })
    };
    let r32 = |at: usize| -> Option<u32> {
        let b: [u8; 4] = tiff.get(at..at + 4)?.try_into().ok()?;
        Some(if le { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
    };
    let ifd = r32(4)? as usize;
    let count = r16(ifd)? as usize;
    for i in 0..count.min(512) {
        let e = ifd + 2 + i * 12;
        if r16(e)? == 0x0112 {
            let v = r16(e + 8)?;
            return (1..=8).contains(&v).then_some(v);
        }
    }
    None
}

/// Minimal APP1 segment carrying only the orientation tag (big-endian TIFF).
fn orientation_segment(orientation: u16) -> Vec<u8> {
    let mut payload = Vec::with_capacity(32);
    payload.extend_from_slice(b"Exif\0\0");
    payload.extend_from_slice(b"MM\0\x2a\0\0\0\x08"); // TIFF header, IFD0 at 8
    payload.extend_from_slice(&1u16.to_be_bytes()); // 1 entry
    payload.extend_from_slice(&0x0112u16.to_be_bytes()); // Orientation
    payload.extend_from_slice(&3u16.to_be_bytes()); // SHORT
    payload.extend_from_slice(&1u32.to_be_bytes()); // count
    payload.extend_from_slice(&orientation.to_be_bytes());
    payload.extend_from_slice(&[0, 0]);
    payload.extend_from_slice(&0u32.to_be_bytes()); // no next IFD
    let mut seg = vec![0xFF, 0xE1];
    seg.extend_from_slice(&((payload.len() + 2) as u16).to_be_bytes());
    seg.extend_from_slice(&payload);
    seg
}

pub fn strip_jpeg(data: &[u8]) -> Result<Vec<u8>> {
    const E: StripError = StripError::Malformed("JPEG");
    if data.get(0..2) != Some(&[0xFF, 0xD8]) {
        return Err(E);
    }
    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(&[0xFF, 0xD8]);
    let mut orientation: Option<u16> = None;
    let mut orientation_insert_at: Option<usize> = None;
    let mut pos = 2;
    let mut saw_sos = false;
    loop {
        // Skip fill bytes before a marker.
        if pos >= data.len() {
            // Truncated before EOI: accept what we have only if image data was seen.
            if saw_sos {
                break;
            }
            return Err(E);
        }
        if data[pos] != 0xFF {
            return Err(E);
        }
        while data.get(pos + 1) == Some(&0xFF) {
            pos += 1;
        }
        let marker = *data.get(pos + 1).ok_or(E)?;
        match marker {
            0xD9 => {
                out.extend_from_slice(&[0xFF, 0xD9]);
                break; // drop everything after EOI (MPF secondary images, trailers)
            }
            0xD0..=0xD7 | 0x01 => {
                out.extend_from_slice(&data[pos..pos + 2]);
                pos += 2;
                continue;
            }
            _ => {}
        }
        let len = be16(data, pos + 2).ok_or(E)? as usize;
        if len < 2 || pos + 2 + len > data.len() {
            return Err(E);
        }
        let seg = &data[pos..pos + 2 + len];
        let payload = &seg[4..];
        let keep = match marker {
            0xE0 => true, // JFIF / JFXX
            0xE1 => {
                if orientation.is_none() {
                    orientation = exif_orientation(payload);
                }
                false
            }
            0xE2 => payload.starts_with(b"ICC_PROFILE\0"),
            0xE3..=0xED | 0xEF | 0xFE => false,
            0xEE => true, // Adobe (colour transform needed to decode)
            _ => true,
        };
        if marker != 0xE0 && orientation_insert_at.is_none() {
            orientation_insert_at = Some(out.len());
        }
        if keep {
            out.extend_from_slice(seg);
        }
        pos += 2 + len;
        if marker == 0xDA {
            saw_sos = true;
            // Entropy-coded data runs until the next real marker.
            let start = pos;
            let mut i = pos;
            while i + 1 < data.len() {
                if data[i] == 0xFF {
                    let n = data[i + 1];
                    if n != 0x00 && n != 0xFF && !(0xD0..=0xD7).contains(&n) {
                        break;
                    }
                }
                i += 1;
            }
            if i + 1 >= data.len() {
                i = data.len();
            }
            out.extend_from_slice(&data[start..i]);
            pos = i;
        }
    }
    if !saw_sos {
        return Err(E);
    }
    if let (Some(o), Some(at)) = (orientation.filter(|o| *o != 1), orientation_insert_at) {
        let seg = orientation_segment(o);
        out.splice(at..at, seg);
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------

pub fn strip_png(data: &[u8]) -> Result<Vec<u8>> {
    const E: StripError = StripError::Malformed("PNG");
    const SIG: &[u8] = b"\x89PNG\r\n\x1a\n";
    if !data.starts_with(SIG) {
        return Err(E);
    }
    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(SIG);
    let mut pos = SIG.len();
    loop {
        let len = be32(data, pos).ok_or(E)? as usize;
        let ty = data.get(pos + 4..pos + 8).ok_or(E)?;
        let end = pos.checked_add(12 + len).ok_or(E)?;
        if end > data.len() {
            return Err(E);
        }
        let drop = matches!(ty, b"eXIf" | b"tEXt" | b"zTXt" | b"iTXt" | b"tIME");
        if !drop {
            out.extend_from_slice(&data[pos..end]);
        }
        pos = end;
        if ty == b"IEND" {
            break;
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// WebP
// ---------------------------------------------------------------------------

pub fn strip_webp(data: &[u8]) -> Result<Vec<u8>> {
    const E: StripError = StripError::Malformed("WebP");
    if data.get(0..4) != Some(b"RIFF") || data.get(8..12) != Some(b"WEBP") {
        return Err(E);
    }
    let riff_end = (8 + le32(data, 4).ok_or(E)? as usize).min(data.len());
    let mut body = Vec::with_capacity(data.len());
    let mut pos = 12;
    while pos + 8 <= riff_end {
        let fourcc = &data[pos..pos + 4];
        let size = le32(data, pos + 4).ok_or(E)? as usize;
        let padded = size + (size & 1);
        let end = (pos + 8 + padded).min(riff_end);
        if pos + 8 + size > riff_end {
            return Err(E);
        }
        match fourcc {
            b"EXIF" | b"XMP " => {}
            b"VP8X" => {
                let mut chunk = data[pos..end].to_vec();
                if chunk.len() > 8 {
                    chunk[8] &= !(0x08 | 0x04); // clear EXIF + XMP flags
                }
                body.extend_from_slice(&chunk);
            }
            _ => body.extend_from_slice(&data[pos..end]),
        }
        pos = end;
    }
    let mut out = Vec::with_capacity(body.len() + 12);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&((body.len() + 4) as u32).to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(&body);
    Ok(out)
}

// ---------------------------------------------------------------------------
// ISO-BMFF helpers (HEIF / MP4 / MOV)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct BoxHdr {
    body: usize,
    end: usize,
    ty: [u8; 4],
}

/// Iterates boxes in `buf[from..to]` (absolute offsets).
fn boxes(buf: &[u8], from: usize, to: usize) -> Result<Vec<BoxHdr>> {
    const E: StripError = StripError::Malformed("ISO-BMFF");
    let mut out = Vec::new();
    let mut pos = from;
    while pos + 8 <= to {
        let size32 = be32(buf, pos).ok_or(E)? as u64;
        let ty: [u8; 4] = buf[pos + 4..pos + 8].try_into().map_err(|_| E)?;
        let (size, hdr) = match size32 {
            0 => ((to - pos) as u64, 8),
            1 => (be64(buf, pos + 8).ok_or(E)?, 16),
            s => (s, 8),
        };
        let end = pos.checked_add(usize::try_from(size).map_err(|_| E)?).ok_or(E)?;
        if size < hdr as u64 || end > to {
            return Err(E);
        }
        out.push(BoxHdr {
            body: pos + hdr,
            end,
            ty,
        });
        pos = end;
    }
    Ok(out)
}

fn read_uint(buf: &[u8], at: usize, size: usize) -> Option<u64> {
    match size {
        0 => Some(0),
        4 => be32(buf, at).map(u64::from),
        8 => be64(buf, at),
        2 => be16(buf, at).map(u64::from),
        _ => None,
    }
}

fn cstr_end(buf: &[u8], from: usize, to: usize) -> Option<usize> {
    buf.get(from..to)?.iter().position(|&b| b == 0).map(|i| from + i)
}

/// Zeroes HEIF `Exif` items and XMP (`mime` items with an XML content type).
/// Returns the number of items scrubbed.
pub fn strip_heif_in_place(buf: &mut [u8]) -> Result<usize> {
    const E: StripError = StripError::Malformed("HEIF");
    let top = boxes(buf, 0, buf.len())?;
    let meta = top.iter().find(|b| &b.ty == b"meta").ok_or(E)?;
    let children = boxes(buf, meta.body + 4, meta.end)?; // meta is a FullBox

    // iinf → item ids to scrub
    let mut targets: Vec<u32> = Vec::new();
    if let Some(iinf) = children.iter().find(|b| &b.ty == b"iinf") {
        let version = *buf.get(iinf.body).ok_or(E)?;
        let entries_at = iinf.body + 4 + if version == 0 { 2 } else { 4 };
        for infe in boxes(buf, entries_at, iinf.end)?.iter().filter(|b| &b.ty == b"infe") {
            let v = *buf.get(infe.body).ok_or(E)?;
            if v < 2 {
                continue;
            }
            let mut p = infe.body + 4;
            let id = if v == 2 {
                let id = be16(buf, p).ok_or(E)? as u32;
                p += 2;
                id
            } else {
                let id = be32(buf, p).ok_or(E)?;
                p += 4;
                id
            };
            p += 2; // protection index
            let item_type = buf.get(p..p + 4).ok_or(E)?;
            p += 4;
            let scrub = match item_type {
                b"Exif" => true,
                b"mime" => {
                    let name_end = cstr_end(buf, p, infe.end).ok_or(E)?;
                    let ct_start = name_end + 1;
                    let ct_end = cstr_end(buf, ct_start, infe.end).unwrap_or(infe.end);
                    let ct = String::from_utf8_lossy(&buf[ct_start..ct_end]).to_ascii_lowercase();
                    ct.contains("xml") || ct.contains("xmp")
                }
                _ => false,
            };
            if scrub {
                targets.push(id);
            }
        }
    }
    if targets.is_empty() {
        return Ok(0);
    }

    let idat = children.iter().find(|b| &b.ty == b"idat").map(|b| (b.body, b.end));
    let iloc = children.iter().find(|b| &b.ty == b"iloc").ok_or(E)?;
    let version = *buf.get(iloc.body).ok_or(E)?;
    let mut p = iloc.body + 4;
    let sizes = be16(buf, p).ok_or(E)?;
    p += 2;
    let offset_size = (sizes >> 12) as usize;
    let length_size = ((sizes >> 8) & 0xF) as usize;
    let base_offset_size = ((sizes >> 4) & 0xF) as usize;
    let index_size = if version == 1 || version == 2 { (sizes & 0xF) as usize } else { 0 };
    let item_count = if version < 2 {
        let c = be16(buf, p).ok_or(E)? as u32;
        p += 2;
        c
    } else {
        let c = be32(buf, p).ok_or(E)?;
        p += 4;
        c
    };
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    let mut found = 0usize;
    for _ in 0..item_count {
        let id = if version < 2 {
            let id = be16(buf, p).ok_or(E)? as u32;
            p += 2;
            id
        } else {
            let id = be32(buf, p).ok_or(E)?;
            p += 4;
            id
        };
        let method = if version == 1 || version == 2 {
            let m = be16(buf, p).ok_or(E)? & 0xF;
            p += 2;
            m
        } else {
            0
        };
        p += 2; // data_reference_index
        let base = read_uint(buf, p, base_offset_size).ok_or(E)?;
        p += base_offset_size;
        let extents = be16(buf, p).ok_or(E)?;
        p += 2;
        let wanted = targets.contains(&id);
        if wanted {
            found += 1;
        }
        for _ in 0..extents {
            p += index_size;
            let off = read_uint(buf, p, offset_size).ok_or(E)?;
            p += offset_size;
            let len = read_uint(buf, p, length_size).ok_or(E)?;
            p += length_size;
            if !wanted {
                continue;
            }
            let origin = match method {
                0 => 0u64,
                1 => idat.ok_or(E)?.0 as u64,
                _ => return Err(E),
            };
            let start = usize::try_from(origin + base + off).map_err(|_| E)?;
            let end = if len == 0 {
                if method == 1 { idat.ok_or(E)?.1 } else { return Err(E) }
            } else {
                start.checked_add(usize::try_from(len).map_err(|_| E)?).ok_or(E)?
            };
            if end > buf.len() || start > end {
                return Err(E);
            }
            ranges.push((start, end));
        }
    }
    if found != targets.len() {
        return Err(E);
    }
    for (s, e) in ranges {
        buf[s..e].fill(0);
    }
    Ok(targets.len())
}

// ---------------------------------------------------------------------------
// MP4 / MOV location scrubbing
// ---------------------------------------------------------------------------

fn is_location_key(key: &[u8]) -> bool {
    let k = String::from_utf8_lossy(key).to_ascii_lowercase();
    k.contains("location") || k.contains("gps") || k.ends_with("xyz")
}

/// Zeroes location atoms inside a `moov` box (body given as an owned slice whose
/// offsets are relative to the slice). Returns the number of atoms scrubbed.
pub fn scrub_moov_location(moov: &mut [u8]) -> Result<usize> {
    let mut scrubbed = 0;
    scrub_container(moov, 0, moov.len(), &mut scrubbed)?;
    Ok(scrubbed)
}

fn scrub_container(buf: &mut [u8], from: usize, to: usize, n: &mut usize) -> Result<()> {
    for b in boxes(buf, from, to)? {
        match &b.ty {
            b"\xa9xyz" => {
                buf[b.body..b.end].fill(0);
                *n += 1;
            }
            b"trak" | b"udta" | b"mdia" | b"minf" | b"moov" => {
                scrub_container(buf, b.body, b.end, n)?;
            }
            b"meta" => scrub_meta(buf, b, n)?,
            _ => {}
        }
    }
    Ok(())
}

fn scrub_meta(buf: &mut [u8], meta: BoxHdr, n: &mut usize) -> Result<()> {
    // QuickTime `meta` is a plain box; ISO `meta` is a FullBox (4 extra bytes).
    let children_at = if buf.get(meta.body + 4..meta.body + 8) == Some(b"hdlr")
        || buf.get(meta.body + 4..meta.body + 8) == Some(b"keys")
    {
        meta.body
    } else {
        meta.body + 4
    };
    let children = boxes(buf, children_at, meta.end)?;
    // keys: 1-based index → key name
    let mut location_indices: Vec<u32> = Vec::new();
    if let Some(keys) = children.iter().find(|b| &b.ty == b"keys") {
        let count = be32(buf, keys.body + 4).unwrap_or(0);
        let mut p = keys.body + 8;
        for idx in 1..=count {
            let Some(size) = be32(buf, p).map(|s| s as usize) else {
                break;
            };
            if size < 8 || p + size > keys.end {
                break;
            }
            if is_location_key(&buf[p + 8..p + size]) {
                location_indices.push(idx);
            }
            p += size;
        }
    }
    if let Some(ilst) = children.iter().find(|b| &b.ty == b"ilst") {
        for item in boxes(buf, ilst.body, ilst.end)? {
            let as_index = u32::from_be_bytes(item.ty);
            if &item.ty == b"\xa9xyz" || location_indices.contains(&as_index) {
                buf[item.body..item.end].fill(0);
                *n += 1;
            }
        }
    }
    Ok(())
}

/// Scrubs location metadata from an MP4/MOV file in place by rewriting only the
/// `moov` box (same length). Returns the number of atoms scrubbed.
pub fn scrub_video_file(path: &std::path::Path) -> std::io::Result<usize> {
    use std::io::{Read, Seek, SeekFrom, Write};
    let mut f = std::fs::OpenOptions::new().read(true).write(true).open(path)?;
    let file_len = f.metadata()?.len();
    let mut pos = 0u64;
    let invalid = || std::io::Error::new(std::io::ErrorKind::InvalidData, "malformed MP4/MOV");
    while pos + 8 <= file_len {
        f.seek(SeekFrom::Start(pos))?;
        let mut hdr = [0u8; 16];
        f.read_exact(&mut hdr[..8])?;
        let size32 = u32::from_be_bytes(hdr[0..4].try_into().map_err(|_| invalid())?) as u64;
        let ty: [u8; 4] = hdr[4..8].try_into().map_err(|_| invalid())?;
        let size = match size32 {
            0 => file_len - pos,
            1 => {
                f.read_exact(&mut hdr[8..16])?;
                u64::from_be_bytes(hdr[8..16].try_into().map_err(|_| invalid())?)
            }
            s => s,
        };
        if size < 8 || pos + size > file_len {
            return Err(invalid());
        }
        if &ty == b"moov" {
            if size > 64 * 1024 * 1024 {
                return Err(invalid());
            }
            f.seek(SeekFrom::Start(pos))?;
            let mut moov = vec![0u8; size as usize];
            f.read_exact(&mut moov)?;
            let hdr_len = if size32 == 1 { 16 } else { 8 };
            let mut body = moov.split_off(hdr_len);
            let n = scrub_moov_location(&mut body).map_err(|_| invalid())?;
            if n > 0 {
                f.seek(SeekFrom::Start(pos + hdr_len as u64))?;
                f.write_all(&body)?;
                f.sync_all()?;
            }
            return Ok(n);
        }
        pos += size;
    }
    Err(invalid())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bx(ty: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut v = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        v.extend_from_slice(ty);
        v.extend_from_slice(body);
        v
    }

    fn contains(hay: &[u8], needle: &[u8]) -> bool {
        hay.windows(needle.len()).any(|w| w == needle)
    }

    /// Hand-built baseline-ish JPEG skeleton (structure only).
    fn fake_jpeg(extra_segments: &[Vec<u8>]) -> Vec<u8> {
        let mut v = vec![0xFF, 0xD8];
        v.extend_from_slice(&[0xFF, 0xE0, 0x00, 0x10]);
        v.extend_from_slice(b"JFIF\0\x01\x01\0\0\x01\0\x01\0\0");
        for s in extra_segments {
            v.extend_from_slice(s);
        }
        v.extend_from_slice(&[0xFF, 0xDB, 0x00, 0x04, 0x00, 0x01]); // tiny DQT-ish
        v.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x03, 0x00]); // SOS
        v.extend_from_slice(&[0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD0, 0x56]); // entropy w/ stuffing + RST
        v.extend_from_slice(&[0xFF, 0xD9]);
        v
    }

    fn app(marker: u8, payload: &[u8]) -> Vec<u8> {
        let mut v = vec![0xFF, marker];
        v.extend_from_slice(&((payload.len() + 2) as u16).to_be_bytes());
        v.extend_from_slice(payload);
        v
    }

    fn exif_with_orientation(o: u16, extra: &[u8]) -> Vec<u8> {
        let mut p = b"Exif\0\0II\x2a\0\x08\0\0\0".to_vec();
        p.extend_from_slice(&1u16.to_le_bytes());
        p.extend_from_slice(&0x0112u16.to_le_bytes());
        p.extend_from_slice(&3u16.to_le_bytes());
        p.extend_from_slice(&1u32.to_le_bytes());
        p.extend_from_slice(&o.to_le_bytes());
        p.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
        p.extend_from_slice(extra);
        p
    }

    #[test]
    fn jpeg_strips_exif_xmp_comments_and_trailers_but_keeps_orientation_and_icc() {
        let mut input = fake_jpeg(&[
            app(0xE1, &exif_with_orientation(6, b"GPS-SECRET-37.7749")),
            app(0xE1, b"http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPS-SECRET</x:xmpmeta>"),
            app(0xE2, b"ICC_PROFILE\0\x01\x01profile"),
            app(0xED, b"Photoshop 3.0\0GPS-SECRET"),
            app(0xFE, b"comment GPS-SECRET"),
        ]);
        input.extend_from_slice(b"TRAILING-GPS-SECRET");
        let out = strip_jpeg(&input).unwrap();
        assert!(!contains(&out, b"GPS-SECRET"));
        assert!(contains(&out, b"ICC_PROFILE"));
        assert!(contains(&out, b"JFIF"));
        assert_eq!(&out[out.len() - 2..], &[0xFF, 0xD9]);
        // Orientation preserved in a minimal EXIF right after JFIF.
        let exif_at = out.windows(6).position(|w| w == b"Exif\0\0").unwrap();
        assert_eq!(exif_orientation(&out[exif_at..]), Some(6));
        // Entropy data (with stuffed 0xFF00 and RST) intact.
        assert!(contains(&out, &[0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD0, 0x56, 0xFF, 0xD9]));
    }

    #[test]
    fn jpeg_without_orientation_gets_no_exif() {
        let input = fake_jpeg(&[app(0xE1, &exif_with_orientation(1, b"x"))]);
        let out = strip_jpeg(&input).unwrap();
        assert!(!contains(&out, b"Exif"));
    }

    #[test]
    fn rejects_non_jpeg() {
        assert!(strip_jpeg(b"<script>alert(1)</script>").is_err());
        assert!(strip_jpeg(&[0xFF, 0xD8, 0xFF, 0xE0, 0xFF, 0xFF]).is_err());
    }

    #[test]
    fn png_drops_text_and_exif_chunks() {
        let chunk = |ty: &[u8; 4], data: &[u8]| {
            let mut v = (data.len() as u32).to_be_bytes().to_vec();
            v.extend_from_slice(ty);
            v.extend_from_slice(data);
            v.extend_from_slice(&[0, 0, 0, 0]);
            v
        };
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.extend(chunk(b"IHDR", &[0; 13]));
        png.extend(chunk(b"eXIf", b"MM\0*GPS-SECRET"));
        png.extend(chunk(b"tEXt", b"Comment\0GPS-SECRET"));
        png.extend(chunk(b"IDAT", b"pixels"));
        png.extend(chunk(b"IEND", b""));
        png.extend_from_slice(b"junk");
        let out = strip_png(&png).unwrap();
        assert!(!contains(&out, b"GPS-SECRET"));
        assert!(contains(&out, b"IDAT"));
        assert!(out.ends_with(b"IEND\0\0\0\0"));
    }

    #[test]
    fn webp_drops_exif_and_clears_flags() {
        let chunk = |ty: &[u8; 4], data: &[u8]| {
            let mut v = ty.to_vec();
            v.extend_from_slice(&(data.len() as u32).to_le_bytes());
            v.extend_from_slice(data);
            if data.len() % 2 == 1 {
                v.push(0);
            }
            v
        };
        let mut body = b"WEBP".to_vec();
        body.extend(chunk(b"VP8X", &[0x0C, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
        body.extend(chunk(b"VP8L", b"pixels!"));
        body.extend(chunk(b"EXIF", b"GPS-SECRET"));
        body.extend(chunk(b"XMP ", b"GPS-SECRET"));
        let mut webp = b"RIFF".to_vec();
        webp.extend_from_slice(&(body.len() as u32).to_le_bytes());
        webp.extend(body);
        let out = strip_webp(&webp).unwrap();
        assert!(!contains(&out, b"GPS-SECRET"));
        assert_eq!(out[20] & 0x0C, 0, "VP8X EXIF/XMP flags cleared");
        assert_eq!(le32(&out, 4).unwrap() as usize, out.len() - 8);
    }

    fn fake_heic(exif_payload: &[u8]) -> Vec<u8> {
        let ftyp = bx(b"ftyp", b"heic\0\0\0\0mif1heic");
        // infe v2: id=1 type=Exif ; id=2 type=hvc1
        let mut infe1 = vec![2, 0, 0, 0];
        infe1.extend_from_slice(&1u16.to_be_bytes());
        infe1.extend_from_slice(&0u16.to_be_bytes());
        infe1.extend_from_slice(b"Exif\0");
        let mut infe2 = vec![2, 0, 0, 0];
        infe2.extend_from_slice(&2u16.to_be_bytes());
        infe2.extend_from_slice(&0u16.to_be_bytes());
        infe2.extend_from_slice(b"hvc1\0");
        let mut iinf_body = vec![0, 0, 0, 0];
        iinf_body.extend_from_slice(&2u16.to_be_bytes());
        iinf_body.extend(bx(b"infe", &infe1));
        iinf_body.extend(bx(b"infe", &infe2));
        let iinf = bx(b"iinf", &iinf_body);

        // Build with placeholder offsets, then patch once mdat position is known.
        let build = |exif_off: u32, pix_off: u32| {
            let mut iloc_body = vec![1, 0, 0, 0]; // version 1
            iloc_body.extend_from_slice(&0x4400u16.to_be_bytes()); // off=4, len=4, base=0, idx=0
            iloc_body.extend_from_slice(&2u16.to_be_bytes());
            for (id, off, len) in [(1u16, exif_off, exif_payload.len() as u32), (2, pix_off, 6)] {
                iloc_body.extend_from_slice(&id.to_be_bytes());
                iloc_body.extend_from_slice(&0u16.to_be_bytes()); // method 0
                iloc_body.extend_from_slice(&0u16.to_be_bytes()); // data ref
                iloc_body.extend_from_slice(&1u16.to_be_bytes()); // 1 extent
                iloc_body.extend_from_slice(&off.to_be_bytes());
                iloc_body.extend_from_slice(&len.to_be_bytes());
            }
            let mut meta_body = vec![0, 0, 0, 0];
            meta_body.extend(bx(b"hdlr", &[0; 24]));
            meta_body.extend(iinf.clone());
            meta_body.extend(bx(b"iloc", &iloc_body));
            let meta = bx(b"meta", &meta_body);
            let mut mdat_body = exif_payload.to_vec();
            mdat_body.extend_from_slice(b"PIXELS");
            let mut file = ftyp.clone();
            file.extend(meta);
            let mdat_body_at = file.len() + 8;
            file.extend(bx(b"mdat", &mdat_body));
            (file, mdat_body_at)
        };
        let (_, at) = build(0, 0);
        let (file, _) = build(at as u32, (at + exif_payload.len()) as u32);
        file
    }

    #[test]
    fn heif_exif_item_is_zeroed_in_place() {
        let mut heic = fake_heic(b"\0\0\0\0MM\0*GPS-SECRET-LAT-LON");
        let before = heic.len();
        assert!(infer::is_image(&heic));
        let n = strip_heif_in_place(&mut heic).unwrap();
        assert_eq!(n, 1);
        assert_eq!(heic.len(), before);
        assert!(!contains(&heic, b"GPS-SECRET"));
        assert!(contains(&heic, b"PIXELS"));
    }

    #[test]
    fn heif_without_meta_is_rejected() {
        let mut f = bx(b"ftyp", b"heic\0\0\0\0mif1heic");
        f.extend(bx(b"mdat", b"x"));
        assert!(strip_heif_in_place(&mut f).is_err());
    }

    #[test]
    fn moov_location_atoms_are_scrubbed() {
        let xyz = bx(b"\xa9xyz", b"\x00\x12\x15\xc7+37.7749-122.4194/");
        let udta = bx(b"udta", &xyz);
        // QuickTime-style meta with keys + ilst
        let key = {
            let name = b"com.apple.quicktime.location.ISO6709";
            let mut k = ((name.len() + 8) as u32).to_be_bytes().to_vec();
            k.extend_from_slice(b"mdta");
            k.extend_from_slice(name);
            k
        };
        let mut keys_body = vec![0, 0, 0, 0];
        keys_body.extend_from_slice(&1u32.to_be_bytes());
        keys_body.extend(key);
        let data = bx(b"data", b"\0\0\0\x01\0\0\0\0+37.7749-122.4194+010.000/");
        let item = bx(&1u32.to_be_bytes(), &data);
        let mut meta_body = bx(b"hdlr", &[0; 24]);
        meta_body.extend(bx(b"keys", &keys_body));
        meta_body.extend(bx(b"ilst", &item));
        let meta = bx(b"meta", &meta_body);
        let mut moov_body = bx(b"mvhd", &[0; 100]);
        moov_body.extend(udta);
        moov_body.extend(meta);
        let n = scrub_moov_location(&mut moov_body).unwrap();
        assert_eq!(n, 2);
        assert!(!contains(&moov_body, b"37.7749"));
        assert!(contains(&moov_body, b"com.apple.quicktime.location.ISO6709"));
    }
}
