//! D-27 Act 3 Family Feud bank: the GM-approved `survey_says` and
//! `who_wrote_that` rounds, persisted in `feud-rounds.json` inside the data
//! directory (written only by `POST /api/gm/forms-csv/import`).

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::error::{ApiError, ApiResult};

pub const FEUD_FILE: &str = "feud-rounds.json";
pub const MAX_FEUD_ROUNDS_PER_KIND: usize = 30;
pub const MAX_FEUD_PROMPT_CHARS: usize = 280;
pub const MAX_FEUD_QUOTE_CHARS: usize = 280;
pub const MAX_FEUD_ANSWER_CHARS: usize = 140;
pub const MIN_SURVEY_SAYS_ANSWERS: usize = 2;
pub const MAX_SURVEY_SAYS_ANSWERS: usize = 8;
pub const MAX_DECOYS: usize = 3;
/// Generous ceiling on respondents per prompt (a family, not a stadium).
pub const MAX_RESPONDENTS: u32 = 10_000;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeudBank {
    #[serde(default)]
    pub survey_says: Vec<SurveySaysRound>,
    #[serde(default)]
    pub who_wrote_that: Vec<WhoWroteThatRound>,
}

/// One clustered pre-show answer and how many respondents gave it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurveySaysAnswer {
    pub label: String,
    pub count: u32,
}

/// "Survey Says!": guess the family's #1 answer. The engine shows the top 4
/// answers (counts hidden until the reveal).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurveySaysRound {
    pub id: String,
    pub prompt: String,
    /// People who answered the prompt (the "of 9" in "7 OF 9 SAID").
    pub respondents: u32,
    /// Sorted by `count`, highest first.
    pub answers: Vec<SurveySaysAnswer>,
}

/// "Who Wrote That?!": guess which family member wrote an anonymous quote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhoWroteThatRound {
    pub id: String,
    pub prompt: String,
    pub quote: String,
    pub author_member_id: String,
    /// GM-picked decoys; the engine tops up with random roster members.
    #[serde(default)]
    pub decoy_member_ids: Vec<String>,
}

/// GM-approved `survey_says` item in `POST /api/gm/forms-csv/import`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurveySaysInput {
    pub prompt: String,
    pub respondents: u32,
    pub answers: Vec<SurveySaysAnswer>,
}

/// GM-approved `who_wrote_that` item in `POST /api/gm/forms-csv/import`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhoWroteThatInput {
    pub prompt: String,
    pub quote: String,
    pub author_member_id: String,
    #[serde(default)]
    pub decoy_member_ids: Vec<String>,
}

