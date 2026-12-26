//! A whole web in Astro, with a page for each view and language. On top of the components there are the addresses,
//! the data of each view and the list of pages, which the site takes to `getStaticPaths`.

use indexmap::{IndexMap, IndexSet};
use onesight_core::diagnostics::FormatError;
use onesight_core::json::quote;
use onesight_core::model::{CompiledProject, pascal_case};
use onesight_core::project::ProjectSource;

use crate::pages::{CodeTypes, Page, add_data, add_types, code_of, languages_of, needs_pages, pages_of, print_languages, print_view_params, warn_of_examples};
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
    let pages = pages_of(project);
    result.files.insert("addresses.ts".into(), print_addresses(project, &pages, &languages, options));
    result.files.insert("web.ts".into(), print_web(&pages));
    add_data(&mut result, source, &pages, &languages, &[]);
    let alternates = "/** The same page in every language. */ alternates: Alternate[]";
    let types = CodeTypes {
        from: "addresses",
        imports: "address, Alternate, Language",
        shared_imports: "address, Alternate, Language, View",
        context: &format!("address: typeof address; {alternates}"),
        shared_context: &format!("view: View; address: typeof address; {alternates}"),
    };
    add_types(&mut result, &pages, &types, |_, _| {
        "/** Which pages there are, when its address has params. */\nexport type Pages = (web: Pick<Context, 'language' | 'address'>) => Params[] | Promise<Params[]>\n".into()
    });
    warn_of_examples(&mut result, source, &pages, options.with_code);
    for page in pages.iter().filter(|page| !options.with_code.contains(&page.model.name)) {
        let name = &page.model.name;
        if let Some(param) = needs_pages(project, page) {
            result
                .warnings
                .push(format!("{name}: its address needs {{{param}}}, so it has no page until \"pages\" in {name}/{name}.code.ts says which ones there are."));
        }
    }
    for page in &pages {
        let lost: Vec<String> = page.model.events.keys().filter(|event| !page.settings.on.contains_key(*event)).map(|event| format!("\"{event}\"")).collect();
        if !lost.is_empty() {
            result.warnings.push(format!(
                "{}: nothing in the design says what {} does. A script of the site can hear it, as \"onesight:<event>\".",
                page.model.name,
                lost.join(", ")
            ));
        }
    }
    Ok(result)
}

fn print_addresses(project: &CompiledProject, pages: &[Page], languages: &[String], options: WebOptions) -> String {
    let path = |view: &str, language: &String| {
        let own = project.views.address(view, code_of(language));
        let has_prefix = !language.is_empty() && (options.prefix_first || Some(language) != languages.first());
        let prefix = if has_prefix { format!("/{language}") } else { String::new() };
        let whole = format!("{prefix}{}", own.trim_end_matches('/'));
        if options.end_slash || whole.is_empty() { format!("{whole}/") } else { whole }
    };
    let mut paths = String::new();
    for Page { model, .. } in pages {
        let own: IndexMap<&String, String> = languages.iter().map(|language| (language, path(&model.name, language))).collect();
        let own: Vec<String> = own.iter().map(|(language, path)| format!("{}: {}", quote(language), quote(path))).collect();
        paths += &format!("  {}: {{ {} }},\n", quote(&model.name), own.join(", "));
    }
    let prefixed: Vec<String> = languages.iter().skip(usize::from(!options.prefix_first)).filter(|code| !code.is_empty()).map(|code| quote(code)).collect();
    format!(
        "\
// Generated from views.json. Do not edit.

{}
/** What each view takes from its address. */
{}export interface Alternate {{ language: Language; address: string; isCurrent: boolean }}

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

/** The same page in every language. */
export const alternatesOf = (view: View, language: Language, params: Readonly<Record<string, unknown>> = {{}}): Alternate[] =>
  languages.map((other) => ({{ language: other, address: address(view, other, params as never), isCurrent: other === language }}))

/** What a link to the page where it is has, so that it can look different. */
export const currentIn = ({{ pathname }}: URL, link: string): 'page' | undefined =>
  link.replace(/\\/?(\\?.*)?$/, '') === pathname.replace(/\\/$/, '') ? 'page' : undefined

/** The same without slashes around, as the routes of Astro have it. */
export function routeOf(view: View, language: Language, params: Readonly<Record<string, unknown>>): string | undefined {{
  return paths[view][language].replace(/\\{{(\\w+)\\}}/g, (_, name: string) => String(params[name])).replace(/^\\/|\\/$/g, '') || undefined
}}

/** Whether the address of a view has params. */
export const hasParams = (view: View): boolean => paths[view][languages[0]].includes('{{')
",
        print_languages(languages),
        print_view_params(pages),
        prefixed.join(", ")
    )
}

