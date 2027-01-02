//! For the tests that are written in TypeScript: `tests/server/rust.ts` starts this program and
//! calls its functions. Each line of the
//! input is `{ "id", "name", "arguments" }`, and each one of the output `{ "id", "value" }` or
//! `{ "id", "error": { "name", "message" } }`.

use std::collections::HashMap;
use std::error::Error;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use indexmap::IndexMap;
use onesight_core::operations::Operation;
use onesight_core::project::{ComponentSource, ProjectSource};
use onesight_server::assets::{load_assets, load_scripts};
use onesight_server::brands::find_brands;
use onesight_server::browser::Scripts;
use onesight_server::entries::{DEPTH, find_entries};
use onesight_server::exports::export_to_site;
use onesight_server::files::{Brand, Layer, Layers, load_layers, load_project, split_layers, with_layer};
use onesight_server::first_screen::{start_home, start_server};
use onesight_server::home::{HomeError, create_entry, remove_entry, rename_entry, restore_entry};
use onesight_server::http::{Options, start_http};
use onesight_server::images::{ImageError, list_brand_images, list_images, save_brand_image, save_image};
use onesight_server::local::{Running, listen};
use onesight_server::mcp;
use onesight_server::names::{NameChange, uses_of};
use onesight_server::site::{Site, load_site};
use onesight_server::tools::Tools;
use onesight_server::turning::turn_design;
use onesight_server::uploads::LASTS;
use onesight_server::values::{Sources, ValueChange, known_values};
use onesight_server::workspace::{Direction, Failure, Outcome, Session, Workspace, revision_of};
use onesight_server::yaml::{self, replace_item, replace_value};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use url::Url;

