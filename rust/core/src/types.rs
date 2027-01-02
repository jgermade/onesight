use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;

use crate::diagnostics::{FormatError, Span};
use crate::expression::is_camel_case;
use crate::json::{number_from, print_number};
use crate::rich_text::{RichKind, rich_text_problem};
use crate::text::{is_space, run, utf16_len};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Type {
    String,
    Number,
    Boolean,
    /// A string with limited markup: inside a line, or with blocks.
    Rich {
        holds: RichKind,
    },
    Union {
        values: Vec<String>,
    },
    Named {
        name: String,
    },
    Array {
        of: Box<Type>,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub enum Literal {
    Text(String),
    Number(f64),
    Flag(bool),
}

impl Serialize for Literal {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Text(text) => text.serialize(serializer),
            Self::Number(number) => number_from(*number).serialize(serializer),
            Self::Flag(flag) => flag.serialize(serializer),
        }
    }
}

impl<'de> Deserialize<'de> for Literal {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        match Value::deserialize(deserializer)? {
            Value::String(text) => Ok(Self::Text(text)),
            Value::Number(number) => Ok(Self::Number(number.as_f64().unwrap_or(f64::NAN))),
            Value::Bool(flag) => Ok(Self::Flag(flag)),
            _ => Err(serde::de::Error::custom("expected a string, a number or a boolean")),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Member {
    #[serde(rename = "type")]
    pub kind: Type,
    pub optional: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Prop {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: Type,
    pub optional: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<Literal>,
}

pub type Members = IndexMap<String, Member>;
pub type TypeTable = IndexMap<String, Members>;

/// Parses the value of a `props` attribute.
pub fn parse_props(source: &str) -> Result<Vec<Prop>, FormatError> {
    parse_members(source, "invalid-props")
}

/// Parses the value of a `remembers` attribute: as the props, but each one is something simple that starts with a value.
pub fn parse_memory(source: &str) -> Result<Vec<Prop>, FormatError> {
    let memory = parse_members(source, "invalid-memory")?;
    for Prop { name, kind, default, .. } in &memory {
        if !matches!(kind, Type::String | Type::Number | Type::Boolean | Type::Union { .. }) {
            let message = format!("\"{name}\" is {}, and a component only remembers a text, a number, a yes or no, or one of several words.", print_type(kind));
            return Err(FormatError::new("invalid-memory", message, None));
        }
        if default.is_none() {
            return Err(FormatError::new("invalid-memory", format!("\"{name}\" needs the value that it starts with, as isOpen: boolean = false."), None));
        }
    }
    Ok(memory)
}

/// Parses a text between quotes, a number, `true` or `false`.
pub fn parse_literal(source: &str) -> Option<Literal> {
    let mut scanner = Scanner::new(source, "invalid-literal");
    let value = (!scanner.done()).then(|| scanner.literal().ok())??;
    scanner.done().then_some(value)
}

fn parse_members(source: &str, code: &'static str) -> Result<Vec<Prop>, FormatError> {
    let mut scanner = Scanner::new(source, code);
    let mut props: Vec<Prop> = Vec::new();
    while !scanner.done() {
        let name = scanner.identifier("a prop name")?.to_owned();
        if !is_camel_case(&name) {
            return scanner.fail(format!("Prop \"{name}\" must be camelCase."));
        }
        if props.iter().any(|prop| prop.name == name) {
            return scanner.fail(format!("Prop \"{name}\" is repeated."));
        }
        let optional = scanner.take("?");
        scanner.expect(":")?;
        let kind = scanner.kind()?;
        let mut default = None;
        if scanner.take("=") {
            if optional {
                return scanner.fail(format!("Prop \"{name}\" has a default, so it must not be marked \"?\"."));
            }
            let value = scanner.literal()?;
            if matches!(kind, Type::Named { .. } | Type::Array { .. }) || !literal_matches(&value, &kind) {
                return scanner.fail(format!("The default of \"{name}\" is not a {}.", print_type(&kind)));
            }
            default = Some(value);
        }
        props.push(Prop { name, kind, optional, default });
        if !scanner.take(";") && !scanner.done() {
            return scanner.fail("Expected \";\" between props.");
        }
    }
    Ok(props)
}

pub fn literal_matches(value: &Literal, kind: &Type) -> bool {
    match value {
        Literal::Text(text) => matches_type(&Value::String(text.clone()), kind, &TypeTable::new()),
        Literal::Number(_) => *kind == Type::Number,
        Literal::Flag(_) => *kind == Type::Boolean,
    }
}

/// Parses a type alone, as it is written in `props`.
pub fn parse_type(source: &str) -> Result<Type, FormatError> {
    let mut scanner = Scanner::new(source, "invalid-types");
    let kind = scanner.kind()?;
    if scanner.done() { Ok(kind) } else { scanner.fail("Expected only a type.") }
}

/// Parses `types.ts`: exported interfaces only.
pub fn parse_types(source: &str) -> Result<TypeTable, FormatError> {
    let (table, _) = scan_interfaces(source)?;
    for (name, members) in &table {
        for (member, Member { kind, .. }) in members {
            if let Some(unknown) = unknown_type(kind, &table) {
                let message = format!("{name}.{member} uses \"{unknown}\", which is not declared.");
                return Err(FormatError::new("unknown-type", message, None));
            }
        }
    }
    Ok(table)
}

/// Bytes that each interface of `types.ts` takes.
pub(crate) fn interface_ranges(source: &str) -> Result<IndexMap<String, (usize, usize)>, FormatError> {
    Ok(scan_interfaces(source)?.1)
}

/// Where each interface of `types.ts` is.
pub fn interface_spans(source: &str) -> Result<IndexMap<String, Span>, FormatError> {
    let units = |at: usize| utf16_len(&source[..at]);
    Ok(interface_ranges(source)?.into_iter().map(|(name, (start, end))| (name, Span { start: units(start), end: units(end) })).collect())
}

type Ranges = IndexMap<String, (usize, usize)>;

fn scan_interfaces(source: &str) -> Result<(TypeTable, Ranges), FormatError> {
    let mut scanner = Scanner::new(source, "invalid-types");
    let mut table = TypeTable::new();
    let mut ranges = Ranges::new();
    while !scanner.done() {
        if scanner.take(";") {
            continue;
        }
        let start = scanner.position;
        if scanner.identifier("\"export interface\"")? != "export" || scanner.identifier("\"interface\"")? != "interface" {
            return scanner.fail("Only \"export interface\" declarations are allowed.");
        }
        let name = scanner.identifier("an interface name")?.to_owned();
        if table.contains_key(&name) {
            return scanner.fail(format!("Interface \"{name}\" is repeated."));
        }
        if built_in(&name).is_some() {
            return scanner.fail(format!("\"{name}\" is a built-in type."));
        }
        scanner.expect("{")?;
        let mut members = Members::new();
        while !scanner.take("}") {
            let member = scanner.identifier("a member name")?.to_owned();
            if members.contains_key(&member) {
                return scanner.fail(format!("Member \"{member}\" is repeated."));
            }
            let optional = scanner.take("?");
            scanner.expect(":")?;
            members.insert(member, Member { kind: scanner.kind()?, optional });
            if !scanner.take(";") && !scanner.take(",") && !scanner.saw_line_break() && !scanner.peek("}") {
                return scanner.fail("Expected \";\" or a line break between members.");
            }
        }
        table.insert(name.clone(), members);
        ranges.insert(name, (start, scanner.position));
    }
    Ok((table, ranges))
}

/// The name of a type that is referenced but not declared, if any.
pub fn unknown_type<'a>(kind: &'a Type, types: &TypeTable) -> Option<&'a str> {
    match kind {
        Type::Array { of } => unknown_type(of, types),
        Type::Named { name } if !types.contains_key(name) => Some(name),
        _ => None,
    }
}

/// Type of a path. `optional` is true when any step of it may be missing.
pub fn resolve_path(path: &[String], scope: &Members, types: &TypeTable) -> Option<Member> {
    let (first, rest) = path.split_first()?;
    let mut current = scope.get(first)?.clone();
    for name in rest {
        let next = member_of(&current.kind, name, types)?;
        current = Member { kind: next.kind, optional: next.optional || current.optional };
    }
    Some(current)
}

fn member_of(kind: &Type, name: &str, types: &TypeTable) -> Option<Member> {
    match kind {
        Type::Named { name: named } => types.get(named)?.get(name).cloned(),
        Type::Array { .. } | Type::String | Type::Union { .. } if name == "length" => Some(Member { kind: Type::Number, optional: false }),
        _ => None,
    }
}

pub fn is_assignable(from: &Type, to: &Type) -> bool {
    match (from, to) {
        (Type::Union { .. }, Type::String) => true,
        (Type::Union { values: from }, Type::Union { values: to }) => from.iter().all(|value| to.contains(value)),
        (Type::Array { of: from }, Type::Array { of: to }) => is_assignable(from, to),
        _ => from == to,
    }
}

/// Whether a JSON value satisfies a type exactly: no missing and no unknown members.
pub fn matches_type(value: &Value, kind: &Type, types: &TypeTable) -> bool {
    match (kind, value) {
        (Type::String, Value::String(_)) | (Type::Number, Value::Number(_)) | (Type::Boolean, Value::Bool(_)) => true,
        (Type::Union { values }, Value::String(text)) => values.contains(text),
        (Type::Rich { holds }, Value::String(text)) => rich_text_problem(text, *holds).is_none(),
        (Type::Array { of }, Value::Array(items)) => items.iter().all(|item| matches_type(item, of, types)),
        (Type::Named { name }, Value::Object(object)) => types.get(name).is_some_and(|members| {
            object.keys().all(|key| members.contains_key(key))
                && members.iter().all(|(key, member)| object.get(key).map_or(member.optional, |value| matches_type(value, &member.kind, types)))
        }),
        _ => false,
    }
}

pub fn print_type(kind: &Type) -> String {
    match kind {
        Type::String => "string".into(),
        Type::Number => "number".into(),
        Type::Boolean => "boolean".into(),
        Type::Union { values } => values.iter().map(|value| print_string(value)).collect::<Vec<_>>().join(" | "),
        Type::Named { name } => name.clone(),
        Type::Array { of } => format!("{}[]", print_type(of)),
        Type::Rich { holds } => holds.type_name().into(),
    }
}

/// A prop as it is written in `props`.
pub fn print_prop(Prop { name, kind, optional, default }: &Prop) -> String {
    let default = match default {
        None => String::new(),
        Some(Literal::Text(text)) => format!(" = {}", print_string(text)),
        Some(Literal::Number(number)) => format!(" = {}", print_number(*number)),
        Some(Literal::Flag(flag)) => format!(" = {flag}"),
    };
    format!("{name}{}: {}{default}", if *optional { "?" } else { "" }, print_type(kind))
}

fn print_string(value: &str) -> String {
    if value.contains('\'') { format!("\"{value}\"") } else { format!("'{value}'") }
}

fn built_in(name: &str) -> Option<Type> {
    Some(match name {
        "string" => Type::String,
        "number" => Type::Number,
        "boolean" => Type::Boolean,
        "RichText" => Type::Rich { holds: RichKind::Rich },
        "RichBlocks" => Type::Rich { holds: RichKind::Blocks },
        _ => return None,
    })
}

/// Scanner shared by `props` and `types.ts`, which use the same type syntax.
struct Scanner<'a> {
    source: &'a str,
    code: &'static str,
    /// After the last token taken, or at the next one after `done`.
    position: usize,
    line_break: bool,
}

