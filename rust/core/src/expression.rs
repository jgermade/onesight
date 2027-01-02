use serde::{Deserialize, Serialize};

use crate::text::{is_space, trim};
use crate::types::{Literal, parse_literal};

/// Names from the outside in. It always has at least one.
pub type Path = Vec<String>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Condition {
    pub negated: bool,
    pub path: Path,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum EventArgument {
    Path { path: Path },
    Value,
    Checked,
}

/// What a component remembers from then on.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum NewMemory {
    /// What it was not, for a yes or no.
    Opposite,
    Static {
        value: Literal,
    },
    Value,
    Checked,
}

/// `isOpen = false`.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Change {
    pub name: String,
    pub to: NewMemory,
}

/// What is done when something happens: it is told outside, or the component remembers something else, or both.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Handler {
    pub changes: Vec<Change>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub argument: Option<EventArgument>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Loop {
    pub variable: String,
    pub path: Path,
}

/// A name of JavaScript, without `$`.
pub(crate) fn is_identifier(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

pub fn is_camel_case(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_lowercase()) && name.bytes().all(|b| b.is_ascii_alphanumeric())
}

pub fn parse_path(source: &str) -> Option<Path> {
    let names: Vec<&str> = trim(source).split('.').collect();
    names.iter().all(|name| is_identifier(name)).then(|| names.into_iter().map(String::from).collect())
}

pub fn parse_condition(source: &str) -> Option<Condition> {
    let text = trim(source);
    let positive = text.strip_prefix('!');
    Some(Condition { negated: positive.is_some(), path: parse_path(positive.unwrap_or(text))? })
}

pub fn parse_loop(source: &str) -> Option<Loop> {
    let words: Vec<&str> = source.split(is_space).filter(|word| !word.is_empty()).collect();
    let [variable, "of", path] = words[..] else { return None };
    is_camel_case(variable).then_some(())?;
    Some(Loop { variable: variable.into(), path: parse_path(path)? })
}

/// `isOpen = false; select(user.id)`: what changes, and then one event at most.
pub fn parse_handler(source: &str) -> Option<Handler> {
    let parts = split_parts(source);
    let (last, before) = parts.split_last()?;
    let mut changes: Vec<Change> = before.iter().map(|part| parse_change(part)).collect::<Option<_>>()?;
    let (event, argument) = match parse_change(last) {
        Some(change) => {
            changes.push(change);
            (None, None)
        }
        None => {
            let (event, argument) = parse_event(last)?;
            (Some(event), argument)
        }
    };
    Some(Handler { changes, event, argument })
}

/// What is between semicolons, which can also be in a text.
fn split_parts(source: &str) -> Vec<&str> {
    let mut quote = None;
    source
        .split(|c: char| {
            match quote {
                Some(open) if open == c => quote = None,
                None if matches!(c, '\'' | '"') => quote = Some(c),
                _ => {}
            }
            c == ';' && quote.is_none()
        })
        .collect()
}

fn parse_change(source: &str) -> Option<Change> {
    let (name, to) = source.split_once('=')?;
    let (name, to) = (trim(name), trim(to));
    if !is_camel_case(name) {
        return None;
    }
    let to = match to {
        "$value" => NewMemory::Value,
        "$checked" => NewMemory::Checked,
        _ if to.strip_prefix('!').is_some_and(|other| trim(other) == name) => NewMemory::Opposite,
        _ => NewMemory::Static { value: parse_literal(to)? },
    };
    Some(Change { name: name.into(), to })
}

fn parse_event(source: &str) -> Option<(String, Option<EventArgument>)> {
    let (event, rest) = trim(source).split_once('(')?;
    let argument = rest.strip_suffix(')')?;
    if !is_camel_case(event) || argument.contains(['(', ')']) {
        return None;
    }
    let argument = match trim(argument) {
        "" => None,
        "$value" => Some(EventArgument::Value),
        "$checked" => Some(EventArgument::Checked),
        path => Some(EventArgument::Path { path: parse_path(path)? }),
    };
    Some((event.into(), argument))
}

pub fn print_path(path: &[String]) -> String {
    path.join(".")
}

pub fn print_condition(condition: &Condition) -> String {
    format!("{}{}", if condition.negated { "!" } else { "" }, print_path(&condition.path))
}
