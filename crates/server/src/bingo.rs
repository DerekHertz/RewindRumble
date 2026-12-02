//! `/api/gm/bingo*` — per-person 5×5 "2026 Goal Bingo" cards.
//!
//! GM-only: merged into [`crate::gm::router`]'s guarded router by `gm_app`, never
//! mounted on the submit listener. Cards persist in `bingo.json` (atomic write);
//! proof photos live in `bingo-media/<memberId>/` and are served by the existing
//! `GET /api/gm/media/{id}/file` route. Mirrors `packages/protocol/src/bingo.ts`.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path as FsPath, PathBuf};

use axum::extract::{DefaultBodyLimit, Multipart, Path, State};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::error::{ApiError, ApiJson, ApiResult};
use crate::model::{now_iso, MemberRecord, OkResponse};
use crate::store::{is_safe_id, Store};
use crate::upload::{quota_exceeded, receive_file, scrub, UploadLimits, UploadPolicy};
use crate::{AppState, Limits};

pub const SIZE: usize = 5;
pub const CELL_COUNT: usize = SIZE * SIZE;
pub const MAX_TEXT_CHARS: usize = 400;
pub const MAX_TITLE_CHARS: usize = 120;
/// Directory (under the data dir) holding proof photos, one folder per member.
pub const MEDIA_DIR: &str = "bingo-media";
const MULTIPART_OVERHEAD: usize = 1024 * 1024;

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BingoCell {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub completed: bool,
    /// Always marked for lines; counted as completed only when `completed` too.
    #[serde(default, skip_serializing_if = "is_false")]
    pub free_space: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress_note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revised_from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_id: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub highlight: bool,
}

impl BingoCell {
    fn is_marked(&self) -> bool {
        self.completed || self.free_space
    }
}

