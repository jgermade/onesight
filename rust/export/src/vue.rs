//! A Vue 3 single-file component for each component.

use onesight_core::ast::VOID_ELEMENTS;
use onesight_core::css::{extend_to_rich_text, selectors_matching};
use onesight_core::diagnostics::FormatError;
use onesight_core::model::{
    AttributeText, CompiledProject, ComponentModel, ModelArgument, ModelAttribute, ModelElement, ModelHandler, ModelInstance, ModelLink, ModelNode, ModelValue,
    may_be_empty, pascal_case, print_access, print_list, print_resolved,
};
use onesight_core::semantics::DEFAULT_SLOT;
use onesight_core::types::{Literal, Type};

use crate::ExportResult;
use crate::code::{
    self, Names, RICH_IS_OF_ITS_ELEMENT, all_types, escape_attribute, only_tag, pad, print_attributes, print_literal, print_plain, print_target, scope_mark,
    scoped_css, shared_files, static_classes,
};

/// In an application, a link goes to its view without leaving the page.
pub fn export(project: &CompiledProject, is_application: bool) -> Result<ExportResult, FormatError> {
    let mut result = shared_files(project);
    for (name, model) in &project.components {
        let reaches_children = reaches_children(model, project)?;
        result.files.insert(format!("{name}/{name}.vue"), print_component(model, is_application, reaches_children));
        let css = if reaches_children {
            scoped_css(model)?
        } else if model.rich.is_empty() {
            model.css.clone()
        } else {
            extend_to_rich_text(&model.css, name, &model.rich, |selector| format!(":global({selector})"))?
        };
        result.files.insert(format!("{name}/{name}.css"), css);
    }
    Ok(result)
}

fn print_component(model: &ComponentModel, is_application: bool, has_marks: bool) -> String {
    let instances = code::instances(model);
    let names = Names::new(&[], &instances);
    let mut script: Vec<String> = names.import_types(all_types(model)).into_iter().collect();
    script.extend(instances.iter().map(|name| format!("import {} from '../{name}/{name}.vue'", pascal_case(name))));
    if is_application && code::elements(&model.root).iter().any(|element| element.link.is_some()) {
        script.push("import { linkTo } from '../links'".into());
    }
    if code::has_chart(model) {
        script.push(code::import_chart(model));
    }
    script.extend(code::import_mask(model));
    if code::hears_away(model) {
        script.push("import '../away'".into());
    }

    if !model.props.is_empty() {
        let mut defaults = String::new();
        for prop in &model.props {
            match &prop.default {
                Some(value) => defaults += &format!("  {}: {},\n", prop.name, print_literal(value)),
                // Vue turns a missing boolean into false unless it has a default.
                None if prop.optional && prop.kind == Type::Boolean => defaults += &format!("  {}: undefined,\n", prop.name),
                None => {}
            }
        }
        let define = format!("defineProps<{{\n{}\n}}>()", names.print_props(model).join("\n"));
        separate(&mut script);
        script.push(if defaults.is_empty() { define } else { format!("withDefaults({define}, {{\n{defaults}}})") });
    }
    if !model.events.is_empty() {
        let members = model.events.iter().map(|(name, argument)| format!("  {name}: [{}]\n", names.print_value(argument.as_ref())));
        separate(&mut script);
        script.push(format!("defineEmits<{{\n{}}}>()", members.collect::<String>()));
    }

    if !model.remembers.is_empty() {
        script.insert(0, "import { ref } from 'vue'".into());
        separate(&mut script);
        script.extend(model.remembers.iter().map(|memory| {
            let start = memory.default.as_ref().map(print_literal).unwrap_or_default();
            format!("const {} = ref<{}>({start})", memory.name, names.print_type(&memory.kind))
        }));
    }

    let name = &model.name;
    let script: String = script.iter().map(|line| format!("{line}\n")).collect();
    let markup = Printer { component: name, is_application, has_marks }.node(&model.root, 1, &[], false);
    let scoped = if has_marks { "" } else { " scoped" };
    format!(
        "<!-- Generated from {name}.html. Do not edit. -->\n\n<script setup lang=\"ts\">\n{script}</script>\n\n\
        <template>\n  {markup}\n</template>\n\n<style{scoped} src=\"./{name}.css\"></style>\n"
    )
}

fn separate(script: &mut Vec<String>) {
    if !script.is_empty() {
        script.push(String::new());
    }
}

