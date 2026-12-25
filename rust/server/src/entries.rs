//! The projects and brands under the directory of the first screen.

use std::io;
use std::path::Path;
use std::sync::LazyLock;
use std::time::UNIX_EPOCH;

use onesight_core::validate::is_component_name;
use regex::Regex;
use serde::Serialize;

use crate::brands::SKIPPED;
use crate::files::{BRAND, read_brand_name};
use crate::paths::{children, plain, read_optional, relative};
use crate::settings::{SETTINGS, load_settings, name_of};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// From that directory, with `/`. It is empty for the directory itself.
    pub path: String,
    pub name: String,
    pub is_brand: bool,
    /// The path of the brand that a project uses.
    pub brand: Option<String>,
    pub components: usize,
    /// When something in it changed for the last time, in milliseconds.
    pub changed: u64,
}

/// How far the first screen looks.
pub const DEPTH: usize = 4;

pub fn find_entries(folder: &Path, levels: usize) -> io::Result<Vec<Entry>> {
    let root = folder.canonicalize()?;
    let mut entries = Vec::new();
    look(&root, &root, levels, &mut entries)?;
    // As people order names, and not by the number of each letter.
    entries.sort_by_cached_key(|entry| (plain(&entry.name), entry.name.clone(), entry.path.clone()));
    Ok(entries)
}

fn look(directory: &Path, root: &Path, depth: usize, entries: &mut Vec<Entry>) -> io::Result<()> {
    let children = children(directory).unwrap_or_default();
    let has = |name: &str| children.iter().any(|child| child.name == name);
    let is_open = |name: &str| !name.starts_with('.') && !SKIPPED.contains(&name);
    let names: Vec<&str> = children.iter().filter(|child| child.is_directory && is_open(&child.name)).map(|child| child.name.as_str()).collect();
    let brand_name = if has(BRAND) { read_brand_name(directory) } else { None };
    let components = components_in(directory, names.iter().copied());
    let is_brand = brand_name.is_some();
    if is_brand || !components.is_empty() || has(SETTINGS) {
        let loaded = load_settings(directory)?;
        let brand = loaded.settings.brand.as_ref().filter(|_| !is_brand).and_then(|brand| loaded.locate(brand).ok());
        entries.push(Entry {
            path: relative(root, directory),
            name: brand_name.map_or_else(|| name_of(directory), Ok)?,
            is_brand,
            brand: brand.map(|brand| relative(root, &brand)),
            components: components.len(),
            changed: last_change(directory, &components),
        });
        // Only the directory that was asked for can have others inside.
        if directory != root {
            return Ok(());
        }
    }
    if depth > 0 {
        for name in names.into_iter().filter(|name| !components.iter().any(|component| component == name)) {
            look(&directory.join(name), root, depth - 1, entries)?;
        }
    }
    Ok(())
}

/// The exported code has the same files: only the ones of the format say `<template component>`.
pub fn components_in<'a>(directory: &Path, names: impl Iterator<Item = &'a str>) -> Vec<String> {
    static START: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"<template\s[^>]*\bcomponent="([^"]*)""#).expect("the pattern is written here"));
    let is_component = |name: &&str| {
        let html = read_optional(&directory.join(name).join(format!("{name}.html"))).ok().flatten().unwrap_or_default();
        START.captures_iter(&html).any(|found| found[1] == **name)
    };
    names.filter(|name| is_component_name(name)).filter(is_component).map(String::from).collect()
}

fn last_change(directory: &Path, components: &[String]) -> u64 {
    let parts = components.iter().flat_map(|name| ["html", "css", "fixtures.json"].map(|end| format!("{name}/{name}.{end}")));
    let files = [SETTINGS, BRAND, "tokens.css"].map(String::from).into_iter().chain(parts);
    let time = |file: String| std::fs::metadata(directory.join(file)).ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok();
    let last = files.filter_map(time).max().unwrap_or_default();
    u64::try_from(last.as_millis()).unwrap_or_default()
}
