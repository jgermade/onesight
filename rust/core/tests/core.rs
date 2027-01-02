//! What only Rust can check. The behavior is in `packages/core/test`.
#![allow(clippy::unwrap_used)]

use indexmap::IndexMap;
use onesight_core::diagnostics::Span;
use onesight_core::model::compile_project;
use onesight_core::operations::{Operation, apply_operations, set_style};
use onesight_core::parser::parse;
use onesight_core::project::{ComponentSource, ProjectSource, apply_edits, invert_edits};
use onesight_core::serializer::serialize;
use onesight_core::stylesheet::Stylesheet;

fn examples() -> ProjectSource {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../examples");
    let read = |path: String| std::fs::read_to_string(format!("{root}/{path}")).unwrap_or_default();
    let names = std::fs::read_dir(root).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap());
    let sources = names.map(|name| {
        let source = ComponentSource {
            html: read(format!("{name}/{name}.html")),
            css: read(format!("{name}/{name}.css")),
            fixtures: read(format!("{name}/{name}.fixtures.json")),
            ..ComponentSource::default()
        };
        (name, source)
    });
    let components: IndexMap<_, _> = sources.filter(|(_, source)| !source.html.is_empty()).collect();
    ProjectSource { types: read("types.ts".into()), tokens: read("tokens.css".into()), views: String::new(), apps: IndexMap::new(), components, content: None }
}

#[test]
fn keeps_every_byte_of_the_examples() {
    let project = examples();
    assert_eq!(project.components.len(), 5);
    for source in project.components.values() {
        assert_eq!(serialize(&parse(&source.html).unwrap()), source.html);
        assert_eq!(Stylesheet::parse(&source.css).unwrap().to_string(), source.css);
    }
    assert_eq!(compile_project(&project).unwrap().components.len(), 5);
}

#[test]
fn counts_positions_as_javascript() {
    let nodes = parse("é😀<p></p>").unwrap();
    assert_eq!(nodes[1].span(), Some(Span { start: 3, end: 6 }));
    assert_eq!(parse("😀{").unwrap_err().0.span, Some(Span { start: 2, end: 3 }));
}

