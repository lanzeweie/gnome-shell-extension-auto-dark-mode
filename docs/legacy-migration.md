English | [简体中文](zh-CN/legacy-migration.md)

# Legacy systemd Timer State Migration

Before becoming a GNOME Shell extension, this project ran via a systemd user timer (`~/.config/systemd/user/auto-day-night.{service,timer}` and its state directory). To continue existing wallpaper shuffle queues and period tracking without an immediate reshuffle, `engine.js` includes a one-time importer: `migrateLegacyState(settings)`.

## Source Directory

The source path hardcoded in `engine.js` is:

```text
~/.config/systemd/user/Auto-dark-mode/state/
```

Constructed via `GLib.build_filenamev([GLib.get_home_dir(), '.config', 'systemd', 'user', 'Auto-dark-mode', 'state'])` (note the capital `A` and hyphens in `Auto-dark-mode`).

## Migrated Files & Validation

`migrateLegacyState` attempts to read only these three files and ignores everything else:

| Source File | Target GSettings Key | Validation Rule |
| --- | --- | --- |
| `day.json` | `day-state` | Readable UTF-8 file, `JSON.parse` yields a non-null object, and `Array.isArray(parsed.files)` is `true`; raw file text is written verbatim |
| `night.json` | `night-state` | Same as `day.json` |
| `last-period` | `last-period` | Readable file whose `trim()` result is non-empty; trimmed string is written |

Missing, unreadable, or malformed files are skipped silently; the engine initializes fresh state on first run.

### What Is Not Migrated

- User settings: `day-start`, `night-start`, `day-dir`, `night-dir`, `rotate-interval-minutes`, etc.
- Last rotation slot: `last-rotation`.
- Old systemd units: the extension does **not** stop, disable, or remove `~/.config/systemd/user/auto-day-night.{service,timer}` or the legacy state directory.

## Trigger Timing & Idempotency Guard

- **When it runs**: Inside `AutoDarkModeExtension.enable()`, before `new AutoDarkEngine(this._settings)` and the initial `this._engine.run()`.
- **One-time guard**: Runs only when `day-state`, `night-state`, and `last-period` are **all empty strings** in GSettings. If any one of the three is non-empty, `migrateLegacyState` returns `false` immediately.

## Post-Migration Checklist

1. **Disable the legacy systemd timer (required)**: Leaving the old timer active causes both tools to overwrite `color-scheme` and `picture-uri*`. Adjust the unit name if yours differs (to be verified at runtime):
   ```bash
   systemctl --user disable --now auto-day-night.timer
   ```
2. **Verify schedule & folder paths**: Open `gnome-extensions prefs auto-dark-mode@zhoujinhan` and confirm your day/night directories and schedule match your previous setup.
3. **Confirm imported state**: Use `gsettings list-recursively` from [settings.md](settings.md#cli-examples-gsettings) to check `day-state`, `night-state`, and `last-period`.
4. **Re-trigger migration if needed**: Disable the extension, reset the three keys, and re-enable:
   ```bash
   SCHEMA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/auto-dark-mode@zhoujinhan/schemas"
   SCHEMA="org.gnome.shell.extensions.auto-dark-mode"

   gnome-extensions disable auto-dark-mode@zhoujinhan
   gsettings --schemadir "$SCHEMA_DIR" reset "$SCHEMA" day-state
   gsettings --schemadir "$SCHEMA_DIR" reset "$SCHEMA" night-state
   gsettings --schemadir "$SCHEMA_DIR" reset "$SCHEMA" last-period
   gnome-extensions enable auto-dark-mode@zhoujinhan
   ```

Once the extension runs smoothly, you may back up or remove `~/.config/systemd/user/Auto-dark-mode/state/` and the old unit files manually.

## Related Docs

- Initialization sequence: [architecture.md](architecture.md)
- Target GSettings keys: [settings.md](settings.md)
- Migration troubleshooting: [troubleshooting.md](troubleshooting.md)
- Back to [README.md](../README.md)
