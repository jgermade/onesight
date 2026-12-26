//! What a web and an application have in common: the data of each view in each language, and the types of the user's code.

use std::collections::BTreeSet;

use indexmap::{IndexMap, IndexSet};
use onesight_core::content::{ContentError, Fixture, has_content, read_fixtures, resolve_fixture};
use onesight_core::json::{print_json, quote};
use onesight_core::model::{CompiledProject, ComponentModel};
use onesight_core::project::ProjectSource;
use onesight_core::types::Prop;
use onesight_core::views::{ViewSettings, params_in};
use serde_json::{Map, Value, json};

use crate::ExportResult;
use crate::code::Names;

pub const SHARED: &str = "shared";
/// How `with_code` says that there is code for all the views. It cannot be the name of one.
pub const SHARED_CODE: &str = "shared.code.ts";

/// A view with what `views.json` says of it.
pub struct Page<'a> {
    pub model: &'a ComponentModel,
    pub settings: ViewSettings,
}

impl Page<'_> {
    /// Data that nothing in `views.json` gives.
    pub fn is_data(&self, name: &str) -> bool {
        !self.is_param(name) && !self.settings.state.contains_key(name)
    }

    pub fn is_param(&self, name: &str) -> bool {
        self.settings.params.iter().any(|param| param == name)
    }

    fn data(&self) -> impl Iterator<Item = &Prop> {
        self.model.props.iter().filter(|prop| self.is_data(&prop.name))
    }

    /// The members of an interface with some of its props.
    fn members(&self, names: &Names, is_wanted: impl Fn(&str) -> bool) -> Vec<String> {
        names.print_props(&ComponentModel { props: self.model.props.iter().filter(|prop| is_wanted(&prop.name)).cloned().collect(), ..self.model.clone() })
    }

    /// The type of its params, in one line.
    pub fn print_params(&self) -> String {
        let members: Vec<String> = self.members(&plain_names(), |name| self.is_param(name)).iter().map(|member| member.trim().to_owned()).collect();
        if members.is_empty() { "Record<never, never>".into() } else { format!("{{ {} }}", members.join("; ")) }
    }

    /// The names of its props, for JavaScript.
    pub fn print_prop_names(&self) -> String {
        format!("[{}]", self.model.props.iter().map(|prop| quote(&prop.name)).collect::<Vec<_>>().join(", "))
    }
}

fn plain_names() -> Names {
    Names::new(&[], &BTreeSet::new())
}

pub fn pages_of(project: &CompiledProject) -> Vec<Page<'_>> {
    let settings = |name: &String| project.views.views.get(name).cloned().unwrap_or_default();
    project.components.values().filter(|model| model.is_view).map(|model| Page { model, settings: settings(&model.name) }).collect()
}

/// The codes, or an empty one for a web that does not say its language.
pub fn languages_of(source: &ProjectSource) -> Vec<String> {
    let known = source.content.as_ref().map(|content| content.languages.clone()).unwrap_or_default();
    if known.is_empty() { vec![String::new()] } else { known }
}

pub fn code_of(language: &str) -> Option<&str> {
    (!language.is_empty()).then_some(language)
}

fn example_of(fixtures: &IndexMap<String, Fixture>) -> Option<&Fixture> {
    fixtures.get("default").or_else(|| fixtures.values().next())
}

/// What each view has, in every language, and the states that it has examples of.
fn data_of(source: &ProjectSource, page: &Page, languages: &[String], states: &[&str]) -> Result<Value, String> {
    let fixtures = read_fixtures(source, &page.model.name)?;
    let example = example_of(&fixtures).ok_or("it has no example.")?;
    let mut all = Map::new();
    for language in languages {
        let code = code_of(language);
        let resolve = |fixture: &Fixture| -> Result<Value, String> {
            let resolved = resolve_fixture(source, fixture, code).map_err(|ContentError(problem)| problem)?;
            let mut props: Map<String, Value> = resolved.props.into_iter().filter(|(name, _)| page.is_data(name)).collect();
            props.extend(page.settings.state.iter().map(|(name, value)| (name.clone(), value.clone())));
            Ok(props.into())
        };
        let mut texts = Map::new();
        for (key, words) in [("title", &page.settings.title), ("description", &page.settings.description)] {
            if let Some(words) = words {
                texts.insert(key.into(), words.read(source.content.as_ref(), code)?.into());
            }
        }
        texts.insert("props".into(), resolve(example)?);
        for state in states {
            if let Some(fixture) = fixtures.get(*state) {
                texts.insert((*state).into(), resolve(fixture)?);
            }
        }
        all.insert(language.clone(), texts.into());
    }
    Ok(json!(all))
}

