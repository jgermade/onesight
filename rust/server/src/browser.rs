//! Shows components in Chromium, to photograph or check them. It is driven through a pipe,
//! with its own protocol, so nothing else has to be installed.

use std::collections::{BTreeSet, HashMap};
use std::env;
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use onesight_core::content::Fixture;
use onesight_core::project::ProjectSource;
use serde::Deserialize;
use serde_json::{Value, json};
use url::Url;

use crate::findings::Finding;
use crate::site::Site;

const MARGIN: u32 = 16;
/// Address of the page, so that those of the site's files have a place to start from. It does not exist.
const ORIGIN: &str = "http://onesight.invalid";
const MAX_SIZE: f64 = 4000.0;
/// Pages open at the same time.
const MAX_PAGES: usize = 4;
const TIMEOUT: Duration = Duration::from_secs(30);

/// The scripts that run in the page.
#[derive(Clone, Debug, Default)]
pub struct Scripts {
    pub page: String,
    /// It has its own: the checker is much larger.
    pub check: String,
}

/// A component with the data of one example.
#[derive(Clone, Debug)]
pub struct Shot {
    pub component: String,
    pub fixture: Fixture,
}

impl Shot {
    fn to_json(&self) -> Value {
        json!({ "component": self.component, "props": self.fixture.props, "slots": self.fixture.slots.clone().unwrap_or_default(), "remembers": self.fixture.remembers })
    }
}

pub struct Screenshot {
    /// PNG in base64.
    pub png: String,
    /// Addresses that the component asked for and are not in the site. Nothing is loaded from the network.
    pub blocked: BTreeSet<String>,
    pub is_cut: bool,
}

type Result<T> = std::result::Result<T, String>;

pub fn take_screenshots(project: &ProjectSource, site: &Site, shots: &[Shot], width: u32, scripts: &Scripts) -> Result<Vec<Screenshot>> {
    #[derive(Deserialize)]
    struct Size {
        width: f64,
        height: f64,
    }
    with_pages(&scripts.page, site, width, shots, |page, shot| {
        let shown = page.evaluate(&call("show", &[json!(project), json!(site.styles), shot.to_json()]))?;
        let Size { width: right, height: bottom } = serde_json::from_value(shown).map_err(|error| error.to_string())?;
        let margin = f64::from(site.margin.unwrap_or(MARGIN));
        let (width, height) = (f64::from(width).max(right.ceil() + margin), (bottom.ceil() + margin).max(1.0));
        page.evaluate(STILL)?;
        let clip = json!({ "x": 0, "y": 0, "width": width.min(MAX_SIZE), "height": height.min(MAX_SIZE), "scale": 1 });
        let image = page.call("Page.captureScreenshot", json!({ "format": "png", "clip": clip, "captureBeyondViewport": true }))?;
        let png = image["data"].as_str().unwrap_or_default().into();
        Ok(Screenshot { png, blocked: std::mem::take(&mut page.blocked), is_cut: width > MAX_SIZE || height > MAX_SIZE })
    })
}

/// Some images of the site in one, with their numbers, and the size of each one: 0 if it cannot be shown.
pub fn take_pictures(site: &Site, addresses: &[String]) -> Result<(String, Vec<[u32; 2]>)> {
    let browser = Browser::start()?;
    let mut page = Page::open(&browser, site, "images", 960)?;
    let shown = page.evaluate(&format!("({PICTURES})({})", json!(addresses)))?;
    let sizes = serde_json::from_value(shown["sizes"].clone()).map_err(|error| error.to_string())?;
    let clip = json!({ "x": 0, "y": 0, "width": 960, "height": shown["height"], "scale": 1 });
    let image = page.call("Page.captureScreenshot", json!({ "format": "png", "clip": clip, "captureBeyondViewport": true }))?;
    page.close();
    Ok((image["data"].as_str().unwrap_or_default().into(), sizes))
}

