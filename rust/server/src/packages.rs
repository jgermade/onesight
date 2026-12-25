//! Finds a stylesheet as the bundlers do: next to the file that names it, or in the packages
//! that are installed for it.

use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::paths::resolve;

pub fn find_style(address: &str, from: &Path) -> Option<PathBuf> {
    let path = address.split(['?', '#']).next().unwrap_or_default();
    let beside = resolve(from.parent()?, path);
    if beside.exists() && is_css(&beside) {
        return Some(beside);
    }
    if path.starts_with(['.', '/']) || path.is_empty() {
        return None;
    }
    let bases = || from.ancestors().skip(1).filter(|base| !base.ends_with("node_modules")).map(|base| base.join("node_modules"));
    let (name, inside) = split_name(path);
    let given = bases().find_map(|base| from_package(&base.join(name), inside)?);
    // A package that names its styles only in its description, or does not export the file.
    given.filter(|found| is_css(found)).or_else(|| {
        let direct = bases().map(|base| base.join(path)).find(|direct| direct.exists())?;
        if is_css(&direct) {
            return Some(direct);
        }
        let style = description_of(&direct)?.get("style")?.as_str().map(String::from)?;
        Some(resolve(&direct, style))
    })
}

fn is_css(path: &Path) -> bool {
    path.extension().is_some_and(|end| end == "css")
}

/// The name of the package, which can have a scope, and the rest.
fn split_name(path: &str) -> (&str, &str) {
    let parts = if path.starts_with('@') { 2 } else { 1 };
    path.match_indices('/').nth(parts - 1).map_or((path, ""), |(at, _)| (&path[..at], &path[at + 1..]))
}

fn description_of(package: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(package.join("package.json")).ok()?).ok()
}

/// The file that a package gives, `Some(None)` if it does not want to give it, or `None` to look
/// for the package in another place.
fn from_package(package: &Path, inside: &str) -> Option<Option<PathBuf>> {
    let description = description_of(package).unwrap_or_default();
    if let Some(exports) = description.get("exports").filter(|exports| !exports.is_null()) {
        let file = exported(exports, inside).map(|file| resolve(package, file));
        return Some(file.filter(|file| file.starts_with(package) && file.is_file()));
    }
    let file = if inside.is_empty() { description.get("main")?.as_str()? } else { inside };
    Some(resolve(package, file)).filter(|file| file.is_file()).map(Some)
}

fn exported(exports: &Value, inside: &str) -> Option<String> {
    let wanted = if inside.is_empty() { ".".to_owned() } else { format!("./{inside}") };
    let places = exports.as_object().filter(|places| places.keys().any(|key| key.starts_with('.')));
    let Some(places) = places else { return (wanted == ".").then(|| target(exports, ""))? };
    if let Some(place) = places.get(&wanted).filter(|_| !wanted.contains('*')) {
        return target(place, "");
    }
    let matches = places.iter().filter_map(|(key, place)| {
        let (start, end) = key.split_once('*')?;
        let star = wanted.strip_prefix(start)?.strip_suffix(end).filter(|star| !star.is_empty())?;
        Some((start.len(), place, star))
    });
    let (_, place, star) = matches.max_by_key(|(length, ..)| *length)?;
    target(place, star)
}

/// Follows the conditions of who asks for a file with `require`.
fn target(place: &Value, star: &str) -> Option<String> {
    match place {
        Value::String(path) => path.starts_with("./").then(|| path.replace('*', star)),
        Value::Array(places) => places.iter().find_map(|place| target(place, star)),
        Value::Object(places) => {
            let is_ours = |condition: &str| matches!(condition, "node" | "require" | "module-sync" | "default");
            places.iter().filter(|(condition, _)| is_ours(condition)).find_map(|(_, place)| target(place, star))
        }
        _ => None,
    }
}
