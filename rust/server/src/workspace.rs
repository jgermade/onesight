//! Changes in the files of a project, one at a time, with their history.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use indexmap::{IndexMap, IndexSet};
use onesight_core::apps::{add_state_addresses, settings_of};
use onesight_core::content::{ContentReference, ListChange, ProjectContent, changed_list, member_at, read_content, without_words};
use onesight_core::json::print_json;
use onesight_core::operations::{Operation, apply_operations, introduced_problems};
use onesight_core::project::{self, ComponentSource, ProjectSource, app_file, project_files};
use onesight_core::rename::has_links;
use onesight_core::translate::{Translatable, file_of, make_translatable};
use onesight_core::validate::ProjectDiagnostic;
use onesight_core::views::{VIEWS, add_addresses, parse_views};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::content::{Content, load_content};
use crate::files::{Layers, Texts, load_layers, load_project, read_brand_name, split_layers, write_files};
use crate::integration::with_member;
use crate::paths::{read_optional, relative, resolve};
use crate::settings::{ContentSettings, SETTINGS, is_language, load_settings};
use crate::values::{Place, Sources, known_values, variables_in};
use crate::yaml::{self, YamlError, add_member, replace_item, replace_value, with_value};

pub const TYPES: &str = "types.ts";
const MAX_STEPS: usize = 200;

/// Of a component, to know if somebody changed it.
pub fn revision_of(source: &ComponentSource) -> String {
    revision_with(&texts_in(source))
}

/// Without code, it is the revision that it had before there was any.
fn texts_in(ComponentSource { html, css, fixtures, code }: &ComponentSource) -> Vec<&str> {
    [Some(html), Some(css), Some(fixtures), Some(code).filter(|code| !code.is_empty())].into_iter().flatten().map(String::as_str).collect()
}

/// The one of a component or an app of a project. A view or a state has also what it does.
pub fn revision_in(project: &ProjectSource, name: &str) -> Option<String> {
    if let Some(app) = project.apps.get(name) {
        return Some(revision_with(&[app]));
    }
    let source = project.components.get(name)?;
    let views = parse_views(&project.views).unwrap_or_default();
    let does = views.views.get(name).and_then(|settings| serde_json::to_string(settings).ok()).or_else(|| Some(settings_of(project, name)?.to_string()));
    Some(does.map_or_else(|| revision_of(source), |does| revision_with(&[texts_in(source), vec![&does]].concat())))
}

fn revision_with(texts: &[&str]) -> String {
    hex::encode(Sha256::digest(Value::from(texts.to_vec()).to_string()))[..12].into()
}

/// Whole texts, not only the difference: a step is undone only if nobody touched its files.
struct Step {
    component: String,
    /// The name that the component had before, if the step is to rename it.
    previous: Option<String>,
    files: IndexMap<PathBuf, Change>,
}

struct Change {
    before: Option<String>,
    after: Option<String>,
}

#[derive(Default)]
struct History {
    undo: Vec<Step>,
    redo: Vec<Step>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Undo,
    Redo,
}

/// A components directory, with the changes made through this process. The editor and every
/// MCP client share it.
pub struct Workspace {
    pub directory: PathBuf,
    history: Mutex<History>,
}

impl Workspace {
    pub fn new(directory: impl Into<PathBuf>) -> Self {
        Self { directory: directory.into(), history: Mutex::default() }
    }

    /// Waits for its turn, so that two changes never overwrite each other.
    pub fn enter(&self) -> Session<'_> {
        Session { directory: &self.directory, history: self.history.lock().unwrap_or_else(PoisonError::into_inner) }
    }
}

/// The turn of who reads or changes the files.
pub struct Session<'a> {
    pub directory: &'a Path,
    history: MutexGuard<'a, History>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Reason {
    Conflict,
    Missing,
    Invalid,
}

/// Why nothing was saved.
#[derive(Clone, Debug)]
pub struct Refusal {
    pub reason: Reason,
    /// What the problems refer to.
    pub project: ProjectSource,
    pub message: String,
    /// Problems that the change would leave.
    pub introduced: Vec<ProjectDiagnostic>,
}

