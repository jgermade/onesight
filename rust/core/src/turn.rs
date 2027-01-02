//! Turns designs with views into one with apps: each one is an app, and each of its views a state.

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;

use crate::apps::{App, STATE_NAME, State, act_of, change_markup, change_word, is_ambiguous, print_app, published, state_key};
use crate::ast::AttributeValue;
use crate::operations::is_view;
use crate::project::{ComponentSource, ProjectSource};
use crate::rename::rename_component_in;
use crate::text::is_name;
use crate::types::interface_ranges;
use crate::validate::{is_view_name, validate_project};
use crate::views::{ViewSettings, parse_views};

/// Something that has another name, because two designs had it and it was not the same.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Renamed {
    pub app: String,
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug)]
pub struct Turned {
    pub project: ProjectSource,
    pub renamed: Vec<Renamed>,
}

/// One project from one or more designs, each one with the name of its app. The components of all of them are together.
pub fn turn_to_apps(designs: &[(String, ProjectSource)]) -> Result<Turned, String> {
    let mut all = Turned { project: ProjectSource::default(), renamed: Vec::new() };
    for (index, (name, design)) in designs.iter().enumerate() {
        let turned = turn_one(name, design)?;
        if index == 0 {
            all.project = turned;
        } else {
            all.join(name, turned)?;
        }
    }
    if let Some(problem) = validate_project(&all.project).diagnostics.first() {
        return Err(format!("The result would have errors. {}: {}", problem.file, problem.diagnostic.message));
    }
    Ok(all)
}

fn turn_one(name: &str, design: &ProjectSource) -> Result<ProjectSource, String> {
    if !is_view_name(name) {
        return Err(format!("\"{name}\" is not a name for an app: it is written as contact-form."));
    }
    if !design.apps.is_empty() {
        return Err("It has apps already.".into());
    }
    if let Some(problem) = validate_project(design).diagnostics.first() {
        return Err(format!("The design has errors, so it cannot be turned. {}: {}", problem.file, problem.diagnostic.message));
    }
    let views = parse_views(&design.views)?;
    let is_screen = |key: &String| design.components.get(key).is_some_and(|source| is_view(&source.html));
    if design.components.contains_key(name) {
        return Err(format!("\"{name}\" is already the name of a component or a view. Give the app another one."));
    }
    let mut turned = ProjectSource { views: String::new(), components: IndexMap::new(), ..design.clone() };
    for (key, source) in &design.components {
        let html = change_word(&source.html, "view", STATE_NAME)?;
        let key = if is_screen(key) { state_key(name, key) } else { key.clone() };
        turned.components.insert(key, ComponentSource { html, ..source.clone() });
    }
    let first = design.components.keys().filter(|key| is_screen(key)).min().cloned();
    let mut app = App { start: views.start.clone().or(first), ..App::default() };
    for (view, ViewSettings { title, description, path, params, state, on }) in &views.views {
        let on: IndexMap<_, _> = on.iter().map(|(event, action)| (event.clone(), act_of(action))).collect();
        if let Some((event, _)) = on.iter().find(|(_, act)| is_ambiguous(act)) {
            return Err(format!("\"{view}\": with \"{event}\", it writes a text between braces, which in an app is something that it has. Change it first."));
        }
        let state = State {
            title: title.clone(),
            description: description.clone(),
            path: path.clone(),
            params: params.clone(),
            keeps: state.clone(),
            on,
            ..State::default()
        };
        app.states.insert(view.clone(), state);
    }
    turned.apps = IndexMap::from([(name.to_owned(), print_app(&app))]);
    check_same(name, design, &turned)?;
    Ok(turned)
}

/// What the exporters get has to be what they got before. The first view, if nothing said it, was the first one by its name.
fn check_same(name: &str, design: &ProjectSource, turned: &ProjectSource) -> Result<(), String> {
    let back = published(turned, name)?;
    let (before, mut after) = (parse_views(&design.views)?, parse_views(&back.views)?);
    after.start.take_if(|_| before.start.is_none());
    let is_same = before == after && design.components == back.components && design.types == back.types && design.tokens == back.tokens;
    if is_same { Ok(()) } else { Err("The result would not be the same, so nothing was turned. This is an error of 1sight.".into()) }
}

