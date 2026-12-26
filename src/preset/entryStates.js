// 内置「预设条目状态管理」：原生融合柏宝箱预设分组供电、Vue 列表、延迟保存队列与有效总 Token 统计
import { event_types, eventSource, saveSettingsDebounced } from '@sillytavern/script';
import { extension_settings } from '@sillytavern/scripts/extensions';
import { oai_settings, promptManager } from '@sillytavern/scripts/openai';
import { callGenericPopup, POPUP_TYPE } from '@sillytavern/scripts/popup';
import { getPresetManager } from '@sillytavern/scripts/preset-manager';
import { escapeHtml, uuidv4 } from '@sillytavern/scripts/utils';
import {
    ACM_MODULE_NAME,
    DUMMY_CHAR_ID,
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
    extractStatesFromOrderedEntries,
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
} from './entryStatesCore.js';
import { getPresetPromptGroupState } from './groupState.js';
import { getPendingPresetPromptGroupSaves, getPendingPresetPromptServiceSaves } from './pendingChanges.js';
import { LOG_PREFIX, extensionState, savePresetOptimizationSettings, settings } from './state.js';
import { calculatePresetEffectivePromptTokenTotal, updatePresetEffectiveTokenHeaderDisplay } from './switchFast.js';
import { getPresetVuePromptListManagerState, isPresetVuePromptListManagerActive } from './vueList.js';

let active = false;
let lastNativeFingerprint = '';
let lastModalFingerprint = '';
let lastObservedPresetName = '';
let lastRenderedPresetName = '';
let lastRenderedVersionId = '';

let initTimer = null;
let presetSwitchTimer = null;
let presetFollowupTimer1 = null;
let presetFollowupTimer2 = null;
let externalWatchdogTimer = null;
let tokenAutoRefreshTimer = null;

let panelIntersectionObserver = null;
let selectMutationObserver = null;
let listMutationObserver = null;

let tryGenerateInFlight = false;
let filterRafPending = false;
let originalSavePreset = null;
let hookedPm = null;
let secretsModuleCache = null;
let slashCommandRegistered = false;
let eventSourceBindings = [];

const exactTokenCache = new Map();

function isEntryStatesEnabled() {
    return settings.presetEntryStatesEnabled !== false;
}

function isWandMenuEnabled() {
    return settings.presetEntryStatesWandMenuEnabled !== false;
}

function getSaveWorldBindings() {
    return settings.presetEntryStatesSaveWorldBindings !== false;
}

function setSaveWorldBindings(val) {
    const next = Boolean(val);
    settings.presetEntryStatesSaveWorldBindings = next;
    try {
        globalThis.localStorage?.setItem(STORAGE_KEY_WB, String(next));
    } catch {
        // ignore storage errors
    }
    savePresetOptimizationSettings?.();
    $('#bai_bai_toolkit_preset_entry_states_wb_enabled').prop('checked', next);
}

function getSaveApiBindings() {
    return settings.presetEntryStatesSaveApiBindings !== false;
}

function setSaveApiBindings(val) {
    const next = Boolean(val);
    settings.presetEntryStatesSaveApiBindings = next;
    try {
        globalThis.localStorage?.setItem(STORAGE_KEY_API, String(next));
    } catch {
        // ignore storage errors
    }
    savePresetOptimizationSettings?.();
    $('#bai_bai_toolkit_preset_entry_states_api_enabled').prop('checked', next);
}

function getAutoSwitchPresetApi() {
    return settings.presetEntryStatesAutoSwitchApi === true;
}

function setAutoSwitchPresetApi(val) {
    const next = Boolean(val);
    settings.presetEntryStatesAutoSwitchApi = next;
    try {
        globalThis.localStorage?.setItem(STORAGE_KEY_AUTO_PRESET_API, String(next));
    } catch {
        // ignore storage errors
    }
    savePresetOptimizationSettings?.();
    $('#bai_bai_toolkit_preset_entry_states_auto_api_enabled').prop('checked', next);
}

function getApiProvider() {
    return normalizeApiProvider(settings.presetEntryStatesApiProvider);
}

function setApiProvider(provider) {
    const next = normalizeApiProvider(provider);
    settings.presetEntryStatesApiProvider = next;
    try {
        globalThis.localStorage?.setItem(STORAGE_KEY_PROVIDER, next);
    } catch {
        // ignore storage errors
    }
    savePresetOptimizationSettings?.();
    $('#bai_bai_toolkit_preset_entry_states_api_provider').val(next);
}

function getFilterMode() {
    return normalizeFilterMode(settings.presetEntryStatesFilterMode);
}

function setFilterMode(mode) {
    const next = normalizeFilterMode(mode);
    settings.presetEntryStatesFilterMode = next;
    try {
        globalThis.localStorage?.setItem(STORAGE_KEY_FILTER, next);
    } catch {
        // ignore storage errors
    }
    savePresetOptimizationSettings?.();
}

function getSTContext() {
    const st = globalThis.SillyTavern;
    return st && typeof st.getContext === 'function' ? st.getContext() : null;
}

function getPromptManagerInstance() {
    return (
        extensionState.__baiBaiToolkitPresetVueListRenderPatch?.manager
        || extensionState.__baiBaiToolkitPresetGroupGenerationGatePatch?.manager
        || extensionState.__baiBaiToolkitPresetDragPatch?.manager
        || promptManager
        || globalThis.promptManager
        || null
    );
}

function getActivePresetManager() {
    const ctx = getSTContext();
    if (ctx && typeof ctx.getPresetManager === 'function') {
        const apiId = ctx.mainApi === 'koboldhorde' ? 'kobold' : ctx.mainApi;
        const pm = ctx.getPresetManager(apiId);
        if (pm) {
            return pm;
        }
    }
    if (typeof getPresetManager === 'function') {
        return getPresetManager('openai') || getPresetManager();
    }
    return null;
}

function getLoadedPresetName() {
    try {
        const sel = document.getElementById('settings_preset_openai');
        if (sel && sel.options && sel.selectedIndex >= 0) {
            const optText = (sel.options[sel.selectedIndex].textContent || '').trim();
            if (optText) {
                return optText;
            }
        }
        const pm = getActivePresetManager();
        const selected = pm?.getSelectedPresetName?.();
        if (selected && String(selected).trim()) {
            return String(selected).trim();
        }
        const oaiPreset = oai_settings?.preset_settings_openai
            || getSTContext()?.chatCompletionSettings?.preset_settings_openai;
        if (oaiPreset && typeof oaiPreset === 'string' && oaiPreset !== 'in_use') {
            const listObj = pm?.getPresetList?.();
            const presetNames = listObj?.preset_names;
            if (presetNames && typeof presetNames === 'object' && !Array.isArray(presetNames)) {
                for (const [k, v] of Object.entries(presetNames)) {
                    if (String(v) === String(oaiPreset) || k === oaiPreset) {
                        return k;
                    }
                }
            }
            return oaiPreset;
        }
        const inUse = pm?.getCompletionPresetByName?.('in_use');
        if (inUse && inUse.name && inUse.name !== 'in_use') {
            return inUse.name;
        }
    } catch {
        // ignore lookup errors
    }
    return null;
}

function notify(type, msg) {
    if (typeof toastr !== 'undefined' && toastr && typeof toastr[type] === 'function') {
        toastr[type](msg);
    }
}

async function loadSecretsModule() {
    if (secretsModuleCache) {
        return secretsModuleCache;
    }
    const candidates = [
        new URL('../../../../../scripts/secrets.js', import.meta.url).href,
        '/scripts/secrets.js',
    ];
    for (const url of candidates) {
        try {
            const mod = await import(/* @vite-ignore */ url);
            if (mod) {
                secretsModuleCache = mod;
                return mod;
            }
        } catch {
            // try next candidate
        }
    }
    return null;
}

async function promptTextInput(titleText, defaultValue = '') {
    try {
        const result = await callGenericPopup(titleText, POPUP_TYPE.INPUT, defaultValue);
        if (typeof result === 'string') {
            return result.trim();
        }
        return '';
    } catch {
        return '';
    }
}

async function confirmActionPopup(messageHtml) {
    try {
        const confirmed = await callGenericPopup(messageHtml, POPUP_TYPE.CONFIRM);
        return Boolean(confirmed);
    } catch {
        return false;
    }
}

// ==================== 柏宝箱预设分组供电状态同源快照 ====================
function getBaiBaiGroupSnapshot(presetName) {
    const pName = presetName || getLoadedPresetName();
    const isCurrent = Boolean(pName && pName === getLoadedPresetName());
    const groupsById = new Map();
    const promptToGroup = new Map();

    try {
        const presetData = getActivePresetData(pName);
        const oaiPm = getPromptManagerInstance();
        const ctxOai = getSTContext()?.chatCompletionSettings || oai_settings;

        let rawGroupState = null;
        if (isCurrent) {
            const liveState = extensionState.presetPromptGroupRuntimeState || getPresetPromptGroupState?.();
            if (liveState && Array.isArray(liveState.groups) && liveState.groups.length > 0) {
                rawGroupState = liveState;
            }
        }
        if (!rawGroupState && isCurrent && Array.isArray(ctxOai?.extensions?.baibaiToolkit?.presetPromptGroups?.groups)) {
            rawGroupState = ctxOai.extensions.baibaiToolkit.presetPromptGroups;
        }
        if (!rawGroupState && isCurrent && Array.isArray(oaiPm?.serviceSettings?.extensions?.baibaiToolkit?.presetPromptGroups?.groups)) {
            rawGroupState = oaiPm.serviceSettings.extensions.baibaiToolkit.presetPromptGroups;
        }
        if (!rawGroupState) {
            const ext = presetData?.extensions;
            rawGroupState = ext?.baibaiToolkit?.presetPromptGroups || ext?.bai_bai_preset_groups || null;
        }

        if (rawGroupState && Array.isArray(rawGroupState.groups)) {
            for (let i = 0; i < rawGroupState.groups.length; i += 1) {
                const g = rawGroupState.groups[i];
                if (!g || g.id === undefined || g.id === null) {
                    continue;
                }
                const gid = String(g.id);
                groupsById.set(gid, {
                    id: gid,
                    name: String(g.name || '未命名分组'),
                    enabled: g.enabled !== false,
                    order: Number.isFinite(Number(g.order)) ? Number(g.order) : i,
                    promptIds: [],
                });
            }
            if (rawGroupState.prompts && typeof rawGroupState.prompts === 'object') {
                for (const [pid, meta] of Object.entries(rawGroupState.prompts)) {
                    const gid = meta && meta.groupId !== undefined ? String(meta.groupId) : '';
                    if (pid && gid && groupsById.has(gid)) {
                        promptToGroup.set(pid, gid);
                        groupsById.get(gid).promptIds.push(pid);
                    }
                }
            }
        }

        if (isCurrent) {
            const vueMgr = getPresetVuePromptListManagerState();
            const vueItems = vueMgr?.state?.items;
            if (Array.isArray(vueItems)) {
                for (let i = 0; i < vueItems.length; i += 1) {
                    const item = vueItems[i];
                    if (!item || item.type !== 'group' || !item.groupId) {
                        continue;
                    }
                    const gid = String(item.groupId);
                    const isEn = item.enabled !== false && item.group?.enabled !== false;
                    if (!groupsById.has(gid)) {
                        groupsById.set(gid, {
                            id: gid,
                            name: String(item.name || item.group?.name || '未命名分组'),
                            enabled: isEn,
                            order: i,
                            promptIds: [],
                        });
                    } else {
                        const gObj = groupsById.get(gid);
                        gObj.enabled = isEn;
                        if (item.name) {
                            gObj.name = String(item.name);
                        }
                    }
                    if (Array.isArray(item.children)) {
                        const gObj = groupsById.get(gid);
                        for (let j = 0; j < item.children.length; j += 1) {
                            const ch = item.children[j];
                            const pid = ch?.identifier || ch?.prompt?.identifier || ch?.orderEntry?.identifier;
                            if (pid && !promptToGroup.has(pid)) {
                                promptToGroup.set(pid, gid);
                                gObj.promptIds.push(pid);
                            }
                        }
                    }
                }
            }

            const listRoot = document.getElementById('completion_prompt_manager_list');
            if (listRoot) {
                const domGroups = listRoot.querySelectorAll('li.bai-bai-preset-group');
                for (let i = 0; i < domGroups.length; i += 1) {
                    const li = domGroups[i];
                    const gid = li.getAttribute('data-preset-group-id');
                    if (!gid) {
                        continue;
                    }
                    const domEn = !li.classList.contains('bai-bai-preset-group-powered-off');
                    const titleEl = li.querySelector('.bai-bai-preset-group-title-content strong');
                    const domName = titleEl ? (titleEl.textContent || '').trim() : '';
                    if (!groupsById.has(gid)) {
                        groupsById.set(gid, {
                            id: gid,
                            name: domName || '未命名分组',
                            enabled: domEn,
                            order: i,
                            promptIds: [],
                        });
                    } else {
                        const gObj = groupsById.get(gid);
                        gObj.enabled = domEn;
                        if (domName) {
                            gObj.name = domName;
                        }
                    }
                    const gObj = groupsById.get(gid);
                    if (gObj.promptIds.length === 0) {
                        const childRows = li.querySelectorAll('li[data-pm-identifier]');
                        for (let j = 0; j < childRows.length; j += 1) {
                            const pid = childRows[j].getAttribute('data-pm-identifier');
                            if (pid && !promptToGroup.has(pid)) {
                                promptToGroup.set(pid, gid);
                                gObj.promptIds.push(pid);
                            }
                        }
                    }
                }
            }
        }
    } catch {
        // ignore snapshot errors
    }

    const groups = Array.from(groupsById.values()).sort((a, b) => a.order - b.order);
    const poweredOffPromptIds = new Set();
    const groupStatesMap = {};
    const groupNamesMap = {};
    let enabledGroupCount = 0;

    for (let i = 0; i < groups.length; i += 1) {
        const g = groups[i];
        groupStatesMap[g.id] = g.enabled;
        groupNamesMap[g.id] = g.name;
        if (g.enabled) {
            enabledGroupCount += 1;
        } else {
            for (let j = 0; j < g.promptIds.length; j += 1) {
                poweredOffPromptIds.add(g.promptIds[j]);
            }
        }
    }

    return {
        hasGroups: groups.length > 0,
        groups,
        groupsById,
        promptToGroup,
        poweredOffPromptIds,
        groupStatesMap,
        groupNamesMap,
        totalGroups: groups.length,
        enabledGroups: enabledGroupCount,
    };
}

// ==================== 同源有效总 Token 计算与展示同步 ====================
function computeExactBaiBaiTokenStats(presetName) {
    try {
        const pName = presetName || getLoadedPresetName();
        if (!pName) {
            return { total: 0, complete: false };
        }

        const isCurrent = pName === getLoadedPresetName();
        if (isCurrent) {
            const directTotal = calculatePresetEffectivePromptTokenTotal();
            if (typeof directTotal === 'number' && Number.isFinite(directTotal)) {
                return { total: Math.max(0, Math.round(directTotal)), complete: true };
            }
        }

        const pm = getPromptManagerInstance();
        const presetData = getActivePresetData(pName);
        if (!presetData) {
            return { total: 0, complete: false };
        }

        const counts = pm?.tokenHandler?.getCounts?.() || null;
        const listRoot = document.getElementById('completion_prompt_manager_list');
        const prompts = Array.isArray(pm?.serviceSettings?.prompts) && isCurrent
            ? pm.serviceSettings.prompts
            : Array.isArray(presetData.prompts)
                ? presetData.prompts
                : [];

        const promptById = new Map();
        for (let i = 0; i < prompts.length; i += 1) {
            const p = prompts[i];
            if (p && p.identifier) {
                promptById.set(p.identifier, p);
            }
        }

        const promptOrder = (isCurrent
            && typeof pm?.getPromptOrderForCharacter === 'function'
            && pm.activeCharacter
            && pm.getPromptOrderForCharacter(pm.activeCharacter))
            || getOrderedPromptEntries(presetData);

        const poweredOffIds = getBaiBaiGroupSnapshot(pName).poweredOffPromptIds;
        const hasGroupGateFn = isCurrent && typeof pm?.isPromptDisabledForActiveCharacter === 'function';

        let total = 0;
        let includedCount = 0;
        let missingAnyCount = false;

        for (let i = 0; i < promptOrder.length; i += 1) {
            const entry = promptOrder[i];
            const id = entry?.identifier;
            if (!id || entry.enabled === false || MARKER_PROMPT_IDS.has(id)) {
                continue;
            }
            const prompt = promptById.get(id);
            if (!prompt) {
                continue;
            }
            if (poweredOffIds.has(id)) {
                continue;
            }
            if (hasGroupGateFn) {
                try {
                    if (pm.isPromptDisabledForActiveCharacter(id)) {
                        continue;
                    }
                } catch {
                    // ignore gate error
                }
            }

            includedCount += 1;
            const cacheKey = `${pName}:${id}`;
            const rawCount = counts ? counts[id] : undefined;
            if (rawCount !== null && rawCount !== undefined && Number.isFinite(Number(rawCount)) && Number(rawCount) >= 0) {
                const rounded = Math.max(0, Math.round(Number(rawCount)));
                exactTokenCache.set(cacheKey, rounded);
                total += rounded;
            } else if (exactTokenCache.has(cacheKey)) {
                total += exactTokenCache.get(cacheKey);
                if (rawCount === null || rawCount === undefined) {
                    missingAnyCount = true;
                }
            } else {
                let domFound = false;
                if (listRoot && isCurrent) {
                    const cell = listRoot.querySelector(
                        `li.completion_prompt_manager_prompt[data-pm-identifier="${CSS.escape(id)}"] .prompt_manager_prompt_tokens`,
                    );
                    const txt = (cell?.getAttribute('data-pm-tokens') || cell?.textContent || '').trim();
                    const num = parseInt(txt, 10);
                    if (Number.isFinite(num) && num >= 0) {
                        exactTokenCache.set(cacheKey, num);
                        total += num;
                        domFound = true;
                    }
                }
                if (!domFound) {
                    const contentStr = typeof prompt.content === 'string' ? prompt.content.trim() : '';
                    if (!contentStr || prompt.marker === true) {
                        total += 0;
                    } else {
                        missingAnyCount = true;
                    }
                }
            }
        }

        const headerEl = document.querySelector('#completion_prompt_manager_list span.bai-bai-preset-effective-token-header');
        const headerText = (headerEl?.textContent || '').trim();
        const headerMatch = headerText.match(/预设总Token:\s*(\d+)/);

        if (includedCount === 0) {
            return { total: 0, complete: true };
        }
        if (!missingAnyCount) {
            return { total: Math.round(total), complete: true };
        }
        if (headerMatch) {
            return { total: parseInt(headerMatch[1], 10), complete: true };
        }
        return { total: Math.round(total), complete: false };
    } catch {
        return { total: 0, complete: false };
    }
}

