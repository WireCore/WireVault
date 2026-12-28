use serde_json::{Value, json};
use wirevault_core::CoreError;
use wirevault_core::crypto::vault::{
    MAX_SEALED_VAULT_FOLDERS, open_vault_folders, open_vault_name, seal_vault_folders,
    seal_vault_name,
};
use wirevault_core::item::{
    DataRecord, Field, Item, MatchMode, Section, Target, TemplateDef, change_type,
    data_record_to_json, missing_required, new_item, new_item_from_template, parse,
    parse_data_record, parse_vault_folders, reconcile, to_json, validate_template,
    vault_folders_to_json,
};

fn router() -> Value {
    json!({
        "kind": "template",
        "name": "Router",
        "icon": "server",
        "version": 3,
        "sections": [{
            "id": "main",
            "label": null,
            "fields": [{
                "id": "f1",
                "type": "text",
                "label": "Host",
                "role": null,
                "required": true,
                "default": null,
                "options": null
            }]
        }]
    })
}

fn tpl(v: Value) -> TemplateDef {
    match parse_data_record(v.to_string().as_bytes()).unwrap() {
        DataRecord::Template(t) => t,
        other => panic!("not a template: {other:?}"),
    }
}

/// A valid template field; `extra` overrides keys.
fn fdef(id: &str, ty: &str, label: &str, extra: Value) -> Value {
    let mut f = json!({"id": id, "type": ty, "label": label, "role": null,
        "required": false, "default": null, "options": null});
    for (k, v) in extra.as_object().unwrap() {
        f[k] = v.clone();
    }
    f
}

fn with_fields(version: u32, fields: Vec<Value>) -> Value {
    let mut t = router();
    t["version"] = json!(version);
    t["sections"][0]["fields"] = json!(fields);
    t
}

fn field<'a>(i: &'a Item, id: &str) -> &'a wirevault_core::item::Field {
    i.sections
        .iter()
        .flat_map(|s| &s.fields)
        .find(|f| f.id == id)
        .unwrap_or_else(|| panic!("no field {id}"))
}

fn ids(i: &Item, section: &str) -> Vec<String> {
    i.sections
        .iter()
        .find(|s| s.id == section)
        .unwrap()
        .fields
        .iter()
        .map(|f| f.id.clone())
        .collect()
}

/// Asserts that the item is storable.
fn valid(i: &Item) {
    assert_eq!(parse(&to_json(i).unwrap()).unwrap(), *i);
}

#[test]
fn template_record_roundtrip() {
    let mut v = router();
    v["later"] = json!({"x": 1});
    v["sections"][0]["later"] = json!(true);
    v["sections"][0]["fields"][0]["later"] = json!("y");
    let r = parse_data_record(v.to_string().as_bytes()).unwrap();
    let back: Value = serde_json::from_slice(&data_record_to_json(&r).unwrap()).unwrap();
    assert_eq!(back, v);

    let c = json!({"kind": "collection", "name": "Kunde Müller", "later": 2});
    let r = parse_data_record(c.to_string().as_bytes()).unwrap();
    assert!(matches!(&r, DataRecord::Collection(c) if c.name == "Kunde Müller"));
    let back: Value = serde_json::from_slice(&data_record_to_json(&r).unwrap()).unwrap();
    assert_eq!(back, c);
}

#[test]
fn collection_parent() {
    let stored = |json: &str| {
        let r = parse_data_record(json.as_bytes())?;
        data_record_to_json(&r).map(|b| String::from_utf8(b).unwrap())
    };
    // Without a parent the JSON stays what earlier clients wrote.
    let plain = r#"{"kind":"collection","name":"Kunde"}"#;
    assert_eq!(stored(plain).unwrap(), plain);
    let nested = r#"{"kind":"collection","name":"Kunde","parentId":"c1"}"#;
    assert_eq!(stored(nested).unwrap(), nested);
    let r = parse_data_record(nested.as_bytes()).unwrap();
    assert!(matches!(r, DataRecord::Collection(c) if c.parent_id.as_deref() == Some("c1")));

    let with = |id: &str| json!({"kind": "collection", "name": "x", "parentId": id}).to_string();
    assert!(stored(&with(&"ü".repeat(64))).is_ok());
    for id in ["", &"x".repeat(65)] {
        assert_eq!(stored(&with(id)).unwrap_err(), CoreError::ItemInvalid);
    }
}

