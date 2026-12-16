// 酒馆状态栏渲染自动补救与历史已隐藏楼层按需展示（纯前端实现，兼容 TauriTavern 2.5 与原版酒馆）:
// 1. 未隐藏楼层冷启动/切对话/加载消息时，自动检测漏渲染的前端状态栏代码块；
//    先唤醒酒馆助手原生渲染（不改正文、不触发保存），多次仍未接管时再用内置自适应 iframe 补救。
// 2. 已隐藏楼层绝不自动渲染、绝不摊开大段 HTML 代码：保留正文正常显示，只把未渲染的状态栏代码块折叠为
//    「历史状态栏（已折叠）」+ [渲染] + [原文]：
//    - [渲染]：破例原地渲染状态栏（无视酒馆助手渲染深度限制），最多同时保留 3 个已展开的历史渲染框；
//    - [原文]：直接提取美化正则替换前的原始纯文字（或自动去除 HTML/CSS/JS 标签后的干净文字），免点小铅笔。
import * as scriptModule from '@sillytavern/script';
import * as regexEngine from '@sillytavern/scripts/extensions/regex/engine';
import {
    STATUS_BAR_RENDER_GUARD_AUTO_RECOVER_DELAYS,
    STATUS_BAR_RENDER_GUARD_MAX_NATIVE_RETRIES,
    STATUS_BAR_RENDER_GUARD_MAX_OPEN_HIDDEN_IFRAMES,
    STATUS_BAR_RENDER_GUARD_NATIVE_PROBE_MAX_DEPTH,
    STATUS_BAR_RENDER_GUARD_NATIVE_PROBE_MS,
    STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS,
    STATUS_BAR_RENDER_GUARD_PRE_PROBING_CLASS,
    STATUS_BAR_RENDER_GUARD_RESIZE_MSG_TYPE,
    STATUS_BAR_RENDER_GUARD_SHELL_CLASS,
    STATUS_BAR_RENDER_GUARD_STATE_KEY,
    STATUS_BAR_RENDER_GUARD_STYLE_ID,
    STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS,
    STREAMING_REGEX_DEFER_REPLACE_MARKER,
} from './constants.js';
import { LOG_PREFIX, extensionState, settings } from './state.js';
import { isWelcomePageDisplayed } from './welcomeRecent.js';

const ALLOWED_FRONTEND_CODE_LANGS = new Set([
    '',
    'html',
    'htm',
    'xhtml',
    'xml',
    'svg',
    'markup',
    'plaintext',
    'text',
    'txt',
    'none',
]);

const NON_FRONTEND_CODE_LANGS = new Set([
    'json',
    'jsonc',
    'json5',
    'javascript',
    'js',
    'jsx',
    'typescript',
    'ts',
    'tsx',
    'python',
    'py',
    'css',
    'scss',
    'sass',
    'less',
    'bash',
    'sh',
    'shell',
    'zsh',
    'powershell',
    'ps1',
    'cmd',
    'bat',
    'sql',
    'yaml',
    'yml',
    'toml',
    'ini',
    'markdown',
    'md',
    'c',
    'cpp',
    'cxx',
    'h',
    'hpp',
    'csharp',
    'cs',
    'java',
    'kotlin',
    'swift',
    'go',
    'rust',
    'rs',
    'ruby',
    'rb',
    'php',
    'lua',
    'perl',
    'r',
    'dart',
    'diff',
    'patch',
    'http',
    'graphql',
    'regex',
]);

const THEME_CSS_VARS_TO_MIRROR = [
    '--SmartThemeBodyColor',
    '--SmartThemeEmColor',
    '--SmartThemeUnderlineColor',
    '--SmartThemeQuoteColor',
    '--SmartThemeShadowColor',
    '--SmartThemeBorderColor',
    '--SmartThemeBlurTintColor',
    '--SmartThemeChatTintColor',
    '--SmartThemeUserMesBlurTintColor',
    '--SmartThemeBotMesBlurTintColor',
    '--mainFontSize',
    '--mainFontFamily',
];

const REGEX_MARK_START = '\uE001BBT_SBRG_START\uE002';
const REGEX_MARK_END = '\uE003BBT_SBRG_END\uE004';
const MIN_IFRAME_HEIGHT_PX = 48;
const MAX_IFRAME_HEIGHT_PX = 3200;

function isAutoRecoverEnabled() {
    return settings.statusBarAutoRecoverEnabled !== false;
}

function isHiddenFoldEnabled() {
    return settings.hiddenFloorFrontendFoldEnabled !== false;
}

function isAnyGuardEnabled() {
    return isAutoRecoverEnabled() || isHiddenFoldEnabled();
}

function getGuardState() {
    const existing = extensionState[STATUS_BAR_RENDER_GUARD_STATE_KEY];
    if (existing && typeof existing === 'object') {
        return existing;
    }

    const created = {
        installed: false,
        eventHandlers: [],
        mutationObserver: null,
        observedChatElement: null,
        messageHandler: null,
        scanTimer: null,
        stagedTimers: new Set(),
        retryMap: new Map(),
        emittingInternalEvent: false,
        frameSeq: 0,
        iframesById: new Map(),
        openHiddenRenderedShells: [],
        shellByPre: new WeakMap(),
        unhiddenFrameByPre: new WeakMap(),
    };
    extensionState[STATUS_BAR_RENDER_GUARD_STATE_KEY] = created;
    return created;
}

function applyStatusBarRenderGuard() {
    if (!isAnyGuardEnabled()) {
        teardownStatusBarRenderGuard();
        return;
    }

    installStatusBarRenderGuard();

    if (!isHiddenFoldEnabled()) {
        restoreAllHiddenFloorShells();
    }
    if (!isAutoRecoverEnabled()) {
        clearStagedRecoveryTimers();
        restoreAllUnhiddenFallbackFrames();
    }

    scheduleGuardScan({ stagedRecovery: isAutoRecoverEnabled(), delay: 40 });
}

