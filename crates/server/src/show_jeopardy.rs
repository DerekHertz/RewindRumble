//! DER-77 Personal Jeopardy: Act 3's climax. One board of 3–4 categories ×
//! 200 / 400 / 600, built from what the family already submitted (quotes,
//! photos, receipts, the pregame survey) with built-in clues filling any gap,
//! played Team Gold vs Team Coral with the Act 3 teams.
//!
//! board --pick--> clue --rep buzz--> answering --correct--> revealed
//!                  |                    `--wrong--> rebound (the other team's rep) --judge--> revealed
//!                  `--skip ("Reveal & Skip")--> revealed
//! revealed --back--> board, or (last clue) the round's reveal (`done`)
//!
//! The answer key never reaches a room socket: the public grid only says
//! which squares are solved, and `revealedAnswer` exists only once a clue is
//! over. The whole key rides the GM's cues. The round is host-paced (no
//! countdown, no live picks, no auto-advance) and pays once, at its reveal:
//! each clue won is credited, as it is judged, to the players on the winning
//! team at that moment (see `TeamCredits`), and the reveal pays exactly those
//! credits. Room input (the buzz) never bumps `version`.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::{
    clean_text, mix, shuffled, AnswerKey, ChoiceRound, Outcome, QuizAct, QuizStage, RevealData, RoundState, RoundStep, Run, Scored, SeatRef, ShowCtx,
    ShowEngine, ShowError, ShowGmCommand, ShowMedia, Stage,
};
use super::feud_play::{deal_new_seats, FeudTeam, FeudTeamScores, FeudTeams, TeamCredits};
use crate::model::{AssignedAct, MediaKind, PromptCategory, SubmissionItem, SubmissionStatus, SurveyQuestionKind};

/// The value of each row (one clue per category per row).
pub const JEOPARDY_VALUES: [u32; 4] = [200, 400, 600, 800];
pub const MIN_JEOPARDY_CATEGORIES: usize = 3;
pub const MAX_JEOPARDY_CATEGORIES: usize = 5;
const CLUE_CHARS: usize = 220;
const ANSWER_CHARS: usize = 160;
const EXCERPT_CHARS: usize = 90;

#[derive(Debug, Clone, PartialEq)]
pub(super) struct JeopardyClue {
    pub(super) prompt_id: Option<String>,
    pub(super) nominator: Option<String>,
    pub(super) value: u32,
    pub(super) clue: String,
    pub(super) answer: String,
    pub(super) media: Option<ShowMedia>,
    /// The member the clue is about: they cannot buzz on it.
    pub(super) subject: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct JeopardyCategory {
    pub(super) title: String,
    pub(super) clues: Vec<JeopardyClue>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JeopardyPhase {
    /// The grid: the GM opens a square.
    #[default]
    Board,
    /// The clue is up; the two reps race to buzz.
    Clue,
    /// A rep buzzed and is answering out loud.
    Answering,
    /// The first team missed: the other team's rep gets one try.
    Rebound,
    /// The clue is over and its answer is public.
    Revealed,
    /// Every square is done (or the GM ended it): the round's reveal.
    Done,
}

/// One square on the public grid.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JeopardySquare {
    pub value: u32,
    pub solved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub winner_team: Option<FeudTeam>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JeopardyColumn {
    pub title: String,
    pub clues: Vec<JeopardySquare>,
}

/// The open clue as the room sees it (never its answer or subject).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JeopardyActiveClue {
    pub category: usize,
    pub row: usize,
    pub category_title: String,
    pub value: u32,
    pub clue: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<ShowMedia>,
    /// This opening of the clue (counts up with every pick), so a
    /// buzz sent for a clue that was skipped can never claim the next one.
    pub clue_seq: u64,
}

/// How the last clue ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JeopardyResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub winner_team: Option<FeudTeam>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seat_id: Option<String>,
    pub value: u32,
}

