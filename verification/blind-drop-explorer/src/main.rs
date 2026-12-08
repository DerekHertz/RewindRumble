//! Blind-drop explorer: bounded-exhaustive interleaving exploration of the
//! REAL `crates/server` handlers (no model, no mocks). See
//! `.claude/skills/formal-verify-rewind-rumble/SKILL.md` for how to use it.
//!
//! Usage: `blind-drop-explorer --help` (see `USAGE` below).

mod explore;
mod guard;
mod room;
mod show;
mod world;

use std::collections::{BTreeMap, BTreeSet};
use std::process::ExitCode;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use axum::body::Body;
use explore::{Gap, Scenario, Violation};
use world::{send, Baseline, Op, Who, World};

const KNOWN: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/known-findings.txt");

fn title(key: &str) -> &'static str {
    match key.split('|').next().unwrap_or("") {
        "P1" => "write/delete isolation (one member's token changed another member's data)",
        "P2" => "read isolation (a response carried another member's data or token)",
        "P3" => "revocation (an old token still worked after rotate/delete/re-seed had completed)",
        "P4" => "global disk quota exceeded",
        "P5" => "per-member item/prompt limit exceeded",
        "P6" => "orphan or dangling upload files",
        "P6dir" => "leftover submissions/<memberId> directory for a deleted member",
        "P7" => "disk and memory disagree",
        "P8" => "invite table integrity",
        "GG" => "GM guard / dual-port bypass",
        "RM1" => "live room: seat/connection ownership is not a bijection (duplicate or stale owner)",
        "RM2" => "live room: wrong seat owner (e.g. an old socket's disconnect unseated a reclaimed seat)",
        "RM3" => "live room: connection table disagrees with open sockets",
        "RM4" => "live room: superseded/kicked socket not told and closed, or kicked without cause",
        "RM5" => "live room: snapshot disagrees with seat ownership",
        "RM6" => "live room (#131): a guest-listener phone took a held seat without its device key, or was refused one it may take",
        "RM7" => "live room (#131): a socket admitted under a rotated-out join code got into the room, or a current one was refused",
        "SH1" => "live show: illegal phase/step state, malformed snapshot, or a server panic",
        "SH2" => "live show: a /ws/room frame changed the phase, step, version, round or scores (only the GM may)",
        "SH3" => "live show: an answer key or host cue reached a public frame before the reveal",
        "SH4" => "live show: answers/scores lost on reclaim or disconnect, regressed, or attributed to a non-seat",
        "SH5" => "live show: a host transition did not send the GM fresh cues, or full-state frames left out of rev order",
        "SH6" => "live show: version regressed, a start/reset did not bump it, or a stale/double-clicked command moved the show",
        "SH7" => "live show: a frame from a superseded/kicked socket changed the room (seat claim, answer, co-op)",
        "SH8" => "live show: a reveal's points differ from the scoreboard delta, or a replayed round reused its roundId",
        "SH9" => "live show: a reveal's seatPicks differ from the recorded answers, or changed after the reveal",
        "SH10" => "live show: the round timer fired stale or paused, skipped its all-in beat, or moved an untimed step",
        "SH11" => "live show: livePicks outside an open Hot Seat vote, phones handed different Act 4 states, a squad waiting on a gone phone (or nobody dealt), a dropped phone charged a miss, or an auto-advance/launch misfired",
        "SH13" => "live show: a squad press broke the sync window (a late action counted, an on-time one was lost, a window that never closed, a refused press that changed the board, or tasksDone/tasksMissed out of step with the board)",
        "SH14" => "live show: Mission Control's tank filled while a seat that never played in a successful squad was in play, or broke its tank rules (target shrank, a miss moved fuel, a full tank still waits on someone, the tank state moved back, left its state machine, or moved fuel/target outside filling)",
        "SH15" => "live show: a DER-76/77 Family Feud board leaked an unflipped tile, broke its strike/bank/team rules, let a non-rep (or the author) buzz, a swap rewrote the board, or its reveal paid other than bank x scale to the winning team once",
        "SH16" => "live show: a DER-77 Personal Jeopardy clue leaked its answer or subject, a non-rep, stale-tagged or room buzz moved the board or scores, the board left the explorer's model, or its reveal paid other than each team's total once",
        "SH17" => "live show: a Finish the Sentence round named an author or votes before the reveal, counted a self-vote, skipped or reversed a stage, told the wrong phone it wrote an entry, or paid other than +200 per vote and +300 for the crown once",
        "SH18" => "live show: an Act 5 Goal Bingo card was spotlighted before its Goal Count Guess played, Next reached the Finale past an unplayed guess, or a card's owner answered their own guess",
        "SH12" => "live show: a D-27 Feud round leaked picks/author/counts while open, or its reveal mis-tallied, short-changed a tied #1, or re-paid a replay",
        _ => "other",
    }
}

