//! The first screen, with the projects under a directory, their brands and their apps, and the
//! editor of each one, under the same address.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::http::Method;
use serde::Deserialize;
use serde_json::json;
use tokio::net::TcpListener;

use crate::entries::{DEPTH, Entry, find_entries};
use crate::files::load_project;
use crate::home::{EntryKind, HomeError, create_entry, read_entries, remove_entry, rename_entry, restore_entry};
use crate::http::{Editor, Options, limit_of};
use crate::images::list_brand_images;
use crate::local::{Answer, MAX_BODY, Problem, Request, Running, Service, not_found, read_json, refused, send_asset, send_json, send_text, serve};
use crate::paths::{decode, encode_path};
use crate::site::{Site, load_site};

struct FirstScreen {
    root: PathBuf,
    options: Options,
    /// The ones that were asked for, by the path of the app or the brand.
    editors: Mutex<HashMap<String, Arc<Editor>>>,
    /// Read again each time that the screen is.
    sites: Mutex<HashMap<String, Arc<Site>>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Serves the first screen and the editors, to this machine only.
pub async fn start_home(folder: &Path, listener: TcpListener, options: Options) -> io::Result<Running> {
    let root = folder.canonicalize()?;
    read_entries(&root)?;
    let screen = FirstScreen { root, options, editors: Mutex::default(), sites: Mutex::default() };
    serve(listener, Arc::new(screen))
}

/// Between the path of an app or a brand and what is asked to its editor.
const EDITOR: &str = "/-/";

/// Where the editor of an app or a brand is, from the address of the screen.
fn address_of(path: &str) -> String {
    if path.is_empty() {
        return EDITOR[1..].into();
    }
    // A directory with the name of the mark is not the mark.
    let names: Vec<String> = encode_path(path).split('/').map(|name| if name == "-" { "%2D".into() } else { name.into() }).collect();
    names.join("/") + EDITOR
}

/// The path of an app or a brand, and what is asked to its editor.
fn split_address(address: &str) -> Option<(&str, &str)> {
    let at = address.find(EDITOR)?;
    Some((address[..at].trim_start_matches('/'), &address[at + EDITOR.len() - 1..]))
}

const FILES: &str = "/@files/";

#[derive(Deserialize)]
struct RemoveBody {
    kind: EntryKind,
    path: String,
}

#[derive(Deserialize)]
struct CreateBody {
    kind: EntryKind,
    name: String,
    #[serde(default)]
    project: String,
    #[serde(default)]
    brand: Option<String>,
}

#[derive(Deserialize)]
struct RenameBody {
    kind: EntryKind,
    path: String,
    name: String,
}

#[derive(Deserialize)]
struct RestoreBody {
    id: String,
}

impl From<HomeError> for Problem {
    fn from(error: HomeError) -> Self {
        match error {
            HomeError::Refused(message) => refused(422, &message),
            HomeError::Io(error) => Self::Io(error),
        }
    }
}

fn check_name(name: &str) -> Result<(), Problem> {
    if name.chars().count() > 80 { Err(refused(400, "The name is too long.")) } else { Ok(()) }
}

impl FirstScreen {
    /// Only what the screen shows can be read or opened.
    fn find(&self, path: &str) -> io::Result<Option<Entry>> {
        Ok(find_entries(&self.root, DEPTH)?.entries.into_iter().find(|entry| entry.path == path))
    }

    fn site(&self, path: &str) -> io::Result<Arc<Site>> {
        if let Some(site) = lock(&self.sites).get(path) {
            return Ok(Arc::clone(site));
        }
        let site = Arc::new(load_site(&self.root.join(path))?);
        lock(&self.sites).insert(path.into(), Arc::clone(&site));
        Ok(site)
    }

