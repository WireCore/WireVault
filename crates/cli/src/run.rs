//! `wirevault run [--env-file <file>]… [--no-masking] -- <command>…`: the
//! command with its references resolved into its environment.
//!
//! A variable is a reference when its whole value is a `wv://` reference:
//! in the current environment, or in an env file (`KEY=value` lines, `#`
//! comments, an optional `export `, one pair of quotes stripped; a file's
//! value wins over the environment's, on Windows also over a variable whose
//! name differs only in case). Every reference is resolved before
//! the command starts; one that fails ends `run` with its exit code and
//! the command never starts.
//!
//! The command's stdout and stderr go through a [`Masker`] each, so a value
//! it prints comes out as `<concealed by WireVault>` (see `mask.rs` for what
//! is and is not recognised). `--no-masking` hands it the terminal. Its exit
//! code is passed through; on Unix a death by signal is `128 + signal`, and
//! SIGINT and SIGTERM sent to `wirevault` are forwarded to it.

use std::ffi::OsString;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};

use zeroize::Zeroizing;

use crate::api::Error;
use crate::config::Config;
use crate::mask::{MIN_LEN, Masker};
use crate::mode::Mode;
use crate::read;
use crate::reference::{Reference, SCHEME};
use crate::session::SESSION_VAR;
use crate::token::TOKEN_VAR;

/// Runs `command` after resolving its references; returns the exit code
/// for `wirevault` to end with.
pub fn run(
    config: &Config,
    env_files: &[PathBuf],
    masking: bool,
    reveal_private: bool,
    command: &[OsString],
    insecure_http: bool,
    forced: Option<Mode>,
) -> Result<i32, Error> {
    let mut vars: Vec<(String, Zeroizing<String>)> = std::env::vars_os()
        .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
        .filter(|(_, v)| v.starts_with(SCHEME))
        .map(|(k, v)| (k, Zeroizing::new(v)))
        .collect();
    for path in env_files {
        for (key, value) in env_file(path)? {
            set_var(&mut vars, key, value, cfg!(windows));
        }
    }
    let mut env = Vec::new();
    let mut references = Vec::new();
    for (key, value) in vars {
        if value.starts_with(SCHEME) {
            references.push((
                key.clone(),
                Reference::parse(&value).map_err(|e| Error::from(e).about(&key))?,
            ));
        } else {
            env.push((key, value));
        }
    }
    let values = if references.is_empty() {
        Vec::new()
    } else {
        read::read_all(
            read::source(config, insecure_http, forced)?,
            &references,
            reveal_private,
        )?
    };

    let (program, args) = command.split_first().expect("clap requires the command");
    let mut child = Command::new(program);
    child.args(args);
    for (key, value) in &env {
        child.env(key, value.as_str());
    }
    for ((key, _), value) in references.iter().zip(&values) {
        child.env(key, value.as_str());
    }
    let status = if masking {
        // The CLI's own credentials, as the command sees them, stay in its
        // environment (a nested `wirevault read`) but never show. At least
        // 4 bytes, so they never add to the warning's count.
        let own = [TOKEN_VAR, SESSION_VAR].map(|name| match env.iter().find(|(k, _)| k == name) {
            Some((_, value)) => value.clone(),
            None => Zeroizing::new(std::env::var(name).unwrap_or_default()),
        });
        let all: Vec<&str> = values
            .iter()
            .map(|v| v.as_str())
            .chain(
                own.iter()
                    .map(|v| v.as_str())
                    .filter(|v| v.len() >= MIN_LEN),
            )
            .collect();
        let masker = Masker::new(&all);
        if masker.skipped() > 0 {
            eprintln!(
                "warning: {} value(s) or line(s) of values shorter than {MIN_LEN} bytes \
                 are not masked in the output",
                masker.skipped()
            );
        }
        run_with(
            child,
            Some((&masker, &mut io::stdout(), &mut io::stderr())),
            true,
        )
    } else {
        run_with(child, None, true)
    }
    .map_err(|e| {
        Error::Other(format!(
            "cannot run {}: {}",
            Path::new(program).display(),
            e.kind()
        ))
    })?;
    Ok(exit_code(status))
}

