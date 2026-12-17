import assert from 'node:assert/strict';
import test from 'node:test';
import {
    isRelevantHostControl,
    listAvailableChatPresets,
    listAvailableReasoningPresets,
    matchReasoningBinding,
    newReasoningBindingRule,
    normalizeReasoningBindingRules,
    readCurrentModel,
    readCurrentPreset,
    readCurrentReasoningPreset,
    runReasoningFormattingSync,
    selectHostReasoningPreset,
} from '../src/features/reasoningBindingCore.js';

function makeRule(overrides = {}) {
    return {
        id: overrides.id ?? 'r1',
        enabled: overrides.enabled ?? true,
        matchType: overrides.matchType ?? 'model',
        pattern: overrides.pattern ?? '4c',
        reasoningPreset: overrides.reasoningPreset ?? 'Think XML',
    };
}

function makeFakeContext(opts = {}) {
    const reasoningPresets = opts.reasoningPresets ?? ['Think XML', 'check_list', 'DeepSeek'];
    let activeReasoning = opts.initialReasoning ?? 'Think XML';
    const selectedCalls = [];

    const reasoningPm = {
        getAllPresets: () => [...reasoningPresets],
        getSelectedPresetName: () => activeReasoning,
        findPreset: (name) => {
            if (opts.reasoningNameMap && name in opts.reasoningNameMap) {
                return opts.reasoningNameMap[name];
            }
            const idx = reasoningPresets.indexOf(name);
            return idx >= 0 ? String(idx) : undefined;
        },
        selectPreset: (val) => {
            selectedCalls.push(val);
            if (opts.reasoningNameMap) {
                const hit = Object.entries(opts.reasoningNameMap).find(([, v]) => String(v) === String(val));
                if (hit) {
                    activeReasoning = hit[0];
                    return;
                }
            }
            const idx = Number(val);
            if (Number.isInteger(idx) && idx >= 0 && idx < reasoningPresets.length) {
                activeReasoning = reasoningPresets[idx];
            } else if (reasoningPresets.includes(val)) {
                activeReasoning = val;
            }
        },
    };

    const chatPm = {
        getAllPresets: () => [...(opts.chatPresets ?? ['Gemini 通用预设', 'Claude 预设'])],
        getSelectedPresetName: () => opts.chatPreset ?? 'Gemini 通用预设',
    };

    const ctx = {
        chatCompletionSettings: {
            chat_completion_source: opts.source ?? 'makersuite',
            preset_settings_openai: opts.chatPreset ?? 'Gemini 通用预设',
            ...(opts.modelField ?? { google_model: 'gemini-4n-preview' }),
        },
        powerUserSettings: {
            reasoning: { name: activeReasoning },
        },
        getPresetManager: apiId => (apiId === 'reasoning' ? reasoningPm : chatPm),
    };

    return {
        ctx,
        selectedCalls,
        getActiveReasoning: () => activeReasoning,
    };
}

test('按模型关键词不区分大小写包含匹配（同预设下区分 4c / 4n）', () => {
    const rules = [
        makeRule({ id: '1', matchType: 'model', pattern: '4c', reasoningPreset: 'Think XML' }),
        makeRule({ id: '2', matchType: 'model', pattern: '4n', reasoningPreset: 'check_list' }),
    ];

    const m1 = matchReasoningBinding(rules, { model: 'models/gemini-4C-exp', preset: 'Gemini 通用预设' });
    assert.equal(m1?.targetPreset, 'Think XML');
    assert.equal(m1?.matchedBy, 'model');

    const m2 = matchReasoningBinding(rules, { model: 'gemini-4n-preview', preset: 'Gemini 通用预设' });
    assert.equal(m2?.targetPreset, 'check_list');
    assert.equal(m2?.matchedBy, 'model');
});

test('同时命中模型规则与预设规则时，模型规则优先', () => {
    const rules = [
        makeRule({ id: 'p1', matchType: 'preset', pattern: 'Gemini 通用预设', reasoningPreset: 'Think XML' }),
        makeRule({ id: 'm1', matchType: 'model', pattern: '4n', reasoningPreset: 'check_list' }),
    ];

    const m = matchReasoningBinding(rules, { model: 'gemini-4n', preset: 'Gemini 通用预设' });
    assert.equal(m?.matchedBy, 'model');
    assert.equal(m?.targetPreset, 'check_list');
});

