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
pub const MAX_OPEN_ANSWER_CHARS: usize = 140;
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

const LEGACY_PRESETS_JSON: &str = r#"{
"unhinged": [
{"id":"unhinged-01","kind":"wyr","prompt":"Eat a full bowl of mysterious unlabeled Tupperware from the back of the fridge OR lick the floor of an airport TSA security bin?","choices":["Eat the mystery fridge Tupperware","Lick the airport TSA security bin"],"allowCustomAnswer":false},
{"id":"unhinged-02","kind":"wyr","prompt":"Never be able to lie again (even polite white lies at family dinner) OR never be allowed to use GPS, maps, or street signs ever again?","choices":["Never lie again (brutal honesty)","No GPS, maps, or street signs ever"],"allowCustomAnswer":false},
{"id":"unhinged-03","kind":"scenario","prompt":"You get pulled over doing 98 mph on the way to holiday dinner. What's your move?","choices":["Fake sudden explosive diarrhea","Cry immediately and blame your mother","Pretend you don't speak English","Floor it — you're already committed"],"allowCustomAnswer":true},
{"id":"unhinged-04","kind":"scenario","prompt":"A billionaire hands you $100,000, but you have to spend ALL of it in 24 hours on things that cannot be resold, invested, or donated. What's the first unhinged purchase?","choices":["Rent out an entire Costco for 2 hours and race shopping carts with the family","Hire a full orchestra to follow one enemy around playing ominous villain music","Fly everyone first-class to Tokyo solely for 7-Eleven egg salad sandwiches and fly right back","Buy 10,000 rubber ducks and silently fill someone's house"],"allowCustomAnswer":true},
{"id":"unhinged-05","kind":"scenario","prompt":"You somehow become Mayor of your hometown for 24 hours with zero oversight. What's your first executive order?","choices":["Slow walkers on sidewalks get legally honked at with airhorns","Mandatory 2 PM nap time for adults with free snacks","Rename the main street after yourself and install a giant statue of the family pet","Ban leaf blowers before noon on penalty of community theater"],"allowCustomAnswer":true},
{"id":"unhinged-06","kind":"scenario","prompt":"Aliens abduct you for 10 minutes, realize they made a mistake, and ask for ONE human artifact to explain Earth before dropping you back off. What's in your pockets/car right now that you hand them?","choices":["A half-empty Costco rotisserie chicken container","An expired coupon and 47 crumpled receipts","My phone opened to the family group chat (they'll never invade us)","A mysterious single sock of unknown origin"],"allowCustomAnswer":true},
{"id":"unhinged-07","kind":"most-likely","prompt":"Who in this room is most likely to end up on the local evening news for a bizarre Florida-Man-style headline?","choices":[],"allowCustomAnswer":false},
{"id":"unhinged-08","kind":"most-likely","prompt":"Who would sell out the rest of the family in under 30 seconds during a police interrogation (even if nobody committed a crime)?","choices":[],"allowCustomAnswer":false},
{"id":"unhinged-09","kind":"most-likely","prompt":"Who is definitely harboring a secret second identity — or an underground gambling ring?","choices":[],"allowCustomAnswer":false},
{"id":"unhinged-10","kind":"most-likely","prompt":"Who would accidentally start a cult by 2028 just by being aggressively opinionated?","choices":[],"allowCustomAnswer":false},
{"id":"unhinged-11","kind":"most-likely","prompt":"If we all got trapped on a desert island, who gets eaten FIRST — and who is already building a suspiciously nice condo?","choices":[],"allowCustomAnswer":false}
],
"clean": [
{"id":"clean-01","kind":"wyr","prompt":"Have a pet dinosaur the size of a golden retriever OR a pet dragon the size of a hamster?","choices":["Golden-retriever-sized dinosaur","Hamster-sized dragon"],"allowCustomAnswer":false},
{"id":"clean-02","kind":"wyr","prompt":"Only eat breakfast foods for the rest of your life OR only eat dessert foods for the rest of your life?","choices":["Breakfast forever","Dessert forever"],"allowCustomAnswer":false},
{"id":"clean-03","kind":"scenario","prompt":"You wake up as the principal of your old school for one day. What's your first announcement over the loudspeaker?","choices":["Recess is now three hours long","Pajama day, every day","The cafeteria serves pizza at every meal","Homework is officially banned"],"allowCustomAnswer":true},
{"id":"clean-04","kind":"scenario","prompt":"The family wins a free vacation, but the youngest person in the room picks the destination. Where are we going?","choices":["The biggest theme park on Earth","A beach with a giant waterslide","Outer space (somehow)","Grandma's house, obviously"],"allowCustomAnswer":true},
{"id":"clean-05","kind":"most-likely","prompt":"Who in this family is most likely to become famous for something totally unexpected?","choices":[],"allowCustomAnswer":false},
{"id":"clean-06","kind":"most-likely","prompt":"Who is most likely to get lost inside a grocery store?","choices":[],"allowCustomAnswer":false}
]
}"#;

