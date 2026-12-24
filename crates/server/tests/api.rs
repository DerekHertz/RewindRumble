//! End-to-end tests against the real Axum routers (and real TCP listeners for
//! the port-split proof), each with a throwaway temp data directory.

use std::net::SocketAddr;
use std::path::Path;
use std::time::Duration;

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use rewind_rumble_server::{gm_app, submit_app, AppState, Config, Limits, SUBMIT_ICON_FILES};
use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tower::ServiceExt;

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

struct Harness {
    dir: TempDir,
    state: AppState,
    gm: Router,
    submit: Router,
}

fn harness_with(limits: Limits) -> Harness {
    let dir = tempfile::tempdir().expect("temp dir");
    let mut config = Config::new(dir.path().join("local"));
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    config.limits = limits;
    let state = AppState::new(config).expect("state");
    Harness {
        gm: gm_app(state.clone()),
        submit: submit_app(state.clone()),
        state,
        dir,
    }
}

fn harness() -> Harness {
    harness_with(Limits::default())
}

struct Resp {
    status: StatusCode,
    headers: axum::http::HeaderMap,
    body: Vec<u8>,
}

impl Resp {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body)
            .unwrap_or_else(|e| panic!("not JSON ({e}): {}", String::from_utf8_lossy(&self.body)))
    }
}

async fn send(router: &Router, req: Request<Body>) -> Resp {
    let res = router.clone().oneshot(req).await.expect("infallible");
    let status = res.status();
    let headers = res.headers().clone();
    let body = res.into_body().collect().await.expect("body").to_bytes().to_vec();
    Resp { status, headers, body }
}

fn req(method: Method, uri: &str) -> Request<Body> {
    Request::builder().method(method).uri(uri).body(Body::empty()).unwrap()
}

fn json_req(method: Method, uri: &str, body: Value) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

const BOUNDARY: &str = "rr-test-boundary-7MA4YWxkTrZu0gW";

/// (field name, optional filename, part content-type, data)
fn multipart_req(uri: &str, parts: &[(&str, Option<&str>, &str, &[u8])]) -> Request<Body> {
    Request::builder()
        .method(Method::POST)
        .uri(uri)
        .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"))
        .body(Body::from(multipart_body(parts)))
        .unwrap()
}

fn multipart_body(parts: &[(&str, Option<&str>, &str, &[u8])]) -> Vec<u8> {
    let mut body = Vec::new();
    for (name, filename, ctype, data) in parts {
        body.extend_from_slice(format!("--{BOUNDARY}\r\n").as_bytes());
        match filename {
            Some(f) => body.extend_from_slice(
                format!("Content-Disposition: form-data; name=\"{name}\"; filename=\"{f}\"\r\n").as_bytes(),
            ),
            None => body.extend_from_slice(format!("Content-Disposition: form-data; name=\"{name}\"\r\n").as_bytes()),
        }
        body.extend_from_slice(format!("Content-Type: {ctype}\r\n\r\n").as_bytes());
        body.extend_from_slice(data);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{BOUNDARY}--\r\n").as_bytes());
    body
}

fn file_part<'a>(name: &'a str, filename: &'a str, ctype: &'a str, data: &'a [u8]) -> (&'a str, Option<&'a str>, &'a str, &'a [u8]) {
    (name, Some(filename), ctype, data)
}

