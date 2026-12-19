import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyCommittedSwipeToMessage,
    evaluateHorizontalSwipeGesture,
    extractHistoricalSwipeData,
    isSupportedSwipePreviewGenerationType,
    resolveSwipeGenerationSnapshot,
    stepSwipePreviewIndex,
} from '../src/chat/generationSwipePreviewCore.js';

test('仅对 swipe / regenerate / continue 启用生成翻页，normal / impersonate / quiet 不触发', () => {
    assert.equal(isSupportedSwipePreviewGenerationType('swipe'), true);
    assert.equal(isSupportedSwipePreviewGenerationType('regenerate'), true);
    assert.equal(isSupportedSwipePreviewGenerationType('continue'), true);
    assert.equal(isSupportedSwipePreviewGenerationType('normal'), false);
    assert.equal(isSupportedSwipePreviewGenerationType('impersonate'), false);
    assert.equal(isSupportedSwipePreviewGenerationType('quiet'), false);
    assert.equal(isSupportedSwipePreviewGenerationType(''), false);
});

test('swipe 触发时兼容 ST 尚未 push 新槽位与已 push 空槽位两种时机', () => {
    // 情况 A：ST 尚未把第 3 页 push 进 swipes，但 swipe_id 已指到 2
    const msgBeforePush = {
        is_user: false,
        is_system: false,
        mes: '第二页内容',
        swipes: ['第一页内容', '第二页内容'],
        swipe_id: 2,
    };
    const snapA = resolveSwipeGenerationSnapshot(msgBeforePush, 'swipe');
    assert.equal(snapA.totalSwipes, 3);
    assert.equal(snapA.liveIndex, 2);
    assert.equal(snapA.pendingNewSlot, true);

    // 随后流式开始，ST 往 swipes 末尾 push 了第 3 页，传入 previousSnapshot 后保持同一 liveIndex
    msgBeforePush.swipes.push('第三页正在流式输出');
    const snapAfterPush = resolveSwipeGenerationSnapshot(msgBeforePush, 'swipe', snapA);
    assert.equal(snapAfterPush.totalSwipes, 3);
    assert.equal(snapAfterPush.liveIndex, 2);
    assert.equal(snapAfterPush.pendingNewSlot, false);

    // 情况 B：GENERATION_STARTED 时 ST 已经 push 了空字符串槽位
    const msgAlreadyPushed = {
        is_user: false,
        is_system: false,
        mes: '',
        swipes: ['第一页内容', ''],
        swipe_id: 1,
    };
    const snapB = resolveSwipeGenerationSnapshot(msgAlreadyPushed, 'swipe');
    assert.equal(snapB.totalSwipes, 2);
    assert.equal(snapB.liveIndex, 1);
    assert.equal(snapB.pendingNewSlot, false);
});

test('首次单页消息执行 swipe（尚无 swipes 数组）时，保留第 0 页兜底正文供翻看', () => {
    const msg = {
        is_user: false,
        is_system: false,
        mes: '这是第一条回复正文',
        extra: { reasoning: '第一条的思考过程', reasoning_duration: 1200 },
    };
    const snap = resolveSwipeGenerationSnapshot(msg, 'swipe');
    assert.ok(snap);
    assert.equal(snap.totalSwipes, 2);
    assert.equal(snap.liveIndex, 1);

    const data = extractHistoricalSwipeData(msg, 0, snap.fallbackSwipe0);
    assert.equal(data.exists, true);
    assert.equal(data.text, '这是第一条回复正文');
    assert.equal(data.reasoning, '第一条的思考过程');
});

test('regenerate 在多页时可翻看其他页，单页时返回 null 不激活', () => {
    const singleSwipeMsg = {
        is_user: false,
        is_system: false,
        mes: '唯一回复',
        swipes: ['唯一回复'],
        swipe_id: 0,
    };
    assert.equal(resolveSwipeGenerationSnapshot(singleSwipeMsg, 'regenerate'), null);

    const multiSwipeMsg = {
        is_user: false,
        is_system: false,
        mes: '第二页重生成中',
        swipes: ['第一页旧文', '第二页重生成中', '第三页旧文'],
        swipe_id: 1,
    };
    const snap = resolveSwipeGenerationSnapshot(multiSwipeMsg, 'regenerate');
    assert.equal(snap.totalSwipes, 3);
    assert.equal(snap.liveIndex, 1);
});

