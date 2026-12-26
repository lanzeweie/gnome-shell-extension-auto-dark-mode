import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {RENDERER_WINDOW_PREFIX} from './liveWallpaper.js';

const DEBOUNCE_MS = 150;
const FILL_COVERAGE_THRESHOLD = 0.96;

/**
 * Event-driven auto-pause monitor for live wallpapers.
 *
 * Replaces 500ms timer polling with Mutter/Shell/UPower signals so idle CPU
 * stays at zero. Only connects signals when live wallpaper playback is armed.
 */
export class PauseMonitor {
    constructor(settings, onPauseChanged) {
        this._settings = settings;
        this._onPauseChanged = onPauseChanged;
        this._active = false;
        this._paused = false;
        this._reason = null; // 'battery' | 'fullscreen' | null
        this._onBattery = false;
        this._upower = null;
        this._upowerSignalId = null;
        this._upowerCancellable = null;
        this._debounceId = null;
        this._signals = [];
    }

    get isPaused() {
        return this._paused;
    }

    get reason() {
        return this._reason;
    }

    start() {
        if (this._active)
            return;
        this._active = true;

        this._initBatteryAsync();
        this._connectSignals();
        this.evaluateNow();
    }

    stop() {
        if (!this._active)
            return;
        this._active = false;

        if (this._debounceId) {
            GLib.Source.remove(this._debounceId);
            this._debounceId = null;
        }
        this._disconnectSignals();
        this._cleanupBattery();

        this._paused = false;
        this._reason = null;
    }

    destroy() {
        this.stop();
        this._settings = null;
        this._onPauseChanged = null;
    }

    evaluateNow() {
        if (!this._active || !this._settings)
            return;
        if (this._debounceId) {
            GLib.Source.remove(this._debounceId);
            this._debounceId = null;
        }
        this._evaluate();
    }

    _scheduleEvaluate() {
        if (!this._active)
            return;
        if (this._debounceId)
            GLib.Source.remove(this._debounceId);
        this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DEBOUNCE_MS, () => {
            this._debounceId = null;
            this._evaluate();
            return GLib.SOURCE_REMOVE;
        });
    }

    _connect(obj, signal, handler) {
        if (!obj)
            return;
        const id = obj.connect(signal, handler);
        this._signals.push([obj, id]);
    }

    _connectSignals() {
        const trigger = () => this._scheduleEvaluate();

        this._connect(global.display, 'in-fullscreen-changed', trigger);
        this._connect(global.display, 'notify::focus-window', trigger);
        this._connect(global.display, 'workareas-changed', trigger);
        this._connect(global.workspace_manager, 'active-workspace-changed', trigger);
        this._connect(global.window_manager, 'map', trigger);
        this._connect(global.window_manager, 'destroy', trigger);
        this._connect(global.window_manager, 'minimize', trigger);
        this._connect(global.window_manager, 'unminimize', trigger);
        this._connect(global.window_manager, 'size-changed', trigger);
    }

    _disconnectSignals() {
        for (const [obj, id] of this._signals) {
            try {
                obj.disconnect(id);
            } catch {
                // Ignore if source was already disposed.
            }
        }
        this._signals = [];
    }

    _initBatteryAsync() {
        this._upowerCancellable = new Gio.Cancellable();
        Gio.DBusProxy.new_for_bus(
            Gio.BusType.SYSTEM,
            Gio.DBusProxyFlags.NONE,
            null,
            'org.freedesktop.UPower',
            '/org/freedesktop/UPower',
            'org.freedesktop.UPower',
            this._upowerCancellable,
            (_source, result) => {
                try {
                    const proxy = Gio.DBusProxy.new_for_bus_finish(result);
                    if (!this._active)
                        return;
                    this._upower = proxy;
                    this._onBattery = Boolean(
                        proxy.get_cached_property('OnBattery')?.deep_unpack());
                    this._upowerSignalId = proxy.connect('g-properties-changed', () => {
                        const onBattery = Boolean(
                            this._upower?.get_cached_property('OnBattery')?.deep_unpack());
                        if (onBattery !== this._onBattery) {
                            this._onBattery = onBattery;
                            this._evaluate();
                        }
                    });
                    this._evaluate();
                } catch (error) {
                    if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`[auto-dark-mode] UPower monitor unavailable: ${error.message}`);
                }
            },
        );
    }

    _cleanupBattery() {
        if (this._upowerCancellable) {
            this._upowerCancellable.cancel();
            this._upowerCancellable = null;
        }
        if (this._upower && this._upowerSignalId) {
            try {
                this._upower.disconnect(this._upowerSignalId);
            } catch {
                // Ignore.
            }
            this._upowerSignalId = null;
        }
        this._upower = null;
        this._onBattery = false;
    }

    _evaluate() {
        if (!this._active || !this._settings)
            return;

        const pauseOnBattery = this._settings.get_boolean('live-pause-on-battery');
        const pauseOnFullscreen = this._settings.get_boolean('live-pause-on-fullscreen');

        let nextReason = null;
        if (pauseOnBattery && this._onBattery)
            nextReason = 'battery';
        else if (pauseOnFullscreen && this._hasCoveringWindow())
            nextReason = 'fullscreen';

        const nextPaused = nextReason !== null;
        if (nextPaused === this._paused && nextReason === this._reason)
            return;

        this._paused = nextPaused;
        this._reason = nextReason;
        this._onPauseChanged?.(this._paused, this._reason);
    }

    _hasCoveringWindow() {
        const activeWorkspace = global.workspace_manager.get_active_workspace();
        const monitorCount = Math.max(1, Main.layoutManager.monitors.length);
        const coveredMonitors = new Set();

        for (const actor of global.get_window_actors()) {
            const metaWin = actor.get_meta_window();
            if (!metaWin || metaWin.minimized || metaWin.is_override_redirect())
                continue;
            if (!metaWin.showing_on_its_workspace())
                continue;

            const title = metaWin.get_title();
            if (title?.startsWith(RENDERER_WINDOW_PREFIX))
                continue;

            if (activeWorkspace && !metaWin.located_on_workspace(activeWorkspace))
                continue;

            const winType = metaWin.get_window_type();
            if (winType !== Meta.WindowType.NORMAL &&
                winType !== Meta.WindowType.DIALOG &&
                winType !== Meta.WindowType.MODAL_DIALOG)
                continue;

            // Any true fullscreen app/game/video pauses immediately.
            if (metaWin.is_fullscreen())
                return true;

            const isMaximized = Boolean(
                (typeof metaWin.is_maximized === 'function' && metaWin.is_maximized()) ||
                (typeof metaWin.get_maximize_flags === 'function' &&
                    metaWin.get_maximize_flags() === Meta.MaximizeFlags.BOTH));

            if (isMaximized || this._fillsCurrentMonitor(metaWin)) {
                const monitorIndex = metaWin.get_monitor();
                if (monitorIndex >= 0)
                    coveredMonitors.add(monitorIndex);
                if (coveredMonitors.size >= monitorCount)
                    return true;
            }
        }

        return false;
    }

    _fillsCurrentMonitor(metaWin) {
        try {
            const frame = metaWin.get_frame_rect();
            const workArea = metaWin.get_work_area_current_monitor();
            if (!frame || !workArea || workArea.width <= 0 || workArea.height <= 0)
                return false;
            return frame.width >= workArea.width * FILL_COVERAGE_THRESHOLD &&
                frame.height >= workArea.height * FILL_COVERAGE_THRESHOLD;
        } catch {
            return false;
        }
    }
}
