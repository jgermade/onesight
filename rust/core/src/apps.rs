//! What an app does: `<app>/<app>.app.json`. Each of its states is written as a component is, in `<app>/<state>.html`.

use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::ast::{ElementNode, Node};
use crate::content::ProjectContent;
use crate::expression::parse_path;
use crate::json::print_json;
use crate::model::{ComponentModel, ModelElement, ModelNode, walk_model};
use crate::parser::parse;
use crate::project::ProjectSource;
use crate::serializer::serialize;
use crate::types::{Member, Members, Prop, Type, TypeTable, is_assignable, matches_type, parse_props, print_type, resolve_path, unknown_type};
use crate::validate::{Signature, is_reserved};
use crate::views::{Action, Address, EVENT_VALUE, Flow, Go, Set, Step, Toggle, ViewSettings, Views, Words, is_required, settings_problems};

/// The attribute of a `<template>` and of an `<a>` that names a state.
pub const STATE_NAME: &str = "state";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct App {
    /// What who uses it gives, with its type, as the props of a component.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub needs: IndexMap<String, String>,
    /// The data that it has while it lasts, in any of its states. Without a value to start with, it is not there until a state keeps it.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub keeps: IndexMap<String, String>,
    /// What it asks for, and not from where.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub asks: IndexMap<String, Ask>,
    /// The events that it has for who uses it, with the type of their value.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub tells: IndexMap<String, Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub states: IndexMap<String, State>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ask {
    /// What goes with it, which is taken by its name from what the state and the app have.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub with: IndexMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gives: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct State {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<Words>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<Words>,
    /// Its address, as `/team/{id}`. Most states have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<Address>,
    /// Props that who goes to the state gives.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub params: Vec<String>,
    /// Props that its events change, with the value that they have each time that somebody enters.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub keeps: IndexMap<String, Value>,
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub on: IndexMap<String, Act>,
    /// What is asked for when somebody enters. Then it has two ways out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done: Option<Act>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed: Option<Act>,
}

/// What happens with an event. It goes to a state or tells something, and not both.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Act {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub go: Option<String>,
    /// The params of the state that it goes to.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub with: IndexMap<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tell: Option<String>,
    /// What goes with what it tells.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    /// What the state or the app has from then on.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub keep: IndexMap<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub toggle: Option<String>,
}

impl State {
    /// Every way out of it, with the name of its event.
    fn acts(&self) -> impl Iterator<Item = (&str, &Act)> {
        let ends = [("done", &self.done), ("failed", &self.failed)];
        self.on.iter().map(|(event, act)| (event.as_str(), act)).chain(ends.into_iter().filter_map(|(name, act)| Some((name, act.as_ref()?))))
    }

    fn acts_mut(&mut self) -> impl Iterator<Item = &mut Act> {
        self.on.values_mut().chain(&mut self.done).chain(&mut self.failed)
    }
}

impl App {
    /// What a view says, for what both have: the addresses, and what is in them.
    pub fn addresses(&self) -> Views {
        let settings = |state: &State| ViewSettings {
            title: state.title.clone(),
            description: state.description.clone(),
            path: state.path.clone(),
            params: state.params.clone(),
            state: state.keeps.clone(),
            on: IndexMap::new(),
        };
        Views { start: self.start.clone(), views: self.states.iter().map(|(name, state)| (name.clone(), settings(state))).collect() }
    }
}

/// The app and the state in the name of a state, `checkout/cart`.
pub fn state_of(name: &str) -> Option<(&str, &str)> {
    name.split_once('/')
}

/// How a state is called among the components.
pub fn state_key(app: &str, state: &str) -> String {
    format!("{app}/{state}")
}

/// Reads the file. An empty one is of an app where nothing is said yet.
pub fn parse_app(text: &str) -> Result<App, String> {
    if text.trim().is_empty() { Ok(App::default()) } else { serde_json::from_str(text).map_err(|error| format!("It cannot be read: {error}.")) }
}

pub fn print_app(app: &App) -> String {
    print_json(&serde_json::to_value(app).unwrap_or_default())
}

/// A type with its name, as in `props`. `card?` may be missing.
fn read_member(name: &str, kind: &str) -> Result<Prop, String> {
    let mut props = parse_props(&format!("{name}: {kind}")).map_err(|error| format!("\"{name}\": {}", error.0.message))?;
    match (props.pop(), props.is_empty()) {
        (Some(prop), true) => Ok(prop),
        _ => Err(format!("\"{name}\": \"{kind}\" is not one type.")),
    }
}

