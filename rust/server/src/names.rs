//! Changes the name of something everywhere, or takes it away.

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};

use indexmap::{IndexMap, IndexSet};
use onesight_core::apps::{remove_app_or_state, rename_app_or_state, users_of};
use onesight_core::css::{count_uses, set_design_value};
use onesight_core::model::pascal_case;
use onesight_core::operations::is_view;
use onesight_core::project::{ComponentSource, ProjectSource, app_file, project_files};
use onesight_core::rename::{drop_value, rename_component_in, rename_value, rename_value_in, uses_component};
use onesight_core::validate::{is_component_name, is_view_name, validate_project};
use onesight_core::views::{VIEWS, remove_view, rename_view, views_going_to};
use serde::{Deserialize, Serialize};

use crate::brands::SKIPPED;
use crate::entries::find_entries;
use crate::exports::starts_with;
use crate::files::{Layers, Texts, load_layers, read_brand_name};
use crate::paths::{children, relative, resolve};
use crate::settings::{load_settings, name_of};
use crate::site::load_site;
use crate::values::{KnownValue, Sources, VALUES, all, known_values, values_in, variables_in};
use crate::workspace::{Outcome, Reason, Saved, Session, parts_of, refuse};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NamedKind {
    Value,
    Component,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum NameChange {
    Rename {
        kind: NamedKind,
        name: String,
        to: String,
    },
    /// Uses another value instead, and deletes this one.
    Replace {
        name: String,
        to: String,
    },
    Remove {
        kind: NamedKind,
        name: String,
    },
}

impl NameChange {
    pub fn name(&self) -> &str {
        let (Self::Rename { name, .. } | Self::Replace { name, .. } | Self::Remove { name, .. }) = self;
        name
    }

    pub fn kind(&self) -> NamedKind {
        match self {
            Self::Rename { kind, .. } | Self::Remove { kind, .. } => *kind,
            Self::Replace { .. } => NamedKind::Value,
        }
    }
}

/// A project or a brand where a name can be used.
struct Member {
    name: String,
    directory: PathBuf,
    layers: Layers,
    sources: Sources,
}

impl Member {
    fn load(directory: &Path) -> io::Result<Self> {
        let name = read_brand_name(directory).map_or_else(|| name_of(directory), Ok)?;
        Ok(Self { name, directory: directory.canonicalize()?, layers: load_layers(directory)?, sources: load_site(directory)?.sources })
    }

    /// Whether the component is the project's own one, over the one of the brand.
    fn is_copy(&self, name: &str) -> bool {
        self.layers.own.components.contains_key(name) && self.layers.brand.as_ref().is_some_and(|brand| brand.files.components.contains_key(name))
    }

    /// Its components that use another one.
    fn users_of(&self, name: &str) -> impl Iterator<Item = String> {
        let has_apps = !self.layers.own.apps.is_empty();
        let of_app = if has_apps { users_of(&self.layers.project, name) } else { Vec::new() };
        // A state has the name of its app before its own, so no tag is it. One of an app is counted there.
        let is_app = self.layers.own.apps.contains_key(name);
        let components =
            self.layers.own.components.iter().filter(move |_| !is_app).filter(move |(other, source)| *other != name && uses_component(source, name));
        // Only a view can be gone to.
        components.map(|(other, _)| other.clone()).chain(views_going_to(&self.layers.own.views, name)).chain(of_app)
    }
}

fn declares(css: &str, name: &str) -> bool {
    css.contains(name) && values_in(css).iter().any(|value| value.name == name)
}

/// The project and, if what has the name is shared, everyone who can use it. The project is the first.
fn members_for(directory: &Path, kind: NamedKind, name: &str) -> io::Result<Vec<Member>> {
    let here = Member::load(directory)?;
    let shared = here.layers.brand.as_ref().filter(|brand| match kind {
        NamedKind::Value => declares(&brand.files.tokens, name),
        NamedKind::Component => brand.files.components.contains_key(name),
    });
    let owner = if read_brand_name(directory).is_some() { Some(here.directory.clone()) } else { shared.map(|brand| brand.directory.clone()) };
    let files: Vec<PathBuf> = here.sources.iter().filter(|(_, css)| kind == NamedKind::Value && declares(css, name)).map(|(file, _)| file.clone()).collect();
    if owner.is_none() && files.is_empty() {
        return Ok(vec![here]);
    }
    let mut others: IndexSet<PathBuf> = projects_in(&load_settings(directory)?.root)?.into_iter().collect();
    others.extend(owner.clone());
    others.shift_remove(&here.directory);
    let mut members = vec![here];
    for other in others {
        let member = Member::load(&other)?;
        let uses_owner = member.layers.brand.as_ref().is_some_and(|brand| owner.as_ref() == Some(&brand.directory));
        if owner.as_ref() == Some(&member.directory) || uses_owner || files.iter().any(|file| member.sources.contains_key(file)) {
            members.push(member);
        }
    }
    Ok(members)
}

/// The projects and brands of a repository.
fn projects_in(root: &Path) -> io::Result<Vec<PathBuf>> {
    Ok(find_entries(root, 6)?.entries.into_iter().map(|entry| resolve(root, entry.path)).collect())
}

/// The texts of the members, by their path.
fn texts_of(members: &[Member]) -> IndexMap<PathBuf, String> {
    let mut texts = IndexMap::new();
    for Member { directory, layers: Layers { own, .. }, sources, .. } in members {
        if !own.tokens.is_empty() {
            texts.insert(directory.join("tokens.css"), own.tokens.clone());
        }
        if !own.views.is_empty() {
            texts.insert(directory.join(VIEWS), own.views.clone());
        }
        texts.extend(own.apps.iter().map(|(name, text)| (directory.join(app_file(name)), text.clone())));
        texts.extend(sources.clone());
        for (name, source) in &own.components {
            texts.extend(parts_of(name, source).map(|(file, text)| (directory.join(file), text.to_owned())));
        }
    }
    texts
}

fn uses_in(texts: &IndexMap<PathBuf, String>, name: &str) -> usize {
    texts.values().map(|text| count_uses(text, name)).sum()
}

/// Where a name is used, before changing it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Uses {
    pub count: usize,
    /// Components that use a component.
    pub components: IndexSet<String>,
    /// Whether it is the project's own one, over the one of the brand, which comes back without it.
    pub is_copy: bool,
    /// The projects that change with it, the brand included.
    pub projects: Vec<String>,
    /// Files that onesight does not change, from the root of the repository.
    pub outside: Vec<String>,
}