/// The public board (`QuizView.jeopardy`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JeopardyPublicState {
    pub phase: JeopardyPhase,
    pub categories: Vec<JeopardyColumn>,
    /// The team choosing the next square, with a connected picker on the board.
    pub picking_team: FeudTeam,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picking_seat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active: Option<JeopardyActiveClue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faceoff_gold_seat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faceoff_coral_seat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buzzed_seat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buzzed_team: Option<FeudTeam>,
    /// Teams that already missed the open clue.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tried_teams: Vec<FeudTeam>,
    /// Only once the clue is over (`revealed`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revealed_answer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nominator_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_result: Option<JeopardyResult>,
    pub clues_left: usize,
    pub teams: FeudTeams,
    /// Jeopardy points each team won on this board.
    pub team_scores: FeudTeamScores,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JeopardyHostClue {
    pub value: u32,
    pub clue: String,
    pub answer: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject_seat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<ShowMedia>,
    pub solved: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JeopardyHostCategory {
    pub title: String,
    pub clues: Vec<JeopardyHostClue>,
}

/// GM-only: the whole answer key, and which square is open.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JeopardyHostBoard {
    pub categories: Vec<JeopardyHostCategory>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_category: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_row: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct JeopardyPlay {
    pub(super) phase: JeopardyPhase,
    picking: FeudTeam,
    picker: Option<String>,
    pick_counts: BTreeMap<String, u32>,
    active: Option<(usize, usize)>,
    /// Finished squares and who won each.
    solved: BTreeMap<(usize, usize), Option<FeudTeam>>,
    buzzed: Option<String>,
    buzzed_team: Option<FeudTeam>,
    tried: BTreeSet<FeudTeam>,
    pub(super) gold_rep: Option<String>,
    pub(super) coral_rep: Option<String>,
    /// Each clue won, credited to the players who won it.
    pub(super) credits: TeamCredits,
    last: Option<JeopardyResult>,
    /// Seats that answered at least one clue right (Finale stats).
    correct: BTreeSet<String>,
    /// Bumped by every pick: the open clue's `clueSeq`.
    clue_seq: u64,
}

impl Default for JeopardyPlay {
    fn default() -> Self {
        JeopardyPlay {
            phase: JeopardyPhase::Board,
            picking: FeudTeam::Gold,
            picker: None,
            pick_counts: BTreeMap::new(),
            active: None,
            solved: BTreeMap::new(),
            buzzed: None,
            buzzed_team: None,
            tried: BTreeSet::new(),
            gold_rep: None,
            coral_rep: None,
            credits: TeamCredits::default(),
            last: None,
            correct: BTreeSet::new(),
            clue_seq: 0,
        }
    }
}

impl JeopardyPlay {
    /// The board as a revisit finds it: solved squares, scores and
    /// the picking team kept; an open clue closed (its answer was never shown).
    pub(super) fn park(&mut self) {
        self.phase = JeopardyPhase::Board;
        self.active = None;
        self.buzzed = None;
        self.buzzed_team = None;
        self.tried.clear();
        self.gold_rep = None;
        self.coral_rep = None;
    }

    pub(super) fn hint(&self) -> &'static str {
        match self.phase {
            JeopardyPhase::Board => "Tap an open square to read it (End Jeopardy when you're done)",
            JeopardyPhase::Clue => "Read the clue: the two reps race to buzz (Swap Rep, or Reveal & Skip if nobody knows)",
            JeopardyPhase::Answering => "They're answering: CORRECT or WRONG",
            JeopardyPhase::Rebound => "Rebound! The other rep answers: REBOUND CORRECT or NO ONE GOT IT",
            JeopardyPhase::Revealed => "Back to the board",
            JeopardyPhase::Done => "Next: on to Act 5",
        }
    }

    pub(super) fn rep(&self, team: FeudTeam) -> Option<&str> {
        match team {
            FeudTeam::Gold => self.gold_rep.as_deref(),
            FeudTeam::Coral => self.coral_rep.as_deref(),
        }
    }

    /// Reps race only while a clue waits for its first buzz.
    pub(super) fn reps_live(&self) -> bool {
        self.phase == JeopardyPhase::Clue
    }

    /// The team that answers next on the open clue once someone
    /// buzzed (`answering`: the other team, unless it already tried;
    /// `rebound`: the team answering), and whether it is already answering.
    fn next_team(&self) -> Option<(FeudTeam, bool)> {
        match self.phase {
            JeopardyPhase::Answering => self.buzzed_team.map(FeudTeam::other).filter(|t| !self.tried.contains(t)).map(|t| (t, false)),
            JeopardyPhase::Rebound => self.buzzed_team.map(|t| (t, true)),
            _ => None,
        }
    }

    fn set_rep(&mut self, team: FeudTeam, rep: Option<String>) {
        match team {
            FeudTeam::Gold => self.gold_rep = rep,
            FeudTeam::Coral => self.coral_rep = rep,
        }
    }
}

// ---------------------------------------------------------------------------
// Building the board
// ---------------------------------------------------------------------------

/// One candidate clue before it gets a value.
#[derive(Debug, Clone, PartialEq)]
struct Draft {
    prompt_id: Option<String>,
    nominator: Option<String>,
    tier: u8,
    clue: String,
    answer: String,
    media: Option<ShowMedia>,
    subject: Option<String>,
}

fn draft(clue: String, answer: String, media: Option<ShowMedia>, subject: Option<String>) -> Draft {
    Draft { prompt_id: None, nominator: None, tier: 1, clue: clean_text(&clue, CLUE_CHARS), answer: clean_text(&answer, ANSWER_CHARS), media, subject }
}

/// Fun built-in clues: they need no submissions and are about nobody.
const BUILTIN: [(&str, [(&str, &str); 3]); 4] = [
    (
        "Game Night 101",
        [
            ("The host shouts this right before a Family Feud answer flips", "Survey says!"),
            ("In Jeopardy, every response is phrased as one of these", "A question"),
            ("Three of these on a Family Feud board hand the other team a steal", "Strikes"),
        ],
    ),
    (
        "Rewind Rumble Lore",
        [
            ("Act 3 has the whole family fuel and launch this to save 2026", "The rocket"),
            ("Everyone's goals for the year land on one of these 5×5 cards in Act 5", "A Goal Bingo card"),
            ("In Act 2 the video stops on this, so you can guess what happens next", "A freeze frame"),
        ],
    ),
    (
        "Holiday Chaos",
        [
            ("Leftovers live here for a week before anyone dares open them", "The fridge"),
            ("It gets 400 new messages while you're in the shower", "The family group chat"),
            ("The board game most likely to end a family friendship", "Monopoly"),
        ],
    ),
    (
        "Pop Culture Throwback",
        [
            ("This frozen queen told everyone to “Let It Go”", "Elsa"),
            ("The number of Infinity Stones Thanos collected", "Six"),
            ("This 1980s puzzle has six colored faces and baffled everyone's uncle", "The Rubik's Cube"),
        ],
    ),
];

/// What a name becomes on a public clue.
const BLANK: &str = "___";

/// The words that would give away who `id` is: their roster name and
/// nickname: whole (any non-empty length, so a 1-char nickname like "Q" is
/// blanked too) and word by word (2+ characters each).
pub(super) fn name_words(id: &str, members: &[(String, String)], nicknames: &BTreeMap<String, String>) -> Vec<String> {
    let names = members.iter().filter(|(m, _)| m == id).map(|(_, n)| n.as_str()).chain(nicknames.get(id).map(String::as_str));
    let mut out: Vec<String> = Vec::new();
    for name in names {
        let name = name.trim();
        if !name.is_empty() {
            out.push(name.to_string());
        }
        out.extend(name.split(|c: char| !c.is_alphanumeric()).filter(|w| w.chars().count() >= 2).map(str::to_string));
    }
    out
}

