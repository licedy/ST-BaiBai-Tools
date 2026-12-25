import assert from 'node:assert/strict';
import test from 'node:test';
import {
    isRenderedGraphicDescriptor,
    resolveGenerationLockState,
    shouldAllowNativeRenderEmit,
    shouldSkipMessageForGeneration,
} from '../src/chat/statusBarRenderGuardCore.js';

test('resolveGenerationLockState locks on any active generation/streaming signal', () => {
    const baseNow = 10000;

    assert.equal(resolveGenerationLockState({ now: baseNow }).locked, false);

    assert.equal(
        resolveGenerationLockState({ stateGenerationActive: true, now: baseNow }).locked,
        true,
    );
    assert.equal(
        resolveGenerationLockState({ hostIsGenerating: true, now: baseNow }).locked,
        true,
    );
    assert.equal(
        resolveGenerationLockState({ isSendPress: true, now: baseNow }).locked,
        true,
    );

    const activeProc = resolveGenerationLockState({
        processor: { isFinished: false, isStopped: false, messageId: 12 },
        now: baseNow,
    });
    assert.equal(activeProc.locked, true);
    assert.equal(activeProc.activeMessageId, 12);

    const finishedProc = resolveGenerationLockState({
        processor: { isFinished: true, isStopped: false, messageId: 12 },
        now: baseNow,
    });
    assert.equal(finishedProc.locked, false);

    assert.equal(
        resolveGenerationLockState({
            now: baseNow,
            lastStreamActivityAt: baseNow - 800,
            streamActivityWindowMs: 1800,
        }).locked,
        true,
    );
    assert.equal(
        resolveGenerationLockState({
            now: baseNow,
            lastStreamActivityAt: baseNow - 2500,
            streamActivityWindowMs: 1800,
        }).locked,
        false,
    );
});

test('shouldSkipMessageForGeneration protects streaming floor and post-generation grace window', () => {
    const now = 20000;
    const activeLock = { locked: true, activeMessageId: 8 };

    assert.equal(
        shouldSkipMessageForGeneration({ mesId: 8, latestMesId: 8, generationLock: activeLock, now }),
        true,
    );
    assert.equal(
        shouldSkipMessageForGeneration({ mesId: 3, latestMesId: 8, generationLock: activeLock, now }),
        false,
    );

    // 若锁定时无法确认具体 messageId，至少保护最新楼层
    const unknownTargetLock = { locked: true, activeMessageId: null };
    assert.equal(
        shouldSkipMessageForGeneration({ mesId: 8, latestMesId: 8, generationLock: unknownTargetLock, now }),
        true,
    );

    // 生成刚结束 400ms（仍在 1400ms 缓冲期内），跳过刚生成的楼层，避免抢跑宿主/第三方渲染器
    const idleLock = { locked: false, activeMessageId: null };
    assert.equal(
        shouldSkipMessageForGeneration({
            mesId: 8,
            latestMesId: 8,
            generationLock: idleLock,
            now,
            lastGenerationEndedAt: now - 400,
            recentlyGeneratedMesId: 8,
            postGenerationGraceMs: 1400,
        }),
        true,
    );

    // 超过缓冲期后恢复扫描
    assert.equal(
        shouldSkipMessageForGeneration({
            mesId: 8,
            latestMesId: 8,
            generationLock: idleLock,
            now,
            lastGenerationEndedAt: now - 1600,
            recentlyGeneratedMesId: 8,
            postGenerationGraceMs: 1400,
        }),
        false,
    );
});

test('shouldAllowNativeRenderEmit blocks re-emit on freshly generated messages and caps cold-start retries to 1', () => {
    const now = 50000;

    // 刚生成完成 3 秒内绝不重复广播 CHARACTER_MESSAGE_RENDERED
    assert.equal(
        shouldAllowNativeRenderEmit({
            mesId: 10,
            now,
            recentlyGeneratedMesId: 10,
            lastGenerationEndedAt: now - 3000,
            recentGenerationNoEmitMs: 15000,
            attempts: 0,
            maxNativeRetries: 1,
        }),
        false,
    );

    // 冷启动/历史旧楼层允许最多唤醒 1 次
    assert.equal(
        shouldAllowNativeRenderEmit({
            mesId: 4,
            now,
            recentlyGeneratedMesId: 10,
            lastGenerationEndedAt: now - 3000,
            recentGenerationNoEmitMs: 15000,
            attempts: 0,
            maxNativeRetries: 1,
        }),
        true,
    );

    // 已唤醒 1 次后不再重复广播
    assert.equal(
        shouldAllowNativeRenderEmit({
            mesId: 4,
            now,
            recentlyGeneratedMesId: null,
            lastGenerationEndedAt: 0,
            attempts: 1,
            maxNativeRetries: 1,
        }),
        false,
    );

    // 同一楼层若已存在宿主/第三方渲染产物（如 TH-render / 非兜底 iframe），严禁再次广播 CHARACTER_MESSAGE_RENDERED
    assert.equal(
        shouldAllowNativeRenderEmit({
            mesId: 4,
            now,
            recentlyGeneratedMesId: null,
            lastGenerationEndedAt: 0,
            attempts: 0,
            maxNativeRetries: 1,
            blockAlreadyHasHostRender: true,
        }),
        false,
    );
});

test('isRenderedGraphicDescriptor recognizes third-party rendered graphics without flagging plain text or story paragraphs', () => {
    assert.equal(isRenderedGraphicDescriptor({ hasNonGuardIframe: true }), true);
    assert.equal(isRenderedGraphicDescriptor({ hasRenderedSvg: true }), true);
    assert.equal(isRenderedGraphicDescriptor({ hasCanvas: true }), true);
    assert.equal(isRenderedGraphicDescriptor({ hasShadowRoot: true }), true);
    assert.equal(isRenderedGraphicDescriptor({ hasRenderedDataAttr: true }), true);

    // 紧邻 <pre> 的独立渲染图或渲染卡片
    assert.equal(
        isRenderedGraphicDescriptor({
            tagName: 'IMG',
            src: 'data:image/png;base64,abc',
            hasNonEmojiImg: true,
            isDataOrBlobImg: true,
        }),
        true,
    );
    assert.equal(
        isRenderedGraphicDescriptor({
            tagName: 'DIV',
            hasNonEmojiImg: true,
        }),
        true,
    );

    // 表情包/头像不视为渲染产物
    assert.equal(
        isRenderedGraphicDescriptor({
            tagName: 'IMG',
            classNames: 'emoji',
            src: '/img/smile.png',
        }),
        false,
    );

    // 普通正文 <p> 内的常规配图不误拦截状态栏补救，但 data:/blob: 渲染图或带渲染器类名时识别为已渲染
    assert.equal(
        isRenderedGraphicDescriptor({
            tagName: 'P',
            hasNonEmojiImg: true,
            isInsideParagraph: true,
            isDataOrBlobImg: false,
            hasRendererClassHint: false,
        }),
        false,
    );
    assert.equal(
        isRenderedGraphicDescriptor({
            tagName: 'P',
            hasNonEmojiImg: true,
            isInsideParagraph: true,
            isDataOrBlobImg: true,
        }),
        true,
    );

    // 普通纯文本段落
    assert.equal(
        isRenderedGraphicDescriptor({
            tagName: 'P',
        }),
        false,
    );
});
