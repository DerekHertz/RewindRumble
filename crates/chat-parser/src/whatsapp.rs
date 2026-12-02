//! WhatsApp `.txt` export parser (iOS `[date, time] Name: msg` and
//! Android `date, time - Name: msg` styles, 12h/24h, multiline messages).

use std::sync::OnceLock;

use chrono::{NaiveDate, NaiveDateTime, NaiveTime};
use regex::Regex;

use crate::{is_media_placeholder, ChatMessage};

const TIME: &str = r"(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s?([AaPp])\.?\s?[Mm]\.?)?";
const DATE: &str = r"(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{2,4})";

fn ios_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(&format!(r"^\[{DATE},?\s+{TIME}\]\s?(.*)$")).expect("valid regex"))
}

fn android_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(&format!(r"^{DATE},?\s+{TIME}\s[-–]\s(.*)$")).expect("valid regex"))
}

/// System notices that WhatsApp attributes to the group or a member.
const SYSTEM_PHRASES: &[&str] = &[
    "messages and calls are end-to-end encrypted",
    "created group",
    "created this group",
    "changed the subject",
    "changed this group's icon",
    "changed the group description",
    "joined using this group's invite link",
    "security code changed",
    "this message was deleted",
    "you deleted this message",
    "missed voice call",
    "missed video call",
];

struct RawHeader {
    a: u32,
    b: u32,
    c: u32,
    a_len: usize,
    c_len: usize,
    hour: u32,
    minute: u32,
    second: u32,
    meridiem: Option<char>,
    rest: String,
}

enum Line {
    Header(RawHeader),
    Continuation(String),
}

fn normalize(line: &str) -> String {
    line.replace(['\u{202f}', '\u{a0}'], " ")
        .trim_start_matches(['\u{200e}', '\u{200f}', '\u{feff}'])
        .trim_end_matches('\r')
        .to_string()
}

fn capture_header(line: &str) -> Option<RawHeader> {
    let caps = ios_re()
        .captures(line)
        .or_else(|| android_re().captures(line))?;
    let num = |i: usize| caps.get(i).map(|m| m.as_str().parse::<u32>().unwrap_or(0));
    Some(RawHeader {
        a: num(1)?,
        b: num(2)?,
        c: num(3)?,
        a_len: caps.get(1)?.as_str().len(),
        c_len: caps.get(3)?.as_str().len(),
        hour: num(4)?,
        minute: num(5)?,
        second: num(6).unwrap_or(0),
        meridiem: caps
            .get(7)
            .and_then(|m| m.as_str().chars().next())
            .map(|c| c.to_ascii_lowercase()),
        rest: caps.get(8)?.as_str().to_string(),
    })
}

#[derive(Clone, Copy)]
enum DateOrder {
    Ymd,
    Mdy,
    Dmy,
}

fn build_timestamp(h: &RawHeader, order: DateOrder) -> Option<NaiveDateTime> {
    let fix_year = |y: u32, len: usize| if len <= 2 { 2000 + y } else { y };
    let (year, month, day) = match order {
        DateOrder::Ymd => (h.a, h.b, h.c),
        DateOrder::Mdy => (fix_year(h.c, h.c_len), h.a, h.b),
        DateOrder::Dmy => (fix_year(h.c, h.c_len), h.b, h.a),
    };
    let mut hour = h.hour;
    match h.meridiem {
        Some('a') if hour == 12 => hour = 0,
        Some('p') if hour < 12 => hour += 12,
        _ => {}
    }
    let date = NaiveDate::from_ymd_opt(year as i32, month, day)?;
    let time = NaiveTime::from_hms_opt(hour, h.minute, h.second)?;
    Some(NaiveDateTime::new(date, time))
}

