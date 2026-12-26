// 酒馆状态栏渲染自动补救与历史已隐藏楼层按需展示（纯前端实现，兼容 TauriTavern 2.5 与原版酒馆）:
// 1. 未隐藏楼层冷启动/切对话/加载消息时，自动检测漏渲染的前端状态栏代码块；
//    先唤醒酒馆助手原生渲染（不改正文、不触发保存），仍未生成真实 iframe 时用内置自适应 iframe 补救。
// 2. 已隐藏楼层绝不自动渲染、绝不摊开大段 HTML 代码：保留正文正常显示，只把未渲染的状态栏代码块折叠为
//    「历史状态栏（已折叠）」+ [渲染] + [原文]：
//    - [渲染]：直接 0 延迟破例原地渲染状态栏（无视酒馆助手渲染深度限制，不触发「显示前端代码块」），
//      最多同时保留 3 个已展开的历史渲染框；
//    - [原文]：直接提取美化正则替换前的原始纯文字（或自动去除 HTML/CSS/JS 标签后的干净文字），免点小铅笔。
import * as scriptModule from '@sillytavern/script';
import * as regexEngine from '@sillytavern/scripts/extensions/regex/engine';
import {
    STATUS_BAR_RENDER_GUARD_AUTO_RECOVER_DELAYS,
    STATUS_BAR_RENDER_GUARD_MAX_NATIVE_RETRIES,
    STATUS_BAR_RENDER_GUARD_MAX_OPEN_HIDDEN_IFRAMES,
    STATUS_BAR_RENDER_GUARD_POST_GENERATION_GRACE_MS,
    STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS,
    STATUS_BAR_RENDER_GUARD_PRE_PROBING_CLASS,
    STATUS_BAR_RENDER_GUARD_RECENT_GENERATION_NO_EMIT_MS,
    STATUS_BAR_RENDER_GUARD_RESIZE_MSG_TYPE,
    STATUS_BAR_RENDER_GUARD_SHELL_CLASS,
    STATUS_BAR_RENDER_GUARD_STATE_KEY,
    STATUS_BAR_RENDER_GUARD_STREAM_ACTIVITY_WINDOW_MS,
    STATUS_BAR_RENDER_GUARD_STYLE_ID,
    STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS,
    STREAMING_REGEX_DEFER_REPLACE_MARKER,
} from './constants.js';
import {
    isManagedTauriTavernChatSurface,
    wakeTavernHelperRenderForMessage,
} from './messageRefreshSafe.js';
import { LOG_PREFIX, extensionState, settings } from './state.js';
import {
    isRenderedGraphicDescriptor,
    normalizeMessageId,
    resolveGenerationLockState,
    shouldAllowNativeRenderEmit,
    shouldSkipMessageForGeneration,
} from './statusBarRenderGuardCore.js';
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
const MIN_IFRAME_HEIGHT_PX = 36;
const MAX_IFRAME_HEIGHT_PX = 2400;

function isAutoRecoverEnabled() {
    return settings.statusBarAutoRecoverEnabled !== false && settings.chatRenderZeroInterferenceEnabled !== true;
}