pub fn uses_of(directory: &Path, kind: NamedKind, name: &str) -> io::Result<Uses> {
    let members = members_for(directory, kind, name)?;
    let texts = texts_of(&members);
    let is_component = kind == NamedKind::Component;
    let users: IndexSet<String> = members.iter().filter(|_| is_component).flat_map(|member| member.users_of(name)).collect();
    Ok(Uses {
        count: if is_component { users.len() } else { uses_in(&texts, name) },
        components: users,
        is_copy: is_component && members[0].is_copy(name),
        projects: members.iter().map(|member| member.name.clone()).collect(),
        outside: uses_outside(directory, &members, &texts, kind, name)?,
    })
}

const CODE: [&str; 14] = ["astro", "vue", "svelte", "jsx", "tsx", "js", "ts", "mjs", "html", "mdx", "css", "scss", "sass", "less"];
const MAX_FILES: usize = 5000;

/// Other code of the repository that has the name. What onesight exports has it too, and changes on its own.
fn uses_outside(directory: &Path, members: &[Member], texts: &IndexMap<PathBuf, String>, kind: NamedKind, name: &str) -> io::Result<Vec<String>> {
    let root = load_settings(directory)?.root;
    let mut search = Search { projects: projects_in(&root)?, skipped: HashSet::new(), texts, files: IndexSet::new() };
    let mut bases = IndexSet::new();
    for member in members {
        // Another package has its own names. A brand has no code around it.
        if read_brand_name(&member.directory).is_none() {
            bases.insert(package_of(&member.directory, &root));
        }
        search
            .skipped
            .extend(load_settings(&member.directory)?.settings.export.values().filter_map(|settings| Some(resolve(&member.directory, settings.to.as_ref()?))));
    }
    for base in &bases {
        search.look(base);
    }
    let pascal = pascal_case(name);
    let has_name = |text: &str| match kind {
        NamedKind::Value => has(text, name, |c| !is_word(c) && c != '-', |c| !is_word(c) && c != '-'),
        NamedKind::Component => {
            has(text, &format!("<{name}"), |_| true, |c| c.is_whitespace() || matches!(c, '/' | '>'))
                || has(text, &format!("/{name}"), |_| true, |c| matches!(c, '"' | '\'' | '/' | '.'))
                || has(text, &pascal, |c| !is_word(c), |c| !is_word(c))
        }
    };
    let is_user =
        |path: &&PathBuf| std::fs::read(path).is_ok_and(|content| !starts_with(&content, "Generated from ") && has_name(&String::from_utf8_lossy(&content)));
    let mut found: Vec<String> = search.files.iter().filter(is_user).map(|path| relative(&root, path)).collect();
    found.sort();
    Ok(found)
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// Whether a text has a word, by what is before and after it. The end of the text is a line end.
fn has(text: &str, word: &str, before: impl Fn(char) -> bool, after: impl Fn(char) -> bool) -> bool {
    text.match_indices(word)
        .any(|(at, _)| before(text[..at].chars().next_back().unwrap_or('\n')) && after(text[at + word.len()..].chars().next().unwrap_or('\n')))
}

struct Search<'a> {
    projects: Vec<PathBuf>,
    skipped: HashSet<PathBuf>,
    texts: &'a IndexMap<PathBuf, String>,
    files: IndexSet<PathBuf>,
}

