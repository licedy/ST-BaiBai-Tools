// 模型预设笺（增强内置版）— 纯逻辑核心模块
// 职责：
// 1. 按每一个 Swipe 独立存储与解析 (model, api, preset, capturedAt)，彻底根治不同翻页串读其他翻页模型/预设的问题；
// 2. 与「生成期间翻看历史 Swipe（generationSwipePreview）」联动，后台生成新页时翻看旧页依然精准显示旧页模型与预设；
// 3. 将本轮生成中的临时快照严格绑定到 { chatId, targetMesId, targetSwipeId }，绝不串染其他楼层或停止后的残留；
// 4. 安全兼容原酒馆助手脚本「模型预设笺」历史存档数据，并通过时间戳校验防止多翻页旧数据的跨页污染。

const SLIP_DISPLAY_MODES = ['both', 'model', 'preset', 'off'];
const SLIP_DISPLAY_MODE_LABELS = {
    both: '模型＋预设',
    model: '仅模型',
    preset: '仅预设',
    off: '关闭',
};
const DEFAULT_SLIP_ICON = '✞';
const SLIP_SWIPE_EXTRA_KEY = 'baibaiModelPresetSlip';
const SLIP_MAP_MESSAGE_KEY = 'baibaiModelPresetSlipBySwipe';
const LEGACY_PROVENANCE_KEY = 'tavern_helper_provenance';
const LEGACY_SLIP_DATA_KEY = '__tavern_helper_model_preset_slip';

const TRACKED_GENERATION_TYPES = new Set([
    'normal',
    'regenerate',
    'swipe',
    'continue',
    'append',
    'appendFinal',
]);

const INVALID_MODEL_TOKENS = new Set([
    'unknown',
    'undefined',
    'null',
    'no_connection',
    'connected',
    'offline',
    'disconnected',
]);

const INVALID_PRESET_TOKENS = new Set([
    'in_use',
    'undefined',
    'null',
]);

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeSlipDisplayMode(mode) {
    return SLIP_DISPLAY_MODES.includes(mode) ? mode : 'both';
}

function cycleSlipDisplayMode(currentMode) {
    const normalized = normalizeSlipDisplayMode(currentMode);
    const idx = SLIP_DISPLAY_MODES.indexOf(normalized);
    return SLIP_DISPLAY_MODES[(idx + 1) % SLIP_DISPLAY_MODES.length];
}

function normalizeSlipIcon(rawIcon) {
    if (typeof rawIcon !== 'string') {
        return DEFAULT_SLIP_ICON;
    }
    const trimmed = rawIcon.trim();
    return trimmed ? Array.from(trimmed).slice(0, 4).join('') : DEFAULT_SLIP_ICON;
}

function normalizeModelDisplayName(rawModel) {
    if (typeof rawModel !== 'string') {
        return '';
    }
    let cleaned = rawModel.trim();
    if (!cleaned) {
        return '';
    }
    if (INVALID_MODEL_TOKENS.has(cleaned.toLowerCase())) {
        return '';
    }
    cleaned = cleaned.replace(/^models\/(?=.)/i, '');
    return cleaned;
}

function normalizeApiDisplayName(rawApi) {
    if (typeof rawApi !== 'string') {
        return '';
    }
    const cleaned = rawApi.trim();
    if (!cleaned || INVALID_MODEL_TOKENS.has(cleaned.toLowerCase())) {
        return '';
    }
    return cleaned;
}

function normalizePresetDisplayName(rawPreset) {
    if (typeof rawPreset !== 'string') {
        return '';
    }
    const cleaned = rawPreset.trim();
    if (!cleaned || INVALID_PRESET_TOKENS.has(cleaned.toLowerCase())) {
        return '';
    }
    return cleaned;
}

function isTrackedSlipGenerationType(type) {
    if (typeof type !== 'string' || !type.trim()) {
        return true;
    }
    return TRACKED_GENERATION_TYPES.has(type.trim());
}

