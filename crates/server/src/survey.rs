//! Unhinged Survey rules shared by the submit and GM handlers: the built-in
//! starter decks, question-list validation and answer-shape checks.

use std::collections::HashSet;
use std::sync::OnceLock;

use serde::Deserialize;

use crate::error::{ApiError, ApiResult};
use crate::model::{
    SurveyAnswer, SurveyPresetId, SurveyQuestion, SurveyQuestionInput, SurveyQuestionKind,
    UpsertSurveyAnswerRequest,
};
use crate::store::is_safe_id;

pub const MAX_SURVEY_QUESTIONS: usize = 40;
pub const MAX_SURVEY_PROMPT_CHARS: usize = 280;
pub const MAX_SURVEY_CHOICE_CHARS: usize = 140;
/// Limit for a player's custom answer and for the optional defense note.
pub const MAX_SURVEY_TEXT_CHARS: usize = 280;
pub const MIN_SCENARIO_CHOICES: usize = 2;
pub const MAX_SCENARIO_CHOICES: usize = 6;

/// The same file the web app's Demo Mode imports, so both decks have one source.
const PRESETS_JSON: &str = include_str!("../../../content/survey-presets.json");

#[derive(Deserialize)]
struct Presets {
    unhinged: Vec<SurveyQuestion>,
    clean: Vec<SurveyQuestion>,
}

fn presets() -> &'static Presets {
    static PRESETS: OnceLock<Presets> = OnceLock::new();
    PRESETS.get_or_init(|| {
        let p: Presets = serde_json::from_str(PRESETS_JSON).expect("content/survey-presets.json is valid");
        for deck in [&p.unhinged, &p.clean] {
            let inputs = deck.iter().cloned().map(SurveyQuestionInput::from).collect();
            validate_questions(inputs).expect("content/survey-presets.json passes question validation");
        }
        p
    })
}

/// The starter deck for `id`. New workspaces start with [`SurveyPresetId::Unhinged`].
pub fn preset(id: SurveyPresetId) -> Vec<SurveyQuestion> {
    match id {
        SurveyPresetId::Unhinged => presets().unhinged.clone(),
        SurveyPresetId::Clean => presets().clean.clone(),
    }
}

impl From<SurveyQuestion> for SurveyQuestionInput {
    fn from(q: SurveyQuestion) -> Self {
        Self {
            id: Some(q.id),
            kind: q.kind,
            prompt: q.prompt,
            choices: q.choices,
            allow_custom_answer: q.allow_custom_answer,
        }
    }
}

/// Collapses control characters (newlines included) to spaces and trims.
fn one_line(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .trim()
        .to_string()
}

fn bounded(s: &str, max: usize, what: &str) -> ApiResult<String> {
    let t = one_line(s);
    if t.is_empty() || t.chars().count() > max {
        return Err(ApiError::bad_request(
            "invalid_question",
            format!("{what} must be 1–{max} characters"),
        ));
    }
    Ok(t)
}

/// Validates GM input and returns the ordered deck; questions without an `id`
/// get a fresh UUID.
pub fn validate_questions(inputs: Vec<SurveyQuestionInput>) -> ApiResult<Vec<SurveyQuestion>> {
    if inputs.len() > MAX_SURVEY_QUESTIONS {
        return Err(ApiError::bad_request(
            "too_many_questions",
            format!("A survey can have at most {MAX_SURVEY_QUESTIONS} questions"),
        ));
    }
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(inputs.len());
    for (i, q) in inputs.into_iter().enumerate() {
        let n = i + 1;
        let id = match q.id.filter(|s| !s.is_empty()) {
            Some(id) if is_safe_id(&id) => id,
            Some(_) => {
                return Err(ApiError::bad_request(
                    "invalid_question",
                    format!("Question {n}: id must be [A-Za-z0-9_-]{{1,64}}"),
                ))
            }
            None => uuid::Uuid::new_v4().to_string(),
        };
        if !seen.insert(id.clone()) {
            return Err(ApiError::bad_request(
                "invalid_question",
                format!("Question {n}: duplicate id {id}"),
            ));
        }
        let prompt = bounded(&q.prompt, MAX_SURVEY_PROMPT_CHARS, &format!("Question {n} prompt"))?;
        let choices = q
            .choices
            .iter()
            .enumerate()
            .map(|(c, s)| bounded(s, MAX_SURVEY_CHOICE_CHARS, &format!("Question {n} choice {}", c + 1)))
            .collect::<ApiResult<Vec<_>>>()?;
        let (choices_ok, allow_custom, rule) = match q.kind {
            SurveyQuestionKind::Wyr => (choices.len() == 2, false, "a Would You Rather needs exactly 2 choices"),
            SurveyQuestionKind::Scenario => (
                (MIN_SCENARIO_CHOICES..=MAX_SCENARIO_CHOICES).contains(&choices.len()),
                q.allow_custom_answer,
                "a Scenario needs 2–6 choices",
            ),
            SurveyQuestionKind::MostLikely => (choices.is_empty(), false, "a Most Likely To has no choices (players pick a family member)"),
        };
        if !choices_ok {
            return Err(ApiError::bad_request("invalid_question", format!("Question {n}: {rule}")));
        }
        out.push(SurveyQuestion {
            id,
            kind: q.kind,
            prompt,
            choices,
            allow_custom_answer: allow_custom,
        });
    }
    Ok(out)
}

