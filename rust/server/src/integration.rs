//! How the design goes to a site: the exports of `onesight.json`, and the code that the views ask of the user.

use std::io;
use std::path::Path;

use onesight_core::json::{print_json, quote};
use onesight_core::model::{compile_project, pascal_case};
use onesight_export::Target;
use onesight_export::pages::{Page, SHARED_CODE, UNFINISHED, asked_by, pages_of, starter};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::exports::{export_to_site, problem_with};
use crate::files::{Texts, load_layers, load_project, write};
use crate::paths::{children, read_optional, relative, resolve};
use crate::settings::{ExportSettings, Render, SETTINGS, Shape, check_export, load_settings};
use crate::workspace::{Outcome, Reason, Session, refuse};

/// What a change of the exports is called in the history.
pub const EXPORTS: &str = "the exports";

#[derive(Debug, Serialize)]
pub struct Integration {
    pub targets: Vec<Exporting>,
    /// What the package of the site uses, and where its code could go.
    pub offered: Option<Offered>,
    /// Why the settings cannot be used.
    pub problems: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Offered {
    pub target: Target,
    pub to: String,
}

#[derive(Debug, Serialize)]
pub struct Exporting {
    pub target: Target,
    pub settings: ExportSettings,
    /// What is lost or missing, and what is wrong.
    pub notes: Vec<String>,
    pub views: Vec<ViewCode>,
    /// The code for all the views.
    pub shared: Option<CodeFile>,
}

#[derive(Debug, Serialize)]
pub struct CodeFile {
    /// From the root of the repository.
    pub file: String,
    pub exists: bool,
    /// onesight began it, and it is as it was in what matters.
    pub is_unfinished: bool,
}

#[derive(Debug, Serialize)]
pub struct ViewCode {
    pub view: String,
    #[serde(flatten)]
    pub code: CodeFile,
    /// What only the code can give: data that has nothing but an example, and events that nothing hears.
    pub data: Vec<String>,
    pub events: Vec<String>,
    /// The ones of them that the code does not name.
    pub missing: Vec<String>,
    pub needs_pages: bool,
}

/// What `onesight.json` exports, as it is now. It writes the export first, so what it says is of today.
pub fn exports_of(directory: &Path) -> io::Result<Integration> {
    let exported = export_to_site(directory)?;
    let loaded = load_settings(directory)?;
    let source = load_layers(directory)?.project;
    let project = compile_project(&source).ok();
    let mut targets = Vec::new();
    for (target, settings) in loaded.settings.export {
        let output = resolve(directory, &settings.to);
        let file_at = |path: &Path| -> (CodeFile, String) {
            let text = std::fs::read_to_string(path).ok();
            let file = CodeFile {
                file: relative(&loaded.root, path),
                exists: text.is_some(),
                is_unfinished: text.as_ref().is_some_and(|text| text.contains(UNFINISHED)),
            };
            (file, text.unwrap_or_default())
        };
        let is_of_views = settings.shape != Shape::Components;
        let pages = project.as_ref().filter(|_| is_of_views).map(pages_of).unwrap_or_default();
        let (shared, shared_text) = file_at(&output.join(SHARED_CODE));
        let of_view = |page: &Page| {
            let name = &page.model.name;
            let asked = project.as_ref().map(|project| asked_by(project, &source, page, settings.shape == Shape::Web, settings.render == Render::Server));
            let (data, events, has_pages) = asked.map(|asked| (asked.data, asked.events, asked.has_pages)).unwrap_or_default();
            let (code, text) = file_at(&output.join(name).join(format!("{name}.code.ts")));
            let is_missing = |name: &&String, all: &str| !has_word(all, name);
            let missing_data = data.iter().filter(|name| is_missing(name, &text) && is_missing(name, &shared_text));
            let missing = missing_data.chain(events.iter().filter(|name| is_missing(name, &text))).cloned().collect();
            ViewCode { view: name.clone(), code, data, events, missing, needs_pages: has_pages }
        };
        let views = pages.iter().map(of_view).collect();
        let notes = exported.targets.get(&target).cloned().unwrap_or_else(|| exported.errors.clone());
        targets.push(Exporting { target, settings, notes, views, shared: is_of_views.then_some(shared) });
    }
    let offered = if targets.is_empty() && loaded.problems.is_empty() { offered_for(directory, &loaded.root)? } else { None };
    Ok(Integration { targets, offered, problems: loaded.problems })
}

/// The exports as they are written, which is how they are changed.
pub fn written_exports(directory: &Path) -> io::Result<Map<String, Value>> {
    let text = read_optional(&directory.join(SETTINGS))?;
    let json: Value = text.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
    Ok(json.get("export").and_then(Value::as_object).cloned().unwrap_or_default())
}

fn has_word(text: &str, word: &str) -> bool {
    let is_part = |c: char| c.is_alphanumeric() || c == '_' || c == '$';
    text.match_indices(word).any(|(at, _)| !text[..at].ends_with(is_part) && !text[at + word.len()..].starts_with(is_part))
}

/// The framework of the closest package, and a directory for the code in it.
fn offered_for(directory: &Path, root: &Path) -> io::Result<Option<Offered>> {
    let directory = directory.canonicalize()?;
    for package in directory.ancestors().take_while(|path| path.starts_with(root)) {
        let Some(text) = read_optional(&package.join("package.json")).ok().flatten() else { continue };
        let json: Value = serde_json::from_str(&text).unwrap_or_default();
        let has = |name: &str| ["dependencies", "devDependencies"].iter().any(|key| json[key].get(name).is_some());
        // Astro can have any of the others too.
        let known = [("astro", Target::Astro), ("vue", Target::Vue), ("svelte", Target::Svelte), ("react", Target::React), ("jq79", Target::Jq79)];
        let Some((_, target)) = known.into_iter().find(|(name, _)| has(name)) else { return Ok(None) };
        let place = if package.join("src").is_dir() { package.join("src/design") } else { package.join("design-code") };
        let is_taken = place.starts_with(&directory) || directory.starts_with(&place);
        let place = if is_taken { package.join("src/onesight") } else { place };
        return Ok(Some(Offered { target, to: relative(&directory, &place) }));
    }
    Ok(None)
}

/// Whether what is in a directory is not of an export.
fn has_others(output: &Path) -> io::Result<bool> {
    let entries = children(output).unwrap_or_default();
    let is_generated = |path: &Path| std::fs::read_to_string(path).is_ok_and(|text| text.lines().take(3).any(|line| line.contains("Generated from ")));
    for entry in entries.iter().filter(|entry| entry.is_directory) {
        if children(&entry.path)?.iter().any(|file| file.is_file && is_generated(&file.path)) {
            return Ok(false);
        }
    }
    Ok(!entries.is_empty())
}

impl Session<'_> {
    /// Changes where and how a target is exported, or stops exporting it. The code that was exported stays.
    pub fn set_export(&mut self, target: Target, settings: Option<&Value>) -> Outcome {
        let project = load_project(self.directory)?;
        let loaded = load_settings(self.directory)?;
        if let Some(problem) = loaded.problems.first() {
            return refuse(Reason::Invalid, &project, problem);
        }
        let text = read_optional(&self.directory.join(SETTINGS)).ok().flatten();
        let mut exports = written_exports(self.directory)?;
        let name = serde_json::to_value(target).map_err(io::Error::other)?;
        let name = name.as_str().unwrap_or_default().to_owned();
        if let Some(settings) = settings {
            let mut problems = Vec::new();
            check_export(&name, settings, &mut |key, message| problems.push(format!("{key} {message}").trim_start().to_owned()));
            if let Some(problem) = problems.first() {
                return refuse(Reason::Invalid, &project, problem);
            }
            let wanted: ExportSettings = serde_json::from_value(settings.clone()).map_err(io::Error::other)?;
            let output = resolve(self.directory, &wanted.to);
            if let Some(problem) = problem_with(&output, self.directory, &loaded.root)? {
                return refuse(Reason::Invalid, &project, format!("\"{}\" {problem}.", wanted.to));
            }
            let others = loaded.settings.export.iter().filter(|(other, _)| **other != target);
            if others.clone().any(|(_, other)| resolve(self.directory, &other.to) == output) {
                return refuse(Reason::Invalid, &project, format!("Something else is exported to \"{}\".", wanted.to));
            }
            let is_same = loaded.settings.export.get(&target).is_some_and(|last| resolve(self.directory, &last.to) == output);
            if !is_same && has_others(&output)? {
                return refuse(Reason::Invalid, &project, format!("\"{}\" already has other files. The code needs a directory of its own.", wanted.to));
            }
            exports.insert(name, settings.clone());
        } else if exports.shift_remove(&name).is_none() {
            return refuse(Reason::Missing, &project, format!("{} is not exported.", pascal_case(&name)));
        }
        let value = (!exports.is_empty()).then(|| print_json(&Value::Object(exports)));
        let changed = with_member(text.as_deref().filter(|text| !text.trim().is_empty()).unwrap_or("{}\n"), "export", value.as_deref());
        // It is written by hand, so it is read again before it is saved.
        if serde_json::from_str::<Value>(&changed).is_err() {
            return refuse(Reason::Invalid, &project, format!("{SETTINGS} could not be changed. Write \"export\" in it by hand."));
        }
        let before = Texts::from([(SETTINGS.into(), text)]);
        self.save_texts(project, EXPORTS, &before, Texts::from([(SETTINGS.into(), Some(changed))]), None)
    }

