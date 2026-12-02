//! Scenario scheduling (where an interloper is placed inside a victim request)
//! and the invariants checked after every scenario.
//!
//! Every handler in `crates/server/src/submit.rs` follows the same shape:
//! `authorize()` takes the store lock, resolves the token, RELEASES the lock,
//! then the handler re-takes the lock to do its work. Uploads additionally
//! release the lock while streaming the body. Those releases are the only
//! places another request can interleave (all store access is under
//! `AppState.store`, a FIFO-fair `tokio::sync::Mutex`). The explorer places
//! interlopers at exactly those points:
//!
//! * `G1` (lock gap): between `authorize()` and the handler's next lock.
//!   Forced deterministically: the explorer holds the store lock, queues the
//!   victim, then queues the interloper, then releases. FIFO hand-off runs
//!   victim-authorize, interloper, victim-rest.
//! * `G2` (body window, uploads only): after phase 1 (limit + quota snapshot)
//!   and before `scrub` + `install` under the commit lock. Forced by streaming the multipart
//!   body through a channel and pausing after the first chunk is consumed.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use bytes::Bytes;
use rewind_rumble_server::store::Store;
use serde_json::Value;

use crate::world::{send, Op, Who, World};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Gap {
    Alone,
    G1,
    G2,
}

impl Gap {
    pub fn label(self) -> &'static str {
        match self {
            Gap::Alone => "alone",
            Gap::G1 => "G1",
            Gap::G2 => "G2",
        }
    }
}

#[derive(Clone, Debug)]
pub struct Scenario {
    pub victim: Op,
    pub gap: Gap,
    pub interlopers: Vec<Op>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Victim,
    Interloper,
}

#[derive(Clone, Debug)]
pub struct Outcome {
    pub op: Op,
    pub role: Role,
    pub status: u16,
    pub body: Vec<u8>,
    /// Global completion order within the scenario.
    pub done: usize,
}

#[derive(Clone, Debug)]
pub struct Violation {
    pub key: String,
    pub detail: String,
}

pub fn scenarios(depth: usize) -> Vec<Scenario> {
    let alphabet = Op::alphabet();
    let victims: Vec<Op> = alphabet.iter().copied().filter(|o| o.actor() == Some(Who::A)).collect();
    let mut out = Vec::new();
    for &v in &victims {
        out.push(Scenario { victim: v, gap: Gap::Alone, interlopers: vec![] });
    }
    // seed-demo reads the demo file before locking (not a single critical
    // section), so it is placed only in body windows.
    let g1: Vec<Op> = alphabet.iter().copied().filter(|o| o.is_gm() && *o != Op::GmSeedDemo).collect();
    for &v in &victims {
        for &x in &g1 {
            out.push(Scenario { victim: v, gap: Gap::G1, interlopers: vec![x] });
        }
    }
    let mut seqs: Vec<Vec<Op>> = alphabet.iter().map(|o| vec![*o]).collect();
    let mut frontier = seqs.clone();
    for _ in 1..depth {
        let mut next = Vec::new();
        for s in &frontier {
            for o in &alphabet {
                let mut t = s.clone();
                t.push(*o);
                next.push(t);
            }
        }
        seqs.extend(next.iter().cloned());
        frontier = next;
    }
    for v in [Op::UploadMedia(Who::A), Op::UploadSelfie(Who::A)] {
        for s in &seqs {
            out.push(Scenario { victim: v, gap: Gap::G2, interlopers: s.clone() });
        }
    }
    out
}

async fn settle() {
    for _ in 0..64 {
        tokio::task::yield_now().await;
    }
}

fn tmp_has_part(data_dir: &Path) -> bool {
    std::fs::read_dir(data_dir.join("tmp"))
        .map(|rd| rd.flatten().any(|e| e.file_name().to_string_lossy().ends_with(".part")))
        .unwrap_or(false)
}

