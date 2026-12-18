// 声临其境（沉浸听歌）— 纯核心逻辑（零 DOM / 网络强依赖，便于单测）
// 职责：
// 1. LRC 逐句歌词解析、时间轴定位与上下文窗口摘取；
// 2. 网易云歌单链接/ID 解析、Cookie 规范化、曲目结构归一化；
// 3. 零额外 Token 消耗的剧情情绪/场景关键词提取（支持用户自定义映射）；
// 4. 4 档剧情融入提示词构建与「严格零残留」守卫。

const IMMERSIVE_MUSIC_PROMPT_KEY = 'bai_bai_toolkit_immersive_music';
const IMMERSIVE_MUSIC_SKIN_MODES = new Set(['pill', 'vinyl', 'lyrics', 'full']);
const IMMERSIVE_MUSIC_PLAY_MODES = new Set(['list', 'single', 'shuffle']);
const IMMERSIVE_MUSIC_API_MODES = new Set(['builtin', 'netease', 'meting', 'local']);
const IMMERSIVE_MUSIC_QUALITIES = new Set(['standard', 'higher', 'exhigh', 'lossless']);
const IMMERSIVE_MUSIC_IMMERSION_LEVELS = new Set(['off', 'subtle', 'medium', 'deep']);

const IMMERSIVE_MUSIC_LEVEL_META = {
    off: {
        label: '不融入（纯听歌）',
        shortLabel: '纯听',
        guide: '',
    },
    subtle: {
        label: '轻度（氛围点缀）',
        shortLabel: '轻度',
        guide: '请仅将这首歌的整体氛围、节奏与情绪底色轻轻融入环境光影或细微心境描写中；不要生硬点破歌名，不要直接照搬歌词，保持剧情自然流畅。',
    },
    medium: {
        label: '中度（情绪与意象共振）',
        shortLabel: '中度',
        guide: '请将这首歌的情绪张力、画面意象以及当前歌词传达的意境自然化入接下来的环境描写、人物心理变化与叙事节奏中，让剧情与音乐产生情绪共振，但仍以自然叙事为主。',
    },
    deep: {
        label: '深度（声画同频 / 歌词台词融入）',
        shortLabel: '深度',
        guide: '请让接下来的剧情与这首歌深度同频：可以在合理场景中体现背景旋律或相似意象，并将当前歌词的情绪或经典句意自然化用为角色的心理独白、对话台词或情节转折点。',
    },
};

const DEFAULT_IMMERSIVE_MUSIC_PROMPT_TEMPLATE = [
    '[当前伴随剧情播放的背景音乐]',
    '曲目：《{{title}}》 - {{artist}}',
    '{{lyric_block}}',
    '融入要求（{{level_label}}）：{{level_guide}}',
].join('\n');

// 内置剧情场景/情绪 -> 搜歌关键词映射（按命中权重排序）
const BUILTIN_STORY_MOOD_RULES = [
    {
        mood: '雨夜忧伤',
        keywords: ['下雨', '暴雨', '雨夜', '细雨', '泪水', '眼泪', '哭泣', '哽咽', '失落', '悲伤', '孤单', '寂寞', '分别', '告别', '遗忘', '心碎', '遗憾'],
        query: '雨夜 治愈 伤感 钢琴',
    },
    {
        mood: '热血战斗',
        keywords: ['战斗', '决战', '拔剑', '刀光', '厮杀', '爆炸', '血战', '交锋', '冲锋', '沸腾', '宿命', '对决', '枪声', '危机', '迎战'],
        query: '史诗 燃 战斗 纯音乐',
    },
    {
        mood: '温柔暧昧',
        keywords: ['吻', '拥抱', '心跳', '脸红', '耳畔', '微醺', '暧昧', '呼吸', '指尖', '贴近', '温柔', '缱绻', '低喃', '心动', '依偎', '夜色'],
        query: '温柔 暧昧 浪漫 R&B',
    },
    {
        mood: '古风雅韵',
        keywords: ['长剑', '江湖', '长安', '宫殿', '衣袂', '竹林', '酒肆', '青衫', '茶盏', '亭台', '月下', '折扇', '红妆', '仙侠', '宗门', '古道'],
        query: '古风 唯美 笛子 古筝',
    },
    {
        mood: '悬疑诡谲',
        keywords: ['诡异', '阴影', '阴冷', '脚步声', '秘密', '真相', '线索', '血迹', '黑影', '走廊', '低语', '寒意', '谜团', '潜入', '监视'],
        query: '悬疑 暗黑 氛围 电影配乐',
    },
    {
        mood: '赛博霓虹',
        keywords: ['霓虹', '义体', '赛博', '全息', '终端', '黑客', '代码', '摩天楼', '数据流', '飞船', '星海', '空间站', '机甲', '废土'],
        query: '赛博朋克 Synthwave 电子',
    },
    {
        mood: '轻松日常',
        keywords: ['咖啡', '阳光', '午后', '微风', '校园', '笑声', '早餐', '甜点', '散步', '惬意', '周末', '猫咪', '懒洋洋', '书店'],
        query: '午后 轻松 爵士 Lo-Fi',
    },
    {
        mood: '静谧治愈',
        keywords: ['星空', '晚风', '海边', '海浪', '炉火', '安静', '沉睡', '梦境', '宁静', '治愈', '黄昏', '落日', '雪花', '初雪'],
        query: '安静 治愈 晚风 轻音乐',
    },
];

