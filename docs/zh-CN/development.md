[English](../development.md) | 简体中文

# 开发、安装与维护

本文涵盖仓库目录结构、本地安装流程、重载与日志排查、工具链现状、已知限制与后续计划。

## 仓库目录结构

```text
gnome-shell-extension-auto-dark-mode/
├── metadata.json                                               # 扩展元数据与 GNOME 版本声明
├── extension.js                                                # Shell 侧入口、Quick Settings 与定时触发
├── engine.js                                                   # 时段判定、壁纸队列、GSettings 调度与旧状态迁移
├── prefs.js                                                    # GTK4 / Adwaita 首选项窗口
├── install.sh                                                  # 本地安装与 schema 编译脚本
├── LICENSE                                                     # GPL-2.0-or-later 许可证全文
├── schemas/
│   └── org.gnome.shell.extensions.auto-dark-mode.gschema.xml   # GSettings schema 定义
└── docs/                                                       # 中英双文文档
```

## `install.sh` 做了什么

`install.sh` 使用 `set -euo pipefail`，执行以下操作：

1. 定位脚本所在源码目录，目标目录固定为 `${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/auto-dark-mode@zhoujinhan`。
2. 创建目标目录及 `schemas/` 子目录。
3. 以权限 `644` 复制 `metadata.json`、`extension.js`、`prefs.js`、`engine.js` 到目标目录。
4. 以权限 `644` 复制 `schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml` 到目标 `schemas/` 目录。
5. 对目标 `schemas/` 运行 `glib-compile-schemas`，生成 `gschemas.compiled`。
6. 输出安装路径。

`install.sh` **不会**自动启用/禁用扩展、重载 GNOME Shell、清理目标目录遗留文件，也不提供卸载选项。

## 扩展常用管理命令

```bash
# 查看扩展状态与元数据
gnome-extensions info auto-dark-mode@zhoujinhan

# 列出已安装扩展
gnome-extensions list --user

# 启用 / 禁用扩展
gnome-extensions enable auto-dark-mode@zhoujinhan
gnome-extensions disable auto-dark-mode@zhoujinhan

# 打开首选项窗口
gnome-extensions prefs auto-dark-mode@zhoujinhan
```

## 修改代码或 schema 后如何重载

1. **重新同步文件与编译 schema**：无论改动 JS 还是 XML，先在仓库根目录运行 `./install.sh`。
2. **让 GNOME Shell 加载新代码**：
   - 修改 `prefs.js`：通常关闭并重新打开首选项窗口即可加载新代码（待运行时验证）。
   - 修改 `extension.js`、`engine.js`、`metadata.json` 或 `gschema.xml`：仅执行 `gnome-extensions disable` 再 `enable` 无法清除 GNOME Shell 主进程中的 ESM 模块缓存，需要重载 GNOME Shell 会话：
     - **Wayland 会话**：注销并重新登录。
     - **X11 会话**：按 `Alt+F2`，输入 `r` 后回车（待运行时验证）。
     - **嵌套调试会话**：开发阶段可使用独立嵌套 Shell 进程测试，如 `dbus-run-session -- gnome-shell --devkit` 或 `--nested`（具体参数随 GNOME 51 发行版构建选项而异，待运行时验证）。

## 查看运行日志

扩展的所有 `console.log` 和 `console.warn` 输出统一带有前缀 `[auto-dark-mode]`：

- 换壁纸：`[auto-dark-mode] <mode> wallpaper -> <filename>`
- 时段切换：`[auto-dark-mode] period <key> -> <mode> theme[ + wallpaper]`
- 扫描/空目录告警：`[auto-dark-mode] cannot scan ...`、`[auto-dark-mode] error while scanning ...`、`[auto-dark-mode] skip <mode>: no readable images in ...`
- 首选项告警：`[auto-dark-mode] could not show toast: ...`、`[auto-dark-mode] folder picker failed: ...`

在终端实时过滤日志（不同发行版 systemd unit 名称可能不同，以下两条按实际环境选用，待运行时验证）：