pub async fn execute(world: &World, sc: &Scenario) -> Result<Vec<Outcome>, String> {
    let done = Arc::new(AtomicUsize::new(0));
    let mut outs = Vec::new();
    let tick = |d: &AtomicUsize| d.fetch_add(1, Ordering::SeqCst);
    match sc.gap {
        Gap::Alone => {
            let (s, b) = world.run(sc.victim).await;
            outs.push(Outcome { op: sc.victim, role: Role::Victim, status: s, body: b, done: tick(&done) });
        }
        Gap::G1 => {
            let gate = world.state.store.lock().await;
            let spawn = |op: Op| {
                let p = world.prepare(op);
                let router = world.router(&p);
                let body = Body::from(p.body.clone());
                let req = p.into_request(body);
                let d = done.clone();
                tokio::spawn(async move {
                    let (s, b) = send(router, req).await;
                    (s, b, d.fetch_add(1, Ordering::SeqCst))
                })
            };
            let hv = spawn(sc.victim);
            settle().await;
            let x = sc.interlopers[0];
            let hx = spawn(x);
            settle().await;
            drop(gate);
            let (xs, xb, xd) = hx.await.map_err(|e| e.to_string())?;
            let (vs, vb, vd) = hv.await.map_err(|e| e.to_string())?;
            outs.push(Outcome { op: sc.victim, role: Role::Victim, status: vs, body: vb, done: vd });
            outs.push(Outcome { op: x, role: Role::Interloper, status: xs, body: xb, done: xd });
        }
        Gap::G2 => {
            let p = world.prepare(sc.victim);
            let router = world.router(&p);
            let all = p.body.clone();
            let split = all.len() / 2;
            let (tx, rx) = tokio::sync::mpsc::channel::<Bytes>(1);
            let stream = futures_util::stream::unfold(rx, |mut rx| async move {
                rx.recv().await.map(|c| (Ok::<Bytes, std::io::Error>(c), rx))
            });
            let req = p.into_request(Body::from_stream(stream));
            let d = done.clone();
            let hv = tokio::spawn(async move {
                let (s, b) = send(router, req).await;
                (s, b, d.fetch_add(1, Ordering::SeqCst))
            });
            let _ = tx.send(Bytes::copy_from_slice(&all[..split])).await;
            match tokio::time::timeout(Duration::from_secs(20), tx.reserve()).await {
                Ok(Ok(permit)) => drop(permit),
                Ok(Err(_)) => {}
                Err(_) => return Err("victim never consumed its first body chunk".into()),
            }
            // Witness that the victim is inside receive_file (i.e. past
            // authorize + the phase-1 limit/quota snapshot) before anything
            // else runs.
            let t0 = std::time::Instant::now();
            while !tmp_has_part(&world.data_dir) {
                if hv.is_finished() {
                    return Err("victim finished before reaching the body window".into());
                }
                if t0.elapsed() > Duration::from_secs(20) {
                    return Err("victim never reached receive_file".into());
                }
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
            for &x in &sc.interlopers {
                let (s, b) = world.run(x).await;
                outs.push(Outcome { op: x, role: Role::Interloper, status: s, body: b, done: tick(&done) });
            }
            let _ = tx.send(Bytes::copy_from_slice(&all[split..])).await;
            drop(tx);
            let (vs, vb, vd) = hv.await.map_err(|e| e.to_string())?;
            outs.insert(0, Outcome { op: sc.victim, role: Role::Victim, status: vs, body: vb, done: vd });
        }
    }
    Ok(outs)
}

fn ok(s: u16) -> bool {
    (200..300).contains(&s)
}

fn has(hay: &[u8], needle: &str) -> bool {
    let n = needle.as_bytes();
    !n.is_empty() && hay.windows(n.len()).any(|w| w == n)
}

fn files_under(dir: &Path, out: &mut Vec<PathBuf>) {
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                files_under(&p, out);
            } else {
                out.push(p);
            }
        }
    }
}

/// Snapshot of the persisted model, for the memory-vs-disk comparison.
fn model_json(s: &Store) -> Value {
    serde_json::json!({
        "members": s.members, "invites": s.invites, "media": s.media, "prompts": s.prompts,
        "surveyQuestions": s.survey_questions, "surveyAnswers": s.survey_answers,
    })
}

pub struct Pre {
    /// Member record JSON at scenario start, per Who.
    pub member: [Value; 2],
}

pub async fn pre(world: &World) -> Pre {
    let s = world.state.store.lock().await;
    let m = |w: Who| serde_json::to_value(s.member(&world.fx(w).id).unwrap()).unwrap();
    Pre { member: [m(Who::A), m(Who::B)] }
}

