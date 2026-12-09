# Working instructions

## Formatting

Every file you edit or create is formatted with Prettier (`.prettierrc`,
exceptions in `.prettierignore`). Before a task is finished,
`npm run format:check` and `npm run lint` must pass.

## Line endings

All text files use LF, see `.gitattributes`. SSH key fixtures under
`crates/core/tests/fixtures/` stay byte-exact.

## Environment

Everything runs in the dev container, never on the host:

```bash
docker compose exec wirevault_dev sh -c 'cd /workspace && npm test'
```

wasm-bindgen is pinned to 0.2.130; `crates/core-wasm` must use `=0.2.130`
(the dev image installs the matching `wasm-bindgen-cli`).

## Database

`docker compose up -d` also starts MariaDB (`wirevault_db`), phpMyAdmin
(8081) and maildev (8082). Migrations run in the container, never on the host:

```bash
docker compose exec wirevault_dev sh -c 'cd /workspace/apps/server && npx prisma migrate dev --name <change>'
```

The generated client (`apps/server/src/generated/`) is not committed;
`npm install` creates it (`postinstall`). `.docker/db/init.sql` creates the
`wirevault_test` database for integration tests and the shadow-database grant
for `prisma migrate dev`; it runs only when `db-data/` is empty.

## Rules

- Changes to the core need test vectors.
- `crates/core` stays platform neutral: no Tauri, no file system paths, no OS
  key store.
- Commits: short lowercase English sentences, signed off (`git commit -s`).
- Gaps in WireLayer go into `WIRELAYER-LUECKEN.md` (local, not committed).

## Low RAM (WSL)

The WSL machine has about 11 GiB RAM, so the default parallelism of Cargo,
vitest and Playwright can run out of memory.

- Start agents one at a time, never several in parallel.
- Keep build parallelism low: `CARGO_BUILD_JOBS=4` (`.cargo/config.toml`),
  vitest `--maxWorkers=2`, Playwright `workers: 1`.
- Run heavy steps one after another: never a Cargo build, a Docker build and
  Playwright at once. Stop containers that are no longer needed.
- The dev container has `mem_limit: 6g`. Check `free -h` before heavy steps.
