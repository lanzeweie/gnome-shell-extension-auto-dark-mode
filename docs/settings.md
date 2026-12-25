English | [简体中文](zh-CN/settings.md)

# Settings & Internal State Reference

All extension configuration and runtime state is stored in GSettings:

- **Schema ID**: `org.gnome.shell.extensions.auto-dark-mode`
- **dconf path**: `/org/gnome/shell/extensions/auto-dark-mode/`
- **Schema file**: `schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml`

The schema defines 13 keys in total: 7 user-configurable settings and 6 internal state/command keys.

## User-Configurable Keys (7)

| Key | Type | Default | Range / Format | Description | How Changes Take Effect |
| --- | --- | --- | --- | --- | --- |
| `enabled` | `b` | `true` | `true` / `false` | Enable scheduled theme switching and automatic wallpaper rotation | Watched by `extension.js`; immediately runs `engine.run()` and updates `status-text` and the Quick Settings toggle |
| `day-start` | `s` | `'07:00'` | Strict `HH:MM` (`00:00`–`23:59`) | Local start time for the light (day) period | Watched by `extension.js`; immediately runs `engine.run()`. If the new `period.key` differs from `last-period`, switches theme immediately (and rotates wallpaper if `rotate-wallpaper` is `true`) |
| `night-start` | `s` | `'22:00'` | Strict `HH:MM` (`00:00`–`23:59`) | Local start time for the dark (night) period | Same as `day-start`. If equal to `day-start`, the engine offsets `nightStart` by +12 hours in memory without changing GSettings |
| `rotate-wallpaper` | `b` | `true` | `true` / `false` | Automatically rotate wallpapers on period changes and rotation slots | Watched by `extension.js`; immediately runs `engine.run()`. When `false`, manual wallpaper rotation still works |
| `rotate-interval-minutes` | `i` | `30` | `5`–`1440` | Minutes between rotations, aligned to local `00:00` | Watched by `extension.js`; immediately runs `engine.run()`. If the newly computed `YYYY-MM-DD#<slot>` differs from `last-rotation` and `rotate-wallpaper` is `true`, rotates immediately |
| `day-dir` | `s` | `''` | Existing local directory path (or `''`) | Wallpaper directory for light mode | Watched by `extension.js`; triggers `engine.run()`. When empty (`''`), light wallpaper rotation is skipped silently; changing to a new folder does **not** force an immediate swap within the same slot |
| `night-dir` | `s` | `''` | Existing local directory path (or `''`) | Wallpaper directory for dark mode | Same as `day-dir` |

### Usage Notes

- **Explicit Apply in Preferences**: `day-start`, `night-start`, `day-dir`, and `night-dir` use `Adw.EntryRow` with `show_apply_button: true`. Press Enter or click the inline Apply button to save edits.
- **Empty default directories**: `day-dir` and `night-dir` default to `''`; until configured, theme switching still works and wallpaper rotation is skipped cleanly without warnings.
- **One-way UI binding**: Except for the status row, preference controls do not subscribe to external GSettings changes. Edits made via Quick Settings or `gsettings` while Preferences is open will not appear until the window is reopened.

## Internal State Keys (6)

These keys are managed internally by the extension. Do not edit them manually unless debugging or resetting state.

| Key | Type | Default | Range / Format | Purpose | How Changes Take Effect |
| --- | --- | --- | --- | --- | --- |
| `last-period` | `s` | `''` | `YYYY-MM-DD light` or `YYYY-MM-DD dark` | Most recently applied scheduled period key | **Not** watched by `extension.js`; read on the next 15-second tick or watched-key change |
| `last-rotation` | `s` | `''` | `YYYY-MM-DD#<slot>` | Rotation slot of the last successful wallpaper pick | **Not** watched by `extension.js`; compared on the next `engine.run()` |
| `day-state` | `s` | `''` | JSON string (see [Architecture](architecture.md#wallpaper-scanning--shuffled-queue)) | Light-mode file snapshot, remaining shuffled queue, last image, and timestamp | **Not** watched by `extension.js`; parsed on the next day pick or status refresh. Clearing it forces a reshuffle |
| `night-state` | `s` | `''` | JSON string (same format) | Dark-mode shuffled wallpaper queue state | Same as `day-state` |
| `action-request` | `s` | `''` | `sync:<timestamp>` or `rotate:<timestamp>` | One-shot command channel from Preferences / Quick Settings to the running extension | **Watched** by `extension.js`; cleared immediately to `''` upon receipt, then runs `forceSync` or `forceRotate`. Ignored while the extension is disabled |
| `status-text` | `s` | `''` | Human-readable status string (Chinese) | Status shown in Quick Settings and Preferences | Watched by `AutoDarkToggle` and the Preferences status row; not watched by `AutoDarkEngine` |

## CLI Examples (`gsettings`)

Because the extension installs its compiled schema under the user extensions directory rather than `/usr/share/glib-2.0/schemas`, pass `--schemadir`:

```bash
SCHEMA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/auto-dark-mode@zhoujinhan/schemas"
SCHEMA="org.gnome.shell.extensions.auto-dark-mode"

# List all keys and current values
gsettings --schemadir "$SCHEMA_DIR" list-recursively "$SCHEMA"

# Update schedule boundaries
gsettings --schemadir "$SCHEMA_DIR" set "$SCHEMA" day-start "'06:30'"
gsettings --schemadir "$SCHEMA_DIR" set "$SCHEMA" night-start "'21:30'"

# Trigger a one-shot wallpaper rotation (requires the extension to be enabled)
gsettings --schemadir "$SCHEMA_DIR" set "$SCHEMA" action-request "'rotate:$(date +%s)000'"

# Reset a single key to its schema default
gsettings --schemadir "$SCHEMA_DIR" reset "$SCHEMA" rotate-interval-minutes
```

## Related Docs

- Internal key formats and control flow: [architecture.md](architecture.md)
- Legacy state import into `day-state`, `night-state`, and `last-period`: [legacy-migration.md](legacy-migration.md)
- Back to [README.md](../README.md)
