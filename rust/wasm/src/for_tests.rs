//! What the editor does not call, and only the server uses.

use std::collections::HashMap;

use onesight_core::css::{self, CssFile, CssReader};
use onesight_core::diagnostics::position_at;
use onesight_core::json::print_json;
use onesight_core::{apps, model, operations, project, rich_text, turn, types, validate};
use serde_json::{Value, json};

use crate::{Arguments, Failure, value};

pub fn dispatch(name: &str, mut args: Arguments) -> Result<Value, Failure> {
    match name {
        "positionAt" => value(position_at(&args.text()?, args.take()?)),
        "printJson" => value(print_json(&args.take()?)),
        "richTextProblem" => value(rich_text::rich_text_problem(&args.text()?, args.take::<Option<_>>()?.unwrap_or(rich_text::RichKind::Rich))),
        "parseProps" => value(types::parse_props(&args.text()?)?),
        "parseTypes" => value(types::parse_types(&args.text()?)?),
        "printType" => value(types::print_type(&args.take()?)),
        "validateProject" => value(validate::validate_project(&args.take()?)),
        "applyOperations" => value(operations::apply_operations(&args.take()?, &args.text()?, &args.take::<Vec<_>>()?)?),
        "turnToApps" => {
            let turned = turn::turn_to_apps(&args.take::<Vec<_>>()?).map_err(|problem| Failure::new("Error", problem))?;
            let renamed: Vec<_> = turned.renamed.iter().map(|one| json!([one.app, one.from, one.to])).collect();
            value(json!({ "project": turned.project, "renamed": renamed }))
        }
        "published" => value(apps::published(&args.take()?, &args.text()?).map_err(|problem| Failure::new("Error", problem))?),
        "renameInApp" => value(apps::rename_app_or_state(&args.take()?, &args.text()?, &args.text()?).map_err(|problem| Failure::new("Error", problem))?),
        "removeInApp" => value(apps::remove_app_or_state(&args.take()?, &args.text()?).map_err(|problem| Failure::new("Error", problem))?),
        "usersInApps" => value(apps::users_of(&args.take()?, &args.text()?)),
        "invertEdits" => value(project::invert_edits(&args.take::<Vec<_>>()?)),
        "applyEdits" => value(project::apply_edits(&args.take()?, &args.take::<Vec<_>>()?)?),
        "checkCss" => value(css::check_css(&args.text()?)?),
        "extendToRichText" => {
            // `wrap` cannot cross, so this takes what it puts before and after a selector.
            let (css, component, rich, before, after) = (args.text()?, args.text()?, args.take::<Vec<_>>()?, args.text()?, args.text()?);
            value(css::extend_to_rich_text(&css, &component, &rich, |selector| format!("{before}{selector}{after}"))?)
        }
        "selectorsMatching" => {
            let (css, tag, classes) = (args.text()?, args.text()?, args.take::<Vec<String>>()?);
            value(css::selectors_matching(&css, &tag, &classes.iter().map(String::as_str).collect::<Vec<_>>())?)
        }
        "setDesignValue" => value(css::set_design_value(&args.text()?, &args.text()?, args.take::<Option<String>>()?.as_deref())?),
        "countUses" => value(css::count_uses(&args.text()?, &args.text()?)),
        "bundleCss" => {
            let (path, css) = (args.text()?, args.text()?);
            let mut reader = KnownFiles { files: args.take()?, addresses: args.take()?, ..KnownFiles::default() };
            let css = css::bundle_css(&CssFile { path, css }, &mut reader);
            let KnownFiles { missing, unwritten, problems, .. } = reader;
            value(json!({ "css": css, "missing": missing, "unwritten": unwritten, "problems": problems }))
        }
        "export" => {
            let (target, source) = (args.take()?, args.take()?);
            let project = model::compile_project(&source).map_err(|problems| Failure::new("Error", &problems[0].diagnostic.message))?;
            value(onesight_export::export(target, &project)?)
        }
        _ => Err(Failure::new("TypeError", format!("There is no function \"{name}\"."))),
    }
}

/// Files and addresses that the caller gave. It asks for the ones that are missing, and the
/// caller calls again with them, because the functions that find them are asynchronous.
#[derive(Default)]
struct KnownFiles {
    /// Path and text by address and origin, joined by a line break. `null` when there is none.
    files: HashMap<String, Option<(String, String)>>,
    addresses: HashMap<String, String>,
    missing: Vec<(String, String)>,
    unwritten: Vec<(String, String)>,
    problems: Vec<String>,
}

impl CssReader for KnownFiles {
    fn open(&mut self, address: &str, from: &str) -> Option<CssFile> {
        match self.files.get(&format!("{address}\n{from}")) {
            Some(file) => file.clone().map(|(path, css)| CssFile { path, css }),
            None => {
                self.missing.push((address.into(), from.into()));
                None
            }
        }
    }

    fn address(&mut self, address: &str, from: &str) -> String {
        self.addresses.get(&format!("{address}\n{from}")).cloned().unwrap_or_else(|| {
            self.unwritten.push((address.into(), from.into()));
            address.into()
        })
    }

    fn problem(&mut self, message: String) {
        self.problems.push(message);
    }
}
