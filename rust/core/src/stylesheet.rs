//! A lossless tree of a stylesheet. It reads and writes as PostCSS (MIT, Andrey Sitnik) does,
//! also in what it guesses for the spaces of new nodes, so that files keep their style.

use std::fmt;

use crate::text::{is_markup_space, is_space, run, trim, utf16_len};

const MAX_DEPTH: usize = 200;

/// Text that is not CSS. The line and the column start at 1.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CssError {
    pub reason: String,
    pub line: usize,
    pub column: usize,
}

impl fmt::Display for CssError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "<css input>:{}:{}: {}", self.line, self.column, self.reason)
    }
}

impl std::error::Error for CssError {}

/// A text without its comments, and with them if it had any.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Raw {
    clean: String,
    raw: Option<String>,
}

impl Raw {
    pub fn get(&self) -> &str {
        &self.clean
    }

    pub fn set(&mut self, value: &str) {
        if self.clean != value {
            *self = Self::from(value);
        }
    }

    fn source(&self) -> &str {
        self.raw.as_deref().unwrap_or(&self.clean)
    }
}

impl From<&str> for Raw {
    fn from(value: &str) -> Self {
        Self { clean: value.into(), raw: None }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Kind {
    Rule {
        selector: Raw,
    },
    AtRule {
        name: String,
        after_name: Option<String>,
        params: Raw,
    },
    Declaration {
        property: String,
        value: Raw,
        important: bool,
        important_raw: Option<String>,
    },
    /// With its delimiters.
    Comment(String),
}

/// The fields that are `None` take the style of the rest of the file when it is written.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CssNode {
    pub kind: Kind,
    /// Spaces before it.
    pub before: Option<String>,
    /// From the name to the value, or from the selector to the brace.
    pub between: Option<String>,
    /// `None` for what has no block.
    pub block: Option<Block>,
    /// A semicolon after the block, with the spaces before it.
    own_semicolon: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Block {
    pub nodes: Vec<CssNode>,
    /// Spaces before the closing brace.
    pub after: Option<String>,
    /// Whether the last declaration has one.
    pub semicolon: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Stylesheet {
    pub root: Block,
    has_bom: bool,
}

fn without_text(spaces: &str) -> String {
    spaces.chars().filter(|c| is_space(*c)).collect()
}

impl CssNode {
    fn new(kind: Kind, block: Option<Block>) -> Self {
        Self { kind, before: None, between: None, block, own_semicolon: None }
    }

    pub fn declaration(property: &str, value: &str, important: bool) -> Self {
        Self::new(Kind::Declaration { property: property.into(), value: value.into(), important, important_raw: None }, None)
    }

    pub fn rule(selector: &str) -> Self {
        Self::new(Kind::Rule { selector: selector.into() }, Some(Block::default()))
    }

    pub fn at_rule(name: &str, params: &str, nodes: Vec<Self>) -> Self {
        let kind = Kind::AtRule { name: name.into(), after_name: None, params: params.into() };
        Self::new(kind, Some(Block { nodes, ..Block::default() }))
    }

    pub fn nodes(&self) -> &[Self] {
        self.block.as_ref().map_or(&[], |block| &block.nodes)
    }

    pub fn selector(&self) -> Option<&str> {
        if let Kind::Rule { selector } = &self.kind { Some(selector.get()) } else { None }
    }

    /// Name and value of a declaration.
    pub fn as_declaration(&self) -> Option<(&str, &str)> {
        if let Kind::Declaration { property, value, .. } = &self.kind { Some((property, value.get())) } else { None }
    }

    /// Name and parameters of an at-rule.
    pub fn as_at_rule(&self) -> Option<(&str, &str)> {
        if let Kind::AtRule { name, params, .. } = &self.kind { Some((name, params.get())) } else { None }
    }

    pub fn is_keyframes(&self) -> bool {
        self.as_at_rule().is_some_and(|(name, _)| name.to_ascii_lowercase().ends_with("keyframes"))
    }
}

impl Block {
    /// Adds a node at the end, with the spaces of the last one if it brings none.
    pub fn append(&mut self, mut node: CssNode) {
        if node.before.is_none() {
            node.before = self.nodes.last().and_then(|last| last.before.as_deref()).map(without_text);
        }
        self.nodes.push(node);
    }

    /// Puts a node at a position, with the spaces of `sample` if it brings none.
    pub fn insert(&mut self, at: usize, mut node: CssNode, sample: usize) {
        if node.before.is_none() {
            node.before = self.nodes[sample].before.as_deref().map(without_text);
        }
        self.nodes.insert(at, node);
    }
}

/// Calls a function for every node, each one before the ones inside it, until it returns `false`.
pub fn walk<'a>(nodes: &'a [CssNode], visit: &mut impl FnMut(&'a CssNode) -> bool) -> bool {
    nodes.iter().all(|node| visit(node) && walk(node.nodes(), visit))
}

/// Calls a function for every rule that is not a step of an animation.
pub fn walk_rules<'a>(nodes: &'a [CssNode], visit: &mut impl FnMut(&'a str)) {
    for node in nodes {
        if let Some(selector) = node.selector() {
            visit(selector);
        }
        if !node.is_keyframes() {
            walk_rules(node.nodes(), visit);
            continue;
        }
        for step in node.nodes() {
            walk_rules(step.nodes(), visit);
        }
    }
}

/// The same, to change the selectors.
pub fn walk_rules_mut(nodes: &mut [CssNode], visit: &mut impl FnMut(&mut Raw)) {
    for node in nodes {
        if let Kind::Rule { selector } = &mut node.kind {
            visit(selector);
        }
        let is_keyframes = node.is_keyframes();
        let Some(block) = &mut node.block else { continue };
        if !is_keyframes {
            walk_rules_mut(&mut block.nodes, visit);
            continue;
        }
        for step in block.nodes.iter_mut().filter_map(|step| step.block.as_mut()) {
            walk_rules_mut(&mut step.nodes, visit);
        }
    }
}

pub fn walk_mut(nodes: &mut [CssNode], visit: &mut impl FnMut(&mut CssNode)) {
    for node in nodes {
        visit(node);
        if let Some(block) = &mut node.block {
            walk_mut(&mut block.nodes, visit);
        }
    }
}

impl Stylesheet {
    /// Takes a node of the root away. The next one gets its place, also its spaces.
    pub fn remove(&mut self, at: usize) -> CssNode {
        let node = self.root.nodes.remove(at);
        if at == 0
            && let Some(first) = self.root.nodes.first_mut()
        {
            first.before.clone_from(&node.before);
        }
        node
    }
}

// Reading

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TokenKind {
    Space,
    Comment,
    Word,
    Text,
    AtWord,
    /// Parentheses with their content.
    Brackets,
    /// One of `( ) [ ] { } : ;`.
    Mark(char),
}

#[derive(Clone, Copy, Debug)]
struct Token<'a> {
    kind: TokenKind,
    text: &'a str,
    start: usize,
}

impl Token<'_> {
    fn is_space(&self) -> bool {
        self.kind == TokenKind::Space
    }

    fn is_skipped(&self) -> bool {
        matches!(self.kind, TokenKind::Space | TokenKind::Comment)
    }
}

fn error_at(css: &str, reason: impl Into<String>, at: usize) -> CssError {
    let before = &css[..at];
    let line_start = before.rfind('\n').map_or(0, |at| at + 1);
    CssError { reason: reason.into(), line: before.matches('\n').count() + 1, column: utf16_len(&before[line_start..]) + 1 }
}

/// Where the first of a character that is not escaped is, from a position.
fn find_unescaped(css: &str, c: char, from: usize) -> Option<usize> {
    let mut from = from;
    loop {
        let at = from + css[from..].find(c)?;
        let slashes = css[..at].bytes().rev().take_while(|b| *b == b'\\').count();
        if slashes % 2 == 0 {
            return Some(at);
        }
        from = at + 1;
    }
}

fn is_at_end(c: char) -> bool {
    is_markup_space(c) || matches!(c, '"' | '#' | '\'' | '(' | ')' | '/' | ';' | '[' | '\\' | ']' | '{' | '}')
}

struct Tokenizer<'a> {
    css: &'a str,
    position: usize,
    returned: Vec<Token<'a>>,
    last_bad_bracket: Option<usize>,
}

