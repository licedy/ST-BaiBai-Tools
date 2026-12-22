// 声临其境（沉浸听歌）— 免部署全自动多渠道音乐引擎 + 高级自建接口兼容层
// 核心体验：
// - 默认 `builtin`（开箱即用）：无需部署服务器、无需选渠道，自动聚合多路实时公益音乐渠道搜歌、
//   获取 320k 播放直链、封面与逐句 LRC 歌词；某一渠道无法播放或版权受限时后台自动无感换源兜底；
// - 支持直接解析「歌名 - 歌手」导入曲目，在点击播放时自动搜歌匹配并缓存；
// - 免登录直导公开网易云歌单；同时保留高级用户可选的自建 NeteaseCloudMusicApi / Meting 接口兼容。
import {
    getTrackDedupeKey,
    isMetadataLyricLine,
    normalizeApiBaseUrl,
    normalizeApiMode,
    normalizeNeteaseCookie,
    normalizeQuality,
    normalizeTrack,
    parseLrcLyrics,
    parseNeteasePlaylistId,
} from './immersiveMusicCore.js';

const DEFAULT_CN_REAL_IP = '116.25.146.177';
const REQUEST_TIMEOUT_MS = 12_000;

// 内置免部署公共渠道（实测可用且允许前端 CORS 跨域）
const BUILTIN_VKEYS_NETEASE_BASE = 'https://api.vkeys.cn/v2/music/netease';
const BUILTIN_VKEYS_TENCENT_BASE = 'https://api.vkeys.cn/v2/music/tencent';
const BUILTIN_METING_NODES = [
    'https://api.qijieya.cn/meting/',
    'https://api.injahow.cn/meting/',
];

