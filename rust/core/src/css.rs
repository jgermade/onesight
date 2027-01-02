use indexmap::IndexMap;
use serde::Serialize;

use crate::diagnostics::FormatError;
use crate::rich_text::RichKind;
use crate::stylesheet::{Block, CssNode, Kind, Stylesheet, split_selectors, walk_mut, walk_rules, walk_rules_mut};
use crate::text::{collapse, is_name, is_space, run, trim};

mod bundle;
mod selector;
pub use bundle::{CssFile, CssReader, bundle_css};
use selector::{Part, PartKind, parse_selectors};

/// Attribute that marks the elements a component writes.
pub fn scope_attribute(component: &str) -> String {
    format!("data-c-{}", scope_name(component))
}

/// A state has the name of its app before its own, and an attribute cannot have a slash. No name has two hyphens together.
fn scope_name(component: &str) -> String {
    component.replace('/', "--")
}

pub(crate) fn parse_css(css: &str) -> Result<Stylesheet, FormatError> {
    Stylesheet::parse(css).map_err(|error| invalid_css(format!("{} (line {}).", error.reason, error.line)))
}

fn invalid_css(message: impl Into<String>) -> FormatError {
    FormatError::new("invalid-css", message, None)
}

/// Fails when the CSS cannot be parsed.
pub fn check_css(css: &str) -> Result<(), FormatError> {
    let sheet = parse_css(css)?;
    let mut problem = Ok(());
    walk_rules(&sheet.root.nodes, &mut |selector| {
        if problem.is_ok() {
            problem = parse_selectors(selector).and_then(|selectors| {
                let is_chart = |part: &Part| part.kind == PartKind::Tag && part.name == "chart";
                let has_chart = selectors.iter().flatten().any(is_chart);
                if has_chart { Err("A <chart> is an <svg> in the page: give it a class, or write \"svg\".".into()) } else { Ok(()) }
            });
        }
    });
    problem.map_err(invalid_css)
}

/// The parts after the last combinator.
fn last_compound(selector: &[Part]) -> &[Part] {
    let start = selector.iter().rposition(|part| part.kind == PartKind::Combinator).map_or(0, |at| at + 1);
    &selector[start..]
}

/// The kinds that may have the tag of a compound.
fn kinds_for(compound: &[Part], rich: &[RichKind]) -> Vec<RichKind> {
    let has = |kind: &RichKind| compound.iter().any(|part| part.kind == PartKind::Tag && kind.has_tag(&part.name));
    rich.iter().copied().filter(has).collect()
}

fn inside_of(component: &str, kinds: &[RichKind]) -> String {
    let attribute = scope_attribute(component);
    kinds.iter().map(|kind| format!("[{attribute}='{}'] *", kind.as_str())).collect::<Vec<_>>().join(", ")
}

/// Where a mark goes in a compound: pseudo-classes and pseudo-elements stay after it.
fn anchor(compound: &[Part]) -> Option<usize> {
    let plain = compound.iter().rfind(|part| !matches!(part.kind, PartKind::Pseudo | PartKind::Comment));
    plain.map(|part| part.end).or_else(|| compound.first().map(|part| part.start))
}

/// Limits every rule to the elements that carry the scope attribute, and gives `@keyframes` a
/// name of their own. Only the last compound of a selector is marked, as Vue does: `.list li`
/// becomes `.list li[data-c-user-list]`.
///
/// The tags of a rich text carry no attribute. A rule for one of them also reaches those inside
/// an element whose attribute says that it holds one, of the kinds in `rich`.
pub fn scope_css(css: &str, component: &str, rich: &[RichKind]) -> Result<String, FormatError> {
    let attribute = scope_attribute(component);
    let mut sheet = parse_css(css)?;
    let mut keyframes = Vec::new();
    walk_mut(&mut sheet.root.nodes, &mut |node| {
        if node.is_keyframes()
            && let Kind::AtRule { params, .. } = &mut node.kind
        {
            keyframes.push(params.get().to_owned());
            params.set(&format!("{}-{}", params.get(), scope_name(component)));
        }
    });
    walk_mut(&mut sheet.root.nodes, &mut |node| {
        if let Kind::Declaration { property, value, .. } = &mut node.kind
            && matches!(property.to_ascii_lowercase().trim_start_matches("-webkit-"), "animation" | "animation-name")
        {
            value.set(&rename_words(value.get(), &keyframes, component));
        }
    });

    let mut problem = Ok(());
    walk_rules_mut(&mut sheet.root.nodes, &mut |selector| match parse_selectors(selector.get()) {
        Err(error) => problem = Err(invalid_css(error)),
        Ok(selectors) => {
            let mut marked = selector.get().to_owned();
            for parts in selectors.iter().rev() {
                let compound = last_compound(parts);
                let Some(at) = anchor(compound) else { continue };
                let kinds = kinds_for(compound, rich);
                let mark = if kinds.is_empty() { format!("[{attribute}]") } else { format!(":is([{attribute}], {})", inside_of(component, &kinds)) };
                marked.insert_str(at, &mark);
            }
            selector.set(&marked);
        }
    });
    problem.map(|()| sheet.to_string())
}