/// Runs `command` to its end. With `masked`, its stdout and stderr go
/// through the masker into the two writers, each stream on its own thread;
/// without, it inherits them. stdin is what `command` sets, by default
/// inherited (an MCP server sets its own, never its stdio stream).
///
/// `forward_signals`: on Unix, SIGINT and SIGTERM are caught just before the
/// command starts and forwarded to it; a SIGINT only when a process sent it
/// or it cannot have come from the terminal, which sends a Ctrl-C to the
/// command itself. On Windows Ctrl-C reaches the command
/// through the shared console and is ignored here, so the masking goes on
/// until the command ends. Meant for a process that ends with the command.
pub fn run_with(
    mut command: Command,
    masked: Option<(&Masker, &mut (dyn Write + Send), &mut (dyn Write + Send))>,
    forward_signals: bool,
) -> io::Result<ExitStatus> {
    // Caught before the spawn: a signal right after it is not lost.
    let caught = if forward_signals {
        signals::catch()
    } else {
        None
    };
    let Some((masker, out, err)) = masked else {
        let mut child = command.spawn()?;
        if let Some(caught) = caught {
            signals::forward(caught, child.id());
        }
        return child.wait();
    };
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    if let Some(caught) = caught {
        signals::forward(caught, child.id());
    }
    let child_out = child.stdout.take().expect("piped");
    let child_err = child.stderr.take().expect("piped");
    std::thread::scope(|scope| {
        // A write error ends its copy; the command then gets a broken pipe.
        scope.spawn(|| masker.copy(child_out, out));
        scope.spawn(|| masker.copy(child_err, err));
        child.wait()
    })
}

/// The exit code `status` stands for: the command's own, or on Unix
/// `128 + signal` for a death by signal.
pub fn exit_code(status: ExitStatus) -> i32 {
    #[cfg(unix)]
    if let Some(signal) = std::os::unix::process::ExitStatusExt::signal(&status) {
        return 128 + signal;
    }
    status.code().unwrap_or(1)
}

/// `key` set to `value` in `vars`, in place of an earlier pair of that key.
/// `ignore_case`: keys that differ only in case are one (Windows).
fn set_var(
    vars: &mut Vec<(String, Zeroizing<String>)>,
    key: String,
    value: Zeroizing<String>,
    ignore_case: bool,
) {
    // Windows compares variable names without case; ASCII folding matches
    // it for every real name.
    vars.retain(|(k, _)| {
        if ignore_case {
            !k.eq_ignore_ascii_case(&key)
        } else {
            *k != key
        }
    });
    vars.push((key, value));
}

/// The pairs of an env file. A malformed line is a usage error naming the
/// file and line, never its content.
fn env_file(path: &Path) -> Result<Vec<(String, Zeroizing<String>)>, Error> {
    let text = Zeroizing::new(
        std::fs::read_to_string(path)
            .map_err(|e| Error::Config(format!("cannot read {}: {}", path.display(), e.kind())))?,
    );
    parse_env(&text).map_err(|line| {
        Error::Config(format!(
            "{} line {line}: expected KEY=value",
            path.display()
        ))
    })
}

/// `KEY=value` per line; `Err(line number)` for one that is not.
fn parse_env(text: &str) -> Result<Vec<(String, Zeroizing<String>)>, usize> {
    let mut pairs = Vec::new();
    for (i, line) in text.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line);
        let (key, value) = line.split_once('=').ok_or(i + 1)?;
        let key = key.trim();
        if key.is_empty() || key.contains(char::is_whitespace) {
            return Err(i + 1);
        }
        let value = value.trim();
        let value = ['"', '\'']
            .iter()
            .find_map(|q| value.strip_prefix(*q)?.strip_suffix(*q))
            .unwrap_or(value);
        pairs.push((key.to_owned(), Zeroizing::new(value.to_owned())));
    }
    Ok(pairs)
}

#[cfg(unix)]
mod signals {
    use nix::sys::signal::{Signal, kill};
    use nix::unistd::{Pid, getpgrp, tcgetpgrp};
    use signal_hook::consts::{SIGINT, SIGTERM};
    use signal_hook::iterator::SignalsInfo;
    use signal_hook::iterator::exfiltrator::WithOrigin;

    pub type Caught = SignalsInfo<WithOrigin>;

    /// Catches SIGINT and SIGTERM from here on. `None` if they cannot be
    /// caught: nothing is forwarded then, the command runs regardless.
    pub fn catch() -> Option<Caught> {
        SignalsInfo::new([SIGINT, SIGTERM]).ok()
    }

    /// Sends the caught signals on to `child` from a thread, also those that
    /// came before this call.
    pub fn forward(mut signals: Caught, child: u32) {
        let pid = Pid::from_raw(child as i32);
        std::thread::spawn(move || {
            for origin in signals.forever() {
                // A Ctrl-C of the terminal has no sending process and
                // reaches the command itself; a `kill` reaches only us.
                if origin.signal == SIGINT && origin.process.is_none() && from_terminal() {
                    continue;
                }
                if let Ok(signal) = Signal::try_from(origin.signal) {
                    let _ = kill(pid, signal);
                }
            }
        });
    }

