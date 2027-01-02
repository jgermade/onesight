use std::io;
use std::path::{Path, PathBuf};

use indexmap::IndexMap;
use onesight_core::apps::state_key;
use onesight_core::content::ProjectContent;
use onesight_core::operations::is_view;
use onesight_core::project::{ComponentSource, ProjectSource, app_file, client_file, file_of};
use onesight_core::validate::{is_component_name, is_view_name};
use onesight_core::views::VIEWS;
use serde_json::Value;

use crate::content::load_content;
use crate::paths::{children, read_optional, resolve};
use crate::settings::{SETTINGS, load_settings};

/// The files of one directory.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Layer {
    pub types: String,
    pub tokens: String,
    /// What the views of an app do. A brand has none.
    pub views: String,
    pub components: IndexMap<String, ComponentSource>,
    /// What each app does, in a design with apps.
    pub apps: IndexMap<String, String>,
}

impl Layer {
    pub fn into_project(self, content: Option<ProjectContent>) -> ProjectSource {
        ProjectSource { types: self.types, tokens: self.tokens, views: self.views, components: self.components, apps: self.apps, content }
    }
}

/// The brand of a project: what it shares with others.
#[derive(Clone, Debug)]
pub struct Brand {
    pub name: String,
    pub directory: PathBuf,
    pub files: Layer,
}

/// A project, and the layers that it is made of.
#[derive(Clone, Debug)]
pub struct Layers {
    /// All together: what is of the project goes over what is of the brand.
    pub project: ProjectSource,
    /// Only what is in its own directory.
    pub own: Layer,
    pub brand: Option<Brand>,
}

/// Marks a directory as a brand, and gives its name.
pub const BRAND: &str = "brand.json";

/// Reads a components directory with its brand. A missing file reads as empty text.
pub fn load_layers(directory: &Path) -> io::Result<Layers> {
    let own = read_layer(directory)?;
    let content = load_content(directory)?.data;
    let mut brand = load_brand(directory)?.0;
    if let Some(Brand { files, .. }) = brand.as_mut().filter(|_| !own.apps.is_empty()) {
        // With apps, the components are of the project, and a brand is only how it looks.
        files.components.clear();
        files.types.clear();
    }
    let all = match &brand {
        None => own.clone(),
        Some(Brand { files, .. }) => {
            let mut components = files.components.clone();
            // Each app has its own screens.
            components.retain(|_, source| !is_view(&source.html));
            components.extend(own.components.clone());
            Layer {
                types: with_layer(&files.types, &own.types),
                tokens: with_layer(&files.tokens, &own.tokens),
                views: own.views.clone(),
                components,
                apps: own.apps.clone(),
            }
        }
    };
    Ok(Layers { project: all.into_project(content), own, brand })
}

pub fn load_project(directory: &Path) -> io::Result<ProjectSource> {
    load_layers(directory).map(|layers| layers.project)
}

/// One text over another one, each in its own lines.
pub fn with_layer(under: &str, over: &str) -> String {
    if under.is_empty() || over.is_empty() { format!("{under}{over}") } else { start_of(under) + over }
}

fn start_of(under: &str) -> String {
    if under.ends_with('\n') || under.is_empty() { under.into() } else { format!("{under}\n") }
}

/// The two texts of `with_layer`, under and over, after a change in one of them, or `None` if both changed.
pub fn split_layers(text: &str, under: &str, over: &str) -> Option<(String, String)> {
    if text == with_layer(under, over) {
        return Some((under.into(), over.into()));
    }
    if let Some(rest) = text.strip_prefix(&start_of(under)) {
        return Some((under.into(), if over.is_empty() { rest.trim_start().into() } else { rest.into() }));
    }
    let rest = text.strip_suffix(over).filter(|_| !over.is_empty())?;
    Some((rest.into(), over.into()))
}

