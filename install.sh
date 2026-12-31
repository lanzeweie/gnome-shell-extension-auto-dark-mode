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
    "$SOURCE_DIR/live/poster.js" \
    "$SOURCE_DIR/live/renderer.js" \
    "$TARGET_DIR/live/"
install -m 644 \
    "$SOURCE_DIR/schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml" \
    "$TARGET_DIR/schemas/"
glib-compile-schemas "$TARGET_DIR/schemas"

if command -v msgfmt >/dev/null 2>&1 && compgen -G "$SOURCE_DIR/po/*.po" >/dev/null; then
    for po in "$SOURCE_DIR"/po/*.po; do
        lang="$(basename "$po" .po)"
        mo_dir="$TARGET_DIR/locale/$lang/LC_MESSAGES"
        mkdir -p "$mo_dir"
        msgfmt -o "$mo_dir/$UUID.mo" "$po"
    done
fi

echo "Installed $UUID -> $TARGET_DIR"
