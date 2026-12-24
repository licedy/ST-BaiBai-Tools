import assert from 'node:assert/strict';
import test from 'node:test';
import {
    applyChangesToFloorText,
    buildFullAuditUserPrompt,
    buildFullPolishUserPrompt,
    chunkSegmentsForPolish,
    computeInlineDiff,
    createDefaultAuditScope,
    findBalancedTagSpans,
    matchAuditRuleProfileByModel,
    parseFullAuditOutput,
    parseFullPolishOutput,
    parseRegexRuleInput,
    parseTagRuleInput,
    partitionFloorForAudit,
    splitParagraphsForAudit,
    summarizeAuditScope,
} from '../src/pen/api/fullAuditCore.js';

function applyReplacementsLikeUi(text, replacements) {
    if (!replacements.size) return text;
    const parts = text.split(/(\r\n|\n|\r)/);
    let paragraph = 0;
    let output = '';

    for (let index = 0; index < parts.length; index += 2) {
        const line = parts[index] ?? '';
        const lineEnding = parts[index + 1] ?? '';
        if (!line.trim()) {
            output += line + lineEnding;
            continue;
        }
        paragraph += 1;
        const replacement = replacements.get(paragraph);
        if (replacement === '') {
            continue;
        }
        let rendered = line;
        if (replacement !== undefined) {
            const original = line.trim();
            const start = line.indexOf(original);
            rendered = `${line.slice(0, start)}${replacement}${line.slice(start + original.length)}`;
        }
        output += rendered + lineEnding;
    }

    if (!text.match(/(?:\r\n|\n|\r)$/)) {
        output = output.replace(/(?:\r\n|\n|\r)$/, '');
    }
    return output.trim() ? output : '';
}

test('partitionFloorForAudit protects thinking, HTML comments, code fences, details, and pure XML wrapper lines', () => {
    const rawFloor = [
        '<think>',
        '先构思一下本轮剧情走向，不能出现禁词。',
        '</think>',
        '<Draft>',
        '<content>',
        '<!-- seg:1 历史写作草稿注释',
        '[初稿]：这是一段草稿。',
        '-->',
        '窗外的雨声渐歇，沈砚把灯芯挑亮了半分。',
        '那不是犹豫，而是一种名为试探的情绪在胸口蔓延，像石子投入湖面。',
        '“先坐吧。”他把热茶推过去，指尖在杯壁停了一瞬。',
        '</content>',
        '</Draft>',
        '```html',
        '<div class="statusbar">好感度：65</div>',
        '```',
        '<details>',
        '<summary>角色心声</summary>',
        '今晚风有点凉。',
        '</details>',
    ].join('\n\n');

    const partition = partitionFloorForAudit(rawFloor);

    assert.equal(partition.segments.length, 3);
    assert.deepEqual(
        partition.segments.map(s => ({ seg: s.seg, text: s.text })),
        [
            { seg: 1, text: '窗外的雨声渐歇，沈砚把灯芯挑亮了半分。' },
            { seg: 2, text: '那不是犹豫，而是一种名为试探的情绪在胸口蔓延，像石子投入湖面。' },
            { seg: 3, text: '“先坐吧。”他把热茶推过去，指尖在杯壁停了一瞬。' },
        ],
    );

    const paragraphs = splitParagraphsForAudit(rawFloor);
    for (const p of paragraphs) {
        const isStory = partition.segments.some(s => s.paragraph === p.id);
        assert.equal(partition.protectedIds.has(p.id), !isStory);
    }
});

