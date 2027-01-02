use std::collections::HashSet;
use std::fmt;

use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value, json};

use crate::apps::{Act, App, State, add_state, fill_state_params, print_app, prune_state, set_app, set_first, set_state, state_key, state_of};
use crate::ast::{Attribute, AttributeValue, ElementNode, Node, TextNode, VOID_ELEMENTS};
use crate::css::{is_one_declaration, width_limit};
use crate::diagnostics::FormatError;
use crate::expression::{EventArgument, is_camel_case, parse_condition, parse_handler, parse_loop};
use crate::json::print_json;
use crate::parser::{is_attribute_name, parse};
use crate::project::{ComponentSource, Edit, ProjectSource, diff_projects};
use crate::rename::{rename_component_in, uses_component};
use crate::serializer::{print_attribute, print_open_tag, serialize};
use crate::stylesheet::{Block, CssError, CssNode, Kind, Stylesheet};
use crate::text::{collapse, is_space, run, trim};
use crate::tree::{
    NodePath, TreeError, element_at, element_at_mut, indexed_children, insert_at, move_node, node_at, print_node_path, remove_at, require_content,
};
use crate::types::{Literal, Prop, Type, interface_ranges, parse_memory, parse_props, print_prop, print_type};
use crate::validate::{ProjectDiagnostic, RESERVED_VIEWS, is_component_name, is_view_name, validate_project};
use crate::views::{fill_params, prune_view, set_start, set_view};

/// Declarations to set by property; `None` removes one.
pub type Declarations = IndexMap<String, Option<String>>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum NewValue {
    Text(String),
    /// `true` writes the bare name.
    Flag(bool),
}

/// Changes to a component. In a list, every path refers to the document as the previous
/// operations left it.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Operation {
    /// Creates the component, or the view. `html` is its root element.
    Create {
        html: String,
        #[serde(default)]
        view: bool,
    },
    /// Creates an app, without any state yet.
    CreateApp,
    /// Makes an app of a component, with its name. What it has is the first state, called `main` if nothing else is said:
    /// its props are what the app needs, and its events what it tells.
    TurnIntoApp {
        state: Option<String>,
    },
    /// Changes what the app has: `needs`, `keeps`, `asks`, `tells` and `start`. `null` takes one away.
    SetApp {
        settings: Map<String, Value>,
    },
    /// Changes what a state of an app says: `title`, `description`, `path`, `params`, `keeps`, `on`, `ask`, `done` and `failed`. `null` takes one away.
    SetState {
        settings: Map<String, Value>,
    },
    /// Inserts markup before the child at `index`; at the end when it is omitted.
    Insert {
        parent: NodePath,
        index: Option<usize>,
        html: String,
    },
    /// `parent` and `index` refer to the document before the move.
    Move {
        node: NodePath,
        parent: NodePath,
        index: Option<usize>,
    },
    Remove {
        node: NodePath,
    },
    /// `"{path}"` binds an expression and `None` removes it.
    SetAttr {
        node: NodePath,
        name: String,
        #[serde(deserialize_with = "Option::deserialize")]
        value: Option<NewValue>,
    },
    /// Replaces a text or expression node, or the whole text of an element.
    SetText {
        node: NodePath,
        text: String,
    },
    /// Makes an element be of another kind, such as an `h1`, with all that it has.
    SetTag {
        node: NodePath,
        tag: String,
    },
    /// `media` is the query of an `@media` rule.
    SetStyle {
        selector: String,
        media: Option<String>,
        declarations: Declarations,
    },
    /// Creates or replaces a `@keyframes` rule, with the declarations of each step. `None` removes it.
    SetKeyframes {
        name: String,
        #[serde(deserialize_with = "Option::deserialize")]
        frames: Option<IndexMap<String, IndexMap<String, String>>>,
    },
    /// `fixture` is the value given to the cases that lack a required prop.
    AddProp {
        name: String,
        #[serde(rename = "type")]
        kind: String,
        #[serde(default)]
        optional: Option<bool>,
        default: Option<Literal>,
        #[serde(default, deserialize_with = "present")]
        fixture: Option<Value>,
    },
    /// Takes from another component or view the props that the markup uses and are not there yet, such as the ones of a
    /// layout, with their types and their example. `names` takes only those.
    CopyProps {
        from: String,
        #[serde(default)]
        names: Option<Vec<String>>,
    },
    /// Whether who uses the component can leave a prop out.
    SetProp {
        name: String,
        optional: bool,
    },
    /// Takes away a prop that the markup does not use, with its values here and where the component is used.
    RemoveProp {
        name: String,
    },
    /// Declares something that the component remembers by itself, or changes it. Without `type`, it forgets it.
    SetMemory {
        name: String,
        #[serde(rename = "type", deserialize_with = "Option::deserialize")]
        kind: Option<String>,
        /// The value that it starts with.
        default: Option<Literal>,
    },
    /// Adds a value to a string union prop, creating the prop (which then needs `default`)
    /// and its `data-*` attribute on `node`, the root by default.
    AddVariant {
        prop: String,
        value: String,
        default: Option<String>,
        node: Option<NodePath>,
        declarations: Option<Declarations>,
    },
    /// Creates or replaces a fixture case; `None` removes it.
    SetFixture {
        name: String,
        #[serde(deserialize_with = "Option::deserialize")]
        fixture: Option<NewFixture>,
    },
    /// Changes what the view has in `views.json`: `title`, `path`, `params`, `state` and `on`. `null` takes one away.
    SetView {
        settings: Map<String, Value>,
    },
    /// Writes the code of the view, which runs in the browser with the events that `on` does not say. `null` takes it away.
    SetCode {
        code: Option<String>,
    },
    /// Makes the view the first one that is shown.
    SetStart,
    /// Creates or replaces a shared type. A member name ending in `?` is optional.
    SetType {
        name: String,
        members: IndexMap<String, String>,
    },
}