function installStatusBarRenderGuard() {
    const state = getGuardState();
    injectGuardStyle();
    ensureWindowMessageListener(state);
    ensureChatMutationObserver(state);

    if (state.installed) {
        return;
    }

    const eventSource = scriptModule.eventSource;
    const eventTypes = scriptModule.event_types;

    if (eventSource && typeof eventSource.on === 'function' && eventTypes) {
        const register = (event, handler) => {
            if (!event) {
                return;
            }
            eventSource.on(event, handler);
            state.eventHandlers.push({ event, handler });
        };

        const handleChatLifecycle = () => {
            state.retryMap.clear();
            pruneDisconnectedIframes(state);
            pruneDisconnectedOpenHiddenShells(state);
            ensureChatMutationObserver(state);
            scheduleGuardScan({ stagedRecovery: isAutoRecoverEnabled(), delay: 80 });
        };

        const handleMessageLifecycle = () => {
            if (state.emittingInternalEvent) {
                return;
            }
            scheduleGuardScan({ stagedRecovery: isAutoRecoverEnabled(), delay: 100 });
        };

        register(eventTypes.APP_READY, handleChatLifecycle);
        register(eventTypes.CHAT_CHANGED, handleChatLifecycle);
        register(eventTypes.CHAT_LOADED, handleChatLifecycle);
        register(eventTypes.MORE_MESSAGES_LOADED, () => {
            scheduleGuardScan({ stagedRecovery: isAutoRecoverEnabled(), delay: 100 });
        });
        register(eventTypes.CHARACTER_MESSAGE_RENDERED, handleMessageLifecycle);
        register(eventTypes.USER_MESSAGE_RENDERED, handleMessageLifecycle);
        register(eventTypes.MESSAGE_UPDATED, handleMessageLifecycle);
        register(eventTypes.MESSAGE_EDITED, handleMessageLifecycle);
        register(eventTypes.MESSAGE_SWIPED, handleMessageLifecycle);
        register(eventTypes.GENERATION_ENDED, () => {
            scheduleGuardScan({ stagedRecovery: isAutoRecoverEnabled(), delay: 150 });
        });
        register(eventTypes.GENERATION_STOPPED, () => {
            scheduleGuardScan({ stagedRecovery: isAutoRecoverEnabled(), delay: 150 });
        });
    }

    state.installed = true;
}

function teardownStatusBarRenderGuard() {
    const state = getGuardState();
    clearTimeout(state.scanTimer);
    state.scanTimer = null;
    clearStagedRecoveryTimers();

    const eventSource = scriptModule.eventSource;
    for (const entry of state.eventHandlers) {
        eventSource?.removeListener?.(entry.event, entry.handler);
    }
    state.eventHandlers = [];
    state.installed = false;

    state.mutationObserver?.disconnect();
    state.mutationObserver = null;
    state.observedChatElement = null;

    if (state.messageHandler) {
        window.removeEventListener('message', state.messageHandler);
        state.messageHandler = null;
    }

    restoreAllHiddenFloorShells();
    restoreAllUnhiddenFallbackFrames();
    state.retryMap.clear();
    state.iframesById.clear();
    state.openHiddenRenderedShells = [];

    document.getElementById(STATUS_BAR_RENDER_GUARD_STYLE_ID)?.remove();
}

function injectGuardStyle() {
    let style = document.getElementById(STATUS_BAR_RENDER_GUARD_STYLE_ID);
    if (!style) {
        style = document.createElement('style');
        style.id = STATUS_BAR_RENDER_GUARD_STYLE_ID;
        document.head.append(style);
    }

    style.textContent = `
pre.${STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS} {
    display: none !important;
}

pre.${STATUS_BAR_RENDER_GUARD_PRE_PROBING_CLASS} {
    height: 0 !important;
    min-height: 0 !important;
    max-height: 0 !important;
    margin: 0 !important;
    padding: 0 !important;
    border: 0 !important;
    overflow: hidden !important;
    opacity: 0 !important;
    pointer-events: none !important;
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS} {
    display: block;
    width: 100%;
    box-sizing: border-box;
    margin: 6px 0;
    border: 1px solid var(--SmartThemeBorderColor, rgba(160, 160, 175, 0.32));
    border-radius: 8px;
    background: var(--SmartThemeBlurTintColor, rgba(24, 26, 32, 0.55));
    color: var(--SmartThemeBodyColor, inherit);
    overflow: hidden;
    font-size: 0.9em;
    line-height: 1.45;
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS} .bbt-sbrg-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px 10px;
    padding: 6px 10px;
    min-height: 36px;
    box-sizing: border-box;
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS}[data-bbt-sbrg-mode="rendered"] .bbt-sbrg-bar,
.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS}[data-bbt-sbrg-mode="raw"] .bbt-sbrg-bar {
    border-bottom: 1px solid var(--SmartThemeBorderColor, rgba(160, 160, 175, 0.24));
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS} .bbt-sbrg-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    opacity: 0.86;
    font-size: 0.92em;
    user-select: none;
    min-width: 0;
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS} .bbt-sbrg-label i {
    opacity: 0.78;
    font-size: 0.95em;
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS} .bbt-sbrg-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS} .bbt-sbrg-btn {
    appearance: none;
    -webkit-appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-height: 28px;
    padding: 3px 11px;
    border-radius: 6px;
    border: 1px solid var(--SmartThemeBorderColor, rgba(160, 160, 175, 0.36));
    background: rgba(128, 128, 145, 0.14);
    color: var(--SmartThemeBodyColor, inherit);
    font-size: 0.88em;
    line-height: 1.2;
    cursor: pointer;
    touch-action: manipulation;
    user-select: none;
    transition: background-color 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS} .bbt-sbrg-btn:hover {
    background: rgba(128, 128, 145, 0.26);
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS} .bbt-sbrg-btn.bbt-sbrg-btn-primary {
    border-color: var(--SmartThemeQuoteColor, rgba(160, 160, 175, 0.55));
    color: var(--SmartThemeQuoteColor, var(--SmartThemeBodyColor, inherit));
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS} .bbt-sbrg-btn:disabled {
    opacity: 0.55;
    cursor: wait;
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS} .bbt-sbrg-body {
    display: none;
    width: 100%;
    box-sizing: border-box;
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS}[data-bbt-sbrg-mode="rendered"] .bbt-sbrg-body,
.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS}[data-bbt-sbrg-mode="raw"] .bbt-sbrg-body {
    display: block;
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS} .bbt-sbrg-raw {
    margin: 0;
    padding: 10px 12px;
    white-space: pre-wrap;
    word-break: break-word;
    overflow-wrap: anywhere;
    max-height: 360px;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    user-select: text;
    font-family: inherit;
    font-size: 0.94em;
    line-height: 1.55;
    background: rgba(0, 0, 0, 0.08);
    color: var(--SmartThemeBodyColor, inherit);
}

.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS} .bbt-sbrg-iframe,
.${STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS} .bbt-sbrg-iframe {
    display: block;
    width: 100%;
    min-height: ${MIN_IFRAME_HEIGHT_PX}px;
    border: 0;
    background: transparent;
    color-scheme: normal;
}

.${STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS} {
    display: block;
    width: 100%;
    margin: 4px 0;
    box-sizing: border-box;
}

.bbt-sbrg-host-hidden {
    display: none !important;
}
`;
}

function ensureWindowMessageListener(state) {
    if (state.messageHandler) {
        return;
    }

    state.messageHandler = (event) => {
        const data = event?.data;
        if (!data || data.type !== STATUS_BAR_RENDER_GUARD_RESIZE_MSG_TYPE) {
            return;
        }

        const frameId = typeof data.frameId === 'string' ? data.frameId : '';
        if (!frameId) {
            return;
        }

        const iframe = state.iframesById.get(frameId);
        if (!(iframe instanceof HTMLIFrameElement)) {
            return;
        }

        if (!iframe.isConnected) {
            state.iframesById.delete(frameId);
            return;
        }

        if (iframe.contentWindow && event.source !== iframe.contentWindow) {
            return;
        }

        const rawHeight = Number(data.height);
        if (!Number.isFinite(rawHeight) || rawHeight <= 0) {
            return;
        }

        const clamped = Math.max(MIN_IFRAME_HEIGHT_PX, Math.min(MAX_IFRAME_HEIGHT_PX, Math.ceil(rawHeight) + 2));
        iframe.style.height = `${clamped}px`;
    };

    window.addEventListener('message', state.messageHandler);
}

