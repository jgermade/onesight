use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

use crate::paths::{decode, descendants, encode_path, extension, relative, slug, within};
use crate::site::{BRAND_FILES, Site};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SiteImage {
    /// Its address in the site.
    pub url: String,
    pub bytes: u64,
}

/// The images that a page can show.
const KINDS: [&str; 7] = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg"];
const MAX_IMAGES: usize = 2000;

/// Whether a file starts as the ones of its kind.
fn is_kind(kind: &str, content: &[u8]) -> bool {
    static SVG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^\u{FEFF}?\s*(?:<\?xml[^>]*>\s*)?(?:<!--(?s:.*?)-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s/>]").expect("the pattern is written here")
    });
    let has = |text: &[u8], at: usize| content.get(at..at + text.len()) == Some(text);
    match kind {
        ".png" => has(b"\x89PNG", 0),
        ".jpg" | ".jpeg" => has(b"\xff\xd8\xff", 0),
        ".gif" => has(b"GIF8", 0),
        ".webp" => has(b"RIFF", 0) && has(b"WEBP", 8),
        ".avif" => has(b"ftyp", 4),
        ".svg" => SVG.is_match(&String::from_utf8_lossy(&content[..content.len().min(4096)])),
        _ => false,
    }
}

/// The images in a public directory.
pub fn list_images(base: Option<&Path>) -> io::Result<Vec<SiteImage>> {
    let Some(base) = base else { return Ok(Vec::new()) };
    let mut found: Vec<PathBuf> =
        descendants(base)?.into_iter().filter(|child| child.is_file && KINDS.contains(&extension(&child.name).as_str())).map(|child| child.path).collect();
    found.sort();
    found.truncate(MAX_IMAGES);
    found.into_iter().map(|path| Ok(SiteImage { url: address_of(base, &path), bytes: path.metadata()?.len() })).collect()
}

/// The images of the brand, which are in its `images` directory.
pub fn list_brand_images(site: &Site) -> io::Result<Vec<SiteImage>> {
    let Some(images) = site.brand.as_ref().map(|brand| brand.directory.join("images")).filter(|images| images.exists()) else { return Ok(Vec::new()) };
    let found = list_images(Some(&images))?;
    Ok(found.into_iter().map(|image| SiteImage { url: format!("{BRAND_FILES}/images{}", image.url), ..image }).collect())
}

/// Why an image was not saved.
#[derive(Debug)]
pub enum ImageError {
    Refused(String),
    Io(io::Error),
}

impl From<io::Error> for ImageError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

fn refuse<T>(message: impl Into<String>) -> Result<T, ImageError> {
    Err(ImageError::Refused(message.into()))
}

pub fn save_brand_image(site: &Site, name: &str, content: &[u8]) -> Result<String, ImageError> {
    let Some(brand) = &site.brand else { return refuse("This project has no brand yet.") };
    save_image(Some(&brand.directory), name, None, content).map(|url| format!("{BRAND_FILES}{url}"))
}

/// Saves an image in the public directory, in the folder of another one or in `images`. It never
/// replaces a file: a different one with the same name gets another name.
pub fn save_image(base: Option<&Path>, name: &str, near: Option<&str>, content: &[u8]) -> Result<String, ImageError> {
    let Some(base) = base else { return refuse("Set \"public\" in onesight.json to add images.") };
    let given = extension(name);
    // Some files say that they are another kind, and the browsers show them anyway.
    let kind = if is_kind(&given, content) { Some(given.as_str()) } else { KINDS.into_iter().find(|kind| is_kind(kind, content)) };
    let Some(kind) = kind else { return refuse(format!("\"{name}\" is not an image that a page can show.")) };
    let stem = Some(slug(name.rsplit_once('.').filter(|_| !given.is_empty()).map_or(name, |(stem, _)| stem), 80))
        .filter(|stem| !stem.is_empty())
        .unwrap_or_else(|| "image".into());
    let folder = folder_of(base, near)?;
    let mut number = 1;
    loop {
        let suffix = if number == 1 { String::new() } else { format!("-{number}") };
        let path = folder.join(format!("{stem}{suffix}{kind}"));
        match std::fs::File::create_new(&path) {
            Ok(mut file) => {
                file.write_all(content)?;
                return Ok(address_of(base, &path));
            }
            Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(error.into()),
            Err(_) if std::fs::read(&path).is_ok_and(|old| old == content) => return Ok(address_of(base, &path)),
            Err(_) => number += 1,
        }
    }
}

fn folder_of(base: &Path, near: Option<&str>) -> Result<PathBuf, ImageError> {
    let is_plain = |part: &String| !part.is_empty() && !part.starts_with('.') && !part.contains(['/', '\\', '\0']);
    if let Some((folder, _)) = near.and_then(|near| near.strip_prefix('/')?.rsplit_once('/')) {
        let parts: Option<Vec<String>> = folder.split('/').map(|part| decode(part).filter(is_plain)).collect();
        if let Some(found) = parts.and_then(|parts| within(base, &base.join(parts.join("/")))) {
            return Ok(found);
        }
    }
    let path = base.join("images");
    std::fs::create_dir_all(&path)?;
    within(base, &path).map_or_else(|| refuse("The \"images\" directory is outside the public one."), Ok)
}

fn address_of(base: &Path, path: &Path) -> String {
    format!("/{}", encode_path(&relative(base, path)))
}
