//! DER-76 Family Feud boards: a built-in deck of ranked survey boards (Cozy
//! and Unhinged), the GM's edits and additions, and boards players pitch from
//! `/submit`. Persisted in `feud-boards.json` (missing file = built-ins only).
//!
//! A board is a prompt plus 3–6 ranked answers whose points sum to exactly
//! 100. Built-ins are never stored whole: an edit or a toggle is saved as an
//! override with the built-in's id, and deleting the override restores it.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::error::{ApiError, ApiResult};
use crate::feud::one_line;
use crate::model::SpiceLevel;

pub const FEUD_BOARDS_FILE: &str = "feud-boards.json";
pub const MIN_BOARD_ANSWERS: usize = 3;
pub const MAX_BOARD_ANSWERS: usize = 6;
pub const MIN_PITCH_ANSWERS: usize = 3;
pub const MAX_PITCH_ANSWERS: usize = 5;
pub const BOARD_POINTS_TOTAL: u32 = 100;
pub const MAX_BOARD_PROMPT_CHARS: usize = 200;
pub const MAX_BOARD_ANSWER_CHARS: usize = 60;
/// GM-made plus player-pitched boards kept on disk.
pub const MAX_CUSTOM_BOARDS: usize = 80;
pub const MAX_PITCHES_PER_MEMBER: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeudBoardSource {
    Builtin,
    Gm,
    Player,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeudBoardAnswer {
    pub label: String,
    pub points: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeudBoard {
    pub id: String,
    pub prompt: String,
    /// Ranked, highest points first; points sum to [`BOARD_POINTS_TOTAL`].
    pub answers: Vec<FeudBoardAnswer>,
    pub source: FeudBoardSource,
    /// Built-ins: the deck it plays in. `None`: any spice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spice: Option<SpiceLevel>,
    /// Player pitches: who wrote it (their buzzer is locked on this board).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_member_id: Option<String>,
    /// In the show. Player pitches start `false` until the GM approves them.
    #[serde(default)]
    pub approved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

/// `feud-boards.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeudBoardBook {
    /// GM-made and player-pitched boards, oldest first.
    #[serde(default)]
    pub boards: Vec<FeudBoard>,
    /// Edited or toggled built-ins (same id as the built-in).
    #[serde(default)]
    pub builtin_overrides: Vec<FeudBoard>,
    /// DER-181: the built-in demo boards may play. Off, the show uses only
    /// GM and player boards. Files from before the switch read as on.
    #[serde(default = "default_true")]
    pub include_builtins: bool,
}

fn default_true() -> bool {
    true
}

// Not derived: a derived `Default` would turn the built-ins off.
impl Default for FeudBoardBook {
    fn default() -> Self {
        Self { boards: Vec::new(), builtin_overrides: Vec::new(), include_builtins: true }
    }
}

/// One built-in board: prompt and `(answer, points)` best first.
type Builtin = (&'static str, &'static [(&'static str, u32)]);

const UNHINGED: [Builtin; 7] = [
    (
        "Name something you can say at holiday dinner AND in the bedroom",
        &[("Is it in yet?", 30), ("That's so big!", 24), ("I'm so full", 18), ("Slow down!", 12), ("Pass it to me", 9), ("Ow, it's hot!", 7)],
    ),
    (
        "Name something a cat does that would be creepy if your roommate did it",
        &[
            ("Stares at you while you sleep", 34),
            ("Brings you a dead animal", 24),
            ("Watches you in the bathroom", 18),
            ("Knocks your stuff off the table", 12),
            ("Licks themselves in public", 8),
            ("Sits on your face at 4am", 4),
        ],
    ),
    (
        "Name something that gets harder the longer you wait",
        &[
            ("Holding your pee", 31),
            ("Getting out of bed", 22),
            ("Saying sorry", 17),
            ("Leftover rice", 13),
            ("Going back to the gym", 10),
            ("Calling your mom back", 7),
        ],
    ),
    (
        "Name a reason someone screams \"OH GOD\" in the bathroom",
        &[
            ("No toilet paper", 33),
            ("A spider!", 21),
            ("Looked in the mirror", 16),
            ("Taco Bell regret", 14),
            ("The water's freezing", 10),
            ("Someone walked in", 6),
        ],
    ),
    (
        "Name something you'd hate for your parents to find in your nightstand",
        &[("A \"massager\"", 27), ("Fuzzy handcuffs", 22), ("Condoms", 20), ("A weed pen", 15), ("Your diary", 10), ("Their missing credit card", 6)],
    ),
    (
        "Name something you definitely shouldn't lick, even for $100",
        &[
            ("A gas station toilet", 35),
            ("A subway pole", 22),
            ("A 9-volt battery", 15),
            ("Your uncle's foot", 13),
            ("A frozen flagpole", 9),
            ("The dog's butt", 6),
        ],
    ),
    (
        "Name something that's embarrassing to get caught doing alone in your car",
        &[
            ("Singing at full volume", 36),
            ("Picking your nose", 25),
            ("Crying", 16),
            ("Practicing an argument", 12),
            ("Eating a whole pizza", 7),
            ("Talking to yourself", 4),
        ],
    ),
];

const COZY: [Builtin; 6] = [
    (
        "Name something you'll find on every Thanksgiving table",
        &[("Turkey", 38), ("Mashed potatoes", 22), ("Stuffing", 16), ("Cranberry sauce", 12), ("Pie", 8), ("Rolls", 4)],
    ),
    (
        "Name something Grandma always says",
        &[
            ("You've gotten so tall!", 31),
            ("Are you eating enough?", 25),
            ("Put a sweater on", 18),
            ("When are you getting married?", 13),
            ("Back in my day…", 8),
            ("Take some leftovers", 5),
        ],
    ),
    (
        "Name a reason the family group chat blows up",
        &[
            ("A baby announcement", 30),
            ("Pet photos", 23),
            ("Holiday plans", 18),
            ("Someone's birthday", 14),
            ("A terrible pun", 9),
            ("Grandpa discovers emojis", 6),
        ],
    ),
    (
        "Name something people do on a snow day",
        &[("Build a snowman", 34), ("Drink hot cocoa", 24), ("Go sledding", 18), ("Snowball fight", 12), ("Watch movies", 8), ("Shovel the driveway", 4)],
    ),
    (
        "Name something you pack for a family road trip",
        &[("Snacks", 37), ("A pillow", 20), ("Phone charger", 16), ("A playlist", 12), ("Car games", 9), ("A barf bag", 6)],
    ),
    (
        "Name something that's always missing when you need it",
        &[("The TV remote", 33), ("Car keys", 26), ("Phone charger", 17), ("Scissors", 11), ("A matching sock", 8), ("Tape", 5)],
    ),
];

/// The built-in deck, Unhinged first.
pub fn builtin_boards() -> Vec<FeudBoard> {
    let deck = |spice: SpiceLevel, tag: &str, list: &[Builtin]| -> Vec<FeudBoard> {
        list.iter()
            .enumerate()
            .map(|(i, (prompt, answers))| FeudBoard {
                id: format!("builtin-{tag}-{}", i + 1),
                prompt: (*prompt).into(),
                answers: answers.iter().map(|(l, p)| FeudBoardAnswer { label: (*l).into(), points: *p }).collect(),
                source: FeudBoardSource::Builtin,
                spice: Some(spice),
                author_member_id: None,
                approved: true,
                updated_at: None,
            })
            .collect()
    };
    let mut all = deck(SpiceLevel::Unhinged, "unhinged", &UNHINGED);
    all.extend(deck(SpiceLevel::Cozy, "cozy", &COZY));
    all
}

impl FeudBoardBook {
    /// Every board the GM can see: built-ins (with any override applied),
    /// then GM-made and player-pitched boards.
    pub fn all(&self) -> Vec<FeudBoard> {
        let mut out: Vec<FeudBoard> = builtin_boards()
            .into_iter()
            .map(|b| match self.builtin_overrides.iter().find(|o| o.id == b.id) {
                Some(o) => FeudBoard { source: FeudBoardSource::Builtin, spice: b.spice, author_member_id: None, ..o.clone() },
                None => b,
            })
            .collect();
        out.extend(self.boards.iter().cloned());
        out
    }

    /// What one show plays: approved player pitches, then approved GM boards,
    /// then (unless switched off) approved built-ins of the show's spice.
    pub fn show_boards(&self, spice: SpiceLevel) -> Vec<FeudBoard> {
        let all: Vec<FeudBoard> = self.all().into_iter().filter(|b| b.approved && board_is_playable(b)).collect();
        let rank = |b: &FeudBoard| match b.source {
            FeudBoardSource::Player => 0,
            FeudBoardSource::Gm => 1,
            FeudBoardSource::Builtin => 2,
        };
        let mut picks: Vec<FeudBoard> = all.into_iter().filter(|b| b.source != FeudBoardSource::Builtin || (self.include_builtins && b.spice.is_none_or(|s| s == spice))).collect();
        picks.sort_by_key(rank);
        picks
    }

    pub fn is_builtin(id: &str) -> bool {
        builtin_boards().iter().any(|b| b.id == id)
    }

    pub fn pitches_by(&self, member_id: &str) -> usize {
        self.boards.iter().filter(|b| b.author_member_id.as_deref() == Some(member_id)).count()
    }
}

/// A stored board the engine can play (a hand-edited file may hold junk).
/// The exact create / edit rules ([`validate_board`]): a
/// 1–200 character prompt, 3–6 unique 1–60 character answers worth 1–100
/// points each and exactly 100 in all. A hand-edited `feud-boards.json` with
/// oversized points never reaches the show.
pub fn board_is_playable(b: &FeudBoard) -> bool {
    playable_board(b).is_some()
}

/// The board as [`validate_board`] normalizes it (one-line
/// prompt, trimmed answers, ranked), or `None` when it can't be played. The
/// show deck is built from these values, never the raw stored strings.
pub fn playable_board(b: &FeudBoard) -> Option<(String, Vec<FeudBoardAnswer>)> {
    validate_board(&b.prompt, &b.answers).ok()
}

fn bad(msg: impl Into<String>) -> ApiError {
    ApiError::bad_request("invalid_feud_board", msg)
}

fn clean_prompt(prompt: &str) -> ApiResult<String> {
    let p = one_line(prompt);
    if p.is_empty() || p.chars().count() > MAX_BOARD_PROMPT_CHARS {
        return Err(bad(format!("The prompt must be 1–{MAX_BOARD_PROMPT_CHARS} characters")));
    }
    Ok(p)
}

fn clean_labels<'a>(labels: impl Iterator<Item = &'a str>) -> ApiResult<Vec<String>> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (i, l) in labels.enumerate() {
        let t = one_line(l);
        if t.is_empty() || t.chars().count() > MAX_BOARD_ANSWER_CHARS {
            return Err(bad(format!("Answer {} must be 1–{MAX_BOARD_ANSWER_CHARS} characters", i + 1)));
        }
        if !seen.insert(t.to_lowercase()) {
            return Err(bad(format!("Answer {} is a duplicate", i + 1)));
        }
        out.push(t);
    }
    Ok(out)
}

/// A GM-edited board: 3–6 unique answers, each 1–100 points, summing to
/// exactly 100. Returned ranked (highest points first, ties keep their order).
pub fn validate_board(prompt: &str, answers: &[FeudBoardAnswer]) -> ApiResult<(String, Vec<FeudBoardAnswer>)> {
    let prompt = clean_prompt(prompt)?;
    if !(MIN_BOARD_ANSWERS..=MAX_BOARD_ANSWERS).contains(&answers.len()) {
        return Err(bad(format!("A board needs {MIN_BOARD_ANSWERS}–{MAX_BOARD_ANSWERS} answers")));
    }
    let labels = clean_labels(answers.iter().map(|a| a.label.as_str()))?;
    if answers.iter().any(|a| a.points == 0 || a.points > BOARD_POINTS_TOTAL) {
        return Err(bad("Every answer is worth 1–100 points"));
    }
    let total: u32 = answers.iter().map(|a| a.points).sum();
    if total != BOARD_POINTS_TOTAL {
        return Err(bad(format!("Points must add up to {BOARD_POINTS_TOTAL} (now {total})")));
    }
    let mut ranked: Vec<FeudBoardAnswer> = labels.into_iter().zip(answers).map(|(label, a)| FeudBoardAnswer { label, points: a.points }).collect();
    ranked.sort_by(|a, b| b.points.cmp(&a.points));
    Ok((prompt, ranked))
}

/// Points a pitched board's ranked answers get (the GM can retune them).
pub fn pitch_points(n: usize) -> &'static [u32] {
    match n {
        3 => &[50, 30, 20],
        4 => &[40, 30, 20, 10],
        _ => &[35, 25, 20, 12, 8],
    }
}

/// A player's pitch: a prompt and 3–5 answers, best first.
pub fn validate_pitch(prompt: &str, answers: &[String]) -> ApiResult<(String, Vec<FeudBoardAnswer>)> {
    let prompt = clean_prompt(prompt)?;
    if !(MIN_PITCH_ANSWERS..=MAX_PITCH_ANSWERS).contains(&answers.len()) {
        return Err(bad(format!("Pitch {MIN_PITCH_ANSWERS}–{MAX_PITCH_ANSWERS} answers")));
    }
    let labels = clean_labels(answers.iter().map(String::as_str))?;
    let points = pitch_points(labels.len());
    Ok((prompt, labels.into_iter().zip(points).map(|(label, p)| FeudBoardAnswer { label, points: *p }).collect()))
}

/// `POST /api/gm/feud-boards`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateFeudBoardRequest {
    pub prompt: String,
    pub answers: Vec<FeudBoardAnswer>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppendFeudAnswerRequest {
    pub label: String,
    pub points: u32,
}

/// `PUT /api/gm/feud-boards/{id}`: any field left out is kept.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateFeudBoardRequest {
    pub prompt: Option<String>,
    pub answers: Option<Vec<FeudBoardAnswer>>,
    pub approved: Option<bool>,
}

/// `POST|PUT /api/submit/{token}/feud-boards[/{id}]`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PitchFeudBoardRequest {
    pub prompt: String,
    pub answers: Vec<String>,
}

