use std::fmt;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::project::ProjectSource;

/// Texts that live outside the components, as data: this crate cannot read their files.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ProjectContent {
    /// The first one is shown when none is asked for.
    pub languages: Vec<String>,
    /// By language and by path of the file, which is the same in every language.
    pub files: IndexMap<String, IndexMap<String, Value>>,
    /// The words that each language takes from the first one, because it lacks them.
    #[serde(default)]
    pub pending: IndexMap<String, Vec<ContentReference>>,
}

impl ProjectContent {
    /// With what each language lacks filled with the first one.
    pub fn new(languages: Vec<String>, mut files: IndexMap<String, IndexMap<String, Value>>) -> Self {
        let mut pending = IndexMap::new();
        let base = languages.first().and_then(|base| files.get(base)).cloned().unwrap_or_default();
        for language in languages.iter().skip(1) {
            let own = files.entry(language.clone()).or_default();
            let mut lacks = Vec::new();
            for (file, base) in &base {
                let mut found = Vec::new();
                let filled = fill(own.get(file), base, &mut Vec::new(), &mut found);
                own.extend(filled.map(|filled| (file.clone(), filled)));
                lacks.extend(found.into_iter().map(|key| ContentReference { file: file.clone(), key }));
            }
            if !lacks.is_empty() {
                pending.insert(language.clone(), lacks);
            }
        }
        Self { languages, files, pending }
    }

    pub fn is_pending(&self, language: &str, reference: &ContentReference) -> bool {
        self.pending.get(language).is_some_and(|pending| pending.contains(reference))
    }
}

/// Whether a text is words, which change with the language: not a code, a number or an address.
fn is_words(name: Option<&String>, text: &str) -> bool {
    if !text.contains(char::is_alphabetic) || name.is_some_and(|name| matches!(name.as_str(), "id" | "slug" | "icon")) {
        return false;
    }
    let is_one = !text.contains(|c: char| c.is_whitespace() || c == '<');
    let is_address = text.contains(['/', '@']) || text.starts_with(['#', '.']) || text.trim_end_matches(['.', '…']).contains('.');
    !(is_one && is_address)
}

/// The words in a value, by their place in it.
fn words_in(value: &Value, place: &mut Vec<String>, found: &mut Vec<Vec<String>>) {
    let mut visit = |name: String, item: &Value| {
        place.push(name);
        words_in(item, place, found);
        place.pop();
    };
    match value {
        Value::Array(items) => items.iter().enumerate().for_each(|(index, item)| visit(index.to_string(), item)),
        Value::Object(object) => object.iter().for_each(|(name, item)| visit(name.clone(), item)),
        Value::String(text) if is_words(place.last(), text) => found.push(place.clone()),
        _ => {}
    }
}

/// A value of a language with what it lacks, whose words go to `found`.
fn fill(own: Option<&Value>, base: &Value, place: &mut Vec<String>, found: &mut Vec<Vec<String>>) -> Option<Value> {
    let mut inside = |name: &str, own: Option<&Value>, base: &Value| {
        place.push(name.into());
        let filled = fill(own, base, place, found);
        place.pop();
        filled
    };
    match (own, base) {
        (None | Some(Value::Null), _) => {
            let before = found.len();
            words_in(base, place, found);
            // Deep in a value, something that is not words can be left out on purpose.
            (own.is_some() || place.len() < 2 || found.len() > before).then(|| base.clone())
        }
        (Some(Value::Object(own)), Value::Object(base)) => {
            let mut filled = own.clone();
            for (name, base) in base {
                if let Some(value) = inside(name, own.get(name), base) {
                    filled.insert(name.clone(), value);
                }
            }
            Some(filled.into())
        }
        // One with other items is another list.
        (Some(Value::Array(own)), Value::Array(base)) if own.len() == base.len() => {
            Some(own.iter().zip(base).enumerate().map(|(index, (own, base))| inside(&index.to_string(), Some(own), base).unwrap_or_default()).collect())
        }
        _ => own.cloned(),
    }
}

/// A copy without its words, for who translates them.
pub fn without_words(value: &Value, name: Option<&String>) -> Value {
    match value {
        Value::Array(items) => items.iter().map(|item| without_words(item, None)).collect(),
        Value::Object(object) => object.iter().map(|(name, item)| (name.clone(), without_words(item, Some(name)))).collect(),
        Value::String(text) if is_words(name, text) => Value::Null,
        _ => value.clone(),
    }
}

/// A value in a content file: `{ "$content": "components/Hero.yml#buttons.contact" }`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContentReference {
    pub file: String,
    pub key: Vec<String>,
}

/// Where a value inside the props of a fixture comes from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ValueSource {
    Content(ContentReference),
    /// Names of members and indexes of lists, from the outside in.
    Fixture {
        path: Vec<String>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContentError(pub String);

impl fmt::Display for ContentError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ContentError {}

const REFERENCE: &str = "$content";

fn reference_of(value: Option<&Value>) -> Result<Option<ContentReference>, ContentError> {
    let Some(object) = value.and_then(Value::as_object) else { return Ok(None) };
    let Some(address) = object.get(REFERENCE) else { return Ok(None) };
    let Some(address) = address.as_str().filter(|_| object.len() == 1) else {
        return Err(ContentError(format!("\"{REFERENCE}\" is the only member and has a text like \"file.yml#some.key\".")));
    };
    let (file, key) = address.split_once('#').unwrap_or((address, ""));
    let key = if key.is_empty() { Vec::new() } else { key.split('.').map(String::from).collect() };
    Ok(Some(ContentReference { file: file.into(), key }))
}

/// Whether a value has references, however deep.
pub fn has_content(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().any(has_content),
        Value::Object(object) => object.contains_key(REFERENCE) || object.values().any(has_content),
        _ => false,
    }
}

