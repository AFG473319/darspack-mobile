#!/usr/bin/env bash
# Drive the shots build on a connected Android emulator and capture
# one PNG per manifest entry (shots/manifest.json).
#
# Usage: bash shots/capture.sh [output-dir]   (default: shots-out)
# Env:
#   SHOTS_ONLY       comma-separated scene ids to capture (blank = all)
#   SHOT_SETTLE_SEC  per-shot wait after the deep link (default: 2.5)
set -euo pipefail

OUT="${1:-shots-out}"
SETTLE="${SHOT_SETTLE_SEC:-2.5}"
PACKAGE="ir.darspack.mobile"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MANIFEST="$SCRIPT_DIR/manifest.json"

mkdir -p "$OUT/raw"
trap 'adb logcat -d > "$OUT/logcat.txt" 2>/dev/null || true' ERR

# Wake the device and keep system bars out of the frame.
adb shell input keyevent 224 || true
adb shell wm dismiss-keyguard || true
adb shell settings put global policy_control immersive.full=* || true
adb shell settings put system screen_off_timeout 600000 || true

adb shell am force-stop "$PACKAGE" || true

ENTRIES="$(mktemp)"
trap 'rm -f "$ENTRIES"; adb logcat -d > "$OUT/logcat.txt" 2>/dev/null || true' EXIT
SHOTS_ONLY="${SHOTS_ONLY:-}" python3 - "$MANIFEST" > "$ENTRIES" <<'PYEOF'
import json, os, sys

only = {s.strip() for s in os.environ.get("SHOTS_ONLY", "").split(",") if s.strip()}
with open(sys.argv[1], encoding="utf-8") as fh:
    entries = json.load(fh)
count = 0
for entry in entries:
    if only and entry["id"] not in only:
        continue
    print(f"{entry['id']}\t{entry['palette']}")
    count += 1
if count == 0:
    print("no manifest entries matched", file=sys.stderr)
    sys.exit(1)
PYEOF

dismiss_anr() {
  # The cold boot on a slow emulator can stall the Pixel Launcher long
  # enough for its "isn't responding" dialog to open over the app; it
  # would then show up in every capture. Close it, if it is there.
  if adb shell dumpsys window 2>/dev/null | grep -q "Application Not Responding"; then
    adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null 2>&1 || true
    adb shell input keyevent KEYCODE_BACK > /dev/null 2>&1 || true
    sleep 1
  fi
}

launch() {
  local id="$1" palette="$2"
  adb shell am start -a android.intent.action.VIEW \
    -d "'darspack://shots?scene=${id}&palette=${palette}'" > /dev/null < /dev/null
}

# Cold start is slow (process + JS bundle + fonts, which the harness
# waits for before rendering); warm up on the first entry, then step
# through the rest of the manifest.
FIRST_ID="$(head -n 1 "$ENTRIES" | cut -f 1)"
FIRST_PALETTE="$(head -n 1 "$ENTRIES" | cut -f 2)"
echo "warming up on $FIRST_ID ($FIRST_PALETTE)"
launch "$FIRST_ID" "$FIRST_PALETTE"
sleep 20

# Entries are read on fd 3: adb inside the loop inherits stdin, and
# adb shell would consume the remaining entries if the loop read fd 0.
count=0
while IFS=$'\t' read -r id palette <&3; do
  echo "shot $id ($palette)"
  launch "$id" "$palette"
  sleep "$SETTLE"
  dismiss_anr
  adb exec-out screencap -p > "$OUT/raw/${id}__${palette}.png" < /dev/null
  if [ ! -s "$OUT/raw/${id}__${palette}.png" ]; then
    echo "empty capture for $id ($palette)" >&2
    exit 1
  fi
  count=$((count + 1))
done 3< "$ENTRIES"

expected="$(wc -l < "$ENTRIES" | tr -d ' ')"
if [ "$count" -ne "$expected" ]; then
  echo "captured $count of $expected manifest entries" >&2
  exit 1
fi
echo "captured $count screenshots into $OUT/raw"
