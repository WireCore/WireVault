# The `wirevault` CLI, for running the provisioner:
# docker build -f .docker/cli/Dockerfile -t wirecore/wirevault-cli:dev .

# ---------- Build Stage ----------
FROM docker.io/library/rust:1.101-slim-bookworm AS builder

WORKDIR /app

# `.cargo/config.toml` limits the build to 4 jobs (memory).
COPY rust-toolchain.toml Cargo.toml Cargo.lock ./
COPY .cargo/ ./.cargo
COPY crates/ ./crates
# A workspace member: Cargo loads it, but nothing here builds it.
COPY apps/desktop/src-tauri/ ./apps/desktop/src-tauri
RUN cargo build --release --locked -p wirevault-cli

# ---------- Runtime Stage ----------
FROM docker.io/library/debian:bookworm-slim

ARG VERSION=0.0.0-dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="WireVault CLI" \
      org.opencontainers.image.description="Provisioner of a self-hosted WireVault server" \
      org.opencontainers.image.version=$VERSION \
      org.opencontainers.image.revision=$REVISION \
      org.opencontainers.image.source="https://github.com/WireCore/WireVault" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.url="https://github.com/WireCore/WireVault"

# TLS checks the server's certificate against the system trust store.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/target/release/wirevault /usr/local/bin/wirevault

RUN useradd --uid 10001 --no-create-home wirevault
# Numeric, so that runAsNonRoot (Kubernetes) can check it.
USER 10001

ENTRYPOINT ["wirevault"]
CMD ["provision"]
