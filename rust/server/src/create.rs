//! `onesight create`: a new project with its first pages, or a design in a project that is already there.

use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};

use indexmap::IndexSet;
use onesight_export::Target;
use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::entries::{DEPTH, find_entries};
use crate::exports::export_to_site;
use crate::files::{Texts, write_files};
use crate::paths::{children, folder_for, read_optional};
use crate::settings::{SETTINGS, is_language};

pub const USAGE: &str = "Usage:
  onesight create [<directory>] [--kind web|application|components] [--with astro|vue|react|svelte|jq79]
      [--languages en,es] [--yes] [--no-install] [--no-open]
      A new project with its first pages, or a design in the project that is in that directory.
      It asks what is not said. With --yes, or without a terminal, it chooses the usual.";

/// What a design is for, with the word of the command line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Web,
    Application,
    Components,
}

const KINDS: [(&str, Kind, &str); 3] = [
    ("web", Kind::Web, "A website"),
    ("application", Kind::Application, "An application"),
    ("components", Kind::Components, "Only components, for pages that are written in code"),
];
const TARGETS: [(&str, Target, &str, &str); 5] = [
    ("astro", Target::Astro, "Astro", "astro"),
    ("vue", Target::Vue, "Vue", "vue"),
    ("react", Target::React, "React", "react"),
    ("svelte", Target::Svelte, "Svelte", "svelte"),
    ("jq79", Target::Jq79, "jq79", "jq79"),
];
/// What a new project installs. A test compares them with the ones that this repository is tested with.
pub const PACKAGES: [(&str, &str); 13] = [
    ("astro", "^7.5.3"),
    ("vite", "^8.4.6"),
    ("vue", "^3.5.48"),
    ("@vitejs/plugin-vue", "^6.1.2"),
    ("react", "^19.3.1"),
    ("react-dom", "^19.3.1"),
    ("@types/react", "^19.3.4"),
    ("@types/react-dom", "^19.3.0"),
    // Only here: the tests build without it, as it is for the changes while the site is open.
    ("@vitejs/plugin-react", "^6.4.0"),
    ("svelte", "^5.63.0"),
    ("@sveltejs/vite-plugin-svelte", "^7.4.0"),
    ("jq79", "^0.9.2"),
    ("1sight", concat!("^", env!("CARGO_PKG_VERSION"))),
];

fn targets_of(kind: Kind) -> Vec<Target> {
    match kind {
        Kind::Web => vec![Target::Astro],
        Kind::Application => vec![Target::Vue, Target::React, Target::Svelte],
        Kind::Components => TARGETS.iter().map(|(_, target, ..)| *target).collect(),
    }
}

/// What the command line says. The rest is asked.
#[derive(Clone, Debug, Default)]
pub struct Wanted {
    pub directory: Option<String>,
    pub kind: Option<Kind>,
    pub target: Option<Target>,
    pub languages: Option<Vec<String>>,
    /// Nobody is there to answer.
    pub is_quiet: bool,
    pub is_installed: Option<bool>,
    pub is_open: Option<bool>,
}

impl Wanted {
    /// Reads what goes after `create`.
    pub fn read(arguments: impl IntoIterator<Item = String>) -> Result<Self, String> {
        let mut wanted = Self::default();
        let mut rest = arguments.into_iter();
        while let Some(argument) = rest.next() {
            let (name, given) = argument.split_once('=').map_or((argument.as_str(), None), |(name, value)| (name, Some(value.to_owned())));
            let mut value = || given.clone().or_else(|| rest.next()).ok_or_else(|| format!("{name} needs a value."));
            match name {
                "--kind" => {
                    let text = value()?;
                    let found = KINDS.iter().find(|(word, ..)| *word == text || *word == "application" && text == "app");
                    wanted.kind = Some(found.ok_or_else(|| format!("There is no kind \"{text}\": it is web, application or components."))?.1);
                }
                "--with" => {
                    let text = value()?;
                    let found = TARGETS.iter().find(|(word, ..)| *word == text);
                    wanted.target = Some(found.ok_or_else(|| format!("There is no \"{text}\": it is astro, vue, react, svelte or jq79."))?.1);
                }
                "--languages" => wanted.languages = Some(read_languages(&value()?)?),
                "--yes" | "-y" => wanted.is_quiet = true,
                "--no-install" => wanted.is_installed = Some(false),
                "--no-open" => wanted.is_open = Some(false),
                _ if name.starts_with('-') => return Err(format!("There is no option \"{name}\".")),
                _ if wanted.directory.is_some() => return Err("Give it only one directory.".into()),
                _ => wanted.directory = Some(argument.clone()),
            }
        }
        Ok(wanted)
    }
}

