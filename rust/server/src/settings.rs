use std::path::{Path, PathBuf};

use indexmap::IndexMap;
use onesight_export::Target;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::fonts::{Fonts, check_fonts};
use crate::paths::{read_optional, resolve, within};

pub const SETTINGS: &str = "onesight.json";
/// Marks a project, which has brands and apps, and gives its name. A repository is one without it.
pub const PROJECT: &str = "onesight.project.json";
const LANGUAGE: &str = "{language}";

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Settings {
    /// How people call the app.
    pub name: Option<String>,
    pub public: Option<String>,
    #[serde(default)]
    pub styles: Vec<String>,
    /// The brand whose values, components and images it shares.
    pub brand: Option<String>,
    /// Where the code of each target goes after every change.
    #[serde(default)]
    pub export: IndexMap<Target, ExportSettings>,
    /// The app that is exported, if it is not the only one that no other has inside.
    pub app: Option<String>,
    pub margin: Option<u32>,
    #[serde(default)]
    pub fonts: Fonts,
    pub content: Option<ContentSettings>,
}

/// Where the code goes and what it is: only the components, or also the web that the views make.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(from = "WrittenExport", rename_all = "camelCase")]
pub struct ExportSettings {
    /// Without it, the code is not written here: it is downloaded or it goes to GitHub.
    pub to: Option<String>,
    #[serde(rename = "as")]
    pub shape: Shape,
    /// The pages of the site, to write there the one that shows all the views.
    pub pages: Option<String>,
    pub prefix_first: bool,
    pub end_slash: bool,
    /// Who follows the addresses of an application. Without it, there are none.
    pub router: Option<RouterKind>,
    /// When the pages of a web are made.
    pub render: Render,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Render {
    #[default]
    Build,
    Server,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RouterKind {
    History,
    VueRouter,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Shape {
    #[default]
    Components,
    Web,
    Application,
}

/// A text alone is where the components go.
#[derive(Deserialize)]
#[serde(untagged)]
enum WrittenExport {
    To(String),
    #[serde(rename_all = "camelCase")]
    Whole {
        to: Option<String>,
        #[serde(default, rename = "as")]
        shape: Shape,
        pages: Option<String>,
        #[serde(default)]
        prefix_first: bool,
        end_slash: Option<bool>,
        router: Option<RouterKind>,
        #[serde(default)]
        render: Render,
    },
}

impl From<WrittenExport> for ExportSettings {
    fn from(written: WrittenExport) -> Self {
        match written {
            WrittenExport::To(to) => {
                Self { to: Some(to), shape: Shape::Components, pages: None, prefix_first: false, end_slash: true, router: None, render: Render::Build }
            }
            // Astro serves directories, `/team/`. The address of an application is usually without the slash.
            WrittenExport::Whole { to, shape, pages, prefix_first, end_slash, router, render } => {
                Self { to, shape, pages, prefix_first, end_slash: end_slash.unwrap_or(shape != Shape::Application), router, render }
            }
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct ContentSettings {
    /// A directory with `{language}` as one of its parts.
    pub path: String,
    pub languages: Vec<String>,
}

impl ContentSettings {
    pub fn path_for(&self, language: &str) -> String {
        self.path.replacen(LANGUAGE, language, 1)
    }
}

pub struct LoadedSettings {
    pub settings: Settings,
    /// The file has something, even if it is wrong.
    pub is_empty: bool,
    pub problems: Vec<String>,
    /// Nothing outside this directory is read or written.
    pub root: PathBuf,
    directory: PathBuf,
}

impl LoadedSettings {
    /// The real path of something in the settings, or why it cannot be used.
    pub fn locate(&self, path: &str) -> Result<PathBuf, String> {
        if Path::new(path).is_absolute() {
            return Err(format!("{SETTINGS}: \"{path}\" must be relative to the components."));
        }
        let wanted = resolve(&self.directory, path);
        within(&self.root, &wanted).ok_or_else(|| {
            let reason = if wanted.exists() { format!("\"{path}\" is outside {}", self.root.display()) } else { format!("there is no \"{path}\"") };
            format!("{SETTINGS}: {reason}.")
        })
    }

    /// The path of something that does not exist, if it would be in the root.
    pub fn locate_new(&self, path: &str) -> Option<PathBuf> {
        let wanted = resolve(&self.directory, path);
        let there = wanted.ancestors().find(|place| place.exists())?;
        let rest = wanted.strip_prefix(there).ok()?;
        within(&self.root, there).filter(|_| !rest.as_os_str().is_empty() && Path::new(path).is_relative()).map(|there| there.join(rest))
    }
}

/// Reads the `onesight.json` of a components directory. What is wrong in it goes to `problems`.
pub fn load_settings(directory: &Path) -> std::io::Result<LoadedSettings> {
    let root = repository_of(directory)?;
    let loaded = |settings, is_empty, problems| LoadedSettings { settings, is_empty, problems, root, directory: directory.into() };
    let Some(text) = read_optional(&directory.join(SETTINGS)).ok().flatten() else {
        return Ok(loaded(Settings::default(), true, Vec::new()));
    };
    let json: Value = match serde_json::from_str(&text) {
        Ok(json) => json,
        Err(error) => return Ok(loaded(Settings::default(), true, vec![format!("{SETTINGS}: {error}")])),
    };
    let problems = check(&json);
    if !problems.is_empty() {
        return Ok(loaded(Settings::default(), true, problems));
    }
    let is_empty = json.as_object().is_none_or(serde_json::Map::is_empty);
    Ok(match serde_json::from_value(json) {
        Ok(settings) => loaded(Settings { name: name_in(&settings), ..settings }, is_empty, Vec::new()),
        Err(error) => loaded(Settings::default(), true, vec![format!("{SETTINGS}: {error}")]),
    })
}

fn name_in(settings: &Settings) -> Option<String> {
    settings.name.as_deref().map(|name| name.trim().to_owned())
}

/// Every problem at once, each with the place where it is.
fn check(json: &Value) -> Vec<String> {
    let mut problems = Vec::new();
    let mut add = |place: &str, message: &str| problems.push(format!("{}: {message}", format!("{SETTINGS} {place}").trim_end()));
    let Some(settings) = json.as_object() else {
        add("", &expected("object", json));
        return problems;
    };
    let mut unknown = Vec::new();
    for (key, value) in settings {
        match key.as_str() {
            "$schema" | "public" | "brand" | "app" if !value.is_string() => add(key, &expected("string", value)),
            "$schema" | "public" | "brand" | "app" => {}
            "name" => match value.as_str().map(|name| name.trim().chars().count()) {
                None => add(key, &expected("string", value)),
                Some(1..=80) => {}
                Some(_) => add(key, "It has between 1 and 80 characters."),
            },
            "styles" => check_texts(key, value, &mut add),
            "export" => match value.as_object() {
                None => add(key, &expected("object", value)),
                Some(targets) => {
                    for (target, path) in targets {
                        if serde_json::from_value::<Target>(target.as_str().into()).is_err() {
                            add(key, &format!("There is no target \"{target}\"."));
                        } else {
                            check_export(target, path, &mut |place, message| add(format!("{key} {target} {place}").trim_end(), message));
                        }
                    }
                }
            },
            "margin" => check_margin(value, &mut |message| add(key, message)),
            "fonts" => match value.as_object() {
                None => add(key, &expected("object", value)),
                Some(families) => check_fonts(families, &mut |family, message| add(format!("{key} {family}").trim_end(), message)),
            },
            "content" => check_content(value, &mut add),
            _ => unknown.push(format!("\"{key}\"")),
        }
    }
    if !unknown.is_empty() {
        add("", &format!("Unrecognized {}: {}", if unknown.len() == 1 { "key" } else { "keys" }, unknown.join(", ")));
    }
    problems
}

pub fn check_margin(value: &Value, add: &mut impl FnMut(&str)) {
    if !value.is_number() {
        add(&expected("number", value));
    } else if value.as_u64().is_none_or(|margin| margin > 200) {
        add("It is a whole number between 0 and 200.");
    }
}

fn check_texts(place: &str, value: &Value, add: &mut impl FnMut(&str, &str)) {
    let Some(items) = value.as_array() else { return add(place, &expected("array", value)) };
    for (index, item) in items.iter().enumerate().filter(|(_, item)| !item.is_string()) {
        add(&format!("{place} {index}"), &expected("string", item));
    }
}

pub fn check_export(target: &str, value: &Value, add: &mut impl FnMut(&str, &str)) {
    if value.is_string() {
        return;
    }
    let Some(settings) = value.as_object() else { return add("", &expected("string", value)) };
    if let Some(to) = settings.get("to").filter(|to| !to.is_string()) {
        add("to", &expected("string", to));
    }
    let is_web = settings.get("as").is_some_and(|shape| shape == "web");
    let is_application = settings.get("as").is_some_and(|shape| shape == "application");
    let has_addresses = is_web || is_application && settings.contains_key("router");
    for (key, value) in settings {
        match key.as_str() {
            "to" => {}
            "as" if is_web && target != "astro" => add(key, "Only astro makes a web of the views for now."),
            "as" if value == "application" && !["vue", "react", "svelte"].contains(&target) => {
                add(key, "Only vue, react and svelte make an application of the views.")
            }
            "as" if !["components", "web", "application"].iter().any(|shape| value == shape) => add(key, "It is \"components\", \"web\" or \"application\"."),
            "as" => {}
            "pages" | "render" if !is_web => add(key, "It is only for a web: { \"as\": \"web\" }."),
            "prefixFirst" | "endSlash" if !has_addresses => add(key, "It is only for a web, { \"as\": \"web\" }, or for an application with a \"router\"."),
            "router" if !is_application => add(key, "It is only for an application: { \"as\": \"application\" }."),
            "router" if value == "vue-router" && target != "vue" => add(key, "Vue Router is only for vue. The others have \"history\"."),
            "router" if value != "history" && value != "vue-router" => add(key, "It is \"history\" or \"vue-router\"."),
            "router" => {}
            "render" if value != "build" && value != "server" => add(key, "It is \"build\" or \"server\"."),
            "render" => {}
            "pages" if !value.is_string() => add(key, &expected("string", value)),
            "prefixFirst" | "endSlash" if !value.is_boolean() => add(key, &expected("boolean", value)),
            "pages" | "prefixFirst" | "endSlash" => {}
            _ => add("", &format!("Unrecognized key: \"{key}\"")),
        }
    }
}

fn check_content(value: &Value, add: &mut impl FnMut(&str, &str)) {
    let Some(content) = value.as_object() else { return add("content", &expected("object", value)) };
    let missing = Value::Null;
    let path = content.get("path").unwrap_or(&missing);
    match path.as_str() {
        None => add("content path", &expected("string", path)),
        Some(path) if path.split('/').filter(|part| *part == LANGUAGE).count() != 1 => {
            add("content path", &format!("It is a directory with \"{LANGUAGE}\" as one of its parts."));
        }
        Some(_) => {}
    }
    let languages = content.get("languages").unwrap_or(&missing);
    check_texts("content languages", languages, add);
    match languages.as_array() {
        Some(items) if items.is_empty() => add("content languages", "It has at least one language."),
        Some(items) if items.iter().filter_map(Value::as_str).any(|code| !is_language(code)) => {
            add("content languages", "A language has only letters, digits, \"_\" and \"-\".");
        }
        _ => {}
    }
    for key in content.keys().filter(|key| !matches!(key.as_str(), "path" | "languages")) {
        add("content", &format!("Unrecognized key: \"{key}\""));
    }
}

pub fn is_language(code: &str) -> bool {
    !code.is_empty() && code.len() <= 35 && code.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

fn expected(kind: &str, value: &Value) -> String {
    let received = match value {
        Value::Null => "nothing",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    };
    format!("Invalid input: expected {kind}, received {received}")
}

const MARKS: [&str; 3] = [PROJECT, ".git", "package.json"];

/// Whether something says how far an app in this directory may reach.
pub fn has_root(directory: &Path) -> std::io::Result<bool> {
    Ok(MARKS.iter().any(|mark| directory.join(mark).exists()) || repository_of(directory)? != directory.canonicalize()?)
}

/// The closest directory above with a project, a repository or a package: what the settings can reach.
fn repository_of(directory: &Path) -> std::io::Result<PathBuf> {
    let start = directory.canonicalize()?;
    // A project inside another one reaches nothing of it, as in the first screen: they can have other people.
    let above = |marks: &[&str]| start.ancestors().find(|path| marks.iter().any(|mark| path.join(mark).exists()));
    let found = above(&[PROJECT, ".git"]).or_else(|| above(&["package.json"]));
    Ok(found.unwrap_or(&start).into())
}

/// Directories that say what is in them, and not of what app it is.
const PLAIN_NAMES: [&str; 5] = ["design", "components", "onesight", "src", "ui"];

/// The name of an app: its own, or the one of its directory.
pub fn name_of(directory: &Path) -> std::io::Result<String> {
    if let Some(name) = load_settings(directory)?.settings.name {
        return Ok(name);
    }
    let path = directory.canonicalize()?;
    let name = |path: &Path| path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let own = path.ancestors().find(|path| !PLAIN_NAMES.contains(&name(path).as_str()));
    Ok(name(own.unwrap_or(&path)))
}
