//! DiscordChatExporter JSON (`{ "messages": [...] }`) parser.

use serde::Deserialize;

use crate::datetime::parse_flexible;
use crate::{is_media_placeholder, ChatMessage, ParseError};

#[derive(Deserialize)]
struct Export {
    messages: Vec<Message>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    #[serde(rename = "type", default)]
    kind: Option<String>,
    timestamp: String,
    #[serde(default)]
    content: String,
    author: Author,
    #[serde(default)]
    attachments: Vec<serde_json::Value>,
    #[serde(default)]
    stickers: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
struct Author {
    #[serde(default)]
    name: String,
    #[serde(default)]
    nickname: Option<String>,
    #[serde(default, rename = "isBot")]
    is_bot: bool,
}

pub fn parse(input: &str) -> Result<Vec<ChatMessage>, ParseError> {
    let export: Export =
        serde_json::from_str(input).map_err(|e| ParseError::InvalidJson(e.to_string()))?;
    let mut out = Vec::new();
    for m in export.messages {
        // Skip joins, pins, calls, thread notices, etc.
        if let Some(kind) = m.kind.as_deref() {
            if kind != "Default" && kind != "Reply" {
                continue;
            }
        }
        if m.author.is_bot {
            continue;
        }
        let Some(timestamp) = parse_flexible(&m.timestamp) else {
            continue;
        };
        let sender = m
            .author
            .nickname
            .filter(|n| !n.trim().is_empty())
            .unwrap_or(m.author.name)
            .trim()
            .to_string();
        if sender.is_empty() {
            continue;
        }
        let is_media =
            !m.attachments.is_empty() || !m.stickers.is_empty() || is_media_placeholder(&m.content);
        if m.content.trim().is_empty() && !is_media {
            continue;
        }
        out.push(ChatMessage {
            timestamp,
            sender,
            text: m.content,
            is_media,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;

    #[test]
    fn parses_discord_chat_exporter_json() {
        let input = r#"{
          "guild": {"id": "1", "name": "Fam"},
          "channel": {"id": "2", "name": "general"},
          "messages": [
            {"id": "10", "type": "Default", "timestamp": "2024-06-01T01:30:00.000-04:00",
             "content": "who's up 🦉", "author": {"id": "a", "name": "zoe_g", "nickname": "Zoe"},
             "attachments": [], "embeds": [], "stickers": []},
            {"id": "11", "type": "GuildMemberJoin", "timestamp": "2024-06-01T02:00:00+00:00",
             "content": "", "author": {"id": "b", "name": "sam"}},
            {"id": "12", "type": "Reply", "timestamp": "2024-06-01T09:00:00+00:00",
             "content": "", "author": {"id": "b", "name": "sam", "nickname": null},
             "attachments": [{"id": "x", "url": "https://cdn/x.png", "fileName": "x.png"}]},
            {"id": "13", "type": "Default", "timestamp": "2024-06-01T09:05:00+00:00",
             "content": "beep", "author": {"id": "c", "name": "bot", "isBot": true}}
          ]
        }"#;
        let msgs = parse(input).unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].sender, "Zoe");
        assert_eq!(msgs[0].timestamp.hour(), 1, "keeps exporter's local time");
        assert_eq!(msgs[1].sender, "sam");
        assert!(msgs[1].is_media);
    }

    #[test]
    fn rejects_invalid_json() {
        assert!(matches!(parse("{not json"), Err(ParseError::InvalidJson(_))));
    }
}
