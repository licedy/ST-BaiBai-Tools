import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildDefaultAnchorFromRuntime,
    buildGlobalLibraryPlacementRecord,
    buildPresetUpgradeMigrationPlan,
    compactBaselineSnapshot,
    computeEntryAnchorFromEntries,
    createPresetSnapshot,
    getPresetFamilyKey,
    resolveAnchorInsertionPoint,
    resolveGlobalLibraryPlacementForOrder,
    scorePresetCandidateSimilarity,
} from '../src/preset/upgradeMigrateCore.js';

function makePreset({ prompts, order, groupState = null }) {
    return {
        prompts,
        prompt_order: [{ character_id: 100001, order }],
        extensions: groupState
            ? { baibaiToolkit: { presetPromptGroups: groupState } }
            : {},
    };
}

function buildBaselineV12() {
    return makePreset({
        prompts: [
            { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'Base system prompt.', system_prompt: true },
            { identifier: 'pov-3rd', name: '第三人称视角', role: 'system', content: '请使用第三人称叙事。' },
            { identifier: 'pov-2nd', name: '第二人称视角', role: 'system', content: '请使用第二人称“你”来叙事。' },
            { identifier: 'word-count', name: '正文字数要求', role: 'system', content: '每次回复正文字数控制在 2000 字左右。' },
            { identifier: 'style-guide', name: '文风指导', role: 'system', content: 'v1.2 原版文风说明。' },
            { identifier: 'deprecated-tip', name: '旧版废弃提示', role: 'system', content: '作者将在 1.3 删除的条目。' },
            { identifier: 'chatHistory', name: 'Chat History', role: 'system', content: '', marker: true, system_prompt: true },
            { identifier: 'jailbreak', name: '后置指令', role: 'system', content: '保持角色一致性。', system_prompt: true },
        ],
        order: [
            { identifier: 'main', enabled: true },
            { identifier: 'pov-3rd', enabled: true },
            { identifier: 'pov-2nd', enabled: false },
            { identifier: 'word-count', enabled: true },
            { identifier: 'style-guide', enabled: true },
            { identifier: 'deprecated-tip', enabled: true },
            { identifier: 'chatHistory', enabled: true },
            { identifier: 'jailbreak', enabled: true },
        ],
        groupState: {
            groups: [{ id: 'g-rules', name: '文风与字数', enabled: true }],
            prompts: {
                'word-count': { groupId: 'g-rules' },
                'style-guide': { groupId: 'g-rules' },
            },
        },
    });
}

function buildUserCustomizedV12() {
    return makePreset({
        prompts: [
            { identifier: 'user-top-bar', name: '顶部状态栏', role: 'system', content: '<top_status>...</top_status>', injection_position: 0, injection_depth: 4, injection_order: 100 },
            { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'Base system prompt.', system_prompt: true },
            { identifier: 'pov-3rd', name: '第三人称视角', role: 'system', content: '请使用第三人称叙事。' },
            { identifier: 'pov-2nd', name: '第二人称视角', role: 'system', content: '请使用第二人称“你”来叙事。' },
            { identifier: 'word-count', name: '正文字数要求', role: 'system', content: '每次回复正文字数控制在 3000 字左右。' },
            { identifier: 'style-guide', name: '文风指导', role: 'system', content: 'v1.2 原版文风说明。' },
            { identifier: 'deprecated-tip', name: '旧版废弃提示', role: 'system', content: '作者将在 1.3 删除的条目。' },
            { identifier: 'chatHistory', name: 'Chat History', role: 'system', content: '', marker: true, system_prompt: true },
            { identifier: 'user-bottom-bar', name: '尾部状态栏', role: 'user', content: '<bottom_status>...</bottom_status>', injection_position: 1, injection_depth: 1, injection_order: 105 },
            { identifier: 'jailbreak', name: '后置指令', role: 'system', content: '保持角色一致性。', system_prompt: true },
        ],
        order: [
            { identifier: 'user-top-bar', enabled: true },
            { identifier: 'main', enabled: true },
            { identifier: 'pov-3rd', enabled: false },
            { identifier: 'pov-2nd', enabled: true },
            { identifier: 'word-count', enabled: true },
            { identifier: 'style-guide', enabled: true },
            { identifier: 'deprecated-tip', enabled: true },
            { identifier: 'chatHistory', enabled: true },
            { identifier: 'user-bottom-bar', enabled: true },
            { identifier: 'jailbreak', enabled: true },
        ],
        groupState: {
            groups: [{ id: 'g-rules', name: '文风与字数', enabled: true }],
            prompts: {
                'word-count': { groupId: 'g-rules' },
                'style-guide': { groupId: 'g-rules' },
            },
        },
    });
}

