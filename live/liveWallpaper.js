import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {WindowFilter} from './windowFilter.js';

export const RENDERER_WINDOW_PREFIX = 'adm-wallpaper-';

const MAP_TIMEOUT_MS = 5000;
const MONITORS_DEBOUNCE_MS = 250;

// Mutter skips CPU culling for actors carrying an active effect so off-screen
// source windows continue updating their Clutter.Clone instances on scaled monitors.
const NoCullEffect = GObject.registerClass(
class NoCullEffect extends Clutter.Effect {
});

function getMonitorBounds(monitors) {
    if (!monitors.length)
        return null;

    const x = Math.min(...monitors.map(m => m.x));
    const y = Math.min(...monitors.map(m => m.y));
    const right = Math.max(...monitors.map(m => m.x + m.width));
    const bottom = Math.max(...monitors.map(m => m.y + m.height));
    return {x, y, width: right - x, height: bottom - y};
}

function getRelativeMonitorBounds(bounds, monitor) {
    return {
        x: monitor.x - bounds.x,
        y: monitor.y - bounds.y,
        width: monitor.width,
        height: monitor.height,
    };
}

/**
 * GNOME 51 Wayland video wallpaper renderer backed by mpv + Clutter.Clone.
 * Never modifies org.gnome.desktop.background so static fallback wallpapers stay intact.
 */
export class LiveWallpaper {
    constructor({onStateChanged}) {
        this._onStateChanged = onStateChanged;
        this._windowFilter = new WindowFilter();
        this._process = null;
        this._waitCancellable = null;
        this._sessionId = null;
        this._activePath = null;
        this._sourceActor = null;
        this._sourceDestroyId = null;
        this._sourceMetaWindow = null;
        this._clones = [];
        this._mapTimeoutId = null;
        this._monitorsDebounceId = null;
        this._windowMapId = null;
        this._monitorsChangedId = null;
        this._notifiedMissingMpv = false;
        this._failedPath = null;
    }

    get isPlaying() {
        return Boolean(this._process && this._activePath);
    }

    clearFailure() {
        this._failedPath = null;
    }

    start(videoPath) {
        if (!videoPath) {
            this.stop();
            return false;
        }

        if (this._process && this._activePath === videoPath)
            return true;

        if (this._failedPath === videoPath)
            return false;

        this.stop();

        if (!GLib.getenv('WAYLAND_DISPLAY')) {
            console.warn('[auto-dark-mode] live wallpaper requires a Wayland session');
            return false;
        }

        const mpvPath = GLib.find_program_in_path('mpv');
        if (!mpvPath) {
            if (!this._notifiedMissingMpv) {
                this._notifiedMissingMpv = true;
                Main.notify(
                    _('Auto Dark Mode'),
                    _('mpv was not found; keeping the static wallpaper'),
                );
            }
            return false;
        }

        const monitors = [...Main.layoutManager.monitors].sort(
            (a, b) => a.x - b.x || a.y - b.y);
        const bounds = getMonitorBounds(monitors);
        if (!bounds)
            return false;

        const sourceMonitor = monitors[0];
        const sessionId = GLib.uuid_string_random();
        const windowTitle = `${RENDERER_WINDOW_PREFIX}${sessionId}`;

        const argv = [
            mpvPath,
            '--vo=gpu',
            '--gpu-context=wayland',
            '--hwdec=auto-safe',
            '--no-border',
            '--loop-file=inf',
            '--no-audio',
            '--force-window=immediate',
            `--title=${windowTitle}`,
            `--geometry=${sourceMonitor.width}x${sourceMonitor.height}+0+0`,
            '--keepaspect=yes',
            '--keepaspect-window=no',
            '--no-auto-window-resize',
            '--panscan=1.0',
            '--video-unscaled=no',
            '--osc=no',
            '--osd-bar=no',
            '--input-default-bindings=no',
            '--input-vo-keyboard=no',
            '--cursor-autohide=no',
            '--no-terminal',
            videoPath,
        ];

        this._sessionId = sessionId;
        this._activePath = videoPath;
        this._windowFilter.enable();
        this._connectShellSignals();

        try {
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.NONE,
            });
            try {
                const waylandClient = Meta.WaylandClient.new_subprocess(
                    global.context,
                    launcher,
                    argv,
                );
                this._process = waylandClient.get_subprocess();
            } finally {
                launcher.close();
            }

