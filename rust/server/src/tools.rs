//! What an agent can do with a project. `tools.json` has what it reads about each tool.

use std::collections::BTreeSet;
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use indexmap::{IndexMap, IndexSet};
use onesight_core::apps::{parse_app, places_of, settings_of, state_of};
use onesight_core::ast::Node;
use onesight_core::content::{read_content, read_fixtures, resolve_fixture};
use onesight_core::diagnostics::position_at;
use onesight_core::fitting::{Data as _, Fitting, OfValues, Shown, Taker, fittings, lacking, takers};
use onesight_core::json::{print_json, quote};
use onesight_core::model::compile_project;
use onesight_core::operations::{NewValue, Operation, is_view as is_screen, outline};
use onesight_core::parser::parse;
use onesight_core::project::{ComponentSource, ProjectSource, app_file, file_of, project_files};
use onesight_core::serializer::serialize;
use onesight_core::tree::{NodePath, node_at, print_node_path};
use onesight_core::types::{print_prop, print_type};
use onesight_core::validate::{ProjectDiagnostic, validate_project};
use onesight_core::views::{Flow, Step, VIEWS};
use onesight_export::{Target, export};
use regex::Regex;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::browser::{Scripts, Shot, check_accessibility, take_pictures, take_screenshots};
use crate::content::load_content;
use crate::exports::{design_to_export, export_to_site};
use crate::files::{load_layers, load_project, save_files};
use crate::findings::describe_findings;
use crate::fonts::{FONT_SHEET, font_sheet, site_settings};
use crate::github::changes::{Published, Publisher};
use crate::images::{ImageError, SiteImage, list_brand_images, list_images, save_brand_image, save_file};
use crate::integration::{CodeFile, Exporting, exports_of, written_exports};
use crate::paths::{extension, relative};
use crate::selection::{Selection, Selections};
use crate::settings::{SETTINGS, load_settings};
use crate::site::{Site, load_site};
use crate::uploads::{Uploads, Wanted};
use crate::values::ValueChange;
use crate::workspace::{Failure, Outcome, Reason, Refusal, Saved, TextChange, Translation, Workspace, revision_in};

/// After the address of a font, which does nothing alone.
const DECLARE: &str = ". Declare it with set_font before you use its family";

fn is_font(name: &str) -> bool {
    matches!(extension(name).as_str(), ".woff2" | ".woff" | ".ttf" | ".otf")
}

const MAX_SHOTS: usize = 8;
/// In one image, so that each one can still be told apart.
const MAX_PICTURES: usize = 30;
const MAX_ADDRESSES: usize = 200;
/// How long the editor may take to follow a change.
const EDITOR_DELAY: Duration = Duration::from_secs(2);

static NO_CONTENT: LazyLock<String> = LazyLock::new(|| format!("The project has no texts of a site: there is no \"content\" in {SETTINGS}."));

/// The tools over one components directory. Files are read on every call: they may change outside.
pub struct Tools {
    pub workspace: Arc<Workspace>,
    /// Where `export` writes. Without it, `export` returns the code.
    pub output: Option<PathBuf>,
    pub scripts: Arc<Scripts>,
    /// What the user has selected in the editor. Without an editor, there is no `get_selection`.
    pub selections: Option<Arc<Selections>>,
    /// Where the files that are too large for a message are sent. Only over HTTP.
    pub uploads: Option<Arc<Uploads>>,
    /// Who takes the design to GitHub. Only in a server with accounts.
    pub publisher: Option<Arc<dyn Publisher>>,
}

pub struct ToolResult {
    content: Vec<Value>,
    is_error: bool,
}

impl ToolResult {
    pub fn into_json(self) -> Value {
        if self.is_error { json!({ "content": self.content, "isError": true }) } else { json!({ "content": self.content }) }
    }
}

/// `Err` is what the agent reads when nothing was done.
type Answer = Result<ToolResult, String>;

fn text(parts: &[String]) -> Answer {
    Ok(ToolResult { content: vec![text_part(&parts.join("\n\n"))], is_error: false })
}

fn text_part(text: &str) -> Value {
    json!({ "type": "text", "text": text })
}

fn section(title: &str, content: &str) -> String {
    format!("--- {title} ---\n{}", content.trim_end())
}

fn failed(error: io::Error) -> String {
    error.to_string()
}

/// Reads operations as strictly as the schema says.
pub fn read_operations(value: Value) -> Result<Vec<Operation>, String> {
    let Value::Array(operations) = value else { return Err("The operations are a list.".into()) };
    let read = |(index, operation)| serde_json::from_value(operation).map_err(|error| format!("{error} at ops[{index}]"));
    let operations = operations.into_iter().enumerate().map(read).collect::<Result<Vec<Operation>, _>>()?;
    if operations.is_empty() {
        return Err("It needs at least one operation.".into());
    }
    let is_wrong = |operation: &Operation| matches!(operation, Operation::SetAttr { value: Some(NewValue::Flag(false)), .. });
    if operations.iter().any(is_wrong) { Err("The value of an attribute is a text, true or null.".into()) } else { Ok(operations) }
}

/// A text, a number, `true` or `false`, with whole numbers as the files have them.
pub fn read_scalar(value: Value) -> Result<Value, String> {
    match value {
        Value::Number(number) => Ok(number.as_f64().map_or(Value::Number(number), crate::yaml::number)),
        Value::String(_) | Value::Bool(_) => Ok(value),
        _ => Err("The value is a text, a number, true or false.".into()),
    }
}

#[derive(Deserialize)]
struct ComponentArguments {
    component: String,
}

#[derive(Deserialize)]
struct ChangeArguments {
    component: String,
    #[serde(default)]
    brand: bool,
    #[serde(default)]
    revision: Option<String>,
    ops: Value,
}

#[derive(Deserialize)]
struct ContentArguments {
    file: String,
    language: String,
}

#[derive(Deserialize)]
struct TextArguments {
    file: String,
    language: String,
    key: String,
    before: Value,
    value: Value,
}

#[derive(Deserialize)]
struct PendingArguments {
    language: String,
}

#[derive(Deserialize)]
struct TranslateArguments {
    language: String,
    texts: Vec<Translation>,
}

