//! `wirevault`: the WireVault CLI.
//!
//! - `login`, `logout`, `unlock`, `lock`, `status`: the CLI's own session and
//!   unlock (standalone mode). Messages on stderr; stdout carries only what a
//!   command outputs, a secret only in `unlock`'s export line. Exit codes:
//!   [`api::cli_exit_code`].
//! - `read`: one value of a `wv://` reference on stdout, nothing else;
//!   attached to the desktop app, in standalone mode or, with
//!   `WIREVAULT_TOKEN`, as an automation account (`mode.rs`).
//! - `run`, `inject`: references resolved into a command's environment
//!   (its output masked) or into a template; `item list|get`, `generate`,
//!   `breach check`.
//! - `item create|edit|delete`: writing, in standalone mode only.
//! - `ssh-agent`: an SSH agent for the named keys (`agent.rs`), standalone
//!   or token mode.
//! - `mcp`: a local MCP server over stdio that hands out references, not
//!   values (`mcp/`).
//! - `provision`: the organisation's provisioner (phase 2c2). It confirms the
//!   `team_key` requests of members with team keys it opened itself. One log
//!   line per event on stdout; never a key, token or envelope.

mod agent;
mod api;
mod attachment;
mod breach;
mod config;
mod desktop;
mod generate;
mod inject;
mod item;
mod item_write;
mod keyfile;
mod keys;
mod login;
mod mask;
mod mcp;
mod mode;
mod provision;
mod read;
mod reference;
mod run;
mod session;
mod status;
mod sync;
mod token;

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use clap::{Args, Parser, Subcommand};
use wirevault_core::crypto::generate_key_pair;
use wirevault_core::generator::{PassphraseOptions, PasswordOptions};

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
    /// The mode, instead of the first that works of a token in
    /// WIREVAULT_TOKEN, the unlocked desktop app, standalone.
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
    /// Runs a command with the references in its environment resolved:
    /// every variable whose whole value is a wv:// reference, from this
    /// environment or an env file. All are resolved before it starts. Its
    /// output shows `<concealed by WireVault>` for each value (not for
    /// values under 4 bytes, nor for values it transforms); its exit code
    /// is passed through.
    Run {
        /// `KEY=value` lines; values that are references are resolved.
        /// Wins over the environment; may be given more than once.
        #[arg(long)]
        env_file: Vec<PathBuf>,
        /// Hands the command the terminal: its output is not masked.
        #[arg(long)]
        no_masking: bool,
        /// For an SSH key: the private key instead of the public key.
        #[arg(long)]
        reveal_private: bool,
        /// The command and its arguments, after `--`.
        #[arg(required = true, trailing_var_arg = true, allow_hyphen_values = true)]
        command: Vec<OsString>,
    },
    /// Fills a template: each `{{ wv://… }}` becomes its value. The output
    /// file gets mode 0600 and is written whole or not at all.
    Inject {
        /// The template (default: stdin).
        #[arg(short, long)]
        input: Option<PathBuf>,
        /// The output file (default: stdout).
        #[arg(short, long)]
        output: Option<PathBuf>,
        /// Replaces an existing output file.
        #[arg(long, requires = "output")]
        force: bool,
        /// For an SSH key: the private key instead of the public key.
        #[arg(long)]
        reveal_private: bool,
    },
    /// Lists, shows, creates, changes or deletes items.
    #[command(subcommand)]
    Item(ItemCommand),
    /// Prints a random password (or passphrase), with the web app's
    /// defaults: 20 characters of all classes; 5 words joined by `-`.
    Generate(GenerateArgs),
    /// Checks a password against known data breaches.
    #[command(subcommand)]
    Breach(BreachCommand),
    /// Serves the named SSH keys, and only them, as an SSH agent in the
    /// foreground (standalone or token mode; the desktop app has its own).
    /// Prints `export SSH_AUTH_SOCK=…` (Windows: the pipe) on stdout. Ends
    /// on Ctrl-C or SIGTERM (exit code 0), `wirevault lock` (4) or the end
    /// of the token session (3).
    SshAgent {
        /// An SSH key: `wv://<vault>/<item>` (the item's one SSH key field)
        /// or `wv://<vault>/<item>/<field>`, `<org>/` in front for an org
        /// vault. Repeatable.
        #[arg(long = "key", value_name = "REFERENCE", required = true)]
        keys: Vec<String>,
        /// The socket to listen on (Windows: a pipe `\\.\pipe\…`) instead
        /// of `$XDG_RUNTIME_DIR/wirevault/cli-ssh-agent.sock` (else
        /// `~/.wirevault/`; Windows `\\.\pipe\wirevault-cli-ssh-agent`).
        #[arg(long)]
        socket: Option<PathBuf>,
        /// Asks on the terminal before each signature; without a terminal
        /// every signature is refused.
        #[arg(long)]
        confirm: bool,
    },
    /// Serves an MCP client (an AI assistant) over stdio: it finds items
    /// and gets wv:// references, never values; it runs commands and fills
    /// files with them. Keep the client's approval of each tool call on.
    /// Every call is logged to `<config>/wirevault/mcp-audit.log`.
    Mcp,
    /// Confirms team key requests of the organisation's members.
    Provision(Provision),
}

