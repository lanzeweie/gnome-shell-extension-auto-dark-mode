English | [简体中文](CHANGELOG.zh-CN.md)

# Changelog

All notable changes to this project are documented in this file following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.0.0] - Undated

Initial extension release (matches `"version-name": "1.0.0"` in `metadata.json`).

### Added

- GNOME Shell 51 extension entry (`extension.js`) with Quick Settings toggle, `立即更换壁纸` ("Change Wallpaper Now"), `恢复自动配色` ("Restore Auto Scheme"), `设置…` ("Settings…") menu actions, and a 15-second polling timer.
- Core scheduling engine (`engine.js`):
  - Custom `day-start` / `night-start` schedule with cross-midnight support and a 12-hour offset fallback when both times match; updates `color-scheme` in `org.gnome.desktop.interface`.
  - Preserves manual color-scheme overrides within the same scheduled period and rotates wallpapers matching the active scheme.
  - Separate day/night no-replacement shuffled wallpaper queues supporting `.jpg`, `.jpeg`, `.png`, `.webp`, and `.jxl`, with cross-round anti-repeat, automatic reshuffle on directory change, and midnight-aligned rotation slots written to `picture-uri` / `picture-uri-dark`.
  - One-time `migrateLegacyState` importer for `day.json`, `night.json`, and `last-period` under `~/.config/systemd/user/Auto-dark-mode/state/`.
- Libadwaita preferences UI (`prefs.js`) with live `status-text` display, schedule/wallpaper settings, directory picker, and one-shot `sync` / `rotate` action buttons.
- GSettings schema (`schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml`) and local installer (`install.sh`).

## Related Docs

- Back to [README.md](README.md)
- Known limitations & TODOs: [docs/development.md](docs/development.md)