/// Normalizes a player's request: trims text, maps empty strings to `None`
/// and enforces the length bounds. Shape is checked by [`answer_fits`].
pub fn normalize_answer(req: UpsertSurveyAnswerRequest) -> ApiResult<UpsertSurveyAnswerRequest> {
    let text = |s: Option<String>, what: &str| -> ApiResult<Option<String>> {
        let t = s.map(|s| one_line(&s)).filter(|s| !s.is_empty());
        if t.as_deref().is_some_and(|t| t.chars().count() > MAX_SURVEY_TEXT_CHARS) {
            return Err(ApiError::bad_request(
                "field_too_long",
                format!("{what} is limited to {MAX_SURVEY_TEXT_CHARS} characters"),
            ));
        }
        Ok(t)
    };
    Ok(UpsertSurveyAnswerRequest {
        selected_choice: req.selected_choice,
        custom_answer: text(req.custom_answer, "customAnswer")?,
        target_member_id: req.target_member_id.filter(|s| !s.is_empty()),
        note: text(req.note, "note")?,
    })
}

/// Whether an answer's fields match its question: exactly one of
/// `selectedChoice` (in range), `customAnswer` (scenario + allowed) or
/// `targetMemberId` (an existing member, most-likely only).
pub fn answer_fits(
    q: &SurveyQuestion,
    selected: Option<u32>,
    custom: Option<&str>,
    target: Option<&str>,
    is_member: impl Fn(&str) -> bool,
) -> Result<(), &'static str> {
    let choice_ok = selected.is_some_and(|i| (i as usize) < q.choices.len());
    match q.kind {
        SurveyQuestionKind::Wyr => {
            if !choice_ok || custom.is_some() || target.is_some() {
                return Err("Pick one of the two choices");
            }
        }
        SurveyQuestionKind::Scenario => {
            if target.is_some() {
                return Err("This question doesn't take a family member");
            }
            match (selected, custom) {
                (Some(_), None) if choice_ok => {}
                (None, Some(_)) if q.allow_custom_answer => {}
                (None, Some(_)) => return Err("This question doesn't take a written answer"),
                (Some(_), Some(_)) => return Err("Pick a choice OR write your own, not both"),
                _ => return Err("Pick a choice or write your own answer"),
            }
        }
        SurveyQuestionKind::MostLikely => {
            if selected.is_some() || custom.is_some() {
                return Err("Pick a family member");
            }
            match target {
                Some(t) if is_member(t) => {}
                Some(_) => return Err("That family member doesn't exist"),
                None => return Err("Pick a family member"),
            }
        }
    }
    Ok(())
}