impl<'a> Tokenizer<'a> {
    fn done(&self) -> bool {
        self.returned.is_empty() && self.position >= self.css.len()
    }

    fn next(&mut self) -> Result<Option<Token<'a>>, CssError> {
        if let Some(token) = self.returned.pop() {
            return Ok(Some(token));
        }
        let start = self.position;
        let rest = &self.css[start..];
        let Some(first) = rest.chars().next() else { return Ok(None) };
        let (kind, length) = match first {
            c if is_markup_space(c) => (TokenKind::Space, run(rest, is_markup_space)),
            '[' | ']' | '{' | '}' | ':' | ';' | ')' => (TokenKind::Mark(first), 1),
            '(' => self.bracket(start)?,
            '"' | '\'' => {
                let end = find_unescaped(self.css, first, start + 1).ok_or_else(|| error_at(self.css, "Unclosed string", start))?;
                (TokenKind::Text, end + 1 - start)
            }
            '@' => (TokenKind::AtWord, rest[1..].find(is_at_end).map_or(rest.len(), |end| end + 1)),
            '\\' => (TokenKind::Word, escape_length(rest)),
            _ if rest.starts_with("/*") => {
                let end = rest[2..].find("*/").ok_or_else(|| error_at(self.css, "Unclosed comment", start))?;
                (TokenKind::Comment, end + 4)
            }
            _ => (TokenKind::Word, word_length(rest)),
        };
        self.position += length;
        Ok(Some(Token { kind, text: &rest[..length], start }))
    }

    fn bracket(&mut self, start: usize) -> Result<(TokenKind, usize), CssError> {
        let css = self.css;
        let name = css.as_bytes()[..start].iter().rev().take(4).copied().collect::<Vec<_>>();
        let is_url =
            name.len() >= 3 && name[..3].eq_ignore_ascii_case(b"lru") && name.get(3).is_none_or(|b| b.is_ascii_whitespace() || b"\"'(),/:;[]{}".contains(b));
        let after = css[start + 1..].trim_start_matches(is_markup_space);
        if is_url && !after.starts_with(['"', '\'']) {
            let end = find_unescaped(css, ')', start + 1).ok_or_else(|| error_at(css, "Unclosed bracket", start))?;
            return Ok((TokenKind::Brackets, end + 1 - start));
        }
        if self.last_bad_bracket.is_some_and(|last| start <= last) {
            return Ok((TokenKind::Mark('('), 1));
        }
        let end = css[start..].find(')').map(|length| start + length);
        let is_simple = end.is_some_and(|end| {
            let content = &css[start..end];
            let previous = content.chars();
            !previous
                .zip(content.chars().skip(1))
                .any(|(previous, c)| !matches!(previous, '\n' | '\r' | '\u{2028}' | '\u{2029}') && matches!(c, '\r' | '\n' | '"' | '\'' | '(' | '/' | '\\'))
        });
        match end {
            Some(end) if is_simple => Ok((TokenKind::Brackets, end + 1 - start)),
            _ => {
                self.last_bad_bracket = Some(end.unwrap_or(css.len()));
                Ok((TokenKind::Mark('('), 1))
            }
        }
    }
}

