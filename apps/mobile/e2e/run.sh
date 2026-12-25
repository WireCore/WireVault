#!/bin/sh
# The mobile E2E (Tasks 6 to 8): Maestro in the mobile container against
# the Windows emulator, the fingerprint touched over adb while they run.
# Needs: the mobile dev server on 8088 with the account from seed.mjs, Metro
# on 8087, the debug build installed (scripts/mobile/android.sh install), a
# PIN 1111 and fingerprint 1 enrolled on the emulator, the second account
# mobile2@example.com (README.md). Run from WSL; it reboots the emulator.
# `run.sh 2` starts at the restart, `run.sh 3` at the account switch,
# `run.sh 4` at reading the vault, `run.sh 5` at a suspended WireCloud
# area, `run.sh 6` at editing, `run.sh 7` at offline editing, `run.sh 8` at
# Send and sharing, `run.sh 9` at autofill, `run.sh 10` at passkeys;
# `run.sh 1 2` stops after the restart.
set -eu
from=${1:-1}
to=${2:-10}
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
		-e MASTER_PASSWORD='Master-Pw#8kT3rNw5Yb1' ${2:-} $1")
}
sql() {
	docker exec wirevault_db mariadb -uwirevault -pwirevault wirevault_mobile -N -e "$1" 2>/dev/null
}
# An adb call tried up to five times: WSL's interop drops calls at times
# (UtilAcceptVsock … accept4 failed); fails only when every try failed.
adb_try() {
	for attempt in 1 2 3 4 5; do
		"$adb" "$@" </dev/null && return 0
		sleep 3
	done
	echo "run.sh: adb $* failed" >&2
	return 1
}
# A setting ("$1": secure or global) read with adb_try, between two marker
# lines: an empty value ("" is a value, e.g. an empty list) is told from a
# call that brought nothing. An unreadable one stops the run (set -e) before
# anything is changed.
setting() {
	out=$(adb_try shell "echo begin; settings get $1 $2; echo end") || return 1
	out=$(printf %s "$out" | tr -d '\r')
	if [ "$(printf '%s\n' "$out" | sed -n '1p;3p;4p' | tr '\n' ' ')" != "begin end " ]; then
		echo "run.sh: setting $2 not read" >&2
		return 1
	fi
	printf '%s\n' "$out" | sed -n 2p
}
# Both credential settings read once more after the restore: putting back
# one can change the other.
check_credentials() {
	for name in credential_service_primary credential_service; do
		[ "$name" = credential_service ] && want=${services:-null} || want=${primary:-null}
		now=$(setting secure "$name") || return 1
		# Empty or null: none, as put_back.
		if [ "${now:-null}" != "$want" ]; then
			echo "run.sh: setting $name changed after the restore (is $now, was $want)" >&2
			return 1
		fi
	done
}
# A secure setting as it was read before (empty or null: none), read back
# until it holds (a dropped call or the system may undo it).
put_back() {
	want=${2:-null}
	for attempt in 1 2 3 4 5; do
		if [ "$want" = null ]; then
			"$adb" shell settings delete secure "$1" </dev/null >/dev/null 2>&1 || true
		else
			"$adb" shell settings put secure "$1" "$want" </dev/null >/dev/null 2>&1 || true
		fi
		sleep 1
		now=$("$adb" shell settings get secure "$1" </dev/null 2>/dev/null) || now=unread
		now=$(printf %s "$now" | tr -d '\r')
		[ "${now:-null}" = "$want" ] && return 0
		sleep 3
	done
	echo "run.sh: setting $1 not put back (is ${now:-null}, was $want)" >&2
	return 1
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
if [ "$from" -le 5 ] && [ "$to" -ge 5 ]; then
	server AUTH_MODE=wirecloud WIRECLOUD_URL=http://wirecloud.invalid \
		WIRECLOUD_OIDC_CLIENT_ID=e2e WIRECLOUD_OIDC_CLIENT_SECRET=e2e
	sql "INSERT INTO WcPlan (userId, suspendedAt, updatedAt) SELECT id, NOW(3), NOW(3) FROM User WHERE email = 'mobile@example.com'"
	status=0
	flows suspended || status=$?
	sql "DELETE FROM WcPlan"
	server
	[ "$status" -eq 0 ] || exit "$status"
fi
# 6. Editing (Task 8): a custom type, a note with a small and a 25 MB
# attachment and the item of the offline edit (items.mjs extras), then the
# edit flows. Afterwards no decrypted attachment may be left in the cache.
if [ "$from" -le 6 ] && [ "$to" -ge 6 ]; then
	docker exec -w /workspace wirevault_mobile_dev npx tsx apps/mobile/e2e/items.mjs mobile@example.com extras
	sql "DELETE FROM Session WHERE userId <> (SELECT id FROM User WHERE email = 'mobile@example.com')"
	flows edit
	left=$("$adb" shell run-as net.wirecore.wirevault ls cache/attachments </dev/null 2>/dev/null | tr -d '\r' || true)
	if [ -n "$left" ]; then
		echo "decrypted attachments left in the cache: $left" >&2
		exit 1
	fi
fi

# 7. Offline (Task 8): the server cut off (the forward removed) for the
# offline edit and a restart; meanwhile the same item changes at the
# server; with the forward back the change goes out and is merged.
if [ "$from" -le 7 ] && [ "$to" -ge 7 ]; then
	docker exec -w /workspace wirevault_mobile_dev npx tsx apps/mobile/e2e/items.mjs mobile@example.com extras
	# Online once first: the app's offline copy then holds these values.
	flows offline/open.yaml
	"$adb" reverse --remove tcp:8088 </dev/null || true
	status=0
	flows offline/edit.yaml || status=$?
	if [ "$status" -eq 0 ]; then
		docker exec -w /workspace wirevault_mobile_dev npx tsx apps/mobile/e2e/items.mjs \
			mobile@example.com change Offline-Test password Server-Wort-3 || status=$?
	fi
	"$adb" reverse tcp:8088 tcp:8088 </dev/null
	[ "$status" -eq 0 ] || exit "$status"
	flows offline/sync.yaml
fi
# 8. Send and sharing (Task 9): an org of both accounts and the logins
# "Teilen-Test" (private) and "Org-Teilen-Test" (org vault) shared with nobody
# (items.mjs org, which prints the second account's key fingerprints the
# share flows must show in full).
if [ "$from" -le 8 ] && [ "$to" -ge 8 ]; then
	keys=$(docker exec -w /workspace wirevault_mobile_dev npx tsx apps/mobile/e2e/items.mjs \
		mobile@example.com org mobile2@example.com)
	fingerprint=$(echo "$keys" | sed -n 's/^FINGERPRINT=//p')
	member=$(echo "$keys" | sed -n 's/^MEMBER_FINGERPRINT=//p')
	[ -n "$fingerprint" ] && [ -n "$member" ] || { echo "no fingerprints from items.mjs org" >&2; exit 1; }
	sql "DELETE FROM Session WHERE userId <> (SELECT id FROM User WHERE email = 'mobile@example.com')"
	# The file the file Send picks (33 bytes), through the app's Windows
	# folder (the only one these runs may write to).
	printf 'Testdatei fuer einen Datei-Send.\n' >/mnt/c/Projekte/Wirecore/WireVault-mobile/send-test.txt
	"$adb" push 'C:\Projekte\Wirecore\WireVault-mobile\send-test.txt' /sdcard/Download/send-test.txt </dev/null >/dev/null
	rm -f /mnt/c/Projekte/Wirecore/WireVault-mobile/send-test.txt
	"$adb" shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE \
		-d file:///sdcard/Download/send-test.txt </dev/null >/dev/null
	flows share "-e 'FINGERPRINT=$fingerprint' -e 'MEMBER_FINGERPRINT=$member'"
fi
# 9. Autofill (Task 10): the login "Autofill-Test" for the dev server's
# sign-in page (items.mjs autofill); Chrome's web sessions end, so the page
# shows its form (the app's session stays). The flows choose WireVault as
# the autofill service; Chrome gets its autofill feature for the phase only.
# Afterwards (also when cut off) the settings are what they were (choosing
# the autofill service on Android 14+ also makes WireVault the credential
# provider) and Chrome's command line is gone.
if [ "$from" -le 9 ] && [ "$to" -ge 9 ]; then
	docker exec -w /workspace wirevault_mobile_dev npx tsx apps/mobile/e2e/items.mjs mobile@example.com autofill
	sql "DELETE FROM Session WHERE userAgent IS NULL OR userAgent NOT LIKE 'WireVault mobile%'"
	before=$(setting secure autofill_service)
	services=$(setting secure credential_service)
	primary=$(setting secure credential_service_primary)
	debug=$(setting global debug_app)
	# Chrome's own command line, if any, waits beside it until the restore.
	cmdline=/data/local/tmp/chrome-command-line
	status=0
	# Also when the run is cut off (Ctrl-C, a dead container): the setting
	# first, then the flag (Chrome then starts with Google's autofill again).
	# Every step runs even when one before failed; a failed one fails the run.
	restore() {
		trap 'kill $toucher' EXIT
		trap - INT TERM
		restored=0
		put_back autofill_service "$before" || restored=1
		# The primary first: deleting it after the list makes Android write
		# an empty list.
		put_back credential_service_primary "$primary" || restored=1
		put_back credential_service "$services" || restored=1
		check_credentials || restored=1
		adb_try shell "rm -f $cmdline; if [ -e $cmdline.wirevault ]; then mv $cmdline.wirevault $cmdline; fi" || restored=1
		if [ -z "$debug" ] || [ "$debug" = null ]; then
			adb_try shell am clear-debug-app || restored=1
		else
			adb_try shell am set-debug-app --persistent "$debug" || restored=1
		fi
		adb_try shell am force-stop com.android.chrome || restored=1
		return "$restored"
	}
	trap 'restore; kill $toucher' EXIT
	trap 'exit 130' INT TERM
	adb_try shell "if [ -e $cmdline ] && [ ! -e $cmdline.wirevault ]; then mv $cmdline $cmdline.wirevault; fi"
	adb_try shell settings delete secure autofill_service >/dev/null
	# Chrome 133's "Autofill using another service" needs its feature; Chrome
	# reads the command-line file as the debug app (a flags page would leave
	# the connect flows' custom tabs without accessibility tree).
	adb_try shell "echo '_ --enable-features=AutofillVirtualViewStructureAndroid' > $cmdline"
	adb_try shell am set-debug-app --persistent com.android.chrome
	adb_try shell am force-stop com.android.chrome
	flows autofill || status=$?
	restore || [ "$status" -ne 0 ] || status=1
	[ "$status" -eq 0 ] || exit "$status"
fi
# 10. Passkeys (Task 11): no login "localhost" of an earlier run (items.mjs
# autofill), the test page (e2e/passkeys/rp) in the dev server's web root and
# WireVault as an enabled credential provider for the phase only; afterwards
# (also when cut off) the providers are what they were and the page is gone.
if [ "$from" -le 10 ] && [ "$to" -ge 10 ]; then
	docker exec -w /workspace wirevault_mobile_dev npx tsx apps/mobile/e2e/items.mjs mobile@example.com autofill
	web=/home/wiifree/Projects/WireCore/Intern/WireVault/WireVault-mobile/apps/web/dist/e2e-passkeys
	provider=net.wirecore.wirevault/net.wirecore.wirevault.autofill.WirevaultCredentialService
	services=$(setting secure credential_service)
	primary=$(setting secure credential_service_primary)
	status=0
	restore_passkeys() {
		trap 'kill $toucher' EXIT
		trap - INT TERM
		restored=0
		# The primary first: deleting it after the list makes Android write
		# an empty list.
		put_back credential_service_primary "$primary" || restored=1
		put_back credential_service "$services" || restored=1
		check_credentials || restored=1
		rm -rf "$web"
		return "$restored"
	}
	trap 'restore_passkeys; kill $toucher' EXIT
	trap 'exit 130' INT TERM
	mkdir -p "$web"
	cp /home/wiifree/Projects/WireCore/Intern/WireVault/WireVault-mobile/apps/mobile/e2e/passkeys/rp/* "$web/"
	adb_try shell settings put secure credential_service "$provider"
	adb_try shell settings put secure credential_service_primary "$provider"
	flows passkeys || status=$?
	restore_passkeys || [ "$status" -ne 0 ] || status=1
	[ "$status" -eq 0 ] || exit "$status"
fi
echo "mobile e2e: all flows passed"
