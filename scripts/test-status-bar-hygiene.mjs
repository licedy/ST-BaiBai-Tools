import assert from 'node:assert/strict';
import test from 'node:test';
import {
    extractCustomXmlStatusPayloads,
    findIntraContainerDuplicateIndices,
    formatSanitizedDomDiagnosticReport,
    hashCompactText,
    isExternalStatusBarDuplicateOfMesText,
    normalizeCompactText,
} from '../src/chat/messageRefreshSafeCore.js';

test('zero-variable card: detects external duplicate even when .mes_text is hidden! and .TH-streaming holds visible body', () => {
    const rawMsg = `<newspaper> 2018-12-14|星期五|08:17 / 宁缺 # 停泊在风里的岸 # 掌心合拢时才知疼痛有重量，原来吹散诺言的从来是先抽身的那阵风。 # 仲冬 ✦枯枝寒雾，冷光无声 </newspaper>
<content>无变量纯正文第一段，寒风吹过街口。</content>`;
    const payloads = extractCustomXmlStatusPayloads(rawMsg);
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].occurrenceCount, 1);

    const renderedNewspaper = normalizeCompactText(
        '2018-12-14 · 星期五 08:17 仲冬 · 枯枝寒雾，冷光无声 停泊在风里的岸 掌心合拢时才知疼痛有重量，原来吹散诺言的从来是先抽身的那阵风。 宁缺',
    );
    const thStreamingVisibleBody = `${renderedNewspaper}${normalizeCompactText('无变量纯正文第一段，寒风吹过街口。')}`;

    // 旧版仅传 mesCompactText=''（因为 .mes_text 带 hidden!）会漏判；新版 bodyCompactTexts 包含可见 .TH-streaming，且不依赖特定类名
    assert.equal(isExternalStatusBarDuplicateOfMesText({
        extCompactText: renderedNewspaper,
        bodyCompactTexts: [thStreamingVisibleBody],
        extIsStatusCard: false,
        payloads,
    }), true);
});

test('intra-container deduplication removes duplicate <newspaper> sibling inside .mes_text and preserves copy with inline <style>', () => {
    const rawMsg = `<newspaper> 2018-12-14|星期五|08:17 / 宁缺 # 停泊在风里的岸 # 掌心合拢时才知疼痛有重量，原来吹散诺言的从来是先抽身的那阵风。 # 仲冬 ✦枯枝寒雾，冷光无声 </newspaper>
<content>正文内容只有一段，没有变量。</content>`;
    const payloads = extractCustomXmlStatusPayloads(rawMsg);
    const cardText = normalizeCompactText(
        '2018-12-14 · 星期五 08:17 仲冬 · 枯枝寒雾，冷光无声 停泊在风里的岸 掌心合拢时才知疼痛有重量，原来吹散诺言的从来是先抽身的那阵风。 宁缺',
    );

    // 场景 A：第 0 份带内联 <style>，第 1 份不带 <style> -> 保留第 0 份（防止丢粉色卡片样式），删除第 1 份
    const descriptorsStyleFirst = [
        {
            index: 0,
            tag: 'div',
            isProtected: false,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: true,
            compactText: cardText,
        },
        {
            index: 1,
            tag: 'div',
            isProtected: false,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: false,
            compactText: cardText,
        },
        {
            index: 2,
            tag: 'p',
            isProtected: false,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: false,
            compactText: normalizeCompactText('正文内容只有一段，没有变量。'),
        },
    ];
    assert.deepEqual(findIntraContainerDuplicateIndices(descriptorsStyleFirst, payloads, rawMsg), [1]);

    // 场景 B：两份都不带内联 <style>（<style> 是独立顶层节点） -> 删除旧的第 1 份，保留最新的第 2 份
    const descriptorsSeparateStyle = [
        {
            index: 0,
            tag: 'style',
            isProtected: true,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: true,
            hasInlineStyleTag: false,
            compactText: '',
        },
        {
            index: 1,
            tag: 'div',
            isProtected: false,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: false,
            compactText: cardText,
        },
        {
            index: 2,
            tag: 'div',
            isProtected: false,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: false,
            compactText: cardText,
        },
    ];
    assert.deepEqual(findIntraContainerDuplicateIndices(descriptorsSeparateStyle, payloads, rawMsg), [1]);
});