function upgradeHttpsUrl(url) {
    return String(url || '').trim().replace(/^http:\/\//i, 'https://');
}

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
            throw new Error('接口请求超时，请检查网络连接后重试。');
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

function buildMetingUrl(nodeBase, server, type, id) {
    const base = normalizeApiBaseUrl(nodeBase);
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}server=${encodeURIComponent(server)}&type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`;
}

function extractMetingIdFromUrl(url) {
    const match = String(url || '').match(/[?&]id=([^&]+)/i);
    return match ? decodeURIComponent(match[1]) : '';
}

function buildBuiltinNeteaseAudioCandidates(songId) {
    const id = String(songId || '').trim();
    if (!id) return [];
    return BUILTIN_METING_NODES.map(node => buildMetingUrl(node, 'netease', 'url', id));
}

/**
 * 调用高级自建标准网易云 API 节点（POST body 透传 Cookie + 可选 realIP）。
 */
async function callNeteaseApi(baseUrl, endpoint, params = {}, { cookie = '', realIpEnabled = true, forcePost = false } = {}) {
    const base = normalizeApiBaseUrl(baseUrl);
    if (!base) {
        throw new Error('请先在设置中填写自建网易云 API 地址。');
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
        cover: upgradeHttpsUrl(albumObj.picUrl),
        duration: durationMs > 0 ? Math.round(durationMs / 1000) : 0,
        fee: Number(song.fee || 0),
    });
}

function mapVkeysNeteaseItemToTrack(item) {
    if (!item || !item.id) return null;
    const title = String(item.song || item.name || '').trim();
    if (!title) return null;
    return normalizeTrack({
        id: `netease_${item.id}`,
        source: 'netease',
        songId: String(item.id),
        title,
        artist: String(item.singer || item.artist || '未知歌手').trim() || '未知歌手',
        album: String(item.album || '').trim(),
        cover: upgradeHttpsUrl(item.cover),
    });
}

function mapVkeysTencentItemToTrack(item) {
    if (!item || (!item.id && !item.mid)) return null;
    const title = String(item.song || item.name || '').trim();
    if (!title) return null;
    const sid = String(item.id || item.mid);
    return normalizeTrack({
        id: `tencent_${sid}`,
        source: 'tencent',
        songId: sid,
        title,
        artist: String(item.singer || item.artist || '未知歌手').trim() || '未知歌手',
        album: String(item.album || '').trim(),
        cover: upgradeHttpsUrl(item.cover),
    });
}

function mapMetingItemToTrack(item, index = 0, { preferNeteaseSource = false } = {}) {
    if (!item || typeof item !== 'object') return null;
    const title = String(item.name || item.title || '').trim();
    if (!title) return null;
    const urlStr = upgradeHttpsUrl(item.url);
    const extractedId = item.id || item.song_id || extractMetingIdFromUrl(urlStr);
    const useNetease = preferNeteaseSource && Boolean(extractedId);
    const rawId = extractedId || `${Date.now()}_${index}`;
    return normalizeTrack({
        id: useNetease ? `netease_${rawId}` : `meting_${rawId}`,
        source: useNetease ? 'netease' : 'meting',
        songId: String(rawId),
        title,
        artist: String(item.artist || item.author || '未知歌手').trim(),
        album: String(item.album || '').trim(),
        cover: upgradeHttpsUrl(item.pic || item.cover),
        url: urlStr,
        lrcUrl: upgradeHttpsUrl(item.lrc),
    });
}

async function searchBuiltinNetease(keywords, limit = 14) {
    const res = await fetchJsonWithTimeout(
        `${BUILTIN_VKEYS_NETEASE_BASE}?word=${encodeURIComponent(keywords)}&num=${encodeURIComponent(limit)}`,
    );
    const list = Array.isArray(res?.data) ? res.data : [];
    return list.map(mapVkeysNeteaseItemToTrack).filter(Boolean);
}

async function searchBuiltinTencent(keywords, limit = 14) {
    const res = await fetchJsonWithTimeout(
        `${BUILTIN_VKEYS_TENCENT_BASE}?word=${encodeURIComponent(keywords)}&num=${encodeURIComponent(limit)}`,
    );
    const list = Array.isArray(res?.data) ? res.data : [];
    return list.map(mapVkeysTencentItemToTrack).filter(Boolean);
}

/**
 * 免部署全自动聚合搜歌：后台并行检索多个渠道、智能去重合并，前端完全无感知。
 */
async function searchBuiltinMerged(keywords, limit = 20) {
    const perSource = Math.max(8, Math.ceil(limit * 0.75));
    const [neRes, qqRes] = await Promise.allSettled([
        searchBuiltinNetease(keywords, perSource),
        searchBuiltinTencent(keywords, perSource),
    ]);
    const neList = neRes.status === 'fulfilled' ? neRes.value : [];
    const qqList = qqRes.status === 'fulfilled' ? qqRes.value : [];

    if (neList.length === 0 && qqList.length === 0) {
        if (neRes.status === 'rejected' && qqRes.status === 'rejected') {
            throw new Error('内置搜歌服务暂时不可达，请检查网络连接后重试。');
        }
        return [];
    }

    // 交错与去重：网易云优先（320k 完整版命中率高），同时补充 QQ 独占曲目（如周杰伦等）
    const merged = [];
    const seenNameKeys = new Set();
    const pushIfNew = (track) => {
        if (!track) return;
        const nameKey = `${track.title.toLowerCase().replace(/\s+/g, '')}::${track.artist.toLowerCase().replace(/\s+/g, '')}`;
        if (seenNameKeys.has(nameKey)) return;
        seenNameKeys.add(nameKey);
        merged.push(track);
    };

    const maxLen = Math.max(neList.length, qqList.length);
    for (let i = 0; i < maxLen && merged.length < limit; i += 1) {
        if (i < neList.length) pushIfNew(neList[i]);
        if (merged.length < limit && i < qqList.length) pushIfNew(qqList[i]);
    }
    return merged.slice(0, limit);
}

function scoreMatchCandidate(candidate, targetTitle, targetArtist) {
    const cTitle = String(candidate?.title || '').toLowerCase().replace(/\s+/g, '');
    const cArtist = String(candidate?.artist || '').toLowerCase().replace(/\s+/g, '');
    const tTitle = String(targetTitle || '').toLowerCase().replace(/\s+/g, '');
    const tArtist = String(targetArtist || '').toLowerCase().replace(/\s+/g, '');

    let score = 0;
    if (tTitle && cTitle === tTitle) score += 50;
    else if (tTitle && (cTitle.includes(tTitle) || tTitle.includes(cTitle))) score += 26;

    if (tArtist && tArtist !== '未知歌手') {
        if (cArtist === tArtist) score += 35;
        else if (cArtist.includes(tArtist) || tArtist.includes(cArtist)) score += 20;
    }

    // 避免优先选中翻唱/伴奏/DJ/钢琴版（除非用户搜的就是这些词）
    const noisyWords = ['翻唱', '伴奏', 'dj', 'remix', '铃声', '纯音乐', '钢琴版', 'live', '原唱'];
    for (const w of noisyWords) {
        if (cTitle.includes(w) && !tTitle.includes(w)) {
            score -= 10;
        }
    }

    // 网易云渠道常能拿到 320k 完整版，同等匹配时略优先
    if (candidate?.source === 'netease') {
        score += 4;
    }
    return score;
}

async function resolveTencentPlayUrl(songId) {
    const id = String(songId || '').trim();
    if (!id) return { url: '', isTrial: false };
    for (const quality of [8, 4]) {
        try {
            const res = await fetchJsonWithTimeout(
                `${BUILTIN_VKEYS_TENCENT_BASE}/geturl?id=${encodeURIComponent(id)}&quality=${quality}`,
            );
            const rawUrl = String(res?.data?.url || '').trim();
            if (rawUrl) {
                const qualityLabel = String(res?.data?.quality || '');
                const isTrial = qualityLabel.includes('试听');
                return {
                    url: upgradeHttpsUrl(rawUrl),
                    isTrial,
                };
            }
        } catch {
            // 尝试下一音质档位
        }
    }
    return { url: '', isTrial: false };
}

async function testApiConnection({ mode = 'builtin', baseUrl = '', cookie = '', realIpEnabled = true } = {}) {
    const normalizedMode = normalizeApiMode(mode);
    if (normalizedMode === 'local') {
        return { ok: true, message: '当前为纯本地/伴侣模式，无需外部接口。' };
    }

    if (normalizedMode === 'builtin') {
        const list = await searchBuiltinMerged('平凡之路', 4);
        if (list.length > 0) {
            return { ok: true, message: `免部署内置搜歌正常（已连通多渠道，试搜返回 ${list.length} 首）。` };
        }
        return { ok: false, message: '内置搜歌渠道暂未返回结果，请检查当前网络环境。' };
    }

    const base = normalizeApiBaseUrl(baseUrl);
    if (!base) {
        return { ok: false, message: '请先填写自定义 API 地址，或切回「免部署内置搜歌」。' };
    }

    if (normalizedMode === 'meting') {
        const sep = base.includes('?') ? '&' : '?';
        const data = await fetchJsonWithTimeout(`${base}${sep}server=netease&type=search&id=${encodeURIComponent('晴天')}`);
        if (Array.isArray(data) && data.length > 0) {
            return { ok: true, message: `Meting 接口连通正常（试搜返回 ${data.length} 首）。` };
        }
        return { ok: false, message: '接口可访问，但未返回标准 Meting 歌曲列表，请检查地址格式。' };
    }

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
        avatarUrl: upgradeHttpsUrl(profile.avatarUrl),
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

async function searchOnlineSongs({ mode = 'builtin', baseUrl = '', keywords = '', limit = 20, cookie = '', realIpEnabled = true } = {}) {
    const kw = String(keywords || '').trim();
    if (!kw) return [];
    const normalizedMode = normalizeApiMode(mode);

    if (normalizedMode === 'builtin') {
        return await searchBuiltinMerged(kw, limit);
    }

    if (normalizedMode === 'meting') {
        const base = normalizeApiBaseUrl(baseUrl);
        if (!base) {
            return await searchBuiltinMerged(kw, limit);
        }
        const sep = base.includes('?') ? '&' : '?';
        const list = await fetchJsonWithTimeout(`${base}${sep}server=netease&type=search&id=${encodeURIComponent(kw)}`);
        if (!Array.isArray(list)) return [];
        return list.slice(0, limit).map((item, idx) => mapMetingItemToTrack(item, idx)).filter(Boolean);
    }

    if (normalizedMode === 'netease') {
        if (!normalizeApiBaseUrl(baseUrl)) {
            return await searchBuiltinMerged(kw, limit);
        }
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
    if (!userId || !normalizeApiBaseUrl(baseUrl)) return [];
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
        cover: upgradeHttpsUrl(pl.coverImgUrl),
        creator: String(pl.creator?.nickname || ''),
    }));
}

async function fetchOnlinePlaylistTracks({ mode = 'builtin', baseUrl = '', playlistInput = '', cookie = '', realIpEnabled = true } = {}) {
    const playlistId = parseNeteasePlaylistId(playlistInput);
    if (!playlistId) {
        throw new Error('请输入有效的网易云歌单 ID 或歌单分享链接。');
    }
    const normalizedMode = normalizeApiMode(mode);

    if (normalizedMode === 'netease' && normalizeApiBaseUrl(baseUrl)) {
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

    // builtin / meting（或未填自建地址）：直接通过内置多路公益 Meting 节点免登录拉取公开歌单
    const nodes = normalizedMode === 'meting' && normalizeApiBaseUrl(baseUrl)
        ? [normalizeApiBaseUrl(baseUrl), ...BUILTIN_METING_NODES]
        : BUILTIN_METING_NODES;

    let lastError = null;
    for (const node of nodes) {
        try {
            const list = await fetchJsonWithTimeout(buildMetingUrl(node, 'netease', 'playlist', playlistId));
            if (Array.isArray(list) && list.length > 0) {
                return {
                    name: `网易云歌单 #${playlistId}`,
                    tracks: list.map((item, idx) => mapMetingItemToTrack(item, idx, { preferNeteaseSource: true })).filter(Boolean),
                };
            }
        } catch (error) {
            lastError = error;
        }
    }

    throw new Error(
        lastError?.message
            ? `未能读取该公开歌单（${lastError.message}），请确认歌单设为公开，或用「文本导入」粘贴歌名清单。`
            : '未能读取该公开歌单，请确认歌单设为公开状态。',
    );
}

