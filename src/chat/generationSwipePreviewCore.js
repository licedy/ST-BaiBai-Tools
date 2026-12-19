// 生成期间翻看历史 Swipe（生成翻页）纯函数核心模块
// 负责在不修改酒馆底层 chat[mesId] 数据的前提下，计算可用 Swipe 列表、实时生成页索引与翻页导航。

const SUPPORTED_GENERATION_TYPES = new Set(['swipe', 'regenerate', 'continue']);

/**
 * 判断当前生成类型是否属于「对已有 AI 楼层生成/重生成 Swipe」。
 * normal（发新消息）、impersonate（冒充）、quiet（后台静默）不启用生成翻页。
 */
function isSupportedSwipePreviewGenerationType(type) {
    if (typeof type !== 'string') {
        return false;
    }
    return SUPPORTED_GENERATION_TYPES.has(type.trim().toLowerCase());
}

/**
 * 根据消息对象和生成类型，推算生成期间的 Swipe 快照：
 * - totalSwipes: 总页数（含正在生成的那一页）
 * - liveIndex: 后台正在实时写入/生成的那一页索引（0-based）
 * - pendingNewSlot: ST 是否尚未把新槽位 push 进 message.swipes
 * - fallbackSwipe0: 若原消息尚未初始化 swipes 数组，记录第 0 页正文兜底
 *
 * 当总页数 < 2（没有其他历史页可翻）时返回 null。
 */
function resolveSwipeGenerationSnapshot(message, generationType, previousSnapshot = null) {
    if (!message || typeof message !== 'object' || message.is_user || message.is_system) {
        return null;
    }

    const normalizedType = typeof generationType === 'string'
        ? generationType.trim().toLowerCase()
        : (previousSnapshot?.generationType || '');

    if (!isSupportedSwipePreviewGenerationType(normalizedType)) {
        return null;
    }

    const rawSwipes = Array.isArray(message.swipes) ? message.swipes : null;
    const rawSwipeId = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;

    if (normalizedType === 'swipe') {
        if (rawSwipes && rawSwipes.length > 0) {
            // 如果上一次快照已经锁定了 liveIndex，优先保持一致并判断新槽位是否已落入 swipes
            if (previousSnapshot && previousSnapshot.generationType === 'swipe') {
                const lockedLive = previousSnapshot.liveIndex;
                const totalSwipes = Math.max(rawSwipes.length, lockedLive + 1);
                return {
                    generationType: 'swipe',
                    totalSwipes,
                    liveIndex: lockedLive,
                    pendingNewSlot: rawSwipes.length <= lockedLive,
                    fallbackSwipe0: previousSnapshot.fallbackSwipe0 ?? null,
                };
            }

            // 情况 A：ST 已经把 swipe_id 递增到 swipes.length，但尚未 push 新元素
            if (rawSwipeId >= rawSwipes.length) {
                return {
                    generationType: 'swipe',
                    totalSwipes: rawSwipes.length + 1,
                    liveIndex: rawSwipes.length,
                    pendingNewSlot: true,
                    fallbackSwipe0: null,
                };
            }

            // 情况 B：ST 已经把空字符串槽位 push 到末尾，且 swipe_id 指向末尾
            const lastIndex = rawSwipes.length - 1;
            if (rawSwipes.length >= 2 && rawSwipeId === lastIndex && String(rawSwipes[lastIndex] ?? '') === '') {
                return {
                    generationType: 'swipe',
                    totalSwipes: rawSwipes.length,
                    liveIndex: lastIndex,
                    pendingNewSlot: false,
                    fallbackSwipe0: null,
                };
            }

            // 情况 C：GENERATION_STARTED('swipe') 触发时，ST 还没递增 swipe_id 也还没 push 新槽位
            return {
                generationType: 'swipe',
                totalSwipes: rawSwipes.length + 1,
                liveIndex: rawSwipes.length,
                pendingNewSlot: true,
                fallbackSwipe0: null,
            };
        }

        // 兜底：单条消息首次 swipe，尚未建立 message.swipes 数组
        const originalText = previousSnapshot?.fallbackSwipe0?.text ?? String(message.mes ?? '');
        if (!originalText) {
            return null;
        }
        return {
            generationType: 'swipe',
            totalSwipes: 2,
            liveIndex: 1,
            pendingNewSlot: true,
            fallbackSwipe0: previousSnapshot?.fallbackSwipe0 ?? {
                text: originalText,
                reasoning: String(message.extra?.reasoning ?? ''),
                reasoningDuration: message.extra?.reasoning_duration ?? null,
            },
        };
    }

    // regenerate / continue：仅当已有至少 2 条 swipe 时才有历史页可翻
    if (!rawSwipes || rawSwipes.length < 2) {
        return null;
    }

    const clampedLive = Math.max(0, Math.min(rawSwipeId, rawSwipes.length - 1));
    return {
        generationType: normalizedType,
        totalSwipes: rawSwipes.length,
        liveIndex: clampedLive,
        pendingNewSlot: false,
        fallbackSwipe0: null,
    };
}