/// Adds the name of the component to the words of a value that name an animation.
fn rename_words(value: &str, keyframes: &[String], component: &str) -> String {
    let mut result = String::new();
    let mut rest = value;
    while let Some(start) = rest.find(|c: char| is_name(c) && !c.is_ascii_digit()) {
        let length = run(&rest[start..], is_name);
        let (before, word) = rest[..start + length].split_at(start);
        result.push_str(before);
        result.push_str(word);
        if keyframes.iter().any(|name| name == word) {
            result.push('-');
            result.push_str(component);
        }
        rest = &rest[start + length..];
    }
    result + rest
}

/// For frameworks that scope the CSS on their own: each rule for a tag of a rich text gets
/// another selector for the ones inside it, in the form that `wrap` gives.
pub fn extend_to_rich_text(css: &str, component: &str, rich: &[RichKind], wrap: impl Fn(&str) -> String) -> Result<String, FormatError> {
    let mut sheet = parse_css(css)?;
    let mut problem = Ok(());
    walk_rules_mut(&mut sheet.root.nodes, &mut |selector| match parse_selectors(selector.get()) {
        Err(error) => problem = Err(invalid_css(error)),
        Ok(selectors) => {
            let text = selector.get();
            let mut all = vec![text.to_owned()];
            for parts in &selectors {
                let compound = last_compound(parts);
                let kinds = kinds_for(compound, rich);
                let (false, Some(at), [first, .., last] | [first @ last]) = (kinds.is_empty(), anchor(compound), &parts[..]) else { continue };
                let inside = inside_of(component, &kinds);
                all.push(wrap(&format!("{}:is({inside}){}", &text[first.start..at], &text[at..last.end])));
            }
            if all.len() > 1 {
                selector.set(&all.join(", "));
            }
        }
    });
    problem.map(|()| sheet.to_string())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct StyleRule {
    pub selector: String,
    /// Query of the `@media` rule that contains it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media: Option<String>,
    pub declarations: IndexMap<String, String>,
}

/// The rules that `set_style` can change, in order. Of two equal ones, the last.
pub fn style_rules(css: &str) -> Result<Vec<StyleRule>, FormatError> {
    let mut rules: IndexMap<(Option<String>, String), StyleRule> = IndexMap::new();
    let mut add = |node: &CssNode, media: Option<String>| {
        let Some(selector) = node.selector().map(collapse) else { return };
        let mut declarations = IndexMap::new();
        for node in node.nodes() {
            if let Kind::Declaration { property, value, important, .. } = &node.kind {
                declarations.insert(property.clone(), format!("{}{}", value.get(), if *important { " !important" } else { "" }));
            }
        }
        let key = (media.clone(), selector.clone());
        rules.shift_remove(&key);
        rules.insert(key, StyleRule { selector, media, declarations });
    };
    for node in &parse_css(css)?.root.nodes {
        add(node, None);
        if let Some(("media", params)) = node.as_at_rule() {
            node.nodes().iter().for_each(|inner| add(inner, Some(collapse(params))));
        }
    }
    Ok(rules.into_values().collect())
}

/// Selectors that may match an element, judging by its tag and classes alone.
pub fn selectors_matching(css: &str, tag: &str, classes: &[&str]) -> Result<Vec<String>, FormatError> {
    let sheet = parse_css(css)?;
    let mut found = Vec::new();
    let mut problem = Ok(());
    walk_rules(&sheet.root.nodes, &mut |text| match parse_selectors(text) {
        Err(error) => problem = Err(invalid_css(error)),
        Ok(selectors) => {
            for parts in selectors {
                let matches = last_compound(&parts).iter().all(|part| match part.kind {
                    PartKind::Tag => part.name == tag,
                    PartKind::Class => classes.contains(&part.name.as_str()),
                    kind => kind != PartKind::Id,
                });
                if let (true, [first, .., last] | [first @ last]) = (matches, &parts[..]) {
                    found.push(text[first.start..last.end].to_owned());
                }
            }
        }
    });
    problem.map(|()| found)
}

/// The widest viewport, in pixels, of a query that only has an upper limit.
pub fn width_limit(media: &str) -> Option<f64> {
    let query = trim(trim(media).strip_prefix('(')?.strip_suffix(')')?);
    let (rest, less) = if let Some(rest) = query.strip_prefix("max-width") {
        (trim(rest).strip_prefix(':')?, 0.0)
    } else {
        let rest = trim(query.strip_prefix("width")?).strip_prefix('<')?;
        rest.strip_prefix('=').map_or((rest, 1.0), |rest| (rest, 0.0))
    };
    let number = trim(rest).strip_suffix("px")?;
    let is_number = !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit() || b == b'.');
    Some(number.parse::<f64>().ok().filter(|_| is_number)? - less)
}

