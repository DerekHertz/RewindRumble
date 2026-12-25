//! The explorer's properties: the ONE list of property IDs. A finding key
//! starts with its property's ID (`SH3|...`). `--list-properties` prints this
//! table; docs must not restate it. A new property is a new row here, and a
//! duplicate ID fails the build (`UNIQUE` below).

pub struct Property {
    pub id: &'static str,
    /// One line: what a finding under this ID means.
    pub fails_when: &'static str,
}

pub const PROPERTIES: &[Property] = &[
    Property { id: "P1", fails_when: "write/delete isolation (one member's token changed another member's data)" },
    Property { id: "P2", fails_when: "read isolation (a response carried another member's data or token)" },
    Property { id: "P3", fails_when: "revocation (an old token still worked after rotate/delete/re-seed had completed)" },
    Property { id: "P4", fails_when: "global disk quota exceeded" },
    Property { id: "P5", fails_when: "per-member item/prompt limit exceeded" },
    Property { id: "P6", fails_when: "orphan or dangling upload files" },
    Property { id: "P6dir", fails_when: "leftover submissions/<memberId> directory for a deleted member" },
    Property { id: "P7", fails_when: "disk and memory disagree" },
    Property { id: "P8", fails_when: "invite table integrity" },
    Property { id: "GG", fails_when: "GM guard / dual-port bypass (a guest-listener or tunnel request reached a GM handler or page, or a room route admitted a missing/wrong join code)" },
    Property { id: "RM1", fails_when: "live room: seat/connection ownership is not a bijection (duplicate or stale owner)" },
    Property { id: "RM2", fails_when: "live room: wrong seat owner (e.g. an old socket's disconnect unseated a reclaimed seat)" },
    Property { id: "RM3", fails_when: "live room: connection table disagrees with open sockets" },
    Property { id: "RM4", fails_when: "live room: superseded/kicked socket not told and closed, or kicked without cause" },
    Property { id: "RM5", fails_when: "live room: snapshot disagrees with seat ownership" },
    Property { id: "RM6", fails_when: "live room (#131): a guest-listener phone took a held seat without its device key, or was refused one it may take" },
    Property { id: "RM7", fails_when: "live room (#131): a socket admitted under a rotated-out join code got into the room, or a current one was refused" },
    Property { id: "SH1", fails_when: "live show: illegal phase/step state, malformed snapshot, or a server panic" },
    Property { id: "SH2", fails_when: "live show: a /ws/room frame changed the phase, step, version, round or scores (only the GM may)" },
    Property { id: "SH3", fails_when: "live show: an answer key or host cue reached a public frame before the reveal" },
    Property { id: "SH4", fails_when: "live show: answers/scores lost on reclaim or disconnect, regressed, or attributed to a non-seat" },
    Property { id: "SH5", fails_when: "live show: a host transition did not send the GM fresh cues, or full-state frames left out of rev order" },
    Property { id: "SH6", fails_when: "live show: version regressed, a start/reset did not bump it, or a stale/double-clicked command moved the show" },
    Property { id: "SH7", fails_when: "live show: a frame from a superseded/kicked socket changed the room (seat claim, answer, co-op)" },
    Property { id: "SH8", fails_when: "live show: a reveal's points differ from the scoreboard delta, or a replayed round reused its roundId" },
    Property { id: "SH9", fails_when: "live show: a reveal's seatPicks differ from the recorded answers, or changed after the reveal" },
    Property { id: "SH10", fails_when: "live show: the round timer fired stale or paused, skipped its all-in beat, or moved an untimed step" },
    Property { id: "SH11", fails_when: "live show: livePicks outside an open Hot Seat vote, phones handed different Act 4 states, a squad waiting on a gone phone (or nobody dealt), a dropped phone charged a miss, or an auto-advance/launch misfired" },
    Property { id: "SH12", fails_when: "live show: a D-27 Feud round leaked picks/author/counts while open, or its reveal mis-tallied, short-changed a tied #1, or re-paid a replay" },
    Property { id: "SH13", fails_when: "live show: a squad press broke the sync window (a late action counted, an on-time one was lost, a window that never closed, a refused press that changed the board, or tasksDone/tasksMissed out of step with the board)" },
    Property { id: "SH14", fails_when: "live show: Mission Control's tank filled while a seat that never played in a successful squad was in play, or broke its tank rules (target shrank, a miss moved fuel, a full tank still waits on someone, the tank state moved back, left its state machine, or moved fuel/target outside filling)" },
    Property { id: "SH15", fails_when: "live show: a Family Feud board leaked an unflipped tile, broke its strike/bank/team rules, let a non-rep buzz, let a rep swap change anything else, or paid the winning team wrongly" },
    Property { id: "SH16", fails_when: "live show: Personal Jeopardy leaked a clue's answer or subject, told the wrong sockets who the subject is, mishandled an eligible, stale, cooling or tried buzzer or signed scores, broke the pick/judge/rebound/skip/back model, or paid twice" },
    Property { id: "SH17", fails_when: "live show: a Finish the Sentence or PhotoMeme round named an author or votes before the reveal, counted a self-vote, skipped or reversed a stage, told the wrong phone it wrote an entry, or paid other than +200 per vote and +300 for the crown once" },
    Property { id: "SH18", fails_when: "live show: an Act 5 Goal Bingo card was spotlighted before its Goal Count Guess played, Next reached the Finale past an unplayed guess, or a card's owner answered their own guess" },
];

