import assert from 'node:assert/strict';
import test from 'node:test';

import {
    analyzeRenderedStatusBarCopies,
    formatFlightRecorderReport,
    sanitizeStackTrace,
    summarizeRegexScript,
    summarizeTavernHelperEnvironment,
} from '../src/chat/flightRecorderCore.js';
import { extractCustomXmlStatusPayloads } from '../src/chat/messageRefreshSafeCore.js';

test('sanitizeStackTrace: 跳过黑匣子自身栈帧、脱敏本机用户名与密钥参数，完整保留第三方扩展路径与版本号', () => {
    const rawStack = [
        'Error',
        '    at recordDomOp (http://127.0.0.1:8000/scripts/extensions/third-party/baibai/src/chat/flightRecorder.js:450:21)',
        '    at HTMLElement.appendChild (http://127.0.0.1:8000/scripts/extensions/third-party/baibai/src/chat/flightRecorder.js:498:18)',
        '    at mountStatusCard (http://127.0.0.1:8000/scripts/extensions/third-party/SomeStatusPlugin/index.js?ver=2.1.0&api_key=sk-secret-99999:142:15)',
        '    at Object.onStreamEnd (file:///Users/alice_secret_user/TauriTavern/resources/scripts/extensions/JS-Slash-Runner/dist/bundle.js?token=my_jwt_token_abc:882:9)',
        '    at invoke (C:\\Users\\Administrator\\AppData\\Local\\TauriTavern\\app.js:33:5)',
    ].join('\n');

    const frames = sanitizeStackTrace(rawStack, 6);

    assert.equal(frames.length, 3);
    assert.ok(!frames.some(f => f.includes('flightRecorder.js')), '应过滤黑匣子自身包装栈帧');
    assert.ok(frames[0].includes('SomeStatusPlugin/index.js?ver=2.1.0&api_key=***:142:15'));
    assert.ok(!frames.join('\n').includes('sk-secret-99999'), '绝不能泄露 api_key');
    assert.ok(!frames.join('\n').includes('my_jwt_token_abc'), '绝不能泄露 token');
    assert.ok(!frames.join('\n').includes('alice_secret_user'), '绝不能泄露操作系统用户名');
    assert.ok(!frames.join('\n').includes('Administrator'), '绝不能泄露 Windows 用户名');
    assert.ok(frames[1].includes('JS-Slash-Runner/dist/bundle.js?token=***:882:9'));
});

test('summarizeRegexScript: 仅提取正则配置与替换模板标签骨架，不泄露替换字符串内的具体文案', () => {
    const rx = {
        scriptName: '报头美化正则',
        disabled: false,
        markdownOnly: true,
        promptOnly: false,
        runOnEdit: true,
        minDepth: 0,
        maxDepth: 2,
        placement: [2, 0],
        findRegex: '/<newspaper>([\\s\\S]*?)<\\/newspaper>/g',
        replaceString: '<style>.news-card{color:gold}</style><div class="news-card header-box"><span class="title">绝密私人替换文案XYZ</span>$1</div>',
    };

    const summary = summarizeRegexScript(rx, 'SCOPED');
    assert.equal(summary.scope, 'SCOPED');
    assert.equal(summary.name, '报头美化正则');
    assert.deepEqual(summary.placement, ['AI_OUTPUT(2)', 'MD_DISPLAY(0)']);
    assert.equal(summary.markdownOnly, true);
    assert.equal(summary.runOnEdit, true);
    assert.ok(summary.replaceSummary.includes('hasStyle=true'));
    assert.ok(summary.replaceSummary.includes('div.news-card.header-box'));
    assert.ok(!JSON.stringify(summary).includes('绝密私人替换文案XYZ'), '不得包含替换模板中的具体文字内容');
});

test('summarizeTavernHelperEnvironment: 盘点酒馆助手配置与脚本启停清单，自动剥离密钥与脚本源码正文', () => {
    const extensionSettings = {
        TavernHelper: {
            enabled: true,
            renderDepth: 3,
            secretApiKey: 'sk-top-secret-123456',
            runtime: {
                useStreamRender: true,
                authToken: 'bearer-xyz-987',
            },
            scripts: {
                global: [
                    {
                        id: 's1',
                        name: '通用状态栏外置挂载器',
                        enabled: true,
                        content: 'const privatePrompt = "不可泄露的脚本内部长文本"; document.querySelector(".mes_block").appendChild(card);',
                    },
                    {
                        id: 's2',
                        name: '旧版测试脚本',
                        enabled: false,
                        content: 'console.log(123);',
                    },
                ],
            },
        },
    };

    const th = summarizeTavernHelperEnvironment(extensionSettings, { TavernHelper: {} });
    assert.equal(th.detected, true);
    assert.equal(th.hasGlobalApi, true);
    assert.equal(th.config.enabled, true);
    assert.equal(th.config.renderDepth, 3);
    assert.equal(th.config.runtime.useStreamRender, true);
    assert.equal(th.scripts.length, 2);
    assert.equal(th.scripts[0].name, '通用状态栏外置挂载器');
    assert.equal(th.scripts[0].enabled, true);
    assert.ok(th.scripts[0].codeLen > 20);

    const serialized = JSON.stringify(th);
    assert.ok(!serialized.includes('sk-top-secret-123456'));
    assert.ok(!serialized.includes('bearer-xyz-987'));
    assert.ok(!serialized.includes('不可泄露的脚本内部长文本'));
});