    fn read(&self, request: &Request) -> Answer {
        match request.path() {
            "/api/home" => {
                lock(&self.sites).clear();
                let found = read_entries(&self.root)?;
                let mut entries = Vec::new();
                for entry in found.entries {
                    let images = if entry.is_brand { list_brand_images(&*self.site(&entry.path)?)? } else { Vec::new() };
                    let mut shown = serde_json::to_value(&entry).map_err(io::Error::from)?;
                    shown["url"] = address_of(&entry.path).into();
                    shown["images"] = images.into_iter().map(|image| image.url).collect::<Vec<_>>().into();
                    entries.push(shown);
                }
                let name = self.root.file_name().unwrap_or_default().to_string_lossy();
                send_json(200, &json!({ "name": name, "projects": found.projects, "entries": entries }))
            }
            "/api/home/design" => {
                let Some(entry) = self.find(&request.query("path").unwrap_or_default())? else { return Ok(not_found()) };
                let project = load_project(&self.root.join(&entry.path))?;
                send_json(200, &json!({ "project": project, "styles": self.site(&entry.path)?.styles }))
            }
            path if path.starts_with(FILES) => {
                let rest = &path[FILES.len()..];
                let Some((entry, address)) = rest.find('/').and_then(|at| Some((decode(&rest[..at])?, &rest[at..]))) else { return Ok(not_found()) };
                let is_known = lock(&self.sites).contains_key(&entry);
                if !is_known && self.find(&entry)?.is_none() {
                    return Ok(not_found());
                }
                Ok(send_asset(self.site(&entry)?.read_file(address)))
            }
            path => Ok(send_asset(self.options.assets.get(if path == "/" { "/home.html" } else { path }).cloned())),
        }
    }

    fn act(&self, request: &Request) -> Answer {
        match request.path() {
            "/api/home/rename" => {
                let RenameBody { kind, path, name } = read_json(request)?;
                check_name(&name)?;
                rename_entry(&self.root, kind, &path, &name)?;
                send_json(200, &json!({}))
            }
            "/api/home/restore" => {
                let RestoreBody { id } = read_json(request)?;
                restore_entry(&self.root, &id)?;
                send_json(200, &json!({}))
            }
            "/api/home/remove" => {
                let RemoveBody { kind, path } = read_json(request)?;
                let id = remove_entry(&self.root, kind, &path)?;
                let opened = lock(&self.editors).remove(&path);
                if let Some(opened) = opened {
                    opened.close();
                }
                send_json(200, &json!({ "id": id }))
            }
            "/api/home/create" => {
                let CreateBody { kind, name, project, brand } = read_json(request)?;
                check_name(&name)?;
                let path = create_entry(&self.root, kind, &name, &project, brand.as_deref())?;
                // The screen shows a new project or brand, to make apps in it.
                let url = if kind == EntryKind::App { Some(address_of(&path)) } else { None };
                send_json(200, &json!({ "path": path, "url": url }))
            }
            _ => Ok(not_found()),
        }
    }

    /// The editor of an app or a brand of the screen. It opens when something is asked to it.
    fn editor(&self, path: &str) -> io::Result<Option<Arc<Editor>>> {
        let mut editors = lock(&self.editors);
        if let Some(editor) = editors.get(path) {
            return Ok(Some(Arc::clone(editor)));
        }
        if self.find(path)?.is_none() {
            return Ok(None);
        }
        let home = "../".repeat(address_of(path).matches('/').count());
        let editor = Editor::open(self.root.join(path), Options { output: None, home: Some(home), ..self.options.clone() })?;
        editors.insert(path.into(), Arc::clone(&editor));
        Ok(Some(editor))
    }
}

impl Service for FirstScreen {
    fn answer(self: Arc<Self>, mut request: Request) -> Answer {
        let asked = split_address(request.path()).map(|(path, rest)| (decode(path), String::from(rest)));
        if let Some((path, rest)) = asked {
            let Some(path) = path else { return Ok(not_found()) };
            let Some(editor) = self.editor(&path)? else { return Ok(not_found()) };
            request.url.set_path(&rest);
            return editor.answer(request);
        }
        match request.method {
            Method::POST => self.act(&request),
            Method::GET => self.read(&request),
            _ => Ok(send_text(405, "Method not allowed")),
        }
    }

    fn limit(&self, path: &str) -> usize {
        split_address(path).map_or(MAX_BODY, |(_, rest)| limit_of(rest))
    }

    fn close(&self) {
        for (_, editor) in lock(&self.editors).drain() {
            editor.close();
        }
    }
}