function syncPresetEffectiveTokenDisplays(allowAutoTriggerTryGenerate) {
    if (!active) {
        return;
    }
    try {
        const presetName = getLoadedPresetName();
        if (!presetName) {
            return;
        }
        const stats = computeExactBaiBaiTokenStats(presetName);
        const headerEl = document.querySelector('#completion_prompt_manager_list span.bai-bai-preset-effective-token-header');
        const headerIsPending = Boolean(headerEl && (headerEl.textContent || '').includes('计算中'));

        if (stats.complete) {
            updatePresetEffectiveTokenHeaderDisplay(stats.total);
            $('.es-current-token-val').text(String(stats.total));
        } else {
            $('.es-current-token-val').text(stats.total > 0 ? String(stats.total) : '计算中...');
        }

        const vueMgr = getPresetVuePromptListManagerState();
        if (allowAutoTriggerTryGenerate && !vueMgr?.tokenRefreshTimer && (!stats.complete || headerIsPending)) {
            scheduleAutoTryGenerateRefresh();
        }
    } catch {
        // ignore token display errors
    }
}

function scheduleAutoTryGenerateRefresh() {
    if (!active) {
        return;
    }
    if (tokenAutoRefreshTimer) {
        clearTimeout(tokenAutoRefreshTimer);
    }
    tokenAutoRefreshTimer = setTimeout(async () => {
        tokenAutoRefreshTimer = null;
        if (!active || tryGenerateInFlight) {
            return;
        }
        const vueMgr = getPresetVuePromptListManagerState();
        if (vueMgr?.tokenRefreshTimer) {
            return;
        }
        try {
            const pm = getPromptManagerInstance();
            if (!pm || typeof pm.tryGenerate !== 'function') {
                return;
            }
            const presetName = getLoadedPresetName();
            const beforeStats = computeExactBaiBaiTokenStats(presetName);
            const headerEl = document.querySelector('#completion_prompt_manager_list span.bai-bai-preset-effective-token-header');
            const headerIsPending = headerEl && (headerEl.textContent || '').includes('计算中');
            if (beforeStats.complete && !headerIsPending) {
                syncPresetEffectiveTokenDisplays(false);
                return;
            }
            tryGenerateInFlight = true;
            await pm.tryGenerate();
        } catch {
            // ignore tryGenerate errors
        } finally {
            tryGenerateInFlight = false;
            syncPresetEffectiveTokenDisplays(false);
        }
    }, 180);
}

function updateLiveSummaryDomInPlace(allowAutoTriggerTryGenerate) {
    if (!active) {
        return;
    }
    try {
        const presetName = getLoadedPresetName();
        if (!presetName) {
            return;
        }
        const groupSnap = getBaiBaiGroupSnapshot(presetName);
        const current = getCurrentEntryStates(presetName);
        const curStats = computeEffectiveEntryStats({
            statesMap: current,
            groupSnapshot: groupSnap,
        });

        $('.es-current-total-count').text(String(curStats.totalEntries));
        $('.es-current-enabled-count').text(String(curStats.effectiveEnabled));

        const groupSummaryText = groupSnap.hasGroups
            ? ` · 分组 ${groupSnap.enabledGroups}/${groupSnap.totalGroups} 开启${curStats.blockedByGroupCount > 0 ? ` (断电屏蔽 ${curStats.blockedByGroupCount} 个)` : ''}`
            : '';
        $('.es-current-group-summary').text(groupSummaryText);

        syncPresetEffectiveTokenDisplays(allowAutoTriggerTryGenerate !== false);
    } catch {
        // ignore live summary errors
    }
}

// ==================== 双来源 API 读取与切换（API配置管理器 + 智能轮询） ====================
function getAcmList() {
    try {
        const ctx = getSTContext();
        const acm = ctx?.extensionSettings?.[ACM_MODULE_NAME]
            || extension_settings?.[ACM_MODULE_NAME]
            || globalThis.extension_settings?.[ACM_MODULE_NAME];
        if (!acm || !Array.isArray(acm.configs)) {
            return [];
        }
        const res = [];
        for (let i = 0; i < acm.configs.length; i += 1) {
            const c = acm.configs[i];
            if (!c || typeof c !== 'object' || !c.name) {
                continue;
            }
            const source = c.source === 'makersuite' ? 'makersuite' : 'custom';
            res.push({
                provider: 'acm',
                index: i,
                id: c.name,
                name: c.name,
                group: c.group || '',
                source,
                sourceLabel: source === 'makersuite' ? 'Google AI Studio' : 'Custom (OpenAI兼容)',
                model: c.model || '',
                customUrl: (typeof c.customUrl === 'string' ? c.customUrl : c.url) || '',
                reverseProxy: c.reverseProxy || '',
                rawConfig: c,
            });
        }
        return res;
    } catch {
        return [];
    }
}

function getLatestRouterStateObj() {
    const candidates = [];
    const pushCandidate = (obj, verNum) => {
        if (!obj || typeof obj !== 'object' || !Array.isArray(obj.savedApis)) {
            return;
        }
        candidates.push({
            state: obj,
            updatedAtMs: Number(obj.updatedAtMs) || 0,
            verNum: Number(verNum) || 0,
            count: obj.savedApis.length,
        });
    };

    try {
        const ctx = getSTContext();
        const extObj = ctx?.extensionSettings?.[ROUTER_EXT_KEY]
            || extension_settings?.[ROUTER_EXT_KEY]
            || globalThis.extension_settings?.[ROUTER_EXT_KEY];
        if (extObj) {
            pushCandidate(extObj, 999);
        }
    } catch {
        // ignore
    }

    try {
        if (typeof globalThis.getVariables === 'function') {
            const gVars = globalThis.getVariables({ type: 'global' });
            if (gVars && gVars[ROUTER_EXT_KEY]) {
                pushCandidate(gVars[ROUTER_EXT_KEY], 999);
            }
        }
    } catch {
        // ignore
    }

    try {
        const ls = globalThis.localStorage;
        if (ls) {
            for (let i = 0; i < ls.length; i += 1) {
                const k = ls.key(i);
                if (!k) {
                    continue;
                }
                const m = k.match(/^ST_PRESET_API_ROUTER_STATE_V(\d+)$/);
                if (!m) {
                    continue;
                }
                try {
                    const parsed = JSON.parse(ls.getItem(k));
                    pushCandidate(parsed, parseInt(m[1], 10));
                } catch {
                    // ignore invalid JSON
                }
            }
        }
    } catch {
        // ignore storage access errors
    }

    if (candidates.length === 0) {
        return null;
    }

    candidates.sort((a, b) => {
        const aHas = a.count > 0 ? 1 : 0;
        const bHas = b.count > 0 ? 1 : 0;
        if (aHas !== bHas) {
            return bHas - aHas;
        }
        if (a.updatedAtMs !== b.updatedAtMs) {
            return b.updatedAtMs - a.updatedAtMs;
        }
        if (a.verNum !== b.verNum) {
            return b.verNum - a.verNum;
        }
        return b.count - a.count;
    });

    return candidates[0].state;
}

function getRouterList() {
    try {
        const parsed = getLatestRouterStateObj();
        if (!parsed || !Array.isArray(parsed.savedApis)) {
            return [];
        }
        return parsed.savedApis
            .filter(a => a && (a.id || a.name))
            .map(a => ({
                provider: 'router',
                id: a.id || a.name,
                name: a.name || a.id,
                group: a.providerGroup || '',
                source: a.source || 'custom',
                sourceLabel: a.sourceLabel || a.source || 'Custom',
                model: a.model || '',
                customUrl: a.customUrl || '',
                vertexRegion: a.vertexRegion || '',
                rawConfig: a,
            }));
    } catch {
        return [];
    }
}

function getSavedApisByProvider(prov) {
    return normalizeApiProvider(prov || getApiProvider()) === 'router' ? getRouterList() : getAcmList();
}

function findSavedApi(apiId, apiName, preferredProvider) {
    if (!apiId && !apiName) {
        return null;
    }
    const primaryProv = normalizeApiProvider(preferredProvider || getApiProvider());
    const secondaryProv = primaryProv === 'acm' ? 'router' : 'acm';

    const matchInList = list => {
        if (!list.length) {
            return null;
        }
        if (apiId) {
            const byId = list.find(a => a.id === apiId);
            if (byId) {
                return byId;
            }
        }
        if (apiName) {
            const trimmed = String(apiName).trim();
            const byName = list.find(a => a.name === apiName || String(a.name).trim() === trimmed);
            if (byName) {
                return byName;
            }
        }
        return null;
    };

    return matchInList(getSavedApisByProvider(primaryProv)) || matchInList(getSavedApisByProvider(secondaryProv));
}

function setModelOnDomAndSettings(source, modelName, targetOaiSettings, ctx) {
    if (!modelName) {
        return;
    }
    const meta = OAI_SOURCE_META[source];
    if (meta && targetOaiSettings) {
        targetOaiSettings[meta[1]] = modelName;
    }
    if (source === 'custom') {
        $('#custom_model_id').val(modelName).trigger('input').trigger('change');
    }
    const selector = meta ? meta[0] : null;
    const $sel = selector ? $(selector) : null;
    if ($sel && $sel.length) {
        const hasOption = Array.from($sel[0].options || []).some(opt => opt.value === modelName);
        if (!hasOption && $sel.is('select')) {
            $sel.append(`<option value="${escapeHtml(modelName)}">${escapeHtml(modelName)}</option>`);
        }
        if ($sel.val() !== modelName) {
            $sel.val(modelName).trigger('change');
        }
    }
    if (ctx?.saveSettingsDebounced) {
        ctx.saveSettingsDebounced();
    } else {
        saveSettingsDebounced();
    }
}

async function applyAcmItem(apiItem) {
    const $applyBtn = $(`#api-config-list .api-config-apply[data-index="${Number(apiItem.index)}"]`);
    if ($applyBtn.length) {
        $applyBtn.first().trigger('click');
        return true;
    }

    const cfg = apiItem.rawConfig || apiItem;
    const ctx = getSTContext();
    const targetOai = ctx?.chatCompletionSettings || oai_settings;
    const source = cfg.source === 'makersuite' ? 'makersuite' : 'custom';

    $('#chat_completion_source').val(source).trigger('change');
    if (targetOai) {
        targetOai.chat_completion_source = source;
    }

    if (source === 'custom') {
        const customUrl = (typeof cfg.customUrl === 'string' ? cfg.customUrl : cfg.url) || '';
        $('#custom_api_url_text').val(customUrl).trigger('input');
        if (targetOai) {
            targetOai.custom_url = customUrl;
        }
    } else {
        if (cfg.reverseProxy !== undefined) {
            $('#openai_reverse_proxy').val(cfg.reverseProxy ?? '').trigger('input');
            if (targetOai) {
                targetOai.reverse_proxy = cfg.reverseProxy ?? '';
            }
        }
        if (cfg.proxyPassword !== undefined) {
            $('#openai_proxy_password').val(cfg.proxyPassword ?? '').trigger('input');
            if (targetOai) {
                targetOai.proxy_password = cfg.proxyPassword ?? '';
            }
        }
    }

    if (cfg.key) {
        try {
            const secMod = await loadSecretsModule();
            if (secMod) {
                const secretKey = OAI_SOURCE_META[source][2];
                if (!secMod.secret_state || Object.keys(secMod.secret_state).length === 0) {
                    await secMod.readSecretState?.();
                }
                const knownId = (cfg.secretIds && typeof cfg.secretIds === 'object' && cfg.secretIds[secretKey])
                    || (source === 'custom' ? cfg.secretId : null);
                const secretsList = Array.isArray(secMod.secret_state?.[secretKey]) ? secMod.secret_state[secretKey] : [];
                const hasKnown = knownId && secretsList.some(s => s && s.id === knownId);
                if (hasKnown && typeof secMod.rotateSecret === 'function') {
                    await secMod.rotateSecret(secretKey, knownId);
                } else if (typeof secMod.writeSecret === 'function') {
                    const newId = await secMod.writeSecret(secretKey, cfg.key, `ACM: ${cfg.name || source}`);
                    if (newId) {
                        if (!cfg.secretIds || typeof cfg.secretIds !== 'object') {
                            cfg.secretIds = {};
                        }
                        cfg.secretIds[secretKey] = newId;
                    }
                }
            }
        } catch {
            // ignore secret rotation errors
        }
    }

    if (cfg.model) {
        setModelOnDomAndSettings(source, cfg.model, targetOai, ctx);
    }
    saveSettingsDebounced();

    const $connBtn = $('#api_button_openai');
    if ($connBtn.length) {
        $connBtn.trigger('click');
    }

    if (cfg.model) {
        let attempts = 0;
        const selector = OAI_SOURCE_META[source][0];
        const checkConn = () => {
            if (!active) {
                return;
            }
            attempts += 1;
            if ($(selector).find('option').length > 1 || attempts >= 15) {
                setModelOnDomAndSettings(source, cfg.model, targetOai, ctx);
            } else {
                setTimeout(checkConn, 500);
            }
        };
        setTimeout(checkConn, 800);
    }
    notify('success', `已切换 API配置管理器 方案: ${apiItem.name}`);
    return true;
}

async function applyRouterItem(apiItem) {
    const apiCfg = apiItem.rawConfig || apiItem;
    const safeIdAttr = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(String(apiCfg.id || ''))
        : String(apiCfg.id || '').replace(/"/g, '\\"');
    const $routerBtn = $(`#st-pr-floating-panel [data-action="switch-saved-api-now"][data-api-id="${safeIdAttr}"]`);
    if ($routerBtn.length && !$routerBtn.prop('disabled')) {
        $routerBtn.first().trigger('click');
        return true;
    }

    const ctx = getSTContext();
    const targetOai = ctx?.chatCompletionSettings || oai_settings;
    const source = apiCfg.source || 'custom';

    const sourceEl = document.querySelector('#chat_completion_source');
    if (sourceEl && sourceEl.value !== source) {
        sourceEl.value = source;
        if (targetOai) {
            targetOai.chat_completion_source = source;
        }
        $('#chat_completion_source').trigger('change');
        await new Promise(resolve => setTimeout(resolve, 80));
    } else if (targetOai) {
        targetOai.chat_completion_source = source;
    }

    if (source) {
        try {
            const secMod = await loadSecretsModule();
            if (secMod) {
                if (!secMod.secret_state || Object.keys(secMod.secret_state).length === 0) {
                    await secMod.readSecretState?.();
                }
                const matched = smartMatchRouterSecret(apiCfg, secMod.secret_state);
                const meta = OAI_SOURCE_META[source];
                const secretKey = matched
                    ? matched.secretKey
                    : source === 'vertexai' && apiCfg.vertexAuthMode === 'full'
                        ? 'vertexai_service_account_json'
                        : (meta ? meta[2] : `api_key_${source}`);
                const targetId = matched?.item?.id || apiCfg.secretId;

                if (targetId && typeof secMod.rotateSecret === 'function') {
                    await secMod.rotateSecret(secretKey, targetId);
                    await secMod.readSecretState?.();
                    await secMod.updateSecretDisplay?.();
                    const matchedObj = matched?.item;
                    if (source === 'custom' && matchedObj) {
                        const keyInput = document.querySelector('#api_key_custom');
                        if (keyInput) {
                            keyInput.placeholder = matchedObj.label
                                ? `🔑 ${matchedObj.label}${matchedObj.value ? ` (${matchedObj.value})` : ''}`
                                : String(matchedObj.value || '✓ Key 已激活');
                        }
                    }
                }
            }
        } catch {
            // ignore secret rotation errors
        }
    }

    if (source === 'custom' && typeof apiCfg.customUrl === 'string') {
        $('#custom_api_url_text').val(apiCfg.customUrl).trigger('input').trigger('change');
        if (targetOai) {
            targetOai.custom_url = apiCfg.customUrl;
        }
    } else if (source === 'vertexai') {
        if (apiCfg.vertexAuthMode) {
            $('#vertexai_auth_mode').val(apiCfg.vertexAuthMode).trigger('change');
            if (targetOai) {
                targetOai.vertexai_auth_mode = apiCfg.vertexAuthMode;
            }
        }
        if (apiCfg.vertexRegion) {
            $('#vertexai_region').val(apiCfg.vertexRegion).trigger('input').trigger('change');
            if (targetOai) {
                targetOai.vertexai_region = apiCfg.vertexRegion;
            }
        }
        if (typeof apiCfg.vertexProjectId === 'string') {
            $('#vertexai_express_project_id, #vertexai_project_id')
                .val(apiCfg.vertexProjectId)
                .trigger('input')
                .trigger('change');
            if (targetOai) {
                targetOai.vertexai_express_project_id = apiCfg.vertexProjectId;
                targetOai.vertexai_project_id = apiCfg.vertexProjectId;
            }
        }
    }

    if (apiCfg.model) {
        setModelOnDomAndSettings(source, apiCfg.model, targetOai, ctx);
    }
    saveSettingsDebounced();
    notify('success', `已切换 智能轮询 方案: ${apiItem.name}`);
    return true;
}

async function applyBoundApiItem(apiItem) {
    if (!apiItem) {
        return false;
    }
    return apiItem.provider === 'router' ? applyRouterItem(apiItem) : applyAcmItem(apiItem);
}

// ==================== 主题自适应莫兰迪柔和配色与独立弹窗实色托底 ====================
function parseRgbString(str) {
    if (!str) {
        return null;
    }
    const m = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/i);
    return m
        ? { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] !== undefined ? Number(m[4]) : 1 }
        : null;
}

