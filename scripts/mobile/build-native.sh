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
# ios: UNVERIFIED, nobody has run it yet (docs/mobile.md, "Auf einem Mac
#   bauen"). Needs macOS with Xcode and rustup; adds the Rust targets for
#   iPhones and the simulator (Apple silicon and Intel), builds
#   modules/core/ios/<crate>.xcframework (git-ignored) for CocoaPods, then the
#   uniffi Swift bindings of the same library into modules/core/ios/swift for
#   the credential provider extension (plugins/withCredentialProvider.js),
#   with uniffi-bindgen-swift of the uniffi version in Cargo.lock (installed
#   once into target/uniffi-bindgen). Outside the image,
#   UBRN="npx uniffi-bindgen-react-native" (the app's devDependency).
set -eu
cd "$(dirname "$0")/../../apps/mobile/modules/core"
root=../../../..
case "${1:-android}" in
android) ${UBRN:-ubrn} build jsi2 android --release --and-generate ;;
ios)
	targets=aarch64-apple-ios,aarch64-apple-ios-sim,x86_64-apple-ios
	# shellcheck disable=SC2046 # one word per target
	rustup target add $(echo "$targets" | tr , ' ')
	${UBRN:-ubrn} build jsi2 ios --release --and-generate --targets "$targets"
	uniffi=$(sed -n '/^name = "uniffi"$/{n;s/^version = "\(.*\)"$/\1/p;}' "$root/Cargo.lock")
	bindgen=$root/target/uniffi-bindgen/bin/uniffi-bindgen-swift
	[ -x "$bindgen" ] ||
		cargo install uniffi --version "=$uniffi" --features cli --root "$root/target/uniffi-bindgen"
	"$bindgen" --swift-sources --headers --modulemap --modulemap-filename module.modulemap \
		"$root/target/aarch64-apple-ios/release/libwirevault_core_native.dylib" ios/swift
	;;
*)
	echo "usage: $0 [android|ios]" >&2
	exit 2
	;;
esac
