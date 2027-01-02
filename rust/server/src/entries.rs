//! The projects under the directory of the first screen, with their brands and apps.

use std::io;
use std::path::Path;
use std::sync::LazyLock;
use std::time::UNIX_EPOCH;

use onesight_core::project::app_file;
use onesight_core::validate::is_view_name;
use regex::Regex;
use serde::Serialize;
use serde_json::Value;

use crate::brands::SKIPPED;
use crate::files::{BRAND, read_brand_name};
use crate::paths::{children, plain, read_optional, relative};
use crate::settings::{PROJECT, SETTINGS, load_settings, name_of};

/// What people work on together: nothing in it reaches another one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Project {
    /// From that directory, with `/`. It is empty for the directory itself.
    pub path: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Found {
    pub projects: Vec<Project>,
    pub entries: Vec<Entry>,
}

/// A brand or an app.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// From that directory, with `/`. It is empty for the directory itself.
    pub path: String,
    pub name: String,
    pub is_brand: bool,
    /// The path of its project.
    pub project: String,
    /// The path of the brand that an app uses.
    pub brand: Option<String>,
    pub components: usize,
    /// When something in it changed for the last time, in milliseconds.
    pub changed: u64,
}

/// How far the first screen looks.
pub const DEPTH: usize = 5;

pub fn find_entries(folder: &Path, levels: usize) -> io::Result<Found> {
    let root = folder.canonicalize()?;
    let mut found = Found::default();
    look(&root, &root, "", levels, &mut found)?;
    // As people order names, and not by the number of each letter.
    let order = |name: &str, path: &str| (plain(name), name.to_owned(), path.to_owned());
    found.projects.sort_by_cached_key(|project| order(&project.name, &project.path));
    found.entries.sort_by_cached_key(|entry| order(&entry.name, &entry.path));
    Ok(found)
}

/// The name in a file of settings, if it has one that people can read.
fn name_in(file: &Path) -> Option<String> {
    let json: Value = serde_json::from_str(&read_optional(file).ok()??).ok()?;
    Some(json["name"].as_str()?.trim().to_owned()).filter(|name| !name.is_empty())
}

fn name_of_project(directory: &Path) -> String {
    name_in(&directory.join(PROJECT)).unwrap_or_else(|| directory.file_name().unwrap_or_default().to_string_lossy().into_owned())
}

fn look(directory: &Path, root: &Path, project: &str, depth: usize, found: &mut Found) -> io::Result<()> {
    let children = children(directory).unwrap_or_default();
    let has = |name: &str| children.iter().any(|child| child.name == name);
    let path = relative(root, directory);
    let is_project = directory == root || has(PROJECT) || has(".git");
    let project = if is_project { path.as_str() } else { project };
    let before = found.entries.len();
    let is_open = |name: &str| !name.starts_with('.') && !SKIPPED.contains(&name);
    let names: Vec<&str> = children.iter().filter(|child| child.is_directory && is_open(&child.name)).map(|child| child.name.as_str()).collect();
    let brand_name = if has(BRAND) { read_brand_name(directory) } else { None };
    let components = components_in(directory, names.iter().copied());
    let is_brand = brand_name.is_some();
    if is_brand || !components.is_empty() || has(SETTINGS) {
        let loaded = load_settings(directory)?;
        let brand = loaded.settings.brand.as_ref().filter(|_| !is_brand).and_then(|brand| loaded.locate(brand).ok());
        found.entries.push(Entry {
            path: path.clone(),
            name: brand_name.map_or_else(|| name_of(directory), Ok)?,
            is_brand,
            project: project.into(),
            brand: brand.map(|brand| relative(root, &brand)),
            components: components.iter().filter(|name| !is_app(directory, name)).count(),
            changed: last_change(directory, &components),
        });
        // Only a project can have others inside.
        if !is_project {
            return Ok(());
        }
    }
    if depth > 0 {
        for name in names.into_iter().filter(|name| !components.iter().any(|component| component == name)) {
            look(&directory.join(name), root, project, depth - 1, found)?;
        }
    }
    // Most repositories have no design, and the directory that was asked for is a project if something in it has no other.
    if has(PROJECT) || is_project && found.entries[before..].iter().any(|entry| entry.project == path) {
        found.projects.push(Project { name: name_of_project(directory), path });
    }
    Ok(())
}

fn is_app(directory: &Path, name: &str) -> bool {
    directory.join(app_file(name)).is_file()
}

/// The directories of the components, the views and the apps.
/// The exported code has the same files: only the ones of the format say `<template component>` or `<template view>`.
pub fn components_in<'a>(directory: &Path, names: impl Iterator<Item = &'a str>) -> Vec<String> {
    static START: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"<template\s[^>]*\b(?:component|view|state)="([^"]*)""#).expect("the pattern is written here"));
    let is_component = |name: &&str| {
        let html = read_optional(&directory.join(name).join(format!("{name}.html"))).ok().flatten().unwrap_or_default();
        START.captures_iter(&html).any(|found| found[1] == **name)
    };
    names.filter(|name| is_view_name(name)).filter(|name| is_app(directory, name) || is_component(name)).map(String::from).collect()
}

fn last_change(directory: &Path, components: &[String]) -> u64 {
    let parts = components.iter().flat_map(|name| ["html", "css", "fixtures.json"].map(|end| format!("{name}/{name}.{end}")));
    let of_apps = components.iter().filter(|name| is_app(directory, name)).flat_map(|name| {
        let files = children(&directory.join(name)).unwrap_or_default().into_iter().filter(|file| file.is_file);
        files.map(move |file| format!("{name}/{}", file.name))
    });
    let files = [SETTINGS, BRAND, "tokens.css"].map(String::from).into_iter().chain(parts).chain(of_apps);
    let time = |file: String| std::fs::metadata(directory.join(file)).ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok();
    let last = files.filter_map(time).max().unwrap_or_default();
    u64::try_from(last.as_millis()).unwrap_or_default()
}
