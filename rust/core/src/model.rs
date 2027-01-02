//! The model is what the preview and every exporter work from. Whitespace is already
//! condensed, comments are gone, and paths know their type and which steps may be missing, so
//! that all outputs share one interpretation of the format.

use indexmap::{IndexMap, IndexSet};
use serde::{Serialize, Serializer};

use crate::apps::{App, Place, app_flow, inside_of, parse_app, places_of, state_key, state_of};
use crate::ast::{AttributeValue, ElementNode, Node};
use crate::diagnostics::FormatError;
use crate::expression::{Change, Condition, EventArgument, Path, parse_handler, parse_path, print_path};
use crate::parser::parse;
use crate::project::{ProjectSource, file_of};
use crate::rich_text::RichKind;
use crate::semantics::{CHART_ATTRIBUTES, ChartKind, DEFAULT_SLOT, MASK, MASK_IN_PAGE, Meaning, meaning_of, static_value};
use crate::text::{self, encode_uri_component, is_blank, is_markup_space};
use crate::tree::{NodePath, is_space};
use crate::types::{Literal, Member, Members, Prop, Type, TypeTable, print_type, resolve_path};
use crate::validate::{BOOLEAN_ATTRIBUTES, LINK_PARAM, ProjectDiagnostic, Signature, link_of, validate_project};
use crate::views::{Flow, Views, flow_of, param_of, parse_address, parse_views};

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ResolvedPath {
    pub path: Path,
    /// For each step of the path, whether its value may be missing.
    pub optional: Vec<bool>,
    #[serde(rename = "type")]
    pub kind: Type,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ResolvedCondition {
    #[serde(flatten)]
    pub path: ResolvedPath,
    pub negated: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ModelArgument {
    Path { path: ResolvedPath },
    Value,
    Checked,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ModelHandler {
    /// DOM event, or event of the instance.
    pub on: String,
    /// The event of the component that it tells, before it changes anything.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub emit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub argument: Option<ModelArgument>,
    /// What the component remembers from then on.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub changes: Vec<Change>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ModelValue<T> {
    Static { value: T },
    Expression { condition: ResolvedCondition },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AttributeText {
    Text(String),
    /// A boolean attribute that is present.
    Present,
}

impl Serialize for AttributeText {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Text(text) => serializer.serialize_str(text),
            Self::Present => serializer.serialize_bool(true),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ModelAttribute {
    pub name: String,
    pub value: ModelValue<AttributeText>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ModelProp {
    pub name: String,
    pub value: ModelValue<Literal>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ModelFill {
    pub slot: String,
    pub children: Vec<ModelNode>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ModelElement {
    pub at: NodePath,
    pub name: String,
    pub attributes: Vec<ModelAttribute>,
    pub handlers: Vec<ModelHandler>,
    pub children: Vec<ModelNode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<ModelLink>,
}

/// Where an `<a view>` goes.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ModelLink {
    pub view: String,
    /// What it gives to the view: values of its props.
    pub params: Vec<ModelProp>,
    /// Its address. If all of it is text, it is also the `href` of the element.
    pub address: Vec<AddressPart>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum AddressPart {
    /// As it is written in an address.
    Text(String),
    /// A value to encode, which is never missing.
    Value(ResolvedPath),
}

impl ModelLink {
    /// The address as code, if it has values.
    pub fn code(&self) -> Option<String> {
        let has_values = self.address.iter().any(|part| matches!(part, AddressPart::Value(_)));
        let print = |part: &AddressPart| match part {
            AddressPart::Text(text) => text.clone(),
            AddressPart::Value(path) => format!("${{encodeURIComponent({})}}", print_access(path)),
        };
        has_values.then(|| format!("`{}`", self.address.iter().map(print).collect::<String>()))
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ModelInstance {
    pub at: NodePath,
    pub component: String,
    pub props: Vec<ModelProp>,
    pub handlers: Vec<ModelHandler>,
    pub fills: Vec<ModelFill>,
}

/// `at` is the node of the document that a node of the model comes from. It is empty for what
/// operations cannot address: spaces between nodes, and static HTML.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ModelNode {
    Text {
        at: NodePath,
        value: String,
    },
    Expression {
        at: NodePath,
        path: ResolvedPath,
    },
    /// Text with markup. It is always the only child of an element.
    Rich {
        at: NodePath,
        path: ResolvedPath,
    },
    Element(ModelElement),
    Instance(ModelInstance),
    If {
        at: NodePath,
        condition: ResolvedCondition,
        children: Vec<ModelNode>,
    },
    Each {
        at: NodePath,
        variable: String,
        list: ResolvedPath,
        key: ResolvedPath,
        children: Vec<ModelNode>,
        /// With it, the list is not the one of the path, but the shapes that draw it.
        #[serde(skip_serializing_if = "Option::is_none")]
        chart: Option<Box<ModelChart>>,
    },
    Slot {
        at: NodePath,
        slot: String,
        children: Vec<ModelNode>,
    },
}

/// What a function of `chart.ts` needs, with the path of the list.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ModelChart {
    pub draws: ChartDraws,
    /// `edge` is the line of an area.
    pub part: &'static str,
    /// Where the numbers are in each `item`, one for each series. In the labels, where the text is.
    pub of: Vec<ResolvedPath>,
    /// Which of them is drawn.
    pub series: usize,
    pub stacked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ticks: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<ModelValue<Literal>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<ModelValue<Literal>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChartDraws {
    Shapes,
    Ticks,
    Labels,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ComponentModel {
    pub name: String,
    #[serde(rename = "isView")]
    pub is_view: bool,
    /// An app seen from outside: it has inside the first of its states.
    #[serde(rename = "isApp", skip_serializing_if = "std::ops::Not::not")]
    pub is_app: bool,
    pub props: Vec<Prop>,
    /// What it remembers by itself, each one with the value that it starts with.
    pub remembers: Vec<Prop>,
    pub slots: Vec<String>,
    pub events: IndexMap<String, Option<Member>>,
    /// An element, or also a component in a view.
    pub root: ModelNode,
    pub css: String,
    /// The kinds of rich text that its elements hold, which the CSS has to reach.
    pub rich: Vec<RichKind>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompiledProject {
    pub types: String,
    pub type_names: Vec<String>,
    pub tokens: String,
    pub components: IndexMap<String, ComponentModel>,
    /// What the views do.
    pub views: Views,
    pub flow: Vec<Flow>,
    #[serde(skip_serializing_if = "IndexMap::is_empty")]
    pub apps: IndexMap<String, CompiledApp>,
    /// Where each app is used.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub places: Vec<Place>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CompiledApp {
    pub does: App,
    /// The map of its states.
    pub flow: Vec<Flow>,
}

const RICH_CODE: [(RichKind, &str); 2] = [
    (RichKind::Rich, "/** HTML with <em>, <strong>, <br> and <a> only. It is written as is: never pass text of users. */\nexport type RichText = string\n"),
    (
        RichKind::Blocks,
        "/** HTML with paragraphs, headings, lists and quotes only. It is written as is: never pass text of users. */\nexport type RichBlocks = string\n",
    ),
];

/// Validates a project and builds its model. A project with errors has no model.
pub fn compile_project(source: &ProjectSource) -> Result<CompiledProject, Vec<ProjectDiagnostic>> {
    let analysis = validate_project(source);
    if !analysis.diagnostics.is_empty() {
        return Err(analysis.diagnostics);
    }
    let (types, signatures) = (&analysis.types, &analysis.signatures);
    let views = parse_views(&source.views).unwrap_or_default();
    let apps: IndexMap<&String, App> = source.apps.iter().map(|(name, text)| (name, parse_app(text).unwrap_or_default())).collect();
    let inside: Vec<(&String, Views, IndexSet<String>)> = apps.iter().map(|(name, app)| (*name, app.addresses(), inside_of(source, name))).collect();
    let mut components = IndexMap::new();
    for (name, signature) in signatures {
        if let Some(app) = apps.get(name) {
            components.extend(app_from_outside(name, app, signature, signatures).map(|model| (name.clone(), model)));
            continue;
        }
        let Some(component) = source.components.get(name) else { continue };
        // In the drawing, the links of a component are the ones of the first app that has it.
        let own = inside.iter().find(|(app, _, inside)| inside.contains(name) && state_of(name).is_none_or(|(own, _)| own == *app)).or(inside.first());
        let props = |name: &str| signatures.get(name).map(|signature| &signature.props);
        let builder =
            Builder { types, props: &props, app: own.map(|(app, ..)| app.as_str()), views: own.map_or(&views, |(_, views, _)| views), is_document: true };
        let model = builder
            .component(signature, &component.html, &component.css)
            .map_err(|FormatError(diagnostic)| vec![ProjectDiagnostic { file: file_of(name, "html"), diagnostic }])?;
        components.insert(name.clone(), model);
    }

    let members = types.values().flat_map(|members| members.values().map(|member| &member.kind));
    let props = signatures.values().flat_map(|signature| signature.props.values().map(|prop| &prop.kind));
    let used: Vec<RichKind> = members.chain(props).filter_map(rich_of).collect();
    let code: Vec<&str> = RICH_CODE.iter().filter(|(kind, _)| used.contains(kind)).map(|(_, code)| *code).collect();
    let own = source.types.trim_end_matches(text::is_space);
    let types_code = match (code.is_empty(), own.is_empty()) {
        (true, _) => source.types.clone(),
        (false, true) => code.join("\n\n"),
        (false, false) => format!("{}\n\n{}", own.trim_start_matches(text::is_space), code.join("\n\n")),
    };
    let flow = if apps.is_empty() { flow_of(&components, &views) } else { Vec::new() };
    let apps = apps.into_iter().map(|(name, app)| (name.clone(), CompiledApp { flow: app_flow(name, &app, &components), does: app })).collect();
    let type_names = types.keys().cloned().collect();
    Ok(CompiledProject { types: types_code, type_names, tokens: source.tokens.clone(), components, views, flow, apps, places: places_of(source) })
}

/// What is seen of an app where it is used, without using it: its first state, with what it needs. Nothing if it has none.
fn app_from_outside(name: &str, app: &App, signature: &Signature, signatures: &IndexMap<String, std::rc::Rc<Signature>>) -> Option<ComponentModel> {
    let prefix = state_key(name, "");
    let start = app.start.clone().or_else(|| signatures.keys().find_map(|key| key.strip_prefix(&prefix)).map(String::from))?;
    let state = signatures.get(&state_key(name, &start))?;
    let given = state.props.keys().filter_map(|key| signature.props.get(key)).map(|prop| {
        let path = ResolvedPath { path: vec![prop.name.clone()], optional: vec![prop.optional], kind: prop.kind.clone() };
        ModelProp { name: prop.name.clone(), value: ModelValue::Expression { condition: ResolvedCondition { path, negated: false } } }
    });
    // What the state starts with is there too.
    let kept = app.states.get(&start).into_iter().flat_map(|state| &state.keeps).filter_map(|(name, value)| {
        let value = serde_json::from_value(value.clone()).ok()?;
        Some(ModelProp { name: name.clone(), value: ModelValue::Static { value } })
    });
    let root =
        ModelInstance { at: NodePath::new(), component: state_key(name, &start), props: given.chain(kept).collect(), handlers: Vec::new(), fills: Vec::new() };
    Some(ComponentModel {
        name: name.into(),
        is_view: false,
        is_app: true,
        props: signature.props.values().cloned().collect(),
        remembers: Vec::new(),
        slots: Vec::new(),
        events: signature.events.clone(),
        root: ModelNode::Instance(root),
        css: String::new(),
        rich: Vec::new(),
    })
}

fn rich_of(kind: &Type) -> Option<RichKind> {
    match kind {
        Type::Array { of } => rich_of(of),
        Type::Rich { holds } => Some(*holds),
        _ => None,
    }
}

/// Builds the model of static HTML, such as the slot content of a fixture.
pub fn compile_static(html: &str) -> Result<Vec<ModelNode>, FormatError> {
    let builder = Builder { types: &TypeTable::new(), props: &|_| None, app: None, views: &Views::default(), is_document: false };
    builder.nodes(&builder.locate(&parse(html)?, &[]), &Members::new(), false)
}

/// A node that is not a comment, or text joined from several, with its path.
struct Located<'a> {
    content: Content<'a>,
    at: NodePath,
}

enum Content<'a> {
    Text(String),
    Expression(&'a Condition),
    Element(&'a ElementNode),
}

struct Builder<'a> {
    types: &'a TypeTable,
    /// The props that a component declares.
    props: &'a dyn Fn(&str) -> Option<&'a IndexMap<String, Prop>>,
    /// The app whose states the links go to, in a design with apps.
    app: Option<&'a str>,
    views: &'a Views,
    /// Static HTML belongs to no document, so its nodes have no path.
    is_document: bool,
}

impl Builder<'_> {
    fn component(&self, signature: &Signature, html: &str, css: &str) -> Result<ComponentModel, FormatError> {
        let nodes = parse(html)?;
        let template = nodes.iter().find_map(Node::as_element).ok_or_else(|| broken("no template"))?;
        let member = |prop: &Prop| (prop.name.clone(), Member { kind: prop.kind.clone(), optional: prop.optional });
        let scope: Members = signature.props.values().chain(signature.remembers.values()).map(member).collect();
        let children = self.nodes(&self.locate(&template.children, &[]), &scope, false)?;
        let Some(root) = children.into_iter().next() else { return Err(broken("no root")) };
        let mut rich = IndexSet::new();
        walk_model(std::slice::from_ref(&root), &mut |node| {
            if let ModelNode::Rich { path: ResolvedPath { kind: Type::Rich { holds }, .. }, .. } = node {
                rich.insert(*holds);
            }
        });
        rich.sort();
        Ok(ComponentModel {
            name: signature.name.clone(),
            is_view: signature.is_view,
            is_app: false,
            props: signature.props.values().cloned().collect(),
            remembers: signature.remembers.values().cloned().collect(),
            slots: signature.slots.iter().cloned().collect(),
            events: signature.events.clone(),
            root,
            css: css.into(),
            rich: rich.into_iter().collect(),
        })
    }

    /// The children of a node with their paths, without comments and with each run of text as one.
    fn locate<'n>(&self, nodes: &'n [Node], parent: &[usize]) -> Vec<Located<'n>> {
        let mut index = 0;
        let mut located: Vec<Located> = Vec::new();
        for node in nodes {
            let at = if self.is_document && !is_space(node) {
                index += 1;
                [parent, &[index - 1]].concat()
            } else {
                NodePath::new()
            };
            let content = match node {
                Node::Comment(_) => continue,
                Node::Element(element) => Content::Element(element),
                Node::Expression(expression) => Content::Expression(&expression.condition),
                Node::Text(text) => {
                    if let Some(Located { content: Content::Text(previous), at: before }) = located.last_mut() {
                        previous.push_str(&text.value);
                        if before.is_empty() {
                            *before = at;
                        }
                        continue;
                    }
                    Content::Text(text.value.clone())
                }
            };
            located.push(Located { content, at });
        }
        located
    }

    fn nodes(&self, nodes: &[Located], scope: &Members, preserve: bool) -> Result<Vec<ModelNode>, FormatError> {
        let mut result = Vec::new();
        for (index, node) in nodes.iter().enumerate() {
            let at = node.at.clone();
            result.push(match &node.content {
                Content::Text(value) if preserve => ModelNode::Text { at, value: value.clone() },
                Content::Text(value) => {
                    let sides = (index.checked_sub(1).and_then(|index| nodes.get(index)), nodes.get(index + 1));
                    let is_dropped = is_blank(value)
                        && match sides {
                            (Some(before), Some(after)) => {
                                let is_element = |node: &Located| matches!(node.content, Content::Element(_));
                                is_element(before) && is_element(after) && value.contains(['\r', '\n'])
                            }
                            _ => true,
                        };
                    if is_dropped {
                        continue;
                    }
                    ModelNode::Text { at, value: condense(value) }
                }
                Content::Expression(condition) => {
                    let path = self.path(&condition.path, scope)?;
                    if matches!(path.kind, Type::Rich { .. }) { ModelNode::Rich { at, path } } else { ModelNode::Expression { at, path } }
                }
                Content::Element(element) => self.element_node(element, at, scope, preserve)?,
            });
        }
        Ok(result)
    }

    fn element_node(&self, node: &ElementNode, at: NodePath, scope: &Members, preserve: bool) -> Result<ModelNode, FormatError> {
        let children = |scope: &Members| self.nodes(&self.locate(&node.children, &at), scope, preserve);
        Ok(match meaning_of(node)? {
            Meaning::If(condition) => {
                let (condition, children) = (self.condition(&condition, scope)?, children(scope)?);
                ModelNode::If { at, condition, children }
            }
            Meaning::Each { each, key } => {
                let list = self.path(&each.path, scope)?;
                let Type::Array { of } = &list.kind else { return Err(broken("not a list")) };
                let mut inner = scope.clone();
                inner.insert(each.variable.clone(), Member { kind: (**of).clone(), optional: false });
                let (key, children) = (self.path(&key, &inner)?, children(&inner)?);
                ModelNode::Each { at, variable: each.variable, list, key, children, chart: None }
            }
            Meaning::Chart(kind) => ModelNode::Element(self.chart(node, kind, at, scope)?),
            Meaning::Slot(slot) => {
                let children = children(scope)?;
                ModelNode::Slot { at, slot, children }
            }
            Meaning::Instance => ModelNode::Instance(self.instance(node, at, scope, preserve)?),
            Meaning::Element => ModelNode::Element(self.element(node, at, scope, preserve)?),
            Meaning::Component | Meaning::Fill(_) => return Err(broken("misplaced <template>")),
        })
    }

    fn element(&self, node: &ElementNode, at: NodePath, scope: &Members, preserve: bool) -> Result<ModelElement, FormatError> {
        let link = if node.name == "a" { self.link(node, scope)? } else { None };
        let is_own =
            |name: &str| !name.starts_with("on-") && (link.is_none() || link_of(node).is_none_or(|link| link.name != name) && !name.starts_with(LINK_PARAM));
        let mut attributes = Vec::new();
        if let Some([AddressPart::Text(address)]) = link.as_ref().map(|link| link.address.as_slice()) {
            attributes.push(ModelAttribute { name: "href".into(), value: ModelValue::Static { value: AttributeText::Text(address.clone()) } });
        }
        for attribute in node.attributes.iter().filter(|attribute| is_own(&attribute.name)) {
            let is_boolean = BOOLEAN_ATTRIBUTES.contains(&attribute.name.as_str());
            let value = match &attribute.value {
                AttributeValue::Expression { condition } => ModelValue::Expression { condition: self.condition(condition, scope)? },
                _ if is_boolean => ModelValue::Static { value: AttributeText::Present },
                _ => ModelValue::Static { value: AttributeText::Text(static_value(attribute)?.into()) },
            };
            let name = if node.name == "input" && attribute.name == MASK { MASK_IN_PAGE } else { &attribute.name };
            attributes.push(ModelAttribute { name: name.into(), value });
        }
        let is_pre = node.name == "pre";
        let mut children = self.nodes(&self.locate(&node.children, &at), scope, preserve || is_pre)?;
        if is_pre && let Some(ModelNode::Text { value, .. }) = children.first_mut() {
            // HTML ignores a line break right after <pre>.
            if let Some(rest) = value.strip_prefix("\r\n").or_else(|| value.strip_prefix('\n')) {
                *value = rest.into();
            }
            if value.is_empty() {
                children.remove(0);
            }
        }
        Ok(ModelElement { at, name: node.name.clone(), attributes, handlers: self.handlers(node, scope)?, children, link })
    }

    /// An `<svg>` with a list of shapes. It has a look of its own, which any rule of the component changes.
    ///
    /// The shapes are stretched to its size, and the texts must not be. So with them the shapes are in an `<svg>`
    /// inside, and what is around them is placed in percentages.
    fn chart(&self, node: &ElementNode, kind: ChartKind, at: NodePath, scope: &Members) -> Result<ModelElement, FormatError> {
        let own = ElementNode {
            name: "svg".into(),
            attributes: node.attributes.iter().filter(|attribute| !CHART_ATTRIBUTES.contains(&attribute.name.as_str())).cloned().collect(),
            children: Vec::new(),
            ..node.clone()
        };
        let mut svg = self.element(&own, at, scope, false)?;
        let is_ring = kind == ChartKind::Ring;
        let has_axes = !is_ring && (node.attribute("labels").is_some() || node.attribute("ticks").is_some());
        let stretched = [("viewBox", "0 0 300 100"), ("preserveAspectRatio", "none"), ("overflow", "visible")];
        let of_svg: &[(&str, &str)] = match (is_ring, has_axes) {
            (true, _) => &[("viewBox", "0 0 100 100"), ("overflow", "visible")],
            (_, true) => &[("width", "100%"), ("height", "200"), ("overflow", "visible")],
            _ => &stretched,
        };
        // Without a name it says nothing to who does not see it, so it is as if it were not there.
        let is_named = ["aria-label", "aria-labelledby"].iter().any(|name| node.attribute(name).is_some());
        let role = if is_named { ("role", "img") } else { ("aria-hidden", "true") };
        let missing = of_svg.iter().chain([&role]).filter(|(name, _)| node.attribute(name).is_none()).map(|(name, value)| fixed(name, value));
        svg.attributes.extend(missing.collect::<Vec<_>>());

        let values = node.attribute("values").ok_or_else(|| broken("no values"))?;
        let AttributeValue::Expression { condition } = &values.value else { return Err(broken("no values")) };
        let list = self.path(&condition.path, scope)?;
        let inside = |text: &str| -> Result<ResolvedPath, FormatError> {
            let Type::Array { of: item } = &list.kind else { return Err(broken("not a list")) };
            let path = parse_path(text).ok_or_else(|| broken("not a path"))?;
            let inner = Members::from_iter([("item".to_owned(), Member { kind: (**item).clone(), optional: false })]);
            self.path(&[vec!["item".into()], path].concat(), &inner)
        };
        let of = match node.attribute("of") {
            Some(of) => static_value(of)?.split_whitespace().map(inside).collect::<Result<Vec<_>, _>>()?,
            None => Vec::new(),
        };
        let limit = |name: &str| -> Result<Option<ModelValue<Literal>>, FormatError> {
            let Some(attribute) = node.attribute(name) else { return Ok(None) };
            Ok(Some(match &attribute.value {
                AttributeValue::Expression { condition } => ModelValue::Expression { condition: self.condition(condition, scope)? },
                _ => ModelValue::Static { value: literal_of(&Type::Number, static_value(attribute)?) },
            }))
        };
        let ticks = node.attribute("ticks").map(static_value).transpose()?.and_then(|ticks| ticks.parse().ok());
        let chart = ModelChart {
            draws: ChartDraws::Shapes,
            part: kind.as_str(),
            of,
            series: 0,
            stacked: node.attribute("stacked").is_some(),
            ticks,
            min: limit("min")?,
            max: limit("max")?,
        };

        // No name of the format has an underscore.
        let variable = if scope.contains_key("shape") { "shape_" } else { "shape" };
        let shape = |name: &str, kind: Type| ResolvedPath { path: vec![variable.into(), name.into()], optional: vec![false, false], kind };
        let given = |name: &str, field: &str, kind: Type| ModelAttribute {
            name: name.into(),
            value: ModelValue::Expression { condition: ResolvedCondition { path: shape(field, kind), negated: false } },
        };
        let each = |chart: ModelChart, child: ModelNode| ModelNode::Each {
            at: NodePath::new(),
            variable: variable.into(),
            list: list.clone(),
            key: shape("id", Type::Number),
            children: vec![child],
            chart: Some(Box::new(chart)),
        };
        let count = chart.of.len().max(1);
        let draw = |part: &'static str, class: &str, series: usize, look: &[(&str, &str)]| {
            // A legend with the same class has the same color.
            let name = chart.of.get(series).filter(|_| count > 1).map(|of| of.path[1..].join("-"));
            let mut attributes = vec![fixed("class", &name.map_or(class.to_owned(), |name| format!("{class} {name}")))];
            attributes.push(given("d", "d", Type::String));
            if part == "ring" {
                attributes.push(given("stroke-opacity", "opacity", Type::Number));
            }
            if series > 0 {
                // To tell them apart until they have a color.
                let share = 100 - 75 * series / count;
                attributes.push(fixed("color", &format!("color-mix(in srgb, currentColor {share}%, transparent)")));
            }
            attributes.extend(look.iter().map(|(name, value)| fixed(name, value)));
            each(ModelChart { part, series, ..chart.clone() }, drawn("path", attributes, Vec::new()))
        };
        const LINE: [(&str, &str); 5] =
            [("fill", "none"), ("stroke", "currentColor"), ("stroke-width", "2"), ("stroke-linejoin", "round"), ("vector-effect", "non-scaling-stroke")];
        const RING: [(&str, &str); 3] = [("fill", "none"), ("stroke", "currentColor"), ("stroke-width", "12")];
        const AREA: [(&str, &str); 2] = [("fill", "currentColor"), ("fill-opacity", "0.15")];
        let shapes: Vec<ModelNode> = match kind {
            ChartKind::Line => (0..count).map(|series| draw("line", "line", series, &LINE)).collect(),
            ChartKind::Area => (0..count).flat_map(|series| [draw("area", "area", series, &AREA), draw("edge", "line", series, &LINE)]).collect(),
            ChartKind::Bars => (0..count).map(|series| draw("bars", "bar", series, &[("fill", "currentColor")])).collect(),
            ChartKind::Ring => {
                let place = [("class", "rest"), ("cx", "50"), ("cy", "50"), ("r", "44"), ("stroke-opacity", "0.12")];
                let rest = drawn("circle", place.iter().chain(&RING).map(|(name, value)| fixed(name, value)).collect(), Vec::new());
                // Only a whole that is said can have something left.
                chart.max.is_some().then_some(rest).into_iter().chain([draw("ring", "ring", 0, &RING)]).collect()
            }
        };
        if !has_axes {
            svg.children = shapes;
            return Ok(svg);
        }

        let text = |look: &[(&str, &str)], place: &str, chart: ModelChart| {
            let mut attributes: Vec<ModelAttribute> = look.iter().map(|(name, value)| fixed(name, value)).collect();
            attributes.extend([given(place, "at", Type::String), fixed("fill", "currentColor"), fixed("fill-opacity", "0.65")]);
            each(chart, drawn("text", attributes, vec![ModelNode::Expression { at: NodePath::new(), path: shape("text", Type::String) }]))
        };
        if ticks.is_some() {
            let chart = ModelChart { draws: ChartDraws::Ticks, ..chart.clone() };
            let mut grid = vec![fixed("class", "grid"), fixed("x2", "100%")];
            grid.extend(["y1", "y2"].map(|name| given(name, "at", Type::String)));
            grid.extend([fixed("stroke", "currentColor"), fixed("stroke-opacity", "0.15")]);
            svg.children.push(each(chart.clone(), drawn("line", grid, Vec::new())));
            svg.children.push(text(&[("class", "tick"), ("x", "-8"), ("dy", "0.32em"), ("text-anchor", "end")], "y", chart));
        }
        let size = [("width", "100%"), ("height", "100%")];
        svg.children.push(drawn("svg", stretched.iter().chain(&size).map(|(name, value)| fixed(name, value)).collect(), shapes));
        if let Some(labels) = node.attribute("labels") {
            let of = vec![inside(static_value(labels)?.trim())?];
            let chart = ModelChart { draws: ChartDraws::Labels, of, ..chart.clone() };
            svg.children.push(text(&[("class", "label"), ("y", "100%"), ("dy", "1.6em"), ("text-anchor", "middle")], "x", chart));
        }
        Ok(svg)
    }

    fn link(&self, node: &ElementNode, scope: &Members) -> Result<Option<ModelLink>, FormatError> {
        let Some(view) = link_of(node).map(static_value).transpose()? else { return Ok(None) };
        let declared = (self.props)(&self.app.map_or_else(|| view.to_owned(), |app| state_key(app, view))).ok_or_else(|| broken("unknown view"))?;
        let mut params = Vec::new();
        for attribute in &node.attributes {
            let Some(name) = attribute.name.strip_prefix(LINK_PARAM) else { continue };
            let prop = declared.get(name).ok_or_else(|| broken("unknown param"))?;
            let value = match &attribute.value {
                AttributeValue::Expression { condition } => ModelValue::Expression { condition: self.condition(condition, scope)? },
                _ => ModelValue::Static { value: literal_of(&prop.kind, static_value(attribute)?) },
            };
            params.push(ModelProp { name: name.into(), value });
        }

        let mut address: Vec<AddressPart> = Vec::new();
        let mut add = |part: AddressPart| match (address.last_mut(), part) {
            (Some(AddressPart::Text(before)), AddressPart::Text(text)) => before.push_str(&text),
            (_, part) => address.push(part),
        };
        let value_of = |param: &ModelProp| match &param.value {
            ModelValue::Expression { condition } => AddressPart::Value(condition.path.clone()),
            ModelValue::Static { value } => AddressPart::Text(encode_uri_component(&match value {
                Literal::Text(text) => text.clone(),
                Literal::Number(number) => crate::json::print_number(*number),
                Literal::Flag(flag) => flag.to_string(),
            })),
        };
        let path = self.views.address(view, None);
        let parts = parse_address(&path).unwrap_or_default();
        if parts.is_empty() {
            add(AddressPart::Text("/".into()));
        }
        for part in &parts {
            add(AddressPart::Text("/".into()));
            match param_of(part) {
                Some(name) => params.iter().find(|param| param.name == name).map(value_of).into_iter().for_each(&mut add),
                None => add(AddressPart::Text((*part).into())),
            }
        }
        // The ones without a place in the address go after it.
        let rest = params.iter().filter(|param| !parts.iter().any(|part| param_of(part) == Some(&param.name)));
        for (index, param) in rest.enumerate() {
            add(AddressPart::Text(format!("{}{}=", if index == 0 { '?' } else { '&' }, param.name)));
            add(value_of(param));
        }
        Ok(Some(ModelLink { view: view.into(), params, address }))
    }

    fn instance(&self, node: &ElementNode, at: NodePath, scope: &Members, preserve: bool) -> Result<ModelInstance, FormatError> {
        let declared = (self.props)(&node.name).ok_or_else(|| broken("unknown component"))?;
        let mut props = Vec::new();
        for attribute in node.attributes.iter().filter(|attribute| !attribute.name.starts_with("on-")) {
            let prop = declared.get(&attribute.name).ok_or_else(|| broken("unknown prop"))?;
            let value = match &attribute.value {
                AttributeValue::Expression { condition } => ModelValue::Expression { condition: self.condition(condition, scope)? },
                _ => ModelValue::Static { value: literal_of(&prop.kind, static_value(attribute)?) },
            };
            props.push(ModelProp { name: attribute.name.clone(), value });
        }

        let mut fills = Vec::new();
        let mut rest: Vec<Located> = Vec::new();
        for child in self.locate(&node.children, &at) {
            if let Content::Element(element) = child.content
                && element.name == "template"
                && let Meaning::Fill(slot) = meaning_of(element)?
            {
                fills.push(ModelFill { slot, children: self.nodes(&self.locate(&element.children, &child.at), scope, preserve)? });
                continue;
            }
            // Texts around a fill are one.
            match (&child.content, rest.last_mut()) {
                (Content::Text(text), Some(Located { content: Content::Text(previous), at })) => {
                    previous.push_str(text);
                    if at.is_empty() {
                        *at = child.at;
                    }
                }
                _ => rest.push(child),
            }
        }
        let content = self.nodes(&rest, scope, preserve)?;
        if !content.iter().all(|child| matches!(child, ModelNode::Text { value, .. } if is_blank(value))) {
            fills.push(ModelFill { slot: DEFAULT_SLOT.into(), children: content });
        }
        Ok(ModelInstance { at, component: node.name.clone(), props, handlers: self.handlers(node, scope)?, fills })
    }

    fn handlers(&self, node: &ElementNode, scope: &Members) -> Result<Vec<ModelHandler>, FormatError> {
        let mut handlers = Vec::new();
        for attribute in &node.attributes {
            let Some(on) = attribute.name.strip_prefix("on-") else { continue };
            let handler = parse_handler(static_value(attribute)?).ok_or_else(|| broken("invalid handler"))?;
            let argument = match handler.argument {
                None => None,
                Some(EventArgument::Path { path }) => Some(ModelArgument::Path { path: self.path(&path, scope)? }),
                Some(EventArgument::Value) => Some(ModelArgument::Value),
                Some(EventArgument::Checked) => Some(ModelArgument::Checked),
            };
            handlers.push(ModelHandler { on: on.into(), emit: handler.event, argument, changes: handler.changes });
        }
        Ok(handlers)
    }

    fn condition(&self, Condition { negated, path }: &Condition, scope: &Members) -> Result<ResolvedCondition, FormatError> {
        let mut path = self.path(path, scope)?;
        if *negated {
            path.kind = Type::Boolean;
        }
        Ok(ResolvedCondition { path, negated: *negated })
    }

    fn path(&self, path: &[String], scope: &Members) -> Result<ResolvedPath, FormatError> {
        let steps: Option<Vec<Member>> = (1..=path.len()).map(|length| resolve_path(&path[..length], scope, self.types)).collect();
        let steps = steps.ok_or_else(|| broken(&format!("unknown path {}", print_path(path))))?;
        let kind = steps.last().map(|step| step.kind.clone()).ok_or_else(|| broken("empty path"))?;
        Ok(ResolvedPath { path: path.to_vec(), optional: steps.iter().map(|step| step.optional).collect(), kind })
    }
}

fn fixed(name: &str, value: &str) -> ModelAttribute {
    ModelAttribute { name: name.into(), value: ModelValue::Static { value: AttributeText::Text(value.into()) } }
}

fn drawn(name: &str, attributes: Vec<ModelAttribute>, children: Vec<ModelNode>) -> ModelNode {
    ModelNode::Element(ModelElement { at: NodePath::new(), name: name.into(), attributes, handlers: Vec::new(), children, link: None })
}

/// Validation finds these before, so only static HTML that nobody checked has them.
fn broken(what: &str) -> FormatError {
    FormatError::new("invalid-model", format!("This has no model: {what}."), None)
}

fn literal_of(kind: &Type, text: &str) -> Literal {
    match kind {
        Type::Boolean => Literal::Flag(text != "false"),
        Type::Number => Literal::Number(text.parse().unwrap_or(f64::NAN)),
        _ => Literal::Text(text.into()),
    }
}

/// Each run of spaces as one space.
fn condense(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    for c in text.chars() {
        if !is_markup_space(c) {
            result.push(c);
        } else if !result.ends_with(' ') {
            result.push(' ');
        }
    }
    result
}

/// Prints a path as JavaScript, with `?.` after each step that may be missing.
pub fn print_access(ResolvedPath { path, optional, .. }: &ResolvedPath) -> String {
    let mut result = String::new();
    for (index, name) in path.iter().enumerate() {
        if index > 0 {
            result.push_str(if optional[index - 1] { "?." } else { "." });
        }
        result.push_str(name);
    }
    result
}

/// The list of an `each` as JavaScript, and whether it may be missing.
pub fn print_list(list: &ResolvedPath, chart: Option<&ModelChart>) -> (String, bool) {
    let (path, is_optional) = (print_access(list), list.optional.last() == Some(&true));
    let Some(chart) = chart else { return (path, is_optional) };
    let mut row: Vec<String> = chart.of.iter().map(print_access).collect();
    let values = match (row.len(), &list.kind) {
        (0, Type::Array { .. }) => path,
        (0, _) => format!("[{path}]"),
        (count, _) => {
            let row = if count == 1 { row.remove(0) } else { format!("[{}]", row.join(", ")) };
            format!("{path}{}map((item) => {row})", if is_optional { "?." } else { "." })
        }
    };
    let part = chart.part;
    if chart.draws == ChartDraws::Labels {
        return (format!("drawLabels('{part}', {values})"), false);
    }
    let limit = |name: &str, limit: &Option<ModelValue<Literal>>| match limit {
        Some(ModelValue::Expression { condition }) => Some(format!("{name}: {}", print_resolved(condition))),
        Some(ModelValue::Static { value: Literal::Number(number) }) => Some(format!("{name}: {}", crate::json::print_number(*number))),
        _ => None,
    };
    let options = [
        (chart.series > 0).then(|| format!("series: {}", chart.series)),
        (chart.stacked && chart.of.len() > 1).then(|| "stacked: true".to_owned()),
        limit("min", &chart.min),
        limit("max", &chart.max),
        chart.ticks.map(|ticks| format!("ticks: {ticks}")),
    ];
    let options: Vec<String> = options.into_iter().flatten().collect();
    let options = if options.is_empty() { String::new() } else { format!(", {{ {} }}", options.join(", ")) };
    let function = if chart.draws == ChartDraws::Ticks { "drawTicks" } else { "drawChart" };
    (format!("{function}('{part}', {values}{options})"), false)
}

impl ModelChart {
    /// The paths that it uses, apart from the one of the list.
    pub fn paths(&self) -> impl Iterator<Item = &ResolvedPath> {
        [&self.min, &self.max].into_iter().flatten().filter_map(|limit| match limit {
            ModelValue::Expression { condition } => Some(&condition.path),
            ModelValue::Static { .. } => None,
        })
    }
}

pub fn print_resolved(condition: &ResolvedCondition) -> String {
    format!("{}{}", if condition.negated { "!" } else { "" }, print_access(&condition.path))
}

/// `user-list` → `UserList`.
pub fn pascal_case(name: &str) -> String {
    let word = |part: &str| part.get(..1).map(|first| first.to_ascii_uppercase() + &part[1..]).unwrap_or_default();
    name.split('-').map(word).collect()
}

impl ModelElement {
    /// The rich text that an element shows, if that is its content.
    pub fn rich_text(&self) -> Option<&ResolvedPath> {
        if let Some(ModelNode::Rich { path, .. }) = self.children.first() { Some(path) } else { None }
    }
    /// How it shows its value, if it is a field with a mask.
    pub fn mask(&self) -> Option<&str> {
        self.attributes.iter().find(|attribute| attribute.name == MASK_IN_PAGE).and_then(|attribute| match &attribute.value {
            ModelValue::Static { value: AttributeText::Text(mask) } => Some(mask.as_str()),
            _ => None,
        })
    }

    /// Value of the scope attribute. The CSS needs to know where there is rich text.
    pub fn scope_value(&self) -> &'static str {
        match self.rich_text().map(|path| &path.kind) {
            Some(Type::Rich { holds }) => holds.as_str(),
            _ => "",
        }
    }
}

/// A path to a rich text in JavaScript, never missing.
pub fn print_rich_text(path: &ResolvedPath) -> String {
    format!("{}{}", print_access(path), if path.optional.last() == Some(&true) { " ?? ''" } else { "" })
}

/// Whether nodes may render nothing at all.
pub fn may_be_empty(nodes: &[ModelNode]) -> bool {
    nodes.iter().all(|node| matches!(node, ModelNode::If { .. } | ModelNode::Each { .. } | ModelNode::Slot { .. }))
}

/// Calls a function for every node, at any depth.
pub fn walk_model<'a>(nodes: &'a [ModelNode], visit: &mut impl FnMut(&'a ModelNode)) {
    for node in nodes {
        visit(node);
        match node {
            ModelNode::Instance(instance) => instance.fills.iter().for_each(|fill| walk_model(&fill.children, visit)),
            ModelNode::Element(ModelElement { children, .. })
            | ModelNode::If { children, .. }
            | ModelNode::Each { children, .. }
            | ModelNode::Slot { children, .. } => walk_model(children, visit),
            _ => {}
        }
    }
}

/// Names of the shared types that some types mention.
pub fn named_types<'a>(kinds: impl IntoIterator<Item = &'a Type>) -> Vec<String> {
    fn name_of(kind: &Type) -> Option<String> {
        match kind {
            Type::Array { of } => name_of(of),
            Type::Named { name } => Some(name.clone()),
            Type::Rich { .. } => Some(print_type(kind)),
            _ => None,
        }
    }
    let names: std::collections::BTreeSet<String> = kinds.into_iter().filter_map(name_of).collect();
    names.into_iter().collect()
}
