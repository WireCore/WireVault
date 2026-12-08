# WireVault

WireVault is a zero-knowledge password manager: the server only ever stores
ciphertext. It consists of a Fastify server, a Rust core (also compiled to
WebAssembly), a Vue web app and a browser extension.

The design is in [BAUPLAN.md](BAUPLAN.md).

## Development

Everything runs in the dev container; the host only needs Docker.

```bash
docker compose up -d
docker compose exec wirevault_dev sh -c 'cd /workspace && npm install'
docker compose exec wirevault_dev sh -c 'cd /workspace && npm test && npm run lint && npm run format:check'
```
