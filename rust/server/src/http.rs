//! The editor of one project, and the MCP server next to it.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::{Method, Response, header};
use onesight_core::tree::NodePath;
use onesight_core::validate::is_view_name;
use onesight_export::Target;
use serde::Deserialize;
use serde::de::IntoDeserializer;
use serde::de::value::StrDeserializer;
use serde_json::{Map, Value, json};
use tokio::net::TcpListener;
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

use crate::assets::Assets;
use crate::brands::find_brands;
use crate::browser::{Scripts, check_accessibility};
use crate::exports::{export_to_site, exported_app, types_of};
use crate::files::{load_layers, load_project, read_brand_name};
use crate::findings::problems_in;
use crate::github::changes::{Design, Publisher, read_design};
use crate::images::{ImageError, list_brand_images, list_images, save_brand_image, save_image};
use crate::integration::{EXPORTS, Integration, Repository, exports_of};
use crate::local::{
    Access, Answer, Events, MAX_BODY, Request, Running, Service, beat, body_of, json_of, not_found, read_json, refused, send, send_asset, send_built,
    send_error, send_json, send_text, serve,
};
use crate::mcp;
use crate::names::{NameChange, NamedKind, uses_of};
use crate::paths::relative;
use crate::selection::{Selection, Selections};
use crate::settings::{load_settings, name_of};
use crate::site::{Site, load_site};
use crate::tools::{Examples, Tools, examples_of, read_operations, read_scalar, save_wanted};
use crate::turning::APP;
use crate::uploads::{UPLOAD, Uploads};
use crate::values::{VALUES, ValueChange, known_values};
use crate::watch::{Watch, watch_components};
use crate::workspace::{Direction, Failure, ItemChange, Outcome, Reason, Session, TextChange, Workspace, revision_in};

/// What every server of this program shares.
#[derive(Clone)]
pub struct Options {
    /// Where the `export` tool writes. Without it, it returns the code.
    pub output: Option<PathBuf>,
    pub scripts: Arc<Scripts>,
    /// The built editor.
    pub assets: Arc<Assets>,
    /// Address of the screen with every project from the one of the editor, if it was opened from there.
    pub home: Option<String>,
    /// Address of the editor for who is not here. Without it, the server is only for this machine.
    pub address: Option<String>,
    /// Where the editor is from the address of the server.
    pub prefix: String,
    pub publisher: Option<Arc<dyn Publisher>>,
    /// How long an address to send a file is good for.
    pub uploads_last: Duration,
}

const MAX_IMAGE: usize = 30_000_000;
const MAX_MESSAGE: usize = 4_000_000;

