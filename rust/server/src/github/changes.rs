//! The code of a design in a repository, as a pull request.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};

use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use indexmap::IndexMap;
use onesight_core::model::CompiledProject;
use onesight_core::project::{ProjectSource, client_file};
use onesight_core::validate::is_view_name;
use onesight_export::Target;
use ring::digest::{SHA1_FOR_LEGACY_USE_ONLY, digest};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{Client, Failure, failure, is_branch};
use crate::exports::{PAGE, code_of, compile_export, is_of, is_own, page_after, views_with_code};
use crate::files::load_layers;
use crate::fonts::{FONT_SHEET, FontSheet, font_sheet};
use crate::integration::first_code;
use crate::paths::{decode, descendants, encode_path, relative, resolve};
use crate::settings::{ExportSettings, Render, Shape, load_settings};
use crate::site::{BRAND_FILES, is_shown, load_site};
use crate::zip::zip_of;

type Result<T> = std::result::Result<T, Failure>;

/// Where a design goes in a repository. What goes is in its `onesight.json`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Place {
    pub repository: String,
    /// The one that the pull requests are for.
    pub branch: String,
    /// Which of its exports. If it is not there any more, the first one.
    pub target: Target,
    /// The directory of the code. This and the others are from the root of the repository.
    pub to: String,
    /// The pages of the site, for a web.
    pub pages: Option<String>,
    /// The directory that the site serves at `/`, for the images.
    pub public: String,
}

impl Place {
    /// What is wrong with it, before asking GitHub.
    pub fn check(&self) -> std::result::Result<(), String> {
        for path in [Some(&self.to), self.pages.as_ref(), Some(&self.public)].into_iter().flatten() {
            if !is_inside(path) {
                return Err(format!("\"{path}\" has to be a directory of the repository, as in src/design."));
            }
        }
        // The images and the pages are of the user too: nothing is deleted there.
        if self.public == self.to || self.pages.as_ref() == Some(&self.to) {
            return Err(format!("\"{}\" needs to be only for the code.", self.to));
        }
        Ok(())
    }

    /// Where everything is in a site that is not known.
    fn usual(target: Target) -> Self {
        Self { repository: String::new(), branch: String::new(), target, to: "src/design".into(), pages: Some("src/pages".into()), public: "public".into() }
    }
}

/// A directory of the repository. The ones with a dot are for other things, such as what GitHub runs.
fn is_inside(path: &str) -> bool {
    path.len() <= 200
        && path.split('/').all(|part| !part.is_empty() && !part.starts_with('.') && !part.contains(['\\', '\0']) && !part.chars().any(char::is_control))
}

/// A design as it was when it was read.
pub struct Design {
    source: ProjectSource,
    project: CompiledProject,
    /// The files that the site serves, by their path from its directory. The ones of the brand are in `@brand`, which is their address.
    files: Vec<(String, PathBuf)>,
    exports: IndexMap<Target, ExportSettings>,
    fonts: Option<FontSheet>,
    directory: PathBuf,
}

impl Design {
    /// An export of the design, or the first one if there is none of that target.
    pub fn export(&self, target: Target) -> std::result::Result<(Target, &ExportSettings), String> {
        let found = self.exports.get_key_value(&target).or_else(|| self.exports.first());
        found.map(|(target, settings)| (*target, settings)).ok_or_else(|| "Choose first what the design becomes, in Export.".into())
    }

    /// The start of the code of a view. `None` if it has none.
    pub fn first_code(&self, target: Target, view: Option<&str>) -> Option<(String, String)> {
        first_code(&self.project, &self.source, self.exports.get(&target)?, view)
    }

    /// Everything that a site needs of an export, as a file for each address. With the code of the user, if it is here.
    pub fn archive(&self, target: Target) -> std::result::Result<Vec<u8>, String> {
        let (target, settings) = self.export(target)?;
        let place = Place::usual(target);
        let output = settings.to.as_ref().map(|to| resolve(&self.directory, to));
        let read = |name: &str| output.as_ref().and_then(|output| std::fs::read_to_string(output.join(name)).ok());
        let mut whole = whole_of(self, &place, target, settings, read, &Now::default()).map_err(|failure| failure.message)?;
        for name in views_with_code(&self.project, read) {
            let name = if name.contains('.') { name } else { format!("{name}/{name}.code.ts") };
            whole.files.extend(read(&name).map(|text| (format!("{}/{name}", place.to), text.into_bytes())));
        }
        whole.files.sort_keys();
        Ok(zip_of(&whole.files))
    }
}