/**
 * 为任意曲目解析有序候选播放地址列表（供播放器自动无缝切换渠道，绝不麻烦用户）。
 * 若曲目为文本导入的 `query` 类型，自动先用内置多渠道搜歌匹配最佳曲目后再取链。
 */
async function resolveOnlineSongCandidates({ mode = 'builtin', baseUrl = '', track, quality = 'exhigh', cookie = '', realIpEnabled = true } = {}) {
    if (!track) return { candidates: [], isTrial: false, matchedTrack: null };
    const normalizedMode = normalizeApiMode(mode);

    if (track.source === 'url') {
        return { candidates: track.url ? [track.url] : [], isTrial: false, matchedTrack: null };
    }

    // 文本清单导入的待搜曲目：自动多渠道搜歌并挑选最贴切版本
    if (track.source === 'query') {
        const queryStr = [track.title, track.artist && track.artist !== '未知歌手' ? track.artist : '']
            .filter(Boolean)
            .join(' ')
            .trim();
        const hits = await searchOnlineSongs({
            mode: normalizedMode === 'local' ? 'builtin' : normalizedMode,
            baseUrl,
            keywords: queryStr,
            limit: 10,
            cookie,
            realIpEnabled,
        });
        if (hits.length === 0) {
            return { candidates: [], isTrial: false, matchedTrack: null };
        }
        hits.sort((a, b) => scoreMatchCandidate(b, track.title, track.artist) - scoreMatchCandidate(a, track.title, track.artist));
        const best = hits[0];
        const resolved = await resolveOnlineSongCandidates({
            mode: normalizedMode === 'local' ? 'builtin' : normalizedMode,
            baseUrl,
            track: best,
            quality,
            cookie,
            realIpEnabled,
        });
        return {
            candidates: resolved.candidates,
            isTrial: resolved.isTrial,
            matchedTrack: best,
        };
    }

    // 自建标准网易云 API 模式（仅当用户显式填了自建地址时优先走自建接口）
    if (normalizedMode === 'netease' && track.source === 'netease' && track.songId && normalizeApiBaseUrl(baseUrl)) {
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
            // 降级旧接口
        }
        if (!item?.url) {
            try {
                const fallback = await callNeteaseApi(
                    baseUrl,
                    '/song/url',
                    { id: track.songId },
                    { cookie, realIpEnabled },
                );
                item = Array.isArray(fallback?.data) ? fallback.data[0] : null;
            } catch {
                // 继续回退内置节点
            }
        }
        const primaryUrl = upgradeHttpsUrl(item?.url);
        const isTrial = Boolean(item?.freeTrialInfo && (item.freeTrialInfo.end || item.freeTrialInfo.start !== undefined));
        const candidates = [];
        if (primaryUrl) candidates.push(primaryUrl);
        for (const u of buildBuiltinNeteaseAudioCandidates(track.songId)) {
            if (!candidates.includes(u)) candidates.push(u);
        }
        return { candidates, isTrial, matchedTrack: null };
    }

    // 网易云曲目（免部署内置双 Meting 320k 节点自动轮换）
    if (track.source === 'netease' && track.songId) {
        const candidates = [];
        if (track.url) candidates.push(upgradeHttpsUrl(track.url));
        for (const u of buildBuiltinNeteaseAudioCandidates(track.songId)) {
            if (!candidates.includes(u)) candidates.push(u);
        }
        return { candidates, isTrial: false, matchedTrack: null };
    }

    // QQ 音乐曲目（内置 VKeys 解析）
    if (track.source === 'tencent' && track.songId) {
        const qq = await resolveTencentPlayUrl(track.songId);
        return {
            candidates: qq.url ? [qq.url] : [],
            isTrial: qq.isTrial,
            matchedTrack: null,
        };
    }

    // Meting 曲目
    if (track.source === 'meting') {
        const candidates = [];
        if (track.url) candidates.push(upgradeHttpsUrl(track.url));
        const sid = track.songId || extractMetingIdFromUrl(track.url);
        for (const u of buildBuiltinNeteaseAudioCandidates(sid)) {
            if (!candidates.includes(u)) candidates.push(u);
        }
        return { candidates, isTrial: false, matchedTrack: null };
    }

    return { candidates: track.url ? [upgradeHttpsUrl(track.url)] : [], isTrial: false, matchedTrack: null };
}

