# The settings helpers of run.sh (sourced there and by restore.test.sh):
# adb calls through WSL that may drop, and settings read and put back so
# that the emulator ends as it was. They use $adb.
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
# The system's dark mode as `cmd uimode night` reports it ("no", "yes",
# "auto" …); an unreadable one stops the run before anything is changed.
night() {
	out=$(adb_try shell cmd uimode night) || return 1
	out=$(printf %s "$out" | tr -d '\r' | sed -n 's/^Night mode: //p')
	if [ -z "$out" ]; then
		echo "run.sh: night mode not read" >&2
		return 1
	fi
	printf '%s\n' "$out"
}
# The system's dark mode set to "$1", read back until it holds.
put_night() {
	for attempt in 1 2 3 4 5; do
		"$adb" shell cmd uimode night "$1" </dev/null >/dev/null 2>&1 || true
		sleep 1
		now=$(night 2>/dev/null) || now=unread
		[ "$now" = "$1" ] && return 0
		sleep 3
	done
	echo "run.sh: night mode not set (is $now, want $1)" >&2
	return 1
}
