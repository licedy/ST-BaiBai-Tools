// 预设条目状态管理核心纯逻辑（零 DOM / 宿主依赖，可直接用于独立单元测试）

const DUMMY_CHAR_ID = 100001;
const ACM_MODULE_NAME = 'api-config-manager';
const ROUTER_EXT_KEY = 'st_preset_api_router';

const STORAGE_KEY_WB = 'preset-transfer-entry-states-save-world-bindings';
const STORAGE_KEY_API = 'preset-transfer-entry-states-save-api-bindings';
const STORAGE_KEY_FILTER = 'preset-transfer-entry-states-pm-filter';
const STORAGE_KEY_PROVIDER = 'preset-transfer-entry-states-api-provider';
const STORAGE_KEY_AUTO_PRESET_API = 'preset-transfer-entry-states-auto-preset-api';

const ENTRY_STATES_FILTER_MODES = ['all', 'enabled', 'disabled'];
const ENTRY_STATES_API_PROVIDERS = ['acm', 'router'];

const MARKER_PROMPT_IDS = new Set([
    'chatHistory',
    'worldInfoBefore',
    'worldInfoAfter',
    'charDescription',
    'charPersonality',
    'scenario',
    'personaDescription',
    'dialogueExamples',
]);

// 单表映射：source -> [模型下拉选择器, oai_settings字段名, secrets键名]
const OAI_SOURCE_META = {
    openai: ['#model_openai_select', 'openai_model', 'api_key_openai'],
    claude: ['#model_claude_select', 'claude_model', 'api_key_claude'],
    openrouter: ['#model_openrouter_select', 'openrouter_model', 'api_key_openrouter'],
    makersuite: ['#model_google_select', 'google_model', 'api_key_makersuite'],
    vertexai: ['#model_vertexai_select', 'vertexai_model', 'api_key_vertexai'],
    ai21: ['#model_ai21_select', 'ai21_model', 'api_key_ai21'],
    mistralai: ['#model_mistralai_select', 'mistralai_model', 'api_key_mistralai'],
    cohere: ['#model_cohere_select', 'cohere_model', 'api_key_cohere'],
    perplexity: ['#model_perplexity_select', 'perplexity_model', 'api_key_perplexity'],
    groq: ['#model_groq_select', 'groq_model', 'api_key_groq'],
    nanogpt: ['#model_nanogpt_select', 'nanogpt_model', 'api_key_nanogpt'],
    deepseek: ['#model_deepseek_select', 'deepseek_model', 'api_key_deepseek'],
    xai: ['#model_xai_select', 'xai_model', 'api_key_xai'],
    pollinations: ['#model_pollinations_select', 'pollinations_model', 'api_key_pollinations'],
    moonshot: ['#model_moonshot_select', 'moonshot_model', 'api_key_moonshot'],
    fireworks: ['#model_fireworks_select', 'fireworks_model', 'api_key_fireworks'],
    cometapi: ['#model_cometapi_select', 'cometapi_model', 'api_key_cometapi'],
    azure_openai: ['#model_azure_openai_select', 'azure_openai_model', 'api_key_azure_openai'],
    custom: ['#model_custom_select', 'custom_model', 'api_key_custom'],
    zai: ['#model_zai_select', 'zai_model', 'api_key_zai'],
    siliconflow: ['#model_siliconflow_select', 'siliconflow_model', 'api_key_siliconflow'],
    aimlapi: ['#model_aimlapi_select', 'aimlapi_model', 'api_key_aimlapi'],
};

function normalizeFilterMode(mode) {
    return ENTRY_STATES_FILTER_MODES.includes(mode) ? mode : 'all';
}

function getFilterLabel(mode) {
    const normalized = normalizeFilterMode(mode);
    return normalized === 'enabled' ? '只看开启' : normalized === 'disabled' ? '只看关闭' : '全显示';
}

function getNextFilterMode(currentMode) {
    const normalized = normalizeFilterMode(currentMode);
    return normalized === 'all' ? 'enabled' : normalized === 'enabled' ? 'disabled' : 'all';
}

function normalizeApiProvider(provider) {
    return ENTRY_STATES_API_PROVIDERS.includes(provider) ? provider : 'acm';
}

function getProviderLabel(provider) {
    return normalizeApiProvider(provider) === 'router' ? '智能轮询' : 'API配置管理器';
}

function sanitizeWorldBindings(list) {
    if (!Array.isArray(list)) {
        return [];
    }
    const res = [];
    const seen = new Set();
    for (let i = 0; i < list.length; i += 1) {
        if (typeof list[i] !== 'string') {
            continue;
        }
        const name = list[i].trim();
        if (name && !seen.has(name)) {
            seen.add(name);
            res.push(name);
        }
    }
    return res;
}