/// What an app is for who uses it, which is the same as a component. What is wrong in it is said by `app_problems`.
pub fn app_signature(name: &str, app: &App) -> Signature {
    let props = app.needs.iter().filter_map(|(name, kind)| read_member(name, kind).ok()).map(|prop| (prop.name.clone(), prop)).collect();
    let value = |kind: &Option<String>| kind.as_ref().and_then(|kind| read_member("value", kind).ok()).map(|prop| Member { kind: prop.kind, optional: false });
    let events = app.tells.iter().map(|(event, kind)| (event.clone(), value(kind))).collect();
    Signature { name: name.into(), is_view: false, is_app: true, props, remembers: IndexMap::new(), slots: IndexSet::new(), events }
}

type Signatures = IndexMap<String, Rc<Signature>>;

/// What is wrong in the file of an app, for the states that there are.
pub fn app_problems(
    name: &str,
    text: &str,
    signatures: &Signatures,
    links: &IndexMap<String, IndexSet<String>>,
    types: &TypeTable,
    content: Option<&ProjectContent>,
) -> Vec<String> {
    let app = match parse_app(text) {
        Ok(app) => app,
        Err(problem) => return vec![problem],
    };
    let mut problems = Vec::new();
    let mut read = |what: &str, members: &mut dyn Iterator<Item = (&String, &String)>| -> IndexMap<String, Prop> {
        let mut found = IndexMap::new();
        for (key, kind) in members {
            match read_member(key, kind) {
                Err(problem) => problems.push(format!("\"{what}\": {problem}")),
                Ok(prop) => {
                    if let Some(unknown) = unknown_type(&prop.kind, types) {
                        problems.push(format!("\"{what}\": \"{}\" uses \"{unknown}\", which types.ts does not declare.", prop.name));
                    }
                    if is_reserved(&prop.name) {
                        problems.push(format!("\"{what}\": \"{}\" cannot be a name here.", prop.name));
                    }
                    found.insert(prop.name.clone(), prop);
                }
            }
        }
        found
    };
    let needs = read("needs", &mut app.needs.iter());
    let keeps = read("keeps", &mut app.keeps.iter());
    let mut asks = IndexMap::new();
    for (ask, Ask { with, gives }) in &app.asks {
        let with = read(ask, &mut with.iter());
        let gives = gives.as_ref().and_then(|kind| read(ask, &mut [(&"gives".to_owned(), kind)].into_iter()).shift_remove("gives"));
        asks.insert(ask.as_str(), (with, gives.map(|prop| Member { kind: prop.kind, optional: false })));
    }
    let mut tells = IndexMap::new();
    for (event, kind) in &app.tells {
        let value = kind.as_ref().and_then(|kind| read("tells", &mut [(event, kind)].into_iter()).shift_remove(event));
        tells.insert(event.as_str(), value);
    }
    for key in keeps.keys().filter(|key| needs.contains_key(*key)) {
        problems.push(format!("\"{key}\" is something that the app needs and also something that it keeps."));
    }
    for (key, _) in keeps.iter().filter(|(_, prop)| prop.optional) {
        problems.push(format!("\"keeps\": \"{key}\" is written without \"?\": until a state keeps it, it is not there."));
    }
    for event in tells.keys() {
        let handler = format!("on{}{}", event.get(..1).unwrap_or_default().to_ascii_uppercase(), event.get(1..).unwrap_or_default());
        if !crate::expression::is_camel_case(event) {
            problems.push(format!("\"tells\": \"{event}\" must be camelCase."));
        } else if needs.contains_key(&handler) {
            problems.push(format!("\"{handler}\" collides with the handler of the event \"{event}\"."));
        }
    }

    let prefix = state_key(name, "");
    let states: IndexMap<&str, &Signature> = signatures
        .iter()
        .filter_map(|(key, signature)| Some((key.strip_prefix(&prefix)?, signature.as_ref())))
        .filter(|(_, signature)| signature.is_view)
        .collect();
    match &app.start {
        Some(start) if !states.contains_key(start.as_str()) => problems.push(format!("\"start\" is \"{start}\", and there is no state with that name.")),
        None if states.len() > 1 => problems.push("It has several states, so it needs to say which one is the first, in \"start\".".into()),
        _ => {}
    }
    for state in app.states.keys().filter(|state| !states.contains_key(state.as_str())) {
        problems.push(format!("There is no state \"{state}\", or it has errors."));
    }
    let of_states = states.iter().map(|(name, signature)| ((*name).to_owned(), Rc::new((*signature).clone()))).collect();
    problems.extend(settings_problems(&app.addresses(), &of_states, types, content));

    let sure = surely_kept(&app, name, &states, &keeps, links);
    let checker = Checker { app: &app, needs: &needs, keeps: &keeps, asks: &asks, tells: &tells, states: &states, types, sure: &sure };
    for (state, signature) in &states {
        let empty = State::default();
        let own = app.states.get(*state).unwrap_or(&empty);
        problems.extend(checker.state(state, signature, own).into_iter().map(|problem| format!("\"{state}\": {problem}")));
    }
    problems
}

