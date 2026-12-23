#!/bin/sh
# The mobile E2E (Tasks 6 and 7): Maestro in the mobile container against
# the Windows emulator, the fingerprint touched over adb while they run.
# Needs: the mobile dev server on 8088 with the account from seed.mjs, Metro
# on 8087, the debug build installed (scripts/mobile/android.sh install), a
# PIN 1111 and fingerprint 1 enrolled on the emulator, the second account
# mobile2@example.com (README.md). Run from WSL; it reboots the emulator.
# `run.sh 2` starts at the restart, `run.sh 3` at the account switch,
# `run.sh 4` at reading the vault, `run.sh 5` at a suspended WireCloud
# area; `run.sh 1 2` stops after the restart.
set -eu
from=${1:-1}
to=${2:-5}
adb=${ADB:-/mnt/c/Users/Wiifree/AppData/Local/Android/Sdk/platform-tools/adb.exe}
compose="docker compose -f /home/wiifree/Projects/WireCore/Intern/WireVault/WireVault/docker-compose.yml -f /home/wiifree/Projects/WireCore/Intern/WireVault/WireVault/docker-compose.override.yml"
# The fingerprint prompts (turning it on, unlocking) get finger 1 once the
# system prompt has the focus.
(while :; do
	# </dev/null: a Windows program in a background job must not wait for the
	# terminal.
	if "$adb" shell dumpsys window </dev/null | grep -q 'mCurrentFocus=.*BiometricPrompt'; then
		sleep 1
		"$adb" -e emu finger touch 1 </dev/null >/dev/null || true
		sleep 1
		"$adb" -e emu finger remove 1 </dev/null >/dev/null || true
		sleep 2
	fi
	sleep 1
done) &
toucher=$!
trap 'kill $toucher' EXIT
flows() {
	(cd /home/wiifree/Projects/WireCore/Intern/WireVault/WireVault && $compose exec -T wirevault_mobile_dev sh -c \
		"cd /workspace/apps/mobile/e2e && maestro --host host.docker.internal test \
		-e EMAIL=mobile@example.com -e EMAIL2=mobile2@example.com \
		-e LOGIN_PASSWORD='Login-Pw!4f7Qz9Lm2Xv' \
		-e MASTER_PASSWORD='Master-Pw#8kT3rNw5Yb1' $1")
}
sql() {
	docker exec wirevault_db mariadb -uwirevault -pwirevault wirevault_mobile -N -e "$1" 2>/dev/null
}
# Restarts the dev server on 8088 with extra settings ("$@"), keeping the
# running one's BETTER_AUTH_SECRET (the app's session stays valid).
server() {
	docker exec wirevault_mobile_dev sh -c '
		# [n] and [s]: the patterns must not match this shell itself.
		pid=$(pgrep -f "[n]ode .*[s]rc/server.ts" | head -n 1)
		tr "\0" "\n" < /proc/$pid/environ | grep ^BETTER_AUTH_SECRET= > /tmp/e2e-secret
		pkill -f "[s]rc/server.ts"; sleep 2'
	docker exec -d -w /workspace/apps/server wirevault_mobile_dev sh -c \
		"export \$(cat /tmp/e2e-secret); rm /tmp/e2e-secret; exec env WEB_ROOT=../web/dist HIBP_MODE=offline \
		HIBP_DATA_DIR=../web/e2e/fixtures/hibp RATE_LIMIT_MAX=6000 PUBLIC_URL=http://localhost:8088 \
		SERVER_PORT=8088 REGISTRATION=open $* npx tsx src/server.ts > /workspace/tmp/server.log 2>&1"
	until docker exec wirevault_mobile_dev curl -sf localhost:8088/api/v1/instance >/dev/null; do sleep 2; done
}

# 1. The flows of config.yaml: connect, unlock, fingerprint, lock, background.
# Every session ends first, so the browser signs in as the first account.
if [ "$from" -le 1 ]; then
	sql "DELETE FROM Session"
	flows .
fi

