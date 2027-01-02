//! What several apps share.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use indexmap::{IndexMap, IndexSet};
use onesight_core::css::set_design_value;
use onesight_core::json::quote;
use onesight_core::operations::{introduced_problems, is_view};
use onesight_core::project::ProjectSource;
use regex::Regex;
use serde::Serialize;
use serde_json::json;

use crate::files::{BRAND, Layers, Texts, load_layers, load_project, read_brand_name};
use crate::paths::{children, folder_for, read_optional, relative};
use crate::settings::{SETTINGS, load_settings};
use crate::values::{Place, Sources, TOKENS, VALUES, known_values, variables_in};
use crate::workspace::{Outcome, Reason, Session, parts_of, refuse, refuse_with};

const NO_BRAND: &str = "This app has no brand yet.";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FoundBrand {
    pub name: String,
    /// From the project.
    pub path: String,
}

/// Directories with what others generate.
pub const SKIPPED: [&str; 3] = ["node_modules", "dist", "build"];

/// The brands in the repository of a project.
pub fn find_brands(directory: &Path) -> io::Result<Vec<FoundBrand>> {
    let root = load_settings(directory)?.root;
    let start = directory.canonicalize()?;
    let mut found = Vec::new();
    look(&root, &start, 4, &mut found);
    found.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(found)
}

fn look(current: &Path, start: &Path, depth: usize, found: &mut Vec<FoundBrand>) {
    let entries = children(current).unwrap_or_default();
    if current != start && entries.iter().any(|entry| entry.name == BRAND) {
        found.extend(read_brand_name(current).map(|name| FoundBrand { name, path: relative(start, current) }));
        return;
    }
    if depth > 0 {
        for entry in entries.iter().filter(|entry| entry.is_directory && !entry.name.starts_with('.') && !SKIPPED.contains(&entry.name.as_str())) {
            look(&entry.path, start, depth - 1, found);
        }
    }
}

/// Whether some markup has a component.
fn has_tag(html: &str, name: &str) -> bool {
    let open = format!("<{name}");
    html.match_indices(&open).any(|(at, _)| html[at + open.len()..].starts_with(|c: char| c.is_whitespace() || matches!(c, '/' | '>')))
}

