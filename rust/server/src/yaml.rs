//! Reads YAML, and changes one value of it and nothing else: printing the whole file again
//! would also change quotes, indentation and line breaks that somebody chose.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::iter::Peekable;
use std::sync::LazyLock;
use std::vec::IntoIter;

use onesight_core::content::{ListChange, changed_list};
use onesight_core::json::{print_number, quote};
use regex::Regex;
use saphyr_parser::{Event, Parser, ScalarStyle, Tag};
use serde_json::{Map, Number, Value};

/// Why a file cannot be read, or a text in it changed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct YamlError(pub String);

impl fmt::Display for YamlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for YamlError {}

fn fail<T>(message: impl Into<String>) -> Result<T, YamlError> {
    Err(YamlError(message.into()))
}

/// A node with its place in the text, in bytes: without its anchor, its tag or the comment after it.
struct Node {
    kind: Kind,
    start: usize,
    end: usize,
}

enum Kind {
    Scalar(ScalarStyle),
    List {
        items: Vec<Node>,
        is_flow: bool,
    },
    /// The name of each member, if it is a text.
    Map(Vec<(Option<String>, Node)>),
    Alias,
}

const MAX_DEPTH: usize = 200;
/// Aliases of aliases can make a small file huge.
const MAX_VALUES: usize = 1_000_000;
const MERGE: &str = "<<";

struct Reader<'a> {
    source: &'a str,
    /// With their places in bytes.
    events: Peekable<IntoIter<(Event<'a>, usize, usize)>>,
    /// The value of each one, and how many values it has inside.
    anchors: HashMap<usize, (Value, usize)>,
    values: usize,
}

/// The document of a file and its value. An empty file has nothing.
fn read_document(source: &str) -> Result<(Option<Node>, Value), YamlError> {
    // The parser counts characters.
    let starts: Vec<usize> = source.char_indices().map(|(at, _)| at).collect();
    let place = |index: usize| starts.get(index).copied().unwrap_or(source.len());
    let mut events = Vec::new();
    for event in Parser::new_from_str(source) {
        let (event, span) = event.map_err(|error| YamlError(error.to_string()))?;
        match event {
            Event::Nothing | Event::StreamStart | Event::StreamEnd | Event::DocumentEnd => {}
            Event::DocumentStart(_) if !events.is_empty() => return fail("The file has more than one document."),
            Event::DocumentStart(_) => {}
            _ => events.push((event, place(span.start.index()), place(span.end.index()))),
        }
    }
    if events.is_empty() {
        return Ok((None, Value::Null));
    }
    let mut reader = Reader { source, events: events.into_iter().peekable(), anchors: HashMap::new(), values: 0 };
    let (node, value) = reader.node(0, 0)?;
    Ok((Some(node), value))
}

pub fn read(source: &str) -> Result<Value, YamlError> {
    read_document(source).map(|(_, value)| value)
}