fn read_languages(text: &str) -> Result<Vec<String>, String> {
    let languages: IndexSet<String> = text.split([',', ' ']).filter(|code| !code.is_empty()).map(String::from).collect();
    match languages.iter().find(|code| !is_language(code)) {
        Some(code) => Err(format!("\"{code}\" is not the code of a language, such as en or pt-BR.")),
        None if languages.is_empty() => Err("At least one language is needed.".into()),
        None => Ok(languages.into_iter().collect()),
    }
}

/// Everything decided, before writing anything.
#[derive(Clone, Debug)]
pub struct Plan {
    pub directory: PathBuf,
    pub name: String,
    pub kind: Kind,
    pub target: Target,
    pub languages: Vec<String>,
    /// The `package.json` of the project that was there.
    package: Option<String>,
}

/// Why it does not go on.
#[derive(Debug)]
pub enum CreateError {
    Refused(String),
    Io(io::Error),
}

impl From<io::Error> for CreateError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

fn refuse<T>(message: impl Into<String>) -> Result<T, CreateError> {
    Err(CreateError::Refused(message.into()))
}

/// Who answers what the command line does not say.
pub struct Asker<'a> {
    pub input: &'a mut dyn BufRead,
    pub output: &'a mut dyn Write,
    pub is_quiet: bool,
}

impl Asker<'_> {
    /// A line, or what is usual if it is empty. It asks again while `read` does not take it.
    pub fn ask<T>(&mut self, question: &str, usual: &str, read: impl Fn(&str) -> Result<T, String>) -> Result<T, CreateError> {
        loop {
            let mut line = String::new();
            if !self.is_quiet {
                write!(self.output, "{question} [{usual}] ")?;
                self.output.flush()?;
                if self.input.read_line(&mut line)? == 0 {
                    return refuse("Nothing was created.");
                }
            }
            let answer = Some(line.trim()).filter(|line| !line.is_empty()).unwrap_or(usual);
            match read(answer) {
                Ok(value) => return Ok(value),
                Err(problem) if self.is_quiet => return refuse(problem),
                Err(problem) => writeln!(self.output, "{problem}")?,
            }
        }
    }

    /// One of several, by its number or its word. With only one there is nothing to ask.
    fn choose<T: Copy>(&mut self, question: &str, options: &[(&str, T, &str)], usual: usize) -> Result<T, CreateError> {
        if let [(_, only, _)] = options {
            return Ok(*only);
        }
        if !self.is_quiet {
            writeln!(self.output, "\n{question}")?;
            for (index, (_, _, shown)) in options.iter().enumerate() {
                writeln!(self.output, "  {}. {shown}", index + 1)?;
            }
        }
        self.ask("Number:", &(usual + 1).to_string(), |answer| {
            let index = answer.parse::<usize>().ok().and_then(|number| number.checked_sub(1));
            let found = index.and_then(|index| options.get(index)).or_else(|| options.iter().find(|(word, ..)| word.eq_ignore_ascii_case(answer)));
            found.map(|(_, value, _)| *value).ok_or_else(|| format!("Write a number from 1 to {}.", options.len()))
        })
    }

    pub fn confirm(&mut self, question: &str) -> Result<bool, CreateError> {
        self.ask(question, "yes", |answer| match answer.to_lowercase().as_str() {
            "y" | "yes" => Ok(true),
            "n" | "no" => Ok(false),
            _ => Err("Write yes or no.".into()),
        })
    }
}

