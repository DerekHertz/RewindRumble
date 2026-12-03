//! D-27: spice setting and the Google Forms CSV importer, end to end against
//! the real routers. Fixtures use only the fictional demo family.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use rewind_rumble_server::show::{RoundKind, ShowCtx, ShowEngine, ShowGmCommand, ShowPhase, TimerConfig};
use rewind_rumble_server::{gm_app, lobby, submit_app, AppState, Config};
use serde_json::{json, Value};
use tempfile::TempDir;
use tower::ServiceExt;

struct Harness {
    _dir: TempDir,
    data: PathBuf,
    state: AppState,
    gm: Router,
    submit: Router,
}

fn harness() -> Harness {
    let dir = tempfile::tempdir().expect("temp dir");
    let data = dir.path().join("local");
    let mut config = Config::new(&data);
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    let state = AppState::new(config).expect("state");
    Harness { gm: gm_app(state.clone()), submit: submit_app(state.clone()), state, data, _dir: dir }
}

async fn send(router: &Router, req: Request<Body>) -> (StatusCode, Value) {
    let res = router.clone().oneshot(req).await.expect("infallible");
    let status = res.status();
    let body = res.into_body().collect().await.expect("body").to_bytes();
    (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

fn json_req(method: Method, uri: &str, body: &Value) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn get(uri: &str) -> Request<Body> {
    Request::builder().uri(uri).body(Body::empty()).unwrap()
}

fn with_header(mut r: Request<Body>, k: &'static str, v: &str) -> Request<Body> {
    r.headers_mut().insert(k, v.parse().unwrap());
    r
}

/// Every file under the data dir with its bytes (to prove "no writes").
fn snapshot(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                stack.push(p);
            } else {
                out.push((p.clone(), std::fs::read(&p).unwrap()));
            }
        }
    }
    out.sort();
    out
}

async fn seed_demo(h: &Harness) {
    let (s, _) = send(&h.gm, json_req(Method::POST, "/api/gm/seed-demo", &json!({}))).await;
    assert_eq!(s, StatusCode::OK);
}

const FORM_CSV: &str = "\u{FEFF}Timestamp,Name,Email Address,Who is most likely to go MIA for 6 months?,Name something you'd pack for a trip,If your refrigerator could talk...\r\n\
2026/12/01 9:00,Grandma Rose,rose@example.test,Uncle Leo,\"1. Passport\n2. Snacks\",Please stop opening me at 2am\r\n\
2026/12/01 9:05,Pops,hal@example.test,Leo or Zoe,\"passports, toothbrush\",\r\n\
2026/12/01 9:10,Claire,claire@example.test,Zoe & Sam,\"1. Passport 2. Sunscreen\",\"Your leftovers have \"\"leftovers\"\" 🍝\"\r\n\
2026/12/01 9:15,Sam,sam@example.test,Uncle Leo,Snacks,I\u{2019}m cold and lonely\r\n\
2026/12/01 9:20,grandma rose,rose@example.test,Zoe,,\r\n";