pub async fn check(world: &World, sc: &Scenario, pre: &Pre, outs: &[Outcome]) -> Vec<Violation> {
    let mut v = Vec::new();
    let role_label = |o: &Outcome| match o.role {
        Role::Victim => sc.gap.label().to_string(),
        Role::Interloper => "seq".to_string(),
    };
    let end_label = format!("{}@{}", sc.victim.kind(), sc.gap.label());
    let succeeded = |pred: &dyn Fn(Op) -> bool| outs.iter().any(|o| ok(o.status) && pred(o.op));

    // P3 - a token stops working once rotation/deletion/re-seed has completed.
    for o in outs {
        let Some(w) = o.op.actor() else { continue };
        if !ok(o.status) {
            continue;
        }
        let inval = outs.iter().find(|i| {
            ok(i.status)
                && i.done < o.done
                && matches!(i.op, Op::GmRotateToken(x) | Op::GmDeleteMember(x) if x == w)
                || (ok(i.status) && i.done < o.done && i.op == Op::GmSeedDemo)
        });
        if let Some(i) = inval {
            v.push(Violation {
                key: format!("P3|{}@{}|{}", o.op.kind(), role_label(o), i.op.kind()),
                detail: format!(
                    "{} returned {} using {}'s old token although `{}` had already completed (token was invalid before this request finished).",
                    o.op.kind(), o.status, w.name(), i.op.kind()
                ),
            });
        }
    }

    // P2 - a player response never carries another member's data or token.
    for o in outs {
        let Some(w) = o.op.actor() else { continue };
        if !ok(o.status) {
            continue;
        }
        let other = w.other();
        if has(&o.body, &other.marker()) || has(&o.body, &world.fx(other).token) {
            v.push(Violation {
                key: format!("P2|{}@{}|-", o.op.kind(), role_label(o)),
                detail: format!("{}'s {} response contained {}'s private data or token.", w.name(), o.op.kind(), other.name()),
            });
        }
        if matches!(o.op, Op::GetSelfie(_) | Op::GetMediaFile(..)) && !has(&o.body, &w.marker()) {
            v.push(Violation {
                key: format!("P2|{}@{}|-", o.op.kind(), role_label(o)),
                detail: format!("{} was served file bytes that are not {}'s own upload.", w.name(), w.name()),
            });
        }
    }

    // P1 (request level) - a player delete succeeds only on the actor's own record.
    // (Nobody ever answers the other member's survey question, so a successful
    // cross ClearSurvey can only have removed someone else's answer.)
    for o in outs {
        if let Op::DeleteMedia(w, t) | Op::DeletePrompt(w, t) | Op::ClearSurvey(w, t) = o.op {
            if ok(o.status) && w != t {
                v.push(Violation {
                    key: format!("P1|{}@{}|-", o.op.kind(), role_label(o)),
                    detail: format!("{} deleted {}'s record with {}'s token.", w.name(), t.name(), w.name()),
                });
            }
        }
    }

    let store = world.state.store.lock().await;
    let who_of = |id: &str| Who::BOTH.into_iter().find(|w| world.fx(*w).id == id);
    let sub_dir = world.data_dir.join("submissions");
    let read = |member_id: &str, file: &str| std::fs::read(sub_dir.join(member_id).join(file)).ok();
    let mut p1 = |detail: String| v.push(Violation { key: format!("P1|{end_label}|-"), detail });

    // P1 (end state) - every stored byte belongs to the member it is filed under.
    for m in &store.media {
        let owner = who_of(&m.member_id);
        let bytes = read(&m.member_id, &m.file_name).unwrap_or_default();
        for (what, data) in [("file", bytes.as_slice()), ("caption", m.caption.as_bytes())] {
            match owner {
                Some(w) if has(data, &w.other().marker()) || !has(data, &w.marker()) => {
                    p1(format!("media {} filed under {} has a {what} that is not {}'s.", m.id, w.name(), w.name()))
                }
                None if has(data, "MARK-") => p1(format!("media {} filed under non-player {} holds player data.", m.id, m.member_id)),
                _ => {}
            }
        }
    }
    for p in &store.prompts {
        match who_of(&p.member_id) {
            Some(w) if has(p.answer_text.as_bytes(), &w.other().marker()) || !has(p.answer_text.as_bytes(), &w.marker()) => {
                p1(format!("prompt {} filed under {} was written by someone else.", p.id, w.name()))
            }
            None if has(p.answer_text.as_bytes(), "MARK-") => p1(format!("prompt {} filed under non-player {}.", p.id, p.member_id)),
            _ => {}
        }
    }
    for a in &store.survey_answers {
        let text = format!("{}|{}", a.custom_answer.as_deref().unwrap_or(""), a.note.as_deref().unwrap_or(""));
        match who_of(&a.member_id) {
            Some(w) if has(text.as_bytes(), &w.other().marker()) || !has(text.as_bytes(), &w.marker()) || a.question_id != w.survey_q() => {
                p1(format!("survey answer on {} filed under {} was written by someone else.", a.question_id, w.name()))
            }
            None if has(text.as_bytes(), "MARK-") => p1(format!("survey answer filed under non-player {}.", a.member_id)),
            _ => {}
        }
    }
    for w in Who::BOTH {
        let Some(m) = store.member(&world.fx(w).id) else { continue };
        if let Some(s) = &m.selfie {
            let bytes = read(&m.id, &s.file_name).unwrap_or_default();
            if has(&bytes, &w.other().marker()) || !has(&bytes, &w.marker()) {
                p1(format!("{}'s selfie file is not {}'s upload.", w.name(), w.name()));
            }
        }
        let now = serde_json::to_value(m).unwrap();
        let then = &pre.member[w.idx()];
        let other_avatar = w.other().avatar_body();
        if now["bodyColor"] == other_avatar["bodyColor"] && now["hat"] == other_avatar["hat"] {
            p1(format!("{}'s avatar was overwritten with {}'s choice.", w.name(), w.other().name()));
        }
        if (now["bodyColor"] != then["bodyColor"] || now["hat"] != then["hat"]) && !succeeded(&|o| o == Op::UpdateAvatar(w)) {
            p1(format!("{}'s avatar changed without a successful UpdateAvatar by {}.", w.name(), w.name()));
        }
        if now["selfie"] != then["selfie"] && !succeeded(&|o| o == Op::UploadSelfie(w)) {
            p1(format!("{}'s selfie changed without a successful UploadSelfie by {}.", w.name(), w.name()));
        }
    }
    for w in Who::BOTH {
        let gone_by_admin = succeeded(&|o| o == Op::GmDeleteMember(w) || o == Op::GmSeedDemo);
        if store.member(&world.fx(w).id).is_none() && !gone_by_admin {
            p1(format!("member {} vanished without GM deletion.", w.name()));
        }
        if !store.media.iter().any(|m| m.id == world.fx(w).media_id)
            && !gone_by_admin
            && !succeeded(&|o| o == Op::DeleteMedia(w, w) || o == Op::GmDeleteMedia(w))
        {
            p1(format!("{}'s photo vanished without an authorized delete.", w.name()));
        }
        if !store.prompts.iter().any(|p| p.id == world.fx(w).prompt_id)
            && !gone_by_admin
            && !succeeded(&|o| o == Op::DeletePrompt(w, w) || o == Op::GmDeletePrompt(w))
        {
            p1(format!("{}'s prompt vanished without an authorized delete.", w.name()));
        }
        if !store.survey_answers.iter().any(|a| a.member_id == world.fx(w).id && a.question_id == w.survey_q())
            && !gone_by_admin
            && !succeeded(&|o| o == Op::ClearSurvey(w, w))
        {
            p1(format!("{}'s survey answer vanished without an authorized clear.", w.name()));
        }
    }

    // P4 - global disk quota.
    let quota = world.limits.disk_quota_bytes;
    if store.disk_usage() > quota {
        v.push(Violation {
            key: format!("P4|{end_label}|-"),
            detail: format!("accounted upload bytes {} exceed disk_quota_bytes {}.", store.disk_usage(), quota),
        });
    }

    // P5 - per-member item and prompt limits; at most one survey answer per
    // member per question.
    let mut seen_answer = BTreeSet::new();
    for a in &store.survey_answers {
        if !seen_answer.insert((a.member_id.clone(), a.question_id.clone())) {
            v.push(Violation {
                key: format!("P5|{end_label}|-"),
                detail: format!("member {} holds two answers to survey question {}.", a.member_id, a.question_id),
            });
        }
    }
    for m in &store.members {
        if store.media_count(&m.id) > world.limits.max_items_per_member as usize
            || store.prompt_count(&m.id) > world.limits.max_prompts_per_member as usize
        {
            v.push(Violation {
                key: format!("P5|{end_label}|-"),
                detail: format!("member {} holds {} items / {} prompts (limits {} / {}).", m.name, store.media_count(&m.id), store.prompt_count(&m.id), world.limits.max_items_per_member, world.limits.max_prompts_per_member),
            });
        }
    }

    // P6 - disk matches records: no orphan or dangling files; tmp is empty.
    let mut expected: BTreeSet<PathBuf> = BTreeSet::new();
    let mut sizes = Vec::new();
    for m in &store.media {
        let p = sub_dir.join(&m.member_id).join(&m.file_name);
        sizes.push((p.clone(), m.size_bytes));
        expected.insert(p);
    }
    for m in &store.members {
        if let Some(s) = &m.selfie {
            let p = sub_dir.join(&m.id).join(&s.file_name);
            sizes.push((p.clone(), s.size_bytes));
            expected.insert(p);
        }
    }
    let mut on_disk = Vec::new();
    files_under(&sub_dir, &mut on_disk);
    let culprit = sc
        .interlopers
        .iter()
        .find(|o| matches!(o, Op::GmDeleteMember(_) | Op::GmSeedDemo))
        .map_or("-", |o| o.kind());
    for f in &on_disk {
        if !expected.contains(f) {
            v.push(Violation { key: format!("P6|{end_label}|{culprit}"), detail: format!("orphan file on disk: {}", f.strip_prefix(&world.data_dir).unwrap_or(f).display()) });
        }
    }
    for (p, size) in &sizes {
        match std::fs::metadata(p) {
            Err(_) => v.push(Violation { key: format!("P6|{end_label}|{culprit}"), detail: format!("record points at missing file {}", p.strip_prefix(&world.data_dir).unwrap_or(p).display()) }),
            Ok(md) if md.len() != *size => v.push(Violation { key: format!("P6|{end_label}|{culprit}"), detail: format!("record says {size} bytes but file has {} ({})", md.len(), p.display()) }),
            _ => {}
        }
    }
    let mut tmp = Vec::new();
    files_under(&world.data_dir.join("tmp"), &mut tmp);
    if !tmp.is_empty() {
        v.push(Violation { key: format!("P6|{end_label}|{culprit}"), detail: format!("{} leftover temp upload(s) in tmp/", tmp.len()) });
    }
    if let Ok(rd) = std::fs::read_dir(&sub_dir) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if store.member(&name).is_none() {
                let w = who_of(&name);
                let who = w.map_or(name.clone(), |w| format!("{} ({name})", w.name()));
                // Attribute to the op that removed this member.
                let culprit = match w {
                    Some(w) if sc.interlopers.contains(&Op::GmDeleteMember(w)) => "GmDeleteMember",
                    _ if sc.interlopers.contains(&Op::GmSeedDemo) => "GmSeedDemo",
                    _ => culprit,
                };
                v.push(Violation { key: format!("P6dir|{end_label}|{culprit}"), detail: format!("directory submissions/{who} remains for a member that no longer exists.") });
            }
        }
    }

    // P8 - invite table: tokens unique, <=1 per member, none for a non-member.
    let mut seen_tok = BTreeSet::new();
    let mut seen_mem = BTreeSet::new();
    for i in &store.invites {
        if !seen_tok.insert(i.token.clone()) || !seen_mem.insert(i.member_id.clone()) || (!i.revoked && store.member(&i.member_id).is_none()) {
            v.push(Violation { key: format!("P8|{end_label}|-"), detail: format!("invite table inconsistent at member {}", i.member_id) });
        }
    }

    // P7 - what is on disk equals what is in memory.
    let mem = model_json(&store);
    drop(store);
    match Store::open(&world.data_dir) {
        Ok(disk) if model_json(&disk) != mem => v.push(Violation { key: format!("P7|{end_label}|-"), detail: "store reloaded from disk differs from the in-memory store.".into() }),
        Err(e) => v.push(Violation { key: format!("P7|{end_label}|-"), detail: format!("store no longer opens: {e}") }),
        _ => {}
    }
    v
}

