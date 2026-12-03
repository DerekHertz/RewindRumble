//! D-27 Google Forms CSV importer (GM listener only, behind `gm_guard`).
//!
//! * [`parse_csv`]: a strict RFC-4180 UTF-8 parser (BOM strip, CRLF/LF,
//!   `""` escapes, quoted multi-line cells). Malformed quoting is an error,
//!   never a silent guess.
//! * [`classify`]: turns a Google Forms export into a moderation preview:
//!   `Timestamp` / email columns are ignored, the `Name` column is matched to
//!   the roster, "Most likely to…" columns become tallies and free-text columns
//!   become clustered `survey_says` and standout `who_wrote_that` candidates.
//! * `POST /api/gm/forms-csv/preview` never touches disk; `…/import` writes
//!   only the GM-approved items, inside the data directory.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use axum::extract::State;
use axum::Json;
use serde::{Deserialize, Serialize};

use crate::error::{ApiError, ApiJson, ApiResult};
use crate::feud::{one_line, FeudBank, SurveySaysInput, WhoWroteThatInput, MAX_DECOYS};
use crate::model::{now_iso, SurveyAnswer, SurveyQuestionInput, SurveyQuestionKind};
use crate::AppState;

/// Largest CSV the importer accepts (the `csv` string, in UTF-8 bytes).
pub const MAX_CSV_BYTES: usize = 2 * 1024 * 1024;
/// Hard cap on the whole HTTP request body (JSON wrapper included).
pub const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_ROWS: usize = 5_000;
pub const MAX_COLUMNS: usize = 200;
const MAX_ITEMS_PER_CELL: usize = 10;
const MAX_SURVEY_SAYS_ANSWERS: usize = 8;
const MAX_QUOTES_PER_COLUMN: usize = 3;
const MAX_PROMPT_CHARS: usize = 280;
const MAX_QUOTE_CHARS: usize = 280;

// ---------------------------------------------------------------------------
// RFC-4180 parser
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CsvError {
    TooLarge,
    TooManyRows,
    TooManyColumns,
    /// A quoted field never closed (1-based line where it opened).
    UnclosedQuote { line: usize },
    /// A `"` inside an unquoted field, or text right after a closing quote.
    StrayQuote { line: usize },
    Empty,
}

impl CsvError {
    fn into_api(self) -> ApiError {
        match self {
            CsvError::TooLarge => ApiError::too_large(format!("CSV is larger than {} MiB", MAX_CSV_BYTES / (1024 * 1024))),
            CsvError::TooManyRows => ApiError::too_large(format!("CSV has more than {MAX_ROWS} rows")),
            CsvError::TooManyColumns => ApiError::bad_request("invalid_csv", format!("CSV has more than {MAX_COLUMNS} columns")),
            CsvError::UnclosedQuote { line } => {
                ApiError::bad_request("invalid_csv", format!("Line {line}: a quoted cell is never closed"))
            }
            CsvError::StrayQuote { line } => {
                ApiError::bad_request("invalid_csv", format!("Line {line}: unexpected quote character"))
            }
            CsvError::Empty => ApiError::bad_request("invalid_csv", "CSV has no header row"),
        }
    }
}

/// Ends a row; all-blank rows (blank lines) are dropped.
fn end_row(row: &mut Vec<String>, rows: &mut Vec<Vec<String>>) -> Result<(), CsvError> {
    let r = std::mem::take(row);
    if r.iter().any(|c| !c.trim().is_empty()) {
        if rows.len() >= MAX_ROWS {
            return Err(CsvError::TooManyRows);
        }
        rows.push(r);
    }
    Ok(())
}

/// Parses RFC-4180 CSV into rows of cells. Blank lines are dropped; quoted
/// line breaks are kept as `\n`.
pub fn parse_csv(input: &str) -> Result<Vec<Vec<String>>, CsvError> {
    if input.len() > MAX_CSV_BYTES {
        return Err(CsvError::TooLarge);
    }
    let input = input.strip_prefix('\u{FEFF}').unwrap_or(input);
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    // The current field was quoted and its closing quote has been seen.
    let mut closed = false;
    let mut line = 1usize;
    let mut quote_line = 1usize;
    let mut chars = input.chars().peekable();

    while let Some(c) = chars.next() {
        if in_quotes {
            match c {
                '"' if chars.peek() == Some(&'"') => {
                    chars.next();
                    field.push('"');
                }
                '"' => {
                    in_quotes = false;
                    closed = true;
                }
                '\r' => {
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                    line += 1;
                    field.push('\n');
                }
                '\n' => {
                    line += 1;
                    field.push('\n');
                }
                _ => field.push(c),
            }
            continue;
        }
        match c {
            ',' => {
                row.push(std::mem::take(&mut field));
                closed = false;
                if row.len() >= MAX_COLUMNS {
                    return Err(CsvError::TooManyColumns);
                }
            }
            '\r' | '\n' => {
                if c == '\r' && chars.peek() == Some(&'\n') {
                    chars.next();
                }
                row.push(std::mem::take(&mut field));
                closed = false;
                end_row(&mut row, &mut rows)?;
                line += 1;
            }
            '"' if field.is_empty() && !closed => {
                in_quotes = true;
                quote_line = line;
            }
            _ if closed || c == '"' => return Err(CsvError::StrayQuote { line }),
            _ => field.push(c),
        }
    }
    if in_quotes {
        return Err(CsvError::UnclosedQuote { line: quote_line });
    }
    if !field.is_empty() || closed || !row.is_empty() {
        row.push(field);
        end_row(&mut row, &mut rows)?;
    }
    if rows.is_empty() {
        return Err(CsvError::Empty);
    }
    Ok(rows)
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/// Straightens curly quotes/apostrophes.
fn straighten(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' | '\u{201B}' | '\u{2032}' => '\'',
            '\u{201C}' | '\u{201D}' | '\u{201F}' | '\u{2033}' => '"',
            _ => c,
        })
        .collect()
}

/// Lowercase alphanumeric words (punctuation and emoji dropped, apostrophes elided).
fn words(s: &str) -> Vec<String> {
    straighten(s)
        .to_lowercase()
        .chars()
        .filter(|c| *c != '\'')
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .map(str::to_string)
        .collect()
}

/// Byte ranges of `local@domain.tld` addresses anywhere in `s`, found by scanning
/// out from every `@`: RFC 5322 local-part chars (`atext` plus `.`) right before it and
/// two or more dot-separated domain labels (`[A-Za-z0-9-]+`) right after it. The
/// domain stops at any other char or an empty label, so `a@b.co...thanks` still
/// yields `a@b.co`.
fn email_spans(s: &str) -> Vec<std::ops::Range<usize>> {
    let b = s.as_bytes();
    let local_ch = |c: u8| {
        c.is_ascii_alphanumeric()
            || matches!(
                c,
                b'.' | b'!' | b'#' | b'$' | b'%' | b'&' | b'\'' | b'*' | b'+' | b'-' | b'/' | b'=' | b'?' | b'^' | b'_' | b'`' | b'{' | b'|' | b'}' | b'~'
            )
    };
    let label_ch = |c: u8| c.is_ascii_alphanumeric() || c == b'-';
    let mut spans = Vec::new();
    for (at, _) in s.match_indices('@') {
        let mut start = at;
        while start > 0 && local_ch(b[start - 1]) {
            start -= 1;
        }
        if !b[start..at].iter().any(u8::is_ascii_alphanumeric) {
            continue;
        }
        let (mut i, mut end, mut labels) = (at + 1, at + 1, 0);
        loop {
            let label_start = i;
            while i < b.len() && label_ch(b[i]) {
                i += 1;
            }
            if i == label_start {
                break;
            }
            labels += 1;
            end = i;
            if b.get(i) != Some(&b'.') {
                break;
            }
            i += 1;
        }
        if labels >= 2 {
            spans.push(start..end);
        }
    }
    spans
}

/// True when `s` contains an email address anywhere, even glued to punctuation.
pub fn looks_like_email(s: &str) -> bool {
    !email_spans(s).is_empty()
}