function normalizeSkinMode(mode) {
    const val = String(mode || 'pill').trim().toLowerCase();
    return IMMERSIVE_MUSIC_SKIN_MODES.has(val) ? val : 'pill';
}

function normalizePlayMode(mode) {
    const val = String(mode || 'list').trim().toLowerCase();
    return IMMERSIVE_MUSIC_PLAY_MODES.has(val) ? val : 'list';
}

function normalizeApiMode(mode) {
    const val = String(mode || 'builtin').trim().toLowerCase();
    return IMMERSIVE_MUSIC_API_MODES.has(val) ? val : 'builtin';
}

function normalizeQuality(quality) {
    const val = String(quality || 'exhigh').trim().toLowerCase();
    return IMMERSIVE_MUSIC_QUALITIES.has(val) ? val : 'exhigh';
}

function normalizeImmersionLevel(level) {
    const val = String(level || 'off').trim().toLowerCase();
    return IMMERSIVE_MUSIC_IMMERSION_LEVELS.has(val) ? val : 'off';
}

function clampVolume(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0.7;
    return Math.max(0, Math.min(1, num));
}

function normalizeApiBaseUrl(url) {
    return String(url || '').trim().replace(/\/+$/, '');
}

/**
 * 规范化用户粘贴的网易云 Cookie（兼容直接粘贴 MUSIC_U 裸值或完整 Cookie 串）。
 */
function normalizeNeteaseCookie(rawCookie) {
    const trimmed = String(rawCookie || '').trim();
    if (!trimmed) return '';
    if (trimmed.includes('=')) {
        return trimmed;
    }
    return `MUSIC_U=${trimmed}`;
}

/**
 * 从网易云分享链接或纯数字文本中提取歌单 ID。
 */
