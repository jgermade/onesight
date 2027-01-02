//! A Svelte 5 component for each component.

use std::collections::HashSet;

use onesight_core::ast::VOID_ELEMENTS;
use onesight_core::diagnostics::FormatError;
use onesight_core::json::quote;
use onesight_core::model::{
    AttributeText, CompiledProject, ComponentModel, ModelArgument, ModelAttribute, ModelElement, ModelHandler, ModelInstance, ModelLink, ModelNode, ModelValue,
    ResolvedPath, pascal_case, print_access, print_list, print_resolved, print_rich_text, walk_model,
};
use onesight_core::semantics::DEFAULT_SLOT;
use onesight_core::text::{is_markup_space, run};
use onesight_core::types::Literal;

use crate::ExportResult;
use crate::code::{
    self, Names, WIDTH, all_types, break_inside, handler_name, link_helpers, pad, print_attributes, print_link, print_pattern, print_plain, prop_names,
    scope_mark, scoped_css, shared_files, slot_prop,
};

/// In an application, a link goes to its view without leaving the page.
pub fn export(project: &CompiledProject, is_application: bool) -> Result<ExportResult, FormatError> {
    let mut result = shared_files(project);
    for (name, model) in &project.components {
        result.files.insert(format!("{name}/{name}.svelte"), print_component(model, is_application));
        // Svelte's own scoped styles also drop rules that it believes unused.
        result.files.insert(format!("{name}/{name}.css"), scoped_css(model)?);
    }
    Ok(result)
}

fn print_component(model: &ComponentModel, is_application: bool) -> String {
    let instances = code::instances(model);
    let names = Names::new(&["Props", "Snippet"], &instances);

    let mut script: Vec<String> = Vec::new();
    if !model.slots.is_empty() {
        script.push("import type { Snippet } from 'svelte'".into());
    }
    script.extend(names.import_types(all_types(model)));
    script.extend(instances.iter().map(|name| format!("import {} from '../{name}/{name}.svelte'", pascal_case(name))));
    let (has_links, is_heard) = if is_application { link_helpers(model) } else { (false, false) };
    if has_links {
        script.push(format!("import {{ {}linkTo }} from '../links.svelte'", if is_heard { "also, " } else { "" }));
    }
    if code::has_chart(model) {
        script.push(code::import_chart(model));
    }
    script.extend(code::import_mask(model));
    if code::hears_away(model) {
        script.push("import '../away'".into());
    }
    script.push(format!("import './{}.css'", model.name));

    let mut members = names.print_props(model);
    let mut parameters = prop_names(model);
    for slot in &model.slots {
        members.push(format!("  {}?: Snippet", slot_prop(slot)));
        parameters.push(slot_prop(slot).into());
    }
    for (event, argument) in &model.events {
        members.push(format!("  {}?: ({}) => void", handler_name(event), names.print_value(argument.as_ref())));
        parameters.push(handler_name(event));
    }
    if !members.is_empty() {
        script.push(format!("\ninterface Props {{\n{}\n}}\n", members.join("\n")));
        script.push(format!("let {}: Props = $props()", print_pattern(&parameters, WIDTH - 24)));
    }

    for memory in &model.remembers {
        let start = memory.default.as_ref().map(code::print_literal).unwrap_or_default();
        script.push(format!("let {} = $state<{}>({start})", memory.name, names.print_type(&memory.kind)));
    }

    let mut in_scope: HashSet<&str> =
        model.props.iter().chain(&model.remembers).map(|prop| prop.name.as_str()).chain(model.slots.iter().map(|slot| slot_prop(slot))).collect();
    walk_model(std::slice::from_ref(&model.root), &mut |node| {
        if let ModelNode::Each { variable, .. } = node {
            in_scope.insert(variable);
        }
    });
    // Names in the format are camelCase, so an underscore makes a new one.
    let event = if in_scope.contains("event") { "event_" } else { "event" };
    let script = script.join("\n");
    let script: Vec<String> = script.split('\n').map(|line| if line.is_empty() { String::new() } else { format!("  {line}") }).collect();
    let name = &model.name;
    let markup = Printer { component: name, is_application, event, hoisted: 0, is_in_pre: false }.node(&model.root, 0);
    format!("<!-- Generated from {name}.html. Do not edit. -->\n\n<script lang=\"ts\">\n{}\n</script>\n\n{markup}\n", script.join("\n"))
}

