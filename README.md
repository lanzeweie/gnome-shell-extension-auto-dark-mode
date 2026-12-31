English | [简体中文](README.zh-CN.md)

# Auto Dark Mode (`自动深浅色`)

A GNOME Shell extension that switches between GNOME light and dark color schemes on a custom schedule and rotates wallpapers from separate day and night shuffled queues.

- Extension UUID: `auto-dark-mode@zhoujinhan`
- GSettings Schema: `org.gnome.shell.extensions.auto-dark-mode`
- Current Version: `2.0.0` (`version-name` in `metadata.json`)

## Features

- **Scheduled light/dark switching**: Switches to light (`default`) between `day-start` and `night-start`, and dark (`prefer-dark`) outside that window, including schedules that cross midnight.
- **Preserves manual overrides within a period**: If you manually flip the system color scheme during the current period, the 15-second tick does not override your choice; use `恢复自动配色` ("Restore Auto Scheme") in the menu to sync back.
- **Single-source day/night media queues (images + videos)**: `day-dir` and `night-dir` are the sole wallpaper sources, supporting both static images (`.jpg`, `.jpeg`, `.png`, `.webp`, `.jxl`) and videos (`.mp4`, `.webm`, `.mkv`, `.mov`). Put only videos in a folder for single-video playback or video rotation; mix images and videos in a folder for automatic mixed rotation.
- **Built-in Wayland live video wallpapers**: When a video is selected from `day-dir` / `night-dir`, renders it natively on GNOME 51 Wayland via a dedicated GTK4 + GStreamer subprocess and `Clutter.Clone`, caches the video's first frame as the static GNOME background (for Overview, workspace switcher, blur, and battery fallback), uses lazy window-filter hooks, and supports event-driven auto-pause on fullscreen/maximized windows or battery power.
- **Desktop context menu**: Adds a **Next Wallpaper** item right below **Change Background…** in the desktop right-click menu.
- **Quick Settings menu and Adwaita preferences**: Provides a Quick Settings toggle with a built-in live wallpaper switch, one-click wallpaper rotation / theme sync actions, and a GTK4 / Libadwaita preferences window using standard `settings.bind()`.
- **Internationalization (gettext)**: Ships with English defaults and Simplified Chinese (`po/zh_CN.po`) translations compiled via `gettext-domain`.

## Requirements & Current Status

- **GNOME Shell version**: `metadata.json` currently declares `"shell-version": ["51"]` only.
- **Live wallpaper runtime**: GTK 4 + GStreamer (`gstreamer1-plugin-gtk4` / `GstPlay`, with `Gtk.MediaFile` fallback) on a Wayland session. When disabled or no videos are present, the extension runs purely in static mode with zero background processes or shell hooks.
- **UI language**: Standard English UI with Simplified Chinese (`po/zh_CN.po`) gettext translations.
- **Install dependencies**: `install.sh` requires `bash`, `install`, `glib-compile-schemas`, and optionally `msgfmt` for compiling translations.
- **Wallpaper directories**: `day-dir` and `night-dir` default to empty strings (`''`). Wallpaper rotation stays inactive until you select folders in Preferences.

## Installation, Update & Uninstall

Run the following commands from the extension source repository root.

### Install

```bash
./install.sh
```

`install.sh` copies the extension files and schema into `${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/auto-dark-mode@zhoujinhan` and runs `glib-compile-schemas`. It does not enable the extension or reload GNOME Shell.

Reload your GNOME Shell session (log out and back in on Wayland; on X11 `Alt+F2` then `r`, to be verified at runtime), then enable the extension:

```bash
gnome-extensions enable auto-dark-mode@zhoujinhan
```

### Update

Re-run `./install.sh` from the source directory, then reload GNOME Shell so the updated JS modules and compiled schema take effect.

### Uninstall

Disable the extension and remove its installed directory:

```bash
gnome-extensions disable auto-dark-mode@zhoujinhan
rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/auto-dark-mode@zhoujinhan"
```

Optionally clear stored settings and internal queue state from dconf:

```bash
dconf reset -f /org/gnome/shell/extensions/auto-dark-mode/
```

## Settings Quick Reference

The table below covers the 10 user-facing keys (plus 5 internal state keys in `schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml`).

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `b` | `true` | Enable automatic theme switching and scheduled wallpaper rotation |
| `day-start` | `s` | `'07:00'` | Start time of the light (day) period, `HH:MM` |
| `night-start` | `s` | `'22:00'` | Start time of the dark (night) period, `HH:MM` |
| `rotate-wallpaper` | `b` | `true` | Enable automatic wallpaper rotation |
| `rotate-interval-minutes` | `i` | `30` | Rotation interval in minutes (`5`–`1440`), aligned to local `00:00` |
| `day-dir` | `s` | `''` | Light-mode wallpaper directory (images and/or videos; empty to skip) |
| `night-dir` | `s` | `''` | Dark-mode wallpaper directory (images and/or videos; empty to skip) |
| `live-wallpaper-enabled` | `b` | `true` | Include and render videos in `day-dir` / `night-dir` via native GTK4 + GStreamer on Wayland |
| `live-pause-on-fullscreen` | `b` | `true` | Pause video decoding while fullscreen or maximized windows cover the desktop |
| `live-pause-on-battery` | `b` | `true` | Stop live renderer while running on battery power and show the cached static frame |

Open Preferences from the command line:

```bash
gnome-extensions prefs auto-dark-mode@zhoujinhan
```

## Status Text Reference

Both the Quick Settings tile subtitle and the Preferences status row display the internal `status-text` key generated by `AutoDarkEngine._buildStatus` (currently emitted in Chinese):

| Example String | Meaning |
| --- | --- |
| `日间时段 · 当前浅色 · 本轮剩 12 张` | Scheduled day period, active light scheme, 12 images left in the current day queue |
| `日间时段 · 当前深色 · 本轮剩 5 张` | Scheduled day period, manually overridden to dark; remaining count reflects the dark queue |
| `夜间时段 · 当前深色 · 本轮已轮完` | Active mode queue is empty; next rotation reshuffles a new round |
| `日间时段 · 当前浅色` | No valid queue state yet for the active mode (not rotated yet or no usable images) |
| `日间时段 · 浅色 · 动态壁纸播放中` | Scheduled day period, active light scheme, live video wallpaper is playing |
| `夜间时段 · 深色 · 动态暂停（电池）` | Live video wallpaper paused due to battery power (or `全屏/最大化` when covered) |
| `已暂停` | Extension is enabled in GNOME Shell, but the `enabled` setting is `false` |
| `运行中` / `扩展启用后显示` | Fallbacks when `status-text` is empty (Quick Settings / Preferences respectively) |

## Documentation

- [Architecture & Internals (docs/architecture.md)](docs/architecture.md): Data flow, module/function map, queue invariants, and edge cases.
- [Settings Reference (docs/settings.md)](docs/settings.md): All 13 GSettings keys, ranges, defaults, and update behavior.
- [Development & Maintenance (docs/development.md)](docs/development.md): Local install, reload/logging workflow, known limitations, and roadmap.
- [Packaging & Publishing (docs/publishing.md)](docs/publishing.md): Building the EGO release zip and upload workflow.
- [Troubleshooting (docs/troubleshooting.md)](docs/troubleshooting.md): Wallpaper filtering rules, inactive buttons, status text, and common fixes.
- [Legacy systemd Migration (docs/legacy-migration.md)](docs/legacy-migration.md): Importing state from the old systemd user timer and cleanup steps.
- [Changelog (CHANGELOG.md)](CHANGELOG.md): Release history.

## License

Licensed under the [GNU General Public License v2.0 or later (GPL-2.0-or-later)](LICENSE).
