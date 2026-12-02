//! iMessage CSV + generic `timestamp,sender,message` CSV parsing with flexible
//! header detection and a small RFC 4180 reader (quoted fields, embedded
//! newlines, doubled quotes).

use crate::datetime::parse_flexible;
use crate::{is_media_placeholder, ChatMessage, ParseError};

/// Splits CSV text into records. Handles `"quoted, fields"`, `""` escapes and
/// newlines inside quotes. Delimiter is auto-detected (`,`, `;` or tab).
pub(crate) fn read_records(input: &str) -> Vec<Vec<String>> {
    let first_line = input.lines().next().unwrap_or("");
    let delim = [',', ';', '\t']
        .into_iter()
        .max_by_key(|d| first_line.matches(*d).count())
        .filter(|d| first_line.contains(*d))
        .unwrap_or(',');

    let mut records = Vec::new();
    let mut record = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    field.push('"');
                    chars.next();
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(c);
            }
            continue;
        }
        match c {
            '"' if field.is_empty() => in_quotes = true,
            c if c == delim => record.push(std::mem::take(&mut field)),
            '\r' => {}
            '\n' => {
                record.push(std::mem::take(&mut field));
                if record.iter().any(|f| !f.is_empty()) {
                    records.push(std::mem::take(&mut record));
                } else {
                    record.clear();
                }
            }
            c => field.push(c),
        }
    }
    record.push(field);
    if record.iter().any(|f| !f.is_empty()) {
        records.push(record);
    }
    records
}

fn normalize_header(h: &str) -> String {
    h.trim()
        .trim_start_matches('\u{feff}')
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect()
}

fn find_column(headers: &[String], candidates: &[&str]) -> Option<usize> {
    // Candidate order expresses preference (e.g. "sender name" over "sender id").
    candidates
        .iter()
        .find_map(|cand| headers.iter().position(|h| h == cand))
}

const DATE_COLS: &[&str] = &[
    "timestamp", "date", "messagedate", "datetime", "time", "sentat", "sent", "createdat", "sentdate",
];
const SENDER_COLS: &[&str] = &[
    "sender", "sendername", "from", "author", "name", "contact", "handle", "senderid", "user",
];
const TEXT_COLS: &[&str] = &["message", "text", "body", "content", "messagetext", "msg"];
const ATTACHMENT_COLS: &[&str] = &["attachment", "attachments", "attachmenttype", "media"];
const DIRECTION_COLS: &[&str] = &["type", "direction", "isfromme"];

pub fn parse(input: &str) -> Result<Vec<ChatMessage>, ParseError> {
    let records = read_records(input);
    let Some(first) = records.first() else {
        return Ok(Vec::new());
    };
    let headers: Vec<String> = first.iter().map(|h| normalize_header(h)).collect();

    let detected = (
        find_column(&headers, DATE_COLS),
        find_column(&headers, SENDER_COLS),
        find_column(&headers, TEXT_COLS),
    );
    let (date_i, sender_i, text_i, attach_i, dir_i, body) = match detected {
        (Some(d), Some(s), Some(t)) => (
            d,
            s,
            t,
            find_column(&headers, ATTACHMENT_COLS),
            find_column(&headers, DIRECTION_COLS),
            &records[1..],
        ),
        // Headerless file whose first cell is a timestamp: assume timestamp,sender,message.
        _ if first.len() >= 3 && parse_flexible(&first[0]).is_some() => {
            (0, 1, 2, None, None, &records[..])
        }
        (None, _, _) => return Err(ParseError::MissingColumn("timestamp/date")),
        (_, None, _) => return Err(ParseError::MissingColumn("sender")),
        (_, _, None) => return Err(ParseError::MissingColumn("message/text")),
    };

    let cell = |r: &Vec<String>, i: usize| r.get(i).map(|s| s.trim().to_string()).unwrap_or_default();
    let mut messages = Vec::new();
    for r in body {
        let Some(timestamp) = parse_flexible(&cell(r, date_i)) else {
            continue;
        };
        let mut sender = cell(r, sender_i);
        if sender.is_empty() {
            // iMessage exports leave the sender blank for your own outgoing messages.
            let dir = dir_i.map(|i| cell(r, i).to_ascii_lowercase()).unwrap_or_default();
            if dir_i.is_none() || dir == "outgoing" || dir == "1" || dir == "true" || dir == "sent" {
                sender = "Me".to_string();
            } else {
                continue;
            }
        }
        let text = cell(r, text_i);
        let has_attachment = attach_i.map(|i| !cell(r, i).is_empty()).unwrap_or(false);
        let is_media = has_attachment || is_media_placeholder(&text);
        if text.is_empty() && !is_media {
            continue;
        }
        messages.push(ChatMessage {
            timestamp,
            sender,
            text,
            is_media,
        });
    }
    Ok(messages)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;

    #[test]
    fn reads_quoted_fields_with_newlines_and_escapes() {
        let recs = read_records("a,b,c\r\n1,\"hello, \"\"world\"\"\nline2\",3\n\n");
        assert_eq!(recs.len(), 2);
        assert_eq!(recs[1][1], "hello, \"world\"\nline2");
        assert_eq!(recs[1][2], "3");
    }

    #[test]
    fn parses_generic_csv() {
        let input = "timestamp,sender,message\n2024-02-01 08:00:00,Alice,hi there\n2024-02-01 02:30:00,Bob,\"multi\nline\"\n";
        let msgs = parse(input).unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[1].sender, "Bob");
        assert_eq!(msgs[1].text, "multi\nline");
        assert_eq!(msgs[1].timestamp.hour(), 2);
    }

    #[test]
    fn parses_imessage_style_headers_with_attachments_and_outgoing() {
        let input = "Chat Session,Message Date,Service,Type,Sender ID,Sender Name,Text,Attachment\n\
Fam,2024-03-01 21:00:00,iMessage,Incoming,+15550001,Grandma,Hi kids 😘,\n\
Fam,2024-03-01 21:01:00,iMessage,Outgoing,,,hey nana,\n\
Fam,2024-03-01 21:02:00,iMessage,Incoming,+15550001,Grandma,,IMG_0001.HEIC\n";
        let msgs = parse(input).unwrap();
        assert_eq!(msgs.len(), 3);
        assert_eq!(msgs[0].sender, "Grandma");
        assert_eq!(msgs[1].sender, "Me");
        assert!(msgs[2].is_media);
        assert!(!msgs[0].is_media);
    }

    #[test]
    fn parses_simple_date_sender_text_and_semicolons() {
        let input = "date;sender;text\n03/05/2024 11:15:00 PM;Zoe;yo\n";
        let msgs = parse(input).unwrap();
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].timestamp.hour(), 23);
    }

    #[test]
    fn missing_columns_error() {
        assert_eq!(
            parse("foo,bar\n1,2\n").unwrap_err(),
            ParseError::MissingColumn("timestamp/date")
        );
    }
}
