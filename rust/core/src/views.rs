//! What the views of an app do: `views.json`. The views themselves are written as components are.

use indexmap::{IndexMap, IndexSet};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::content::{ProjectContent, resolve_content};
use crate::json::print_json;
use crate::model::{ComponentModel, ModelElement, ModelNode, walk_model};
use crate::types::{Member, Prop, Type, TypeTable, is_assignable, matches_type, print_type};
use crate::validate::Signature;

pub const VIEWS: &str = "views.json";
/// The argument of the event, as in the format.
pub(crate) const EVENT_VALUE: &str = "$value";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Views {
    /// The first one that is shown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    #[serde(default)]
    pub views: IndexMap<String, ViewSettings>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ViewSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<Words>,
    /// What a web says of the page to others, such as a search engine.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<Words>,
    /// Its address, as `/team/{id}`. An app may have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<Address>,
    /// Props that who goes to the view gives.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub params: Vec<String>,
    /// Props that events change, with their first value.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub state: IndexMap<String, Value>,
    /// What each event of the view does.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub on: IndexMap<String, Action>,
}

/// A text, or one of the texts of the site: `{ "$content": "pages/team.yml#title" }`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged, expecting = "a title or a description is a text, or { \"$content\": \"file.yml#some.key\" }")]
pub enum Words {
    Text(String),
    Content(ContentWords),
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ContentWords {
    #[serde(rename = "$content")]
    pub content: String,
}

impl Words {
    /// The text in a language.
    pub fn read(&self, content: Option<&ProjectContent>, language: Option<&str>) -> Result<String, String> {
        let Self::Content(ContentWords { content: reference }) = self else {
            let Self::Text(text) = self else { unreachable!("it is one or the other") };
            return Ok(text.clone());
        };
        match resolve_content(&json!({ "$content": reference }), content, language) {
            Ok(Value::String(text)) => Ok(text),
            Ok(_) => Err(format!("\"{reference}\" is not a text.")),
            Err(error) => Err(error.0),
        }
    }
}

/// The same one in every language, or one for each: `{ "es": "/equipo", "en": "/team" }`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged, expecting = "an address is a text, or one text for each language")]
pub enum Address {
    One(String),
    ByLanguage(IndexMap<String, String>),
}

impl Address {
    /// The one of a language, or the first one.
    pub fn path(&self, language: Option<&str>) -> Option<&str> {
        match self {
            Self::One(path) => Some(path),
            Self::ByLanguage(paths) => language.and_then(|language| paths.get(language)).or_else(|| paths.values().next()).map(String::as_str),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Action {
    Go(Go),
    Toggle(Toggle),
    Set(Set),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Go {
    pub go: String,
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub with: IndexMap<String, Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Toggle {
    pub toggle: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Set {
    pub set: String,
    pub to: Value,
}

impl Views {
    /// The address of a view, as `/team/{id}`. Without one of its own it is its name, or `/` if it is the first.
    pub fn address(&self, view: &str, language: Option<&str>) -> String {
        match self.views.get(view).and_then(|settings| settings.path.as_ref()?.path(language)) {
            Some(path) => path.into(),
            None if self.start.as_deref() == Some(view) => "/".into(),
            None => format!("/{view}"),
        }
    }
}

/// A view of the map: what takes from it to others, and what is left for the code of the user.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Flow {
    pub view: String,
    pub address: String,
    pub to: Vec<Step>,
    /// Its events that `views.json` does not have.
    pub free: Vec<String>,
    /// Whether something takes there from the first view.
    #[serde(rename = "isReached")]
    pub is_reached: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Step {
    pub view: String,
    /// The event that takes there, if it is not a link.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event: Option<String>,
    /// The view, or the component inside it, that has the link.
    #[serde(rename = "linkIn", skip_serializing_if = "Option::is_none")]
    pub link_in: Option<String>,
}

/// The map of the views, which is only what the files say.
pub fn flow_of(components: &IndexMap<String, ComponentModel>, views: &Views) -> Vec<Flow> {
    let all: Vec<&ComponentModel> = components.values().filter(|model| model.is_view).collect();
    let mut flow: Vec<Flow> = all
        .iter()
        .map(|model| {
            let empty = ViewSettings::default();
            let on = &views.views.get(&model.name).unwrap_or(&empty).on;
            let events = model.events.keys().filter_map(|event| match on.get(event) {
                Some(Action::Go(Go { go, .. })) => Some(Step { view: go.clone(), event: Some(event.clone()), link_in: None }),
                _ => None,
            });
            let mut to: Vec<Step> = events.collect();
            // Also the ones deep inside its components.
            let mut inside: IndexSet<&str> = IndexSet::from([model.name.as_str()]);
            let mut at = 0;
            while let Some(name) = inside.get_index(at).copied() {
                at += 1;
                let Some(model) = components.get(name) else { continue };
                walk_model(std::slice::from_ref(&model.root), &mut |node| match node {
                    ModelNode::Instance(instance) => drop(inside.insert(&instance.component)),
                    ModelNode::Element(ModelElement { link: Some(link), .. }) => {
                        let step = Step { view: link.view.clone(), event: None, link_in: Some(name.into()) };
                        if !to.contains(&step) {
                            to.push(step);
                        }
                    }
                    _ => {}
                });
            }
            let free = model.events.keys().filter(|event| !on.contains_key(*event)).cloned().collect();
            Flow { view: model.name.clone(), address: views.address(&model.name, None), to, free, is_reached: false }
        })
        .collect();
    mark_reached(&mut flow, views.start.as_deref());
    flow
}

/// Follows the steps from the first one.
pub(crate) fn mark_reached(flow: &mut [Flow], start: Option<&str>) {
    let first = start.map(String::from).or_else(|| flow.iter().map(|flow| flow.view.clone()).min());
    let mut reached: IndexSet<String> = first.into_iter().collect();
    let mut at = 0;
    while let Some(name) = reached.get_index(at).cloned() {
        at += 1;
        reached.extend(flow.iter().filter(|flow| flow.view == name).flat_map(|flow| flow.to.iter().map(|step| step.view.clone())));
    }
    for view in flow {
        // Who gets to the one of what is not found does not come from a link.
        view.is_reached = reached.contains(&view.view) || view.address == "/404";
    }
}

/// Reads the file. Without one, nothing is connected.
pub fn parse_views(text: &str) -> Result<Views, String> {
    if text.trim().is_empty() { Ok(Views::default()) } else { serde_json::from_str(text).map_err(|error| format!("It cannot be read: {error}.")) }
}

/// What is wrong in the file, for the views that there are.
pub fn views_problems(text: &str, signatures: &IndexMap<String, std::rc::Rc<Signature>>, types: &TypeTable, content: Option<&ProjectContent>) -> Vec<String> {
    let views = match parse_views(text) {
        Ok(views) => views,
        Err(problem) => return vec![problem],
    };
    let mut checker = Checker { signatures, types, content, views: &views, problems: Vec::new() };
    if let Some(start) = &views.start
        && checker.view(start).is_none()
    {
        checker.problems.push(format!("\"start\" is \"{start}\", and there is no view with that name."));
    }
    for (name, settings) in &views.views {
        checker.check(name, settings);
    }
    checker.check_addresses();
    checker.problems
}

/// What is wrong in the titles, the addresses, the params and the state, for the views that there are.
pub(crate) fn settings_problems(
    views: &Views,
    signatures: &IndexMap<String, std::rc::Rc<Signature>>,
    types: &TypeTable,
    content: Option<&ProjectContent>,
) -> Vec<String> {
    let mut checker = Checker { signatures, types, content, views, problems: Vec::new() };
    for (name, settings) in views.views.iter().filter(|(name, _)| signatures.contains_key(*name)) {
        checker.check(name, settings);
    }
    checker.check_addresses();
    checker.problems
}

struct Checker<'a> {
    signatures: &'a IndexMap<String, std::rc::Rc<Signature>>,
    types: &'a TypeTable,
    content: Option<&'a ProjectContent>,
    views: &'a Views,
    problems: Vec<String>,
}

impl<'a> Checker<'a> {
    fn view(&self, name: &str) -> Option<&'a Signature> {
        self.signatures.get(name).map(std::rc::Rc::as_ref).filter(|signature| signature.is_view)
    }

    fn check(&mut self, name: &str, settings: &ViewSettings) {
        let Some(view) = self.view(name) else {
            // One that cannot be read has its own problems.
            self.problems.push(format!("There is no view \"{name}\", or it has errors."));
            return;
        };
        let languages = self.languages();
        for (what, words) in [("title", &settings.title), ("description", &settings.description)] {
            let wrong = words.iter().flat_map(|words| languages.iter().filter_map(|language| words.read(self.content, *language).err()));
            let wrong: IndexSet<String> = wrong.collect();
            self.problems.extend(wrong.into_iter().map(|problem| format!("\"{name}\": its {what} has no text. {problem}")));
        }
        if let Some(Address::ByLanguage(paths)) = &settings.path {
            let known: Vec<&str> = languages.iter().flatten().copied().collect();
            let missing: Vec<&str> = known.iter().filter(|language| !paths.contains_key(**language)).copied().collect();
            if known.is_empty() {
                self.problems.push(format!(
                    "\"{name}\": its address is one for each language, and the project has no languages: they are in \"content\", in onesight.json."
                ));
            } else if !missing.is_empty() {
                self.problems.push(format!("\"{name}\": it has no address in {}.", missing.join(", ")));
            }
            for language in paths.keys().filter(|language| !known.is_empty() && !known.contains(&language.as_str())) {
                self.problems.push(format!("\"{name}\": \"{language}\" is not a language of the project."));
            }
        }
        let mut report = |message: String| self.problems.push(format!("\"{name}\": {message}"));

        for param in &settings.params {
            match view.props.get(param) {
                None => report(format!("the param \"{param}\" is not one of its props.")),
                Some(prop) if settings.path.is_some() && !is_in_address(&prop.kind) => {
                    report(format!("the param \"{param}\" is {}, which cannot be in an address.", print_type(&prop.kind)));
                }
                Some(_) => {}
            }
        }
        for (state, value) in &settings.state {
            match view.props.get(state) {
                None => report(format!("the state \"{state}\" is not one of its props.")),
                Some(_) if settings.params.contains(state) => report(format!("\"{state}\" is a param and also state.")),
                Some(prop) if !matches_type(value, &prop.kind, self.types) => {
                    report(format!("the state \"{state}\" does not begin with a value of type {}.", print_type(&prop.kind)));
                }
                Some(_) => {}
            }
        }
        for (event, action) in &settings.on {
            let Some(argument) = view.events.get(event) else {
                self.problems.push(format!("\"{name}\": it does not emit \"{event}\"."));
                continue;
            };
            let found = self.action_problems(view, settings, argument.as_ref(), action);
            self.problems.extend(found.into_iter().map(|problem| format!("\"{name}\": with \"{event}\", {problem}")));
        }
    }

    fn action_problems(&self, view: &Signature, settings: &ViewSettings, argument: Option<&Member>, action: &Action) -> Vec<String> {
        let state = |name: &str| settings.state.contains_key(name).then(|| view.props.get(name)).flatten();
        match action {
            Action::Toggle(Toggle { toggle }) => match state(toggle) {
                Some(prop) if prop.kind == Type::Boolean => Vec::new(),
                Some(_) => vec![format!("\"{toggle}\" is not a boolean.")],
                None => vec![format!("\"{toggle}\" is not state of the view.")],
            },
            Action::Set(Set { set, to }) => match state(set) {
                Some(prop) => self.value_problem(prop, to, argument).into_iter().collect(),
                None => vec![format!("\"{set}\" is not state of the view.")],
            },
            Action::Go(Go { go, with }) => {
                let Some(target) = self.view(go) else { return vec![format!("there is no view \"{go}\" to go to.")] };
                let params = self.views.views.get(go).map(|settings| settings.params.as_slice()).unwrap_or_default();
                let mut problems = Vec::new();
                for (name, value) in with {
                    match target.props.get(name).filter(|_| params.contains(name)) {
                        Some(prop) => problems.extend(self.value_problem(prop, value, argument)),
                        None => problems.push(format!("\"{name}\" is not a param of \"{go}\".")),
                    }
                }
                let missing = params.iter().filter(|name| !with.contains_key(*name) && target.props.get(*name).is_some_and(is_required));
                problems.extend(missing.map(|name| format!("\"{go}\" needs its param \"{name}\".")));
                problems
            }
        }
    }

    fn value_problem(&self, prop: &Prop, value: &Value, argument: Option<&Member>) -> Option<String> {
        let expected = print_type(&prop.kind);
        if value != EVENT_VALUE {
            return (!matches_type(value, &prop.kind, self.types)).then(|| format!("\"{}\" takes a value of type {expected}.", prop.name));
        }
        let Some(argument) = argument else { return Some("there is no $value: the event has no argument.".into()) };
        if !is_assignable(&argument.kind, &prop.kind) {
            return Some(format!("\"{}\" is {expected}, and $value is {}.", prop.name, print_type(&argument.kind)));
        }
        (argument.optional && is_required(prop)).then(|| format!("\"{}\" is required, and $value may be missing.", prop.name))
    }

    fn languages(&self) -> Vec<Option<&'a str>> {
        let known = self.content.map(|content| content.languages.iter().map(|language| Some(language.as_str())).collect::<Vec<_>>());
        known.filter(|languages| !languages.is_empty()).unwrap_or_else(|| vec![None])
    }

    fn check_addresses(&mut self) {
        let before = self.problems.len();
        for language in self.languages() {
            self.check_addresses_in(language);
        }
        let found: IndexSet<String> = self.problems.drain(before..).collect();
        self.problems.extend(found);
    }

    fn check_addresses_in(&mut self, language: Option<&str>) {
        let mut taken: IndexMap<String, &str> = IndexMap::new();
        for name in self.signatures.values().filter(|signature| signature.is_view).map(|signature| signature.name.as_str()) {
            let empty = ViewSettings::default();
            let settings = self.views.views.get(name).unwrap_or(&empty);
            let path = &self.views.address(name, language);
            let Some(parts) = parse_address(path) else {
                self.problems.push(format!("\"{name}\": \"{path}\" is not an address, as /team/{{id}}."));
                continue;
            };
            let in_path: IndexSet<&str> = parts.iter().filter_map(|part| param_of(part)).collect();
            for param in &in_path {
                if !settings.params.iter().any(|known| known == param) {
                    self.problems.push(format!("\"{name}\": \"{param}\" is in its address and not in \"params\"."));
                }
            }
            for param in settings.params.iter().filter(|_| settings.path.is_some()).filter(|param| !in_path.contains(param.as_str())) {
                if self.view(name).and_then(|view| view.props.get(param)).is_some_and(is_required) {
                    self.problems.push(format!("\"{name}\": its address needs {{{param}}}, which is required."));
                }
            }
            // Which params they have is not seen from out of them.
            let shape = parts.iter().map(|part| if param_of(part).is_some() { "{}" } else { *part }).collect::<Vec<_>>().join("/");
            if let Some(other) = taken.insert(shape, name) {
                self.problems.push(format!("\"{name}\" and \"{other}\" have the same address."));
            }
        }
    }
}

pub(crate) fn is_required(prop: &Prop) -> bool {
    !prop.optional && prop.default.is_none()
}

pub(crate) fn is_in_address(kind: &Type) -> bool {
    matches!(kind, Type::String | Type::Number | Type::Union { .. })
}

/// The parts of an address between its slashes. `/` has none.
pub(crate) fn parse_address(path: &str) -> Option<Vec<&str>> {
    let rest = path.strip_prefix('/')?;
    if rest.is_empty() {
        return Some(Vec::new());
    }
    let is_plain = |part: &str| !part.is_empty() && part != "." && part != ".." && part.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.~".contains(&b));
    let parts: Vec<&str> = rest.split('/').collect();
    parts.iter().all(|part| is_plain(param_of(part).unwrap_or(part))).then_some(parts)
}

/// The params that an address has.
pub fn params_in(path: &str) -> Vec<&str> {
    parse_address(path).unwrap_or_default().into_iter().filter_map(param_of).collect()
}

pub(crate) fn param_of(part: &str) -> Option<&str> {
    part.strip_prefix('{')?.strip_suffix('}')
}

fn read(text: &str) -> Result<Map<String, Value>, String> {
    parse_views(text)?;
    if text.trim().is_empty() { Ok(Map::new()) } else { serde_json::from_str(text).map_err(|error| error.to_string()) }
}

fn print(json: Map<String, Value>) -> String {
    let is_empty = json.get("start").is_none() && json.get("views").and_then(Value::as_object).is_none_or(Map::is_empty);
    if is_empty { String::new() } else { print_json(&Value::Object(json)) }
}

/// Changes what a view has in the file. `null` takes something away.
pub fn set_view(text: &str, view: &str, settings: &Map<String, Value>) -> Result<String, String> {
    let mut json = read(text)?;
    let views = json.entry("views").or_insert_with(|| json!({})).as_object_mut().ok_or("\"views\" is an object.")?;
    let own = views.entry(view).or_insert_with(|| json!({})).as_object_mut().ok_or("A view is an object.")?;
    for (key, value) in settings {
        let is_nothing = value.is_null() || value.as_object().is_some_and(Map::is_empty) || value.as_array().is_some_and(Vec::is_empty);
        if is_nothing {
            own.shift_remove(key);
        } else {
            own.insert(key.clone(), value.clone());
        }
    }
    if own.is_empty() {
        views.shift_remove(view);
    }
    let text = print(json);
    parse_views(&text)?;
    Ok(text)
}

/// Gives a new language the addresses of the first one, where each language has its own. `None` if there are none.
pub fn add_addresses(text: &str, language: &str) -> Option<String> {
    let mut json = read(text).ok()?;
    let mut has_changed = false;
    for view in json.get_mut("views")?.as_object_mut()?.values_mut() {
        let Some(paths) = view.get_mut("path").and_then(Value::as_object_mut) else { continue };
        let Some(first) = paths.values().next().cloned().filter(|_| !paths.contains_key(language)) else { continue };
        paths.insert(language.into(), first);
        has_changed = true;
    }
    has_changed.then(|| print(json))
}

/// Chooses the first view.
pub fn set_start(text: &str, view: &str) -> Result<String, String> {
    let json = read(text)?;
    let mut changed = Map::from_iter([("start".to_owned(), Value::from(view))]);
    changed.extend(json.into_iter().filter(|(key, _)| key != "start"));
    Ok(print(changed))
}

/// Gives another name to a view, also where others go to it.
pub fn rename_view(text: &str, from: &str, to: &str) -> Result<String, String> {
    let mut json = read(text)?;
    if json.get("start").is_some_and(|start| start == from) {
        json.insert("start".into(), to.into());
    }
    if let Some(views) = json.get_mut("views").and_then(Value::as_object_mut) {
        *views = std::mem::take(views).into_iter().map(|(name, settings)| (if name == from { to.into() } else { name }, settings)).collect();
        for action in views.values_mut().filter_map(|settings| settings.get_mut("on")?.as_object_mut()).flat_map(|on| on.values_mut()) {
            if action.get("go").is_some_and(|go| go == from) {
                action["go"] = to.into();
            }
        }
    }
    Ok(print(json))
}

/// Takes a view out of the file. Who goes to it stays: see `views_going_to`.
pub fn remove_view(text: &str, view: &str) -> Result<String, String> {
    let mut json = read(text)?;
    if json.get("start").is_some_and(|start| start == view) {
        json.shift_remove("start");
    }
    if let Some(views) = json.get_mut("views").and_then(Value::as_object_mut) {
        views.shift_remove(view);
    }
    Ok(print(json))
}

/// Gives the argument of the events that go to a view to a param that it needs and they lack, if it can be it.
pub fn fill_params(text: &str, view: &str, signatures: &IndexMap<String, std::rc::Rc<Signature>>) -> Result<String, String> {
    let known = parse_views(text)?;
    let (Some(target), Some(settings)) = (signatures.get(view), known.views.get(view)) else { return Ok(text.into()) };
    let mut json = read(text)?;
    let mut has_changed = false;
    for (name, from) in &known.views {
        for (event, action) in &from.on {
            let Action::Go(Go { go, with }) = action else { continue };
            let argument = signatures.get(name).and_then(|from| from.events.get(event)?.as_ref());
            let missing: Vec<&Prop> = settings
                .params
                .iter()
                .filter(|name| !with.contains_key(*name))
                .filter_map(|name| target.props.get(name))
                .filter(|prop| is_required(prop))
                .collect();
            let ([only], Some(argument)) = (missing.as_slice(), argument) else { continue };
            let is_used = with.values().any(|value| value == EVENT_VALUE);
            if go == view && !is_used && !argument.optional && is_assignable(&argument.kind, &only.kind) {
                json["views"][name]["on"][event]["with"][&only.name] = EVENT_VALUE.into();
                has_changed = true;
            }
        }
    }
    Ok(if has_changed { print(json) } else { text.into() })
}

/// Takes away what the file says of a view that its props and events no longer have.
pub fn prune_view(text: &str, view: &Signature) -> Result<String, String> {
    let known = parse_views(text)?;
    let Some(settings) = known.views.get(&view.name) else { return Ok(text.into()) };
    let is_kept = |action: &Action| match action {
        Action::Toggle(Toggle { toggle: state }) | Action::Set(Set { set: state, .. }) => view.props.contains_key(state),
        Action::Go(_) => true,
    };
    let mut json = read(text)?;
    let gone: Vec<&String> = settings.params.iter().filter(|name| !view.props.contains_key(*name)).collect();
    let Some(views) = json.get_mut("views").and_then(Value::as_object_mut) else { return Ok(text.into()) };
    let mut has_changed = false;
    if let Some(own) = views.get_mut(&view.name) {
        if !gone.is_empty() {
            own["params"] = settings.params.iter().filter(|name| !gone.contains(name)).cloned().collect();
            has_changed = true;
        }
        for (key, kept) in [
            ("state", settings.state.keys().filter(|name| view.props.contains_key(*name)).collect::<Vec<_>>()),
            ("on", settings.on.iter().filter(|(event, action)| view.events.contains_key(*event) && is_kept(action)).map(|(event, _)| event).collect()),
        ] {
            let Some(all) = own.get_mut(key).and_then(Value::as_object_mut) else { continue };
            let before = all.len();
            all.retain(|name, _| kept.contains(&name));
            has_changed |= all.len() < before;
        }
    }
    for action in views.values_mut().filter_map(|settings| settings.get_mut("on")?.as_object_mut()).flat_map(|on| on.values_mut()) {
        if action.get("go").is_some_and(|go| *go == view.name)
            && let Some(with) = action.get_mut("with").and_then(Value::as_object_mut)
        {
            with.retain(|name, _| !gone.contains(&name));
        }
    }
    if !has_changed {
        return Ok(text.into());
    }
    if let Some(Value::Object(own)) = views.get_mut(&view.name) {
        own.retain(|_, value| !(value.as_object().is_some_and(Map::is_empty) || value.as_array().is_some_and(Vec::is_empty)));
    }
    Ok(print(json))
}

/// The other views with an event that goes to this one.
pub fn views_going_to(text: &str, view: &str) -> Vec<String> {
    let goes = |settings: &ViewSettings| settings.on.values().any(|action| matches!(action, Action::Go(Go { go, .. }) if go == view));
    let views = parse_views(text).unwrap_or_default().views;
    views.into_iter().filter(|(name, settings)| name != view && goes(settings)).map(|(name, _)| name).collect()
}
