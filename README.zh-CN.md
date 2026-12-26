[English](README.md) | 简体中文

# 自动深浅色（Auto Dark Mode）

按自定义时段自动切换 GNOME 浅色/深色主题，并在日间与夜间两个壁纸目录之间分别洗牌轮换的 GNOME Shell 扩展。

- 扩展 UUID：`auto-dark-mode@zhoujinhan`
- GSettings Schema：`org.gnome.shell.extensions.auto-dark-mode`
- 当前版本：`2.0.0`（见 `metadata.json` 的 `version-name`）

## 主要功能

- **按时段切换深浅色**：在 `day-start` 到 `night-start` 之间切换为浅色（`default`），其余时段切换为深色（`prefer-dark`），支持跨午夜配置。
- **尊重时段内手动改色**：同一时段内手动切换系统配色后，扩展不会在下一次 15 秒轮询时强行覆盖；可在菜单中点击「恢复自动配色」回到计划配色。
- **日夜独立洗牌壁纸**：分别为日间、夜间目录维护洗牌队列，一轮内不重复，跨轮尽量不连播同一张；目录内文件列表变化时自动重排。
- **内置 Wayland 动态视频壁纸**：基于 `mpv` + `Clutter.Clone` 原生渲染 `.mp4` / `.webm` / `.mkv` / `.mov` 动态壁纸，绝不覆盖静态 `picture-uri` / `picture-uri-dark` 兜底壁纸；支持**按时段指定视频**（留空时段自动回退静态轮播）与**目录混播**（图片与视频统一洗牌），懒加载窗口过滤器并采用事件驱动的全屏/最大化与电池自动暂停。
- **快捷设置与首选项界面**：在 Quick Settings 面板提供总开关、动态壁纸快捷开关、即时换图与恢复配色入口，并提供双标签页 Adwaita 图形配置窗口。
- **旧版状态一次性迁移**：首次启用时自动导入旧 systemd 用户定时器留下的洗牌队列与时段状态（详见 [docs/zh-CN/legacy-migration.md](docs/zh-CN/legacy-migration.md)）。

## 适用环境

- **GNOME Shell 版本**：`metadata.json` 仅声明支持 GNOME Shell `51`（`"shell-version": ["51"]`）。
- **动态壁纸可选依赖**：`mpv`（需在 Wayland 会话下运行；未安装或关闭动态壁纸时，扩展纯静态运行，不启动外部进程也不挂载窗口钩子）。
- **界面语言**：所有界面文案与状态提示均为中文硬编码，暂不支持多语言 / gettext。
- **安装工具依赖**：运行 `install.sh` 需要 `bash`、`install` 和 `glib-compile-schemas`（GLib 工具包）。
- **壁纸目录**：`day-dir` 与 `night-dir` 默认为空字符串 `''`，在首选项中设置目录前会安全跳过壁纸轮换，仅切换深浅色主题。

## 安装、更新与卸载

以下命令假设你在扩展源码仓库根目录执行。

### 安装

```bash
./install.sh
```

`install.sh` 会把扩展文件与 schema 复制到 `${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/auto-dark-mode@zhoujinhan`，并执行 `glib-compile-schemas` 编译 schema。脚本不会自动启用扩展，也不会重载 GNOME Shell。

安装完成后重载 GNOME Shell 会话（Wayland 需注销并重新登录；X11 可按 `Alt+F2` 输入 `r` 回车，待运行时验证），再启用扩展：

```bash
gnome-extensions enable auto-dark-mode@zhoujinhan
```

### 更新

在源码目录重新运行 `./install.sh`，然后重载 GNOME Shell 会话使新代码与新编译的 schema 生效。

### 卸载

先停用扩展，再删除安装目录：

```bash
gnome-extensions disable auto-dark-mode@zhoujinhan
rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/auto-dark-mode@zhoujinhan"
```

如需一并清除保存在 dconf 中的用户配置与内部队列状态，可执行：

```bash
dconf reset -f /org/gnome/shell/extensions/auto-dark-mode/
```

## 设置项速查

下表列出 13 个用户可改项（另含 6 个内部状态键，完整定义见 `schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml`）。

