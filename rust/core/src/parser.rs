use crate::ast::{Attribute, AttributeValue, CommentNode, ElementNode, ExpressionNode, Node, TextNode, VOID_ELEMENTS};
use crate::diagnostics::{FormatError, Span};
use crate::entities::decode_entities;
use crate::expression::parse_condition;
use crate::text::{is_space, run};

/// Deeper documents would exhaust the stack of whoever walks them.
const MAX_DEPTH: usize = 400;

/// Parses a document or fragment into a lossless tree. It knows nothing about HTML nesting
/// rules or about the meaning of the format; see `validate_project` for that. Fails at the
/// first syntax error.
pub fn parse(source: &str) -> Result<Vec<Node>, FormatError> {
    let result = Parser { source, open: Vec::new(), children: Vec::new() }.run();
    if source.is_ascii() {
        return result;
    }
    // The parser counts bytes.
    let mut units = vec![0; source.len() + 1];
    let mut total = 0;
    for (at, c) in source.char_indices() {
        units[at] = total;
        total += c.len_utf16();
    }
    units[source.len()] = total;
    let convert = |span: &mut Option<Span>| {
        if let Some(span) = span {
            *span = Span { start: units[span.start], end: units[span.end] };
        }
    };
    match result {
        Ok(mut nodes) => {
            convert_spans(&mut nodes, &convert);
            Ok(nodes)
        }
        Err(mut error) => {
            convert(&mut error.0.span);
            Err(error)
        }
    }
}

fn convert_spans(nodes: &mut [Node], convert: &impl Fn(&mut Option<Span>)) {
    for node in nodes {
        match node {
            Node::Text(text) => convert(&mut text.span),
            Node::Expression(expression) => convert(&mut expression.span),
            Node::Comment(comment) => convert(&mut comment.span),
            Node::Element(element) => {
                convert(&mut element.span);
                element.attributes.iter_mut().for_each(|attribute| convert(&mut attribute.span));
                convert_spans(&mut element.children, convert);
            }
        }
    }
}

struct Parser<'a> {
    source: &'a str,
    /// Elements without their closing tag, each with the siblings before it.
    open: Vec<(ElementNode, Vec<Node>)>,
    children: Vec<Node>,
}

fn fail<T>(code: &'static str, message: impl Into<String>, start: usize, end: usize) -> Result<T, FormatError> {
    Err(FormatError::new(code, message, Some(Span { start, end })))
}

/// Length of a tag name at the start of a text; 0 if there is none.
fn tag_name(text: &str) -> usize {
    if !text.starts_with(|c: char| c.is_ascii_alphabetic()) {
        return 0;
    }
    run(text, |c| c.is_ascii_alphanumeric() || matches!(c, ':' | '.' | '_' | '-'))
}

impl Parser<'_> {
    fn run(mut self) -> Result<Vec<Node>, FormatError> {
        let source = self.source;
        let mut position = 0;
        while position < source.len() {
            let rest = &source[position..];
            if !rest.starts_with('<') {
                let end = position + rest.find('<').unwrap_or(rest.len());
                parse_text(source, position, end, &mut self.children)?;
                position = end;
            } else if let Some(comment) = rest.strip_prefix("<!--") {
                let Some(length) = comment.find("-->") else {
                    return fail("unclosed-comment", "This comment is not closed.", position, source.len());
                };
                let end = position + length + 7;
                let span = Some(Span { start: position, end });
                self.children.push(Node::Comment(CommentNode { value: comment[..length].into(), span }));
                position = end;
            } else if rest.starts_with("</") {
                position = self.close_tag(position)?;
            } else {
                position = self.open_tag(position)?;
            }
        }
        if let Some((ElementNode { name, span: Some(span), .. }, _)) = self.open.last() {
            return fail("unclosed-element", format!("<{name}> is not closed."), span.start, span.end);
        }
        Ok(self.children)
    }

    fn close_tag(&mut self, start: usize) -> Result<usize, FormatError> {
        let rest = &self.source[start + 2..];
        let length = tag_name(rest);
        let spaces = run(&rest[length..], is_space);
        if length == 0 || !rest[length + spaces..].starts_with('>') {
            return fail("invalid-tag", "Invalid closing tag.", start, start + 2);
        }
        let name = &rest[..length];
        let end = start + 2 + length + spaces + 1;
        let Some((mut element, siblings)) = self.open.pop() else {
            return fail("unexpected-close", format!("</{name}> closes nothing."), start, end);
        };
        if element.name != name {
            return fail("mismatched-close", format!("</{name}> found where </{}> was expected.", element.name), start, end);
        }
        element.raw_close = Some(self.source[start..end].into());
        element.children = std::mem::replace(&mut self.children, siblings);
        self.children.push(Node::Element(element));
        Ok(end)
    }

    fn open_tag(&mut self, start: usize) -> Result<usize, FormatError> {
        let source = self.source;
        let length = tag_name(&source[start + 1..]);
        if length == 0 {
            return fail("invalid-tag", "Write a literal \"<\" as &lt;.", start, start + 1);
        }
        let mut at = start + 1 + length;
        let name = &source[start + 1..at];
        if name.eq_ignore_ascii_case("script") || name.eq_ignore_ascii_case("style") {
            return fail("forbidden-element", format!("<{name}> is not allowed in a component."), start, at);
        }

        let mut attributes: Vec<Attribute> = Vec::new();
        while let Some((attribute, end)) = parse_attribute(source, at)? {
            if attributes.iter().any(|other| other.name == attribute.name) {
                return Err(FormatError::new("duplicate-attribute", format!("Attribute \"{}\" is repeated.", attribute.name), attribute.span));
            }
            attributes.push(attribute);
            at = end;
        }

        let rest = &source[at..];
        let spaces = run(rest, is_space);
        let is_closed = rest[spaces..].starts_with("/>");
        if !is_closed && !rest[spaces..].starts_with('>') {
            let next = rest.chars().next().map_or(0, char::len_utf8);
            return fail("invalid-tag", format!("The opening tag <{name}> is malformed."), start, at + next);
        }
        let end = at + spaces + if is_closed { 2 } else { 1 };
        let is_void = VOID_ELEMENTS.contains(&name);
        if is_closed && !is_void {
            return fail("self-closing", format!("<{name} /> is not allowed; write <{name}></{name}>."), start, end);
        }
        let element = ElementNode {
            name: name.into(),
            attributes,
            children: Vec::new(),
            raw_open_end: Some(source[at..end].into()),
            raw_close: None,
            span: Some(Span { start, end }),
        };
        if is_void {
            self.children.push(Node::Element(element));
        } else if self.open.len() >= MAX_DEPTH {
            return fail("too-deep", format!("More than {MAX_DEPTH} elements are one inside another."), start, end);
        } else {
            self.open.push((element, std::mem::take(&mut self.children)));
        }
        Ok(end)
    }
}