fn folder(id: &str, parent: Option<&str>, name: &str) -> Value {
    json!({"id": id, "parentId": parent, "name": name})
}

/// The tree as it is written after reading `folders`.
fn stored_tree(folders: Vec<Value>) -> Result<Value, CoreError> {
    let tree = parse_vault_folders(json!({ "folders": folders }).to_string().as_bytes())?;
    Ok(serde_json::from_slice(&vault_folders_to_json(&tree)?).unwrap())
}

#[test]
fn vault_folders_roundtrip() {
    let json = r#"{"folders":[{"id":"a","parentId":null,"name":"Netzwerk"},{"id":"b","parentId":"a","name":"Büro","color":"red"}],"later":{"x":1}}"#;
    let tree = parse_vault_folders(json.as_bytes()).unwrap();
    assert_eq!(tree.folders[1].parent_id.as_deref(), Some("a"));
    // Byte for byte, unknown keys of the tree and of a folder included.
    assert_eq!(
        String::from_utf8(vault_folders_to_json(&tree).unwrap()).unwrap(),
        json
    );
}

#[test]
fn vault_folders_limits() {
    let many = |n: usize| {
        (0..n)
            .map(|i| folder(&format!("f{i}"), None, "x"))
            .collect()
    };
    let ok = [
        vec![],
        many(1000),
        vec![folder(&"i".repeat(64), None, &"ü".repeat(200))],
        // A missing parent or a circle must not lock the tree.
        vec![folder("a", Some("gone"), "x")],
        vec![folder("a", Some("b"), "x"), folder("b", Some("a"), "y")],
    ];
    for folders in ok {
        assert_eq!(
            stored_tree(folders.clone()).unwrap(),
            json!({ "folders": folders })
        );
    }
    let bad = [
        many(1001),
        vec![folder("a", None, "")],
        vec![folder("a", None, &"x".repeat(201))],
        vec![folder("a", None, "x"), folder("a", None, "y")],
        vec![folder("", None, "x")],
        vec![folder(&"i".repeat(65), None, "x")],
        vec![folder("a", Some(""), "x")],
        vec![folder("a", Some(&"i".repeat(65)), "x")],
        vec![json!({"id": "a", "parentId": null})],
    ];
    for folders in bad {
        // Writing checks as reading does.
        if let Ok(tree) = serde_json::from_value(json!({ "folders": folders })) {
            assert_eq!(
                vault_folders_to_json(&tree).unwrap_err(),
                CoreError::ItemInvalid
            );
        }
        assert_eq!(stored_tree(folders).unwrap_err(), CoreError::ItemInvalid);
    }
    for json in ["", "[]", "{}", r#"{"folders":null}"#] {
        assert_eq!(
            parse_vault_folders(json.as_bytes()).unwrap_err(),
            CoreError::ItemInvalid
        );
    }
}

#[test]
fn vault_folders_are_bound_to_vault_version_and_purpose() {
    let k = [7; 32];
    let tree = br#"{"folders":[]}"#;
    let sealed = seal_vault_folders(&k, tree, "v1", 3).unwrap();
    assert_eq!(
        open_vault_folders(&k, &sealed, "v1", 3).unwrap().as_slice(),
        tree
    );
    let name = seal_vault_name(&k, tree, "v1", 3).unwrap();
    for r in [
        open_vault_folders(&k, &sealed, "v2", 3),
        open_vault_folders(&k, &sealed, "v1", 2),
        open_vault_folders(&k, &name, "v1", 3),
        open_vault_name(&k, &sealed, "v1", 3),
    ] {
        assert_eq!(r.unwrap_err(), CoreError::Decrypt);
    }
}

#[test]
fn sealed_vault_folders_fit_the_limit() {
    let k = [7; 32];
    // `wv1.xc20p.<32>.` and base64 of the text with a 16 byte tag.
    let fits = (MAX_SEALED_VAULT_FOLDERS - 43) / 4 * 3 - 16;
    let sealed = seal_vault_folders(&k, &vec![b'x'; fits], "v1", 1).unwrap();
    assert!(sealed.len() <= 384 * 1024 && sealed.len() > 384 * 1024 - 4);
    assert!(open_vault_folders(&k, &sealed, "v1", 1).is_ok());
    assert_eq!(
        seal_vault_folders(&k, &vec![b'x'; fits + 1], "v1", 1).unwrap_err(),
        CoreError::ItemTooLarge
    );
    assert_eq!(
        open_vault_folders(&k, &"x".repeat(MAX_SEALED_VAULT_FOLDERS + 1), "v1", 1).unwrap_err(),
        CoreError::ItemTooLarge
    );
}

