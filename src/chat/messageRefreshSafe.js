/**
 * 消息安全刷新、TavernHelper 变量状态栏唤醒（兼容标准酒馆与 TauriTavern 2.5 托管 ChatSurface）
 * 及外部 .mes_block 状态栏去重/编辑态保护统一模块。
 */
import * as scriptModule from '@sillytavern/script';
import {
    GENERATION_SWIPE_PREVIEW_BAR_CLASS,
    STATUS_BAR_RENDER_GUARD_SHELL_CLASS,
    STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS,
    STREAMING_REGEX_DEFER_STATE_KEY,
} from './constants.js';
import {
    doesTextMatchAnyStatusPayload,
    extractCustomXmlStatusPayloads,
    isExternalStatusBarDuplicateOfMesText,
    isFrontendHtmlCodeText,
    normalizeCompactText,
} from './messageRefreshSafeCore.js';
import { LOG_PREFIX, extensionState } from './state.js';

const TH_REQUEST_RENDER_MESSAGE_EVENT = 'TH_REQUEST_RENDER_MESSAGE';
const HYGIENE_STATE_KEY = '__baiBaiToolkitStatusBarHygieneState';
const HYGIENE_STYLE_ID = 'bai_bai_toolkit_status_bar_hygiene_style';
const EDIT_HIDDEN_EXT_STATUSBAR_CLASS = 'bbt-ext-sb-hidden-during-edit';
const MANAGED_REDISPLAY_COOLDOWN_MS = 1200;

const NATIVE_MES_BLOCK_CHILD_SELECTOR = [
    'textarea',
    'style',
    'script',
    'link',
    '.ch_name',
    '.mes_reasoning_details',
    '.mes_reasoning_header',
    '.mes_reasoning',
    '.mes_text',
    '.mes_edit',
    '.mes_edit_buttons',
    '.edit_textarea',
    '.mes_edit_done',
    '.mes_edit_cancel',
    '.mes_bias',
    '.mes_media',
    '.mes_img_container',
    '.mes_img',
    '.mes_file_container',
    '.mes_file',
    '.mes_buttons',
    '.extraMesButtons',
    '.mes_bookmark',
    '.mes_timer',
    '.mes_tokens',
    '.token_count',
    '.mesIDDisplay',
    '.swipes-counter',
    '.swipe_left',
    '.swipe_right',
    '.swipeRightBlock',
    '.mes_edit_bottom_actions',
    '.bai-bai-toolkit-message-edit-bottom-actions',
    `.${GENERATION_SWIPE_PREVIEW_BAR_CLASS}`,
    '.bbt-mps-wrap',
    `.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS}`,
    `.${STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS}`,
    '[data-bbt-gsp-bar="true"]',
    '[data-bbt-gsp-hist-text="true"]',
    '[data-bbt-gsp-hist-reasoning="true"]',
    '[data-bai-bai-toolkit]',
    '[data-blai-diff-button]',
    '[data-blai-ui]',
    '.blai-diff-btn',
].join(', ');

const EXTERNAL_STATUS_BAR_MARKER_SELECTOR = [
    'iframe:not(.bbt-sbrg-iframe)',
    '.TH-render',
    '[data-th-render]',
    '[class*="th-render"]',
    '[data-status-bar]',
    '[class*="status-bar"]',
    '[class*="statusbar"]',
    '[class*="status_bar"]',
    '[class*="newspaper"]',
    '[data-newspaper]',
    '[class*="novel-header"]',
    '[class*="infobox"]',
    '[class*="hud-panel"]',
    '[class*="status-card"]',
    'style',
].join(', ');

