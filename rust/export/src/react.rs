//! A React function component in TypeScript for each component.

mod names;

use std::collections::{HashMap, HashSet};

use onesight_core::ast::VOID_ELEMENTS;
use onesight_core::diagnostics::FormatError;
use onesight_core::expression::NewMemory;
use onesight_core::json::quote;
use onesight_core::model::{
    AttributeText, CompiledProject, ComponentModel, ModelArgument, ModelAttribute, ModelElement, ModelHandler, ModelInstance, ModelLink, ModelNode, ModelValue,
    pascal_case, print_access, print_list, print_resolved, print_rich_text, walk_model,
};
use onesight_core::semantics::DEFAULT_SLOT;
use onesight_core::text::run;
use onesight_core::types::Literal;

use self::names::{NUMERIC_ATTRIBUTES, attribute_name, event_name};
use crate::ExportResult;
use crate::code::{
    self, Names, RICH_IS_OF_ITS_ELEMENT, WIDTH, all_types, handler_name, link_helpers, only_tag, pad, print_attribute_lines, print_link, print_literal,
    print_pattern, print_plain, prop_names, scope_mark, scoped_css, shared_files, slot_prop,
};

/// In an application, a link goes to its view without leaving the page.
pub fn export(project: &CompiledProject, is_application: bool) -> Result<ExportResult, FormatError> {
    let mut result = shared_files(project);
    if result.files.contains_key("away.ts") {
        result.files.insert("hears.ts".into(), include_str!("react/hears.ts").into());
    }
    for (name, model) in &project.components {
        let mut printer = Printer { component: name, is_application, warnings: &mut result.warnings, uses_fragment: false, setters: setters_of(model) };
        let component = print_component(model, &mut printer);
        result.files.insert(format!("{name}/{name}.tsx"), component);
        result.files.insert(format!("{name}/{name}.css"), scoped_css(model)?);
    }
    Ok(result)
}

fn print_component(model: &ComponentModel, printer: &mut Printer) -> String {
    let name = pascal_case(&model.name);
    let instances = code::instances(model);
    let names = Names::new(&[&name, &format!("{name}Props"), "Fragment", "ReactNode"], &instances);
    let body = match &model.root {
        ModelNode::Element(root) => printer.element(root, 2, &[], false),
        root => printer.child(root, 2, false),
    };

    let mut members = names.print_props(model);
    let mut parameters = prop_names(model);
    for slot in &model.slots {
        members.push(format!("  {}?: ReactNode", slot_prop(slot)));
        parameters.push(slot_prop(slot).into());
    }
    for (event, argument) in &model.events {
        members.push(format!("  {}?: ({}) => void", handler_name(event), names.print_value(argument.as_ref())));
        parameters.push(handler_name(event));
    }

    let own = [(printer.uses_fragment, "Fragment"), (!model.remembers.is_empty(), "useState"), (!model.slots.is_empty(), "type ReactNode")];
    let own: Vec<&str> = own.into_iter().filter(|(is_used, _)| *is_used).map(|(_, name)| name).collect();
    let mut imports: Vec<String> = match own[..] {
        [] => Vec::new(),
        ["type ReactNode"] => vec!["import type { ReactNode } from 'react'".into()],
        _ => vec![format!("import {{ {} }} from 'react'", own.join(", "))],
    };
    imports.extend(names.import_types(all_types(model)));
    imports.extend(instances.iter().map(|name| format!("import {{ {} }} from '../{name}/{name}'", pascal_case(name))));
    let (has_links, is_heard) = if printer.is_application { link_helpers(model) } else { (false, false) };
    if has_links {
        imports.push(format!("import {{ {}useLinks }} from '../links'", if is_heard { "also, " } else { "" }));
    }
    if code::has_chart(model) {
        imports.push(code::import_chart(model));
    }
    imports.extend(code::import_mask(model));
    if code::hears_away(model) {
        imports.push("import { hears } from '../hears'".into());
    }
    imports.push(format!("import './{}.css'", model.name));

    let signature = if parameters.is_empty() { String::new() } else { format!("{}: {name}Props", print_pattern(&parameters, WIDTH - 40)) };
    let props = if members.is_empty() { String::new() } else { format!("export interface {name}Props {{\n{}\n}}\n\n", members.join("\n")) };
    let memory = model.remembers.iter().map(|one| {
        let start = one.default.as_ref().map(print_literal).unwrap_or_default();
        format!("  const [{}, {}] = useState<{}>({start})\n", one.name, printer.setters[&one.name], names.print_type(&one.kind))
    });
    let memory: String = memory.collect();
    format!(
        "// Generated from {}.html. Do not edit.\n{}\n\n{props}export function {name}({signature}) {{\n{}{memory}  return (\n    {body}\n  )\n}}\n",
        model.name,
        imports.join("\n"),
        if has_links { "  const linkTo = useLinks()\n" } else { "" }
    )
}

