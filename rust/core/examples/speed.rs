//! Time to validate and to compile a components directory: `cargo run --release --example speed -- <dir>`.

use std::time::Instant;

use onesight_core::model::compile_project;
use onesight_core::project::{ComponentSource, ProjectSource};
use onesight_core::validate::validate_project;

fn main() {
    let directory = std::env::args().nth(1).unwrap_or("../examples".into());
    let read = |path: String| std::fs::read_to_string(format!("{directory}/{path}")).unwrap_or_default();
    let mut project = ProjectSource { types: read("types.ts".into()), tokens: read("tokens.css".into()), ..ProjectSource::default() };
    for entry in std::fs::read_dir(&directory).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let html = read(format!("{name}/{name}.html"));
        if !html.is_empty() {
            let source = ComponentSource { html, css: read(format!("{name}/{name}.css")), fixtures: read(format!("{name}/{name}.fixtures.json")) };
            project.components.insert(name, source);
        }
    }
    let time = |action: &dyn Fn()| {
        let start = Instant::now();
        (0..100).for_each(|_| action());
        start.elapsed() / 100
    };
    println!("{} components", project.components.len());
    println!("validate: {:?}", time(&|| drop(validate_project(&project))));
    println!("compile:  {:?}", time(&|| drop(compile_project(&project))));
}
