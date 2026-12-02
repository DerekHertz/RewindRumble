//! Pure aggregation of parsed messages into a [`ChatStatsSummary`].

use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{Datelike, NaiveDate, Timelike};

use crate::emoji::extract_emojis;
use crate::{
    is_media_placeholder, BusiestDay, ChatFormat, ChatMessage, ChatParticipantStat,
    ChatStatsSummary, EmojiCount, OverUnderQuestion,
};

const TOP_EMOJIS_TOTAL: usize = 10;
const TOP_EMOJIS_PARTICIPANT: usize = 5;

/// Counts words: whitespace-separated tokens containing a letter or digit.
/// Media placeholders contribute zero words.
pub(crate) fn count_words(text: &str) -> u64 {
    if is_media_placeholder(text) {
        return 0;
    }
    text.split_whitespace()
        .filter(|w| w.chars().any(char::is_alphanumeric))
        .count() as u64
}

fn is_night_owl(hour: u32) -> bool {
    hour < 5
}

fn top_emojis(counts: &HashMap<String, u64>, n: usize) -> Vec<EmojiCount> {
    let mut v: Vec<EmojiCount> = counts
        .iter()
        .map(|(emoji, count)| EmojiCount {
            emoji: emoji.clone(),
            count: *count,
        })
        .collect();
    // Deterministic: count desc, then emoji codepoints asc.
    v.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.emoji.cmp(&b.emoji)));
    v.truncate(n);
    v
}

fn longest_streak(days: &BTreeSet<NaiveDate>) -> u64 {
    let mut best = 0u64;
    let mut current = 0u64;
    let mut prev: Option<NaiveDate> = None;
    for &d in days {
        current = match prev {
            Some(p) if p.succ_opt() == Some(d) => current + 1,
            _ => 1,
        };
        best = best.max(current);
        prev = Some(d);
    }
    best
}

#[derive(Default)]
struct Acc {
    messages: u64,
    media: u64,
    words: u64,
    night: u64,
    emojis: HashMap<String, u64>,
    days: BTreeSet<NaiveDate>,
}

pub fn summarize(
    format: ChatFormat,
    messages: &[ChatMessage],
    year_filter: Option<i32>,
    parsed_at: &str,
) -> ChatStatsSummary {
    let mut per: BTreeMap<&str, Acc> = BTreeMap::new();
    let mut per_day: BTreeMap<NaiveDate, u64> = BTreeMap::new();
    let mut all_emojis: HashMap<String, u64> = HashMap::new();
    let (mut total, mut words, mut media) = (0u64, 0u64, 0u64);

    for m in messages
        .iter()
        .filter(|m| year_filter.is_none_or(|y| m.timestamp.year() == y))
    {
        let acc = per.entry(m.sender.as_str()).or_default();
        let w = count_words(&m.text);
        total += 1;
        words += w;
        acc.messages += 1;
        acc.words += w;
        if m.is_media {
            media += 1;
            acc.media += 1;
        }
        if is_night_owl(m.timestamp.hour()) {
            acc.night += 1;
        }
        let day = m.timestamp.date();
        acc.days.insert(day);
        *per_day.entry(day).or_default() += 1;
        for e in extract_emojis(&m.text) {
            *acc.emojis.entry(e.clone()).or_default() += 1;
            *all_emojis.entry(e).or_default() += 1;
        }
    }

    // Earliest date wins ties (BTreeMap iterates in date order; `>` keeps the first).
    let busiest_day = per_day
        .iter()
        .fold(None::<(NaiveDate, u64)>, |best, (&d, &c)| match best {
            Some((_, bc)) if bc >= c => best,
            _ => Some((d, c)),
        })
        .map(|(d, c)| BusiestDay {
            date: d.format("%Y-%m-%d").to_string(),
            count: c,
        });

    let mut participants: Vec<ChatParticipantStat> = per
        .iter()
        .map(|(name, a)| ChatParticipantStat {
            name: (*name).to_string(),
            message_count: a.messages,
            media_count: a.media,
            word_count: a.words,
            top_emojis: top_emojis(&a.emojis, TOP_EMOJIS_PARTICIPANT),
            night_owl_messages: a.night,
            longest_streak_days: longest_streak(&a.days),
        })
        .collect();
    participants.sort_by(|a, b| {
        b.message_count
            .cmp(&a.message_count)
            .then_with(|| a.name.cmp(&b.name))
    });

    let top = top_emojis(&all_emojis, TOP_EMOJIS_TOTAL);
    let suggested_over_under =
        over_under(year_filter, total, words, media, &busiest_day, &top, &participants);

    ChatStatsSummary {
        source_format: format,
        parsed_at: parsed_at.to_string(),
        year_filter,
        total_messages: total,
        total_words: words,
        total_media_mentions: media,
        busiest_day,
        top_emojis: top,
        participants,
        suggested_over_under,
    }
}