struct Printer<'a> {
    component: &'a str,
    is_application: bool,
    warnings: &'a mut Vec<String>,
    uses_fragment: bool,
    /// The function that changes each thing that the component remembers.
    setters: HashMap<String, String>,
}

/// `isOpen` → `setIsOpen`, unless the component has that name already.
fn setters_of(model: &ComponentModel) -> HashMap<String, String> {
    let mut taken: HashSet<String> = model.props.iter().chain(&model.remembers).map(|prop| prop.name.clone()).collect();
    taken.extend(model.slots.iter().cloned());
    walk_model(std::slice::from_ref(&model.root), &mut |node| {
        if let ModelNode::Each { variable, .. } = node {
            taken.insert(variable.clone());
        }
    });
    let setter = |name: &String| {
        let setter = format!("set{}{}", name[..1].to_ascii_uppercase(), &name[1..]);
        // No name of the format has an underscore.
        if taken.contains(&setter) { format!("{setter}_") } else { setter }
    };
    model.remembers.iter().map(|memory| (memory.name.clone(), setter(&memory.name))).collect()
}

impl Printer<'_> {
    /// What a handler does: it tells its event, and then the component remembers something else.
    fn calls(&self, handler: &ModelHandler, given: impl Fn(&str) -> String) -> Vec<String> {
        let value = match &handler.argument {
            None => String::new(),
            Some(ModelArgument::Path { path }) => print_access(path),
            Some(ModelArgument::Value) => given("value"),
            Some(ModelArgument::Checked) => given("checked"),
        };
        let told = handler.emit.iter().map(|emit| format!("{}?.({value})", handler_name(emit)));
        let changed = handler.changes.iter().map(|change| {
            // Two events at once see the same value, so the opposite is the one of what is there then.
            let value = if change.to == NewMemory::Opposite { "($now) => !$now".into() } else { code::print_new_value(change, &given) };
            format!("{}({value})", self.setters[&change.name])
        });
        told.chain(changed).collect()
    }

    fn element(&mut self, node: &ModelElement, indent: usize, extra: &[String], inline: bool) -> String {
        let mut attributes = extra.to_vec();
        let link = node.link.as_ref().filter(|_| self.is_application);
        let clicks: Vec<&ModelHandler> = node.handlers.iter().filter(|handler| link.is_some() && handler.on == "click").collect();
        if let Some(link) = link {
            let click = clicks.first().and_then(|handler| self.dom_handler(node, handler));
            // Before the others, so that the ones of the design go over it.
            attributes.push(print_link(link, click.as_deref()));
        }
        attributes
            .extend(node.attributes.iter().filter(|attribute| link.is_none() || attribute.name != "href").map(|attribute| print_attribute(node, attribute)));
        attributes.extend(node.link.as_ref().filter(|_| link.is_none()).and_then(ModelLink::code).map(|code| format!("href={{{code}}}")));
        attributes.extend(
            node.handlers
                .iter()
                .filter(|handler| (link.is_none() || handler.on != "click") && !code::is_away(&handler.on))
                .filter_map(|handler| self.dom_handler(node, handler)),
        );
        attributes.extend(self.hears(node));
        // React warns about a controlled field that nobody listens to.
        if needs_handler(node) {
            attributes.push("onChange={() => {}}".into());
        }
        attributes.push(scope_mark(self.component, node));
        let rich = node.rich_text();
        attributes.extend(rich.map(|path| format!("dangerouslySetInnerHTML={{{{ __html: {} }}}}", print_rich_text(path))));
        let is_closed = VOID_ELEMENTS.contains(&node.name.as_str()) || node.children.is_empty() || rich.is_some();
        self.tag(&node.name, &attributes, (!is_closed).then_some(&node.children), indent, inline || node.name == "pre")
    }

    /// A node as a child of a JSX element.
    fn child(&mut self, node: &ModelNode, indent: usize, inline: bool) -> String {
        match node {
            // JSX trims line breaks and decodes entities, so anything unusual goes in a string.
            ModelNode::Text { value, .. } if value.contains(['{', '}', '<', '>', '&', '\r', '\n', '\t', '\u{a0}']) => format!("{{{}}}", quote(value)),
            ModelNode::Text { value, .. } => value.clone(),
            ModelNode::Element(node) => self.element(node, indent, &[], inline),
            ModelNode::Instance(node) => self.instance(node, indent, &[], inline),
            _ => format!("{{{}}}", self.expression(node, indent, inline)),
        }
    }

    /// A node as a JavaScript expression.
    fn expression(&mut self, node: &ModelNode, indent: usize, inline: bool) -> String {
        match node {
            ModelNode::Expression { path, .. } => print_access(path),
            ModelNode::If { condition, children, .. } => {
                let content = wrap(self.value(children, indent + 1, inline, None), indent);
                format!("{} ? {content} : null", print_resolved(condition))
            }
            ModelNode::Each { variable, list, key, children, chart, .. } => {
                let (list, is_optional) = print_list(list, chart.as_deref());
                let missing = if is_optional { "?." } else { "." };
                let key = format!("key={{{}}}", print_access(key));
                let content = wrap(self.value(children, indent + 1, inline, Some(key)), indent);
                format!("{}{missing}map(({variable}) => {content})", list)
            }
            ModelNode::Slot { slot, children, .. } if children.is_empty() => slot_prop(slot).into(),
            ModelNode::Slot { slot, children, .. } => {
                format!("{} ?? {}", slot_prop(slot), wrap(self.value(children, indent + 1, inline, None), indent))
            }
            ModelNode::Rich { .. } => unreachable!("{RICH_IS_OF_ITS_ELEMENT}"),
            ModelNode::Text { .. } | ModelNode::Element(_) | ModelNode::Instance(_) => self.child(node, indent, inline),
        }
    }

    /// Nodes as one JSX value that is never null, so a filled slot never shows its fallback.
    fn value(&mut self, nodes: &[ModelNode], indent: usize, inline: bool, key: Option<String>) -> String {
        match only_tag(nodes) {
            Some(ModelNode::Element(only)) => self.element(only, indent, key.as_slice(), inline),
            Some(ModelNode::Instance(only)) => self.instance(only, indent, key.as_slice(), inline),
            _ => {
                self.uses_fragment |= key.is_some();
                self.tag(if key.is_some() { "Fragment" } else { "" }, key.as_slice(), Some(nodes), indent, inline)
            }
        }
    }

    fn instance(&mut self, node: &ModelInstance, indent: usize, extra: &[String], inline: bool) -> String {
        let mut attributes = extra.to_vec();
        attributes.extend(node.props.iter().map(|prop| match &prop.value {
            ModelValue::Expression { condition } => format!("{}={{{}}}", prop.name, print_resolved(condition)),
            ModelValue::Static { value: Literal::Text(text) } => format!("{}={}", prop.name, print_string(text)),
            ModelValue::Static { value } => format!("{}={{{}}}", prop.name, print_plain(value)),
        }));
        attributes.extend(node.handlers.iter().map(|handler| {
            let parameter = if code::takes_value(handler) { "$value" } else { "" };
            format!("{}={{({parameter}) => {}}}", handler_name(&handler.on), code::print_calls(&self.calls(handler, |_| "$value".into())))
        }));
        let mut children: Option<&Vec<ModelNode>> = None;
        for fill in &node.fills {
            if fill.slot == DEFAULT_SLOT {
                children = Some(&fill.children);
            } else {
                let content = wrap(self.value(&fill.children, indent + 2, inline, None), indent + 1);
                attributes.push(format!("{}={{{content}}}", fill.slot));
            }
        }
        let name = pascal_case(&node.component);
        if let Some([ModelNode::Expression { .. } | ModelNode::If { .. } | ModelNode::Each { .. } | ModelNode::Slot { .. }]) = children.map(Vec::as_slice) {
            let content = self.value(children.map_or(&[], Vec::as_slice), indent + 1, inline, None);
            let content = if inline { content } else { format!("\n{}{content}\n{}", pad(indent + 1), pad(indent)) };
            return format!("<{name}{}>{content}</{name}>", print_attributes(&attributes, indent));
        }
        self.tag(&name, &attributes, children.map(Vec::as_slice), indent, inline)
    }

    fn tag(&mut self, name: &str, attributes: &[String], children: Option<&[ModelNode]>, indent: usize, inline: bool) -> String {
        let start = format!("<{name}{}", print_attributes(attributes, indent));
        let Some(children) = children else {
            let space = if start.ends_with(&format!("\n{}", pad(indent))) { "" } else { " " };
            return format!("{start}{space}/>");
        };
        // Line breaks between tags are not rendered; next to text they could be.
        if inline || children.is_empty() || code::is_inline(children) {
            let content: String = children.iter().map(|child| self.child(child, indent, true)).collect();
            return format!("{start}>{content}</{name}>");
        }
        let lines = children.iter().map(|child| format!("\n{}{}", pad(indent + 1), self.child(child, indent + 1, false)));
        format!("{start}>{}\n{}</{name}>", lines.collect::<String>(), pad(indent))
    }

    fn dom_handler(&mut self, element: &ModelElement, handler: &ModelHandler) -> Option<String> {
        let on = &handler.on;
        let what = handler.emit.as_ref().or_else(|| handler.changes.first().map(|change| &change.name)).cloned().unwrap_or_default();
        let Some(name) = event_name(on) else {
            let warning = format!("{}: React has no \"{on}\" event; \"{what}\" is never called from <{}>.", self.component, element.name);
            self.warnings.push(warning);
            return None;
        };
        if on == "change" && is_text_field(element) {
            self.warnings
                .push(format!("{}: React fires \"change\" on <{}> with every keystroke; \"{what}\" is called more often.", self.component, element.name));
        }
        let calls = self.calls(handler, |what| code::out_of_mask(element, what, format!("$event.currentTarget.{what}")));
        let parameter = if code::takes_value(handler) { "$event" } else { "" };
        Some(if on == "submit" {
            format!("{name}={{($event) => {{ $event.preventDefault(); {} }}}}", calls.join("; "))
        } else {
            format!("{name}={{({parameter}) => {}}}", code::print_calls(&calls))
        })
    }

    /// What the browser does not tell to an element, through `hears.ts`.
    fn hears(&self, node: &ModelElement) -> Vec<String> {
        let Some(mark) = code::away_mark(node) else { return Vec::new() };
        let kind = match node.name.as_str() {
            "select" => "HTMLSelectElement",
            "textarea" => "HTMLTextAreaElement",
            _ => "HTMLInputElement",
        };
        let print = |handler: &ModelHandler| {
            let calls = self.calls(handler, |what| code::out_of_mask(node, what, format!("($event.currentTarget as {kind}).{what}")));
            format!("{}: ({}) => {}", handler.on, if code::takes_value(handler) { "$event" } else { "" }, code::print_calls(&calls))
        };
        let all: Vec<String> = node.handlers.iter().filter(|handler| code::is_away(&handler.on)).map(print).collect();
        vec![mark, format!("ref={{hears({{ {} }})}}", all.join(", "))]
    }
}

