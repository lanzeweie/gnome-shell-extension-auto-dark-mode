import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {parseHHMM} from './engine.js';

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

        window.set_default_size(620, 760);
        window.set_search_enabled(true);

        const page = new Adw.PreferencesPage({
            title: '自动深浅色',
            icon_name: 'preferences-desktop-theme-symbolic',
        });
        window.add(page);

        // Status
        const statusGroup = new Adw.PreferencesGroup({title: '当前状态'});
        const statusRow = new Adw.ActionRow({
            title: '运行状态',
            subtitle: settings.get_string('status-text') || '扩展启用后显示',
        });
        statusGroup.add(statusRow);
        page.add(statusGroup);

        // Automatic theme switching
        const scheduleGroup = new Adw.PreferencesGroup({
            title: '自动切换',
            description: '白天开始到夜间开始之间为浅色，其余时间为深色。时间格式 HH:MM，允许跨午夜。',
        });
        addSwitchRow(scheduleGroup, settings, 'enabled', '启用自动深浅色',
            '关闭后不再自动切换主题或定时轮换壁纸', signalIds);
        addTimeRow(scheduleGroup, settings, 'day-start', '白天开始时间', window);
        addTimeRow(scheduleGroup, settings, 'night-start', '夜间开始时间', window);
        page.add(scheduleGroup);

        // Unified wallpaper directories (images + videos)
        const wallpaperGroup = new Adw.PreferencesGroup({
            title: '日夜壁纸目录',
            description: '日间与夜间目录作为唯一壁纸源，同时支持静态图片与视频（.mp4/.webm/.mkv/.mov）：只放视频即动态单播/轮播，图和视频混放即自动混播。',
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
        page.add(wallpaperGroup);

        // Live video playback options
        const hasMpv = Boolean(GLib.find_program_in_path('mpv'));
        const liveGroup = new Adw.PreferencesGroup({
            title: '动态壁纸',
            description: hasMpv
                ? '目录轮换到视频时通过 mpv Wayland 硬解渲染，仅在播放视频时挂载窗口过滤器，绝不覆盖原生静态壁纸。'
                : '未检测到 mpv，请先安装 mpv 后再播放目录中的视频壁纸。',
        });
        addSwitchRow(liveGroup, settings, 'live-wallpaper-enabled', '启用动态壁纸',
            '关闭后跳过目录中的视频文件，立即停止 mpv 并卸载窗口钩子', signalIds);
        addSwitchRow(liveGroup, settings, 'live-pause-on-fullscreen', '全屏或最大化窗口时暂停',
            '桌面被窗口完全遮挡时停止 mpv 省电并露出底层静态壁纸', signalIds);
        addSwitchRow(liveGroup, settings, 'live-pause-on-battery', '使用电池时暂停',
            '脱离电源时自动停播动态壁纸，无缝显示底层静态壁纸', signalIds);
        page.add(liveGroup);

        // One-shot actions
        const actionsGroup = new Adw.PreferencesGroup({
            title: '立即操作',
            description: '通过运行中的扩展执行一次；若扩展未启用则不会生效。',
        });
        addActionRow(actionsGroup, '立即应用当前时段',
            '把主题恢复为当前时段对应的配色，并同步壁纸', '立即应用',
            () => settings.set_string('action-request', `sync:${Date.now()}`));
        addActionRow(actionsGroup, '立即更换壁纸',
            '按当前配色从对应目录轮换下一张壁纸或视频', '换一张',
            () => settings.set_string('action-request', `rotate:${Date.now()}`));
        page.add(actionsGroup);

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
