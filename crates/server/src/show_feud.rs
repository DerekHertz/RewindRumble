//! DER-76 Family Feud boards in Act 3: Gold vs Coral teams, a faceoff
//! buzzer, host-flipped tiles, three strikes and the steal.
//!
//! faceoff --buzz / set control--> playing --3 strikes--> steal
//! playing --every tile flipped--> resolved (control team wins the bank)
//! steal --tile--> resolved (steal team wins bank + tile)
//! steal --strike ("steal missed")--> resolved (control team keeps the bank)
//!
//! A board is an open Hot Seat round (`vote`) until it resolves, then a
//! normal reveal whose `points` pay every member of the winning team
//! `bank × FEUD_POINT_SCALE`. Boards are untimed and never auto-advance.
//! Room input (the buzz) never bumps `version`, like every answer.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::{
    mix, shuffled, AnswerKey, ChoiceRound, Outcome, QuizAct, QuizStage, RevealData, RoundState, RoundStep, Run, Scored, SeatRef, ShowCtx,
    ShowEngine, ShowError, ShowGmCommand, Stage,
};
use crate::feud_boards::FeudBoardAnswer;

/// Strikes before the other team gets to steal.
pub const FEUD_STRIKES: u8 = 3;
/// Each winning-team member's score: the board points banked × this.
pub const FEUD_POINT_SCALE: i64 = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeudTeam {
    Gold,
    Coral,
}

impl FeudTeam {
    pub fn other(self) -> Self {
        match self {
            FeudTeam::Gold => FeudTeam::Coral,
            FeudTeam::Coral => FeudTeam::Gold,
        }
    }
    fn name(self) -> &'static str {
        match self {
            FeudTeam::Gold => "Gold",
            FeudTeam::Coral => "Coral",
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeudStage {
    #[default]
    Faceoff,
    Playing,
    Steal,
    Resolved,
}

/// One answer slot. `label`/`points` only once it is flipped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeudTile {
    /// 1-based rank (the number on the tile).
    pub rank: usize,
    pub revealed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub points: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeudTeams {
    pub gold: Vec<String>,
    pub coral: Vec<String>,
}

/// Board points each team banked this run (not the seats' scores).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeudTeamScores {
    pub gold: i64,
    pub coral: i64,
}

impl FeudTeamScores {
    fn add(&mut self, team: FeudTeam, n: i64) {
        match team {
            FeudTeam::Gold => self.gold = self.gold.saturating_add(n),
            FeudTeam::Coral => self.coral = self.coral.saturating_add(n),
        }
    }
}

/// The public board (`QuizView.feud`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeudBoardView {
    pub stage: FeudStage,
    pub tiles: Vec<FeudTile>,
    pub strikes: u8,
    /// Points flipped so far this board.
    pub round_bank: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub control_team: Option<FeudTeam>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buzzed_seat_id: Option<String>,
    /// The member who pitched the board: their buzzer is locked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_seat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub winner_team: Option<FeudTeam>,
    #[serde(default, skip_serializing_if = "super::is_false")]
    pub steal_missed: bool,
    pub teams: FeudTeams,
    pub team_scores: FeudTeamScores,
}

/// GM-only: the whole answer key of the board on screen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeudHostBoard {
    pub answers: Vec<FeudBoardAnswer>,
    /// 0-based ranks already flipped.
    pub flipped: Vec<usize>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct FeudPlay {
    pub(super) stage: FeudStage,
    pub(super) flipped: BTreeSet<usize>,
    strikes: u8,
    control: Option<FeudTeam>,
    buzzed: Option<String>,
    bank: u32,
    winner: Option<FeudTeam>,
    steal_missed: bool,
}

