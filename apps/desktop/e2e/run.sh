#!/bin/sh
# Runs a desktop E2E script against the debug build
# (`npx tauri build --debug --no-bundle`), in the desktop container only:
# Xvfb, tauri-driver (WebDriver on 4444) and the script. Call it under
# `dbus-run-session`: single instance needs a session bus.
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp >/dev/null 2>&1 &
xvfb=$!
export DISPLAY=:99 NO_AT_BRIDGE=1
tauri-driver >/tmp/tauri-driver.log 2>&1 &
driver=$!
trap 'kill $driver $xvfb 2>/dev/null' EXIT
for _ in $(seq 50); do
	curl -s http://127.0.0.1:4444/status >/dev/null && break
	sleep 0.2
done
node "$@"
