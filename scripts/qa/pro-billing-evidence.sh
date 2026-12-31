#!/usr/bin/env bash
# pro-billing-evidence.sh — record the real Play Billing matrix for cutlyra_pro.
#
# The matrix itself lives in docs/release-ops/pro-billing-matrix.json: one row per
# Play lifecycle case (approved, pending, cancelled, acknowledgement, restore,
# reinstall, refund, offline, process death). This script does NOT drive Play - the
# purchase sheet is Google's UI, on a real account, and pretending to automate it
# would produce evidence nobody could trust. What it does is make the evidence
# impossible to flatter:
#
#   doctor                 what device/build/Play state you are about to test, and
#                          which rows already have a recorded result
#   record <id> ...        capture device state, installed build, logcat and a
#                          screenshot for one row, and write its result
#   attach <id> <name> <f> add a human-produced artefact (order-state, export-check)
#   annotate <id> "text"   append a timestamped, auditable note to that row
#   preflight              refuse the matrix outright if this device cannot transact
#   check                  refuse "pass" on any row that is missing required
#                          evidence; exits non-zero while the matrix is incomplete
#
#   bash scripts/qa/pro-billing-evidence.sh doctor
#   bash scripts/qa/pro-billing-evidence.sh record approved --result pass --apk dist/app-release.apk --note "..."
#   bash scripts/qa/pro-billing-evidence.sh attach approved order-state order.png
#   bash scripts/qa/pro-billing-evidence.sh annotate approved "alias qa1, always-approves"
#   bash scripts/qa/pro-billing-evidence.sh check
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MATRIX="$ROOT/docs/release-ops/pro-billing-matrix.json"
# `python3` on this platform can be an App Execution Alias that exists on PATH but
# refuses to run, which would silently produce an empty matrix. Prove each
# candidate actually starts before trusting it.
pick_python() {
	local c
	for c in python3 python; do
		if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys' >/dev/null 2>&1; then
			printf '%s' "$c"
			return 0
		fi
	done
	return 1
}
PY="$(pick_python)" || {
	echo "a working python3 is required for the matrix helpers" >&2
	exit 2
}
ADB_BIN="${ADB:-adb}"

usage() {
	sed -n '2,32p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
	exit 2
}

[ -f "$MATRIX" ] || {
	echo "matrix not found: $MATRIX" >&2
	exit 2
}

# One device at a time: two attached devices would silently record the wrong one.
serial() {
	if [ -n "${ANDROID_SERIAL:-}" ]; then printf '%s' "$ANDROID_SERIAL"; return; fi
	local n
	n=$("$ADB_BIN" devices | awk 'NR>1 && $2=="device"' | wc -l | tr -d ' ')
	if [ "$n" != "1" ]; then
		echo "expected exactly one attached device in 'device' state, found $n." >&2
		echo "set ANDROID_SERIAL to choose one." >&2
		"$ADB_BIN" devices -l >&2
		exit 2
	fi
	"$ADB_BIN" devices | awk 'NR>1 && $2=="device" {print $1; exit}'
}

evidence_dir() {
	local d="${PRO_EVIDENCE_DIR:-$ROOT/qa-evidence/pro-billing-$(date +%Y%m%d)}"
	mkdir -p "$d"
	printf '%s' "$d"
}

rows() {
	"$PY" - "$MATRIX" <<'PY'
import json, sys
m = json.load(open(sys.argv[1], encoding="utf-8"))
for r in m["rows"]:
    print("%s\t%s\t%s" % (r["id"], r["title"], ",".join(r["evidence"])))
PY
}

row_field() {
	"$PY" - "$MATRIX" "$1" "$2" <<'PY'
import json, sys
m = json.load(open(sys.argv[1], encoding="utf-8"))
for r in m["rows"]:
    if r["id"] == sys.argv[2]:
        v = r.get(sys.argv[3], "")
        print(v if isinstance(v, str) else "\n".join(v))
        break
else:
    sys.exit(3)
PY
}