impl FeudPlay {
    pub(super) fn hint(&self) -> &'static str {
        match self.stage {
            FeudStage::Faceoff => "Faceoff! First buzz wins control (or tap a team to hand it over)",
            FeudStage::Playing => "Tap a tile when they name it; STRIKE for a miss (3 strikes = steal)",
            FeudStage::Steal => "Steal! Tap their answer, or STEAL MISSED",
            FeudStage::Resolved => "Reveal Remaining, then Next round",
        }
    }
}

/// Deals every seat without a team to the smaller one (Gold on a tie), in
/// join order, so the first board splits the room alternately. `true` if any
/// seat was dealt.
pub(super) fn deal_new_seats(teams: &mut BTreeMap<String, FeudTeam>, seats: &[SeatRef]) -> bool {
    let mut moved = false;
    for s in seats {
        if teams.contains_key(&s.id) {
            continue;
        }
        let gold = teams.values().filter(|t| **t == FeudTeam::Gold).count();
        let coral = teams.len() - gold;
        teams.insert(s.id.clone(), if gold <= coral { FeudTeam::Gold } else { FeudTeam::Coral });
        moved = true;
    }
    moved
}

fn board_parts(round: &ChoiceRound) -> Option<(&[FeudBoardAnswer], Option<&str>)> {
    match &round.key {
        AnswerKey::Board { answers, author } => Some((answers, author.as_deref())),
        _ => None,
    }
}