/// The brand that `onesight.json` names, and what is wrong with it.
pub fn load_brand(directory: &Path) -> io::Result<(Option<Brand>, Option<String>)> {
    let loaded = load_settings(directory)?;
    let Some(path) = &loaded.settings.brand else { return Ok((None, None)) };
    let found = match loaded.locate(path) {
        Ok(found) => found,
        Err(problem) => return Ok((None, Some(problem))),
    };
    if found == directory.canonicalize()? {
        return Ok((None, Some(format!("{SETTINGS}: an app cannot be its own brand."))));
    }
    let Some(name) = read_brand_name(&found) else {
        return Ok((None, Some(format!("{SETTINGS}: \"{path}\" has no {BRAND} with a \"name\"."))));
    };
    let files = read_layer(&found)?;
    Ok((Some(Brand { name, directory: found, files }), None))
}

/// The name of a brand, if the directory has one.
pub fn read_brand_name(directory: &Path) -> Option<String> {
    let text = read_optional(&directory.join(BRAND)).ok()??;
    let json: Value = serde_json::from_str(&text).ok()?;
    let name = json.get("name")?.as_str()?.trim();
    (1..=80).contains(&name.chars().count()).then(|| name.into())
}

pub fn read_layer(directory: &Path) -> io::Result<Layer> {
    let read = |path: String| read_optional(&directory.join(path)).map(Option::unwrap_or_default);
    let mut components = IndexMap::new();
    let mut apps = IndexMap::new();
    let source = |name: &str, html: String| -> io::Result<ComponentSource> {
        // Only a view or a state has code.
        let code = if is_view(&html) { read(client_file(name))? } else { String::new() };
        Ok(ComponentSource { html, css: read(file_of(name, "css"))?, fixtures: read(file_of(name, "fixtures.json"))?, code })
    };
    for name in children(directory)?.into_iter().filter(|child| child.is_directory && is_view_name(&child.name)).map(|child| child.name) {
        if let Some(text) = read_optional(&directory.join(app_file(&name)))? {
            for file in children(&directory.join(&name))?.into_iter().filter(|file| file.is_file) {
                let Some(state) = file.name.strip_suffix(".html").filter(|state| is_view_name(state) && *state != name) else { continue };
                let key = state_key(&name, state);
                let html = read(file_of(&key, "html"))?;
                components.insert(key.clone(), source(&key, html)?);
            }
            apps.insert(name.clone(), text);
        }
        let html = read(file_of(&name, "html"))?;
        // Without a hyphen it can be any directory.
        if html.is_empty() || !is_component_name(&name) && !is_view(&html) {
            continue;
        }
        components.insert(name.clone(), source(&name, html)?);
    }
    Ok(Layer { types: read("types.ts".into())?, tokens: read("tokens.css".into())?, views: read(VIEWS.into())?, components, apps })
}

/// Writes generated files, and returns the paths of the ones that changed.
pub fn save_files(directory: &Path, files: &IndexMap<String, String>) -> io::Result<Vec<String>> {
    let mut changed = Vec::new();
    for (file, text) in files {
        let path = directory.join(file);
        if std::fs::read(&path).ok().as_deref() != Some(text.as_bytes()) {
            write(&path, text)?;
            changed.push(file.clone());
        }
    }
    Ok(changed)
}

/// Texts by path, absolute or in a directory. `None` is a file that does not exist.
pub type Texts = IndexMap<PathBuf, Option<String>>;

/// Writes files by their path, absolute or in the directory, and deletes the ones without text.
pub fn write_files<'a>(directory: &Path, files: impl IntoIterator<Item = (&'a PathBuf, Option<&'a str>)>) -> io::Result<()> {
    for (file, text) in files {
        let path = resolve(directory, file);
        match text {
            Some(text) => write(&path, text)?,
            None => match std::fs::remove_file(path) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            },
        }
    }
    Ok(())
}

/// Writes aside and renames, so that nobody reads half a file.
pub fn write(path: &Path, text: &str) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut temporary = path.as_os_str().to_owned();
    temporary.push(format!(".{}.tmp", std::process::id()));
    std::fs::write(&temporary, text)?;
    std::fs::rename(&temporary, path)
}
