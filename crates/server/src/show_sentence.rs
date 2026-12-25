//! DER-79 Finish the Sentence: an Act 3 round where everyone writes an ending
//! to a starter ("I knew 2026 was cooked when ____"), then votes for the
//! funniest one.
//!
//! writing --everyone submitted (beat) / GM Start Voting--> voting
//! voting --everyone voted (beat) / GM Reveal--> revealed
//! writing --GM Next with 0–1 endings--> revealed (nothing to vote on)
//!
//! Every seat, the starter's author included, writes one 1–100 character
//! ending (resubmitting replaces it).
//!
//! Seat rule: the seat is the player. Whoever holds a seat may write
//! or change its ending while writing is open and cast or change its one vote
//! while voting is open (never for its own ending: `self_vote`). A seat not
//! yet seen this round that connects while the all-in beat is armed sits the
//! rest of the round out (`spectatorSeatIds`, `spectating`). An armed beat
//! always fires on time, whoever is connected: the show never waits on
//! someone who cannot act. While voting, the beat never ends before the TV
//! has shown every page of the ballot once ([`tv_pages`]). The ballot is a
//! seeded shuffle with opaque ids (`e0`, `e1`, …): while the round is open no
//! public frame says who wrote what.
//! The reveal crowns the most-voted ending(s) and names every author:
//! [`points::SENTENCE_VOTE`] per vote received, plus
//! [`points::SENTENCE_CROWN`] for the crown, paid once per run. The round is
//! host-paced (untimed, no auto-advance). Room input never bumps `version`:
//! when everyone is in, the all-in beat arms `due_at` and the room's clock
//! moves the round on with a versioned `show-next`.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::{
    clean_text, mix, points, shuffled, AnswerKey, Outcome, QuizStage, RevealData, RoundState, RoundStep, Run, Scored, SeatRef, ShowCtx,
    ShowEngine, ShowError, ShowMedia, Stage, TextAnswer,
};

/// Endings are 1–100 characters.
pub const MAX_SENTENCE_ENDING_CHARS: usize = 100;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SentenceStage {
    #[default]
    Writing,
    Voting,
    Revealed,
}

/// How long the TV shows each page of a long ballot (`SENTENCE_PAGE_MS` in `HotSeatTvStage.tsx`).
pub const SENTENCE_PAGE_MS: i64 = 7_000;

/// How many endings fit on one TV page, by the longest ending in code
/// points: every character is budgeted as the widest glyph (a full-width
/// form, 1em), so no text can overflow. Mirrors `sentencePageSize` in
/// `apps/web/src/acts/hotSeat/model.ts`.
pub fn tv_page_size(longest_chars: usize) -> usize {
    match longest_chars {
        0..=12 => 12,
        13..=30 => 8,
        31..=60 => 4,
        _ => 3,
    }
}

/// How many pages the TV cycles through for these endings.
pub fn tv_pages<'a>(texts: impl Iterator<Item = &'a str> + Clone) -> usize {
    let n = texts.clone().count();
    let longest = texts.map(|t| t.chars().count()).max().unwrap_or(0);
    n.div_ceil(tv_page_size(longest))
}

/// A live or preloaded anonymous ballot.
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct SentencePlay {
    pub(super) stage: SentenceStage,
    /// A reconnect sees the original deal even after another player joins.
    pub(super) hands: BTreeMap<String, Vec<ShowMedia>>,
    /// Author seat to ending, prediction or survey answer.
    entries: BTreeMap<String, String>,
    /// The ballot, in display order: `(entry id, author seat)`. Dealt when voting opens.
    ballot: Vec<(String, String)>,
    // A real caption is never a seat or a player submission.
    truth: Option<String>,
    truth_id: Option<String>,
    /// voter seat -> entry id.
    votes: BTreeMap<String, String>,
    /// Every seat connected this round while no beat was armed.
    seen: BTreeSet<String>,
    /// Seats first seen while the all-in beat was armed: they sit this round out.
    spectators: BTreeSet<String>,
    /// When voting opened (the TV starts paging the ballot).
    voting_since: Option<i64>,
    /// The all-in beat: when the room's clock moves the round on.
    pub(super) due_at: Option<i64>,
}

impl SentencePlay {
    pub(super) fn from_preloaded(entries: &[(String, String, String)], seed: u64, now_ms: i64) -> Self {
        let mut play = Self {
            entries: entries.iter().map(|(id, _, text)| (id.clone(), text.clone())).collect(),
            voting_since: Some(now_ms),
            ..Self::default()
        };
        play.start_vote(seed);
        play
    }

    pub(super) fn with_truth(truth: Option<String>) -> Self {
        Self { truth, ..Self::default() }
    }

    fn text(&self, id: &str, seat: &str) -> Option<&String> {
        if self.truth_id.as_deref() == Some(id) { self.truth.as_ref() } else { self.entries.get(seat) }
    }

    fn start_vote(&mut self, seed: u64) {
        let seats = shuffled(self.entries.keys().cloned().map(Some).chain(self.truth.as_ref().map(|_| None)).collect(), seed);
        self.ballot = seats.into_iter().enumerate().map(|(i, s)| {
            let id = format!("e{i}");
            if s.is_none() { self.truth_id = Some(id.clone()); }
            (id, s.unwrap_or_default())
        }).collect();
        self.stage = SentenceStage::Voting;
    }

