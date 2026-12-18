import assert from 'node:assert/strict';
import test from 'node:test';
import {
    clampTruncationContinueMaxAttempts,
    collectThinkingTagSpecs,
    detectReplyTruncation,
    enhanceContinueCompletionPayload,
    hasMeaningfulContinueProgress,
    inspectCodeFenceClosure,
    parseTagSpecs,
    stitchSplitReasoningAfterContinue,
} from '../src/features/generateTruncationContinueCore.js';

test('1. 解析正文与自定义思维链标签（支持纯标签名、XML 形式、自定义起止分隔符与宿主自动读取）', () => {
    const bodySpecs = parseTagSpecs('content\n<status>\ncontent\n【正文】|【/正文】');
    assert.equal(bodySpecs.length, 3);
    assert.equal(bodySpecs[0].open, '<content>');
    assert.equal(bodySpecs[0].close, '</content>');
    assert.equal(bodySpecs[1].open, '<status>');
    assert.equal(bodySpecs[2].open, '【正文】');
    assert.equal(bodySpecs[2].close, '【/正文】');

    const thinkingSpecs = collectThinkingTagSpecs({
        autoReadHost: true,
        customText: 'think\ncheck_list\n【思考】|【/思考】',
        powerUserSettings: {
            reasoning: {
                prefix: '<check_list>\n',
                suffix: '\n</check_list>',
            },
        },
    });
    // check_list 应该自动去重，不会重复两份
    assert.equal(thinkingSpecs.length, 3);
    assert.equal(thinkingSpecs[0].tagName, 'check_list');
    assert.equal(thinkingSpecs[1].tagName, 'think');
    assert.equal(thinkingSpecs[2].open, '【思考】');
});

test('2. 正文 <content> 截断判定与防误判（含普通无标签回复、完整闭合、嵌套/多次出现）', () => {
    // 截断：有 <content> 无 </content>
    const cut = detectReplyTruncation(
        { mes: '<content>夜色低垂，他推开木门，话说到一半突然' },
        { bodyTagsText: 'content', checkThinking: true },
    );
    assert.equal(cut.truncated, true);
    assert.equal(cut.kind, 'body_tag');
    assert.deepEqual(cut.missingClosers, ['</content>']);
    assert.ok(cut.anchorTail.endsWith('话说到一半突然'));

    // 正常闭合：不触发
    const ok = detectReplyTruncation(
        { mes: '<content>夜色低垂，他推开木门说完所有台词。</content>' },
        { bodyTagsText: 'content', checkThinking: true },
    );
    assert.equal(ok.truncated, false);

    // 不含 <content> 的普通短回复（如 OOC）：绝不误触发
    const ooc = detectReplyTruncation(
        { mes: '好的，接下来我会加快剧情节奏。' },
        { bodyTagsText: 'content', checkThinking: true },
    );
    assert.equal(ooc.truncated, false);

    // 完全空回复：不触发截断续写
    const empty = detectReplyTruncation(
        { mes: '   ', extra: {} },
        { bodyTagsText: 'content', checkThinking: true },
    );
    assert.equal(empty.truncated, false);
});

test('3. 自定义思维链在原文 mes 中被截断（含宿主自动读取的 check_list 与自定义分隔符）', () => {
    const res1 = detectReplyTruncation(
        { mes: '<check_list>\n1. 检查角色情绪\n2. 梳理上一轮伏笔，还没写完' },
        {
            bodyTagsText: 'content',
            checkThinking: true,
            autoReadHostReasoning: true,
            powerUserSettings: { reasoning: { prefix: '<check_list>\n', suffix: '\n</check_list>' } },
        },
    );
    assert.equal(res1.truncated, true);
    assert.equal(res1.kind, 'thinking_in_mes');
    assert.deepEqual(res1.missingClosers, ['</check_list>']);

    const res2 = detectReplyTruncation(
        { mes: '【思考】先分析一下当前局势，接下来打算' },
        {
            bodyTagsText: 'content',
            checkThinking: true,
            autoReadHostReasoning: false,
            customThinkingTagsText: '【思考】|【/思考】',
        },
    );
    assert.equal(res2.truncated, true);
    assert.equal(res2.kind, 'thinking_in_mes');
    assert.deepEqual(res2.missingClosers, ['【/思考】']);
});