/// What the app surely has in each state, however somebody gets there.
fn surely_kept<'a>(
    app: &'a App,
    name: &str,
    states: &IndexMap<&'a str, &Signature>,
    keeps: &IndexMap<String, Prop>,
    links: &IndexMap<String, IndexSet<String>>,
) -> IndexMap<&'a str, IndexSet<String>> {
    let always: IndexSet<String> = keeps.values().filter(|prop| prop.default.is_some()).map(|prop| prop.name.clone()).collect();
    let all: IndexSet<String> = keeps.keys().cloned().collect();
    let first = app.start.as_deref().or_else(|| states.keys().next().copied());
    // Who has an address can go straight to it.
    let is_open = |state: &str| first == Some(state) || app.states.get(state).is_some_and(|state| state.path.is_some());
    let mut sure: IndexMap<&str, IndexSet<String>> = states.keys().map(|state| (*state, if is_open(state) { always.clone() } else { all.clone() })).collect();
    loop {
        let mut has_changed = false;
        for state in states.keys() {
            let known = sure[state].clone();
            let acts = app.states.get(*state).into_iter().flat_map(State::acts).filter_map(|(_, act)| {
                Some((act.go.as_deref()?, known.iter().chain(act.keep.keys().filter(|key| all.contains(*key))).cloned().collect::<IndexSet<String>>()))
            });
            let links = links.get(&state_key(name, state)).into_iter().flatten().map(|to| (to.as_str(), known.clone()));
            for (to, known) in acts.chain(links).collect::<Vec<_>>() {
                let Some(there) = sure.get_mut(to) else { continue };
                let before = there.len();
                there.retain(|key| known.contains(key));
                has_changed |= there.len() < before;
            }
        }
        if !has_changed {
            return sure;
        }
    }
}

struct Checker<'a> {
    app: &'a App,
    needs: &'a IndexMap<String, Prop>,
    keeps: &'a IndexMap<String, Prop>,
    asks: &'a IndexMap<&'a str, (IndexMap<String, Prop>, Option<Member>)>,
    tells: &'a IndexMap<&'a str, Option<Prop>>,
    states: &'a IndexMap<&'a str, &'a Signature>,
    types: &'a TypeTable,
    sure: &'a IndexMap<&'a str, IndexSet<String>>,
}

