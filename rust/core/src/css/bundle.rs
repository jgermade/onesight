use crate::json::quote;
use crate::stylesheet::{Block, CssNode, Kind, Stylesheet, walk_mut};
use crate::text::{is_space, run};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CssFile {
    /// What the addresses inside it are relative to, for the caller.
    pub path: String,
    pub css: String,
}

pub trait CssReader {
    /// The file that an `@import` names, or `None` if there is none.
    fn open(&mut self, address: &str, from: &str) -> Option<CssFile>;
    /// The address to write instead of one in `url()`.
    fn address(&mut self, address: &str, from: &str) -> String;
    fn problem(&mut self, message: String);
}

/// Puts the content of each `@import` in its place, and rewrites the addresses of other files.
pub fn bundle_css(file: &CssFile, reader: &mut impl CssReader) -> String {
    bundle(file, reader, &mut Vec::new()).to_string()
}

fn is_remote(address: &str) -> bool {
    let is_scheme = |scheme: &str| {
        scheme.starts_with(|c: char| c.is_ascii_alphabetic()) && scheme.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
    };
    address.starts_with("//") || address.split_once(':').is_some_and(|(scheme, _)| is_scheme(scheme))
}

fn bundle(file: &CssFile, reader: &mut impl CssReader, parents: &mut Vec<String>) -> Stylesheet {
    let mut sheet = match Stylesheet::parse(&file.css) {
        Ok(sheet) => sheet,
        Err(error) => {
            reader.problem(format!("{}: {} (line {}).", file.path, error.reason, error.line));
            return Stylesheet::default();
        }
    };
    while let Some(at) = sheet.root.nodes.iter().position(|node| is_named(node, "charset")) {
        sheet.remove(at);
    }
    walk_mut(&mut sheet.root.nodes, &mut |node| {
        if let Kind::Declaration { value, .. } = &mut node.kind {
            let changed = change_addresses(value.get(), &mut |address| {
                let is_kept = address.is_empty() || address.starts_with(['/', '#']) || is_remote(address);
                (!is_kept).then(|| reader.address(address, &file.path))
            });
            value.set(&changed);
        }
    });

    parents.push(file.path.clone());
    let mut at = 0;
    while at < sheet.root.nodes.len() {
        let Some((_, params)) = sheet.root.nodes[at].as_at_rule().filter(|_| is_named(&sheet.root.nodes[at], "import")) else {
            at += 1;
            continue;
        };
        let import = Import::parse(params);
        let found = if is_remote(&import.address) { None } else { reader.open(&import.address, &file.path) };
        let Some(found) = found else {
            reader.problem(if is_remote(&import.address) {
                format!("{}: \"{}\" is not loaded, because it is on the network.", file.path, import.address)
            } else {
                format!("{}: there is no file for @import \"{}\".", file.path, import.address)
            });
            sheet.remove(at);
            continue;
        };
        let nodes = if parents.contains(&found.path) { Vec::new() } else { bundle(&found, reader, parents).root.nodes };
        let nodes = import.wrap(nodes);
        let import = sheet.root.nodes.remove(at);
        let count = nodes.len();
        sheet.root.nodes.splice(at..at, nodes);
        // The first one takes the place of the import, also its spaces.
        if let Some(first) = sheet.root.nodes.get_mut(at) {
            first.before = import.before;
        }
        at += count;
    }
    parents.pop();
    sheet
}

fn is_named(node: &CssNode, expected: &str) -> bool {
    node.as_at_rule().is_some_and(|(name, _)| name.eq_ignore_ascii_case(expected))
}

/// Rewrites the addresses in `url()` for which a function gives another.
fn change_addresses(value: &str, change: &mut impl FnMut(&str) -> Option<String>) -> String {
    let lower = value.to_ascii_lowercase();
    let mut result = String::new();
    let mut end = 0;
    for (at, _) in lower.match_indices("url(") {
        if at < end {
            continue;
        }
        let Some((address, length)) = address_in(&value[at + 4..]) else { continue };
        let Some(changed) = change(address) else { continue };
        result.push_str(&value[end..at]);
        result.push_str(&format!("url({})", quote(&changed)));
        end = at + 4 + length;
    }
    result + &value[end..]
}

