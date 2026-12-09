//! Opens every export with the real tools (ssh-keygen, openssl, puttygen). A missing tool skips
//! its checks with a note on stderr. PPK files are checked with a real signature, since
//! puttygen copies the public blob and would hide a wrong private key.

mod common;

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use wirevault_core::ssh::SshExportFormat::{self, Openssh, Pkcs1, Pkcs8, Ppk3};
use wirevault_core::ssh::{export, import};

const PASS: &str = "interop pw";

fn have(tool: &str, arg: &str) -> bool {
    let ok = Command::new(tool)
        .arg(arg)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok();
    if !ok {
        eprintln!("skipping {tool} checks: not installed");
    }
    ok
}

fn run(cmd: &mut Command) -> Output {
    cmd.output().expect("tool starts")
}

fn ok(out: &Output, what: &str) -> String {
    assert!(
        out.status.success(),
        "{what}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// "type base64" of an OpenSSH public key line, without the comment.
fn type_and_key(line: &str) -> String {
    line.split_whitespace()
        .take(2)
        .collect::<Vec<_>>()
        .join(" ")
}

fn write(dir: &Path, name: &str, content: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.join(name);
    fs::write(&path, content).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    path
}

fn ssh_public(file: &Path, pass: &str) -> String {
    let out = run(Command::new("ssh-keygen")
        .arg("-y")
        .arg("-P")
        .arg(pass)
        .arg("-f")
        .arg(file));
    type_and_key(&ok(&out, &format!("ssh-keygen -y {}", file.display())))
}

/// Signs with `key` and verifies against our public key.
fn sign_and_verify(dir: &Path, key: &Path, public: &str) {
    let msg = write(dir, "msg", "interop message\n");
    ok(
        &run(Command::new("ssh-keygen")
            .args(["-Y", "sign", "-n", "file", "-f"])
            .arg(key)
            .arg(&msg)),
        "ssh-keygen -Y sign",
    );
    let allowed = write(dir, "allowed", &format!("signer {public}\n"));
    let mut verify = Command::new("ssh-keygen")
        .args(["-Y", "verify", "-I", "signer", "-n", "file", "-f"])
        .arg(&allowed)
        .arg("-s")
        .arg(dir.join("msg.sig"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    verify
        .stdin
        .take()
        .unwrap()
        .write_all(b"interop message\n")
        .unwrap();
    ok(&verify.wait_with_output().unwrap(), "ssh-keygen -Y verify");
}

#[test]
fn exports_open_with_the_real_tools() {
    let (ssh, openssl, putty) = (
        have("ssh-keygen", "-?"),
        have("openssl", "version"),
        have("puttygen", "--version"),
    );
    let dir = std::env::temp_dir().join(format!("wv-interop-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    for (name, private) in common::fixed_keys() {
        let want = type_and_key(&import(private.as_bytes(), None).unwrap().public_openssh);
        let mut formats: Vec<SshExportFormat> = vec![Openssh, Pkcs8, Ppk3];
        if name == "rsa3072" {
            formats.push(Pkcs1);
        }
        for format in formats {
            for pass in [None, Some(PASS)] {
                let tag = format!("{name} {format:?} {pass:?}");
                eprintln!("checking {tag}");
                let out = export(&private, format, pass, "c").unwrap();
                let file = write(&dir, "key", &out);
                let pw = pass.unwrap_or("");
                match format {
                    Openssh | Pkcs8 | Pkcs1 => {
                        // OpenSSH 9.2 cannot read PKCS#8 Ed25519; openssl derives its public key below.
                        let ed_pkcs8 = format == Pkcs8 && name.starts_with("ed25519");
                        if ssh && !ed_pkcs8 {
                            assert_eq!(ssh_public(&file, pw), want, "ssh-keygen {tag}");
                        }
                        if openssl && format != Openssh {
                            let o = run(Command::new("openssl")
                                .args(["pkey", "-pubout", "-outform", "DER", "-passin"])
                                .arg(format!("pass:{pw}"))
                                .arg("-in")
                                .arg(&file));
                            let der = o.stdout.clone();
                            ok(&o, &format!("openssl {tag}"));
                            // Raw public key bytes end the SPKI for Ed25519; others are checked by ssh-keygen above.
                            if name.starts_with("ed25519") {
                                let blob = import(private.as_bytes(), None).unwrap().public_openssh;
                                let raw = ssh_key::PublicKey::from_openssh(&blob)
                                    .unwrap()
                                    .to_bytes()
                                    .unwrap();
                                assert!(der.ends_with(&raw[raw.len() - 32..]), "openssl {tag}");
                            }
                        }
                    }
                    Ppk3 => {
                        if !(putty && ssh) {
                            continue;
                        }
                        let _ = fs::remove_file(dir.join("converted"));
                        let mut cmd = Command::new("puttygen");
                        cmd.arg(&file);
                        if pass.is_some() {
                            let pwfile = write(&dir, "pw", PASS);
                            cmd.arg("--old-passphrase").arg(pwfile);
                            // Empty new passphrase: the converted key is unencrypted.
                            cmd.arg("--new-passphrase").arg(write(&dir, "nopw", ""));
                        }
                        cmd.args(["-O", "private-openssh-new", "-o"])
                            .arg(dir.join("converted"));
                        ok(&run(&mut cmd), &format!("puttygen {tag}"));
                        let converted = dir.join("converted");
                        assert_eq!(ssh_public(&converted, ""), want, "puttygen {tag}");
                        sign_and_verify(&dir, &converted, &want);
                        let _ = fs::remove_file(dir.join("msg.sig"));
                    }
                }
            }
        }
    }
    let _ = fs::remove_dir_all(&dir);
}
