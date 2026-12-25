//! One entry point that takes the name of a function and its arguments as a JSON list. It
//! answers `{ "value": … }` or `{ "error": { "name", "message", … } }`. The names are the ones
//! of the TypeScript core, so that the same tests check both.

use std::collections::HashMap;

use onesight_core::content::{self, ContentError};
use onesight_core::css::{self, CssFile, CssReader};
use onesight_core::diagnostics::{FormatError, position_at};
use onesight_core::expression;
use onesight_core::json::print_json;
use onesight_core::model;
use onesight_core::operations::{self, OperationError, Problem};
use onesight_core::parser::parse;
use onesight_core::project;
use onesight_core::rename;
use onesight_core::rich_text;
use onesight_core::serializer::serialize;
use onesight_core::tree::{self, TreeError};
use onesight_core::types;
use onesight_core::validate;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use wasm_bindgen::prelude::wasm_bindgen;

#[wasm_bindgen]
pub fn call(name: &str, arguments: &str) -> String {
    let result = serde_json::from_str(arguments).map_err(Failure::from).and_then(|values| dispatch(name, Arguments { values, next: 0 }));
    match result {
        Ok(value) => json!({ "value": value }),
        Err(Failure(error)) => json!({ "error": error }),
    }
    .to_string()
}

struct Failure(Value);

impl Failure {
    fn new(name: &str, message: impl ToString) -> Self {
        Self(json!({ "name": name, "message": message.to_string() }))
    }
}

impl From<serde_json::Error> for Failure {
    fn from(error: serde_json::Error) -> Self {
        Self::new("TypeError", error)
    }
}

impl From<String> for Failure {
    fn from(message: String) -> Self {
        Self::new("Error", message)
    }
}

impl From<FormatError> for Failure {
    fn from(error: FormatError) -> Self {
        Self(json!({ "name": "FormatError", "message": error.0.message, "diagnostic": error.0 }))
    }
}

impl From<TreeError> for Failure {
    fn from(error: TreeError) -> Self {
        Self::new("TreeError", error)
    }
}

impl From<Problem> for Failure {
    fn from(problem: Problem) -> Self {
        Self::new("TreeError", problem.0)
    }
}

impl From<ContentError> for Failure {
    fn from(error: ContentError) -> Self {
        Self::new("ContentError", error)
    }
}

impl From<OperationError> for Failure {
    fn from(error: OperationError) -> Self {
        Self(json!({ "name": "OperationError", "message": error.message, "index": error.index }))
    }
}

struct Arguments {
    values: Vec<Value>,
    next: usize,
}

impl Arguments {
    /// The next argument. One that is missing is `null`.
    fn take<T: DeserializeOwned>(&mut self) -> Result<T, Failure> {
        let value = self.values.get_mut(self.next).map(Value::take).unwrap_or_default();
        self.next += 1;
        Ok(serde_json::from_value(value)?)
    }

    fn text(&mut self) -> Result<String, Failure> {
        self.take()
    }
}

fn value(value: impl Serialize) -> Result<Value, Failure> {
    Ok(serde_json::to_value(value)?)
}

