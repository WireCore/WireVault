# ---------- WASM Stage ----------
# Runs on the build machine's own platform: the output (core_bg.wasm and its
# JS glue) is platform independent, and compiling Rust under emulation (QEMU)
# would be very slow.
FROM --platform=$BUILDPLATFORM docker.io/library/rust:1.101-slim-bookworm AS wasm

WORKDIR /app

RUN rustup target add wasm32-unknown-unknown
# Same version as the `wasm-bindgen = "=..."` pin in crates/core-wasm.
RUN cargo install wasm-bindgen-cli --version 0.2.130 --locked

# `.cargo/config.toml` limits the build to 4 jobs (memory).
COPY rust-toolchain.toml Cargo.toml Cargo.lock ./
COPY .cargo/ ./.cargo
COPY crates/ ./crates
# A workspace member: Cargo loads it, but nothing here builds it.
COPY apps/desktop/src-tauri/ ./apps/desktop/src-tauri
COPY scripts/build-wasm.sh ./scripts/build-wasm.sh
RUN mkdir -p packages/core-wasm && ./scripts/build-wasm.sh

# ---------- Build Stage ----------
# Runs on the build machine's own platform, also when the image is built for
# another one: what it produces (dist/ of web and server) is plain JavaScript
# and WASM, no native code.
FROM --platform=$BUILDPLATFORM docker.io/library/node:26-alpine AS builder

WORKDIR /app

# Dependencies first, so that Docker reuses the layer when package-lock.json
# and the workspace manifests are unchanged.
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/prisma.config.ts ./apps/server/
# `postinstall` of the server runs `prisma generate`, which needs the schema.
# apps/extension is not copied, so its `wxt prepare` does not run here.
COPY apps/server/prisma/ ./apps/server/prisma
COPY apps/web/package.json ./apps/web/
COPY packages/core-wasm/package.json ./packages/core-wasm/
COPY packages/client/package.json ./packages/client/
COPY packages/ui/package.json ./packages/ui/
RUN npm ci

COPY . .
COPY --from=wasm /app/packages/core-wasm/pkg ./packages/core-wasm/pkg
RUN npm run build -w @wirevault/web -w @wirevault/server

# ---------- Production Stage ----------
FROM docker.io/library/node:26-alpine

ARG VERSION=0.0.0-dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="WireVault" \
      org.opencontainers.image.description="Self-hosted, end-to-end encrypted password manager" \
      org.opencontainers.image.version=$VERSION \
      org.opencontainers.image.revision=$REVISION \
      org.opencontainers.image.source="https://github.com/WireCore/WireVault" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.url="https://github.com/WireCore/WireVault"

# Prisma's engines need openssl.
RUN apk add --no-cache openssl

WORKDIR /app
ENV NODE_ENV=production \
    WIREVAULT_VERSION=$VERSION \
    WEB_ROOT=/app/web \
    CHECKPOINT_DISABLE=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false

# Only the production dependencies of the server, without install scripts: the
# Prisma client is already compiled into dist/. Prisma itself is among them so
# that `prisma migrate deploy` runs from this image (before the server starts,
# or in an init container, from /app/apps/server); `prisma.config.ts` and the
# migrations belong to that.
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/prisma.config.ts ./apps/server/
COPY apps/server/prisma/ ./apps/server/prisma
RUN npm ci --omit=dev --ignore-scripts -w @wirevault/server && npm cache clean --force
# Fetch Prisma's schema engine now, while still root: the container runs as
# `node` and could not write it into node_modules on the first migration.
RUN npx prisma version >/dev/null

COPY --from=builder /app/apps/server/dist ./apps/server/dist
COPY --from=builder /app/apps/web/dist ./web
COPY .docker/prod/docker-entrypoint.sh .docker/prod/healthcheck.mjs ./

# The file store (STORAGE_PATH): it must belong to node before the volume is
# mounted, or the volume starts root-owned and the server refuses to start.
RUN mkdir -p /data/files && chown node:node /data/files && chmod 700 /data/files

# Runs as `node`, not root. Port 80 (the default) is below 1024, so node gets
# the one capability it takes to bind it — nothing else.
RUN apk add --no-cache libcap \
    && setcap cap_net_bind_service=+ep "$(command -v node)" \
    && apk del libcap
USER node

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD ["node", "/app/healthcheck.mjs"]

ENTRYPOINT ["/app/docker-entrypoint.sh"]