/// With errors in the design, it says them.
pub fn read_design(directory: &Path) -> io::Result<std::result::Result<Design, String>> {
    let settings = load_settings(directory)?.settings;
    let (source, project) = match compile_export(&load_layers(directory)?.project, settings.app.as_deref()) {
        Ok(compiled) => compiled,
        Err(found) => return Ok(Err(format!("The design has errors. {}", found.first().map_or("", String::as_str)))),
    };
    let mut files = Vec::new();
    let site = load_site(directory)?;
    let brand = site.brand.map(|brand| brand.directory.join("images")).filter(|images| images.is_dir());
    for (base, address) in [(site.public_directory, String::new()), (brand, format!("{}/images/", BRAND_FILES.trim_start_matches('/')))] {
        let Some(base) = base else { continue };
        let found = descendants(&base)?.into_iter().filter(|file| file.is_file && is_shown(&file.name));
        files.extend(found.map(|file| (format!("{address}{}", relative(&base, &file.path)), file.path)));
    }
    let fonts = font_sheet(directory, &settings.fonts)?;
    Ok(Ok(Design { source, project, files, exports: settings.export, fonts, directory: directory.into() }))
}

/// A branch of a repository, with the hash of each file.
struct Branch<'a> {
    client: &'a Client,
    repository: &'a str,
    commit: String,
    tree: String,
    files: HashMap<String, String>,
}

impl<'a> Branch<'a> {
    fn read(client: &'a Client, repository: &'a str, name: &str) -> Result<Self> {
        let found = client.find(&format!("/repos/{repository}/git/ref/heads/{name}"))?;
        let commit = text(&found.ok_or_else(|| failure(format!("{repository} has no branch \"{name}\".")))?["object"]["sha"])?;
        let tree = text(&client.get(&format!("/repos/{repository}/git/commits/{commit}"))?["tree"]["sha"])?;
        let all = client.get(&format!("/repos/{repository}/git/trees/{tree}?recursive=1"))?;
        if all["truncated"] == true {
            return Err(failure("The repository has too many files for 1sight."));
        }
        let files = all["tree"].as_array().into_iter().flatten().filter(|file| file["type"] == "blob");
        let files = files.filter_map(|file| Some((file["path"].as_str()?.into(), file["sha"].as_str()?.into()))).collect();
        Ok(Self { client, repository, commit, tree, files })
    }

    fn content(&self, path: &str) -> Result<Option<Vec<u8>>> {
        let Some(hash) = self.files.get(path) else { return Ok(None) };
        let blob = self.client.get(&format!("/repos/{}/git/blobs/{hash}", self.repository))?;
        let content: String = blob["content"].as_str().unwrap_or_default().split_whitespace().collect();
        BASE64_STANDARD.decode(content).map(Some).map_err(|_| failure(format!("{path} could not be read.")))
    }

    fn text(&self, path: &str) -> Result<Option<String>> {
        Ok(self.content(path)?.map(|content| String::from_utf8_lossy(&content).into_owned()))
    }
}

fn text(value: &Value) -> Result<String> {
    value.as_str().map(String::from).ok_or_else(|| failure("GitHub did not answer as it says."))
}

/// How git calls a file with this content.
fn hash_of(content: &[u8]) -> String {
    let mut whole = format!("blob {}\0", content.len()).into_bytes();
    whole.extend_from_slice(content);
    hex::encode(digest(&SHA1_FOR_LEGACY_USE_ONLY, &whole))
}

#[derive(Default)]
struct Changes {
    /// `None` deletes the file.
    files: IndexMap<String, Option<Vec<u8>>>,
    warnings: Vec<String>,
}

/// What an export writes in a site, by its path from the root.
struct Whole {
    files: IndexMap<String, Vec<u8>>,
    warnings: Vec<String>,
}

/// What a site has where 1sight writes a file that can be of the user.
#[derive(Default)]
struct Now {
    /// The page of the views.
    page: Option<String>,
    fonts: Option<Vec<u8>>,
}

/// `read` gives the code that the user wrote, by its path from the one of the export.
fn whole_of(design: &Design, place: &Place, target: Target, settings: &ExportSettings, read: impl Fn(&str) -> Option<String>, now: &Now) -> Result<Whole> {
    let with_code = views_with_code(&design.project, read);
    let mut code = code_of(target, settings, &design.project, &design.source, &with_code).map_err(|error| failure(error.to_string()))?;
    if let Some(fonts) = &design.fonts {
        fonts.add_to(&mut code, now.fonts.as_deref());
    }
    let (mut files, mut warnings): (IndexMap<String, Vec<u8>>, _) = (IndexMap::new(), code.warnings);
    for (name, path) in &design.files {
        let is_used =
            |text: &String| [format!("/{name}"), format!("/{}", encode_path(name).replace("%40", "@"))].iter().any(|address| text.contains(address.as_str()));
        if code.files.values().any(is_used) {
            files.insert(format!("{}/{name}", place.public), std::fs::read(path).map_err(|error| failure(error.to_string()))?);
        }
    }
    if let Some(pages) = place.pages.as_ref().filter(|_| settings.shape == Shape::Web) {
        let design = relative(&Path::new("/").join(pages), &Path::new("/").join(&place.to));
        match page_after(now.page.as_deref(), &design, settings.render == Render::Server) {
            Ok(Some(text)) => drop(files.insert(format!("{pages}/{PAGE}"), text.into_bytes())),
            Ok(None) => {}
            Err(warning) => warnings.push(warning),
        }
    }
    files.extend(code.files.into_iter().map(|(name, text)| (format!("{}/{name}", place.to), text.into_bytes())));
    Ok(Whole { files, warnings })
}

