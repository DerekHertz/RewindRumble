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

const BOARDS: &str = "/api/gm/feud-boards";

async fn trip_board(h: &Harness, points: &[u32]) -> String {
    let answers: Vec<_> = points.iter().zip(["A", "B", "C", "D", "E"]).map(|(points, label)| json!({ "label": label, "points": points })).collect();
    let (status, list) = send(&h.gm, json_req(Method::POST, BOARDS, &json!({ "prompt": "Trip?", "answers": answers }))).await;
    assert_eq!(status, StatusCode::OK);
    list["boards"].as_array().unwrap().iter().find(|b| b["prompt"] == "Trip?").unwrap()["id"].as_str().unwrap().into()
}

fn append(id: &str, label: &str, points: u32) -> Request<Body> {
    json_req(Method::POST, &format!("{BOARDS}/{id}/answers"), &json!({ "label": label, "points": points }))
}

async fn saved_answers(h: &Harness, id: &str) -> Vec<Value> {
    let (_, list) = send(&h.gm, get(BOARDS)).await;
    let board = list["boards"].as_array().unwrap().iter().find(|b| b["id"] == id).unwrap();
    let rows = board["answers"].as_array().unwrap();
    let book: Value = serde_json::from_slice(&std::fs::read(h.data.join("feud-boards.json")).unwrap()).unwrap();
    let section = if board["source"] == "builtin" { "builtinOverrides" } else { "boards" };
    let persisted = book[section].as_array().unwrap().iter().find(|b| b["id"] == id).unwrap();
    assert_eq!(persisted["answers"], board["answers"]);
    assert_eq!(rows.iter().map(|a| a["points"].as_u64().unwrap()).sum::<u64>(), 100);
    assert!(rows.iter().all(|a| a["points"].as_u64().unwrap() > 0));
    rows.clone()
}

async fn competing_appends(h: &Harness, id: &str) -> ((StatusCode, Value), (StatusCode, Value)) {
    // Make both clients contend even when the in-memory router can otherwise
    // finish the first request in a single poll.
    let hold = h.state.store.lock().await;
    let (a, b, ()) = tokio::join!(
        send(&h.gm, append(id, "Camping", 1)),
        send(&h.gm, append(id, "Hiking", 1)),
        async {
            tokio::task::yield_now().await;
            drop(hold);
        },
    );
    (a, b)
}

#[tokio::test]
async fn concurrent_appends_keep_both_confirmed_answers() {
    let h = harness();
    let id = trip_board(&h, &[50, 30, 20]).await;
    let (a, b) = competing_appends(&h, &id).await;
    assert_eq!((a.0, b.0), (StatusCode::OK, StatusCode::OK));
    let rows = saved_answers(&h, &id).await;
    assert_eq!(rows.len(), 5);
    assert_eq!(rows[0]["points"], 48);
    let labels: BTreeSet<_> = rows.iter().map(|a| a["label"].as_str().unwrap()).collect();
    assert_eq!(labels, BTreeSet::from(["A", "B", "C", "Camping", "Hiking"]));
}

#[tokio::test]
async fn concurrent_appends_compete_for_one_remaining_slot() {
    let h = harness();
    let id = trip_board(&h, &[35, 25, 20, 12, 8]).await;
    let (a, b) = competing_appends(&h, &id).await;
    let (winner, loser) = if a.0 == StatusCode::OK { ("Camping", b) } else {
        assert_eq!(b.0, StatusCode::OK);
        ("Hiking", a)
    };
    assert_eq!(loser.0, StatusCode::BAD_REQUEST);
    assert_eq!(loser.1["code"], "board_full");
    let rows = saved_answers(&h, &id).await;
    assert_eq!(rows.iter().map(|a| a["label"].as_str().unwrap()).collect::<Vec<_>>(), ["A", "B", "C", "D", "E", winner]);
}

