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
const READY_FALLBACK_MS = 2500;
const FADE_IN_MS = 350;
const MONITORS_DEBOUNCE_MS = 250;

// Mutter skips CPU culling for actors carrying an active effect so the source
// wallpaper actor and any secondary Clutter.Clone instances keep updating.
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
 * GNOME 51 Wayland video wallpaper renderer backed by a native GJS + GTK4 +
 * GStreamer subprocess (`live/renderer.js`) and Clutter.Clone.
 *
 * The source MetaWindowActor stays on the primary monitor at index 0 of
 * `_backgroundGroup` (behind MetaBackgroundActor) with NoCullEffect and an
 * empty Wayland input region so Mutter keeps driving GTK4's frame clock at
 * native refresh rate without exposing it to Mutter stack lowering.
 * Every monitor renders a Clutter.Clone placed right above MetaBackgroundActor.
 */
export class LiveWallpaper {
    constructor({extensionPath, onStateChanged}) {
        this._extensionPath = extensionPath;
        this._onStateChanged = onStateChanged;
        this._windowFilter = new WindowFilter();
        this._waylandClient = null;
        this._process = null;
        this._stdinPipe = null;
        this._stdoutStream = null;
        this._stdinQueue = [];
        this._stdinWriting = false;
        this._encoder = new TextEncoder();
        this._waitCancellable = null;
        this._sessionId = null;
        this._activePath = null;
        this._paused = false;
        this._videoReady = false;
        this._revealed = false;
        this._sourceActor = null;
        this._sourceDestroyId = null;
        this._sourceMetaWindow = null;
        this._metaWindowSignals = [];
        this._clones = [];
        this._mapTimeoutId = null;
        this._readyFallbackId = null;
        this._monitorsDebounceId = null;
        this._windowCreatedId = null;
        this._windowGroupChildAddedId = null;
        this._bgGroupChildAddedId = null;
        this._windowMapId = null;
        this._monitorsChangedId = null;
        this._notifiedMissingRenderer = false;
        this._failedPath = null;
    }

    get isRunning() {
        return Boolean(this._process && this._activePath);
    }

    get isPlaying() {
        return Boolean(this._process && this._activePath && !this._paused);
    }

    clearFailure() {
        this._failedPath = null;
    }