fn word_length(text: &str) -> usize {
    let is_end = |(at, c): &(usize, char)| {
        is_markup_space(*c) || matches!(c, '!' | '"' | '#' | '\'' | '(' | ')' | ':' | ';' | '@' | '[' | '\\' | ']' | '{' | '}') || text[*at..].starts_with("/*")
    };
    text.char_indices().skip(1).find(is_end).map_or(text.len(), |(at, _)| at)
}

fn escape_length(text: &str) -> usize {
    let slashes = run(text, |c| c == '\\');
    let Some(next) = text[slashes..].chars().next() else { return slashes };
    if slashes % 2 == 0 || next == '/' || is_markup_space(next) {
        return slashes;
    }
    if !next.is_ascii_hexdigit() {
        return slashes + next.len_utf8();
    }
    let end = slashes + run(&text[slashes..], |c| c.is_ascii_hexdigit());
    let rest = &text[end..];
    if rest.starts_with("\r\n") { end + 2 } else { end + usize::from(rest.starts_with(is_markup_space)) }
}

fn join(tokens: &[Token]) -> String {
    tokens.iter().map(|token| token.text).collect()
}

/// Takes away the tokens at the end that pass a test, and returns their text.
fn pop_while<'a>(tokens: &mut Vec<Token<'a>>, test: impl Fn(&Token<'a>) -> bool) -> String {
    let keep = tokens.iter().rposition(|token| !test(token)).map_or(0, |last| last + 1);
    let text = join(&tokens[keep..]);
    tokens.truncate(keep);
    text
}

