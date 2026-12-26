import * as scriptModule from '@sillytavern/script';
import { readReasoningRuntimeSnapshot } from '../features/reasoningBindingCore.js';
import { saveExtensionSettings } from '../features/state.js';
import {
    GENERATION_SWIPE_PREVIEW_STATE_KEY,
    MODEL_PRESET_SLIP_STATE_KEY,
    MODEL_PRESET_SLIP_STYLE_ID,
} from './constants.js';
import {
    DEFAULT_SLIP_ICON,
    SLIP_DISPLAY_MODE_LABELS,
    backfillCurrentSwipeBeforeNewSwipe,
    buildSlipRenderData,
    cycleSlipDisplayMode,
    isTrackedSlipGenerationType,
    normalizeApiDisplayName,
    normalizeModelDisplayName,
    normalizePresetDisplayName,
    normalizeSlipDisplayMode,
    normalizeSlipIcon,
    recordSwipeModelPresetSlip,
    resolveDisplayedSwipeIndex,
    resolveLiveSwipeIndex,
    resolvePredictedGenerationTarget,
    resolveSwipeModelPresetSlip,
} from './modelPresetSlipCore.js';
import { extensionState, LOG_PREFIX, settings } from './state.js';

const SLIP_WRAP_CLASS = 'bbt-mps-wrap';
const SLIP_INNER_CLASS = 'bbt-mps-slip';
const SLIP_EVENT_NS = '.bbtModelPresetSlip';

function getSlipState() {
    return extensionState[MODEL_PRESET_SLIP_STATE_KEY] ??= {
        installed: false,
        pendingGeneration: null,
        slipCache: new Map(),
        chatObserver: null,
        observedChatEl: null,
        refreshTimer: null,
        eventHandlers: [],
        suppressObserver: false,
    };
}

function getStContext() {
    try {
        return globalThis.SillyTavern?.getContext?.() || null;
    } catch {
        return null;
    }
}

function getChatArray() {
    if (Array.isArray(scriptModule.chat)) {
        return scriptModule.chat;
    }
    const ctxChat = getStContext()?.chat;
    return Array.isArray(ctxChat) ? ctxChat : [];
}

function getCurrentChatId() {
    const ctx = getStContext();
    try {
        if (typeof ctx?.getCurrentChatId === 'function') {
            return String(ctx.getCurrentChatId() || '');
        }
        if (typeof scriptModule.getCurrentChatId === 'function') {
            return String(scriptModule.getCurrentChatId() || '');
        }
    } catch {
        // ignore
    }
    return String(ctx?.chatId || '');
}

function getPreviewSession() {
    return extensionState[GENERATION_SWIPE_PREVIEW_STATE_KEY]?.session || null;
}

function readDomSelectTextOrValue(selector) {
    if (typeof document === 'undefined') {
        return '';
    }
    try {
        const el = document.querySelector(selector);
        if (!el) {
            return '';
        }
        if (typeof HTMLSelectElement !== 'undefined' && el instanceof HTMLSelectElement) {
            const opt = el.selectedOptions?.[0] ?? el.options?.[el.selectedIndex];
            const text = typeof opt?.text === 'string' ? opt.text.trim() : '';
            return text || (typeof el.value === 'string' ? el.value.trim() : '');
        }
        return typeof el.value === 'string' ? el.value.trim() : '';
    } catch {
        return '';
    }
}

/**
 * 综合读取宿主当前激活的 API 源、模型与对话预设（覆盖 Chat Completion 与 Text/Novel/Kobold 等模式）。
 */
function captureCurrentHostRuntimeSnapshot() {
    const ctx = getStContext();
    const base = readReasoningRuntimeSnapshot(ctx);

    const mainApiRaw = String(
        ctx?.mainApi
        || scriptModule.main_api
        || readDomSelectTextOrValue('#main_api')
        || 'openai',
    ).trim().toLowerCase();

    let api = '';
    if (mainApiRaw === 'openai') {
        api = normalizeApiDisplayName(ctx?.chatCompletionSettings?.chat_completion_source) || 'openai';
    } else {
        api = normalizeApiDisplayName(mainApiRaw);
    }

    let model = normalizeModelDisplayName(base.model);
    if (!model && mainApiRaw !== 'openai') {
        for (const sel of ['#model_novel_select', '#koboldhorde_model', '#textgenerationwebui_type']) {
            const candidate = normalizeModelDisplayName(readDomSelectTextOrValue(sel));
            if (candidate) {
                model = candidate;
                break;
            }
        }
    }

    let preset = normalizePresetDisplayName(base.preset);
    if (!preset && mainApiRaw !== 'openai') {
        for (const sel of ['#settings_preset_textgenerationwebui', '#settings_preset_novel', '#settings_preset_kobold']) {
            const candidate = normalizePresetDisplayName(readDomSelectTextOrValue(sel));
            if (candidate) {
                preset = candidate;
                break;
            }
        }
    }

    return {
        model,
        api,
        preset: preset || '未命名预设',
    };
}

