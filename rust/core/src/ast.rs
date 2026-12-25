use serde::{Deserialize, Serialize};

pub use crate::diagnostics::Span;
use crate::expression::Condition;
use crate::text::is_markup_space;

/// Each node keeps the exact source of its own tokens in `raw` fields. The serializer
/// prints those when present and the canonical form when not, so whoever changes a part
/// of a node has to take away the `raw` of that part.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Node {
    Text(TextNode),
    Expression(ExpressionNode),
    Comment(CommentNode),
    Element(ElementNode),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TextNode {
    /// Decoded text.
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub span: Option<Span>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ExpressionNode {
    pub condition: Condition,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub span: Option<Span>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CommentNode {
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub span: Option<Span>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum AttributeValue {
    Bare,
    Static { value: String },
    Expression { condition: Condition },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Attribute {
    pub name: String,
    pub value: AttributeValue,
    /// Source of the attribute, including the whitespace before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub span: Option<Span>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElementNode {
    pub name: String,
    pub attributes: Vec<Attribute>,
    pub children: Vec<Node>,
    /// Source from the last attribute to the end of the opening tag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_open_end: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_close: Option<String>,
    /// Span of the opening tag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub span: Option<Span>,
}

pub const VOID_ELEMENTS: [&str; 13] = ["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"];

impl TextNode {
    pub fn source(&self) -> &str {
        self.raw.as_deref().unwrap_or(&self.value)
    }

    /// A text that is written as it is.
    pub fn plain(text: impl Into<String>) -> Self {
        let value = text.into();
        Self { raw: Some(value.clone()), value, span: None }
    }
}

impl ElementNode {
    pub fn attribute(&self, name: &str) -> Option<&Attribute> {
        self.attributes.iter().find(|attribute| attribute.name == name)
    }

    pub fn is_void(&self) -> bool {
        VOID_ELEMENTS.contains(&self.name.as_str())
    }
}

impl Node {
    pub fn as_element(&self) -> Option<&ElementNode> {
        if let Self::Element(element) = self { Some(element) } else { None }
    }

    pub fn span(&self) -> Option<Span> {
        match self {
            Self::Text(node) => node.span,
            Self::Expression(node) => node.span,
            Self::Comment(node) => node.span,
            Self::Element(node) => node.span,
        }
    }

    /// Whitespace and comments: nothing that the component renders by itself.
    pub fn is_blank(&self) -> bool {
        match self {
            Self::Comment(_) => true,
            Self::Text(text) => text.value.chars().all(|c| is_markup_space(c) || c == '\u{feff}'),
            _ => false,
        }
    }
}