impl Search<'_> {
    fn look(&mut self, directory: &Path) {
        for entry in children(directory).unwrap_or_default() {
            if entry.name.starts_with('.') || self.files.len() >= MAX_FILES {
                continue;
            }
            if entry.is_directory && !SKIPPED.contains(&entry.name.as_str()) && !self.skipped.contains(&entry.path) {
                self.look(&entry.path);
            } else if entry.is_file && self.is_code(&entry.path) && !self.texts.contains_key(&entry.path) && !self.is_design(&entry.path) {
                self.files.insert(entry.path);
            }
        }
    }

    fn is_code(&self, path: &Path) -> bool {
        path.extension().is_some_and(|end| CODE.iter().any(|code| end == *code))
    }

    /// Whether a file is of the format, in any project.
    fn is_design(&self, path: &Path) -> bool {
        self.projects.iter().filter_map(|project| Some((project, path.strip_prefix(project).ok()?))).any(|(project, file)| {
            let file = file.to_string_lossy();
            let is_part = |(name, own): (&str, &str)| {
                let is_state = || !own.contains('/') && (own.ends_with(".html") || own.ends_with(".css")) && project.join(app_file(name)).is_file();
                own.strip_prefix(name).is_some_and(|end| matches!(end, ".html" | ".css")) || is_state()
            };
            file == "tokens.css" || file.split_once('/').is_some_and(is_part)
        })
    }
}

/// The directory of the package that a project is in, or its own.
fn package_of(directory: &Path, root: &Path) -> PathBuf {
    let inside = directory.ancestors().take_while(|path| path.starts_with(root));
    inside.into_iter().find(|path| path.join("package.json").exists()).unwrap_or(directory).into()
}

