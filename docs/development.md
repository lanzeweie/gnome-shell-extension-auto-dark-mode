English | [简体中文](zh-CN/development.md)

# Development, Local Install & Maintenance

This guide covers repository layout, local deployment, reloading and log inspection, current tooling status, known limitations, and planned improvements.

## Repository Layout

```text
gnome-shell-extension-auto-dark-mode/
├── metadata.json                                               # Extension metadata & GNOME Shell version
├── extension.js                                                # Shell entry, Quick Settings & 15s timer
├── engine.js                                                   # Schedule logic, wallpaper queue, engine & migration
├── prefs.js                                                    # GTK4 / Libadwaita preferences UI
├── install.sh                                                  # Local copy & schema compilation script
├── LICENSE                                                     # GPL-2.0-or-later license text
├── schemas/
│   └── org.gnome.shell.extensions.auto-dark-mode.gschema.xml   # GSettings schema definition
└── docs/                                                       # Documentation (English & Simplified Chinese)
```

## What `install.sh` Does

`install.sh` runs with `set -euo pipefail` and performs these steps:

1. Resolves its own directory and sets `TARGET_DIR` to `${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/auto-dark-mode@zhoujinhan`.
2. Creates `$TARGET_DIR/schemas`.
3. Copies `metadata.json`, `extension.js`, `prefs.js`, and `engine.js` with mode `644` into `$TARGET_DIR/`.
4. Copies `schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml` with mode `644` into `$TARGET_DIR/schemas/`.
5. Runs `glib-compile-schemas "$TARGET_DIR/schemas"` to produce `gschemas.compiled`.
6. Prints the install destination.

`install.sh` does **not** enable/disable the extension, reload GNOME Shell, delete stale files in `$TARGET_DIR`, or provide an uninstall flag.

## Common Management Commands

```bash
# Inspect extension status and metadata
gnome-extensions info auto-dark-mode@zhoujinhan

# List user-installed extensions
gnome-extensions list --user

# Enable / disable
gnome-extensions enable auto-dark-mode@zhoujinhan
gnome-extensions disable auto-dark-mode@zhoujinhan

# Open preferences window
gnome-extensions prefs auto-dark-mode@zhoujinhan
```

## Reloading After Code or Schema Changes

1. Re-run `./install.sh` from the repository root so updated JS files and a recompiled `gschemas.compiled` are installed.
2. Reload the affected process:
   - Changes in `prefs.js`: closing and reopening the preferences window typically loads the updated code (to be verified at runtime).
   - Changes in `extension.js`, `engine.js`, `metadata.json`, or `gschema.xml`: `gnome-extensions disable` followed by `enable` does not flush ESM module cache in GNOME Shell. Reload the session:
     - **Wayland**: Log out and log back in.
     - **X11**: Press `Alt+F2`, enter `r`, and press Enter (to be verified at runtime).
     - **Nested dev session**: Run a nested Shell session such as `dbus-run-session -- gnome-shell --devkit` or `--nested` (exact flag depends on your GNOME 51 distro build; to be verified at runtime).

## Viewing Logs

All `console.log` and `console.warn` calls share the `[auto-dark-mode]` prefix:

- Wallpaper pick: `[auto-dark-mode] <mode> wallpaper -> <filename>`
- Period transition: `[auto-dark-mode] period <key> -> <mode> theme[ + wallpaper]`
- Scan / empty-directory warnings: `[auto-dark-mode] cannot scan ...`, `[auto-dark-mode] error while scanning ...`, `[auto-dark-mode] skip <mode>: no readable images in ...`
- Preferences warnings: `[auto-dark-mode] could not show toast: ...`, `[auto-dark-mode] folder picker failed: ...`

Filter logs in real time (unit names vary by distribution; to be verified at runtime):

```bash
# Common systemd user session on Wayland
journalctl --user -u org.gnome.Shell@wayland.service -f | grep --line-buffered '\[auto-dark-mode\]'

# Or filter by binary path (works across X11 / other unit names)
journalctl /usr/bin/gnome-shell -f | grep --line-buffered '\[auto-dark-mode\]'
```

## Current Tooling Status

The repository does not use a build system, linter, or automated test runner yet (no `Makefile`, `meson.build`, ESLint config, or CI). Packaging uses `gnome-extensions pack` directly (see [publishing.md](publishing.md)). The pure functions exported from `engine.js` (`parseHHMM`, `periodFor`, `rotationSlotFor`, `queueRemaining`, `selectNextImage`) can be exercised directly with `gjs -m`.

## Known Limitations

1. **Chinese-only UI strings**: All user-facing strings in `metadata.json`, `extension.js`, `prefs.js`, and `engine.js` are hardcoded in Simplified Chinese without `gettext` / `gettext-domain`.
2. **GNOME Shell 51 only**: `metadata.json` currently declares `"shell-version": ["51"]`.
3. **Synchronous I/O on the Shell main thread**: `scanImages()` and `isUsableImage()` enumerate directories synchronously and open each candidate image to read 1 byte (`file.read(null)` + `read_bytes(1, null)` + `close(null)`). Large directories or FUSE / cloud mounts can briefly stall the compositor UI thread.
4. **Up to 15-second status lag after manual color-scheme toggle**: `AutoDarkToggle` listens to `org.gnome.desktop.interface::color-scheme` to update its icon immediately, while `AutoDarkEngine` only refreshes `status-text` on the next 15-second tick.
5. **Two edge cases when `rotate-wallpaper = false`**:
   - Clicking `立即应用当前时段` ("Apply Current Period") runs `AutoDarkEngine.run({forceSync: true})`, which skips wallpaper rotation when `rotate-wallpaper` is `false`.
   - Opposite-mode initial seeding at the end of `run()` (`if (!this._settings.get_string(otherStateKey)) this._rotateActive(other)`) does not check `rotate-wallpaper` and will still pick one image if that mode's directory is set and its state is empty.
6. **Paused (`enabled = false`) vs. disabled extension**: When enabled in GNOME Shell but paused (`enabled = false`), one-shot actions still execute. When the extension itself is disabled, buttons do nothing and leave a stale value in `action-request`.
7. **Directory edits do not swap immediately**: Changing `day-dir` or `night-dir` waits for the next rotation slot, period change, or manual action. `selectNextImage` compares the sorted `files` snapshot without checking `old.directory === directoryPath`.
8. **One-way binding in Preferences**: Only `statusRow` listens to external GSettings changes while the Preferences window is open.
9. **Redundant `TEMP_SUFFIXES` check in `isUsableImage`**: `IMAGE_EXTENSIONS.has(extension)` runs first, so files ending in `.tmp`, `.part`, etc. are already rejected before `TEMP_SUFFIXES` is reached.
10. **Legacy migration does not check active systemd timers**: `migrateLegacyState()` imports state files only and does not stop or disable old systemd user timers.

## Roadmap

- Add `gettext` i18n (English source strings + `zh_CN` translation).
- Move `scanImages` / `isUsableImage` to async GIO I/O to avoid blocking the Shell main thread on slow mounts.
- Test and expand `shell-version` support if needed.
- Unify `rotate-wallpaper = false` behavior for `forceSync` and initial opposite-mode seeding.
- Add lightweight GJS unit tests for `engine.js`.

## Related Docs

- Packaging & publishing to EGO: [publishing.md](publishing.md)
- Architecture: [architecture.md](architecture.md)
- Troubleshooting: [troubleshooting.md](troubleshooting.md)
- Back to [README.md](../README.md)