    /// Writes the start of the code of a view, or of all of them, and gives its path. It never writes over anything.
    pub fn begin_code(&self, target: Target, view: Option<&str>) -> io::Result<Result<String, String>> {
        let loaded = load_settings(self.directory)?;
        let Some(settings) = loaded.settings.export.get(&target).filter(|settings| settings.shape != Shape::Components) else {
            return Ok(Err("Only a web or an application has the code of its views.".into()));
        };
        let source = load_project(self.directory)?;
        let Ok(project) = compile_project(&source) else { return Ok(Err("The project has errors.".into())) };
        let output = resolve(self.directory, &settings.to);
        if let Some(problem) = problem_with(&output, self.directory, &loaded.root)? {
            return Ok(Err(format!("\"{}\" {problem}.", settings.to)));
        }
        let (file, text) = match view {
            None => {
                let start = format!(
                    "{UNFINISHED}\nimport type {{ Load }} from './shared.types'\n\n/** What several views need, such as the data of a header. */\nexport const load: Load = async () => ({{}})\n"
                );
                (output.join(SHARED_CODE), start)
            }
            Some(view) => {
                let pages = pages_of(&project);
                let Some(page) = pages.iter().find(|page| page.model.name == view) else { return Ok(Err(format!("There is no view \"{view}\"."))) };
                (
                    output.join(view).join(format!("{view}.code.ts")),
                    starter(page, &asked_by(&project, &source, page, settings.shape == Shape::Web, settings.render == Render::Server)),
                )
            }
        };
        let shown = relative(&loaded.root, &file);
        if file.exists() {
            return Ok(Err(format!("There is already a {shown}.")));
        }
        write(&file, &text)?;
        Ok(Ok(shown))
    }
}

