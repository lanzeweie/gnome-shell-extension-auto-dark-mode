[English](../troubleshooting.md) | 简体中文

# 常见问题与排查

本文所有排查结论均对照当前源码行为整理。排查时建议同时打开日志监控（命令见 [development.md](development.md#查看运行日志)），搜索 `[auto-dark-mode]` 前缀。

## 1. 扩展安装后无法启用或提示不兼容

- **先确认是否执行过 `./install.sh`**：直接复制源码而不运行 `glib-compile-schemas` 会导致找不到编译后的 `gschemas.compiled`。
- **检查 GNOME Shell 版本**：`metadata.json` 中 `shell-version` 仅包含 `"51"`。执行 `gnome-shell --version` 核对；版本不是 51 时，GNOME Shell 默认会拒绝加载（除非关闭系统扩展版本校验，不建议长期关闭）。
- **确认已重载会话**：安装或更新后，Wayland 会话需注销重新登录才能识别新增或修改的扩展文件。

## 2. 首次启用后只切换了深浅色，壁纸没有任何变化

`day-dir` 与 `night-dir` 默认值为空字符串 `''`，未设置目录时扩展会静默跳过壁纸轮换。

- 打开首选项将「日间壁纸目录」和「夜间壁纸目录」设为本机有效路径，**点击行尾的应用图标（或按回车）**确认，或通过文件夹图标选择目录。
- 若已设置路径但仍不换图，查看日志是否出现 `[auto-dark-mode] cannot scan <目录>` 或 `[auto-dark-mode] skip <mode>: no readable images in <目录>`。
- 改完目录后，若仍在同一轮换槽位内不会立刻换图，请点击一次「换一张」或「立即更换壁纸」。

## 3. 目录里有图片，但部分或全部没有被轮换到

`engine.js` 的 `scanImages()` 与 `isUsableImage()` 按以下全部条件筛选图片，任一条不满足都会被静默跳过：

1. **只扫当前目录第一层**：不递归扫描子文件夹。
2. **文件名过滤**：跳过以 `.` 开头（隐藏文件）、以 `~` 开头或以 `~` 结尾的备份文件。
3. **扩展名白名单（不区分大小写）**：只接受 `.jpg`、`.jpeg`、`.png`、`.webp`、`.jxl`。其他格式（如 `.bmp`、`.gif`、`.avif`、`.heic`、`.svg`）会被忽略。
4. **常规文件且非空**：必须为 `Gio.FileType.REGULAR` 且文件大小 `> 0`。
5. **首字节可读**：扩展会打开文件读取第 1 个字节；权限不足、网盘占位文件离线不可读或 I/O 报错时会被跳过。

目录内无任何通过校验的图片时，日志会记录 `[auto-dark-mode] skip <mode>: no readable images in <目录>`，原有壁纸与队列状态保持不变。

## 4. 首选项里点「立即应用」或「换一张」没有反应

按以下顺序检查：

1. **扩展本身被禁用**：首选项按钮只负责向 `action-request` 写入指令字符串，必须由运行中的 `extension.js` 消费。运行 `gnome-extensions info auto-dark-mode@zhoujinhan` 确认扩展处于启用状态。
2. **关闭了「自动轮换壁纸」后点击「立即应用」**：`AutoDarkEngine.run({forceSync: true})` 会恢复当前时段配色，但只有 `rotate-wallpaper` 为 `true` 时才会顺带更换壁纸。若仅需手动换图，请点「换一张」（该按钮不受 `rotate-wallpaper` 限制）。
3. **目录无效或无可用图片**：点击「换一张」时若目标目录无可读图片，不会报错弹窗，仅向日志写入警告。

补充：如果扩展处于启用状态，但仅在界面里关闭了「启用自动深浅色」（`enabled = false`，显示「已暂停」），点击「立即应用」和「换一张」**仍然会执行一次**。

## 5. 修改了时间或目录后没有保存或没有生效

- **输入框未提交**：首选项中的「白天开始时间」「夜间开始时间」「日间壁纸目录」「夜间壁纸目录」均启用了应用按钮，输入完后必须按回车或点右侧确认图标；格式不合法或目录不存在时会弹 Toast 提示并恢复原值。
- **时间格式必须两位补零**：`parseHHMM()` 只接受 `00:00`–`23:59`（例如必须写 `07:00`，写 `7:00` 会被拒绝）。
- **白天与夜间开始时间填成了一样**：首选项不会拦截二者相等，但引擎的 `_timeBounds()` 会在运行时自动把 `nightStart` 顺延 12 小时，因此实际切换时间与界面所填数值会相差 12 小时。
- **首选项窗口显示与 Quick Settings 不一致**：除「运行状态」外，首选项控件未监听外部 GSettings 变更；通过快捷菜单或 `gsettings` 改值后，重新打开首选项窗口即可看到最新值。

## 6. 手动切换了系统浅色/深色后，为什么没有立刻切回去或状态文案没变？

- **不立刻切回是预期行为**：扩展只在 `last-period` 与当前计划时段不一致时改写 `color-scheme`。在同一时段内，它保留用户的手动配色，并按当前实际配色继续轮换对应目录壁纸。要立刻恢复计划配色，请点击 Quick Settings 菜单中的「恢复自动配色」或首选项中的「立即应用」。
- **状态文案延迟属于当前实现行为**：手动改色后 Quick Settings 磁贴图标会立刻变化，但 `status-text` 仅在 `AutoDarkEngine.refreshStatus()` 运行时更新，最多延迟 15 秒（下一次 `TICK_SECONDS` 轮询）。

## 7. 状态文案里的「本轮剩 N 张」「本轮已轮完」怎么来的？

`AutoDarkEngine._buildStatus()` 读取**当前实际配色**（`color-scheme`）对应的队列状态键（浅色读 `day-state`，深色读 `night-state`），并由 `queueRemaining()` 返回 JSON 中 `queue` 数组的长度：

- `本轮剩 N 张`：`queue.length === N`（`N > 0`），表示本轮洗牌队列中还有 `N` 张尚未轮到。
- `本轮已轮完`：`queue.length === 0`，表示本轮所有图片都已展示过一次；下一次触发换图时会自动重新洗牌（且在图片数 `>= 2` 时避免连续两次抽到同一张）。
- 没有该后缀：`*-state` 为空或不是合法 JSON（例如刚安装且尚未成功选出过该模式的壁纸）。

## 8. 换壁纸时桌面偶发短暂卡顿

`scanImages()` 和 `isUsableImage()` 在 GNOME Shell 主线程中同步枚举目录并逐个读取 1 字节。若壁纸目录包含大量文件，或位于 OneDrive / rclone / SMB 等 FUSE 或网络挂载路径下，可能造成短暂阻塞。临时缓解办法是将壁纸目录移至本地磁盘并控制单目录文件数量。

## 9. 旧版 systemd 定时器状态没有迁移，或主题反复被改回去

- 迁移仅在 `day-state`、`night-state`、`last-period` 三个键全部为空时执行一次，且只读取 `~/.config/systemd/user/Auto-dark-mode/state/`。
- 扩展不会停用旧 systemd timer；如果主题或壁纸被莫名改回，请检查旧定时器是否仍在运行。
- 完整条件与处理步骤见 [legacy-migration.md](legacy-migration.md)。

## 相关文档

- 配置键定义见 [settings.md](settings.md)
- 机制细节见 [architecture.md](architecture.md)
- 已知限制见 [development.md](development.md#已知限制)
- 返回 [README.zh-CN.md](../../README.zh-CN.md)