/// Blanks every whole-word, case-insensitive match of any of `names` in
/// `text` (longest name first), so a public clue never names its answer.
pub(super) fn redact(text: &str, names: &[String]) -> String {
    let mut names: Vec<&String> = names.iter().collect();
    names.sort_by(|a, b| b.chars().count().cmp(&a.chars().count()).then_with(|| a.cmp(b)));
    names.dedup();
    names.into_iter().fold(text.to_string(), |out, name| redact_one(&out, name))
}

/// One name. The match runs on each of `text`'s chars lowercased and maps
/// back to `text`'s own char boundaries: lowercasing can change a char's
/// length (`İ` becomes two chars), so byte offsets of a lowercased copy would
/// slice `text` mid-char.
fn redact_one(text: &str, name: &str) -> String {
    let want: Vec<char> = name.chars().flat_map(char::to_lowercase).collect();
    if want.is_empty() {
        return text.to_string();
    }
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let lower: Vec<Vec<char>> = chars.iter().map(|(_, c)| c.to_lowercase().collect()).collect();
    let word = |i: usize| chars.get(i).is_some_and(|(_, c)| c.is_alphanumeric());
    // The char index just past `want` spelled from char `i` on, ending on a whole char.
    let spelled_from = |i: usize| {
        let (mut j, mut k) = (i, 0);
        while k < want.len() {
            let l = lower.get(j)?;
            if want.get(k..k + l.len()) != Some(l.as_slice()) {
                return None;
            }
            k += l.len();
            j += 1;
        }
        Some(j)
    };
    let mut out = String::with_capacity(text.len());
    let (mut i, mut copied) = (0, 0);
    while i < chars.len() {
        let hit = (i == 0 || !word(i - 1)).then(|| spelled_from(i)).flatten().filter(|j| !word(*j));
        if let Some(j) = hit {
            out.push_str(&text[copied..chars[i].0]);
            out.push_str(BLANK);
            copied = chars.get(j).map_or(text.len(), |(b, _)| *b);
            i = j;
        } else {
            i += 1;
        }
    }
    out.push_str(&text[copied..]);
    out
}

/// Up to 3 drafts for one category, spreading the subjects (a different
/// member on each row when the pool allows), seeded by the run's nonce.
fn take_three(pool: Vec<Draft>, seed: u64) -> (Vec<Draft>, Vec<Draft>) {
    let mut pool = shuffled(pool, seed);
    let mut picked: Vec<Draft> = Vec::new();
    // Never trade an explicit pick for a fresh subject in a lower tier.
    while picked.len() < 3 && !pool.is_empty() {
        let (index, _) = pool.iter().enumerate().min_by_key(|(_, d)| {
            let repeat = d.subject.is_some() && picked.iter().any(|p| p.subject == d.subject);
            (d.tier, repeat)
        }).unwrap();
        picked.push(pool.remove(index));
    }
    (picked, pool)
}

fn category(title: &str, drafts: Vec<Draft>) -> JeopardyCategory {
    JeopardyCategory {
        title: title.to_string(),
        clues: drafts
            .into_iter()
            .zip(JEOPARDY_VALUES)
            .map(|(d, value)| JeopardyClue { prompt_id: d.prompt_id, nominator: d.nominator, value, clue: d.clue, answer: d.answer, media: d.media, subject: d.subject })
            .collect(),
    }
}