function buildAuthorV13() {
    return makePreset({
        prompts: [
            { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'Base system prompt.', system_prompt: true },
            { identifier: 'pov-3rd', name: '第三人称视角', role: 'system', content: '请使用第三人称叙事。' },
            { identifier: 'pov-2nd', name: '第二人称视角', role: 'system', content: '请使用第二人称“你”来叙事。' },
            { identifier: 'word-count', name: '正文字数要求', role: 'system', content: '每次回复正文字数控制在 2000 字左右。' },
            { identifier: 'style-guide', name: '文风指导', role: 'system', content: 'v1.3 作者大幅升级后的文风说明。' },
            { identifier: 'author-new-v13', name: '1.3 新增防重复规则', role: 'system', content: '避免重复句式。' },
            { identifier: 'chatHistory', name: 'Chat History', role: 'system', content: '', marker: true, system_prompt: true },
            { identifier: 'jailbreak', name: '后置指令', role: 'system', content: '保持角色一致性。', system_prompt: true },
        ],
        order: [
            { identifier: 'main', enabled: true },
            { identifier: 'pov-3rd', enabled: true },
            { identifier: 'pov-2nd', enabled: false },
            { identifier: 'word-count', enabled: true },
            { identifier: 'style-guide', enabled: true },
            { identifier: 'author-new-v13', enabled: true },
            { identifier: 'chatHistory', enabled: true },
            { identifier: 'jailbreak', enabled: true },
        ],
        groupState: {
            groups: [{ id: 'g-rules-v13', name: '文风与字数', enabled: true }],
            prompts: {
                'word-count': { groupId: 'g-rules-v13' },
                'style-guide': { groupId: 'g-rules-v13' },
            },
        },
    });
}

test('3-way migration accurately migrates grafted entries, switches, and user edits while protecting author updates', () => {
    const baseline = createPresetSnapshot(buildBaselineV12(), { presetName: '某热门预设 1.2' });
    const source = createPresetSnapshot(buildUserCustomizedV12(), { presetName: '某热门预设 1.2' });
    const target = createPresetSnapshot(buildAuthorV13(), { presetName: '某热门预设 1.3' });

    const plan = buildPresetUpgradeMigrationPlan({
        sourceSnapshot: source,
        targetSnapshot: target,
        baselineSnapshot: baseline,
    });

    assert.equal(plan.mode, 'three-way');

    // 1. 仅缝入用户自己新增的两个状态栏，不误把作者在 1.3 删掉的「旧版废弃提示」缝回！
    const addedNames = plan.addedEntries.map(item => item.sourceEntry.name);
    assert.deepEqual(addedNames, ['顶部状态栏', '尾部状态栏']);
    assert.ok(plan.addedEntries.every(item => item.selectedByDefault === true));

    // 验证两个状态栏在 1.3 中的智能锚点定位
    const topBar = plan.addedEntries.find(item => item.sourceEntry.name === '顶部状态栏');
    const bottomBar = plan.addedEntries.find(item => item.sourceEntry.name === '尾部状态栏');
    assert.equal(topBar.placement.index, 0);
    assert.equal(bottomBar.sourceEntry.role, 'user');
    assert.equal(bottomBar.sourceEntry.injection_position, 1);
    assert.equal(bottomBar.sourceEntry.injection_depth, 1);
    // 在 chatHistory 之后、jailbreak 之前
    const chatHistoryIndex = target.entries.findIndex(e => e.identifier === 'chatHistory');
    assert.equal(bottomBar.placement.index, chatHistoryIndex + 1);

    // 2. 开关迁移：第三人称(关) + 第二人称(开)
    assert.equal(plan.toggleChanges.length, 2);
    const pov3 = plan.toggleChanges.find(item => item.targetId === 'pov-3rd');
    const pov2 = plan.toggleChanges.find(item => item.targetId === 'pov-2nd');
    assert.equal(pov3.fromEnabled, true);
    assert.equal(pov3.toEnabled, false);
    assert.equal(pov2.fromEnabled, false);
    assert.equal(pov2.toEnabled, true);

    // 3. 内容修改：只有「正文字数要求」被无冲突自动勾选迁移；「文风指导」是作者更新，被保护不覆盖！
    assert.equal(plan.contentChanges.length, 1);
    assert.equal(plan.contentChanges[0].targetId, 'word-count');
    assert.equal(plan.contentChanges[0].selectedByDefault, true);
    assert.equal(plan.conflicts.length, 0);
    assert.equal(plan.authorUpdatedCount, 1);
});