/// Decides what to create, and asks what is not said. It writes nothing.
pub fn decide(wanted: &Wanted, here: &Path, asker: &mut Asker) -> Result<Plan, CreateError> {
    let is_here = wanted.directory.is_none() && here.join("package.json").exists();
    let directory = match &wanted.directory {
        Some(directory) => here.join(directory),
        None if is_here => here.into(),
        None if asker.is_quiet => return refuse("Give it a name, as in: create my-site"),
        None => here.join(asker.ask("Name of the project:", "my-site", |name| match folder_for(name) {
            name if name.is_empty() => Err("It needs a name.".into()),
            name => Ok(name),
        })?),
    };
    let package = read_optional(&directory.join("package.json"))?;
    let mut installed: Vec<String> = Vec::new();
    if let Some(text) = &package {
        let Ok(Value::Object(package)) = serde_json::from_str(text) else { return refuse("The package.json that is there cannot be read.") };
        let names = |key: &str| package.get(key).and_then(Value::as_object).into_iter().flat_map(Map::keys).cloned().collect::<Vec<_>>();
        installed = [names("dependencies"), names("devDependencies")].concat();
        if let Some(entry) = find_entries(&directory, DEPTH)?.entries.first() {
            let path = if entry.path.is_empty() { "." } else { &entry.path };
            return refuse(format!("This project already has a design, in \"{path}\". To open it: npx 1sight"));
        }
    } else if directory.exists() && !(directory.is_dir() && children(&directory)?.iter().all(|child| child.name == ".git")) {
        return refuse(format!("There is already something in \"{}\", without a package.json.", directory.display()));
    }

    let kind = match wanted.kind {
        Some(kind) => kind,
        // One option of the command line can say the other.
        None => {
            let kinds: Vec<_> = KINDS.into_iter().filter(|(_, kind, _)| wanted.target.is_none_or(|target| targets_of(*kind).contains(&target))).collect();
            // A project that is there has its pages.
            let usual = if package.is_some() { kinds.len() - 1 } else { 0 };
            asker.choose("What do you want to draw?", &kinds, usual)?
        }
    };
    let options: Vec<_> = TARGETS.iter().filter(|(_, target, ..)| targets_of(kind).contains(target)).collect();
    let target = match wanted.target {
        Some(target) if targets_of(kind).contains(&target) => target,
        Some(_) => return refuse(format!("That kind is made with {}.", options.iter().map(|(word, ..)| *word).collect::<Vec<_>>().join(", "))),
        None => {
            // Astro first: a site made with it can have any of the others for some parts.
            let usual = options.iter().position(|(.., name)| installed.iter().any(|installed| installed == name));
            let shown: Vec<_> = options.iter().map(|(word, target, shown, _)| (*word, *target, *shown)).collect();
            match usual {
                Some(at) if package.is_some() => {
                    writeln!(asker.output, "This project uses {}.", shown[at].2)?;
                    shown[at].1
                }
                _ => asker.choose("With what?", &shown, 0)?,
            }
        }
    };
    let languages = match &wanted.languages {
        Some(languages) => languages.clone(),
        None if kind == Kind::Components => Vec::new(),
        None => asker.ask("\nLanguages, with the main one first, as in \"en, es\":", "en", read_languages)?,
    };
    let folder = std::path::absolute(&directory)?.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(Plan { directory, name: folder, kind, target, languages, package })
}

macro_rules! starter {
    ($($path:literal),* $(,)?) => { [$(($path, include_str!(concat!("../starter/design/", $path)))),*] };
}

/// What was created, for who asked for it.
#[derive(Debug, Serialize)]
pub struct Created {
    pub design: PathBuf,
    /// What there is to look at in the export.
    pub notes: Vec<String>,
}

impl Plan {
    pub fn is_new(&self) -> bool {
        self.package.is_none()
    }

    /// Writes everything, and exports the code for the first time. `is_connected`: also in the files of a project that was there.
    pub fn write(&self, is_connected: bool) -> Result<Created, CreateError> {
        let is_free = |path: &&str| children(&self.directory.join(path)).is_ok_and(|children| children.is_empty()) || !self.directory.join(path).exists();
        let Some(design) = ["design", "onesight"].into_iter().find(is_free) else {
            return refuse("There are already a \"design\" and an \"onesight\" in the project.");
        };
        let Some(code) = ["src/design", "src/onesight"].into_iter().find(is_free) else {
            return refuse("There are already a \"src/design\" and a \"src/onesight\" in the project.");
        };
        let mut files = self.design_files(design, code);
        if self.is_new() {
            files.extend(self.project_files(design, code));
        } else {
            files.extend(self.connection(design, is_connected)?);
        }
        let texts: Texts = files.into_iter().map(|(path, text)| (path.into(), Some(text))).collect();
        std::fs::create_dir_all(&self.directory)?;
        write_files(&self.directory, texts.iter().map(|(file, text)| (file, text.as_deref())))?;
        let design = self.directory.join(design);
        let exported = export_to_site(&design)?;
        Ok(Created { design, notes: [exported.errors, exported.problems, exported.warnings].concat() })
    }