/// Custom boards are rectangular. Auto boards retain the original three rows.
pub(super) fn build_board(src: &super::DeckSource, members: &[(String, String)], live_media: &[&SubmissionItem], act1_photo_ids: &BTreeSet<String>, nonce: u64) -> Vec<JeopardyCategory> {
    let name_of = |id: &str, fallback: &str| members.iter().find(|(m, _)| m == id).map_or_else(|| fallback.to_string(), |(_, n)| n.clone());
    let known = |id: &str| members.iter().any(|(m, _)| m == id);
    // No public clue text names the member it is about.
    let words = |id: &str| name_words(id, members, &src.nicknames);
    let blank = |text: &str, id: &str| redact(text, &words(id));
    if let Some(custom) = &src.jeopardy {
        return custom.categories.iter().map(|cat| {
            let clues = cat.clues.iter().map(|c| {
                let normalize = |text: &str, limit| clean_text(text, limit).split_whitespace().collect::<Vec<_>>().join(" ");
                let mut names = vec![normalize(&c.answer, ANSWER_CHARS)];
                if let Some(subject) = &c.subject_member_id { names.extend(words(subject)); }
                names.extend(c.nominator_name.iter().map(|name| normalize(name, 80)));
                let media = live_media.iter().find(|m| Some(&m.id) == c.media_id.as_ref()).map(|m| ShowMedia {
                    media_id: m.id.clone(), kind: m.kind, url: m.media_url.clone(), freeze_at_sec: None,
                });
                let mut d = draft(redact(&normalize(&c.clue, CLUE_CHARS), &names), c.answer.clone(), media, c.subject_member_id.clone());
                d.nominator = c.nominator_name.clone();
                d.prompt_id = c.prompt_id.clone();
                d
            }).collect();
            category(&cat.title, clues)
        }).collect();
    }
    let prompts: Vec<_> = src.prompts.iter().filter(|p| p.status == SubmissionStatus::Approved
        && matches!(p.assigned_act, AssignedAct::Jeopardy | AssignedAct::Unassigned)
        && p.category != PromptCategory::InsideJoke).filter_map(|p| {
        if let Some(name) = super::prompt_non_player_name(p, members) {
            return Some((p, name.to_string(), None, super::name_parts(name)));
        }
        let id = super::prompt_subject(p, members);
        known(id).then(|| (p, name_of(id, &p.member_name), Some(id.to_owned()), words(id)))
    }).collect();

    // Who Said It? Imported Who Wrote That quotes already play in the lightning round.
    let mut who_said: Vec<Draft> = Vec::new();
    for (p, name, subject, names) in prompts.iter().filter(|(p, ..)| p.category == PromptCategory::Quote) {
        let quote = redact(&clean_text(&p.answer_text, 160), names);
        if quote.is_empty() {
            continue;
        }
        let context = redact(&clean_text(&p.prompt_text, 80), names);
        let clue = if context.is_empty() { format!("“{quote}”") } else { format!("“{quote}” ({context})") };
        let mut row = draft(clue, name.clone(), None, subject.clone());
        row.prompt_id = Some(p.id.clone());
        row.tier = u8::from(p.assigned_act != AssignedAct::Jeopardy);
        who_said.push(row);
    }
    // 2. Photo Receipts: the family's photos (the TV shows the picture).
    let photos: Vec<Draft> = live_media
        .iter()
        .filter(|m| m.kind == MediaKind::Photo && m.assigned_act != AssignedAct::Scrapbook && known(&m.member_id))
        .map(|m| {
            let name = name_of(&m.member_id, &m.member_name);
            let caption = clean_text(&m.caption, 120);
            let answer = if caption.is_empty() { name } else { format!("{name}: “{caption}”") };
            let media = ShowMedia { media_id: m.id.clone(), kind: m.kind, url: m.media_url.clone(), freeze_at_sec: None };
            let mut row = draft("Whose 2026 photo is this, and what's the story?".into(), answer, Some(media), Some(m.member_id.clone()));
            row.tier = if m.assigned_act == AssignedAct::Jeopardy { 0 } else if act1_photo_ids.contains(&m.id) { 2 } else { 1 };
            row
        })
        .collect();

    // 3. 2026 Receipts: brags, disasters and nominations, names blanked.
    let mut receipts: Vec<Draft> = Vec::new();
    for (p, name, subject, mut names) in prompts.into_iter().filter(|(p, ..)| p.category != PromptCategory::Quote) {
        let full = clean_text(&p.answer_text, 140);
        if full.is_empty() {
            continue;
        }
        // Every roster name is blanked here, the author's nickname and name words too.
        names.extend(members.iter().map(|(_, n)| n.trim().to_string()).filter(|n| !n.is_empty()));
        if p.category == PromptCategory::AwardNomination {
            names.extend(words(&p.member_id));
            names.push(p.member_name.clone());
        }
        let mut excerpt = redact(&full, &names);
        if excerpt.chars().count() > EXCERPT_CHARS {
            excerpt = format!("{}…", excerpt.chars().take(EXCERPT_CHARS).collect::<String>().trim_end());
        }
        let context = redact(&clean_text(&p.prompt_text, 90), &names);
        let clue = if context.is_empty() { format!("“{excerpt}”") } else { format!("{context}: “{excerpt}”") };
        let mut row = draft(clue, format!("{name}: “{full}”"), None, subject);
        row.prompt_id = Some(p.id.clone());
        row.tier = u8::from(p.assigned_act != AssignedAct::Jeopardy);
        if p.category == PromptCategory::AwardNomination {
            row.nominator = Some(name_of(&p.member_id, &p.member_name));
        }
        receipts.push(row);
    }

    // Fill from distinct submitted prompts before considering photos or survey material.
    if who_said.len() + receipts.len() >= 9 {
        let mut board = Vec::new();
        let mut extra = Vec::new();
        for (title, pool) in [("Who Said It?", who_said), ("2026 Receipts", receipts)] {
            if pool.len() >= 3 {
                let (three, rest) = take_three(pool, mix(nonce, title));
                board.push(category(title, three));
                extra.extend(rest);
            } else {
                extra.extend(pool);
            }
        }
        for title in ["Family Grab Bag", "Wait, Who?", "Family Legends", "Encore"] {
            if extra.len() < 3 || board.len() >= MAX_JEOPARDY_CATEGORIES { break; }
            let (three, rest) = take_three(extra, mix(nonce, title));
            board.push(category(title, three));
            extra = rest;
        }
        return board;
    }

    // 4. Survey Secrets: a pregame pick only one person made (Scenario first:
    // those questions no longer play anywhere else), then a clear Most Likely #1.
    let mut secrets: Vec<Draft> = Vec::new();
    let mut by_kind = |kind: SurveyQuestionKind| {
        for q in src.survey_questions.iter().filter(|q| q.kind == kind) {
            let mut seen = BTreeSet::new();
            let answers: Vec<_> =
                src.survey_answers.iter().filter(|a| a.question_id == q.id && known(&a.member_id) && seen.insert(a.member_id.clone())).collect();
            let prompt = clean_text(&q.prompt, 110);
            if kind == SurveyQuestionKind::MostLikely {
                // One vote per (voter, person), as the Most Likely Feud board counts them.
                let mut votes = BTreeSet::new();
                let mut tally: BTreeMap<&str, u32> = BTreeMap::new();
                for a in src.survey_answers.iter().filter(|a| a.question_id == q.id && known(&a.member_id)) {
                    if let Some(t) = a.target_member_id.as_deref().filter(|t| known(t) && votes.insert((a.member_id.as_str(), *t))) {
                        *tally.entry(t).or_default() += 1;
                    }
                }
                let mut ranked: Vec<(&str, u32)> = tally.into_iter().collect();
                ranked.sort_by(|a, b| b.1.cmp(&a.1));
                if let Some(&(top, n)) = ranked.first() {
                    if n >= 2 && ranked.get(1).is_none_or(|r| r.1 < n) {
                        let clue = format!("The family voted this person #1 for “{}”", blank(&prompt, top));
                        secrets.push(draft(clue, name_of(top, ""), None, Some(top.to_string())));
                    }
                }
                continue;
            }
            for (i, choice) in q.choices.iter().enumerate() {
                let pickers: Vec<_> = answers.iter().filter(|a| a.selected_choice == Some(i as u32)).collect();
                if pickers.len() == 1 && answers.len() >= 2 {
                    let a = pickers[0];
                    let (choice, prompt) = (blank(&clean_text(choice, 80), &a.member_id), blank(&prompt, &a.member_id));
                    let clue = format!("In the pregame survey, only this person picked “{choice}” for “{prompt}”");
                    secrets.push(draft(clue, name_of(&a.member_id, &a.member_name), None, Some(a.member_id.clone())));
                    break;
                }
            }
            for a in answers.iter() {
                let custom = blank(&clean_text(a.custom_answer.as_deref().unwrap_or_default(), 80), &a.member_id);
                if !custom.is_empty() {
                    let clue = format!("For “{}”, this person wrote in: “{custom}”", blank(&prompt, &a.member_id));
                    secrets.push(draft(clue, name_of(&a.member_id, &a.member_name), None, Some(a.member_id.clone())));
                }
            }
        }
    };
    by_kind(SurveyQuestionKind::Scenario);
    by_kind(SurveyQuestionKind::Wyr);
    by_kind(SurveyQuestionKind::MostLikely);

    let mut board: Vec<JeopardyCategory> = Vec::new();
    let mut leftovers: Vec<Draft> = Vec::new();
    for (title, pool) in [("Who Said It?", who_said), ("Photo Receipts", photos), ("2026 Receipts", receipts), ("Survey Secrets", secrets)] {
        if title == "Survey Secrets" && board.len() >= MIN_JEOPARDY_CATEGORIES { break; }
        if pool.len() >= 3 {
            let (three, _) = take_three(pool, mix(nonce, &format!("jeopardy:{title}")));
            board.push(category(title, three));
        } else {
            leftovers.extend(pool);
        }
    }
    let mut builtin: Vec<(&str, Vec<Draft>)> = BUILTIN
        .iter()
        .map(|(t, clues)| (*t, clues.iter().map(|(c, a)| draft((*c).into(), (*a).into(), None, None)).collect()))
        .collect();
    if board.len() < MAX_JEOPARDY_CATEGORIES && !leftovers.is_empty() && (leftovers.len() >= 3 || board.len() < MIN_JEOPARDY_CATEGORIES) {
        // A short grab bag borrows the last built-in category's clues for its empty slots.
        let mut pool = leftovers;
        if pool.len() < 3 {
            if let Some((_, spare)) = builtin.pop() {
                pool.extend(spare.into_iter().take(3 - pool.len()));
            }
        }
        let (three, _) = take_three(pool, mix(nonce, "jeopardy:grab-bag"));
        board.push(category("Family Grab Bag", three));
    }
    let mut builtin = builtin.into_iter();
    while board.len() < MIN_JEOPARDY_CATEGORIES {
        let Some((title, clues)) = builtin.next() else { break };
        board.push(category(title, clues));
    }
    board.truncate(MAX_JEOPARDY_CATEGORIES);
    board
}