test('3-way migration flags true conflicts separately with selectedByDefault=false', () => {
    const baseline = createPresetSnapshot(buildBaselineV12(), { presetName: '预设 1.2' });
    const customV12 = buildUserCustomizedV12();
    customV12.prompts.find(p => p.identifier === 'style-guide').content = '用户自己魔改过的文风指导。';
    const source = createPresetSnapshot(customV12, { presetName: '预设 1.2' });
    const target = createPresetSnapshot(buildAuthorV13(), { presetName: '预设 1.3' });

    const plan = buildPresetUpgradeMigrationPlan({
        sourceSnapshot: source,
        targetSnapshot: target,
        baselineSnapshot: baseline,
    });

    assert.equal(plan.conflicts.length, 1);
    assert.equal(plan.conflicts[0].targetId, 'style-guide');
    assert.equal(plan.conflicts[0].selectedByDefault, false);
    assert.equal(plan.conflicts[0].reason, 'both-modified');
});

test('2-way fallback without baseline keeps content edits unchecked by default while selecting grafted entries and toggles', () => {
    const source = createPresetSnapshot(buildUserCustomizedV12(), { presetName: '老预设 1.2' });
    const target = createPresetSnapshot(buildAuthorV13(), { presetName: '老预设 1.3' });

    const plan = buildPresetUpgradeMigrationPlan({
        sourceSnapshot: source,
        targetSnapshot: target,
        baselineSnapshot: null,
    });

    assert.equal(plan.mode, 'two-way');
    assert.ok(plan.addedEntries.some(item => item.sourceEntry.name === '顶部状态栏' && item.selectedByDefault === true));
    assert.ok(plan.addedEntries.some(item => item.sourceEntry.name === '尾部状态栏' && item.selectedByDefault === true));
    assert.equal(plan.toggleChanges.length, 2);
    assert.ok(plan.toggleChanges.every(item => item.selectedByDefault === true));

    // 两方对比下，「正文字数要求」和「文风指导」都列出供人工勾选，但默认不勾选防误覆盖
    assert.equal(plan.contentChanges.length, 2);
    assert.ok(plan.contentChanges.every(item => item.selectedByDefault === false));
    assert.ok(plan.contentChanges.every(item => Array.isArray(item.diffPreview?.lines) && item.diffPreview.lines.length > 0));
});

test('candidate similarity ranking prefers same-family older version presets', () => {
    const target = '梦境叙事预设 v1.3';
    const scoreSameFamily = scorePresetCandidateSimilarity('梦境叙事预设 v1.2', target);
    const scoreSameFamilyNoV = scorePresetCandidateSimilarity('梦境叙事预设 1.1', target);
    const scoreUnrelated = scorePresetCandidateSimilarity('克苏鲁跑团预设 v2.0', target);

    assert.ok(scoreSameFamily > scoreUnrelated);
    assert.ok(scoreSameFamilyNoV > scoreUnrelated);
    assert.equal(scorePresetCandidateSimilarity(target, target), -1);
});

test('default runtime anchor and insertion point resolution handle system markers cleanly', () => {
    const order = [
        { identifier: 'custom-top' },
        { identifier: 'main' },
        { identifier: 'chatHistory' },
        { identifier: 'custom-bottom' },
        { identifier: 'jailbreak' },
    ];

    const topAnchor = buildDefaultAnchorFromRuntime(order, 0);
    assert.equal(topAnchor.position, 'before');
    assert.equal(topAnchor.anchorId, 'main');

    const bottomAnchor = buildDefaultAnchorFromRuntime(order, 3);
    assert.equal(bottomAnchor.position, 'after');
    assert.equal(bottomAnchor.anchorId, 'chatHistory');

    const sourceEntries = [
        { identifier: 'main', name: 'Main' },
        { identifier: 'chatHistory', name: 'Chat History' },
        { identifier: 'deleted-before-1', name: '1.2旧条目A1' },
        { identifier: 'deleted-before-2', name: '1.2旧条目A2' },
        { identifier: 'deleted-before-3', name: '1.2旧条目A3' },
        { identifier: 'deleted-before-4', name: '1.2旧条目A4' },
        { identifier: 'my-extra-1', name: '尾部状态栏' },
        { identifier: 'deleted-after-1', name: '1.2旧条目B1' },
        { identifier: 'deleted-after-2', name: '1.2旧条目B2' },
        { identifier: 'deleted-after-3', name: '1.2旧条目B3' },
        { identifier: 'deleted-after-4', name: '1.2旧条目B4' },
        { identifier: 'jailbreak', name: 'Jailbreak' },
    ];
    // 前后 3 格窗口内邻居均在 1.3 被作者删掉时，应自动退化到最近的官方系统锚点（chatHistory 之后）
    const anchor = computeEntryAnchorFromEntries(sourceEntries, 6);
    const resolved = resolveAnchorInsertionPoint(
        anchor,
        [
            { identifier: 'main', name: 'Main' },
            { identifier: 'chatHistory', name: 'Chat History' },
            { identifier: 'jailbreak', name: 'Jailbreak' },
        ],
        new Map(),
    );
    assert.equal(resolved.index, 2);
    assert.equal(resolved.strategy, 'system-anchor');
});

