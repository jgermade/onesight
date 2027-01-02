use crate::project::ComponentSource;
use crate::text::{is_name, is_space, run};

pub use crate::css::drop_value;

/// Replaces a text where a test of what is before and after it passes.
fn replace_where(text: &str, from: &str, to: &str, test: impl Fn(&str, &str) -> bool) -> String {
    let mut result = String::with_capacity(text.len());
    let mut end = 0;
    for (at, _) in text.match_indices(from) {
        let after = at + from.len();
        if test(&text[..at], &text[after..]) {
            result.push_str(&text[end..at]);
            result.push_str(to);
            end = after;
        }
    }
    result + &text[end..]
}

fn ends_name(after: &str) -> bool {
    !after.starts_with(is_name)
}

/// What can follow the name of a tag.
fn ends_tag(after: &str) -> bool {
    after.starts_with(|c: char| is_space(c) || c == '/' || c == '>')
}

/// Gives another name to a custom property in a stylesheet, where it gets its value and where it is used.
pub fn rename_value(css: &str, from: &str, to: &str) -> String {
    // `--color` is not in `--color-text`, nor in `btn--color`.
    replace_where(css, from, to, |before, after| !before.ends_with(is_name) && ends_name(after))
}

/// The same in a component. In its markup, `var()` can be in an attribute of an image.
pub fn rename_value_in(source: &ComponentSource, from: &str, to: &str) -> ComponentSource {
    let uses = |text: &str| replace_where(text, from, to, |before, after| before.trim_end_matches(is_space).ends_with("var(") && ends_name(after));
    ComponentSource { html: uses(&source.html), css: rename_value(&source.css, from, to), fixtures: uses(&source.fixtures), code: source.code.clone() }
}

/// Whether a component has links to views, which only the views of one app can answer.
pub fn has_links(html: &str) -> bool {
    ["view=", "state="].iter().any(|name| html.match_indices(name).any(|(at, _)| is_in_tag(&html[..at], "<a")))
}

/// Whether a component uses another one, or goes to it if it is a view, also in the slots of its examples.
pub fn uses_component(source: &ComponentSource, name: &str) -> bool {
    let tag = format!("<{name}");
    let has_link = source.html.match_indices(name).any(|(at, _)| is_link(&source.html[..at], &source.html[at + name.len()..]));
    has_link
        || [&source.html, &source.fixtures].iter().any(|text| {
            text.match_indices(&tag).any(|(at, _)| {
                let after = &text[at + tag.len()..];
                ends_tag(after)
            })
        })
}

/// Gives another name to a component in the files of one: its own, or one that uses it.
pub fn rename_component_in(source: &ComponentSource, from: &str, to: &str) -> ComponentSource {
    let tags = |text: &str| replace_where(text, from, to, |before, after| (before.ends_with('<') || before.ends_with("</")) && ends_tag(after));
    let html = replace_where(&tags(&source.html), from, to, |before, after| is_declaration(before, after) || is_link(before, after));
    let code = rename_types_in(&source.code, from, to);
    ComponentSource { html, css: source.css.clone(), fixtures: tags(&source.fixtures), code }
}

/// The code of a view imports its types, from a file with its name.
pub(crate) fn rename_types_in(code: &str, from: &str, to: &str) -> String {
    replace_where(code, from, to, |before, after| (before.ends_with("'./") || before.ends_with("\"./")) && after.starts_with(".types"))
}

/// Whether a name is the value of `component` or `view` in a `<template>`.
fn is_declaration(before: &str, after: &str) -> bool {
    is_value_of(before, after, "component=", "<template") || is_value_of(before, after, "view=", "<template")
}

/// Whether a name is the value of `view` in an `<a>`.
fn is_link(before: &str, after: &str) -> bool {
    is_value_of(before, after, "view=", "<a")
}

fn is_value_of(before: &str, after: &str, attribute: &str, tag: &str) -> bool {
    let quote = before.chars().next_back().filter(|c| matches!(c, '"' | '\''));
    let after = quote.map_or(Some(after), |quote| after.strip_prefix(quote));
    let before = quote.map_or(before, |_| &before[..before.len() - 1]);
    let (Some(after), Some(before)) = (after, before.strip_suffix(attribute)) else { return false };
    after.starts_with(|c: char| is_space(c) || c == '>') && is_in_tag(before, tag)
}

/// Whether a text ends where an attribute of a tag starts.
fn is_in_tag(before: &str, tag: &str) -> bool {
    let Some(inside) = before.rfind(tag).map(|at| &before[at + tag.len()..]) else { return false };
    !inside.contains('>') && inside.ends_with(|c: char| !is_name(c)) && run(inside, is_name) == 0
}