/**
 * 计算当前楼层在界面上真正展示的翻页索引：
 * - 若「生成期间翻看历史 Swipe」会话正在接管该楼层，以 session.viewIndex 为准；
 * - 否则以 message.swipe_id（默认 0）为准。
 */
function resolveDisplayedSwipeIndex(message, mesId, previewSession = null) {
    if (
        previewSession
        && Number.isInteger(previewSession.mesId)
        && previewSession.mesId === mesId
        && Number.isInteger(previewSession.viewIndex)
        && previewSession.viewIndex >= 0
    ) {
        return previewSession.viewIndex;
    }
    return Number.isInteger(message?.swipe_id) && message.swipe_id >= 0
        ? message.swipe_id
        : 0;
}

function resolveLiveSwipeIndex(message, mesId, previewSession = null) {
    if (
        previewSession
        && Number.isInteger(previewSession.mesId)
        && previewSession.mesId === mesId
        && Number.isInteger(previewSession.liveIndex)
        && previewSession.liveIndex >= 0
    ) {
        return previewSession.liveIndex;
    }
    return Number.isInteger(message?.swipe_id) && message.swipe_id >= 0
        ? message.swipe_id
        : 0;
}

/**
 * 在 GENERATION_STARTED 时刻推算本轮生成将落入的目标楼层与目标翻页索引。
 */
function resolvePredictedGenerationTarget(chat, generationType) {
    const safeChat = Array.isArray(chat) ? chat : [];
    const rawType = typeof generationType === 'string' ? generationType.trim() : 'normal';
    const lowerType = rawType.toLowerCase();

    if (safeChat.length === 0) {
        return { targetMesId: 0, targetSwipeId: 0 };
    }

    const lastIdx = safeChat.length - 1;
    const lastMsg = safeChat[lastIdx];
    const lastIsAssistant = Boolean(lastMsg) && !lastMsg.is_user && !lastMsg.is_system;

    if (lowerType === 'swipe' && lastIsAssistant) {
        const rawSwipes = Array.isArray(lastMsg.swipes) ? lastMsg.swipes : null;
        const rawSwipeId = Number.isInteger(lastMsg.swipe_id) ? Math.max(0, lastMsg.swipe_id) : 0;

        if (rawSwipes && rawSwipes.length > 0) {
            if (rawSwipeId >= rawSwipes.length) {
                return { targetMesId: lastIdx, targetSwipeId: rawSwipes.length };
            }
            const tailIdx = rawSwipes.length - 1;
            if (rawSwipes.length >= 2 && rawSwipeId === tailIdx && String(rawSwipes[tailIdx] ?? '') === '') {
                return { targetMesId: lastIdx, targetSwipeId: tailIdx };
            }
            return { targetMesId: lastIdx, targetSwipeId: rawSwipes.length };
        }
        return { targetMesId: lastIdx, targetSwipeId: 1 };
    }

    if ((lowerType === 'continue' || lowerType === 'append' || lowerType === 'appendfinal') && lastIsAssistant) {
        const currentSwipe = Number.isInteger(lastMsg.swipe_id) ? Math.max(0, lastMsg.swipe_id) : 0;
        return { targetMesId: lastIdx, targetSwipeId: currentSwipe };
    }

    if (lastIsAssistant && String(lastMsg.mes ?? '') === '') {
        const currentSwipe = Number.isInteger(lastMsg.swipe_id) ? Math.max(0, lastMsg.swipe_id) : 0;
        return { targetMesId: lastIdx, targetSwipeId: currentSwipe };
    }

    return { targetMesId: safeChat.length, targetSwipeId: 0 };
}