struct Printer<'a> {
    component: &'a str,
    is_application: bool,
    /// Name of the parameter of the handlers.
    event: &'static str,
    hoisted: usize,
    /// Where every space is seen, so nothing goes in a line of its own.
    is_in_pre: bool,
}

impl Printer<'_> {
    fn node(&mut self, node: &ModelNode, indent: usize) -> String {
        match node {
            ModelNode::Text { value, .. } => print_text(value, false, false),
            ModelNode::Expression { path, .. } => format!("{{{}}}", print_access(path)),
            ModelNode::Rich { path, .. } => format!("{{@html {}}}", print_rich_text(path)),
            ModelNode::If { condition, children, .. } => self.block(&format!("{{#if {}}}", print_resolved(condition)), children, "{/if}", indent),
            ModelNode::Each { variable, list, key, children, chart, .. } => {
                let open = format!("{{#each {} as {variable} ({})}}", print_list(list, chart.as_deref()).0, print_access(key));
                self.block(&open, children, "{/each}", indent)
            }
            ModelNode::Slot { slot, children, .. } => {
                let name = slot_prop(slot);
                if children.is_empty() {
                    return format!("{{@render {name}?.()}}");
                }
                self.block(&format!("{{#if {name}}}{{@render {name}()}}{{:else}}"), children, "{/if}", indent)
            }
            ModelNode::Instance(node) => self.instance(node, indent),
            ModelNode::Element(node) => self.element(node, indent),
        }
    }

    fn element(&mut self, node: &ModelElement, indent: usize) -> String {
        let link = node.link.as_ref().filter(|_| self.is_application);
        let click = node.handlers.iter().find(|handler| handler.on == "click").map(|handler| self.dom_handler(node, handler));
        // Before the others, so that the ones of the design go over it.
        let mut attributes: Vec<String> = link.map(|link| print_link(link, click.as_deref())).into_iter().collect();
        attributes
            .extend(node.attributes.iter().filter(|attribute| link.is_none() || attribute.name != "href").map(|attribute| print_attribute(node, attribute)));
        attributes.extend(node.link.as_ref().filter(|_| link.is_none()).and_then(ModelLink::code).map(|code| format!("href={{{code}}}")));
        attributes.extend(node.handlers.iter().filter(|handler| link.is_none() || handler.on != "click").map(|handler| self.dom_handler(node, handler)));
        attributes.extend(code::away_mark(node));
        attributes.push(scope_mark(self.component, node));
        let name = node.name.as_str();
        let open = format!("<{name}{}", print_attributes(&attributes, indent));
        if VOID_ELEMENTS.contains(&name) {
            return format!("{open} />");
        }
        let was_in_pre = self.is_in_pre;
        self.is_in_pre |= name == "pre";
        let printed = self.block(&format!("{open}>"), &node.children, &format!("</{name}>"), indent);
        self.is_in_pre = was_in_pre;
        printed
    }

    fn instance(&mut self, node: &ModelInstance, indent: usize) -> String {
        let mut attributes: Vec<String> = Vec::new();
        attributes.extend(node.props.iter().map(|prop| match &prop.value {
            ModelValue::Expression { condition } => format!("{}={{{}}}", prop.name, print_resolved(condition)),
            ModelValue::Static { value: Literal::Text(text) } => format!("{}=\"{}\"", prop.name, escape_attribute(text)),
            ModelValue::Static { value } => format!("{}={{{}}}", prop.name, print_plain(value)),
        }));
        attributes.extend(node.handlers.iter().map(|handler| {
            let parameter = if code::takes_value(handler) { "value" } else { "" };
            format!("{}={{({parameter}) => {}}}", handler_name(&handler.on), code::print_calls(&print_calls(handler, |_| "value".into())))
        }));

        let name = pascal_case(&node.component);
        // Alone, the default content needs no name. With other snippets, it is one more.
        if let [only] = &node.fills[..]
            && only.slot == DEFAULT_SLOT
        {
            return self.block(&format!("<{name}{}>", print_attributes(&attributes, indent)), &only.children, &format!("</{name}>"), indent);
        }
        let used = names_in(node);
        let mut before = String::new();
        let mut inside = String::new();
        for fill in &node.fills {
            let prop = slot_prop(&fill.slot);
            if used.contains(prop) {
                // Inside the tag, the snippet would hide what already has its name.
                self.hoisted += 1;
                let name = format!("{prop}_{}", self.hoisted);
                attributes.push(format!("{prop}={{{name}}}"));
                before += &self.block(&format!("{{#snippet {name}()}}"), &fill.children, "{/snippet}", indent);
            } else {
                let snippet = self.block(&format!("{{#snippet {prop}()}}"), &fill.children, "{/snippet}", indent + 1);
                inside += &format!("\n{}{snippet}", pad(indent + 1));
            }
        }
        let open = format!("{before}<{name}{}", print_attributes(&attributes, indent));
        if inside.is_empty() { format!("{open} />") } else { format!("{open}>{inside}\n{}</{name}>", pad(indent)) }
    }

    /// Something with content. Svelte ignores spaces next to its start and end.
    fn block(&mut self, open: &str, children: &[ModelNode], close: &str, indent: usize) -> String {
        if children.is_empty() {
            return format!("{open}{close}");
        }
        let last = children.len() - 1;
        if self.is_in_pre || code::is_inline(children) || matches!(children, [ModelNode::Rich { .. }]) {
            let content = children.iter().enumerate().map(|(index, child)| match child {
                ModelNode::Text { value, .. } => print_text(value, index == 0, index == last),
                _ => self.node(child, indent),
            });
            return format!("{open}{}{close}", content.collect::<String>());
        }
        // Between two nodes, a line break would be a space: put it inside the end of the first.
        let lines = children.iter().enumerate().map(|(index, child)| {
            let line = self.node(child, indent + 1);
            if index == last { line } else { break_inside(&line, indent + 1) }
        });
        format!("{open}\n{}{}\n{}{close}", pad(indent + 1), lines.collect::<String>(), pad(indent))
    }

    fn dom_handler(&self, element: &ModelElement, handler: &ModelHandler) -> String {
        let (event, on) = (self.event, &handler.on);
        let parameter = if code::takes_value(handler) { event } else { "" };
        let calls = print_calls(handler, |what| code::out_of_mask(element, what, format!("{event}.currentTarget.{what}")));
        let call = code::print_calls(&calls);
        if code::is_away(on) {
            // Its types only know the events of the browser.
            let kind = match element.name.as_str() {
                "select" => "HTMLSelectElement",
                "textarea" => "HTMLTextAreaElement",
                _ => "HTMLInputElement",
            };
            let parameter = if parameter.is_empty() { String::new() } else { format!("{parameter}: Event & {{ currentTarget: {kind} }}") };
            return format!("{{...{{ on{on}: ({parameter}) => {call} }}}}");
        }
        if on == "submit" {
            format!("on{on}={{({event}) => {{ {event}.preventDefault(); {} }}}}", calls.join("; "))
        } else {
            format!("on{on}={{({parameter}) => {call}}}")
        }
    }
}

