import assert from 'node:assert/strict';
import test from 'node:test';
import {
    applyEditedTextToMessageObject,
    applyRawRangeReplacement,
    findBestRawSegmentRange,
    splitRawParagraphsWithOffsets,
} from '../src/chat/paragraphEditCore.js';

test('精确定位并替换可见正文段落，跳过前面 <think> 里的相同文本', () => {
    const raw = [
        '<think>',
        '这里重复了那句话：她端起杏仁茶轻轻抿了一口。',
        '</think>',
        '',
        '她端起杏仁茶轻轻抿了一口。',
        '',
        '窗外细雨绵绵。',
    ].join('\n');

    const seg = findBestRawSegmentRange(raw, '她端起杏仁茶轻轻抿了一口。');
    assert.ok(seg);
    assert.equal(seg.insideThink, false);
    assert.equal(seg.text, '她端起杏仁茶轻轻抿了一口。');

    const updated = applyRawRangeReplacement(raw, seg, '她放下茶杯望向窗外。');
    assert.ok(updated.includes('这里重复了那句话：她端起杏仁茶轻轻抿了一口。'));
    assert.ok(updated.includes('\n\n她放下茶杯望向窗外。\n\n窗外细雨绵绵。'));
});

test('存在多段重复文本时，按点击位置偏移量命中对应那一段', () => {
    const raw = '她叹了口气。\n\n中段剧情很长。\n\n她叹了口气。';
    const secondStart = raw.lastIndexOf('她叹了口气。');

    const seg = findBestRawSegmentRange(raw, '她叹了口气。', { expectedRawOffset: secondStart + 2 });
    assert.ok(seg);
    assert.equal(seg.start, secondStart);

    const updated = applyRawRangeReplacement(raw, seg, '她轻笑了一声。');
    assert.equal(updated, '她叹了口气。\n\n中段剧情很长。\n\n她轻笑了一声。');
});

test('替换内容含 $& / $1 / 管道符 | / 花括号 {: :} 时不被误解析', () => {
    const raw = '<newspaper>17:30|晚报标题</newspaper>\n\n正文段落。';
    const seg = findBestRawSegmentRange(raw, '17:30 · 晚报标题');
    assert.ok(seg);
    assert.equal(seg.text, '<newspaper>17:30|晚报标题</newspaper>');

    const replacement = '<newspaper>18:00|$& $1 {: keep :}</newspaper>';
    const updated = applyRawRangeReplacement(raw, seg, replacement);
    assert.equal(updated, `${replacement}\n\n正文段落。`);
});

test('正则美化卡片调换顺序或添加装饰词时仍可命中对应单段', () => {
    const raw = [
        '第一段正文描写。',
        '',
        '<status>时间：2026年11月30日 19:52 | 地点：老茶馆 | 心情：平静</status>',
        '',
        '最后一段剧情。',
    ].join('\n');

    const seg = findBestRawSegmentRange(raw, '老茶馆', {
        cardCleanText: 'PLACE 老茶馆 · 19:52 · 2026年11月30日 · 平静',
    });
    assert.ok(seg);
    assert.equal(seg.text, '<status>时间：2026年11月30日 19:52 | 地点：老茶馆 | 心情：平静</status>');
});

test('支持分隔线 hr 与三反引号代码块匹配', () => {
    const raw = '第一段\n\n---\n\n```json\n{"hp": 100}\n```';

    const hrSeg = findBestRawSegmentRange(raw, '', { isHr: true });
    assert.ok(hrSeg);
    assert.equal(hrSeg.text, '---');

    const codeSeg = findBestRawSegmentRange(raw, '{"hp": 100}', { isCodeBlock: true });
    assert.ok(codeSeg);
    assert.equal(codeSeg.text, '```json\n{"hp": 100}\n```');
});

test('applyEditedTextToMessageObject 同步更新 mes 与当前 swipe', () => {
    const msg = {
        mes: '旧内容',
        swipe_id: 1,
        swipes: ['候选0', '旧内容', '候选2'],
    };

    applyEditedTextToMessageObject(msg, '新内容');
    assert.equal(msg.mes, '新内容');
    assert.equal(msg.swipes[1], '新内容');
    assert.equal(msg.swipes[0], '候选0');
});

test('splitRawParagraphsWithOffsets 正确切分 <content> 标签与 HTML 注释并保持偏移精确', () => {
    const raw = '<content>\n<!-- comment -->\n第一段。\n\n第二段。\n</content>';
    const paras = splitRawParagraphsWithOffsets(raw);
    assert.equal(paras.length, 2);
    assert.equal(raw.slice(paras[0].start, paras[0].end), '第一段。');
    assert.equal(raw.slice(paras[1].start, paras[1].end), '第二段。');
});