impl Operation {
    /// As it is in `op`.
    pub fn name(&self) -> &'static str {
        match self {
            Self::Create { .. } => "create",
            Self::CreateApp => "createApp",
            Self::TurnIntoApp { .. } => "turnIntoApp",
            Self::SetApp { .. } => "setApp",
            Self::SetState { .. } => "setState",
            Self::Insert { .. } => "insert",
            Self::Move { .. } => "move",
            Self::Remove { .. } => "remove",
            Self::SetAttr { .. } => "setAttr",
            Self::SetText { .. } => "setText",
            Self::SetTag { .. } => "setTag",
            Self::SetStyle { .. } => "setStyle",
            Self::SetKeyframes { .. } => "setKeyframes",
            Self::AddProp { .. } => "addProp",
            Self::CopyProps { .. } => "copyProps",
            Self::SetProp { .. } => "setProp",
            Self::RemoveProp { .. } => "removeProp",
            Self::SetMemory { .. } => "setMemory",
            Self::AddVariant { .. } => "addVariant",
            Self::SetFixture { .. } => "setFixture",
            Self::SetView { .. } => "setView",
            Self::SetCode { .. } => "setCode",
            Self::SetStart => "setStart",
            Self::SetType { .. } => "setType",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct NewFixture {
    pub props: Map<String, Value>,
    pub slots: Option<Map<String, Value>>,
    pub remembers: Option<Map<String, Value>>,
}

/// `null` is a value too, and not the same as nothing.
fn present<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OperationError {
    pub index: usize,
    pub message: String,
}

impl fmt::Display for OperationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for OperationError {}

/// Why an operation cannot be applied.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem(pub String);

impl From<FormatError> for Problem {
    fn from(error: FormatError) -> Self {
        Self(error.0.message)
    }
}

impl From<TreeError> for Problem {
    fn from(error: TreeError) -> Self {
        Self(error.0)
    }
}

impl From<CssError> for Problem {
    fn from(error: CssError) -> Self {
        Self(error.to_string())
    }
}

fn fail<T>(message: impl Into<String>) -> Result<T, Problem> {
    Err(Problem(message.into()))
}

#[derive(Clone, Debug, Serialize)]
pub struct OperationResult {
    pub project: ProjectSource,
    /// What changed, file by file. `invert_edits` gives the undo.
    pub edits: Vec<Edit>,
    /// Problems that the operations introduced. A caller should not save when there are any.
    pub introduced: Vec<ProjectDiagnostic>,
}

/// Applies operations to one component.
pub fn apply_operations(project: &ProjectSource, component: &str, operations: &[Operation]) -> Result<OperationResult, OperationError> {
    let mut current = project.clone();
    for (index, operation) in operations.iter().enumerate() {
        apply_one(&mut current, component, operation).map_err(|Problem(message)| OperationError { index, message })?;
    }
    // An event or a prop that is gone takes with it what was connected.
    if !current.views.is_empty()
        && let Some(view) = validate_project(&current).signatures.get(component).filter(|signature| signature.is_view)
        && let Ok(views) = prune_view(&current.views, view)
    {
        current.views = views;
    }
    if let Some((app, state)) = state_of(component)
        && let Some(text) = current.apps.get(app)
        && let Some(signature) = validate_project(&current).signatures.get(component)
        && let Ok(text) = prune_state(text, state, signature)
    {
        current.apps.insert(app.into(), text);
    }
    Ok(OperationResult { edits: diff_projects(project, &current), introduced: introduced_problems(project, &current), project: current })
}

/// Problems of a project that another version of it did not have.
pub fn introduced_problems(before: &ProjectSource, after: &ProjectSource) -> Vec<ProjectDiagnostic> {
    let identify = |found: &ProjectDiagnostic| (found.file.clone(), found.diagnostic.code, found.diagnostic.message.clone());
    let known: HashSet<_> = validate_project(before).diagnostics.iter().map(identify).collect();
    validate_project(after).diagnostics.into_iter().filter(|found| !known.contains(&identify(found))).collect()
}

fn apply_one(project: &mut ProjectSource, name: &str, operation: &Operation) -> Result<(), Problem> {
    if let Operation::SetType { name, members } = operation {
        project.types = set_type(&project.types, name, members)?;
        return Ok(());
    }
    if matches!(operation, Operation::CreateApp | Operation::SetApp { .. }) {
        return change_app(project, name, operation);
    }
    if let Operation::TurnIntoApp { state } = operation {
        *project = turn_into_app(project, name, state.as_deref().unwrap_or("main"))?;
        return Ok(());
    }
    let of_app = state_of(name).filter(|(app, _)| project.apps.contains_key(*app));
    if let Some((app, state)) = of_app
        && change_state(project, name, app, state, operation)?
    {
        return Ok(());
    }
    if matches!(operation, Operation::SetState { .. }) {
        return fail(if project.views.is_empty() && !project.components.values().any(|source| is_view(&source.html)) {
            format!("There is no state \"{name}\": it is written with its app, as checkout/cart.")
        } else {
            "This design has views, and not apps: use setView.".into()
        });
    }
    if !project.apps.is_empty() && matches!(operation, Operation::SetView { .. } | Operation::Create { view: true, .. }) {
        return fail(
            "This design has apps, and not views. A state of an app is created with \"create\" on its name, as checkout/cart, and setState says what it does.",
        );
    }
    if matches!(operation, Operation::SetView { .. } | Operation::SetCode { .. } | Operation::SetStart) {
        let is_view = project.components.get(name).is_some_and(|source| is_view(&source.html));
        if !is_view {
            return fail(format!("There is no view \"{name}\"."));
        }
        if let Operation::SetCode { code } = operation {
            let code = code.as_deref().unwrap_or_default().trim_end();
            project.components[name].code = if code.is_empty() { String::new() } else { format!("{code}\n") };
            return Ok(());
        }
        let changed = if let Operation::SetView { settings } = operation { set_view(&project.views, name, settings) } else { set_start(&project.views, name) };
        project.views = changed.map_err(Problem)?;
        if matches!(operation, Operation::SetView { settings } if settings.contains_key("params")) {
            project.views = fill_params(&project.views, name, &validate_project(project).signatures).map_err(Problem)?;
        }
        return Ok(());
    }
    if let Operation::Create { html, view } = operation {
        if project.components.contains_key(name) || project.apps.contains_key(name) {
            return fail(format!("\"{name}\" already exists."));
        }
        if let Some((app, _)) = state_of(name) {
            return fail(format!("There is no app \"{app}\". Create it first, with \"createApp\" on its name."));
        }
        if !view && !is_component_name(name) {
            return fail(format!("\"{name}\" must be kebab-case with a hyphen."));
        }
        if !is_view_name(name) {
            return fail(format!("\"{name}\" must be kebab-case, as user-detail. These are not names of views: {}.", RESERVED_VIEWS.join(", ")));
        }
        project.components.insert(name.into(), new_source(if *view { "view" } else { "component" }, name, html)?);
        return Ok(());
    }
    if let Operation::RemoveProp { name: prop } = operation {
        return remove_prop(project, name, prop);
    }
    if let Operation::CopyProps { from, names } = operation {
        return copy_props(project, name, from, names.as_deref());
    }
    let Some(source) = project.components.get_mut(name) else {
        return fail(format!("There is no component \"{name}\". Start with the operation \"create\"."));
    };
    change_component(source, operation)
}

fn change_app(project: &mut ProjectSource, name: &str, operation: &Operation) -> Result<(), Problem> {
    if let Operation::SetApp { settings } = operation {
        let Some(text) = project.apps.get_mut(name) else { return fail(format!("There is no app \"{name}\". Start with the operation \"createApp\".")) };
        *text = set_app(text, settings).map_err(Problem)?;
        return Ok(());
    }
    if project.apps.contains_key(name) || project.components.contains_key(name) {
        return fail(format!("\"{name}\" already exists."));
    }
    if !is_view_name(name) {
        return fail(format!("\"{name}\" must be kebab-case, as contact-form. To be inside of another app, it needs a hyphen."));
    }
    if !project.views.is_empty() || project.components.values().any(|source| is_view(&source.html) && source.html.contains("view=")) {
        return fail("This design has views. Turn them into an app first, with: onesight <components directory> --to-apps");
    }
    project.apps.insert(name.into(), "{}\n".into());
    Ok(())
}

/// An app with the name of a component, which is its first state. One that remembers something stays as a component inside of it:
/// a state does not remember, and starts again each time.
fn turn_into_app(project: &ProjectSource, name: &str, state: &str) -> Result<ProjectSource, Problem> {
    let (Some(source), None) = (project.components.get(name), state_of(name)) else { return fail(format!("There is no component \"{name}\".")) };
    if !project.views.is_empty() || project.components.values().any(|source| is_view(&source.html) && source.html.contains("view=")) {
        return fail("This design has views. Turn them into an app first, with: onesight <components directory> --to-apps");
    }
    if !is_view_name(state) || state == name {
        return fail(format!("\"{state}\" must be kebab-case, as form, and not the name of the app."));
    }
    let analysis = validate_project(project);
    let Some(signature) = analysis.signatures.get(name) else { return fail(format!("\"{name}\" has errors. Correct them first.")) };
    if !signature.slots.is_empty() {
        return fail(format!("Others go inside \"{name}\", and nothing goes inside of an app from outside."));
    }
    let is_user = |user: &&String| state_of(user).is_none() && *user != name && uses_component(&project.components[*user], name);
    if let Some(user) = project.components.keys().find(is_user) {
        return fail(format!("\"{user}\" uses it, and a component does not have apps inside. It can have a slot, and the state puts the app there."));
    }

    let mut app = App { start: Some(state.into()), ..App::default() };
    for prop in signature.props.values() {
        let key = if prop.optional && prop.default.is_none() { format!("{}?", prop.name) } else { prop.name.clone() };
        app.needs.insert(key, format!("{}{}", print_type(&prop.kind), print_default(prop.default.as_ref())));
    }
    let mut first = State::default();
    for (event, argument) in &signature.events {
        app.tells.insert(event.clone(), argument.as_ref().map(|argument| print_type(&argument.kind)));
        let value = argument.as_ref().map(|_| json!("$value"));
        first.on.insert(event.clone(), Act { tell: Some(event.clone()), value, ..Act::default() });
    }
    app.states.insert(state.into(), first);

    let mut result = project.clone();
    result.components.shift_remove(name);
    let as_state = |html: &str| {
        update_root(html, |root| {
            if let Some(attribute) = root.attributes.iter_mut().find(|attribute| attribute.name == "component") {
                "state".clone_into(&mut attribute.name);
                attribute.value = AttributeValue::Static { value: state.into() };
                attribute.raw = None;
            }
            Ok(())
        })
    };
    if signature.remembers.is_empty() {
        result.components.insert(state_key(name, state), ComponentSource { html: as_state(&source.html)?, ..source.clone() });
    } else {
        let inner = format!("{name}-{state}");
        if project.components.contains_key(&inner) || project.apps.contains_key(&inner) {
            return fail(format!("\"{name}\" remembers something, so it would be \"{inner}\" inside of the app, and there is already one."));
        }
        let given: String = signature.props.keys().map(|prop| format!(" {prop}=\"{{{prop}}}\"")).collect();
        let heard: String =
            signature.events.iter().map(|(event, argument)| format!(" on-{event}=\"{event}({})\"", if argument.is_some() { "$value" } else { "" })).collect();
        let html = update_root(&source.html, |root| {
            root.attributes.retain(|attribute| attribute.name != "remembers");
            root.children.clear();
            Ok(insert_at(root, &[], 0, parse(&format!("<{inner}{given}{heard}></{inner}>"))?, "")?)
        })?;
        let fixtures = update_fixtures(&source.fixtures, |cases| {
            for case in cases.values_mut().filter_map(Value::as_object_mut) {
                case.shift_remove("remembers");
            }
        })?;
        result.components.insert(state_key(name, state), ComponentSource { html: as_state(&html)?, css: String::new(), fixtures, code: String::new() });
        result.components.insert(inner.clone(), rename_component_in(source, name, &inner));
    }
    result.apps.insert(name.into(), print_app(&app));
    Ok(result)
}

/// Whether the operation is one of a state. The others are the ones of any component.
fn change_state(project: &mut ProjectSource, name: &str, app: &str, state: &str, operation: &Operation) -> Result<bool, Problem> {
    let is_there = project.components.contains_key(name);
    let text = project.apps.get(app).cloned().unwrap_or_default();
    let text = match operation {
        Operation::Create { html, .. } => {
            if is_there {
                return fail(format!("\"{name}\" already exists."));
            }
            if !is_view_name(state) || state == app {
                return fail(format!("\"{state}\" must be kebab-case, as sign-in, and not the name of its app."));
            }
            project.components.insert(name.into(), new_source("state", state, html)?);
            add_state(&text, state)
        }
        _ if !is_there => return fail(format!("There is no state \"{name}\". Start with the operation \"create\".")),
        Operation::SetState { settings } => {
            let text = set_state(&text, state, settings).map_err(Problem)?;
            if settings.contains_key("params") {
                project.apps.insert(app.into(), text.clone());
                fill_state_params(&text, app, state, &validate_project(project).signatures)
            } else {
                Ok(text)
            }
        }
        Operation::SetStart => set_first(&text, state),
        _ => return Ok(false),
    };
    project.apps.insert(app.into(), text.map_err(Problem)?);
    Ok(true)
}

fn new_source(kind: &str, name: &str, html: &str) -> Result<ComponentSource, Problem> {
    let mut nodes = parse(&format!("<template {kind}=\"{name}\"></template>"))?;
    if let Some(Node::Element(root)) = nodes.first_mut() {
        insert_at(root, &[], 0, parse(html)?, "")?;
    }
    let fixtures = print_json(&json!({ "default": { "props": {} } }));
    Ok(ComponentSource { html: serialize(&nodes) + "\n", css: String::new(), fixtures, code: String::new() })
}

fn change_component(source: &mut ComponentSource, operation: &Operation) -> Result<(), Problem> {
    let html = &source.html;
    let end = |root: &ElementNode, parent: &[usize]| element_at(root, parent).map(|parent| indexed_children(parent).count());
    match operation {
        Operation::Insert { parent, index, html: added } => {
            source.html = update_root(html, |root| {
                let nodes = parse(added)?;
                let index = index.map_or_else(|| end(root, parent), Ok)?;
                Ok(insert_at(root, parent, index, nodes, "")?)
            })?;
        }
        Operation::Move { node, parent, index } => {
            source.html = update_root(html, |root| {
                let index = index.map_or_else(|| end(root, parent), Ok)?;
                Ok(move_node(root, node, parent, index)?)
            })?;
        }
        Operation::Remove { node } => source.html = update_root(html, |root| Ok(remove_at(root, node)?))?,
        Operation::SetAttr { node, name, value } => {
            source.html = update_root(html, |root| set_attribute(element_at_mut(root, node)?, name, value.as_ref()))?;
        }
        Operation::SetText { node, text } => source.html = update_root(html, |root| set_text(root, node, text))?,
        Operation::SetTag { node, tag } => source.html = update_root(html, |root| set_tag(element_at_mut(root, node)?, tag))?,
        Operation::SetStyle { selector, media, declarations } => {
            source.css = set_style(&source.css, selector, media.as_deref(), declarations)?;
        }
        Operation::SetKeyframes { name, frames } => source.css = set_keyframes(&source.css, name, frames.as_ref())?,
        Operation::AddProp { name, kind, optional, default, fixture } => {
            add_prop(source, name, kind, optional.unwrap_or(false), default.as_ref(), fixture.as_ref())?;
        }
        Operation::SetProp { name, optional } => {
            source.html = update_props(&source.html, |props| {
                let Some(prop) = props.iter_mut().find(|prop| prop.name == *name) else { return fail(format!("There is no prop \"{name}\".")) };
                if prop.default.is_some() {
                    return fail(format!("\"{name}\" has a default, so it can be left out already."));
                }
                prop.optional = *optional;
                Ok(())
            })?;
        }
        Operation::SetMemory { name, kind, default } => set_memory(source, name, kind.as_deref(), default.as_ref())?,
        Operation::AddVariant { prop, value, default, node, declarations } => {
            add_variant(source, prop, value, default.as_deref(), node.as_deref(), declarations.as_ref())?;
        }
        Operation::SetFixture { name, fixture } => {
            source.fixtures = update_fixtures(&source.fixtures, |cases| {
                let Some(NewFixture { props, slots, remembers }) = fixture else {
                    cases.shift_remove(name);
                    return;
                };
                let mut case = json!({ "props": props });
                if let Some(slots) = slots {
                    case["slots"] = Value::Object(slots.clone());
                }
                if let Some(remembers) = remembers {
                    case["remembers"] = Value::Object(remembers.clone());
                }
                cases.insert(name.clone(), case);
            })?;
        }
        Operation::Create { .. }
        | Operation::CreateApp
        | Operation::TurnIntoApp { .. }
        | Operation::SetApp { .. }
        | Operation::SetState { .. }
        | Operation::CopyProps { .. }
        | Operation::RemoveProp { .. }
        | Operation::SetView { .. }
        | Operation::SetCode { .. }
        | Operation::SetStart
        | Operation::SetType { .. } => {
            return fail("This operation is not of a component.");
        }
    }
    Ok(())
}

fn update_root(html: &str, update: impl FnOnce(&mut ElementNode) -> Result<(), Problem>) -> Result<String, Problem> {
    let mut nodes = parse(html)?;
    update(find_root(&mut nodes)?)?;
    Ok(serialize(&nodes))
}

fn find_root(nodes: &mut [Node]) -> Result<&mut ElementNode, TreeError> {
    let roots = nodes.iter_mut().filter_map(|node| if let Node::Element(element) = node { Some(element) } else { None });
    let mut roots = roots.filter(|element| ["component", "view", "state"].iter().any(|kind| element.attribute(kind).is_some()));
    roots.next().ok_or_else(|| TreeError::new("The file has no <template component=\"…\"> or <template view=\"…\">."))
}

/// Whether the text of a component is the one of a view, or of a state of an app.
pub fn is_view(html: &str) -> bool {
    parse(html).is_ok_and(|mut nodes| find_root(&mut nodes).is_ok_and(|root| root.attribute("component").is_none()))
}

fn set_tag(element: &mut ElementNode, tag: &str) -> Result<(), Problem> {
    let is_plain = |name: &str| !name.contains('-') && !matches!(name, "template" | "slot") && !VOID_ELEMENTS.contains(&name);
    if !is_plain(&element.name) {
        return fail(format!("<{}> cannot be another element. Remove it and insert the new one.", element.name));
    }
    if !is_plain(tag) || !tag.starts_with(|c: char| c.is_ascii_lowercase()) || !tag.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()) {
        return fail(format!("\"{tag}\" is not an element that has content."));
    }
    element.name = tag.into();
    element.raw_close = None;
    Ok(())
}

fn set_attribute(element: &mut ElementNode, name: &str, value: Option<&NewValue>) -> Result<(), Problem> {
    let index = element.attributes.iter().position(|attribute| attribute.name == name);
    let Some(value) = value else {
        let Some(index) = index else { return fail(format!("<{}> has no attribute \"{name}\".", element.name)) };
        element.attributes.remove(index);
        return Ok(());
    };
    if !is_attribute_name(name) {
        return fail(format!("\"{name}\" is not a valid attribute name."));
    }
    // Keep the attribute on its line, or put it where the last one is.
    let neighbor = index.map_or_else(|| element.attributes.last(), |index| element.attributes.get(index));
    let raw = neighbor.and_then(|attribute| attribute.raw.as_deref()).unwrap_or_default();
    let lead = match run(raw, is_space) {
        0 => " ",
        length => &raw[..length],
    };
    let mut attribute = Attribute { name: name.into(), value: attribute_value(value)?, raw: None, span: None };
    attribute.raw = Some(format!("{lead}{}", print_attribute(&attribute)));
    match index {
        Some(index) => element.attributes[index] = attribute,
        None => element.attributes.push(attribute),
    }
    Ok(())
}

fn attribute_value(value: &NewValue) -> Result<AttributeValue, Problem> {
    let NewValue::Text(value) = value else { return Ok(AttributeValue::Bare) };
    let inner = value.strip_prefix('{').and_then(|text| text.strip_suffix('}')).filter(|text| !text.contains(['{', '}']));
    let Some(inner) = inner else { return Ok(AttributeValue::Static { value: value.clone() }) };
    match parse_condition(inner) {
        Some(condition) => Ok(AttributeValue::Expression { condition }),
        None => fail(format!("{value} is not a property path, optionally negated.")),
    }
}

fn set_text(root: &mut ElementNode, path: &[usize], text: &str) -> Result<(), Problem> {
    let nodes = parse(text)?;
    if nodes.iter().any(|node| !matches!(node, Node::Text(_) | Node::Expression(_))) {
        return fail("setText only takes text and {expressions}. Use insert for markup.");
    }
    let Some((_, parent_path)) = path.split_last() else { return fail("The component needs a root element, not text.") };
    let raw = match node_at(root, path)? {
        Node::Element(element) => {
            require_content(element)?;
            if element.children.iter().any(|child| matches!(child, Node::Element(_))) {
                let path = print_node_path(path);
                return fail(format!("Node {path} contains elements. Set the text of one of its children, or remove them."));
            }
            element_at_mut(root, path)?.children = nodes;
            return Ok(());
        }
        Node::Comment(_) => return fail(format!("Node {} is a comment.", print_node_path(path))),
        Node::Text(text) => text.raw.clone().unwrap_or_default(),
        Node::Expression(_) => String::new(),
    };
    // The spaces around the text stay.
    let start = run(&raw, is_space);
    let end = raw.trim_end_matches(is_space).len().max(start);
    let edge = |text: &str| (!text.is_empty()).then(|| Node::Text(TextNode::plain(text)));
    let replacement = edge(&raw[..start]).into_iter().chain(nodes).chain(edge(&raw[end..]));
    let parent = element_at_mut(root, parent_path)?;
    let at = crate::tree::child_at(parent, path[path.len() - 1]).ok_or_else(|| Problem("There is no such node.".into()))?;
    parent.children.splice(at..=at, replacement);
    Ok(())
}

/// Sets declarations of one rule, and creates it if needed. `None` removes one.
pub fn set_style(css: &str, selector: &str, media: Option<&str>, declarations: &Declarations) -> Result<String, Problem> {
    let only = Stylesheet::parse(&format!("{selector}{{}}"))?;
    if !matches!(&only.root.nodes[..], [node] if node.selector().is_some() && node.nodes().is_empty()) {
        return fail(format!("\"{selector}\" is not one selector."));
    }
    if let Some(media) = media
        && media.contains(['{', '}', ';'])
    {
        return fail(format!("\"{media}\" is not a media query."));
    }
    let mut sheet = Stylesheet::parse(css)?;
    let name = collapse(selector);
    let is_rule = |node: &CssNode| node.selector().is_some_and(|selector| collapse(selector) == name);
    let media_at = media.map(|media| media_block(&mut sheet, media, &is_rule));
    let container = match media_at {
        Some(at) => sheet.root.nodes[at].block.get_or_insert_default(),
        None => &mut sheet.root,
    };

    let mut rule = container.nodes.iter().rposition(is_rule);
    let mut is_new = false;
    let indent = if media_at.is_some() { "\n  " } else { "\n" };
    for (property, value) in declarations {
        let nodes = rule.and_then(|at| container.nodes[at].block.as_mut()).map(|block| &mut block.nodes);
        let existing = nodes.as_ref().and_then(|nodes| nodes.iter().rposition(|node| node.as_declaration().is_some_and(|(name, _)| name == property)));
        let Some(value) = value else {
            let (Some(nodes), Some(existing)) = (nodes, existing) else { return fail(format!("\"{selector}\" does not set \"{property}\".")) };
            nodes.remove(existing);
            continue;
        };
        let text = trim(value);
        let short = text.strip_suffix("!important");
        let (text, is_important) = (short.map_or(text, |text| text.trim_end_matches(is_space)), short.is_some());
        if let (Some(nodes), Some(existing)) = (nodes, existing) {
            if let Kind::Declaration { value, important, .. } = &mut nodes[existing].kind {
                value.set(text);
                *important = is_important;
            }
            continue;
        }
        let at = *rule.get_or_insert_with(|| {
            is_new = true;
            let mut node = CssNode::rule(&name);
            node.before = Some(if media_at.is_none() && container.nodes.is_empty() { String::new() } else { indent.into() });
            node.between = Some(" ".into());
            node.block = Some(Block { nodes: Vec::new(), after: Some(indent.into()), semicolon: Some(true) });
            container.append(node);
            container.nodes.len() - 1
        });
        let mut declaration = CssNode::declaration(property, text, is_important);
        if is_new {
            declaration.before = Some(format!("{indent}  "));
        }
        container.nodes[at].block.get_or_insert_default().append(declaration);
    }

    let is_empty = |node: &CssNode| node.nodes().is_empty();
    match (media_at, rule) {
        (Some(media_at), rule) => {
            if let (Some(rule), Some(block)) = (rule, &mut sheet.root.nodes[media_at].block)
                && is_empty(&block.nodes[rule])
            {
                block.nodes.remove(rule);
            }
            if is_empty(&sheet.root.nodes[media_at]) {
                sheet.remove(media_at);
            }
        }
        (None, Some(rule)) if is_empty(&sheet.root.nodes[rule]) => drop(sheet.remove(rule)),
        _ => {}
    }

    let result = sheet.to_string();
    // Values are printed as given: make sure that none of them closed the rule.
    for (property, value) in declarations {
        if let Some(value) = value
            && !is_one_declaration(property, value)?
        {
            return fail(format!("\"{property}: {value}\" is not one CSS declaration."));
        }
    }
    Stylesheet::parse(&result)?;
    Ok(if result.is_empty() || result.ends_with('\n') { result } else { result + "\n" })
}

/// Creates, replaces or removes a `@keyframes` rule.
fn set_keyframes(css: &str, name: &str, frames: Option<&IndexMap<String, IndexMap<String, String>>>) -> Result<String, Problem> {
    let is_name =
        !name.starts_with(|c: char| c.is_ascii_digit()) && !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !is_name {
        return fail(format!("\"{name}\" is not the name of an animation."));
    }
    let mut sheet = Stylesheet::parse(css)?;
    let found = sheet.root.nodes.iter().rposition(|node| node.is_keyframes() && node.as_at_rule().is_some_and(|(_, params)| params == name));
    let Some(frames) = frames else {
        let Some(at) = found else { return fail(format!("There is no animation \"{name}\".")) };
        sheet.remove(at);
        return Ok(sheet.to_string());
    };
    if frames.is_empty() {
        return fail(format!("The animation \"{name}\" has no steps."));
    }
    let mut text = format!("@keyframes {name} {{");
    for (step, declarations) in frames {
        let is_step = |step: &str| {
            let step = step.trim();
            step == "from"
                || step == "to"
                || step.strip_suffix('%').is_some_and(|number| number.parse::<f64>().is_ok_and(|number| (0.0..=100.0).contains(&number)))
        };
        if !step.split(',').all(is_step) {
            return fail(format!("\"{step}\" is not a step of an animation: write \"from\", \"to\" or \"50%\"."));
        }
        text += &format!("\n  {} {{", collapse(step));
        for (property, value) in declarations {
            if !is_one_declaration(property, value)? {
                return fail(format!("\"{property}: {value}\" is not one CSS declaration."));
            }
            text += &format!("\n    {property}: {};", trim(value));
        }
        text += "\n  }";
    }
    text += "\n}";
    let mut node = Stylesheet::parse(&text)?.root.nodes.remove(0);
    if let Some(at) = found {
        node.before = sheet.root.nodes[at].before.take();
        sheet.root.nodes[at] = node;
    } else {
        node.before = Some(if sheet.root.nodes.is_empty() { "" } else { "\n\n" }.into());
        sheet.root.append(node);
    }
    let result = sheet.to_string();
    Ok(if result.ends_with('\n') { result } else { result + "\n" })
}

/// Where the `@media` rule for a query is, after creating it if needed.
fn media_block(sheet: &mut Stylesheet, media: &str, is_rule: &impl Fn(&CssNode) -> bool) -> usize {
    let query = collapse(media);
    let nodes = &sheet.root.nodes;
    let is_media = |node: &CssNode| node.as_at_rule().is_some_and(|(name, params)| name == "media" && collapse(params) == query);
    // A new rule only wins over the one for every width if it goes after it.
    let plain = nodes.iter().rposition(is_rule);
    let is_after = |at: usize| plain.is_none_or(|plain| at > plain);
    let blocks: Vec<usize> = (0..nodes.len()).filter(|at| is_media(&nodes[*at])).collect();
    let found = blocks.iter().find(|at| nodes[**at].nodes().iter().any(is_rule)).or_else(|| blocks.iter().rfind(|at| is_after(**at)));
    if let Some(at) = found {
        return *at;
    }
    let mut node = CssNode::at_rule("media", &query, Vec::new());
    node.before = Some("\n".into());
    node.between = Some(" ".into());
    if let Some(block) = &mut node.block {
        block.after = Some("\n".into());
    }
    // And before the ones for narrower screens, which have to win over it.
    let is_narrower = |node: &CssNode, limit: f64| {
        node.as_at_rule().is_some_and(|(name, params)| name == "media" && width_limit(params).is_some_and(|narrow| narrow < limit))
    };
    let narrower = width_limit(media).and_then(|limit| (0..nodes.len()).find(|at| is_after(*at) && is_narrower(&nodes[*at], limit)));
    if let Some(at) = narrower {
        if at == 0 {
            node.before = Some(String::new());
            sheet.root.nodes[0].before = sheet.root.nodes.get(1).and_then(|next| next.before.clone());
        }
        sheet.root.nodes.insert(at, node);
        return at;
    }
    if nodes.is_empty() {
        node.before = Some(String::new());
    }
    sheet.root.append(node);
    sheet.root.nodes.len() - 1
}

fn print_default(default: Option<&Literal>) -> String {
    default.map_or(String::new(), |default| match default {
        Literal::Text(text) => format!(" = '{text}'"),
        Literal::Number(number) => format!(" = {}", crate::json::print_number(*number)),
        Literal::Flag(flag) => format!(" = {flag}"),
    })
}

/// The markup that still uses what it forgets is a problem of the result.
fn set_memory(source: &mut ComponentSource, name: &str, kind: Option<&str>, default: Option<&Literal>) -> Result<(), Problem> {
    let Some(kind) = kind else {
        source.html = update_declared(&source.html, "remembers", |memory| {
            let before = memory.len();
            memory.retain(|one| one.name != name);
            if memory.len() == before { fail(format!("The component does not remember \"{name}\".")) } else { Ok(()) }
        })?;
        source.fixtures = update_fixtures(&source.fixtures, |cases| {
            for case in cases.values_mut().filter_map(Value::as_object_mut) {
                let Some(memory) = case.get_mut("remembers").and_then(Value::as_object_mut) else { continue };
                memory.shift_remove(name);
                if memory.is_empty() {
                    case.shift_remove("remembers");
                }
            }
        })?;
        return Ok(());
    };
    let text = format!("{name}: {kind}{}", print_default(default));
    let mut declared = parse_memory(&text)?;
    let (Some(new), true) = (declared.pop(), declared.is_empty()) else { return fail(format!("\"{text}\" is not one thing.")) };
    source.html = update_declared(&source.html, "remembers", |memory| {
        match memory.iter_mut().find(|one| one.name == new.name) {
            Some(known) => *known = new,
            None => memory.push(new),
        }
        Ok(())
    })?;
    Ok(())
}

fn add_prop(source: &mut ComponentSource, name: &str, kind: &str, optional: bool, default: Option<&Literal>, fixture: Option<&Value>) -> Result<(), Problem> {
    let text = format!("{name}{}: {kind}{}", if optional { "?" } else { "" }, print_default(default));
    let mut props = parse_props(&text)?;
    let (Some(prop), true) = (props.pop(), props.is_empty()) else { return fail(format!("\"{text}\" is not one prop.")) };
    let name = prop.name.clone();
    let is_required = !prop.optional && prop.default.is_none();
    let html = update_props(&source.html, |props| {
        props.push(prop);
        Ok(())
    })?;
    if is_required {
        let Some(value) = fixture else {
            return fail(format!("\"{name}\" is required: give \"fixture\", its value in the existing fixtures."));
        };
        source.fixtures = update_fixtures(&source.fixtures, |cases| {
            for props in cases.values_mut().filter_map(|case| case.get_mut("props")).filter_map(Value::as_object_mut) {
                props.entry(&name).or_insert_with(|| value.clone());
            }
        })?;
    }
    source.html = html;
    Ok(())
}

fn copy_props(project: &mut ProjectSource, component: &str, from: &str, names: Option<&[String]>) -> Result<(), Problem> {
    let missing = |name: &str| Problem(format!("There is no component \"{name}\"."));
    let given = project.components.get(from).ok_or_else(|| missing(from))?;
    let known = props_of(&given.html)?;
    if let Some(unknown) = names.into_iter().flatten().find(|name| !known.iter().any(|prop| prop.name == **name)) {
        return fail(format!("\"{from}\" has no prop \"{unknown}\"."));
    }
    let cases: Value = serde_json::from_str(&given.fixtures).unwrap_or_default();
    let case = cases.get("default").or_else(|| cases.as_object()?.values().next());
    let example = case.and_then(|case| case["props"].as_object()).cloned().unwrap_or_default();

    let source = project.components.get_mut(component).ok_or_else(|| missing(component))?;
    let mut own = props_of(&source.html)?;
    update_declared(&source.html, "remembers", |memory| {
        own.append(&mut memory.clone());
        Ok(())
    })?;
    let mut used = HashSet::new();
    for node in &parse(&source.html)? {
        collect_names(node, &[], &mut used);
    }
    let is_wanted = |prop: &Prop| names.map_or_else(|| used.contains(&prop.name), |names| names.contains(&prop.name));
    let copied: Vec<Prop> = known.into_iter().filter(|prop| is_wanted(prop) && !own.iter().any(|other| other.name == prop.name)).collect();
    if copied.is_empty() {
        return fail(format!("There is nothing to take from \"{from}\": the markup uses no prop of it that is missing here."));
    }
    source.fixtures = update_fixtures(&source.fixtures, |cases| {
        for props in cases.values_mut().filter_map(|case| case.get_mut("props")).filter_map(Value::as_object_mut) {
            for name in copied.iter().map(|prop| &prop.name) {
                if let Some(value) = example.get(name).filter(|_| !props.contains_key(name)) {
                    props.insert(name.clone(), value.clone());
                }
            }
        }
    })?;
    source.html = update_props(&source.html, |props| {
        props.extend(copied);
        Ok(())
    })?;
    Ok(())
}

pub(crate) fn props_of(html: &str) -> Result<Vec<Prop>, Problem> {
    let mut found = Vec::new();
    update_props(html, |props| {
        found.clone_from(props);
        Ok(())
    })?;
    Ok(found)
}

/// The names that a node takes from outside: not the ones of its lists.
fn collect_names(node: &Node, inside: &[String], names: &mut HashSet<String>) {
    let mut add = |path: &[String]| names.extend(path.first().filter(|name| !inside.contains(name)).cloned());
    let element = match node {
        Node::Expression(node) => return add(&node.condition.path),
        Node::Element(element) => element,
        _ => return,
    };
    let mut inner = inside.to_vec();
    for Attribute { name, value, .. } in &element.attributes {
        match value {
            AttributeValue::Expression { condition } => add(&condition.path),
            AttributeValue::Static { value } if element.name == "template" && name == "if" => {
                add(&parse_condition(value).map(|found| found.path).unwrap_or_default())
            }
            AttributeValue::Static { value } if element.name == "template" && name == "each" => {
                if let Some(list) = parse_loop(value) {
                    add(&list.path);
                    inner.push(list.variable);
                }
            }
            AttributeValue::Static { value } if name.starts_with("on-") => {
                if let Some(EventArgument::Path { path }) = parse_handler(value).and_then(|handler| handler.argument) {
                    add(&path);
                }
            }
            _ => {}
        }
    }
    for child in &element.children {
        collect_names(child, &inner, names);
    }
}

/// The markup that still uses the prop is a problem of the result.
fn remove_prop(project: &mut ProjectSource, component: &str, name: &str) -> Result<(), Problem> {
    let Some(source) = project.components.get_mut(component) else { return fail(format!("There is no component \"{component}\".")) };
    source.html = update_props(&source.html, |props| {
        let before = props.len();
        props.retain(|prop| prop.name != name);
        if props.len() == before { fail(format!("\"{component}\" has no prop \"{name}\".")) } else { Ok(()) }
    })?;
    source.fixtures = update_fixtures(&source.fixtures, |cases| {
        for props in cases.values_mut().filter_map(|case| case.get_mut("props")).filter_map(Value::as_object_mut) {
            props.shift_remove(name);
        }
    })?;
    for source in project.components.values_mut().filter(|source| uses_component(source, component)) {
        let mut nodes = parse(&source.html)?;
        if remove_from_instances(&mut nodes, component, name) {
            source.html = serialize(&nodes);
        }
    }
    Ok(())
}

fn remove_from_instances(nodes: &mut [Node], component: &str, name: &str) -> bool {
    let mut is_changed = false;
    for node in nodes {
        let Node::Element(element) = node else { continue };
        if element.name == component {
            let before = element.attributes.len();
            element.attributes.retain(|attribute| attribute.name != name);
            is_changed |= element.attributes.len() != before;
        }
        is_changed |= remove_from_instances(&mut element.children, component, name);
    }
    is_changed
}

fn add_variant(
    source: &mut ComponentSource,
    name: &str,
    value: &str,
    default: Option<&str>,
    node: Option<&[usize]>,
    declarations: Option<&Declarations>,
) -> Result<(), Problem> {
    if !is_camel_case(name) {
        return fail(format!("\"{name}\" must be camelCase."));
    }
    if value.is_empty() || !value.chars().all(crate::text::is_name) {
        return fail(format!("\"{value}\" must be letters, digits, \"-\" or \"_\"."));
    }
    let html = update_props(&source.html, |props| {
        let Some(existing) = props.iter_mut().find(|prop| prop.name == name) else {
            let Some(default) = default else { return fail(format!("There is no prop \"{name}\": give \"default\" to create it.")) };
            let mut values = vec![default.to_owned()];
            if value != default {
                values.push(value.into());
            }
            props.push(Prop { name: name.into(), kind: Type::Union { values }, optional: false, default: Some(Literal::Text(default.into())) });
            return Ok(());
        };
        let Type::Union { values } = &mut existing.kind else { return fail(format!("\"{name}\" is not a union of strings.")) };
        if values.iter().any(|other| other == value) {
            return fail(format!("\"{name}\" already has the value \"{value}\"."));
        }
        values.push(value.into());
        if let Some(default) = default {
            existing.default = Some(Literal::Text(default.into()));
        }
        Ok(())
    })?;

    let mut nodes = parse(&html)?;
    let root = find_root(&mut nodes)?;
    let is_bound = |attribute: &Attribute| {
        attribute.name.starts_with("data-")
            && matches!(&attribute.value, AttributeValue::Expression { condition } if !condition.negated && condition.path == [name])
    };
    let first = root.children.iter().filter(|node| !crate::tree::is_space(node)).position(|node| matches!(node, Node::Element(_)));
    let bound = if node.is_some() { None } else { find_element(root, &|element| element.attributes.iter().any(is_bound)) };
    let Some(path) = node.map(<[usize]>::to_vec).or(bound).or(first.map(|first| vec![first])) else {
        return fail("The component has no root element.");
    };
    let carrier = element_at_mut(root, &path)?;
    let attribute = match carrier.attributes.iter().find(|attribute| is_bound(attribute)) {
        Some(attribute) => attribute.name.clone(),
        None => {
            let kebab: String = name.chars().map(|c| if c.is_ascii_uppercase() { format!("-{}", c.to_ascii_lowercase()) } else { c.into() }).collect();
            let attribute = format!("data-{kebab}");
            set_attribute(carrier, &attribute, Some(&NewValue::Text(format!("{{{name}}}"))))?;
            attribute
        }
    };
    if let Some(declarations) = declarations {
        let class = match carrier.attribute("class").map(|attribute| &attribute.value) {
            Some(AttributeValue::Static { value }) => value.split(is_space).find(|class| !class.is_empty()),
            _ => None,
        };
        let subject = class.map_or(carrier.name.clone(), |class| format!(".{class}"));
        source.css = set_style(&source.css, &format!("{subject}[{attribute}='{value}']"), None, declarations)?;
    }
    source.html = serialize(&nodes);
    Ok(())
}

/// The path of the first element that passes a test, each one before the ones inside it.
fn find_element(root: &ElementNode, test: &impl Fn(&ElementNode) -> bool) -> Option<NodePath> {
    indexed_children(root).enumerate().find_map(|(index, child)| {
        let child = child.as_element()?;
        if test(child) {
            return Some(vec![index]);
        }
        let mut path = find_element(child, test)?;
        path.insert(0, index);
        Some(path)
    })
}

fn update_props(html: &str, update: impl FnOnce(&mut Vec<Prop>) -> Result<(), Problem>) -> Result<String, Problem> {
    update_declared(html, "props", update)
}

/// Changes what `props` or `remembers` declare.
fn update_declared(html: &str, attribute: &str, update: impl FnOnce(&mut Vec<Prop>) -> Result<(), Problem>) -> Result<String, Problem> {
    update_root(html, |root| {
        let mut props = match root.attribute(attribute).map(|attribute| &attribute.value) {
            Some(AttributeValue::Static { value }) => parse_props(value)?,
            _ => Vec::new(),
        };
        update(&mut props)?;
        let text = props.iter().map(print_prop).collect::<Vec<_>>().join("; ");
        if text.is_empty() && root.attribute(attribute).is_none() {
            return Ok(());
        }
        // As a text, also when it would read as an expression.
        set_attribute(root, attribute, (!text.is_empty()).then_some(NewValue::Text(text)).as_ref())
    })
}

fn update_fixtures(source: &str, update: impl FnOnce(&mut Map<String, Value>)) -> Result<String, Problem> {
    let mut cases: Value = serde_json::from_str(source).map_err(|error| Problem(format!("The fixtures are not valid JSON: {error}")))?;
    let Some(object) = cases.as_object_mut() else { return fail("The fixtures are not an object of named cases.") };
    update(object);
    Ok(print_json(&cases))
}

fn set_type(source: &str, name: &str, members: &IndexMap<String, String>) -> Result<String, Problem> {
    let lines: String = members.iter().map(|(member, kind)| format!("  {member}: {kind}\n")).collect();
    let text = format!("export interface {name} {{\n{lines}}}");
    if interface_ranges(&text)?.len() != 1 {
        return fail(format!("\"{name}\" is not one interface."));
    }
    if let Some((start, end)) = interface_ranges(source)?.get(name) {
        return Ok(format!("{}{text}{}", &source[..*start], &source[*end..]));
    }
    let source = source.trim_end_matches(is_space);
    Ok(format!("{source}{}{text}\n", if source.is_empty() { "" } else { "\n\n" }))
}

/// One line per node with its path, for tools and people that need to address nodes.
pub fn outline(html: &str) -> Result<String, Problem> {
    fn visit(element: &ElementNode, path: &mut NodePath, lines: &mut Vec<String>) {
        for (index, node) in indexed_children(element).enumerate() {
            path.push(index);
            push_line(node, path, lines);
            if let Node::Element(element) = node {
                visit(element, path, lines);
            }
            path.pop();
        }
    }
    fn push_line(node: &Node, path: &[usize], lines: &mut Vec<String>) {
        let mut text = String::new();
        match node {
            Node::Element(element) => print_open_tag(element, &mut text),
            _ => text = serialize(std::slice::from_ref(node)),
        }
        lines.push(format!("{}{}  {}", "  ".repeat(path.len()), print_node_path(path), collapse(&text)));
    }
    let mut nodes = parse(html)?;
    let root = find_root(&mut nodes)?;
    let mut lines = Vec::new();
    push_line(&Node::Element(ElementNode { children: Vec::new(), ..root.clone() }), &[], &mut lines);
    visit(root, &mut NodePath::new(), &mut lines);
    Ok(lines.join("\n"))
}