function getHygieneState() {
    return extensionState[HYGIENE_STATE_KEY] ??= {
        installed: false,
        chatObserver: null,
        observedChatEl: null,
        eventHandlers: [],
        reconcileTimers: new Map(),
        lastManagedRedisplayAt: 0,
        lastManagedRedisplayMesId: -1,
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

function getMessageElementById(mesId) {
    if (!Number.isInteger(mesId) || mesId < 0 || typeof document === 'undefined') {
        return null;
    }
    return document.querySelector(`#chat .mes[mesid="${mesId}"]`);
}

function resolveMesElement(mesElOrId) {
    if (mesElOrId instanceof HTMLElement) {
        return mesElOrId;
    }
    const num = Number(mesElOrId);
    if (Number.isInteger(num) && num >= 0) {
        return getMessageElementById(num);
    }
    return null;
}

/**
 * 检测当前宿主是否运行在 TauriTavern 2.5 托管虚拟化 ChatSurface 下。
 * 该模式下 JS-Slash-Runner 关闭 useMessageIframeRuntimesStore / useMessageRecovery，
 * 仅在 ChatSurface prepareContent/didCommitContent 或 redisplayChat 时挂载变量状态栏 iframe。
 */
function isManagedTauriTavernChatSurface() {
    try {
        const query = globalThis.__TAURITAVERN__?.api?.chatSurface?.isManagedOwnershipRequired;
        return typeof query === 'function' && query() === true;
    } catch {
        return false;
    }
}

function isGenerationCurrentlyActive() {
    try {
        const processor = scriptModule.streamingProcessor || getStContext()?.streamingProcessor;
        if (processor && typeof processor === 'object' && !processor.isFinished && !processor.isStopped) {
            return true;
        }
        if (typeof scriptModule.isGenerating === 'function' && scriptModule.isGenerating()) {
            return true;
        }
        const ctx = getStContext();
        if (typeof ctx?.isGenerating === 'function' && ctx.isGenerating()) {
            return true;
        }
        if (scriptModule.is_send_press || ctx?.is_send_press) {
            return true;
        }
    } catch {
        // ignore
    }
    return false;
}

function runWithStreamingDeferBypassed(callback) {
    const deferState = extensionState[STREAMING_REGEX_DEFER_STATE_KEY];
    if (!deferState || typeof deferState !== 'object') {
        return callback();
    }
    deferState.bypassCount = (deferState.bypassCount || 0) + 1;
    try {
        return callback();
    } finally {
        deferState.bypassCount = Math.max(0, (deferState.bypassCount || 1) - 1);
    }
}

function isElementHiddenForDisplay(el) {
    if (!(el instanceof HTMLElement)) {
        return true;
    }
    if (el.hidden || el.classList.contains('hidden') || el.classList.contains('hidden!') || el.classList.contains(EDIT_HIDDEN_EXT_STATUSBAR_CLASS)) {
        return true;
    }
    if (el.style.display === 'none' || el.style.visibility === 'hidden') {
        return true;
    }
    try {
        const computed = getComputedStyle(el);
        return computed.display === 'none' || computed.visibility === 'hidden';
    } catch {
        return false;
    }
}

function extractVisibleText(el) {
    if (!(el instanceof HTMLElement)) {
        return '';
    }
    try {
        const clone = el.cloneNode(true);
        if (clone instanceof HTMLElement) {
            clone.querySelectorAll('style, script, noscript, template, textarea, pre, .bbt-mps-wrap, .bbt-gsp-bar, .bbt-sbrg-shell, .bbt-sbrg-unhidden-frame').forEach((junk) => {
                junk.remove();
            });
            return String(clone.textContent || '');
        }
    } catch {
        // fallback below
    }
    return String(el.textContent || '');
}

function hasRichStatusBarMarker(el) {
    if (!(el instanceof HTMLElement)) {
        return false;
    }
    try {
        if (el.matches(EXTERNAL_STATUS_BAR_MARKER_SELECTOR)) {
            return true;
        }
        return Boolean(el.querySelector(EXTERNAL_STATUS_BAR_MARKER_SELECTOR));
    } catch {
        return false;
    }
}

/**
 * 获取直接挂载在 .mes_block 下、位于 .mes_text 之外的非原生第三方兄弟节点。
 * 严格排除酒馆原生节点、柏宝箱自身节点、ST-Purifier 按钮以及酒馆助手流式托管节点（当 .mes_text 被其隐藏时）。
 */
function getExternalMesBlockNodes(mesEl) {
    if (!(mesEl instanceof HTMLElement)) {
        return [];
    }
    const mesBlock = mesEl.querySelector('.mes_block');
    if (!(mesBlock instanceof HTMLElement)) {
        return [];
    }
    const mesText = mesBlock.querySelector(':scope > .mes_text:not([data-bbt-gsp-hist-text="true"])');
    const mesTextHiddenByStreaming = Boolean(mesText && (mesText.classList.contains('hidden!') || mesText.classList.contains('hidden')));

    const external = [];
    for (const child of Array.from(mesBlock.children)) {
        if (!(child instanceof HTMLElement)) {
            continue;
        }
        if (child.matches(NATIVE_MES_BLOCK_CHILD_SELECTOR)) {
            continue;
        }
        // 酒馆助手流式渲染模式会将 .mes_text 隐藏并挂载 .TH-streaming，属于合法流式正文宿主，绝不误删
        if (child.classList.contains('TH-streaming') && mesTextHiddenByStreaming) {
            continue;
        }
        external.push(child);
    }
    return external;
}

function isLikelyExternalStatusBarNode(node, messageText) {
    if (!(node instanceof HTMLElement)) {
        return false;
    }

    // 1. 类名/属性/子结构明显是状态栏、报纸头或前端卡片
    if (hasRichStatusBarMarker(node)) {
        return true;
    }

    const classAndId = `${node.className || ''} ${node.id || ''}`.toLowerCase();
    if (/(?:newspaper|status[-_]?bar|statusbar|novel[-_]?header|infobox|hud|card|panel|banner|header[-_]?box|th-)/i.test(classAndId)) {
        return true;
    }

    // 2. 可见文本命中当前消息原文中的自定义 XML 状态栏（如 <newspaper>...</newspaper>）
    const payloads = extractCustomXmlStatusPayloads(messageText);
    if (payloads.length > 0) {
        const compactExtText = normalizeCompactText(extractVisibleText(node));
        if (doesTextMatchAnyStatusPayload(compactExtText, payloads)) {
            return true;
        }
    }

    return false;
}

/**
 * 在调用 updateMessageBlock 重绘 .mes_text 之前，先清理直接残留在 .mes_block 里的旧外部状态栏卡片，
 * 防止重绘后 .mes_text 产出新卡片而旧卡片继续挂在 .mes_block 外部导致双份与编辑框外残留。
 */
function pruneExternalStatusBarsBeforeRefresh(mesElOrId, message) {
    const mesEl = resolveMesElement(mesElOrId);
    if (!mesEl) {
        return 0;
    }
    const externalNodes = getExternalMesBlockNodes(mesEl);
    if (externalNodes.length === 0) {
        return 0;
    }

    const messageText = String(message?.extra?.display_text ?? message?.mes ?? '');
    let removed = 0;
    for (const node of externalNodes) {
        if (!isLikelyExternalStatusBarNode(node, messageText)) {
            continue;
        }
        try {
            node.remove();
            removed += 1;
        } catch {
            // ignore
        }
    }
    return removed;
}

/**
 * 渲染稳定后对单条楼层做无副作用去重：
 * 1. 若 .mes_block 外部可见状态栏卡片与 .mes_text 内已渲染内容重复，移除外部孤儿副本（确保编辑框外也不残留）；
 * 2. 若 .mes_block 外部堆叠了多份相同可见状态栏卡片，仅保留最新一份。
 */
function reconcileDuplicateStatusBarsInMessage(mesElOrId, messageOverride = null) {
    const mesEl = resolveMesElement(mesElOrId);
    if (!mesEl || mesEl.querySelector('#curEditTextarea, .edit_textarea')) {
        return 0;
    }

    const externalNodes = getExternalMesBlockNodes(mesEl);
    if (externalNodes.length === 0) {
        return 0;
    }

    const mesId = Number(mesEl.getAttribute('mesid'));
    const message = messageOverride || (Number.isInteger(mesId) && mesId >= 0 ? getChatArray()[mesId] : null);
    const messageText = String(message?.extra?.display_text ?? message?.mes ?? '');
    const mesText = mesEl.querySelector('.mes_block > .mes_text:not([data-bbt-gsp-hist-text="true"])')
        || mesEl.querySelector('.mes_text:not([data-bbt-gsp-hist-text="true"])');

    const mesTextVisible = Boolean(mesText instanceof HTMLElement && !isElementHiddenForDisplay(mesText));
    const mesCompactText = mesTextVisible ? normalizeCompactText(extractVisibleText(mesText)) : '';
    const mesHasRichMarker = Boolean(mesTextVisible && hasRichStatusBarMarker(mesText));
    const payloads = extractCustomXmlStatusPayloads(messageText);

    let removed = 0;
    const survivingExternal = [];

    for (const extNode of externalNodes) {
        if (isElementHiddenForDisplay(extNode)) {
            survivingExternal.push(extNode);
            continue;
        }

        const extCompactText = normalizeCompactText(extractVisibleText(extNode));
        const extIsStatusCard = isLikelyExternalStatusBarNode(extNode, messageText);
        const extHasRichMarker = hasRichStatusBarMarker(extNode);

        if (isExternalStatusBarDuplicateOfMesText({
            extCompactText,
            mesCompactText,
            extIsStatusCard,
            payloads,
            extHasRichMarker,
            mesHasRichMarker,
        })) {
            try {
                extNode.remove();
                removed += 1;
                continue;
            } catch {
                // ignore
            }
        }

        survivingExternal.push(extNode);
    }

    // 若 .mes_block 外部仍有多个内容完全相同的可见状态栏兄弟节点，仅保留最后一份
    const seenBySig = new Map();
    for (const extNode of survivingExternal) {
        if (isElementHiddenForDisplay(extNode)) {
            continue;
        }
        const extCompactText = normalizeCompactText(extractVisibleText(extNode));
        const extIsStatusCard = isLikelyExternalStatusBarNode(extNode, messageText);
        if (!extIsStatusCard && extCompactText.length < 10) {
            continue;
        }
        const tag = String(extNode.tagName || '').toLowerCase();
        const sig = extCompactText.length >= 6
            ? `${tag}:${extCompactText}`
            : (hasRichStatusBarMarker(extNode) ? `${tag}:rich:${String(extNode.className || '').trim()}` : '');
        if (!sig) {
            continue;
        }
        const prev = seenBySig.get(sig);
        if (prev && prev !== extNode) {
            try {
                prev.remove();
                removed += 1;
            } catch {
                // ignore
            }
        }
        seenBySig.set(sig, extNode);
    }

    return removed;
}

/**
 * 编辑态保护：当某楼层打开铅笔编辑框（#curEditTextarea）时，隐藏挂在 .mes_block 外部的第三方状态栏节点，
 * 彻底杜绝“点了铅笔编辑框外边还挂着一张状态栏”的问题；退出编辑后自动恢复并做一次去重收敛。
 */
function syncExternalStatusBarVisibilityForEditMode(mesEl) {
    if (!(mesEl instanceof HTMLElement)) {
        return;
    }

    const isEditing = Boolean(mesEl.querySelector('#curEditTextarea, .edit_textarea'));
    if (isEditing) {
        const mesId = Number(mesEl.getAttribute('mesid'));
        const message = Number.isInteger(mesId) && mesId >= 0 ? getChatArray()[mesId] : null;
        const messageText = String(message?.extra?.display_text ?? message?.mes ?? '');
        const externalNodes = getExternalMesBlockNodes(mesEl);
        for (const node of externalNodes) {
            if (isLikelyExternalStatusBarNode(node, messageText) || normalizeCompactText(extractVisibleText(node)).length >= 6) {
                node.classList.add(EDIT_HIDDEN_EXT_STATUSBAR_CLASS);
            }
        }
        return;
    }

    const hiddenNodes = mesEl.querySelectorAll(`.${EDIT_HIDDEN_EXT_STATUSBAR_CLASS}`);
    if (hiddenNodes.length > 0) {
        hiddenNodes.forEach(node => node.classList.remove(EDIT_HIDDEN_EXT_STATUSBAR_CLASS));
        reconcileDuplicateStatusBarsInMessage(mesEl);
    }
}

function hasUnmountedFrontendPreInMessage(mesEl) {
    if (!(mesEl instanceof HTMLElement)) {
        return false;
    }
    const mesText = mesEl.querySelector('.mes_text:not([data-bbt-gsp-hist-text="true"])');
    if (!(mesText instanceof HTMLElement)) {
        return false;
    }
    const pres = mesText.querySelectorAll('pre');
    for (const pre of pres) {
        if (!(pre instanceof HTMLElement)) {
            continue;
        }
        const rawText = String((pre.querySelector('code') || pre).textContent || '');
        if (!isFrontendHtmlCodeText(rawText)) {
            continue;
        }
        const thParent = pre.closest('.TH-render');
        if (thParent instanceof HTMLElement && thParent.querySelector('iframe:not(.bbt-sbrg-iframe)')) {
            continue;
        }
        if (
            pre.nextElementSibling instanceof HTMLElement
            && (pre.nextElementSibling.tagName === 'IFRAME'
                || Boolean(pre.nextElementSibling.querySelector('iframe:not(.bbt-sbrg-iframe)')))
        ) {
            continue;
        }
        return true;
    }
    return false;
}

function scheduleManagedChatSurfaceFallbackIfNeeded(mesId) {
    if (!isManagedTauriTavernChatSurface() || !Number.isInteger(mesId) || mesId < 0) {
        return;
    }

    const checkAndRedisplay = () => {
        if (isGenerationCurrentlyActive()) {
            return;
        }
        const mesEl = getMessageElementById(mesId);
        if (!mesEl || mesEl.querySelector('#curEditTextarea, .edit_textarea')) {
            return;
        }
        if (!hasUnmountedFrontendPreInMessage(mesEl)) {
            return;
        }

        const state = getHygieneState();
        const now = Date.now();
        if (state.lastManagedRedisplayMesId === mesId && now - state.lastManagedRedisplayAt < MANAGED_REDISPLAY_COOLDOWN_MS) {
            return;
        }
        state.lastManagedRedisplayAt = now;
        state.lastManagedRedisplayMesId = mesId;

        const ctx = getStContext();
        const redisplayFn = typeof scriptModule.redisplayChat === 'function'
            ? scriptModule.redisplayChat
            : (typeof ctx?.redisplayChat === 'function' ? ctx.redisplayChat : null);

        if (typeof redisplayFn === 'function') {
            try {
                void Promise.resolve(redisplayFn({ startIndex: mesId, fade: false })).catch((error) => {
                    console.debug(`${LOG_PREFIX} managed ChatSurface redisplayChat failed`, error);
                });
            } catch (error) {
                console.debug(`${LOG_PREFIX} managed ChatSurface redisplayChat threw`, error);
            }
        }
    };

    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
            setTimeout(checkAndRedisplay, 80);
        });
    } else {
        setTimeout(checkAndRedisplay, 96);
    }
}

