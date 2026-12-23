#!/bin/sh
# Builds and starts the mobile app's Android dev build on Windows (Gradle,
# emulator, adb) from WSL; see docs/spikes/mobile.md. Not in a container.
# Usage: scripts/mobile/android.sh <step> [app dir, default apps/mobile]
#   emulator  start the AVD (WireVault_Test, else Pixel_9_Pro) and wait for it
#   build     sync, npm install, expo prebuild, gradlew assembleDebug (x86_64)
#   install   install the debug APK, forward Metro (8087) and the server (8088)
# The native Rust libraries must be built first (container, via heavy).
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd)
step=$1
app=${2:-apps/mobile}
sdk='C:\Users\Wiifree\AppData\Local\Android\Sdk'
win='C:\Projekte\Wirecore\WireVault-mobile'
adb=/mnt/c/Users/Wiifree/AppData/Local/Android/Sdk/platform-tools/adb.exe
# cmd.exe warns about a WSL working directory.
cd /mnt/c
win_cmd() {
	cmd.exe /c "cd /d $win && set ANDROID_HOME=$sdk&& set JAVA_HOME=C:\Program Files\Android\Android Studio\jbr&& $1"
}
case $step in
emulator)
	avd=$(/mnt/c/Users/Wiifree/AppData/Local/Android/Sdk/emulator/emulator.exe -list-avds | tr -d '\r' | grep -x WireVault_Test || echo Pixel_9_Pro)
	timeout 10 cmd.exe /c start "" /min "$sdk\\emulator\\emulator.exe" -avd "$avd" -no-boot-anim || true
	"$adb" wait-for-device
	until [ "$("$adb" shell getprop sys.boot_completed | tr -d '\r')" = 1 ]; do sleep 2; done
	echo "emulator $avd ready"
	;;
build)
	"$repo/scripts/mobile/sync-windows.sh" "$app"
	win_cmd "npm install --no-audit --no-fund"
	win_cmd "npx expo prebuild --platform android --no-install"
	win_cmd "cd android && gradlew.bat assembleDebug -PreactNativeArchitectures=x86_64 -PreactNativeDevServerPort=8087"
	;;
install)
	"$adb" install -r "$win\\android\\app\\build\\outputs\\apk\\debug\\app-debug.apk"
	# The emulator reaches Metro (8087) as 10.0.2.2, Windows' localhost; a
	# phone on USB needs the forward.
	"$adb" reverse tcp:8087 tcp:8087
	"$adb" reverse tcp:8088 tcp:8088
	;;
*)
	echo "unknown step $step" >&2
	exit 2
	;;
esac