test('two-level nested scope strips newspaper, image### blocks, and Chinese XML status bars while preserving inline <content> shells', () => {
    const rawFloor = [
        '<newspaper> 2010-10-23|星期六|04:05 / 陆鸢 # 暗潮蜕壳 # 深秋 ✦雾沉高楼 </newspaper>',
        '<content>刚才失控叫出来的尾音现在想起来都让人脚趾发麻，可身体深处那股被勾起来的酥痒，偏偏还悬在半空没落下去。',
        'image###1boy, 1girl, dark bedroom, messy white sheets, dim ambient night light, 1216x832###',
        '“往被子里钻什么，不怕闷得慌啊。”</content>',
        '<时间>2010年10月23日 04:28 周六 · 🌙夜雾 11℃</时间>',
        '<位置>Figueroa街South Park高层公寓 · 主卧大床</位置>',
        '<心迹注>这姑娘私底下诚实的劲儿太让人上头了。</心迹注>',
        '<日程>◈ 01:07   主卧大床初次缠绵',
        '◈ 03:18   应付半夜回次卧的室友</日程>',
    ].join('\n\n');

    const scope = createDefaultAuditScope();
    const summary = summarizeAuditScope(scope);
    assert.ok(summary.bannerText.includes('<content>'));

    const partition = partitionFloorForAudit(rawFloor, [], { auditScope: scope });
    assert.equal(partition.whitelistMatched, true);
    assert.equal(partition.segments.length, 2);
    assert.equal(partition.segments[0].prefix, '<content>');
    assert.equal(
        partition.segments[0].text,
        '刚才失控叫出来的尾音现在想起来都让人脚趾发麻，可身体深处那股被勾起来的酥痒，偏偏还悬在半空没落下去。',
    );
    assert.equal(partition.segments[1].text, '“往被子里钻什么，不怕闷得慌啊。”');
    assert.equal(partition.segments[1].suffix, '</content>');

    const modelReply = `<audit_output>
<!-- seg:1 | 病灶：命中禁词“偏偏”与模糊量词“那股” -->
刚才失控叫出来的尾音现在想起来都让人脚趾发麻，可身体深处被勾起来的酥痒，却还悬在半空没落下去。
<!-- seg:2 | 病灶：命中B9方言补语“得慌” -->
“往被子里钻什么，不怕闷着啊。”
</audit_output>`;

    const parsed = parseFullAuditOutput(modelReply, partition.segments);
    assert.equal(parsed.changes.length, 2);
    assert.equal(
        parsed.changes[0].replacement,
        '<content>刚才失控叫出来的尾音现在想起来都让人脚趾发麻，可身体深处被勾起来的酥痒，却还悬在半空没落下去。',
    );
    assert.equal(parsed.changes[1].replacement, '“往被子里钻什么，不怕闷着啊。”</content>');
    assert.equal(parsed.verdicts.length, 2);
    assert.equal(parsed.verdicts[0].passed, false);

    const accepted = new Map(parsed.changes.map(c => [c.paragraph, c.replacement]));
    const finalText = applyReplacementsLikeUi(rawFloor, accepted);
    assert.ok(finalText.includes('<newspaper> 2010-10-23'));
    assert.ok(finalText.includes('image###1boy, 1girl, dark bedroom'));
    assert.ok(finalText.includes('<时间>2010年10月23日'));
    assert.ok(finalText.includes('◈ 03:18   应付半夜回次卧的室友</日程>'));
    assert.ok(finalText.includes('<content>刚才失控叫出来的尾音'));
    assert.ok(finalText.includes('“往被子里钻什么，不怕闷着啊。”</content>'));
});

test('plain floor without <content> safely falls back to full message while still applying Level 2 sub-tags and group toggles', () => {
    const rawFloor = [
        '<status attr="top"><status>嵌套同名子状态</status>外层状态</status>',
        '第一段纯正文。',
        '第二段纯正文。',
        'image###portrait, moonlight###',
    ].join('\n\n');

    const scope = createDefaultAuditScope();
    const balanced = findBalancedTagSpans(rawFloor, 'status');
    assert.equal(balanced.length, 1);

    const partition1 = partitionFloorForAudit(rawFloor, [], { auditScope: scope });
    assert.equal(partition1.whitelistFallback, true);
    assert.deepEqual(
        partition1.segments.map(s => s.text),
        ['第一段纯正文。', '第二段纯正文。'],
    );

    // 手动打叉排除第 2 段（对应原始 paragraph 2）后立即重排 seg 序号
    const firstStoryParagraphId = partition1.segments[0].paragraph;
    const partitionExcluded = partitionFloorForAudit(rawFloor, [], {
        auditScope: scope,
        manualExcludedIds: [firstStoryParagraphId],
    });
    assert.equal(partitionExcluded.manualExcludedIds.has(firstStoryParagraphId), true);
    assert.equal(partitionExcluded.segments.length, 1);
    assert.equal(partitionExcluded.segments[0].seg, 1);
    assert.equal(partitionExcluded.segments[0].text, '第二段纯正文。');

    // 关闭默认保护分组总开关后，<status> 不再由分组标签剥离
    for (const grp of scope.protectedGroups) {
        grp.enabled = false;
    }
    const partitionGroupOff = partitionFloorForAudit(rawFloor, [], { auditScope: scope });
    assert.equal(partitionGroupOff.segments.length, 3);
});

