#!/bin/sh
# Runs a desktop E2E script against the debug build
# (`npx tauri build --debug --no-bundle`), in the desktop container only:
# Xvfb, tauri-driver (WebDriver on 4444) and the script. Call it under
# `dbus-run-session`: single instance and the keyring need a session bus.
app=${WIREVAULT_DESKTOP_BIN:-/workspace/target/debug/wirevault-desktop}
if [ ! -x "$app" ]; then
	echo "No debug build at $app: run 'npx tauri build --debug --no-bundle' in apps/desktop first." >&2
	exit 1
fi
# An unlocked keyring (Secret Service) for the app's session token.
printf test | gnome-keyring-daemon --unlock --components=secrets >/dev/null
# Xvfb picks a free display and writes its number once it is ready.
display=$(mktemp)
Xvfb -displayfd 3 -screen 0 1280x800x24 -nolisten tcp 3>"$display" >/dev/null 2>&1 &
xvfb=$!
for _ in $(seq 50); do
	[ -s "$display" ] && break
	sleep 0.1
done
if [ ! -s "$display" ]; then
	echo "Xvfb did not start." >&2
	kill $xvfb 2>/dev/null
	exit 1
fi
export DISPLAY=":$(cat "$display")" NO_AT_BRIDGE=1 BROWSER="$(cd "$(dirname "$0")" && pwd)/browser.sh"
tauri-driver >/tmp/tauri-driver.log 2>&1 &
driver=$!
trap 'kill $test $driver $xvfb 2>/dev/null; rm -f "$display"; pkill -f "$app"; pkill -x WebKitWebDriver; pkill -x MiniBrowser' EXIT
# dash runs the EXIT trap on `exit` only, not when a signal ends it.
trap 'exit 130' INT
trap 'exit 143' TERM
for _ in $(seq 50); do
	curl -s http://127.0.0.1:4444/status >/dev/null && break
	sleep 0.2
done
# In the background, so a signal reaches the traps while it runs.
node "$@" &
test=$!
wait $test
