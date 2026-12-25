//! The first screen, with the projects under a directory, their brands and their apps, and the
//! editor of each one, under the same address.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::http::{HeaderValue, Method, header};
use serde::Deserialize;
use serde_json::json;
use tokio::net::TcpListener;
use url::Url;

use crate::accounts::store::Role;
use crate::accounts::{Accounts, Who};
use crate::entries::{DEPTH, Entry, find_entries};
use crate::files::{load_project, write};
use crate::home::{EntryKind, HomeError, create_entry, read_entries, remove_entry, rename_entry, restore_entry, trashed_path};
use crate::http::{Editor, Options, limit_of};
use crate::images::list_brand_images;
use crate::local::{
    Access, Answer, MAX_BODY, Problem, Request, Running, Service, not_found, read_json, refused, send, send_asset, send_error, send_json, send_text, serve,
};
use crate::paths::{decode, encode_path};
use crate::site::{Site, load_site};

struct FirstScreen {
    root: PathBuf,
    options: Options,
    /// The ones that were asked for, by the path of the app or the brand.
    editors: Mutex<HashMap<String, Opened>>,
    /// Read again each time that the screen is, with the project of each one.
    sites: Mutex<HashMap<String, (String, Arc<Site>)>>,
    /// In a server.
    accounts: Option<Arc<Accounts>>,
}

