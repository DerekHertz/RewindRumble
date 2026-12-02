//! Flexible, deterministic timestamp parsing for CSV/JSON exports.

use chrono::{DateTime, NaiveDate, NaiveDateTime};

const DATETIME_FORMATS: &[&str] = &[
    "%Y-%m-%d %H:%M:%S%.f",
    "%Y-%m-%dT%H:%M:%S%.f",
    "%Y-%m-%d %H:%M",
    "%Y-%m-%dT%H:%M",
    "%Y/%m/%d %H:%M:%S",
    "%Y/%m/%d %H:%M",
    "%m/%d/%Y %I:%M:%S %p",
    "%m/%d/%Y %I:%M %p",
    "%m/%d/%Y %H:%M:%S",
    "%m/%d/%Y %H:%M",
    "%m/%d/%Y, %I:%M:%S %p",
    "%m/%d/%Y, %I:%M %p",
    "%m/%d/%Y, %H:%M:%S",
    "%m/%d/%Y, %H:%M",
    "%m/%d/%y %I:%M:%S %p",
    "%m/%d/%y %I:%M %p",
    "%m/%d/%y %H:%M:%S",
    "%m/%d/%y %H:%M",
    "%m/%d/%y, %I:%M:%S %p",
    "%m/%d/%y, %I:%M %p",
    "%m/%d/%y, %H:%M:%S",
    "%m/%d/%y, %H:%M",
    "%b %d, %Y %I:%M:%S %p",
    "%b %d, %Y %I:%M %p",
    "%b %d, %Y %H:%M:%S",
    "%b %d, %Y at %I:%M:%S %p",
    "%b %d, %Y at %I:%M %p",
    "%B %d, %Y %I:%M:%S %p",
    "%B %d, %Y %I:%M %p",
    "%B %d, %Y at %I:%M:%S %p",
    "%B %d, %Y at %I:%M %p",
];

const DATE_FORMATS: &[&str] = &["%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%b %d, %Y", "%B %d, %Y"];

/// Parse a timestamp as the local wall-clock time written in the export.
/// RFC 3339 values keep their own offset's local time (no timezone conversion),
/// so "night owl" hours reflect what the sender saw on their clock.
pub fn parse_flexible(raw: &str) -> Option<NaiveDateTime> {
    let s = raw
        .trim()
        .trim_matches('"')
        .replace(['\u{202f}', '\u{a0}'], " ");
    let s = s.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Some(dt.naive_local());
    }
    if let Ok(dt) = DateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f %z") {
        return Some(dt.naive_local());
    }
    if let Some(stripped) = s.strip_suffix('Z').or_else(|| s.strip_suffix(" UTC")) {
        if let Some(dt) = parse_naive(stripped) {
            return Some(dt);
        }
    }
    if let Some(dt) = parse_naive(s) {
        return Some(dt);
    }
    // Unix epoch seconds or milliseconds.
    if s.bytes().all(|b| b.is_ascii_digit()) && (9..=13).contains(&s.len()) {
        let n: i64 = s.parse().ok()?;
        let dt = if s.len() >= 12 {
            DateTime::from_timestamp_millis(n)?
        } else {
            DateTime::from_timestamp(n, 0)?
        };
        return Some(dt.naive_utc());
    }
    None
}

fn parse_naive(s: &str) -> Option<NaiveDateTime> {
    let upper = s.to_ascii_uppercase().replace("A.M.", "AM").replace("P.M.", "PM");
    for fmt in DATETIME_FORMATS {
        if let Ok(dt) = NaiveDateTime::parse_from_str(&upper, fmt) {
            return Some(dt);
        }
        if let Ok(dt) = NaiveDateTime::parse_from_str(s, fmt) {
            return Some(dt);
        }
    }
    for fmt in DATE_FORMATS {
        if let Ok(d) = NaiveDate::parse_from_str(s, fmt) {
            return d.and_hms_opt(0, 0, 0);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;

    fn hm(s: &str) -> (u32, u32) {
        let dt = parse_flexible(s).unwrap_or_else(|| panic!("failed to parse {s}"));
        (dt.hour(), dt.minute())
    }

    #[test]
    fn parses_common_shapes() {
        assert_eq!(hm("2024-03-05 23:15:00"), (23, 15));
        assert_eq!(hm("2024-03-05T02:15:00.123+05:00"), (2, 15));
        assert_eq!(hm("2024-03-05T02:15:00Z"), (2, 15));
        assert_eq!(hm("03/05/2024 11:15:00 PM"), (23, 15));
        assert_eq!(hm("3/5/24, 1:07 am"), (1, 7));
        assert_eq!(hm("Mar 05, 2024 10:15:32 PM"), (22, 15));
        assert_eq!(hm("2024-03-05"), (0, 0));
        assert_eq!(hm("1709680500"), (23, 15));
        assert!(parse_flexible("not a date").is_none());
        assert!(parse_flexible("").is_none());
    }
}
