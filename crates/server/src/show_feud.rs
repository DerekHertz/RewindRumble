//! DER-76 Family Feud boards in Act 3: Gold vs Coral teams, a faceoff
//! buzzer, host-flipped tiles, three strikes and the steal.
//!
//! faceoff --buzz / set control--> playing --3 strikes--> steal
//! playing --every tile flipped--> resolved
//! steal --tile--> resolved (the steal team takes the whole pot + tile)
//! steal --strike ("steal missed")--> resolved (the pot stays with its earners)
//!
//! A board is an open Hot Seat round (`vote`) until it resolves, then a
//! normal reveal whose `points` pay the pot's credits × `FEUD_POINT_SCALE`
//! to the players they were credited to (see [`TeamCredits`]: a flip
//! credits the players on the team naming answers at that moment). Control
//! decides who names answers next, never who owns what is already banked.
//! Boards are untimed and never auto-advance. Room input (the buzz) never
//! bumps `version`, like every answer.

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

    pub(super) fn of(self, team: FeudTeam) -> i64 {
        match team {
            FeudTeam::Gold => self.gold,
            FeudTeam::Coral => self.coral,
        }
    }
}

/// One award on a team board: the team that earned it, its points, and the
/// players on that team at that moment.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Credit {
    team: FeudTeam,
    points: i64,
    players: BTreeSet<String>,
}

/// A Feud or Jeopardy board's unpaid points, credited to players
/// the moment they are earned: the members of the earning team then, by
/// seat id (as `Run::scores` is keyed). The board pays exactly these when it
/// ends, and its team totals for the TV and phones are derived from them.
/// Nothing here reads the live roster, so a join, a departure, a released or
/// replaced seat, or a shuffle after the fact cannot change who is paid.
/// The rules, all in this one place:
/// - a player who earned points and then left keeps the credit and is paid
///   when the board ends (every round keeps a departed guest's score);
/// - a player who joins a team mid-board earns only what it banks after;
/// - a team with nobody on it when it banks still shows the points, but
///   nobody is paid for them;
/// - Feud points change owner only on a successful steal,
///   when the whole pot goes to the stealing team's members at that moment
///   ([`Self::stolen_by`]). A GM control tap, a buzz after a re-opened
///   buzzer, a re-open itself and a missed steal move nothing, and
///   settlement never reads who is in control: it pays every credit to the
///   players it names. So the pot can be split (Gold flipped some tiles,
///   then Coral had control and flipped others): each team's earners get
///   their own share, and the board's winner is [`Self::winner`];
/// - Jeopardy has no negative values (a wrong answer earns nothing), and a
///   zero award is not recorded.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct TeamCredits {
    entries: Vec<Credit>,
}

impl TeamCredits {
    /// `team` earns `points`; `players` are its members right now.
    pub(super) fn earn(&mut self, team: FeudTeam, points: i64, players: BTreeSet<String>) {
        if points != 0 {
            self.entries.push(Credit { team, points, players });
        }
    }

    /// Feud, a successful steal: `team` names a `tile` worth of answer and
    /// takes the whole pot with it (`players`: its members now). The only
    /// transfer of banked points.
    pub(super) fn stolen_by(&mut self, team: FeudTeam, tile: i64, players: BTreeSet<String>) {
        let pot = self.total().saturating_add(tile);
        self.entries.clear();
        self.earn(team, pot, players);
    }

    pub(super) fn total(&self) -> i64 {
        self.entries.iter().fold(0i64, |n, c| n.saturating_add(c.points))
    }

    pub(super) fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub(super) fn team_totals(&self) -> FeudTeamScores {
        let mut t = FeudTeamScores::default();
        for c in &self.entries {
            t.add(c.team, c.points);
        }
        t
    }

    /// Feud: the board's winner, from who owns the pot (never from control):
    /// the team owning the larger share; on an exact tie, the team that
    /// earned last; `None` for an empty pot.
    pub(super) fn winner(&self) -> Option<FeudTeam> {
        let t = self.team_totals();
        match t.gold.cmp(&t.coral) {
            std::cmp::Ordering::Greater => Some(FeudTeam::Gold),
            std::cmp::Ordering::Less => Some(FeudTeam::Coral),
            std::cmp::Ordering::Equal => self.entries.last().map(|c| c.team),
        }
    }

    /// Feud: who each team's share is credited to (departed players too).
    pub(super) fn earners(&self) -> FeudTeams {
        let mut t: [BTreeSet<String>; 2] = Default::default();
        for c in &self.entries {
            t[team_index(c.team)].extend(c.players.iter().cloned());
        }
        let [gold, coral] = t;
        FeudTeams { gold: gold.into_iter().collect(), coral: coral.into_iter().collect() }
    }