function ensureChatMutationObserver(state) {
    const chatEl = document.getElementById('chat');
    if (!(chatEl instanceof HTMLElement) || typeof MutationObserver !== 'function') {
        return;
    }

    if (state.observedChatElement === chatEl && state.mutationObserver) {
        return;
    }

    state.mutationObserver?.disconnect();
    state.observedChatElement = chatEl;
    state.mutationObserver = new MutationObserver((mutations) => {
        if (!isAnyGuardEnabled()) {
            return;
        }

        let relevant = false;
        let sawUnhiddenChange = false;

        for (const mutation of mutations) {
            if (isMutationOwnedByGuard(mutation)) {
                continue;
            }

            if (mutation.type === 'attributes' && mutation.attributeName === 'is_system') {
                relevant = true;
                if (mutation.target instanceof HTMLElement && mutation.target.getAttribute('is_system') !== 'true') {
                    sawUnhiddenChange = true;
                }
                continue;
            }

            if (mutation.type === 'childList') {
                const target = mutation.target;
                if (
                    target === chatEl
                    || (target instanceof HTMLElement && (target.classList.contains('mes') || target.classList.contains('mes_text') || Boolean(target.closest('.mes_text'))))
                ) {
                    relevant = true;
                }
            }
        }

        if (relevant) {
            scheduleGuardScan({
                stagedRecovery: sawUnhiddenChange && isAutoRecoverEnabled(),
                delay: 120,
            });
        }
    });

    state.mutationObserver.observe(chatEl, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['is_system'],
    });
}

function isMutationOwnedByGuard(mutation) {
    const target = mutation.target;
    if (target instanceof HTMLElement) {
        if (
            target.classList.contains(STATUS_BAR_RENDER_GUARD_SHELL_CLASS)
            || target.classList.contains(STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS)
            || Boolean(target.closest(`.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS}, .${STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS}`))
        ) {
            return true;
        }
    }

    if (mutation.type === 'childList') {
        const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
        if (
            nodes.length > 0
            && nodes.every(
                node => node instanceof HTMLElement
                    && (node.classList.contains(STATUS_BAR_RENDER_GUARD_SHELL_CLASS)
                        || node.classList.contains(STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS)),
            )
        ) {
            return true;
        }
    }

    return false;
}

function clearStagedRecoveryTimers() {
    const state = getGuardState();
    for (const timer of state.stagedTimers) {
        clearTimeout(timer);
    }
    state.stagedTimers.clear();
}

function scheduleGuardScan({ stagedRecovery = false, delay = 80 } = {}) {
    if (!isAnyGuardEnabled()) {
        return;
    }

    const state = getGuardState();
    clearTimeout(state.scanTimer);
    state.scanTimer = setTimeout(() => {
        state.scanTimer = null;
        runGuardScan({ allowAutoRecoverFallback: false });
    }, delay);

    if (stagedRecovery && isAutoRecoverEnabled()) {
        scheduleStagedAutoRecovery();
    }
}

function scheduleStagedAutoRecovery() {
    const state = getGuardState();
    clearStagedRecoveryTimers();

    const delays = STATUS_BAR_RENDER_GUARD_AUTO_RECOVER_DELAYS;
    delays.forEach((ms, index) => {
        const isLastStage = index === delays.length - 1;
        const timer = setTimeout(() => {
            state.stagedTimers.delete(timer);
            if (!isAutoRecoverEnabled()) {
                return;
            }
            const remainingUnhidden = runGuardScan({ allowAutoRecoverFallback: isLastStage });
            if (remainingUnhidden === 0) {
                clearStagedRecoveryTimers();
            }
        }, ms);
        state.stagedTimers.add(timer);
    });
}

function runGuardScan({ allowAutoRecoverFallback = false } = {}) {
    if (!isAnyGuardEnabled()) {
        return 0;
    }

    const chatEl = document.getElementById('chat');
    if (!(chatEl instanceof HTMLElement) || isWelcomePageDisplayed(chatEl)) {
        return 0;
    }

    const state = getGuardState();
    pruneDisconnectedIframes(state);
    pruneDisconnectedOpenHiddenShells(state);

    const messages = chatEl.querySelectorAll('.mes[mesid]');
    let remainingUnhiddenUnrendered = 0;

    for (const mesEl of messages) {
        if (!(mesEl instanceof HTMLElement)) {
            continue;
        }

        const mesId = Number(mesEl.getAttribute('mesid'));
        if (!Number.isInteger(mesId) || mesId < 0) {
            continue;
        }

        if (isMessageEditing(mesEl) || isMessageActivelyStreaming(mesId)) {
            continue;
        }

        const mesText = mesEl.querySelector('.mes_text');
        if (!(mesText instanceof HTMLElement)) {
            continue;
        }

        const hidden = isMessageHidden(mesEl, mesId);

        // 先清理已被酒馆助手接管的旧兜底节点，避免出现双份状态栏
        reconcileHostRenderedBlocks(state, mesText);

        if (hidden) {
            // 楼层从“未隐藏”变为“已隐藏”时，撤掉未隐藏兜底 iframe
            restoreUnhiddenFallbackFramesInScope(state, mesText);

            if (isHiddenFoldEnabled()) {
                foldHiddenFloorFrontendBlocks(state, mesEl, mesText, mesId);
            } else {
                restoreHiddenFloorShellsInScope(state, mesText);
            }
        } else {
            // 楼层从“已隐藏”变为“未隐藏”时，恢复被折叠的代码块
            restoreHiddenFloorShellsInScope(state, mesText);

            if (isAutoRecoverEnabled()) {
                const stillUnrendered = recoverUnhiddenFloorFrontendBlocks(
                    state,
                    mesEl,
                    mesText,
                    mesId,
                    allowAutoRecoverFallback,
                );
                if (stillUnrendered) {
                    remainingUnhiddenUnrendered += 1;
                }
            }
        }
    }

    return remainingUnhiddenUnrendered;
}

function isMessageEditing(mesEl) {
    return Boolean(mesEl.querySelector('#curEditTextarea, .edit_textarea'));
}

function isMessageActivelyStreaming(mesId) {
    const processor = scriptModule.streamingProcessor;
    if (!processor || processor.isFinished || processor.isStopped) {
        return false;
    }
    return Number(processor.messageId) === mesId;
}

function isMessageHidden(mesEl, mesId) {
    if (mesEl.getAttribute('is_system') === 'true') {
        return true;
    }

    const chatList = Array.isArray(scriptModule.chat) ? scriptModule.chat : [];
    return Boolean(chatList[mesId]?.is_system === true);
}

