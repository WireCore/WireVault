#!/bin/sh
# The large-vault measurement (docs/mobile.md "Large vaults"): unlocks a
# vault of 10 000 logins in the release build with the timings on
# (scripts/mobile/android.sh release, install-release) and prints, per run,
# the app's `WV-PERF` line, the time from the tap on "Entsperren" to the
# list without M-Biometrie's offer (`to-list`, ms) and the app's PSS (kB),
# then the median of every value. Run from WSL, through the heavy lock.
# Needs the mobile dev server on 8088 and the emulator (README.md).
#   first  `pm clear`, connect, unlock (perf/connect-unlock.yaml)
#   later  the connected app stopped and started again, unlock (perf/unlock.yaml)
# Usage: apps/mobile/e2e/perf/large-vault.sh <first|later> [runs=3]
set -eu
mode=${1:?usage: large-vault.sh first|later [runs]}
runs=${2:-3}
case $mode in
first) flow=connect-unlock.yaml ;;
later) flow=unlock.yaml ;;
*)
	echo "usage: large-vault.sh first|later [runs]" >&2
	exit 2
	;;
esac
# The account with the large vault, kept apart from the E2E accounts.
email=${EMAIL:-mobile3@example.com}
adb=${ADB:-/mnt/c/Users/Wiifree/AppData/Local/Android/Sdk/platform-tools/adb.exe}
app=net.wirecore.wirevault
compose="docker compose -f /home/wiifree/Projects/WireCore/Intern/WireVault/WireVault/docker-compose.yml -f /home/wiifree/Projects/WireCore/Intern/WireVault/WireVault/docker-compose.override.yml"
sql() {
	docker exec wirevault_db mariadb -uwirevault -pwirevault wirevault_mobile -N -e "$1" 2>/dev/null
}

# The vault "Masse": items.mjs bulk adds N more, so only what is missing.
# Bulk vaults are the account's own with more than 100 items.
have=$(sql "SELECT COALESCE(MAX(n), 0) FROM (SELECT COUNT(*) n FROM Item i
	JOIN Vault v ON v.id = i.vaultId JOIN User u ON u.id = v.ownerUserId
	WHERE u.email = '$email' AND i.deletedAt IS NULL GROUP BY i.vaultId) c WHERE n > 100")
if [ "$have" -lt 10000 ]; then
	docker exec -w /workspace wirevault_mobile_dev npx tsx apps/mobile/e2e/items.mjs "$email" bulk $((10000 - have))
fi
"$adb" reverse tcp:8088 tcp:8088 >/dev/null

unlock() {
	if [ "$mode" = first ]; then
		# The custom tab must sign in as this account, not keep another's session.
		sql "DELETE FROM Session"
		"$adb" shell pm clear "$app" >/dev/null
	else
		"$adb" shell am force-stop "$app"
	fi
	"$adb" logcat -c
	(cd /home/wiifree/Projects/WireCore/Intern/WireVault/WireVault && $compose exec -T wirevault_mobile_dev sh -c \
		"cd /workspace/apps/mobile/e2e && maestro --host host.docker.internal test \
		-e EMAIL='$email' -e LOGIN_PASSWORD='Login-Pw!4f7Qz9Lm2Xv' \
		-e MASTER_PASSWORD='Master-Pw#8kT3rNw5Yb1' perf/$flow")
}

results=$(mktemp)
trap 'rm -f "$results"' EXIT
run=0
while [ "$run" -lt "$runs" ]; do
	run=$((run + 1))
	# Chrome 133 leaves the sign-in page out of the accessibility tree at
	# times (README.md): a failed flow is run again from the start, twice.
	unlock || unlock || unlock
	# The line follows the list's first render; give it a moment.
	line=
	tries=0
	until [ -n "$line" ] || [ "$tries" -ge 15 ]; do
		line=$("$adb" logcat -d -s ReactNativeJS | tr -d '\r' | grep -o 'WV-PERF {.*' | tail -n 1 || true)
		[ -n "$line" ] || sleep 2
		tries=$((tries + 1))
	done
	[ -n "$line" ] || {
		echo "run $run: no WV-PERF line (a build without EXPO_PUBLIC_WV_PERF=1?)" >&2
		exit 1
	}
	echo "$line"
	sleep 10
	pss=$("$adb" shell dumpsys meminfo "$app" | tr -d '\r' | awk '/TOTAL PSS:/ { print $3; exit }')
	echo "PSS $pss"
	# to-list = list - unlock-tap - (offer-close - offer-open); no offer, nothing off.
	echo "${line#WV-PERF }" | jq -c --argjson pss "$pss" \
		'. + {pss: $pss, "to-list": (.marks.list - .marks["unlock-tap"]
			- ((.marks["offer-close"] // 0) - (.marks["offer-open"] // 0)))}' >>"$results"
	echo "to-list $(tail -n 1 "$results" | jq '."to-list"')"
done
echo "median of $runs ($mode):"
# Every number by its path (marks.list, calls.openItem.ms …), its median.
jq -rs '[.[] | [paths(numbers) as $p | {key: ($p | join(".")), value: getpath($p)}] | .[]]
	| group_by(.key)[]
	| (map(.value) | sort) as $v
	| "\(.[0].key) \(if ($v | length) % 2 == 1 then $v[($v | length) / 2 | floor]
		else ($v[($v | length) / 2 - 1] + $v[($v | length) / 2]) / 2 end)"' "$results"
