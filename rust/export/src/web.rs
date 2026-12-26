//! A whole web in Astro, with a page for each view and language. On top of the components there are the addresses,
//! the data of each view and the list of pages, which the site takes to `getStaticPaths`.

use indexmap::{IndexMap, IndexSet};
use onesight_core::content::{ContentError, has_content, read_fixtures, resolve_fixture};
use onesight_core::diagnostics::FormatError;
use onesight_core::json::{print_json, quote};
use onesight_core::model::{CompiledProject, ComponentModel, pascal_case};
use onesight_core::project::ProjectSource;
use onesight_core::views::{ViewSettings, params_in};
use serde_json::{Map, Value, json};

use crate::code::Names;
use crate::{ExportResult, astro};

#[derive(Clone, Copy, Debug)]
pub struct WebOptions<'a> {
    /// The first language has its code in the address too: `/es/equipo` and not `/equipo`.
    pub prefix_first: bool,
    /// `/team/`, as Astro serves the directories that it makes, and not `/team`.
    pub end_slash: bool,
    /// The views with code of the user.
    pub with_code: &'a IndexSet<String>,
}

/// The files of the components, and the ones that make a web of the views.
pub fn export(project: &CompiledProject, source: &ProjectSource, options: WebOptions) -> Result<ExportResult, FormatError> {
    let mut result = astro::export(project, true)?;
    let languages = languages_of(source);
    let views: Vec<&ComponentModel> = project.components.values().filter(|model| model.is_view).collect();
    result.files.insert("addresses.ts".into(), print_addresses(project, &views, &languages, options));
    result.files.insert("web.ts".into(), print_web(&views));
    for model in views {
        let name = &model.name;
        let empty = ViewSettings::default();
        let settings = project.views.views.get(name).unwrap_or(&empty);
        result.files.insert(format!("{name}/{name}.types.ts"), print_types(model, settings));
        match data_of(source, model, settings, &languages) {
            Ok(data) => drop(result.files.insert(format!("{name}/{name}.data.ts"), print_data(name, &data))),
            Err(problem) => result.warnings.push(format!("{name}: {problem}")),
        }
        result.warnings.extend(warnings_for(source, project, model, settings, options));
    }
    Ok(result)
}

/// The codes, or an empty one for a web that does not say its language.
fn languages_of(source: &ProjectSource) -> Vec<String> {
    let known = source.content.as_ref().map(|content| content.languages.clone()).unwrap_or_default();
    if known.is_empty() { vec![String::new()] } else { known }
}

fn code_of(language: &str) -> Option<&str> {
    (!language.is_empty()).then_some(language)
}

/// Data that nothing in `views.json` gives.
fn is_data(settings: &ViewSettings, name: &str) -> bool {
    !settings.params.iter().any(|param| param == name) && !settings.state.contains_key(name)
}

fn warnings_for(source: &ProjectSource, project: &CompiledProject, model: &ComponentModel, settings: &ViewSettings, options: WebOptions) -> Vec<String> {
    let name = &model.name;
    let mut warnings = Vec::new();
    if options.with_code.contains(name) {
        return warnings;
    }
    let address = project.views.address(name, None);
    if let Some(param) = params_in(&address).first() {
        warnings.push(format!("{name}: its address needs {{{param}}}, so it has no page until \"pages\" in {name}/{name}.code.ts says which ones there are."));
    }
    let fixtures = read_fixtures(source, name).unwrap_or_default();
    let example = fixtures.get("default").or_else(|| fixtures.values().next());
    let written: Vec<String> = example
        .into_iter()
        .flat_map(|fixture| &fixture.props)
        .filter(|(prop, value)| is_data(settings, prop) && !has_content(value))
        .map(|(prop, _)| format!("\"{prop}\""))
        .collect();
    if !written.is_empty() {
        warnings.push(format!("{name}: the page shows the example of {}, because it is not of the texts of the site nor of the code.", written.join(", ")));
    }
    if !settings.on.is_empty() {
        let events: Vec<String> = settings.on.keys().map(|event| format!("\"{event}\"")).collect();
        warnings.push(format!("{name}: Astro has no events, so {} does nothing in the page.", events.join(", ")));
    }
    if !settings.state.is_empty() {
        warnings.push(format!("{name}: Astro has no state, so it stays as it starts."));
    }
    warnings
}

/// What each page has, in every language.
fn data_of(source: &ProjectSource, model: &ComponentModel, settings: &ViewSettings, languages: &[String]) -> Result<Value, String> {
    let fixtures = read_fixtures(source, &model.name)?;
    let example = fixtures.get("default").or_else(|| fixtures.values().next()).ok_or("it has no example.")?;
    let mut all = Map::new();
    for language in languages {
        let code = code_of(language);
        let resolved = resolve_fixture(source, example, code).map_err(|ContentError(problem)| problem)?;
        let mut props: Map<String, Value> = resolved.props.into_iter().filter(|(name, _)| is_data(settings, name)).collect();
        props.extend(settings.state.iter().map(|(name, value)| (name.clone(), value.clone())));
        let mut page = Map::new();
        for (key, words) in [("title", &settings.title), ("description", &settings.description)] {
            if let Some(words) = words {
                page.insert(key.into(), words.read(source.content.as_ref(), code)?.into());
            }
        }
        page.insert("props".into(), props.into());
        all.insert(language.clone(), page.into());
    }
    Ok(json!(all))
}

