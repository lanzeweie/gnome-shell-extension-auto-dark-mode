import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.jxl']);
export const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mkv', '.mov']);

const TEMP_SUFFIXES = ['.tmp', '.temp', '.part', '.partial', '.swp', '.swo', '.download', '.crdownload'];
const LEGACY_STATE_DIR = GLib.build_filenamev([
    GLib.get_home_dir(), '.config', 'systemd', 'user', 'Auto-dark-mode', 'state',
]);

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

/** Parse "HH:MM" into minutes since midnight; null when invalid. */
export function parseHHMM(text) {
    const match = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(text ?? '');
    if (!match)
        return null;
    return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Work out which scheduled period contains `date`.
 * Returns {mode: 'light'|'dark', key: '<start-date> <mode>'}.
 * The key stays identical for the whole period, including across midnight.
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

/** A key that changes once per rotation interval, aligned to local midnight. */
export function rotationSlotFor(date, intervalMinutes) {
    const minutes = date.getHours() * 60 + date.getMinutes();
    const slot = Math.floor(minutes / intervalMinutes);
    return `${formatDate(date)}#${slot}`;
}

function readTextFile(path) {
    try {
        const [ok, contents] = GLib.file_get_contents(path);
        if (!ok)
            return null;
        return new TextDecoder('utf-8').decode(contents);
    } catch {
        return null;
    }
}

/**
 * Import day/night queues and last-period once from the old systemd timer state,
 * so the extension continues the same shuffle queues instead of reshuffling.
 */
export function migrateLegacyState(settings) {
    if (settings.get_string('day-state') || settings.get_string('night-state') ||
        settings.get_string('last-period'))
        return false;

    let migrated = false;
    for (const [key, fileName] of [['day-state', 'day.json'], ['night-state', 'night.json']]) {
        const text = readTextFile(GLib.build_filenamev([LEGACY_STATE_DIR, fileName]));
        if (!text)
            continue;
        try {
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === 'object' && Array.isArray(parsed.files)) {
                settings.set_string(key, text);
                migrated = true;
            }
        } catch {
            // Ignore an unreadable legacy state; a fresh queue will be created.
        }
    }

    const lastPeriod = readTextFile(GLib.build_filenamev([LEGACY_STATE_DIR, 'last-period']));
    if (lastPeriod) {
        const trimmed = lastPeriod.trim();
        if (trimmed) {
            settings.set_string('last-period', trimmed);
            migrated = true;
        }
    }
    return migrated;
}

function isUsableMedia(file, info, includeVideos) {
    const name = file.get_basename();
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

    try {
        const stream = file.read(null);
        const firstByte = stream.read_bytes(1, null);
        stream.close(null);
        return firstByte.get_size() > 0;
    } catch {
        return false;
    }
}

function scanMedia(directoryPath, {includeVideos = false} = {}) {
    const directory = Gio.File.new_for_path(directoryPath);
    let enumerator;
    try {
        enumerator = directory.enumerate_children(
            'standard::name,standard::type,standard::size',
            Gio.FileQueryInfoFlags.NONE, null);
    } catch (error) {
        console.warn(`[auto-dark-mode] cannot scan ${directoryPath}: ${error.message}`);
        return null;
    }

    const names = [];
    try {
        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            const name = info.get_name();
            if (name && isUsableMedia(directory.get_child(name), info, includeVideos))
                names.push(name);
        }
    } catch (error) {
        console.warn(`[auto-dark-mode] error while scanning ${directoryPath}: ${error.message}`);
        return null;
    } finally {
        enumerator.close(null);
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

export function queueRemaining(stateJson) {
    const state = parseState(stateJson);
    return state && Array.isArray(state.queue) ? state.queue.length : null;
}

/**
 * Pick the next wallpaper (image or video when includeVideos is true) from a
 * directory's no-replacement shuffled queue.
 * Returns {name, path, isVideo, stateJson} or null when nothing usable exists.
 */
export function selectNextMedia(mode, directoryPath, stateJson, {includeVideos = false, now = new Date()} = {}) {
    if (!directoryPath)
        return null;

    const current = scanMedia(directoryPath, {includeVideos});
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
    const snapshotMatches = snapshot.length === current.length && snapshot.every((name, index) => name === current[index]);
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
        updated_at: localIso(now),
    };
    return {
        name: chosen,
        path: GLib.build_filenamev([directoryPath, chosen]),
        isVideo: isVideoFileName(chosen),
        stateJson: JSON.stringify(state),
    };
}

export function selectNextImage(mode, directoryPath, stateJson, now = new Date()) {
    return selectNextMedia(mode, directoryPath, stateJson, {includeVideos: false, now});
}

export class AutoDarkEngine {
    constructor(settings) {
        this._settings = settings;
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._liveStatus = {state: 'off', reason: null, videoName: null};
    }