test('4. 思维链被酒馆抽离到 extra.reasoning 且正文为空的截断判定', () => {
    const res = detectReplyTruncation(
        {
            mes: '',
            extra: { reasoning: '第一步：核对人物设定。\n第二步：正准备写正文前达到上限' },
        },
        {
            bodyTagsText: 'content',
            checkThinking: true,
            autoReadHostReasoning: true,
            powerUserSettings: { reasoning: { prefix: '<check_list>\n', suffix: '\n</check_list>' } },
        },
    );
    assert.equal(res.truncated, true);
    assert.equal(res.kind, 'thinking_only_empty_body');
    assert.equal(res.activeThinkingSpec.close, '</check_list>');
    assert.ok(res.thinkingContextToRestore.startsWith('<check_list>\n'));
    assert.ok(res.thinkingContextToRestore.includes('正准备写正文前达到上限'));
});

test('5. 可选未闭合代码块围栏检测（支持反引号与波浪线，且不被完整状态栏误判）', () => {
    assert.equal(inspectCodeFenceClosure('<content>\n```html\n<div class="status">未写完').unclosed, true);
    assert.equal(inspectCodeFenceClosure('<content>\n```html\n<div>完成</div>\n```\n</content>').unclosed, false);

    const cut = detectReplyTruncation(
        { mes: '<content>正文写完</content>\n```html\n<div>状态栏一半' },
        { bodyTagsText: 'content', checkCodeFence: true },
    );
    assert.equal(cut.truncated, true);
    assert.equal(cut.kind, 'code_fence');
    assert.deepEqual(cut.missingClosers, ['```']);
});

test('6. 防失忆锚点注入：升级 Nudge、补回丢失思维链、自动兼容 Prefill vs 强锚点模式', () => {
    // 场景 A：Gemini/GPT Nudge 模式（尾部是 user Continue Nudge）
    const detBody = detectReplyTruncation(
        { mes: '<content>她握紧手中的信封，低声说道：“其实那天晚上' },
        { bodyTagsText: 'content' },
    );
    const nudgePayload = {
        messages: [
            { role: 'user', content: '你为什么藏起那封信？' },
            { role: 'assistant', content: '<content>她握紧手中的信封，低声说道：“其实那天晚上' },
            { role: 'user', content: '[Continue your last message without repeating its original content.]' },
        ],
    };
    const r1 = enhanceContinueCompletionPayload(nudgePayload, detBody, { anchorEnabled: true, anchorMode: 'auto' });
    assert.equal(r1.modified, true);
    assert.equal(r1.strategy, 'replace-nudge');
    assert.ok(nudgePayload.messages[2].content.includes('其实那天晚上'));
    assert.ok(nudgePayload.messages[2].content.includes('</content>'));

    // 场景 B：Claude/DeepSeek 原生 Prefill（尾部是 assistant）
    const prefillAuto = {
        messages: [
            { role: 'user', content: '继续' },
            { role: 'assistant', content: '<content>他转身走向窗边' },
        ],
    };
    const r2 = enhanceContinueCompletionPayload(prefillAuto, detBody, { anchorEnabled: true, anchorMode: 'auto' });
    assert.equal(r2.modified, false);
    assert.equal(r2.strategy, 'keep-prefill');
    assert.equal(prefillAuto.messages.length, 2);

    // 场景 C：强锚点模式（专治误开 Prefill 的 Gemini/GPT/中转失忆）
    const prefillForce = {
        messages: [
            { role: 'user', content: '继续' },
            { role: 'assistant', content: '<content>他转身走向窗边' },
        ],
    };
    const r3 = enhanceContinueCompletionPayload(prefillForce, detBody, { anchorEnabled: true, anchorMode: 'force' });
    assert.equal(r3.modified, true);
    assert.equal(r3.strategy, 'force-append-anchor');
    assert.equal(prefillForce.messages.length, 3);
    assert.equal(prefillForce.messages[2].role, 'user');
    assert.ok(prefillForce.messages[2].content.includes('</content>'));

    // 场景 D：思维链被抽进 extra.reasoning 且正文为空，ST 发出的 assistant 消息为空 → 自动补回思维链上下文
    const detThinking = detectReplyTruncation(
        { mes: '', extra: { reasoning: '思路1：检查角色关系\n思路2：铺垫转折' } },
        {
            bodyTagsText: 'content',
            checkThinking: true,
            autoReadHostReasoning: true,
            powerUserSettings: { reasoning: { prefix: '<check_list>\n', suffix: '\n</check_list>' } },
        },
    );
    const emptyAssistantPayload = {
        messages: [
            { role: 'user', content: '下一步怎么发展？' },
            { role: 'assistant', content: '' },
            { role: 'user', content: '[Continue]' },
        ],
    };
    const r4 = enhanceContinueCompletionPayload(emptyAssistantPayload, detThinking, { anchorEnabled: true, anchorMode: 'auto' });
    assert.equal(r4.modified, true);
    assert.ok(emptyAssistantPayload.messages[1].content.includes('<check_list>'));
    assert.ok(emptyAssistantPayload.messages[1].content.includes('铺垫转折'));
    assert.ok(emptyAssistantPayload.messages[2].content.includes('</check_list>'));
    assert.ok(emptyAssistantPayload.messages[2].content.includes('</content>'));
});