impl Reader<'_> {
    /// `before` is where the last thing ended, for a value that is not written.
    fn node(&mut self, before: usize, depth: usize) -> Result<(Node, Value), YamlError> {
        let first = self.values;
        self.count(1)?;
        if depth > MAX_DEPTH {
            return fail("It has too many levels.");
        }
        let Some((event, start, end)) = self.events.next() else { return fail("The file ends too soon.") };
        let (anchor, node, value) = match event {
            Event::Alias(anchor) => {
                let Some((value, size)) = self.anchors.get(&anchor).cloned() else { return fail("An alias names something that it is in.") };
                self.count(size)?;
                return Ok((Node { kind: Kind::Alias, start, end }, value));
            }
            Event::Scalar(text, style, anchor, tag) => {
                let value = resolve(&text, style, tag.as_deref());
                let (start, end) = if start == end { (before, before) } else { self.written(start, end, style, anchor > 0 || tag.is_some()) };
                (anchor, Node { kind: Kind::Scalar(style), start, end }, value)
            }
            Event::SequenceStart(anchor, _) => {
                let is_flow = self.is_flow('[', start, end);
                let (mut items, mut values, mut last) = (Vec::new(), Vec::new(), end);
                let end = loop {
                    if let Some((_, _, close)) = self.events.next_if(|(event, ..)| matches!(event, Event::SequenceEnd)) {
                        break if is_flow { close } else { last };
                    }
                    let (item, value) = self.node(if is_flow { last } else { self.after(last, '-') }, depth + 1)?;
                    last = item.end;
                    items.push(item);
                    values.push(value);
                };
                (anchor, Node { kind: Kind::List { items, is_flow }, start, end }, Value::Array(values))
            }
            Event::MappingStart(anchor, _) => {
                let is_flow = self.is_flow('{', start, end);
                let (mut members, mut value, mut last) = (Vec::new(), Map::new(), end);
                let mut own = HashSet::new();
                let end = loop {
                    if let Some((_, _, close)) = self.events.next_if(|(event, ..)| matches!(event, Event::MappingEnd)) {
                        break if is_flow { close } else { last };
                    }
                    let (key, name) = self.node(last, depth + 1)?;
                    let is_merge = matches!(key.kind, Kind::Scalar(ScalarStyle::Plain)) && name == MERGE;
                    let (member, given) = self.node(self.after(key.end, ':'), depth + 1)?;
                    last = member.end.max(key.end);
                    if is_merge {
                        merge(&mut value, given)?;
                        continue;
                    }
                    let text = key_of(&name);
                    if !own.insert(text.clone()) {
                        return fail(format!("Map keys must be unique: \"{text}\"."));
                    }
                    value.insert(text, given);
                    members.push((name.as_str().map(String::from), member));
                };
                (anchor, Node { kind: Kind::Map(members), start, end }, Value::Object(value))
            }
            _ => return fail("The file is not right."),
        };
        if anchor > 0 {
            self.anchors.insert(anchor, (value.clone(), self.values - first));
        }
        Ok((node, value))
    }

    /// Where a value that is not written would be: after its sign and the spaces of its line.
    fn after(&self, mut at: usize, sign: char) -> usize {
        let from = at;
        loop {
            at += self.source[at..].len() - self.source[at..].trim_start().len();
            let rest = &self.source[at..];
            if rest.starts_with('#') {
                at += rest.find('\n').unwrap_or(rest.len());
            } else if let Some(rest) = rest.strip_prefix(sign) {
                return self.source.len() - rest.trim_start_matches([' ', '\t']).len();
            } else {
                return from;
            }
        }
    }

    fn count(&mut self, more: usize) -> Result<(), YamlError> {
        self.values += more;
        if self.values > MAX_VALUES { fail("It has too many values.") } else { Ok(()) }
    }

    /// Whether a list or a map is written with brackets. The place of its start has what is before what follows.
    fn is_flow(&self, bracket: char, start: usize, end: usize) -> bool {
        self.source[self.after_properties(start, end)..end].starts_with(bracket)
    }

    /// After the anchor and the tag of a value, if it has them.
    fn after_properties(&self, mut start: usize, end: usize) -> usize {
        while self.source[start..end].starts_with(['&', '!']) {
            let rest = &self.source[start..end];
            let after = rest.find(char::is_whitespace).unwrap_or(rest.len());
            start = end - rest[after..].trim_start().len();
        }
        start
    }

    /// Where the text of a scalar is, without its anchor and its tag, and without what follows it.
    fn written(&self, mut start: usize, end: usize, style: ScalarStyle, has_properties: bool) -> (usize, usize) {
        let source = self.source;
        if has_properties {
            start = self.after_properties(start, end);
        }
        let text = &source[start..end];
        let length = match style {
            ScalarStyle::SingleQuoted => {
                let bytes = text.as_bytes();
                let mut at = 1;
                while at < bytes.len() && (bytes[at] != b'\'' || bytes.get(at + 1) == Some(&b'\'')) {
                    at += if bytes[at] == b'\'' { 2 } else { 1 };
                }
                at + 1
            }
            ScalarStyle::DoubleQuoted => {
                let bytes = text.as_bytes();
                let mut at = 1;
                while at < bytes.len() && bytes[at] != b'"' {
                    at += if bytes[at] == b'\\' { 2 } else { 1 };
                }
                at + 1
            }
            ScalarStyle::Literal | ScalarStyle::Folded => {
                // The blank lines after it are only of a block that says so.
                let header = text.lines().next().unwrap_or_default().split('#').next().unwrap_or_default();
                let last = text.trim_end().len();
                if header.contains('+') {
                    text.rfind('\n').filter(|at| text[at + 1..].trim().is_empty()).map_or(text.len(), |at| at + 1)
                } else {
                    text[last..].find('\n').map_or(text.len(), |at| last + at + 1)
                }
            }
            _ => text.trim_end().len(),
        };
        (start, (start + length).min(end))
    }
}

