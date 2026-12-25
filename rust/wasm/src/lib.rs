//! One entry point that takes the name of a function and its arguments as a JSON list. It
//! answers `{ "value": … }` or `{ "error": { "name", "message", … } }`. `packages/core` calls it.

use onesight_core::content::{self, ContentError};
use onesight_core::css;
use onesight_core::diagnostics::FormatError;
use onesight_core::model;
use onesight_core::operations::{self, OperationError, Problem};
use onesight_core::parser::parse;
use onesight_core::rich_text;
use onesight_core::serializer::serialize;
use onesight_core::tree::TreeError;
use onesight_core::types;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use wasm_bindgen::prelude::wasm_bindgen;

#[cfg(feature = "tests")]
mod for_tests;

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
        "isSafeAddress" => value(rich_text::is_safe_address(&args.text()?)),
        "isAssignable" => value(types::is_assignable(&args.take()?, &args.take()?)),
        "compileProject" => value(match model::compile_project(&args.take()?) {
            Ok(project) => json!({ "ok": true, "project": project }),
            Err(diagnostics) => json!({ "ok": false, "diagnostics": diagnostics }),
        }),
        "compileStatic" => value(model::compile_static(&args.text()?)?),
        "outline" => value(operations::outline(&args.text()?)?),
        "setStyle" => value(operations::set_style(&args.text()?, &args.text()?, args.take::<Option<String>>()?.as_deref(), &args.take()?)?),
        "readContent" => {
            let (reference, content, language): (_, Option<_>, Option<String>) = (args.take()?, args.take()?, args.take()?);
            value(content::read_content(&reference, content.as_ref(), language.as_deref())?)
        }
        "sourceOf" => value(content::source_of(&args.take()?, &args.take::<Vec<_>>()?)?),
        "changedList" => value(content::changed_list(&args.take::<Vec<_>>()?, args.take()?)),
        "readFixtures" => value(content::read_fixtures(&args.take()?, &args.text()?)?),
        "resolveFixture" => value(content::resolve_fixture(&args.take()?, &args.take()?, args.take::<Option<String>>()?.as_deref())?),
        "scopeCss" => value(css::scope_css(&args.text()?, &args.text()?, &args.take::<Option<Vec<_>>>()?.unwrap_or_default())?),
        "styleRules" => value(css::style_rules(&args.text()?)?),
        "widthLimit" => value(css::width_limit(&args.text()?)),
        "designValues" => value(css::design_values(&args.text()?)?),
        #[cfg(feature = "tests")]
        _ => for_tests::dispatch(name, args),
        #[cfg(not(feature = "tests"))]
        _ => Err(Failure::new("TypeError", format!("There is no function \"{name}\"."))),
    }
}
