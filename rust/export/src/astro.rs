//! An Astro component for each component, which is HTML without JavaScript.

use onesight_core::ast::VOID_ELEMENTS;
use onesight_core::diagnostics::FormatError;
use onesight_core::json::quote;
use onesight_core::model::{
    AttributeText, CompiledProject, ComponentModel, ModelAttribute, ModelElement, ModelInstance, ModelLink, ModelNode, ModelProp, ModelValue,
    ResolvedCondition, pascal_case, print_access, print_resolved, print_rich_text, walk_model,
};
use onesight_core::semantics::DEFAULT_SLOT;
use onesight_core::types::{Literal, Type};
use onesight_core::validate::BOOLEAN_ATTRIBUTES;

use crate::ExportResult;
use crate::code::{
    self, Names, RICH_IS_OF_ITS_ELEMENT, WIDTH, break_inside, elements, is_inline, only_tag, pad, print_attributes, print_pattern, print_plain, prop_names,
    scope_mark, scoped_css, shared_files,
};

/// Boolean attributes that some version of Astro would write as "true".
const UNKNOWN_TO_ASTRO: [&str; 4] = ["hidden", "inert", "ismap", "multiple"];

/// In a web, links find their address when the page is made, because it depends on the language.
pub fn export(project: &CompiledProject, is_web: bool) -> Result<ExportResult, FormatError> {
    let mut result = shared_files(project);
    for (name, model) in &project.components {
        result.files.insert(format!("{name}/{name}.astro"), print_component(model, is_web));
        result.files.insert(format!("{name}/{name}.css"), scoped_css(model)?);
        result.warnings.extend(warnings_for(model));
    }
    Ok(result)
}

/// What needs JavaScript in the page.
fn warnings_for(model: &ComponentModel) -> Vec<String> {
    let mut warnings = Vec::new();
    if !model.events.is_empty() {
        let events: Vec<String> = model.events.keys().map(|event| format!("\"{event}\"")).collect();
        warnings.push(format!("{}: Astro has no events; {} needs a script of the page.", model.name, events.join(", ")));
    }
    let is_lost = |node: &&ModelElement| {
        let mut has_unknown = false;
        walk_model(&node.children, &mut |child| {
            has_unknown |= match child {
                ModelNode::Slot { .. } | ModelNode::Instance(_) => true,
                ModelNode::Element(element) => element.name == "option" && value_of(element).is_none(),
                _ => false,
            };
        });
        node.name == "select" && value_of(node).is_some() && has_unknown
    };
    if elements(&model.root).iter().any(is_lost) {
        warnings.push(format!("{}: in Astro, the value of a <select> only chooses an <option> that is in the same component and has a value.", model.name));
    }
    warnings
}

fn print_component(model: &ComponentModel, is_web: bool) -> String {
    let instances = code::instances(model);
    let names = Names::new(&["Props", "Astro", "Fragment"], &instances);
    let mut script = vec![format!("// Generated from {}.html. Do not edit.", model.name)];
    script.extend(names.import_types(model.props.iter().map(|prop| &prop.kind)));
    script.extend(instances.iter().map(|name| format!("import {} from '../{name}/{name}.astro'", pascal_case(name))));
    script.push(format!("import './{}.css'", model.name));
    let has_links = is_web && elements(&model.root).iter().any(|element| element.link.is_some());
    if has_links {
        script.push("import { address as $address, currentIn as $currentIn, languageOf as $languageOf } from '../addresses'".into());
    }
    if !model.props.is_empty() {
        script.push(format!("\ninterface Props {{\n{}\n}}\n", names.print_props(model).join("\n")));
        script.push(format!("const {} = Astro.props", print_pattern(&prop_names(model), WIDTH - 24)));
    }
    if has_links {
        script.push("const $language = $languageOf(Astro.url)".into());
    }
    let markup = Printer { component: &model.name, is_web, chosen: None }.node(&model.root, 0);
    format!("---\n{}\n---\n\n{markup}\n", script.join("\n"))
}

struct Printer<'a> {
    component: &'a str,
    is_web: bool,
    /// The value of the <select> around, as code.
    chosen: Option<String>,
}

