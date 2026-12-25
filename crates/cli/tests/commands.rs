//! `run`, `inject`, `item`, `generate` and `breach check` of the binary,
//! against the stub server of `common` (token mode, or the standalone
//! session for the leak check). Review Focus 1: a value the command prints,
//! in pieces or in an error message, is masked on each stream; `inject`
//! writes 0600, never over a file without `--force`, never half a file.
//! Linux only (`XDG_CONFIG_HOME`).
#![cfg(target_os = "linux")]

mod common;

use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::sync::mpsc;

use common::{PRIVATE_KEY, PUBLIC_KEY, SECRET, SESSION_TOKEN, Server, home, stub, vector};
use sha2::{Digest, Sha256};

const C: &str = "<concealed by WireVault>";

/// `wirevault <args>` in the token mode against `origin` (none: no
/// server, no token).
fn wirevault(home: &Path, origin: Option<&str>, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_wirevault"));
    command
        .args(args)
        .env("XDG_CONFIG_HOME", home)
        // No desktop app there.
        .env("XDG_RUNTIME_DIR", home)
        .env_remove("WIREVAULT_TOKEN")
        .env_remove("WIREVAULT_SERVER")
        .env_remove("WIREVAULT_SESSION")
        .env_remove("WIREVAULT_INSECURE_HTTP")
        .env_remove("DBUS_SESSION_BUS_ADDRESS")
        .stdin(Stdio::null());
    if let Some(origin) = origin {
        command
            .env("WIREVAULT_SERVER", origin)
            .env("WIREVAULT_TOKEN", vector()["token"].as_str().unwrap());
    }
    command
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

fn ok(out: &Output) {
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
}

fn requests(seen: &mpsc::Receiver<String>) -> Vec<String> {
    seen.try_iter().collect()
}

#[test]
fn run_masks_a_value_on_each_stream_even_byte_by_byte() {
    let (origin, _seen) = stub(Server::Live);
    let home = home("run-mask");
    // Byte by byte on stdout (one write each, with pauses), whole inside an
    // error message on stderr.
    let script = r#"printf 'db: '
        i=1; while [ $i -le ${#DB} ]; do printf '%s' "$(printf '%s' "$DB" | cut -c$i)"; sleep 0.01; i=$((i+1)); done
        echo; echo "user $USERNAME"
        echo "fatal: password '$DB' rejected" >&2; exit 3"#;
    let out = wirevault(&home, Some(&origin), &["run", "--", "sh", "-c", script])
        .env("DB", "wv://CI/Prod DB/password")
        .env("USERNAME", "wv://CI/Prod DB/username")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(3), "{}", text(&out.stderr));
    assert_eq!(text(&out.stdout), format!("db: {C}\nuser ci\n"));
    let stderr = text(&out.stderr);
    assert!(
        stderr.ends_with(&format!("fatal: password '{C}' rejected\n")),
        "{stderr}"
    );
    // The short username: counted, never named.
    assert!(
        stderr.contains(
            "warning: 1 value(s) or line(s) of values shorter than 4 bytes are not masked in the output"
        ),
        "{stderr}"
    );
    assert!(!stderr.contains(SECRET) && !text(&out.stdout).contains(SECRET));
}

#[test]
fn run_with_no_masking_hands_over_the_plain_value() {
    let (origin, _seen) = stub(Server::Live);
    let home = home("run-plain");
    let out = wirevault(
        &home,
        Some(&origin),
        &[
            "run",
            "--no-masking",
            "--",
            "sh",
            "-c",
            r#"printf '%s' "$DB""#,
        ],
    )
    .env("DB", "wv://CI/Prod DB/password")
    .output()
    .unwrap();
    ok(&out);
    assert_eq!(text(&out.stdout), SECRET);
}

#[test]
fn run_takes_env_files_and_resolves_everything_before_the_command_starts() {
    let (origin, _seen) = stub(Server::Live);
    let home = home("run-env-file");
    let file = home.join("app.env");
    std::fs::write(
        &file,
        "# app\nexport DB=\"wv://CI/Prod DB/password\"\nMODE=plain\nKEY=wv://CI/Deploy/key\n",
    )
    .unwrap();
    let out = wirevault(
        &home,
        Some(&origin),
        &[
            "run",
            "--env-file",
            file.to_str().unwrap(),
            "--",
            "sh",
            "-c",
            r#"echo "$MODE ${#DB} $KEY""#,
        ],
    )
    .output()
    .unwrap();
    ok(&out);
    // The public key: `run` never reveals a private one; masked as a value.
    assert_eq!(text(&out.stdout), format!("plain {} {C}\n", SECRET.len()));

    // One reference that does not resolve: exit 5, the command never runs.
    let marker = home.join("started");
    let out = wirevault(
        &home,
        Some(&origin),
        &["run", "--", "touch", marker.to_str().unwrap()],
    )
    .env("DB", "wv://CI/Prod DB/password")
    .env("NOPE", "wv://CI/Prod DB/nope")
    .output()
    .unwrap();
    assert_eq!(out.status.code(), Some(5));
    assert!(!marker.exists());
    let stderr = text(&out.stderr);
    assert!(stderr.contains("NOPE: not_found:"), "{stderr}");
    assert!(!stderr.contains(SECRET));

    // A malformed line names the file and line, never its content.
    std::fs::write(&file, "A=1\nhunter2-secret\n").unwrap();
    let out = wirevault(
        &home,
        None,
        &["run", "--env-file", file.to_str().unwrap(), "--", "true"],
    )
    .output()
    .unwrap();
    assert_eq!(out.status.code(), Some(2));
    let stderr = text(&out.stderr);
    assert!(stderr.contains("line 2: expected KEY=value"), "{stderr}");
    assert!(!stderr.contains("hunter2"), "{stderr}");
}

#[test]
fn run_masks_the_clis_own_token_and_session_key_but_hands_them_on() {
    let (origin, _seen) = stub(Server::Live);
    let home = home("run-own");
    let token = vector()["token"].as_str().unwrap().to_owned();
    let session = "c2Vzc2lvbi1rZXktb2YtdGhpcy1zaGVsbC0zMi1ieXRlcw";
    let out = wirevault(
        &home,
        Some(&origin),
        &[
            "run",
            "--",
            "sh",
            "-c",
            r#"env; echo "lengths ${#WIREVAULT_TOKEN} ${#WIREVAULT_SESSION}"; env >&2"#,
        ],
    )
    .env("WIREVAULT_SESSION", session)
    .env("DB", "wv://CI/Prod DB/password")
    .output()
    .unwrap();
    ok(&out);
    let (stdout, stderr) = (text(&out.stdout), text(&out.stderr));
    for stream in [&stdout, &stderr] {
        assert!(
            stream.contains(&format!("WIREVAULT_TOKEN={C}\n")),
            "{stream}"
        );
        assert!(
            stream.contains(&format!("WIREVAULT_SESSION={C}\n")),
            "{stream}"
        );
        assert!(stream.contains(&format!("DB={C}\n")), "{stream}");
        assert!(!stream.contains(&token) && !stream.contains(session) && !stream.contains(SECRET));
    }
    // Still set for the command, e.g. for a nested `wirevault read`.
    assert!(
        stdout.contains(&format!("lengths {} {}\n", token.len(), session.len())),
        "{stdout}"
    );
}

/// The `SigBlk` mask of a command started by `run`.
fn blocked(home: &Path, masking: bool) -> u64 {
    let mut args = vec!["run"];
    if !masking {
        args.push("--no-masking");
    }
    args.extend(["--", "grep", "SigBlk", "/proc/self/status"]);
    let out = wirevault(home, None, &args).output().unwrap();
    ok(&out);
    let line = text(&out.stdout);
    u64::from_str_radix(line.trim().trim_start_matches("SigBlk:").trim(), 16).unwrap()
}

#[test]
fn the_command_starts_with_sigint_and_sigterm_unblocked() {
    let home = home("run-sigmask");
    // Bit n-1 for signal n: SIGINT 2, SIGTERM 15.
    let ours = (1 << 1) | (1 << 14);
    assert_eq!(blocked(&home, true) & ours, 0);
    assert_eq!(blocked(&home, false) & ours, 0);
}

#[test]
fn run_passes_the_exit_code_and_a_death_by_signal_through() {
    let home = home("run-exit");
    for (script, code) in [("exit 0", 0), ("exit 42", 42), ("kill -TERM $$", 143)] {
        let out = wirevault(&home, None, &["run", "--", "sh", "-c", script])
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(code), "{script}");
        let out = wirevault(
            &home,
            None,
            &["run", "--no-masking", "--", "sh", "-c", script],
        )
        .output()
        .unwrap();
        assert_eq!(out.status.code(), Some(code), "{script} unmasked");
    }
    let out = wirevault(&home, None, &["run", "--", "/nonexistent/command"])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1));
}

