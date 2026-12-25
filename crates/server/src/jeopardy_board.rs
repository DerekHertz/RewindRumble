//! GM-authored Personal Jeopardy. Only the validated board enters a show.
use crate::model::{PromptSubmission, SubmissionItem, SubmissionStatus};
use serde::{Deserialize, Serialize};

pub const FILE: &str = "jeopardy.json";

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct Board {
    pub categories: Vec<Category>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Category {
    pub title: String,
    pub clues: Vec<Clue>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Clue {
    pub clue: String,
    pub answer: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subject_member_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nominator_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_id: Option<String>,
    /// Keeps an edited clue linked even when the GM paraphrases it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_id: Option<String>,
}

fn trim(text: &mut String, limit: usize) -> Result<(), &'static str> {
    *text = text.trim().to_owned();
    if text.is_empty() || text.chars().count() > limit {
        return Err("Use nonempty titles (60 characters), clues (220), answers (160) and nominators (80)");
    }
    Ok(())
}

impl Board {
    pub fn validate(mut self, members: &[(String, String)], media: &[SubmissionItem], prompts: &[PromptSubmission]) -> Result<Self, &'static str> {
        let rows = self.categories.first().map_or(0, |c| c.clues.len());
        if !(3..=5).contains(&self.categories.len()) || !(3..=4).contains(&rows)
            || self.categories.iter().any(|c| c.clues.len() != rows) {
            return Err("Choose 3–5 categories with the same 3 or 4 rows");
        }
        let mut used = std::collections::BTreeSet::new();
        for category in &mut self.categories {
            trim(&mut category.title, 60)?;
            for clue in &mut category.clues {
                trim(&mut clue.clue, 220)?;
                trim(&mut clue.answer, 160)?;
                if let Some(name) = &mut clue.nominator_name { trim(name, 80)?; }
                if clue.subject_member_id.as_ref().is_some_and(|id| !members.iter().any(|(m, _)| m == id)) {
                    return Err("Unknown subject");
                }
                if clue.media_id.as_ref().is_some_and(|id| !media.iter().any(|m| &m.id == id && m.status == SubmissionStatus::Approved)) {
                    return Err("Choose approved media");
                }
                if let Some(id) = &clue.prompt_id {
                    if !used.insert(id) || !prompts.iter().any(|p| &p.id == id && p.status == SubmissionStatus::Approved) {
                        return Err("Choose a distinct approved prompt for each linked clue");
                    }
                }
            }
        }
        Ok(self)
    }
}