/// The code that the user wrote in a branch, by its path from the one of the export.
fn code_in(place: &Place, branch: &Branch<'_>) -> Result<HashMap<String, String>> {
    let mut written = HashMap::new();
    for path in branch.files.keys().filter(|path| path.ends_with(".code.ts")) {
        if let Some(name) = path.strip_prefix(&format!("{}/", place.to)) {
            written.insert(name.to_owned(), branch.text(path)?.unwrap_or_default());
        }
    }
    Ok(written)
}

/// What a branch does not have yet, or has and is of nothing any more.
fn changes_for(design: &Design, place: &Place, target: Target, settings: &ExportSettings, started: &[String], branch: &Branch<'_>) -> Result<Changes> {
    let to = &place.to;
    // What the user wrote for the views changes what is exported.
    let written = code_in(place, branch)?;
    let page = place.pages.as_ref().map(|pages| branch.text(&format!("{pages}/{PAGE}"))).transpose()?.flatten();
    let now = Now { page, fonts: branch.content(&format!("{to}/{FONT_SHEET}"))? };
    let Whole { files: mut wanted, warnings } = whole_of(design, place, target, settings, |file| written.get(file).cloned(), &now)?;
    let mut changes = Changes { warnings, ..Changes::default() };
    for name in started.iter().filter(|name| !written.contains_key(*name)) {
        let view = name.split_once('/').map(|(view, _)| view);
        wanted.extend(design.first_code(target, view).map(|(name, text)| (format!("{to}/{name}"), text.into_bytes())));
    }
    for path in branch.files.keys() {
        let Some(name) = path.strip_prefix(&format!("{to}/")).filter(|_| !wanted.contains_key(path)) else { continue };
        let is_gone = match name.split('/').collect::<Vec<_>>()[..] {
            [_] => is_own(&branch.content(path)?.unwrap_or_default()),
            // The code can go away alone.
            [folder, _] if is_view_name(folder) && (!design.project.components.contains_key(folder) || name == client_file(folder)) => {
                is_of(&branch.content(path)?.unwrap_or_default(), folder)
            }
            _ => false,
        };
        if is_gone {
            changes.files.insert(path.clone(), None);
        }
    }
    changes
        .files
        .extend(wanted.into_iter().filter(|(path, content)| branch.files.get(path) != Some(&hash_of(content))).map(|(path, content)| (path, Some(content))));
    changes.files.sort_keys();
    Ok(changes)
}

/// A pull request.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Pull {
    pub url: String,
    pub number: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Published {
    /// `None` if the repository has the design as it is, and there was nothing to ask for.
    pub pull: Option<Pull>,
    /// How many files it wrote and deleted.
    pub written: usize,
    pub deleted: usize,
    pub is_new: bool,
}

/// The branch of the last pull request if it is still open, with it.
fn open_pull(client: &Client, place: &Place, last: Option<&Pull>) -> Result<Option<(String, Pull)>> {
    let found = last.map(|pull| client.find(&format!("/repos/{}/pulls/{}", place.repository, pull.number))).transpose()?.flatten();
    Ok(found.filter(|pull| pull["state"] == "open" && pull["base"]["ref"] == place.branch).and_then(|pull| {
        // One of a branch that is only of this design.
        let head = pull["head"]["ref"].as_str().filter(|head| head.starts_with(OURS) && is_branch(head))?.to_owned();
        Some((head, Pull { url: pull["html_url"].as_str()?.into(), number: pull["number"].as_u64()? }))
    }))
}

/// The code that the user has in the repository, with the one of the pull request that is open.
pub fn read_code(client: &Client, place: &Place, last: Option<&Pull>) -> Result<HashMap<String, String>> {
    let open = open_pull(client, place, last)?;
    code_in(place, &Branch::read(client, &place.repository, open.as_ref().map_or(&place.branch, |(head, _)| head))?)
}

/// Who can publish a design without the editor.
pub trait Publisher: Send + Sync {
    fn publish(&self, directory: &Path) -> Result<Published>;
}