#[derive(Debug)]
pub enum Failure {
    Refused(Box<Refusal>),
    Io(io::Error),
}

impl From<io::Error> for Failure {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

/// How the project is after a change.
#[derive(Clone, Debug)]
pub struct Saved {
    pub project: ProjectSource,
    pub files: Vec<String>,
}

pub type Outcome = Result<Saved, Failure>;

pub fn refuse<T>(reason: Reason, project: &ProjectSource, message: impl Into<String>) -> Result<T, Failure> {
    Err(Failure::Refused(Box::new(Refusal { reason, project: project.clone(), message: message.into(), introduced: Vec::new() })))
}

pub fn refuse_with<T>(introduced: Vec<ProjectDiagnostic>, project: &ProjectSource, message: &str) -> Result<T, Failure> {
    Err(Failure::Refused(Box::new(Refusal { reason: Reason::Invalid, project: project.clone(), message: message.into(), introduced })))
}

#[derive(Clone, Debug, Deserialize)]
pub struct TextChange {
    pub language: String,
    pub file: String,
    pub key: Vec<String>,
    /// The value it had for who changes it: it is not saved over another one.
    pub before: Value,
    pub value: Value,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ItemChange {
    pub file: String,
    /// The list.
    pub key: Vec<String>,
    /// How many items it had for who changes it.
    pub count: usize,
    pub change: ListChange,
}

/// A text that a language lacks.
#[derive(Clone, Debug, Deserialize)]
pub struct Translation {
    pub file: String,
    /// Such as `facts.0.label`.
    pub key: String,
    pub value: String,
}

/// The components of a brand go to the project, and only the command does it.
pub const NOT_TURNED: &str =
    "The components of this design are of its brand, and with apps they are of the project. Turn it first, with: onesight <components directory> --to-apps";

const NO_LANGUAGES: &str = "The project has no languages yet. Add one first.";

/// Writes a text that a language does not have yet, with the ones around it empty if they are not there either.
fn add_text(text: &str, own: Option<&Value>, base: &Value, key: &[String], value: &Value) -> Result<String, YamlError> {
    let own = own.unwrap_or(&Value::Null);
    let depth = (0..key.len()).rev().find(|depth| member_at(own, &key[..*depth]).is_some()).unwrap_or(0);
    let (holder, inside) = (&key[..depth], &key[depth + 1..]);
    let around = member_at(base, &key[..=depth]).map(|around| without_words(around, None)).unwrap_or_default();
    let added = if inside.is_empty() { value.clone() } else { with_value(&around, inside, value.clone()) };
    add_member(text, holder, &key[depth], &added)
}

/// The name of the kind of a value in JavaScript.
fn kind_of(value: &Value) -> &'static str {
    match value {
        Value::String(_) => "string",
        Value::Number(_) => "number",
        Value::Bool(_) => "boolean",
        _ => "object",
    }
}

impl Session<'_> {
    /// Applies and saves operations, all or none. A component that they create is of the project, or of its brand.
    pub fn apply_change(&mut self, component: &str, revision: Option<&str>, operations: &[Operation], for_brand: bool) -> Outcome {
        let layers = load_layers(self.directory)?;
        let project = &layers.project;
        let is_new = !project.components.contains_key(component) && !project.apps.contains_key(component);
        if for_brand && layers.brand.is_none() {
            return refuse(Reason::Invalid, project, "This app has no brand yet.");
        }
        if for_brand && is_new && !project.apps.is_empty() {
            return refuse(Reason::Invalid, project, "This project has apps, so its components are of the project. A brand is only how it looks.");
        }
        let brings_apps = operations.iter().any(|operation| matches!(operation, Operation::CreateApp | Operation::TurnIntoApp { .. }));
        if brings_apps && read_brand_name(self.directory).is_some() {
            return refuse(Reason::Invalid, project, "A brand has no apps: they are of each project.");
        }
        if brings_apps && project.apps.is_empty() && layers.brand.as_ref().is_some_and(|brand| !brand.files.components.is_empty()) {
            return refuse(Reason::Invalid, project, NOT_TURNED);
        }
        match (!is_new).then_some(()) {
            Some(()) if revision != revision_in(project, component).as_deref() => {
                let message = if revision.is_none() { "The revision is missing.".into() } else { format!("\"{component}\" has changed since that revision.") };
                return refuse(Reason::Conflict, project, message);
            }
            None if !matches!(operations.first(), Some(Operation::Create { .. } | Operation::CreateApp)) => {
                return refuse(Reason::Missing, project, format!("There is no component \"{component}\"."));
            }
            _ => {}
        }
        let for_brand = for_brand && is_new;
        if (for_brand || read_brand_name(self.directory).is_some())
            && operations.iter().any(|operation| matches!(operation, Operation::Create { view: true, .. }))
        {
            return refuse(Reason::Invalid, project, "A brand has no views: they are of each app.");
        }
        let result = match apply_operations(project, component, operations) {
            Ok(result) => result,
            Err(error) => {
                let name = operations.get(error.index).map_or("", Operation::name);
                return refuse(Reason::Invalid, project, format!("Operation {} ({name}) failed: {}", error.index + 1, error.message));
            }
        };
        if !result.introduced.is_empty() {
            return refuse_with(result.introduced, &result.project, "The operations leave errors.");
        }
        let is_shared = for_brand
            || layers.brand.as_ref().is_some_and(|brand| brand.files.components.contains_key(component)) && !layers.own.components.contains_key(component);
        if is_shared && result.project.components.get(component).is_some_and(|source| has_links(&source.html)) {
            return refuse(
                Reason::Invalid,
                project,
                "It is of the brand, and its apps do not have the same views. It can emit an event, or have a slot for the link.",
            );
        }
        if let Some(brand) = layers.brand.as_ref().filter(|_| for_brand) {
            let brand_now = brand.files.clone().into_project(None);
            let mut brand_after = brand_now.clone();
            brand_after.components.extend(result.project.components.get(component).map(|source| (component.into(), source.clone())));
            let introduced = introduced_problems(&brand_now, &brand_after);
            if !introduced.is_empty() {
                return refuse_with(introduced, project, "It needs something that the brand does not have.");
            }
            let known = known_values(&layers, &Sources::default());
            let only_here = |name: &String| known.get(name).is_some_and(|value| value.place == Place::Project && value.brand_value.is_none());
            let css = result.project.components.get(component).map(|source| source.css.as_str()).unwrap_or_default();
            if let Some(name) = variables_in(css).into_iter().find(only_here) {
                return refuse(Reason::Invalid, project, format!("The brand does not have the value \"{name}\". Share it first."));
            }
        }
        let (mut before, mut after) = (project_files(project), project_files(&result.project));
        let files: IndexSet<String> = result.edits.into_iter().map(|edit| edit.file).collect();
        let mut changes = IndexMap::new();
        for file in &files {
            if file != TYPES {
                let place = match &layers.brand {
                    Some(brand) if for_brand => brand.directory.join(file),
                    _ => place_of(file, &layers),
                };
                changes.insert(place, Change { before: before.shift_remove(file), after: after.shift_remove(file) });
                continue;
            }
            let of_brand = layers.brand.as_ref().map_or("", |brand| &brand.files.types);
            let Some((under, over)) = split_layers(&result.project.types, of_brand, &layers.own.types) else {
                return refuse(Reason::Invalid, project, "Change the types of the brand and the ones of the app apart.");
            };
            if over != layers.own.types {
                changes.insert(TYPES.into(), Change { before: Some(layers.own.types.clone()), after: Some(over) });
            }
            if let Some(brand) = layers.brand.as_ref().filter(|brand| brand.files.types != under) {
                changes.insert(brand.directory.join(TYPES), Change { before: Some(brand.files.types.clone()), after: Some(under) });
            }
        }
        if !changes.is_empty() {
            self.save_step(component, None, changes)?;
        }
        Ok(Saved { project: result.project, files: files.into_iter().collect() })
    }