function persistChatQuietly() {
    try {
        if (typeof scriptModule.saveChatDebounced === 'function') {
            scriptModule.saveChatDebounced();
            return;
        }
        const ctx = getStContext();
        if (typeof ctx?.saveChat === 'function') {
            void ctx.saveChat();
            return;
        }
        if (typeof scriptModule.saveChatConditional === 'function') {
            void scriptModule.saveChatConditional();
        }
    } catch (error) {
        console.debug(`${LOG_PREFIX} modelPresetSlip saveChat failed`, error);
    }
}

function ensureModelPresetSlipStyle(enabled) {
    const existing = document.getElementById(MODEL_PRESET_SLIP_STYLE_ID);
    if (!enabled) {
        existing?.remove();
        return;
    }
    if (existing) {
        return;
    }

    const style = document.createElement('style');
    style.id = MODEL_PRESET_SLIP_STYLE_ID;
    style.textContent = `
/* 启用内置模型预设笺时自动隐藏旧版酒馆助手同名脚本节点，避免双重渲染 */
#chat .mes .mes_block .th-provenance-wrap,
#chat .mes .mes_block .th-provenance-slip {
    display: none !important;
}

#chat .mes:has(#curEditTextarea) .mes_block .${SLIP_WRAP_CLASS},
#chat .mes:has(.edit_textarea) .mes_block .${SLIP_WRAP_CLASS} {
    display: none !important;
}

#chat .mes .mes_block .${SLIP_WRAP_CLASS} {
    display: flex;
    width: 100%;
    margin: 0.15em 0 0.6em;
    pointer-events: none;
}

#chat .mes .mes_block .${SLIP_INNER_CLASS} {
    --_accent: var(--bbt-slip-accent, var(--th-slip-accent, var(--SmartThemeQuoteColor, var(--SmartThemeEmColor, currentColor))));
    --_text: var(--bbt-slip-text, var(--th-slip-text, var(--SmartThemeBodyColor, inherit)));
    --_bg: var(--bbt-slip-bg, var(--th-slip-bg, color-mix(in srgb, var(--_accent) 7%, color-mix(in srgb, var(--SmartThemeBlurTintColor, transparent) 35%, transparent))));
    --_border: var(--bbt-slip-border, var(--th-slip-border, color-mix(in srgb, var(--_accent) 26%, transparent)));
    position: relative;
    isolation: isolate;
    display: inline-flex;
    box-sizing: border-box;
    flex: 0 1 auto;
    align-items: center;
    gap: 0.5em;
    width: fit-content;
    max-width: min(100%, 42rem);
    min-height: 1.75em;
    padding: 0.22em 0.7em 0.24em 0.6em;
    overflow: hidden;
    color: var(--_text);
    font-family: var(--bbt-slip-font, var(--th-slip-font, inherit));
    font-size: clamp(10px, 0.74em, 12px);
    line-height: 1.32;
    letter-spacing: 0.03em;
    white-space: nowrap;
    cursor: pointer;
    pointer-events: auto;
    touch-action: manipulation;
    -webkit-user-select: none;
    user-select: none;
    border: 1px solid var(--_border);
    border-inline-start: 2.5px solid color-mix(in srgb, var(--_accent) 52%, transparent);
    border-radius: var(--bbt-slip-radius, var(--th-slip-radius, 6px 999px 999px 6px));
    background: var(--_bg);
    -webkit-backdrop-filter: blur(4px);
    backdrop-filter: blur(4px);
    box-shadow:
        inset 0 1px 0 color-mix(in srgb, white 22%, transparent),
        0 2px 6px -1px color-mix(in srgb, var(--_accent) 10%, transparent);
    opacity: 0.9;
    transition: opacity 0.2s ease, transform 0.2s ease, border-color 0.2s ease;
}

#chat .mes .mes_block .${SLIP_INNER_CLASS}:hover {
    opacity: 1;
    border-color: color-mix(in srgb, var(--_accent) 45%, transparent);
}

#chat .mes .${SLIP_INNER_CLASS}::after {
    content: var(--bbt-slip-tail, var(--th-slip-tail, "✦"));
    align-self: stretch;
    display: grid;
    place-items: center;
    margin-inline-start: 0.12em;
    padding-inline-start: 0.5em;
    font-size: 0.82em;
    line-height: 1;
    color: color-mix(in srgb, var(--_accent) 72%, currentColor);
    border-inline-start: 1px dashed color-mix(in srgb, var(--_accent) 28%, transparent);
}

#chat .mes .bbt-mps-clef {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    font-size: 0.92em;
    line-height: 1;
    color: color-mix(in srgb, var(--_accent) 85%, currentColor);
    opacity: 0.85;
}

#chat .mes .bbt-mps-field {
    display: inline-flex;
    min-width: 0;
    align-items: baseline;
    gap: 0.38em;
}

#chat .mes .bbt-mps-field + .bbt-mps-field::before {
    content: "·";
    margin-inline: -0.04em 0.13em;
    color: var(--_accent);
    opacity: 0.55;
}

#chat .mes .bbt-mps-label {
    flex: 0 0 auto;
    font-size: 0.68em;
    font-weight: 700;
    letter-spacing: 0.14em;
    color: color-mix(in srgb, var(--_accent) 80%, currentColor);
    opacity: 0.68;
}

#chat .mes .bbt-mps-value {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    opacity: 0.92;
}

#chat .mes .bbt-mps-value.is-missing {
    font-style: italic;
    opacity: 0.48;
}

@media (max-width: 700px) {
    #chat .mes .mes_block .${SLIP_WRAP_CLASS} {
        margin-block-end: 0.48em;
    }
    #chat .mes .mes_block .${SLIP_INNER_CLASS} {
        max-width: 100%;
    }
    #chat .mes .bbt-mps-field {
        max-width: min(43vw, 18rem);
    }
    #chat .mes .${SLIP_INNER_CLASS}[data-display-mode="model"] .bbt-mps-field,
    #chat .mes .${SLIP_INNER_CLASS}[data-display-mode="preset"] .bbt-mps-field {
        max-width: min(73vw, 30rem);
    }
}
`;
    document.head.appendChild(style);
}