impl<'a> Scanner<'a> {
    fn new(source: &'a str, code: &'static str) -> Self {
        Self { source, code, position: 0, line_break: false }
    }

    fn fail<T>(&self, message: impl Into<String>) -> Result<T, FormatError> {
        let at = utf16_len(&self.source[..self.position]);
        Err(FormatError::new(self.code, message, Some(Span { start: at, end: at })))
    }

    fn rest(&self) -> &'a str {
        &self.source[self.position..]
    }

    fn done(&mut self) -> bool {
        self.skip();
        self.rest().is_empty()
    }

    /// Whether a line break came before the next token.
    fn saw_line_break(&mut self) -> bool {
        self.skip();
        self.line_break
    }

    fn peek(&mut self, token: &str) -> bool {
        self.skip();
        self.rest().starts_with(token)
    }

    fn take(&mut self, token: &str) -> bool {
        let found = self.peek(token);
        if found {
            self.advance(token.len());
        }
        found
    }

    fn expect(&mut self, token: &str) -> Result<(), FormatError> {
        if self.take(token) { Ok(()) } else { self.fail(format!("Expected \"{token}\".")) }
    }

    fn identifier(&mut self, expected: &str) -> Result<&'a str, FormatError> {
        self.skip();
        let rest = self.rest();
        if !rest.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') {
            return self.fail(format!("Expected {expected}."));
        }
        let length = run(rest, |c| c.is_ascii_alphanumeric() || c == '_');
        self.advance(length);
        Ok(&rest[..length])
    }

    fn kind(&mut self) -> Result<Type, FormatError> {
        self.take("|");
        if let Some(first) = self.string() {
            let mut values = vec![first.to_owned()];
            let mut is_repeated = false;
            while self.take("|") {
                let Some(value) = self.string() else { return self.fail("A union only holds strings.") };
                is_repeated |= values.iter().any(|other| other == value);
                values.push(value.into());
            }
            return if is_repeated { self.fail("A union value is repeated.") } else { Ok(Type::Union { values }) };
        }
        let name = self.identifier("a type")?;
        let mut kind = built_in(name).unwrap_or_else(|| Type::Named { name: name.into() });
        while self.take("[") {
            self.expect("]")?;
            kind = Type::Array { of: Box::new(kind) };
        }
        Ok(kind)
    }

    fn literal(&mut self) -> Result<Literal, FormatError> {
        if let Some(text) = self.string() {
            return Ok(Literal::Text(text.into()));
        }
        let rest = self.rest();
        let length = number_length(rest);
        if length > 0 {
            self.advance(length);
            return Ok(Literal::Number(rest[..length].parse().unwrap_or(f64::NAN)));
        }
        for (word, value) in [("true", true), ("false", false)] {
            let after = rest.strip_prefix(word);
            if after.is_some_and(|after| !after.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')) {
                self.advance(word.len());
                return Ok(Literal::Flag(value));
            }
        }
        self.fail("Expected a string, a number, true or false.")
    }

    fn string(&mut self) -> Option<&'a str> {
        self.skip();
        let rest = self.rest();
        let quote = rest.chars().next().filter(|c| matches!(c, '\'' | '"'))?;
        let length = run(&rest[1..], |c| c != quote && !matches!(c, '\\' | '\r' | '\n'));
        rest[1 + length..].starts_with(quote).then_some(())?;
        self.advance(length + 2);
        Some(&rest[1..=length])
    }

    fn advance(&mut self, length: usize) {
        self.position += length;
        self.line_break = false;
    }

    /// Spaces and comments.
    fn skip(&mut self) {
        loop {
            let rest = self.rest();
            let length = if rest.starts_with("//") {
                run(rest, |c| c != '\r' && c != '\n')
            } else if let Some(comment) = rest.strip_prefix("/*") {
                comment.find("*/").map_or(0, |end| end + 4)
            } else {
                run(rest, is_space)
            };
            if length == 0 {
                return;
            }
            self.line_break |= rest[..length].contains(['\r', '\n']);
            self.position += length;
        }
    }
}

/// Length of a number such as `-1.5` at the start of a text; 0 if there is none.
pub(crate) fn number_length(text: &str) -> usize {
    let digits = |from: usize| run(&text[from..], |c| c.is_ascii_digit());
    let sign = usize::from(text.starts_with('-'));
    let whole = digits(sign);
    if whole == 0 {
        return 0;
    }
    let end = sign + whole;
    let decimals = if text[end..].starts_with('.') { digits(end + 1) } else { 0 };
    if decimals > 0 { end + 1 + decimals } else { end }
}
