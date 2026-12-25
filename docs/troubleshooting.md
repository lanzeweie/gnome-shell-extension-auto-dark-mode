English | [简体中文](zh-CN/troubleshooting.md)

# Troubleshooting

All diagnostics below reflect actual behavior in the current source code. Keep the `[auto-dark-mode]` log stream open while troubleshooting (see [development.md](development.md#viewing-logs)).

## 1. Extension Fails to Enable or Reports Incompatible Version

- **Verify `./install.sh` was run**: Copying source files manually without running `glib-compile-schemas` leaves `gschemas.compiled` missing.
- **Check GNOME Shell version**: `metadata.json` only lists `"shell-version": ["51"]`. Check `gnome-shell --version`; other versions will reject the extension unless version validation is disabled (not recommended).
- **Reload the session**: On Wayland, log out and back in after installing or updating so GNOME Shell discovers the new files.

## 2. Theme Switches Properly, but Wallpapers Never Change

By default, `day-dir` and `night-dir` are empty strings (`''`), so wallpaper rotation is silently skipped until you configure them.

- Open Preferences, set both wallpaper directories, and **press Enter or click the inline Apply button** (or use the folder picker button).
- If you already set paths, check logs for `[auto-dark-mode] cannot scan <dir>` or `[auto-dark-mode] skip <mode>: no readable images in <dir>`.
- Updating a directory does not force an immediate swap within the current rotation slot; click `换一张` ("Next Wallpaper") or `立即更换壁纸` ("Change Wallpaper Now") once to test immediately.

## 3. Some or All Images in the Folder Are Ignored

`scanImages()` and `isUsableImage()` in `engine.js` require every file to pass all five checks; failing any check silently skips the file:

1. **Top-level only**: Subdirectories are not scanned recursively.
2. **Filename filter**: Files starting with `.` or `~`, or ending with `~`, are skipped.
3. **Case-insensitive extension allowlist**: Only `.jpg`, `.jpeg`, `.png`, `.webp`, and `.jxl` are accepted. Formats such as `.bmp`, `.gif`, `.avif`, `.heic`, and `.svg` are ignored.
4. **Regular non-empty file**: Must be `Gio.FileType.REGULAR` with `size > 0`.
5. **Readable first byte**: The extension opens each file and reads 1 byte; unreadable permissions, offline cloud placeholders, or I/O errors cause the file to be skipped.

When zero files pass, `[auto-dark-mode] skip <mode>: no readable images in <dir>` is logged and the previous wallpaper and queue state remain unchanged.

## 4. Clicking "Apply Now" (`立即应用`) or "Next" (`换一张`) in Preferences Does Nothing

Check in order:

1. **Extension is disabled**: Preferences buttons only write to `action-request`; the running `extension.js` process must be active to consume it. Check `gnome-extensions info auto-dark-mode@zhoujinhan`.
2. **`rotate-wallpaper` is `false` when clicking `立即应用`**: `AutoDarkEngine.run({forceSync: true})` restores the scheduled theme, but only rotates the wallpaper when `rotate-wallpaper` is `true`. Use `换一张` (`forceRotate`) to rotate manually regardless of `rotate-wallpaper`.
3. **Invalid directory or no usable images**: `换一张` does not pop up an error dialog on scan failure; inspect the `[auto-dark-mode]` logs.

Note: If the extension is enabled in GNOME Shell while its `enabled` setting is `false` (`已暂停`), both `立即应用` and `换一张` **still execute once**.

## 5. Time or Directory Edits Do Not Save or Do Not Take Effect

- **Uncommitted `Adw.EntryRow`**: Time and directory entries have `show_apply_button: true`. You must press Enter or click the Apply icon; invalid values trigger an `Adw.Toast` and revert to the previous value.
- **Strict zero-padded `HH:MM`**: `parseHHMM()` only accepts `00:00`–`23:59` (`07:00` is valid; `7:00` is rejected).
- **`day-start` equals `night-start`**: Preferences does not block equal times, so `_timeBounds()` silently shifts `nightStart` by +12 hours at runtime.
- **Stale values in an open Preferences window**: Controls other than the status row do not listen to external GSettings changes; reopen Preferences to see edits made from Quick Settings or `gsettings`.

## 6. Manual Light/Dark Toggle Is Not Reverted Immediately, or Status Text Lags

- **Keeping manual overrides is intentional**: The extension only writes `color-scheme` when `last-period !== scheduled.key`. Within the same period, it respects your manual theme and rotates wallpapers for that active theme. Click `恢复自动配色` ("Restore Auto Scheme") or `立即应用` ("Apply Now") to re-sync immediately.
- **Status text lag is a known behavior**: After a manual toggle, the Quick Settings icon updates immediately, whereas `status-text` updates only when `AutoDarkEngine.refreshStatus()` runs (up to 15 seconds later on the next `TICK_SECONDS` tick).

## 7. Meaning of `本轮剩 N 张` / `本轮已轮完` (or No Count Suffix)

`AutoDarkEngine._buildStatus()` reads the queue state matching the **currently active** `color-scheme` (`day-state` for light, `night-state` for dark) and checks `queueRemaining()` (`queue.length`):

- `本轮剩 N 张` (`queue.length === N`, `N > 0`): `N` images remain unshown in the current shuffled round.
- `本轮已轮完` (`queue.length === 0`): Every image in this round has been shown; the next rotation starts a newly shuffled round (avoiding repeating the last image when at least 2 images exist).
- No suffix: `*-state` is empty or invalid JSON (for example, right after install before the first successful pick for that mode).

## 8. Brief Desktop Stutter When Rotating Wallpapers

`scanImages()` and `isUsableImage()` run synchronously on the GNOME Shell main thread and read 1 byte from every matching image. Large folders or FUSE / cloud-mounted paths (such as OneDrive, rclone, or SMB) can cause brief UI freezes. Moving wallpapers to a local filesystem and keeping folder sizes moderate mitigates this until I/O is made asynchronous.

## 9. Legacy systemd State Did Not Migrate, or Theme Keeps Reverting

- Migration runs once only when `day-state`, `night-state`, and `last-period` are all empty, reading exclusively from `~/.config/systemd/user/Auto-dark-mode/state/`.
- The extension does not disable old systemd timers; an active timer will fight the extension over `color-scheme` and wallpapers.
- See [legacy-migration.md](legacy-migration.md) for exact conditions and cleanup commands.

## Related Docs

- Settings reference: [settings.md](settings.md)
- Architecture & internals: [architecture.md](architecture.md)
- Known limitations: [development.md](development.md#known-limitations)
- Back to [README.md](../README.md)