pub struct Editor {
    directory: PathBuf,
    options: Options,
    tools: Tools,
    workspace: Arc<Workspace>,
    selections: Arc<Selections>,
    uploads: Arc<Uploads>,
    /// The open windows.
    listeners: Mutex<HashMap<u64, UnboundedSender<Bytes>>>,
    next: AtomicU64,
    /// Read once per change: it can have many files.
    site: Mutex<Option<Arc<Site>>>,
    /// Why the last export was not complete. The errors of the project are already in the editor.
    export_problems: Mutex<Vec<String>>,
    watch: Mutex<Option<Watch>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Serves the editor, the project and the MCP server to this machine only.
pub async fn start_http(directory: &Path, listener: TcpListener, options: Options) -> io::Result<Running> {
    let directory = directory.to_path_buf();
    let editor = tokio::task::spawn_blocking(move || Editor::open(directory, options)).await.map_err(io::Error::other)??;
    serve(listener, &Access::Local, editor)
}

#[derive(Deserialize)]
struct ChangeBody {
    component: String,
    /// Creates it in the brand.
    #[serde(default)]
    brand: bool,
    #[serde(default)]
    revision: Option<String>,
    ops: Value,
}

#[derive(Deserialize)]
struct TextsBody {
    component: String,
    changes: Vec<TextChange>,
}

#[derive(Deserialize)]
struct LanguageBody {
    language: String,
    /// The one that the texts are in, if the project had none.
    base: Option<String>,
}

#[derive(Deserialize)]
struct TranslatableBody {
    component: String,
    revision: Option<String>,
    node: NodePath,
}

#[derive(Deserialize)]
struct ItemBody {
    component: String,
    #[serde(flatten)]
    item: ItemChange,
}

#[derive(Deserialize)]
struct ValuesBody {
    changes: Vec<ValueChange>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
enum BrandBody {
    Create {
        name: String,
    },
    Use {
        path: String,
    },
    Share {
        #[serde(default)]
        component: Option<String>,
        #[serde(default)]
        values: Vec<String>,
    },
    Copy {
        component: String,
    },
}

#[derive(Deserialize)]
struct ExportBody {
    target: Target,
    /// Without them, it is not exported any more.
    settings: Option<Value>,
}

#[derive(Deserialize)]
struct AppBody {
    app: Option<String>,
}

#[derive(Deserialize)]
struct CodeBody {
    target: Target,
    /// Without one, the code is for all the views.
    view: Option<String>,
}

#[derive(Deserialize)]
struct CheckBody {
    component: String,
    width: u32,
    language: Option<String>,
}

fn is_long(text: &str, limit: usize) -> bool {
    text.chars().count() > limit
}

/// What has a name is looked for in the texts.
fn is_name(kind: NamedKind, name: &str) -> bool {
    match kind {
        NamedKind::Component => name.split('/').count() <= 2 && name.split('/').all(is_view_name),
        NamedKind::Value => name.strip_prefix("--").is_some_and(|name| {
            name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        }),
    }
}

impl Editor {
    /// Reads the files, and exports them if they say where.
    pub fn open(directory: PathBuf, options: Options) -> io::Result<Arc<Self>> {
        let scripts = Arc::clone(&options.scripts);
        let workspace = Arc::new(Workspace::new(&directory));
        let selections = Arc::new(Selections::default());
        let uploads = Arc::new(Uploads::new(options.uploads_last));
        let tools = Tools {
            workspace: Arc::clone(&workspace),
            output: options.output.clone(),
            scripts,
            selections: Some(Arc::clone(&selections)),
            uploads: Some(Arc::clone(&uploads)),
            publisher: options.publisher.clone(),
        };
        let editor = Arc::new(Self {
            directory,
            options,
            tools,
            workspace,
            selections,
            uploads,
            listeners: Mutex::default(),
            next: AtomicU64::new(1),
            site: Mutex::default(),
            export_problems: Mutex::default(),
            watch: Mutex::default(),
        });
        let changed = Arc::downgrade(&editor);
        let watch = watch_components(&editor.directory, move || {
            if let Some(editor) = Weak::upgrade(&changed) {
                editor.follow_change();
            }
        });
        *lock(&editor.watch) = Some(watch.map_err(io::Error::other)?);
        editor.export();
        Ok(editor)
    }

    fn follow_change(&self) {
        self.forget_site();
        // Before the windows ask how everything is, which includes what the export says.
        self.export();
        let message = Bytes::from_static(b"event: change\ndata:\n\n");
        lock(&self.listeners).retain(|_, listener| listener.send(message.clone()).is_ok());
    }

    fn export(&self) {
        let turn = self.workspace.enter();
        let problems = export_to_site(turn.directory).map_or_else(|error| vec![format!("The code was not exported: {error}")], |exported| exported.problems);
        *lock(&self.export_problems) = problems;
    }

    /// As it is now, to take it to GitHub.
    pub fn design(&self) -> io::Result<Result<Design, String>> {
        read_design(self.workspace.enter().directory)
    }

    /// What it is exported to, with the code of the user in a repository if it is there.
    pub fn exports(&self, repository: Option<&Repository>) -> io::Result<Integration> {
        exports_of(self.workspace.enter().directory, repository)
    }

    /// An export with everything that a site needs of it, in one file.
    fn download(&self, target: Option<&str>) -> Answer {
        let Ok(target) = Target::deserialize(target.unwrap_or_default().into_deserializer() as StrDeserializer<'_, serde::de::value::Error>) else {
            return send_error(400, "It needs a framework.");
        };
        let archive = self.design()?.and_then(|design| design.archive(target)).map_err(|problem| refused(422, &problem))?;
        Ok(send(200, archive, "application/zip"))
    }

    fn forget_site(&self) {
        *lock(&self.site) = None;
    }

    fn site(&self) -> io::Result<Arc<Site>> {
        let mut known = lock(&self.site);
        if let Some(site) = &*known {
            return Ok(Arc::clone(site));
        }
        let site = Arc::new(load_site(&self.directory)?);
        if let Some(watch) = &*lock(&self.watch) {
            watch.follow(site.watched.iter().cloned());
        }
        *known = Some(Arc::clone(&site));
        Ok(site)
    }