#[derive(Clone)]
struct Opened {
    editor: Arc<Editor>,
    /// The path of its project.
    project: String,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Serves the first screen and the editors, to this machine only.
pub async fn start_home(folder: &Path, listener: TcpListener, options: Options) -> io::Result<Running> {
    let root = folder.canonicalize()?;
    read_entries(&root)?;
    let screen = FirstScreen { root, options, editors: Mutex::default(), sites: Mutex::default(), accounts: None };
    serve(listener, &Access::Local, Arc::new(screen))
}

/// Where the accounts are, in the directory of the designs.
const ACCOUNTS: &str = ".onesight/accounts.db";

/// The same for people with accounts, at the address that they use. Also gives the code to make the first administrator, if there is none.
pub async fn start_server(folder: &Path, listener: TcpListener, url: Url, options: Options) -> io::Result<(Running, Option<String>)> {
    let is_here = matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
    if url.host_str().is_none() || url.path() != "/" || url.query().is_some() || !(url.scheme() == "https" || url.scheme() == "http" && is_here) {
        return Err(io::Error::other(format!("\"{url}\" has to be as https://design.example.com, without anything after it.")));
    }
    let root = folder.canonicalize()?;
    read_entries(&root)?;
    // They are not for the repository.
    write(&root.join(".onesight/.gitignore"), "*\n")?;
    let (accounts, code) = Accounts::open(&root.join(ACCOUNTS), &url)?;
    let screen = FirstScreen { root, options, editors: Mutex::default(), sites: Mutex::default(), accounts: Some(Arc::new(accounts)) };
    Ok((serve(listener, &Access::Public(url), Arc::new(screen))?, code))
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

/// Without accounts there is nobody to ask for.
fn can(who: Option<&Who>, project: &str, needed: Role) -> bool {
    who.is_none_or(|who| who.role(project) >= Some(needed))
}

/// As if it was not there, so that nobody learns what others have.
fn check(who: Option<&Who>, project: &str, needed: Role) -> Result<(), Problem> {
    match who {
        Some(who) if who.role(project).is_none() => Err(refused(404, "It is not there any more.")),
        _ if can(who, project, needed) => Ok(()),
        _ => Err(refused(403, "Only the owners of the project can do that.")),
    }
}

impl FirstScreen {
    /// Only what the screen shows can be read or opened.
    fn find(&self, path: &str) -> io::Result<Option<Entry>> {
        Ok(find_entries(&self.root, DEPTH)?.entries.into_iter().find(|entry| entry.path == path))
    }

    /// The site of an app or a brand, with the path of its project. `None` if it is not in the screen.
    fn site(&self, path: &str) -> io::Result<Option<(String, Arc<Site>)>> {
        if let Some(known) = lock(&self.sites).get(path) {
            return Ok(Some(known.clone()));
        }
        let Some(entry) = self.find(path)? else { return Ok(None) };
        self.load_site(&entry).map(Some)
    }

    fn load_site(&self, entry: &Entry) -> io::Result<(String, Arc<Site>)> {
        let known = (entry.project.clone(), Arc::new(load_site(&self.root.join(&entry.path))?));
        lock(&self.sites).insert(entry.path.clone(), known.clone());
        Ok(known)
    }

    /// Whether a person can do something with what is at a path.
    fn check_entry(&self, who: Option<&Who>, kind: EntryKind, path: &str) -> Result<(), Problem> {
        if who.is_none() {
            return Ok(());
        }
        if kind == EntryKind::Project {
            return check(who, path, Role::Owner);
        }
        let project = self.find(path)?.map(|entry| entry.project).ok_or_else(|| refused(404, "It is not there any more."))?;
        check(who, &project, Role::Editor)
    }

    /// The same for something of the trash. What was in a project that is not there is only for administrators.
    fn check_trashed(&self, who: Option<&Who>, id: &str) -> Result<(), Problem> {
        let Some(asking) = who else { return Ok(()) };
        let path = trashed_path(&self.root, id)?.unwrap_or_default();
        if asking.role(&path).is_some() {
            return check(who, &path, Role::Owner);
        }
        let projects = find_entries(&self.root, DEPTH)?.projects.into_iter().map(|project| project.path);
        let around = projects.filter(|project| path.starts_with(&format!("{project}/"))).max_by_key(String::len).unwrap_or_default();
        check(who, &around, Role::Editor)
    }

    fn read(&self, request: &Request, who: Option<&Who>) -> Answer {
        match request.path() {
            "/api/home" => {
                lock(&self.sites).clear();
                let found = read_entries(&self.root)?;
                let mut entries = Vec::new();
                for entry in found.entries.into_iter().filter(|entry| can(who, &entry.project, Role::Editor)) {
                    let images = if entry.is_brand { list_brand_images(&self.load_site(&entry)?.1)? } else { Vec::new() };
                    let mut shown = serde_json::to_value(&entry).map_err(io::Error::from)?;
                    shown["url"] = address_of(&entry.path).into();
                    shown["images"] = images.into_iter().map(|image| image.url).collect::<Vec<_>>().into();
                    entries.push(shown);
                }
                let name = self.root.file_name().unwrap_or_default().to_string_lossy();
                let projects: Vec<_> = found.projects.into_iter().filter(|project| can(who, &project.path, Role::Editor)).collect();
                let projects =
                    projects.iter().map(|project| json!({ "path": project.path, "name": project.name, "role": who.and_then(|who| who.role(&project.path)) }));
                let account = who.map(|who| json!({ "email": who.email, "isAdmin": who.is_admin }));
                send_json(200, &json!({ "name": name, "account": account, "projects": projects.collect::<Vec<_>>(), "entries": entries }))
            }
            "/api/home/design" => {
                let path = request.query("path").unwrap_or_default();
                let Some((_, site)) = self.site(&path)?.filter(|(project, _)| can(who, project, Role::Editor)) else { return Ok(not_found()) };
                send_json(200, &json!({ "project": load_project(&self.root.join(&path))?, "styles": site.styles }))
            }
            path if path.starts_with(FILES) => {
                let rest = &path[FILES.len()..];
                let Some((entry, address)) = rest.find('/').and_then(|at| Some((decode(&rest[..at])?, &rest[at..]))) else { return Ok(not_found()) };
                let site = self.site(&entry)?.filter(|(project, _)| can(who, project, Role::Editor));
                Ok(send_asset(site.and_then(|(_, site)| site.read_file(address))))
            }
            path => Ok(send_asset(self.options.assets.get(if path == "/" { "/home.html" } else { path }).cloned())),
        }
    }

    fn act(&self, request: &Request, who: Option<&Who>) -> Answer {
        match request.path() {
            "/api/home/rename" => {
                let RenameBody { kind, path, name } = read_json(request)?;
                check_name(&name)?;
                self.check_entry(who, kind, &path)?;
                rename_entry(&self.root, kind, &path, &name)?;
                send_json(200, &json!({}))
            }
            "/api/home/restore" => {
                let RestoreBody { id } = read_json(request)?;
                self.check_trashed(who, &id)?;
                restore_entry(&self.root, &id)?;
                send_json(200, &json!({}))
            }
            "/api/home/remove" => {
                let RemoveBody { kind, path } = read_json(request)?;
                self.check_entry(who, kind, &path)?;
                let id = remove_entry(&self.root, kind, &path)?;
                let opened = lock(&self.editors).remove(&path);
                if let Some(opened) = opened {
                    opened.editor.close();
                }
                send_json(200, &json!({ "id": id }))
            }
            "/api/home/create" => {
                let CreateBody { kind, name, project, brand } = read_json(request)?;
                check_name(&name)?;
                match who {
                    Some(who) if kind == EntryKind::Project && !who.is_admin => return Err(refused(403, "Only administrators can create projects.")),
                    _ if kind != EntryKind::Project => check(who, &project, Role::Editor)?,
                    _ => {}
                }
                let path = create_entry(&self.root, kind, &name, &project, brand.as_deref())?;
                if let Some(accounts) = self.accounts.as_ref().filter(|_| kind == EntryKind::Project) {
                    accounts.store.forget_project(&path)?;
                }
                // The screen shows a new project or brand, to make apps in it.
                let url = if kind == EntryKind::App { Some(address_of(&path)) } else { None };
                send_json(200, &json!({ "path": path, "url": url }))
            }
            _ => Ok(not_found()),
        }
    }

    /// The editor of an app or a brand of the screen, for who can enter in its project. It opens when something is asked to it.
    fn editor(&self, path: &str, who: Option<&Who>) -> io::Result<Option<Arc<Editor>>> {
        let known = lock(&self.editors).get(path).cloned();
        if let Some(opened) = known {
            return Ok(can(who, &opened.project, Role::Editor).then_some(opened.editor));
        }
        let Some(entry) = self.find(path)?.filter(|entry| can(who, &entry.project, Role::Editor)) else { return Ok(None) };
        let mut editors = lock(&self.editors);
        // Somebody else may have opened it meanwhile.
        if let Some(opened) = editors.get(path) {
            return Ok(Some(Arc::clone(&opened.editor)));
        }
        let home = "../".repeat(address_of(path).matches('/').count());
        let editor = Editor::open(self.root.join(path), Options { output: None, home: Some(home), ..self.options.clone() })?;
        editors.insert(path.into(), Opened { editor: Arc::clone(&editor), project: entry.project });
        Ok(Some(editor))
    }

    /// Who is asking, or the answer for who did not enter.
    fn identify(&self, accounts: &Arc<Accounts>, request: &Request) -> Result<Who, Problem> {
        let path = request.path();
        if request.method == Method::GET {
            // The page to enter, and what the pages are made of.
            let asset = self.options.assets.get(if path == "/login" { "/login.html" } else { path });
            if let Some(asset) = asset {
                return Err(Problem::Answer(send_asset(Some(asset.clone()))));
            }
        }
        if let Some(answer) = accounts.answer_anyone(request) {
            return Err(answer.map_or_else(|problem| problem, Problem::Answer));
        }
        if let Some(who) = accounts.identify(request)? {
            return Ok(who);
        }
        if request.method == Method::GET && (path == "/" || path.ends_with(EDITOR)) {
            let next: String = url::form_urlencoded::byte_serialize(path.as_bytes()).collect();
            let mut answer = send(303, "", "text/plain; charset=utf-8");
            answer.headers_mut().insert(header::LOCATION, HeaderValue::from_str(&format!("/login?next={next}")).map_err(io::Error::other)?);
            return Err(Problem::Answer(answer));
        }
        Err(refused(401, "Enter again."))
    }

    fn answer_as(&self, mut request: Request, who: Option<&Who>) -> Answer {
        let asked = split_address(request.path()).map(|(path, rest)| (decode(path), String::from(rest)));
        if let Some((path, rest)) = asked {
            let Some(path) = path else { return Ok(not_found()) };
            let Some(editor) = self.editor(&path, who)? else { return Ok(not_found()) };
            request.url.set_path(&rest);
            return editor.answer(request);
        }
        if let (Some(accounts), Some(who)) = (&self.accounts, who) {
            let projects = || Ok(find_entries(&self.root, DEPTH)?.projects.into_iter().map(|project| project.path).collect());
            if let Some(answer) = accounts.answer(&request, who, projects) {
                return answer;
            }
        }
        match request.method {
            Method::POST => self.act(&request, who),
            Method::GET => self.read(&request, who),
            _ => Ok(send_text(405, "Method not allowed")),
        }
    }
}

impl Service for FirstScreen {
    fn answer(self: Arc<Self>, request: Request) -> Answer {
        let Some(accounts) = &self.accounts else { return self.answer_as(request, None) };
        // A token is only for the MCP server of the apps of its project.
        if request.headers.contains_key(header::AUTHORIZATION) {
            let asked = split_address(request.path()).filter(|(_, rest)| *rest == "/mcp").and_then(|(path, _)| decode(path));
            let given = accounts.identify_token(&request)?;
            let (Some(path), Some((who, project))) = (asked, given) else { return send_error(401, "The token is not right.") };
            let is_of_it = self.find(&path)?.is_some_and(|entry| entry.project == project);
            return if is_of_it { self.answer_as(request, Some(&who)) } else { Ok(not_found()) };
        }
        let who = self.identify(accounts, &request)?;
        self.answer_as(request, Some(&who))
    }

    fn limit(&self, path: &str) -> usize {
        split_address(path).map_or(MAX_BODY, |(_, rest)| limit_of(rest))
    }

    fn close(&self) {
        for (_, opened) in lock(&self.editors).drain() {
            opened.editor.close();
        }
    }
}