    /// Changes values of the texts of the site, all or none, in one step. `component` is where
    /// they were changed, for the history.
    pub fn apply_texts(&mut self, component: &str, changes: &[TextChange]) -> Outcome {
        let project = load_project(self.directory)?;
        let Content { data, mut own, files, directories, .. } = load_content(self.directory)?;
        let mut written: IndexMap<PathBuf, Change> = IndexMap::new();
        let mut names = IndexSet::new();
        for TextChange { language, file, key, before, value } in changes {
            let reference = ContentReference { file: file.clone(), key: key.clone() };
            let current = match read_content(&reference, data.as_ref(), Some(language)) {
                Ok(current) => current,
                Err(error) => return refuse(Reason::Missing, &project, error.0),
            };
            let Some(directory) = directories.get(language) else {
                return refuse(Reason::Missing, &project, format!("There is no content file \"{file}\"."));
            };
            if current != before {
                return refuse(Reason::Conflict, &project, "The text changed at the same time, so your change was not saved.");
            }
            if kind_of(value) != kind_of(current) {
                return refuse(Reason::Invalid, &project, format!("\"{}\" is a {}.", key.join("."), kind_of(current)));
            }
            let mine = own.get(language).and_then(|files| files.get(file));
            let is_there = mine.is_some_and(|mine| member_at(mine, key).is_some());
            // The languages without a value of their own follow the first one.
            let is_copy = |other: &TextChange| other.language != *language && other.file == *file && other.key == *key && other.value == *value;
            if mine.and_then(|mine| member_at(mine, key)) == Some(value) || !is_there && changes.iter().any(is_copy) {
                continue;
            }
            let source = files.get(language).and_then(|files| files.get(file));
            let path = source.map_or_else(|| directory.join(file), |source| source.path.clone());
            let text = written.get(&path).and_then(|change| change.after.as_deref()).or(source.map(|source| source.text.as_str())).unwrap_or_default();
            let base = data.as_ref().and_then(|data| data.files.get(data.languages.first()?)?.get(file)).unwrap_or(&Value::Null);
            let changed = if is_there { replace_value(text, key, value) } else { add_text(text, mine, base, key, value) };
            let (after, now) = match changed.and_then(|after| yaml::read(&after).map(|now| (after, now))) {
                Ok(changed) => changed,
                Err(error) => return refuse(Reason::Invalid, &project, error.0),
            };
            own.entry(language.clone()).or_default().insert(file.clone(), now);
            written.insert(path, Change { before: source.map(|source| source.text.clone()), after: Some(after) });
            names.insert(format!("{language}/{file}"));
        }
        if written.is_empty() {
            return Ok(Saved { project, files: Vec::new() });
        }
        let changed = ProjectSource { content: data.map(|data| ProjectContent::new(data.languages, own)), ..project.clone() };
        let introduced = introduced_problems(&project, &changed);
        if !introduced.is_empty() {
            return refuse_with(introduced, &changed, "The text leaves errors.");
        }
        self.save_step(component, None, written)?;
        Ok(Saved { project: changed, files: names.into_iter().collect() })
    }

