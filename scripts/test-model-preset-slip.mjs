import assert from 'node:assert/strict';
import test from 'node:test';
import {
    backfillCurrentSwipeBeforeNewSwipe,
    buildSlipRenderData,
    cycleSlipDisplayMode,
    recordSwipeModelPresetSlip,
    resolveDisplayedSwipeIndex,
    resolveLiveSwipeIndex,
    resolvePredictedGenerationTarget,
    resolveSwipeModelPresetSlip,
} from '../src/chat/modelPresetSlipCore.js';

test('per-swipe model and preset records stay strictly isolated across multiple swipes', () => {
    const message = {
        name: '角色A',
        is_user: false,
        swipe_id: 0,
        mes: '第一页回复',
        swipes: ['第一页回复', '第二页回复', '第三页回复'],
        swipe_info: [
            { extra: { model: 'claude-3-7-sonnet' } },
            { extra: { model: 'models/gemini-2.5-pro' } },
            { extra: { model: 'deepseek-reasoner' } },
        ],
        extra: { model: 'deepseek-reasoner' },
    };

    recordSwipeModelPresetSlip(message, 0, {
        model: 'claude-3-7-sonnet',
        api: 'claude',
        preset: '古典克制预设 v1',
    });

    message.swipe_id = 1;
    recordSwipeModelPresetSlip(message, 1, {
        model: 'models/gemini-2.5-pro',
        api: 'makersuite',
        preset: '现代群像预设 v2',
    });

    message.swipe_id = 2;
    recordSwipeModelPresetSlip(message, 2, {
        model: 'deepseek-reasoner',
        api: 'deepseek',
        preset: '悬疑推理预设 v3',
    });

    const s0 = resolveSwipeModelPresetSlip({
        message,
        mesId: 8,
        displayedSwipeId: 0,
        liveSwipeId: 2,
    });
    const s1 = resolveSwipeModelPresetSlip({
        message,
        mesId: 8,
        displayedSwipeId: 1,
        liveSwipeId: 2,
    });
    const s2 = resolveSwipeModelPresetSlip({
        message,
        mesId: 8,
        displayedSwipeId: 2,
        liveSwipeId: 2,
    });

    assert.equal(s0.modelText, 'claude-3-7-sonnet');
    assert.equal(s0.presetText, '古典克制预设 v1');
    assert.equal(s1.modelText, 'gemini-2.5-pro');
    assert.equal(s1.presetText, '现代群像预设 v2');
    assert.equal(s2.modelText, 'deepseek-reasoner');
    assert.equal(s2.presetText, '悬疑推理预设 v3');
});

test('generationSwipePreview peeking resolves historical swipe slip while background swipe is generating', () => {
    const message = {
        name: '角色A',
        is_user: false,
        swipe_id: 1,
        mes: '后台流式生成中…',
        swipes: ['历史第1页正文', '后台流式生成中…'],
        swipe_info: [
            { extra: { model: 'claude-sonnet-4-5' } },
            { extra: { model: 'gemini-2.5-pro' } },
        ],
        extra: { model: 'gemini-2.5-pro' },
    };

    recordSwipeModelPresetSlip(message, 0, {
        model: 'claude-sonnet-4-5',
        preset: '预设甲',
    });

    const previewSession = {
        mesId: 12,
        viewIndex: 0,
        liveIndex: 1,
        status: 'generating',
    };

    const pendingGeneration = {
        chatId: 'chat-1',
        targetMesId: 12,
        targetSwipeId: 1,
        model: 'gemini-2.5-pro',
        preset: '预设乙',
    };

    const displayedWhilePeeking = resolveDisplayedSwipeIndex(message, 12, previewSession);
    const liveIdx = resolveLiveSwipeIndex(message, 12, previewSession);
    assert.equal(displayedWhilePeeking, 0);
    assert.equal(liveIdx, 1);

    const peekResolved = resolveSwipeModelPresetSlip({
        message,
        mesId: 12,
        displayedSwipeId: displayedWhilePeeking,
        liveSwipeId: liveIdx,
        pendingGeneration,
        chatId: 'chat-1',
    });
    assert.equal(peekResolved.modelText, 'claude-sonnet-4-5');
    assert.equal(peekResolved.presetText, '预设甲');

    // 切回正在生成的第 2 页（index 1）时，立即展示 pendingGeneration 中的新组合
    previewSession.viewIndex = 1;
    const liveResolved = resolveSwipeModelPresetSlip({
        message,
        mesId: 12,
        displayedSwipeId: resolveDisplayedSwipeIndex(message, 12, previewSession),
        liveSwipeId: liveIdx,
        pendingGeneration,
        chatId: 'chat-1',
    });
    assert.equal(liveResolved.modelText, 'gemini-2.5-pro');
    assert.equal(liveResolved.presetText, '预设乙');

    // 其他历史楼层（如 mesId=10）绝不会被本轮 pendingGeneration 串染
    const olderMessage = {
        name: '角色A',
        is_user: false,
        swipe_id: 0,
        mes: '更早的楼层',
        extra: { model: 'gpt-4o' },
    };
    const olderResolved = resolveSwipeModelPresetSlip({
        message: olderMessage,
        mesId: 10,
        displayedSwipeId: 0,
        liveSwipeId: 0,
        pendingGeneration,
        chatId: 'chat-1',
    });
    assert.equal(olderResolved.modelText, 'gpt-4o');
    assert.equal(olderResolved.presetText, '旧页未载');
    assert.equal(olderResolved.presetMissing, true);
});

