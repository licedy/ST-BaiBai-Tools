// 推理内容格式化自动切换 — 纯核心引擎（移植自 ST-BaiBai-Book）
// 职责：读取宿主当前模型 / 对话预设 / 推理格式化方案，按规则匹配并只切换
// ST「高级格式化 → 推理内容格式化」方案，不改动「添加到提示词 / 自动解析」等勾选。

/** ST chat_completion_source 到 oai_settings 模型字段名的映射(未列出的按 `${source}_model` 兜底) */
const SOURCE_MODEL_FIELD = {
    openai: 'openai_model',
    claude: 'claude_model',
    openrouter: 'openrouter_model',
    makersuite: 'google_model',
    vertexai: 'vertexai_model',
    custom: 'custom_model',
    deepseek: 'deepseek_model',
    xai: 'xai_model',
    mistralai: 'mistralai_model',
    cohere: 'cohere_model',
    perplexity: 'perplexity_model',
    groq: 'groq_model',
    nanogpt: 'nanogpt_model',
    aimlapi: 'aimlapi_model',
    moonshot: 'moonshot_model',
    zai: 'zai_model',
    siliconflow: 'siliconflow_model',
    electronhub: 'electronhub_model',
    chutes: 'chutes_model',
    fireworks: 'fireworks_model',
    cometapi: 'cometapi_model',
    azure_openai: 'azure_openai_model',
    ai21: 'ai21_model',
    pollinations: 'pollinations_model',
};

/** chat_completion_source 对应的宿主模型控件 DOM id(用于未落入 oai_settings 时的兜底读取) */
const SOURCE_MODEL_SELECTOR = {
    openai: ['#model_openai_select'],
    claude: ['#model_claude_select'],
    openrouter: ['#model_openrouter_select'],
    makersuite: ['#model_google_select'],
    vertexai: ['#model_vertexai_select'],
    custom: ['#custom_model_id', '#model_custom_select'],
    deepseek: ['#model_deepseek_select'],
    xai: ['#model_xai_select'],
    mistralai: ['#model_mistralai_select'],
    cohere: ['#model_cohere_select'],
    perplexity: ['#model_perplexity_select'],
    groq: ['#model_groq_select'],
    moonshot: ['#model_moonshot_select'],
    siliconflow: ['#model_siliconflow_select'],
};

const IGNORED_ONLINE_STATUS = new Set(['no_connection', 'connected', 'offline', 'disconnected']);

let reasoningRuleSeq = 0;

function nonEmptyString(v) {
    return typeof v === 'string' ? v.trim() : '';
}

function samePresetName(a, b) {
    return nonEmptyString(a).toLowerCase() === nonEmptyString(b).toLowerCase();
}

function dedupeStrings(items) {
    const out = [];
    const seen = new Set();
    for (const raw of items) {
        const s = nonEmptyString(raw);
        if (!s || seen.has(s)) {
            continue;
        }
        seen.add(s);
        out.push(s);
    }
    return out;
}

function getHostContext() {
    try {
        return globalThis.SillyTavern?.getContext?.() || null;
    } catch {
        return null;
    }
}

function normalizeReasoningBindingRule(raw) {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const matchType = raw.matchType === 'preset' ? 'preset' : 'model';
    const pattern = typeof raw.pattern === 'string' ? raw.pattern.trim() : '';
    const reasoningPreset = typeof raw.reasoningPreset === 'string' ? raw.reasoningPreset.trim() : '';
    if (!pattern && !reasoningPreset) {
        return null;
    }
    return {
        id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `rb_${Date.now()}_${++reasoningRuleSeq}`,
        enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
        matchType,
        pattern,
        reasoningPreset,
    };
}

function normalizeReasoningBindingRules(rawRules) {
    if (!Array.isArray(rawRules)) {
        return [];
    }
    return rawRules.map(normalizeReasoningBindingRule).filter(Boolean);
}

function newReasoningBindingRule(matchType = 'model', pattern = '', reasoningPreset = '') {
    reasoningRuleSeq += 1;
    return {
        id: `rb_${Date.now()}_${reasoningRuleSeq}`,
        enabled: true,
        matchType: matchType === 'preset' ? 'preset' : 'model',
        pattern: String(pattern ?? '').trim(),
        reasoningPreset: String(reasoningPreset ?? '').trim(),
    };
}

function readDomControlValue(selector) {
    if (typeof document === 'undefined') {
        return '';
    }
    try {
        const el = document.querySelector(selector);
        if (!el) {
            return '';
        }
        if (typeof HTMLSelectElement !== 'undefined' && el instanceof HTMLSelectElement) {
            const val = nonEmptyString(el.value);
            if (val) {
                return val;
            }
            const opt = el.selectedOptions?.[0] ?? el.options?.[el.selectedIndex];
            return nonEmptyString(opt?.text);
        }
        return nonEmptyString(el.value);
    } catch {
        return '';
    }
}

