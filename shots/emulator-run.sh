#!/usr/bin/env bash
# Runs inside the android-emulator-runner step: wait for boot, install
# the release APK built earlier in the job, then capture all scenes.
# Kept as a file because the runner executes workflow script lines in
# separate shells (variables would not carry between lines).
set -euo pipefail

adb wait-for-device
until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do
  sleep 2
done

APK="$(find android/app/build/outputs/apk/release -name '*.apk' | head -n 1)"
if [ -z "$APK" ]; then
  echo "no release APK found under android/app/build/outputs" >&2
  find android/app/build/outputs -name '*.apk' >&2 || true
  exit 1
fi
echo "Installing $APK"
adb install -r "$APK"

bash shots/capture.sh "$PWD/shots-out"
