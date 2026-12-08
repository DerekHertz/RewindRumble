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
//! PR #161 seat rule: the seat owns its ending and its one vote. A phone that
//! takes a seat over mid-round IS that seat (it is told "Your entry" and
//! cannot vote for it), but only the phone (`hand`: device key, else
//! connection) that sent the seat's ending or vote may replace it
//! (`other_phone`). A seat that connects while the all-in beat is armed sits
//! the rest of the round out (`spectatorSeatIds`, `spectating`), so a late
//! arrival never "misses" a vote the room already finished. An armed beat
//! with nobody connected pauses until a phone is back. The ballot is a seeded shuffle with
//! opaque ids (`e0`, `e1`, …): while the round is open no public frame says
//! who wrote what. A seat cannot vote for its own ending (`self_vote`).
//! The reveal crowns the most-voted ending(s) and names every author:
//! [`points::SENTENCE_VOTE`] per vote received, plus
//! [`points::SENTENCE_CROWN`] for the crown, paid once per run. The round is
//! host-paced (untimed, no auto-advance). Room input never bumps `version`:
//! when everyone is in, the all-in beat arms `due_at` and the room's clock
//! moves the round on with a versioned `show-next`.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::{
    clean_text, mix, points, shuffled, AnswerKey, Outcome, QuizAct, QuizStage, RevealData, RoundState, RoundStep, Run, Scored, SeatRef, ShowCtx,
    ShowEngine, ShowError, Stage, TextAnswer,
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

#[derive(Debug, Clone, PartialEq, Eq)]
struct Entry {
    text: String,
    /// The phone that wrote it (only it may rewrite it).
    hand: String,
}

/// One Finish the Sentence round's live play.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct SentencePlay {
    pub(super) stage: SentenceStage,
    /// seat -> ending.
    entries: BTreeMap<String, Entry>,
    /// The ballot, in display order: `(entry id, author seat)`. Dealt when voting opens.
    ballot: Vec<(String, String)>,
    /// voter seat -> entry id.
    votes: BTreeMap<String, String>,
    /// voter seat -> the phone that cast the vote (only it may change it).
    vote_hands: BTreeMap<String, String>,
    /// Seats that connected while the all-in beat was armed: they sit this round out.
    spectators: BTreeSet<String>,
    /// The all-in beat: when the room's clock moves the round on.
    pub(super) due_at: Option<i64>,
}

impl SentencePlay {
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
        self.entries.get(seat).map(|e| e.text.as_str())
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
    /// Every connected seat still playing this round is in for the current stage.
    fn all_in(&self, seats: &[SeatRef]) -> bool {
        let playing: Vec<&SeatRef> = seats.iter().filter(|s| !self.spectators.contains(&s.id)).collect();
        self.stage != SentenceStage::Revealed && !playing.is_empty() && playing.iter().all(|s| self.is_in(&s.id))
    }
    /// A guest left for good: their ending (still writing) or vote goes.
    pub(super) fn forget(&mut self, seat: &str) -> bool {
        match self.stage {
            SentenceStage::Writing => self.entries.remove(seat).is_some(),
            SentenceStage::Voting => {
                self.vote_hands.remove(seat);
                self.votes.remove(seat).is_some()
            }
            SentenceStage::Revealed => false,
        }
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
}

/// The open Finish the Sentence round as every TV and phone sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentencePublicState {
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
        AnswerKey::Sentence { author_name, seed } => Some((author_name.as_deref(), *seed)),
        _ => None,
    }
}

impl Run {
    fn sentence_round(&mut self) -> Option<(&mut RoundState, u64)> {
        let deck = &self.deck;
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &mut self.stage else { return None };
        let seed = deck.hot_seat.get(rs.index).and_then(|r| starter_parts(&r.key)).map(|(_, s)| s)?;
        rs.sentence.is_some().then_some((rs, seed))
    }