function findForegroundMesText(mesEl) {
    if (!(mesEl instanceof HTMLElement)) {
        return null;
    }
    const mesBlock = mesEl.querySelector('.mes_block') || mesEl;
    // 若正在「生成期间翻看历史 Swipe」模式下查看历史页，优先挂载到当前前台展示的历史 .mes_text 容器
    const histText = mesBlock.querySelector(':scope > .mes_text[data-bbt-gsp-hist-text="true"]');
    if (histText instanceof HTMLElement) {
        return histText;
    }
    const liveText = mesBlock.querySelector(':scope > .mes_text');
    return liveText instanceof HTMLElement ? liveText : null;
}

function appendSlipField(parentEl, labelText, valueText, isMissing) {
    const field = document.createElement('span');
    field.className = 'bbt-mps-field';

    const label = document.createElement('span');
    label.className = 'bbt-mps-label';
    label.textContent = labelText;

    const value = document.createElement('span');
    value.className = isMissing ? 'bbt-mps-value is-missing' : 'bbt-mps-value';
    value.textContent = valueText;

    field.append(label, value);
    parentEl.appendChild(field);
}

function createSlipDomElement(renderData) {
    const wrap = document.createElement('div');
    wrap.className = SLIP_WRAP_CLASS;

    const slip = document.createElement('div');
    slip.className = SLIP_INNER_CLASS;
    slip.setAttribute('role', 'button');
    slip.setAttribute('data-display-mode', renderData.mode);
    slip.setAttribute('aria-label', '本页 AI 消息的模型与预设出处，双击切换显示模式');
    slip.title = `当前页 #${(renderData.swipeIndex ?? 0) + 1} · 双击切换：模型＋预设 / 仅模型 / 仅预设 / 关闭`;

    const clef = document.createElement('span');
    clef.className = 'bbt-mps-clef';
    clef.setAttribute('aria-hidden', 'true');
    clef.textContent = renderData.icon;
    slip.appendChild(clef);

    if (renderData.showModel) {
        appendSlipField(slip, 'MODEL', renderData.modelText, renderData.modelMissing);
    }
    if (renderData.showPreset) {
        appendSlipField(slip, 'PRESET', renderData.presetText, renderData.presetMissing);
    }

    wrap.appendChild(slip);
    return wrap;
}

