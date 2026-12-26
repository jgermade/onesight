//! The code of every component, for each framework. All of them start from the model, so
//! they agree about spaces, types and what may be missing.

mod addresses;
pub mod application;
mod astro;
mod code;
mod jq79;
mod live;
pub mod pages;
mod react;
mod svelte;
mod vue;
pub mod web;

use indexmap::IndexMap;
use onesight_core::diagnostics::FormatError;
use onesight_core::model::CompiledProject;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    Vue,
    React,
    Svelte,
    Jq79,
    Astro,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ExportResult {
    /// Text by path, relative to the output directory.
    pub files: IndexMap<String, String>,
    /// What the framework does in another way than the format.
    pub warnings: Vec<String>,
}

/// Fails only with a stylesheet that cannot be read, which a compiled project does not have.
pub fn export(target: Target, project: &CompiledProject) -> Result<ExportResult, FormatError> {
    match target {
        Target::Vue => vue::export(project, false),
        Target::React => react::export(project, false),
        Target::Svelte => svelte::export(project, false),
        Target::Jq79 => jq79::export(project),
        Target::Astro => astro::export(project, false),
    }
}
