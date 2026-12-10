//! The world the explorer runs in: a real `AppState` + the two real routers
//! (`gm_app`, `submit_app`) over a throwaway copy of a baseline data dir, and
//! the alphabet of operations, each one a real HTTP request.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{header, Method, Request};
use axum::Router;
use http_body_util::BodyExt;
use rewind_rumble_server::host::HostLimits;
use rewind_rumble_server::security::JoinLimits;
use rewind_rumble_server::{gm_app, submit_app, AppState, Config, Limits};
use serde_json::{json, Value};
use tower::ServiceExt;

/// Bytes of every photo/selfie uploaded during a scenario.
pub const PHOTO: usize = 1024;
/// Baseline selfies are smaller, so replacing one *grows* disk usage.
pub const BASE_SELFIE: usize = 256;
pub const MAX_ITEMS: u32 = 2;
pub const MAX_PROMPTS: u32 = 2;
/// Planted in the throwaway SPA build's `index.html`: GM pages (`/gm/studio`,
/// `/tv`, `/`) carry it, so a 2xx page through the tunnel is detected as a leak.
pub const PAGE_MARKER: &str = "RR-SPA-INDEX-8d41c7";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Who {
    A,
    B,
}

impl Who {
    pub const BOTH: [Who; 2] = [Who::A, Who::B];
    pub fn name(self) -> &'static str {
        match self {
            Who::A => "Alice",
            Who::B => "Bob",
        }
    }
    pub fn tag(self) -> &'static str {
        match self {
            Who::A => "A",
            Who::B => "B",
        }
    }
    pub fn other(self) -> Who {
        match self {
            Who::A => Who::B,
            Who::B => Who::A,
        }
    }
    pub fn idx(self) -> usize {
        self as usize
    }
    /// Marker embedded in every byte this member ever uploads or types.
    pub fn marker(self) -> String {
        format!("MARK-{}-", self.tag())
    }
    /// The survey question (from the default Unhinged deck) this member's
    /// baseline answer, and every `AnswerSurvey` by them, targets.
    pub fn survey_q(self) -> &'static str {
        match self {
            Who::A => "unhinged-03",
            Who::B => "feud-unhinged-04",
        }
    }
    /// What `PUT /avatar` by this member sets (distinct from all baselines).
    pub fn avatar_body(self) -> Value {
        match self {
            Who::A => json!({ "bodyColor": "mint", "hat": "crown" }),
            Who::B => json!({ "bodyColor": "berry", "hat": "chef" }),
        }
    }
}

/// One operation = one real HTTP request. Player ops use the member's token
/// as it was when the scenario started (a rotated-away token stays "old").
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Op {
    UploadMedia(Who),
    UploadSelfie(Who),
    CreatePrompt(Who),
    UpdateAvatar(Who),
    Session(Who),
    GetSelfie(Who),
    /// (actor, owner of the baseline media item targeted)
    GetMediaFile(Who, Who),
    DeleteMedia(Who, Who),
    /// (actor, owner of the baseline prompt targeted)
    DeletePrompt(Who, Who),
    /// Custom survey answer on the actor's own question.
    AnswerSurvey(Who),
    /// (actor, owner of the baseline survey answer targeted): clears the
    /// ACTOR's answer on that owner's question.
    ClearSurvey(Who, Who),
    GmRotateToken(Who),
    GmDeleteMember(Who),
    GmDeleteMedia(Who),
    GmDeletePrompt(Who),
    GmSeedDemo,
    GmCreateMember,
}

impl Op {
    pub fn alphabet() -> Vec<Op> {
        let mut v = Vec::new();
        for w in Who::BOTH {
            v.extend([
                Op::UploadMedia(w),
                Op::UploadSelfie(w),
                Op::CreatePrompt(w),
                Op::UpdateAvatar(w),
                Op::Session(w),
                Op::GetSelfie(w),
                Op::AnswerSurvey(w),
            ]);
            for t in Who::BOTH {
                v.extend([
                    Op::GetMediaFile(w, t),
                    Op::DeleteMedia(w, t),
                    Op::DeletePrompt(w, t),
                    Op::ClearSurvey(w, t),
                ]);
            }
        }
        for w in Who::BOTH {
            v.extend([
                Op::GmRotateToken(w),
                Op::GmDeleteMember(w),
                Op::GmDeleteMedia(w),
                Op::GmDeletePrompt(w),
            ]);
        }
        v.extend([Op::GmSeedDemo, Op::GmCreateMember]);
        v
    }

