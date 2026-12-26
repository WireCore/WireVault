use serde_json::{Value, json};
use wirevault_core::CoreError;
use wirevault_core::item::{
    Field, Item, MatchMode, Section, merge, new_item, parse, templates, to_json,
};

fn item(fields: Vec<Field>) -> Item {
    Item {
        r#type: "login".into(),
        template_version: 1,
        title: "t".into(),
        extra: Default::default(),
        sections: vec![Section {
            id: "main".into(),
            label: None,
            extra: Default::default(),
            fields,
        }],
    }
}

fn text(id: &str, v: &str) -> Field {
    Field {
        id: id.into(),
        r#type: "text".into(),
        role: None,
        label: None,
        value: Some(json!(v)),
        options: None,
        r#match: None,
        extra: Default::default(),
    }
}

fn doc(fields: Value) -> Vec<u8> {
    json!({"type":"login","templateVersion":1,"title":"x",
        "sections":[{"id":"main","label":null,"fields":fields}]})
    .to_string()
    .into_bytes()
}

/// Merges and asserts the result is a valid, storable item.
fn merged(base: &Item, mine: &Item, theirs: &Item) -> wirevault_core::item::MergeResult {
    let r = merge(base, mine, theirs);
    assert_eq!(parse(&to_json(&r.item).unwrap()).unwrap(), r.item);
    r
}

fn two_sections(main: Vec<Field>, other: Vec<Field>) -> Item {
    let mut i = item(main);
    i.sections.push(Section {
        id: "other".into(),
        label: None,
        extra: Default::default(),
        fields: other,
    });
    i
}

fn ids(i: &Item) -> Vec<&str> {
    i.sections[0].fields.iter().map(|f| f.id.as_str()).collect()
}

fn val<'a>(i: &'a Item, id: &str) -> &'a Value {
    i.sections[0]
        .fields
        .iter()
        .find(|f| f.id == id)
        .unwrap()
        .value
        .as_ref()
        .unwrap()
}

