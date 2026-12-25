use std::fmt;

use crate::ast::{ElementNode, Node, TextNode};
use crate::text::{is_blank, is_space as is_js_space, run};

/// Position of a node: the index at each level, starting from the children of
/// `<template component>`. Text that is only whitespace has no index. `[]` is the
/// `<template component>` itself.
pub type NodePath = Vec<usize>;

/// An operation that the document does not allow.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TreeError(pub String);

impl TreeError {
    pub fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}

impl fmt::Display for TreeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for TreeError {}

/// Whether a node is text that is only whitespace, and so has no index.
pub(crate) fn is_space(node: &Node) -> bool {
    matches!(node, Node::Text(text) if is_blank(text.source()))
}

/// The children that have an index.
pub fn indexed_children(element: &ElementNode) -> impl Iterator<Item = &Node> {
    element.children.iter().filter(|node| !is_space(node))
}

/// Where the child with an index is among all of them.
pub(crate) fn child_at(element: &ElementNode, index: usize) -> Option<usize> {
    element.children.iter().enumerate().filter(|(_, node)| !is_space(node)).nth(index).map(|(at, _)| at)
}

fn missing(path: &[usize]) -> TreeError {
    TreeError(format!("There is no node {}.", print_node_path(path)))
}

/// A node by its path, which is not empty.
pub fn node_at<'a>(root: &'a ElementNode, path: &[usize]) -> Result<&'a Node, TreeError> {
    let (last, parents) = path.split_last().ok_or_else(|| missing(path))?;
    let mut element = root;
    for index in parents {
        let child = child_at(element, *index).and_then(|at| element.children[at].as_element());
        element = child.ok_or_else(|| missing(path))?;
    }
    child_at(element, *last).map(|at| &element.children[at]).ok_or_else(|| missing(path))
}

pub fn element_at<'a>(root: &'a ElementNode, path: &[usize]) -> Result<&'a ElementNode, TreeError> {
    if path.is_empty() {
        return Ok(root);
    }
    node_at(root, path)?.as_element().ok_or_else(|| TreeError(format!("Node {} is not an element.", print_node_path(path))))
}

pub fn element_at_mut<'a>(root: &'a mut ElementNode, path: &[usize]) -> Result<&'a mut ElementNode, TreeError> {
    // The messages of the other one, before borrowing to change.
    element_at(root, path)?;
    let mut element = root;
    for index in path {
        let at = child_at(element, *index).ok_or_else(|| missing(path))?;
        let Node::Element(child) = &mut element.children[at] else { return Err(missing(path)) };
        element = child;
    }
    Ok(element)
}

pub fn print_node_path(path: &[usize]) -> String {
    if path.is_empty() { "[]".into() } else { path.iter().map(usize::to_string).collect::<Vec<_>>().join(".") }
}

/// The spaces and tabs after the last line break, if nothing else follows it.
fn trailing_indent(text: &str) -> Option<&str> {
    let indent = &text[text.rfind('\n')? + 1..];
    indent.chars().all(|c| c == ' ' || c == '\t').then_some(indent)
}

/// Indentation of the line where a node starts, or `None` if it does not start one.
fn indent_of(root: &ElementNode, path: &[usize]) -> Result<Option<String>, TreeError> {
    let Some((index, parent_path)) = path.split_last() else { return Ok(Some(String::new())) };
    let parent = element_at(root, parent_path)?;
    let at = child_at(parent, *index).ok_or_else(|| missing(path))?;
    Ok(match at.checked_sub(1).map(|before| &parent.children[before]) {
        Some(Node::Text(text)) => trailing_indent(text.source()).map(String::from),
        _ => None,
    })
}

