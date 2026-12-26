#!/bin/sh
# The settings helpers of run.sh (settings.sh) without an emulator: a fake
# adb keeps the secure settings in files and answers as adb.exe does (CRLF);
# `adb=false` is an emulator that never answers. Run in the mobile container:
# `sh apps/mobile/e2e/restore.test.sh`.
set -u
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
mkdir "$dir/settings"
cat >"$dir/adb" <<'FAKE'
#!/bin/sh
# `adb shell <command>` runs the command here; `settings` uses
# $FAKE/settings, and the first $FAKE/drop puts are lost (WSL's interop);
# `cmd uimode night` uses $FAKE/night, never changed while $FAKE/stuck exists.
[ "$1" = shell ] || exit 1
shift
exec sh -c '
settings() {
	f="$FAKE/settings/$3"
	case $1 in
	get) if [ -e "$f" ]; then printf "%s\r\n" "$(cat "$f")"; else printf "null\r\n"; fi ;;
	put)
		drop=$(cat "$FAKE/drop" 2>/dev/null || echo 0)
		if [ "$drop" -gt 0 ]; then echo $((drop - 1)) >"$FAKE/drop"; else printf %s "$4" >"$f"; fi ;;
	delete) rm -f "$f" ;;
	esac
}
cmd() {
	if [ $# -eq 2 ]; then
		printf "Night mode: %s\r\n" "$(cat "$FAKE/night" 2>/dev/null || echo no)"
	elif [ ! -e "$FAKE/stuck" ]; then
		printf %s "$3" >"$FAKE/night"
	fi
}
'"$*"
FAKE
chmod +x "$dir/adb"
export FAKE="$dir"
# No waiting between tries.
sleep() { :; }
. "$(dirname "$0")/settings.sh"

failed=0
check() {
	if [ "$2" = "$3" ]; then echo "ok   $1"; else
		echo "FAIL $1: got '$2', want '$3'"
		failed=1
	fi
}

adb="$dir/adb"
printf 'a/b' >"$dir/settings/autofill_service"
printf '' >"$dir/settings/credential_service"
check 'setting reads a value' "$(setting secure autofill_service)" 'a/b'
check 'setting reads an empty value' "$(setting secure credential_service)" ''
check 'setting reads a missing one as null' "$(setting secure credential_service_primary)" 'null'

put_back autofill_service 'c/d' 2>/dev/null
check 'put_back writes a value' "$(cat "$dir/settings/autofill_service")" 'c/d'
put_back autofill_service null 2>/dev/null
check 'put_back deletes for null' "$([ -e "$dir/settings/autofill_service" ] && echo kept || echo gone)" 'gone'
echo 2 >"$dir/drop"
put_back autofill_service 'e/f' 2>/dev/null
check 'put_back tries again after lost puts' "$?:$(cat "$dir/settings/autofill_service")" '0:e/f'
echo 9 >"$dir/drop"
put_back autofill_service 'g/h' 2>/dev/null
check 'put_back fails when every put is lost' "$?" '1'
rm -f "$dir/drop"

primary=null
services=x/y
printf 'x/y' >"$dir/settings/credential_service"
check_credentials 2>/dev/null
check 'check_credentials passes what was put back' "$?" '0'
# Deleting the primary after the list makes Android write an empty list.
printf '' >"$dir/settings/credential_service"
check_credentials 2>/dev/null
check 'check_credentials finds a changed setting' "$?" '1'

check 'night reads the dark mode' "$(night)" 'no'
put_night yes 2>/dev/null
check 'put_night sets it and reads it back' "$?:$(night)" '0:yes'
put_night no 2>/dev/null
check 'put_night puts it back' "$?:$(cat "$dir/night")" '0:no'
touch "$dir/stuck"
put_night yes 2>/dev/null
check 'put_night fails when the mode does not change' "$?" '1'
rm -f "$dir/stuck"

adb=false
night >/dev/null 2>&1
check 'night fails without an answer' "$?" '1'
put_night no 2>/dev/null
check 'put_night fails without an answer' "$?" '1'
setting secure autofill_service >/dev/null 2>&1
check 'setting fails without an answer' "$?" '1'
put_back autofill_service null 2>/dev/null
check 'put_back fails without an answer, also for null' "$?" '1'
check_credentials 2>/dev/null
check 'check_credentials fails without an answer' "$?" '1'
adb_try shell true 2>/dev/null
check 'adb_try fails after five tries' "$?" '1'

exit "$failed"