/**
 * 兼容旧单值签名：返回首选直链。
 */
async function resolveOnlineSongUrl(options = {}) {
    const res = await resolveOnlineSongCandidates(options);
    return {
        url: res.candidates[0] || '',
        isTrial: res.isTrial,
        matchedTrack: res.matchedTrack,
    };
}

/**
 * 后台跨渠道静默换源兜底：
 * 当一首歌在当前渠道播放报错（例如版权灰/临时失效）时，自动按歌名+歌手去另一渠道找可播音频与歌词。
 */
async function resolveFallbackSongUrl(track) {
    if (!track || !track.title) {
        return { candidates: [], isTrial: false, fallbackTrack: null };
    }
    const queryStr = [track.title, track.artist && track.artist !== '未知歌手' ? track.artist : '']
        .filter(Boolean)
        .join(' ')
        .trim();

    // 网易云/Meting 失败 -> 切到 QQ 音乐渠道搜同曲播放
    if (track.source !== 'tencent') {
        try {
            const qqHits = await searchBuiltinTencent(queryStr, 6);
            if (qqHits.length > 0) {
                qqHits.sort((a, b) => scoreMatchCandidate(b, track.title, track.artist) - scoreMatchCandidate(a, track.title, track.artist));
                for (const hit of qqHits.slice(0, 2)) {
                    const qq = await resolveTencentPlayUrl(hit.songId);
                    if (qq.url) {
                        return { candidates: [qq.url], isTrial: qq.isTrial, fallbackTrack: hit };
                    }
                }
            }
        } catch {
            // 继续尝试其他兜底
        }
    }

    // QQ 失败或网易云同曲换版本 -> 搜网易云其他有效版本
    try {
        const neHits = await searchBuiltinNetease(queryStr, 6);
        const currentKey = getTrackDedupeKey(track);
        const filtered = neHits.filter(h => getTrackDedupeKey(h) !== currentKey);
        if (filtered.length > 0) {
            filtered.sort((a, b) => scoreMatchCandidate(b, track.title, track.artist) - scoreMatchCandidate(a, track.title, track.artist));
            const best = filtered[0];
            return {
                candidates: buildBuiltinNeteaseAudioCandidates(best.songId),
                isTrial: false,
                fallbackTrack: best,
            };
        }
    } catch {
        // ignore
    }

    return { candidates: [], isTrial: false, fallbackTrack: null };
}

