import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Workspace from 'resource:///org/gnome/shell/ui/workspace.js';
import * as WorkspaceThumbnail from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';

/**
 * Lazily hides the off-screen mpv wallpaper Meta.Window from Alt+Tab,
 * Overview, Dock, and AppSystem. Hooks are installed only while a live
 * wallpaper is active and fully restored in reverse order on disable().
 */
export class WindowFilter {
    constructor() {
        this._hidden = new Set();
        this._originals = [];
        this._enabled = false;
    }

    addWindow(metaWindow) {
        if (metaWindow)
            this._hidden.add(metaWindow);
    }

    removeWindow(metaWindow) {
        this._hidden.delete(metaWindow);
    }

    _override(obj, method, replacement) {
        const original = obj?.[method];
        if (typeof original !== 'function')
            return;
        this._originals.push([obj, method, original]);
        obj[method] = replacement(original);
    }

    enable() {
        if (this._enabled)
            return;
        this._enabled = true;

        const hidden = this._hidden;

        this._override(global, 'get_window_actors', original => function () {
            return original.call(this).filter(actor => {
                const win = actor.get_meta_window();
                return !hidden.has(win);
            });
        });

        this._override(Meta.Display.prototype, 'get_tab_list', original => function (type, workspace) {
            return original.call(this, type, workspace).filter(win => !hidden.has(win));
        });

        this._override(Workspace.Workspace.prototype, '_isOverviewWindow', original => function (win) {
            if (hidden.has(win))
                return false;
            return original.call(this, win);
        });

        this._override(
            WorkspaceThumbnail.WorkspaceThumbnail.prototype,
            '_isOverviewWindow',
            original => function (win) {
                if (hidden.has(win))
                    return false;
                return original.call(this, win);
            },
        );

        this._override(Shell.WindowTracker.prototype, 'get_window_app', original => function (win) {
            if (hidden.has(win))
                return null;
            return original.call(this, win);
        });

        this._override(Shell.App.prototype, 'get_windows', original => function () {
            return original.call(this).filter(win => !hidden.has(win));
        });

        this._override(Shell.AppSystem.prototype, 'get_running', original => function () {
            return original.call(this).filter(app => app.get_windows().length > 0);
        });
    }

    disable() {
        if (!this._enabled) {
            this._hidden.clear();
            return;
        }
        for (let i = this._originals.length - 1; i >= 0; i--) {
            const [obj, method, original] = this._originals[i];
            obj[method] = original;
        }
        this._originals = [];
        this._hidden.clear();
        this._enabled = false;
    }
}