    fn design_files(&self, design: &str, code: &str) -> Vec<(String, String)> {
        let has_app = self.kind != Kind::Components;
        let mut settings = json!({ "name": self.name });
        if self.is_new() || self.directory.join("public").is_dir() {
            settings["public"] = "../public".into();
        }
        if has_app {
            settings["margin"] = 0.into();
        }
        if !self.languages.is_empty() {
            settings["content"] = json!({ "path": "texts/{language}", "languages": self.languages });
        }
        let to = format!("../{code}");
        settings["export"] = json!({ word_of(self.target): match self.kind {
            Kind::Web => json!({ "to": to, "as": "web", "pages": "../src/pages" }),
            Kind::Application => json!({ "to": to, "as": "application", "router": "history" }),
            Kind::Components => to.into(),
        } });
        let mut files = vec![(format!("{design}/{SETTINGS}"), format!("{settings:#}\n"))];
        let card = starter!["feature-card/feature-card.html", "feature-card/feature-card.css", "feature-card/feature-card.fixtures.json"];
        files.extend(card.map(|(path, text)| (format!("{design}/{path}"), text.into())));
        let tokens = include_str!("../starter/design/tokens.css");
        if !has_app {
            files.push((format!("{design}/tokens.css"), tokens.into()));
            return files;
        }
        files.push((format!("{design}/tokens.css"), format!("{tokens}{}", include_str!("../starter/page.css"))));
        let app = starter![
            "types.ts",
            "web/web.app.json",
            "site-layout/site-layout.html",
            "site-layout/site-layout.css",
            "site-layout/site-layout.fixtures.json",
            "web/home.html",
            "web/home.css",
            "web/home.fixtures.json",
            "web/about.html",
            "web/about.css",
            "web/about.fixtures.json",
        ];
        files.extend(app.map(|(path, text)| (format!("{design}/{path}"), text.into())));
        // They are in English, whatever the first language is.
        let written = self.languages.iter().enumerate().filter(|(index, language)| *index == 0 || *language == "en");
        for (_, language) in written {
            let texts = starter!["texts/layout.yml", "texts/home.yml", "texts/about.yml"];
            for (path, text) in texts {
                // JSON is YAML too, whatever the name is.
                let name = if path == "texts/layout.yml" { format!("name: {}\n", json!(self.name)) } else { String::new() };
                files.push((format!("{design}/{}", path.replacen("texts/", &format!("texts/{language}/"), 1)), format!("{name}{text}")));
            }
        }
        files
    }