pub fn parse(input: &str) -> Vec<ChatMessage> {
    let lines: Vec<Line> = input
        .lines()
        .map(|raw| {
            let line = normalize(raw);
            match capture_header(&line) {
                Some(h) => Line::Header(h),
                None => Line::Continuation(line),
            }
        })
        .collect();

    // Decide date order once per file: US exports are M/D, most others D/M.
    let headers = || {
        lines.iter().filter_map(|l| match l {
            Line::Header(h) => Some(h),
            Line::Continuation(_) => None,
        })
    };
    let order = if headers().any(|h| h.a_len == 4) {
        DateOrder::Ymd
    } else if headers().any(|h| h.a > 12) && !headers().any(|h| h.b > 12) {
        DateOrder::Dmy
    } else {
        DateOrder::Mdy
    };

    let mut messages: Vec<ChatMessage> = Vec::new();
    // Whether continuation lines should attach to the last message.
    let mut attach = false;
    for line in lines {
        match line {
            Line::Header(h) => {
                attach = false;
                let Some(ts) = build_timestamp(&h, order) else {
                    continue;
                };
                // System messages on Android have no "Name: " prefix.
                let Some((sender, text)) = h.rest.split_once(": ") else {
                    continue;
                };
                let sender = sender.trim().trim_start_matches('~').trim();
                let text = text.trim_start_matches(['\u{200e}', '\u{200f}']).to_string();
                let lower = text.to_lowercase();
                if sender.is_empty() || SYSTEM_PHRASES.iter().any(|p| lower.contains(p)) {
                    continue;
                }
                messages.push(ChatMessage {
                    timestamp: ts,
                    sender: sender.to_string(),
                    is_media: is_media_placeholder(&text),
                    text,
                });
                attach = true;
            }
            Line::Continuation(text) => {
                if attach {
                    if let Some(last) = messages.last_mut() {
                        last.text.push('\n');
                        last.text.push_str(&text);
                    }
                }
            }
        }
    }
    messages
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Datelike, Timelike};

    #[test]
    fn parses_ios_style_with_multiline_and_media() {
        let input = "\u{200e}[12/25/23, 10:15:32 PM] Family Chat: \u{200e}Messages and calls are end-to-end encrypted.\n\
[12/25/23, 10:15:32 PM] Mom: Merry Christmas!! 🎄\n\
Love you all\n\
see you soon\n\
[12/26/23, 1:02:03 AM] Sam: \u{200e}image omitted\n\
[12/26/23, 12:00:00 PM] Zoe: noon";
        let msgs = parse(input);
        assert_eq!(msgs.len(), 3, "{msgs:?}");
        assert_eq!(msgs[0].sender, "Mom");
        assert_eq!(msgs[0].text, "Merry Christmas!! 🎄\nLove you all\nsee you soon");
        assert_eq!(msgs[0].timestamp.hour(), 22);
        assert!(msgs[1].is_media);
        assert_eq!(msgs[1].timestamp.hour(), 1);
        assert_eq!(msgs[2].timestamp.hour(), 12);
        assert_eq!(msgs[0].timestamp.year(), 2023);
    }

    #[test]
    fn parses_android_style_24h_with_system_lines() {
        let input = "01/05/24, 21:14 - Messages and calls are end-to-end encrypted. Tap to learn more.\n\
01/05/24, 21:14 - Dad created group \"Fam\"\n\
01/05/24, 21:15 - Dad: Hello: world\n\
second line\n\
01/06/24, 03:30 - Aunt Maya: <Media omitted>\n";
        let msgs = parse(input);
        assert_eq!(msgs.len(), 2, "{msgs:?}");
        assert_eq!(msgs[0].sender, "Dad");
        assert_eq!(msgs[0].text, "Hello: world\nsecond line");
        assert_eq!(msgs[0].timestamp.month(), 1);
        assert_eq!(msgs[0].timestamp.day(), 5);
        assert!(msgs[1].is_media);
        assert_eq!(msgs[1].timestamp.hour(), 3);
    }

    #[test]
    fn detects_day_first_and_12h_narrow_nbsp() {
        let input = "25/12/2023, 11:05\u{202f}pm - Nana: late night\n13/01/2024, 9:00\u{202f}am - Pops: morning";
        let msgs = parse(input);
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].timestamp.to_string(), "2023-12-25 23:05:00");
        assert_eq!(msgs[1].timestamp.to_string(), "2024-01-13 09:00:00");
    }
}