            if (!this._process)
                throw new Error('Could not start mpv Wayland client');

            const process = this._process;
            this._waitCancellable = new Gio.Cancellable();
            process.wait_async(this._waitCancellable, (subprocess, result) => {
                let successful = false;
                try {
                    subprocess.wait_finish(result);
                    successful = subprocess.get_successful();
                } catch (error) {
                    if (error instanceof GLib.Error &&
                        error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    console.warn(`[auto-dark-mode] mpv wait error: ${error.message}`);
                }

                if (this._process !== process)
                    return;

                const failedPath = this._activePath;
                this._cleanupRuntime();

                if (!successful) {
                    this._failedPath = failedPath;
                    console.warn(`[auto-dark-mode] mpv exited unexpectedly for ${failedPath}`);
                    Main.notify(
                        _('Auto Dark Mode'),
                        _('Live wallpaper mpv exited unexpectedly; reverted to static wallpaper'),
                    );
                }
                this._onStateChanged();
            });

            if (this._mapTimeoutId) {
                GLib.Source.remove(this._mapTimeoutId);
                this._mapTimeoutId = null;
            }
            this._mapTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MAP_TIMEOUT_MS, () => {
                this._mapTimeoutId = null;
                if (this._sessionId === sessionId && !this._sourceActor) {
                    console.warn('[auto-dark-mode] timed out waiting for mpv Wayland window');
                    this._failedPath = videoPath;
                    this.stop();
                    Main.notify(
                        _('Auto Dark Mode'),
                        _('Live wallpaper window timed out; reverted to static wallpaper'),
                    );
                }
                return GLib.SOURCE_REMOVE;
            });