    /// Writes texts that a language lacks, by their file and their key, in one step.
    pub fn translate(&mut self, language: &str, texts: &[Translation]) -> Outcome {
        let project = load_project(self.directory)?;
        let Some(content) = &project.content else { return refuse(Reason::Missing, &project, NO_LANGUAGES) };
        if !content.languages.iter().skip(1).any(|known| known == language) {
            return refuse(Reason::Missing, &project, format!("\"{language}\" is not a language that the texts are translated to."));
        }
        let mut changes = Vec::new();
        for Translation { file, key, value } in texts {
            let reference = ContentReference { file: file.clone(), key: key.split('.').map(String::from).collect() };
            if !content.is_pending(language, &reference) {
                return refuse(Reason::Invalid, &project, format!("\"{key}\" of \"{file}\" is not pending in \"{language}\"."));
            }
            let before = match read_content(&reference, Some(content), Some(language)) {
                Ok(before) => before.clone(),
                Err(error) => return refuse(Reason::Missing, &project, error.0),
            };
            changes.push(TextChange { language: language.into(), file: file.clone(), key: reference.key, before, value: value.clone().into() });
        }
        self.apply_texts(language, &changes)
    }

    /// Adds a language to the texts of the site. `base` is the one that they are in, if there were none.
    pub fn add_language(&mut self, language: &str, base: Option<&str>) -> Outcome {
        let project = load_project(self.directory)?;
        let loaded = load_settings(self.directory)?;
        if let Some(problem) = loaded.problems.first() {
            return refuse(Reason::Invalid, &project, problem);
        }
        let is_first = loaded.settings.content.is_none();
        let ContentSettings { path, mut languages } = loaded
            .settings
            .content
            .unwrap_or_else(|| ContentSettings { path: "texts/{language}".into(), languages: base.map(String::from).into_iter().collect() });
        let Some(first) = languages.first().cloned() else {
            return refuse(Reason::Invalid, &project, "Say also the language that the texts are in now.");
        };
        if let Some(wrong) = [language, &first].into_iter().find(|code| !is_language(code)) {
            return refuse(Reason::Invalid, &project, format!("\"{wrong}\" is not the code of a language, as \"en\" or \"pt-BR\"."));
        }
        if languages.iter().any(|known| known.eq_ignore_ascii_case(language)) {
            return refuse(Reason::Invalid, &project, format!("\"{language}\" is already a language of the project."));
        }
        languages.push(language.into());
        let settings = ContentSettings { path, languages };
        let text = read_optional(&self.directory.join(SETTINGS)).ok().flatten();
        let value = print_json(&json!({ "path": settings.path, "languages": settings.languages }));
        let changed = with_member(text.as_deref().filter(|text| !text.trim().is_empty()).unwrap_or("{}\n"), "content", Some(&value));
        if serde_json::from_str::<Value>(&changed).is_err() {
            return refuse(Reason::Invalid, &project, format!("{SETTINGS} could not be changed. Write \"content\" in it by hand."));
        }
        let mut before = Texts::from([(SETTINGS.into(), text)]);
        let mut after = Texts::from([(SETTINGS.into(), Some(changed))]);
        if let Some(views) = add_addresses(&project.views, language) {
            before.insert(VIEWS.into(), Some(project.views.clone()));
            after.insert(VIEWS.into(), Some(views));
        }
        for (app, text) in &project.apps {
            if let Some(changed) = add_state_addresses(text, language) {
                before.insert(app_file(app).into(), Some(text.clone()));
                after.insert(app_file(app).into(), Some(changed));
            }
        }
        if is_first {
            // The settings name it, and it has nothing yet.
            std::fs::create_dir_all(resolve(self.directory, settings.path_for(&first)))?;
        }
        self.save_texts(project, language, &before, after, None)
    }

