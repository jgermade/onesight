//! The code of the components, in the directories that the site reads.

use std::io;
use std::path::{Path, PathBuf};

use indexmap::{IndexMap, IndexSet};
use onesight_core::apps::{places_of, published};
use onesight_core::diagnostics::FormatError;
use onesight_core::model::{CompiledProject, compile_project};
use onesight_core::project::{ProjectSource, client_file};
use onesight_core::validate::is_view_name;
use onesight_export::application::{self, ApplicationOptions, Router};
use onesight_export::pages::{SHARED_CODE, UNFINISHED};
use onesight_export::web::{self, WebOptions};
use onesight_export::{ExportResult, Target, export};

use crate::files::{load_layers, save_files};
use crate::fonts::{FONT_SHEET, font_sheet};
use crate::paths::{children, relative, resolve, within};
use crate::settings::{ExportSettings, Render, RouterKind, SETTINGS, Shape, load_settings};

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
    let (source, project) = match compile_export(&layers.project, loaded.settings.app.as_deref()) {
        Ok(compiled) => compiled,
        Err(errors) => return Ok(Exported { errors, ..Exported::default() }),
    };
    let mut result = Exported::default();
    let fonts = font_sheet(directory, &loaded.settings.fonts)?;
    for (target, settings) in &loaded.settings.export {
        let Some(path) = &settings.to else {
            // Only to say what there is to know.
            match code_of(*target, settings, &project, &source, &IndexSet::new()) {
                Err(error) => result.problems.push(error.to_string()),
                Ok(mut code) => {
                    if let Some(fonts) = &fonts {
                        fonts.add_to(&mut code, None);
                    }
                    result.targets.insert(*target, code.warnings);
                }
            }
            continue;
        };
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
        let with_code = views_with_code(&project, |file| std::fs::read_to_string(output.join(file)).ok());
        let code = code_of(*target, settings, &project, &source, &with_code);
        match code {
            Err(error) => result.problems.push(error.to_string()),
            Ok(mut code) => {
                if let Some(fonts) = &fonts {
                    fonts.add_to(&mut code, std::fs::read(output.join(FONT_SHEET)).ok().as_deref());
                }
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

/// The app that is exported: the one that the settings say, or the only one that no other has inside.
pub fn exported_app<'a>(source: &'a ProjectSource, app: Option<&str>) -> Option<&'a str> {
    if let Some(app) = app {
        return source.apps.get_key_value(app).map(|(name, _)| name.as_str());
    }
    if let [app] = free_apps(source).as_slice() { Some(app) } else { None }
}

fn free_apps(source: &ProjectSource) -> Vec<&str> {
    let places = places_of(source);
    source.apps.keys().filter(|name| !places.iter().any(|place| place.app == **name)).map(String::as_str).collect()
}

/// The app that is exported, as views and components, which is what the exporters know. A design without apps stays as it is.
pub fn design_to_export(source: &ProjectSource, app: Option<&str>) -> Result<ProjectSource, String> {
    if source.apps.is_empty() {
        return Ok(source.clone());
    }
    let free = free_apps(source);
    match (app, free.as_slice()) {
        (Some(app), _) => published(source, app),
        (None, [app]) => published(source, app),
        (None, _) => Err(format!("{SETTINGS}: it has several apps, so it needs to say which one is exported, in \"app\": {}.", free.join(", "))),
    }
}

/// What the exporters need of a design, or why there is none.
pub fn compile_export(source: &ProjectSource, app: Option<&str>) -> Result<(ProjectSource, CompiledProject), Vec<String>> {
    let compile = |source: &ProjectSource| {
        compile_project(source).map_err(|found| found.into_iter().map(|error| format!("{}: {}", error.file, error.diagnostic.message)).collect::<Vec<_>>())
    };
    if source.apps.is_empty() {
        return compile(source).map(|project| (source.clone(), project));
    }
    // With the names of its files, which are not the ones that the exporters see.
    compile(source)?;
    let source = design_to_export(source, app).map_err(|problem| vec![problem])?;
    let project = compile(&source)?;
    Ok((source, project))
}

pub const PAGE: &str = "[...path].astro";

/// The code of a target, in the shape that the settings say. Nothing is written.
pub fn code_of(
    target: Target,
    settings: &ExportSettings,
    project: &CompiledProject,
    source: &ProjectSource,
    with_code: &IndexSet<String>,
) -> Result<ExportResult, FormatError> {
    let (prefix_first, end_slash) = (settings.prefix_first, settings.end_slash);
    let mut result = match settings.shape {
        Shape::Components => export(target, project),
        Shape::Application => {
            let router = match settings.router {
                None => Router::None,
                Some(RouterKind::History) => Router::History,
                Some(RouterKind::VueRouter) => Router::VueRouter,
            };
            application::export(project, source, ApplicationOptions { target, router, prefix_first, end_slash, with_code })
        }
        Shape::Web => web::export(project, source, WebOptions { prefix_first, end_slash, is_server: settings.render == Render::Server, with_code }),
    }?;
    if settings.shape != Shape::Web {
        let written = source.components.iter().filter(|(_, component)| !component.code.is_empty());
        result.warnings.extend(written.map(|(name, _)| format!("{name}: its code, {name}.client.ts, is only for a web, so it does not go with this.")));
    }
    Ok(result)
}

/// The files that say which types the code of a view has, as a web of Astro gets them. None if the design has errors.
pub fn types_of(directory: &Path, view: &str) -> io::Result<IndexMap<String, String>> {
    let settings = load_settings(directory)?.settings;
    let Ok((source, project)) = compile_export(&load_layers(directory)?.project, settings.app.as_deref()) else { return Ok(IndexMap::new()) };
    let view = view.rsplit('/').next().unwrap_or(view);
    let settings = settings.export.get(&Target::Astro).filter(|settings| settings.shape == Shape::Web).cloned();
    let settings = settings.map_or_else(|| serde_json::from_value(serde_json::json!({ "as": "web" })).map_err(io::Error::other), Ok)?;
    let Ok(code) = code_of(Target::Astro, &settings, &project, &source, &IndexSet::new()) else { return Ok(IndexMap::new()) };
    let own = format!("{view}/{view}.types.ts");
    Ok(code.files.into_iter().filter(|(name, _)| *name == own || matches!(name.as_str(), "types.ts" | "addresses.ts")).collect())
}

/// The views whose code the user wrote, in the directory of the export that `read` knows.
pub fn views_with_code(project: &CompiledProject, read: impl Fn(&str) -> Option<String>) -> IndexSet<String> {
    let is_done = |file: String| read(&file).is_some_and(|text| !text.contains(UNFINISHED));
    let has_code = |name: &String| is_done(format!("{name}/{name}.code.ts"));
    let shared = is_done(SHARED_CODE.into()).then(|| SHARED_CODE.to_owned());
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
    let now = std::fs::read(&page).ok().map(|content| String::from_utf8_lossy(&content).into_owned());
    match page_after(now.as_deref(), &design, is_server) {
        Ok(Some(text)) => std::fs::write(&page, text)?,
        Ok(None) => return Ok(Ok(PageState::Known)),
        Err(warning) => return Ok(Ok(PageState::Other(warning))),
    }
    Ok(Ok(PageState::Written(page)))
}

/// The page to write for a design that is at `design` from it, `None` if the user has their own, or a warning if that one is for
/// pages that are made at another moment.
pub fn page_after(now: Option<&str>, design: &str, is_server: bool) -> Result<Option<String>, String> {
    let design = if design.starts_with('.') { design.to_owned() } else { format!("./{design}") };
    let Some(now) = now.filter(|now| *now != web::print_page(&design, !is_server)) else { return Ok(Some(web::print_page(&design, is_server))) };
    let has = |word: &str| now.contains(word);
    let (is_other, wanted) = if is_server { (has("getStaticPaths") && !has("pageAt"), "pageAt(Astro)") } else { (has("pageAt"), "getStaticPaths = pages") };
    let moment = if is_server { "when the site is built" } else { "in a server" };
    if is_other { Err(format!("{PAGE} is yours, and it is for pages made {moment}. It needs \"{wanted}\", of web.ts.")) } else { Ok(None) }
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
pub fn is_own(content: &[u8]) -> bool {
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
        if !entry.is_directory || !is_view_name(&entry.name) {
            continue;
        }
        let is_there = project.components.contains_key(&entry.name);
        for file in children(&entry.path)? {
            // A view can stay without its code.
            let is_gone = !is_there || format!("{}/{}", entry.name, file.name) == client_file(&entry.name) && !files.contains_key(&client_file(&entry.name));
            if is_gone && file.is_file && is_of(&std::fs::read(&file.path)?, &entry.name) {
                std::fs::remove_file(&file.path)?;
                removed.push(file.path);
            }
        }
        // It may have something else, and then it stays.
        let _ = std::fs::remove_dir(&entry.path);
    }
    Ok(removed)
}

/// Whether a file was exported for a component.
pub fn is_of(content: &[u8], component: &str) -> bool {
    starts_with(content, &format!("Generated from {component}."))
}

/// Whether a file has a mark in its first lines.
pub fn starts_with(content: &[u8], mark: &str) -> bool {
    String::from_utf8_lossy(&content[..content.len().min(200)]).contains(mark)
}