/// Exactly 25 cells, row-major — a wrong-length body fails to parse.
pub type Cells = [BingoCell; CELL_COUNT];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BingoCard {
    pub member_id: String,
    pub title: String,
    pub cells: Cells,
    pub updated_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BingoLineKind {
    Row,
    Column,
    Diagonal,
    AntiDiagonal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BingoLine {
    pub kind: BingoLineKind,
    /// 0–4 for rows and columns; 0 for both diagonals.
    pub index: u8,
    pub cells: [u8; SIZE],
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BingoSummary {
    pub completed_count: u32,
    pub bingo_lines: Vec<BingoLine>,
    pub revised_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BingoFamilyTotals {
    pub total_completed: u32,
    pub total_bingos: u32,
    pub total_cards: u32,
    pub leader_member_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BingoBoardResponse {
    pub cards: BTreeMap<String, BingoCard>,
    pub summaries: BTreeMap<String, BingoSummary>,
    pub family_totals: BingoFamilyTotals,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveBingoCardResponse {
    pub card: BingoCard,
    pub summary: BingoSummary,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveBingoCardRequest {
    #[serde(default)]
    pub title: Option<String>,
    pub cells: Cells,
}

/// A scrubbed proof photo stored at `bingo-media/<memberId>/<fileName>`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BingoMediaRecord {
    pub id: String,
    pub member_id: String,
    /// UUID-based, never user-controlled.
    pub file_name: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub exif_stripped: bool,
    pub created_at: String,
}

/// Everything persisted in `bingo.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BingoBook {
    #[serde(default)]
    pub cards: BTreeMap<String, BingoCard>,
    #[serde(default)]
    pub media: BTreeMap<String, BingoMediaRecord>,
}

// ---------------------------------------------------------------------------
// Pure scoring
// ---------------------------------------------------------------------------

/// The 12 possible lines in reporting order: rows, columns, main diagonal, anti-diagonal.
pub fn all_lines() -> Vec<BingoLine> {
    let idx = |r: usize, c: usize| (r * SIZE + c) as u8;
    let mut lines = Vec::with_capacity(2 * SIZE + 2);
    for r in 0..SIZE {
        lines.push(BingoLine {
            kind: BingoLineKind::Row,
            index: r as u8,
            cells: std::array::from_fn(|c| idx(r, c)),
        });
    }
    for c in 0..SIZE {
        lines.push(BingoLine {
            kind: BingoLineKind::Column,
            index: c as u8,
            cells: std::array::from_fn(|r| idx(r, c)),
        });
    }
    lines.push(BingoLine {
        kind: BingoLineKind::Diagonal,
        index: 0,
        cells: std::array::from_fn(|i| idx(i, i)),
    });
    lines.push(BingoLine {
        kind: BingoLineKind::AntiDiagonal,
        index: 0,
        cells: std::array::from_fn(|i| idx(i, SIZE - 1 - i)),
    });
    lines
}

pub fn compute_summary(cells: &Cells) -> BingoSummary {
    BingoSummary {
        completed_count: cells.iter().filter(|c| c.completed).count() as u32,
        bingo_lines: all_lines()
            .into_iter()
            .filter(|l| l.cells.iter().all(|&i| cells[i as usize].is_marked()))
            .collect(),
        revised_count: cells
            .iter()
            .filter(|c| c.revised_from.as_deref().is_some_and(|s| !is_blank(s)))
            .count() as u32,
    }
}

pub fn family_totals(summaries: &BTreeMap<String, BingoSummary>) -> BingoFamilyTotals {
    let score = |s: &BingoSummary| s.bingo_lines.len() as u32 * (CELL_COUNT as u32 + 1) + s.completed_count;
    let best = summaries.values().map(score).max().unwrap_or(0);
    BingoFamilyTotals {
        total_completed: summaries.values().map(|s| s.completed_count).sum(),
        total_bingos: summaries.values().map(|s| s.bingo_lines.len() as u32).sum(),
        total_cards: summaries.len() as u32,
        leader_member_ids: if best == 0 {
            Vec::new()
        } else {
            summaries
                .iter()
                .filter(|(_, s)| score(s) == best)
                .map(|(id, _)| id.clone())
                .collect()
        },
    }
}

pub fn board(book: &BingoBook) -> BingoBoardResponse {
    let summaries: BTreeMap<String, BingoSummary> = book
        .cards
        .iter()
        .map(|(id, card)| (id.clone(), compute_summary(&card.cells)))
        .collect();
    BingoBoardResponse {
        family_totals: family_totals(&summaries),
        cards: book.cards.clone(),
        summaries,
    }
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/// Zero-width characters that render as nothing (ZWSP, ZWNJ, ZWJ, word joiner, BOM).
fn is_invisible(c: char) -> bool {
    matches!(c, '\u{200B}'..='\u{200D}' | '\u{2060}' | '\u{FEFF}')
}

/// True when `s` has no visible character. Mirrors `isBingoTextBlank` in
/// `packages/protocol/src/bingo.ts` (JS `\s` ∪ `\p{Cc}` ∪ zero-width), so
/// `revisedCount` agrees across server and client.
pub fn is_blank(s: &str) -> bool {
    s.chars().all(|c| c.is_whitespace() || c.is_control() || is_invisible(c))
}

/// Trims whitespace and zero-width edges, drops BOMs, folds CRLF to LF and turns
/// other control characters into spaces. Inner ZWJs stay: emoji sequences need them.
fn clean_text(raw: &str, field: &str, max: usize) -> ApiResult<String> {
    let s: String = raw
        .replace("\r\n", "\n")
        .chars()
        .filter(|&c| c != '\u{FEFF}')
        .map(|c| if c.is_control() && c != '\n' { ' ' } else { c })
        .collect();
    let s = s.trim_matches(|c: char| c.is_whitespace() || is_invisible(c)).to_string();
    if s.chars().count() > max {
        return Err(ApiError::bad_request(
            "field_too_long",
            format!("{field} must be at most {max} characters"),
        ));
    }
    Ok(s)
}

fn clean_optional(raw: Option<String>, field: &str) -> ApiResult<Option<String>> {
    raw.map(|s| clean_text(&s, field, MAX_TEXT_CHARS))
        .transpose()
        .map(|o| o.filter(|s| !s.is_empty()))
}

/// Normalizes every cell; a `mediaId` must name one of this member's proof photos.
pub fn validate_cells(cells: Cells, member_id: &str, book: &BingoBook) -> ApiResult<Cells> {
    let mut out: Cells = Default::default();
    for (i, cell) in cells.into_iter().enumerate() {
        let media_id = cell.media_id.filter(|m| !m.trim().is_empty());
        if let Some(m) = &media_id {
            if book.media.get(m).is_none_or(|r| r.member_id != member_id) {
                return Err(ApiError::bad_request(
                    "unknown_media",
                    format!("Square {} points at a proof photo that doesn't exist", i + 1),
                ));
            }
        }
        out[i] = BingoCell {
            text: clean_text(&cell.text, "text", MAX_TEXT_CHARS)?,
            completed: cell.completed,
            free_space: cell.free_space,
            progress_note: clean_optional(cell.progress_note, "progressNote")?,
            revised_from: clean_optional(cell.revised_from, "revisedFrom")?,
            media_id,
            highlight: cell.highlight,
        };
    }
    Ok(out)
}

pub fn default_title(member: &MemberRecord, year: i32) -> String {
    format!("{}'s {year} Bingo", member.name)
}

fn validate_title(raw: Option<&str>, member: &MemberRecord, year: i32) -> ApiResult<String> {
    let t = clean_text(raw.unwrap_or(""), "title", MAX_TITLE_CHARS)?.replace('\n', " ");
    Ok(if t.is_empty() { default_title(member, year) } else { t })
}

// ---------------------------------------------------------------------------
// Media bookkeeping
// ---------------------------------------------------------------------------

fn media_dir(store: &Store, member_id: &str) -> PathBuf {
    debug_assert!(is_safe_id(member_id));
    store.dir().join(MEDIA_DIR).join(member_id)
}

/// `(path, mime)` of a stored proof photo, for `GET /api/gm/media/{id}/file`.
pub fn media_file(store: &Store, media_id: &str) -> Option<(PathBuf, String)> {
    let rec = store.bingo.media.get(media_id)?;
    is_safe_id(&rec.member_id).then(|| (media_dir(store, &rec.member_id).join(&rec.file_name), rec.mime_type.clone()))
}

/// Bytes on disk used by proof photos (counts toward the global quota).
pub fn media_bytes(book: &BingoBook) -> u64 {
    book.media.values().map(|m| m.size_bytes).sum()
}

/// Drops `member_id`'s media records no longer referenced by their card; returns them.
fn prune_unreferenced(book: &mut BingoBook, member_id: &str) -> Vec<BingoMediaRecord> {
    let used: Vec<&str> = book
        .cards
        .get(member_id)
        .map(|c| c.cells.iter().filter_map(|cell| cell.media_id.as_deref()).collect())
        .unwrap_or_default();
    let stale: Vec<String> = book
        .media
        .values()
        .filter(|m| m.member_id == member_id && !used.contains(&m.id.as_str()))
        .map(|m| m.id.clone())
        .collect();
    stale.iter().filter_map(|id| book.media.remove(id)).collect()
}

fn remove_files(store: &Store, removed: &[BingoMediaRecord]) {
    for m in removed {
        if is_safe_id(&m.member_id) {
            let _ = std::fs::remove_file(media_dir(store, &m.member_id).join(&m.file_name));
        }
    }
}

/// Durably writes `next`, then (only once the write succeeded) adopts it in memory.
/// Callers unlink superseded files after this returns `Ok`, never before.
fn commit(store: &mut Store, next: BingoBook) -> std::io::Result<()> {
    store.write_bingo(&next)?;
    store.bingo = next;
    Ok(())
}

/// Drops a member's card and proof-photo records (member deletion). Their files
/// stay on disk until [`remove_member_files`] runs after every save succeeded.
pub fn forget_member(store: &mut Store, member_id: &str) -> std::io::Result<()> {
    let mut next = store.bingo.clone();
    next.cards.remove(member_id);
    next.media.retain(|_, m| m.member_id != member_id);
    commit(store, next)
}

/// Unlinks a forgotten member's proof-photo folder.
pub fn remove_member_files(store: &Store, member_id: &str) {
    if is_safe_id(member_id) {
        let _ = std::fs::remove_dir_all(media_dir(store, member_id));
    }
}

/// Replaces the whole book (demo seeding). The new `bingo.json` is written first;
/// only then are the superseded proof photos unlinked, so a failed write keeps them.
pub fn replace_all(store: &mut Store, cards: BTreeMap<String, BingoCard>) -> std::io::Result<()> {
    commit(
        store,
        BingoBook {
            cards,
            media: BTreeMap::new(),
        },
    )?;
    let _ = std::fs::remove_dir_all(store.dir().join(MEDIA_DIR));
    Ok(())
}

/// Startup consistency pass: drops media records no card points at (and card
/// pointers to missing or foreign records), persists that, then unlinks every
/// file under `bingo-media/` the book does not own. A crash between install and
/// commit, or a failed unlink, can otherwise strand files outside quota accounting.
pub fn sweep_orphans(store: &mut Store) -> std::io::Result<()> {
    let mut next = store.bingo.clone();
    let BingoBook { cards, media } = &mut next;
    for (member_id, card) in cards.iter_mut() {
        for cell in &mut card.cells {
            let dangling = cell
                .media_id
                .as_ref()
                .is_some_and(|id| media.get(id).is_none_or(|m| &m.member_id != member_id));
            if dangling {
                cell.media_id = None;
            }
        }
    }
    media.retain(|id, m| {
        is_safe_id(&m.member_id)
            && cards
                .get(&m.member_id)
                .is_some_and(|c| c.cells.iter().any(|cell| cell.media_id.as_deref() == Some(id.as_str())))
    });
    if next != store.bingo {
        commit(store, next)?;
    }

    let owned: BTreeSet<(&str, &str)> = store
        .bingo
        .media
        .values()
        .map(|m| (m.member_id.as_str(), m.file_name.as_str()))
        .collect();
    let Ok(entries) = std::fs::read_dir(store.dir().join(MEDIA_DIR)) else {
        return Ok(());
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        let member_id = entry.file_name().to_string_lossy().into_owned();
        if !dir.is_dir() || !is_safe_id(&member_id) {
            remove_path(&dir);
            continue;
        }
        let mut kept = 0usize;
        for file in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = file.path();
            let file_name = file.file_name().to_string_lossy().into_owned();
            if path.is_file() && owned.contains(&(member_id.as_str(), file_name.as_str())) {
                kept += 1;
            } else {
                remove_path(&path);
            }
        }
        if kept == 0 {
            let _ = std::fs::remove_dir(&dir);
        }
    }
    Ok(())
}

fn remove_path(path: &FsPath) {
    let _ = if path.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    };
}

// ---------------------------------------------------------------------------
// Demo cards
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DemoBingoFile {
    cards: Vec<DemoBingoCard>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DemoBingoCard {
    member_id: String,
    #[serde(default)]
    title: Option<String>,
    cells: Cells,
}

/// Fictional demo cards (`content/demo/bingo.json`, next to the demo family).
/// A missing file seeds no cards; cards for members outside the roster are an error.
pub fn load_demo_cards(path: &FsPath, members: &[MemberRecord], year: i32) -> Result<BTreeMap<String, BingoCard>, String> {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(e) => return Err(format!("demo bingo {path:?}: {e}")),
    };
    let file: DemoBingoFile = serde_json::from_slice(&bytes).map_err(|e| format!("demo bingo {path:?}: {e}"))?;
    let empty = BingoBook::default();
    let now = now_iso();
    let mut out = BTreeMap::new();
    for card in file.cards {
        let member = members
            .iter()
            .find(|m| m.id == card.member_id)
            .ok_or_else(|| format!("demo bingo card for unknown member {:?}", card.member_id))?;
        let cells = validate_cells(card.cells, &member.id, &empty).map_err(|e| e.message)?;
        let title = validate_title(card.title.as_deref(), member, year).map_err(|e| e.message)?;
        out.insert(
            member.id.clone(),
            BingoCard {
                member_id: member.id.clone(),
                title,
                cells,
                updated_at: now.clone(),
            },
        );
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

pub fn router(limits: &Limits) -> Router<AppState> {
    let photo_body = limits.max_photo_bytes as usize + MULTIPART_OVERHEAD;
    Router::new()
        .route("/bingo", get(get_board))
        .route("/bingo/{member_id}", put(save_card).delete(delete_card))
        .route(
            "/bingo/{member_id}/cell/{index}/media",
            post(upload_cell_media).layer(DefaultBodyLimit::max(photo_body)),
        )
}

async fn get_board(State(state): State<AppState>) -> Json<BingoBoardResponse> {
    let store = state.store.lock().await;
    Json(board(&store.bingo))
}

fn saved(card: &BingoCard) -> SaveBingoCardResponse {
    SaveBingoCardResponse {
        summary: compute_summary(&card.cells),
        card: card.clone(),
    }
}

async fn save_card(
    State(state): State<AppState>,
    Path(member_id): Path<String>,
    ApiJson(req): ApiJson<SaveBingoCardRequest>,
) -> ApiResult<Json<SaveBingoCardResponse>> {
    let mut store = state.store.lock().await;
    let member = store.member(&member_id).ok_or_else(ApiError::not_found)?;
    let title = validate_title(req.title.as_deref(), member, store.settings.year)?;
    let cells = validate_cells(req.cells, &member_id, &store.bingo)?;
    let card = BingoCard {
        member_id: member_id.clone(),
        title,
        cells,
        updated_at: now_iso(),
    };
    let mut next = store.bingo.clone();
    next.cards.insert(member_id.clone(), card.clone());
    let removed = prune_unreferenced(&mut next, &member_id);
    commit(&mut store, next)?;
    remove_files(&store, &removed);
    Ok(Json(saved(&card)))
}

async fn delete_card(
    State(state): State<AppState>,
    Path(member_id): Path<String>,
) -> ApiResult<Json<OkResponse>> {
    let mut store = state.store.lock().await;
    store.member(&member_id).ok_or_else(ApiError::not_found)?;
    let mut next = store.bingo.clone();
    next.cards.remove(&member_id);
    let removed = prune_unreferenced(&mut next, &member_id);
    commit(&mut store, next)?;
    remove_files(&store, &removed);
    Ok(Json(OkResponse { ok: true }))
}

fn parse_index(raw: &str) -> ApiResult<usize> {
    raw.parse::<usize>()
        .ok()
        .filter(|i| *i < CELL_COUNT)
        .ok_or_else(|| ApiError::bad_request("invalid_cell", "Cell index must be 0–24"))
}

/// Attaches a scrubbed proof photo to one square (creating an empty card if
/// needed) and returns the saved card. The square's previous photo is deleted.
async fn upload_cell_media(
    State(state): State<AppState>,
    Path((member_id, index)): Path<(String, String)>,
    mut multipart: Multipart,
) -> ApiResult<Json<SaveBingoCardResponse>> {
    let index = parse_index(&index)?;
    let limits = &state.config.limits;
    let (quota_remaining, tmp_dir) = {
        let store = state.store.lock().await;
        store.member(&member_id).ok_or_else(ApiError::not_found)?;
        (
            limits.disk_quota_bytes.saturating_sub(store.disk_usage()),
            store.tmp_dir(),
        )
    };
    let mut upload = None;
    while let Some(field) = multipart.next_field().await? {
        if field.name() == Some("file") && upload.is_none() {
            let lim = UploadLimits {
                max_photo_bytes: limits.max_photo_bytes,
                max_video_bytes: 0,
                quota_remaining,
            };
            upload = Some(receive_file(field, &tmp_dir, UploadPolicy::Photo, lim).await?);
        }
    }
    let upload = upload.ok_or_else(|| ApiError::bad_request("missing_file", "Attach a photo in the `file` field"))?;
    let scrubbed = scrub(upload).await?;
    let sniffed = scrubbed.sniffed();

    // Commit under the lock: the member may have been deleted while the body streamed.
    let mut store = state.store.lock().await;
    let member = store.member(&member_id).ok_or_else(ApiError::not_found)?.clone();
    if store.disk_usage() + scrubbed.size > limits.disk_quota_bytes {
        return Err(quota_exceeded());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let record = BingoMediaRecord {
        id: id.clone(),
        member_id: member_id.clone(),
        file_name: format!("{}.{}", uuid::Uuid::new_v4().simple(), sniffed.ext),
        mime_type: sniffed.mime.to_string(),
        size_bytes: scrubbed.size,
        exif_stripped: scrubbed.exif_stripped,
        created_at: now_iso(),
    };
    let dest = media_dir(&store, &member_id).join(&record.file_name);

    let mut next = store.bingo.clone();
    let year = store.settings.year;
    let card = next.cards.entry(member_id.clone()).or_insert_with(|| BingoCard {
        member_id: member_id.clone(),
        title: default_title(&member, year),
        cells: Default::default(),
        updated_at: String::new(),
    });
    card.cells[index].media_id = Some(id.clone());
    card.updated_at = now_iso();
    let card = card.clone();
    next.media.insert(id, record);
    let removed = prune_unreferenced(&mut next, &member_id);

    // The quota re-check above, the install and the commit share one critical
    // section, so concurrent uploads cannot oversubscribe the quota.
    scrubbed.install(&dest)?;
    if let Err(e) = commit(&mut store, next) {
        // Never referenced durably: unlink it so it can't sit outside quota accounting.
        let _ = std::fs::remove_file(&dest);
        return Err(e.into());
    }
    remove_files(&store, &removed);
    Ok(Json(saved(&card)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cells_marked(marked: &[usize]) -> Cells {
        let mut cells: Cells = Default::default();
        for &i in marked {
            cells[i].completed = true;
        }
        cells
    }

    fn kinds(s: &BingoSummary) -> Vec<(BingoLineKind, u8)> {
        s.bingo_lines.iter().map(|l| (l.kind, l.index)).collect()
    }

    #[test]
    fn lines_cover_rows_columns_and_both_diagonals() {
        let lines = all_lines();
        assert_eq!(lines.len(), 12);
        assert_eq!(lines[1].cells, [5, 6, 7, 8, 9]);
        assert_eq!(lines[7].cells, [2, 7, 12, 17, 22]);
        assert_eq!(lines[10].cells, [0, 6, 12, 18, 24]);
        assert_eq!(lines[11].cells, [4, 8, 12, 16, 20]);
    }

    #[test]
    fn detects_each_line_kind() {
        let s = compute_summary(&cells_marked(&[10, 11, 12, 13, 14]));
        assert_eq!(kinds(&s), vec![(BingoLineKind::Row, 2)]);
        let s = compute_summary(&cells_marked(&[3, 8, 13, 18, 23]));
        assert_eq!(kinds(&s), vec![(BingoLineKind::Column, 3)]);
        let s = compute_summary(&cells_marked(&[0, 6, 12, 18, 24]));
        assert_eq!(kinds(&s), vec![(BingoLineKind::Diagonal, 0)]);
        let s = compute_summary(&cells_marked(&[4, 8, 12, 16, 20]));
        assert_eq!(kinds(&s), vec![(BingoLineKind::AntiDiagonal, 0)]);
        let s = compute_summary(&cells_marked(&[0, 1, 2, 3]));
        assert!(s.bingo_lines.is_empty());
        assert_eq!(s.completed_count, 4);
    }

    #[test]
    fn free_space_marks_lines_but_counts_only_when_completed() {
        let mut cells = cells_marked(&[10, 11, 13, 14]);
        cells[12].free_space = true;
        let s = compute_summary(&cells);
        assert_eq!(kinds(&s), vec![(BingoLineKind::Row, 2)]);
        assert_eq!(s.completed_count, 4);
        cells[12].completed = true;
        assert_eq!(compute_summary(&cells).completed_count, 5);
    }

    #[test]
    fn full_card_has_twelve_bingos_and_revisions_are_counted() {
        let mut cells = cells_marked(&(0..CELL_COUNT).collect::<Vec<_>>());
        cells[3].revised_from = Some("Run a marathon".into());
        cells[4].revised_from = Some("   ".into());
        let s = compute_summary(&cells);
        assert_eq!(s.bingo_lines.len(), 12);
        assert_eq!(s.completed_count, 25);
        assert_eq!(s.revised_count, 1);
    }

    #[test]
    fn family_totals_pick_leaders_by_bingos_then_squares() {
        let mut m = BTreeMap::new();
        m.insert("a".to_string(), compute_summary(&cells_marked(&[0, 1, 2, 3, 4])));
        m.insert("b".to_string(), compute_summary(&cells_marked(&[0, 1, 2, 3, 5, 6, 7, 9])));
        m.insert("c".to_string(), compute_summary(&cells_marked(&[0, 1, 2, 3, 4])));
        let t = family_totals(&m);
        assert_eq!(t.total_completed, 18);
        assert_eq!(t.total_bingos, 2);
        assert_eq!(t.total_cards, 3);
        assert_eq!(t.leader_member_ids, vec!["a", "c"]);
        let empty: BTreeMap<String, BingoSummary> = [("z".to_string(), compute_summary(&Default::default()))].into();
        assert!(family_totals(&empty).leader_member_ids.is_empty());
    }

    #[test]
    fn validation_trims_folds_and_bounds_text() {
        let mut cells: Cells = Default::default();
        cells[0].text = "  Bake\r\nbread\u{7}  ".into();
        cells[0].progress_note = Some("   ".into());
        cells[1].revised_from = Some(" Run a marathon ".into());
        let out = validate_cells(cells.clone(), "m", &BingoBook::default()).unwrap();
        assert_eq!(out[0].text, "Bake\nbread");
        assert_eq!(out[0].progress_note, None);
        assert_eq!(out[1].revised_from.as_deref(), Some("Run a marathon"));

        cells[2].text = "x".repeat(MAX_TEXT_CHARS + 1);
        let err = validate_cells(cells.clone(), "m", &BingoBook::default()).unwrap_err();
        assert_eq!(err.code, "field_too_long");

        cells[2].text.clear();
        cells[3].media_id = Some("nope".into());
        let err = validate_cells(cells, "m", &BingoBook::default()).unwrap_err();
        assert_eq!(err.code, "unknown_media");
    }

    /// Parity with `computeBingoSummary` (see `bingoSummary.test.ts`): a BOM or
    /// zero-width-only `revisedFrom` is blank on both sides.
    #[test]
    fn zero_width_and_bom_never_count_as_a_revision() {
        let mut cells: Cells = Default::default();
        cells[0].revised_from = Some("\u{FEFF}".into());
        cells[1].revised_from = Some(" \u{200B}\u{FEFF}\t\u{2060}".into());
        cells[2].revised_from = Some("\u{FEFF}Run a marathon\u{200B}".into());
        cells[3].text = "\u{FEFF} Family 👨\u{200D}👩\u{200D}👧 hike \u{200B}".into();
        assert_eq!(compute_summary(&cells).revised_count, 1);
        let out = validate_cells(cells, "m", &BingoBook::default()).unwrap();
        assert_eq!(out[0].revised_from, None);
        assert_eq!(out[1].revised_from, None);
        assert_eq!(out[2].revised_from.as_deref(), Some("Run a marathon"));
        assert_eq!(out[3].text, "Family 👨\u{200D}👩\u{200D}👧 hike", "inner ZWJs survive");
        assert_eq!(compute_summary(&out).revised_count, 1);
        assert!(is_blank("\u{FEFF}\u{85}\u{3000}") && !is_blank("\u{FEFF}x"));
    }

    #[test]
    fn serialization_omits_default_flags_and_round_trips() {
        let cell = BingoCell {
            text: "Read 12 books".into(),
            completed: true,
            ..Default::default()
        };
        assert_eq!(serde_json::to_value(&cell).unwrap(), serde_json::json!({"text": "Read 12 books", "completed": true}));
        let line = &compute_summary(&cells_marked(&[4, 8, 12, 16, 20])).bingo_lines[0];
        assert_eq!(
            serde_json::to_value(line).unwrap(),
            serde_json::json!({"kind": "anti-diagonal", "index": 0, "cells": [4, 8, 12, 16, 20]})
        );
    }
}