const fn same(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}

const fn unique(ps: &[Property]) -> bool {
    let mut i = 0;
    while i < ps.len() {
        let mut j = i + 1;
        while j < ps.len() {
            if same(ps[i].id, ps[j].id) {
                return false;
            }
            j += 1;
        }
        i += 1;
    }
    true
}

/// Two properties sharing an ID is a compile error.
const UNIQUE: () = assert!(unique(PROPERTIES), "duplicate property ID in verification/blind-drop-explorer/src/props.rs PROPERTIES: pick the next free ID (`blind-drop-explorer --list-properties`)");
const _: () = UNIQUE;

/// The explorer mode(s) that check a property, from its ID's prefix.
pub fn modes(id: &str) -> &'static str {
    if id == "GG" {
        "gm-guard, room"
    } else if id.starts_with("RM") {
        "room"
    } else if id.starts_with("SH") {
        "show"
    } else {
        "interleavings"
    }
}

/// The finding title for a key (`SH3|...`), or "other".
pub fn title(key: &str) -> &'static str {
    let id = key.split('|').next().unwrap_or("");
    PROPERTIES.iter().find(|p| p.id == id).map_or("other", |p| p.fails_when)
}

/// The table `--list-properties` prints.
pub fn table() -> String {
    let mut s = String::from("| ID | Mode | Fails when |\n| --- | --- | --- |\n");
    for p in PROPERTIES {
        s.push_str(&format!("| {} | {} | {} |\n", p.id, modes(p.id), p.fails_when));
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every `.rs` file under src/ except this one (its table is the registry).
    fn sources() -> Vec<(String, String)> {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
        let mut out: Vec<(String, String)> = std::fs::read_dir(dir)
            .expect("read src/")
            .map(|e| e.expect("src/ entry").path())
            .filter(|p| p.extension().is_some_and(|x| x == "rs") && p.file_name().is_some_and(|n| n != "props.rs"))
            .map(|p| (p.file_name().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(&p).expect("read source")))
            .collect();
        out.sort();
        assert!(out.iter().any(|(f, _)| f == "main.rs"), "src/ scan found no main.rs; did the crate move?");
        out
    }

    /// Every `"<ID>"`, `"<ID>|` or `"<ID>:` literal in the explorer's sources
    /// whose ID looks like a property (P<n>[dir], GG, RM<n>, SH<n>).
    fn used_ids() -> Vec<(String, String)> {
        let mut out = Vec::new();
        for (file, src) in sources() {
            let src = src.as_str();
            let b = src.as_bytes();
            for (i, _) in src.match_indices('"') {
                let rest = &b[i + 1..];
                let upper = rest.iter().take_while(|c| c.is_ascii_uppercase()).count();
                let digits = rest[upper..].iter().take_while(|c| c.is_ascii_digit()).count();
                let lower = rest[upper + digits..].iter().take_while(|c| c.is_ascii_lowercase()).count();
                let end = upper + digits + lower;
                let id = &src[i + 1..i + 1 + end];
                let prop = matches!((&id[..upper], digits), ("P", 1..) | ("RM", 1..) | ("SH", 1..) | ("GG", 0));
                if prop && matches!(rest.get(end), Some(b'"' | b'|' | b':')) {
                    out.push((id.to_string(), file.clone()));
                }
            }
        }
        out
    }

    #[test]
    fn ids_are_unique() {
        let mut seen = std::collections::BTreeSet::new();
        for p in PROPERTIES {
            assert!(seen.insert(p.id), "property ID {} appears twice in src/props.rs PROPERTIES; run `blind-drop-explorer --list-properties` and pick a free ID", p.id);
        }
    }

    #[test]
    fn every_checked_id_is_registered_and_every_registered_id_is_checked() {
        let used = used_ids();
        for (id, file) in &used {
            assert!(PROPERTIES.iter().any(|p| p.id == id), "src/{file} reports property {id}, which src/props.rs PROPERTIES does not register");
        }
        for p in PROPERTIES {
            assert!(used.iter().any(|(id, _)| id == p.id), "src/props.rs registers {} but no explorer source reports it", p.id);
        }
    }
}
