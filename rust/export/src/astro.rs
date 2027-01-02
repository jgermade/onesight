//! An Astro component for each component, which is HTML without JavaScript.

use onesight_core::ast::VOID_ELEMENTS;
use onesight_core::diagnostics::FormatError;
use onesight_core::json::quote;
use onesight_core::model::{
    AttributeText, CompiledProject, ComponentModel, ModelAttribute, ModelElement, ModelInstance, ModelLink, ModelNode, ModelProp, ModelValue,
    ResolvedCondition, ResolvedPath, pascal_case, print_access, print_list, print_resolved, print_rich_text, walk_model,
};
use onesight_core::project::{ProjectSource, client_file};
use onesight_core::semantics::DEFAULT_SLOT;
use onesight_core::types::{Literal, Type};
use onesight_core::validate::BOOLEAN_ATTRIBUTES;
use onesight_core::views::{Action, ViewSettings};

use crate::ExportResult;
use crate::code::{
    self, Names, RICH_IS_OF_ITS_ELEMENT, WIDTH, break_inside, elements, is_inline, only_tag, pad, print_attributes, print_pattern, print_plain, prop_names,
    scope_mark, scoped_css, shared_files,
};
use crate::live::{Live, print_events, print_read};

/// Boolean attributes that some version of Astro would write as "true".
const UNKNOWN_TO_ASTRO: [&str; 4] = ["hidden", "inert", "ismap", "multiple"];

/// With the source, it is for a web: links find their address when the page is made, because it depends on the language, and the views have their code.
pub fn export(project: &CompiledProject, web: Option<&ProjectSource>) -> Result<ExportResult, FormatError> {
    let is_web = web.is_some();
    let code_in = |name: &str| web.and_then(|source| source.components.get(name)).map(|source| source.code.as_str()).filter(|code| !code.is_empty());
    let mut result = shared_files(project);
    let live = is_web.then(|| Live::of(project)).filter(|live| live.is_used);
    for (name, model) in &project.components {
        let settings = project.views.views.get(name).cloned().unwrap_or_default();
        // The view has the script of what its components do. In each component it would be one more element between the others, and some CSS counts them.
        let asked = match &live {
            _ if !is_web || !model.is_view => None,
            Some(_) if contains(project, model, &|inside| !inside.remembers.is_empty()) => Some("live.client"),
            _ if contains(project, model, &|inside| !code::mask_functions(inside).is_empty()) => Some("mask"),
            _ => None,
        };
        let code = code_in(name).filter(|_| model.is_view);
        result.files.insert(format!("{name}/{name}.astro"), print_component(model, is_web, live.as_ref(), &settings, code.is_some(), asked));
        if let Some(code) = code {
            result.files.insert(client_file(name), format!("// Generated from {name}.client.ts. Do not edit.\n{code}"));
        }
        result.files.insert(format!("{name}/{name}.css"), scoped_css(model)?);
        result.warnings.extend(warnings_for(model, is_web, live.is_some()));
    }
    let hears_away = result.files.contains_key("away.ts");
    if live.is_none() {
        result.files.shift_remove("away.ts");
    }
    if live.is_some() {
        let files = [
            ("live.ts", include_str!("web/live.ts")),
            ("live.client.ts", include_str!("web/live.client.ts")),
            ("Shown.astro", include_str!("web/Shown.astro")),
        ];
        result.files.extend(files.map(|(name, text)| (name.to_owned(), text.to_owned())));
        if result.files.contains_key("mask.ts")
            && let Some(client) = result.files.get_mut("live.client.ts")
        {
            *client = client
                .replacen("import type", "import { masked, unmasked } from './mask'\nimport type", 1)
                .replacen("const value = given\n", "const value = inMask(element, name, given)\n", 1)
                .replacen("return found\n", "return outOfMask(target, read.event, found)\n", 1)
                + MASKS_IN_PAGE;
        }
        if hears_away && let Some(client) = result.files.get_mut("live.client.ts") {
            *client = client.replacen("import type", "import './away'\nimport type", 1);
        }
    }
    Ok(result)
}

/// Whether a component, or one that is inside at any depth, is like that. No component contains itself.
fn contains(project: &CompiledProject, model: &ComponentModel, is_wanted: &impl Fn(&ComponentModel) -> bool) -> bool {
    is_wanted(model) || code::instances(model).iter().any(|name| contains(project, &project.components[*name], is_wanted))
}