/// What a handler does: it tells its event, and then the component remembers something else.
fn print_calls(handler: &ModelHandler, given: impl Fn(&str) -> String) -> Vec<String> {
    let value = match &handler.argument {
        None => String::new(),
        Some(ModelArgument::Path { path }) => print_access(path),
        Some(ModelArgument::Value) => given("value"),
        Some(ModelArgument::Checked) => given("checked"),
    };
    let told = handler.emit.iter().map(|emit| format!("{}?.({value})", handler_name(emit)));
    told.chain(handler.changes.iter().map(|change| format!("{} = {}", change.name, code::print_new_value(change, &given)))).collect()
}

/// First names of the paths, and the slots, that a component and its content use.
fn names_in(instance: &ModelInstance) -> HashSet<&str> {
    fn add_condition<'a, T>(names: &mut HashSet<&'a str>, value: &'a ModelValue<T>) {
        if let ModelValue::Expression { condition } = value {
            names.insert(&condition.path.path[0]);
        }
    }
    fn add_handlers<'a>(names: &mut HashSet<&'a str>, handlers: &'a [ModelHandler]) {
        for handler in handlers {
            names.extend(handler.changes.iter().map(|change| change.name.as_str()));
            if let Some(ModelArgument::Path { path }) = &handler.argument {
                names.insert(&path.path[0]);
            }
        }
    }
    fn add_instance<'a>(names: &mut HashSet<&'a str>, instance: &'a ModelInstance) {
        instance.props.iter().for_each(|prop| add_condition(names, &prop.value));
        add_handlers(names, &instance.handlers);
    }
    let mut names = HashSet::new();
    add_instance(&mut names, instance);
    for fill in &instance.fills {
        walk_model(&fill.children, &mut |node| {
            let ResolvedPath { path, .. } = match node {
                ModelNode::Expression { path, .. } | ModelNode::Rich { path, .. } => path,
                ModelNode::If { condition, .. } => &condition.path,
                ModelNode::Each { list, chart, .. } => {
                    names.extend(chart.iter().flat_map(|chart| chart.paths()).map(|path| path.path[0].as_str()));
                    list
                }
                ModelNode::Slot { slot, .. } => {
                    names.insert(slot_prop(slot));
                    return;
                }
                ModelNode::Element(element) => {
                    element.attributes.iter().for_each(|attribute| add_condition(&mut names, &attribute.value));
                    element.link.iter().flat_map(|link| &link.params).for_each(|param| add_condition(&mut names, &param.value));
                    return add_handlers(&mut names, &element.handlers);
                }
                ModelNode::Instance(instance) => return add_instance(&mut names, instance),
                ModelNode::Text { .. } => return,
            };
            names.insert(&path[0]);
        });
    }
    names
}