// ---------------------------------------------------------------------------
// Play
// ---------------------------------------------------------------------------

fn board_of(round: &ChoiceRound) -> Option<&[JeopardyCategory]> {
    match &round.key {
        AnswerKey::Jeopardy(cats) => Some(cats),
        _ => None,
    }
}

fn clue_at(cats: &[JeopardyCategory], at: (usize, usize)) -> Option<&JeopardyClue> {
    cats.get(at.0).and_then(|c| c.clues.get(at.1))
}

fn total_clues(cats: &[JeopardyCategory]) -> usize {
    cats.iter().map(|c| c.clues.len()).sum()
}

impl Run {
    /// The Personal Jeopardy board is on screen (open or revealed).
    pub(super) fn jeopardy_open(&self) -> bool {
        matches!(&self.stage, Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) if rs.jeopardy.is_some())
    }

    pub(super) fn teams_view(&self) -> FeudTeams {
        let mut teams = FeudTeams::default();
        for (seat, t) in &self.feud_teams {
            match t {
                FeudTeam::Gold => teams.gold.push(seat.clone()),
                FeudTeam::Coral => teams.coral.push(seat.clone()),
            }
        }
        teams
    }

    pub(super) fn jeopardy_view(&self, round: &ChoiceRound, p: &JeopardyPlay) -> JeopardyPublicState {
        let cats = board_of(round).unwrap_or(&[]);
        let over = matches!(p.phase, JeopardyPhase::Revealed | JeopardyPhase::Done);
        let clue_live = matches!(p.phase, JeopardyPhase::Clue | JeopardyPhase::Answering | JeopardyPhase::Rebound | JeopardyPhase::Revealed);
        let active = p.active.filter(|_| clue_live).and_then(|at| {
            clue_at(cats, at).map(|c| JeopardyActiveClue {
                category: at.0,
                row: at.1,
                category_title: cats[at.0].title.clone(),
                value: c.value,
                clue: c.clue.clone(),
                media: c.media.clone(),
                clue_seq: p.clue_seq,
            })
        });
        JeopardyPublicState {
            phase: p.phase,
            categories: cats
                .iter()
                .enumerate()
                .map(|(ci, c)| JeopardyColumn {
                    title: c.title.clone(),
                    clues: c
                        .clues
                        .iter()
                        .enumerate()
                        .map(|(ri, clue)| JeopardySquare { value: clue.value, solved: p.solved.contains_key(&(ci, ri)), winner_team: p.solved.get(&(ci, ri)).copied().flatten() })
                        .collect(),
                })
                .collect(),
            picking_team: p.picking,
            picking_seat_id: p.picker.clone(),
            nominator_name: p.active.filter(|_| p.phase == JeopardyPhase::Revealed)
                .and_then(|at| clue_at(cats, at)).and_then(|c| c.nominator.clone()),
            revealed_answer: p.active.filter(|_| over && p.phase == JeopardyPhase::Revealed).and_then(|at| clue_at(cats, at)).map(|c| c.answer.clone()),
            active,
            faceoff_gold_seat_id: p.gold_rep.clone().filter(|_| clue_live),
            faceoff_coral_seat_id: p.coral_rep.clone().filter(|_| clue_live),
            buzzed_seat_id: p.buzzed.clone(),
            buzzed_team: p.buzzed_team,
            tried_teams: p.tried.iter().copied().collect(),
            last_result: p.last.clone(),
            clues_left: total_clues(cats).saturating_sub(p.solved.len()),
            teams: self.teams_view(),
            team_scores: p.credits.team_totals(),
        }
    }

    pub(super) fn jeopardy_host_board(&self, round: &ChoiceRound, p: &JeopardyPlay) -> JeopardyHostBoard {
        let cats = board_of(round).unwrap_or(&[]);
        let name = |id: &str| self.deck.members.iter().find(|(m, _)| m == id).map(|(_, n)| n.clone());
        JeopardyHostBoard {
            categories: cats
                .iter()
                .enumerate()
                .map(|(ci, c)| JeopardyHostCategory {
                    title: c.title.clone(),
                    clues: c
                        .clues
                        .iter()
                        .enumerate()
                        .map(|(ri, k)| JeopardyHostClue {
                            value: k.value,
                            clue: k.clue.clone(),
                            answer: k.answer.clone(),
                            subject_seat_id: k.subject.clone(),
                            subject_name: k.subject.as_deref().and_then(name),
                            media: k.media.clone(),
                            solved: p.solved.contains_key(&(ci, ri)),
                        })
                        .collect(),
                })
                .collect(),
            active_category: p.active.map(|a| a.0),
            active_row: p.active.map(|a| a.1),
        }
    }

    /// The open board's play and its categories (`WrongStep` on anything else).
    fn jeopardy_mut(&mut self) -> Result<(&mut JeopardyPlay, Vec<JeopardyCategory>), ShowError> {
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &mut self.stage else { return Err(ShowError::WrongStep) };
        if !rs.is_open() {
            return Err(ShowError::WrongStep);
        }
        let cats = self.deck.hot_seat.get(rs.index).and_then(board_of).map(<[_]>::to_vec).ok_or(ShowError::WrongStep)?;
        let p = rs.jeopardy.as_mut().ok_or(ShowError::WrongStep)?;
        Ok((p, cats))
    }

    pub(super) fn refresh_picker(&mut self, seats: &[SeatRef]) -> bool {
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &mut self.stage else { return false };
        let Some(p) = rs.jeopardy.as_mut().filter(|p| p.phase == JeopardyPhase::Board) else { return false };
        let winner = p.last.as_ref().and_then(|r| r.seat_id.as_ref());
        // min_by_key keeps the first seat in join order on a tie.
        let next = seats.iter().filter_map(|s| self.feud_teams.get(&s.id).map(|&team| (team, &s.id)))
            .min_by_key(|&(team, id)| (team != p.picking, p.pick_counts.get(id).copied().unwrap_or(0), Some(id) != winner));
        let team = next.map_or(p.picking, |(team, _)| team);
        let picker = next.map(|(_, id)| id.clone());
        let changed = p.picking != team || p.picker != picker;
        p.picking = team;
        p.picker = picker;
        changed
    }

    pub(super) fn jeopardy_command(&mut self, cmd: &ShowGmCommand, ctx: &ShowCtx) -> Result<(), ShowError> {
        deal_new_seats(&mut self.feud_teams, ctx.seats);
        let roster = [self.team_members(FeudTeam::Gold), self.team_members(FeudTeam::Coral)];
        let members = |t: FeudTeam| roster[usize::from(t == FeudTeam::Coral)].clone();
        let mut finish = false;
        let mut pick = false;
        let mut opened_prompt = None;
        let mut missed: Option<(FeudTeam, bool)> = None;
        {
            let (p, cats) = self.jeopardy_mut()?;
            match cmd {
                ShowGmCommand::ShowJeopardyPick { category, row, .. } => {
                    if p.phase != JeopardyPhase::Board {
                        return Err(ShowError::InvalidInput("Finish the open clue first"));
                    }
                    let at = (*category, *row);
                    let clue = clue_at(&cats, at).ok_or(ShowError::InvalidInput("No such square"))?;
                    if p.solved.contains_key(&at) {
                        return Err(ShowError::InvalidInput("That square is already done"));
                    }
                    if let Some(id) = p.picker.take() {
                        *p.pick_counts.entry(id).or_default() += 1;
                    }
                    opened_prompt = clue.prompt_id.clone();
                    p.active = Some(at);
                    p.clue_seq += 1;
                    p.phase = JeopardyPhase::Clue;
                    p.buzzed = None;
                    p.buzzed_team = None;
                    p.tried.clear();
                    p.gold_rep = None;
                    p.coral_rep = None;
                    pick = true;
                }
                ShowGmCommand::ShowJeopardyJudge { correct, .. } => {
                    if !matches!(p.phase, JeopardyPhase::Answering | JeopardyPhase::Rebound) {
                        return Err(ShowError::WrongStep);
                    }
                    let at = p.active.ok_or(ShowError::WrongStep)?;
                    let value = clue_at(&cats, at).map_or(0, |c| c.value);
                    let team = p.buzzed_team.ok_or(ShowError::WrongStep)?;
                    if *correct {
                        // Credited now, to the players on the team now.
                        p.credits.earn(team, i64::from(value), members(team));
                        p.solved.insert(at, Some(team));
                        p.picking = team;
                        p.last = Some(JeopardyResult { winner_team: Some(team), seat_id: p.buzzed.clone(), value });
                        if let Some(s) = &p.buzzed {
                            p.correct.insert(s.clone());
                        }
                        p.phase = JeopardyPhase::Revealed;
                    } else {
                        p.tried.insert(team);
                        missed = Some((team, p.phase == JeopardyPhase::Answering));
                    }
                }
                ShowGmCommand::ShowJeopardySkip { .. } => {
                    if !matches!(p.phase, JeopardyPhase::Clue | JeopardyPhase::Answering | JeopardyPhase::Rebound) {
                        return Err(ShowError::WrongStep);
                    }
                    let at = p.active.ok_or(ShowError::WrongStep)?;
                    let value = clue_at(&cats, at).map_or(0, |c| c.value);
                    p.solved.insert(at, None);
                    p.last = Some(JeopardyResult { winner_team: None, seat_id: None, value });
                    p.phase = JeopardyPhase::Revealed;
                }
                ShowGmCommand::ShowJeopardyBack { .. } => {
                    if p.phase != JeopardyPhase::Revealed {
                        return Err(ShowError::WrongStep);
                    }
                    p.active = None;
                    p.buzzed = None;
                    p.buzzed_team = None;
                    p.tried.clear();
                    p.gold_rep = None;
                    p.coral_rep = None;
                    if p.last.as_ref().is_some_and(|r| r.winner_team.is_none()) {
                        p.picking = p.picking.other();
                    }
                    p.phase = JeopardyPhase::Board;
                    finish = p.solved.len() >= total_clues(&cats);
                }
                _ => return Err(ShowError::WrongStep),
            }
        }
        self.refresh_picker(ctx.seats);
        if pick {
            self.played_prompts.extend(opened_prompt);
            self.refresh_reps(ctx.seats);
        }
        if let Some((team, first)) = missed {
            // The rebound goes to a connected teammate (never a phone that left).
            if first {
                self.refresh_rebound_rep(ctx.seats);
            }
            let (p, cats) = self.jeopardy_mut()?;
            let at = p.active.ok_or(ShowError::WrongStep)?;
            let other = team.other();
            match p.rep(other).map(str::to_owned) {
                Some(rep) if first && !p.tried.contains(&other) => {
                    p.phase = JeopardyPhase::Rebound;
                    p.buzzed = Some(rep);
                    p.buzzed_team = Some(other);
                }
                _ => {
                    let value = clue_at(&cats, at).map_or(0, |c| c.value);
                    p.solved.insert(at, None);
                    p.last = Some(JeopardyResult { winner_team: None, seat_id: None, value });
                    p.phase = JeopardyPhase::Revealed;
                }
            }
        }
        if finish {
            self.jeopardy_resolve_now();
        }
        Ok(())
    }

    /// Ends the board now and reveals it: each player gets the clues credited
    /// to them as they were won (never the live roster), once per run.
    pub(super) fn jeopardy_resolve_now(&mut self) {
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &mut self.stage else { return };
        let Some(p) = rs.jeopardy.as_mut() else { return };
        if !matches!(rs.step, RoundStep::Open) {
            return;
        }
        p.phase = JeopardyPhase::Done;
        p.picker = None;
        p.active = None;
        p.buzzed = None;
        p.buzzed_team = None;
        p.gold_rep = None;
        p.coral_rep = None;
        let scores = p.credits.team_totals();
        let points = p.credits.owed(None, 1);
        let correct = p.correct.clone();
        let Some(round_id) = self.deck.hot_seat.get(rs.index).map(|r| r.id.clone()) else { return };
        let total = |t: FeudTeam| scores.of(t);
        let leaders: Vec<FeudTeam> = match scores.gold.cmp(&scores.coral) {
            _ if scores.gold.max(scores.coral) <= 0 => vec![],
            std::cmp::Ordering::Greater => vec![FeudTeam::Gold],
            std::cmp::Ordering::Less => vec![FeudTeam::Coral],
            std::cmp::Ordering::Equal => vec![FeudTeam::Gold, FeudTeam::Coral],
        };
        // The winners: whoever helped a leading team win its clues.
        let winners: Vec<String> = leaders.iter().flat_map(|t| p.credits.owed(Some(*t), 1).into_keys()).collect::<BTreeSet<_>>().into_iter().collect();
        let departed_seats = self.departed_of(points.keys());
        let note = match leaders.as_slice() {
            [] => "No points on the board this time".to_string(),
            [t] => format!("Team {} wins Personal Jeopardy, {} to {}!", t.name(), total(*t), total(t.other())),
            _ => format!("Dead heat: {} all!", scores.gold),
        };
        let reveal = RevealData {
            correct_choice_id: None,
            correct_side: None,
            actual_value: None,
            actual_date: None,
            note: Some(note),
            tally: vec![],
            survey_tally: None,
            side_tally: None,
            custom_answers: vec![],
            text_answers: vec![],
            majority_choice_ids: vec![],
            winner_seat_ids: winners,
            points,
            already_scored: false,
            seat_picks: BTreeMap::new(),
            survey_counts: None,
            survey_total: None,
            departed_seats,
            survey_split: None,
            opened_to_reveal: false,
        };
        let scored = Scored { reveal: reveal.clone(), correct, majority: BTreeSet::new(), fastest: None, hot_seat_votes: BTreeMap::new() };
        let mut shown = reveal;
        if !self.award(&round_id, &scored) {
            shown.points.clear();
            shown.already_scored = true;
        }
        if let Stage::Quiz(_, QuizStage::Round(rs)) = &mut self.stage {
            rs.step = RoundStep::Revealed(Box::new(shown));
        }
    }

    /// Who the open clue is about, while it is live.
    fn jeopardy_clue_subject(&self) -> Option<(String, String, usize, usize)> {
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &self.stage else { return None };
        let p = rs.jeopardy.as_ref().filter(|p| matches!(p.phase, JeopardyPhase::Clue | JeopardyPhase::Answering | JeopardyPhase::Rebound))?;
        let at = p.active?;
        let subject = self.deck.hot_seat.get(rs.index).and_then(board_of).and_then(|c| clue_at(c, at)).and_then(|c| c.subject.clone())?;
        Some((subject, rs.round_id.clone(), at.0, at.1))
    }

    /// The open clue's subject when it locks their buzzer. Only
    /// while a connected teammate can take their team's buzzer. Alone on their
    /// team (a 1-vs-1 or solo room) the subject keeps it, so an empty rep slot
    /// never tells the room who the clue is about and solo play never stalls.
    pub(super) fn jeopardy_locked(&self, seats: &[SeatRef]) -> Option<String> {
        let (subject, ..) = self.jeopardy_clue_subject()?;
        let team = self.feud_teams.get(&subject)?;
        let on_team = seats.iter().filter(|s| self.feud_teams.get(&s.id) == Some(team)).count();
        (on_team >= 2).then_some(subject)
    }

    /// DER-77: the private "that's about you" notice, for a locked subject only.
    pub(super) fn jeopardy_subject(&self, seats: &[SeatRef]) -> Option<(String, String, usize, usize)> {
        self.jeopardy_locked(seats).and(self.jeopardy_clue_subject())
    }

    fn jeopardy_play(&self) -> Option<&JeopardyPlay> {
        match &self.stage {
            Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) if rs.is_open() => rs.jeopardy.as_ref(),
            _ => None,
        }
    }

    /// Once someone buzzed, keeps the rep of the team that answers
    /// next (see [`JeopardyPlay::next_team`]) a connected, eligible teammate,
    /// so the rebound never goes to a phone that left while a teammate is
    /// online. With nobody left to take it: no rebound (a wrong answer reveals
    /// the clue), or, mid-rebound, the GM rules "No one got it". `true` if a
    /// rep changed.
    pub(super) fn refresh_rebound_rep(&mut self, seats: &[SeatRef]) -> bool {
        let Some((team, answering, cur)) = self.jeopardy_play().and_then(|p| p.next_team().map(|(t, a)| (t, a, p.rep(t).map(str::to_owned)))) else {
            return false;
        };
        let locked = self.jeopardy_locked(seats);
        let valid = cur.as_deref().is_some_and(|id| seats.iter().any(|s| s.id == id) && self.feud_teams.get(id) == Some(&team) && locked.as_deref() != Some(id));
        if valid {
            return false;
        }
        let next = self.next_rep(team, seats, locked.as_deref(), None);
        if answering && next.is_none() {
            // The rebounding team has nobody left: reveal the clue, no points.
            let Ok((p, cats)) = self.jeopardy_mut() else { return false };
            let Some(at) = p.active else { return false };
            let value = clue_at(&cats, at).map_or(0, |c| c.value);
            p.set_rep(team, None);
            p.buzzed = None;
            p.buzzed_team = None;
            p.solved.insert(at, None);
            p.last = Some(JeopardyResult { winner_team: None, seat_id: None, value });
            p.phase = JeopardyPhase::Revealed;
            return true;
        }
        if next == cur {
            return false;
        }
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(RoundState { jeopardy: Some(p), .. })) = &mut self.stage else { return false };
        p.set_rep(team, next.clone());
        if answering {
            p.buzzed = next;
        }
        true
    }
}