struct Thrown(&'static str, String);

impl<E: Error> From<E> for Thrown {
    fn from(error: E) -> Self {
        Self("Error", error.to_string())
    }
}

type Called<T = Value> = Result<T, Thrown>;

#[derive(Default)]
struct Calls {
    workspaces: Mutex<HashMap<PathBuf, Arc<Workspace>>>,
    servers: Mutex<HashMap<u64, Running>>,
    next: AtomicU64,
}

/// The arguments of a call, by their place.
struct Arguments(Vec<Value>);

impl Arguments {
    fn get<T: DeserializeOwned>(&self, index: usize) -> Called<T> {
        Ok(serde_json::from_value(self.0.get(index).cloned().unwrap_or_default())?)
    }
}

fn main() {
    let calls = Arc::new(Calls::default());
    let runtime = tokio::runtime::Runtime::new().expect("the tests need a runtime");
    let handle = runtime.handle().clone();
    std::thread::scope(|scope| {
        for line in std::io::stdin().lock().lines() {
            let line = line.expect("the input is text");
            let (calls, handle) = (&calls, &handle);
            scope.spawn(move || {
                let mut message: Value = serde_json::from_str(&line).expect("each line is JSON");
                let arguments = Arguments(serde_json::from_value(message["arguments"].take()).expect("the arguments are a list"));
                let _runtime = handle.enter();
                let answer = match calls.call(message["name"].as_str().unwrap_or_default(), &arguments, handle) {
                    Ok(value) => json!({ "id": message["id"], "value": value }),
                    Err(Thrown(name, text)) => json!({ "id": message["id"], "error": { "name": name, "message": text } }),
                };
                let mut output = std::io::stdout().lock();
                let _ = writeln!(output, "{answer}").and_then(|()| output.flush());
            });
        }
    });
    // The servers that a test did not close end here.
    runtime.shutdown_background();
}

impl Calls {
    fn call(&self, name: &str, given: &Arguments, handle: &tokio::runtime::Handle) -> Called {
        let path = || given.get::<PathBuf>(0);
        Ok(match name {
            "readYaml" => yaml::read(&given.get::<String>(0)?)?,
            "replaceValue" => replace_value(&given.get::<String>(0)?, &given.get::<Vec<String>>(1)?, &given.get(2)?)?.into(),
            "replaceItem" => replace_item(&given.get::<String>(0)?, &given.get::<Vec<String>>(1)?, given.get(2)?)?.into(),
            "withLayer" => with_layer(&given.get::<String>(0)?, &given.get::<String>(1)?).into(),
            "splitLayers" => split_layers(&given.get::<String>(0)?, &given.get::<String>(1)?, &given.get::<String>(2)?)
                .map(|(under, over)| json!({ "under": under, "over": over }))
                .unwrap_or_default(),
            "loadProject" => json!(load_project(&path()?)?),
            "loadLayers" => write_layers(&load_layers(&path()?)?),
            "revisionOf" => revision_of(&given.get(0)?).into(),
            "loadSite" => write_site(&load_site(&path()?)?),
            "readSiteFile" => match read_site(&given.0[0])?.read_file(&given.get::<String>(1)?) {
                Some(asset) => json!({ "content": BASE64_STANDARD.encode(asset.content), "type": asset.kind }),
                None => Value::Null,
            },
            "listImages" => json!(list_images(given.get::<Option<PathBuf>>(0)?.as_deref())?),
            "listBrandImages" => json!(list_brand_images(&read_site(&given.0[0])?)?),
            "saveImage" => {
                let content = BASE64_STANDARD.decode(given.get::<String>(3)?)?;
                save_image(given.get::<Option<PathBuf>>(0)?.as_deref(), &given.get::<String>(1)?, given.get::<Option<String>>(2)?.as_deref(), &content)
                    .map_err(image_error)?
                    .into()
            }
            "saveBrandImage" => {
                let content = BASE64_STANDARD.decode(given.get::<String>(2)?)?;
                save_brand_image(&read_site(&given.0[0])?, &given.get::<String>(1)?, &content).map_err(image_error)?.into()
            }
            "knownValues" => {
                let values = known_values(&read_layers(&given.0[0])?, &given.get::<Sources>(1)?).into_values();
                values.map(|value| Ok(with_file(serde_json::to_value(&value)?, &value.file))).collect::<Called<Vec<_>>>()?.into()
            }
            "findBrands" => json!(find_brands(&path()?)?),
            "findEntries" => json!(find_entries(&path()?, given.get::<Option<usize>>(1)?.unwrap_or(DEPTH))?),
            "usesOf" => json!(uses_of(&path()?, given.get(1)?, &given.get::<String>(2)?)?),
            "applyChange" => {
                let operations: Vec<Operation> = given.get(3)?;
                self.change(&path()?, |session| {
                    session.apply_change(
                        &given.get::<String>(1).unwrap_or_default(),
                        given.get::<Option<String>>(2).unwrap_or_default().as_deref(),
                        &operations,
                        given.get(4).unwrap_or_default(),
                    )
                })?
            }
            "applyValues" => {
                let (sources, changes) = (given.get::<Sources>(1)?, given.get::<Vec<ValueChange>>(2)?);
                self.change(&path()?, |session| session.apply_values(&sources, &changes))?
            }
            "applyName" => {
                let change: NameChange = given.get(1)?;
                self.change(&path()?, |session| session.apply_name(&change))?
            }
            "shareWithBrand" => {
                let (sources, component) = (given.get::<Sources>(1)?, given.0[2]["component"].as_str());
                let values: Vec<String> = serde_json::from_value(given.0[2].get("values").cloned().unwrap_or_else(|| json!([])))?;
                self.change(&path()?, |session| session.share_with_brand(&sources, component, &values))?
            }
            "copyFromBrand" => {
                let component: String = given.get(1)?;
                self.change(&path()?, |session| session.copy_from_brand(&component))?
            }
            "chooseBrand" => {
                let brand: String = given.get(1)?;
                self.change(&path()?, |session| session.choose_brand(&brand))?
            }
            "createBrand" => {
                let brand: String = given.get(1)?;
                self.change(&path()?, |session| session.create_brand(&brand))?
            }
            "takeStep" => match self.workspace(&path()?).enter().take_step(given.get::<Direction>(1)?)? {
                Ok(component) => json!({ "ok": true, "component": component }),
                Err(message) => json!({ "ok": false, "message": message }),
            },
            "turnDesign" => match turn_design(&path()?, &given.get::<String>(1)?)? {
                Ok(turned) => json!({ "written": turned.written, "deleted": turned.deleted, "notes": turned.notes }),
                Err(problem) => return Err(Thrown("Error", problem)),
            },
            "exportToSite" => {
                let found = export_to_site(&path()?)?;
                json!({ "changed": found.changed, "warnings": found.warnings, "problems": found.problems, "errors": found.errors })
            }
            "createEntry" => {
                create_entry(&path()?, given.get(1)?, &given.get::<String>(2)?, &given.get::<String>(3)?, given.get::<Option<String>>(4)?.as_deref())
                    .map_err(home_error)?
                    .into()
            }
            "renameEntry" => {
                rename_entry(&path()?, given.get(1)?, &given.get::<String>(2)?, &given.get::<String>(3)?).map_err(home_error).map(|()| Value::Null)?
            }
            "removeEntry" => remove_entry(&path()?, given.get(1)?, &given.get::<String>(2)?).map_err(home_error)?.into(),
            "restoreEntry" => restore_entry(&path()?, &given.get::<String>(1)?).map_err(home_error).map(|()| Value::Null)?,
            "mcp" => {
                let directory = path()?;
                let tools = Tools {
                    workspace: self.workspace(&directory),
                    output: given.get::<Option<PathBuf>>(1)?,
                    scripts: scripts_of(given.get(2)?),
                    selections: None,
                    uploads: None,
                    publisher: None,
                };
                mcp::answer(&tools, given.0[3].to_string().as_bytes()).unwrap_or_default()
            }
            "startHttp" | "startHome" => {
                let (directory, port) = (path()?, given.get::<u16>(1)?);
                let assets = Arc::new(load_assets(given.get::<Option<PathBuf>>(2)?.as_deref())?);
                let options = Options {
                    output: None,
                    scripts: scripts_of(given.get(3)?),
                    assets,
                    home: None,
                    address: None,
                    prefix: String::new(),
                    publisher: None,
                    uploads_last: LASTS,
                };
                let server = handle.block_on(async {
                    let listener = listen(port).await?;
                    if name == "startHttp" { start_http(&directory, listener, options).await } else { start_home(&directory, listener, options).await }
                })?;
                let (id, url) = (self.next.fetch_add(1, Ordering::Relaxed), server.url.clone());
                self.servers.lock().expect("no call failed").insert(id, server);
                json!({ "id": id, "url": url })
            }
            "startServer" => {
                let uploads_last = given.get::<Option<u64>>(4)?.map_or(LASTS, Duration::from_millis);
                let assets = Arc::new(load_assets(given.get::<Option<PathBuf>>(3)?.as_deref())?);
                let options = Options {
                    output: None,
                    scripts: scripts_of(None),
                    assets,
                    home: None,
                    address: None,
                    prefix: String::new(),
                    publisher: None,
                    uploads_last,
                };
                let url = Url::parse(&given.get::<String>(1)?).map_err(std::io::Error::other)?;
                let (directory, port) = (path()?, given.get(2)?);
                let (server, code) = handle.block_on(async { start_server(&directory, listen(port).await?, url, options).await })?;
                let (id, url) = (self.next.fetch_add(1, Ordering::Relaxed), server.url.clone());
                self.servers.lock().expect("no call failed").insert(id, server);
                json!({ "id": id, "url": url, "code": code })
            }
            "close" => {
                let server = self.servers.lock().expect("no call failed").remove(&given.get::<u64>(0)?);
                if let Some(server) = server {
                    handle.block_on(server.close());
                }
                Value::Null
            }
            _ => return Err(Thrown("Error", format!("There is no function \"{name}\"."))),
        })
    }

    fn workspace(&self, directory: &Path) -> Arc<Workspace> {
        Arc::clone(self.workspaces.lock().expect("no call failed").entry(directory.into()).or_insert_with(|| Arc::new(Workspace::new(directory))))
    }

    fn change(&self, directory: &Path, change: impl FnOnce(&mut Session<'_>) -> Outcome) -> Called {
        Ok(match change(&mut self.workspace(directory).enter()) {
            Ok(saved) => json!({ "ok": true, "project": saved.project, "files": saved.files }),
            Err(Failure::Refused(refusal)) => {
                let mut answer = json!({ "ok": false, "reason": refusal.reason, "project": refusal.project, "message": refusal.message });
                if !refusal.introduced.is_empty() {
                    answer["introduced"] = json!(refusal.introduced);
                }
                answer
            }
            Err(Failure::Io(error)) => return Err(error.into()),
        })
    }
}

fn scripts_of(directory: Option<PathBuf>) -> Arc<Scripts> {
    Arc::new(load_scripts(directory.as_deref()))
}

fn image_error(error: ImageError) -> Thrown {
    match error {
        ImageError::Refused(message) => Thrown("ImageError", message),
        ImageError::Io(error) => error.into(),
    }
}

fn home_error(error: HomeError) -> Thrown {
    match error {
        HomeError::Refused(message) => Thrown("HomeError", message),
        HomeError::Io(error) => error.into(),
    }
}

fn with_file(mut value: Value, file: &Path) -> Value {
    value["file"] = json!(file);
    value
}

fn write_layer(layer: &Layer) -> Value {
    json!({ "types": layer.types, "tokens": layer.tokens, "views": layer.views, "components": layer.components, "apps": layer.apps })
}

fn read_layer(value: &Value) -> Called<Layer> {
    let components: IndexMap<String, ComponentSource> = serde_json::from_value(value["components"].clone())?;
    let text = |name: &str| value[name].as_str().unwrap_or_default().to_owned();
    Ok(Layer {
        types: text("types"),
        tokens: text("tokens"),
        views: text("views"),
        components,
        apps: serde_json::from_value::<Option<_>>(value["apps"].clone())?.unwrap_or_default(),
    })
}

fn write_brand(brand: &Brand) -> Value {
    let mut value = write_layer(&brand.files);
    value["name"] = brand.name.as_str().into();
    value["directory"] = json!(brand.directory);
    value
}

fn read_brand(value: &Value) -> Called<Option<Brand>> {
    if value.is_null() {
        return Ok(None);
    }
    Ok(Some(Brand {
        name: serde_json::from_value(value["name"].clone())?,
        directory: serde_json::from_value(value["directory"].clone())?,
        files: read_layer(value)?,
    }))
}

fn write_layers(layers: &Layers) -> Value {
    json!({ "project": layers.project, "own": write_layer(&layers.own), "brand": layers.brand.as_ref().map(write_brand) })
}

fn read_layers(value: &Value) -> Called<Layers> {
    let project: ProjectSource = serde_json::from_value(value["project"].clone())?;
    Ok(Layers { project, own: read_layer(&value["own"])?, brand: read_brand(&value["brand"])? })
}

fn write_site(site: &Site) -> Value {
    json!({
        "styles": site.styles, "margin": site.margin, "problems": site.problems, "publicDirectory": site.public_directory, "sources": site.sources,
        "files": site.files, "watched": site.watched, "brand": site.brand.as_ref().map(write_brand), "root": site.root,
    })
}

fn read_site(value: &Value) -> Called<Site> {
    Ok(Site {
        public_directory: serde_json::from_value(value["publicDirectory"].clone())?,
        files: serde_json::from_value(value["files"].clone())?,
        brand: read_brand(&value["brand"])?,
        root: serde_json::from_value(value["root"].clone())?,
        ..Site::default()
    })
}
