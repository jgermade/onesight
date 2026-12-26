//! The addresses of the views, in each language: how they are written and, in an application, which view one of them is.

use indexmap::IndexMap;
use onesight_core::json::quote;
use onesight_core::model::CompiledProject;
use onesight_core::types::Type;

use crate::pages::{Page, code_of, print_languages, print_view_params};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AddressKind {
    Web,
    /// A web whose pages are made when somebody asks for them.
    Server,
    Application,
    Router,
}

#[derive(Clone, Copy, Debug)]
pub struct AddressOptions {
    pub prefix_first: bool,
    pub end_slash: bool,
    pub kind: AddressKind,
}

const WEB: &str = include_str!("addresses/web.ts");
const VIEW_AT: &str = include_str!("addresses/view-at.ts");

/// What reads an address, with the types of the params of each view.
fn print_view_at(pages: &[Page]) -> String {
    let kind = |kind: &Type| match kind {
        Type::Number => "'number'".to_owned(),
        Type::Boolean => "'boolean'".to_owned(),
        Type::Union { values } => format!("[{}]", values.iter().map(|value| quote(value)).collect::<Vec<_>>().join(", ")),
        _ => "'text'".to_owned(),
    };
    let mut all = String::new();
    for page in pages {
        let params = page.model.props.iter().filter(|prop| page.is_param(&prop.name));
        let own: Vec<String> =
            params.map(|prop| format!("{}: {{ kind: {}, isOptional: {} }}", prop.name, kind(&prop.kind), prop.optional || prop.default.is_some())).collect();
        all += &if own.is_empty() {
            format!("  {}: {{}},\n", quote(&page.model.name))
        } else {
            format!("  {}: {{ {} }},\n", quote(&page.model.name), own.join(", "))
        };
    }
    VIEW_AT.replace("__KINDS__", &all)
}

pub fn print_addresses(project: &CompiledProject, pages: &[Page], languages: &[String], options: AddressOptions) -> String {
    let path = |view: &str, language: &String| {
        let own = project.views.address(view, code_of(language));
        let has_prefix = !language.is_empty() && (options.prefix_first || Some(language) != languages.first());
        let prefix = if has_prefix { format!("/{language}") } else { String::new() };
        let whole = format!("{prefix}{}", own.trim_end_matches('/'));
        if options.end_slash || whole.is_empty() { format!("{whole}/") } else { whole }
    };
    let (mut paths, mut routes) = (String::new(), String::new());
    for Page { model, .. } in pages {
        let own: IndexMap<&String, String> = languages.iter().map(|language| (language, path(&model.name, language))).collect();
        for (language, path) in &own {
            let name = if language.is_empty() { model.name.clone() } else { format!("{} {language}", model.name) };
            routes += &format!(
                "  {{ name: {}, path: {}, view: {}, language: {} }},\n",
                quote(&name),
                quote(&path.replace('{', ":").replace('}', "")),
                quote(&model.name),
                quote(language)
            );
        }
        let own: Vec<String> = own.iter().map(|(language, path)| format!("{}: {}", quote(language), quote(path))).collect();
        paths += &format!("  {}: {{ {} }},\n", quote(&model.name), own.join(", "));
    }
    let prefixed: Vec<String> = languages.iter().skip(usize::from(!options.prefix_first)).filter(|code| !code.is_empty()).map(|code| quote(code)).collect();
    // A router puts its own base before each address.
    let base = if options.kind == AddressKind::Router { "''" } else { "import.meta.env.BASE_URL.replace(/\\/$/, '')" };
    let more = match options.kind {
        AddressKind::Web => WEB.to_owned(),
        AddressKind::Server => format!("{WEB}{}", print_view_at(pages)),
        AddressKind::Application => print_view_at(pages),
        AddressKind::Router => {
            if pages.iter().any(|page| page.model.name == "not-found") {
                routes += "  { name: 'not-found anywhere', path: '/:rest(.*)*', view: 'not-found', language: '' },\n";
            }
            format!("{}\n/** For the routes of a router. */\nexport const routePaths = [\n{routes}] as const\n", print_view_at(pages))
        }
    };
    format!(
        "\
// Generated from views.json. Do not edit.

{}
/** What each view takes from its address. */
{}export interface Alternate {{ language: Language; address: string; isCurrent: boolean }}

const paths: Record<View, Record<Language, string>> = {{
{paths}}}
export const views = Object.keys(paths) as View[]
const base = {base}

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

",
        print_languages(languages),
        print_view_params(pages)
    ) + &more.replace("__PREFIXED__", &prefixed.join(", "))
}