#[tokio::test]
async fn spice_is_gm_only_persisted_and_demo_packs_play_cozy() {
    let h = harness();
    assert_eq!(send(&h.gm, get("/api/gm/spice")).await, (StatusCode::OK, json!({"spice": "unhinged"})), "local default");

    let (s, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/spice", &json!({"spice": "cozy"}))).await;
    assert_eq!((s, v), (StatusCode::OK, json!({"spice": "cozy"})));
    let settings: Value = serde_json::from_slice(&std::fs::read(h.data.join("settings.json")).unwrap()).unwrap();
    assert_eq!(settings["spice"], "cozy");
    let (s, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/spice", &json!({"spice": "spicy"}))).await;
    assert_eq!((s, v["code"].as_str()), (StatusCode::BAD_REQUEST, Some("invalid_body")));

    // The submit listener never mounts it.
    assert_eq!(send(&h.submit, get("/api/gm/spice")).await.0, StatusCode::NOT_FOUND);
    let (s, _) = send(&h.submit, json_req(Method::PUT, "/api/gm/spice", &json!({"spice": "unhinged"}))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    // Tunnel/proxy traffic is refused before the handler runs.
    for (k, v) in [("x-forwarded-for", "198.51.100.4"), ("cf-connecting-ip", "198.51.100.4"), ("forwarded", "for=198.51.100.4")] {
        let r = with_header(json_req(Method::PUT, "/api/gm/spice", &json!({"spice": "unhinged"})), k, v);
        assert_eq!(send(&h.gm, r).await.0, StatusCode::FORBIDDEN, "{k}");
        assert_eq!(send(&h.gm, with_header(get("/api/gm/spice"), k, v)).await.0, StatusCode::FORBIDDEN, "{k}");
    }
    assert_eq!(h.state.store.lock().await.settings.spice, rewind_rumble_server::model::SpiceLevel::Cozy, "refused PUTs changed nothing");

    // A demo pack that names no spice plays cozy.
    send(&h.gm, json_req(Method::PUT, "/api/gm/spice", &json!({"spice": "unhinged"}))).await;
    seed_demo(&h).await;
    assert_eq!(send(&h.gm, get("/api/gm/spice")).await.1, json!({"spice": "cozy"}));
}

#[tokio::test]
async fn forms_csv_routes_are_gm_only_and_proxy_refused() {
    let h = harness();
    seed_demo(&h).await;
    let before = snapshot(&h.data);
    let preview = json!({"csv": FORM_CSV});
    let import = json!({"surveySays": [{"prompt": "P", "respondents": 2, "answers": [{"label": "A", "count": 2}, {"label": "B", "count": 1}]}]});
    for (uri, body) in [("/api/gm/forms-csv/preview", &preview), ("/api/gm/forms-csv/import", &import)] {
        let (s, v) = send(&h.submit, json_req(Method::POST, uri, body)).await;
        assert_eq!((s, v["code"].as_str()), (StatusCode::NOT_FOUND, Some("not_found")), "{uri} on :3002");
        for (k, val) in [("x-forwarded-for", "198.51.100.4"), ("cf-connecting-ip", "198.51.100.4"), ("x-forwarded-host", "family-fun.trycloudflare.com")] {
            let (s, v) = send(&h.gm, with_header(json_req(Method::POST, uri, body), k, val)).await;
            assert_eq!((s, v["code"].as_str()), (StatusCode::FORBIDDEN, Some("forbidden")), "{uri} with {k}");
        }
    }
    assert_eq!(snapshot(&h.data), before, "nothing was written");
}

#[tokio::test]
async fn preview_never_writes_and_import_plays_in_act3() {
    let h = harness();
    seed_demo(&h).await;
    let before = snapshot(&h.data);
    let (s, p) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/preview", &json!({"csv": FORM_CSV}))).await;
    assert_eq!(s, StatusCode::OK, "{p}");
    assert_eq!(snapshot(&h.data), before, "preview is in-memory only");
    assert!(!h.data.join("feud-rounds.json").exists());
    assert!(!p.to_string().contains("example.test"), "emails are never echoed");

    assert_eq!(p["respondents"].as_array().unwrap().len(), 4, "Grandma Rose's two submissions merged");
    let ids: BTreeSet<&str> = p["respondents"].as_array().unwrap().iter().filter_map(|r| r["matchedMemberId"].as_str()).collect();
    assert_eq!(ids, BTreeSet::from(["grandma-rose", "grandpa-hal", "mom-claire", "cousin-sam"]));
    let ss = &p["surveySays"][0];
    assert_eq!((ss["answers"][0]["label"].as_str(), ss["answers"][0]["count"].as_u64()), (Some("Passport"), Some(3)));
    let quotes: Vec<&str> = p["whoWroteThat"].as_array().unwrap().iter().filter_map(|w| w["quote"].as_str()).collect();
    assert!(quotes.contains(&"Your leftovers have \"leftovers\" 🍝"), "{quotes:?}");
    assert!(p["mostLikely"][0]["votes"].as_array().unwrap().len() >= 3);

    // The GM unticks a quote and edits a label, then imports the rest as-is.
    let mut survey_says = p["surveySays"].clone();
    survey_says[0]["answers"][0]["label"] = json!("Passport!!");
    let who: Vec<Value> = p["whoWroteThat"].as_array().unwrap().iter().filter(|w| w["authorMemberId"] != "grandma-rose").cloned().collect();
    let body = json!({"mostLikely": p["mostLikely"], "surveySays": survey_says, "whoWroteThat": who});
    let (s, v) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/import", &body)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((v["surveySays"].as_u64(), v["whoWroteThat"].as_u64(), v["mostLikely"].as_u64()), (Some(1), Some(who.len() as u64), Some(1)));

    // Written only inside the data dir.
    let bank: Value = serde_json::from_slice(&std::fs::read(h.data.join("feud-rounds.json")).unwrap()).unwrap();
    assert_eq!(bank["surveySays"][0]["answers"][0]["label"], "Passport!!");
    assert!(!bank.to_string().contains("Please stop opening me"), "the excluded quote stays out");
    let questions: Value = serde_json::from_slice(&std::fs::read(h.data.join("survey-questions.json")).unwrap()).unwrap();
    let ml = questions.as_array().unwrap().iter().find(|q| q["prompt"] == "Who is most likely to go MIA for 6 months?").unwrap();
    assert_eq!(ml["kind"], "most-likely");
    let answers: Value = serde_json::from_slice(&std::fs::read(h.data.join("survey-answers.json")).unwrap()).unwrap();
    assert!(answers.as_array().unwrap().iter().any(|a| a["questionId"] == ml["id"] && a["memberId"] == "grandma-rose" && a["targetMemberId"] == "cousin-zoe"));

    // Re-importing replaces instead of duplicating.
    let (s, _) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/import", &body)).await;
    assert_eq!(s, StatusCode::OK);
    let n = h.state.store.lock().await.survey_questions.iter().filter(|q| q.prompt == "Who is most likely to go MIA for 6 months?").count();
    assert_eq!(n, 1);

    // The next show plays the imported rounds in Act 3.
    let src = lobby::deck_source(&h.state).await;
    let ctx = ShowCtx { seats: &[], now_ms: 0, timers: TimerConfig::default() };
    let mut e = ShowEngine::default();
    e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, Some(&src), &ctx).unwrap();
    let mut kinds = BTreeSet::new();
    for _ in 0..40 {
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &ctx).unwrap();
        let snap = e.public_snapshot();
        if snap.view.phase() != ShowPhase::Act3HotSeat {
            break;
        }
        if let Some(p) = snap.view.quiz().and_then(|q| q.prompt.as_ref()) {
            kinds.insert(format!("{:?}", p.kind));
        }
    }
    assert!(kinds.contains(&format!("{:?}", RoundKind::SurveySays)) && kinds.contains(&format!("{:?}", RoundKind::WhoWroteThat)), "{kinds:?}");
}

#[tokio::test]
async fn bad_csv_and_bad_imports_are_refused_without_writes() {
    let h = harness();
    seed_demo(&h).await;
    let before = snapshot(&h.data);
    let post = |uri: &str, body: Value| json_req(Method::POST, uri, &body);

    let (s, v) = send(&h.gm, post("/api/gm/forms-csv/preview", json!({"csv": "Name,Q\nZoe,\"never closed"}))).await;
    assert_eq!((s, v["code"].as_str()), (StatusCode::BAD_REQUEST, Some("invalid_csv")));
    let (s, v) = send(&h.gm, post("/api/gm/forms-csv/preview", json!({"csv": "Name,Q\nZoe,a\"b"}))).await;
    assert_eq!((s, v["code"].as_str()), (StatusCode::BAD_REQUEST, Some("invalid_csv")));
    let big = format!("Name,Q\n{}", "Zoe,x\n".repeat(400_000));
    let (s, v) = send(&h.gm, post("/api/gm/forms-csv/preview", json!({"csv": big}))).await;
    assert_eq!((s, v["code"].as_str()), (StatusCode::PAYLOAD_TOO_LARGE, Some("too_large")));
    let huge_body = "x".repeat(6 * 1024 * 1024);
    let (s, _) = send(&h.gm, post("/api/gm/forms-csv/preview", json!({"csv": huge_body}))).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE, "body cap");

    let bad_imports = [
        json!({"whoWroteThat": [{"prompt": "P", "quote": "Q", "authorMemberId": "not-a-member"}]}),
        json!({"whoWroteThat": [{"prompt": "P", "quote": "Q", "authorMemberId": "cousin-zoe", "decoyMemberIds": ["cousin-zoe"]}]}),
        json!({"surveySays": [{"prompt": "P", "respondents": 1, "answers": [{"label": "A", "count": 5}, {"label": "B", "count": 1}]}]}),
        json!({"mostLikely": [{"prompt": "Most likely to nap?", "votes": [{"voterMemberId": "cousin-zoe", "targetMemberId": "stranger"}]}]}),
        json!({"mostLikely": [{"prompt": "   ", "votes": []}]}),
    ];
    for b in bad_imports {
        let (s, v) = send(&h.gm, post("/api/gm/forms-csv/import", b.clone())).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{b} → {v}");
    }
    assert_eq!(snapshot(&h.data), before, "refused requests wrote nothing");
}