    start(videoPath) {
        if (!videoPath) {
            this.stop();
            return false;
        }

        if (this._process) {
            if (this._activePath === videoPath) {
                if (this._paused)
                    this.resume();
                return true;
            }

            this._activePath = videoPath;
            this._paused = false;
            this._setActorsVisible(true);
            this._sendCommand({cmd: 'load', path: videoPath});
            this._onStateChanged();
            return true;
        }

        if (this._failedPath === videoPath)
            return false;

        this.stop();

        if (!GLib.getenv('WAYLAND_DISPLAY')) {
            console.warn('[auto-dark-mode] live wallpaper requires a Wayland session');
            return false;
        }

        const gjsPath = GLib.find_program_in_path('gjs');
        const rendererPath = GLib.build_filenamev([this._extensionPath, 'live', 'renderer.js']);
        if (!gjsPath || !GLib.file_test(rendererPath, GLib.FileTest.EXISTS)) {
            if (!this._notifiedMissingRenderer) {
                this._notifiedMissingRenderer = true;
                Main.notify(
                    _('Auto Dark Mode'),
                    _('Live wallpaper renderer was not found; keeping the static wallpaper'),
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
            gjsPath,
            '-m',
            rendererPath,
            `--title=${windowTitle}`,
            `--width=${sourceMonitor.width}`,
            `--height=${sourceMonitor.height}`,
            `--path=${videoPath}`,
        ];

        this._sessionId = sessionId;
        this._activePath = videoPath;
        this._paused = false;
        this._videoReady = false;
        this._revealed = false;
        this._windowFilter.enable();
        this._connectShellSignals();

        try {
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE,
            });
            launcher.setenv('MALLOC_ARENA_MAX', '2', true);
            launcher.setenv('MALLOC_TRIM_THRESHOLD_', '131072', true);
            try {
                const waylandClient = Meta.WaylandClient.new_subprocess(
                    global.context,
                    launcher,
                    argv,
                );
                this._waylandClient = waylandClient;
                this._process = waylandClient.get_subprocess();
            } finally {
                launcher.close();
            }

            if (!this._process)
                throw new Error('Could not start live wallpaper Wayland client');

            this._stdinPipe = this._process.get_stdin_pipe();
            this._waitCancellable = new Gio.Cancellable();

            const stdoutPipe = this._process.get_stdout_pipe();
            if (stdoutPipe) {
                this._stdoutStream = new Gio.DataInputStream({base_stream: stdoutPipe});
                this._readStdoutLoop();
            }

            const process = this._process;
            process.wait_async(this._waitCancellable, (subprocess, result) => {
                let successful = false;
                try {
                    subprocess.wait_finish(result);
                    successful = subprocess.get_successful();
                } catch (error) {
                    if (error instanceof GLib.Error &&
                        error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    console.warn(`[auto-dark-mode] renderer wait error: ${error.message}`);
                }

                if (this._process !== process)
                    return;

                const failedPath = this._activePath;
                this._cleanupRuntime();

                if (!successful) {
                    this._failedPath = failedPath;
                    console.warn(`[auto-dark-mode] renderer exited unexpectedly for ${failedPath}`);
                    Main.notify(
                        _('Auto Dark Mode'),
                        _('Live wallpaper renderer exited unexpectedly; reverted to static wallpaper'),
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
                    console.warn('[auto-dark-mode] timed out waiting for renderer Wayland window');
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

    pause() {
        if (!this._process || this._paused)
            return;

        this._paused = true;
        // Keep the paused video frame visible on the desktop instead of hiding
        // it and exposing an unrelated static fallback image underneath.
        this._sendCommand({cmd: 'pause'});
        this._onStateChanged();
    }

    resume() {
        if (!this._process || !this._paused)
            return;

        this._paused = false;
        this._sendCommand({cmd: 'play'});
        if (!this._revealed)
            this._maybeReveal();
        this._onStateChanged();
    }

    stop() {
        const hadActivity = Boolean(
            this._process || this._sessionId || this._sourceActor || this._clones.length);

        if (this._sourceActor)
            this._sourceActor.visible = false;
        for (const clone of this._clones)
            clone.visible = false;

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

    _isOwnedRendererWindow(metaWindow) {
        if (!metaWindow || !this._sessionId)
            return false;

        if (this._waylandClient) {
            try {
                if (this._waylandClient.owns_window(metaWindow))
                    return true;
            } catch (_error) {
            }
        }

        const title = metaWindow.get_title();
        return Boolean(title && title === `${RENDERER_WINDOW_PREFIX}${this._sessionId}`);
    }

    _connectShellSignals() {
        if (!this._windowCreatedId) {
            this._windowCreatedId = global.display.connect(
                'window-created',
                (_display, metaWindow) => this._onWindowCreated(metaWindow),
            );
        }
        if (!this._windowGroupChildAddedId) {
            this._windowGroupChildAddedId = global.window_group.connect(
                'child-added',
                (_group, actor) => this._onWindowGroupChildAdded(actor),
            );
        }
        const backgroundGroup = Main.layoutManager._backgroundGroup;
        if (backgroundGroup && !this._bgGroupChildAddedId) {
            this._bgGroupChildAddedId = backgroundGroup.connect(
                'child-added',
                (_group, child) => this._onBackgroundGroupChildAdded(child),
            );
        }
        if (!this._windowMapId) {
            this._windowMapId = global.window_manager.connect(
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
        if (this._windowCreatedId) {
            global.display.disconnect(this._windowCreatedId);
            this._windowCreatedId = null;
        }
        if (this._windowGroupChildAddedId) {
            global.window_group.disconnect(this._windowGroupChildAddedId);
            this._windowGroupChildAddedId = null;
        }
        if (this._bgGroupChildAddedId) {
            Main.layoutManager._backgroundGroup?.disconnect(this._bgGroupChildAddedId);
            this._bgGroupChildAddedId = null;
        }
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

    _onWindowCreated(metaWindow) {
        if (!this._isOwnedRendererWindow(metaWindow))
            return;

        // Classify as DESKTOP before Mutter maps the window so Shell's
        // _mapWindow skips the foreground scale/fade open animation.
        metaWindow.set_type(Meta.WindowType.DESKTOP);
        metaWindow.stick();
        metaWindow.focus_on_click = false;
        metaWindow.lower();
        this._windowFilter.addWindow(metaWindow);

        const actor = metaWindow.get_compositor_private();
        if (actor) {
            actor.set_opacity(0);
            actor.set_reactive(false);
        }
    }

    _onWindowGroupChildAdded(actor) {
        if (!actor || typeof actor.get_meta_window !== 'function')
            return;

        const metaWindow = actor.get_meta_window();
        if (!this._isOwnedRendererWindow(metaWindow))
            return;

        // Zero opacity the instant Mutter constructs the MetaWindowActor so no
        // initial uninitialized/black frame can ever flash before video ready.
        actor.set_opacity(0);
        actor.set_reactive(false);
    }

    _onWindowMapped(windowActor) {
        if (!this._sessionId || this._sourceActor)
            return;

        const metaWindow = windowActor.get_meta_window();
        if (!this._isOwnedRendererWindow(metaWindow))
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
        const monitorBoundsList = monitors.map(monitor =>
            getRelativeMonitorBounds(bounds, monitor));

        metaWindow.set_type(Meta.WindowType.DESKTOP);
        metaWindow.stick();
        metaWindow.focus_on_click = false;
        metaWindow.lower();
        metaWindow.move_resize_frame(
            true,
            sourceMonitor.x,
            sourceMonitor.y,
            sourceMonitor.width,
            sourceMonitor.height,
        );

        this._sourceActor = windowActor;
        this._sourceMetaWindow = metaWindow;
        this._windowFilter.addWindow(metaWindow);

        this._metaWindowSignals.push(
            metaWindow.connect_after('raised', () => metaWindow.lower()),
            metaWindow.connect('notify::above', () => {
                if (metaWindow.above)
                    metaWindow.unmake_above();
            }),
        );

        windowActor.remove_all_transitions();
        windowActor.set_pivot_point(0, 0);
        windowActor.set_scale(1, 1);

        const parent = windowActor.get_parent();
        if (parent)
            parent.remove_child(windowActor);
        // Keep the live MetaWindowActor at index 0 (behind MetaBackgroundActor)
        // on the primary monitor so Mutter continues driving wl_surface.frame
        // callbacks while sync_stack() lowering can never hide our visible clones.
        backgroundGroup.insert_child_at_index(windowActor, 0);

        windowActor.set_position(sourceBounds.x, sourceBounds.y);
        windowActor.set_size(sourceBounds.width, sourceBounds.height);
        windowActor.set_clip_to_allocation(true);
        windowActor.set_opacity(255);
        windowActor.set_reactive(false);
        windowActor.visible = true;
        windowActor.add_effect_with_name('adm-no-cull', new NoCullEffect());

        this._clones = monitorBoundsList.map(localBounds => {
            const clone = new Clutter.Clone({source: windowActor});
            clone.set_position(localBounds.x, localBounds.y);
            clone.set_size(localBounds.width, localBounds.height);
            clone.set_clip_to_allocation(true);
            clone.set_opacity(0);
            clone.set_reactive(false);
            clone.visible = true;
            backgroundGroup.add_child(clone);
            return clone;
        });
        this._syncCloneStackOrder();

        if (this._mapTimeoutId) {
            GLib.Source.remove(this._mapTimeoutId);
            this._mapTimeoutId = null;
        }

        this._sourceDestroyId = windowActor.connect('destroy', () => {
            this._disconnectMetaWindowSignals();
            this._windowFilter.removeWindow(metaWindow);
            this._destroyClones();
            if (this._sourceActor === windowActor) {
                this._sourceActor = null;
                this._sourceDestroyId = null;
                this._sourceMetaWindow = null;
            }
        });

        if (this._videoReady) {
            this._maybeReveal();
        } else {
            this._readyFallbackId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                READY_FALLBACK_MS,
                () => {
                    this._readyFallbackId = null;
                    this._videoReady = true;
                    this._maybeReveal();
                    return GLib.SOURCE_REMOVE;
                },
            );
        }
    }

    _onBackgroundGroupChildAdded(child) {
        if (!child || child === this._sourceActor || this._clones.includes(child))
            return;

        if (child instanceof Meta.BackgroundActor)
            this._syncCloneStackOrder();
    }

    _syncCloneStackOrder() {
        const backgroundGroup = Main.layoutManager._backgroundGroup;
        if (!backgroundGroup || !this._clones.length)
            return;

        if (this._sourceActor && this._sourceActor.get_parent() === backgroundGroup)
            backgroundGroup.set_child_below_sibling(this._sourceActor, null);

        let lastBgActor = null;
        for (const child of backgroundGroup.get_children()) {
            if (child instanceof Meta.BackgroundActor)
                lastBgActor = child;
        }

        // Stack our clones immediately above the static MetaBackgroundActor(s)
        // without raising above desktop widget layers (e.g. widgets@distro.com).
        let anchor = lastBgActor;
        for (const clone of this._clones) {
            if (clone.get_parent() !== backgroundGroup)
                continue;
            if (anchor) {
                backgroundGroup.set_child_above_sibling(clone, anchor);
                anchor = clone;
            }
        }
    }

    _maybeReveal() {
        if (this._revealed || this._paused || !this._sourceActor || !this._videoReady)
            return;

        this._revealed = true;
        if (this._readyFallbackId) {
            GLib.Source.remove(this._readyFallbackId);
            this._readyFallbackId = null;
        }

        this._syncCloneStackOrder();
        for (const clone of this._clones) {
            clone.visible = true;
            clone.remove_all_transitions();
            clone.set_opacity(0);
            clone.ease({
                opacity: 255,
                duration: FADE_IN_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
    }

    _setActorsVisible(visible) {
        for (const clone of this._clones) {
            clone.visible = visible;
            if (visible && this._revealed)
                clone.set_opacity(255);
        }
    }

    _readStdoutLoop() {
        if (!this._stdoutStream || !this._waitCancellable)
            return;

        this._stdoutStream.read_line_async(
            GLib.PRIORITY_DEFAULT,
            this._waitCancellable,
            (stream, result) => {
                try {
                    const [line] = stream.read_line_finish_utf8(result);
                    if (line === null)
                        return;

                    const trimmed = line.trim();
                    if (trimmed)
                        this._handleRendererEvent(trimmed);

                    this._readStdoutLoop();
                } catch (error) {
                    if (error instanceof GLib.Error &&
                        error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    console.warn(`[auto-dark-mode] renderer stdout read error: ${error.message}`);
                }
            },
        );
    }

    _handleRendererEvent(line) {
        let message;
        try {
            message = JSON.parse(line);
        } catch (_error) {
            return;
        }

        if (message.event === 'ready') {
            this._videoReady = true;
            this._maybeReveal();
        }
    }

    _sendCommand(payload) {
        if (!this._stdinPipe || !this._waitCancellable)
            return false;

        const bytes = new GLib.Bytes(this._encoder.encode(`${JSON.stringify(payload)}\n`));
        this._stdinQueue.push(bytes);
        this._flushStdinQueue();
        return true;
    }

    _flushStdinQueue() {
        if (this._stdinWriting || !this._stdinPipe || !this._stdinQueue.length)
            return;

        this._stdinWriting = true;
        const bytes = this._stdinQueue.shift();
        this._stdinPipe.write_bytes_async(
            bytes,
            GLib.PRIORITY_DEFAULT,
            this._waitCancellable,
            (stream, result) => {
                this._stdinWriting = false;
                try {
                    stream.write_bytes_finish(result);
                } catch (error) {
                    if (error instanceof GLib.Error &&
                        error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    console.warn(`[auto-dark-mode] renderer command write error: ${error.message}`);
                    this._stdinQueue = [];
                    return;
                }
                this._flushStdinQueue();
            },
        );
    }

    _disconnectMetaWindowSignals() {
        if (this._sourceMetaWindow) {
            for (const id of this._metaWindowSignals)
                this._sourceMetaWindow.disconnect(id);
        }
        this._metaWindowSignals = [];
    }

    _destroyClones() {
        for (const clone of this._clones)
            clone.destroy();
        this._clones = [];
    }

    _cleanupRuntime() {
        this._sessionId = null;
        this._activePath = null;
        this._paused = false;
        this._videoReady = false;
        this._revealed = false;
        this._waylandClient = null;
        this._process = null;
        const stdinPipe = this._stdinPipe;
        const stdoutStream = this._stdoutStream;
        this._stdinPipe = null;
        this._stdoutStream = null;
        this._stdinQueue = [];
        this._stdinWriting = false;

        if (this._waitCancellable) {
            this._waitCancellable.cancel();
            this._waitCancellable = null;
        }

        if (stdinPipe) {
            try {
                stdinPipe.close(null);
            } catch (_error) {
            }
        }
        if (stdoutStream) {
            try {
                stdoutStream.close(null);
            } catch (_error) {
            }
        }

        if (this._mapTimeoutId) {
            GLib.Source.remove(this._mapTimeoutId);
            this._mapTimeoutId = null;
        }

        if (this._readyFallbackId) {
            GLib.Source.remove(this._readyFallbackId);
            this._readyFallbackId = null;
        }

        this._destroyClones();
        this._disconnectMetaWindowSignals();

        if (this._sourceActor) {
            if (this._sourceDestroyId)
                this._sourceActor.disconnect(this._sourceDestroyId);
            this._sourceActor.remove_effect_by_name('adm-no-cull');
        }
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