function renderSlipOnMessageElement(mesEl, forceUpdate = false) {
    if (!(mesEl instanceof HTMLElement)) {
        return;
    }
    const state = getSlipState();
    if (settings.modelPresetSlipEnabled !== true) {
        mesEl.querySelectorAll(`.${SLIP_WRAP_CLASS}`).forEach(node => node.remove());
        return;
    }

    const displayMode = normalizeSlipDisplayMode(settings.modelPresetSlipDisplayMode);
    if (displayMode === 'off' || mesEl.getAttribute('is_user') === 'true') {
        mesEl.querySelectorAll(`.${SLIP_WRAP_CLASS}`).forEach(node => node.remove());
        return;
    }

    const rawMesId = Number(mesEl.getAttribute('mesid'));
    if (!Number.isInteger(rawMesId) || rawMesId < 0) {
        return;
    }

    const mesText = findForegroundMesText(mesEl);
    if (!mesText) {
        return;
    }
    const hostBlock = mesText.parentElement instanceof HTMLElement ? mesText.parentElement : mesEl;

    const chatArr = getChatArray();
    const message = chatArr[rawMesId];
    if (!message || message.is_user || message.is_system) {
        mesEl.querySelectorAll(`.${SLIP_WRAP_CLASS}`).forEach(node => node.remove());
        state.slipCache.delete(rawMesId);
        return;
    }

    const previewSession = getPreviewSession();
    const displayedSwipeId = resolveDisplayedSwipeIndex(message, rawMesId, previewSession);
    const liveSwipeId = resolveLiveSwipeIndex(message, rawMesId, previewSession);
    const customIcon = normalizeSlipIcon(settings.modelPresetSlipIcon);

    // O(1) 快速定位校验：挂在 .mes_block 下紧邻前台 .mes_text 之前，绝不污染 .mes_text 子节点下标（防止 TauriTavern morphRun 错位双渲染）
    if (!forceUpdate && state.slipCache.has(rawMesId)) {
        const cached = state.slipCache.get(rawMesId);
        if (
            cached.swipeId === displayedSwipeId
            && cached.mode === displayMode
            && cached.icon === customIcon
        ) {
            if (cached.el.parentElement !== hostBlock || mesText.previousElementSibling !== cached.el) {
                state.suppressObserver = true;
                try {
                    mesEl.querySelectorAll(`.${SLIP_WRAP_CLASS}`).forEach((node) => {
                        if (node !== cached.el) node.remove();
                    });
                    hostBlock.insertBefore(cached.el, mesText);
                } finally {
                    state.suppressObserver = false;
                }
            }
            return;
        }
    }

    const timestampTitle = mesEl.querySelector('.timestamp')?.getAttribute('title') || '';
    const resolved = resolveSwipeModelPresetSlip({
        message,
        mesId: rawMesId,
        displayedSwipeId,
        liveSwipeId,
        pendingGeneration: state.pendingGeneration,
        chatId: getCurrentChatId(),
        timestampTitle,
    });

    const renderData = buildSlipRenderData(resolved, displayMode, customIcon);
    if (!renderData.visible) {
        mesEl.querySelectorAll(`.${SLIP_WRAP_CLASS}`).forEach(node => node.remove());
        state.slipCache.delete(rawMesId);
        return;
    }
    renderData.swipeIndex = displayedSwipeId;

    const existingCached = state.slipCache.get(rawMesId);
    if (existingCached && existingCached.signature === renderData.signature) {
        if (existingCached.el.parentElement !== hostBlock || mesText.previousElementSibling !== existingCached.el) {
            state.suppressObserver = true;
            try {
                mesEl.querySelectorAll(`.${SLIP_WRAP_CLASS}`).forEach((node) => {
                    if (node !== existingCached.el) node.remove();
                });
                hostBlock.insertBefore(existingCached.el, mesText);
            } finally {
                state.suppressObserver = false;
            }
        }
        return;
    }

    state.suppressObserver = true;
    try {
        mesEl.querySelectorAll(`.${SLIP_WRAP_CLASS}`).forEach(node => node.remove());
        const wrapEl = createSlipDomElement(renderData);
        state.slipCache.set(rawMesId, {
            el: wrapEl,
            signature: renderData.signature,
            swipeId: displayedSwipeId,
            mode: displayMode,
            icon: customIcon,
        });
        hostBlock.insertBefore(wrapEl, mesText);
    } finally {
        state.suppressObserver = false;
    }
}