/// Every Act 3 round kind the next show plays.
async fn act3_kinds(h: &Harness) -> BTreeSet<String> {
    let src = lobby::deck_source(&h.state).await;
    let ctx = ShowCtx { seats: &[], now_ms: 0, timers: TimerConfig::default() };
    let mut e = ShowEngine::default();
    e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, Some(&src), &ctx).unwrap();
    let mut kinds = BTreeSet::new();
    for _ in 0..40 {
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &ctx).unwrap();
        let snap = e.public_snapshot();
        if snap.view.phase() != ShowPhase::Act3HotSeat {
            break;
        }
        if let Some(p) = snap.view.quiz().and_then(|q| q.prompt.as_ref()) {
            kinds.insert(format!("{:?}", p.kind));
        }
    }
    kinds
}

fn survey_says_import() -> Value {
    json!({"surveySays": [{"prompt": "Name something you'd find in Grandpa's sock drawer", "respondents": 4, "answers": [{"label": "Candy", "count": 3}, {"label": "Socks", "count": 1}]}]})
}

#[tokio::test]
async fn fix1_preview_hides_an_email_address_column_without_a_space() {
    let h = harness();
    seed_demo(&h).await;
    let csv = "Timestamp,Name,EmailAddress,Name something you pack\n1,Zoe,same@example.test,Passport\n2,Sam,same@example.test,passport\n3,Nana,other@example.test,Snacks\n";
    let (s, p) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/preview", &json!({"csv": csv}))).await;
    assert_eq!(s, StatusCode::OK, "{p}");
    assert_eq!(p["columns"][2]["kind"], "contact");
    assert!(!p.to_string().contains("example.test") && !p.to_string().contains('@'), "{p}");
    assert_eq!(p["surveySays"].as_array().unwrap().len(), 1);
    assert_eq!(p["surveySays"][0]["prompt"], "Name something you pack");
}