#[test]
fn undoes_an_operation() {
    let project = examples();
    let operation: Operation = serde_json::from_str(r#"{ "op": "setText", "node": [0], "text": "😀" }"#).unwrap();
    let name = project.components.keys().next().unwrap();
    // The root of some example has elements inside, and then there is nothing to undo.
    let remove: Operation = serde_json::from_str(r#"{ "op": "remove", "node": [0] }"#).unwrap();
    let result = apply_operations(&project, name, &[operation]).or_else(|_| apply_operations(&project, name, &[remove])).unwrap();
    assert_ne!(result.project, project);
    assert_eq!(apply_edits(&result.project, &invert_edits(&result.edits)).unwrap(), project);
}

#[test]
fn does_not_exhaust_the_stack() {
    assert_eq!(parse(&"<p>".repeat(100_000)).unwrap_err().0.code, "too-deep");
    assert!(Stylesheet::parse(&"a{".repeat(100_000)).is_err());
    assert!(Stylesheet::parse(&"@a{".repeat(100_000)).is_err());
    assert!(onesight_core::css::check_css(&format!("{}{{}}", ":is(".repeat(100_000))).is_err());
}

#[test]
fn writes_new_rules_in_the_style_of_the_file() {
    let declarations = IndexMap::from([("gap".to_owned(), Some("1px".to_owned()))]);
    let set = |css: &str, media| set_style(css, ".a", media, &declarations).unwrap();
    assert_eq!(set("", None), ".a {\n  gap: 1px;\n}\n");
    assert_eq!(set(".a {\n\tcolor:red\n}\n", None), ".a {\n\tcolor:red;\n\tgap:1px\n}\n");
    assert_eq!(set(".a { top: 0 }\n", Some("(width < 600px)")), ".a { top: 0 }\n@media (width < 600px) {\n  .a {\n    gap: 1px;\n  }\n}\n");
}

fn chart_problem(chart: &str, css: &str) -> Option<String> {
    let types = "export interface Sale {\n  id: string\n  amount: number\n  tax?: number\n  web: number\n}\n";
    let html = format!(
        "<template component=\"a-b\" props=\"sales: Sale[]; plain: number[]; share: number; name: string; top?: number\"><div>{chart}</div></template>"
    );
    let source = ComponentSource {
        html,
        css: css.into(),
        fixtures: r#"{ "default": { "props": { "sales": [], "plain": [], "share": 1, "name": "a" } } }"#.into(),
        ..ComponentSource::default()
    };
    let project = ProjectSource {
        types: types.into(),
        tokens: String::new(),
        views: String::new(),
        apps: IndexMap::new(),
        components: [("a-b".to_owned(), source)].into(),
        content: None,
    };
    let problems = compile_project(&project).err().unwrap_or_default();
    problems.into_iter().map(|problem| problem.diagnostic.message).next()
}

#[test]
fn knows_what_a_chart_can_draw() {
    for chart in [
        r#"<chart kind="line" values="{plain}"></chart>"#,
        r#"<chart class="a" kind="bars" values="{sales}" of="amount" min="-1.5" max="{top}"></chart>"#,
        r#"<chart kind="ring" values="{share}" max="100"></chart>"#,
        r#"<chart kind="bars" values="{sales}" of="amount web" stacked labels="id" ticks="4"></chart>"#,
        r#"<chart kind="line" values="{plain}" ticks="4"></chart>"#,
    ] {
        assert_eq!(chart_problem(chart, ""), None, "{chart}");
    }
    for (chart, problem) in [
        (r#"<chart values="{plain}"></chart>"#, "needs a \"kind\""),
        (r#"<chart kind="pie" values="{plain}"></chart>"#, "line, area, bars or ring"),
        (r#"<chart kind="line"></chart>"#, "needs its \"values\""),
        (r#"<chart kind="line" values="1 2"></chart>"#, "a list of the data"),
        (r#"<chart kind="line" values="{sales}"></chart>"#, "Say with \"of\""),
        (r#"<chart kind="line" values="{sales}" of="total"></chart>"#, "have no \"total\""),
        (r#"<chart kind="line" values="{sales}" of="id"></chart>"#, "shows numbers"),
        (r#"<chart kind="line" values="{sales}" of="tax"></chart>"#, "can be missing"),
        (r#"<chart kind="line" values="{plain}" of="x"></chart>"#, "have no \"x\""),
        (r#"<chart kind="ring" values="{share}" of="x"></chart>"#, "needs a list"),
        (r#"<chart kind="line" values="{name}"></chart>"#, "shows numbers"),
        (r#"<chart kind="ring" values="{plain}" min="1"></chart>"#, "always starts at 0"),
        (r#"<chart kind="line" values="{plain}" max="a"></chart>"#, "must be a number"),
        (r#"<chart kind="line" values="{sales}" of="amount total"></chart>"#, "have no \"total\""),
        (r#"<chart kind="line" values="{sales}" of="web web"></chart>"#, "twice"),
        (r#"<chart kind="line" values="{sales}" of="web amount" stacked></chart>"#, "Only bars and areas"),
        (r#"<chart kind="bars" values="{sales}" of="web amount" stacked="false"></chart>"#, "written alone"),
        (r#"<chart kind="ring" values="{sales}" of="web amount"></chart>"#, "one series"),
        (r#"<chart kind="ring" values="{sales}" of="web" labels="id"></chart>"#, "no axis"),
        (r#"<chart kind="line" values="{sales}" of="web" labels="tax"></chart>"#, "always there"),
        (r#"<chart kind="line" values="{plain}" labels="month"></chart>"#, "have no \"month\""),
        (r#"<chart kind="line" values="{plain}" ticks="0"></chart>"#, "from 1 to 20"),
        (r#"<chart kind="line" values="{plain}">x</chart>"#, "has no content"),
        (r#"<chart kind="line" values="{plain}" style="x"></chart>"#, "component CSS"),
    ] {
        let found = chart_problem(chart, "").unwrap_or_default();
        assert!(found.contains(problem), "{chart}: {found}");
    }
    assert!(chart_problem("", "div chart { color: red }").unwrap().contains("is an <svg>"));
}

#[test]
fn the_code_of_a_view_follows_its_name_and_can_be_undone() {
    let code = "import type { Handlers } from './ask-us.types'\n// ask-us stays, and https://acme.com/ask-us.types too\n";
    let source = ComponentSource { html: "<template view=\"ask-us\"><p>a</p></template>\n".into(), code: code.into(), ..ComponentSource::default() };
    let renamed = onesight_core::rename::rename_component_in(&source, "ask-us", "contact");
    assert_eq!(renamed.code, code.replacen("ask-us", "contact", 1));

    let with = ProjectSource { components: IndexMap::from([("ask-us".into(), source.clone())]), ..ProjectSource::default() };
    let without =
        ProjectSource { components: IndexMap::from([("ask-us".into(), ComponentSource { code: String::new(), ..source })]), ..ProjectSource::default() };
    let edits = onesight_core::project::diff_projects(&without, &with);
    assert_eq!(apply_edits(&without, &edits).as_ref(), Ok(&with));
    assert_eq!(apply_edits(&with, &invert_edits(&edits)).as_ref(), Ok(&without));
}
