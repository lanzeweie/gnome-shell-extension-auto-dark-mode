[English](../architecture.md) | 简体中文

# 运行机制与架构

本文分两层说明扩展的工作方式：先看数据与控制流，再落到具体源码文件、类和函数。修改代码前，可按模块职责快速定位入口。

## 一、业务与数据流视角

### 核心主链路

```text
触发源（启用 / 15 秒 tick / 监听键变化 / action-request）
  │
  ▼
1. 启用判断（enabled / forceSync / forceRotate）
  │
  ▼
2. 时段判定：_timeBounds() → periodFor(now, dayStart, nightStart)
  │   输出 scheduled = { mode: 'light'|'dark', key: 'YYYY-MM-DD <mode>' }
  ▼
3. 配色与壁纸分支：
  ├─ 仅手动换图（forceRotate && !forceSync）：
  │    读取当前系统配色 → _rotateActive(active) → 成功则写入 last-rotation
  ├─ 强制同步或进入新时段（forceSync || last-period !== scheduled.key）：
  │    写 color-scheme → 写 last-period → 若 rotate-wallpaper=true 则 _rotateActive(scheduled.mode)
  └─ 仍在同一时段：
       沿用当前系统配色 active → 若 rotate-wallpaper=true 且轮换槽变化，则 _rotateActive(active)
  │
  ▼
4. 另一模式首次预热：若对侧模式 *-state 为空，调用一次 _rotateActive(other)
  │
  ▼
5. 状态写回：refreshStatus() → 更新 status-text → 驱动 Quick Settings 与首选项显示
```

### 三个关键设计取舍

1. **同一时段不覆盖手动改色**：只有 `last-period !== scheduled.key` 或 `forceSync: true` 时才会改写系统 `color-scheme`。在同一时段内，如果用户手动切到相反主题，扩展按当前实际主题继续定时轮换对应目录的壁纸，直到进入下一时段或用户点击「恢复自动配色」。
2. **轮换时间对齐午夜**：定时换图不按“上次换图后过 N 分钟”计时，而是将本地 `00:00` 起的分钟数按 `rotate-interval-minutes` 划分时间槽（`YYYY-MM-DD#<slot>`），槽号变化即触发一次换图。
3. **跨进程触发走 GSettings 通道**：首选项窗口运行在独立进程，无法直接调用扩展实例方法。界面按钮通过向 `action-request` 写入带时间戳的指令字符串通知运行中的扩展。

---

## 二、模块与关键函数

源码根目录共 4 个运行时模块，依赖关系为：`extension.js` → `engine.js`，`prefs.js` → `engine.js`（仅导入 `parseHHMM`）。

| 文件 | 运行环境 | 职责 |
| --- | --- | --- |
| `extension.js` | GNOME Shell 主进程 | 生命周期管理、Quick Settings 面板入口、15 秒定时器、GSettings 监听与指令消费 |
| `engine.js` | 被主进程与首选项复用 | 纯时间/队列算法（`parseHHMM`、`periodFor`、`rotationSlotFor`、`selectNextImage`）、旧状态迁移（`migrateLegacyState`）与调度引擎（`AutoDarkEngine`） |
| `prefs.js` | 独立首选项进程 | 基于 GTK4 / Libadwaita 的配置页与「立即操作」触发入口 |
| `schemas/org.gnome.shell.extensions.auto-dark-mode.gschema.xml` | 编译后由 GSettings 加载 | 13 个配置与状态键定义 |

### 1. `extension.js`