/// The text of some tokens, with and without comments.
fn raw_of(tokens: &[Token], is_custom: bool) -> Raw {
    let mut clean = String::new();
    let mut is_clean = true;
    for (index, token) in tokens.iter().enumerate() {
        let is_edge = |index: Option<usize>| index.and_then(|index| tokens.get(index)).is_none_or(Token::is_space);
        let is_dropped = match token.kind {
            TokenKind::Space => index == tokens.len() - 1 && !is_custom,
            TokenKind::Comment => is_edge(index.checked_sub(1)) || is_edge(Some(index + 1)) || clean.ends_with(','),
            _ => false,
        };
        if is_dropped {
            is_clean = false;
        } else {
            clean.push_str(token.text);
        }
    }
    Raw { clean, raw: (!is_clean).then(|| join(tokens)) }
}

struct Parser<'a> {
    css: &'a str,
    tokens: Tokenizer<'a>,
    /// Nodes whose block is open, from the outside in, with where they start.
    open: Vec<(CssNode, usize)>,
    root: Block,
    spaces: String,
    semicolon: bool,
}

impl Stylesheet {
    pub fn parse(source: &str) -> Result<Self, CssError> {
        let css = source.strip_prefix('\u{feff}').unwrap_or(source);
        let tokens = Tokenizer { css, position: 0, returned: Vec::new(), last_bad_bracket: None };
        let parser = Parser { css, tokens, open: Vec::new(), root: Block::default(), spaces: String::new(), semicolon: false };
        Ok(Self { root: parser.run()?, has_bom: css.len() < source.len() })
    }
}

impl<'a> Parser<'a> {
    fn run(mut self) -> Result<Block, CssError> {
        while let Some(token) = self.tokens.next()? {
            match token.kind {
                TokenKind::Space => self.spaces.push_str(token.text),
                TokenKind::Comment => {
                    let mut node = CssNode::new(Kind::Comment(token.text.into()), None);
                    node.before = Some(std::mem::take(&mut self.spaces));
                    self.current().nodes.push(node);
                }
                TokenKind::AtWord => self.at_rule(token)?,
                TokenKind::Mark(';') => self.free_semicolon(),
                TokenKind::Mark('}') => self.close(token)?,
                TokenKind::Mark('{') => {
                    let mut node = CssNode::rule("");
                    node.between = Some(String::new());
                    self.open_block(node, token.start)?;
                }
                _ => self.other(token)?,
            }
        }
        if let Some((_, start)) = self.open.last() {
            return Err(error_at(self.css, "Unclosed block", *start));
        }
        self.finish_block();
        Ok(self.root)
    }

    fn current(&mut self) -> &mut Block {
        match self.open.last_mut() {
            Some((node, _)) => node.block.get_or_insert_default(),
            None => &mut self.root,
        }
    }

    /// Gives a node the spaces read before it.
    fn start(&mut self, node: &mut CssNode) {
        node.before = Some(std::mem::take(&mut self.spaces));
        self.semicolon = false;
    }

    fn open_block(&mut self, mut node: CssNode, start: usize) -> Result<(), CssError> {
        if self.open.len() >= MAX_DEPTH {
            return Err(error_at(self.css, "Too many blocks one inside another", start));
        }
        self.start(&mut node);
        self.open.push((node, start));
        Ok(())
    }

    fn finish_block(&mut self) {
        let semicolon = std::mem::take(&mut self.semicolon);
        let after = std::mem::take(&mut self.spaces);
        let block = self.current();
        if !block.nodes.is_empty() {
            block.semicolon = Some(semicolon);
        }
        block.after = Some(after);
    }