/**
 * 精准唤醒酒馆助手（JS-Slash-Runner）重新渲染前端/变量状态栏 iframe：
 * - 标准模式：发 MESSAGE_UPDATED（非流式 store）+ TH_REQUEST_RENDER_MESSAGE（酒馆助手私有事件，同时唤醒非流式与流式渲染且绝不惊动第三方普通状态栏脚本）；
 * - TauriTavern 2.5 托管 ChatSurface 模式：若刷新后仍残留未挂载的原始前端 <pre><code>，自动触发局部 redisplayChat 让宿主重新执行 prepareContent / mountRuntime。
 */
async function wakeTavernHelperRenderForMessage(
    mesId,
    {
        emitUpdated = true,
        emitThRender = true,
        emitEdited = false,
        allowManagedRedisplay = true,
    } = {},
) {
    if (!Number.isInteger(mesId) || mesId < 0) {
        return;
    }

    const ctx = getStContext();
    const eventSource = scriptModule.eventSource || ctx?.eventSource;
    const eventTypes = scriptModule.event_types || ctx?.eventTypes || ctx?.event_types;

    if (eventSource && typeof eventSource.emit === 'function') {
        if (emitUpdated && eventTypes?.MESSAGE_UPDATED) {
            try {
                await eventSource.emit(eventTypes.MESSAGE_UPDATED, mesId);
            } catch (error) {
                console.debug(`${LOG_PREFIX} wakeTavernHelper MESSAGE_UPDATED failed`, error);
            }
        }

        if (emitThRender) {
            try {
                await eventSource.emit(TH_REQUEST_RENDER_MESSAGE_EVENT, mesId);
            } catch (error) {
                console.debug(`${LOG_PREFIX} wakeTavernHelper TH_REQUEST_RENDER_MESSAGE failed`, error);
            }
        }

        if (emitEdited && eventTypes?.MESSAGE_EDITED) {
            try {
                await eventSource.emit(eventTypes.MESSAGE_EDITED, mesId);
            } catch (error) {
                console.debug(`${LOG_PREFIX} wakeTavernHelper MESSAGE_EDITED failed`, error);
            }
        }
    }

    if (allowManagedRedisplay) {
        scheduleManagedChatSurfaceFallbackIfNeeded(mesId);
    }
}