test('模型未命中时回退按对话预设精确匹配', () => {
    const rules = [
        makeRule({ id: 'm1', matchType: 'model', pattern: '4n', reasoningPreset: 'check_list' }),
        makeRule({ id: 'p1', matchType: 'preset', pattern: 'Gemini 通用预设', reasoningPreset: 'Think XML' }),
    ];

    const m = matchReasoningBinding(rules, { model: 'gemini-2.5-pro', preset: 'gemini 通用预设' });
    assert.equal(m?.matchedBy, 'preset');
    assert.equal(m?.targetPreset, 'Think XML');
});

test('跳过禁用或空规则，均未命中时返回 null', () => {
    const rules = [
        makeRule({ id: '1', enabled: false, matchType: 'model', pattern: '4n', reasoningPreset: 'check_list' }),
        makeRule({ id: '2', enabled: true, matchType: 'model', pattern: '   ', reasoningPreset: 'Think XML' }),
    ];

    assert.equal(matchReasoningBinding(rules, { model: 'gemini-4n', preset: 'Gemini 通用预设' }), null);
});

test('正确读取不同源的模型、预设与推理格式化列表', () => {
    const { ctx } = makeFakeContext({
        source: 'custom',
        modelField: { custom_model: 'my-proxy/gemini-4c' },
        chatPreset: '主用预设',
        chatPresets: ['主用预设', '备用预设'],
        reasoningPresets: ['Think XML', 'check_list'],
        initialReasoning: 'check_list',
    });

    assert.equal(readCurrentModel(ctx), 'my-proxy/gemini-4c');
    assert.equal(readCurrentPreset(ctx), '主用预设');
    assert.equal(readCurrentReasoningPreset(ctx), 'check_list');
    assert.deepEqual(listAvailableChatPresets(ctx), ['主用预设', '备用预设']);
    assert.deepEqual(listAvailableReasoningPresets(ctx), ['Think XML', 'check_list']);
});

test('通过 PresetManager.findPreset + selectPreset 切换方案，已匹配时幂等跳过', () => {
    const { ctx, selectedCalls, getActiveReasoning } = makeFakeContext({
        reasoningPresets: ['Think XML', 'check_list'],
        initialReasoning: 'Think XML',
    });

    assert.equal(selectHostReasoningPreset('Think XML', ctx), true);
    assert.deepEqual(selectedCalls, []);

    assert.equal(selectHostReasoningPreset('check_list', ctx), true);
    assert.deepEqual(selectedCalls, ['1']);
    assert.equal(getActiveReasoning(), 'check_list');

    assert.equal(selectHostReasoningPreset('nonexistent_format', ctx), false);
});

test('runReasoningFormattingSync 按总开关、force 模式与规则状态正确同步', () => {
    const { ctx, selectedCalls, getActiveReasoning } = makeFakeContext({
        source: 'makersuite',
        modelField: { google_model: 'gemini-4n' },
        reasoningPresets: ['Think XML', 'check_list'],
        initialReasoning: 'Think XML',
    });
    const rules = [
        makeRule({ id: '1', matchType: 'model', pattern: '4n', reasoningPreset: 'check_list' }),
    ];

    const resDisabled = runReasoningFormattingSync({ enabled: false, rules, ctx });
    assert.equal(resDisabled.status, 'disabled');
    assert.deepEqual(selectedCalls, []);

    const resForced = runReasoningFormattingSync({ enabled: false, rules, force: true, ctx });
    assert.equal(resForced.status, 'switched');
    assert.equal(resForced.toPreset, 'check_list');
    assert.equal(getActiveReasoning(), 'check_list');

    const resUnchanged = runReasoningFormattingSync({ enabled: true, rules, ctx });
    assert.equal(resUnchanged.status, 'unchanged');
    assert.equal(selectedCalls.length, 1);
});

test('规则规范化与控件识别防回环', () => {
    const created = newReasoningBindingRule('preset', ' 主预设 ', ' Think XML ');
    assert.equal(created.matchType, 'preset');
    assert.equal(created.pattern, '主预设');
    assert.equal(created.reasoningPreset, 'Think XML');

    const normalized = normalizeReasoningBindingRules([
        null,
        { pattern: '', reasoningPreset: '' },
        { matchType: 'model', pattern: ' 4c ', reasoningPreset: ' Think XML ' },
    ]);
    assert.equal(normalized.length, 1);
    assert.equal(normalized[0].pattern, '4c');

    assert.equal(isRelevantHostControl({ id: 'reasoning_select' }), false);
    assert.equal(isRelevantHostControl({ id: 'model_google_select' }), true);
    assert.equal(isRelevantHostControl({ id: 'settings_preset_openai' }), true);
    assert.equal(isRelevantHostControl({ id: 'custom_model_id' }), true);
});
