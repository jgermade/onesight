//! The code of the components, in the directories that the site reads.

use std::io;
use std::path::{Path, PathBuf};

use indexmap::{IndexMap, IndexSet};
use onesight_core::model::{CompiledProject, compile_project};
use onesight_core::validate::is_view_name;
use onesight_export::application::{self, ApplicationOptions, Router};
use onesight_export::pages::{SHARED_CODE, UNFINISHED};
use onesight_export::web::{self, WebOptions};
use onesight_export::{Target, export};

use crate::files::{load_layers, save_files};
use crate::paths::{children, relative, resolve, within};
use crate::settings::{Render, RouterKind, SETTINGS, Shape, load_settings};

#[derive(Clone, Debug, Default)]
pub struct Exported {
    /// The files that changed.
    pub changed: Vec<PathBuf>,
    pub warnings: Vec<String>,
    /// What is wrong with the directories to write to.
    pub problems: Vec<String>,
    /// Errors of the project or of its settings, which stop the export.
    pub errors: Vec<String>,
    /// The warnings and the problems of each target.
    pub targets: IndexMap<Target, Vec<String>>,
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
    for (target, settings) in &loaded.settings.export {
        let path = &settings.to;
        let output = resolve(directory, path);
        let mut problem = problem_with(&output, directory, &loaded.root)?;
        if let (None, Some(brand)) = (&problem, &layers.brand) {
            problem = problem_with(&output, &brand.directory, &loaded.root)?;
        }
        if let Some(problem) = problem {
            let problem = format!("{SETTINGS}: \"{path}\" {problem}.");
            result.targets.insert(*target, vec![problem.clone()]);
            result.problems.push(problem);
            continue;
        }
        let code = match settings.shape {
            Shape::Components => export(*target, &project),
            Shape::Application => {
                let router = match settings.router {
                    None => Router::None,
                    Some(RouterKind::History) => Router::History,
                    Some(RouterKind::VueRouter) => Router::VueRouter,
                };
                let with_code = views_with_code(&output, &project);
                let (prefix_first, end_slash) = (settings.prefix_first, settings.end_slash);
                application::export(&project, &layers.project, ApplicationOptions { target: *target, router, prefix_first, end_slash, with_code: &with_code })
            }
            Shape::Web => {
                let with_code = views_with_code(&output, &project);
                let options = WebOptions {
                    prefix_first: settings.prefix_first,
                    end_slash: settings.end_slash,
                    is_server: settings.render == Render::Server,
                    with_code: &with_code,
                };
                web::export(&project, &layers.project, options)
            }
        };
        match code {
            Err(error) => result.problems.push(error.to_string()),
            Ok(code) => {
                result.changed.extend(save_files(&output, &code.files)?.into_iter().map(|file| output.join(file)));
                result.changed.extend(remove_gone(&output, &project, &code.files)?);
                result.targets.insert(*target, code.warnings.clone());
                result.warnings.extend(code.warnings);
                if let Some(pages) = &settings.pages {
                    match write_page(&resolve(directory, pages), &output, directory, &loaded.root, settings.render == Render::Server)? {
                        Ok(PageState::Written(page)) => result.changed.push(page),
                        Ok(PageState::Known) => {}
                        Ok(PageState::Other(warning)) => {
                            result.targets.entry(*target).or_default().push(warning.clone());
                            result.warnings.push(warning);
                        }
                        Err(problem) => result.problems.push(format!("{SETTINGS}: \"{pages}\" {problem}.")),
                    }
                }
            }
        }
    }
    Ok(result)
}

const PAGE: &str = "[...path].astro";

fn views_with_code(output: &Path, project: &CompiledProject) -> IndexSet<String> {
    let is_done = |file: PathBuf| std::fs::read_to_string(file).is_ok_and(|text| !text.contains(UNFINISHED));
    let has_code = |name: &String| is_done(output.join(name).join(format!("{name}.code.ts")));
    let shared = is_done(output.join(SHARED_CODE)).then(|| SHARED_CODE.to_owned());
    project.components.values().filter(|model| model.is_view).map(|model| model.name.clone()).filter(has_code).chain(shared).collect()
}

enum PageState {
    Written(PathBuf),
    Known,
    /// It is of the user, and it is for pages that are made at another moment.
    Other(String),
}

/// Writes the page that shows all the views if there is none, or if it is still as it was written for the other way of making them.
fn write_page(pages: &Path, output: &Path, directory: &Path, root: &Path, is_server: bool) -> io::Result<Result<PageState, String>> {
    if let Some(problem) = problem_with(pages, directory, root)? {
        return Ok(Err(problem));
    }
    let page = pages.join(PAGE);
    std::fs::create_dir_all(pages)?;
    let design = relative(&pages.canonicalize()?, &output.canonicalize()?);
    let design = if design.starts_with('.') { design } else { format!("./{design}") };
    let now = std::fs::read(&page).ok().map(|content| String::from_utf8_lossy(&content).into_owned());
    if let Some(now) = now.filter(|now| *now != web::print_page(&design, !is_server)) {
        let has = |word: &str| now.contains(word);
        let (is_other, wanted) = if is_server { (has("getStaticPaths") && !has("pageAt"), "pageAt(Astro)") } else { (has("pageAt"), "getStaticPaths = pages") };
        let warning = format!(
            "{PAGE} is yours, and it is for pages made {}. It needs \"{wanted}\", of web.ts.",
            if is_server { "when the site is built" } else { "in a server" }
        );
        return Ok(Ok(if is_other { PageState::Other(warning) } else { PageState::Known }));
    }
    std::fs::write(&page, web::print_page(&design, is_server))?;
    Ok(Ok(PageState::Written(page)))
}

pub fn problem_with(output: &Path, directory: &Path, root: &Path) -> io::Result<Option<String>> {
    let existing = output.ancestors().find(|path| path.exists()).unwrap_or(output);
    let Some(real) = within(root, existing) else { return Ok(Some(format!("is outside {}", root.display()))) };
    // Exported files among the components would be read as components.
    let target = resolve(&real, output.strip_prefix(existing).unwrap_or(output));
    let source = directory.canonicalize()?;
    let is_shared = target == root || source.starts_with(&target) || target.starts_with(&source);
    Ok(is_shared.then(|| "needs a directory of its own".into()))
}

/// Whether a file next to the components is of onesight, and not of the user.
fn is_own(content: &[u8]) -> bool {
    starts_with(content, "Generated from views.json.") || starts_with(content, "Generated by onesight.")
}

/// Deletes what was exported for components that are no longer there, or for another shape, and nothing else.
fn remove_gone(output: &Path, project: &CompiledProject, files: &IndexMap<String, String>) -> io::Result<Vec<PathBuf>> {
    let mut removed = Vec::new();
    for entry in children(output)? {
        if entry.is_file && !files.contains_key(&entry.name) && is_own(&std::fs::read(&entry.path)?) {
            std::fs::remove_file(&entry.path)?;
            removed.push(entry.path);
            continue;
        }
        if !entry.is_directory || !is_view_name(&entry.name) || project.components.contains_key(&entry.name) {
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
