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
    pub(super) fn name(self) -> &'static str {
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
    pub(super) fn add(&mut self, team: FeudTeam, n: i64) {
        match team {
            FeudTeam::Gold => self.gold = self.gold.saturating_add(n),
            FeudTeam::Coral => self.coral = self.coral.saturating_add(n),
        }
    }
}

/// Where a board came from (absent: a GM-pitched board).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeudBoardOrigin {
    /// DER-77: a pregame Most Likely To question: the family's top picks.
    MostLikely,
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
    /// DER-77: the Face-Off reps (only they can buzz; they rotate every board).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faceoff_gold_seat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faceoff_coral_seat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<FeudBoardOrigin>,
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
    pub(super) gold_rep: Option<String>,
    pub(super) coral_rep: Option<String>,
}

impl FeudPlay {
    /// PR #164: the board as it waits for a revisit (a jump away, then back).
    /// The flipped tiles, bank, strikes and control stay, so nothing pays out
    /// twice; who buzzed and the Face-Off reps belong to the visit that ended.
    pub(super) fn park(&mut self) {
        self.buzzed = None;
        self.gold_rep = None;
        self.coral_rep = None;
    }

    /// Points flipped on this board that its winner has not been paid yet.
    pub(super) fn has_points(&self) -> bool {
        self.bank > 0 || !self.flipped.is_empty()
    }

    pub(super) fn hint(&self) -> &'static str {
        match self.stage {
            FeudStage::Faceoff => "Faceoff! First buzz wins control (or tap a team to hand it over)",
            FeudStage::Playing => "Tap a tile when they name it; STRIKE for a miss (3 strikes = steal)",
            FeudStage::Steal => "Steal! Tap their answer, or STEAL MISSED",
            FeudStage::Resolved => "Reveal Remaining, then Next round",
        }
    }
}

/// Who may buzz right now: `Some(locked)` while a Feud Face-Off or a Jeopardy
/// clue waits for its first buzz (`locked`: the board's author / the clue's
/// subject, who never reps unless they are the only phone in the room).
pub(super) type RepRace = Option<Option<String>>;