fn is_preformatted(root: &ElementNode, path: &[usize]) -> Result<bool, TreeError> {
    for depth in 1..=path.len() {
        if element_at(root, &path[..depth])?.name == "pre" {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Moves the line breaks inside nodes from one indentation to another.
fn reindent(nodes: &mut [Node], from: &str, to: &str) {
    if from == to {
        return;
    }
    for node in nodes {
        match node {
            Node::Text(TextNode { value, raw: Some(raw), .. }) => {
                *raw = shift(raw, from, to);
                *value = shift(value, from, to);
            }
            Node::Element(element) => {
                for raw in element.attributes.iter_mut().filter_map(|attribute| attribute.raw.as_mut()) {
                    // Only the space before the name: a line break inside a value is content.
                    let lead = run(raw, is_js_space);
                    *raw = shift(&raw[..lead], from, to) + &raw[lead..];
                }
                if let Some(raw) = &mut element.raw_open_end {
                    *raw = shift(raw, from, to);
                }
                if element.name != "pre" {
                    reindent(&mut element.children, from, to);
                }
            }
            _ => {}
        }
    }
}

fn shift(raw: &str, from: &str, to: &str) -> String {
    let mut lines = raw.split('\n');
    let mut result = lines.next().unwrap_or_default().to_owned();
    for line in lines {
        result.push('\n');
        let indent = run(line, |c| c == ' ' || c == '\t');
        match line[..indent].strip_prefix(from) {
            Some(rest) => {
                result.push_str(to);
                result.push_str(rest);
                result.push_str(&line[indent..]);
            }
            None => result.push_str(line),
        }
    }
    result
}

fn space(raw: String) -> Node {
    Node::Text(TextNode::plain(raw))
}

/// Inserts nodes before the child at `index`, following the layout of the siblings.
pub fn insert_at(root: &mut ElementNode, parent_path: &[usize], index: usize, nodes: Vec<Node>, from: &str) -> Result<(), TreeError> {
    let mut nodes = trim(nodes);
    element_at(root, parent_path)?;
    let indent = indent_of(root, parent_path)?;
    let is_preformatted = is_preformatted(root, parent_path)?;
    let parent = element_at_mut(root, parent_path)?;
    require_content(parent)?;
    let count = indexed_children(parent).count();
    if index > count {
        let path = print_node_path(parent_path);
        return Err(TreeError(format!("Index {index} is out of range: {path} has {count} children.")));
    }

    let children = &mut parent.children;
    let position = children.iter().enumerate().filter(|(_, node)| !is_space(node)).map(|(at, _)| at).nth(index.min(count.saturating_sub(1)));
    let is_last = index == count;
    if is_preformatted {
        let at = if is_last { children.len() } else { position.unwrap_or(0) };
        children.splice(at..at, nodes);
        return Ok(());
    }
    let Some(at) = position else {
        let is_block = nodes.iter().any(|node| matches!(node, Node::Element(_)))
            && nodes.iter().all(|node| matches!(node, Node::Element(_) | Node::Comment(_)) || is_space(node));
        children.clear();
        match indent {
            Some(indent) if is_block => {
                let inner = format!("{indent}  ");
                reindent(&mut nodes, from, &inner);
                children.push(space(format!("\n{inner}")));
                children.append(&mut nodes);
                children.push(space(format!("\n{indent}")));
            }
            _ => {
                reindent(&mut nodes, from, indent.as_deref().unwrap_or(from));
                children.append(&mut nodes);
            }
        }
        return Ok(());
    };

    let separator = match at.checked_sub(1).map(|before| &children[before]) {
        Some(before @ Node::Text(text)) if is_space(before) => Some(text.source().to_owned()),
        _ => None,
    };
    let indent = separator.as_deref().and_then(trailing_indent).unwrap_or(from).to_owned();
    reindent(&mut nodes, from, &indent);
    let separator = separator.map(space);
    if is_last {
        children.splice(at + 1..at + 1, separator.into_iter().chain(nodes));
    } else {
        children.splice(at..at, nodes.into_iter().chain(separator));
    }
    Ok(())
}

pub(crate) fn require_content(element: &ElementNode) -> Result<(), TreeError> {
    if element.is_void() { Err(TreeError(format!("<{}> cannot have content.", element.name))) } else { Ok(()) }
}

pub fn remove_at(root: &mut ElementNode, path: &[usize]) -> Result<(), TreeError> {
    let Some((index, parent_path)) = path.split_last() else {
        return Err(TreeError::new("The component itself cannot be removed."));
    };
    node_at(root, path)?;
    let keeps_space = is_preformatted(root, parent_path)?;
    let parent = element_at_mut(root, parent_path)?;
    let at = child_at(parent, *index).ok_or_else(|| missing(path))?;
    let children = &mut parent.children;
    children.remove(at);
    if !keeps_space {
        if at > 0 && is_space(&children[at - 1]) {
            children.remove(at - 1);
        }
        if children.iter().all(is_space) {
            children.clear();
        }
    }
    Ok(())
}

/// Moves a node. `parent_path` and `index` refer to the tree before the move.
pub fn move_node(root: &mut ElementNode, path: &[usize], parent_path: &[usize], index: usize) -> Result<(), TreeError> {
    if path.is_empty() {
        return Err(TreeError::new("The component itself cannot be moved."));
    }
    if parent_path.starts_with(path) {
        return Err(TreeError::new("A node cannot be moved into itself."));
    }
    let copy = node_at(root, path)?.clone();
    let from = indent_of(root, path)?.unwrap_or_default();
    insert_at(root, parent_path, index, vec![copy], &from)?;
    let mut old = path.to_vec();
    let level = parent_path.len();
    if path.len() > level && path.starts_with(parent_path) && path[level] >= index {
        old[level] += 1;
    }
    remove_at(root, &old)
}

/// Nodes without the whitespace at the ends.
fn trim(mut nodes: Vec<Node>) -> Vec<Node> {
    let end = nodes.iter().rposition(|node| !is_space(node)).map_or(0, |last| last + 1);
    nodes.truncate(end);
    let start = nodes.iter().position(|node| !is_space(node)).unwrap_or(0);
    nodes.split_off(start)
}