    fn close(&mut self, token: Token) -> Result<(), CssError> {
        self.finish_block();
        let (node, _) = self.open.pop().ok_or_else(|| error_at(self.css, "Unexpected }", token.start))?;
        self.current().nodes.push(node);
        Ok(())
    }

    fn free_semicolon(&mut self) {
        self.spaces.push(';');
        let spaces = self.spaces.clone();
        if let Some(CssNode { kind: Kind::Rule { .. }, own_semicolon: own @ None, .. }) = self.current().nodes.last_mut() {
            *own = Some(spaces);
            self.spaces.clear();
        }
    }

    fn at_rule(&mut self, start: Token<'a>) -> Result<(), CssError> {
        let name = &start.text[1..];
        if name.is_empty() {
            return Err(error_at(self.css, "At-rule without name", start.start));
        }
        let mut node = CssNode::new(Kind::Comment(String::new()), None);
        self.start(&mut node);
        let mut params: Vec<Token> = Vec::new();
        let mut brackets: Vec<char> = Vec::new();
        let mut is_open = false;
        let mut is_last = self.tokens.done();
        let mut closing = None;
        while let Some(token) = self.tokens.next()? {
            match token.kind {
                TokenKind::Mark('(') => brackets.push(')'),
                TokenKind::Mark('[') => brackets.push(']'),
                TokenKind::Mark('{') if !brackets.is_empty() => brackets.push('}'),
                TokenKind::Mark(mark) if brackets.last() == Some(&mark) => drop(brackets.pop()),
                _ => {}
            }
            match token.kind {
                TokenKind::Mark(';') if brackets.is_empty() => {
                    self.semicolon = true;
                    break;
                }
                TokenKind::Mark('{') if brackets.is_empty() => {
                    is_open = true;
                    break;
                }
                TokenKind::Mark('}') if brackets.is_empty() => {
                    closing = Some(token);
                    break;
                }
                _ => params.push(token),
            }
            if self.tokens.done() {
                is_last = true;
                break;
            }
        }

        let mut between = pop_while(&mut params, Token::is_skipped);
        let skipped = params.iter().position(|token| !token.is_skipped()).unwrap_or(params.len());
        let after_name = join(&params[..skipped]);
        let has_params = skipped < params.len();
        if is_last && has_params {
            // They are after the at-rule, and not inside.
            self.spaces = std::mem::take(&mut between);
        }
        node.kind = Kind::AtRule { name: name.into(), after_name: Some(after_name), params: raw_of(&params[skipped..], false) };
        node.between = Some(between);
        if is_open {
            node.block = Some(Block::default());
            self.open.push((node, start.start));
            if self.open.len() > MAX_DEPTH {
                return Err(error_at(self.css, "Too many blocks one inside another", start.start));
            }
            return Ok(());
        }
        self.current().nodes.push(node);
        closing.map_or(Ok(()), |token| self.close(token))
    }

    /// A rule or a declaration.
    fn other(&mut self, start: Token<'a>) -> Result<(), CssError> {
        let is_custom = start.text.starts_with("--");
        let mut tokens: Vec<Token> = Vec::new();
        let mut brackets: Vec<char> = Vec::new();
        let mut unclosed = None;
        let mut has_colon = false;
        let mut is_end = false;
        let mut next = Some(start);
        while let Some(token) = next {
            tokens.push(token);
            let closing = match token.kind {
                TokenKind::Mark('(') => Some(')'),
                TokenKind::Mark('[') => Some(']'),
                TokenKind::Mark('{') if is_custom && has_colon => Some('}'),
                _ => None,
            };
            if let Some(closing) = closing {
                unclosed = unclosed.or(Some(token));
                brackets.push(closing);
            } else if brackets.is_empty() {
                match token.kind {
                    TokenKind::Mark(';') if has_colon => return self.declaration(tokens, is_custom),
                    TokenKind::Mark(';') => break,
                    TokenKind::Mark('{') => {
                        tokens.pop();
                        let first = tokens[0].start;
                        let between = pop_while(&mut tokens, Token::is_skipped);
                        let mut node = CssNode::new(Kind::Rule { selector: raw_of(&tokens, false) }, Some(Block::default()));
                        node.between = Some(between);
                        return self.open_block(node, first);
                    }
                    TokenKind::Mark('}') => {
                        tokens.pop();
                        self.tokens.returned.push(token);
                        is_end = true;
                        break;
                    }
                    TokenKind::Mark(':') => has_colon = true,
                    _ => {}
                }
            } else if let TokenKind::Mark(mark) = token.kind
                && brackets.last() == Some(&mark)
            {
                brackets.pop();
                if brackets.is_empty() {
                    unclosed = None;
                }
            }
            next = self.tokens.next()?;
        }
        is_end |= self.tokens.done();
        if let Some(bracket) = unclosed {
            return Err(error_at(self.css, "Unclosed bracket", bracket.start));
        }
        if !is_end || !has_colon {
            return Err(self.unknown_word(tokens[0]));
        }
        if !is_custom {
            while tokens.last().is_some_and(Token::is_skipped) {
                self.tokens.returned.extend(tokens.pop());
            }
        }
        self.declaration(tokens, is_custom)
    }

