import test from 'node:test';
import assert from 'node:assert/strict';

import {
    DUMMY_CHAR_ID,
    applyStatesToOrderArray,
    computeEffectiveEntryStats,
    computeVersionDiff,
    extractStatesFromOrderedEntries,
    extractVersionGroupName,
    formatApiDisplayLabel,
    getFilterLabel,
    getNextFilterMode,
    getOrderedPromptEntries,
    getProviderLabel,
    groupVersionsByPrefix,
    ignoreUnrecordedEntriesInVersion,
    normalizeApiProvider,
    normalizeEntryStatesConfig,
    normalizeFilterMode,
    sanitizeWorldBindings,
    smartMatchRouterSecret,
} from '../src/preset/entryStatesCore.js';

test('normalizeEntryStatesConfig and basic normalizers handle edge cases cleanly', () => {
    assert.equal(normalizeFilterMode(''), 'all');
    assert.equal(normalizeFilterMode('enabled'), 'enabled');
    assert.equal(getNextFilterMode('all'), 'enabled');
    assert.equal(getNextFilterMode('enabled'), 'disabled');
    assert.equal(getNextFilterMode('disabled'), 'all');
    assert.equal(getFilterLabel('disabled'), '只看关闭');

    assert.equal(normalizeApiProvider('unknown'), 'acm');
    assert.equal(normalizeApiProvider('router'), 'router');
    assert.equal(getProviderLabel('router'), '智能轮询');
    assert.equal(getProviderLabel('acm'), 'API配置管理器');

    assert.deepEqual(sanitizeWorldBindings([' 世界书A ', '', '世界书B', '世界书A', null]), ['世界书A', '世界书B']);

    const cfg = normalizeEntryStatesConfig({
        versions: [
            null,
            {
                id: 'v1',
                name: '日常',
                states: { p1: true, p2: false },
                worldBindings: [' 世界1 ', '世界1'],
                apiProvider: 'router',
            },
        ],
        currentVersion: 'v1',
        defaultApiId: 'api-1',
        defaultApiProvider: 'invalid-prov',
        useIndependentApi: false,
    });

    assert.equal(cfg.enabled, true);
    assert.equal(cfg.versions.length, 1);
    assert.deepEqual(cfg.versions[0].worldBindings, ['世界1']);
    assert.equal(cfg.versions[0].apiProvider, 'router');
    assert.equal(cfg.defaultApiProvider, 'acm');
    assert.equal(cfg.useIndependentApi, false);
});

test('getOrderedPromptEntries, extractStatesFromOrderedEntries and applyStatesToOrderArray preserve DUMMY_CHAR_ID order', () => {
    const presetData = {
        prompts: [
            { identifier: 'p_sys', name: '系统设定' },
            { identifier: 'p_cot', name: '思维链' },
            { identifier: 'p_empty', name: '   ' },
            { identifier: 'p_style', name: '文风要求' },
        ],
        prompt_order: [
            { character_id: 999, order: [{ identifier: 'p_sys', enabled: false }] },
            {
                character_id: DUMMY_CHAR_ID,
                order: [
                    { identifier: 'p_cot', enabled: true },
                    { identifier: 'p_sys', enabled: false },
                    { identifier: 'p_style', enabled: true },
                ],
            },
        ],
    };

    const ordered = getOrderedPromptEntries(presetData);
    assert.equal(ordered.length, 3);
    assert.equal(ordered[0].identifier, 'p_cot');
    assert.equal(ordered[0].enabled, true);
    assert.equal(ordered[1].identifier, 'p_sys');
    assert.equal(ordered[1].enabled, false);

    const states = extractStatesFromOrderedEntries(ordered);
    assert.deepEqual(states, { p_cot: true, p_sys: false, p_style: true });

    const targetOrder = [
        { identifier: 'p_cot', enabled: true },
        { identifier: 'p_sys', enabled: false },
        { identifier: 'p_unrecorded', enabled: true },
    ];
    applyStatesToOrderArray(targetOrder, { p_cot: false, p_sys: true });
    assert.deepEqual(targetOrder, [
        { identifier: 'p_cot', enabled: false },
        { identifier: 'p_sys', enabled: true },
        { identifier: 'p_unrecorded', enabled: false },
    ]);
});

