English | [简体中文](zh-CN/architecture.md)

# Architecture & Internals

This document describes how the extension works in two layers: first the high-level control and data flow, then the concrete source modules, classes, and functions.

## 1. Business & Data Flow Overview

### Main Execution Pipeline

```text
Triggers (enable / 15s tick / watched GSettings key change / action-request)
  │
  ▼
1. Activation check (enabled / forceSync / forceRotate)
  │
  ▼
2. Period calculation: _timeBounds() → periodFor(now, dayStart, nightStart)
  │   produces scheduled = { mode: 'light'|'dark', key: 'YYYY-MM-DD <mode>' }
  ▼
3. Color-scheme & wallpaper branches:
  ├─ Manual rotate only (forceRotate && !forceSync):
  │    read current system scheme → _rotateActive(active) → update last-rotation on success
  ├─ Force sync or new period (forceSync || last-period !== scheduled.key):
  │    write color-scheme → write last-period → if rotate-wallpaper=true, _rotateActive(scheduled.mode)
  └─ Same period:
       keep current system scheme (active) → if rotate-wallpaper=true and slot changed, _rotateActive(active)
  │
  ▼
4. Opposite-mode initial seeding: if other mode's *-state is empty, call _rotateActive(other) once
  │
  ▼
5. Status write-back: refreshStatus() → update status-text → refresh Quick Settings & Preferences UI
```

### Three Key Design Choices

1. **Respect manual overrides within a period**: `color-scheme` is only written when `last-period !== scheduled.key` or `forceSync` is `true`. If the user manually switches between light and dark within the same period, the extension leaves the theme alone and rotates wallpapers for whichever scheme is currently active until the next period boundary or a manual sync.
2. **Midnight-aligned rotation slots**: Scheduled wallpaper rotation does not count elapsed minutes since the last switch. Instead, local minutes since `00:00` are divided by `rotate-interval-minutes` into discrete slots (`YYYY-MM-DD#<slot>`). Entering a new slot triggers one rotation.
3. **GSettings one-shot command channel**: Preferences run in a separate process from GNOME Shell and cannot call extension methods directly. Buttons write a timestamped command to `action-request`, which the running extension consumes and clears immediately.

---

## 2. Modules & Key Functions

The runtime consists of four files. Dependency direction: `extension.js` → `engine.js`, and `prefs.js` → `engine.js` (`parseHHMM` only).

| File | Runtime Context | Responsibility |
| --- | --- | --- |
| `extension.js` | GNOME Shell main process | Extension lifecycle, Quick Settings indicator/toggle, 15-second timer, GSettings listeners, and `action-request` dispatch |
| `engine.js` | Shared by Shell & Prefs | Pure schedule/queue helpers (`parseHHMM`, `periodFor`, `rotationSlotFor`, `selectNextImage`), legacy state migration (`migrateLegacyState`), and `AutoDarkEngine` |
| `prefs.js` | Separate preferences process | GTK4 / Libadwaita preferences page and one-shot action triggers |
| `schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml` | Compiled for GSettings | Definition of all 13 configuration and internal state keys |

### 1. `extension.js`

- **`AutoDarkToggle` (extends `QuickSettings.QuickMenuToggle`)**
  - Title `'自动深浅色'`, `toggleMode: false`; clicking the tile emits `clicked` and flips the `enabled` GSettings key.
  - Menu header icon is `'weather-clear-night-symbolic'`, with three actions:
    - `'立即更换壁纸'` ("Change Wallpaper Now") → `this._extension.requestAction('rotate')`
    - `'恢复自动配色'` ("Restore Auto Scheme") → `this._extension.requestAction('sync')`
    - `'设置…'` ("Settings…") → `this._extension.openPreferencesWindow()` (visibility bound to `Main.sessionMode.allowSettings`)
  - `_sync()` listens to `enabled`, `status-text`, and `org.gnome.desktop.interface::color-scheme`:
    - `checked` reflects `enabled`
    - `icon-name` switches between `'weather-clear-night-symbolic'` (dark) and `'weather-clear-symbolic'` (light)
    - `subtitle` displays `status-text`, falling back to `'运行中'` ("Running") or `'已暂停'` ("Paused") when empty
- **`AutoDarkIndicator` (extends `QuickSettings.SystemIndicator`)**
  - Registers `AutoDarkToggle` in `quickSettingsItems` without adding a top-bar panel icon.