#[derive(Deserialize)]
struct LanguageArguments {
    language: String,
    #[serde(default)]
    base: Option<String>,
}

#[derive(Deserialize)]
struct TranslatableArguments {
    component: String,
    revision: String,
    #[serde(default)]
    node: NodePath,
}

#[derive(Deserialize)]
struct ValuesArguments {
    values: Vec<ValueChange>,
}

#[derive(Deserialize)]
struct ShowArguments {
    component: String,
    #[serde(default)]
    fixtures: Vec<String>,
    #[serde(default)]
    level: Option<String>,
    #[serde(default)]
    width: Option<u32>,
    #[serde(default)]
    language: Option<String>,
}

#[derive(Deserialize)]
struct ImagesArguments {
    #[serde(default)]
    find: Option<String>,
}

#[derive(Deserialize)]
struct FileArguments {
    #[serde(flatten)]
    wanted: Wanted,
    /// In base64, or the text of an SVG.
    content: Option<String>,
}

/// Saves what was asked for, and gives its address in the design.
pub fn save_wanted(site: &Site, wanted: &Wanted, content: &[u8]) -> Result<String, String> {
    let saved = if wanted.brand { save_brand_image(site, &wanted.name, content) } else { save_file(site, &wanted.name, wanted.near.as_deref(), content) };
    saved.map_err(|error| match error {
        ImageError::Refused(message) => message,
        ImageError::Io(error) => failed(error),
    })
}

#[derive(Deserialize)]
struct ExportArguments {
    target: Target,
    #[serde(default)]
    component: Option<String>,
}

#[derive(Deserialize)]
struct FontArguments {
    family: String,
    files: Option<Value>,
}

#[derive(Deserialize)]
struct MarginArguments {
    margin: Option<Value>,
}

#[derive(Deserialize)]
struct SetExportArguments {
    target: Target,
    settings: Option<Value>,
}

impl Tools {
    /// What each tool does and takes, for the agent.
    pub fn list(&self) -> Vec<Value> {
        static ALL: LazyLock<Vec<Value>> = LazyLock::new(|| serde_json::from_str(include_str!("tools.json")).expect("the file is part of the program"));
        let is_there = |tool: &&Value| match tool["name"].as_str() {
            Some("get_selection") => self.selections.is_some(),
            Some("publish") => self.publisher.is_some(),
            // There are two: the one that returns the code only reads.
            Some("export") => tool["annotations"]["readOnlyHint"] == self.output.is_none(),
            _ => true,
        };
        ALL.iter().filter(is_there).cloned().collect()
    }

    /// `None` if there is no such tool.
    pub fn call(&self, name: &str, arguments: Value) -> Option<ToolResult> {
        let answer = match name {
            "list_components" => self.list_components(),
            "read_component" => read(name, arguments).and_then(|arguments| self.read_component(&arguments)),
            "get_selection" => self.get_selection(self.selections.as_ref()?),
            "apply_ops" => read(name, arguments).and_then(|arguments| self.apply_ops(arguments)),
            "read_content" => read(name, arguments).and_then(|arguments| self.read_content(&arguments)),
            "set_content" => read(name, arguments).and_then(|arguments| self.set_content(arguments)),
            "read_pending" => read(name, arguments).and_then(|arguments| self.read_pending(&arguments)),
            "translate" => read(name, arguments).and_then(|arguments| self.translate(&arguments)),
            "add_language" => read(name, arguments).and_then(|arguments| self.add_language(&arguments)),
            "make_translatable" => read(name, arguments).and_then(|arguments| self.make_translatable(&arguments)),
            "set_values" => read(name, arguments).and_then(|arguments| self.set_values(&arguments)),
            "screenshot" => read(name, arguments).and_then(|arguments| self.screenshot(&arguments)),
            "show_images" => read(name, arguments).and_then(|arguments| self.show_images(&arguments)),
            "add_file" => read(name, arguments).and_then(|arguments| self.add_file(arguments)),
            "check_accessibility" => read(name, arguments).and_then(|arguments| self.check_accessibility(&arguments)),
            "read_exports" => self.read_exports(),
            // Without them, it could be read as if it were to stop exporting.
            "read_site" => self.read_site(),
            "set_font" if arguments.get("files").is_none() => Err(invalid(name, "missing field `files`")),
            "set_font" => read(name, arguments).and_then(|arguments| self.set_font(&arguments)),
            "set_margin" if arguments.get("margin").is_none() => Err(invalid(name, "missing field `margin`")),
            "set_margin" => read(name, arguments).and_then(|arguments| self.set_margin(&arguments)),
            "publish" => self.publish(self.publisher.as_deref()?),
            "set_export" if arguments.get("settings").is_none() => Err(invalid(name, "missing field `settings`")),
            "set_export" => read(name, arguments).and_then(|arguments| self.set_export(&arguments)),
            "export" => read(name, arguments).and_then(|arguments| self.export(&arguments)),
            _ => return None,
        };
        let has_changed = matches!(name, "apply_ops" | "set_values" | "set_content" | "translate" | "add_language" | "make_translatable");
        let answer = answer.map(|result| if has_changed { self.with_site(result) } else { result });
        Some(answer.unwrap_or_else(|message| ToolResult { content: vec![text_part(&message)], is_error: true }))
    }

    /// Exports to the site after a change. With an editor, the editor does it.
    fn with_site(&self, mut result: ToolResult) -> ToolResult {
        if self.selections.is_some() {
            return result;
        }
        let note = match export_to_site(self.workspace.enter().directory) {
            Err(error) => format!("The code of the site was not exported: {error}"),
            Ok(exported) => {
                let wrong: Vec<_> = exported.errors.into_iter().chain(exported.problems).collect();
                match (wrong.is_empty(), exported.changed.len()) {
                    (false, _) => format!("The code of the site was not exported:\n{}", wrong.join("\n")),
                    (true, 0) => return result,
                    (true, count) => format!("Exported to the site: {count} files."),
                }
            }
        };
        result.content.push(text_part(&note));
        result
    }

    fn project(&self) -> Result<ProjectSource, String> {
        load_project(self.workspace.enter().directory).map_err(failed)
    }