fn dispatch(name: &str, mut args: Arguments) -> Result<Value, Failure> {
    match name {
        "parse" => value(parse(&args.text()?)?),
        "serialize" => value(serialize(&args.take::<Vec<_>>()?)),
        "positionAt" => value(position_at(&args.text()?, args.take()?)),
        "printJson" => value(print_json(&args.take()?)),
        "nodeAt" => value(tree::node_at(&args.take()?, &args.take::<Vec<_>>()?)?),
        "parsePath" => value(expression::parse_path(&args.text()?)),
        "parseCondition" => value(expression::parse_condition(&args.text()?)),
        "parseLoop" => value(expression::parse_loop(&args.text()?)),
        "parseHandler" => value(expression::parse_handler(&args.text()?)),
        "isSafeAddress" => value(rich_text::is_safe_address(&args.text()?)),
        "richTextProblem" => value(rich_text::rich_text_problem(&args.text()?, args.take::<Option<_>>()?.unwrap_or(rich_text::RichKind::Rich))),
        "parseProps" => value(types::parse_props(&args.text()?)?),
        "parseTypes" => value(types::parse_types(&args.text()?)?),
        "interfaceSpans" => value(types::interface_spans(&args.text()?)?),
        "isAssignable" => value(types::is_assignable(&args.take()?, &args.take()?)),
        "printType" => value(types::print_type(&args.take()?)),
        "printProp" => value(types::print_prop(&args.take()?)),
        "validateProject" => value(validate::validate_project(&args.take()?)),
        "compileProject" => value(match model::compile_project(&args.take()?) {
            Ok(project) => json!({ "ok": true, "project": project }),
            Err(diagnostics) => json!({ "ok": false, "diagnostics": diagnostics }),
        }),
        "compileStatic" => value(model::compile_static(&args.text()?)?),
        "applyOperations" => value(operations::apply_operations(&args.take()?, &args.text()?, &args.take::<Vec<_>>()?)?),
        "introducedProblems" => value(operations::introduced_problems(&args.take()?, &args.take()?)),
        "outline" => value(operations::outline(&args.text()?)?),
        "setStyle" => value(operations::set_style(&args.text()?, &args.text()?, args.take::<Option<String>>()?.as_deref(), &args.take()?)?),
        "projectFiles" => value(project::project_files(&args.take()?)),
        "diffProjects" => value(project::diff_projects(&args.take()?, &args.take()?)),
        "invertEdits" => value(project::invert_edits(&args.take::<Vec<_>>()?)),
        "applyEdits" => value(project::apply_edits(&args.take()?, &args.take::<Vec<_>>()?)?),
        "hasContent" => value(content::has_content(&args.take()?)),
        "resolveContent" => {
            let (data, content, language): (Value, Option<_>, Option<String>) = (args.take()?, args.take()?, args.take()?);
            value(content::resolve_content(&data, content.as_ref(), language.as_deref())?)
        }
        "readContent" => {
            let (reference, content, language): (_, Option<_>, Option<String>) = (args.take()?, args.take()?, args.take()?);
            value(content::read_content(&reference, content.as_ref(), language.as_deref())?)
        }
        "sourceOf" => value(content::source_of(&args.take()?, &args.take::<Vec<_>>()?)?),
        "changedList" => value(content::changed_list(&args.take::<Vec<_>>()?, args.take()?)),
        "readFixtures" => value(content::read_fixtures(&args.take()?, &args.text()?)?),
        "resolveFixture" => value(content::resolve_fixture(&args.take()?, &args.take()?, args.take::<Option<String>>()?.as_deref())?),
        "renameValue" => value(rename::rename_value(&args.text()?, &args.text()?, &args.text()?)),
        "renameValueIn" => value(rename::rename_value_in(&args.take()?, &args.text()?, &args.text()?)),
        "dropValue" => value(rename::drop_value(&args.text()?, &args.text()?)?),
        "usesComponent" => value(rename::uses_component(&args.take()?, &args.text()?)),
        "renameComponentIn" => value(rename::rename_component_in(&args.take()?, &args.text()?, &args.text()?)),
        "checkCss" => value(css::check_css(&args.text()?)?),
        "scopeCss" => value(css::scope_css(&args.text()?, &args.text()?, &args.take::<Option<Vec<_>>>()?.unwrap_or_default())?),
        "extendToRichText" => {
            // `wrap` cannot cross, so this takes what it puts before and after a selector.
            let (css, component, rich, before, after) = (args.text()?, args.text()?, args.take::<Vec<_>>()?, args.text()?, args.text()?);
            value(css::extend_to_rich_text(&css, &component, &rich, |selector| format!("{before}{selector}{after}"))?)
        }
        "styleRules" => value(css::style_rules(&args.text()?)?),
        "selectorsMatching" => {
            let (css, tag, classes) = (args.text()?, args.text()?, args.take::<Vec<String>>()?);
            value(css::selectors_matching(&css, &tag, &classes.iter().map(String::as_str).collect::<Vec<_>>())?)
        }
        "widthLimit" => value(css::width_limit(&args.text()?)),
        "designValues" => value(css::design_values(&args.text()?)?),
        "setDesignValue" => value(css::set_design_value(&args.text()?, &args.text()?, args.take::<Option<String>>()?.as_deref())?),
        "countUses" => value(css::count_uses(&args.text()?, &args.text()?)),
        "bundleCss" => {
            let (path, css) = (args.text()?, args.text()?);
            let mut reader = KnownFiles { files: args.take()?, addresses: args.take()?, ..KnownFiles::default() };
            let css = css::bundle_css(&CssFile { path, css }, &mut reader);
            let KnownFiles { missing, unwritten, problems, .. } = reader;
            value(json!({ "css": css, "missing": missing, "unwritten": unwritten, "problems": problems }))
        }
        #[cfg(feature = "export")]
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
