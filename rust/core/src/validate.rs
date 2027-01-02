use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use serde::Serialize;
use serde_json::Value;

use crate::apps::{STATE_NAME, app_problems, app_signature, inside_of, links_in, parse_app, state_of};
use crate::ast::{Attribute, AttributeValue, ElementNode, Node, Span};
use crate::content::{ProjectContent, has_content, resolve_content};
use crate::css::check_css;
use crate::diagnostics::{Diagnostic, FormatError};
use crate::expression::{Change, Condition, EventArgument, NewMemory, parse_handler, parse_path, print_condition, print_path};
use crate::operations::is_view;
use crate::parser::parse;
use crate::project::{ComponentSource, ProjectSource, app_file, file_of};
use crate::rich_text::{BLOCK_HOLDERS, RichKind, rich_text_problem};
use crate::semantics::{CHART_ATTRIBUTES, ChartKind, DEFAULT_SLOT, MASK, Meaning, meaning_of, static_value};
use crate::types::{
    Member, Members, Prop, Type, TypeTable, is_assignable, literal_matches, matches_type, number_length, parse_memory, parse_props, parse_types, print_type,
    resolve_path, unknown_type,
};
use crate::views::{VIEWS, Views, is_in_address, is_required, parse_views, views_problems};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ProjectDiagnostic {
    pub file: String,
    #[serde(flatten)]
    pub diagnostic: Diagnostic,
}

/// What other components can see.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Signature {
    pub name: String,
    /// Whether it is a screen, which nothing contains.
    #[serde(rename = "isView")]
    pub is_view: bool,
    /// Whether it is an app, which is used as a component but never inside of one.
    #[serde(rename = "isApp", skip_serializing_if = "std::ops::Not::not")]
    pub is_app: bool,
    pub props: IndexMap<String, Prop>,
    /// What it remembers by itself, which nobody else sees.
    #[serde(skip_serializing_if = "IndexMap::is_empty")]
    pub remembers: IndexMap<String, Prop>,
    pub slots: IndexSet<String>,
    /// Type of the argument of each event, or `None` when it has none.
    pub events: IndexMap<String, Option<Member>>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct ProjectAnalysis {
    pub diagnostics: Vec<ProjectDiagnostic>,
    pub types: TypeTable,
    /// Components whose syntax and props could be read.
    #[serde(serialize_with = "serialize_signatures")]
    pub signatures: IndexMap<String, Rc<Signature>>,
}

fn serialize_signatures<S: serde::Serializer>(signatures: &IndexMap<String, Rc<Signature>>, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_map(signatures.iter().map(|(name, signature)| (name, signature.as_ref())))
}

/// Whether a name is kebab-case with a hyphen, as `user-card`.
pub fn is_component_name(name: &str) -> bool {
    name.contains('-') && is_view_name(name)
}

/// They are directories of an app, or what a framework calls something else.
pub const RESERVED_VIEWS: [&str; 3] = ["fragment", "images", "public"];

/// Whether a name is kebab-case, as `checkout`.
pub fn is_view_name(name: &str) -> bool {
    let is_part = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
    !RESERVED_VIEWS.contains(&name) && name.starts_with(|c: char| c.is_ascii_lowercase()) && name.split('-').all(is_part)
}

pub const BOOLEAN_ATTRIBUTES: [&str; 25] = [
    "allowfullscreen",
    "async",
    "autofocus",
    "autoplay",
    "checked",
    "controls",
    "default",
    "defer",
    "disabled",
    "formnovalidate",
    "hidden",
    "inert",
    "ismap",
    "itemscope",
    "loop",
    "multiple",
    "muted",
    "nomodule",
    "novalidate",
    "open",
    "playsinline",
    "readonly",
    "required",
    "reversed",
    "selected",
];

const TEMPLATE_ATTRIBUTES: [&str; 9] = ["component", "view", "state", "props", "remembers", "if", "each", "key", "slot"];

/// Why a field cannot have a mask, or not that one.
fn mask_problem(element: &ElementNode, value: &AttributeValue) -> Option<String> {
    let kind = element.attribute("type").map(|attribute| &attribute.value);
    if !matches!(kind, None | Some(AttributeValue::Static { .. }))
        || matches!(kind, Some(AttributeValue::Static { value }) if !["text", "tel"].contains(&value.as_str()))
    {
        return Some("A mask is for a field of text or \"tel\".".into());
    }
    let is_mask = |mask: &str| mask.contains('0') && mask.chars().all(|c| c == '0' || " -/.:,()+".contains(c));
    let is_valid = matches!(value, AttributeValue::Static { value } if is_mask(value));
    (!is_valid).then(|| "A mask is written as it is seen, as 0000 0000: a 0 for each digit, and between them spaces or - / . : , ( ) +.".into())
}

const STATE: &str = "state";

/// Names that a framework or JavaScript keeps for itself.
const RESERVED_NAMES: [&str; 53] = [
    "children",
    "class",
    "key",
    "ref",
    "style",
    "arguments",
    "await",
    "break",
    "case",
    "catch",
    "const",
    "continue",
    "debugger",
    "default",
    "delete",
    "do",
    "else",
    "enum",
    "eval",
    "export",
    "extends",
    "false",
    "finally",
    "for",
    "function",
    "if",
    "implements",
    "import",
    "in",
    "instanceof",
    "interface",
    "let",
    "new",
    "null",
    "package",
    "private",
    "protected",
    "public",
    "return",
    "static",
    "super",
    "switch",
    "this",
    "throw",
    "true",
    "try",
    "typeof",
    "undefined",
    "var",
    "void",
    "while",
    "with",
    "yield",
];

pub(crate) fn is_reserved(name: &str) -> bool {
    RESERVED_NAMES.contains(&name)
}

/// Checks every component against the format, the shared types and each other.
pub fn validate_project(project: &ProjectSource) -> ProjectAnalysis {
    let mut result = ProjectAnalysis::default();
    match parse_types(&project.types) {
        Ok(types) => result.types = types,
        Err(FormatError(diagnostic)) => {
            result.diagnostics.push(ProjectDiagnostic { file: "types.ts".into(), diagnostic });
            return result;
        }
    }
    let mut checker = ProjectChecker { project, result, state: IndexMap::new(), links: Vec::new() };
    checker.check_css("tokens.css".into(), &project.tokens);
    // An app goes first, to know whether it ends up inside itself.
    for name in project.apps.keys().chain(project.components.keys()) {
        checker.lookup(name);
    }
    checker.check_apps();
    if !project.views.is_empty() {
        let ProjectAnalysis { signatures, types, .. } = &checker.result;
        let problems = views_problems(&project.views, signatures, types, project.content.as_ref());
        checker.report_all(VIEWS, problems.into_iter().map(|message| Diagnostic { code: "invalid-views", message, span: None }));
    }
    checker.check_links();
    checker.result
}

/// The attribute of an `<a>` that goes to a view.
pub const LINK: &str = "view";
/// The one of an `<a>` that goes to a view, or to a state.
pub(crate) fn link_of(element: &ElementNode) -> Option<&Attribute> {
    element.attribute(LINK).or_else(|| element.attribute(STATE_NAME))
}

