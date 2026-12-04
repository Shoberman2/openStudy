#!/usr/bin/env bash
#
# Archives a Release build of OpenStudy and uploads it to App Store Connect (TestFlight).
#
#   ios/scripts/testflight.sh
#
# Needs, once:
# - The App Store Connect app record for com.openstudy.shelf (neither xcodebuild nor the API can
#   create it: App Store Connect > Apps > + > New App). It exists since 2026-12-04, named
#   "OpenStudy: Learn Your Notes" on the store ("OpenStudy" was taken); the home screen still says
#   OpenStudy. TestFlight group "Internal" gets every build.
# - A way to sign for team 772YSVJ4U7. With ~/.appstoreconnect/config.env (ASC_KEY_ID,
#   ASC_ISSUER_ID, ASC_KEY_PATH, an Admin or App Manager key) xcodebuild signs with that key;
#   without it, Xcode must be signed in to an Apple ID on the team (Xcode > Settings > Accounts).
#
# Each upload gets a new build number, the time in UTC to the second (YYYYMMDD.HHMMSS), since App
# Store Connect refuses a number it has seen for the version; set BUILD_NUMBER to choose one. The
# version (MARKETING_VERSION) comes from project.yml. One run at a time per checkout (a lock in
# build/ stops a second one).
#
# Before installing a TestFlight build on an iPhone that has OpenStudy installed from Xcode with the
# old personal team (WRLL777P3U), export the library there (Settings > Export): that app must be
# deleted first, which deletes its library. Import the file in the new app, and sign in again.
#
set -euo pipefail

IOS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$IOS_DIR"

# One run at a time: a lock file holding the run's process id, created only if absent. A lock whose
# process is gone (a run that was killed) is taken over. On Ctrl-C or a TERM, the lock is kept until
# the running xcodebuild has stopped.
mkdir -p build
LOCK="$IOS_DIR/build/.testflight.lock"
# Cleanup is in place before the lock is taken, and removes only a lock holding this run's id.
release_lock() {
  if [ "$(cat "$LOCK" 2>/dev/null || true)" = "$$" ]; then rm -f "$LOCK"; fi
}
trap release_lock EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
take_lock() { (set -o noclobber; echo "$$" > "$LOCK") 2>/dev/null; }
if ! take_lock; then
  holder="$(cat "$LOCK" 2>/dev/null || true)"
  if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null && rm -f "$LOCK" && take_lock; then
    echo "note: took over the lock of an earlier run that ended without removing it" >&2 || true
  else
    echo "error: another testflight.sh${holder:+ (process $holder)} is running in this checkout (if not, delete $LOCK)" >&2
    exit 1
  fi
fi

AUTH=()
CONFIG="$HOME/.appstoreconnect/config.env"
if [ -f "$CONFIG" ]; then
  # shellcheck disable=SC1090
  source "$CONFIG"
  for field in ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_PATH; do
    if [ -z "${!field:-}" ]; then
      echo "error: $field is missing or empty in $CONFIG" >&2
      exit 1
    fi
  done
  KEY_FILE="${ASC_KEY_PATH/#\~/$HOME}"
  if [ ! -f "$KEY_FILE" ] || [ ! -r "$KEY_FILE" ]; then
    echo "error: the key file named by ASC_KEY_PATH in $CONFIG can't be read" >&2
    exit 1
  fi
  AUTH=(
    -authenticationKeyPath "$KEY_FILE"
    -authenticationKeyID "$ASC_KEY_ID"
    -authenticationKeyIssuerID "$ASC_ISSUER_ID"
  )
fi

BUILD_NUMBER="${BUILD_NUMBER:-$(date -u +%Y%m%d.%H%M%S)}"
if ! [[ "$BUILD_NUMBER" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]]; then
  echo "error: BUILD_NUMBER must be one to three numbers joined by dots, like 20261204.171922" >&2
  exit 1
fi
ARCHIVE="build/OpenStudy.xcarchive"

xcodegen generate
rm -rf "$ARCHIVE" build/export

xcodebuild \
  -project OpenStudy.xcodeproj \
  -scheme OpenStudy \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath "$ARCHIVE" \
  -allowProvisioningUpdates \
  ${AUTH[@]+"${AUTH[@]}"} \
  CURRENT_PROJECT_VERSION="$BUILD_NUMBER" \
  archive

# destination=upload in ExportOptions.plist sends the build to App Store Connect instead of
# writing an .ipa.
xcodebuild \
  -exportArchive \
  -archivePath "$ARCHIVE" \
  -exportOptionsPlist ExportOptions.plist \
  -exportPath build/export \
  -allowProvisioningUpdates \
  ${AUTH[@]+"${AUTH[@]}"}

echo "Uploaded build $BUILD_NUMBER. It shows in App Store Connect > TestFlight once Apple has processed it (often 10 to 30 minutes)."