- **`AutoDarkToggle`（继承 `QuickSettings.QuickMenuToggle`）**
  - 标题为 `'自动深浅色'`，`toggleMode: false`，点击磁贴本身由 `clicked` 信号反转 `enabled` 键。
  - 下拉菜单头图标固定为 `'weather-clear-night-symbolic'`，包含 3 个动作项：
    - `'立即更换壁纸'` → `this._extension.requestAction('rotate')`
    - `'恢复自动配色'` → `this._extension.requestAction('sync')`
    - `'设置…'` → `this._extension.openPreferencesWindow()`（受 `Main.sessionMode.allowSettings` 控制显隐）
  - `_sync()` 监听自身的 `enabled`、`status-text` 及外部 `org.gnome.desktop.interface` 的 `color-scheme`：
    - `checked` 反映 `enabled`
    - `icon-name` 按系统配色切换 `'weather-clear-night-symbolic'` / `'weather-clear-symbolic'`
    - `subtitle` 取 `status-text`，为空时按 `enabled` 回退为 `'运行中'` 或 `'已暂停'`
- **`AutoDarkIndicator`（继承 `QuickSettings.SystemIndicator`）**
  - 仅挂载 `AutoDarkToggle` 到 `quickSettingsItems`，不在顶栏新增独立状态图标。
- **`AutoDarkModeExtension`（继承 `Extension`）**
  - `enable()` 顺序：
    1. `this.getSettings()` 加载扩展 schema。
    2. 调用 `migrateLegacyState(this._settings)`（规则见 [legacy-migration.md](legacy-migration.md)）。
    3. 实例化 `AutoDarkEngine`，向 `Main.panel.statusArea.quickSettings` 注册 `AutoDarkIndicator`。
    4. 监听 8 个设置键的 `changed::<key>` 信号：
       `enabled`、`day-start`、`night-start`、`day-dir`、`night-dir`、`rotate-wallpaper`、`rotate-interval-minutes`、`action-request`。
       （刻意不监听 `last-period`、`last-rotation`、`day-state`、`night-state`、`status-text`，避免引擎写回状态时触发重入。）
    5. 立即执行一次 `this._engine.run()`，并注册周期为 `TICK_SECONDS = 15` 秒的 `GLib.timeout_add_seconds` 定时器。
  - `disable()`：移除定时器、断开全部设置信号、销毁指示器、调用 `this._engine.dispose()` 并清空引用。
  - `requestAction(action)`：向 `action-request` 写入 `${action}:${Date.now()}`。
  - `_onSettingsChanged(key)`：
    - 当 `key === 'action-request'` 时，读取值；若为空直接返回；非空则**立刻重置为空字符串 `''`**，再根据前缀 `'sync'` / `'rotate'` 调用 `this._engine.run({forceSync: true})` 或 `this._engine.run({forceRotate: true})`。
    - 其余 7 个监听键变更时直接调用 `this._engine.run()`。

### 2. `engine.js`

#### 时间与时段算法

- **`parseHHMM(text)`**：用正则 `/^([01][0-9]|2[0-3]):([0-5][0-9])$/` 解析为自午夜起的分钟数（`0`–`1439`），非法返回 `null`（不接受如 `7:00` 这样的单位数小时）。
- **`AutoDarkEngine._timeBounds()`**：
  - 分别解析 `day-start`（非法时回退 `420`，即 `07:00`）与 `night-start`（非法时回退 `1320`，即 `22:00`）。
  - **相等边界处理**：若 `nightStart === dayStart`，在内存中将 `nightStart` 改为 `(dayStart + 12 * 60) % 1440`（顺延 12 小时），不修改 GSettings 存储值。
- **`periodFor(date, dayStart, nightStart)`**：
  - 将 `{start: dayStart, mode: 'light'}` 与 `{start: nightStart, mode: 'dark'}` 按 `start` 升序排列，取最后一个满足 `boundary.start <= 当前分钟数` 的边界。
  - **跨午夜处理**：若当前分钟数早于当天两个边界（`chosen === null`），则取排在最后的边界，并设 `dayOffset = -1`（日期回退一天）。
  - 返回 `{mode, key}`，其中 `key` 的字符串格式固定为：
    ```text
    YYYY-MM-DD light
    YYYY-MM-DD dark
    ```
  - 示例：默认 `07:00` / `22:00` 时，`2026-12-25 22:00` 到 `2026-12-26 06:59` 整段跨午夜期间的 `key` 均为 `2026-12-25 dark`。若设置 `day-start=22:00`、`night-start=06:00`，则 `2026-12-25 22:00` 到 `2026-12-26 05:59` 的 `key` 均为 `2026-12-25 light`。