fn print_web(pages: &[Page]) -> String {
    let mut imports = String::new();
    let mut all = String::new();
    for page in pages {
        let name = &page.model.name;
        let title = pascal_case(name);
        imports += &format!("import {title}Data from './{name}/{name}.data'\nimport {title}View from './{name}/{name}.astro'\n");
        all += &format!("  {}: {{ View: {title}View, data: {title}Data, props: {} }},\n", quote(name), page.print_prop_names());
    }
    format!(
        "\
// Generated from views.json. Do not edit.
import {{ address, alternatesOf, hasParams, languages, routeOf, type Alternate, type Language, type View, type ViewParams }} from './addresses'
{imports}
type Params = Record<string, unknown>
type Data = Record<string, unknown>
interface Words {{ title?: string | undefined; description?: string | undefined }}
interface Context {{ language: Language; params: Params; data: Data; address: typeof address; alternates: Alternate[] }}
/** What the code of a view may have: see the types next to it. */
interface Code {{
  pages?: (web: Pick<Context, 'language' | 'address'>) => Params[] | Promise<Params[]>
  load?: (page: Context) => Data | Promise<Data>
  head?: (page: Context) => Words
}}
const code = import.meta.glob<Code>('./*/*.code.ts', {{ eager: true }})
/** What several views need, such as the ones of a header. */
const shared = import.meta.glob<{{ load?: (page: Omit<Context, 'params' | 'data'> & {{ view: View }}) => Data | Promise<Data> }}>('./shared.code.ts', {{ eager: true }})['./shared.code.ts']
const views = {{
{all}}}

export interface Page extends Words {{
  view: View
  language: Language
  address: string
  /** The same page in every language. */
  alternates: Alternate[]
  /** The component of the page, which takes the data. */
  View: (typeof views)[View]['View']
  data: any
}}

/** One page. For the ones of the user that show a view, such as `404.astro`: `await page('not-found', 'en')`. */
export async function page<V extends View>(view: V, language: Language, params: Partial<ViewParams[V]> = {{}}): Promise<Page> {{
  const {{ load, head }} = code[`./${{view}}/${{view}}.code.ts`] ?? {{}}
  const texts = views[view].data[language]!
  const alternates = alternatesOf(view, language, params)
  const given = await shared?.load?.({{ view, language, address, alternates }}) ?? {{}}
  const needed = Object.fromEntries(Object.entries(given).filter(([name]) => views[view].props.includes(name)))
  const context: Context = {{ language, params, data: {{ ...texts.props, ...needed, ...params }}, address, alternates }}
  if (load) context.data = {{ ...context.data, ...await load(context) }}
  return {{
    view, language, address: address(view, language, params as never), alternates,
    title: texts.title, description: texts.description, ...head?.(context),
    View: views[view].View, data: context.data,
  }}
}}

/** Every page of the web, for `getStaticPaths` of a page `[...path].astro`. */
export async function pages(): Promise<{{ params: {{ path: string | undefined }}; props: Page }}[]> {{
  const found: {{ params: {{ path: string | undefined }}; props: Page }}[] = []
  for (const view of Object.keys(views) as View[]) {{
    const {{ pages }} = code[`./${{view}}/${{view}}.code.ts`] ?? {{}}
    for (const language of languages) {{
      for (const params of pages ? await pages({{ language, address }}) : hasParams(view) ? [] : [{{}}]) {{
        found.push({{ params: {{ path: routeOf(view, language, params) }}, props: await page(view, language, params) }})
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
