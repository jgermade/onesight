//! A jq79 component file for each component.

use std::collections::HashSet;

use onesight_core::ast::VOID_ELEMENTS;
use onesight_core::css::{scope_css, selectors_matching};
use onesight_core::diagnostics::FormatError;
use onesight_core::expression::NewMemory;
use onesight_core::model::{
    AttributeText, CompiledProject, ComponentModel, ModelArgument, ModelAttribute, ModelElement, ModelHandler, ModelInstance, ModelLink, ModelNode, ModelValue,
    ResolvedPath, pascal_case, print_access, print_list, print_resolved, print_rich_text,
};
use onesight_core::rich_text::RichKind;
use onesight_core::semantics::DEFAULT_SLOT;
use onesight_core::text::{is_space, trim};
use onesight_core::types::Literal;

use crate::ExportResult;
use crate::code::{
    self, RICH_IS_OF_ITS_ELEMENT, elements, escape_attribute, escape_quoted, escape_text, is_inline, only_tag, pad, print_attributes, print_plain, scope_mark,
    static_classes,
};

/// Repeats several nodes, which jq79 can only do with one element or component.
const GROUP: &str = "Group";
/// The same in a drawing, where the content of a component would be HTML and not be drawn.
const DRAWN_GROUP: &str = "g";

/// Attributes that are boolean in the format but not in jq79, which would write "true".
const PLAIN_IN_JQ79: &str = "hidden";

/// Props that jq79 reads as directives when they are written on a component.
const DIRECTIVES: [&str; 16] =
    ["value", "checked", "selected", "text", "html", "class", "if", "elseif", "else", "each", "key", "window", "with", "props", "model", "slot"];

/// Where the HTML parser of the browser accepts only certain elements and `<template>`, and moves out the rest.
const STRICT_PARENTS: [&str; 8] = ["table", "thead", "tbody", "tfoot", "tr", "colgroup", "select", "optgroup"];
/// Elements that it drops anywhere but there or directly in a `<template>`.
const TABLE_PARTS: [&str; 9] = ["caption", "colgroup", "col", "thead", "tbody", "tfoot", "tr", "td", "th"];

pub fn export(project: &CompiledProject) -> Result<ExportResult, FormatError> {
    let mut result = ExportResult::default();
    result.files.insert("tokens.css".into(), project.tokens.clone());
    code::add_away(&mut result, project);
    code::add_chart(&mut result, project);
    code::add_mask(&mut result, project);
    let all_elements = project.components.values().flat_map(|model| elements(&model.root));
    let dom_events: HashSet<&str> = all_elements.flat_map(|element| element.handlers.iter().map(|handler| handler.on.as_str())).collect();
    for (name, model) in &project.components {
        let mut printer = Printer {
            component: name,
            project,
            dom_events: &dom_events,
            uses_group: false,
            uses_drawn_group: false,
            uses_template: false,
            is_in_drawing: false,
        };
        result.files.insert(format!("{name}/{name}.html"), print_component(model, &mut printer)?);
        if printer.uses_template {
            result
                .warnings
                .push(format!("{name}: a slot, a component or a list of several elements in a table or a <select> needs a version of jq79 later than 0.9.2."));
        }
        if printer.uses_drawn_group {
            result.warnings.push(format!("{name}: in jq79, a list of several elements in an <svg> has a <g> around each repetition."));
        }
        if model.rich.contains(&RichKind::Blocks) {
            result.warnings.push(format!("{name}: jq79 leaves out the definition lists (<dl>) of a RichBlocks."));
        }
        result.warnings.extend(position_warnings(model)?);
    }
    Ok(result)
}