/// A board as GM Studio lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeudBoardView {
    #[serde(flatten)]
    pub board: FeudBoard,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author_name: Option<String>,
    /// A built-in the GM edited or toggled (DELETE restores the original).
    pub edited: bool,
}

/// `PUT /api/gm/feud-boards/builtins`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BuiltinsToggleRequest {
    pub include_builtins: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeudBoardsResponse {
    /// Every board, the built-ins too while they are switched off.
    pub boards: Vec<FeudBoardView>,
    pub include_builtins: bool,
}

impl FeudBoardBook {
    pub fn views(&self, name_of: impl Fn(&str) -> Option<String>) -> FeudBoardsResponse {
        FeudBoardsResponse {
            boards: self
                .all()
                .into_iter()
                .map(|b| FeudBoardView {
                    author_name: b.author_member_id.as_deref().and_then(&name_of),
                    edited: b.source == FeudBoardSource::Builtin && self.builtin_overrides.iter().any(|o| o.id == b.id),
                    board: b,
                })
                .collect(),
            include_builtins: self.include_builtins,
        }
    }
}

// ---------------------------------------------------------------------------
// GM routes (`/api/gm/feud-boards`, GM listener only)
// ---------------------------------------------------------------------------

use axum::extract::{Path, State};
use axum::Json;