function extractLegacySlipRecord(message) {
    if (!isPlainObject(message)) {
        return null;
    }
    const nestedExtra = isPlainObject(message.extra?.extra) ? message.extra.extra : null;
    const candidates = [
        message.data?.[LEGACY_SLIP_DATA_KEY],
        message.extra?.[LEGACY_PROVENANCE_KEY],
        nestedExtra?.[LEGACY_PROVENANCE_KEY],
        message.extra?.variables?.[LEGACY_SLIP_DATA_KEY],
    ];
    for (const candidate of candidates) {
        if (!isPlainObject(candidate)) {
            continue;
        }
        const preset = normalizePresetDisplayName(candidate.preset);
        if (!preset) {
            continue;
        }
        return {
            preset,
            capturedAt: typeof candidate.captured_at === 'string' ? candidate.captured_at : '',
        };
    }
    return null;
}

/**
 * 判断旧版「模型预设笺」存在消息顶层的单份预设记录是否可安全归属给指定 swipeId：
 * - 单页消息（swipes <= 1）：100% 归属第 0 页；
 * - 多页消息：若旧记录 captured_at 与该页 swipe_info[swipeId].gen_finished（或 send_date）时间差在 15 秒以内，归属该页；
 *   若没有任何 swipe_info 时间戳可比对，则仅允许归属最后一页，绝不污染更早的历史翻页。
 */
function canAttributeLegacyPresetToSwipe(message, swipeId, legacyRecord) {
    if (!legacyRecord?.preset || !isPlainObject(message)) {
        return false;
    }
    const totalSwipes = Array.isArray(message.swipes) ? message.swipes.length : 1;
    if (totalSwipes <= 1 && swipeId === 0) {
        return true;
    }

    const legacyTs = legacyRecord.capturedAt ? Date.parse(legacyRecord.capturedAt) : Number.NaN;
    const swipeInfoList = Array.isArray(message.swipe_info) ? message.swipe_info : [];
    const targetInfo = isPlainObject(swipeInfoList[swipeId]) ? swipeInfoList[swipeId] : null;

    const parseInfoTime = (info) => {
        if (!isPlainObject(info)) {
            return Number.NaN;
        }
        for (const field of [info.gen_finished, info.send_date, info.gen_started]) {
            if (typeof field === 'number' && Number.isFinite(field)) {
                return field;
            }
            if (typeof field === 'string' && field.trim()) {
                const parsed = Date.parse(field);
                if (Number.isFinite(parsed)) {
                    return parsed;
                }
            }
        }
        return Number.NaN;
    };

    const anySwipeHasTimestamp = swipeInfoList.some(info => Number.isFinite(parseInfoTime(info)));
    if (Number.isFinite(legacyTs) && anySwipeHasTimestamp) {
        const targetTs = parseInfoTime(targetInfo);
        if (!Number.isFinite(targetTs)) {
            return false;
        }
        return Math.abs(legacyTs - targetTs) <= 15000;
    }

    return swipeId === totalSwipes - 1;
}

function normalizeStoredSlipRecord(raw) {
    if (!isPlainObject(raw)) {
        return null;
    }
    const model = normalizeModelDisplayName(raw.model);
    const api = normalizeApiDisplayName(raw.api);
    const preset = normalizePresetDisplayName(raw.preset);
    if (!model && !api && !preset) {
        return null;
    }
    return {
        version: 2,
        ...(Number.isInteger(raw.swipeId) ? { swipeId: raw.swipeId } : {}),
        model,
        api,
        preset,
        capturedAt: typeof raw.capturedAt === 'string' && raw.capturedAt
            ? raw.capturedAt
            : new Date().toISOString(),
    };
}

function readStoredSlipForSwipe(message, swipeId, liveSwipeId) {
    if (!isPlainObject(message) || !Number.isInteger(swipeId) || swipeId < 0) {
        return null;
    }

    const fromSwipeInfo = normalizeStoredSlipRecord(
        message.swipe_info?.[swipeId]?.extra?.[SLIP_SWIPE_EXTRA_KEY],
    );
    if (fromSwipeInfo) {
        return fromSwipeInfo;
    }

    if (swipeId === liveSwipeId) {
        const topExtraRec = message.extra?.[SLIP_SWIPE_EXTRA_KEY];
        if (isPlainObject(topExtraRec) && (topExtraRec.swipeId === undefined || topExtraRec.swipeId === swipeId)) {
            const normalizedTop = normalizeStoredSlipRecord(topExtraRec);
            if (normalizedTop) {
                return normalizedTop;
            }
        }
    }

    const fromMap = normalizeStoredSlipRecord(
        message[SLIP_MAP_MESSAGE_KEY]?.[String(swipeId)],
    );
    if (fromMap) {
        return fromMap;
    }

    return null;
}