            this._onStateChanged();
            return true;
        } catch (error) {
            console.error(`[auto-dark-mode] failed to start live wallpaper: ${error.message}`);
            this._failedPath = videoPath;
            this.stop();
            Main.notify(
                _('Auto Dark Mode'),
                _('Failed to start live wallpaper: %s').replace('%s', error.message),
            );
            return false;
        }
    }

    stop() {
        const hadActivity = Boolean(
            this._process || this._sessionId || this._sourceActor || this._clones.length);

        if (this._waitCancellable) {
            this._waitCancellable.cancel();
            this._waitCancellable = null;
        }

        if (this._process)
            this._process.force_exit();

        this._cleanupRuntime();

        if (hadActivity)
            this._onStateChanged();
    }

    destroy() {
        this.stop();
        this._onStateChanged = null;
    }

    _connectShellSignals() {
        if (!this._windowMapId) {
            this._windowMapId = global.window_manager.connect_after(
                'map',
                (_windowManager, windowActor) => this._onWindowMapped(windowActor),
            );
        }
        if (!this._monitorsChangedId) {
            this._monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
                if (!this._activePath)
                    return;
                const targetPath = this._activePath;
                if (this._monitorsDebounceId) {
                    GLib.Source.remove(this._monitorsDebounceId);
                    this._monitorsDebounceId = null;
                }
                this._monitorsDebounceId = GLib.timeout_add(
                    GLib.PRIORITY_DEFAULT,
                    MONITORS_DEBOUNCE_MS,
                    () => {
                        this._monitorsDebounceId = null;
                        if (this._activePath === targetPath) {
                            this.stop();
                            this.start(targetPath);
                        }
                        return GLib.SOURCE_REMOVE;
                    },
                );
            });
        }
    }

    _disconnectShellSignals() {
        if (this._windowMapId) {
            global.window_manager.disconnect(this._windowMapId);
            this._windowMapId = null;
        }
        if (this._monitorsChangedId) {
            Main.layoutManager.disconnect(this._monitorsChangedId);
            this._monitorsChangedId = null;
        }
        if (this._monitorsDebounceId) {
            GLib.Source.remove(this._monitorsDebounceId);
            this._monitorsDebounceId = null;
        }
    }

    _onWindowMapped(windowActor) {
        if (!this._sessionId || this._sourceActor)
            return;

        const metaWindow = windowActor.get_meta_window();
        const title = metaWindow?.get_title();
        if (!title || title !== `${RENDERER_WINDOW_PREFIX}${this._sessionId}`)
            return;

        const monitors = [...Main.layoutManager.monitors].sort(
            (a, b) => a.x - b.x || a.y - b.y);
        const bounds = getMonitorBounds(monitors);
        const sourceMonitor = monitors[0];
        const backgroundGroup = Main.layoutManager._backgroundGroup;

        if (!bounds || !sourceMonitor || !backgroundGroup) {
            console.warn('[auto-dark-mode] background group unavailable for live wallpaper');
            this.stop();
            return;
        }

        const sourceBounds = getRelativeMonitorBounds(bounds, sourceMonitor);
        const localMonitorBounds = monitors.map(monitor =>
            getRelativeMonitorBounds(bounds, monitor));

        metaWindow.set_type(Meta.WindowType.DESKTOP);
        metaWindow.stick();
        metaWindow.focus_on_click = false;

        metaWindow.move_resize_frame(
            true,
            sourceMonitor.x,
            sourceMonitor.y,
            sourceMonitor.width,
            sourceMonitor.height,
        );
        windowActor.set_position(sourceBounds.x, sourceBounds.y);
        windowActor.set_size(sourceBounds.width, sourceBounds.height);

        this._sourceActor = windowActor;
        this._sourceMetaWindow = metaWindow;

        const parent = windowActor.get_parent();
        if (parent)
            parent.remove_child(windowActor);
        backgroundGroup.add_child(windowActor);
        windowActor.set_opacity(255);
        windowActor.set_reactive(false);
        windowActor.add_effect_with_name('adm-no-cull', new NoCullEffect());

        this._clones = localMonitorBounds.map(localBounds => {
            const clone = new Clutter.Clone({source: windowActor});
            clone.set_position(localBounds.x, localBounds.y);
            clone.set_size(localBounds.width, localBounds.height);
            clone.set_clip_to_allocation(true);
            clone.set_reactive(false);
            backgroundGroup.add_child(clone);
            return clone;
        });

        const sourceX = bounds.x - sourceMonitor.width - 1;
        const hiddenSourceBounds = {
            x: -sourceMonitor.width - 1,
            y: sourceMonitor.y - bounds.y,
        };
        metaWindow.move_resize_frame(
            true,
            sourceX,
            sourceMonitor.y,
            sourceMonitor.width,
            sourceMonitor.height,
        );
        windowActor.set_position(hiddenSourceBounds.x, hiddenSourceBounds.y);
        metaWindow.lower();
        this._windowFilter.addWindow(metaWindow);

        if (this._mapTimeoutId) {
            GLib.Source.remove(this._mapTimeoutId);
            this._mapTimeoutId = null;
        }

        this._sourceDestroyId = windowActor.connect('destroy', () => {
            this._windowFilter.removeWindow(metaWindow);
            this._destroyClones();
            if (this._sourceActor === windowActor) {
                this._sourceActor = null;
                this._sourceDestroyId = null;
                this._sourceMetaWindow = null;
            }
        });
    }

    _destroyClones() {
        for (const clone of this._clones)
            clone.destroy();
        this._clones = [];
    }

    _cleanupRuntime() {
        this._sessionId = null;
        this._activePath = null;
        this._process = null;

        if (this._waitCancellable) {
            this._waitCancellable.cancel();
            this._waitCancellable = null;
        }

        if (this._mapTimeoutId) {
            GLib.Source.remove(this._mapTimeoutId);
            this._mapTimeoutId = null;
        }

        this._destroyClones();

        if (this._sourceActor && this._sourceDestroyId)
            this._sourceActor.disconnect(this._sourceDestroyId);
        if (this._sourceMetaWindow) {
            this._windowFilter.removeWindow(this._sourceMetaWindow);
            this._sourceMetaWindow = null;
        }
        this._sourceActor = null;
        this._sourceDestroyId = null;

        this._disconnectShellSignals();
        this._windowFilter.disable();
    }
}