function isHostRenderedElement(el) {
    if (!(el instanceof HTMLElement)) {
        return false;
    }

    if (
        el.classList.contains(STATUS_BAR_RENDER_GUARD_SHELL_CLASS)
        || el.classList.contains(STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS)
    ) {
        return false;
    }

    if (el.tagName === 'IFRAME') {
        return true;
    }

    if (
        el.classList.contains('TH-render')
        || el.classList.contains('TH-collapse-code-block')
        || /^TH-message--/i.test(el.id || '')
    ) {
        return true;
    }

    return Boolean(el.querySelector('iframe, .TH-render, [id^="TH-message--"]'));
}

function hasHostRenderedSibling(pre) {
    if (!(pre instanceof HTMLElement) || !pre.isConnected) {
        return false;
    }

    if (pre.closest('.TH-render, .TH-collapse-code-block, [id^="TH-message--"]')) {
        return true;
    }

    const checkNeighbor = (startNode, direction) => {
        let node = startNode;
        let steps = 0;
        while (node && steps < 3) {
            if (node instanceof HTMLElement) {
                if (
                    node.classList.contains(STATUS_BAR_RENDER_GUARD_SHELL_CLASS)
                    || node.classList.contains(STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS)
                ) {
                    node = direction === 'next' ? node.nextElementSibling : node.previousElementSibling;
                    continue;
                }
                if (isHostRenderedElement(node)) {
                    return true;
                }
                if (node.tagName === 'PRE') {
                    return false;
                }
                steps += 1;
            }
            node = direction === 'next' ? node.nextElementSibling : node.previousElementSibling;
        }
        return false;
    };

    return checkNeighbor(pre.nextElementSibling, 'next') || checkNeighbor(pre.previousElementSibling, 'prev');
}

function isPreHiddenByHost(pre) {
    if (
        pre.classList.contains(STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS)
        || pre.classList.contains(STATUS_BAR_RENDER_GUARD_PRE_PROBING_CLASS)
    ) {
        return false;
    }

    if (pre.classList.contains('hidden') || pre.hidden) {
        return true;
    }

    if (pre.style.display === 'none') {
        return true;
    }

    try {
        return getComputedStyle(pre).display === 'none';
    } catch {
        return false;
    }
}

function extractCodeLanguage(pre) {
    const code = pre.querySelector('code');
    const classNames = `${pre.className || ''} ${code?.className || ''}`;
    const match = classNames.match(/(?:^|\s)(?:language|lang)-([a-z0-9_+-]+)/i);
    return match ? match[1].toLowerCase() : '';
}

function extractPreCodeText(pre) {
    const code = pre.querySelector('code');
    return String((code || pre).textContent || '');
}

function isFrontendStatusBarPre(pre) {
    if (!(pre instanceof HTMLElement) || !pre.isConnected) {
        return false;
    }

    if (pre.closest(`.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS}, .${STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS}`)) {
        return false;
    }

    const lang = extractCodeLanguage(pre);
    if (lang && NON_FRONTEND_CODE_LANGS.has(lang)) {
        return false;
    }

    if (lang && !ALLOWED_FRONTEND_CODE_LANGS.has(lang)) {
        return false;
    }

    const raw = extractPreCodeText(pre).trim();
    if (raw.length < 30) {
        return false;
    }

    if (/<!doctype\s+html\b|<html[\s>]|<head[\s>]|<body[\s>]/i.test(raw)) {
        return true;
    }

    const hasHtmlTag = /<(?:div|section|article|main|header|footer|aside|nav|table|tbody|tr|td|ul|ol|li|details|summary|svg|canvas|form|span|p|button|h[1-6]|figure)\b[^>]*>/i.test(raw);
    if (!hasHtmlTag) {
        return false;
    }

    if (/<style[\s>]/i.test(raw) || /<script[\s>]/i.test(raw)) {
        return true;
    }

    // 显式标注 html/htm/markup，或者整段本身就是带样式/类名的 HTML 容器片段
    const isExplicitHtmlLang = lang === 'html' || lang === 'htm' || lang === 'xhtml' || lang === 'markup' || lang === 'svg';
    const looksWrappedInTags = raw.startsWith('<') && raw.endsWith('>');
    if (isExplicitHtmlLang || looksWrappedInTags) {
        const styledContainerMatch = raw.match(/<(?:div|section|article|table|details|svg|canvas|header|footer|aside|main|nav)\b[^>]*(?:style|class|id)\s*=/gi);
        const closingTagMatch = raw.match(/<\/(?:div|section|article|table|details|svg|canvas|header|footer|aside|main|nav)>/gi);
        if ((styledContainerMatch && styledContainerMatch.length >= 1) && (closingTagMatch && closingTagMatch.length >= 1)) {
            return true;
        }
    }

    return false;
}

function findUnrenderedFrontendPres(mesText) {
    const result = [];
    const pres = mesText.querySelectorAll('pre');

    for (const pre of pres) {
        if (!(pre instanceof HTMLElement)) {
            continue;
        }
        if (hasHostRenderedSibling(pre)) {
            continue;
        }
        if (isPreHiddenByHost(pre)) {
            continue;
        }
        if (!isFrontendStatusBarPre(pre)) {
            continue;
        }
        result.push(pre);
    }

    return result;
}

function reconcileHostRenderedBlocks(state, mesText) {
    const pres = mesText.querySelectorAll('pre');
    for (const pre of pres) {
        if (!(pre instanceof HTMLElement)) {
            continue;
        }

        if (!hasHostRenderedSibling(pre)) {
            continue;
        }

        const unhiddenFrame = state.unhiddenFrameByPre.get(pre);
        if (unhiddenFrame) {
            removeUnhiddenFallbackFrame(state, pre);
        }

        const shell = state.shellByPre.get(pre);
        if (shell && shell.dataset.bbtSbrgHostAdopted !== 'true') {
            removeHiddenFloorShell(state, pre);
        }
    }
}

/* ============================================================================
 * Part A: 未隐藏楼层 — 冷启动/切换对话自动补救渲染
 * ========================================================================== */

function getRetryRecordKey(mesId, preCount) {
    const chatId = String(scriptModule.getCurrentChatId?.() ?? '');
    return `${chatId}::${mesId}::${preCount}`;
}

