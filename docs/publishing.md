English | [简体中文](zh-CN/publishing.md)

# Packaging & Publishing to extensions.gnome.org

This document covers how to package a release bundle and submit it to [extensions.gnome.org](https://extensions.gnome.org/) (EGO).

## Pre-Release Checklist

- **License**: The repository ships under `GPL-2.0-or-later` (see [LICENSE](../LICENSE)), compatible with GNOME Shell.
- **`metadata.json`**:
  - `url` points to `https://github.com/lanzeweie/gnome-shell-extension-auto-dark-mode`.
  - Do **not** add an integer `version` field; EGO assigns it on upload. Use `version-name` for human-readable releases (e.g. `"1.0.0"`).
  - `shell-version` lists stable GNOME Shell versions only (`["51"]`).
- **Schema defaults**: `day-dir` and `night-dir` default to `''` (empty string) with no machine-specific paths.

## Building the Release Zip

`gnome-extensions pack` automatically includes `metadata.json`, `extension.js`, `prefs.js`, and the specified schema, but it does **not** auto-discover `engine.js`. Pass `--extra-source=engine.js` explicitly:

```bash
gnome-extensions pack . \
  --force \
  --out-dir . \
  --schema schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml \
  --extra-source=engine.js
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
- `schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml`

## Uploading to extensions.gnome.org

1. Sign in to [extensions.gnome.org](https://extensions.gnome.org/).
2. Open **Upload Extension** (`/upload/`).
3. Select `auto-dark-mode@zhoujinhan.shell-extension.zip` and submit.
4. Wait for manual review (GNOME Shell 51 is read automatically from `metadata.json`).

## Publishing Updates

1. Bump `version-name` in `metadata.json` (and update `CHANGELOG.md` / `CHANGELOG.zh-CN.md`).
2. Re-run the `gnome-extensions pack` command above and verify `unzip -l`.
3. Upload the new zip via extensions.gnome.org; EGO increments the internal integer `version` automatically.

## Reviewer Note Template

If a reviewer asks for a short summary of how the extension works:

> This extension switches `org.gnome.desktop.interface` (`color-scheme`) on a user-defined day/night schedule and rotates wallpapers (`picture-uri` / `picture-uri-dark`) from two user-selected folders using separate no-replacement shuffled queues stored in GSettings. `engine.js` contains the schedule and queue logic, `extension.js` adds a Quick Settings toggle with a 15-second timer and cleans up all signals/sources in `disable()`, and `prefs.js` provides a Libadwaita preferences window communicating one-shot actions via the `action-request` GSettings key.

## Related Docs

- Development workflow: [development.md](development.md)
- Architecture: [architecture.md](architecture.md)
- Back to [README.md](../README.md)