function parseNeteasePlaylistId(input) {
    const text = String(input || '').trim();
    if (!text) return '';
    if (/^\d{4,}$/.test(text)) {
        return text;
    }
    const queryMatch = text.match(/[?&#]id=(\d{4,})/i);
    if (queryMatch) {
        return queryMatch[1];
    }
    const pathMatch = text.match(/playlist\/(\d{4,})/i);
    if (pathMatch) {
        return pathMatch[1];
    }
    return '';
}

/**
 * 归一化曲目对象，兼容网易云 / QQ 音乐 / Meting / 文本待搜 / 本地文件 / 音频直链 / 外置伴侣七种来源。
 */
function normalizeTrack(raw) {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const title = String(raw.title || raw.name || raw.song || '').trim();
    if (!title) {
        return null;
    }
    const allowedSources = ['netease', 'tencent', 'meting', 'query', 'local', 'url', 'companion'];
    const source = allowedSources.includes(raw.source)
        ? raw.source
        : (raw.url ? 'url' : 'query');
    const rawId = raw.id != null && String(raw.id).trim() !== ''
        ? String(raw.id).trim()
        : `${source}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    return {
        id: rawId,
        source,
        songId: raw.songId != null
            ? String(raw.songId).trim()
            : ((source === 'netease' || source === 'tencent') ? rawId.replace(/^(netease|tencent)_/, '') : ''),
        title,
        artist: String(raw.artist || raw.singer || raw.author || (source === 'query' ? '' : '未知歌手')).trim() || (source === 'query' ? '' : '未知歌手'),
        album: String(raw.album || '').trim(),
        cover: String(raw.cover || raw.pic || '').trim(),
        url: String(raw.url || '').trim(),
        lrc: String(raw.lrc || '').trim(),
        lrcUrl: String(raw.lrcUrl || '').trim(),
        duration: Number.isFinite(Number(raw.duration)) && Number(raw.duration) > 0 ? Number(raw.duration) : 0,
        fee: Number.isFinite(Number(raw.fee)) ? Number(raw.fee) : 0,
        localKey: String(raw.localKey || '').trim(),
    };
}

function getTrackDedupeKey(track) {
    if (!track) return '';
    if ((track.source === 'netease' || track.source === 'tencent') && track.songId) {
        return `${track.source}:${track.songId}`;
    }
    if (track.source === 'local' && track.localKey) {
        return `local:${track.localKey}`;
    }
    const normTitle = String(track.title || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const normArtist = String(track.artist || '').trim().toLowerCase().replace(/\s+/g, ' ');
    return `name:${normTitle}::${normArtist === '未知歌手' ? '' : normArtist}`;
}

/**
 * 解析纯文本歌单（每行一首，支持「歌名 - 歌手」「1. 歌名 - 歌手」「《歌名》 歌手」或纯歌名）。
 */
function parsePlainTextPlaylist(rawText) {
    const lines = String(rawText || '').split(/\r?\n/);
    const tracks = [];
    const seen = new Set();

    for (let i = 0; i < lines.length; i += 1) {
        let line = lines[i].trim();
        if (!line || line.startsWith('#') || line.startsWith('//')) {
            continue;
        }
        // 去掉常见序号前缀：1. / 01、 / (1) / [1] / - / •
        line = line.replace(/^(?:\[\d+\]|\(\d+\)|\d+\s*[.)、:：]|[-•·*]\s+)/, '').trim();
        if (!line) continue;

        let title = '';
        let artist = '';

        // 优先识别「《歌名》 歌手」或「《歌名》- 歌手」
        const bookMatch = line.match(/^《([^》]+)》\s*(?:[-—–/|·]\s*)?(.*)$/);
        if (bookMatch) {
            title = bookMatch[1].trim();
            artist = bookMatch[2].trim();
        } else {
            // 识别「歌名 - 歌手」「歌名 — 歌手」「歌名 | 歌手」「歌名\t歌手」
            const sepMatch = line.match(/^(.+?)\s*(?:\t|\s+[-—–/|]\s+|—|–|\|)\s*(.+)$/);
            if (sepMatch) {
                title = sepMatch[1].trim();
                artist = sepMatch[2].trim();
            } else {
                const tightDash = line.match(/^(.+?)-(.+)$/);
                if (tightDash && tightDash[1].trim() && tightDash[2].trim()) {
                    title = tightDash[1].trim();
                    artist = tightDash[2].trim();
                } else {
                    title = line;
                }
            }
        }

        title = title.replace(/^《|》$/g, '').trim();
        if (!title) continue;

        const track = normalizeTrack({
            id: `query_${i}_${title.slice(0, 16)}_${artist.slice(0, 12)}`.replace(/\s+/g, '_'),
            source: 'query',
            title,
            artist,
        });
        if (!track) continue;

        const key = getTrackDedupeKey(track);
        if (seen.has(key)) continue;
        seen.add(key);
        tracks.push(track);
    }

    return tracks;
}

/**
 * 导出歌单为易读纯文本（每行「歌名 - 歌手」）。
 */
function exportPlaylistToPlainText(tracks) {
    return (Array.isArray(tracks) ? tracks : [])
        .map(normalizeTrack)
        .filter(Boolean)
        .map((t) => {
            const artist = t.artist && t.artist !== '未知歌手' ? t.artist : '';
            return artist ? `${t.title} - ${artist}` : t.title;
        })
        .join('\n');
}

/**
 * 导出歌单为柏宝箱标准 JSON 字符串（自动剔除仅本机有效的临时 Blob 字段）。
 */
function exportPlaylistToJson(tracks, name = '我的歌单') {
    const cleanTracks = (Array.isArray(tracks) ? tracks : [])
        .map(normalizeTrack)
        .filter(Boolean)
        .filter(t => t.source !== 'local')
        .map(t => ({
            id: t.id,
            source: t.source,
            songId: t.songId,
            title: t.title,
            artist: t.artist,
            album: t.album,
            cover: t.cover,
            url: t.url,
            lrc: t.lrc,
            lrcUrl: t.lrcUrl,
            duration: t.duration,
        }));

    return JSON.stringify({
        format: 'bai-bai-toolkit-playlist',
        version: 1,
        name: String(name || '我的歌单').trim() || '我的歌单',
        exportedAt: new Date().toISOString(),
        tracks: cleanTracks,
    }, null, 2);
}

/**
 * 通用歌单导入解析器：自动识别 JSON 备份文件（标准导出/数组/多歌单对象）或纯文本清单。
 */
function parseImportedPlaylistPayload(rawText) {
    const text = String(rawText || '').trim();
    if (!text) {
        return { format: 'text', name: '', tracks: [] };
    }

    if (text.startsWith('{') || text.startsWith('[')) {
        try {
            const parsed = JSON.parse(text);
            let rawItems = [];
            let name = '';
            if (Array.isArray(parsed)) {
                rawItems = parsed;
            } else if (parsed && typeof parsed === 'object') {
                name = String(parsed.name || parsed.playlistName || '').trim();
                if (Array.isArray(parsed.tracks)) {
                    rawItems = parsed.tracks;
                } else if (Array.isArray(parsed.songs)) {
                    rawItems = parsed.songs;
                } else if (Array.isArray(parsed.list)) {
                    rawItems = parsed.list;
                } else if (Array.isArray(parsed.playlists)) {
                    for (const pl of parsed.playlists) {
                        if (Array.isArray(pl?.tracks)) rawItems.push(...pl.tracks);
                    }
                }
            }
            const tracks = [];
            const seen = new Set();
            for (const item of rawItems) {
                const track = typeof item === 'string'
                    ? parsePlainTextPlaylist(item)[0]
                    : normalizeTrack(item);
                if (!track) continue;
                const key = getTrackDedupeKey(track);
                if (seen.has(key)) continue;
                seen.add(key);
                tracks.push(track);
            }
            return { format: 'json', name, tracks };
        } catch {
            // 非合法 JSON，回退按纯文本歌单解析
        }
    }

    return {
        format: 'text',
        name: '',
        tracks: parsePlainTextPlaylist(text),
    };
}

/**
 * 合并两份曲目列表并按曲目去重（返回新数组与新增条数）。
 */
function mergeTracksDedupe(existingTracks = [], incomingTracks = []) {
    const result = [];
    const seen = new Set();
    for (const raw of (Array.isArray(existingTracks) ? existingTracks : [])) {
        const track = normalizeTrack(raw);
        if (!track) continue;
        const key = getTrackDedupeKey(track);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(track);
    }
    let addedCount = 0;
    for (const raw of (Array.isArray(incomingTracks) ? incomingTracks : [])) {
        const track = normalizeTrack(raw);
        if (!track) continue;
        const key = getTrackDedupeKey(track);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(track);
        addedCount += 1;
    }
    return { tracks: result, addedCount };
}

/**
 * 解析标准 LRC 歌词文本，支持单行多时间戳（如 [00:12.34][01:02.50]副歌）与毫秒精度。
 */
function parseLrcLyrics(lrcText) {
    const raw = String(lrcText || '').trim();
    if (!raw) {
        return [];
    }

    const lines = raw.split(/\r?\n/);
    const entries = [];
    const timeTagRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

    for (const line of lines) {
        const timestamps = [];
        let match;
        timeTagRe.lastIndex = 0;
        while ((match = timeTagRe.exec(line)) !== null) {
            const minutes = Number(match[1]);
            const seconds = Number(match[2]);
            const fracRaw = match[3] || '0';
            const frac = fracRaw.length === 1
                ? Number(fracRaw) / 10
                : fracRaw.length === 2
                    ? Number(fracRaw) / 100
                    : Number(fracRaw) / 1000;
            if (Number.isFinite(minutes) && Number.isFinite(seconds) && Number.isFinite(frac)) {
                timestamps.push(minutes * 60 + seconds + frac);
            }
        }
        if (timestamps.length === 0) {
            continue;
        }
        const text = line.replace(timeTagRe, '').trim();
        if (!text) {
            continue;
        }
        for (const time of timestamps) {
            entries.push({ time, text });
        }
    }

    entries.sort((a, b) => a.time - b.time);
    return entries;
}

/**
 * 根据当前播放秒数查找激活歌词行下标（二分查找）。
 */
function findActiveLyricIndex(parsedLyrics, currentTimeSec) {
    if (!Array.isArray(parsedLyrics) || parsedLyrics.length === 0) {
        return -1;
    }
    const t = Number(currentTimeSec);
    if (!Number.isFinite(t) || t < parsedLyrics[0].time) {
        return -1;
    }

    let low = 0;
    let high = parsedLyrics.length - 1;
    let ans = 0;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if (parsedLyrics[mid].time <= t + 0.08) {
            ans = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    return ans;
}

/**
 * 摘取当前唱到的歌词上下文（用于注入给 AI，精简 1~3 句，不浪费 Token）。
 */
function getLyricSnippetForPrompt(parsedLyrics, activeIndex, rawLrcFallback = '') {
    if (Array.isArray(parsedLyrics) && parsedLyrics.length > 0) {
        const idx = activeIndex >= 0 ? activeIndex : 0;
        const slice = parsedLyrics.slice(Math.max(0, idx), Math.min(parsedLyrics.length, idx + 3));
        const joined = slice.map(item => item.text).filter(Boolean).join(' / ');
        if (joined) {
            return joined.slice(0, 180);
        }
    }

    // 兼容无时间戳纯文本歌词（如伴侣模式手动粘贴的几句歌词）
    const plain = String(rawLrcFallback || '')
        .replace(/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/g, '')
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean)
        .slice(0, 3)
        .join(' / ');
    return plain.slice(0, 180);
}

/**
 * 清理楼层文本中的思维链、代码块与标签，仅保留可见剧情正文供情绪提取。
 */
function stripNonStoryMarkup(rawText) {
    return String(rawText || '')
        .replace(/<(think|thinking|thought|check_list|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * 解析用户自定义剧情搜歌规则：每行格式「关键词1,关键词2 => 搜歌关键词」
 */
function parseCustomStoryMoodRules(rawText) {
    const lines = String(rawText || '').split(/\r?\n/);
    const rules = [];
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const sepIdx = line.indexOf('=>') >= 0 ? line.indexOf('=>') : line.indexOf('->');
        if (sepIdx <= 0) continue;
        const left = line.slice(0, sepIdx).trim();
        const right = line.slice(sepIdx + 2).trim();
        if (!left || !right) continue;
        const keywords = left.split(/[,，、|]/).map(k => k.trim()).filter(Boolean);
        if (keywords.length > 0) {
            rules.push({ mood: keywords[0], keywords, query: right, custom: true });
        }
    }
    return rules;
}

/**
 * 根据最近剧情文本提取最贴合氛围的搜歌关键词（零 AI Token 消耗）。
 */
function extractStoryMusicQuery(storyText, customRulesText = '') {
    const clean = stripNonStoryMarkup(storyText);
    if (!clean) {
        return {
            query: '安静 治愈 纯音乐',
            moodLabel: '默认氛围',
            matchedKeywords: [],
        };
    }

    const lower = clean.toLowerCase();
    const allRules = [
        ...parseCustomStoryMoodRules(customRulesText),
        ...BUILTIN_STORY_MOOD_RULES,
    ];

    let best = null;
    for (const rule of allRules) {
        const hits = [];
        for (const kw of rule.keywords) {
            if (!kw) continue;
            if (lower.includes(kw.toLowerCase())) {
                hits.push(kw);
            }
        }
        if (hits.length === 0) continue;
        // 用户自定义规则命中时始终优先于内置规则，同为自定义规则按命中关键词数排序
        const score = hits.length + (rule.custom ? 1000 : 0);
        if (!best || score > best.score) {
            best = {
                score,
                query: rule.query,
                moodLabel: rule.mood,
                matchedKeywords: hits.slice(0, 4),
            };
        }
    }

    if (best) {
        return {
            query: best.query,
            moodLabel: best.moodLabel,
            matchedKeywords: best.matchedKeywords,
        };
    }

    return {
        query: '氛围 轻音乐 电影原声',
        moodLabel: '通用叙事',
        matchedKeywords: [],
    };
}

/**
 * 构建注入酒馆的剧情融入提示词。
 * 严格零残留守卫：总开关关闭 / 融入档位为 off / 无曲目 / 暂停且未勾选暂停保持 时，
 * 一律返回空字符串 ''，确保发给模型的上下文里不留任何残余。
 */
function buildImmersiveMusicPrompt({
    enabled = false,
    immersionLevel = 'off',
    track = null,
    isPlaying = false,
    injectWhenPaused = false,
    lyricSnippet = '',
    moodLabel = '',
    customTemplate = '',
} = {}) {
    const level = normalizeImmersionLevel(immersionLevel);
    if (!enabled || level === 'off' || !track || !track.title) {
        return '';
    }

    // 外置伴侣模式没有浏览器内音频播放态，只要加载了曲目即视为正在听
    const activePlayback = track.source === 'companion' ? true : (Boolean(isPlaying) || Boolean(injectWhenPaused));
    if (!activePlayback) {
        return '';
    }

    const meta = IMMERSIVE_MUSIC_LEVEL_META[level];
    if (!meta || !meta.guide) {
        return '';
    }

    const title = String(track.title || '').trim();
    const artist = String(track.artist || '未知歌手').trim();
    const album = String(track.album || '').trim();
    const lyric = String(lyricSnippet || '').trim();
    const mood = String(moodLabel || '').trim();
    const lyricBlock = lyric ? `当前播放歌词片段：「${lyric}」` : '';

    const template = String(customTemplate || '').trim() || DEFAULT_IMMERSIVE_MUSIC_PROMPT_TEMPLATE;
    const rendered = template
        .replace(/\{\{\s*title\s*\}\}/gi, title)
        .replace(/\{\{\s*artist\s*\}\}/gi, artist)
        .replace(/\{\{\s*album\s*\}\}/gi, album)
        .replace(/\{\{\s*lyric\s*\}\}/gi, lyric)
        .replace(/\{\{\s*lyric_block\s*\}\}/gi, lyricBlock)
        .replace(/\{\{\s*mood\s*\}\}/gi, mood)
        .replace(/\{\{\s*level_label\s*\}\}/gi, meta.label)
        .replace(/\{\{\s*level_guide\s*\}\}/gi, meta.guide);

    // 折叠连续多余空行，保持注入提示词干净利落
    return rendered.replace(/\n{3,}/g, '\n\n').trim();
}

function formatDurationSeconds(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const min = Math.floor(s / 60);
    const sec = s % 60;
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export {
    BUILTIN_STORY_MOOD_RULES,
    DEFAULT_IMMERSIVE_MUSIC_PROMPT_TEMPLATE,
    IMMERSIVE_MUSIC_API_MODES,
    IMMERSIVE_MUSIC_IMMERSION_LEVELS,
    IMMERSIVE_MUSIC_LEVEL_META,
    IMMERSIVE_MUSIC_PLAY_MODES,
    IMMERSIVE_MUSIC_PROMPT_KEY,
    IMMERSIVE_MUSIC_QUALITIES,
    IMMERSIVE_MUSIC_SKIN_MODES,
    buildImmersiveMusicPrompt,
    clampVolume,
    exportPlaylistToJson,
    exportPlaylistToPlainText,
    extractStoryMusicQuery,
    findActiveLyricIndex,
    formatDurationSeconds,
    getLyricSnippetForPrompt,
    getTrackDedupeKey,
    mergeTracksDedupe,
    normalizeApiBaseUrl,
    normalizeApiMode,
    normalizeImmersionLevel,
    normalizeNeteaseCookie,
    normalizePlayMode,
    normalizeQuality,
    normalizeSkinMode,
    normalizeTrack,
    parseCustomStoryMoodRules,
    parseImportedPlaylistPayload,
    parseLrcLyrics,
    parseNeteasePlaylistId,
    parsePlainTextPlaylist,
    stripNonStoryMarkup,
};
