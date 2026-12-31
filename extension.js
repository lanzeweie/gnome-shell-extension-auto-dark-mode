import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {Extension, InjectionManager, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as BackgroundMenu from 'resource:///org/gnome/shell/ui/backgroundMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {AutoDarkEngine} from './engine.js';
import {LiveWallpaper} from './live/liveWallpaper.js';
import {PauseMonitor} from './live/pauseMonitor.js';

const TICK_SECONDS = 15;

const AutoDarkToggle = GObject.registerClass(
class AutoDarkToggle extends QuickSettings.QuickMenuToggle {
    constructor(settings, callbacks) {
        super({
            title: _('Auto Dark Mode'),
            toggleMode: false,
        });

        this._settings = settings;
        this._callbacks = callbacks;
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});

        this.menu.setHeader('weather-clear-night-symbolic', _('Auto Dark Mode'), null);

        this._liveItem = new PopupMenu.PopupSwitchMenuItem(
            _('Live Wallpaper'),
            this._settings.get_boolean('live-wallpaper-enabled'),
        );
        this._liveItem.connectObject('toggled', (_item, state) => {
            if (this._settings.get_boolean('live-wallpaper-enabled') !== state)
                this._settings.set_boolean('live-wallpaper-enabled', state);
        }, this);
        this.menu.addMenuItem(this._liveItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction(_('Next Wallpaper'), () => this._callbacks.onRotate());
        this.menu.addAction(_('Restore Auto Scheme'), () => this._callbacks.onSync());
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._settingsItem = this.menu.addAction(_('Settings…'), () => this._callbacks.onOpenPrefs());
        this._settingsItem.visible = Main.sessionMode.allowSettings;

        this.connectObject('clicked', () => {
            this._settings.set_boolean('enabled', !this._settings.get_boolean('enabled'));
        }, this);
        this._settings.connectObject(
            'changed::enabled', () => this._sync(),
            'changed::status-text', () => this._sync(),
            'changed::live-wallpaper-enabled', () => this._sync(),
            this);
        this._interface.connectObject(
            'changed::color-scheme', () => this._sync(),
            this);

        this._sync();
    }

    _sync() {
        const enabled = this._settings.get_boolean('enabled');
        const liveEnabled = this._settings.get_boolean('live-wallpaper-enabled');
        const dark = this._interface.get_string('color-scheme') === 'prefer-dark';

        this.checked = enabled;
        this.iconName = dark ? 'weather-clear-night-symbolic' : 'weather-clear-symbolic';
        this.subtitle = this._settings.get_string('status-text') || (enabled ? _('Active') : _('Paused'));

        if (this._liveItem.state !== liveEnabled)
            this._liveItem.setToggleState(liveEnabled);
    }

    destroy() {
        this._settings?.disconnectObject(this);
        this._interface?.disconnectObject(this);
        this._liveItem?.disconnectObject(this);
        this._settings = null;
        this._interface = null;
        this._callbacks = null;
        this._liveItem = null;
        this._settingsItem = null;
        super.destroy();
    }
});

const AutoDarkIndicator = GObject.registerClass(
class AutoDarkIndicator extends QuickSettings.SystemIndicator {
    constructor(settings, callbacks) {
        super();
        this._toggle = new AutoDarkToggle(settings, callbacks);
        this.quickSettingsItems.push(this._toggle);
    }

    destroy() {
        this.quickSettingsItems.forEach(item => item.destroy());
        this.quickSettingsItems = [];
        this._toggle = null;
        super.destroy();
    }
});

class DesktopMenuPatch {
    constructor(onNextWallpaper) {
        this._onNextWallpaper = onNextWallpaper;
        this._injectionManager = new InjectionManager();
        this._items = new Map();
    }

    enable() {
        const ensureItem = menu => this._ensureItem(menu);
        this._injectionManager.overrideMethod(
            BackgroundMenu.BackgroundMenu.prototype,
            'open',
            original => function (animate) {
                ensureItem(this);
                return original.call(this, animate);
            },
        );
    }

    _ensureItem(menu) {
        if (!menu || this._items.has(menu))
            return;

        const item = new PopupMenu.PopupMenuItem(_('Next Wallpaper'));
        item.connect('activate', () => this._onNextWallpaper?.());
        item.connect('destroy', () => {
            if (this._items.get(menu) === item)
                this._items.delete(menu);
        });
        menu.addMenuItem(item, 1);
        this._items.set(menu, item);
    }

    destroy() {
        this._injectionManager.clear();
        for (const item of [...this._items.values()])
            item.destroy();
        this._items.clear();
        this._onNextWallpaper = null;
    }
}

