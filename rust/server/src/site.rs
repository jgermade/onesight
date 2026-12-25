//! The site that the components are for, so that they are shown as they will look there.

use std::borrow::Cow;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use indexmap::{IndexMap, IndexSet};
use onesight_core::css::{CssFile, CssReader, bundle_css};
use regex::Regex;
use serde::Serialize;

use crate::content::load_content;
use crate::files::{Brand, load_brand, read_brand_name, read_layer};
use crate::packages::find_style;
use crate::paths::{children, decode, encode_path, extension, read_optional, relative, resolve, within};
use crate::settings::load_settings;
use crate::values::Sources;

#[derive(Clone, Debug, Default)]
pub struct Site {
    /// Its global styles in one text. They are never exported.
    pub styles: String,
    /// Pixels around the component, or `None` for the usual space.
    pub margin: Option<u32>,
    pub problems: Vec<String>,
    /// Directory that the site serves at "/".
    pub public_directory: Option<PathBuf>,
    /// The style files that belong to the site, and not to a package.
    pub sources: Sources,
    /// Files that the styles use, by the address given to them.
    pub files: IndexMap<String, PathBuf>,
    /// Directories with styles and texts that the user may edit.
    pub watched: IndexSet<PathBuf>,
    /// What the project shares with others.
    pub brand: Option<Brand>,
    /// Nothing outside this directory is read.
    pub root: PathBuf,
}

/// What the browser needs to show a component.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteView<'a> {
    styles: &'a str,
    margin: Option<u32>,
    problems: Vec<&'a str>,
    /// Whether there is a place for its images.
    has_images: bool,
}

/// A file as a browser gets it.
#[derive(Clone, Debug)]
pub struct Asset {
    pub content: Cow<'static, [u8]>,
    pub kind: &'static str,
}

/// Files that a design can show. No HTML and no scripts: the editor would run them.
fn kind_of(extension: &str) -> Option<&'static str> {
    Some(match extension {
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".webp" => "image/webp",
        ".avif" => "image/avif",
        ".gif" => "image/gif",
        ".ico" => "image/x-icon",
        ".woff2" => "font/woff2",
        ".woff" => "font/woff",
        ".ttf" => "font/ttf",
        ".otf" => "font/otf",
        ".mp4" => "video/mp4",
        ".webm" => "video/webm",
        ".mp3" => "audio/mpeg",
        _ => return None,
    })
}

const FILES: &str = "/@files/";
/// Before the address of an image of the brand, from its directory.
pub const BRAND_FILES: &str = "/@brand";

/// Reads `onesight.json` and what it names. What is wrong in it goes to `problems`.
pub fn load_site(directory: &Path) -> io::Result<Site> {
    let mut loaded = load_settings(directory)?;
    let content = load_content(directory)?;
    let (named, brand_problem) = load_brand(directory)?;
    // The images of a brand have the same address in its own editor.
    let brand = match (named, read_brand_name(directory)) {
        (None, Some(name)) => Some(Brand { name, directory: directory.canonicalize()?, files: read_layer(directory)? }),
        (named, _) => named,
    };
    let mut site = Site { root: loaded.root.clone(), margin: loaded.settings.margin, watched: content.watched, ..Site::default() };
    site.problems.append(&mut loaded.problems);
    site.problems.extend(content.problems);
    site.problems.extend(brand_problem);
    if let Some(brand) = &brand {
        site.watched.insert(brand.directory.clone());
        site.watched.extend(children(&brand.directory)?.into_iter().filter(|child| child.is_directory).map(|child| child.path));
    }
    site.brand = brand;

    let mut texts = Vec::new();
    for style in &loaded.settings.styles {
        site.watched.extend(resolve(directory, style).parent().map(Path::to_path_buf));
        match loaded.locate(style) {
            Err(problem) => site.problems.push(problem),
            Ok(path) => {
                let css = std::fs::read_to_string(&path)?;
                let file = CssFile { path: relative(&site.root, &path), css: css.clone() };
                if is_own(&path) {
                    site.sources.insert(path, css);
                }
                texts.push(bundle_css(&file, &mut site));
            }
        }
    }
    site.styles = texts.join("\n");
    if let Some(public) = &loaded.settings.public {
        match loaded.locate(public) {
            Ok(path) => site.public_directory = Some(path),
            Err(problem) => site.problems.push(problem),
        }
    }
    let root = site.root.clone();
    site.watched.retain(|path| path.starts_with(&root));
    Ok(site)
}

/// Whether a file is not of a package.
fn is_own(path: &Path) -> bool {
    !path.components().any(|part| part.as_os_str() == "node_modules")
}

impl CssReader for Site {
    fn open(&mut self, address: &str, from: &str) -> Option<CssFile> {
        let found = within(&self.root, &find_style(address, &self.root.join(from))?)?;
        let css = read_optional(&found).ok()??;
        if is_own(&found) {
            self.watched.extend(found.parent().map(Path::to_path_buf));
            self.sources.insert(found.clone(), css.clone());
        }
        Some(CssFile { path: relative(&self.root, &found), css })
    }

    fn address(&mut self, address: &str, from: &str) -> String {
        let end = address.find(['?', '#']).unwrap_or(address.len());
        let (path, rest) = address.split_at(end);
        let beside = resolve(&self.root, from).parent().map(Path::to_path_buf).unwrap_or_default();
        let file = relative(&self.root, &resolve(&beside, decode(path).as_deref().unwrap_or(path)));
        let url = format!("{FILES}{}", encode_path(&file));
        self.files.insert(url.clone(), self.root.join(file));
        url + rest
    }

    fn problem(&mut self, message: String) {
        self.problems.push(message);
    }
}

impl Site {
    /// With other problems, that are not of the site.
    pub fn view<'a>(&'a self, others: &'a [String]) -> SiteView<'a> {
        SiteView {
            styles: &self.styles,
            margin: self.margin,
            problems: self.problems.iter().chain(others).map(String::as_str).collect(),
            has_images: self.public_directory.is_some(),
        }
    }

    /// The file at an address, as the site would serve it.
    pub fn read_file(&self, pathname: &str) -> Option<Asset> {
        static HIDDEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?:^|[/\\])\.|\x00").expect("the pattern is written here"));
        let end = extension(pathname);
        let kind = kind_of(&end)?;
        let path = match self.files.get(pathname) {
            Some(path) => path.clone(),
            None => {
                let name = decode(pathname).unwrap_or_else(|| pathname.into());
                if HIDDEN.is_match(&name) {
                    return None;
                }
                match name.strip_prefix(BRAND_FILES).filter(|rest| rest.starts_with('/')) {
                    Some(rest) => self.brand.as_ref()?.directory.join(rest.trim_start_matches('/')),
                    None => self.public_directory.as_ref()?.join(name.trim_start_matches('/')),
                }
            }
        };
        let found = within(&self.root, &path).filter(|found| extension(found) == end)?;
        std::fs::read(found).ok().map(|content| Asset { content: content.into(), kind })
    }
}
