//! The Model Context Protocol, as much as a server with only tools needs.

use serde_json::{Value, json};

use crate::tools::Tools;

const VERSIONS: [&str; 5] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];
const INSTRUCTIONS: &str = include_str!("instructions.md");

pub const PARSE_ERROR: i32 = -32700;
const INVALID_REQUEST: i32 = -32600;
const METHOD_NOT_FOUND: i32 = -32601;
const INVALID_PARAMS: i32 = -32602;

/// The answer to a message, or to several in a list. Notifications have none.
pub fn answer(tools: &Tools, message: &[u8]) -> Option<Value> {
    match serde_json::from_slice(message) {
        Err(error) => Some(failure(Value::Null, PARSE_ERROR, &format!("Parse error: {error}"))),
        Ok(Value::Array(messages)) if !messages.is_empty() => {
            let answers: Vec<Value> = messages.into_iter().filter_map(|message| answer_one(tools, message)).collect();
            (!answers.is_empty()).then(|| answers.into())
        }
        Ok(message) => answer_one(tools, message),
    }
}

fn answer_one(tools: &Tools, mut message: Value) -> Option<Value> {
    let id = message.get("id").cloned();
    let Some(method) = message.get("method").and_then(Value::as_str).map(String::from) else {
        // An answer to something that this server did not ask.
        let is_answer = message.get("result").is_some() || message.get("error").is_some();
        return (!is_answer).then(|| failure(id.unwrap_or_default(), INVALID_REQUEST, "Invalid request"));
    };
    let id = id.filter(|id| !id.is_null())?;
    let params = message.get_mut("params").map(Value::take).unwrap_or_default();
    let result = match method.as_str() {
        "initialize" => {
            let asked = params["protocolVersion"].as_str().unwrap_or_default();
            let version = VERSIONS.into_iter().find(|version| *version == asked).unwrap_or(VERSIONS[0]);
            json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "onesight", "version": env!("CARGO_PKG_VERSION") },
                "instructions": INSTRUCTIONS,
            })
        }
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tools.list() }),
        "tools/call" => {
            let name = params["name"].as_str().unwrap_or_default().to_owned();
            let mut params = params;
            let arguments = params.get_mut("arguments").map(Value::take).filter(|value| !value.is_null()).unwrap_or_else(|| json!({}));
            match tools.call(&name, arguments) {
                Some(result) => result.into_json(),
                None => return Some(failure(id, INVALID_PARAMS, &format!("Tool {name} not found"))),
            }
        }
        _ => return Some(failure(id, METHOD_NOT_FOUND, "Method not found")),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn failure(id: Value, code: i32, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}