/**
 * 将某个 Swipe 的模型与预设快照写入消息对象：
 * 1. message.swipe_info[swipeId].extra.baibaiModelPresetSlip（随酒馆原生翻页切换与删页自动同步）
 * 2. 若写入页正是当前激活页 message.swipe_id，同步写入 message.extra.baibaiModelPresetSlip（防止酒馆下次切页时用 message.extra 覆盖回 swipe_info）
 * 3. message.baibaiModelPresetSlipBySwipe[String(swipeId)]（兜底索引映射）
 */
function recordSwipeModelPresetSlip(message, swipeId, payload) {
    if (!isPlainObject(message) || message.is_user || !Number.isInteger(swipeId) || swipeId < 0) {
        return null;
    }

    const existing = readStoredSlipForSwipe(
        message,
        swipeId,
        Number.isInteger(message.swipe_id) ? Math.max(0, message.swipe_id) : 0,
    );

    const swipeInfoExtra = isPlainObject(message.swipe_info?.[swipeId]?.extra)
        ? message.swipe_info[swipeId].extra
        : null;
    const activeSwipeId = Number.isInteger(message.swipe_id) ? Math.max(0, message.swipe_id) : 0;
    const isCurrentActiveSwipe = swipeId === activeSwipeId;

    const model = normalizeModelDisplayName(payload?.model)
        || normalizeModelDisplayName(swipeInfoExtra?.model)
        || (isCurrentActiveSwipe ? normalizeModelDisplayName(message.extra?.model) : '')
        || existing?.model
        || '';

    const api = normalizeApiDisplayName(payload?.api)
        || normalizeApiDisplayName(swipeInfoExtra?.api)
        || (isCurrentActiveSwipe ? normalizeApiDisplayName(message.extra?.api) : '')
        || existing?.api
        || '';

    const preset = normalizePresetDisplayName(payload?.preset)
        || existing?.preset
        || '';

    const capturedAt = typeof payload?.capturedAt === 'string' && payload.capturedAt
        ? payload.capturedAt
        : (existing?.capturedAt || new Date().toISOString());

    const record = {
        version: 2,
        swipeId,
        model,
        api,
        preset,
        capturedAt,
    };

    if (!Array.isArray(message.swipe_info)) {
        message.swipe_info = [];
    }
    if (!isPlainObject(message.swipe_info[swipeId])) {
        message.swipe_info[swipeId] = {
            send_date: isCurrentActiveSwipe ? message.send_date : undefined,
            gen_started: isCurrentActiveSwipe ? message.gen_started : undefined,
            gen_finished: isCurrentActiveSwipe ? message.gen_finished : undefined,
            extra: isCurrentActiveSwipe && isPlainObject(message.extra)
                ? JSON.parse(JSON.stringify(message.extra))
                : {},
        };
    }
    if (!isPlainObject(message.swipe_info[swipeId].extra)) {
        message.swipe_info[swipeId].extra = {};
    }
    message.swipe_info[swipeId].extra[SLIP_SWIPE_EXTRA_KEY] = { ...record };

    if (isCurrentActiveSwipe) {
        if (!isPlainObject(message.extra)) {
            message.extra = {};
        }
        message.extra[SLIP_SWIPE_EXTRA_KEY] = { ...record };
    }

    if (!isPlainObject(message[SLIP_MAP_MESSAGE_KEY])) {
        message[SLIP_MAP_MESSAGE_KEY] = {};
    }
    message[SLIP_MAP_MESSAGE_KEY][String(swipeId)] = { ...record };

    return record;
}