export default class AutoDarkModeExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._targetVideo = null;
        this._syncToken = 0;

        this._engine = new AutoDarkEngine(this._settings);
        this._liveWallpaper = new LiveWallpaper({
            extensionPath: this.path,
            onStateChanged: () => this._refreshLiveStatus(),
        });
        this._pauseMonitor = new PauseMonitor(this._settings, () => {
            this._applyPauseState();
        });

        this._indicator = new AutoDarkIndicator(this._settings, {
            onRotate: () => this._runAndSync({forceRotate: true, clearFailure: true}),
            onSync: () => this._runAndSync({forceSync: true, clearFailure: true}),
            onOpenPrefs: () => this._openPreferencesWindow(),
        });
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);

        this._desktopMenuPatch = new DesktopMenuPatch(
            () => this._runAndSync({forceRotate: true, clearFailure: true}),
        );
        this._desktopMenuPatch.enable();

        this._signalIds = [];
        const watchedKeys = [
            'enabled', 'day-start', 'night-start', 'day-dir', 'night-dir',
            'rotate-wallpaper', 'rotate-interval-minutes',
            'live-wallpaper-enabled', 'live-pause-on-fullscreen', 'live-pause-on-battery',
        ];
        for (const key of watchedKeys)
            this._signalIds.push(this._settings.connect(`changed::${key}`, () => this._onSettingsChanged(key)));

        this._colorSchemeSignalId = this._interface.connect('changed::color-scheme', () => {
            this._runAndSync();
        });

        this._runAndSync();

        this._timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, TICK_SECONDS, () => {
            this._runAndSync();
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        this._syncToken++;
        this._targetVideo = null;

        if (this._timeoutId) {
            GLib.Source.remove(this._timeoutId);
            this._timeoutId = null;
        }
        if (this._colorSchemeSignalId) {
            this._interface.disconnect(this._colorSchemeSignalId);
            this._colorSchemeSignalId = null;
        }
        if (this._signalIds) {
            for (const id of this._signalIds)
                this._settings.disconnect(id);
            this._signalIds = null;
        }

        this._desktopMenuPatch?.destroy();
        this._desktopMenuPatch = null;
        this._pauseMonitor?.destroy();
        this._pauseMonitor = null;
        this._liveWallpaper?.destroy();
        this._liveWallpaper = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._engine?.dispose();
        this._engine = null;
        this._interface = null;
        this._settings = null;
    }

    _openPreferencesWindow() {
        this.openPreferences();
        Main.panel.statusArea.quickSettings.menu.close();
    }

    _onSettingsChanged(key) {
        if (key === 'live-pause-on-fullscreen' || key === 'live-pause-on-battery') {
            this._pauseMonitor.evaluateNow();
            this._applyPauseState();
            return;
        }

        this._runAndSync({clearFailure: key === 'live-wallpaper-enabled'});
    }

    async _runAndSync({forceSync = false, forceRotate = false, clearFailure = false} = {}) {
        if (!this._engine)
            return;

        await this._engine.run({forceSync, forceRotate});
        if (!this._engine)
            return;

        await this._syncLiveWallpaper({clearFailure});
    }

    async _syncLiveWallpaper({clearFailure = false} = {}) {
        if (!this._engine)
            return;

        if (clearFailure)
            this._liveWallpaper.clearFailure();

        const token = ++this._syncToken;
        const targetVideo = await this._engine.resolveLiveVideo();
        if (!this._engine || token !== this._syncToken)
            return;

        this._targetVideo = targetVideo;
        if (!targetVideo) {
            this._pauseMonitor.stop();
            this._liveWallpaper.stop();
            this._refreshLiveStatus();
            return;
        }

        await this._pauseMonitor.start();
        if (!this._engine || token !== this._syncToken)
            return;

        this._pauseMonitor.evaluateNow();
        this._applyPauseState();
    }

    _applyPauseState() {
        if (!this._engine || !this._targetVideo)
            return;

        if (this._pauseMonitor.isPaused) {
            if (this._pauseMonitor.reason === 'battery')
                this._liveWallpaper.stop();
            else if (this._liveWallpaper.isRunning)
                this._liveWallpaper.pause();
            else
                this._liveWallpaper.stop();
        } else {
            this._liveWallpaper.start(this._targetVideo);
        }

        this._refreshLiveStatus();
    }

    _refreshLiveStatus() {
        if (!this._engine)
            return;

        let state = 'off';
        let reason = null;
        if (this._targetVideo) {
            if (this._pauseMonitor.isPaused) {
                state = 'paused';
                reason = this._pauseMonitor.reason;
            } else if (this._liveWallpaper.isPlaying) {
                state = 'playing';
            }
        }

        this._engine.refreshStatus({state, reason});
    }
}
