import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {gettext as _, ngettext} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ensureVideoPosterAsync} from './live/poster.js';

export const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.jxl']);
export const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mkv', '.mov']);

const TEMP_SUFFIXES = ['.tmp', '.temp', '.part', '.partial', '.swp', '.swo', '.download', '.crdownload'];
const SCAN_BATCH_SIZE = 64;
const SCAN_ATTRIBUTES = 'standard::name,standard::type,standard::size,access::can-read';

function pad2(value) {
    return String(value).padStart(2, '0');
}

function formatDate(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function localIso(date) {
    const offsetMinutes = -date.getTimezoneOffset();
    const sign = offsetMinutes >= 0 ? '+' : '-';
    const abs = Math.abs(offsetMinutes);
    return `${formatDate(date)}T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}` +
        `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

function extensionOf(name) {
    const lower = (name ?? '').toLowerCase();
    const dot = lower.lastIndexOf('.');
    return dot >= 0 ? lower.slice(dot) : '';
}

export function isVideoFileName(name) {
    return VIDEO_EXTENSIONS.has(extensionOf(name));
}

export function parseHHMM(text) {
    const match = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(text ?? '');
    if (!match)
        return null;
    return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Determine which scheduled period contains `date`.
 * The returned key stays stable across midnight for the entire period.
 */
export function periodFor(date, dayStart, nightStart) {
    const minutes = date.getHours() * 60 + date.getMinutes();
    const boundaries = [
        {start: dayStart, mode: 'light'},
        {start: nightStart, mode: 'dark'},
    ].sort((a, b) => a.start - b.start);

    let chosen = null;
    for (const boundary of boundaries) {
        if (boundary.start <= minutes)
            chosen = boundary;
    }

    let dayOffset = 0;
    if (chosen === null) {
        chosen = boundaries[boundaries.length - 1];
        dayOffset = -1;
    }

    const keyDate = new Date(date.getFullYear(), date.getMonth(), date.getDate() + dayOffset);
    return {mode: chosen.mode, key: `${formatDate(keyDate)} ${chosen.mode}`};
}

export function rotationSlotFor(date, intervalMinutes) {
    const minutes = date.getHours() * 60 + date.getMinutes();
    const slot = Math.floor(minutes / intervalMinutes);
    return `${formatDate(date)}#${slot}`;
}

function isCancelled(error) {
    return error instanceof GLib.Error &&
        error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
}

function isRegularFileAsync(path, cancellable) {
    const file = Gio.File.new_for_path(path);
    return new Promise((resolve, reject) => {
        file.query_info_async(
            'standard::type,standard::size',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (source, result) => {
                try {
                    const info = source.query_info_finish(result);
                    resolve(
                        info.get_file_type() === Gio.FileType.REGULAR &&
                        info.get_size() > 0,
                    );
                } catch (error) {
                    if (isCancelled(error))
                        reject(error);
                    else
                        resolve(false);
                }
            },
        );
    });
}

function enumerateChildrenAsync(directory, cancellable) {
    return new Promise((resolve, reject) => {
        directory.enumerate_children_async(
            SCAN_ATTRIBUTES,
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (source, result) => {
                try {
                    resolve(source.enumerate_children_finish(result));
                } catch (error) {
                    reject(error);
                }
            },
        );
    });
}

function nextFilesAsync(enumerator, count, cancellable) {
    return new Promise((resolve, reject) => {
        enumerator.next_files_async(
            count,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (source, result) => {
                try {
                    resolve(source.next_files_finish(result));
                } catch (error) {
                    reject(error);
                }
            },
        );
    });
}

function closeEnumeratorAsync(enumerator) {
    return new Promise(resolve => {
        enumerator.close_async(GLib.PRIORITY_DEFAULT, null, (source, result) => {
            try {
                source.close_finish(result);
            } catch {
                // Closing an already-cancelled enumerator can fail safely.
            }
            resolve();
        });
    });
}

function isUsableMediaInfo(info, includeVideos) {
    const name = info.get_name();
    if (!name || name.startsWith('.') || name.startsWith('~') || name.endsWith('~'))
        return false;

    const lower = name.toLowerCase();
    const extension = extensionOf(lower);
    const allowed = IMAGE_EXTENSIONS.has(extension) ||
        (includeVideos && VIDEO_EXTENSIONS.has(extension));
    if (!allowed)
        return false;
    if (TEMP_SUFFIXES.some(suffix => lower.endsWith(suffix)))
        return false;
    if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() <= 0)
        return false;
    if (info.has_attribute('access::can-read') && !info.get_attribute_boolean('access::can-read'))
        return false;

    return true;
}