- **`AutoDarkModeExtension` (extends `Extension`)**
  - `enable()` sequence:
    1. Load extension settings via `this.getSettings()`.
    2. Call `migrateLegacyState(this._settings)` (see [legacy-migration.md](legacy-migration.md)).
    3. Instantiate `AutoDarkEngine` and register `AutoDarkIndicator` with `Main.panel.statusArea.quickSettings`.
    4. Connect `changed::<key>` signals for 8 keys:
       `enabled`, `day-start`, `night-start`, `day-dir`, `night-dir`, `rotate-wallpaper`, `rotate-interval-minutes`, `action-request`.
       (`last-period`, `last-rotation`, `day-state`, `night-state`, and `status-text` are intentionally not watched to avoid self-trigger loops.)
    5. Run `this._engine.run()` immediately and start a `GLib.timeout_add_seconds` timer with `TICK_SECONDS = 15`.
  - `disable()`: Removes the timer, disconnects all setting signal IDs, destroys `_indicator`, calls `this._engine.dispose()`, and clears references.
  - `requestAction(action)`: Writes `${action}:${Date.now()}` to `action-request`.
  - `_onSettingsChanged(key)`:
    - When `key === 'action-request'`: returns if empty; otherwise **immediately clears `action-request` to `''`** and calls `this._engine.run({forceSync: true})` for `'sync*'` or `this._engine.run({forceRotate: true})` for `'rotate*'`.
    - For the other 7 watched keys: calls `this._engine.run()`.

### 2. `engine.js`

#### Time & Period Calculation

- **`parseHHMM(text)`**: Validates strict `HH:MM` via `/^([01][0-9]|2[0-3]):([0-5][0-9])$/` and returns minutes since midnight (`0`–`1439`), or `null` when invalid (single-digit hours such as `7:00` are rejected).
- **`AutoDarkEngine._timeBounds()`**:
  - Parses `day-start` (fallback `420` = `07:00`) and `night-start` (fallback `1320` = `22:00`).
  - **Equal-boundary fallback**: If `nightStart === dayStart`, offsets `nightStart` in memory to `(dayStart + 12 * 60) % 1440` (+12 hours) without modifying GSettings.
- **`periodFor(date, dayStart, nightStart)`**:
  - Sorts `{start: dayStart, mode: 'light'}` and `{start: nightStart, mode: 'dark'}` ascending by `start` and selects the last boundary with `boundary.start <= currentMinutes`.
  - **Cross-midnight handling**: If `currentMinutes` is earlier than both boundaries (`chosen === null`), selects the last boundary in the sorted list and sets `dayOffset = -1`.
  - Returns `{mode, key}` where `key` has the exact format:
    ```text
    YYYY-MM-DD light
    YYYY-MM-DD dark
    ```
  - Example: With defaults `07:00` / `22:00`, the entire span from `2026-12-25 22:00` through `2026-12-26 06:59` produces `2026-12-25 dark`. With `day-start=22:00` and `night-start=06:00`, `2026-12-25 22:00` through `2026-12-26 05:59` produces `2026-12-25 light`.
- **`rotationSlotFor(date, intervalMinutes)`**:
  - Computes `slot = Math.floor((hours * 60 + minutes) / intervalMinutes)`.
  - Returns:
    ```text
    YYYY-MM-DD#<slot>
    ```
  - Example: At 30-minute intervals, `00:00`–`00:29` is `2026-12-25#0` and `00:30`–`00:59` is `2026-12-25#1`. If `1440` is not evenly divisible by `intervalMinutes`, the final slot of the day is shorter and resets to `#0` at `00:00`.

#### Wallpaper Scanning & Shuffled Queue

- **`scanImages(directoryPath)` & `isUsableImage(file, info)`**:
  - Enumerates direct children of `directoryPath` only (non-recursive) and sorts basenames lexicographically.
  - Acceptance criteria:
    1. Basename is non-empty, does not start with `.` or `~`, and does not end with `~`.
    2. Lowercased extension is in `IMAGE_EXTENSIONS`: `{.jpg, .jpeg, .png, .webp, .jxl}`.
    3. Lowercased basename does not end with `TEMP_SUFFIXES` (`.tmp`, `.temp`, `.part`, `.partial`, `.swp`, `.swo`, `.download`, `.crdownload`; note that in the current check order, the extension allowlist already filters these out first).
    4. `info.get_file_type() === Gio.FileType.REGULAR` and `info.get_size() > 0`.
    5. Synchronously opens the file and reads 1 byte to confirm readability and non-empty stream.
- **`selectNextImage(mode, directoryPath, stateJson, now)`**:
  - Returns `null` immediately when `directoryPath` is empty (no disk scan or warning), or on scan failure / zero usable images (logs a warning and leaves existing state untouched).
  - Queue invariants:
    1. **Reshuffle on directory change or invalid queue**: Compares sorted `current` filenames element-by-element against saved `files`, and verifies `queue` has no duplicates and every entry exists in `current`. If either check fails, `queue` is cleared.
    2. **No repeats within a round**: When `queue` is empty, copies `current` and runs Fisher-Yates `shuffleInPlace(pool)`. Each rotation pops one item from the front via `queue.shift()`.
    3. **Cross-round anti-repeat**: After reshuffling, if `pool.length > 1` and `pool[0] === previousLast`, swaps `pool[0]` and `pool[1]`.
  - JSON schema persisted in `day-state` and `night-state`:
    ```json
    {
      "mode": "light",
      "directory": "/path/to/day-wallpapers",
      "files": ["01.jpg", "02.png", "03.webp"],
      "queue": ["03.webp", "01.jpg"],
      "last": "02.png",
      "updated_at": "2026-12-25T07:00:02+08:00"
    }
    ```
    `files` holds the sorted snapshot of usable basenames, `queue` holds the remaining unshown items for the current round, `last` is the newly selected basename, and `updated_at` is a local ISO 8601 timestamp with timezone offset.