#[test]
fn template_limits() {
    let f = |i: usize| fdef(&format!("f{i}"), "text", "L", json!({}));
    let section = |i: usize| json!({"id": format!("s{i}"), "label": null, "fields": []});
    let mut cases: Vec<Value> = Vec::new();

    let mut t = router();
    t["sections"] = json!((0..21).map(section).collect::<Vec<_>>());
    cases.push(t);
    cases.push(with_fields(1, (0..101).map(f).collect()));
    cases.push(with_fields(
        1,
        vec![fdef("a", "text", &"x".repeat(201), json!({}))],
    ));
    let mut t = router();
    t["icon"] = json!("Server!");
    cases.push(t);
    cases.push(with_fields(
        1,
        vec![fdef("a", "text", "L", json!({"role": "password"}))],
    ));
    cases.push(with_fields(
        1,
        vec![fdef("a", "sshKey", "L", json!({"default": "k"}))],
    ));
    cases.push(with_fields(1, vec![fdef("a", "select", "L", json!({}))]));
    cases.push(with_fields(
        1,
        vec![fdef(
            "a",
            "select",
            "L",
            json!({"options": ["x", "y"], "default": "z"}),
        )],
    ));
    cases.push(with_fields(
        1,
        vec![
            fdef("a", "text", "L", json!({})),
            fdef("a", "url", "M", json!({})),
        ],
    ));
    cases.push(with_fields(1, vec![fdef("a", "passkey", "L", json!({}))]));
    let mut t = router();
    t["kind"] = json!("passkey");
    cases.push(t);

    for (n, c) in cases.iter().enumerate() {
        assert_eq!(
            parse_data_record(c.to_string().as_bytes()).unwrap_err(),
            CoreError::ItemInvalid,
            "case {n}"
        );
    }
    // More than 192 KiB: too large, not invalid.
    let big = with_fields(
        1,
        (0..100)
            .map(|i| {
                fdef(
                    &format!("f{i}"),
                    "text",
                    "L",
                    json!({"default": "x".repeat(2000)}),
                )
            })
            .collect(),
    );
    assert_eq!(
        parse_data_record(big.to_string().as_bytes()).unwrap_err(),
        CoreError::ItemTooLarge
    );
    // A default over the value limit would make every new item too large:
    // refused when the template is stored, and by `validate_template`.
    let long = with_fields(
        1,
        vec![fdef(
            "a",
            "text",
            "L",
            json!({"default": "x".repeat(65_537)}),
        )],
    );
    assert_eq!(
        parse_data_record(long.to_string().as_bytes()).unwrap_err(),
        CoreError::ItemTooLarge
    );
    let mut t = tpl(router());
    t.sections[0].fields[0].default = Some(json!("x".repeat(65_537)));
    assert_eq!(validate_template(&t), Err(CoreError::ItemTooLarge));
    assert_eq!(
        data_record_to_json(&DataRecord::Template(t)).unwrap_err(),
        CoreError::ItemTooLarge
    );
    let mut t = tpl(router());
    t.name = String::new();
    assert_eq!(validate_template(&t), Err(CoreError::ItemInvalid));
    // Exactly at the value limit is fine.
    let at = with_fields(
        1,
        vec![fdef(
            "a",
            "text",
            "L",
            json!({"default": "x".repeat(65_536)}),
        )],
    );
    parse_data_record(at.to_string().as_bytes()).unwrap();
    // The same limits hold on the way out.
    let mut t = tpl(router());
    t.name = String::new();
    assert_eq!(
        data_record_to_json(&DataRecord::Template(t)).unwrap_err(),
        CoreError::ItemInvalid
    );
    // Exactly at the limits is fine.
    let mut t = with_fields(1, (0..100).map(f).collect());
    t["sections"][0]["fields"][0]["label"] = json!("x".repeat(200));
    t["sections"][0]["fields"][1] = fdef(
        "f1",
        "select",
        "L",
        json!({"options": ["x", "y"], "default": "y"}),
    );
    t["sections"][0]["fields"][2] = fdef("f2", "boolean", "L", json!({"default": true}));
    t["sections"][0]["fields"][3] = fdef("f3", "email", "L", json!({"role": "username"}));
    parse_data_record(t.to_string().as_bytes()).unwrap();
}