- **`rotationSlotFor(date, intervalMinutes)`**：
  - 计算 `slot = Math.floor((hours * 60 + minutes) / intervalMinutes)`。
  - 返回字符串格式固定为：
    ```text
    YYYY-MM-DD#<slot>
    ```
  - 示例：间隔 30 分钟时，`00:00`–`00:29` 为 `2026-12-25#0`，`00:30`–`00:59` 为 `2026-12-25#1`。若 1440 不能被间隔整除，当天最后一个槽位在 `00:00` 自动归零重新计数。

#### 壁纸扫描与洗牌队列

- **`scanImages(directoryPath)` 与 `isUsableImage(file, info)`**：
  - 仅枚举目标目录的直接子项（不递归子目录），按字典序排序文件名。
  - 过滤条件：
    1. 文件名非空，不以 `.` 或 `~` 开头，不以 `~` 结尾。
    2. 小写扩展名属于 `IMAGE_EXTENSIONS`：`{.jpg, .jpeg, .png, .webp, .jxl}`。
    3. 小写文件名不以 `TEMP_SUFFIXES` 结尾（`.tmp`、`.temp`、`.part`、`.partial`、`.swp`、`.swo`、`.download`、`.crdownload`；注：在当前实现顺序下，该检查位于扩展名白名单之后，已被白名单提前拦截）。
    4. `info.get_file_type() === Gio.FileType.REGULAR` 且 `info.get_size() > 0`。
    5. 同步打开文件并读取 1 个字节确认可读且非空。
- **`selectNextImage(mode, directoryPath, stateJson, now)`**：
  - `directoryPath` 为空时直接返回 `null`（不读盘、不告警）；扫描失败或无可用图片时返回 `null`（写警告日志，不改动原队列状态）。
  - 队列维护满足三条不变量：
    1. **目录变化或队列失效即重排**：比对本次排序后的文件名列表 `current` 与旧状态中的 `files` 快照是否完全逐项一致，并校验 `queue` 无重复且全部属于 `current`；任一不满足则清空 `queue`。
    2. **一轮内不重复**：`queue` 为空时复制 `current` 执行 Fisher-Yates 原地洗牌（`shuffleInPlace`），每次调用仅从队头 `shift()` 取出一张，直到队空才进入下一轮。
    3. **跨轮防相邻重复**：重新洗牌后，若目录至少有 2 张图且新队列首位 `pool[0]` 等于上一轮最后一张 `previousLast`，则交换 `pool[0]` 与 `pool[1]`。
  - 写回 `day-state` 或 `night-state` 的 JSON 结构：
    ```json
    {
      "mode": "light",
      "directory": "/path/to/day-wallpapers",
      "files": ["01.jpg", "02.png", "03.webp"],
      "queue": ["03.webp", "01.jpg"],
      "last": "02.png",
      "updated_at": "2026-12-25T07:00:02+08:00"
    }
    ```
    其中 `files` 为排序后的全量可用文件名快照，`queue` 为本轮尚未展示的剩余文件名，`last` 为刚刚选中的文件名，`updated_at` 为带本地时区偏移的 ISO 8601 时间字符串。

#### 外部 GSettings 读写

`AutoDarkEngine` 在构造时打开两个外部 schema：

| 外部 Schema | 键名 | 读/写 | 映射与格式 |
| --- | --- | --- | --- |
| `org.gnome.desktop.interface` | `color-scheme` | 读、写 | 读：`=== 'prefer-dark'` 视为 `'dark'`，其余均视为 `'light'`。<br>写：`'dark'` 写 `'prefer-dark'`，`'light'` 写 `'default'`（不写 `'prefer-light'`）。 |
| `org.gnome.desktop.background` | `picture-uri` | 仅写 | 日间（`'light'`）壁纸，经 `Gio.File.new_for_path(path).get_uri()` 转为 `file://` URI。 |
| `org.gnome.desktop.background` | `picture-uri-dark` | 仅写 | 夜间（`'dark'`）壁纸，同样转为 `file://` URI。 |