impl Checker<'_> {
    fn state(&self, name: &str, signature: &Signature, state: &State) -> Vec<String> {
        let mut problems = Vec::new();
        // What the app has, which the props of the state with the same name take.
        let mut scope: Members = self.needs.values().map(|prop| (prop.name.clone(), Member { kind: prop.kind.clone(), optional: prop.optional })).collect();
        let is_sure = |key: &str| self.sure.get(name).is_some_and(|sure| sure.contains(key));
        scope.extend(self.keeps.values().map(|prop| (prop.name.clone(), Member { kind: prop.kind.clone(), optional: !is_sure(&prop.name) })));
        for (key, member) in &scope {
            if state.params.contains(key) || state.keeps.contains_key(key) {
                problems.push(format!("\"{key}\" is something that the app has, so the state cannot have another one with that name."));
                continue;
            }
            let Some(prop) = signature.props.get(key) else { continue };
            if !is_assignable(&member.kind, &prop.kind) {
                problems.push(format!("its prop \"{key}\" is {}, and the one of the app is {}.", print_type(&prop.kind), print_type(&member.kind)));
            } else if member.optional && is_required(prop) {
                problems.push(format!("its prop \"{key}\" is required, and the app may not have it yet when somebody gets here."));
            }
        }
        // Its own props are for its events too.
        for prop in signature.props.values() {
            scope.entry(prop.name.clone()).or_insert_with(|| Member { kind: prop.kind.clone(), optional: prop.optional });
        }

        for (event, act) in &state.on {
            match signature.events.get(event) {
                None => problems.push(format!("it does not emit \"{event}\".")),
                Some(argument) => {
                    problems
                        .extend(self.act(signature, state, &scope, argument.as_ref(), act).into_iter().map(|problem| format!("with \"{event}\", {problem}")));
                }
            }
        }
        let Some(ask) = &state.ask else {
            if state.done.is_some() || state.failed.is_some() {
                problems.push("\"done\" and \"failed\" are the ways out of what it asks for, and it has no \"ask\".".into());
            }
            return problems;
        };
        let Some((with, gives)) = self.asks.get(ask.as_str()) else {
            problems.push(format!("the app does not ask for \"{ask}\"."));
            return problems;
        };
        for prop in with.values() {
            match scope.get(&prop.name) {
                None if !is_required(prop) => {}
                None => problems.push(format!("\"{ask}\" takes \"{}\", which is not here.", prop.name)),
                Some(member) if !is_assignable(&member.kind, &prop.kind) => {
                    problems.push(format!("\"{ask}\" takes \"{}\" as {}, and here it is {}.", prop.name, print_type(&prop.kind), print_type(&member.kind)));
                }
                Some(member) if member.optional && is_required(prop) => problems.push(format!("\"{ask}\" needs \"{}\", which may be missing here.", prop.name)),
                Some(_) => {}
            }
        }
        for (way, act, argument) in [("done", &state.done, gives.as_ref()), ("failed", &state.failed, None)] {
            match act {
                None => problems.push(format!("it asks for \"{ask}\", so it has to say what happens with \"{way}\".")),
                Some(act) => problems.extend(self.act(signature, state, &scope, argument, act).into_iter().map(|problem| format!("with \"{way}\", {problem}"))),
            }
        }
        problems
    }

    fn act(&self, signature: &Signature, state: &State, scope: &Members, argument: Option<&Member>, act: &Act) -> Vec<String> {
        let Act { go, with, tell, value, keep, toggle } = act;
        let mut problems = Vec::new();
        if go.is_some() && tell.is_some() {
            problems.push("it goes to a state or it tells something, and not both.".into());
        }
        if go.is_none() && tell.is_none() && toggle.is_none() && keep.is_empty() {
            problems.push("nothing happens: say where it goes, what it tells or what it keeps.".into());
        }
        if go.is_none() && !with.is_empty() {
            problems.push("\"with\" is for the state that it goes to.".into());
        }
        if tell.is_none() && value.is_some() {
            problems.push("\"value\" goes with what it tells.".into());
        }
        let own = |name: &String| state.keeps.contains_key(name).then(|| signature.props.get(name)).flatten();
        if let Some(toggle) = toggle {
            match own(toggle).or_else(|| self.keeps.get(toggle)) {
                None => problems.push(format!("neither the state nor the app keeps \"{toggle}\".")),
                Some(prop) if prop.kind != Type::Boolean => problems.push(format!("\"{toggle}\" is not a boolean.")),
                Some(_) if keep.contains_key(toggle) => problems.push(format!("\"{toggle}\" changes twice at once.")),
                Some(_) => {}
            }
        }
        for (name, value) in keep {
            match own(name) {
                Some(prop) => problems.extend(self.value_problem(prop, value, scope, argument)),
                None => match self.keeps.get(name) {
                    Some(prop) => problems.extend(self.value_problem(prop, value, scope, argument)),
                    None => problems.push(format!("neither the state nor the app keeps \"{name}\".")),
                },
            }
        }
        if let Some(go) = go {
            let Some(target) = self.states.get(go.as_str()) else {
                problems.push(format!("there is no state \"{go}\" to go to."));
                return problems;
            };
            let params = self.app.states.get(go).map(|state| state.params.as_slice()).unwrap_or_default();
            for (name, value) in with {
                match target.props.get(name).filter(|_| params.contains(name)) {
                    Some(prop) => problems.extend(self.value_problem(prop, value, scope, argument)),
                    None => problems.push(format!("\"{name}\" is not a param of \"{go}\".")),
                }
            }
            let missing = params.iter().filter(|name| !with.contains_key(*name) && target.props.get(*name).is_some_and(is_required));
            problems.extend(missing.map(|name| format!("\"{go}\" needs its param \"{name}\".")));
        }
        if let Some(tell) = tell {
            match (self.tells.get(tell.as_str()), value) {
                (None, _) => problems.push(format!("the app does not tell \"{tell}\".")),
                (Some(None), Some(_)) => problems.push(format!("\"{tell}\" has no value.")),
                (Some(Some(_)), None) => problems.push(format!("\"{tell}\" needs its \"value\".")),
                (Some(Some(prop)), Some(value)) => problems.extend(self.value_problem(prop, value, scope, argument)),
                (Some(None), None) => {}
            }
        }
        problems
    }

    /// A value is `$value`, `{something}` that the app or the state has, or one that is written.
    fn value_problem(&self, prop: &Prop, value: &Value, scope: &Members, argument: Option<&Member>) -> Option<String> {
        let expected = print_type(&prop.kind);
        let (found, name) = match value.as_str() {
            Some(EVENT_VALUE) => match argument {
                Some(argument) => (argument.clone(), EVENT_VALUE.to_owned()),
                None => return Some("there is no $value: nothing comes with it.".into()),
            },
            Some(text) if path_in(text).is_some() => match resolve_path(&path_in(text)?, scope, self.types) {
                Some(found) => (found, text.to_owned()),
                None => return Some(format!("there is no {text} here.")),
            },
            _ => return (!matches_type(value, &prop.kind, self.types)).then(|| format!("\"{}\" takes a value of type {expected}.", prop.name)),
        };
        if !is_assignable(&found.kind, &prop.kind) {
            return Some(format!("\"{}\" is {expected}, and {name} is {}.", prop.name, print_type(&found.kind)));
        }
        (found.optional && is_required(prop)).then(|| format!("\"{}\" is required, and {name} may be missing.", prop.name))
    }
}