fn print_component(model: &ComponentModel, printer: &mut Printer) -> Result<String, FormatError> {
    let markup = printer.node(&model.root, 0, Around::default(), &[]);
    let print_prop = |prop: &onesight_core::types::Prop| match &prop.default {
        Some(value) => format!("{} = {}", prop.name, print_literal(value)),
        None => prop.name.clone(),
    };
    let props: Vec<String> = model.props.iter().map(print_prop).collect();
    let instances = code::instances(model);
    let imports = instances.iter().map(|name| format!("  const {} = await import('../{name}/{name}.html')\n", pascal_case(name)));
    let imports: String = imports.collect();
    let imports = if code::hears_away(model) { format!("  await import('../away')\n{imports}") } else { imports };
    let imports =
        if code::has_chart(model) { format!("  const {{ {} }} = await import('../chart')\n{imports}", code::chart_functions(model)) } else { imports };
    let signature = if props.is_empty() { ":setup".into() } else { format!(":setup=\"{{ {} }}\"", props.join(", ")) };
    let mask = code::mask_functions(model);
    let imports = match mask.as_str() {
        "" => imports,
        "watchMask" => format!("  await import('../mask')\n{imports}"),
        names => format!("  const {{ {names} }} = await import('../mask')\n{imports}"),
    };
    let memory = model.remembers.iter().map(|memory| {
        let start = memory.default.as_ref().map(code::print_literal).unwrap_or_default();
        format!("  let {} = {}\n", memory.name, start.replace("</", "<\\/"))
    });
    let imports = imports + &memory.collect::<String>();
    let css = scope_css(&model.css, &model.name, &model.rich)?;
    let mut parts = vec![
        format!("<!-- Generated from {}.html. Do not edit. -->", model.name),
        format!("<script {signature}>{}{imports}</script>", if imports.is_empty() { "" } else { "\n" }),
        markup,
    ];
    if printer.uses_group {
        parts.push(format!("<template name=\"{GROUP}\"><slot></slot></template>"));
    }
    if !trim(&css).is_empty() {
        parts.push(format!("<style>\n{}\n</style>", trim(&css)));
    }
    Ok(parts.join("\n\n") + "\n")
}

struct Printer<'a> {
    component: &'a str,
    project: &'a CompiledProject,
    /// The events that some element of the project listens to.
    dom_events: &'a HashSet<&'a str>,
    uses_group: bool,
    uses_drawn_group: bool,
    /// Whether it has a `<template>` that jq79 0.9.2 does not render.
    uses_template: bool,
    is_in_drawing: bool,
}

/// What is around a node.
#[derive(Clone, Copy, Default)]
struct Around<'a> {
    /// The one of the `if` around the node.
    condition: Option<&'a str>,
    parent: Option<&'a str>,
}

impl<'a> Around<'a> {
    fn parent(name: &'a str) -> Self {
        Self { condition: None, parent: Some(name) }
    }
}