pub fn trace(sc: &Scenario, outs: &[Outcome]) -> Vec<String> {
    let status = |op: Op, role: Role| {
        outs.iter().find(|o| o.op == op && o.role == role).map_or("?".to_string(), |o| o.status.to_string())
    };
    let vs = status(sc.victim, Role::Victim);
    let mut lines = Vec::new();
    match sc.gap {
        Gap::Alone => lines.push(format!("{} -> {vs}", sc.victim.describe())),
        Gap::G1 => {
            lines.push(format!("{} - authorize() accepts the token and releases the store lock.", sc.victim.describe()));
            let x = sc.interlopers[0];
            lines.push(format!("{} -> {}", x.describe(), status(x, Role::Interloper)));
            lines.push(format!("The first request re-takes the store lock and finishes -> {vs}"));
        }
        Gap::G2 => {
            lines.push(format!("{} - authorize() and the item-limit/disk-quota snapshot pass; the server is now streaming the upload body (upload.rs receive_file).", sc.victim.describe()));
            for (i, &x) in sc.interlopers.iter().enumerate() {
                let st = outs.iter().filter(|o| o.role == Role::Interloper).nth(i).map_or("?".into(), |o| o.status.to_string());
                lines.push(format!("{} -> {st}", x.describe()));
            }
            lines.push(format!("The upload body finishes; scrub() runs in tmp/, the handler re-takes the store lock and install() commits -> {vs}"));
        }
    }
    lines.iter().enumerate().map(|(i, l)| format!("{}. {l}", i + 1)).collect()
}