/// Some JSON with another value for a member of its object, or without it. The rest stays as it is written.
fn with_member(text: &str, name: &str, value: Option<&str>) -> String {
    let members = members_of(text);
    let entry = value.map(|value| format!("{}: {}", quote(name), value.trim_end().replace('\n', "\n  ")));
    let found = members.iter().position(|member| member.name == name);
    match (found, entry) {
        (Some(at), Some(entry)) => format!("{}{entry}{}", &text[..members[at].start], &text[members[at].end..]),
        (Some(at), None) => {
            // With the comma before it or, for the first one, the one after it.
            let (from, to) = match (at.checked_sub(1), members.get(at + 1)) {
                (Some(last), _) => (members[last].end, members[at].end),
                (None, Some(next)) => (members[at].start, next.start),
                (None, None) => (members[at].start, members[at].end),
            };
            format!("{}{}", &text[..from], &text[to..])
        }
        (None, None) => text.into(),
        (None, Some(entry)) => match members.last() {
            Some(last) => format!("{},\n  {entry}{}", &text[..last.end], &text[last.end..]),
            None => format!("{{\n  {entry}\n}}\n"),
        },
    }
}

struct JsonMember {
    name: String,
    start: usize,
    end: usize,
}

/// Where each member of an object is, from its name to the end of its value. The text is valid.
fn members_of(text: &str) -> Vec<JsonMember> {
    let mut found: Vec<JsonMember> = Vec::new();
    let (mut depth, mut quoted, mut is_name) = (0, None, true);
    let mut chars = text.char_indices();
    while let Some((at, c)) = chars.next() {
        if let Some(start) = quoted {
            match c {
                '\\' => drop(chars.next()),
                '"' => {
                    quoted = None;
                    if depth == 1 && is_name {
                        let name = serde_json::from_str(&text[start..=at]).unwrap_or_default();
                        found.push(JsonMember { name, start, end: at + 1 });
                        is_name = false;
                    }
                }
                _ => {}
            }
        } else {
            match c {
                '"' => quoted = Some(at),
                '{' | '[' => depth += 1,
                '}' | ']' => depth -= 1,
                ',' if depth == 1 => {
                    is_name = true;
                    continue;
                }
                _ => {}
            }
        }
        if depth >= 1
            && !is_name
            && !c.is_whitespace()
            && let Some(last) = found.last_mut()
        {
            last.end = at + c.len_utf8();
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_member_changes_and_the_rest_stays() {
        let text = "{\n    \"a\": [1, { \"b\": \"}\\\",\" }],\n    \"export\": { \"vue\": \"x\" } ,\n    \"c\": 2\n}\n";
        assert_eq!(with_member(text, "export", Some("3\n")), text.replace("{ \"vue\": \"x\" }", "3"));
        assert_eq!(with_member(text, "export", None), "{\n    \"a\": [1, { \"b\": \"}\\\",\" }] ,\n    \"c\": 2\n}\n");
        assert_eq!(with_member("{ \"a\": 1 }", "b", Some("2")), "{ \"a\": 1,\n  \"b\": 2 }");
        assert_eq!(with_member("{ \"a\": 1, \"b\": 2 }", "a", None), "{ \"b\": 2 }");
        assert_eq!(with_member("{}", "a", Some("{\n  \"b\": 1\n}")), "{\n  \"a\": {\n    \"b\": 1\n  }\n}\n");
        assert_eq!(with_member("{ \"a\": 1 }", "a", None), "{  }");
    }
}
