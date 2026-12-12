//! `wirevault provision`: the organisation's provisioner (phase 2c2). It
//! confirms the `team_key` requests of members with team keys it opened
//! itself. One log line per event on stdout; never a key, token or envelope.

mod api;
mod keyfile;
mod provision;

use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use clap::{Args, Parser, Subcommand};
use wirevault_core::crypto::generate_key_pair;

use api::{Client, Error, exit_code};
use keyfile::KeyFile;
use provision::OwnKeys;

#[derive(Parser)]
#[command(name = "wirevault", version)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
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
    let Command::Provision(args) = Cli::parse().command;
    let result = match args.init {
        Some(Init::Init { server, token }) => init(&server, &token, &args.key_file),
        None => run(&args.key_file, Duration::from_secs(args.interval)),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::from(exit_code(&error).unwrap_or(1))
        }
    }
}

/// On stderr: stdout is the event log.
fn warn_insecure(server: &str) {
    if let Some(warning) = api::insecure_server_warning(server) {
        eprintln!("{warning}");
    }
}

fn init(server: &str, token: &str, path: &Path) -> Result<(), Error> {
    let pair =
        generate_key_pair().map_err(|_| Error::Other("cannot create the account key".into()))?;
    // Before the token is spent (it works only once): the file must be ours.
    let out = keyfile::create_new(path)?;
    let server = server.trim_end_matches('/');
    warn_insecure(server);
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
fn run(path: &Path, interval: Duration) -> Result<(), Error> {
    let file = keyfile::read(path)?;
    warn_insecure(&file.server);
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
