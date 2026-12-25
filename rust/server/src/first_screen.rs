//! The first screen, with the projects under a directory, their brands and their apps, and the
//! editor of each one that is opened from it.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::http::Method;
use serde::Deserialize;
use serde_json::json;
use tokio::net::TcpListener;
use tokio::runtime::Handle;

use crate::entries::{DEPTH, Entry, find_entries};
use crate::files::load_project;
use crate::home::{EntryKind, HomeError, create_entry, read_entries, remove_entry, rename_entry, restore_entry};
use crate::http::{Options, start_http};
use crate::images::list_brand_images;
use crate::local::{
    Answer, MAX_BODY, Problem, Request, Running, Service, listen, not_found, read_json, refused, send_asset, send_error, send_json, send_text, serve, url_of,
};
use crate::paths::decode;
use crate::site::{Site, load_site};

struct FirstScreen {
    root: PathBuf,
    options: Options,
    /// The port of the screen, or 0 if any was good.
    port: u16,
    handle: Handle,
    running: Mutex<HashMap<String, Arc<Running>>>,
    /// Read again each time that the screen is.
    sites: Mutex<HashMap<String, Arc<Site>>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Serves the first screen, to this machine only. `any_port` is whether the editors can be in any port too.
pub async fn start_home(folder: &Path, listener: TcpListener, any_port: bool, options: Options) -> io::Result<Running> {
    let root = folder.canonicalize()?;
    read_entries(&root)?;
    let url = url_of(&listener)?;
    let port = if any_port { 0 } else { listener.local_addr()?.port() };
    let options = Options { output: None, home: Some(url), ..options };
    let screen = FirstScreen { root, options, port, handle: Handle::current(), running: Mutex::default(), sites: Mutex::default() };
    serve(listener, Arc::new(screen))
}

const FILES: &str = "/@files/";

#[derive(Deserialize)]
struct PathBody {
    path: String,
}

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
                let opened = lock(&self.running).remove(&path);
                if let Some(opened) = opened {
                    self.handle.block_on(opened.close());
                }
                send_json(200, &json!({ "id": id }))
            }
            "/api/home/create" => {
                let CreateBody { kind, name, project, brand } = read_json(request)?;
                check_name(&name)?;
                let path = create_entry(&self.root, kind, &name, &project, brand.as_deref())?;
                // The screen shows a new project or brand, to make apps in it.
                let url = if kind == EntryKind::App { Some(self.open(&path)?) } else { None };
                send_json(200, &json!({ "path": path, "url": url }))
            }
            "/api/home/open" => {
                let PathBody { path } = read_json(request)?;
                if self.find(&path)?.is_none() {
                    return send_error(404, "It is not there any more.");
                }
                send_json(200, &json!({ "path": path, "url": self.open(&path)? }))
            }
            _ => Ok(not_found()),
        }
    }

    /// The address of the editor of an app or a brand, which is opened once.
    fn open(&self, path: &str) -> io::Result<String> {
        let mut running = lock(&self.running);
        if let Some(opened) = running.get(path) {
            return Ok(opened.url.clone());
        }
        let opened = self.handle.block_on(async {
            let listener = self.listen_near().await?;
            start_http(&self.root.join(path), listener, self.options.clone()).await
        })?;
        let url = opened.url.clone();
        running.insert(path.into(), Arc::new(opened));
        Ok(url)
    }

    /// In the ports after the one of the screen, which stay the same for an MCP client, or in any free one.
    async fn listen_near(&self) -> io::Result<TcpListener> {
        if self.port > 0 {
            for port in self.port.saturating_add(1)..=self.port.saturating_add(21) {
                match listen(port).await {
                    Err(error) if error.kind() == io::ErrorKind::AddrInUse => {}
                    other => return other,
                }
            }
        }
        listen(0).await
    }
}

impl Service for FirstScreen {
    fn answer(self: Arc<Self>, request: Request) -> Answer {
        match request.method {
            Method::POST => self.act(&request),
            Method::GET => self.read(&request),
            _ => Ok(send_text(405, "Method not allowed")),
        }
    }

    fn limit(&self, _: &str) -> usize {
        MAX_BODY
    }

    fn close(&self) {
        let opened: Vec<Arc<Running>> = lock(&self.running).drain().map(|(_, opened)| opened).collect();
        for opened in opened {
            self.handle.spawn(async move { opened.close().await });
        }
    }
}
