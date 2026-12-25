import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {AutoDarkEngine, migrateLegacyState} from './engine.js';

const TICK_SECONDS = 15;

const AutoDarkToggle = GObject.registerClass(
class AutoDarkToggle extends QuickSettings.QuickMenuToggle {
    _init(extension) {
        super._init({
            title: '自动深浅色',
            toggleMode: false,
        });

        this._extension = extension;
        this._settings = extension._settings;
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});

        this.menu.setHeader('weather-clear-night-symbolic', '自动深浅色', null);
        this.menu.addAction('立即更换壁纸', () => this._extension.requestAction('rotate'));
        this.menu.addAction('恢复自动配色', () => this._extension.requestAction('sync'));
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._settingsItem = this.menu.addAction('设置…', () => this._extension.openPreferencesWindow());
        this._settingsItem.visible = Main.sessionMode.allowSettings;

        this.connectObject('clicked', () => {
            this._settings.set_boolean('enabled', !this._settings.get_boolean('enabled'));
        }, this);
        this._settings.connectObject(
            'changed::enabled', () => this._sync(),
            'changed::status-text', () => this._sync(),
            this);
        this._interface.connectObject(
            'changed::color-scheme', () => this._sync(),
            this);

        this._sync();
    }

    _sync() {
        if (!this._settings)
            return;

        const enabled = this._settings.get_boolean('enabled');
        const dark = this._interface.get_string('color-scheme') === 'prefer-dark';
        this.checked = enabled;
        this.set_property('icon-name', dark ? 'weather-clear-night-symbolic' : 'weather-clear-symbolic');
        this.subtitle = this._settings.get_string('status-text') || (enabled ? '运行中' : '已暂停');
    }

    destroy() {
        if (this._settings)
            this._settings.disconnectObject(this);
        if (this._interface)
            this._interface.disconnectObject(this);
        this._settings = null;
        this._interface = null;
        this._extension = null;
        super.destroy();
    }
});

const AutoDarkIndicator = GObject.registerClass(
class AutoDarkIndicator extends QuickSettings.SystemIndicator {
    _init(extension) {
        super._init();
        this._toggle = new AutoDarkToggle(extension);
        this.quickSettingsItems.push(this._toggle);
    }

    destroy() {
        this.quickSettingsItems.forEach(item => item.destroy());
        this.quickSettingsItems = [];
        this._toggle = null;
        super.destroy();
    }
});

export default class AutoDarkModeExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        migrateLegacyState(this._settings);
        this._engine = new AutoDarkEngine(this._settings);

        this._indicator = new AutoDarkIndicator(this);
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);

        this._signalIds = [];
        const watchedKeys = [
            'enabled', 'day-start', 'night-start', 'day-dir', 'night-dir',
            'rotate-wallpaper', 'rotate-interval-minutes', 'action-request',
        ];
        for (const key of watchedKeys) {
            this._signalIds.push(this._settings.connect(`changed::${key}`, () => this._onSettingsChanged(key)));
        }

        this._engine.run();
        this._timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, TICK_SECONDS, () => {
            this._engine?.run();
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        if (this._timeoutId) {
            GLib.Source.remove(this._timeoutId);
            this._timeoutId = null;
        }
        if (this._signalIds) {
            for (const id of this._signalIds)
                this._settings.disconnect(id);
            this._signalIds = [];
        }
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
        if (this._engine) {
            this._engine.dispose();
            this._engine = null;
        }
        this._settings = null;
    }

    requestAction(action) {
        this._settings.set_string('action-request', `${action}:${Date.now()}`);
    }

    openPreferencesWindow() {
        this.openPreferences();
        const quickSettings = Main.panel.statusArea.quickSettings;
        try {
            quickSettings.menu.close({fadeOnly: true});
        } catch {
            quickSettings.menu.close();
        }
    }

    _onSettingsChanged(key) {
        if (!this._engine)
            return;

        if (key === 'action-request') {
            const value = this._settings.get_string('action-request');
            if (!value)
                return;
            this._settings.set_string('action-request', '');
            if (value.startsWith('sync'))
                this._engine.run({forceSync: true});
            else if (value.startsWith('rotate'))
                this._engine.run({forceRotate: true});
            return;
        }

        this._engine.run();
    }
}
