English | [简体中文](zh-CN/publishing.md)

# Packaging & Publishing to extensions.gnome.org

This document covers how to package a release bundle and submit it to [extensions.gnome.org](https://extensions.gnome.org/) (EGO).

## Pre-Release Checklist

- **License**: The repository ships under `GPL-2.0-or-later` (see [LICENSE](../LICENSE)), compatible with GNOME Shell.
- **`metadata.json`**:
  - `url` points to `https://github.com/lanzeweie/gnome-shell-extension-auto-dark-mode`.
  - Do **not** add an integer `version` field; EGO assigns it on upload. Use `version-name` for human-readable releases (e.g. `"2.0.0"`).
  - `shell-version` lists stable GNOME Shell versions only (`["51"]`).
  - `gettext-domain` is `"auto-dark-mode@zhoujinhan"`.
  - `description` documents the built-in Wayland live video wallpaper renderer powered by GTK4 and GStreamer.
- **Schema validation**: Run `glib-compile-schemas --strict --dry-run schemas` (or compile to a temporary directory) and ensure `day-dir` / `night-dir` default to `''`.

## Building the Release Zip

`gnome-extensions pack` automatically includes `metadata.json`, `extension.js`, `prefs.js`, and compiles translations from `--podir=po` into `locale/`, but extra source modules must be passed explicitly:

```bash
gnome-extensions pack . \
  --force \
  --out-dir . \
  --schema schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml \
  --podir=po \
  --extra-source=engine.js \
  --extra-source=live
```

This creates `auto-dark-mode@zhoujinhan.shell-extension.zip` (ignored by `.gitignore`).

Verify the archive contents before uploading:

```bash
unzip -l auto-dark-mode@zhoujinhan.shell-extension.zip
```

Expected files (and nothing else—no `install.sh`, `gschemas.compiled`, `.po`, or `docs/`):

- `metadata.json`
- `extension.js`
- `prefs.js`
- `engine.js`
- `live/liveWallpaper.js`
- `live/pauseMonitor.js`
- `live/poster.js`
- `live/renderer.js`
- `live/windowFilter.js`
- `schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml`
- `locale/zh_CN/LC_MESSAGES/auto-dark-mode@zhoujinhan.mo`

## Uploading to extensions.gnome.org

1. Sign in to [extensions.gnome.org](https://extensions.gnome.org/).
2. Open **Upload Extension** (`/upload/`).
3. Select `auto-dark-mode@zhoujinhan.shell-extension.zip` and submit.
4. Wait for manual review (GNOME Shell 51 is read automatically from `metadata.json`).

## Publishing Updates

1. Bump `version-name` in `metadata.json` (and update `CHANGELOG.md` / `CHANGELOG.zh-CN.md`).
2. Re-run the `gnome-extensions pack` command above and verify `unzip -l`.
3. Upload the new zip via extensions.gnome.org; EGO increments the internal integer `version` automatically.

## Related Docs

- Development workflow: [development.md](development.md)
- Architecture: [architecture.md](architecture.md)
- Back to [README.md](../README.md)