function hasEffectiveTranslation(lrc, tlyric = '') {
    if (!lrc) return false;
    return parseLrcLyrics(lrc, tlyric).some(item => Boolean(item.trans));
}

function isForeignLanguageLrc(lrc) {
    if (!lrc) return false;
    const parsed = parseLrcLyrics(lrc).filter(item => !isMetadataLyricLine(item.text));
    if (parsed.length === 0) return false;
    let foreignLines = 0;
    for (const item of parsed) {
        const txt = String(item.text || '');
        const hasForeign = /[A-Za-z\u00C0-\u024F\u0400-\u04FF\u3040-\u30FF\uAC00-\uD7AF]/.test(txt);
        const hasKanaOrHangul = /[\u3040-\u30FF\uAC00-\uD7AF]/.test(txt);
        const hasCjk = /[\u4e00-\u9fff]/.test(txt);
        if ((hasForeign && !hasCjk) || hasKanaOrHangul) {
            foreignLines += 1;
        }
    }
    return (foreignLines / parsed.length) >= 0.35;
}

/**
 * 在线拉取同步歌词与外语中文翻译轨（返回 `{ lrc, tlyric }`）。
 * 支持：自建网易云 `lrc + tlyric`、内置 VKeys 网易云/QQ `lrc + trans`、Meting 行内双语，
 * 以及主渠道缺失外语翻译时的跨渠道同曲双语补全。
 */