/// Opens a pull request with what changed, or adds it to the last one if it is still open. Nothing is ever written over what others
/// did. `started` is the code of the user to begin, `name` the one of the branch, and `title` says what the change is.
pub fn publish(client: &Client, design: &Design, place: &Place, last: Option<&Pull>, started: &[String], name: &str, title: &str) -> Result<Published> {
    place.check().map_err(failure)?;
    let (target, settings) = design.export(place.target).map_err(failure)?;
    let repository = &place.repository;
    let open = open_pull(client, place, last)?;
    let branch = Branch::read(client, repository, open.as_ref().map_or(&place.branch, |(head, _)| head))?;
    let Changes { files, warnings } = changes_for(design, place, target, settings, started, &branch)?;
    let deleted = files.values().filter(|content| content.is_none()).count();
    let (written, is_new) = (files.len() - deleted, open.is_none());
    if files.is_empty() {
        return Ok(Published { pull: open.map(|(_, pull)| pull), written, deleted, is_new: false });
    }

    let mut tree = Vec::new();
    for (path, content) in files {
        let mut file = json!({ "path": path, "mode": "100644", "type": "blob" });
        match content.map(String::from_utf8) {
            None => file["sha"] = Value::Null,
            Some(Ok(text)) => file["content"] = text.into(),
            Some(Err(error)) => {
                let content = BASE64_STANDARD.encode(error.as_bytes());
                file["sha"] =
                    client.send("POST", &format!("/repos/{repository}/git/blobs"), &json!({ "content": content, "encoding": "base64" }))?["sha"].take();
            }
        }
        tree.push(file);
    }
    let tree = client.send("POST", &format!("/repos/{repository}/git/trees"), &json!({ "base_tree": branch.tree, "tree": tree }))?;
    let commit = json!({ "message": title, "tree": tree["sha"], "parents": [branch.commit] });
    let commit = client.send("POST", &format!("/repos/{repository}/git/commits"), &commit)?;
    let pull = if let Some((head, pull)) = open {
        client.send("PATCH", &format!("/repos/{repository}/git/refs/heads/{head}"), &json!({ "sha": commit["sha"], "force": false }))?;
        pull
    } else {
        let head = free_branch(client, repository, name, &branch.commit)?;
        client.send("POST", &format!("/repos/{repository}/git/refs"), &json!({ "ref": format!("refs/heads/{head}"), "sha": commit["sha"] }))?;
        let pull = json!({ "title": title, "head": head, "base": place.branch, "body": describe(&place.to, &warnings) });
        let pull = client.send("POST", &format!("/repos/{repository}/pulls"), &pull)?;
        Pull { url: text(&pull["html_url"])?, number: pull["number"].as_u64().unwrap_or_default() }
    };
    Ok(Published { pull: Some(pull), written, deleted, is_new })
}

/// The start of the branches of 1sight.
const OURS: &str = "1sight/";

/// The branch of one that was merged or closed can still be there, and it is not touched.
fn free_branch(client: &Client, repository: &str, name: &str, commit: &str) -> Result<String> {
    let short = commit.get(..7).unwrap_or(commit);
    let names = std::iter::once(format!("{OURS}{name}"))
        .chain((1..20).map(|number| format!("{OURS}{name}-{short}{}", if number > 1 { format!("-{number}") } else { String::new() })));
    for name in names {
        if client.find(&format!("/repos/{repository}/git/ref/heads/{name}"))?.is_none() {
            return Ok(name);
        }
    }
    Err(failure(format!("The repository has too many branches {OURS}{name}. Delete the old ones.")))
}

fn describe(to: &str, warnings: &[String]) -> String {
    let mut text = format!(
        "The code of a design made with [1sight](https://github.com/jgermade/1sight), in `{to}`. It is written again with each change of the design, \
         so what is changed by hand in its files is lost, except in the ones that end in `.code.ts`.\n"
    );
    if !warnings.is_empty() {
        text.push_str("\n## To know\n\n");
        // Nobody is called by what a design says.
        warnings.iter().take(50).for_each(|warning| text.push_str(&format!("- {}\n", warning.replace('@', "@\u{200B}"))));
    }
    text
}

/// The name of a branch or an address for a design.
pub fn name_for(path: &str) -> String {
    let path = decode(path).unwrap_or_else(|| path.into());
    let name = crate::paths::slug(&path.replace("/apps/", "-"), 60);
    if name.is_empty() { "design".into() } else { name }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_only_in_directories_of_the_code() {
        assert!(is_inside("src/design") && is_inside("public"));
        for wrong in ["", "/src", "../src", "src/../..", ".github/workflows", "src/.git", "src//a", "a\\b", "src/"] {
            assert!(!is_inside(wrong), "{wrong}");
        }
    }

    #[test]
    fn knows_a_file_as_git_does() {
        assert_eq!(hash_of(b"hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a");
        assert_eq!((name_for("acme/apps/web"), name_for("")), ("acme-web".into(), "design".into()));
    }
}
