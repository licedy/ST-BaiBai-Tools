// 预设升级迁移（1.2 -> 1.3 一键继承缝入/开关/内容修改）+ 自动静默留底
import { event_types, eventSource } from '@sillytavern/script';
import { t } from '@sillytavern/scripts/i18n';
import { oai_settings, promptManager } from '@sillytavern/scripts/openai';
import { getPresetManager } from '@sillytavern/scripts/preset-manager';
import { escapeHtml } from '@sillytavern/scripts/utils';
import {
    OPENAI_PRESET_SELECT_SELECTOR,
    PRESET_UPGRADE_BASELINE_KEY,
    PRESET_UPGRADE_BASELINE_MAX_COUNT,
    PRESET_UPGRADE_BASELINE_STORE,
    PRESET_UPGRADE_MIGRATE_STATE_KEY,
    PRESET_UPGRADE_MIGRATE_STYLE_ID,
    refreshPromptManagerTokensDebounced,
} from './constants.js';
import { getPresetGlobalPromptLibraryDatabase } from './globalLibrary.js';
import { getPresetPromptGroupState, savePresetPromptGroupSettings } from './groupState.js';
import { createUniquePresetPromptIdentifier, refreshPresetPromptListAfterCopy } from './listActions.js';
import {
    flushPendingPresetPromptChanges,
    markOpenAiPresetSavePending,
    markPresetPromptServiceSettingsSavePending,
} from './pendingChanges.js';
import { LOG_PREFIX, extensionState, settings } from './state.js';
import {
    buildPresetUpgradeMigrationPlan,
    compactBaselineSnapshot,
    compactBaselinesMap,
    createPresetSnapshot,
    scorePresetCandidateSimilarity,
} from './upgradeMigrateCore.js';
import { syncPresetVuePromptListManagerState } from './vueList.js';

function getUpgradeMigrateState() {
    if (!extensionState[PRESET_UPGRADE_MIGRATE_STATE_KEY] || typeof extensionState[PRESET_UPGRADE_MIGRATE_STATE_KEY] !== 'object') {
        extensionState[PRESET_UPGRADE_MIGRATE_STATE_KEY] = {
            installed: false,
            eventBindings: [],
            selectChangeHandler: null,
            captureTimer: null,
            baselinesCache: null,
            baselinesLoadPromise: null,
            baselinesSavePromise: null,
            activeModalClose: null,
        };
    }
    return extensionState[PRESET_UPGRADE_MIGRATE_STATE_KEY];
}

function isPresetUpgradeMigrateEnabled() {
    return settings.presetUpgradeMigrateEnabled !== false;
}

function getCurrentOpenAiPresetName() {
    return String(oai_settings?.preset_settings_openai || '').trim();
}

function getAllOpenAiPresetNames() {
    const presetManager = getPresetManager('openai');
    if (!presetManager) {
        return [];
    }

    try {
        const list = presetManager.getAllPresets?.();
        if (Array.isArray(list)) {
            return list
                .map(name => String(name ?? '').trim())
                .filter(Boolean);
        }
    } catch {
        // fallback to DOM options
    }

    const select = document.querySelector(OPENAI_PRESET_SELECT_SELECTOR);
    if (select instanceof HTMLSelectElement) {
        return [...select.options]
            .map(option => String(option.textContent || option.value || '').trim())
            .filter(Boolean);
    }

    return [];
}

function getOpenAiPresetDataByName(presetName) {
    const name = String(presetName || '').trim();
    if (!name) {
        return null;
    }

    const presetManager = getPresetManager('openai');
    if (!presetManager) {
        return null;
    }

    try {
        const preset = presetManager.getCompletionPresetByName?.(name);
        if (preset && typeof preset === 'object') {
            return preset;
        }
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to read OpenAI preset "${name}"`, error);
    }

    return null;
}

function buildLiveCurrentPresetSnapshot() {
    const presetName = getCurrentOpenAiPresetName();
    if (!presetName) {
        return null;
    }

    const prompts = Array.isArray(promptManager?.serviceSettings?.prompts)
        ? promptManager.serviceSettings.prompts
        : Array.isArray(oai_settings?.prompts)
            ? oai_settings.prompts
            : null;
    const order = promptManager?.activeCharacter
        ? promptManager.getPromptOrderForCharacter?.(promptManager.activeCharacter)
        : null;

    if (Array.isArray(prompts) && Array.isArray(order) && order.length > 0) {
        const groupState = getPresetPromptGroupState();
        return createPresetSnapshot(
            { prompts, order },
            { presetName, groupState, capturedAt: Date.now() },
        );
    }

    const presetData = getOpenAiPresetDataByName(presetName);
    if (!presetData) {
        return null;
    }

    return createPresetSnapshot(presetData, { presetName, capturedAt: Date.now() });
}

function buildPresetSnapshotByName(presetName) {
    const name = String(presetName || '').trim();
    if (!name) {
        return null;
    }

    if (name === getCurrentOpenAiPresetName()) {
        return buildLiveCurrentPresetSnapshot();
    }

    const presetData = getOpenAiPresetDataByName(name);
    if (!presetData) {
        return null;
    }

    return createPresetSnapshot(presetData, { presetName: name, capturedAt: Date.now() });
}

function normalizeBaselinesMap(raw) {
    return compactBaselinesMap(raw);
}

function pruneBaselinesMap(map) {
    const entries = Object.entries(map);
    if (entries.length <= PRESET_UPGRADE_BASELINE_MAX_COUNT) {
        return map;
    }

    entries.sort((a, b) => {
        const timeA = Number(a[1]?.lastUsedAt || a[1]?.capturedAt || 0);
        const timeB = Number(b[1]?.lastUsedAt || b[1]?.capturedAt || 0);
        return timeB - timeA;
    });

    const next = {};
    for (const [key, value] of entries.slice(0, PRESET_UPGRADE_BASELINE_MAX_COUNT)) {
        next[key] = value;
    }
    return next;
}

async function loadPresetUpgradeBaselines({ force = false } = {}) {
    const state = getUpgradeMigrateState();
    if (!force && state.baselinesCache) {
        return state.baselinesCache;
    }
    if (!force && state.baselinesLoadPromise) {
        return state.baselinesLoadPromise;
    }

    state.baselinesLoadPromise = (async () => {
        try {
            const database = await getPresetGlobalPromptLibraryDatabase({ auto: true });
            const result = await database.get(PRESET_UPGRADE_BASELINE_STORE, PRESET_UPGRADE_BASELINE_KEY);
            const map = normalizeBaselinesMap(result?.exists ? result.value : {});
            state.baselinesCache = map;
            return map;
        } catch (error) {
            console.debug(`${LOG_PREFIX} Failed to load preset upgrade baselines`, error);
            state.baselinesCache = {};
            return state.baselinesCache;
        } finally {
            state.baselinesLoadPromise = null;
        }
    })();

    return state.baselinesLoadPromise;
}

async function mutatePresetUpgradeBaselines(mutator) {
    const state = getUpgradeMigrateState();
    const prev = state.baselinesSavePromise || Promise.resolve();
    const run = async () => {
        const current = await loadPresetUpgradeBaselines({ force: false });
        const draft = { ...current };
        const changed = await mutator(draft);
        if (changed === false) {
            return draft;
        }

        const pruned = pruneBaselinesMap(draft);
        const database = await getPresetGlobalPromptLibraryDatabase({ auto: true });
        await database.set(PRESET_UPGRADE_BASELINE_STORE, PRESET_UPGRADE_BASELINE_KEY, pruned);
        state.baselinesCache = pruned;
        return pruned;
    };

    const nextPromise = prev.then(run, run);
    const tracked = nextPromise.finally(() => {
        if (state.baselinesSavePromise === tracked) {
            state.baselinesSavePromise = null;
        }
    });
    state.baselinesSavePromise = tracked;
    return tracked;
}

async function captureBaselineForPreset(presetName, { forceOverwrite = false, snapshotOverride = null } = {}) {
    const name = String(presetName || '').trim();
    if (!name || !isPresetUpgradeMigrateEnabled()) {
        return false;
    }

    const baselines = await loadPresetUpgradeBaselines();
    if (!forceOverwrite && baselines[name]) {
        return false;
    }

    const snapshot = snapshotOverride || buildPresetSnapshotByName(name);
    if (!snapshot || !Array.isArray(snapshot.entries) || snapshot.entries.length === 0) {
        return false;
    }

    const compactSnapshot = compactBaselineSnapshot({
        ...snapshot,
        presetName: name,
        capturedAt: Date.now(),
        lastUsedAt: Date.now(),
    }, name);

    if (!compactSnapshot) {
        return false;
    }

    try {
        await mutatePresetUpgradeBaselines(draft => {
            if (!forceOverwrite && draft[name]) {
                return false;
            }
            draft[name] = compactSnapshot;
            return true;
        });
        console.debug(`${LOG_PREFIX} Captured compact preset baseline snapshot for "${name}" (${compactSnapshot.entries.length} entries)`);
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to save preset baseline for "${name}"`, error);
        return false;
    }
}