fn team_index(team: FeudTeam) -> usize {
    match team {
        FeudTeam::Gold => 0,
        FeudTeam::Coral => 1,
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
        AnswerKey::Board { answers, author, .. } => Some((answers, author.as_deref())),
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
        let teams = self.teams_view();
        let most_likely = matches!(round.key, AnswerKey::Board { most_likely: true, .. });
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
            faceoff_gold_seat_id: p.gold_rep.clone(),
            faceoff_coral_seat_id: p.coral_rep.clone(),
            source: most_likely.then_some(FeudBoardOrigin::MostLikely),
        }
    }

    /// See [`RepRace`].
    pub(super) fn rep_race(&self, seats: &[SeatRef]) -> RepRace {
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &self.stage else { return None };
        if !rs.is_open() {
            return None;
        }
        if let Some(p) = &rs.feud {
            let author = self.deck.hot_seat.get(rs.index).and_then(board_parts).and_then(|(_, a)| a.map(str::to_owned));
            return (p.stage == FeudStage::Faceoff).then_some(author);
        }
        if let Some(p) = &rs.jeopardy {
            return p.reps_live().then(|| self.jeopardy_locked(seats));
        }
        None
    }

    /// The two reps of the board or clue on screen (Gold, Coral).
    fn reps(&self) -> [Option<String>; 2] {
        match &self.stage {
            Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) => match (&rs.feud, &rs.jeopardy) {
                (Some(p), _) => [p.gold_rep.clone(), p.coral_rep.clone()],
                (_, Some(p)) => [p.gold_rep.clone(), p.coral_rep.clone()],
                _ => [None, None],
            },
            _ => [None, None],
        }
    }

    fn set_rep(&mut self, team: FeudTeam, rep: Option<String>) {
        if let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &mut self.stage {
            let slot = match (&mut rs.feud, &mut rs.jeopardy) {
                (Some(p), _) => [&mut p.gold_rep, &mut p.coral_rep],
                (_, Some(p)) => [&mut p.gold_rep, &mut p.coral_rep],
                _ => return,
            };
            let [gold, coral] = slot;
            *(if team == FeudTeam::Gold { gold } else { coral }) = rep;
        }
    }

    /// DER-77: `team`'s next buzzer rep from the connected seats (join order),
    /// rotating with the team's cursor so everyone gets a turn across Act 3.
    /// Skips `locked` (unless it is the only phone in the room) and `after`
    /// (the rep being swapped out, whose turn the scan starts after).
    pub(super) fn next_rep(&mut self, team: FeudTeam, seats: &[SeatRef], locked: Option<&str>, after: Option<&str>) -> Option<String> {
        let solo = seats.len() == 1;
        let roster: Vec<&str> = seats.iter().filter(|s| self.feud_teams.get(&s.id) == Some(&team)).map(|s| s.id.as_str()).collect();
        let n = roster.len();
        if n == 0 {
            return None;
        }
        let cursor = &mut self.rep_cursors[team_index(team)];
        let start = after.and_then(|a| roster.iter().position(|r| *r == a)).map_or(*cursor, |i| i + 1);
        for k in 0..n {
            let i = (start + k) % n;
            let id = roster[i];
            if Some(id) == after || (!solo && Some(id) == locked) {
                continue;
            }
            *cursor = i + 1;
            return Some(id.to_owned());
        }
        None
    }

    /// Keeps both reps valid while the buzzer is live: a rep who left (or
    /// changed team) hands over to the next teammate; an empty slot is
    /// filled as soon as the team has someone. After a Jeopardy buzz, the
    /// rebound's rep stays valid the same way. `true` if a rep changed.
    pub(super) fn refresh_reps(&mut self, seats: &[SeatRef]) -> bool {
        let Some(locked) = self.rep_race(seats) else { return self.refresh_rebound_rep(seats) };
        let solo = seats.len() == 1;
        let mut changed = false;
        for team in [FeudTeam::Gold, FeudTeam::Coral] {
            let cur = self.reps()[team_index(team)].clone();
            let valid = cur.as_deref().is_some_and(|id| {
                seats.iter().any(|s| s.id == id) && self.feud_teams.get(id) == Some(&team) && (solo || locked.as_deref() != Some(id))
            });
            if valid {
                continue;
            }
            let next = self.next_rep(team, seats, locked.as_deref(), None);
            if next != cur {
                self.set_rep(team, next);
                changed = true;
            }
        }
        changed
    }

    /// GM "🔄 Swap Rep": `team`'s buzzer goes to the next eligible teammate.
    pub(super) fn swap_rep(&mut self, team: FeudTeam, ctx: &ShowCtx) -> Result<(), ShowError> {
        deal_new_seats(&mut self.feud_teams, ctx.seats);
        let Some(locked) = self.rep_race(ctx.seats) else { return Err(ShowError::InvalidInput("Swap the rep before anyone buzzes")) };
        self.refresh_reps(ctx.seats);
        let cur = self.reps()[team_index(team)].clone();
        match self.next_rep(team, ctx.seats, locked.as_deref(), cur.as_deref()) {
            Some(next) => {
                self.set_rep(team, Some(next));
                Ok(())
            }
            None => Err(ShowError::InvalidInput("Nobody else on that team can take the buzzer")),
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
            // PR #164: a board left unfinished (parked) pays its team's current
            // roster when it ends, so a shuffle would hand its points to others.
            if self.parked_boards.values().any(|(f, j)| f.as_ref().is_some_and(FeudPlay::has_points) || j.as_ref().is_some_and(|j| j.has_points())) {
                return Err(ShowError::InvalidInput("Finish the Feud or Jeopardy board that holds points before shuffling teams"));
            }
            self.feud_shuffles += 1;
            let seed = mix(self.deck.coop_seed, &format!("feud-teams:{}", self.feud_shuffles));
            let order: Vec<String> = shuffled(ctx.seats.iter().map(|s| s.id.clone()).collect(), seed);
            self.feud_teams.clear();
            for (i, id) in order.into_iter().enumerate() {
                self.feud_teams.insert(id, if i % 2 == 0 { FeudTeam::Gold } else { FeudTeam::Coral });
            }
            self.set_rep(FeudTeam::Gold, None);
            self.set_rep(FeudTeam::Coral, None);
            self.refresh_reps(ctx.seats);
            return Ok(());
        }
        deal_new_seats(&mut self.feud_teams, ctx.seats);
        let (rs, answers) = self.board_mut()?;
        let p = rs.feud.as_mut().ok_or(ShowError::WrongStep)?;
        let mut resolve: Option<(Option<FeudTeam>, bool)> = None;
        let mut reopened = false;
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
                    reopened = true;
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
        if reopened {
            self.refresh_reps(ctx.seats);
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
    /// buzzer's team. Only the two Face-Off reps can buzz (`not_rep`); the
    /// board's author is refused (`author_locked`) unless they are alone in
    /// the room or hold their team's rep slot (PR #158: the server only hands
    /// it to them when alone). Later buzzes change nothing. Never bumps `version`.
    pub fn feud_buzz(&mut self, seat: &SeatRef, round_id: &str, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &run.stage else { return Err(ShowError::WrongStep) };
        if rs.round_id != round_id {
            return Err(ShowError::StaleRound);
        }
        let (_, author) = run.deck.hot_seat.get(rs.index).and_then(board_parts).ok_or(ShowError::WrongStep)?;
        let solo = ctx.seats.len() <= 1;
        let is_rep = rs.feud.as_ref().is_some_and(|p| [&p.gold_rep, &p.coral_rep].into_iter().any(|r| r.as_deref() == Some(seat.id.as_str())));
        if author == Some(seat.id.as_str()) && !solo && !is_rep {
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
        let refreshed = run.refresh_reps(ctx.seats);
        let team = run.feud_teams[&seat.id];
        if run.reps()[team_index(team)].as_deref() != Some(seat.id.as_str()) {
            // A rep handover still has to reach the room.
            return if refreshed { Ok(Outcome::Changed) } else { Err(ShowError::NotRep) };
        }
        run.names.insert(seat.id.clone(), seat.name.clone());
        let Stage::Quiz(_, QuizStage::Round(RoundState { feud: Some(p), .. })) = &mut run.stage else { return Err(ShowError::WrongStep) };
        p.buzzed = Some(seat.id.clone());
        p.control = Some(team);
        p.stage = FeudStage::Playing;
        Ok(Outcome::Changed)
    }
}
