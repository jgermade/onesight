//! What only Rust can check. The behavior is in `packages/core/test`, which both cores pass.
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
        };
        (name, source)
    });
    let components: IndexMap<_, _> = sources.filter(|(_, source)| !source.html.is_empty()).collect();
    ProjectSource { types: read("types.ts".into()), tokens: read("tokens.css".into()), components, content: None }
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