/// Starts the ones that give a param to it.
pub const LINK_PARAM: &str = "with-";

/// An `<a view>`. The view can contain the component that has it, so it is checked at the end.
struct Link {
    /// The component, the view or the state that has it.
    from: String,
    span: Option<Span>,
    view: String,
    params: Vec<(String, LinkValue)>,
}

enum LinkValue {
    Text(String),
    Data(Member),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Visiting,
    Done,
}

enum Lookup {
    Found(Rc<Signature>),
    Unknown,
    Cycle,
    Invalid,
}

struct ProjectChecker<'a> {
    project: &'a ProjectSource,
    result: ProjectAnalysis,
    state: IndexMap<&'a str, State>,
    links: Vec<Link>,
}

impl<'a> ProjectChecker<'a> {
    /// What another component is, after checking it if it was not.
    fn lookup(&mut self, name: &str) -> Lookup {
        if let Some((name, text)) = self.project.apps.get_key_value(name) {
            return self.lookup_app(name, text);
        }
        let Some((name, source)) = self.project.components.get_key_value(name) else { return Lookup::Unknown };
        match self.state.get(name.as_str()) {
            Some(State::Visiting) => return Lookup::Cycle,
            Some(State::Done) => {}
            None => self.visit(name, source),
        }
        self.result.signatures.get(name).map_or(Lookup::Invalid, |signature| Lookup::Found(signature.clone()))
    }

    fn lookup_app(&mut self, name: &'a str, text: &str) -> Lookup {
        match self.state.get(name) {
            Some(State::Visiting) => return Lookup::Cycle,
            Some(State::Done) => {}
            None => {
                self.state.insert(name, State::Visiting);
                for state in self.project.components.keys().filter(|key| state_of(key).is_some_and(|(app, _)| app == name)) {
                    self.lookup(state);
                }
                if let Ok(app) = parse_app(text) {
                    self.result.signatures.insert(name.into(), Rc::new(app_signature(name, &app)));
                }
                self.state.insert(name, State::Done);
            }
        }
        self.result.signatures.get(name).map_or(Lookup::Invalid, |signature| Lookup::Found(signature.clone()))
    }

    /// What each app does, with all that it has inside already known.
    fn check_apps(&mut self) {
        if self.project.apps.is_empty() {
            return;
        }
        let fail = |message: String| Some(Diagnostic { code: "invalid-app", message, span: None });
        if !self.project.views.is_empty() {
            let message = "A design has views or apps, and not both: turn the views into states of an app.";
            self.report_all(VIEWS, fail(message.into()));
        }
        let mut links: IndexMap<String, IndexSet<String>> = IndexMap::new();
        for name in self.project.apps.keys() {
            for key in inside_of(self.project, name).into_iter().filter(|key| state_of(key).is_some()) {
                // The ones of its components too, which is what people see in it.
                let reached = crate::apps::inside_from(self.project, &key);
                links.insert(
                    key,
                    reached.iter().filter_map(|inner| self.project.components.get(inner)).flat_map(|source| links_in(&source.html, STATE_NAME)).collect(),
                );
            }
        }
        for (name, text) in &self.project.apps {
            let file = app_file(name);
            if !is_view_name(name) {
                self.report_all(&file, fail(format!("\"{name}\" must be kebab-case, as contact-form.")));
            }
            if self.project.components.contains_key(name) {
                self.report_all(&file, fail(format!("\"{name}\" is a component and also an app.")));
            }
            let ProjectAnalysis { signatures, types, .. } = &self.result;
            let problems = app_problems(name, text, signatures, &links, types, self.project.content.as_ref());
            self.report_all(&file, problems.into_iter().filter_map(fail));
        }
    }

    fn visit(&mut self, name: &'a str, source: &ComponentSource) {
        self.state.insert(name, State::Visiting);
        let types = self.result.types.clone();
        let mut checker = ComponentChecker {
            project: self,
            types: &types,
            diagnostics: Vec::new(),
            signature: Signature {
                name: name.into(),
                is_view: false,
                is_app: false,
                props: IndexMap::new(),
                remembers: IndexMap::new(),
                slots: IndexSet::new(),
                events: IndexMap::new(),
            },
        };
        let is_readable = checker.check(&source.html);
        let ComponentChecker { diagnostics, signature, .. } = checker;
        self.report_all(&file_of(name, "html"), diagnostics);
        self.check_css(file_of(name, "css"), &source.css);
        if is_readable {
            let problems = validate_fixtures(&source.fixtures, &signature, &types, self.project.content.as_ref());
            let problems = problems.into_iter().map(|message| Diagnostic { code: "invalid-fixture", message, span: None });
            self.report_all(&file_of(name, "fixtures.json"), problems);
            self.result.signatures.insert(name.into(), Rc::new(signature));
        }
        self.state.insert(name, State::Done);
    }

    fn check_links(&mut self) {
        let views = parse_views(&self.project.views).unwrap_or_default();
        let apps: Vec<(&String, Views, IndexSet<String>)> =
            self.project.apps.iter().map(|(name, text)| (name, parse_app(text).unwrap_or_default().addresses(), inside_of(self.project, name))).collect();
        for link in std::mem::take(&mut self.links) {
            if apps.is_empty() {
                let has_view = |name: &str| self.project.components.get(name).is_some_and(|source| is_view(&source.html));
                let problems = self.link_problems(&link, &link.view, &views, has_view(&link.view), "view");
                self.report_link(&link, problems);
                continue;
            }
            // A component goes to the states of each app that has it inside. Until one has it, any will do.
            let users: Vec<_> = apps.iter().filter(|(_, _, inside)| inside.contains(&link.from)).collect();
            let key = |app: &str| crate::apps::state_key(app, &link.view);
            let is_there = |app: &str| self.project.components.contains_key(&key(app));
            let chosen = if users.is_empty() { apps.iter().find(|(name, ..)| is_there(name)).or(apps.first()).into_iter().collect() } else { users };
            let mut problems = IndexSet::new();
            for (app, views, _) in chosen {
                problems.extend(self.link_problems(&link, &key(app), views, is_there(app), "state"));
            }
            self.report_link(&link, problems.into_iter().collect());
        }
    }

    fn report_link(&mut self, Link { from, span, .. }: &Link, problems: Vec<String>) {
        let span = *span;
        self.report_all(&file_of(from, "html"), problems.into_iter().map(|message| Diagnostic { code: "invalid-link", message, span }));
    }

