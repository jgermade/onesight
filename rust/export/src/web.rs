//! A whole web in Astro, with a page for each view and language. On top of the components there are the addresses,
//! the data of each view and the list of pages, which the site takes to `getStaticPaths`.

use indexmap::IndexSet;
use onesight_core::diagnostics::FormatError;
use onesight_core::json::quote;
use onesight_core::model::{CompiledProject, pascal_case};
use onesight_core::project::ProjectSource;

use crate::addresses::{AddressKind, AddressOptions, print_addresses};
use crate::pages::{CodeTypes, Page, add_data, add_types, languages_of, needs_pages, pages_of, warn_of_examples};
use crate::{ExportResult, astro};

#[derive(Clone, Copy, Debug)]
pub struct WebOptions<'a> {
    /// The first language has its code in the address too: `/es/equipo` and not `/equipo`.
    pub prefix_first: bool,
    /// `/team/`, as Astro serves the directories that it makes, and not `/team`.
    pub end_slash: bool,
    /// Its pages are made when somebody asks for them, and not when the site is built.
    pub is_server: bool,
    /// The views with code of the user.
    pub with_code: &'a IndexSet<String>,
}

/// The files of the components, and the ones that make a web of the views.
pub fn export(project: &CompiledProject, source: &ProjectSource, options: WebOptions) -> Result<ExportResult, FormatError> {
    let mut result = astro::export(project, true)?;
    let languages = languages_of(source);
    let pages = pages_of(project);
    result.files.insert(
        "addresses.ts".into(),
        print_addresses(
            project,
            &pages,
            &languages,
            AddressOptions {
                prefix_first: options.prefix_first,
                end_slash: options.end_slash,
                kind: if options.is_server { AddressKind::Server } else { AddressKind::Web },
            },
        ),
    );
    result.files.insert("web.ts".into(), print_web(&pages, options.is_server));
    add_data(&mut result, source, &pages, &languages, &[]);
    let mut alternates = "/** The same page in every language. */ alternates: Alternate[]".to_owned();
    if options.is_server {
        alternates +=
            "; /** What the browser asked. */ request: Request; /** What only Astro has, such as `cookies` and `locals`. */ astro: import('astro').AstroGlobal";
    }
    let types = CodeTypes {
        from: "addresses",
        imports: "address, Alternate, Language",
        shared_imports: "address, Alternate, Language, View",
        context: &format!("address: typeof address; {alternates}"),
        shared_context: &format!("view: View; address: typeof address; {alternates}"),
    };
    add_types(&mut result, &pages, &types, |_, _| {
        if options.is_server {
            return String::new();
        }
        "/** Which pages there are, when its address has params. */\nexport type Pages = (web: Pick<Context, 'language' | 'address'>) => Params[] | Promise<Params[]>\n".into()
    });
    warn_of_examples(&mut result, source, &pages, options.with_code);
    for page in pages.iter().filter(|page| !options.with_code.contains(&page.model.name)) {
        let name = &page.model.name;
        if let Some(param) = needs_pages(project, page).filter(|_| !options.is_server) {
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

fn print_web(pages: &[Page], is_server: bool) -> String {
    let mut imports = String::new();
    let mut all = String::new();
    for page in pages {
        let name = &page.model.name;
        let title = pascal_case(name);
        imports += &format!("import {title}Data from './{name}/{name}.data'\nimport {title}View from './{name}/{name}.astro'\n");
        all += &format!("  {}: {{ View: {title}View, data: {title}Data, props: {} }},\n", quote(name), page.print_prop_names());
    }
    let given = if is_server { ", astro: AstroGlobal" } else { " = {}" };
    let addresses = if is_server {
        "import type { AstroGlobal } from 'astro'\nimport { address, alternatesOf, languageOf, viewAt, type Alternate, type Language, type View, type ViewParams } from './addresses'\n"
    } else {
        "import { address, alternatesOf, hasParams, languages, routeOf, type Alternate, type Language, type View, type ViewParams } from './addresses'\n"
    };
    let of = |server: &'static str, build: &'static str| if is_server { server } else { build };
    include_str!("web/web.ts")
        .replace("__EVERY__", of(include_str!("web/page-at.ts"), include_str!("web/pages.ts")))
        .replace("__ADDRESSES__", addresses)
        .replace("__MORE__", of("; request: Request; astro: AstroGlobal", ""))
        .replace("__PAGES__", of("", "  pages?: (web: Pick<Context, 'language' | 'address'>) => Params[] | Promise<Params[]>\n"))
        .replace("__GIVEN__", given)
        .replace("__OWN__", of(", request: astro.request, astro", ""))
        .replace("__EXAMPLE__", of(", {}, Astro", ""))
        .replace("__IMPORTS__", &imports)
        .replace("__VIEWS__", &all)
}

/// The page of the site that shows all of them. It is written once, and then it is of the user. `design` is how it reaches the exported files.
pub fn print_page(design: &str, is_server: bool) -> String {
    let (named, start) = if is_server {
        (
            "pageAt",
            "export const prerender = false

const found = await pageAt(Astro)
if (found instanceof Response) return found
const { View, data, title, description, language, address, alternates } = found",
        )
    } else {
        (
            "pages",
            "export const prerender = true
export const getStaticPaths = pages

const { View, data, title, description, language, address, alternates } = Astro.props",
        )
    };
    format!(
        "\
---
// Every page of the web. onesight wrote this file once, and never changes it.
import '{design}/tokens.css'
import {{ {named} }} from '{design}/web'

{start}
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