function schedulePostRefreshReconcile(mesId, message = null, delays = [80, 280]) {
    if (!Number.isInteger(mesId) || mesId < 0) {
        return;
    }

    const state = getHygieneState();
    const existing = state.reconcileTimers.get(mesId);
    if (Array.isArray(existing)) {
        existing.forEach(timer => clearTimeout(timer));
    }

    const timers = delays.map((delay) => setTimeout(() => {
        if (isGenerationCurrentlyActive()) {
            return;
        }
        const mesEl = getMessageElementById(mesId);
        if (!mesEl) {
            return;
        }
        syncExternalStatusBarVisibilityForEditMode(mesEl);
        reconcileDuplicateStatusBarsInMessage(mesEl, message);
    }, delay));

    state.reconcileTimers.set(mesId, timers);
}

/**
 * 统一安全刷新单条消息 DOM：
 * 1. 先清理残留的外部 .mes_block 状态栏旧副本；
 * 2. 绕过流式正则跳过开关，调用宿主 updateMessageBlock 重建 .mes_text；
 * 3. 立即并延迟做外部状态栏去重收敛；
 * 4. 精准唤醒酒馆助手（含标准/流式/TauriTavern 托管 ChatSurface）渲染变量状态栏 iframe。
 */
async function safeRefreshMessageDisplay(
    mesId,
    message,
    {
        emitUpdated = true,
        emitThRender = true,
        emitEdited = false,
        allowManagedRedisplay = true,
        updateBlockFn = null,
    } = {},
) {
    if (!Number.isInteger(mesId) || mesId < 0 || !message) {
        return false;
    }

    const mesEl = getMessageElementById(mesId);
    if (mesEl) {
        pruneExternalStatusBarsBeforeRefresh(mesEl, message);
    }

    const ctx = getStContext();
    const updater = typeof updateBlockFn === 'function'
        ? updateBlockFn
        : (typeof scriptModule.updateMessageBlock === 'function'
            ? scriptModule.updateMessageBlock
            : (typeof ctx?.updateMessageBlock === 'function' ? ctx.updateMessageBlock : null));

    if (!updater) {
        return false;
    }

    await runWithStreamingDeferBypassed(() => updater(mesId, message));

    const refreshedMesEl = getMessageElementById(mesId);
    if (refreshedMesEl) {
        reconcileDuplicateStatusBarsInMessage(refreshedMesEl, message);
    }

    await wakeTavernHelperRenderForMessage(mesId, {
        emitUpdated,
        emitThRender,
        emitEdited,
        allowManagedRedisplay,
    });

    schedulePostRefreshReconcile(mesId, message, [80, 280]);
    return true;
}

