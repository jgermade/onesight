use std::fmt;

use serde::{Deserialize, Serialize};

/// UTF-16 offsets into the source.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Diagnostic {
    /// Stable kebab-case identifier.
    pub code: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub span: Option<Span>,
}

/// Text that does not follow the format.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FormatError(pub Diagnostic);

impl FormatError {
    pub fn new(code: &'static str, message: impl Into<String>, span: Option<Span>) -> Self {
        Self(Diagnostic { code, message: message.into(), span })
    }
}

impl fmt::Display for FormatError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0.message)
    }
}

impl std::error::Error for FormatError {}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Position {
    pub line: usize,
    pub column: usize,
}

/// One-based line and column of an offset.
pub fn position_at(source: &str, offset: usize) -> Position {
    let (mut line, mut column, mut units, mut previous) = (1, 1, 0, ' ');
    for c in source.chars() {
        if units >= offset {
            break;
        }
        units += c.len_utf16();
        if c == '\n' && previous == '\r' {
            column = 1;
        } else if c == '\n' || c == '\r' {
            line += 1;
            column = 1;
        } else {
            column += c.len_utf16();
        }
        previous = c;
    }
    Position { line, column }
}
