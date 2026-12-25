//! What the servers of the editor and of the first screen share. Both are only for this machine.

use std::io;
use std::net::Ipv4Addr;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, Bytes, HttpBody};
use axum::extract::State;
use axum::http::{HeaderMap, Method, Response, header};
use serde::Serialize;
use serde::de::DeserializeOwned;
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio::time::{Interval, interval_at};
use url::Url;

use crate::site::Asset;

/// The canvas shows component HTML in a frame of the same origin: no scripts but the editor's.
const CONTENT_SECURITY_POLICY: &str = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data: https:; \
     media-src 'self' https:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

pub const MAX_BODY: usize = 1_000_000;

/// A request that was read whole.
pub struct Request {
    pub method: Method,
    /// As a browser reads it, without `..`.
    pub url: Url,
    pub content_type: Option<String>,
    pub headers: HeaderMap,
    /// `None` if it is too large.
    pub body: Option<Bytes>,
}

impl Request {
    pub fn path(&self) -> &str {
        self.url.path()
    }

    pub fn query(&self, name: &str) -> Option<String> {
        self.url.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned())
    }
}

/// An answer that is not the one that was asked for, or what failed.
pub enum Problem {
    Answer(Response<Body>),
    Io(io::Error),
}

impl From<io::Error> for Problem {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

pub type Answer = Result<Response<Body>, Problem>;

pub trait Service: Send + Sync + 'static {
    /// It reads and writes files, so it runs in a thread where it can wait.
    fn answer(self: Arc<Self>, request: Request) -> Answer;
    /// How large what is sent to an address can be.
    fn limit(&self, path: &str) -> usize;
    fn close(&self) {}
}

/// What stops a server, and what says that it stopped.
type Stop = (oneshot::Sender<()>, JoinHandle<io::Result<()>>);

/// A server that can be closed.
pub struct Running {
    pub url: String,
    service: Arc<dyn Service>,
    is_closed: Arc<AtomicBool>,
    stop: Mutex<Option<Stop>>,
}

impl Running {
    pub async fn close(&self) {
        self.is_closed.store(true, Ordering::Relaxed);
        self.service.close();
        let stop = self.stop.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some((stop, mut server)) = stop {
            let _ = stop.send(());
            // A browser can keep a connection that it does not use.
            if tokio::time::timeout(Duration::from_millis(500), &mut server).await.is_err() {
                server.abort();
            }
        }
    }
}

/// The image of Docker has it. There, the port has to be open for Docker to publish it, which it does only in 127.0.0.1.
const IN_CONTAINER: &str = "ONESIGHT_IN_CONTAINER";

/// In this machine only. 0 takes any free port.
pub async fn listen(port: u16) -> io::Result<TcpListener> {
    let address = if std::env::var_os(IN_CONTAINER).is_some() { Ipv4Addr::UNSPECIFIED } else { Ipv4Addr::LOCALHOST };
    TcpListener::bind((address, port)).await
}

/// Who the server is for.
pub enum Access {
    /// This machine.
    Local,
    /// The people that go to this address, which arrive through a proxy.
    Public(Url),
}

struct Shared {
    service: Arc<dyn Service>,
    /// The ones that a browser can say that it is asking to, such as `http://localhost:4310`.
    origins: Vec<String>,
    is_closed: Arc<AtomicBool>,
}

pub fn serve(listener: TcpListener, access: &Access, service: Arc<dyn Service>) -> io::Result<Running> {
    let port = listener.local_addr()?.port();
    let origins = match access {
        Access::Local => vec![format!("http://127.0.0.1:{port}"), format!("http://localhost:{port}")],
        Access::Public(url) => vec![url.origin().ascii_serialization()],
    };
    let url = format!("{}/", origins[0]);
    let is_closed = Arc::new(AtomicBool::new(false));
    let shared = Arc::new(Shared { service: Arc::clone(&service), origins, is_closed: Arc::clone(&is_closed) });
    let router = Router::new().fallback(handle).with_state(shared);
    let (stop, stopped) = oneshot::channel::<()>();
    let server = axum::serve(listener, router).with_graceful_shutdown(async {
        // Also when nobody can stop it any more.
        let _ = stopped.await;
    });
    let server = tokio::spawn(server.into_future());
    Ok(Running { url, service, is_closed, stop: Mutex::new(Some((stop, server))) })
}

async fn handle(State(shared): State<Arc<Shared>>, request: axum::extract::Request) -> Response<Body> {
    // For who watches that it runs, by its own address.
    if request.uri().path() == "/healthz" {
        return send_text(200, "ok");
    }
    if !is_own(request.headers(), &shared.origins) || shared.is_closed.load(Ordering::Relaxed) {
        return send(403, "Forbidden", "text/plain; charset=utf-8");
    }
    let (parts, body) = request.into_parts();
    let address = parts.uri.path_and_query().map_or("/", |path| path.as_str());
    let Ok(url) = Url::parse(&format!("http://localhost{address}")) else { return not_found() };
    let content_type = parts.headers.get(header::CONTENT_TYPE).and_then(|value| value.to_str().ok()).map(String::from);
    let limit = shared.service.limit(url.path());
    let body = match read_body(body, limit).await {
        Ok(body) => body,
        Err(error) => return send(400, error.to_string(), "text/plain; charset=utf-8"),
    };
    let request = Request { method: parts.method, url, content_type, headers: parts.headers, body };
    let service = Arc::clone(&shared.service);
    let answer = tokio::task::spawn_blocking(move || service.answer(request)).await;
    match answer {
        Ok(Ok(response) | Err(Problem::Answer(response))) => response,
        Ok(Err(Problem::Io(error))) => failed(&error),
        Err(error) => failed(&error),
    }
}