impl Printer<'_> {
    /// `extra` has the directives of the `each` around the node.
    fn node(&mut self, node: &ModelNode, indent: usize, around: Around, extra: &[String]) -> String {
        let Around { condition, parent } = around;
        let mut directives = extra.to_vec();
        directives.extend(condition.map(|condition| format!(":if=\"{condition}\"")));
        match node {
            ModelNode::Text { value, .. } => match condition {
                None => print_text(value),
                Some(condition) => format!("{{{{ {condition} ? {} : '' }}}}", print_string(value)),
            },
            ModelNode::Expression { path, .. } => {
                let value = print_access(path);
                match condition {
                    None => format!("{{{{ {value} }}}}"),
                    Some(condition) => format!("{{{{ {condition} ? {value} : '' }}}}"),
                }
            }
            ModelNode::Rich { .. } => unreachable!("{RICH_IS_OF_ITS_ELEMENT}"),
            ModelNode::If { condition: own, children, .. } => {
                let own = print_resolved(own);
                let both = condition.map_or(own.clone(), |condition| format!("{condition} && {own}"));
                self.children(children, indent, Around { condition: Some(&both), parent })
            }
            ModelNode::Each { variable, list, key, children, chart, .. } => {
                self.each((variable, print_list(list, chart.as_deref()).0, key), children, indent, around)
            }
            ModelNode::Slot { slot, children, .. } => {
                let name = if slot == DEFAULT_SLOT { "slot".into() } else { format!("slot.{}", kebab_case(slot)) };
                let (tag, mut attributes) = self.tag(name, children, parent);
                attributes.extend(directives);
                self.block(&format!("<{tag}{}>", print_attributes(&attributes, indent)), children, &format!("</{tag}>"), indent, "slot")
            }
            ModelNode::Instance(node) => self.instance(node, indent, directives, parent),
            ModelNode::Element(node) => self.element(node, indent, &directives),
        }
    }

    fn each(&mut self, (variable, list, key): (&str, String, &ResolvedPath), children: &[ModelNode], indent: usize, around: Around) -> String {
        let list = around.condition.map_or(list.clone(), |condition| format!("{condition} ? {list} : []"));
        if children.iter().all(|child| matches!(child, ModelNode::Text { .. } | ModelNode::Expression { .. })) {
            let parts = children.iter().map(|child| match child {
                ModelNode::Expression { path, .. } => format!("${{{} ?? ''}}", print_access(path)),
                ModelNode::Text { value, .. } => {
                    let code = value.replace('\\', "\\\\").replace('`', "\\`").replace("${", "\\${");
                    escape_text(&code.replace("{{", "{\\{").replace("}}", "}\\}"))
                }
                _ => String::new(),
            });
            return format!("{{{{ ({list} ?? []).map(({variable}) => `{}`).join('') }}}}", parts.collect::<String>());
        }
        let directives = [format!(":each=\"{variable} in {list}\""), format!(":key=\"{}\"", print_access(key))];
        if let Some(only) = only_tag(children) {
            return self.node(only, indent, Around { condition: None, ..around }, &directives);
        }
        let attributes = print_attributes(&directives, indent);
        if is_in_table(children, around.parent) {
            self.uses_template = true;
            return self.block(&format!("<template{attributes}>"), children, "</template>", indent, "slot");
        }
        if self.is_in_drawing {
            self.uses_drawn_group = true;
            return self.block(&format!("<{DRAWN_GROUP}{attributes}>"), children, &format!("</{DRAWN_GROUP}>"), indent, DRAWN_GROUP);
        }
        self.uses_group = true;
        self.block(&format!("<{GROUP}{attributes}>"), children, &format!("</{GROUP}>"), indent, GROUP)
    }

    fn element(&mut self, node: &ModelElement, indent: usize, directives: &[String]) -> String {
        let name = node.name.as_str();
        let is_content = |attribute: &ModelAttribute| name == "textarea" && attribute.name == "value" && matches!(attribute.value, ModelValue::Static { .. });
        let mut attributes = directives.to_vec();
        attributes.extend(node.attributes.iter().filter(|attribute| !is_content(attribute)).map(|attribute| print_attribute(node, attribute)));
        attributes.extend(node.link.as_ref().and_then(ModelLink::code).map(|code| format!(":href=\"{code}\"")));
        attributes.extend(node.handlers.iter().map(|handler| {
            let on = if handler.on == "submit" { "submit.prevent" } else { &handler.on };
            print_handler(handler, on, |what| code::out_of_mask(node, what, format!("$event.currentTarget.{what}")))
        }));
        attributes.extend(code::away_mark(node));
        attributes.push(scope_mark(self.component, node));
        if let Some(rich) = node.rich_text() {
            attributes.push(format!(":html=\"{}\"", print_rich_text(rich)));
            return format!("<{name}{}></{name}>", print_attributes(&attributes, indent));
        }
        let open = format!("<{name}{}>", print_attributes(&attributes, indent));
        if VOID_ELEMENTS.contains(&name) {
            return open;
        }
        if let Some(ModelAttribute { value: ModelValue::Static { value: AttributeText::Text(text) }, .. }) = node.attributes.iter().find(|a| is_content(a)) {
            return format!("{open}{}</{name}>", escape_text(text));
        }
        let starts_with_break = matches!(node.children.first(), Some(ModelNode::Text { value, .. }) if value.starts_with('\n'));
        let lead = if name == "pre" && starts_with_break { "\n" } else { "" };
        let was_in_drawing = self.is_in_drawing;
        self.is_in_drawing = name == "svg" || (was_in_drawing && name != "foreignObject");
        let printed = self.block(&format!("{open}{lead}"), &node.children, &format!("</{name}>"), indent, name);
        self.is_in_drawing = was_in_drawing;
        printed
    }

    fn instance(&mut self, node: &ModelInstance, indent: usize, directives: Vec<String>, parent: Option<&str>) -> String {
        let content = node.fills.iter().find(|fill| fill.slot == DEFAULT_SLOT).map_or(&[][..], |fill| &fill.children);
        let (tag, mut attributes) = self.tag(pascal_case(&node.component), content, parent);
        attributes.extend(directives);
        let mut spread: Vec<String> = Vec::new();
        for prop in &node.props {
            let name = &prop.name;
            let code = match &prop.value {
                ModelValue::Expression { condition } => print_resolved(condition),
                ModelValue::Static { value } => print_literal(value),
            };
            if DIRECTIVES.contains(&name.as_str()) {
                spread.push(format!("{name}: {code}"));
            } else if let ModelValue::Static { value: Literal::Text(text) } = &prop.value {
                attributes.push(format!("{}=\"{}\"", kebab_case(name), escape_attribute(text)));
            } else {
                attributes.push(format!(":{}=\"{code}\"", kebab_case(name)));
            }
        }
        if !spread.is_empty() {
            attributes.push(format!(":props=\"{{ {} }}\"", spread.join(", ")));
        }
        // An event of a component also goes up through the DOM, where it could be taken for a native one.
        let events = &self.project.components[&node.component].events;
        for handler in &node.handlers {
            // The DOM turns a missing value into null.
            let is_optional = matches!(events.get(&handler.on), Some(Some(member)) if member.optional);
            let detail = if is_optional { "$event.detail ?? undefined" } else { "$event.detail" };
            attributes.push(print_handler(handler, &format!("{}.stop", kebab_case(&handler.on)), |_| detail.into()));
        }
        for event in events.keys() {
            if self.dom_events.contains(event.as_str()) && !node.handlers.iter().any(|handler| handler.on == *event) {
                attributes.push(format!("@{}.stop=\"null\"", kebab_case(event)));
            }
        }

        let open = format!("<{tag}{}>", print_attributes(&attributes, indent));
        let parts = node.fills.iter().map(|fill| {
            if fill.slot == DEFAULT_SLOT {
                return self.children(&fill.children, indent + 1, Around::parent("slot"));
            }
            self.block(&format!("<template :slot.{}>", kebab_case(&fill.slot)), &fill.children, "</template>", indent + 1, "slot")
        });
        format!("{open}{}</{tag}>", parts.collect::<String>())
    }

    /// Something with content. Spaces reach the page as written, so line breaks go inside the tags.
    fn block(&mut self, open: &str, children: &[ModelNode], close: &str, indent: usize, parent: &str) -> String {
        if children.is_empty() {
            return format!("{open}{close}");
        }
        let is_inline = is_inline(children) || open.ends_with('\n');
        let content = self.children(children, if is_inline { indent } else { indent + 1 }, Around::parent(parent));
        if is_inline || !content.starts_with('<') || !content.ends_with('>') {
            return format!("{open}{content}{close}");
        }
        format!("{}{}{close}", break_tag(open, indent + 1), break_tag(&content, indent))
    }

    fn children(&mut self, nodes: &[ModelNode], indent: usize, around: Around) -> String {
        let is_inline = is_inline(nodes);
        let lines = nodes.iter().enumerate().map(|(index, node)| {
            let line = self.node(node, indent, around, &[]);
            if !is_inline && index + 1 < nodes.len() && line.ends_with('>') { break_tag(&line, indent) } else { line }
        });
        lines.collect()
    }

    /// The tag of a slot or a component, or the `<template>` that stands for it in a table.
    fn tag(&mut self, name: String, content: &[ModelNode], parent: Option<&str>) -> (String, Vec<String>) {
        if !is_in_table(content, parent) {
            return (name, Vec::new());
        }
        self.uses_template = true;
        ("template".into(), vec![format!("is=\"{name}\"")])
    }
}

