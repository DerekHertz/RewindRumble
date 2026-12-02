//! `/api/gm/bingo*` end-to-end: CRUD + atomic persistence, line detection,
//! GM-port-only mounting, the tunnel guard, proof-photo scrubbing and demo seeding.

use std::path::Path;

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use rewind_rumble_server::{gm_app, submit_app, AppState, Config};
use serde_json::{json, Value};
use tempfile::TempDir;
use tower::ServiceExt;

struct Harness {
    _dir: TempDir,
    data: std::path::PathBuf,
    state: AppState,
    gm: Router,
    submit: Router,
}

fn harness() -> Harness {
    harness_with(|_| {})
}

fn config_for(data: &Path) -> Config {
    let mut config = Config::new(data);
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    config
}

fn harness_with(tweak: impl FnOnce(&mut Config)) -> Harness {
    let dir = tempfile::tempdir().expect("temp dir");
    let data = dir.path().join("local");
    let mut config = config_for(&data);
    tweak(&mut config);
    let state = AppState::new(config).expect("state");
    Harness {
        gm: gm_app(state.clone()),
        submit: submit_app(state.clone()),
        state,
        data,
        _dir: dir,
    }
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

const BOUNDARY: &str = "rr-bingo-boundary-3fQ9";

fn photo_req(uri: &str, data: &[u8]) -> Request<Body> {
    let mut body = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"proof.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(data);
    body.extend_from_slice(format!("\r\n--{BOUNDARY}--\r\n").as_bytes());
    Request::builder()
        .method(Method::POST)
        .uri(uri)
        .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"))
        .body(Body::from(body))
        .unwrap()
}

async fn create_member(h: &Harness, name: &str) -> String {
    let r = send(&h.gm, json_req(Method::POST, "/api/gm/members", json!({ "name": name }))).await;
    assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
    r.json()["member"]["id"].as_str().unwrap().to_string()
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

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

/// 25 open cells, with `marked` completed.
fn cells(marked: &[usize]) -> Vec<Value> {
    (0..25)
        .map(|i| json!({ "text": format!("Goal {i}"), "completed": marked.contains(&i) }))
        .collect()
}

fn lines_of(v: &Value) -> Vec<(String, u64, Vec<u64>)> {
    v["bingoLines"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| {
            (
                l["kind"].as_str().unwrap().to_string(),
                l["index"].as_u64().unwrap(),
                l["cells"].as_array().unwrap().iter().map(|c| c.as_u64().unwrap()).collect(),
            )
        })
        .collect()
}

/// A real, decodable JPEG with an APP1 EXIF segment carrying fake GPS text.
fn jpeg_with_exif() -> Vec<u8> {
    let (w, h) = (8u32, 8u32);
    let pixels: Vec<u8> = (0..w * h).flat_map(|i| [(i * 4) as u8, 120, 200]).collect();
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90)
        .encode(&pixels, w, h, image::ExtendedColorType::Rgb8)
        .unwrap();
    let mut tiff = b"Exif\0\0MM\0\x2a\0\0\0\x08".to_vec();
    tiff.extend_from_slice(&1u16.to_be_bytes());
    tiff.extend_from_slice(&[0x88, 0x25, 0x00, 0x04, 0, 0, 0, 1, 0, 0, 0, 0x1a]);
    tiff.extend_from_slice(&0u32.to_be_bytes());
    tiff.extend_from_slice(b"GPS-SECRET 37.7749N 122.4194W");
    let mut seg = vec![0xFF, 0xE1];
    seg.extend_from_slice(&((tiff.len() + 2) as u16).to_be_bytes());
    seg.extend_from_slice(&tiff);
    let mut out = jpeg[..2].to_vec();
    out.extend_from_slice(&seg);
    out.extend_from_slice(&jpeg[2..]);
    out
}

#[tokio::test]
async fn crud_round_trip_persists_atomically() {
    let h = harness();
    let rose = create_member(&h, "Rose").await;

    let empty = send(&h.gm, req(Method::GET, "/api/gm/bingo")).await;
    assert_eq!(empty.status, StatusCode::OK);
    assert_eq!(
        empty.json(),
        json!({ "cards": {}, "summaries": {}, "familyTotals": { "totalCompleted": 0, "totalBingos": 0, "totalCards": 0, "leaderMemberIds": [] } })
    );

    let mut body = cells(&[0, 1, 2, 3, 4]);
    body[12] = json!({ "text": "Optional Freebie", "completed": false, "freeSpace": true });
    body[7] = json!({
        "text": "  Walk to the mailbox  ",
        "completed": true,
        "revisedFrom": "Run a marathon",
        "progressNote": "Count: 12",
        "highlight": true
    });
    let r = send(&h.gm, json_req(Method::PUT, &format!("/api/gm/bingo/{rose}"), json!({ "title": "Rose's Big Year", "cells": body }))).await;
    assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
    let saved = r.json();
    assert_eq!(saved["card"]["memberId"], rose.as_str());
    assert_eq!(saved["card"]["title"], "Rose's Big Year");
    assert_eq!(saved["card"]["cells"][7]["text"], "Walk to the mailbox", "trimmed");
    assert_eq!(saved["card"]["cells"][7]["highlight"], true);
    assert!(saved["card"]["cells"][0].get("freeSpace").is_none(), "false flags are omitted");
    assert_eq!(saved["summary"]["completedCount"], 6);
    assert_eq!(saved["summary"]["revisedCount"], 1);
    assert_eq!(lines_of(&saved["summary"]), vec![("row".into(), 0, vec![0, 1, 2, 3, 4])]);

    let board = send(&h.gm, req(Method::GET, "/api/gm/bingo")).await.json();
    assert_eq!(board["cards"][&rose], saved["card"]);
    assert_eq!(board["summaries"][&rose], saved["summary"]);
    assert_eq!(board["familyTotals"], json!({ "totalCompleted": 6, "totalBingos": 1, "totalCards": 1, "leaderMemberIds": [rose] }));

    // Written atomically: the file parses, and no temp file is left behind.
    let on_disk: Value = serde_json::from_slice(&std::fs::read(h.data.join("bingo.json")).unwrap()).unwrap();
    assert_eq!(on_disk["cards"][&rose]["title"], "Rose's Big Year");
    let leftovers: Vec<_> = std::fs::read_dir(&h.data)
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");

    // A fresh process sees the same card.
    let reopened = AppState::new(h.state.config.clone()).unwrap();
    assert_eq!(reopened.store.lock().await.bingo.cards[&rose].title, "Rose's Big Year");

    let r = send(&h.gm, req(Method::DELETE, &format!("/api/gm/bingo/{rose}"))).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(send(&h.gm, req(Method::GET, "/api/gm/bingo")).await.json()["familyTotals"]["totalCards"], 0);
    let reopened = AppState::new(h.state.config.clone()).unwrap();
    assert!(reopened.store.lock().await.bingo.cards.is_empty());
}

#[tokio::test]
async fn missing_file_starts_empty_and_blank_titles_get_a_default() {
    let h = harness();
    assert!(!h.data.join("bingo.json").exists());
    let rose = create_member(&h, "Rose").await;
    let r = send(&h.gm, json_req(Method::POST, "/api/gm/settings", json!({ "year": 2030 }))).await;
    assert_eq!(r.status, StatusCode::OK);
    let r = send(&h.gm, json_req(Method::PUT, &format!("/api/gm/bingo/{rose}"), json!({ "title": "   ", "cells": cells(&[]) }))).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["card"]["title"], "Rose's 2030 Bingo");
}

