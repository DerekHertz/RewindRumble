//! Serving stored uploads with HTTP Range support (video scrubbing) and
//! defensive headers.

use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::UNIX_EPOCH;

use axum::body::{Body, Bytes};
use axum::extract::Request;
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use image::{
    codecs::{jpeg::JpegEncoder, png::PngEncoder},
    imageops::FilterType,
    DynamicImage, ImageDecoder, ImageEncoder, ImageReader,
};
use tokio::sync::{watch, Semaphore};
use tower::ServiceExt;
use tower_http::services::ServeFile;

use crate::error::ApiError;

const CACHE_BYTES: usize = 64 * 1024 * 1024;
type PhotoKey = (PathBuf, u64, u64, u32);

#[derive(Clone)]
struct Photo {
    bytes: Bytes,
    mime: &'static str,
}

#[derive(Default)]
struct Entries {
    fifo: VecDeque<(PhotoKey, Photo)>,
    bytes: usize,
}

impl Entries {
    fn get(&self, key: &PhotoKey) -> Option<Photo> {
        self.fifo.iter().find(|(k, _)| k == key).map(|(_, p)| p.clone())
    }

    fn insert(&mut self, key: PhotoKey, photo: Photo, limit: usize) {
        if photo.bytes.len() > limit || self.get(&key).is_some() {
            return;
        }
        while self.bytes + photo.bytes.len() > limit {
            let Some((_, old)) = self.fifo.pop_front() else { break };
            self.bytes -= old.bytes.len();
        }
        self.bytes += photo.bytes.len();
        self.fifo.push_back((key, photo));
    }
}

pub(crate) type WarmList = OnceLock<watch::Sender<HashSet<String>>>;

/// Only encoded bytes are shared. Readers must authorize each request independently.
pub struct DisplayPhotoCache {
    entries: watch::Sender<Entries>,
    decoders: Arc<Semaphore>,
    warmer: Semaphore,
    pub(crate) scrapbook: WarmList,
    pub(crate) deck: WarmList,
}

impl Default for DisplayPhotoCache {
    fn default() -> Self {
        Self {
            entries: watch::Sender::new(Entries::default()),
            decoders: Arc::new(Semaphore::new(2)),
            warmer: Semaphore::new(1),
            scrapbook: WarmList::new(),
            deck: WarmList::new(),
        }
    }
}

pub fn parse_display_width(query: Option<&str>) -> Option<u32> {
    let (_, value) = url::form_urlencoded::parse(query?.as_bytes()).find(|(k, _)| k == "w")?;
    let width = value.parse::<u32>().ok()?;
    if width == 0 {
        return None;
    }
    Some(match width.clamp(160, 1920) {
        ..=480 => 480,
        ..=960 => 960,
        _ => 1600,
    })
}

fn resize_photo(path: &Path, len: u64, target: u32) -> image::ImageResult<Option<Photo>> {
    let mut decoder = ImageReader::open(path)?.with_guessed_format()?.into_decoder()?;
    // Check dimensions before allocating the full decoded image, including for small originals.
    let (w, h) = decoder.dimensions();
    if w.max(h) <= target && len <= 350_000 {
        return Ok(None);
    }
    // Match ImageReader::decode's allocation check when decoding with EXIF access.
    image::Limits::default().reserve(decoder.total_bytes())?;
    let orientation = decoder.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let icc = decoder.icc_profile().ok().flatten().filter(|p| !p.is_empty());
    let mut img = DynamicImage::from_decoder(decoder)?;
    img.apply_orientation(orientation);
    if w.max(h) > target {
        img = img.resize(target, target, FilterType::Triangle);
    }
    let mut bytes = Vec::new();
    let mime = if img.color().has_alpha() {
        let mut encoder = PngEncoder::new(&mut bytes);
        if let Some(profile) = icc {
            let _ = encoder.set_icc_profile(profile);
        }
        img.write_with_encoder(encoder)?;
        "image/png"
    } else {
        let mut encoder = JpegEncoder::new_with_quality(&mut bytes, 82);
        if let Some(profile) = icc {
            let _ = encoder.set_icc_profile(profile);
        }
        encoder.encode_image(&img.into_rgb8())?;
        "image/jpeg"
    };
    Ok(Some(Photo { bytes: bytes.into(), mime }))
}

async fn display_photo(cache: &DisplayPhotoCache, path: &Path, mime: &str, target: u32) -> Option<Photo> {
    if !matches!(mime, "image/jpeg" | "image/png" | "image/webp") {
        return None;
    }
    let meta = tokio::fs::metadata(path).await.ok()?;
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs();
    let key = (path.to_owned(), modified, meta.len(), target);
    if let Some(hit) = cache.entries.borrow().get(&key) {
        return Some(hit);
    }
    let permit = cache.decoders.clone().acquire_owned().await.ok()?;
    if let Some(hit) = cache.entries.borrow().get(&key) {
        return Some(hit);
    }
    let file = path.to_owned();
    let photo = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        resize_photo(&file, meta.len(), target)
    }).await.ok()?.ok()??;
    cache.entries.send_modify(|entries| entries.insert(key, photo.clone(), CACHE_BYTES));
    Some(photo)
}

