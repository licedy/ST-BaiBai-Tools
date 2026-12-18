// 声临其境（沉浸听歌）— 多源音乐 API 客户端
// 支持：
// 1. 标准网易云协议接口（NeteaseCloudMusicApi / api-enhanced，如用户自建的 Vercel / Zeabur / 本地节点）：
//    - 关键词搜歌（/cloudsearch 降级 /search）
//    - 二维码扫码登录（/login/qr/key -> /login/qr/create -> /login/qr/check）与 Cookie 登录
//    - 读取登录账号歌单（/user/playlist）与任意公开歌单（/playlist/detail + /playlist/track/all）
//    - 按音质解析播放直链（/song/url/v1 附带 cookie + 可选国内 realIP 防海外版权灰）
//    - 拉取 LRC 逐句歌词（/lyric）
// 2. Meting 兼容公共接口（免登录搜歌 / 读取公开歌单 / 歌词）
import {
    normalizeApiBaseUrl,
    normalizeNeteaseCookie,
    normalizeQuality,
    normalizeTrack,
    parseNeteasePlaylistId,
} from './immersiveMusicCore.js';

const DEFAULT_CN_REAL_IP = '116.25.146.177';
const REQUEST_TIMEOUT_MS = 12_000;

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
        const response = await fetch(url, {
            ...options,
            signal: controller?.signal,
        });
        const text = await response.text();
        let data = null;
        try {
            data = JSON.parse(text);
        } catch {
            data = { rawText: text };
        }
        if (!response.ok) {
            const errMsg = data?.message || data?.msg || `HTTP ${response.status}`;
            throw new Error(errMsg);
        }
        return data;
    } catch (error) {
        if (error?.name === 'AbortError') {
            throw new Error('接口请求超时，请检查网络或 API 地址是否可访问。');
        }
        throw error;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

async function fetchTextWithTimeout(url, timeoutMs = REQUEST_TIMEOUT_MS) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
        const response = await fetch(url, { signal: controller?.signal });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        return await response.text();
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/**
 * 调用标准网易云 API 节点。
 * - 有 cookie 时通过 POST JSON body 透传 cookie，彻底规避手机/跨域浏览器拦截第三方 Set-Cookie 问题；
 * - 勾选海外部署防地域限制时自动附带国内 realIP 参数。
 */
async function callNeteaseApi(baseUrl, endpoint, params = {}, { cookie = '', realIpEnabled = true, forcePost = false } = {}) {
    const base = normalizeApiBaseUrl(baseUrl);
    if (!base) {
        throw new Error('请先在设置中填写网易云 API 地址。');
    }

    const query = new URLSearchParams();
    query.set('timestamp', String(Date.now()));
    if (realIpEnabled) {
        query.set('realIP', DEFAULT_CN_REAL_IP);
    }

    const normalizedCookie = normalizeNeteaseCookie(cookie);
    const usePost = forcePost || Boolean(normalizedCookie);

    if (usePost) {
        const url = `${base}${endpoint}?${query.toString()}`;
        const body = { ...params };
        if (normalizedCookie) {
            body.cookie = normalizedCookie;
        }
        return await fetchJsonWithTimeout(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== '') {
            query.set(k, String(v));
        }
    }
    const url = `${base}${endpoint}?${query.toString()}`;
    return await fetchJsonWithTimeout(url, { method: 'GET' });
}

function mapNeteaseSongToTrack(song) {
    if (!song || !song.id) return null;
    const artists = Array.isArray(song.ar)
        ? song.ar.map(a => a?.name).filter(Boolean).join(' / ')
        : Array.isArray(song.artists)
            ? song.artists.map(a => a?.name).filter(Boolean).join(' / ')
            : '未知歌手';
    const albumObj = song.al || song.album || {};
    const durationMs = Number(song.dt || song.duration || 0);
    return normalizeTrack({
        id: `netease_${song.id}`,
        source: 'netease',
        songId: String(song.id),
        title: String(song.name || '未命名曲目').trim(),
        artist: artists || '未知歌手',
        album: String(albumObj.name || '').trim(),
        cover: String(albumObj.picUrl || '').replace(/^http:\/\//i, 'https://'),
        duration: durationMs > 0 ? Math.round(durationMs / 1000) : 0,
        fee: Number(song.fee || 0),
    });
}

function mapMetingItemToTrack(item, index = 0) {
    if (!item || typeof item !== 'object') return null;
    const title = String(item.name || item.title || '').trim();
    if (!title) return null;
    const rawId = item.id || item.song_id || `${Date.now()}_${index}`;
    return normalizeTrack({
        id: `meting_${rawId}`,
        source: 'meting',
        songId: String(rawId),
        title,
        artist: String(item.artist || item.author || '未知歌手').trim(),
        album: String(item.album || '').trim(),
        cover: String(item.pic || item.cover || '').replace(/^http:\/\//i, 'https://'),
        url: String(item.url || '').replace(/^http:\/\//i, 'https://'),
        lrcUrl: String(item.lrc || '').replace(/^http:\/\//i, 'https://'),
    });
}

async function testApiConnection({ mode = 'netease', baseUrl = '', cookie = '', realIpEnabled = true } = {}) {
    const base = normalizeApiBaseUrl(baseUrl);
    if (mode === 'local') {
        return { ok: true, message: '当前为纯本地/伴侣模式，无需外部接口。' };
    }
    if (!base) {
        return { ok: false, message: '请先填写 API 地址。' };
    }

    if (mode === 'meting') {
        const sep = base.includes('?') ? '&' : '?';
        const data = await fetchJsonWithTimeout(`${base}${sep}server=netease&type=search&id=${encodeURIComponent('晴天')}`);
        if (Array.isArray(data) && data.length > 0) {
            return { ok: true, message: `Meting 接口连通正常（试搜返回 ${data.length} 首）。` };
        }
        return { ok: false, message: '接口可访问，但未返回标准 Meting 歌曲列表，请检查地址格式。' };
    }

    // 标准网易云 API 连通性 + 登录态检测
    const searchRes = await callNeteaseApi(base, '/cloudsearch', { keywords: '晴天', limit: 1 }, { realIpEnabled });
    const songs = searchRes?.result?.songs;
    if (!Array.isArray(songs)) {
        return { ok: false, message: '接口返回异常，请确认地址为标准 NeteaseCloudMusicApi 服务。' };
    }

    if (normalizeNeteaseCookie(cookie)) {
        try {
            const account = await fetchNeteaseLoginStatus({ baseUrl: base, cookie, realIpEnabled });
            if (account.loggedIn) {
                const vipText = account.vipType > 0 ? 'VIP 有效' : '普通账号';
                return {
                    ok: true,
                    message: `接口连通正常！已登录：${account.nickname}（${vipText}）`,
                    account,
                };
            }
            return {
                ok: true,
                message: '接口连通正常，但当前登录凭证已失效，请重新扫码或更新 Cookie。',
                account,
            };
        } catch {
            return { ok: true, message: '接口连通正常（登录态检查失败，可稍后重试）。' };
        }
    }

    return { ok: true, message: '网易云 API 连通正常！可搜歌/读公开歌单，登录后可听 VIP 歌曲。' };
}

async function fetchNeteaseLoginStatus({ baseUrl, cookie, realIpEnabled = true }) {
    const normalizedCookie = normalizeNeteaseCookie(cookie);
    if (!normalizedCookie) {
        return { loggedIn: false, userId: '', nickname: '', avatarUrl: '', vipType: 0 };
    }
    const res = await callNeteaseApi(baseUrl, '/login/status', {}, { cookie: normalizedCookie, realIpEnabled, forcePost: true });
    const profile = res?.data?.profile || res?.profile;
    const account = res?.data?.account || res?.account;
    if (!profile || !profile.userId) {
        return { loggedIn: false, userId: '', nickname: '', avatarUrl: '', vipType: 0 };
    }
    return {
        loggedIn: true,
        userId: String(profile.userId),
        nickname: String(profile.nickname || '网易云用户'),
        avatarUrl: String(profile.avatarUrl || '').replace(/^http:\/\//i, 'https://'),
        vipType: Number(profile.vipType ?? account?.vipType ?? 0),
    };
}

async function createNeteaseQrLogin({ baseUrl, realIpEnabled = true }) {
    const keyRes = await callNeteaseApi(baseUrl, '/login/qr/key', {}, { realIpEnabled });
    const key = keyRes?.data?.unikey || keyRes?.unikey;
    if (!key) {
        throw new Error('未能获取二维码 key，请检查网易云 API 地址。');
    }
    const createRes = await callNeteaseApi(
        baseUrl,
        '/login/qr/create',
        { key, qrimg: 'true' },
        { realIpEnabled },
    );
    const qrimg = createRes?.data?.qrimg || '';
    const qrurl = createRes?.data?.qrurl || '';
    if (!qrimg && !qrurl) {
        throw new Error('生成二维码失败，请稍后重试。');
    }
    return { key, qrimg, qrurl };
}

async function checkNeteaseQrStatus({ baseUrl, key, realIpEnabled = true }) {
    const res = await callNeteaseApi(baseUrl, '/login/qr/check', { key }, { realIpEnabled });
    return {
        code: Number(res?.code || 0),
        message: String(res?.message || ''),
        cookie: String(res?.cookie || ''),
    };
}

async function searchOnlineSongs({ mode = 'netease', baseUrl = '', keywords = '', limit = 20, cookie = '', realIpEnabled = true } = {}) {
    const kw = String(keywords || '').trim();
    if (!kw) return [];

    if (mode === 'meting') {
        const base = normalizeApiBaseUrl(baseUrl);
        if (!base) throw new Error('请先填写 Meting API 地址。');
        const sep = base.includes('?') ? '&' : '?';
        const list = await fetchJsonWithTimeout(`${base}${sep}server=netease&type=search&id=${encodeURIComponent(kw)}`);
        if (!Array.isArray(list)) return [];
        return list.slice(0, limit).map(mapMetingItemToTrack).filter(Boolean);
    }

    if (mode === 'netease') {
        let songs = [];
        try {
            const res = await callNeteaseApi(baseUrl, '/cloudsearch', { keywords: kw, limit, type: 1 }, { cookie, realIpEnabled });
            songs = res?.result?.songs || [];
        } catch {
            const fallback = await callNeteaseApi(baseUrl, '/search', { keywords: kw, limit, type: 1 }, { cookie, realIpEnabled });
            songs = fallback?.result?.songs || [];
        }
        return songs.map(mapNeteaseSongToTrack).filter(Boolean);
    }

    return [];
}

async function fetchNeteaseUserPlaylists({ baseUrl, userId, cookie, realIpEnabled = true }) {
    if (!userId) return [];
    const res = await callNeteaseApi(
        baseUrl,
        '/user/playlist',
        { uid: userId, limit: 50 },
        { cookie, realIpEnabled },
    );
    const playlists = Array.isArray(res?.playlist) ? res.playlist : [];
    return playlists.map(pl => ({
        id: String(pl.id),
        name: String(pl.name || '未命名歌单'),
        trackCount: Number(pl.trackCount || 0),
        cover: String(pl.coverImgUrl || '').replace(/^http:\/\//i, 'https://'),
        creator: String(pl.creator?.nickname || ''),
    }));
}

async function fetchOnlinePlaylistTracks({ mode = 'netease', baseUrl = '', playlistInput = '', cookie = '', realIpEnabled = true } = {}) {
    const playlistId = parseNeteasePlaylistId(playlistInput);
    if (!playlistId) {
        throw new Error('请输入有效的网易云歌单 ID 或歌单分享链接。');
    }

    if (mode === 'meting') {
        const base = normalizeApiBaseUrl(baseUrl);
        if (!base) throw new Error('请先填写 Meting API 地址。');
        const sep = base.includes('?') ? '&' : '?';
        const list = await fetchJsonWithTimeout(`${base}${sep}server=netease&type=playlist&id=${encodeURIComponent(playlistId)}`);
        if (!Array.isArray(list)) {
            throw new Error('未能从 Meting 接口读取该歌单，请确认歌单为公开状态。');
        }
        return {
            name: `网易云歌单 #${playlistId}`,
            tracks: list.map(mapMetingItemToTrack).filter(Boolean),
        };
    }

    if (mode === 'netease') {
        let playlistName = `网易云歌单 #${playlistId}`;
        let detailTracks = [];
        try {
            const detail = await callNeteaseApi(baseUrl, '/playlist/detail', { id: playlistId }, { cookie, realIpEnabled });
            if (detail?.playlist?.name) {
                playlistName = String(detail.playlist.name);
            }
            if (Array.isArray(detail?.playlist?.tracks)) {
                detailTracks = detail.playlist.tracks;
            }
        } catch {
            // ignore detail error and try track/all directly
        }

        let songs = [];
        try {
            const allRes = await callNeteaseApi(
                baseUrl,
                '/playlist/track/all',
                { id: playlistId, limit: 150, offset: 0 },
                { cookie, realIpEnabled },
            );
            songs = Array.isArray(allRes?.songs) ? allRes.songs : [];
        } catch {
            songs = detailTracks;
        }
        if (songs.length === 0 && detailTracks.length > 0) {
            songs = detailTracks;
        }
        return {
            name: playlistName,
            tracks: songs.map(mapNeteaseSongToTrack).filter(Boolean),
        };
    }

    throw new Error('当前为本地模式，请切换到网易云 API 或 Meting 模式后再读取在线歌单。');
}

async function resolveOnlineSongUrl({ mode = 'netease', baseUrl = '', track, quality = 'exhigh', cookie = '', realIpEnabled = true } = {}) {
    if (!track) return { url: '', isTrial: false };

    if (track.source === 'url') {
        return { url: track.url, isTrial: false };
    }

    if (track.source === 'meting' || mode === 'meting') {
        if (track.url) {
            return { url: track.url, isTrial: false };
        }
        const base = normalizeApiBaseUrl(baseUrl);
        if (!base || !track.songId) return { url: '', isTrial: false };
        const sep = base.includes('?') ? '&' : '?';
        return { url: `${base}${sep}server=netease&type=url&id=${encodeURIComponent(track.songId)}`, isTrial: false };
    }

    if (track.source === 'netease' && track.songId) {
        const level = normalizeQuality(quality);
        let item = null;
        try {
            const res = await callNeteaseApi(
                baseUrl,
                '/song/url/v1',
                { id: track.songId, level },
                { cookie, realIpEnabled },
            );
            item = Array.isArray(res?.data) ? res.data[0] : null;
        } catch {
            // 降级旧接口 /song/url
        }

        if (!item?.url) {
            const fallback = await callNeteaseApi(
                baseUrl,
                '/song/url',
                { id: track.songId },
                { cookie, realIpEnabled },
            );
            item = Array.isArray(fallback?.data) ? fallback.data[0] : null;
        }

        const url = String(item?.url || '').replace(/^http:\/\//i, 'https://');
        const isTrial = Boolean(item?.freeTrialInfo && (item.freeTrialInfo.end || item.freeTrialInfo.start !== undefined));
        return { url, isTrial };
    }

    return { url: track.url || '', isTrial: false };
}

async function fetchOnlineSongLyric({ mode = 'netease', baseUrl = '', track, cookie = '', realIpEnabled = true } = {}) {
    if (!track) return '';
    if (track.lrc) return track.lrc;

    if (track.source === 'meting' || mode === 'meting') {
        if (track.lrcUrl) {
            try {
                return await fetchTextWithTimeout(track.lrcUrl);
            } catch {
                return '';
            }
        }
        return '';
    }

    if (track.source === 'netease' && track.songId && normalizeApiBaseUrl(baseUrl)) {
        try {
            const res = await callNeteaseApi(baseUrl, '/lyric', { id: track.songId }, { cookie, realIpEnabled });
            return String(res?.lrc?.lyric || '').trim();
        } catch {
            return '';
        }
    }

    return '';
}

export {
    checkNeteaseQrStatus,
    createNeteaseQrLogin,
    fetchNeteaseLoginStatus,
    fetchNeteaseUserPlaylists,
    fetchOnlinePlaylistTracks,
    fetchOnlineSongLyric,
    resolveOnlineSongUrl,
    searchOnlineSongs,
    testApiConnection,
};
