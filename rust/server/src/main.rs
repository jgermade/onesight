use std::env::ArgsOs;
use std::io::{self, BufRead, IsTerminal, Write};
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;

use onesight_server::assets::{load_assets, load_scripts};
use onesight_server::create::{self, Asker, CreateError, Wanted, decide, find_design, package_manager};
use onesight_server::exports::export_to_site;
use onesight_server::first_screen::{rest_from_confirming, start_home, start_server};
use onesight_server::http::{Options, start_http};
use onesight_server::local::listen;
use onesight_server::mcp;
use onesight_server::paths::resolve;
use onesight_server::tools::Tools;
use onesight_server::turning::{APP, TurnedDesign, turn_design};
use onesight_server::updates::install::{install_update, wait_for_updates};
use onesight_server::uploads::LASTS;
use onesight_server::workspace::Workspace;
use url::Url;

const USAGE: &str = "Usage:
  onesight
      Opens the editor of the design that is in this directory.
  onesight create [<directory>]
      A new project with its first pages, or a design in the one that is there. See: onesight create --help
  onesight <components directory> [--out <export directory>]
      MCP server over standard input and output.
  onesight <components directory> --editor [--port <port>] [--out <export directory>]
      Editor in the browser and MCP server over HTTP, in one process. It exports the code after
      every change to the directories of \"export\" in onesight.json.
  onesight <directory> --home [--port <port>]
      The projects under a directory, with their brands and apps: creates them, and opens each one in the editor.
  onesight <directory> --serve --url https://design.example.com [--port <port>]
      The same for several people, with accounts, in a server behind a proxy with that address.
  onesight <directory> --no-confirm
      Lets the administrators of that server go on for ten minutes without confirming that it is them,
      for a lost passkey or a mail server that does not work.
  onesight <components directory> --export
      Exports to those directories once, for a build. Fails if the project has errors.
  onesight <components directory> --to-apps [--app <name>]
      Turns its views into the states of an app, called \"web\" if there is no other name. What is exported stays the same.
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
    is_resting: bool,
    is_turning: bool,
    /// The name of the app, with `--to-apps`.
    app: Option<String>,
    /// Opens the browser too, in this part of the editor.
    shown: Option<&'static str>,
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
            "--no-confirm" => read.is_resting = true,
            "--export" => read.is_export = true,
            "--to-apps" => read.is_turning = true,
            "--app" => read.app = Some(value()?),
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
    if read.app.is_some() && !read.is_turning {
        return Err("--app goes with --to-apps.".into());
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
        // Only the chart runs them.
        Some("updater") => return in_cluster(wait_for_updates()),
        Some("install-update") => return in_cluster(install_update()),
        Some("create") => return answer(create()),
        None => return answer(open_design()),
        _ => {}
    }
    let arguments = match read_arguments(std::env::args_os()) {
        Ok(arguments) => arguments,
        Err(message) => {
            eprintln!("{message}\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    let result = if arguments.is_resting {
        rest_from_confirming(&arguments.directory).map(|()| {
            println!("Nothing has to be confirmed for ten minutes.");
            ExitCode::SUCCESS
        })
    } else if arguments.is_turning {
        turn(&arguments)
    } else if arguments.is_export {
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

fn in_cluster(result: Result<(), String>) -> ExitCode {
    result.map_or_else(
        |error| {
            eprintln!("{error}");
            ExitCode::FAILURE
        },
        |()| ExitCode::SUCCESS,
    )
}

fn answer(result: Result<ExitCode, CreateError>) -> ExitCode {
    result.unwrap_or_else(|error| {
        match error {
            CreateError::Refused(message) => eprintln!("{message}"),
            CreateError::Io(error) => eprintln!("{error}"),
        }
        ExitCode::from(2)
    })
}

fn is_terminal() -> bool {
    io::stdin().is_terminal() && io::stdout().is_terminal()
}

fn create() -> Result<ExitCode, CreateError> {
    let arguments: Vec<String> = std::env::args().skip(2).collect();
    if arguments.iter().any(|argument| argument == "--help") {
        println!("{}", create::USAGE);
        return Ok(ExitCode::SUCCESS);
    }
    let wanted = Wanted::read(arguments).map_err(|message| CreateError::Refused(format!("{message}\n{}", create::USAGE)))?;
    let (mut input, mut output) = (io::stdin().lock(), io::stdout());
    let mut asker = Asker { input: &mut input, output: &mut output, is_quiet: wanted.is_quiet || !is_terminal() };
    let plan = decide(&wanted, &std::env::current_dir()?, &mut asker)?;
    let is_connected = plan.is_new() || asker.confirm("\nAdd \"npm run design\" to package.json, and the design to .mcp.json for assistants?")?;
    let manager = package_manager(&plan.directory, std::env::var("npm_config_user_agent").ok().as_deref());
    let is_installed = is_connected
        && match wanted.is_installed {
            Some(is_installed) => is_installed,
            None => asker.confirm(&format!("Install the packages with {manager}?"))?,
        };
    let created = plan.write(is_connected)?;
    println!("\nThe design is in {}", created.design.display());
    for note in &created.notes {
        println!("{note}");
    }
    if is_installed {
        println!();
        let is_done = std::process::Command::new(manager).arg("install").current_dir(&plan.directory).status().is_ok_and(|status| status.success());
        if !is_done {
            println!("\nThe packages are not installed. In {}: {manager} install", plan.directory.display());
        }
    }
    println!("\nIn {}:", plan.directory.display());
    if is_connected && !is_installed {
        println!("  {manager} install");
    }
    println!("  {}   the editor", if is_connected { "npm run design" } else { "npx 1sight    " });
    if plan.is_new() && plan.kind != create::Kind::Components {
        println!("  npm run dev      the site, which follows the editor");
    }
    if wanted.is_open == Some(false) || !is_terminal() {
        return Ok(ExitCode::SUCCESS);
    }
    println!();
    Ok(edit(created.design, Some(if plan.kind == create::Kind::Components { "" } else { "#home" }))?)
}

fn open_design() -> Result<ExitCode, CreateError> {
    Ok(edit(find_design(&std::env::current_dir()?)?, is_terminal().then_some(""))?)
}

/// The editor, in the first port that is free, and in the browser if somebody is there to see it.
fn edit(directory: PathBuf, shown: Option<&'static str>) -> io::Result<ExitCode> {
    let port = (4310..4330).find(|port| std::net::TcpListener::bind(("127.0.0.1", *port)).is_ok()).unwrap_or(4310);
    serve(&Arguments { directory, port, is_editor: true, shown, ..Arguments::default() })
}

/// Without a browser the address is in the terminal.
fn show(address: &str) {
    let program = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    let none = std::process::Stdio::null;
    if let Ok(mut child) = std::process::Command::new(program).arg(address).stdin(none()).stdout(none()).stderr(none()).spawn() {
        std::thread::spawn(move || child.wait());
    }
}

fn export(Arguments { directory, .. }: &Arguments) -> io::Result<ExitCode> {
    let exported = export_to_site(directory)?;
    for text in exported.errors.iter().chain(&exported.problems).chain(&exported.warnings) {
        eprintln!("{text}");
    }
    println!("{} files changed.", exported.changed.len());
    Ok(if exported.errors.is_empty() && exported.problems.is_empty() { ExitCode::SUCCESS } else { ExitCode::FAILURE })
}

fn turn(Arguments { directory, app, .. }: &Arguments) -> io::Result<ExitCode> {
    match turn_design(directory, app.as_deref().unwrap_or(APP))? {
        Err(problem) => {
            eprintln!("{problem}\nNothing was changed.");
            Ok(ExitCode::FAILURE)
        }
        Ok(TurnedDesign { written, deleted, notes }) => {
            println!("{} files written and {} deleted.", written.len(), deleted.len());
            notes.iter().for_each(|note| println!("{note}"));
            Ok(ExitCode::SUCCESS)
        }
    }
}

#[tokio::main]
async fn serve(Arguments { directory, output, port, is_home, shown, url, .. }: &Arguments) -> io::Result<ExitCode> {
    let options = Options {
        output: output.clone(),
        scripts: Arc::new(load_scripts(None)),
        assets: Arc::new(load_assets(None)?),
        home: None,
        address: None,
        prefix: String::new(),
        publisher: None,
        uploads_last: LASTS,
    };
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
        if let Some(place) = shown {
            show(&format!("{}{place}", server.url));
        }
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
    let tools = Tools {
        workspace: Arc::new(Workspace::new(directory)),
        output,
        scripts: Arc::new(load_scripts(None)),
        selections: None,
        uploads: None,
        publisher: None,
    };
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
