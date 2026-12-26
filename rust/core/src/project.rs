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
    pub components: IndexMap<String, ComponentSource>,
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
    for (name, source) in &project.components {
        for (extension, text) in [("html", &source.html), ("css", &source.css), ("fixtures.json", &source.fixtures)] {
            files.insert(format!("{name}/{name}.{extension}"), text.clone());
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
        content,
    };
    for (file, text) in files {
        let Some((name, own)) = file.split_once('/') else { continue };
        let Some(extension) = own.strip_prefix(name).filter(|_| !name.is_empty()) else { continue };
        if !matches!(extension, ".html" | ".css" | ".fixtures.json") {
            continue;
        }
        let component = project.components.entry(name.into()).or_default();
        match extension {
            ".html" => component.html = text,
            ".css" => component.css = text,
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