    fn unknown_word(&self, token: Token) -> CssError {
        error_at(self.css, format!("Unknown word {}", token.text), token.start)
    }

    fn declaration(&mut self, mut tokens: Vec<Token<'a>>, is_custom: bool) -> Result<(), CssError> {
        let mut node = CssNode::new(Kind::Comment(String::new()), None);
        self.start(&mut node);
        if tokens.last().is_some_and(|last| last.kind == TokenKind::Mark(';')) {
            self.semicolon = true;
            tokens.pop();
        }

        let Some(start) = tokens.iter().position(|token| token.kind == TokenKind::Word) else {
            return Err(self.unknown_word(tokens[tokens.len() - 1]));
        };
        let mut before = node.before.take().unwrap_or_default() + &join(&tokens[..start]);
        let is_name = |token: &Token| !token.is_skipped() && token.kind != TokenKind::Mark(':');
        let name_end = start + tokens[start..].iter().position(|token| !is_name(token)).unwrap_or(tokens.len() - start);
        let mut property = join(&tokens[start..name_end]);
        let mut at = name_end;
        while let Some(token) = tokens.get(at) {
            at += 1;
            if token.kind == TokenKind::Mark(':') {
                break;
            }
            if token.kind == TokenKind::Word && token.text.contains(|c: char| c.is_ascii_alphanumeric() || c == '_') {
                return Err(self.unknown_word(*token));
            }
        }
        let mut between = join(&tokens[name_end..at]);
        if property.starts_with(['_', '*']) {
            before.push(property.remove(0));
        }

        let spaces = tokens[at..].iter().take_while(|token| token.is_skipped()).count();
        let first_spaces = tokens[at..at + spaces].to_vec();
        let mut value = tokens.split_off(at + spaces);
        let (important, important_raw) = take_important(&mut value);
        let has_word = value.iter().any(|token| !token.is_skipped());
        if has_word {
            between.push_str(&join(&first_spaces));
        } else {
            value.splice(0..0, first_spaces);
        }
        let raw = raw_of(&value, is_custom);
        if raw.get().contains(':') && !is_custom {
            self.check_missed_semicolon(&value)?;
        }
        node.before = Some(before);
        node.between = Some(between);
        node.kind = Kind::Declaration { property, value: raw, important, important_raw };
        self.current().nodes.push(node);
        Ok(())
    }

    fn check_missed_semicolon(&self, tokens: &[Token]) -> Result<(), CssError> {
        let mut depth = 0_i32;
        let mut previous: Option<&Token> = None;
        for (index, token) in tokens.iter().enumerate() {
            match token.kind {
                TokenKind::Mark('(') => depth += 1,
                TokenKind::Mark(')') => depth -= 1,
                TokenKind::Mark(':') if depth == 0 => match previous {
                    None => return Err(error_at(self.css, "Double colon", token.start)),
                    Some(Token { kind: TokenKind::Word, text: "progid", .. }) => continue,
                    Some(_) => {
                        let mut found = tokens[..index].iter().rev().filter(|token| !token.is_space());
                        let first = found.next();
                        let Some(word) = found.next().or(first).or(tokens.first()) else { return Ok(()) };
                        let at = if word.kind == TokenKind::Word { word.start + word.text.len() } else { word.start };
                        return Err(error_at(self.css, "Missed semicolon", at));
                    }
                },
                _ => {}
            }
            previous = Some(token);
        }
        Ok(())
    }
}

