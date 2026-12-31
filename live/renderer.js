#!/usr/bin/env gjs

import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix?version=2.0';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst?version=1.0';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

Gst.init(null);

let GstPlay = null;
try {
    GstPlay = (await import('gi://GstPlay?version=1.0')).default;
} catch (_error) {
    GstPlay = null;
}

function parseArgs(argv) {
    const options = {
        title: 'adm-wallpaper-renderer',
        width: 1920,
        height: 1080,
        path: '',
    };

    for (const arg of argv) {
        if (arg.startsWith('--title='))
            options.title = arg.slice('--title='.length);
        else if (arg.startsWith('--width='))
            options.width = Math.max(1, Number.parseInt(arg.slice('--width='.length), 10) || 1920);
        else if (arg.startsWith('--height='))
            options.height = Math.max(1, Number.parseInt(arg.slice('--height='.length), 10) || 1080);
        else if (arg.startsWith('--path='))
            options.path = arg.slice('--path='.length);
    }

    return options;
}

class VideoPlayer {
    constructor(picture, {onFatalError}) {
        this._picture = picture;
        this._onFatalError = onFatalError;
        this._play = null;
        this._adapter = null;
        this._adapterSignals = [];
        this._media = null;
        this._mediaSignals = [];
        this._paused = false;
        this._currentPath = '';

        this._initBackend();
    }

    _initBackend() {
        if (GstPlay) {
            let sink = Gst.ElementFactory.make('gtk4paintablesink', 'gtk4paintablesink');
            if (sink && sink.paintable) {
                this._picture.set_paintable(sink.paintable);

                const glsink = Gst.ElementFactory.make('glsinkbin', 'glsinkbin');
                if (glsink) {
                    glsink.set_property('sink', sink);
                    sink = glsink;
                }

                const renderer = GstPlay.PlayVideoOverlayVideoRenderer.new_with_sink(null, sink);
                this._play = GstPlay.Play.new(renderer);
                this._play.set_mute(true);
                this._play.set_volume(0);

                this._adapter = GstPlay.PlaySignalAdapter.new(this._play);
                this._adapterSignals.push(
                    this._adapter.connect('end-of-stream', adapter => {
                        if (!this._paused)
                            adapter.play.seek(0);
                    }),
                    this._adapter.connect('state-changed', (_adapter, state) => {
                        if (state >= GstPlay.PlayState.PAUSED) {
                            this._play?.set_mute(true);
                            this._play?.set_volume(0);
                        }
                    }),
                    this._adapter.connect('warning', (_adapter, error) => {
                        console.warn(`[auto-dark-mode-renderer] GstPlay warning: ${error.message}`);
                    }),
                    this._adapter.connect('error', (_adapter, error) => {
                        console.error(`[auto-dark-mode-renderer] GstPlay error: ${error.message}`);
                        this._onFatalError?.(error);
                    }),
                );
                return;
            }
        }

        // Fallback when GstPlay or gtk4paintablesink is unavailable.
        this._media = new Gtk.MediaFile({
            loop: true,
            muted: true,
            volume: 0,
        });
        this._mediaSignals.push(
            this._media.connect('notify::error', media => {
                const err = media.get_error();
                if (err) {
                    console.error(`[auto-dark-mode-renderer] GtkMediaFile error: ${err.message}`);
                    this._onFatalError?.(err);
                }
            }),
        );
        this._picture.set_paintable(this._media);
    }

    load(path) {
        if (!path)
            return;

        this._currentPath = path;
        this._paused = false;

        if (this._play) {
            const uri = Gio.File.new_for_path(path).get_uri();
            this._play.set_uri(uri);
            this._play.set_mute(true);
            this._play.set_volume(0);
            this._play.play();
            return;
        }

        if (this._media) {
            this._media.set_filename(path);
            this._media.set_muted(true);
            this._media.set_volume(0);
            this._media.play();
        }
    }

    play() {
        this._paused = false;
        if (!this._currentPath)
            return;

        if (this._play)
            this._play.play();
        else if (this._media)
            this._media.play();
    }

    pause() {
        this._paused = true;
        if (this._play)
            this._play.pause();
        else if (this._media)
            this._media.pause();
    }