    /// What a project that did not exist needs around the design.
    fn project_files(&self, design: &str, code: &str) -> Vec<(String, String)> {
        let is_site = self.kind != Kind::Components;
        let runner = if self.target == Target::Astro { "astro" } else { "vite" };
        let mut scripts = json!({ "design": format!("1sight {design} --editor") });
        if is_site {
            scripts["dev"] = format!("{runner} dev").into();
            scripts["build"] = format!("1sight {design} --export && {runner} build").into();
            scripts["preview"] = format!("{runner} preview").into();
        } else {
            scripts["build"] = format!("1sight {design} --export").into();
        }
        let (used, tools): (&[&str], &[&str]) = match self.target {
            Target::Astro => (&["astro"], &[]),
            Target::Vue => (&["vue"], &["@vitejs/plugin-vue"]),
            Target::React => (&["react", "react-dom"], &["@types/react", "@types/react-dom", "@vitejs/plugin-react"]),
            Target::Svelte => (&["svelte"], &["@sveltejs/vite-plugin-svelte"]),
            Target::Jq79 => (&["jq79"], &[]),
        };
        let mut tools: Vec<&str> = if is_site { tools.to_vec() } else { tools.iter().copied().filter(|name| name.starts_with("@types/")).collect() };
        tools.push("1sight");
        if runner == "vite" && is_site {
            tools.push("vite");
        }
        let versions = |names: &[&str]| Value::Object(names.iter().map(|name| ((*name).to_owned(), version_of(name).into())).collect());
        let name = folder_for(&self.name);
        let package = json!({
            "name": if name.is_empty() { "my-site" } else { &name },
            "private": true,
            "type": "module",
            "scripts": scripts,
            "dependencies": versions(used),
            "devDependencies": versions(&tools),
        });
        let mut files = vec![
            ("package.json".into(), format!("{package:#}\n")),
            (".gitignore".into(), "node_modules/\ndist/\n.astro/\n.env\n".into()),
            (".mcp.json".into(), format!("{:#}\n", json!({ "mcpServers": { "onesight": server(design) } }))),
            ("README.md".into(), self.readme(design, code)),
            ("public/.gitkeep".into(), String::new()),
        ];
        if self.kind == Kind::Web {
            files.push(("astro.config.mjs".into(), "import { defineConfig } from 'astro/config'\n\n// With the address of the site, its pages can say it: site: 'https://example.com'\nexport default defineConfig({})\n".into()));
            files.push(("tsconfig.json".into(), "{\n  \"extends\": \"astro/tsconfigs/strict\"\n}\n".into()));
        }
        if self.kind == Kind::Application {
            files.extend(self.application_files(code));
        }
        files
    }

    fn application_files(&self, code: &str) -> Vec<(String, String)> {
        let code = code.replacen("src/", "./", 1);
        let (main, text, plugin) = match self.target {
            Target::React => (
                "src/main.tsx",
                format!(
                    "import {{ StrictMode }} from 'react'\nimport {{ createRoot }} from 'react-dom/client'\nimport App from '{code}/App'\nimport '{code}/tokens.css'\n\ncreateRoot(document.getElementById('app')!).render(<StrictMode><App /></StrictMode>)\n"
                ),
                "import react from '@vitejs/plugin-react'",
            ),
            Target::Svelte => (
                "src/main.ts",
                format!(
                    "import {{ mount }} from 'svelte'\nimport App from '{code}/App.svelte'\nimport '{code}/tokens.css'\n\nmount(App, {{ target: document.getElementById('app')! }})\n"
                ),
                "import { svelte } from '@sveltejs/vite-plugin-svelte'",
            ),
            _ => (
                "src/main.ts",
                format!("import {{ createApp }} from 'vue'\nimport App from '{code}/App.vue'\nimport '{code}/tokens.css'\n\ncreateApp(App).mount('#app')\n"),
                "import vue from '@vitejs/plugin-vue'",
            ),
        };
        let title = self.name.replace('&', "&amp;").replace('<', "&lt;");
        let language = self.languages.first().map_or("en", String::as_str);
        let mut options =
            json!({ "strict": true, "noEmit": true, "target": "ES2023", "module": "ESNext", "moduleResolution": "Bundler", "types": ["vite/client"] });
        if self.target == Target::React {
            options["jsx"] = "react-jsx".into();
        }
        vec![
            (main.into(), text),
            (
                "index.html".into(),
                format!(
                    "<!doctype html>\n<html lang=\"{language}\">\n  <head>\n    <meta charset=\"utf-8\">\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n    <title>{title}</title>\n  </head>\n  <body>\n    <div id=\"app\"></div>\n    <script type=\"module\" src=\"/{main}\"></script>\n  </body>\n</html>\n"
                ),
            ),
            (
                "vite.config.js".into(),
                format!("{plugin}\nimport {{ defineConfig }} from 'vite'\n\nexport default defineConfig({{ plugins: [{}()] }})\n", word_of(self.target)),
            ),
            ("tsconfig.json".into(), format!("{:#}\n", json!({ "compilerOptions": options, "include": ["src"] }))),
        ]
    }