#[test]
fn new_item_from_template_uses_ids_labels_defaults() {
    let t = tpl(with_fields(
        3,
        vec![
            fdef("f1", "text", "Host", json!({"default": "192.168.0.1"})),
            fdef("f2", "concealed", "Kennwort", json!({"role": "password"})),
            fdef(
                "f3",
                "select",
                "Modus",
                json!({"options": ["ap", "mesh"], "default": "mesh"}),
            ),
            fdef("f4", "boolean", "Aktiv", json!({})),
            fdef("f5", "address", "Standort", json!({})),
        ],
    ));
    let i = new_item_from_template("0193", &t);
    assert_eq!(i.r#type, "t:0193");
    assert_eq!(i.template_version, 3);
    assert_eq!(ids(&i, "main"), ["f1", "f2", "f3", "f4", "f5"]);
    let f1 = field(&i, "f1");
    assert_eq!(f1.label.as_deref(), Some("Host"));
    assert_eq!(f1.value, Some(json!("192.168.0.1")));
    let f2 = field(&i, "f2");
    assert_eq!(f2.role.as_deref(), Some("password"));
    assert_eq!(f2.value, Some(json!("")));
    let f3 = field(&i, "f3");
    assert_eq!(f3.options, Some(vec!["ap".to_string(), "mesh".to_string()]));
    assert_eq!(f3.value, Some(json!("mesh")));
    assert_eq!(field(&i, "f4").value, Some(json!(false)));
    assert_eq!(field(&i, "f5").value.as_ref().unwrap()["city"], json!(""));
    valid(&i);
}

#[test]
fn reconcile_adds_new_fields_empty_or_default() {
    let v1 = tpl(with_fields(
        1,
        vec![
            fdef("a", "text", "A", json!({})),
            fdef("c", "text", "C", json!({})),
        ],
    ));
    let mut item = new_item_from_template("t1", &v1);
    item.sections[0].fields[0].value = Some(json!("kept"));
    let mut v2 = with_fields(
        2,
        vec![
            fdef("a", "text", "A", json!({})),
            fdef("b", "text", "B", json!({"default": "dflt"})),
            fdef("c", "text", "C", json!({})),
            fdef("d", "url", "D", json!({})),
        ],
    );
    v2["sections"].as_array_mut().unwrap().push(
        json!({"id": "net", "label": "Netz", "fields": [fdef("e", "number", "E", json!({}))]}),
    );
    let r = reconcile(&item, &tpl(v2));
    assert_eq!(r.template_version, 2);
    assert_eq!(ids(&r, "main"), ["a", "b", "c", "d"]);
    assert_eq!(field(&r, "a").value, Some(json!("kept")));
    assert_eq!(field(&r, "b").value, Some(json!("dflt")));
    assert_eq!(field(&r, "d").value, Some(json!("")));
    assert_eq!(r.sections[1].id, "net");
    assert_eq!(r.sections[1].label.as_deref(), Some("Netz"));
    assert_eq!(ids(&r, "net"), ["e"]);
    valid(&r);

    // A built-in item is no custom type: unchanged.
    let login = new_item("login").unwrap();
    assert_eq!(reconcile(&login, &v1), login);
}

#[test]
fn reconcile_keeps_removed_fields_as_own_fields() {
    let v1 = tpl(with_fields(
        1,
        vec![
            fdef("a", "text", "A", json!({})),
            fdef("b", "text", "B", json!({})),
        ],
    ));
    let mut item = new_item_from_template("t1", &v1);
    item.sections[0].fields[1].value = Some(json!("still here"));
    let v2 = tpl(with_fields(2, vec![fdef("a", "text", "A", json!({}))]));
    let r = reconcile(&item, &v2);
    assert_eq!(ids(&r, "main"), ["a", "b"]);
    assert_eq!(field(&r, "b").value, Some(json!("still here")));
    assert_eq!(field(&r, "b").label.as_deref(), Some("B"));
}

#[test]
fn reconcile_keeps_field_whose_type_changed() {
    let v1 = tpl(with_fields(1, vec![fdef("a", "text", "A", json!({}))]));
    let mut item = new_item_from_template("t1", &v1);
    item.sections[0].fields[0].value = Some(json!("text value"));
    let v2 = tpl(with_fields(2, vec![fdef("a", "boolean", "Neu", json!({}))]));
    let r = reconcile(&item, &v2);
    let a = field(&r, "a");
    assert_eq!(a.r#type, "text");
    assert_eq!(a.label.as_deref(), Some("A"));
    assert_eq!(a.value, Some(json!("text value")));
    assert_eq!(ids(&r, "main"), ["a"]);
    valid(&r);
}

#[test]
fn reconcile_updates_labels_and_options() {
    let v1 = tpl(with_fields(
        1,
        vec![
            fdef("a", "text", "Alt", json!({})),
            fdef("s", "select", "Modus", json!({"options": ["x"]})),
        ],
    ));
    let mut item = new_item_from_template("t1", &v1);
    item.sections[0].fields[1].value = Some(json!("x"));
    let v2 = tpl(with_fields(
        2,
        vec![
            fdef("a", "text", "Neu", json!({})),
            fdef("s", "select", "Betrieb", json!({"options": ["x", "y"]})),
        ],
    ));
    let r = reconcile(&item, &v2);
    assert_eq!(field(&r, "a").label.as_deref(), Some("Neu"));
    let s = field(&r, "s");
    assert_eq!(s.label.as_deref(), Some("Betrieb"));
    assert_eq!(s.options, Some(vec!["x".to_string(), "y".to_string()]));
    assert_eq!(s.value, Some(json!("x")));
}

#[test]
fn change_type_maps_by_id_role_label_and_keeps_rest_in_other() {
    let mut login = new_item("login").unwrap();
    login.title = "Router".into();
    login.extra.insert("later".into(), json!(1));
    let set = |i: &mut Item, id: &str, v: &str| {
        i.sections[0]
            .fields
            .iter_mut()
            .find(|f| f.id == id)
            .unwrap()
            .value = Some(json!(v));
    };
    set(&mut login, "username", "admin");
    set(&mut login, "password", "geheim");
    set(&mut login, "url", "https://router");
    set(&mut login, "totp", "JBSWY3DPEHPK3PXP");
    set(&mut login, "notes", "n");
    let t = tpl(with_fields(
        1,
        vec![
            fdef("b", "text", "Benutzer", json!({"role": "username"})),
            fdef("k", "concealed", "Kennwort", json!({"role": "password"})),
            fdef("notes", "multiline", "Notizen", json!({})),
            fdef("x", "text", "URL", json!({})),
        ],
    ));
    let r = change_type(&login, Target::Custom { id: "t9", def: &t }).unwrap();
    assert_eq!(r.r#type, "t:t9");
    assert_eq!(r.title, "Router");
    assert_eq!(r.extra["later"], json!(1));
    assert_eq!(field(&r, "b").value, Some(json!("admin")));
    assert_eq!(field(&r, "k").value, Some(json!("geheim")));
    // By id: notes.
    assert_eq!(field(&r, "notes").value, Some(json!("n")));
    // The url field is of type url, `x` of type text: no match by label.
    assert_eq!(field(&r, "x").value, Some(json!("")));
    assert_eq!(ids(&r, "other"), ["url", "totp"]);
    let other = r.sections.iter().find(|s| s.id == "other").unwrap();
    assert_eq!(other.label, None);
    assert_eq!(field(&r, "url").value, Some(json!("https://router")));
    assert_eq!(field(&r, "url").label.as_deref(), Some("url"));
    assert_eq!(field(&r, "totp").r#type, "totp");
    valid(&r);

    // Back to a built-in type: matched by role, the label of a built-in
    // field is its id ("url" matches the own field labelled "URL").
    let mut custom = r.clone();
    custom.sections[0].fields[3].r#type = "url".into();
    custom.sections[0].fields[3].value = Some(json!("https://x"));
    custom.sections.retain(|s| s.id != "other");
    let back = change_type(&custom, Target::Builtin("login")).unwrap();
    assert_eq!(back.r#type, "login");
    assert_eq!(field(&back, "username").value, Some(json!("admin")));
    assert_eq!(field(&back, "password").value, Some(json!("geheim")));
    assert_eq!(field(&back, "url").value, Some(json!("https://x")));
    assert_eq!(field(&back, "notes").value, Some(json!("n")));
    assert!(back.sections.iter().all(|s| s.id != "other"));
    valid(&back);
}

#[test]
fn change_type_renames_colliding_ids_in_other() {
    // Source fields whose ids the target already uses get `-2`, `-3` ….
    let mut src = new_item("login").unwrap();
    for f in &mut src.sections[0].fields {
        f.value = Some(json!("x"));
    }
    let t = tpl(with_fields(
        1,
        vec![
            fdef("url", "text", "Not a url", json!({})),
            fdef("url-2", "text", "T", json!({})),
        ],
    ));
    let r = change_type(&src, Target::Custom { id: "t", def: &t }).unwrap();
    // url (type url) does not match url (type text); nothing else matches.
    assert_eq!(
        ids(&r, "other"),
        ["username", "password", "url-3", "totp", "notes"]
    );
    valid(&r);
}

#[test]
fn missing_required_lists_empty_required_fields() {
    let t = tpl(with_fields(
        1,
        vec![
            fdef("a", "text", "A", json!({"required": true})),
            fdef("b", "text", "B", json!({"required": true})),
            fdef("c", "boolean", "C", json!({"required": true})),
            fdef("d", "text", "D", json!({})),
            fdef("e", "url", "E", json!({"required": true})),
        ],
    ));
    let mut i = new_item_from_template("t", &t);
    i.sections[0].fields[1].value = Some(json!("set"));
    i.sections[0].fields.retain(|f| f.id != "e");
    assert_eq!(missing_required(&i, &t), ["a", "e"]);
}

#[test]
fn missing_required_treats_blank_address_and_ssh_key_as_empty() {
    let t = tpl(with_fields(
        1,
        vec![
            fdef("addr", "address", "A", json!({"required": true})),
            fdef("key", "sshKey", "K", json!({"required": true})),
        ],
    ));
    let mut i = new_item_from_template("t", &t);
    assert_eq!(missing_required(&i, &t), ["addr", "key"]);
    i.sections[0].fields[0].value.as_mut().unwrap()["city"] = json!("Köln");
    i.sections[0].fields[1].value.as_mut().unwrap()["publicKey"] = json!("ssh-ed25519 AAAA");
    assert!(missing_required(&i, &t).is_empty());
    // Only the public key decides for an SSH key.
    i.sections[0].fields[1].value.as_mut().unwrap()["publicKey"] = json!("");
    i.sections[0].fields[1].value.as_mut().unwrap()["comment"] = json!("c");
    assert_eq!(missing_required(&i, &t), ["key"]);
}

#[test]
fn change_type_to_an_unknown_builtin_type_is_an_error() {
    let item = new_item("login").unwrap();
    assert_eq!(
        change_type(&item, Target::Builtin("nope")).unwrap_err(),
        CoreError::ItemInvalid
    );
}

#[test]
fn change_type_keeps_unknown_keys_and_match_of_matched_fields() {
    let mut login = new_item("login").unwrap();
    let url = login.sections[0]
        .fields
        .iter_mut()
        .find(|f| f.id == "url")
        .unwrap();
    url.value = Some(json!("https://portal\\.example/.*"));
    url.r#match = Some(MatchMode::Regex);
    url.extra.insert("later".into(), json!({"x": 1}));
    let t = tpl(with_fields(1, vec![fdef("u", "url", "URL", json!({}))]));
    // Matched by label: the extra keys and the mode come along.
    let r = change_type(&login, Target::Custom { id: "t", def: &t }).unwrap();
    assert_eq!(field(&r, "u").r#match, Some(MatchMode::Regex));
    assert_eq!(field(&r, "u").extra["later"], json!({"x": 1}));
    valid(&r);
    // And into a built-in type, by id.
    let back = change_type(&login, Target::Builtin("apiCredential")).unwrap();
    assert_eq!(field(&back, "url").r#match, Some(MatchMode::Regex));
    assert_eq!(field(&back, "url").extra["later"], json!({"x": 1}));
}

#[test]
fn change_type_leaves_blank_fields_behind() {
    // Nothing entered yet: the item is a blank one of the new type.
    const TYPES: [&str; 12] = [
        "login",
        "note",
        "card",
        "identity",
        "sshKey",
        "apiCredential",
        "server",
        "database",
        "wifi",
        "license",
        "certificate",
        "kubeconfig",
    ];
    for from in TYPES {
        for to in TYPES {
            let r = change_type(&new_item(from).unwrap(), Target::Builtin(to)).unwrap();
            assert_eq!(r, new_item(to).unwrap(), "{from} -> {to}");
        }
    }
}

#[test]
fn change_type_vectors() {
    let v: Value = serde_json::from_str(include_str!("vectors/item-change-type.json")).unwrap();
    for c in v["change_type"].as_array().unwrap() {
        let item: Item = serde_json::from_value(c["item"].clone()).unwrap();
        let target = Target::Builtin(c["target"].as_str().unwrap());
        let r = change_type(&item, target).unwrap();
        let (got, want) = (serde_json::to_value(&r).unwrap(), &c["expect"]);
        assert_eq!(got["title"], want["title"]);
        assert_eq!(got["later"], want["later"]);
        for (id, keys) in want["fields"].as_object().unwrap() {
            let f = serde_json::to_value(field(&r, id)).unwrap();
            for (key, value) in keys.as_object().unwrap() {
                assert_eq!(&f[key], value, "{id}.{key}");
            }
        }
        if let Some(other) = want.get("other") {
            assert_eq!(&json!(ids(&r, "other")), other);
        }
        valid(&r);
    }
}

#[test]
fn change_type_matches_only_fields_of_the_same_type() {
    // Same id, same label (the built-in label is its id), another type: no match.
    let mut login = new_item("login").unwrap();
    login.sections[0].fields[2].value = Some(json!("https://x.example"));
    let t = tpl(with_fields(
        1,
        vec![
            fdef("url", "text", "Not a url", json!({})),
            fdef("w", "text", "URL", json!({})),
        ],
    ));
    let r = change_type(&login, Target::Custom { id: "t", def: &t }).unwrap();
    assert_eq!(field(&r, "url").value, Some(json!("")));
    assert_eq!(field(&r, "w").value, Some(json!("")));
    assert_eq!(field(&r, "url-2").value, Some(json!("https://x.example")));
}

#[test]
fn change_type_renames_the_other_section_when_the_target_has_one() {
    let mut src = new_item("login").unwrap();
    src.sections[0].fields[0].value = Some(json!("ci"));
    let mut v = with_fields(1, vec![fdef("a", "text", "A", json!({}))]);
    v["sections"][0]["id"] = json!("other");
    let r = change_type(
        &src,
        Target::Custom {
            id: "t",
            def: &tpl(v),
        },
    )
    .unwrap();
    assert_eq!(r.sections[0].id, "other");
    assert_eq!(r.sections[1].id, "other-2");
    valid(&r);
}

#[test]
fn missing_required_skips_fields_reconcile_could_not_add() {
    let v1 = tpl(with_fields(1, vec![fdef("a", "text", "A", json!({}))]));
    let mut item = new_item_from_template("t", &v1);
    // The item has a section `s` and a field `f`; the new template wants a
    // field `s` (id taken by the section) and a section `f` (taken by a field).
    item.sections.push(Section {
        id: "s".into(),
        label: None,
        fields: vec![],
        extra: Default::default(),
    });
    let extra_field = Field {
        id: "f".into(),
        ..item.sections[0].fields[0].clone()
    };
    item.sections[0].fields.push(extra_field);
    let mut v2 = with_fields(
        2,
        vec![
            fdef("a", "text", "A", json!({})),
            fdef("s", "text", "S", json!({"required": true})),
            fdef("n", "text", "N", json!({"required": true})),
        ],
    );
    v2["sections"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id": "f", "label": null,
        "fields": [fdef("m", "text", "M", json!({"required": true}))]}));
    let v2 = tpl(v2);
    let r = reconcile(&item, &v2);
    valid(&r);
    assert!(
        r.sections
            .iter()
            .flat_map(|s| &s.fields)
            .all(|f| f.id != "s" && f.id != "m")
    );
    assert_eq!(missing_required(&r, &v2), ["n"]);
}
