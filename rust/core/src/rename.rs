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
    ComponentSource { html: uses(&source.html), css: rename_value(&source.css, from, to), fixtures: uses(&source.fixtures) }
}

/// Whether a component uses another one, also in the slots of its examples.
pub fn uses_component(source: &ComponentSource, name: &str) -> bool {
    let tag = format!("<{name}");
    [&source.html, &source.fixtures].iter().any(|text| {
        text.match_indices(&tag).any(|(at, _)| {
            let after = &text[at + tag.len()..];
            ends_tag(after)
        })
    })
}

/// Gives another name to a component in the files of one: its own, or one that uses it.
pub fn rename_component_in(source: &ComponentSource, from: &str, to: &str) -> ComponentSource {
    let tags = |text: &str| replace_where(text, from, to, |before, after| (before.ends_with('<') || before.ends_with("</")) && ends_tag(after));
    let html = replace_where(&tags(&source.html), from, to, is_declaration);
    ComponentSource { html, css: source.css.clone(), fixtures: tags(&source.fixtures) }
}

/// Whether a name is the value of `component` or `view` in a `<template>`.
fn is_declaration(before: &str, after: &str) -> bool {
    let quote = before.chars().next_back().filter(|c| matches!(c, '"' | '\''));
    let after = quote.map_or(Some(after), |quote| after.strip_prefix(quote));
    let before = quote.map_or(before, |_| &before[..before.len() - 1]);
    let (Some(after), Some(before)) = (after, ["component=", "view="].iter().find_map(|name| before.strip_suffix(name))) else { return false };
    let Some(tag) = before.rfind("<template").map(|at| &before[at + "<template".len()..]) else { return false };
    after.starts_with(|c: char| is_space(c) || c == '>') && !tag.contains('>') && tag.ends_with(|c: char| !is_name(c)) && run(tag, is_name) == 0
}