function normalizeEntryStatesConfig(states) {
    const safe = states && typeof states === 'object' ? states : {};
    const versions = Array.isArray(safe.versions)
        ? safe.versions
            .map(v => {
                if (!v || typeof v !== 'object') {
                    return null;
                }
                return {
                    ...v,
                    states: v.states && typeof v.states === 'object' ? { ...v.states } : {},
                    groupStates: v.groupStates && typeof v.groupStates === 'object' ? { ...v.groupStates } : undefined,
                    groupNames: v.groupNames && typeof v.groupNames === 'object' ? { ...v.groupNames } : undefined,
                    worldBindings: Array.isArray(v.worldBindings) ? sanitizeWorldBindings(v.worldBindings) : undefined,
                    apiBindingId: v.apiBindingId || undefined,
                    apiBindingName: v.apiBindingName || undefined,
                    apiProvider: v.apiProvider ? normalizeApiProvider(v.apiProvider) : undefined,
                };
            })
            .filter(Boolean)
        : [];

    return {
        enabled: safe.enabled !== false,
        versions,
        currentVersion: safe.currentVersion || null,
        defaultApiId: safe.defaultApiId || null,
        defaultApiName: safe.defaultApiName || null,
        defaultApiProvider: safe.defaultApiProvider ? normalizeApiProvider(safe.defaultApiProvider) : null,
        useIndependentApi: safe.useIndependentApi !== false,
    };
}

function getOrderedPromptEntries(presetData) {
    if (!presetData || !Array.isArray(presetData.prompts)) {
        return [];
    }
    const validPrompts = presetData.prompts.filter(p => p && typeof p.name === 'string' && p.name.trim() !== '');
    const charOrder = Array.isArray(presetData.prompt_order)
        ? presetData.prompt_order.find(o => Number(o?.character_id) === DUMMY_CHAR_ID) || presetData.prompt_order[0]
        : null;

    if (!charOrder || !Array.isArray(charOrder.order)) {
        return validPrompts.map((entry, idx) => ({
            identifier: entry.identifier,
            name: entry.name,
            enabled: false,
            orderIndex: idx,
        }));
    }

    const promptMap = new Map();
    for (let i = 0; i < validPrompts.length; i += 1) {
        promptMap.set(validPrompts[i].identifier, validPrompts[i]);
    }

    const ordered = [];
    for (let i = 0; i < charOrder.order.length; i += 1) {
        const item = charOrder.order[i];
        if (!item?.identifier) {
            continue;
        }
        const prompt = promptMap.get(item.identifier);
        if (prompt) {
            ordered.push({
                identifier: item.identifier,
                name: prompt.name,
                enabled: item.enabled === true,
                orderIndex: ordered.length,
            });
        }
    }
    return ordered;
}

function extractStatesFromOrderedEntries(entries) {
    const states = {};
    if (!Array.isArray(entries)) {
        return states;
    }
    for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        if (entry?.identifier) {
            states[entry.identifier] = entry.enabled === true;
        }
    }
    return states;
}

function applyStatesToOrderArray(orderArr, statesMap) {
    if (!Array.isArray(orderArr) || !statesMap || typeof statesMap !== 'object') {
        return;
    }
    for (let i = 0; i < orderArr.length; i += 1) {
        const entry = orderArr[i];
        if (!entry || !entry.identifier) {
            continue;
        }
        entry.enabled = Object.prototype.hasOwnProperty.call(statesMap, entry.identifier)
            ? Boolean(statesMap[entry.identifier])
            : false;
    }
}

/**
 * 将当前预设中尚未在该状态版本里记录的新条目统一记为未开启（false），不改动任何已记录条目、分组供电或绑定配置。
 */
function ignoreUnrecordedEntriesInVersion(version, orderedEntries) {
    if (!version || typeof version !== 'object') {
        return { ignoredCount: 0, ignoredIds: [] };
    }
    const entries = Array.isArray(orderedEntries) ? orderedEntries : [];
    const nextStates = version.states && typeof version.states === 'object' ? { ...version.states } : {};
    const ignoredIds = [];

    for (let i = 0; i < entries.length; i += 1) {
        const id = entries[i]?.identifier;
        if (!id || Object.prototype.hasOwnProperty.call(nextStates, id)) {
            continue;
        }
        nextStates[id] = false;
        ignoredIds.push(id);
    }

    if (ignoredIds.length > 0) {
        version.states = nextStates;
    }

    return {
        ignoredCount: ignoredIds.length,
        ignoredIds,
    };
}

