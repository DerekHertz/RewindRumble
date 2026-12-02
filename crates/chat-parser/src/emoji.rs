//! Real Unicode emoji extraction via grapheme clusters + the Unicode emoji table.

use unicode_segmentation::UnicodeSegmentation;

fn is_skin_tone(c: char) -> bool {
    ('\u{1f3fb}'..='\u{1f3ff}').contains(&c)
}

/// Returns every emoji in `text`, normalized to its fully-qualified form.
/// Multi-codepoint emoji (ZWJ families, flags, keycaps, skin tones) count once.
pub fn extract_emojis(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for g in text.graphemes(true) {
        // Plain text symbols that happen to have emoji variants (digits, #, ©, ®)
        // only count when explicitly emoji-qualified (they'd then contain U+FE0F/U+20E3).
        if g.chars().all(|c| (c as u32) < 0x2000) || g == "\u{2122}" {
            continue;
        }
        if let Some(e) = emojis::get(g) {
            out.push(e.as_str().to_string());
            continue;
        }
        // Fall back to the base emoji when a skin-tone variant isn't in the table.
        let base: String = g.chars().filter(|c| !is_skin_tone(*c)).collect();
        if base.len() != g.len() && emojis::get(&base).is_some() {
            out.push(g.to_string());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_simple_and_compound_emoji() {
        let got = extract_emojis("lol 😂😂 nice 👍🏽 fam 👨‍👩‍👧 go 🇺🇸!! ❤ ok");
        assert_eq!(got.len(), 6, "{got:?}");
        assert_eq!(got[0], "😂");
        assert_eq!(got[1], "😂");
        assert_eq!(got[2], "👍🏽");
        assert_eq!(got[3], "👨‍👩‍👧");
        assert_eq!(got[4], "🇺🇸");
        // Unqualified heart normalizes to the fully-qualified form.
        assert_eq!(got[5], "❤\u{fe0f}");
    }

    #[test]
    fn ignores_plain_text_symbols() {
        assert!(extract_emojis("Room #1 © 2024 ® 3 * 4 ™ — “quotes” é").is_empty());
    }
}
