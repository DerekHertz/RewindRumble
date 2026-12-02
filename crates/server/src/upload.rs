//! Streaming multipart uploads: bytes go straight to a temp file while the
//! first chunk is sniffed for magic bytes; size limits are enforced as we go.

use std::path::{Path, PathBuf};

use axum::extract::multipart::Field;
use tokio::io::AsyncWriteExt;

use crate::error::{ApiError, ApiResult};
use crate::model::MediaKind;
use crate::strip;

const SNIFF_BYTES: usize = 8 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UploadPolicy {
    /// Images only.
    Selfie,
    /// Photos and videos.
    Media,
    /// Images only (GM-uploaded bingo proof photos).
    Photo,
}

#[derive(Debug, Clone, Copy)]
pub struct UploadLimits {
    pub max_photo_bytes: u64,
    pub max_video_bytes: u64,
    /// Remaining global disk quota.
    pub quota_remaining: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sniffed {
    pub kind: MediaKind,
    pub mime: &'static str,
    pub ext: &'static str,
}

/// Allow-list based purely on content (magic bytes) — never on the client's
/// filename or `Content-Type`.
pub fn sniff(head: &[u8]) -> Option<Sniffed> {
    let lower: Vec<u8> = head.iter().take(SNIFF_BYTES).map(u8::to_ascii_lowercase).collect();
    let has = |needle: &[u8]| lower.windows(needle.len()).any(|w| w == needle);
    // Refuse obvious polyglots (HTML/SVG/script smuggled into an "image").
    if has(b"<script") || has(b"<html") || has(b"<svg") || has(b"<!doctype") {
        return None;
    }
    let (kind, mime, ext) = match infer::get(head)?.mime_type() {
        "image/jpeg" => (MediaKind::Photo, "image/jpeg", "jpg"),
        "image/png" => (MediaKind::Photo, "image/png", "png"),
        "image/webp" => (MediaKind::Photo, "image/webp", "webp"),
        "image/heif" | "image/heic" => (MediaKind::Photo, "image/heic", "heic"),
        "video/mp4" | "video/x-m4v" => (MediaKind::Video, "video/mp4", "mp4"),
        "video/quicktime" => (MediaKind::Video, "video/quicktime", "mov"),
        "video/webm" => (MediaKind::Video, "video/webm", "webm"),
        _ => return None,
    };
    Some(Sniffed { kind, mime, ext })
}

/// A sniffed upload sitting in the temp dir; deleted on drop unless persisted.
#[derive(Debug)]
pub struct TempUpload {
    pub path: PathBuf,
    pub sniffed: Sniffed,
    pub size: u64,
    keep: bool,
}

impl Drop for TempUpload {
    fn drop(&mut self) {
        if !self.keep {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// Per-kind size cap before the global quota is applied (0 = kind not allowed).
fn base_limit(kind: Option<MediaKind>, policy: UploadPolicy, limits: &UploadLimits) -> u64 {
    match (policy, kind) {
        (UploadPolicy::Selfie | UploadPolicy::Photo, Some(MediaKind::Video)) => 0,
        (UploadPolicy::Selfie | UploadPolicy::Photo, _) | (_, Some(MediaKind::Photo)) => limits.max_photo_bytes,
        (UploadPolicy::Media, Some(MediaKind::Video)) => limits.max_video_bytes,
        (UploadPolicy::Media, None) => limits.max_photo_bytes.max(limits.max_video_bytes),
    }
}

fn over_limit(kind: Option<MediaKind>, base: u64, limits: &UploadLimits) -> ApiError {
    if limits.quota_remaining < base {
        return quota_exceeded();
    }
    let what = match kind {
        Some(MediaKind::Video) => "Video",
        Some(MediaKind::Photo) => "Photo",
        None => "File",
    };
    ApiError::too_large(format!("{what} is too large (limit {} MB)", base / (1024 * 1024)))
}

/// Streams a multipart `file` field into `tmp_dir`, validating magic bytes and size.
pub async fn receive_file(
    mut field: Field<'_>,
    tmp_dir: &Path,
    policy: UploadPolicy,
    limits: UploadLimits,
) -> ApiResult<TempUpload> {
    tokio::fs::create_dir_all(tmp_dir).await?;
    let path = tmp_dir.join(format!("{}.part", uuid::Uuid::new_v4().simple()));
    let mut file = tokio::fs::File::create(&path).await?;
    // Guard owns cleanup from here on.
    let mut upload = TempUpload {
        path,
        sniffed: Sniffed {
            kind: MediaKind::Photo,
            mime: "",
            ext: "",
        },
        size: 0,
        keep: false,
    };

    let mut head: Vec<u8> = Vec::with_capacity(SNIFF_BYTES);
    let mut sniffed: Option<Sniffed> = None;
    let mut base = base_limit(None, policy, &limits);

    loop {
        let chunk = field.chunk().await?;
        let done = chunk.is_none();
        if let Some(bytes) = &chunk {
            upload.size += bytes.len() as u64;
            if upload.size > base.min(limits.quota_remaining) {
                return Err(over_limit(sniffed.map(|s| s.kind), base, &limits));
            }
            if sniffed.is_none() {
                let take = (SNIFF_BYTES - head.len()).min(bytes.len());
                head.extend_from_slice(&bytes[..take]);
            }
            file.write_all(bytes).await?;
        }
        if sniffed.is_none() && (head.len() >= SNIFF_BYTES || done) {
            if head.is_empty() {
                return Err(ApiError::bad_request("empty_file", "The uploaded file is empty"));
            }
            let s = sniff(&head).ok_or_else(|| {
                ApiError::bad_request(
                    "unsupported_file_type",
                    match policy {
                        UploadPolicy::Selfie => "Selfies must be a JPEG, PNG, WebP or HEIC photo",
                        UploadPolicy::Photo => "Proof pictures must be a JPEG, PNG, WebP or HEIC photo",
                        UploadPolicy::Media => {
                            "Only photos (JPEG, PNG, WebP, HEIC) and videos (MP4, MOV, WebM) are allowed"
                        }
                    },
                )
            })?;
            base = base_limit(Some(s.kind), policy, &limits);
            if base == 0 {
                return Err(ApiError::bad_request(
                    "unsupported_file_type",
                    match policy {
                        UploadPolicy::Photo => "Proof pictures must be a photo, not a video",
                        _ => "Selfies must be a photo, not a video",
                    },
                ));
            }
            if upload.size > base.min(limits.quota_remaining) {
                return Err(over_limit(Some(s.kind), base, &limits));
            }
            sniffed = Some(s);
        }
        if done {
            break;
        }
    }
    file.flush().await?;
    file.sync_all().await?;
    drop(file);
    upload.sniffed = sniffed.expect("sniffed before completion");
    Ok(upload)
}

/// Reads a small text field (caption etc.), bounded to `max_bytes`.
pub async fn read_text_field(mut field: Field<'_>, max_bytes: usize) -> ApiResult<String> {
    let mut buf = Vec::new();
    while let Some(chunk) = field.chunk().await? {
        buf.extend_from_slice(&chunk);
        if buf.len() > max_bytes {
            return Err(ApiError::bad_request("field_too_long", "A text field is too long"));
        }
    }
    String::from_utf8(buf).map_err(|_| ApiError::bad_request("invalid_text", "Text must be UTF-8"))
}

/// The `507` every quota check returns.
pub fn quota_exceeded() -> ApiError {
    ApiError::new(
        axum::http::StatusCode::INSUFFICIENT_STORAGE,
        "disk_quota_exceeded",
        "The game's upload storage is full — ask the host to free some space",
    )
}

/// A metadata-scrubbed upload, still in the temp dir (deleted on drop) until
/// [`Scrubbed::install`] moves it to its final path. `size` is the exact
/// number of bytes that will be stored.
#[derive(Debug)]
pub struct Scrubbed {
    file: TempUpload,
    pub size: u64,
    pub exif_stripped: bool,
}

impl Scrubbed {
    pub fn sniffed(&self) -> Sniffed {
        self.file.sniffed
    }

    /// Moves the file to `dest`, creating its directory. Callers hold the store
    /// lock and have just re-checked token, member, limits and quota, so a
    /// file (or `submissions/<memberId>/`) never appears for a member who was
    /// deleted, or a token that was rotated, while the body was streaming.
    pub fn install(mut self, dest: &Path) -> std::io::Result<()> {
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::rename(&self.file.path, dest)?;
        self.file.keep = true;
        Ok(())
    }
}

/// Scrubs metadata from a temp upload without leaving the temp dir.
pub async fn scrub(mut upload: TempUpload) -> ApiResult<Scrubbed> {
    let src = upload.path.clone();
    let sniffed = upload.sniffed;
    let (path, size, exif_stripped) = tokio::task::spawn_blocking(move || -> ApiResult<(PathBuf, u64, bool)> {
        match sniffed.kind {
            MediaKind::Photo => {
                let data = std::fs::read(&src)?;
                let cleaned = strip::strip_image(sniffed.mime, &data).map_err(|e| {
                    ApiError::bad_request(
                        "invalid_image",
                        format!("That photo couldn't be processed safely ({e}). Try exporting it as JPEG."),
                    )
                })?;
                let out = src.with_extension("clean.part");
                crate::store::atomic_write(&out, &cleaned)?;
                Ok((out, cleaned.len() as u64, true))
            }
            MediaKind::Video => {
                // WebM has no standard GPS atom; MP4/MOV get their location atoms zeroed.
                let stripped = match sniffed.mime {
                    "video/webm" => true,
                    _ => strip::scrub_video_file(&src).is_ok(),
                };
                let size = std::fs::metadata(&src)?.len();
                Ok((src, size, stripped))
            }
        }
    })
    .await
    .map_err(ApiError::internal)??;
    // A photo was rewritten to `path`; dropping the original guard deletes the raw upload.
    let file = if path == upload.path {
        upload.size = size;
        upload
    } else {
        TempUpload {
            path,
            sniffed,
            size,
            keep: false,
        }
    };
    Ok(Scrubbed {
        file,
        size,
        exif_stripped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniff_allow_list() {
        assert_eq!(sniff(&[0xFF, 0xD8, 0xFF, 0xE0, 0, 0]).unwrap().mime, "image/jpeg");
        assert_eq!(sniff(b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR").unwrap().ext, "png");
        assert!(sniff(b"MZ\x90\0\x03\0\0\0\x04\0\0\0\xff\xff").is_none());
        assert!(sniff(b"<script>alert(1)</script>").is_none());
        assert!(sniff(b"<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"/>").is_none());
        assert!(sniff(b"GIF89a\x01\0\x01\0").is_none(), "GIF not allowed");
        assert!(sniff(b"%PDF-1.7").is_none());
        // JPEG magic followed by smuggled HTML is refused.
        let mut poly = vec![0xFF, 0xD8, 0xFF, 0xE0];
        poly.extend_from_slice(b"<html><script>alert(1)</script>");
        assert!(sniff(&poly).is_none());
        let mut mp4 = vec![0, 0, 0, 0x18];
        mp4.extend_from_slice(b"ftypmp42\0\0\0\0mp42isom");
        assert_eq!(sniff(&mp4).unwrap().kind, MediaKind::Video);
        let mut mov = vec![0, 0, 0, 0x14];
        mov.extend_from_slice(b"ftypqt  \0\0\0\0qt  ");
        assert_eq!(sniff(&mov).unwrap().mime, "video/quicktime");
    }
}