function createEmptyGroupSnapshot() {
    return {
        hasGroups: false,
        groups: [],
        groupsById: new Map(),
        promptToGroup: new Map(),
        poweredOffPromptIds: new Set(),
        groupStatesMap: {},
        groupNamesMap: {},
        totalGroups: 0,
        enabledGroups: 0,
    };
}

/**
 * 计算考虑柏宝箱分组供电状态后的实际生效开启条目数（分组断电只切断供电使其不生效，不修改条目自身开关）。
 */
function computeEffectiveEntryStats({
    statesMap = {},
    groupSnapshot = null,
    versionGroupStates = null,
} = {}) {
    const snap = groupSnapshot || createEmptyGroupSnapshot();
    const states = statesMap && typeof statesMap === 'object' ? statesMap : {};
    const keys = Object.keys(states);
    const totalEntries = keys.length;
    const hasVerGroups = Boolean(
        versionGroupStates && typeof versionGroupStates === 'object' && Object.keys(versionGroupStates).length > 0,
    );

    let effectiveEnabled = 0;
    let rawEnabled = 0;

    for (let i = 0; i < totalEntries; i += 1) {
        const pid = keys[i];
        if (!states[pid]) {
            continue;
        }
        rawEnabled += 1;

        const gid = snap.promptToGroup?.get?.(pid);
        if (gid) {
            let groupOn = true;
            if (hasVerGroups && Object.prototype.hasOwnProperty.call(versionGroupStates, gid)) {
                groupOn = Boolean(versionGroupStates[gid]);
            } else if (!hasVerGroups && snap.groupsById?.has?.(gid)) {
                groupOn = snap.groupsById.get(gid).enabled !== false;
            }
            if (!groupOn) {
                continue;
            }
        }
        effectiveEnabled += 1;
    }

    let totalGroups = snap.totalGroups || 0;
    let enabledGroups = snap.enabledGroups || 0;
    if (hasVerGroups) {
        const gKeys = Object.keys(versionGroupStates);
        totalGroups = gKeys.length;
        enabledGroups = 0;
        for (let i = 0; i < gKeys.length; i += 1) {
            if (versionGroupStates[gKeys[i]]) {
                enabledGroups += 1;
            }
        }
    }

    return {
        totalEntries,
        effectiveEnabled,
        rawEnabled,
        blockedByGroupCount: rawEnabled - effectiveEnabled,
        hasGroups: totalGroups > 0,
        totalGroups,
        enabledGroups,
    };
}

/**
 * 以「当前状态」为基准对比某保存版本（整组供电差异仅记录组名，不展开组内下属条目）。
 */
function computeVersionDiff({
    orderedEntries = [],
    version = null,
    groupSnapshot = null,
} = {}) {
    const entries = Array.isArray(orderedEntries) ? orderedEntries : [];
    const savedStates = (version && version.states && typeof version.states === 'object') ? version.states : {};
    const snap = groupSnapshot || createEmptyGroupSnapshot();
    const savedGroupStates = version && version.groupStates && typeof version.groupStates === 'object'
        ? version.groupStates
        : null;
    const savedGroupNames = version && version.groupNames && typeof version.groupNames === 'object'
        ? version.groupNames
        : {};

    const groupCurrOnVerOff = [];
    const groupCurrOffVerOn = [];

    if (snap.hasGroups && Array.isArray(snap.groups)) {
        for (let i = 0; i < snap.groups.length; i += 1) {
            const g = snap.groups[i];
            const curGOn = g.enabled !== false;
            let verGOn = curGOn;
            if (savedGroupStates && Object.prototype.hasOwnProperty.call(savedGroupStates, g.id)) {
                verGOn = Boolean(savedGroupStates[g.id]);
            } else if (!savedGroupStates && Array.isArray(g.promptIds)) {
                const hasVerEnabledChild = g.promptIds.some(pid => Boolean(savedStates[pid]));
                if (hasVerEnabledChild) {
                    verGOn = true;
                }
            }

            if (curGOn !== verGOn) {
                const gDiffItem = {
                    id: g.id,
                    name: g.name || savedGroupNames[g.id] || '未命名分组',
                };
                if (curGOn && !verGOn) {
                    groupCurrOnVerOff.push(gDiffItem);
                } else if (!curGOn && verGOn) {
                    groupCurrOffVerOn.push(gDiffItem);
                }
            }
        }
    }

    const currOnVerOff = [];
    const currOffVerOn = [];
    const unrecordedOn = [];
    const unrecordedOff = [];

    for (let i = 0; i < entries.length; i += 1) {
        const item = entries[i];
        const id = item?.identifier;
        if (!id) {
            continue;
        }
        const curOn = item.enabled === true;
        if (!Object.prototype.hasOwnProperty.call(savedStates, id)) {
            if (curOn) {
                unrecordedOn.push(item);
            } else {
                unrecordedOff.push(item);
            }
        } else {
            const targetOn = Boolean(savedStates[id]);
            if (curOn !== targetOn) {
                if (curOn && !targetOn) {
                    currOnVerOff.push(item);
                } else if (!curOn && targetOn) {
                    currOffVerOn.push(item);
                }
            }
        }
    }

    const totalGroupDiff = groupCurrOnVerOff.length + groupCurrOffVerOn.length;
    const totalEntryDiff = currOnVerOff.length + currOffVerOn.length + unrecordedOn.length;

    return {
        groupCurrOnVerOff,
        groupCurrOffVerOn,
        currOnVerOff,
        currOffVerOn,
        unrecordedOn,
        unrecordedOff,
        totalUnrecorded: unrecordedOn.length + unrecordedOff.length,
        totalGroupDiff,
        totalEntryDiff,
        totalDiff: totalGroupDiff + totalEntryDiff,
    };
}