impl Turned {
    fn join(&mut self, name: &str, other: ProjectSource) -> Result<(), String> {
        let known = &self.project;
        if known.apps.contains_key(name) || known.components.contains_key(name) || other.components.keys().any(|key| known.apps.contains_key(key)) {
            return Err(format!("There are two things called \"{name}\". Give the app another name."));
        }
        if known.tokens != other.tokens {
            return Err(format!("\"{name}\" has other design values. Two apps with a different look cannot be together until each one has its brand."));
        }
        if known.content.is_some() && other.content.is_some() {
            return Err(format!("\"{name}\" has texts of its own, and so does another one. They cannot be together yet."));
        }
        let (own_types, other_types) = (declarations(&known.types)?, declarations(&other.types)?);
        let (mut types, mut components) = (IndexMap::new(), IndexMap::new());
        // What changes its name changes what uses it, which then is not the same either.
        let joined = loop {
            let renamed = with_names(&other, &types, &components)?;
            let texts = declarations(&renamed.types)?;
            let is_other = |(key, text): &(&String, &String)| own_types.get(*key).is_some_and(|own| own != *text);
            let new_type = texts.iter().find(is_other).map(|(key, _)| key.clone());
            let new_component = renamed.components.iter().find(|(key, source)| known.components.get(*key).is_some_and(|own| own != *source));
            if let Some(key) = new_type {
                let to = free_name(&format!("{key}Of{}", crate::model::pascal_case(name)), "", |to| own_types.contains_key(to) || other_types.contains_key(to));
                types.insert(key, to);
            } else if let Some((key, _)) = new_component {
                let to = free_name(&format!("{key}-{name}"), "-", |to| {
                    known.components.contains_key(to) || other.components.contains_key(to) || known.apps.contains_key(to)
                });
                components.insert(key.clone(), to);
            } else {
                break renamed;
            }
        };
        let new = declarations(&joined.types)?.into_iter().filter(|(key, _)| !own_types.contains_key(key)).map(|(_, text)| text);
        let all: Vec<String> = [self.project.types.trim_end().to_owned()].into_iter().filter(|text| !text.is_empty()).chain(new).collect();
        if all.len() > 1 || self.project.types.is_empty() {
            self.project.types = all.join("\n\n") + if all.is_empty() { "" } else { "\n" };
        }
        for (key, source) in joined.components {
            self.project.components.entry(key).or_insert(source);
        }
        self.project.components.sort_keys();
        self.project.apps.extend(joined.apps);
        self.project.content = self.project.content.take().or(joined.content);
        let renamed = types.into_iter().chain(components).map(|(from, to)| Renamed { app: name.into(), from, to });
        self.renamed.extend(renamed);
        Ok(())
    }
}

fn free_name(name: &str, before: &str, is_taken: impl Fn(&str) -> bool) -> String {
    let others = (2..).map(|number| format!("{name}{before}{number}"));
    std::iter::once(name.to_owned()).chain(others).find(|name| !is_taken(name)).unwrap_or_else(|| name.into())
}

/// Each type with its text.
fn declarations(types: &str) -> Result<IndexMap<String, String>, String> {
    let ranges = interface_ranges(types).map_err(|error| error.0.message)?;
    Ok(ranges.into_iter().map(|(name, (start, end))| (name, types[start..end].to_owned())).collect())
}

/// A design with other names for some of its types and components.
fn with_names(design: &ProjectSource, types: &IndexMap<String, String>, components: &IndexMap<String, String>) -> Result<ProjectSource, String> {
    let mut result = ProjectSource { components: IndexMap::new(), types: rename_types(&design.types, types), ..design.clone() };
    for (key, source) in &design.components {
        let mut source = source.clone();
        for (from, to) in components {
            source = rename_component_in(&source, from, to);
        }
        if !types.is_empty() {
            source.html = change_markup(&source.html, &mut |element| {
                let Some(attribute) = element.attributes.iter_mut().find(|attribute| attribute.name == "props").filter(|_| element.name == "template") else {
                    return false;
                };
                let AttributeValue::Static { value } = &mut attribute.value else { return false };
                *value = rename_types(value, types);
                attribute.raw = attribute.raw.take().map(|raw| rename_types(&raw, types));
                true
            })?;
        }
        result.components.insert(components.get(key).unwrap_or(key).clone(), source);
    }
    Ok(result)
}

/// Each word that is the name of a type. A text between quotes that is the same is one of the values of a union.
fn rename_types(text: &str, names: &IndexMap<String, String>) -> String {
    let mut result = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(is_name) {
        let length = rest[start..].find(|c| !is_name(c)).unwrap_or(rest.len() - start);
        let (before, word) = (&rest[..start], &rest[start..start + length]);
        result.push_str(before);
        // A type goes after ":", and its declaration after "interface".
        let is_type = result.trim_end().ends_with(':') || result.trim_end().ends_with("interface");
        result.push_str(names.get(word).filter(|_| is_type).map_or(word, String::as_str));
        rest = &rest[start + length..];
    }
    result + rest
}

/// What only opens and closes in the states of an app, and so is for a component to remember: the name, and the states.
pub fn to_remember(app: &App) -> IndexMap<String, IndexSet<String>> {
    let mut found: IndexMap<String, IndexSet<String>> = IndexMap::new();
    for (name, state) in &app.states {
        for key in state.keeps.iter().filter(|(_, value)| matches!(value, Value::Bool(_))).map(|(key, _)| key) {
            found.entry(key.clone()).or_default().insert(name.clone());
        }
    }
    found
}