| 键名 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `b` | `true` | 是否启用自动切换与定时轮换 |
| `day-start` | `s` | `'07:00'` | 白天（浅色）开始时间，格式 `HH:MM` |
| `night-start` | `s` | `'22:00'` | 夜间（深色）开始时间，格式 `HH:MM` |
| `rotate-wallpaper` | `b` | `true` | 是否自动轮换壁纸 |
| `rotate-interval-minutes` | `i` | `30` | 壁纸轮换间隔（分钟），范围 `5`–`1440`，自 `00:00` 对齐 |
| `day-dir` | `s` | `''` | 日间壁纸目录（留空则跳过日间换图） |
| `night-dir` | `s` | `''` | 夜间壁纸目录（留空则跳过夜间换图） |
| `live-wallpaper-enabled` | `b` | `false` | 是否启用内置 Wayland `mpv` 动态视频壁纸 |
| `live-wallpaper-mode` | `s` | `'pinned'` | 播放策略：`'pinned'`（按时段指定视频，留空回退静态）或 `'mixed'`（日/夜目录图片与视频混播） |
| `live-day-video` | `s` | `''` | `pinned` 模式下的日间视频文件路径（留空则日间走静态轮换） |
| `live-night-video` | `s` | `''` | `pinned` 模式下的夜间视频文件路径（留空则夜间走静态轮换） |
| `live-pause-on-fullscreen` | `b` | `true` | 全屏或最大化窗口遮挡桌面时自动暂停动态壁纸 |
| `live-pause-on-battery` | `b` | `true` | 使用电池供电时自动暂停动态壁纸 |

可通过命令行打开图形配置窗口：

```bash
gnome-extensions prefs auto-dark-mode@zhoujinhan
```

## 状态文案含义

Quick Settings 磁贴副标题与首选项「运行状态」读取内部键 `status-text`，由 `AutoDarkEngine._buildStatus` 生成：

| 文案示例 | 含义 |
| --- | --- |
| `日间时段 · 当前浅色 · 本轮剩 12 张` | 处于计划日间时段，当前系统为浅色，日间队列中还有 12 张未播图片 |
| `日间时段 · 当前深色 · 本轮剩 5 张` | 处于计划日间时段，但系统被手动切为深色；剩余数量对应当前深色队列 |
| `夜间时段 · 当前深色 · 本轮已轮完` | 当前模式本轮队列已抽空，下一次轮换时重新洗牌 |
| `日间时段 · 当前浅色` | 当前模式尚无有效队列状态（例如尚未轮换或目录无可用图片） |
| `日间时段 · 浅色 · 动态壁纸播放中` | 处于计划日间时段、当前浅色，正在播放动态视频壁纸 |
| `夜间时段 · 深色 · 动态暂停（电池）` | 动态壁纸因电池供电自动暂停（被窗口遮挡时显示 `全屏/最大化`） |
| `已暂停` | 扩展已启用，但 `enabled` 开关处于关闭状态 |
| `运行中` / `扩展启用后显示` | `status-text` 为空时的兜底显示（分别见于 Quick Settings 与首选项） |

## 文档索引

- [运行机制与架构（docs/zh-CN/architecture.md）](docs/zh-CN/architecture.md)：业务数据流、模块职责、队列不变量与边界行为。
- [配置项参考（docs/zh-CN/settings.md）](docs/zh-CN/settings.md)：全部 13 个 GSettings 键的类型、范围、默认值与生效时机。
- [开发、安装与维护（docs/zh-CN/development.md）](docs/zh-CN/development.md)：本地部署、日志查看、已知限制与后续计划。
- [打包与上架指南（docs/zh-CN/publishing.md）](docs/zh-CN/publishing.md)：打包 EGO 发布 zip 与上传更新步骤。
- [常见问题与排查（docs/zh-CN/troubleshooting.md）](docs/zh-CN/troubleshooting.md)：壁纸不生效、图片筛选规则、立即操作无响应等排查步骤。
- [旧版 systemd 状态迁移（docs/zh-CN/legacy-migration.md）](docs/zh-CN/legacy-migration.md)：从旧用户定时器迁移队列与时段的规则及收尾步骤。
- [变更日志（CHANGELOG.zh-CN.md）](CHANGELOG.zh-CN.md)：版本变更记录。

## 许可证

本项目基于 [GNU General Public License v2.0 or later（GPL-2.0-or-later）](LICENSE) 开源。
