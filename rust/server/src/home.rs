//! Creates, renames and deletes projects, brands and apps under a directory.

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::{SystemTime, UNIX_EPOCH};

use onesight_core::json::quote;
use onesight_core::views::VIEWS;
use regex::Regex;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::entries::{DEPTH, Found, components_in, find_entries};
use crate::files::{BRAND, Texts, write, write_files};
use crate::paths::{children, folder_for, read_optional, relative, resolve};
use crate::settings::{PROJECT, SETTINGS, has_root, load_settings};

/// Why something was not done.
#[derive(Debug)]
pub enum HomeError {
    Refused(String),
    Io(io::Error),
}

impl From<io::Error> for HomeError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

fn refuse<T>(message: impl Into<String>) -> Result<T, HomeError> {
    Err(HomeError::Refused(message.into()))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    Project,
    Brand,
    App,
}

impl EntryKind {
    fn word(self) -> &'static str {
        match self {
            Self::Project => "project",
            Self::Brand => "brand",
            Self::App => "app",
        }
    }

    fn settings(self) -> &'static str {
        match self {
            Self::Project => PROJECT,
            Self::Brand => BRAND,
            Self::App => SETTINGS,
        }
    }
}

/// Creates an empty project, or a brand or an app in one, and gives its path.
pub fn create_entry(folder: &Path, kind: EntryKind, typed: &str, project: &str, brand: Option<&str>) -> Result<String, HomeError> {
    let root = folder.canonicalize()?;
    let name = typed.trim();
    let directory = folder_for(name);
    if directory.is_empty() {
        return refuse(format!("Give the {} a name.", kind.word()));
    }
    let found = find_entries(&root, DEPTH)?;
    // The directory of the screen is a project as soon as it has something.
    if !project.is_empty() && !found.projects.iter().any(|other| other.path == project) {
        return refuse(format!("There is no project in \"{project}\"."));
    }
    let within = |place: &str| if project.is_empty() { format!("{place}/{directory}") } else { format!("{project}/{place}/{directory}") };
    let path = match kind {
        EntryKind::Project => directory,
        EntryKind::Brand => within("brands"),
        EntryKind::App => within("apps"),
    };
    if root.join(&path).exists() {
        return refuse(format!("There is already something in \"{path}\"."));
    }
    if let Some(brand) = brand
        && !found.entries.iter().any(|entry| entry.is_brand && entry.path == brand && entry.project == project)
    {
        return refuse(format!("The project has no brand in \"{brand}\"."));
    }
    let mut files = Texts::new();
    let mut add = |file: String, text: String| files.insert(file.into(), Some(text));
    if kind == EntryKind::App {
        let mut settings = json!({ "name": name, "public": "public" });
        if let Some(brand) = brand {
            settings["brand"] = relative(&root.join(&path), &root.join(brand)).into();
        }
        add(format!("{path}/{SETTINGS}"), format!("{settings:#}\n"));
        // So that the directory is also in git.
        add(format!("{path}/public/.gitkeep"), String::new());
    } else {
        add(format!("{path}/{}", kind.settings()), format!("{:#}\n", json!({ "name": name })));
    }
    if kind != EntryKind::Project && project.is_empty() && !has_root(&root)? {
        add(PROJECT.into(), "{}\n".into());
    }
    write_files(&root, files.iter().map(|(file, text)| (file, text.as_deref())))?;
    Ok(path)
}

/// Without a repository, an app that names a brand would not reach it: this makes sure that it does.
pub fn read_entries(root: &Path) -> io::Result<Found> {
    let found = find_entries(root, DEPTH)?;
    if !found.entries.iter().any(|entry| entry.is_brand && entry.project.is_empty()) || has_root(root)? {
        return Ok(found);
    }
    write(&root.join(PROJECT), "{}\n")?;
    find_entries(root, DEPTH)
}