    dispose() {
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

    _liveMode() {
        return this._settings.get_string('live-wallpaper-mode') === 'mixed' ? 'mixed' : 'pinned';
    }

    _pinnedVideoFor(mode) {
        const key = mode === 'dark' ? 'live-night-video' : 'live-day-video';
        const path = this._settings.get_string(key).trim();
        if (!path || !GLib.file_test(path, GLib.FileTest.IS_REGULAR))
            return null;
        return path;
    }

    _mixedVideoFor(mode) {
        const directoryKey = mode === 'dark' ? 'night-dir' : 'day-dir';
        const stateKey = mode === 'dark' ? 'night-state' : 'day-state';
        const directory = this._settings.get_string(directoryKey);
        if (!directory)
            return null;

        const state = parseState(this._settings.get_string(stateKey));
        if (!state || state.directory !== directory || !isVideoFileName(state.last))
            return null;

        const path = GLib.build_filenamev([directory, state.last]);
        return GLib.file_test(path, GLib.FileTest.IS_REGULAR) ? path : null;
    }

    /**
     * Resolve the live video path that should be active for `mode` (defaults to
     * current GNOME color-scheme), or null when static wallpaper should show.
     */
    resolveLiveVideo(mode = null) {
        if (!this._settings || !this._liveEnabled())
            return null;

        const targetMode = mode ?? this.currentScheme();
        if (this._liveMode() === 'pinned')
            return this._pinnedVideoFor(targetMode);
        return this._mixedVideoFor(targetMode);
    }

    _hasPinnedVideoFor(mode) {
        return this._liveEnabled() && this._liveMode() === 'pinned' &&
            this._pinnedVideoFor(mode) !== null;
    }

    _rotateActive(mode, {imagesOnly = false} = {}) {
        const directoryKey = mode === 'dark' ? 'night-dir' : 'day-dir';
        const stateKey = mode === 'dark' ? 'night-state' : 'day-state';
        const directory = this._settings.get_string(directoryKey);
        if (!directory)
            return false;

        const stateJson = this._settings.get_string(stateKey);
        const includeVideos = !imagesOnly && this._liveEnabled() && this._liveMode() === 'mixed';

        const picked = selectNextMedia(mode, directory, stateJson, {includeVideos, now: new Date()});
        if (!picked)
            return false;

        this._settings.set_string(stateKey, picked.stateJson);
        if (!picked.isVideo) {
            const backgroundKey = mode === 'dark' ? 'picture-uri-dark' : 'picture-uri';
            this._background.set_string(backgroundKey, Gio.File.new_for_path(picked.path).get_uri());
            console.log(`[auto-dark-mode] ${mode} static wallpaper -> ${picked.name}`);
        } else {
            console.log(`[auto-dark-mode] ${mode} live wallpaper -> ${picked.name}`);
        }
        return true;
    }

    run({forceSync = false, forceRotate = false} = {}) {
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
            const imagesOnly = this._hasPinnedVideoFor(active);
            if (this._rotateActive(active, {imagesOnly}))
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
            const pinnedLive = this._hasPinnedVideoFor(active);
            const activeStateKey = active === 'dark' ? 'night-state' : 'day-state';
            if (rotateOn && !pinnedLive)
                rotated = this._rotateActive(active);
            else if (pinnedLive && !this._settings.get_string(activeStateKey))
                rotated = this._rotateActive(active, {imagesOnly: true});
            console.log(`[auto-dark-mode] period ${scheduled.key} -> ${scheduled.mode} theme` +
                (rotated ? ' + wallpaper' : ''));
        } else {
            active = this.currentScheme();
            const pinnedLive = this._hasPinnedVideoFor(active);
            if (rotateOn && !pinnedLive && slot !== this._settings.get_string('last-rotation'))
                rotated = this._rotateActive(active);
        }

        if (rotated)
            this._settings.set_string('last-rotation', slot);

        // Seed the other slot once so both modes always have a ready static fallback.
        const other = active === 'dark' ? 'light' : 'dark';
        const otherStateKey = other === 'dark' ? 'night-state' : 'day-state';
        if (!this._settings.get_string(otherStateKey))
            this._rotateActive(other, {imagesOnly: true});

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
            return liveSuffix ? `已暂停 · ${liveSuffix}` : '已暂停';

        const scheduledLabel = scheduled.mode === 'dark' ? '夜间时段' : '日间时段';
        const activeLabel = active === 'dark' ? '深色' : '浅色';

        if (liveSuffix)
            return `${scheduledLabel} · ${activeLabel} · ${liveSuffix}`;

        const stateKey = active === 'dark' ? 'night-state' : 'day-state';
        const remaining = queueRemaining(this._settings.get_string(stateKey));
        let suffix = '';
        if (remaining !== null) {
            suffix = remaining > 0
                ? ` · 本轮剩 ${remaining} 张`
                : ' · 本轮已轮完';
        }
        return `${scheduledLabel} · 当前${activeLabel}${suffix}`;
    }

    _formatLiveSuffix(liveStatus) {
        if (!liveStatus || liveStatus.state === 'off')
            return '';
        if (liveStatus.state === 'playing')
            return '动态壁纸播放中';
        if (liveStatus.state === 'paused') {
            if (liveStatus.reason === 'battery')
                return '动态暂停（电池）';
            if (liveStatus.reason === 'fullscreen')
                return '动态暂停（全屏/最大化）';
            return '动态已暂停';
        }
        return '';
    }
}