    /// Takes the texts of a node of a component, and of all in it, to the files of the site.
    pub fn make_translatable(&mut self, component: &str, revision: Option<&str>, node: &[usize]) -> Outcome {
        let layers = load_layers(self.directory)?;
        let project = &layers.project;
        if project.components.contains_key(component) && revision != revision_in(project, component).as_deref() {
            return refuse(Reason::Conflict, project, format!("\"{component}\" has changed since that revision."));
        }
        let Content { data: Some(data), files, directories, .. } = load_content(self.directory)? else {
            return refuse(Reason::Missing, project, NO_LANGUAGES);
        };
        let Some((first, directory)) = data.languages.first().and_then(|first| Some((first, directories.get(first)?))) else {
            return refuse(Reason::Missing, project, NO_LANGUAGES);
        };
        let file = file_of(component);
        let known = data.files.get(first).and_then(|files| files.get(&file)).and_then(Value::as_object);
        let taken: Vec<String> = known.into_iter().flat_map(|known| known.keys().cloned()).collect();
        let Translatable { project: mut changed, texts, components, .. } = match make_translatable(project, component, node, &taken) {
            Ok(result) => result,
            Err(problem) => return refuse(Reason::Invalid, project, problem),
        };
        let is_shared = |name: &&String| {
            layers.brand.as_ref().is_some_and(|brand| brand.files.components.contains_key(*name)) && !layers.own.components.contains_key(*name)
        };
        if let Some(shared) = components.iter().find(is_shared) {
            return refuse(
                Reason::Invalid,
                project,
                format!("\"{shared}\" is of the brand, and its apps do not share their texts. Give it the text as a prop."),
            );
        }
        let source = files.get(first).and_then(|files| files.get(&file));
        let before = source.map(|source| source.text.clone());
        let mut text = before.clone().unwrap_or_default();
        for (key, value) in texts {
            text = match add_member(&text, &[], &key, &value.into()) {
                Ok(text) => text,
                Err(error) => return refuse(Reason::Invalid, project, error.0),
            };
        }
        let mut own = load_content(self.directory)?.own;
        own.entry(first.clone()).or_default().insert(file.clone(), yaml::read(&text).unwrap_or_default());
        changed.content = Some(ProjectContent::new(data.languages.clone(), own));
        let introduced = introduced_problems(project, &changed);
        if !introduced.is_empty() {
            return refuse_with(introduced, &changed, "The text cannot be of the site.");
        }
        let mut written = IndexMap::from([(source.map_or_else(|| directory.join(&file), |source| source.path.clone()), Change { before, after: Some(text) })]);
        let mut names = vec![format!("{first}/{file}")];
        let (mut old, mut new) = (project_files(project), project_files(&changed));
        for name in &components {
            for (path, _) in parts_of(name, &changed.components[name]) {
                let change = Change { before: old.shift_remove(&path), after: new.shift_remove(&path) };
                if change.before != change.after {
                    written.insert(PathBuf::from(&path), change);
                    names.push(path);
                }
            }
        }
        self.save_step(component, None, written)?;
        Ok(Saved { project: changed, files: names })
    }