function syncThemeAndBackdropPalette() {
    try {
        let sampleBg = null;
        let sampleColor = null;
        const selectors = ['#openai_api-presets', '#left-nav-panel', '#right-nav-panel', '.drawer-content', 'body'];
        for (let i = 0; i < selectors.length; i += 1) {
            const el = document.querySelector(selectors[i]);
            if (!el) {
                continue;
            }
            const cs = globalThis.getComputedStyle(el);
            if (!sampleColor && cs.color && cs.color !== 'rgba(0, 0, 0, 0)') {
                sampleColor = cs.color;
            }
            const parsed = parseRgbString(cs.backgroundColor);
            if (parsed && parsed.a > 0.05) {
                sampleBg = parsed;
                break;
            }
        }

        const textRgb = parseRgbString(sampleColor);
        const isLight = textRgb
            ? (0.299 * textRgb.r + 0.587 * textRgb.g + 0.114 * textRgb.b) / 255 < 0.52
            : sampleBg
                ? (0.299 * sampleBg.r + 0.587 * sampleBg.g + 0.114 * sampleBg.b) / 255 > 0.55
                : false;

        const diffCloseColor = isLight ? '#a65864' : '#cf8690';
        const diffOpenColor = isLight ? '#4b7a67' : '#7eb099';
        const diffUnrecColor = isLight ? '#8f6b47' : '#c4a274';
        const diffUnrecBg = isLight ? 'rgba(143, 107, 71, 0.12)' : 'rgba(196, 162, 116, 0.15)';

        const applyVars = el => {
            if (!el) {
                return;
            }
            el.style.setProperty('--es-diff-close', diffCloseColor);
            el.style.setProperty('--es-diff-open', diffOpenColor);
            el.style.setProperty('--es-diff-unrec', diffUnrecColor);
            el.style.setProperty('--es-diff-unrec-bg', diffUnrecBg);
        };

        applyVars(document.getElementById('st-native-entry-states-panel'));

        const box = document.querySelector('#st-entry-states-floating-modal .es-modal-box');
        if (box) {
            applyVars(box);
            let solidBg;
            if (sampleBg) {
                const base = isLight ? 248 : 28;
                solidBg = `rgba(${Math.round(sampleBg.r * 0.35 + base * 0.65)},${Math.round(sampleBg.g * 0.35 + base * 0.65)},${Math.round(sampleBg.b * 0.35 + base * 0.65)},0.97)`;
            } else {
                solidBg = isLight ? 'rgba(246, 245, 248, 0.97)' : 'rgba(28, 28, 34, 0.97)';
            }
            box.style.setProperty('--es-modal-solid-bg', solidBg);
            box.style.setProperty('--es-modal-card-bg', isLight ? 'rgba(0,0,0,0.055)' : 'rgba(255,255,255,0.06)');
            box.style.setProperty('--es-modal-text', sampleColor || (isLight ? '#222222' : '#eaeaea'));
            box.style.setProperty('--es-modal-border', isLight ? 'rgba(0,0,0,0.14)' : 'rgba(255,255,255,0.16)');
        }
    } catch {
        // ignore palette calculation errors
    }
}

// ==================== 零重绘原位过滤（全显示 / 只看开启 / 只看关闭） ====================
function isPromptRowEnabled(rowEl, currentStates) {
    if (!rowEl || rowEl.nodeType !== 1) {
        return null;
    }
    const cl = rowEl.classList;
    if (
        cl.contains('bai-bai-preset-group')
        || cl.contains('completion_prompt_manager_list_header')
        || cl.contains('completion_prompt_manager_list_head')
        || cl.contains('completion_prompt_manager_list_separator')
    ) {
        return null;
    }

    const parentGroup = rowEl.closest('.bai-bai-preset-group');
    if (parentGroup && parentGroup.classList.contains('bai-bai-preset-group-powered-off')) {
        return false;
    }
    if (cl.contains('completion_prompt_manager_prompt_disabled') || cl.contains('prompt_manager_prompt_disabled')) {
        return false;
    }

    const toggle = rowEl.querySelector('.prompt-manager-toggle-action, .prompt_manager_prompt_toggle, .fa-toggle-on, .fa-toggle-off');
    if (toggle) {
        if (toggle.classList.contains('fa-toggle-off') || toggle.classList.contains('disabled')) {
            return false;
        }
        if (toggle.classList.contains('fa-toggle-on')) {
            return true;
        }
    }

    const id = rowEl.getAttribute('data-pm-identifier') || rowEl.getAttribute('data-identifier');
    if (id && currentStates && Object.prototype.hasOwnProperty.call(currentStates, id)) {
        return Boolean(currentStates[id]);
    }
    return null;
}

function shouldHideBaiBaiGroup(groupEl, mode, currentStates, groupSnapOpt) {
    if (!groupEl || mode === 'all') {
        return false;
    }
    const isPoweredOff = groupEl.classList.contains('bai-bai-preset-group-powered-off');
    if (mode === 'enabled' && isPoweredOff) {
        return true;
    }
    if (mode === 'disabled' && isPoweredOff) {
        return false;
    }

    const gid = groupEl.getAttribute('data-preset-group-id');
    const snap = groupSnapOpt || getBaiBaiGroupSnapshot(getLoadedPresetName());
    if (gid && snap.groupsById.has(gid)) {
        const gObj = snap.groupsById.get(gid);
        const pids = gObj.promptIds || [];
        if (pids.length > 0 && currentStates) {
            let en = 0;
            for (let i = 0; i < pids.length; i += 1) {
                if (currentStates[pids[i]]) {
                    en += 1;
                }
            }
            if (mode === 'enabled') {
                return en === 0;
            }
            if (mode === 'disabled') {
                return !isPoweredOff && en >= pids.length;
            }
        }
    }

    const countEl = groupEl.querySelector('.bai-bai-preset-group-count');
    if (countEl) {
        const m = (countEl.textContent || '').match(/\(\s*(\d+)\s*\/\s*(\d+)\s*\)/);
        if (m) {
            const en = Number(m[1]);
            const tot = Number(m[2]);
            if (tot === 0) {
                return true;
            }
            if (mode === 'enabled') {
                return en === 0;
            }
            if (mode === 'disabled') {
                return !isPoweredOff && en >= tot;
            }
        }
    }

    const childRows = groupEl.querySelectorAll('li[data-pm-identifier], li.completion_prompt_manager_prompt');
    if (childRows.length > 0) {
        for (let i = 0; i < childRows.length; i += 1) {
            const en = isPromptRowEnabled(childRows[i], currentStates);
            if (en !== null && ((mode === 'enabled' && en) || (mode === 'disabled' && !en))) {
                return false;
            }
        }
        return true;
    }
    return false;
}

function clearPromptManagerFilterDom() {
    if (document.body) {
        document.body.removeAttribute('data-es-pm-filter');
    }
    const listRoot = document.getElementById('completion_prompt_manager_list');
    if (listRoot) {
        const hiddenNodes = listRoot.querySelectorAll('[data-es-filter-hide]');
        for (let i = 0; i < hiddenNodes.length; i += 1) {
            hiddenNodes[i].removeAttribute('data-es-filter-hide');
        }
    }
}

function applyPromptManagerFilterMode(mode) {
    const nextMode = normalizeFilterMode(mode);
    setFilterMode(nextMode);

    if (!active) {
        clearPromptManagerFilterDom();
        return;
    }

    if (document.body) {
        if (nextMode === 'all') {
            document.body.removeAttribute('data-es-pm-filter');
        } else {
            document.body.setAttribute('data-es-pm-filter', nextMode);
        }
    }
    $('.es-filter-cycle-btn').text(getFilterLabel(nextMode));

    try {
        const listRoot = document.getElementById('completion_prompt_manager_list');
        if (!listRoot) {
            return;
        }

        if (nextMode === 'all') {
            const hiddenNodes = listRoot.querySelectorAll('[data-es-filter-hide]');
            for (let i = 0; i < hiddenNodes.length; i += 1) {
                hiddenNodes[i].removeAttribute('data-es-filter-hide');
            }
            return;
        }

        const presetName = getLoadedPresetName();
        const currentStates = presetName ? getCurrentEntryStates(presetName) : {};
        const groupSnap = presetName ? getBaiBaiGroupSnapshot(presetName) : null;

        const rows = listRoot.querySelectorAll('li[data-pm-identifier], li.completion_prompt_manager_prompt');
        for (let i = 0; i < rows.length; i += 1) {
            const row = rows[i];
            if (row.classList.contains('bai-bai-preset-group')) {
                continue;
            }
            const isEnabled = isPromptRowEnabled(row, currentStates);
            if (isEnabled === null) {
                continue;
            }
            const hide = (nextMode === 'enabled' && !isEnabled) || (nextMode === 'disabled' && isEnabled);
            if (hide) {
                row.setAttribute('data-es-filter-hide', '1');
            } else {
                row.removeAttribute('data-es-filter-hide');
            }
        }

        const groups = listRoot.querySelectorAll('li.bai-bai-preset-group');
        for (let i = 0; i < groups.length; i += 1) {
            const grp = groups[i];
            if (shouldHideBaiBaiGroup(grp, nextMode, currentStates, groupSnap)) {
                grp.setAttribute('data-es-filter-hide', '1');
            } else {
                grp.removeAttribute('data-es-filter-hide');
            }
        }
    } catch {
        // ignore filter DOM errors
    }
}

function cyclePromptManagerFilterMode() {
    const next = getNextFilterMode(getFilterMode());
    applyPromptManagerFilterMode(next);
    return next;
}

function ensureListObserver() {
    if (!active) {
        return;
    }
    const listRoot = document.getElementById('completion_prompt_manager_list');
    if (!listRoot || listRoot.__esObserved) {
        return;
    }
    listRoot.__esObserved = true;

    if (listMutationObserver) {
        try {
            listMutationObserver.disconnect();
        } catch {
            // ignore
        }
    }
    listMutationObserver = new MutationObserver(() => {
        if (!active || filterRafPending) {
            return;
        }
        filterRafPending = true;
        globalThis.requestAnimationFrame(() => {
            filterRafPending = false;
            if (!active) {
                return;
            }
            const curPreset = getLoadedPresetName();
            const curVer = curPreset ? (getPresetEntryStates(curPreset).currentVersion || '') : '';
            if (curPreset && (curPreset !== lastRenderedPresetName || curVer !== lastRenderedVersionId)) {
                lastRenderedPresetName = curPreset;
                lastRenderedVersionId = curVer;
                refreshAllVisiblePanels(false);
            } else {
                if (getFilterMode() !== 'all') {
                    applyPromptManagerFilterMode(getFilterMode());
                }
                updateLiveSummaryDomInPlace(false);
            }
        });
    });
    listMutationObserver.observe(listRoot, {
        childList: true,
        subtree: true,
    });
}

// ==================== 保护预设扩展字段 Hook ====================
function installSavePresetHook() {
    if (!active) {
        return;
    }
    try {
        const pm = getActivePresetManager();
        if (!pm || typeof pm.savePreset !== 'function' || pm.__esHooked) {
            return;
        }

        originalSavePreset = pm.savePreset.bind(pm);
        hookedPm = pm;
        pm.__esHooked = true;

        pm.savePreset = async function (name, presetSettings, options = {}) {
            try {
                const existing = pm.getCompletionPresetByName?.(name) || pm.getPresetSettings?.(name);
                const existingExt = existing?.extensions || {};
                let nextSettings = presetSettings || existing;
                if (nextSettings && typeof nextSettings === 'object') {
                    if (!nextSettings.extensions) {
                        nextSettings.extensions = {};
                    }
                    if (!Object.prototype.hasOwnProperty.call(nextSettings.extensions, 'entryStates') && existingExt.entryStates) {
                        nextSettings.extensions.entryStates = existingExt.entryStates;
                    }
                    if (!Object.prototype.hasOwnProperty.call(nextSettings.extensions, 'baibaiToolkit') && existingExt.baibaiToolkit) {
                        nextSettings.extensions.baibaiToolkit = existingExt.baibaiToolkit;
                    }
                }
                const res = await originalSavePreset(name, nextSettings, options);
                const presetObj = pm.getCompletionPresetByName?.(name);
                if (presetObj && nextSettings?.extensions) {
                    if (!presetObj.extensions) {
                        presetObj.extensions = {};
                    }
                    if (nextSettings.extensions.entryStates) {
                        presetObj.extensions.entryStates = nextSettings.extensions.entryStates;
                    }
                    if (nextSettings.extensions.baibaiToolkit) {
                        presetObj.extensions.baibaiToolkit = nextSettings.extensions.baibaiToolkit;
                    }
                }
                setTimeout(() => {
                    if (active) {
                        refreshAllVisiblePanels(false);
                    }
                }, 30);
                return res;
            } catch {
                return originalSavePreset(name, presetSettings, options);
            }
        };
    } catch {
        // ignore hook errors
    }
}

function uninstallSavePresetHook() {
    if (hookedPm && originalSavePreset) {
        try {
            hookedPm.savePreset = originalSavePreset;
            delete hookedPm.__esHooked;
        } catch {
            // ignore restore errors
        }
    }
    hookedPm = null;
    originalSavePreset = null;
}

// ==================== 世界书绑定读取与同步 ====================
function getCurrentWorldSelection() {
    try {
        const select = $('#world_info');
        if (!select.length) {
            return [];
        }
        const names = [];
        select.find('option:selected').each(function () {
            const text = $(this).text().trim();
            if (text && !names.includes(text)) {
                names.push(text);
            }
        });
        return sanitizeWorldBindings(names);
    } catch {
        return null;
    }
}

async function applyWorldBindings(worldNames) {
    const targets = sanitizeWorldBindings(worldNames);
    const select = $('#world_info');
    if (!select.length) {
        return { applied: [], missing: targets };
    }

    const availableMap = new Map();
    select.find('option').each(function () {
        const name = $(this).text().trim();
        if (name) {
            availableMap.set(name, $(this).val());
        }
    });

    const applied = [];
    const missing = [];
    const values = [];

    for (let i = 0; i < targets.length; i += 1) {
        const name = targets[i];
        if (availableMap.has(name)) {
            applied.push(name);
            values.push(availableMap.get(name));
        } else {
            missing.push(name);
        }
    }

    if (targets.length === 0 || (applied.length === 0 && missing.length === targets.length)) {
        select.val([]).trigger('change');
    } else if (applied.length > 0) {
        select.val(values).trigger('change');
    }
    return { applied, missing };
}

// ==================== 条目状态读写与业务操作 ====================
function getPresetObj(presetName) {
    const pm = getActivePresetManager();
    if (!pm) {
        return null;
    }
    const resolved = presetName === 'in_use' ? pm.getSelectedPresetName?.() || presetName : presetName;
    return pm.getCompletionPresetByName?.(resolved) || pm.getPresetSettings?.(resolved) || null;
}

function getPresetEntryStates(presetName) {
    try {
        const preset = getPresetObj(presetName);
        return normalizeEntryStatesConfig(preset?.extensions?.entryStates);
    } catch {
        return normalizeEntryStatesConfig({});
    }
}

async function savePresetEntryStates(presetName, states) {
    const normalized = normalizeEntryStatesConfig(states);
    const pm = getActivePresetManager();
    if (!pm) {
        throw new Error('无法获取 PresetManager');
    }

    const resolved = presetName === 'in_use' ? pm.getSelectedPresetName?.() || presetName : presetName;
    const presetObj = pm.getCompletionPresetByName?.(resolved);
    if (!presetObj) {
        throw new Error(`预设 "${resolved}" 不存在`);
    }

    if (typeof pm.writePresetExtensionField === 'function') {
        await pm.writePresetExtensionField({ name: resolved, path: 'entryStates', value: normalized });
        if (!presetObj.extensions) {
            presetObj.extensions = {};
        }
        presetObj.extensions.entryStates = normalized;
        return true;
    }

    if (!presetObj.extensions) {
        presetObj.extensions = {};
    }
    presetObj.extensions.entryStates = normalized;

    try {
        if (pm.getSelectedPresetName?.() === resolved) {
            const activeSettings = pm.getPresetList?.()?.settings;
            if (activeSettings && typeof activeSettings === 'object') {
                if (!activeSettings.extensions) {
                    activeSettings.extensions = {};
                }
                activeSettings.extensions.entryStates = normalized;
            }
        }
    } catch {
        // ignore active settings sync errors
    }

    await pm.savePreset(resolved, presetObj, { skipUpdate: true });
    return true;
}

function getActivePresetData(presetName) {
    if (!presetName) {
        return null;
    }
    const pm = getActivePresetManager();
    if (!pm) {
        return null;
    }
    const resolved = presetName === 'in_use' ? pm.getSelectedPresetName?.() || presetName : presetName;
    const byName = pm.getCompletionPresetByName?.(resolved) || pm.getPresetSettings?.(resolved) || null;
    if (pm.getSelectedPresetName?.() === resolved) {
        const activeSettings = pm.getPresetList?.()?.settings;
        if (activeSettings) {
            const activeKey = activeSettings.preset_settings_openai;
            const listObj = pm.getPresetList?.();
            const mappedVal = listObj?.preset_names && typeof listObj.preset_names === 'object' && !Array.isArray(listObj.preset_names)
                ? listObj.preset_names[resolved]
                : undefined;
            if (
                !activeKey
                || activeKey === resolved
                || (mappedVal !== undefined && String(activeKey) === String(mappedVal))
                || !byName
            ) {
                return activeSettings;
            }
        }
    }
    return byName;
}