function scheduleSilentCurrentPresetBaselineCapture(delayMs = 240) {
    if (!isPresetUpgradeMigrateEnabled()) {
        return;
    }

    const state = getUpgradeMigrateState();
    clearTimeout(state.captureTimer);
    state.captureTimer = setTimeout(() => {
        state.captureTimer = null;
        if (!isPresetUpgradeMigrateEnabled()) {
            return;
        }
        const presetName = getCurrentOpenAiPresetName();
        if (presetName) {
            void captureBaselineForPreset(presetName, { forceOverwrite: false });
        }
    }, delayMs);
}

function handlePresetImportedForBaseline(payload) {
    if (!isPresetUpgradeMigrateEnabled()) {
        return;
    }

    const apiId = typeof payload === 'object' ? String(payload?.apiId || payload?.type || '').toLowerCase() : '';
    if (apiId && apiId !== 'openai') {
        return;
    }

    const importedName = typeof payload === 'string'
        ? payload.trim()
        : String(payload?.name || payload?.presetName || '').trim();

    if (importedName) {
        setTimeout(() => {
            void captureBaselineForPreset(importedName, { forceOverwrite: true });
        }, 120);
    } else {
        scheduleSilentCurrentPresetBaselineCapture(300);
    }
}

function handlePresetDeletedForBaseline(payload) {
    const apiId = typeof payload === 'object' ? String(payload?.apiId || payload?.type || '').toLowerCase() : '';
    if (apiId && apiId !== 'openai') {
        return;
    }

    const deletedName = typeof payload === 'string'
        ? payload.trim()
        : String(payload?.name || payload?.presetName || '').trim();
    if (!deletedName) {
        return;
    }

    void mutatePresetUpgradeBaselines(draft => {
        if (!Object.prototype.hasOwnProperty.call(draft, deletedName)) {
            return false;
        }
        delete draft[deletedName];
        return true;
    }).catch(() => {});
}

function handlePresetRenamedForBaseline(payload) {
    const apiId = typeof payload === 'object' ? String(payload?.apiId || payload?.type || '').toLowerCase() : '';
    if (apiId && apiId !== 'openai') {
        return;
    }

    const oldName = String(payload?.oldName || payload?.previousName || '').trim();
    const newName = String(payload?.newName || payload?.name || '').trim();
    if (!oldName || !newName || oldName === newName) {
        return;
    }

    void mutatePresetUpgradeBaselines(draft => {
        if (!draft[oldName]) {
            return false;
        }
        draft[newName] = { ...draft[oldName], presetName: newName, lastUsedAt: Date.now() };
        delete draft[oldName];
        return true;
    }).catch(() => {});
}

function applyPresetUpgradeMigrate() {
    const state = getUpgradeMigrateState();

    if (!isPresetUpgradeMigrateEnabled()) {
        uninstallPresetUpgradeMigrate();
        syncPresetVuePromptListManagerState();
        return;
    }

    if (!state.installed) {
        const bindEvent = (eventName, handler) => {
            if (eventName && typeof eventSource?.on === 'function') {
                eventSource.on(eventName, handler);
                state.eventBindings.push({ eventName, handler });
            }
        };

        const onPresetChanged = () => scheduleSilentCurrentPresetBaselineCapture(240);
        bindEvent(event_types?.APP_READY, onPresetChanged);
        bindEvent(event_types?.OAI_PRESET_CHANGED_AFTER, onPresetChanged);
        bindEvent(event_types?.PRESET_CHANGED, onPresetChanged);
        bindEvent(event_types?.PRESET_IMPORTED, handlePresetImportedForBaseline);
        bindEvent(event_types?.PRESET_DELETED, handlePresetDeletedForBaseline);
        bindEvent(event_types?.PRESET_RENAMED, handlePresetRenamedForBaseline);

        const selectChangeHandler = event => {
            const target = event?.target;
            if (target instanceof Element && target.matches(OPENAI_PRESET_SELECT_SELECTOR)) {
                scheduleSilentCurrentPresetBaselineCapture(320);
            }
        };
        document.addEventListener('change', selectChangeHandler, true);
        state.selectChangeHandler = selectChangeHandler;
        state.installed = true;
    }

    scheduleSilentCurrentPresetBaselineCapture(400);
    syncPresetVuePromptListManagerState();
}

function uninstallPresetUpgradeMigrate() {
    const state = getUpgradeMigrateState();
    clearTimeout(state.captureTimer);
    state.captureTimer = null;

    for (const binding of state.eventBindings || []) {
        eventSource?.removeListener?.(binding.eventName, binding.handler);
    }
    state.eventBindings = [];

    if (state.selectChangeHandler) {
        document.removeEventListener('change', state.selectChangeHandler, true);
        state.selectChangeHandler = null;
    }

    if (typeof state.activeModalClose === 'function') {
        state.activeModalClose();
    }

    document.getElementById(PRESET_UPGRADE_MIGRATE_STYLE_ID)?.remove();
    state.installed = false;
}

