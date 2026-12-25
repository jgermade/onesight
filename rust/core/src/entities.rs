/// The decoded text, or the first character reference that is not supported.
pub fn decode_entities(raw: &str) -> Result<String, &str> {
    let mut value = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(at) = rest.find('&') {
        value.push_str(&rest[..at]);
        rest = &rest[at..];
        let Some(length) = reference_length(rest) else {
            value.push('&');
            rest = &rest[1..];
            continue;
        };
        let (reference, after) = rest.split_at(length);
        value.push(character(&reference[1..length - 1]).ok_or(reference)?);
        rest = after;
    }
    value.push_str(rest);
    Ok(value)
}

/// Length of `&name;`, `&#10;` or `&#xA;` at the start of a text.
fn reference_length(text: &str) -> Option<usize> {
    let name = &text[1..text.find(';')?];
    let is_reference = if let Some(hex) = name.strip_prefix("#x").or_else(|| name.strip_prefix("#X")) {
        !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit())
    } else if let Some(decimal) = name.strip_prefix('#') {
        !decimal.is_empty() && decimal.bytes().all(|b| b.is_ascii_digit())
    } else {
        name.starts_with(|c: char| c.is_ascii_alphabetic()) && name.bytes().all(|b| b.is_ascii_alphanumeric())
    };
    is_reference.then_some(name.len() + 2)
}

fn character(name: &str) -> Option<char> {
    let code = if let Some(hex) = name.strip_prefix("#x").or_else(|| name.strip_prefix("#X")) {
        u32::from_str_radix(hex, 16).ok()?
    } else if let Some(decimal) = name.strip_prefix('#') {
        decimal.parse().ok()?
    } else {
        return match name {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some('\u{a0}'),
            _ => None,
        };
    };
    char::from_u32(code).filter(|c| *c != '\0')
}

fn escape(value: &str, special: &str) -> String {
    let mut result = String::with_capacity(value.len());
    for c in value.chars() {
        if !special.contains(c) {
            result.push(c);
            continue;
        }
        result.push_str(match c {
            '&' => "&amp;",
            '<' => "&lt;",
            '>' => "&gt;",
            '"' => "&quot;",
            '\u{a0}' => "&nbsp;",
            '{' => "&#123;",
            _ => "&#125;",
        });
    }
    result
}

pub fn escape_text(value: &str) -> String {
    escape(value, "&<>{}\u{a0}")
}

pub fn escape_attribute(value: &str) -> String {
    escape(value, "&\"{}\u{a0}")
}