    /// Changes one item of a list of the texts, in every language.
    pub fn apply_item(&mut self, component: &str, ItemChange { file, key, count, change }: &ItemChange) -> Outcome {
        let project = load_project(self.directory)?;
        let loaded = load_content(self.directory)?;
        let Some(content) = loaded.data else {
            return refuse(Reason::Missing, &project, format!("There is no content file \"{file}\"."));
        };
        let is_there = match change {
            ListChange::Move { index, to } => index < count && to < count,
            ListChange::Duplicate { index } | ListChange::Remove { index } => index < count,
        };
        if !is_there {
            return refuse(Reason::Invalid, &project, "There is no such item.");
        }
        let mut own = loaded.own;
        let mut written = IndexMap::new();
        let mut files = Vec::new();
        for language in &content.languages {
            let reference = ContentReference { file: file.clone(), key: key.clone() };
            let list = match read_content(&reference, Some(&content), Some(language)) {
                Ok(list) => list.as_array(),
                Err(error) => return refuse(Reason::Missing, &project, format!("{language}: {error}")),
            };
            let source = loaded.files.get(language).and_then(|files| files.get(file));
            let place = own.get_mut(language).and_then(|files| files.get_mut(file));
            let mine = place.as_ref().and_then(|place| member_at(place, key));
            if Some(language) != content.languages.first() && mine.is_none_or(Value::is_null) {
                // It follows the first one.
                continue;
            }
            let (Some(source), Some(list), Some(place)) = (source, mine.and_then(Value::as_array).cloned().filter(|_| list.is_some()), place) else {
                return refuse(Reason::Missing, &project, format!("{language}: \"{}\" is not a list.", key.join(".")));
            };
            if list.len() != *count {
                let message = format!("The list has {} items in \"{language}\" and not {count}, so nothing was changed.", list.len());
                return refuse(Reason::Conflict, &project, message);
            }
            *place = with_value(place, key, changed_list(&list, *change).into());
            files.push(format!("{language}/{file}"));
            match replace_item(&source.text, key, *change) {
                Ok(after) => drop(written.insert(source.path.clone(), Change { before: Some(source.text.clone()), after: Some(after) })),
                Err(error) => return refuse(Reason::Invalid, &project, format!("{language}: {error}")),
            }
        }
        let changed = ProjectSource { content: Some(ProjectContent::new(content.languages, own)), ..project.clone() };
        let introduced = introduced_problems(&project, &changed);
        if !introduced.is_empty() {
            return refuse_with(introduced, &changed, "The list leaves errors.");
        }
        self.save_step(component, None, written)?;
        Ok(Saved { project: changed, files })
    }