struct Printer<'a> {
    component: &'a str,
    is_application: bool,
    /// Whether its elements have the marks of the other frameworks, and not the ones of Vue.
    has_marks: bool,
}

impl Printer<'_> {
    /// `extra` holds directives of an enclosing `if` or `each`.
    fn node(&self, node: &ModelNode, indent: usize, extra: &[String], inline: bool) -> String {
        match node {
            ModelNode::Text { value, .. } => escape_text(value),
            ModelNode::Expression { path, .. } => format!("{{{{ {} }}}}", print_access(path)),
            ModelNode::Rich { .. } => unreachable!("{RICH_IS_OF_ITS_ELEMENT}"),
            ModelNode::If { condition, children, .. } => self.directive(&[format!("v-if=\"{}\"", print_resolved(condition))], children, indent, inline),
            ModelNode::Each { variable, list, key, children, chart, .. } => {
                let directives = [format!("v-for=\"{variable} in {}\"", print_list(list, chart.as_deref()).0), format!(":key=\"{}\"", print_access(key))];
                self.directive(&directives, children, indent, inline)
            }
            ModelNode::Slot { slot, children, .. } => {
                let name = (slot != DEFAULT_SLOT).then(|| format!("name=\"{slot}\""));
                self.tag("slot", name.as_slice(), children, indent, inline)
            }
            ModelNode::Instance(node) => self.instance(node, indent, extra, inline),
            ModelNode::Element(node) => self.element(node, indent, extra, inline),
        }
    }

    fn directive(&self, directives: &[String], children: &[ModelNode], indent: usize, inline: bool) -> String {
        match only_tag(children) {
            Some(only) => self.node(only, indent, directives, inline),
            None => self.tag("template", directives, children, indent, inline),
        }
    }

    fn element(&self, node: &ModelElement, indent: usize, extra: &[String], inline: bool) -> String {
        let name = &node.name;
        let mut attributes = extra.to_vec();
        let link = node.link.as_ref().filter(|_| self.is_application);
        // Before the others, so that the ones of the user go over it.
        attributes.extend(link.map(|link| format!("v-bind=\"linkTo({})\"", escape_attribute(&print_target(link)))));
        attributes
            .extend(node.attributes.iter().filter(|attribute| link.is_none() || attribute.name != "href").map(|attribute| print_attribute(node, attribute)));
        attributes.extend(node.link.as_ref().filter(|_| link.is_none()).and_then(ModelLink::code).map(|code| format!(":href=\"{code}\"")));
        attributes.extend(node.handlers.iter().map(|handler| {
            let on = if handler.on == "submit" { "submit.prevent" } else { &handler.on };
            print_handler(handler, on, Some(node))
        }));
        attributes.extend(code::away_mark(node));
        if let Some(rich) = node.rich_text() {
            attributes.extend([scope_mark(self.component, node), format!("v-html=\"{}\"", print_access(rich))]);
            return format!("<{name}{}></{name}>", print_attributes(&attributes, indent));
        }
        if self.has_marks {
            attributes.push(scope_mark(self.component, node));
        }
        if name == "pre" {
            let lead = if matches!(node.children.first(), Some(ModelNode::Text { value, .. }) if value.starts_with('\n')) { "\n" } else { "" };
            return format!("<pre{}>{lead}{}</pre>", print_attributes(&attributes, indent), self.inline(&node.children, indent));
        }
        self.tag(name, &attributes, &node.children, indent, inline)
    }

    fn instance(&self, node: &ModelInstance, indent: usize, extra: &[String], inline: bool) -> String {
        let mut attributes = extra.to_vec();
        attributes.extend(node.props.iter().map(|prop| match &prop.value {
            ModelValue::Expression { condition } => format!(":{}=\"{}\"", prop.name, print_resolved(condition)),
            ModelValue::Static { value: Literal::Text(text) } => format!("{}=\"{}\"", prop.name, escape_attribute(text)),
            ModelValue::Static { value } => format!(":{}=\"{}\"", prop.name, print_plain(value)),
        }));
        attributes.extend(node.handlers.iter().map(|handler| print_handler(handler, &handler.on, None)));

        let name = pascal_case(&node.component);
        match &node.fills[..] {
            [] => return format!("<{name}{} />", print_attributes(&attributes, indent)),
            [only] if only.slot == DEFAULT_SLOT && !may_be_empty(&only.children) => {
                return self.tag(&name, &attributes, &only.children, indent, inline);
            }
            _ => {}
        }
        let separator = if inline { String::new() } else { format!("\n{}", pad(indent + 1)) };
        let fills = node.fills.iter().map(|fill| {
            let directive = format!("#{}", fill.slot);
            if !may_be_empty(&fill.children) {
                return self.tag("template", &[directive], &fill.children, indent + 1, inline);
            }
            // Vue shows the fallback when the content renders nothing. In the format, a slot
            // that was filled never does; an empty text is enough for Vue to agree.
            format!("<template {directive}>{{{{ '' }}}}{}</template>", self.inline(&fill.children, indent + 1))
        });
        let fills = fills.collect::<Vec<_>>().join(&separator);
        let end = if inline { String::new() } else { format!("\n{}", pad(indent)) };
        format!("<{name}{}>{separator}{fills}{end}</{name}>", print_attributes(&attributes, indent))
    }

    fn tag(&self, name: &str, attributes: &[String], children: &[ModelNode], indent: usize, inline: bool) -> String {
        let open = format!("<{name}{}>", print_attributes(attributes, indent));
        if VOID_ELEMENTS.contains(&name) {
            return open;
        }
        // Line breaks between tags are not rendered; next to text they would be.
        if inline || children.is_empty() || code::is_inline(children) {
            return format!("{open}{}</{name}>", self.inline(children, indent));
        }
        let lines = children.iter().map(|child| format!("\n{}{}", pad(indent + 1), self.node(child, indent + 1, &[], false)));
        format!("{open}{}\n{}</{name}>", lines.collect::<String>(), pad(indent))
    }

    fn inline(&self, children: &[ModelNode], indent: usize) -> String {
        children.iter().map(|child| self.node(child, indent, &[], true)).collect()
    }
}