    /// What each player is owed for `team`'s credits (every team: `None`),
    /// × `scale`. Players owed nothing are left out.
    pub(super) fn owed(&self, team: Option<FeudTeam>, scale: i64) -> BTreeMap<String, i64> {
        let mut out: BTreeMap<String, i64> = BTreeMap::new();
        for c in self.entries.iter().filter(|c| team.is_none_or(|t| t == c.team)) {
            for p in &c.players {
                let n = out.entry(p.clone()).or_default();
                *n = n.saturating_add(c.points.saturating_mul(scale));
            }
        }
        out.retain(|_, n| *n != 0);
        out
    }

    /// `seat` holds a credit here.
    pub(super) fn names(&self, seat: &str) -> bool {
        self.entries.iter().any(|c| c.players.contains(seat))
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
    /// This board's pot by the team that owns it (its sum is
    /// `round_bank`; both are non-zero when each team flipped some tiles).
    #[serde(default)]
    pub pot_by_team: FeudTeamScores,
    /// Resolved boards: the players each team's share is
    /// paid to (departed earners included, see `RevealData::departed_seats`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub earners: Option<FeudTeams>,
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
    /// The bank, as credits to the players who banked it.
    pub(super) credits: TeamCredits,
    winner: Option<FeudTeam>,
    steal_missed: bool,
    pub(super) gold_rep: Option<String>,
    pub(super) coral_rep: Option<String>,
}

impl FeudPlay {
    /// The board as it waits for a revisit (a jump away, then back).
    /// The flipped tiles, bank, strikes and control stay, so nothing pays out
    /// twice; who buzzed and the Face-Off reps belong to the visit that ended.
    pub(super) fn park(&mut self) {
        self.buzzed = None;
        self.gold_rep = None;
        self.coral_rep = None;
    }

    /// Points flipped so far (the TV's bank).
    fn bank(&self) -> u32 {
        u32::try_from(self.credits.total().max(0)).unwrap_or(u32::MAX)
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

fn board_parts(round: &ChoiceRound) -> Option<(&[FeudBoardAnswer], Option<&str>)> {
    match &round.key {
        AnswerKey::Board { answers, author, .. } => Some((answers, author.as_deref())),
        _ => None,
    }
}

impl Run {
    /// Shuffle only undealt seats, then fill the smaller team (Gold on a tie).
    pub(super) fn deal_new_seats(&mut self, seats: &[SeatRef]) -> bool {
        let teams = &mut self.feud_teams;
        let undealt: Vec<_> = seats.iter().filter(|s| !teams.contains_key(&s.id)).collect();
        if undealt.is_empty() {
            return false;
        }
        let mut gold = teams.values().filter(|t| **t == FeudTeam::Gold).count();
        for seat in shuffled(undealt, mix(self.deck.coop_seed, "feud-teams:init")) {
            let team = if gold <= teams.len() - gold { FeudTeam::Gold } else { FeudTeam::Coral };
            if let std::collections::btree_map::Entry::Vacant(slot) = teams.entry(seat.id.clone()) {
                slot.insert(team);
                gold += usize::from(team == FeudTeam::Gold);
            }
        }
        true
    }

    /// `team`'s members right now (connected or not), by seat id.
    pub(super) fn team_members(&self, team: FeudTeam) -> BTreeSet<String> {
        self.feud_teams.iter().filter(|(_, t)| **t == team).map(|(s, _)| s.clone()).collect()
    }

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
            round_bank: p.bank(),
            control_team: p.control,
            buzzed_seat_id: p.buzzed.clone(),
            author_seat_id: author.map(str::to_owned),
            author_name: author.and_then(|a| self.deck.members.iter().find(|(id, _)| id == a).map(|(_, n)| n.clone())),
            winner_team: p.winner,
            steal_missed: p.steal_missed,
            teams,
            team_scores: self.feud_team_scores,
            pot_by_team: p.credits.team_totals(),
            earners: (p.stage == FeudStage::Resolved).then(|| p.credits.earners()),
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
        self.deal_new_seats(ctx.seats);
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
            // Once a team has control (playing, steal) or the
            // board resolved, a shuffle would move seats that earned the bank in
            // play to the other team. Teams shuffle only at the Face-off.
            // A reopened buzzer returns to the Face-off with the bank (and the
            // flipped tiles) kept, so the bank must be empty too. (Points already
            // earned are safe either way, see `TeamCredits`: this keeps a board's
            // teams fixed once its play has started, for the room watching it.)
            let bank_empty = matches!(&self.stage, Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) if rs.feud.as_ref().is_some_and(|p| p.credits.is_empty() && p.flipped.is_empty()));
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
            self.set_rep(FeudTeam::Gold, None);
            self.set_rep(FeudTeam::Coral, None);
            self.refresh_reps(ctx.seats);
            return Ok(());
        }
        self.deal_new_seats(ctx.seats);
        let roster = [self.team_members(FeudTeam::Gold), self.team_members(FeudTeam::Coral)];
        let members = |t: FeudTeam| roster[team_index(t)].clone();
        let (rs, answers) = self.board_mut()?;
        let p = rs.feud.as_mut().ok_or(ShowError::WrongStep)?;
        // `Some(steal_missed)`: the board ends now.
        let mut resolve: Option<bool> = None;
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
                        let team = p.control.ok_or(ShowError::WrongStep)?;
                        p.flipped.insert(*tile);
                        p.credits.earn(team, i64::from(a.points), members(team));
                        if p.flipped.len() == answers.len() {
                            resolve = Some(false);
                        }
                    }
                    FeudStage::Steal => {
                        // The steal wins the tile and the whole pot: the
                        // one rule that moves banked points.
                        let thief = p.control.ok_or(ShowError::WrongStep)?.other();
                        p.flipped.insert(*tile);
                        p.credits.stolen_by(thief, i64::from(a.points), members(thief));
                        resolve = Some(false);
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
                // A missed steal moves nothing: the pot stays with its earners.
                FeudStage::Steal => resolve = Some(true),
                FeudStage::Faceoff | FeudStage::Resolved => return Err(ShowError::WrongStep),
            },
            ShowGmCommand::ShowFeudSetControl { team, .. } => match p.stage {
                // Control picks who names answers next; banked points stay put.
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
        if let Some(missed) = resolve {
            p.steal_missed = missed;
            self.feud_resolve_now();
        }
        if reopened {
            self.refresh_reps(ctx.seats);
        }
        Ok(())
    }