/// The path in `{card.name}`.
fn path_in(text: &str) -> Option<Vec<String>> {
    parse_path(text.strip_prefix('{')?.strip_suffix('}')?)
}

/// The map of an app, which is only what the files say. The view of each step is the name of a state.
pub fn app_flow(name: &str, app: &App, components: &IndexMap<String, ComponentModel>) -> Vec<Flow> {
    let prefix = state_key(name, "");
    let addresses = app.addresses();
    let mut flow = Vec::new();
    for (key, model) in components {
        let Some(state) = key.strip_prefix(&prefix) else { continue };
        let empty = State::default();
        let own = app.states.get(state).unwrap_or(&empty);
        let mut to: Vec<Step> = own.acts().filter_map(|(event, act)| Some(Step { view: act.go.clone()?, event: Some(event.into()), link_in: None })).collect();
        for (place, link) in links_from(key, components) {
            let step = Step { view: link, event: None, link_in: Some(place) };
            if !to.contains(&step) {
                to.push(step);
            }
        }
        let free = model.events.keys().filter(|event| !own.on.contains_key(*event)).cloned().collect();
        flow.push(Flow { view: state.into(), address: addresses.address(state, None), to, free, is_reached: false });
    }
    crate::views::mark_reached(&mut flow, app.start.as_deref());
    flow
}

/// The links of a state, also the ones deep inside its components. An app inside of it has its own.
fn links_from(key: &str, components: &IndexMap<String, ComponentModel>) -> Vec<(String, String)> {
    let mut inside: IndexSet<&str> = IndexSet::from([key]);
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(name) = inside.get_index(at).copied() {
        at += 1;
        let Some(model) = components.get(name) else { continue };
        walk_model(std::slice::from_ref(&model.root), &mut |node| match node {
            ModelNode::Instance(instance) if components.get(&instance.component).is_some_and(|inner| !inner.is_app) => {
                inside.insert(&instance.component);
            }
            ModelNode::Element(ModelElement { link: Some(link), .. }) => found.push((name.to_owned(), link.view.clone())),
            _ => {}
        });
    }
    found
}

/// Which app is inside of which, and in which of its states.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Place {
    pub app: String,
    /// The app and the state that have it.
    #[serde(rename = "in")]
    pub within: String,
    pub state: String,
}

/// Every place where an app is used. One in none is a whole one, such as a web.
pub fn places_of(project: &ProjectSource) -> Vec<Place> {
    let mut places = Vec::new();
    for (key, source) in &project.components {
        let Some((within, state)) = state_of(key) else { continue };
        for app in tags_in(&source.html).into_iter().filter(|tag| project.apps.contains_key(tag)) {
            places.push(Place { app, within: within.into(), state: state.into() });
        }
    }
    places
}

/// The names of the components and apps that some markup has.
pub(crate) fn tags_in(html: &str) -> IndexSet<String> {
    fn visit(nodes: &[Node], tags: &mut IndexSet<String>) {
        for element in nodes.iter().filter_map(Node::as_element) {
            if element.name.contains('-') {
                tags.insert(element.name.clone());
            }
            visit(&element.children, tags);
        }
    }
    let mut tags = IndexSet::new();
    visit(&parse(html).unwrap_or_default(), &mut tags);
    tags
}

/// The states that the links of some markup go to.
pub(crate) fn links_in(html: &str, attribute: &str) -> IndexSet<String> {
    fn visit(nodes: &[Node], attribute: &str, links: &mut IndexSet<String>) {
        for element in nodes.iter().filter_map(Node::as_element) {
            if element.name == "a"
                && let Some(Ok(to)) = element.attribute(attribute).map(crate::semantics::static_value)
            {
                links.insert(to.into());
            }
            visit(&element.children, attribute, links);
        }
    }
    let mut links = IndexSet::new();
    visit(&parse(html).unwrap_or_default(), attribute, &mut links);
    links
}

/// What each app has inside without going into other apps: its states and their components.
pub(crate) fn inside_of(project: &ProjectSource, app: &str) -> IndexSet<String> {
    let prefix = state_key(app, "");
    grow(project, project.components.keys().filter(|key| key.starts_with(&prefix)).cloned().collect())
}

/// A state, and its components at any depth.
pub(crate) fn inside_from(project: &ProjectSource, key: &str) -> IndexSet<String> {
    grow(project, IndexSet::from([key.to_owned()]))
}

fn grow(project: &ProjectSource, mut inside: IndexSet<String>) -> IndexSet<String> {
    let mut at = 0;
    while let Some(name) = inside.get_index(at).cloned() {
        at += 1;
        let Some(source) = project.components.get(&name) else { continue };
        inside.extend(tags_in(&source.html).into_iter().filter(|tag| !project.apps.contains_key(tag) && project.components.contains_key(tag)));
    }
    inside
}