function ensureHygieneStyle() {
    if (typeof document === 'undefined' || document.getElementById(HYGIENE_STYLE_ID)) {
        return;
    }
    const style = document.createElement('style');
    style.id = HYGIENE_STYLE_ID;
    style.textContent = `
.${EDIT_HIDDEN_EXT_STATUSBAR_CLASS} {
    display: none !important;
}
`;
    document.head.appendChild(style);
}

function syncAllEditingMessagesExternalStatusBars() {
    if (typeof document === 'undefined') {
        return;
    }
    const chatEl = document.getElementById('chat');
    if (!(chatEl instanceof HTMLElement)) {
        return;
    }
    const editingOrHiddenMes = new Set();
    chatEl.querySelectorAll('#curEditTextarea, .edit_textarea').forEach((editor) => {
        const mesEl = editor.closest('.mes[mesid]');
        if (mesEl instanceof HTMLElement) {
            editingOrHiddenMes.add(mesEl);
        }
    });
    chatEl.querySelectorAll(`.${EDIT_HIDDEN_EXT_STATUSBAR_CLASS}`).forEach((hiddenNode) => {
        const mesEl = hiddenNode.closest('.mes[mesid]');
        if (mesEl instanceof HTMLElement) {
            editingOrHiddenMes.add(mesEl);
        }
    });
    editingOrHiddenMes.forEach((mesEl) => {
        syncExternalStatusBarVisibilityForEditMode(mesEl);
    });
}