/**
 * 在对某条已有 AI 消息发起新 Swipe 生成之前，抢先为当前旧 Swipe 固化一次模型与预设快照，
 * 防止酒馆生成新 Swipe 时覆写顶层 message.extra.model 导致旧页模型丢失。
 */
function backfillCurrentSwipeBeforeNewSwipe(message) {
    if (!isPlainObject(message) || message.is_user || message.is_system) {
        return null;
    }
    const currentSwipeId = Number.isInteger(message.swipe_id) && message.swipe_id >= 0
        ? message.swipe_id
        : 0;
    const existing = readStoredSlipForSwipe(message, currentSwipeId, currentSwipeId);
    if (existing?.model && existing?.preset) {
        return existing;
    }

    const swipeExtra = isPlainObject(message.swipe_info?.[currentSwipeId]?.extra)
        ? message.swipe_info[currentSwipeId].extra
        : null;
    const model = existing?.model
        || normalizeModelDisplayName(swipeExtra?.model)
        || normalizeModelDisplayName(message.extra?.model);
    const api = existing?.api
        || normalizeApiDisplayName(swipeExtra?.api)
        || normalizeApiDisplayName(message.extra?.api);

    let preset = existing?.preset || '';
    if (!preset) {
        const legacy = extractLegacySlipRecord(message);
        if (canAttributeLegacyPresetToSwipe(message, currentSwipeId, legacy)) {
            preset = legacy.preset;
        }
    }

    if (!model && !api && !preset) {
        return null;
    }

    return recordSwipeModelPresetSlip(message, currentSwipeId, {
        model,
        api,
        preset,
        capturedAt: existing?.capturedAt || new Date().toISOString(),
    });
}

function matchesPendingGeneration(pendingGeneration, chatId, mesId, swipeId) {
    if (!isPlainObject(pendingGeneration)) {
        return false;
    }
    if (chatId && pendingGeneration.chatId && pendingGeneration.chatId !== chatId) {
        return false;
    }
    return pendingGeneration.targetMesId === mesId && pendingGeneration.targetSwipeId === swipeId;
}

function parseTimestampTitleModel(timestampTitle) {
    if (typeof timestampTitle !== 'string' || !timestampTitle.trim()) {
        return '';
    }
    const match = timestampTitle.trim().match(/^.+?\s+-\s+(.+)$/);
    return match?.[1] ? normalizeModelDisplayName(match[1]) : '';
}

/**
 * 解析指定楼层、指定展示翻页的最终模型与预设信息。
 */