/// Takes `!important` away from the end of a value, and tells how it was written if it is unusual.
fn take_important(tokens: &mut Vec<Token>) -> (bool, Option<String>) {
    let Some(last) = tokens.iter().rposition(|token| !token.is_skipped()) else { return (false, None) };
    // The tokenizer ends a word before a "!", so it always starts one.
    let start = if tokens[last].text.eq_ignore_ascii_case("!important") {
        last
    } else if tokens[last].text.eq_ignore_ascii_case("important") {
        match tokens[..last].iter().rposition(|token| !token.is_skipped()) {
            Some(mark) if tokens[mark].kind == TokenKind::Word && tokens[mark].text == "!" => mark,
            _ => return (false, None),
        }
    } else {
        return (false, None);
    };
    let text = join(&tokens[start..]);
    tokens.truncate(start);
    let text = pop_while(tokens, Token::is_space) + &text;
    (true, (text != " !important").then_some(text))
}

// Writing

impl fmt::Display for Stylesheet {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut printer = Printer { root: &self.root, out: String::new() };
        if self.has_bom {
            printer.out.push('\u{feff}');
        }
        printer.nodes(&self.root, 0);
        printer.out.push_str(self.root.after.as_deref().unwrap_or_default());
        f.write_str(&printer.out)
    }
}

struct Printer<'a> {
    root: &'a Block,
    out: String,
}