/// `s` with every word holding an email address replaced by a `,` separator.
/// The whole word around the `@` goes (up to whitespace or a `,;/&` name
/// separator), so neither a later `+`/`!` split of `sam+receipts@…` /
/// `alias!@…` nor glued text like `…...thanks` survives, while `Zoe/alias@…`
/// keeps the separate `Zoe` pick.
fn drop_email_words(s: &str) -> String {
    let is_sep = |c: char| c.is_whitespace() || matches!(c, ',' | ';' | '/' | '&');
    let mut out = String::with_capacity(s.len());
    let mut cursor = 0;
    for r in email_spans(s) {
        let at = s[r.clone()].find('@').map_or(r.start, |i| r.start + i);
        let start = s[..at].rfind(is_sep).map_or(0, |i| i + s[i..].chars().next().map_or(1, char::len_utf8));
        let end = s[r.end..].find(is_sep).map_or(s.len(), |i| r.end + i);
        if start >= cursor {
            out.push_str(&s[cursor..start]);
            out.push(',');
        }
        cursor = cursor.max(end);
    }
    out.push_str(&s[cursor..]);
    out
}

const EMAIL_HIDDEN: &str = "[email hidden]";

fn truncate_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

/// FNV-1a, for deterministic ids and decoy picks.
fn fnv(s: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

fn levenshtein(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut cur = vec![i + 1; b.len() + 1];
        for (j, cb) in b.iter().enumerate() {
            cur[j + 1] = (prev[j] + usize::from(ca != *cb)).min(prev[j + 1] + 1).min(cur[j] + 1);
        }
        prev = cur;
    }
    prev[b.len()]
}

// ---------------------------------------------------------------------------
// Roster matching
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RosterMember {
    pub id: String,
    pub name: String,
    pub nickname: Option<String>,
}

/// Family titles that say little on their own ("Aunt" matches every aunt).
const TITLE_WORDS: &[&str] = &[
    "mom", "mum", "mother", "dad", "father", "aunt", "auntie", "uncle", "grandma", "grandpa", "granny", "nana", "papa",
    "cousin", "the", "and",
];

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NameMatch {
    pub raw_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched_member_id: Option<String>,
    /// 0 (no match / ambiguous) … 1 (exact name or nickname).
    pub confidence: f32,
}

/// Longest written name shown to the GM (`raw_name`). Display only: `raw_names`
/// and alias keys use the whole name (see [`full_name`]).
const MAX_NAME_CHARS: usize = 80;

/// A written name as the GM sees it: [`full_name`] cut to [`MAX_NAME_CHARS`].
fn display_name(raw: &str) -> String {
    truncate_chars(&full_name(raw), MAX_NAME_CHARS)
}

/// A written name on one line with an address hidden, never truncated, so it
/// keeps every word that tells two aliases apart. Idempotent: an override
/// echoing it back keys the same as the cell it came from (see [`alias_key`]).
fn full_name(raw: &str) -> String {
    if looks_like_email(raw) { EMAIL_HIDDEN.to_string() } else { one_line(raw) }
}

