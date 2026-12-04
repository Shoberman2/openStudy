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
# Each upload gets a new build number (the time in UTC), since App Store Connect refuses one it
# has seen before. The version (MARKETING_VERSION) comes from project.yml.
#
set -euo pipefail

IOS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$IOS_DIR"

AUTH=()
CONFIG="$HOME/.appstoreconnect/config.env"
if [ -f "$CONFIG" ]; then
  # shellcheck disable=SC1090
  source "$CONFIG"
  AUTH=(
    -authenticationKeyPath "${ASC_KEY_PATH/#\~/$HOME}"
    -authenticationKeyID "$ASC_KEY_ID"
    -authenticationKeyIssuerID "$ASC_ISSUER_ID"
  )
fi

BUILD_NUMBER="$(date -u +%Y%m%d.%H%M)"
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
