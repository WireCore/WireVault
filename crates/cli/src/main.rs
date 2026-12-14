//! `wirevault`: the WireVault CLI.
//!
//! - `login`, `logout`, `unlock`, `lock`, `status`: the CLI's own session and
//!   unlock (standalone mode). Messages on stderr; stdout carries only what a
//!   command outputs, a secret only in `unlock`'s export line. Exit codes:
//!   [`api::cli_exit_code`].
//! - `read`: one value of a `wv://` reference on stdout, nothing else;
//!   attached to the desktop app, in standalone mode or, with
//!   `WIREVAULT_TOKEN`, as an automation account (`mode.rs`).
//! - `provision`: the organisation's provisioner (phase 2c2). It confirms the
//!   `team_key` requests of members with team keys it opened itself. One log
//!   line per event on stdout; never a key, token or envelope.

mod api;
mod config;
mod desktop;
mod keyfile;
mod keys;
mod login;
mod mode;
mod provision;
mod read;
mod reference;
mod session;
mod status;
mod sync;
mod token;

use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use clap::{Args, Parser, Subcommand};
use wirevault_core::crypto::generate_key_pair;

use api::{Client, Error, cli_exit_code, exit_code};
use config::Config;
use keyfile::KeyFile;
use mode::Mode;
use provision::OwnKeys;

#[derive(Parser)]
#[command(name = "wirevault", version)]
struct Cli {
    /// Allows plain http to any server, not only to this machine and private
    /// addresses: tokens and keys then travel unencrypted.
    // Boolish: `WIREVAULT_INSECURE_HTTP=1` (or yes, true, on) counts.
    #[arg(
        long,
        global = true,
        env = "WIREVAULT_INSECURE_HTTP",
        value_parser = clap::builder::BoolishValueParser::new()
    )]
    insecure_http: bool,
    /// For `read` and `status`: the mode, instead of the first that works
    /// of a token in WIREVAULT_TOKEN, the unlocked desktop app, standalone.
    #[arg(long, global = true, value_enum)]
    mode: Option<Mode>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Signs in to a WireVault server through its web app.
    Login {
        /// The server, e.g. https://vault.example.com (default: the last one).
        #[arg(long)]
        server: Option<String>,
        /// Shows the sign-in page's address and asks for the code it shows,
        /// instead of opening a browser (over SSH).
        #[arg(long)]
        no_browser: bool,
    },
    /// Ends the session on the server and deletes it here.
    Logout,
    /// Unlocks with the master password and prints
    /// `export WIREVAULT_SESSION=…` for this shell.
    Unlock {
        /// Reads the master password from the first line of stdin.
        #[arg(long)]
        password_stdin: bool,
        /// Prints only the session key.
        #[arg(long)]
        raw: bool,
    },
    /// Locks: every WIREVAULT_SESSION stops working.
    Lock,
    /// Shows the mode and, for it, the desktop app's account, the server
    /// and whether the CLI is signed in and unlocked; exit code 0 ready,
    /// 3 not signed in or the desktop app not reachable, 4 locked.
    Status,
    /// Prints the value a reference names, e.g. `wv://Vault/Item/password`
    /// (`wv://Org/Vault/Item/field` for an org vault). Encode `/`, `?` and
    /// `%` in a name (`%2F`, `%3F`, `%25`); `?attribute=totp` gives the
    /// current one-time code. A line break follows only on a terminal.
    /// With WIREVAULT_TOKEN as an automation account; that requires
    /// WIREVAULT_SERVER, the server that issued the token. Attached to the
    /// desktop app, after your approval there.
    Read {
        reference: String,
        /// For an SSH key: the private key instead of the public key.
        #[arg(long)]
        reveal_private: bool,
    },
    /// Confirms team key requests of the organisation's members.
    Provision(Provision),
}

#[derive(Args)]
#[command(args_conflicts_with_subcommands = true)]
struct Provision {
    #[command(subcommand)]
    init: Option<Init>,
    #[arg(
        long,
        global = true,
        env = "WIREVAULT_KEY_FILE",
        default_value = "/run/secrets/wirevault-provisioner"
    )]
    key_file: PathBuf,
    /// Seconds between two rounds.
    #[arg(
        long,
        env = "WIREVAULT_INTERVAL",
        default_value_t = 10,
        value_parser = clap::value_parser!(u64).range(2..)
    )]
    interval: u64,
}

#[derive(Subcommand)]
enum Init {
    /// Sets the provisioner up once with its setup token and writes the key file.
    Init {
        #[arg(long)]
        server: String,
        #[arg(long)]
        token: String,
    },
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let command = match cli.command {
        Command::Provision(args) => return provision(args, cli.insecure_http),
        command => command,
    };
    match standalone(command, cli.insecure_http, cli.mode) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::from(cli_exit_code(&error))
        }
    }
}