function readDomSelectLabel(selector) {
    if (typeof document === 'undefined') {
        return '';
    }
    try {
        const el = document.querySelector(selector);
        if (!el) {
            return '';
        }
        const opt = el.selectedOptions?.[0] ?? el.options?.[el.selectedIndex];
        const label = nonEmptyString(opt?.text);
        return label || nonEmptyString(el.value);
    } catch {
        return '';
    }
}

function listDomSelectLabels(selector) {
    if (typeof document === 'undefined') {
        return [];
    }
    try {
        const el = document.querySelector(selector);
        if (!el || !el.options) {
            return [];
        }
        const names = [];
        for (const opt of Array.from(el.options)) {
            const label = nonEmptyString(opt?.text);
            if (label) {
                names.push(label);
            }
        }
        return names;
    } catch {
        return [];
    }
}

function extractPresetNamesFromManager(pm) {
    if (!pm) {
        return [];
    }
    try {
        if (typeof pm.getAllPresets === 'function') {
            const all = pm.getAllPresets();
            if (Array.isArray(all) && all.length) {
                return all.map(nonEmptyString).filter(Boolean);
            }
        }
    } catch {
        // 降级走 getPresetList
    }
    try {
        if (typeof pm.getPresetList === 'function') {
            const list = pm.getPresetList();
            const rawNames = list?.preset_names;
            if (Array.isArray(rawNames)) {
                return rawNames.map(nonEmptyString).filter(Boolean);
            }
            if (rawNames && typeof rawNames === 'object') {
                return Object.keys(rawNames).map(nonEmptyString).filter(Boolean);
            }
        }
    } catch {
        // ignore
    }
    return [];
}

/**
 * 读取当前主聊天正在使用的模型名。
 * 兼容 ST / TauriTavern 的 chatCompletionSettings、getModel() 及 DOM 控件。
 */
function readCurrentModel(ctx = getHostContext()) {
    try {
        const fromFn = nonEmptyString(ctx?.getModel?.());
        if (fromFn) {
            return fromFn;
        }
    } catch {
        // continue
    }

    const oai = ctx?.chatCompletionSettings;
    if (oai && typeof oai === 'object') {
        const source = nonEmptyString(oai.chat_completion_source).toLowerCase();
        if (source) {
            const field = SOURCE_MODEL_FIELD[source] ?? `${source}_model`;
            const fromField = nonEmptyString(oai[field]);
            if (fromField) {
                return fromField;
            }
            const selectors = SOURCE_MODEL_SELECTOR[source] ?? [`#model_${source}_select`];
            for (const sel of selectors) {
                const fromDom = readDomControlValue(sel);
                if (fromDom) {
                    return fromDom;
                }
            }
        }
    }

    const online = nonEmptyString(ctx?.onlineStatus);
    if (online && !IGNORED_ONLINE_STATUS.has(online.toLowerCase())) {
        return online;
    }
    return '';
}

/**
 * 读取当前对话预设名(不强依赖酒馆助手)。
 */
function readCurrentPreset(ctx = getHostContext()) {
    const candidates = [
        () => nonEmptyString(ctx?.getPresetManager?.()?.getSelectedPresetName?.()),
        () => nonEmptyString(ctx?.getPresetManager?.('openai')?.getSelectedPresetName?.()),
        () => nonEmptyString(ctx?.chatCompletionSettings?.preset_settings_openai),
        () => {
            const helper = globalThis.TavernHelper;
            const name = nonEmptyString(helper?.getLoadedPresetName?.());
            return name && name !== 'in_use' ? name : '';
        },
        () => readDomSelectLabel('#settings_preset_openai'),
    ];
    for (const getter of candidates) {
        try {
            const val = getter();
            if (val) {
                return val;
            }
        } catch {
            // continue
        }
    }
    return '';
}

/**
 * 列出可选的对话预设名(用于设置页下拉候选,无酒馆助手时照常工作)。
 */
