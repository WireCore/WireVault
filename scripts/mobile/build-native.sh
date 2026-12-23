#!/bin/sh
# Builds crates/core-native for the app and regenerates the TypeScript
# bindings in apps/mobile/modules/core/src (uniffi-bindgen-react-native 0.31,
# jsi2; docs/spikes/mobile.md, question 2). Usage:
#   scripts/mobile/build-native.sh [android|ios]
# android (default): runs in the mobile container, from WSL through heavy:
#   cd ../WireVault && .superpowers/sdd/heavy docker compose -f docker-compose.yml \
#     -f docker-compose.override.yml exec -T wirevault_mobile_dev \
#     sh -c 'cd /workspace && scripts/mobile/build-native.sh'
#   lib<crate>.so for arm64-v8a and x86_64 (cargo-ndk, one ABI after the
#   other) into modules/core/android/src/main/jniLibs/ (git-ignored).
# ios: UNVERIFIED, nobody has run it yet. Needs macOS with Xcode and the
#   Rust targets aarch64-apple-ios and aarch64-apple-ios-sim; builds
#   modules/core/ios/<crate>.xcframework (git-ignored) for CocoaPods; outside
#   the image, UBRN="npx uniffi-bindgen-react-native" (the app's devDependency).
set -eu
cd "$(dirname "$0")/../../apps/mobile/modules/core"
case "${1:-android}" in
android) ${UBRN:-ubrn} build jsi2 android --release --and-generate ;;
ios) ${UBRN:-ubrn} build jsi2 ios --release --and-generate ;;
*)
	echo "usage: $0 [android|ios]" >&2
	exit 2
	;;
esac