    pub(super) fn sentence_open(&self) -> bool {
        matches!(&self.stage, Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) if rs.is_open() && rs.sentence.is_some())
    }

    /// When the all-in beat ends (an open round everyone is in on).
    pub(super) fn sentence_due_at(&self) -> Option<i64> {
        match &self.stage {
            Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) if rs.is_open() => rs.sentence.as_ref().and_then(|p| p.due_at),
            _ => None,
        }
    }

    /// Brings the open round in line with the connected seats: while the
    /// all-in beat is armed, a seat that is not in becomes a spectator; an
    /// armed beat with nobody connected pauses; otherwise the beat arms once
    /// every seat still playing is in. `true` if the public round moved.
    pub(super) fn sentence_settle(&mut self, ctx: &ShowCtx) -> bool {
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &mut self.stage else { return false };
        let Some(p) = rs.sentence.as_mut() else { return false };
        if !rs.step.eq(&RoundStep::Open) {
            return false;
        }
        if p.due_at.is_some() {
            if ctx.seats.is_empty() {
                p.due_at = None;
                return true;
            }
            let late: Vec<String> = ctx.seats.iter().filter(|s| !p.is_in(&s.id) && !p.spectators.contains(&s.id)).map(|s| s.id.clone()).collect();
            let moved = !late.is_empty();
            p.spectators.extend(late);
            return moved;
        }
        if !p.all_in(ctx.seats) {
            return false;
        }
        p.due_at = Some(ctx.now_ms.saturating_add(i64::try_from(ctx.timers.all_in_delay_ms).unwrap_or(i64::MAX)));
        true
    }

    /// GM `Next` / `Reveal` (or the all-in beat) on an open round: writing
    /// opens the vote (straight to the reveal with fewer than 2 endings);
    /// voting reveals.
    pub(super) fn sentence_advance(&mut self) {
        let Some((rs, seed)) = self.sentence_round() else { return };
        if !rs.is_open() {
            return;
        }
        let round_id = rs.round_id.clone();
        let Some(p) = rs.sentence.as_mut() else { return };
        p.due_at = None;
        match p.stage {
            SentenceStage::Writing if p.entries.len() >= 2 => {
                let seats: Vec<String> = shuffled(p.entries.keys().cloned().collect(), mix(seed, &round_id));
                p.ballot = seats.into_iter().enumerate().map(|(i, s)| (format!("e{i}"), s)).collect();
                p.stage = SentenceStage::Voting;
            }
            SentenceStage::Writing | SentenceStage::Voting => {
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
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &mut self.stage else { return };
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
        let reveal = RevealData {
            correct_choice_id: None,
            correct_side: None,
            actual_value: None,
            note: Some(note),
            tally: vec![],
            survey_tally: None,
            side_tally: None,
            custom_answers: vec![],
            text_answers: p
                .ballot
                .iter()
                .filter_map(|(_, s)| p.entries.get(s).map(|e| TextAnswer { seat_id: s.clone(), text: e.text.clone() }))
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
        };
        let Some(deck_id) = self.deck.hot_seat.get(index).map(|r| r.id.clone()) else { return };
        let scored = Scored { reveal: reveal.clone(), correct: BTreeSet::new(), majority: BTreeSet::new(), fastest: None, hot_seat_votes: BTreeMap::new() };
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
                    let text = p.entries.get(seat)?.text.clone();
                    let votes = p.votes_for(id);
                    Some(SentenceEntryView {
                        id: id.clone(),
                        number: i + 1,
                        text,
                        seat_id: revealed.then(|| seat.clone()),
                        name: revealed.then(|| self.names.get(seat).cloned().unwrap_or_else(|| seat.clone())),
                        votes: revealed.then_some(votes),
                        crowned: revealed && top > 0 && votes == top,
                    })
                })
                .collect(),
        };
        SentencePublicState {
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
                .map(|(s, e)| SentenceHostEntry { id: None, seat_id: s.clone(), name: name(s), text: e.text.clone(), votes: 0 })
                .collect()
        } else {
            p.ballot
                .iter()
                .filter_map(|(id, s)| {
                    let e = p.entries.get(s)?;
                    Some(SentenceHostEntry { id: Some(id.clone()), seat_id: s.clone(), name: name(s), text: e.text.clone(), votes: p.votes_for(id) })
                })
                .collect()
        };
        SentenceHostBoard { stage: p.stage, entries }
    }

    /// The GM's next step on the open round.
    pub(super) fn sentence_hint(p: &SentencePlay) -> String {
        match p.stage {
            SentenceStage::Writing if p.entries.len() < 2 => {
                format!("Waiting for endings ({} in). Next with fewer than 2 skips the vote", p.entries.len())
            }
            SentenceStage::Writing => format!("{} endings in. Next: start voting", p.entries.len()),
            SentenceStage::Voting => format!("{} votes in. Next: reveal the winner", p.votes.len()),
            SentenceStage::Revealed => "Next: next round".into(),
        }
    }
}