    fn entry_author(&self, entry_id: &str) -> Option<&str> {
        self.ballot.iter().find(|(id, _)| id == entry_id).map(|(_, s)| s.as_str())
    }
    fn votes_for(&self, entry_id: &str) -> u32 {
        self.votes.values().filter(|v| *v == entry_id).count() as u32
    }
    /// The seat's own entry id on the ballot (voting / revealed only).
    pub(super) fn entry_of(&self, seat: &str) -> Option<&str> {
        self.ballot.iter().find(|(_, s)| s == seat).map(|(id, _)| id.as_str())
    }
    pub(super) fn submitted(&self, seat: &str) -> Option<&str> {
        self.entries.get(seat).map(String::as_str)
    }
    pub(super) fn vote_of(&self, seat: &str) -> Option<&str> {
        self.votes.get(seat).map(String::as_str)
    }
    /// Who has sent what the current stage asks for.
    pub(super) fn answered(&self) -> Vec<String> {
        match self.stage {
            SentenceStage::Writing => self.entries.keys().cloned().collect(),
            SentenceStage::Voting | SentenceStage::Revealed => self.votes.keys().cloned().collect(),
        }
    }
    /// `seat` has sent what the current stage asks for (or has nothing to vote for).
    fn is_in(&self, seat: &str) -> bool {
        match self.stage {
            SentenceStage::Writing => self.entries.contains_key(seat),
            SentenceStage::Voting => self.votes.contains_key(seat) || self.ballot.iter().all(|(_, a)| a == seat),
            SentenceStage::Revealed => true,
        }
    }
    /// Someone is connected and every connected seat that can still act is
    /// in for the current stage (spectators cannot act, so never hold it up).
    fn all_in(&self, seats: &[SeatRef]) -> bool {
        self.stage != SentenceStage::Revealed && !seats.is_empty() && seats.iter().all(|s| self.spectators.contains(&s.id) || self.is_in(&s.id))
    }
    /// A guest left for good (past the seat grace): their ending (still writing) or vote goes.
    pub(super) fn forget(&mut self, seat: &str) -> bool {
        match self.stage {
            SentenceStage::Writing => self.entries.remove(seat).is_some(),
            SentenceStage::Voting => self.votes.remove(seat).is_some(),
            SentenceStage::Revealed => false,
        }
    }
    /// The earliest the voting beat may end: once the TV showed every ballot page.
    fn pages_shown_at(&self, photos: bool) -> Option<i64> {
        let (pages, duration) = if photos {
            // Gallery shows four photos at a time for five seconds each.
            (self.ballot.len().div_ceil(4), 5_000)
        } else {
            (tv_pages(self.ballot.iter().filter_map(|(id, s)| self.text(id, s).map(String::as_str))), SENTENCE_PAGE_MS)
        };
        let since = self.voting_since.filter(|_| self.stage == SentenceStage::Voting && pages > 1)?;
        Some(since.saturating_add(i64::try_from(pages).unwrap_or(i64::MAX).saturating_mul(duration)))
    }
}

/// One ending on the public ballot. Who wrote it appears only once revealed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentenceEntryView {
    pub id: String,
    /// 1-based ballot number.
    pub number: usize,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub votes: Option<u32>,
    #[serde(default, skip_serializing_if = "super::is_false")]
    pub crowned: bool,
    #[serde(default, skip_serializing_if = "super::is_false")]
    pub real_caption: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub voter_names: Vec<String>,
}

/// The open Finish the Sentence round as every TV and phone sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentencePublicState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_chars: Option<usize>,
    pub stage: SentenceStage,
    /// "Submitted by [Name]": who pitched the starter (none for a built-in).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub starter_by: Option<String>,
    pub submitted_seat_ids: Vec<String>,
    pub voted_seat_ids: Vec<String>,
    /// Seats that joined during the all-in beat: they watch this round.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub spectator_seat_ids: Vec<String>,
    /// Empty while writing; anonymous while voting; signed once revealed.
    pub entries: Vec<SentenceEntryView>,
    /// The "Everyone's in!" beat before the round moves on by itself.
    #[serde(default, skip_serializing_if = "super::is_false")]
    pub all_in: bool,
}

/// GM only: every ending with its author and votes so far.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentenceHostEntry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub seat_id: String,
    pub name: String,
    pub text: String,
    pub votes: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentenceHostBoard {
    pub stage: SentenceStage,
    pub entries: Vec<SentenceHostEntry>,
}

