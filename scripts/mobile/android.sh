#!/bin/sh
# Builds and starts the mobile app's Android dev build on Windows (Gradle,
# emulator, adb) from WSL; see docs/spikes/mobile.md. Not in a container.
# Usage: scripts/mobile/android.sh <step> [app dir, default apps/mobile]
#   emulator  start the AVD (WireVault_Test, else Pixel_9_Pro) unless it runs; wait for boot
#   build     sync, npm install, expo prebuild, gradlew assembleDebug (x86_64)
#   install   install the debug APK, forward Metro (8087) and the server (8088)
#   release   as build, but assembleRelease (debug-signed, x86_64) with the
#             large-vault measurement on (EXPO_PUBLIC_WV_PERF=1); only for
#             local measuring (apps/mobile/e2e/perf)
#   install-release  install the release APK, forward the server (8088)
#   deps      fail if Google ML Kit, Firebase or datatransport is in the app's
#             runtime classpath (no telemetry); build runs it after Gradle
# The native Rust libraries must be built first (container, via heavy).
# Windows paths can be overridden: WV_ANDROID_SDK, WV_JAVA_HOME, WV_WIN_DIR;
# the device with ANDROID_SERIAL (default emulator-5554).
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd)
step=${1:?usage: scripts/mobile/android.sh emulator|build|install|release|install-release [app dir]}
app=${2:-apps/mobile}
sdk=${WV_ANDROID_SDK:-'C:\Users\Wiifree\AppData\Local\Android\Sdk'}
jbr=${WV_JAVA_HOME:-'C:\Program Files\Android\Android Studio\jbr'}
win=${WV_WIN_DIR:-'C:\Projekte\Wirecore\WireVault-mobile'}
serial=${ANDROID_SERIAL:-emulator-5554}
adb="$(wslpath -u "$sdk")/platform-tools/adb.exe"
# cmd.exe warns about a WSL working directory.
cd /mnt/c
win_cmd() {
	cmd.exe /c "cd /d $win && set ANDROID_HOME=$sdk&& set JAVA_HOME=$jbr&& $1"
}
case $step in
emulator)
	if ! "$adb" devices | tr -d '\r' | grep -qx "$serial	device"; then
		avd=$("$(wslpath -u "$sdk")/emulator/emulator.exe" -list-avds | tr -d '\r' | grep -x WireVault_Test || echo Pixel_9_Pro)
		# `start` detaches on Windows; cmd.exe itself does not return.
		timeout 10 cmd.exe /c start "" /min "$sdk\\emulator\\emulator.exe" -avd "$avd" -no-boot-anim || true
	fi
	timeout 180 "$adb" -s "$serial" wait-for-device
	deadline=$(($(date +%s) + 300))
	until [ "$("$adb" -s "$serial" shell getprop sys.boot_completed | tr -d '\r')" = 1 ]; do
		[ "$(date +%s)" -lt "$deadline" ] || {
			echo "emulator $serial did not boot in 5 min" >&2
			exit 1
		}
		sleep 2
	done
	echo "emulator $serial ready"
	;;
