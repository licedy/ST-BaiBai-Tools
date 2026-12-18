import assert from 'node:assert/strict';
import test from 'node:test';
import {
    classifyExtensionItem,
    isMovableExtensionElement,
    normalizeExtensionTitle,
} from '../src/features/extensionPanelSortCore.js';

test('1. 精准识别酒馆官方与 TauriTavern 全部系统自带扩展归入左栏', () => {
    const builtinCases = [
        { id: 'assets_container', title: '下载扩展和资源菜单' },
        { id: '', title: '快捷工具栏' },
        { id: 'qr--settings', title: '快速回复' },
        { id: 'caption_container', title: '图像描述' },
        { id: 'regex_container', title: '正则' },
        { id: '', title: '代码渲染' },
        { id: '', title: '数据迁移' },
        { id: '', title: 'TauriTavern 版本' },
        { id: '', title: 'TauriTavern 版本 2.5' },
        { id: '', title: 'Quick Reply', i18nKeys: ['Quick Reply'] },
    ];

    for (const meta of builtinCases) {
        const res = classifyExtensionItem(meta);
        assert.equal(res.column, 'left', `Expected built-in "${meta.title}" to go left`);
        assert.equal(res.reason, 'builtin');
    }
});

test('2. 精准识别所有第三方外来安装扩展归入右栏（不因名称近似误判）', () => {
    const thirdPartyCases = [
        { id: '', title: '提示词模板' },
        { id: '', title: '酒馆助手' },
        { id: '', title: '屏蔽词净化助手 AI版' },
        { id: '', title: 'QR助手' },
        { id: 'bai_bai_toolkit_container', title: '柏宝箱' },
        { id: '', title: 'ST-Vertex-PayGo' },
        { id: '', title: '砚台 · 人设馆' },
        { id: '', title: '陪伴助手' },
        { id: '', title: '美化工具箱（ST-betterCSS）' },
        { id: '', title: '智能轮询 (Smart Polling)' },
        { id: '', title: '⚡ 缓存优化' },
        { id: '', title: '🐾 Puppy ThinkLess · 嘎嘎烧烤' },
        // 含系统词但不是系统自带的第三方插件，绝不能误判到左栏
        { id: '', title: '正则增强工具' },
        { id: '', title: '快速回复美化版' },
    ];

    for (const meta of thirdPartyCases) {
        const res = classifyExtensionItem(meta);
        assert.equal(res.column, 'right', `Expected third-party "${meta.title}" to go right`);
        assert.equal(res.reason, 'third-party');
    }
});

test('3. 用户自定义「强制归入左栏 / 强制归入右栏」覆盖生效', () => {
    // 把第三方 QR助手 强制放左栏
    const qrLeft = classifyExtensionItem(
        { id: '', title: 'QR助手' },
        { forceLeftText: 'QR助手\n酒馆助手', forceRightText: '' },
    );
    assert.equal(qrLeft.column, 'left');
    assert.equal(qrLeft.reason, 'force-left');

    // 把系统自带 图像描述 强制放右栏
    const captionRight = classifyExtensionItem(
        { id: 'caption_container', title: '图像描述' },
        { forceLeftText: '', forceRightText: '图像描述' },
    );
    assert.equal(captionRight.column, 'right');
    assert.equal(captionRight.reason, 'force-right');

    // 支持按 emoji 标题关键词匹配
    const cacheLeft = classifyExtensionItem(
        { id: '', title: '⚡ 缓存优化' },
        { forceLeftText: '缓存优化' },
    );
    assert.equal(cacheLeft.column, 'left');
});

test('4. 过滤非扩展折叠面板节点，避免误搬 <style> / <script> / 辅助隐藏节点', () => {
    assert.equal(isMovableExtensionElement({ tagName: 'STYLE' }), false);
    assert.equal(isMovableExtensionElement({ tagName: 'SCRIPT' }), false);
    assert.equal(isMovableExtensionElement({ tagName: 'DIV', querySelector: () => null }), false);

    assert.equal(
        isMovableExtensionElement({
            tagName: 'DIV',
            classList: { contains: cls => cls === 'extension_container' },
        }),
        true,
    );
    assert.equal(
        isMovableExtensionElement({
            tagName: 'DIV',
            classList: { contains: () => false },
            querySelector: sel => (sel.includes('.inline-drawer') ? {} : null),
        }),
        true,
    );
});

test('5. 标题规范化去除前导图标与多余空白', () => {
    assert.equal(normalizeExtensionTitle('  ⚡ 缓存优化  '), '缓存优化');
    assert.equal(normalizeExtensionTitle('🐾   Puppy ThinkLess'), 'puppy thinkless');
    assert.equal(normalizeExtensionTitle('  TauriTavern  版本 '), 'tauritavern 版本');
});