    /// Saves the texts that changed, in one step.
    pub fn save_texts(&mut self, project: ProjectSource, name: &str, before: &Texts, after: Texts, previous: Option<&str>) -> Outcome {
        let mut written = IndexMap::new();
        for (file, after) in after {
            let before = before.get(&file).cloned().flatten();
            if before != after {
                written.insert(file, Change { before, after });
            }
        }
        if written.is_empty() {
            return Ok(Saved { project, files: Vec::new() });
        }
        let files = written.keys().map(|file| self.show(file)).collect();
        self.save_step(name, previous, written)?;
        Ok(Saved { project: load_project(self.directory)?, files })
    }

    /// Writes files, and remembers how they were.
    fn save_step(&mut self, component: &str, previous: Option<&str>, files: IndexMap<PathBuf, Change>) -> io::Result<()> {
        write_files(self.directory, files.iter().map(|(file, change)| (file, change.after.as_deref())))?;
        self.history.undo.push(Step { component: component.into(), previous: previous.map(String::from), files });
        if self.history.undo.len() > MAX_STEPS {
            self.history.undo.remove(0);
        }
        self.history.redo.clear();
        Ok(())
    }

    /// Undoes or redoes the last step, and gives the component that it changed or why it did not.
    pub fn take_step(&mut self, direction: Direction) -> io::Result<Result<String, String>> {
        let is_undo = direction == Direction::Undo;
        let name = if is_undo { "undo" } else { "redo" };
        let directory = self.directory;
        let History { undo, redo } = &mut *self.history;
        let (from, to) = if is_undo { (undo, redo) } else { (redo, undo) };
        let Some(step) = from.last() else { return Ok(Err(format!("There is nothing to {name}."))) };
        for (file, Change { before, after }) in &step.files {
            let expected = if is_undo { after } else { before };
            let now = read_optional(&resolve(directory, file)).ok().flatten();
            if now.unwrap_or_default() != expected.as_deref().unwrap_or_default() {
                let message = format!("{} was changed outside the editor, so there is nothing safe to {name}.", show(directory, file));
                // The steps under it start from files that no longer exist either.
                from.clear();
                return Ok(Err(message));
            }
        }
        write_files(directory, step.files.iter().map(|(file, Change { before, after })| (file, if is_undo { before } else { after }.as_deref())))?;
        let component = step.previous.as_ref().filter(|_| is_undo).unwrap_or(&step.component).clone();
        to.extend(from.pop());
        Ok(Ok(component))
    }

    /// The component that the next step would change, back and forward.
    pub fn next_steps(&self) -> (Option<&str>, Option<&str>) {
        (self.history.undo.last().map(|step| step.component.as_str()), self.history.redo.last().map(|step| step.component.as_str()))
    }

    fn show(&self, file: &Path) -> String {
        show(self.directory, file)
    }
}

/// A file as people see it from the project.
fn show(directory: &Path, file: &Path) -> String {
    if file.is_absolute() { relative(directory, file) } else { file.to_string_lossy().into_owned() }
}

/// Where a file of a component is: in the project or in its brand.
fn place_of(file: &str, Layers { own, brand, .. }: &Layers) -> PathBuf {
    let name = file.split('/').next().unwrap_or_default();
    match brand {
        Some(brand) if brand.files.components.contains_key(name) && !own.components.contains_key(name) => brand.directory.join(file),
        _ => file.into(),
    }
}

/// The files of a component that have something, with their texts.
pub fn parts_of<'a>(name: &'a str, ComponentSource { html, css, fixtures, code }: &'a ComponentSource) -> impl Iterator<Item = (String, &'a str)> {
    let parts = [("html", html.as_str()), ("css", css), ("fixtures.json", fixtures), ("client.ts", code)];
    parts.into_iter().filter(|(_, text)| !text.is_empty()).map(move |(end, text)| (project::file_of(name, end), text))
}
