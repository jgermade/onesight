use crate::ast::{Attribute, AttributeValue, ElementNode};
use crate::diagnostics::FormatError;
use crate::expression::{Condition, Loop, Path, is_camel_case, parse_condition, parse_loop, parse_path};

/// What an element means in the format. Exporters switch on this.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Meaning {
    Element,
    Instance,
    /// The component, or the view, of the file.
    Component,
    If(Condition),
    Each {
        each: Loop,
        key: Path,
    },
    Fill(String),
    /// `DEFAULT_SLOT` when the element has no name.
    Slot(String),
    /// A drawing of some data.
    Chart(ChartKind),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChartKind {
    Line,
    Area,
    Bars,
    Ring,
}

impl ChartKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Line => "line",
            Self::Area => "area",
            Self::Bars => "bars",
            Self::Ring => "ring",
        }
    }
}

/// The attributes of a `<chart>` that are not of its `<svg>`.
/// How a field shows its value while it is written, and the name that it has in the page.
pub const MASK: &str = "mask";
pub const MASK_IN_PAGE: &str = "data-onesight-mask";

pub const CHART_ATTRIBUTES: [&str; 8] = ["kind", "values", "of", "stacked", "min", "max", "labels", "ticks"];

pub const DEFAULT_SLOT: &str = "default";

const TEMPLATE_FORMS: [&[&str]; 6] = [&["component", "props", "remembers"], &["view", "props"], &["state", "props"], &["if"], &["each", "key"], &["slot"]];

/// Fails when a `<template>` or `<slot>` is malformed.
pub fn meaning_of(element: &ElementNode) -> Result<Meaning, FormatError> {
    if element.name == "slot" {
        allow_only(element, &["name"])?;
        let name = element.attribute("name").map(slot_name).transpose()?;
        return Ok(Meaning::Slot(name.unwrap_or_else(|| DEFAULT_SLOT.into())));
    }
    if element.name == "chart" {
        let Some(attribute) = element.attribute("kind") else {
            return Err(FormatError::new("invalid-chart", "A <chart> needs a \"kind\": line, area, bars or ring.", element.span));
        };
        return Ok(Meaning::Chart(match static_value(attribute)? {
            "line" => ChartKind::Line,
            "area" => ChartKind::Area,
            "bars" => ChartKind::Bars,
            "ring" => ChartKind::Ring,
            _ => return Err(invalid(attribute, "line, area, bars or ring")),
        }));
    }
    if element.name != "template" {
        return Ok(if element.name.contains('-') { Meaning::Instance } else { Meaning::Element });
    }

    let mut forms = TEMPLATE_FORMS.iter().filter_map(|form| Some((form, element.attribute(form[0])?)));
    let (Some((form, main)), None) = (forms.next(), forms.next()) else {
        let message = "A <template> needs exactly one of: component, view, state, if, each, slot.";
        return Err(FormatError::new("invalid-template", message, element.span));
    };
    allow_only(element, form)?;
    match form[0] {
        "component" | "view" | "state" => Ok(Meaning::Component),
        "slot" => Ok(Meaning::Fill(slot_name(main)?)),
        "if" => {
            let condition = parse_condition(static_value(main)?);
            Ok(Meaning::If(condition.ok_or_else(|| invalid(main, "a property path, optionally negated"))?))
        }
        _ => {
            let each = parse_loop(static_value(main)?).ok_or_else(|| invalid(main, "written as \"item of path\""))?;
            let Some(attribute) = element.attribute("key") else {
                return Err(FormatError::new("missing-key", "A list needs a key.", element.span));
            };
            let key = parse_path(static_value(attribute)?).filter(|key| key[0] == each.variable);
            let key = key.ok_or_else(|| invalid(attribute, &format!("a path that starts with \"{}\"", each.variable)))?;
            Ok(Meaning::Each { each, key })
        }
    }
}

/// The text of an attribute that takes no `{expression}`.
pub fn static_value(attribute: &Attribute) -> Result<&str, FormatError> {
    match &attribute.value {
        AttributeValue::Bare => Ok(""),
        AttributeValue::Static { value } => Ok(value),
        AttributeValue::Expression { .. } => {
            Err(FormatError::new("unexpected-expression", format!("\"{}\" is written without braces.", attribute.name), attribute.span))
        }
    }
}

fn slot_name(attribute: &Attribute) -> Result<String, FormatError> {
    let name = static_value(attribute)?;
    if !is_camel_case(name) {
        return Err(invalid(attribute, "a camelCase name"));
    }
    if name == DEFAULT_SLOT {
        return Err(FormatError::new("reserved-name", "The default slot has no name attribute.", attribute.span));
    }
    Ok(name.into())
}

fn allow_only(element: &ElementNode, names: &[&str]) -> Result<(), FormatError> {
    match element.attributes.iter().find(|attribute| !names.contains(&attribute.name.as_str())) {
        Some(extra) => {
            let message = format!("\"{}\" is not allowed on this <{}>.", extra.name, element.name);
            Err(FormatError::new("unexpected-attribute", message, extra.span))
        }
        None => Ok(()),
    }
}

fn invalid(attribute: &Attribute, expected: &str) -> FormatError {
    FormatError::new("invalid-attribute", format!("\"{}\" must be {expected}.", attribute.name), attribute.span)
}