/// Writes the data of each view.
pub fn add_data(result: &mut ExportResult, source: &ProjectSource, pages: &[Page], languages: &[String], states: &[&str]) {
    for page in pages {
        let name = &page.model.name;
        match data_of(source, page, languages, states) {
            Ok(data) => drop(result.files.insert(format!("{name}/{name}.data.ts"), print_data(name, &data, states))),
            Err(problem) => result.warnings.push(format!("{name}: {problem}")),
        }
    }
}

fn print_data(name: &str, data: &Value, states: &[&str]) -> String {
    let states: String = states.iter().map(|state| format!("; {state}?: Data")).collect();
    format!(
        "// Generated from {name}.fixtures.json. Do not edit.\nimport type {{ Data }} from './{name}.types'\n\nconst data: unknown = {}\n\nexport default data as Record<string, {{ title?: string; description?: string; props: Data{states} }}>\n",
        print_json(data).trim_end()
    )
}

/// The props that more than one view needs, with the same type in all: the code of the user gives them once.
fn shared_props<'a>(pages: &'a [Page]) -> Vec<&'a Prop> {
    let mut found: IndexMap<&str, Vec<&'a Prop>> = IndexMap::new();
    for prop in pages.iter().flat_map(Page::data) {
        found.entry(&prop.name).or_default().push(prop);
    }
    found.into_values().filter(|props| props.len() > 1 && props.iter().all(|prop| prop.kind == props[0].kind)).map(|props| props[0]).collect()
}

/// How the types of the user's code are written, which depends on what the views are exported to.
pub struct CodeTypes<'a> {
    /// The module with `Language`, and what else is imported from it.
    pub from: &'a str,
    pub imports: &'a str,
    pub shared_imports: &'a str,
    /// Members of the context of every function, besides the language, the params and the data.
    pub context: &'a str,
    pub shared_context: &'a str,
}

/// `Data`, `Params`, `Load` and `Head`, and then what `more` adds.
pub fn add_types(result: &mut ExportResult, pages: &[Page], types: &CodeTypes, more: impl Fn(&Page, &Names) -> String) {
    let CodeTypes { from, imports, shared_imports, context, shared_context } = types;
    let own = ["Data", "Params", "Context", "Pages", "Load", "Head", "Language", "Handlers", "Use", "Shared"];
    let names = Names::new(&own, &BTreeSet::new());
    let print = |title: &str, members: Vec<String>| {
        if members.is_empty() {
            format!("export type {title} = Record<never, never>\n")
        } else {
            format!("export interface {title} {{\n{}\n}}\n", members.join("\n"))
        }
    };
    for page in pages {
        let name = &page.model.name;
        let events = page.model.events.values().flatten().map(|member| &member.kind);
        let used = page.model.props.iter().filter(|prop| !page.settings.state.contains_key(&prop.name)).map(|prop| &prop.kind);
        let mut text = format!("// Generated from {name}.html. Do not edit.\n");
        text.extend(names.import_types(used.chain(events)).map(|line| line + "\n"));
        text += &format!("import type {{ {imports} }} from '../{from}'\n\n");
        text += &print("Data", page.members(&names, |name| page.is_data(name)));
        text += &print("Params", page.members(&names, |name| page.is_param(name)));
        text += &format!("export interface Context {{ language: Language; params: Params; data: Data; {context} }}\n\n");
        text += &format!("/** In `{name}.code.ts`, as `export const load: Load`. Each one is optional. */\n");
        text += "export type Load = (page: Context) => Partial<Data> | Promise<Partial<Data>>\n";
        text += "/** The title and the description, when they depend on the data. */\n";
        text += "export type Head = (page: Context) => { title?: string; description?: string }\n";
        text += &more(page, &names);
        result.files.insert(format!("{name}/{name}.types.ts"), text);
    }
    let shared = shared_props(pages);
    let model = pages.first().map(|page| ComponentModel {
        props: shared.iter().map(|prop| Prop { optional: true, default: None, ..(*prop).clone() }).collect(),
        ..page.model.clone()
    });
    let mut text = "// Generated from views.json. Do not edit.\n".to_owned();
    text.extend(names.import_types(shared.iter().map(|prop| &prop.kind)).map(|line| line.replace("'../types'", "'./types'") + "\n"));
    text += &format!("import type {{ {shared_imports} }} from './{from}'\n\n/** What more than one view needs. */\n");
    text += &print("Shared", model.map(|model| names.print_props(&model)).unwrap_or_default());
    text += &format!("export interface Context {{ language: Language; {shared_context} }}\n\n");
    text += "/** In `shared.code.ts`, as `export const load: Load`. Each view takes what it needs, and its own code goes after. */\n";
    text += "export type Load = (page: Context) => Shared | Promise<Shared>\n";
    result.files.insert(format!("{SHARED}.types.ts"), text);
}