/// The name that a key has in JSON.
fn key_of(name: &Value) -> String {
    match name {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Number(number) => number.as_f64().map_or_else(|| number.to_string(), print_number),
        other => other.to_string(),
    }
}

/// Takes the members of a map, or of each one of a list, that are not there yet.
fn merge(into: &mut Map<String, Value>, given: Value) -> Result<(), YamlError> {
    match given {
        Value::Object(members) => {
            for (name, value) in members {
                if !into.contains_key(&name) {
                    into.insert(name, value);
                }
            }
            Ok(())
        }
        Value::Array(items) if items.iter().all(Value::is_object) => items.into_iter().try_for_each(|item| merge(into, item)),
        _ => fail("Merge sources must be maps or map aliases."),
    }
}

fn resolve(text: &str, style: ScalarStyle, tag: Option<&Tag>) -> Value {
    let is_core = tag.is_some_and(|tag| tag.handle == "tag:yaml.org,2002:" && matches!(tag.suffix.as_str(), "int" | "float" | "bool" | "null"));
    let is_plain = matches!(style, ScalarStyle::Plain) && tag.is_none();
    if is_core || is_plain { resolve_plain(text) } else { text.into() }
}

fn pattern(text: &str) -> Regex {
    Regex::new(text).expect("the pattern is written here")
}

/// What a text without quotes is, in YAML 1.2.
fn resolve_plain(text: &str) -> Value {
    static WHOLE: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[-+]?[0-9]+$"));
    static DECIMAL: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[-+]?(?:\.[0-9]+|[0-9]+\.[0-9]*|(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)[eE][-+]?[0-9]+)$"));
    let digits = |prefix: &str, radix: u32| {
        let digits = text.strip_prefix(prefix).filter(|digits| !digits.is_empty() && digits.chars().all(|c| c.is_digit(radix)))?;
        Some(digits.chars().filter_map(|c| c.to_digit(radix)).fold(0.0, |sum, digit| sum * f64::from(radix) + f64::from(digit)))
    };
    match text {
        "" | "~" | "null" | "Null" | "NULL" | ".nan" | ".NaN" | ".NAN" => return Value::Null,
        "true" | "True" | "TRUE" => return true.into(),
        "false" | "False" | "FALSE" => return false.into(),
        _ => {}
    }
    // JSON has no infinite.
    if matches!(text.trim_start_matches(['-', '+']), ".inf" | ".Inf" | ".INF") && text.len() <= 5 {
        return Value::Null;
    }
    if WHOLE.is_match(text) || DECIMAL.is_match(text) {
        return text.parse().map_or(Value::Null, number);
    }
    digits("0o", 8).or_else(|| digits("0x", 16)).map_or_else(|| text.into(), number)
}

/// Whole numbers without decimals, as JavaScript writes them.
pub fn number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() < 9_007_199_254_740_992.0 {
        #[expect(clippy::cast_possible_truncation, reason = "it is a whole number in range")]
        return Value::from(value as i64);
    }
    Number::from_f64(value).map_or(Value::Null, Value::Number)
}

