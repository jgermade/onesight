//! Paths and addresses, which people and browsers write in more ways than one.

use std::io;
use std::path::{Component, Path, PathBuf};

use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

/// A path from a directory, without `.` or `..`, whether it exists or not.
pub fn resolve(directory: &Path, path: impl AsRef<Path>) -> PathBuf {
    let mut result = PathBuf::new();
    for part in directory.join(path).components() {
        match part {
            Component::ParentDir => drop(result.pop()),
            Component::CurDir => {}
            other => result.push(other),
        }
    }
    result
}

/// The way from a directory to a path, with `/`. It is empty for the directory itself.
pub fn relative(from: &Path, to: &Path) -> String {
    let (from, to) = (resolve(from, ""), resolve(to, ""));
    let same = from.components().zip(to.components()).take_while(|(a, b)| a == b).count();
    let up = from.components().skip(same).map(|_| "..".to_owned());
    let down = to.components().skip(same).map(|part| part.as_os_str().to_string_lossy().into_owned());
    up.chain(down).collect::<Vec<_>>().join("/")
}

/// The real path of a file, or `None` if it does not exist or is out of the root.
pub fn within(root: &Path, path: &Path) -> Option<PathBuf> {
    path.canonicalize().ok().filter(|found| found.starts_with(root))
}

/// The extension in lower case, with its dot, or nothing.
pub fn extension(path: impl AsRef<Path>) -> String {
    path.as_ref().extension().map(|end| format!(".{}", end.to_string_lossy().to_lowercase())).unwrap_or_default()
}

/// The text of a file, or `None` if there is none.
pub fn read_optional(path: &Path) -> io::Result<Option<String>> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(text_of(bytes))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub fn text_of(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned())
}

/// What is in a directory.
pub struct Child {
    pub name: String,
    pub path: PathBuf,
    pub is_directory: bool,
    pub is_file: bool,
}

/// The children of a directory by name. Links are neither files nor directories.
pub fn children(directory: &Path) -> io::Result<Vec<Child>> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(directory)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let name = entry.file_name().to_string_lossy().into_owned();
        found.push(Child { name, path: entry.path(), is_directory: kind.is_dir(), is_file: kind.is_file() });
    }
    found.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(found)
}

/// Everything in a directory and in the ones under it, without what is hidden or installed.
pub fn descendants(directory: &Path) -> io::Result<Vec<Child>> {
    let mut found = Vec::new();
    for child in children(directory)?.into_iter().filter(|child| !child.name.starts_with('.') && child.name != "node_modules") {
        let inside = if child.is_directory { descendants(&child.path)? } else { Vec::new() };
        found.push(child);
        found.extend(inside);
    }
    Ok(found)
}

/// The text with its `%20`, or `None` if they are not right.
pub fn decode(address: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(address.len());
    let mut rest = address.as_bytes();
    while let [first, after @ ..] = rest {
        if *first == b'%' {
            let digits = after.get(..2).filter(|digits| digits.iter().all(u8::is_ascii_hexdigit))?;
            bytes.push(u8::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()?);
            rest = &after[2..];
        } else {
            bytes.push(*first);
            rest = after;
        }
    }
    String::from_utf8(bytes).ok()
}

/// One part of an address, as `encodeURIComponent` writes it.
pub fn encode(part: &str) -> String {
    let is_kept = |byte: u8| byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte);
    part.bytes().map(|byte| if is_kept(byte) { char::from(byte).to_string() } else { format!("%{byte:02X}") }).collect()
}

/// The address of a path with `/`.
pub fn encode_path(path: &str) -> String {
    path.split('/').map(encode).collect::<Vec<_>>().join("/")
}

/// Without accents, in lower case.
pub fn plain(text: &str) -> String {
    text.nfkd().filter(|c| !is_combining_mark(*c)).collect::<String>().to_lowercase()
}

/// The name of a file for something that people call `name`. It can be empty.
pub fn slug(name: &str, limit: usize) -> String {
    let plain = plain(name);
    let words = plain.split(|c: char| !c.is_ascii_lowercase() && !c.is_ascii_digit()).filter(|word| !word.is_empty());
    let mut slug = words.collect::<Vec<_>>().join("-");
    slug.truncate(limit);
    slug
}

/// The name of a directory for something that people call `name`.
pub fn folder_for(name: &str) -> String {
    slug(name, 60)
}
