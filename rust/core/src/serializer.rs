use crate::ast::{Attribute, AttributeValue, ElementNode, Node};
use crate::entities::{escape_attribute, escape_text};
use crate::expression::print_condition;

/// Prints source text where a node kept it and the canonical form where it did not.
pub fn serialize(nodes: &[Node]) -> String {
    let mut out = String::new();
    nodes.iter().for_each(|node| print_node(node, &mut out));
    out
}

fn print_node(node: &Node, out: &mut String) {
    match node {
        Node::Text(text) => out.push_str(&text.raw.clone().unwrap_or_else(|| escape_text(&text.value))),
        Node::Expression(node) => {
            out.push_str(&node.raw.clone().unwrap_or_else(|| format!("{{{}}}", print_condition(&node.condition))));
        }
        Node::Comment(comment) => {
            out.push_str("<!--");
            out.push_str(&comment.value);
            out.push_str("-->");
        }
        Node::Element(element) => {
            print_open_tag(element, out);
            if element.is_void() {
                return;
            }
            element.children.iter().for_each(|child| print_node(child, out));
            match &element.raw_close {
                Some(raw) => out.push_str(raw),
                None => out.push_str(&format!("</{}>", element.name)),
            }
        }
    }
}

pub(crate) fn print_open_tag(element: &ElementNode, out: &mut String) {
    out.push('<');
    out.push_str(&element.name);
    for attribute in &element.attributes {
        match &attribute.raw {
            Some(raw) => out.push_str(raw),
            None => {
                out.push(' ');
                out.push_str(&print_attribute(attribute));
            }
        }
    }
    out.push_str(element.raw_open_end.as_deref().unwrap_or(">"));
}

/// The canonical form of an attribute.
pub(crate) fn print_attribute(Attribute { name, value, .. }: &Attribute) -> String {
    match value {
        AttributeValue::Bare => name.clone(),
        AttributeValue::Static { value } => format!("{name}=\"{}\"", escape_attribute(value)),
        AttributeValue::Expression { condition } => format!("{name}=\"{{{}}}\"", print_condition(condition)),
    }
}