    /// `target` is the name that it has among the components.
    fn link_problems(&self, Link { view, params, .. }: &Link, target: &str, views: &Views, is_there: bool, word: &str) -> Vec<String> {
        let Some(target) = self.result.signatures.get(target).filter(|signature| signature.is_view) else {
            // One that cannot be read has its own problems.
            return if is_there { Vec::new() } else { vec![format!("There is no {word} \"{view}\".")] };
        };
        let mut problems = Vec::new();
        let known = views.views.get(view).map(|settings| settings.params.as_slice()).unwrap_or_default();
        for (name, value) in params {
            let Some(prop) = target.props.get(name).filter(|_| known.contains(name)) else {
                problems.push(format!("\"{name}\" is not a param of \"{view}\"."));
                continue;
            };
            let expected = describe(&prop.kind);
            match value {
                _ if !is_in_address(&prop.kind) => problems.push(format!("\"{name}\" is {expected}, which cannot be in an address.")),
                LinkValue::Text(text) if !accepts_text(&prop.kind, Some(text)) => problems.push(format!("\"{name}\" is {expected}.")),
                LinkValue::Data(member) if !is_assignable(&member.kind, &prop.kind) => {
                    problems.push(format!("\"{name}\" is {expected}, not {}.", describe(&member.kind)));
                }
                LinkValue::Data(Member { optional: true, .. }) => problems.push(format!("\"{name}\" is in an address, and its value may be missing.")),
                _ => {}
            }
        }
        let missing = known.iter().filter(|name| target.props.get(*name).is_some_and(is_required) && !params.iter().any(|(given, _)| given == *name));
        problems.extend(missing.map(|name| format!("\"{view}\" needs its param \"{name}\": write {LINK_PARAM}{name}.")));
        problems
    }

    fn report_all(&mut self, file: &str, diagnostics: impl IntoIterator<Item = Diagnostic>) {
        self.result.diagnostics.extend(diagnostics.into_iter().map(|diagnostic| ProjectDiagnostic { file: file.into(), diagnostic }));
    }

    fn check_css(&mut self, file: String, css: &str) {
        if let Err(FormatError(diagnostic)) = check_css(css) {
            self.result.diagnostics.push(ProjectDiagnostic { file, diagnostic });
        }
    }
}

#[derive(Clone)]
struct Context {
    scope: Rc<Members>,
    /// What the conditions around say that is there.
    present: Rc<Vec<Vec<String>>>,
    inside_each: bool,
    inside_drawing: bool,
}

/// Types of `$value` and `$checked` in a handler.
#[derive(Default)]
struct EventValues {
    value: Option<Member>,
    checked: Option<Member>,
}

struct ComponentChecker<'c, 'a> {
    project: &'c mut ProjectChecker<'a>,
    types: &'c TypeTable,
    diagnostics: Vec<Diagnostic>,
    signature: Signature,
}

fn is_template_with(node: &Node, name: &str) -> bool {
    node.as_element().is_some_and(|element| element.name == "template" && element.attribute(name).is_some())
}

fn required(kind: Type) -> Option<Member> {
    Some(Member { kind, optional: false })
}

impl ComponentChecker<'_, '_> {
    fn report(&mut self, code: &'static str, message: impl Into<String>, span: Option<Span>) {
        self.diagnostics.push(Diagnostic { code, message: message.into(), span });
    }

    /// The value of a check, or `None` after reporting why it failed.
    fn attempt<T>(&mut self, result: Result<T, FormatError>) -> Option<T> {
        result.map_err(|error| self.diagnostics.push(error.0)).ok()
    }

    /// Returns whether the syntax and the props could be read.
    fn check(&mut self, html: &str) -> bool {
        let Some(nodes) = self.attempt(parse(html)) else { return false };
        let content: Vec<&Node> = nodes.iter().filter(|node| !node.is_blank()).collect();
        let root = match content[..] {
            [node @ Node::Element(root)] if is_template_with(node, "component") || is_template_with(node, "view") || is_template_with(node, STATE_NAME) => root,
            _ => {
                let span = content.get(1).and_then(|node| node.span()).or_else(|| content.first().and_then(|node| node.span()));
                self.report("invalid-document", "A file holds exactly one <template component=\"…\"> or <template view=\"…\">.", span);
                return false;
            }
        };
        let props = self.props_of(root);
        let Some(props) = self.attempt(props) else { return false };
        let memory = self.memory_of(root);
        let Some(memory) = self.attempt(memory) else { return false };

        let span = root.attribute("props").and_then(|attribute| attribute.span);
        for prop in &props {
            if let Some(unknown) = unknown_type(&prop.kind, self.types) {
                self.report("unknown-type", format!("Prop \"{}\" uses \"{unknown}\", which types.ts does not declare.", prop.name), span);
            }
            if is_reserved(&prop.name) {
                self.report("reserved-name", format!("\"{}\" cannot be a prop name.", prop.name), span);
            }
        }

        let span = root.attribute("remembers").and_then(|attribute| attribute.span);
        for Prop { name, .. } in &memory {
            if is_reserved(name) {
                self.report("reserved-name", format!("\"{name}\" cannot be the name of what a component remembers."), span);
            }
            if props.iter().any(|prop| prop.name == *name) {
                self.report("name-collision", format!("\"{name}\" is both a prop and something that the component remembers."), span);
            }
        }

        let root_content: Vec<&Node> = root.children.iter().filter(|node| !node.is_blank()).collect();
        let is_view = self.signature.is_view;
        let is_root = |element: &ElementNode| !matches!(element.name.as_str(), "template" | "slot") && (is_view || !element.name.contains('-'));
        let is_valid = matches!(root_content[..], [Node::Element(element)] if is_root(element));
        if !is_valid {
            let span = root_content.get(1).and_then(|node| node.span()).or_else(|| root_content.first().and_then(|node| node.span())).or(root.span);
            let message = if is_view {
                "A view has exactly one root: an element or a component."
            } else {
                "A component has exactly one root, and it is an HTML element."
            };
            self.report("invalid-root", message, span);
        }

        // A prop with a default is never missing inside the component.
        let member = |prop: &Prop| (prop.name.clone(), Member { kind: prop.kind.clone(), optional: prop.optional });
        let scope = props.iter().chain(&memory).map(member).collect();
        self.signature.remembers = memory.into_iter().map(|prop| (prop.name.clone(), prop)).collect();
        self.signature.props = props.into_iter().map(|prop| (prop.name.clone(), prop)).collect();
        self.visit_all(&root.children, &Context { scope: Rc::new(scope), present: Rc::default(), inside_each: false, inside_drawing: false });

        if is_view && !self.signature.slots.is_empty() {
            self.report("slot-in-view", "A view has no slots: nothing contains it.", root.span);
        }
        let Signature { props, remembers, slots, events, .. } = &self.signature;
        let mut collisions: Vec<String> =
            slots.iter().filter(|slot| props.contains_key(*slot)).map(|slot| format!("\"{slot}\" is both a prop and a slot.")).collect();
        collisions.extend(
            slots
                .iter()
                .filter(|slot| remembers.contains_key(*slot))
                .map(|slot| format!("\"{slot}\" is both a slot and something that the component remembers.")),
        );
        for event in events.keys() {
            let handler = format!("on{}{}", event[..1].to_ascii_uppercase(), &event[1..]);
            if props.contains_key(&handler) || remembers.contains_key(&handler) || slots.contains(&handler) {
                collisions.push(format!("\"{handler}\" collides with the handler of the event \"{event}\"."));
            }
        }
        collisions.into_iter().for_each(|message| self.report("name-collision", message, root.span));
        self.check_state_name(root);
        true
    }