test('intra-container deduplication never removes intentional repeated XML tags or protected code/iframe elements', () => {
    const intentionalDoubleMsg = `<divider_card>章节分隔线：第一幕结束，风雪夜归人</divider_card>
<content>中间正文。</content>
<divider_card>章节分隔线：第一幕结束，风雪夜归人</divider_card>`;
    const payloads = extractCustomXmlStatusPayloads(intentionalDoubleMsg);
    assert.equal(payloads[0].occurrenceCount, 2);

    const cardText = normalizeCompactText('章节分隔线：第一幕结束，风雪夜归人');
    const descriptors = [
        {
            index: 0,
            tag: 'div',
            isProtected: false,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: false,
            compactText: cardText,
        },
        {
            index: 1,
            tag: 'p',
            isProtected: false,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: false,
            compactText: normalizeCompactText('中间正文。'),
        },
        {
            index: 2,
            tag: 'div',
            isProtected: false,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: false,
            compactText: cardText,
        },
    ];
    assert.deepEqual(findIntraContainerDuplicateIndices(descriptors, payloads, intentionalDoubleMsg), []);

    // 受保护节点（如 iframe / pre / .TH-render）即使文本相同也绝不触碰
    const protectedDescriptors = [
        {
            index: 0,
            tag: 'div',
            isProtected: true,
            isHidden: false,
            hasCodeOrIframe: true,
            isIgnorableSpacer: false,
            hasInlineStyleTag: false,
            compactText: cardText,
        },
        {
            index: 1,
            tag: 'div',
            isProtected: true,
            isHidden: false,
            hasCodeOrIframe: true,
            isIgnorableSpacer: false,
            hasInlineStyleTag: false,
            compactText: cardText,
        },
    ];
    assert.deepEqual(findIntraContainerDuplicateIndices(protectedDescriptors, [], ''), []);
});

test('formatSanitizedDomDiagnosticReport outputs structural tags/hashes/xml matches without leaking private story text', () => {
    const secretStory = '这是一段绝对不能出现在剪贴板里的私人角色扮演小说正文内容';
    const newspaperText = normalizeCompactText('2018-12-14·星期五08:17停泊在风里的岸宁缺');
    const newspaperHash = hashCompactText(newspaperText);

    const report = formatSanitizedDomDiagnosticReport({
        version: '1.6.14',
        timestamp: '2026-12-26T10:00:00.000Z',
        managedSurface: true,
        flags: {
            zeroInterference: false,
            generationSwipePreview: true,
        },
        floors: [
            {
                mesId: '12',
                isUser: false,
                isSystem: false,
                swipeInfo: '2/2',
                isEditing: true,
                rawLen: secretStory.length + newspaperText.length,
                xmlTags: [{ tag: 'newspaper', count: 1 }],
                tree: {
                    tag: 'div',
                    id: '',
                    classes: ['mes'],
                    attrs: { mesid: '12' },
                    hiddenState: '',
                    textLen: 80,
                    textHash: hashCompactText(newspaperText + secretStory),
                    matchedXmlTag: 'newspaper',
                    childCount: 1,
                    children: [
                        {
                            tag: 'div',
                            id: '',
                            classes: ['mes_block'],
                            attrs: {},
                            hiddenState: '',
                            textLen: newspaperText.length,
                            textHash: newspaperHash,
                            matchedXmlTag: 'newspaper',
                            childCount: 2,
                            children: [
                                {
                                    tag: 'div',
                                    id: '',
                                    classes: ['np-card-orphan'],
                                    attrs: {},
                                    hiddenState: 'computed:none',
                                    textLen: newspaperText.length,
                                    textHash: newspaperHash,
                                    matchedXmlTag: 'newspaper',
                                    childCount: 0,
                                    children: [],
                                },
                                {
                                    tag: 'div',
                                    id: '',
                                    classes: ['mes_text'],
                                    attrs: {},
                                    hiddenState: '',
                                    textLen: 0,
                                    textHash: '',
                                    matchedXmlTag: '',
                                    childCount: 1,
                                    children: [
                                        {
                                            tag: 'textarea',
                                            id: 'curEditTextarea',
                                            classes: ['edit_textarea'],
                                            attrs: {},
                                            hiddenState: '',
                                            textLen: 0,
                                            textHash: '',
                                            matchedXmlTag: '',
                                            childCount: 0,
                                            children: [],
                                        },
                                    ],
                                },
                            ],
                        },
                    ],
                },
            },
        ],
    });

    assert.ok(report.includes('[柏宝箱 DOM 结构诊断快照 v1.6.14]'));
    assert.ok(report.includes(`hash=${newspaperHash}`));
    assert.ok(report.includes('xml=<newspaper>'));
    assert.ok(report.includes('<textarea#curEditTextarea.edit_textarea>'));
    assert.equal(report.includes(secretStory), false);
    assert.equal(report.includes('停泊在风里的岸'), false);
});

