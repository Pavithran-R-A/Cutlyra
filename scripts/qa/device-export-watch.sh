#!/usr/bin/env bash
# Sample memory / encoder state on the POCO while an export runs.
#
# The 41 s 720p export dies with an external SIGKILL before Media3 reports
# anything, so the evidence has to be collected from OUTSIDE the app: PSS,
# GL memory, encoder stash growth and the process exit record.
#
# Usage:
#   scripts/qa/device-export-watch.sh [serial] [package] [out-dir]
#
#   serial   defaults to $ANDROID_SERIAL, else the only attached device
#   package  defaults to app.cutlyra.editor.qa3
#   out-dir  defaults to ./export-watch-<timestamp>
#
# Run it in one terminal, then start the export in the app. Stop with Ctrl-C.
# It writes:
#   <out>/samples.csv      one row every 2 s (PSS, native heap, GL, encoder stash)
#   <out>/logcat-export.log the app's own cutlyra-export lines
#   <out>/exit-info.txt    dumpsys exit-info for the package at the end
#
# Nothing here touches the app's data: it only reads system state.
set -u

ADB="${ADB:-adb}"
if [ -z "${ADB}" ] || ! command -v "${ADB}" >/dev/null 2>&1; then
  if [ -x "${HOME}/AppData/Local/Android/Sdk/platform-tools/adb.exe" ]; then
    ADB="${HOME}/AppData/Local/Android/Sdk/platform-tools/adb.exe"
  fi
fi

SERIAL="${1:-${ANDROID_SERIAL:-}}"
PKG="${2:-app.cutlyra.editor.qa3}"
OUT="${3:-export-watch-$(date +%Y%m%d-%H%M%S)}"

if [ -z "${SERIAL}" ]; then
  SERIAL="$( "${ADB}" devices | awk 'NR>1 && $2=="device" {print $1; exit}' )"
fi
if [ -z "${SERIAL}" ]; then
  echo "no device: connect the POCO or pass its serial" >&2
  exit 1
fi

mkdir -p "${OUT}"
CSV="${OUT}/samples.csv"
LOG="${OUT}/logcat-export.log"
echo "timestamp,pid,total_pss_kb,native_heap_kb,gl_mtrack_kb,encoder_pending" > "${CSV}"

echo "watching ${PKG} on ${SERIAL} -> ${OUT}" >&2

# The app's own export log (frame budget, failures) is the only place the
# requested geometry and the codec error appear.
"${ADB}" -s "${SERIAL}" logcat -c >/dev/null 2>&1 || true
"${ADB}" -s "${SERIAL}" logcat -v time -s cutlyra-export:V AndroidRuntime:E DEBUG:E > "${LOG}" 2>&1 &
LOGCAT_PID=$!

stop=0
trap 'stop=1' INT TERM

while [ "${stop}" -eq 0 ]; do
  stamp="$(date +%H:%M:%S)"
  pid="$( "${ADB}" -s "${SERIAL}" shell pidof "${PKG}" 2>/dev/null | tr -d '\r' )"
  if [ -z "${pid}" ]; then
    # The process is gone: this is the SIGKILL signature the run looked for.
    echo "${stamp},gone,,,,," >> "${CSV}"
    echo "process is gone at ${stamp}" >&2
    break
  fi
  dump="$( "${ADB}" -s "${SERIAL}" shell dumpsys meminfo "${pid}" 2>/dev/null | tr -d '\r' )"
  pss="$(printf '%s\n' "${dump}" | awk '/TOTAL PSS:/ {print $3; exit}')"
  native="$(printf '%s\n' "${dump}" | awk '/Native Heap/ {print $3; exit}')"
  gl="$(printf '%s\n' "${dump}" | awk '/GL mtrack/ {print $3; exit}')"
  # MTK encoder output stash: "pushToStash -- pending size" grows to its cap.
  pending="$( "${ADB}" -s "${SERIAL}" shell "logcat -d -v brief 2>/dev/null | grep -c 'pushToStash'" 2>/dev/null | tr -d '\r' )"
  echo "${stamp},${pid},${pss},${native},${gl},${pending}" >> "${CSV}"
  sleep 2
done

kill "${LOGCAT_PID}" 2>/dev/null || true
"${ADB}" -s "${SERIAL}" shell dumpsys activity exit-info "${PKG}" > "${OUT}/exit-info.txt" 2>&1 || true

echo "--- last samples ---" >&2
tail -5 "${CSV}" >&2
echo "--- exit record (reason=2 SIGNALED status=9 is an external kill) ---" >&2
grep -E "reason=|status=|importance=" "${OUT}/exit-info.txt" 2>/dev/null | tail -8 >&2 || true
echo "wrote ${OUT}" >&2