/// A slot is an attribute, which may have several lines.
fn print_attributes(attributes: &[String], indent: usize) -> String {
    if attributes.iter().any(|attribute| attribute.contains('\n')) {
        print_attribute_lines(attributes, indent)
    } else {
        code::print_attributes(attributes, indent)
    }
}

fn wrap(jsx: String, indent: usize) -> String {
    if jsx.contains('\n') { format!("(\n{}{jsx}\n{})", pad(indent + 1), pad(indent)) } else { jsx }
}

fn print_attribute(element: &ModelElement, ModelAttribute { name, value }: &ModelAttribute) -> String {
    let react_name = attribute_name(name);
    let value = match value {
        ModelValue::Expression { condition } => return format!("{react_name}={{{}}}", code::in_mask(element, name, print_resolved(condition))),
        ModelValue::Static { value } => value,
    };
    // A static value or state is only the initial one.
    let react_name = match name.as_str() {
        "checked" if element.name == "input" => "defaultChecked".into(),
        "value" if is_text_field(element) => "defaultValue".into(),
        _ => react_name,
    };
    match value {
        AttributeText::Present => react_name,
        AttributeText::Text(text) if NUMERIC_ATTRIBUTES.contains(&name.as_str()) && is_number(text) => format!("{react_name}={{{text}}}"),
        AttributeText::Text(text) => format!("{react_name}={}", print_string(text)),
    }
}

