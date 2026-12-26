import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {parseHHMM} from './engine.js';

const LIVE_MODES = [
    {value: 'pinned', label: '按时段指定视频（动态优先，未指定自动回退静态）'},
    {value: 'mixed', label: '目录混播（日/夜目录中图片与视频一起随机轮播）'},
];

function notify(window, message) {
    try {
        window.add_toast(new Adw.Toast({title: message}));
    } catch (error) {
        console.warn(`[auto-dark-mode] could not show toast: ${error.message}`);
    }
}

function addSwitchRow(group, settings, key, title, subtitle, signalIds) {
    const row = new Adw.SwitchRow({
        title,
        subtitle: subtitle ?? null,
        active: settings.get_boolean(key),
    });
    let syncing = false;
    row.connect('notify::active', () => {
        if (syncing)
            return;
        if (settings.get_boolean(key) !== row.active)
            settings.set_boolean(key, row.active);
    });
    signalIds.push(settings.connect(`changed::${key}`, () => {
        syncing = true;
        row.active = settings.get_boolean(key);
        syncing = false;
    }));
    group.add(row);
    return row;
}

function addTimeRow(group, settings, key, title, window) {
    const row = new Adw.EntryRow({
        title,
        text: settings.get_string(key),
        show_apply_button: true,
    });
    row.connect('apply', () => {
        const text = row.text.trim();
        if (parseHHMM(text) === null) {
            notify(window, '时间格式应为 HH:MM，例如 07:00');
            row.text = settings.get_string(key);
            return;
        }
        settings.set_string(key, text);
        row.text = text;
    });
    group.add(row);
    return row;
}

function addDirectoryRow(group, settings, key, title, window) {
    const row = new Adw.EntryRow({
        title,
        text: settings.get_string(key),
        show_apply_button: true,
    });

    const chooseButton = new Gtk.Button({
        icon_name: 'folder-open-symbolic',
        valign: Gtk.Align.CENTER,
        tooltip_text: '选择文件夹',
    });
    chooseButton.add_css_class('flat');
    row.add_suffix(chooseButton);

    row.connect('apply', () => {
        const text = row.text.trim();
        if (!text || !GLib.file_test(text, GLib.FileTest.IS_DIR)) {
            notify(window, '这个目录不存在，或者不是文件夹');
            row.text = settings.get_string(key);
            return;
        }
        settings.set_string(key, text);
        row.text = text;
    });

    chooseButton.connect('clicked', () => {
        const dialog = new Gtk.FileDialog({title});

        const current = settings.get_string(key);
        if (current && GLib.file_test(current, GLib.FileTest.IS_DIR)) {
            try {
                dialog.set_initial_folder(Gio.File.new_for_path(current));
            } catch {
                // Keep the default location when the saved folder is unavailable.
            }
        }

        dialog.select_folder(window, null, (source, result) => {
            try {
                const file = source.select_folder_finish(result);
                const path = file?.get_path();
                if (path) {
                    row.text = path;
                    settings.set_string(key, path);
                }
            } catch (error) {
                if (!error.matches?.(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                    console.warn(`[auto-dark-mode] folder picker failed: ${error.message}`);
            }
        });
    });

    group.add(row);
    return row;
}

function defaultVideoFolder(currentPath) {
    if (currentPath) {
        const parent = GLib.path_get_dirname(currentPath);
        if (parent && GLib.file_test(parent, GLib.FileTest.IS_DIR))
            return parent;
    }

    const candidates = [
        GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-wallpaper-engine', 'backgrounds']),
        GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS),
        GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES),
    ];
    for (const dir of candidates) {
        if (dir && GLib.file_test(dir, GLib.FileTest.IS_DIR))
            return dir;
    }
    return null;
}