function resolveUpgradeMigrateThemeTokens() {
    let isLight = false;
    let bodyColor = '';

    try {
        const probe = document.querySelector('#left-nav-panel, #completion_prompt_manager, .drawer-content') || document.body;
        const computed = probe ? getComputedStyle(probe) : null;
        bodyColor = computed?.color || '';
        const bgCandidate = getComputedStyle(document.documentElement).getPropertyValue('--SmartThemeBlurTintColor').trim()
            || computed?.backgroundColor
            || '';
        const rgbMatch = bgCandidate.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
        if (rgbMatch) {
            const r = Number(rgbMatch[1]);
            const g = Number(rgbMatch[2]);
            const b = Number(rgbMatch[3]);
            const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
            isLight = luminance > 0.58;
        } else if (bodyColor) {
            const textMatch = bodyColor.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
            if (textMatch) {
                const lum = (0.299 * Number(textMatch[1]) + 0.587 * Number(textMatch[2]) + 0.114 * Number(textMatch[3])) / 255;
                isLight = lum < 0.45;
            }
        }
    } catch {
        // fallback to dark defaults
    }

    if (isLight) {
        return {
            bg: '#f7f7f9',
            surface: '#efeff3',
            cardBg: '#ffffff',
            text: '#1f2329',
            border: 'rgba(31, 35, 41, 0.16)',
            diffBg: '#f2f3f6',
            delText: '#b42318',
            delBg: 'rgba(217, 45, 32, 0.14)',
            addText: '#067647',
            addBg: 'rgba(16, 185, 129, 0.15)',
        };
    }

    return {
        bg: '#1c1f26',
        surface: '#242833',
        cardBg: '#222630',
        text: '#eceef2',
        border: 'rgba(255, 255, 255, 0.16)',
        diffBg: '#14171d',
        delText: '#ff9494',
        delBg: 'rgba(232, 102, 102, 0.16)',
        addText: '#7ee2a8',
        addBg: 'rgba(74, 184, 122, 0.16)',
    };
}

function ensureUpgradeMigrateStyles() {
    if (document.getElementById(PRESET_UPGRADE_MIGRATE_STYLE_ID)) {
        return;
    }

    const style = document.createElement('style');
    style.id = PRESET_UPGRADE_MIGRATE_STYLE_ID;
    style.textContent = `
.bbt-um-backdrop {
    position: fixed;
    inset: 0;
    z-index: 9992;
    background: rgba(0, 0, 0, 0.56);
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 10px;
    box-sizing: border-box;
    overscroll-behavior: contain;
}
.bbt-um-dialog {
    width: min(680px, 100%);
    max-height: min(88vh, 800px);
    max-height: min(88dvh, 800px);
    display: flex;
    flex-direction: column;
    background: var(--bbt-um-bg, #1c1f26);
    color: var(--bbt-um-text, #eceef2);
    border: 1px solid var(--bbt-um-border, rgba(255, 255, 255, 0.16));
    border-radius: 10px;
    box-shadow: 0 18px 46px rgba(0, 0, 0, 0.45);
    overflow: hidden;
    font-size: 13px;
}
.bbt-um-header {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 11px 14px;
    border-bottom: 1px solid var(--bbt-um-border, rgba(255, 255, 255, 0.14));
}
.bbt-um-title {
    font-size: 14.5px;
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.bbt-um-controls {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 9px 14px;
    border-bottom: 1px solid var(--bbt-um-border, rgba(255, 255, 255, 0.12));
    background: var(--bbt-um-surface, rgba(128, 128, 145, 0.08));
}
.bbt-um-control-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
}
.bbt-um-controls label,
.bbt-um-control-label {
    font-weight: 600;
    white-space: nowrap;
}
.bbt-um-select {
    flex: 1 1 190px;
    min-width: 0;
    margin: 0 !important;
}
.bbt-um-mode-switch {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px;
    border-radius: 7px;
    border: 1px solid var(--bbt-um-border, rgba(255, 255, 255, 0.16));
    background: var(--bbt-um-card-bg, rgba(0, 0, 0, 0.14));
}
.bbt-um-mode-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 10px;
    border: 1px solid transparent;
    border-radius: 5px;
    background: transparent;
    color: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    opacity: 0.78;
    transition: background-color 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
}
.bbt-um-mode-btn:hover:not(:disabled) {
    opacity: 1;
    background: rgba(128, 128, 145, 0.14);
}
.bbt-um-mode-btn.is-active[data-compare-mode="three-way"] {
    opacity: 1;
    background: rgba(16, 185, 129, 0.18);
    border-color: rgba(16, 185, 129, 0.5);
}
.bbt-um-mode-btn.is-active[data-compare-mode="two-way"] {
    opacity: 1;
    background: rgba(217, 148, 30, 0.2);
    border-color: rgba(217, 148, 30, 0.55);
}
.bbt-um-mode-btn:disabled {
    opacity: 0.38;
    cursor: not-allowed;
}
.bbt-um-status {
    flex: 0 0 auto;
    margin: 8px 14px 0;
    padding: 8px 10px;
    border-radius: 7px;
    font-size: 12px;
    line-height: 1.5;
    border: 1px solid var(--bbt-um-border, rgba(255, 255, 255, 0.14));
    background: var(--bbt-um-surface, rgba(128, 128, 145, 0.09));
}
.bbt-um-status.is-threeway {
    border-color: rgba(16, 185, 129, 0.45);
    background: rgba(16, 185, 129, 0.12);
}
.bbt-um-status.is-twoway {
    border-color: rgba(217, 148, 30, 0.45);
    background: rgba(217, 148, 30, 0.12);
}
.bbt-um-inline-action {
    margin-left: 6px;
    vertical-align: baseline;
    font-weight: 600;
}
.bbt-um-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
    touch-action: pan-y;
    -webkit-overflow-scrolling: touch;
    padding: 10px 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
}
.bbt-um-section {
    flex: 0 0 auto;
    border: 1px solid var(--bbt-um-border, rgba(255, 255, 255, 0.14));
    border-radius: 8px;
    background: var(--bbt-um-card-bg, transparent);
    overflow: hidden;
}
.bbt-um-section.is-conflict {
    border-color: rgba(232, 102, 102, 0.55);
}
.bbt-um-section.is-collapsed .bbt-um-list {
    display: none;
}
.bbt-um-section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 10px;
    background: var(--bbt-um-surface, rgba(128, 128, 145, 0.1));
    font-weight: 700;
    font-size: 12.5px;
    user-select: none;
}
.bbt-um-section-title-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: 1 1 auto;
    min-width: 0;
    cursor: pointer;
}
.bbt-um-section-chevron {
    font-size: 11px;
    opacity: 0.72;
    transition: transform 0.15s ease;
    width: 12px;
    text-align: center;
}
.bbt-um-section.is-collapsed .bbt-um-section-chevron {
    transform: rotate(-90deg);
}
.bbt-um-section-head-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
}
.bbt-um-mini-btn {
    font-size: 11.5px;
    padding: 2px 8px;
    border-radius: 4px;
    border: 1px solid var(--bbt-um-border, rgba(255, 255, 255, 0.2));
    background: var(--bbt-um-card-bg, transparent);
    color: inherit;
    cursor: pointer;
}
.bbt-um-list {
    display: flex;
    flex-direction: column;
}
.bbt-um-row {
    padding: 8px 10px;
    border-top: 1px solid var(--bbt-um-border, rgba(128, 128, 145, 0.16));
    display: flex;
    flex-direction: column;
    gap: 5px;
}
.bbt-um-row-main {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    cursor: pointer;
}
.bbt-um-row-main input[type="checkbox"] {
    margin: 2px 0 0;
    flex-shrink: 0;
    cursor: pointer;
}
.bbt-um-row-info {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
}
.bbt-um-row-name {
    font-weight: 600;
    word-break: break-word;
}
.bbt-um-row-meta {
    font-size: 11.5px;
    line-height: 1.45;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
}
.bbt-um-tag {
    display: inline-flex;
    align-items: center;
    padding: 1px 6px;
    border-radius: 4px;
    background: rgba(128, 128, 145, 0.18);
    font-size: 11px;
}
.bbt-um-tag.is-on {
    background: var(--bbt-um-add-bg, rgba(74, 184, 122, 0.22));
    color: var(--bbt-um-add-text, inherit);
}
.bbt-um-tag.is-off {
    background: var(--bbt-um-del-bg, rgba(232, 102, 102, 0.2));
    color: var(--bbt-um-del-text, inherit);
}
.bbt-um-tag.is-warn {
    background: rgba(217, 148, 30, 0.22);
}
.bbt-um-diff-box {
    margin-left: 22px;
    margin-top: 3px;
    padding: 7px 9px;
    border-radius: 6px;
    background: var(--bbt-um-diff-bg, #14171d);
    border: 1px solid var(--bbt-um-border, rgba(128, 128, 145, 0.24));
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
    line-height: 1.5;
    max-height: 200px;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-word;
}
.bbt-um-diff-line.is-removed {
    color: var(--bbt-um-del-text, #ff9494);
    background: var(--bbt-um-del-bg, rgba(232, 102, 102, 0.16));
    padding: 1px 4px;
    border-radius: 3px;
}
.bbt-um-diff-line.is-added {
    color: var(--bbt-um-add-text, #7ee2a8);
    background: var(--bbt-um-add-bg, rgba(74, 184, 122, 0.16));
    padding: 1px 4px;
    border-radius: 3px;
}
.bbt-um-diff-line.is-context {
    opacity: 0.72;
}
.bbt-um-diff-line.is-ellipsis {
    opacity: 0.6;
    font-style: italic;
}
.bbt-um-empty {
    text-align: center;
    padding: 26px 14px;
    opacity: 0.88;
    line-height: 1.65;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
}
.bbt-um-empty-hint {
    font-size: 12px;
    opacity: 0.78;
    max-width: 480px;
}
.bbt-um-empty-action {
    margin: 2px 0 0 !important;
    padding: 6px 14px !important;
    width: auto !important;
    display: inline-flex !important;
    align-items: center;
    gap: 6px;
}
.bbt-um-footer {
    flex: 0 0 auto;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 14px;
    border-top: 1px solid var(--bbt-um-border, rgba(255, 255, 255, 0.14));
}
.bbt-um-footer-left {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    opacity: 0.9;
}
.bbt-um-footer-actions {
    display: inline-flex;
    align-items: center;
    gap: 8px;
}
`;
    document.head.appendChild(style);
}