fn print_data(name: &str, data: &Value) -> String {
    format!(
        "// Generated from {name}.fixtures.json. Do not edit.\nimport type {{ Data }} from './{name}.types'\n\nconst data: unknown = {}\n\nexport default data as Record<string, {{ title?: string; description?: string; props: Data }}>\n",
        print_json(data).trim_end()
    )
}

/// For the code of the user, which is next to it.
fn print_types(model: &ComponentModel, settings: &ViewSettings) -> String {
    let name = &model.name;
    let names = Names::new(&["Data", "Params", "Page", "Pages", "Load", "Head", "Language"], &std::collections::BTreeSet::new());
    let part = |is_param: bool| {
        let is_part = |prop: &&onesight_core::types::Prop| if is_param { settings.params.contains(&prop.name) } else { is_data(settings, &prop.name) };
        ComponentModel { props: model.props.iter().filter(is_part).cloned().collect(), ..model.clone() }
    };
    let print = |title: &str, part: &ComponentModel| {
        let members = names.print_props(part);
        if members.is_empty() {
            format!("export type {title} = Record<never, never>")
        } else {
            format!("export interface {title} {{\n{}\n}}", members.join("\n"))
        }
    };
    let (data, params) = (part(false), part(true));
    let mut lines = vec![format!("// Generated from {name}.html. Do not edit.")];
    lines.extend(names.import_types(data.props.iter().chain(&params.props).map(|prop| &prop.kind)));
    lines.push("import type { address, Language } from '../addresses'\n".into());
    lines.push(print("Data", &data));
    lines.push(print("Params", &params));
    lines.push(format!(
        "\
interface Page {{ language: Language; params: Params; data: Data; address: typeof address }}

/** In `{name}.code.ts`, as `export const load: Load`. Each one is optional. */
export type Load = (page: Page) => Partial<Data> | Promise<Partial<Data>>
/** The title and the description, when they depend on the data. */
export type Head = (page: Page) => {{ title?: string; description?: string }}
/** Which pages there are, when its address has params. */
export type Pages = (web: Pick<Page, 'language' | 'address'>) => Params[] | Promise<Params[]>
"
    ));
    lines.join("\n")
}

fn print_addresses(project: &CompiledProject, views: &[&ComponentModel], languages: &[String], options: WebOptions) -> String {
    let path = |view: &str, language: &String| {
        let own = project.views.address(view, code_of(language));
        let has_prefix = !language.is_empty() && (options.prefix_first || Some(language) != languages.first());
        let prefix = if has_prefix { format!("/{language}") } else { String::new() };
        let whole = format!("{prefix}{}", own.trim_end_matches('/'));
        if options.end_slash || whole.is_empty() { format!("{whole}/") } else { whole }
    };
    let names = Names::new(&[], &std::collections::BTreeSet::new());
    let mut paths = String::new();
    let mut params = String::new();
    for model in views {
        let own: IndexMap<&String, String> = languages.iter().map(|language| (language, path(&model.name, language))).collect();
        let own: Vec<String> = own.iter().map(|(language, path)| format!("{}: {}", quote(language), quote(path))).collect();
        paths += &format!("  {}: {{ {} }},\n", quote(&model.name), own.join(", "));
        let given = project.views.views.get(&model.name).map(|settings| settings.params.as_slice()).unwrap_or_default();
        let given = ComponentModel { props: model.props.iter().filter(|prop| given.contains(&prop.name)).cloned().collect(), ..(*model).clone() };
        let members: Vec<String> = names.print_props(&given).iter().map(|member| member.trim().to_owned()).collect();
        let members = if members.is_empty() { "Record<never, never>".into() } else { format!("{{ {} }}", members.join("; ")) };
        params += &format!("  {}: {members}\n", quote(&model.name));
    }
    let codes: Vec<String> = languages.iter().map(|language| quote(language)).collect();
    let prefixed: Vec<String> = languages.iter().skip(usize::from(!options.prefix_first)).filter(|code| !code.is_empty()).map(|code| quote(code)).collect();
    format!(
        "\
// Generated from views.json. Do not edit.

export const languages = [{}] as const
export type Language = (typeof languages)[number]

/** What each view takes from its address. */
export interface ViewParams {{
{params}}}
export type View = keyof ViewParams

const paths: Record<View, Record<Language, string>> = {{
{paths}}}
const prefixed: readonly string[] = [{}]
export const views = Object.keys(paths) as View[]
const base = import.meta.env.BASE_URL.replace(/\\/$/, '')

/** The language of a page, by its address. */
export function languageOf({{ pathname }}: URL): Language {{
  const [first = ''] = (pathname.startsWith(base) ? pathname.slice(base.length) : pathname).split('/').filter(Boolean)
  return prefixed.includes(first) ? first as Language : languages[0]
}}

/** The address of a view, as `address('team', 'en')`. What has no place in it goes in the query. */
export function address<V extends View>(view: V, language: Language, ...[params]: Record<never, never> extends ViewParams[V] ? [params?: ViewParams[V]] : [params: ViewParams[V]]): string {{
  const left = new Map<string, unknown>(Object.entries(params ?? {{}}))
  const path = paths[view][language].replace(/\\{{(\\w+)\\}}/g, (_, name: string) => {{
    const value = left.get(name)
    left.delete(name)
    return encodeURIComponent(String(value))
  }})
  const query = [...left].filter(([, value]) => value !== undefined).map(([name, value]) => `${{name}}=${{encodeURIComponent(String(value))}}`)
  return `${{base}}${{path}}${{query.length > 0 ? `?${{query.join('&')}}` : ''}}`
}}

/** The same without slashes around, as the routes of Astro have it. */
export function routeOf(view: View, language: Language, params: Readonly<Record<string, unknown>>): string | undefined {{
  return paths[view][language].replace(/\\{{(\\w+)\\}}/g, (_, name: string) => String(params[name])).replace(/^\\/|\\/$/g, '') || undefined
}}

/** Whether the address of a view has params. */
export const hasParams = (view: View): boolean => paths[view][languages[0]].includes('{{')
",
        codes.join(", "),
        prefixed.join(", ")
    )
}