/// Whether something without an element of its own, with this content, is part of a table or a `<select>`.
fn is_in_table(content: &[ModelNode], parent: Option<&str>) -> bool {
    parent.is_some_and(|parent| STRICT_PARENTS.contains(&parent)) || has_table_parts(content)
}

fn has_table_parts(nodes: &[ModelNode]) -> bool {
    nodes.iter().any(|node| match node {
        ModelNode::Element(element) => TABLE_PARTS.contains(&element.name.as_str()),
        ModelNode::If { children, .. } | ModelNode::Each { children, .. } | ModelNode::Slot { children, .. } => has_table_parts(children),
        _ => false,
    })
}

/// Selectors that depend on what is around the root element, which in jq79 is always alone in a box.
fn position_warnings(model: &ComponentModel) -> Result<Vec<String>, FormatError> {
    let ModelNode::Element(root) = &model.root else { return Ok(Vec::new()) };
    let selectors = selectors_matching(&model.css, &root.name, &static_classes(root))?;
    let warn = |selector| format!("{}: \"{selector}\" depends on what is next to the component, which in jq79 has a box of its own.", model.name);
    Ok(selectors.into_iter().filter(|selector| depends_on_position(selector)).map(warn).collect())
}

/// `a + b`, `a ~ b` or `:first-child` and similar, in a selector without other combinators.
fn depends_on_position(selector: &str) -> bool {
    let is_separator = |c: char| is_space(c) || matches!(c, '>' | '+' | '~');
    let first = selector.split(is_separator).next().unwrap_or_default();
    if ["first", "last", "only", "nth"].iter().any(|word| first.contains(&format!(":{word}-"))) {
        return true;
    }
    let before = selector.trim_end_matches(|c| !is_separator(c));
    let siblings = before.trim_end_matches(is_space).strip_suffix(['+', '~']).map(|rest| rest.trim_end_matches(is_space));
    before.len() < selector.len() && siblings.is_some_and(|rest| !rest.is_empty() && !rest.contains(|c| is_space(c) || c == '>'))
}

