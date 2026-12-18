// 声临其境 — 本机音频 IndexedDB 存储与 ObjectURL 生命周期管理
// 将用户导入的本机音频文件存储在浏览器本机 IndexedDB 中，避免撑爆 ST extension_settings JSON；
// 并在关闭「声临其境」时一键释放所有临时 ObjectURL。

const DB_NAME = 'bai_bai_toolkit_immersive_music_db';
const DB_VERSION = 1;
const STORE_NAME = 'local_tracks';
const MAX_LOCAL_AUDIO_BYTES = 50 * 1024 * 1024; // 单首上限 50MB（兼容 FLAC/MP3）

let dbPromise = null;
const activeObjectUrls = new Map();

function idbReq(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('本机音频库读写失败。'));
    });
}

function openLocalMusicDb() {
    if (dbPromise) {
        return dbPromise;
    }
    dbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error('当前环境不支持本机 IndexedDB 存储。'));
            return;
        }
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME, { keyPath: 'key' });
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => {
            dbPromise = null;
            reject(request.error || new Error('无法打开本机音频库。'));
        };
    });
    return dbPromise;
}

function isSupportedAudioFile(file) {
    if (!(file instanceof File)) return false;
    if (file.type && file.type.startsWith('audio/')) return true;
    return /\.(mp3|flac|wav|ogg|m4a|aac|opus|webm)$/i.test(String(file.name || ''));
}

async function saveLocalAudioFile(file, { title = '', artist = '', lrc = '' } = {}) {
    if (!isSupportedAudioFile(file)) {
        throw new Error('请选择受支持的音频文件（mp3 / flac / wav / ogg / m4a / aac）。');
    }
    if (file.size > MAX_LOCAL_AUDIO_BYTES) {
        throw new Error('单个本地音频文件不能超过 50MB。');
    }

    const cleanName = String(file.name || '未命名歌曲').replace(/\.[^.]+$/, '');
    const key = `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const record = {
        key,
        name: file.name,
        title: String(title || cleanName).trim() || cleanName,
        artist: String(artist || '本机音频').trim() || '本机音频',
        lrc: String(lrc || '').trim(),
        type: file.type || 'audio/mpeg',
        size: file.size,
        updatedAt: Date.now(),
        blob: file,
    };

    const db = await openLocalMusicDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    await idbReq(tx.objectStore(STORE_NAME).put(record));
    return record;
}

async function getLocalAudioBlobUrl(key) {
    if (!key) return '';
    if (activeObjectUrls.has(key)) {
        return activeObjectUrls.get(key);
    }
    const db = await openLocalMusicDb();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const record = await idbReq(tx.objectStore(STORE_NAME).get(key));
    if (!record?.blob) {
        return '';
    }
    const url = URL.createObjectURL(record.blob);
    activeObjectUrls.set(key, url);
    return url;
}

async function deleteLocalAudioFile(key) {
    if (!key) return;
    if (activeObjectUrls.has(key)) {
        try {
            URL.revokeObjectURL(activeObjectUrls.get(key));
        } catch {
            // ignore
        }
        activeObjectUrls.delete(key);
    }
    try {
        const db = await openLocalMusicDb();
        const tx = db.transaction(STORE_NAME, 'readwrite');
        await idbReq(tx.objectStore(STORE_NAME).delete(key));
    } catch {
        // ignore
    }
}

function revokeAllLocalAudioUrls() {
    for (const url of activeObjectUrls.values()) {
        try {
            URL.revokeObjectURL(url);
        } catch {
            // ignore
        }
    }
    activeObjectUrls.clear();
}

export {
    deleteLocalAudioFile,
    getLocalAudioBlobUrl,
    revokeAllLocalAudioUrls,
    saveLocalAudioFile,
};