#[tokio::test]
async fn fix2_any_request_body_over_2_mib_is_413_even_with_a_small_csv() {
    let h = harness();
    seed_demo(&h).await;
    let before = snapshot(&h.data);
    let pad = "x".repeat(2 * 1024 * 1024);
    let preview = json!({"csv": "Name,Name something you pack\nZoe,Passport\nSam,Passport\n", "pad": pad});
    let mut import = survey_says_import();
    import["pad"] = json!(pad);
    for (uri, body) in [("/api/gm/forms-csv/preview", &preview), ("/api/gm/forms-csv/import", &import)] {
        assert!(body.to_string().len() > 2 * 1024 * 1024);
        let (s, v) = send(&h.gm, json_req(Method::POST, uri, body)).await;
        assert_eq!((s, v["code"].as_str()), (StatusCode::PAYLOAD_TOO_LARGE, Some("too_large")), "{uri}");
    }
    assert_eq!(snapshot(&h.data), before, "nothing was written");
}

#[tokio::test]
async fn fix3_reimporting_most_likely_with_no_votes_clears_the_old_tally() {
    let h = harness();
    seed_demo(&h).await;
    let prompt = "Who is most likely to adopt twelve cats?";
    let vote = json!({"voterMemberId": "cousin-zoe", "targetMemberId": "uncle-leo"});
    let (s, v) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/import", &json!({"mostLikely": [{"prompt": prompt, "votes": [vote]}]}))).await;
    assert_eq!((s, v["mostLikelyVotes"].as_u64()), (StatusCode::OK, Some(1)), "{v}");
    let qid = h.state.store.lock().await.survey_questions.iter().find(|q| q.prompt == prompt).unwrap().id.clone();
    let votes = |src: &rewind_rumble_server::show::DeckSource| src.survey_answers.iter().filter(|a| a.question_id == qid).count();
    assert_eq!(votes(&lobby::deck_source(&h.state).await), 1);

    let (s, v) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/import", &json!({"mostLikely": [{"prompt": prompt, "votes": []}]}))).await;
    assert_eq!((s, v["mostLikelyVotes"].as_u64()), (StatusCode::OK, Some(0)), "{v}");
    assert_eq!(votes(&lobby::deck_source(&h.state).await), 0, "the next show's tally starts empty");
    let answers: Value = serde_json::from_slice(&std::fs::read(h.data.join("survey-answers.json")).unwrap()).unwrap();
    assert!(answers.as_array().unwrap().iter().all(|a| a["questionId"] != qid.as_str()), "and on disk");
}