test('matchAuditRuleProfileByModel matches model preset slip keywords case-insensitively and falls back to default', () => {
    const profiles = [
        {
            id: 'p-default',
            name: '通用默认方案',
            modelKeywords: '',
            rules: 'DEFAULT_RULES',
            isDefault: true,
        },
        {
            id: 'p-claude',
            name: 'Claude 去爹味方案',
            modelKeywords: 'claude, sonnet',
            rules: 'CLAUDE_RULES',
            isDefault: false,
        },
        {
            id: 'p-gemini',
            name: 'Gemini 去翻译腔方案',
            modelKeywords: 'gemini，pro',
            rules: 'GEMINI_RULES',
            isDefault: false,
        },
    ];

    const m1 = matchAuditRuleProfileByModel(profiles, 'anthropic/Claude-3.7-Sonnet-Thinking');
    assert.equal(m1.autoMatched, true);
    assert.equal(m1.profile.id, 'p-claude');
    assert.equal(m1.matchedKeyword, 'claude');

    const m2 = matchAuditRuleProfileByModel(profiles, 'pg-gemini-2.5-pro-preview');
    assert.equal(m2.autoMatched, true);
    assert.equal(m2.profile.id, 'p-gemini');

    const m3 = matchAuditRuleProfileByModel(profiles, 'deepseek-r1');
    assert.equal(m3.autoMatched, false);
    assert.equal(m3.profile.id, 'p-default');

    const m4 = matchAuditRuleProfileByModel(profiles, '模型未记录');
    assert.equal(m4.autoMatched, false);
    assert.equal(m4.profile.id, 'p-default');
});

test('parseTagRuleInput, parseRegexRuleInput, and computeInlineDiff work accurately', () => {
    const tag1 = parseTagRuleInput('<context>//正文');
    assert.equal(tag1.ok, true);
    assert.equal(tag1.tag, 'context');
    assert.equal(tag1.label, '正文');

    const rx1 = parseRegexRuleInput('image###[\\s\\S]*?###//生图块');
    assert.equal(rx1.ok, true);
    assert.equal(rx1.pattern, 'image###[\\s\\S]*?###');
    assert.equal(rx1.name, '生图块');

    const badRx = parseRegexRuleInput('[unclosed//坏正则');
    assert.equal(badRx.ok, false);

    const diff = computeInlineDiff(
        '“往被子里钻什么，不怕闷得慌啊。”',
        '“往被子里钻什么，不怕闷着啊。”',
    );
    assert.deepEqual(diff.originalSpans, [
        { type: 'equal', text: '“往被子里钻什么，不怕闷' },
        { type: 'del', text: '得慌' },
        { type: 'equal', text: '啊。”' },
    ]);
    assert.deepEqual(diff.revisedSpans, [
        { type: 'equal', text: '“往被子里钻什么，不怕闷' },
        { type: 'add', text: '着' },
        { type: 'equal', text: '啊。”' },
    ]);
});

test('parseFullAuditOutput extracts only violating segments with reasons and preserves untouched blocks on reassembly', () => {
    const rawFloor = [
        '<think>',
        '思维链内容原封不动',
        '</think>',
        '<content>',
        '窗外的雨声渐歇，沈砚把灯芯挑亮了半分。',
        '那不是犹豫，而是一种名为试探的情绪在胸口蔓延，像石子投入湖面。',
        '“先坐吧。”他把热茶推过去，指尖在杯壁停了一瞬。',
        '</content>',
        '```json',
        '{"hp":100}',
        '```',
    ].join('\n\n');

    const partition = partitionFloorForAudit(rawFloor);
    const prompt = buildFullAuditUserPrompt({
        segments: partition.segments,
        auditRules: '<HARD_BAN>禁止不是…而是…及石子投入湖面</HARD_BAN>',
        extraNote: '保持古风克制',
    });
    assert.ok(prompt.includes('[seg:1]'));
    assert.ok(prompt.includes('[seg:2]'));
    assert.ok(prompt.includes('[seg:3]'));

    const modelReply = `
<think>
逐段核查：seg:1 自然成立通过；seg:2 命中“不是…而是…”与“名为…的情绪”“石子投入湖面”；seg:3 自然对白通过。
</think>
<audit_output>
<!-- seg:1 | 通过 -->
<!-- seg:2 | 病灶：命中“不是…而是…”套路句式及“名为…的情绪/石子入湖”陈词 -->
他眉梢几不可察地顿了顿，终究没急着追问，只借着添茶的动作探看对方神色。
<!-- seg:3 | 通过 -->
</audit_output>
`;

    const parsed = parseFullAuditOutput(modelReply, partition.segments);
    assert.equal(parsed.allPassed, false);
    assert.equal(parsed.auditedCount, 3);
    assert.equal(parsed.passedCount, 2);
    assert.equal(parsed.changes.length, 1);
    assert.equal(parsed.changes[0].seg, 2);
    assert.equal(parsed.changes[0].paragraph, partition.segments[1].paragraph);
    assert.equal(parsed.changes[0].reason, '命中“不是…而是…”套路句式及“名为…的情绪/石子入湖”陈词');
    assert.equal(
        parsed.changes[0].replacement,
        '他眉梢几不可察地顿了顿，终究没急着追问，只借着添茶的动作探看对方神色。',
    );
    assert.ok(parsed.rawOutput.includes('<think>'));

    const accepted = new Map(parsed.changes.map(c => [c.paragraph, c.replacement]));
    const finalText = applyReplacementsLikeUi(rawFloor, accepted);

    assert.ok(finalText.includes('<think>\n\n思维链内容原封不动\n\n</think>'));
    assert.ok(finalText.includes('窗外的雨声渐歇，沈砚把灯芯挑亮了半分。'));
    assert.ok(finalText.includes('他眉梢几不可察地顿了顿，终究没急着追问，只借着添茶的动作探看对方神色。'));
    assert.ok(!finalText.includes('石子投入湖面'));
    assert.ok(finalText.includes('```json\n\n{"hp":100}\n\n```'));
});