use crate::error::ApiJson;
use crate::store::Store;
use crate::AppState;

fn gm_views(store: &Store) -> FeudBoardsResponse {
    store.feud_boards.views(|id| store.member(id).map(|m| m.name.clone()))
}

/// `GET /api/gm/feud-boards`: every board (built-ins, GM boards, pitches).
pub async fn list_handler(State(state): State<AppState>) -> Json<FeudBoardsResponse> {
    Json(gm_views(&*state.store.lock().await))
}

/// `POST /api/gm/feud-boards`: a new GM board, approved (in the show).
pub async fn create_handler(State(state): State<AppState>, ApiJson(req): ApiJson<CreateFeudBoardRequest>) -> ApiResult<Json<FeudBoardsResponse>> {
    let (prompt, answers) = validate_board(&req.prompt, &req.answers)?;
    let mut store = state.store.lock().await;
    if store.feud_boards.boards.len() >= MAX_CUSTOM_BOARDS {
        return Err(ApiError::conflict("feud_board_limit", format!("At most {MAX_CUSTOM_BOARDS} custom boards")));
    }
    let mut book = store.feud_boards.clone();
    book.boards.push(FeudBoard {
        id: format!("gm-{}", uuid::Uuid::new_v4()),
        prompt,
        answers,
        source: FeudBoardSource::Gm,
        spice: None,
        author_member_id: None,
        approved: true,
        updated_at: Some(crate::model::now_iso()),
    });
    store.replace_feud_boards(book)?;
    Ok(Json(gm_views(&store)))
}