impl ShowEngine {
    /// `show-sentence-submit`: write (or rewrite, from the same phone) your
    /// ending while the round is writing. `hand` names the phone. Never bumps
    /// `version`.
    pub fn sentence_submit(&mut self, seat: &SeatRef, hand: &str, round_id: &str, text: &str, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &mut run.stage else { return Err(ShowError::StaleRound) };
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
        if p.entries.get(&seat.id).is_some_and(|e| e.hand != hand) {
            return Err(ShowError::OtherPhone);
        }
        let text = clean_text(text, MAX_SENTENCE_ENDING_CHARS + 1);
        if text.is_empty() || text.chars().count() > MAX_SENTENCE_ENDING_CHARS {
            return Err(ShowError::InvalidAnswer("Endings are 1-100 characters"));
        }
        let first = match p.entries.get_mut(&seat.id) {
            Some(e) if e.text == text => return Ok(Outcome::Unchanged),
            Some(e) => {
                e.text = text;
                false
            }
            None => {
                p.entries.insert(seat.id.clone(), Entry { text, hand: hand.to_string() });
                true
            }
        };
        run.names.insert(seat.id.clone(), seat.name.clone());
        let armed = run.sentence_settle(ctx);
        Ok(if first || armed { Outcome::Changed } else { Outcome::HostCuesOnly })
    }