    /// What the editor needs, with the files and the site as they are now.
    fn state(&self, session: &Session<'_>) -> io::Result<Map<String, Value>> {
        let layers = load_layers(session.directory)?;
        let site = self.site()?;
        let values = known_values(&layers, &site.sources);
        let brand = match &layers.brand {
            None => Value::Null,
            Some(brand) => json!({
                "name": brand.name,
                "directory": relative(&site.root, &brand.directory),
                "components": brand.files.components.keys().filter(|name| !layers.own.components.contains_key(*name)).collect::<Vec<_>>(),
                "images": list_brand_images(&site)?.into_iter().map(|image| image.url).collect::<Vec<_>>(),
            }),
        };
        let brand_name = read_brand_name(session.directory);
        let is_brand = brand_name.is_some();
        let name = brand_name.map_or_else(|| name_of(session.directory), Ok)?;
        let (undo, redo) = session.next_steps();
        let revisions: HashMap<&String, String> =
            layers.project.components.keys().chain(layers.project.apps.keys()).filter_map(|name| Some((name, revision_in(&layers.project, name)?))).collect();
        let exported = exported_app(&layers.project, load_settings(session.directory)?.settings.app.as_deref());
        let state = json!({
            "project": layers.project,
            "app": exported,
            "revisions": revisions,
            "undo": undo,
            "redo": redo,
            "values": values.values().collect::<Vec<_>>(),
            "brand": brand,
            "self": { "name": name, "isBrand": is_brand, "home": self.options.home },
            "site": site.view(&lock(&self.export_problems)),
        });
        if let Value::Object(state) = state { Ok(state) } else { Ok(Map::new()) }
    }

    fn read(self: Arc<Self>, request: &Request) -> Answer {
        match request.path() {
            "/api/project" => send_json(200, &self.state(&self.workspace.enter())?),
            "/api/images" => {
                let site = self.site()?;
                send_json(200, &[list_brand_images(&site)?, list_images(site.public_directory.as_deref())?].concat())
            }
            "/api/exports" => send_json(200, &self.exports(None)?),
            "/api/types" => send_json(200, &types_of(self.workspace.enter().directory, &request.query("view").unwrap_or_default())?),
            "/api/download" => self.download(request.query("target").as_deref()),
            // Only a server with accounts goes to GitHub, and it answers before.
            "/api/github" => send_json(200, &Value::Null),
            "/api/brands" => send_json(200, &find_brands(&self.directory)?),
            "/api/uses" => {
                let kind = match request.query("kind").as_deref() {
                    Some("value") => Some(NamedKind::Value),
                    Some("component") => Some(NamedKind::Component),
                    _ => None,
                };
                let name = request.query("name").unwrap_or_default();
                let Some(kind) = kind.filter(|kind| is_name(*kind, &name)) else { return send_error(400, "It needs a kind and a name.") };
                send_json(200, &uses_of(self.workspace.enter().directory, kind, &name)?)
            }
            "/api/events" => Ok(self.listen(request.query("client"))),
            path => {
                if let Some(asset) = self.options.assets.get(if path == "/" { "/index.html" } else { path }) {
                    return Ok(send_built(path, asset.clone()));
                }
                Ok(send_asset(self.site()?.read_file(path)))
            }
        }
    }

    /// Tells a window about every change, until it closes.
    fn listen(self: Arc<Self>, client: Option<String>) -> Response<Body> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (sender, messages) = unbounded_channel();
        // So that the browser knows that it is open.
        let _ = sender.send(Bytes::from_static(b":\n\n"));
        lock(&self.listeners).insert(id, sender);
        self.selections.open(id, client);
        let editor = Arc::downgrade(&self);
        let on_close = move || {
            if let Some(editor) = editor.upgrade() {
                lock(&editor.listeners).remove(&id);
                editor.selections.close(id);
            }
        };
        Events { messages, on_close: Some(Box::new(on_close)), beat: beat() }.into_response()
    }