async function fetchOnlineSongLyric({ mode = 'builtin', baseUrl = '', track, cookie = '', realIpEnabled = true } = {}) {
    if (!track) return { lrc: '', tlyric: '' };
    if (
        track.lrc
        && (track.tlyric || hasEffectiveTranslation(track.lrc, track.tlyric) || !isForeignLanguageLrc(track.lrc))
    ) {
        return { lrc: track.lrc, tlyric: track.tlyric || '' };
    }

    const normalizedMode = normalizeApiMode(mode);
    let bestResult = {
        lrc: String(track.lrc || '').trim(),
        tlyric: String(track.tlyric || '').trim(),
    };

    // 1. 自建网易云接口（同时提取 lrc.lyric 与 tlyric.lyric）
    if (normalizedMode === 'netease' && track.source === 'netease' && track.songId && normalizeApiBaseUrl(baseUrl)) {
        try {
            const res = await callNeteaseApi(baseUrl, '/lyric', { id: track.songId }, { cookie, realIpEnabled });
            const lrc = String(res?.lrc?.lyric || '').trim();
            const tlyric = String(res?.tlyric?.lyric || '').trim();
            if (lrc) {
                if (hasEffectiveTranslation(lrc, tlyric) || !isForeignLanguageLrc(lrc)) {
                    return { lrc, tlyric };
                }
                bestResult = { lrc, tlyric };
            }
        } catch {
            // 回退内置歌词通道
        }
    }

    // 2. QQ 音乐内置歌词通道（同时提取 data.lrc 与 data.trans）
    if (track.source === 'tencent' && track.songId) {
        try {
            const res = await fetchJsonWithTimeout(`${BUILTIN_VKEYS_TENCENT_BASE}/lyric?id=${encodeURIComponent(track.songId)}`);
            const lrc = String(res?.data?.lrc || '').trim();
            const tlyric = String(res?.data?.trans || res?.data?.tlyric || '').trim();
            if (lrc) {
                if (hasEffectiveTranslation(lrc, tlyric) || !isForeignLanguageLrc(lrc)) {
                    return { lrc, tlyric };
                }
                bestResult = { lrc, tlyric };
            }
        } catch {
            // 继续尝试兜底
        }
    }

    // 3. 网易云内置歌词通道（VKeys lrc+trans -> Meting 行内双语双节点）
    if (track.source === 'netease' && track.songId) {
        try {
            const res = await fetchJsonWithTimeout(`${BUILTIN_VKEYS_NETEASE_BASE}/lyric?id=${encodeURIComponent(track.songId)}`);
            const lrc = String(res?.data?.lrc || '').trim();
            const tlyric = String(res?.data?.trans || res?.data?.tlyric || '').trim();
            if (lrc) {
                if (hasEffectiveTranslation(lrc, tlyric) || !isForeignLanguageLrc(lrc)) {
                    return { lrc, tlyric };
                }
                if (!bestResult.lrc) {
                    bestResult = { lrc, tlyric };
                }
            }
        } catch {
            // 继续回退 Meting 歌词
        }

        for (const node of BUILTIN_METING_NODES) {
            try {
                const text = await fetchTextWithTimeout(buildMetingUrl(node, 'netease', 'lrc', track.songId), 5500);
                const trimmed = String(text || '').trim();
                if (trimmed && trimmed.includes('[')) {
                    if (hasEffectiveTranslation(trimmed, '')) {
                        return { lrc: trimmed, tlyric: '' };
                    }
                    if (!bestResult.lrc) {
                        bestResult = { lrc: trimmed, tlyric: '' };
                    }
                    break;
                }
            } catch {
                // 尝试下一节点
            }
        }
    }

    // 4. 显式 lrcUrl 兜底（如自定义 Meting 模式）
    if (track.lrcUrl) {
        try {
            const text = await fetchTextWithTimeout(upgradeHttpsUrl(track.lrcUrl), 6000);
            const trimmed = String(text || '').trim();
            if (trimmed) {
                if (hasEffectiveTranslation(trimmed, '') || !bestResult.lrc) {
                    bestResult = { lrc: trimmed, tlyric: '' };
                    if (hasEffectiveTranslation(trimmed, '') || !isForeignLanguageLrc(trimmed)) {
                        return bestResult;
                    }
                }
            }
        } catch {
            // ignore
        }
    }

    // 5. 若当前为外语歌但主源缺失中文翻译，静默跨渠道补查同版本双语歌词（同源 lrc+trans 成对采用以保证时间戳精准对齐）
    if (
        normalizedMode !== 'local'
        && track.title
        && (!bestResult.lrc || (isForeignLanguageLrc(bestResult.lrc) && !hasEffectiveTranslation(bestResult.lrc, bestResult.tlyric)))
    ) {
        const queryStr = [track.title, track.artist && track.artist !== '未知歌手' ? track.artist : '']
            .filter(Boolean)
            .join(' ')
            .trim();
        if (queryStr) {
            const tryAltChannel = track.source === 'tencent' ? 'netease' : 'tencent';
            try {
                const hits = tryAltChannel === 'netease'
                    ? await searchBuiltinNetease(queryStr, 4)
                    : await searchBuiltinTencent(queryStr, 4);
                if (hits.length > 0) {
                    hits.sort((a, b) => scoreMatchCandidate(b, track.title, track.artist) - scoreMatchCandidate(a, track.title, track.artist));
                    const bestHit = hits[0];
                    const hitScore = scoreMatchCandidate(bestHit, track.title, track.artist);
                    const durationClose = !track.duration || !bestHit.duration || Math.abs(track.duration - bestHit.duration) <= 5;
                    if (bestHit?.songId && hitScore >= 55 && durationClose) {
                        const lyricBase = tryAltChannel === 'netease' ? BUILTIN_VKEYS_NETEASE_BASE : BUILTIN_VKEYS_TENCENT_BASE;
                        const altRes = await fetchJsonWithTimeout(`${lyricBase}/lyric?id=${encodeURIComponent(bestHit.songId)}`, {}, 5000);
                        const altLrc = String(altRes?.data?.lrc || '').trim();
                        const altTrans = String(altRes?.data?.trans || altRes?.data?.tlyric || '').trim();
                        if (altLrc && (hasEffectiveTranslation(altLrc, altTrans) || !bestResult.lrc)) {
                            return { lrc: altLrc, tlyric: altTrans };
                        }
                    }
                }
            } catch {
                // 静默回退已有原文歌词
            }
        }
    }

    return bestResult;
}

export {
    checkNeteaseQrStatus,
    createNeteaseQrLogin,
    fetchNeteaseLoginStatus,
    fetchNeteaseUserPlaylists,
    fetchOnlinePlaylistTracks,
    fetchOnlineSongLyric,
    resolveFallbackSongUrl,
    resolveOnlineSongCandidates,
    resolveOnlineSongUrl,
    searchOnlineSongs,
    testApiConnection,
};