#[test]
fn run_forwards_sigterm_and_sigint_to_the_command() {
    use nix::sys::signal::{Signal, kill};
    use nix::unistd::Pid;
    let home = home("run-signal");
    for (signal, name) in [(Signal::SIGTERM, "TERM"), (Signal::SIGINT, "INT")] {
        let script = format!(
            "trap 'echo got {name}; exit 42' {name}; echo ready; while :; do sleep 0.05; done"
        );
        let mut child = wirevault(&home, None, &["run", "--", "sh", "-c", &script])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        assert_eq!(lines.next().unwrap().unwrap(), "ready");
        kill(Pid::from_raw(child.id() as i32), signal).unwrap();
        assert_eq!(lines.next().unwrap().unwrap(), format!("got {name}"));
        assert_eq!(child.wait().unwrap().code(), Some(42), "{name}");
    }
}

#[test]
fn run_in_the_terminal_s_foreground_forwards_a_sigint_sent_from_outside() {
    use nix::sys::signal::{Signal, kill};
    use nix::unistd::Pid;
    use std::time::Duration;
    // `script` runs `wirevault` in the foreground group of a terminal of its
    // own: a Ctrl-C there reaches the command directly, a `kill -INT` from
    // outside only `wirevault`.
    let home = home("run-foreground-int");
    let inner = home.join("inner.sh");
    std::fs::write(
        &inner,
        format!(
            "exec '{}' run --no-masking -- sh -c 'trap \"echo got INT; exit 42\" INT; \
             echo \"ready $PPID\"; while :; do sleep 0.05; done'\n",
            env!("CARGO_BIN_EXE_wirevault")
        ),
    )
    .unwrap();
    let mut child = Command::new("script")
        .args(["-qec", &format!("sh {}", inner.display()), "/dev/null"])
        .env("XDG_CONFIG_HOME", &home)
        .env("XDG_RUNTIME_DIR", &home)
        .env_remove("WIREVAULT_TOKEN")
        .env_remove("WIREVAULT_SERVER")
        .env_remove("WIREVAULT_SESSION")
        // Kept open: `script` hands an end of input on to the terminal.
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let (lines, read) = mpsc::channel();
    let stdout = child.stdout.take().unwrap();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let _ = lines.send(line.unwrap_or_default().trim().to_owned());
        }
    });
    let next = || read.recv_timeout(Duration::from_secs(10));
    let ready = next().unwrap();
    let pid: i32 = ready.strip_prefix("ready ").unwrap().parse().unwrap();
    kill(Pid::from_raw(pid), Signal::SIGINT).unwrap();
    let got = next();
    if got.as_deref() != Ok("got INT") {
        let _ = kill(Pid::from_raw(pid), Signal::SIGKILL);
        let _ = child.kill();
        panic!("the command did not get the SIGINT: {got:?}");
    }
    assert_eq!(child.wait().unwrap().code(), Some(42));
}

