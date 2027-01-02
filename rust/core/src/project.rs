use indexmap::{IndexMap, IndexSet};
use serde::{Deserialize, Serialize};

use crate::content::ProjectContent;
use crate::text::{byte_at, utf16_len};
use crate::views::VIEWS;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComponentSource {
    pub html: String,
    pub css: String,
    /// Text of the fixtures JSON.
    pub fixtures: String,
    /// Text of the code of a view, which runs in the browser. Empty when there is none.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub code: String,
}

/// The file of the code of a view, next to its HTML.
pub fn client_file(view: &str) -> String {
    file_of(view, "client.ts")
}

/// A file of a component, or of a state, which is in the directory of its app.
pub fn file_of(name: &str, end: &str) -> String {
    if name.contains('/') { format!("{name}.{end}") } else { format!("{name}/{name}.{end}") }
}

/// The file that says what an app does.
pub fn app_file(app: &str) -> String {
    file_of(app, "app.json")
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ProjectSource {
    /// Text of `types.ts`.
    pub types: String,
    /// Text of `tokens.css`.
    pub tokens: String,
    /// Text of `views.json`, empty when there is none.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub views: String,
    /// The components, and the states of the apps by the name of their app and their own: `checkout/cart`.
    pub components: IndexMap<String, ComponentSource>,
    /// Text of the file of each app, which says what it does.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub apps: IndexMap<String, String>,
    /// What `$content` in the fixtures refers to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<ProjectContent>,
}

/// A replacement in one file. `None` stands for a file that does not exist.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Edit {
    pub file: String,
    /// In UTF-16 code units.
    pub start: usize,
    pub before: Option<String>,
    pub after: Option<String>,
}

/// Every file of a project by its path from the components directory.
pub fn project_files(project: &ProjectSource) -> IndexMap<String, String> {
    let mut files = IndexMap::from([("types.ts".to_owned(), project.types.clone()), ("tokens.css".to_owned(), project.tokens.clone())]);
    if !project.views.is_empty() {
        files.insert(VIEWS.into(), project.views.clone());
    }
    files.extend(project.apps.iter().map(|(name, text)| (app_file(name), text.clone())));
    for (name, source) in &project.components {
        for (extension, text) in [("html", &source.html), ("css", &source.css), ("fixtures.json", &source.fixtures)] {
            files.insert(file_of(name, extension), text.clone());
        }
        if !source.code.is_empty() {
            files.insert(client_file(name), source.code.clone());
        }
    }
    files
}

fn project_from(mut files: IndexMap<String, String>, content: Option<ProjectContent>) -> ProjectSource {
    let mut project = ProjectSource {
        types: files.shift_remove("types.ts").unwrap_or_default(),
        tokens: files.shift_remove("tokens.css").unwrap_or_default(),
        views: files.shift_remove(VIEWS).unwrap_or_default(),
        components: IndexMap::new(),
        apps: IndexMap::new(),
        content,
    };
    for (file, text) in files {
        let Some((directory, own)) = file.split_once('/').filter(|(directory, _)| !directory.is_empty()) else { continue };
        let (stem, extension) = own.split_at(own.find('.').unwrap_or(own.len()));
        if extension == ".app.json" && stem == directory {
            project.apps.insert(directory.into(), text);
            continue;
        }
        let name = if stem == directory { directory } else { &file[..directory.len() + 1 + stem.len()] };
        if !matches!(extension, ".html" | ".css" | ".fixtures.json" | ".client.ts") {
            continue;
        }
        let component = project.components.entry(name.into()).or_default();
        match extension {
            ".html" => component.html = text,
            ".css" => component.css = text,
            ".client.ts" => component.code = text,
            _ => component.fixtures = text,
        }
    }
    project
}

/// The smallest replacement per file that turns one project into the other.
pub fn diff_projects(from: &ProjectSource, to: &ProjectSource) -> Vec<Edit> {
    let old = project_files(from);
    let current = project_files(to);
    let names: IndexSet<&String> = old.keys().chain(current.keys()).collect();
    let mut edits = Vec::new();
    for file in names {
        let (before, after) = (old.get(file), current.get(file));
        if before == after {
            continue;
        }
        let (Some(before), Some(after)) = (before, after) else {
            edits.push(Edit { file: file.clone(), start: 0, before: before.cloned(), after: after.cloned() });
            continue;
        };
        let same = |(a, b): &((usize, char), char)| a.1 == *b;
        let start: usize = before.char_indices().zip(after.chars()).take_while(same).map(|((_, c), _)| c.len_utf8()).sum();
        let (old_rest, new_rest) = (&before[start..], &after[start..]);
        let end: usize = old_rest.chars().rev().zip(new_rest.chars().rev()).take_while(|(a, b)| a == b).map(|(c, _)| c.len_utf8()).sum();
        edits.push(Edit {
            file: file.clone(),
            start: utf16_len(&before[..start]),
            before: Some(old_rest[..old_rest.len() - end].into()),
            after: Some(new_rest[..new_rest.len() - end].into()),
        });
    }
    edits
}

/// Edits that undo the given ones.
pub fn invert_edits(edits: &[Edit]) -> Vec<Edit> {
    let invert = |Edit { file, start, before, after }: &Edit| Edit { file: file.clone(), start: *start, before: after.clone(), after: before.clone() };
    edits.iter().rev().map(invert).collect()
}

/// Applies edits to the project they were made for. Fails if a file has changed since.
pub fn apply_edits(project: &ProjectSource, edits: &[Edit]) -> Result<ProjectSource, String> {
    let mut files = project_files(project);
    for Edit { file, start, before, after } in edits {
        let text = files.get(file);
        let changed = match (before, after, text) {
            (None, after, None) => Some(after.clone()),
            (Some(before), None, Some(text)) if text == before => Some(None),
            (Some(before), Some(after), Some(text)) => byte_at(text, *start)
                .and_then(|at| Some((&text[..at], text[at..].strip_prefix(before.as_str())?)))
                .map(|(start, end)| Some(format!("{start}{after}{end}"))),
            _ => None,
        };
        match changed.ok_or_else(|| format!("\"{file}\" is not in the state this edit expects."))? {
            Some(text) => drop(files.insert(file.clone(), text)),
            None => drop(files.shift_remove(file)),
        }
    }
    Ok(project_from(files, project.content.clone()))
}