    fn list_components(&self) -> Answer {
        let (layers, site) = {
            let session = self.workspace.enter();
            (load_layers(session.directory).map_err(failed)?, load_site(session.directory).map_err(failed)?)
        };
        let project = &layers.project;
        let analysis = validate_project(project);
        let or_none = |list: Vec<String>, separator: &str| if list.is_empty() { "none".to_owned() } else { list.join(separator) };
        let describe_all = |is_view: bool| -> Vec<String> {
            let names = project.components.iter().filter(|(_, source)| is_screen(&source.html) == is_view).map(|(name, _)| name);
            names
                .map(|name| {
                    let Some(signature) = analysis.signatures.get(name) else { return format!("{name}\n  has errors; see read_component") };
                    let event = |(event, value): (&String, &Option<_>)| {
                        format!("{event}({})", value.as_ref().map(|value: &onesight_core::types::Member| print_type(&value.kind)).unwrap_or_default())
                    };
                    format!(
                        "{name}\n  props: {}\n  slots: {}\n  events: {}",
                        or_none(signature.props.values().map(print_prop).collect(), "; "),
                        or_none(signature.slots.iter().cloned().collect(), ", "),
                        or_none(signature.events.iter().map(event).collect(), ", "),
                    )
                })
                .collect()
        };
        let (components, views) = (describe_all(false), describe_all(true));
        let mut parts = vec![section("components", &if components.is_empty() { "none yet".into() } else { components.join("\n") })];
        if !project.apps.is_empty() {
            parts.push(section("apps", &describe_apps(project)));
        }
        if !views.is_empty() {
            parts.push(section(if project.apps.is_empty() { "views" } else { "states of the apps" }, &views.join("\n")));
        }
        if !project.views.is_empty() {
            parts.push(section(VIEWS, &project.views));
        }
        if let Ok(compiled) = compile_project(project)
            && !compiled.flow.is_empty()
        {
            parts.push(section("map of the views", &compiled.flow.iter().map(print_flow).collect::<Vec<_>>().join("\n")));
        }
        if let Some(brand) = &layers.brand {
            let shared: Vec<&str> = brand.files.components.keys().filter(|name| !layers.own.components.contains_key(*name)).map(String::as_str).collect();
            let shared = if shared.is_empty() { "no components yet".into() } else { shared.join(", ") };
            parts.push(section("brand", &format!("{}. A change in these components, or in its values, is for all of its apps: {shared}", brand.name)));
        }
        parts.extend([section("types.ts", &project.types), section("tokens.css", &project.tokens)]);
        parts.extend(describe_site(&site));
        parts.extend(describe_content(project));
        parts.extend(problems(project, &analysis.diagnostics));
        text(&parts)
    }

    fn read_component(&self, ComponentArguments { component }: &ComponentArguments) -> Answer {
        let project = self.project()?;
        let mut parts = describe_named(&project, component);
        if parts.is_empty() {
            return Err(unknown_component(&project, component));
        }
        // What is wrong in a state can be in its markup, or in the file of its app.
        let (start, app) = match state_of(component) {
            Some((app, _)) => (format!("{component}."), app_file(app)),
            None => (format!("{component}/"), String::new()),
        };
        let is_own = |problem: &ProjectDiagnostic| problem.file.starts_with(&start) || problem.file == app;
        let own: Vec<ProjectDiagnostic> = validate_project(&project).diagnostics.into_iter().filter(is_own).collect();
        parts.extend(problems(&project, &own));
        text(&parts)
    }