#[tokio::test]
async fn append_refusals_preserve_the_board_and_guest_is_unmounted() {
    let h = harness();
    let id = trip_board(&h, &[50, 30, 20]).await;
    let before = snapshot(&h.data);
    assert_eq!(send(&h.submit, append(&id, "Camping", 1)).await.0, StatusCode::NOT_FOUND);
    assert_eq!(send(&h.gm, append("missing", "Camping", 1)).await.0, StatusCode::NOT_FOUND);
    for label in [" a ", "  ", &"x".repeat(61)] {
        assert_eq!(send(&h.gm, append(&id, label, 1)).await.0, StatusCode::BAD_REQUEST);
    }
    for points in [0, 98, u32::MAX] {
        let (status, body) = send(&h.gm, append(&id, "Camping", points)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "insufficient_points");
    }
    let extra = json!({"label": "Camping", "points": 1, "approved": false});
    assert_eq!(send(&h.gm, json_req(Method::POST, &format!("{BOARDS}/{id}/answers"), &extra)).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(snapshot(&h.data), before);
    assert_eq!(saved_answers(&h, &id).await.len(), 3);
}

#[tokio::test]
async fn append_preserves_builtin_override_and_matches_regular_board_edit() {
    let h = harness();
    let id = "builtin-cozy-1";
    // All stock boards have six answers. The GM must make room first.
    let path = format!("{BOARDS}/{id}");
    let patch = json!({"approved": false, "answers": [{"label":"A","points":50},{"label":"B","points":30},{"label":"C","points":20}]});
    assert_eq!(send(&h.gm, json_req(Method::PUT, &path, &patch)).await.0, StatusCode::OK);
    let (status, list) = send(&h.gm, append(id, "  Summer\n camp ", 97)).await;
    assert_eq!(status, StatusCode::OK);
    let b = list["boards"].as_array().unwrap().iter().find(|b| b["id"] == id).unwrap();
    assert_eq!(b["edited"], true);
    assert_eq!(b["approved"], false);
    let expected = json!([{"label":"Summer camp","points":97},{"label":"A","points":1},{"label":"B","points":1},{"label":"C","points":1}]);
    assert_eq!(b["answers"], expected);
    let saved = saved_answers(&h, id).await;
    assert_eq!(send(&h.gm, json_req(Method::PUT, &path, &json!({"answers": expected}))).await.0, StatusCode::OK);
    assert_eq!(saved_answers(&h, id).await, saved);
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
    let (s, v) = send(&h.gm, get("/api/gm/spice")).await;
    assert_eq!((s, &v["spice"]), (StatusCode::OK, &json!("unhinged")), "local default");

    let (s, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/spice", &json!({"spice": "cozy"}))).await;
    assert_eq!((s, &v["spice"]), (StatusCode::OK, &json!("cozy")));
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
    assert_eq!(send(&h.gm, get("/api/gm/spice")).await.1["spice"], json!("cozy"));
}

async fn token_for(h: &Harness, member_id: &str) -> String {
    let (s, v) = send(&h.gm, json_req(Method::POST, &format!("/api/gm/members/{member_id}/rotate-token"), &json!({}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["token"].as_str().unwrap().to_string()
}

fn deck_ids(h: &Harness) -> Vec<String> {
    let q: Value = serde_json::from_slice(&std::fs::read(h.data.join("survey-questions.json")).unwrap()).unwrap();
    q.as_array().unwrap().iter().map(|q| q["id"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn pr43_spice_drives_submit_and_swaps_only_an_untouched_starter_deck() {
    let h = harness();
    seed_demo(&h).await;
    let (_, v) = send(&h.gm, json_req(Method::POST, "/api/gm/survey/preset", &json!({"preset": "unhinged"}))).await;
    assert!(v["surveyQuestions"].is_array(), "{v}");
    let (s, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/spice", &json!({"spice": "unhinged"}))).await;
    assert_eq!((s, &v["deckMatchesSpice"], v.get("deckSwapped")), (StatusCode::OK, &json!(true), None), "{v}");
    let token = token_for(&h, "cousin-zoe").await;
    let session = |t: String| get(&format!("/api/submit/{t}/session"));
    assert_eq!(send(&h.submit, session(token.clone())).await.1["spice"], "unhinged");

    // Untouched + unanswered: the deck follows the spice, on disk and on /submit's next load.
    let (_, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/spice", &json!({"spice": "cozy"}))).await;
    assert_eq!((&v["deckSwapped"], &v["deckMatchesSpice"]), (&json!(true), &json!(true)), "{v}");
    assert!(deck_ids(&h).iter().all(|id| id.starts_with("feud-cozy-") || id == "clean-06"), "{:?}", deck_ids(&h));
    let (_, sess) = send(&h.submit, session(token.clone())).await;
    assert_eq!(sess["spice"], "cozy");
    assert_eq!(sess["surveyQuestions"][0]["id"], "feud-cozy-01");

    // One saved answer: switching back keeps the deck (and the answer) and says so.
    let (s, v) = send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{token}/survey/feud-cozy-01"), &json!({"selectedChoice": 0}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/spice", &json!({"spice": "unhinged"}))).await;
    assert_eq!((&v["spice"], v.get("deckSwapped"), &v["deckMatchesSpice"], &v["deckAnswers"]), (&json!("unhinged"), None, &json!(false), &json!(1)), "{v}");
    assert_eq!(deck_ids(&h)[0], "feud-cozy-01", "an answered deck is never swapped");
    assert_eq!(send(&h.submit, session(token.clone())).await.1["spice"], "unhinged", "the label follows the GM, not the question ids");

    // A custom deck (no answers) is never swapped either.
    let custom = json!({"questions": [{"kind": "wyr", "prompt": "Cake or pie?", "choices": ["Cake", "Pie"]}]});
    let (s, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/survey/questions", &custom)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let before = deck_ids(&h);
    let (_, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/spice", &json!({"spice": "cozy"}))).await;
    assert_eq!((v.get("deckSwapped"), &v["deckMatchesSpice"]), (None, &json!(false)), "{v}");
    assert_eq!(deck_ids(&h), before);
}

#[tokio::test]
async fn pr43_edge_legacy_untouched_starter_deck_follows_the_spice() {
    use rewind_rumble_server::model::{SurveyAnswer, SurveyPresetId};
    use rewind_rumble_server::survey::{legacy_preset, preset};
    let h = harness();
    seed_demo(&h).await;
    // A workspace seeded before the `feud-*` rename: the old Unhinged deck, nobody has answered.
    {
        let mut store = h.state.store.lock().await;
        store.survey_questions = legacy_preset(SurveyPresetId::Unhinged);
        store.survey_answers.clear();
        store.save_survey_questions().unwrap();
        store.save_survey_answers().unwrap();
    }
    assert_eq!(deck_ids(&h)[0], "unhinged-01");
    let (s, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/spice", &json!({"spice": "cozy"}))).await;
    assert_eq!((s, &v["deckSwapped"], &v["deckMatchesSpice"]), (StatusCode::OK, &json!(true), &json!(true)), "{v}");
    assert_eq!(h.state.store.lock().await.survey_questions, preset(SurveyPresetId::Clean), "the Cozy deck is loaded");
    let token = token_for(&h, "cousin-zoe").await;
    let (_, sess) = send(&h.submit, get(&format!("/api/submit/{token}/session"))).await;
    assert_eq!(sess["surveyQuestions"][0]["id"], "feud-cozy-01");

    // The legacy Cozy deck swaps to today's Unhinged one the same way.
    {
        let mut store = h.state.store.lock().await;
        store.survey_questions = legacy_preset(SurveyPresetId::Clean);
        store.save_survey_questions().unwrap();
    }
    let (_, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/spice", &json!({"spice": "unhinged"}))).await;
    assert_eq!(v["deckSwapped"], json!(true), "{v}");
    assert_eq!(h.state.store.lock().await.survey_questions, preset(SurveyPresetId::Unhinged));

    // An ANSWERED legacy deck is never swapped.
    {
        let mut store = h.state.store.lock().await;
        store.survey_questions = legacy_preset(SurveyPresetId::Unhinged);
        store.survey_answers = vec![SurveyAnswer {
            question_id: "unhinged-01".into(),
            member_id: "cousin-zoe".into(),
            member_name: "Zoe".into(),
            selected_choice: Some(0),
            custom_answer: None,
            target_member_id: None,
            note: None,
            updated_at: "2026-12-01T00:00:00Z".into(),
        }];
        store.save_survey_questions().unwrap();
        store.save_survey_answers().unwrap();
    }
    let (_, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/spice", &json!({"spice": "cozy"}))).await;
    assert_eq!((v.get("deckSwapped"), &v["deckAnswers"]), (None, &json!(1)), "{v}");
    assert_eq!(deck_ids(&h)[0], "unhinged-01");
}

#[tokio::test]
async fn pr43_rewritten_presets_never_reuse_a_legacy_id() {
    // Legacy ids whose question text changed in D-27 must not come back with new text.
    let retired = [
        "unhinged-02", "unhinged-04", "unhinged-05", "unhinged-06", "unhinged-08", "unhinged-09", "unhinged-10", "unhinged-11",
        "clean-01", "clean-02", "clean-03", "clean-04", "clean-05",
    ];
    let presets: Value = serde_json::from_str(include_str!("../../../content/survey-presets.json")).unwrap();
    let ids: Vec<&str> = ["unhinged", "clean"].iter().flat_map(|k| presets[k].as_array().unwrap()).map(|q| q["id"].as_str().unwrap()).collect();
    for id in retired {
        assert!(!ids.contains(&id), "{id} was rewritten and needs a fresh id");
    }
    let unique: BTreeSet<&str> = ids.iter().copied().collect();
    assert_eq!(unique.len(), ids.len(), "ids are unique across both decks");
    // The questions that kept their ids kept their exact wording.
    let prompt = |id: &str| ["unhinged", "clean"].iter().flat_map(|k| presets[k].as_array().unwrap()).find(|q| q["id"] == id).unwrap()["prompt"].clone();
    assert!(prompt("unhinged-01").as_str().unwrap().starts_with("Eat a full bowl of mysterious unlabeled Tupperware"));
}

#[tokio::test]
async fn pr43_multi_target_most_likely_import_matches_the_preview_tally() {
    let h = harness();
    seed_demo(&h).await;
    let prompt = "Who is most likely to nap through the fireworks?";
    let p = preview(&h, &format!("Timestamp,Name,{prompt}\n1,Zoe,Uncle Leo or Sam\n2,Claire,Sam\n")).await;
    let ml = &p["mostLikely"][0];
    let tally: Vec<(String, u64)> = ml["tally"].as_array().unwrap().iter().map(|t| (t["memberId"].as_str().unwrap().into(), t["count"].as_u64().unwrap())).collect();
    assert_eq!(tally, [("cousin-sam".to_string(), 2), ("uncle-leo".to_string(), 1)]);
    let (s, v) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/import", &json!({"mostLikely": [ml]}))).await;
    assert_eq!((s, v["mostLikelyVotes"].as_u64()), (StatusCode::OK, Some(3)), "{v}");
    let qid = h.state.store.lock().await.survey_questions.iter().find(|q| q.prompt == prompt).unwrap().id.clone();
    let src = lobby::deck_source(&h.state).await;
    for (member, n) in &tally {
        let got = src.survey_answers.iter().filter(|a| a.question_id == qid && a.target_member_id.as_deref() == Some(member.as_str())).count();
        assert_eq!(got as u64, *n, "{member}: imported votes == preview tally");
    }
    // Save note on /submit re-sends the shown (first) pick: BOTH imported votes stay, both get the note.
    let token = token_for(&h, "cousin-zoe").await;
    let (_, sess) = send(&h.submit, get(&format!("/api/submit/{token}/session"))).await;
    let shown = sess["mySurveyAnswers"].as_array().unwrap().iter().find(|a| a["questionId"] == json!(qid)).unwrap().clone();
    let note = json!({"targetMemberId": shown["targetMemberId"], "selectedChoice": null, "customAnswer": null, "note": "naps are a lifestyle"});
    let (s, v) = send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{token}/survey/{qid}"), &note)).await;
    assert_eq!((s, &v["note"]), (StatusCode::OK, &json!("naps are a lifestyle")), "{v}");
    let mine: Vec<_> = h.state.store.lock().await.survey_answers.iter().filter(|a| a.question_id == qid && a.member_id == "cousin-zoe").cloned().collect();
    let targets: BTreeSet<_> = mine.iter().filter_map(|a| a.target_member_id.clone()).collect();
    assert_eq!(targets, BTreeSet::from(["uncle-leo".to_string(), "cousin-sam".to_string()]), "Save note never drops a target");
    assert!(mine.iter().all(|a| a.note.as_deref() == Some("naps are a lifestyle")), "{mine:?}");
    let src = lobby::deck_source(&h.state).await;
    for (member, n) in &tally {
        let got = src.survey_answers.iter().filter(|a| a.question_id == qid && a.target_member_id.as_deref() == Some(member.as_str())).count();
        assert_eq!(got as u64, *n, "{member}: tally unchanged by a note");
    }

    // Zoe answering it herself on /submit replaces BOTH imported picks with her one answer.
    let (s, v) = send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{token}/survey/{qid}"), &json!({"targetMemberId": "grandma-rose"}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let mine: Vec<_> = h.state.store.lock().await.survey_answers.iter().filter(|a| a.question_id == qid && a.member_id == "cousin-zoe").cloned().collect();
    assert_eq!((mine.len(), mine[0].target_member_id.as_deref()), (1, Some("grandma-rose")));
    let (s, _) = send(&h.submit, Request::builder().method(Method::DELETE).uri(format!("/api/submit/{token}/survey/{qid}")).body(Body::empty()).unwrap()).await;
    assert_eq!(s, StatusCode::OK);
    assert!(h.state.store.lock().await.survey_answers.iter().all(|a| !(a.question_id == qid && a.member_id == "cousin-zoe")));
}

#[tokio::test]
async fn pr43_preview_aliases_cover_merged_names_and_refuse_strangers() {
    let h = harness();
    seed_demo(&h).await;
    let csv = "Timestamp,Name,Name something you pack,If your fridge could talk...\n1,Grandma Rose,Passport,Please stop opening me at 2am\n2,Nana,,Close the door you absolute menace\n3,Zoe,passport,\n";
    let p = preview(&h, csv).await;
    let rose = p["respondents"].as_array().unwrap().iter().find(|r| r["matchedMemberId"] == "grandma-rose").unwrap().clone();
    assert_eq!(rose["rawNames"], json!(["Grandma Rose", "Nana"]));
    let aliases: Vec<Value> = rose["rawNames"].as_array().unwrap().iter().map(|n| json!({"rawName": n, "memberId": null, "group": "Grandma Rose"})).collect();
    let (s, q) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/preview", &json!({"csv": csv, "aliases": aliases}))).await;
    assert_eq!(s, StatusCode::OK, "{q}");
    assert!(q["whoWroteThat"].as_array().unwrap().iter().all(|w| w["authorMemberId"] != "grandma-rose"), "{q}");
    assert_eq!(q["respondents"].as_array().unwrap().len(), p["respondents"].as_array().unwrap().len());
    assert_eq!(q["surveySays"][0]["answers"][0]["count"], p["surveySays"][0]["answers"][0]["count"]);
    let bad = json!({"csv": csv, "aliases": [{"rawName": "Nana", "memberId": "not-a-member"}]});
    let (s, v) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/preview", &bad)).await;
    assert_eq!((s, v["code"].as_str()), (StatusCode::BAD_REQUEST, Some("unknown_member")));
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
    assert_eq!(v["capped"], json!([]), "everything imported plays: {v}");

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
    // DER-79: every imported round plays, alongside the survey, starters and boards.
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

#[tokio::test]
async fn pr43_ignoring_alex_covers_an_alias_whose_first_80_chars_are_hyphens() {
    let h = harness();
    seed_demo(&h).await;
    let (s, v) = send(&h.gm, json_req(Method::POST, "/api/gm/members", &json!({"name": "Alex"}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let alex = v["member"]["id"].as_str().unwrap().to_string();
    // Cut at 80 chars for display, the second alias is only hyphens: its key would be empty.
    let long = format!("{} Alex", "-".repeat(81));
    let csv = format!(
        "Timestamp,Name,If your fridge could talk...\n1,Alex,Stop eating the cheese\n2,{long},Close the door please\n3,Zoe,Why is there a sock in here\n4,Sam,Help me\n"
    );
    let p = preview(&h, &csv).await;
    let merged = p["respondents"].as_array().unwrap().iter().find(|r| r["matchedMemberId"] == json!(alex)).unwrap().clone();
    assert_eq!(merged["submissions"], 2, "{p}");
    assert!(p["whoWroteThat"].as_array().unwrap().iter().any(|w| w["authorMemberId"] == json!(alex)), "{p}");

    // Ignore the merged respondent exactly as the workbench does: one override per rawNames entry.
    let group = merged["rawName"].clone();
    let aliases: Vec<Value> = merged["rawNames"].as_array().unwrap().iter().map(|n| json!({"rawName": n, "memberId": null, "group": group})).collect();
    let (s, q) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/preview", &json!({"csv": csv, "aliases": aliases}))).await;
    assert_eq!(s, StatusCode::OK, "{q}");
    let quoted: Vec<&Value> = q["whoWroteThat"].as_array().unwrap().iter().filter(|w| w["authorMemberId"] == json!(alex)).collect();
    assert!(quoted.is_empty(), "zero quotes attributed to Alex: {quoted:?}");
    let respondents = q["respondents"].as_array().unwrap();
    assert!(respondents.iter().all(|r| r["matchedMemberId"] != json!(alex)), "{q}");
    let anon: Vec<&Value> = respondents.iter().filter(|r| r["ignored"] == true).collect();
    assert_eq!((anon.len(), anon[0]["submissions"].as_u64()), (1, Some(2)), "both rows, ONE anonymous respondent: {q}");
}

// --- DER-76: Family Feud boards (GM Studio review + /submit pitches) ---------

fn board<'a>(list: &'a Value, id: &str) -> Option<&'a Value> {
    list["boards"].as_array().unwrap().iter().find(|b| b["id"] == id)
}

#[tokio::test]
async fn der76_pitches_stay_with_their_author_and_the_gm_reviews_them() {
    let h = harness();
    seed_demo(&h).await;
    let (s, list) = send(&h.gm, get("/api/gm/feud-boards")).await;
    assert_eq!(s, StatusCode::OK);
    let builtins = list["boards"].as_array().unwrap().iter().filter(|b| b["source"] == "builtin").count();
    assert!(builtins >= 12, "{list}");
    let zoe_pitch = board(&list, "demo-pitch-zoe").expect("the demo pack's pitch");
    assert_eq!((&zoe_pitch["authorName"], &zoe_pitch["approved"]), (&json!("Zoe"), &json!(true)), "{zoe_pitch}");

    // Sam pitches a board: 3 ranked answers get points, and it waits for the GM.
    let sam = token_for(&h, "cousin-sam").await;
    let zoe = token_for(&h, "cousin-zoe").await;
    let pitch = json!({"prompt": "Name something Uncle Leo says every Thanksgiving", "answers": ["Pass the gravy", "Back in my day", "Who's winning?"]});
    let (s, v) = send(&h.submit, json_req(Method::POST, &format!("/api/submit/{sam}/feud-boards"), &pitch)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let id = v["id"].as_str().unwrap().to_string();
    assert_eq!((&v["authorMemberId"], &v["approved"], &v["source"]), (&json!("cousin-sam"), &json!(false), &json!("player")));
    assert_eq!(v["answers"].as_array().unwrap().iter().map(|a| a["points"].as_u64().unwrap()).sum::<u64>(), 100);
    let short = json!({"prompt": "Too short", "answers": ["One", "Two"]});
    let (s, v) = send(&h.submit, json_req(Method::POST, &format!("/api/submit/{sam}/feud-boards"), &short)).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");

    // Each player sees only their own pitches; another player's board is a 404.
    let mine = |t: &str| get(&format!("/api/submit/{t}/session"));
    let (_, sess) = send(&h.submit, mine(&sam)).await;
    assert_eq!(sess["myFeudBoards"].as_array().unwrap().len(), 1, "{sess}");
    let (_, sess) = send(&h.submit, mine(&zoe)).await;
    let ids: Vec<&str> = sess["myFeudBoards"].as_array().unwrap().iter().map(|b| b["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["demo-pitch-zoe"]);
    let before = snapshot(&h.data);
    let edit = json!({"prompt": "PWNED", "answers": ["a", "b", "c"]});
    assert_eq!(send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{zoe}/feud-boards/{id}"), &edit)).await.0, StatusCode::NOT_FOUND);
    let del = Request::builder().method(Method::DELETE).uri(format!("/api/submit/{zoe}/feud-boards/{id}")).body(Body::empty()).unwrap();
    assert_eq!(send(&h.submit, del).await.0, StatusCode::NOT_FOUND);
    assert_eq!(snapshot(&h.data), before, "refused edits wrote nothing");
    // The author edits it (back to pending), the GM approves it.
    let (s, v) = send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{sam}/feud-boards/{id}"), &json!({"prompt": "Name something Uncle Leo says at dinner", "answers": ["Pass the gravy", "Back in my day", "Who's winning?", "Is there pie?"]}))).await;
    assert_eq!((s, v["answers"].as_array().map(Vec::len)), (StatusCode::OK, Some(4)), "{v}");
    let (s, v) = send(&h.gm, json_req(Method::PUT, &format!("/api/gm/feud-boards/{id}"), &json!({"approved": true}))).await;
    assert_eq!((s, &board(&v, &id).unwrap()["approved"]), (StatusCode::OK, &json!(true)), "{v}");

    // GM edits a built-in (an override, flagged as edited) and can restore it.
    let fix = json!({"prompt": "Name a cozy holiday smell", "answers": [{"label": "Cinnamon", "points": 60}, {"label": "Pine", "points": 40}, {"label": "Cocoa", "points": 0}]});
    let (s, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/feud-boards/builtin-cozy-1", &fix)).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "0 points is not a ranked answer: {v}");
    let fix = json!({"prompt": "Name a cozy holiday smell", "answers": [{"label": "Cinnamon", "points": 50}, {"label": "Pine", "points": 30}, {"label": "Cocoa", "points": 20}]});
    let (s, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/feud-boards/builtin-cozy-1", &fix)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((&board(&v, "builtin-cozy-1").unwrap()["prompt"], &board(&v, "builtin-cozy-1").unwrap()["edited"]), (&json!("Name a cozy holiday smell"), &json!(true)));
    let saved: Value = serde_json::from_slice(&std::fs::read(h.data.join("feud-boards.json")).unwrap()).unwrap();
    assert!(saved["builtinOverrides"].as_array().is_some_and(|o| o.len() == 1), "{saved}");
    let del = Request::builder().method(Method::DELETE).uri("/api/gm/feud-boards/builtin-cozy-1").body(Body::empty()).unwrap();
    let (s, v) = send(&h.gm, del).await;
    assert_eq!((s, &board(&v, "builtin-cozy-1").unwrap()["edited"]), (StatusCode::OK, &json!(false)));
    // A GM board must sum to 100.
    let bad = json!({"prompt": "Name a pie", "answers": [{"label": "Apple", "points": 50}, {"label": "Pecan", "points": 30}, {"label": "Pumpkin", "points": 19}]});
    assert_eq!(send(&h.gm, json_req(Method::POST, "/api/gm/feud-boards", &bad)).await.0, StatusCode::BAD_REQUEST);
    let good = json!({"prompt": "Name a pie", "answers": [{"label": "Apple", "points": 50}, {"label": "Pecan", "points": 30}, {"label": "Pumpkin", "points": 20}]});
    let (s, v) = send(&h.gm, json_req(Method::POST, "/api/gm/feud-boards", &good)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(v["boards"].as_array().unwrap().iter().any(|b| b["source"] == "gm" && b["approved"] == true));

    // The GM routes are GM-only: absent on the guest listener, refused through a tunnel.
    assert_eq!(send(&h.submit, get("/api/gm/feud-boards")).await.0, StatusCode::NOT_FOUND);
    assert_eq!(send(&h.gm, with_header(get("/api/gm/feud-boards"), "cf-connecting-ip", "198.51.100.4")).await.0, StatusCode::FORBIDDEN);
    // Pitch cap per player.
    for n in 0..4 {
        let p = json!({"prompt": format!("Pitch {n}"), "answers": ["a", "b", "c"]});
        assert_eq!(send(&h.submit, json_req(Method::POST, &format!("/api/submit/{sam}/feud-boards"), &p)).await.0, StatusCode::OK);
    }
    let (s, v) = send(&h.submit, json_req(Method::POST, &format!("/api/submit/{sam}/feud-boards"), &pitch)).await;
    assert_eq!((s, v["code"].as_str()), (StatusCode::CONFLICT, Some("feud_pitch_limit")));
    // Removing a member removes their pitches.
    let del = Request::builder().method(Method::DELETE).uri("/api/gm/members/cousin-sam").body(Body::empty()).unwrap();
    assert_eq!(send(&h.gm, del).await.0, StatusCode::OK);
    let (_, list) = send(&h.gm, get("/api/gm/feud-boards")).await;
    assert!(list["boards"].as_array().unwrap().iter().all(|b| b["authorMemberId"] != "cousin-sam"));
}

/// DER-181: one switch per book takes every built-in out of the show, survives
/// a restart, keeps single edits, and the demo family always gets them back.
#[tokio::test]
async fn der181_builtins_switch_off_persist_and_come_back_with_the_demo_family() {
    let h = harness();
    seed_demo(&h).await;
    let off = json!({"includeBuiltins": false});
    for (book, list) in [("feud-boards", "boards"), ("sentence-starters", "starters")] {
        let base = format!("/api/gm/{book}");
        let uri = format!("{base}/builtins");
        let (_, before) = send(&h.gm, get(&base)).await;
        assert_eq!(before["includeBuiltins"], true, "{book}");
        assert_eq!(send(&h.gm, json_req(Method::PUT, &format!("{base}/builtin-cozy-1"), &json!({"approved": false}))).await.0, StatusCode::OK);
        let (s, v) = send(&h.gm, json_req(Method::PUT, &uri, &off)).await;
        assert_eq!((s, &v["includeBuiltins"]), (StatusCode::OK, &json!(false)), "{v}");
        assert_eq!(v[list].as_array().unwrap().len(), before[list].as_array().unwrap().len(), "hidden ones stay listed");
        let saved: Value = serde_json::from_slice(&std::fs::read(h.data.join(format!("{book}.json"))).unwrap()).unwrap();
        assert_eq!((&saved["includeBuiltins"], saved["builtinOverrides"].as_array().unwrap().len()), (&json!(false), 1), "{saved}");
        for bad in [json!({}), json!({"includeBuiltins": "no"}), json!({"includeBuiltins": true, "extra": 1})] {
            let (s, v) = send(&h.gm, json_req(Method::PUT, &uri, &bad)).await;
            assert!(s.is_client_error(), "{bad}: {s} {v}");
        }
        // GM-only, like the rest of the book.
        assert_eq!(send(&h.submit, json_req(Method::PUT, &uri, &off)).await.0, StatusCode::NOT_FOUND);
        assert_eq!(send(&h.gm, with_header(json_req(Method::PUT, &uri, &off), "cf-connecting-ip", "198.51.100.4")).await.0, StatusCode::FORBIDDEN);
    }
    let reopened = rewind_rumble_server::store::Store::open(&h.data).unwrap();
    assert!(!reopened.feud_boards.include_builtins && !reopened.sentence_starters.include_builtins, "still off after a restart");

    let (s, _) = send(&h.gm, json_req(Method::POST, "/api/gm/seed-demo?force=true", &json!({}))).await;
    assert_eq!(s, StatusCode::OK);
    let store = h.state.store.lock().await;
    assert!(store.feud_boards.include_builtins && store.sentence_starters.include_builtins, "Load Demo Family switches them back on");
    assert!(store.feud_boards.show_boards(store.settings.spice).iter().any(|b| b.id.starts_with("builtin-")));
}

/// DER-181: with the built-ins off and the survey cleared, a GM's own board
/// and starter are all of Act 3 (plus its Personal Jeopardy closer).
#[tokio::test]
async fn der181_a_gm_can_run_act_3_on_only_their_own_content() {
    let h = harness();
    for uri in ["/api/gm/feud-boards/builtins", "/api/gm/sentence-starters/builtins"] {
        assert_eq!(send(&h.gm, json_req(Method::PUT, uri, &json!({"includeBuiltins": false}))).await.0, StatusCode::OK);
    }
    let (s, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/survey/questions", &json!({"questions": []}))).await;
    assert_eq!((s, v["surveyQuestions"].as_array().map(Vec::len)), (StatusCode::OK, Some(0)), "{v}");
    let pie = json!({"prompt": "Name a pie", "answers": [{"label": "Apple", "points": 50}, {"label": "Pecan", "points": 30}, {"label": "Pumpkin", "points": 20}]});
    assert_eq!(send(&h.gm, json_req(Method::POST, "/api/gm/feud-boards", &pie)).await.0, StatusCode::OK);
    assert_eq!(send(&h.gm, json_req(Method::POST, "/api/gm/sentence-starters", &json!({"text": "The dog ran off with ____"}))).await.0, StatusCode::OK);
    let src = lobby::deck_source(&h.state).await;
    let boards: Vec<&str> = src.feud_boards.iter().map(|b| b.prompt.as_str()).collect();
    let starters: Vec<&str> = src.sentence_starters.iter().map(|s| s.text.as_str()).collect();
    assert_eq!((boards, starters, src.survey_questions.len()), (vec!["Name a pie"], vec!["The dog ran off with ____"], 0));
    let mut e = ShowEngine::default();
    let ctx = ShowCtx { seats: &[], now_ms: 0, timers: TimerConfig::default() };
    e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, Some(&src), &ctx).unwrap();
    let act3 = serde_json::to_value(e.public_snapshot()).unwrap();
    assert_eq!(act3["totalRounds"], 3, "their starter, their board, Personal Jeopardy: {act3}");
}

fn starter<'a>(list: &'a Value, id: &str) -> Option<&'a Value> {
    list["starters"].as_array().unwrap().iter().find(|s| s["id"] == id)
}

#[tokio::test]
async fn der79_sentence_starter_pitches_stay_with_their_author_and_the_gm_reviews_them() {
    let h = harness();
    seed_demo(&h).await;
    let (s, list) = send(&h.gm, get("/api/gm/sentence-starters")).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(list["starters"].as_array().unwrap().iter().filter(|s| s["source"] == "builtin").count(), 12, "{list}");

    // Sam pitches a starter; it waits for the GM.
    let sam = token_for(&h, "cousin-sam").await;
    let zoe = token_for(&h, "cousin-zoe").await;
    let uri = format!("/api/submit/{sam}/sentence-starters");
    let (s, v) = send(&h.submit, json_req(Method::POST, &uri, &json!({"text": "Uncle Leo's 2026 was ruined by ____"}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let id = v["id"].as_str().unwrap().to_string();
    assert_eq!((&v["authorMemberId"], &v["approved"], &v["source"]), (&json!("cousin-sam"), &json!(false), &json!("player")));
    let (s, v) = send(&h.submit, json_req(Method::POST, &uri, &json!({"text": "too short"}))).await;
    assert_eq!((s, v["code"].as_str()), (StatusCode::BAD_REQUEST, Some("invalid_sentence_starter")));

    // Guests see only their own; another player's starter is a 404 and nothing is written.
    let (_, sess) = send(&h.submit, get(&format!("/api/submit/{sam}/session"))).await;
    assert_eq!(sess["mySentenceStarters"].as_array().map(Vec::len), Some(1), "{sess}");
    let (_, sess) = send(&h.submit, get(&format!("/api/submit/{zoe}/session"))).await;
    assert_eq!(sess["mySentenceStarters"], json!([]));
    let before = snapshot(&h.data);
    let edit = json!({"text": "PWNED PWNED PWNED ____"});
    assert_eq!(send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{zoe}/sentence-starters/{id}"), &edit)).await.0, StatusCode::NOT_FOUND);
    let del = Request::builder().method(Method::DELETE).uri(format!("/api/submit/{zoe}/sentence-starters/{id}")).body(Body::empty()).unwrap();
    assert_eq!(send(&h.submit, del).await.0, StatusCode::NOT_FOUND);
    assert_eq!(snapshot(&h.data), before, "refused edits wrote nothing");

    // Not in the show until the GM approves it; then it plays first, signed.
    let titles = |src: &rewind_rumble_server::show::DeckSource| src.sentence_starters.iter().map(|s| s.text.clone()).collect::<Vec<_>>();
    assert!(!titles(&lobby::deck_source(&h.state).await).contains(&"Uncle Leo's 2026 was ruined by ____".to_string()));
    let (s, v) = send(&h.gm, json_req(Method::PUT, &format!("/api/gm/sentence-starters/{id}"), &json!({"approved": true}))).await;
    assert_eq!((s, &starter(&v, &id).unwrap()["authorName"]), (StatusCode::OK, &json!("Sam")), "{v}");
    assert_eq!(titles(&lobby::deck_source(&h.state).await)[0], "Uncle Leo's 2026 was ruined by ____");
    // The author edits it: back to pending.
    let (s, v) = send(&h.submit, json_req(Method::PUT, &format!("/api/submit/{sam}/sentence-starters/{id}"), &json!({"text": "Uncle Leo's 2026 was saved by ____"}))).await;
    assert_eq!((s, &v["approved"]), (StatusCode::OK, &json!(false)), "{v}");

    // GM toggles a built-in off (an edited override) and restores it.
    let (s, v) = send(&h.gm, json_req(Method::PUT, "/api/gm/sentence-starters/builtin-cozy-1", &json!({"approved": false}))).await;
    assert_eq!((s, &starter(&v, "builtin-cozy-1").unwrap()["edited"]), (StatusCode::OK, &json!(true)));
    let saved: Value = serde_json::from_slice(&std::fs::read(h.data.join("sentence-starters.json")).unwrap()).unwrap();
    assert_eq!(saved["builtinOverrides"].as_array().map(Vec::len), Some(1), "{saved}");
    let del = Request::builder().method(Method::DELETE).uri("/api/gm/sentence-starters/builtin-cozy-1").body(Body::empty()).unwrap();
    let (s, v) = send(&h.gm, del).await;
    assert_eq!((s, &starter(&v, "builtin-cozy-1").unwrap()["approved"]), (StatusCode::OK, &json!(true)));
    let (s, v) = send(&h.gm, json_req(Method::POST, "/api/gm/sentence-starters", &json!({"text": "The group chat went silent when ____"}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(v["starters"].as_array().unwrap().iter().any(|s| s["source"] == "gm" && s["approved"] == true));

    // GM-only: absent on the guest listener, refused through a tunnel.
    assert_eq!(send(&h.submit, get("/api/gm/sentence-starters")).await.0, StatusCode::NOT_FOUND);
    assert_eq!(send(&h.gm, with_header(get("/api/gm/sentence-starters"), "cf-connecting-ip", "198.51.100.4")).await.0, StatusCode::FORBIDDEN);
    // Pitch cap per player.
    for n in 0..4 {
        let p = json!({"text": format!("Pitch number {n} goes ____")});
        assert_eq!(send(&h.submit, json_req(Method::POST, &uri, &p)).await.0, StatusCode::OK);
    }
    let (s, v) = send(&h.submit, json_req(Method::POST, &uri, &json!({"text": "One too many ____ pitches"}))).await;
    assert_eq!((s, v["code"].as_str()), (StatusCode::CONFLICT, Some("sentence_starter_pitch_limit")));
    // Removing a member removes their starters.
    let del = Request::builder().method(Method::DELETE).uri("/api/gm/members/cousin-sam").body(Body::empty()).unwrap();
    assert_eq!(send(&h.gm, del).await.0, StatusCode::OK);
    let (_, list) = send(&h.gm, get("/api/gm/sentence-starters")).await;
    assert!(list["starters"].as_array().unwrap().iter().all(|s| s["authorMemberId"] != "cousin-sam"));
}

#[tokio::test]
async fn import_keeps_every_playable_survey() {
    let h = harness();
    seed_demo(&h).await;
    let ss: Vec<Value> = (0..12).map(|i| json!({"prompt": format!("Name a thing {i}"), "respondents": 4, "answers": [{"label": "Cake", "count": 3}, {"label": "Pie", "count": 1}]})).collect();
    let (s, v) = send(&h.gm, json_req(Method::POST, "/api/gm/forms-csv/import", &json!({"surveySays": ss}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["surveySays"], 12);
    assert_eq!(v["capped"], json!([]), "{v}");
}

const GRID: &str = "/api/gm/jeopardy-board";

fn family_grid() -> Value {
    json!({"categories": vec![json!({"title":"Family", "clues":
        vec![json!({"clue":"Family story", "answer":"Our family answer"}); 4]}); 4]})
}

#[tokio::test]
async fn d38_force_demo_removes_private_custom_board() {
    let h = harness();
    seed_demo(&h).await;
    assert_eq!(send(&h.gm, json_req(Method::PUT, GRID, &family_grid())).await.0, StatusCode::OK);
    assert_eq!(send(&h.gm, json_req(Method::POST, "/api/gm/seed-demo", &json!({}))).await.0, StatusCode::CONFLICT);
    assert!(lobby::deck_source(&h.state).await.jeopardy.is_some());
    assert_eq!(send(&h.gm, json_req(Method::POST, "/api/gm/seed-demo?force=true", &json!({}))).await.0, StatusCode::OK);
    assert!(lobby::deck_source(&h.state).await.jeopardy.is_none());
    assert_eq!(send(&h.gm, get(GRID)).await.1, json!({"categories":[]}));
}

#[tokio::test]
async fn d38_editor_keeps_clues_when_a_link_is_rejected() {
    use rewind_rumble_server::model::{AssignedAct, PromptCategory, PromptSubmission, SubmissionStatus};
    let h = harness();
    h.state.store.lock().await.prompts.push(PromptSubmission {
        id: "link".into(), member_id: "m".into(), member_name: "M".into(),
        category: PromptCategory::Quote, prompt_text: "Quote".into(), answer_text: "A quote".into(),
        about_member_id: None, about_name: None, status: SubmissionStatus::Approved,
        assigned_act: AssignedAct::Unassigned, created_at: "x".into(),
    });
    let mut linked = family_grid();
    linked["categories"][2]["clues"][3]["promptId"] = json!("link");
    assert_eq!(send(&h.gm, json_req(Method::PUT, GRID, &linked)).await.0, StatusCode::OK);
    assert_eq!(send(&h.gm, get(GRID)).await.1, linked);
    h.state.store.lock().await.prompts[0].status = SubmissionStatus::Rejected;
    assert!(lobby::deck_source(&h.state).await.jeopardy.is_none());
    assert_eq!(send(&h.gm, get(GRID)).await.1, family_grid());
    assert_eq!(send(&h.gm, json_req(Method::PUT, GRID, &linked)).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(send(&h.gm, json_req(Method::PUT, GRID, &family_grid())).await.0, StatusCode::OK);
}

#[tokio::test]
async fn d38_guarded_board_validation_lineup_and_room_lore() {
    let h = harness();
    let path = "/api/gm/jeopardy-board";
    let lineup = "/api/gm/lineup";
    let lore = "/api/room/lore";
    let board = |cols, rows| json!({"categories": vec![json!({"title":" Category ", "clues":
        vec![json!({"clue":"A clue", "answer":"Secret answer","nominatorName":"Secret author"}); rows]}); cols]});
    let put = |v: &Value| json_req(Method::PUT, path, v);
    for uri in [path, lineup, lore] {
        assert_eq!(send(&h.submit, get(uri)).await.0, StatusCode::NOT_FOUND);
        assert_eq!(send(&h.gm, with_header(get(uri), "cf-connecting-ip", "203.0.113.9")).await.0, StatusCode::FORBIDDEN);
    }
    assert_eq!(send(&h.submit, put(&board(4, 4))).await.0, StatusCode::NOT_FOUND);
    for (cols, rows) in [(2, 3), (6, 3), (3, 2), (4, 5)] {
        assert_eq!(send(&h.gm, put(&board(cols, rows))).await.0, StatusCode::BAD_REQUEST);
    }
    for (field, value) in [("clue", "  "), ("answer", &"a".repeat(161)), ("mediaId", "missing"), ("subjectMemberId", "missing")] {
        let mut invalid = board(4, 4);
        invalid["categories"][0]["clues"][0][field] = json!(value);
        assert_eq!(send(&h.gm, put(&invalid)).await.0, StatusCode::BAD_REQUEST);
    }
    for (cols, rows) in [(3, 3), (5, 4), (4, 4)] {
        let (status, saved) = send(&h.gm, put(&board(cols, rows))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(saved["categories"][0]["title"], "Category");
        assert_eq!(send(&h.gm, get(path)).await.1, saved);
        let source = lobby::deck_source(&h.state).await;
        assert_eq!(source.jeopardy.unwrap().categories.len(), cols);
        assert!(source.feud_boards.is_empty() && source.sentence_starters.is_empty());
    }
    let (_, preview) = send(&h.gm, get(lineup)).await;
    assert_eq!(preview["acts"].as_array().unwrap().len(), 6);
    assert!(!preview.to_string().contains("Secret"));
    std::fs::write(h.data.join("jeopardy.json"), b"invalid").unwrap();
    assert!(lobby::deck_source(&h.state).await.jeopardy.is_none());
    assert!(send(&h.gm, get(lineup)).await.1.to_string().contains("personal_jeopardy"));
    use rewind_rumble_server::model::{AssignedAct, PromptCategory, PromptSubmission, SubmissionStatus};
    for status in [SubmissionStatus::Approved, SubmissionStatus::Pending, SubmissionStatus::Rejected] {
        h.state.store.lock().await.prompts.push(PromptSubmission {
            id: format!("{status:?}"), member_id: "m".into(), member_name: "M".into(),
            category: PromptCategory::InsideJoke, prompt_text: "Joke".into(), answer_text: "  Oak  land! ".into(),
            about_member_id: None, about_name: None, status, assigned_act: AssignedAct::Unassigned, created_at: "x".into(),
        });
    }
    assert_eq!(send(&h.gm, get(lore)).await, (StatusCode::OK, json!(["  Oak  land! "])));
}