test('parseFullAuditOutput recognizes all-passed floors without generating spurious diffs', () => {
    const rawFloor = '第一段自然顺畅。\n\n第二段对白干净利落。';
    const partition = partitionFloorForAudit(rawFloor);
    const modelReply = `<audit_output>
<!-- seg:1 | 通过 -->
<!-- seg:2 | 无实质问题，放行 -->
</audit_output>`;

    const parsed = parseFullAuditOutput(modelReply, partition.segments);
    assert.equal(parsed.allPassed, true);
    assert.equal(parsed.auditedCount, 2);
    assert.equal(parsed.passedCount, 2);
    assert.equal(parsed.changes.length, 0);
    assert.equal(parsed.verdicts.length, 2);
    assert.equal(parsed.verdicts.every(v => v.passed), true);
});

test('full-text polish chunks around stripped image### anchors and × excluded paragraphs, supports paragraph merging/splitting, and writes back losslessly', () => {
    const rawFloor = [
        '<newspaper> 2010-10-23|星期六|04:05 / 陆鸢 # 暗潮蜕壳 </newspaper>',
        '<content>第一段：窗外夜雾沉沉，那不是困倦，而是一种名为羞赧的情绪在蔓延。',
        '第二段：她把脸埋进枕头里，呼吸有些发烫。',
        '第三段：指尖还攥着床单边缘没有松开。',
        'image###1boy, 1girl, dim bedroom, white sheets, 1216x832###',
        '第四段：这一段用户觉得写得很好，手动点 × 锁定原样保留。',
        '第五段：“往被子里钻什么，不怕闷得慌啊。”他低笑了一声，伸手把被角往下拨开寸许。</content>',
        '<时间>2010年10月23日 04:28 周六 · 🌙夜雾 11℃</时间>',
        '<心迹注>这姑娘私底下诚实的劲儿太让人上头了。</心迹注>',
    ].join('\n\n');

    const scope = createDefaultAuditScope();
    // P1=<newspaper>, P2=第一段(<content>), P3=第二段, P4=第三段, P5=image###, P6=第四段(×排除), P7=第五段(</content>), P8=<时间>, P9=<心迹注>
    const partition = partitionFloorForAudit(rawFloor, [], {
        auditScope: scope,
        manualExcludedIds: [6],
    });

    assert.equal(partition.segments.length, 4);
    const blocks = chunkSegmentsForPolish(partition.segments);
    // P2..P4 为连续的 block:1；中间隔了 P5(生图块) 与 P6(手动打叉)，因此 P7 独立为 block:2
    assert.equal(blocks.length, 2);
    assert.deepEqual(blocks[0].paragraphIds, [2, 3, 4]);
    assert.equal(blocks[0].prefix, '<content>');
    assert.equal(blocks[0].suffix, '');
    assert.deepEqual(blocks[1].paragraphIds, [7]);
    assert.equal(blocks[1].prefix, '');
    assert.equal(blocks[1].suffix, '</content>');

    const polishPrompt = buildFullPolishUserPrompt({
        blocks,
        auditRules: '<HARD_BAN>禁止不是…而是…及名为…的情绪、得慌</HARD_BAN>',
        polishStyleGuide: '用具体肢体微动作替代心理贴标签，长短句有呼吸感',
        extraNote: '保持深夜私密松弛氛围',
    });
    assert.ok(polishPrompt.includes('[block:1]'));
    assert.ok(polishPrompt.includes('[block:2]'));
    assert.ok(polishPrompt.includes('90%–115%'));

    // 模拟 AI 在 block:1 将原 3 段合并重组为 2 段，在 block:2 将原 1 段拆分为 2 段
    const modelReply = `<think>
block:1 原三段含“不是…而是…”套路，重组为两段具象动作描写；block:2 拆开对白与拨被角动作提升呼吸感。
</think>
<polish_output>
<!-- block:1 | 润色重点：消除心理贴标签套话，合段重组夜雾与埋脸攥单的动作细节 -->
窗外夜雾沉沉漫过玻璃，耳根未散的热意却一路烧到了颈侧。

她索性把滚烫的脸埋进软枕深处，指节仍紧紧攥着身下微皱的床单边缘，迟迟没有松开。
<!-- block:2 | 润色重点：去除方言补语“得慌”，拆开低笑与拨被角动作增强节奏 -->
“往被子里钻什么，不怕闷着啊。”

头顶落下他低哑的一声轻笑，温热指腹随即搭上被沿，不紧不慢地往下拨开了寸许。
</polish_output>`;

    const parsed = parseFullPolishOutput(modelReply, blocks);
    assert.equal(parsed.allPassed, false);
    assert.equal(parsed.auditedCount, 2);
    assert.equal(parsed.passedCount, 0);
    assert.equal(parsed.changes.length, 2);

    assert.equal(parsed.changes[0].paragraph, 2);
    assert.equal(parsed.changes[0].endParagraph, 4);
    assert.equal(parsed.changes[0].block, 1);
    assert.ok(parsed.changes[0].replacement.startsWith('<content>窗外夜雾沉沉漫过玻璃'));

    assert.equal(parsed.changes[1].paragraph, 7);
    assert.equal(parsed.changes[1].endParagraph, 7);
    assert.equal(parsed.changes[1].block, 2);
    assert.ok(parsed.changes[1].replacement.endsWith('不紧不慢地往下拨开了寸许。</content>'));

    const finalText = applyChangesToFloorText(rawFloor, parsed.changes);
    const expectedText = [
        '<newspaper> 2010-10-23|星期六|04:05 / 陆鸢 # 暗潮蜕壳 </newspaper>',
        '<content>窗外夜雾沉沉漫过玻璃，耳根未散的热意却一路烧到了颈侧。',
        '她索性把滚烫的脸埋进软枕深处，指节仍紧紧攥着身下微皱的床单边缘，迟迟没有松开。',
        'image###1boy, 1girl, dim bedroom, white sheets, 1216x832###',
        '第四段：这一段用户觉得写得很好，手动点 × 锁定原样保留。',
        '“往被子里钻什么，不怕闷着啊。”',
        '头顶落下他低哑的一声轻笑，温热指腹随即搭上被沿，不紧不慢地往下拨开了寸许。</content>',
        '<时间>2010年10月23日 04:28 周六 · 🌙夜雾 11℃</时间>',
        '<心迹注>这姑娘私底下诚实的劲儿太让人上头了。</心迹注>',
    ].join('\n\n');

    assert.equal(finalText, expectedText);
});

test('chunkSegmentsForPolish soft-splits long contiguous prose without leaving tiny orphan tail blocks', () => {
    const longParagraphs = Array.from({ length: 7 }, (_, i) => `第${i + 1}段叙事正文，`.repeat(15));
    const rawFloor = `<content>\n\n${longParagraphs.join('\n\n')}\n\n</content>`;
    const partition = partitionFloorForAudit(rawFloor);
    assert.equal(partition.segments.length, 7);

    // targetChars=300 时，每段约 120 字，每 3 段约 360 字自然切块；最后剩 1 段（约 120 字 < minOrphanChars 140）自动并入上一块防孤行
    const blocks = chunkSegmentsForPolish(partition.segments, {
        targetChars: 300,
        minOrphanChars: 140,
    });
    assert.equal(blocks.length, 2);
    assert.deepEqual(blocks[0].segmentIds, [1, 2, 3]);
    assert.deepEqual(blocks[1].segmentIds, [4, 5, 6, 7]);
});