impl Session<'_> {
    /// Moves to the brand a component or some values of the project, with the other values and
    /// components that they need.
    pub fn share_with_brand(&mut self, sources: &Sources, component: Option<&str>, values: &[String]) -> Outcome {
        let layers = load_layers(self.directory)?;
        let known = known_values(&layers, sources);
        let Layers { project, own, brand } = layers;
        let Some(brand) = brand else { return refuse(Reason::Missing, &project, NO_BRAND) };
        if component.is_some() && !own.apps.is_empty() {
            return refuse(Reason::Invalid, &project, "This project has apps, so its components are its own. A brand is only how it looks.");
        }
        let shared_layer = &brand.files;

        let mut names: IndexSet<String> = component.map(String::from).into_iter().collect();
        let mut at = 0;
        while let Some(name) = names.get_index(at).cloned() {
            let Some(source) = own.components.get(&name) else {
                return refuse(Reason::Missing, &project, format!("\"{name}\" is not a component of this app."));
            };
            if is_view(&source.html) {
                return refuse(Reason::Invalid, &project, format!("\"{name}\" is a view, and a brand has none: they are of each app."));
            }
            names.extend(own.components.keys().filter(|other| has_tag(&source.html, other)).cloned());
            at += 1;
        }

        let mut used: IndexSet<String> = values.iter().cloned().collect();
        used.extend(names.iter().flat_map(|name| variables_in(&own.components[name].css)));
        let (mut own_tokens, mut brand_tokens) = (own.tokens.clone(), shared_layer.tokens.clone());
        let mut at = 0;
        while let Some(name) = used.get_index(at).cloned() {
            at += 1;
            let Some(value) = known.get(&name) else {
                if values.contains(&name) {
                    return refuse(Reason::Missing, &project, format!("There is no value \"{name}\"."));
                }
                continue;
            };
            match value.place {
                Place::Brand => continue,
                Place::Site => {
                    let file = relative(self.directory, &value.file);
                    let message =
                        format!("\"{name}\" is in the styles of the site ({file}), which other apps do not have. Create it in the design values first.");
                    return refuse(Reason::Invalid, &project, message);
                }
                Place::Project => {}
            }
            used.extend(variables_in(&value.value));
            let moved = set_design_value(&own_tokens, &name, None).and_then(|own| Ok((own, set_design_value(&brand_tokens, &name, Some(&value.value))?)));
            match moved {
                Ok(tokens) => (own_tokens, brand_tokens) = tokens,
                Err(error) => return refuse(Reason::Invalid, &project, error.0.message),
            }
        }

        let brand_now = shared_layer.clone().into_project(None);
        let mut brand_after = ProjectSource { tokens: brand_tokens.clone(), ..brand_now.clone() };
        brand_after.components.extend(names.iter().map(|name| (name.clone(), own.components[name].clone())));
        let introduced = introduced_problems(&brand_now, &brand_after);
        if !introduced.is_empty() {
            return refuse_with(introduced, &project, "It needs something that the brand does not have.");
        }

        let in_brand = |file: &str| brand.directory.join(file);
        let text = |text: &str| Some(text.to_owned());
        let mut before: Texts = IndexMap::from([(TOKENS.into(), text(&own.tokens)), (in_brand(TOKENS), text(&shared_layer.tokens))]);
        let mut after: Texts = IndexMap::from([(TOKENS.into(), Some(own_tokens)), (in_brand(TOKENS), Some(brand_tokens))]);
        for name in &names {
            for (file, old) in shared_layer.components.get(name).into_iter().flat_map(|old| parts_of(name, old)) {
                before.insert(in_brand(&file), text(old));
                after.insert(in_brand(&file), None);
            }
            for (file, own) in parts_of(name, &own.components[name]) {
                before.insert(PathBuf::from(&file), text(own));
                after.insert(in_brand(&file), text(own));
                after.insert(PathBuf::from(file), None);
            }
        }
        self.save_texts(project, component.unwrap_or(VALUES), &before, after, None)
    }

    /// Gives the project a copy of its own of a component of the brand.
    pub fn copy_from_brand(&mut self, component: &str) -> Outcome {
        let Layers { project, own, brand } = load_layers(self.directory)?;
        let Some(brand) = brand else { return refuse(Reason::Missing, &project, NO_BRAND) };
        let Some(source) = brand.files.components.get(component).filter(|_| !own.components.contains_key(component)) else {
            return refuse(Reason::Missing, &project, format!("\"{component}\" is not a component of the brand."));
        };
        let after = parts_of(component, source).map(|(file, text)| (PathBuf::from(file), Some(text.to_owned()))).collect();
        self.save_texts(project, component, &Texts::new(), after, None)
    }

    /// Uses a brand of the repository.
    pub fn choose_brand(&mut self, path: &str) -> Outcome {
        let project = load_project(self.directory)?;
        if !find_brands(self.directory)?.iter().any(|brand| brand.path == path) {
            return refuse(Reason::Missing, &project, format!("There is no brand in \"{path}\"."));
        }
        self.name_brand(project, path, None)
    }

    /// Creates an empty brand in the repository, and uses it.
    pub fn create_brand(&mut self, name: &str) -> Outcome {
        let project = load_project(self.directory)?;
        let folder = folder_for(name);
        if folder.is_empty() {
            return refuse(Reason::Invalid, &project, "Give the brand a name.");
        }
        let root = load_settings(self.directory)?.root;
        let target = root.join("brands").join(folder);
        if target.exists() {
            return refuse(Reason::Invalid, &project, format!("There is already something in \"{}\".", relative(&root, &target)));
        }
        let path = relative(&self.directory.canonicalize()?, &target);
        let text = format!("{:#}\n", json!({ "name": name.trim() }));
        self.name_brand(project, &path, Some((target.join(BRAND), text)))
    }

    fn name_brand(&mut self, project: ProjectSource, path: &str, file: Option<(PathBuf, String)>) -> Outcome {
        static START: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(\s*\{)(\s*)").expect("the pattern is written here"));
        let text = read_optional(&self.directory.join(SETTINGS)).ok().flatten();
        let loaded = load_settings(self.directory)?;
        if let Some(problem) = loaded.problems.first() {
            return refuse(Reason::Invalid, &project, problem);
        }
        if let Some(brand) = &loaded.settings.brand {
            return refuse(Reason::Invalid, &project, format!("This app already has a brand, \"{brand}\"."));
        }
        let entry = format!("\"brand\": {}", quote(path));
        let changed = match text.as_deref().filter(|_| !loaded.is_empty).and_then(|text| Some((text, START.captures(text)?))) {
            // The rest of the file stays as it is written.
            Some((text, start)) => {
                let space = if start[2].is_empty() { " " } else { &start[2] };
                format!("{}{}{entry},{space}{}", &start[1], &start[2], &text[start[0].len()..])
            }
            None => format!("{{\n  {entry}\n}}\n"),
        };
        let before = Texts::from([(SETTINGS.into(), text)]);
        let mut after = Texts::from([(SETTINGS.into(), Some(changed))]);
        after.extend(file.map(|(path, text)| (path, Some(text))));
        self.save_texts(project, "the brand", &before, after, None)
    }
}