impl ShowEngine {
    /// A phone pick shares GM square validation but does not advance the host version.
    pub fn jeopardy_player_pick(&mut self, seat: &SeatRef, round_id: &str, category: usize, row: usize, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &run.stage else { return Err(ShowError::WrongStep) };
        if rs.round_id != round_id {
            return Err(ShowError::StaleRound);
        }
        let p = run.jeopardy_play().ok_or(ShowError::WrongStep)?;
        if p.phase != JeopardyPhase::Board || p.picker.as_ref() != Some(&seat.id) {
            return Err(ShowError::WrongStep);
        }
        run.jeopardy_command(&ShowGmCommand::ShowJeopardyPick { category, row, expect_version: None }, ctx)?;
        Ok(Outcome::Changed)
    }

    /// `show-jeopardy-buzz`: the first of the two reps to buzz on the open
    /// clue answers for their team. Anyone else is refused (`not_rep`; the
    /// clue's locked subject `author_locked`); a buzz after the first changes
    /// nothing, and one sent for another opening of a clue (`clue_seq`, PR
    /// #158) is `stale_round`. Never bumps `version`.
    pub fn jeopardy_buzz(&mut self, seat: &SeatRef, round_id: &str, clue_seq: u64, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &run.stage else { return Err(ShowError::WrongStep) };
        if rs.round_id != round_id {
            return Err(ShowError::StaleRound);
        }
        if rs.jeopardy.is_none() {
            return Err(ShowError::WrongStep);
        }
        if !rs.is_open() {
            return Err(ShowError::AnswersClosed);
        }
        if rs.jeopardy.as_ref().is_some_and(|p| p.clue_seq != clue_seq) {
            return Err(ShowError::StaleRound);
        }
        if rs.jeopardy.as_ref().is_none_or(|p| !p.reps_live()) {
            return Ok(Outcome::Unchanged);
        }
        deal_new_seats(&mut run.feud_teams, ctx.seats);
        let refreshed = run.refresh_reps(ctx.seats);
        let locked = run.jeopardy_locked(ctx.seats);
        let Stage::Quiz(_, QuizStage::Round(RoundState { jeopardy: Some(p), .. })) = &mut run.stage else { return Err(ShowError::WrongStep) };
        let team = [FeudTeam::Gold, FeudTeam::Coral].into_iter().find(|t| p.rep(*t) == Some(seat.id.as_str()));
        let Some(team) = team else {
            if refreshed {
                return Ok(Outcome::Changed);
            }
            return Err(if locked.as_deref() == Some(seat.id.as_str()) { ShowError::AuthorLocked } else { ShowError::NotRep });
        };
        run.names.insert(seat.id.clone(), seat.name.clone());
        let Stage::Quiz(_, QuizStage::Round(RoundState { jeopardy: Some(p), .. })) = &mut run.stage else { return Err(ShowError::WrongStep) };
        p.buzzed = Some(seat.id.clone());
        p.buzzed_team = Some(team);
        p.phase = JeopardyPhase::Answering;
        Ok(Outcome::Changed)
    }

    /// DER-77: the private notice for the open clue's locked subject
    /// (`seats`: the connected phones): `(seat, roundId, category, row)`.
    pub fn jeopardy_subject(&self, seats: &[SeatRef]) -> Option<(String, String, usize, usize)> {
        self.run.as_ref().and_then(|r| r.jeopardy_subject(seats))
    }
}