/**
 * 在 [0, totalSwipes - 1] 范围内步进页码（不越界、不触发新生成）。
 */
function stepSwipePreviewIndex(currentIndex, totalSwipes, delta) {
    if (!Number.isInteger(totalSwipes) || totalSwipes <= 0) {
        return 0;
    }
    const safeCurrent = Number.isInteger(currentIndex)
        ? Math.max(0, Math.min(currentIndex, totalSwipes - 1))
        : totalSwipes - 1;
    const step = Number.isFinite(delta) ? Math.trunc(delta) : 0;
    return Math.max(0, Math.min(safeCurrent + step, totalSwipes - 1));
}

/**
 * 读取指定历史 Swipe 的正文与思维链数据（只读，绝不修改 message）。
 */
function extractHistoricalSwipeData(message, swipeIndex, fallbackSwipe0 = null) {
    if (!message || typeof message !== 'object' || !Number.isInteger(swipeIndex) || swipeIndex < 0) {
        return { text: '', reasoning: '', reasoningDuration: null, exists: false };
    }

    if (Array.isArray(message.swipes) && swipeIndex < message.swipes.length) {
        const info = Array.isArray(message.swipe_info) ? message.swipe_info[swipeIndex] : null;
        const extra = info && typeof info.extra === 'object' ? info.extra : null;
        const displayText = typeof extra?.display_text === 'string' && extra.display_text ? extra.display_text : null;
        const text = displayText ?? String(message.swipes[swipeIndex] ?? '');
        const reasoning = typeof extra?.reasoning === 'string' ? extra.reasoning : '';
        const reasoningDuration = extra?.reasoning_duration ?? null;
        return { text, reasoning, reasoningDuration, exists: true };
    }

    if (swipeIndex === 0 && fallbackSwipe0 && typeof fallbackSwipe0.text === 'string') {
        return {
            text: fallbackSwipe0.text,
            reasoning: String(fallbackSwipe0.reasoning ?? ''),
            reasoningDuration: fallbackSwipe0.reasoningDuration ?? null,
            exists: true,
        };
    }

    return { text: '', reasoning: '', reasoningDuration: null, exists: false };
}

/**
 * 生成完全结束后，用户主动选择「留在并切换到此页」时，安全同步消息对象到目标 Swipe。
 */
function applyCommittedSwipeToMessage(message, swipeIndex) {
    if (
        !message
        || typeof message !== 'object'
        || !Array.isArray(message.swipes)
        || !Number.isInteger(swipeIndex)
        || swipeIndex < 0
        || swipeIndex >= message.swipes.length
    ) {
        return false;
    }

    message.swipe_id = swipeIndex;
    message.mes = String(message.swipes[swipeIndex] ?? '');

    const info = Array.isArray(message.swipe_info) ? message.swipe_info[swipeIndex] : null;
    if (info && typeof info === 'object') {
        if (info.send_date !== undefined) {
            message.send_date = info.send_date;
        }
        if (info.gen_started !== undefined) {
            message.gen_started = info.gen_started;
        }
        if (info.gen_finished !== undefined) {
            message.gen_finished = info.gen_finished;
        }
        if (info.extra && typeof info.extra === 'object') {
            message.extra = typeof structuredClone === 'function'
                ? structuredClone(info.extra)
                : JSON.parse(JSON.stringify(info.extra));
        }
    }

    return true;
}

/**
 * 判定水平滑动手势方向，与酒馆原生手势方向保持完全一致：
 * - 手指向右滑（deltaX > 0）：返回 -1（翻到上一页）
 * - 手指向左滑（deltaX < 0）：返回 +1（翻到下一页）
 * - 纵向滚动、短距离误触、过慢拖动：返回 0（不触发翻页）
 */
function evaluateHorizontalSwipeGesture({
    startX = 0,
    startY = 0,
    endX = 0,
    endY = 0,
    durationMs = 0,
    minDistancePx = 48,
    minHorizontalRatio = 1.45,
    maxDurationMs = 1000,
} = {}) {
    const dx = Number(endX) - Number(startX);
    const dy = Number(endY) - Number(startY);
    const dt = Number(durationMs);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
        return 0;
    }
    if (Number.isFinite(dt) && dt > maxDurationMs) {
        return 0;
    }
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    if (absX < minDistancePx) {
        return 0;
    }
    if (absY > 0 && absX < absY * minHorizontalRatio) {
        return 0;
    }
    return dx > 0 ? -1 : 1;
}

export {
    applyCommittedSwipeToMessage,
    evaluateHorizontalSwipeGesture,
    extractHistoricalSwipeData,
    isSupportedSwipePreviewGenerationType,
    resolveSwipeGenerationSnapshot,
    stepSwipePreviewIndex,
};