/// Whether a text without quotes is something else in YAML 1.1, which other tools use, and
/// where `no` and `12:30` are not texts. Nor are the marks between documents, in some places.
fn is_other_in_old_yaml(text: &str) -> bool {
    static OLD: LazyLock<Regex> = LazyLock::new(|| {
        pattern(concat!(
            r"^(?:~|[Nn]ull|NULL|<<|---|\.\.\.",
            r"|[YyNn]|[Yy]es|YES|[Nn]o|NO|[Tt]rue|TRUE|[Ff]alse|FALSE|[Oo]n|ON|[Oo]ff|OFF",
            r"|[-+]?0b[01_]+|[-+]?0[0-7_]+|[-+]?[0-9][0-9_]*|[-+]?0x[0-9a-fA-F_]+",
            r"|[-+]?\.(?:inf|Inf|INF)|\.nan|\.NaN|\.NAN",
            r"|[-+]?(?:[0-9][0-9_]*)?(?:\.[0-9_]*)?[eE][-+]?[0-9]+|[-+]?(?:[0-9][0-9_]*)?\.[0-9_]*",
            r"|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+(?:\.[0-9_]*)?",
            r"|[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:(?:t|T|[ \t]+)[0-9]{1,2}:[0-9]{1,2}:[0-9]{1,2}(?:\.[0-9]+)?(?:[ \t]*(?:Z|[-+][012]?[0-9](?::[0-9]{2})?))?)?)$",
        ))
    });
    OLD.is_match(text)
}

/// The node at a path, without going through aliases.
fn node_at<'a>(root: Option<&'a Node>, key: &[String]) -> Option<&'a Node> {
    key.iter().try_fold(root?, |node, name| match &node.kind {
        Kind::Map(members) => members.iter().find(|(own, _)| own.as_ref() == Some(name)).map(|(_, member)| member),
        Kind::List { items, .. } => items.get(name.parse::<usize>().ok()?),
        _ => None,
    })
}

/// Replaces one value of a file and nothing else.
pub fn replace_value(source: &str, key: &[String], value: &Value) -> Result<String, YamlError> {
    let name = key.join(".");
    let (root, data) = read_document(source)?;
    let Some(Node { kind: Kind::Scalar(style), start, end }) = node_at(root.as_ref(), key) else {
        return fail(format!("\"{name}\" is not one value written in this file."));
    };
    let expected = with_value(&data, key, value.clone());
    let (before, after) = (&source[..*start], &source[*end..]);
    for text in candidates(value, *style, &source[*start..*end]) {
        let result = format!("{before}{text}{after}");
        // Some readers, as the one here, are less strict about how a text without quotes starts.
        let is_safe = value.as_str() != Some(&text)
            || !(is_other_in_old_yaml(&text) || text.starts_with([',', '[', ']', '{', '}', '#', '&', '*', '!', '|', '>', '%', '@', '`']));
        if is_safe && read(&result).is_ok_and(|read| read == expected) {
            return Ok(result);
        }
    }
    fail(format!("\"{name}\" cannot be changed without changing something else in this file."))
}

/// Ways to write a value, starting with the one that it had.
fn candidates(value: &Value, style: ScalarStyle, before: &str) -> Vec<String> {
    static INDENT: LazyLock<Regex> = LazyLock::new(|| pattern(r"\n( +)\S"));
    let Some(text) = value.as_str() else { return vec![key_of(value)] };
    let single = format!("'{}'", text.replace('\'', "''"));
    let double = quote(text);
    // What a block has includes the end of its last line.
    let end = if before.ends_with('\n') { "\n" } else { "" };
    match style {
        ScalarStyle::Literal => {
            let indent = INDENT.captures(before).map_or("  ", |found| found.get(1).map_or("", |indent| indent.as_str()));
            let body = text.strip_suffix('\n').unwrap_or(text);
            let lines = body.split('\n').map(|line| if line.is_empty() { String::new() } else { format!("{indent}{line}") });
            let sign = if text.ends_with('\n') { "" } else { "-" };
            vec![format!("|{sign}\n{}{end}", lines.collect::<Vec<_>>().join("\n")), double + end]
        }
        ScalarStyle::Folded => vec![double + end],
        ScalarStyle::DoubleQuoted => vec![double],
        ScalarStyle::SingleQuoted => vec![single, double],
        ScalarStyle::Plain => vec![text.into(), single, double],
    }
}