impl Run {
    /// A Family Feud board is on screen (open or resolved).
    pub(super) fn feud_open(&self) -> bool {
        matches!(&self.stage, Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) if rs.feud.is_some())
    }

    /// The open board's stage (`None` off a board).
    fn feud_stage(&self) -> Option<FeudStage> {
        match &self.stage {
            Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) => rs.feud.as_ref().map(|p| p.stage),
            _ => None,
        }
    }

    pub(super) fn feud_view(&self, round: &ChoiceRound, p: &FeudPlay) -> FeudBoardView {
        let (answers, author) = board_parts(round).unwrap_or((&[], None));
        let mut teams = FeudTeams::default();
        for (seat, t) in &self.feud_teams {
            match t {
                FeudTeam::Gold => teams.gold.push(seat.clone()),
                FeudTeam::Coral => teams.coral.push(seat.clone()),
            }
        }
        FeudBoardView {
            stage: p.stage,
            tiles: answers
                .iter()
                .enumerate()
                .map(|(i, a)| {
                    let shown = p.flipped.contains(&i);
                    FeudTile { rank: i + 1, revealed: shown, label: shown.then(|| a.label.clone()), points: shown.then_some(a.points) }
                })
                .collect(),
            strikes: p.strikes,
            round_bank: p.bank,
            control_team: p.control,
            buzzed_seat_id: p.buzzed.clone(),
            author_seat_id: author.map(str::to_owned),
            author_name: author.and_then(|a| self.deck.members.iter().find(|(id, _)| id == a).map(|(_, n)| n.clone())),
            winner_team: p.winner,
            steal_missed: p.steal_missed,
            teams,
            team_scores: self.feud_team_scores,
        }
    }

    /// The open board's play and its answers (`WrongStep` on anything else).
    fn board_mut(&mut self) -> Result<(&mut RoundState, Vec<FeudBoardAnswer>), ShowError> {
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &mut self.stage else { return Err(ShowError::WrongStep) };
        let answers = self.deck.hot_seat.get(rs.index).and_then(board_parts).map(|(a, _)| a.to_vec()).ok_or(ShowError::WrongStep)?;
        if rs.feud.is_none() {
            return Err(ShowError::WrongStep);
        }
        Ok((rs, answers))
    }

    pub(super) fn feud_command(&mut self, cmd: &ShowGmCommand, ctx: &ShowCtx) -> Result<(), ShowError> {
        if let ShowGmCommand::ShowFeudShuffleTeams { .. } = cmd {
            if !self.feud_open() {
                return Err(ShowError::WrongStep);
            }
            // PR #156 Codex P2: once a team has control (playing, steal) or the
            // board resolved, a shuffle would move seats that earned the bank in
            // play to the other team. Teams shuffle only at the Face-off.
            // A reopened buzzer returns to the Face-off with the bank (and the
            // flipped tiles) kept, so the bank must be empty too.
            let bank_empty = matches!(&self.stage, Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) if rs.feud.as_ref().is_some_and(|p| p.bank == 0 && p.flipped.is_empty()));
            if self.feud_stage() != Some(FeudStage::Faceoff) || !bank_empty {
                return Err(ShowError::InvalidInput("Teams shuffle only during the Face-off"));
            }
            self.feud_shuffles += 1;
            let seed = mix(self.deck.coop_seed, &format!("feud-teams:{}", self.feud_shuffles));
            let order: Vec<String> = shuffled(ctx.seats.iter().map(|s| s.id.clone()).collect(), seed);
            self.feud_teams.clear();
            for (i, id) in order.into_iter().enumerate() {
                self.feud_teams.insert(id, if i % 2 == 0 { FeudTeam::Gold } else { FeudTeam::Coral });
            }
            return Ok(());
        }
        deal_new_seats(&mut self.feud_teams, ctx.seats);
        let (rs, answers) = self.board_mut()?;
        let p = rs.feud.as_mut().ok_or(ShowError::WrongStep)?;
        let mut resolve: Option<(Option<FeudTeam>, bool)> = None;
        match cmd {
            ShowGmCommand::ShowFeudReveal { tile, .. } => {
                let a = answers.get(*tile).ok_or(ShowError::InvalidInput("No such tile"))?;
                if p.flipped.contains(tile) {
                    return Ok(());
                }
                match p.stage {
                    FeudStage::Faceoff => return Err(ShowError::InvalidInput("Give a team control first (buzz or tap a team)")),
                    FeudStage::Playing => {
                        p.flipped.insert(*tile);
                        p.bank = p.bank.saturating_add(a.points);
                        if p.flipped.len() == answers.len() {
                            resolve = Some((p.control, false));
                        }
                    }
                    FeudStage::Steal => {
                        p.flipped.insert(*tile);
                        p.bank = p.bank.saturating_add(a.points);
                        resolve = Some((p.control.map(FeudTeam::other), false));
                    }
                    FeudStage::Resolved => {
                        p.flipped.insert(*tile);
                    }
                }
            }
            ShowGmCommand::ShowFeudStrike { .. } => match p.stage {
                FeudStage::Playing => {
                    p.strikes = (p.strikes + 1).min(FEUD_STRIKES);
                    if p.strikes >= FEUD_STRIKES {
                        p.stage = FeudStage::Steal;
                    }
                }
                FeudStage::Steal => resolve = Some((p.control, true)),
                FeudStage::Faceoff | FeudStage::Resolved => return Err(ShowError::WrongStep),
            },
            ShowGmCommand::ShowFeudSetControl { team, .. } => match p.stage {
                FeudStage::Faceoff | FeudStage::Playing => {
                    p.control = Some(*team);
                    p.stage = FeudStage::Playing;
                }
                FeudStage::Steal | FeudStage::Resolved => return Err(ShowError::WrongStep),
            },
            ShowGmCommand::ShowFeudReopenBuzz { .. } => match p.stage {
                FeudStage::Resolved => return Err(ShowError::WrongStep),
                _ => {
                    p.stage = FeudStage::Faceoff;
                    p.buzzed = None;
                    p.control = None;
                    p.strikes = 0;
                }
            },
            ShowGmCommand::ShowFeudRevealAll { .. } => match p.stage {
                FeudStage::Resolved => p.flipped.extend(0..answers.len()),
                _ => return Err(ShowError::WrongStep),
            },
            _ => return Err(ShowError::WrongStep),
        }
        if let Some((winner, missed)) = resolve {
            p.winner = winner;
            p.steal_missed = missed;
            self.feud_resolve_now();
        }
        Ok(())
    }

    /// Resolves the open board now and reveals it (GM `Next`/`Reveal` on an
    /// unfinished board: the control team keeps whatever it banked).
    pub(super) fn feud_resolve_now(&mut self) {
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &mut self.stage else { return };
        let Some(p) = rs.feud.as_mut() else { return };
        if !matches!(rs.step, RoundStep::Open) {
            return;
        }
        if p.stage != FeudStage::Resolved {
            if p.winner.is_none() && !p.steal_missed {
                p.winner = p.control.filter(|_| p.bank > 0);
            }
            p.stage = FeudStage::Resolved;
        }
        let winner = p.winner.filter(|_| p.bank > 0);
        let bank = p.bank;
        let index = rs.index;
        let Some(round_id) = self.deck.hot_seat.get(index).map(|r| r.id.clone()) else { return };
        let members: Vec<String> = match winner {
            Some(t) => self.feud_teams.iter().filter(|(_, x)| **x == t).map(|(s, _)| s.clone()).collect(),
            None => vec![],
        };
        let each = i64::from(bank).saturating_mul(FEUD_POINT_SCALE);
        let points: BTreeMap<String, i64> = members.iter().map(|s| (s.clone(), each)).collect();
        let note = match winner {
            Some(t) => format!("Team {} banks {bank} points!", t.name()),
            None => "Nobody banked this board".to_string(),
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
            text_answers: vec![],
            majority_choice_ids: vec![],
            winner_seat_ids: members.clone(),
            points,
            already_scored: false,
            seat_picks: BTreeMap::new(),
            survey_counts: None,
            survey_total: None,
            departed_seats: BTreeMap::new(),
            survey_split: None,
        };
        let scored = Scored { reveal: reveal.clone(), correct: BTreeSet::new(), majority: BTreeSet::new(), fastest: None, hot_seat_votes: BTreeMap::new() };
        let mut shown = reveal;
        if self.award(&round_id, &scored) {
            if let Some(t) = winner {
                self.feud_team_scores.add(t, i64::from(bank));
            }
        } else {
            shown.points.clear();
            shown.already_scored = true;
        }
        if let Stage::Quiz(_, QuizStage::Round(rs)) = &mut self.stage {
            rs.step = RoundStep::Revealed(Box::new(shown));
        }
    }
}