/// Collapses control characters (newlines included) to spaces and trims.
pub(crate) fn one_line(s: &str) -> String {
    let s: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn bounded(s: &str, max: usize, what: &str) -> ApiResult<String> {
    let t = one_line(s);
    if t.is_empty() || t.chars().count() > max {
        return Err(ApiError::bad_request("invalid_import", format!("{what} must be 1–{max} characters")));
    }
    Ok(t)
}

pub fn validate_survey_says(inputs: Vec<SurveySaysInput>) -> ApiResult<Vec<SurveySaysRound>> {
    if inputs.len() > MAX_FEUD_ROUNDS_PER_KIND {
        return Err(ApiError::bad_request(
            "invalid_import",
            format!("At most {MAX_FEUD_ROUNDS_PER_KIND} Survey Says rounds"),
        ));
    }
    inputs
        .into_iter()
        .enumerate()
        .map(|(i, q)| {
            let n = i + 1;
            let prompt = bounded(&q.prompt, MAX_FEUD_PROMPT_CHARS, &format!("Survey Says {n} prompt"))?;
            if !(MIN_SURVEY_SAYS_ANSWERS..=MAX_SURVEY_SAYS_ANSWERS).contains(&q.answers.len()) {
                return Err(ApiError::bad_request(
                    "invalid_import",
                    format!("Survey Says {n} needs {MIN_SURVEY_SAYS_ANSWERS}–{MAX_SURVEY_SAYS_ANSWERS} answers"),
                ));
            }
            let mut seen = HashSet::new();
            let mut answers = Vec::with_capacity(q.answers.len());
            for (a, ans) in q.answers.iter().enumerate() {
                let label = bounded(&ans.label, MAX_FEUD_ANSWER_CHARS, &format!("Survey Says {n} answer {}", a + 1))?;
                if !seen.insert(label.to_lowercase()) {
                    return Err(ApiError::bad_request("invalid_import", format!("Survey Says {n}: duplicate answer {label:?}")));
                }
                answers.push(SurveySaysAnswer { label, count: ans.count });
            }
            answers.sort_by(|a, b| b.count.cmp(&a.count));
            let top = answers[0].count;
            if top == 0 || q.respondents < top || q.respondents > MAX_RESPONDENTS {
                return Err(ApiError::bad_request(
                    "invalid_import",
                    format!("Survey Says {n}: the #1 answer needs a vote, and respondents must be ≥ its count (≤ {MAX_RESPONDENTS})"),
                ));
            }
            Ok(SurveySaysRound { id: format!("ss-{n}"), prompt, respondents: q.respondents, answers })
        })
        .collect()
}

pub fn validate_who_wrote_that(inputs: Vec<WhoWroteThatInput>, roster: &HashSet<&str>) -> ApiResult<Vec<WhoWroteThatRound>> {
    if inputs.len() > MAX_FEUD_ROUNDS_PER_KIND {
        return Err(ApiError::bad_request(
            "invalid_import",
            format!("At most {MAX_FEUD_ROUNDS_PER_KIND} Who Wrote That rounds"),
        ));
    }
    inputs
        .into_iter()
        .enumerate()
        .map(|(i, q)| {
            let n = i + 1;
            let prompt = bounded(&q.prompt, MAX_FEUD_PROMPT_CHARS, &format!("Who Wrote That {n} prompt"))?;
            let quote = bounded(&q.quote, MAX_FEUD_QUOTE_CHARS, &format!("Who Wrote That {n} quote"))?;
            if !roster.contains(q.author_member_id.as_str()) {
                return Err(ApiError::bad_request("unknown_member", format!("Who Wrote That {n}: the author is not on the roster")));
            }
            let mut decoys: Vec<String> = Vec::new();
            for d in q.decoy_member_ids {
                if !roster.contains(d.as_str()) || d == q.author_member_id || decoys.contains(&d) {
                    return Err(ApiError::bad_request(
                        "invalid_import",
                        format!("Who Wrote That {n}: decoys must be distinct roster members other than the author"),
                    ));
                }
                decoys.push(d);
            }
            if decoys.len() > MAX_DECOYS {
                return Err(ApiError::bad_request("invalid_import", format!("Who Wrote That {n}: at most {MAX_DECOYS} decoys")));
            }
            Ok(WhoWroteThatRound { id: format!("wwt-{n}"), prompt, quote, author_member_id: q.author_member_id, decoy_member_ids: decoys })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ans(label: &str, count: u32) -> SurveySaysAnswer {
        SurveySaysAnswer { label: label.into(), count }
    }

    #[test]
    fn survey_says_validation_sorts_and_rejects_bad_counts() {
        let ok = validate_survey_says(vec![SurveySaysInput {
            prompt: "Name something you pack\nfor a trip".into(),
            respondents: 9,
            answers: vec![ans("Socks", 2), ans("Passport", 7)],
        }])
        .unwrap();
        assert_eq!(ok[0].prompt, "Name something you pack for a trip");
        assert_eq!(ok[0].answers[0], ans("Passport", 7));
        assert_eq!(ok[0].id, "ss-1");

        for bad in [
            SurveySaysInput { prompt: "P".into(), respondents: 3, answers: vec![ans("A", 4), ans("B", 1)] },
            SurveySaysInput { prompt: "P".into(), respondents: 3, answers: vec![ans("A", 1)] },
            SurveySaysInput { prompt: "P".into(), respondents: 3, answers: vec![ans("A", 0), ans("B", 0)] },
            SurveySaysInput { prompt: "P".into(), respondents: 3, answers: vec![ans("A", 1), ans("a", 1)] },
            SurveySaysInput { prompt: " ".into(), respondents: 3, answers: vec![ans("A", 1), ans("B", 1)] },
        ] {
            assert!(validate_survey_says(vec![bad]).is_err());
        }
    }

    #[test]
    fn who_wrote_that_requires_roster_author_and_distinct_decoys() {
        let roster: HashSet<&str> = ["grandma-rose", "uncle-leo", "cousin-zoe"].into_iter().collect();
        let mk = |author: &str, decoys: &[&str]| WhoWroteThatInput {
            prompt: "If your refrigerator could talk…".into(),
            quote: "Close me, Leo.".into(),
            author_member_id: author.into(),
            decoy_member_ids: decoys.iter().map(|s| s.to_string()).collect(),
        };
        assert!(validate_who_wrote_that(vec![mk("grandma-rose", &["uncle-leo"])], &roster).is_ok());
        assert!(validate_who_wrote_that(vec![mk("nobody", &[])], &roster).is_err());
        assert!(validate_who_wrote_that(vec![mk("grandma-rose", &["grandma-rose"])], &roster).is_err());
        assert!(validate_who_wrote_that(vec![mk("grandma-rose", &["uncle-leo", "uncle-leo"])], &roster).is_err());
        assert!(validate_who_wrote_that(vec![mk("grandma-rose", &["stranger"])], &roster).is_err());
    }
}