fn starter_parts(key: &AnswerKey) -> Option<(Option<&str>, u64)> {
    match key {
        AnswerKey::Meme { seed } => Some((None, *seed)),
        AnswerKey::Sentence { author_name, seed, .. } => Some((author_name.as_deref(), *seed)),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemeStage { Picking, Voting, Revealed }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemeEntry {
    pub id: String,
    pub media: ShowMedia,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seat_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub votes: Option<u32>,
    #[serde(default, skip_serializing_if = "super::is_false")]
    pub crowned: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoMemeView {
    pub stage: MemeStage,
    pub entries: Vec<MemeEntry>,
    pub spectator_seat_ids: Vec<String>,
    pub all_in: bool,
}

impl Run {
    pub(super) fn meme_view(&self, key: &AnswerKey, p: &SentencePlay) -> PhotoMemeView {
        let view = self.sentence_view(key, p);
        let stage = match view.stage {
            SentenceStage::Writing => MemeStage::Picking,
            SentenceStage::Voting => MemeStage::Voting,
            SentenceStage::Revealed => MemeStage::Revealed,
        };
        let entries = view.entries.into_iter().filter_map(|e| {
            let mut media = self.deck.photos.iter().filter_map(|c| c.media.as_ref()).find(|m| m.media_id == e.text)?.clone();
            if stage != MemeStage::Revealed { media.caption = None; }
            Some(MemeEntry { id: e.id, media, seat_id: e.seat_id, name: e.name, votes: e.votes, crowned: e.crowned })
        }).collect();
        PhotoMemeView { stage, entries, spectator_seat_ids: view.spectator_seat_ids, all_in: view.all_in }
    }

    fn deal_meme_hands<'a>(&self, p: &SentencePlay, seed: u64, seats: impl Iterator<Item = &'a str>) -> BTreeMap<String, Vec<ShowMedia>> {
        let pool = if self.deck.meme_photos.len() >= 4 { &self.deck.meme_photos } else { &self.deck.photos };
        let mut pending: Vec<_> = seats.map(|seat| {
            let cards = pool.iter().filter_map(|c| c.media.as_ref()).collect();
            (seat, shuffled(cards, mix(seed, seat)), Vec::new())
        }).collect();
        let mut dealt: BTreeSet<_> = p.hands.values().flatten().map(|m| m.media_id.as_str()).collect();
        // One card per seat per pass. The seeded order breaks ties within each tier.
        for _ in 0..4 {
            for (seat, cards, hand) in &mut pending {
                let seen = self.meme_seat_seen.get(*seat);
                let best = cards.iter().enumerate().min_by_key(|(_, m)| {
                    let id = &m.media_id;
                    if seen.is_some_and(|ids| ids.contains(id)) { return 4; }
                    if !self.meme_ballot_used.contains(id) { return u8::from(dealt.contains(id.as_str())); }
                    if self.meme_winner_used.contains(id) { 3 } else { 2 }
                });
                if let Some((i, _)) = best {
                    let card = cards.remove(i);
                    dealt.insert(&card.media_id);
                    hand.push(card.clone());
                }
            }
        }
        pending.into_iter().map(|(seat, _, hand)| (seat.to_owned(), hand)).collect()
    }

    pub(super) fn ensure_meme_hands(&mut self, seats: &[SeatRef]) -> bool {
        let Stage::Quiz(_, QuizStage::Round(rs)) = &self.stage else { return false };
        let Some(p) = &rs.sentence else { return false };
        if p.stage != SentenceStage::Writing || p.due_at.is_some() { return false; }
        let Some(AnswerKey::Meme { seed }) = self.round_def(rs).map(|r| &r.key) else { return false };
        let missing = seats.iter().map(|s| s.id.as_str()).filter(|s| !p.hands.contains_key(*s) && !p.spectators.contains(*s));
        let hands = self.deal_meme_hands(p, mix(*seed, &rs.round_id), missing);
        if hands.is_empty() { return false; }
        for (seat, cards) in &hands {
            self.meme_seat_seen.entry(seat.clone()).or_default().extend(cards.iter().map(|m| m.media_id.clone()));
        }
        let Stage::Quiz(_, QuizStage::Round(rs)) = &mut self.stage else { return false };
        rs.sentence.as_mut().unwrap().hands.extend(hands);
        true
    }

    fn hand(&self, seat: &str) -> Option<(String, Vec<ShowMedia>)> {
        let Stage::Quiz(_, QuizStage::Round(rs)) = &self.stage else { return None };
        let AnswerKey::Meme { seed } = self.round_def(rs)?.key else { return None };
        let p = rs.sentence.as_ref()?;
        if p.stage != SentenceStage::Writing || p.spectators.contains(seat) { return None; }
        let hand = match p.hands.get(seat) {
            Some(cards) => cards.clone(),
            // A claim can request its private frame before seats_changed marks a late spectator.
            None if p.due_at.is_some() => return None,
            None => self.deal_meme_hands(p, mix(seed, &rs.round_id), std::iter::once(seat)).remove(seat)?,
        };
        Some((rs.round_id.clone(), hand))
    }

    fn sentence_round(&mut self) -> Option<(&mut RoundState, u64)> {
        let deck = &self.deck;
        let Stage::Quiz(act, QuizStage::Round(rs)) = &mut self.stage else { return None };
        let seed = deck.quiz_rounds(*act).get(rs.index).and_then(|r| starter_parts(&r.key)).map(|(_, s)| s)?;
        rs.sentence.is_some().then_some((rs, seed))
    }

    pub(super) fn sentence_open(&self) -> bool {
        matches!(&self.stage, Stage::Quiz(_, QuizStage::Round(rs)) if rs.is_open() && rs.sentence.is_some())
    }

    /// When the all-in beat ends (an open round everyone is in on).
    pub(super) fn sentence_due_at(&self) -> Option<i64> {
        match &self.stage {
            Stage::Quiz(_, QuizStage::Round(rs)) if rs.is_open() => rs.sentence.as_ref().and_then(|p| p.due_at),
            _ => None,
        }
    }

    /// Brings the open round in line with the connected seats. While the
    /// all-in beat is armed, a seat first seen now becomes a spectator and
    /// the beat runs on whoever is connected. Otherwise the beat arms once
    /// every connected seat that can act is in. `true` if the public round moved.
    pub(super) fn sentence_settle(&mut self, ctx: &ShowCtx) -> bool {
        let Stage::Quiz(act, QuizStage::Round(rs)) = &mut self.stage else { return false };
        let Some(p) = rs.sentence.as_mut() else { return false };
        if !rs.step.eq(&RoundStep::Open) {
            return false;
        }
        if p.stage == SentenceStage::Voting && p.voting_since.is_none() {
            p.voting_since = Some(ctx.now_ms);
        }
        if p.due_at.is_some() {
            let late: Vec<String> = ctx.seats.iter().filter(|s| !p.seen.contains(&s.id) && !p.spectators.contains(&s.id)).map(|s| s.id.clone()).collect();
            let moved = !late.is_empty();
            p.spectators.extend(late);
            return moved;
        }
        p.seen.extend(ctx.seats.iter().map(|s| s.id.clone()));
        if !p.all_in(ctx.seats) {
            return false;
        }
        let beat = ctx.now_ms.saturating_add(i64::try_from(ctx.timers.all_in_delay_ms).unwrap_or(i64::MAX));
        p.due_at = Some(p.pages_shown_at(matches!(self.deck.quiz_rounds(*act)[rs.index].key, AnswerKey::Meme { .. })).map_or(beat, |at| at.max(beat)));
        true
    }

    /// GM `Next` / `Reveal` (or the all-in beat) on an open round: writing
    /// opens the vote (straight to the reveal with fewer than 2 endings);
    /// voting reveals.
    pub(super) fn sentence_advance(&mut self) {
        let Stage::Quiz(act, QuizStage::Round(rs)) = &mut self.stage else { return };
        let key = &self.deck.quiz_rounds(*act)[rs.index].key;
        let Some((_, seed)) = starter_parts(key) else { return };
        if !rs.is_open() {
            return;
        }
        let round_id = rs.round_id.clone();
        let Some(p) = rs.sentence.as_mut() else { return };
        p.due_at = None;
        match p.stage {
            SentenceStage::Writing if p.entries.len() + usize::from(p.truth.is_some()) >= 2 => {
                p.start_vote(mix(seed, &round_id));
                if matches!(key, AnswerKey::Meme { .. }) {
                    self.meme_ballot_used.extend(p.entries.values().cloned());
                }
            }
            SentenceStage::Writing | SentenceStage::Voting => {
                if p.ballot.is_empty() && p.truth.is_some() { p.start_vote(mix(seed, &round_id)); }
                if p.ballot.is_empty() {
                    p.ballot = p.entries.keys().enumerate().map(|(i, s)| (format!("e{i}"), s.clone())).collect();
                }
                self.sentence_reveal();
            }
            SentenceStage::Revealed => {}
        }
    }

    /// Crowns the most-voted ending(s), signs every ending and pays once.
    fn sentence_reveal(&mut self) {
        let Stage::Quiz(act, QuizStage::Round(rs)) = &mut self.stage else { return };
        let index = rs.index;
        let Some(p) = rs.sentence.as_mut() else { return };
        p.stage = SentenceStage::Revealed;
        p.due_at = None;
        let p = p.clone();
        let top = p.ballot.iter().map(|(id, _)| p.votes_for(id)).max().unwrap_or(0);
        let mut points_by: BTreeMap<String, i64> = BTreeMap::new();
        let mut crowned: Vec<String> = Vec::new();
        for (id, seat) in &p.ballot {
            let n = p.votes_for(id);
            if let Some(truth) = &p.truth_id {
                if id == truth {
                    for (voter, _) in p.votes.iter().filter(|(_, pick)| *pick == truth) {
                        *points_by.entry(voter.clone()).or_default() += points::CORRECT;
                        crowned.push(voter.clone());
                    }
                } else if n > 0 {
                    *points_by.entry(seat.clone()).or_default() += i64::from(n) * points::SENTENCE_VOTE;
                }
                continue;
            }
            let mut pts = i64::from(n) * points::SENTENCE_VOTE;
            if top > 0 && n == top {
                pts += points::SENTENCE_CROWN;
                crowned.push(seat.clone());
            }
            if pts > 0 {
                points_by.insert(seat.clone(), pts);
            }
        }
        let name = |s: &str| self.names.get(s).cloned().unwrap_or_else(|| s.to_string());
        let note = match crowned.as_slice() {
            [] => "No votes this time".to_string(),
            [one] => format!("\u{1f451} {} wins with {top} vote{}!", name(one), if top == 1 { "" } else { "s" }),
            many => format!("\u{1f451} A tie at {top}! {}", many.iter().map(|s| name(s)).collect::<Vec<_>>().join(" & ")),
        };
        let Some(round) = self.deck.quiz_rounds(*act).get(index) else { return };
        if matches!(round.key, AnswerKey::Meme { .. }) {
            self.meme_winner_used.extend(crowned.iter().filter_map(|seat| p.entries.get(seat)).cloned());
        }
        let deck_id = round.id.clone();
        let correct = if p.truth.is_some() { crowned.iter().cloned().collect() } else { BTreeSet::new() };
        let reveal = RevealData {
            actual_date: None,
            correct_choice_id: None,
            correct_side: None,
            actual_value: None,
            note: round.note.clone().or(Some(note)),
            tally: vec![],
            survey_tally: None,
            side_tally: None,
            custom_answers: vec![],
            text_answers: p
                .ballot
                .iter()
                .filter_map(|(_, s)| p.entries.get(s).map(|text| TextAnswer { seat_id: s.clone(), text: text.clone() }))
                .collect(),
            majority_choice_ids: vec![],
            winner_seat_ids: crowned,
            points: points_by,
            already_scored: false,
            seat_picks: BTreeMap::new(),
            survey_counts: None,
            survey_total: None,
            departed_seats: BTreeMap::new(),
            survey_split: None,
            opened_to_reveal: false,
        };
        let scored = Scored { reveal: reveal.clone(), correct, majority: BTreeSet::new(), fastest: None, hot_seat_votes: BTreeMap::new() };
        let mut shown = reveal;
        if !self.award(&deck_id, &scored) {
            shown.points.clear();
            shown.already_scored = true;
        }
        if let Stage::Quiz(_, QuizStage::Round(rs)) = &mut self.stage {
            rs.step = RoundStep::Revealed(Box::new(shown));
        }
    }

    pub(super) fn sentence_view(&self, key: &AnswerKey, p: &SentencePlay) -> SentencePublicState {
        let revealed = p.stage == SentenceStage::Revealed;
        let top = p.ballot.iter().map(|(id, _)| p.votes_for(id)).max().unwrap_or(0);
        let entries = match p.stage {
            SentenceStage::Writing => vec![],
            SentenceStage::Voting | SentenceStage::Revealed => p
                .ballot
                .iter()
                .enumerate()
                .filter_map(|(i, (id, seat))| {
                    let text = p.text(id, seat)?.clone();
                    let real = p.truth_id.as_ref() == Some(id);
                    let votes = p.votes_for(id);
                    Some(SentenceEntryView {
                        id: id.clone(),
                        number: i + 1,
                        text,
                        seat_id: (revealed && !real).then(|| seat.clone()),
                        name: (revealed && !real).then(|| self.names.get(seat).cloned().unwrap_or_else(|| seat.clone())),
                        votes: revealed.then_some(votes),
                        crowned: revealed && p.truth.is_none() && top > 0 && votes == top,
                        real_caption: revealed && real,
                        voter_names: if revealed && p.truth.is_some() {
                            p.votes.iter().filter(|(_, pick)| *pick == id)
                                .map(|(voter, _)| self.names.get(voter).unwrap_or(voter).clone()).collect()
                        } else { vec![] },
                    })
                })
                .collect(),
        };
        SentencePublicState {
            max_chars: match key { AnswerKey::Sentence { max_chars, .. } => Some(*max_chars), _ => None },
            stage: p.stage,
            starter_by: starter_parts(key).and_then(|(a, _)| a.map(str::to_owned)),
            submitted_seat_ids: p.entries.keys().cloned().collect(),
            voted_seat_ids: p.votes.keys().cloned().collect(),
            spectator_seat_ids: p.spectators.iter().cloned().collect(),
            entries,
            all_in: p.due_at.is_some(),
        }
    }

    pub(super) fn sentence_host_board(&self, p: &SentencePlay) -> SentenceHostBoard {
        let name = |s: &str| self.names.get(s).cloned().unwrap_or_else(|| s.to_string());
        let entries = if p.ballot.is_empty() {
            p.entries
                .iter()
                .map(|(s, text)| SentenceHostEntry { id: None, seat_id: s.clone(), name: name(s), text: text.clone(), votes: 0 })
                .collect()
        } else {
            p.ballot
                .iter()
                .filter_map(|(id, s)| {
                    let text = p.text(id, s)?.clone();
                    Some(SentenceHostEntry { id: Some(id.clone()), seat_id: s.clone(), name: name(s), text, votes: p.votes_for(id) })
                })
                .collect()
        };
        SentenceHostBoard { stage: p.stage, entries }
    }

    /// The GM's next step on the open round.
    pub(super) fn sentence_hint(p: &SentencePlay) -> String {
        if p.truth.is_some() {
            return match p.stage {
                SentenceStage::Writing => format!("{} captions in. Next: mix in the real caption", p.entries.len()),
                SentenceStage::Voting => format!("{} votes in. Next: reveal the real caption", p.votes.len()),
                SentenceStage::Revealed => "Next: next round".into(),
            };
        }
        match p.stage {
            SentenceStage::Writing if p.entries.len() + usize::from(p.truth.is_some()) < 2 => {
                format!("Waiting for endings ({} in). Next with fewer than 2 skips the vote", p.entries.len())
            }
            SentenceStage::Writing => format!("{} endings in. Next: start voting", p.entries.len()),
            SentenceStage::Voting => format!("{} votes in. Next: reveal the winner", p.votes.len()),
            SentenceStage::Revealed => "Next: next round".into(),
        }
    }
}

impl ShowEngine {
    pub fn meme_hand(&self, seat: &str) -> Option<(String, Vec<ShowMedia>)> {
        self.run.as_ref()?.hand(seat)
    }

    pub fn meme_pick(&mut self, seat: &SeatRef, round_id: &str, media_id: &str, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let (id, hand) = run.hand(&seat.id).ok_or(ShowError::WrongStep)?;
        if id != round_id { return Err(ShowError::StaleRound); }
        if !hand.iter().any(|m| m.media_id == media_id) { return Err(ShowError::InvalidAnswer("Choose a photo from your hand")); }
        let (rs, _) = run.sentence_round().ok_or(ShowError::WrongStep)?;
        let p = rs.sentence.as_mut().ok_or(ShowError::WrongStep)?;
        if p.entries.insert(seat.id.clone(), media_id.to_owned()).as_deref() == Some(media_id) {
            return Ok(Outcome::Unchanged);
        }
        run.names.insert(seat.id.clone(), seat.name.clone());
        run.sentence_settle(ctx);
        Ok(Outcome::Changed)
    }

    pub fn meme_vote(&mut self, seat: &SeatRef, round_id: &str, entry_id: &str, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
        self.ballot_vote(seat, round_id, entry_id, ctx, true)
    }

    /// `show-sentence-submit`: write (or rewrite) the seat's ending while the
    /// round is writing. Never bumps `version`.
    pub fn sentence_submit(&mut self, seat: &SeatRef, round_id: &str, text: &str, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let Stage::Quiz(act, QuizStage::Round(rs)) = &mut run.stage else { return Err(ShowError::StaleRound) };
        if rs.round_id != round_id {
            return Err(ShowError::StaleRound);
        }
        let p = rs.sentence.as_mut().ok_or(ShowError::WrongStep)?;
        if p.stage != SentenceStage::Writing {
            return Err(ShowError::AnswersClosed);
        }
        if p.spectators.contains(&seat.id) {
            return Err(ShowError::Spectating);
        }
        let AnswerKey::Sentence { max_chars, .. } = run.deck.quiz_rounds(*act)[rs.index].key else { return Err(ShowError::WrongStep) };
        let text = clean_text(text, max_chars + 1);
        if text.is_empty() || text.chars().count() > max_chars {
            return Err(ShowError::InvalidAnswer("Write a non-empty answer within the character limit"));
        }
        if p.truth.as_ref().is_some_and(|truth| super::caption_key(truth) == super::caption_key(&text)) {
            return Err(ShowError::InvalidAnswer("Write a different fake caption instead"));
        }
        let first = match p.entries.insert(seat.id.clone(), text.clone()) {
            Some(old) if old == text => return Ok(Outcome::Unchanged),
            old => old.is_none(),
        };
        run.names.insert(seat.id.clone(), seat.name.clone());
        let armed = run.sentence_settle(ctx);
        Ok(if first || armed { Outcome::Changed } else { Outcome::HostCuesOnly })
    }

    /// `show-sentence-vote`: the seat's vote for one ending (not its own:
    /// `self_vote`); a later vote replaces it. Never bumps `version`.
    pub fn sentence_vote(&mut self, seat: &SeatRef, round_id: &str, entry_id: &str, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
        self.ballot_vote(seat, round_id, entry_id, ctx, false)
    }

    fn ballot_vote(&mut self, seat: &SeatRef, round_id: &str, entry_id: &str, ctx: &ShowCtx, meme: bool) -> Result<Outcome, ShowError> {
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let Stage::Quiz(act, QuizStage::Round(rs)) = &mut run.stage else { return Err(ShowError::StaleRound) };
        if matches!(run.deck.quiz_rounds(*act)[rs.index].key, AnswerKey::Meme { .. }) != meme { return Err(ShowError::WrongStep); }
        if rs.round_id != round_id {
            return Err(ShowError::StaleRound);
        }
        let p = rs.sentence.as_mut().ok_or(ShowError::WrongStep)?;
        if p.stage != SentenceStage::Voting {
            return Err(ShowError::AnswersClosed);
        }
        if p.spectators.contains(&seat.id) {
            return Err(ShowError::Spectating);
        }
        let author = p.entry_author(entry_id).ok_or(ShowError::InvalidAnswer("Unknown ending"))?;
        if author == seat.id {
            return Err(ShowError::SelfVote);
        }
        let first = match p.votes.insert(seat.id.clone(), entry_id.to_string()) {
            Some(old) if old == entry_id => return Ok(Outcome::Unchanged),
            Some(_) => false,
            None => true,
        };
        run.names.insert(seat.id.clone(), seat.name.clone());
        let armed = run.sentence_settle(ctx);
        Ok(if first || armed { Outcome::Changed } else { Outcome::HostCuesOnly })
    }

    /// DER-79: the seat's own ending on the open ballot (`(seat, roundId,
    /// entryId)` for each connected seat that wrote one), sent to that phone
    /// only so it can mark "Your entry".
    pub fn sentence_mine(&self, seats: &[SeatRef]) -> Vec<(String, String, String)> {
        let Some(Run { stage: Stage::Quiz(_, QuizStage::Round(rs)), .. }) = &self.run else { return vec![] };
        let Some(p) = rs.sentence.as_ref().filter(|p| p.stage == SentenceStage::Voting) else { return vec![] };
        seats.iter().filter_map(|s| p.entry_of(&s.id).map(|e| (s.id.clone(), rs.round_id.clone(), e.to_string()))).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::super::*;
    use super::*;

    fn seat(id: &str) -> SeatRef {
        SeatRef { id: id.into(), name: id.to_uppercase() }
    }

    fn ctx_at(seats: &[SeatRef], now_ms: i64) -> ShowCtx<'_> {
        ShowCtx { seats, now_ms, timers: TimerConfig::default() }
    }

    fn source() -> DeckSource {
        DeckSource {
            members: ["ann", "bob", "cy", "dee"].iter().map(|m| (m.to_string(), m.to_uppercase())).collect(),
            sentence_starters: vec![crate::sentence_starters::SentenceStarter {
                id: "s1".into(),
                text: "I knew 2026 was cooked when ____".into(),
                source: crate::sentence_starters::StarterSource::Player,
                spice: None,
                author_member_id: Some("dee".into()),
                approved: true,
                updated_at: None,
            }],
            ..Default::default()
        }
    }

    fn gm(e: &mut ShowEngine, cmd: ShowGmCommand, seats: &[SeatRef]) -> Result<Outcome, ShowError> {
        e.gm(&cmd, Some(&source()), &ctx_at(seats, 1_000))
    }

    /// Act 3 with the Finish the Sentence round open (writing).
    fn to_sentence(seats: &[SeatRef]) -> ShowEngine {
        let mut e = ShowEngine::with_seed(5);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, seats).unwrap();
        let index = e.run.as_ref().unwrap().deck.hot_seat.iter().position(|r| r.kind == RoundKind::FinishSentence).expect("a Finish the Sentence round");
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: index, expect_version: None }, seats).unwrap();
        e
    }

    fn view(e: &ShowEngine) -> SentencePublicState {
        e.public_snapshot().view.quiz().and_then(|q| q.sentence.clone()).expect("a sentence round")
    }

    fn rid(e: &ShowEngine) -> String {
        e.public_snapshot().view.quiz().and_then(|q| q.prompt.clone()).unwrap().round_id
    }

    #[test]
    fn writing_voting_reveal_pays_votes_and_crown_once_without_leaking_authors() {
        let seats = [seat("ann"), seat("bob"), seat("cy")];
        let mut e = to_sentence(&seats);
        let (r, v0) = (rid(&e), e.version());
        let w = view(&e);
        assert_eq!((w.stage, w.starter_by.as_deref(), w.entries.len()), (SentenceStage::Writing, Some("DEE"), 0));
        assert_eq!(e.public_snapshot().view.quiz().unwrap().prompt.as_ref().unwrap().title, "I knew 2026 was cooked when ____");
        assert!(e.public_snapshot().round_timer.is_none(), "host-paced: no countdown");
        let c = ctx_at(&seats, 2_000);
        assert_eq!(e.sentence_vote(&seats[0], &r, "e0", &c), Err(ShowError::AnswersClosed));
        assert!(matches!(e.sentence_submit(&seats[0], &r, "   ", &c), Err(ShowError::InvalidAnswer(_))));
        assert!(matches!(e.sentence_submit(&seats[0], &r, &"x".repeat(101), &c), Err(ShowError::InvalidAnswer(_))));
        assert_eq!(e.sentence_submit(&seats[0], &r, "the toaster unionized", &c), Ok(Outcome::Changed));
        assert_eq!(e.sentence_submit(&seats[0], &r, "the toaster unionized", &c), Ok(Outcome::Unchanged));
        assert_eq!(e.sentence_submit(&seats[0], &r, "the fridge unionized", &c), Ok(Outcome::HostCuesOnly), "a rewrite");
        assert_eq!(e.sentence_submit(&seats[1], &r, "grandma got a podcast", &c), Ok(Outcome::Changed));
        assert!(view(&e).entries.is_empty(), "nothing on the TV while writing");
        assert_eq!(e.answer_of(&r, "ann"), Some(AnswerView::Text { text: "the fridge unionized".into() }));
        assert_eq!(e.version(), v0, "room input never bumps version");
        // The last writer: the all-in beat, then the room's clock opens the vote.
        assert_eq!(e.sentence_submit(&seats[2], &r, "the dog filed taxes", &c), Ok(Outcome::Changed));
        assert!(view(&e).all_in);
        let due = 2_000 + TimerConfig::default().all_in_delay_ms as i64;
        assert_eq!(e.next_wake_ms(), Some(due));
        assert_eq!(e.tick(Some(v0), &ctx_at(&seats, due - 1)), Outcome::Unchanged);
        assert_eq!(e.tick(Some(v0), &ctx_at(&seats, due)), Outcome::Changed);
        assert_eq!(e.version(), v0 + 1);
        let vote = view(&e);
        assert_eq!(vote.stage, SentenceStage::Voting);
        assert_eq!(vote.entries.len(), 3);
        assert!(vote.entries.iter().all(|x| x.seat_id.is_none() && x.name.is_none() && x.votes.is_none() && !x.crowned));
        let wire = serde_json::to_string(&e.public_snapshot()).unwrap();
        for name in ["ANN", "BOB", "\"CY\""] {
            assert!(!wire.contains(name), "voting frame names an author ({name}): {wire}");
        }
        assert!(e.host_cues().sentence_board.unwrap().entries.iter().all(|x| x.id.is_some()), "the GM sees who wrote which");
        let id_of = |e: &ShowEngine, text: &str| view(e).entries.iter().find(|x| x.text == text).unwrap().id.clone();
        let (ann, bob) = (id_of(&e, "the fridge unionized"), id_of(&e, "grandma got a podcast"));
        let mine = e.sentence_mine(&seats);
        assert_eq!(mine.len(), 3);
        assert!(mine.contains(&("ann".into(), r.clone(), ann.clone())));
        // Self votes are refused and change nothing.
        let before = e.public_snapshot();
        assert_eq!(e.sentence_vote(&seats[0], &r, &ann, &c), Err(ShowError::SelfVote));
        assert_eq!(ShowError::SelfVote.code(), "self_vote");
        assert_eq!(e.public_snapshot(), before);
        assert!(matches!(e.sentence_vote(&seats[0], &r, "e9", &c), Err(ShowError::InvalidAnswer(_))));
        assert_eq!(e.sentence_vote(&seats[0], &r, &bob, &c), Ok(Outcome::Changed));
        assert_eq!(e.sentence_vote(&seats[1], &r, &bob, &c), Err(ShowError::SelfVote));
        assert_eq!(e.sentence_vote(&seats[1], &r, &ann, &c), Ok(Outcome::Changed));
        assert_eq!(e.sentence_vote(&seats[2], &r, &bob, &c), Ok(Outcome::Changed));
        assert!(view(&e).all_in, "everyone voted: the beat");
        assert_eq!(e.sentence_vote(&seats[2], &r, &ann, &c), Ok(Outcome::HostCuesOnly), "a changed vote is the GM's business");
        assert!(e.scores().is_empty(), "votes alone pay nothing");
        let v1 = e.version();
        assert_eq!(e.tick(Some(v1), &ctx_at(&seats, 2_000 + TimerConfig::default().all_in_delay_ms as i64)), Outcome::Changed);
        let done = view(&e);
        assert_eq!(done.stage, SentenceStage::Revealed);
        let crowned: Vec<&str> = done.entries.iter().filter(|x| x.crowned).filter_map(|x| x.name.as_deref()).collect();
        assert_eq!(crowned, ["ANN"]);
        assert!(done.entries.iter().all(|x| x.seat_id.is_some() && x.votes.is_some()));
        let scores = e.scores();
        let ann_pts = 2 * points::SENTENCE_VOTE + points::SENTENCE_CROWN;
        assert_eq!(scores, BTreeMap::from([("ann".to_string(), ann_pts), ("bob".to_string(), points::SENTENCE_VOTE)]));
        let reveal = e.public_snapshot().view.quiz().unwrap().reveal_data.clone().unwrap();
        assert_eq!(reveal.winner_seat_ids, ["ann"]);
        assert_eq!(reveal.points, scores);
        assert!(e.public_snapshot().advance_timer.is_none(), "host-paced: no auto-advance");
        // A replay (#v2) pays nothing.
        let index = e.public_snapshot().view.quiz().unwrap().round_index;
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: index, expect_version: None }, &seats).unwrap();
        let r2 = rid(&e);
        assert!(r2.ends_with("#v2"));
        for (s, t) in seats.iter().zip(["one", "two", "three"]) {
            e.sentence_submit(s, &r2, t, &c).unwrap();
        }
        gm(&mut e, ShowGmCommand::ShowNext { expect_version: None }, &seats).unwrap();
        let first = view(&e).entries[0].id.clone();
        let voter = seats.iter().find(|s| e.sentence_mine(&seats).iter().all(|(m, _, id)| m != &s.id || *id != first)).unwrap();
        e.sentence_vote(voter, &r2, &first, &c).unwrap();
        gm(&mut e, ShowGmCommand::ShowReveal { expect_version: None }, &seats).unwrap();
        let replay = e.public_snapshot().view.quiz().unwrap().reveal_data.clone().unwrap();
        assert!(replay.already_scored && replay.points.is_empty());
        assert_eq!(e.scores(), scores);
    }

    #[test]
    fn one_ending_skips_the_vote_and_a_leaver_never_deadlocks() {
        let seats = [seat("ann"), seat("bob")];
        let mut e = to_sentence(&seats);
        let r = rid(&e);
        let c = ctx_at(&seats, 2_000);
        e.sentence_submit(&seats[0], &r, "solo ending", &c).unwrap();
        // bob leaves for good: everyone left is in.
        assert_eq!(e.forget_seat("bob"), Outcome::Unchanged, "bob had written nothing");
        assert_eq!(e.seats_changed(&ctx_at(&seats[..1], 2_100)), Outcome::Changed);
        assert!(view(&e).all_in);
        gm(&mut e, ShowGmCommand::ShowNext { expect_version: None }, &seats[..1]).unwrap();
        let v = view(&e);
        assert_eq!(v.stage, SentenceStage::Revealed, "one ending: nothing to vote on");
        assert_eq!(v.entries.len(), 1);
        assert!(e.scores().is_empty());
        // Zero endings reveal too.
        let mut e = to_sentence(&seats);
        gm(&mut e, ShowGmCommand::ShowReveal { expect_version: None }, &seats).unwrap();
        assert_eq!(view(&e).stage, SentenceStage::Revealed);
        gm(&mut e, ShowGmCommand::ShowNext { expect_version: None }, &seats).unwrap();
        assert!(e.public_snapshot().view.quiz().unwrap().sentence.is_none(), "on to the next round");
    }

    /// The seat is the player. Whoever holds the seat (a
    /// reload with no device key, another phone) rewrites its ending and
    /// changes its vote; never a vote for its own ending.
    #[test]
    fn whoever_holds_the_seat_writes_and_votes_for_it() {
        let seats = [seat("ann"), seat("bob"), seat("cy")];
        let mut e = to_sentence(&seats);
        let r = rid(&e);
        let c = ctx_at(&seats, 2_000);
        e.sentence_submit(&seats[0], &r, "the toaster unionized", &c).unwrap();
        e.sentence_submit(&seats[1], &r, "grandma got a podcast", &c).unwrap();
        // Ann reloads (a fresh socket, no key): the same seat, so it rewrites.
        assert_eq!(e.sentence_submit(&seats[0], &r, "the fridge unionized", &c), Ok(Outcome::HostCuesOnly));
        assert_eq!(e.answer_of(&r, "ann"), Some(AnswerView::Text { text: "the fridge unionized".into() }));
        gm(&mut e, ShowGmCommand::ShowNext { expect_version: None }, &seats).unwrap();
        let id_of = |e: &ShowEngine, text: &str| view(e).entries.iter().find(|x| x.text == text).unwrap().id.clone();
        let (ann, bob) = (id_of(&e, "the fridge unionized"), id_of(&e, "grandma got a podcast"));
        assert!(e.sentence_mine(&seats).contains(&("ann".into(), r.clone(), ann.clone())));
        let tally = e.host_cues().sentence_board;
        assert_eq!(e.sentence_vote(&seats[0], &r, &ann, &c), Err(ShowError::SelfVote));
        assert_eq!(e.host_cues().sentence_board, tally, "a refused self-vote changes nothing");
        assert_eq!(e.sentence_vote(&seats[0], &r, &bob, &c), Ok(Outcome::Changed));
        assert_eq!(e.sentence_vote(&seats[2], &r, &ann, &c), Ok(Outcome::Changed));
        // Cy's seat moves to another phone: it changes the seat's vote.
        assert_eq!(e.sentence_vote(&seats[2], &r, &bob, &c), Ok(Outcome::HostCuesOnly));
        let board = e.host_cues().sentence_board.unwrap();
        assert_eq!(board.entries.iter().map(|x| x.votes).sum::<u32>(), 2, "one vote per seat");
        // A self-vote after a vote keeps the old vote.
        let tally = e.host_cues().sentence_board;
        assert_eq!(e.sentence_vote(&seats[0], &r, &ann, &c), Err(ShowError::SelfVote));
        assert_eq!(e.host_cues().sentence_board, tally);
    }

    /// Only a seat first seen during the armed beat
    /// spectates; a seat that was here (a writer whose phone blipped) comes
    /// back playing. An armed beat always fires, whoever is connected.
    #[test]
    fn only_new_seats_spectate_and_an_armed_beat_never_waits() {
        let (ann, bob, cy, dee) = (seat("ann"), seat("bob"), seat("cy"), seat("dee"));
        let three = [ann.clone(), bob.clone(), cy.clone()];
        let mut e = to_sentence(&three);
        let r = rid(&e);
        let delay = TimerConfig::default().all_in_delay_ms as i64;
        e.sentence_submit(&cy, &r, "three", &ctx_at(&three, 1_000)).unwrap();
        // Cy's phone drops; Ann and Bob finish: the beat arms.
        let two = [ann.clone(), bob.clone()];
        e.seats_changed(&ctx_at(&two, 1_050));
        e.sentence_submit(&ann, &r, "one", &ctx_at(&two, 1_100)).unwrap();
        assert_eq!(e.sentence_submit(&bob, &r, "two", &ctx_at(&two, 1_100)), Ok(Outcome::Changed));
        assert!(view(&e).all_in);
        // Cy comes back in the beat: still playing, ending kept. Dee is new: a spectator.
        let four = [ann.clone(), bob.clone(), cy.clone(), dee.clone()];
        assert_eq!(e.seats_changed(&ctx_at(&four, 1_200)), Outcome::Changed);
        assert_eq!(view(&e).spectator_seat_ids, ["dee"]);
        assert_eq!(e.sentence_submit(&cy, &r, "three!", &ctx_at(&four, 1_300)), Ok(Outcome::HostCuesOnly));
        assert_eq!(e.sentence_submit(&dee, &r, "four", &ctx_at(&four, 1_300)), Err(ShowError::Spectating));
        assert_eq!(ShowError::Spectating.code(), "spectating");
        let v = e.version();
        assert_eq!(e.tick(Some(v), &ctx_at(&four, 1_100 + delay)), Outcome::Changed);
        assert_eq!(view(&e).stage, SentenceStage::Voting);
        assert_eq!(view(&e).entries.len(), 3);
        // Ann and Bob vote; Cy has dropped again. Dee watches.
        let ids: Vec<String> = view(&e).entries.iter().map(|x| x.id.clone()).collect();
        let mine = e.sentence_mine(&four);
        let other = |s: &str| ids.iter().find(|id| !mine.iter().any(|(m, _, x)| m == s && x == *id)).unwrap().clone();
        let here = [ann.clone(), bob.clone(), dee.clone()];
        let t = 1_100 + delay + 100;
        e.sentence_vote(&ann, &r, &other("ann"), &ctx_at(&here, t)).unwrap();
        assert_eq!(e.sentence_vote(&bob, &r, &other("bob"), &ctx_at(&here, t)), Ok(Outcome::Changed));
        assert!(view(&e).all_in, "a spectator never holds the vote up");
        // Everyone drops, then only the spectator is back: the beat fires anyway.
        assert_eq!(e.seats_changed(&ctx_at(&[], t + 10)), Outcome::Unchanged);
        assert_eq!(e.seats_changed(&ctx_at(&[dee.clone()], t + 20)), Outcome::Unchanged);
        assert_eq!(e.next_wake_ms(), Some(t + delay));
        let v = e.version();
        assert_eq!(e.tick(Some(v), &ctx_at(&[dee.clone()], t + delay)), Outcome::Changed);
        assert_eq!(view(&e).stage, SentenceStage::Revealed);
        // The next round: nobody spectates.
        let index = e.public_snapshot().view.quiz().unwrap().round_index;
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: index, expect_version: None }, &four).unwrap();
        assert!(view(&e).spectator_seat_ids.is_empty());
    }

    /// An empty room is no dead end either: an armed beat
    /// with nobody connected still fires.
    #[test]
    fn an_armed_beat_fires_with_nobody_connected() {
        let two = [seat("ann"), seat("bob")];
        let mut e = to_sentence(&two);
        let r = rid(&e);
        e.sentence_submit(&two[0], &r, "one", &ctx_at(&two, 1_000)).unwrap();
        e.sentence_submit(&two[1], &r, "two", &ctx_at(&two, 1_000)).unwrap();
        e.seats_changed(&ctx_at(&[], 1_100));
        let due = 1_000 + TimerConfig::default().all_in_delay_ms as i64;
        assert_eq!(e.next_wake_ms(), Some(due));
        let v = e.version();
        assert_eq!(e.tick(Some(v), &ctx_at(&[], due)), Outcome::Changed);
        assert_eq!(view(&e).stage, SentenceStage::Voting);
    }

    /// The vote never closes by itself before the TV has
    /// shown every page of the ballot once; the GM's Reveal still overrides.
    #[test]
    fn voting_waits_for_every_tv_page_but_the_gm_can_reveal() {
        let seats: Vec<SeatRef> = ["ann", "bob", "cy", "dee", "eve"].iter().map(|s| seat(s)).collect();
        let mut e = to_sentence(&seats);
        let r = rid(&e);
        for (i, s) in seats.iter().enumerate() {
            e.sentence_submit(s, &r, &format!("{i}{}", "\u{ff37}".repeat(99)), &ctx_at(&seats, 1_000)).unwrap();
        }
        gm(&mut e, ShowGmCommand::ShowNext { expect_version: None }, &seats).unwrap(); // voting opens at 1_000
        let ids: Vec<String> = view(&e).entries.iter().map(|x| x.id.clone()).collect();
        assert_eq!(tv_pages(view(&e).entries.iter().map(|x| x.text.as_str())), 2);
        let mine = e.sentence_mine(&seats);
        for s in &seats {
            let pick = ids.iter().find(|id| !mine.iter().any(|(m, _, x)| *m == s.id && x == *id)).unwrap();
            e.sentence_vote(s, &r, pick, &ctx_at(&seats, 3_000)).unwrap();
        }
        assert!(view(&e).all_in);
        let shown = 1_000 + 2 * SENTENCE_PAGE_MS;
        assert_eq!(e.next_wake_ms(), Some(shown), "not 1.5s after the last vote");
        let v = e.version();
        assert_eq!(e.tick(Some(v), &ctx_at(&seats, 3_000 + TimerConfig::default().all_in_delay_ms as i64)), Outcome::Unchanged);
        assert_eq!(view(&e).stage, SentenceStage::Voting);
        gm(&mut e, ShowGmCommand::ShowReveal { expect_version: None }, &seats).unwrap();
        assert_eq!(view(&e).stage, SentenceStage::Revealed, "the GM's Reveal overrides");
    }

    #[test]
    fn tv_pages_budget_every_character_as_the_widest_glyph() {
        assert_eq!(tv_page_size(12), 12);
        assert_eq!(tv_page_size(30), 8);
        assert_eq!(tv_page_size(60), 4);
        assert_eq!(tv_page_size(100), 3);
        let w60 = "W".repeat(60);
        let fw100 = "\u{ff37}".repeat(100);
        assert_eq!(tv_pages(std::iter::repeat_n(w60.as_str(), 12)), 3);
        assert_eq!(tv_pages(std::iter::repeat_n(fw100.as_str(), 12)), 4);
        assert_eq!(tv_pages(std::iter::repeat_n("short", 12)), 1);
        assert_eq!(tv_pages(std::iter::empty()), 0);
    }

    #[test]
    fn jump_round_is_gm_paced_and_bounded() {
        let seats = [seat("ann")];
        let mut e = ShowEngine::with_seed(5);
        assert_eq!(gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: 0, expect_version: None }, &seats), Err(ShowError::NotRunning));
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &seats).unwrap();
        let n = e.run.as_ref().unwrap().deck.hot_seat.len();
        let cues = e.host_cues();
        assert_eq!(cues.rounds.len(), n);
        assert_eq!(cues.rounds.last().map(|r| r.kind), Some(RoundKind::PersonalJeopardy));
        assert_eq!(gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: n, expect_version: None }, &seats), Err(ShowError::InvalidInput("No such round")));
        let v = e.version();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: n - 1, expect_version: Some(v + 1) }, &seats), Err(ShowError::StaleVersion));
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: n - 1, expect_version: Some(v) }, &seats).unwrap();
        let q = e.public_snapshot();
        assert_eq!(q.view.quiz().unwrap().prompt.as_ref().unwrap().kind, RoundKind::PersonalJeopardy);
        let wire = serde_json::to_value(ShowGmCommand::ShowJumpRound { round_index: 2, expect_version: Some(7) }).unwrap();
        assert_eq!(wire, serde_json::json!({ "type": "show-jump-round", "roundIndex": 2, "expectVersion": 7 }));
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, &seats).unwrap();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: 0, expect_version: None }, &seats), Err(ShowError::WrongStep));
        let room = serde_json::to_value(ShowRoomCommand::ShowSentenceVote { round_id: "r".into(), entry_id: "e1".into() }).unwrap();
        assert_eq!(room, serde_json::json!({ "type": "show-sentence-vote", "roundId": "r", "entryId": "e1" }));
    }
}