test('blackbox regression: deduplicates TauriTavern morphRun duplicate div.custom-silent-micro across intervening plugin floor badge and thinking drafts', () => {
    const rawMsgWithThinkingDraft = `<thinking>
先草拟一下落款状态栏：
<newspaper>2018-12-14 | 草稿状态栏内容</newspaper>
</thinking>
<newspaper> 2018-12-14|星期五|08:17 / 宁缺 # 停泊在风里的岸 # 掌心合拢时才知疼痛有重量，原来吹散诺言的从来是先抽身的那阵风。 # 仲冬 ✦枯枝寒雾，冷光无声 </newspaper>
<content>正文内容。</content>`;

    // 思维链 <thinking> 中的草稿 <newspaper> 必须被剥离，正文中真实出现次数仍为 1
    const payloads = extractCustomXmlStatusPayloads(rawMsgWithThinkingDraft);
    const newspaperPayloads = payloads.filter(p => p.tag === 'newspaper');
    assert.equal(newspaperPayloads.length, 1);
    assert.equal(newspaperPayloads[0].occurrenceCount, 1);

    const silentMicroText = normalizeCompactText(
        '2018-12-14 · 星期五 08:17 仲冬 · 枯枝寒雾，冷光无声 停泊在风里的岸 掌心合拢时才知疼痛有重量，原来吹散诺言的从来是先抽身的那阵风。 宁缺',
    );

    // 模拟黑匣子实录 DOM：copy#1 (div.custom-silent-micro, 内含普通排版 <pre> 故 hasCodeOrIframe=false) + ST-Purifier details.blai-floor-badge + copy#2 (div.custom-silent-micro)
    const descriptors = [
        {
            index: 0,
            tag: 'div',
            isProtected: false,
            isPluginUiBadge: false,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: true,
            classSignature: 'div:custom-silent-micro',
            compactText: silentMicroText,
        },
        {
            index: 1,
            tag: 'details',
            isProtected: true,
            isPluginUiBadge: true,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: false,
            classSignature: 'details:blai-floor-badge',
            compactText: '',
        },
        {
            index: 2,
            tag: 'div',
            isProtected: false,
            isPluginUiBadge: false,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: true,
            classSignature: 'div:custom-silent-micro',
            compactText: silentMicroText,
        },
    ];

    // 必须精准删掉其中一份重复的 div.custom-silent-micro（保留最新第 2 份、移除旧的第 0 份），且绝不误删 index=1 的第三方角标
    assert.deepEqual(findIntraContainerDuplicateIndices(descriptors, payloads, rawMsgWithThinkingDraft), [0]);

    // 即使某张正则状态卡完全没有 XML 标签（payloads 为空）且中间隔了其他块，只要带相同自定义样式类名签名且原文未重复，依然精准去重
    const nonXmlCardDescriptors = [
        {
            index: 0,
            tag: 'div',
            isProtected: false,
            isPluginUiBadge: false,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: false,
            classSignature: 'div:custom-silent-micro',
            compactText: silentMicroText,
        },
        {
            index: 1,
            tag: 'p',
            isProtected: false,
            isPluginUiBadge: false,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: false,
            classSignature: '',
            compactText: normalizeCompactText('穿插在中间的一行提示'),
        },
        {
            index: 2,
            tag: 'div',
            isProtected: false,
            isPluginUiBadge: false,
            isHidden: false,
            hasCodeOrIframe: false,
            isIgnorableSpacer: false,
            hasInlineStyleTag: false,
            classSignature: 'div:custom-silent-micro',
            compactText: silentMicroText,
        },
    ];
    assert.deepEqual(findIntraContainerDuplicateIndices(nonXmlCardDescriptors, [], '纯符号正则原文无XML标签'), [0]);
});