recorded_result() {
	"$PY" - "$1" "$2" <<'PY' 2>/dev/null || true
import json, os, sys
p = os.path.join(sys.argv[1], "rows.jsonl")
last = None
if not os.path.exists(p):
    sys.exit(0)
for line in open(p, encoding="utf-8"):
    line = line.strip()
    if not line:
        continue
    row = json.loads(line)
    if row.get("id") == sys.argv[2] and "result" in row:
        last = row
print(last.get("result", "") if last else "")
PY
}

cmd_doctor() {
	local dir s
	dir="$(evidence_dir)"
	s="$(serial)"
	echo "== device =="
	"$ADB_BIN" -s "$s" shell 'getprop ro.product.model; getprop ro.build.version.release; getprop ro.build.version.sdk; getprop ro.product.cpu.page_size' | tr -d '\r'
	echo "== cutlyra packages =="
	"$ADB_BIN" -s "$s" shell 'pm list packages | grep -i cutlyra' | tr -d '\r'
	local pkg
	pkg=$("$PY" - "$MATRIX" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding="utf-8"))["product"]["package"])
PY
)
	if "$ADB_BIN" -s "$s" shell "dumpsys package $pkg" | grep -q versionName; then
		echo "== installed $pkg =="
		"$ADB_BIN" -s "$s" shell "dumpsys package $pkg" | grep -E 'versionName|versionCode' | head -2 | tr -d '\r'
	else
		echo "== installed $pkg: NOT INSTALLED =="
	fi
	echo "== Play Store =="
	if "$ADB_BIN" -s "$s" shell 'dumpsys package com.android.vending' | grep -q versionName; then
		"$ADB_BIN" -s "$s" shell 'dumpsys package com.android.vending' | grep -E 'versionName' | head -1 | tr -d '\r'
		echo "  (the package being present does NOT prove Play can transact -"
		echo "   only an 'approved' row with a real order proves that)"
	else
		echo "com.android.vending absent: this device cannot make a real Play purchase."
	fi
	echo "== matrix =="
	printf '%-22s %-10s %s\n' "row" "recorded" "title"
	while IFS=$'\t' read -r id title _ev; do
		printf '%-22s %-10s %s\n' "$id" "$(recorded_result "$dir" "$id" || true)" "$title"
	done < <(rows)
	echo
	echo "evidence dir: $dir"
}