/// Changes an attribute of each `<template>` and `<a>`. Everything else stays as it is written.
pub(crate) fn change_markup(html: &str, change: &mut dyn FnMut(&mut ElementNode) -> bool) -> Result<String, String> {
    fn visit(nodes: &mut [Node], change: &mut dyn FnMut(&mut ElementNode) -> bool) -> bool {
        let mut has_changed = false;
        for node in nodes {
            let Node::Element(element) = node else { continue };
            has_changed |= change(element);
            has_changed |= visit(&mut element.children, change);
        }
        has_changed
    }
    let mut nodes = parse(html).map_err(|error| error.0.message)?;
    Ok(if visit(&mut nodes, change) { serialize(&nodes) } else { html.into() })
}

/// Writes `state` where a template or a link says `view`, or the other way.
pub(crate) fn change_word(html: &str, from: &str, to: &str) -> Result<String, String> {
    change_markup(html, &mut |element| {
        if !matches!(element.name.as_str(), "template" | "a") {
            return false;
        }
        let Some(attribute) = element.attributes.iter_mut().find(|attribute| attribute.name == from) else { return false };
        attribute.name = to.into();
        attribute.raw = attribute.raw.take().map(|raw| raw.replacen(from, to, 1));
        true
    })
}

/// The design of one app as the exporters know it: each state is a view.
///
/// What only an app can do is exported in the phases 16d and 16e. Until then it is an error, so that nothing is lost without saying it.
pub fn published(project: &ProjectSource, name: &str) -> Result<ProjectSource, String> {
    let text = project.apps.get(name).ok_or_else(|| format!("There is no app \"{name}\"."))?;
    let app = parse_app(text)?;
    let later = |what: String| format!("\"{name}\": {what} That cannot be exported yet.");
    if !app.tells.is_empty() || !app.asks.is_empty() || !app.keeps.is_empty() {
        return Err(later("it tells, asks for or keeps something.".into()));
    }
    let own = inside_of(project, name);
    let of_others: IndexSet<String> = project.apps.keys().filter(|other| *other != name).flat_map(|other| inside_of(project, other)).collect();
    let mut components = IndexMap::new();
    for (key, source) in &project.components {
        // A component that nobody uses goes too, as always.
        if !own.contains(key) && (state_of(key).is_some() || of_others.contains(key)) {
            continue;
        }
        let state = state_of(key).map(|(_, state)| state);
        if let Some(inner) = tags_in(&source.html).iter().find(|tag| project.apps.contains_key(*tag)) {
            return Err(later(format!("\"{key}\" has the app \"{inner}\" inside.")));
        }
        let mut source = source.clone();
        source.html = change_word(&source.html, STATE_NAME, "view")?;
        let key = state.unwrap_or(key);
        if components.insert(key.to_owned(), source).is_some() {
            return Err(format!("\"{name}\": the state \"{key}\" and a component have the same name, so they cannot be exported together."));
        }
    }
    components.sort_keys();
    let mut views = app.addresses();
    for (state, settings) in &app.states {
        let on = settings.on.iter().map(|(event, act)| {
            let action = action_of(act).ok_or_else(|| later(format!("with \"{event}\", \"{state}\" does what only an app can.")))?;
            Ok((event.clone(), action))
        });
        views.views[state].on = on.collect::<Result<_, String>>()?;
    }
    let views = print_json(&serde_json::to_value(&views).unwrap_or_default());
    Ok(ProjectSource {
        types: project.types.clone(),
        tokens: project.tokens.clone(),
        views,
        components,
        apps: IndexMap::new(),
        content: project.content.clone(),
    })
}

/// What a view can do too.
fn action_of(act: &Act) -> Option<Action> {
    let is_plain = |value: &Value| value.as_str().is_none_or(|text| path_in(text).is_none());
    match act {
        Act { go: Some(go), with, tell: None, value: None, keep, toggle: None } if keep.is_empty() && with.values().all(is_plain) => {
            Some(Action::Go(Go { go: go.clone(), with: with.clone() }))
        }
        Act { go: None, tell: None, toggle: Some(toggle), keep, .. } if keep.is_empty() => Some(Action::Toggle(Toggle { toggle: toggle.clone() })),
        Act { go: None, tell: None, toggle: None, keep, .. } if keep.len() == 1 => {
            let (set, to) = keep.first()?;
            is_plain(to).then(|| Action::Set(Set { set: set.clone(), to: to.clone() }))
        }
        _ => None,
    }
}

pub(crate) fn act_of(action: &Action) -> Act {
    match action {
        Action::Go(Go { go, with }) => Act { go: Some(go.clone()), with: with.clone(), ..Act::default() },
        Action::Toggle(Toggle { toggle }) => Act { toggle: Some(toggle.clone()), ..Act::default() },
        Action::Set(Set { set, to }) => Act { keep: IndexMap::from([(set.clone(), to.clone())]), ..Act::default() },
    }
}