/// The squares let see what is transparent.
const PICTURES: &str = "async (addresses) => {
  document.body.style.cssText = 'margin: 0; padding: 8px; display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; font: 14px sans-serif'
  const sizes = await Promise.all(addresses.map(async (address, index) => {
    const figure = document.createElement('figure'), image = new Image(), name = document.createElement('figcaption')
    figure.style.cssText = 'margin: 0; min-width: 0'
    image.style.cssText = 'display: block; width: 100%; height: 130px; object-fit: contain; background: repeating-conic-gradient(#aaa 0 25%, #ccc 0 50%) 0 0 / 16px 16px'
    name.style.cssText = 'overflow: hidden; white-space: nowrap; text-overflow: ellipsis'
    name.textContent = `${index + 1}. ${address.split('/').at(-1)}`
    figure.append(image, name)
    document.body.append(figure)
    image.src = address
    await image.decode().catch(() => undefined)
    return [image.naturalWidth, image.naturalHeight]
  }))
  return { sizes, height: Math.ceil(document.body.getBoundingClientRect().height) }
}";

/// Takes the animations to their end, or to their start if they have none. Transitions go away: while the image is taken the
/// page has another width for a moment, and what is only for a wide one would come back little by little.
const STILL: &str = "document.head.appendChild(document.createElement('style')).textContent = '*, ::before, ::after { transition: none !important }'
for (const animation of document.getAnimations()) {
  const { endTime } = animation.effect?.getComputedTiming() ?? {}
  if (Number.isFinite(endTime)) animation.finish()
  else animation.cancel()
}";

pub fn check_accessibility(project: &ProjectSource, site: &Site, shots: &[Shot], width: u32, level: &str, scripts: &Scripts) -> Result<Vec<Vec<Finding>>> {
    with_pages(&scripts.check, site, width, shots, |page, shot| {
        let found = page.evaluate(&call("check", &[json!(project), json!(site.styles), shot.to_json(), json!(level)]))?;
        serde_json::from_value(found).map_err(|error| error.to_string())
    })
}

/// A call to one of the scripts. JSON is also JavaScript.
fn call(name: &str, arguments: &[Value]) -> String {
    let arguments = arguments.iter().map(Value::to_string).collect::<Vec<_>>().join(",");
    format!("onesight.{name}({arguments})")
}