#### External GSettings Read & Write

`AutoDarkEngine` opens two external GNOME desktop schemas in its constructor:

| External Schema | Key | Access | Mapping & Format |
| --- | --- | --- | --- |
| `org.gnome.desktop.interface` | `color-scheme` | Read, Write | Read: `'prefer-dark'` → `'dark'`; any other value → `'light'`.<br>Write: `'dark'` → `'prefer-dark'`, `'light'` → `'default'` (not `'prefer-light'`). |
| `org.gnome.desktop.background` | `picture-uri` | Write only | Light-mode wallpaper URI produced by `Gio.File.new_for_path(path).get_uri()` (`file://...`). |
| `org.gnome.desktop.background` | `picture-uri-dark` | Write only | Dark-mode wallpaper URI (`file://...`). |

#### `AutoDarkEngine.run` & Status Generation

- **`run({forceSync = false, forceRotate = false} = {})`**:
  - When `enabled === false` and neither `forceSync` nor `forceRotate` is set, calls `refreshStatus()` and returns.
  - Clamps `rotate-interval-minutes` via `Math.max(5, value || 30)`.
  - `forceRotate && !forceSync` ignores `rotate-wallpaper`, rotates for `_currentScheme()`, updates `last-rotation` only if `_rotateActive` succeeded, refreshes status, and returns.
  - In the main path, entering a new period or running `forceSync` writes `color-scheme` and `last-period`, and rotates the wallpaper only when `rotate-wallpaper === true`. On successful rotation, `last-rotation` is updated.
  - **Opposite-mode seeding**: At the end of the main path, if the opposite mode's `day-state` / `night-state` is empty, calls `_rotateActive(other)` once so both modes start with a ready wallpaper. This seed step does **not** check `rotate-wallpaper`.
- **`refreshStatus()` & `_buildStatus(active, scheduled)`**:
  - Returns `'已暂停'` ("Paused") when `enabled === false`.
  - Otherwise builds `${scheduledLabel} · 当前${activeLabel}${suffix}`:
    - `scheduledLabel`: `'夜间时段'` (dark) or `'日间时段'` (light) from `periodFor`
    - `activeLabel`: `'深色'` (dark) or `'浅色'` (light) from `_currentScheme()`
    - `suffix`: `queueRemaining()` reads `queue.length` from the active mode's `*-state`:
      - `> 0`: `` ` · 本轮剩 ${remaining} 张` ``
      - `=== 0`: `' · 本轮已轮完'`
      - `null` (empty or invalid JSON): `''`
  - Writes `status-text` only when the computed string differs from the current stored value.

### 3. `prefs.js`

- **`AutoDarkModePreferences.fillPreferencesWindow(window)`**:
  - Default window size `600 × 720`, search enabled (`window.set_search_enabled(true)`), single `Adw.PreferencesPage` with four `Adw.PreferencesGroup` sections:
    1. **Status (`当前状态`)**: Read-only `Adw.ActionRow` subscribed to `changed::status-text` (disconnected on `close-request`).
    2. **Automatic switching (`自动切换`)**: `addSwitchRow` (`enabled`), `addTimeRow` (`day-start`, `night-start`). Time entries enable `show_apply_button: true`, validate with `parseHHMM`, and show an `Adw.Toast` via `notify()` while reverting on invalid input.
    3. **Wallpaper rotation (`壁纸轮换`)**: `addSwitchRow` (`rotate-wallpaper`), `Adw.SpinRow` (`rotate-interval-minutes`, range `5`–`1440`, step `5`, page `15`), `addDirectoryRow` (`day-dir`, `night-dir`). Directory rows support manual text entry (validated via `GLib.file_test(text, GLib.FileTest.IS_DIR)`) and a folder picker button using `Gtk.FileDialog`.
    4. **One-shot actions (`立即操作`)**: `addActionRow` buttons writing `sync:${Date.now()}` or `rotate:${Date.now()}` to `action-request`.

## Related Docs

- Full key reference: [settings.md](settings.md)
- Legacy systemd migration: [legacy-migration.md](legacy-migration.md)
- Development & known limitations: [development.md](development.md)
- Troubleshooting: [troubleshooting.md](troubleshooting.md)
- Back to [README.md](../README.md)
