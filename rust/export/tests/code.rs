//! The code of a project is the one saved in `expected`. The exporters in TypeScript, which came
//! first, wrote it: `project.json` has the examples and components where frameworks disagree, and
//! `pieces.json` one component at a time with random pieces.
//! After a change on purpose, `UPDATE=1 cargo test -p onesight-export` writes it again: read the difference.
#![allow(clippy::unwrap_used)]

use std::path::{Path, PathBuf};
use std::{env, fs};

use indexmap::IndexMap;
use onesight_core::model::{CompiledProject, compile_project};
use onesight_core::project::{ComponentSource, ProjectSource};
use onesight_export::{ExportResult, Target, export};
use serde::{Deserialize, Serialize};

const TARGETS: [(&str, Target); 5] =
    [("vue", Target::Vue), ("react", Target::React), ("svelte", Target::Svelte), ("jq79", Target::Jq79), ("astro", Target::Astro)];

#[derive(Serialize, Deserialize)]
struct Pieces {
    types: String,
    leaf: ComponentSource,
    pieces: Vec<Piece>,
}

#[derive(Serialize, Deserialize)]
struct Piece {
    component: String,
    html: String,
    css: String,
    code: IndexMap<String, Code>,
}

#[derive(Serialize, Deserialize, PartialEq, Debug)]
struct Code {
    files: IndexMap<String, String>,
    warnings: Vec<String>,
}

fn expected() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/expected")
}

fn is_update() -> bool {
    env::var_os("UPDATE").is_some()
}

fn project() -> ProjectSource {
    serde_json::from_str(&fs::read_to_string(expected().join("project.json")).unwrap()).unwrap()
}

fn code(target: Target, project: &CompiledProject) -> ExportResult {
    export(target, project).unwrap()
}

fn files_in(directory: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for entry in fs::read_dir(directory).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() { files.extend(files_in(&path)) } else { files.push(path) }
    }
    files
}

#[test]
fn is_the_saved_one() {
    let project = compile_project(&project()).unwrap();
    for (name, target) in TARGETS {
        let directory = expected().join(name);
        let ExportResult { mut files, warnings } = code(target, &project);
        files.insert("warnings.txt".into(), warnings.iter().map(|warning| format!("{warning}\n")).collect());
        if is_update() {
            fs::remove_dir_all(&directory).unwrap();
        }
        for (path, text) in &files {
            let path = directory.join(path);
            if is_update() {
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(&path, text).unwrap();
            }
            assert_eq!(text, &fs::read_to_string(&path).unwrap_or_default(), "{}", path.display());
        }
        assert_eq!(files_in(&directory).len(), files.len(), "{name} has other files");
    }
}

#[test]
fn is_the_saved_one_with_pieces_that_frameworks_read_in_their_own_way() {
    let path = expected().join("pieces.json");
    let mut saved: Pieces = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    for (index, piece) in saved.pieces.iter_mut().enumerate() {
        let mut source = project();
        source.types.push_str(&saved.types);
        source.components.insert("z-leaf".into(), saved.leaf.clone());
        let component = &mut source.components[&piece.component];
        component.html.clone_from(&piece.html);
        component.css.clone_from(&piece.css);
        let project = compile_project(&source).unwrap();
        for (name, target) in TARGETS {
            let ExportResult { mut files, mut warnings } = code(target, &project);
            files.retain(|path, _| path.starts_with(&format!("{}/", piece.component)));
            warnings.retain(|warning| warning.starts_with(&format!("{}:", piece.component)));
            let found = Code { files, warnings };
            if is_update() {
                piece.code.insert(name.into(), found);
            } else {
                assert_eq!(found, piece.code[name], "piece {index} in {name}");
            }
        }
    }
    if is_update() {
        fs::write(path, serde_json::to_string_pretty(&saved).unwrap() + "\n").unwrap();
    }
}