/// The address after `url(`, and the length of all of it, with the closing parenthesis.
fn address_in(text: &str) -> Option<(&str, usize)> {
    let start = run(text, is_space);
    let (address, length) = quoted(&text[start..]).unwrap_or_else(|| {
        let length = run(&text[start..], |c| !is_space(c) && !matches!(c, '"' | '\'' | ')'));
        (&text[start..start + length], length)
    });
    let end = start + length + run(&text[start + length..], is_space);
    text[end..].starts_with(')').then_some((address, end + 1))
}

/// The content of a text in quotes at the start, and its length with them.
fn quoted(text: &str) -> Option<(&str, usize)> {
    let quote = text.chars().next().filter(|c| matches!(c, '"' | '\''))?;
    let length = text[1..].find(quote)?;
    Some((&text[1..=length], length + 2))
}

#[derive(Debug, Default)]
struct Import {
    address: String,
    layer: Option<String>,
    supports: Option<String>,
    media: String,
}

impl Import {
    fn parse(params: &str) -> Self {
        let inner = params.get(..4).filter(|start| start.eq_ignore_ascii_case("url(")).map_or(params, |_| params[4..].trim_start_matches(is_space));
        let (address, length) = quoted(inner).unwrap_or_else(|| {
            let length = run(inner, |c| !is_space(c) && !matches!(c, '"' | '\'' | ')'));
            (&inner[..length], length)
        });
        let mut rest = inner[length..].trim_start_matches(is_space);
        rest = rest.strip_prefix(')').unwrap_or(rest).trim_start_matches(is_space);
        let mut import = Self { address: address.into(), ..Self::default() };
        if let Some(after) = strip_word(rest, "layer") {
            if let Some(end) = after.strip_prefix('(').and_then(|_| after.find(')')).filter(|end| ends_word(&after[end + 1..])) {
                import.layer = Some(after[1..end].into());
                rest = &after[end + 1..];
            } else if ends_word(after) {
                import.layer = Some(String::new());
                rest = after;
            }
            rest = rest.trim_start_matches(is_space);
        }
        if let Some(after) = strip_word(rest, "supports").and_then(|after| after.strip_prefix('('))
            && let Some((end, _)) = after.match_indices(')').find(|(end, _)| ends_word(&after[end + 1..]))
        {
            import.supports = Some(after[..end].into());
            rest = after[end + 1..].trim_start_matches(is_space);
        }
        import.media = rest.into();
        import
    }

    /// Puts nodes inside the conditions of the import.
    fn wrap(&self, mut nodes: Vec<CssNode>) -> Vec<CssNode> {
        let mut wrap = |name: &str, params: &str| {
            let mut block = Block::default();
            std::mem::take(&mut nodes).into_iter().for_each(|node| block.append(node));
            nodes = vec![CssNode::at_rule(name, params, block.nodes)];
        };
        if !self.media.is_empty() {
            wrap("media", &self.media);
        }
        if let Some(supports) = &self.supports {
            let text = supports.trim_start_matches(is_space);
            let is_whole =
                text.starts_with('(') || strip_word(text, "not").is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'));
            wrap("supports", &if is_whole { supports.clone() } else { format!("({supports})") });
        }
        if let Some(layer) = &self.layer {
            wrap("layer", layer);
        }
        nodes
    }
}

fn strip_word<'a>(text: &'a str, word: &str) -> Option<&'a str> {
    text.get(..word.len()).filter(|start| start.eq_ignore_ascii_case(word)).map(|_| &text[word.len()..])
}

fn ends_word(rest: &str) -> bool {
    rest.is_empty() || rest.starts_with(is_space)
}
