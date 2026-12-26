import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const TIME_PATTERN = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;

function isDirectoryAsync(path, cancellable) {
    const file = Gio.File.new_for_path(path);
    return new Promise(resolve => {
        file.query_info_async(
            'standard::type',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (source, result) => {
                try {
                    const info = source.query_info_finish(result);
                    resolve(info.get_file_type() === Gio.FileType.DIRECTORY);
                } catch {
                    resolve(false);
                }
            },
        );
    });
}

function addSwitchRow(group, settings, key, title, subtitle = null) {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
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
        if (!TIME_PATTERN.test(text)) {
            window.add_toast(new Adw.Toast({
                title: _('Use HH:MM time format, for example 07:00'),
            }));
            row.text = settings.get_string(key);
            return;
        }
        settings.set_string(key, text);
        row.text = text;
    });
    group.add(row);
    return row;
}

function addDirectoryRow(group, settings, key, title, window, cancellable) {
    const row = new Adw.EntryRow({
        title,
        text: settings.get_string(key),
        show_apply_button: true,
    });

    const chooseButton = new Gtk.Button({
        icon_name: 'folder-open-symbolic',
        valign: Gtk.Align.CENTER,
        tooltip_text: _('Choose folder'),
    });
    chooseButton.add_css_class('flat');
    row.add_suffix(chooseButton);

    row.connect('apply', () => {
        const text = row.text.trim();
        if (!text) {
            settings.set_string(key, '');
            row.text = '';
            return;
        }

        isDirectoryAsync(text, cancellable).then(valid => {
            if (cancellable.is_cancelled())
                return;
            if (!valid) {
                window.add_toast(new Adw.Toast({
                    title: _('Path does not exist or is not a folder'),
                }));
                row.text = settings.get_string(key);
                return;
            }
            settings.set_string(key, text);
            row.text = text;
        });
    });

    chooseButton.connect('clicked', () => {
        const dialog = new Gtk.FileDialog({title});
        const current = settings.get_string(key);
        if (current)
            dialog.set_initial_folder(Gio.File.new_for_path(current));

        dialog.select_folder(window, cancellable, (source, result) => {
            try {
                const file = source.select_folder_finish(result);
                const path = file?.get_path();
                if (path) {
                    row.text = path;
                    settings.set_string(key, path);
                }
            } catch (error) {
                if (error instanceof GLib.Error &&
                    (error.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED) ||
                     error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)))
                    return;
                console.warn(`[auto-dark-mode] folder picker failed: ${error.message}`);
            }
        });
    });

    group.add(row);
    return row;
}

export default class AutoDarkModePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const cancellable = new Gio.Cancellable();

        window.set_default_size(620, 700);
        window.set_search_enabled(true);

        const page = new Adw.PreferencesPage({
            title: _('Auto Dark Mode'),
            icon_name: 'preferences-desktop-theme-symbolic',
        });
        window.add(page);

        const statusGroup = new Adw.PreferencesGroup({title: _('Status')});
        const statusRow = new Adw.ActionRow({
            title: _('Current Status'),
            subtitle: settings.get_string('status-text') || _('Shown while the extension is enabled'),
        });
        statusGroup.add(statusRow);
        page.add(statusGroup);

        const scheduleGroup = new Adw.PreferencesGroup({
            title: _('Schedule'),
            description: _('Light scheme applies from day start to night start; dark applies otherwise. Format: HH:MM (cross-midnight supported).'),
        });
        addSwitchRow(scheduleGroup, settings, 'enabled', _('Enable Auto Dark Mode'),
            _('Disable to pause scheduled theme switching and wallpaper rotation'));
        addTimeRow(scheduleGroup, settings, 'day-start', _('Day Start Time'), window);
        addTimeRow(scheduleGroup, settings, 'night-start', _('Night Start Time'), window);
        page.add(scheduleGroup);

        const wallpaperGroup = new Adw.PreferencesGroup({
            title: _('Day & Night Wallpaper Folders'),
            description: _('Both static images and videos (.mp4/.webm/.mkv/.mov) are supported in each folder.'),
        });
        addSwitchRow(wallpaperGroup, settings, 'rotate-wallpaper', _('Rotate Wallpapers'));

        const intervalRow = new Adw.SpinRow({
            title: _('Rotation Interval (minutes)'),
            subtitle: _('Aligned to local midnight'),
            adjustment: new Gtk.Adjustment({
                lower: 5,
                upper: 1440,
                step_increment: 5,
                page_increment: 15,
            }),
        });
        settings.bind('rotate-interval-minutes', intervalRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        wallpaperGroup.add(intervalRow);

        addDirectoryRow(wallpaperGroup, settings, 'day-dir', _('Day Wallpaper Folder'), window, cancellable);
        addDirectoryRow(wallpaperGroup, settings, 'night-dir', _('Night Wallpaper Folder'), window, cancellable);
        page.add(wallpaperGroup);

        const hasMpv = Boolean(GLib.find_program_in_path('mpv'));
        const liveGroup = new Adw.PreferencesGroup({
            title: _('Live Video Wallpapers'),
            description: hasMpv
                ? _('Videos in the day/night folders are rendered with mpv on Wayland without overwriting static fallback wallpapers.')
                : _('mpv was not found in PATH. Install mpv to play video files from your wallpaper folders.'),
        });
        addSwitchRow(liveGroup, settings, 'live-wallpaper-enabled', _('Enable Live Wallpapers'),
            _('When off, video files are skipped and mpv is stopped immediately'));
        addSwitchRow(liveGroup, settings, 'live-pause-on-fullscreen', _('Pause When Desktop Is Covered'),
            _('Stop mpv while a fullscreen or maximized window covers the desktop'));
        addSwitchRow(liveGroup, settings, 'live-pause-on-battery', _('Pause on Battery Power'),
            _('Stop mpv while running on battery and show the static fallback wallpaper'));
        page.add(liveGroup);

        const statusSignalId = settings.connect('changed::status-text', () => {
            statusRow.subtitle = settings.get_string('status-text') ||
                _('Shown while the extension is enabled');
        });

        window.connect('close-request', () => {
            cancellable.cancel();
            settings.disconnect(statusSignalId);
            return false;
        });
    }
}
