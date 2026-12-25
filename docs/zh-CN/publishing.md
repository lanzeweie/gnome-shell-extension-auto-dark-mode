[English](../publishing.md) | 简体中文

# 打包与上架 extensions.gnome.org

本文记录如何打出一个符合 [extensions.gnome.org](https://extensions.gnome.org/)（EGO）审查要求的扩展 zip 包，以及上传与更新流程。

## 打包前检查

- **许可证**：仓库采用 `GPL-2.0-or-later`（见根目录 [LICENSE](../../LICENSE)），与 GNOME Shell 兼容。
- **`metadata.json`**：
  - `url` 指向 `https://github.com/lanzeweie/gnome-shell-extension-auto-dark-mode`。
  - **不要**手动填写整数 `version` 字段（由 EGO 上传后自动分配），仅维护 `version-name`（如 `"1.0.0"`）。
  - `shell-version` 只保留稳定版本号（当前为 `["51"]`）。
- **默认配置**：`day-dir` 与 `night-dir` 默认值均为空字符串 `''`，不含本机个人路径。

## 打包命令

`gnome-extensions pack` 默认只收录 `metadata.json`、`extension.js`、`prefs.js` 和指定 schema，**不会自动带上 `engine.js`**，必须显式传 `--extra-source=engine.js`：

```bash
gnome-extensions pack . \
  --force \
  --out-dir . \
  --schema schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml \
  --extra-source=engine.js
```

命令会在当前目录生成 `auto-dark-mode@zhoujinhan.shell-extension.zip`（已被 `.gitignore` 忽略）。

上传前检查 zip 内容：

```bash
unzip -l auto-dark-mode@zhoujinhan.shell-extension.zip
```

确认仅包含以下 5 个文件（不含 `install.sh`、`gschemas.compiled`、`.po` 或 `docs/`）：

- `metadata.json`
- `extension.js`
- `prefs.js`
- `engine.js`
- `schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml`

## 上传到 extensions.gnome.org

1. 登录 [extensions.gnome.org](https://extensions.gnome.org/)。
2. 进入上传页（**Upload Extension**）。
3. 上传 `auto-dark-mode@zhoujinhan.shell-extension.zip`（目标 GNOME Shell 版本 `51` 会从 `metadata.json` 自动读取）。
4. 等待人工审查通过。

## 审后更新流程

1. 修改 `metadata.json` 中的 `version-name`，同步更新 [CHANGELOG.md](../../CHANGELOG.md) 与 [CHANGELOG.zh-CN.md](../../CHANGELOG.zh-CN.md)。
2. 重新执行上述打包命令并核对 `unzip -l`。
3. 重新上传 zip，EGO 会自动递增内部整数 `version`。

## 给审查员的简短自述（参考）

如果审查过程中需要简述扩展结构，可直接附下面这段（英文版见 [docs/publishing.md](../publishing.md#reviewer-note-template)）：

> 本扩展按用户自定义时段切换 `org.gnome.desktop.interface` 的 `color-scheme`，并在两个用户目录之间分别维护不重复洗牌队列，更新 `picture-uri` / `picture-uri-dark`。核心调度与队列逻辑在 `engine.js`，`extension.js` 提供 Quick Settings 开关和 15 秒定时器并在 `disable()` 中清理所有信号与主循环源，`prefs.js` 提供 Libadwaita 首选项并通过 `action-request` 键向运行中的扩展派发一次性操作。

## 相关文档

- 本地开发与维护见 [development.md](development.md)
- 架构说明见 [architecture.md](architecture.md)
- 返回 [README.zh-CN.md](../../README.zh-CN.md)