function getCurrentEntryStates(presetName) {
    try {
        return extractStatesFromOrderedEntries(getOrderedPromptEntries(getActivePresetData(presetName)));
    } catch {
        return {};
    }
}

async function saveCurrentAsVersion(presetName, versionName) {
    const config = getPresetEntryStates(presetName);
    const groupSnap = getBaiBaiGroupSnapshot(presetName);
    const newVer = {
        id: uuidv4(),
        name: versionName.trim(),
        createdAt: new Date().toISOString(),
        states: getCurrentEntryStates(presetName),
    };
    if (groupSnap.hasGroups) {
        newVer.groupStates = groupSnap.groupStatesMap;
        newVer.groupNames = groupSnap.groupNamesMap;
    }
    if (getSaveWorldBindings()) {
        const wb = getCurrentWorldSelection();
        if (wb !== null) {
            newVer.worldBindings = wb;
        }
    }
    config.versions.push(newVer);
    config.currentVersion = newVer.id;
    await savePresetEntryStates(presetName, config);
    return newVer;
}

async function overwriteVersionWithCurrent(presetName, versionId) {
    const config = getPresetEntryStates(presetName);
    const ver = config.versions.find(v => v.id === versionId);
    if (!ver) {
        throw new Error('状态版本不存在');
    }
    const groupSnap = getBaiBaiGroupSnapshot(presetName);
    ver.states = getCurrentEntryStates(presetName);
    if (groupSnap.hasGroups) {
        ver.groupStates = groupSnap.groupStatesMap;
        ver.groupNames = groupSnap.groupNamesMap;
    }
    ver.createdAt = new Date().toISOString();
    if (getSaveWorldBindings()) {
        const wb = getCurrentWorldSelection();
        if (wb !== null) {
            ver.worldBindings = wb;
        }
    }
    config.currentVersion = ver.id;
    await savePresetEntryStates(presetName, config);
    return ver;
}

async function ignoreUnrecordedForVersion(presetName, versionId) {
    const config = getPresetEntryStates(presetName);
    const ver = config.versions.find(v => v.id === versionId);
    if (!ver) {
        throw new Error('状态版本不存在');
    }
    const orderedEntries = getOrderedPromptEntries(getActivePresetData(presetName));
    const { ignoredCount } = ignoreUnrecordedEntriesInVersion(ver, orderedEntries);
    if (ignoredCount > 0) {
        await savePresetEntryStates(presetName, config);
    }
    return ignoredCount;
}

async function setVersionApiBinding(presetName, versionId, apiObj) {
    const config = getPresetEntryStates(presetName);
    const ver = config.versions.find(v => v.id === versionId);
    if (!ver) {
        throw new Error('状态版本不存在');
    }
    if (apiObj && (apiObj.name || apiObj.id)) {
        ver.apiBindingId = apiObj.id || apiObj.name;
        ver.apiBindingName = apiObj.name || apiObj.id;
        ver.apiProvider = normalizeApiProvider(apiObj.provider || getApiProvider());
    } else {
        delete ver.apiBindingId;
        delete ver.apiBindingName;
        delete ver.apiProvider;
    }
    await savePresetEntryStates(presetName, config);
    return ver;
}

async function setPresetDefaultApiBinding(presetName, apiObj) {
    const config = getPresetEntryStates(presetName);
    if (apiObj && (apiObj.name || apiObj.id)) {
        config.defaultApiId = apiObj.id || apiObj.name;
        config.defaultApiName = apiObj.name || apiObj.id;
        config.defaultApiProvider = normalizeApiProvider(apiObj.provider || getApiProvider());
    } else {
        config.defaultApiId = null;
        config.defaultApiName = null;
        config.defaultApiProvider = null;
    }
    await savePresetEntryStates(presetName, config);
    return config;
}

async function setUseIndependentApi(presetName, enabled) {
    const config = getPresetEntryStates(presetName);
    config.useIndependentApi = Boolean(enabled);
    await savePresetEntryStates(presetName, config);
    return config;
}

async function applyPresetDefaultApi(presetName, silentIfUnbound) {
    const config = getPresetEntryStates(presetName);
    if (!config.defaultApiId && !config.defaultApiName) {
        if (!silentIfUnbound) {
            notify('info', '当前预设尚未绑定默认API方案，请先点击右侧 🔗 选择方案');
        }
        return false;
    }
    const targetApi = findSavedApi(config.defaultApiId, config.defaultApiName, config.defaultApiProvider);
    if (!targetApi) {
        if (!silentIfUnbound) {
            notify('warning', `未找到预设默认API方案: ${config.defaultApiName || config.defaultApiId}`);
        }
        return false;
    }
    return applyBoundApiItem(targetApi);
}

async function syncApiForConfigAndVersion(config, version) {
    if (!getSaveApiBindings()) {
        return false;
    }
    let targetApi = null;

    if (config.useIndependentApi !== false && version && (version.apiBindingName || version.apiBindingId)) {
        targetApi = findSavedApi(version.apiBindingId, version.apiBindingName, version.apiProvider);
        if (!targetApi) {
            notify('warning', `未找到状态关联的API方案: ${version.apiBindingName || version.apiBindingId}`);
        }
    } else if (config.defaultApiName || config.defaultApiId) {
        targetApi = findSavedApi(config.defaultApiId, config.defaultApiName, config.defaultApiProvider);
        if (!targetApi) {
            notify('warning', `未找到预设默认API方案: ${config.defaultApiName || config.defaultApiId}`);
        }
    }

    return targetApi ? applyBoundApiItem(targetApi) : false;
}

function applyBaiBaiGroupStatesToPreset(presetName, presetData, targetGroupStates) {
    if (!targetGroupStates || typeof targetGroupStates !== 'object') {
        return false;
    }
    const targetIds = Object.keys(targetGroupStates);
    if (targetIds.length === 0) {
        return false;
    }

    const pName = presetName || getLoadedPresetName();
    const isCurrent = Boolean(pName && pName === getLoadedPresetName());
    let anyChanged = false;

    try {
        const applyToGroupsArray = groupsArr => {
            if (!Array.isArray(groupsArr)) {
                return;
            }
            for (let i = 0; i < groupsArr.length; i += 1) {
                const g = groupsArr[i];
                if (!g || g.id === undefined || g.id === null) {
                    continue;
                }
                const gid = String(g.id);
                if (Object.prototype.hasOwnProperty.call(targetGroupStates, gid)) {
                    const nextEn = Boolean(targetGroupStates[gid]);
                    if ((g.enabled !== false) !== nextEn) {
                        anyChanged = true;
                    }
                    g.enabled = nextEn;
                }
            }
        };

        if (presetData?.extensions?.baibaiToolkit?.presetPromptGroups?.groups) {
            applyToGroupsArray(presetData.extensions.baibaiToolkit.presetPromptGroups.groups);
        }

        if (isCurrent) {
            if (extensionState.presetPromptGroupRuntimeState?.groups) {
                applyToGroupsArray(extensionState.presetPromptGroupRuntimeState.groups);
            }
            const pendingGroupSaves = getPendingPresetPromptGroupSaves();
            if (pendingGroupSaves instanceof Map) {
                pendingGroupSaves.delete(pName);
            }

            const vueMgr = getPresetVuePromptListManagerState();
            if (Array.isArray(vueMgr?.state?.items)) {
                for (let i = 0; i < vueMgr.state.items.length; i += 1) {
                    const item = vueMgr.state.items[i];
                    if (!item || item.type !== 'group' || !item.groupId) {
                        continue;
                    }
                    const gid = String(item.groupId);
                    if (Object.prototype.hasOwnProperty.call(targetGroupStates, gid)) {
                        const nextEn = Boolean(targetGroupStates[gid]);
                        if (item.enabled !== nextEn) {
                            anyChanged = true;
                        }
                        item.enabled = nextEn;
                        if (item.group && typeof item.group === 'object') {
                            item.group.enabled = nextEn;
                        }
                    }
                }
                vueMgr.lastSyncSignature = '';
            }

            const ctxOai = getSTContext()?.chatCompletionSettings || oai_settings;
            if (ctxOai?.extensions?.baibaiToolkit?.presetPromptGroups?.groups) {
                applyToGroupsArray(ctxOai.extensions.baibaiToolkit.presetPromptGroups.groups);
            }
            const oaiPm = getPromptManagerInstance();
            if (oaiPm?.serviceSettings?.extensions?.baibaiToolkit?.presetPromptGroups?.groups) {
                applyToGroupsArray(oaiPm.serviceSettings.extensions.baibaiToolkit.presetPromptGroups.groups);
            }

            if (!isPresetVuePromptListManagerActive()) {
                const listRoot = document.getElementById('completion_prompt_manager_list');
                if (listRoot) {
                    for (let i = 0; i < targetIds.length; i += 1) {
                        const gid = targetIds[i];
                        const nextEn = Boolean(targetGroupStates[gid]);
                        const grpLi = listRoot.querySelector(`li.bai-bai-preset-group[data-preset-group-id="${CSS.escape(gid)}"]`);
                        if (grpLi) {
                            grpLi.classList.toggle('bai-bai-preset-group-powered-off', !nextEn);
                            const toggleBtn = grpLi.querySelector('.bai-bai-preset-group-enable-toggle');
                            if (toggleBtn) {
                                toggleBtn.classList.toggle('fa-toggle-on', nextEn);
                                toggleBtn.classList.toggle('fa-toggle-off', !nextEn);
                                toggleBtn.setAttribute('title', nextEn ? '关闭分组供电' : '开启分组供电');
                            }
                        }
                    }
                }
            }
        }
    } catch {
        // ignore group sync errors
    }

    return anyChanged;
}

function syncBaiBaiVuePromptItemsWithStates(statesMap, oaiPm) {
    try {
        const vueMgr = getPresetVuePromptListManagerState();
        if (!vueMgr || !Array.isArray(vueMgr.state?.items)) {
            return false;
        }

        const syncPromptItem = item => {
            if (!item) {
                return;
            }
            const pid = item.id || item.identifier || item.prompt?.identifier || item.orderEntry?.identifier;
            if (!pid) {
                return;
            }
            const shouldEnable = Object.prototype.hasOwnProperty.call(statesMap, pid) ? Boolean(statesMap[pid]) : false;
            item.enabled = shouldEnable;
            if (oaiPm && typeof oaiPm.getPromptOrderEntry === 'function' && oaiPm.activeCharacter) {
                const liveEntry = oaiPm.getPromptOrderEntry(oaiPm.activeCharacter, pid);
                if (liveEntry) {
                    liveEntry.enabled = shouldEnable;
                    item.orderEntry = liveEntry;
                }
            }
            if (item.orderEntry && typeof item.orderEntry === 'object') {
                item.orderEntry.enabled = shouldEnable;
            }
        };

        for (let i = 0; i < vueMgr.state.items.length; i += 1) {
            const entry = vueMgr.state.items[i];
            if (!entry) {
                continue;
            }
            if (entry.type === 'prompt') {
                syncPromptItem(entry);
            } else if ((entry.type === 'group' || entry.type === 'favorites') && Array.isArray(entry.children)) {
                for (let j = 0; j < entry.children.length; j += 1) {
                    syncPromptItem(entry.children[j]);
                }
            }
        }
        vueMgr.lastSyncSignature = '';
        return isPresetVuePromptListManagerActive();
    } catch {
        return false;
    }
}

async function updatePromptManagerDomInPlace(statesMap) {
    try {
        const oaiPm = getPromptManagerInstance();
        const vueActive = syncBaiBaiVuePromptItemsWithStates(statesMap, oaiPm);

        if (vueActive && oaiPm && typeof oaiPm.renderPromptManagerListItems === 'function') {
            await oaiPm.renderPromptManagerListItems();
            syncPresetEffectiveTokenDisplays(true);
            return;
        }

        const list = $('#completion_prompt_manager_list');
        if (list.length) {
            list.find('li[data-pm-identifier], li.completion_prompt_manager_prompt').each(function () {
                const $row = $(this);
                if ($row.hasClass('bai-bai-preset-group')) {
                    return;
                }
                const id = $row.attr('data-pm-identifier') || $row.attr('data-identifier');
                if (!id) {
                    return;
                }
                const shouldEnable = Object.prototype.hasOwnProperty.call(statesMap, id) ? Boolean(statesMap[id]) : false;

                $row
                    .toggleClass('completion_prompt_manager_prompt_disabled', !shouldEnable)
                    .toggleClass('prompt_manager_prompt_disabled', !shouldEnable);

                const $toggle = $row.find('.prompt-manager-toggle-action, .prompt_manager_prompt_toggle');
                if ($toggle.length) {
                    $toggle
                        .toggleClass('fa-toggle-on', shouldEnable)
                        .toggleClass('fa-toggle-off', !shouldEnable)
                        .toggleClass('disabled', !shouldEnable);
                }
            });

            list.find('li.bai-bai-preset-group').each(function () {
                const $grp = $(this);
                const $children = $grp.find('li[data-pm-identifier]');
                if ($children.length > 0) {
                    let enCount = 0;
                    $children.each(function () {
                        const cid = $(this).attr('data-pm-identifier');
                        if (cid && statesMap[cid]) {
                            enCount += 1;
                        }
                    });
                    $grp.find('.bai-bai-preset-group-count').text(`(${enCount}/${$children.length})`);
                }
            });
        }

        if (oaiPm && typeof oaiPm.renderPromptManagerListItems === 'function') {
            await oaiPm.renderPromptManagerListItems();
        }
        syncPresetEffectiveTokenDisplays(true);
    } catch {
        // ignore DOM sync errors
    }
}

async function applyVersion(presetName, versionId) {
    const pm = getActivePresetManager();
    if (!pm) {
        throw new Error('无法获取 PresetManager');
    }

    const resolved = presetName === 'in_use' ? pm.getSelectedPresetName?.() || presetName : presetName;
    const config = getPresetEntryStates(resolved);
    const version = config.versions.find(v => v.id === versionId);
    if (!version) {
        throw new Error('状态版本不存在');
    }

    const presetData = pm.getCompletionPresetByName?.(resolved);
    if (!presetData) {
        throw new Error('预设不存在');
    }

    const pendingServiceSaves = getPendingPresetPromptServiceSaves();
    if (pendingServiceSaves instanceof Map) {
        pendingServiceSaves.delete(resolved);
    }
    const pendingGroupSaves = getPendingPresetPromptGroupSaves();
    if (pendingGroupSaves instanceof Map) {
        pendingGroupSaves.delete(resolved);
    }

    if (version.groupStates && typeof version.groupStates === 'object') {
        applyBaiBaiGroupStatesToPreset(resolved, presetData, version.groupStates);
    }

    if (!Array.isArray(presetData.prompt_order)) {
        presetData.prompt_order = [];
    }
    let charOrder = presetData.prompt_order.find(o => Number(o?.character_id) === DUMMY_CHAR_ID);
    if (!charOrder) {
        charOrder = { character_id: DUMMY_CHAR_ID, order: [] };
        presetData.prompt_order.push(charOrder);
    }
    for (let i = 0; i < presetData.prompt_order.length; i += 1) {
        const po = presetData.prompt_order[i];
        if (po && Array.isArray(po.order)) {
            applyStatesToOrderArray(po.order, version.states);
        }
    }
    await pm.savePreset(resolved, presetData, { skipUpdate: true });

    try {
        if (pm.getSelectedPresetName?.() === resolved) {
            const activeSettings = pm.getPresetList?.()?.settings;
            if (activeSettings) {
                if (!Array.isArray(activeSettings.prompt_order)) {
                    activeSettings.prompt_order = [];
                }
                let sOrder = activeSettings.prompt_order.find(o => Number(o?.character_id) === DUMMY_CHAR_ID);
                if (!sOrder) {
                    sOrder = { character_id: DUMMY_CHAR_ID, order: [] };
                    activeSettings.prompt_order.push(sOrder);
                }
                for (let i = 0; i < activeSettings.prompt_order.length; i += 1) {
                    const po = activeSettings.prompt_order[i];
                    if (po && Array.isArray(po.order)) {
                        applyStatesToOrderArray(po.order, version.states);
                    }
                }
            }

            const oaiPm = getPromptManagerInstance();
            if (oaiPm) {
                if (Array.isArray(oaiPm.serviceSettings?.prompt_order)) {
                    for (let i = 0; i < oaiPm.serviceSettings.prompt_order.length; i += 1) {
                        const po = oaiPm.serviceSettings.prompt_order[i];
                        if (po && Array.isArray(po.order)) {
                            applyStatesToOrderArray(po.order, version.states);
                        }
                    }
                }
                if (typeof oaiPm.getPromptOrderForCharacter === 'function' && oaiPm.activeCharacter) {
                    const activeOrder = oaiPm.getPromptOrderForCharacter(oaiPm.activeCharacter);
                    if (Array.isArray(activeOrder)) {
                        applyStatesToOrderArray(activeOrder, version.states);
                    }
                }
            }

            saveSettingsDebounced();
            await updatePromptManagerDomInPlace(version.states);
            if (getFilterMode() !== 'all') {
                applyPromptManagerFilterMode(getFilterMode());
            }
        }
    } catch {
        // ignore active settings sync errors
    }

    config.currentVersion = versionId;
    await savePresetEntryStates(resolved, config);

    if (getSaveWorldBindings() && Array.isArray(version.worldBindings)) {
        const { applied, missing } = await applyWorldBindings(version.worldBindings);
        if (missing.length) {
            notify('warning', `世界书未找到: ${missing.join('、')}`);
        }
        if (applied.length) {
            notify('success', `已同步世界书: ${applied.join('、')}`);
        } else if (version.worldBindings.length === 0) {
            notify('info', '世界书选择已清空');
        }
    }

    await syncApiForConfigAndVersion(config, version);
}

