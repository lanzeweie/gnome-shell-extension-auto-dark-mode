[English](../legacy-migration.md) | 简体中文

# 旧版 systemd 定时器状态迁移

本扩展早期通过 systemd 用户定时器运行（对应 `~/.config/systemd/user/auto-day-night.{service,timer}` 及其状态目录）。为了在切换到 GNOME Shell 扩展后延续原有的洗牌队列与时段记录、避免立刻重排壁纸，`engine.js` 内置了一段一次性迁移逻辑 `migrateLegacyState(settings)`。

## 迁移来源目录

源码中硬编码的来源目录为：

```text
~/.config/systemd/user/Auto-dark-mode/state/
```

（由 `GLib.build_filenamev([GLib.get_home_dir(), '.config', 'systemd', 'user', 'Auto-dark-mode', 'state'])` 拼接，注意 `Auto-dark-mode` 的大小写与连字符。）

## 迁移内容与校验规则

`migrateLegacyState` 只尝试读取以下 3 个文件，其余文件一律忽略：

| 来源文件 | 目标 GSettings 键 | 写入前校验条件 |
| --- | --- | --- |
| `day.json` | `day-state` | 文件可读、`JSON.parse` 结果为非空对象，且 `Array.isArray(parsed.files)` 为 `true`；通过后按原文写入 |
| `night.json` | `night-state` | 同 `day.json` |
| `last-period` | `last-period` | 文件可读且 `trim()` 后非空字符串；通过后写入去除首尾空白后的字符串 |

任一文件不存在、不可读或 JSON 解析失败时，迁移函数静默跳过该项；后续引擎首次运行会为缺失项新建洗牌队列或重新记录时段。

### 不会迁移的内容

以下项目不在迁移范围内，需要手动在首选项中重新核对或清理：

- 定时与路径配置：`day-start`、`night-start`、`day-dir`、`night-dir`、`rotate-interval-minutes` 等。
- 上次轮换槽位：`last-rotation`。
- 旧 systemd 单元文件：扩展**不会**停用、禁用或删除 `~/.config/systemd/user/auto-day-night.{service,timer}` 及状态目录。

## 触发时机与幂等条件

- **调用位置**：`AutoDarkModeExtension.enable()` 阶段，在 `new AutoDarkEngine(this._settings)` 和首次 `this._engine.run()` 之前执行。
- **仅执行一次的守卫条件**：只有当 GSettings 中 `day-state`、`night-state`、`last-period` **全部为空字符串**时才尝试读取旧目录；只要其中任意一个键已有值，函数立即返回 `false`。

## 切换完成后的收尾步骤

1. **停用旧 systemd 定时器（必须）**：旧定时器若继续运行，会与扩展同时读写 `color-scheme` 和 `picture-uri*`，导致主题与壁纸互相覆盖。请确认并停用旧 timer（具体单元名按本机实际文件名调整，待运行时验证）：
   ```bash
   systemctl --user disable --now auto-day-night.timer
   ```
2. **核对目录与时间配置**：打开 `gnome-extensions prefs auto-dark-mode@zhoujinhan`，确认日间/夜间目录与时段设置和旧方案一致。
3. **验证迁移结果**：使用 [settings.md](settings.md#命令行读写示例) 中的 `gsettings list-recursively` 命令检查 `day-state`、`night-state`、`last-period` 是否已填充。
4. **如需重新触发迁移**：先停用扩展，清空上述三个键，再重新启用扩展：
   ```bash
   SCHEMA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/auto-dark-mode@zhoujinhan/schemas"
   SCHEMA="org.gnome.shell.extensions.auto-dark-mode"

   gnome-extensions disable auto-dark-mode@zhoujinhan
   gsettings --schemadir "$SCHEMA_DIR" reset "$SCHEMA" day-state
   gsettings --schemadir "$SCHEMA_DIR" reset "$SCHEMA" night-state
   gsettings --schemadir "$SCHEMA_DIR" reset "$SCHEMA" last-period
   gnome-extensions enable auto-dark-mode@zhoujinhan
   ```

确认扩展运行稳定后，可按需手动备份或清理 `~/.config/systemd/user/Auto-dark-mode/state/` 及旧 unit 文件。

## 相关文档

- 运行时初始化顺序见 [architecture.md](architecture.md)
- 目标键定义见 [settings.md](settings.md)
- 迁移相关排查见 [troubleshooting.md](troubleshooting.md)
- 返回 [README.zh-CN.md](../../README.zh-CN.md)
