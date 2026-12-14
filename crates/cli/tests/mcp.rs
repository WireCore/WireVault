//! `wirevault mcp` over pipes against the stub server of `common`.
//!
//! Review Focus 1 and 5: no answer of any tool holds a value of the fixture
//! (passwords, a URL's credentials, path and query, a TOTP seed, notes that
//! give orders, a private key, a passkey, a multi-line value, the passwords
//! the server generated), checked in every answer as sent and with every
//! JSON string decoded; a title that gives orders comes back as it is;
//! `reveal_secret` is refused without the switch and outside the desktop
//! mode; `run_with_secrets` masks, gives its command no stdin and kills it
//! after its timeout, and never lets it at the server's own credentials;
//! the audit log names the client and holds no value; neither does the
//! server's stderr.
//! Linux only (`XDG_CONFIG_HOME`).
#![cfg(target_os = "linux")]

mod common;

use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64URL;
use common::{
    ACCOUNT, INJECTION_TITLE, MCP_PASSWORD, MCP_VALUES, MCP_VAULT_KEY, PRIVATE_KEY, SESSION_TOKEN,
    Server, home, passkey_field, stub, vector,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use wirevault_core::crypto::seal_cli_session;
use wirevault_core::crypto::vault as cv;
use wirevault_core::item::{self, Item};

const SESSION_KEY: [u8; 32] = [0x05; 32];
const C: &str = "<concealed by WireVault>";

/// A running `wirevault mcp`; every line it sent is kept, its stderr read
/// on a thread.
struct Mcp {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    stderr: Option<std::thread::JoinHandle<String>>,
    sent: Vec<String>,
    next: u64,
}

impl Drop for Mcp {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Mcp {
    fn start(mut command: Command) -> Mcp {
        let mut child = command
            .arg("mcp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stderr = child.stderr.take().unwrap();
        Mcp {
            stderr: Some(std::thread::spawn(move || {
                let mut text = String::new();
                let _ = std::io::Read::read_to_string(&mut stderr, &mut text);
                text
            })),
            stdin: child.stdin.take().unwrap(),
            stdout: BufReader::new(child.stdout.take().unwrap()),
            child,
            sent: Vec::new(),
            next: 0,
        }
    }

    /// Ends the server; everything it wrote on stderr.
    fn stderr(&mut self) -> String {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let text = self.stderr.take().unwrap().join().unwrap();
        eprint!("{text}");
        text
    }

    /// Sends `line`, returns the next answer.
    fn line(&mut self, line: &str) -> Value {
        writeln!(self.stdin, "{line}").unwrap();
        self.stdin.flush().unwrap();
        let mut answer = String::new();
        self.stdout.read_line(&mut answer).unwrap();
        assert!(answer.ends_with('\n'), "no answer to {line}");
        self.sent.push(answer.clone());
        serde_json::from_str(&answer).unwrap()
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        self.next += 1;
        let id = self.next;
        let answer = self.line(
            &json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }).to_string(),
        );
        assert_eq!(answer["id"], id, "{answer}");
        answer
    }

    fn initialize(&mut self, client: &str) {
        let answer = self.request(
            "initialize",
            json!({ "protocolVersion": "2025-06-18", "capabilities": {},
                    "clientInfo": { "name": client, "version": "1" } }),
        );
        assert_eq!(answer["result"]["protocolVersion"], "2025-06-18");
        writeln!(
            self.stdin,
            r#"{{"jsonrpc":"2.0","method":"notifications/initialized"}}"#
        )
        .unwrap();
    }

    /// The structured result of a tool call that worked.
    fn call(&mut self, tool: &str, arguments: Value) -> Value {
        let answer = self.request(
            "tools/call",
            json!({ "name": tool, "arguments": arguments }),
        );
        let result = &answer["result"];
        assert_eq!(result["isError"], false, "{tool}: {answer}");
        assert_eq!(
            result["content"][0]["text"].as_str().unwrap(),
            result["structuredContent"].to_string()
        );
        result["structuredContent"].clone()
    }

    /// The error of a tool call that failed: code and message.
    fn fails(&mut self, tool: &str, arguments: Value) -> (String, String) {
        let answer = self.request(
            "tools/call",
            json!({ "name": tool, "arguments": arguments }),
        );
        assert_eq!(answer["result"]["isError"], true, "{tool}: {answer}");
        let error = &answer["result"]["structuredContent"]["error"];
        (
            error["code"].as_str().unwrap().to_owned(),
            error["message"].as_str().unwrap().to_owned(),
        )
    }
}

fn wirevault(home: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_wirevault"));
    command
        .env("XDG_CONFIG_HOME", home)
        // No desktop app there.
        .env("XDG_RUNTIME_DIR", home)
        .env_remove("WIREVAULT_TOKEN")
        .env_remove("WIREVAULT_SERVER")
        .env_remove("WIREVAULT_SESSION")
        .env_remove("WIREVAULT_INSECURE_HTTP")
        .env_remove("DBUS_SESSION_BUS_ADDRESS");
    command
}

/// Signed in to `origin` as `u1` and unlocked with [`SESSION_KEY`].
fn standalone(name: &str, origin: &str) -> (PathBuf, Command) {
    let home = home(&format!("mcp-{name}"));
    std::fs::create_dir_all(home.join("wirevault")).unwrap();
    std::fs::write(
        home.join("wirevault/config.json"),
        format!(r#"{{"server":"{origin}"}}"#),
    )
    .unwrap();
    let hash: String = Sha256::digest(origin.as_bytes())[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    std::fs::write(
        home.join(format!("wirevault/token-{hash}")),
        format!(r#"{{"token":"{SESSION_TOKEN}","sessionId":"s1","userId":"u1"}}"#),
    )
    .unwrap();
    let envelope = seal_cli_session(&ACCOUNT, &SESSION_KEY, origin, "u1").unwrap();
    std::fs::write(home.join(format!("wirevault/session-{hash}.bin")), envelope).unwrap();
    let mut command = wirevault(&home);
    command.env("WIREVAULT_SESSION", B64URL.encode(SESSION_KEY));
    (home, command)
}

/// Every string in `value`, and in the JSON a string holds, appended.
fn strings(value: &Value, out: &mut String) {
    match value {
        Value::String(s) => {
            out.push_str(s);
            out.push('\n');
            if let Ok(inner) = serde_json::from_str::<Value>(s) {
                strings(&inner, out);
            }
        }
        Value::Array(a) => a.iter().for_each(|v| strings(v, out)),
        Value::Object(o) => o.values().for_each(|v| strings(v, out)),
        _ => {}
    }
}

/// No secret, nor a line of one (4 bytes or more), in `text` as it is or
/// with its JSON strings decoded.
fn assert_clean(what: &str, text: &str, secrets: &[String]) {
    let mut decoded = text.to_owned();
    for line in text.lines() {
        if let Ok(value) = serde_json::from_str::<Value>(line) {
            strings(&value, &mut decoded);
        }
    }
    for secret in secrets {
        for part in std::iter::once(secret.as_str()).chain(secret.lines()) {
            if part.trim().len() >= 4 {
                assert!(!decoded.contains(part), "{what} holds {part:?}");
            }
        }
    }
}

/// The server's own credentials stay out of its commands: not in their
/// environment, not through `/proc/$PPID/environ` (the server is not
/// dumpable).
fn probe_credentials(mcp: &mut Mcp) {
    let ran = mcp.call(
        "run_with_secrets",
        json!({ "command": ["sh", "-c",
            r#"printf '%s|%s|' "${WIREVAULT_SESSION-unset}" "${WIREVAULT_TOKEN-unset}"; base64 -w0 /proc/$PPID/environ"#] }),
    );
    assert_eq!(ran["stdout"], "unset|unset|", "{ran}");
    assert!(
        ran["stderr"]
            .as_str()
            .unwrap()
            .contains("Permission denied"),
        "{ran}"
    );
}

/// The content of the new item a `POST /vaults/v1/items` body seals.
fn created(body: &str) -> (String, Item) {
    let body: Value = serde_json::from_str(body).unwrap();
    let id = body["id"].as_str().unwrap().to_owned();
    let key =
        cv::open_item_key(&MCP_VAULT_KEY, body["itemKey"].as_str().unwrap(), "v1", 1).unwrap();
    let schema = body["schemaVersion"].as_u64().unwrap() as u32;
    let json = cv::open_item_blob(&key, body["data"].as_str().unwrap(), &id, 1, schema).unwrap();
    (id, item::parse(&json).unwrap())
}

fn value(it: &Item, id: &str) -> String {
    let field = it
        .sections
        .iter()
        .flat_map(|s| &s.fields)
        .find(|f| f.id == id || f.label.as_deref() == Some(id));
    field
        .unwrap()
        .value
        .as_ref()
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
}

fn posts(seen: &mpsc::Receiver<String>) -> Vec<String> {
    seen.try_iter()
        .filter_map(|r| {
            r.strip_prefix("POST /api/v1/vaults/v1/items ")
                .map(str::to_owned)
        })
        .collect()
}

#[test]
fn no_tool_answer_holds_a_value_or_a_note_and_titles_come_back_as_data() {
    let (origin, seen) = stub(Server::Mcp);
    let (home, command) = standalone("scan", &origin);
    let mut mcp = Mcp::start(command);
    mcp.initialize("scan-client");
    let tools = mcp.request("tools/list", json!({}));
    assert_eq!(tools["result"]["tools"].as_array().unwrap().len(), 9);

    // Metadata: names, types, references and URL origins only.
    let vaults = mcp.call("list_vaults", json!({}));
    assert_eq!(
        vaults,
        json!({ "vaults": [{ "id": "v1", "name": "Private" }] })
    );
    let all = mcp.call("search_items", json!({}));
    let titles: Vec<&str> = all["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles, ["Prod DB", INJECTION_TITLE, "Deploy", "Keys"]);
    let found = mcp.call("search_items", json!({ "query": "DB.EXAMPLE" }));
    assert_eq!(
        found,
        json!({ "truncated": false, "items": [{
            "reference": "wv://v1/i1", "title": "Prod DB", "type": "login",
            "vault": { "id": "v1", "name": "Private" }, "urls": ["https://db.example:8443"]
        }]})
    );
    let injected = mcp.call(
        "get_item_metadata",
        json!({ "reference": "wv://Private/i2" }),
    );
    assert_eq!(injected["title"], INJECTION_TITLE);
    assert_eq!(
        injected["fields"],
        json!([{ "id": "notes", "label": null, "type": "multiline", "reference": "wv://v1/i2/notes" }])
    );
    let login = mcp.call(
        "get_item_metadata",
        json!({ "reference": "wv://Private/Prod DB" }),
    );
    let fields: Vec<(&str, &str)> = login["fields"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            (
                f["type"].as_str().unwrap(),
                f["reference"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        fields,
        [
            ("text", "wv://v1/i1/username"),
            ("concealed", "wv://v1/i1/password"),
            ("url", "wv://v1/i1/url"),
            ("totp", "wv://v1/i1/totp"),
            ("multiline", "wv://v1/i1/notes"),
        ]
    );
    mcp.call(
        "get_item_metadata",
        json!({ "reference": "wv://v1/Deploy" }),
    );
    let keys = mcp.call("get_item_metadata", json!({ "reference": "wv://v1/i4" }));
    assert_eq!(keys["fields"][0]["type"], "passkey");
    let (code, message) = mcp.fails("get_item_metadata", json!({ "reference": "wv://v1/Nope" }));
    assert_eq!(code, "not_found", "{message}");

    // Values go into a command, masked on both streams, a note too.
    let ran = mcp.call(
        "run_with_secrets",
        json!({
            "command": ["sh", "-c", r#"printf '%s\n' "$P"; printf 'err %s\n' "$P" >&2; printf '%s' "$N""#],
            "env": { "P": "wv://Private/Prod DB/password", "N": "wv://Private/i2/notes" },
        }),
    );
    assert_eq!(
        ran,
        json!({ "exitCode": 0, "timedOut": false, "stdout": format!("{C}\n{C}"),
                "stderr": format!("err {C}\n"), "notes": [] })
    );
    // And into a file: only its path comes back.
    let template = home.join("app.tpl");
    std::fs::write(&template, "pw={{ wv://Private/Prod DB/password }}\n").unwrap();
    let output = home.join("app.env");
    let injected = mcp.call(
        "inject_file",
        json!({ "template": template, "output": output }),
    );
    assert_eq!(injected, json!({ "output": output }));
    assert_eq!(
        std::fs::read_to_string(&output).unwrap(),
        format!("pw={MCP_PASSWORD}\n")
    );
    assert_eq!(
        std::fs::metadata(&output).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let (code, _) = mcp.fails(
        "inject_file",
        json!({ "template": template, "output": output }),
    );
    assert_eq!(code, "usage", "an existing file without force");
    let (code, _) = mcp.fails(
        "inject_file",
        json!({ "template": "app.tpl", "output": "/tmp/x" }),
    );
    assert_eq!(code, "usage", "a relative path");

    let breach = mcp.call(
        "check_breach",
        json!({ "reference": "wv://Private/Prod DB/password" }),
    );
    assert_eq!(
        breach,
        json!({ "reference": "wv://Private/Prod DB/password", "count": 0 })
    );

    // New items: references only.
    let generated = mcp.call(
        "generate_password",
        json!({ "vault": "Private", "title": "New", "length": 32 }),
    );
    let made = mcp.call(
        "create_item",
        json!({ "vault": "Private", "type": "login", "title": "Copy", "fields": {
            "password": { "reference": "wv://Private/Prod DB/password" },
            "username": "copy-user",
            "Pin:concealed": { "generate": { "passphrase": true, "words": 4 } },
        }}),
    );
    let new = posts(&seen);
    assert_eq!(new.len(), 2);
    let (id, it) = created(&new[0]);
    assert_eq!(it.title, "New");
    let password = value(&it, "password");
    assert_eq!(password.chars().count(), 32);
    assert_eq!(
        generated,
        json!({ "reference": format!("wv://v1/{id}/password"), "item": format!("wv://v1/{id}") })
    );
    let (id, copy) = created(&new[1]);
    assert_eq!(value(&copy, "password"), MCP_PASSWORD);
    assert_eq!(value(&copy, "username"), "copy-user");
    let pin = value(&copy, "Pin");
    // Four words; a word of the list may hold a `-` itself.
    assert!(pin.split('-').count() >= 4, "{}", pin.len());
    assert_eq!(made["reference"], format!("wv://v1/{id}"));
    assert_eq!(made["title"], "Copy");
    assert!(
        made["fields"]
            .as_array()
            .unwrap()
            .iter()
            .all(|f| f.get("value").is_none())
    );

    // reveal_secret is off.
    let (code, message) = mcp.fails(
        "reveal_secret",
        json!({ "reference": "wv://Private/Prod DB/password" }),
    );
    assert_eq!(code, "denied");
    assert!(message.contains("switched off"), "{message}");
    let pong = mcp.request("ping", json!({}));
    assert_eq!(pong["result"], json!({}));
    probe_credentials(&mut mcp);

    let mut secrets: Vec<String> = MCP_VALUES.iter().map(|s| s.to_string()).collect();
    secrets.push(MCP_PASSWORD.into());
    secrets.push(PRIVATE_KEY.into());
    secrets.push(
        passkey_field()["value"]["privateKey"]
            .as_str()
            .unwrap()
            .into(),
    );
    secrets.push(password);
    secrets.push(pin);
    secrets.push(B64URL.encode(SESSION_KEY));
    secrets.push(SESSION_TOKEN.into());
    // The scan finds a value even as JSON inside a JSON string.
    let nested = json!({ "text": json!({ "v": MCP_VALUES[5] }).to_string() }).to_string();
    assert!(std::panic::catch_unwind(|| assert_clean("a probe", &nested, &secrets)).is_err());
    assert_clean("an answer", &mcp.sent.concat(), &secrets);
    assert_clean("stderr", &mcp.stderr(), &secrets);

    // The audit log: one line per tool call, the client, references, never
    // a value.
    let path = home.join("wirevault/mcp-audit.log");
    assert_eq!(
        std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let log = std::fs::read_to_string(&path).unwrap();
    assert_clean("the audit log", &log, &secrets);
    let lines: Vec<Value> = log
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines.len(), 17);
    assert!(lines.iter().all(|l| l["client"] == "scan-client"));
    let run = lines
        .iter()
        .find(|l| l["tool"] == "run_with_secrets")
        .unwrap();
    assert_eq!(run["command"], "sh");
    assert_eq!(run["outcome"], "ok");
    assert_eq!(
        run["references"],
        json!(["wv://Private/i2/notes", "wv://Private/Prod DB/password"])
    );
    let missing = lines
        .iter()
        .find(|l| l["references"] == json!(["wv://v1/Nope"]))
        .unwrap();
    assert_eq!(
        (&missing["outcome"], &missing["code"]),
        (&json!("error"), &json!(5))
    );
    assert!(log.contains(r#""tool":"inject_file""#));
}

#[test]
fn the_token_mode_refuses_writes_reveal_and_the_leak_check_and_goes_on() {
    let (origin, _seen) = stub(Server::Live);
    let home = home("mcp-token");
    std::fs::create_dir_all(home.join("wirevault")).unwrap();
    // Switched on, but the token mode is not the desktop mode.
    std::fs::write(
        home.join("wirevault/config.json"),
        r#"{"mcp":{"revealSecret":true}}"#,
    )
    .unwrap();
    let mut command = wirevault(&home);
    command
        .env("WIREVAULT_SERVER", &origin)
        .env("WIREVAULT_TOKEN", vector()["token"].as_str().unwrap());
    let mut mcp = Mcp::start(command);
    mcp.initialize("token-client");
    let reference = json!({ "reference": "wv://Acme/CI/Prod DB/password" });
    let (code, message) = mcp.fails("reveal_secret", reference.clone());
    assert_eq!(code, "denied");
    assert!(message.contains("desktop app"), "{message}");
    let (code, _) = mcp.fails("check_breach", reference);
    assert_eq!(code, "denied");
    let (code, _) = mcp.fails(
        "create_item",
        json!({ "vault": "CI", "type": "note", "title": "x" }),
    );
    assert_eq!(code, "denied");
    let (code, _) = mcp.fails("generate_password", json!({ "vault": "CI", "title": "x" }));
    assert_eq!(code, "denied");
    // Reading metadata works on.
    let vaults = mcp.call("list_vaults", json!({}));
    assert_eq!(
        vaults,
        json!({ "vaults": [{ "id": "v1", "name": "Acme/CI" }] })
    );
    let ran = mcp.call(
        "run_with_secrets",
        json!({ "command": ["sh", "-c", r#"printf '%s' "$DB""#],
                "env": { "DB": "wv://Acme/CI/Prod DB/password" } }),
    );
    assert_eq!(ran["stdout"], C);
    probe_credentials(&mut mcp);
    let secrets = [
        common::SECRET.into(),
        vector()["token"].as_str().unwrap().into(),
        SESSION_TOKEN.into(),
    ];
    assert_clean("an answer", &mcp.sent.concat(), &secrets);
    assert_clean("stderr", &mcp.stderr(), &secrets);
}

#[test]
fn run_with_secrets_gives_no_stdin_caps_its_output_and_kills_it_after_the_timeout() {
    let home = home("mcp-run");
    // A log that exists open to others is made private.
    let log = home.join("wirevault/mcp-audit.log");
    std::fs::create_dir_all(log.parent().unwrap()).unwrap();
    std::fs::write(&log, "").unwrap();
    std::fs::set_permissions(&log, std::fs::Permissions::from_mode(0o644)).unwrap();
    let mut mcp = Mcp::start(wirevault(&home));
    // Not even initialized: the tools work, the log says `unknown`.
    let started = Instant::now();
    let ran = mcp.call("run_with_secrets", json!({ "command": ["cat"] }));
    assert_eq!(ran["exitCode"], 0);
    assert_eq!(ran["stdout"], "");
    assert!(started.elapsed() < Duration::from_secs(5));

    let started = Instant::now();
    let ran = mcp.call(
        "run_with_secrets",
        json!({ "command": ["sh", "-c", "echo before; sleep 30; echo after"], "timeoutSeconds": 1 }),
    );
    assert!(started.elapsed() < Duration::from_secs(10));
    assert_eq!(ran["timedOut"], true);
    assert_eq!(ran["exitCode"], Value::Null);
    assert_eq!(ran["stdout"], "before\n");
    assert_eq!(ran["notes"], json!(["timed out after 1 s: killed"]));

    let ran = mcp.call(
        "run_with_secrets",
        json!({ "command": ["sh", "-c", "head -c 1100000 /dev/zero | tr '\\0' a; exit 7"] }),
    );
    assert_eq!(ran["exitCode"], 7);
    assert_eq!(ran["stdout"].as_str().unwrap().len(), 1 << 20);
    assert_eq!(
        ran["notes"],
        json!([format!(
            "stdout cut after 1048576 bytes; {} more bytes dropped",
            1_100_000 - (1 << 20)
        )])
    );

    // Something it left running holds the output: the answer comes anyway.
    let started = Instant::now();
    let ran = mcp.call(
        "run_with_secrets",
        json!({ "command": ["sh", "-c", "sleep 5 & echo started"] }),
    );
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(ran["stdout"], "started\n");
    assert!(
        ran["notes"][0].as_str().unwrap().contains("still holds"),
        "{ran}"
    );

    let (code, _) = mcp.fails(
        "run_with_secrets",
        json!({ "command": ["true"], "timeoutSeconds": 100000 }),
    );
    assert_eq!(code, "usage");
    let (code, _) = mcp.fails(
        "run_with_secrets",
        json!({ "command": ["true"], "env": { "A": "not-a-reference" } }),
    );
    assert_eq!(code, "usage");

    // A broken line, then the server goes on.
    let answer = mcp.line("{oops");
    assert_eq!(answer["error"]["code"], -32700);
    let answer = mcp.request("no/such", json!({}));
    assert_eq!(answer["error"]["code"], -32601);
    assert_eq!(
        std::fs::metadata(home.join("wirevault/mcp-audit.log"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    let log = std::fs::read_to_string(home.join("wirevault/mcp-audit.log")).unwrap();
    assert!(
        log.lines().all(|l| l.contains(r#""client":"unknown""#)),
        "{log}"
    );
}