/// In a file that onesight began and nobody has finished: for the warnings, there is no code yet.
pub const UNFINISHED: &str = "// Nothing here is real yet. Take this line away when it is.";

/// What a view asks to its code.
pub struct Asked {
    /// Props that only have an example.
    pub data: Vec<String>,
    /// Events that nothing hears.
    pub events: Vec<String>,
    /// Its address has params, so somebody has to say which pages there are.
    pub has_pages: bool,
}

pub fn asked_by(project: &CompiledProject, source: &ProjectSource, page: &Page, is_web: bool, is_server: bool) -> Asked {
    let fixtures = read_fixtures(source, &page.model.name).unwrap_or_default();
    let is_written = |(prop, value): &(&String, &Value)| page.is_data(prop) && !has_content(value);
    let data = example_of(&fixtures).into_iter().flat_map(|fixture| &fixture.props).filter(is_written).map(|(prop, _)| prop.clone()).collect();
    let events = page.model.events.keys().filter(|event| !is_web && !page.settings.on.contains_key(*event)).cloned().collect();
    Asked { data, events, has_pages: is_web && !is_server && needs_pages(project, page).is_some() }
}

/// How the code of a view can begin: with a place for each thing that it is asked.
pub fn starter(page: &Page, asked: &Asked) -> String {
    let name = &page.model.name;
    let mut types = vec!["Load"];
    let mut parts = Vec::new();
    if asked.has_pages {
        types.push("Pages");
        parts.push("/** Which pages there are. */\nexport const pages: Pages = async () => []\n".to_owned());
    }
    let props: Vec<String> = asked.data.iter().map(|prop| format!("  {prop}: data.{prop},\n")).collect();
    let body = if props.is_empty() { "({ params }) => ({})".into() } else { format!("({{ params, data }}) => ({{\n{}}})", props.concat()) };
    parts.push(format!("/** Its data. For now it is the example. */\nexport const load: Load = async {body}\n"));
    if !asked.events.is_empty() {
        types.push("Handlers");
        let print = |event: &String| {
            let value = if page.model.events[event].is_some() { "value, " } else { "" };
            format!("  {event}: async ({value}{{ params, data, actions }}) => {{}},\n")
        };
        parts.push(format!("export const on: Handlers = {{\n{}}}\n", asked.events.iter().map(print).collect::<String>()));
    }
    types.sort_unstable();
    format!("{UNFINISHED}\nimport type {{ {} }} from './{name}.types'\n\n{}", types.join(", "), parts.join("\n"))
}

/// Of the views without code: what is an example, as if it were real.
pub fn warn_of_examples(result: &mut ExportResult, source: &ProjectSource, pages: &[Page], with_code: &IndexSet<String>) {
    let shared: IndexSet<&str> =
        if with_code.contains(SHARED_CODE) { shared_props(pages).into_iter().map(|prop| prop.name.as_str()).collect() } else { IndexSet::new() };
    for page in pages.iter().filter(|page| !with_code.contains(&page.model.name)) {
        let name = &page.model.name;
        let fixtures = read_fixtures(source, name).unwrap_or_default();
        let is_written = |(prop, value): &(&String, &Value)| page.is_data(prop) && !has_content(value) && !shared.contains(prop.as_str());
        let written: Vec<String> =
            example_of(&fixtures).into_iter().flat_map(|fixture| &fixture.props).filter(is_written).map(|(prop, _)| format!("\"{prop}\"")).collect();
        if !written.is_empty() {
            result
                .warnings
                .push(format!("{name}: it shows the example of {}, because it is not of the texts of the site nor of the code.", written.join(", ")));
        }
    }
}

pub fn needs_pages(project: &CompiledProject, page: &Page) -> Option<String> {
    params_in(&project.views.address(&page.model.name, None)).first().map(|param| (*param).to_owned())
}

pub fn print_languages(languages: &[String]) -> String {
    let codes: Vec<String> = languages.iter().map(|language| quote(language)).collect();
    format!("export const languages = [{}] as const\nexport type Language = (typeof languages)[number]\n", codes.join(", "))
}

pub fn print_view_params(pages: &[Page]) -> String {
    let members: String = pages.iter().map(|page| format!("  {}: {}\n", quote(&page.model.name), page.print_params())).collect();
    format!("export interface ViewParams {{\n{members}}}\nexport type View = keyof ViewParams\n")
}