impl Printer<'_> {
    fn node(&mut self, node: &ModelNode, indent: usize) -> String {
        match node {
            ModelNode::Text { value, .. } => print_text(value),
            ModelNode::Expression { path, .. } => format!("{{{}}}", print_access(path)),
            ModelNode::Rich { .. } => unreachable!("{RICH_IS_OF_ITS_ELEMENT}"),
            ModelNode::If { condition, children, .. } => format!("{{{} ? {} : null}}", print_resolved(condition), self.value(children, indent)),
            ModelNode::Each { variable, list, children, .. } => {
                let missing = if list.optional.last() == Some(&true) { "?." } else { "." };
                format!("{{{}{missing}map(({variable}) => {})}}", print_access(list), self.value(children, indent))
            }
            ModelNode::Slot { slot, children, .. } => {
                let name = if slot == DEFAULT_SLOT { String::new() } else { format!(" name=\"{slot}\"") };
                self.block(&format!("<slot{name}>"), children, "</slot>", indent)
            }
            ModelNode::Instance(node) => self.instance(node, indent),
            ModelNode::Element(node) => self.element(node, indent),
        }
    }

    /// Nodes as one value of an expression.
    fn value(&mut self, nodes: &[ModelNode], indent: usize) -> String {
        let code = match only_tag(nodes) {
            Some(only) => self.node(only, indent + 1),
            None => self.block("<Fragment>", nodes, "</Fragment>", indent + 1),
        };
        if code.contains('\n') { format!("(\n{}{code}\n{})", pad(indent + 1), pad(indent)) } else { code }
    }

    fn element(&mut self, node: &ModelElement, indent: usize) -> String {
        let name = node.name.as_str();
        // The text of a <textarea> is its content, and a <select> has no value in HTML.
        let is_attribute = |attribute: &&ModelAttribute| attribute.name != "value" || !matches!(name, "textarea" | "select");
        let link = node.link.as_ref().filter(|_| self.is_web);
        let is_own = |attribute: &&ModelAttribute| link.is_none() || attribute.name != "href";
        let mut attributes: Vec<String> = node.attributes.iter().filter(is_attribute).filter(is_own).map(print_attribute).collect();
        let own = match link {
            Some(link) => {
                let address = print_address(link);
                let is_marked = node.attributes.iter().any(|attribute| attribute.name == "aria-current");
                let current = (!is_marked).then(|| format!("aria-current={{$currentIn(Astro.url, {address})}}"));
                [Some(format!("href={{{address}}}")), current]
            }
            None => [node.link.as_ref().and_then(ModelLink::code).map(|code| format!("href={{{code}}}")), None],
        };
        attributes.extend(own.into_iter().flatten());
        attributes.push(scope_mark(self.component, node));
        let value = value_of(node).map(print_value);
        if name == "option"
            && let (Some(chosen), Some(value)) = (&self.chosen, &value)
        {
            attributes.push(format!("selected={{String({chosen}) === String({value})}}"));
        }
        let rich = node.rich_text();
        attributes.extend(rich.map(|path| format!("set:html={{{}}}", print_rich_text(path))));
        let open = format!("<{name}{}", print_attributes(&attributes, indent));
        if rich.is_some() || VOID_ELEMENTS.contains(&name) {
            return format!("{open} />");
        }
        if name == "textarea" {
            return format!("{open}>{}</textarea>", value.map(|value| format!("{{{value}}}")).unwrap_or_default());
        }
        let around = self.chosen.clone();
        if name == "select" {
            self.chosen = value;
        }
        let code = self.block(&format!("{open}>"), &node.children, &format!("</{name}>"), indent);
        self.chosen = around;
        code
    }

    fn instance(&mut self, node: &ModelInstance, indent: usize) -> String {
        let attributes = node.props.iter().map(|prop| match &prop.value {
            ModelValue::Expression { condition } => format!("{}={{{}}}", prop.name, print_resolved(condition)),
            ModelValue::Static { value: Literal::Text(text) } => print_static(&prop.name, text),
            ModelValue::Static { value } => format!("{}={{{}}}", prop.name, print_plain(value)),
        });
        let name = pascal_case(&node.component);
        let open = format!("<{name}{}", print_attributes(&attributes.collect::<Vec<_>>(), indent));
        if node.fills.is_empty() {
            return format!("{open} />");
        }
        let fills = node.fills.iter().map(|fill| {
            let start = if fill.slot == DEFAULT_SLOT { "<Fragment>".into() } else { format!("<Fragment slot=\"{}\">", fill.slot) };
            format!("\n{}{}", pad(indent + 1), self.block(&start, &fill.children, "</Fragment>", indent + 1))
        });
        format!("{open}>{}\n{}</{name}>", fills.collect::<String>(), pad(indent))
    }

    /// Something with content. Spaces may reach the page, so line breaks go inside the tags.
    fn block(&mut self, open: &str, children: &[ModelNode], close: &str, indent: usize) -> String {
        if children.is_empty() {
            return format!("{open}{close}");
        }
        if is_inline(children) {
            return format!("{open}{}{close}", children.iter().map(|child| self.node(child, indent)).collect::<String>());
        }
        let last = children.len() - 1;
        let lines = children.iter().enumerate().map(|(index, child)| {
            let line = self.node(child, indent + 1);
            break_inside(&line, if index == last { indent } else { indent + 1 })
        });
        format!("{}{}{close}", break_inside(open, indent + 1), lines.collect::<String>())
    }
}