    fn readme(&self, design: &str, code: &str) -> String {
        let mut commands = "npm run design   # the editor, which writes the code after every change\n".to_owned();
        if self.kind != Kind::Components {
            commands += "npm run dev      # the site, which follows it\nnpm run build    # the site to publish, in dist/\n";
        }
        format!(
            "# {}\n\nIts design is made with [1sight](https://github.com/jgermade/1sight).\n\n```sh\n{commands}```\n\n- `{design}/` is the design. Change it in the editor, by hand or with an assistant.\n- `{code}/` is the code that comes out of it. 1sight writes it, so do not change it by hand. The files `*.code.ts` there are yours.\n- `.mcp.json` tells assistants, such as Claude Code, how to reach the design.\n",
            self.name
        )
    }

    /// What changes in a project that was there: a script, a dependency and the server for assistants.
    fn connection(&self, design: &str, is_wanted: bool) -> Result<Vec<(String, String)>, CreateError> {
        let Some(package) = self.package.as_ref().filter(|_| is_wanted) else { return Ok(Vec::new()) };
        let mut files = Vec::new();
        let script = format!("1sight {design} --editor").into();
        let changed = with_entries(package, &[("scripts", "design", script), ("devDependencies", "1sight", version_of("1sight").into())]);
        files.extend(changed.map(|text| ("package.json".to_owned(), text)));
        let servers = read_optional(&self.directory.join(".mcp.json"))?.unwrap_or_else(|| "{}\n".into());
        files.extend(with_entries(&servers, &[("mcpServers", "onesight", server(design))]).map(|text| (".mcp.json".to_owned(), text)));
        Ok(files)
    }
}

fn word_of(target: Target) -> &'static str {
    TARGETS.iter().find(|(_, other, ..)| *other == target).map_or("", |(word, ..)| word)
}

fn version_of(name: &str) -> &'static str {
    PACKAGES.iter().find(|(other, _)| *other == name).map_or("*", |(_, version)| version)
}

fn server(design: &str) -> Value {
    json!({ "command": "npx", "args": ["1sight", design] })
}

/// Some JSON with more members in its objects, with the indentation that it has. What it already has stays. Nothing if it cannot be read.
fn with_entries(text: &str, entries: &[(&str, &str, Value)]) -> Option<String> {
    let mut json: Value = serde_json::from_str(text).ok()?;
    for (group, name, value) in entries {
        let group = json.as_object_mut()?.entry(*group).or_insert_with(|| json!({})).as_object_mut()?;
        group.entry(*name).or_insert_with(|| value.clone());
    }
    let indent: String = text.lines().nth(1).map(|line| line.chars().take_while(|c| c.is_whitespace()).collect()).unwrap_or_default();
    let indent = if indent.is_empty() { "  ".into() } else { indent };
    let mut out = Vec::new();
    json.serialize(&mut serde_json::Serializer::with_formatter(&mut out, serde_json::ser::PrettyFormatter::with_indent(indent.as_bytes()))).ok()?;
    let end = if text.ends_with('\n') { "\n" } else { "" };
    Some(String::from_utf8(out).ok()? + end)
}

/// The program that installs the packages of a project: the one that it uses, or the one that runs this.
pub fn package_manager(directory: &Path, agent: Option<&str>) -> &'static str {
    let locks = [("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"), ("bun.lock", "bun"), ("bun.lockb", "bun"), ("package-lock.json", "npm")];
    let used = locks.iter().find(|(file, _)| directory.join(file).exists()).map(|(_, name)| *name);
    let running = || ["pnpm", "yarn", "bun"].into_iter().find(|name| agent.is_some_and(|agent| agent.starts_with(&format!("{name}/"))));
    used.or_else(running).unwrap_or("npm")
}

/// The only design under a directory, to open it without saying where it is.
pub fn find_design(here: &Path) -> Result<PathBuf, CreateError> {
    let found = find_entries(here, DEPTH)?;
    let designs: Vec<&str> = found.entries.iter().filter(|entry| !entry.is_brand).map(|entry| entry.path.as_str()).collect();
    match designs.as_slice() {
        [] => refuse("There is no design here. To start one: npx 1sight create"),
        [design] => Ok(here.join(design)),
        _ => {
            let commands: String = designs.iter().map(|path| format!("\n  npx 1sight {} --editor", if path.is_empty() { "." } else { path })).collect();
            refuse(format!("There are several designs here. Open one:{commands}\nOr see all of them:\n  npx 1sight . --home"))
        }
    }
}