function formatEntryBadgeText(entry) {
    const parts = [];
    parts.push(entry.enabled ? '开启' : '关闭');
    if (entry.role && entry.role !== 'system') {
        parts.push(entry.role);
    }
    if (entry.injection_position === 1) {
        parts.push(`@D${entry.injection_depth} #${entry.injection_order}`);
    }
    return parts.join(' · ');
}

function renderDiffSnippetHtml(diffPreview) {
    if (!diffPreview || !Array.isArray(diffPreview.lines) || diffPreview.lines.length === 0) {
        return '';
    }

    const linesHtml = diffPreview.lines.map(line => {
        const prefix = line.type === 'removed' ? '- ' : line.type === 'added' ? '+ ' : line.type === 'context' ? '  ' : '';
        const cls = line.type === 'removed'
            ? 'is-removed'
            : line.type === 'added'
                ? 'is-added'
                : line.type === 'context'
                    ? 'is-context'
                    : 'is-ellipsis';
        return `<div class="bbt-um-diff-line ${cls}">${escapeHtml(prefix + line.text)}</div>`;
    }).join('');

    return `<div class="bbt-um-diff-box">${linesHtml}</div>`;
}

async function applySelectedMigrationPlan(plan, selectedIds) {
    if (
        !promptManager?.activeCharacter
        || !Array.isArray(promptManager.serviceSettings?.prompts)
        || typeof promptManager.addPrompt !== 'function'
    ) {
        toastr.warning(t`当前预设管理器未就绪，无法应用迁移。`);
        return false;
    }

    const promptOrder = promptManager.getPromptOrderForCharacter?.(promptManager.activeCharacter);
    if (!Array.isArray(promptOrder)) {
        toastr.warning(t`当前预设条目顺序不可用，无法应用迁移。`);
        return false;
    }

    const currentPresetName = getCurrentOpenAiPresetName();
    // 迁移前先静默为当前新版预设留底（如果尚未留底），便于下一次 1.3 -> 1.4 走精准三方对比
    if (currentPresetName) {
        await captureBaselineForPreset(currentPresetName, { forceOverwrite: false });
    }

    const counts = promptManager.tokenHandler?.getCounts?.();
    const prompts = promptManager.serviceSettings.prompts;
    const existingPromptIds = new Set(prompts.map(item => String(item?.identifier || '')).filter(Boolean));
    const groupState = getPresetPromptGroupState();
    const targetGroupsByName = new Map(
        (Array.isArray(groupState?.groups) ? groupState.groups : [])
            .filter(group => group?.id && String(group.name || '').trim())
            .map(group => [String(group.name).trim(), group]),
    );
    let groupStateDirty = false;

    let addedCount = 0;
    let toggledCount = 0;
    let updatedCount = 0;

    // 1. 缝入新条目（按锚点动态插入，多个落在同一锚点后的条目保持原相对顺序）
    const selectedAdded = (plan.addedEntries || []).filter(item => selectedIds.has(item.id));
    const afterAnchorOffsetMap = new Map();

    for (const item of selectedAdded) {
        const src = item.sourceEntry;
        const promptId = src.identifier && !existingPromptIds.has(src.identifier)
            ? src.identifier
            : createUniquePresetPromptIdentifier();
        existingPromptIds.add(promptId);

        const newPromptData = {
            name: src.name,
            role: src.role || 'system',
            content: src.content ?? '',
            injection_position: src.injection_position === 1 ? 1 : 0,
            injection_depth: Number.isFinite(Number(src.injection_depth)) ? Number(src.injection_depth) : 4,
            injection_order: Number.isFinite(Number(src.injection_order)) ? Number(src.injection_order) : 100,
            injection_trigger: Array.isArray(src.injection_trigger) ? src.injection_trigger.slice() : [],
            forbid_overrides: Boolean(src.forbid_overrides),
            system_prompt: false,
            marker: false,
        };

        promptManager.addPrompt(newPromptData, promptId);

        const placement = item.placement || {};
        let insertIndex = promptOrder.length;
        if (placement.anchorIdentifier) {
            const anchorIdx = promptOrder.findIndex(entry => entry?.identifier === placement.anchorIdentifier);
            if (anchorIdx >= 0) {
                if (placement.position === 'before') {
                    insertIndex = anchorIdx;
                } else {
                    const prevCount = afterAnchorOffsetMap.get(placement.anchorIdentifier) || 0;
                    insertIndex = Math.min(promptOrder.length, anchorIdx + 1 + prevCount);
                    afterAnchorOffsetMap.set(placement.anchorIdentifier, prevCount + 1);
                }
            } else {
                insertIndex = placement.position === 'top' ? 0 : promptOrder.length;
            }
        } else if (placement.position === 'top') {
            const prevTopCount = afterAnchorOffsetMap.get('__TOP__') || 0;
            insertIndex = Math.min(promptOrder.length, prevTopCount);
            afterAnchorOffsetMap.set('__TOP__', prevTopCount + 1);
        } else {
            insertIndex = promptOrder.length;
        }

        promptOrder.splice(insertIndex, 0, {
            identifier: promptId,
            enabled: src.enabled !== false,
        });

        if (placement.targetGroupName && targetGroupsByName.has(placement.targetGroupName)) {
            const targetGroup = targetGroupsByName.get(placement.targetGroupName);
            if (!groupState.prompts || typeof groupState.prompts !== 'object') {
                groupState.prompts = {};
            }
            groupState.prompts[promptId] = { groupId: targetGroup.id };
            groupStateDirty = true;
        }

        if (counts) {
            counts[promptId] = null;
        }
        addedCount += 1;
    }

    // 2. 应用开关变更
    const selectedToggles = (plan.toggleChanges || []).filter(item => selectedIds.has(item.id));
    for (const change of selectedToggles) {
        const orderEntry = promptOrder.find(entry => entry?.identifier === change.targetId);
        if (orderEntry) {
            orderEntry.enabled = Boolean(change.toEnabled);
            toggledCount += 1;
        }
    }

    // 3. 应用内容/属性修改（含用户主动勾选的冲突项）
    const selectedUpdates = [
        ...(plan.contentChanges || []),
        ...(plan.conflicts || []),
    ].filter(item => selectedIds.has(item.id));

    for (const change of selectedUpdates) {
        const targetPrompt = prompts.find(entry => entry?.identifier === change.targetId);
        if (!targetPrompt) {
            continue;
        }

        const src = change.sourceEntry;
        targetPrompt.content = src.content ?? '';
        targetPrompt.role = src.role || 'system';
        targetPrompt.injection_position = src.injection_position === 1 ? 1 : 0;
        targetPrompt.injection_depth = Number.isFinite(Number(src.injection_depth)) ? Number(src.injection_depth) : 4;
        targetPrompt.injection_order = Number.isFinite(Number(src.injection_order)) ? Number(src.injection_order) : 100;
        targetPrompt.injection_trigger = Array.isArray(src.injection_trigger) ? src.injection_trigger.slice() : [];
        targetPrompt.forbid_overrides = Boolean(src.forbid_overrides);

        if (counts) {
            counts[change.targetId] = null;
        }
        updatedCount += 1;
    }

    if (groupStateDirty) {
        savePresetPromptGroupSettings({ force: true });
    }

    refreshPresetPromptListAfterCopy();

    try {
        markPresetPromptServiceSettingsSavePending();
        markOpenAiPresetSavePending();
        await flushPendingPresetPromptChanges({ includeOpenAiPresetSaves: false });
        refreshPromptManagerTokensDebounced('preset upgrade migration');
        const summaryParts = [];
        if (addedCount > 0) summaryParts.push(`缝入 ${addedCount} 条`);
        if (toggledCount > 0) summaryParts.push(`同步开关 ${toggledCount} 项`);
        if (updatedCount > 0) summaryParts.push(`更新内容 ${updatedCount} 项`);
        toastr.success(`已应用到当前列表（暂未存盘）：${summaryParts.join('，') || '无变更'}。满意后请手动点击保存预设。`);
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to update live state after upgrade migration`, error);
        toastr.error(t`迁移写入当前列表时出现异常，请检查预设列表。`);
        return false;
    }
}

async function openPresetUpgradeMigrateModal() {
    if (!isPresetUpgradeMigrateEnabled()) {
        toastr.info(t`请先在柏宝箱设置中开启「预设升级迁移与静默留底」。`);
        return;
    }

    const currentPresetName = getCurrentOpenAiPresetName();
    if (!currentPresetName) {
        toastr.warning(t`当前未选中任何 OpenAI 预设。`);
        return;
    }

    const targetSnapshot = buildLiveCurrentPresetSnapshot();
    if (!targetSnapshot || targetSnapshot.entries.length === 0) {
        toastr.warning(t`当前预设条目尚未加载完成，请稍后重试。`);
        return;
    }

    const allPresetNames = getAllOpenAiPresetNames().filter(name => name !== currentPresetName);
    if (allPresetNames.length === 0) {
        toastr.info(t`当前只有一个预设，导入新版预设后再使用升级迁移。`);
        return;
    }

    ensureUpgradeMigrateStyles();
    const state = getUpgradeMigrateState();
    if (typeof state.activeModalClose === 'function') {
        state.activeModalClose();
    }

    const baselines = await loadPresetUpgradeBaselines();
    const rankedCandidates = allPresetNames
        .map(name => ({
            name,
            score: scorePresetCandidateSimilarity(name, currentPresetName),
            hasBaseline: Boolean(baselines[name]),
        }))
        .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

    const themeTokens = resolveUpgradeMigrateThemeTokens();
    const backdrop = document.createElement('div');
    backdrop.className = 'bbt-um-backdrop';

    const dialog = document.createElement('div');
    dialog.className = 'bbt-um-dialog';
    dialog.style.setProperty('--bbt-um-bg', themeTokens.bg);
    dialog.style.setProperty('--bbt-um-surface', themeTokens.surface);
    dialog.style.setProperty('--bbt-um-card-bg', themeTokens.cardBg);
    dialog.style.setProperty('--bbt-um-text', themeTokens.text);
    dialog.style.setProperty('--bbt-um-border', themeTokens.border);
    dialog.style.setProperty('--bbt-um-diff-bg', themeTokens.diffBg);
    dialog.style.setProperty('--bbt-um-del-text', themeTokens.delText);
    dialog.style.setProperty('--bbt-um-del-bg', themeTokens.delBg);
    dialog.style.setProperty('--bbt-um-add-text', themeTokens.addText);
    dialog.style.setProperty('--bbt-um-add-bg', themeTokens.addBg);
    dialog.innerHTML = `
        <div class="bbt-um-header">
            <span class="bbt-um-title"><i class="fa-solid fa-code-merge"></i> 预设升级迁移（目标：${escapeHtml(currentPresetName)}）</span>
            <span class="menu_button fa-solid fa-xmark bbt-um-close" title="关闭"></span>
        </div>
        <div class="bbt-um-controls">
            <div class="bbt-um-control-row">
                <label for="bbt_um_source_select">旧版来源预设：</label>
                <select id="bbt_um_source_select" class="text_pole bbt-um-select"></select>
            </div>
            <div class="bbt-um-control-row">
                <span class="bbt-um-control-label">对比模式：</span>
                <div class="bbt-um-mode-switch" role="group" aria-label="对比模式">
                    <button type="button" class="bbt-um-mode-btn" data-compare-mode="three-way">
                        <i class="fa-solid fa-layer-group"></i> 原厂留底模式
                    </button>
                    <button type="button" class="bbt-um-mode-btn" data-compare-mode="two-way">
                        <i class="fa-solid fa-code-compare"></i> 当前对照模式
                    </button>
                </div>
            </div>
        </div>
        <div class="bbt-um-status" id="bbt_um_status"></div>
        <div class="bbt-um-body" id="bbt_um_body"></div>
        <div class="bbt-um-footer">
            <span class="bbt-um-footer-left">
                <span id="bbt_um_selected_summary">已选 0 项</span>
                <button type="button" class="bbt-um-mini-btn bbt-um-reset-baseline" title="仅在刚导入作者原版且尚未改动时使用：把当前状态记为“原厂初始底子”，以后该预设再出新版时可自动区分哪些是你改的、哪些是作者更新的">
                    <i class="fa-solid fa-camera"></i> 记录原厂底子
                </button>
            </span>
            <span class="bbt-um-footer-actions">
                <button type="button" class="menu_button bbt-um-cancel">取消</button>
                <button type="button" class="menu_button bbt-um-apply"><i class="fa-solid fa-check"></i> 应用到当前列表</button>
            </span>
        </div>
    `;

    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    const selectEl = dialog.querySelector('#bbt_um_source_select');
    const threeWayModeBtn = dialog.querySelector('.bbt-um-mode-btn[data-compare-mode="three-way"]');
    const twoWayModeBtn = dialog.querySelector('.bbt-um-mode-btn[data-compare-mode="two-way"]');
    const statusEl = dialog.querySelector('#bbt_um_status');
    const bodyEl = dialog.querySelector('#bbt_um_body');
    const summaryEl = dialog.querySelector('#bbt_um_selected_summary');
    const applyBtn = dialog.querySelector('.bbt-um-apply');
    const resetBaselineBtn = dialog.querySelector('.bbt-um-reset-baseline');

    for (const candidate of rankedCandidates) {
        const option = document.createElement('option');
        option.value = candidate.name;
        option.textContent = candidate.hasBaseline
            ? `${candidate.name}（已有原厂留底）`
            : `${candidate.name}（无留底 · 当前对照）`;
        selectEl.appendChild(option);
    }

    let currentPlan = null;
    let compareModePreference = 'auto';
    const selectedIds = new Set();
    const expandedDiffIds = new Set();
    const collapsedSectionKeys = new Set();

    let resetBaselineArmed = false;
    let resetBaselineArmTimer = null;
    const defaultResetBtnHtml = '<i class="fa-solid fa-camera"></i> 记录原厂底子';
    const disarmResetBaselineButton = () => {
        resetBaselineArmed = false;
        if (resetBaselineArmTimer) {
            clearTimeout(resetBaselineArmTimer);
            resetBaselineArmTimer = null;
        }
        if (resetBaselineBtn) {
            resetBaselineBtn.innerHTML = defaultResetBtnHtml;
            resetBaselineBtn.style.borderColor = '';
            resetBaselineBtn.style.color = '';
        }
    };

    const closeModal = () => {
        disarmResetBaselineButton();
        document.removeEventListener('keydown', onKeydown, true);
        backdrop.remove();
        if (state.activeModalClose === closeModal) {
            state.activeModalClose = null;
        }
    };
    const onKeydown = event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeModal();
        }
    };

    state.activeModalClose = closeModal;
    document.addEventListener('keydown', onKeydown, true);

    dialog.querySelector('.bbt-um-close')?.addEventListener('click', closeModal);
    dialog.querySelector('.bbt-um-cancel')?.addEventListener('click', closeModal);
    const stopScrollBubble = event => event.stopPropagation();
    dialog.addEventListener('touchstart', stopScrollBubble, { passive: true });
    dialog.addEventListener('touchmove', stopScrollBubble, { passive: true });
    dialog.addEventListener('wheel', stopScrollBubble, { passive: true });
    backdrop.addEventListener('click', event => {
        if (event.target === backdrop) {
            closeModal();
        }
    });

    resetBaselineBtn?.addEventListener('click', async () => {
        if (!resetBaselineArmed) {
            resetBaselineArmed = true;
            resetBaselineBtn.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> 再次点击确认覆盖底子';
            resetBaselineBtn.style.borderColor = '#e67e22';
            resetBaselineBtn.style.color = '#e67e22';
            toastr.info('注意：只有刚导入且尚未修改的作者原版才需要重记底子；若已在当前预设上魔改过请勿点击。5 秒内再次点击确认。');
            resetBaselineArmTimer = setTimeout(disarmResetBaselineButton, 5000);
            return;
        }

        disarmResetBaselineButton();
        const ok = await captureBaselineForPreset(currentPresetName, { forceOverwrite: true });
        if (ok) {
            toastr.success(`已将「${currentPresetName}」此刻状态记录为原厂底子。`);
        } else {
            toastr.warning('记录原厂底子失败，请稍后重试。');
        }
    });

    const updateFooterSummary = () => {
        const count = selectedIds.size;
        summaryEl.textContent = `已选 ${count} 项迁移`;
        applyBtn.disabled = count === 0;
        applyBtn.style.opacity = count === 0 ? '0.55' : '1';
    };

    const renderSection = ({ key, title, icon, items, isConflict = false, renderRow }) => {
        if (!items.length) {
            return '';
        }

        const sectionIds = items.map(item => item.id);
        const allSelected = sectionIds.every(id => selectedIds.has(id));
        const isCollapsed = collapsedSectionKeys.has(key);
        const rowsHtml = items.map(renderRow).join('');
        return `
            <div class="bbt-um-section ${isConflict ? 'is-conflict' : ''} ${isCollapsed ? 'is-collapsed' : ''}" data-section-key="${escapeHtml(key)}" data-section-ids="${escapeHtml(sectionIds.join('\u0001'))}">
                <div class="bbt-um-section-head">
                    <span class="bbt-um-section-title-btn" data-section-collapse="${escapeHtml(key)}">
                        <i class="fa-solid fa-chevron-down bbt-um-section-chevron"></i>
                        <i class="fa-solid ${icon}"></i>
                        <span>${escapeHtml(title)}（${items.length}）</span>
                    </span>
                    <span class="bbt-um-section-head-actions">
                        <button type="button" class="bbt-um-mini-btn bbt-um-section-toggle">${allSelected ? '取消全选' : '本组全选'}</button>
                    </span>
                </div>
                <div class="bbt-um-list">${rowsHtml}</div>
            </div>
        `;
    };

    const syncModeButtons = () => {
        const hasBaseline = Boolean(currentPlan?.hasBaseline);
        const activeMode = currentPlan?.mode || 'two-way';
        if (threeWayModeBtn instanceof HTMLButtonElement) {
            threeWayModeBtn.disabled = !hasBaseline;
            threeWayModeBtn.classList.toggle('is-active', activeMode === 'three-way');
            threeWayModeBtn.title = hasBaseline
                ? '使用已记录的原厂静默留底做三方精确对比（自动过滤作者新版更新）'
                : '所选来源预设暂无原厂留底，仅可使用当前对照模式';
        }
        if (twoWayModeBtn instanceof HTMLButtonElement) {
            twoWayModeBtn.classList.toggle('is-active', activeMode === 'two-way');
            twoWayModeBtn.title = '跳过原厂留底，直接拿来源预设与当前预设现在保存的状态逐项对比迁移';
        }
    };

    const renderCurrentPlan = ({ preserveScroll = true } = {}) => {
        const prevScrollTop = preserveScroll ? bodyEl.scrollTop : 0;
        syncModeButtons();

        if (!currentPlan) {
            bodyEl.innerHTML = '<div class="bbt-um-empty">无法读取所选旧版预设。</div>';
            updateFooterSummary();
            return;
        }

        statusEl.className = `bbt-um-status ${currentPlan.mode === 'three-way' ? 'is-threeway' : 'is-twoway'}`;
        if (currentPlan.mode === 'three-way') {
            statusEl.innerHTML = `<strong>原厂留底模式（三方对比）</strong>（已命中「${escapeHtml(currentPlan.sourceName)}」原厂静默留底）：已自动识别你的新增/开关/内容修改，并自动保留作者新版更新 <strong>${currentPlan.authorUpdatedCount}</strong> 项不覆盖。<button type="button" class="bbt-um-mini-btn bbt-um-inline-action" data-switch-mode="two-way">留底不准？切当前对照</button>`;
        } else if (currentPlan.forcedTwoWay) {
            statusEl.innerHTML = `<strong>当前对照模式（两版直接对比）</strong>（已跳过「${escapeHtml(currentPlan.sourceName)}」的留底记录，直接拿当前保存状态对比）：独有缝入条目与开关差异已默认勾选；内容/属性差异默认不勾，请展开对比按需勾选。<button type="button" class="bbt-um-mini-btn bbt-um-inline-action" data-switch-mode="three-way">切回原厂留底</button>`;
        } else {
            statusEl.innerHTML = `<strong>当前对照模式（两版直接对比）</strong>（「${escapeHtml(currentPlan.sourceName)}」尚无原厂留底，直接拿当前保存状态对比）：独有缝入条目与开关差异已默认勾选；内容差异默认不勾，请按需勾选你自己改过的条目（如正文字数）。`;
        }

        if (currentPlan.summary.totalActionable === 0) {
            if (currentPlan.mode === 'three-way') {
                bodyEl.innerHTML = `
                    <div class="bbt-um-empty">
                        <div>当前预设与「${escapeHtml(currentPlan.sourceName)}」在原厂留底模式下没有检出需要迁移的差异项${currentPlan.authorUpdatedCount > 0 ? `（有 ${currentPlan.authorUpdatedCount} 项被判定为作者新版更新）` : ''}。</div>
                        <div class="bbt-um-empty-hint">如果该旧预设的留底误记录成了你修改后的最新状态，可切换到「当前对照模式」，直接拿两版当前保存状态逐项对比迁移。</div>
                        <button type="button" class="menu_button bbt-um-empty-action" data-switch-mode="two-way">
                            <i class="fa-solid fa-code-compare"></i> 一键切换到当前对照模式
                        </button>
                    </div>
                `;
            } else {
                bodyEl.innerHTML = `<div class="bbt-um-empty"><div>当前预设与「${escapeHtml(currentPlan.sourceName)}」当前保存的状态完全一致，没有需要迁移的差异项。</div></div>`;
            }
            updateFooterSummary();
            return;
        }

        const addedHtml = renderSection({
            key: 'added',
            title: '缝入新条目（原预设没有）',
            icon: 'fa-puzzle-piece',
            items: currentPlan.addedEntries,
            renderRow: item => {
                const checked = selectedIds.has(item.id) ? 'checked' : '';
                const badge = formatEntryBadgeText(item.sourceEntry);
                const placementClass = item.placement?.confidence === 'low' ? 'is-warn' : '';
                const groupTag = item.placement?.targetGroupName
                    ? `<span class="bbt-um-tag">归入分组：${escapeHtml(item.placement.targetGroupName)}</span>`
                    : '';
                return `
                    <div class="bbt-um-row">
                        <label class="bbt-um-row-main">
                            <input type="checkbox" data-item-id="${escapeHtml(item.id)}" ${checked}>
                            <span class="bbt-um-row-info">
                                <span class="bbt-um-row-name">${escapeHtml(item.sourceEntry.name)}</span>
                                <span class="bbt-um-row-meta">
                                    <span class="bbt-um-tag ${item.sourceEntry.enabled ? 'is-on' : 'is-off'}">${escapeHtml(badge)}</span>
                                    <span class="bbt-um-tag ${placementClass}">位置：${escapeHtml(item.placement?.label || '顶部')}</span>
                                    ${groupTag}
                                </span>
                            </span>
                        </label>
                    </div>
                `;
            },
        });

        const togglesHtml = renderSection({
            key: 'toggles',
            title: '同步开关状态',
            icon: 'fa-toggle-on',
            items: currentPlan.toggleChanges,
            renderRow: item => {
                const checked = selectedIds.has(item.id) ? 'checked' : '';
                const fromText = item.fromEnabled ? '开启' : '关闭';
                const toText = item.toEnabled ? '开启' : '关闭';
                return `
                    <div class="bbt-um-row">
                        <label class="bbt-um-row-main">
                            <input type="checkbox" data-item-id="${escapeHtml(item.id)}" ${checked}>
                            <span class="bbt-um-row-info">
                                <span class="bbt-um-row-name">${escapeHtml(item.name)}</span>
                                <span class="bbt-um-row-meta">
                                    <span class="bbt-um-tag ${item.toEnabled ? 'is-on' : 'is-off'}">当前${fromText} → 改为${toText}</span>
                                </span>
                            </span>
                        </label>
                    </div>
                `;
            },
        });

        const renderContentRow = (item, isConflict) => {
            const checked = selectedIds.has(item.id) ? 'checked' : '';
            const expanded = expandedDiffIds.has(item.id);
            const hasDiff = Boolean(item.diffPreview?.lines?.length);
            const diffToggleBtn = hasDiff
                ? `<button type="button" class="bbt-um-mini-btn bbt-um-diff-toggle" data-diff-id="${escapeHtml(item.id)}">${expanded ? '收起对比' : '查看对比'}</button>`
                : '';
            const diffBox = expanded && hasDiff ? renderDiffSnippetHtml(item.diffPreview) : '';
            const conflictHint = isConflict
                ? '<span class="bbt-um-tag is-warn">你与作者均修改过此条（默认保留新版）</span>'
                : '';
            return `
                <div class="bbt-um-row">
                    <div class="bbt-um-row-main bbt-um-row-clickable" data-row-item-id="${escapeHtml(item.id)}">
                        <input type="checkbox" data-item-id="${escapeHtml(item.id)}" ${checked}>
                        <span class="bbt-um-row-info">
                            <span class="bbt-um-row-name">${escapeHtml(item.name)}</span>
                            <span class="bbt-um-row-meta">
                                ${(item.fieldLabels || []).map(label => `<span class="bbt-um-tag">${escapeHtml(label)}</span>`).join('')}
                                ${conflictHint}
                                ${diffToggleBtn}
                            </span>
                        </span>
                    </div>
                    ${diffBox}
                </div>
            `;
        };

        const contentHtml = renderSection({
            key: 'content',
            title: currentPlan.mode === 'three-way' ? '继承你的内容 / 属性修改（无冲突）' : '内容 / 属性差异（按需勾选覆盖）',
            icon: 'fa-pen-to-square',
            items: currentPlan.contentChanges,
            renderRow: item => renderContentRow(item, false),
        });

        const conflictsHtml = renderSection({
            key: 'conflicts',
            title: '双向改动冲突（勾选则用你的旧版覆盖新版）',
            icon: 'fa-triangle-exclamation',
            items: currentPlan.conflicts,
            isConflict: true,
            renderRow: item => renderContentRow(item, true),
        });

        bodyEl.innerHTML = `${addedHtml}${togglesHtml}${contentHtml}${conflictsHtml}`;
        if (preserveScroll) {
            bodyEl.scrollTop = prevScrollTop;
        } else {
            bodyEl.scrollTop = 0;
        }
        updateFooterSummary();
    };

    const rebuildPlanForSource = sourceName => {
        const sourceSnapshot = buildPresetSnapshotByName(sourceName);
        if (!sourceSnapshot) {
            currentPlan = null;
            selectedIds.clear();
            renderCurrentPlan({ preserveScroll: false });
            return;
        }

        const baselineSnapshot = baselines[sourceName] || null;
        currentPlan = buildPresetUpgradeMigrationPlan({
            sourceSnapshot,
            targetSnapshot,
            baselineSnapshot,
            compareMode: compareModePreference,
        });

        selectedIds.clear();
        expandedDiffIds.clear();
        collapsedSectionKeys.clear();
        for (const list of [
            currentPlan.addedEntries,
            currentPlan.toggleChanges,
            currentPlan.contentChanges,
            currentPlan.conflicts,
        ]) {
            for (const item of list) {
                if (item.selectedByDefault) {
                    selectedIds.add(item.id);
                }
            }
        }
        renderCurrentPlan({ preserveScroll: false });
    };

    bodyEl.addEventListener('change', event => {
        const checkbox = event.target;
        if (!(checkbox instanceof HTMLInputElement) || checkbox.type !== 'checkbox') {
            return;
        }
        const itemId = checkbox.getAttribute('data-item-id');
        if (!itemId) {
            return;
        }
        if (checkbox.checked) {
            selectedIds.add(itemId);
        } else {
            selectedIds.delete(itemId);
        }
        updateFooterSummary();
    });

    bodyEl.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) {
            return;
        }

        const diffBtn = target.closest('.bbt-um-diff-toggle');
        if (diffBtn) {
            event.preventDefault();
            const diffId = diffBtn.getAttribute('data-diff-id');
            if (diffId) {
                if (expandedDiffIds.has(diffId)) {
                    expandedDiffIds.delete(diffId);
                } else {
                    expandedDiffIds.add(diffId);
                }
                renderCurrentPlan({ preserveScroll: true });
            }
            return;
        }

        const collapseBtn = target.closest('[data-section-collapse]');
        if (collapseBtn) {
            event.preventDefault();
            const sectionKey = collapseBtn.getAttribute('data-section-collapse');
            if (sectionKey) {
                if (collapsedSectionKeys.has(sectionKey)) {
                    collapsedSectionKeys.delete(sectionKey);
                } else {
                    collapsedSectionKeys.add(sectionKey);
                }
                renderCurrentPlan({ preserveScroll: true });
            }
            return;
        }

        const sectionToggleBtn = target.closest('.bbt-um-section-toggle');
        if (sectionToggleBtn) {
            event.preventDefault();
            const section = sectionToggleBtn.closest('.bbt-um-section');
            const rawIds = section?.getAttribute('data-section-ids') || '';
            const ids = rawIds.split('\u0001').filter(Boolean);
            const allChecked = ids.length > 0 && ids.every(id => selectedIds.has(id));
            for (const id of ids) {
                if (allChecked) {
                    selectedIds.delete(id);
                } else {
                    selectedIds.add(id);
                }
            }
            renderCurrentPlan({ preserveScroll: true });
            return;
        }

        const clickableRow = target.closest('.bbt-um-row-clickable');
        if (clickableRow && !target.closest('input[type="checkbox"], button, a')) {
            const checkbox = clickableRow.querySelector('input[type="checkbox"]');
            if (checkbox instanceof HTMLInputElement) {
                checkbox.checked = !checkbox.checked;
                checkbox.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
    });

    const switchCompareMode = nextMode => {
        if (nextMode !== 'three-way' && nextMode !== 'two-way') {
            return;
        }
        if (nextMode === 'three-way' && !baselines[selectEl.value]) {
            toastr.info('所选来源预设暂无原厂留底，只能使用当前对照模式。');
            return;
        }
        compareModePreference = nextMode === 'three-way' ? 'auto' : 'two-way';
        rebuildPlanForSource(selectEl.value);
    };

    threeWayModeBtn?.addEventListener('click', () => {
        switchCompareMode('three-way');
    });
    twoWayModeBtn?.addEventListener('click', () => {
        switchCompareMode('two-way');
    });

    dialog.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        const switchBtn = target?.closest('[data-switch-mode]');
        if (!switchBtn) {
            return;
        }
        event.preventDefault();
        const nextMode = switchBtn.getAttribute('data-switch-mode');
        if (nextMode) {
            switchCompareMode(nextMode);
        }
    });

    selectEl.addEventListener('change', () => {
        rebuildPlanForSource(selectEl.value);
    });

    applyBtn.addEventListener('click', async () => {
        if (!currentPlan || selectedIds.size === 0) {
            return;
        }
        applyBtn.disabled = true;
        const ok = await applySelectedMigrationPlan(currentPlan, selectedIds);
        if (ok) {
            closeModal();
        } else {
            applyBtn.disabled = false;
        }
    });

    rebuildPlanForSource(selectEl.value);
}

export {
    applyPresetUpgradeMigrate,
    captureBaselineForPreset,
    isPresetUpgradeMigrateEnabled,
    loadPresetUpgradeBaselines,
    openPresetUpgradeMigrateModal,
    scheduleSilentCurrentPresetBaselineCapture,
};