/// Gives each shot a new page without network, in a browser that is closed at the end.
fn with_pages<T: Send>(script: &str, site: &Site, width: u32, shots: &[Shot], act: impl Fn(&mut Page<'_>, &Shot) -> Result<T> + Sync) -> Result<Vec<T>> {
    if script.is_empty() {
        return Err("This onesight was built without the scripts for the browser.".into());
    }
    let browser = Browser::start()?;
    let open = |shot: &Shot| -> Result<T> {
        let mut page = Page::open(&browser, site, &shot.component, width)?;
        page.evaluate(script)?;
        let result = act(&mut page, shot);
        page.close();
        result
    };
    let mut results = Vec::new();
    for some in shots.chunks(MAX_PAGES) {
        let found: Vec<Result<T>> = std::thread::scope(|scope| {
            let pages: Vec<_> = some.iter().map(|shot| scope.spawn(|| open(shot))).collect();
            pages.into_iter().map(|page| page.join().unwrap_or_else(|_| Err("The page failed.".into()))).collect()
        });
        for result in found {
            results.push(result?);
        }
    }
    Ok(results)
}

/// A running browser. Each page gets its own messages.
struct Browser {
    process: Child,
    input: Mutex<ChildStdin>,
    /// By session. The one of the browser itself is empty.
    listeners: Arc<Mutex<HashMap<String, Sender<Value>>>>,
    answers: Mutex<Receiver<Value>>,
    next: AtomicU64,
    profile: PathBuf,
}

impl Browser {
    fn start() -> Result<Self> {
        static COUNT: AtomicU64 = AtomicU64::new(0);
        let program = find_browser().ok_or("The browser did not start. Install Chromium or Chrome, or say where it is in ONESIGHT_BROWSER.")?;
        let failed = |error: io::Error| format!("The browser did not start: {error}");
        let profile = env::temp_dir().join(format!("onesight-browser-{}-{}", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&profile).map_err(failed)?;
        // The browser reads from the descriptor 3 and writes to the 4. The shell puts them there.
        let mut process = Command::new("/bin/sh")
            .args(["-c", "exec \"$0\" \"$@\" 3<&0 4>&1 0</dev/null 1>&2"])
            .arg(&program)
            .args(["--headless", "--remote-debugging-pipe", "--no-sandbox", "--no-first-run", "--no-default-browser-check", "--hide-scrollbars"])
            .args(["--disable-background-networking", "--disable-component-update", "--disable-extensions", "--disable-sync", "--disable-dev-shm-usage"])
            // A mouse, so that what is only for a finger is not shown.
            .arg("--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4")
            .args(["--force-color-profile=srgb", "--mute-audio", "--password-store=basic", "--use-mock-keychain"])
            .arg(format!("--user-data-dir={}", profile.display()))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(failed)?;
        let (Some(input), Some(output)) = (process.stdin.take(), process.stdout.take()) else { return Err("The browser did not start.".into()) };
        let (sender, answers) = channel();
        let listeners = Arc::new(Mutex::new(HashMap::from([(String::new(), sender)])));
        let known = Arc::clone(&listeners);
        std::thread::spawn(move || {
            for message in BufReader::new(output).split(0) {
                let Ok(message) = message else { break };
                let Ok(message) = serde_json::from_slice::<Value>(&message) else { continue };
                let session = message["sessionId"].as_str().unwrap_or_default();
                if let Some(listener) = known.lock().unwrap_or_else(PoisonError::into_inner).get(session) {
                    // Who asked may not wait any more.
                    let _ = listener.send(message);
                }
            }
            // Nobody waits for a browser that stopped.
            known.lock().unwrap_or_else(PoisonError::into_inner).clear();
        });
        Ok(Self { process, input: Mutex::new(input), listeners, answers: Mutex::new(answers), next: AtomicU64::new(1), profile })
    }

    fn send(&self, session: &str, method: &str, params: Value) -> Result<u64> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let mut message = json!({ "id": id, "method": method, "params": params });
        if !session.is_empty() {
            message["sessionId"] = session.into();
        }
        let mut input = self.input.lock().unwrap_or_else(PoisonError::into_inner);
        let written = write!(input, "{message}\0").and_then(|()| input.flush());
        written.map(|()| id).map_err(|error| format!("The browser stopped: {error}"))
    }

    fn call(&self, method: &str, params: Value) -> Result<Value> {
        let answers = self.answers.lock().unwrap_or_else(PoisonError::into_inner);
        let id = self.send("", method, params)?;
        let deadline = Instant::now() + TIMEOUT;
        loop {
            let message = next_message(&answers, deadline)?;
            if message["id"] == id {
                return result_of(message);
            }
        }
    }

    fn listen(&self, session: &str) -> Receiver<Value> {
        let (sender, receiver) = channel();
        self.listeners.lock().unwrap_or_else(PoisonError::into_inner).insert(session.into(), sender);
        receiver
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        // It may have stopped already.
        let _ = self.call("Browser.close", json!({}));
        let deadline = Instant::now() + Duration::from_secs(2);
        while matches!(self.process.try_wait(), Ok(None)) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        let _ = self.process.kill();
        let _ = self.process.wait();
        let _ = std::fs::remove_dir_all(&self.profile);
    }
}

fn next_message(messages: &Receiver<Value>, deadline: Instant) -> Result<Value> {
    messages.recv_timeout(deadline.saturating_duration_since(Instant::now())).map_err(|error| match error {
        RecvTimeoutError::Timeout => "The browser takes too long.".into(),
        RecvTimeoutError::Disconnected => "The browser did not start, or it stopped.".into(),
    })
}

fn result_of(mut message: Value) -> Result<Value> {
    match message["error"]["message"].as_str() {
        Some(error) => Err(format!("The browser failed: {error}")),
        None => Ok(message["result"].take()),
    }
}

struct Page<'a> {
    browser: &'a Browser,
    site: &'a Site,
    target: Value,
    session: String,
    messages: Receiver<Value>,
    document: String,
    is_loaded: bool,
    blocked: BTreeSet<String>,
}

