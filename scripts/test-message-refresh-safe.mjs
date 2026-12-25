import assert from 'node:assert/strict';
import test from 'node:test';
import {
    doesTextMatchAnyStatusPayload,
    extractCustomXmlStatusPayloads,
    isExternalStatusBarDuplicateOfMesText,
    isFrontendHtmlCodeText,
    normalizeCompactText,
    shouldDeferStreamingRegexScript,
} from '../src/chat/messageRefreshSafeCore.js';

test('extractCustomXmlStatusPayloads parses both newspaper formats from real chats', () => {
    const msg1 = `<newspaper>
07:42|2018.12.14|FRIDAY|南京·陵园路·公务车|阴冷/1°C|千重相思|有些话唱出来轻，听进去才知道重。|宁缺|71
</newspaper>
<content>窗外寒雾沉沉。</content>`;

    const payloads1 = extractCustomXmlStatusPayloads(msg1);
    assert.equal(payloads1.length, 1);
    assert.equal(payloads1[0].tag, 'newspaper');
    assert.equal(payloads1[0].isExplicitStatusTag, true);
    assert.ok(payloads1[0].tokens.includes('07:42'));
    assert.ok(payloads1[0].tokens.includes('千重相思'));

    const extCard1 = normalizeCompactText('2018.12.14 • FRIDAY 07:42 PLACE 南京·陵园路·公务车 千重相思 阴冷/1°C 有些话唱出来轻，听进去才知道重。 宁缺 71');
    assert.equal(doesTextMatchAnyStatusPayload(extCard1, payloads1), true);

    const msg2 = `<newspaper> 2018-12-14|星期五|08:17 / 宁缺 # 停泊在风里的岸 # 掌心合拢时才知疼痛有重量，原来吹散诺言的从来是先抽身的那阵风。 # 仲冬 ✦枯枝寒雾，冷光无声 </newspaper>
<bbs_start>2018/12/14 08:17</bbs_start>`;

    const payloads2 = extractCustomXmlStatusPayloads(msg2);
    assert.ok(payloads2.some(p => p.tag === 'newspaper'));
    const extCard2 = normalizeCompactText('2018-12-14 · 星期五 08:17 仲冬 · 枯枝寒雾，冷光无声 停泊在风里的岸 掌心合拢时才知疼痛有重量，原来吹散诺言的从来是先抽身的那阵风。 宁缺');
    assert.equal(doesTextMatchAnyStatusPayload(extCard2, payloads2), true);
});

test('isExternalStatusBarDuplicateOfMesText detects exact and payload-token duplicates without false positives on distinct cards', () => {
    const rawMsg = `<newspaper> 2018-12-14|星期五|08:17 / 宁缺 # 停泊在风里的岸 # 掌心合拢时才知疼痛有重量，原来吹散诺言的从来是先抽身的那阵风。 # 仲冬 ✦枯枝寒雾，冷光无声 </newspaper>`;
    const payloads = extractCustomXmlStatusPayloads(rawMsg);
    const extCard = normalizeCompactText('2018-12-14 · 星期五 08:17 仲冬 · 枯枝寒雾，冷光无声 停泊在风里的岸 掌心合拢时才知疼痛有重量，原来吹散诺言的从来是先抽身的那阵风。 宁缺');

    // 1. 外部状态栏与 .mes_text 内已渲染出的同内容状态栏完全重复
    assert.equal(isExternalStatusBarDuplicateOfMesText({
        extCompactText: extCard,
        mesCompactText: `${extCard}正文第一段窗外落雪。`,
        extIsStatusCard: true,
        payloads,
    }), true);

    // 2. 格式略有差异但命中同一 <newspaper> 的多个特征字段
    assert.equal(isExternalStatusBarDuplicateOfMesText({
        extCompactText: normalizeCompactText('2018-12-14 08:17 停泊在风里的岸 宁缺'),
        mesCompactText: normalizeCompactText('星期五 08:17 停泊在风里的岸 掌心合拢时才知疼痛有重量，原来吹散诺言的从来是先抽身的那阵风。 正文'),
        extIsStatusCard: true,
        payloads,
    }), true);

    // 3. 外部是 <newspaper>，.mes_text 里只有正文和另一个变量状态栏 iframe（不含 newspaper 文本）→ 绝不误删
    assert.equal(isExternalStatusBarDuplicateOfMesText({
        extCompactText: extCard,
        mesCompactText: normalizeCompactText('正文内容：风吹过走廊。好感度面板 iframe'),
        extIsStatusCard: true,
        payloads,
        extHasRichMarker: true,
        mesHasRichMarker: true,
    }), false);
});

test('isFrontendHtmlCodeText distinguishes real HTML statusbar code from plain text or JSON', () => {
    assert.equal(isFrontendHtmlCodeText('<!DOCTYPE html><html><head></head><body><div id="app"></div></body></html>'), true);
    assert.equal(isFrontendHtmlCodeText('<html><body><h1>Status</h1></body></html>'), true);
    assert.equal(isFrontendHtmlCodeText('{"hp": 100, "location": "Nanjing"}'), false);
    assert.equal(isFrontendHtmlCodeText('普通对话正文，包含 html> 字样但非完整文档'), false);
});

test('shouldDeferStreamingRegexScript strictly targets markdownOnly non-promptOnly AI_OUTPUT fenced code regexes', () => {
    // 合法纯显示前端状态栏正则（markdownOnly: true，含 ```，AI_OUTPUT）→ 允许流式预览帧跳过
    assert.equal(shouldDeferStreamingRegexScript({
        disabled: false,
        markdownOnly: true,
        promptOnly: false,
        replaceString: '```html\n<!DOCTYPE html><html><body>$1</body></html>\n```',
        placement: [2],
    }), true);

    // 未勾选 markdownOnly 的正则（如变量写入/持久化脚本）→ 绝不跳过
    assert.equal(shouldDeferStreamingRegexScript({
        disabled: false,
        markdownOnly: false,
        promptOnly: false,
        replaceString: '```html\n<div>$1</div>\n```',
        placement: [2],
    }), false);

    // promptOnly 正则 → 绝不跳过
    assert.equal(shouldDeferStreamingRegexScript({
        disabled: false,
        markdownOnly: true,
        promptOnly: true,
        replaceString: '```html\n<div>$1</div>\n```',
        placement: [2],
    }), false);

    // 不带 ``` 代码块的普通 HTML 状态栏（如 <newspaper>）→ 绝不跳过
    assert.equal(shouldDeferStreamingRegexScript({
        disabled: false,
        markdownOnly: true,
        promptOnly: false,
        replaceString: '<div class="newspaper-card">$1</div>',
        placement: [2],
    }), false);

    // 已禁用或仅作用于用户输入（placement: [1]）→ 不跳过
    assert.equal(shouldDeferStreamingRegexScript({
        disabled: true,
        markdownOnly: true,
        promptOnly: false,
        replaceString: '```html\n<div>$1</div>\n```',
        placement: [2],
    }), false);
    assert.equal(shouldDeferStreamingRegexScript({
        disabled: false,
        markdownOnly: true,
        promptOnly: false,
        replaceString: '```html\n<div>$1</div>\n```',
        placement: [1],
    }), false);
});