#[test]
fn run_and_inject_hand_over_a_private_key_only_with_reveal_private() {
    let (origin, _seen) = stub(Server::Live);
    let home = home("reveal-private");
    let run = |extra: &[&str]| {
        let mut args = vec!["run", "--no-masking"];
        args.extend_from_slice(extra);
        args.extend(["--", "sh", "-c", r#"printf '%s' "$KEY""#]);
        let out = wirevault(&home, Some(&origin), &args)
            .env("KEY", "wv://CI/Deploy/key")
            .output()
            .unwrap();
        ok(&out);
        text(&out.stdout)
    };
    assert_eq!(run(&[]), PUBLIC_KEY);
    assert_eq!(run(&["--reveal-private"]), PRIVATE_KEY);

    let template = home.join("key.tmpl");
    std::fs::write(&template, "{{ wv://CI/Deploy/key }}").unwrap();
    let inject = |extra: &[&str]| {
        let mut args = vec!["inject", "-i", template.to_str().unwrap()];
        args.extend_from_slice(extra);
        let out = wirevault(&home, Some(&origin), &args).output().unwrap();
        ok(&out);
        text(&out.stdout)
    };
    assert_eq!(inject(&[]), PUBLIC_KEY);
    assert_eq!(inject(&["--reveal-private"]), PRIVATE_KEY);
}

#[test]
fn inject_writes_0600_refuses_an_existing_file_and_leaves_nothing_on_an_error() {
    let (origin, _seen) = stub(Server::Live);
    let home = home("inject");
    let template = home.join("app.tmpl");
    std::fs::write(
        &template,
        "db={{ wv://CI/Prod DB/password }}\nhelm={{ .Values.x }}\nkey={{wv://CI/Deploy/key}}\n",
    )
    .unwrap();
    let want = format!("db={SECRET}\nhelm={{{{ .Values.x }}}}\nkey={PUBLIC_KEY}\n");
    let dir = home.join("out");
    std::fs::create_dir_all(&dir).unwrap();
    let output = dir.join("app.env");
    let inject = |extra: &[&str]| {
        let mut args = vec![
            "inject",
            "-i",
            template.to_str().unwrap(),
            "-o",
            output.to_str().unwrap(),
        ];
        args.extend_from_slice(extra);
        wirevault(&home, Some(&origin), &args).output().unwrap()
    };
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;

    let out = inject(&[]);
    ok(&out);
    assert!(out.stdout.is_empty());
    assert_eq!(std::fs::read_to_string(&output).unwrap(), want);
    assert_eq!(mode(&output), 0o600);

    // Exists: refused before any request, the file untouched.
    std::fs::write(&output, "old").unwrap();
    std::fs::set_permissions(&output, std::fs::Permissions::from_mode(0o644)).unwrap();
    let out = inject(&[]);
    assert_eq!(out.status.code(), Some(2));
    assert!(text(&out.stderr).contains("exists; --force replaces it"));
    assert_eq!(std::fs::read_to_string(&output).unwrap(), "old");

    // --force replaces it, 0600 again.
    ok(&inject(&["--force"]));
    assert_eq!(std::fs::read_to_string(&output).unwrap(), want);
    assert_eq!(mode(&output), 0o600);

    // A reference that does not resolve: no file, no temp file, the old
    // one untouched with --force.
    std::fs::write(
        &template,
        "db={{ wv://CI/Prod DB/password }}\nx={{ wv://CI/Nope/password }}\n",
    )
    .unwrap();
    let out = inject(&["--force"]);
    assert_eq!(out.status.code(), Some(5));
    assert!(
        text(&out.stderr).contains("line 2: not_found:"),
        "{}",
        text(&out.stderr)
    );
    assert_eq!(std::fs::read_to_string(&output).unwrap(), want);
    std::fs::remove_file(&output).unwrap();
    let out = inject(&[]);
    assert_eq!(out.status.code(), Some(5));
    assert_eq!(
        std::fs::read_dir(&dir).unwrap().count(),
        0,
        "nothing left behind"
    );

    // Without -o: stdout, exactly.
    std::fs::write(&template, "pw={{ wv://CI/Prod DB/password }}").unwrap();
    let out = wirevault(
        &home,
        Some(&origin),
        &["inject", "-i", template.to_str().unwrap()],
    )
    .output()
    .unwrap();
    ok(&out);
    assert_eq!(text(&out.stdout), format!("pw={SECRET}"));
}

#[test]
fn item_list_names_items_and_fields_but_never_a_value() {
    let (origin, _seen) = stub(Server::Live);
    let home = home("item-list");
    for json in [false, true] {
        let args: &[&str] = if json {
            &["item", "list", "--json"]
        } else {
            &["item", "list"]
        };
        let out = wirevault(&home, Some(&origin), args).output().unwrap();
        ok(&out);
        let stdout = text(&out.stdout);
        for name in [
            "Prod DB", "Deploy", "CI", "Acme", "password", "username", "i1", "i2", "login",
            "sshKey",
        ] {
            assert!(stdout.contains(name), "{name} in {stdout}");
        }
        for value in [SECRET, PUBLIC_KEY, "OPENSSH", "user ci"] {
            assert!(!stdout.contains(value), "{value} in {stdout}");
        }
        if json {
            let rows: serde_json::Value = serde_json::from_str(&stdout).unwrap();
            assert_eq!(rows.as_array().unwrap().len(), 2);
            assert_eq!(rows[0]["vault"], "Acme/CI");
        }
    }
}

#[test]
fn item_get_shows_values_by_the_rules_of_read() {
    let (origin, _seen) = stub(Server::Live);
    let home = home("item-get");
    let get = |args: &[&str]| {
        let out = wirevault(&home, Some(&origin), args).output().unwrap();
        ok(&out);
        text(&out.stdout)
    };
    let login = get(&["item", "get", "wv://CI/Prod DB"]);
    assert!(login.contains(&format!("password: {SECRET}\n")), "{login}");
    assert!(login.contains("username: ci\n"), "{login}");
    let key = get(&["item", "get", "wv://Acme/CI/Deploy", "--json"]);
    assert!(
        key.contains(PUBLIC_KEY) && !key.contains("OPENSSH"),
        "{key}"
    );
    let json: serde_json::Value = serde_json::from_str(&key).unwrap();
    assert_eq!(json["fields"][0]["value"], PUBLIC_KEY);
    let private = get(&["item", "get", "wv://CI/i2", "--json", "--reveal-private"]);
    let json: serde_json::Value = serde_json::from_str(&private).unwrap();
    assert_eq!(json["fields"][0]["value"], PRIVATE_KEY);

    let out = wirevault(&home, Some(&origin), &["item", "get", "wv://CI/Nope"])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(5));
    assert!(out.stdout.is_empty());
}

#[test]
fn generate_prints_only_the_password_with_the_options() {
    let home = home("generate");
    let run = |args: &[&str]| wirevault(&home, None, args).output().unwrap();
    let out = run(&["generate"]);
    ok(&out);
    // Not a terminal: no line break.
    assert_eq!(out.stdout.len(), 20);
    let out = run(&[
        "generate",
        "--length",
        "40",
        "--no-symbols",
        "--no-upper",
        "--no-lower",
    ]);
    ok(&out);
    assert!(out.stdout.len() == 40 && out.stdout.iter().all(u8::is_ascii_digit));
    let out = run(&[
        "generate",
        "--passphrase",
        "--words",
        "4",
        "--separator",
        ".",
        "--capitalize",
    ]);
    ok(&out);
    let phrase = text(&out.stdout);
    assert_eq!(phrase.split('.').count(), 4, "{phrase}");
    assert!(out.stderr.is_empty());
    for args in [
        &["generate", "--length", "3"][..],
        &[
            "generate",
            "--no-lower",
            "--no-upper",
            "--no-digits",
            "--no-symbols",
        ],
        &["generate", "--words", "4"],
        &["generate", "--passphrase", "--length", "30"],
        &["generate", "--passphrase", "--separator", ""],
    ] {
        let out = run(args);
        assert_eq!(out.status.code(), Some(2), "{args:?}");
        assert!(out.stdout.is_empty(), "{args:?}");
    }
}

/// Signed in (standalone) to `origin` with the stub's session token.
fn signed_in(home: &Path, origin: &str) {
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
}

fn breach(home: &Path, password: &str, token: bool) -> Output {
    let mut command = wirevault(home, None, &["breach", "check"]);
    if token {
        command.env("WIREVAULT_TOKEN", vector()["token"].as_str().unwrap());
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(password.as_bytes())
        .unwrap();
    child.wait_with_output().unwrap()
}

#[test]
fn breach_check_sends_only_the_hash_prefix() {
    let (origin, seen) = stub(Server::Live);
    let home = home("breach");
    signed_in(&home, &origin);
    let out = breach(&home, "password\n", false);
    ok(&out);
    assert_eq!(
        text(&out.stdout),
        "found 9545824 times in known data breaches: do not use this password\n"
    );
    assert_eq!(requests(&seen), ["GET /api/v1/breach/range/5BAA6 "]);
    let out = breach(&home, "correct horse battery staple", false);
    ok(&out);
    assert_eq!(text(&out.stdout), "not found in known data breaches\n");
    let sent = requests(&seen).join("\n");
    assert!(
        !sent.contains("correct horse") && !sent.contains("1E4C9B93"),
        "{sent}"
    );

    // The token mode: refused, nothing sent.
    let out = breach(&home, "password\n", true);
    assert_eq!(out.status.code(), Some(6));
    assert!(text(&out.stderr).contains("automation account cannot use the leak check"));
    assert_eq!(requests(&seen), Vec::<String>::new());

    // Not signed in: 3; no password: 2.
    assert_eq!(
        breach(&common::home("breach-none"), "password\n", false)
            .status
            .code(),
        Some(3)
    );
    assert_eq!(breach(&home, "", false).status.code(), Some(2));
}