fn print_web(views: &[&ComponentModel]) -> String {
    let mut imports = String::new();
    let mut all = String::new();
    for ComponentModel { name, .. } in views {
        let title = pascal_case(name);
        imports += &format!("import {title}Data from './{name}/{name}.data'\nimport {title}View from './{name}/{name}.astro'\n");
        all += &format!("  {}: {{ View: {title}View, data: {title}Data }},\n", quote(name));
    }
    format!(
        "\
// Generated from views.json. Do not edit.
import {{ address, hasParams, languages, routeOf, type Language, type View }} from './addresses'
{imports}
type Params = Record<string, unknown>
type Data = Record<string, unknown>
interface Words {{ title?: string | undefined; description?: string | undefined }}
interface Context {{ language: Language; params: Params; data: Data; address: typeof address }}
/** What the code of a view may have: see the types next to it. */
interface Code {{
  pages?: (web: Pick<Context, 'language' | 'address'>) => Params[] | Promise<Params[]>
  load?: (page: Context) => Data | Promise<Data>
  head?: (page: Context) => Words
}}
const code = import.meta.glob<Code>('./*/*.code.ts', {{ eager: true }})
const views = {{
{all}}}

export interface Page extends Words {{
  view: View
  language: Language
  address: string
  /** The same page in every language. */
  alternates: {{ language: Language; address: string }}[]
  /** The component of the page, which takes the data. */
  View: (typeof views)[View]['View']
  data: any
}}

/** Every page of the web, for `getStaticPaths` of a page `[...path].astro`. */
export async function pages(): Promise<{{ params: {{ path: string | undefined }}; props: Page }}[]> {{
  const found: {{ params: {{ path: string | undefined }}; props: Page }}[] = []
  for (const view of Object.keys(views) as View[]) {{
    const {{ load, head, pages }} = code[`./${{view}}/${{view}}.code.ts`] ?? {{}}
    for (const language of languages) {{
      const texts = views[view].data[language]!
      for (const params of pages ? await pages({{ language, address }}) : hasParams(view) ? [] : [{{}}]) {{
        const context: Context = {{ language, params, data: {{ ...texts.props, ...params }}, address }}
        if (load) context.data = {{ ...context.data, ...await load(context) }}
        const alternates = languages.map((language) => ({{ language, address: address(view, language, params as never) }}))
        found.push({{
          params: {{ path: routeOf(view, language, params) }},
          props: {{
            view, language, address: address(view, language, params as never), alternates,
            title: texts.title, description: texts.description, ...head?.(context),
            View: views[view].View, data: context.data,
          }},
        }})
      }}
    }}
  }}
  return found
}}
"
    )
}

/// The page of the site that shows all of them. It is written once, and then it is of the user. `design` is how it reaches the exported files.
pub fn print_page(design: &str) -> String {
    format!(
        "\
---
// Every page of the web. onesight wrote this file once, and never changes it.
import '{design}/tokens.css'
import {{ pages }} from '{design}/web'

export const prerender = true
export const getStaticPaths = pages

const {{ View, data, title, description, language, address, alternates }} = Astro.props
const whole = (address: string) => new URL(address, Astro.site ?? Astro.url).href
---

<!doctype html>
<html lang={{language || undefined}}>
  <head>
    <meta charset=\"utf-8\" />
    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />
    <title>{{title}}</title>
    {{description && <meta name=\"description\" content={{description}} />}}
    <link rel=\"canonical\" href={{whole(address)}} />
    {{alternates.length > 1 && alternates.map((other) => <link rel=\"alternate\" hreflang={{other.language}} href={{whole(other.address)}} />)}}
  </head>
  <body>
    <View {{...data}} />
  </body>
</html>
"
    )
}