impl Printer<'_> {
    fn nodes(&mut self, block: &Block, depth: usize) {
        let nodes = &block.nodes;
        let last = nodes.iter().rposition(|node| !matches!(node.kind, Kind::Comment(_))).unwrap_or(0);
        let semicolon = block.semicolon.unwrap_or_else(|| self.usual_semicolon());
        for (index, node) in nodes.iter().enumerate() {
            match &node.before {
                Some(before) => self.out.push_str(before),
                None if depth == 0 && index == 0 => {}
                None => {
                    let before = self.usual_before(node, depth);
                    self.out.push_str(&before);
                }
            }
            // Without one, the comments after it would be part of its value.
            let needs_one = index + 1 < nodes.len()
                && match &node.kind {
                    Kind::AtRule { .. } => node.block.is_none(),
                    Kind::Declaration { property, .. } => {
                        let is_hack = node.before.as_deref().is_some_and(|before| before.ends_with(|c| !is_space(c) && c != ';'));
                        property.starts_with("--") && !is_hack
                    }
                    _ => false,
                };
            self.node(node, index != last || semicolon || needs_one, depth);
        }
    }

    fn node(&mut self, node: &CssNode, semicolon: bool, depth: usize) {
        match &node.kind {
            Kind::Comment(text) => self.out.push_str(text),
            Kind::Declaration { property, value, important, important_raw } => {
                self.out.push_str(property);
                let between = node.between.clone().unwrap_or_else(|| self.usual_colon());
                self.out.push_str(&between);
                self.out.push_str(value.source());
                if *important {
                    self.out.push_str(important_raw.as_deref().unwrap_or(" !important"));
                }
            }
            Kind::Rule { selector } => self.out.push_str(selector.source()),
            Kind::AtRule { name, after_name, params } => {
                self.out.push('@');
                self.out.push_str(name);
                let params = if params.get().is_empty() { "" } else { params.source() };
                match after_name.as_deref() {
                    None | Some("") if !params.is_empty() && !(after_name.is_some() && params.starts_with(is_at_end)) => self.out.push(' '),
                    after_name => self.out.push_str(after_name.unwrap_or_default()),
                }
                self.out.push_str(params);
            }
        }
        let Some(block) = &node.block else {
            if matches!(node.kind, Kind::AtRule { .. }) {
                self.out.push_str(node.between.as_deref().unwrap_or_default());
            }
            if semicolon && !matches!(node.kind, Kind::Comment(_)) {
                self.out.push(';');
            }
            return;
        };
        let between = node.between.clone().unwrap_or_else(|| self.usual_between());
        self.out.push_str(&between);
        self.out.push('{');
        self.nodes(block, depth + 1);
        let after = block.after.clone().unwrap_or_else(|| if block.nodes.is_empty() { self.usual_empty() } else { self.indented(self.usual_after(), depth) });
        self.out.push_str(&after);
        self.out.push('}');
        self.out.push_str(node.own_semicolon.as_deref().unwrap_or_default());
    }

    /// The first answer that the nodes of the file give.
    fn first<T>(&self, mut test: impl FnMut(&CssNode) -> Option<T>) -> Option<T> {
        let mut found = None;
        walk(&self.root.nodes, &mut |node| {
            found = test(node);
            found.is_none()
        });
        found
    }

    fn usual_semicolon(&self) -> bool {
        let semicolon = |node: &CssNode| {
            let block = node.block.as_ref()?;
            block.nodes.last()?.as_declaration()?;
            block.semicolon
        };
        self.first(semicolon).unwrap_or(false)
    }

    fn usual_colon(&self) -> String {
        let colon = self.first(|node| node.as_declaration().and(node.between.as_ref()).cloned());
        colon.map_or(": ".into(), |between| between.chars().filter(|c| is_space(*c) || *c == ':').collect())
    }

    fn usual_between(&self) -> String {
        self.first(|node| if node.as_declaration().is_some() { None } else { node.between.clone() }).unwrap_or(" ".into())
    }

    fn usual_empty(&self) -> String {
        self.first(|node| node.block.as_ref().filter(|block| block.nodes.is_empty())?.after.clone()).unwrap_or_default()
    }

    fn usual_after(&self) -> String {
        let after = self.first(|node| node.block.as_ref().filter(|block| !block.nodes.is_empty())?.after.clone());
        after.map_or("\n".into(), |after| line_start(&after))
    }

    fn usual_before(&self, node: &CssNode, depth: usize) -> String {
        let first = self.root.nodes.first();
        let is_first = |node: &CssNode| first.is_some_and(|first| std::ptr::eq(first, node));
        let rule = || self.first(|node| node.block.as_ref().filter(|_| !is_first(node)).and(node.before.clone()));
        let declaration = || self.first(|node| node.as_declaration().and(node.before.clone())).or_else(rule);
        let before = match node.kind {
            Kind::Declaration { .. } => declaration(),
            Kind::Comment(_) => self.first(|node| if let Kind::Comment(_) = node.kind { node.before.clone() } else { None }).or_else(declaration),
            _ => rule(),
        };
        self.indented(before.map_or("\n".into(), |before| line_start(&before)), depth)
    }

    /// Spaces with the indentation of a depth, if they have a line break.
    fn indented(&self, mut spaces: String, depth: usize) -> String {
        if spaces.contains('\n') {
            let second = self.root.nodes.iter().flat_map(CssNode::nodes).find_map(|node| node.before.as_deref());
            let indent = second.map_or("    ".into(), |before| without_text(before.rsplit('\n').next().unwrap_or_default()));
            spaces.push_str(&indent.repeat(depth));
        }
        spaces
    }
}

/// Spaces up to the last line break, if they have one.
fn line_start(spaces: &str) -> String {
    without_text(spaces.rfind('\n').map_or(spaces, |at| &spaces[..=at]))
}

/// The parts of a list of selectors, without the spaces around them.
pub fn split_selectors(text: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0;
    let mut depth = 0_usize;
    let mut quote = None;
    let mut chars = text.char_indices();
    while let Some((at, c)) = chars.next() {
        match (quote, c) {
            (_, '\\') => drop(chars.next()),
            (Some(open), _) => quote = Some(open).filter(|open| *open != c),
            (None, '"' | '\'') => quote = Some(c),
            (None, '(') => depth += 1,
            (None, ')') => depth = depth.saturating_sub(1),
            (None, ',') if depth == 0 => {
                parts.push(trim(&text[start..at]));
                start = at + 1;
            }
            _ => {}
        }
    }
    parts.push(trim(&text[start..]));
    parts
}
