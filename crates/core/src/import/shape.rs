//! Bounded JSON reading: only the keys a shape names are built.

use serde::Deserialize;
use serde::de::{DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value, json};
use std::cell::Cell;

use crate::CoreError;
use Shape::{Arr, Leaf, Obj, Raw};

/// The part of a JSON file that is read; everything else is skipped unbuilt, so
/// junk keys or huge nested arrays cost no memory.
pub(crate) enum Shape {
    Leaf,
    /// Like `Leaf`, but a scalar keeps its exact JSON text (numbers beyond 2^53, `1.50`).
    Raw,
    Obj(&'static [(&'static str, Shape)]),
    /// Element shape and the most elements kept (the rest is skipped).
    Arr(&'static Shape, usize),
}

/// Values built over the whole file; bounds memory however the arrays are spread.
const MAX_NODES: usize = 2_000_000;

#[derive(Clone, Copy)]
struct Seed<'a>(&'static Shape, &'a Cell<usize>);

impl<'de> DeserializeSeed<'de> for Seed<'_> {
    type Value = Value;
    fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> Result<Value, D::Error> {
        let n = self.1.get() + 1;
        self.1.set(n);
        if n > MAX_NODES {
            return Err(serde::de::Error::custom(super::detect::TOO_MANY));
        }
        if matches!(self.0, Raw) {
            let raw = Box::<serde_json::value::RawValue>::deserialize(d)?;
            let text = raw.get();
            return Ok(match text.as_bytes()[0] {
                b'"' => serde_json::from_str(text).map_err(serde::de::Error::custom)?,
                b'{' | b'[' | b'n' => Value::Null,
                _ => Value::String(text.into()),
            });
        }
        d.deserialize_any(ShapeVisitor(self.0, self.1))
    }
}

struct ShapeVisitor<'a>(&'static Shape, &'a Cell<usize>);

impl<'de> Visitor<'de> for ShapeVisitor<'_> {
    type Value = Value;
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("any JSON value")
    }
    // Scalars are kept where a value is expected, dropped (null) elsewhere.
    fn visit_bool<E>(self, v: bool) -> Result<Value, E> {
        Ok(self.leaf(Value::Bool(v)))
    }
    fn visit_i64<E>(self, v: i64) -> Result<Value, E> {
        Ok(self.leaf(v.into()))
    }
    fn visit_u64<E>(self, v: u64) -> Result<Value, E> {
        Ok(self.leaf(v.into()))
    }
    fn visit_f64<E>(self, v: f64) -> Result<Value, E> {
        Ok(self.leaf(json!(v)))
    }
    fn visit_str<E>(self, v: &str) -> Result<Value, E> {
        Ok(self.leaf(Value::String(v.into())))
    }
    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut m: A) -> Result<Value, A::Error> {
        let mut out = Map::new();
        while let Some(k) = m.next_key::<String>()? {
            match self.0 {
                Obj(keys) => match keys.iter().find(|(n, _)| *n == k) {
                    Some((_, shape)) => {
                        out.insert(k, m.next_value_seed(Seed(shape, self.1))?);
                    }
                    None => {
                        m.next_value::<IgnoredAny>()?;
                    }
                },
                _ => {
                    m.next_value::<IgnoredAny>()?;
                }
            }
        }
        Ok(Value::Object(out))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut s: A) -> Result<Value, A::Error> {
        let mut out = Vec::new();
        if let Arr(elem, cap) = self.0 {
            while out.len() < *cap {
                match s.next_element_seed(Seed(elem, self.1))? {
                    Some(v) => out.push(v),
                    None => return Ok(Value::Array(out)),
                }
            }
        }
        while s.next_element::<IgnoredAny>()?.is_some() {}
        Ok(Value::Array(out))
    }
}

impl ShapeVisitor<'_> {
    fn leaf(&self, v: Value) -> Value {
        if matches!(self.0, Leaf) {
            v
        } else {
            Value::Null
        }
    }
}

pub(crate) fn shaped(text: &str, root: &'static Shape) -> Result<Value, CoreError> {
    let mut de = serde_json::Deserializer::from_str(text);
    let nodes = Cell::new(0);
    let v = Seed(root, &nodes).deserialize(&mut de).map_err(|e| {
        if e.to_string().contains(super::detect::TOO_MANY) {
            CoreError::ImportTooLarge
        } else {
            CoreError::ImportFormat(None)
        }
    })?;
    de.end().map_err(|_| CoreError::ImportFormat(None))?;
    Ok(v)
}