/// Whether a text of a design of before would be read as `{something}`.
pub(crate) fn is_ambiguous(act: &Act) -> bool {
    act.with.values().chain(act.keep.values()).any(|value| value.as_str().is_some_and(|text| path_in(text).is_some()))
}

fn change(text: &str, change: impl FnOnce(&mut App) -> Result<(), String>) -> Result<String, String> {
    let mut app = parse_app(text)?;
    change(&mut app)?;
    Ok(print_app(&app))
}

/// Puts some settings over others. `null` takes one away.
fn with_settings<T: Serialize + for<'de> Deserialize<'de>>(known: &T, settings: &Map<String, Value>) -> Result<T, String> {
    let mut json = serde_json::to_value(known).map_err(|error| error.to_string())?;
    let own = json.as_object_mut().ok_or("It is not an object.")?;
    for (key, value) in settings {
        if value.is_null() {
            own.shift_remove(key);
        } else {
            own.insert(key.clone(), value.clone());
        }
    }
    serde_json::from_value(json).map_err(|error| format!("It cannot be read: {error}."))
}

pub fn set_app(text: &str, settings: &Map<String, Value>) -> Result<String, String> {
    if settings.contains_key("states") {
        return Err("The states of an app are changed one by one, with setState on each one.".into());
    }
    parse_app(text).and_then(|app| with_settings(&app, settings)).map(|app| print_app(&app))
}

pub fn set_state(text: &str, state: &str, settings: &Map<String, Value>) -> Result<String, String> {
    change(text, |app| {
        let own = with_settings(app.states.get(state).unwrap_or(&State::default()), settings)?;
        if own == State::default() {
            drop(app.states.shift_remove(state))
        } else {
            drop(app.states.insert(state.into(), own))
        }
        Ok(())
    })
}

pub fn set_first(text: &str, state: &str) -> Result<String, String> {
    change(text, |app| {
        app.start = Some(state.into());
        Ok(())
    })
}

/// Makes a new state the first one if there was none.
pub fn add_state(text: &str, state: &str) -> Result<String, String> {
    change(text, |app| {
        app.start.get_or_insert_with(|| state.into());
        Ok(())
    })
}

/// Takes away what the file says of a state that its props and events no longer have.
pub fn prune_state(text: &str, state: &str, signature: &Signature) -> Result<String, String> {
    let before = parse_app(text)?;
    let mut app = before.clone();
    let Some(own) = app.states.get_mut(state) else { return Ok(text.into()) };
    let is_there = |name: &String| signature.props.contains_key(name);
    let gone: Vec<String> = own.params.iter().filter(|name| !is_there(name)).cloned().collect();
    let lost: Vec<String> = own.keeps.keys().filter(|name| !is_there(name)).cloned().collect();
    own.params.retain(is_there);
    own.keeps.retain(|name, _| is_there(name));
    own.on.retain(|event, _| signature.events.contains_key(event));
    let nothing = Act::default();
    for act in own.acts_mut() {
        act.keep.retain(|name, _| !lost.contains(name));
        act.toggle.take_if(|name| lost.contains(name));
    }
    own.on.retain(|_, act| *act != nothing);
    for act in app.states.values_mut().flat_map(State::acts_mut).filter(|act| act.go.as_deref() == Some(state)) {
        act.with.retain(|name, _| !gone.contains(name));
    }
    app.states.retain(|_, state| *state != State::default());
    Ok(if app == before { text.into() } else { print_app(&app) })
}

/// Gives the argument of the events that go to a state to a param that it needs and they lack, if it can be it.
pub fn fill_state_params(text: &str, app_name: &str, state: &str, signatures: &Signatures) -> Result<String, String> {
    let known = parse_app(text)?;
    let (Some(target), Some(settings)) = (signatures.get(&state_key(app_name, state)), known.states.get(state)) else { return Ok(text.into()) };
    let mut app = known.clone();
    for (from, own) in &mut app.states {
        for (event, act) in own.on.iter_mut().filter(|(_, act)| act.go.as_deref() == Some(state)) {
            let argument = signatures.get(&state_key(app_name, from)).and_then(|from| from.events.get(event)?.as_ref());
            let missing = settings.params.iter().filter(|name| !act.with.contains_key(*name)).filter_map(|name| target.props.get(name));
            let missing: Vec<&Prop> = missing.filter(|prop| is_required(prop)).collect();
            let ([only], Some(argument)) = (missing.as_slice(), argument) else { continue };
            let is_used = act.with.values().any(|value| value == EVENT_VALUE);
            if !is_used && !argument.optional && is_assignable(&argument.kind, &only.kind) {
                act.with.insert(only.name.clone(), EVENT_VALUE.into());
            }
        }
    }
    Ok(if app == known { text.into() } else { print_app(&app) })
}

