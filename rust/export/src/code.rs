//! What several exporters print in the same way.

use std::collections::{BTreeSet, HashSet};

use onesight_core::css::{scope_attribute, scope_css};
use onesight_core::diagnostics::FormatError;
use onesight_core::expression::{Change, NewMemory};
use onesight_core::json::print_number;
use onesight_core::model::{
    AttributeText, ChartDraws, CompiledProject, ComponentModel, ModelAttribute, ModelElement, ModelHandler, ModelLink, ModelNode, ModelValue, named_types,
    pascal_case, print_resolved, walk_model,
};
use onesight_core::semantics::DEFAULT_SLOT;
use onesight_core::text::{is_space, utf16_len};
use onesight_core::types::{Literal, Member, Type, print_type};

use crate::ExportResult;

pub const WIDTH: usize = 100;

pub const RICH_IS_OF_ITS_ELEMENT: &str = "a rich text is printed with its element";

pub fn pad(indent: usize) -> String {
    "  ".repeat(indent)
}

/// The files that do not depend on the components.
pub fn shared_files(project: &CompiledProject) -> ExportResult {
    let files = [("types.ts".to_owned(), project.types.clone()), ("tokens.css".to_owned(), project.tokens.clone())];
    let mut result = ExportResult { files: files.into(), warnings: Vec::new() };
    add_away(&mut result, project);
    add_chart(&mut result, project);
    add_mask(&mut result, project);
    result
}

/// What draws the charts, if there is any.
pub fn add_chart(result: &mut ExportResult, project: &CompiledProject) {
    if project.components.values().any(has_chart) {
        result.files.insert("chart.ts".into(), include_str!("chart.ts").into());
    }
}

pub fn has_chart(model: &ComponentModel) -> bool {
    let mut found = false;
    walk_model(std::slice::from_ref(&model.root), &mut |node| found |= matches!(node, ModelNode::Each { chart: Some(_), .. }));
    found
}

/// The functions of `chart.ts` that a component calls.
pub fn chart_functions(model: &ComponentModel) -> String {
    let mut found = BTreeSet::new();
    walk_model(std::slice::from_ref(&model.root), &mut |node| {
        if let ModelNode::Each { chart: Some(chart), .. } = node {
            found.insert(match chart.draws {
                ChartDraws::Shapes => "drawChart",
                ChartDraws::Labels => "drawLabels",
                ChartDraws::Ticks => "drawTicks",
            });
        }
    });
    found.into_iter().collect::<Vec<_>>().join(", ")
}

pub fn import_chart(model: &ComponentModel) -> String {
    format!("import {{ {} }} from '../chart'", chart_functions(model))
}

/// What the masks of the fields need, if there is any.
pub fn add_mask(result: &mut ExportResult, project: &CompiledProject) {
    if project.components.values().any(|model| !mask_functions(model).is_empty()) {
        result.files.insert("mask.ts".into(), include_str!("mask.ts").into());
    }
}

/// The functions of `mask.ts` that a component calls. With a mask there is at least one, which also brings what arranges the field.
pub fn mask_functions(model: &ComponentModel) -> String {
    let fields: Vec<&ModelElement> = elements(&model.root).into_iter().filter(|element| element.mask().is_some()).collect();
    let shows = |element: &ModelElement| {
        element.attributes.iter().any(|ModelAttribute { name, value }| name == "value" && matches!(value, ModelValue::Expression { .. }))
    };
    let tells = |element: &ModelElement| {
        element.handlers.iter().any(|handler| {
            handler.argument == Some(onesight_core::model::ModelArgument::Value) || handler.changes.iter().any(|change| change.to == NewMemory::Value)
        })
    };
    let found = [(fields.iter().copied().any(shows), "masked"), (fields.iter().copied().any(tells), "unmasked")];
    let found: Vec<&str> = found.into_iter().filter(|(is_used, _)| *is_used).map(|(_, name)| name).collect();
    // One that nothing uses still has to arrange what is written.
    if found.is_empty() && !fields.is_empty() { "watchMask".into() } else { found.join(", ") }
}

pub fn import_mask(model: &ComponentModel) -> Option<String> {
    match mask_functions(model).as_str() {
        "" => None,
        "watchMask" => Some("import '../mask'".into()),
        names => Some(format!("import {{ {names} }} from '../mask'")),
    }
}

/// The value of a field, as it is shown.
pub fn in_mask(element: &ModelElement, name: &str, code: String) -> String {
    match element.mask() {
        Some(mask) if name == "value" => format!("masked({code}, '{mask}')"),
        _ => code,
    }
}

/// The value of a field, as it is told.
pub fn out_of_mask(element: &ModelElement, property: &str, code: String) -> String {
    if property == "value" && element.mask().is_some() { format!("unmasked({code})") } else { code }
}

/// What tells `escape` and `outside`, if something hears them.
pub fn add_away(result: &mut ExportResult, project: &CompiledProject) {
    if project.components.values().any(hears_away) {
        result.files.insert("away.ts".into(), include_str!("away.ts").into());
    }
}