/// A custom property of the whole document: a color, a space, a font of the design system.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DesignValue {
    /// With its hyphens: `--color-accent`.
    pub name: String,
    pub value: String,
}

/// Whether a rule gives values to the whole document, and not only to a theme or a width.
fn is_for_document(node: &CssNode) -> bool {
    node.selector().is_some_and(|selector| split_selectors(selector).iter().any(|selector| matches!(*selector, ":root" | "html")))
}

/// Name and value, if a node is a custom property.
fn custom_property(node: &CssNode) -> Option<(&str, &str)> {
    node.as_declaration().filter(|(name, _)| name.starts_with("--"))
}

fn values_of(sheet: &Stylesheet) -> Vec<DesignValue> {
    let nodes = sheet.root.nodes.iter().filter(|node| is_for_document(node)).flat_map(CssNode::nodes);
    let values: IndexMap<&str, &str> = nodes.filter_map(custom_property).collect();
    values.into_iter().map(|(name, value)| DesignValue { name: name.into(), value: value.into() }).collect()
}

/// The values that a stylesheet gives to the whole document, in order. Of two equal names, the last.
pub fn design_values(css: &str) -> Result<Vec<DesignValue>, FormatError> {
    parse_css(css).map(|sheet| values_of(&sheet))
}

/// Gives a value to the whole document, or takes it away with `None`, and leaves the rest of the
/// text as it is. A new one goes after the others whose name starts the same.
pub fn set_design_value(css: &str, name: &str, value: Option<&str>) -> Result<String, FormatError> {
    let is_valid = name.strip_prefix("--").is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && rest.chars().all(is_name));
    if !is_valid {
        let message = format!("\"{name}\" is not a name for a value: it starts with two hyphens and a letter, as --color-accent.");
        return Err(FormatError::new("invalid-value-name", message, None));
    }
    let text = value.map(trim);
    if text == Some("") {
        return Err(FormatError::new("empty-value", format!("\"{name}\" needs a value."), None));
    }
    let mut sheet = parse_css(css)?;
    let is_own = |node: &CssNode| node.as_declaration().is_some_and(|(property, _)| property == name);
    let Some(text) = text else {
        for at in (0..sheet.root.nodes.len()).rev() {
            let node = &mut sheet.root.nodes[at];
            if !is_for_document(node) {
                continue;
            }
            let Some(Block { nodes, .. }) = &mut node.block else { continue };
            let count = nodes.len();
            nodes.retain(|node| !is_own(node));
            if nodes.is_empty() && count > 0 {
                sheet.remove(at);
            }
        }
        return Ok(sheet.to_string());
    };

    let family = &name[..name[2..].find('-').map_or(name.len(), |end| end + 2)];
    let is_near =
        |node: &CssNode| custom_property(node).is_some_and(|(name, _)| name.strip_prefix(family).is_some_and(|rest| rest.is_empty() || rest.starts_with('-')));
    let mut rules: Vec<&mut Block> = sheet.root.nodes.iter_mut().filter(|node| is_for_document(node)).filter_map(|node| node.block.as_mut()).collect();
    if let Some(own) = rules.iter_mut().rev().find_map(|rule| rule.nodes.iter_mut().rfind(|node| is_own(node))) {
        if let Kind::Declaration { value, .. } = &mut own.kind {
            value.set(text);
        }
    } else {
        let find = |test: &dyn Fn(&CssNode) -> bool| rules.iter().enumerate().rev().find_map(|(rule, block)| Some((rule, block.nodes.iter().rposition(test)?)));
        let mut added = CssNode::declaration(name, text, false);
        if let Some((rule, near)) = find(&is_near).or_else(|| find(&|node| custom_property(node).is_some())) {
            // Each one in its line, also after another one with a blank line before it.
            added.before = Some(rules[rule].nodes[near].before.as_deref().map_or("\n  ".into(), one_line_break));
            rules[rule].insert(near + 1, added, near);
        } else if let Some(rule) = rules.last_mut() {
            rule.append(added);
        } else {
            let break_after = if css.is_empty() || css.ends_with('\n') { "" } else { "\n" };
            let blank = if css.is_empty() { "" } else { "\n" };
            return Ok(format!("{css}{break_after}{blank}:root {{\n  {name}: {text};\n}}\n"));
        }
    }
    let result = sheet.to_string();
    // A value such as `red; }` breaks the text, or changes what the rest means.
    let written = Stylesheet::parse(&result).is_ok_and(|sheet| values_of(&sheet).iter().any(|found| found.name == name && found.value == text));
    if written { Ok(result) } else { Err(FormatError::new("invalid-value", format!("\"{text}\" is not a value."), None)) }
}