    /// In the terminal's foreground group a Ctrl-C reaches the command
    /// directly; sending it on would deliver it twice.
    fn from_terminal() -> bool {
        let own = getpgrp();
        tcgetpgrp(std::io::stdin()) == Ok(own)
            || tcgetpgrp(std::io::stdout()) == Ok(own)
            || tcgetpgrp(std::io::stderr()) == Ok(own)
    }
}

#[cfg(windows)]
mod signals {
    pub type Caught = ();

    /// Ctrl-C reaches the command through the console; here it is ignored.
    pub fn catch() -> Option<Caught> {
        // Set once per process; a second `run_with` keeps the first.
        let _ = ctrlc::set_handler(|| {});
        Some(())
    }

    pub fn forward(_caught: Caught, _child: u32) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_files_take_pairs_comments_export_and_quotes() {
        let text = "# db\n\nDB_PASS=wv://CI/Prod DB/password\nexport  A = 'x=y'\nB=\"q\"\nC=\nD='unbalanced\"\n";
        assert_eq!(
            parse_env(text).unwrap(),
            [
                ("DB_PASS", "wv://CI/Prod DB/password"),
                ("A", "x=y"),
                ("B", "q"),
                ("C", ""),
                ("D", "'unbalanced\""),
            ]
            .map(|(k, v)| (k.to_owned(), Zeroizing::new(v.to_owned())))
        );
        assert_eq!(parse_env("A=1\nhunter2\n"), Err(2));
        assert_eq!(parse_env("=x"), Err(1));
        assert_eq!(parse_env("A B=x"), Err(1));
    }

    #[test]
    fn keys_that_differ_only_in_case_are_one_where_the_system_ignores_case() {
        let pair = |k: &str, v: &str| (k.to_owned(), Zeroizing::new(v.to_owned()));
        let start = || vec![pair("Db", "wv://CI/Prod DB/password"), pair("A", "1")];
        let mut vars = start();
        set_var(&mut vars, "DB".into(), Zeroizing::new("plain".into()), true);
        assert_eq!(vars, [pair("A", "1"), pair("DB", "plain")]);
        let mut vars = start();
        set_var(
            &mut vars,
            "DB".into(),
            Zeroizing::new("plain".into()),
            false,
        );
        assert_eq!(vars, [start(), vec![pair("DB", "plain")]].concat());
    }

    #[cfg(unix)]
    mod unix {
        use super::*;

        const SECRET: &str = "s3cr3t-db-password";

        fn sh(script: &str) -> Command {
            let mut command = Command::new("sh");
            command.args(["-c", script]).env("SECRET", SECRET);
            command
        }

        /// stdout and stderr of `script`, masked for `SECRET`.
        fn masked(script: &str) -> (i32, String, String) {
            let masker = Masker::new(&[SECRET]);
            let (mut out, mut err) = (Vec::new(), Vec::new());
            let status = run_with(sh(script), Some((&masker, &mut out, &mut err)), false).unwrap();
            let text = |b: Vec<u8>| String::from_utf8(b).unwrap();
            (exit_code(status), text(out), text(err))
        }

        #[test]
        fn a_value_written_byte_by_byte_is_masked_on_stdout() {
            // One write per byte, with pauses: the reads see the pieces.
            let (code, out, err) = masked(
                r#"printf 'value: '; i=0; while [ $i -lt ${#SECRET} ]; do
                     printf '%s' "$(printf '%s' "$SECRET" | cut -c$((i+1)))"; sleep 0.01; i=$((i+1)); done
                   echo; echo done"#,
            );
            assert_eq!(code, 0, "{err}");
            assert_eq!(out, "value: <concealed by WireVault>\ndone\n");
            assert!(!out.contains(SECRET));
            assert_eq!(err, "");
        }

        #[test]
        fn a_value_in_an_error_message_is_masked_on_stderr() {
            let (code, out, err) = masked(
                r#"echo "starting"; echo "error: login failed for password '$SECRET'" >&2; exit 3"#,
            );
            assert_eq!(code, 3);
            assert_eq!(out, "starting\n");
            assert_eq!(
                err,
                "error: login failed for password '<concealed by WireVault>'\n"
            );
        }

        #[test]
        fn the_exit_code_and_a_death_by_signal_come_through() {
            assert_eq!(masked("exit 0").0, 0);
            assert_eq!(masked("exit 42").0, 42);
            assert_eq!(masked("kill -TERM $$").0, 128 + 15);
            assert_eq!(masked("kill -KILL $$").0, 128 + 9);
            let unmasked = run_with(sh("exit 7"), None, false).unwrap();
            assert_eq!(exit_code(unmasked), 7);
        }
    }
}