    /// `show-sentence-vote`: vote for one ending (not your own: `self_vote`);
    /// a later vote from the same phone replaces it. Never bumps `version`.
    pub fn sentence_vote(&mut self, seat: &SeatRef, hand: &str, round_id: &str, entry_id: &str, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &mut run.stage else { return Err(ShowError::StaleRound) };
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
        if p.vote_hands.get(&seat.id).is_some_and(|h| h != hand) {
            return Err(ShowError::OtherPhone);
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
        p.vote_hands.insert(seat.id.clone(), hand.to_string());
        run.names.insert(seat.id.clone(), seat.name.clone());
        let armed = run.sentence_settle(ctx);
        Ok(if first || armed { Outcome::Changed } else { Outcome::HostCuesOnly })
    }

    /// DER-79: the seat's own ending on the open ballot (`(seat, roundId,
    /// entryId)` for each connected seat that wrote one), sent to that phone
    /// only so it can mark "Your entry".
    pub fn sentence_mine(&self, seats: &[SeatRef]) -> Vec<(String, String, String)> {
        let Some(Run { stage: Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)), .. }) = &self.run else { return vec![] };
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
        assert_eq!(e.sentence_vote(&seats[0], &seats[0].id, &r, "e0", &c), Err(ShowError::AnswersClosed));
        assert!(matches!(e.sentence_submit(&seats[0], &seats[0].id, &r, "   ", &c), Err(ShowError::InvalidAnswer(_))));
        assert!(matches!(e.sentence_submit(&seats[0], &seats[0].id, &r, &"x".repeat(101), &c), Err(ShowError::InvalidAnswer(_))));
        assert_eq!(e.sentence_submit(&seats[0], &seats[0].id, &r, "the toaster unionized", &c), Ok(Outcome::Changed));
        assert_eq!(e.sentence_submit(&seats[0], &seats[0].id, &r, "the toaster unionized", &c), Ok(Outcome::Unchanged));
        assert_eq!(e.sentence_submit(&seats[0], &seats[0].id, &r, "the fridge unionized", &c), Ok(Outcome::HostCuesOnly), "a rewrite");
        assert_eq!(e.sentence_submit(&seats[1], &seats[1].id, &r, "grandma got a podcast", &c), Ok(Outcome::Changed));
        assert!(view(&e).entries.is_empty(), "nothing on the TV while writing");
        assert_eq!(e.answer_of(&r, "ann"), Some(AnswerView::Text { text: "the fridge unionized".into() }));
        assert_eq!(e.version(), v0, "room input never bumps version");
        // The last writer: the all-in beat, then the room's clock opens the vote.
        assert_eq!(e.sentence_submit(&seats[2], &seats[2].id, &r, "the dog filed taxes", &c), Ok(Outcome::Changed));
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
        assert_eq!(e.sentence_vote(&seats[0], &seats[0].id, &r, &ann, &c), Err(ShowError::SelfVote));
        assert_eq!(ShowError::SelfVote.code(), "self_vote");
        assert_eq!(e.public_snapshot(), before);
        assert!(matches!(e.sentence_vote(&seats[0], &seats[0].id, &r, "e9", &c), Err(ShowError::InvalidAnswer(_))));
        assert_eq!(e.sentence_vote(&seats[0], &seats[0].id, &r, &bob, &c), Ok(Outcome::Changed));
        assert_eq!(e.sentence_vote(&seats[1], &seats[1].id, &r, &bob, &c), Err(ShowError::SelfVote));
        assert_eq!(e.sentence_vote(&seats[1], &seats[1].id, &r, &ann, &c), Ok(Outcome::Changed));
        assert_eq!(e.sentence_vote(&seats[2], &seats[2].id, &r, &bob, &c), Ok(Outcome::Changed));
        assert!(view(&e).all_in, "everyone voted: the beat");
        assert_eq!(e.sentence_vote(&seats[2], &seats[2].id, &r, &ann, &c), Ok(Outcome::HostCuesOnly), "a changed vote is the GM's business");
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
            e.sentence_submit(s, &s.id, &r2, t, &c).unwrap();
        }
        gm(&mut e, ShowGmCommand::ShowNext { expect_version: None }, &seats).unwrap();
        let first = view(&e).entries[0].id.clone();
        let voter = seats.iter().find(|s| e.sentence_mine(&seats).iter().all(|(m, _, id)| m != &s.id || *id != first)).unwrap();
        e.sentence_vote(voter, &voter.id, &r2, &first, &c).unwrap();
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
        e.sentence_submit(&seats[0], &seats[0].id, &r, "solo ending", &c).unwrap();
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

    /// P2-1: the seat owns its ending and its one vote. A phone that takes
    /// over a seat mid-round is that seat ("Your entry", no self-vote), but
    /// cannot replace what the seat's earlier phone already sent.
    #[test]
    fn a_phone_taking_over_a_seat_cannot_replace_its_ending_or_vote() {
        let seats = [seat("ann"), seat("bob"), seat("cy")];
        let mut e = to_sentence(&seats);
        let r = rid(&e);
        let c = ctx_at(&seats, 2_000);
        e.sentence_submit(&seats[0], "ann-phone", &r, "the toaster unionized", &c).unwrap();
        e.sentence_submit(&seats[1], "bob-phone", &r, "grandma got a podcast", &c).unwrap();
        // Ann's phone drops; another phone joins her seat and tries to rewrite.
        let before = e.host_cues().sentence_board;
        assert_eq!(e.sentence_submit(&seats[0], "other-phone", &r, "HIJACKED", &c), Err(ShowError::OtherPhone));
        assert_eq!(e.host_cues().sentence_board, before, "nothing changed");
        assert_eq!(e.sentence_submit(&seats[0], "ann-phone", &r, "the fridge unionized", &c), Ok(Outcome::HostCuesOnly), "her own phone still can");
        gm(&mut e, ShowGmCommand::ShowNext { expect_version: None }, &seats).unwrap();
        let id_of = |e: &ShowEngine, text: &str| view(e).entries.iter().find(|x| x.text == text).unwrap().id.clone();
        let (ann, bob) = (id_of(&e, "the fridge unionized"), id_of(&e, "grandma got a podcast"));
        // The new phone is Ann's seat now: told "Your entry", refused a self-vote.
        assert!(e.sentence_mine(&seats).contains(&("ann".into(), r.clone(), ann.clone())));
        assert_eq!(e.sentence_vote(&seats[0], "other-phone", &r, &ann, &c), Err(ShowError::SelfVote));
        // Its first vote lands, and it may change it; Ann's old phone may not.
        assert_eq!(e.sentence_vote(&seats[0], "other-phone", &r, &bob, &c), Ok(Outcome::Changed));
        let tally = e.host_cues().sentence_board;
        assert_eq!(e.sentence_vote(&seats[0], "ann-phone", &r, "e9", &c), Err(ShowError::OtherPhone), "checked before the entry");
        assert_eq!(e.host_cues().sentence_board, tally);
        // Bob votes from his phone; a takeover of his seat cannot replace it.
        e.sentence_vote(&seats[1], "bob-phone", &r, &ann, &c).unwrap();
        let tally = e.host_cues().sentence_board;
        let cy_id = |e: &ShowEngine| view(e).entries.iter().map(|x| x.id.clone()).find(|id| *id != ann && *id != bob);
        assert_eq!(cy_id(&e), None, "cy never wrote");
        assert_eq!(e.sentence_vote(&seats[1], "thief", &r, &bob, &c), Err(ShowError::OtherPhone));
        assert_eq!(e.host_cues().sentence_board, tally);
        assert_eq!(ShowError::OtherPhone.code(), "other_phone");
    }

    /// P2-2: a phone that joins while the all-in beat is armed sits the
    /// round out (its phone says so); the beat still fires. An armed beat
    /// with nobody connected pauses until a phone is back.
    #[test]
    fn joiners_during_the_beat_spectate_and_an_empty_room_pauses_it() {
        let (ann, bob, cy) = (seat("ann"), seat("bob"), seat("cy"));
        let two = [ann.clone(), bob.clone()];
        let three = [ann.clone(), bob.clone(), cy.clone()];
        let mut e = to_sentence(&two);
        let r = rid(&e);
        let delay = TimerConfig::default().all_in_delay_ms as i64;
        e.sentence_submit(&ann, "a", &r, "one", &ctx_at(&two, 1_000)).unwrap();
        e.sentence_submit(&bob, "b", &r, "two", &ctx_at(&two, 1_000)).unwrap();
        assert!(view(&e).all_in);
        // Cy joins in the writing beat: a spectator for this round.
        assert_eq!(e.seats_changed(&ctx_at(&three, 1_100)), Outcome::Changed);
        assert_eq!(view(&e).spectator_seat_ids, ["cy"]);
        assert!(view(&e).all_in, "the beat stays armed");
        assert_eq!(e.sentence_submit(&cy, "c", &r, "three", &ctx_at(&three, 1_200)), Err(ShowError::Spectating));
        assert_eq!(ShowError::Spectating.code(), "spectating");
        let v = e.version();
        assert_eq!(e.tick(Some(v), &ctx_at(&three, 1_000 + delay)), Outcome::Changed);
        assert_eq!(view(&e).stage, SentenceStage::Voting);
        assert_eq!(view(&e).entries.len(), 2);
        assert_eq!(view(&e).spectator_seat_ids, ["cy"], "for the whole round");
        let ids: Vec<String> = view(&e).entries.iter().map(|x| x.id.clone()).collect();
        assert_eq!(e.sentence_vote(&cy, "c", &r, &ids[0], &ctx_at(&three, 2_000)), Err(ShowError::Spectating));
        // Ann and Bob vote: everyone playing is in, so the beat arms without Cy.
        let mine = e.sentence_mine(&three);
        let other = |s: &str| ids.iter().find(|id| !mine.iter().any(|(m, _, x)| m == s && x == *id)).unwrap().clone();
        let t = 1_000 + delay + 100;
        e.sentence_vote(&ann, "a", &r, &other("ann"), &ctx_at(&three, t)).unwrap();
        assert_eq!(e.sentence_vote(&bob, "b", &r, &other("bob"), &ctx_at(&three, t)), Ok(Outcome::Changed));
        assert!(view(&e).all_in, "a spectator never holds the vote up");
        // A late joiner in the voting beat also spectates; the beat still reveals.
        let dee = seat("dee");
        let four = [ann.clone(), bob.clone(), cy.clone(), dee.clone()];
        e.seats_changed(&ctx_at(&four, t + 10));
        assert_eq!(view(&e).spectator_seat_ids, ["cy", "dee"]);
        // Everyone disconnects: the beat pauses (no wake, a due tick does nothing).
        assert_eq!(e.seats_changed(&ctx_at(&[], t + 20)), Outcome::Changed);
        assert!(!view(&e).all_in);
        assert_eq!(e.next_wake_ms(), None);
        let v = e.version();
        assert_eq!(e.tick(Some(v), &ctx_at(&[], t + delay)), Outcome::Unchanged);
        assert_eq!(view(&e).stage, SentenceStage::Voting);
        // Ann is back: everyone playing is in again, a fresh beat.
        assert_eq!(e.seats_changed(&ctx_at(&[ann.clone()], t + 5_000)), Outcome::Changed);
        assert_eq!(e.next_wake_ms(), Some(t + 5_000 + delay));
        assert_eq!(e.tick(Some(v), &ctx_at(&[ann.clone()], t + 5_000 + delay)), Outcome::Changed);
        assert_eq!(view(&e).stage, SentenceStage::Revealed);
        // The next round: nobody spectates.
        let index = e.public_snapshot().view.quiz().unwrap().round_index;
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: index, expect_version: None }, &four).unwrap();
        assert!(view(&e).spectator_seat_ids.is_empty());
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
