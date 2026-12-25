[English](../settings.md) | 简体中文

# 配置项与内部状态参考

扩展的所有配置与运行状态均保存在 GSettings 中：

- **Schema ID**：`org.gnome.shell.extensions.auto-dark-mode`
- **dconf 路径**：`/org/gnome/shell/extensions/auto-dark-mode/`
- **Schema 定义文件**：`schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml`

全部 13 个键分为两类：7 个用户可改配置键，6 个内部状态/通信键。

## 用户可改配置键（7 个）

| 键名 | 类型 | 默认值 | 取值范围 / 格式 | 说明 | 改动如何生效 |
| --- | --- | --- | --- | --- | --- |
| `enabled` | `b` | `true` | `true` / `false` | 是否启用自动主题切换与定时壁纸轮换 | 被 `extension.js` 监听，改动后立刻调用 `engine.run()` 并刷新 `status-text` 与 Quick Settings 磁贴 |
| `day-start` | `s` | `'07:00'` | 严格 `HH:MM`（`00:00`–`23:59`） | 白天（浅色）时段开始时间 | 被 `extension.js` 监听，改动后立刻运行 `engine.run()`；若新计算出的 `period.key` 与 `last-period` 不同，立即切换配色（开启轮换时同步换壁纸） |
| `night-start` | `s` | `'22:00'` | 严格 `HH:MM`（`00:00`–`23:59`） | 夜间（深色）时段开始时间 | 同 `day-start`。若与 `day-start` 相同，引擎在内存中将 `nightStart` 顺延 12 小时，不修改配置值 |
| `rotate-wallpaper` | `b` | `true` | `true` / `false` | 是否随定时槽位与时段切换自动轮换壁纸 | 被 `extension.js` 监听，改动后立刻运行 `engine.run()`；设为 `false` 后仅停止自动轮换，手动「立即更换壁纸」仍可用 |
| `rotate-interval-minutes` | `i` | `30` | `5`–`1440` | 壁纸轮换间隔（分钟），自本地 `00:00` 对齐 | 被 `extension.js` 监听，改动后立刻运行 `engine.run()`；若按新间隔算出的槽号 `YYYY-MM-DD#<slot>` 与 `last-rotation` 不同且 `rotate-wallpaper=true`，立即换一张壁纸 |
| `day-dir` | `s` | `''` | 本机存在的目录绝对路径（或空字符串 `''`） | 日间（浅色）模式壁纸目录 | 被 `extension.js` 监听，改动后触发 `engine.run()`；为空时静默跳过日间换图；切到新目录后**不会**在同槽位内立即强制换图，需等到下一次轮换槽、时段切换或手动操作时重扫重排 |
| `night-dir` | `s` | `''` | 本机存在的目录绝对路径（或空字符串 `''`） | 夜间（深色）模式壁纸目录 | 同 `day-dir` |

### 使用说明

- **输入框提交方式**：首选项窗口中的 `day-start`、`night-start`、`day-dir`、`night-dir` 使用带确认按钮的 `Adw.EntryRow`。修改文本后必须按回车或点击行尾的应用图标才会写入 GSettings。
- **空目录默认行为**：`day-dir` 与 `night-dir` 默认为空字符串 `''`，未配置目录时扩展仅切换深浅色主题，不会扫描磁盘或刷告警日志。
- **首选项单向同步**：除「运行状态」外，首选项窗口中的开关、输入框与数字微调器不监听外部 GSettings 变更；通过 Quick Settings 或命令行改值后，已打开的首选项窗口不会自动更新显示。

## 内部状态键（6 个）

以下键由扩展内部维护，不建议手动编辑（仅在排查或强制重置状态时通过命令行操作）。

| 键名 | 类型 | 默认值 | 取值范围 / 格式 | 用途 | 改动如何生效 |
| --- | --- | --- | --- | --- | --- |
| `last-period` | `s` | `''` | `YYYY-MM-DD light` 或 `YYYY-MM-DD dark` | 记录上一次由扩展应用的计划时段，用于判断是否进入新时段 | **不被** `extension.js` 监听；在下次 15 秒 tick 或任意受监听键变更时由 `engine.run()` 读取 |
| `last-rotation` | `s` | `''` | `YYYY-MM-DD#<slot>` | 记录上一次成功选图时的轮换槽位 | **不被** `extension.js` 监听；下次 `engine.run()` 时读取比较 |
| `day-state` | `s` | `''` | JSON 字符串（见 [架构文档](architecture.md#壁纸扫描与洗牌队列)） | 保存日间目录文件快照、剩余洗牌队列、上一张文件名与更新时间 | **不被** `extension.js` 监听；下次日间选图或刷新状态时解析；清空后下次运行将重新洗牌 |
| `night-state` | `s` | `''` | JSON 字符串（同上） | 保存夜间目录洗牌队列状态 | 同 `day-state` |
| `action-request` | `s` | `''` | `sync:<timestamp>` 或 `rotate:<timestamp>` | 一次性指令通道，供首选项与 Quick Settings 通知运行中的扩展执行一次同步或换图 | **被** `extension.js` 监听；消费时立即重置为 `''`，随后执行对应 `forceSync` / `forceRotate`。扩展未启用时无人消费 |
| `status-text` | `s` | `''` | 可读中文状态字符串 | 供 Quick Settings 副标题与首选项「运行状态」展示 | 被 `AutoDarkToggle` 与 `prefs.js` 的状态行监听，写入后立刻刷新 UI；不被 `AutoDarkEngine` 监听 |

## 命令行读写示例

由于扩展的 schema 安装在用户扩展目录而不是系统全局目录，直接使用 `gsettings` 需通过 `--schemadir` 指定编译目录：

```bash
SCHEMA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/auto-dark-mode@zhoujinhan/schemas"
SCHEMA="org.gnome.shell.extensions.auto-dark-mode"

# 查看全部键的当前值
gsettings --schemadir "$SCHEMA_DIR" list-recursively "$SCHEMA"

# 修改白天/夜间开始时间
gsettings --schemadir "$SCHEMA_DIR" set "$SCHEMA" day-start "'06:30'"
gsettings --schemadir "$SCHEMA_DIR" set "$SCHEMA" night-start "'21:30'"

# 触发一次立即换图（仅在扩展启用时生效）
gsettings --schemadir "$SCHEMA_DIR" set "$SCHEMA" action-request "'rotate:$(date +%s)000'"

# 重置单个键到 schema 默认值
gsettings --schemadir "$SCHEMA_DIR" reset "$SCHEMA" rotate-interval-minutes
```

## 相关文档

- 内部键的详细格式与使用时机见 [architecture.md](architecture.md)。
- 旧状态迁移如何写入 `day-state`、`night-state`、`last-period` 见 [legacy-migration.md](legacy-migration.md)。
- 返回项目总览见 [README.zh-CN.md](../../README.zh-CN.md)。
