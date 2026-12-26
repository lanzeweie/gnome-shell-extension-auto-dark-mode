[English](CHANGELOG.md) | 简体中文

# 变更日志

本文件遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 格式记录项目变更。

## [2.0.0] - 2026-12-26

### Added

- 内置 GNOME 51 Wayland 动态视频壁纸引擎（`live/liveWallpaper.js`、`live/windowFilter.js`、`live/pauseMonitor.js`）：
  - 基于 `Meta.WaylandClient.new_subprocess` + `mpv`（`--hwdec=auto-safe`）+ `Clutter.Clone` 与 `NoCullEffect` 硬解渲染 `.mp4` / `.webm` / `.mkv` / `.mov` 壁纸；
  - 绝不覆写 `org.gnome.desktop.background`（`picture-uri` / `picture-uri-dark`），保留原生静态壁纸作为暂停与电池回退兜底；
  - 懒加载 `WindowFilter` 仅在视频播放期间挂载窗口隐藏钩子，停止或禁用时逆序完整还原；
  - 纯事件驱动 `PauseMonitor`（零定时轮询），监听当前工作区全屏/最大化窗口与 UPower 电池状态自动暂停与恢复。
- 在 `engine.js` 中采用单一壁纸源统一调度静态图与动态视频：
  - `day-dir` 与 `night-dir` 作为唯一壁纸源同时支持图片与视频：目录仅放视频即自动动态单播/视频轮播（单视频幂等不闪屏重启），图和视频混放即自动混播；
  - 当前壁纸被移除或关闭动态壁纸开关时自动恢复，并监听系统 `color-scheme` 手动切换即时同步。
- Quick Settings 菜单新增「动态壁纸」快捷开关；首选项保持简洁单页布局，新增动态壁纸控制项。
- 新增 3 个 GSettings 配置键（`live-wallpaper-enabled`、`live-pause-on-fullscreen`、`live-pause-on-battery`）并更新 `install.sh` 安装 `live/*.js`。

## [1.0.0] - 未标注

初始扩展版本（对应 `metadata.json` 中的 `"version-name": "1.0.0"`）。

### Added

- 基于 GNOME Shell 51 的扩展主体（`extension.js`）：提供 Quick Settings 磁贴开关、「立即更换壁纸」「恢复自动配色」「设置…」菜单项与 15 秒轮询调度。
- 核心引擎（`engine.js`）：
  - 支持自定义 `day-start` / `night-start`（含跨午夜与同值顺延 12 小时兜底），自动切换 `org.gnome.desktop.interface` 的 `color-scheme`。
  - 同一时段内保留用户手动配色，并在下次轮换时跟随当前实际配色。
  - 日间、夜间目录各自维护洗牌壁纸队列，支持 `.jpg` / `.jpeg` / `.png` / `.webp` / `.jxl`，一轮不重复、跨轮防连播、目录变化自动重排，按本地午夜对齐间隔写入 `picture-uri` / `picture-uri-dark`。
  - 内置 `migrateLegacyState`，首次启用时一次性导入 `~/.config/systemd/user/Auto-dark-mode/state/` 中的 `day.json`、`night.json` 与 `last-period`。
- Libadwaita 首选项界面（`prefs.js`）：实时展示 `status-text`，支持配置启停、时段、壁纸轮换间隔、日夜目录及「立即应用」「换一张」一次性操作。
- GSettings schema（`schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml`）与本地安装脚本（`install.sh`）。

## 相关文档

- 返回 [README.zh-CN.md](README.zh-CN.md)
- 查看当前已知限制与待办见 [docs/zh-CN/development.md](docs/zh-CN/development.md)