test('legacy TavernHelper 模型预设笺 data works on single swipe and never leaks across mismatched swipes', () => {
    const singleSwipeLegacy = {
        name: '角色A',
        is_user: false,
        swipe_id: 0,
        mes: '旧存档单页消息',
        extra: { model: 'claude-3-5-sonnet' },
        data: {
            __tavern_helper_model_preset_slip: {
                version: 1,
                preset: '旧版酒馆助手预设',
                captured_at: '2026-12-20T10:00:00.000Z',
            },
        },
    };

    const singleResolved = resolveSwipeModelPresetSlip({
        message: singleSwipeLegacy,
        mesId: 3,
        displayedSwipeId: 0,
        liveSwipeId: 0,
    });
    assert.equal(singleResolved.modelText, 'claude-3-5-sonnet');
    assert.equal(singleResolved.presetText, '旧版酒馆助手预设');

    // 当用户在旧单页楼层发起新 Swipe 前，backfill 能抢先把第 0 页旧模型与预设固化下来
    const backfilled = backfillCurrentSwipeBeforeNewSwipe(singleSwipeLegacy);
    assert.equal(backfilled.model, 'claude-3-5-sonnet');
    assert.equal(backfilled.preset, '旧版酒馆助手预设');

    // 多翻页旧存档：顶层 legacy 记录是第 2 页生成时覆盖写入的，时间戳不匹配第 1 页时绝不谎报到第 1 页
    const multiSwipeLegacy = {
        name: '角色A',
        is_user: false,
        swipe_id: 1,
        swipes: ['第1页旧文', '第2页新文'],
        swipe_info: [
            {
                gen_finished: '2026-12-20T10:00:00.000Z',
                extra: { model: 'claude-3-5-sonnet' },
            },
            {
                gen_finished: '2026-12-20T10:05:00.000Z',
                extra: { model: 'gemini-2.5-pro' },
            },
        ],
        extra: { model: 'gemini-2.5-pro' },
        data: {
            __tavern_helper_model_preset_slip: {
                version: 1,
                preset: '仅属于第2页的预设',
                captured_at: '2026-12-20T10:05:02.000Z',
            },
        },
    };

    const legacyPage0 = resolveSwipeModelPresetSlip({
        message: multiSwipeLegacy,
        mesId: 4,
        displayedSwipeId: 0,
        liveSwipeId: 1,
    });
    assert.equal(legacyPage0.modelText, 'claude-3-5-sonnet');
    assert.equal(legacyPage0.presetText, '旧页未载');
    assert.equal(legacyPage0.presetMissing, true);

    const legacyPage1 = resolveSwipeModelPresetSlip({
        message: multiSwipeLegacy,
        mesId: 4,
        displayedSwipeId: 1,
        liveSwipeId: 1,
    });
    assert.equal(legacyPage1.modelText, 'gemini-2.5-pro');
    assert.equal(legacyPage1.presetText, '仅属于第2页的预设');
    assert.equal(legacyPage1.presetMissing, false);
});

test('resolvePredictedGenerationTarget and display mode cycling behave deterministically', () => {
    const chatAfterUser = [{ is_user: true, mes: '你好' }];
    assert.deepEqual(resolvePredictedGenerationTarget(chatAfterUser, 'normal'), {
        targetMesId: 1,
        targetSwipeId: 0,
    });

    const chatWithAssistant = [
        { is_user: true, mes: '你好' },
        { is_user: false, mes: '回复1', swipe_id: 0, swipes: ['回复1'] },
    ];
    assert.deepEqual(resolvePredictedGenerationTarget(chatWithAssistant, 'swipe'), {
        targetMesId: 1,
        targetSwipeId: 1,
    });

    assert.equal(cycleSlipDisplayMode('both'), 'model');
    assert.equal(cycleSlipDisplayMode('model'), 'preset');
    assert.equal(cycleSlipDisplayMode('preset'), 'off');
    assert.equal(cycleSlipDisplayMode('off'), 'both');

    const render = buildSlipRenderData(
        {
            mesId: 1,
            swipeId: 0,
            modelText: 'claude-3-7',
            modelMissing: false,
            presetText: '预设A',
            presetMissing: false,
        },
        'both',
        '✦',
    );
    assert.equal(render.visible, true);
    assert.equal(render.icon, '✦');
    assert.equal(render.showModel, true);
    assert.equal(render.showPreset, true);
});