fn print_attribute(element: &ModelElement, ModelAttribute { name, value }: &ModelAttribute) -> String {
    match value {
        ModelValue::Expression { condition } => format!("{name}={{{}}}", code::in_mask(element, name, print_resolved(condition))),
        ModelValue::Static { value: AttributeText::Present } => name.clone(),
        ModelValue::Static { value: AttributeText::Text(text) } => format!("{name}=\"{}\"", escape_attribute(text)),
    }
}

/// Svelte joins spaces and drops them at both ends of the content, except those in an expression.
fn print_text(value: &str, is_first: bool, is_last: bool) -> String {
    let mut result = String::new();
    let mut rest = value;
    while !rest.is_empty() {
        let (word, after) = rest.split_at(run(rest, |c| !is_markup_space(c)));
        result += &code::escape_text(word).replace('{', "&#123;").replace('}', "&#125;");
        let (space, after) = after.split_at(run(after, is_markup_space));
        let is_at_end = (is_first && result.is_empty()) || (is_last && after.is_empty());
        match space {
            "" => {}
            " " if !is_at_end => result.push(' '),
            _ => result += &format!("{{{}}}", quote(space)),
        }
        rest = after;
    }
    result
}

fn escape_attribute(value: &str) -> String {
    code::escape_attribute(value).replace('{', "&#123;")
}