#[derive(Subcommand)]
enum ItemCommand {
    /// Title, id, vault, type and field names of every item; never a value.
    List {
        #[arg(long)]
        json: bool,
    },
    /// An item's fields with their values, e.g. `wv://Vault/Item`
    /// (`wv://Org/Vault/Item`), by the rules of `read`: never a passkey, an
    /// SSH key's private key only with --reveal-private.
    Get {
        reference: String,
        #[arg(long)]
        json: bool,
        /// For an SSH key: the private key instead of the public key.
        #[arg(long)]
        reveal_private: bool,
        /// Values exactly as stored: control characters (terminal escape
        /// sequences) are otherwise shown escaped, e.g. `\u{1b}`.
        #[arg(long)]
        raw: bool,
    },
    /// Creates an item and prints its id (standalone mode only).
    Create {
        /// The vault: its name or id, `<org>/<vault>` for an org vault
        /// (encode `/` in a name as %2F). Needs the role write or manage.
        #[arg(long)]
        vault: String,
        /// login, note, card, identity, sshKey or apiCredential.
        #[arg(long = "type")]
        kind: String,
        #[arg(long)]
        title: String,
        #[command(flatten)]
        fields: FieldArgs,
    },
    /// Changes the title or the named fields of an item, e.g. `wv://Vault/Item`
    /// or its id; every other field stays as it is (standalone mode only).
    Edit {
        reference: String,
        #[arg(long)]
        title: Option<String>,
        #[command(flatten)]
        fields: FieldArgs,
    },
    /// Moves an item to the trash, e.g. `wv://Vault/Item` or its id
    /// (standalone mode only).
    Delete {
        reference: String,
        /// Without asking; required when stdin is no terminal.
        #[arg(long)]
        yes: bool,
    },
    /// The attachments of an item.
    #[command(subcommand)]
    Attachment(AttachmentCommand),
}

#[derive(Subcommand)]
enum AttachmentCommand {
    /// Writes an attachment of an item, e.g. `wv://Vault/Item cert.pem`, to
    /// a file (mode 0600), whole or not at all (standalone or token mode;
    /// the desktop mode cannot transfer files).
    Get {
        reference: String,
        /// The attachment's name or id; an id wins, a name must be unique.
        attachment: String,
        /// The file to write.
        #[arg(short, long)]
        output: PathBuf,
        /// Replaces an existing file.
        #[arg(long)]
        force: bool,
    },
}

#[derive(Args)]
struct FieldArgs {
    /// `<name>=<value>` sets the field with that id or label;
    /// `<name>:<type>=<value>` adds a field labelled `<name>`. A value `-`
    /// is read from a hidden prompt, or from stdin when that is no
    /// terminal: never put a secret on the command line. The prompt reads
    /// one line: pipe a multi-line value (`sshKey`, `multiline`) in, e.g.
    /// `--field key=- < id_ed25519`, or use --json. Repeatable.
    #[arg(long = "field", value_name = "NAME[:TYPE]=VALUE")]
    field: Vec<String>,
    /// The fields as a JSON object of `"<name>[:<type>]": <value>` from a
    /// file, or `-` for stdin, instead of --field.
    #[arg(long, value_name = "FILE", conflicts_with = "field")]
    json: Option<PathBuf>,
}