fn standalone(command: Command, insecure_http: bool, mode: Option<Mode>) -> Result<(), Error> {
    let mut config = Config::load()?;
    match command {
        Command::Login { server, no_browser } => {
            login::login(&mut config, server.as_deref(), no_browser, insecure_http)
        }
        Command::Logout => session::logout(&config),
        Command::Unlock {
            password_stdin,
            raw,
        } => session::unlock(&config, password_stdin, raw),
        Command::Lock => session::lock(&config),
        Command::Read {
            reference,
            reveal_private,
        } => read::read(&config, &reference, reveal_private, insecure_http, mode),
        Command::Status => status::status(&config, mode, insecure_http),
        Command::Provision(_) => unreachable!("handled in main"),
    }
}

fn provision(args: Provision, insecure_http: bool) -> ExitCode {
    let result = match args.init {
        Some(Init::Init { server, token }) => init(&server, &token, &args.key_file, insecure_http),
        None => run(
            &args.key_file,
            Duration::from_secs(args.interval),
            insecure_http,
        ),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::from(exit_code(&error).unwrap_or(1))
        }
    }
}

fn init(server: &str, token: &str, path: &Path, insecure_http: bool) -> Result<(), Error> {
    let pair =
        generate_key_pair().map_err(|_| Error::Other("cannot create the account key".into()))?;
    // The address rule (warning on stderr: stdout is the event log), then,
    // before the token is spent (it works only once): the file must be ours.
    let server = &api::check_server(server, insecure_http)?;
    let out = keyfile::create_new(path)?;
    let done = Client::setup(server, token, &B64.encode(pair.public)).inspect_err(|_| {
        // Still empty: a retry must not find it.
        let _ = std::fs::remove_file(path);
    })?;
    let file = KeyFile {
        version: 1,
        server: server.into(),
        user_id: done.user_id,
        org_id: done.org_id,
        member_id: done.member_id,
        api_token: done.api_token,
        private_key: pair.private,
    };
    keyfile::write(out, &file)?;
    println!(
        "set up provisioner org={} member={}",
        file.org_id, file.member_id
    );
    // Creates the membership key and prints its fingerprint.
    provision::ensure_membership_key(&mut Client::new(&file), &file)?;
    Ok(())
}

/// Rounds every `interval` until SIGTERM or SIGINT; ends earlier only on an
/// error with an exit code.
fn run(path: &Path, interval: Duration, insecure_http: bool) -> Result<(), Error> {
    let file = keyfile::read(path)?;
    api::check_server(&file.server, insecure_http)?;
    let (stop, stopped) = mpsc::channel();
    ctrlc::set_handler(move || {
        api::STOP.store(true, Ordering::Relaxed);
        let _ = stop.send(());
    })
    .map_err(|_| Error::Other("cannot install the signal handler".into()))?;
    let mut client = Client::new(&file);
    let mut own = None;
    loop {
        let result = round(&mut client, &file, &mut own);
        // A stop makes the round's next request fail: not an error.
        if api::STOP.load(Ordering::Relaxed) {
            println!("stopped");
            return Ok(());
        }
        if let Err(error) = result {
            if exit_code(&error).is_some() {
                return Err(error);
            }
            println!("error {error}");
        }
        if stopped.recv_timeout(interval) != Err(RecvTimeoutError::Timeout) {
            println!("stopped");
            return Ok(());
        }
    }
}

fn round(client: &mut Client, file: &KeyFile, own: &mut Option<OwnKeys>) -> Result<(), Error> {
    let requests = client.key_requests()?;
    let own = match own.take() {
        Some(keys) if !provision::needs_sync(&requests, &keys) => own.insert(keys),
        _ => own.insert(provision::ensure_membership_key(client, file)?),
    };
    for (id, envelope) in provision::confirm(&requests, own) {
        match client.fulfil(&id, &envelope) {
            Ok(()) => {
                if let Some(r) = requests.iter().find(|r| r.id == id) {
                    println!(
                        "confirmed team_key team={} member={}",
                        r.team.as_ref().map_or("", |t| &t.id),
                        r.member.as_ref().map_or("", |m| &m.member_id)
                    );
                }
            }
            // Gone meanwhile (KR-GONE, KR-NF): nothing left to do.
            Err(Error::Http {
                status: status @ (404 | 409),
                code,
            }) => println!("skipped request={id} status={status} code={code}"),
            Err(error) => return Err(error),
        }
    }
    Ok(())
}
