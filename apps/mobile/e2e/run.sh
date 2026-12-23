#!/bin/sh
# The mobile E2E (Task 6): Maestro in the mobile container against the
# Windows emulator, the fingerprint touched over adb while they run.
# Needs: the mobile dev server on 8088 with the account from seed.mjs, Metro
# on 8087, the debug build installed (scripts/mobile/android.sh install), a
# PIN and fingerprint 1 enrolled on the emulator (README.md). Run from WSL.
set -eu
adb=${ADB:-/mnt/c/Users/Wiifree/AppData/Local/Android/Sdk/platform-tools/adb.exe}
compose="docker compose -f /home/wiifree/Projects/WireCore/Intern/WireVault/WireVault/docker-compose.yml -f /home/wiifree/Projects/WireCore/Intern/WireVault/WireVault/docker-compose.override.yml"
# The fingerprint prompts (turning it on, unlocking) get finger 1 once the
# system prompt has the focus (a touch before it is ready can leave the
# prompt stuck).
(while :; do
	# </dev/null: a Windows program in a background job must not wait for the
	# terminal.
	if "$adb" shell dumpsys window </dev/null | grep -q 'mCurrentFocus=.*BiometricPrompt'; then
		sleep 1
		"$adb" -e emu finger touch 1 </dev/null >/dev/null
		sleep 1
		"$adb" -e emu finger remove 1 </dev/null >/dev/null
		sleep 2
	fi
	sleep 1
done) &
toucher=$!
trap 'kill $toucher' EXIT
# The flows in the order of config.yaml, in one run.
(cd /home/wiifree/Projects/WireCore/Intern/WireVault/WireVault && $compose exec -T wirevault_mobile_dev sh -c \
	"cd /workspace/apps/mobile/e2e && maestro --host host.docker.internal test \
	-e EMAIL=mobile@example.com -e LOGIN_PASSWORD='Login-Pw!4f7Qz9Lm2Xv' \
	-e MASTER_PASSWORD='Master-Pw#8kT3rNw5Yb1' .")
echo "mobile e2e: all flows passed"
