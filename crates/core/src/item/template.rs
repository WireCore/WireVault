//! Built-in templates (templateVersion 1). IDs, types and roles are a contract:
//! clients translate labels via `templates.<type>.fields.<id>`.

use super::{Field, Item, Section};
use crate::CoreError;
use serde::Serialize;
use serde_json::{Map, Value, json};

#[derive(Debug, Serialize)]
pub struct Template {
    pub r#type: &'static str,
    pub version: u32,
    pub sections: &'static [TemplateSection],
}

#[derive(Debug, Serialize)]
pub struct TemplateSection {
    pub id: &'static str,
    pub fields: &'static [TemplateField],
}

#[derive(Debug, Serialize)]
pub struct TemplateField {
    pub id: &'static str,
    pub r#type: &'static str,
    pub role: Option<&'static str>,
}

const fn f(id: &'static str, r#type: &'static str) -> TemplateField {
    TemplateField {
        id,
        r#type,
        role: None,
    }
}

const fn main(fields: &'static [TemplateField]) -> TemplateSection {
    TemplateSection { id: "main", fields }
}

const NOTES: TemplateField = f("notes", "multiline");
const USERNAME: TemplateField = TemplateField {
    role: Some("username"),
    ..f("username", "text")
};
const PASSWORD: TemplateField = TemplateField {
    role: Some("password"),
    ..f("password", "concealed")
};

static TEMPLATES: [Template; 12] = [
    Template {
        r#type: "login",
        version: 1,
        sections: &[main(&[
            TemplateField {
                role: Some("username"),
                ..f("username", "text")
            },
            TemplateField {
                role: Some("password"),
                ..f("password", "concealed")
            },
            f("url", "url"),
            f("totp", "totp"),
            NOTES,
        ])],
    },
    Template {
        r#type: "note",
        version: 1,
        sections: &[main(&[NOTES])],
    },
    Template {
        r#type: "card",
        version: 1,
        sections: &[main(&[
            f("cardholder", "text"),
            f("number", "concealed"),
            f("expiry", "monthYear"),
            f("cvv", "concealed"),
            f("pin", "concealed"),
            NOTES,
        ])],
    },
    Template {
        r#type: "identity",
        version: 1,
        sections: &[main(&[
            f("firstName", "text"),
            f("lastName", "text"),
            f("email", "email"),
            f("phone", "phone"),
            f("address", "address"),
            f("birthDate", "date"),
            f("company", "text"),
            NOTES,
        ])],
    },
    Template {
        r#type: "sshKey",
        version: 1,
        sections: &[main(&[f("key", "sshKey"), NOTES])],
    },
    Template {
        r#type: "apiCredential",
        version: 1,
        sections: &[
            main(&[
                f("token", "concealed"),
                f("username", "text"),
                f("url", "url"),
                f("expires", "date"),
                NOTES,
            ]),
            TemplateSection {
                id: "env",
                fields: &[],
            },
        ],
    },
    Template {
        r#type: "server",
        version: 1,
        sections: &[main(&[
            f("host", "text"),
            f("port", "number"),
            USERNAME,
            PASSWORD,
            f("sshKeyRef", "reference"),
            // A plain reference for WireTerm, never resolved by the core.
            f("wireTermProfile", "text"),
            NOTES,
        ])],
    },
    Template {
        r#type: "database",
        version: 1,
        sections: &[main(&[
            f("dbType", "text"),
            f("host", "text"),
            f("port", "number"),
            f("database", "text"),
            USERNAME,
            PASSWORD,
            f("connectionUrl", "concealed"),
            NOTES,
        ])],
    },
    Template {
        r#type: "wifi",
        version: 1,
        // `security`: WPA, WEP or nopass (the QR payload's `T`).
        sections: &[main(&[
            f("ssid", "text"),
            PASSWORD,
            f("security", "text"),
            NOTES,
        ])],
    },
    Template {
        r#type: "license",
        version: 1,
        sections: &[main(&[
            f("product", "text"),
            f("licenseKey", "concealed"),
            f("licensedTo", "text"),
            f("validUntil", "date"),
            NOTES,
        ])],
    },
    Template {
        r#type: "certificate",
        version: 1,
        sections: &[main(&[
            f("certificate", "multiline"),
            f("privateKey", "concealed"),
            f("chain", "multiline"),
            f("validUntil", "date"),
            NOTES,
        ])],
    },
    Template {
        r#type: "kubeconfig",
        version: 1,
        sections: &[main(&[
            f("context", "text"),
            f("kubeconfig", "concealed"),
            NOTES,
        ])],
    },
];

pub fn templates() -> &'static [Template] {
    &TEMPLATES
}

pub(super) fn empty_value(field_type: &str) -> Value {
    match field_type {
        "boolean" => json!(false),
        "address" => json!({"street":"","city":"","postalCode":"","region":"","country":""}),
        "sshKey" => {
            json!({"privateKey":null,"publicKey":"","fingerprint":"","keyType":"","comment":""})
        }
        _ => json!(""),
    }
}

/// A new item with empty values, following the template of `item_type`.
pub fn new_item(item_type: &str) -> Result<Item, CoreError> {
    let t = TEMPLATES
        .iter()
        .find(|t| t.r#type == item_type)
        .ok_or(CoreError::ItemInvalid)?;
    Ok(Item {
        r#type: t.r#type.into(),
        template_version: t.version,
        title: String::new(),
        extra: Map::new(),
        sections: t
            .sections
            .iter()
            .map(|s| Section {
                id: s.id.into(),
                label: None,
                extra: Map::new(),
                fields: s
                    .fields
                    .iter()
                    .map(|tf| Field {
                        id: tf.id.into(),
                        r#type: tf.r#type.into(),
                        role: tf.role.map(Into::into),
                        label: None,
                        value: Some(empty_value(tf.r#type)),
                        options: None,
                        r#match: None,
                        extra: Map::new(),
                    })
                    .collect(),
            })
            .collect(),
    })
}