/// The value with each reference replaced by what it refers to.
pub fn resolve_content(value: &Value, content: Option<&ProjectContent>, language: Option<&str>) -> Result<Value, ContentError> {
    if let Some(reference) = reference_of(Some(value))? {
        return read_content(&reference, content, language).cloned();
    }
    match value {
        Value::Array(items) => items.iter().map(|item| resolve_content(item, content, language)).collect(),
        Value::Object(object) => {
            let members = object.iter().map(|(name, item)| Ok((name.clone(), resolve_content(item, content, language)?)));
            members.collect::<Result<Map<_, _>, _>>().map(Value::Object)
        }
        _ => Ok(value.clone()),
    }
}

pub fn read_content<'a>(
    ContentReference { file, key }: &ContentReference,
    content: Option<&'a ProjectContent>,
    language: Option<&str>,
) -> Result<&'a Value, ContentError> {
    let (Some(content), Some(language)) = (content, language) else {
        return Err(ContentError("The project has no \"content\" in onesight.json.".into()));
    };
    let Some(data) = content.files.get(language).and_then(|files| files.get(file)) else {
        return Err(ContentError(format!("There is no content file \"{file}\", or it cannot be read.")));
    };
    member_at(data, key).filter(|found| !found.is_null()).ok_or_else(|| ContentError(format!("There is no \"{}\" in \"{file}\".", key.join("."))))
}

pub fn member_at<'a>(value: &'a Value, path: &[String]) -> Option<&'a Value> {
    path.iter().try_fold(value, |current, name| match current {
        Value::Object(object) => object.get(name),
        Value::Array(items) => {
            let index: usize = name.parse().ok()?;
            // "01" and "+1" are other names.
            (index.to_string() == *name).then(|| items.get(index)).flatten()
        }
        _ => None,
    })
}

/// Where to change the value at a path of some props, as written in the fixtures.
pub fn source_of(props: &Value, path: &[String]) -> Result<Option<ValueSource>, ContentError> {
    for depth in 0..=path.len() {
        if let Some(mut reference) = reference_of(member_at(props, &path[..depth]))? {
            reference.key.extend_from_slice(&path[depth..]);
            return Ok(Some(ValueSource::Content(reference)));
        }
    }
    Ok(member_at(props, path).map(|_| ValueSource::Fixture { path: path.to_vec() }))
}

/// A change of one item of a list.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ListChange {
    Duplicate { index: usize },
    Remove { index: usize },
    Move { index: usize, to: usize },
}

/// A copy of a list with a change. The copy of an item with an `id` gets another one.
pub fn changed_list(list: &[Value], change: ListChange) -> Vec<Value> {
    let mut result = list.to_vec();
    let (ListChange::Duplicate { index } | ListChange::Remove { index } | ListChange::Move { index, .. }) = change;
    if index >= list.len() {
        return result;
    }
    match change {
        ListChange::Duplicate { .. } => result.insert(index + 1, with_own_id(&list[index], list)),
        ListChange::Remove { .. } => drop(result.remove(index)),
        ListChange::Move { to, .. } => {
            let item = result.remove(index);
            result.insert(to.min(result.len()), item);
        }
    }
    result
}

fn with_own_id(item: &Value, list: &[Value]) -> Value {
    let id = |item: &Value| item.as_object().and_then(|item| item.get("id")).and_then(Value::as_str).map(String::from);
    let Some(own) = id(item) else { return item.clone() };
    let taken: Vec<String> = list.iter().filter_map(id).collect();
    let digits = own.len() - own.trim_end_matches(|c: char| c.is_ascii_digit()).len();
    let base = own[..own.len() - digits].strip_suffix('-').filter(|_| digits > 0).unwrap_or(&own);
    let free = (2..).map(|count| format!("{base}-{count}")).find(|id| !taken.contains(id));
    let mut copy = item.clone();
    copy["id"] = Value::from(free);
    copy
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Fixture {
    pub props: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slots: Option<IndexMap<String, String>>,
    /// What the component remembers in this case, if it is not what it starts with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remembers: Option<Map<String, Value>>,
}

/// The cases of a component as written, with references. The project has to be valid.
pub fn read_fixtures(project: &ProjectSource, component: &str) -> Result<IndexMap<String, Fixture>, String> {
    let source = project.components.get(component).ok_or_else(|| format!("There is no component \"{component}\"."))?;
    serde_json::from_str(&source.fixtures).map_err(|error| error.to_string())
}

/// A case ready to render, in a language or in the first one. The project has to be valid.
pub fn resolve_fixture(project: &ProjectSource, fixture: &Fixture, language: Option<&str>) -> Result<Fixture, ContentError> {
    let content = project.content.as_ref();
    let language = language.or_else(|| content?.languages.first().map(String::as_str));
    let resolve = |(name, value): (&String, &Value)| Ok((name.clone(), resolve_content(value, content, language)?));
    Ok(Fixture { props: fixture.props.iter().map(resolve).collect::<Result<_, _>>()?, slots: fixture.slots.clone(), remembers: fixture.remembers.clone() })
}
