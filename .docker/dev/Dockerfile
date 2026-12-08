FROM node:26-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl build-essential pkg-config putty-tools openssl openssh-client \
    && rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH \
    CARGO_BUILD_JOBS=4

# The toolchain, components and targets come from rust-toolchain.toml.
WORKDIR /tmp/toolchain
COPY rust-toolchain.toml .
RUN curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none \
    && rustup toolchain install \
    && rustup default "$(rustup show active-toolchain | cut -d" " -f1)" \
    && rm -rf /tmp/toolchain

# Must match the `=` pin of wasm-bindgen in crates/core-wasm.
RUN cargo install wasm-bindgen-cli --version 0.2.130 --locked \
    && rm -rf /usr/local/cargo/registry

WORKDIR /workspace