/// Spaces with only the last of their line breaks.
fn one_line_break(spaces: &str) -> String {
    match spaces.rfind('\n') {
        Some(at) if spaces[..at].chars().all(is_space) => spaces[at..].into(),
        _ => spaces.into(),
    }
}

/// How many times a stylesheet uses a custom property.
pub fn count_uses(css: &str, name: &str) -> usize {
    let uses = css.match_indices("var(").filter(|(at, _)| {
        let rest = css[at + 4..].trim_start_matches(is_space);
        rest[..run(rest, is_name)] == *name
    });
    uses.count()
}

/// Whether a value would take its declaration alone: `true` if nothing else is read from it.
pub(crate) fn is_one_declaration(property: &str, value: &str) -> Result<bool, crate::stylesheet::CssError> {
    let sheet = Stylesheet::parse(&format!("a{{{property}:{value}}}"))?;
    let [node] = &sheet.root.nodes[..] else { return Ok(false) };
    let [inner] = node.nodes() else { return Ok(false) };
    Ok(node.selector().is_some() && inner.as_declaration().is_some_and(|(name, _)| name == property) && !trim(value).is_empty())
}

/// Takes away every value that a stylesheet gives to a custom property, also for a theme or a width.
pub fn drop_value(css: &str, name: &str) -> Result<String, FormatError> {
    let mut sheet = Stylesheet::parse(css).map_err(|error| invalid_css(error.to_string()))?;
    let is_registered = |node: &CssNode| node.as_at_rule().is_some_and(|(rule, params)| rule == "property" && trim(params) == name);
    let is_own = |node: &CssNode| is_registered(node) || node.as_declaration().is_some_and(|(property, _)| property == name);
    /// Returns whether a node has to go: it is one of those, or it had nothing else.
    fn clean(node: &mut CssNode, is_own: &impl Fn(&CssNode) -> bool) -> bool {
        if is_own(node) {
            return true;
        }
        let Some(block) = &mut node.block else { return false };
        let count = block.nodes.len();
        block.nodes.retain_mut(|node| !clean(node, is_own));
        count > 0 && block.nodes.is_empty()
    }
    let mut at = 0;
    while at < sheet.root.nodes.len() {
        if clean(&mut sheet.root.nodes[at], &is_own) {
            sheet.remove(at);
        } else {
            at += 1;
        }
    }
    Ok(sheet.to_string())
}