pub async fn warm_display_photo(cache: &DisplayPhotoCache, path: &Path, mime: &str, target: u32) {
    let Ok(_slot) = cache.warmer.acquire().await else { return };
    let _ = display_photo(cache, path, mime, target).await;
}

pub async fn serve_upload_resized(
    path: PathBuf, mime: &str, max_dim: Option<u32>, cache: &DisplayPhotoCache, req: Request,
) -> Response {
    if let Some(target) = max_dim.filter(|_| req.method() == Method::GET && !req.headers().contains_key(header::RANGE)) {
        if let Some(photo) = display_photo(cache, &path, mime, target).await {
            return upload_headers(photo.bytes.into_response(), photo.mime);
        }
    }
    serve_upload(path, mime, req).await
}

/// Streams `path` (Range/HEAD/conditional handled by `ServeFile`) with the
/// stored, sniffed MIME type and a sandboxing CSP.
pub async fn serve_upload(path: PathBuf, mime: &str, req: Request) -> Response {
    if !tokio::fs::try_exists(&path).await.unwrap_or(false) {
        return ApiError::not_found().into_response();
    }
    let res = match ServeFile::new(&path).oneshot(req).await {
        Ok(r) => r,
        Err(e) => return ApiError::internal(e).into_response(),
    };
    if res.status() == StatusCode::NOT_FOUND {
        return ApiError::not_found().into_response();
    }
    upload_headers(res.map(Body::new), mime)
}