function emitNativeRenderForMessage(state, mesId) {
    const eventSource = scriptModule.eventSource;
    const eventTypes = scriptModule.event_types;
    if (!eventSource || typeof eventSource.emit !== 'function' || !eventTypes) {
        return false;
    }

    const chatList = Array.isArray(scriptModule.chat) ? scriptModule.chat : [];
    const isUser = Boolean(chatList[mesId]?.is_user);
    const eventName = isUser ? eventTypes.USER_MESSAGE_RENDERED : eventTypes.CHARACTER_MESSAGE_RENDERED;
    if (!eventName) {
        return false;
    }

    state.emittingInternalEvent = true;
    try {
        eventSource.emit(eventName, mesId);
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} statusBarRenderGuard native emit failed`, error);
        return false;
    } finally {
        state.emittingInternalEvent = false;
    }
}

function recoverUnhiddenFloorFrontendBlocks(state, mesEl, mesText, mesId, allowFallback) {
    const unrenderedPres = findUnrenderedFrontendPres(mesText).filter(
        pre => !state.unhiddenFrameByPre.get(pre)?.isConnected,
    );

    if (unrenderedPres.length === 0) {
        return false;
    }

    const retryKey = getRetryRecordKey(mesId, unrenderedPres.length);
    const record = state.retryMap.get(retryKey) || { attempts: 0, lastAt: 0 };
    const now = Date.now();

    if (record.attempts < STATUS_BAR_RENDER_GUARD_MAX_NATIVE_RETRIES) {
        if (now - record.lastAt >= 280) {
            record.attempts += 1;
            record.lastAt = now;
            state.retryMap.set(retryKey, record);
            emitNativeRenderForMessage(state, mesId);
        }
        return true;
    }

    if (allowFallback) {
        for (const pre of unrenderedPres) {
            mountUnhiddenFallbackFrame(state, pre);
        }
        return false;
    }

    return true;
}

function mountUnhiddenFallbackFrame(state, pre) {
    const existing = state.unhiddenFrameByPre.get(pre);
    if (existing instanceof HTMLElement && existing.isConnected) {
        return;
    }

    const rawHtml = extractPreCodeText(pre);
    const wrapper = document.createElement('div');
    wrapper.className = STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS;
    wrapper.addEventListener('click', event => event.stopPropagation());

    const iframe = createSandboxedStatusIframe(state, rawHtml);
    wrapper.append(iframe);

    pre.classList.add(STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS);
    pre.insertAdjacentElement('afterend', wrapper);
    state.unhiddenFrameByPre.set(pre, wrapper);
}

function removeUnhiddenFallbackFrame(state, pre) {
    const wrapper = state.unhiddenFrameByPre.get(pre);
    if (wrapper instanceof HTMLElement) {
        cleanupIframesInside(state, wrapper);
        wrapper.remove();
    }
    state.unhiddenFrameByPre.delete(pre);
    pre.classList.remove(STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS);
    pre.classList.remove(STATUS_BAR_RENDER_GUARD_PRE_PROBING_CLASS);
}

function restoreUnhiddenFallbackFramesInScope(state, root) {
    const wrappers = root.querySelectorAll(`.${STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS}`);
    for (const wrapper of wrappers) {
        const prev = wrapper.previousElementSibling;
        if (prev instanceof HTMLElement && prev.tagName === 'PRE') {
            removeUnhiddenFallbackFrame(state, prev);
        } else {
            cleanupIframesInside(state, wrapper);
            wrapper.remove();
        }
    }
}

function restoreAllUnhiddenFallbackFrames() {
    const state = getGuardState();
    const chatEl = document.getElementById('chat');
    if (chatEl instanceof HTMLElement) {
        restoreUnhiddenFallbackFramesInScope(state, chatEl);
    }
}

/* ============================================================================
 * Part B: 历史已隐藏楼层 — 折叠为操作条 + 破例按需渲染 + 原文查看
 * ========================================================================== */

function foldHiddenFloorFrontendBlocks(state, mesEl, mesText, mesId) {
    const allFrontendPres = [...mesText.querySelectorAll('pre')].filter(
        pre => pre instanceof HTMLElement && isFrontendStatusBarPre(pre),
    );
    const indexByPre = new Map(allFrontendPres.map((pre, idx) => [pre, idx]));
    const pres = findUnrenderedFrontendPres(mesText);

    for (const pre of pres) {
        const blockIndex = indexByPre.get(pre) ?? 0;
        const existingShell = state.shellByPre.get(pre);
        if (existingShell instanceof HTMLElement && existingShell.isConnected) {
            existingShell.dataset.bbtSbrgBlockIndex = String(blockIndex);
            existingShell.dataset.bbtSbrgMesId = String(mesId);
            continue;
        }

        createHiddenFloorShell(state, mesEl, pre, mesId, blockIndex);
    }
}

function createHiddenFloorShell(state, mesEl, pre, mesId, blockIndex) {
    const shell = document.createElement('div');
    shell.className = STATUS_BAR_RENDER_GUARD_SHELL_CLASS;
    shell.dataset.bbtSbrgMode = 'collapsed';
    shell.dataset.bbtSbrgMesId = String(mesId);
    shell.dataset.bbtSbrgBlockIndex = String(blockIndex);

    // 阻止点击冒泡到 #chat，避免触发双击/三击编辑楼层
    shell.addEventListener('click', event => event.stopPropagation());

    const bar = document.createElement('div');
    bar.className = 'bbt-sbrg-bar';

    const label = document.createElement('span');
    label.className = 'bbt-sbrg-label';

    const actions = document.createElement('div');
    actions.className = 'bbt-sbrg-actions';

    const body = document.createElement('div');
    body.className = 'bbt-sbrg-body';

    bar.append(label, actions);
    shell.append(bar, body);

    shell._bbtPre = pre;
    shell._bbtMesEl = mesEl;
    shell._bbtLabel = label;
    shell._bbtActions = actions;
    shell._bbtBody = body;
    shell._bbtProbeTimer = null;
    shell._bbtAdoptedHostEls = [];

    pre.classList.add(STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS);
    pre.insertAdjacentElement('afterend', shell);
    state.shellByPre.set(pre, shell);

    renderHiddenShellUI(state, shell, 'collapsed');
}

function renderHiddenShellUI(state, shell, mode, { loading = false } = {}) {
    shell.dataset.bbtSbrgMode = mode;

    const label = shell._bbtLabel;
    const actions = shell._bbtActions;
    if (!(label instanceof HTMLElement) || !(actions instanceof HTMLElement)) {
        return;
    }

    label.textContent = '';
    actions.textContent = '';

    const icon = document.createElement('i');
    const titleSpan = document.createElement('span');

    if (mode === 'rendered') {
        icon.className = 'fa-solid fa-table-columns';
        titleSpan.textContent = '历史状态栏（已渲染）';
    } else if (mode === 'raw') {
        icon.className = 'fa-solid fa-align-left';
        titleSpan.textContent = '历史状态栏（原文）';
    } else {
        icon.className = 'fa-solid fa-layer-group';
        titleSpan.textContent = '历史状态栏（已折叠）';
    }
    label.append(icon, titleSpan);

    const makeBtn = (text, primary, handler, disabled = false) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = primary ? 'bbt-sbrg-btn bbt-sbrg-btn-primary' : 'bbt-sbrg-btn';
        btn.textContent = text;
        btn.disabled = disabled;
        btn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            handler();
        });
        return btn;
    };

    if (mode === 'collapsed') {
        actions.append(
            makeBtn(loading ? '渲染中…' : '渲染', true, () => expandHiddenShellRendered(state, shell), loading),
            makeBtn('原文', false, () => expandHiddenShellRaw(state, shell), loading),
        );
    } else if (mode === 'rendered') {
        actions.append(
            makeBtn('收起', false, () => collapseHiddenShell(state, shell)),
            makeBtn('原文', false, () => expandHiddenShellRaw(state, shell)),
        );
    } else if (mode === 'raw') {
        actions.append(
            makeBtn('渲染', true, () => expandHiddenShellRendered(state, shell)),
            makeBtn('收起', false, () => collapseHiddenShell(state, shell)),
        );
    }
}

function clearHiddenShellContent(state, shell) {
    if (shell._bbtProbeTimer) {
        clearTimeout(shell._bbtProbeTimer);
        shell._bbtProbeTimer = null;
    }

    const body = shell._bbtBody;
    if (body instanceof HTMLElement) {
        cleanupIframesInside(state, body);
        body.textContent = '';
    }

    if (Array.isArray(shell._bbtAdoptedHostEls) && shell._bbtAdoptedHostEls.length > 0) {
        for (const el of shell._bbtAdoptedHostEls) {
            if (el instanceof HTMLElement) {
                el.classList.add('bbt-sbrg-host-hidden');
            }
        }
    }

    delete shell.dataset.bbtSbrgHostAdopted;
    const pre = shell._bbtPre;
    if (pre instanceof HTMLElement) {
        pre.classList.remove(STATUS_BAR_RENDER_GUARD_PRE_PROBING_CLASS);
        pre.classList.add(STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS);
    }
}

function untrackOpenHiddenShell(state, shell) {
    const idx = state.openHiddenRenderedShells.indexOf(shell);
    if (idx !== -1) {
        state.openHiddenRenderedShells.splice(idx, 1);
    }
}

function pruneDisconnectedOpenHiddenShells(state) {
    state.openHiddenRenderedShells = state.openHiddenRenderedShells.filter(
        shell => shell instanceof HTMLElement && shell.isConnected,
    );
}

function enforceMaxOpenHiddenRenderedShells(state, nextShell) {
    pruneDisconnectedOpenHiddenShells(state);
    untrackOpenHiddenShell(state, nextShell);

    while (state.openHiddenRenderedShells.length >= STATUS_BAR_RENDER_GUARD_MAX_OPEN_HIDDEN_IFRAMES) {
        const oldest = state.openHiddenRenderedShells.shift();
        if (oldest instanceof HTMLElement && oldest.isConnected && oldest !== nextShell) {
            collapseHiddenShell(state, oldest);
        }
    }

    state.openHiddenRenderedShells.push(nextShell);
}

function collapseHiddenShell(state, shell) {
    clearHiddenShellContent(state, shell);
    untrackOpenHiddenShell(state, shell);
    renderHiddenShellUI(state, shell, 'collapsed');
}

function expandHiddenShellRendered(state, shell) {
    const pre = shell._bbtPre;
    if (!(pre instanceof HTMLElement) || !pre.isConnected) {
        return;
    }

    clearHiddenShellContent(state, shell);
    enforceMaxOpenHiddenRenderedShells(state, shell);

    // 若之前已由酒馆助手接管并暂存过原生节点，直接恢复显示
    const reusableHostEls = (shell._bbtAdoptedHostEls || []).filter(el => el instanceof HTMLElement && el.isConnected);
    if (reusableHostEls.length > 0) {
        for (const el of reusableHostEls) {
            el.classList.remove('bbt-sbrg-host-hidden');
        }
        shell.dataset.bbtSbrgHostAdopted = 'true';
        renderHiddenShellUI(state, shell, 'rendered');
        return;
    }

    const mesId = Number(shell.dataset.bbtSbrgMesId);
    const chatList = Array.isArray(scriptModule.chat) ? scriptModule.chat : [];
    const depth = Number.isInteger(mesId) && chatList.length > 0
        ? Math.max(0, chatList.length - 1 - mesId)
        : Number.POSITIVE_INFINITY;

    // 深层历史楼层（肯定超出酒馆助手深度）直接 0ms 破例使用内置渲染框，不等超时
    if (depth > STATUS_BAR_RENDER_GUARD_NATIVE_PROBE_MAX_DEPTH) {
        mountHiddenShellSandboxIframe(state, shell, pre);
        return;
    }

    // 较近楼层：先无闪烁探针唤醒酒馆助手；若 280ms 内未接管，立即破例切换内置渲染框
    const parent = pre.parentElement;
    const beforeSiblings = parent ? new Set(parent.children) : new Set();

    pre.classList.remove(STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS);
    pre.classList.add(STATUS_BAR_RENDER_GUARD_PRE_PROBING_CLASS);
    renderHiddenShellUI(state, shell, 'collapsed', { loading: true });

    emitNativeRenderForMessage(state, mesId);

    shell._bbtProbeTimer = setTimeout(() => {
        shell._bbtProbeTimer = null;
        if (!shell.isConnected || !pre.isConnected) {
            return;
        }

        const newlyAddedHostEls = [];
        if (parent) {
            for (const child of parent.children) {
                if (!beforeSiblings.has(child) && isHostRenderedElement(child)) {
                    newlyAddedHostEls.push(child);
                }
            }
        }

        if (newlyAddedHostEls.length > 0 || hasHostRenderedSibling(pre)) {
            pre.classList.remove(STATUS_BAR_RENDER_GUARD_PRE_PROBING_CLASS);
            shell._bbtAdoptedHostEls = newlyAddedHostEls;
            shell.dataset.bbtSbrgHostAdopted = 'true';
            renderHiddenShellUI(state, shell, 'rendered');
            return;
        }

        mountHiddenShellSandboxIframe(state, shell, pre);
    }, STATUS_BAR_RENDER_GUARD_NATIVE_PROBE_MS);
}

function mountHiddenShellSandboxIframe(state, shell, pre) {
    pre.classList.remove(STATUS_BAR_RENDER_GUARD_PRE_PROBING_CLASS);
    pre.classList.add(STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS);

    const body = shell._bbtBody;
    if (!(body instanceof HTMLElement)) {
        return;
    }

    cleanupIframesInside(state, body);
    body.textContent = '';

    const rawHtml = extractPreCodeText(pre);
    const iframe = createSandboxedStatusIframe(state, rawHtml);
    body.append(iframe);
    renderHiddenShellUI(state, shell, 'rendered');
}

function expandHiddenShellRaw(state, shell) {
    const pre = shell._bbtPre;
    const mesEl = shell._bbtMesEl;
    if (!(pre instanceof HTMLElement) || !pre.isConnected) {
        return;
    }

    clearHiddenShellContent(state, shell);
    untrackOpenHiddenShell(state, shell);

    const body = shell._bbtBody;
    if (!(body instanceof HTMLElement)) {
        return;
    }

    const mesId = Number(shell.dataset.bbtSbrgMesId);
    const blockIndex = Number(shell.dataset.bbtSbrgBlockIndex || 0);
    const originalText = extractOriginalTextForPre(mesEl, pre, mesId, blockIndex);

    const rawBox = document.createElement('div');
    rawBox.className = 'bbt-sbrg-raw';
    rawBox.textContent = originalText;

    body.textContent = '';
    body.append(rawBox);
    renderHiddenShellUI(state, shell, 'raw');
}

function removeHiddenFloorShell(state, pre) {
    const shell = state.shellByPre.get(pre);
    if (shell instanceof HTMLElement) {
        if (shell._bbtProbeTimer) {
            clearTimeout(shell._bbtProbeTimer);
            shell._bbtProbeTimer = null;
        }
        if (Array.isArray(shell._bbtAdoptedHostEls)) {
            for (const el of shell._bbtAdoptedHostEls) {
                if (el instanceof HTMLElement) {
                    el.classList.remove('bbt-sbrg-host-hidden');
                }
            }
        }
        cleanupIframesInside(state, shell);
        untrackOpenHiddenShell(state, shell);
        shell.remove();
    }
    state.shellByPre.delete(pre);
    pre.classList.remove(STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS);
    pre.classList.remove(STATUS_BAR_RENDER_GUARD_PRE_PROBING_CLASS);
}

function restoreHiddenFloorShellsInScope(state, root) {
    const shells = root.querySelectorAll(`.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS}`);
    for (const shell of shells) {
        const pre = shell._bbtPre;
        if (pre instanceof HTMLElement) {
            removeHiddenFloorShell(state, pre);
        } else {
            cleanupIframesInside(state, shell);
            untrackOpenHiddenShell(state, shell);
            shell.remove();
        }
    }
}

function restoreAllHiddenFloorShells() {
    const state = getGuardState();
    const chatEl = document.getElementById('chat');
    if (chatEl instanceof HTMLElement) {
        restoreHiddenFloorShellsInScope(state, chatEl);
    }
    state.openHiddenRenderedShells = [];
}

/* ============================================================================
 * [原文] 提取：优先通过酒馆正则引擎还原美化正则替换前的原始 AI 文本，
 *              兜底使用 DOMParser 去除 HTML/CSS/JS 标签保留干净可读文字
 * ========================================================================== */

function collectActiveBeautifyRegexScripts() {
    let scripts = [];

    if (typeof regexEngine.getRegexScripts === 'function') {
        try {
            scripts = regexEngine.getRegexScripts({ allowedOnly: true }) || [];
        } catch {
            scripts = [];
        }
    }

    if (!scripts.length && typeof regexEngine.getScriptsByType === 'function') {
        const scriptTypes = regexEngine.SCRIPT_TYPES || {};
        const types = [scriptTypes.GLOBAL, scriptTypes.SCOPED, scriptTypes.PRESET].filter(v => v !== undefined);
        for (const type of types) {
            try {
                const list = regexEngine.getScriptsByType(type);
                if (Array.isArray(list)) {
                    scripts.push(...list);
                }
            } catch {
                // ignore
            }
        }
    }

    return scripts.filter(
        script => script
            && !script.disabled
            && script.markdownOnly
            && Boolean(script.findRegex)
            && typeof script.replaceString === 'string'
            && script.replaceString.includes(STREAMING_REGEX_DEFER_REPLACE_MARKER),
    );
}

function isRegexDepthAllowed(script, depth) {
    const minDepth = script?.minDepth;
    const maxDepth = script?.maxDepth;
    if (typeof minDepth === 'number' && minDepth >= -1 && depth < minDepth) {
        return false;
    }
    if (typeof maxDepth === 'number' && maxDepth >= 0 && depth > maxDepth) {
        return false;
    }
    return true;
}

function extractMarkedSegments(markedText) {
    const segments = [];
    let cursor = 0;

    while (cursor < markedText.length) {
        const startIdx = markedText.indexOf(REGEX_MARK_START, cursor);
        if (startIdx === -1) {
            break;
        }
        const contentStart = startIdx + REGEX_MARK_START.length;
        const endIdx = markedText.indexOf(REGEX_MARK_END, contentStart);
        if (endIdx === -1) {
            break;
        }
        const segmentText = markedText.slice(contentStart, endIdx).trim();
        if (segmentText) {
            segments.push({ order: startIdx, text: segmentText });
        }
        cursor = endIdx + REGEX_MARK_END.length;
    }

    return segments;
}

function runBeautifyMatchExtraction(rawMes, scripts, placement, depth, checkDepth) {
    if (typeof regexEngine.runRegexScript !== 'function') {
        return [];
    }

    const found = [];
    const seen = new Set();

    for (const script of scripts) {
        if (Array.isArray(script.placement) && script.placement.length > 0 && !script.placement.includes(placement)) {
            continue;
        }
        if (checkDepth && !isRegexDepthAllowed(script, depth)) {
            continue;
        }

        try {
            const marked = regexEngine.runRegexScript(
                { ...script, replaceString: `${REGEX_MARK_START}{{match}}${REGEX_MARK_END}`, trimStrings: [] },
                rawMes,
            );
            if (typeof marked !== 'string' || marked === rawMes) {
                continue;
            }
            for (const seg of extractMarkedSegments(marked)) {
                const dedupKey = `${seg.text.length}::${seg.text.slice(0, 120)}`;
                if (seen.has(dedupKey)) {
                    continue;
                }
                seen.add(dedupKey);
                found.push(seg);
            }
        } catch {
            // ignore broken third-party regex
        }
    }

    found.sort((a, b) => a.order - b.order);
    return found.map(item => item.text);
}

function extractOriginalTextForPre(mesEl, pre, mesId, blockIndex) {
    const chatList = Array.isArray(scriptModule.chat) ? scriptModule.chat : [];
    const message = Number.isInteger(mesId) && mesId >= 0 ? chatList[mesId] : null;
    const rawMes = typeof message?.mes === 'string' ? message.mes : '';

    if (rawMes && !rawMes.includes(REGEX_MARK_START) && !rawMes.includes(REGEX_MARK_END)) {
        const scripts = collectActiveBeautifyRegexScripts();
        if (scripts.length > 0) {
            const placementEnum = regexEngine.regex_placement || {};
            const placement = message?.is_user ? placementEnum.USER_INPUT : placementEnum.AI_OUTPUT;
            const depth = Math.max(0, chatList.length - 1 - mesId);

            let matchedSegments = runBeautifyMatchExtraction(rawMes, scripts, placement, depth, true);
            if (matchedSegments.length === 0) {
                matchedSegments = runBeautifyMatchExtraction(rawMes, scripts, placement, depth, false);
            }

            if (matchedSegments.length > 0) {
                const totalFrontendShells = mesEl instanceof HTMLElement
                    ? mesEl.querySelectorAll(`.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS}`).length
                    : 1;

                if (totalFrontendShells > 1 && blockIndex >= 0 && blockIndex < matchedSegments.length) {
                    return matchedSegments[blockIndex];
                }
                if (matchedSegments.length === 1) {
                    return matchedSegments[0];
                }
                return matchedSegments.join('\n\n────────\n\n');
            }
        }
    }

    // 兜底：若原文中本身就是直接写的 HTML（未走美化正则），剔除样式与脚本，只保留干净文字
    const cleaned = extractReadableTextFromHtml(extractPreCodeText(pre));
    if (cleaned) {
        return cleaned;
    }

    return '（该状态栏无纯文本原文，可点击上方「渲染」查看）';
}

function extractReadableTextFromHtml(htmlString) {
    if (typeof htmlString !== 'string' || !htmlString.trim()) {
        return '';
    }

    try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(htmlString, 'text/html');
        const body = doc.body;
        if (!body) {
            return '';
        }

        for (const el of body.querySelectorAll('style, script, noscript, template, link, meta, title')) {
            el.remove();
        }

        const blockTags = new Set([
            'DIV', 'P', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'ASIDE', 'MAIN', 'NAV',
            'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'TR', 'DT', 'DD', 'DETAILS', 'SUMMARY', 'HR',
        ]);

        const parts = [];
        const walk = (node) => {
            if (node.nodeType === Node.TEXT_NODE) {
                const text = String(node.textContent || '').replace(/[ \t\r\n]+/g, ' ');
                if (text.trim()) {
                    parts.push(text.trim());
                }
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) {
                return;
            }
            const tag = node.tagName;
            if (tag === 'BR') {
                parts.push('\n');
                return;
            }
            const isBlock = blockTags.has(tag);
            if (isBlock && parts.length > 0 && parts[parts.length - 1] !== '\n') {
                parts.push('\n');
            }
            for (const child of node.childNodes) {
                walk(child);
            }
            if (isBlock && parts.length > 0 && parts[parts.length - 1] !== '\n') {
                parts.push('\n');
            }
        };

        walk(body);

        return parts
            .join(' ')
            .replace(/[ \t]*\n[ \t]*/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    } catch {
        return '';
    }
}

/* ============================================================================
 * 内置自适应沙箱 iframe（用于历史楼层破例渲染 & 未隐藏楼层兜底补救）
 * ========================================================================== */

function buildMirroredThemeCssVars() {
    try {
        const computed = getComputedStyle(document.documentElement);
        const declarations = [];
        for (const varName of THEME_CSS_VARS_TO_MIRROR) {
            const val = computed.getPropertyValue(varName).trim();
            if (val) {
                declarations.push(`${varName}: ${val};`);
            }
        }
        return declarations.length > 0 ? `:root { ${declarations.join(' ')} }` : '';
    } catch {
        return '';
    }
}

function buildIframeSrcdoc(rawHtml, frameId) {
    const safeFrameId = JSON.stringify(frameId);
    const safeMsgType = JSON.stringify(STATUS_BAR_RENDER_GUARD_RESIZE_MSG_TYPE);
    const mirroredVars = buildMirroredThemeCssVars();

    const baseHeadInjection = `
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style data-bbt-sbrg-base>
${mirroredVars}
html, body {
    margin: 0;
    padding: 0;
    background: transparent;
    overflow-x: hidden;
    box-sizing: border-box;
    color: var(--SmartThemeBodyColor, inherit);
}
</style>`;

    const resizeScript = `
