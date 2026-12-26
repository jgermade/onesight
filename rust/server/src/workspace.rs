//! Changes in the files of a project, one at a time, with their history.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use indexmap::{IndexMap, IndexSet};
use onesight_core::content::{ContentReference, ListChange, changed_list, read_content};
use onesight_core::operations::{Operation, apply_operations, introduced_problems};
use onesight_core::project::{ComponentSource, ProjectSource, project_files};
use onesight_core::rename::has_links;
use onesight_core::validate::ProjectDiagnostic;
use onesight_core::views::parse_views;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::content::load_content;
use crate::files::{Layers, Texts, load_layers, load_project, read_brand_name, split_layers, write_files};
use crate::paths::{read_optional, relative, resolve};
use crate::values::{Place, Sources, known_values, variables_in};
use crate::yaml::{replace_item, replace_value, with_value};

pub const TYPES: &str = "types.ts";
const MAX_STEPS: usize = 200;

/// Of a component, to know if somebody changed it.
pub fn revision_of(ComponentSource { html, css, fixtures }: &ComponentSource) -> String {
    revision_with(&[html, css, fixtures])
}

/// The one of a component of a project. A view has also what it does.
pub fn revision_in(project: &ProjectSource, name: &str) -> Option<String> {
    let source = project.components.get(name)?;
    let ComponentSource { html, css, fixtures } = source;
    let views = parse_views(&project.views).unwrap_or_default();
    let does = views.views.get(name).and_then(|settings| serde_json::to_string(settings).ok());
    Some(does.map_or_else(|| revision_of(source), |does| revision_with(&[html, css, fixtures, &does])))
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
        let is_new = !project.components.contains_key(component);
        if for_brand && layers.brand.is_none() {
            return refuse(Reason::Invalid, project, "This app has no brand yet.");
        }
        match project.components.get(component) {
            Some(_) if revision != revision_in(project, component).as_deref() => {
                let message = if revision.is_none() { "The revision is missing.".into() } else { format!("\"{component}\" has changed since that revision.") };
                return refuse(Reason::Conflict, project, message);
            }
            None if !matches!(operations.first(), Some(Operation::Create { .. })) => {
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
        let mut loaded = load_content(self.directory)?;
        let mut written: IndexMap<PathBuf, Change> = IndexMap::new();
        let mut names = IndexSet::new();
        for TextChange { language, file, key, before, value } in changes {
            let reference = ContentReference { file: file.clone(), key: key.clone() };
            let current = match read_content(&reference, loaded.data.as_ref(), Some(language)) {
                Ok(current) => current.clone(),
                Err(error) => return refuse(Reason::Missing, &project, error.0),
            };
            let source = loaded.files.get(language).and_then(|files| files.get(file));
            let place = loaded.data.as_mut().and_then(|data| data.files.get_mut(language)?.get_mut(file));
            let (Some(source), Some(place)) = (source, place) else {
                return refuse(Reason::Missing, &project, format!("There is no content file \"{file}\"."));
            };
            if current != *before {
                return refuse(Reason::Conflict, &project, "The text changed at the same time, so your change was not saved.");
            }
            if kind_of(value) != kind_of(&current) {
                return refuse(Reason::Invalid, &project, format!("\"{}\" is a {}.", key.join("."), kind_of(&current)));
            }
            if *value == current {
                continue;
            }
            *place = with_value(place, key, value.clone());
            let text = written.get(&source.path).and_then(|change| change.after.as_deref()).unwrap_or(&source.text);
            match replace_value(text, key, value) {
                Ok(after) => drop(written.insert(source.path.clone(), Change { before: Some(source.text.clone()), after: Some(after) })),
                Err(error) => return refuse(Reason::Invalid, &project, error.0),
            }
            names.insert(format!("{language}/{file}"));
        }
        if written.is_empty() {
            return Ok(Saved { project, files: Vec::new() });
        }
        let changed = ProjectSource { content: loaded.data, ..project.clone() };
        let introduced = introduced_problems(&project, &changed);
        if !introduced.is_empty() {
            return refuse_with(introduced, &changed, "The text leaves errors.");
        }
        self.save_step(component, None, written)?;
        Ok(Saved { project: changed, files: names.into_iter().collect() })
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
        let mut changed = content.clone();
        let mut written = IndexMap::new();
        for language in &content.languages {
            let reference = ContentReference { file: file.clone(), key: key.clone() };
            let list = match read_content(&reference, Some(&content), Some(language)) {
                Ok(list) => list.as_array(),
                Err(error) => return refuse(Reason::Missing, &project, format!("{language}: {error}")),
            };
            let source = loaded.files.get(language).and_then(|files| files.get(file));
            let place = changed.files.get_mut(language).and_then(|files| files.get_mut(file));
            let (Some(source), Some(list), Some(place)) = (source, list, place) else {
                return refuse(Reason::Missing, &project, format!("{language}: \"{}\" is not a list.", key.join(".")));
            };
            if list.len() != *count {
                let message = format!("The list has {} items in \"{language}\" and not {count}, so nothing was changed.", list.len());
                return refuse(Reason::Conflict, &project, message);
            }
            *place = with_value(place, key, changed_list(list, *change).into());
            match replace_item(&source.text, key, *change) {
                Ok(after) => drop(written.insert(source.path.clone(), Change { before: Some(source.text.clone()), after: Some(after) })),
                Err(error) => return refuse(Reason::Invalid, &project, format!("{language}: {error}")),
            }
        }
        let files = content.languages.iter().map(|language| format!("{language}/{file}")).collect();
        let changed = ProjectSource { content: Some(changed), ..project.clone() };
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
pub fn parts_of<'a>(name: &'a str, ComponentSource { html, css, fixtures }: &'a ComponentSource) -> impl Iterator<Item = (String, &'a str)> {
    let parts = [("html", html.as_str()), ("css", css), ("fixtures.json", fixtures)];
    parts.into_iter().filter(|(_, text)| !text.is_empty()).map(move |(end, text)| (format!("{name}/{name}.{end}"), text))
}