function listAvailableChatPresets(ctx = getHostContext()) {
    const collected = [];
    try {
        collected.push(...extractPresetNamesFromManager(ctx?.getPresetManager?.()));
    } catch {
        // ignore
    }
    try {
        collected.push(...extractPresetNamesFromManager(ctx?.getPresetManager?.('openai')));
    } catch {
        // ignore
    }
    collected.push(...listDomSelectLabels('#settings_preset_openai'));
    try {
        const helper = globalThis.TavernHelper;
        const thNames = helper?.getPresetNames?.();
        if (Array.isArray(thNames)) {
            collected.push(...thNames.filter(n => typeof n === 'string' && n.trim() && n !== 'in_use'));
        }
    } catch {
        // ignore
    }
    const current = readCurrentPreset(ctx);
    if (current) {
        collected.push(current);
    }
    return dedupeStrings(collected);
}

/**
 * 读取当前激活的「推理内容格式化」方案名。
 */
function readCurrentReasoningPreset(ctx = getHostContext()) {
    try {
        const fromPm = nonEmptyString(ctx?.getPresetManager?.('reasoning')?.getSelectedPresetName?.());
        if (fromPm) {
            return fromPm;
        }
    } catch {
        // continue
    }
    const fromDom = readDomSelectLabel('#reasoning_select');
    if (fromDom) {
        return fromDom;
    }
    try {
        const fromPu = nonEmptyString(ctx?.powerUserSettings?.reasoning?.name);
        if (fromPu) {
            return fromPu;
        }
    } catch {
        // ignore
    }
    return '';
}

/**
 * 列出当前酒馆中全部可用的「推理内容格式化」方案名。
 */
function listAvailableReasoningPresets(ctx = getHostContext()) {
    const collected = [];
    try {
        collected.push(...extractPresetNamesFromManager(ctx?.getPresetManager?.('reasoning')));
    } catch {
        // ignore
    }
    collected.push(...listDomSelectLabels('#reasoning_select'));
    const current = readCurrentReasoningPreset(ctx);
    if (current) {
        collected.push(current);
    }
    return dedupeStrings(collected);
}

/**
 * 读取当前宿主完整快照(模型 / 对话预设 / 推理格式化方案)。
 */
function readReasoningRuntimeSnapshot(ctx = getHostContext()) {
    return {
        model: readCurrentModel(ctx),
        preset: readCurrentPreset(ctx),
        reasoningPreset: readCurrentReasoningPreset(ctx),
    };
}

/**
 * 纯函数:按规则列表匹配当前快照。
 * - 模型规则优先于预设规则(同一套预设下手动切换不同模型时,模型规则精准生效);
 * - 模型规则按不区分大小写的包含匹配(如填 `4c` 命中 `gemini-4c-preview`);
 * - 预设规则按不区分大小写的精确匹配;
 * - 均未命中返回 null(保持当前格式化方案不变)。
 */
function matchReasoningBinding(rules, snapshot) {
    if (!Array.isArray(rules) || !snapshot) {
        return null;
    }

    const activeRules = rules.filter(
        r => r && r.enabled && nonEmptyString(r.pattern).length > 0 && nonEmptyString(r.reasoningPreset).length > 0,
    );
    if (!activeRules.length) {
        return null;
    }

    const modelLower = nonEmptyString(snapshot.model).toLowerCase();
    if (modelLower) {
        for (const rule of activeRules) {
            if (rule.matchType !== 'model') {
                continue;
            }
            const needle = nonEmptyString(rule.pattern).toLowerCase();
            if (needle && modelLower.includes(needle)) {
                return { rule, targetPreset: nonEmptyString(rule.reasoningPreset), matchedBy: 'model' };
            }
        }
    }

    const presetLower = nonEmptyString(snapshot.preset).toLowerCase();
    if (presetLower) {
        for (const rule of activeRules) {
            if (rule.matchType !== 'preset') {
                continue;
            }
            const expected = nonEmptyString(rule.pattern).toLowerCase();
            if (expected && presetLower === expected) {
                return { rule, targetPreset: nonEmptyString(rule.reasoningPreset), matchedBy: 'preset' };
            }
        }
    }

    return null;
}

/**
 * 切换 ST「推理内容格式化」方案。只切换该方案(前缀/后缀/分隔符),不改动「添加到提示词 / 自动解析」等勾选框。
 * 返回 true 表示已成功切换或原本已是目标方案;返回 false 表示宿主未找到该方案或接口不可用。
 */