test('preset family key normalizes 4-digit date suffixes like 1209 -> 1210 identically', () => {
    assert.equal(getPresetFamilyKey('Raindrop_1209_'), getPresetFamilyKey('Raindrop_1210'));
    assert.equal(getPresetFamilyKey('Raindrop_Liqueur_1209'), getPresetFamilyKey('Raindrop_Liqueur_1210'));
    assert.equal(getPresetFamilyKey('云梦预设 v1.2'), getPresetFamilyKey('云梦预设 1.3'));
    assert.notEqual(getPresetFamilyKey('Raindrop_1209'), getPresetFamilyKey('Snow_1209'));
    assert.equal(getPresetFamilyKey('1209'), '1209');
});

test('global library placement records exact neighbor slots, groups, and enabled states across 1209 -> 1210', () => {
    const prompts1209 = new Map([
        ['main', { identifier: 'main', name: 'Main Prompt' }],
        ['gl-top', { identifier: 'gl-top', name: '顶部状态栏' }],
        ['style', { identifier: 'style', name: '文风开始' }],
        ['chatHistory', { identifier: 'chatHistory', name: 'Chat History' }],
        ['gl-bottom', { identifier: 'gl-bottom', name: '尾部状态栏' }],
        ['jailbreak', { identifier: 'jailbreak', name: '后置指令' }],
    ]);
    const order1209 = [
        { identifier: 'main', enabled: true },
        { identifier: 'gl-top', enabled: true },
        { identifier: 'style', enabled: true },
        { identifier: 'chatHistory', enabled: true },
        { identifier: 'gl-bottom', enabled: false },
        { identifier: 'jailbreak', enabled: true },
    ];

    const topPlacement = buildGlobalLibraryPlacementRecord(order1209, prompts1209, 1, {
        groupName: '核心区块',
        presetName: 'Raindrop_Liqueur_1209',
    });
    const bottomPlacement = buildGlobalLibraryPlacementRecord(order1209, prompts1209, 4, {
        groupName: '',
        presetName: 'Raindrop_Liqueur_1209',
    });

    assert.equal(topPlacement.familyKey, getPresetFamilyKey('Raindrop_Liqueur_1210'));
    assert.equal(topPlacement.enabled, true);
    assert.equal(bottomPlacement.enabled, false);

    // 模拟 1210 新版：作者在中间新增了一条规则，且没有两个全局库条目
    const liveEntries1210 = [
        { identifier: 'main', name: 'Main Prompt', groupName: '核心区块' },
        { identifier: 'style', name: '文风开始', groupName: '核心区块' },
        { identifier: 'new-1210-rule', name: '1210新增规则', groupName: '' },
        { identifier: 'chatHistory', name: 'Chat History', groupName: '' },
        { identifier: 'jailbreak', name: '后置指令', groupName: '' },
    ];
    const targetGroups = new Set(['核心区块']);

    const topResolved = resolveGlobalLibraryPlacementForOrder(topPlacement, liveEntries1210, targetGroups);
    assert.equal(topResolved.index, 1); // 紧跟在 Main Prompt 之后、文风开始之前
    assert.equal(topResolved.targetGroupName, '核心区块');
    assert.equal(topResolved.enabled, true);

    // 插入第一条后动态解析第二条
    liveEntries1210.splice(topResolved.index, 0, { identifier: 'new-top-id', name: '顶部状态栏', groupName: '核心区块' });
    const bottomResolved = resolveGlobalLibraryPlacementForOrder(bottomPlacement, liveEntries1210, targetGroups);
    const chatIdx = liveEntries1210.findIndex(item => item.identifier === 'chatHistory');
    assert.equal(bottomResolved.index, chatIdx + 1); // 紧跟在 Chat History 之后、后置指令之前
    assert.equal(bottomResolved.enabled, false);
});