#[test]
fn every_template_creates_a_valid_item() {
    assert_eq!(templates().len(), 12);
    for t in templates() {
        let i = new_item(t.r#type).unwrap();
        assert_eq!(i.template_version, t.version);
        let bytes = to_json(&i).unwrap();
        assert_eq!(parse(&bytes).unwrap(), i, "{}", t.r#type);
    }
    assert_eq!(new_item("nope"), Err(CoreError::ItemInvalid));
}

#[test]
fn login_template_has_documented_field_ids_and_roles() {
    let i = new_item("login").unwrap();
    let got: Vec<_> = i.sections[0]
        .fields
        .iter()
        .map(|f| (f.id.as_str(), f.r#type.as_str(), f.role.as_deref()))
        .collect();
    assert_eq!(
        got,
        [
            ("username", "text", Some("username")),
            ("password", "concealed", Some("password")),
            ("url", "url", None),
            ("totp", "totp", None),
            ("notes", "multiline", None),
        ]
    );
    let api = new_item("apiCredential").unwrap();
    assert_eq!(api.sections[1].id, "env");
    assert!(api.sections[1].fields.is_empty());
}

#[test]
fn unknown_field_type_and_unknown_keys_survive_parse_and_to_json() {
    let input = doc(
        json!([{"id":"p","type":"futureType","role":null,"label":null,
        "value":{"cred":[1,2,3]},"x":1}]),
    );
    let out = to_json(&parse(&input).unwrap()).unwrap();
    let a: Value = serde_json::from_slice(&input).unwrap();
    let b: Value = serde_json::from_slice(&out).unwrap();
    assert_eq!(a, b);
}

#[test]
fn duplicate_field_ids_are_invalid() {
    let input = doc(json!([
        {"id":"a","type":"text","role":null,"label":null,"value":""},
        {"id":"a","type":"text","role":null,"label":null,"value":""}
    ]));
    assert_eq!(parse(&input), Err(CoreError::ItemInvalid));
}

#[test]
fn wrong_value_shape_is_invalid() {
    for (t, v) in [
        ("boolean", json!("yes")),
        ("date", json!("2026-13-01")),
        ("monthYear", json!("2026-1")),
        ("text", json!(5)),
        ("address", json!({"street":"s"})),
        ("sshKey", json!("k")),
    ] {
        let input = doc(json!([{"id":"a","type":t,"role":null,"label":null,"value":v}]));
        assert_eq!(parse(&input), Err(CoreError::ItemInvalid), "{t}");
    }
    let ok = doc(json!([{"id":"a","type":"date","role":null,"label":null,"value":"2024-02-29"}]));
    assert!(parse(&ok).is_ok());
}

/// The value forms of version 1 (docs/CLIENT.md): a valid value parses and
/// comes back unchanged, an invalid one is `ItemInvalid`.
#[test]
fn value_forms_v1_vectors() {
    let v: Value = serde_json::from_str(include_str!("vectors/item-fields-v1.json")).unwrap();
    let cases = v["cases"].as_array().unwrap();
    for c in cases {
        let t = c["type"].as_str().unwrap();
        let field = |value: &Value| {
            let mut f = json!({"id":"f","type":t,"role":null,"label":null,"value":value});
            if let Some(o) = c.get("options") {
                f["options"] = o.clone();
            }
            doc(json!([f]))
        };
        for value in c["valid"].as_array().unwrap() {
            let parsed = parse(&field(value)).unwrap_or_else(|e| panic!("{t} {value}: {e:?}"));
            let back: Value = serde_json::from_slice(&to_json(&parsed).unwrap()).unwrap();
            assert_eq!(&back["sections"][0]["fields"][0]["value"], value, "{t}");
        }
        for value in c["invalid"].as_array().unwrap() {
            assert_eq!(
                parse(&field(value)),
                Err(CoreError::ItemInvalid),
                "{t} {value}"
            );
        }
    }
    // A new template field type needs its case.
    for f in templates()
        .iter()
        .flat_map(|t| t.sections)
        .flat_map(|s| s.fields)
    {
        assert!(cases.iter().any(|c| c["type"] == f.r#type), "{}", f.r#type);
    }
}

#[test]
fn an_ssh_key_may_carry_a_certificate_string_and_nothing_else() {
    let key = |extra: Value| {
        let mut v =
            json!({"privateKey":null,"publicKey":"p","fingerprint":"f","keyType":"t","comment":""});
        v.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        doc(json!([{"id":"a","type":"sshKey","role":null,"label":null,"value":v}]))
    };
    assert!(parse(&key(json!({}))).is_ok());
    assert!(parse(&key(json!({"certificate": ""}))).is_ok());
    assert!(
        parse(&key(
            json!({"certificate": "ssh-ed25519-cert-v01@openssh.com AAAA"})
        ))
        .is_ok()
    );
    for bad in [
        json!({"certificate": 1}),
        json!({"certificate": null}),
        json!({"other": ""}),
        json!({"certificate": "", "other": ""}),
    ] {
        assert_eq!(
            parse(&key(bad.clone())),
            Err(CoreError::ItemInvalid),
            "{bad}"
        );
    }
}

#[test]
fn limits() {
    let many: Vec<Value> = (0..501)
        .map(|n| json!({"id":format!("f{n}"),"type":"text","role":null,"label":null,"value":""}))
        .collect();
    assert_eq!(parse(&doc(json!(many))), Err(CoreError::ItemInvalid));

    let long = |n: usize| {
        doc(json!([{"id":"a","type":"text","role":null,"label":null,"value":"a".repeat(n)}]))
    };
    assert!(parse(&long(65536)).is_ok());
    assert_eq!(parse(&long(65537)), Err(CoreError::ItemTooLarge));

    assert_eq!(parse(&long(200 * 1024)), Err(CoreError::ItemTooLarge));
    let big = item(
        (0..4)
            .map(|n| text(&format!("f{n}"), &"a".repeat(60000)))
            .collect(),
    );
    assert_eq!(to_json(&big), Err(CoreError::ItemTooLarge));
}

#[test]
fn long_title_is_too_large() {
    let mut i = item(vec![]);
    i.title = "t".repeat(1001);
    assert_eq!(to_json(&i), Err(CoreError::ItemTooLarge));
    i.title = "t".repeat(1000);
    assert!(to_json(&i).is_ok());
}

#[test]
fn one_mb_in_notes_is_too_large_via_to_json_and_parse() {
    let big = "n".repeat(1_000_000);
    let mut i = item(vec![text("notes", "")]);
    i.sections[0].fields[0].value = Some(json!(big));
    assert_eq!(to_json(&i), Err(CoreError::ItemTooLarge));
    let input =
        doc(json!([{"id":"notes","type":"multiline","role":null,"label":null,"value":big}]));
    assert_eq!(parse(&input), Err(CoreError::ItemTooLarge));
}

#[test]
fn merge_takes_one_sided_changes_from_both() {
    let base = item(vec![text("a", "1"), text("b", "1")]);
    let mut mine = base.clone();
    mine.sections[0].fields[0].value = Some(json!("mine"));
    let mut theirs = base.clone();
    theirs.sections[0].fields[1].value = Some(json!("theirs"));
    theirs.title = "new title".into();
    let r = merged(&base, &mine, &theirs);
    assert_eq!(val(&r.item, "a"), "mine");
    assert_eq!(val(&r.item, "b"), "theirs");
    assert_eq!(r.item.title, "new title");
    assert!(r.conflicts.is_empty());
}

#[test]
fn merge_same_field_changed_on_both_sides_prefers_mine_and_reports_conflict() {
    let base = item(vec![text("a", "1")]);
    let mut mine = base.clone();
    mine.sections[0].fields[0].value = Some(json!("mine"));
    let mut theirs = base.clone();
    theirs.sections[0].fields[0].value = Some(json!("theirs"));
    let r = merged(&base, &mine, &theirs);
    assert_eq!(val(&r.item, "a"), "mine");
    assert_eq!(r.conflicts, ["a"]);
}

#[test]
fn merge_delete_vs_change_keeps_the_change() {
    let base = item(vec![text("a", "1"), text("b", "1")]);
    let mut mine = base.clone();
    mine.sections[0].fields.remove(0); // mine deletes a
    mine.sections[0].fields[0].value = Some(json!("m")); // and changes b
    let mut theirs = base.clone();
    theirs.sections[0].fields[0].value = Some(json!("t")); // theirs changes a
    theirs.sections[0].fields.remove(1); // and deletes b
    let r = merged(&base, &mine, &theirs);
    assert_eq!(ids(&r.item), ["a", "b"]);
    assert_eq!(val(&r.item, "a"), "t");
    assert_eq!(val(&r.item, "b"), "m");
    // delete vs unchanged: the deletion wins
    let mut theirs2 = base.clone();
    theirs2.sections[0].fields.remove(1);
    let r = merged(&base, &base, &theirs2);
    assert_eq!(ids(&r.item), ["a"]);
}

#[test]
fn merge_keeps_theirs_order_then_appends_new_fields_of_mine() {
    let base = item(vec![text("a", "1"), text("b", "1")]);
    let mut mine = base.clone();
    mine.sections[0].fields.push(text("m1", "x"));
    let mut theirs = base.clone();
    theirs.sections[0].fields.reverse();
    theirs.sections[0].fields.push(text("t1", "y"));
    let r = merged(&base, &mine, &theirs);
    assert_eq!(ids(&r.item), ["b", "a", "t1", "m1"]);
}

#[test]
fn merge_keeps_unknown_field_types() {
    let input =
        doc(json!([{"id":"p","type":"futureType","role":null,"label":null,"value":{"k":1},"x":1}]));
    let base = parse(&input).unwrap();
    let mut mine = base.clone();
    mine.title = "renamed".into();
    let r = merged(&base, &mine, &base);
    assert_eq!(r.item.title, "renamed");
    assert_eq!(r.item.sections[0].fields, base.sections[0].fields);
}

#[test]
fn unknown_item_and_section_keys_round_trip_and_merge() {
    let input = json!({"type":"login","templateVersion":1,"title":"x","futureTop":{"a":1},
        "sections":[{"id":"main","label":null,"futureSec":[1,2],"fields":[]}]});
    let bytes = input.to_string().into_bytes();
    let base = parse(&bytes).unwrap();
    let out: Value = serde_json::from_slice(&to_json(&base).unwrap()).unwrap();
    assert_eq!(out, input);

    let mut mine = base.clone();
    mine.extra.insert("futureTop".into(), json!({"a":2}));
    let mut theirs = base.clone();
    theirs.sections[0]
        .extra
        .insert("futureSec".into(), json!([3]));
    theirs.extra.insert("another".into(), json!(true));
    let r = merged(&base, &mine, &theirs);
    assert_eq!(r.item.extra["futureTop"], json!({"a":2}));
    assert_eq!(r.item.extra["another"], json!(true));
    assert_eq!(r.item.sections[0].extra["futureSec"], json!([3]));
}

#[test]
fn merge_moved_field_appears_once_in_mines_section_with_theirs_value() {
    let base = two_sections(vec![text("x", "1"), text("y", "1")], vec![]);
    let mine = two_sections(vec![text("y", "1")], vec![text("x", "1")]);
    let theirs = two_sections(vec![text("x", "edited"), text("y", "1")], vec![]);
    let r = merged(&base, &mine, &theirs);
    assert_eq!(ids(&r.item), ["y"]);
    assert_eq!(r.item.sections[1].fields, [text("x", "edited")]);
    assert!(r.conflicts.is_empty());
}

#[test]
fn merge_field_moved_on_both_sides_lands_in_theirs_section() {
    let mut base = two_sections(vec![text("x", "1")], vec![]);
    base.sections.push(Section {
        id: "third".into(),
        label: None,
        extra: Default::default(),
        fields: vec![],
    });
    let mut mine = base.clone();
    mine.sections[0].fields.clear();
    mine.sections[1].fields.push(text("x", "1"));
    let mut theirs = base.clone();
    theirs.sections[0].fields.clear();
    theirs.sections[2].fields.push(text("x", "1"));
    let r = merged(&base, &mine, &theirs);
    let count: usize = r.item.sections.iter().map(|s| s.fields.len()).sum();
    assert_eq!(count, 1);
    assert_eq!(r.item.sections[2].fields, [text("x", "1")]);
}

#[test]
fn merge_field_added_on_both_sides_prefers_mine_and_reports_conflict() {
    let base = item(vec![]);
    let mut mine = base.clone();
    mine.sections[0].fields.push(text("n", "A"));
    let mut theirs = base.clone();
    theirs.sections[0].fields.push(text("n", "B"));
    let r = merged(&base, &mine, &theirs);
    assert_eq!(val(&r.item, "n"), "A");
    assert_eq!(r.conflicts, ["n"]);

    theirs.sections[0].fields[0] = text("n", "A");
    let r = merged(&base, &mine, &theirs);
    assert_eq!(val(&r.item, "n"), "A");
    assert!(r.conflicts.is_empty());
}

#[test]
fn section_and_field_ids_share_one_namespace() {
    let mut i = item(vec![text("main", "")]);
    assert_eq!(to_json(&i), Err(CoreError::ItemInvalid));
    i.sections[0].fields[0].id = "ok".into();
    assert!(to_json(&i).is_ok());
}

#[test]
fn unknown_type_without_value_round_trips_and_merges() {
    let input =
        doc(json!([{"id":"x","type":"futureType","role":null,"label":null,"blob":{"a":[1]}}]));
    let base = parse(&input).unwrap();
    assert!(base.sections[0].fields[0].value.is_none());
    let a: Value = serde_json::from_slice(&input).unwrap();
    let b: Value = serde_json::from_slice(&to_json(&base).unwrap()).unwrap();
    assert_eq!(a["sections"][0]["fields"], b["sections"][0]["fields"]);
    let mut mine = base.clone();
    mine.title = "m".into();
    let r = merged(&base, &mine, &base);
    assert_eq!(r.item.sections[0].fields, base.sections[0].fields);
    // known types still require a value
    assert_eq!(
        parse(&doc(json!([{"id":"x","type":"text"}]))),
        Err(CoreError::ItemInvalid)
    );
}

#[test]
fn merge_conflicts_are_sorted() {
    let base = item(vec![text("z", "1"), text("a", "1")]);
    let mut mine = base.clone();
    mine.title = "mine".into();
    mine.sections[0].fields[0].value = Some(json!("m"));
    mine.sections[0].fields[1].value = Some(json!("m"));
    let mut theirs = base.clone();
    theirs.title = "theirs".into();
    theirs.sections[0].fields[0].value = Some(json!("t"));
    theirs.sections[0].fields[1].value = Some(json!("t"));
    let r = merged(&base, &mine, &theirs);
    assert_eq!(r.conflicts, ["a", "title", "z"]);
}

fn url_field(value: &str, mode: Value) -> Value {
    json!({"id":"u","type":"url","role":null,"label":null,"value":value,"match":mode})
}

#[test]
fn match_only_on_url_fields() {
    for mode in ["domain", "host", "regex", "never"] {
        let input = doc(json!([url_field("https://bank.example", json!(mode))]));
        let out: Value =
            serde_json::from_slice(&to_json(&parse(&input).unwrap()).unwrap()).unwrap();
        assert_eq!(out["sections"][0]["fields"][0]["match"], mode);
    }
    for mode in [json!("exact"), json!(""), json!(1), json!("Domain")] {
        let input = doc(json!([url_field("https://bank.example", mode)]));
        assert_eq!(parse(&input), Err(CoreError::ItemInvalid));
    }
    // `null` is as good as absent: it reads as `domain` and is written without.
    let input = doc(json!([url_field("https://bank.example", Value::Null)]));
    let parsed = parse(&input).unwrap();
    assert_eq!(parsed.sections[0].fields[0].r#match, None);
    let out: Value = serde_json::from_slice(&to_json(&parsed).unwrap()).unwrap();
    assert!(out["sections"][0]["fields"][0].get("match").is_none());
    let on_text = doc(json!([{"id":"a","type":"text","role":null,"label":null,
        "value":"bank.example","match":"domain"}]));
    assert_eq!(parse(&on_text), Err(CoreError::ItemInvalid));
    // Regex: compilable and at most 500 characters.
    let ok = doc(json!([url_field(&"a".repeat(500), json!("regex"))]));
    assert!(parse(&ok).is_ok());
    for bad in [
        "(".to_string(),
        "a".repeat(501),
        r"\w{1000}{1000}".to_string(),
    ] {
        let input = doc(json!([url_field(&bad, json!("regex"))]));
        assert_eq!(parse(&input), Err(CoreError::ItemInvalid), "{bad}");
    }
    // The same rules on the way out.
    let mut i = item(vec![]);
    i.sections[0].fields.push(Field {
        r#type: "url".into(),
        r#match: Some(MatchMode::Regex),
        ..text("u", "(")
    });
    assert_eq!(to_json(&i), Err(CoreError::ItemInvalid));
    i.sections[0].fields[0].r#type = "text".into();
    i.sections[0].fields[0].value = Some(json!("x"));
    assert_eq!(to_json(&i), Err(CoreError::ItemInvalid));
}

fn passkey() -> Value {
    json!({
        "credentialId": "r_rOr1ZhafnZ93oCDhosMA",
        "rpId": "bank.example",
        "userHandle": "Wa7VB9QYujydXHnzj75MLQ",
        "userName": "alice@bank.example",
        "userDisplayName": "Alice",
        "privateKey": "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgta9Rh2CviZoqLFqOUVuQipRiHrbD+xtIS2JNx3sucHuhRANCAAQpTkC5Xpf1jhJ+7ovcGicMAujpw5caDXEA9escV54i17+v+PSmn0lRo3DL8mUj9PKUTfRlYqe2Jsn6ZVBbIsdZ",
        "algorithm": -7,
        "signCount": 0,
        "createdAt": "2026-12-11T10:00:00Z",
        "discoverable": true
    })
}

fn passkeys(values: Vec<Value>) -> Vec<u8> {
    let fields: Vec<Value> = values
        .into_iter()
        .enumerate()
        .map(|(n, v)| json!({"id":format!("p{n}"),"type":"passkey","role":null,"label":null,"value":v}))
        .collect();
    doc(json!(fields))
}

#[test]
fn passkey_value_validation() {
    assert!(parse(&passkeys(vec![passkey()])).is_ok());
    for (k, v) in [
        ("createdAt", json!("2026-12-11T10:00:00.123+01:00")),
        ("createdAt", json!("2026-12-11t10:00:00z")),
        ("signCount", json!(4_294_967_295u64)),
        ("userName", json!("")),
        ("discoverable", json!(false)),
    ] {
        let mut p = passkey();
        p[k] = v.clone();
        assert!(parse(&passkeys(vec![p])).is_ok(), "{k} {v}");
    }
    let mut bad: Vec<(&str, Value)> = vec![
        ("algorithm", json!(-8)),
        ("algorithm", json!(-257)),
        ("algorithm", json!("-7")),
        ("credentialId", json!("")),
        ("credentialId", json!("not base64!")),
        ("credentialId", json!("r_rOr1ZhafnZ93oCDhosMA==")),
        ("userHandle", json!(null)),
        ("rpId", json!("")),
        ("userDisplayName", json!(1)),
        ("privateKey", json!("")),
        ("privateKey", json!("bm90IGEga2V5")),
        ("signCount", json!(-1)),
        ("signCount", json!(1.5)),
        ("signCount", json!(4_294_967_296u64)),
        ("createdAt", json!("2026-12-11")),
        ("createdAt", json!("2026-12-11T25:00:00Z")),
        ("createdAt", json!("2026-12-11T10:00:00")),
        ("createdAt", json!("2026-02-30T10:00:00Z")),
        ("discoverable", json!("yes")),
    ];
    for k in [
        "credentialId",
        "rpId",
        "userHandle",
        "userName",
        "userDisplayName",
        "privateKey",
        "algorithm",
        "signCount",
        "createdAt",
        "discoverable",
    ] {
        bad.push((k, Value::Null));
    }
    for (k, v) in bad {
        let mut p = passkey();
        if v.is_null() && k != "userHandle" {
            p.as_object_mut().unwrap().remove(k);
        } else {
            p[k] = v.clone();
        }
        assert_eq!(
            parse(&passkeys(vec![p])),
            Err(CoreError::ItemInvalid),
            "{k} {v}"
        );
    }
    assert_eq!(
        parse(&passkeys(vec![json!("x")])),
        Err(CoreError::ItemInvalid)
    );
    // Keys of later clients are kept, the required ones still checked.
    let mut later = passkey();
    later["backupEligible"] = json!(true);
    later["transports"] = json!(["internal"]);
    let input = passkeys(vec![later.clone()]);
    let out: Value = serde_json::from_slice(&to_json(&parse(&input).unwrap()).unwrap()).unwrap();
    assert_eq!(out["sections"][0]["fields"][0]["value"], later);
    later.as_object_mut().unwrap().remove("rpId");
    assert_eq!(parse(&passkeys(vec![later])), Err(CoreError::ItemInvalid));
    // At most 8 passkeys per item, across sections.
    assert!(parse(&passkeys(vec![passkey(); 8])).is_ok());
    assert_eq!(
        parse(&passkeys(vec![passkey(); 9])),
        Err(CoreError::ItemInvalid)
    );
}