/// `PUT /api/gm/feud-boards/{id}`: edit the prompt/answers/points and/or
/// approve or pull any board (a built-in is saved as an override).
pub async fn update_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
    ApiJson(req): ApiJson<UpdateFeudBoardRequest>,
) -> ApiResult<Json<FeudBoardsResponse>> {
    let mut store = state.store.lock().await;
    let current = store.feud_boards.all().into_iter().find(|b| b.id == id).ok_or_else(ApiError::not_found)?;
    let (prompt, answers) = match (&req.prompt, &req.answers) {
        (None, None) => (current.prompt.clone(), current.answers.clone()),
        (p, a) => validate_board(p.as_deref().unwrap_or(&current.prompt), a.as_deref().unwrap_or(&current.answers))?,
    };
    let next = FeudBoard {
        prompt,
        answers,
        approved: req.approved.unwrap_or(current.approved),
        updated_at: Some(crate::model::now_iso()),
        ..current
    };
    save_board(&mut store, next)
}

/// Read, transfer points and persist under one lock so independent GMs
/// cannot both confirm edits derived from the same stale answer list.
pub async fn append_answer_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
    ApiJson(req): ApiJson<AppendFeudAnswerRequest>,
) -> ApiResult<Json<FeudBoardsResponse>> {
    let mut store = state.store.lock().await;
    let mut board = store.feud_boards.all().into_iter().find(|b| b.id == id).ok_or_else(ApiError::not_found)?;
    clean_labels(board.answers.iter().map(|a| a.label.as_str()).chain(std::iter::once(req.label.as_str())))?;
    if board.answers.len() >= MAX_BOARD_ANSWERS {
        return Err(ApiError::bad_request("board_full", "This board is full. Choose another board."));
    }
    let slack: u32 = board.answers.iter().map(|a| a.points.saturating_sub(1)).fold(0, u32::saturating_add);
    if req.points == 0 || req.points > slack || req.points > BOARD_POINTS_TOTAL {
        return Err(ApiError::bad_request("insufficient_points", format!("Choose 1 to {slack} points for the new answer.")));
    }
    for _ in 0..req.points {
        // Take one point at a time, preferring the first row on ties.
        let donor = board.answers.iter_mut().rev().max_by_key(|a| a.points).ok_or_else(|| bad("No answers to draw from"))?;
        donor.points -= 1;
    }
    board.answers.push(FeudBoardAnswer { label: req.label, points: req.points });
    (_, board.answers) = validate_board(&board.prompt, &board.answers)?;
    board.updated_at = Some(crate::model::now_iso());
    save_board(&mut store, board)
}