test('computeEffectiveEntryStats accounts for BaiBai group power-off without mutating raw entry toggles', () => {
    const groupsById = new Map([
        ['g1', { id: 'g1', name: '核心组', enabled: true, promptIds: ['p1', 'p2'] }],
        ['g2', { id: 'g2', name: '战斗组', enabled: false, promptIds: ['p3', 'p4'] }],
    ]);
    const promptToGroup = new Map([
        ['p1', 'g1'],
        ['p2', 'g1'],
        ['p3', 'g2'],
        ['p4', 'g2'],
    ]);
    const snapshot = {
        hasGroups: true,
        groups: Array.from(groupsById.values()),
        groupsById,
        promptToGroup,
        totalGroups: 2,
        enabledGroups: 1,
    };

    // p1=on, p2=off, p3=on (但 g2 断电), p5=on (未分组) -> rawEnabled=3, effectiveEnabled=2, blocked=1
    const statesMap = { p1: true, p2: false, p3: true, p4: false, p5: true };
    const liveStats = computeEffectiveEntryStats({
        statesMap,
        groupSnapshot: snapshot,
    });
    assert.equal(liveStats.totalEntries, 5);
    assert.equal(liveStats.rawEnabled, 3);
    assert.equal(liveStats.effectiveEnabled, 2);
    assert.equal(liveStats.blockedByGroupCount, 1);
    assert.equal(liveStats.enabledGroups, 1);

    // 若某个保存版本里 g2 是通电开启的，则按该版本的 versionGroupStates 计算应得 effectiveEnabled=3
    const verStats = computeEffectiveEntryStats({
        statesMap,
        groupSnapshot: snapshot,
        versionGroupStates: { g1: true, g2: true },
    });
    assert.equal(verStats.effectiveEnabled, 3);
    assert.equal(verStats.enabledGroups, 2);
});

test('computeVersionDiff separates whole-group power diffs, entry diffs, and unrecorded entries', () => {
    const orderedEntries = [
        { identifier: 'p1', name: '条目1', enabled: true },
        { identifier: 'p2', name: '条目2', enabled: false },
        { identifier: 'p_new_on', name: '新增开启条目', enabled: true },
        { identifier: 'p_new_off', name: '新增关闭条目', enabled: false },
    ];
    const snapshot = {
        hasGroups: true,
        groups: [
            { id: 'g1', name: '文风分组', enabled: true, promptIds: ['p1'] },
            { id: 'g2', name: '状态栏分组', enabled: false, promptIds: ['p2'] },
        ],
    };
    const version = {
        id: 'v1',
        name: '测试版',
        states: {
            p1: false, // 当前开启 / 版本关闭
            p2: true,  // 当前关闭 / 版本开启
        },
        groupStates: {
            g1: false, // 当前供电 / 版本断电
            g2: true,  // 当前断电 / 版本供电
        },
    };

    const diff = computeVersionDiff({
        orderedEntries,
        version,
        groupSnapshot: snapshot,
    });

    assert.equal(diff.groupCurrOnVerOff.length, 1);
    assert.equal(diff.groupCurrOnVerOff[0].name, '文风分组');
    assert.equal(diff.groupCurrOffVerOn.length, 1);
    assert.equal(diff.groupCurrOffVerOn[0].name, '状态栏分组');
    assert.equal(diff.currOnVerOff.length, 1);
    assert.equal(diff.currOnVerOff[0].identifier, 'p1');
    assert.equal(diff.currOffVerOn.length, 1);
    assert.equal(diff.currOffVerOn[0].identifier, 'p2');
    assert.equal(diff.unrecordedOn.length, 1);
    assert.equal(diff.unrecordedOn[0].identifier, 'p_new_on');
    assert.equal(diff.unrecordedOff.length, 1);
    assert.equal(diff.unrecordedOff[0].identifier, 'p_new_off');
    assert.equal(diff.totalUnrecorded, 2);
});