/// Keeps only answers that still fit a question in `questions` (after the GM
/// edits or replaces the deck, or a member is removed).
pub fn prune_answers(answers: &mut Vec<SurveyAnswer>, questions: &[SurveyQuestion], is_member: impl Fn(&str) -> bool) {
    answers.retain(|a| {
        questions.iter().find(|q| q.id == a.question_id).is_some_and(|q| {
            answer_fits(q, a.selected_choice, a.custom_answer.as_deref(), a.target_member_id.as_deref(), &is_member).is_ok()
        })
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_have_the_locked_shapes() {
        let u = preset(SurveyPresetId::Unhinged);
        assert_eq!(u.len(), 11);
        let kinds: Vec<_> = u.iter().map(|q| q.kind).collect();
        assert_eq!(&kinds[..2], &[SurveyQuestionKind::Wyr; 2]);
        assert_eq!(&kinds[2..6], &[SurveyQuestionKind::Scenario; 4]);
        assert_eq!(&kinds[6..], &[SurveyQuestionKind::MostLikely; 5]);
        assert!(u[2..6].iter().all(|q| q.allow_custom_answer && q.choices.len() == 4));
        assert_eq!(u[0].choices, ["Eat the mystery fridge Tupperware", "Lick the airport TSA security bin"]);
        assert_eq!(preset(SurveyPresetId::Clean).len(), 6);
    }

    fn q(kind: SurveyQuestionKind, choices: &[&str], allow: bool) -> SurveyQuestionInput {
        SurveyQuestionInput {
            id: None,
            kind,
            prompt: "Prompt?".into(),
            choices: choices.iter().map(|s| s.to_string()).collect(),
            allow_custom_answer: allow,
        }
    }

    #[test]
    fn question_validation() {
        use SurveyQuestionKind::*;
        assert!(validate_questions(vec![q(Wyr, &["a", "b"], false)]).is_ok());
        assert!(validate_questions(vec![q(Wyr, &["a"], false)]).is_err());
        assert!(validate_questions(vec![q(Scenario, &["a", "b", "c", "d", "e", "f", "g"], true)]).is_err());
        assert!(validate_questions(vec![q(MostLikely, &["a"], false)]).is_err());
        assert!(validate_questions(vec![q(Wyr, &["a", " "], false)]).is_err());
        // allowCustomAnswer is forced off outside scenarios.
        assert!(!validate_questions(vec![q(Wyr, &["a", "b"], true)]).unwrap()[0].allow_custom_answer);
        let mut dup = q(Wyr, &["a", "b"], false);
        dup.id = Some("same".into());
        assert!(validate_questions(vec![dup.clone(), dup]).is_err());
        let mut bad = q(Wyr, &["a", "b"], false);
        bad.id = Some("../x".into());
        assert!(validate_questions(vec![bad]).is_err());
        let long = "x".repeat(MAX_SURVEY_PROMPT_CHARS + 1);
        let mut l = q(Wyr, &["a", "b"], false);
        l.prompt = long;
        assert!(validate_questions(vec![l]).is_err());
    }

    #[test]
    fn answer_shapes() {
        let qs = validate_questions(vec![
            q(SurveyQuestionKind::Wyr, &["a", "b"], false),
            q(SurveyQuestionKind::Scenario, &["a", "b"], true),
            q(SurveyQuestionKind::Scenario, &["a", "b"], false),
            q(SurveyQuestionKind::MostLikely, &[], false),
        ])
        .unwrap();
        let m = |id: &str| id == "pat";
        assert!(answer_fits(&qs[0], Some(1), None, None, m).is_ok());
        assert!(answer_fits(&qs[0], Some(2), None, None, m).is_err());
        assert!(answer_fits(&qs[0], None, Some("mine"), None, m).is_err());
        assert!(answer_fits(&qs[1], None, Some("mine"), None, m).is_ok());
        assert!(answer_fits(&qs[1], Some(0), Some("mine"), None, m).is_err());
        assert!(answer_fits(&qs[2], None, Some("mine"), None, m).is_err());
        assert!(answer_fits(&qs[3], None, None, Some("pat"), m).is_ok());
        assert!(answer_fits(&qs[3], None, None, Some("ghost"), m).is_err());
        assert!(answer_fits(&qs[3], Some(0), None, Some("pat"), m).is_err());
    }

    #[test]
    fn normalize_trims_and_bounds() {
        let r = normalize_answer(UpsertSurveyAnswerRequest {
            custom_answer: Some("  line\none ".into()),
            note: Some("   ".into()),
            target_member_id: Some(String::new()),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(r.custom_answer.as_deref(), Some("line one"));
        assert_eq!(r.note, None);
        assert_eq!(r.target_member_id, None);
        let long = UpsertSurveyAnswerRequest {
            note: Some("x".repeat(MAX_SURVEY_TEXT_CHARS + 1)),
            ..Default::default()
        };
        assert!(normalize_answer(long).is_err());
    }
}