test('翻页步进严格限制在 [0, totalSwipes - 1]，绝不越界触发新生成', () => {
    assert.equal(stepSwipePreviewIndex(2, 3, -1), 1);
    assert.equal(stepSwipePreviewIndex(0, 3, -1), 0);
    assert.equal(stepSwipePreviewIndex(2, 3, 1), 2);
    assert.equal(stepSwipePreviewIndex(1, 3, 1), 2);
});

test('evaluateHorizontalSwipeGesture 准确区分正常左/右滑与上下滚动、轻触、慢拖', () => {
    // 向右滑（dx > 0）=> 上一页 (-1)
    assert.equal(evaluateHorizontalSwipeGesture({ startX: 100, startY: 200, endX: 190, endY: 215, durationMs: 220 }), -1);
    // 向左滑（dx < 0）=> 下一页 (+1)
    assert.equal(evaluateHorizontalSwipeGesture({ startX: 220, startY: 200, endX: 130, endY: 190, durationMs: 260 }), 1);
    // 距离过短 => 忽略 (0)
    assert.equal(evaluateHorizontalSwipeGesture({ startX: 100, startY: 200, endX: 130, endY: 202, durationMs: 180 }), 0);
    // 纵向滚动为主 => 忽略 (0)
    assert.equal(evaluateHorizontalSwipeGesture({ startX: 100, startY: 200, endX: 160, endY: 340, durationMs: 250 }), 0);
    // 斜向滑动（横向占比不足）=> 忽略 (0)
    assert.equal(evaluateHorizontalSwipeGesture({ startX: 100, startY: 200, endX: 165, endY: 255, durationMs: 240 }), 0);
    // 慢速拖动超时 => 忽略 (0)
    assert.equal(evaluateHorizontalSwipeGesture({ startX: 100, startY: 200, endX: 220, endY: 205, durationMs: 1200 }), 0);
});

test('extractHistoricalSwipeData 只读提取历史正文与 swipe_info 思维链，不篡改原消息', () => {
    const msg = {
        is_user: false,
        mes: '第三页实时内容',
        swipe_id: 2,
        swipes: ['第一页正文', '第二页正文', '第三页实时内容'],
        swipe_info: [
            { extra: { reasoning: '第一页思考' } },
            { extra: { reasoning: '第二页思考', display_text: '第二页展示译文' } },
            { extra: { reasoning: '第三页实时思考' } },
        ],
    };

    const page0 = extractHistoricalSwipeData(msg, 0);
    assert.equal(page0.text, '第一页正文');
    assert.equal(page0.reasoning, '第一页思考');
    const page1 = extractHistoricalSwipeData(msg, 1);
    assert.equal(page1.text, '第二页展示译文');
    assert.equal(page1.reasoning, '第二页思考');
    // 原消息 swipe_id 与 mes 纹丝不动
    assert.equal(msg.swipe_id, 2);
    assert.equal(msg.mes, '第三页实时内容');
});

test('生成结束后点击「留在并切换到此页」安全同步 swipe_id / mes / extra（深拷贝防引用串扰）', () => {
    const extra0 = { reasoning: '旧思考', api: 'openai' };
    const msg = {
        is_user: false,
        mes: '新回复正文',
        swipe_id: 1,
        send_date: '2026-12-17 22:00',
        extra: { reasoning: '新思考' },
        swipes: ['历史第一页', '新回复正文'],
        swipe_info: [
            { send_date: '2026-12-17 21:50', extra: extra0 },
            { send_date: '2026-12-17 22:00', extra: { reasoning: '新思考' } },
        ],
    };

    const ok = applyCommittedSwipeToMessage(msg, 0);
    assert.equal(ok, true);
    assert.equal(msg.swipe_id, 0);
    assert.equal(msg.mes, '历史第一页');
    assert.equal(msg.send_date, '2026-12-17 21:50');
    assert.equal(msg.extra.reasoning, '旧思考');
    assert.notEqual(msg.extra, extra0);
});