function ensureHygieneChatObserver(state) {
    if (typeof document === 'undefined' || typeof MutationObserver !== 'function') {
        return;
    }
    const chatEl = document.getElementById('chat');
    if (!(chatEl instanceof HTMLElement)) {
        return;
    }
    if (state.observedChatEl === chatEl && state.chatObserver) {
        return;
    }

    state.chatObserver?.disconnect();
    state.observedChatEl = chatEl;
    let editSyncScheduled = false;

    state.chatObserver = new MutationObserver((mutations) => {
        let shouldSyncEdit = false;
        const touchedMesIds = new Set();

        for (const mutation of mutations) {
            if (mutation.type !== 'childList') {
                continue;
            }
            const target = mutation.target;
            if (target instanceof HTMLElement) {
                if (target.classList.contains('mes_text') || target.classList.contains('mes_block')) {
                    for (const node of [...mutation.addedNodes, ...mutation.removedNodes]) {
                        if (node instanceof HTMLElement && (node.id === 'curEditTextarea' || node.classList.contains('edit_textarea') || Boolean(node.querySelector?.('#curEditTextarea, .edit_textarea')))) {
                            shouldSyncEdit = true;
                        }
                    }
                    if (target.classList.contains('mes_block') && mutation.addedNodes.length > 0 && !isGenerationCurrentlyActive()) {
                        const mesEl = target.closest('.mes[mesid]');
                        const id = Number(mesEl?.getAttribute('mesid'));
                        if (Number.isInteger(id) && id >= 0) {
                            touchedMesIds.add(id);
                        }
                    }
                }
            }
        }

        if (shouldSyncEdit && !editSyncScheduled) {
            editSyncScheduled = true;
            queueMicrotask(() => {
                editSyncScheduled = false;
                syncAllEditingMessagesExternalStatusBars();
            });
        }

        if (touchedMesIds.size > 0) {
            touchedMesIds.forEach(id => schedulePostRefreshReconcile(id, null, [60, 260]));
        }
    });

    state.chatObserver.observe(chatEl, { childList: true, subtree: true });
}