async function renameVersion(presetName, versionId, newName) {
    const config = getPresetEntryStates(presetName);
    const ver = config.versions.find(v => v.id === versionId);
    if (!ver) {
        throw new Error('版本不存在');
    }
    ver.name = newName.trim();
    await savePresetEntryStates(presetName, config);
}

async function deleteVersion(presetName, versionId) {
    const config = getPresetEntryStates(presetName);
    const idx = config.versions.findIndex(v => v.id === versionId);
    if (idx === -1) {
        throw new Error('版本不存在');
    }
    config.versions.splice(idx, 1);
    if (config.currentVersion === versionId) {
        config.currentVersion = null;
    }
    await savePresetEntryStates(presetName, config);
}

// ==================== 状态指纹与按需渲染 ====================
function computeFingerprint(presetName) {
    if (!presetName) {
        return 'no-preset';
    }
    const config = getPresetEntryStates(presetName);
    const groupSnap = getBaiBaiGroupSnapshot(presetName);
    const current = getCurrentEntryStates(presetName);
    const currentKeys = Object.keys(current);
    const curStats = computeEffectiveEntryStats({
        statesMap: current,
        groupSnapshot: groupSnap,
    });
    const total = curStats.totalEntries;
    const enabled = curStats.effectiveEnabled;
    const curGroupSig = groupSnap.groups
        .map(g => `${g.id}:${g.enabled ? 1 : 0}`)
        .join(',');

    const tokenStats = computeExactBaiBaiTokenStats(presetName);
    const provider = getApiProvider();
    const providerApis = getSavedApisByProvider(provider);
    const providerApisSig = providerApis.map(a => `${a.id}:${a.name}:${a.model}`).join(',');

    const verSig = config.versions
        .map(v => {
            const vStates = v.states || {};
            const vStats = computeEffectiveEntryStats({
                statesMap: vStates,
                groupSnapshot: groupSnap,
                versionGroupStates: v.groupStates,
            });
            let unrec = 0;
            for (let i = 0; i < total; i += 1) {
                if (!Object.prototype.hasOwnProperty.call(vStates, currentKeys[i])) {
                    unrec += 1;
                }
            }
            const vGroupSig = v.groupStates && typeof v.groupStates === 'object'
                ? Object.keys(v.groupStates)
                    .map(gid => `${gid}:${v.groupStates[gid] ? 1 : 0}`)
                    .join(',')
                : '';
            const wbSig = Array.isArray(v.worldBindings) && v.worldBindings.length ? v.worldBindings.join(',') : '';
            const apiSig = `${v.apiProvider || ''}:${v.apiBindingId || ''}:${v.apiBindingName || ''}`;
            return `${v.id}:${v.name}:${vStats.effectiveEnabled}/${vStats.totalEntries}/${unrec}:${vGroupSig}:${wbSig}:${apiSig}`;
        })
        .join('|');

    return [
        presetName,
        `${total}/${enabled}/${curStats.rawEnabled}/${tokenStats.total}/${tokenStats.complete}`,
        curGroupSig,
        getSaveWorldBindings(),
        getSaveApiBindings(),
        getAutoSwitchPresetApi(),
        provider,
        providerApisSig,
        getFilterMode(),
        config.currentVersion || '',
        `${config.defaultApiProvider || ''}:${config.defaultApiId || ''}:${config.defaultApiName || ''}`,
        config.useIndependentApi !== false,
        verSig,
    ].join('__');
}

function injectStyles() {
    if ($('#st-native-entry-states-styles').length) {
        return;
    }
    $('head').append(`
      <style id="st-native-entry-states-styles">
        #completion_prompt_manager_list [data-es-filter-hide="1"] { display: none !important; }
        body[data-es-pm-filter="enabled"] #completion_prompt_manager_list li.completion_prompt_manager_prompt_disabled,
        body[data-es-pm-filter="enabled"] #completion_prompt_manager_list li.prompt_manager_prompt_disabled,
        body[data-es-pm-filter="enabled"] #completion_prompt_manager_list li.bai-bai-preset-group.bai-bai-preset-group-powered-off { display: none !important; }
        body[data-es-pm-filter="disabled"] #completion_prompt_manager_list > li.completion_prompt_manager_prompt:not(.completion_prompt_manager_prompt_disabled):not(.prompt_manager_prompt_disabled),
        body[data-es-pm-filter="disabled"] #completion_prompt_manager_list li.bai-bai-preset-group:not(.bai-bai-preset-group-powered-off) li.completion_prompt_manager_prompt:not(.completion_prompt_manager_prompt_disabled):not(.prompt_manager_prompt_disabled) { display: none !important; }

        #st-native-entry-states-panel,
        .es-modal-box {
          --es-diff-close: #a65864;
          --es-diff-open: #4b7a67;
          --es-diff-unrec: #8f6b47;
          --es-diff-unrec-bg: rgba(143, 107, 71, 0.13);
        }

        #st-native-entry-states-panel { margin-top: 10px; }
        #st-native-entry-states-panel .es-header,
        .es-modal-box .es-header { display: flex; align-items: center; gap: 5px; padding: 6px 0; flex-wrap: wrap; }
        #st-native-entry-states-panel .es-title,
        .es-modal-box .es-title { font-weight: 600; font-size: 14px; white-space: nowrap; }

        .es-token-badge {
          display: inline-flex; align-items: center; gap: 3px;
          font-size: 12px; font-weight: 500; opacity: 0.86;
          padding: 1px 7px; border-radius: 4px;
          background: rgba(128, 128, 128, 0.12);
          cursor: pointer; user-select: none;
        }
        .es-token-badge:hover { opacity: 1; background: rgba(128, 128, 128, 0.2); }

        .es-version-item { display: flex; flex-direction: column; padding: 7px 10px; margin-bottom: 6px; border-radius: 6px; background: rgba(0,0,0,0.045); }
        .es-version-item:hover { background: rgba(0,0,0,0.075); }
        .es-version-item.es-current-version { border-left: 3px solid var(--SmartThemeQuoteColor, #60a5fa); }

        .es-version-top-bar { display: flex; align-items: center; justify-content: space-between; gap: 6px; width: 100%; flex-wrap: nowrap; }
        .es-version-name { font-weight: 700; font-size: 14.5px; line-height: 1.3; flex: 1; min-width: 0; word-break: break-all; }
        .es-version-actions { display: flex; gap: 4px; align-items: center; flex-shrink: 0; flex-wrap: nowrap; }

        .es-version-bottom-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; margin-top: 3px; }
        .es-version-info { flex: 1; min-width: 0; line-height: 1.35; }
        .es-version-meta { font-size: 12px; opacity: 0.82; }
        .es-version-world { font-size: 12px; opacity: 0.74; word-break: break-all; }
        .es-version-api { font-size: 12px; color: var(--SmartThemeQuoteColor, #60a5fa); font-weight: 500; word-break: break-all; margin-top: 1px; }

        .es-unrecorded-btn {
          display: inline-block; margin-left: 4px; padding: 0 5px; border-radius: 3px;
          background: var(--es-diff-unrec-bg, rgba(143, 107, 71, 0.13));
          color: var(--es-diff-unrec, #8f6b47);
          font-weight: 600; cursor: pointer; text-decoration: underline;
        }
        .es-unrecorded-btn:hover { opacity: 0.85; }

        .es-ignore-unrecorded-btn {
          display: inline-block; padding: 0 6px; border-radius: 3px;
          background: var(--es-diff-unrec-bg, rgba(143, 107, 71, 0.13));
          color: var(--es-diff-unrec, #8f6b47);
          font-weight: 600; cursor: pointer; text-decoration: underline;
          flex-shrink: 0; user-select: none;
        }
        .es-ignore-unrecorded-btn:hover { opacity: 0.85; }

        .es-btn-sm { white-space: nowrap; padding: 2px 7px !important; font-size: 11px !important; line-height: 1.3 !important; width: auto !important; margin: 0 !important; flex-shrink: 0; }
        .es-icon-btn { display: inline-flex !important; align-items: center; justify-content: center; min-width: 26px; padding: 3px 5px !important; line-height: 1; font-size: 12px !important; width: auto !important; margin: 0 !important; flex-shrink: 0; }
        .es-icon-btn i, .es-icon-btn span { pointer-events: none; }
        .es-api-linked { border: 1px solid var(--SmartThemeQuoteColor, #60a5fa) !important; }

        .es-group-title { display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 6px 8px; border-radius: 6px; user-select: none; }
        .es-group-title:hover { background: rgba(0,0,0,0.05); }

        .es-inline-drawer { display: none; margin-top: 6px; padding: 7px 9px; border-radius: 6px; background: rgba(0,0,0,0.065); font-size: 12px; line-height: 1.45; border-top: 1px dashed rgba(128,128,128,0.25); }
        .es-diff-section { margin-top: 5px; }
        .es-diff-title-close { color: var(--es-diff-close, #a65864); font-weight: 600; }
        .es-diff-title-open { color: var(--es-diff-open, #4b7a67); font-weight: 600; }
        .es-diff-title-unrec { color: var(--es-diff-unrec, #8f6b47); font-weight: 600; }
        .es-diff-tag { display: inline-block; padding: 1px 6px; border-radius: 4px; margin: 2px 4px 2px 0; font-size: 11px; background: rgba(128,128,128,0.14); word-break: break-all; }
        .es-diff-group-tag { font-weight: 600; border: 1px solid rgba(128,128,128,0.28); background: rgba(128,128,128,0.2); }

        .es-api-option { display: flex; flex-direction: column; padding: 5px 8px; margin-top: 4px; border-radius: 5px; cursor: pointer; background: rgba(128,128,128,0.1); border: 1px solid transparent; }
        .es-api-option:hover { background: rgba(128,128,128,0.2); }
        .es-api-option.es-api-selected { border-color: var(--SmartThemeQuoteColor, #60a5fa); background: rgba(96, 165, 250, 0.14); }
        .es-api-opt-title { font-weight: 600; font-size: 12px; }
        .es-api-opt-sub { font-size: 11px; opacity: 0.72; word-break: break-all; }

        #st-entry-states-floating-modal { position: fixed; inset: 0; z-index: 9990; background: rgba(0, 0, 0, 0.62); display: none; align-items: center; justify-content: center; padding: 12px; box-sizing: border-box; backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px); }
        #st-entry-states-floating-modal.es-open { display: flex; }
        .es-modal-box {
          --es-modal-solid-bg: rgba(28, 28, 34, 0.97);
          --es-modal-card-bg: rgba(255, 255, 255, 0.06);
          --es-modal-text: var(--SmartThemeBodyColor, #eaeaea);
          --es-modal-border: rgba(128, 128, 128, 0.28);
          width: 100%; max-width: 560px; max-height: 85vh; display: flex; flex-direction: column;
          border-radius: 10px; padding: 14px; box-sizing: border-box;
          background: var(--es-modal-solid-bg) !important; color: var(--es-modal-text) !important;
          border: 1px solid var(--es-modal-border) !important; box-shadow: 0 14px 40px rgba(0, 0, 0, 0.55) !important;
          backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
        }
        .es-modal-box .es-current-summary-box,
        .es-modal-box .es-version-item { background: var(--es-modal-card-bg) !important; }
        .es-modal-body { overflow-y: auto; flex: 1; padding-right: 2px; margin-top: 8px; }

        @media (max-width: 600px) {
          .es-modal-box { max-width: 96vw; max-height: 88vh; padding: 10px; }
          .es-version-item { padding: 6px 8px; }
          .es-version-name { font-size: 14px; }
          .es-btn-sm { padding: 2px 6px !important; font-size: 11px !important; }
          .es-icon-btn { min-width: 24px; padding: 2px 5px !important; }
        }
      </style>
    `);
}

function buildApiPickerHtml(selectedId, selectedName, isPresetDefault) {
    const provider = getApiProvider();
    const apis = getSavedApisByProvider(provider);
    const currentKey = selectedName || selectedId || '';
    const isNoneSelected = !currentKey;
    const provLabel = getProviderLabel(provider);

    let out = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; margin-bottom:4px; flex-wrap:wrap;">
        <span style="font-weight:600;">${isPresetDefault ? '选择预设默认 API 方案：' : '选择关联的 API 方案：'}（共 ${apis.length} 个）</span>
        <button class="menu_button es-btn-sm es-provider-switch-btn" title="点击在「API配置管理器」与「智能轮询」之间切换方案来源">来源: ${provLabel} ⇄</button>
      </div>
      <div class="es-api-option ${isNoneSelected ? 'es-api-selected' : ''}" data-api-id="" data-api-name="" data-api-provider="">
        <div class="es-api-opt-title">🚫 不关联方案（空白）</div>
      </div>
    `;

    if (apis.length === 0) {
        out += `<div style="opacity:0.75; margin-top:6px;">未在「${provLabel}」中检测到已保存的方案（可点击右上角切换来源）。</div>`;
        return out;
    }

    for (let i = 0; i < apis.length; i += 1) {
        const a = apis[i];
        if (!a || !a.name) {
            continue;
        }
        const isSel = currentKey && (a.id === currentKey || a.name === currentKey);
        const groupPrefix = a.group ? `[${a.group}] ` : '';
        const subParts = [a.sourceLabel];
        if (a.model) {
            subParts.push(`模型: ${a.model}`);
        }
        if (a.customUrl) {
            subParts.push(a.customUrl);
        } else if (a.reverseProxy) {
            subParts.push(`反代: ${a.reverseProxy}`);
        } else if (a.vertexRegion) {
            subParts.push(a.vertexRegion);
        }

        out += `
        <div class="es-api-option ${isSel ? 'es-api-selected' : ''}" data-api-id="${escapeHtml(a.id)}" data-api-name="${escapeHtml(a.name)}" data-api-provider="${escapeHtml(a.provider)}">
          <div class="es-api-opt-title">${escapeHtml(groupPrefix + a.name)}</div>
          <div class="es-api-opt-sub">${escapeHtml(subParts.filter(Boolean).join(' · '))}</div>
        </div>
      `;
    }
    return out;
}

function renderTagList(items) {
    let html = '';
    for (let i = 0; i < items.length; i += 1) {
        html += `<span class="es-diff-tag" title="ID: ${escapeHtml(items[i].identifier)}">${escapeHtml(items[i].name)}</span>`;
    }
    return html;
}

function renderGroupDiffList(groupDiffItems) {
    let html = '';
    for (let i = 0; i < groupDiffItems.length; i += 1) {
        const g = groupDiffItems[i];
        html += `<span class="es-diff-tag es-diff-group-tag" title="柏宝分组 ID: ${escapeHtml(g.id)}">📁 ${escapeHtml(g.name)}</span>`;
    }
    return html;
}

function buildUnrecordedDrawerHtml(presetName, version) {
    const diff = computeVersionDiff({
        orderedEntries: getOrderedPromptEntries(getActivePresetData(presetName)),
        version,
        groupSnapshot: getBaiBaiGroupSnapshot(presetName),
    });
    if (diff.totalUnrecorded === 0) {
        return '<div style="opacity:0.8;">当前预设没有未记录的新条目</div>';
    }

    let out = `<div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:4px;"><span style="font-weight:600;">未在此版本中记录的条目共 ${diff.totalUnrecorded} 个：</span><span class="es-ignore-unrecorded-btn" title="将这些未记录条目在此状态中设为未开启，不再提醒未记录">忽略</span></div>`;
    if (diff.unrecordedOn.length > 0) {
        out += `<div class="es-diff-section"><span class="es-diff-title-unrec">● 当前开启 / 该状态未记录 (${diff.unrecordedOn.length})：</span><div>${renderTagList(diff.unrecordedOn)}</div></div>`;
    }
    if (diff.unrecordedOff.length > 0) {
        out += `<div class="es-diff-section"><span style="opacity:0.82; font-weight:600;">○ 当前关闭 / 该状态未记录 (${diff.unrecordedOff.length})：</span><div>${renderTagList(diff.unrecordedOff)}</div></div>`;
    }
    return out;
}

function buildDiffDrawerHtml(presetName, version) {
    const diff = computeVersionDiff({
        orderedEntries: getOrderedPromptEntries(getActivePresetData(presetName)),
        version,
        groupSnapshot: getBaiBaiGroupSnapshot(presetName),
    });
    if (diff.totalDiff === 0 && diff.totalUnrecorded === 0) {
        return '<div style="opacity:0.8;">✓ 当前状态与该版本的条目及分组供电开关完全一致</div>';
    }
    let out = '<div style="font-weight:600; margin-bottom:4px;">当前状态与该状态的开关差异（点击"对比"可收起）：</div>';
    if (diff.totalDiff === 0 && diff.totalUnrecorded > 0) {
        return `${out}<div style="opacity:0.82;">已记录条目与分组开关完全一致（另有 ${diff.totalUnrecorded} 个该状态未记录的条目当前同为关闭）</div>`;
    }
    if (diff.groupCurrOnVerOff.length > 0) {
        out += `<div class="es-diff-section"><span class="es-diff-title-close">● 分组供电：当前开启 / 该状态断电 (${diff.groupCurrOnVerOff.length})：</span><div>${renderGroupDiffList(diff.groupCurrOnVerOff)}</div></div>`;
    }
    if (diff.groupCurrOffVerOn.length > 0) {
        out += `<div class="es-diff-section"><span class="es-diff-title-open">○ 分组供电：当前断电 / 该状态开启 (${diff.groupCurrOffVerOn.length})：</span><div>${renderGroupDiffList(diff.groupCurrOffVerOn)}</div></div>`;
    }
    if (diff.currOnVerOff.length > 0) {
        out += `<div class="es-diff-section"><span class="es-diff-title-close">● 条目开关：当前开启 / 该状态关闭 (${diff.currOnVerOff.length})：</span><div>${renderTagList(diff.currOnVerOff)}</div></div>`;
    }
    if (diff.currOffVerOn.length > 0) {
        out += `<div class="es-diff-section"><span class="es-diff-title-open">○ 条目开关：当前关闭 / 该状态开启 (${diff.currOffVerOn.length})：</span><div>${renderTagList(diff.currOffVerOn)}</div></div>`;
    }
    if (diff.unrecordedOn.length > 0) {
        out += `<div class="es-diff-section"><span class="es-diff-title-unrec">● 当前开启 / 该状态未记录 (${diff.unrecordedOn.length})：</span><div>${renderTagList(diff.unrecordedOn)}</div></div>`;
    }
    if (diff.unrecordedOff.length > 0) {
        out += `<div class="es-diff-section" style="opacity:0.75;">另有 ${diff.unrecordedOff.length} 个该状态未记录的条目当前也为关闭</div>`;
    }
    return out;
}

