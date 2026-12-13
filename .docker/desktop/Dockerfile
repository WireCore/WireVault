# Pinned by digest, and WebKitGTK and its WebDriver by version below: the
# driver must match the WebKitGTK the app links, and the E2E results should
# not move with a rebuild. To update, take the new digest
# (`docker buildx imagetools inspect node:26-bookworm-slim`) and the new
# version of both (`apt-cache policy libwebkit2gtk-4.1-dev webkit2gtk-driver`
# in the image), change them together and rerun the desktop build and E2E.
# bookworm-security keeps only the newest WebKitGTK: once it moves on, the
# apt step fails here instead of mixing versions.
FROM node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f

ARG WEBKIT_VERSION=2.50.6-1~deb12u2

# Tauri 2 on Linux (WebKitGTK 4.1, tray, icons) plus what the desktop E2E
# needs: WebKitWebDriver, Xvfb, a session bus with a Secret Service (GNOME
# Keyring), xdg-open for the opener plugin, and ssh for the SSH agent tests.
# No libssl-dev: HTTP runs on rustls with ring, see docs/spikes/desktop.md.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl build-essential pkg-config file \
        libwebkit2gtk-4.1-dev=${WEBKIT_VERSION} libxdo-dev libayatana-appindicator3-dev librsvg2-dev \
        webkit2gtk-driver=${WEBKIT_VERSION} xvfb xauth dbus dbus-x11 gnome-keyring xdg-utils \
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
