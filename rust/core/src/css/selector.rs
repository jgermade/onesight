//! Enough of a selector to find its compounds and to tell when it is broken.

use crate::text::{is_space, run};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartKind {
    Tag,
    Class,
    Id,
    Attribute,
    Pseudo,
    Combinator,
    Comment,
    /// `*`, `&` and texts.
    Other,
}

/// A piece of a selector, without the spaces around it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Part {
    pub kind: PartKind,
    /// Of a tag, without its namespace, or of a class, without its escapes.
    pub name: String,
    pub start: usize,
    pub end: usize,
}

/// The parts of each selector of a list.
pub fn parse_selectors(text: &str) -> Result<Vec<Vec<Part>>, String> {
    let mut selectors = vec![Vec::new()];
    let end = parse_list(text, 0, &mut selectors, 0)?;
    if end < text.len() { Err("Expected an opening parenthesis.".into()) } else { Ok(selectors) }
}

/// Reads up to the end or to a `)` that it did not open, and returns where that is.
fn parse_list(text: &str, from: usize, selectors: &mut Vec<Vec<Part>>, depth: usize) -> Result<usize, String> {
    if depth > 50 {
        return Err("Too many parentheses one inside another.".into());
    }
    let mut at = from;
    loop {
        let rest = &text[at..];
        let Some(c) = rest.chars().next().filter(|c| *c != ')') else { return Ok(at) };
        let parts = selectors.last_mut().ok_or("There is no selector.")?;
        let (kind, length) = match c {
            ',' => {
                selectors.push(Vec::new());
                at += 1;
                continue;
            }
            _ if is_space(c) || matches!(c, '>' | '+' | '~') || rest.starts_with("/deep/") => {
                let length = combinator_length(rest);
                let sign = rest[..length].trim_matches(is_space);
                let after = rest[length..].chars().next();
                // Spaces at the ends are not a combinator.
                if sign.is_empty() && (parts.is_empty() || matches!(after, None | Some(',' | ')'))) {
                    at += length;
                    continue;
                }
                (PartKind::Combinator, length)
            }
            _ if rest.starts_with("/*") => (PartKind::Comment, rest.find("*/").map_or(rest.len(), |end| end + 2)),
            '.' => (PartKind::Class, 1 + name_length(&rest[1..])),
            '#' => (PartKind::Id, 1 + name_length(&rest[1..])),
            '[' => (PartKind::Attribute, attribute_length(rest)?),
            ':' => {
                let colons = run(rest, |c| c == ':');
                let name = name_length(&rest[colons..]);
                if name == 0 {
                    return Err("Expected a pseudo-class or pseudo-element.".into());
                }
                let mut length = colons + name;
                if rest[length..].starts_with('(') {
                    let mut inner = vec![Vec::new()];
                    let end = parse_list(text, at + length + 1, &mut inner, depth + 1)?;
                    if !text[end..].starts_with(')') {
                        return Err("Expected a closing parenthesis.".into());
                    }
                    length = end + 1 - at;
                }
                (PartKind::Pseudo, length)
            }
            '(' => return Err("Expected a closing parenthesis.".into()),
            '"' | '\'' => (PartKind::Other, text_length(rest).ok_or("Expected a closing quote.")?),
            '*' | '&' if !rest[1..].starts_with('|') => (PartKind::Other, 1),
            ';' => return Err("Expected a backslash preceding the semicolon.".into()),
            '!' | ']' | '=' | '^' | '/' => return Err(format!("Unexpected '{c}'. Escaping special characters with \\ may help.")),
            '|' | '*' => (PartKind::Tag, 1 + run(&rest[1..], |c| c == '|') + name_length(rest[1..].trim_start_matches('|'))),
            _ => {
                let mut length = name_length(rest).max(c.len_utf8());
                if rest[length..].starts_with('|') {
                    length += 1 + name_length(&rest[length + 1..]);
                }
                (PartKind::Tag, length)
            }
        };
        let source = &rest[..length];
        let name = match kind {
            PartKind::Tag => unescape(source.rsplit('|').next().unwrap_or(source)),
            PartKind::Class => unescape(&source[1..]),
            _ => String::new(),
        };
        parts.push(Part { kind, name, start: at, end: at + length });
        at += length;
    }
}

/// Length of the spaces, comments and sign between two compounds.
fn combinator_length(text: &str) -> usize {
    let mut at = 0;
    let mut has_sign = false;
    loop {
        let rest = &text[at..];
        let spaces = run(rest, is_space);
        if spaces > 0 {
            at += spaces;
        } else if rest.starts_with("/*") {
            at += rest.find("*/").map_or(rest.len(), |end| end + 2);
        } else if !has_sign && rest.starts_with(['>', '+', '~']) {
            has_sign = true;
            at += 1;
        } else if !has_sign && rest.starts_with("/deep/") {
            has_sign = true;
            at += 6;
        } else {
            return at;
        }
    }
}

/// Length of a name with its escapes.
fn name_length(text: &str) -> usize {
    let mut chars = text.char_indices();
    while let Some((at, c)) = chars.next() {
        match c {
            '\\' => drop(chars.next()),
            _ if is_space(c) => return at,
            '.' | '#' | '[' | ']' | ':' | '(' | ')' | ',' | '>' | '+' | '~' | '*' | '&' | '"' | '\'' | ';' | '!' | '|' | '=' | '^' | '/' => return at,
            _ => {}
        }
    }
    text.len()
}

fn text_length(text: &str) -> Option<usize> {
    let mut chars = text.char_indices();
    let (_, quote) = chars.next()?;
    while let Some((at, c)) = chars.next() {
        if c == '\\' {
            chars.next();
        } else if c == quote {
            return Some(at + 1);
        }
    }
    None
}

fn attribute_length(text: &str) -> Result<usize, String> {
    let mut at = 1;
    while let Some(c) = text[at..].chars().next() {
        at += match c {
            ']' => return Ok(at + 1),
            '"' | '\'' => text_length(&text[at..]).ok_or("Expected a closing quote.")?,
            '\\' => 1 + text[at + 1..].chars().next().map_or(0, char::len_utf8),
            _ => c.len_utf8(),
        };
    }
    Err("Expected a closing square bracket.".into())
}

fn unescape(name: &str) -> String {
    let mut result = String::new();
    let mut rest = name;
    while let Some(at) = rest.find('\\') {
        result.push_str(&rest[..at]);
        rest = &rest[at + 1..];
        let digits = run(rest, |c| c.is_ascii_hexdigit()).min(6);
        if digits > 0 {
            let code = u32::from_str_radix(&rest[..digits], 16).ok().and_then(char::from_u32).filter(|c| *c != '\0');
            result.push(code.unwrap_or('\u{fffd}'));
            rest = &rest[digits..];
            rest = rest.strip_prefix(is_space).unwrap_or(rest);
        } else if let Some(c) = rest.chars().next() {
            result.push(c);
            rest = &rest[c.len_utf8()..];
        }
    }
    result + rest
}
