#!/usr/bin/env bash
#
# Archives a Release build of OpenStudy and uploads it to App Store Connect (TestFlight).
#
#   ios/scripts/testflight.sh
#
# Needs, once:
# - The App Store Connect app record for com.openstudy.shelf (neither xcodebuild nor the API can
#   create it: App Store Connect > Apps > + > New App).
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

mkdir -p build
LOCK="build/.testflight.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  echo "error: another testflight.sh is running in this checkout (remove $IOS_DIR/$LOCK if it is not)" >&2
  exit 1
fi
trap 'rmdir "$IOS_DIR/$LOCK"' EXIT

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
  if [ ! -r "$KEY_FILE" ]; then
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