    fn get_selection(&self, selections: &Selections) -> Answer {
        let deadline = Instant::now() + EDITOR_DELAY;
        loop {
            let Some(current) = selections.current() else {
                return Err("The editor is not open in any window. Ask the user to open it, or what they refer to.".into());
            };
            let project = self.project()?;
            let source = project.components.get(&current.component);
            if let Some(source) = source.filter(|_| revision_in(&project, &current.component).as_ref() == Some(&current.revision)) {
                return text(&describe_selection(&project, &current, source)?);
            }
            if Instant::now() >= deadline {
                return Err(match source {
                    None => unknown_component(&project, &current.component),
                    Some(_) => format!("The user has {} open, but the editor does not show its last version yet. Try again.", current.component),
                });
            }
            // The editor needs its turn to follow a change.
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn apply_ops(&self, ChangeArguments { component, brand, revision, ops }: ChangeArguments) -> Answer {
        let operations = read_operations(ops).map_err(|error| invalid("apply_ops", &error))?;
        let mut session = self.workspace.enter();
        match session.apply_change(&component, revision.as_deref(), &operations, brand) {
            Ok(Saved { project, files }) => {
                let saved = if files.is_empty() { "The operations changed nothing.".into() } else { format!("Saved: {}", files.join(", ")) };
                text(&[vec![saved], describe_named(&project, &component)].concat())
            }
            Err(Failure::Io(error)) => Err(failed(error)),
            Err(Failure::Refused(refusal)) => Err(match refusal.reason {
                Reason::Conflict => format!("{} Nothing was saved. Call read_component and check the paths.", refusal.message),
                Reason::Missing => {
                    format!("{} To create it, start with \"create\", or with \"createApp\" for an app.", unknown_component(&refusal.project, &component))
                }
                Reason::Invalid => {
                    // Without the texts of the site, for instance, every example that takes one is wrong.
                    let wrong = load_site(session.directory).map_err(failed)?.problems;
                    let why = (!wrong.is_empty()).then(|| section(&format!("problems in {SETTINGS}"), &wrong.join("\n")));
                    [nothing_saved(&refusal)].into_iter().chain(why).collect::<Vec<_>>().join("\n\n")
                }
            }),
        }
    }

    fn read_content(&self, ContentArguments { file, language }: &ContentArguments) -> Answer {
        let content = load_content(self.workspace.enter().directory).map_err(failed)?;
        match content.files.get(language).and_then(|files| files.get(file)) {
            Some(found) => {
                let mut parts = vec![section(&format!("{language}/{file}"), &found.text)];
                parts.extend(describe_fittings(&self.project()?, file));
                text(&parts)
            }
            None if content.data.is_some() => Err(format!("There is no \"{file}\" in \"{language}\". Call list_components to see the files.")),
            None => Err(NO_CONTENT.clone()),
        }
    }

    fn set_content(&self, TextArguments { file, language, key, before, value }: TextArguments) -> Answer {
        let key = key.split('.').map(String::from).collect();
        let change = TextChange { language, file: file.clone(), key, before: read_scalar(before)?, value: read_scalar(value)? };
        let outcome = self.workspace.enter().apply_texts(&file, &[change]);
        saved(outcome, "It already had that value.")
    }

    fn read_pending(&self, PendingArguments { language }: &PendingArguments) -> Answer {
        let Some(content) = load_content(self.workspace.enter().directory).map_err(failed)?.data else { return Err(NO_CONTENT.clone()) };
        if !content.languages.contains(language) {
            return Err(format!("\"{language}\" is not a language of the project. There are: {}.", content.languages.join(", ")));
        }
        let first = content.languages.first().map(String::as_str);
        let pending = content.pending.get(language).map(Vec::as_slice).unwrap_or_default();
        if pending.is_empty() {
            return text(&["Nothing is pending.".into()]);
        }
        let texts = pending.iter().filter_map(|reference| {
            let value = read_content(reference, Some(&content), first).ok()?;
            Some(json!({ "file": reference.file, "key": reference.key.join("."), first.unwrap_or("text"): value }).to_string())
        });
        text(&[format!("{} texts are not translated.", pending.len()), texts.collect::<Vec<_>>().join("\n")])
    }

    fn translate(&self, TranslateArguments { language, texts }: &TranslateArguments) -> Answer {
        if !(1..=200).contains(&texts.len()) {
            return Err(invalid("translate", "It takes between 1 and 200 texts."));
        }
        saved(self.workspace.enter().translate(language, texts), "They already had those texts.")
    }

    fn add_language(&self, LanguageArguments { language, base }: &LanguageArguments) -> Answer {
        saved(self.workspace.enter().add_language(language, base.as_deref()), "It was already there.")
    }

    fn make_translatable(&self, TranslatableArguments { component, revision, node }: &TranslatableArguments) -> Answer {
        saved(self.workspace.enter().make_translatable(component, Some(revision), node), "It has no texts.")
    }

    fn set_values(&self, ValuesArguments { values }: &ValuesArguments) -> Answer {
        if !(1..=100).contains(&values.len()) {
            return Err(invalid("set_values", "It takes between 1 and 100 values."));
        }
        let mut session = self.workspace.enter();
        let sources = load_site(session.directory).map_err(failed)?.sources;
        saved(session.apply_values(&sources, values), "They already had those values.")
    }

    fn screenshot(&self, arguments: &ShowArguments) -> Answer {
        let width = width_of("screenshot", arguments)?;
        let (project, site) = self.project_and_site()?;
        let Examples { names, mut shots } = examples_of(&project, &arguments.component, &arguments.fixtures, arguments.language.as_deref())?;
        shots.truncate(MAX_SHOTS);
        let images = take_screenshots(&project, &site, &shots, width, &self.scripts)?;
        let mut content = Vec::new();
        // The fonts of the page are the same in every case.
        let mut said = BTreeSet::new();
        for (image, name) in images.into_iter().zip(&names) {
            let mut notes = vec![format!("{name}:")];
            if image.is_cut {
                notes.push("The image is cut: the component is too large.".into());
            }
            if !image.blocked.is_empty() && said.insert(image.blocked.clone()) {
                let blocked = image.blocked.into_iter().collect::<Vec<_>>().join(", ");
                notes.push(format!("Not loaded, not in the project and screenshots have no network: {blocked}"));
            }
            content.push(text_part(&notes.join(" ")));
            content.push(json!({ "type": "image", "data": image.png, "mimeType": "image/png" }));
        }
        if names.len() > MAX_SHOTS {
            content.push(text_part(&format!("Not shown: {}.", names[MAX_SHOTS..].join(", "))));
        }
        content.extend(describe_problems(&site).map(|problems| text_part(&problems)));
        Ok(ToolResult { content, is_error: false })
    }

    fn show_images(&self, ImagesArguments { find }: &ImagesArguments) -> Answer {
        let site = load_site(self.workspace.enter().directory).map_err(failed)?;
        let all = [list_brand_images(&site).map_err(failed)?, list_images(site.public_directory.as_deref()).map_err(failed)?].concat();
        if all.is_empty() {
            return Err(match site.public_directory {
                Some(_) => "The site has no images.".into(),
                None => format!("There are no images: {SETTINGS} does not say which directory is \"public\"."),
            });
        }
        let words: Vec<String> = find.iter().flat_map(|find| find.split_whitespace()).map(str::to_lowercase).collect();
        let found: Vec<String> =
            all.into_iter().map(|SiteImage { url, .. }| url).filter(|url| words.iter().all(|word| url.to_lowercase().contains(word))).collect();
        if found.is_empty() {
            return Err("No image has that in its address.".into());
        }
        let (shown, others) = found.split_at(found.len().min(MAX_PICTURES));
        let mut content = Vec::new();
        // Without a browser, the addresses are of use too.
        let (sizes, note) = match take_pictures(&site, shown) {
            Ok((png, sizes)) => {
                content.push(json!({ "type": "image", "data": png, "mimeType": "image/png" }));
                (sizes, None)
            }
            Err(error) => (Vec::new(), Some(format!("They could not be drawn: {error}"))),
        };
        let line = |(index, url): (usize, &String)| match sizes.get(index) {
            Some([0, _]) => format!("{}. {url} (cannot be shown)", index + 1),
            Some([width, height]) => format!("{}. {url} ({width}x{height})", index + 1),
            None => format!("{}. {url}", index + 1),
        };
        let mut lines: Vec<String> = shown.iter().enumerate().map(line).collect();
        if !others.is_empty() {
            let rest = others.len().saturating_sub(MAX_ADDRESSES);
            lines.push(format!("Not drawn, ask for some of them with \"find\": {}", others[..others.len().min(MAX_ADDRESSES)].join(", ")));
            lines.extend((rest > 0).then(|| format!("and {rest} more")));
        }
        lines.extend(note);
        content.insert(0, text_part(&lines.join("\n")));
        Ok(ToolResult { content, is_error: false })
    }

    /// Saves a file that is in the message, or says where to send it.
    fn add_file(&self, FileArguments { wanted, content }: FileArguments) -> Answer {
        let site = load_site(self.workspace.enter().directory).map_err(failed)?;
        let place = if wanted.brand { site.brand.as_ref().map(|brand| brand.directory.join("images")) } else { site.public_directory.clone() };
        let Some(place) = place else {
            let missing = if wanted.brand {
                "This app has no brand yet.".into()
            } else {
                format!("There is no place for files: {SETTINGS} does not say which directory is \"public\".")
            };
            return Err(missing);
        };
        if let Some(content) = content {
            let is_text = content.trim_start().starts_with('<');
            let bytes = if is_text { Ok(content.into_bytes()) } else { BASE64_STANDARD.decode(content.split_whitespace().collect::<String>()) };
            let url = save_wanted(&site, &wanted, &bytes.map_err(|_| "The content is not base64, nor the text of an SVG.")?)?;
            let next = if is_font(&url) { DECLARE } else { "" };
            return text(&[format!("Saved. Its address in the design is {url}{next}")]);
        }
        let Some(uploads) = &self.uploads else {
            return text(&[format!(
                "This server is in the same computer: copy the file to {}. What is there is served at \"/{}\".",
                place.display(),
                if wanted.brand { "@brand/images/" } else { "" }
            )]);
        };
        let next = if is_font(&wanted.name) { DECLARE } else { "" };
        let name = wanted.name.replace(['\'', '\\'], "");
        let address = uploads.open(wanted).ok_or("There are too many files on their way. Send them first.")?;
        text(&[
            format!(
                "Send the file here, in ten minutes. It is only for it, and needs no token:\n\ncurl -sS --data-binary '@{name}' -H 'Content-Type: application/octet-stream' '{address}'"
            ),
            format!(
                "The answer has the \"url\" to use in the design{next}. If you cannot run commands, ask the user to run it, or to add the file in the editor."
            ),
        ])
    }

    fn check_accessibility(&self, arguments: &ShowArguments) -> Answer {
        let width = width_of("check_accessibility", arguments)?;
        let level = arguments.level.as_deref().unwrap_or("AA");
        if !matches!(level, "A" | "AA" | "AAA") {
            return Err(invalid("check_accessibility", "The level is A, AA or AAA."));
        }
        let (project, site) = self.project_and_site()?;
        let Examples { names, shots } = examples_of(&project, &arguments.component, &arguments.fixtures, arguments.language.as_deref())?;
        let findings = check_accessibility(&project, &site, &shots, width, level, &self.scripts)?;
        text(&describe_findings(&arguments.component, names.into_iter().zip(findings).collect(), level))
    }

    fn project_and_site(&self) -> Result<(ProjectSource, Site), String> {
        let session = self.workspace.enter();
        Ok((load_project(session.directory).map_err(failed)?, load_site(session.directory).map_err(failed)?))
    }

    /// It writes the export too, as the editor does, so that what it says is of today.
    fn read_exports(&self) -> Answer {
        let session = self.workspace.enter();
        let written = written_exports(session.directory).map_err(failed)?;
        let found = exports_of(session.directory, None).map_err(failed)?;
        let settings = if written.is_empty() { "nothing is exported".into() } else { print_json(&Value::Object(written)) };
        let mut parts = vec![section(&format!("export in {SETTINGS}"), &settings)];
        if !found.problems.is_empty() {
            parts.push(section(&format!("problems in {SETTINGS}"), &found.problems.join("\n")));
        }
        parts.extend(found.targets.iter().flat_map(describe_exporting));
        if let Some(offered) = found.offered {
            parts.push(format!("The package of the site uses {}. A place for the code is {}.", name_of_target(offered.target)?, quote(&offered.to)));
        }
        text(&parts)
    }

    fn set_export(&self, SetExportArguments { target, settings }: &SetExportArguments) -> Answer {
        let saved = saved(self.workspace.enter().set_export(*target, settings.as_ref()), "It was already so.")?;
        let now = self.read_exports()?;
        Ok(ToolResult { content: saved.content.into_iter().chain(now.content).collect(), is_error: false })
    }

    fn read_site(&self) -> Answer {
        let found = site_settings(self.workspace.enter().directory).map_err(failed)?;
        let fonts = serde_json::to_value(&found.fonts).map_err(|error| error.to_string())?;
        let none = "none";
        let mut parts = vec![
            section(&format!("fonts in {SETTINGS}"), &if found.fonts.is_empty() { none.into() } else { print_json(&fonts) }),
            section(
                &format!("margin in {SETTINGS}"),
                &found.margin.map_or_else(|| "none: some space around the component".into(), |margin| margin.to_string()),
            ),
        ];
        if !found.others.is_empty() {
            let names: Vec<_> = found.others.into_iter().collect();
            parts.push(section("fonts of the styles of the site, which the user changes there", &names.join("\n")));
        }
        if !found.unused.is_empty() {
            parts.push(section("files of fonts that nothing declares", &found.unused.join("\n")));
        }
        if !found.problems.is_empty() {
            parts.push(section(&format!("problems in {SETTINGS}"), &found.problems.join("\n")));
        }
        text(&parts)
    }

    /// What was saved, and how the site is now.
    fn with_settings(&self, outcome: Outcome) -> Answer {
        let saved = saved(outcome, "It was already so.")?;
        let now = self.read_site()?;
        Ok(ToolResult { content: saved.content.into_iter().chain(now.content).collect(), is_error: false })
    }

    fn set_font(&self, FontArguments { family, files }: &FontArguments) -> Answer {
        let outcome = self.workspace.enter().set_font(family, files.as_ref());
        self.with_settings(outcome)
    }

    fn set_margin(&self, MarginArguments { margin }: &MarginArguments) -> Answer {
        let outcome = self.workspace.enter().set_margin(margin.as_ref());
        self.with_settings(outcome)
    }

    fn publish(&self, publisher: &dyn Publisher) -> Answer {
        let directory = self.workspace.enter().directory.to_path_buf();
        let Published { pull, written, deleted, is_new } = publisher.publish(&directory).map_err(|failure| failure.message)?;
        let Some(pull) = pull else { return text(&["The repository has the design as it is now, so there is no pull request.".into()]) };
        let what = match (is_new, written + deleted) {
            (true, _) => "There is a new pull request",
            (false, 0) => "The pull request already has the design as it is now",
            (false, _) => "The changes are in the pull request that was open",
        };
        text(&[format!("{what}: {}\nFiles written: {written}. Deleted: {deleted}. A person has to review it and merge it.", pull.url)])
    }

    fn export(&self, ExportArguments { target, component }: &ExportArguments) -> Answer {
        let session = self.workspace.enter();
        let project = load_project(session.directory).map_err(failed)?;
        let component = component.as_deref().filter(|_| self.output.is_none());
        if self.output.is_none() && component.is_none() {
            return Err(invalid("export", "It needs a component."));
        }
        if let Some(component) = component.filter(|component| !project.components.contains_key(*component)) {
            return Err(unknown_component(&project, component));
        }
        let mut compiled = compile_project(&project).map_err(|found| problems(&project, &found).unwrap_or_default())?;
        let (app, component) = component.and_then(state_of).map_or((None, component), |(app, state)| (Some(app.to_owned()), Some(state)));
        if !project.apps.is_empty() {
            let chosen = load_settings(session.directory).map_err(failed)?.settings.app;
            let design = design_to_export(&project, app.or(chosen).as_deref())?;
            compiled = compile_project(&design).map_err(|found| problems(&design, &found).unwrap_or_default())?;
        }
        let mut code = export(*target, &compiled).map_err(|error| error.to_string())?;
        let warnings =
            |list: Vec<&String>| (!list.is_empty()).then(|| section("warnings", &list.into_iter().map(String::as_str).collect::<Vec<_>>().join("\n")));
        if let Some(output) = &self.output {
            let directory = output.join(name_of_target(*target)?);
            let fonts = load_settings(session.directory).and_then(|loaded| font_sheet(session.directory, &loaded.settings.fonts)).map_err(failed)?;
            if let Some(fonts) = fonts {
                fonts.add_to(&mut code, std::fs::read(directory.join(FONT_SHEET)).ok().as_deref());
            }
            let changed = save_files(&directory, &code.files).map_err(failed)?;
            let mut parts = vec![
                format!("Exported {} components to {}.", compiled.components.len(), directory.display()),
                if changed.is_empty() { "Nothing had changed.".into() } else { format!("Changed: {}", changed.join(", ")) },
            ];
            parts.extend(warnings(code.warnings.iter().collect()));
            return text(&parts);
        }
        let component = component.unwrap_or_default();
        let (folder, start) = (format!("{component}/"), format!("{component}: "));
        let mut parts: Vec<String> = code.files.iter().filter(|(file, _)| file.starts_with(&folder)).map(|(file, code)| section(file, code)).collect();
        parts.extend(warnings(code.warnings.iter().filter(|warning| warning.starts_with(&start)).collect()));
        text(&parts)
    }
}

fn name_of_target(target: Target) -> Result<String, String> {
    let name = serde_json::to_value(target).map_err(|error| error.to_string())?;
    Ok(name.as_str().unwrap_or_default().into())
}

/// What a target loses or lacks, and the code that its views ask for.
fn describe_exporting(Exporting { target, notes, views, shared, .. }: &Exporting) -> Vec<String> {
    let name = name_of_target(*target).unwrap_or_default();
    let state = |code: &CodeFile| match (code.exists, code.is_unfinished) {
        (false, _) => "not written",
        (true, true) => "only started",
        (true, false) => "written",
    };
    let mut parts = Vec::new();
    if !notes.is_empty() {
        parts.push(section(&format!("notes for {name}"), &notes.join("\n")));
    }
    let of_view = views.iter().map(|view| {
        let asks = [("data", &view.data), ("events", &view.events), ("not in the code yet", &view.missing)];
        let mut asks: Vec<String> = asks.iter().filter(|(_, names)| !names.is_empty()).map(|(what, names)| format!("; {what}: {}", names.join(", "))).collect();
        if view.needs_pages {
            asks.push("; needs `pages`, the list of its addresses".into());
        }
        if !view.outside.is_empty() {
            asks.push(format!(
                "; nothing says what happens with: {}. Write it with setCode, or a script of the site can hear it",
                view.outside.iter().map(|event| format!("onesight:{event}")).collect::<Vec<_>>().join(", ")
            ));
        }
        let asks = if asks.is_empty() { "; needs no code".into() } else { asks.concat() };
        format!("{}: {} ({}){asks}", view.view, view.code.file, state(&view.code))
    });
    let of_all = shared.iter().map(|code| format!("all the views: {} ({}); optional", code.file, state(code)));
    let lines: Vec<String> = of_view.chain(of_all).collect();
    if !lines.is_empty() {
        parts.push(section(&format!("code of the user for {name}"), &lines.join("\n")));
    }
    parts
}

fn read<T: DeserializeOwned>(tool: &str, arguments: Value) -> Result<T, String> {
    serde_json::from_value(arguments).map_err(|error| invalid(tool, &error.to_string()))
}

fn invalid(tool: &str, reason: &str) -> String {
    format!("Invalid arguments for tool {tool}: {reason}")
}

fn width_of(tool: &str, arguments: &ShowArguments) -> Result<u32, String> {
    let width = arguments.width.unwrap_or(800);
    if (100..=2000).contains(&width) { Ok(width) } else { Err(invalid(tool, "The width is between 100 and 2000 pixels.")) }
}

fn saved(outcome: Outcome, nothing: &str) -> Answer {
    match outcome {
        Ok(Saved { files, .. }) if files.is_empty() => text(&[nothing.into()]),
        Ok(Saved { files, .. }) => text(&[format!("Saved: {}", files.join(", "))]),
        Err(Failure::Io(error)) => Err(failed(error)),
        Err(Failure::Refused(refusal)) => Err(nothing_saved(&refusal)),
    }
}

fn nothing_saved(refusal: &Refusal) -> String {
    let mut parts = vec![format!("{} Nothing was saved.", refusal.message)];
    parts.extend(problems(&refusal.project, &refusal.introduced));
    parts.join("\n\n")
}

fn describe_selection(
    project: &ProjectSource,
    Selection { component, node, fixture, language, width, .. }: &Selection,
    source: &ComponentSource,
) -> Result<Vec<String>, String> {
    let language = language.as_ref().map(|language| format!(" in \"{language}\"")).unwrap_or_default();
    let width = width.map(|width| format!(" at {width} pixels")).unwrap_or_default();
    let view = format!("The user has {component} open, with the example \"{fixture}\"{language}{width}.");
    let Some(path) = node else { return Ok([vec![format!("{view} No node is selected.")], describe(project, component, source)].concat()) };
    // With the same revision, the path is that of the document that the editor has.
    let nodes = parse(&source.html).map_err(|error| error.to_string())?;
    let root = nodes.iter().find_map(|node| if let Node::Element(root) = node { Some(root) } else { None }).ok_or("The component is empty.")?;
    let selected = node_at(root, path).map_err(|error| error.0)?;
    let parts = vec![format!("{view} The selected node is {}:", print_node_path(path)), section("selected", &serialize(std::slice::from_ref(selected)))];
    Ok([parts, describe(project, component, source)].concat())
}

/// Fixtures of a component, ready to show.
pub struct Examples {
    pub names: Vec<String>,
    pub shots: Vec<Shot>,
}

/// The fixtures that somebody asks for, or all of them, or why there are none.
pub fn examples_of(project: &ProjectSource, component: &str, wanted: &[String], language: Option<&str>) -> Result<Examples, String> {
    if !project.components.contains_key(component) {
        return Err(unknown_component(project, component));
    }
    compile_project(project).map_err(|found| problems(project, &found).unwrap_or_default())?;
    let languages = project.content.as_ref().map(|content| content.languages.as_slice()).unwrap_or_default();
    if let Some(language) = language.filter(|language| !languages.iter().any(|known| known == language)) {
        return Err(if languages.is_empty() {
            NO_CONTENT.clone()
        } else {
            format!("There is no language \"{language}\". There are: {}.", languages.join(", "))
        });
    }
    let cases: IndexMap<String, _> = read_fixtures(project, component)?;
    if let Some(unknown) = wanted.iter().find(|name| !cases.contains_key(*name)) {
        let known = cases.keys().map(String::as_str).collect::<Vec<_>>().join(", ");
        return Err(format!("There is no fixture \"{unknown}\". There are: {known}."));
    }
    let names: Vec<String> = if wanted.is_empty() { cases.keys().cloned().collect() } else { wanted.to_vec() };
    let shot = |name: &String| Ok(Shot { component: component.into(), fixture: resolve_fixture(project, &cases[name], language).map_err(|error| error.0)? });
    let shots = names.iter().map(shot).collect::<Result<_, String>>()?;
    Ok(Examples { names, shots })
}

/// A component, a state or an app. Nothing if there is none.
fn describe_named(project: &ProjectSource, name: &str) -> Vec<String> {
    if let Some(text) = project.apps.get(name) {
        let file = app_file(name);
        let map = compile_project(project).ok().and_then(|compiled| Some(compiled.apps.get(name)?.flow.iter().map(print_flow).collect::<Vec<_>>().join("\n")));
        let map = map.filter(|map| !map.is_empty()).map(|map| section("map of its states", &map));
        let revision = format!("revision: {}", revision_in(project, name).unwrap_or_default());
        return [Some(revision), Some(section(file.rsplit('/').next().unwrap_or(&file), text)), map].into_iter().flatten().collect();
    }
    project.components.get(name).map(|source| describe(project, name, source)).unwrap_or_default()
}

/// Each app, with where it is, what it needs and what it tells.
fn describe_apps(project: &ProjectSource) -> String {
    let places = places_of(project);
    let describe = |(name, text): (&String, &String)| {
        let Ok(app) = parse_app(text) else { return format!("{name}\n  has errors; see read_component") };
        let within: Vec<String> = places.iter().filter(|place| place.app == *name).map(|place| format!("{}/{}", place.within, place.state)).collect();
        let list = |words: Vec<String>| if words.is_empty() { "none".into() } else { words.join("; ") };
        format!(
            "{name}\n  in: {}\n  needs: {}\n  tells: {}",
            if within.is_empty() { "no other".into() } else { within.join(", ") },
            list(app.needs.iter().map(|(name, kind)| format!("{name}: {kind}")).collect()),
            list(app.tells.iter().map(|(event, kind)| format!("{event}({})", kind.as_deref().unwrap_or_default())).collect()),
        )
    };
    project.apps.iter().map(describe).collect::<Vec<_>>().join("\n")
}

fn describe(project: &ProjectSource, name: &str, source: &ComponentSource) -> Vec<String> {
    let shown = |end: &str| {
        let file = file_of(name, end);
        file.rsplit('/').next().unwrap_or(&file).to_owned()
    };
    let code = (!source.code.is_empty()).then(|| section(&shown("client.ts"), &source.code));
    let does = settings_of(project, name).map(|settings| section("what it does", &print_json(&settings)));
    let parts = vec![
        format!("revision: {}", revision_in(project, name).unwrap_or_default()),
        section(&shown("html"), &source.html),
        section("nodes", &outline_of(&source.html)),
        section(&shown("css"), &source.css),
        section(&shown("fixtures.json"), &source.fixtures),
    ];
    parts.into_iter().chain(code).chain(does).collect()
}

/// Longer lists would be more to read than the texts.
const MAX_FITTINGS: usize = 40;

/// The components that can show the parts of a file with texts, in all of its languages, with the markup to write.
fn describe_fittings(project: &ProjectSource, file: &str) -> Option<String> {
    let values: Vec<&Value> = project.content.as_ref()?.files.values().filter_map(|files| files.get(file)).collect();
    let analysis = validate_project(project);
    let shown = analysis.signatures.iter().filter_map(|(name, signature)| {
        let html = project.components.get(name)?.html.clone();
        Some((name.clone(), Shown { html, props: signature.props.values().cloned().collect() }))
    });
    let takers = takers(&shown.collect(), None);
    let mut lines = Vec::new();
    let data = OfValues { values, types: &analysis.types };
    find_fittings(&takers, &data, "", &mut lines);
    if lines.is_empty() {
        return None;
    }
    let more = lines.len().saturating_sub(MAX_FITTINGS);
    lines.truncate(MAX_FITTINGS);
    if more > 0 {
        lines.push(format!("and {more} more"));
    }
    let title = format!("components that can show it, with a prop such as {{ \"$content\": {} }}", quote(&format!("{file}#key")));
    Some(section(&title, &lines.join("\n")))
}

/// For each part of the texts, and what is inside it, by its key.
fn find_fittings(takers: &[Taker], data: &OfValues, key: &str, lines: &mut Vec<String>) {
    let name = key.rsplit('.').next().filter(|name| !name.is_empty()).unwrap_or("texts");
    let label = if key.is_empty() { "the whole file" } else { key };
    let mut found = fittings(takers, data, false);
    // One that loses something is only of use if there is no other.
    let is_complete = found.iter().any(|one| one.without.is_empty());
    found.retain(|one| one.without.is_empty() || (one.is_used && !is_complete));
    if !is_complete {
        found.extend(lacking(takers, data));
    }
    lines.extend(found.iter().take(2).map(|one| format!("{label}{}", print_fitting(one, name))));
    for (member, _, inside) in data.members() {
        let key = if key.is_empty() { member } else { format!("{key}.{member}") };
        find_fittings(takers, &inside, &key, lines);
    }
}

fn print_fitting(Fitting { component, given, ids, without, missing, is_each, is_used, .. }: &Fitting, name: &str) -> String {
    let (each, holder) = if *is_each { (", each one", "item") } else { ("", name) };
    let taken =
        |(prop, member): (&String, &String)| if member.is_empty() { format!(" {prop}=\"{{{holder}}}\"") } else { format!(" {prop}=\"{{{holder}.{member}}}\"") };
    let given: String = given.iter().map(taken).collect();
    let mut notes = Vec::new();
    if *is_used {
        notes.push("already used so".to_owned());
    }
    if !ids.is_empty() {
        notes.push(format!("needs its own {}", ids.join(", ")));
    }
    if !missing.is_empty() {
        notes.push(format!("also needs {}", missing.join(", ")));
    }
    if !without.is_empty() {
        notes.push(format!("does not show {}", without.join(", ")));
    }
    let notes = if notes.is_empty() { String::new() } else { format!(" ({})", notes.join("; ")) };
    format!("{each}: <{component}{given}></{component}>{notes}")
}

/// A line of the map: `users (/team): goes to user-detail (open)`.
fn print_flow(Flow { view, address, to, free, is_reached }: &Flow) -> String {
    let way = |step: &Step| match (&step.event, &step.link_in) {
        (Some(event), _) => format!("{} (with {event})", step.view),
        (None, Some(place)) => format!("{} (a link in {place})", step.view),
        (None, None) => step.view.clone(),
    };
    let goes = if to.is_empty() { "goes nowhere".into() } else { format!("goes to {}", to.iter().map(way).collect::<Vec<_>>().join(", ")) };
    let free = if free.is_empty() { String::new() } else { format!("; for the code of the user: {}", free.join(", ")) };
    let lost = if *is_reached { "" } else { "; nothing takes to it" };
    format!("{view} ({address}): {goes}{free}{lost}")
}

fn outline_of(html: &str) -> String {
    let not_available = |message: String| format!("not available: {message}");
    match parse(html) {
        Err(error) => not_available(error.to_string()),
        Ok(_) => outline(html).unwrap_or_else(|problem| not_available(problem.0)),
    }
}

fn problems(project: &ProjectSource, diagnostics: &[ProjectDiagnostic]) -> Option<String> {
    let files = project_files(project);
    let line = |ProjectDiagnostic { file, diagnostic }: &ProjectDiagnostic| {
        let place = diagnostic.span.and_then(|span| Some(position_at(files.get(file)?, span.start)));
        let place = place.map(|place| format!(":{}:{}", place.line, place.column)).unwrap_or_default();
        format!("{file}{place}: {} [{}]", diagnostic.message, diagnostic.code)
    };
    (!diagnostics.is_empty()).then(|| section("errors", &diagnostics.iter().map(line).collect::<Vec<_>>().join("\n")))
}

/// Not the styles themselves: the ones of a real site are long, and mostly fonts.
fn describe_site(site: &Site) -> Vec<String> {
    static PROPERTY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(--[\w-]+)\s*:\s*([^;}]+)").expect("the pattern is written here"));
    let mut properties = IndexMap::new();
    for found in PROPERTY.captures_iter(&site.styles) {
        properties.entry(found[1].to_owned()).or_insert_with(|| found[2].trim().to_owned());
    }
    let mut parts = Vec::new();
    if !properties.is_empty() {
        let lines = properties.iter().map(|(name, value)| format!("{name}: {value};")).collect::<Vec<_>>().join("\n");
        parts.push(section("custom properties of the site", &lines));
    }
    if let Some(public) = &site.public_directory {
        let place = Some(relative(&site.root, public)).filter(|place| !place.is_empty()).unwrap_or_else(|| ".".into());
        parts.push(section("files of the site", &format!("The site serves {place} at \"/\": <img src=\"/…\">. show_images gives its images.")));
    }
    parts.extend(describe_problems(site));
    parts
}

fn describe_problems(site: &Site) -> Option<String> {
    (!site.problems.is_empty()).then(|| section(&format!("problems in {SETTINGS}"), &site.problems.join("\n")))
}

fn describe_content(project: &ProjectSource) -> Option<String> {
    let content = project.content.as_ref()?;
    let mut files: IndexSet<&str> = content.files.values().flat_map(IndexMap::keys).map(String::as_str).collect();
    files.sort();
    let files = files.into_iter().collect::<Vec<_>>().join(", ");
    let mut lines = vec![format!("Languages: {}", content.languages.join(", ")), format!("Files, in each language: {files}")];
    lines.extend(content.pending.iter().map(|(language, pending)| format!("Not translated to {language}: {}", pending.len())));
    Some(section("texts of the site", &lines.join("\n")))
}

fn unknown_component(project: &ProjectSource, name: &str) -> String {
    let known = project.components.keys().chain(project.apps.keys()).map(String::as_str).collect::<Vec<_>>().join(", ");
    format!("There is no component \"{name}\". There are: {}.", if known.is_empty() { "none" } else { &known })
}