# 2. A restart of the phone: the emulator reboots, the PIN opens it again,
# the forwards come back; then the master password is needed once.
if [ "$from" -le 2 ] && [ "$to" -ge 2 ]; then
"$adb" reboot </dev/null
"$adb" wait-for-device </dev/null
until [ "$("$adb" shell getprop sys.boot_completed </dev/null | tr -d '\r')" = 1 ]; do sleep 2; done
# The PIN opens the keyguard (asked again until it is gone).
for attempt in 1 2 3 4 5 6; do
	sleep 5
	"$adb" shell input keyevent KEYCODE_WAKEUP </dev/null
	"$adb" shell wm dismiss-keyguard </dev/null
	sleep 2
	"$adb" shell input text 1111 </dev/null
	"$adb" shell input keyevent 66 </dev/null
	sleep 2
	"$adb" shell dumpsys window </dev/null | grep -q 'isKeyguardShowing=false' && break
done
"$adb" shell svc power stayon true </dev/null
"$adb" reverse tcp:8087 tcp:8087 </dev/null
"$adb" reverse tcp:8088 tcp:8088 </dev/null
flows restart/reboot.yaml
fi

[ "$to" -ge 3 ] || exit 0
if [ "$from" -le 3 ]; then

# 3. Another account while a change waits: one change in the app's database
# (no editing exists yet), the old account's sessions ended at the server.
"$adb" shell am force-stop net.wirecore.wirevault </dev/null
db=/home/wiifree/Projects/WireCore/Intern/WireVault/WireVault-mobile/tmp/e2e-wirevault.db
"$adb" exec-out run-as net.wirecore.wirevault cat files/SQLite/wirevault.db </dev/null >"$db"
user=$(sql "SELECT id FROM User WHERE email = 'mobile@example.com'")
docker exec -w /workspace wirevault_mobile_dev node apps/mobile/e2e/pending.mjs \
	tmp/e2e-wirevault.db http://localhost:8088 "$user"
"$adb" push "$(wslpath -w "$db")" /data/local/tmp/wirevault.db </dev/null >/dev/null
"$adb" shell run-as net.wirecore.wirevault sh -c \
	"'cat /data/local/tmp/wirevault.db > files/SQLite/wirevault.db; rm -f files/SQLite/wirevault.db-wal files/SQLite/wirevault.db-shm'" </dev/null
"$adb" shell rm /data/local/tmp/wirevault.db </dev/null
rm -f "$db"
sql "DELETE FROM Session WHERE userId = '$user'"
flows switch
fi

# 4. Reading the vault (Task 7): items of every type for the first account
# (items.mjs adds what is missing), then the vault flows; they connect only
# if the app is not connected (after phase 3).
if [ "$from" -le 4 ] && [ "$to" -ge 4 ]; then
	docker exec -w /workspace wirevault_mobile_dev npx tsx apps/mobile/e2e/items.mjs mobile@example.com
	# Other accounts' sessions end, so a connect signs the browser in as the first.
	sql "DELETE FROM Session WHERE userId <> (SELECT id FROM User WHERE email = 'mobile@example.com')"
	flows vault
fi

# 5. A suspended WireCloud area (M-Nur-lesen): the server in `wirecloud`
# mode (placeholder WireCloud settings, nothing is asked there) with the
# first account's private area suspended; afterwards back to `local`.
if [ "$to" -ge 5 ]; then
	server AUTH_MODE=wirecloud WIRECLOUD_URL=http://wirecloud.invalid \
		WIRECLOUD_OIDC_CLIENT_ID=e2e WIRECLOUD_OIDC_CLIENT_SECRET=e2e
	sql "INSERT INTO WcPlan (userId, suspendedAt, updatedAt) SELECT id, NOW(3), NOW(3) FROM User WHERE email = 'mobile@example.com'"
	status=0
	flows suspended || status=$?
	sql "DELETE FROM WcPlan"
	server
	[ "$status" -eq 0 ] || exit "$status"
fi
echo "mobile e2e: all flows passed"