/// One interleaving scenario: its violations and notes, or a harness error.
type ScenarioResult = Result<(Vec<Violation>, Vec<String>), String>;

struct Found {
    count: usize,
    first_idx: usize,
    trace: Vec<String>,
    detail: String,
}

/// The G1 placement relies on the victim reaching `authorize()`'s lock before
/// the interloper is queued and on FIFO hand-off. Witness it with the public
/// rate limiter: capacity 1, so a probe queued second can see that the victim
/// already spent its token inside `authorize()` while still unfinished.
fn self_check_g1(base: &Baseline) -> Result<(), String> {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        let mut l = world::limits(base.quota);
        l.rate_capacity = 1.0;
        let w = World::new(base, l);
        let gate = w.state.store.lock().await;
        let p = w.prepare(Op::CreatePrompt(Who::A));
        let router = w.router(&p);
        let body = Body::from(p.body.clone());
        let req = p.into_request(body);
        let hv = tokio::spawn(async move { send(router, req).await });
        for _ in 0..64 {
            tokio::task::yield_now().await;
        }
        let state = w.state.clone();
        let a = w.fx(Who::A).id.clone();
        let hp = tokio::spawn(async move {
            let _g = state.store.lock().await;
            !state.limiter.try_acquire(&a)
        });
        for _ in 0..64 {
            tokio::task::yield_now().await;
        }
        drop(gate);
        let victim_spent = hp.await.map_err(|e| e.to_string())?;
        let (s, _) = hv.await.map_err(|e| e.to_string())?;
        if !victim_spent || s != 200 {
            return Err(format!(
                "lock-gap scheduling not achieved (victim spent rate token before probe: {victim_spent}, victim status {s}); \
                 authorize() may no longer be the first critical section, or tokio's Mutex hand-off changed"
            ));
        }
        Ok(())
    })
}

const MODES: [&str; 5] = ["all", "interleavings", "gm-guard", "room", "show"];

const USAGE: &str = "Usage: blind-drop-explorer [options]

Bounded-exhaustive exploration of the real crates/server handlers. A pass covers
only the bounds below; the last stdout line is RESULT: PASS or RESULT: FAIL.

Options:
  --mode MODE         all | interleavings | gm-guard | room | show (default all)
  --depth N           interleaving depth: every op sequence up to N (default 2)
  --room-depth N      live-room op sequence length (default depth + 3)
  --show-seqs N       live-show sequences to explore (default 50000)
  --show-len N        ops per live-show sequence (default 24)
  --threads N         worker threads (default: available cores)
  --write-baseline    rewrite known-findings.txt with this run's finding keys
  -h, --help          print this help and exit
";

/// A parsed command line. `threads: None` means one per available core.
#[derive(Debug, PartialEq)]
struct Cli {
    mode: String,
    depth: usize,
    room_depth: usize,
    show_seqs: usize,
    show_len: usize,
    threads: Option<usize>,
    write_baseline: bool,
}

#[derive(Debug, PartialEq)]
enum Command {
    Run(Cli),
    Help,
}