function extractVersionGroupName(versionName) {
    const raw = String(versionName || '');
    const match = raw.match(/^(【[^】]+】|[^-[\]_.:：]+[-_.:：[])/);
    let group = match ? match[1].replace(/[-_.:：[]$/, '').replace(/^【|】$/g, '') : '';
    group = (group || '').replace(/['"\\]/g, '').trim();
    return group;
}

function groupVersionsByPrefix(versions) {
    const groups = new Map();
    const ungrouped = [];
    const list = Array.isArray(versions) ? versions : [];

    for (let i = 0; i < list.length; i += 1) {
        const v = list[i];
        if (!v) {
            continue;
        }
        const groupName = extractVersionGroupName(v.name);
        if (!groupName) {
            ungrouped.push(v);
        } else {
            if (!groups.has(groupName)) {
                groups.set(groupName, []);
            }
            groups.get(groupName).push(v);
        }
    }

    return { ungrouped, groups };
}

function smartMatchRouterSecret(apiCfg, secretStateObj) {
    if (!apiCfg || !secretStateObj || typeof secretStateObj !== 'object') {
        return null;
    }
    const source = apiCfg.source || 'custom';
    const meta = OAI_SOURCE_META[source];
    const secretKey = source === 'vertexai' && apiCfg.vertexAuthMode === 'full'
        ? 'vertexai_service_account_json'
        : (meta ? meta[2] : `api_key_${source}`);
    const list = Array.isArray(secretStateObj[secretKey]) ? secretStateObj[secretKey] : [];
    if (!list.length) {
        return null;
    }

    if (apiCfg.secretId) {
        const exact = list.find(item => item && item.id === apiCfg.secretId);
        if (exact) {
            return { secretKey, item: exact };
        }
    }
    if (list.length === 1 && list[0]?.id) {
        return { secretKey, item: list[0] };
    }

    const prefix = String(apiCfg.name || '').split('/')[0].trim().toLowerCase();
    let hostCore = '';
    try {
        if (apiCfg.customUrl) {
            const parsedUrl = new URL(apiCfg.customUrl);
            const parts = parsedUrl.hostname.replace(/^www\./i, '').split('.');
            hostCore = (parts.length >= 2 ? parts[parts.length - 2] : parts[0] || '').toLowerCase();
        }
    } catch {
        // ignore invalid URL
    }

    for (let i = 0; i < list.length; i += 1) {
        const item = list[i];
        if (!item || !item.id) {
            continue;
        }
        const lbl = String(item.label || '').trim().toLowerCase();
        if (!lbl) {
            continue;
        }
        if (prefix && (lbl === prefix || lbl.includes(prefix) || prefix.includes(lbl))) {
            return { secretKey, item };
        }
        if (hostCore && hostCore.length >= 3 && lbl.includes(hostCore)) {
            return { secretKey, item };
        }
    }
    return null;
}

function formatApiDisplayLabel(matched, rawName, rawId) {
    if (matched) {
        return matched.model && !String(matched.name || '').includes(matched.model)
            ? `${matched.name} (${matched.model})`
            : matched.name;
    }
    return rawName || rawId || '';
}

export {
    ACM_MODULE_NAME,
    DUMMY_CHAR_ID,
    ENTRY_STATES_API_PROVIDERS,
    ENTRY_STATES_FILTER_MODES,
    MARKER_PROMPT_IDS,
    OAI_SOURCE_META,
    ROUTER_EXT_KEY,
    STORAGE_KEY_API,
    STORAGE_KEY_AUTO_PRESET_API,
    STORAGE_KEY_FILTER,
    STORAGE_KEY_PROVIDER,
    STORAGE_KEY_WB,
    applyStatesToOrderArray,
    computeEffectiveEntryStats,
    computeVersionDiff,
    createEmptyGroupSnapshot,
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
};