build | release)
	WIN_DIR=$(wslpath -u "$win") "$repo/scripts/mobile/sync-windows.sh" "$app"
	# The lockfile stays on Windows (sync-windows.sh keeps it): npm install
	# installs the locked versions and resolves only what package.json changed.
	win_cmd "npm install --no-audit --no-fund"
	win_cmd "npx expo prebuild --platform android --no-install"
	# The default CMake 3.22.1 ships ninja 1.10, which fails on object paths
	# over 260 characters (the codegen of react-native-safe-area-context);
	# the SDK's CMake 4.1.2 (ninja 1.12) handles long paths.
	printf 'cmake.dir=%s/cmake/4.1.2\n' "$(echo "$sdk" | tr '\\' /)" \
		>"$(wslpath -u "$win")/android/local.properties"
	# sdkDownload=false: a missing SDK part fails the build instead of being
	# installed into the Windows SDK; only the Gradle cache may grow.
	if [ "$step" = build ]; then
		# `release` leaves its cleartext manifest in the Windows folder; a
		# debug or store build must not pick it up.
		rm -f "$(wslpath -u "$win")/android/app/src/release/AndroidManifest.xml"
		win_cmd "cd android && gradlew.bat assembleDebug -PreactNativeArchitectures=x86_64 -PreactNativeDevServerPort=8087 -Pandroid.builder.sdkDownload=false"
	else
		# The Windows folder has no workspace packages: the container bundles
		# (with Gradle's arguments for Hermes, the measurement inlined), and
		# Gradle's export:embed only copies that in (embed-prebuilt.mjs) when
		# WV_PREBUILT_BUNDLE is set, so the debug build is unchanged.
		out=$repo/tmp/release-bundle
		rm -rf "$out"
		docker exec -w /workspace/apps/mobile -e NODE_ENV=production -e EXPO_PUBLIC_WV_PERF=1 wirevault_mobile_dev \
			npx expo export:embed --platform android --dev false --reset-cache --minify false --entry-file index.js \
			--bundle-output /workspace/tmp/release-bundle/index.android.bundle \
			--sourcemap-output /workspace/tmp/release-bundle/index.android.bundle.map \
			--assets-dest /workspace/tmp/release-bundle/res
		bundle=$(wslpath -u "$win")/android/wv-bundle
		rm -rf "$bundle"
		cp -r "$out" "$bundle"
		cp "$repo/scripts/mobile/embed-prebuilt.mjs" "$bundle/"
		rm -rf "$out"
		sed -i 's|^    // nodeExecutableAndArgs = \["node"\]$|    nodeExecutableAndArgs = System.getenv("WV_PREBUILT_BUNDLE") ? ["node", System.getenv("WV_PREBUILT_BUNDLE")] : ["node"]|' \
			"$(wslpath -u "$win")/android/app/build.gradle"
		grep -q WV_PREBUILT_BUNDLE "$(wslpath -u "$win")/android/app/build.gradle" || {
			echo "release: could not point export:embed at the prebuilt bundle" >&2
			exit 1
		}
		# The dev server is plain http (localhost:8088), which only the debug
		# variant's manifest allows; this build is for measuring only.
		mkdir -p "$(wslpath -u "$win")/android/app/src/release"
		cat >"$(wslpath -u "$win")/android/app/src/release/AndroidManifest.xml" <<-'EOF'
			<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools">
			    <application android:usesCleartextTraffic="true" tools:replace="android:usesCleartextTraffic" />
			</manifest>
		EOF
		# Signed with the template's debug key (android/app/build.gradle).
		# --rerun: the bundle task's inputs are the Windows folder's sources,
		# which miss a change in the workspace packages.
		win_cmd "set WV_PREBUILT_BUNDLE=$win\\android\\wv-bundle\\embed-prebuilt.mjs&& cd android && gradlew.bat :app:createBundleReleaseJsAndAssets --rerun assembleRelease -PreactNativeArchitectures=x86_64 -Pandroid.builder.sdkDownload=false"
	fi
	"$repo/scripts/mobile/android.sh" deps "$app"
	;;
deps)
	# "Keine Telemetrie": none of Google's analytics carriers may ship.
	for configuration in releaseRuntimeClasspath debugRuntimeClasspath; do
		list=$(win_cmd "cd android && gradlew.bat -q :app:dependencies --configuration $configuration -Pandroid.builder.sdkDownload=false" | tr -d '\r')
		[ -n "$list" ] || {
			echo "deps: no dependency list for $configuration" >&2
			exit 1
		}
		found=$(printf '%s\n' "$list" | grep -E 'com\.google\.mlkit|com\.google\.android\.datatransport|com\.google\.firebase|play-services-(code-scanner|mlkit)' | sort -u || true)
		if [ -n "$found" ]; then
			printf 'deps: forbidden in %s:\n%s\n' "$configuration" "$found" >&2
			exit 1
		fi
		echo "deps: $configuration has no ML Kit, Firebase or datatransport ($(printf '%s\n' "$list" | grep -c -- '--- ') entries)"
	done
	;;
install)
	"$adb" -s "$serial" install -r "$win\\android\\app\\build\\outputs\\apk\\debug\\app-debug.apk"
	# The emulator reaches Metro (8087) as 10.0.2.2, Windows' localhost; a
	# phone on USB needs the forward.
	"$adb" -s "$serial" reverse tcp:8087 tcp:8087
	"$adb" -s "$serial" reverse tcp:8088 tcp:8088
	;;
install-release)
	"$adb" -s "$serial" install -r "$win\\android\\app\\build\\outputs\\apk\\release\\app-release.apk"
	"$adb" -s "$serial" reverse tcp:8088 tcp:8088
	;;
*)
	echo "unknown step $step" >&2
	exit 2
	;;
esac
