//! Makes the texts that are written in a component be texts of the site, which has them in each language.

use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use serde_json::json;

use crate::ast::{AttributeValue, ElementNode, Node};
use crate::operations::{self, NewValue, Operation, apply_operations};
use crate::parser::parse;
use crate::project::ProjectSource;
use crate::tree::{NodePath, indexed_children};
use crate::types::Type;
use crate::validate::{Signature, is_reserved, validate_project};

/// Attributes of HTML that people read or hear.
const READ: [&str; 5] = ["alt", "title", "placeholder", "aria-label", "label"];
const MAX_NAME: usize = 24;

/// One text that is written in the markup.
struct Written {
    node: NodePath,
    /// `None` for the text of a node.
    attribute: Option<String>,
    text: String,
}

/// How a project is after its texts are of the site.
#[derive(Clone, Debug)]
pub struct Translatable {
    /// Without the texts, which go to the file of the first language.
    pub project: ProjectSource,
    pub file: String,
    /// By their key in the file.
    pub texts: IndexMap<String, String>,
    /// The ones that changed.
    pub components: IndexSet<String>,
}

/// The file with the texts of a component. A state has one with its own name, without the one of its app.
pub fn file_of(component: &str) -> String {
    format!("{}.yml", component.rsplit('/').next().unwrap_or(component))
}

/// Takes the texts of a node, and of all in it, out of the markup. `taken` are the keys that the file has.
pub fn make_translatable(project: &ProjectSource, component: &str, node: &[usize], taken: &[String]) -> Result<Translatable, String> {
    let source = project.components.get(component).ok_or_else(|| format!("There is no component \"{component}\"."))?;
    let root = root_of(&source.html)?;
    let signatures = validate_project(project).signatures;
    let mut found = Vec::new();
    collect(&Node::Element(root), &mut Vec::new(), &signatures, &mut found);
    found.retain(|written| written.node.starts_with(node));
    if found.is_empty() {
        return Err("It has no text of its own.".into());
    }
    let mut result = Translatable { project: project.clone(), file: file_of(component), texts: IndexMap::new(), components: IndexSet::new() };
    let mut names = Vec::new();
    for Written { text, .. } in &found {
        let mut busy = [taken, &names[..]].concat();
        busy.extend(props_of(project, component));
        names.push(free_name(&name_for(text), &busy));
    }
    // From the end: taking a text away can move what follows it.
    for (Written { node, attribute, .. }, name) in found.iter().zip(&names).rev() {
        let value = format!("{{{name}}}");
        let operation = match attribute {
            Some(attribute) => Operation::SetAttr { node: node.clone(), name: attribute.clone(), value: Some(NewValue::Text(value)) },
            None => Operation::SetText { node: node.clone(), text: value },
        };
        result.apply(component, &[operation])?;
    }
    for (Written { text, .. }, name) in found.into_iter().zip(names) {
        result.lift(component, &name, &format!("{}#{name}", file_of(component)))?;
        result.texts.insert(name, text);
    }
    Ok(result)
}

impl Translatable {
    fn apply(&mut self, component: &str, operations: &[Operation]) -> Result<(), String> {
        // It has errors until all that uses it changes too.
        self.project = apply_operations(&self.project, component, operations).map_err(|error| error.message)?.project;
        self.components.insert(component.into());
        Ok(())
    }

    /// Adds a prop with a text of the site, and gives it from everything that uses the component.
    fn lift(&mut self, component: &str, name: &str, address: &str) -> Result<(), String> {
        let prop =
            Operation::AddProp { name: name.into(), kind: "string".into(), optional: None, default: None, fixture: Some(json!({ "$content": address })) };
        self.apply(component, &[prop])?;
        let users: Vec<(String, Vec<NodePath>)> = self
            .project
            .components
            .iter()
            .filter(|(user, _)| *user != component)
            .filter_map(|(user, source)| {
                let mut found = Vec::new();
                instances(&root_of(&source.html).ok()?, component, &mut Vec::new(), &mut found);
                (!found.is_empty()).then(|| (user.clone(), found))
            })
            .collect();
        for (user, places) in users {
            let own = free_name(name, &props_of(&self.project, &user));
            let value = format!("{{{own}}}");
            let given: Vec<Operation> =
                places.into_iter().map(|node| Operation::SetAttr { node, name: name.into(), value: Some(NewValue::Text(value.clone())) }).collect();
            self.apply(&user, &given)?;
            self.lift(&user, &own, address)?;
        }
        Ok(())
    }
}

