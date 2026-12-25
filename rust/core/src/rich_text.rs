use serde::{Deserialize, Serialize};

use crate::text::{is_space, run, trim};

/// `Rich` is markup inside a line, a `RichText`; `Blocks` also has paragraphs and lists, a `RichBlocks`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RichKind {
    // In alphabetical order, as the exported code has them.
    Blocks,
    Rich,
}

const INLINE: [&str; 4] = ["em", "strong", "br", "a"];
const INSIDE: [&str; 5] = ["em", "strong", "br", "a", "code"];
const BLOCKS: [&str; 8] = ["p", "h2", "h3", "h4", "ul", "ol", "dl", "blockquote"];

/// What each tag may hold in a text with blocks; `None` is the text itself.
fn may_hold(holder: Option<&str>, name: &str) -> bool {
    match holder {
        None | Some("blockquote") => BLOCKS.contains(&name),
        Some("ul" | "ol") => name == "li",
        Some("dl") => name == "dt" || name == "dd",
        Some("li" | "dd") => INSIDE.contains(&name) || BLOCKS.contains(&name),
        Some(_) => INSIDE.contains(&name),
    }
}

impl RichKind {
    /// Name of its type in the format.
    pub fn type_name(self) -> &'static str {
        match self {
            Self::Rich => "RichText",
            Self::Blocks => "RichBlocks",
        }
    }

    /// The value of the scope attribute in an element that holds one.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Rich => "rich",
            Self::Blocks => "blocks",
        }
    }

    pub fn has_tag(self, name: &str) -> bool {
        match self {
            Self::Rich => INLINE.contains(&name),
            Self::Blocks => INSIDE.contains(&name) || BLOCKS.contains(&name) || matches!(name, "li" | "dt" | "dd"),
        }
    }
}

/// Elements that may hold blocks. In others, such as `<p>`, the browser moves them out.
pub const BLOCK_HOLDERS: [&str; 20] = [
    "address",
    "article",
    "aside",
    "blockquote",
    "dd",
    "details",
    "dialog",
    "div",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "header",
    "li",
    "main",
    "nav",
    "section",
    "td",
    "th",
];

/// Whether a link may go to an address. It is as strict as the exported code needs, which does not check.
pub fn is_safe_address(address: &str) -> bool {
    // The browser drops some control characters and reads references, which could hide a scheme.
    if address.contains(|c: char| c <= ' ' || matches!(c, '<' | '>' | '"')) {
        return false;
    }
    let lower = address.to_ascii_lowercase();
    if ["&#", "&colon", "&tab", "&newline"].iter().any(|reference| lower.contains(reference)) {
        return false;
    }
    // A mark that the site replaces, as in {link:contact}: no scheme starts with a brace.
    if address.starts_with('{') {
        return true;
    }
    match lower.find([':', '/', '?', '#']) {
        Some(at) if lower[at..].starts_with(':') => ["http", "https", "mailto", "tel"].contains(&&lower[..at]),
        _ => true,
    }
}

/// Why a text is not valid, or `None` if it is.
pub fn rich_text_problem(text: &str, kind: RichKind) -> Option<String> {
    let mut open: Vec<&str> = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find('<') {
        let (before, from) = rest.split_at(start);
        let tag = &from[..from.find('>').map_or(from.len(), |end| end + 1)];
        rest = &from[tag.len()..];
        let holder = open.last().copied();
        let allowed = |name: &str| if kind == RichKind::Rich { INLINE.contains(&name) } else { may_hold(holder, name) };
        if !trim(before).is_empty() && !allowed("em") {
            return Some(misplaced_text(holder));
        }
        let closing = tag.strip_prefix("</").and_then(|tag| tag.strip_suffix('>')).filter(|name| *name != "br" && kind.has_tag(name));
        if let Some(closing) = closing {
            if open.pop() != Some(closing) {
                return Some(format!("\"{tag}\" does not close the last open tag."));
            }
            continue;
        }
        let Some((name, attributes)) = open_tag(tag).filter(|(name, _)| kind.has_tag(name) && (*name == "br" || !tag.ends_with("/>"))) else {
            let names = match kind {
                RichKind::Rich => "only <em>, <strong>, <br> and <a href=\"…\">",
                RichKind::Blocks => "only paragraphs, headings from <h2> to <h4>, lists, quotes, <em>, <strong>, <code>, <br> and <a href=\"…\">",
            };
            return Some(format!("\"{tag}\" is not allowed: {names}. A literal \"<\" is &lt;."));
        };
        if !allowed(name) {
            let place = holder.map_or("outside a paragraph or list".into(), |holder| format!("inside <{holder}>"));
            return Some(format!("<{name}> cannot be {place}."));
        }
        if name != "a" && !attributes.is_empty() {
            return Some(format!("<{name}> takes no attributes."));
        }
        if name == "br" {
            continue;
        }
        if name == "a" {
            if open.contains(&"a") {
                return Some("A link cannot be inside another.".into());
            }
            if let Some((wrong, _)) = attributes.iter().find(|(name, _)| !matches!(*name, "href" | "target" | "rel")) {
                return Some(format!("A link only takes href, target and rel, not \"{wrong}\"."));
            }
            let mut addresses = attributes.iter().filter(|(name, _)| *name == "href");
            let (Some((_, address)), None) = (addresses.next(), addresses.next()) else {
                return Some("A link needs one href.".into());
            };
            if !is_safe_address(address) {
                return Some(format!("A link cannot go to \"{address}\"."));
            }
        }
        open.push(name);
    }
    if let Some(name) = open.last() {
        return Some(format!("<{name}> is not closed."));
    }
    (kind == RichKind::Blocks && !trim(rest).is_empty()).then(|| misplaced_text(None))
}

/// Name and attributes of a tag such as `<a href="/x">`, if it is one.
fn open_tag(tag: &str) -> Option<(&str, Vec<(&str, &str)>)> {
    let mut rest = tag.strip_prefix('<')?;
    let length = run(rest, |c| c.is_ascii_lowercase() || c.is_ascii_digit());
    let name = &rest[..length];
    name.starts_with(|c: char| c.is_ascii_lowercase()).then_some(())?;
    rest = &rest[length..];
    let mut attributes = Vec::new();
    loop {
        let spaces = run(rest, is_space);
        let from = &rest[spaces..];
        if from == ">" || from == "/>" {
            return Some((name, attributes));
        }
        let length = run(from, |c| c.is_ascii_lowercase());
        if spaces == 0 || length == 0 {
            return None;
        }
        let value = from[length..].strip_prefix("=\"")?;
        let end = value.find('"')?;
        attributes.push((&from[..length], &value[..end]));
        rest = &value[end + 1..];
    }
}

fn misplaced_text(holder: Option<&str>) -> String {
    holder.map_or("Its text must be inside a paragraph, a heading or a list.".into(), |holder| format!("<{holder}> cannot hold text of its own."))
}