/// Changes one item of a list, with its lines as they are written.
pub fn replace_item(source: &str, key: &[String], change: ListChange) -> Result<String, YamlError> {
    let name = key.join(".");
    let (root, data) = read_document(source)?;
    let Some(Node { kind: Kind::List { items, is_flow: false }, .. }) = node_at(root.as_ref(), key) else {
        return fail(format!("\"{name}\" is not a list with one item per line in this file."));
    };
    let (ListChange::Duplicate { index } | ListChange::Remove { index } | ListChange::Move { index, .. }) = change;
    let (Some(last), Some(list)) = (items.last(), value_at(&data, key).and_then(Value::as_array)) else {
        return fail(format!("\"{name}\" cannot be changed here."));
    };
    if matches!(change, ListChange::Remove { .. }) && items.len() == 1 {
        return fail(format!("\"{name}\" cannot be left without items."));
    }
    let changed = changed_list(list, change);
    let line_start = |item: &Node| {
        let dash = source[..item.start].rfind('-').unwrap_or(0);
        source[..dash].rfind('\n').map_or(0, |at| at + 1)
    };
    let starts: Vec<usize> = items.iter().map(line_start).collect();
    // The place of a block of text includes the end of its last line.
    let line_end = if source[..last.end].ends_with('\n') { last.end } else { source[last.end..].find('\n').map_or(source.len(), |at| last.end + at + 1) };
    let ends = starts.iter().skip(1).copied().chain([line_end]);
    let Some(mut lines) = starts.iter().zip(ends).map(|(start, end)| source.get(*start..end).map(String::from)).collect::<Option<Vec<_>>>() else {
        return fail(format!("\"{name}\" cannot be changed here."));
    };
    let is_open = !source[..line_end].ends_with('\n');
    let line_break = if source.contains("\r\n") { "\r\n" } else { "\n" };
    if is_open && let Some(last) = lines.last_mut() {
        last.push_str(line_break);
    }
    if index >= lines.len() {
        return fail(format!("\"{name}\" has no such item."));
    }
    let item = lines.remove(index);
    match change {
        ListChange::Move { to, .. } => lines.insert(to.min(lines.len()), item),
        ListChange::Duplicate { .. } => {
            lines.insert(index, item.clone());
            lines.insert(index, item);
        }
        ListChange::Remove { .. } => {}
    }
    let mut body = lines.concat();
    if is_open {
        body.truncate(body.trim_end_matches(['\r', '\n']).len());
    }
    let mut result = format!("{}{body}{}", &source[..starts[0]], &source[line_end..]);
    if matches!(change, ListChange::Duplicate { .. }) && list[index] != changed[index + 1] {
        let id = [key, &[(index + 1).to_string(), "id".into()]].concat();
        // Without it, what is read is not what is expected.
        if let Ok(copied) = replace_value(&result, &id, &changed[index + 1]["id"]) {
            result = copied;
        }
    }
    let expected = with_value(&data, key, changed.into());
    if read(&result).is_ok_and(|read| read == expected) {
        return Ok(result);
    }
    fail(format!("\"{name}\" cannot be changed without changing something else in this file."))
}

fn value_at<'a>(data: &'a Value, key: &[String]) -> Option<&'a Value> {
    key.iter().try_fold(data, |value, name| match value {
        Value::Array(items) => items.get(name.parse::<usize>().ok()?),
        _ => value.get(name),
    })
}

/// A copy with another value at a path that exists.
pub fn with_value(data: &Value, key: &[String], value: Value) -> Value {
    let mut copy = data.clone();
    let mut place = &mut copy;
    for name in key {
        let next = match place {
            Value::Array(items) => name.parse::<usize>().ok().and_then(|index| items.get_mut(index)),
            Value::Object(members) => members.get_mut(name),
            _ => None,
        };
        match next {
            Some(next) => place = next,
            None => return data.clone(),
        }
    }
    *place = value;
    copy
}