    /// Resolves the open board now and reveals it (also GM `Next`/`Reveal` on
    /// an unfinished board, whatever the buzzer is doing): every credit in
    /// the pot is paid to the players it names. Who is in control plays no
    /// part, so a re-opened buzzer or a control tap cannot drop or move it.
    pub(super) fn feud_resolve_now(&mut self) {
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &mut self.stage else { return };
        let Some(p) = rs.feud.as_mut() else { return };
        if !matches!(rs.step, RoundStep::Open) {
            return;
        }
        p.stage = FeudStage::Resolved;
        p.winner = p.credits.winner();
        let winner = p.winner;
        // Every player is paid what was credited to them as it was
        // banked; neither the live roster nor `control` plays any part.
        let points: BTreeMap<String, i64> = p.credits.owed(None, FEUD_POINT_SCALE);
        let shares = p.credits.team_totals();
        let index = rs.index;
        let Some(round_id) = self.deck.hot_seat.get(index).map(|r| r.id.clone()) else { return };
        let members: Vec<String> = points.keys().cloned().collect();
        let departed_seats = self.departed_of(points.keys());
        let note = match winner {
            Some(t) if shares.of(t.other()) > 0 => {
                format!("Team {} banks {} points! Team {} banks {}.", t.name(), shares.of(t), t.other().name(), shares.of(t.other()))
            }
            Some(t) => format!("Team {} banks {} points!", t.name(), shares.of(t)),
            None => "Nobody banked this board".to_string(),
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
            winner_seat_ids: members,
            points,
            already_scored: false,
            seat_picks: BTreeMap::new(),
            survey_counts: None,
            survey_total: None,
            departed_seats,
            survey_split: None,
            opened_to_reveal: false,
        };
        let scored = Scored { reveal: reveal.clone(), correct: BTreeSet::new(), majority: BTreeSet::new(), fastest: None, hot_seat_votes: BTreeMap::new() };
        let mut shown = reveal;
        if self.award(&round_id, &scored) {
            self.feud_team_scores.add(FeudTeam::Gold, shares.gold);
            self.feud_team_scores.add(FeudTeam::Coral, shares.coral);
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
    /// the room or hold their team's rep slot (the server only hands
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
        run.deal_new_seats(ctx.seats);
        run.deal_new_seats(std::slice::from_ref(seat));
        let refreshed = run.refresh_reps(ctx.seats);
        let team = run.feud_teams[&seat.id];
        if run.reps()[team_index(team)].as_deref() != Some(seat.id.as_str()) {
            // A rep handover still has to reach the room.
            return if refreshed { Ok(Outcome::Changed) } else { Err(ShowError::NotRep) };
        }
        run.names.insert(seat.id.clone(), seat.name.clone());
        let Stage::Quiz(_, QuizStage::Round(RoundState { feud: Some(p), .. })) = &mut run.stage else { return Err(ShowError::WrongStep) };
        p.buzzed = Some(seat.id.clone());
        // The buzz wins control (who names answers next), not the pot.
        p.control = Some(team);
        p.stage = FeudStage::Playing;
        Ok(Outcome::Changed)
    }
}
