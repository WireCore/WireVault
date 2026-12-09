# Security policy

WireVault is at version 0.1 and has **not** had an external security audit.

## Reporting a vulnerability

Please do not open a public issue.

1. Preferred: GitHub Private Vulnerability Reporting. Open the repository's
   **Security** tab and choose **Report a vulnerability**.
2. Alternative: e-mail <TODO-MAINTAINER: security contact address, to be
   filled in before publishing>.

Include the version, what you did, what happened and what you expected. A
proof of concept helps.

## Scope

In scope: the server (`apps/server`), the crypto core (`crates/core`,
`crates/core-wasm`), the web app, the browser extension, the production image
and the Compose files in this repository.

Out of scope: your own deployment choices (weak passwords, an exposed
database port, a misconfigured reverse proxy), vulnerabilities in third-party
software with no effect on WireVault, and the limits listed under
[Known limitations](docs/CLIENT.md#known-limitations).

## What to expect

This is a small project. The intention is to answer within a few days and to
fix confirmed issues as soon as possible, with a release and a note in the
[changelog](CHANGELOG.md). These are intentions, not guarantees. There is no
bug bounty.

## Supported versions

Only the latest release line receives security fixes.
