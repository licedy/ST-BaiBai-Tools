/**
 * 状态栏渲染守护纯逻辑辅助函数（无 DOM / 宿主副作用，便于单元测试）：
 * 1. 严格判定当前是否处于流式生成或生成刚结束的静默缓冲期，彻底杜绝流式半途介入；
 * 2. 严格限制全局 CHARACTER_MESSAGE_RENDERED 重发：刚生成完毕的楼层绝不重复广播，
 *    冷启动/切对话场景最多唤醒 1 次，防止其他渲染插件因重复事件画出双份内容；
 * 3. 识别各类非 iframe 渲染产物（SVG / Canvas / 渲染图 / Shadow DOM / 常见渲染容器），
 *    避免与第三方前端/图表渲染插件撞车产生两份结果。
 */

function normalizeMessageId(value) {
    if (value === null || value === undefined || value === '') {
        return null;
    }
    const num = Number(value);
    return Number.isInteger(num) && num >= 0 ? num : null;
}

function resolveGenerationLockState({
    stateGenerationActive = false,
    hostIsGenerating = false,
    isSendPress = false,
    processor = null,
    trackedMessageId = null,
    now = Date.now(),
    lastStreamActivityAt = 0,
    streamActivityWindowMs = 1800,
} = {}) {
    const processorActive = Boolean(
        processor
        && typeof processor === 'object'
        && !processor.isFinished
        && !processor.isStopped,
    );
    const recentStreamActivity = Boolean(
        lastStreamActivityAt > 0
        && now - lastStreamActivityAt >= 0
        && now - lastStreamActivityAt < streamActivityWindowMs,
    );

    const locked = Boolean(
        stateGenerationActive
        || hostIsGenerating
        || isSendPress
        || processorActive
        || recentStreamActivity,
    );

    const activeMessageId = processorActive
        ? normalizeMessageId(processor.messageId)
        : normalizeMessageId(trackedMessageId);

    return {
        locked,
        processorActive,
        activeMessageId,
    };
}

function shouldSkipMessageForGeneration({
    mesId,
    latestMesId = null,
    generationLock = null,
    now = Date.now(),
    lastGenerationEndedAt = 0,
    recentlyGeneratedMesId = null,
    postGenerationGraceMs = 1400,
} = {}) {
    const normalizedMesId = normalizeMessageId(mesId);
    if (normalizedMesId === null) {
        return true;
    }

    const normalizedLatest = normalizeMessageId(latestMesId);
    const normalizedRecent = normalizeMessageId(recentlyGeneratedMesId);

    if (generationLock?.locked) {
        if (generationLock.activeMessageId !== null) {
            if (normalizedMesId === generationLock.activeMessageId) {
                return true;
            }
        } else if (normalizedLatest === null || normalizedMesId === normalizedLatest) {
            return true;
        }
    }

    const inPostGenerationGrace = Boolean(
        lastGenerationEndedAt > 0
        && now - lastGenerationEndedAt >= 0
        && now - lastGenerationEndedAt < postGenerationGraceMs,
    );

    if (inPostGenerationGrace) {
        if (normalizedRecent !== null && normalizedMesId === normalizedRecent) {
            return true;
        }
        if (normalizedLatest !== null && normalizedMesId === normalizedLatest) {
            return true;
        }
    }

    return false;
}

function shouldAllowNativeRenderEmit({
    mesId,
    now = Date.now(),
    recentlyGeneratedMesId = null,
    lastGenerationEndedAt = 0,
    recentGenerationNoEmitMs = 15000,
    attempts = 0,
    maxNativeRetries = 1,
    lastAttemptAt = 0,
    minRetryIntervalMs = 600,
    blockAlreadyHasHostRender = false,
} = {}) {
    const normalizedMesId = normalizeMessageId(mesId);
    if (normalizedMesId === null) {
        return false;
    }

    // 该楼层（含 .mes_block 范围）若已存在任意宿主/第三方真实渲染产物，严禁重发 CHARACTER_MESSAGE_RENDERED，
    // 防止监听该事件且未去重的前端状态栏脚本被再次唤醒画出双份内容
    if (blockAlreadyHasHostRender) {
        return false;
    }

    const normalizedRecent = normalizeMessageId(recentlyGeneratedMesId);
    const isRecentlyGenerated = Boolean(
        normalizedRecent !== null
        && normalizedMesId === normalizedRecent
        && lastGenerationEndedAt > 0
        && now - lastGenerationEndedAt >= 0
        && now - lastGenerationEndedAt < recentGenerationNoEmitMs,
    );

    // 刚生成完成的楼层，酒馆原生已经派发过 CHARACTER_MESSAGE_RENDERED，严禁重复广播以免第三方插件双份渲染
    if (isRecentlyGenerated) {
        return false;
    }

    if (attempts >= maxNativeRetries) {
        return false;
    }

    if (lastAttemptAt > 0 && now - lastAttemptAt < minRetryIntervalMs) {
        return false;
    }

    return true;
}

function isRenderedGraphicDescriptor({
    tagName = '',
    classNames = '',
    src = '',
    hasShadowRoot = false,
    hasNonGuardIframe = false,
    hasCanvas = false,
    hasRenderedSvg = false,
    hasRenderedDataAttr = false,
    hasNonEmojiImg = false,
    isInsideParagraph = false,
    isDataOrBlobImg = false,
    hasRendererClassHint = false,
} = {}) {
    const upperTag = String(tagName || '').toUpperCase();
    const classes = String(classNames || '').toLowerCase();

    if (hasNonGuardIframe || hasShadowRoot || hasCanvas || hasRenderedSvg || hasRenderedDataAttr) {
        return true;
    }

    if (upperTag === 'IMG') {
        if (!src || classes.includes('emoji') || classes.includes('avatar')) {
            return false;
        }
        return true;
    }

    if (upperTag === 'P' || isInsideParagraph) {
        // 普通正文段落里的普通 Markdown 图片不视为“代码块已被渲染”，只有 data:/blob: 渲染图或带渲染器标识时才放行
        return Boolean(hasNonEmojiImg && (isDataOrBlobImg || hasRendererClassHint));
    }

    if (hasNonEmojiImg) {
        return true;
    }

    return false;
}

export {
    isRenderedGraphicDescriptor,
    normalizeMessageId,
    resolveGenerationLockState,
    shouldAllowNativeRenderEmit,
    shouldSkipMessageForGeneration,
};