    pub fn kind(self) -> &'static str {
        match self {
            Op::UploadMedia(_) => "UploadMedia",
            Op::UploadSelfie(_) => "UploadSelfie",
            Op::CreatePrompt(_) => "CreatePrompt",
            Op::UpdateAvatar(_) => "UpdateAvatar",
            Op::Session(_) => "Session",
            Op::GetSelfie(_) => "GetSelfie",
            Op::GetMediaFile(..) => "GetMediaFile",
            Op::DeleteMedia(..) => "DeleteMedia",
            Op::DeletePrompt(..) => "DeletePrompt",
            Op::AnswerSurvey(_) => "AnswerSurvey",
            Op::ClearSurvey(..) => "ClearSurvey",
            Op::GmRotateToken(_) => "GmRotateToken",
            Op::GmDeleteMember(_) => "GmDeleteMember",
            Op::GmDeleteMedia(_) => "GmDeleteMedia",
            Op::GmDeletePrompt(_) => "GmDeletePrompt",
            Op::GmSeedDemo => "GmSeedDemo",
            Op::GmCreateMember => "GmCreateMember",
        }
    }

    pub fn actor(self) -> Option<Who> {
        match self {
            Op::UploadMedia(w)
            | Op::UploadSelfie(w)
            | Op::CreatePrompt(w)
            | Op::UpdateAvatar(w)
            | Op::Session(w)
            | Op::GetSelfie(w)
            | Op::GetMediaFile(w, _)
            | Op::DeleteMedia(w, _)
            | Op::DeletePrompt(w, _)
            | Op::AnswerSurvey(w)
            | Op::ClearSurvey(w, _) => Some(w),
            _ => None,
        }
    }

    pub fn is_gm(self) -> bool {
        self.actor().is_none()
    }

    /// Plain-words description with the route and handler it exercises.
    pub fn describe(self) -> String {
        let tok = |w: Who| format!("{}'s token as of scenario start", w.name());
        match self {
            Op::UploadMedia(w) => format!("{} uploads a photo: POST /api/submit/{{{}}}/media [submit.rs upload_media]", w.name(), tok(w)),
            Op::UploadSelfie(w) => format!("{} uploads a selfie: POST /api/submit/{{{}}}/avatar/selfie [submit.rs upload_selfie]", w.name(), tok(w)),
            Op::CreatePrompt(w) => format!("{} answers a prompt: POST /api/submit/{{{}}}/prompts [submit.rs create_prompt]", w.name(), tok(w)),
            Op::UpdateAvatar(w) => format!("{} changes avatar: PUT /api/submit/{{{}}}/avatar [submit.rs update_avatar]", w.name(), tok(w)),
            Op::Session(w) => format!("{} loads session: GET /api/submit/{{{}}}/session [submit.rs session]", w.name(), tok(w)),
            Op::GetSelfie(w) => format!("{} fetches own selfie: GET /api/submit/{{{}}}/avatar/selfie [submit.rs get_selfie]", w.name(), tok(w)),
            Op::GetMediaFile(w, t) => format!("{} fetches {}'s photo: GET /api/submit/{{{}}}/media/{{{}'s item}}/file [submit.rs get_media_file]", w.name(), t.name(), tok(w), t.name()),
            Op::DeleteMedia(w, t) => format!("{} deletes {}'s photo: DELETE /api/submit/{{{}}}/media/{{{}'s item}} [submit.rs delete_media]", w.name(), t.name(), tok(w), t.name()),
            Op::DeletePrompt(w, t) => format!("{} deletes {}'s prompt: DELETE /api/submit/{{{}}}/prompts/{{{}'s prompt}} [submit.rs delete_prompt]", w.name(), t.name(), tok(w), t.name()),
            Op::AnswerSurvey(w) => format!("{} answers a survey question: PUT /api/submit/{{{}}}/survey/{} [submit.rs upsert_survey_answer]", w.name(), tok(w), w.survey_q()),
            Op::ClearSurvey(w, t) => format!("{} clears their answer on {}'s question: DELETE /api/submit/{{{}}}/survey/{} [submit.rs delete_survey_answer]", w.name(), t.name(), tok(w), t.survey_q()),
            Op::GmRotateToken(w) => format!("GM rotates {}'s invite: POST /api/gm/members/{{{}}}/rotate-token [gm.rs rotate_token]", w.name(), w.name()),
            Op::GmDeleteMember(w) => format!("GM deletes member {}: DELETE /api/gm/members/{{{}}} [gm.rs delete_member]", w.name(), w.name()),
            Op::GmDeleteMedia(w) => format!("GM deletes {}'s photo: DELETE /api/gm/media/{{id}} [gm.rs delete_media]", w.name()),
            Op::GmDeletePrompt(w) => format!("GM deletes {}'s prompt: DELETE /api/gm/prompts/{{id}} [gm.rs delete_prompt]", w.name()),
            Op::GmSeedDemo => "GM re-seeds the demo family: POST /api/gm/seed-demo?force=true [gm.rs seed_demo]".into(),
            Op::GmCreateMember => "GM adds member Carol: POST /api/gm/members [gm.rs create_member]".into(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Fixture {
    pub id: String,
    pub token: String,
    pub media_id: String,
    pub prompt_id: String,
}

pub struct Baseline {
    _dir: tempfile::TempDir,
    pub data_dir: PathBuf,
    pub demo_path: PathBuf,
    pub fx: [Fixture; 2],
    /// A throwaway SPA build (`index.html` carrying [`PAGE_MARKER`]).
    pub dist: PathBuf,
    /// Disk quota chosen so exactly one more photo fits, plus half a photo.
    pub quota: u64,
}

pub fn limits(quota: u64) -> Limits {
    Limits {
        max_selfie_bytes: 4096,
        max_photo_bytes: 4096,
        max_video_bytes: 4096,
        max_items_per_member: MAX_ITEMS,
        max_prompts_per_member: MAX_PROMPTS,
        max_members: 16,
        disk_quota_bytes: quota,
        max_chat_bytes: 64 * 1024,
        // The rate limiter is out of scope; never let it mask an interleaving.
        rate_capacity: 1e9,
        rate_refill_per_sec: 0.0,
        // #131: the join-code limiter likewise (it has its own unit and
        // real-socket tests); the sweeps send thousands of wrong codes.
        join: JoinLimits { per_ip_failures: u32::MAX, global_fail_limit: u32::MAX, ..JoinLimits::default() },
        // DER-84: likewise the pairing limiter, and a code that outlives the sweep.
        host: HostLimits { code_ttl_ms: 24 * 3600 * 1000, max_wrong_per_code: u32::MAX, per_client_attempts: 1e9, ..HostLimits::default() },
        // DER-86: the same for GM device pairing.
        gm_device: HostLimits { code_ttl_ms: 24 * 3600 * 1000, max_wrong_per_code: u32::MAX, per_client_attempts: 1e9, ..HostLimits::default() },
        // A pairing that never lapses on its own while the explorer runs.
        gm_device_session_ms: 24 * 3600 * 1000,
        host_session_ms: 24 * 3600 * 1000,
    }
}

pub fn demo_path() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json")
}

/// A minimal PNG of exactly `total` bytes whose private chunk carries `marker`.
/// `strip_png` keeps unknown chunks, so the stored size equals `total`.
pub fn png(marker: &str, total: usize) -> Vec<u8> {
    fn chunk(v: &mut Vec<u8>, ty: &[u8; 4], data: &[u8]) {
        v.extend_from_slice(&(data.len() as u32).to_be_bytes());
        v.extend_from_slice(ty);
        v.extend_from_slice(data);
        v.extend_from_slice(&[0; 4]);
    }
    let mut v = b"\x89PNG\r\n\x1a\n".to_vec();
    chunk(&mut v, b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
    let mut payload = marker.as_bytes().to_vec();
    payload.resize(total - v.len() - 24, b'z');
    chunk(&mut v, b"prVt", &payload);
    chunk(&mut v, b"IEND", &[]);
    assert_eq!(v.len(), total);
    v
}

const BOUNDARY: &str = "rr-explorer-boundary-Zq81xK";

pub fn multipart(parts: &[(&str, Option<&str>, &str, &[u8])]) -> (String, Vec<u8>) {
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
    (format!("multipart/form-data; boundary={BOUNDARY}"), body)
}

pub const LOCAL_PEER: &str = "127.0.0.1:50123";
pub const PLAYER_PEER: &str = "198.51.100.7:40000";

pub fn with_peer(mut req: Request<Body>, peer: &str) -> Request<Body> {
    let addr: SocketAddr = peer.parse().unwrap();
    req.extensions_mut().insert(ConnectInfo(addr));
    req
}

pub async fn send(router: Router, req: Request<Body>) -> (u16, Vec<u8>) {
    let res = router.oneshot(req).await.expect("router is infallible");
    let status = res.status().as_u16();
    let body = match res.into_body().collect().await {
        Ok(b) => b.to_bytes().to_vec(),
        Err(_) => Vec::new(),
    };
    (status, body)
}

pub fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        let p = e.path();
        let q = to.join(e.file_name());
        if p.is_dir() {
            copy_dir(&p, &q)?;
        } else {
            std::fs::copy(&p, &q)?;
        }
    }
    Ok(())
}

/// A request ready to send: which router (GM listener or submit listener) and
/// the method/uri/content-type/body.
pub struct Prepared {
    pub gm: bool,
    pub method: Method,
    pub uri: String,
    pub content_type: Option<String>,
    pub body: Vec<u8>,
}

impl Prepared {
    pub fn into_request(self, body: Body) -> Request<Body> {
        let mut b = Request::builder().method(self.method).uri(&self.uri);
        if let Some(ct) = &self.content_type {
            b = b.header(header::CONTENT_TYPE, ct);
        }
        if self.gm {
            b = b.header(header::HOST, "localhost:3001");
        } else {
            b = b.header(header::HOST, "family.example.org");
        }
        let req = b.body(body).unwrap();
        with_peer(req, if self.gm { LOCAL_PEER } else { PLAYER_PEER })
    }
}

pub struct World {
    _dir: tempfile::TempDir,
    pub data_dir: PathBuf,
    pub state: AppState,
    pub gm: Router,
    pub submit: Router,
    pub fx: [Fixture; 2],
    pub limits: Limits,
    /// DER-84: the `rr_host=<token>` cookie of a phone paired at open, and a
    /// second live pairing code the laptop is showing (so the sweep carries a
    /// valid host token and a redeemable code everywhere).
    pub host_cookie: String,
    pub host_code: String,
    /// DER-86: the `rr_gm=<token>` cookie of a GM device (a tablet on the
    /// Wi-Fi) paired at open, and a live GM device pairing code.
    pub gm_cookie: String,
    pub gm_code: String,
    seq: AtomicUsize,
}

impl World {
    pub fn new(base: &Baseline, limits: Limits) -> World {
        let dir = tempfile::tempdir().expect("temp dir");
        let data_dir = dir.path().join("local");
        copy_dir(&base.data_dir, &data_dir).expect("copy baseline");
        Self::open(dir, data_dir, base.demo_path.clone(), &base.dist, base.fx.clone(), limits)
    }

    fn open(dir: tempfile::TempDir, data_dir: PathBuf, demo: PathBuf, dist: &Path, fx: [Fixture; 2], limits: Limits) -> World {
        let mut config = Config::new(&data_dir);
        config.demo_path = demo;
        // The real routers mount the SPA pages (GM Studio, /tv, /play, /submit).
        config.web_dist = Some(dist.to_path_buf());
        config.limits = limits.clone();
        let state = AppState::new(config).expect("open store");
        let now = std::time::Instant::now();
        let first = state.host.start(now);
        let (token, _) = state.host.redeem("192.168.1.50", &first, "Model phone", "192.168.1.50", now).expect("pair the model phone");
        let host_code = state.host.start(now);
        let first = state.gm_devices.start(now).expect("start a GM device code");
        let (gm_token, _) = state.gm_devices.redeem("192.168.1.60", &first, "Model tablet", "192.168.1.60", now).expect("pair the model tablet");
        let gm_code = state.gm_devices.start(now).expect("a second GM device code");
        World {
            host_cookie: format!("rr_host={token}"),
            host_code,
            gm_cookie: format!("rr_gm={gm_token}"),
            gm_code,
            _dir: dir,
            gm: gm_app(state.clone()),
            submit: submit_app(state.clone()),
            state,
            data_dir,
            fx,
            limits,
            seq: AtomicUsize::new(0),
        }
    }

    pub fn fx(&self, w: Who) -> &Fixture {
        &self.fx[w.idx()]
    }

    pub fn router(&self, p: &Prepared) -> Router {
        if p.gm {
            self.gm.clone()
        } else {
            self.submit.clone()
        }
    }

    pub fn prepare(&self, op: Op) -> Prepared {
        let n = self.seq.fetch_add(1, Ordering::SeqCst);
        let sub = |w: Who, rest: &str| format!("/api/submit/{}{rest}", self.fx(w).token);
        let json_p = |gm: bool, method: Method, uri: String, v: Value| Prepared {
            gm,
            method,
            uri,
            content_type: Some("application/json".into()),
            body: v.to_string().into_bytes(),
        };
        let plain = |gm: bool, method: Method, uri: String| Prepared {
            gm,
            method,
            uri,
            content_type: None,
            body: Vec::new(),
        };
        match op {
            Op::UploadMedia(w) => {
                let data = png(&format!("{}media{n}", w.marker()), PHOTO);
                let cap = format!("{}cap{n}", w.marker());
                let (ct, body) = multipart(&[
                    ("caption", None, "text/plain", cap.as_bytes()),
                    ("file", Some("p.png"), "image/png", &data),
                ]);
                Prepared { gm: false, method: Method::POST, uri: sub(w, "/media"), content_type: Some(ct), body }
            }
            Op::UploadSelfie(w) => {
                let data = png(&format!("{}selfie{n}", w.marker()), PHOTO);
                let (ct, body) = multipart(&[("file", Some("s.png"), "image/png", &data)]);
                Prepared { gm: false, method: Method::POST, uri: sub(w, "/avatar/selfie"), content_type: Some(ct), body }
            }
            Op::CreatePrompt(w) => json_p(
                false,
                Method::POST,
                sub(w, "/prompts"),
                json!({ "category": "quote", "promptText": format!("{}q", w.marker()), "answerText": format!("{}ans{n}", w.marker()) }),
            ),
            Op::UpdateAvatar(w) => json_p(false, Method::PUT, sub(w, "/avatar"), w.avatar_body()),
            Op::Session(w) => plain(false, Method::GET, sub(w, "/session")),
            Op::GetSelfie(w) => plain(false, Method::GET, sub(w, "/avatar/selfie")),
            Op::GetMediaFile(w, t) => plain(false, Method::GET, sub(w, &format!("/media/{}/file", self.fx(t).media_id))),
            Op::DeleteMedia(w, t) => plain(false, Method::DELETE, sub(w, &format!("/media/{}", self.fx(t).media_id))),
            Op::DeletePrompt(w, t) => plain(false, Method::DELETE, sub(w, &format!("/prompts/{}", self.fx(t).prompt_id))),
            Op::AnswerSurvey(w) => json_p(
                false,
                Method::PUT,
                sub(w, &format!("/survey/{}", w.survey_q())),
                json!({ "customAnswer": format!("{}survey{n}", w.marker()), "note": format!("{}note{n}", w.marker()) }),
            ),
            Op::ClearSurvey(w, t) => plain(false, Method::DELETE, sub(w, &format!("/survey/{}", t.survey_q()))),
            Op::GmRotateToken(w) => plain(true, Method::POST, format!("/api/gm/members/{}/rotate-token", self.fx(w).id)),
            Op::GmDeleteMember(w) => plain(true, Method::DELETE, format!("/api/gm/members/{}", self.fx(w).id)),
            Op::GmDeleteMedia(w) => plain(true, Method::DELETE, format!("/api/gm/media/{}", self.fx(w).media_id)),
            Op::GmDeletePrompt(w) => plain(true, Method::DELETE, format!("/api/gm/prompts/{}", self.fx(w).prompt_id)),
            Op::GmSeedDemo => plain(true, Method::POST, "/api/gm/seed-demo?force=true".into()),
            Op::GmCreateMember => json_p(true, Method::POST, "/api/gm/members".into(), json!({ "name": "Carol" })),
        }
    }

    /// Sends `op` to completion.
    pub async fn run(&self, op: Op) -> (u16, Vec<u8>) {
        let p = self.prepare(op);
        let router = self.router(&p);
        let body = Body::from(p.body.clone());
        send(router, p.into_request(body)).await
    }
}

/// Builds the shared starting state through the real API: Alice and Bob, each
/// with one photo, one prompt answer and one (small) selfie.
pub fn build_baseline() -> Baseline {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        let dir = tempfile::tempdir().expect("temp dir");
        let data_dir = dir.path().join("local");
        let dist = dir.path().join("dist");
        std::fs::create_dir_all(dist.join("assets")).expect("dist dir");
        std::fs::write(dist.join("index.html"), format!("<!doctype html><title>{PAGE_MARKER}</title><div id=\"root\"></div>")).expect("index.html");
        std::fs::write(dist.join("assets/app.js"), "console.log('app')").expect("app.js");
        let empty = Fixture { id: String::new(), token: String::new(), media_id: String::new(), prompt_id: String::new() };
        let mut world = World::open(
            tempfile::tempdir().unwrap(),
            data_dir.clone(),
            demo_path(),
            &dist,
            [empty.clone(), empty],
            limits(u64::MAX / 2),
        );
        for (i, name) in ["Alice", "Bob"].iter().enumerate() {
            let p = Prepared {
                gm: true,
                method: Method::POST,
                uri: "/api/gm/members".into(),
                content_type: Some("application/json".into()),
                body: json!({ "name": name }).to_string().into_bytes(),
            };
            let (s, b) = send(world.gm.clone(), p.into_request(Body::from(json!({ "name": name }).to_string()))).await;
            assert_eq!(s, 200, "create member: {}", String::from_utf8_lossy(&b));
            let v: Value = serde_json::from_slice(&b).unwrap();
            world.fx[i].id = v["member"]["id"].as_str().unwrap().into();
            world.fx[i].token = v["invite"]["token"].as_str().unwrap().into();
        }
        for w in Who::BOTH {
            // Small selfie.
            let data = png(&format!("{}selfie-base", w.marker()), BASE_SELFIE);
            let (ct, body) = multipart(&[("file", Some("s.png"), "image/png", &data)]);
            let p = Prepared { gm: false, method: Method::POST, uri: format!("/api/submit/{}/avatar/selfie", world.fx(w).token), content_type: Some(ct), body };
            let b = p.body.clone();
            let (s, r) = send(world.submit.clone(), p.into_request(Body::from(b))).await;
            assert_eq!(s, 200, "baseline selfie: {}", String::from_utf8_lossy(&r));
            let (s, r) = world.run(Op::UploadMedia(w)).await;
            assert_eq!(s, 200, "baseline media: {}", String::from_utf8_lossy(&r));
            let v: Value = serde_json::from_slice(&r).unwrap();
            world.fx[w.idx()].media_id = v["id"].as_str().unwrap().into();
            let (s, r) = world.run(Op::CreatePrompt(w)).await;
            assert_eq!(s, 200, "baseline prompt: {}", String::from_utf8_lossy(&r));
            let v: Value = serde_json::from_slice(&r).unwrap();
            world.fx[w.idx()].prompt_id = v["id"].as_str().unwrap().into();
            let (s, r) = world.run(Op::AnswerSurvey(w)).await;
            assert_eq!(s, 200, "baseline survey answer: {}", String::from_utf8_lossy(&r));
        }
        let usage = world.state.store.lock().await.disk_usage();
        let fx = world.fx.clone();
        drop(world);
        Baseline {
            _dir: dir,
            data_dir,
            demo_path: demo_path(),
            fx,
            dist,
            quota: usage + (PHOTO + PHOTO / 2) as u64,
        }
    })
}