/// Gives a new language the addresses of the first one, where each language has its own. `None` if there are none.
pub fn add_state_addresses(text: &str, language: &str) -> Option<String> {
    let mut app = parse_app(text).ok()?;
    let mut has_changed = false;
    for state in app.states.values_mut() {
        let Some(Address::ByLanguage(paths)) = &mut state.path else { continue };
        let Some(first) = paths.values().next().cloned().filter(|_| !paths.contains_key(language)) else { continue };
        paths.insert(language.into(), first);
        has_changed = true;
    }
    has_changed.then(|| print_app(&app))
}

/// Who uses an app, or goes to a state.
pub fn users_of(project: &ProjectSource, name: &str) -> Vec<String> {
    let Some((app, state)) = state_of(name) else {
        return places_of(project)
            .into_iter()
            .filter(|place| place.app == name)
            .map(|place| state_key(&place.within, &place.state))
            .collect::<IndexSet<_>>()
            .into_iter()
            .collect();
    };
    let known = project.apps.get(app).and_then(|text| parse_app(text).ok()).unwrap_or_default();
    let goes = known.states.iter().filter(|(from, own)| *from != state && own.acts().any(|(_, act)| act.go.as_deref() == Some(state)));
    let mut users: IndexSet<String> = goes.map(|(from, _)| state_key(app, from)).collect();
    let linked = inside_of(project, app).into_iter().filter(|key| key != name);
    users.extend(linked.filter(|key| project.components.get(key).is_some_and(|source| links_in(&source.html, STATE_NAME).contains(state))));
    users.into_iter().collect()
}

/// Takes an app away with its states, or only one of them. Who uses it stays: see `users_of`.
pub fn remove_app_or_state(project: &ProjectSource, name: &str) -> Result<ProjectSource, String> {
    let mut project = project.clone();
    let Some((app, state)) = state_of(name) else {
        project.apps.shift_remove(name);
        let prefix = state_key(name, "");
        project.components.retain(|key, _| !key.starts_with(&prefix));
        return Ok(project);
    };
    project.components.shift_remove(name);
    if let Some(text) = project.apps.get_mut(app) {
        *text = change(text, |app| {
            app.states.shift_remove(state);
            app.start.take_if(|start| start == state);
            Ok(())
        })?;
    }
    Ok(project)
}

/// Gives another name to an app or to a state, everywhere. `to` is the name of the state alone.
pub fn rename_app_or_state(project: &ProjectSource, name: &str, to: &str) -> Result<ProjectSource, String> {
    let mut renamed = project.clone();
    let Some((app, state)) = state_of(name) else {
        renamed.apps = project.apps.iter().map(|(key, text)| (if key == name { to } else { key }.to_owned(), text.clone())).collect();
        renamed.components = IndexMap::new();
        for (key, source) in &project.components {
            let key = state_of(key).filter(|(app, _)| *app == name).map_or_else(|| key.clone(), |(_, state)| state_key(to, state));
            renamed.components.insert(key, crate::rename::rename_component_in(source, name, to));
        }
        return Ok(renamed);
    };
    let inside = inside_of(project, app);
    renamed.components = IndexMap::new();
    for (key, source) in &project.components {
        let mut source = source.clone();
        if inside.contains(key) {
            source.html = change_markup(&source.html, &mut |element| {
                let is_own = element.name == "template" && key == name;
                let Some(attribute) = element.attributes.iter_mut().find(|attribute| attribute.name == STATE_NAME).filter(|_| element.name == "a" || is_own)
                else {
                    return false;
                };
                if !crate::semantics::static_value(attribute).is_ok_and(|value| value == state) {
                    return false;
                }
                attribute.value = crate::ast::AttributeValue::Static { value: to.into() };
                attribute.raw = attribute.raw.take().map(|raw| {
                    let at = raw.rfind(state).unwrap_or(raw.len());
                    format!("{}{to}{}", &raw[..at], raw.get(at + state.len()..).unwrap_or_default())
                });
                true
            })?;
        }
        if key == name {
            source.code = crate::rename::rename_types_in(&source.code, state, to);
        }
        renamed.components.insert(if key == name { state_key(app, to) } else { key.clone() }, source);
    }
    if let Some(text) = renamed.apps.get_mut(app) {
        *text = change(text, |app| {
            if app.start.as_deref() == Some(state) {
                app.start = Some(to.into());
            }
            app.states = std::mem::take(&mut app.states).into_iter().map(|(name, own)| (if name == state { to.into() } else { name }, own)).collect();
            for act in app.states.values_mut().flat_map(State::acts_mut).filter(|act| act.go.as_deref() == Some(state)) {
                act.go = Some(to.into());
            }
            Ok(())
        })?;
    }
    Ok(renamed)
}

/// What a state says, to know if it changed.
pub fn settings_of(project: &ProjectSource, name: &str) -> Option<Value> {
    let (app, state) = state_of(name)?;
    let app = parse_app(project.apps.get(app)?).ok()?;
    Some(json!(app.states.get(state)?))
}
