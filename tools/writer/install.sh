#!/bin/sh
# Sets up the lesson writer on this Mac (spec 54.9): a check every 10 minutes that starts Claude Code only when
# OpenStudy has pages nobody has read.
#   ./install.sh            install, or update to this version (it also starts again after a pause)
#   ./install.sh --status   what it did
#   ./install.sh --remove   take it off; its record of runs stays
set -eu

LABEL=com.spencer.openstudy-writer
DIR="$HOME/Library/Application Support/OpenStudy Writer"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
HERE=$(cd "$(dirname "$0")" && pwd)
NODE=$(command -v node || true)
stop() { launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true; }

case "${1:-}" in
  --status) exec "$NODE" "$DIR/writer.mjs" --status ;;
  --remove) stop; rm -f "$PLIST" "$DIR/writer.mjs"; echo "Removed. Nothing runs any more. Its record is still in $DIR"; exit 0 ;;
  "") ;;
  *) sed -n '2,6p' "$0"; exit 1 ;;
esac

[ -n "$NODE" ] || { echo "Node.js is needed (22 or newer)."; exit 1; }
[ -x "$HOME/.local/bin/claude" ] || { echo "Claude Code is needed at ~/.local/bin/claude, signed in to the plan."; exit 1; }
mkdir -p "$DIR" "$HOME/Library/LaunchAgents"
chmod 700 "$DIR"
cp "$HERE/writer.mjs" "$DIR/writer.mjs"
"$NODE" -e '
  import(require("node:url").pathToFileURL(process.argv[1])).then(({ connection }) => {
    if (!connection()) { console.error("Claude Code has no OpenStudy key yet. Connect it first: OpenStudy, Profile, Your assistant."); process.exit(1); }
  });' "$DIR/writer.mjs"

cat > "$PLIST" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$NODE</string><string>$DIR/writer.mjs</string></array>
  <key>StartInterval</key><integer>600</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>StandardErrorPath</key><string>$DIR/error.log</string>
</dict>
</plist>
XML
plutil -lint -s "$PLIST"
"$NODE" "$DIR/writer.mjs" --resume
stop
# launchd needs a moment to let go of the old one.
for _ in 1 2 3 4 5; do launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null && break; sleep 1; done
launchctl print "gui/$(id -u)/$LABEL" >/dev/null || { echo "launchd did not take it."; exit 1; }
echo "Installed. It checks every 10 minutes while this Mac is awake."
echo "See what it did: $HERE/install.sh --status"