fn failed(error: &dyn std::error::Error) -> Response<Body> {
    eprintln!("{error}");
    send(500, "Something failed", "text/plain; charset=utf-8")
}

/// Any page in the browser can reach these ports; the headers tell them apart from the editor.
fn is_own(headers: &HeaderMap, origins: &[String]) -> bool {
    let is_here = |host: &str| origins.iter().any(|own| own.split_once("://").is_some_and(|(_, own)| own == host));
    let is_origin_here = |origin: &str| origins.iter().any(|own| own == origin);
    let host = headers.get(header::HOST).and_then(|host| host.to_str().ok());
    host.is_some_and(is_here) && headers.get(header::ORIGIN).is_none_or(|origin| origin.to_str().is_ok_and(is_origin_here))
}

/// `None` if it is too large. It is read to the end anyway, so that the answer arrives.
async fn read_body(mut body: Body, limit: usize) -> Result<Option<Bytes>, axum::Error> {
    let (mut content, mut size) = (Vec::new(), 0);
    while let Some(frame) = std::future::poll_fn(|context| Pin::new(&mut body).poll_frame(context)).await {
        let Ok(data) = frame?.into_data() else { continue };
        size += data.len();
        if size <= limit {
            content.extend_from_slice(&data);
        }
    }
    Ok((size <= limit).then(|| content.into()))
}

pub fn send(status: u16, content: impl Into<Body>, kind: &str) -> Response<Body> {
    let response = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, kind)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CONTENT_SECURITY_POLICY, CONTENT_SECURITY_POLICY);
    response.body(content.into()).expect("the headers are written here")
}

pub fn send_text(status: u16, text: &'static str) -> Response<Body> {
    send(status, text, "text/plain; charset=utf-8")
}

pub fn not_found() -> Response<Body> {
    send_text(404, "Not found")
}

pub fn send_asset(asset: Option<Asset>) -> Response<Body> {
    asset.map_or_else(not_found, |asset| send(200, asset.content.into_owned(), asset.kind))
}

pub fn send_json(status: u16, value: &impl Serialize) -> Answer {
    let text = serde_json::to_string(value).map_err(io::Error::from)?;
    Ok(send(status, text, "application/json"))
}

pub fn send_error(status: u16, message: &str) -> Answer {
    send_json(status, &serde_json::json!({ "error": message }))
}

/// The body of a request, or the answer to one that is not right.
pub fn read_json<T: DeserializeOwned>(request: &Request) -> Result<T, Problem> {
    serde_json::from_slice(json_of(request)?).map_err(|error| refused(400, &error.to_string()))
}

pub fn json_of(request: &Request) -> Result<&Bytes, Problem> {
    body_of(request, "application/json", "The body must be JSON.", "The change is too large.")
}

/// With its type, a browser asks before sending it from another site.
pub fn body_of<'a>(request: &'a Request, kind: &str, wrong_kind: &str, too_large: &str) -> Result<&'a Bytes, Problem> {
    if request.content_type.as_deref() != Some(kind) {
        return Err(refused(415, wrong_kind));
    }
    request.body.as_ref().ok_or_else(|| refused(413, too_large))
}

/// To stop with an error for who asked.
pub fn refused(status: u16, message: &str) -> Problem {
    send_error(status, message).map_or_else(|problem| problem, Problem::Answer)
}

/// Messages for an open window, until it closes.
pub struct Events {
    pub messages: tokio::sync::mpsc::UnboundedReceiver<Bytes>,
    /// Runs when the window closes.
    pub on_close: Option<Box<dyn FnOnce() + Send>>,
    pub beat: Interval,
}

/// Proxies close what says nothing for a minute.
pub fn beat() -> Interval {
    const EVERY: Duration = Duration::from_secs(25);
    interval_at(tokio::time::Instant::now() + EVERY, EVERY)
}

impl Events {
    pub fn into_response(self) -> Response<Body> {
        let response = Response::builder().header(header::CONTENT_TYPE, "text/event-stream").header(header::CACHE_CONTROL, "no-store");
        // Nginx keeps the messages until there are many.
        let response = response.header("x-accel-buffering", "no");
        response.body(Body::new(self)).expect("the headers are written here")
    }
}

impl HttpBody for Events {
    type Data = Bytes;
    type Error = std::convert::Infallible;

    fn poll_frame(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Result<http_body::Frame<Bytes>, Self::Error>>> {
        let message = match self.messages.poll_recv(context) {
            Poll::Pending => self.beat.poll_tick(context).map(|_| Some(Bytes::from_static(b":\n\n"))),
            ready => ready,
        };
        message.map(|message| message.map(|message| Ok(http_body::Frame::data(message))))
    }
}

impl Drop for Events {
    fn drop(&mut self) {
        if let Some(on_close) = self.on_close.take() {
            on_close();
        }
    }
}