async function scanMediaAsync(directoryPath, {includeVideos = false, cancellable = null} = {}) {
    const directory = Gio.File.new_for_path(directoryPath);
    let enumerator;
    try {
        enumerator = await enumerateChildrenAsync(directory, cancellable);
    } catch (error) {
        if (isCancelled(error))
            throw error;
        console.warn(`[auto-dark-mode] cannot scan ${directoryPath}: ${error.message}`);
        return null;
    }

    const names = [];
    try {
        while (true) {
            const infos = await nextFilesAsync(enumerator, SCAN_BATCH_SIZE, cancellable);
            if (infos.length === 0)
                break;
            for (const info of infos) {
                if (isUsableMediaInfo(info, includeVideos))
                    names.push(info.get_name());
            }
        }
    } catch (error) {
        if (isCancelled(error))
            throw error;
        console.warn(`[auto-dark-mode] error while scanning ${directoryPath}: ${error.message}`);
        return null;
    } finally {
        await closeEnumeratorAsync(enumerator);
    }

    names.sort();
    return names;
}

function shuffleInPlace(items) {
    for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [items[i], items[j]] = [items[j], items[i]];
    }
}

function parseState(text) {
    if (!text)
        return null;
    try {
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

function queueRemaining(stateJson) {
    const state = parseState(stateJson);
    return state && Array.isArray(state.queue) ? state.queue.length : null;
}

async function selectNextMediaAsync(mode, directoryPath, stateJson, {includeVideos = false, cancellable = null} = {}) {
    if (!directoryPath)
        return null;

    const current = await scanMediaAsync(directoryPath, {includeVideos, cancellable});
    if (current === null)
        return null;
    if (current.length === 0) {
        console.warn(`[auto-dark-mode] skip ${mode}: no readable wallpapers in ${directoryPath}`);
        return null;
    }

    const old = parseState(stateJson);
    const previousLast = typeof old?.last === 'string' ? old.last : '';
    const snapshot = Array.isArray(old?.files) ? old.files.filter(item => typeof item === 'string') : [];
    let queue = Array.isArray(old?.queue) ? old.queue.filter(item => typeof item === 'string') : [];

    const currentSet = new Set(current);
    const queueValid = queue.length === new Set(queue).size && queue.every(name => currentSet.has(name));
    const snapshotMatches = snapshot.length === current.length &&
        snapshot.every((name, index) => name === current[index]);
    if (!snapshotMatches || !queueValid)
        queue = [];

    if (queue.length === 0) {
        const pool = [...current];
        shuffleInPlace(pool);
        if (pool.length > 1 && pool[0] === previousLast)
            [pool[0], pool[1]] = [pool[1], pool[0]];
        queue = pool;
    }

    const chosen = queue.shift();
    const state = {
        mode,
        directory: directoryPath,
        files: current,
        queue,
        last: chosen,
        updated_at: localIso(new Date()),
    };
    return {
        name: chosen,
        path: GLib.build_filenamev([directoryPath, chosen]),
        isVideo: isVideoFileName(chosen),
        stateJson: JSON.stringify(state),
    };
}

export class AutoDarkEngine {
    constructor(settings) {
        this._settings = settings;
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._cancellable = new Gio.Cancellable();
        this._liveStatus = {state: 'off', reason: null};
        this._runPromise = null;
        this._pendingRun = null;
    }

    dispose() {
        this._cancellable.cancel();
        this._cancellable = null;
        this._pendingRun = null;
        this._runPromise = null;
        this._settings = null;
        this._interface = null;
        this._background = null;
    }

    _timeBounds() {
        const dayStart = parseHHMM(this._settings.get_string('day-start')) ?? 7 * 60;
        let nightStart = parseHHMM(this._settings.get_string('night-start')) ?? 22 * 60;
        if (nightStart === dayStart)
            nightStart = (dayStart + 12 * 60) % 1440;
        return {dayStart, nightStart};
    }

    currentScheme() {
        return this._interface.get_string('color-scheme') === 'prefer-dark' ? 'dark' : 'light';
    }

    _setColorScheme(mode) {
        this._interface.set_string('color-scheme', mode === 'dark' ? 'prefer-dark' : 'default');
    }

    _liveEnabled() {
        return this._settings.get_boolean('live-wallpaper-enabled');
    }

    _directoryKey(mode) {
        return mode === 'dark' ? 'night-dir' : 'day-dir';
    }

    _stateKey(mode) {
        return mode === 'dark' ? 'night-state' : 'day-state';
    }

    async _currentEntryValid(mode) {
        const directory = this._settings.get_string(this._directoryKey(mode));
        if (!directory)
            return true;

        const state = parseState(this._settings.get_string(this._stateKey(mode)));
        if (!state || state.directory !== directory || typeof state.last !== 'string' || !state.last)
            return false;

        if (!this._liveEnabled() && isVideoFileName(state.last))
            return false;

        const path = GLib.build_filenamev([directory, state.last]);
        return isRegularFileAsync(path, this._cancellable);
    }

    async _applyVideoPoster(mode, videoPath) {
        const posterPath = await ensureVideoPosterAsync(videoPath, this._cancellable);
        if (!posterPath || !this._background)
            return;

        const backgroundKey = mode === 'dark' ? 'picture-uri-dark' : 'picture-uri';
        const posterUri = Gio.File.new_for_path(posterPath).get_uri();
        if (this._background.get_string(backgroundKey) !== posterUri)
            this._background.set_string(backgroundKey, posterUri);
    }

    async resolveLiveVideo(mode = null) {
        if (!this._settings || !this._liveEnabled())
            return null;

        const targetMode = mode ?? this.currentScheme();
        const directory = this._settings.get_string(this._directoryKey(targetMode));
        if (!directory)
            return null;

        const state = parseState(this._settings.get_string(this._stateKey(targetMode)));
        if (!state || state.directory !== directory || !isVideoFileName(state.last))
            return null;

        const path = GLib.build_filenamev([directory, state.last]);
        try {
            const exists = await isRegularFileAsync(path, this._cancellable);
            if (!exists)
                return null;
            await this._applyVideoPoster(targetMode, path);
            return path;
        } catch (error) {
            if (isCancelled(error))
                return null;
            throw error;
        }
    }

    async _rotateActive(mode) {
        const directory = this._settings.get_string(this._directoryKey(mode));
        if (!directory)
            return false;

        const stateKey = this._stateKey(mode);
        const stateJson = this._settings.get_string(stateKey);
        const picked = await selectNextMediaAsync(mode, directory, stateJson, {
            includeVideos: this._liveEnabled(),
            cancellable: this._cancellable,
        });
        if (!picked || !this._settings)
            return false;

        this._settings.set_string(stateKey, picked.stateJson);
        if (picked.isVideo) {
            await this._applyVideoPoster(mode, picked.path);
        } else {
            const backgroundKey = mode === 'dark' ? 'picture-uri-dark' : 'picture-uri';
            this._background.set_string(backgroundKey, Gio.File.new_for_path(picked.path).get_uri());
        }
        return true;
    }

    run({forceSync = false, forceRotate = false} = {}) {
        if (!this._settings)
            return Promise.resolve();

        if (this._runPromise) {
            if (!this._pendingRun) {
                this._pendingRun = {forceSync, forceRotate};
            } else {
                this._pendingRun.forceSync ||= forceSync;
                this._pendingRun.forceRotate ||= forceRotate;
            }
            return this._runPromise;
        }

        this._runPromise = this._drainRuns({forceSync, forceRotate});
        return this._runPromise;
    }

    async _drainRuns(initial) {
        let next = initial;
        try {
            while (next && this._settings && !this._cancellable.is_cancelled()) {
                await this._runOnce(next);
                next = this._pendingRun;
                this._pendingRun = null;
            }
        } catch (error) {
            if (!isCancelled(error))
                console.error(`[auto-dark-mode] engine error: ${error.message}`);
        } finally {
            this._runPromise = null;
            this._pendingRun = null;
        }
    }

    async _runOnce({forceSync = false, forceRotate = false}) {
        if (!this._settings)
            return;

        const enabled = this._settings.get_boolean('enabled');
        if (!enabled && !forceSync && !forceRotate) {
            this.refreshStatus();
            return;
        }

        const now = new Date();
        const {dayStart, nightStart} = this._timeBounds();
        const scheduled = periodFor(now, dayStart, nightStart);
        const interval = Math.max(5, this._settings.get_int('rotate-interval-minutes') || 30);
        const slot = rotationSlotFor(now, interval);
        const rotateOn = this._settings.get_boolean('rotate-wallpaper');

        if (forceRotate && !forceSync) {
            const active = this.currentScheme();
            if (await this._rotateActive(active) && this._settings)
                this._settings.set_string('last-rotation', slot);
            this.refreshStatus();
            return;
        }

        let active;
        let rotated = false;
        const lastPeriod = this._settings.get_string('last-period');

        if (forceSync || lastPeriod !== scheduled.key) {
            this._setColorScheme(scheduled.mode);
            this._settings.set_string('last-period', scheduled.key);
            active = scheduled.mode;
            if (rotateOn || !(await this._currentEntryValid(active)))
                rotated = await this._rotateActive(active);
        } else {
            active = this.currentScheme();
            const dueBySlot = rotateOn && slot !== this._settings.get_string('last-rotation');
            const needsRecovery = !(await this._currentEntryValid(active));
            if (dueBySlot || needsRecovery)
                rotated = await this._rotateActive(active);
        }

        if (!this._settings)
            return;

        if (rotated)
            this._settings.set_string('last-rotation', slot);

        // Seed the opposite mode once so both themes start with a ready wallpaper.
        const other = active === 'dark' ? 'light' : 'dark';
        if (!this._settings.get_string(this._stateKey(other)))
            await this._rotateActive(other);

        this.refreshStatus();
    }

    refreshStatus(liveStatus = null) {
        if (!this._settings)
            return;
        if (liveStatus)
            this._liveStatus = liveStatus;

        const now = new Date();
        const {dayStart, nightStart} = this._timeBounds();
        const scheduled = periodFor(now, dayStart, nightStart);
        const active = this.currentScheme();
        const status = this._buildStatus(active, scheduled, this._liveStatus);
        if (this._settings.get_string('status-text') !== status)
            this._settings.set_string('status-text', status);
    }

    _buildStatus(active, scheduled, liveStatus) {
        const liveSuffix = this._formatLiveSuffix(liveStatus);

        if (!this._settings.get_boolean('enabled'))
            return liveSuffix ? `${_('Paused')} · ${liveSuffix}` : _('Paused');

        const scheduledLabel = scheduled.mode === 'dark' ? _('Night') : _('Day');
        const activeLabel = active === 'dark' ? _('Dark') : _('Light');

        if (liveSuffix)
            return `${scheduledLabel} · ${activeLabel} · ${liveSuffix}`;

        const remaining = queueRemaining(this._settings.get_string(this._stateKey(active)));
        let suffix = '';
        if (remaining !== null) {
            suffix = remaining > 0
                ? ` · ${ngettext('%d left', '%d left', remaining).replace('%d', String(remaining))}`
                : ` · ${_('Round complete')}`;
        }
        return `${scheduledLabel} · ${activeLabel}${suffix}`;
    }

    _formatLiveSuffix(liveStatus) {
        if (!liveStatus || liveStatus.state === 'off')
            return '';
        if (liveStatus.state === 'playing')
            return _('Live playing');
        if (liveStatus.state === 'paused') {
            if (liveStatus.reason === 'battery')
                return _('Live paused (battery)');
            if (liveStatus.reason === 'fullscreen')
                return _('Live paused (covered)');
            return _('Live paused');
        }
        return '';
    }
}
