//! End-to-end tests against the real Axum routers (and real TCP listeners for
//! the port-split proof), each with a throwaway temp data directory.

use std::path::Path;

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use rewind_rumble_server::{gm_app, submit_app, AppState, Config, Limits};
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
    Request::builder()
        .method(Method::POST)
        .uri(uri)
        .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"))
        .body(Body::from(body))
        .unwrap()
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
        ("x-forwarded-for", "127.0.0.1"),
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
        "tunnelSubmitBaseUrl": "https://abc-def.trycloudflare.com/"
    }))).await;
    assert_eq!(r.status, StatusCode::OK);
    let ov = r.json();
    assert_eq!(ov["eventTitle"], "Hertz Fam 2026");
    assert_eq!(ov["blindBoxMode"], false);
    assert_eq!(ov["tunnelSubmitBaseUrl"], "https://abc-def.trycloudflare.com");
    // Omitted field keeps value; explicit null clears it.
    let ov = send(&h.gm, json_req(Method::POST, "/api/gm/settings", json!({"year": 2025}))).await.json();
    assert_eq!(ov["tunnelSubmitBaseUrl"], "https://abc-def.trycloudflare.com");
    let ov = send(&h.gm, json_req(Method::POST, "/api/gm/settings", json!({"tunnelSubmitBaseUrl": null}))).await.json();
    assert!(ov["tunnelSubmitBaseUrl"].is_null());
    let r = send(&h.gm, json_req(Method::POST, "/api/gm/settings", json!({"tunnelSubmitBaseUrl": "javascript:alert(1)"}))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert_eq!(r.json()["code"], "invalid_url");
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
        "status": "approved", "assignedAct": "freeze-frame", "freezeAtSec": 3.5, "caption": "The cake incident"
    }))).await;
    assert_eq!(r.status, StatusCode::OK);
    let m = r.json();
    assert_eq!(m["status"], "approved");
    assert_eq!(m["assignedAct"], "freeze-frame");
    assert_eq!(m["freezeAtSec"], 3.5);
    assert_eq!(m["caption"], "The cake incident");
    let m = send(&h.gm, json_req(Method::PATCH, &format!("/api/gm/media/{item_id}"), json!({"freezeAtSec": null}))).await.json();
    assert!(m["freezeAtSec"].is_null());
    assert_eq!(m["status"], "approved", "unspecified fields unchanged");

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