/**
 * 安装轻量级常驻状态栏卫生守护（独立于「未隐藏楼层自动补救」开关，始终生效）：
 * - 绝不改动 .mes_text 正文或变量状态栏 iframe；
 * - 仅在楼层渲染稳定后清理 .mes_block 外部重复状态栏，并在点击铅笔编辑时自动隐藏外部残留状态栏。
 */
function installMessageStatusBarHygiene() {
    const state = getHygieneState();
    ensureHygieneStyle();
    ensureHygieneChatObserver(state);

    if (state.installed) {
        return;
    }

    const ctx = getStContext();
    const eventSource = scriptModule.eventSource || ctx?.eventSource;
    const eventTypes = scriptModule.event_types || ctx?.eventTypes || ctx?.event_types;

    if (eventSource && typeof eventSource.on === 'function' && eventTypes) {
        const register = (eventName, handler) => {
            if (!eventName) {
                return;
            }
            eventSource.on(eventName, handler);
            state.eventHandlers.push({ eventName, handler });
        };

        const handleMessageSettled = (mesId) => {
            const parsed = Number(mesId);
            if (Number.isInteger(parsed) && parsed >= 0) {
                schedulePostRefreshReconcile(parsed, null, [120, 420]);
            }
        };

        register(eventTypes.CHARACTER_MESSAGE_RENDERED, handleMessageSettled);
        register(eventTypes.MESSAGE_UPDATED, handleMessageSettled);
        register(eventTypes.MESSAGE_EDITED, handleMessageSettled);
        register(eventTypes.MESSAGE_SWIPED, handleMessageSettled);
        register(eventTypes.GENERATION_ENDED, () => {
            const chatArr = getChatArray();
            if (chatArr.length > 0) {
                schedulePostRefreshReconcile(chatArr.length - 1, null, [180, 520]);
            }
        });
        register(eventTypes.CHAT_CHANGED, () => {
            for (const timers of state.reconcileTimers.values()) {
                timers.forEach(timer => clearTimeout(timer));
            }
            state.reconcileTimers.clear();
            ensureHygieneChatObserver(state);
        });
        register(eventTypes.CHAT_LOADED, () => {
            ensureHygieneChatObserver(state);
        });
    }

    state.installed = true;
}

export {
    EDIT_HIDDEN_EXT_STATUSBAR_CLASS,
    TH_REQUEST_RENDER_MESSAGE_EVENT,
    getExternalMesBlockNodes,
    hasUnmountedFrontendPreInMessage,
    installMessageStatusBarHygiene,
    isLikelyExternalStatusBarNode,
    isManagedTauriTavernChatSurface,
    pruneExternalStatusBarsBeforeRefresh,
    reconcileDuplicateStatusBarsInMessage,
    safeRefreshMessageDisplay,
    schedulePostRefreshReconcile,
    syncExternalStatusBarVisibilityForEditMode,
    wakeTavernHelperRenderForMessage,
};