#[tokio::test]
async fn fix4_import_is_all_or_nothing_when_a_target_is_a_directory() {
    let h = harness();
    seed_demo(&h).await;
    let questions = h.data.join("survey-questions.json");
    std::fs::remove_file(&questions).unwrap();
    std::fs::create_dir(&questions).unwrap();
    let before = snapshot(&h.data);
    let (s, v) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/import", &survey_says_import())).await;
    assert_ne!(s, StatusCode::OK, "{v}");
    assert!(!h.data.join("feud-rounds.json").exists(), "the Feud bank was never persisted");
    assert_eq!(snapshot(&h.data), before, "no file changed");
    assert!(h.state.store.lock().await.feud.survey_says.is_empty(), "nor the in-memory bank");
}

#[tokio::test]
async fn fix5_force_loading_the_demo_family_drops_imported_feud_rounds() {
    let h = harness();
    seed_demo(&h).await;
    let (s, v) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/import", &survey_says_import())).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(h.data.join("feud-rounds.json").exists());
    assert!(act3_kinds(&h).await.contains(&format!("{:?}", RoundKind::SurveySays)));

    let (s, v) = send(&h.gm, json_req(Method::POST, "/api/gm/seed-demo?force=true", &json!({}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(!h.data.join("feud-rounds.json").exists());
    assert_eq!(h.state.store.lock().await.feud, Default::default());
    let kinds = act3_kinds(&h).await;
    assert!(!kinds.is_empty());
    assert!(!kinds.contains(&format!("{:?}", RoundKind::SurveySays)), "{kinds:?}");
}

async fn preview(h: &Harness, csv: &str) -> Value {
    let (s, p) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/preview", &json!({"csv": csv}))).await;
    assert_eq!(s, StatusCode::OK, "{p}");
    p
}

#[tokio::test]
async fn fix6_voicemail_header_is_most_likely_and_keeps_its_votes() {
    let h = harness();
    seed_demo(&h).await;
    let prompt = "Who is most likely to forget their voicemail PIN?";
    let p = preview(&h, &format!("Timestamp,Name,{prompt}
1,Zoe,Sam
2,Claire,Sam
3,Sam,Uncle Leo
")).await;
    assert_eq!(p["columns"][2]["kind"], "most_likely", "{p}");
    let ml = &p["mostLikely"][0];
    assert_eq!(ml["prompt"], prompt);
    assert_eq!(ml["votes"].as_array().unwrap().len(), 3, "{ml}");
    assert_eq!((ml["tally"][0]["memberId"].as_str(), ml["tally"][0]["count"].as_u64()), (Some("cousin-sam"), Some(2)));
}

#[tokio::test]
async fn fix7_an_address_glued_to_punctuation_is_never_echoed() {
    let h = harness();
    seed_demo(&h).await;
    let a = "alias@example.test...thanks";
    let csv = format!(
        "Timestamp,Name,Who is most likely to oversleep?,Name something you pack,If your fridge could talk...
         1,Zoe,Sam,Passport,Please stop opening me at 2am
         2,Sam,{a},passport,{a}
         3,{a},Uncle Leo,{a},Snacks are my love language
         4,Claire,Zoe,\"Snacks, {a}\",Your leftovers have leftovers
         5,Pops,\"Zoe, {a}\",Sunscreen,
"
    );
    let p = preview(&h, &csv).await;
    let text = p.to_string();
    for leak in ["@", "example.test", "alias", "thanks"] {
        assert!(!text.contains(leak), "{leak:?} leaked: {p}");
    }
    let names: Vec<&str> = p["respondents"].as_array().unwrap().iter().filter_map(|r| r["rawName"].as_str()).collect();
    assert!(names.contains(&"[email hidden]"), "{names:?}");
    assert!(p["warnings"].as_array().unwrap().iter().any(|w| w.as_str().unwrap().contains("[email hidden]")), "{p}");
    assert!(!p["mostLikely"].as_array().unwrap().is_empty(), "{p}");
    assert_eq!(p["mostLikely"][0]["unmatched"], json!([]), "{p}");
    assert_eq!((p["surveySays"][0]["answers"][0]["label"].as_str(), p["surveySays"][0]["answers"][0]["count"].as_u64()), (Some("Passport"), Some(2)));
    assert!(!p["whoWroteThat"].as_array().unwrap().is_empty(), "{p}");
}

#[tokio::test]
async fn fix8_a_plus_address_is_dropped_before_name_splitting() {
    let h = harness();
    seed_demo(&h).await;
    let csv = "Timestamp,Name,Who is most likely to lose the receipts?
1,Zoe,Uncle Leo
2,Claire,Zoe
3,Pops,sam+receipts@example.test
";
    let p = preview(&h, csv).await;
    let text = p.to_string();
    assert!(!text.contains('@') && !text.contains("example.test") && !text.contains("sam+"), "{p}");
    let ml = &p["mostLikely"][0];
    assert!(ml["tally"].as_array().unwrap().iter().all(|t| t["memberId"] != "cousin-sam"), "{ml}");
    let votes = ml["votes"].as_array().unwrap();
    assert_eq!(votes.len(), 2, "{ml}");
    assert!(votes.iter().all(|v| v["targetMemberId"] != "cousin-sam"), "{ml}");
    assert_eq!(ml["unmatched"], json!([]), "{ml}");
}

#[tokio::test]
async fn fix9_an_rfc5322_local_part_address_is_never_echoed() {
    let h = harness();
    seed_demo(&h).await;
    let a = "alias!@example.test";
    let csv = format!(
        "Timestamp,Name,Who is most likely to lose the receipts?
1,Zoe,Uncle Leo
2,Claire,Zoe
3,{a},{a}
"
    );
    let p = preview(&h, &csv).await;
    let text = p.to_string();
    for leak in ["@", "example.test", "alias"] {
        assert!(!text.contains(leak), "{leak:?} leaked: {p}");
    }
    let names: Vec<&str> = p["respondents"].as_array().unwrap().iter().filter_map(|r| r["rawName"].as_str()).collect();
    assert!(names.contains(&"[email hidden]") && !names.iter().any(|n| n.contains("alias")), "{names:?}");
    assert_eq!(p["mostLikely"][0]["unmatched"], json!([]), "{p}");
    assert!(p["warnings"].as_array().unwrap().iter().all(|w| !w.as_str().unwrap().contains("alias")), "{p}");
}
