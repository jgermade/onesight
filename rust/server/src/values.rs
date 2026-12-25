//! The values of the design system, in the file that gives each one.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use indexmap::IndexMap;
use onesight_core::css::{DesignValue, count_uses, design_values, set_design_value};
use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::files::{Layers, Texts, load_layers};
use crate::workspace::{Outcome, Reason, Session, refuse};

/// The styles of a site with their text, by their path.
pub type Sources = IndexMap<PathBuf, String>;

#[derive(Clone, Debug, Deserialize)]
pub struct ValueChange {
    pub name: String,
    /// The value it had for who changes it, or `None` if it is new.
    #[serde(deserialize_with = "Option::deserialize")]
    pub before: Option<String>,
    /// `None` takes it away.
    #[serde(deserialize_with = "Option::deserialize")]
    pub value: Option<String>,
    /// Gives a value of the brand another one only in this project.
    #[serde(default)]
    pub here: Option<bool>,
}

pub const TOKENS: &str = "tokens.css";
/// In the history, where a component has its name.
pub const VALUES: &str = "the design values";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    Project,
    Brand,
    Site,
}

/// A value of the design system, with the file that gives it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownValue {
    pub name: String,
    pub value: String,
    pub place: Place,
    /// What it would be without the one of the project.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub brand_value: Option<String>,
    /// How many times the components and the styles of the site use it.
    pub uses: usize,
    #[serde(skip)]
    pub file: PathBuf,
}

/// What is wrong in a file is told with the rest of its problems.
pub fn values_in(css: &str) -> Vec<DesignValue> {
    design_values(css).unwrap_or_default()
}

/// The names of the values that some CSS uses.
pub fn variables_in(css: &str) -> Vec<String> {
    static USE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"var\(\s*(--[\w-]+)").expect("the pattern is written here"));
    USE.captures_iter(css).map(|found| found[1].to_owned()).collect()
}

/// The values of the design system by name: the ones of the site, over them the ones of the
/// brand, and then the ones of the project.
pub fn known_values(Layers { project, own, brand }: &Layers, sources: &Sources) -> IndexMap<String, KnownValue> {
    let mut brand_values: IndexMap<String, String> =
        brand.iter().flat_map(|brand| values_in(&brand.files.tokens)).map(|value| (value.name, value.value)).collect();
    let mut found: IndexMap<String, KnownValue> = IndexMap::new();
    let mut add = |file: &Path, css: &str, place: Place| {
        for DesignValue { name, value } in values_in(css) {
            found.insert(name.clone(), KnownValue { name, value, place, brand_value: None, uses: 0, file: file.into() });
        }
    };
    for (file, css) in sources {
        add(file, css, Place::Site);
    }
    if let Some(brand) = brand {
        add(&brand.directory.join(TOKENS), &brand.files.tokens, Place::Brand);
    }
    add(Path::new(TOKENS), &own.tokens, Place::Project);
    let components = project.components.values().map(|component| component.css.as_str());
    let styles = [project.tokens.as_str()].into_iter().chain(sources.values().map(String::as_str)).chain(components).collect::<Vec<_>>().join("\n");
    for value in found.values_mut() {
        value.brand_value = brand_values.swap_remove(&value.name);
        value.uses = count_uses(&styles, &value.name);
    }
    found
}

impl Session<'_> {
    /// Changes values of the design system, all or none, in one step: each one in the file that
    /// gives it. A new one goes to `tokens.css` or, if only the site has values, next to them.
    pub fn apply_values(&mut self, sources: &Sources, changes: &[ValueChange]) -> Outcome {
        let layers = load_layers(self.directory)?;
        let known = known_values(&layers, sources);
        let Layers { project, own, brand } = layers;
        let mut texts: IndexMap<PathBuf, String> = IndexMap::from([(TOKENS.into(), own.tokens.clone())]);
        texts.extend(brand.map(|brand| (brand.directory.join(TOKENS), brand.files.tokens)));
        texts.extend(sources.clone());
        let originals = texts.clone();
        let mut home = PathBuf::from(TOKENS);
        if values_in(&own.tokens).is_empty() {
            let mut most = 0;
            for (file, css) in sources {
                let count = values_in(css).len();
                if count > most {
                    (home, most) = (file.clone(), count);
                }
            }
        }
        for ValueChange { name, before, value, here } in changes {
            let current = known.get(name);
            if current.map(|current| &current.value) != before.as_ref() {
                let message = if before.is_none() {
                    format!("There is already a value with the name \"{name}\".")
                } else {
                    format!("\"{name}\" changed at the same time, so your change was not saved.")
                };
                return refuse(Reason::Conflict, &project, message);
            }
            if let (None, Some(current)) = (value, current) {
                if current.place == Place::Brand {
                    return refuse(Reason::Invalid, &project, format!("\"{name}\" is of the brand, and other projects can use it."));
                }
                // Without it, the one of the brand is back.
                if current.uses > 0 && current.brand_value.is_none() {
                    return refuse(Reason::Invalid, &project, format!("\"{name}\" is used {} times. Change those first.", current.uses));
                }
            }
            let file = if *here == Some(true) { Path::new(TOKENS) } else { current.map_or(&home, |current| &current.file) };
            let text = texts.entry(file.into()).or_default();
            match set_design_value(text, name, value.as_deref()) {
                Ok(changed) => *text = changed,
                Err(error) => return refuse(Reason::Invalid, &project, error.0.message),
            }
        }
        self.save_texts(project, VALUES, &all(originals), all(texts), None)
    }
}

/// Files that exist.
pub fn all(texts: IndexMap<PathBuf, String>) -> Texts {
    texts.into_iter().map(|(file, text)| (file, Some(text))).collect()
}