function isHiddenFoldEnabled() {
    return settings.hiddenFloorFrontendFoldEnabled !== false && settings.chatRenderZeroInterferenceEnabled !== true;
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
        generationActive: false,
        activeGenerationMesId: null,
        lastStreamActivityAt: 0,
        lastGenerationEndedAt: 0,
        recentlyGeneratedMesId: null,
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
            state.generationActive = false;
            state.activeGenerationMesId = null;
            state.lastStreamActivityAt = 0;
            state.lastGenerationEndedAt = 0;
            state.recentlyGeneratedMesId = null;
            pruneDisconnectedIframes(state);
            pruneDisconnectedOpenHiddenShells(state);
            ensureChatMutationObserver(state);
            scheduleGuardScan({ stagedRecovery: isAutoRecoverEnabled(), delay: 220 });
        };

        const handleGenerationStarted = () => {
            state.generationActive = true;
            state.lastStreamActivityAt = Date.now();
            const processor = getActiveStreamingProcessor();
            state.activeGenerationMesId = normalizeMessageId(processor?.messageId);
            clearTimeout(state.scanTimer);
            state.scanTimer = null;
            clearStagedRecoveryTimers();
        };

        const handleStreamTokenReceived = () => {
            state.generationActive = true;
            state.lastStreamActivityAt = Date.now();
            const processor = getActiveStreamingProcessor();
            const activeMesId = normalizeMessageId(processor?.messageId);
            if (activeMesId !== null) {
                state.activeGenerationMesId = activeMesId;
            }
            clearStagedRecoveryTimers();
        };

        const handleGenerationEnded = () => {
            const processor = getActiveStreamingProcessor();
            const latestMesId = getLatestChatMessageId();
            const endedMesId = normalizeMessageId(processor?.messageId)
                ?? normalizeMessageId(state.activeGenerationMesId)
                ?? latestMesId;

            state.generationActive = false;
            state.activeGenerationMesId = null;
            state.lastStreamActivityAt = 0;
            state.lastGenerationEndedAt = Date.now();
            state.recentlyGeneratedMesId = endedMesId;

            // 生成刚结束时让出充足缓冲窗口给酒馆助手与其他前端/图表插件完成原生渲染，避免抢跑与双份
            scheduleGuardScan({
                stagedRecovery: isAutoRecoverEnabled(),
                delay: STATUS_BAR_RENDER_GUARD_POST_GENERATION_GRACE_MS,
            });
        };

        const handleMessageLifecycle = (mesId) => {
            if (state.emittingInternalEvent) {
                return;
            }
            const lock = getGenerationLock(state);
            if (lock.locked) {
                return;
            }
            const normalizedMesId = normalizeMessageId(mesId);
            const now = Date.now();
            const inGrace = state.lastGenerationEndedAt > 0
                && now - state.lastGenerationEndedAt < STATUS_BAR_RENDER_GUARD_POST_GENERATION_GRACE_MS;
            const isRecent = inGrace && (
                normalizedMesId === null
                || normalizedMesId === state.recentlyGeneratedMesId
                || normalizedMesId === getLatestChatMessageId()
            );
            scheduleGuardScan({
                stagedRecovery: isAutoRecoverEnabled(),
                delay: isRecent ? STATUS_BAR_RENDER_GUARD_POST_GENERATION_GRACE_MS : 260,
            });
        };

        register(eventTypes.APP_READY || 'app_ready', handleChatLifecycle);
        register(eventTypes.CHAT_CHANGED || 'chat_id_changed', handleChatLifecycle);
        register(eventTypes.CHAT_LOADED || 'chatLoaded', handleChatLifecycle);
        register(eventTypes.MORE_MESSAGES_LOADED, () => {
            if (getGenerationLock(state).locked) {
                return;
            }
            scheduleGuardScan({ stagedRecovery: isAutoRecoverEnabled(), delay: 240 });
        });
        register(eventTypes.GENERATION_STARTED, handleGenerationStarted);
        register(eventTypes.STREAM_TOKEN_RECEIVED, handleStreamTokenReceived);
        register(eventTypes.CHARACTER_MESSAGE_RENDERED, handleMessageLifecycle);
        register(eventTypes.USER_MESSAGE_RENDERED, handleMessageLifecycle);
        register(eventTypes.MESSAGE_UPDATED, handleMessageLifecycle);
        register(eventTypes.MESSAGE_EDITED, handleMessageLifecycle);
        register(eventTypes.MESSAGE_SWIPED, handleMessageLifecycle);
        register(eventTypes.GENERATION_ENDED, handleGenerationEnded);
        register(eventTypes.GENERATION_STOPPED, handleGenerationEnded);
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
    state.generationActive = false;
    state.activeGenerationMesId = null;
    state.lastStreamActivityAt = 0;
    state.lastGenerationEndedAt = 0;
    state.recentlyGeneratedMesId = null;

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

        // 不再额外 +2px，避免外框高度回流触发无限拉长
        const clamped = Math.max(MIN_IFRAME_HEIGHT_PX, Math.min(MAX_IFRAME_HEIGHT_PX, Math.ceil(rawHeight)));
        const nextHeight = `${clamped}px`;
        if (iframe.style.height !== nextHeight) {
            iframe.style.height = nextHeight;
        }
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
        const generationLocked = getGenerationLock(state).locked;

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

            // 流式生成期间严禁由 .mes_text DOM 变动触发补救扫描，彻底杜绝流式半途介入
            if (generationLocked) {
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
                stagedRecovery: sawUnhiddenChange && isAutoRecoverEnabled() && !generationLocked,
                delay: generationLocked ? 220 : 240,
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
    const generationLock = getGenerationLock(state);
    const latestMesId = getLatestChatMessageId();
    const now = Date.now();
    let remainingUnhiddenUnrendered = 0;

    for (const mesEl of messages) {
        if (!(mesEl instanceof HTMLElement)) {
            continue;
        }

        const mesId = Number(mesEl.getAttribute('mesid'));
        if (!Number.isInteger(mesId) || mesId < 0) {
            continue;
        }

        if (isMessageEditing(mesEl)) {
            restoreUnhiddenFallbackFramesInScope(state, mesEl);
            restoreHiddenFloorShellsInScope(state, mesEl);
            continue;
        }

        const mesText = mesEl.querySelector('.mes_text');
        if (!(mesText instanceof HTMLElement)) {
            continue;
        }

        const hidden = isMessageHidden(mesEl, mesId);

        // 当用户关闭了「未隐藏楼层状态栏自动补救渲染」时，除非该未隐藏楼层曾留有本模块的旧折叠壳/兜底框需要清退，否则 100% 跳过零触碰
        if (
            !hidden
            && !isAutoRecoverEnabled()
            && !mesText.querySelector(`.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS}, .${STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS}`)
        ) {
            continue;
        }

        // 无论是否处于缓冲期，只要宿主或第三方插件已经产出真实渲染结果，就立即清理旧兜底节点，杜绝双份
        reconcileHostRenderedBlocks(state, mesText);

        if (shouldSkipMessageForGeneration({
            mesId,
            latestMesId,
            generationLock,
            now,
            lastGenerationEndedAt: state.lastGenerationEndedAt,
            recentlyGeneratedMesId: state.recentlyGeneratedMesId,
            postGenerationGraceMs: STATUS_BAR_RENDER_GUARD_POST_GENERATION_GRACE_MS,
        })) {
            continue;
        }

        if (hidden) {
            restoreUnhiddenFallbackFramesInScope(state, mesText);

            if (isHiddenFoldEnabled()) {
                foldHiddenFloorFrontendBlocks(state, mesEl, mesText, mesId);
            } else {
                restoreHiddenFloorShellsInScope(state, mesText);
            }
        } else {
            restoreHiddenFloorShellsInScope(state, mesText);

            // 只要全局正在流式生成，未隐藏楼层不做自动补救（避免广播事件或误补影响正在生成的会话）
            if (isAutoRecoverEnabled() && !generationLock.locked) {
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

function getStContext() {
    try {
        return globalThis.SillyTavern?.getContext?.() || null;
    } catch {
        return null;
    }
}

function getActiveStreamingProcessor() {
    return scriptModule.streamingProcessor || getStContext()?.streamingProcessor || null;
}

function getLatestChatMessageId() {
    const chatList = Array.isArray(scriptModule.chat) ? scriptModule.chat : getStContext()?.chat;
    if (Array.isArray(chatList) && chatList.length > 0) {
        return chatList.length - 1;
    }
    return null;
}

function getGenerationLock(state) {
    let hostIsGenerating = false;
    try {
        if (typeof scriptModule.isGenerating === 'function') {
            hostIsGenerating = Boolean(scriptModule.isGenerating());
        } else {
            const ctx = getStContext();
            if (typeof ctx?.isGenerating === 'function') {
                hostIsGenerating = Boolean(ctx.isGenerating());
            }
        }
    } catch {
        hostIsGenerating = false;
    }

    const isSendPress = Boolean(scriptModule.is_send_press || getStContext()?.is_send_press);

    return resolveGenerationLockState({
        stateGenerationActive: Boolean(state?.generationActive),
        hostIsGenerating,
        isSendPress,
        processor: getActiveStreamingProcessor(),
        trackedMessageId: state?.activeGenerationMesId ?? null,
        now: Date.now(),
        lastStreamActivityAt: Number(state?.lastStreamActivityAt || 0),
        streamActivityWindowMs: STATUS_BAR_RENDER_GUARD_STREAM_ACTIVITY_WINDOW_MS,
    });
}

function isMessageEditing(mesEl) {
    return Boolean(mesEl.querySelector('#curEditTextarea, .edit_textarea'));
}

function isMessageHidden(mesEl, mesId) {
    if (mesEl.getAttribute('is_system') === 'true') {
        return true;
    }

    const chatList = Array.isArray(scriptModule.chat) ? scriptModule.chat : [];
    return Boolean(chatList[mesId]?.is_system === true);
}

function isNonIconRenderedSvg(svgEl) {
    if (!(svgEl instanceof Element) || svgEl.tagName.toLowerCase() !== 'svg') {
        return false;
    }
    if (svgEl.classList.contains('svg-inline--fa') || svgEl.closest('button, .menu_button, .mes_button')) {
        return false;
    }
    const widthAttr = Number.parseFloat(svgEl.getAttribute('width') || '0');
    const heightAttr = Number.parseFloat(svgEl.getAttribute('height') || '0');
    if ((Number.isFinite(widthAttr) && widthAttr >= 36) || (Number.isFinite(heightAttr) && heightAttr >= 36)) {
        return true;
    }
    const rect = svgEl.getBoundingClientRect?.();
    if (rect && (rect.width >= 36 || rect.height >= 36)) {
        return true;
    }
    if (svgEl.hasAttribute('viewBox') && svgEl.querySelector('path, rect, circle, ellipse, polygon, polyline, g, foreignObject, text')) {
        return true;
    }
    return false;
}

function hasOpenShadowRootDeep(el) {
    if (!(el instanceof HTMLElement)) {
        return false;
    }
    if (el.shadowRoot) {
        return true;
    }
    let checked = 0;
    for (const child of el.querySelectorAll('*')) {
        if (child instanceof HTMLElement && child.shadowRoot) {
            return true;
        }
        checked += 1;
        if (checked >= 24) {
            break;
        }
    }
    return false;
}

// 识别酒馆助手原生 iframe 以及第三方前端/图表/图片渲染插件的真实渲染产物；
// 酒馆助手的「显示前端代码块」折叠按钮仍严格不算已渲染！
function isHostRenderedElement(el) {
    if (!(el instanceof Element)) {
        return false;
    }

    if (
        el.classList.contains(STATUS_BAR_RENDER_GUARD_SHELL_CLASS)
        || el.classList.contains(STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS)
        || isHostCollapseCodeButton(el)
    ) {
        return false;
    }

    if (el.tagName.toLowerCase() === 'svg') {
        return isNonIconRenderedSvg(el);
    }

    if (el.tagName === 'IFRAME') {
        return !el.classList.contains('bbt-sbrg-iframe');
    }

    const hasNonGuardIframe = Boolean(el.querySelector('iframe:not(.bbt-sbrg-iframe)'));
    if (hasNonGuardIframe) {
        return true;
    }

    const hasCanvas = el.tagName === 'CANVAS' || Boolean(el.querySelector('canvas'));
    const hasRenderedSvg = Array.from(el.querySelectorAll('svg')).some(isNonIconRenderedSvg);
    const hasShadowRoot = hasOpenShadowRootDeep(el);
    const hasRenderedDataAttr = el.getAttribute('data-rendered') === 'true'
        || el.hasAttribute('data-th-rendered')
        || el.hasAttribute('data-bbt-rendered')
        || (el.classList.contains('mermaid') && !el.querySelector('code'));

    const candidateImgs = el.tagName === 'IMG' ? [el] : Array.from(el.querySelectorAll('img[src]'));
    let hasNonEmojiImg = false;
    let isDataOrBlobImg = false;
    let imgSrc = '';
    for (const img of candidateImgs) {
        const src = String(img.getAttribute('src') || '').trim();
        if (!src) {
            continue;
        }
        const imgClass = String(img.getAttribute('class') || '').toLowerCase();
        if (imgClass.includes('emoji') || imgClass.includes('avatar') || img.closest('.avatar')) {
            continue;
        }
        hasNonEmojiImg = true;
        imgSrc = src;
        if (/^(?:data:image\/|blob:)/i.test(src)) {
            isDataOrBlobImg = true;
        }
        break;
    }

    const classText = `${el.getAttribute('class') || ''} ${el.id || ''}`.toLowerCase();
    const hasRendererClassHint = /(?:render|mermaid|chart|echarts|diagram|svg|card|status|widget|preview|th-)/i.test(classText);

    return isRenderedGraphicDescriptor({
        tagName: el.tagName,
        classNames: el.getAttribute('class') || '',
        src: imgSrc,
        hasShadowRoot,
        hasNonGuardIframe,
        hasCanvas,
        hasRenderedSvg,
        hasRenderedDataAttr,
        hasNonEmojiImg,
        isInsideParagraph: el.tagName === 'P',
        isDataOrBlobImg,
        hasRendererClassHint,
    });
}

// 识别酒馆助手为超深楼层生成的「显示前端代码块」折叠按钮（未真正渲染状态栏）
function isHostCollapseCodeButton(el) {
    if (!(el instanceof HTMLElement)) {
        return false;
    }

    if (
        el.classList.contains(STATUS_BAR_RENDER_GUARD_SHELL_CLASS)
        || el.classList.contains(STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS)
    ) {
        return false;
    }

    if (
        el.classList.contains('TH-collapse-code-block-button')
        || (el.classList.contains('TH-collapse-code-block') && el.tagName === 'BUTTON')
    ) {
        return true;
    }

    if (el.tagName === 'BUTTON' || el.classList.contains('menu_button')) {
        const text = String(el.textContent || '').trim();
        if (text === '显示前端代码块' || text === '隐藏前端代码块') {
            return true;
        }
    }

    return false;
}

function findHostCollapseButtonsNearPre(pre) {
    if (!(pre instanceof HTMLElement) || !pre.isConnected) {
        return [];
    }

    const found = [];
    const seen = new Set();

    const collectFromNode = (node) => {
        if (!(node instanceof HTMLElement) || node.contains(pre) || seen.has(node)) {
            return;
        }
        if (isHostCollapseCodeButton(node)) {
            seen.add(node);
            found.push(node);
            return;
        }
        if (node.classList.contains('TH-collapse-code-block') && !node.querySelector('iframe:not(.bbt-sbrg-iframe)')) {
            seen.add(node);
            found.push(node);
        }
    };

    const scanSide = (startNode, direction) => {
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
                if (node.tagName === 'PRE') {
                    break;
                }
                collectFromNode(node);
                steps += 1;
            }
            node = direction === 'next' ? node.nextElementSibling : node.previousElementSibling;
        }
    };

    scanSide(pre.previousElementSibling, 'prev');
    scanSide(pre.nextElementSibling, 'next');

    // 如果 pre 被包在酒馆助手的折叠容器里，查找容器内独立按钮（绝不隐藏包含 pre 的父容器）
    const parent = pre.parentElement;
    if (parent instanceof HTMLElement && parent.classList.contains('TH-collapse-code-block')) {
        for (const child of parent.children) {
            if (child !== pre) {
                collectFromNode(child);
            }
        }
    }

    return found;
}

function hideHostCollapseButtonsForPre(pre, targetHolder) {
    const buttons = findHostCollapseButtonsNearPre(pre);
    if (!buttons.length) {
        return;
    }

    if (!Array.isArray(targetHolder._bbtHiddenHostCollapseBtns)) {
        targetHolder._bbtHiddenHostCollapseBtns = [];
    }

    for (const btn of buttons) {
        btn.classList.add('bbt-sbrg-host-hidden');
        if (!targetHolder._bbtHiddenHostCollapseBtns.includes(btn)) {
            targetHolder._bbtHiddenHostCollapseBtns.push(btn);
        }
    }
}

function restoreHiddenHostCollapseButtons(targetHolder) {
    const buttons = targetHolder?._bbtHiddenHostCollapseBtns;
    if (!Array.isArray(buttons)) {
        return;
    }

    for (const btn of buttons) {
        if (btn instanceof HTMLElement) {
            btn.classList.remove('bbt-sbrg-host-hidden');
        }
    }
    targetHolder._bbtHiddenHostCollapseBtns = [];
}

function hasHostRenderedSibling(pre) {
    if (!(pre instanceof HTMLElement) || !pre.isConnected) {
        return false;
    }

    const hostRenderAncestor = pre.closest('.TH-render, [id^="TH-message--"]');
    if (hostRenderAncestor instanceof HTMLElement && isHostRenderedElement(hostRenderAncestor)) {
        return true;
    }

    const checkNeighbor = (startNode, direction, maxSteps = 3) => {
        let node = startNode;
        let steps = 0;
        while (node && steps < maxSteps) {
            if (node instanceof Element) {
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

    if (checkNeighbor(pre.nextElementSibling, 'next') || checkNeighbor(pre.previousElementSibling, 'prev')) {
        return true;
    }

    // 兼容部分插件把 <pre> 包在独立容器里、把渲染结果插在该容器前后紧邻位置的结构
    const parent = pre.parentElement;
    if (
        parent instanceof HTMLElement
        && !parent.classList.contains('mes_text')
        && !parent.classList.contains('mes_block')
        && !parent.classList.contains('mes')
    ) {
        if (checkNeighbor(parent.nextElementSibling, 'next', 1) || checkNeighbor(parent.previousElementSibling, 'prev', 1)) {
            return true;
        }
    }

    return false;
}

function isPreHiddenByNonCollapseHost(pre) {
    if (
        pre.classList.contains(STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS)
        || pre.classList.contains(STATUS_BAR_RENDER_GUARD_PRE_PROBING_CLASS)
    ) {
        return false;
    }

    // 若 pre 是被酒馆助手的「显示前端代码块」按钮收起的（且无真实渲染产物），仍视为未渲染代码块，应由本模块接管
    if (findHostCollapseButtonsNearPre(pre).length > 0) {
        return false;
    }

    if (
        pre.classList.contains('hidden')
        || pre.classList.contains('rendered')
        || pre.hidden
        || pre.dataset.rendered === 'true'
        || pre.hasAttribute('data-rendered')
    ) {
        return true;
    }

    if (pre.style.display === 'none' || pre.style.visibility === 'hidden') {
        return true;
    }

    try {
        const computed = getComputedStyle(pre);
        return computed.display === 'none' || computed.visibility === 'hidden';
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

    if (/<svg[\s>]/i.test(raw) && /<\/svg>/i.test(raw)) {
        return true;
    }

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
        if (isPreHiddenByNonCollapseHost(pre)) {
            continue;
        }
        if (!isFrontendStatusBarPre(pre)) {
            continue;
        }
        result.push(pre);
    }

    return result;
}

function hasAnyHostRenderedInElement(root) {
    if (!(root instanceof HTMLElement)) {
        return false;
    }

    // 严禁把裸 .TH-render（如折叠代码块的壳，内部并无 iframe）误判为宿主已渲染
    if (root.querySelector('iframe:not(.bbt-sbrg-iframe), [id^="TH-message--"], canvas')) {
        return true;
    }

    const svgs = root.querySelectorAll('svg');
    for (const svg of svgs) {
        if (!svg.closest(`.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS}, .${STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS}`) && isNonIconRenderedSvg(svg)) {
            return true;
        }
    }

    return false;
}

function findFallbackWrapperForPre(state, pre) {
    const tracked = state.unhiddenFrameByPre.get(pre);
    if (tracked instanceof HTMLElement && tracked.isConnected) {
        return tracked;
    }

    const next = pre.nextElementSibling;
    if (next instanceof HTMLElement && next.classList.contains(STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS)) {
        return next;
    }

    return null;
}

function reconcileHostRenderedBlocks(state, mesText) {
    const isHistPreview = mesText.dataset?.bbtGspHistText === 'true';

    // 若用户已关闭未隐藏楼层自动补救，立刻清掉普通楼层中任何残留的内置兜底框
    if (!isHistPreview && !isAutoRecoverEnabled()) {
        restoreUnhiddenFallbackFramesInScope(state, mesText);
    }

    const pres = mesText.querySelectorAll('pre');
    for (const pre of pres) {
        if (!(pre instanceof HTMLElement)) {
            continue;
        }

        if (!hasHostRenderedSibling(pre)) {
            continue;
        }

        const fallbackWrapper = findFallbackWrapperForPre(state, pre);
        if (fallbackWrapper) {
            state.unhiddenFrameByPre.set(pre, fallbackWrapper);
            removeUnhiddenFallbackFrame(state, pre);
        }

        if (state.shellByPre.get(pre)) {
            removeHiddenFloorShell(state, pre);
        }
    }

    // 兜底巡检所有 .bbt-sbrg-unhidden-frame，彻底清除未登记或 <pre> 已被宿主替换移除的孤儿兜底框
    const wrappers = mesText.querySelectorAll(`.${STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS}`);
    if (wrappers.length > 0) {
        const scopeHasHostRender = hasAnyHostRenderedInElement(mesText);
        for (const wrapper of wrappers) {
            const prev = wrapper.previousElementSibling;
            const prevIsPre = prev instanceof HTMLElement && prev.tagName === 'PRE';
            if (prevIsPre) {
                if (hasHostRenderedSibling(prev)) {
                    state.unhiddenFrameByPre.set(prev, wrapper);
                    removeUnhiddenFallbackFrame(state, prev);
                }
            } else if (scopeHasHostRender) {
                restoreHiddenHostCollapseButtons(wrapper);
                cleanupIframesInside(state, wrapper);
                wrapper.remove();
            }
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

    // 优先走酒馆助手私有渲染事件与 TauriTavern 托管 ChatSurface 局部补渲，
    // 绝不广播 CHARACTER_MESSAGE_RENDERED 惊动普通状态栏脚本（避免双份挂载）。
    if (globalThis.TavernHelper || isManagedTauriTavernChatSurface()) {
        state.emittingInternalEvent = true;
        try {
            void wakeTavernHelperRenderForMessage(mesId, {
                emitUpdated: false,
                emitThRender: true,
                allowManagedRedisplay: true,
            });
            return true;
        } catch (error) {
            console.debug(`${LOG_PREFIX} statusBarRenderGuard TavernHelper wake failed`, error);
            return false;
        } finally {
            state.emittingInternalEvent = false;
        }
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
    const blockScope = mesEl.querySelector('.mes_block') || mesEl;
    const blockAlreadyHasHostRender = hasAnyHostRenderedInElement(blockScope);

    if (shouldAllowNativeRenderEmit({
        mesId,
        now,
        recentlyGeneratedMesId: state.recentlyGeneratedMesId,
        lastGenerationEndedAt: state.lastGenerationEndedAt,
        recentGenerationNoEmitMs: STATUS_BAR_RENDER_GUARD_RECENT_GENERATION_NO_EMIT_MS,
        attempts: record.attempts,
        maxNativeRetries: STATUS_BAR_RENDER_GUARD_MAX_NATIVE_RETRIES,
        lastAttemptAt: record.lastAt,
        minRetryIntervalMs: 600,
        blockAlreadyHasHostRender,
    })) {
        record.attempts += 1;
        record.lastAt = now;
        state.retryMap.set(retryKey, record);
        emitNativeRenderForMessage(state, mesId);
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
        hideHostCollapseButtonsForPre(pre, existing);
        return;
    }

    const rawHtml = extractPreCodeText(pre);
    const wrapper = document.createElement('div');
    wrapper.className = STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS;
    wrapper.addEventListener('click', event => event.stopPropagation());

    const iframe = createSandboxedStatusIframe(state, rawHtml);
    wrapper.append(iframe);

    hideHostCollapseButtonsForPre(pre, wrapper);
    pre.classList.add(STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS);
    pre.insertAdjacentElement('afterend', wrapper);
    state.unhiddenFrameByPre.set(pre, wrapper);
}

function removeUnhiddenFallbackFrame(state, pre) {
    const wrapper = state.unhiddenFrameByPre.get(pre);
    if (wrapper instanceof HTMLElement) {
        restoreHiddenHostCollapseButtons(wrapper);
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
            restoreHiddenHostCollapseButtons(wrapper);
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
 * Part B: 历史已隐藏楼层 — 折叠为操作条 + 0 延迟破例按需渲染 + 原文查看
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
            hideHostCollapseButtonsForPre(pre, existingShell);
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

    hideHostCollapseButtonsForPre(pre, shell);
    pre.classList.add(STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS);
    pre.insertAdjacentElement('afterend', shell);
    state.shellByPre.set(pre, shell);

    renderHiddenShellUI(state, shell, 'collapsed');
}

function renderHiddenShellUI(state, shell, mode) {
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

    const makeBtn = (text, primary, handler) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = primary ? 'bbt-sbrg-btn bbt-sbrg-btn-primary' : 'bbt-sbrg-btn';
        btn.textContent = text;
        btn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            handler();
        });
        return btn;
    };

    if (mode === 'collapsed') {
        actions.append(
            makeBtn('渲染', true, () => expandHiddenShellRendered(state, shell)),
            makeBtn('原文', false, () => expandHiddenShellRaw(state, shell)),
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
    const body = shell._bbtBody;
    if (body instanceof HTMLElement) {
        cleanupIframesInside(state, body);
        body.textContent = '';
    }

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

// 历史已隐藏楼层点击「渲染」时，直接 0 延迟使用内置渲染框破例渲染，
// 不唤醒酒馆助手（彻底避免弹出「显示前端代码块」按钮）
function expandHiddenShellRendered(state, shell) {
    const pre = shell._bbtPre;
    if (!(pre instanceof HTMLElement) || !pre.isConnected) {
        return;
    }

    clearHiddenShellContent(state, shell);
    enforceMaxOpenHiddenRenderedShells(state, shell);
    hideHostCollapseButtonsForPre(pre, shell);

    const body = shell._bbtBody;
    if (!(body instanceof HTMLElement)) {
        return;
    }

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
        restoreHiddenHostCollapseButtons(shell);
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
            restoreHiddenHostCollapseButtons(shell);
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
 * 内置自适应沙箱 iframe（防高度回环增长，仅测真实内容高度）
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

function buildMirroredIconStylesheetLinks(rawHtml) {
    if (/font-?awesome/i.test(String(rawHtml || ''))) {
        return '';
    }
    try {
        const links = [];
        const seen = new Set();
        document.querySelectorAll('link[rel="stylesheet"][href]').forEach((linkEl) => {
            const href = linkEl.href || linkEl.getAttribute('href') || '';
            if (!href || seen.has(href)) {
                return;
            }
            if (/font-?awesome|all\.min\.css/i.test(href)) {
                seen.add(href);
                const safeHref = href.replace(/"/g, '&quot;');
                links.push(`<link rel="stylesheet" href="${safeHref}">`);
            }
        });
        return links.join('\n');
    } catch {
        return '';
    }
}

function buildIframeSrcdoc(rawHtml, frameId, { mesId = null, enableSwipeBridge = false, swipeMsgType = '' } = {}) {
    const safeFrameId = JSON.stringify(frameId);
    const safeMsgType = JSON.stringify(STATUS_BAR_RENDER_GUARD_RESIZE_MSG_TYPE);
    const safeMesId = Number.isInteger(mesId) ? mesId : -1;
    const safeSwipeMsgType = JSON.stringify(swipeMsgType || '');
    const mirroredVars = buildMirroredThemeCssVars();
    const mirroredIconLinks = buildMirroredIconStylesheetLinks(rawHtml);

    const parentBridgeScript = `
<script data-bbt-sbrg-bridge>
(function () {
    try {
        var p = window.parent;
        if (!p || p === window) return;
        var keys = [
            'TavernHelper',
            'SillyTavern',
            'Mvu',
            'EjsTemplate',
            'YAML',
            'jsyaml',
            'toastr',
            '_',
            'getChatMessages',
            'getVariables',
            'getAllVariables',
            'insertOrAssignVariables',
            'replaceVariables',
            'triggerSlash',
            'eventOn',
            'eventOnce',
            'eventEmit',
            'eventRemoveListener',
            'substitudeMacros',
            'substituteMacros',
        ];
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            if (typeof window[k] === 'undefined' && typeof p[k] !== 'undefined') {
                window[k] = p[k];
            }
        }
        if (${safeMesId} >= 0 && typeof window.getCurrentMessageId === 'undefined') {
            window.getCurrentMessageId = function () { return ${safeMesId}; };
        }
    } catch (e) {}
})();
</script>`;

    const baseHeadInjection = `
<meta name="viewport" content="width=device-width, initial-scale=1.0">${mirroredIconLinks ? `\n${mirroredIconLinks}` : ''}${parentBridgeScript}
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

    // 放在卡片自定义样式之后，彻底阻止 html/body 的 height:100% 或 min-height:100vh 引发回环撑高
    const heightFixStyle = `
<style data-bbt-sbrg-height-fix>
html, body {
    height: auto !important;
    min-height: 0 !important;
    max-height: none !important;
    overflow-x: hidden;
}
</style>`;

    const resizeScript = `
<script data-bbt-sbrg-resize>
(function () {
    var frameId = ${safeFrameId};
    var msgType = ${safeMsgType};
    var lastHeight = 0;
    var lastWidth = window.innerWidth || 0;
    var monotonicGrowCount = 0;
    var userActivityUntil = Date.now() + 1500;
    var rafPending = false;

    function markUserActivity() {
        userActivityUntil = Date.now() + 1500;
        monotonicGrowCount = 0;
    }

    function measureContentHeight() {
        var body = document.body;
        if (!body) return 0;

        var cs = window.getComputedStyle ? window.getComputedStyle(body) : null;
        var padBottom = cs ? (parseFloat(cs.paddingBottom) || 0) : 0;
        var bodyRect = body.getBoundingClientRect ? body.getBoundingClientRect() : null;
        var bodyTop = bodyRect ? bodyRect.top : 0;
        var maxBottom = 0;
        var children = body.children;

        for (var i = 0; i < children.length; i++) {
            var el = children[i];
            var tag = el.tagName;
            if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'META' || tag === 'TITLE') {
                continue;
            }
            var elStyle = window.getComputedStyle ? window.getComputedStyle(el) : null;
            if (elStyle && (elStyle.display === 'none' || elStyle.position === 'fixed')) {
                continue;
            }
            var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
            if (!rect || (rect.height <= 0 && rect.width <= 0)) {
                continue;
            }
            var mb = elStyle ? (parseFloat(elStyle.marginBottom) || 0) : 0;
            var bottom = (rect.bottom - bodyTop) + mb;
            if (bottom > maxBottom) {
                maxBottom = bottom;
            }
        }

        if (maxBottom > 0) {
            return Math.ceil(maxBottom + padBottom);
        }

        var fallbackH = bodyRect ? bodyRect.height : (body.offsetHeight || 0);
        return Math.ceil(fallbackH || 0);
    }

    function reportHeight() {
        rafPending = false;
        var h = measureContentHeight();
        if (!h || h <= 0) return;
        if (Math.abs(h - lastHeight) < 2) return;

        // 防无限拉高熔断：无用户交互时连续向上撑高超过 4 次立即锁定
        if (lastHeight > 0 && h > lastHeight) {
            if (Date.now() > userActivityUntil) {
                monotonicGrowCount += 1;
                if (monotonicGrowCount > 4) {
                    return;
                }
            }
        } else if (h < lastHeight) {
            monotonicGrowCount = 0;
        }

        lastHeight = h;
        try {
            window.parent.postMessage({ type: msgType, frameId: frameId, height: h }, '*');
        } catch (e) {}
    }

    function scheduleMeasure() {
        if (rafPending) return;
        rafPending = true;
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(reportHeight);
        } else {
            setTimeout(reportHeight, 16);
        }
    }

    // 仅观察 body（绝不观察 documentElement），防止 iframe 外框改高造成循环触发
    if (typeof ResizeObserver === 'function' && document.body) {
        try {
            var ro = new ResizeObserver(function () {
                scheduleMeasure();
            });
            ro.observe(document.body);
        } catch (e) {}
    }

    if (typeof MutationObserver === 'function' && document.body) {
        try {
            var mo = new MutationObserver(function () {
                scheduleMeasure();
            });
            mo.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['class', 'style', 'open', 'hidden'],
            });
        } catch (e) {}
    }

    window.addEventListener('load', function () {
        markUserActivity();
        scheduleMeasure();
    });

    // 仅横向宽度变化时重测，忽略单纯由父级设置 iframe 高度引起的垂直 resize
    window.addEventListener('resize', function () {
        var nextWidth = window.innerWidth || 0;
        if (Math.abs(nextWidth - lastWidth) >= 2) {
            lastWidth = nextWidth;
            markUserActivity();
            scheduleMeasure();
        }
    });

    ['click', 'pointerdown', 'change', 'input', 'toggle'].forEach(function (evtName) {
        document.addEventListener(evtName, function () {
            markUserActivity();
            setTimeout(scheduleMeasure, 30);
            setTimeout(scheduleMeasure, 240);
        }, true);
    });

    scheduleMeasure();
    setTimeout(scheduleMeasure, 80);
    setTimeout(scheduleMeasure, 320);

    if (${enableSwipeBridge ? 'true' : 'false'} && ${safeSwipeMsgType}) {
        var sx = 0, sy = 0, st = 0, tracking = false;
        function hasHorizontalScrollableAncestor(node) {
            var cur = node;
            while (cur && cur !== document.body && cur !== document.documentElement) {
                if (cur.nodeType === 1) {
                    var tag = cur.tagName;
                    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return true;
                    if (cur.scrollWidth > cur.clientWidth + 4) {
                        var ox = window.getComputedStyle ? window.getComputedStyle(cur).overflowX : '';
                        if (ox === 'auto' || ox === 'scroll') return true;
                    }
                }
                cur = cur.parentNode;
            }
            return false;
        }
        document.addEventListener('touchstart', function (ev) {
            if (!ev.touches || ev.touches.length !== 1 || hasHorizontalScrollableAncestor(ev.target)) {
                tracking = false;
                return;
            }
            sx = ev.touches[0].clientX;
            sy = ev.touches[0].clientY;
            st = Date.now();
            tracking = true;
        }, { passive: true });
        document.addEventListener('touchend', function (ev) {
            if (!tracking || !ev.changedTouches || ev.changedTouches.length === 0) return;
            tracking = false;
            var dx = ev.changedTouches[0].clientX - sx;
            var dy = ev.changedTouches[0].clientY - sy;
            var dt = Date.now() - st;
            if (dt <= 900 && Math.abs(dx) >= 50 && Math.abs(dx) >= Math.abs(dy) * 1.45) {
                try {
                    window.parent.postMessage({ type: ${safeSwipeMsgType}, frameId: frameId, delta: dx > 0 ? -1 : 1 }, '*');
                } catch (e) {}
            }
        }, { passive: true });
        document.addEventListener('touchcancel', function () { tracking = false; }, { passive: true });
    }
})();
</script>`;

    const tailInjection = `${heightFixStyle}${resizeScript}`;
    const trimmed = String(rawHtml || '').trim();
    const hasDocTag = /<!doctype\s+html\b|<html[\s>]/i.test(trimmed);

    if (!hasDocTag) {
        return `<!DOCTYPE html><html><head><meta charset="utf-8">${baseHeadInjection}</head><body>${trimmed}${tailInjection}</body></html>`;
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
        docHtml = docHtml.replace(/<\/body>/i, `${tailInjection}</body>`);
    } else if (/<\/html>/i.test(docHtml)) {
        docHtml = docHtml.replace(/<\/html>/i, `${tailInjection}</html>`);
    } else {
        docHtml = `${docHtml}${tailInjection}`;
    }

    return docHtml;
}

function createSandboxedStatusIframe(state, rawHtml, options = {}) {
    state.frameSeq += 1;
    const frameId = `bbt_sbrg_${state.frameSeq}_${Math.random().toString(36).slice(2, 8)}`;

    const iframe = document.createElement('iframe');
    iframe.className = 'bbt-sbrg-iframe';
    iframe.dataset.bbtSbrgFrameId = frameId;
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    iframe.setAttribute('loading', 'eager');
    iframe.style.height = '80px';
    iframe.srcdoc = buildIframeSrcdoc(rawHtml, frameId, options);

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

/**
 * 供「生成期间翻页」等外部预览容器复用：立即将容器内全部前端 HTML/状态栏代码块渲染为真实自适应 iframe，
 * 并自动确保样式与高度同步消息监听已安装（不改动任何酒馆底层消息数据）。
 */
function renderFrontendBlocksInContainer(container, { mesId = null, enableSwipeBridge = false, swipeMsgType = '' } = {}) {
    if (!(container instanceof HTMLElement)) {
        return 0;
    }
    const state = getGuardState();
    if (!document.getElementById(STATUS_BAR_RENDER_GUARD_STYLE_ID)) {
        injectGuardStyle();
    }
    ensureWindowMessageListener(state);

    const pres = findUnrenderedFrontendPres(container);
    let renderedCount = 0;
    for (const pre of pres) {
        if (findFallbackWrapperForPre(state, pre)) {
            continue;
        }
        const rawHtml = extractPreCodeText(pre);
        const wrapper = document.createElement('div');
        wrapper.className = STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS;
        wrapper.addEventListener('click', event => event.stopPropagation());

        const iframe = createSandboxedStatusIframe(state, rawHtml, {
            mesId,
            enableSwipeBridge,
            swipeMsgType,
        });
        wrapper.append(iframe);

        hideHostCollapseButtonsForPre(pre, wrapper);
        pre.classList.add(STATUS_BAR_RENDER_GUARD_PRE_HIDDEN_CLASS);
        pre.insertAdjacentElement('afterend', wrapper);
        state.unhiddenFrameByPre.set(pre, wrapper);
        renderedCount += 1;
    }
    return renderedCount;
}

function cleanupFrontendBlocksInContainer(container) {
    if (!(container instanceof HTMLElement)) {
        return;
    }
    const state = getGuardState();
    cleanupIframesInside(state, container);
}

export {
    applyStatusBarRenderGuard,
    cleanupFrontendBlocksInContainer,
    renderFrontendBlocksInContainer,
};
