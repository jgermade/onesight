//! An application made of the views: going from one to another, their state and their data. `navigation.ts` is the same in every
//! framework, and each one has a thin layer that draws it. The addresses are optional.

use indexmap::IndexSet;
use onesight_core::diagnostics::FormatError;
use onesight_core::json::{print_json, quote};
use onesight_core::model::{CompiledProject, pascal_case};
use onesight_core::project::ProjectSource;
use serde_json::json;

use crate::addresses::{AddressKind, AddressOptions, print_addresses};
use crate::code::Names;
use crate::pages::{CodeTypes, Page, add_data, add_types, languages_of, pages_of, print_languages, print_view_params, warn_of_examples};
use crate::{ExportResult, Target, react, svelte, vue};

/// The examples that a view has for when its data is not there.
const WAITING: [&str; 2] = ["loading", "error"];

/// Who follows the addresses of the browser.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Router {
    /// Nobody: the application has no addresses.
    None,
    /// The application itself.
    History,
    VueRouter,
}

#[derive(Clone, Copy, Debug)]
pub struct ApplicationOptions<'a> {
    /// Vue, React or Svelte.
    pub target: Target,
    pub router: Router,
    pub prefix_first: bool,
    pub end_slash: bool,
    /// The views with code of the user.
    pub with_code: &'a IndexSet<String>,
}

/// What is different in each framework.
struct Framework {
    files: &'static [(&'static str, &'static str)],
    /// How the component of a view is imported, with its name and its directory.
    import: fn(&str, &str) -> String,
    /// The type of what `use` returns.
    used: &'static str,
}

const VUE: Framework = Framework {
    files: &[("App.vue", include_str!("application/vue/App.vue")), ("links.ts", include_str!("application/vue/links.ts"))],
    import: |title, name| format!("import {title}View from './{name}/{name}.vue'"),
    used: "/** What only works inside a component of Vue: a composable or a store. What it returns can be refs, and goes over the data. */
export type Use = (page: Context) => { [Name in keyof Data]?: import('vue').MaybeRef<Data[Name]> }
",
};
const REACT: Framework = Framework {
    files: &[("App.tsx", include_str!("application/react/App.tsx")), ("links.ts", include_str!("application/react/links.ts"))],
    import: |title, name| format!("import {{ {title} as {title}View }} from './{name}/{name}'"),
    used: "/** It is a hook of React, called each time that the view is drawn. What it returns goes over the data. */
export type Use = (page: Context) => Partial<Data>
",
};
const SVELTE: Framework = Framework {
    files: &[
        ("App.svelte", include_str!("application/svelte/App.svelte")),
        ("Page.svelte", include_str!("application/svelte/Page.svelte")),
        ("links.svelte.ts", include_str!("application/svelte/links.svelte.ts")),
    ],
    import: |title, name| format!("  import {title}View from './{name}/{name}.svelte'"),
    used: "/** It is called once, when the view is shown. What it returns goes over the data, and changes if it is of a rune: `{ get total() { return cart.total } }`. */
export type Use = (page: Context) => Partial<Data>
",
};

/// The files of the components, and the ones that make an application of the views.
pub fn export(project: &CompiledProject, source: &ProjectSource, options: ApplicationOptions) -> Result<ExportResult, FormatError> {
    let with_code = options.with_code;
    let (mut result, framework) = match options.target {
        Target::React => (react::export(project, true)?, REACT),
        Target::Svelte => (svelte::export(project, true)?, SVELTE),
        _ => (vue::export(project, true)?, VUE),
    };
    let languages = languages_of(source);
    let pages = pages_of(project);
    let Some(start) = project.views.start.as_ref().or_else(|| pages.first().map(|page| &page.model.name)) else {
        result.warnings.push("There are no views yet, so there is no application.".into());
        return Ok(result);
    };
    result.files.insert("navigation.ts".into(), print_navigation(&pages, &languages, start, options.router));
    for (name, text) in framework.files {
        result.files.insert((*name).into(), print_file(text, &pages, framework.import, options.router));
    }
    let address_options = |kind| AddressOptions { prefix_first: options.prefix_first, end_slash: options.end_slash, kind };
    match options.router {
        Router::None => {}
        Router::History => {
            result.files.insert("addresses.ts".into(), print_addresses(project, &pages, &languages, address_options(AddressKind::Application)));
            result.files.insert("history.ts".into(), include_str!("application/history.ts").into());
        }
        Router::VueRouter => {
            result.files.insert("addresses.ts".into(), print_addresses(project, &pages, &languages, address_options(AddressKind::Router)));
            result.files.insert("router.ts".into(), include_str!("application/router.ts").into());
        }
    }
    add_data(&mut result, source, &pages, &languages, &WAITING);
    let types = CodeTypes {
        from: "navigation",
        imports: "Actions, Language",
        shared_imports: "Actions, Language, View",
        context: "/** Goes to a view, comes back, or changes this one. */ actions: Actions",
        shared_context: "view: View; actions: Actions",
    };
    add_types(&mut result, &pages, &types, |page, names| print_handlers(page, names) + framework.used);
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
    text
}

fn print_navigation(pages: &[Page], languages: &[String], start: &str, router: Router) -> String {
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
        all += &format!(
            "  {}: {{\n    data: {title}Data,\n    props: {},\n    events: [{}],\n    state: {state},\n    on: {on},\n  }},\n",
            quote(name),
            page.print_prop_names(),
            page.model.events.keys().map(|event| quote(event)).collect::<Vec<_>>().join(", ")
        );
    }
    let addresses = if router == Router::None { format!("{}{}{NO_ADDRESSES}", print_languages(languages), print_view_params(pages)) } else { ADDRESSES.into() };
    NAVIGATION.replace("__IMPORTS__", &format!("{imports}{addresses}")).replace("__START__", &quote(start)).replace("__VIEWS__", &all)
}

fn print_file(text: &str, pages: &[Page], import: fn(&str, &str) -> String, router: Router) -> String {
    let indent = if text.contains("\n  __VIEWS__") { "    " } else { "  " };
    let names = || pages.iter().map(|page| page.model.name.as_str());
    let imports: String = names().map(|name| import(&pascal_case(name), name) + "\n").collect();
    let views: String = names().map(|name| format!("{indent}{}: {}View,\n", quote(name), pascal_case(name))).collect();
    let (router_import, place_import, place) = match router {
        Router::None => ("", "", ""),
        Router::History => ("", "import { place } from './history'\n", "place"),
        Router::VueRouter => ("import { useRouter } from 'vue-router'\n", "import { placeOf } from './router'\n", "placeOf(useRouter())"),
    };
    text.replace("__ROUTER__", router_import)
        .replace("__IMPORTS__", &imports)
        .replace("  __VIEWS__", &views)
        .replace("__VIEWS__", &views)
        .replace("__PLACE_IMPORT__", place_import)
        .replace("__PLACE__", place)
}

const NAVIGATION: &str = include_str!("application/navigation.ts");
const ADDRESSES: &str = "\
import { address as addressOf, languages, viewAt, type Language, type View, type ViewParams } from './addresses'
export { address, languages, type Language, type View, type ViewParams } from './addresses'
";
const NO_ADDRESSES: &str = "\
type Found = { view: View; language: Language; params: Record<string, unknown> }
/** There are no addresses. */
const addressOf = (..._: unknown[]): string => ''
const viewAt = (_: string): Found | undefined => undefined
";