/// Digits, with a sign and decimals or without them.
fn is_number(text: &str) -> bool {
    let text = text.strip_prefix('-').unwrap_or(text);
    let (whole, decimals) = text.split_once('.').unwrap_or((text, "0"));
    [whole, decimals].iter().all(|part| !part.is_empty() && run(part, |c| c.is_ascii_digit()) == part.len())
}

fn needs_handler(element: &ModelElement) -> bool {
    let is_controlled =
        |name: &str| element.attributes.iter().any(|attribute| attribute.name == name && matches!(attribute.value, ModelValue::Expression { .. }));
    let listens = |name: &str| element.handlers.iter().any(|handler| handler.on == name);
    matches!(element.name.as_str(), "input" | "textarea" | "select")
        && !listens("change")
        && ((is_controlled("value") && !listens("input")) || is_controlled("checked"))
}

/// Fields whose value the user types, as opposed to a checkbox or a button.
fn is_text_field(element: &ModelElement) -> bool {
    let kind = element.attributes.iter().find(|attribute| attribute.name == "type").map(|attribute| &attribute.value);
    let is_fixed = |text: &str| matches!(text, "button" | "checkbox" | "hidden" | "image" | "radio" | "reset" | "submit");
    match element.name.as_str() {
        "textarea" => true,
        "input" => !matches!(kind, Some(ModelValue::Static { value: AttributeText::Text(text) }) if is_fixed(text)),
        _ => false,
    }
}

/// JSX attributes decode entities, so anything unusual goes in a string expression.
fn print_string(value: &str) -> String {
    if value.contains(['"', '&', '\\', '\r', '\n', '\t', '\u{a0}']) { format!("{{{}}}", quote(value)) } else { format!("\"{value}\"") }
}