test('compact fingerprint baseline produces identical 3-way migration plan as full-text baseline', () => {
    const fullBaseline = createPresetSnapshot(buildBaselineV12(), { presetName: '灵动 v1.2', capturedAt: 1000 });
    const compactBaseline = compactBaselineSnapshot(fullBaseline, '灵动 v1.2');
    const sourceSnapshot = createPresetSnapshot(buildUserCustomizedV12(), { presetName: '灵动 v1.2', capturedAt: 2000 });
    const targetSnapshot = createPresetSnapshot(buildAuthorV13(), { presetName: '灵动 v1.3', capturedAt: 3000 });

    const fullPlan = buildPresetUpgradeMigrationPlan({ sourceSnapshot, targetSnapshot, baselineSnapshot: fullBaseline });
    const compactPlan = buildPresetUpgradeMigrationPlan({ sourceSnapshot, targetSnapshot, baselineSnapshot: compactBaseline });

    assert.equal(compactBaseline.compact, true);
    assert.equal(compactBaseline.entries.every(entry => typeof entry.content === 'undefined' && typeof entry.contentHash === 'string'), true);
    assert.deepEqual(compactPlan.summary, fullPlan.summary);
    assert.deepEqual(compactPlan.addedEntries.map(item => item.id), fullPlan.addedEntries.map(item => item.id));
    assert.deepEqual(compactPlan.toggleChanges.map(item => item.id), fullPlan.toggleChanges.map(item => item.id));
    assert.deepEqual(compactPlan.contentChanges.map(item => item.id), fullPlan.contentChanges.map(item => item.id));
    assert.deepEqual(compactPlan.conflicts.map(item => item.id), fullPlan.conflicts.map(item => item.id));
    assert.ok(compactPlan.contentChanges[0].diffPreview);
    assert.deepEqual(compactPlan.contentChanges[0].diffPreview, fullPlan.contentChanges[0].diffPreview);
});

test('forced two-way compareMode bypasses stale baseline equal to customized source and exposes all diffs', () => {
    // 模拟老预设首次打开时已改过，静默留底误把“修改后的最新状态”当成了原厂留底
    const staleBaseline = compactBaselineSnapshot(
        createPresetSnapshot(buildUserCustomizedV12(), { presetName: '老预设 1.2', capturedAt: 1000 }),
        '老预设 1.2',
    );
    const source = createPresetSnapshot(buildUserCustomizedV12(), { presetName: '老预设 1.2', capturedAt: 2000 });
    const target = createPresetSnapshot(buildAuthorV13(), { presetName: '老预设 1.3', capturedAt: 3000 });

    const threeWayPlan = buildPresetUpgradeMigrationPlan({
        sourceSnapshot: source,
        targetSnapshot: target,
        baselineSnapshot: staleBaseline,
        compareMode: 'auto',
    });
    assert.equal(threeWayPlan.mode, 'three-way');
    assert.equal(threeWayPlan.hasBaseline, true);
    assert.equal(threeWayPlan.forcedTwoWay, false);
    assert.equal(threeWayPlan.summary.totalActionable, 0);

    // 切换到「当前对照模式」后，跳过失真留底，完整检出全部新增、开关与内容差异
    const twoWayPlan = buildPresetUpgradeMigrationPlan({
        sourceSnapshot: source,
        targetSnapshot: target,
        baselineSnapshot: staleBaseline,
        compareMode: 'two-way',
    });
    assert.equal(twoWayPlan.mode, 'two-way');
    assert.equal(twoWayPlan.hasBaseline, true);
    assert.equal(twoWayPlan.forcedTwoWay, true);
    assert.ok(twoWayPlan.addedEntries.some(item => item.sourceEntry.name === '顶部状态栏' && item.selectedByDefault === true));
    assert.ok(twoWayPlan.addedEntries.some(item => item.sourceEntry.name === '尾部状态栏' && item.selectedByDefault === true));
    assert.equal(twoWayPlan.toggleChanges.length, 2);
    assert.ok(twoWayPlan.toggleChanges.every(item => item.selectedByDefault === true));
    assert.equal(twoWayPlan.contentChanges.length, 2);
    assert.ok(twoWayPlan.contentChanges.every(item => item.selectedByDefault === false));
    assert.ok(twoWayPlan.contentChanges.every(item => Array.isArray(item.diffPreview?.lines) && item.diffPreview.lines.length > 0));
});

