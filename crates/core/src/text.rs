//! Agent text is untrusted. These functions make hidden characters visible.

use std::borrow::Cow;

/// Characters that are invisible, reorder text, or control a terminal.
fn is_hidden(c: char) -> bool {
    matches!(c,
        '\0'..='\u{8}' | '\u{B}'..='\u{1F}' | '\u{7F}'..='\u{9F}'
        | '\u{AD}' | '\u{34F}' | '\u{61C}'
        | '\u{115F}' | '\u{1160}' | '\u{17B4}' | '\u{17B5}' | '\u{180B}'..='\u{180F}'
        | '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2060}'..='\u{206F}'
        | '\u{3164}' | '\u{FE00}'..='\u{FE0F}' | '\u{FEFF}' | '\u{FFA0}'
        | '\u{FFF0}'..='\u{FFFB}' | '\u{1D173}'..='\u{1D17A}' | '\u{E0000}'..='\u{E0FFF}')
}

fn is_emoji(c: char) -> bool {
    matches!(c, '\u{2190}'..='\u{2BFF}' | '\u{1F000}'..='\u{1FAFF}' | '©' | '®')
}

/// Emoji legitimately use two invisible characters: a style mark after the emoji, and a joiner
/// between two emoji. Digits, `#` and `*` only take a style mark as keycaps, like 1️⃣. Line breaks
/// may be CR LF.
fn is_ordinary_use(prev: Option<char>, c: char, next: Option<char>) -> bool {
    match c {
        '\r' => next == Some('\n'),
        '\u{FE0F}' if matches!(prev, Some('0'..='9' | '#' | '*')) => next == Some('\u{20E3}'),
        '\u{FE0E}' | '\u{FE0F}' => prev.is_some_and(is_emoji),
        '\u{200D}' => {
            prev.is_some_and(|p| is_emoji(p) || p == '\u{FE0F}') && next.is_some_and(is_emoji)
        }
        _ => false,
    }
}

/// Every char with a flag telling whether it needs marking.
fn scan(text: &str) -> impl Iterator<Item = (char, bool)> + '_ {
    let mut prev = None;
    let mut chars = text.chars().peekable();
    std::iter::from_fn(move || {
        let c = chars.next()?;
        let hidden = is_hidden(c) && !is_ordinary_use(prev, c, chars.peek().copied());
        prev = Some(c);
        Some((c, hidden))
    })
}

pub fn has_hidden(text: &str) -> bool {
    scan(text).any(|(_, hidden)| hidden)
}

/// Replaces each hidden character with e.g. `⟦U+202E⟧`. Nothing is removed or shortened.
pub fn reveal(text: &str) -> Cow<'_, str> {
    if !has_hidden(text) {
        return Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len() + 16);
    for (c, hidden) in scan(text) {
        if hidden {
            out.push_str(&format!("⟦U+{:04X}⟧", c as u32));
        } else {
            out.push(c);
        }
    }
    Cow::Owned(out)
}

pub fn strip_hidden(text: &str) -> String {
    scan(text).filter(|(_, h)| !h).map(|(c, _)| c).collect()
}

/// One short line for status text. Not for request content, which is never shortened.
pub fn one_line(text: &str, max_chars: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let shown = reveal(&flat);
    if shown.chars().count() <= max_chars {
        return shown.into_owned();
    }
    let cut: String = shown.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{}…", cut.trim_end())
}

/// Last part of a path written on any OS.
pub fn file_name(path: &str) -> &str {
    let trimmed = path.trim_end_matches(['/', '\\']);
    trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reveals_direction_and_zero_width_characters() {
        assert_eq!(reveal("a\u{202E}b"), "a⟦U+202E⟧b");
        assert_eq!(reveal("r\u{200B}m"), "r⟦U+200B⟧m");
        assert_eq!(reveal("x\u{1B}[2Jy"), "x⟦U+001B⟧[2Jy");
        assert_eq!(reveal("safe\rrm"), "safe⟦U+000D⟧rm");
        assert_eq!(reveal("t\u{E0041}"), "t⟦U+E0041⟧");
        assert!(has_hidden("\u{FEFF}"));
    }

    #[test]
    fn leaves_normal_text_alone() {
        for text in [
            "a\n\tb",
            "a\r\nb",
            "日本語 العربية é",
            "⚠\u{FE0F} ok",
            "👩\u{200D}💻",
            "1\u{FE0F}\u{20E3} #\u{FE0F}\u{20E3} *\u{FE0F}\u{20E3}",
        ] {
            assert_eq!(reveal(text), text);
            assert!(!has_hidden(text), "{text:?}");
        }
    }

    #[test]
    fn joiners_between_letters_are_shown() {
        assert!(has_hidden("r\u{200D}m"));
        assert!(has_hidden("rm 1\u{200D}2"));
        assert!(has_hidden("a\u{FE0F}"));
        for text in [
            "rm file1\u{FE0F}",
            "#\u{FE0F}x",
            "*\u{FE0E}",
            "1\u{FE0E}\u{20E3}",
        ] {
            assert!(has_hidden(text), "{text:?}");
        }
    }

    #[test]
    fn one_line_shortens_status_text() {
        assert_eq!(one_line("  a\n b ", 10), "a b");
        assert_eq!(one_line("abcdefghij", 5), "abcd…");
    }

    #[test]
    fn file_names_from_both_path_styles() {
        assert_eq!(file_name("/a/b.ts"), "b.ts");
        assert_eq!(file_name(r"C:\a\b\"), "b");
        assert_eq!(file_name("b"), "b");
    }
}