/// Picks the participant maximizing `key` (ties → earlier in the sorted list).
fn leader(
    participants: &[ChatParticipantStat],
    key: impl Fn(&ChatParticipantStat) -> u64,
) -> Option<&ChatParticipantStat> {
    participants
        .iter()
        .fold(None::<&ChatParticipantStat>, |best, p| match best {
            Some(b) if key(b) >= key(p) => Some(b),
            _ => Some(p),
        })
        .filter(|p| key(p) > 0)
}

fn over_under(
    year: Option<i32>,
    total: u64,
    words: u64,
    media: u64,
    busiest: &Option<BusiestDay>,
    top: &[EmojiCount],
    participants: &[ChatParticipantStat],
) -> Vec<OverUnderQuestion> {
    let span = year.map(|y| format!(" in {y}")).unwrap_or_default();
    let mut qs = Vec::new();
    let mut push = |id: &str, question: String, answer: u64, unit: &str| {
        qs.push(OverUnderQuestion {
            id: id.to_string(),
            question,
            answer,
            unit: unit.to_string(),
        });
    };

    if total > 0 {
        push(
            "total-messages",
            format!("How many messages did the group chat send{span}?"),
            total,
            "messages",
        );
    }
    if let Some(p) = leader(participants, |p| p.message_count) {
        push(
            "top-sender-messages",
            format!("How many messages did {} send{span}?", p.name),
            p.message_count,
            "messages",
        );
    }
    if let Some(b) = busiest {
        push(
            "busiest-day",
            format!("How many messages were sent on the busiest day ({})?", b.date),
            b.count,
            "messages",
        );
    }
    if let Some(e) = top.first() {
        push(
            "top-emoji",
            format!("How many times was {} sent{span}?", e.emoji),
            e.count,
            "times",
        );
    }
    if let Some(p) = leader(participants, |p| p.night_owl_messages) {
        push(
            "night-owl",
            format!(
                "How many messages did {} send between midnight and 5 AM{span}?",
                p.name
            ),
            p.night_owl_messages,
            "messages",
        );
    }
    if let Some(p) = leader(participants, |p| p.longest_streak_days) {
        push(
            "longest-streak",
            format!("How many days in a row did {} chat without missing a day?", p.name),
            p.longest_streak_days,
            "days",
        );
    }
    if media > 0 {
        push(
            "total-media",
            format!("How many photos, videos & stickers were shared{span}?"),
            media,
            "media",
        );
    }
    if let Some(p) = leader(participants, |p| p.media_count) {
        push(
            "top-media-sharer",
            format!("How many photos/videos did {} share{span}?", p.name),
            p.media_count,
            "media",
        );
    }
    if words > 0 {
        push(
            "total-words",
            format!("How many words were typed in the group chat{span}?"),
            words,
            "words",
        );
    }
    qs
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{parse_chat, parse_messages};

    const WHATSAPP: &str = "\
[12/31/23, 11:59:00 PM] Mom: last one of 2023 🎉
[01/01/24, 12:01:00 AM] Mom: Happy new year!!! 🎉🎉
[01/01/24, 12:05:00 AM] Dad: same to you 😂
[01/01/24, 3:15:00 AM] Sam: can't sleep 😂😂
lol
[01/02/24, 9:00:00 AM] Mom: \u{200e}image omitted
[01/03/24, 9:00:00 AM] Mom: morning ☀️
[01/05/24, 9:00:00 AM] Mom: back
[01/05/24, 10:00:00 AM] Dad: 👍🏽
";

    #[test]
    fn computes_full_summary_with_year_filter() {
        let s = parse_chat(ChatFormat::Whatsapp, WHATSAPP, Some(2024), "2026-12-01T00:00:00Z").unwrap();
        assert_eq!(s.source_format, ChatFormat::Whatsapp);
        assert_eq!(s.year_filter, Some(2024));
        assert_eq!(s.total_messages, 7, "2023 message excluded");
        assert_eq!(s.total_media_mentions, 1);
        // Happy new year (3) + same to you (3) + can't sleep lol (3) + morning (1) + back (1) + 👍🏽 (0)
        assert_eq!(s.total_words, 11);
        assert_eq!(
            s.busiest_day,
            Some(BusiestDay { date: "2024-01-01".into(), count: 3 })
        );
        assert_eq!(s.top_emojis[0], EmojiCount { emoji: "😂".into(), count: 3 });
        assert_eq!(s.top_emojis[1], EmojiCount { emoji: "🎉".into(), count: 2 });

        let mom = &s.participants[0];
        assert_eq!(mom.name, "Mom");
        assert_eq!(mom.message_count, 4);
        assert_eq!(mom.media_count, 1);
        assert_eq!(mom.night_owl_messages, 1);
        assert_eq!(mom.longest_streak_days, 3, "Jan 1-3");
        let sam = s.participants.iter().find(|p| p.name == "Sam").unwrap();
        assert_eq!(sam.night_owl_messages, 1);
        assert_eq!(sam.top_emojis, vec![EmojiCount { emoji: "😂".into(), count: 2 }]);
        let dad = s.participants.iter().find(|p| p.name == "Dad").unwrap();
        assert_eq!(dad.night_owl_messages, 1);
        assert_eq!(dad.longest_streak_days, 1);

        let ids: Vec<&str> = s.suggested_over_under.iter().map(|q| q.id.as_str()).collect();
        assert!(ids.contains(&"total-messages"));
        assert!(ids.contains(&"top-emoji"));
        let total_q = &s.suggested_over_under[0];
        assert_eq!(total_q.answer, 7);
        assert!(total_q.question.contains("in 2024"));
    }

    #[test]
    fn no_filter_includes_all_years_and_is_deterministic() {
        let a = parse_chat(ChatFormat::Whatsapp, WHATSAPP, None, "t").unwrap();
        let b = parse_chat(ChatFormat::Whatsapp, WHATSAPP, None, "t").unwrap();
        assert_eq!(a, b);
        assert_eq!(a.total_messages, 8);
        assert_eq!(a.year_filter, None);
        // Tie on count → ordered by codepoint (U+1F389 🎉 < U+1F602 😂).
        assert_eq!(a.top_emojis[0], EmojiCount { emoji: "🎉".into(), count: 3 });
        assert_eq!(a.top_emojis[1], EmojiCount { emoji: "😂".into(), count: 3 });
        let json = serde_json::to_value(&a).unwrap();
        for key in [
            "sourceFormat", "parsedAt", "yearFilter", "totalMessages", "totalWords",
            "totalMediaMentions", "busiestDay", "topEmojis", "participants", "suggestedOverUnder",
        ] {
            assert!(json.get(key).is_some(), "missing {key}");
        }
        let p = &json["participants"][0];
        for key in ["name", "messageCount", "mediaCount", "wordCount", "topEmojis", "nightOwlMessages", "longestStreakDays"] {
            assert!(p.get(key).is_some(), "missing participant {key}");
        }
        assert_eq!(json["sourceFormat"], "whatsapp");
    }

    #[test]
    fn year_with_no_messages_yields_empty_summary() {
        let s = parse_chat(ChatFormat::Whatsapp, WHATSAPP, Some(2019), "t").unwrap();
        assert_eq!(s.total_messages, 0);
        assert!(s.busiest_day.is_none());
        assert!(s.participants.is_empty());
        assert!(s.suggested_over_under.is_empty());
    }

    #[test]
    fn night_owl_boundaries() {
        let csv = "timestamp,sender,message\n\
2024-01-01 00:00:00,A,midnight\n\
2024-01-01 04:59:59,A,almost five\n\
2024-01-01 05:00:00,A,five\n\
2024-01-01 23:59:59,A,late\n";
        let s = parse_chat(ChatFormat::GenericCsv, csv, None, "t").unwrap();
        assert_eq!(s.participants[0].night_owl_messages, 2);
    }

    #[test]
    fn streak_spans_month_and_year_boundaries() {
        let csv = "timestamp,sender,message\n\
2023-12-30 10:00,A,x\n2023-12-31 10:00,A,x\n2024-01-01 10:00,A,x\n2024-01-01 11:00,A,x\n2024-01-03 10:00,A,x\n";
        let msgs = parse_messages(ChatFormat::GenericCsv, csv).unwrap();
        let s = summarize(ChatFormat::GenericCsv, &msgs, None, "t");
        assert_eq!(s.participants[0].longest_streak_days, 3);
    }

    #[test]
    fn all_four_formats_produce_consistent_counts() {
        let generic = "timestamp,sender,message\n2024-05-01 10:00:00,Ann,hello 😀\n2024-05-01 02:00:00,Ben,night 😀\n";
        let imessage = "Message Date,Sender Name,Text,Attachment\n2024-05-01 10:00:00,Ann,hello 😀,\n2024-05-01 02:00:00,Ben,night 😀,\n";
        let whatsapp = "05/01/24, 10:00 - Ann: hello 😀\n05/01/24, 02:00 - Ben: night 😀\n";
        let discord = r#"{"messages":[
            {"type":"Default","timestamp":"2024-05-01T10:00:00+00:00","content":"hello 😀","author":{"name":"Ann"}},
            {"type":"Default","timestamp":"2024-05-01T02:00:00+00:00","content":"night 😀","author":{"name":"Ben"}}]}"#;
        for (fmt, input) in [
            (ChatFormat::GenericCsv, generic),
            (ChatFormat::ImessageCsv, imessage),
            (ChatFormat::Whatsapp, whatsapp),
            (ChatFormat::DiscordJson, discord),
        ] {
            let s = parse_chat(fmt, input, Some(2024), "t").unwrap();
            assert_eq!(s.total_messages, 2, "{fmt:?}");
            assert_eq!(s.total_words, 2, "{fmt:?}");
            assert_eq!(s.top_emojis, vec![EmojiCount { emoji: "😀".into(), count: 2 }], "{fmt:?}");
            assert_eq!(s.participants.len(), 2, "{fmt:?}");
            let ben = s.participants.iter().find(|p| p.name == "Ben").unwrap();
            assert_eq!(ben.night_owl_messages, 1, "{fmt:?}");
            assert_eq!(s.busiest_day.as_ref().unwrap().date, "2024-05-01");
        }
    }

    #[test]
    fn word_counting_ignores_punctuation_and_placeholders() {
        assert_eq!(count_words("hi!! -- there 🎉 2day"), 3);
        assert_eq!(count_words("<Media omitted>"), 0);
        assert_eq!(count_words(""), 0);
    }
}
