/**
 * 消息安全刷新、TavernHelper 变量状态栏唤醒（兼容标准酒馆与 TauriTavern 2.5 托管 ChatSurface）、
 * 跨层/同层双状态栏全自动消重、编辑态 0ms 纯 CSS 保护，以及免 F12 末楼脱敏 DOM 诊断快照模块。
 */
import * as scriptModule from '@sillytavern/script';
import { EXTENSION_VERSION } from '../features/constants.js';
import {
    GENERATION_SWIPE_PREVIEW_BAR_CLASS,
    STATUS_BAR_RENDER_GUARD_SHELL_CLASS,
    STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS,
    STREAMING_REGEX_DEFER_STATE_KEY,
} from './constants.js';
import {
    doesTextMatchAnyStatusPayload,
    extractCustomXmlStatusPayloads,
    findIntraContainerDuplicateIndices,
    findMatchingStatusPayload,
    formatSanitizedDomDiagnosticReport,
    hashCompactText,
    isExternalStatusBarDuplicateOfMesText,
    isFrontendHtmlCodeText,
    normalizeCompactText,
} from './messageRefreshSafeCore.js';
import { LOG_PREFIX, extensionState, settings } from './state.js';

const TH_REQUEST_RENDER_MESSAGE_EVENT = 'TH_REQUEST_RENDER_MESSAGE';
const HYGIENE_STATE_KEY = '__baiBaiToolkitStatusBarHygieneState';
const HYGIENE_STYLE_ID = 'bai_bai_toolkit_status_bar_hygiene_style';
const EDIT_HIDDEN_EXT_STATUSBAR_CLASS = 'bbt-ext-sb-hidden-during-edit';
const MUTED_DUPLICATE_MES_TEXT_CLASS = 'bbt-hygiene-muted-mes-text';
const MANAGED_REDISPLAY_COOLDOWN_MS = 1200;
const STREAM_RECONCILE_THROTTLE_MS = 180;

const NATIVE_MES_DIRECT_CHILD_SELECTOR = [
    '.mes_block',
    '.mesAvatarWrapper',
    '.avatar',
    '.swipe_left',
    '.swipe_right',
    '.swipeRightBlock',
    '.del_checkbox',
    '.mes_Select',
    'input',
    'textarea',
    'style',
    'script',
    'link',
    '[data-bai-bai-toolkit]',
].join(', ');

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
    '#curEditTextarea',
    '.mes_edit_done',
    '.mes_edit_cancel',
    '.mes_bias',
    '.mes_media',
    '.mes_media_wrapper',
    '.mes_img_container',
    '.mes_img',
    '.mes_file_container',
    '.mes_file_wrapper',
    '.mes_file',
    '.mes_swipe_tool_calls',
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

const PROTECTED_INTRA_BODY_CHILD_SELECTOR = [
    'style',
    'script',
    'link',
    'meta',
    'template',
    'noscript',
    'textarea',
    '#curEditTextarea',
    '.edit_textarea',
    'pre',
    'code',
    'iframe',
    '.TH-render',
    '[data-th-render]',
    '.mes_edit_bottom_actions',
    '.bai-bai-toolkit-message-edit-bottom-actions',
    `.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS}`,
    `.${STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS}`,
    '[data-bbt-gsp-hist-sentinel="true"]',
    '[data-bai-bai-toolkit]',
].join(', ');

function isZeroInterferenceModeActive() {
    return settings.chatRenderZeroInterferenceEnabled === true;
}

function getHygieneState() {
    return extensionState[HYGIENE_STATE_KEY] ??= {
        installed: false,
        chatObserver: null,
        observedChatEl: null,
        docClickHandler: null,
        eventHandlers: [],
        reconcileTimers: new Map(),
        streamThrottleTimer: null,
        forceCleanRefreshTimer: null,
        lastStreamReconcileAt: 0,
        lastManagedRedisplayAt: 0,
        lastManagedRedisplayMesId: -1,
        suppressObserverDepth: 0,
    };
}

function addClassIfMissing(el, ...classNames) {
    if (typeof HTMLElement === 'undefined' || !(el instanceof HTMLElement)) {
        return false;
    }
    let changed = false;
    for (const cls of classNames) {
        if (cls && !el.classList.contains(cls)) {
            el.classList.add(cls);
            changed = true;
        }
    }
    return changed;
}

function removeClassIfPresent(el, ...classNames) {
    if (typeof HTMLElement === 'undefined' || !(el instanceof HTMLElement)) {
        return false;
    }
    let changed = false;
    for (const cls of classNames) {
        if (cls && el.classList.contains(cls)) {
            el.classList.remove(cls);
            changed = true;
        }
    }
    return changed;
}

function runWithHygieneObserverSuppressed(callback) {
    const state = getHygieneState();
    state.suppressObserverDepth = (state.suppressObserverDepth || 0) + 1;
    try {
        return callback();
    } finally {
        state.suppressObserverDepth = Math.max(0, (state.suppressObserverDepth || 1) - 1);
    }
}