test('7. 跨段思维链缝合（extra.reasoning 半截 + 续写后 mes 开头残留闭合标签）', () => {
    const activeSpec = { isXml: true, tagName: 'check_list', open: '<check_list>', close: '</check_list>' };
    const beforeSnapshot = {
        kind: 'thinking_only_empty_body',
        reasoning: '第一步：核对时间线',
        mes: '',
    };
    const afterMessage = {
        mes: '第二步：补完结尾思考</check_list>\n<content>他推开门走了进来。</content>',
        extra: { reasoning: '第一步：核对时间线' },
    };

    const stitched = stitchSplitReasoningAfterContinue(beforeSnapshot, afterMessage, activeSpec);
    assert.equal(stitched.stitched, true);
    assert.equal(stitched.nextReasoning, '第一步：核对时间线\n第二步：补完结尾思考');
    assert.equal(stitched.nextMes, '<content>他推开门走了进来。</content>');

    // 若 mes 内自己完整重开了 <check_list>...</check_list>，则不强行拆合
    const reopened = stitchSplitReasoningAfterContinue(
        beforeSnapshot,
        { mes: '<check_list>新思考</check_list>\n<content>正文</content>', extra: { reasoning: '旧思考' } },
        activeSpec,
    );
    assert.equal(reopened.stitched, false);
});

test('8. 无进展/复读熔断与最大续写次数范围限制', () => {
    assert.equal(clampTruncationContinueMaxAttempts(0), 1);
    assert.equal(clampTruncationContinueMaxAttempts(99), 5);
    assert.equal(clampTruncationContinueMaxAttempts('bad'), 2);
    assert.equal(clampTruncationContinueMaxAttempts(3), 3);

    // 续写几乎没有新增内容 → 熔断
    assert.equal(
        hasMeaningfulContinueProgress(
            { mes: '<content>截断了', reasoning: '' },
            { mes: '<content>截断了  \n', reasoning: '' },
        ),
        false,
    );

    // 正常续写新增有效剧情 → 放行
    assert.equal(
        hasMeaningfulContinueProgress(
            { mes: '<content>截断了', reasoning: '' },
            { mes: '<content>截断了，随后她把门轻轻合上。</content>', reasoning: '' },
        ),
        true,
    );

    // 仅复读末尾长片段 → 熔断
    const base = '<content>这是一段已经输出完毕的前文内容，最后这一句非常长用来检测模型是否原地复读。';
    const tail = '最后这一句非常长用来检测模型是否原地复读。';
    assert.equal(
        hasMeaningfulContinueProgress(
            { mes: base, reasoning: '' },
            { mes: base + tail, reasoning: '' },
        ),
        false,
    );
});