function buildInnerContentHtml(presetName) {
    if (!presetName) {
        return '<div style="padding:12px; opacity:0.75; text-align:center;">未检测到当前预设</div>';
    }
    const config = getPresetEntryStates(presetName);
    const groupSnap = getBaiBaiGroupSnapshot(presetName);
    const current = getCurrentEntryStates(presetName);
    const currentIds = Object.keys(current);
    const curStats = computeEffectiveEntryStats({
        statesMap: current,
        groupSnapshot: groupSnap,
    });
    const entryCount = curStats.totalEntries;
    const enabledCount = curStats.effectiveEnabled;
    const groupSummaryText = groupSnap.hasGroups
        ? ` · 分组 ${groupSnap.enabledGroups}/${groupSnap.totalGroups} 开启${curStats.blockedByGroupCount > 0 ? ` (断电屏蔽 ${curStats.blockedByGroupCount} 个)` : ''}`
        : '';

    const tokenStats = computeExactBaiBaiTokenStats(presetName);
    const tokenDisplayStr = tokenStats.complete || tokenStats.total > 0 ? String(tokenStats.total) : '计算中...';
    if (!tokenStats.complete) {
        scheduleAutoTryGenerateRefresh();
    }

    const matchedDefaultApi = findSavedApi(config.defaultApiId, config.defaultApiName, config.defaultApiProvider);
    const defaultApiLabel = formatApiDisplayLabel(matchedDefaultApi, config.defaultApiName, config.defaultApiId);
    const hasDefaultApi = Boolean(defaultApiLabel);
    const useIndep = config.useIndependentApi !== false;
    const provLabel = getProviderLabel(getApiProvider());

    let html = `
      <div class="es-current-summary-box" style="margin-bottom: 10px; padding: 8px 10px; background: rgba(0,0,0,0.05); border-radius: 6px;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; margin-bottom: 3px;">
          <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap; min-width:0;">
            <span style="font-weight: 700; font-size: 14px;">当前状态</span>
            <span class="es-token-badge es-force-token-refresh-btn" title="与下方预设总Token完全一致（点击可立即刷新下方预设总Token与当前Token）">当前Token: <span class="es-current-token-val">${tokenDisplayStr}</span></span>
          </div>
          <button class="menu_button es-btn-sm es-provider-switch-btn" title="点击切换关联API的数据源：API配置管理器 / 智能轮询">API源:${provLabel}</button>
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; gap:6px;">
          <div style="flex:1; min-width:0;">
            <div style="font-size: 12px; opacity: 0.84;">共 <span class="es-current-total-count">${entryCount}</span> 个条目，已开启 <span class="es-current-enabled-count">${enabledCount}</span> 个<span class="es-current-group-summary">${escapeHtml(groupSummaryText)}</span></div>
            <div style="font-size: 12px; margin-top: 2px; ${hasDefaultApi ? 'color: var(--SmartThemeQuoteColor, #60a5fa); font-weight: 500;' : 'opacity: 0.72;'}">
              预设默认API: ${hasDefaultApi ? escapeHtml(defaultApiLabel) : '未关联'}
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:4px; flex-shrink:0;">
            <button class="menu_button es-btn-sm es-apply-default-api-btn" title="立即切换到当前预设绑定的默认API方案">应用</button>
            <button class="menu_button es-icon-btn es-default-api-btn ${hasDefaultApi ? 'es-api-linked' : ''}" title="选择当前预设绑定的默认API方案">🔗</button>
          </div>
        </div>
        <div style="margin-top: 6px; padding-top: 5px; border-top: 1px dashed rgba(128,128,128,0.22); font-size: 12px; display:flex; flex-direction:column; gap:4px;">
          <label style="display:inline-flex; align-items:center; gap:5px; cursor:pointer; user-select:none;">
            <input type="checkbox" class="es-indep-api-checkbox" ${useIndep ? 'checked' : ''} style="margin:0;" />
            <span>启用状态独立API（不勾则统一用预设默认API）</span>
          </label>
          <label style="display:inline-flex; align-items:center; gap:5px; cursor:pointer; user-select:none;">
            <input type="checkbox" class="es-auto-preset-api-checkbox" ${getAutoSwitchPresetApi() ? 'checked' : ''} style="margin:0;" />
            <span>切换预设自动切换API（需顶栏 API:启用）</span>
          </label>
        </div>
        <div class="es-inline-drawer es-default-api-drawer"></div>
      </div>
    `;

    if (config.versions.length === 0) {
        return `${html}<div style="text-align: center; padding: 20px 10px; opacity: 0.65;"><div>暂无保存的状态版本</div><div style="font-size: 11px; margin-top: 4px;">点击上方"保存"按钮保存当前状态</div></div>`;
    }

    html += '<div style="margin-bottom: 6px; font-weight: 600;">已保存的状态版本</div>';

    const renderItem = v => {
        const isCur = v.id === config.currentVersion;
        const dateStr = v.createdAt ? new Date(v.createdAt).toLocaleDateString() : '';
        const vStates = v.states || {};
        const vStats = computeEffectiveEntryStats({
            statesMap: vStates,
            groupSnapshot: groupSnap,
            versionGroupStates: v.groupStates,
        });
        const vTotal = vStats.totalEntries;
        const vEnabled = vStats.effectiveEnabled;
        const vGroupMeta = v.groupStates && typeof v.groupStates === 'object' && vStats.totalGroups > 0
            ? ` · 分组 ${vStats.enabledGroups}/${vStats.totalGroups}`
            : '';

        let unrecordedCount = 0;
        for (let i = 0; i < entryCount; i += 1) {
            if (!Object.prototype.hasOwnProperty.call(vStates, currentIds[i])) {
                unrecordedCount += 1;
            }
        }
        const unrecHtml = unrecordedCount > 0
            ? `<span class="es-unrecorded-btn" title="点击查看这 ${unrecordedCount} 个未记录的具体条目">/${unrecordedCount} 未记录</span>`
            : '';

        const wbLineHtml = Array.isArray(v.worldBindings) && v.worldBindings.length > 0
            ? `<div class="es-version-world">世界书: ${v.worldBindings.map(escapeHtml).join('、')}</div>`
            : '';

        const matchedVerApi = findSavedApi(v.apiBindingId, v.apiBindingName, v.apiProvider);
        const verApiLabel = formatApiDisplayLabel(matchedVerApi, v.apiBindingName, v.apiBindingId);
        const hasVerApi = Boolean(verApiLabel);
        const apiLineHtml = hasVerApi ? `<div class="es-version-api">API方案: ${escapeHtml(verApiLabel)}</div>` : '';

        return `
        <div class="es-version-item ${isCur ? 'es-current-version' : ''}" data-version-id="${escapeHtml(v.id)}">
          <div class="es-version-top-bar">
            <div class="es-version-name">${escapeHtml(v.name)}</div>
            <div class="es-version-actions">
              <button class="menu_button es-btn-sm es-apply-btn" title="应用此状态（同步恢复条目开关与柏宝分组供电状态）">应用</button>
              <button class="menu_button es-btn-sm es-overwrite-btn" title="用当前条目与柏宝分组供电状态覆盖此版本">覆盖</button>
              <button class="menu_button es-btn-sm es-diff-btn" title="手动点击展开/收起对比">对比</button>
              <button class="menu_button es-icon-btn es-rename-btn" title="重命名" aria-label="编辑">
                <span class="fa-solid fa-pencil"></span>
              </button>
              <button class="menu_button es-icon-btn es-delete-btn" title="删除" aria-label="删除">
                <i class="fa-fw fa-solid fa-trash-can"></i>
              </button>
            </div>
          </div>
          <div class="es-version-bottom-bar">
            <div class="es-version-info">
              <div class="es-version-meta">${escapeHtml(dateStr)} · ${vEnabled}/${vTotal} 开启${escapeHtml(vGroupMeta)}${unrecHtml}</div>
              ${wbLineHtml}
              ${apiLineHtml}
            </div>
            <button class="menu_button es-icon-btn es-ver-api-btn ${hasVerApi ? 'es-api-linked' : ''}" title="关联 API 方案">🔗</button>
          </div>
          <div class="es-inline-drawer es-unrecorded-drawer" style="display:none;"></div>
          <div class="es-inline-drawer es-diff-drawer" style="display:none;"></div>
          <div class="es-inline-drawer es-api-picker-drawer" style="display:none;"></div>
        </div>
      `;
    };

    const { ungrouped, groups } = groupVersionsByPrefix(config.versions);

    html += '<div class="es-groups-wrapper">';
    for (let i = 0; i < ungrouped.length; i += 1) {
        html += renderItem(ungrouped[i]);
    }
    for (const [gname, list] of groups.entries()) {
        html += `
        <div class="es-group" data-group="${escapeHtml(gname)}">
          <div class="es-group-title">
            <span class="es-group-toggle" style="width:16px; text-align:center;">▶</span>
            <span class="es-group-name" style="flex:1; font-weight:500;">${escapeHtml(gname)}</span>
            <span class="es-group-count" style="opacity:.7; font-size:12px;">${list.length}</span>
          </div>
          <div class="es-group-content" style="display:none; padding-left:6px;">
            ${list.map(renderItem).join('')}
          </div>
        </div>
      `;
    }
    html += '</div>';
    return html;
}

function isNativePanelExpanded($native) {
    if (!$native || !$native.length) {
        return false;
    }
    const bodyEl = $native.find('.es-body-content')[0];
    return Boolean(bodyEl && bodyEl.style.display !== 'none');
}

function refreshContainerIfNeeded($container, isModal, force) {
    if (!active || !$container || !$container.length) {
        return;
    }
    syncThemeAndBackdropPalette();
    const presetName = getLoadedPresetName();
    const fp = computeFingerprint(presetName);

    if (isModal) {
        if (!force && fp === lastModalFingerprint) {
            return;
        }
        lastModalFingerprint = fp;
    } else {
        if (!force && fp === lastNativeFingerprint) {
            return;
        }
        lastNativeFingerprint = fp;
    }

    if (presetName) {
        lastRenderedPresetName = presetName;
        lastRenderedVersionId = getPresetEntryStates(presetName).currentVersion || '';
    }

    const openGroups = new Set();
    $container.find('.es-group').each(function () {
        const $g = $(this);
        const contentEl = $g.find('.es-group-content')[0];
        if (contentEl && contentEl.style.display !== 'none') {
            openGroups.add($g.attr('data-group'));
        }
    });

    $container.find('.es-wb-toggle-btn').text(getSaveWorldBindings() ? '世界书:启用' : '世界书:暂停');
    $container.find('.es-api-toggle-btn').text(getSaveApiBindings() ? 'API:启用' : 'API:暂停');
    $container.find('.es-filter-cycle-btn').text(getFilterLabel(getFilterMode()));
    const $body = $container.find('.es-body-content');
    $body.html(buildInnerContentHtml(presetName));

    if (openGroups.size > 0) {
        $body.find('.es-group').each(function () {
            const $g = $(this);
            if (openGroups.has($g.attr('data-group'))) {
                $g.find('.es-group-content').show();
                $g.find('.es-group-toggle').text('▼');
            }
        });
    }
}

function refreshAllVisiblePanels(force) {
    if (!active) {
        return;
    }
    const $native = $('#st-native-entry-states-panel');
    if ($native.length) {
        if (isNativePanelExpanded($native)) {
            refreshContainerIfNeeded($native, false, force);
        } else if (force || getLoadedPresetName() !== lastRenderedPresetName) {
            lastNativeFingerprint = '';
        }
    }
    const $modal = $('#st-entry-states-floating-modal');
    if ($modal.length && $modal.hasClass('es-open')) {
        refreshContainerIfNeeded($modal, true, force);
    }
    ensureListObserver();
    if (getFilterMode() !== 'all') {
        applyPromptManagerFilterMode(getFilterMode());
    }
    syncPresetEffectiveTokenDisplays(true);
}

// ==================== 统一事件代理 ====================
function toggleCardDrawer($item, targetSelector, buildHtmlFn) {
    const $target = $item.find(targetSelector);
    const el = $target[0];
    if (!el) {
        return;
    }
    if (el.style.display === 'block') {
        el.style.display = 'none';
        el.innerHTML = '';
        return;
    }
    syncThemeAndBackdropPalette();
    const presetName = getLoadedPresetName();
    if (!presetName) {
        return;
    }
    const config = getPresetEntryStates(presetName);
    const versionId = $item.attr('data-version-id');
    const version = config.versions.find(v => v.id === versionId);
    if (!version) {
        return;
    }
    $item.find('.es-inline-drawer').each(function () {
        if (this !== el) {
            this.style.display = 'none';
        }
    });
    el.innerHTML = buildHtmlFn(presetName, version);
    el.style.display = 'block';
}

async function promptAndSaveCurrentVersion() {
    const presetName = getLoadedPresetName();
    if (!presetName) {
        notify('error', '请先选择一个预设');
        return;
    }
    const name = await promptTextInput('请输入状态版本名称（可用「【分组】名称」或「前缀-名称」自动归组）：', '新状态版本');
    if (!name) {
        return;
    }
    try {
        await saveCurrentAsVersion(presetName, name);
        refreshAllVisiblePanels(true);
        notify('success', '状态已保存');
    } catch (err) {
        notify('error', `保存状态失败: ${err.message}`);
    }
}