fn print_attribute(element: &ModelElement, ModelAttribute { name, value }: &ModelAttribute) -> String {
    match value {
        ModelValue::Static { value: AttributeText::Present } => name.clone(),
        ModelValue::Static { value: AttributeText::Text(text) } => format!("{name}=\"{}\"", escape_attribute(text)),
        ModelValue::Expression { condition } if name == PLAIN_IN_JQ79 => format!(":{name}=\"{} ? '' : null\"", print_resolved(condition)),
        ModelValue::Expression { condition } => format!(":{name}=\"{}\"", code::in_mask(element, name, print_resolved(condition))),
    }
}

/// `source` is where the value of the event is.
fn print_handler(ModelHandler { emit, argument, changes, .. }: &ModelHandler, on: &str, source: impl Fn(&str) -> String) -> String {
    let value = match argument {
        None => String::new(),
        Some(ModelArgument::Path { path }) => format!(", {}", print_access(path)),
        Some(ModelArgument::Value) => format!(", {}", source("value")),
        Some(ModelArgument::Checked) => format!(", {}", source("checked")),
    };
    let told = emit.iter().map(|emit| format!("$emit('{}'{value})", kebab_case(emit)));
    let changed = changes.iter().map(|change| {
        let value = match &change.to {
            NewMemory::Static { value } => print_literal(value),
            _ => code::print_new_value(change, &source),
        };
        format!("{} = {value}", change.name)
    });
    format!("@{on}=\"{}\"", told.chain(changed).collect::<Vec<_>>().join("; "))
}

/// `pageChange` → `page-change`: HTML does not keep the case of names.
fn kebab_case(name: &str) -> String {
    let mut result = String::new();
    for c in name.chars() {
        if c.is_ascii_uppercase() {
            result.push('-');
        }
        result.push(c.to_ascii_lowercase());
    }
    result
}

/// As `break_inside`, but here `/>` is not the end of a tag.
fn break_tag(code: &str, indent: usize) -> String {
    let code = code.strip_suffix('>').unwrap_or(code);
    format!("{}\n{}>", code.trim_end_matches(is_space), pad(indent))
}

fn print_literal(value: &Literal) -> String {
    match value {
        Literal::Text(text) => print_string(text),
        _ => print_plain(value),
    }
}

/// A string of an expression inside an attribute or between double braces.
fn print_string(value: &str) -> String {
    let code = escape_quoted(value).replace('\n', "\\n").replace('\r', "\\r").replace("}}", "}\\}").replace("{{", "{\\{");
    format!("'{}'", escape_attribute(&code).replace('<', "&lt;"))
}

fn print_text(value: &str) -> String {
    value.split("{{").map(escape_text).collect::<Vec<_>>().join("{{ '{\\{' }}")
}
