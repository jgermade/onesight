use std::sync::LazyLock;

use indexmap::{IndexMap, IndexSet};
use onesight_core::tree::{NodePath, print_node_path};
use regex::Regex;
use serde::{Deserialize, Serialize};

/// What the check of a page found in one element.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Finding {
    pub rule: String,
    /// `violation` or `incomplete`.
    pub outcome: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub impact: Option<String>,
    pub help: String,
    pub wcag: Vec<String>,
    /// The node of the document, or the closest one around the element.
    pub node: NodePath,
    /// Component that writes the element. None if it is static HTML of the example.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub writer: Option<String>,
    pub html: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl Finding {
    fn is_sure(&self) -> bool {
        self.outcome == "violation"
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Problem {
    #[serde(flatten)]
    pub finding: Finding,
    /// The examples that have it.
    pub fixtures: IndexSet<String>,
}

/// Each problem once, however many examples and copies of the node have it. The sure ones go first.
pub fn problems_in(component: &str, results: Vec<(String, Vec<Finding>)>) -> Vec<Problem> {
    let mut problems = IndexMap::new();
    for (fixture, findings) in results {
        for finding in findings {
            // The same node of a component can be drawn in several ways.
            let html = (finding.writer.as_deref() != Some(component)).then(|| finding.html.clone());
            let key = (finding.outcome.clone(), finding.rule.clone(), finding.node.clone(), html);
            problems.entry(key).or_insert_with(|| Problem { finding, fixtures: IndexSet::new() }).fixtures.insert(fixture.clone());
        }
    }
    let mut list: Vec<Problem> = problems.into_values().collect();
    list.sort_by_key(|problem| !problem.finding.is_sure());
    list
}

/// One paragraph per problem.
pub fn describe_findings(component: &str, results: Vec<(String, Vec<Finding>)>, level: &str) -> Vec<String> {
    let fixtures = results.iter().map(|(fixture, _)| fixture.as_str()).collect::<Vec<_>>().join(", ");
    let checked = format!("Checked with WCAG 2.2 {level}: {fixtures}.");
    let list = problems_in(component, results);
    if list.is_empty() {
        return vec![format!("{checked} No problems found.")];
    }
    [checked].into_iter().chain(list.iter().map(|problem| describe(component, problem))).collect()
}

fn describe(component: &str, Problem { finding, fixtures }: &Problem) -> String {
    static LINES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s*\n\s*").expect("the pattern is written here"));
    let Finding { impact, rule, help, wcag, node, writer, html, message, .. } = finding;
    let kind = match impact {
        _ if !finding.is_sure() => "To review by a person".into(),
        Some(impact) => format!("Problem ({impact})"),
        None => "Problem".into(),
    };
    let criteria = if wcag.is_empty() { String::new() } else { format!(", WCAG {}", wcag.join(", ")) };
    let place = match writer.as_deref() {
        Some(writer) if writer == component => String::new(),
        Some(writer) if !writer.is_empty() => format!(", written by {writer}: fix it there"),
        _ => ", in the slot content of the example".into(),
    };
    let examples = fixtures.iter().map(String::as_str).collect::<Vec<_>>().join(", ");
    let mut lines = vec![format!("{kind}: {help} [{rule}{criteria}]"), format!("  node {}{place}: {html}", print_node_path(node)), format!("  in: {examples}")];
    lines.extend(message.iter().map(|message| format!("  {}", LINES.replace_all(message.trim(), " "))));
    lines.join("\n")
}