fn save_board(store: &mut Store, next: FeudBoard) -> ApiResult<Json<FeudBoardsResponse>> {
    let mut book = store.feud_boards.clone();
    if next.source == FeudBoardSource::Builtin {
        book.builtin_overrides.retain(|o| o.id != next.id);
        book.builtin_overrides.push(next);
    } else if let Some(slot) = book.boards.iter_mut().find(|b| b.id == next.id) {
        *slot = next;
    }
    store.replace_feud_boards(book)?;
    Ok(Json(gm_views(store)))
}

/// `PUT /api/gm/feud-boards/builtins`: switch every built-in demo board on or
/// off at once. The GM's edits to single built-ins are kept.
pub async fn builtins_handler(State(state): State<AppState>, ApiJson(req): ApiJson<BuiltinsToggleRequest>) -> ApiResult<Json<FeudBoardsResponse>> {
    let mut store = state.store.lock().await;
    let mut book = store.feud_boards.clone();
    book.include_builtins = req.include_builtins;
    store.replace_feud_boards(book)?;
    Ok(Json(gm_views(&store)))
}

/// `DELETE /api/gm/feud-boards/{id}`: removes a GM board or pitch; on a
/// built-in, drops the GM's edits (back to the original, in the show).
pub async fn delete_handler(State(state): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<FeudBoardsResponse>> {
    let mut store = state.store.lock().await;
    let mut book = store.feud_boards.clone();
    let before = (book.boards.len(), book.builtin_overrides.len());
    book.boards.retain(|b| b.id != id);
    book.builtin_overrides.retain(|b| b.id != id);
    if (book.boards.len(), book.builtin_overrides.len()) == before {
        if FeudBoardBook::is_builtin(&id) {
            return Ok(Json(gm_views(&store)));
        }
        return Err(ApiError::not_found());
    }
    store.replace_feud_boards(book)?;
    Ok(Json(gm_views(&store)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtins_are_valid_ranked_and_sum_to_100() {
        let all = builtin_boards();
        for spice in [SpiceLevel::Cozy, SpiceLevel::Unhinged] {
            assert!(all.iter().filter(|b| b.spice == Some(spice)).count() >= 6, "{spice:?} deck too small");
        }
        for b in &all {
            let (_, ranked) = validate_board(&b.prompt, &b.answers).unwrap_or_else(|e| panic!("{}: {e:?}", b.id));
            assert_eq!(ranked, b.answers, "{} is not ranked", b.id);
            assert!((5..=6).contains(&b.answers.len()));
        }
        let ids: HashSet<&str> = all.iter().map(|b| b.id.as_str()).collect();
        assert_eq!(ids.len(), all.len());
    }

    #[test]
    fn show_boards_prefer_player_then_gm_then_spice_builtins() {
        let mut book = FeudBoardBook::default();
        assert!(book.show_boards(SpiceLevel::Cozy).iter().all(|b| b.spice == Some(SpiceLevel::Cozy)));
        let builtins = builtin_boards().iter().filter(|b| b.spice == Some(SpiceLevel::Unhinged)).count();
        assert_eq!(book.show_boards(SpiceLevel::Unhinged).len(), builtins);
        let (prompt, answers) = validate_pitch("Name a thing", &["A".into(), "B".into(), "C".into()]).unwrap();
        book.boards.push(FeudBoard {
            id: "p1".into(),
            prompt: prompt.clone(),
            answers: answers.clone(),
            source: FeudBoardSource::Player,
            spice: None,
            author_member_id: Some("m1".into()),
            approved: false,
            updated_at: None,
        });
        assert!(book.show_boards(SpiceLevel::Unhinged).iter().all(|b| b.id != "p1"), "unapproved pitch played");
        book.boards[0].approved = true;
        book.boards.push(FeudBoard { id: "g1".into(), source: FeudBoardSource::Gm, author_member_id: None, approved: true, ..book.boards[0].clone() });
        let ids: Vec<String> = book.show_boards(SpiceLevel::Unhinged).into_iter().map(|b| b.id).collect();
        assert_eq!(ids.len(), builtins + 2);
        assert_eq!(ids[..3], ["p1", "g1", "builtin-unhinged-1"]);
        // Check that a disabled built-in is skipped.
        book.boards.retain(|b| b.id != "g1");
        book.builtin_overrides.push(FeudBoard { approved: false, ..builtin_boards()[0].clone() });
        let ids: Vec<String> = book.show_boards(SpiceLevel::Unhinged).into_iter().map(|b| b.id).collect();
        assert_eq!(ids.len(), builtins);
        assert_eq!(ids[..3], ["p1", "builtin-unhinged-2", "builtin-unhinged-3"]);
    }

    #[test]
    fn switched_off_builtins_never_play_but_stay_listed() {
        assert!(FeudBoardBook::default().include_builtins);
        let old: FeudBoardBook = serde_json::from_str(r#"{"boards":[],"builtinOverrides":[]}"#).unwrap();
        assert!(old.include_builtins, "a file from before the switch keeps the built-ins");
        let mut book = FeudBoardBook { include_builtins: false, ..Default::default() };
        for spice in [SpiceLevel::Cozy, SpiceLevel::Unhinged] {
            assert!(book.show_boards(spice).is_empty(), "{spice:?}");
        }
        book.boards.push(FeudBoard { id: "g1".into(), source: FeudBoardSource::Gm, spice: None, ..builtin_boards()[0].clone() });
        let ids = |b: &FeudBoardBook| b.show_boards(SpiceLevel::Cozy).into_iter().map(|x| x.id).collect::<Vec<_>>();
        assert_eq!(ids(&book), ["g1"]);
        let views = book.views(|_| None);
        assert_eq!((views.include_builtins, views.boards.len()), (false, builtin_boards().len() + 1));
        let back: FeudBoardBook = serde_json::from_value(serde_json::to_value(&book).unwrap()).unwrap();
        assert_eq!(back, book, "the switch is saved");
        book.include_builtins = true;
        assert!(ids(&book).len() > 1, "back on");
    }

    #[test]
    fn validation_rejects_bad_boards_and_ranks_good_ones() {
        let a = |l: &str, p: u32| FeudBoardAnswer { label: l.into(), points: p };
        assert!(validate_board("Q", &[a("x", 50), a("y", 50)]).is_err(), "2 answers");
        assert!(validate_board("Q", &[a("x", 50), a("y", 30), a("z", 10)]).is_err(), "sums to 90");
        assert!(validate_board("Q", &[a("x", 50), a("X", 30), a("z", 20)]).is_err(), "duplicate");
        assert!(validate_board("  ", &[a("x", 50), a("y", 30), a("z", 20)]).is_err(), "empty prompt");
        assert!(validate_board("Q", &[a("x", 0), a("y", 80), a("z", 20)]).is_err(), "zero points");
        let (p, r) = validate_board(" Q\nline ", &[a("low", 20), a("high", 50), a("mid", 30)]).unwrap();
        assert_eq!(p, "Q line");
        assert_eq!(r.iter().map(|x| x.label.as_str()).collect::<Vec<_>>(), ["high", "mid", "low"]);
        for n in 3..=5 {
            let labels: Vec<String> = (0..n).map(|i| format!("a{i}")).collect();
            let (_, r) = validate_pitch("Q", &labels).unwrap();
            assert_eq!(r.iter().map(|x| x.points).sum::<u32>(), BOARD_POINTS_TOTAL);
        }
        assert!(validate_pitch("Q", &["a".into(), "b".into()]).is_err());
        assert!(validate_pitch("Q", &(0..6).map(|i| i.to_string()).collect::<Vec<_>>()).is_err());
    }

    /// A hand-edited `feud-boards.json` with oversized
    /// points (or any board the create / edit validator would refuse) is
    /// skipped when the show is built, and the next playable board takes its
    /// slot.
    #[test]
    fn hand_edited_oversized_boards_never_reach_the_show() {
        let a = |l: &str, p: u32| FeudBoardAnswer { label: l.into(), points: p };
        let board = |id: &str, answers: Vec<FeudBoardAnswer>| FeudBoard {
            id: id.into(),
            prompt: format!("Name something {id}"),
            answers,
            source: FeudBoardSource::Player,
            spice: None,
            author_member_id: Some("ann".into()),
            approved: true,
            updated_at: None,
        };
        let junk = [
            board("huge", vec![a("x", u32::MAX), a("y", u32::MAX), a("z", u32::MAX)]),
            board("over", vec![a("x", 90), a("y", 60), a("z", 50)]),
            board("one-big", vec![a("x", 4_000_000), a("y", 30), a("z", 20)]),
            board("under", vec![a("x", 50), a("y", 30), a("z", 10)]),
            board("zero", vec![a("x", 0), a("y", 80), a("z", 20)]),
            board("dupes", vec![a("x", 50), a("X", 30), a("z", 20)]),
            board("long", vec![a(&"w".repeat(MAX_BOARD_ANSWER_CHARS + 1), 50), a("y", 30), a("z", 20)]),
            board("two", vec![a("x", 60), a("y", 40)]),
        ];
        for b in &junk {
            assert!(!board_is_playable(b), "{} is playable", b.id);
        }
        let good = board("good", vec![a("x", 50), a("y", 30), a("z", 20)]);
        assert!(board_is_playable(&good));
        // The book: every junk board first, then the good one. The show plays the good pitch, then built-ins.
        let mut boards = junk.to_vec();
        boards.push(good);
        let book: FeudBoardBook = serde_json::from_value(serde_json::json!({ "boards": boards })).unwrap();
        let picks = book.show_boards(SpiceLevel::Unhinged);
        assert_eq!(picks.len(), 1 + builtin_boards().iter().filter(|b| b.spice == Some(SpiceLevel::Unhinged)).count());
        assert_eq!(picks[0].id, "good");
        assert!(picks.iter().all(|b| board_is_playable(b) && b.answers.iter().map(|x| x.points).sum::<u32>() == BOARD_POINTS_TOTAL));
        assert!(picks.iter().all(|b| !junk.iter().any(|j| j.id == b.id)), "a junk board reached the show");
    }

    #[test]
    fn a_missing_book_reads_as_default_and_round_trips() {
        let book: FeudBoardBook = serde_json::from_str("{}").unwrap();
        assert_eq!(book, FeudBoardBook::default());
        let json = serde_json::to_value(FeudBoardBook { boards: vec![builtin_boards()[0].clone()], ..Default::default() }).unwrap();
        assert!(json["boards"][0]["answers"][0]["points"].is_u64());
        assert_eq!(json["boards"][0]["source"], "builtin");
    }
}