/// Gives another name to a project, a brand or an app. Its directory stays, because others point to it.
pub fn rename_entry(folder: &Path, kind: EntryKind, path: &str, typed: &str) -> Result<(), HomeError> {
    let (root, name) = (folder.canonicalize()?, typed.trim());
    let old = name_at(&find_entries(&root, DEPTH)?, kind, path)?;
    if name.is_empty() {
        return refuse("It needs a name.");
    }
    if name == old {
        return Ok(());
    }
    let file = root.join(path).join(kind.settings());
    let text = read_optional(&file)?.unwrap_or_else(|| "{}".into());
    if let Some(problem) = load_settings(&root.join(path))?.problems.first().filter(|_| kind == EntryKind::App) {
        return refuse(problem);
    }
    let Ok(old) = serde_json::from_str::<Map<String, Value>>(&text) else { return refuse("Its settings cannot be read.") };
    write(&file, &with_name(&text, &old, name))?;
    Ok(())
}

/// The JSON with another name, and the rest as it is written.
fn with_name(text: &str, old: &Map<String, Value>, name: &str) -> String {
    static NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"("name"\s*:\s*)"(?:[^"\\]|\\.)*""#).expect("the pattern is written here"));
    static START: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"^(\s*\{)(\s*)""#).expect("the pattern is written here"));
    let value = quote(name);
    let changed = if old.contains_key("name") {
        NAME.captures(text).map(|found| format!("{}{}{value}{}", &text[..found.get_match().start()], &found[1], &text[found.get_match().end()..]))
    } else {
        START.captures(text).map(|found| {
            let start = found[1].len() + found[2].len();
            let space = if found[2].is_empty() { " " } else { &found[2] };
            format!("{}\"name\": {value},{space}{}", &text[..start], &text[start..])
        })
    };
    let mut wanted = old.clone();
    wanted.insert("name".into(), name.into());
    if let Some(changed) = changed.filter(|changed| serde_json::from_str::<Map<String, Value>>(changed).is_ok_and(|found| found == wanted)) {
        return changed;
    }
    if !old.contains_key("name") {
        wanted.shift_insert(0, "name".into(), name.into());
    }
    format!("{:#}\n", Value::Object(wanted))
}

/// The name of something that is there. A project and an app can be in the same directory.
fn name_at(found: &Found, kind: EntryKind, path: &str) -> Result<String, HomeError> {
    let name = if kind == EntryKind::Project {
        found.projects.iter().find(|project| project.path == path).map(|project| &project.name)
    } else {
        found.entries.iter().find(|entry| entry.path == path && entry.is_brand == (kind == EntryKind::Brand)).map(|entry| &entry.name)
    };
    name.cloned().map_or_else(|| refuse("It is not there any more."), Ok)
}

const TRASH: &str = ".onesight/trash";
/// What an app or a brand can have at its root, with its components.
const KNOWN_FILES: [&str; 9] = [SETTINGS, VIEWS, BRAND, "tokens.css", "types.ts", "public", "images", ".gitkeep", ".DS_Store"];

/// Moves a project, a brand or an app to the trash of the folder, and gives what brings it back.
pub fn remove_entry(folder: &Path, kind: EntryKind, path: &str) -> Result<String, HomeError> {
    let root = folder.canonicalize()?;
    let found = find_entries(&root, DEPTH)?;
    let name = name_at(&found, kind, path)?;
    if path.is_empty() {
        return refuse("It is the directory that this screen shows, so it cannot be deleted from it.");
    }
    let others = found.entries.iter().filter(|other| match kind {
        EntryKind::Project => other.project == path,
        EntryKind::Brand => other.brand.as_deref() == Some(path),
        EntryKind::App => false,
    });
    let others = others.map(|other| format!("\"{}\"", other.name)).collect::<Vec<_>>().join(", ");
    if !others.is_empty() {
        let relation = if kind == EntryKind::Project { "has" } else { "is the brand of" };
        return refuse(format!("\"{name}\" {relation} {others}. Delete those first."));
    }
    let directory = root.join(path);
    let inside = children(&directory)?;
    let components: HashSet<String> =
        components_in(&directory, inside.iter().filter(|child| child.is_directory).map(|child| child.name.as_str())).into_iter().collect();
    let mut unknown = Vec::new();
    for child in &inside {
        // An empty directory is what is left of a component that was deleted or renamed.
        let is_known = match kind {
            EntryKind::Project => child.name == PROJECT,
            _ => KNOWN_FILES.contains(&child.name.as_str()) || components.contains(&child.name),
        };
        if !is_known && !(child.is_directory && children(&child.path)?.is_empty()) {
            unknown.push(child.name.as_str());
        }
    }
    if !unknown.is_empty() {
        let shown = unknown.iter().take(4).copied().collect::<Vec<_>>().join(", ");
        let more = if unknown.len() > 4 { "…" } else { "" };
        return refuse(format!("\"{path}\" also has files that are not of the design ({shown}{more}), so it was not deleted."));
    }
    let name = Some(folder_for(&name)).filter(|name| !name.is_empty()).unwrap_or_else(|| kind.word().into());
    let id = format!("{}-{name}", timestamp());
    let trash = root.join(TRASH);
    // It is for this machine, and not for the repository.
    write(&resolve(&trash, "../.gitignore"), "*\n")?;
    write(&trash.join(format!("{id}.json")), &format!("{}\n", json!({ "path": path })))?;
    std::fs::rename(directory, trash.join(&id))?;
    Ok(id)
}

/// The date and the time in digits, with milliseconds.
fn timestamp() -> String {
    let since = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let (seconds, thousandths) = (since.as_secs(), since.subsec_millis());
    let (mut days, rest) = (seconds / 86_400, seconds % 86_400);
    let mut year = 1970;
    let is_long = |year: u64| year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    while days >= 365 + u64::from(is_long(year)) {
        days -= 365 + u64::from(is_long(year));
        year += 1;
    }
    let mut month = 1;
    for length in [31, 28 + u64::from(is_long(year)), 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] {
        if days < length {
            break;
        }
        days -= length;
        month += 1;
    }
    format!("{year}{month:02}{:02}{:02}{:02}{:02}{thousandths:03}", days + 1, rest / 3600, rest / 60 % 60, rest % 60)
}

/// Where something of the trash was, if it is there.
pub fn trashed_path(folder: &Path, id: &str) -> io::Result<Option<String>> {
    if !is_trash_id(id) {
        return Ok(None);
    }
    let Some(text) = read_optional(&folder.join(TRASH).join(format!("{id}.json")))? else { return Ok(None) };
    Ok(serde_json::from_str::<Value>(&text)?["path"].as_str().map(Into::into))
}

fn is_trash_id(id: &str) -> bool {
    let is_name = |name: &str| !name.is_empty() && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    id.split_once('-').is_some_and(|(date, name)| !date.is_empty() && date.bytes().all(|b| b.is_ascii_digit()) && is_name(name))
}

/// Brings back what `remove_entry` took away.
pub fn restore_entry(folder: &Path, id: &str) -> Result<(), HomeError> {
    const NOTHING: &str = "There is nothing to bring back.";
    let root = folder.canonicalize()?;
    if !is_trash_id(id) {
        return refuse(NOTHING);
    }
    let trash = root.join(TRASH);
    let note = trash.join(format!("{id}.json"));
    let Some(text) = read_optional(&note)?.filter(|_| trash.join(id).exists()) else { return refuse("It is not in the trash any more.") };
    let json: Value = serde_json::from_str(&text).map_err(io::Error::from)?;
    let path = json["path"].as_str().unwrap_or_default();
    let directory: PathBuf = resolve(&root, path);
    if path.is_empty() || directory == root || !directory.starts_with(&root) {
        return refuse(NOTHING);
    }
    if directory.exists() {
        return refuse(format!("There is already something in \"{path}\"."));
    }
    if let Some(parent) = directory.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::rename(trash.join(id), directory)?;
    std::fs::remove_file(note)?;
    Ok(())
}