/// `'team', { id: user.id }`, inside an attribute.
fn print_attribute(element: &ModelElement, ModelAttribute { name, value }: &ModelAttribute) -> String {
    match value {
        ModelValue::Static { value: AttributeText::Present } => name.clone(),
        ModelValue::Static { value: AttributeText::Text(text) } => format!("{name}=\"{}\"", escape_attribute(text)),
        // Vue does not know that this one is boolean and would write "false".
        ModelValue::Expression { condition } if name == "playsinline" => format!(":{name}=\"{} ? '' : undefined\"", print_resolved(condition)),
        ModelValue::Expression { condition } => format!(":{name}=\"{}\"", code::in_mask(element, name, print_resolved(condition))),
    }
}

fn print_handler(handler: &ModelHandler, on: &str, field: Option<&ModelElement>) -> String {
    let property = |name: &str| {
        field.map_or_else(|| "$event".into(), |field| code::out_of_mask(field, name, format!("($event.currentTarget as {}).{name}", field_type(field))))
    };
    let argument = match &handler.argument {
        None => String::new(),
        Some(ModelArgument::Path { path }) => format!(", {}", print_access(path)),
        Some(ModelArgument::Value) => format!(", {}", property("value")),
        Some(ModelArgument::Checked) => format!(", {}", property("checked")),
    };
    let told = handler.emit.iter().map(|emit| format!("$emit('{emit}'{argument})"));
    let changed = handler.changes.iter().map(|change| format!("{} = {}", change.name, escape_attribute(&code::print_new_value(change, property))));
    format!("@{on}=\"{}\"", told.chain(changed).collect::<Vec<_>>().join("; "))
}

fn field_type(node: &ModelElement) -> &'static str {
    match node.name.as_str() {
        "select" => "HTMLSelectElement",
        "textarea" => "HTMLTextAreaElement",
        _ => "HTMLInputElement",
    }
}

/// Vue's own scoped styles also reach the root element of a child component, which the
/// format does not allow. There is no switch for it, so where it may happen they are not used.
fn reaches_children(model: &ComponentModel, project: &CompiledProject) -> Result<bool, FormatError> {
    for child in code::instances(model) {
        // Only a view has another component as its root, and it is in none.
        let ModelNode::Element(root) = &project.components[child].root else { continue };
        if !selectors_matching(&model.css, &root.name, &static_classes(root))?.is_empty() {
            return Ok(true);
        }
    }
    Ok(false)
}

fn escape_text(value: &str) -> String {
    code::escape_text(value).replace('{', "&#123;")
}