/// Events that no browser has: `away.ts` tells them to the elements with this mark.
pub fn is_away(event: &str) -> bool {
    matches!(event, "escape" | "outside")
}

pub fn hears_away(model: &ComponentModel) -> bool {
    elements(&model.root).iter().any(|element| away_mark(element).is_some())
}

pub fn away_mark(element: &ModelElement) -> Option<String> {
    let heard: Vec<&str> = element.handlers.iter().map(|handler| handler.on.as_str()).filter(|on| is_away(on)).collect();
    (!heard.is_empty()).then(|| format!("data-onesight-hears=\"{}\"", heard.join(" ")))
}

pub fn scoped_css(model: &ComponentModel) -> Result<String, FormatError> {
    let css = scope_css(&model.css, &model.name, &model.rich)?;
    Ok(format!("/* Generated from {}.css. Do not edit. */\n{css}", model.name))
}

/// The attribute that the scoped CSS looks for.
pub fn scope_mark(component: &str, node: &ModelElement) -> String {
    format!("{}=\"{}\"", scope_attribute(component), node.scope_value())
}

/// Attributes in the line of the tag, or one in each line when they do not fit.
pub fn print_attributes(attributes: &[String], indent: usize) -> String {
    if attributes.is_empty() {
        return String::new();
    }
    let line = format!(" {}", attributes.join(" "));
    if utf16_len(&line) + indent * 2 <= WIDTH { line } else { print_attribute_lines(attributes, indent) }
}

pub fn print_attribute_lines(attributes: &[String], indent: usize) -> String {
    let lines: String = attributes.iter().map(|attribute| format!("\n{}{attribute}", pad(indent + 1))).collect();
    format!("{lines}\n{}", pad(indent))
}

/// The components that a component uses, in order.
pub fn instances(model: &ComponentModel) -> BTreeSet<&str> {
    let mut names = BTreeSet::new();
    walk_model(std::slice::from_ref(&model.root), &mut |node| {
        if let ModelNode::Instance(instance) = node {
            names.insert(instance.component.as_str());
        }
    });
    names
}

/// Every element of a component, from its root.
pub fn elements(root: &ModelNode) -> Vec<&ModelElement> {
    let mut found = Vec::new();
    walk_model(std::slice::from_ref(root), &mut |node| {
        if let ModelNode::Element(element) = node {
            found.push(element);
        }
    });
    found
}

/// Classes that an element always has.
pub fn static_classes(element: &ModelElement) -> Vec<&str> {
    match element.attributes.iter().find(|attribute| attribute.name == "class").map(|attribute| &attribute.value) {
        Some(ModelValue::Static { value: AttributeText::Text(text) }) => text.split(is_space).collect(),
        _ => Vec::new(),
    }
}

/// Names of a module that the shared types cannot have there.
pub struct Names(HashSet<String>);

impl Names {
    pub fn new(own: &[&str], instances: &BTreeSet<&str>) -> Self {
        Self(own.iter().map(|name| (*name).to_owned()).chain(instances.iter().map(|name| pascal_case(name))).collect())
    }

    fn alias(&self, name: &str) -> String {
        if self.0.contains(name) { format!("{name}Type") } else { name.into() }
    }

    pub fn print_type(&self, kind: &Type) -> String {
        match kind {
            Type::Array { of } => format!("{}[]", self.print_type(of)),
            Type::Named { .. } | Type::Rich { .. } => self.alias(&print_type(kind)),
            _ => print_type(kind),
        }
    }

    /// The line that imports the shared types, if there is any.
    pub fn import_types<'a>(&self, kinds: impl IntoIterator<Item = &'a Type>) -> Option<String> {
        let import = |name: String| {
            let alias = self.alias(&name);
            if alias == name { name } else { format!("{name} as {alias}") }
        };
        let names: Vec<String> = named_types(kinds).into_iter().map(import).collect();
        (!names.is_empty()).then(|| format!("import type {{ {} }} from '../types'", names.join(", ")))
    }

    /// The parameter of an event.
    pub fn print_value(&self, argument: Option<&Member>) -> String {
        argument
            .map_or_else(String::new, |Member { kind, optional }| format!("value: {}{}", self.print_type(kind), if *optional { " | undefined" } else { "" }))
    }

    /// The members of the props of a component, as an interface has them.
    pub fn print_props(&self, model: &ComponentModel) -> Vec<String> {
        let print = |prop: &onesight_core::types::Prop| {
            let mark = if prop.optional || prop.default.is_some() { "?" } else { "" };
            format!("  {}{mark}: {}", prop.name, self.print_type(&prop.kind))
        };
        model.props.iter().map(print).collect()
    }
}

/// What a handler does, as code: one call alone, or several in a block.
pub fn print_calls(calls: &[String]) -> String {
    match calls {
        [only] => only.clone(),
        _ => format!("{{ {} }}", calls.join("; ")),
    }
}

/// Whether a handler needs what the event carries: the value of its field, or what a component tells.
pub fn takes_value(handler: &ModelHandler) -> bool {
    use onesight_core::model::ModelArgument;
    matches!(handler.argument, Some(ModelArgument::Value | ModelArgument::Checked))
        || handler.changes.iter().any(|change| matches!(change.to, NewMemory::Value | NewMemory::Checked))
}

