# The mobile toolchain on top of the dev image (wirevault_dev): Android NDK,
# the Rust Android targets and cargo-ndk build crates/core-native; Java and
# Maestro drive the emulator on Windows. Gradle and the emulator stay on
# Windows, see docs/spikes/mobile.md. Build the dev image first.
ARG DEV_IMAGE=wirevault-wirevault_dev
FROM ${DEV_IMAGE}

USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends unzip procps openjdk-17-jre-headless \
    && rm -rf /var/lib/apt/lists/*

# The NDK Windows has (and React Native 0.88 asks for): r27b = 27.1.12297006.
ARG NDK_SHA256=33e16af1a6bbabe12cad54b2117085c07eab7e4fa67cdd831805f0e94fd826c1
RUN curl -sSfL -o /tmp/ndk.zip https://dl.google.com/android/repository/android-ndk-r27b-linux.zip \
    && echo "${NDK_SHA256}  /tmp/ndk.zip" | sha256sum -c - \
    && unzip -q /tmp/ndk.zip -d /opt \
    && rm /tmp/ndk.zip
ENV ANDROID_NDK_HOME=/opt/android-ndk-r27b

ARG MAESTRO_VERSION=2.14.0
ARG MAESTRO_SHA256=8ec4d45b57d8fe1cabac5063fba93fe8badd1b0768a01918be2c192b28b96500
RUN curl -sSfL -o /tmp/maestro.zip https://github.com/mobile-dev-inc/maestro/releases/download/cli-${MAESTRO_VERSION}/maestro.zip \
    && echo "${MAESTRO_SHA256}  /tmp/maestro.zip" | sha256sum -c - \
    && unzip -q /tmp/maestro.zip -d /opt \
    && rm /tmp/maestro.zip
ENV PATH=/opt/maestro/bin:$PATH \
    MAESTRO_CLI_NO_ANALYTICS=1 \
    MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true

USER node
ENV CARGO_BUILD_JOBS=4
RUN rustup target add aarch64-linux-android x86_64-linux-android \
    && cargo install cargo-ndk --version 4.1.2 --locked \
    && rm -rf /usr/local/cargo/registry \
    && mkdir /usr/local/cargo/registry

# The uniffi-bindgen-react-native CLI, prebuilt as `ubrn`: the npm package's
# `npx ubrn` compiles it on first use, inside the 4 GiB container. Same
# version as the app's `uniffi-bindgen-react-native` and `@ubjs/*` packages;
# without the wasm feature (the app uses jsi2 only). The package ships no
# Cargo.lock, so the CLI's dependencies resolve at image build time.
ARG UBRN_VERSION=0.31.0-8
RUN cd /tmp \
    && npm pack --silent uniffi-bindgen-react-native@${UBRN_VERSION} \
    && tar xzf uniffi-bindgen-react-native-${UBRN_VERSION}.tgz \
    && cargo install --path package/crates/ubrn_cli --no-default-features \
    && ln -s uniffi-bindgen-react-native /usr/local/cargo/bin/ubrn \
    && rm -rf /tmp/package /tmp/*.tgz /usr/local/cargo/registry \
    && mkdir /usr/local/cargo/registry