#[derive(Args)]
struct GenerateArgs {
    /// Words from the EFF list instead of characters.
    #[arg(long)]
    passphrase: bool,
    /// Characters, 4 to 128.
    #[arg(long, default_value_t = 20, conflicts_with = "passphrase")]
    length: usize,
    #[arg(long, conflicts_with = "passphrase")]
    no_lower: bool,
    #[arg(long, conflicts_with = "passphrase")]
    no_upper: bool,
    #[arg(long, conflicts_with = "passphrase")]
    no_digits: bool,
    #[arg(long, conflicts_with = "passphrase")]
    no_symbols: bool,
    /// Leaves out 0, O, 1, l and I.
    #[arg(long, conflicts_with = "passphrase")]
    avoid_ambiguous: bool,
    /// Words, 3 to 20.
    #[arg(long, default_value_t = 5, requires = "passphrase")]
    words: usize,
    /// Between the words, at most 3 characters.
    #[arg(long, default_value = "-", requires = "passphrase")]
    separator: String,
    #[arg(long, requires = "passphrase")]
    capitalize: bool,
    /// Appends a digit to one word.
    #[arg(long, requires = "passphrase")]
    include_number: bool,
}

#[derive(Subcommand)]
enum BreachCommand {
    /// Reads a password from stdin (or a hidden prompt) and checks it
    /// through the server's leak check; only 5 characters of its SHA-1 hash
    /// leave this machine. Needs `wirevault login`.
    Check,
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
        Command::Run {
            env_file,
            no_masking,
            reveal_private,
            command,
        } => {
            let code = Config::load().and_then(|config| {
                run::run(
                    &config,
                    &env_file,
                    !no_masking,
                    reveal_private,
                    &command,
                    cli.insecure_http,
                    cli.mode,
                )
            });
            match code {
                Ok(code) => std::process::exit(code),
                Err(error) => {
                    eprintln!("{error}");
                    return ExitCode::from(cli_exit_code(&error));
                }
            }
        }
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
        Command::Inject {
            input,
            output,
            force,
            reveal_private,
        } => inject::inject(
            &config,
            input.as_deref(),
            output.as_deref(),
            force,
            reveal_private,
            insecure_http,
            mode,
        ),
        Command::Item(ItemCommand::List { json }) => item::list(&config, json, insecure_http, mode),
        Command::Item(ItemCommand::Get {
            reference,
            json,
            reveal_private,
            raw,
        }) => item::get(
            &config,
            &reference,
            json,
            reveal_private,
            raw,
            insecure_http,
            mode,
        ),
        Command::Item(ItemCommand::Create {
            vault,
            kind,
            title,
            fields,
        }) => item_write::create(
            &config,
            &vault,
            &kind,
            &title,
            &fields.field,
            fields.json.as_deref(),
            mode,
        ),
        Command::Item(ItemCommand::Edit {
            reference,
            title,
            fields,
        }) => item_write::edit(
            &config,
            &reference,
            title.as_deref(),
            &fields.field,
            fields.json.as_deref(),
            mode,
        ),
        Command::Item(ItemCommand::Delete { reference, yes }) => {
            item_write::delete(&config, &reference, yes, mode)
        }
        Command::Item(ItemCommand::Attachment(AttachmentCommand::Get {
            reference,
            attachment,
            output,
            force,
        })) => attachment::get(
            &config,
            &reference,
            &attachment,
            &output,
            force,
            insecure_http,
            mode,
        ),
        Command::Generate(args) => generate::generate(
            args.passphrase.then(|| PassphraseOptions {
                words: args.words,
                separator: args.separator.clone(),
                capitalize: args.capitalize,
                include_number: args.include_number,
            }),
            PasswordOptions {
                length: args.length,
                lower: !args.no_lower,
                upper: !args.no_upper,
                digits: !args.no_digits,
                symbols: !args.no_symbols,
                avoid_ambiguous: args.avoid_ambiguous,
            },
        ),
        Command::Breach(BreachCommand::Check) => breach::check(&config, mode),
        Command::SshAgent {
            keys,
            socket,
            confirm,
        } => agent::run(config, &keys, socket, confirm, insecure_http, mode),
        Command::Mcp => mcp::run(insecure_http, mode),
        Command::Provision(_) | Command::Run { .. } => unreachable!("handled in main"),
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