/// `$address('team', $language, { id: user.id })`
fn print_address(link: &ModelLink) -> String {
    let value = |param: &ModelProp| match &param.value {
        ModelValue::Expression { condition } => print_resolved(condition),
        ModelValue::Static { value: Literal::Text(text) } => quote(text),
        ModelValue::Static { value } => print_plain(value),
    };
    let params: Vec<String> = link.params.iter().map(|param| format!("{}: {}", param.name, value(param))).collect();
    let params = if params.is_empty() { String::new() } else { format!(", {{ {} }}", params.join(", ")) };
    format!("$address({}, $language{params})", quote(&link.view))
}

fn value_of(node: &ModelElement) -> Option<&ModelValue<AttributeText>> {
    node.attributes.iter().find(|attribute| attribute.name == "value").map(|attribute| &attribute.value)
}

/// The value of a field, as code.
fn print_value(value: &ModelValue<AttributeText>) -> String {
    match value {
        ModelValue::Static { value: AttributeText::Text(text) } => quote(text),
        ModelValue::Static { value: AttributeText::Present } => "true".into(),
        ModelValue::Expression { condition } => print_resolved(condition),
    }
}

fn print_attribute(ModelAttribute { name, value }: &ModelAttribute) -> String {
    match value {
        ModelValue::Static { value: AttributeText::Present } => name.clone(),
        ModelValue::Static { value: AttributeText::Text(text) } => print_static(name, text),
        ModelValue::Expression { condition } => format!("{name}={{{}}}", print_dynamic(name, condition)),
    }
}

/// Versions of Astro disagree about booleans, but not about strings.
fn print_dynamic(name: &str, condition: &ResolvedCondition) -> String {
    let code = print_resolved(condition);
    if UNKNOWN_TO_ASTRO.contains(&name) {
        format!("{code} ? '' : undefined")
    } else if BOOLEAN_ATTRIBUTES.contains(&name) || condition.path.kind != Type::Boolean {
        code
    } else if condition.negated || condition.path.optional.last() != Some(&true) {
        format!("String({code})")
    } else {
        format!("{code}?.toString()")
    }
}

/// Entities are not read in the props of a component, so anything unusual goes in a string.
fn print_static(name: &str, value: &str) -> String {
    if value.contains(['"', '&', '{', '}', '\\', '\r', '\n', '\t', '\u{a0}']) { format!("{name}={{{}}}", quote(value)) } else { format!("{name}=\"{value}\"") }
}

/// Astro may drop spaces at the ends of a text, except those in an expression.
fn print_text(value: &str) -> String {
    if value.contains(['{', '}', '\u{a0}', '\r', '\n', '\t']) || value.contains("  ") {
        return format!("{{{}}}", quote(value));
    }
    let (start, text) = value.strip_prefix(' ').map_or(("", value), |text| ("{' '}", text));
    let (text, end) = text.strip_suffix(' ').map_or((text, ""), |text| (text, "{' '}"));
    format!("{start}{}{end}", text.replace('&', "&amp;").replace('<', "&lt;"))
}