fn root_of(html: &str) -> Result<ElementNode, String> {
    let nodes = parse(html).map_err(|error| error.0.message)?;
    nodes.into_iter().find_map(|node| if let Node::Element(element) = node { Some(element) } else { None }).ok_or_else(|| "It has no markup.".into())
}

fn props_of(project: &ProjectSource, component: &str) -> Vec<String> {
    let props = project.components.get(component).and_then(|source| operations::props_of(&source.html).ok());
    props.unwrap_or_default().into_iter().map(|prop| prop.name).collect()
}

fn instances(element: &ElementNode, name: &str, path: &mut NodePath, found: &mut Vec<NodePath>) {
    for (index, child) in indexed_children(element).enumerate() {
        let Node::Element(child) = child else { continue };
        path.push(index);
        if child.name == name {
            found.push(path.clone());
        }
        instances(child, name, path, found);
        path.pop();
    }
}

fn collect(node: &Node, path: &mut NodePath, signatures: &IndexMap<String, Rc<Signature>>, found: &mut Vec<Written>) {
    let mut add = |attribute: Option<&String>, text: &str| {
        if text.contains(char::is_alphabetic) {
            let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
            found.push(Written { node: path.clone(), attribute: attribute.cloned(), text });
        }
    };
    match node {
        Node::Text(text) => add(None, &text.value),
        Node::Element(element) => {
            // The template says what the component is.
            for attribute in element.attributes.iter().filter(|_| element.name != "template") {
                let AttributeValue::Static { value } = &attribute.value else { continue };
                let is_read = match signatures.get(&element.name) {
                    Some(used) => used.props.get(&attribute.name).is_some_and(|prop| matches!(prop.kind, Type::String)),
                    None => READ.contains(&attribute.name.as_str()),
                };
                if is_read {
                    add(Some(&attribute.name), value);
                }
            }
            for (index, child) in indexed_children(element).enumerate() {
                path.push(index);
                collect(child, path, signatures, found);
                path.pop();
            }
        }
        _ => {}
    }
}

/// A name with the first words of a text.
fn name_for(text: &str) -> String {
    let words = text.split(|c: char| !c.is_alphanumeric()).map(plain).filter(|word| !word.is_empty());
    let mut name = String::new();
    for word in words.skip_while(|word| word.starts_with(|c: char| c.is_ascii_digit())) {
        let word = word.to_ascii_lowercase();
        if !name.is_empty() && name.len() + word.len() > MAX_NAME {
            break;
        }
        let (first, rest) = word.split_at(1);
        name += &(if name.is_empty() { word.clone() } else { first.to_ascii_uppercase() + rest });
    }
    name.truncate(MAX_NAME);
    if name.is_empty() { "text".into() } else { name }
}

/// Without accents, and without the letters that a name cannot have.
fn plain(word: &str) -> String {
    const ACCENTS: [(&str, char); 8] = [("áàâäãå", 'a'), ("éèêë", 'e'), ("íìîï", 'i'), ("óòôöõø", 'o'), ("úùûü", 'u'), ("ñ", 'n'), ("ç", 'c'), ("ýÿ", 'y')];
    let letter = |c: char| ACCENTS.iter().find(|(accented, _)| accented.contains(c)).map_or(c, |(_, plain)| *plain);
    word.to_lowercase().chars().map(letter).filter(char::is_ascii_alphanumeric).collect()
}

fn free_name(name: &str, taken: &[String]) -> String {
    let is_free = |name: &String| !taken.contains(name) && !is_reserved(name);
    let names = std::iter::once(name.to_owned()).chain((2..).map(|count| format!("{name}{count}")));
    names.into_iter().find(is_free).unwrap_or_default()
}