impl Session<'_> {
    /// Changes a name everywhere, or takes it away, in one step.
    pub fn apply_name(&mut self, change: &NameChange) -> Outcome {
        let members = members_for(self.directory, change.kind(), change.name())?;
        match change.kind() {
            NamedKind::Component => self.name_component(&members, change),
            NamedKind::Value => self.name_value(&members, change),
        }
    }

    fn name_component(&mut self, members: &[Member], change: &NameChange) -> Outcome {
        let (here, name) = (&members[0], change.name());
        let project = &here.layers.project;
        let before = all(texts_of(members));
        let mut after = before.clone();
        let is_app = here.layers.own.apps.contains_key(name);
        if is_app || name.contains('/') && project.components.contains_key(name) {
            return self.name_app_or_state(here, change, &before);
        }
        if !project.components.contains_key(name) {
            return refuse(Reason::Missing, project, format!("There is no component \"{name}\"."));
        }
        let is_in = |member: &Member| place_of(member, here);
        let NameChange::Rename { to, .. } = change else {
            let is_copy = here.is_copy(name);
            let users = members.iter().filter(|_| !is_copy).flat_map(|member| member.users_of(name).map(move |user| format!("\"{user}\"{}", is_in(member))));
            let users = users.collect::<Vec<_>>().join(", ");
            if !users.is_empty() {
                return refuse(Reason::Invalid, project, format!("\"{name}\" is used in {users}. Take it out of there first."));
            }
            // Of one of the brand, a project may have its own, which stays.
            let of_brand = here.layers.brand.as_ref().filter(|_| !is_copy);
            let holder = of_brand.and_then(|brand| members.iter().find(|member| member.directory == brand.directory)).unwrap_or(here);
            let source = holder.layers.own.components.get(name).unwrap_or(&project.components[name]);
            after.extend(parts_of(name, source).map(|(file, _)| (holder.directory.join(file), None)));
            if is_view(&source.html) && !here.layers.own.views.is_empty() {
                match remove_view(&here.layers.own.views, name) {
                    Ok(views) => drop(after.insert(here.directory.join(VIEWS), Some(views).filter(|views| !views.is_empty()))),
                    Err(problem) => return refuse(Reason::Invalid, project, problem),
                }
            }
            return self.save_texts(project.clone(), name, &before, after, None);
        };
        let is_screen = is_view(&project.components[name].html);
        if is_screen && !is_view_name(to) {
            return refuse(Reason::Invalid, project, format!("\"{to}\" is not a name for a view: it is written as user-detail."));
        }
        if !is_screen && !is_component_name(to) {
            return refuse(Reason::Invalid, project, format!("\"{to}\" is not a name for a component: it has two words or more, as price-card."));
        }
        if let Some(taken) = members.iter().find(|member| member.layers.project.components.contains_key(to) || member.layers.project.apps.contains_key(to)) {
            return refuse(Reason::Invalid, project, format!("There is already a \"{to}\"{}.", is_in(taken)));
        }
        let renamed = |components: &IndexMap<String, ComponentSource>| -> IndexMap<String, ComponentSource> {
            components.iter().map(|(key, source)| (if key == name { to } else { key }.clone(), rename_component_in(source, name, to))).collect()
        };
        for member in members {
            let whole = &member.layers.project;
            let views = match rename_view(&whole.views, name, to) {
                Ok(views) if is_screen => views,
                _ => whole.views.clone(),
            };
            if views != whole.views {
                after.insert(member.directory.join(VIEWS), Some(views.clone()));
            }
            let problems = validate_project(&ProjectSource { components: renamed(&whole.components), views, ..whole.clone() }).diagnostics;
            if let Some(problem) = problems.first().filter(|_| problems.len() > validate_project(whole).diagnostics.len()) {
                return refuse(Reason::Invalid, project, format!("The new name leaves errors{}: {}", is_in(member), problem.diagnostic.message));
            }
            let own = &member.layers.own.components;
            after.extend(own.get(name).into_iter().flat_map(|old| parts_of(name, old)).map(|(file, _)| (member.directory.join(file), None)));
            for (key, source) in &renamed(own) {
                after.extend(parts_of(key, source).map(|(file, text)| (member.directory.join(file), Some(text.to_owned()))));
            }
        }
        self.save_texts(project.clone(), to, &before, after, Some(name))
    }

    /// An app goes with its states. Both are only of this design.
    fn name_app_or_state(&mut self, here: &Member, change: &NameChange, before: &Texts) -> Outcome {
        let (project, name) = (&here.layers.project, change.name());
        let (changed, step, previous) = match change {
            NameChange::Rename { to: typed, .. } => {
                let (app, state) = name.split_once('/').map_or((None, name), |(app, state)| (Some(app), state));
                // It stays in its app.
                let to = app.and_then(|app| typed.strip_prefix(app)?.strip_prefix('/')).unwrap_or(typed);
                let whole = app.map_or_else(|| to.to_owned(), |app| format!("{app}/{to}"));
                if !is_view_name(to) || app == Some(to) {
                    return refuse(
                        Reason::Invalid,
                        project,
                        format!("\"{to}\" is not a name for it: it is written as user-detail, and a state does not have the one of its app."),
                    );
                }
                if project.components.contains_key(&whole)
                    || project.apps.contains_key(&whole)
                    || app.is_none() && project.components.contains_key(&format!("{name}/{to}"))
                {
                    return refuse(Reason::Invalid, project, format!("There is already a \"{to}\"."));
                }
                if to == state {
                    return Ok(Saved { project: project.clone(), files: Vec::new() });
                }
                (rename_app_or_state(project, name, to), whole, Some(name))
            }
            _ => {
                let users = here.users_of(name).map(|user| format!("\"{user}\"")).collect::<Vec<_>>().join(", ");
                if !users.is_empty() {
                    return refuse(Reason::Invalid, project, format!("\"{name}\" is used in {users}. Take it out of there first."));
                }
                (remove_app_or_state(project, name), name.to_owned(), None)
            }
        };
        let changed = match changed {
            Ok(changed) => changed,
            Err(problem) => return refuse(Reason::Invalid, project, problem),
        };
        let problems = validate_project(&changed).diagnostics;
        if let Some(problem) = problems.first().filter(|_| problems.len() > validate_project(project).diagnostics.len()) {
            return refuse(Reason::Invalid, project, format!("It leaves errors: {}", problem.diagnostic.message));
        }
        let of_design = |project: &ProjectSource| -> IndexMap<String, String> {
            project_files(project).into_iter().filter(|(file, text)| file.contains('/') && !text.is_empty()).collect()
        };
        let (old, new) = (of_design(project), of_design(&changed));
        let gone = old.keys().filter(|file| !new.contains_key(*file)).map(|file| (here.directory.join(file), None));
        let after: Texts = new.iter().map(|(file, text)| (here.directory.join(file), Some(text.clone()))).chain(gone).collect();
        self.save_texts(project.clone(), &step, before, after, previous)
    }

    fn name_value(&mut self, members: &[Member], change: &NameChange) -> Outcome {
        let (here, name) = (&members[0], change.name());
        let project = &here.layers.project;
        let is_in = |member: &Member| place_of(member, here);
        let texts = texts_of(members);
        let known: Vec<IndexMap<String, KnownValue>> = members.iter().map(|member| known_values(&member.layers, &member.sources)).collect();
        if !known[0].contains_key(name) {
            return refuse(Reason::Missing, project, format!("There is no value \"{name}\"."));
        }
        let to = match change {
            NameChange::Remove { .. } => {
                let uses = uses_in(&texts, name);
                if uses > 0 {
                    let times = if uses == 1 { "time" } else { "times" };
                    return refuse(Reason::Invalid, project, format!("\"{name}\" is used {uses} {times}. Choose which one goes in its place."));
                }
                None
            }
            NameChange::Rename { to, .. } | NameChange::Replace { to, .. } if to == name => return refuse(Reason::Invalid, project, "It is the same name."),
            NameChange::Rename { to, .. } => {
                if let Some((member, _)) = members.iter().zip(&known).find(|(_, values)| values.contains_key(to)) {
                    return refuse(Reason::Invalid, project, format!("There is already a \"{to}\"{}.", is_in(member)));
                }
                // Only to know that it is a good name.
                if let Err(error) = set_design_value("", to, Some("0")) {
                    return refuse(Reason::Invalid, project, error.0.message);
                }
                Some(to)
            }
            NameChange::Replace { to, .. } => {
                for (member, values) in members.iter().zip(&known) {
                    if !values.contains_key(to) {
                        return refuse(Reason::Invalid, project, format!("There is no \"{to}\"{}, where \"{name}\" is too.", is_in(member)));
                    }
                    if needs(values, to, name) {
                        let message = format!("\"{to}\" takes its value from \"{name}\"{}. Give it one of its own first.", is_in(member));
                        return refuse(Reason::Invalid, project, message);
                    }
                }
                Some(to)
            }
        };
        let mut after = Texts::new();
        for (file, text) in &texts {
            let changed = if file.extension().is_none_or(|end| end != "css") {
                let source = ComponentSource { html: text.clone(), ..ComponentSource::default() };
                to.map_or_else(|| text.clone(), |to| rename_value_in(&source, name, to).html)
            } else {
                let kept = if matches!(change, NameChange::Rename { .. }) { Ok(text.clone()) } else { drop_value(text, name) };
                match kept {
                    Ok(kept) => to.map_or_else(|| kept.clone(), |to| rename_value(&kept, name, to)),
                    Err(error) => return refuse(Reason::Invalid, project, error.0.message),
                }
            };
            after.insert(file.clone(), Some(changed));
        }
        self.save_texts(project.clone(), VALUES, &all(texts), after, None)
    }
}

/// Says in which project something is, if it is not in this one.
fn place_of(member: &Member, here: &Member) -> String {
    if std::ptr::eq(member, here) { String::new() } else { format!(" in \"{}\"", member.name) }
}

/// Whether a value takes its own from another one, through any others.
fn needs(values: &IndexMap<String, KnownValue>, from: &str, name: &str) -> bool {
    let mut seen = IndexSet::from([from.to_owned()]);
    let mut at = 0;
    while let Some(current) = seen.get_index(at) {
        let others = values.get(current).map(|value| variables_in(&value.value)).unwrap_or_default();
        seen.extend(others);
        at += 1;
    }
    seen.contains(name)
}
