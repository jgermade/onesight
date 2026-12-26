//! The protocol itself. What each tool does is in `tests/server`.

use std::sync::Arc;

use onesight_server::browser::Scripts;
use onesight_server::mcp::answer;
use onesight_server::tools::Tools;
use onesight_server::workspace::Workspace;
use serde_json::{Value, json};

fn ask(message: &Value) -> Option<Value> {
    let examples = concat!(env!("CARGO_MANIFEST_DIR"), "/../../examples");
    let tools = Tools { workspace: Arc::new(Workspace::new(examples)), output: None, scripts: Arc::new(Scripts::default()), selections: None };
    answer(&tools, message.to_string().as_bytes())
}

fn call(name: &str, arguments: &Value) -> Value {
    let message = json!({ "jsonrpc": "2.0", "id": "x", "method": "tools/call", "params": { "name": name, "arguments": arguments } });
    ask(&message).unwrap_or_default()
}

#[test]
fn agrees_on_a_version() {
    for (asked, given) in [("2024-11-05", "2024-11-05"), ("1999-01-01", "2025-11-25")] {
        let answer = ask(&json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": { "protocolVersion": asked } })).unwrap_or_default();
        assert_eq!((&answer["id"], &answer["result"]["protocolVersion"]), (&json!(0), &json!(given)));
    }
}

#[test]
fn does_not_answer_to_what_does_not_ask() {
    assert_eq!(ask(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })), None);
    assert_eq!(ask(&json!([{ "jsonrpc": "2.0", "method": "notifications/initialized" }])), None);
    assert_eq!(ask(&json!({ "jsonrpc": "2.0", "id": 1, "result": {} })), None);
}

#[test]
fn says_what_is_wrong_with_a_message() {
    let code = |message: Value| ask(&message).unwrap_or_default()["error"]["code"].clone();
    assert_eq!(code(json!({ "id": 1 })), -32600);
    assert_eq!(code(json!([])), -32600);
    assert_eq!(code(json!({ "id": 1, "method": "nothing" })), -32601);
    assert_eq!(call("nothing", &json!({}))["error"]["code"], -32602);
}

#[test]
fn answers_to_several_messages() {
    let ping = |id: u32| json!({ "jsonrpc": "2.0", "id": id, "method": "ping" });
    let answers = ask(&json!([ping(1), { "jsonrpc": "2.0", "method": "notifications/x" }, ping(2)])).unwrap_or_default();
    assert_eq!(answers, json!([{ "jsonrpc": "2.0", "id": 1, "result": {} }, { "jsonrpc": "2.0", "id": 2, "result": {} }]));
}

#[test]
fn offers_only_the_tools_that_work() {
    let answer = ask(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })).unwrap_or_default();
    let names: Vec<&str> = answer["result"]["tools"].as_array().into_iter().flatten().filter_map(|tool| tool["name"].as_str()).collect();
    assert_eq!(names.iter().filter(|name| **name == "export").count(), 1);
    assert!(!names.contains(&"get_selection"));
    assert!(call("get_selection", &json!({}))["error"].is_object());
}

#[test]
fn says_which_argument_is_wrong() {
    let wrong = |name: &str, arguments: Value| {
        let result = call(name, &arguments)["result"].take();
        assert_eq!(result["isError"], true, "{result}");
        result["content"][0]["text"].as_str().unwrap_or_default().to_owned()
    };
    let text = wrong("apply_ops", json!({ "component": "tab-bar", "ops": [{ "op": "remove", "node": [0] }, { "op": "setAttr", "node": [], "name": "id" }] }));
    assert!(text.contains("value") && text.contains("ops[1]"), "{text}");
    let text = wrong("apply_ops", json!({ "component": "tab-bar", "ops": [{ "op": "setAttr", "node": [], "name": "id", "value": false }] }));
    assert!(text.contains("true or null"), "{text}");
    assert!(wrong("apply_ops", json!({ "component": "tab-bar", "ops": [] })).contains("at least one"));
    assert!(wrong("screenshot", json!({ "component": "tab-bar", "width": 5 })).contains("between 100 and 2000"));
    assert!(wrong("read_component", json!({ "component": "../secret" })).contains("There is no component"));
}

#[test]
fn exports_to_the_site_after_a_change() {
    let root = std::env::temp_dir().join(format!("onesight-mcp-{}", std::process::id()));
    let design = root.join("design");
    std::fs::create_dir_all(&design).expect("the test directory");
    std::fs::write(root.join("package.json"), "{}").expect("the test directory");
    std::fs::write(design.join("onesight.json"), r#"{ "export": { "vue": "../src/design" } }"#).expect("the test directory");
    let tools = Tools { workspace: Arc::new(Workspace::new(&design)), output: None, scripts: Arc::new(Scripts::default()), selections: None };
    let result = tools.call("apply_ops", json!({ "component": "x-note", "ops": [{ "op": "create", "html": "<p>Hi</p>" }] })).map(|result| result.into_json());
    let is_there = root.join("src/design/x-note/x-note.vue").exists();
    std::fs::remove_dir_all(&root).expect("the test directory");
    assert!(result.unwrap_or_default().to_string().contains("Exported to the site: "));
    assert!(is_there);
}