cmd_record() {
	local id="${1:-}" ; shift || true
	[ -n "$id" ] || usage
	local result="" note="" apk=""
	while [ $# -gt 0 ]; do
		case "$1" in
		--result) result="${2:-}"; shift 2 ;;
		--note) note="${2:-}"; shift 2 ;;
		--apk) apk="${2:-}"; shift 2 ;;
		*) echo "unknown argument: $1" >&2; exit 2 ;;
		esac
	done
	case "$result" in
	pass | fail | blocked | not-run) ;;
	*) echo "--result must be one of pass|fail|blocked|not-run" >&2; exit 2 ;;
	esac
	row_field "$id" title >/dev/null || {
		echo "unknown row id: $id" >&2
		exit 2
	}

	local dir s rowdir
	dir="$(evidence_dir)"
	s="$(serial)"
	rowdir="$dir/$id"
	mkdir -p "$rowdir"

	{
		echo "row: $id"
		echo "title: $(row_field "$id" title)"
		echo "recorded_at_utc: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
		echo "result: $result"
		echo "serial: $s"
	} >"$rowdir/row.txt"

	"$ADB_BIN" -s "$s" shell 'getprop ro.product.model; getprop ro.build.version.release; getprop ro.build.version.sdk; getprop ro.build.fingerprint; getprop ro.product.cpu.page_size' >"$rowdir/device.txt" 2>&1 || true
	"$ADB_BIN" -s "$s" shell 'dumpsys package app.cutlyra.editor | grep -E "versionName|versionCode"' >"$rowdir/installed.txt" 2>&1 || true
	# The rc3 QA twin has a different applicationId that Play does not know, so
	# it cannot transact and must never be the package under test for these rows.
	# Capture it only as context, clearly labelled.
	{
		printf 'rc3 (context only; different applicationId, cannot transact): '
		"$ADB_BIN" -s "$s" shell 'dumpsys package app.cutlyra.editor.rc3 | grep -E "versionCode" | head -1' 2>/dev/null | tr -d '
' || true
	} >>"$rowdir/installed.txt"
	"$ADB_BIN" -s "$s" shell 'dumpsys package com.android.vending | grep -E "versionName" | head -1' >>"$rowdir/installed.txt" 2>&1 || true
	if [ -n "$apk" ]; then
		[ -f "$apk" ] || {
			echo "apk not found: $apk" >&2
			exit 2
		}
		{
			echo "apk: $(basename "$apk")"
			echo "apk_bytes: $(wc -c <"$apk" | tr -d ' ')"
			echo "apk_sha256: $(sha256sum "$apk" | cut -d' ' -f1)"
		} >>"$rowdir/installed.txt"
	fi
	"$ADB_BIN" -s "$s" logcat -d -v threadtime 2>/dev/null |
		grep -iE 'billing|purchase|CutlyraBilling' | tail -400 >"$rowdir/logcat-billing.txt" || true
	"$ADB_BIN" -s "$s" exec-out screencap -p >"$rowdir/screenshot.png" 2>/dev/null || true
	printf '%s\n' "$note" >"$rowdir/note.txt"

	"$PY" - "$dir/rows.jsonl" "$id" "$result" "$note" "$rowdir" <<'PY'
import json, sys
p, rid, result, note, rowdir = sys.argv[1:6]
with open(p, "a", encoding="utf-8") as fh:
    fh.write(json.dumps({"id": rid, "result": result, "note": note, "dir": rowdir}) + "\n")
PY
	echo "recorded $id -> $result ($rowdir)"
	cmd_check || true
}

cmd_annotate() {
	local id="${1:-}" text="${2:-}"
	[ -n "$id" ] && [ -n "$text" ] || usage
	row_field "$id" title >/dev/null || {
		echo "unknown row id: $id" >&2
		exit 2
	}
	local rowdir
	rowdir="$(evidence_dir)/$id"
	mkdir -p "$rowdir"
	printf '[%s] %s
' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$text" >>"$rowdir/note.txt"
	echo "annotated $id"
}

cmd_attach() {
	local id="${1:-}" name="${2:-}" file="${3:-}"
	[ -n "$id" ] && [ -n "$name" ] && [ -n "$file" ] || usage
	[ -f "$file" ] || {
		echo "file not found: $file" >&2
		exit 2
	}
	local rowdir
	rowdir="$(evidence_dir)/$id"
	mkdir -p "$rowdir"
	cp "$file" "$rowdir/$name.${file##*.}"
	echo "attached $name -> $rowdir/$name.${file##*.}"
}