function refreshModelPresetSlipForMessage(mesId, forceUpdate = true) {
    if (settings.modelPresetSlipEnabled !== true || !Number.isInteger(mesId) || mesId < 0) {
        return;
    }
    const mesEl = document.querySelector(`#chat .mes[mesid="${mesId}"]`);
    if (mesEl instanceof HTMLElement) {
        renderSlipOnMessageElement(mesEl, forceUpdate);
    }
}

function refreshAllModelPresetSlips(forceUpdate = false) {
    const state = getSlipState();
    if (settings.modelPresetSlipEnabled !== true) {
        return;
    }
    state.chatObserver?.disconnect();
    try {
        if (forceUpdate) {
            state.slipCache.clear();
        }
        document.querySelectorAll('#chat .mes[is_user="false"]').forEach((mesEl) => {
            renderSlipOnMessageElement(mesEl, forceUpdate);
        });
    } finally {
        const chatEl = document.getElementById('chat');
        if (state.chatObserver && chatEl) {
            state.observedChatEl = chatEl;
            state.chatObserver.observe(chatEl, { childList: true, subtree: true });
        }
    }
}

function scheduleRefreshAllModelPresetSlips(forceUpdate = true) {
    const state = getSlipState();
    if (state.refreshTimer !== null) {
        clearTimeout(state.refreshTimer);
    }
    state.refreshTimer = setTimeout(() => {
        state.refreshTimer = null;
        refreshAllModelPresetSlips(forceUpdate);
    }, 36);
}

function handleTargetedChatMutations(mutations) {
    const state = getSlipState();
    if (
        state.suppressObserver
        || settings.modelPresetSlipEnabled !== true
        || normalizeSlipDisplayMode(settings.modelPresetSlipDisplayMode) === 'off'
    ) {
        return;
    }

    const touchedMessages = new Set();
    for (let i = 0; i < mutations.length; i += 1) {
        const mutation = mutations[i];
        const target = mutation.target;
        if (!(target instanceof Element)) {
            continue;
        }
        if (target.closest(`.${SLIP_WRAP_CLASS}`)) {
            continue;
        }
        const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes];
        if (
            changedNodes.length > 0
            && changedNodes.every(n => n instanceof Element && n.classList.contains(SLIP_WRAP_CLASS))
        ) {
            continue;
        }
        const mesEl = target.closest('#chat .mes[is_user="false"]');
        if (mesEl instanceof HTMLElement) {
            touchedMessages.add(mesEl);
        } else if (target.id === 'chat') {
            const addedNodes = mutations[i].addedNodes;
            for (let j = 0; j < addedNodes.length; j += 1) {
                const node = addedNodes[j];
                if (
                    node instanceof HTMLElement
                    && node.classList.contains('mes')
                    && node.getAttribute('is_user') === 'false'
                ) {
                    touchedMessages.add(node);
                }
            }
        }
    }

    if (!touchedMessages.size) {
        return;
    }

    state.chatObserver?.disconnect();
    try {
        touchedMessages.forEach((mesEl) => {
            renderSlipOnMessageElement(mesEl, false);
        });
    } finally {
        const chatEl = document.getElementById('chat');
        if (state.chatObserver && chatEl) {
            state.observedChatEl = chatEl;
            state.chatObserver.observe(chatEl, { childList: true, subtree: true });
        }
    }
}