test('ignoreUnrecordedEntriesInVersion marks only unrecorded entries as false and clears unrecorded reminders', () => {
    const orderedEntries = [
        { identifier: 'p_keep_on', name: '原开启条目', enabled: false },
        { identifier: 'p_keep_off', name: '原关闭条目', enabled: true },
        { identifier: 'p_new_style_on', name: '新缝入文风A', enabled: true },
        { identifier: 'p_new_style_off', name: '新缝入文风B', enabled: false },
    ];
    const version = {
        id: 'v_ignore',
        name: '日常状态',
        states: {
            p_keep_on: true,
            p_keep_off: false,
        },
        groupStates: { g1: true },
        worldBindings: ['世界书1'],
        apiBindingId: 'api-1',
    };

    const res = ignoreUnrecordedEntriesInVersion(version, orderedEntries);
    assert.equal(res.ignoredCount, 2);
    assert.deepEqual(res.ignoredIds, ['p_new_style_on', 'p_new_style_off']);
    assert.deepEqual(version.states, {
        p_keep_on: true,
        p_keep_off: false,
        p_new_style_on: false,
        p_new_style_off: false,
    });
    assert.deepEqual(version.groupStates, { g1: true });
    assert.deepEqual(version.worldBindings, ['世界书1']);
    assert.equal(version.apiBindingId, 'api-1');

    // 再次点击或后续对比时不再有任何未记录条目提醒
    const secondRes = ignoreUnrecordedEntriesInVersion(version, orderedEntries);
    assert.equal(secondRes.ignoredCount, 0);

    const diffAfter = computeVersionDiff({
        orderedEntries,
        version,
    });
    assert.equal(diffAfter.totalUnrecorded, 0);
    assert.equal(diffAfter.unrecordedOn.length, 0);
    assert.equal(diffAfter.unrecordedOff.length, 0);
    // 当前开启的新文风A在该状态中已明确为关闭，因此归入正常开关差异
    assert.deepEqual(diffAfter.currOnVerOff.map(x => x.identifier), ['p_keep_off', 'p_new_style_on']);
    assert.deepEqual(diffAfter.currOffVerOn.map(x => x.identifier), ['p_keep_on']);

    // 应用该状态时，被忽略的新条目保持关闭，原有已记录条目按原存档恢复
    const orderToApply = orderedEntries.map(e => ({ identifier: e.identifier, enabled: e.enabled }));
    applyStatesToOrderArray(orderToApply, version.states);
    assert.deepEqual(orderToApply, [
        { identifier: 'p_keep_on', enabled: true },
        { identifier: 'p_keep_off', enabled: false },
        { identifier: 'p_new_style_on', enabled: false },
        { identifier: 'p_new_style_off', enabled: false },
    ]);
});

test('extractVersionGroupName and groupVersionsByPrefix support bracket and delimiter prefixes', () => {
    assert.equal(extractVersionGroupName('【日常】纯爱慢热'), '日常');
    assert.equal(extractVersionGroupName('战斗-高燃BOSS战'), '战斗');
    assert.equal(extractVersionGroupName('悬疑：雨夜调查'), '悬疑');
    assert.equal(extractVersionGroupName('默认全开版'), '');

    const grouped = groupVersionsByPrefix([
        { id: '1', name: '默认全开版' },
        { id: '2', name: '【日常】校园' },
        { id: '3', name: '日常-咖啡馆' },
        { id: '4', name: '战斗_副本' },
    ]);

    assert.equal(grouped.ungrouped.length, 1);
    assert.equal(grouped.groups.get('日常').length, 2);
    assert.equal(grouped.groups.get('战斗').length, 1);
});

test('smartMatchRouterSecret and formatApiDisplayLabel match router secrets accurately', () => {
    const secretState = {
        api_key_custom: [
            { id: 'sec-1', label: 'DeepSeek主力', value: '...1234' },
            { id: 'sec-2', label: 'siliconflow备用', value: '...5678' },
        ],
        vertexai_service_account_json: [
            { id: 'vtx-full-1', label: 'GCP-Vertex' },
        ],
    };

    // 1. 精确匹配 secretId
    const exact = smartMatchRouterSecret({ source: 'custom', secretId: 'sec-2' }, secretState);
    assert.equal(exact.item.id, 'sec-2');

    // 2. 按名称前缀匹配
    const byPrefix = smartMatchRouterSecret({ source: 'custom', name: 'DeepSeek / V3' }, secretState);
    assert.equal(byPrefix.item.id, 'sec-1');

    // 3. 按 customUrl 域名核心词匹配
    const byHost = smartMatchRouterSecret({
        source: 'custom',
        name: '通用节点A',
        customUrl: 'https://api.siliconflow.cn/v1',
    }, secretState);
    assert.equal(byHost.item.id, 'sec-2');

    // 4. Vertex full JSON 模式单条目直配
    const vertexMatch = smartMatchRouterSecret({ source: 'vertexai', vertexAuthMode: 'full' }, secretState);
    assert.equal(vertexMatch.secretKey, 'vertexai_service_account_json');
    assert.equal(vertexMatch.item.id, 'vtx-full-1');

    assert.equal(formatApiDisplayLabel({ name: '主力反代', model: 'claude-3-7-sonnet' }, '', ''), '主力反代 (claude-3-7-sonnet)');
    assert.equal(formatApiDisplayLabel(null, '旧方案名', 'id-1'), '旧方案名');
});
