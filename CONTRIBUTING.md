# Contributing

Thank you for helping with WireVault. Bug reports, ideas and pull requests are
welcome.

## Before you start

- For anything bigger than a small fix, open an issue first so we can agree on
  the approach before you spend time on it.
- Security problems go through the private channel in [SECURITY.md](SECURITY.md),
  not through issues.

## Development

Everything runs in Docker; see [Development](README.md#development) in the
README.

```bash
docker compose exec wirevault_dev sh -c 'cd /workspace && npm test && npm run typecheck && npm run lint && npm run format:check'
docker compose exec wirevault_dev sh -c 'cd /workspace && cargo test'
```

Every pull request must pass lint, Prettier, the type check and the tests (the
CI runs them). Add or adjust tests for what you change; changes to the crypto
core (`crates/core`) need test vectors.

## Guidelines

- Code, comments, docs and commit messages are in English; commit messages are
  short lowercase sentences.
- The server never sees plaintext: no secret, title or URL may reach it
  unencrypted. The formats and rules are in [docs/CLIENT.md](docs/CLIENT.md).
- `crates/core` stays platform neutral: no Tauri, no file system paths, no OS
  key store.
- UI texts exist in English and German.

## License

By contributing you agree that your contribution is licensed under the
[GNU AGPL v3](LICENSE), like the rest of the project.

Every commit carries a `Signed-off-by` line (`git commit -s`). With it you
confirm the [Developer Certificate of Origin](https://developercertificate.org):
you wrote the change yourself, or it is based on work under a compatible open
source license, and you have the right to contribute it under the AGPL. The DCO
check on the pull request fails without it. To add it afterwards:
`git commit --amend -s` for the last commit, `git rebase --signoff <base>` for
several, then push with `--force-with-lease`.
