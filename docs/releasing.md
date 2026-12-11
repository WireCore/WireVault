# Releasing WireVault (maintainer guide)

The release is built by `.github/workflows/release.yml` when you push a tag.
Tags have no `v`: `X.Y.Z` or `X.Y.Z-rc.N`. Every job is skipped while the
repository is private.

## One-time setup

1. **Make the repository public** when you are ready to publish.
2. **Enable GitHub Private Vulnerability Reporting** in the repository
   settings (Settings, Code security). `SECURITY.md` points to it.
3. **Fill in the contact address** in `SECURITY.md` (it is a marked
   placeholder).
4. **Docker Hub**: create the organization `wirecore` and the repository
   `wirevault`, then create an access token that can push to it.
5. **Environment `release`** (Settings, Environments): add a protection rule
   (required reviewer) and the secrets `DOCKERHUB_USERNAME` and
   `DOCKERHUB_TOKEN`. The `image` job uses this environment. GitHub Container
   Registry needs no extra secret (`GITHUB_TOKEN`).
6. Dependabot opens weekly pull requests for npm, cargo, docker and GitHub
   Actions even while the repository is private; their CI runs are skipped
   then, so check them after the repository is public.

## Release steps

1. Pick the version. A release candidate needs its own `## [X.Y.Z-rc.N]`
   section in `CHANGELOG.md`; a final release needs `## [X.Y.Z]`. Otherwise
   the `verify` job fails when it builds the notes, before any image is
   pushed. Write the section before you tag and set its date (`## [X.Y.Z] - YYYY-MM-DD`) to the day you tag.
2. Set the version in all files and check it:

    ```bash
    docker compose exec wirevault_dev sh -c 'cd /workspace && node scripts/version.mjs set X.Y.Z-rc.N && node scripts/version.mjs check'
    ```

    The tag must equal this version (the `verify` job checks it).

3. Commit, then tag and push the tag (the maintainer does this, after review):

    ```bash
    git tag X.Y.Z-rc.N
    git push origin X.Y.Z-rc.N
    ```

After the first push, set the visibility of the `wirevault` package on GitHub
(organization, Packages, Package settings) to public: GHCR packages are
private by default (per GitHub docs, not tested). Check anonymously:
`docker logout ghcr.io && docker pull ghcr.io/wirecore/wirevault:<tag>`.

The workflow then checks the tag format and version, runs the CI checks, waits
for approval of the `release` environment, builds `linux/amd64` and
`linux/arm64`, pushes to `wirecore/wirevault` and `ghcr.io/wirecore/wirevault`,
attests the image, smoke-tests the pushed image and creates the GitHub release
(a pre-release for `-rc.N`).

Tags that are pushed: a release candidate gets only its full tag
(`0.1.0-rc.1`). A final release gets `X.Y.Z` and `X.Y` (for `0.1.0`: `0.1.0`
and `0.1`). There is no `latest` and no floating major tag while the major
version is 0.

## CLI image and binary

The provisioner's image `wirecore/wirevault-cli` (`.docker/cli/Dockerfile`)
and the `wirevault` binary belong to every release, with the same version
(`scripts/version.mjs` sets `crates/cli/Cargo.toml` too). `release.yml` does
not build them yet, so until it does, the maintainer builds and checks them
after the server image (not tested):

```bash
docker build -f .docker/cli/Dockerfile --build-arg VERSION=X.Y.Z \
    --build-arg REVISION="$(git rev-parse HEAD)" \
    -t wirecore/wirevault-cli:X.Y.Z -t wirecore/wirevault-cli:X.Y .
docker run --rm wirecore/wirevault-cli:X.Y.Z --version
docker run --rm --entrypoint id wirecore/wirevault-cli:X.Y.Z -u   # not 0
```

Push both tags to Docker Hub (repository `wirevault-cli`, created once like
`wirevault`) and `ghcr.io/wirecore/wirevault-cli`, with the same tag rules as
the server image. The binary (Linux x86_64, glibc) is built in the dev
container and attached to the GitHub release:

```bash
docker compose exec wirevault_dev sh -c 'cd /workspace && cargo build --release --locked -p wirevault-cli'
docker compose cp wirevault_dev:/workspace/target/release/wirevault ./wirevault-X.Y.Z-linux-x86_64
gh release upload X.Y.Z ./wirevault-X.Y.Z-linux-x86_64
```

The web E2E job in `ci.yml` does not build the CLI yet. Before the repository
goes public (when the gated jobs start running), add a step
`cargo build --release --locked -p wirevault-cli` to that job before
`npx -w @wirevault/web playwright test`. Without it `provisioner.spec.ts`
fails with `ENOENT`, and because `release.yml` runs `ci.yml` as its gate, the
release fails too.

## First release: dry run, then final

Run `0.1.0-rc.1` first, then `0.1.0`. After each, check:

- Docker Hub and GHCR show the tags listed above.
- `docker buildx imagetools inspect wirecore/wirevault:<tag>` lists both
  architectures.
- The GitHub release page exists, is marked pre-release for an rc, and its
  link to `docs/self-hosting.md` resolves.
- Pull the image and start it as described in `docs/self-hosting.md`. For the
  rc use `base=.../0.1.0-rc.1` and `WIREVAULT_VERSION=0.1.0-rc.1`: the tag
  `0.1.0` and the image tag `0.1` do not exist for an rc.

## If the post-push smoke test fails

The smoke test runs only after the push. If it fails, the image and the
floating `X.Y` tag are already on the registries (for a final release the `X.Y` tag has moved to
the broken image; a release candidate has no `X.Y` tag), no GitHub release is created, and the arm64 image is not
smoke-tested at any point. Do not leave it:

1. Re-point `X.Y` to the last good image, e.g. with
   `docker buildx imagetools create -t wirecore/wirevault:0.1 wirecore/wirevault:<last good tag>`
   (and the same for `ghcr.io/wirecore/wirevault`).
2. Fix the cause, then release the next patch version (or the next rc) with a
   new tag. Do not re-push the same tag.

## Removing a pre-release

Delete the GitHub release (if the run got that far) and the tag:

```bash
gh release delete X.Y.Z-rc.N --cleanup-tag
```

If the smoke or release job failed there is no release page, the command
fails and the tag stays: then run `git push --delete origin X.Y.Z-rc.N`.

Delete the image tag in the Docker Hub web UI and under the repository's
Packages page on GitHub. The workflow does not remove registry tags. GHCR
lists versions rather than tags: a multi-arch image with SBOM and provenance
shows several untagged versions besides the tagged one, delete those of the rc
too.
