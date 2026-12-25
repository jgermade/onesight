//! The code itself is compared with the one of the exporters in TypeScript, in `tests/cores`.
#![allow(clippy::unwrap_used)]

use indexmap::IndexMap;
use onesight_core::model::compile_project;
use onesight_core::project::{ComponentSource, ProjectSource};
use onesight_export::{Target, export};

const HTML: &str = r#"<template component="x-card" props="title?: RichText; size: 'a' | 'b' = 'a'">
  <article class="card"><h2>{title}</h2><slot name="end"></slot></article>
</template>
"#;

fn files(target: Target) -> IndexMap<String, String> {
    let source = ComponentSource { html: HTML.into(), css: ".card { top: 0 }\n".into(), fixtures: r#"{ "default": { "props": {} } }"#.into() };
    let project = ProjectSource { components: IndexMap::from([("x-card".to_owned(), source)]), ..ProjectSource::default() };
    let result = export(target, &compile_project(&project).unwrap()).unwrap();
    assert_eq!(result.warnings, Vec::<String>::new());
    result.files
}

#[test]
fn has_a_file_for_the_component_and_one_for_its_styles() {
    for (target, code) in [(Target::Vue, "vue"), (Target::React, "tsx"), (Target::Svelte, "svelte"), (Target::Astro, "astro")] {
        assert_eq!(files(target).keys().collect::<Vec<_>>(), ["types.ts", "tokens.css", &format!("x-card/x-card.{code}"), "x-card/x-card.css"]);
    }
    assert_eq!(files(Target::Jq79).keys().collect::<Vec<_>>(), ["tokens.css", "x-card/x-card.html"]);
}

#[test]
fn writes_a_text_with_markup_as_each_framework_does() {
    let has = |target, path: &str, code: &str| assert!(files(target)[path].contains(code), "{}", files(target)[path]);
    has(Target::Vue, "x-card/x-card.vue", r#"v-html="title""#);
    has(Target::React, "x-card/x-card.tsx", "dangerouslySetInnerHTML={{ __html: title ?? '' }}");
    has(Target::Svelte, "x-card/x-card.svelte", "{@html title ?? ''}");
    has(Target::Jq79, "x-card/x-card.html", r#":html="title ?? ''""#);
    has(Target::Astro, "x-card/x-card.astro", "set:html={title ?? ''}");
}
