//! Puts the built editor in the program, so that it is one file. Without it, the program still
//! compiles, and says what is missing.

use std::fmt::Write;
use std::path::{Path, PathBuf};
use std::{env, fs, io};

fn main() -> io::Result<()> {
    let packages = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages");
    let editor = packages.join("editor/dist");
    println!("cargo::rerun-if-changed={}", editor.display());
    let mut files = Vec::new();
    collect(&editor, &mut files);
    files.sort();
    let mut code = String::from("pub static EDITOR: &[(&str, &[u8])] = &[\n");
    for file in files {
        let address = file.strip_prefix(&editor).unwrap_or(&file).to_string_lossy().replace('\\', "/");
        let _ = writeln!(code, "    ({:?}, include_bytes!({file:?})),", format!("/{address}"));
    }
    code.push_str("];\n");
    for (name, file) in [("PAGE", "page.js"), ("CHECK", "check-page.js")] {
        let path = packages.join("render/dist").join(file);
        println!("cargo::rerun-if-changed={}", path.display());
        let text = if path.exists() { format!("include_str!({path:?})") } else { "\"\"".into() };
        let _ = writeln!(code, "pub static {name}: &str = {text};");
    }
    fs::write(PathBuf::from(env::var_os("OUT_DIR").unwrap_or_default()).join("assets.rs"), code)
}

fn collect(directory: &Path, files: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(directory).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() { collect(&path, files) } else { files.push(path) }
    }
}
