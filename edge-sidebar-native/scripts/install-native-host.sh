#!/bin/sh
# Installs the Sidebar Apps helper: text recognition for scanned PDFs (Apple's Vision framework) and
# meaning search for Research mode (Apple's NaturalLanguage word vectors, and related words from
# Apple's on-device model on macOS 26), on this Mac. Builds it from source, puts it in ~/Library/Application Support/SidebarApps/ocr-host and
# registers it with Microsoft Edge (and Google Chrome, when installed) for the Sidebar Apps extension.
# Writes only inside your own Library folder; downloads nothing. Run again after changing the helper.
#   sh install-native-host.sh            build, install, register with Edge
#   sh install-native-host.sh --chrome   also register with Google Chrome
#   sh install-native-host.sh --uninstall
set -eu

HERE="$(cd "$(dirname "$0")/.." && pwd)"
NAME="com.sidebarapps.ocr"
APP_DIR="$HOME/Library/Application Support/SidebarApps"
BIN="$APP_DIR/ocr-host"
# The unpacked extension's id: Edge derives it from the folder it's loaded from (SHA-256 of the path,
# first 32 hex digits written with the letters a–p). Override with EXTENSION_ID=… if it lives elsewhere.
EXT_DIR="${EXT_DIR:-$(cd "$HERE/../edge-sidebar" && pwd)}"
if [ -z "${EXTENSION_ID:-}" ]; then
  EXTENSION_ID="$(printf '%s' "$EXT_DIR" | shasum -a 256 | cut -c1-32 | tr '0-9a-f' 'a-p')"
fi
MANIFEST_DIRS="$HOME/Library/Application Support/Microsoft Edge/NativeMessagingHosts"
CHROME_DIR="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
{ [ "${1:-}" = "--chrome" ] || { [ "${1:-}" = "--uninstall" ] && [ -f "$CHROME_DIR/$NAME.json" ]; }; } && MANIFEST_DIRS="$MANIFEST_DIRS
$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"

if [ "${1:-}" = "--uninstall" ]; then
  echo "$MANIFEST_DIRS" | while IFS= read -r dir; do rm -f "$dir/$NAME.json"; done
  rm -f "$BIN"
  echo "Removed the OCR helper."
  exit 0
fi

echo "Building the OCR helper…"
(cd "$HERE/ocr-host" && swift build -c release --quiet)
mkdir -p "$APP_DIR"
cp "$HERE/ocr-host/.build/release/ocr-host" "$BIN.new"
chmod 755 "$BIN.new"
codesign --force --sign - "$BIN.new" >/dev/null 2>&1 || true   # ad-hoc signature
mv -f "$BIN.new" "$BIN"

echo "$MANIFEST_DIRS" | while IFS= read -r dir; do
  mkdir -p "$dir"
  cat > "$dir/$NAME.json" <<JSON
{
  "name": "$NAME",
  "description": "Sidebar Apps: text recognition (OCR) and meaning search, on this Mac",
  "path": "$BIN",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXTENSION_ID/"]
}
JSON
  echo "Registered: $dir/$NAME.json"
done

# A quick check: the helper answers a ping.
REPLY="$(printf '\015\000\000\000{"op":"ping"}' | "$BIN" | tail -c +5)"
case "$REPLY" in
  *'"embed":true'*|*'"embed": true'*) echo "Helper installed (OCR + meaning search): $BIN (extension $EXTENSION_ID)." ;;
  *pong*) echo "OCR helper installed: $BIN (extension $EXTENSION_ID)." ;;
  *) echo "The helper was installed but didn't answer: $REPLY" >&2; exit 1 ;;
esac
echo "Reload Sidebar Apps at edge://extensions if it was open, then use Recognise text on a scanned PDF."