    /// Answers with the new state, or with `{ error }` when nothing was saved.
    fn change(&self, request: &Request) -> Answer {
        match request.path() {
            "/api/images" => self.add_image(request),
            "/api/undo" => self.take_step(request, Direction::Undo),
            "/api/redo" => self.take_step(request, Direction::Redo),
            "/api/selection" => {
                let selection: Selection = read_json(request)?;
                if is_long(&selection.client, 100) {
                    return send_error(400, "The name of the window is too long.");
                }
                self.selections.set(selection);
                send_json(200, &json!({}))
            }
            "/api/check" => self.check(&read_json(request)?),
            "/api/ops" => {
                let ChangeBody { component, brand, revision, ops } = read_json(request)?;
                let operations = read_operations(ops).map_err(|error| refused(400, &error))?;
                self.save(&component, |session| session.apply_change(&component, revision.as_deref(), &operations, brand))
            }
            "/api/text" => {
                let TextsBody { component, mut changes } = read_json(request)?;
                check_count(changes.len(), 200)?;
                for change in &mut changes {
                    change.before = read_scalar(change.before.take()).map_err(|error| refused(400, &error))?;
                    change.value = read_scalar(change.value.take()).map_err(|error| refused(400, &error))?;
                }
                self.save(&component, |session| session.apply_texts(&component, &changes))
            }
            "/api/language" => {
                let LanguageBody { language, base } = read_json(request)?;
                self.save(&language, |session| session.add_language(&language, base.as_deref()))
            }
            "/api/translatable" => {
                let TranslatableBody { component, revision, node } = read_json(request)?;
                self.save(&component, |session| session.make_translatable(&component, revision.as_deref(), &node))
            }
            "/api/item" => {
                let ItemBody { component, item } = read_json(request)?;
                self.save(&component, |session| session.apply_item(&component, &item))
            }
            "/api/values" => {
                let ValuesBody { changes } = read_json(request)?;
                check_count(changes.len(), 100)?;
                if changes.iter().any(|change| change.value.as_ref().is_some_and(|value| is_long(value, 2000))) {
                    return send_error(400, "The value is too long.");
                }
                self.save(VALUES, |session| {
                    let sources = load_site(session.directory)?.sources;
                    session.apply_values(&sources, &changes)
                })
            }
            "/api/brand" => self.change_brand(&read_json(request)?),
            "/api/export" => {
                let ExportBody { target, settings } = read_json(request)?;
                self.save(EXPORTS, |session| session.set_export(target, settings.as_ref()))
            }
            "/api/app" => {
                let AppBody { app } = read_json(request)?;
                self.save(EXPORTS, |session| session.choose_app(app.as_deref()))
            }
            "/api/turn" => self.save(APP, |session| session.turn(APP)),
            "/api/code" => {
                let CodeBody { target, view } = read_json(request)?;
                match self.workspace.enter().begin_code(target, view.as_deref())? {
                    Ok(file) => send_json(200, &json!({ "file": file })),
                    Err(problem) => send_error(422, &problem),
                }
            }
            "/api/name" => {
                let change: NameChange = read_json(request)?;
                if !is_name(change.kind(), change.name()) {
                    return send_error(400, &format!("\"{}\" is not a name.", change.name()));
                }
                let shown = match &change {
                    _ if change.kind() == NamedKind::Value => VALUES,
                    NameChange::Rename { to, .. } => to,
                    _ => change.name(),
                };
                if is_long(shown, 100) {
                    return send_error(400, "The name is too long.");
                }
                self.save(shown, |session| session.apply_name(&change))
            }
            _ => Ok(not_found()),
        }
    }

    fn change_brand(&self, change: &BrandBody) -> Answer {
        match change {
            BrandBody::Create { name } if is_long(name, 80) => send_error(400, "The name is too long."),
            BrandBody::Create { name } => self.save("the brand", |session| session.create_brand(name)),
            BrandBody::Use { path } => self.save("the brand", |session| session.choose_brand(path)),
            BrandBody::Copy { component } => self.save(component, |session| session.copy_from_brand(component)),
            BrandBody::Share { component, values } => self.save(component.as_deref().unwrap_or(VALUES), |session| {
                let sources = load_site(session.directory)?.sources;
                session.share_with_brand(&sources, component.as_deref(), values)
            }),
        }
    }