    fn props_of(&mut self, root: &ElementNode) -> Result<Vec<Prop>, FormatError> {
        meaning_of(root)?;
        if let Some(attribute) = root.attribute("component") {
            let declared = static_value(attribute)?;
            let name = &self.signature.name;
            if !is_component_name(declared) {
                self.report("invalid-component-name", format!("\"{declared}\" must be kebab-case with a hyphen."), attribute.span);
            } else if declared != name {
                let message = format!("The component is \"{declared}\" but its file is \"{name}\".");
                self.report("component-name-mismatch", message, attribute.span);
            }
        }
        if let Some(attribute) = root.attribute("view") {
            self.signature.is_view = true;
            let declared = static_value(attribute)?;
            let name = &self.signature.name;
            if !is_view_name(declared) {
                self.report("invalid-component-name", format!("\"{declared}\" must be kebab-case, as user-detail."), attribute.span);
            } else if declared != name {
                self.report("component-name-mismatch", format!("The view is \"{declared}\" but its file is \"{name}\"."), attribute.span);
            }
        }
        if let Some(attribute) = root.attribute(STATE_NAME) {
            self.signature.is_view = true;
            let declared = static_value(attribute)?;
            let name = &self.signature.name;
            match state_of(name) {
                None => self.report("component-name-mismatch", "A state is in the directory of its app, as checkout/cart.html.", attribute.span),
                Some((app, _)) if !self.project.project.apps.contains_key(app) => {
                    self.report("component-name-mismatch", format!("There is no app \"{app}\"."), attribute.span);
                }
                Some((app, state)) if !is_view_name(declared) || app == state => {
                    self.report(
                        "invalid-component-name",
                        format!("\"{declared}\" must be kebab-case, as sign-in, and not the name of its app."),
                        attribute.span,
                    );
                }
                Some((_, state)) if declared != state => {
                    self.report("component-name-mismatch", format!("The state is \"{declared}\" but its file is \"{state}\"."), attribute.span);
                }
                Some(_) => {}
            }
        } else if state_of(&self.signature.name).is_some() {
            self.report("component-name-mismatch", "What is in the directory of an app is a state: <template state=\"…\">.", root.span);
        } else if self.signature.is_view && !self.project.project.apps.is_empty() {
            self.report("component-name-mismatch", "A design with apps has no views: it is a state of an app.", root.span);
        }
        let Some(attribute) = root.attribute("props") else { return Ok(Vec::new()) };
        parse_props(static_value(attribute)?).map_err(|error| FormatError(Diagnostic { span: attribute.span, ..error.0 }))
    }

    fn memory_of(&mut self, root: &ElementNode) -> Result<Vec<Prop>, FormatError> {
        let Some(attribute) = root.attribute("remembers") else { return Ok(Vec::new()) };
        parse_memory(static_value(attribute)?).map_err(|error| FormatError(Diagnostic { span: attribute.span, ..error.0 }))
    }

    fn visit_all(&mut self, children: &[Node], context: &Context) {
        children.iter().for_each(|node| self.visit(node, context));
    }

