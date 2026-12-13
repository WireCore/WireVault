FROM node:26-bookworm-slim

# Tauri 2 on Linux (WebKitGTK 4.1, tray, icons) plus what the desktop E2E
# needs: WebKitWebDriver, Xvfb, a session bus with a Secret Service (GNOME
# Keyring), xdg-open for the opener plugin, and ssh for the SSH agent tests.
# No libssl-dev: HTTP runs on rustls with ring, see docs/spikes/desktop.md.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl build-essential pkg-config file \
        libwebkit2gtk-4.1-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev \
        webkit2gtk-driver xvfb xauth dbus dbus-x11 gnome-keyring xdg-utils \
        openssh-client \
    && rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH \
    CARGO_BUILD_JOBS=4

# Run as the host user (uid 1000, `node`) so files written to the bind mount are not root-owned.
RUN mkdir -p /usr/local/rustup /usr/local/cargo/registry /tmp/toolchain /workspace/target \
    && chown -R node:node /usr/local/rustup /usr/local/cargo /tmp/toolchain /workspace
USER node

# The toolchain, components and targets come from rust-toolchain.toml.
WORKDIR /tmp/toolchain
COPY --chown=node:node rust-toolchain.toml .
RUN curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none \
    && rustup toolchain install \
    && rustup default "$(rustup show active-toolchain | cut -d" " -f1)" \
    && rm -rf /tmp/toolchain

# Bridges WebDriver clients to WebKitWebDriver for the desktop E2E.
RUN cargo install tauri-driver --version 2.2.0 --locked \
    && rm -rf /usr/local/cargo/registry

# The volume mount point must exist and belong to node, or the volume starts root-owned.
RUN mkdir /usr/local/cargo/registry

WORKDIR /workspace