impl ShowEngine {
    /// `show-feud-buzz`: the first buzz in the faceoff wins control for the
    /// buzzer's team. Later buzzes change nothing; the board's author is
    /// refused (`author_locked`). Never bumps `version`.
    pub fn feud_buzz(&mut self, seat: &SeatRef, round_id: &str, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &run.stage else { return Err(ShowError::WrongStep) };
        if rs.round_id != round_id {
            return Err(ShowError::StaleRound);
        }
        let (_, author) = run.deck.hot_seat.get(rs.index).and_then(board_parts).ok_or(ShowError::WrongStep)?;
        if author == Some(seat.id.as_str()) {
            return Err(ShowError::AuthorLocked);
        }
        if !rs.is_open() {
            return Err(ShowError::AnswersClosed);
        }
        if rs.feud.as_ref().is_none_or(|p| p.stage != FeudStage::Faceoff) {
            return Ok(Outcome::Unchanged);
        }
        deal_new_seats(&mut run.feud_teams, ctx.seats);
        deal_new_seats(&mut run.feud_teams, std::slice::from_ref(seat));
        let team = run.feud_teams[&seat.id];
        run.names.insert(seat.id.clone(), seat.name.clone());
        let Stage::Quiz(_, QuizStage::Round(RoundState { feud: Some(p), .. })) = &mut run.stage else { return Err(ShowError::WrongStep) };
        p.buzzed = Some(seat.id.clone());
        p.control = Some(team);
        p.stage = FeudStage::Playing;
        Ok(Outcome::Changed)
    }
}