async fn create_member(h: &Harness, name: &str) -> (String, String) {
    let r = send(&h.gm, json_req(Method::POST, "/api/gm/members", json!({ "name": name }))).await;
    assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
    let v = r.json();
    (
        v["member"]["id"].as_str().unwrap().to_string(),
        v["invite"]["token"].as_str().unwrap().to_string(),
    )
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

/// Every file under `dir`, recursively.
fn all_files(dir: &Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                out.extend(all_files(&p));
            } else {
                out.push(p);
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/// A real, decodable JPEG with an APP1 EXIF segment (orientation 6 + fake GPS).
fn jpeg_with_exif() -> Vec<u8> {
    let (w, h) = (8u32, 8u32);
    let pixels: Vec<u8> = (0..w * h).flat_map(|i| [(i * 4) as u8, 120, 200]).collect();
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90)
        .encode(&pixels, w, h, image::ExtendedColorType::Rgb8)
        .unwrap();
    let mut tiff = b"Exif\0\0MM\0\x2a\0\0\0\x08".to_vec();
    tiff.extend_from_slice(&2u16.to_be_bytes());
    // Orientation = 6
    tiff.extend_from_slice(&[0x01, 0x12, 0x00, 0x03, 0, 0, 0, 1, 0x00, 0x06, 0, 0]);
    // GPS IFD pointer (value is junk, the bytes below carry the "secret")
    tiff.extend_from_slice(&[0x88, 0x25, 0x00, 0x04, 0, 0, 0, 1, 0, 0, 0, 0x26]);
    tiff.extend_from_slice(&0u32.to_be_bytes());
    tiff.extend_from_slice(b"GPS-SECRET 37.7749N 122.4194W iPhone 15 Pro");
    let mut seg = vec![0xFF, 0xE1];
    seg.extend_from_slice(&((tiff.len() + 2) as u16).to_be_bytes());
    seg.extend_from_slice(&tiff);
    let mut out = jpeg[..2].to_vec();
    out.extend_from_slice(&seg);
    out.extend_from_slice(&jpeg[2..]);
    out
}

/// A real PNG with a `tEXt` chunk carrying a secret.
fn png_with_text() -> Vec<u8> {
    let pixels = vec![200u8; 4 * 4 * 3];
    let mut png = Vec::new();
    image::ImageEncoder::write_image(
        image::codecs::png::PngEncoder::new(&mut png),
        &pixels,
        4,
        4,
        image::ExtendedColorType::Rgb8,
    )
    .unwrap();
    let data = b"Comment\0GPS-SECRET";
    let mut chunk = (data.len() as u32).to_be_bytes().to_vec();
    chunk.extend_from_slice(b"tEXt");
    chunk.extend_from_slice(data);
    chunk.extend_from_slice(&[0, 0, 0, 0]);
    let mut out = png[..33].to_vec(); // signature + IHDR
    out.extend_from_slice(&chunk);
    out.extend_from_slice(&png[33..]);
    out
}

fn bx(ty: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut v = ((body.len() + 8) as u32).to_be_bytes().to_vec();
    v.extend_from_slice(ty);
    v.extend_from_slice(body);
    v
}

/// Minimal MP4 container: ftyp + moov(mvhd, udta/©xyz GPS) + mdat.
fn mp4_with_location() -> Vec<u8> {
    let mut f = bx(b"ftyp", b"isom\0\0\x02\0isomiso2mp41");
    let mut moov = bx(b"mvhd", &[0u8; 100]);
    moov.extend(bx(b"udta", &bx(b"\xa9xyz", b"\0\x12\x15\xc7+37.7749-122.4194/")));
    f.extend(bx(b"moov", &moov));
    f.extend(bx(b"mdat", &(0..4000u32).map(|i| (i % 251) as u8).collect::<Vec<_>>()));
    f
}

// ---------------------------------------------------------------------------
// Port split / tunnel guard
// ---------------------------------------------------------------------------

async fn raw_request(addr: std::net::SocketAddr, path: &str, extra_headers: &str) -> (u16, String) {
    let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
    let req = format!("GET {path} HTTP/1.1\r\nHost: {addr}\r\n{extra_headers}Connection: close\r\n\r\n");
    s.write_all(req.as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    s.read_to_end(&mut buf).await.unwrap();
    let text = String::from_utf8_lossy(&buf).to_string();
    let code = text.split_whitespace().nth(1).unwrap().parse().unwrap();
    (code, text)
}

#[tokio::test]
async fn real_listeners_enforce_port_split() {
    let h = harness();
    let gm = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let submit = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (gm_addr, submit_addr) = (gm.local_addr().unwrap(), submit.local_addr().unwrap());
    let server = tokio::spawn(rewind_rumble_server::run(h.state.clone(), gm, submit));

    // Submit-only port: GM API is not mounted at all.
    for path in ["/api/gm/overview", "/api/gm/members", "/api/gm/seed-demo", "/gm"] {
        let (code, _) = raw_request(submit_addr, path, "").await;
        assert_eq!(code, 404, "{path} on submit port");
    }
    let (code, body) = raw_request(submit_addr, "/api/health", "").await;
    assert_eq!(code, 200);
    assert!(body.contains("\"mode\":\"submit-only\""), "{body}");

    // GM port: works locally, refuses tunnel traffic.
    let (code, body) = raw_request(gm_addr, "/api/health", "").await;
    assert_eq!(code, 200);
    assert!(body.contains("\"mode\":\"gm\""), "{body}");
    assert!(body.contains("\"version\":\"0.1.0\""), "{body}");
    let (code, _) = raw_request(gm_addr, "/api/gm/overview", "").await;
    assert_eq!(code, 200);
    let (code, body) = raw_request(gm_addr, "/api/gm/overview", "cf-connecting-ip: 203.0.113.7\r\n").await;
    assert_eq!(code, 403, "{body}");
    assert!(body.contains("\"code\":\"forbidden\""));

    server.abort();
}

#[tokio::test]
async fn gm_routes_are_404_on_submit_router() {
    let h = harness();
    let cases = [
        req(Method::GET, "/api/gm/overview"),
        json_req(Method::POST, "/api/gm/members", json!({"name": "X"})),
        json_req(Method::POST, "/api/gm/settings", json!({"year": 2020})),
        req(Method::POST, "/api/gm/seed-demo"),
        req(Method::GET, "/api/gm/media/abc/file"),
        req(Method::DELETE, "/api/gm/members/abc"),
        multipart_req("/api/gm/chat-stats/parse", &[("format", None, "text/plain", b"whatsapp")]),
    ];
    for r in cases {
        let uri = r.uri().to_string();
        let res = send(&h.submit, r).await;
        assert_eq!(res.status, StatusCode::NOT_FOUND, "{uri}");
        assert_eq!(res.json()["code"], "not_found");
    }
    assert!(h.state.store.lock().await.members.is_empty(), "nothing was created");
}

#[tokio::test]
async fn gm_rejects_tunnel_and_proxy_headers() {
    let h = harness();
    let blocked: &[(&str, &str)] = &[
        ("cf-connecting-ip", "198.51.100.4"),
        ("x-forwarded-for", "198.51.100.4"),
        ("x-forwarded-host", "family-fun.trycloudflare.com"),
        ("host", "family-fun.trycloudflare.com"),
        ("forwarded", "for=198.51.100.4"),
        // #137 round 1: a proxy hop is a proxy hop, even a loopback one.
        ("x-forwarded-for", "127.0.0.1"),
        ("x-forwarded-for", "::1"),
        ("x-real-ip", "127.0.0.1"),
        ("forwarded", "for=127.0.0.1"),
    ];
    for (k, v) in blocked {
        let r = Request::builder().uri("/api/gm/overview").header(*k, *v).body(Body::empty()).unwrap();
        assert_eq!(send(&h.gm, r).await.status, StatusCode::FORBIDDEN, "{k}: {v}");
    }
    // Also guards mutating GM routes.
    let mut r = json_req(Method::POST, "/api/gm/members", json!({"name": "Mallory"}));
    r.headers_mut().insert("cf-connecting-ip", "198.51.100.4".parse().unwrap());
    assert_eq!(send(&h.gm, r).await.status, StatusCode::FORBIDDEN);

    let allowed: &[(&str, &str)] = &[
        ("x-forwarded-host", "localhost:5173"),
        ("host", "localhost:3001"),
        ("host", "192.168.1.42:3001"),
    ];
    for (k, v) in allowed {
        let r = Request::builder().uri("/api/gm/overview").header(*k, *v).body(Body::empty()).unwrap();
        assert_eq!(send(&h.gm, r).await.status, StatusCode::OK, "{k}: {v}");
    }
    // Submit API on the GM port is token-authenticated, not header-guarded.
    let r = Request::builder()
        .uri("/api/submit/nope/session")
        .header("cf-connecting-ip", "198.51.100.4")
        .body(Body::empty())
        .unwrap();
    assert_eq!(send(&h.gm, r).await.status, StatusCode::NOT_FOUND);
}

// ---------------------------------------------------------------------------
// Tokens & blind drop
// ---------------------------------------------------------------------------

#[tokio::test]
async fn invalid_rotated_and_deleted_tokens_are_404() {
    let h = harness();
    let (member_id, token) = create_member(&h, "Grandma Rose").await;
    assert_eq!(token.len(), 43, "256-bit base64url token");

    let ok = send(&h.submit, req(Method::GET, &format!("/api/submit/{token}/session"))).await;
    assert_eq!(ok.status, StatusCode::OK);
    assert_eq!(ok.headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(ok.headers[header::REFERRER_POLICY], "no-referrer");

    for bad in ["nope", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", &token[..42]] {
        let r = send(&h.submit, req(Method::GET, &format!("/api/submit/{bad}/session"))).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{bad}");
    }

    let rotated = send(&h.gm, req(Method::POST, &format!("/api/gm/members/{member_id}/rotate-token"))).await;
    assert_eq!(rotated.status, StatusCode::OK);
    let new_token = rotated.json()["token"].as_str().unwrap().to_string();
    assert_ne!(new_token, token);
    let old = send(&h.submit, req(Method::GET, &format!("/api/submit/{token}/session"))).await;
    assert_eq!(old.status, StatusCode::NOT_FOUND);
    let new = send(&h.submit, req(Method::GET, &format!("/api/submit/{new_token}/session"))).await;
    assert_eq!(new.status, StatusCode::OK);

    let del = send(&h.gm, req(Method::DELETE, &format!("/api/gm/members/{member_id}"))).await;
    assert_eq!(del.status, StatusCode::OK);
    let gone = send(&h.submit, req(Method::GET, &format!("/api/submit/{new_token}/session"))).await;
    assert_eq!(gone.status, StatusCode::NOT_FOUND);

    let invites: Value = serde_json::from_slice(&std::fs::read(h.dir.path().join("local/invites.json")).unwrap()).unwrap();
    assert_eq!(invites.as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn blind_drop_isolation_between_members() {
    let h = harness();
    let (a_id, a) = create_member(&h, "Alice").await;
    let (_b_id, b) = create_member(&h, "Bob").await;

    // Alice uploads a photo, a selfie and a prompt.
    let jpeg = jpeg_with_exif();
    let up = send(&h.submit, multipart_req(&format!("/api/submit/{a}/media"), &[
        file_part("file", "beach.jpg", "image/jpeg", &jpeg),
        ("caption", None, "text/plain", b"Beach day"),
    ])).await;
    assert_eq!(up.status, StatusCode::OK, "{}", String::from_utf8_lossy(&up.body));
    let item_id = up.json()["id"].as_str().unwrap().to_string();
    let selfie = send(&h.submit, multipart_req(&format!("/api/submit/{a}/avatar/selfie"), &[
        file_part("file", "me.jpg", "image/jpeg", &jpeg),
    ])).await;
    assert_eq!(selfie.status, StatusCode::OK);
    let prompt = send(&h.submit, json_req(Method::POST, &format!("/api/submit/{a}/prompts"), json!({
        "category": "quote", "promptText": "Best quote?", "answerText": "Pass the gravy", "aboutMemberId": a_id
    }))).await;
    assert_eq!(prompt.status, StatusCode::OK);
    let prompt_id = prompt.json()["id"].as_str().unwrap().to_string();

    // Bob can't read or delete any of it.
    let r = send(&h.submit, req(Method::GET, &format!("/api/submit/{b}/media/{item_id}/file"))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = send(&h.submit, req(Method::DELETE, &format!("/api/submit/{b}/media/{item_id}"))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = send(&h.submit, req(Method::DELETE, &format!("/api/submit/{b}/prompts/{prompt_id}"))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = send(&h.submit, req(Method::GET, &format!("/api/submit/{b}/avatar/selfie"))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND, "Bob has no selfie and can never get Alice's");

    // Bob's session shows only his (empty) stuff, plus the name roster.
    let s = send(&h.submit, req(Method::GET, &format!("/api/submit/{b}/session"))).await.json();
    assert_eq!(s["myMedia"].as_array().unwrap().len(), 0);
    assert_eq!(s["myPrompts"].as_array().unwrap().len(), 0);
    assert_eq!(s["familyChoices"].as_array().unwrap().len(), 2);
    assert!(s["familyChoices"][0].as_object().unwrap().keys().all(|k| k == "id" || k == "name"));
    assert!(!String::from_utf8_lossy(&serde_json::to_vec(&s).unwrap()).contains(&a), "no foreign tokens");

    // Alice still has everything and can read her own files.
    let s = send(&h.submit, req(Method::GET, &format!("/api/submit/{a}/session"))).await.json();
    assert_eq!(s["myMedia"].as_array().unwrap().len(), 1);
    assert_eq!(s["myPrompts"].as_array().unwrap().len(), 1);
    let media_url = s["myMedia"][0]["mediaUrl"].as_str().unwrap().to_string();
    assert_eq!(media_url, format!("/api/submit/{a}/media/{item_id}/file"));
    let r = send(&h.submit, req(Method::GET, &media_url)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.headers[header::CONTENT_TYPE], "image/jpeg");
    assert_eq!(r.headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    let selfie_url = s["member"]["avatar"]["selfieUrl"].as_str().unwrap().to_string();
    assert!(selfie_url.starts_with(&format!("/api/submit/{a}/avatar/selfie")));
    assert_eq!(send(&h.submit, req(Method::GET, &selfie_url)).await.status, StatusCode::OK);

    // Alice can delete her own prompt and media.
    let r = send(&h.submit, req(Method::DELETE, &format!("/api/submit/{a}/prompts/{prompt_id}"))).await;
    assert_eq!(r.status, StatusCode::OK);
    let r = send(&h.submit, req(Method::DELETE, &format!("/api/submit/{a}/media/{item_id}"))).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(h.state.store.lock().await.media.is_empty());
    let files: Vec<_> = all_files(&h.dir.path().join("local/submissions"))
        .into_iter()
        .filter(|p| !p.file_name().unwrap().to_string_lossy().starts_with("selfie"))
        .collect();
    assert!(files.is_empty(), "media file removed: {files:?}");
}

// ---------------------------------------------------------------------------
// Upload hardening
// ---------------------------------------------------------------------------

#[tokio::test]
async fn spoofed_and_dangerous_files_are_rejected() {
    let h = harness();
    let (_, t) = create_member(&h, "Mallory").await;
    let mut jpeg_html = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10];
    jpeg_html.extend_from_slice(b"JFIF\0<html><body><script>alert(1)</script>");
    let cases: Vec<(&str, &str, Vec<u8>)> = vec![
        ("evil.jpg", "image/jpeg", b"<script>alert(1)</script>".to_vec()),
        ("evil.jpg", "image/jpeg", b"MZ\x90\0\x03\0\0\0\x04\0\0\0\xff\xff\0\0This program cannot be run in DOS mode".to_vec()),
        ("evil.png", "image/png", b"<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\" onload=\"alert(1)\"/>".to_vec()),
        ("evil.mp4", "video/mp4", b"<!DOCTYPE html><html><script>alert(1)</script></html>".to_vec()),
        ("evil.jpg", "image/jpeg", jpeg_html),
        ("anim.gif", "image/gif", b"GIF89a\x01\0\x01\0\x80\0\0\xff\xff\xff\0\0\0!".to_vec()),
        ("doc.pdf", "image/jpeg", b"%PDF-1.7\n%\xe2\xe3\xcf\xd3".to_vec()),
        ("empty.jpg", "image/jpeg", Vec::new()),
    ];
    for (name, ctype, data) in &cases {
        let r = send(&h.submit, multipart_req(&format!("/api/submit/{t}/media"), &[file_part("file", name, ctype, data)])).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{name}: {}", String::from_utf8_lossy(&r.body));
        let r = send(&h.submit, multipart_req(&format!("/api/submit/{t}/avatar/selfie"), &[file_part("file", name, ctype, data)])).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "selfie {name}");
    }
    // A video is never a valid selfie.
    let mp4 = mp4_with_location();
    let r = send(&h.submit, multipart_req(&format!("/api/submit/{t}/avatar/selfie"), &[file_part("file", "me.jpg", "image/jpeg", &mp4)])).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    // A real JPEG whose structure is broken after the magic bytes is rejected too.
    let mut truncated = jpeg_with_exif();
    truncated.truncate(40);
    let r = send(&h.submit, multipart_req(&format!("/api/submit/{t}/media"), &[file_part("file", "x.jpg", "image/jpeg", &truncated)])).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);

    assert!(h.state.store.lock().await.media.is_empty());
    let leftovers = all_files(&h.dir.path().join("local/submissions"));
    assert!(leftovers.is_empty(), "{leftovers:?}");
    let tmp = all_files(&h.dir.path().join("local/tmp"));
    assert!(tmp.is_empty(), "temp files cleaned: {tmp:?}");
}

#[tokio::test]
async fn jpeg_exif_is_stripped_on_disk() {
    let h = harness();
    let (member_id, t) = create_member(&h, "Dad").await;
    let jpeg = jpeg_with_exif();
    assert!(contains(&jpeg, b"GPS-SECRET"));
    let r = send(&h.submit, multipart_req(&format!("/api/submit/{t}/media"), &[
        file_part("file", "IMG_0001.JPG", "application/octet-stream", &jpeg),
        ("happenedAt", None, "text/plain", b"2026-01-31"),
        ("caption", None, "text/plain", "Pizza night 🍕".as_bytes()),
        ("triviaPrompt", None, "text/plain", b"Where was this?"),
    ])).await;
    assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
    let item = r.json();
    assert_eq!(item["exifStripped"], true);
    assert_eq!(item["kind"], "photo");
    assert_eq!(item["mimeType"], "image/jpeg");
    assert_eq!(item["status"], "pending");
    assert_eq!(item["assignedAct"], "unassigned");
    assert_eq!(item["happenedAt"], "2026-01-31");
    let media_path = h.dir.path().join("local/media.json");
    let mut legacy: Value = serde_json::from_slice(&std::fs::read(&media_path).unwrap()).unwrap();
    assert_eq!(legacy[0]["happenedAt"], "2026-01-31");
    legacy[0].as_object_mut().unwrap().remove("happenedAt");
    std::fs::write(&media_path, serde_json::to_vec(&legacy).unwrap()).unwrap();
    let reopened = AppState::new(h.state.config.clone()).unwrap();
    assert_eq!(reopened.store.lock().await.media[0].happened_at, None);
    assert_eq!(item["caption"], "Pizza night 🍕");
    assert_eq!(item["triviaPrompt"], "Where was this?");
    assert!(item["freezeAtSec"].is_null());

    let id = item["id"].as_str().unwrap();
    let on_disk = h.dir.path().join(format!("local/submissions/{member_id}/{id}.jpg"));
    let bytes = std::fs::read(&on_disk).expect("UUID-named file on disk");
    assert!(!contains(&bytes, b"GPS-SECRET"), "EXIF payload removed");
    assert!(!contains(&bytes, b"iPhone"));
    assert_eq!(item["sizeBytes"].as_u64().unwrap(), bytes.len() as u64);
    // Still a valid, decodable image with the same pixels.
    let decoded = image::load_from_memory(&bytes).expect("decodes").to_rgb8();
    let original = image::load_from_memory(&jpeg).unwrap().to_rgb8();
    assert_eq!(decoded.as_raw(), original.as_raw());
    // Orientation survives so portrait photos aren't sideways.
    assert!(contains(&bytes, &[0x01, 0x12, 0x00, 0x03, 0, 0, 0, 1, 0x00, 0x06]));

    // GM preview streams the cleaned bytes.
    let r = send(&h.gm, req(Method::GET, &format!("/api/gm/media/{id}/file"))).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body, bytes);
    assert_eq!(r.headers[header::CONTENT_SECURITY_POLICY], "default-src 'none'; sandbox");
}

#[tokio::test]
async fn png_text_chunks_are_stripped() {
    let h = harness();
    let (_, t) = create_member(&h, "Zoe").await;
    let png = png_with_text();
    let r = send(&h.submit, multipart_req(&format!("/api/submit/{t}/avatar/selfie"), &[file_part("file", "me.png", "image/png", &png)])).await;
    assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
    let url = r.json()["avatar"]["selfieUrl"].as_str().unwrap().to_string();
    let r = send(&h.submit, req(Method::GET, &url)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.headers[header::CONTENT_TYPE], "image/png");
    assert!(!contains(&r.body, b"GPS-SECRET"));
    image::load_from_memory(&r.body).expect("valid PNG after stripping");
    let store = h.state.store.lock().await;
    assert!(store.members[0].selfie.as_ref().unwrap().exif_stripped);
}

#[tokio::test]
async fn video_upload_scrubs_location_and_supports_range() {
    let h = harness();
    let (_, t) = create_member(&h, "Uncle Leo").await;
    let mp4 = mp4_with_location();
    let r = send(&h.submit, multipart_req(&format!("/api/submit/{t}/media"), &[file_part("file", "clip.mp4", "video/mp4", &mp4)])).await;
    assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
    let item = r.json();
    assert_eq!(item["kind"], "video");
    assert_eq!(item["mimeType"], "video/mp4");
    assert_eq!(item["exifStripped"], true);
    let id = item["id"].as_str().unwrap();

    for uri in [format!("/api/gm/media/{id}/file"), format!("/api/submit/{t}/media/{id}/file")] {
        let router = if uri.starts_with("/api/gm") { &h.gm } else { &h.submit };
        let full = send(router, req(Method::GET, &uri)).await;
        assert_eq!(full.status, StatusCode::OK);
        assert_eq!(full.body.len(), mp4.len());
        assert!(!contains(&full.body, b"37.7749"), "location zeroed");
        assert_eq!(full.headers[header::ACCEPT_RANGES], "bytes");

        let ranged = Request::builder().uri(&uri).header(header::RANGE, "bytes=100-199").body(Body::empty()).unwrap();
        let part = send(router, ranged).await;
        assert_eq!(part.status, StatusCode::PARTIAL_CONTENT, "{uri}");
        assert_eq!(part.body.len(), 100);
        assert_eq!(part.body, full.body[100..200]);
        assert_eq!(part.headers[header::CONTENT_RANGE], format!("bytes 100-199/{}", mp4.len()));
        assert_eq!(part.headers[header::CONTENT_TYPE], "video/mp4");
    }
}

#[tokio::test]
async fn size_item_quota_and_rate_limits() {
    // Per-kind size limit → 413.
    let h = harness_with(Limits { max_photo_bytes: 200, ..Limits::default() });
    let (_, t) = create_member(&h, "A").await;
    let r = send(&h.submit, multipart_req(&format!("/api/submit/{t}/media"), &[file_part("file", "a.jpg", "image/jpeg", &jpeg_with_exif())])).await;
    assert_eq!(r.status, StatusCode::PAYLOAD_TOO_LARGE);
    assert!(all_files(&h.dir.path().join("local/tmp")).is_empty());

    // Per-member item cap → 409.
    let h = harness_with(Limits { max_items_per_member: 1, ..Limits::default() });
    let (_, t) = create_member(&h, "B").await;
    let jpeg = jpeg_with_exif();
    let upload = |t: String| multipart_req(&format!("/api/submit/{t}/media"), &[file_part("file", "a.jpg", "image/jpeg", &jpeg)]);
    assert_eq!(send(&h.submit, upload(t.clone())).await.status, StatusCode::OK);
    let r = send(&h.submit, upload(t.clone())).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    assert_eq!(r.json()["code"], "item_limit_reached");
    let s = send(&h.submit, req(Method::GET, &format!("/api/submit/{t}/session"))).await.json();
    assert_eq!(s["limits"]["maxItemsPerMember"], 1);

    // Global disk quota → 507.
    let h = harness_with(Limits { disk_quota_bytes: 300, ..Limits::default() });
    let (_, t) = create_member(&h, "C").await;
    let r = send(&h.submit, upload(t)).await;
    assert_eq!(r.status, StatusCode::INSUFFICIENT_STORAGE);
    assert_eq!(r.json()["code"], "disk_quota_exceeded");

    // Per-token rate limit → 429 (reads are not limited).
    let h = harness_with(Limits { rate_capacity: 2.0, rate_refill_per_sec: 0.0, ..Limits::default() });
    let (_, t) = create_member(&h, "D").await;
    let (_, other) = create_member(&h, "E").await;
    let p = |t: &str| json_req(Method::POST, &format!("/api/submit/{t}/prompts"), json!({"category": "inside-joke", "promptText": "", "answerText": "the llama"}));
    assert_eq!(send(&h.submit, p(&t)).await.status, StatusCode::OK);
    assert_eq!(send(&h.submit, p(&t)).await.status, StatusCode::OK);
    let r = send(&h.submit, p(&t)).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(r.json()["code"], "rate_limited");
    assert_eq!(send(&h.submit, req(Method::GET, &format!("/api/submit/{t}/session"))).await.status, StatusCode::OK);
    assert_eq!(send(&h.submit, p(&other)).await.status, StatusCode::OK, "buckets are per token");
}

// ---------------------------------------------------------------------------
// Chat stats
// ---------------------------------------------------------------------------

#[tokio::test]
async fn chat_stats_parse_persists_only_the_aggregate() {
    let h = harness();
    let chat = "[12/31/25, 11:58:00 PM] Mom: SUPER-SECRET-GOSSIP-42 about the neighbours 🙊\n\
[01/01/26, 12:30:00 AM] Mom: Happy new year!!! 🎉🎉\n\
still up?\n\
[01/01/26, 1:15:00 AM] Sam: yes 😂\n\
[01/02/26, 9:00:00 AM] Sam: \u{200e}image omitted\n\
[01/02/26, 9:05:00 AM] Dad: SUPER-SECRET-GOSSIP-42 again 🎉\n";
    let r = send(&h.gm, multipart_req("/api/gm/chat-stats/parse", &[
        ("format", None, "text/plain", b"whatsapp"),
        ("year", None, "text/plain", b"2026"),
        file_part("file", "WhatsApp Chat - Fam.txt", "text/plain", chat.as_bytes()),
    ])).await;
    assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
    let s = r.json();
    assert_eq!(s["sourceFormat"], "whatsapp");
    assert_eq!(s["yearFilter"], 2026);
    assert_eq!(s["totalMessages"], 4);
    assert_eq!(s["totalMediaMentions"], 1);
    // "Happy new year still up" (5) + "yes" (1) + "SUPER-SECRET-GOSSIP-42 again" (2)
    assert_eq!(s["totalWords"], 8);
    assert_eq!(s["busiestDay"], json!({"date": "2026-01-01", "count": 2}));
    assert_eq!(s["topEmojis"][0], json!({"emoji": "🎉", "count": 3}));
    let sam = s["participants"].as_array().unwrap().iter().find(|p| p["name"] == "Sam").unwrap();
    assert_eq!(sam["messageCount"], 2);
    assert_eq!(sam["mediaCount"], 1);
    assert_eq!(sam["nightOwlMessages"], 1);
    assert_eq!(sam["longestStreakDays"], 2);
    assert!(!s["suggestedOverUnder"].as_array().unwrap().is_empty());
    assert!(!s.to_string().contains("SUPER-SECRET"), "summary carries no message text");

    // Only the aggregate exists on disk; the raw log is nowhere.
    let stats_path = h.dir.path().join("local/chat-stats.json");
    let saved: Value = serde_json::from_slice(&std::fs::read(&stats_path).unwrap()).unwrap();
    assert_eq!(saved, s);
    for f in all_files(h.dir.path()) {
        let bytes = std::fs::read(&f).unwrap();
        assert!(!contains(&bytes, b"SUPER-SECRET-GOSSIP"), "raw chat text leaked into {f:?}");
        assert!(!contains(&bytes, b"still up?"), "raw chat text leaked into {f:?}");
    }
    let ov = send(&h.gm, req(Method::GET, "/api/gm/overview")).await.json();
    assert_eq!(ov["chatStats"]["totalMessages"], 4);

    // Bad format / unparseable input are 400s and don't clobber saved stats.
    let r = send(&h.gm, multipart_req("/api/gm/chat-stats/parse", &[
        ("format", None, "text/plain", b"telegram"),
        file_part("file", "x.txt", "text/plain", b"hi"),
    ])).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    let r = send(&h.gm, multipart_req("/api/gm/chat-stats/parse", &[
        ("format", None, "text/plain", b"discord-json"),
        file_part("file", "x.json", "application/json", b"{nope"),
    ])).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert_eq!(send(&h.gm, req(Method::GET, "/api/gm/overview")).await.json()["chatStats"]["totalMessages"], 4);
}

#[tokio::test]
async fn chat_stats_accepts_all_formats() {
    let h = harness();
    let generic = "timestamp,sender,message\n2026-03-01 02:00:00,Ann,hello 😀\n";
    let imessage = "Message Date,Sender Name,Text\n2026-03-01 02:00:00,Ann,hello 😀\n";
    let discord = r#"{"messages":[{"type":"Default","timestamp":"2026-03-01T02:00:00+00:00","content":"hello 😀","author":{"name":"Ann"}}]}"#;
    for (fmt, body) in [("generic-csv", generic), ("imessage-csv", imessage), ("discord-json", discord)] {
        let r = send(&h.gm, multipart_req("/api/gm/chat-stats/parse", &[
            file_part("file", "chat", "application/octet-stream", body.as_bytes()),
            ("format", None, "text/plain", fmt.as_bytes()),
        ])).await;
        assert_eq!(r.status, StatusCode::OK, "{fmt}: {}", String::from_utf8_lossy(&r.body));
        let s = r.json();
        assert_eq!(s["sourceFormat"], fmt);
        assert!(s["yearFilter"].is_null());
        assert_eq!(s["totalMessages"], 1);
        assert_eq!(s["participants"][0]["nightOwlMessages"], 1);
    }
}

// ---------------------------------------------------------------------------
// GM Studio flows
// ---------------------------------------------------------------------------

#[tokio::test]
async fn seed_demo_and_overview() {
    let h = harness();
    let r = send(&h.gm, req(Method::POST, "/api/gm/seed-demo")).await;
    assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
    let ov = r.json();
    assert_eq!(ov["eventTitle"], "The Demo Family 2026 Wrapped");
    assert_eq!(ov["year"], 2026);
    assert_eq!(ov["members"].as_array().unwrap().len(), 8);
    assert_eq!(ov["invites"].as_array().unwrap().len(), 8);
    assert_eq!(ov["members"][0]["id"], "grandma-rose");
    assert_eq!(ov["members"][0]["nickname"], "Nana");
    assert_eq!(ov["members"][0]["avatar"], json!({"bodyColor": "sunbeam", "hat": "crown", "selfieUrl": null}));
    assert!(ov["members"][2].get("nickname").is_none(), "optional nickname omitted");
    for inv in ov["invites"].as_array().unwrap() {
        assert_eq!(inv["token"].as_str().unwrap().len(), 43);
        assert_eq!(inv["revoked"], false);
        assert_eq!(inv["submissionCount"], 0);
        assert!(inv["lastSubmittedAt"].is_null());
    }
    for key in ["blindBoxMode", "lanSubmitBaseUrl", "tunnelSubmitBaseUrl", "media", "prompts", "chatStats"] {
        assert!(ov.get(key).is_some(), "overview.{key}");
    }

    // Refuses to clobber existing data without ?force=true.
    let r = send(&h.gm, req(Method::POST, "/api/gm/seed-demo")).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    let old_token = ov["invites"][0]["token"].as_str().unwrap().to_string();
    let r = send(&h.gm, req(Method::POST, "/api/gm/seed-demo?force=true")).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_ne!(r.json()["invites"][0]["token"], old_token.as_str());
    assert_eq!(send(&h.submit, req(Method::GET, &format!("/api/submit/{old_token}/session"))).await.status, StatusCode::NOT_FOUND);

    // Persisted to disk and reloadable by a fresh process.
    let reopened = AppState::new(h.state.config.clone()).unwrap();
    assert_eq!(reopened.store.lock().await.members.len(), 8);
}

#[tokio::test]
async fn settings_moderation_and_member_lifecycle() {
    let h = harness();
    let r = send(&h.gm, json_req(Method::POST, "/api/gm/settings", json!({
        "eventTitle": "Hertz Fam 2026", "year": 2026, "blindBoxMode": false,
        "tunnelSubmitBaseUrl": "https://rumble.example.com/"
    }))).await;
    assert_eq!(r.status, StatusCode::OK);
    let ov = r.json();
    assert_eq!(ov["eventTitle"], "Hertz Fam 2026");
    assert_eq!(ov["blindBoxMode"], false);
    assert_eq!(ov["tunnelSubmitBaseUrl"], "https://rumble.example.com");
    // Omitted field keeps value; explicit null clears it.
    let ov = send(&h.gm, json_req(Method::POST, "/api/gm/settings", json!({"year": 2025}))).await.json();
    assert_eq!(ov["tunnelSubmitBaseUrl"], "https://rumble.example.com");
    let ov = send(&h.gm, json_req(Method::POST, "/api/gm/settings", json!({"tunnelSubmitBaseUrl": null}))).await.json();
    assert!(ov["tunnelSubmitBaseUrl"].is_null());
    let r = send(&h.gm, json_req(Method::POST, "/api/gm/settings", json!({"tunnelSubmitBaseUrl": "javascript:alert(1)"}))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert_eq!(r.json()["code"], "invalid_url");
    // DER-71: a manually run quick tunnel's URL is a valid (temporary) invite base.
    for (quick, saved) in [("https://abc-def.trycloudflare.com/", "https://abc-def.trycloudflare.com"), ("https://ABC.TryCloudflare.com", "https://ABC.TryCloudflare.com")] {
        let r = send(&h.gm, json_req(Method::POST, "/api/gm/settings", json!({"tunnelSubmitBaseUrl": quick}))).await;
        assert_eq!(r.status, StatusCode::OK, "{quick}");
        assert_eq!(r.json()["tunnelSubmitBaseUrl"], saved);
    }
    // No supervised quick tunnel here: nothing live to report.
    assert!(send(&h.gm, req(Method::GET, "/api/gm/overview")).await.json()["liveQuickTunnelUrl"].is_null());
    // Malformed, non-http(s) or credential-carrying URLs are still refused.
    for bad in ["https://", "http://", "ftp://rumble.example.com", "file:///etc/passwd", "https://user:pw@rumble.example.com", "https://@rumble.example.com", "https://:@rumble.example.com", "https://rumble.example.com?x=1", "https://rumble.example.com/#x", "https://a b.example.com", r"https://evil.example\@good.example", "https://<x>.example"] {
        let r = send(&h.gm, json_req(Method::POST, "/api/gm/settings", json!({"tunnelSubmitBaseUrl": bad}))).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{bad}");
        assert_eq!(r.json()["code"], "invalid_url", "{bad}");
    }
    let r = send(&h.gm, json_req(Method::POST, "/api/gm/members", json!({"name": "   "}))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);

    let (member_id, t) = create_member(&h, "Aunt Maya").await;
    // Player customizes avatar.
    let r = send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{t}/avatar"), json!({
        "bodyColor": "lavender", "hat": "party", "cropCenter": {"x": 0.5, "y": 0.4, "zoom": 1.2}
    }))).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["avatar"]["hat"], "party");
    let r = send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{t}/avatar"), json!({"bodyColor": "plaid", "hat": "party"}))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert_eq!(r.json()["code"], "invalid_body");

    let up = send(&h.submit, multipart_req(&format!("/api/submit/{t}/media"), &[file_part("file", "v.mp4", "video/mp4", &mp4_with_location())])).await.json();
    let item_id = up["id"].as_str().unwrap().to_string();
    let prompt = send(&h.submit, json_req(Method::POST, &format!("/api/submit/{t}/prompts"), json!({
        "category": "award-nomination", "promptText": "Most dramatic", "answerText": "Uncle Leo", "aboutMemberId": null
    }))).await.json();
    let prompt_id = prompt["id"].as_str().unwrap().to_string();
    let r = send(&h.submit, json_req(Method::POST, &format!("/api/submit/{t}/prompts"), json!({
        "category": "quote", "promptText": "", "answerText": "x", "aboutMemberId": "ghost"
    }))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);

    let ov = send(&h.gm, req(Method::GET, "/api/gm/overview")).await.json();
    assert_eq!(ov["invites"][0]["submissionCount"], 2);
    assert!(ov["invites"][0]["lastSubmittedAt"].is_string());
    assert_eq!(ov["media"][0]["mediaUrl"], format!("/api/gm/media/{item_id}/file"));

    let r = send(&h.gm, json_req(Method::PATCH, &format!("/api/gm/media/{item_id}"), json!({
        "status": "approved", "assignedAct": "freeze-frame", "freezeAtSec": 3.5, "caption": "The cake incident", "happenedAt": "2026-03-02"
    }))).await;
    assert_eq!(r.status, StatusCode::OK);
    let m = r.json();
    assert_eq!(m["status"], "approved");
    assert_eq!(m["assignedAct"], "freeze-frame");
    assert_eq!(m["freezeAtSec"], 3.5);
    assert_eq!(m["caption"], "The cake incident");
    assert_eq!(m["happenedAt"], "2026-03-02");
    let uri = format!("/api/gm/media/{item_id}");
    let invalid = send(&h.gm, json_req(Method::PATCH, &uri, json!({"happenedAt": "2026-02-29", "status": "rejected"}))).await;
    assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
    assert_eq!(invalid.json()["code"], "invalid_date");
    let preserved = send(&h.gm, json_req(Method::PATCH, &uri, json!({}))).await.json();
    assert_eq!(preserved["status"], "approved");
    assert_eq!(preserved["happenedAt"], "2026-03-02");
    for date in [json!("2026-04-03"), Value::Null] {
        let updated = send(&h.gm, json_req(Method::PATCH, &uri, json!({"happenedAt": date}))).await;
        assert_eq!(updated.status, StatusCode::OK);
        assert_eq!(updated.json()["happenedAt"], date);
    }
    let m = send(&h.gm, json_req(Method::PATCH, &format!("/api/gm/media/{item_id}"), json!({"freezeAtSec": null}))).await.json();
    assert!(m["freezeAtSec"].is_null());
    assert_eq!(m["status"], "approved", "unspecified fields unchanged");

    assert_eq!(send(&h.submit, req(Method::GET, "/api/room/scrapbook")).await.status, StatusCode::NOT_FOUND);
    let path = format!("/api/gm/prompts/{prompt_id}");
    let edit = json!({"promptText":"  When? ", "answerText":"  Today ", "aboutMemberId":ov["members"][0]["id"], "assignedAct":"hot-seat"});
    let edited = send(&h.gm, json_req(Method::PATCH, &path, edit)).await.json();
    assert_eq!(edited["promptText"], "When?");
    assert_eq!(edited["answerText"], "Today");
    assert_eq!(edited["aboutMemberId"], ov["members"][0]["id"]);
    for invalid in [json!({"promptText":" "}), json!({"answerText":""}), json!({"promptText":"a".repeat(281)}),
                    json!({"answerText":"a".repeat(1001)}), json!({"aboutMemberId":"ghost","status":"rejected"})] {
        assert_eq!(send(&h.gm, json_req(Method::PATCH, &path, invalid)).await.status, StatusCode::BAD_REQUEST);
    }
    assert_eq!(send(&h.gm, json_req(Method::PATCH, &path, json!({}))).await.json(), edited);
    assert!(edited.get("aboutName").is_none());
    for bad in [json!({"aboutName":"🐱".repeat(81)}), json!({"aboutName":"Sky", "aboutMemberId":ov["members"][0]["id"]})] {
        assert_eq!(send(&h.gm, json_req(Method::PATCH, &path, bad)).await.status, StatusCode::BAD_REQUEST);
    }
    let patch = |body| json_req(Method::PATCH, &path, body);
    let named = send(&h.gm, patch(json!({"aboutName":"  Sky\nHigh\u{7f}  "}))).await.json();
    assert_eq!(named["aboutName"], "Sky High");
    assert!(named["aboutMemberId"].is_null());
    assert_eq!(send(&h.gm, patch(json!({}))).await.json(), named);
    let member = send(&h.gm, patch(json!({"aboutMemberId":ov["members"][0]["id"]}))).await.json();
    assert_eq!(member, edited);
    for clear in [Value::Null, json!("  ")] {
        let named = send(&h.gm, patch(json!({"aboutName":"🐱".repeat(80)}))).await.json();
        assert_eq!(named["aboutName"], "🐱".repeat(80));
        assert!(send(&h.gm, patch(json!({"aboutName":clear}))).await.json().get("aboutName").is_none());
        assert_eq!(send(&h.gm, patch(json!({"aboutMemberId":ov["members"][0]["id"]}))).await.json(), edited);
        let cleared = send(&h.gm, json_req(Method::PATCH, &path, json!({"aboutMemberId":clear}))).await.json();
        assert!(cleared["aboutMemberId"].is_null());
        assert_eq!(cleared["assignedAct"], "hot-seat");
    }

    let p = send(&h.gm, json_req(Method::PATCH, &format!("/api/gm/prompts/{prompt_id}"), json!({"status": "rejected", "assignedAct": "awards"}))).await;
    assert_eq!(p.status, StatusCode::OK);
    assert_eq!(p.json()["status"], "rejected");
    let r = send(&h.gm, json_req(Method::PATCH, "/api/gm/prompts/nope", json!({"status": "approved"}))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);

    // Player sees GM moderation on their own items.
    let s = send(&h.submit, req(Method::GET, &format!("/api/submit/{t}/session"))).await.json();
    assert_eq!(s["myMedia"][0]["status"], "approved");

    assert_eq!(send(&h.gm, req(Method::DELETE, &format!("/api/gm/prompts/{prompt_id}"))).await.status, StatusCode::OK);
    assert_eq!(send(&h.gm, req(Method::DELETE, &format!("/api/gm/prompts/{prompt_id}"))).await.status, StatusCode::NOT_FOUND);
    assert_eq!(send(&h.gm, req(Method::DELETE, &format!("/api/gm/media/{item_id}"))).await.status, StatusCode::OK);
    assert_eq!(send(&h.gm, req(Method::GET, &format!("/api/gm/media/{item_id}/file"))).await.status, StatusCode::NOT_FOUND);

    // Selfie through GM, then member deletion wipes files + invite.
    send(&h.submit, multipart_req(&format!("/api/submit/{t}/avatar/selfie"), &[file_part("file", "s.jpg", "image/jpeg", &jpeg_with_exif())])).await;
    let r = send(&h.gm, req(Method::GET, &format!("/api/gm/members/{member_id}/selfie"))).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(!contains(&r.body, b"GPS-SECRET"));
    assert_eq!(send(&h.gm, req(Method::DELETE, &format!("/api/gm/members/{member_id}"))).await.status, StatusCode::OK);
    assert!(!h.dir.path().join(format!("local/submissions/{member_id}")).exists());
    assert_eq!(send(&h.gm, req(Method::GET, &format!("/api/gm/members/{member_id}/selfie"))).await.status, StatusCode::NOT_FOUND);
    assert_eq!(send(&h.gm, req(Method::POST, &format!("/api/gm/members/{member_id}/rotate-token"))).await.status, StatusCode::NOT_FOUND);
}

// ---------------------------------------------------------------------------
// Concurrency regressions (formal-verify-rewind-rumble findings F1–F3).
// Each test forces one of the explorer's interleavings deterministically:
//   G1: the GM request runs between a handler's authorize() and its next lock.
//   G2: the GM request runs while an upload body is still streaming.
// ---------------------------------------------------------------------------

async fn serve(h: &Harness) -> (SocketAddr, tokio::task::JoinHandle<std::io::Result<()>>) {
    let gm = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let submit = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = submit.local_addr().unwrap();
    (addr, tokio::spawn(rewind_rumble_server::run(h.state.clone(), gm, submit)))
}

/// A photo upload over real TCP, held open just before its closing boundary:
/// the handler has passed authorize() and its item-limit/quota snapshot and
/// is inside receive_file streaming the body (G2).
struct PausedUpload {
    stream: tokio::net::TcpStream,
    rest: Vec<u8>,
}

async fn start_paused_upload(h: &Harness, addr: SocketAddr, uri: &str) -> PausedUpload {
    let tmp = h.dir.path().join("local/tmp");
    assert!(all_files(&tmp).is_empty(), "no other upload in flight");
    let body = multipart_body(&[file_part("file", "a.jpg", "image/jpeg", &jpeg_with_exif())]);
    let split = body.len() - format!("\r\n--{BOUNDARY}--\r\n").len();
    let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
    let head = format!(
        "POST {uri} HTTP/1.1\r\nHost: {addr}\r\nContent-Type: multipart/form-data; boundary={BOUNDARY}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    stream.write_all(&body[..split]).await.unwrap();
    // receive_file creates tmp/<id>.part only after the snapshot was taken.
    for _ in 0..500 {
        if !all_files(&tmp).is_empty() {
            return PausedUpload { stream, rest: body[split..].to_vec() };
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("upload to {uri} never reached receive_file");
}

impl PausedUpload {
    /// Sends the rest of the body; returns (status, JSON body).
    async fn finish(mut self) -> (u16, Value) {
        self.stream.write_all(&self.rest).await.unwrap();
        let mut buf = Vec::new();
        self.stream.read_to_end(&mut buf).await.unwrap();
        let text = String::from_utf8_lossy(&buf).to_string();
        let code = text.split_whitespace().nth(1).unwrap().parse().unwrap();
        let body = text.split_once("\r\n\r\n").map_or("", |(_, b)| b);
        (code, serde_json::from_str(body).unwrap_or(Value::Null))
    }
}

/// G1: holds the store lock while the victim queues in authorize() and the GM
/// request queues behind it. The lock is FIFO, so on release the victim
/// authorizes, the GM request runs to completion, then the victim continues.
async fn race_in_lock_gap(h: &Harness, victim: Request<Body>, gm_req: Request<Body>) -> (Resp, Resp) {
    let guard = h.state.store.lock().await;
    let submit = h.submit.clone();
    let v = tokio::spawn(async move { send(&submit, victim).await });
    tokio::time::sleep(Duration::from_millis(20)).await;
    let gm = h.gm.clone();
    let g = tokio::spawn(async move { send(&gm, gm_req).await });
    tokio::time::sleep(Duration::from_millis(20)).await;
    drop(guard);
    (v.await.unwrap(), g.await.unwrap())
}

fn photo_upload(uri: &str) -> Request<Body> {
    multipart_req(uri, &[file_part("file", "a.jpg", "image/jpeg", &jpeg_with_exif())])
}

/// Alice with one photo, one prompt and a selfie: (member id, token, item id, prompt id).
async fn alice_with_everything(h: &Harness) -> (String, String, String, String) {
    let (id, t) = create_member(h, "Alice").await;
    let up = send(&h.submit, photo_upload(&format!("/api/submit/{t}/media"))).await;
    assert_eq!(up.status, StatusCode::OK);
    let item = up.json()["id"].as_str().unwrap().to_string();
    assert_eq!(send(&h.submit, photo_upload(&format!("/api/submit/{t}/avatar/selfie"))).await.status, StatusCode::OK);
    let p = send(&h.submit, json_req(Method::POST, &format!("/api/submit/{t}/prompts"), json!({
        "category": "quote", "promptText": "Best quote?", "answerText": "Pass the gravy"
    }))).await;
    assert_eq!(p.status, StatusCode::OK);
    let prompt = p.json()["id"].as_str().unwrap().to_string();
    let a = send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{t}/survey/unhinged-01"), json!({"selectedChoice": 0}))).await;
    assert_eq!(a.status, StatusCode::OK);
    (id, t, item, prompt)
}

async fn records(h: &Harness) -> Value {
    let s = h.state.store.lock().await;
    json!([s.members, s.media, s.prompts, s.survey_answers])
}

/// F1 (G1): every submit handler re-checks the token under the lock it reads or
/// commits with, so a rotation that completed first wins: 404 and no change.
#[tokio::test]
async fn rotation_in_the_lock_gap_stops_every_submit_handler() {
    type Victim = fn(&str, &str, &str) -> Request<Body>;
    let victims: [(&str, Victim); 11] = [
        ("session", |t, _, _| req(Method::GET, &format!("/api/submit/{t}/session"))),
        ("update_avatar", |t, _, _| json_req(Method::PUT, &format!("/api/submit/{t}/avatar"), json!({"bodyColor": "lavender", "hat": "party"}))),
        ("upload_selfie", |t, _, _| photo_upload(&format!("/api/submit/{t}/avatar/selfie"))),
        ("get_selfie", |t, _, _| req(Method::GET, &format!("/api/submit/{t}/avatar/selfie"))),
        ("upload_media", |t, _, _| photo_upload(&format!("/api/submit/{t}/media"))),
        ("get_media_file", |t, i, _| req(Method::GET, &format!("/api/submit/{t}/media/{i}/file"))),
        ("delete_media", |t, i, _| req(Method::DELETE, &format!("/api/submit/{t}/media/{i}"))),
        ("create_prompt", |t, _, _| json_req(Method::POST, &format!("/api/submit/{t}/prompts"), json!({"category": "quote", "promptText": "", "answerText": "late"}))),
        ("delete_prompt", |t, _, p| req(Method::DELETE, &format!("/api/submit/{t}/prompts/{p}"))),
        ("upsert_survey_answer", |t, _, _| json_req(Method::PUT, &format!("/api/submit/{t}/survey/unhinged-03"), json!({"customAnswer": "late"}))),
        ("delete_survey_answer", |t, _, _| req(Method::DELETE, &format!("/api/submit/{t}/survey/unhinged-01"))),
    ];
    for (name, victim) in victims {
        let h = harness();
        let (id, t, item, prompt) = alice_with_everything(&h).await;
        // Control: without the race the request succeeds.
        let control = harness();
        let (_, ct, ci, cp) = alice_with_everything(&control).await;
        assert_eq!(send(&control.submit, victim(&ct, &ci, &cp)).await.status, StatusCode::OK, "{name} control");

        let before = records(&h).await;
        let rotate = req(Method::POST, &format!("/api/gm/members/{id}/rotate-token"));
        let (v, g) = race_in_lock_gap(&h, victim(&t, &item, &prompt), rotate).await;
        assert_eq!(g.status, StatusCode::OK, "{name}: rotate");
        assert_eq!(v.status, StatusCode::NOT_FOUND, "{name}: old token succeeded after rotate-token completed: {}", String::from_utf8_lossy(&v.body));
        assert_eq!(records(&h).await, before, "{name}: old token changed state");
        assert!(all_files(&h.dir.path().join("local/tmp")).is_empty(), "{name}: tmp not cleaned");
        assert_eq!(all_files(&h.dir.path().join("local/submissions")).len(), 2, "{name}: photo + selfie only");
    }
}

/// F1 (G2): the holder of a leaked link can't keep an upload open across a
/// rotation and commit it afterwards.
#[tokio::test]
async fn rotation_during_an_upload_body_rejects_the_commit() {
    for endpoint in ["media", "avatar/selfie"] {
        let h = harness();
        let (addr, server) = serve(&h).await;
        let (id, t) = create_member(&h, "Alice").await;
        let upload = start_paused_upload(&h, addr, &format!("/api/submit/{t}/{endpoint}")).await;
        let r = send(&h.gm, req(Method::POST, &format!("/api/gm/members/{id}/rotate-token"))).await;
        assert_eq!(r.status, StatusCode::OK);
        let (code, body) = upload.finish().await;
        assert_eq!(code, 404, "{endpoint}: committed with the rotated token: {body}");
        {
            let s = h.state.store.lock().await;
            assert!(s.media.is_empty() && s.member(&id).unwrap().selfie.is_none(), "{endpoint}");
        }
        assert!(all_files(&h.dir.path().join("local/tmp")).is_empty(), "{endpoint}: tmp not cleaned");
        assert!(!h.dir.path().join(format!("local/submissions/{id}")).exists(), "{endpoint}: file or dir left behind");
        server.abort();
    }
}

/// F2: two uploads that each fit the free space when they start can't both
/// commit; the global quota is re-checked against the exact stored size.
#[tokio::test]
async fn disk_quota_is_rechecked_when_an_upload_commits() {
    // Stored (metadata-stripped) size of the fixture photo.
    let probe = harness();
    let (_, t) = create_member(&probe, "Probe").await;
    assert_eq!(send(&probe.submit, photo_upload(&format!("/api/submit/{t}/media"))).await.status, StatusCode::OK);
    let stored = probe.state.store.lock().await.disk_usage();
    // Room for one photo plus half of another.
    let quota = stored + stored / 2;
    assert!(jpeg_with_exif().len() as u64 <= quota, "one upload passes the streaming check");
    let limits = || Limits { disk_quota_bytes: quota, ..Limits::default() };

    for endpoint in ["media", "avatar/selfie"] {
        let h = harness_with(limits());
        let (addr, server) = serve(&h).await;
        let (a_id, a) = create_member(&h, "Alice").await;
        let (_, b) = create_member(&h, "Bob").await;
        let upload = start_paused_upload(&h, addr, &format!("/api/submit/{a}/{endpoint}")).await;
        assert_eq!(send(&h.submit, photo_upload(&format!("/api/submit/{b}/media"))).await.status, StatusCode::OK);
        let (code, body) = upload.finish().await;
        assert_eq!(code, 507, "{endpoint}: {body}");
        assert_eq!(body["code"], "disk_quota_exceeded");
        assert_eq!(h.state.store.lock().await.disk_usage(), stored, "{endpoint}: only Bob's photo is accounted");
        assert!(all_files(&h.dir.path().join("local/tmp")).is_empty(), "{endpoint}: tmp not cleaned");
        assert!(!h.dir.path().join(format!("local/submissions/{a_id}")).exists(), "{endpoint}: rejected file left behind");
        server.abort();
    }

    // Replacing a selfie only needs room for the difference, and the old file goes.
    let h = harness_with(limits());
    let (a_id, a) = create_member(&h, "Alice").await;
    let dir = h.dir.path().join(format!("local/submissions/{a_id}"));
    assert_eq!(send(&h.submit, photo_upload(&format!("/api/submit/{a}/avatar/selfie"))).await.status, StatusCode::OK);
    let first = all_files(&dir);
    let r = send(&h.submit, photo_upload(&format!("/api/submit/{a}/avatar/selfie"))).await;
    assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
    let second = all_files(&dir);
    assert_eq!((first.len(), second.len()), (1, 1));
    assert_ne!(first, second, "old selfie file removed");
    let s = h.state.store.lock().await;
    assert_eq!(s.disk_usage(), stored);
    let selfie = s.member(&a_id).unwrap().selfie.as_ref().unwrap();
    assert_eq!(second[0], dir.join(&selfie.file_name));
    assert_eq!(std::fs::metadata(&second[0]).unwrap().len(), selfie.size_bytes);
}

/// F3: an upload in flight when the GM deletes the member (or re-seeds) never
/// recreates submissions/<memberId>/, in either window.
#[tokio::test]
async fn inflight_upload_never_recreates_a_deleted_members_directory() {
    for endpoint in ["media", "avatar/selfie"] {
        for gm_op in ["delete-member", "seed-demo"] {
            let h = harness();
            let (addr, server) = serve(&h).await;
            let (id, t) = create_member(&h, "Alice").await;
            let gm_req = || match gm_op {
                "delete-member" => req(Method::DELETE, &format!("/api/gm/members/{id}")),
                _ => req(Method::POST, "/api/gm/seed-demo?force=true"),
            };
            let upload = start_paused_upload(&h, addr, &format!("/api/submit/{t}/{endpoint}")).await;
            assert_eq!(send(&h.gm, gm_req()).await.status, StatusCode::OK);
            let (code, _) = upload.finish().await;
            assert_eq!(code, 404, "{endpoint} vs {gm_op} (G2)");
            assert!(!h.dir.path().join(format!("local/submissions/{id}")).exists(), "{endpoint} vs {gm_op} (G2): directory recreated");
            assert!(all_files(&h.dir.path().join("local/tmp")).is_empty(), "{endpoint} vs {gm_op} (G2): tmp not cleaned");
            server.abort();
        }

        let h = harness();
        let (id, t) = create_member(&h, "Alice").await;
        let delete = req(Method::DELETE, &format!("/api/gm/members/{id}"));
        let (v, g) = race_in_lock_gap(&h, photo_upload(&format!("/api/submit/{t}/{endpoint}")), delete).await;
        assert_eq!((v.status, g.status), (StatusCode::NOT_FOUND, StatusCode::OK), "{endpoint} vs delete-member (G1)");
        assert!(!h.dir.path().join(format!("local/submissions/{id}")).exists(), "{endpoint} vs delete-member (G1): directory recreated");
        assert!(all_files(&h.dir.path().join("local/tmp")).is_empty());
    }
}

// ---------------------------------------------------------------------------
// Unhinged Survey
// ---------------------------------------------------------------------------

fn survey_put(token: &str, qid: &str, body: Value) -> Request<Body> {
    json_req(Method::PUT, &format!("/api/submit/{token}/survey/{qid}"), body)
}

async fn session_of(h: &Harness, token: &str) -> Value {
    let r = send(&h.submit, req(Method::GET, &format!("/api/submit/{token}/session"))).await;
    assert_eq!(r.status, StatusCode::OK);
    r.json()
}

fn read_local(h: &Harness, file: &str) -> Value {
    serde_json::from_slice(&std::fs::read(h.dir.path().join("local").join(file)).unwrap()).unwrap()
}

#[tokio::test]
async fn survey_starts_with_the_unhinged_deck_on_disk() {
    let h = harness();
    let (_, t) = create_member(&h, "Alice").await;
    let s = session_of(&h, &t).await;
    let qs = s["surveyQuestions"].as_array().unwrap();
    assert_eq!(qs.len(), 11);
    assert_eq!(qs[0]["id"], "unhinged-01");
    assert_eq!(qs[0]["kind"], "wyr");
    assert_eq!(qs[2]["kind"], "scenario");
    assert_eq!(qs[2]["allowCustomAnswer"], true);
    assert_eq!(qs[2]["choices"].as_array().unwrap().len(), 4);
    assert_eq!(qs[10]["kind"], "most-likely");
    assert_eq!(s["mySurveyAnswers"], json!([]));
    assert_eq!(read_local(&h, "survey-questions.json").as_array().unwrap().len(), 11);
}

#[tokio::test]
async fn survey_answers_are_blind_dropped_and_upserted() {
    let h = harness();
    let (a_id, a) = create_member(&h, "Alice").await;
    let (b_id, b) = create_member(&h, "Bob").await;
    const SECRET: &str = "rr-secret-custom-answer: bribe the cop with pie";

    // WYR pick, custom Scenario answer, Most Likely To pick (with roast notes).
    let r = send(&h.submit, survey_put(&a, "unhinged-01", json!({"selectedChoice": 1, "note": "  TSA bins build character \n"}))).await;
    assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
    let v = r.json();
    assert_eq!((v["memberId"].as_str(), v["selectedChoice"].as_u64()), (Some(a_id.as_str()), Some(1)));
    assert_eq!(v["note"], "TSA bins build character");
    let r = send(&h.submit, survey_put(&a, "unhinged-03", json!({"customAnswer": SECRET}))).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["customAnswer"], SECRET);
    assert_eq!(r.json()["selectedChoice"], Value::Null);
    let r = send(&h.submit, survey_put(&a, "unhinged-07", json!({"targetMemberId": b_id, "note": "the raccoon incident"}))).await;
    assert_eq!(r.status, StatusCode::OK);

    // Upsert: switching the scenario between a preset and a custom answer replaces, never duplicates.
    let r = send(&h.submit, survey_put(&a, "unhinged-03", json!({"selectedChoice": 3}))).await;
    assert_eq!(r.status, StatusCode::OK);
    let r = send(&h.submit, survey_put(&a, "unhinged-03", json!({"customAnswer": SECRET}))).await;
    assert_eq!(r.status, StatusCode::OK);
    let mine = session_of(&h, &a).await["mySurveyAnswers"].clone();
    assert_eq!(mine.as_array().unwrap().len(), 3);
    let scenario = mine.as_array().unwrap().iter().find(|x| x["questionId"] == "unhinged-03").unwrap();
    assert_eq!((scenario["customAnswer"].as_str(), &scenario["selectedChoice"]), (Some(SECRET), &Value::Null));
    let on_disk = read_local(&h, "survey-answers.json");
    assert_eq!(on_disk.as_array().unwrap().len(), 3);

    // Blind drop: Bob's session (on the tunnel port) never sees Alice's answers.
    let rb = send(&h.submit, req(Method::GET, &format!("/api/submit/{b}/session"))).await;
    assert_eq!(rb.json()["mySurveyAnswers"], json!([]));
    assert!(!contains(&rb.body, SECRET.as_bytes()));
    assert!(!contains(&rb.body, b"the raccoon incident"));
    // Bob can't clear (or even detect) Alice's answer.
    let r = send(&h.submit, req(Method::DELETE, &format!("/api/submit/{b}/survey/unhinged-03"))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(read_local(&h, "survey-answers.json"), on_disk);
    // No survey answer read exists on the submit port.
    for path in [
        "/api/gm/overview".to_string(),
        "/api/submit/survey".to_string(),
        format!("/api/submit/{b}/survey"),
        format!("/api/submit/{b}/survey/unhinged-03"),
        format!("/api/submit/{a}/survey/unhinged-03"),
    ] {
        let r = send(&h.submit, req(Method::GET, &path)).await;
        assert!(r.status == StatusCode::NOT_FOUND || r.status == StatusCode::METHOD_NOT_ALLOWED, "{path}: {}", r.status);
        assert!(!contains(&r.body, SECRET.as_bytes()), "{path}");
    }

    // The GM sees every answer.
    let o = send(&h.gm, req(Method::GET, "/api/gm/overview")).await.json();
    let all = o["surveyAnswers"].as_array().unwrap();
    assert_eq!(all.len(), 3);
    assert!(all.iter().all(|x| x["memberId"] == a_id.as_str() && x["memberName"] == "Alice"));

    // Owner clears their own answer.
    let r = send(&h.submit, req(Method::DELETE, &format!("/api/submit/{a}/survey/unhinged-01"))).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(session_of(&h, &a).await["mySurveyAnswers"].as_array().unwrap().len(), 2);
    let r = send(&h.submit, req(Method::DELETE, &format!("/api/submit/{a}/survey/unhinged-01"))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn survey_answers_are_validated() {
    let h = harness();
    let (_, a) = create_member(&h, "Alice").await;
    let long = "x".repeat(281);
    let bad: Vec<(&str, Value, &str)> = vec![
        ("unhinged-01", json!({"selectedChoice": 2}), "invalid_answer"),
        ("unhinged-01", json!({}), "invalid_answer"),
        ("unhinged-01", json!({"customAnswer": "mine"}), "invalid_answer"),
        ("unhinged-03", json!({"selectedChoice": 0, "customAnswer": "both"}), "invalid_answer"),
        ("unhinged-03", json!({"customAnswer": "   "}), "invalid_answer"),
        ("unhinged-03", json!({"customAnswer": long}), "field_too_long"),
        ("unhinged-03", json!({"selectedChoice": 0, "note": long}), "field_too_long"),
        ("unhinged-07", json!({"targetMemberId": "ghost"}), "invalid_answer"),
        ("unhinged-07", json!({"selectedChoice": 0}), "invalid_answer"),
        ("unhinged-07", json!({"selectedChoice": -1}), "invalid_body"),
    ];
    for (q, body, code) in &bad {
        let r = send(&h.submit, survey_put(&a, q, body.clone())).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{q} {body}");
        assert_eq!(r.json()["code"], *code, "{q} {body}");
    }
    // Exactly 280 characters is fine.
    let ok = send(&h.submit, survey_put(&a, "unhinged-03", json!({"customAnswer": "y".repeat(280)}))).await;
    assert_eq!(ok.status, StatusCode::OK);
    // Unknown question / unknown token: the same 404.
    let r = send(&h.submit, survey_put(&a, "no-such-question", json!({"selectedChoice": 0}))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = send(&h.submit, survey_put("not-a-token", "unhinged-01", json!({"selectedChoice": 0}))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = send(&h.submit, req(Method::DELETE, "/api/submit/not-a-token/survey/unhinged-03")).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(read_local(&h, "survey-answers.json").as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn survey_writes_are_rate_limited() {
    let h = harness_with(Limits { rate_capacity: 2.0, rate_refill_per_sec: 0.0, ..Limits::default() });
    let (_, t) = create_member(&h, "Alice").await;
    let pick = |c: u32| survey_put(&t, "unhinged-01", json!({"selectedChoice": c}));
    assert_eq!(send(&h.submit, pick(0)).await.status, StatusCode::OK);
    assert_eq!(send(&h.submit, pick(1)).await.status, StatusCode::OK);
    let r = send(&h.submit, pick(0)).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    let r = send(&h.submit, req(Method::DELETE, &format!("/api/submit/{t}/survey/unhinged-01"))).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(session_of(&h, &t).await["mySurveyAnswers"][0]["selectedChoice"], 1);
}

#[tokio::test]
async fn gm_edits_the_survey_deck_and_stale_answers_are_pruned() {
    let h = harness();
    let (_, a) = create_member(&h, "Alice").await;
    for (q, body) in [
        ("unhinged-01", json!({"selectedChoice": 1})),
        ("feud-unhinged-02", json!({"selectedChoice": 0})),
        ("unhinged-03", json!({"selectedChoice": 3})),
        ("feud-unhinged-04", json!({"customAnswer": "a moat"})),
    ] {
        assert_eq!(send(&h.submit, survey_put(&a, q, body)).await.status, StatusCode::OK);
    }
    let mut qs = send(&h.gm, req(Method::GET, "/api/gm/overview")).await.json()["surveyQuestions"].clone();
    let list = qs.as_array_mut().unwrap();
    // Edit Q1's prompt, move Q3 to the top with only 2 choices (the #3 pick is now out of range),
    // turn off custom answers on Q4, delete Q2, and add a brand-new question with no id.
    list[0]["prompt"] = json!("rr-edited: Tupperware OR TSA bin?");
    let mut q3 = list.remove(2);
    q3["choices"] = json!(["Cry", "Floor it"]);
    list.insert(0, q3);
    list[3]["allowCustomAnswer"] = json!(false);
    list.remove(2);
    list.push(json!({"kind": "wyr", "prompt": "rr-new: Socks with sandals OR crocs at a wedding?", "choices": ["Socks + sandals", "Wedding crocs"]}));
    let r = send(&h.gm, json_req(Method::PUT, "/api/gm/survey/questions", json!({"questions": list}))).await;
    assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
    let o = r.json();
    let saved = o["surveyQuestions"].as_array().unwrap();
    assert_eq!(saved.len(), 11);
    assert_eq!(saved[0]["id"], "unhinged-03");
    assert_eq!(saved[1]["prompt"], "rr-edited: Tupperware OR TSA bin?");
    assert_eq!(saved[2]["id"], "feud-unhinged-04");
    assert_eq!(saved[2]["allowCustomAnswer"], false);
    assert!(saved.iter().all(|q| q["id"] != "feud-unhinged-02"));
    let new_id = saved[10]["id"].as_str().unwrap().to_string();
    assert_eq!(new_id.len(), 36, "server assigns a UUID");
    // Only the answer that still fits (Q1, re-worded) survives.
    let answers = o["surveyAnswers"].as_array().unwrap();
    assert_eq!(answers.len(), 1, "{answers:?}");
    assert_eq!(answers[0]["questionId"], "unhinged-01");
    assert_eq!(read_local(&h, "survey-answers.json").as_array().unwrap().len(), 1);
    assert_eq!(read_local(&h, "survey-questions.json")[10]["id"], new_id.as_str());

    // The edit shows up immediately in the player's session.
    let s = session_of(&h, &a).await;
    assert_eq!(s["surveyQuestions"][1]["prompt"], "rr-edited: Tupperware OR TSA bin?");
    assert_eq!(s["surveyQuestions"][10]["prompt"], "rr-new: Socks with sandals OR crocs at a wedding?");
    assert_eq!(send(&h.submit, survey_put(&a, &new_id, json!({"selectedChoice": 0}))).await.status, StatusCode::OK);

    // Invalid decks are rejected without touching the saved one.
    let too_many: Vec<Value> = (0..41).map(|i| json!({"kind": "wyr", "prompt": format!("q{i}"), "choices": ["a", "b"]})).collect();
    for bad in [
        json!([{"kind": "wyr", "prompt": "One choice?", "choices": ["a"]}]),
        json!([{"kind": "most-likely", "prompt": "Who?", "choices": ["a"]}]),
        json!([{"kind": "scenario", "prompt": "", "choices": ["a", "b"]}]),
        json!([{"kind": "riddle", "prompt": "x", "choices": ["a", "b"]}]),
        json!([{"id": "../evil", "kind": "wyr", "prompt": "x", "choices": ["a", "b"]}]),
        json!([{"id": "dup", "kind": "wyr", "prompt": "x", "choices": ["a", "b"]}, {"id": "dup", "kind": "wyr", "prompt": "y", "choices": ["a", "b"]}]),
        Value::Array(too_many),
    ] {
        let r = send(&h.gm, json_req(Method::PUT, "/api/gm/survey/questions", json!({"questions": bad}))).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{bad}");
    }
    assert_eq!(read_local(&h, "survey-questions.json").as_array().unwrap().len(), 11);

    // Presets: Clean replaces the deck (and its answers); reloading Unhinged twice keeps answers.
    let r = send(&h.gm, json_req(Method::POST, "/api/gm/survey/preset", json!({"preset": "clean"}))).await;
    assert_eq!(r.status, StatusCode::OK);
    let o = r.json();
    assert_eq!(o["surveyQuestions"].as_array().unwrap().len(), 6);
    assert_eq!(o["surveyAnswers"], json!([]));
    let r = send(&h.gm, json_req(Method::POST, "/api/gm/survey/preset", json!({"preset": "unhinged"}))).await;
    assert_eq!(r.json()["surveyQuestions"].as_array().unwrap().len(), 11);
    assert_eq!(send(&h.submit, survey_put(&a, "feud-unhinged-05", json!({"selectedChoice": 2}))).await.status, StatusCode::OK);
    let r = send(&h.gm, json_req(Method::POST, "/api/gm/survey/preset", json!({"preset": "unhinged"}))).await;
    assert_eq!(r.json()["surveyAnswers"].as_array().unwrap().len(), 1);
    let r = send(&h.gm, json_req(Method::POST, "/api/gm/survey/preset", json!({"preset": "spicy"}))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);

    // GM survey routes are absent from the submit port and guarded on the GM port.
    for (m, p) in [(Method::PUT, "/api/gm/survey/questions"), (Method::POST, "/api/gm/survey/preset")] {
        let r = send(&h.submit, json_req(m.clone(), p, json!({"preset": "clean", "questions": []}))).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{p} on submit");
        let mut r = json_req(m, p, json!({"preset": "clean", "questions": []}));
        r.headers_mut().insert("cf-connecting-ip", "198.51.100.4".parse().unwrap());
        assert_eq!(send(&h.gm, r).await.status, StatusCode::FORBIDDEN, "{p} via tunnel");
    }
    assert_eq!(read_local(&h, "survey-questions.json").as_array().unwrap().len(), 11);
}

#[tokio::test]
async fn pr43_guarded_preset_load_refuses_answers_that_arrived_after_the_check() {
    let h = harness();
    let (_, token) = create_member(&h, "Zoe").await;
    let r = send(&h.gm, json_req(Method::POST, "/api/gm/survey/preset", json!({"preset": "unhinged"}))).await;
    assert_eq!(r.status, StatusCode::OK);
    // The GM's GET saw 0 answers...
    assert_eq!(send(&h.gm, req(Method::GET, "/api/gm/spice")).await.json()["deckAnswers"], 0);
    // ...then a player answers before the POST lands.
    assert_eq!(send(&h.submit, survey_put(&token, "feud-unhinged-05", json!({"selectedChoice": 2}))).await.status, StatusCode::OK);

    let r = send(&h.gm, json_req(Method::POST, "/api/gm/survey/preset", json!({"preset": "clean", "expectAnswerCount": 0}))).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    let v = r.json();
    assert_eq!((v["code"].as_str(), v["answerCount"].as_u64()), (Some("answers_exist"), Some(1)), "{v}");
    assert!(v["error"].as_str().unwrap().contains("1 answer"), "{v}");
    // Nothing changed: same deck, the answer survives in memory and on disk.
    assert_eq!(read_local(&h, "survey-questions.json").as_array().unwrap().len(), 11);
    assert_eq!(read_local(&h, "survey-answers.json").as_array().unwrap().len(), 1);
    assert_eq!(send(&h.gm, req(Method::GET, "/api/gm/overview")).await.json()["surveyAnswers"].as_array().unwrap().len(), 1);

    // Confirmed at the live count: the swap goes through.
    let r = send(&h.gm, json_req(Method::POST, "/api/gm/survey/preset", json!({"preset": "clean", "expectAnswerCount": 1}))).await;
    assert_eq!(r.status, StatusCode::OK);
    let o = r.json();
    assert_eq!((o["surveyQuestions"].as_array().unwrap().len(), &o["surveyAnswers"]), (6, &json!([])));
    assert_eq!(read_local(&h, "survey-answers.json"), json!([]));
}

#[tokio::test]
async fn deleting_a_member_deletes_their_survey_answers_and_picks_of_them() {
    let h = harness();
    let (a_id, a) = create_member(&h, "Alice").await;
    let (b_id, b) = create_member(&h, "Bob").await;
    assert_eq!(send(&h.submit, survey_put(&a, "unhinged-01", json!({"selectedChoice": 0}))).await.status, StatusCode::OK);
    assert_eq!(send(&h.submit, survey_put(&a, "feud-unhinged-08", json!({"targetMemberId": b_id}))).await.status, StatusCode::OK);
    assert_eq!(send(&h.submit, survey_put(&b, "unhinged-01", json!({"selectedChoice": 1}))).await.status, StatusCode::OK);
    assert_eq!(send(&h.submit, survey_put(&b, "unhinged-07", json!({"targetMemberId": a_id}))).await.status, StatusCode::OK);
    assert_eq!(send(&h.submit, survey_put(&b, "feud-unhinged-09", json!({"targetMemberId": b_id}))).await.status, StatusCode::OK);

    let r = send(&h.gm, req(Method::DELETE, &format!("/api/gm/members/{a_id}"))).await;
    assert_eq!(r.status, StatusCode::OK);
    let disk = read_local(&h, "survey-answers.json");
    let left: Vec<(&str, &str)> = disk
        .as_array()
        .unwrap()
        .iter()
        .map(|x| (x["memberId"].as_str().unwrap(), x["questionId"].as_str().unwrap()))
        .collect();
    assert_eq!(left, [(b_id.as_str(), "unhinged-01"), (b_id.as_str(), "feud-unhinged-09")]);
    assert_eq!(send(&h.gm, req(Method::GET, "/api/gm/overview")).await.json()["surveyAnswers"], disk);
    assert_eq!(session_of(&h, &b).await["mySurveyAnswers"], disk);

    // Re-seeding the demo family clears every answer (the roster is replaced).
    let r = send(&h.gm, req(Method::POST, "/api/gm/seed-demo?force=true")).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["surveyAnswers"], json!([]));
    assert_eq!(read_local(&h, "survey-answers.json"), json!([]));
}

#[tokio::test]
async fn chibi_catalog_round_trips_through_submit() {
    let h = harness();
    let (_, t) = create_member(&h, "Kit").await;
    let skins = ["porcelain", "peach", "honey", "caramel", "cocoa", "umber", "ivory", "sand", "golden", "olive", "sienna", "espresso"];
    let dyes = ["ink", "chestnut", "auburn", "blonde", "silver", "bubblegum", "cherry", "cobalt", "emerald", "lavender"];
    let styles = ["tuft", "bob", "bun", "curly", "spiky", "bald", "afro", "space-buns", "braids", "mullet",
        "pompadour", "mohawk", "beehive", "combover", "drama-bob", "bowl"];
    for (i, style) in styles.iter().enumerate() {
        let body = json!({
            "bodyColor": "sky", "hat": "none", "skinTone": skins[i % skins.len()],
            "hairStyle": style, "hairColor": dyes[i % dyes.len()]
        });
        let r = send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{t}/avatar"), body.clone())).await;
        assert_eq!(r.status, StatusCode::OK);
        for field in ["skinTone", "hairStyle", "hairColor"] {
            assert_eq!(r.json()["avatar"][field], body[field]);
        }
    }
}

#[tokio::test]
async fn chibi_look_fields_are_optional_persisted_and_backward_compatible() {
    let h = harness();
    let (member_id, t) = create_member(&h, "Cousin Kit").await;
    // Older clients and saved members carry no chibi fields: they stay absent on the wire and on disk.
    let r = send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{t}/avatar"), json!({"bodyColor": "mint", "hat": "crown"}))).await;
    assert_eq!(r.status, StatusCode::OK);
    let avatar = &r.json()["avatar"];
    for key in ["skinTone", "hairStyle", "hairColor"] {
        assert!(avatar.get(key).is_none(), "{key} must be omitted when never set");
    }
    let saved = read_local(&h, "members.json");
    let row = saved.as_array().unwrap().iter().find(|m| m["id"] == member_id).unwrap().clone();
    assert!(row.get("skinTone").is_none());

    // The chibi maker sends all three; they round-trip and persist.
    let r = send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{t}/avatar"), json!({
        "bodyColor": "sky", "hat": "beanie", "skinTone": "caramel", "hairStyle": "curly", "hairColor": "auburn"
    }))).await;
    assert_eq!(r.status, StatusCode::OK);
    let avatar = r.json()["avatar"].clone();
    assert_eq!((avatar["skinTone"].as_str(), avatar["hairStyle"].as_str(), avatar["hairColor"].as_str()), (Some("caramel"), Some("curly"), Some("auburn")));
    let saved = read_local(&h, "members.json");
    let row = saved.as_array().unwrap().iter().find(|m| m["id"] == member_id).unwrap().clone();
    assert_eq!((row["skinTone"].as_str(), row["hairStyle"].as_str(), row["hairColor"].as_str()), (Some("caramel"), Some("curly"), Some("auburn")));

    // An older client saving colour/hat only keeps the chibi look instead of wiping it.
    let r = send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{t}/avatar"), json!({"bodyColor": "coral", "hat": "party"}))).await;
    assert_eq!(r.json()["avatar"]["hairStyle"], "curly");
    // GM sees the same look.
    let ov = send(&h.gm, req(Method::GET, "/api/gm/overview")).await.json();
    let gm_row = ov["members"].as_array().unwrap().iter().find(|m| m["id"] == member_id).unwrap().clone();
    assert_eq!(gm_row["avatar"]["skinTone"], "caramel");

    // Unknown ids are rejected like any other bad enum.
    let r = send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{t}/avatar"), json!({"bodyColor": "coral", "hat": "party", "hairStyle": "unknown-cut"}))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn pre_chibi_members_file_reopens_and_keeps_chibi_look_through_legacy_updates() {
    let h = harness();
    let (member_id, t) = create_member(&h, "Legacy Lou").await;

    // Rewrite members.json exactly as a pre-D-17 build saved it: no skinTone / hairStyle / hairColor keys.
    let path = h.dir.path().join("local").join("members.json");
    let mut members = read_local(&h, "members.json");
    for m in members.as_array_mut().unwrap() {
        let obj = m.as_object_mut().unwrap();
        for key in ["skinTone", "hairStyle", "hairColor"] {
            obj.remove(key);
        }
    }
    std::fs::write(&path, serde_json::to_vec_pretty(&members).unwrap()).unwrap();

    // A fresh process loads the legacy file.
    let state = AppState::new(h.state.config.clone()).expect("reopen legacy members.json");
    let (gm, submit) = (gm_app(state.clone()), submit_app(state.clone()));
    let r = send(&submit, req(Method::GET, &format!("/api/submit/{t}/session"))).await;
    assert_eq!(r.status, StatusCode::OK);

    // The chibi maker saves all three fields, then an older client saves colour/hat only.
    let avatar_uri = format!("/api/submit/{t}/avatar");
    let r = send(&submit, json_req(Method::PUT, &avatar_uri, json!({
        "bodyColor": "sky", "hat": "beanie", "skinTone": "caramel", "hairStyle": "curly", "hairColor": "auburn"
    }))).await;
    assert_eq!(r.status, StatusCode::OK);
    let r = send(&submit, json_req(Method::PUT, &avatar_uri, json!({"bodyColor": "coral", "hat": "party"}))).await;
    assert_eq!(r.status, StatusCode::OK);
    let look = |v: &Value| (v["skinTone"].as_str().map(str::to_owned), v["hairStyle"].as_str().map(str::to_owned), v["hairColor"].as_str().map(str::to_owned));
    let want = (Some("caramel".to_owned()), Some("curly".to_owned()), Some("auburn".to_owned()));
    assert_eq!(look(&r.json()["avatar"]), want);
    assert_eq!(r.json()["avatar"]["bodyColor"], "coral");

    // Persisted on disk, visible to the GM, and still there after another restart.
    let row = read_local(&h, "members.json").as_array().unwrap().iter().find(|m| m["id"] == member_id).unwrap().clone();
    assert_eq!(look(&row), want);
    let ov = send(&gm, req(Method::GET, "/api/gm/overview")).await.json();
    let gm_row = ov["members"].as_array().unwrap().iter().find(|m| m["id"] == member_id).unwrap().clone();
    assert_eq!(look(&gm_row["avatar"]), want);
    let again = AppState::new(h.state.config.clone()).expect("reopen");
    let r = send(&submit_app(again), req(Method::GET, &format!("/api/submit/{t}/session"))).await;
    let session = r.json();
    assert_eq!(look(&session["member"]["avatar"]), want, "session after restart: {session}");
}

#[tokio::test]
async fn submit_listener_serves_only_the_linked_icons() {
    // Exact allowlist: adding or removing a route must fail here.
    let icons = [
        "favicon.ico",
        "favicon-16.png",
        "favicon-32.png",
        "apple-touch-icon.png",
        "icon-512.png",
    ];
    assert_eq!(SUBMIT_ICON_FILES.as_slice(), icons.as_slice(), "submit-listener icon allowlist changed");

    let dir = tempfile::tempdir().expect("temp dir");
    let dist = dir.path().join("dist");
    std::fs::create_dir_all(dist.join("assets")).unwrap();
    std::fs::write(dist.join("index.html"), "<!doctype html>").unwrap();
    std::fs::write(dist.join("assets/index-abc123.js"), "js").unwrap();
    for name in icons {
        std::fs::write(dist.join(name), name.as_bytes()).unwrap();
    }
    // Real files at the dist root that are not allowlisted. Every one must
    // 404, so a widened allowlist cannot pass by pointing at a missing file.
    let decoys = [
        "secret.txt",
        "robots.txt",
        "manifest.webmanifest",
        "sw.js",
        "favicon.svg",
        "icon-192.png",
        "sitemap.xml",
    ];
    for name in decoys {
        std::fs::write(dist.join(name), "nope").unwrap();
    }
    let mut config = Config::new(dir.path().join("local"));
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    config.web_dist = Some(dist);
    let state = AppState::new(config).expect("state");
    let submit = submit_app(state.clone());

    for name in icons {
        let r = send(&submit, req(Method::GET, &format!("/{name}"))).await;
        assert_eq!(r.status, StatusCode::OK, "/{name}");
        assert_eq!(r.body, name.as_bytes(), "/{name}");
    }
    // The bundle loads with a guest session (#137 round 1), never bare.
    let r = send(&submit, req(Method::GET, "/assets/index-abc123.js")).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "/assets bundle without a session");
    let r = send(&submit, req(Method::GET, &format!("/assets/index-abc123.js?room={}", state.join.code()))).await;
    assert_eq!(r.status, StatusCode::OK, "/assets bundle with the room code");

    let mut probes: Vec<String> = decoys.iter().map(|n| format!("/{n}")).collect();
    probes.extend(
        [
            "/index.html",
            "/",
            "/gm/studio",
            "/gm",
            "/tv",
            "/play",
            "/api/gm/state",
            "/api/gm/overview",
            "/api/room/state",
            "/ws/room",
            "/ws/gm",
            "/assets/../secret.txt",
            "/assets/..%2Frobots.txt",
            "/favicon.ico/x",
            "/icon-512.png/..%2Fsecret.txt",
            "/FAVICON.ICO",
            "/favicon.ico.bak",
        ]
        .map(String::from),
    );
    for path in &probes {
        let r = send(&submit, req(Method::GET, path)).await;
        assert!(
            r.status == StatusCode::NOT_FOUND || r.status == StatusCode::FORBIDDEN,
            "{path} leaked on the submit listener: {}",
            r.status
        );
        assert_ne!(r.body, b"nope".as_slice(), "{path} served a decoy");
    }
    let r = send(&submit, req(Method::POST, "/favicon.ico")).await;
    assert_ne!(r.status, StatusCode::OK, "icons are read-only");
}
