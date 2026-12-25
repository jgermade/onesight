//! The code of the components, in the directories that the site reads.

use std::io;
use std::path::{Path, PathBuf};

use onesight_core::model::{CompiledProject, compile_project};
use onesight_core::validate::is_component_name;
use onesight_export::export;

use crate::files::{load_layers, save_files};
use crate::paths::{children, resolve, within};
use crate::settings::{SETTINGS, load_settings};

#[derive(Clone, Debug, Default)]
pub struct Exported {
    /// The files that changed.
    pub changed: Vec<PathBuf>,
    pub warnings: Vec<String>,
    /// What is wrong with the directories to write to.
    pub problems: Vec<String>,
    /// Errors of the project or of its settings, which stop the export.
    pub errors: Vec<String>,
}

/// Writes the code of every component where `onesight.json` says. With errors in the project
/// nothing is written: the site keeps the last version that worked.
pub fn export_to_site(directory: &Path) -> io::Result<Exported> {
    let loaded = load_settings(directory)?;
    if loaded.settings.export.is_empty() {
        return Ok(Exported { errors: loaded.problems, ..Exported::default() });
    }
    let layers = load_layers(directory)?;
    let project = match compile_project(&layers.project) {
        Ok(project) => project,
        Err(found) => {
            let errors = found.into_iter().map(|error| format!("{}: {}", error.file, error.diagnostic.message)).collect();
            return Ok(Exported { errors, ..Exported::default() });
        }
    };
    let mut result = Exported::default();
    for (target, path) in &loaded.settings.export {
        let output = resolve(directory, path);
        let mut problem = problem_with(&output, directory, &loaded.root)?;
        if let (None, Some(brand)) = (&problem, &layers.brand) {
            problem = problem_with(&output, &brand.directory, &loaded.root)?;
        }
        if let Some(problem) = problem {
            result.problems.push(format!("{SETTINGS}: \"{path}\" {problem}."));
            continue;
        }
        match export(*target, &project) {
            Err(error) => result.problems.push(error.to_string()),
            Ok(code) => {
                result.changed.extend(save_files(&output, &code.files)?.into_iter().map(|file| output.join(file)));
                result.changed.extend(remove_gone(&output, &project)?);
                result.warnings.extend(code.warnings);
            }
        }
    }
    Ok(result)
}

fn problem_with(output: &Path, directory: &Path, root: &Path) -> io::Result<Option<String>> {
    let existing = output.ancestors().find(|path| path.exists()).unwrap_or(output);
    let Some(real) = within(root, existing) else { return Ok(Some(format!("is outside {}", root.display()))) };
    // Exported files among the components would be read as components.
    let target = resolve(&real, output.strip_prefix(existing).unwrap_or(output));
    let source = directory.canonicalize()?;
    let is_shared = target == root || source.starts_with(&target) || target.starts_with(&source);
    Ok(is_shared.then(|| "needs a directory of its own".into()))
}

/// Deletes what was exported for components that are no longer there, and nothing else.
fn remove_gone(output: &Path, project: &CompiledProject) -> io::Result<Vec<PathBuf>> {
    let mut removed = Vec::new();
    for entry in children(output)? {
        if !entry.is_directory || !is_component_name(&entry.name) || project.components.contains_key(&entry.name) {
            continue;
        }
        for file in children(&entry.path)? {
            if file.is_file && starts_with(&std::fs::read(&file.path)?, &format!("Generated from {}.", entry.name)) {
                std::fs::remove_file(&file.path)?;
                removed.push(file.path);
            }
        }
        // It may have something else.
        let _ = std::fs::remove_dir(&entry.path);
    }
    Ok(removed)
}

/// Whether a file has a mark in its first lines.
pub fn starts_with(content: &[u8], mark: &str) -> bool {
    String::from_utf8_lossy(&content[..content.len().min(200)]).contains(mark)
}