    /// Saves a change and answers with how the project is now.
    fn save(&self, component: &str, change: impl FnOnce(&mut Session<'_>) -> Outcome) -> Answer {
        let mut session = self.workspace.enter();
        match change(&mut session) {
            Ok(_) => {
                // The styles that were read before it can be old.
                self.forget_site();
                self.send_state(&session, component)
            }
            Err(Failure::Io(error)) => Err(error.into()),
            Err(Failure::Refused(refusal)) => {
                let details = refusal.introduced.iter().map(|problem| problem.diagnostic.message.as_str()).collect::<Vec<_>>().join(" ");
                send_error(if refusal.reason == Reason::Conflict { 409 } else { 422 }, if details.is_empty() { &refusal.message } else { &details })
            }
        }
    }

    fn take_step(&self, request: &Request, direction: Direction) -> Answer {
        json_of(request)?;
        let mut session = self.workspace.enter();
        let step = session.take_step(direction)?;
        self.forget_site();
        match step {
            Ok(component) => self.send_state(&session, &component),
            Err(message) => send_error(409, &message),
        }
    }

    fn send_state(&self, session: &Session<'_>, component: &str) -> Answer {
        let mut state = self.state(session)?;
        state.insert("component".into(), component.into());
        send_json(200, &state)
    }

    fn check(&self, CheckBody { component, width, language }: &CheckBody) -> Answer {
        if !(100..=4000).contains(width) {
            return send_error(400, "The width is between 100 and 4000 pixels.");
        }
        let project = load_project(self.workspace.enter().directory)?;
        let Examples { names, shots } = examples_of(&project, component, &[], language.as_deref()).map_err(|problem| refused(422, &problem))?;
        match check_accessibility(&project, &*self.site()?, &shots, *width, "AA", &self.options.scripts) {
            Ok(findings) => send_json(200, &problems_in(component, names.into_iter().zip(findings).collect())),
            // Without a browser, the rest of the editor works.
            Err(error) => send_error(503, &error),
        }
    }

    /// Saves an image, and answers with its address.
    fn add_image(&self, request: &Request) -> Answer {
        let too_large = format!("An image cannot have more than {} MB.", MAX_IMAGE / 1_000_000);
        let content = body_of(request, "application/octet-stream", "The body must be the file.", &too_large)?;
        let (site, name) = (self.site()?, request.query("name").unwrap_or_default());
        let saved = if request.query("brand").is_some() {
            save_brand_image(&site, &name, content)
        } else {
            save_image(site.public_directory.as_deref(), &name, request.query("near").as_deref(), content)
        };
        match saved {
            Ok(url) => send_json(200, &json!({ "url": url })),
            Err(ImageError::Refused(message)) => send_error(422, &message),
            Err(ImageError::Io(error)) => Err(error.into()),
        }
    }

    /// Takes a file of an assistant. Its address is what lets it in.
    pub fn take_upload(&self, request: &Request) -> Answer {
        let secret = request.path().strip_prefix(UPLOAD).unwrap_or_default();
        let taken = if request.method == Method::POST { self.uploads.take(secret) } else { None };
        let Some(waiting) = taken else {
            return send_error(404, "That address was used, or it expired. Ask for another one with add_file.");
        };
        let too_large = format!("A file cannot have more than {} MB.", MAX_IMAGE / 1_000_000);
        let saved = body_of(request, "application/octet-stream", "The body must be the file, with Content-Type: application/octet-stream.", &too_large)
            .and_then(|content| save_wanted(&*self.site()?, &waiting.1, content).map_err(|message| refused(422, &message)));
        match saved {
            Ok(url) => send_json(200, &json!({ "url": url })),
            Err(problem) => {
                self.uploads.give_back(secret, waiting);
                Err(problem)
            }
        }
    }

    /// Without sessions: each request has all it needs. The state is in the files and in the editor.
    fn answer_mcp(&self, request: &Request) -> Answer {
        if request.method != Method::POST {
            return Ok(send_text(405, "Method not allowed"));
        }
        let is_json = request.content_type.as_deref().is_some_and(|kind| kind.split(';').next().unwrap_or_default().trim() == "application/json");
        if !is_json {
            return send_error(415, "The body must be JSON.");
        }
        let Some(body) = &request.body else { return send_error(413, "The message is too large.") };
        let host = request.headers.get(header::HOST).and_then(|host| host.to_str().ok()).unwrap_or_default();
        let origin = self.options.address.clone().unwrap_or_else(|| format!("http://{host}"));
        self.uploads.set_address(format!("{origin}/{}", self.options.prefix));
        let Some(answer) = mcp::answer(&self.tools, body) else { return Ok(send(202, Body::empty(), "application/json")) };
        send_json(if answer["error"]["code"] == mcp::PARSE_ERROR { 400 } else { 200 }, &answer)
    }
}

/// How large what is sent to an address of the editor can be.
pub fn limit_of(path: &str) -> usize {
    match path {
        "/api/images" => MAX_IMAGE,
        "/mcp" => MAX_MESSAGE,
        path if path.starts_with(UPLOAD) => MAX_IMAGE,
        _ => MAX_BODY,
    }
}

fn check_count(count: usize, limit: usize) -> Result<(), crate::local::Problem> {
    if (1..=limit).contains(&count) { Ok(()) } else { Err(refused(400, &format!("It takes between 1 and {limit} changes."))) }
}

impl Service for Editor {
    fn answer(self: Arc<Self>, request: Request) -> Answer {
        if request.path() == "/mcp" {
            return self.answer_mcp(&request);
        }
        if request.path().starts_with(UPLOAD) {
            return self.take_upload(&request);
        }
        match request.method {
            Method::POST => self.change(&request),
            Method::GET => self.read(&request),
            _ => Ok(send_text(405, "Method not allowed")),
        }
    }

    fn limit(&self, path: &str) -> usize {
        limit_of(path)
    }

    fn close(&self) {
        *lock(&self.watch) = None;
        lock(&self.listeners).clear();
    }
}