/// Fuzzy alias matcher: exact name or nickname (1.0), else the roster member
/// sharing the most name words with `raw` (titles like "Aunt" count a quarter,
/// a 3+ letter prefix half). Ties are ambiguous and match nobody.
pub fn match_name(raw: &str, roster: &[RosterMember]) -> NameMatch {
    let raw_name = display_name(raw);
    let raw_words = words(raw);
    let none = |raw_name: String| NameMatch { raw_name, matched_member_id: None, confidence: 0.0 };
    if raw_words.is_empty() {
        return none(raw_name);
    }
    let joined = raw_words.join(" ");
    let exact: Vec<&RosterMember> = roster
        .iter()
        .filter(|m| words(&m.name).join(" ") == joined || m.nickname.as_deref().is_some_and(|n| words(n).join(" ") == joined))
        .collect();
    if exact.len() == 1 {
        return NameMatch { raw_name, matched_member_id: Some(exact[0].id.clone()), confidence: 1.0 };
    }
    let score = |m: &RosterMember| -> f32 {
        let mut alias: Vec<String> = words(&m.name);
        if let Some(n) = &m.nickname {
            alias.extend(words(n));
        }
        raw_words
            .iter()
            .map(|w| {
                let title = TITLE_WORDS.contains(&w.as_str());
                if alias.iter().any(|a| a == w) {
                    if title { 0.25 } else { 1.0 }
                } else if !title && w.chars().count() >= 3 && alias.iter().any(|a| a.chars().count() >= 3 && (a.starts_with(w.as_str()) || w.starts_with(a.as_str()))) {
                    0.5
                } else {
                    0.0
                }
            })
            .sum()
    };
    let scored: Vec<(f32, &RosterMember)> = roster.iter().map(|m| (score(m), m)).filter(|(s, _)| *s > 0.0).collect();
    let best = scored.iter().map(|(s, _)| *s).fold(0.0f32, f32::max);
    let top: Vec<&RosterMember> = scored.iter().filter(|(s, _)| *s == best).map(|(_, m)| *m).collect();
    if top.len() != 1 || best < 0.25 {
        return none(raw_name);
    }
    let confidence = (0.4 + 0.25 * best).min(0.95);
    NameMatch { raw_name, matched_member_id: Some(top[0].id.clone()), confidence }
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ColumnKind {
    Timestamp,
    /// Email / phone columns: ignored and never echoed.
    Contact,
    Name,
    MostLikely,
    FreeText,
    Ignored,
}

/// Lowercase header tokens split on non-alphanumerics and camelCase humps:
/// `EmailAddress` → `email address`, `E-Mail`/`EMail` → `e mail`, `voicemail` stays whole.
fn header_tokens(s: &str) -> Vec<String> {
    let chars: Vec<char> = s.chars().collect();
    let mut out = Vec::new();
    let mut cur = String::new();
    for (i, &c) in chars.iter().enumerate() {
        if !c.is_alphanumeric() {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            continue;
        }
        let after_lower = i > 0 && (chars[i - 1].is_lowercase() || chars[i - 1].is_numeric());
        let before_lower = chars.get(i + 1).is_some_and(|n| n.is_lowercase());
        if c.is_uppercase() && !cur.is_empty() && (after_lower || before_lower) {
            out.push(std::mem::take(&mut cur));
        }
        cur.extend(c.to_lowercase());
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

pub fn column_kind(header: &str) -> ColumnKind {
    let w = words(header);
    let n = w.join(" ");
    if n.is_empty() {
        return ColumnKind::Ignored;
    }
    if n == "timestamp" || n == "time stamp" || n == "submitted at" {
        return ColumnKind::Timestamp;
    }
    // `Email Address`, `EmailAddress`, `email_address`, `Your E-mail`, `Phone` — whole tokens only, never `voicemail`.
    let t = header_tokens(header);
    if t.iter().any(|x| matches!(x.as_str(), "email" | "emails" | "phone")) || t.windows(2).any(|p| p[0] == "e" && matches!(p[1].as_str(), "mail" | "mails")) {
        return ColumnKind::Contact;
    }
    const NAME_HEADERS: &[&str] = &["name", "first name", "full name", "whats your name", "what is your name", "who are you", "your name", "names"];
    if NAME_HEADERS.contains(&n.as_str()) || n.contains("your name") {
        return ColumnKind::Name;
    }
    if n.contains("most likely") {
        return ColumnKind::MostLikely;
    }
    ColumnKind::FreeText
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnPreview {
    pub index: usize,
    pub header: String,
    pub kind: ColumnKind,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RespondentPreview {
    #[serde(flatten)]
    pub name: NameMatch,
    /// Every distinct name this respondent wrote across merged submissions
    /// (first spelling of each alias in full, never cut to [`MAX_NAME_CHARS`]).
    /// A GM remap or ignore sends an override for each, so no alias can slip
    /// back in on its own.
    pub raw_names: Vec<String>,
    /// The GM chose "Ignore (keep anonymous)": never quoted, casts no vote.
    pub ignored: bool,
    /// Form submissions merged into this respondent (latest non-empty answer wins).
    pub submissions: u32,
}

/// GM override for one written name (from `RespondentPreview::raw_names`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AliasOverride {
    pub raw_name: String,
    /// Roster member this name really is; `None` ignores it (anonymous).
    #[serde(default)]
    pub member_id: Option<String>,
    /// Ignored names sharing a `group` stay ONE anonymous respondent (so a
    /// person who wrote two spellings is still counted once in Survey Says!).
    /// Defaults to the name itself.
    #[serde(default)]
    pub group: Option<String>,
}

/// How a written name is compared with an override: the words of its whole
/// [`full_name`] (case, punctuation and emoji dropped). Never the truncated
/// display form: 81 hyphens then " Alex" must key as "alex", not as the empty
/// key of its first 80 hyphens. Typed addresses all share the hidden-email key.
fn alias_key(raw: &str) -> String {
    words(&full_name(raw)).join(" ")
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MostLikelyVote {
    pub voter_member_id: String,
    pub target_member_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberCount {
    pub member_id: String,
    pub name: String,
    pub count: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MostLikelyCandidate {
    pub id: String,
    pub prompt: String,
    /// Importable picks per roster member, most first (multi-name answers count each name).
    pub tally: Vec<MemberCount>,
    /// One vote per (matched respondent, matched pick): exactly what an import saves, so
    /// `tally` and the imported Hot Seat counts agree 1-to-1.
    pub votes: Vec<MostLikelyVote>,
    /// Picks that matched nobody on the roster.
    pub unmatched: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterPreview {
    pub label: String,
    pub count: u32,
    /// Distinct spellings folded into this answer.
    pub variants: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SurveySaysCandidate {
    pub id: String,
    pub prompt: String,
    pub respondents: u32,
    /// Most respondents first.
    pub answers: Vec<ClusterPreview>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhoWroteThatCandidate {
    pub id: String,
    pub prompt: String,
    pub quote: String,
    pub author_member_id: String,
    pub author_name: String,
    pub decoy_member_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FormsPreview {
    pub columns: Vec<ColumnPreview>,
    pub respondents: Vec<RespondentPreview>,
    pub most_likely: Vec<MostLikelyCandidate>,
    pub survey_says: Vec<SurveySaysCandidate>,
    pub who_wrote_that: Vec<WhoWroteThatCandidate>,
    pub warnings: Vec<String>,
}

/// Splits a "Most likely to…" answer into names on `,` `/` `&` `+` `;` and the words "or"/"and".
pub fn split_names(cell: &str) -> Vec<String> {
    let s: String = cell.chars().map(|c| if matches!(c, ',' | '/' | '&' | '+' | ';' | '\n') { '\u{1F}' } else { c }).collect();
    s.split('\u{1F}')
        .flat_map(|part| {
            let mut out = vec![String::new()];
            for w in part.split_whitespace() {
                if w.eq_ignore_ascii_case("or") || w.eq_ignore_ascii_case("and") {
                    out.push(String::new());
                } else {
                    let last = out.last_mut().expect("non-empty");
                    if !last.is_empty() {
                        last.push(' ');
                    }
                    last.push_str(w);
                }
            }
            out
        })
        .map(|p| p.trim_matches(|c: char| c.is_whitespace() || matches!(c, '.' | '!' | '?')).to_string())
        .filter(|p| !p.is_empty())
        .collect()
}

/// Start offsets of `N.` / `N)` list markers numbered 1, 2, 3, … in order.
fn numbered_markers(s: &str) -> Vec<(usize, usize)> {
    let bytes = s.as_bytes();
    let mut out = Vec::new();
    let mut expect = 1u32;
    let mut i = 0;
    while i < bytes.len() {
        let boundary = i == 0 || bytes[i - 1].is_ascii_whitespace();
        if boundary && bytes[i].is_ascii_digit() {
            let mut j = i;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            let after_ok = j + 1 >= bytes.len() || bytes[j + 1].is_ascii_whitespace();
            if j < bytes.len() && (bytes[j] == b'.' || bytes[j] == b')') && after_ok && s[i..j].parse::<u32>() == Ok(expect) {
                out.push((i, j + 1));
                expect += 1;
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn clean_item(s: &str) -> String {
    let t = one_line(s);
    let t = t.trim_start_matches(['-', '*', '\u{2022}', ' ']);
    t.trim_end_matches(|c: char| c.is_whitespace() || matches!(c, '.' | ',' | ';')).to_string()
}

/// Splits one free-text cell into answers: numbered lists (`1. a 2. b`),
/// one-per-line lists, or short comma lists ("passport, phone, snacks").
pub fn split_items(cell: &str) -> Vec<String> {
    let cell = cell.trim();
    if cell.is_empty() {
        return vec![];
    }
    let markers = numbered_markers(cell);
    let items: Vec<String> = if markers.len() >= 2 {
        markers
            .iter()
            .enumerate()
            .map(|(k, (_, body))| {
                let end = markers.get(k + 1).map_or(cell.len(), |m| m.0);
                clean_item(&cell[*body..end])
            })
            .collect()
    } else if cell.contains('\n') {
        cell.lines().map(clean_item).collect()
    } else {
        let parts: Vec<&str> = cell.split([',', ';']).collect();
        let short = parts.iter().all(|p| p.split_whitespace().count() <= 4);
        if parts.len() >= 2 && short {
            parts.into_iter().map(clean_item).collect()
        } else {
            vec![clean_item(cell)]
        }
    };
    items.into_iter().filter(|s| !s.is_empty()).take(MAX_ITEMS_PER_CELL).collect()
}

fn singular(w: &str) -> String {
    let n = w.chars().count();
    let consonant_y = n > 3 && w.ends_with('y') && !w[..w.len() - 1].ends_with(['a', 'e', 'i', 'o', 'u']);
    // "cookies" / "cookie" and "parties" / "party" share an `-i` stem.
    if n > 4 && w.ends_with("ies") {
        format!("{}i", &w[..w.len() - 3])
    } else if n > 3 && w.ends_with("ie") || consonant_y {
        format!("{}i", &w[..w.len() - if consonant_y { 1 } else { 2 }])
    } else if n > 4 && (w.ends_with("ches") || w.ends_with("shes") || w.ends_with("xes") || w.ends_with("sses")) {
        w[..w.len() - 2].to_string()
    } else if n > 3 && w.ends_with('s') && !w.ends_with("ss") && !w.ends_with("us") {
        w[..w.len() - 1].to_string()
    } else {
        w.to_string()
    }
}

/// Cluster key: lowercase words, leading articles dropped, naive singular.
pub fn answer_key(s: &str) -> String {
    let w = words(s);
    let skip = w.iter().take_while(|x| matches!(x.as_str(), "a" | "an" | "the" | "my" | "your" | "some" | "his" | "her" | "their")).count();
    let rest = if skip == w.len() { &w[..] } else { &w[skip..] };
    rest.iter().map(|x| singular(x)).collect::<Vec<_>>().join(" ")
}

fn near(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let n = a.chars().count().min(b.chars().count());
    let d = levenshtein(a, b);
    (n >= 5 && d <= 1) || (n >= 9 && d <= 2)
}

struct Cluster {
    key: String,
    variants: Vec<(String, u32)>,
    respondents: BTreeSet<usize>,
}

impl Cluster {
    fn label(&self) -> String {
        let best = self.variants.iter().max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.len().cmp(&a.0.len()))).map(|v| v.0.as_str()).unwrap_or("");
        let mut c = best.chars();
        match c.next() {
            Some(f) => f.to_uppercase().chain(c).collect(),
            None => String::new(),
        }
    }
}

/// Clusters `(respondent, answer)` pairs; each respondent counts once per cluster.
fn cluster(items: &[(usize, String)]) -> Vec<Cluster> {
    let mut out: Vec<Cluster> = Vec::new();
    for (who, text) in items {
        let key = answer_key(text);
        if key.is_empty() {
            continue;
        }
        let c = match out.iter_mut().position(|c| near(&c.key, &key)) {
            Some(i) => &mut out[i],
            None => {
                out.push(Cluster { key: key.clone(), variants: vec![], respondents: BTreeSet::new() });
                out.last_mut().expect("just pushed")
            }
        };
        c.respondents.insert(*who);
        match c.variants.iter_mut().find(|v| v.0.eq_ignore_ascii_case(text)) {
            Some(v) => v.1 += 1,
            None => c.variants.push((text.clone(), 1)),
        }
    }
    out.sort_by(|a, b| b.respondents.len().cmp(&a.respondents.len()));
    out
}

struct Respondent {
    name: NameMatch,
    raw_names: Vec<String>,
    ignored: bool,
    submissions: u32,
    /// Column index → latest non-empty answer.
    cells: BTreeMap<usize, String>,
}

/// Deterministic decoys: up to 3 roster members other than the author.
fn decoys_for(author: &str, seed: &str, roster: &[RosterMember]) -> Vec<String> {
    let others: Vec<&RosterMember> = roster.iter().filter(|m| m.id != author).collect();
    if others.is_empty() {
        return vec![];
    }
    let start = (fnv(seed) % others.len() as u64) as usize;
    (0..others.len().min(MAX_DECOYS)).map(|k| others[(start + k) % others.len()].id.clone()).collect()
}

/// Classifies a parsed Google Forms export against the roster (pure; no I/O).
pub fn classify(rows: &[Vec<String>], roster: &[RosterMember]) -> FormsPreview {
    classify_with_aliases(rows, roster, &[])
}

/// [`classify`] with the GM's roster overrides applied to every row whose
/// written name matches one (see [`alias_key`]).
pub fn classify_with_aliases(rows: &[Vec<String>], roster: &[RosterMember], aliases: &[AliasOverride]) -> FormsPreview {
    let overrides: BTreeMap<String, &AliasOverride> = aliases.iter().map(|a| (alias_key(&a.raw_name), a)).filter(|(k, _)| !k.is_empty()).collect();
    let mut warnings = Vec::new();
    let header: Vec<String> = rows.first().map(|h| h.iter().map(|c| one_line(c)).collect()).unwrap_or_default();
    let mut columns: Vec<ColumnPreview> = header
        .iter()
        .enumerate()
        .map(|(index, h)| ColumnPreview {
            index,
            header: if looks_like_email(h) { EMAIL_HIDDEN.to_string() } else { truncate_chars(h, MAX_PROMPT_CHARS) },
            kind: column_kind(h),
        })
        .collect();
    // Content sniff: a column whose answers are mostly addresses is contact data, whatever its header says.
    for c in columns.iter_mut().filter(|c| !matches!(c.kind, ColumnKind::Contact | ColumnKind::Timestamp)) {
        let cells: Vec<&str> = rows.iter().skip(1).filter_map(|r| r.get(c.index)).map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
        let emails = cells.iter().filter(|s| looks_like_email(s)).count();
        if emails > 0 && emails * 2 >= cells.len() {
            c.kind = ColumnKind::Contact;
        }
    }
    let mut name_col = None;
    for c in columns.iter_mut() {
        if c.kind == ColumnKind::Name {
            if name_col.is_some() {
                c.kind = ColumnKind::Ignored;
                warnings.push(format!("Ignored a second name column: {:?}", c.header));
            } else {
                name_col = Some(c.index);
            }
        }
    }
    if name_col.is_none() {
        warnings.push("No Name column found: answers stay anonymous, so there are no Who Wrote That?! candidates".into());
    }

    // Merge duplicate submissions (same matched member, else same written name).
    let mut respondents: Vec<Respondent> = Vec::new();
    let mut by_key: BTreeMap<String, usize> = BTreeMap::new();
    for (r, row) in rows.iter().enumerate().skip(1) {
        let raw = name_col.and_then(|c| row.get(c)).map(String::as_str).unwrap_or("");
        let natural = match_name(raw, roster);
        let (m, key, ignored) = match overrides.get(&alias_key(raw)) {
            Some(AliasOverride { member_id: Some(id), .. }) if roster.iter().any(|x| &x.id == id) => {
                (NameMatch { matched_member_id: Some(id.clone()), confidence: 1.0, ..natural }, format!("m:{id}"), false)
            }
            Some(o) if o.member_id.is_none() => {
                let group = alias_key(o.group.as_deref().unwrap_or(&o.raw_name));
                (NameMatch { matched_member_id: None, confidence: 0.0, ..natural }, format!("x:{group}"), true)
            }
            _ => {
                let key = match (&natural.matched_member_id, words(raw).join(" ")) {
                    (Some(id), _) => format!("m:{id}"),
                    (None, n) if !n.is_empty() => format!("n:{n}"),
                    _ => format!("row:{r}"),
                };
                (natural, key, false)
            }
        };
        let written = full_name(raw);
        let idx = *by_key.entry(key).or_insert_with(|| {
            respondents.push(Respondent { name: m, raw_names: vec![], ignored, submissions: 0, cells: BTreeMap::new() });
            respondents.len() - 1
        });
        let resp = &mut respondents[idx];
        if !written.is_empty() && resp.raw_names.iter().all(|n| alias_key(n) != alias_key(&written)) {
            resp.raw_names.push(written);
        }
        resp.submissions += 1;
        for (c, cell) in row.iter().enumerate() {
            if !cell.trim().is_empty() {
                resp.cells.insert(c, cell.clone());
            }
        }
    }
    for r in respondents.iter().filter(|r| r.submissions > 1) {
        warnings.push(format!("Merged {} submissions from {:?} (latest answers win)", r.submissions, r.name.raw_name));
    }
    for r in respondents.iter().filter(|r| r.name.matched_member_id.is_none() && !r.ignored && !r.name.raw_name.is_empty()) {
        warnings.push(format!("{:?} matched nobody on the roster; pick them by hand", r.name.raw_name));
    }
    let name_of = |id: &str| roster.iter().find(|m| m.id == id).map(|m| m.name.clone()).unwrap_or_default();

    let mut most_likely = Vec::new();
    let mut survey_says = Vec::new();
    let mut who_wrote_that = Vec::new();
    for col in &columns {
        let prompt = truncate_chars(&col.header, MAX_PROMPT_CHARS);
        match col.kind {
            ColumnKind::MostLikely => {
                let mut tally: BTreeMap<String, u32> = BTreeMap::new();
                let mut votes = Vec::new();
                let mut unmatched = BTreeSet::new();
                let mut anonymous_picks = 0u32;
                for r in &respondents {
                    let Some(cell) = r.cells.get(&col.index) else { continue };
                    let mut seen = HashSet::new();
                    // Addresses go before name-splitting, so `sam+receipts@…` never becomes a vote for Sam.
                    for pick in split_names(&drop_email_words(cell)) {
                        match match_name(&pick, roster).matched_member_id {
                            Some(id) if seen.insert(id.clone()) => match &r.name.matched_member_id {
                                // "Alex or Jordan" is a vote for each: the tally counts exactly the importable votes.
                                Some(voter) => {
                                    *tally.entry(id.clone()).or_default() += 1;
                                    votes.push(MostLikelyVote { voter_member_id: voter.clone(), target_member_id: id });
                                }
                                None => anonymous_picks += 1,
                            },
                            Some(_) => {}
                            None => {
                                unmatched.insert(truncate_chars(&pick, MAX_NAME_CHARS));
                            }
                        }
                    }
                }
                if anonymous_picks > 0 {
                    warnings.push(format!(
                        "{prompt:?}: {anonymous_picks} pick{} from unmatched or ignored responders can't be imported as votes",
                        if anonymous_picks == 1 { "" } else { "s" }
                    ));
                }
                let mut tally: Vec<MemberCount> = tally.into_iter().map(|(member_id, count)| MemberCount { name: name_of(&member_id), member_id, count }).collect();
                tally.sort_by(|a, b| b.count.cmp(&a.count));
                if tally.is_empty() {
                    warnings.push(format!("{prompt:?}: no answers from matched responders named someone on the roster"));
                    continue;
                }
                most_likely.push(MostLikelyCandidate { id: format!("ml-{}", col.index), prompt, tally, votes, unmatched: unmatched.into_iter().collect() });
            }
            ColumnKind::FreeText => {
                let mut items: Vec<(usize, String)> = Vec::new();
                let mut answered = 0u32;
                for (ri, r) in respondents.iter().enumerate() {
                    let Some(cell) = r.cells.get(&col.index) else { continue };
                    // A stray address in a free-text answer is never echoed.
                    let split: Vec<String> = split_items(cell).into_iter().filter(|s| !looks_like_email(s)).collect();
                    if !split.is_empty() {
                        answered += 1;
                    }
                    items.extend(split.into_iter().map(|s| (ri, s)));
                }
                if items.is_empty() {
                    continue;
                }
                let clusters = cluster(&items);
                let top = clusters.first().map_or(0, |c| c.respondents.len());
                if clusters.len() >= 2 && top >= 2 {
                    survey_says.push(SurveySaysCandidate {
                        id: format!("ss-{}", col.index),
                        prompt: prompt.clone(),
                        respondents: answered,
                        answers: clusters
                            .iter()
                            .take(MAX_SURVEY_SAYS_ANSWERS)
                            .map(|c| ClusterPreview {
                                label: truncate_chars(&c.label(), 140),
                                count: c.respondents.len() as u32,
                                variants: c.variants.iter().map(|v| truncate_chars(&v.0, 140)).collect(),
                            })
                            .collect(),
                    });
                } else {
                    warnings.push(format!("{prompt:?}: no answer was shared by 2+ people, so no Survey Says! round"));
                }
                // Standouts: answers only one person gave, longest first, one per author.
                let mut standouts: Vec<(usize, &str)> = clusters
                    .iter()
                    .filter(|c| c.respondents.len() == 1)
                    .filter_map(|c| {
                        let who = *c.respondents.first()?;
                        let text = c.variants.first().map(|v| v.0.as_str())?;
                        Some((who, text))
                    })
                    .filter(|(who, text)| {
                        respondents[*who].name.matched_member_id.is_some() && text.split_whitespace().count() >= 2 && text.chars().count() >= 8
                    })
                    .collect();
                standouts.sort_by(|a, b| b.1.split_whitespace().count().cmp(&a.1.split_whitespace().count()).then(a.0.cmp(&b.0)));
                let mut authors = HashSet::new();
                let mut ids = HashSet::new();
                for (who, text) in standouts {
                    if authors.len() >= MAX_QUOTES_PER_COLUMN {
                        break;
                    }
                    let Some(author) = respondents[who].name.matched_member_id.clone() else { continue };
                    if roster.len() < 2 || !authors.insert(author.clone()) {
                        continue;
                    }
                    let quote = truncate_chars(text, MAX_QUOTE_CHARS);
                    // Keyed by column + quote text, so a GM remap that re-previews keeps the same id (and the GM's edits).
                    let mut id = format!("wwt-{}-{:08x}", col.index, fnv(&quote) as u32);
                    while !ids.insert(id.clone()) {
                        id.push('x');
                    }
                    who_wrote_that.push(WhoWroteThatCandidate {
                        id,
                        prompt: prompt.clone(),
                        decoy_member_ids: decoys_for(&author, &quote, roster),
                        author_name: name_of(&author),
                        author_member_id: author,
                        quote,
                    });
                }
            }
            _ => {}
        }
    }

    FormsPreview {
        columns,
        respondents: respondents
            .into_iter()
            .map(|r| RespondentPreview { name: r.name, raw_names: r.raw_names, ignored: r.ignored, submissions: r.submissions })
            .collect(),
        most_likely,
        survey_says,
        who_wrote_that,
        warnings,
    }
}

// ---------------------------------------------------------------------------
// HTTP handlers (mounted by `gm::router`, so GM listener + `gm_guard` only)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormsCsvPreviewRequest {
    pub csv: String,
    /// GM roster overrides by written name (see [`RespondentPreview::raw_names`]).
    #[serde(default)]
    pub aliases: Vec<AliasOverride>,
}

const MAX_ALIASES: usize = 2 * MAX_ROWS;

/// GM-approved "Most likely to…" item: becomes a `most-likely` survey question
/// plus one survey answer per vote.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MostLikelyInput {
    pub prompt: String,
    #[serde(default)]
    pub votes: Vec<MostLikelyVote>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormsCsvImportRequest {
    #[serde(default)]
    pub most_likely: Vec<MostLikelyInput>,
    #[serde(default)]
    pub survey_says: Vec<SurveySaysInput>,
    #[serde(default)]
    pub who_wrote_that: Vec<WhoWroteThatInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FormsCsvImportResponse {
    pub most_likely: usize,
    pub most_likely_votes: usize,
    pub survey_says: usize,
    pub who_wrote_that: usize,
}

const MAX_MOST_LIKELY_IMPORT: usize = 20;

fn roster_of(store: &crate::store::Store) -> Vec<RosterMember> {
    store.members.iter().map(|m| RosterMember { id: m.id.clone(), name: m.name.clone(), nickname: m.nickname.clone() }).collect()
}

/// `POST /api/gm/forms-csv/preview`: parse + classify in memory; never writes.
pub async fn preview_handler(State(state): State<AppState>, ApiJson(req): ApiJson<FormsCsvPreviewRequest>) -> ApiResult<Json<FormsPreview>> {
    let rows = parse_csv(&req.csv).map_err(CsvError::into_api)?;
    if req.aliases.len() > MAX_ALIASES {
        return Err(ApiError::bad_request("invalid_aliases", "Too many name overrides"));
    }
    let roster = roster_of(&*state.store.lock().await);
    if let Some(a) = req.aliases.iter().find(|a| a.member_id.as_ref().is_some_and(|id| roster.iter().all(|m| &m.id != id))) {
        return Err(ApiError::bad_request("unknown_member", format!("{:?} is mapped to someone not on the roster", one_line(&a.raw_name))));
    }
    Ok(Json(classify_with_aliases(&rows, &roster, &req.aliases)))
}

/// Stable id for an imported question, so re-importing replaces instead of duplicating.
fn most_likely_id(prompt: &str) -> String {
    format!("forms-ml-{:016x}", fnv(&words(prompt).join(" ")))
}

/// `POST /api/gm/forms-csv/import`: validates the GM-approved items and writes
/// them inside the data directory. The Family Feud bank is replaced as a whole;
/// "Most likely to…" questions are upserted into the survey deck (by id, else by
/// prompt) and their votes replace every earlier vote on that question. The
/// three files are written all-or-nothing, survey files first.
pub async fn import_handler(State(state): State<AppState>, ApiJson(req): ApiJson<FormsCsvImportRequest>) -> ApiResult<Json<FormsCsvImportResponse>> {
    if req.most_likely.len() > MAX_MOST_LIKELY_IMPORT {
        return Err(ApiError::bad_request("invalid_import", format!("At most {MAX_MOST_LIKELY_IMPORT} Most Likely To questions")));
    }
    let survey_says = crate::feud::validate_survey_says(req.survey_says)?;
    let mut store = state.store.lock().await;
    let roster: HashSet<&str> = store.members.iter().map(|m| m.id.as_str()).collect();
    let who_wrote_that = crate::feud::validate_who_wrote_that(req.who_wrote_that, &roster)?;

    // Most likely to…: upsert questions, then the votes as survey answers.
    let mut deck: Vec<SurveyQuestionInput> = store.survey_questions.iter().cloned().map(SurveyQuestionInput::from).collect();
    let mut planned: Vec<(String, Vec<MostLikelyVote>)> = Vec::new();
    for (i, q) in req.most_likely.iter().enumerate() {
        let prompt = one_line(&q.prompt);
        if prompt.is_empty() {
            return Err(ApiError::bad_request("invalid_import", format!("Most Likely To {}: empty prompt", i + 1)));
        }
        for v in &q.votes {
            if !roster.contains(v.voter_member_id.as_str()) || !roster.contains(v.target_member_id.as_str()) {
                return Err(ApiError::bad_request("unknown_member", format!("Most Likely To {}: a vote names someone not on the roster", i + 1)));
            }
        }
        let imported_id = most_likely_id(&prompt);
        let key = words(&prompt).join(" ");
        let slot = deck.iter().position(|d| d.id.as_deref() == Some(imported_id.as_str())).or_else(|| {
            deck.iter().position(|d| d.kind == SurveyQuestionKind::MostLikely && d.id.is_some() && words(&d.prompt).join(" ") == key)
        });
        let id = slot.and_then(|k| deck[k].id.clone()).unwrap_or(imported_id);
        let input = SurveyQuestionInput { id: Some(id.clone()), kind: SurveyQuestionKind::MostLikely, prompt, choices: vec![], allow_custom_answer: false };
        match slot {
            Some(k) => deck[k] = input,
            None => deck.push(input),
        }
        planned.push((id, q.votes.clone()));
    }
    let members: HashSet<String> = roster.iter().map(|id| id.to_string()).collect();
    drop(roster);
    let questions = crate::survey::validate_questions(deck)?;
    let now = now_iso();
    let mut answers = store.survey_answers.clone();
    // A re-import replaces the question's whole tally (an empty `votes` clears it).
    let replaced: HashSet<&str> = planned.iter().map(|(qid, _)| qid.as_str()).collect();
    answers.retain(|a| !replaced.contains(a.question_id.as_str()));
    let mut vote_count = 0;
    for (qid, votes) in &planned {
        // One survey answer per (voter, target): "Alex or Jordan" saves a vote for each, matching the preview tally.
        let mut seen = HashSet::new();
        for v in votes.iter().filter(|v| seen.insert((v.voter_member_id.as_str(), v.target_member_id.as_str()))) {
            let member_name = store.member(&v.voter_member_id).map(|m| m.name.clone()).unwrap_or_default();
            answers.push(SurveyAnswer {
                question_id: qid.clone(),
                member_id: v.voter_member_id.clone(),
                member_name,
                selected_choice: None,
                custom_answer: None,
                target_member_id: Some(v.target_member_id.clone()),
                note: None,
                updated_at: now.clone(),
            });
            vote_count += 1;
        }
    }
    crate::survey::prune_answers(&mut answers, &questions, |id| members.contains(id));
    let feud = FeudBank { survey_says, who_wrote_that };

    // Durable first (all three or none), then the in-memory copy.
    store.write_all_or_nothing(&[
        (crate::store::SURVEY_QUESTIONS_FILE, to_json(&questions)?),
        (crate::store::SURVEY_ANSWERS_FILE, to_json(&answers)?),
        (crate::feud::FEUD_FILE, to_json(&feud)?),
    ])?;
    store.survey_questions = questions;
    store.survey_answers = answers;
    store.feud = feud;
    Ok(Json(FormsCsvImportResponse {
        most_likely: planned.len(),
        most_likely_votes: vote_count,
        survey_says: store.feud.survey_says.len(),
        who_wrote_that: store.feud.who_wrote_that.len(),
    }))
}

fn to_json<T: Serialize>(v: &T) -> ApiResult<Vec<u8>> {
    serde_json::to_vec_pretty(v).map_err(ApiError::internal)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roster() -> Vec<RosterMember> {
        let m = |id: &str, name: &str, nick: Option<&str>| RosterMember { id: id.into(), name: name.into(), nickname: nick.map(Into::into) };
        vec![
            m("grandma-rose", "Grandma Rose", Some("Nana")),
            m("grandpa-hal", "Grandpa Hal", Some("Pops")),
            m("mom-claire", "Mom (Claire)", None),
            m("dad-dave", "Dad (Dave)", None),
            m("aunt-maya", "Aunt Maya", None),
            m("uncle-leo", "Uncle Leo", None),
            m("cousin-sam", "Sam", None),
            m("cousin-zoe", "Zoe", None),
        ]
    }

    #[test]
    fn rfc4180_bom_crlf_escapes_multiline_and_empty_cells() {
        let csv = "\u{FEFF} Timestamp ,Name,\"Name something you pack\"\r\n\
                   2026/12/01,Zoe,\"1. Passport\n2. \"\"Lucky\"\" socks\n3. Snacks 🍿\"\r\n\
                   2026/12/02,,\r\n\
                   \r\n\
                   2026/12/03,\u{2019}Sam\u{2019},plain";
        let rows = parse_csv(csv).unwrap();
        assert_eq!(rows.len(), 4, "blank line dropped, empty-cell row kept");
        assert_eq!(rows[0][0], " Timestamp ", "parser keeps cells; the classifier trims headers");
        assert_eq!(rows[1][2], "1. Passport\n2. \"Lucky\" socks\n3. Snacks 🍿");
        assert_eq!(rows[2], vec!["2026/12/02", "", ""]);
        assert_eq!(rows[3][1], "\u{2019}Sam\u{2019}");
        // Quoted empty field and trailing quoted field without newline.
        assert_eq!(parse_csv("a,\"\"\n\"x,y\",\"\"").unwrap(), vec![vec!["a", ""], vec!["x,y", ""]]);
        // A lone LF and a lone CR inside quotes both become \n.
        assert_eq!(parse_csv("\"a\rb\"").unwrap(), vec![vec!["a\nb"]]);
    }

    #[test]
    fn rfc4180_rejects_malformed_and_oversized() {
        assert_eq!(parse_csv("a,\"open\nnever closed"), Err(CsvError::UnclosedQuote { line: 1 }));
        assert_eq!(parse_csv("a,b\nc,\"x\"y"), Err(CsvError::StrayQuote { line: 2 }));
        assert_eq!(parse_csv("a,b\"c"), Err(CsvError::StrayQuote { line: 1 }));
        assert_eq!(parse_csv(""), Err(CsvError::Empty));
        assert_eq!(parse_csv("\u{FEFF}\r\n\r\n"), Err(CsvError::Empty));
        let big = "a".repeat(MAX_CSV_BYTES + 1);
        assert_eq!(parse_csv(&big), Err(CsvError::TooLarge));
        assert_eq!(parse_csv(&",".repeat(MAX_COLUMNS + 1)), Err(CsvError::TooManyColumns));
    }

    #[test]
    fn fuzzy_alias_matching() {
        let r = roster();
        let id = |raw: &str| match_name(raw, &r).matched_member_id;
        assert_eq!(id("Grandma Rose").as_deref(), Some("grandma-rose"));
        assert_eq!(match_name("grandma rose", &r).confidence, 1.0);
        assert_eq!(id("Nana").as_deref(), Some("grandma-rose"));
        assert_eq!(id("rose").as_deref(), Some("grandma-rose"));
        assert_eq!(id("Claire").as_deref(), Some("mom-claire"));
        assert_eq!(id("mom").as_deref(), Some("mom-claire"));
        assert_eq!(id("Dave!").as_deref(), Some("dad-dave"));
        assert_eq!(id("Sammy").as_deref(), Some("cousin-sam"), "prefix alias");
        assert_eq!(id("Zoe 💅").as_deref(), Some("cousin-zoe"));
        assert_eq!(id("Grand"), None, "too vague: both grandparents");
        assert_eq!(id("Bartholomew"), None);
        assert_eq!(id(""), None);
        assert!(match_name("Claire", &r).confidence < 1.0);
    }

    #[test]
    fn splits_names_and_items() {
        assert_eq!(split_names("Uncle Leo or Zoe & Sam/Dad, mom and Nana"), vec!["Uncle Leo", "Zoe", "Sam", "Dad", "mom", "Nana"]);
        assert_eq!(split_items("1. Passport\n2. Phone charger\n3. Snacks"), vec!["Passport", "Phone charger", "Snacks"]);
        assert_eq!(split_items("1) socks 2) passport 3) the dog."), vec!["socks", "passport", "the dog"]);
        assert_eq!(split_items("Passport, phone, snacks"), vec!["Passport", "phone", "snacks"]);
        assert_eq!(split_items("- Bread\n- Milk"), vec!["Bread", "Milk"]);
        assert_eq!(
            split_items("Close the door, Leo, I can see your browser history from here"),
            vec!["Close the door, Leo, I can see your browser history from here"],
            "long comma prose stays one answer"
        );
        assert_eq!(split_items("Mile 1. Then 3. tired"), vec!["Mile 1. Then 3. tired"], "non-sequential numbers are prose");
        assert!(split_items("   ").is_empty());
    }

    #[test]
    fn answer_keys_fold_near_duplicates() {
        assert_eq!(answer_key("The Passports!"), answer_key("passport"));
        assert_eq!(answer_key("My phone charger 🔌"), answer_key("phone chargers"));
        assert_eq!(answer_key("Grandma\u{2019}s cookies"), answer_key("grandmas cookie"));
        assert_eq!(answer_key("Parties"), answer_key("party"));
        assert_ne!(answer_key("monkeys"), answer_key("monkey business"));
        assert!(near(&answer_key("passport"), &answer_key("pasport")));
        assert!(!near(&answer_key("cat"), &answer_key("car")));
    }

    #[test]
    fn classify_merges_duplicates_and_builds_candidates() {
        let csv = "Timestamp,Name,Email Address,Who is most likely to go MIA for 6 months?,Name something you'd pack for a trip,If your refrigerator could talk...\n\
            1,Grandma Rose,rose@example.test,Uncle Leo,\"1. Passport\n2. Snacks\",\"Please stop opening me at 2am\"\n\
            2,Pops,hal@example.test,Leo or Zoe,\"passports, toothbrush\",\n\
            3,Claire,claire@example.test,Zoe & Sam,\"1. Passport 2. Sunscreen\",\"Your leftovers have leftovers\"\n\
            4,Sam,sam@example.test,Uncle Leo,Snacks,\"I'm cold\"\n\
            5,grandma rose,rose@example.test,Zoe,,\"Please stop opening me at 2am, Rose, and close the door\"\n\
            6,Bartholomew,b@example.test,Nobody,Toothbrush,\n";
        let rows = parse_csv(csv).unwrap();
        let p = classify(&rows, &roster());
        let kinds: Vec<ColumnKind> = p.columns.iter().map(|c| c.kind).collect();
        assert_eq!(kinds, [ColumnKind::Timestamp, ColumnKind::Name, ColumnKind::Contact, ColumnKind::MostLikely, ColumnKind::FreeText, ColumnKind::FreeText]);
        let json = serde_json::to_string(&p).unwrap();
        assert!(!json.contains("example.test"), "emails are never echoed");

        // 6 rows → 5 respondents (Grandma Rose merged), one unmatched.
        assert_eq!(p.respondents.len(), 5);
        let rose = p.respondents.iter().find(|r| r.name.matched_member_id.as_deref() == Some("grandma-rose")).unwrap();
        assert_eq!(rose.submissions, 2);
        assert!(p.warnings.iter().any(|w| w.contains("Merged 2")));
        assert!(p.warnings.iter().any(|w| w.contains("Bartholomew")));

        // Latest answer wins for Rose: Zoe (not Uncle Leo).
        let ml = &p.most_likely[0];
        assert_eq!(ml.prompt, "Who is most likely to go MIA for 6 months?");
        let count = |id: &str| ml.tally.iter().find(|t| t.member_id == id).map_or(0, |t| t.count);
        assert_eq!((count("uncle-leo"), count("cousin-zoe"), count("cousin-sam")), (2, 3, 1));
        assert!(ml.votes.contains(&MostLikelyVote { voter_member_id: "grandma-rose".into(), target_member_id: "cousin-zoe".into() }));
        assert!(ml.votes.contains(&MostLikelyVote { voter_member_id: "mom-claire".into(), target_member_id: "cousin-zoe".into() }));
        assert!(ml.votes.contains(&MostLikelyVote { voter_member_id: "mom-claire".into(), target_member_id: "cousin-sam".into() }), "\"Zoe & Sam\" votes for both");
        assert_eq!(ml.votes.len(), 6, "one vote per matched pick; the unmatched respondent casts none");
        let tallied: u32 = ml.tally.iter().map(|t| t.count).sum();
        assert_eq!(tallied as usize, ml.votes.len(), "the tally is exactly the importable votes");
        assert_eq!(ml.unmatched, vec!["Nobody"]);

        // Survey Says: Rose's later row left this blank, so her first answer stands.
        let ss = &p.survey_says[0];
        assert_eq!(ss.answers[0].label, "Passport");
        assert_eq!(ss.answers[0].count, 3);
        assert_eq!(ss.respondents, 5);
        assert!(ss.answers[0].variants.iter().any(|v| v == "passports"));

        // Who Wrote That: standout quotes with a matched author and 3 decoys, never the author.
        assert!(!p.who_wrote_that.is_empty());
        for w in &p.who_wrote_that {
            assert_eq!(w.decoy_member_ids.len(), 3);
            assert!(!w.decoy_member_ids.contains(&w.author_member_id));
        }
        assert!(p.who_wrote_that.iter().any(|w| w.quote == "Your leftovers have leftovers" && w.author_member_id == "mom-claire"));
        assert!(p.who_wrote_that.iter().all(|w| w.quote != "I'm cold" || w.author_member_id == "cousin-sam"));
    }

    #[test]
    fn pr43_alias_overrides_cover_every_merged_alias_and_never_split_a_respondent() {
        // "Grandma Rose" and "Nana" (her nickname) are one person who submitted twice.
        let csv = "Timestamp,Name,Name something you pack,If your fridge could talk...
            1,Grandma Rose,Passport,Please stop opening me at 2am
            2,Nana,,Close the door you absolute menace
            3,Zoe,passport,
            4,Sam,Snacks,
";
        let rows = parse_csv(csv).unwrap();
        let base = classify(&rows, &roster());
        let rose = base.respondents.iter().find(|r| r.name.matched_member_id.as_deref() == Some("grandma-rose")).unwrap();
        assert_eq!((rose.submissions, rose.raw_names.clone()), (2, vec!["Grandma Rose".to_string(), "Nana".to_string()]));
        assert!(base.who_wrote_that.iter().any(|w| w.author_member_id == "grandma-rose"));
        let passport = |p: &FormsPreview| p.survey_says[0].answers.iter().find(|a| a.label == "Passport").map(|a| a.count);

        // Ignoring only the first alias is how the bug leaked: "Nana" still matched Rose and got quoted.
        let first_only = classify_with_aliases(&rows, &roster(), &[AliasOverride { raw_name: "Grandma Rose".into(), member_id: None, group: None }]);
        assert!(first_only.who_wrote_that.iter().any(|w| w.author_member_id == "grandma-rose"), "regression guard for the old client");

        // Every alias, one group: anonymous, never quoted, and still ONE respondent.
        let ignore_all: Vec<AliasOverride> = rose
            .raw_names
            .iter()
            .map(|n| AliasOverride { raw_name: n.clone(), member_id: None, group: Some(rose.name.raw_name.clone()) })
            .collect();
        let ignored = classify_with_aliases(&rows, &roster(), &ignore_all);
        assert!(ignored.who_wrote_that.iter().all(|w| w.author_member_id != "grandma-rose"), "{:?}", ignored.who_wrote_that);
        assert_eq!(ignored.respondents.len(), base.respondents.len(), "not split into two anonymous people");
        let anon = ignored.respondents.iter().find(|r| r.ignored).unwrap();
        assert_eq!((anon.submissions, anon.name.matched_member_id.clone()), (2, None));
        assert_eq!(passport(&ignored), passport(&base), "Survey Says! totals are not inflated");
        assert_eq!(ignored.survey_says[0].respondents, base.survey_says[0].respondents);
        assert!(ignored.warnings.iter().all(|w| !w.contains("matched nobody")), "an ignored responder is not nagged about");

        // Remap every alias: all of Rose's answers move to Aunt Maya, none stay with Rose.
        let remap: Vec<AliasOverride> =
            rose.raw_names.iter().map(|n| AliasOverride { raw_name: n.clone(), member_id: Some("aunt-maya".into()), group: None }).collect();
        let moved = classify_with_aliases(&rows, &roster(), &remap);
        assert!(moved.who_wrote_that.iter().all(|w| w.author_member_id != "grandma-rose"));
        assert_eq!(moved.who_wrote_that.iter().filter(|w| w.author_member_id == "aunt-maya").count(), 1, "one quote per author per column");
        let maya = moved.respondents.iter().find(|r| r.name.matched_member_id.as_deref() == Some("aunt-maya")).unwrap();
        assert_eq!((maya.submissions, maya.name.confidence), (2, 1.0));
        assert_eq!(passport(&moved), passport(&base));

        // Quote ids are keyed by column + text, so a remap re-preview keeps them (and the GM's edits).
        let ids = |p: &FormsPreview| p.who_wrote_that.iter().map(|w| (w.quote.clone(), w.id.clone())).collect::<BTreeMap<_, _>>();
        let (a, b) = (ids(&base), ids(&moved));
        for (quote, id) in &b {
            if let Some(old) = a.get(quote) {
                assert_eq!(old, id, "{quote}");
            }
        }
        // Overrides match on the matcher's words: case, punctuation and emoji don't matter.
        let loose = classify_with_aliases(&rows, &roster(), &[AliasOverride { raw_name: "  NANA!! 🧓".into(), member_id: Some("aunt-maya".into()), group: None }]);
        assert!(loose.respondents.iter().any(|r| r.name.matched_member_id.as_deref() == Some("aunt-maya") && r.raw_names == ["Nana"]));
    }

    #[test]
    fn pr43_ignoring_a_merged_respondent_covers_an_alias_longer_than_80_chars() {
        // Zoe submitted once as "Zoe" and once under a 100+ char alias (cut mid-word at 80 for display).
        let long = format!("Zoe {}", "the unstoppable karaoke queen of every single family reunion since nineteen ninety nine");
        assert!(long.chars().count() > MAX_NAME_CHARS);
        let csv = format!(
            "Name,If your fridge could talk...,Who is most likely to nap?
Zoe,Stop eating the cheese,Sam
\"{long}\",Close the door please,Uncle Leo
Claire,Why is there a sock in here,Sam
Sam,Help me,Zoe
"
        );
        let rows = parse_csv(&csv).unwrap();
        let base = classify(&rows, &roster());
        let zoe = base.respondents.iter().find(|r| r.name.matched_member_id.as_deref() == Some("cousin-zoe")).unwrap();
        assert_eq!(zoe.submissions, 2, "both rows merge into Zoe");
        assert_eq!(zoe.raw_names.len(), 2);
        assert_eq!(zoe.raw_names[1], long, "the long alias is echoed back whole, never cut at 80");
        assert!(base.who_wrote_that.iter().any(|w| w.author_member_id == "cousin-zoe"));

        // The GM ignores the respondent: the client sends exactly what it was shown.
        let ignore: Vec<AliasOverride> = zoe
            .raw_names
            .iter()
            .map(|n| AliasOverride { raw_name: n.clone(), member_id: None, group: Some(zoe.name.raw_name.clone()) })
            .collect();
        let ignored = classify_with_aliases(&rows, &roster(), &ignore);
        assert!(ignored.respondents.iter().all(|r| r.name.matched_member_id.as_deref() != Some("cousin-zoe")), "{:?}", ignored.respondents);
        assert!(ignored.who_wrote_that.iter().all(|w| w.author_member_id != "cousin-zoe"), "zero quotes attributed to Zoe");
        assert!(ignored.most_likely[0].votes.iter().all(|v| v.voter_member_id != "cousin-zoe"), "an ignored responder casts no vote");
        let anon = ignored.respondents.iter().find(|r| r.ignored).unwrap();
        assert_eq!(anon.submissions, 2, "both rows, ONE anonymous respondent");
        assert_eq!(ignored.respondents.len(), base.respondents.len());

        // Remapping works the same way.
        let remap: Vec<AliasOverride> =
            zoe.raw_names.iter().map(|n| AliasOverride { raw_name: n.clone(), member_id: Some("aunt-maya".into()), group: None }).collect();
        let moved = classify_with_aliases(&rows, &roster(), &remap);
        assert!(moved.respondents.iter().all(|r| r.name.matched_member_id.as_deref() != Some("cousin-zoe")));
        // The client sends the full spelling it was shown; it keys the same.
        let full = classify_with_aliases(&rows, &roster(), &[AliasOverride { raw_name: long.clone(), member_id: None, group: None }]);
        assert!(full.respondents.iter().any(|r| r.ignored && r.submissions == 1));
    }

    #[test]
    fn pr43_multi_target_most_likely_votes_match_the_tally() {
        let csv = "Name,Who is most likely to nap?
Zoe,Uncle Leo or Sam
Claire,Sam
Bartholomew,Zoe
";
        let p = classify(&parse_csv(csv).unwrap(), &roster());
        let ml = &p.most_likely[0];
        let vote = |voter: &str, target: &str| MostLikelyVote { voter_member_id: voter.into(), target_member_id: target.into() };
        assert_eq!(ml.votes, vec![vote("cousin-zoe", "uncle-leo"), vote("cousin-zoe", "cousin-sam"), vote("mom-claire", "cousin-sam")]);
        let tally: Vec<(&str, u32)> = ml.tally.iter().map(|t| (t.member_id.as_str(), t.count)).collect();
        assert_eq!(tally, [("cousin-sam", 2), ("uncle-leo", 1)], "Bartholomew matched nobody, so his pick isn't tallied");
        assert!(p.warnings.iter().any(|w| w.contains("1 pick from unmatched or ignored responders")), "{:?}", p.warnings);
    }

    #[test]
    fn classify_without_name_column_is_anonymous() {
        let rows = parse_csv("Timestamp,Name something a cat does\n1,knocks stuff over\n2,Knocks stuff over!\n3,stares\n").unwrap();
        let p = classify(&rows, &roster());
        assert!(p.who_wrote_that.is_empty());
        assert_eq!(p.survey_says[0].answers[0].count, 2);
        assert!(p.warnings.iter().any(|w| w.contains("No Name column")));
    }

    #[test]
    fn fix1_email_columns_are_detected_by_header_or_content_and_never_echoed() {
        for h in ["EmailAddress", "email_address", "Your Email", "E-mail", "Email Address"] {
            assert_eq!(column_kind(h), ColumnKind::Contact, "{h}");
        }
        assert_eq!(column_kind("Name something the mail carrier brings"), ColumnKind::FreeText);
        // 2 identical + 1 different synthetic address would otherwise cluster into a Survey Says! round.
        let csv = "Timestamp,Name,EmailAddress,How do we reach you?,Name something you pack\n\
            1,Zoe,same@example.test,same@example.test,Passport\n\
            2,Sam,same@example.test,same@example.test,passport\n\
            3,Nana,other@example.test,call me maybe,\"Snacks, other@example.test\"\n";
        let p = classify(&parse_csv(csv).unwrap(), &roster());
        let kinds: Vec<ColumnKind> = p.columns.iter().map(|c| c.kind).collect();
        assert_eq!(kinds, [ColumnKind::Timestamp, ColumnKind::Name, ColumnKind::Contact, ColumnKind::Contact, ColumnKind::FreeText]);
        assert_eq!(p.survey_says.len(), 1, "only the pack question becomes a round");
        assert_eq!(p.survey_says[0].prompt, "Name something you pack");
        let json = serde_json::to_string(&p).unwrap();
        assert!(!json.contains("example.test") && !json.contains('@'), "no address is echoed: {json}");
        // A respondent who typed an address as their name is hidden, not echoed.
        assert_eq!(match_name("<who@example.test>", &roster()).raw_name, EMAIL_HIDDEN);
        assert!(looks_like_email("mailto:a@b.co") && !looks_like_email("@handle") && !looks_like_email("a@b"));
    }

    #[test]
    fn fix2_contact_headers_need_a_whole_email_token() {
        for h in ["EmailAddress", "email_address", "E-Mail", "EMail", "Emails", "Your e mail", "PhoneNumber"] {
            assert_eq!(column_kind(h), ColumnKind::Contact, "{h}");
        }
        assert_eq!(column_kind("Who is most likely to forget their voicemail PIN?"), ColumnKind::MostLikely);
        for h in ["Name something you'd send by airmail", "Biggest blackmail material on the family?", "Gmail or Hotmail?"] {
            assert_eq!(column_kind(h), ColumnKind::FreeText, "{h}");
        }
        assert_eq!(header_tokens("EmailAddress"), ["email", "address"]);
        assert_eq!(header_tokens("E-Mail"), ["e", "mail"]);
        assert_eq!(header_tokens("voicemail"), ["voicemail"]);
    }

    #[test]
    fn fix2_addresses_are_found_around_every_at_sign() {
        for s in ["alias@example.test...thanks", "(alias@example.test)!", "hi sam+receipts@example.test.", "x,a.b-c@sub.example.test"] {
            assert!(looks_like_email(s), "{s}");
        }
        for s in ["@handle", "a@b", "a@.test", "...@example.test", "meet @ 3pm", "a@b..c"] {
            assert!(!looks_like_email(s), "{s}");
        }
        assert_eq!(drop_email_words("Zoe, sam+receipts@example.test or Leo"), "Zoe, , or Leo");
        assert_eq!(drop_email_words("Zoe/alias@example.test...thanks & Leo"), "Zoe/, & Leo");
        assert_eq!(split_names(&drop_email_words("alias@example.test...thanks")), Vec::<String>::new());
        assert_eq!(split_names(&drop_email_words("sam+receipts@example.test")), Vec::<String>::new());
    }

    #[test]
    fn fix9_rfc5322_local_part_chars_stay_in_the_address() {
        for s in ["alias!@example.test", "a#b$c%d&e'f*g+h-i/j=k?l^m_n`o{p|q}r~s.t@example.test"] {
            let spans = email_spans(s);
            assert_eq!((spans.len(), spans.first().cloned()), (1, Some(0..s.len())), "{s}");
        }
        assert_eq!(split_names(&drop_email_words("alias!@example.test")), Vec::<String>::new());
        assert_eq!(split_names(&drop_email_words("x#y$z'q*w=e?r^t`u{i|o}p~@example.test")), Vec::<String>::new());
        assert_eq!(drop_email_words("Zoe, alias!@example.test or Leo"), "Zoe, , or Leo");
    }
}