/// What needs JavaScript in the page.
fn warnings_for(model: &ComponentModel, is_web: bool, is_live: bool) -> Vec<String> {
    let mut warnings = Vec::new();
    if !is_live && !model.remembers.is_empty() {
        let names: Vec<String> = model.remembers.iter().map(|memory| format!("\"{}\"", memory.name)).collect();
        warnings.push(format!("{}: without JavaScript, what it remembers ({}) stays as it starts. In a whole web it changes.", model.name, names.join(", ")));
    }
    if !is_web && !code::mask_functions(model).is_empty() {
        warnings.push(format!("{}: its mask arranges what is written only if a script of the page imports \"mask.ts\".", model.name));
    }
    if !is_live && !model.events.is_empty() {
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

fn print_component(model: &ComponentModel, is_web: bool, live: Option<&Live>, settings: &ViewSettings, has_code: bool, asked: Option<&str>) -> String {
    let instances = code::instances(model);
    let names = Names::new(&["Props", "Astro", "Fragment", "Live", "On", "Shown"], &instances);
    let mut script = vec![format!("// Generated from {}.html. Do not edit.", model.name)];
    script.extend(names.import_types(model.props.iter().map(|prop| &prop.kind)));
    script.extend(instances.iter().map(|name| format!("import {} from '../{name}/{name}.astro'", pascal_case(name))));
    if code::has_chart(model) {
        script.push(code::import_chart(model));
    }
    let mask = code::mask_functions(model);
    // What is told is read in the page.
    if mask.split(", ").any(|name| name == "masked") {
        script.push("import { masked } from '../mask'".into());
    }
    script.push(format!("import './{}.css'", model.name));
    let goes = settings.on.values().any(|action| matches!(action, Action::Go(_)));
    let has_links = is_web && goes || is_web && elements(&model.root).iter().any(|element| element.link.is_some());
    let is_live_view = live.is_some() && model.is_view && !model.events.is_empty();
    let has_language = has_links || is_live_view;
    if has_language {
        script.push("import { address as $address, currentIn as $currentIn, languageOf as $languageOf } from '../addresses'".into());
    }
    let has_memory = live.is_some() && !model.remembers.is_empty();
    let (mut members, mut own) = (names.print_props(model), prop_names(model));
    if live.is_some() {
        script.push(
            "import { all as $all, data as $data, go as $go, inComment as $inComment, inScript as $inScript, read as $read, remember as $remember, type Live, type On } from '../live'".into(),
        );
        script.push("import Shown from '../Shown.astro'".into());
        if !model.is_view {
            members.extend(["  $live?: Live".into(), "  $on?: On".into()]);
            own.extend([if has_memory { "$live: $given".into() } else { "$live".into() }, "$on".into()]);
        }
    }
    if !own.is_empty() {
        script.push(format!("\ninterface Props {{\n{}\n}}\n", members.join("\n")));
        script.push(format!("const {} = Astro.props", print_pattern(&own, WIDTH - 24)));
    }
    if has_language {
        script.push("const $language = $languageOf(Astro.url)".into());
    }
    script.extend(model.remembers.iter().map(|memory| {
        let start = memory.default.as_ref().map(code::print_literal).unwrap_or_default();
        format!("const {} = {start} as {}", memory.name, names.print_type(&memory.kind))
    }));
    let remembered: Vec<&str> = model.remembers.iter().map(|memory| memory.name.as_str()).collect();
    if has_memory {
        // Each one in the page remembers on its own.
        let names: Vec<String> = remembered.iter().map(|name| quote(name)).collect();
        script.push(format!("const $own = $remember(Astro.request, [{}])", names.join(", ")));
        script.push("const $live: Live = { ...$given, ...$own }".into());
    }
    let memory = has_memory.then(|| {
        let all: Vec<String> = remembered.iter().map(|name| format!("[$own.{name}.state]: {name}")).collect();
        format!("data-onesight-remembers={{$data({{ {} }})}}", all.join(", "))
    });
    let mut markup = Printer { component: &model.name, is_web, chosen: None, live, memory }.node(&model.root, 0);
    let name = &model.name;
    if is_live_view {
        let state: Vec<&str> = settings.state.keys().map(String::as_str).collect();
        script.push(format!(
            "const $live: Live = {{ {} }}",
            state.iter().map(|name| format!("{name}: {{ state: {} }}", quote(name))).collect::<Vec<_>>().join(", ")
        ));
        script.push(format!("const $on: On = {{\n{}\n}}", print_events(model, settings).join("\n")));
        markup += &format!(
            "\n<script type=\"application/json\" id=\"onesight-state\" data-view=\"{name}\" data-language={{$language}} set:html={{$inScript({{ {} }})}} />\n<script>{}</script>",
            state.join(", "),
            if has_code {
                format!("import {{ hear }} from '../live.client'; import * as code from './{name}.client'; hear('{name}', code)")
            } else {
                "import '../live.client'".into()
            }
        );
    } else {
        if let Some(asked) = asked {
            markup += &format!("\n<script>import '../{asked}'</script>");
        }
        if has_code {
            markup += &format!("\n<script>import './{name}.client'</script>");
        }
    }
    format!("---\n{}\n---\n\n{markup}\n", script.join("\n"))
}

struct Printer<'a> {
    component: &'a str,
    is_web: bool,
    /// The value of the <select> around, as code.
    chosen: Option<String>,
    live: Option<&'a Live<'a>>,
    /// What the root says of what the component remembers, until it is written.
    memory: Option<String>,
}

impl Printer<'_> {
    fn is_live(&self, path: &ResolvedPath) -> bool {
        self.live.is_some_and(|live| live.has(self.component, path))
    }

    fn node(&mut self, node: &ModelNode, indent: usize) -> String {
        match node {
            ModelNode::Text { value, .. } => print_text(value),
            ModelNode::Expression { path, .. } if self.is_live(path) => {
                let read = print_read(path, false);
                format!(
                    "{{{read} && <Fragment set:html={{`<!--onesight-text ${{$inComment({read})}}-->`}} />}}{{{}}}{{{read} && <Fragment set:html={{'<!--/onesight-->'}} />}}",
                    print_access(path)
                )
            }
            ModelNode::Expression { path, .. } => format!("{{{}}}", print_access(path)),
            ModelNode::Rich { .. } => unreachable!("{RICH_IS_OF_ITS_ELEMENT}"),
            ModelNode::If { condition, children, .. } if self.is_live(&condition.path) => {
                let open = format!("<Shown when={{{}}} read={{{}}}>", print_resolved(condition), print_read(&condition.path, condition.negated));
                self.block(&open, children, "</Shown>", indent)
            }
            ModelNode::If { condition, children, .. } => format!("{{{} ? {} : null}}", print_resolved(condition), self.value(children, indent)),
            ModelNode::Each { variable, list, children, chart, .. } => {
                let (list, is_optional) = print_list(list, chart.as_deref());
                let missing = if is_optional { "?." } else { "." };
                format!("{{{}{missing}map(({variable}) => {})}}", list, self.value(children, indent))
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
        let mut attributes: Vec<String> =
            node.attributes.iter().filter(is_attribute).filter(is_own).map(|attribute| print_attribute(node, attribute)).collect();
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
        attributes.extend(self.memory.take());
        if let Some(live) = self.live {
            let changing = node.attributes.iter().filter_map(|ModelAttribute { name, value }| match value {
                ModelValue::Expression { condition } if self.is_live(&condition.path) => {
                    let mark = if BOOLEAN_ATTRIBUTES.contains(&name.as_str()) { "?" } else { "" };
                    Some(format!("{}: {}", quote(&format!("{mark}{name}")), print_read(&condition.path, condition.negated)))
                }
                _ => None,
            });
            let changing: Vec<String> = changing.collect();
            if !changing.is_empty() {
                attributes.push(format!("data-onesight-live={{$data({{ {} }})}}", changing.join(", ")));
            }
            let given = |what: &str| format!("{{ event: '{what}' }}");
            let heard: Vec<String> =
                node.handlers.iter().map(|handler| format!("{}: {}", quote(&handler.on), live.print_call(self.component, handler, given))).collect();
            attributes.extend(code::away_mark(node));
            if !heard.is_empty() {
                attributes.push(format!("data-onesight-on={{$data({{ {} }})}}", heard.join(", ")));
            }
        }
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
        let mut attributes: Vec<String> = attributes.collect();
        if let Some(live) = self.live {
            let changing = node.props.iter().filter_map(|prop| match &prop.value {
                ModelValue::Expression { condition } if self.is_live(&condition.path) => {
                    Some(format!("{}: {}", prop.name, print_read(&condition.path, condition.negated)))
                }
                _ => None,
            });
            let changing: Vec<String> = changing.collect();
            let heard =
                node.handlers.iter().map(|handler| format!("{}: ($value) => {}", handler.on, live.print_call(self.component, handler, |_| "$value".into())));
            let heard: Vec<String> = heard.collect();
            let own = [("$live", changing), ("$on", heard)]
                .into_iter()
                .filter(|(_, all)| !all.is_empty())
                .map(|(name, all)| format!("{name}: {{ {} }}", all.join(", ")));
            let own: Vec<String> = own.collect();
            if !own.is_empty() {
                attributes.push(format!("{{...{{ {} }}}}", own.join(", ")));
            }
        }
        let name = pascal_case(&node.component);
        let open = format!("<{name}{}", print_attributes(&attributes, indent));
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

fn print_attribute(element: &ModelElement, ModelAttribute { name, value }: &ModelAttribute) -> String {
    match value {
        ModelValue::Static { value: AttributeText::Present } => name.clone(),
        ModelValue::Static { value: AttributeText::Text(text) } => print_static(name, text),
        ModelValue::Expression { condition } => format!("{name}={{{}}}", code::in_mask(element, name, print_dynamic(name, condition))),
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

/// What the script of a web has only if there is a field with a mask.
const MASKS_IN_PAGE: &str = "
const maskOf = (field: unknown, name: string): string | null => (field instanceof HTMLInputElement && name === 'value' ? field.getAttribute('data-onesight-mask') : null)
const inMask = (field: unknown, name: string, value: unknown): unknown => {
  const mask = maskOf(field, name)
  return mask === null || value === undefined || value === null ? value : masked(String(value), mask)
}
const outOfMask = (field: unknown, name: string, value: unknown): unknown => (maskOf(field, name) === null ? value : unmasked(String(value)))
";
