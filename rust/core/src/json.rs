use serde_json::{Number, Value};

use crate::text::utf16_len;

const WIDTH: usize = 100;

/// Prints JSON with short values on one line, the way fixtures are written by hand.
pub fn print_json(value: &Value) -> String {
    format!("{}\n", print(value, 0, 0))
}

fn print(value: &Value, indent: usize, column: usize) -> String {
    if !value.is_array() && !value.is_object() {
        return print_line(value);
    }
    let line = print_line(value);
    // The outermost object always takes several lines, one per case.
    if indent > 0 && column + utf16_len(&line) < WIDTH {
        return line;
    }
    let inner = 2 * (indent + 1);
    let (entries, open, close): (Vec<String>, _, _) = match value {
        Value::Array(items) => (items.iter().map(|item| print(item, indent + 1, inner)).collect(), '[', ']'),
        Value::Object(object) => {
            let entry = |(key, item): (&String, &Value)| {
                let name = format!("{}: ", quote(key));
                let printed = print(item, indent + 1, inner + utf16_len(&name));
                name + &printed
            };
            (object.iter().map(entry).collect(), '{', '}')
        }
        _ => unreachable!("other values were printed on one line"),
    };
    if entries.is_empty() {
        return format!("{open}{close}");
    }
    let pad = "  ".repeat(indent + 1);
    let entries = entries.iter().map(|entry| format!("{pad}{entry}")).collect::<Vec<_>>().join(",\n");
    format!("{open}\n{entries}\n{}{close}", &pad[2..])
}

fn print_line(value: &Value) -> String {
    match value {
        Value::Null => "null".into(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => print_json_number(number),
        Value::String(text) => quote(text),
        Value::Array(items) => format!("[{}]", items.iter().map(print_line).collect::<Vec<_>>().join(", ")),
        Value::Object(object) if object.is_empty() => "{}".into(),
        Value::Object(object) => {
            let entries = object.iter().map(|(key, item)| format!("{}: {}", quote(key), print_line(item)));
            format!("{{ {} }}", entries.collect::<Vec<_>>().join(", "))
        }
    }
}

/// A text as JSON writes it.
pub(crate) fn quote(text: &str) -> String {
    Value::String(text.into()).to_string()
}

fn print_json_number(number: &Number) -> String {
    match number.as_f64() {
        Some(float) if !number.is_i64() && !number.is_u64() => print_number(float),
        _ => number.to_string(),
    }
}

/// A number as JavaScript writes it: `1` and not `1.0`, and an exponent only for the extremes.
pub fn print_number(number: f64) -> String {
    if number == 0.0 {
        return "0".into();
    }
    if (1e-6..1e21).contains(&number.abs()) || !number.is_finite() {
        return number.to_string();
    }
    let text = format!("{number:e}");
    if text.contains("e-") { text } else { text.replace('e', "e+") }
}

/// Whole numbers without decimals, so that every reader sees the same.
pub(crate) fn number_from(number: f64) -> Value {
    if number.fract() == 0.0 && number.abs() < 9_007_199_254_740_992.0 {
        #[expect(clippy::cast_possible_truncation, reason = "it is a whole number in range")]
        return Value::from(number as i64);
    }
    Number::from_f64(number).map_or(Value::Null, Value::Number)
}