    destroy() {
        for (const id of this._adapterSignals)
            this._adapter?.disconnect(id);
        this._adapterSignals = [];

        if (this._play) {
            try {
                this._play.stop();
                this._play.get_pipeline?.()?.set_state?.(Gst.State.NULL);
            } catch (_error) {
            }
            this._play = null;
            this._adapter = null;
        }

        for (const id of this._mediaSignals)
            this._media?.disconnect(id);
        this._mediaSignals = [];

        if (this._media) {
            try {
                this._media.pause();
                this._media.clear();
            } catch (_error) {
            }
            this._media = null;
        }

        this._picture?.set_paintable(null);
        this._picture = null;
        this._onFatalError = null;
    }
}

class RendererApp {
    constructor(options) {
        this._options = options;
        this._app = new Gtk.Application({
            flags: Gio.ApplicationFlags.NON_UNIQUE,
        });
        this._window = null;
        this._player = null;
        this._stdinStream = null;
        this._stdinCancellable = new Gio.Cancellable();
        this._exitCode = 0;

        this._app.connect('activate', () => this._onActivate());
        this._app.connect('shutdown', () => this._onShutdown());
    }

    run() {
        this._app.run([]);
        return this._exitCode;
    }

    _onActivate() {
        if (this._window)
            return;

        const provider = new Gtk.CssProvider();
        provider.load_from_string('window.adm-wallpaper-window { background-color: #000000; }');
        const display = Gdk.Display.get_default();
        if (display) {
            Gtk.StyleContext.add_provider_for_display(
                display,
                provider,
                Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
            );
        }

        const picture = new Gtk.Picture({
            content_fit: Gtk.ContentFit.COVER,
            can_shrink: true,
            hexpand: true,
            vexpand: true,
        });

        this._window = new Gtk.ApplicationWindow({
            application: this._app,
            title: this._options.title,
            decorated: false,
            resizable: true,
            default_width: this._options.width,
            default_height: this._options.height,
            css_classes: ['adm-wallpaper-window'],
            child: picture,
        });

        this._player = new VideoPlayer(picture, {
            onFatalError: () => {
                this._exitCode = 1;
                this._app.quit();
            },
        });

        if (this._options.path)
            this._player.load(this._options.path);

        this._window.present();
        this._startStdinLoop();
    }

    _startStdinLoop() {
        const unixStream = new GioUnix.InputStream({
            fd: 0,
            close_fd: false,
        });
        this._stdinStream = new Gio.DataInputStream({
            base_stream: unixStream,
        });
        this._readNextCommand();
    }

    _readNextCommand() {
        if (!this._stdinStream)
            return;

        this._stdinStream.read_line_async(
            GLib.PRIORITY_DEFAULT,
            this._stdinCancellable,
            (stream, result) => {
                try {
                    const [line] = stream.read_line_finish_utf8(result);
                    if (line === null) {
                        this._app.quit();
                        return;
                    }

                    const trimmed = line.trim();
                    if (trimmed)
                        this._handleCommand(trimmed);

                    this._readNextCommand();
                } catch (error) {
                    if (error instanceof GLib.Error &&
                        error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    console.warn(`[auto-dark-mode-renderer] stdin read error: ${error.message}`);
                    this._app.quit();
                }
            },
        );
    }

    _handleCommand(line) {
        let message;
        try {
            message = JSON.parse(line);
        } catch (_error) {
            console.warn(`[auto-dark-mode-renderer] invalid command JSON: ${line}`);
            return;
        }

        switch (message.cmd) {
        case 'load':
            if (typeof message.path === 'string' && message.path)
                this._player?.load(message.path);
            break;
        case 'play':
            this._player?.play();
            break;
        case 'pause':
            this._player?.pause();
            break;
        case 'resize': {
            const width = Number.parseInt(message.width, 10);
            const height = Number.parseInt(message.height, 10);
            if (width > 0 && height > 0 && this._window)
                this._window.set_default_size(width, height);
            break;
        }
        case 'quit':
            this._app.quit();
            break;
        default:
            break;
        }
    }

    _onShutdown() {
        this._stdinCancellable.cancel();
        this._stdinStream = null;
        this._player?.destroy();
        this._player = null;
        this._window = null;
    }
}

const options = parseArgs(ARGV);
const app = new RendererApp(options);
System.exit(app.run());