function handleGenerationStarted(type, _options, dryRun) {
    if (dryRun || settings.modelPresetSlipEnabled !== true) {
        return;
    }
    if (!isTrackedSlipGenerationType(type)) {
        return;
    }

    const state = getSlipState();
    const chatArr = getChatArray();
    const lowerType = typeof type === 'string' ? type.trim().toLowerCase() : 'normal';

    if (lowerType === 'swipe' && chatArr.length > 0) {
        backfillCurrentSwipeBeforeNewSwipe(chatArr[chatArr.length - 1]);
    }

    const { targetMesId, targetSwipeId } = resolvePredictedGenerationTarget(chatArr, type);
    const snapshot = captureCurrentHostRuntimeSnapshot();

    state.pendingGeneration = {
        chatId: getCurrentChatId(),
        generationType: lowerType,
        targetMesId,
        targetSwipeId,
        model: snapshot.model,
        api: snapshot.api,
        preset: snapshot.preset,
        capturedAt: new Date().toISOString(),
    };
}

function handleChatCompletionSettingsReady(payload) {
    const state = getSlipState();
    if (!state.pendingGeneration || settings.modelPresetSlipEnabled !== true) {
        return;
    }
    const latest = captureCurrentHostRuntimeSnapshot();
    const payloadModel = normalizeModelDisplayName(payload?.model);
    if (payloadModel) {
        state.pendingGeneration.model = payloadModel;
    } else if (latest.model) {
        state.pendingGeneration.model = latest.model;
    }
    if (latest.preset && latest.preset !== '未命名预设') {
        state.pendingGeneration.preset = latest.preset;
    }
    if (latest.api) {
        state.pendingGeneration.api = latest.api;
    }
}

function alignPendingGenerationWithLiveChat() {
    const state = getSlipState();
    const pending = state.pendingGeneration;
    if (!pending) {
        return;
    }
    const currentChatId = getCurrentChatId();
    if (pending.chatId && currentChatId && pending.chatId !== currentChatId) {
        state.pendingGeneration = null;
        return;
    }
    const chatArr = getChatArray();
    if (!chatArr.length) {
        return;
    }
    const lastIdx = chatArr.length - 1;
    const lastMsg = chatArr[lastIdx];
    if (lastMsg && !lastMsg.is_user && !lastMsg.is_system) {
        pending.targetMesId = lastIdx;
        if (Number.isInteger(lastMsg.swipe_id) && lastMsg.swipe_id >= 0) {
            pending.targetSwipeId = lastMsg.swipe_id;
        }
    }
}

function commitPendingGenerationToMessage(explicitMesId = null) {
    const state = getSlipState();
    const pending = state.pendingGeneration;
    if (!pending) {
        return;
    }

    const currentChatId = getCurrentChatId();
    if (pending.chatId && currentChatId && pending.chatId !== currentChatId) {
        state.pendingGeneration = null;
        return;
    }

    const chatArr = getChatArray();
    const candidateMesId = Number.isInteger(explicitMesId) && explicitMesId >= 0
        ? explicitMesId
        : pending.targetMesId;
    const message = chatArr[candidateMesId];

    if (!message || message.is_user || message.is_system) {
        state.pendingGeneration = null;
        return;
    }

    const activeSwipeId = Number.isInteger(message.swipe_id) && message.swipe_id >= 0
        ? message.swipe_id
        : pending.targetSwipeId;

    // 确认该翻页确实已创建（防止生成尚未建楼即被取消时误写旧页）
    if (Array.isArray(message.swipes) && activeSwipeId >= message.swipes.length) {
        state.pendingGeneration = null;
        return;
    }

    recordSwipeModelPresetSlip(message, activeSwipeId, {
        model: normalizeModelDisplayName(message.swipe_info?.[activeSwipeId]?.extra?.model)
            || normalizeModelDisplayName(message.extra?.model)
            || pending.model,
        api: normalizeApiDisplayName(message.swipe_info?.[activeSwipeId]?.extra?.api)
            || normalizeApiDisplayName(message.extra?.api)
            || pending.api,
        preset: pending.preset,
        capturedAt: pending.capturedAt,
    });

    state.pendingGeneration = null;
    persistChatQuietly();
    refreshModelPresetSlipForMessage(candidateMesId, true);
}