function bindContainerEvents($root) {
    $root.off('.esEvents');

    $root.on('click.esEvents', '.es-filter-cycle-btn', function (e) {
        e.stopPropagation();
        ensureListObserver();
        cyclePromptManagerFilterMode();
    });

    $root.on('click.esEvents', '.es-force-token-refresh-btn', async function (e) {
        e.stopPropagation();
        $('.es-current-token-val').text('计算中...');
        try {
            const pm = getPromptManagerInstance();
            if (pm && typeof pm.tryGenerate === 'function') {
                await pm.tryGenerate();
            }
        } catch {
            // ignore
        }
        syncPresetEffectiveTokenDisplays(false);
    });

    $root.on('click.esEvents', '.es-save-btn', function (e) {
        e.stopPropagation();
        void promptAndSaveCurrentVersion();
    });

    $root.on('click.esEvents', '.es-wb-toggle-btn', function (e) {
        e.stopPropagation();
        const next = !getSaveWorldBindings();
        setSaveWorldBindings(next);
        $('.es-wb-toggle-btn').text(next ? '世界书:启用' : '世界书:暂停');
        refreshAllVisiblePanels(true);
    });

    $root.on('click.esEvents', '.es-api-toggle-btn', function (e) {
        e.stopPropagation();
        const next = !getSaveApiBindings();
        setSaveApiBindings(next);
        $('.es-api-toggle-btn').text(next ? 'API:启用' : 'API:暂停');
        refreshAllVisiblePanels(true);
    });

    $root.on('click.esEvents', '.es-provider-switch-btn', function (e) {
        e.stopPropagation();
        const nextProvider = getApiProvider() === 'acm' ? 'router' : 'acm';
        setApiProvider(nextProvider);
        const provLabel = getProviderLabel(nextProvider);
        $('.es-current-summary-box .es-provider-switch-btn').text(`API源:${provLabel}`);

        const presetName = getLoadedPresetName();
        if (presetName) {
            const config = getPresetEntryStates(presetName);
            const $defDrawer = $root.find('.es-default-api-drawer:visible');
            if ($defDrawer.length) {
                $defDrawer.html(buildApiPickerHtml(config.defaultApiId, config.defaultApiName, true));
            }
            $root.find('.es-api-picker-drawer:visible').each(function () {
                const $d = $(this);
                const vid = $d.closest('.es-version-item').attr('data-version-id');
                const ver = config.versions.find(v => v.id === vid);
                if (ver) {
                    $d.html(buildApiPickerHtml(ver.apiBindingId, ver.apiBindingName, false));
                }
            });
        }
        notify('info', `关联API来源已切换为：${provLabel}`);
    });

    $root.on('click.esEvents', '.es-apply-default-api-btn', async function (e) {
        e.stopPropagation();
        const presetName = getLoadedPresetName();
        if (!presetName) {
            notify('error', '请先选择一个预设');
            return;
        }
        await applyPresetDefaultApi(presetName, false);
    });

    $root.on('change.esEvents', '.es-indep-api-checkbox', async function (e) {
        e.stopPropagation();
        const presetName = getLoadedPresetName();
        if (!presetName) {
            return;
        }
        try {
            await setUseIndependentApi(presetName, $(this).is(':checked'));
            refreshAllVisiblePanels(true);
        } catch (err) {
            notify('error', `保存设置失败: ${err.message}`);
        }
    });

    $root.on('change.esEvents', '.es-auto-preset-api-checkbox', function (e) {
        e.stopPropagation();
        const next = $(this).is(':checked');
        setAutoSwitchPresetApi(next);
        $('.es-auto-preset-api-checkbox').prop('checked', next);
        refreshAllVisiblePanels(true);
    });

    $root.on('click.esEvents', '.es-default-api-btn', function (e) {
        e.stopPropagation();
        const $drawer = $(this).closest('.es-current-summary-box').find('.es-default-api-drawer');
        if ($drawer.is(':visible')) {
            $drawer.hide();
            return;
        }
        const presetName = getLoadedPresetName();
        if (!presetName) {
            return;
        }
        const config = getPresetEntryStates(presetName);
        $drawer.html(buildApiPickerHtml(config.defaultApiId, config.defaultApiName, true)).show();
    });

    $root.on('click.esEvents', '.es-default-api-drawer .es-api-option', async function (e) {
        e.stopPropagation();
        const presetName = getLoadedPresetName();
        if (!presetName) {
            return;
        }
        const apiId = $(this).attr('data-api-id') || '';
        const apiName = $(this).attr('data-api-name') || '';
        const prov = $(this).attr('data-api-provider') || getApiProvider();
        try {
            await setPresetDefaultApiBinding(presetName, apiName ? { id: apiId, name: apiName, provider: prov } : null);
            refreshAllVisiblePanels(true);
            notify('success', apiName ? `已设置预设默认API: ${apiName}` : '已清除预设默认API');
        } catch (err) {
            notify('error', `设置默认方案失败: ${err.message}`);
        }
    });

    $root.on('click.esEvents', '.es-group-title', function (e) {
        e.stopPropagation();
        const $group = $(this).closest('.es-group');
        const $content = $group.find('.es-group-content').first();
        const $toggle = $(this).find('.es-group-toggle');
        if ($content.is(':visible')) {
            $content.hide();
            $toggle.text('▶');
        } else {
            $content.show();
            $toggle.text('▼');
        }
    });

    $root.on('click.esEvents', '.es-unrecorded-btn', function (e) {
        e.stopPropagation();
        toggleCardDrawer($(this).closest('.es-version-item'), '.es-unrecorded-drawer', buildUnrecordedDrawerHtml);
    });

    $root.on('click.esEvents', '.es-ignore-unrecorded-btn', async function (e) {
        e.stopPropagation();
        const versionId = $(this).closest('.es-version-item').attr('data-version-id');
        const presetName = getLoadedPresetName();
        if (!presetName || !versionId) {
            return;
        }
        try {
            const ignoredCount = await ignoreUnrecordedForVersion(presetName, versionId);
            refreshAllVisiblePanels(true);
            if (ignoredCount > 0) {
                notify('success', `已在此状态中忽略 ${ignoredCount} 个新条目（设为未开启）`);
            }
        } catch (err) {
            notify('error', `忽略未记录条目失败: ${err.message}`);
        }
    });

    $root.on('click.esEvents', '.es-diff-btn', function (e) {
        e.stopPropagation();
        toggleCardDrawer($(this).closest('.es-version-item'), '.es-diff-drawer', buildDiffDrawerHtml);
    });

    $root.on('click.esEvents', '.es-ver-api-btn', function (e) {
        e.stopPropagation();
        toggleCardDrawer($(this).closest('.es-version-item'), '.es-api-picker-drawer', (_, version) => buildApiPickerHtml(version.apiBindingId, version.apiBindingName, false));
    });

    $root.on('click.esEvents', '.es-api-picker-drawer .es-api-option', async function (e) {
        e.stopPropagation();
        const versionId = $(this).closest('.es-version-item').attr('data-version-id');
        const presetName = getLoadedPresetName();
        if (!presetName || !versionId) {
            return;
        }
        const apiId = $(this).attr('data-api-id') || '';
        const apiName = $(this).attr('data-api-name') || '';
        const prov = $(this).attr('data-api-provider') || getApiProvider();
        try {
            await setVersionApiBinding(presetName, versionId, apiName ? { id: apiId, name: apiName, provider: prov } : null);
            refreshAllVisiblePanels(true);
            notify('success', apiName ? `已关联API方案: ${apiName}` : '已取消该状态的API关联');
        } catch (err) {
            notify('error', `关联API失败: ${err.message}`);
        }
    });

    $root.on('click.esEvents', '.es-apply-btn', async function (e) {
        e.stopPropagation();
        const versionId = $(this).closest('.es-version-item').attr('data-version-id');
        const presetName = getLoadedPresetName();
        if (!presetName) {
            notify('error', '请先选择一个预设');
            return;
        }
        try {
            await applyVersion(presetName, versionId);
            refreshAllVisiblePanels(true);
            notify('success', '状态已应用');
        } catch (err) {
            notify('error', `应用状态失败: ${err.message}`);
        }
    });

    $root.on('click.esEvents', '.es-overwrite-btn', async function (e) {
        e.stopPropagation();
        const $item = $(this).closest('.es-version-item');
        const versionId = $item.attr('data-version-id');
        const verName = $item.find('.es-version-name').text();
        const presetName = getLoadedPresetName();
        if (!presetName) {
            notify('error', '请先选择一个预设');
            return;
        }
        const ok = await confirmActionPopup(`确定要用当前的条目与分组开关状态覆盖版本 <strong>${escapeHtml(verName)}</strong> 吗？`);
        if (!ok) {
            return;
        }
        try {
            await overwriteVersionWithCurrent(presetName, versionId);
            refreshAllVisiblePanels(true);
            notify('success', `已用当前状态覆盖 "${verName}"`);
        } catch (err) {
            notify('error', `覆盖状态失败: ${err.message}`);
        }
    });

    $root.on('click.esEvents', '.es-rename-btn', async function (e) {
        e.stopPropagation();
        const $item = $(this).closest('.es-version-item');
        const versionId = $item.attr('data-version-id');
        const oldName = $item.find('.es-version-name').text();
        const presetName = getLoadedPresetName();
        if (!presetName) {
            return;
        }
        const newName = await promptTextInput('请输入新的状态版本名称：', oldName);
        if (!newName || newName === oldName) {
            return;
        }
        try {
            await renameVersion(presetName, versionId, newName);
            refreshAllVisiblePanels(true);
            notify('success', '重命名成功');
        } catch (err) {
            notify('error', `重命名失败: ${err.message}`);
        }
    });

    $root.on('click.esEvents', '.es-delete-btn', async function (e) {
        e.stopPropagation();
        const $item = $(this).closest('.es-version-item');
        const versionId = $item.attr('data-version-id');
        const verName = $item.find('.es-version-name').text();
        const presetName = getLoadedPresetName();
        if (!presetName) {
            return;
        }
        const ok = await confirmActionPopup(`确定要删除状态版本 <strong>${escapeHtml(verName)}</strong> 吗？`);
        if (!ok) {
            return;
        }
        try {
            await deleteVersion(presetName, versionId);
            refreshAllVisiblePanels(true);
            notify('success', '删除成功');
        } catch (err) {
            notify('error', `删除失败: ${err.message}`);
        }
    });
}

// ==================== 1. 原生对话补全预设面板嵌入栏 ====================
function ensureNativePanelInjected() {
    if (!active) {
        return false;
    }
    const $container = $('#openai_api-presets');
    if (!$container.length) {
        return false;
    }
    if ($('#st-native-entry-states-panel').length) {
        return true;
    }

    injectStyles();
    ensureListObserver();
    if (getFilterMode() !== 'all') {
        applyPromptManagerFilterMode(getFilterMode());
    }

    const html = `
      <div id="st-native-entry-states-panel">
        <div class="es-header">
          <button id="st-entry-states-toggle" class="menu_button es-btn-sm" title="展开/折叠">▶</button>
          <span class="es-title">条目状态</span>
          <button class="menu_button es-btn-sm es-filter-cycle-btn" title="切换下方预设条目列表显示：全显示 / 只看开启 / 只看关闭">${getFilterLabel(getFilterMode())}</button>
          <div style="flex:1;"></div>
          <button class="menu_button es-btn-sm es-save-btn" title="保存当前条目状态">保存</button>
          <button class="menu_button es-btn-sm es-wb-toggle-btn" title="保存与应用状态时同步绑定世界书">${getSaveWorldBindings() ? '世界书:启用' : '世界书:暂停'}</button>
          <button class="menu_button es-btn-sm es-api-toggle-btn" title="应用状态或切换预设时自动切换关联API">${getSaveApiBindings() ? 'API:启用' : 'API:暂停'}</button>
        </div>
        <div class="es-body-content" style="display:none; max-height:50vh; overflow-y:auto; padding:8px 4px;"></div>
      </div>
    `;

    $container.append(html);
    const $panel = $('#st-native-entry-states-panel');
    syncThemeAndBackdropPalette();
    bindContainerEvents($panel);

    $panel.find('#st-entry-states-toggle').on('click.esToggle', function () {
        const $body = $panel.find('.es-body-content');
        if (isNativePanelExpanded($panel)) {
            $body.hide();
            $(this).text('▶');
        } else {
            $body.show();
            $(this).text('▼');
            refreshContainerIfNeeded($panel, false, true);
        }
    });

    $panel.on('mouseenter.esSync pointerdown.esSync touchstart.esSync', () => {
        const cur = getLoadedPresetName();
        if (cur && cur !== lastRenderedPresetName) {
            refreshContainerIfNeeded($panel, false, true);
        }
    });

    ensurePanelVisibilityObserver();
    return true;
}

// ==================== 2. 独立悬浮弹窗 + 魔法棒菜单入口 ====================
function ensureFloatingModal() {
    const $existing = $('#st-entry-states-floating-modal');
    if ($existing.length) {
        return $existing;
    }
    injectStyles();

    const modalHtml = `
      <div id="st-entry-states-floating-modal">
        <div class="es-modal-box">
          <div class="es-header" style="border-bottom: 1px solid var(--es-modal-border, rgba(128,128,128,0.25)); padding-bottom: 8px;">
            <span class="es-title"><i class="fa-solid fa-sliders" style="margin-right:6px;"></i>条目状态</span>
            <button class="menu_button es-btn-sm es-filter-cycle-btn" title="切换预设条目列表显示：全显示 / 只看开启 / 只看关闭">${getFilterLabel(getFilterMode())}</button>
            <div style="flex:1;"></div>
            <button class="menu_button es-btn-sm es-save-btn" title="保存当前条目状态">保存</button>
            <button class="menu_button es-btn-sm es-wb-toggle-btn" title="保存与应用状态时同步绑定世界书">${getSaveWorldBindings() ? '世界书:启用' : '世界书:暂停'}</button>
            <button class="menu_button es-btn-sm es-api-toggle-btn" title="应用状态或切换预设时自动切换关联API">${getSaveApiBindings() ? 'API:启用' : 'API:暂停'}</button>
            <button class="menu_button es-icon-btn es-modal-close" title="关闭">✕</button>
          </div>
          <div class="es-modal-body es-body-content"></div>
        </div>
      </div>
    `;

    $('body').append(modalHtml);
    const $modal = $('#st-entry-states-floating-modal');
    bindContainerEvents($modal);

    $modal.on('click.esModalClose', function (e) {
        if (e.target === this || $(e.target).closest('.es-modal-close').length) {
            $modal.removeClass('es-open');
        }
    });

    return $modal;
}

function openEntryStatesModal() {
    if (!isEntryStatesEnabled()) {
        notify('info', '请先在柏宝箱中开启「预设条目状态管理」');
        return;
    }
    const $modal = ensureFloatingModal();
    syncThemeAndBackdropPalette();
    $modal.addClass('es-open');
    refreshContainerIfNeeded($modal, true, true);
}

function syncWandMenuEntry() {
    if (!active || !isWandMenuEnabled()) {
        $('#st-es-wand-item').remove();
        return false;
    }
    const $menu = $('#extensionsMenu');
    if (!$menu.length) {
        return false;
    }
    if ($('#st-es-wand-item').length) {
        return true;
    }

    $menu.append(`
      <div id="st-es-wand-item" class="list-group-item flex-container flexGap5 interactable" title="打开预设条目状态管理面板" tabindex="0">
        <div class="fa-solid fa-sliders extensionsMenuExtensionButton"></div>
        <span>条目状态管理</span>
      </div>
    `);
    $('#st-es-wand-item').on('click.esWand', () => {
        $('#extensionsMenu').hide();
        openEntryStatesModal();
    });
    return true;
}

// ==================== 3. 斜杠命令与快捷按钮桥接 ====================
function registerEntryStatesCommandsAndBridge() {
    globalThis.BaiBaiEntryStates = {
        openModal: openEntryStatesModal,
        saveCurrent: promptAndSaveCurrentVersion,
        cycleFilter: cyclePromptManagerFilterMode,
        refresh: () => refreshAllVisiblePanels(true),
    };

    try {
        if (typeof globalThis.eventOn === 'function' && typeof globalThis.getButtonEvent === 'function') {
            globalThis.eventOn(globalThis.getButtonEvent('条目状态面板'), openEntryStatesModal);
            globalThis.eventOn(globalThis.getButtonEvent('保存当前状态'), promptAndSaveCurrentVersion);
            globalThis.eventOn(globalThis.getButtonEvent('切换条目显示过滤'), () => {
                if (!active) {
                    return;
                }
                ensureListObserver();
                const mode = cyclePromptManagerFilterMode();
                notify('info', `预设条目列表显示已切换为：${getFilterLabel(mode)}`);
            });
        }
    } catch {
        // ignore TavernHelper event errors
    }

    if (slashCommandRegistered) {
        return;
    }
    try {
        const ctx = getSTContext();
        const parser = ctx?.SlashCommandParser;
        const cmdCls = ctx?.SlashCommand;
        if (parser && cmdCls && typeof parser.addCommandObject === 'function' && typeof cmdCls.fromProps === 'function') {
            if (!parser.commands?.['entry-states']) {
                parser.addCommandObject(cmdCls.fromProps({
                    name: 'entry-states',
                    aliases: ['条目状态'],
                    helpString: '打开柏宝箱内置的预设条目状态管理悬浮面板',
                    callback: () => {
                        openEntryStatesModal();
                        return '';
                    },
                }));
                slashCommandRegistered = true;
            }
        }
    } catch {
        // ignore slash command registration errors
    }
}

// ==================== 4. 预设切换与开关点击捕获同步 ====================
function ensureSillyTavernPresetSyncedWithSelect() {
    try {
        const sel = document.getElementById('settings_preset_openai');
        if (!sel || !sel.options || sel.selectedIndex < 0) {
            return;
        }
        const domPresetName = (sel.options[sel.selectedIndex].textContent || '').trim();
        if (!domPresetName) {
            return;
        }

        const pm = getActivePresetManager();
        const activeSettings = pm?.getPresetList?.()?.settings;
        const activeKey = activeSettings?.preset_settings_openai;
        if (!activeKey) {
            return;
        }

        const listObj = pm?.getPresetList?.();
        const mappedVal = listObj?.preset_names && typeof listObj.preset_names === 'object' && !Array.isArray(listObj.preset_names)
            ? listObj.preset_names[domPresetName]
            : undefined;

        const isMatched = activeKey === domPresetName
            || (mappedVal !== undefined && String(activeKey) === String(mappedVal))
            || String(activeKey) === String(sel.value);

        if (!isMatched) {
            $('#settings_preset_openai').trigger('change');
        }
    } catch {
        // ignore sync check errors
    }
}

function handlePresetChangedEvent() {
    if (!active) {
        return;
    }
    if (presetSwitchTimer) {
        clearTimeout(presetSwitchTimer);
    }
    if (presetFollowupTimer1) {
        clearTimeout(presetFollowupTimer1);
    }
    if (presetFollowupTimer2) {
        clearTimeout(presetFollowupTimer2);
    }

    presetSwitchTimer = setTimeout(async () => {
        if (!active) {
            return;
        }
        ensureSillyTavernPresetSyncedWithSelect();
        const currentPreset = getLoadedPresetName();
        const isNewPreset = Boolean(currentPreset && currentPreset !== lastObservedPresetName);
        if (isNewPreset) {
            lastObservedPresetName = currentPreset;
        }

        refreshAllVisiblePanels(isNewPreset);
        syncPresetEffectiveTokenDisplays(true);

        if (isNewPreset && getSaveApiBindings() && getAutoSwitchPresetApi()) {
            const config = getPresetEntryStates(currentPreset);
            const curVer = config.currentVersion
                ? config.versions.find(v => v.id === config.currentVersion)
                : null;
            await syncApiForConfigAndVersion(config, curVer);
        }
    }, 60);

    presetFollowupTimer1 = setTimeout(() => {
        if (!active) {
            return;
        }
        refreshAllVisiblePanels(false);
        syncPresetEffectiveTokenDisplays(true);
    }, 220);

    presetFollowupTimer2 = setTimeout(() => {
        if (!active) {
            return;
        }
        refreshAllVisiblePanels(false);
        syncPresetEffectiveTokenDisplays(true);
    }, 520);
}

function ensurePanelVisibilityObserver() {
    if (!active || typeof globalThis.IntersectionObserver !== 'function') {
        return;
    }
    if (!panelIntersectionObserver) {
        panelIntersectionObserver = new globalThis.IntersectionObserver(
            entries => {
                if (!active) {
                    return;
                }
                for (let i = 0; i < entries.length; i += 1) {
                    if (entries[i].isIntersecting) {
                        ensureSillyTavernPresetSyncedWithSelect();
                        const cur = getLoadedPresetName();
                        const changed = Boolean(cur && (cur !== lastObservedPresetName || cur !== lastRenderedPresetName));
                        if (changed && cur) {
                            lastObservedPresetName = cur;
                        }
                        refreshAllVisiblePanels(changed);
                        break;
                    }
                }
            },
            { threshold: 0.01 },
        );
    }
    const panelEl = document.getElementById('st-native-entry-states-panel');
    if (panelEl && !panelEl.__esIntersectObserved) {
        panelEl.__esIntersectObserved = true;
        panelIntersectionObserver.observe(panelEl);
    }
    const containerEl = document.getElementById('openai_api-presets');
    if (containerEl && !containerEl.__esIntersectObserved) {
        containerEl.__esIntersectObserved = true;
        panelIntersectionObserver.observe(containerEl);
    }
}