test('analyzeRenderedStatusBarCopies: 无变量纯 HTML/CSS 卡在 .TH-streaming 与外部或同层并存时精准检出 1 -> 2 跳变', () => {
    const rawMessage = [
        '<newspaper>',
        '期号：第 42 期 | 地点：雾都钟楼 | 天气：暴雨',
        '</newspaper>',
        '<content>',
        '这里是私密小说正文段落，绝对不应该被算作状态栏副本，也不该泄露。',
        '</content>',
    ].join('\n');
    const payloads = extractCustomXmlStatusPayloads(rawMessage);

    // 阶段 1：流式刚出来时只有 1 个状态栏
    const singleStage = analyzeRenderedStatusBarCopies([
        {
            location: '.TH-streaming > child',
            selector: 'div.newspaper-card',
            isHidden: false,
            compactText: '期号：第 42 期 | 地点：雾都钟楼 | 天气：暴雨',
            hasStatusMarker: true,
        },
        {
            location: '.TH-streaming > child',
            selector: 'p',
            isHidden: false,
            compactText: '这里是私密小说正文段落，绝对不应该被算作状态栏副本，也不该泄露。',
            hasStatusMarker: false,
        },
    ], payloads);
    assert.equal(singleStage.count, 1);

    // 阶段 2：流式结束前某时刻突然多出一份状态栏副本（无论挂在 .mes_block 外部还是同层）
    const doubleStage = analyzeRenderedStatusBarCopies([
        {
            location: '.mes_block > external',
            selector: 'div.ext-mounted-box',
            isHidden: false,
            compactText: '期号：第 42 期 | 地点：雾都钟楼 | 天气：暴雨',
            hasStatusMarker: false,
        },
        {
            location: '.TH-streaming > child',
            selector: 'div.newspaper-card',
            isHidden: false,
            compactText: '期号：第 42 期 | 地点：雾都钟楼 | 天气：暴雨',
            hasStatusMarker: true,
        },
        {
            location: '.mes_text > child',
            selector: 'div.newspaper-card',
            isHidden: true, // hidden! 的容器不计入可见副本
            compactText: '期号：第 42 期 | 地点：雾都钟楼 | 天气：暴雨',
            hasStatusMarker: true,
        },
    ], payloads);
    assert.equal(doubleStage.count, 2);
    assert.equal(doubleStage.copies[0].textHash, doubleStage.copies[1].textHash);
});

test('formatFlightRecorderReport: 完整输出环境盘点、⚠️JUMP! 警报与肇事调用栈且零正文隐私泄露', () => {
    const secretNovelSentence = '林深踏入暴雨中的古堡，怀表指针停在午夜十二点整。';
    const report = formatFlightRecorderReport({
        version: '1.6.15',
        startedAtIso: '2026-12-26T12:00:00.000Z',
        endedAtIso: '2026-12-26T12:00:09.500Z',
        durationMs: 9500,
        environment: {
            managedSurface: true,
            userAgent: 'TauriTavern/2.5',
            baibaiSettings: { version: '1.6.15', forceCleanRefreshOnEnd: false },
            activeExtensions: ['JS-Slash-Runner', 'third-party/baibai', 'third-party/MysteryBarExt'],
            disabledExtensions: [],
            mountedDrawerTitles: ['酒馆助手', '柏宝箱', '神秘状态栏插件'],
            tavernHelper: {
                detected: true,
                hasGlobalApi: true,
                config: { enabled: true },
                scripts: [{ scope: 'global', name: '自动状态栏脚本', enabled: true, codeLen: 512 }],
            },
            activeRegexes: [
                {
                    scope: 'SCOPED',
                    name: 'Newspaper 美化',
                    placement: ['AI_OUTPUT(2)'],
                    markdownOnly: true,
                    promptOnly: false,
                    runOnEdit: true,
                    minDepth: 0,
                    maxDepth: null,
                    findRegex: '/<newspaper>([\\s\\S]*?)<\\/newspaper>/g',
                    replaceSummary: 'len=320 hasStyle=true tags=[style, div.newspaper]',
                },
            ],
        },
        timeline: [
            {
                tMs: 120,
                kind: 'STREAM_TAG_CLOSED',
                isAlert: false,
                summary: 'tick#8 rawLen=145 检测到闭合标签: </newspaper>',
            },
            {
                tMs: 4380,
                kind: 'STATUS_COUNT',
                isAlert: true,
                summary: 'mesid=18 状态栏可见副本数 1 -> 2 (触发点: appendChild on div.mes_block child=div.mystery-bar)',
                copies: [
                    {
                        location: '.mes_block > external',
                        selector: 'div.mystery-bar',
                        textLen: 32,
                        textHash: 'fnv1a8c2',
                        matchesPayload: true,
                        hasStatusMarker: false,
                    },
                    {
                        location: '.TH-streaming > child',
                        selector: 'div.newspaper',
                        textLen: 32,
                        textHash: 'fnv1a8c2',
                        matchesPayload: true,
                        hasStatusMarker: true,
                    },
                ],
                stack: [
                    'at injectDuplicateCard (http://127.0.0.1:8000/scripts/extensions/third-party/MysteryBarExt/index.js:77:13)',
                ],
            },
        ],
        snapshots: [
            {
                tMs: 4380,
                label: '⚠️ FIRST_DUPLICATE_DETECTED (mesid=18, count=2)',
                domReport: '--- Floor mesid=18 (AI) ---\n<div.mes [mesid=18]> len=32 #fnv1a8c2',
            },
        ],
    });

    assert.ok(report.includes('[柏宝箱 后台黑匣子全活动诊断报告 v1.6.15]'));
    assert.ok(report.includes('third-party/MysteryBarExt'));
    assert.ok(report.includes('自动状态栏脚本'));
    assert.ok(report.includes('⚠️JUMP!'));
    assert.ok(report.includes('MysteryBarExt/index.js:77:13'));
    assert.ok(!report.includes(secretNovelSentence));
});