<script data-bbt-sbrg-resize>
(function () {
    var frameId = ${safeFrameId};
    var msgType = ${safeMsgType};
    var lastHeight = 0;
    function measure() {
        var body = document.body;
        var docEl = document.documentElement;
        var h = 0;
        if (body) {
            h = Math.max(h, body.scrollHeight || 0, body.offsetHeight || 0);
            var rect = body.getBoundingClientRect ? body.getBoundingClientRect() : null;
            if (rect && rect.height) {
                h = Math.max(h, Math.ceil(rect.height));
            }
        }
        if (docEl) {
            h = Math.max(h, docEl.scrollHeight || 0);
        }
        if (h > 0 && Math.abs(h - lastHeight) >= 2) {
            lastHeight = h;
            try {
                window.parent.postMessage({ type: msgType, frameId: frameId, height: h }, '*');
            } catch (e) {}
        }
    }
    if (typeof ResizeObserver === 'function') {
        try {
            var ro = new ResizeObserver(function () { measure(); });
            if (document.documentElement) ro.observe(document.documentElement);
            if (document.body) ro.observe(document.body);
        } catch (e) {}
    }
    if (typeof MutationObserver === 'function' && document.body) {
        try {
            var mo = new MutationObserver(function () { measure(); });
            mo.observe(document.body, { childList: true, subtree: true, attributes: true });
        } catch (e) {}
    }
    window.addEventListener('load', measure);
    window.addEventListener('resize', measure);
    document.addEventListener('click', function () {
        setTimeout(measure, 30);
        setTimeout(measure, 220);
    }, true);
    measure();
    setTimeout(measure, 60);
    setTimeout(measure, 260);
    setTimeout(measure, 800);
})();
</script>`;

    const trimmed = String(rawHtml || '').trim();
    const hasDocTag = /<!doctype\s+html\b|<html[\s>]/i.test(trimmed);

    if (!hasDocTag) {
        return `<!DOCTYPE html><html><head><meta charset="utf-8">${baseHeadInjection}</head><body>${trimmed}${resizeScript}</body></html>`;
    }

    let docHtml = trimmed;
    if (/<head[\s>]/i.test(docHtml)) {
        docHtml = docHtml.replace(/<head([^>]*)>/i, `<head$1>${baseHeadInjection}`);
    } else if (/<html[^>]*>/i.test(docHtml)) {
        docHtml = docHtml.replace(/<html([^>]*)>/i, `<html$1><head>${baseHeadInjection}</head>`);
    } else {
        docHtml = `${baseHeadInjection}${docHtml}`;
    }

    if (/<\/body>/i.test(docHtml)) {
        docHtml = docHtml.replace(/<\/body>/i, `${resizeScript}</body>`);
    } else if (/<\/html>/i.test(docHtml)) {
        docHtml = docHtml.replace(/<\/html>/i, `${resizeScript}</html>`);
    } else {
        docHtml = `${docHtml}${resizeScript}`;
    }

    return docHtml;
}

function createSandboxedStatusIframe(state, rawHtml) {
    state.frameSeq += 1;
    const frameId = `bbt_sbrg_${state.frameSeq}_${Math.random().toString(36).slice(2, 8)}`;

    const iframe = document.createElement('iframe');
    iframe.className = 'bbt-sbrg-iframe';
    iframe.dataset.bbtSbrgFrameId = frameId;
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    iframe.setAttribute('loading', 'eager');
    iframe.style.height = '120px';
    iframe.srcdoc = buildIframeSrcdoc(rawHtml, frameId);

    state.iframesById.set(frameId, iframe);
    return iframe;
}

function cleanupIframesInside(state, root) {
    if (!(root instanceof HTMLElement)) {
        return;
    }

    const iframes = root.querySelectorAll('iframe[data-bbt-sbrg-frame-id]');
    for (const iframe of iframes) {
        const frameId = iframe.getAttribute('data-bbt-sbrg-frame-id');
        if (frameId) {
            state.iframesById.delete(frameId);
        }
        try {
            iframe.srcdoc = '';
        } catch {
            // ignore
        }
    }
}

function pruneDisconnectedIframes(state) {
    for (const [frameId, iframe] of state.iframesById.entries()) {
        if (!(iframe instanceof HTMLIFrameElement) || !iframe.isConnected) {
            state.iframesById.delete(frameId);
        }
    }
}

export {
    applyStatusBarRenderGuard,
};