    fn visit(&mut self, node: &Node, context: &Context) {
        let element = match node {
            Node::Element(element) => element,
            Node::Expression(node) => {
                let text = print_condition(&node.condition);
                match self.type_of_condition(&node.condition, context, node.span).map(|member| member.kind) {
                    Some(Type::Rich { .. }) => {
                        let message = format!("{{{text}}} has markup, so it must be the only content of an HTML element.");
                        self.report("misplaced-rich-text", message, node.span);
                    }
                    Some(kind) if !is_printable(&kind) => {
                        self.report("invalid-text", format!("{{{text}}} is {}; text prints strings and numbers.", describe(&kind)), node.span);
                    }
                    _ => {}
                }
                return;
            }
            _ => return,
        };
        let Some(meaning) = self.attempt(meaning_of(element)) else { return };
        match meaning {
            Meaning::Component => self.report("invalid-template", "A component cannot be declared inside another.", element.span),
            Meaning::Fill(_) => self.report("misplaced-fill", "<template slot> must be a direct child of a component instance.", element.span),
            Meaning::If(condition) => {
                self.type_of_condition(&condition, context, element.span);
                let mut present = Vec::clone(&context.present);
                if !condition.negated {
                    present.push(condition.path);
                }
                self.visit_all(&element.children, &Context { present: Rc::new(present), ..context.clone() });
            }
            Meaning::Each { each, key } => {
                let list = self.type_of_path(&each.path, context, element.span);
                let variable = &each.variable;
                if let Some(Member { kind, .. }) = &list
                    && !matches!(kind, Type::Array { .. })
                {
                    self.report("invalid-list", format!("\"{}\" is {}, not a list.", print_path(&each.path), describe(kind)), element.span);
                }
                if context.scope.contains_key(variable) {
                    self.report("shadowed-name", format!("\"{variable}\" is already in scope."), element.span);
                }
                let is_handler = variable.strip_prefix("on").is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_uppercase()));
                if is_reserved(variable) || is_handler {
                    self.report("reserved-name", format!("\"{variable}\" cannot be a loop variable."), element.span);
                }
                // Without the item type every use of the variable would be a false error.
                let Some(Member { kind: Type::Array { of }, .. }) = list else { return };
                let mut scope = Members::clone(&context.scope);
                scope.insert(variable.clone(), Member { kind: *of, optional: false });
                let inner = Context { scope: Rc::new(scope), present: Rc::default(), inside_each: true, ..context.clone() };
                if let Some(key) = self.type_of_path(&key, &inner, element.span)
                    && (key.optional || !is_printable(&key.kind))
                {
                    self.report("invalid-key", "A key must be a string or number that is always present.", element.span);
                }
                self.visit_all(&element.children, &inner);
            }
            Meaning::Slot(slot) => {
                if context.inside_each {
                    self.report("slot-in-list", "A slot cannot be inside a list.", element.span);
                }
                if self.signature.slots.contains(&slot) {
                    self.report("duplicate-slot", format!("Slot \"{slot}\" is repeated."), element.span);
                }
                self.signature.slots.insert(slot);
                self.visit_all(&element.children, context);
            }
            Meaning::Chart(kind) => {
                let result = self.visit_chart(element, kind, context);
                self.attempt(result);
            }
            Meaning::Instance => self.visit_instance(element, context),
            Meaning::Element => self.visit_element(element, context),
        }
    }

    /// `<chart kind="area" values="{sales}" of="amount" max="100">`.
    fn visit_chart(&mut self, element: &ElementNode, kind: ChartKind, context: &Context) -> Result<(), FormatError> {
        for attribute in element.attributes.iter().filter(|attribute| !CHART_ATTRIBUTES.contains(&attribute.name.as_str())) {
            let result = self.check_attribute(element, attribute, context);
            self.attempt(result);
        }
        if let Some(node) = element.children.iter().find(|node| !node.is_blank()) {
            self.report("invalid-chart", "A <chart> has no content: its texts go next to it.", node.span().or(element.span));
        }
        let mut fail = |message: String, span: Option<Span>| self.report("invalid-chart", message, span.or(element.span));
        for (name, message) in [
            ("min", "A ring always starts at 0, so it has no \"min\"."),
            ("stacked", "A ring has one series, so there is nothing to stack."),
            ("labels", "A ring has no axis. Its texts go next to it."),
            ("ticks", "A ring has no axis. Its texts go next to it."),
        ] {
            if kind == ChartKind::Ring
                && let Some(attribute) = element.attribute(name)
            {
                fail(message.into(), attribute.span);
            }
        }
        if let Some(stacked) = element.attribute("stacked") {
            let is_on = match &stacked.value {
                AttributeValue::Bare => true,
                AttributeValue::Static { value } => value.is_empty() || value == "stacked",
                AttributeValue::Expression { .. } => false,
            };
            if !is_on {
                fail("\"stacked\" is written alone, without a value, or left out.".into(), stacked.span);
            } else if kind == ChartKind::Line {
                fail("Only bars and areas are stacked: a line over another would say what it is not.".into(), stacked.span);
            }
        }
        if let Some(ticks) = element.attribute("ticks")
            && !static_value(ticks)?.parse::<u32>().is_ok_and(|ticks| (1..=20).contains(&ticks))
        {
            fail("\"ticks\" is at most how many steps the scale has, from 1 to 20.".into(), ticks.span);
        }
        let Some(values) = element.attribute("values") else {
            fail("A <chart> needs its \"values\", as {sales}.".into(), None);
            return Ok(());
        };
        let AttributeValue::Expression { condition: Condition { negated: false, path } } = &values.value else {
            fail("The \"values\" of a <chart> are a list of the data, as {sales}.".into(), values.span);
            return Ok(());
        };
        let list = self.type_of_path(path, context, values.span);
        for limit in ["min", "max"].iter().filter_map(|name| element.attribute(name)) {
            let is_number = match &limit.value {
                AttributeValue::Expression { condition } => {
                    self.type_of_condition(condition, context, limit.span).is_none_or(|member| member.kind == Type::Number)
                }
                _ => {
                    let text = static_value(limit)?;
                    !text.is_empty() && number_length(text) == text.len()
                }
            };
            if !is_number {
                self.report("invalid-chart", format!("\"{}\" must be a number.", limit.name), limit.span);
            }
        }
        let Some(list) = list else { return Ok(()) };
        let of = element.attribute("of");
        let labels = element.attribute("labels");
        let Type::Array { of: item } = &list.kind else {
            // One number alone is for a ring, or a bar.
            if let Some(attribute) = of.or(labels) {
                self.report("invalid-chart", format!("\"{}\" needs a list.", attribute.name), attribute.span);
            } else {
                self.check_chart_value(Some(&list), None, values.span);
            }
            return Ok(());
        };
        let inner = Members::from_iter([("item".to_owned(), Member { kind: (**item).clone(), optional: false })]);
        let find = |text: &str| -> Option<Option<Member>> {
            let path = parse_path(text)?;
            Some(resolve_path(&[vec!["item".to_owned()], path].concat(), &inner, self.types))
        };
        if let Some(labels) = labels {
            let text = static_value(labels)?.trim();
            let problem = match find(text) {
                None => Some("\"labels\" is where the text is in each thing of the list, as month.".to_owned()),
                Some(None) => Some(format!("The things of the list have no \"{text}\".")),
                Some(Some(member)) if member.optional || !is_printable(&member.kind) => Some("A label is a text or a number that is always there.".into()),
                _ => None,
            };
            problem.into_iter().for_each(|problem| self.report("invalid-chart", problem, labels.span));
        }
        let Some(of) = of else {
            self.check_chart_value(required((**item).clone()).as_ref(), None, values.span);
            return Ok(());
        };
        let names: Vec<&str> = static_value(of)?.split_whitespace().collect();
        if names.is_empty() || names.iter().any(|name| find(name).is_none()) {
            self.report("invalid-chart", "\"of\" is where the number is in each thing of the list, as amount.", of.span);
            return Ok(());
        }
        if kind == ChartKind::Ring && names.len() > 1 {
            self.report("invalid-chart", "A ring has one series: each thing of the list is a part of it.", of.span);
        }
        if (1..names.len()).any(|index| names[..index].contains(&names[index])) {
            self.report("invalid-chart", "The same series is twice in \"of\".", of.span);
        }
        let found: Vec<Option<Member>> = names.iter().map(|name| find(name).flatten()).collect();
        for (name, member) in names.iter().zip(&found) {
            self.check_chart_value(member.as_ref(), Some(name), of.span);
        }
        Ok(())
    }

    fn check_chart_value(&mut self, found: Option<&Member>, name: Option<&str>, span: Option<Span>) {
        let message = match (name, found) {
            (_, Some(Member { kind: Type::Number, optional: false })) => return,
            (Some(name), None) => format!("The things of the list have no \"{name}\"."),
            (_, Some(Member { kind: Type::Number, .. })) => "Every value of a <chart> must be there: this one can be missing.".into(),
            (None, Some(Member { kind: Type::Named { .. }, .. })) => "Say with \"of\" which number of each thing is shown, as of=\"amount\".".into(),
            (_, Some(Member { kind, .. })) => format!("A <chart> shows numbers, and this is {}.", describe(kind)),
            (None, None) => "A <chart> shows numbers.".into(),
        };
        self.report("invalid-chart", message, span);
    }

    fn visit_element(&mut self, element: &ElementNode, context: &Context) {
        if element.name == "textarea" && !element.children.is_empty() {
            self.report("textarea-content", "Set the text of a <textarea> with its value attribute.", element.span);
        }
        for attribute in &element.attributes {
            let result = self.check_attribute(element, attribute, context);
            self.attempt(result);
        }
        let is_drawing = context.inside_drawing || element.name == "svg" || element.name == "math";
        let rich = if is_drawing || element.name == "pre" { None } else { self.rich_kind_in(element, context) };
        if rich == Some(RichKind::Blocks) && !BLOCK_HOLDERS.contains(&element.name.as_str()) {
            let message = format!("A <{}> cannot hold paragraphs or lists. Put the RichBlocks in a <div>.", element.name);
            self.report("misplaced-rich-text", message, element.span);
        }
        if rich.is_none() {
            self.visit_all(&element.children, &Context { inside_drawing: is_drawing, ..context.clone() });
        }
    }

    /// The kind of rich text that an element holds, if it is all that it holds.
    fn rich_kind_in(&self, element: &ElementNode, context: &Context) -> Option<RichKind> {
        let mut content = element.children.iter().filter(|node| !node.is_blank());
        let (Some(Node::Expression(only)), None) = (content.next(), content.next()) else { return None };
        if only.condition.negated {
            return None;
        }
        match resolve_path(&only.condition.path, &context.scope, self.types)?.kind {
            Type::Rich { holds } => Some(holds),
            _ => None,
        }
    }

    /// `<a view="user-detail" with-id="{user.id}">`.
    fn check_link(&mut self, element: &ElementNode, view: &Attribute, context: &Context) -> Result<(), FormatError> {
        let (word, other) = if self.project.project.apps.is_empty() { (LINK, STATE_NAME) } else { (STATE_NAME, LINK) };
        if view.name == other {
            self.report("invalid-link", format!("A link here has \"{word}\", and not \"{other}\"."), view.span);
            return Ok(());
        }
        if let Some(href) = element.attribute("href") {
            self.report("invalid-link", format!("A link to a {word} has no \"href\": it is the address of the {word}."), href.span);
        }
        let mut params = Vec::new();
        for attribute in &element.attributes {
            let Some(name) = attribute.name.strip_prefix(LINK_PARAM) else { continue };
            let value = match &attribute.value {
                AttributeValue::Expression { condition } => match self.type_of_condition(condition, context, attribute.span) {
                    Some(member) => LinkValue::Data(member),
                    None => continue,
                },
                _ => LinkValue::Text(static_value(attribute)?.into()),
            };
            params.push((name.into(), value));
        }
        let name = self.signature.name.clone();
        self.project.links.push(Link { from: name, span: view.span, view: static_value(view)?.into(), params });
        Ok(())
    }

    fn check_attribute(&mut self, element: &ElementNode, attribute: &Attribute, context: &Context) -> Result<(), FormatError> {
        let Attribute { name, value, span, .. } = attribute;
        if let Some(event) = name.strip_prefix("on-") {
            return self.check_handler(attribute, context, event, &element_event(element));
        }
        let is_link = element.name == "a" && link_of(element).is_some();
        if is_link && (name == LINK || name == STATE_NAME) {
            return self.check_link(element, attribute, context);
        }
        if is_link && name.starts_with(LINK_PARAM) {
            return Ok(());
        }
        let lower = name.to_ascii_lowercase();
        let problem = if lower.starts_with("on") {
            Some(("native-handler", format!("Write events as on-<event>, not \"{name}\".")))
        } else if lower == "style" {
            Some(("inline-style", "Styles belong in the component CSS.".into()))
        } else if name == LINK || name == STATE_NAME {
            Some(("unexpected-attribute", format!("\"{name}\" is only for a <template> or an <a>.")))
        } else if TEMPLATE_ATTRIBUTES.contains(&name.as_str()) {
            Some(("unexpected-attribute", format!("\"{name}\" is only allowed on <template>.")))
        } else if name == "ref" || name.starts_with("v-") || name.starts_with("data-c-") {
            Some(("reserved-name", format!("\"{name}\" is reserved for the frameworks or for scoped styles.")))
        } else {
            None
        };
        if let Some((code, message)) = problem {
            self.report(code, message, *span);
            return Ok(());
        }
        if element.name == "input" && name == MASK {
            if let Some(problem) = mask_problem(element, value) {
                self.report("invalid-mask", problem, *span);
            }
            return Ok(());
        }
        let is_boolean = BOOLEAN_ATTRIBUTES.contains(&name.as_str());
        match value {
            AttributeValue::Static { value } if is_boolean && !value.is_empty() && value != name => {
                let message = format!("\"{name}\" is a boolean attribute: write it without a value, or leave it out.");
                self.report("invalid-attribute", message, *span);
            }
            AttributeValue::Expression { condition } => {
                let Some(Member { kind, .. }) = self.type_of_condition(condition, context, *span) else { return Ok(()) };
                let is_data = name.starts_with("data-") || name.starts_with("aria-");
                let is_flag = kind == Type::Boolean;
                let is_valid = if is_boolean { is_flag } else { is_printable(&kind) || (is_data && is_flag) };
                if name == "value" && kind != Type::String && element.name == "input" && element.attribute(MASK).is_some() {
                    let message = format!("A field with a mask shows a text, and this is {}.", describe(&kind));
                    self.report("invalid-mask", message, *span);
                }
                if !is_valid {
                    self.report("invalid-attribute", format!("\"{name}\" cannot take {}.", describe(&kind)), *span);
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn check_handler(&mut self, attribute: &Attribute, context: &Context, source: &str, values: &EventValues) -> Result<(), FormatError> {
        // It runs later, when what was there may no longer be.
        let context = &Context { present: Rc::default(), ..context.clone() };
        let Attribute { name, span, .. } = attribute;
        if source.is_empty() {
            self.report("invalid-handler", "The event name is missing.", *span);
            return Ok(());
        }
        let Some(handler) = parse_handler(static_value(attribute)?) else {
            self.report(
                "invalid-handler",
                format!(
                    "\"{name}\" must be event(), event(path), event($value) or event($checked), or change what the component remembers, as isOpen = !isOpen."
                ),
                *span,
            );
            return Ok(());
        };
        for (index, change) in handler.changes.iter().enumerate() {
            let is_repeated = handler.changes[..index].iter().any(|other| other.name == change.name);
            let problem = if is_repeated { Some(format!("\"{}\" changes twice at once.", change.name)) } else { self.change_problem(change, values) };
            problem.into_iter().for_each(|problem| self.report("invalid-change", problem, *span));
        }
        let Some(event) = handler.event else { return Ok(()) };
        let argument = match &handler.argument {
            None => None,
            Some(EventArgument::Path { path }) => {
                let found = self.type_of_path(path, context, *span);
                if found.is_none() {
                    return Ok(());
                }
                found
            }
            Some(special) => {
                let (value, word) = if *special == EventArgument::Value { (&values.value, "value") } else { (&values.checked, "checked") };
                if value.is_none() {
                    self.report("invalid-event-value", format!("${word} is not available in \"{name}\" here."), *span);
                    return Ok(());
                }
                value.clone()
            }
        };
        match self.signature.events.get(&event) {
            None => drop(self.signature.events.insert(event, argument)),
            Some(known) if !same_member(known.as_ref(), argument.as_ref()) => {
                self.report("event-mismatch", format!("\"{event}\" is emitted with different arguments."), *span);
            }
            Some(_) => {}
        }
        Ok(())
    }

    /// In Svelte, a name `state` hides what makes a component remember.
    fn check_state_name(&mut self, root: &ElementNode) {
        fn find_loop(element: &ElementNode) -> bool {
            let is_loop = element.name == "template"
                && element.attribute("each").is_some_and(|each| static_value(each).is_ok_and(|each| each.trim().starts_with("state ")));
            is_loop || element.children.iter().filter_map(Node::as_element).any(find_loop)
        }
        let Signature { props, remembers, slots, .. } = &self.signature;
        if !remembers.is_empty() && (props.contains_key(STATE) || remembers.contains_key(STATE) || slots.contains(STATE) || find_loop(root)) {
            let message = "A component that remembers something cannot use the name \"state\" for anything: call it in another way.";
            self.report("reserved-name", message, root.span);
        }
    }

    /// Why something that the component remembers cannot change to that.
    fn change_problem(&self, Change { name, to }: &Change, values: &EventValues) -> Option<String> {
        let Some(Prop { kind, .. }) = self.signature.remembers.get(name) else {
            return Some(if self.signature.props.contains_key(name) {
                format!("\"{name}\" is a prop, which only who uses the component changes: tell it with an event.")
            } else {
                format!("The component does not remember \"{name}\": declare it, as remembers=\"{name}: boolean = false\".")
            });
        };
        let expected = describe(kind);
        let given = |value: &Option<Member>, word: &str| match value {
            None => Some(format!("${word} is not available here.")),
            Some(member) if !is_assignable(&member.kind, kind) => Some(format!("\"{name}\" is {expected}, and cannot take {}.", describe(&member.kind))),
            Some(Member { optional: true, .. }) => Some(format!("\"{name}\" always has a value, and this one may be missing.")),
            _ => None,
        };
        match to {
            NewMemory::Opposite => (*kind != Type::Boolean).then(|| format!("\"{name}\" is {expected}, which has no opposite.")),
            NewMemory::Static { value } => (!literal_matches(value, kind)).then(|| format!("\"{name}\" is {expected}.")),
            NewMemory::Value => given(&values.value, "value"),
            NewMemory::Checked => given(&values.checked, "checked"),
        }
    }

    fn visit_instance(&mut self, element: &ElementNode, context: &Context) {
        let name = &element.name;
        let target = match self.project.lookup(name) {
            Lookup::Found(signature) if signature.is_app && !self.signature.is_view => {
                self.report(
                    "app-in-component",
                    format!("\"{name}\" is an app, and a component has none inside: give it a slot, and put the app there."),
                    element.span,
                );
                None
            }
            Lookup::Found(signature) if signature.is_view => {
                self.report("view-inside", format!("\"{name}\" is a view, and nothing contains a view."), element.span);
                None
            }
            Lookup::Found(signature) => Some(signature),
            Lookup::Unknown => {
                self.report("unknown-component", format!("There is no component \"{name}\"."), element.span);
                None
            }
            Lookup::Cycle => {
                self.report("component-cycle", format!("\"{name}\" ends up containing itself."), element.span);
                None
            }
            Lookup::Invalid => None,
        };
        let target = target.as_deref();
        // A function in the code of some frameworks, where TypeScript does not know what was there.
        let filling = Context { present: Rc::default(), ..context.clone() };

        for attribute in &element.attributes {
            let Some(event) = attribute.name.strip_prefix("on-") else {
                self.check_instance_prop(name, attribute, context, target);
                continue;
            };
            // The arguments of a component that could not be read are unknown.
            let Some(target) = target else { continue };
            let Some(value) = target.events.get(event) else {
                self.report("unknown-event", format!("\"{name}\" does not emit \"{event}\"."), attribute.span);
                continue;
            };
            let result = self.check_handler(attribute, context, event, &EventValues { value: value.clone(), checked: None });
            self.attempt(result);
        }
        for prop in target.iter().flat_map(|target| target.props.values()) {
            if !prop.optional && prop.default.is_none() && element.attribute(&prop.name).is_none() {
                self.report("missing-prop", format!("\"{name}\" needs the prop \"{}\".", prop.name), element.span);
            }
        }

        let mut filled: IndexSet<String> = IndexSet::new();
        for child in &element.children {
            let has_slot = |slot: &str| target.is_none_or(|target| target.slots.contains(slot));
            let Some(fill) = child.as_element().filter(|_| is_template_with(child, "slot")) else {
                if !has_slot(DEFAULT_SLOT) && !filled.contains(DEFAULT_SLOT) && !child.is_blank() {
                    self.report("unknown-slot", format!("\"{name}\" has no default slot."), child.span());
                    filled.insert(DEFAULT_SLOT.into());
                }
                self.visit(child, &filling);
                continue;
            };
            let Some(Meaning::Fill(slot)) = self.attempt(meaning_of(fill)) else { continue };
            if !has_slot(&slot) {
                self.report("unknown-slot", format!("\"{name}\" has no slot \"{slot}\"."), fill.span);
            }
            if filled.contains(&slot) {
                self.report("duplicate-fill", format!("Slot \"{slot}\" is filled twice."), fill.span);
            }
            filled.insert(slot);
            self.visit_all(&fill.children, &filling);
        }
    }

    fn check_instance_prop(&mut self, component: &str, attribute: &Attribute, context: &Context, target: Option<&Signature>) {
        let Attribute { name, value, span, .. } = attribute;
        let given = match value {
            AttributeValue::Expression { condition } => self.type_of_condition(condition, context, *span),
            _ => None,
        };
        let Some(target) = target else { return };
        let Some(prop) = target.props.get(name) else {
            return self.report("unknown-prop", format!("\"{component}\" has no prop \"{name}\"."), *span);
        };
        let expected = print_type(&prop.kind);
        let text = match value {
            AttributeValue::Expression { .. } => {
                let Some(given) = given else { return };
                if !is_assignable(&given.kind, &prop.kind) {
                    self.report("invalid-prop", format!("\"{name}\" is {expected} and cannot take {}.", describe(&given.kind)), *span);
                } else if given.optional && !prop.optional && prop.default.is_none() {
                    self.report("invalid-prop", format!("\"{name}\" is required, but the value may be missing."), *span);
                }
                return;
            }
            AttributeValue::Static { value } => Some(value.as_str()),
            AttributeValue::Bare => None,
        };
        if !accepts_text(&prop.kind, text) {
            self.report("invalid-prop", format!("\"{name}\" is {expected}."), *span);
        }
    }

    fn type_of_condition(&mut self, condition: &Condition, context: &Context, span: Option<Span>) -> Option<Member> {
        let found = self.type_of_path(&condition.path, context, span)?;
        if condition.negated { required(Type::Boolean) } else { Some(found) }
    }

    /// Without what a condition around it says that is there: `if="user.phone"` is about `user` too.
    fn narrowed(&self, path: &[String], found: Member, context: &Context) -> Member {
        // As far as something that is there goes, all is.
        let shared = |known: &Vec<String>| known.iter().zip(path).take_while(|(one, other)| one == other).count();
        let steps = context.present.iter().map(shared).max().unwrap_or(0);
        if !found.optional || steps == path.len() {
            return Member { optional: false, ..found };
        }
        if steps == 0 {
            return found;
        }
        resolve_path(&path[..steps], &context.scope, self.types)
            .and_then(|start| {
                let scope = Members::from_iter([(path[0].clone(), Member { optional: false, ..start })]);
                let rest: Vec<String> = path[..1].iter().chain(&path[steps..]).cloned().collect();
                resolve_path(&rest, &scope, self.types)
            })
            .unwrap_or(found)
    }

    fn type_of_path(&mut self, path: &[String], context: &Context, span: Option<Span>) -> Option<Member> {
        let found = resolve_path(path, &context.scope, self.types).map(|found| self.narrowed(path, found, context));
        // An undeclared type was already reported on its prop.
        let is_undeclared = context.scope.get(&path[0]).is_some_and(|start| unknown_type(&start.kind, self.types).is_some());
        if found.is_none() && !is_undeclared {
            self.report("unknown-path", format!("\"{}\" does not exist here.", print_path(path)), span);
        }
        found
    }
}

fn element_event(element: &ElementNode) -> EventValues {
    EventValues {
        value: if matches!(element.name.as_str(), "input" | "textarea" | "select") { required(Type::String) } else { None },
        checked: if element.name == "input" { required(Type::Boolean) } else { None },
    }
}

/// Whether text written in an attribute (`None` when bare) is a value of the type.
fn accepts_text(kind: &Type, text: Option<&str>) -> bool {
    match (kind, text) {
        (Type::Boolean, None | Some("true" | "false")) | (Type::String, Some(_)) => true,
        (Type::Number, Some(text)) => !text.is_empty() && number_length(text) == text.len(),
        (Type::Union { values }, Some(text)) => values.iter().any(|value| value == text),
        (Type::Rich { holds }, Some(text)) => rich_text_problem(text, *holds).is_none(),
        _ => false,
    }
}

fn validate_fixtures(source: &str, signature: &Signature, types: &TypeTable, content: Option<&ProjectContent>) -> Vec<String> {
    let cases: Value = match serde_json::from_str(source) {
        Ok(cases) => cases,
        Err(error) => return vec![format!("Not valid JSON: {error}")],
    };
    let Some(cases) = cases.as_object().filter(|cases| cases.contains_key("default")) else {
        return vec!["Fixtures are an object of named cases, and \"default\" is required.".into()];
    };

    let mut problems = Vec::new();
    for (name, fixture) in cases {
        let props = fixture.get("props").and_then(Value::as_object);
        let slots = fixture.get("slots");
        let memory = fixture.get("remembers");
        let (Some(fixture), Some(props), true) = (fixture.as_object(), props, [slots, memory].into_iter().flatten().all(Value::is_object)) else {
            problems.push(format!("\"{name}\" needs a \"props\" object and may have \"slots\" and \"remembers\", which are objects too."));
            continue;
        };
        if let Some(extra) = fixture.keys().find(|key| !["props", "slots", "remembers"].contains(&key.as_str())) {
            problems.push(format!("\"{name}\" has an unknown key \"{extra}\"."));
        }
        for prop in signature.props.values() {
            match props.get(&prop.name) {
                None if !prop.optional && prop.default.is_none() => problems.push(format!("\"{name}\" is missing the prop \"{}\".", prop.name)),
                Some(value) if unknown_type(&prop.kind, types).is_none() => value_problems(name, prop, value, types, content, &mut problems),
                _ => {}
            }
        }
        for key in props.keys().filter(|key| !signature.props.contains_key(*key)) {
            problems.push(format!("\"{name}\" sets \"{key}\", which is not a prop."));
        }
        for (key, value) in memory.and_then(Value::as_object).into_iter().flatten() {
            match signature.remembers.get(key) {
                None => problems.push(format!("\"{name}\" starts with \"{key}\", which the component does not remember.")),
                Some(Prop { kind, .. }) if !matches_type(value, kind, types) => {
                    problems.push(format!("\"{name}\": what it remembers as \"{key}\" is not a valid {}.", print_type(kind)));
                }
                _ => {}
            }
        }
        for (slot, content) in slots.and_then(Value::as_object).into_iter().flatten() {
            if !signature.slots.contains(slot) {
                problems.push(format!("\"{name}\" fills \"{slot}\", which is not a slot."));
            }
            if let Some(problem) = content.as_str().map_or(Some("it is not a string".into()), static_html_problem) {
                problems.push(format!("\"{name}\": the content of slot \"{slot}\" is not static HTML: {problem}"));
            }
        }
    }
    problems
}

/// A text must be right in every language, not only in the one on screen.
fn value_problems(name: &str, prop: &Prop, value: &Value, types: &TypeTable, content: Option<&ProjectContent>, problems: &mut Vec<String>) {
    let languages: &[String] = content.filter(|_| has_content(value)).map_or(&[], |content| &content.languages);
    let mut found: IndexMap<String, Vec<&str>> = IndexMap::new();
    if languages.is_empty() {
        found.extend(value_problem(prop, value, types, content, None).map(|problem| (problem, Vec::new())));
    }
    for language in languages {
        if let Some(problem) = value_problem(prop, value, types, content, Some(language)) {
            found.entry(problem).or_default().push(language);
        }
    }
    for (problem, wrong) in found {
        let place = if wrong.len() < languages.len() { format!(" ({})", wrong.join(", ")) } else { String::new() };
        problems.push(format!("\"{name}\": the prop \"{}\" {problem}{place}", prop.name));
    }
}

fn value_problem(prop: &Prop, value: &Value, types: &TypeTable, content: Option<&ProjectContent>, language: Option<&str>) -> Option<String> {
    let resolved = match resolve_content(value, content, language) {
        Ok(resolved) => resolved,
        Err(error) => return Some(format!("has no value. {error}")),
    };
    let expected = print_type(&prop.kind);
    if let (Type::Rich { holds }, Some(text)) = (&prop.kind, resolved.as_str())
        && let Some(problem) = rich_text_problem(text, *holds)
    {
        return Some(format!("is not a valid {expected}. {problem}"));
    }
    (!matches_type(&resolved, &prop.kind, types)).then(|| format!("is not a valid {expected}."))
}

fn static_html_problem(html: &str) -> Option<String> {
    parse(html).map_or_else(|error| Some(error.to_string()), |nodes| find_dynamic(&nodes))
}

fn find_dynamic(nodes: &[Node]) -> Option<String> {
    nodes.iter().find_map(|node| match node {
        Node::Expression(node) => Some(format!("it contains {{{}}}.", print_condition(&node.condition))),
        Node::Element(element) => {
            if element.name == "template" || element.name == "slot" || element.name == "chart" || element.name.contains('-') {
                return Some(format!("it contains <{}>.", element.name));
            }
            let is_dynamic =
                |attribute: &&Attribute| matches!(attribute.value, AttributeValue::Expression { .. }) || attribute.name.to_ascii_lowercase().starts_with("on");
            let dynamic = element.attributes.iter().find(is_dynamic);
            dynamic.map(|dynamic| format!("it contains the attribute \"{}\".", dynamic.name)).or_else(|| find_dynamic(&element.children))
        }
        _ => None,
    })
}

fn is_printable(kind: &Type) -> bool {
    matches!(kind, Type::String | Type::Number | Type::Union { .. })
}

fn same_member(a: Option<&Member>, b: Option<&Member>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => a.optional == b.optional && is_assignable(&a.kind, &b.kind) && is_assignable(&b.kind, &a.kind),
        (a, b) => a.is_none() && b.is_none(),
    }
}

fn describe(kind: &Type) -> String {
    format!("a value of type {}", print_type(kind))
}