function resolveSwipeModelPresetSlip({
    message,
    mesId,
    displayedSwipeId,
    liveSwipeId,
    pendingGeneration = null,
    chatId = '',
    timestampTitle = '',
} = {}) {
    if (!isPlainObject(message) || message.is_user || message.is_system) {
        return null;
    }

    const safeDisplayedSwipe = Number.isInteger(displayedSwipeId) && displayedSwipeId >= 0
        ? displayedSwipeId
        : 0;
    const safeLiveSwipe = Number.isInteger(liveSwipeId) && liveSwipeId >= 0
        ? liveSwipeId
        : safeDisplayedSwipe;
    const totalSwipes = Array.isArray(message.swipes) ? Math.max(1, message.swipes.length) : 1;
    const isViewingLiveSwipe = safeDisplayedSwipe === safeLiveSwipe;

    const stored = readStoredSlipForSwipe(message, safeDisplayedSwipe, safeLiveSwipe);
    const swipeExtra = isPlainObject(message.swipe_info?.[safeDisplayedSwipe]?.extra)
        ? message.swipe_info[safeDisplayedSwipe].extra
        : null;
    const nestedTopExtra = isPlainObject(message.extra?.extra) ? message.extra.extra : null;
    const pendingMatched = matchesPendingGeneration(pendingGeneration, chatId, mesId, safeDisplayedSwipe)
        ? pendingGeneration
        : null;

    // 1. 解析本页 Model（严格隔离其他翻页）
    let model = stored?.model
        || normalizeModelDisplayName(swipeExtra?.model)
        || normalizeModelDisplayName(pendingMatched?.model)
        || '';

    if (!model && isViewingLiveSwipe && (totalSwipes <= 1 || !swipeExtra)) {
        model = normalizeModelDisplayName(nestedTopExtra?.model ?? message.extra?.model);
    }

    if (!model) {
        const apiCandidate = stored?.api
            || normalizeApiDisplayName(swipeExtra?.api)
            || normalizeApiDisplayName(pendingMatched?.api)
            || (isViewingLiveSwipe && (totalSwipes <= 1 || !swipeExtra)
                ? normalizeApiDisplayName(nestedTopExtra?.api ?? message.extra?.api)
                : '');
        if (apiCandidate) {
            model = apiCandidate;
        }
    }

    if (!model && isViewingLiveSwipe && totalSwipes <= 1) {
        model = parseTimestampTitleModel(timestampTitle);
    }

    const modelMissing = !model;
    const modelText = model || '模型未记录';

    // 2. 解析本页 Preset（严格隔离其他翻页）
    let preset = stored?.preset
        || normalizePresetDisplayName(pendingMatched?.preset)
        || '';

    if (!preset) {
        const legacy = extractLegacySlipRecord(message);
        if (canAttributeLegacyPresetToSwipe(message, safeDisplayedSwipe, legacy)) {
            preset = legacy.preset;
        }
    }

    const presetMissing = !preset;
    const presetText = preset || '旧页未载';

    return {
        mesId,
        swipeId: safeDisplayedSwipe,
        modelText,
        modelMissing,
        presetText,
        presetMissing,
    };
}

function buildSlipRenderData(resolved, displayMode = 'both', customIcon = DEFAULT_SLIP_ICON) {
    const mode = normalizeSlipDisplayMode(displayMode);
    if (!resolved || mode === 'off') {
        return {
            visible: false,
            mode,
            icon: normalizeSlipIcon(customIcon),
            showModel: false,
            modelText: '',
            modelMissing: true,
            showPreset: false,
            presetText: '',
            presetMissing: true,
            signature: `off|${normalizeSlipIcon(customIcon)}`,
        };
    }

    const icon = normalizeSlipIcon(customIcon);
    const showModel = mode === 'both' || mode === 'model';
    const showPreset = mode === 'both' || mode === 'preset';
    const signature = [
        mode,
        icon,
        resolved.swipeId,
        showModel ? resolved.modelText : '',
        showModel ? Number(resolved.modelMissing) : '',
        showPreset ? resolved.presetText : '',
        showPreset ? Number(resolved.presetMissing) : '',
    ].join('|');

    return {
        visible: true,
        mode,
        icon,
        showModel,
        modelText: resolved.modelText,
        modelMissing: resolved.modelMissing,
        showPreset,
        presetText: resolved.presetText,
        presetMissing: resolved.presetMissing,
        signature,
    };
}

export {
    DEFAULT_SLIP_ICON,
    LEGACY_PROVENANCE_KEY,
    LEGACY_SLIP_DATA_KEY,
    SLIP_DISPLAY_MODES,
    SLIP_DISPLAY_MODE_LABELS,
    SLIP_MAP_MESSAGE_KEY,
    SLIP_SWIPE_EXTRA_KEY,
    backfillCurrentSwipeBeforeNewSwipe,
    buildSlipRenderData,
    canAttributeLegacyPresetToSwipe,
    cycleSlipDisplayMode,
    extractLegacySlipRecord,
    isTrackedSlipGenerationType,
    normalizeApiDisplayName,
    normalizeModelDisplayName,
    normalizePresetDisplayName,
    normalizeSlipDisplayMode,
    normalizeSlipIcon,
    recordSwipeModelPresetSlip,
    resolveDisplayedSwipeIndex,
    resolveLiveSwipeIndex,
    resolvePredictedGenerationTarget,
    resolveSwipeModelPresetSlip,
};
