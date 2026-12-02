//! Deterministic, offline-only group chat stats parser for Rewind Rumble.
//!
//! No network, no LLMs: every number in a [`ChatStatsSummary`] is a pure count
//! derived from the parsed messages, so the same input always yields the same
//! output (apart from the caller-supplied `parsedAt` timestamp).

mod csv;
mod datetime;
mod discord;
mod emoji;
mod stats;
mod whatsapp;

use chrono::NaiveDateTime;
use serde::{Deserialize, Serialize};

pub use emoji::extract_emojis;
pub use stats::summarize;

/// Supported chat export formats (`camelCase`/kebab strings match the TS protocol).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ChatFormat {
    Whatsapp,
    ImessageCsv,
    DiscordJson,
    GenericCsv,
}

impl ChatFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            ChatFormat::Whatsapp => "whatsapp",
            ChatFormat::ImessageCsv => "imessage-csv",
            ChatFormat::DiscordJson => "discord-json",
            ChatFormat::GenericCsv => "generic-csv",
        }
    }
}

impl std::str::FromStr for ChatFormat {
    type Err = ParseError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim() {
            "whatsapp" => Ok(ChatFormat::Whatsapp),
            "imessage-csv" => Ok(ChatFormat::ImessageCsv),
            "discord-json" => Ok(ChatFormat::DiscordJson),
            "generic-csv" => Ok(ChatFormat::GenericCsv),
            other => Err(ParseError::UnknownFormat(other.to_string())),
        }
    }
}

/// One normalized chat message. Timestamps are the sender's local wall-clock time
/// as written in the export (night-owl hours are computed from it).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatMessage {
    pub timestamp: NaiveDateTime,
    pub sender: String,
    pub text: String,
    /// The message is (or carries) a photo/video/sticker/attachment.
    pub is_media: bool,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ParseError {
    #[error("unknown chat format: {0}")]
    UnknownFormat(String),
    #[error("invalid JSON: {0}")]
    InvalidJson(String),
    #[error("CSV is missing a required column: {0}")]
    MissingColumn(&'static str),
    #[error("no messages could be parsed from the export")]
    NoMessages,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmojiCount {
    pub emoji: String,
    pub count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatParticipantStat {
    pub name: String,
    pub message_count: u64,
    pub media_count: u64,
    pub word_count: u64,
    pub top_emojis: Vec<EmojiCount>,
    /// Messages sent 00:00–04:59 local time.
    pub night_owl_messages: u64,
    pub longest_streak_days: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusiestDay {
    /// `YYYY-MM-DD`
    pub date: String,
    pub count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverUnderQuestion {
    pub id: String,
    pub question: String,
    pub answer: u64,
    pub unit: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatStatsSummary {
    pub source_format: ChatFormat,
    pub parsed_at: String,
    pub year_filter: Option<i32>,
    pub total_messages: u64,
    pub total_words: u64,
    pub total_media_mentions: u64,
    pub busiest_day: Option<BusiestDay>,
    pub top_emojis: Vec<EmojiCount>,
    pub participants: Vec<ChatParticipantStat>,
    pub suggested_over_under: Vec<OverUnderQuestion>,
}

/// Parse a raw export into normalized messages (in file order).
pub fn parse_messages(format: ChatFormat, input: &str) -> Result<Vec<ChatMessage>, ParseError> {
    let input = input.strip_prefix('\u{feff}').unwrap_or(input);
    let messages = match format {
        ChatFormat::Whatsapp => whatsapp::parse(input),
        ChatFormat::ImessageCsv | ChatFormat::GenericCsv => csv::parse(input)?,
        ChatFormat::DiscordJson => discord::parse(input)?,
    };
    if messages.is_empty() {
        return Err(ParseError::NoMessages);
    }
    Ok(messages)
}

/// Parse + aggregate in one step. `parsed_at` is supplied by the caller so the
/// function stays pure and deterministic.
pub fn parse_chat(
    format: ChatFormat,
    input: &str,
    year_filter: Option<i32>,
    parsed_at: &str,
) -> Result<ChatStatsSummary, ParseError> {
    let messages = parse_messages(format, input)?;
    Ok(summarize(format, &messages, year_filter, parsed_at))
}

/// Shared heuristic for media placeholders across formats.
pub(crate) fn is_media_placeholder(text: &str) -> bool {
    let t = text
        .trim()
        .trim_matches(|c| c == '\u{200e}' || c == '\u{200f}')
        .trim()
        .to_ascii_lowercase();
    if t.is_empty() {
        return false;
    }
    if t.starts_with("<attached:") {
        return true;
    }
    const PLACEHOLDERS: &[&str] = &[
        "<media omitted>",
        "image omitted",
        "video omitted",
        "gif omitted",
        "sticker omitted",
        "audio omitted",
        "document omitted",
        "photo omitted",
        "contact card omitted",
        "<attachment>",
        "/attachment",
    ];
    // Android "attach media" exports: `IMG-20240101-WA0001.jpg (file attached)`.
    t.ends_with("(file attached)") || PLACEHOLDERS.contains(&t.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_round_trips_through_serde() {
        for f in [
            ChatFormat::Whatsapp,
            ChatFormat::ImessageCsv,
            ChatFormat::DiscordJson,
            ChatFormat::GenericCsv,
        ] {
            let json = serde_json::to_string(&f).unwrap();
            assert_eq!(json, format!("\"{}\"", f.as_str()));
            assert_eq!(f.as_str().parse::<ChatFormat>().unwrap(), f);
        }
        assert!("telegram".parse::<ChatFormat>().is_err());
    }

    #[test]
    fn media_placeholders_are_detected() {
        assert!(is_media_placeholder("<Media omitted>"));
        assert!(is_media_placeholder("\u{200e}image omitted"));
        assert!(is_media_placeholder("video omitted"));
        assert!(is_media_placeholder("<attached: 00000012-PHOTO-2024-01-01.jpg>"));
        assert!(!is_media_placeholder("I omitted the image from my essay lol"));
        assert!(!is_media_placeholder(""));
    }

    #[test]
    fn empty_input_is_an_error() {
        assert_eq!(
            parse_messages(ChatFormat::Whatsapp, "").unwrap_err(),
            ParseError::NoMessages
        );
    }
}