/// Parses the explorer's arguments. Unknown options, unknown modes and
/// unparsable numbers are errors, so a typo never runs (and passes) a smaller
/// exploration than the one asked for.
fn parse_cli(args: &[String]) -> Result<Command, String> {
    let mut mode = "all".to_string();
    let (mut depth, mut room_depth, mut show_seqs, mut show_len, mut threads) = (2, None, 50_000, 24, None);
    let mut write_baseline = false;
    let mut it = args.iter();
    while let Some(a) = it.next() {
        let mut value = |name: &str| it.next().cloned().ok_or_else(|| format!("{name} needs a value"));
        let mut number = |name: &str| -> Result<usize, String> {
            let v = value(name)?;
            v.parse().map_err(|_| format!("{name} needs a non-negative whole number, got {v:?}"))
        };
        match a.as_str() {
            "-h" | "--help" => return Ok(Command::Help),
            "--mode" => {
                mode = value("--mode")?;
                if !MODES.contains(&mode.as_str()) {
                    return Err(format!("unknown --mode {mode:?} (expected one of {})", MODES.join(", ")));
                }
            }
            "--depth" => depth = number("--depth")?,
            "--room-depth" => room_depth = Some(number("--room-depth")?),
            "--show-seqs" => show_seqs = number("--show-seqs")?,
            "--show-len" => show_len = number("--show-len")?,
            "--threads" => threads = Some(number("--threads")?),
            "--write-baseline" => write_baseline = true,
            other => return Err(format!("unknown argument {other:?}")),
        }
    }
    let room_depth = room_depth.unwrap_or(depth + 3);
    Ok(Command::Run(Cli { mode, depth, room_depth, show_seqs, show_len, threads, write_baseline }))
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cli = match parse_cli(&args) {
        Ok(Command::Run(cli)) => cli,
        Ok(Command::Help) => {
            print!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        Err(e) => {
            eprintln!("blind-drop-explorer: {e}

{USAGE}");
            return ExitCode::from(2);
        }
    };
    let Cli { mode, depth, room_depth, show_seqs, show_len, threads, write_baseline } = cli;
    let threads = threads.unwrap_or_else(|| std::thread::available_parallelism().map_or(4, |n| n.get()));

    let t0 = Instant::now();
    eprintln!("phase baseline start");
    let base = world::build_baseline();
    eprintln!("phase baseline done ({:.1}s)", t0.elapsed().as_secs_f64());
    let mut self_fail: Vec<String> = Vec::new();
    let mut found: BTreeMap<String, Found> = BTreeMap::new();
    let mut summary = Vec::new();

    if mode == "all" || mode == "interleavings" {
        eprintln!("phase interleavings start");
        if let Err(e) = self_check_g1(&base) {
            self_fail.push(e);
        }
        let scs = explore::scenarios(depth);
        let next = AtomicUsize::new(0);
        let results: Mutex<Vec<(usize, ScenarioResult)>> = Mutex::new(Vec::new());
        std::thread::scope(|s| {
            for _ in 0..threads {
                s.spawn(|| {
                    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
                    loop {
                        let i = next.fetch_add(1, Ordering::SeqCst);
                        let Some(sc) = scs.get(i) else { break };
                        let r = rt.block_on(async {
                            let w = World::new(&base, world::limits(base.quota));
                            let pre = explore::pre(&w).await;
                            let outs = explore::execute(&w, sc).await?;
                            let mut v = explore::check(&w, sc, &pre, &outs).await;
                            // Positive control: each legitimate victim works alone, so
                            // a "pass" never means "every request was rejected".
                            // (Cross-member victims are judged by P1/P2, not here.)
                            if sc.gap == Gap::Alone {
                                let cross = matches!(sc.victim, Op::GetMediaFile(_, Who::B) | Op::DeleteMedia(_, Who::B) | Op::DeletePrompt(_, Who::B) | Op::ClearSurvey(_, Who::B));
                                let st = outs[0].status;
                                if !cross && !(200..300).contains(&st) {
                                    v.push(Violation {
                                        key: format!("SELF|{}@alone|-", sc.victim.kind()),
                                        detail: format!("positive control: {:?} alone returned {st} (expected 2xx)", sc.victim),
                                    });
                                }
                            }
                            Ok((v, explore::trace(sc, &outs)))
                        });
                        results.lock().unwrap().push((i, r));
                    }
                });
            }
        });
        let mut results = results.into_inner().unwrap();
        results.sort_by_key(|(i, _)| *i);
        let (mut n1, mut n2, mut n0) = (0, 0, 0);
        for sc in &scs {
            match sc.gap {
                Gap::Alone => n0 += 1,
                Gap::G1 => n1 += 1,
                Gap::G2 => n2 += 1,
            }
        }
        for (i, r) in results {
            match r {
                Err(e) => self_fail.push(format!("scenario #{i} {:?}: {e}", describe(&scs[i]))),
                Ok((vs, trace)) => {
                    for v in vs {
                        if v.key.starts_with("SELF|") {
                            self_fail.push(v.detail);
                            continue;
                        }
                        let f = found.entry(v.key.clone()).or_insert(Found { count: 0, first_idx: usize::MAX, trace: vec![], detail: String::new() });
                        f.count += 1;
                        if i < f.first_idx {
                            f.first_idx = i;
                            f.trace = trace.clone();
                            f.detail = v.detail.clone();
                        }
                    }
                }
            }
        }
        summary.push(format!(
            "interleavings: {} scenarios on the real handlers ({n0} alone, {n1} lock-gap G1, {n2} upload body-window G2 with every op sequence up to depth {depth} over {} ops)",
            scs.len(),
            Op::alphabet().len()
        ));
    }

    if mode == "all" || mode == "gm-guard" {
        eprintln!("phase gm-guard start ({:.1}s)", t0.elapsed().as_secs_f64());
        let (sent, vs, sf) = guard::run(&base);
        self_fail.extend(sf);
        for (i, v) in vs.into_iter().enumerate() {
            let f = found.entry(v.key.clone()).or_insert(Found { count: 0, first_idx: usize::MAX, trace: vec![], detail: String::new() });
            f.count += 1;
            if i < f.first_idx {
                f.first_idx = i;
                f.detail = v.detail.clone();
                f.trace = vec![format!("1. {}", v.detail)];
            }
        }
        summary.push(format!(
            "gm-guard: {sent} requests ({} GM routes incl. /api/gm/bingo*, /api/gm/spice, /api/gm/forms-csv/*, /api/gm/room-code*, /api/gm/feud-boards*, /api/gm/sentence-starters* and the GM pages x path spellings x {} listener/proxy contexts, + the canonical path with the right room join code; canonical path 404 on the guest/submit listener)",
            guard::route_count(&base),
            guard::contexts().len()
        ));
    }

    if mode == "all" || mode == "gm-guard" || mode == "room" {
        eprintln!("phase room-guard start ({:.1}s)", t0.elapsed().as_secs_f64());
        let (sent, vs, sf) = room::run_guard(&base);
        self_fail.extend(sf);
        for (i, v) in vs.into_iter().enumerate() {
            let f = found.entry(v.key.clone()).or_insert(Found { count: 0, first_idx: usize::MAX, trace: vec![], detail: String::new() });
            f.count += 1;
            if i < f.first_idx {
                f.first_idx = i;
                f.detail = v.detail.clone();
                f.trace = vec![format!("1. {}", v.detail)];
            }
        }
        summary.push(format!(
            "room-guard: {sent} requests ({} live-room routes [/api/room/info, /ws/room, /ws/gm] with WebSocket upgrade headers x path spellings x no/wrong/right room join code x {} listener/proxy contexts)",
            room::ROOM_ROUTES.len(),
            guard::contexts().len()
        ));
    }

    if mode == "all" || mode == "room" {
        eprintln!("phase room-ownership start ({:.1}s)", t0.elapsed().as_secs_f64());
        let (n, fs, sf) = room::run_ownership(&base, room_depth, threads);
        self_fail.extend(sf);
        for rf in fs {
            let f = found.entry(rf.violation.key.clone()).or_insert(Found { count: 0, first_idx: usize::MAX, trace: vec![], detail: String::new() });
            f.count += 1;
            if rf.idx < f.first_idx {
                f.first_idx = rf.idx;
                f.detail = rf.violation.detail;
                f.trace = rf.trace;
            }
        }
        summary.push(format!(
            "room-ownership: {n} op sequences on the real lobby engine (every sequence of {room_depth} ops over {} ops on 3 sockets + GM, checked after every step and after teardown)",
            room::ROp::alphabet().len()
        ));
    }

    if mode == "all" || mode == "show" {
        eprintln!("phase show start ({:.1}s)", t0.elapsed().as_secs_f64());
        let (n, fs, sf) = show::run(&base, show_seqs, show_len, threads);
        self_fail.extend(sf);
        for sfd in fs {
            let f = found.entry(sfd.violation.key.clone()).or_insert(Found { count: 0, first_idx: usize::MAX, trace: vec![], detail: String::new() });
            f.count += 1;
            if sfd.idx < f.first_idx {
                f.first_idx = sfd.idx;
                f.detail = sfd.violation.detail;
                f.trace = sfd.trace;
            }
        }
        summary.push(format!(
            "show: {n} seeded op sequences x {show_len} ops ({} ops) on the real show engine via lobby::handle_text (alphabet of {} GM / player / reclaim / disconnect / forged-GM-frame ops on 3 sockets + GM, checked after every op)",
            n * show_len,
            show::SOp::alphabet().len()
        ));
        summary.push(format!("show coverage: {}", show::coverage()));
    }

    // Compare with the reviewed baseline of known, reported findings.
    eprintln!("phase exploration done ({:.1}s)", t0.elapsed().as_secs_f64());
    let known_text = std::fs::read_to_string(KNOWN).unwrap_or_default();
    let known: BTreeSet<String> = known_text
        .lines()
        .map(|l| l.split('#').next().unwrap().trim().to_string())
        .filter(|l| !l.is_empty())
        .filter(|k| match mode.as_str() {
            "gm-guard" => k.starts_with("GG|"),
            "room" => k.starts_with("RM") || k.contains("/room") || k.contains("/ws/"),
            "show" => k.starts_with("SH"),
            "interleavings" => !k.starts_with("GG|") && !k.starts_with("RM") && !k.starts_with("SH"),
            _ => true,
        })
        .filter(|k| depth >= 2 || !k.contains("@seq"))
        .collect();
    let keys: BTreeSet<String> = found.keys().cloned().collect();
    let new: Vec<&String> = keys.difference(&known).collect();
    let fixed: Vec<&String> = known.difference(&keys).collect();

    println!("== Rewind Rumble blind-drop explorer ==");
    for s in &summary {
        println!("{s}");
    }
    println!("elapsed: {:.1}s", t0.elapsed().as_secs_f64());
    println!();

    if !self_fail.is_empty() {
        println!("HARNESS SELF-CHECK FAILED ({}) - the exploration itself is not trustworthy until this is fixed:", self_fail.len());
        for s in self_fail.iter().take(20) {
            println!("  - {s}");
        }
        println!();
    }
    let print = |k: &String| {
        let f = &found[k];
        println!("  [{k}]  {}  - {} scenario(s)", title(k), f.count);
        println!("    shortest counterexample:");
        for l in &f.trace {
            println!("      {l}");
        }
        println!("    violated: {}", f.detail);
    };
    if !new.is_empty() {
        println!("NEW VIOLATIONS ({}) - not in known-findings.txt:", new.len());
        for k in &new {
            print(k);
        }
        println!();
    }
    let still: Vec<&String> = keys.intersection(&known).collect();
    if !still.is_empty() {
        println!("KNOWN FINDINGS STILL PRESENT ({}) - real bugs reported at the sync commit, not yet fixed:", still.len());
        for k in &still {
            print(k);
        }
        println!();
    }
    if !fixed.is_empty() {
        println!("KNOWN FINDINGS NO LONGER REPRODUCING ({}) - if a fix landed, delete these lines from known-findings.txt:", fixed.len());
        for k in &fixed {
            println!("  [{k}]");
        }
        println!();
    }

    if write_baseline {
        let body: String = keys.iter().map(|k| format!("{k}\n")).collect();
        std::fs::write(KNOWN, body).expect("write baseline");
        println!("wrote {} keys to {KNOWN} - add a comment to each before committing.", keys.len());
    }

    if !self_fail.is_empty() || !new.is_empty() || !fixed.is_empty() {
        println!("RESULT: FAIL");
        ExitCode::FAILURE
    } else if !still.is_empty() {
        println!("RESULT: PASS (no new violations; {} known finding(s) still open)", still.len());
        ExitCode::SUCCESS
    } else {
        println!("RESULT: PASS (no violations)");
        ExitCode::SUCCESS
    }
}

fn describe(sc: &Scenario) -> String {
    format!("{} @{} with {:?}", sc.victim.kind(), sc.gap.label(), sc.interlopers.iter().map(|o| format!("{o:?}")).collect::<Vec<_>>())
}

#[cfg(test)]
mod cli_tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<Command, String> {
        parse_cli(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn help_prints_usage_instead_of_exploring() {
        assert_eq!(parse(&["--help"]), Ok(Command::Help));
        assert_eq!(parse(&["-h"]), Ok(Command::Help));
        assert_eq!(parse(&["--help", "--mode", "help-probe"]), Ok(Command::Help));
        assert!(USAGE.contains("--mode") && USAGE.contains("--depth") && USAGE.contains("--show-seqs"));
    }

    #[test]
    fn unknown_modes_and_arguments_are_rejected_not_explored() {
        assert!(parse(&["--mode", "help-probe"]).unwrap_err().contains("unknown --mode"));
        assert!(parse(&["--mdoe", "show"]).unwrap_err().contains("unknown argument"));
        assert!(parse(&["--depth"]).unwrap_err().contains("needs a value"));
        assert!(parse(&["--depth", "two"]).unwrap_err().contains("whole number"));
    }

    #[test]
    fn documented_invocations_still_parse_with_their_defaults() {
        let Ok(Command::Run(all)) = parse(&[]) else { panic!("no args runs everything") };
        assert_eq!((all.mode.as_str(), all.depth, all.room_depth, all.show_seqs, all.show_len), ("all", 2, 5, 50_000, 24));
        let Ok(Command::Run(c)) = parse(&["--mode", "show", "--show-seqs", "10000", "--depth", "1", "--threads", "3"]) else { panic!() };
        assert_eq!((c.mode.as_str(), c.show_seqs, c.depth, c.room_depth, c.threads), ("show", 10_000, 1, 4, Some(3)));
        for mode in MODES {
            assert!(matches!(parse(&["--mode", mode]), Ok(Command::Run(_))), "{mode}");
        }
    }
}
