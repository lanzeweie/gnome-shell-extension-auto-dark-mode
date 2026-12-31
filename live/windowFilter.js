import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Workspace from 'resource:///org/gnome/shell/ui/workspace.js';
import * as WorkspaceThumbnail from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';

/**
 * Hides the off-screen live wallpaper renderer Meta.Window from Alt+Tab, Overview,
 * Dock, and AppSystem. Overrides are installed only while a live wallpaper
 * is active and restored via InjectionManager.clear() on disable().
 */
export class WindowFilter {
    constructor() {
        this._hidden = new Set();
        this._injectionManager = null;
    }

    addWindow(metaWindow) {
        this._hidden.add(metaWindow);
    }

    removeWindow(metaWindow) {
        this._hidden.delete(metaWindow);
    }

    enable() {
        if (this._injectionManager)
            return;

        const hidden = this._hidden;
        this._injectionManager = new InjectionManager();

        this._injectionManager.overrideMethod(
            Shell.Global.prototype,
            'get_window_actors',
            original => function () {
                return original.call(this).filter(actor => !hidden.has(actor.get_meta_window()));
            },
        );

        this._injectionManager.overrideMethod(
            Meta.Display.prototype,
            'get_tab_list',
            original => function (type, workspace) {
                return original.call(this, type, workspace).filter(win => !hidden.has(win));
            },
        );

        this._injectionManager.overrideMethod(
            Workspace.Workspace.prototype,
            '_isOverviewWindow',
            original => function (win) {
                if (hidden.has(win))
                    return false;
                return original.call(this, win);
            },
        );

        this._injectionManager.overrideMethod(
            WorkspaceThumbnail.WorkspaceThumbnail.prototype,
            '_isOverviewWindow',
            original => function (win) {
                if (hidden.has(win.get_meta_window()))
                    return false;
                return original.call(this, win);
            },
        );

        this._injectionManager.overrideMethod(
            Shell.WindowTracker.prototype,
            'get_window_app',
            original => function (win) {
                if (hidden.has(win))
                    return null;
                return original.call(this, win);
            },
        );

        this._injectionManager.overrideMethod(
            Shell.App.prototype,
            'get_windows',
            original => function () {
                return original.call(this).filter(win => !hidden.has(win));
            },
        );

        this._injectionManager.overrideMethod(
            Shell.AppSystem.prototype,
            'get_running',
            original => function () {
                return original.call(this).filter(app => app.get_windows().length > 0);
            },
        );
    }

    disable() {
        this._injectionManager?.clear();
        this._injectionManager = null;
        this._hidden.clear();
    }
}
