//! The state and the events of the views in a web. The HTML says what depends on the state and what each event does,
//! and one small script does it. What a component shows of the state comes to it through its props.

use std::collections::BTreeSet;

use indexmap::IndexMap;
use onesight_core::expression::NewMemory;
use onesight_core::json::{print_json, quote};
use onesight_core::model::{CompiledProject, ComponentModel, ModelArgument, ModelHandler, ModelNode, ModelValue, ResolvedPath, print_access, walk_model};
use onesight_core::views::{Action, Go, Set, Toggle, ViewSettings};
use serde_json::Value;

use crate::code::print_literal;

/// Which props of each component can change in the page.
pub struct Live<'a> {
    props: IndexMap<&'a str, BTreeSet<&'a str>>,
    /// Whether there is something for the script to do.
    pub is_used: bool,
}

impl<'a> Live<'a> {
    pub fn of(project: &'a CompiledProject) -> Self {
        let mut props: IndexMap<&str, BTreeSet<&str>> = IndexMap::new();
        let mut is_used = false;
        for model in project.components.values().filter(|model| model.is_view) {
            // Without events, nothing changes it.
            let settings = project.views.views.get(&model.name).filter(|_| !model.events.is_empty());
            let state: BTreeSet<&str> = settings.into_iter().flat_map(|settings| settings.state.keys().map(String::as_str)).collect();
            is_used |= !model.events.is_empty();
            props.insert(&model.name, state);
        }
        for model in project.components.values().filter(|model| !model.remembers.is_empty()) {
            is_used = true;
            props.insert(&model.name, model.remembers.iter().map(|memory| memory.name.as_str()).collect());
        }
        // Until nothing else takes one: no component contains itself.
        let mut waiting: Vec<&str> = props.keys().copied().collect();
        while let Some(name) = waiting.pop() {
            let own = props.get(name).cloned().unwrap_or_default();
            walk_model(std::slice::from_ref(&project.components[name].root), &mut |node| {
                let ModelNode::Instance(instance) = node else { return };
                let taken = instance
                    .props
                    .iter()
                    .filter(|prop| matches!(&prop.value, ModelValue::Expression { condition } if own.contains(condition.path.path[0].as_str())));
                let known = props.entry(&instance.component).or_default();
                let before = known.len();
                known.extend(taken.map(|prop| prop.name.as_str()));
                if known.len() > before {
                    waiting.push(&instance.component);
                }
            });
        }
        Self { props, is_used }
    }

    pub fn has(&self, component: &str, path: &ResolvedPath) -> bool {
        self.props.get(component).is_some_and(|props| props.contains(path.path[0].as_str()))
    }
}

/// `$read($live, "isOpen", [], false)`
pub fn print_read(path: &ResolvedPath, negated: bool) -> String {
    let steps: Vec<String> = path.path.iter().skip(1).map(|step| quote(step)).collect();
    format!("$read($live, {}, [{}], {negated})", quote(&path.path[0]), steps.join(", "))
}

impl Live<'_> {
    /// `$on?.select?.({ value: user.id })`, and what the component remembers then. `given` is what the event itself carries.
    pub fn print_call(&self, component: &str, handler: &ModelHandler, given: impl Fn(&str) -> String) -> String {
        let argument = match &handler.argument {
            None => String::new(),
            Some(ModelArgument::Value) => given("value"),
            Some(ModelArgument::Checked) => given("checked"),
            Some(ModelArgument::Path { path }) if self.has(component, path) => format!("{} ?? {{ value: {} }}", print_read(path, false), print_access(path)),
            Some(ModelArgument::Path { path }) => format!("{{ value: {} }}", print_access(path)),
        };
        let told = handler.emit.iter().map(|emit| format!("$on?.{emit}?.({argument})"));
        let changed = handler.changes.iter().map(|change| {
            let state = format!("$own.{}.state", change.name);
            let to = match &change.to {
                NewMemory::Opposite => return format!("{{ toggle: {state} }}"),
                NewMemory::Static { value } => format!("{{ value: {} }}", print_literal(value)),
                NewMemory::Value => given("value"),
                NewMemory::Checked => given("checked"),
            };
            format!("{{ set: {state}, to: {to} }}")
        });
        let all: Vec<String> = told.chain(changed).collect();
        if let [only] = &all[..] { only.clone() } else { format!("$all({})", all.join(", ")) }
    }
}

/// What the events of a view do, for the components in it.
pub fn print_events(model: &ComponentModel, settings: &ViewSettings) -> Vec<String> {
    let read =
        |value: &Value| if value == "$value" { "$value ?? { value: undefined }".into() } else { format!("{{ value: {} }}", print_json(value).trim_end()) };
    let print = |event: &String| {
        let action = match settings.on.get(event) {
            None => format!("({{ send: {}, value: $value }})", quote(event)),
            Some(Action::Toggle(Toggle { toggle })) => format!("({{ toggle: {} }})", quote(toggle)),
            Some(Action::Set(Set { set, to })) => format!("({{ set: {}, to: {} }})", quote(set), read(to)),
            Some(Action::Go(Go { go, with })) => {
                let params: Vec<String> = with.iter().map(|(name, value)| format!("{name}: {}", read(value))).collect();
                format!("$go({}, $language, {{ {} }})", quote(go), params.join(", "))
            }
        };
        let parameter = if action.contains("$value") { "$value" } else { "" };
        format!("  {event}: ({parameter}) => {action},")
    };
    model.events.keys().map(print).collect()
}
