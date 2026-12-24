import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildFullAuditUserPrompt,
    parseFullAuditOutput,
    partitionFloorForAudit,
    splitParagraphsForAudit,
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
});
