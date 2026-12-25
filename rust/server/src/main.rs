use std::env::ArgsOs;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;

use onesight_server::assets::{load_assets, load_scripts};
use onesight_server::exports::export_to_site;
use onesight_server::first_screen::{start_home, start_server};
use onesight_server::http::{Options, start_http};
use onesight_server::local::listen;
use onesight_server::mcp;
use onesight_server::paths::resolve;
use onesight_server::tools::Tools;
use onesight_server::workspace::Workspace;
use url::Url;

const USAGE: &str = "Usage:
  onesight <components directory> [--out <export directory>]
      MCP server over standard input and output.
  onesight <components directory> --editor [--port <port>] [--out <export directory>]
      Editor in the browser and MCP server over HTTP, in one process. It exports the code after
      every change to the directories of \"export\" in onesight.json.
  onesight <directory> --home [--port <port>]
      The projects under a directory, with their brands and apps: creates them, and opens each one in the editor.
  onesight <directory> --serve --url https://design.example.com [--port <port>]
      The same for several people, with accounts, in a server behind a proxy with that address.
  onesight <components directory> --export
      Exports to those directories once, for a build. Fails if the project has errors.
  onesight --version";

#[derive(Default)]
struct Arguments {
    directory: PathBuf,
    output: Option<PathBuf>,
    port: u16,
    is_editor: bool,
    is_home: bool,
    /// The address for the people, with `--serve`.
    url: Option<Url>,
    is_server: bool,
    is_export: bool,
}

fn read_arguments(arguments: ArgsOs) -> Result<Arguments, String> {
    let here = std::env::current_dir().map_err(|error| error.to_string())?;
    let mut read = Arguments { port: 4310, ..Arguments::default() };
    let mut directories = Vec::new();
    let mut rest = arguments.skip(1);
    while let Some(argument) = rest.next() {
        let text = argument.to_string_lossy().into_owned();
        let (name, given) = text.split_once('=').map_or((text.as_str(), None), |(name, value)| (name, Some(value.to_owned())));
        let mut value =
            || given.clone().or_else(|| rest.next().map(|value| value.to_string_lossy().into_owned())).ok_or_else(|| format!("{name} needs a value."));
        match name {
            "--editor" => read.is_editor = true,
            "--home" => read.is_home = true,
            "--serve" => read.is_server = true,
            "--url" => {
                let url = value()?;
                read.url = Some(Url::parse(&url).map_err(|_| format!("\"{url}\" is not an address."))?);
            }
            "--export" => read.is_export = true,
            "--out" => read.output = Some(resolve(&here, value()?)),
            "--port" => {
                let port = value()?;
                read.port = port.parse().map_err(|_| format!("\"{port}\" is not a port."))?;
            }
            _ if name.starts_with('-') => return Err(format!("There is no option \"{name}\".")),
            _ => directories.push(resolve(&here, argument)),
        }
    }
    let [directory] = directories.as_slice() else { return Err("One components directory is needed.".into()) };
    if !directory.is_dir() {
        return Err(format!("\"{}\" is not a directory.", directory.display()));
    }
    if read.is_server != read.url.is_some() {
        return Err("--serve and --url go together.".into());
    }
    read.directory.clone_from(directory);
    Ok(read)
}

fn main() -> ExitCode {
    match std::env::args().nth(1).as_deref() {
        Some("--version") => {
            println!("onesight {}", env!("CARGO_PKG_VERSION"));
            return ExitCode::SUCCESS;
        }
        Some("--help") => {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        _ => {}
    }
    let arguments = match read_arguments(std::env::args_os()) {
        Ok(arguments) => arguments,
        Err(message) => {
            eprintln!("{message}\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    let result = if arguments.is_export {
        export(&arguments)
    } else if arguments.is_editor || arguments.is_home || arguments.is_server {
        serve(&arguments)
    } else {
        answer_input(arguments)
    };
    result.unwrap_or_else(|error| {
        eprintln!("{error}");
        ExitCode::from(2)
    })
}

fn export(Arguments { directory, .. }: &Arguments) -> io::Result<ExitCode> {
    let exported = export_to_site(directory)?;
    for text in exported.errors.iter().chain(&exported.problems).chain(&exported.warnings) {
        eprintln!("{text}");
    }
    println!("{} files changed.", exported.changed.len());
    Ok(if exported.errors.is_empty() && exported.problems.is_empty() { ExitCode::SUCCESS } else { ExitCode::FAILURE })
}

#[tokio::main]
async fn serve(Arguments { directory, output, port, is_home, url, .. }: &Arguments) -> io::Result<ExitCode> {
    let options = Options { output: output.clone(), scripts: Arc::new(load_scripts(None)), assets: Arc::new(load_assets(None)?), home: None };
    let listener = listen(*port).await.map_err(|error| match error.kind() {
        io::ErrorKind::AddrInUse => io::Error::other(format!("Port {port} is in use. Choose another with --port.")),
        _ => error,
    })?;
    let server = if let Some(url) = url {
        let (server, code) = start_server(directory, listener, url.clone(), options).await?;
        println!("Server: {} (port {port})", server.url);
        if let Some(code) = code {
            println!("It has no administrator yet. Go to {}login and use this code, in the next hour:\n{code}", server.url);
        }
        server
    } else if *is_home {
        let server = start_home(directory, listener, options).await?;
        println!("Projects: {}", server.url);
        server
    } else {
        let server = start_http(directory, listener, options).await?;
        println!("Editor: {0}\nMCP:    {0}mcp", server.url);
        server
    };
    until_stopped().await?;
    server.close().await;
    Ok(ExitCode::SUCCESS)
}

/// Until somebody stops it from the keyboard, or a container does.
async fn until_stopped() -> io::Result<()> {
    #[cfg(unix)]
    {
        let mut asked = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
        tokio::select! {
            stopped = tokio::signal::ctrl_c() => stopped,
            _ = asked.recv() => Ok(()),
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c().await
}

/// One message per line, answered in order: a change can count on the one before it.
fn answer_input(Arguments { directory, output, .. }: Arguments) -> io::Result<ExitCode> {
    let tools = Tools { workspace: Arc::new(Workspace::new(directory)), output, scripts: Arc::new(load_scripts(None)), selections: None };
    let mut printer = io::stdout().lock();
    for line in io::stdin().lock().split(b'\n') {
        let line = line?;
        if line.trim_ascii().is_empty() {
            continue;
        }
        if let Some(answer) = mcp::answer(&tools, &line) {
            writeln!(printer, "{answer}")?;
            printer.flush()?;
        }
    }
    Ok(ExitCode::SUCCESS)
}