/// The value that something remembered takes, as code. `given` is what the event carries.
pub fn print_new_value(Change { name, to }: &Change, given: impl Fn(&str) -> String) -> String {
    match to {
        NewMemory::Opposite => format!("!{name}"),
        NewMemory::Static { value } => print_literal(value),
        NewMemory::Value => given("value"),
        NewMemory::Checked => given("checked"),
    }
}

/// The types of the props and of the events.
pub fn all_types(model: &ComponentModel) -> impl Iterator<Item = &Type> {
    model.props.iter().map(|prop| &prop.kind).chain(model.events.values().flatten().map(|member| &member.kind))
}

/// Names of the props, with their defaults, to take them from an object.
pub fn prop_names(model: &ComponentModel) -> Vec<String> {
    let print = |prop: &onesight_core::types::Prop| match &prop.default {
        Some(value) => format!("{} = {}", prop.name, print_literal(value)),
        None => prop.name.clone(),
    };
    model.props.iter().map(print).collect()
}

/// `{ a, b }`, or a name in each line when it is longer than `width`.
pub fn print_pattern(names: &[String], width: usize) -> String {
    let line = format!("{{ {} }}", names.join(", "));
    if utf16_len(&line) <= width {
        return line;
    }
    let lines: String = names.iter().map(|name| format!("  {name},\n")).collect();
    format!("{{\n{lines}}}")
}

pub fn print_literal(value: &Literal) -> String {
    match value {
        Literal::Text(text) => format!("'{}'", escape_quoted(text)),
        _ => print_plain(value),
    }
}

/// A number or a boolean, and a text as it is.
pub fn print_plain(value: &Literal) -> String {
    match value {
        Literal::Text(text) => text.clone(),
        Literal::Number(number) => print_number(*number),
        Literal::Flag(flag) => flag.to_string(),
    }
}

/// For a text between single quotes.
pub fn escape_quoted(text: &str) -> String {
    text.replace('\\', "\\\\").replace('\'', "\\'")
}

pub fn escape_attribute(value: &str) -> String {
    value.replace('&', "&amp;").replace('"', "&quot;")
}

pub fn escape_text(value: &str) -> String {
    value.replace('&', "&amp;").replace('<', "&lt;").replace('\u{a0}', "&nbsp;")
}

/// `select` → `onSelect`.
pub fn handler_name(event: &str) -> String {
    format!("on{}{}", event[..1].to_ascii_uppercase(), &event[1..])
}

/// The prop that takes the content of a slot, where slots are props.
pub fn slot_prop(slot: &str) -> &str {
    if slot == DEFAULT_SLOT { "children" } else { slot }
}

/// Whether something is part of a line of text, where a line break would be a space.
pub fn is_inline(nodes: &[ModelNode]) -> bool {
    nodes.iter().any(|node| matches!(node, ModelNode::Text { .. } | ModelNode::Expression { .. }))
}

/// The only node, when it is an element or a component.
pub fn only_tag(nodes: &[ModelNode]) -> Option<&ModelNode> {
    match nodes {
        [node @ (ModelNode::Element(_) | ModelNode::Instance(_))] => Some(node),
        _ => None,
    }
}

/// Puts a line break where it is not content: before the end of the last tag, or inside the braces.
pub fn break_inside(code: &str, indent: usize) -> String {
    let (start, end) = code.split_at(code.len() - if code.ends_with("/>") { 2 } else { 1 });
    format!("{}\n{}{end}", start.trim_end_matches(is_space), pad(indent))
}

/// What a link to a view says of it in an application, as `'team', { id: person.id }`.
pub fn print_target(link: &ModelLink) -> String {
    let value = |value: &ModelValue<Literal>| match value {
        ModelValue::Expression { condition } => print_resolved(condition),
        ModelValue::Static { value } => print_literal(value),
    };
    let params: Vec<String> = link.params.iter().map(|param| format!("{}: {}", param.name, value(&param.value))).collect();
    if params.is_empty() { format!("'{}'", link.view) } else { format!("'{}', {{ {} }}", link.view, params.join(", ")) }
}

/// The attributes of a link to a view, in React and Svelte. An event of the design on it would take the place of the one that goes there, so they go together.
pub fn print_link(link: &ModelLink, click: Option<&str>) -> String {
    let target = print_target(link);
    match click.and_then(|code| code.split_once("={")).and_then(|(_, code)| code.strip_suffix('}')) {
        Some(heard) => format!("{{...also(linkTo({target}), {heard})}}"),
        None => format!("{{...linkTo({target})}}"),
    }
}

/// What a component imports of the links that it has: whether there is any, and one that does something else too.
pub fn link_helpers(model: &ComponentModel) -> (bool, bool) {
    let links = elements(&model.root).into_iter().filter(|element| element.link.is_some());
    links.fold((false, false), |(_, is_heard), element| (true, is_heard || element.handlers.iter().any(|handler| handler.on == "click")))
}