fn legacy_presets() -> &'static Presets {
    static LEGACY: OnceLock<Presets> = OnceLock::new();
    LEGACY.get_or_init(|| serde_json::from_str(LEGACY_PRESETS_JSON).expect("legacy starter decks are valid"))
}

/// A pre-D-27 starter deck, exactly as it was seeded.
pub fn legacy_preset(id: SurveyPresetId) -> Vec<SurveyQuestion> {
    match id {
        SurveyPresetId::Unhinged => legacy_presets().unhinged.clone(),
        SurveyPresetId::Clean => legacy_presets().clean.clone(),
    }
}

/// `questions` is a starter deck nobody edited: today's Cozy / Unhinged deck
/// or one of the pre-`feud-*` decks an older workspace was seeded with.
pub fn is_untouched_starter(questions: &[SurveyQuestion]) -> bool {
    [SurveyPresetId::Unhinged, SurveyPresetId::Clean]
        .into_iter()
        .any(|id| questions == preset(id).as_slice() || questions == legacy_preset(id).as_slice())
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
            SurveyQuestionKind::Open => (choices.is_empty(), false, "an Open Write-In has no choices (players type a short answer)"),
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
        SurveyQuestionKind::Open => {
            let len = custom.unwrap_or_default().trim().chars().count();
            if selected.is_some() || target.is_some() || len == 0 {
                return Err("Write a short answer");
            }
            if len > MAX_OPEN_ANSWER_CHARS {
                return Err("Keep your answer to 140 characters");
            }
        }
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
    fn legacy_starter_decks_are_recognised_but_an_edited_one_is_not() {
        for id in [SurveyPresetId::Unhinged, SurveyPresetId::Clean] {
            let legacy = legacy_preset(id);
            assert!(!legacy.is_empty());
            assert!(legacy.iter().all(|q| !q.id.starts_with("feud-")), "pre-rename ids");
            assert_ne!(legacy, preset(id));
            assert!(is_untouched_starter(&legacy));
            assert!(is_untouched_starter(&preset(id)));
            let inputs = legacy.iter().cloned().map(SurveyQuestionInput::from).collect();
            validate_questions(inputs).expect("legacy deck is a valid deck");
            let mut edited = legacy.clone();
            edited[0].prompt.push('!');
            assert!(!is_untouched_starter(&edited));
            assert!(!is_untouched_starter(&legacy[1..]));
        }
        assert_eq!(legacy_preset(SurveyPresetId::Unhinged)[0].id, "unhinged-01");
        assert_eq!(legacy_preset(SurveyPresetId::Clean)[0].id, "clean-01");
    }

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

    #[test]
    fn open_answers() {
        use SurveyQuestionKind::*;
        assert!(validate_questions(vec![q(Open, &["x"], true)]).is_err());
        let deck = validate_questions(vec![q(Open, &[], true), q(Scenario, &["a", "b"], true)]).unwrap();
        assert!(!deck[0].allow_custom_answer);
        let fits = |i: usize, s, c: &str, t| answer_fits(&deck[i], s, Some(c), t, |_| true).is_ok();
        assert!(fits(0, None, "a", None));
        assert!(fits(0, None, &"😀".repeat(140), None));
        assert!(!fits(0, None, " ", None));
        assert!(!fits(0, None, &"a".repeat(141), None));
        assert!(!fits(0, Some(0), "a", None));
        assert!(!fits(0, None, "a", Some("m")));
        assert!(fits(1, None, &"a".repeat(280), None));
        let mut answers = [140, 141].map(|n| SurveyAnswer {
            question_id: deck[0].id.clone(), member_id: "m".into(), member_name: "M".into(),
            selected_choice: None, target_member_id: None, note: None, updated_at: String::new(),
            custom_answer: Some("a".repeat(n)),
        }).to_vec();
        prune_answers(&mut answers, &deck, |_| true);
        assert_eq!(answers.len(), 1);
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

    /// The GM deck limits are part of the API: 40 questions, 280-character
    /// prompts, 140-character choices. Literal numbers, so raising a constant fails.
    #[test]
    fn deck_limits_are_40_questions_280_char_prompts_and_140_char_choices() {
        use SurveyQuestionKind::*;
        let deck = |n: usize| (0..n).map(|_| q(MostLikely, &[], false)).collect::<Vec<_>>();
        assert_eq!(validate_questions(deck(40)).unwrap().len(), 40);
        assert_eq!(validate_questions(deck(41)).unwrap_err().code, "too_many_questions");

        let with_prompt = |chars: usize| {
            let mut x = q(Wyr, &["a", "b"], false);
            x.prompt = "é".repeat(chars);
            validate_questions(vec![x])
        };
        assert!(with_prompt(280).is_ok());
        assert!(with_prompt(281).is_err());

        let with_choice = |chars: usize| validate_questions(vec![q(Wyr, &["é".repeat(chars).as_str(), "b"], false)]);
        assert!(with_choice(140).is_ok());
        assert!(with_choice(141).is_err());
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