function addVideoRow(group, settings, key, title, window, signalIds) {
    const row = new Adw.ActionRow({title});

    const chooseButton = new Gtk.Button({
        icon_name: 'folder-open-symbolic',
        valign: Gtk.Align.CENTER,
        tooltip_text: '选择视频文件',
    });
    chooseButton.add_css_class('flat');

    const clearButton = new Gtk.Button({
        icon_name: 'edit-clear-symbolic',
        valign: Gtk.Align.CENTER,
        tooltip_text: '清除（回退到静态壁纸）',
    });
    clearButton.add_css_class('flat');

    row.add_suffix(chooseButton);
    row.add_suffix(clearButton);

    const syncRow = () => {
        const path = settings.get_string(key).trim();
        if (!path) {
            row.subtitle = '未设置（该时段使用静态壁纸轮换）';
            row.tooltip_text = '';
            clearButton.sensitive = false;
            return;
        }
        const exists = GLib.file_test(path, GLib.FileTest.IS_REGULAR);
        const basename = GLib.path_get_basename(path);
        row.subtitle = exists ? basename : `${basename}（文件不存在）`;
        row.tooltip_text = path;
        clearButton.sensitive = true;
    };

    syncRow();
    signalIds.push(settings.connect(`changed::${key}`, syncRow));

    clearButton.connect('clicked', () => {
        settings.set_string(key, '');
    });

    chooseButton.connect('clicked', () => {
        const dialog = new Gtk.FileDialog({title});

        const filter = new Gtk.FileFilter();
        filter.set_name('视频文件 (*.mp4, *.webm, *.mkv, *.mov)');
        for (const pattern of ['*.mp4', '*.MP4', '*.webm', '*.WEBM', '*.mkv', '*.MKV', '*.mov', '*.MOV'])
            filter.add_pattern(pattern);
        const filters = Gio.ListStore.new(Gtk.FileFilter);
        filters.append(filter);
        dialog.set_filters(filters);
        dialog.set_default_filter(filter);

        const initialDir = defaultVideoFolder(settings.get_string(key).trim());
        if (initialDir) {
            try {
                dialog.set_initial_folder(Gio.File.new_for_path(initialDir));
            } catch {
                // Ignore if initial folder cannot be set.
            }
        }

        dialog.open(window, null, (source, result) => {
            try {
                const file = source.open_finish(result);
                const path = file?.get_path();
                if (path) {
                    if (!GLib.file_test(path, GLib.FileTest.IS_REGULAR))
                        notify(window, '无法读取所选视频文件');
                    else
                        settings.set_string(key, path);
                }
            } catch (error) {
                if (!error.matches?.(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                    console.warn(`[auto-dark-mode] video picker failed: ${error.message}`);
            }
        });
    });

    group.add(row);
    return row;
}

function addActionRow(group, title, subtitle, buttonLabel, onActivate) {
    const row = new Adw.ActionRow({title, subtitle});
    const button = new Gtk.Button({
        label: buttonLabel,
        valign: Gtk.Align.CENTER,
    });
    row.add_suffix(button);
    button.connect('clicked', onActivate);
    group.add(row);
    return row;
}

export default class AutoDarkModePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const signalIds = [];

        window.set_default_size(640, 740);
        window.set_search_enabled(true);

        // Page 1: Theme schedule & static rotation
        const mainPage = new Adw.PreferencesPage({
            title: '自动深浅色',
            icon_name: 'preferences-desktop-theme-symbolic',
        });
        window.add(mainPage);

        const statusGroup = new Adw.PreferencesGroup({title: '当前状态'});
        const statusRow = new Adw.ActionRow({
            title: '运行状态',
            subtitle: settings.get_string('status-text') || '扩展启用后显示',
        });
        statusGroup.add(statusRow);
        mainPage.add(statusGroup);

        const scheduleGroup = new Adw.PreferencesGroup({
            title: '自动切换',
            description: '白天开始到夜间开始之间为浅色，其余时间为深色。时间格式 HH:MM，允许跨午夜。',
        });
        addSwitchRow(scheduleGroup, settings, 'enabled', '启用自动深浅色',
            '关闭后不再自动切换主题或定时轮换壁纸', signalIds);
        addTimeRow(scheduleGroup, settings, 'day-start', '白天开始时间', window);
        addTimeRow(scheduleGroup, settings, 'night-start', '夜间开始时间', window);
        mainPage.add(scheduleGroup);

        const wallpaperGroup = new Adw.PreferencesGroup({
            title: '壁纸轮换',
            description: '日间、夜间目录各自维护洗牌队列，一轮内不重复；目录混播开启时同时支持图片与视频。',
        });
        addSwitchRow(wallpaperGroup, settings, 'rotate-wallpaper', '自动轮换壁纸', null, signalIds);

        const intervalRow = new Adw.SpinRow({
            title: '轮换间隔（分钟）',
            subtitle: '从 00:00 起按间隔对齐触发',
            adjustment: new Gtk.Adjustment({
                lower: 5,
                upper: 1440,
                step_increment: 5,
                page_increment: 15,
            }),
        });
        intervalRow.value = settings.get_int('rotate-interval-minutes');
        intervalRow.connect('notify::value', () => {
            const value = Math.round(intervalRow.value);
            if (value !== settings.get_int('rotate-interval-minutes'))
                settings.set_int('rotate-interval-minutes', value);
        });
        wallpaperGroup.add(intervalRow);
        addDirectoryRow(wallpaperGroup, settings, 'day-dir', '日间壁纸目录', window);
        addDirectoryRow(wallpaperGroup, settings, 'night-dir', '夜间壁纸目录', window);
        mainPage.add(wallpaperGroup);

        const actionsGroup = new Adw.PreferencesGroup({
            title: '立即操作',
            description: '通过运行中的扩展执行一次；若扩展未启用则不会生效。',
        });
        addActionRow(actionsGroup, '立即应用当前时段',
            '把主题恢复为当前时段对应的配色，并同步壁纸', '立即应用',
            () => settings.set_string('action-request', `sync:${Date.now()}`));
        addActionRow(actionsGroup, '立即更换壁纸',
            '按当前配色轮换壁纸（指定动态壁纸模式下会更新底层兜底静态图）', '换一张',
            () => settings.set_string('action-request', `rotate:${Date.now()}`));
        mainPage.add(actionsGroup);

        // Page 2: Live video wallpaper
        const livePage = new Adw.PreferencesPage({
            title: '动态壁纸',
            icon_name: 'video-display-symbolic',
        });
        window.add(livePage);

        const hasMpv = Boolean(GLib.find_program_in_path('mpv'));
        const liveControlGroup = new Adw.PreferencesGroup({
            title: '动态壁纸控制',
            description: hasMpv
                ? '基于 mpv Wayland 硬解渲染，仅在播放视频时挂载窗口过滤器，绝不覆盖原生静态壁纸。'
                : '未检测到 mpv，请先安装 mpv 后再启用动态壁纸。',
        });
        addSwitchRow(liveControlGroup, settings, 'live-wallpaper-enabled', '启用动态壁纸',
            '关闭后立即停止 mpv 并卸载窗口钩子，无缝恢复静态壁纸', signalIds);

        const modeModel = Gtk.StringList.new(LIVE_MODES.map(m => m.label));
        const modeRow = new Adw.ComboRow({
            title: '播放策略',
            model: modeModel,
        });
        const syncModeRow = () => {
            const current = settings.get_string('live-wallpaper-mode');
            const index = Math.max(0, LIVE_MODES.findIndex(m => m.value === current));
            if (modeRow.selected !== index)
                modeRow.selected = index;
        };
        syncModeRow();
        modeRow.connect('notify::selected', () => {
            const chosen = LIVE_MODES[modeRow.selected]?.value ?? 'pinned';
            if (settings.get_string('live-wallpaper-mode') !== chosen)
                settings.set_string('live-wallpaper-mode', chosen);
        });
        signalIds.push(settings.connect('changed::live-wallpaper-mode', syncModeRow));
        liveControlGroup.add(modeRow);

        addSwitchRow(liveControlGroup, settings, 'live-pause-on-fullscreen', '全屏或最大化窗口时暂停',
            '桌面被窗口完全遮挡时停止 mpv 省电并露出底层静态壁纸', signalIds);
        addSwitchRow(liveControlGroup, settings, 'live-pause-on-battery', '使用电池时暂停',
            '脱离电源时自动停播动态壁纸，无缝显示当前时段静态壁纸', signalIds);
        livePage.add(liveControlGroup);

        const pinnedGroup = new Adw.PreferencesGroup({
            title: '时段动态壁纸',
            description: '仅在「按时段指定视频」策略下生效；任一时段留空时，该时段自动回退静态壁纸轮换。',
        });
        addVideoRow(pinnedGroup, settings, 'live-day-video', '日间动态壁纸', window, signalIds);
        addVideoRow(pinnedGroup, settings, 'live-night-video', '夜间动态壁纸', window, signalIds);
        const syncPinnedSensitivity = () => {
            pinnedGroup.sensitive = settings.get_string('live-wallpaper-mode') !== 'mixed';
        };
        syncPinnedSensitivity();
        signalIds.push(settings.connect('changed::live-wallpaper-mode', syncPinnedSensitivity));
        livePage.add(pinnedGroup);

        signalIds.push(settings.connect('changed::status-text', () => {
            statusRow.subtitle = settings.get_string('status-text') || '扩展启用后显示';
        }));

        window.connect('close-request', () => {
            for (const id of signalIds)
                settings.disconnect(id);
            signalIds.length = 0;
            return false;
        });
    }
}