#### `AutoDarkEngine.run` 与状态文本

- **`run({forceSync = false, forceRotate = false} = {})`**：
  - `enabled === false` 且 `forceSync`、`forceRotate` 均为 `false` 时，仅调用 `refreshStatus()` 后退出。
  - `rotate-interval-minutes` 在运行时用 `Math.max(5, value || 30)` 兜底。
  - `forceRotate && !forceSync` 分支不检查 `rotate-wallpaper` 开关，直接按 `_currentScheme()` 轮换壁纸；仅在换图成功时更新 `last-rotation`。
  - 主分支中，进入新时段或 `forceSync` 时仅在 `rotate-wallpaper === true` 时顺带换图；换图成功后写 `last-rotation`。
  - 预热逻辑：在主分支末尾，检查对侧模式（`other`）的 `day-state` / `night-state`；若为空字符串，则调用一次 `_rotateActive(other)`。该预热步骤**不检查 `rotate-wallpaper`**，目的是让另一套配色首次切换前已有可用壁纸。
- **`refreshStatus()` 与 `_buildStatus(active, scheduled)`**：
  - `enabled === false` 时固定生成 `'已暂停'`。
  - 否则拼接 `${scheduledLabel} · 当前${activeLabel}${suffix}`：
    - `scheduledLabel`：`'夜间时段'` 或 `'日间时段'`（来自 `periodFor`）
    - `activeLabel`：`'深色'` 或 `'浅色'`（来自 `_currentScheme()`）
    - `suffix`：通过 `queueRemaining()` 读取当前 `active` 模式对应 `*-state` 的 `queue.length`：
      - `> 0`：` · 本轮剩 ${remaining} 张`
      - `=== 0`：` · 本轮已轮完`
      - `null`（状态为空或非有效 JSON）：空字符串 `''`
  - 仅在生成结果与现存 `status-text` 不同时写回 GSettings。

### 3. `prefs.js`

- **`AutoDarkModePreferences.fillPreferencesWindow(window)`**：
  - 默认窗口尺寸 `600 × 720`，开启搜索（`window.set_search_enabled(true)`），构建单个 `Adw.PreferencesPage` 与 4 个 `Adw.PreferencesGroup`：
    1. **当前状态**：只读 `Adw.ActionRow`，监听 `changed::status-text` 实时刷新，在 `window` 的 `close-request` 中断开信号。
    2. **自动切换**：`addSwitchRow`（`enabled`）、`addTimeRow`（`day-start`、`night-start`）。时间输入框带应用按钮（`show_apply_button: true`），提交时用 `parseHHMM` 校验，非法则通过 `notify()` 弹 `Adw.Toast` 并还原原值。
    3. **壁纸轮换**：`addSwitchRow`（`rotate-wallpaper`）、`Adw.SpinRow`（`rotate-interval-minutes`，范围 `5`–`1440`，步进 `5`，翻页 `15`）、`addDirectoryRow`（`day-dir`、`night-dir`）。目录行支持手动输入（提交时以 `GLib.file_test(text, GLib.FileTest.IS_DIR)` 校验）和文件夹选择按钮（`Gtk.FileDialog`）。
    4. **立即操作**：`addActionRow` 写入 `sync:${Date.now()}` 或 `rotate:${Date.now()}` 到 `action-request`。

## 相关文档

- 所有配置与状态键定义见 [settings.md](settings.md)。
- 旧版 systemd 状态迁移逻辑见 [legacy-migration.md](legacy-migration.md)。
- 本地开发、已知限制与待办见 [development.md](development.md)。
- 常见问题与排查见 [troubleshooting.md](troubleshooting.md)。
- 返回 [README.zh-CN.md](../../README.zh-CN.md)。
