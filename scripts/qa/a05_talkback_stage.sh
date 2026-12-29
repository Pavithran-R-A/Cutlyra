#!/usr/bin/env bash
# A05 - TalkBack listening session: stage, verify and restore.
#
# A05 needs a human ear, so this script only does the mechanical part: it takes
# a snapshot of the device's accessibility settings, turns TalkBack on, checks
# that the service really attached, and restores the snapshot afterwards. Run
# the same script twice - once with `stage`, once with `restore` - around the
# listening session.
#
#   ./a05_talkback_stage.sh stage   --serial CIUWEMJBPBDUWC7D
#   ...owner listens...
#   ./a05_talkback_stage.sh restore --serial CIUWEMJBPBDUWC7D
#
# The snapshot is written to the evidence directory named by --out so the
# restore half still works if the shell session is lost: pass --from <file>.
set -euo pipefail

SERIAL=""
OUT="qa-evidence/a05-talkback"
FROM=""
PACKAGE="app.cutlyra.editor"
CMD="${1:-}"
shift || true

while [ $# -gt 0 ]; do
	case "$1" in
	--serial) SERIAL="$2"; shift 2 ;;
	--out) OUT="$2"; shift 2 ;;
	--from) FROM="$2"; shift 2 ;;
	--package) PACKAGE="$2"; shift 2 ;;
	*) echo "unknown argument: $1" >&2; exit 2 ;;
	esac
done

if [ -z "$SERIAL" ]; then
	echo "--serial is required (adb devices)" >&2
	exit 2
fi

ADB="adb -s $SERIAL"
TALKBACK="com.google.android.marvin.talkback/com.google.android.marvin.talkback.TalkBackService"
SNAP="$OUT/accessibility-snapshot.env"

get() { $ADB shell "settings get secure $1" | tr -d '\r'; }
# An empty snapshot value must be deleted, not written: `settings put secure K `
# is rejected with "Bad arguments", and this phone reports '' (not null) when no
# accessibility service was ever enabled.
put() {
	if [ -z "${2:-}" ]; then
		$ADB shell "settings delete secure $1" >/dev/null
	else
		$ADB shell "settings put secure $1 $2" >/dev/null
	fi
}

case "$CMD" in
stage)
	mkdir -p "$OUT"
	if ! $ADB shell pm list packages | tr -d '\r' | grep -qx "package:com.google.android.marvin.talkback"; then
		echo "FAIL: TalkBack is not installed on $SERIAL" >&2
		exit 1
	fi

	EAS="$(get enabled_accessibility_services)"
	AE="$(get accessibility_enabled)"
	TE="$(get touch_exploration_enabled)"

	cat > "$SNAP" <<-EOF
	# A05 snapshot taken $(date -u +%Y-%m-%dT%H:%M:%SZ) on $SERIAL
	PRE_EAS='$EAS'
	PRE_AE='$AE'
	PRE_TE='$TE'
	EOF
	echo "snapshot -> $SNAP"
	echo "  enabled_accessibility_services=$EAS"
	echo "  accessibility_enabled=$AE"
	echo "  touch_exploration_enabled=$TE"

	NEW_EAS="$TALKBACK"
	if [ "$EAS" != "null" ] && [ -n "$EAS" ] && [ "$EAS" != "$TALKBACK" ]; then
		NEW_EAS="$EAS:$TALKBACK"
	fi
	put enabled_accessibility_services "$NEW_EAS"
	put accessibility_enabled 1
	sleep 3

	# The service must actually be running, not merely listed in settings.
	if ! $ADB shell dumpsys accessibility | tr -d '\r' | grep -q "marvin.talkback"; then
		echo "FAIL: TalkBack did not attach (dumpsys accessibility shows no marvin.talkback)" >&2
		echo "      restoring the snapshot so the device is left as found" >&2
		"$0" restore --serial "$SERIAL" --from "$SNAP" || true
		exit 1
	fi
	echo "PASS: TalkBack attached"
	# MainActivity is not exported (PERMISSION DENIAL via `am start -n`), so go
	# through the launcher intent like the other QA drivers do.
	$ADB shell monkey -p "$PACKAGE" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || true
	echo
	echo "Owner script for the listening session (each step must be understandable by ear alone):"
	echo "  1. Home list: does it say the project name, duration and that it is a button?"
	echo "  2. Open a project: 'Close project', 'Export', the preview area."
	echo "  3. Focus a clip: name, duration, 'selected'; then the two trim handles:"
	echo "     'Start N seconds, Trim clip start' and 'End N seconds, Trim clip end'."
	echo "  4. Arrow key on a focused trim handle: a new value must be announced, once."
	echo "  5. Export sheet: resolution, frame rate, quality radio groups announce"
	echo "     the selected option."
	echo "  6. After export: 'Saved to Gallery' is announced."
	echo
	echo "When finished: $0 restore --serial $SERIAL --from $SNAP"
	;;
restore)
	if [ -n "$FROM" ]; then
		SNAP="$FROM"
	fi
	if [ ! -f "$SNAP" ]; then
		echo "FAIL: no snapshot at $SNAP (pass --from)" >&2
		exit 1
	fi
	# shellcheck disable=SC1090
	. "$SNAP"
	put enabled_accessibility_services "$PRE_EAS"
	put accessibility_enabled "$PRE_AE"
	if [ "$PRE_TE" != "null" ] && [ -n "$PRE_TE" ]; then
		put touch_exploration_enabled "$PRE_TE"
	fi
	sleep 1
	echo "restored:"
	echo "  enabled_accessibility_services=$(get enabled_accessibility_services) (was $PRE_EAS)"
	echo "  accessibility_enabled=$(get accessibility_enabled) (was $PRE_AE)"
	;;
*)
	echo "usage: $0 {stage|restore} --serial SERIAL [--out DIR] [--from SNAPSHOT]" >&2
	exit 2
	;;
esac
