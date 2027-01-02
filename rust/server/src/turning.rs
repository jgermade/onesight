//! Turns a design with views into one with apps, in its own files.

use std::io;
use std::path::{Path, PathBuf};

use onesight_core::apps::parse_app;
use onesight_core::operations::is_view;
use onesight_core::project::{app_file, project_files};
use onesight_core::turn::{to_remember, turn_to_apps};
use onesight_core::validate::is_view_name;

use crate::files::{Layers, Texts, load_layers, read_brand_name, write_files};
use crate::paths::children;
use crate::workspace::{Outcome, Reason, Session, refuse};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TurnedDesign {
    /// What was written and what was deleted, from the directory of the design.
    pub written: Vec<String>,
    pub deleted: Vec<String>,
    /// What people may want to know, or to do next.
    pub notes: Vec<String>,
}

/// The name of the app that a design becomes.
pub const APP: &str = "web";

/// The views of the design are the states of an app, and the components of its brand are its own. The files of the brand stay:
/// other designs use them. The inner error says why nothing was changed.
pub fn turn_design(directory: &Path, app: &str) -> io::Result<Result<TurnedDesign, String>> {
    let (mut result, files, left) = match plan(directory, app)? {
        Ok(planned) => planned,
        Err(problem) => return Ok(Err(problem)),
    };
    // In this order, so that nothing is ever in no place.
    write_files(directory, files.iter().map(|(file, text): (&PathBuf, _)| (file, text.as_deref())))?;
    clear(directory, &left, &mut result);
    Ok(Ok(result))
}

impl Session<'_> {
    /// The same from the editor, as one step that can be undone.
    pub fn turn(&mut self, app: &str) -> Outcome {
        let Layers { project, own, .. } = load_layers(self.directory)?;
        let (mut result, files, left) = match plan(self.directory, app)? {
            Ok(planned) => planned,
            Err(problem) => return refuse(Reason::Invalid, &project, problem),
        };
        // A file that was not there, such as the types, is not there either when this is undone.
        let was = project_files(&own.into_project(None)).into_iter().filter(|(file, _)| self.directory.join(file).exists());
        let before: Texts = was.map(|(file, text)| (file.into(), Some(text))).collect();
        let saved = self.save_texts(project, app, &before, files, None)?;
        clear(self.directory, &left, &mut result);
        Ok(saved)
    }
}

/// What was written and deleted, with the notes; the files as they have to be, and the directories that should be left without any.
type Plan = (TurnedDesign, Texts, Vec<String>);

/// The directories of the views are not needed any more.
fn clear(directory: &Path, views: &[String], result: &mut TurnedDesign) {
    for view in views {
        // It may have something else, and then it stays.
        if std::fs::remove_dir(directory.join(view)).is_err() {
            result.notes.push(format!("\"{view}\" has files that are not of the design, so its directory stays."));
        }
    }
}

fn plan(directory: &Path, app: &str) -> io::Result<Result<Plan, String>> {
    if read_brand_name(directory).is_some() {
        return Ok(Err("It is a brand, which has no apps. Turn the designs that use it.".into()));
    }
    let Layers { project, own, brand } = load_layers(directory)?;
    if !own.apps.is_empty() {
        return Ok(Err("It has apps already.".into()));
    }
    // Something of the user could be there, and its files would look like states.
    if is_view_name(app) && !project.components.contains_key(app) && !children(&directory.join(app)).unwrap_or_default().is_empty() {
        return Ok(Err(format!("There is already a directory \"{app}\" in the design. Give the app another name, with --app.")));
    }
    let turned = match turn_to_apps(&[(app.to_owned(), project.clone())]) {
        Ok(turned) => turned.project,
        Err(problem) => return Ok(Err(problem)),
    };
    let mut result = TurnedDesign::default();
    let before = project_files(&own.clone().into_project(None));
    let mut files = Texts::new();
    let now = project_files(&turned);
    for (file, text) in &now {
        // The values of the brand stay in it.
        if file != "tokens.css" && !text.is_empty() && before.get(file) != Some(text) {
            result.written.push(file.clone());
            files.insert(file.into(), Some(text.clone()));
        }
    }
    for file in before.keys().filter(|file| !now.contains_key(*file) && directory.join(file).is_file()) {
        result.deleted.push(file.clone());
        files.insert(file.into(), None);
    }
    let views = own.components.iter().filter(|(_, source)| is_view(&source.html)).map(|(name, _)| name.clone()).collect();
    let shared =
        brand.iter().flat_map(|brand| brand.files.components.iter().filter(|(name, source)| !own.components.contains_key(*name) && !is_view(&source.html)));
    let shared: Vec<&str> = shared.map(|(name, _)| name.as_str()).collect();
    if !shared.is_empty() {
        result.notes.push(format!("These components were of the brand, and now the project has its own: {}.", shared.join(", ")));
    }
    for (name, states) in turned.apps.get(app).and_then(|text| parse_app(text).ok()).map(|app| to_remember(&app)).unwrap_or_default() {
        let states = states.into_iter().collect::<Vec<_>>().join(", ");
        result
            .notes
            .push(format!("\"{name}\" only is or is not, in {states}. A component can remember it instead, with setMemory, and then no state has to say it."));
    }
    result.notes.push(format!("What the app does is in {}.", app_file(app)));
    Ok(Ok((result, files, views)))
}
