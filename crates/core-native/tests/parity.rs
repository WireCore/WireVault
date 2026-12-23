//! core-native answers like core-wasm: the transcript `parity.json` holds
//! requests built from the core's test vectors and core-wasm's answers
//! (recorded by `apps/mobile/src/lib/nativeParity.test.ts`). Fixed answers
//! must match exactly; random ones (nonces, new keys) by shape. Later
//! requests open what core-wasm sealed, unless a step is marked `own` (it
//! depends on a key only this side made). `PARITY_RECORD=1` writes this
//! side's random answers to `parity-native.json`, for the vitest test to
//! open them with core-wasm.

use std::collections::HashMap;
use std::path::Path;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use wirevault_core_native::answer;

/// Numbers compare by value (JSON `64` and `64.0` are the same JS number).
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(a, b)| same(a, b))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

/// Envelopes keep their kind and length, bytes their length, other strings
/// only their type (as `shape` in the vitest test).
fn shape(v: &Value) -> Value {
    match v {
        Value::String(s) if s.starts_with("wv1.") && s.matches('.').count() >= 2 => {
            let kind: Vec<&str> = s.splitn(3, '.').take(2).collect();
            json!(format!("{}:{}", kind.join("."), s.len()))
        }
        Value::String(_) => json!("string"),
        Value::Array(a) => Value::Array(a.iter().map(shape).collect()),
        Value::Object(o) => Value::Object(
            o.iter()
                .map(|(k, x)| match (k.as_str(), x) {
                    ("$b64", Value::String(b)) => {
                        let n = STANDARD.decode(b).unwrap().len();
                        (k.clone(), json!(format!("bytes:{n}")))
                    }
                    _ => (k.clone(), shape(x)),
                })
                .collect(),
        ),
        _ => v.clone(),
    }
}

fn pairs(from: &Value, to: &Value, out: &mut HashMap<String, String>) {
    match (from, to) {
        (Value::String(a), Value::String(b)) if a != b => {
            out.insert(a.clone(), b.clone());
        }
        (Value::Array(a), Value::Array(b)) => a.iter().zip(b).for_each(|(a, b)| pairs(a, b, out)),
        (Value::Object(a), Value::Object(b)) => {
            for (k, v) in a {
                if let Some(w) = b.get(k) {
                    pairs(v, w, out);
                }
            }
        }
        _ => {}
    }
}

fn swap(v: &Value, subs: &HashMap<String, String>) -> Value {
    match v {
        Value::String(s) => json!(subs.get(s).unwrap_or(s)),
        Value::Array(a) => Value::Array(a.iter().map(|x| swap(x, subs)).collect()),
        Value::Object(o) => {
            Value::Object(o.iter().map(|(k, x)| (k.clone(), swap(x, subs))).collect())
        }
        _ => v.clone(),
    }
}

#[test]
fn core_native_answers_the_transcript_as_core_wasm_does() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let text = std::fs::read_to_string(dir.join("parity.json")).unwrap();
    let steps: Vec<Value> = serde_json::from_str(&text).unwrap();
    assert!(steps.len() > 200, "transcript too short: {}", steps.len());

    let mut subs = HashMap::new();
    let mut natives = Map::new();
    for (i, step) in steps.iter().enumerate() {
        let request = json!({ "type": step["type"], "args": swap(&step["args"], &subs) });
        let live: Value = serde_json::from_str(&answer(&request.to_string())).unwrap();
        let at = format!("step {i} {}", step["type"]);
        if step["random"] != true {
            assert!(
                same(&live, &step["response"]),
                "{at}: native {live}, wasm {}",
                step["response"]
            );
            continue;
        }
        assert!(
            same(&shape(&live), &shape(&step["response"])),
            "{at}: native {live}, wasm {}",
            step["response"]
        );
        if step["own"] == true {
            pairs(&step["response"], &live, &mut subs);
        } else {
            natives.insert(i.to_string(), live);
        }
    }

    if std::env::var("PARITY_RECORD").as_deref() == Ok("1") {
        let hash: String = Sha256::digest(text.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let out = json!({ "transcript": hash, "steps": natives });
        std::fs::write(
            dir.join("parity-native.json"),
            serde_json::to_string_pretty(&out).unwrap() + "\n",
        )
        .unwrap();
    }
}
