//! An application in Vue made of the views, without a router: going from one to another, their state and their data.

use indexmap::IndexSet;
use onesight_core::diagnostics::FormatError;
use onesight_core::json::{print_json, quote};
use onesight_core::model::{CompiledProject, pascal_case};
use onesight_core::project::ProjectSource;
use serde_json::json;

use crate::code::Names;
use crate::pages::{CodeTypes, Page, add_data, add_types, languages_of, pages_of, print_languages, print_view_params, warn_of_examples};
use crate::{ExportResult, vue};

/// The examples that a view has for when its data is not there.
const WAITING: [&str; 2] = ["loading", "error"];

/// The files of the components, and the ones that make an application of the views. `with_code` has the views with code of the user.
pub fn export(project: &CompiledProject, source: &ProjectSource, with_code: &IndexSet<String>) -> Result<ExportResult, FormatError> {
    let mut result = vue::export(project, true)?;
    let languages = languages_of(source);
    let pages = pages_of(project);
    let Some(start) = project.views.start.as_ref().or_else(|| pages.first().map(|page| &page.model.name)) else {
        result.warnings.push("There are no views yet, so there is no application.".into());
        return Ok(result);
    };
    result.files.insert("navigation.ts".into(), print_navigation(&pages, &languages, start));
    result.files.insert("App.vue".into(), print_app(&pages));
    add_data(&mut result, source, &pages, &languages, &WAITING);
    let types = CodeTypes {
        from: "navigation",
        imports: "Actions, Language",
        shared_imports: "Actions, Language, View",
        context: "/** Goes to a view, comes back, or changes this one. */ actions: Actions",
        shared_context: "view: View; actions: Actions",
    };
    add_types(&mut result, &pages, &types, print_handlers);
    warn_of_examples(&mut result, source, &pages, with_code);
    for page in pages.iter().filter(|page| !with_code.contains(&page.model.name)) {
        let events: Vec<String> = events_for_code(page).map(|event| format!("\"{event}\"")).collect();
        if !events.is_empty() {
            let name = &page.model.name;
            result.warnings.push(format!("{name}: nothing hears {}. Say where it goes, or write it in {name}/{name}.code.ts.", events.join(", ")));
        }
    }
    Ok(result)
}

fn events_for_code<'a>(page: &'a Page) -> impl Iterator<Item = &'a String> {
    page.model.events.keys().filter(|event| !page.settings.on.contains_key(*event))
}

fn print_handlers(page: &Page, names: &Names) -> String {
    let mut text = "\n".to_owned();
    let handlers: Vec<String> = events_for_code(page)
        .map(|event| {
            let value = names.print_value(page.model.events[event].as_ref());
            let value = if value.is_empty() { value } else { format!("{value}, ") };
            format!("  {event}?: ({value}page: Context) => void | Promise<void>")
        })
        .collect();
    text += "/** What happens with the events that `views.json` does not say, as `export const on: Handlers`. */\n";
    text += &if handlers.is_empty() {
        "export type Handlers = Record<never, never>\n".into()
    } else {
        format!("export interface Handlers {{\n{}\n}}\n", handlers.join("\n"))
    };
    text += "/** What only works inside a component of Vue: a composable or a store. What it returns can be refs, and goes over the data. */\n";
    text += "export type Use = (page: Context) => { [Name in keyof Data]?: import('vue').MaybeRef<Data[Name]> }\n";
    text
}

fn print_navigation(pages: &[Page], languages: &[String], start: &str) -> String {
    let mut imports = String::new();
    let mut all = String::new();
    for page in pages {
        let name = &page.model.name;
        let title = pascal_case(name);
        imports += &format!("import {title}Data from './{name}/{name}.data'\n");
        let on = print_json(&json!(page.settings.on));
        let state = print_json(&json!(page.settings.state));
        let on = on.trim_end().replace('\n', "\n    ");
        let state = state.trim_end().replace('\n', "\n    ");
        all += &format!("  {}: {{\n    data: {title}Data,\n    props: {},\n    state: {state},\n    on: {on},\n  }},\n", quote(name), page.print_prop_names());
    }
    NAVIGATION
        .replace("__IMPORTS__", &imports)
        .replace("__LANGUAGES__", &print_languages(languages))
        .replace("__PARAMS__", &print_view_params(pages))
        .replace("__START__", &quote(start))
        .replace("__VIEWS__", &all)
}

fn print_app(pages: &[Page]) -> String {
    let names = || pages.iter().map(|page| page.model.name.as_str());
    let imports: String = names().map(|name| format!("import {}View from './{name}/{name}.vue'\n", pascal_case(name))).collect();
    let views: String = names().map(|name| format!("  {}: {}View,\n", quote(name), pascal_case(name))).collect();
    APP.replace("__IMPORTS__", &imports).replace("__VIEWS__", &views)
}

const NAVIGATION: &str = include_str!("application/navigation.ts");
const APP: &str = include_str!("application/App.vue");
