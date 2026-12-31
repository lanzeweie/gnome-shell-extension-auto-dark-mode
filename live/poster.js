import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const POSTER_DIR = GLib.build_filenamev([
    GLib.get_user_cache_dir(),
    'auto-dark-mode',
    'posters',
]);
const MAX_CACHED_POSTERS = 32;

function prunePosterCache(keepName) {
    try {
        const dir = Gio.File.new_for_path(POSTER_DIR);
        const enumerator = dir.enumerate_children(
            'standard::name,standard::type,time::modified',
            Gio.FileQueryInfoFlags.NONE,
            null,
        );
        const entries = [];
        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            if (info.get_file_type() !== Gio.FileType.REGULAR)
                continue;
            const name = info.get_name();
            if (!name.endsWith('.jpg'))
                continue;
            entries.push({
                name,
                mtime: info.get_attribute_uint64('time::modified'),
            });
        }
        enumerator.close(null);

        if (entries.length <= MAX_CACHED_POSTERS)
            return;

        entries.sort((a, b) => b.mtime - a.mtime);
        for (const stale of entries.slice(MAX_CACHED_POSTERS)) {
            if (stale.name === keepName)
                continue;
            try {
                dir.get_child(stale.name).delete(null);
            } catch (_error) {
            }
        }
    } catch (_error) {
    }
}

function isCancelled(error) {
    return error instanceof GLib.Error &&
        error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
}

function queryFileSignatureAsync(path, cancellable) {
    const file = Gio.File.new_for_path(path);
    return new Promise((resolve, reject) => {
        file.query_info_async(
            'standard::size,time::modified',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (source, result) => {
                try {
                    const info = source.query_info_finish(result);
                    resolve({
                        size: info.get_size(),
                        mtime: info.get_attribute_uint64('time::modified'),
                    });
                } catch (error) {
                    if (isCancelled(error))
                        reject(error);
                    else
                        resolve(null);
                }
            },
        );
    });
}

function runSubprocessAsync(argv, cancellable) {
    return new Promise((resolve, reject) => {
        let subprocess;
        try {
            subprocess = Gio.Subprocess.new(
                argv,
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
            );
        } catch (_error) {
            resolve(false);
            return;
        }

        subprocess.wait_check_async(cancellable, (proc, result) => {
            try {
                resolve(proc.wait_check_finish(result));
            } catch (error) {
                if (isCancelled(error)) {
                    proc.force_exit();
                    reject(error);
                } else {
                    resolve(false);
                }
            }
        });
    });
}

/**
 * Extracts and caches the first video frame as a JPEG poster so GNOME's static
 * background (Overview, Workspace switcher, Blur my Shell, battery pause, and
 * seamless static-to-live transitions) matches the active video wallpaper.
 */
export async function ensureVideoPosterAsync(videoPath, cancellable = null) {
    if (!videoPath)
        return null;

    const sig = await queryFileSignatureAsync(videoPath, cancellable);
    if (!sig || sig.size <= 0)
        return null;

    GLib.mkdir_with_parents(POSTER_DIR, 0o755);

    const key = `${videoPath}\0${sig.size}\0${sig.mtime}`;
    const hash = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, key, -1);
    const posterPath = GLib.build_filenamev([POSTER_DIR, `${hash}.jpg`]);

    const existing = await queryFileSignatureAsync(posterPath, cancellable);
    if (existing && existing.size > 0)
        return posterPath;

    const tmpPath = `${posterPath}.${GLib.uuid_string_random()}.tmp`;
    const uri = Gio.File.new_for_path(videoPath).get_uri();

    let extracted = false;
    const gstLaunch = GLib.find_program_in_path('gst-launch-1.0');
    if (gstLaunch) {
        extracted = await runSubprocessAsync([
            gstLaunch,
            '-q',
            'uridecodebin',
            `uri=${uri}`,
            '!',
            'videoconvert',
            '!',
            'identity',
            'eos-after=1',
            '!',
            'jpegenc',
            'quality=82',
            '!',
            'filesink',
            `location=${tmpPath}`,
        ], cancellable);
    }

    if (!extracted) {
        const ffmpeg = GLib.find_program_in_path('ffmpeg');
        if (ffmpeg) {
            extracted = await runSubprocessAsync([
                ffmpeg,
                '-nostdin',
                '-loglevel',
                'error',
                '-y',
                '-i',
                videoPath,
                '-frames:v',
                '1',
                '-q:v',
                '2',
                '-f',
                'mjpeg',
                tmpPath,
            ], cancellable);
        }
    }

    const written = extracted ? await queryFileSignatureAsync(tmpPath, cancellable) : null;
    if (!written || written.size <= 0) {
        try {
            Gio.File.new_for_path(tmpPath).delete(null);
        } catch (_error) {
        }
        return null;
    }

    try {
        Gio.File.new_for_path(tmpPath).move(
            Gio.File.new_for_path(posterPath),
            Gio.FileCopyFlags.OVERWRITE,
            null,
            null,
        );
        prunePosterCache(`${hash}.jpg`);
        return posterPath;
    } catch (_error) {
        try {
            Gio.File.new_for_path(tmpPath).delete(null);
        } catch (_cleanupError) {
        }
        return null;
    }
}