impl<'a> Page<'a> {
    fn open(browser: &'a Browser, site: &'a Site, title: &str, width: u32) -> Result<Self> {
        // With what belongs to the page and not to the component, so that a check does not miss it.
        let document = format!(
            "<!DOCTYPE html><html lang=\"en\" style=\"background: white\"><head><title>{title}</title></head><body style=\"margin: {}px\"></body></html>",
            site.margin.unwrap_or(MARGIN)
        );
        let target = browser.call("Target.createTarget", json!({ "url": "about:blank" }))?["targetId"].take();
        let attached = browser.call("Target.attachToTarget", json!({ "targetId": target, "flatten": true }))?;
        let session = attached["sessionId"].as_str().unwrap_or_default().to_owned();
        let messages = browser.listen(&session);
        let mut page = Self { browser, site, target, session, messages, document, is_loaded: false, blocked: BTreeSet::new() };
        page.call("Emulation.setDeviceMetricsOverride", json!({ "width": width, "height": 800, "deviceScaleFactor": 1, "mobile": false }))?;
        // Every page shows its focus, and not only the last one that was opened.
        page.call("Emulation.setFocusEmulationEnabled", json!({ "enabled": true }))?;
        page.call("Page.enable", json!({}))?;
        page.call("Fetch.enable", json!({ "patterns": [{ "urlPattern": "*" }] }))?;
        // The one of the first page is not of this one.
        page.is_loaded = false;
        page.call("Page.navigate", json!({ "url": ORIGIN }))?;
        let deadline = Instant::now() + TIMEOUT;
        while !page.is_loaded {
            let message = next_message(&page.messages, deadline)?;
            page.notice(&message)?;
        }
        Ok(page)
    }

    /// Asks for something, and answers to what the page asks for meanwhile.
    fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        let id = self.browser.send(&self.session, method, params)?;
        let deadline = Instant::now() + TIMEOUT;
        loop {
            let message = next_message(&self.messages, deadline)?;
            if message["id"] == id {
                return result_of(message);
            }
            self.notice(&message)?;
        }
    }

    fn notice(&mut self, message: &Value) -> Result<()> {
        match message["method"].as_str() {
            Some("Page.loadEventFired") => self.is_loaded = true,
            Some("Fetch.requestPaused") => self.answer(&message["params"])?,
            _ => {}
        }
        Ok(())
    }

    /// Gives the files of the site, and nothing of the network.
    fn answer(&mut self, request: &Value) -> Result<()> {
        let (id, address) = (&request["requestId"], request["request"]["url"].as_str().unwrap_or_default());
        let url = Url::parse(address).ok();
        let is_here = url.as_ref().is_some_and(|url| url.origin().ascii_serialization() == ORIGIN);
        let path = url.as_ref().map(Url::path).unwrap_or_default();
        let file = if is_here && path == "/" {
            Some((self.document.clone().into_bytes().into(), "text/html; charset=utf-8"))
        } else if is_here {
            self.site.read_file(path).map(|file| (file.content, file.kind))
        } else {
            None
        };
        let answer = |method: &str, params: Value| self.browser.send(&self.session, method, params).map(drop);
        if address.starts_with("data:") {
            return answer("Fetch.continueRequest", json!({ "requestId": id }));
        }
        let Some((content, kind)) = file else {
            // The browser asks for the icon of the page, and not the component.
            if path != "/favicon.ico" || request["resourceType"] != "Other" {
                self.blocked.insert(if is_here { path } else { address }.into());
            }
            return self.browser.send(&self.session, "Fetch.failRequest", json!({ "requestId": id, "errorReason": "Failed" })).map(drop);
        };
        let headers = json!([{ "name": "Content-Type", "value": kind }]);
        answer("Fetch.fulfillRequest", json!({ "requestId": id, "responseCode": 200, "responseHeaders": headers, "body": BASE64_STANDARD.encode(content) }))
    }

    fn evaluate(&mut self, expression: &str) -> Result<Value> {
        let mut answer = self.call("Runtime.evaluate", json!({ "expression": expression, "awaitPromise": true, "returnByValue": true }))?;
        let problem = &answer["exceptionDetails"];
        if problem.is_object() {
            let message = problem["exception"]["description"].as_str().or(problem["text"].as_str()).unwrap_or("The page failed.");
            return Err(message.lines().next().unwrap_or_default().trim_start_matches("Error: ").into());
        }
        Ok(answer["result"]["value"].take())
    }

    fn close(self) {
        // The browser is closed after it anyway.
        let _ = self.browser.call("Target.closeTarget", json!({ "targetId": self.target }));
    }
}