function selectHostReasoningPreset(targetName, ctx = getHostContext()) {
    const wanted = nonEmptyString(targetName);
    if (!wanted) {
        return false;
    }

    const before = readCurrentReasoningPreset(ctx);
    if (before && samePresetName(before, wanted)) {
        return true;
    }

    // 1. 优先走 ST 官方 PresetManager('reasoning')
    try {
        const pm = ctx?.getPresetManager?.('reasoning');
        if (pm && typeof pm.selectPreset === 'function') {
            const all = extractPresetNamesFromManager(pm);
            const canonical = all.find(n => n === wanted) ?? all.find(n => samePresetName(n, wanted)) ?? wanted;

            let selectArg;
            if (typeof pm.findPreset === 'function') {
                selectArg = pm.findPreset(canonical);
                if ((selectArg === undefined || selectArg === null || selectArg === '') && canonical !== wanted) {
                    selectArg = pm.findPreset(wanted);
                }
            } else if (all.includes(canonical)) {
                selectArg = canonical;
            }

            if (selectArg !== undefined && selectArg !== null && selectArg !== '') {
                void pm.selectPreset(String(selectArg));
                const after = readCurrentReasoningPreset(ctx);
                if (!after || samePresetName(after, canonical)) {
                    return true;
                }
            }
        }
    } catch (error) {
        console.warn('[柏宝箱] PresetManager 切换推理格式化方案失败，尝试 DOM 降级', error);
    }

    // 2. 降级通过宿主下拉 #reasoning_select 触发原生 change 事件
    if (typeof document !== 'undefined') {
        try {
            const select = document.querySelector('#reasoning_select');
            if (select && select.options) {
                const opts = Array.from(select.options);
                const hit = opts.find(o => nonEmptyString(o.text) === wanted || nonEmptyString(o.value) === wanted)
                    ?? opts.find(o => samePresetName(o.text, wanted) || samePresetName(o.value, wanted));
                if (hit) {
                    if (select.value !== hit.value) {
                        select.value = hit.value;
                        const jq = globalThis.$;
                        if (typeof jq === 'function') {
                            jq(select).trigger('change');
                        } else {
                            select.dispatchEvent(new Event('change', { bubbles: true }));
                        }
                    }
                    return true;
                }
            }
        } catch (error) {
            console.warn('[柏宝箱] DOM 切换推理格式化方案失败', error);
        }
    }

    return false;
}

/** 判断 DOM change 事件来源是否可能是切换模型/预设/连接源/连接档的控件 */
function isRelevantHostControl(target) {
    if (!target || typeof target !== 'object') {
        return false;
    }
    const id = typeof target.id === 'string' ? target.id : '';
    if (!id || id === 'reasoning_select') {
        return false;
    }
    if (
        id === 'settings_preset_openai'
        || id === 'chat_completion_source'
        || id === 'custom_model_id'
        || id === 'connection_profiles'
        || id === 'main_api'
    ) {
        return true;
    }
    return /^model_[a-z0-9_]+_select$/i.test(id) || /^settings_preset_/i.test(id);
}

/**
 * 纯函数形式执行一次校对（供宿主调用与单测复用）。
 */
function runReasoningFormattingSync({
    enabled = false,
    rules = [],
    force = false,
    ctx = getHostContext(),
} = {}) {
    const snapshot = readReasoningRuntimeSnapshot(ctx);

    if (!force && !enabled) {
        return {
            status: 'disabled',
            snapshot,
            match: null,
            fromPreset: snapshot.reasoningPreset,
            toPreset: snapshot.reasoningPreset,
        };
    }

    const match = matchReasoningBinding(rules, snapshot);
    if (!match) {
        return {
            status: 'no-match',
            snapshot,
            match: null,
            fromPreset: snapshot.reasoningPreset,
            toPreset: snapshot.reasoningPreset,
        };
    }

    if (snapshot.reasoningPreset && samePresetName(snapshot.reasoningPreset, match.targetPreset)) {
        return {
            status: 'unchanged',
            snapshot,
            match,
            fromPreset: snapshot.reasoningPreset,
            toPreset: match.targetPreset,
        };
    }

    const ok = selectHostReasoningPreset(match.targetPreset, ctx);
    const afterSnapshot = readReasoningRuntimeSnapshot(ctx);
    if (!ok) {
        return {
            status: 'unavailable',
            snapshot: afterSnapshot,
            match,
            fromPreset: snapshot.reasoningPreset,
            toPreset: match.targetPreset,
        };
    }

    return {
        status: 'switched',
        snapshot: afterSnapshot,
        match,
        fromPreset: snapshot.reasoningPreset,
        toPreset: match.targetPreset,
    };
}

export {
    getHostContext,
    isRelevantHostControl,
    listAvailableChatPresets,
    listAvailableReasoningPresets,
    matchReasoningBinding,
    newReasoningBindingRule,
    normalizeReasoningBindingRule,
    normalizeReasoningBindingRules,
    readCurrentModel,
    readCurrentPreset,
    readCurrentReasoningPreset,
    readReasoningRuntimeSnapshot,
    runReasoningFormattingSync,
    samePresetName,
    selectHostReasoningPreset,
};