#[tokio::test]
async fn saves_are_validated() {
    let h = harness();
    let rose = create_member(&h, "Rose").await;
    let uri = format!("/api/gm/bingo/{rose}");
    let put = |body: Value| json_req(Method::PUT, &uri, body);

    for n in [0usize, 24, 26] {
        let r = send(&h.gm, put(json!({ "cells": cells(&[])[..n.min(25)].iter().cloned().chain((25..n).map(|_| json!({"text": "x", "completed": false}))).collect::<Vec<_>>() }))).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{n} cells");
    }
    for field in ["text", "progressNote", "revisedFrom"] {
        let mut c = cells(&[]);
        c[3][field] = json!("x".repeat(401));
        let r = send(&h.gm, put(json!({ "cells": c }))).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{field}");
        assert_eq!(r.json()["code"], "field_too_long");
    }
    let mut c = cells(&[]);
    c[3]["text"] = json!("x".repeat(400));
    assert_eq!(send(&h.gm, put(json!({ "cells": c }))).await.status, StatusCode::OK, "400 chars is fine");

    let r = send(&h.gm, put(json!({ "title": "t".repeat(121), "cells": cells(&[]) }))).await;
    assert_eq!(r.json()["code"], "field_too_long");

    let mut c = cells(&[]);
    c[0]["mediaId"] = json!("not-a-real-photo");
    let r = send(&h.gm, put(json!({ "cells": c }))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert_eq!(r.json()["code"], "unknown_media");

    let r = send(&h.gm, json_req(Method::PUT, "/api/gm/bingo/nobody", json!({ "cells": cells(&[]) }))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(send(&h.gm, req(Method::DELETE, "/api/gm/bingo/nobody")).await.status, StatusCode::NOT_FOUND);
    assert!(!h.state.store.lock().await.bingo.cards.contains_key("nobody"));
}

#[tokio::test]
async fn detects_rows_columns_diagonals_and_multiple_bingos() {
    let h = harness();
    let rose = create_member(&h, "Rose").await;
    let uri = format!("/api/gm/bingo/{rose}");
    let line = |kind: &str, index: u64, cells: [u64; 5]| json!({ "kind": kind, "index": index, "cells": cells });
    let cases: Vec<(Vec<usize>, Vec<Value>)> = vec![
        (vec![15, 16, 17, 18, 19], vec![line("row", 3, [15, 16, 17, 18, 19])]),
        (vec![1, 6, 11, 16, 21], vec![line("column", 1, [1, 6, 11, 16, 21])]),
        (vec![0, 6, 12, 18, 24], vec![line("diagonal", 0, [0, 6, 12, 18, 24])]),
        (vec![4, 8, 12, 16, 20], vec![line("anti-diagonal", 0, [4, 8, 12, 16, 20])]),
        (vec![0, 1, 2, 3, 5, 6, 7, 8], vec![]),
        (
            // Row 2 + column 2 + both diagonals all cross the centre.
            vec![10, 11, 12, 13, 14, 2, 7, 17, 22, 0, 6, 18, 24, 4, 8, 16, 20],
            vec![
                line("row", 2, [10, 11, 12, 13, 14]),
                line("column", 2, [2, 7, 12, 17, 22]),
                line("diagonal", 0, [0, 6, 12, 18, 24]),
                line("anti-diagonal", 0, [4, 8, 12, 16, 20]),
            ],
        ),
    ];
    for (marked, expected) in cases {
        let r = send(&h.gm, json_req(Method::PUT, &uri, json!({ "cells": cells(&marked) }))).await;
        assert_eq!(r.status, StatusCode::OK);
        assert_eq!(r.json()["summary"]["bingoLines"], Value::Array(expected), "{marked:?}");
    }
    let r = send(&h.gm, json_req(Method::PUT, &uri, json!({ "cells": cells(&(0..25).collect::<Vec<_>>()) }))).await;
    assert_eq!(r.json()["summary"]["bingoLines"].as_array().unwrap().len(), 12, "blackout = 12 lines");
}

#[tokio::test]
async fn bingo_routes_are_not_mounted_on_the_submit_port() {
    let h = harness();
    let rose = create_member(&h, "Rose").await;
    let cases = [
        req(Method::GET, "/api/gm/bingo"),
        req(Method::GET, "/api/gm/bingo/m1"),
        json_req(Method::PUT, "/api/gm/bingo/m1", json!({ "cells": cells(&[]) })),
        json_req(Method::PUT, &format!("/api/gm/bingo/{rose}"), json!({ "cells": cells(&[]) })),
        req(Method::DELETE, "/api/gm/bingo/m1"),
        photo_req(&format!("/api/gm/bingo/{rose}/cell/0/media"), &jpeg_with_exif()),
    ];
    for r in cases {
        let uri = r.uri().to_string();
        let res = send(&h.submit, r).await;
        assert_eq!(res.status, StatusCode::NOT_FOUND, "{uri}");
        assert_eq!(res.json()["code"], "not_found");
    }
    assert!(h.state.store.lock().await.bingo.cards.is_empty(), "nothing was written");
}

#[tokio::test]
async fn gm_guard_rejects_proxied_bingo_requests() {
    let h = harness();
    let rose = create_member(&h, "Rose").await;
    let blocked: &[(&str, &str)] = &[
        ("cf-connecting-ip", "198.51.100.4"),
        ("x-forwarded-for", "198.51.100.4"),
        ("x-forwarded-host", "family-fun.trycloudflare.com"),
        ("host", "family-fun.trycloudflare.com"),
        ("forwarded", "for=198.51.100.4"),
    ];
    for (k, v) in blocked {
        let mut reqs = vec![
            req(Method::GET, "/api/gm/bingo"),
            json_req(Method::PUT, &format!("/api/gm/bingo/{rose}"), json!({ "cells": cells(&[0]) })),
            req(Method::DELETE, &format!("/api/gm/bingo/{rose}")),
            photo_req(&format!("/api/gm/bingo/{rose}/cell/0/media"), &jpeg_with_exif()),
        ];
        for r in reqs.iter_mut() {
            r.headers_mut().insert(*k, v.parse().unwrap());
        }
        for r in reqs {
            let uri = r.uri().to_string();
            assert_eq!(send(&h.gm, r).await.status, StatusCode::FORBIDDEN, "{k}: {v} {uri}");
        }
    }
    assert!(h.state.store.lock().await.bingo.cards.is_empty());
    let r = Request::builder().uri("/api/gm/bingo").header("host", "localhost:3001").body(Body::empty()).unwrap();
    assert_eq!(send(&h.gm, r).await.status, StatusCode::OK);
}

#[tokio::test]
async fn proof_photos_are_scrubbed_served_and_cleaned_up() {
    let h = harness();
    let rose = create_member(&h, "Rose").await;
    let upload = |i: &str, data: &[u8]| photo_req(&format!("/api/gm/bingo/{rose}/cell/{i}/media"), data);

    let raw = jpeg_with_exif();
    assert!(contains(&raw, b"GPS-SECRET"));
    let r = send(&h.gm, upload("6", &raw)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
    let v = r.json();
    let media_id = v["card"]["cells"][6]["mediaId"].as_str().unwrap().to_string();
    assert_eq!(v["card"]["title"], format!("Rose's {} Bingo", h.state.store.lock().await.settings.year));

    let media_dir = h.data.join("bingo-media").join(&rose);
    let files = all_files(&media_dir);
    assert_eq!(files.len(), 1);
    let stored = std::fs::read(&files[0]).unwrap();
    assert!(!contains(&stored, b"GPS-SECRET"), "EXIF/GPS stripped on disk");
    assert!(!contains(&stored, b"Exif\0\0"));

    // Served on the GM port through the shared media route, never on the submit port.
    let served = send(&h.gm, req(Method::GET, &format!("/api/gm/media/{media_id}/file"))).await;
    assert_eq!(served.status, StatusCode::OK);
    assert_eq!(served.headers[header::CONTENT_TYPE], "image/jpeg");
    assert_eq!(served.body, stored);
    assert_eq!(send(&h.submit, req(Method::GET, &format!("/api/gm/media/{media_id}/file"))).await.status, StatusCode::NOT_FOUND);
    // Never leaks into the player-visible media list.
    assert!(h.state.store.lock().await.media.is_empty());

    // Polyglots and non-images are refused; bad indices and members too.
    let mut poly = vec![0xFF, 0xD8, 0xFF, 0xE0];
    poly.extend_from_slice(b"<html><script>alert(1)</script></html>");
    let svg = b"<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>";
    let html = b"<!doctype html><html><body>hi</body></html>";
    for bad in [&poly[..], &svg[..], &html[..]] {
        let r = send(&h.gm, upload("7", bad)).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST);
        assert_eq!(r.json()["code"], "unsupported_file_type");
    }
    for idx in ["25", "-1", "abc"] {
        let r = send(&h.gm, upload(idx, &raw)).await;
        assert_eq!(r.status, StatusCode::BAD_REQUEST, "{idx}");
        assert_eq!(r.json()["code"], "invalid_cell");
    }
    assert_eq!(send(&h.gm, photo_req("/api/gm/bingo/nobody/cell/0/media", &raw)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(all_files(&media_dir).len(), 1, "rejected uploads leave nothing behind");
    assert!(all_files(&h.data.join("tmp")).is_empty());

    // Replacing a square's photo deletes the old file.
    let r = send(&h.gm, upload("6", &raw)).await.json();
    let second = r["card"]["cells"][6]["mediaId"].as_str().unwrap().to_string();
    assert_ne!(second, media_id);
    assert_eq!(all_files(&media_dir).len(), 1);
    assert_eq!(send(&h.gm, req(Method::GET, &format!("/api/gm/media/{media_id}/file"))).await.status, StatusCode::NOT_FOUND);

    // Saving the card without the mediaId removes the photo.
    let mut c = r["card"]["cells"].as_array().unwrap().clone();
    let r = send(&h.gm, json_req(Method::PUT, &format!("/api/gm/bingo/{rose}"), json!({ "cells": c.clone() }))).await;
    assert_eq!(r.status, StatusCode::OK, "keeping a known mediaId is fine");
    c[6].as_object_mut().unwrap().remove("mediaId");
    send(&h.gm, json_req(Method::PUT, &format!("/api/gm/bingo/{rose}"), json!({ "cells": c }))).await;
    assert!(all_files(&media_dir).is_empty());
    assert!(h.state.store.lock().await.bingo.media.is_empty());

    // Deleting the member removes their card and photos.
    send(&h.gm, upload("0", &raw)).await;
    assert_eq!(all_files(&media_dir).len(), 1);
    assert_eq!(send(&h.gm, req(Method::DELETE, &format!("/api/gm/members/{rose}"))).await.status, StatusCode::OK);
    assert!(!media_dir.exists());
    let board = send(&h.gm, req(Method::GET, "/api/gm/bingo")).await.json();
    assert_eq!(board["cards"], json!({}));
}

#[tokio::test]
async fn another_members_photo_cannot_be_borrowed() {
    let h = harness();
    let rose = create_member(&h, "Rose").await;
    let hal = create_member(&h, "Hal").await;
    let r = send(&h.gm, photo_req(&format!("/api/gm/bingo/{rose}/cell/0/media"), &jpeg_with_exif())).await.json();
    let roses_photo = r["card"]["cells"][0]["mediaId"].clone();
    let mut c = cells(&[]);
    c[0]["mediaId"] = roses_photo;
    let r = send(&h.gm, json_req(Method::PUT, &format!("/api/gm/bingo/{hal}"), json!({ "cells": c }))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert_eq!(r.json()["code"], "unknown_media");
}

#[tokio::test]
async fn demo_family_seeds_fictional_bingo_cards() {
    let h = harness();
    let r = send(&h.gm, req(Method::POST, "/api/gm/seed-demo")).await;
    assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
    let board = send(&h.gm, req(Method::GET, "/api/gm/bingo")).await.json();
    let cards = board["cards"].as_object().unwrap();
    assert_eq!(cards.len(), 8, "every demo member has a card");
    let mut any_note = false;
    for (id, card) in cards {
        let cells = card["cells"].as_array().unwrap();
        assert_eq!(cells.len(), 25, "{id}");
        assert_eq!(cells[12]["text"], "Optional Freebie", "{id}");
        assert_eq!(cells[12]["freeSpace"], true, "{id}");
        any_note |= cells.iter().any(|c| c["progressNote"].as_str().is_some_and(|n| n.starts_with("Count:")));
    }
    assert!(any_note, "funny Count: notes");
    let nana = &board["summaries"]["grandma-rose"];
    assert!(!nana["bingoLines"].as_array().unwrap().is_empty(), "Nana has a real 5-in-a-row");
    assert!(nana["revisedCount"].as_u64().unwrap() >= 1, "Nana moved the goalposts");
    assert!(board["familyTotals"]["totalBingos"].as_u64().unwrap() >= 2);
    assert_eq!(board["familyTotals"]["leaderMemberIds"], json!(["mom-claire"]), "Mom has 3 bingos");

    // Re-seeding with force wipes proof photos and reseeds the cards.
    let r = send(&h.gm, photo_req("/api/gm/bingo/grandma-rose/cell/3/media", &jpeg_with_exif())).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(send(&h.gm, req(Method::POST, "/api/gm/seed-demo?force=true")).await.status, StatusCode::OK);
    assert!(all_files(&h.data.join("bingo-media")).is_empty());
    let board = send(&h.gm, req(Method::GET, "/api/gm/bingo")).await.json();
    assert!(board["cards"]["grandma-rose"]["cells"][3].get("mediaId").is_none());
    assert_eq!(board["cards"].as_object().unwrap().len(), 8);
}

/// Makes every later `bingo.json` write fail: a directory now sits at its path,
/// so the atomic rename over it is refused on every OS.
fn break_bingo_writes(h: &Harness) {
    let path = h.data.join("bingo.json");
    let _ = std::fs::remove_file(&path);
    std::fs::create_dir_all(path.join("blocker")).unwrap();
}

fn heal_bingo_writes(h: &Harness) {
    std::fs::remove_dir_all(h.data.join("bingo.json")).unwrap();
}

#[tokio::test]
async fn failed_reseed_write_keeps_existing_proof_photos() {
    let h = harness();
    assert_eq!(send(&h.gm, req(Method::POST, "/api/gm/seed-demo")).await.status, StatusCode::OK);
    let r = send(&h.gm, photo_req("/api/gm/bingo/grandma-rose/cell/3/media", &jpeg_with_exif())).await;
    assert_eq!(r.status, StatusCode::OK);
    let media_id = r.json()["card"]["cells"][3]["mediaId"].as_str().unwrap().to_string();
    let media_dir = h.data.join("bingo-media");
    assert_eq!(all_files(&media_dir).len(), 1);

    break_bingo_writes(&h);
    let r = send(&h.gm, req(Method::POST, "/api/gm/seed-demo?force=true")).await;
    assert_eq!(r.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(all_files(&media_dir).len(), 1, "photos are unlinked only after the new bingo.json is durable");
    let board = send(&h.gm, req(Method::GET, "/api/gm/bingo")).await.json();
    assert_eq!(board["cards"]["grandma-rose"]["cells"][3]["mediaId"], media_id, "in-memory book untouched");
    let served = send(&h.gm, req(Method::GET, &format!("/api/gm/media/{media_id}/file"))).await;
    assert_eq!(served.status, StatusCode::OK);

    heal_bingo_writes(&h);
    assert_eq!(send(&h.gm, req(Method::POST, "/api/gm/seed-demo?force=true")).await.status, StatusCode::OK);
    assert!(all_files(&media_dir).is_empty());
}

#[tokio::test]
async fn failed_member_delete_write_keeps_card_and_photos() {
    let h = harness();
    let rose = create_member(&h, "Rose").await;
    let r = send(&h.gm, photo_req(&format!("/api/gm/bingo/{rose}/cell/0/media"), &jpeg_with_exif())).await;
    assert_eq!(r.status, StatusCode::OK);
    let media_dir = h.data.join("bingo-media").join(&rose);

    break_bingo_writes(&h);
    let r = send(&h.gm, req(Method::DELETE, &format!("/api/gm/members/{rose}"))).await;
    assert_eq!(r.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(all_files(&media_dir).len(), 1);
    {
        let store = h.state.store.lock().await;
        assert!(store.member(&rose).is_some(), "nothing changed in memory");
        assert!(store.bingo.cards.contains_key(&rose));
        assert_eq!(store.bingo.media.len(), 1);
    }

    heal_bingo_writes(&h);
    assert_eq!(send(&h.gm, req(Method::DELETE, &format!("/api/gm/members/{rose}"))).await.status, StatusCode::OK);
    assert!(!media_dir.exists());
}

#[tokio::test]
async fn failed_upload_commit_unlinks_the_new_photo() {
    let h = harness();
    let rose = create_member(&h, "Rose").await;
    break_bingo_writes(&h);
    let r = send(&h.gm, photo_req(&format!("/api/gm/bingo/{rose}/cell/4/media"), &jpeg_with_exif())).await;
    assert_eq!(r.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(all_files(&h.data.join("bingo-media")).is_empty(), "no stranded photo");
    assert!(all_files(&h.data.join("tmp")).is_empty());
    let store = h.state.store.lock().await;
    assert!(store.bingo.media.is_empty() && store.bingo.cards.is_empty());
}

#[tokio::test]
async fn startup_sweeps_orphaned_proof_photos() {
    let h = harness();
    let rose = create_member(&h, "Rose").await;
    let upload = |i: usize| photo_req(&format!("/api/gm/bingo/{rose}/cell/{i}/media"), &jpeg_with_exif());
    let keep = send(&h.gm, upload(0)).await.json();
    let keep_id = keep["card"]["cells"][0]["mediaId"].as_str().unwrap().to_string();
    let gone = send(&h.gm, upload(1)).await.json();
    let gone_id = gone["card"]["cells"][1]["mediaId"].as_str().unwrap().to_string();
    let media_root = h.data.join("bingo-media");
    assert_eq!(all_files(&media_root).len(), 2);

    // Simulate a crash mid-write: a record no card references, a card pointer to
    // a missing record, and stray files that no record owns.
    let path = h.data.join("bingo.json");
    let mut book: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    book["cards"][&rose]["cells"][1].as_object_mut().unwrap().remove("mediaId");
    book["cards"][&rose]["cells"][2]["mediaId"] = json!("ghost-record");
    std::fs::write(&path, serde_json::to_vec(&book).unwrap()).unwrap();
    std::fs::write(media_root.join(&rose).join("stray.jpg"), b"x").unwrap();
    std::fs::create_dir_all(media_root.join("ghost-member")).unwrap();
    std::fs::write(media_root.join("ghost-member").join("a.jpg"), b"x").unwrap();
    std::fs::write(media_root.join("loose.bin"), b"x").unwrap();

    let state = AppState::new(config_for(&h.data)).expect("reopen");
    let files = all_files(&media_root);
    assert_eq!(files.len(), 1, "only the referenced photo survives: {files:?}");
    assert!(!media_root.join("ghost-member").exists());
    let store = state.store.lock().await;
    assert!(store.bingo.media.contains_key(&keep_id));
    assert!(!store.bingo.media.contains_key(&gone_id));
    assert_eq!(store.bingo.cards[&rose].cells[2].media_id, None, "dangling pointer cleared");
    let on_disk: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(on_disk["media"].as_object().unwrap().len(), 1, "sweep persisted");
}

#[tokio::test]
async fn concurrent_uploads_cannot_oversubscribe_the_quota() {
    // Measure one scrubbed proof photo, then allow room for one and a half.
    let probe = harness();
    let m = create_member(&probe, "Probe").await;
    send(&probe.gm, photo_req(&format!("/api/gm/bingo/{m}/cell/0/media"), &jpeg_with_exif())).await;
    let one = probe.state.store.lock().await.disk_usage();
    assert!(one > 0);

    let h = harness_with(|c| c.limits.disk_quota_bytes = one + one / 2);
    let rose = create_member(&h, "Rose").await;
    let hal = create_member(&h, "Hal").await;
    let raw = jpeg_with_exif();
    let (a, b) = tokio::join!(
        send(&h.gm, photo_req(&format!("/api/gm/bingo/{rose}/cell/0/media"), &raw)),
        send(&h.gm, photo_req(&format!("/api/gm/bingo/{hal}/cell/0/media"), &raw)),
    );
    let ok = [a.status, b.status].iter().filter(|s| **s == StatusCode::OK).count();
    assert_eq!(ok, 1, "exactly one fits: {} / {}", a.status, b.status);
    let store = h.state.store.lock().await;
    assert!(store.disk_usage() <= one + one / 2);
    assert_eq!(all_files(&h.data.join("bingo-media")).len(), 1);
}
