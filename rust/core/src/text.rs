//! Text rules of JavaScript that differ from the ones of Rust: what a space is, and UTF-16.

/// What `\s` matches in a JavaScript regular expression.
pub fn is_space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// The spaces that HTML and CSS know.
pub fn is_markup_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\r' | '\n' | '\u{c}')
}

pub fn is_blank(text: &str) -> bool {
    text.chars().all(is_markup_space)
}

pub fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

pub fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Every run of spaces as one space, and none at the ends.
pub fn collapse(text: &str) -> String {
    text.split(is_space).filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Length in bytes of the start of a text whose characters pass a test.
pub fn run(text: &str, test: impl Fn(char) -> bool) -> usize {
    text.find(|c| !test(c)).unwrap_or(text.len())
}

/// The byte where a UTF-16 position is, or `None` if it is not between two characters.
pub fn byte_at(text: &str, position: usize) -> Option<usize> {
    let mut units = 0;
    for (at, c) in text.char_indices() {
        if units >= position {
            return (units == position).then_some(at);
        }
        units += c.len_utf16();
    }
    (units == position).then_some(text.len())
}

/// What `\w` and the hyphen match: the characters of a CSS name in our regular expressions.
pub fn is_name(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// As `encodeURIComponent` of JavaScript.
pub fn encode_uri_component(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            result.push(char::from(byte));
        } else {
            result.push_str(&format!("%{byte:02X}"));
        }
    }
    result
}