fn upload_headers(mut res: Response, mime: &str) -> Response {
    let h = res.headers_mut();
    if let Ok(v) = HeaderValue::from_str(mime) {
        h.insert(header::CONTENT_TYPE, v);
    }
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; sandbox"),
    );
    h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("inline"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use image::{GenericImageView, Rgb, RgbImage};
    use std::io::Cursor;

    #[test]
    fn display_width_clamps_positive_u32_only() {
        assert_eq!(parse_display_width(None), None);
        for q in ["x=480", "w=", "w=0", "w=-1", "w=1.5", "w=no", "w=4294967296"] {
            assert_eq!(parse_display_width(Some(q)), None);
        }
        for (w, bucket) in [(1, 480), (480, 480), (481, 960), (960, 960), (961, 1600), (9999, 1600)] {
            assert_eq!(parse_display_width(Some(&format!("v=1&w={w}"))), Some(bucket));
        }
    }

    #[test]
    fn display_cache_evicts_oldest_by_byte_budget() {
        let mut cache = Entries::default();
        let key = |time, len, width| (PathBuf::from("photo"), time, len, width);
        let a = key(1, 100, 480);
        let b = key(2, 100, 480);
        let c = key(2, 101, 480);
        let photo = Photo { bytes: Bytes::from_static(b"abc"), mime: "image/jpeg" };
        for k in [&a, &b, &b, &c] {
            cache.insert(k.clone(), photo.clone(), 7);
        }
        assert_eq!(cache.bytes, 6);
        assert!(cache.get(&a).is_none());
        assert!(cache.get(&b).is_some());
        assert!(cache.get(&c).is_some());
        assert!(cache.get(&key(2, 101, 960)).is_none());
    }

    async fn assert_display_icc(original: &[u8], mime: &str, target: u32, profile: &[u8]) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo");
        std::fs::write(&path, original).unwrap();
        let photo = display_photo(&DisplayPhotoCache::default(), &path, mime, target).await.unwrap();
        assert_eq!(photo.mime, mime);
        let mut decoder = ImageReader::new(Cursor::new(photo.bytes))
            .with_guessed_format().unwrap().into_decoder().unwrap();
        assert_eq!(decoder.dimensions(), (target, 40));
        assert_eq!(decoder.icc_profile().unwrap().as_deref(), Some(profile));
    }

    #[tokio::test]
    async fn display_jpeg_preserves_icc_profile() {
        let profile = b"JPEG ICC\0\xff";
        let mut original = Vec::new();
        let mut encoder = JpegEncoder::new(&mut original);
        encoder.set_icc_profile(profile.to_vec()).unwrap();
        encoder.encode_image(&RgbImage::new(2000, 50)).unwrap();
        assert_display_icc(&original, "image/jpeg", 1600, profile).await;
    }

    #[tokio::test]
    async fn display_alpha_png_preserves_icc_profile() {
        let profile = b"PNG ICC\0\xfe";
        let mut original = Vec::new();
        let mut encoder = PngEncoder::new(&mut original);
        encoder.set_icc_profile(profile.to_vec()).unwrap();
        image::RgbaImage::new(600, 50).write_with_encoder(encoder).unwrap();
        assert_display_icc(&original, "image/png", 480, profile).await;
    }

    #[tokio::test]
    async fn display_portrait_is_oriented_smaller_and_reuses_warmed_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("portrait.jpg");
        let mut original = Vec::new();
        let mut jpeg = JpegEncoder::new_with_quality(&mut original, 98);
        // Little-endian TIFF with orientation tag 0x0112 = 6 (90 degrees clockwise).
        jpeg.set_exif_metadata(b"II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0".to_vec()).unwrap();
        jpeg.encode_image(&RgbImage::from_fn(2000, 500, |x, y| Rgb([x as u8, y as u8, (x*y) as u8]))).unwrap();
        std::fs::write(&path, &original).unwrap();
        let cache = DisplayPhotoCache::default();
        warm_display_photo(&cache, &path, "image/jpeg", 1600).await;
        let warmed = cache.entries.borrow().fifo[0].1.bytes.clone();
        let photo = display_photo(&cache, &path, "image/jpeg", 1600).await.unwrap();
        assert_eq!(photo.bytes.as_ptr(), warmed.as_ptr());
        assert_eq!(image::load_from_memory(&photo.bytes).unwrap().dimensions(), (400, 1600));
        assert!(photo.bytes.len() < original.len());
        assert_eq!(std::fs::read(path).unwrap(), original);
    }

    #[tokio::test]
    async fn display_warming_is_background_only_for_reel_and_active_deck() {
        use crate::lobby::{connect, handle_text, Channel};
        use crate::{gm_app, AppState, Config};
        use serde_json::json;
        use tokio::time::{timeout, Duration};

        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(Config::new(dir.path().join("local"))).unwrap();
        {
            let mut store = state.store.lock().await;
            let files = store.member_dir("ann");
            std::fs::create_dir_all(&files).unwrap();
            store.members.push(serde_json::from_value(json!({
                "id":"ann", "name":"Ann", "bodyColor":"lavender", "hat":"party", "createdAt":""
            })).unwrap());
            for act in ["scrapbook", "receipts"] {
                let name = format!("{act}.png");
                image::RgbImage::new(1700, 85).save(files.join(&name)).unwrap();
                store.media.push(serde_json::from_value(json!({
                    "id":act, "memberId":"ann", "memberName":"Ann", "kind":"photo",
                    "mimeType":"image/png", "sizeBytes":100, "fileName":name, "caption":act,
                    "status":"approved", "assignedAct":act, "exifStripped":true, "createdAt":""
                })).unwrap());
            }
        }
        let mut updates = state.photo_cache.entries.subscribe();
        let slot = state.photo_cache.warmer.acquire().await.unwrap();
        let list = || gm_app(state.clone()).oneshot(Request::builder().uri("/api/room/scrapbook")
            .header("host", "localhost").body(Body::empty()).unwrap());
        assert_eq!(timeout(Duration::from_secs(2), list()).await.unwrap().unwrap().status(), StatusCode::OK);
        // A second lobby opens after moderation adds a photo while the first resize is pending.
        {
            let mut store = state.store.lock().await;
            let mut added = store.media[0].clone();
            added.id = "late".into();
            added.file_name = "late.png".into();
            image::RgbImage::new(1700, 85).save(store.member_dir("ann").join(&added.file_name)).unwrap();
            store.media.push(added);
        }
        assert_eq!(timeout(Duration::from_secs(2), list()).await.unwrap().unwrap().status(), StatusCode::OK);
        let (gm, _rx, _) = connect(&state, Channel::Gm, None).await.unwrap();
        timeout(Duration::from_secs(2), handle_text(&state, gm, Channel::Gm, r#"{"type":"show-start"}"#)).await.unwrap();
        assert_eq!(updates.borrow().bytes, 0);
        drop(slot);
        let warmed = timeout(Duration::from_secs(10), updates.wait_for(|c| c.fifo.len() == 3)).await.unwrap().unwrap();
        assert!(warmed.fifo.iter().all(|(key, _)| key.3 == 1600));
    }

    #[tokio::test]
    async fn display_alpha_and_original_streaming_fallbacks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.png");
        image::RgbaImage::new(800, 60).save(&path).unwrap();
        let cache = DisplayPhotoCache::default();
        let photo = display_photo(&cache, &path, "image/png", 480).await.unwrap();
        assert_eq!(photo.mime, "image/png");
        assert!(image::load_from_memory(&photo.bytes).unwrap().color().has_alpha());
        for (mime, target, method, range) in [
            ("image/png", None, "GET", false),
            ("image/png", Some(960), "GET", false),
            ("image/png", Some(480), "HEAD", false),
            ("image/png", Some(480), "GET", true),
            ("video/mp4", Some(480), "GET", false),
            ("application/octet-stream", Some(480), "GET", false),
            ("image/jpeg", Some(480), "GET", false),
        ] {
            if mime == "image/jpeg" {
                std::fs::write(&path, b"stub").unwrap();
            }
            let request = || {
                let mut req = Request::builder().method(method);
                if range { req = req.header(header::RANGE, "bytes=1-3"); }
                req.body(Body::empty()).unwrap()
            };
            let expected = serve_upload(path.clone(), mime, request()).await;
            let actual = serve_upload_resized(path.clone(), mime, target, &cache, request()).await;
            assert_eq!(actual.status(), expected.status());
            assert_eq!(actual.headers(), expected.headers());
            assert_eq!(to_bytes(actual.into_body(), 10000).await.unwrap(), to_bytes(expected.into_body(), 10000).await.unwrap());
        }
    }
}
