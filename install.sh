#!/usr/bin/env bash
set -euo pipefail

SOURCE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
UUID="auto-dark-mode@zhoujinhan"
EXTENSIONS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"
TARGET_DIR="$EXTENSIONS_DIR/$UUID"

mkdir -p "$TARGET_DIR/schemas" "$TARGET_DIR/live"
install -m 644 \
    "$SOURCE_DIR/metadata.json" \
    "$SOURCE_DIR/extension.js" \
    "$SOURCE_DIR/prefs.js" \
    "$SOURCE_DIR/engine.js" \
    "$TARGET_DIR/"
install -m 644 \
    "$SOURCE_DIR/live/windowFilter.js" \
    "$SOURCE_DIR/live/liveWallpaper.js" \
    "$SOURCE_DIR/live/pauseMonitor.js" \
    "$TARGET_DIR/live/"
install -m 644 \
    "$SOURCE_DIR/schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml" \
    "$TARGET_DIR/schemas/"
glib-compile-schemas "$TARGET_DIR/schemas"

echo "Installed $UUID -> $TARGET_DIR"
