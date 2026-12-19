#!/bin/sh
# One-time setup on a Mac: compiles the Touch ID helper, writes the native host wrapper and registers it with Chrome.
# Prints what it will do first and asks before writing anything.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
STATE="$HOME/Library/Application Support/blindfill"
HOSTS="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
EXT_ID=beogefceknkpddagfmflpaflgmphppnc
AGENT="$HOME/Library/LaunchAgents/com.blindfill.service.plist"
NODE=$(command -v node || true)
BW=$(command -v bw || true)
[ -n "$NODE" ] || { echo "node not found (need Node 20+)"; exit 1; }
[ -n "$BW" ] || { echo "bw not found: brew install bitwarden-cli, then bw login"; exit 1; }

cat <<PLAN
blindfill will:
  1. npm install in $ROOT
  2. compile helpers/approve/approve.swift to $STATE/blindfill (the Touch ID prompt)
  3. write $STATE/host.sh (starts the broker with node at $NODE, bw at $BW)
  4. write $HOSTS/com.blindfill.broker.json (lets only extension $EXT_ID start it)
  5. if missing, write $STATE/config.json auto-approving github.com and amazon.com (edit it any time)
  6. write $AGENT and start it: the always-on service that keeps the vault unlocked between Chrome restarts
     (it locks after unlockMinutes idle, default 480, or when the Mac sleeps)
PLAN
printf 'Continue? [y/N] '
read -r ok
[ "$ok" = y ] || exit 1

(cd "$ROOT" && npm install --omit=dev --silent)
mkdir -p "$STATE" "$HOSTS"
chmod 700 "$STATE"
swiftc -O "$ROOT/helpers/approve/approve.swift" -o "$STATE/blindfill"
cat > "$STATE/host.sh" <<HOST
#!/bin/sh
export BLINDFILL_BW='$BW' BLINDFILL_APPROVE_BIN='$STATE/blindfill' BLINDFILL_LOG='$STATE/broker.log'
exec '$NODE' '$ROOT/packages/broker/src/main.js'
HOST
chmod 700 "$STATE/host.sh"
cat > "$HOSTS/com.blindfill.broker.json" <<JSON
{
  "name": "com.blindfill.broker",
  "description": "blindfill broker",
  "path": "$STATE/host.sh",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
JSON
if [ ! -f "$STATE/config.json" ]; then
  cat > "$STATE/config.json" <<CONF
{
  "autoApprove": ["https://github.com", "https://www.amazon.com"]
}
CONF
  chmod 600 "$STATE/config.json"
fi
cat > "$AGENT" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.blindfill.service</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$ROOT/packages/broker/src/service.js</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$(dirname "$NODE"):$(dirname "$BW"):/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>BLINDFILL_BW</key><string>$BW</string>
    <key>BLINDFILL_APPROVE_BIN</key><string>$STATE/blindfill</string>
    <key>BLINDFILL_LOG</key><string>$STATE/broker.log</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict>
</plist>
PLIST
launchctl bootout "gui/$(id -u)/com.blindfill.service" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$AGENT"
cat <<NEXT
Done. Next:
  - Chrome > chrome://extensions > Developer mode > Load unpacked > $ROOT/extension
  - Add the MCP server to your agent: command "$NODE", args ["$ROOT/packages/mcp/src/main.js"]
  - To remove the service: launchctl bootout gui/\$(id -u)/com.blindfill.service && rm "$AGENT"
NEXT