/// The attribute at a position, spaces before it included, and where it ends.
fn parse_attribute(source: &str, at: usize) -> Result<Option<(Attribute, usize)>, FormatError> {
    let start = at + run(&source[at..], is_space);
    let name_end = start + run(&source[start..], |c| !is_space(c) && !matches!(c, '"' | '\'' | '<' | '>' | '/' | '='));
    if start == at || name_end == start {
        return Ok(None);
    }
    let name = &source[start..name_end];
    let (value, end) = match parse_value(&source[name_end..]) {
        Some((value, length)) => (Some(value), name_end + length),
        None => (None, name_end),
    };
    let span = Span { start, end };
    if !is_attribute_name(name) {
        return Err(FormatError::new("invalid-attribute-name", format!("\"{name}\" is not a valid attribute name."), Some(span)));
    }
    let value = match value {
        Some(value) => attribute_value(value, span)?,
        None => AttributeValue::Bare,
    };
    Ok(Some((Attribute { name: name.into(), value, raw: Some(source[at..end].into()), span: Some(span) }, end)))
}

pub(crate) fn is_attribute_name(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ':' | '.' | '-'))
}

/// The text of `= "value"` at the start of a text, and the length of all of it.
fn parse_value(text: &str) -> Option<(&str, usize)> {
    let equals = run(text, is_space);
    let after = text[equals..].strip_prefix('=')?;
    let start = equals + 1 + run(after, is_space);
    let rest = &text[start..];
    if let Some(quote @ ('"' | '\'')) = rest.chars().next() {
        let length = rest[1..].find(quote)?;
        return Some((&rest[1..=length], start + length + 2));
    }
    let length = run(rest, |c| !is_space(c) && !matches!(c, '"' | '\'' | '=' | '<' | '>' | '`'));
    (length > 0).then(|| (&rest[..length], start + length))
}

fn attribute_value(source: &str, span: Span) -> Result<AttributeValue, FormatError> {
    if !source.contains(['{', '}']) {
        return Ok(AttributeValue::Static { value: decode(source, span)? });
    }
    let inner = source.strip_prefix('{').and_then(|text| text.strip_suffix('}')).filter(|text| !text.contains(['{', '}']));
    let Some(inner) = inner else {
        let message = "An attribute is either static or exactly one {expression}. Write literal braces as &#123; and &#125;.";
        return Err(FormatError::new("mixed-attribute", message, Some(span)));
    };
    let condition = parse_condition(inner).ok_or_else(|| invalid_expression(source, span))?;
    Ok(AttributeValue::Expression { condition })
}

fn parse_text(source: &str, start: usize, end: usize, children: &mut Vec<Node>) -> Result<(), FormatError> {
    let mut at = start;
    while at < end {
        let rest = &source[at..end];
        let is_expression = rest.starts_with('{');
        let length = if is_expression {
            rest[1..].find(['{', '}']).filter(|close| rest[1 + close..].starts_with('}')).map_or(1, |close| close + 2)
        } else {
            rest.find(['{', '}']).unwrap_or(rest.len()).max(1)
        };
        let raw = &rest[..length];
        let span = Span { start: at, end: at + length };
        if raw == "{" || raw == "}" {
            return Err(FormatError::new("unbalanced-brace", "Write literal braces as &#123; and &#125;.", Some(span)));
        }
        children.push(if is_expression {
            let condition = parse_condition(&raw[1..length - 1]).ok_or_else(|| invalid_expression(raw, span))?;
            Node::Expression(ExpressionNode { condition, raw: Some(raw.into()), span: Some(span) })
        } else {
            Node::Text(TextNode { value: decode(raw, span)?, raw: Some(raw.into()), span: Some(span) })
        });
        at += length;
    }
    Ok(())
}

fn decode(raw: &str, span: Span) -> Result<String, FormatError> {
    decode_entities(raw).map_err(|reference| {
        let message = format!("{reference} is not supported; write the character itself or a numeric reference.");
        FormatError::new("unsupported-entity", message, Some(span))
    })
}

fn invalid_expression(source: &str, span: Span) -> FormatError {
    FormatError::new("invalid-expression", format!("{source} is not a property path, optionally negated."), Some(span))
}