```bash
# 常见 systemd 用户会话下的 Wayland Shell
journalctl --user -u org.gnome.Shell@wayland.service -f | grep --line-buffered '\[auto-dark-mode\]'

# 或按进程路径过滤（兼容 X11 / 其他 unit 命名）
journalctl /usr/bin/gnome-shell -f | grep --line-buffered '\[auto-dark-mode\]'
```

## 当前工具链现状

仓库目前不依赖外部构建系统、Linter 或 CI（无 `Makefile`、`meson.build`、ESLint 配置或自动化测试流水线）。打包直接使用 `gnome-extensions pack`（见 [publishing.md](publishing.md)）。`engine.js` 中导出的纯函数（`parseHHMM`、`periodFor`、`rotationSlotFor`、`queueRemaining`、`selectNextImage`）可直接用 `gjs -m` 单独测试。

## 已知限制

1. **文案硬编码中文，暂未做国际化**：`metadata.json`、`extension.js`、`prefs.js`、`engine.js` 中的用户可见文本均为中文硬编码，尚未接入 `gettext` / `gettext-domain`。
2. **仅声明 GNOME Shell 51**：`metadata.json` 目前只列出 `"shell-version": ["51"]`。
3. **Shell 主线程同步遍历与读盘**：`scanImages()` 与 `isUsableImage()` 在 GNOME Shell 主线程同步枚举目录，并对候选图片同步读取 1 字节（`file.read(null)` + `read_bytes(1, null)` + `close(null)`）。图片数量多或目录位于网盘/FUSE 挂载点时，换图瞬间可能短暂卡顿桌面界面。
4. **手动改色后 `status-text` 最多延迟 15 秒刷新**：`AutoDarkToggle` 监听了 `org.gnome.desktop.interface` 的 `color-scheme` 立即切图标，但 `AutoDarkEngine` 仅在下一次 15 秒 tick 时更新 `status-text`。
5. **`rotate-wallpaper = false` 时的两处边界**：
   - 首选项「立即应用当前时段」调用 `AutoDarkEngine.run({forceSync: true})`，关闭自动轮换时只改主题、不换壁纸。
   - `run()` 末尾的对侧模式首次预热（`if (!this._settings.get_string(otherStateKey)) this._rotateActive(other)`）未判断 `rotate-wallpaper`；若对侧目录已配置且状态为空，仍会执行一次选图。
6. **「已暂停」（`enabled = false`）与扩展禁用的差异**：扩展启用但关闭 `enabled` 时，「立即操作」仍可执行；扩展本身被禁用时点击无效，且 `action-request` 会残留一条未消费的字符串。
7. **修改目录路径不会立即换图**：修改 `day-dir` 或 `night-dir` 会等到下个轮换槽、时段变化或手动操作时生效；`selectNextImage` 比对排序后的文件名快照 `files`，未校验 `old.directory === directoryPath`。
8. **首选项控件单向绑定**：除 `statusRow` 外，窗口打开期间外部修改 GSettings 不会实时刷新其他控件。
9. **`isUsableImage` 中 `TEMP_SUFFIXES` 判定不可达**：扩展名白名单 `IMAGE_EXTENSIONS.has(extension)` 在前，`.tmp` / `.part` 等文件已被白名单提前筛掉。
10. **旧 systemd 迁移不检查旧定时器是否运行**：`migrateLegacyState()` 仅导入状态文件，不会检测或停用旧 systemd unit。

## 后续计划

- 接入 `gettext` 国际化（英文原串 + `zh_CN` 翻译）。
- 将 `scanImages` / `isUsableImage` 改造为异步 GIO I/O，避免慢速挂载点阻塞 Shell 主线程。
- 按需验证并扩展 `shell-version` 覆盖范围。
- 统一 `rotate-wallpaper = false` 下 `forceSync` 与对侧模式预热的语义。
- 为 `engine.js` 补齐轻量级 GJS 单元测试。

## 相关文档

- 打包与上架 EGO 见 [publishing.md](publishing.md)
- 运行机制见 [architecture.md](architecture.md)
- 排查指南见 [troubleshooting.md](troubleshooting.md)
- 返回 [README.zh-CN.md](../../README.zh-CN.md)