function handleMessageReceived(receivedMesId, type) {
    if (settings.modelPresetSlipEnabled !== true) {
        return;
    }
    if (type && !isTrackedSlipGenerationType(type)) {
        return;
    }

    const state = getSlipState();
    const parsedId = Number(receivedMesId);
    const chatArr = getChatArray();
    const mesId = Number.isInteger(parsedId) && parsedId >= 0 ? parsedId : chatArr.length - 1;

    if (!state.pendingGeneration && mesId >= 0 && chatArr[mesId] && !chatArr[mesId].is_user) {
        const snapshot = captureCurrentHostRuntimeSnapshot();
        const swipeId = Number.isInteger(chatArr[mesId].swipe_id) && chatArr[mesId].swipe_id >= 0
            ? chatArr[mesId].swipe_id
            : 0;
        recordSwipeModelPresetSlip(chatArr[mesId], swipeId, {
            model: normalizeModelDisplayName(chatArr[mesId].swipe_info?.[swipeId]?.extra?.model)
                || normalizeModelDisplayName(chatArr[mesId].extra?.model)
                || snapshot.model,
            api: normalizeApiDisplayName(chatArr[mesId].swipe_info?.[swipeId]?.extra?.api)
                || normalizeApiDisplayName(chatArr[mesId].extra?.api)
                || snapshot.api,
            preset: snapshot.preset,
            capturedAt: new Date().toISOString(),
        });
        persistChatQuietly();
        refreshModelPresetSlipForMessage(mesId, true);
        return;
    }

    commitPendingGenerationToMessage(mesId);
}

function handleGenerationEndedOrStopped() {
    const state = getSlipState();
    if (!state.pendingGeneration) {
        return;
    }
    alignPendingGenerationWithLiveChat();
    const pending = state.pendingGeneration;
    if (!pending) {
        return;
    }
    const chatArr = getChatArray();
    const msg = chatArr[pending.targetMesId];
    if (msg && !msg.is_user && !msg.is_system) {
        const hasContentOnTarget = Array.isArray(msg.swipes)
            ? Boolean(String(msg.swipes[pending.targetSwipeId] ?? '').trim())
            : (pending.targetSwipeId === 0 && Boolean(String(msg.mes ?? '').trim()));
        if (hasContentOnTarget) {
            commitPendingGenerationToMessage(pending.targetMesId);
            return;
        }
    }
    state.pendingGeneration = null;
}

function cycleDisplayModeInteractive() {
    const nextMode = cycleSlipDisplayMode(settings.modelPresetSlipDisplayMode);
    settings.modelPresetSlipDisplayMode = nextMode;
    saveExtensionSettings();

    const modeSelect = document.getElementById('bai_bai_toolkit_model_preset_slip_mode');
    if (modeSelect instanceof HTMLSelectElement) {
        modeSelect.value = nextMode;
    }

    refreshAllModelPresetSlips(true);
    const suffix = nextMode === 'off' ? '；双击任意 AI 角色名可重新唤起' : '';
    globalThis.toastr?.info?.(`模型预设笺：${SLIP_DISPLAY_MODE_LABELS[nextMode]}${suffix}`, '柏宝箱');
}

function bindChatDoubleClickDelegates() {
    const chatJq = globalThis.$?.('#chat');
    if (!chatJq?.length) {
        return;
    }
    chatJq.off(SLIP_EVENT_NS);
    chatJq.on(`dblclick${SLIP_EVENT_NS}`, `.${SLIP_INNER_CLASS}`, (event) => {
        if (settings.modelPresetSlipEnabled !== true) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        cycleDisplayModeInteractive();
    });
    chatJq.on(`dblclick${SLIP_EVENT_NS}`, '.mes[is_user="false"] .mes_block > .ch_name', (event) => {
        if (settings.modelPresetSlipEnabled !== true) {
            return;
        }
        if (normalizeSlipDisplayMode(settings.modelPresetSlipDisplayMode) !== 'off') {
            return;
        }
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('button, a, .mes_button, .extraMesButtons')) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        cycleDisplayModeInteractive();
    });
}