/// The browser to use: the one that somebody chose, the one of Playwright or one that is
/// installed. The one of Playwright has no windows, so it starts sooner.
fn find_browser() -> Option<PathBuf> {
    if let Some(chosen) = env::var_os("ONESIGHT_BROWSER").filter(|chosen| !chosen.is_empty()) {
        return Some(chosen.into());
    }
    const NAMES: [&str; 5] = ["chrome-headless-shell", "chromium", "chromium-browser", "google-chrome", "google-chrome-stable"];
    const APPLICATIONS: [&str; 2] = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"];
    let path = env::var_os("PATH").unwrap_or_default();
    let installed = env::split_paths(&path).flat_map(|directory| NAMES.map(|name| directory.join(name)));
    find_in_playwright().or_else(|| installed.chain(APPLICATIONS.map(PathBuf::from)).find(|file| file.is_file()))
}

fn find_in_playwright() -> Option<PathBuf> {
    let home = env::var_os("HOME").map(PathBuf::from);
    let caches = [
        env::var_os("PLAYWRIGHT_BROWSERS_PATH").map(PathBuf::from),
        home.as_ref().map(|home| home.join(".cache/ms-playwright")),
        home.as_ref().map(|home| home.join("Library/Caches/ms-playwright")),
    ];
    const PROGRAMS: [&str; 4] = ["chrome-headless-shell", "chrome", "Chromium", "Google Chrome for Testing"];
    caches.into_iter().flatten().find_map(|cache| {
        let mut versions: Vec<PathBuf> =
            directories_in(&cache).filter(|path| path.file_name().is_some_and(|name| name.to_string_lossy().starts_with("chromium"))).collect();
        // The last version first, and the one without a window before the other.
        versions.sort_by_key(|path| std::cmp::Reverse((version_of(path), path.to_string_lossy().contains("headless"))));
        versions.iter().flat_map(|version| directories_in(version)).find_map(|directory| {
            let inside = ["", "Chromium.app/Contents/MacOS", "Google Chrome for Testing.app/Contents/MacOS"].map(|path| directory.join(path));
            inside.iter().flat_map(|path| PROGRAMS.map(|name| path.join(name))).find(|file| file.is_file())
        })
    })
}

fn version_of(path: &Path) -> u32 {
    path.to_string_lossy().rsplit_once('-').and_then(|(_, version)| version.parse().ok()).unwrap_or_default()
}

fn directories_in(path: &Path) -> impl Iterator<Item = PathBuf> + use<> {
    std::fs::read_dir(path).into_iter().flatten().flatten().map(|entry| entry.path()).filter(|path| path.is_dir())
}
