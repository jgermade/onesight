use serde::{Deserialize, Serialize};

use crate::text::{is_space, trim};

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

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Handler {
    pub event: String,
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

pub fn parse_handler(source: &str) -> Option<Handler> {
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
    Some(Handler { event: event.into(), argument })
}

pub fn print_path(path: &[String]) -> String {
    path.join(".")
}

pub fn print_condition(condition: &Condition) -> String {
    format!("{}{}", if condition.negated { "!" } else { "" }, print_path(&condition.path))
}