function ensureSelectObserver() {
    if (!active) {
        return;
    }
    const sel = document.getElementById('settings_preset_openai');
    if (!sel || sel.__esSelectObserved) {
        return;
    }
    sel.__esSelectObserved = true;

    if (selectMutationObserver) {
        try {
            selectMutationObserver.disconnect();
        } catch {
            // ignore
        }
    }
    selectMutationObserver = new MutationObserver(() => {
        if (!active) {
            return;
        }
        const cur = getLoadedPresetName();
        if (cur && cur !== lastObservedPresetName) {
            handlePresetChangedEvent();
        }
    });
    selectMutationObserver.observe(sel, { attributes: true, childList: true, subtree: true });
}

function nativeCaptureChangeHandler(e) {
    if (!active) {
        return;
    }
    const target = e.target;
    if (target && target.id === 'settings_preset_openai') {
        handlePresetChangedEvent();
    }
}

function forceSyncSinglePromptEntryToggle(promptId, desiredEnabled, clickedRow, clickedToggle) {
    if (!promptId) {
        return;
    }
    try {
        const nextEn = Boolean(desiredEnabled);
        const pm = getActivePresetManager();
        const activeSettings = pm?.getPresetList?.()?.settings;
        const oaiPm = getPromptManagerInstance();

        const updateOrderList = orderArr => {
            if (!Array.isArray(orderArr)) {
                return;
            }
            let found = false;
            for (let i = 0; i < orderArr.length; i += 1) {
                if (orderArr[i] && orderArr[i].identifier === promptId) {
                    orderArr[i].enabled = nextEn;
                    found = true;
                }
            }
            if (!found) {
                orderArr.push({ identifier: promptId, enabled: nextEn });
            }
        };

        if (Array.isArray(activeSettings?.prompt_order)) {
            for (let i = 0; i < activeSettings.prompt_order.length; i += 1) {
                if (activeSettings.prompt_order[i] && Array.isArray(activeSettings.prompt_order[i].order)) {
                    updateOrderList(activeSettings.prompt_order[i].order);
                }
            }
        }

        if (oaiPm) {
            if (Array.isArray(oaiPm.serviceSettings?.prompt_order)) {
                for (let i = 0; i < oaiPm.serviceSettings.prompt_order.length; i += 1) {
                    if (oaiPm.serviceSettings.prompt_order[i] && Array.isArray(oaiPm.serviceSettings.prompt_order[i].order)) {
                        updateOrderList(oaiPm.serviceSettings.prompt_order[i].order);
                    }
                }
            }
            if (typeof oaiPm.getPromptOrderForCharacter === 'function' && oaiPm.activeCharacter) {
                const activeOrder = oaiPm.getPromptOrderForCharacter(oaiPm.activeCharacter);
                if (Array.isArray(activeOrder)) {
                    updateOrderList(activeOrder);
                }
            }
        }

        const vueMgr = getPresetVuePromptListManagerState();
        if (Array.isArray(vueMgr?.state?.items)) {
            const liveEntry = oaiPm && typeof oaiPm.getPromptOrderEntry === 'function' && oaiPm.activeCharacter
                ? oaiPm.getPromptOrderEntry(oaiPm.activeCharacter, promptId)
                : null;
            const syncItem = item => {
                if (!item) {
                    return;
                }
                const pid = item.id || item.identifier || item.prompt?.identifier || item.orderEntry?.identifier;
                if (pid !== promptId) {
                    return;
                }
                item.enabled = nextEn;
                if (liveEntry) {
                    item.orderEntry = liveEntry;
                }
                if (item.orderEntry && typeof item.orderEntry === 'object') {
                    item.orderEntry.enabled = nextEn;
                }
            };
            for (let i = 0; i < vueMgr.state.items.length; i += 1) {
                const entry = vueMgr.state.items[i];
                if (!entry) {
                    continue;
                }
                if (entry.type === 'prompt') {
                    syncItem(entry);
                } else if ((entry.type === 'group' || entry.type === 'favorites') && Array.isArray(entry.children)) {
                    for (let j = 0; j < entry.children.length; j += 1) {
                        syncItem(entry.children[j]);
                    }
                }
            }
        }

        const listRoot = document.getElementById('completion_prompt_manager_list');
        if (listRoot) {
            const rows = listRoot.querySelectorAll(`li.completion_prompt_manager_prompt[data-pm-identifier="${CSS.escape(promptId)}"]`);
            for (let i = 0; i < rows.length; i += 1) {
                const r = rows[i];
                r.classList.toggle('completion_prompt_manager_prompt_disabled', !nextEn);
                const t = r.querySelector('.prompt-manager-toggle-action, .prompt_manager_prompt_toggle');
                if (t) {
                    t.classList.toggle('fa-toggle-on', nextEn);
                    t.classList.toggle('fa-toggle-off', !nextEn);
                    t.classList.toggle('disabled', !nextEn);
                }
            }
        } else if (clickedRow && clickedToggle) {
            clickedRow.classList.toggle('completion_prompt_manager_prompt_disabled', !nextEn);
            clickedToggle.classList.toggle('fa-toggle-on', nextEn);
            clickedToggle.classList.toggle('fa-toggle-off', !nextEn);
            clickedToggle.classList.toggle('disabled', !nextEn);
        }

        saveSettingsDebounced();
    } catch {
        // ignore fallback toggle errors
    }
}

function nativeCaptureToggleClickHandler(e) {
    if (!active) {
        return;
    }
    const target = e.target;
    if (!target || typeof target.closest !== 'function') {
        return;
    }
    const hit = target.closest(
        '#completion_prompt_manager_list .bai-bai-preset-group-enable-toggle, '
        + '#completion_prompt_manager_list .prompt-manager-toggle-action, '
        + '#completion_prompt_manager_list .prompt_manager_prompt_toggle, '
        + '#completion_prompt_manager_list .bai-bai-preset-group-toggle, '
        + '#completion_prompt_manager_list .bai-bai-preset-group-action-button, '
        + '#completion_prompt_manager_list input[type="checkbox"]',
    );
    if (!hit) {
        return;
    }

    const entryToggle = target.closest(
        '#completion_prompt_manager_list .prompt-manager-toggle-action, #completion_prompt_manager_list .prompt_manager_prompt_toggle',
    );
    const entryRow = entryToggle ? entryToggle.closest('li.completion_prompt_manager_prompt') : null;
    const promptId = entryRow ? (entryRow.getAttribute('data-pm-identifier') || entryRow.getAttribute('data-identifier') || '') : '';
    const wasEnabled = entryToggle && entryRow
        ? entryToggle.classList.contains('fa-toggle-on') && !entryRow.classList.contains('completion_prompt_manager_prompt_disabled')
        : null;

    if (entryToggle && entryRow && promptId && wasEnabled !== null) {
        setTimeout(() => {
            if (!active || entryRow.classList.contains('bai-bai-preset-prompt-actions-open')) {
                return;
            }
            const vueMgr = getPresetVuePromptListManagerState();
            if (vueMgr?.state?.rangeSelection?.active) {
                return;
            }
            const nowEnabled = entryToggle.classList.contains('fa-toggle-on')
                && !entryRow.classList.contains('completion_prompt_manager_prompt_disabled');
            if (nowEnabled === wasEnabled) {
                forceSyncSinglePromptEntryToggle(promptId, !wasEnabled, entryRow, entryToggle);
            }
        }, 0);
    }

    setTimeout(() => {
        if (!active) {
            return;
        }
        updateLiveSummaryDomInPlace(false);
        if (getFilterMode() !== 'all') {
            applyPromptManagerFilterMode(getFilterMode());
        }
    }, 35);

    setTimeout(() => {
        if (!active) {
            return;
        }
        updateLiveSummaryDomInPlace(false);
    }, 300);
}

function bindHostEventListeners() {
    lastObservedPresetName = getLoadedPresetName() || '';

    $(document)
        .off('change.esPresetWatch', '#settings_preset_openai')
        .on('change.esPresetWatch', '#settings_preset_openai', handlePresetChangedEvent);
    document.removeEventListener('change', nativeCaptureChangeHandler, true);
    document.addEventListener('change', nativeCaptureChangeHandler, true);

    $(document)
        .off('click.esDrawerWatch', '#ai-config-button, #leftNavDrawerIcon, .drawer-toggle')
        .on('click.esDrawerWatch', '#ai-config-button, #leftNavDrawerIcon, .drawer-toggle', () => {
            if (!active) {
                return;
            }
            setTimeout(() => {
                if (!active) {
                    return;
                }
                ensureNativePanelInjected();
                ensureSillyTavernPresetSyncedWithSelect();
                const cur = getLoadedPresetName();
                const changed = Boolean(cur && (cur !== lastObservedPresetName || cur !== lastRenderedPresetName));
                if (changed) {
                    handlePresetChangedEvent();
                } else {
                    refreshAllVisiblePanels(false);
                }
            }, 50);
        });

    document.removeEventListener('click', nativeCaptureToggleClickHandler, true);
    document.addEventListener('click', nativeCaptureToggleClickHandler, true);

    unbindEventSourceListeners();
    try {
        if (eventSource && typeof eventSource.on === 'function') {
            const register = (evt, fn) => {
                if (!evt) {
                    return;
                }
                eventSource.on(evt, fn);
                eventSourceBindings.push({ evt, fn });
            };
            register(event_types?.OAI_PRESET_CHANGED_BEFORE || 'oai_preset_changed_before', handlePresetChangedEvent);
            register(event_types?.OAI_PRESET_CHANGED_AFTER || 'oai_preset_changed_after', handlePresetChangedEvent);
            register('preset_changed', handlePresetChangedEvent);
            register(event_types?.SETTINGS_UPDATED || 'settings_updated', () => {
                if (!active) {
                    return;
                }
                const cur = getLoadedPresetName();
                if (cur && cur !== lastObservedPresetName) {
                    handlePresetChangedEvent();
                } else {
                    updateLiveSummaryDomInPlace(false);
                }
            });
            register(event_types?.CHAT_CHANGED || 'chat_changed', handlePresetChangedEvent);
            register('chatLoaded', handlePresetChangedEvent);
        }
    } catch {
        // ignore eventSource binding errors
    }

    if (externalWatchdogTimer) {
        clearInterval(externalWatchdogTimer);
    }
    externalWatchdogTimer = setInterval(() => {
        if (!active) {
            return;
        }
        cleanupStandaloneIfPresent();
        ensureNativePanelInjected();
        syncWandMenuEntry();
        ensureSelectObserver();
        ensureListObserver();
        const cur = getLoadedPresetName();
        if (cur && (cur !== lastObservedPresetName || (isNativePanelExpanded($('#st-native-entry-states-panel')) && cur !== lastRenderedPresetName))) {
            handlePresetChangedEvent();
        }
    }, 800);
}

function unbindEventSourceListeners() {
    if (!eventSourceBindings.length) {
        return;
    }
    for (const { evt, fn } of eventSourceBindings) {
        try {
            if (typeof eventSource?.removeListener === 'function') {
                eventSource.removeListener(evt, fn);
            } else if (typeof eventSource?.off === 'function') {
                eventSource.off(evt, fn);
            }
        } catch {
            // ignore
        }
    }
    eventSourceBindings = [];
}

function cleanupStandaloneIfPresent() {
    if (typeof globalThis.__EntryStatesStandaloneCleanup === 'function') {
        try {
            globalThis.__EntryStatesStandaloneCleanup();
            delete globalThis.__EntryStatesStandaloneCleanup;
            console.debug(`${LOG_PREFIX} Cleaned up legacy standalone EntryStates script in favor of built-in module.`);
        } catch {
            // ignore cleanup errors
        }
    }
}

// ==================== 安装与零残留卸载 ====================
function removePresetEntryStates() {
    active = false;
    lastNativeFingerprint = '';
    lastModalFingerprint = '';

    if (initTimer) {
        clearInterval(initTimer);
        initTimer = null;
    }
    if (externalWatchdogTimer) {
        clearInterval(externalWatchdogTimer);
        externalWatchdogTimer = null;
    }
    if (presetSwitchTimer) {
        clearTimeout(presetSwitchTimer);
        presetSwitchTimer = null;
    }
    if (presetFollowupTimer1) {
        clearTimeout(presetFollowupTimer1);
        presetFollowupTimer1 = null;
    }
    if (presetFollowupTimer2) {
        clearTimeout(presetFollowupTimer2);
        presetFollowupTimer2 = null;
    }
    if (tokenAutoRefreshTimer) {
        clearTimeout(tokenAutoRefreshTimer);
        tokenAutoRefreshTimer = null;
    }

    if (panelIntersectionObserver) {
        try {
            panelIntersectionObserver.disconnect();
        } catch {
            // ignore
        }
        panelIntersectionObserver = null;
    }
    if (selectMutationObserver) {
        try {
            selectMutationObserver.disconnect();
        } catch {
            // ignore
        }
        selectMutationObserver = null;
    }
    if (listMutationObserver) {
        try {
            listMutationObserver.disconnect();
        } catch {
            // ignore
        }
        listMutationObserver = null;
    }

    const selEl = document.getElementById('settings_preset_openai');
    if (selEl) {
        delete selEl.__esSelectObserved;
    }
    const panelEl = document.getElementById('st-native-entry-states-panel');
    if (panelEl) {
        delete panelEl.__esIntersectObserved;
    }
    const containerEl = document.getElementById('openai_api-presets');
    if (containerEl) {
        delete containerEl.__esIntersectObserved;
    }
    const listRoot = document.getElementById('completion_prompt_manager_list');
    if (listRoot) {
        delete listRoot.__esObserved;
    }

    clearPromptManagerFilterDom();
    document.removeEventListener('change', nativeCaptureChangeHandler, true);
    document.removeEventListener('click', nativeCaptureToggleClickHandler, true);
    $(document).off('.esPresetWatch').off('.esDrawerWatch');
    unbindEventSourceListeners();
    uninstallSavePresetHook();

    $('#st-native-entry-states-panel').remove();
    $('#st-entry-states-floating-modal').remove();
    $('#st-es-wand-item').remove();
    $('#st-native-entry-states-styles').remove();
}

function applyPresetEntryStates() {
    if (!isEntryStatesEnabled()) {
        removePresetEntryStates();
        return;
    }

    cleanupStandaloneIfPresent();

    if (active) {
        ensureNativePanelInjected();
        syncWandMenuEntry();
        refreshAllVisiblePanels(true);
        return;
    }

    active = true;
    lastNativeFingerprint = '';
    lastModalFingerprint = '';

    installSavePresetHook();
    ensureListObserver();
    ensureSelectObserver();
    ensureNativePanelInjected();
    syncWandMenuEntry();
    registerEntryStatesCommandsAndBridge();
    bindHostEventListeners();

    let initAttempts = 0;
    if (initTimer) {
        clearInterval(initTimer);
    }
    initTimer = setInterval(() => {
        if (!active) {
            clearInterval(initTimer);
            initTimer = null;
            return;
        }
        initAttempts += 1;
        cleanupStandaloneIfPresent();
        installSavePresetHook();
        ensureListObserver();
        ensureSelectObserver();
        if (!lastObservedPresetName) {
            lastObservedPresetName = getLoadedPresetName() || '';
        }
        const okPanel = ensureNativePanelInjected();
        const okWand = !isWandMenuEnabled() || syncWandMenuEntry();
        registerEntryStatesCommandsAndBridge();
        syncPresetEffectiveTokenDisplays(true);
        if ((okPanel && okWand) || initAttempts >= 15) {
            clearInterval(initTimer);
            initTimer = null;
        }
    }, 600);
}

function bindPresetEntryStatesSettings() {
    const syncDetailsVisibility = () => {
        $('#bai_bai_toolkit_preset_entry_states_details').toggle(settings.presetEntryStatesEnabled !== false);
    };

    $('#bai_bai_toolkit_preset_entry_states_enabled')
        .prop('checked', settings.presetEntryStatesEnabled !== false)
        .on('input', function () {
            settings.presetEntryStatesEnabled = Boolean($(this).prop('checked'));
            savePresetOptimizationSettings?.();
            syncDetailsVisibility();
            applyPresetEntryStates();
        });

    $('#bai_bai_toolkit_preset_entry_states_wand_enabled')
        .prop('checked', settings.presetEntryStatesWandMenuEnabled !== false)
        .on('input', function () {
            settings.presetEntryStatesWandMenuEnabled = Boolean($(this).prop('checked'));
            savePresetOptimizationSettings?.();
            syncWandMenuEntry();
        });

    $('#bai_bai_toolkit_preset_entry_states_wb_enabled')
        .prop('checked', getSaveWorldBindings())
        .on('input', function () {
            setSaveWorldBindings($(this).prop('checked'));
            $('.es-wb-toggle-btn').text(getSaveWorldBindings() ? '世界书:启用' : '世界书:暂停');
            refreshAllVisiblePanels(true);
        });

    $('#bai_bai_toolkit_preset_entry_states_api_enabled')
        .prop('checked', getSaveApiBindings())
        .on('input', function () {
            setSaveApiBindings($(this).prop('checked'));
            $('.es-api-toggle-btn').text(getSaveApiBindings() ? 'API:启用' : 'API:暂停');
            refreshAllVisiblePanels(true);
        });

    $('#bai_bai_toolkit_preset_entry_states_auto_api_enabled')
        .prop('checked', getAutoSwitchPresetApi())
        .on('input', function () {
            setAutoSwitchPresetApi($(this).prop('checked'));
            $('.es-auto-preset-api-checkbox').prop('checked', getAutoSwitchPresetApi());
            refreshAllVisiblePanels(true);
        });

    $('#bai_bai_toolkit_preset_entry_states_api_provider')
        .val(getApiProvider())
        .on('change', function () {
            setApiProvider($(this).val());
            refreshAllVisiblePanels(true);
        });

    $('#bai_bai_toolkit_preset_entry_states_open_modal')
        .on('click', () => {
            openEntryStatesModal();
        });

    syncDetailsVisibility();
}

export {
    applyPresetEntryStates,
    bindPresetEntryStatesSettings,
    openEntryStatesModal,
    removePresetEntryStates,
};