cmd_preflight() {
	local s ok=1 pkg minvc
	s="$(serial)"
	pkg="$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1],encoding="utf-8"))["product"]["package"])' "$MATRIX")"
	minvc="$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1],encoding="utf-8"))["product"]["min_version_code"])' "$MATRIX")"
	echo "== preflight: can this device run the billing matrix at all? =="

	local vc
	vc=$("$ADB_BIN" -s "$s" shell "dumpsys package $pkg | grep -oE 'versionCode=[0-9]+' | head -1" 2>/dev/null | tr -d '\r' | cut -d= -f2)
	if [ -z "$vc" ]; then
		echo "BLOCKED  $pkg is not installed"
		ok=0
	elif [ "$vc" -lt "$minvc" ]; then
		echo "BLOCKED  $pkg is versionCode $vc; the matrix needs >= $minvc"
		ok=0
	else
		echo "ok       $pkg versionCode $vc (>= $minvc)"
	fi

	if "$ADB_BIN" -s "$s" shell 'dumpsys package com.android.vending' 2>/dev/null | grep -q versionName; then
		echo "ok       Play Store package present (does not prove it can transact)"
	else
		echo "BLOCKED  no com.android.vending: this device cannot transact"
		ok=0
	fi

	# A licence tester still needs a signed-in account before anything can be bought
	# or restored. Without one, every row would fail for the wrong reason.
	local accounts
	accounts=$("$ADB_BIN" -s "$s" shell 'dumpsys account 2>/dev/null | grep -c "com.google"' 2>/dev/null | tr -d '\r')
	case "$accounts" in
	''|*[!0-9]*) accounts=0 ;;
	esac
	if [ "$accounts" -gt 0 ]; then
		echo "ok       a Google account is signed in ($accounts reference(s))"
	else
		echo "BLOCKED  no Google account signed in: no purchase or restore is possible"
		echo "         sign the device into the licence-tester account first"
		ok=0
	fi

	# Honest limit: product existence cannot be read from a device.
	echo "unknown  whether cutlyra_pro exists and is active - only a real"
	echo "         purchase attempt proves that, so row 'approved' is the test"

	echo
	if [ "$ok" -eq 1 ]; then
		echo "READY (device side). Product and licence testing still unproven."
		return 0
	fi
	echo "BLOCKED. Do not start the matrix on this device."
	return 1
}

cmd_check() {
	local dir bad=0 total=0 done=0
	dir="$(evidence_dir)"
	echo "== matrix completeness =="
	while IFS=$'\t' read -r id title ev; do
		total=$((total + 1))
		local res req missing="" f
		res="$(recorded_result "$dir" "$id" || true)"
		[ -n "$res" ] && done=$((done + 1))
		if [ "$res" = "pass" ]; then
			IFS=',' read -r -a req <<<"$ev"
			for f in "${req[@]}"; do
				case "$f" in
				device) [ -f "$dir/$id/device.txt" ] || missing="$missing device.txt" ;;
				installed) [ -f "$dir/$id/installed.txt" ] || missing="$missing installed.txt" ;;
				logcat-billing) [ -s "$dir/$id/logcat-billing.txt" ] || missing="$missing logcat-billing.txt" ;;
				screenshot-*) ls "$dir/$id/$f.png" >/dev/null 2>&1 || ls "$dir/$id/screenshot.png" >/dev/null 2>&1 || missing="$missing $f/.png" ;;
				*) ls "$dir/$id/$f".* >/dev/null 2>&1 || missing="$missing $f" ;;
				esac
			done
			if [ -n "$missing" ]; then
				printf '%-22s %-8s MISSING:%s\n' "$id" "$res" "$missing"
				bad=$((bad + 1))
				continue
			fi
		fi
		printf '%-22s %s\n' "$id" "${res:-<no result>}"
	done < <(rows)
	echo
	if [ "$total" -eq 0 ]; then
		echo "matrix unreadable or empty: refusing to report on it." >&2
		return 1
	fi
	echo "$done/$total rows have a recorded result."
	if [ "$bad" -gt 0 ]; then
		echo "REFUSED: $bad row(s) claim pass without their required evidence." >&2
		return 1
	fi
	[ "$done" -eq "$total" ] || {
		echo "matrix incomplete: this is not a qualified billing test run." >&2
		return 1
	}
	echo "matrix complete."
}

case "${1:-}" in
doctor) cmd_doctor ;;
preflight) cmd_preflight ;;
record) shift; cmd_record "$@" ;;
attach) shift; cmd_attach "$@" ;;
annotate) shift; cmd_annotate "$@" ;;
check) cmd_check ;;
*) usage ;;
esac
