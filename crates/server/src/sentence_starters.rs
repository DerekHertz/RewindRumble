//! DER-79 "Finish the Sentence…" starters: a built-in deck (Cozy and
//! Unhinged), the GM's edits and additions, and starters players pitch from
//! `/submit`. Persisted in `sentence-starters.json` (missing file = built-ins
//! only), exactly like the Family Feud boards: built-ins are never stored
//! whole, an edit or a toggle is saved as an override with the built-in's id.

use serde::{Deserialize, Serialize};

use crate::error::{ApiError, ApiResult};
use crate::feud::one_line;
use crate::model::SpiceLevel;

pub const SENTENCE_STARTERS_FILE: &str = "sentence-starters.json";
pub const MIN_STARTER_CHARS: usize = 10;
pub const MAX_STARTER_CHARS: usize = 140;
/// GM-made plus player-pitched starters kept on disk.
pub const MAX_CUSTOM_STARTERS: usize = 80;
pub const MAX_STARTERS_PER_MEMBER: usize = 5;
/// "Finish the Sentence…" rounds one show plays (Act 3).
pub const MAX_SHOW_STARTERS: usize = 3;
/// The blank the TV draws as an underline.
pub const BLANK: &str = "____";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StarterSource {
    Builtin,
    Gm,
    Player,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentenceStarter {
    pub id: String,
    pub text: String,
    pub source: StarterSource,
    /// Built-ins: the deck it plays in. `None`: any spice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spice: Option<SpiceLevel>,
    /// Player pitches: who wrote it ("Submitted by …" on the TV).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_member_id: Option<String>,
    /// In the show. Player pitches start `false` until the GM approves them.
    #[serde(default)]
    pub approved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

/// `sentence-starters.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentenceStarterBook {
    /// GM-made and player-pitched starters, oldest first.
    #[serde(default)]
    pub starters: Vec<SentenceStarter>,
    /// Edited or toggled built-ins (same id as the built-in).
    #[serde(default)]
    pub builtin_overrides: Vec<SentenceStarter>,
    /// DER-181: the built-in demo starters may play. Off, the show uses only
    /// GM and player starters. Files from before the switch read as on.
    #[serde(default = "default_true")]
    pub include_builtins: bool,
}

fn default_true() -> bool {
    true
}

// Not derived: a derived `Default` would turn the built-ins off.
impl Default for SentenceStarterBook {
    fn default() -> Self {
        Self { starters: Vec::new(), builtin_overrides: Vec::new(), include_builtins: true }
    }
}

const UNHINGED: [&str; 6] = [
    "I knew 2026 was cooked when ____",
    "My 2026 toxic trait was ____",
    "Never trust someone who keeps ____ in their nightstand",
    "I knew the family trip was doomed when ____",
    "The real reason I left the group chat: ____",
    "Grandma would disown me if she found out I ____",
];

const COZY: [&str; 6] = [
    "The best thing I ate all year was ____",
    "This family's secret superpower is ____",
    "If our family had a reality show, it would be called ____",
    "The holiday tradition we should start next year: ____",
    "My most-used emoji in the family chat is ____",
    "The pet in this family secretly thinks ____",
];

/// The built-in deck, Unhinged first.
pub fn builtin_starters() -> Vec<SentenceStarter> {
    let deck = |spice: SpiceLevel, tag: &str, list: &[&str]| -> Vec<SentenceStarter> {
        list.iter()
            .enumerate()
            .map(|(i, text)| SentenceStarter {
                id: format!("builtin-{tag}-{}", i + 1),
                text: (*text).into(),
                source: StarterSource::Builtin,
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

impl SentenceStarterBook {
    /// Every starter the GM can see: built-ins (with any override applied),
    /// then GM-made and player-pitched starters.
    pub fn all(&self) -> Vec<SentenceStarter> {
        let mut out: Vec<SentenceStarter> = builtin_starters()
            .into_iter()
            .map(|b| match self.builtin_overrides.iter().find(|o| o.id == b.id) {
                Some(o) => SentenceStarter { source: StarterSource::Builtin, spice: b.spice, author_member_id: None, ..o.clone() },
                None => b,
            })
            .collect();
        out.extend(self.starters.iter().cloned());
        out
    }

    /// What one show plays: approved player pitches, then approved GM
    /// starters, then (unless switched off) approved built-ins of the show's spice; at most
    /// [`MAX_SHOW_STARTERS`], each normalized ([`playable_starter`]).
    pub fn show_starters(&self, spice: SpiceLevel) -> Vec<SentenceStarter> {
        let rank = |s: &SentenceStarter| match s.source {
            StarterSource::Player => 0,
            StarterSource::Gm => 1,
            StarterSource::Builtin => 2,
        };
        let mut picks: Vec<SentenceStarter> = self
            .all()
            .into_iter()
            .filter(|s| s.approved && (s.source != StarterSource::Builtin || (self.include_builtins && s.spice.is_none_or(|x| x == spice))))
            .filter_map(|s| playable_starter(&s.text).map(|text| SentenceStarter { text, ..s }))
            .collect();
        picks.sort_by_key(rank);
        picks.truncate(MAX_SHOW_STARTERS);
        picks
    }

    pub fn is_builtin(id: &str) -> bool {
        builtin_starters().iter().any(|s| s.id == id)
    }

    pub fn pitches_by(&self, member_id: &str) -> usize {
        self.starters.iter().filter(|s| s.author_member_id.as_deref() == Some(member_id)).count()
    }

    pub fn mine(&self, member_id: &str) -> Vec<SentenceStarter> {
        self.starters.iter().filter(|s| s.author_member_id.as_deref() == Some(member_id)).cloned().collect()
    }
}

/// A starter as [`validate_starter`] normalizes it, or `None` when a
/// hand-edited file holds one the show can't play. A saved starter of 136–140
/// typed characters is over the limit once its " ____" is appended, so that
/// blank doesn't count here.
pub fn playable_starter(text: &str) -> Option<String> {
    validate_starter(text).ok().or_else(|| {
        let typed = text.strip_suffix(BLANK)?.strip_suffix(' ').filter(|s| !s.contains(BLANK))?;
        validate_starter(typed).ok()
    })
}

/// One line, 10–140 characters as typed. A starter without a `____` blank
/// gets " ____" appended (past the 140 if need be), so the TV always shows
/// where the ending goes.
pub fn validate_starter(text: &str) -> ApiResult<String> {
    let mut t = one_line(text);
    let typed = t.chars().count();
    if !t.contains(BLANK) {
        t.push(' ');
        t.push_str(BLANK);
    }
    if !(MIN_STARTER_CHARS..=MAX_STARTER_CHARS).contains(&typed) {
        return Err(ApiError::bad_request(
            "invalid_sentence_starter",
            format!("A sentence starter is {MIN_STARTER_CHARS}–{MAX_STARTER_CHARS} characters"),
        ));
    }
    Ok(t)
}

/// `POST /api/gm/sentence-starters` and `POST|PUT /api/submit/{token}/sentence-starters[/{id}]`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StarterRequest {
    pub text: String,
}

/// `PUT /api/gm/sentence-starters/{id}`: any field left out is kept.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateStarterRequest {
    pub text: Option<String>,
    pub approved: Option<bool>,
}

/// A starter as GM Studio lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StarterView {
    #[serde(flatten)]
    pub starter: SentenceStarter,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author_name: Option<String>,
    /// A built-in the GM edited or toggled (DELETE restores the original).
    pub edited: bool,
}

/// `PUT /api/gm/sentence-starters/builtins`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BuiltinsToggleRequest {
    pub include_builtins: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartersResponse {
    /// Every starter, the built-ins too while they are switched off.
    pub starters: Vec<StarterView>,
    pub include_builtins: bool,
}

impl SentenceStarterBook {
    pub fn views(&self, name_of: impl Fn(&str) -> Option<String>) -> StartersResponse {
        StartersResponse {
            starters: self
                .all()
                .into_iter()
                .map(|s| StarterView {
                    author_name: s.author_member_id.as_deref().and_then(&name_of),
                    edited: s.source == StarterSource::Builtin && self.builtin_overrides.iter().any(|o| o.id == s.id),
                    starter: s,
                })
                .collect(),
            include_builtins: self.include_builtins,
        }
    }
}

// ---------------------------------------------------------------------------
// GM routes (`/api/gm/sentence-starters`, GM listener only)
// ---------------------------------------------------------------------------

use axum::extract::{Path, State};
use axum::Json;

use crate::error::ApiJson;
use crate::store::Store;
use crate::AppState;

fn gm_views(store: &Store) -> StartersResponse {
    store.sentence_starters.views(|id| store.member(id).map(|m| m.name.clone()))
}

/// `GET /api/gm/sentence-starters`: every starter (built-ins, GM, pitches).
pub async fn list_handler(State(state): State<AppState>) -> Json<StartersResponse> {
    Json(gm_views(&*state.store.lock().await))
}

/// `POST /api/gm/sentence-starters`: a new GM starter, approved (in the show).
pub async fn create_handler(State(state): State<AppState>, ApiJson(req): ApiJson<StarterRequest>) -> ApiResult<Json<StartersResponse>> {
    let text = validate_starter(&req.text)?;
    let mut store = state.store.lock().await;
    if store.sentence_starters.starters.len() >= MAX_CUSTOM_STARTERS {
        return Err(ApiError::conflict("sentence_starter_limit", format!("At most {MAX_CUSTOM_STARTERS} custom starters")));
    }
    let mut book = store.sentence_starters.clone();
    book.starters.push(SentenceStarter {
        id: format!("gm-{}", uuid::Uuid::new_v4()),
        text,
        source: StarterSource::Gm,
        spice: None,
        author_member_id: None,
        approved: true,
        updated_at: Some(crate::model::now_iso()),
    });
    store.replace_sentence_starters(book)?;
    Ok(Json(gm_views(&store)))
}

/// `PUT /api/gm/sentence-starters/{id}`: edit the text and/or approve or
/// pull any starter (a built-in is saved as an override).
pub async fn update_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
    ApiJson(req): ApiJson<UpdateStarterRequest>,
) -> ApiResult<Json<StartersResponse>> {
    let text = req.text.as_deref().map(validate_starter).transpose()?;
    let mut store = state.store.lock().await;
    let mut book = store.sentence_starters.clone();
    let current = book.all().into_iter().find(|s| s.id == id).ok_or_else(ApiError::not_found)?;
    let next = SentenceStarter {
        text: text.unwrap_or_else(|| current.text.clone()),
        approved: req.approved.unwrap_or(current.approved),
        updated_at: Some(crate::model::now_iso()),
        ..current
    };
    if next.source == StarterSource::Builtin {
        book.builtin_overrides.retain(|o| o.id != id);
        book.builtin_overrides.push(next);
    } else if let Some(slot) = book.starters.iter_mut().find(|s| s.id == id) {
        *slot = next;
    }
    store.replace_sentence_starters(book)?;
    Ok(Json(gm_views(&store)))
}

/// `PUT /api/gm/sentence-starters/builtins`: switch every built-in demo starter on or
/// off at once. The GM's edits to single built-ins are kept.
pub async fn builtins_handler(State(state): State<AppState>, ApiJson(req): ApiJson<BuiltinsToggleRequest>) -> ApiResult<Json<StartersResponse>> {
    let mut store = state.store.lock().await;
    let mut book = store.sentence_starters.clone();
    book.include_builtins = req.include_builtins;
    store.replace_sentence_starters(book)?;
    Ok(Json(gm_views(&store)))
}

/// `DELETE /api/gm/sentence-starters/{id}`: removes a GM starter or pitch;
/// on a built-in, drops the GM's edits (back to the original, in the show).
pub async fn delete_handler(State(state): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<StartersResponse>> {
    let mut store = state.store.lock().await;
    let mut book = store.sentence_starters.clone();
    let before = (book.starters.len(), book.builtin_overrides.len());
    book.starters.retain(|s| s.id != id);
    book.builtin_overrides.retain(|s| s.id != id);
    if (book.starters.len(), book.builtin_overrides.len()) == before {
        if SentenceStarterBook::is_builtin(&id) {
            return Ok(Json(gm_views(&store)));
        }
        return Err(ApiError::not_found());
    }
    store.replace_sentence_starters(book)?;
    Ok(Json(gm_views(&store)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn pitch(id: &str, text: &str, author: &str, approved: bool) -> SentenceStarter {
        SentenceStarter {
            id: id.into(),
            text: text.into(),
            source: StarterSource::Player,
            spice: None,
            author_member_id: Some(author.into()),
            approved,
            updated_at: None,
        }
    }

    #[test]
    fn builtins_are_valid_unique_and_six_per_spice() {
        let all = builtin_starters();
        for spice in [SpiceLevel::Cozy, SpiceLevel::Unhinged] {
            assert_eq!(all.iter().filter(|s| s.spice == Some(spice)).count(), 6, "{spice:?}");
        }
        for s in &all {
            assert_eq!(validate_starter(&s.text).ok().as_deref(), Some(s.text.as_str()), "{}", s.id);
            assert!(s.text.contains(BLANK), "{} has no blank", s.id);
        }
        let ids: HashSet<&str> = all.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids.len(), all.len());
    }

    #[test]
    fn validation_trims_to_one_line_and_bounds_the_length() {
        assert_eq!(validate_starter("  My 2026\nwas ____  ").ok().as_deref(), Some("My 2026 was ____"));
        assert!(validate_starter("too short").is_err(), "9 chars");
        let blanked = |n: usize| format!("{}{BLANK}", "x".repeat(n));
        assert!(validate_starter(&blanked(MAX_STARTER_CHARS - 3)).is_err());
        assert!(validate_starter(&blanked(MAX_STARTER_CHARS - 4)).is_ok());
        assert!(validate_starter("\n\t   \u{7}").is_err());
    }

    #[test]
    fn a_starter_without_a_blank_gets_one_appended() {
        assert_eq!(validate_starter("This sentence is already complete.").ok().as_deref(), Some("This sentence is already complete. ____"));
        assert_eq!(validate_starter("Mid ____ blank stays").ok().as_deref(), Some("Mid ____ blank stays"));
        assert_eq!(playable_starter("A hand-edited starter").as_deref(), Some("A hand-edited starter ____"), "the show never plays one without a blank");
        // The limit is on what was typed; the appended " ____" may go past it,
        // so an approved 136-character starter from an older pack still plays.
        let long = "x".repeat(MAX_STARTER_CHARS - 4);
        assert_eq!(playable_starter(&long), Some(format!("{long} ____")));
        assert!(validate_starter(&"x".repeat(MAX_STARTER_CHARS)).is_ok());
        assert!(validate_starter(&"x".repeat(MAX_STARTER_CHARS + 1)).is_err());
    }

    #[test]
    fn show_starters_prefer_player_then_gm_then_spice_builtins() {
        let mut book = SentenceStarterBook::default();
        let cozy = book.show_starters(SpiceLevel::Cozy);
        assert_eq!(cozy.len(), MAX_SHOW_STARTERS);
        assert!(cozy.iter().all(|s| s.spice == Some(SpiceLevel::Cozy)));
        book.starters.push(pitch("p1", "Never trust a cousin who ____", "m1", false));
        assert!(book.show_starters(SpiceLevel::Unhinged).iter().all(|s| s.id != "p1"), "unapproved pitch played");
        book.starters[0].approved = true;
        book.starters.push(SentenceStarter { id: "g1".into(), source: StarterSource::Gm, author_member_id: None, ..book.starters[0].clone() });
        let ids: Vec<String> = book.show_starters(SpiceLevel::Unhinged).into_iter().map(|s| s.id).collect();
        assert_eq!(ids, ["p1", "g1", "builtin-unhinged-1"]);
        // A disabled built-in is skipped; a hand-edited junk starter never plays.
        book.starters.clear();
        book.builtin_overrides.push(SentenceStarter { approved: false, ..builtin_starters()[0].clone() });
        book.starters.push(pitch("junk", "short", "m1", true));
        let ids: Vec<String> = book.show_starters(SpiceLevel::Unhinged).into_iter().map(|s| s.id).collect();
        assert_eq!(ids, ["builtin-unhinged-2", "builtin-unhinged-3", "builtin-unhinged-4"]);
    }

    #[test]
    fn switched_off_builtins_never_play_but_stay_listed() {
        assert!(SentenceStarterBook::default().include_builtins);
        let old: SentenceStarterBook = serde_json::from_str(r#"{"starters":[],"builtinOverrides":[]}"#).unwrap();
        assert!(old.include_builtins, "a file from before the switch keeps the built-ins");
        let mut book = SentenceStarterBook { include_builtins: false, ..Default::default() };
        for spice in [SpiceLevel::Cozy, SpiceLevel::Unhinged] {
            assert!(book.show_starters(spice).is_empty(), "{spice:?}");
        }
        book.starters.push(SentenceStarter { id: "g1".into(), source: StarterSource::Gm, spice: None, ..builtin_starters()[0].clone() });
        let ids = |b: &SentenceStarterBook| b.show_starters(SpiceLevel::Cozy).into_iter().map(|x| x.id).collect::<Vec<_>>();
        assert_eq!(ids(&book), ["g1"]);
        let views = book.views(|_| None);
        assert_eq!((views.include_builtins, views.starters.len()), (false, builtin_starters().len() + 1));
        let back: SentenceStarterBook = serde_json::from_value(serde_json::to_value(&book).unwrap()).unwrap();
        assert_eq!(back, book, "the switch is saved");
        book.include_builtins = true;
        assert!(ids(&book).len() > 1, "back on");
    }

    #[test]
    fn a_saved_starter_past_the_limit_by_its_own_blank_still_plays() {
        for typed in [136, MAX_STARTER_CHARS] {
            let saved = validate_starter(&"x".repeat(typed)).unwrap();
            assert_eq!(saved.chars().count(), typed + 5);
            assert_eq!(playable_starter(&saved).as_deref(), Some(saved.as_str()));
            let book = SentenceStarterBook { starters: vec![pitch("long", &saved, "m1", true)], include_builtins: false, ..Default::default() };
            let show = book.show_starters(SpiceLevel::Cozy);
            assert_eq!(show.iter().map(|s| s.text.as_str()).collect::<Vec<_>>(), [saved.as_str()]);
            // The show deck normalizes the picks a second time.
            assert_eq!(playable_starter(&show[0].text).as_deref(), Some(saved.as_str()));
        }
        assert_eq!(playable_starter(&"x".repeat(141)), None);
        assert_eq!(playable_starter(&format!("{} {BLANK}", "x".repeat(141))), None);
        let two_blanks = format!("{BLANK}{} {BLANK}", "x".repeat(136));
        assert_eq!(two_blanks.chars().count(), 145);
        assert_eq!(playable_starter(&two_blanks), None);
    }

    #[test]
    fn a_missing_book_reads_as_default_and_counts_pitches() {
        let book: SentenceStarterBook = serde_json::from_str("{}").unwrap();
        assert_eq!(book, SentenceStarterBook::default());
        let mut book = book;
        book.starters.push(pitch("a", "My 2026 toxic trait was ____", "ann", false));
        book.starters.push(pitch("b", "My 2026 toxic trait was ____", "bob", false));
        assert_eq!(book.pitches_by("ann"), 1);
        assert_eq!(book.mine("bob").len(), 1);
        let json = serde_json::to_value(&book).unwrap();
        assert_eq!(json["starters"][0]["source"], "player");
        assert_eq!(json["starters"][0]["authorMemberId"], "ann");
    }
}