function hasHiddenClassToken(classAttrValue) {
    if (!classAttrValue) {
        return false;
    }
    const tokens = String(classAttrValue).trim().split(/\s+/);
    return tokens.includes('hidden') || tokens.includes('hidden!');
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
    if (typeof HTMLElement !== 'undefined' && mesElOrId instanceof HTMLElement) {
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
 */
function isManagedTauriTavernChatSurface() {
    try {
        const query = globalThis.__TAURITAVERN__?.api?.chatSurface?.isManagedOwnershipRequired;
        return typeof query === 'function' && query() === true;
    } catch {
        return false;
    }
}

/**
 * 仅检测流式处理器是否仍在实时吐字（不含存盘写文件期间的 is_send_press 锁），
 * 避免在流式刚收尾写盘（CHARACTER_MESSAGE_RENDERED -> saveChatConditional）这一关键窗口误跳过双状态栏消重。
 */
function isStreamingActivelyRunningForMes(targetMesId = null) {
    try {
        const processor = scriptModule.streamingProcessor || getStContext()?.streamingProcessor;
        if (processor && typeof processor === 'object' && !processor.isFinished && !processor.isStopped) {
            if (targetMesId === null || targetMesId === undefined) {
                return true;
            }
            const procMesId = Number(processor.messageId);
            if (!Number.isInteger(procMesId) || procMesId < 0 || procMesId === Number(targetMesId)) {
                return true;
            }
        }
    } catch {
        // ignore
    }
    return false;
}

function isGenerationBusyForRedisplay() {
    try {
        if (isStreamingActivelyRunningForMes()) {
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
    if (typeof HTMLElement === 'undefined' || !(el instanceof HTMLElement)) {
        return true;
    }
    if (
        el.hidden
        || el.classList.contains('hidden')
        || el.classList.contains('hidden!')
        || el.classList.contains(EDIT_HIDDEN_EXT_STATUSBAR_CLASS)
        || el.classList.contains(MUTED_DUPLICATE_MES_TEXT_CLASS)
    ) {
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
    if (typeof HTMLElement === 'undefined' || !(el instanceof HTMLElement)) {
        return '';
    }
    try {
        const clone = el.cloneNode(true);
        if (clone instanceof HTMLElement) {
            clone.querySelectorAll(
                'style, script, noscript, template, textarea, pre, .bbt-mps-wrap, .bbt-gsp-bar, .bbt-sbrg-shell, .bbt-sbrg-unhidden-frame',
            ).forEach((junk) => {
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
    if (typeof HTMLElement === 'undefined' || !(el instanceof HTMLElement)) {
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

function rescueUniqueInlineStyles(nodeToRemove, fallbackContainer) {
    if (
        typeof HTMLElement === 'undefined'
        || !(nodeToRemove instanceof HTMLElement)
        || !(fallbackContainer instanceof HTMLElement)
        || !fallbackContainer.isConnected
    ) {
        return;
    }
    try {
        const stylesToRescue = nodeToRemove.tagName === 'STYLE'
            ? [nodeToRemove]
            : Array.from(nodeToRemove.querySelectorAll('style'));
        if (stylesToRescue.length === 0) {
            return;
        }
        // 优先将抢救出的 <style> 挂载到外层 .mes_block，绝不往 .mes_text 头部插入节点以免偏移 TauriTavern morphRun 子节点下标
        const styleHost = (
            fallbackContainer.classList?.contains('mes_text')
            && fallbackContainer.parentElement instanceof HTMLElement
        )
            ? fallbackContainer.parentElement
            : (fallbackContainer.closest?.('.mes_block') || fallbackContainer);

        const existingCssSet = new Set(
            Array.from(styleHost.querySelectorAll('style'))
                .map(s => normalizeCompactText(s.textContent))
                .filter(Boolean),
        );
        for (const styleEl of stylesToRescue) {
            const cssText = String(styleEl.textContent || '').trim();
            const compactCss = normalizeCompactText(cssText);
            if (!compactCss || existingCssSet.has(compactCss)) {
                continue;
            }
            const clonedStyle = document.createElement('style');
            clonedStyle.textContent = cssText;
            styleHost.appendChild(clonedStyle);
            existingCssSet.add(compactCss);
        }
    } catch {
        // ignore style rescue errors
    }
}

/**
 * 获取直接挂载在 .mes_block（或 .mes）下、位于正文容器之外的非原生第三方状态栏候选节点。
 * 严格排除酒馆原生节点、柏宝箱自身节点、ST-Purifier 按钮以及正在合法接管正文的 .TH-streaming。
 */
function getExternalMesBlockNodes(mesEl) {
    if (typeof HTMLElement === 'undefined' || !(mesEl instanceof HTMLElement)) {
        return [];
    }
    const mesBlock = mesEl.querySelector('.mes_block');
    const mesText = mesBlock instanceof HTMLElement
        ? mesBlock.querySelector(':scope > .mes_text:not([data-bbt-gsp-hist-text="true"])')
        : null;
    const mesTextHiddenByStreaming = Boolean(
        mesText && (
            mesText.classList.contains('hidden!')
            || mesText.classList.contains('hidden')
            || mesText.classList.contains(MUTED_DUPLICATE_MES_TEXT_CLASS)
        ),
    );

    const external = [];

    // 1. 检查直接挂载在 .mes 顶层（与 .mes_block 同级）的非原生外部节点
    for (const topChild of Array.from(mesEl.children)) {
        if (!(topChild instanceof HTMLElement)) {
            continue;
        }
        if (topChild.matches(NATIVE_MES_DIRECT_CHILD_SELECTOR)) {
            continue;
        }
        if (topChild.querySelector('#curEditTextarea, .edit_textarea')) {
            continue;
        }
        external.push(topChild);
    }

    // 2. 检查挂载在 .mes_block 下的非原生兄弟节点
    if (mesBlock instanceof HTMLElement) {
        let activeStreamingKept = false;
        for (const child of Array.from(mesBlock.children)) {
            if (!(child instanceof HTMLElement)) {
                continue;
            }
            if (child.matches(NATIVE_MES_BLOCK_CHILD_SELECTOR)) {
                continue;
            }
            if (child.querySelector('#curEditTextarea, .edit_textarea')) {
                continue;
            }
            // 酒馆助手流式渲染模式会将 .mes_text 隐藏并挂载唯一一个 .TH-streaming 作为合法正文宿主
            if (child.classList.contains('TH-streaming') && mesTextHiddenByStreaming && !activeStreamingKept) {
                activeStreamingKept = true;
                continue;
            }
            external.push(child);
        }
    }

    return external;
}

function isLikelyExternalStatusBarNode(node, messageText) {
    if (typeof HTMLElement === 'undefined' || !(node instanceof HTMLElement)) {
        return false;
    }

    if (hasRichStatusBarMarker(node)) {
        return true;
    }

    const classAndId = `${node.className || ''} ${node.id || ''}`.toLowerCase();
    if (/(?:newspaper|status[-_]?bar|statusbar|novel[-_]?header|infobox|hud|card|panel|banner|header[-_]?box|th-)/i.test(classAndId)) {
        return true;
    }

    const payloads = extractCustomXmlStatusPayloads(messageText);
    if (payloads.length > 0) {
        const compactExtText = normalizeCompactText(extractVisibleText(node));
        if (doesTextMatchAnyStatusPayload(compactExtText, payloads)) {
            return true;
        }
    }

    return false;
}

function hasUnmountedFrontendPreInContainer(container) {
    if (typeof HTMLElement === 'undefined' || !(container instanceof HTMLElement)) {
        return false;
    }
    const pres = container.querySelectorAll('pre');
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

function hasUnmountedFrontendPreInMessage(mesEl) {
    if (typeof HTMLElement === 'undefined' || !(mesEl instanceof HTMLElement)) {
        return false;
    }
    const mesText = mesEl.querySelector('.mes_text:not([data-bbt-gsp-hist-text="true"])');
    return hasUnmountedFrontendPreInContainer(mesText);
}

/**
 * 协调同一楼层内酒馆原生 `.mes_text` 与酒馆助手 `.TH-streaming` 的互斥显隐：
 * - 若 `.TH-streaming` 已被移除或为空，立即解除 `.mes_text` 上的静音隐藏类；
 * - 若两者在非编辑态下异常同时可见：
 *   1) 流式仍在吐字、或 `.TH-streaming` 内持有存活 iframe 且 `.mes_text` 含未挂载的裸 `<pre>` 前端代码时，
 *      静音隐藏 `.mes_text`，同时防止顶部状态卡双份堆叠与底部裸代码外露；
 *   2) 流式已结束、`.mes_text` 无裸前端代码且 `.TH-streaming` 无存活 iframe（典型无变量卡流式收尾残留）时，
 *      移除陈旧的 `.TH-streaming` 残留层，保留干净的 `.mes_text`。
 */
function reconcileStreamingAndMesTextMutex(mesEl, mesId) {
    if (typeof HTMLElement === 'undefined' || !(mesEl instanceof HTMLElement)) {
        return 0;
    }
    const mesBlock = mesEl.querySelector('.mes_block');
    if (!(mesBlock instanceof HTMLElement)) {
        return 0;
    }
    const mesText = mesBlock.querySelector(':scope > .mes_text:not([data-bbt-gsp-hist-text="true"])');
    if (!(mesText instanceof HTMLElement)) {
        return 0;
    }

    const streamingEls = Array.from(mesBlock.querySelectorAll(':scope > .TH-streaming'));
    if (streamingEls.length === 0) {
        removeClassIfPresent(mesText, MUTED_DUPLICATE_MES_TEXT_CLASS);
        return 0;
    }

    let removed = 0;
    // 若异常挂载了多个 .TH-streaming，仅保留最后一个
    while (streamingEls.length > 1) {
        const stale = streamingEls.shift();
        if (stale instanceof HTMLElement) {
            rescueUniqueInlineStyles(stale, mesBlock);
            stale.remove();
            removed += 1;
        }
    }

    const thStreaming = streamingEls[0];
    if (!(thStreaming instanceof HTMLElement)) {
        removeClassIfPresent(mesText, MUTED_DUPLICATE_MES_TEXT_CLASS);
        return removed;
    }

    const thVisibleAndNonEmpty = !isElementHiddenForDisplay(thStreaming)
        && (
            normalizeCompactText(extractVisibleText(thStreaming)).length > 0
            || Boolean(thStreaming.querySelector('iframe, .TH-render'))
        );

    if (!thVisibleAndNonEmpty) {
        removeClassIfPresent(mesText, MUTED_DUPLICATE_MES_TEXT_CLASS);
        return removed;
    }

    const nativeMesTextHidden = mesText.hidden
        || mesText.classList.contains('hidden')
        || mesText.classList.contains('hidden!')
        || mesText.style.display === 'none';

    if (nativeMesTextHidden) {
        return removed;
    }

    const streamingActive = isStreamingActivelyRunningForMes(mesId);
    const thHasLiveIframe = Boolean(thStreaming.querySelector('iframe'));
    const mesHasRawFrontendPre = hasUnmountedFrontendPreInContainer(mesText);

    if (streamingActive || (thHasLiveIframe && mesHasRawFrontendPre)) {
        addClassIfMissing(mesText, MUTED_DUPLICATE_MES_TEXT_CLASS);
    } else if (!streamingActive && !thHasLiveIframe && !mesHasRawFrontendPre) {
        removeClassIfPresent(mesText, MUTED_DUPLICATE_MES_TEXT_CLASS);
        rescueUniqueInlineStyles(thStreaming, mesBlock);
        thStreaming.remove();
        removed += 1;
    }

    return removed;
}

/**
 * 清理单个可见正文容器（如 `.mes_text`）内部重复渲染的顶层状态栏卡片兄弟节点。
 */
function deduplicateIntraContainerStatusCards(container, payloads, rawMessageText) {
    if (typeof HTMLElement === 'undefined' || !(container instanceof HTMLElement)) {
        return 0;
    }
    const children = Array.from(container.children).filter(el => el instanceof HTMLElement);
    if (children.length < 2) {
        return 0;
    }

    const descriptors = children.map((child, index) => {
        const tag = String(child.tagName || '').toLowerCase();
        const isPluginUiBadge = Boolean(
            child.matches('.blai-floor-badge, [data-blai-ui], [data-blai-diff-button], .bbt-mps-wrap, [data-bai-bai-toolkit]'),
        );
        const isProtected = Boolean(
            isPluginUiBadge
            || child.matches(PROTECTED_INTRA_BODY_CHILD_SELECTOR)
            || child.querySelector('#curEditTextarea, textarea.edit_textarea'),
        );
        // 仅当真正含有 iframe / .TH-render 或未挂载的完整前端 HTML 代码块（<!doctype html>/<html>/<head>/<body>）时才视为前端代码容器；
        // 普通正则状态栏模板内部自带的排版 <pre>（如 div.custom-silent-micro 内的普通 <pre>）绝不能阻塞同层重复卡片去重！
        const hasCodeOrIframe = Boolean(
            tag === 'iframe'
            || child.matches('.TH-render, [data-th-render]')
            || child.querySelector('iframe, .TH-render, [data-th-render]')
            || (tag === 'pre'
                ? isFrontendHtmlCodeText(child.textContent)
                : hasUnmountedFrontendPreInContainer(child)),
        );
        const isIgnorableSpacer = tag === 'br' || tag === 'hr' || tag === 'style' || tag === 'script' || tag === 'link';
        const isHidden = !isIgnorableSpacer && isElementHiddenForDisplay(child);
        const compactText = (isProtected || isIgnorableSpacer || isHidden)
            ? ''
            : normalizeCompactText(extractVisibleText(child));
        const hasInlineStyleTag = Boolean(child.querySelector('style'));
        const customClasses = Array.from(child.classList || [])
            .filter(cls => cls && !cls.startsWith('bbt-'))
            .sort();
        const classSignature = customClasses.length > 0 ? `${tag}:${customClasses.join('.')}` : '';

        return {
            index,
            tag,
            isProtected,
            isPluginUiBadge,
            isHidden,
            hasCodeOrIframe,
            isIgnorableSpacer,
            hasInlineStyleTag,
            classSignature,
            compactText,
        };
    });

    const duplicateIndices = findIntraContainerDuplicateIndices(descriptors, payloads, rawMessageText);
    if (duplicateIndices.length === 0) {
        return 0;
    }

    let removed = 0;
    for (const idx of duplicateIndices) {
        const target = children[idx];
        if (!(target instanceof HTMLElement) || !target.isConnected) {
            continue;
        }
        rescueUniqueInlineStyles(target, container);
        target.remove();
        removed += 1;
    }
    return removed;
}

/**
 * 在调用 updateMessageBlock 重绘 .mes_text 之前，先清理残留在 .mes_block / .mes 里的旧外部状态栏卡片。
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
    const mesText = mesEl.querySelector('.mes_block > .mes_text:not([data-bbt-gsp-hist-text="true"])');
    let removed = 0;
    for (const node of externalNodes) {
        if (!isLikelyExternalStatusBarNode(node, messageText)) {
            continue;
        }
        try {
            if (mesText instanceof HTMLElement) {
                rescueUniqueInlineStyles(node, mesText);
            }
            node.remove();
            removed += 1;
        } catch {
            // ignore
        }
    }
    return removed;
}

/**
 * 对单条楼层做全方位无副作用状态栏去重：
 * 1. 协调 .TH-streaming 与 .mes_text 互斥显隐，清理无变量卡流式结束后的陈旧流式残留层；
 * 2. 跨层去重：比对 .mes_block / .mes 外部卡片与所有可见正文容器（.mes_text 及可见 .TH-streaming），移除重复外部副本；
 * 3. 外部兄弟去重：若 .mes_block 外部堆叠了多份相同状态栏卡片，仅保留一份；
 * 4. 同层去重：若同一可见正文容器内部并排出现了两份文字完全一致的状态栏卡片（而原文该自定义标签仅出现 1 次），自动移除多余副本。
 */
function reconcileDuplicateStatusBarsInMessage(mesElOrId, messageOverride = null) {
    if (isZeroInterferenceModeActive()) {
        return 0;
    }
    const mesEl = resolveMesElement(mesElOrId);
    if (!mesEl || mesEl.querySelector('#curEditTextarea, .edit_textarea')) {
        return 0;
    }

    return runWithHygieneObserverSuppressed(() => {
        const mesId = Number(mesEl.getAttribute('mesid'));
        const message = messageOverride || (Number.isInteger(mesId) && mesId >= 0 ? getChatArray()[mesId] : null);
        const messageText = String(message?.extra?.display_text ?? message?.mes ?? '');
        const payloads = extractCustomXmlStatusPayloads(messageText);

        let removed = reconcileStreamingAndMesTextMutex(mesEl, mesId);

        const mesBlock = mesEl.querySelector('.mes_block');
        const mesText = (mesBlock instanceof HTMLElement
            ? mesBlock.querySelector(':scope > .mes_text:not([data-bbt-gsp-hist-text="true"])')
            : null) || mesEl.querySelector('.mes_text:not([data-bbt-gsp-hist-text="true"])');
        const thStreaming = mesBlock instanceof HTMLElement
            ? mesBlock.querySelector(':scope > .TH-streaming')
            : null;

        const visibleBodyContainers = [];
        if (mesText instanceof HTMLElement && !isElementHiddenForDisplay(mesText)) {
            visibleBodyContainers.push(mesText);
        }
        if (thStreaming instanceof HTMLElement && !isElementHiddenForDisplay(thStreaming)) {
            visibleBodyContainers.push(thStreaming);
        }

        const bodyCompactTexts = visibleBodyContainers
            .map(el => normalizeCompactText(extractVisibleText(el)))
            .filter(Boolean);

        const primaryStyleHost = mesBlock || visibleBodyContainers[0] || mesText;
        const externalNodes = getExternalMesBlockNodes(mesEl);

        if (externalNodes.length > 0) {
            const survivingExternal = [];

            for (const extNode of externalNodes) {
                if (isElementHiddenForDisplay(extNode)) {
                    survivingExternal.push(extNode);
                    continue;
                }

                const extCompactText = normalizeCompactText(extractVisibleText(extNode));
                const extIsStatusCard = isLikelyExternalStatusBarNode(extNode, messageText);

                if (isExternalStatusBarDuplicateOfMesText({
                    extCompactText,
                    bodyCompactTexts,
                    extIsStatusCard,
                    payloads,
                })) {
                    try {
                        if (primaryStyleHost instanceof HTMLElement) {
                            rescueUniqueInlineStyles(extNode, primaryStyleHost);
                        }
                        extNode.remove();
                        removed += 1;
                        continue;
                    } catch {
                        // ignore
                    }
                }

                survivingExternal.push(extNode);
            }

            // 若外部仍有多个内容完全相同的可见状态栏兄弟节点，仅保留一份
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
                        rescueUniqueInlineStyles(prev, extNode);
                        prev.remove();
                        removed += 1;
                    } catch {
                        // ignore
                    }
                }
                seenBySig.set(sig, extNode);
            }
        }

        // 同层去重：检查可见正文容器内部是否出现了双份重复状态卡（如两个 <newspaper> / div.custom-silent-micro 卡片）
        const streamingActive = isStreamingActivelyRunningForMes(mesId);
        for (const bodyContainer of visibleBodyContainers) {
            if (streamingActive && bodyContainer.classList.contains('TH-streaming') && payloads.length === 0) {
                continue;
            }
            removed += deduplicateIntraContainerStatusCards(bodyContainer, payloads, messageText);
        }

        return removed;
    });
}

/**
 * 编辑态 JS 同步辅助（配合 ensureHygieneStyle 中的 0ms 纯 CSS :has(#curEditTextarea) 规则形成双重保险）：
 * - 进入编辑态时标记隐藏外部与编辑框外残留节点；
 * - 退出编辑态时恢复标记并立即执行一次跨层/同层状态栏去重。
 */
function syncExternalStatusBarVisibilityForEditMode(mesEl) {
    if (isZeroInterferenceModeActive() || typeof HTMLElement === 'undefined' || !(mesEl instanceof HTMLElement)) {
        return;
    }

    runWithHygieneObserverSuppressed(() => {
        const isEditing = Boolean(mesEl.querySelector('#curEditTextarea, .edit_textarea'));
        if (isEditing) {
            const mesText = mesEl.querySelector('.mes_text');
            if (mesText instanceof HTMLElement) {
                removeClassIfPresent(mesText, MUTED_DUPLICATE_MES_TEXT_CLASS);
                for (const child of Array.from(mesText.children)) {
                    if (!(child instanceof HTMLElement)) {
                        continue;
                    }
                    if (
                        child.id === 'curEditTextarea'
                        || child.classList.contains('edit_textarea')
                        || child.tagName === 'TEXTAREA'
                        || child.classList.contains('mes_edit_bottom_actions')
                        || child.classList.contains('bai-bai-toolkit-message-edit-bottom-actions')
                        || Boolean(child.querySelector('#curEditTextarea, .edit_textarea'))
                    ) {
                        continue;
                    }
                    addClassIfMissing(child, EDIT_HIDDEN_EXT_STATUSBAR_CLASS);
                }
            }

            const mesBlock = mesEl.querySelector('.mes_block');
            if (mesBlock instanceof HTMLElement) {
                mesBlock.querySelectorAll(':scope > .TH-streaming').forEach((node) => {
                    addClassIfMissing(node, EDIT_HIDDEN_EXT_STATUSBAR_CLASS);
                });
            }

            const externalNodes = getExternalMesBlockNodes(mesEl);
            for (const node of externalNodes) {
                addClassIfMissing(node, EDIT_HIDDEN_EXT_STATUSBAR_CLASS);
            }
            return;
        }

        const hiddenNodes = mesEl.querySelectorAll(`.${EDIT_HIDDEN_EXT_STATUSBAR_CLASS}`);
        if (hiddenNodes.length > 0) {
            hiddenNodes.forEach(node => removeClassIfPresent(node, EDIT_HIDDEN_EXT_STATUSBAR_CLASS));
            reconcileDuplicateStatusBarsInMessage(mesEl);
        }
    });
}

function scheduleManagedChatSurfaceFallbackIfNeeded(mesId) {
    if (
        isZeroInterferenceModeActive()
        || !isManagedTauriTavernChatSurface()
        || !Number.isInteger(mesId)
        || mesId < 0
    ) {
        return;
    }

    const checkAndRedisplay = () => {
        if (isGenerationBusyForRedisplay()) {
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
 * 精准唤醒酒馆助手（JS-Slash-Runner）重新渲染前端/变量状态栏 iframe。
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

function schedulePostRefreshReconcile(mesId, message = null, delays = [0, 80, 260, 650]) {
    if (isZeroInterferenceModeActive() || !Number.isInteger(mesId) || mesId < 0) {
        return;
    }

    const state = getHygieneState();
    const existing = state.reconcileTimers.get(mesId);
    if (Array.isArray(existing)) {
        existing.forEach(timer => clearTimeout(timer));
    }

    const timers = delays.map(delay => setTimeout(() => {
        if (isZeroInterferenceModeActive()) {
            return;
        }
        const mesEl = getMessageElementById(mesId);
        if (!mesEl) {
            return;
        }
        syncExternalStatusBarVisibilityForEditMode(mesEl);
        reconcileDuplicateStatusBarsInMessage(mesEl, message);
    }, Math.max(0, Number(delay) || 0)));

    state.reconcileTimers.set(mesId, timers);
}

/**
 * 统一安全刷新单条消息 DOM。
 */
async function safeRefreshMessageDisplay(
    mesId,
    message,
    {
        emitUpdated = true,
        emitThRender = true,
        emitEdited = false,
        allowManagedRedisplay = true,
        clearMesTextBeforeUpdate = false,
        updateBlockFn = null,
    } = {},
) {
    if (!Number.isInteger(mesId) || mesId < 0 || !message) {
        return false;
    }

    const mesEl = getMessageElementById(mesId);
    if (mesEl && !isZeroInterferenceModeActive()) {
        runWithHygieneObserverSuppressed(() => {
            pruneExternalStatusBarsBeforeRefresh(mesEl, message);
            if (clearMesTextBeforeUpdate) {
                const mesBlock = mesEl.querySelector('.mes_block');
                const mesText = (mesBlock instanceof HTMLElement
                    ? mesBlock.querySelector(':scope > .mes_text:not([data-bbt-gsp-hist-text="true"])')
                    : null) || mesEl.querySelector('.mes_text:not([data-bbt-gsp-hist-text="true"])');
                if (mesText instanceof HTMLElement && !mesText.querySelector('#curEditTextarea, .edit_textarea')) {
                    // 先把 .mes_text 清为 0 子节点，强制 TauriTavern 2.5 的 morphRun 从空容器做全新静态构建（100% 等同手动翻页）
                    mesText.replaceChildren();
                }
            }
        });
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
    if (refreshedMesEl && !isZeroInterferenceModeActive()) {
        reconcileDuplicateStatusBarsInMessage(refreshedMesEl, message);
    }

    await wakeTavernHelperRenderForMessage(mesId, {
        emitUpdated,
        emitThRender,
        emitEdited,
        allowManagedRedisplay,
    });

    if (!isZeroInterferenceModeActive()) {
        schedulePostRefreshReconcile(mesId, message, [0, 80, 280, 700, 1400]);
    }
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
#chat .mes:not(:has(#curEditTextarea)):not(:has(.edit_textarea)) .mes_text.${MUTED_DUPLICATE_MES_TEXT_CLASS} {
    display: none !important;
}
/* 铅笔编辑态 0ms 纯 CSS 铁律清场：彻底杜绝任何挂在 .mes / .mes_block / .TH-streaming 或 .mes_text 编辑框上方的状态栏残留 */
#chat .mes:has(#curEditTextarea) > :not(.mes_block):not(.mesAvatarWrapper):not(.avatar):not(.swipe_left):not(.swipe_right):not(.swipeRightBlock):not(.del_checkbox):not(.mes_Select):not(:has(#curEditTextarea)):not(:has(.edit_textarea)):not(input):not(textarea):not(style):not(script):not(link),
#chat .mes:has(.edit_textarea) > :not(.mes_block):not(.mesAvatarWrapper):not(.avatar):not(.swipe_left):not(.swipe_right):not(.swipeRightBlock):not(.del_checkbox):not(.mes_Select):not(:has(#curEditTextarea)):not(:has(.edit_textarea)):not(input):not(textarea):not(style):not(script):not(link),
#chat .mes:has(#curEditTextarea) .TH-streaming,
#chat .mes:has(.edit_textarea) .TH-streaming,
#chat .mes:has(#curEditTextarea) .mes_block > :not(.ch_name):not(.mes_reasoning_details):not(.mes_reasoning_header):not(.mes_reasoning):not(.mes_text):not(.mes_edit_buttons):not(.mes_buttons):not(.extraMesButtons):not(.mes_bias):not(.mes_media):not(.mes_media_wrapper):not(.mes_img_container):not(.mes_file_container):not(.mes_file_wrapper):not(.mes_swipe_tool_calls):not(.mes_edit_bottom_actions):not(.bai-bai-toolkit-message-edit-bottom-actions):not(:has(#curEditTextarea)):not(:has(.edit_textarea)):not(textarea):not(style):not(script):not(link),
#chat .mes:has(.edit_textarea) .mes_block > :not(.ch_name):not(.mes_reasoning_details):not(.mes_reasoning_header):not(.mes_reasoning):not(.mes_text):not(.mes_edit_buttons):not(.mes_buttons):not(.extraMesButtons):not(.mes_bias):not(.mes_media):not(.mes_media_wrapper):not(.mes_img_container):not(.mes_file_container):not(.mes_file_wrapper):not(.mes_swipe_tool_calls):not(.mes_edit_bottom_actions):not(.bai-bai-toolkit-message-edit-bottom-actions):not(:has(#curEditTextarea)):not(:has(.edit_textarea)):not(textarea):not(style):not(script):not(link),
#chat .mes:has(#curEditTextarea) .mes_text > :not(#curEditTextarea):not(.edit_textarea):not(:has(#curEditTextarea)):not(:has(.edit_textarea)):not(textarea):not(.mes_edit_bottom_actions):not(.bai-bai-toolkit-message-edit-bottom-actions),
#chat .mes:has(.edit_textarea) .mes_text > :not(#curEditTextarea):not(.edit_textarea):not(:has(#curEditTextarea)):not(:has(.edit_textarea)):not(textarea):not(.mes_edit_bottom_actions):not(.bai-bai-toolkit-message-edit-bottom-actions) {
    display: none !important;
}
`;
    document.head.appendChild(style);
}

function syncAllEditingMessagesExternalStatusBars() {
    if (typeof document === 'undefined' || isZeroInterferenceModeActive()) {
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
    if (
        isZeroInterferenceModeActive()
        || typeof document === 'undefined'
        || typeof MutationObserver !== 'function'
    ) {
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
        if (isZeroInterferenceModeActive() || (state.suppressObserverDepth || 0) > 0) {
            return;
        }
        let shouldSyncEdit = false;
        const touchedMesIds = new Set();

        for (const mutation of mutations) {
            if (mutation.type === 'attributes') {
                const target = mutation.target;
                if (
                    target instanceof HTMLElement
                    && (target.classList.contains('mes_text') || target.classList.contains('TH-streaming'))
                ) {
                    const wasHidden = hasHiddenClassToken(mutation.oldValue);
                    const nowHidden = hasHiddenClassToken(target.getAttribute('class'));
                    if (wasHidden !== nowHidden) {
                        const mesEl = target.closest('.mes[mesid]');
                        const id = Number(mesEl?.getAttribute('mesid'));
                        if (Number.isInteger(id) && id >= 0) {
                            touchedMesIds.add(id);
                        }
                    }
                }
                continue;
            }

            if (mutation.type !== 'childList') {
                continue;
            }
            const target = mutation.target;
            if (!(target instanceof HTMLElement)) {
                continue;
            }

            if (
                target.classList.contains('mes_text')
                || target.classList.contains('mes_block')
                || target.classList.contains('mes')
                || target.classList.contains('TH-streaming')
            ) {
                const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes];
                for (const node of changedNodes) {
                    if (
                        node instanceof HTMLElement
                        && (
                            node.id === 'curEditTextarea'
                            || node.classList.contains('edit_textarea')
                            || Boolean(node.querySelector?.('#curEditTextarea, .edit_textarea'))
                        )
                    ) {
                        shouldSyncEdit = true;
                    }
                }

                // 忽略仅涉及柏宝箱模型预设笺（.bbt-mps-wrap）的挂载变更
                const onlyOwnSlip = changedNodes.length > 0
                    && changedNodes.every(n => n instanceof HTMLElement && n.classList.contains('bbt-mps-wrap'));

                if (!onlyOwnSlip && (mutation.addedNodes.length > 0 || mutation.removedNodes.length > 0)) {
                    const mesEl = target.classList.contains('mes') ? target : target.closest('.mes[mesid]');
                    const id = Number(mesEl?.getAttribute('mesid'));
                    if (Number.isInteger(id) && id >= 0 && !isStreamingActivelyRunningForMes(id)) {
                        touchedMesIds.add(id);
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
            touchedMesIds.forEach(id => schedulePostRefreshReconcile(id, null, [30, 220]));
        }
    });

    state.chatObserver.observe(chatEl, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeOldValue: true,
        attributeFilter: ['class'],
    });
}

function scheduleThrottledStreamingTailReconcile() {
    if (isZeroInterferenceModeActive()) {
        return;
    }
    const state = getHygieneState();
    const now = Date.now();
    const runCheck = () => {
        state.streamThrottleTimer = null;
        state.lastStreamReconcileAt = Date.now();
        if (isZeroInterferenceModeActive()) {
            return;
        }
        ensureHygieneChatObserver(state);
        const chatArr = getChatArray();
        if (chatArr.length === 0) {
            return;
        }
        const mesId = chatArr.length - 1;
        const message = chatArr[mesId];
        const rawText = String(message?.extra?.display_text ?? message?.mes ?? '');
        // 仅在消息已包含闭合标签（例如 </newspaper> 或 </content>）时于流式尾段介入去重，零额外开销
        if (!rawText.includes('</')) {
            return;
        }
        const mesEl = getMessageElementById(mesId);
        if (mesEl) {
            reconcileDuplicateStatusBarsInMessage(mesEl, message);
        }
    };

    if (now - state.lastStreamReconcileAt >= STREAM_RECONCILE_THROTTLE_MS) {
        runCheck();
    } else if (!state.streamThrottleTimer) {
        state.streamThrottleTimer = setTimeout(
            runCheck,
            Math.max(40, STREAM_RECONCILE_THROTTLE_MS - (now - state.lastStreamReconcileAt)),
        );
    }
}

/**
 * 安装常驻状态栏卫生守护（当未开启「聊天渲染排查隔离模式」时生效）。
 */
function installMessageStatusBarHygiene() {
    if (isZeroInterferenceModeActive()) {
        uninstallMessageStatusBarHygiene();
        return;
    }

    const state = getHygieneState();
    ensureHygieneStyle();
    ensureHygieneChatObserver(state);

    if (!state.docClickHandler && typeof document !== 'undefined') {
        state.docClickHandler = (event) => {
            if (isZeroInterferenceModeActive()) {
                return;
            }
            const target = event.target instanceof Element ? event.target : null;
            if (!target) {
                return;
            }
            const editTrigger = target.closest(
                '.mes_edit, .mes_edit_done, .mes_edit_cancel, .bai-bai-toolkit-message-edit-bottom-actions button',
            );
            if (!(editTrigger instanceof HTMLElement)) {
                return;
            }
            const mesEl = editTrigger.closest('#chat .mes[mesid]');
            const mesId = Number(mesEl?.getAttribute('mesid'));
            ensureHygieneChatObserver(state);
            setTimeout(() => {
                syncAllEditingMessagesExternalStatusBars();
                if (Number.isInteger(mesId) && mesId >= 0) {
                    schedulePostRefreshReconcile(mesId, null, [0, 90, 320]);
                }
            }, 0);
        };
        document.addEventListener('click', state.docClickHandler, true);
    }

    if (state.installed) {
        return;
    }

    const ctx = getStContext();
    const eventSource = scriptModule.eventSource || ctx?.eventSource;
    const eventTypes = scriptModule.event_types || ctx?.eventTypes || ctx?.event_types || {};

    if (eventSource && typeof eventSource.on === 'function') {
        const registeredNames = new Set();
        const register = (eventName, handler) => {
            if (!eventName || registeredNames.has(eventName)) {
                return;
            }
            registeredNames.add(eventName);
            eventSource.on(eventName, handler);
            state.eventHandlers.push({ eventName, handler });
        };

        const handleMessageSettled = (mesId) => {
            ensureHygieneChatObserver(state);
            const parsed = Number(mesId);
            if (Number.isInteger(parsed) && parsed >= 0) {
                schedulePostRefreshReconcile(parsed, null, [0, 80, 260, 650, 1300]);
            }
        };

        const clearForceCleanRefreshTimer = () => {
            if (state.forceCleanRefreshTimer) {
                clearTimeout(state.forceCleanRefreshTimer);
                state.forceCleanRefreshTimer = null;
            }
        };

        const scheduleForceCleanStaticRefreshOnGenerationEnd = () => {
            clearForceCleanRefreshTimer();
            if (isZeroInterferenceModeActive() || settings.forceCleanRefreshOnGenerationEndEnabled !== true) {
                return;
            }

            let attempts = 0;
            const maxAttempts = 8;
            const tryCleanStaticRefresh = () => {
                state.forceCleanRefreshTimer = null;
                if (isZeroInterferenceModeActive() || settings.forceCleanRefreshOnGenerationEndEnabled !== true) {
                    return;
                }
                if (isGenerationBusyForRedisplay()) {
                    attempts += 1;
                    if (attempts <= maxAttempts) {
                        state.forceCleanRefreshTimer = setTimeout(tryCleanStaticRefresh, 180);
                    }
                    return;
                }

                const chatArr = getChatArray();
                if (chatArr.length === 0) {
                    return;
                }
                const mesId = chatArr.length - 1;
                const message = chatArr[mesId];
                if (!message || message.is_user || message.is_system) {
                    return;
                }

                const mesEl = getMessageElementById(mesId);
                if (
                    !(mesEl instanceof HTMLElement)
                    || mesEl.querySelector('#curEditTextarea, .edit_textarea')
                    || mesEl.querySelector('[data-bbt-gsp-hist-text="true"]')
                ) {
                    return;
                }

                // 还原为等同“手动左右翻页”的纯净静态初始态：清空流式临时层与 .mes_text 存量子节点后做一次原地无损静态重绘
                const mesBlock = mesEl.querySelector('.mes_block');
                const mesText = (mesBlock instanceof HTMLElement
                    ? mesBlock.querySelector(':scope > .mes_text:not([data-bbt-gsp-hist-text="true"])')
                    : null) || mesEl.querySelector('.mes_text:not([data-bbt-gsp-hist-text="true"])');

                runWithHygieneObserverSuppressed(() => {
                    if (mesBlock instanceof HTMLElement) {
                        mesBlock.querySelectorAll(':scope > .TH-streaming').forEach((streamNode) => {
                            if (streamNode instanceof HTMLElement) {
                                rescueUniqueInlineStyles(streamNode, mesBlock);
                            }
                            streamNode.remove();
                        });
                    }

                    if (mesText instanceof HTMLElement) {
                        removeClassIfPresent(mesText, 'hidden!', 'hidden', MUTED_DUPLICATE_MES_TEXT_CLASS);
                        if (mesText.hidden) {
                            mesText.hidden = false;
                        }
                        if (mesText.style.display === 'none') {
                            mesText.style.removeProperty('display');
                        }
                    }
                });

                void safeRefreshMessageDisplay(mesId, message, {
                    emitUpdated: false,
                    emitThRender: true,
                    emitEdited: false,
                    allowManagedRedisplay: true,
                    clearMesTextBeforeUpdate: true,
                });
            };

            state.forceCleanRefreshTimer = setTimeout(tryCleanStaticRefresh, 160);
        };

        const handleGenerationSettled = () => {
            ensureHygieneChatObserver(state);
            const chatArr = getChatArray();
            if (chatArr.length > 0) {
                schedulePostRefreshReconcile(chatArr.length - 1, null, [0, 90, 300, 750, 1500]);
            }
            scheduleForceCleanStaticRefreshOnGenerationEnd();
        };

        const handleChatContainerLifecycle = () => {
            clearForceCleanRefreshTimer();
            for (const timers of state.reconcileTimers.values()) {
                timers.forEach(timer => clearTimeout(timer));
            }
            state.reconcileTimers.clear();
            ensureHygieneChatObserver(state);
            const chatArr = getChatArray();
            if (chatArr.length > 0) {
                schedulePostRefreshReconcile(chatArr.length - 1, null, [120, 450]);
            }
        };

        register(eventTypes.CHARACTER_MESSAGE_RENDERED || 'character_message_rendered', handleMessageSettled);
        register(eventTypes.MESSAGE_UPDATED || 'message_updated', handleMessageSettled);
        register(eventTypes.MESSAGE_EDITED || 'message_edited', handleMessageSettled);
        register(eventTypes.MESSAGE_SWIPED || 'message_swiped', handleMessageSettled);
        register(eventTypes.STREAM_TOKEN_RECEIVED || 'stream_token_received', scheduleThrottledStreamingTailReconcile);
        register(eventTypes.GENERATION_ENDED || 'generation_ended', handleGenerationSettled);
        register(eventTypes.GENERATION_STOPPED || 'generation_stopped', handleGenerationSettled);
        register(eventTypes.APP_READY || 'app_ready', handleChatContainerLifecycle);
        register(eventTypes.CHAT_CHANGED || 'chat_id_changed', handleChatContainerLifecycle);
        register(eventTypes.CHAT_LOADED || 'chatLoaded', handleChatContainerLifecycle);
        register(eventTypes.MORE_MESSAGES_LOADED || 'more_messages_loaded', () => {
            ensureHygieneChatObserver(state);
        });
    }

    state.installed = true;
}

/**
 * 彻底卸载状态栏卫生守护（供「聊天渲染排查隔离模式」实现 100% 零后台干预）。
 */
function uninstallMessageStatusBarHygiene() {
    const state = getHygieneState();

    for (const timers of state.reconcileTimers.values()) {
        if (Array.isArray(timers)) {
            timers.forEach(timer => clearTimeout(timer));
        }
    }
    state.reconcileTimers.clear();

    if (state.streamThrottleTimer) {
        clearTimeout(state.streamThrottleTimer);
        state.streamThrottleTimer = null;
    }

    if (state.forceCleanRefreshTimer) {
        clearTimeout(state.forceCleanRefreshTimer);
        state.forceCleanRefreshTimer = null;
    }

    state.chatObserver?.disconnect();
    state.chatObserver = null;
    state.observedChatEl = null;

    if (state.docClickHandler && typeof document !== 'undefined') {
        document.removeEventListener('click', state.docClickHandler, true);
        state.docClickHandler = null;
    }

    const ctx = getStContext();
    const eventSource = scriptModule.eventSource || ctx?.eventSource;
    for (const entry of state.eventHandlers || []) {
        eventSource?.removeListener?.(entry.eventName, entry.handler);
    }
    state.eventHandlers = [];
    state.installed = false;

    if (typeof document !== 'undefined') {
        document.getElementById(HYGIENE_STYLE_ID)?.remove();
        document.querySelectorAll(`.${EDIT_HIDDEN_EXT_STATUSBAR_CLASS}`).forEach((el) => {
            removeClassIfPresent(el, EDIT_HIDDEN_EXT_STATUSBAR_CLASS);
        });
        document.querySelectorAll(`.${MUTED_DUPLICATE_MES_TEXT_CLASS}`).forEach((el) => {
            removeClassIfPresent(el, MUTED_DUPLICATE_MES_TEXT_CLASS);
        });
    }
}

function applyMessageStatusBarHygiene() {
    if (isZeroInterferenceModeActive()) {
        uninstallMessageStatusBarHygiene();
    } else {
        installMessageStatusBarHygiene();
    }
}

function serializeDomElementForDiagnostic(el, payloads, depth = 0, budget = { count: 0, maxNodes: 160 }) {
    if (
        typeof HTMLElement === 'undefined'
        || !(el instanceof HTMLElement)
        || depth > 5
        || budget.count >= budget.maxNodes
    ) {
        return null;
    }
    budget.count += 1;

    const tag = String(el.tagName || '').toLowerCase();
    const id = el.id ? String(el.id) : '';
    const classes = Array.from(el.classList || []).slice(0, 10);

    const attrs = {};
    for (const attrName of ['mesid', 'is_user', 'is_system', 'open', 'data-mode', 'data-status', 'data-bbt-gsp-hist-text']) {
        if (el.hasAttribute(attrName)) {
            attrs[attrName] = el.getAttribute(attrName) ?? 'true';
        }
    }

    let hiddenState = '';
    if (el.hidden) {
        hiddenState = 'attr';
    } else if (el.classList.contains('hidden!')) {
        hiddenState = 'class:hidden!';
    } else if (el.classList.contains('hidden')) {
        hiddenState = 'class:hidden';
    } else if (el.style.display === 'none') {
        hiddenState = 'style:none';
    } else if (isElementHiddenForDisplay(el)) {
        hiddenState = 'computed:none';
    }

    const skipText = tag === 'style' || tag === 'script' || tag === 'textarea';
    const compactText = skipText ? '' : normalizeCompactText(extractVisibleText(el));
    const textLen = compactText.length;
    const textHash = textLen > 0 ? hashCompactText(compactText) : '';
    const matchedPayload = textLen > 0 ? findMatchingStatusPayload(compactText, payloads) : null;

    const htmlChildren = Array.from(el.children).filter(child => child instanceof HTMLElement);
    const serializedChildren = [];
    const isReasoningSubtree = el.classList.contains('mes_reasoning_details')
        || el.classList.contains('mes_reasoning')
        || el.classList.contains('blai-floor-badge');
    const maxChildrenHere = isReasoningSubtree ? 4 : htmlChildren.length;

    if (depth < 5 && tag !== 'svg' && tag !== 'style' && tag !== 'script') {
        for (let i = 0; i < Math.min(htmlChildren.length, maxChildrenHere); i++) {
            const child = htmlChildren[i];
            if (budget.count >= budget.maxNodes) {
                break;
            }
            const childMaxDepth = isReasoningSubtree ? Math.max(depth + 1, 5) : depth + 1;
            const childNode = serializeDomElementForDiagnostic(child, payloads, childMaxDepth, budget);
            if (childNode) {
                serializedChildren.push(childNode);
            }
        }
    }

    return {
        tag,
        id,
        classes,
        attrs,
        hiddenState,
        textLen,
        textHash,
        matchedXmlTag: matchedPayload?.tag || '',
        childCount: htmlChildren.length,
        children: serializedChildren,
    };
}

/**
 * 构建当前对话末楼（以及任何正在打开铅笔编辑框的楼层）的零隐私脱敏 DOM 结构快照。
 */
function buildLatestFloorsDomDiagnosticSnapshot() {
    const flags = {
        zeroInterference: isZeroInterferenceModeActive(),
        forceCleanRefreshOnEnd: settings.forceCleanRefreshOnGenerationEndEnabled === true,
        streamingRegexDefer: settings.streamingRegexDeferEnabled !== false,
        statusBarAutoRecover: settings.statusBarAutoRecoverEnabled !== false,
        hiddenFloorFold: settings.hiddenFloorFrontendFoldEnabled !== false,
        generationSwipePreview: settings.generationSwipePreviewEnabled !== false,
        longChatDomOpt: Boolean(settings.longChatDomRenderOptimizationEnabled),
        completionScroll: settings.messageCompletionScrollToMiddleEnabled !== false,
        modelPresetSlip: settings.modelPresetSlipEnabled === true,
    };

    const floors = [];
    if (typeof document !== 'undefined') {
        const chatEl = document.getElementById('chat');
        if (chatEl instanceof HTMLElement) {
            const allMes = Array.from(chatEl.querySelectorAll('.mes')).filter(el => el instanceof HTMLElement);
            const targetSet = new Set();

            // 包含所有正在编辑中的楼层 + 最后 2 个楼层
            for (const mesEl of allMes) {
                if (mesEl.querySelector('#curEditTextarea, .edit_textarea')) {
                    targetSet.add(mesEl);
                }
            }
            for (const mesEl of allMes.slice(-2)) {
                targetSet.add(mesEl);
            }

            const chatArr = getChatArray();
            for (const mesEl of targetSet) {
                const rawMesId = mesEl.getAttribute('mesid');
                const mesId = rawMesId !== null && rawMesId !== '' ? Number(rawMesId) : -1;
                const message = Number.isInteger(mesId) && mesId >= 0 ? chatArr[mesId] : null;
                const rawText = String(message?.extra?.display_text ?? message?.mes ?? '');
                const payloads = extractCustomXmlStatusPayloads(rawText);
                const xmlTagMap = new Map();
                for (const p of payloads) {
                    if (!xmlTagMap.has(p.tag)) {
                        xmlTagMap.set(p.tag, p.occurrenceCount || 1);
                    }
                }
                const xmlTags = Array.from(xmlTagMap.entries()).map(([tag, count]) => ({ tag, count }));
                const totalSwipes = Array.isArray(message?.swipes) ? message.swipes.length : 1;
                const swipeId = Number.isInteger(message?.swipe_id) ? message.swipe_id + 1 : 1;

                floors.push({
                    mesId: rawMesId ?? 'unassigned',
                    isUser: Boolean(message?.is_user || mesEl.getAttribute('is_user') === 'true'),
                    isSystem: Boolean(message?.is_system || mesEl.getAttribute('is_system') === 'true'),
                    swipeInfo: `${swipeId}/${totalSwipes}`,
                    isEditing: Boolean(mesEl.querySelector('#curEditTextarea, .edit_textarea')),
                    rawLen: rawText.length,
                    xmlTags,
                    tree: serializeDomElementForDiagnostic(mesEl, payloads, 0, { count: 0, maxNodes: 160 }),
                });
            }
        }
    }

    return formatSanitizedDomDiagnosticReport({
        version: EXTENSION_VERSION,
        timestamp: new Date().toISOString(),
        managedSurface: isManagedTauriTavernChatSurface(),
        flags,
        floors,
    });
}

async function copyTextToClipboardCompat(text) {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            // fallback to textarea execCommand below (important for Tauri WebView)
        }
    }
    if (typeof document === 'undefined') {
        return false;
    }
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', 'true');
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        ta.style.left = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return Boolean(ok);
    } catch {
        return false;
    }
}

async function copyLatestFloorDomDiagnosticSnapshot() {
    const report = buildLatestFloorsDomDiagnosticSnapshot();
    const copied = await copyTextToClipboardCompat(report);
    return { copied, report };
}

export {
    EDIT_HIDDEN_EXT_STATUSBAR_CLASS,
    MUTED_DUPLICATE_MES_TEXT_CLASS,
    TH_REQUEST_RENDER_MESSAGE_EVENT,
    applyMessageStatusBarHygiene,
    buildLatestFloorsDomDiagnosticSnapshot,
    copyLatestFloorDomDiagnosticSnapshot,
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
    uninstallMessageStatusBarHygiene,
    wakeTavernHelperRenderForMessage,
};