function installModelPresetSlip() {
    const state = getSlipState();
    if (state.installed) {
        ensureModelPresetSlipStyle(true);
        bindChatDoubleClickDelegates();
        refreshAllModelPresetSlips(true);
        return;
    }

    ensureModelPresetSlipStyle(true);
    bindChatDoubleClickDelegates();

    const ctx = getStContext();
    const eventSource = scriptModule.eventSource || ctx?.eventSource;
    const eventTypes = scriptModule.event_types || ctx?.eventTypes || ctx?.event_types || {};

    const registerEvent = (eventName, handler) => {
        if (!eventName || typeof eventSource?.on !== 'function') {
            return;
        }
        eventSource.on(eventName, handler);
        state.eventHandlers.push({ eventSource, eventName, handler });
    };

    registerEvent(eventTypes.GENERATION_STARTED, handleGenerationStarted);
    registerEvent(eventTypes.CHAT_COMPLETION_SETTINGS_READY, handleChatCompletionSettingsReady);
    registerEvent(eventTypes.STREAM_TOKEN_RECEIVED, () => {
        alignPendingGenerationWithLiveChat();
    });
    registerEvent(eventTypes.MESSAGE_RECEIVED, handleMessageReceived);
    registerEvent(eventTypes.GENERATION_ENDED, handleGenerationEndedOrStopped);
    registerEvent(eventTypes.GENERATION_STOPPED, handleGenerationEndedOrStopped);
    registerEvent(eventTypes.CHARACTER_MESSAGE_RENDERED, (mesId) => {
        alignPendingGenerationWithLiveChat();
        const parsed = Number(mesId);
        if (Number.isInteger(parsed) && parsed >= 0) {
            refreshModelPresetSlipForMessage(parsed, true);
        } else {
            scheduleRefreshAllModelPresetSlips(true);
        }
    });
    registerEvent(eventTypes.MESSAGE_SWIPED, (mesId) => {
        const parsed = Number(mesId);
        if (Number.isInteger(parsed) && parsed >= 0) {
            refreshModelPresetSlipForMessage(parsed, true);
        } else {
            scheduleRefreshAllModelPresetSlips(true);
        }
    });
    registerEvent(eventTypes.MESSAGE_UPDATED, (mesId) => {
        const parsed = Number(mesId);
        if (Number.isInteger(parsed) && parsed >= 0) {
            refreshModelPresetSlipForMessage(parsed, true);
        } else {
            scheduleRefreshAllModelPresetSlips(true);
        }
    });
    registerEvent(eventTypes.MESSAGE_EDITED, (mesId) => {
        const parsed = Number(mesId);
        if (Number.isInteger(parsed) && parsed >= 0) {
            refreshModelPresetSlipForMessage(parsed, true);
        }
    });
    registerEvent(eventTypes.MORE_MESSAGES_LOADED, () => {
        scheduleRefreshAllModelPresetSlips(true);
    });
    registerEvent(eventTypes.CHAT_CHANGED, () => {
        state.pendingGeneration = null;
        state.slipCache.clear();
        bindChatDoubleClickDelegates();
        scheduleRefreshAllModelPresetSlips(true);
    });

    if (typeof MutationObserver === 'function') {
        state.chatObserver = new MutationObserver(handleTargetedChatMutations);
        const chatEl = document.getElementById('chat');
        if (chatEl) {
            state.observedChatEl = chatEl;
            state.chatObserver.observe(chatEl, { childList: true, subtree: true });
        }
    }

    state.installed = true;
    refreshAllModelPresetSlips(true);
}

function teardownModelPresetSlip() {
    const state = getSlipState();
    if (state.refreshTimer !== null) {
        clearTimeout(state.refreshTimer);
        state.refreshTimer = null;
    }
    state.chatObserver?.disconnect();
    state.chatObserver = null;
    state.observedChatEl = null;

    for (const { eventSource, eventName, handler } of state.eventHandlers) {
        try {
            if (typeof eventSource?.removeListener === 'function') {
                eventSource.removeListener(eventName, handler);
            } else if (typeof eventSource?.off === 'function') {
                eventSource.off(eventName, handler);
            }
        } catch {
            // ignore
        }
    }
    state.eventHandlers = [];
    state.pendingGeneration = null;
    state.slipCache.clear();
    state.installed = false;

    globalThis.$?.('#chat')?.off?.(SLIP_EVENT_NS);
    if (typeof document !== 'undefined') {
        document.querySelectorAll(`#chat .${SLIP_WRAP_CLASS}`).forEach(node => node.remove());
    }
    ensureModelPresetSlipStyle(false);
}

function applyModelPresetSlip() {
    if (settings.modelPresetSlipEnabled === true) {
        installModelPresetSlip();
    } else {
        teardownModelPresetSlip();
    }
}

export {
    DEFAULT_SLIP_ICON,
    applyModelPresetSlip,
    refreshAllModelPresetSlips,
    refreshModelPresetSlipForMessage,
};
