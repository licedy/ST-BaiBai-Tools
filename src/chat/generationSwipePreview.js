// 生成期间翻看历史 Swipe（生成翻页）模块 — 前台优先原生 DOM 架构
// 架构原则：
// 1. 前台永远属于用户正在看的页面：翻看历史 Swipe 时，将后台流式节点暂存到离屏隐身代理容器，
//    让历史页直接使用楼层真实的原生 .mes_text 与 .mes_reasoning_details，并绕过流式正则跳过开关，
//    使主题 CSS、角色卡样式、状态栏正则、前端卡片与思维链渲染与“未在生成时正常查看”完全一致。
// 2. 后台生成零干扰：底层 chat[mesId].swipe_id / mes / swipes 在生成期间绝不篡改；
//    通过轻量代理拦截 streamingProcessor 的 DOM 写入，使其静默写入离屏后台节点，绝不覆写前台正在阅读的历史页。
// 3. 原生翻页手势：支持在生成中楼层（含前端 iframe 上方）直接左/右滑、键盘方向键、原生箭头及状态条翻页，
//    同时不影响聊天中其他任何楼层。

import * as scriptModule from '@sillytavern/script';
import {
    GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS,
    GENERATION_SWIPE_PREVIEW_BAR_CLASS,
    GENERATION_SWIPE_PREVIEW_STATE_KEY,
    GENERATION_SWIPE_PREVIEW_STYLE_ID,
} from './constants.js';
import {
    applyCommittedSwipeToMessage,
    evaluateHorizontalSwipeGesture,
    extractHistoricalSwipeData,
    isSupportedSwipePreviewGenerationType,
    resolveSwipeGenerationSnapshot,
    stepSwipePreviewIndex,
} from './generationSwipePreviewCore.js';
import {
    getExternalMesBlockNodes,
    isLikelyExternalStatusBarNode,
    safeRefreshMessageDisplay,
    schedulePostRefreshReconcile,
} from './messageRefreshSafe.js';
import { refreshModelPresetSlipForMessage } from './modelPresetSlip.js';
import {
    cleanupFrontendBlocksInContainer,
    renderFrontendBlocksInContainer,
} from './statusBarRenderGuard.js';
import { runWithoutStreamingRegexDefer } from './streamingRegexDefer.js';
import { extensionState, LOG_PREFIX, settings } from './state.js';

const GENERATION_SWIPE_IFRAME_SWIPE_MSG_TYPE = 'bai_bai_toolkit_gsp_iframe_swipe';
const BG_SINK_ID = 'bbt-gsp-bg-sink';
const STREAMING_PROCESSOR_SHIELD_FLAG = '__baiBaiToolkitGenerationSwipeShieldPatched';
const STREAMING_PROCESSOR_SHIELD_ORIG_KEY = '__baiBaiToolkitGenerationSwipeShieldOriginals';
const IFRAME_TOUCH_BRIDGED_FLAG = '__bbtGspTouchBridged';

function isGenerationSwipePreviewActive() {
    return settings.generationSwipePreviewEnabled !== false && settings.chatRenderZeroInterferenceEnabled !== true;
}

function getPreviewState() {
    return extensionState[GENERATION_SWIPE_PREVIEW_STATE_KEY] ??= {
        installed: false,
        session: null,
        clickCaptureHandler: null,
        touchStartHandler: null,
        touchEndHandler: null,
        touchCancelHandler: null,
        swipedEventCaptureHandler: null,
        keydownCaptureHandler: null,
        iframeSwipeMessageHandler: null,
        touchGesture: null,
        eventHandlers: [],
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

function getActiveStreamingProcessor() {
    return scriptModule.streamingProcessor || getStContext()?.streamingProcessor || null;
}

function escapeHtmlBasic(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatSwipeTextToHtml(text, message, mesId) {
    const raw = String(text ?? '');
    if (!raw) {
        return '<p style="opacity:0.65;font-style:italic;">（该页暂无内容）</p>';
    }

    const formatter = typeof scriptModule.messageFormatting === 'function'
        ? scriptModule.messageFormatting
        : getStContext()?.messageFormatting;

    if (typeof formatter === 'function') {
        try {
            // 关键：绕过「流式生成跳过美化正则」，确保历史页完整执行全部状态栏与显示正则
            const html = runWithoutStreamingRegexDefer(() => formatter(
                raw,
                message?.name ?? '',
                Boolean(message?.is_system),
                Boolean(message?.is_user),
                mesId,
            ));
            if (typeof html === 'string') {
                return html;
            }
        } catch (error) {
            console.debug(`${LOG_PREFIX} generation swipe preview messageFormatting failed`, error);
        }
    }

    return escapeHtmlBasic(raw).replace(/\r\n|\r|\n/g, '<br>');
}

function formatReasoningToHtml(reasoningText) {
    const raw = String(reasoningText ?? '').trim();
    if (!raw) {
        return '';
    }
    return escapeHtmlBasic(raw).replace(/\r\n|\r|\n/g, '<br>');
}

function ensureBgSink() {
    let sink = document.getElementById(BG_SINK_ID);
    if (!(sink instanceof HTMLElement)) {
        sink = document.createElement('div');
        sink.id = BG_SINK_ID;
        sink.setAttribute('aria-hidden', 'true');
        sink.style.display = 'none';
        document.body.appendChild(sink);
    }
    return sink;
}

function ensureGenerationSwipePreviewStyle(enabled) {
    const existing = document.getElementById(GENERATION_SWIPE_PREVIEW_STYLE_ID);
    if (!enabled) {
        existing?.remove();
        return;
    }
    if (existing) {
        return;
    }

    const style = document.createElement('style');
    style.id = GENERATION_SWIPE_PREVIEW_STYLE_ID;
    style.textContent = `
#${BG_SINK_ID},
.bbt-gsp-bg-proxy {
    display: none !important;
}

#chat .mes.${GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS} .swipe_left,
#chat .mes.${GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS} .swipe_right {
    opacity: 0.88 !important;
    pointer-events: auto !important;
    visibility: visible !important;
    cursor: pointer !important;
}

#chat .mes.${GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS} .swipe_left.bbt-gsp-arrow-disabled,
#chat .mes.${GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS} .swipe_right.bbt-gsp-arrow-disabled {
    opacity: 0.25 !important;
    cursor: default !important;
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 5px 8px;
    margin: 4px 0 8px 0;
    padding: 4px 9px;
    border-radius: 6px;
    border: 1px solid var(--SmartThemeBorderColor, rgba(128, 128, 145, 0.28));
    background: var(--SmartThemeBlurTintColor, rgba(128, 128, 145, 0.1));
    font-size: 0.82em;
    line-height: 1.35;
    user-select: none;
    box-sizing: border-box;
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} .bbt-gsp-status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1 1 150px;
    color: var(--SmartThemeBodyColor, inherit);
    opacity: 0.9;
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} .bbt-gsp-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--SmartThemeQuoteColor, #e5a93c);
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS}[data-status="generating"] .bbt-gsp-dot {
    animation: bbtGspPulse 1.3s ease-in-out infinite;
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS}[data-status="finished"] .bbt-gsp-dot {
    background: #3fb950;
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS}[data-status="stopped"] .bbt-gsp-dot {
    background: #9ca3af;
}

@keyframes bbtGspPulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.35; transform: scale(0.85); }
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} .bbt-gsp-actions {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} .bbt-gsp-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    min-height: 24px;
    padding: 2px 7px;
    border-radius: 5px;
    border: 1px solid var(--SmartThemeBorderColor, rgba(128, 128, 145, 0.3));
    background: rgba(128, 128, 145, 0.1);
    color: var(--SmartThemeBodyColor, inherit);
    font-size: 0.92em;
    cursor: pointer;
    line-height: 1.2;
    transition: background-color 0.15s ease, opacity 0.15s ease;
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} .bbt-gsp-btn:hover:not(:disabled) {
    background: rgba(128, 128, 145, 0.24);
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} .bbt-gsp-btn:disabled {
    opacity: 0.35;
    cursor: default;
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} .bbt-gsp-btn-primary {
    border-color: var(--SmartThemeQuoteColor, rgba(229, 169, 60, 0.6));
    background: rgba(128, 128, 145, 0.18);
    font-weight: 600;
}
`;
    document.head.append(style);
}

function getMessageElementById(mesId) {
    if (!Number.isInteger(mesId) || mesId < 0) {
        return null;
    }
    return document.querySelector(`#chat .mes[mesid="${mesId}"]`);
}

function getMesBlock(mesEl) {
    if (!(mesEl instanceof HTMLElement)) {
        return null;
    }
    return mesEl.querySelector('.mes_block') || mesEl;
}

function getNativeLiveNodes(mesEl) {
    const mesBlock = getMesBlock(mesEl);
    if (!mesBlock) {
        return { mesBlock: null, liveMesText: null, liveReasoningDetails: [] };
    }
    const liveMesText = mesBlock.querySelector(':scope > .mes_text:not([data-bbt-gsp-hist-text="true"])')
        || mesEl.querySelector('.mes_text:not([data-bbt-gsp-hist-text="true"])');
    const liveReasoningDetails = Array.from(
        mesBlock.querySelectorAll(':scope > .mes_reasoning_details:not([data-bbt-gsp-hist-reasoning="true"]), :scope > details.mes_reasoning_details:not([data-bbt-gsp-hist-reasoning="true"])'),
    );
    return { mesBlock, liveMesText, liveReasoningDetails };
}

function isSessionPeeking(session) {
    return Boolean(session && session.viewIndex !== session.liveIndex);
}

function clearSessionTimers(session) {
    if (!session) {
        return;
    }
    if (Array.isArray(session.recheckTimers)) {
        for (const timer of session.recheckTimers) {
            clearTimeout(timer);
        }
        session.recheckTimers = [];
    }
    if (Array.isArray(session.renderTimers)) {
        for (const timer of session.renderTimers) {
            clearTimeout(timer);
        }
        session.renderTimers = [];
    }
}

function clearRenderTimers(session) {
    if (!session || !Array.isArray(session.renderTimers)) {
        return;
    }
    for (const timer of session.renderTimers) {
        clearTimeout(timer);
    }
    session.renderTimers = [];
}

function disconnectMesBlockObserver(session) {
    if (session?.mesBlockObserver) {
        try {
            session.mesBlockObserver.disconnect();
        } catch {
            // ignore
        }
        session.mesBlockObserver = null;
    }
}

function removeHistoricalDomNodes(session, mesEl) {
    clearRenderTimers(session);
    if (session?.histMesText instanceof HTMLElement) {
        cleanupFrontendBlocksInContainer(session.histMesText);
        session.histMesText.remove();
        session.histMesText = null;
    }
    if (session?.histReasoningEl instanceof HTMLElement) {
        session.histReasoningEl.remove();
        session.histReasoningEl = null;
    }
    if (session) {
        session.renderedHistKey = '';
    }
    if (mesEl instanceof HTMLElement) {
        mesEl.querySelectorAll('[data-bbt-gsp-hist-text="true"]').forEach((el) => {
            cleanupFrontendBlocksInContainer(el);
            el.remove();
        });
        mesEl.querySelectorAll('[data-bbt-gsp-hist-reasoning="true"]').forEach((el) => {
            el.remove();
        });
    }
}

function parkLiveNodesToBackground(session, mesEl) {
    if (!session || session.liveParked) {
        return Boolean(session?.liveParked);
    }

    const { mesBlock, liveMesText, liveReasoningDetails } = getNativeLiveNodes(mesEl);
    if (!mesBlock || !(liveMesText instanceof HTMLElement)) {
        return false;
    }

    const sink = ensureBgSink();
    const proxy = document.createElement('div');
    proxy.className = 'mes bbt-gsp-bg-proxy';
    proxy.dataset.bbtGspProxy = 'true';
    const proxyBlock = document.createElement('div');
    proxyBlock.className = 'mes_block';
    proxy.appendChild(proxyBlock);
    sink.appendChild(proxy);

    const chatArr = getChatArray();
    const message = chatArr[session.mesId];
    const messageText = String(message?.extra?.display_text ?? message?.mes ?? '');
    const liveExternalStatusNodes = getExternalMesBlockNodes(mesEl)
        .filter(node => isLikelyExternalStatusBarNode(node, messageText));
    const liveThStreamingNodes = Array.from(mesBlock.querySelectorAll(':scope > .TH-streaming'));

    const nodesToParkSet = new Set([
        ...liveReasoningDetails,
        ...liveExternalStatusNodes,
        ...liveThStreamingNodes,
        liveMesText,
    ]);
    const orderedNodesToPark = Array.from(mesBlock.children).filter(node => nodesToParkSet.has(node));
    if (!orderedNodesToPark.includes(liveMesText)) {
        orderedNodesToPark.push(liveMesText);
    }

    const anchor = document.createComment('bbt-gsp-live-anchor');
    const firstLiveNode = orderedNodesToPark[0] || liveMesText;
    firstLiveNode.parentNode?.insertBefore(anchor, firstLiveNode);

    session.isApplyingDom = true;
    try {
        for (const node of orderedNodesToPark) {
            proxyBlock.appendChild(node);
        }
    } finally {
        session.isApplyingDom = false;
    }

    session.bgProxy = proxy;
    session.bgProxyBlock = proxyBlock;
    session.liveAnchor = anchor;
    session.liveMesText = liveMesText;
    session.liveReasoningDetails = liveReasoningDetails;
    session.liveParked = true;
    return true;
}

function restoreLiveNodesFromBackground(session, mesEl) {
    if (!session || !session.liveParked) {
        return;
    }

    disconnectMesBlockObserver(session);
    removeHistoricalDomNodes(session, mesEl);

    session.isApplyingDom = true;
    try {
        const mesBlock = getMesBlock(mesEl);
        const anchor = session.liveAnchor;
        const nodesToRestore = [];

        if (session.bgProxyBlock instanceof HTMLElement) {
            // 把代理块内可能由流式新挂载的所有节点按原顺序迁回，同时对 .mes_text / .mes_reasoning_details / .TH-streaming 去重（只保留最新一份）
            const rawChildren = Array.from(session.bgProxyBlock.childNodes);
            const liveTextNodes = rawChildren.filter(
                node => node instanceof HTMLElement && node.classList.contains('mes_text'),
            );
            const latestLiveText = liveTextNodes.length > 0 ? liveTextNodes[liveTextNodes.length - 1] : null;
            const liveReasoningNodes = rawChildren.filter(
                node => node instanceof HTMLElement && node.classList.contains('mes_reasoning_details'),
            );
            const latestLiveReasoning = liveReasoningNodes.length > 0 ? liveReasoningNodes[liveReasoningNodes.length - 1] : null;
            const liveStreamingNodes = rawChildren.filter(
                node => node instanceof HTMLElement && node.classList.contains('TH-streaming'),
            );
            const latestLiveStreaming = liveStreamingNodes.length > 0 ? liveStreamingNodes[liveStreamingNodes.length - 1] : null;

            for (const node of rawChildren) {
                if (node instanceof HTMLElement && node.classList.contains('mes_text') && node !== latestLiveText) {
                    cleanupFrontendBlocksInContainer(node);
                    node.remove();
                    continue;
                }
                if (node instanceof HTMLElement && node.classList.contains('mes_reasoning_details') && node !== latestLiveReasoning) {
                    node.remove();
                    continue;
                }
                if (node instanceof HTMLElement && node.classList.contains('TH-streaming') && node !== latestLiveStreaming) {
                    node.remove();
                    continue;
                }
                nodesToRestore.push(node);
            }
        } else {
            for (const detailsEl of session.liveReasoningDetails || []) {
                if (detailsEl instanceof HTMLElement) {
                    nodesToRestore.push(detailsEl);
                }
            }
            if (session.liveMesText instanceof HTMLElement) {
                nodesToRestore.push(session.liveMesText);
            }
        }

        // 若前台 mesBlock 已存在同类型残留节点，迁回前先清理避免重复并存
        if (mesBlock) {
            const restoringHasText = nodesToRestore.some(node => node instanceof HTMLElement && node.classList.contains('mes_text'));
            if (restoringHasText) {
                mesBlock.querySelectorAll(':scope > .mes_text').forEach((existingText) => {
                    if (!nodesToRestore.includes(existingText)) {
                        cleanupFrontendBlocksInContainer(existingText);
                        existingText.remove();
                    }
                });
            }
            const restoringHasStreaming = nodesToRestore.some(node => node instanceof HTMLElement && node.classList.contains('TH-streaming'));
            if (restoringHasStreaming) {
                mesBlock.querySelectorAll(':scope > .TH-streaming').forEach((existingStream) => {
                    if (!nodesToRestore.includes(existingStream)) {
                        existingStream.remove();
                    }
                });
            }
        }

        if (anchor && anchor.parentNode) {
            for (const node of nodesToRestore) {
                anchor.parentNode.insertBefore(node, anchor);
            }
            anchor.remove();
        } else if (mesBlock) {
            for (const node of nodesToRestore) {
                mesBlock.appendChild(node);
            }
        }

        if (session.bgProxy instanceof HTMLElement) {
            session.bgProxy.remove();
        }
    } finally {
        session.isApplyingDom = false;
    }

    session.bgProxy = null;
    session.bgProxyBlock = null;
    session.liveAnchor = null;
    session.liveMesText = null;
    session.liveReasoningDetails = [];
    session.liveParked = false;
}

function runWithBackgroundProxyActive(session, callback) {
    if (!session || !session.liveParked || !isSessionPeeking(session)) {
        return callback();
    }

    const mesEl = getMessageElementById(session.mesId);
    const chatEl = document.getElementById('chat');
    const bgProxy = session.bgProxy;
    const sink = ensureBgSink();
    if (!(mesEl instanceof HTMLElement) || !(chatEl instanceof HTMLElement) || !(bgProxy instanceof HTMLElement)) {
        return callback();
    }

    // 同步原子切换 mesid 到离屏隐身代理：
    // 1. chat[mesId] 底层数据 100% 正常更新；
    // 2. 流式处理器对 `#chat .mes[mesid] .mes_text` / `.mes_reasoning_details` 的全部 DOM 写入静默落入后台代理；
    // 3. 用户正在看的前台历史页 DOM 与 iframe 纹丝不动、零闪烁！
    const mesIdStr = String(session.mesId);
    mesEl.removeAttribute('mesid');
    bgProxy.setAttribute('mesid', mesIdStr);
    chatEl.appendChild(bgProxy);
    try {
        return callback();
    } finally {
        bgProxy.removeAttribute('mesid');
        sink.appendChild(bgProxy);
        mesEl.setAttribute('mesid', mesIdStr);
    }
}

function ensureStreamingProcessorShielded(processor = getActiveStreamingProcessor()) {
    if (
        !isGenerationSwipePreviewActive()
        || !processor
        || typeof processor !== 'object'
        || processor[STREAMING_PROCESSOR_SHIELD_FLAG]
    ) {
        return;
    }

    const originals = {};

    const wrapSyncDomWriter = (methodName, markRefreshOnCall = false) => {
        if (typeof processor[methodName] !== 'function') {
            return;
        }
        const original = processor[methodName];
        const wrapped = function (...args) {
            const state = getPreviewState();
            const session = state.session;
            if (
                isGenerationSwipePreviewActive()
                && session
                && isSessionPeeking(session)
                && session.liveParked
                && Number(this?.messageId) === session.mesId
            ) {
                if (markRefreshOnCall) {
                    session.liveNeedsNativeRefresh = true;
                }
                return runWithBackgroundProxyActive(session, () => original.apply(this, args));
            }
            return original.apply(this, args);
        };
        originals[methodName] = { original, wrapped };
        processor[methodName] = wrapped;
    };

    const wrapAsyncLifecycleMethod = (methodName, markRefreshOnCall = false) => {
        if (typeof processor[methodName] !== 'function') {
            return;
        }
        const original = processor[methodName];
        const wrapped = function (...args) {
            const state = getPreviewState();
            const session = state.session;
            if (
                markRefreshOnCall
                && isGenerationSwipePreviewActive()
                && session
                && isSessionPeeking(session)
                && session.liveParked
                && Number(this?.messageId) === session.mesId
            ) {
                session.liveNeedsNativeRefresh = true;
            }
            return original.apply(this, args);
        };
        originals[methodName] = { original, wrapped };
        processor[methodName] = wrapped;
    };

    wrapSyncDomWriter('writeMesText', false);
    wrapSyncDomWriter('updateReasoningUI', false);
    wrapAsyncLifecycleMethod('onProgressStreaming', true);
    wrapAsyncLifecycleMethod('onReasoningStreaming', false);
    wrapAsyncLifecycleMethod('onFinishStreaming', true);

    Object.defineProperty(processor, STREAMING_PROCESSOR_SHIELD_FLAG, {
        value: true,
        configurable: true,
        enumerable: false,
    });
    Object.defineProperty(processor, STREAMING_PROCESSOR_SHIELD_ORIG_KEY, {
        value: originals,
        configurable: true,
        enumerable: false,
    });

    const state = getPreviewState();
    if (!(state.shieldedProcessors instanceof Set)) {
        state.shieldedProcessors = new Set();
    }
    state.shieldedProcessors.add(processor);
}

function unshieldAllStreamingProcessors() {
    const state = getPreviewState();
    const candidates = new Set(state.shieldedProcessors instanceof Set ? state.shieldedProcessors : []);
    const active = getActiveStreamingProcessor();
    if (active && typeof active === 'object') {
        candidates.add(active);
    }

    for (const processor of candidates) {
        if (!processor || typeof processor !== 'object' || !processor[STREAMING_PROCESSOR_SHIELD_FLAG]) {
            continue;
        }
        const originals = processor[STREAMING_PROCESSOR_SHIELD_ORIG_KEY];
        if (originals && typeof originals === 'object') {
            for (const [methodName, pair] of Object.entries(originals)) {
                if (pair && processor[methodName] === pair.wrapped) {
                    processor[methodName] = pair.original;
                }
            }
        }
        try {
            delete processor[STREAMING_PROCESSOR_SHIELD_FLAG];
            delete processor[STREAMING_PROCESSOR_SHIELD_ORIG_KEY];
        } catch {
            // ignore
        }
    }

    if (state.shieldedProcessors instanceof Set) {
        state.shieldedProcessors.clear();
    }
}

function attachSameOriginIframeSwipePassthrough(container) {
    if (!(container instanceof HTMLElement)) {
        return;
    }

    const iframes = container.querySelectorAll('iframe');
    for (const iframe of iframes) {
        if (!(iframe instanceof HTMLIFrameElement) || iframe.classList.contains('bbt-sbrg-iframe')) {
            continue;
        }
        try {
            const doc = iframe.contentDocument;
            const win = iframe.contentWindow;
            if (!doc || !win || win[IFRAME_TOUCH_BRIDGED_FLAG]) {
                continue;
            }
            win[IFRAME_TOUCH_BRIDGED_FLAG] = true;

            let sx = 0;
            let sy = 0;
            let st = 0;
            let tracking = false;

            const isBlockedTarget = (node) => {
                let cur = node;
                while (cur && cur !== doc.body && cur !== doc.documentElement) {
                    if (cur.nodeType === 1) {
                        const tag = cur.tagName;
                        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') {
                            return true;
                        }
                        if (cur.scrollWidth > cur.clientWidth + 4) {
                            const ox = win.getComputedStyle ? win.getComputedStyle(cur).overflowX : '';
                            if (ox === 'auto' || ox === 'scroll') {
                                return true;
                            }
                        }
                    }
                    cur = cur.parentNode;
                }
                return false;
            };

            doc.addEventListener('touchstart', (ev) => {
                if (!ev.touches || ev.touches.length !== 1 || isBlockedTarget(ev.target)) {
                    tracking = false;
                    return;
                }
                sx = ev.touches[0].clientX;
                sy = ev.touches[0].clientY;
                st = Date.now();
                tracking = true;
            }, { passive: true });

            doc.addEventListener('touchend', (ev) => {
                if (!tracking || !ev.changedTouches || ev.changedTouches.length === 0) {
                    return;
                }
                tracking = false;
                const delta = evaluateHorizontalSwipeGesture({
                    startX: sx,
                    startY: sy,
                    endX: ev.changedTouches[0].clientX,
                    endY: ev.changedTouches[0].clientY,
                    durationMs: Date.now() - st,
                });
                if (delta !== 0) {
                    navigatePreviewByDelta(delta);
                }
            }, { passive: true });

            doc.addEventListener('touchcancel', () => {
                tracking = false;
            }, { passive: true });
        } catch {
            // 跨域 iframe 静默跳过
        }
    }
}

function buildNativeReasoningDetailsElement(reasoningHtml, templateEl) {
    const details = document.createElement('details');
    details.className = templateEl instanceof HTMLElement && templateEl.className
        ? templateEl.className
        : 'mes_reasoning_details';
    if (!details.classList.contains('mes_reasoning_details')) {
        details.classList.add('mes_reasoning_details');
    }
    details.dataset.bbtGspHistReasoning = 'true';

    const templateTitle = templateEl instanceof HTMLElement
        ? (templateEl.querySelector('.mes_reasoning_header_title')?.textContent?.trim() || '')
        : '';
    const headerTitle = templateTitle || '思考过程';

    details.innerHTML = `
        <summary class="mes_reasoning_header">
            <span class="mes_reasoning_header_title">${escapeHtmlBasic(headerTitle)}</span>
            <i class="mes_reasoning_arrow fa-solid fa-chevron-right"></i>
        </summary>
        <div class="mes_reasoning">${reasoningHtml}</div>
    `;
    return details;
}

function installMesBlockIntegrityObserver(session, mesEl) {
    disconnectMesBlockObserver(session);
    const mesBlock = getMesBlock(mesEl);
    if (!mesBlock || typeof MutationObserver !== 'function') {
        return;
    }

    let pendingRestore = false;
    const observer = new MutationObserver(() => {
        const state = getPreviewState();
        if (state.session !== session || !isSessionPeeking(session) || session.isApplyingDom) {
            return;
        }

        // 用户点开楼层原生铅笔编辑框时，严禁抢回或重插历史 .mes_text，立刻放行给编辑器
        if (mesBlock.querySelector('#curEditTextarea, .edit_textarea')) {
            return;
        }

        const histEl = session.histMesText;
        const sentinelIntact = histEl instanceof HTMLElement
            && histEl.isConnected
            && Boolean(histEl.querySelector('[data-bbt-gsp-hist-sentinel="true"]'));
        const strayLiveMesText = mesBlock.querySelector(':scope > .mes_text:not([data-bbt-gsp-hist-text="true"])');

        if (sentinelIntact && !strayLiveMesText) {
            return;
        }

        // 酒馆在后台完成或异步刷新时覆写了真实 .mes_text：标记新回复需刷新，并立即保住用户正在看的历史页
        session.liveNeedsNativeRefresh = true;
        if (pendingRestore) {
            return;
        }
        pendingRestore = true;
        queueMicrotask(() => {
            pendingRestore = false;
            if (getPreviewState().session !== session || !isSessionPeeking(session)) {
                return;
            }
            const currentMesEl = getMessageElementById(session.mesId);
            const currentBlock = getMesBlock(currentMesEl);
            if (!currentBlock) {
                return;
            }
            session.isApplyingDom = true;
            try {
                // 把酒馆异步塞进来的实时节点收进后台代理，防止重复
                currentBlock.querySelectorAll(':scope > .mes_text:not([data-bbt-gsp-hist-text="true"]), :scope > .mes_reasoning_details:not([data-bbt-gsp-hist-reasoning="true"]), :scope > .TH-streaming').forEach((node) => {
                    if (session.bgProxyBlock instanceof HTMLElement) {
                        session.bgProxyBlock.appendChild(node);
                    } else {
                        node.remove();
                    }
                });
            } finally {
                session.isApplyingDom = false;
            }
            if (!(session.histMesText instanceof HTMLElement) || !session.histMesText.isConnected || !session.histMesText.querySelector('[data-bbt-gsp-hist-sentinel="true"]')) {
                session.renderedHistKey = '';
                renderSessionUi();
            }
        });
    });

    observer.observe(mesBlock, { childList: true, subtree: true });
    session.mesBlockObserver = observer;
}

function mountHistoricalSwipeIntoRealDom(session, mesEl, message) {
    const renderKey = `${session.mesId}:${session.viewIndex}`;
    if (
        session.renderedHistKey === renderKey
        && session.histMesText instanceof HTMLElement
        && session.histMesText.isConnected
        && session.histMesText.querySelector('[data-bbt-gsp-hist-sentinel="true"]')
    ) {
        return;
    }

    if (!session.liveParked) {
        const parked = parkLiveNodesToBackground(session, mesEl);
        if (!parked) {
            return;
        }
    }

    removeHistoricalDomNodes(session, mesEl);

    const swipeData = extractHistoricalSwipeData(message, session.viewIndex, session.fallbackSwipe0);
    const bodyHtml = formatSwipeTextToHtml(swipeData.text, message, session.mesId);
    const reasoningHtml = formatReasoningToHtml(swipeData.reasoning);

    const histMesText = document.createElement('div');
    histMesText.className = 'mes_text';
    histMesText.dataset.bbtGspHistText = 'true';
    histMesText.innerHTML = bodyHtml;

    const sentinel = document.createElement('span');
    sentinel.dataset.bbtGspHistSentinel = 'true';
    sentinel.style.display = 'none';
    histMesText.appendChild(sentinel);

    let histReasoningEl = null;
    if (reasoningHtml) {
        const templateReasoning = session.liveReasoningDetails?.[0] || null;
        histReasoningEl = buildNativeReasoningDetailsElement(reasoningHtml, templateReasoning);
    }

    const mesBlock = getMesBlock(mesEl);
    session.isApplyingDom = true;
    try {
        if (session.liveAnchor && session.liveAnchor.parentNode) {
            if (histReasoningEl) {
                session.liveAnchor.parentNode.insertBefore(histReasoningEl, session.liveAnchor);
            }
            session.liveAnchor.parentNode.insertBefore(histMesText, session.liveAnchor);
        } else if (mesBlock) {
            if (histReasoningEl) {
                mesBlock.appendChild(histReasoningEl);
            }
            mesBlock.appendChild(histMesText);
        }
    } finally {
        session.isApplyingDom = false;
    }

    session.histMesText = histMesText;
    session.histReasoningEl = histReasoningEl;
    session.renderedHistKey = renderKey;

    installMesBlockIntegrityObserver(session, mesEl);

    // 优先给宿主 MutationObserver（如 TauriTavern 内置代码渲染）45ms 机会直接接管；
    // 未被宿主接管的前端 HTML / 状态栏 / SVG 代码块立即由沙盒渲染器完整渲染，并与正常查看保持一致！
    const expectedKey = renderKey;
    const renderTimer = setTimeout(() => {
        if (getPreviewState().session !== session || session.renderedHistKey !== expectedKey || !histMesText.isConnected) {
            return;
        }
        session.isApplyingDom = true;
        try {
            renderFrontendBlocksInContainer(histMesText, {
                mesId: session.mesId,
                enableSwipeBridge: true,
                swipeMsgType: GENERATION_SWIPE_IFRAME_SWIPE_MSG_TYPE,
            });
            attachSameOriginIframeSwipePassthrough(histMesText);
        } finally {
            session.isApplyingDom = false;
        }
    }, 45);
    session.renderTimers.push(renderTimer);

    // 延迟补挂一次宿主晚加载 iframe 的滑动透传
    const passthroughTimer = setTimeout(() => {
        if (getPreviewState().session !== session || session.renderedHistKey !== expectedKey || !histMesText.isConnected) {
            return;
        }
        attachSameOriginIframeSwipePassthrough(histMesText);
    }, 320);
    session.renderTimers.push(passthroughTimer);
}

function refreshNativeLiveMessage(mesId, message) {
    if (!message || !Number.isInteger(mesId) || mesId < 0) {
        return;
    }
    void safeRefreshMessageDisplay(mesId, message, {
        emitUpdated: true,
        emitThRender: true,
        allowManagedRedisplay: true,
    }).catch((error) => {
        console.debug(`${LOG_PREFIX} generation swipe preview refresh live message failed`, error);
    });
}

function cleanupDomForMessage(mesEl) {
    if (!(mesEl instanceof HTMLElement)) {
        return;
    }
    mesEl.classList.remove(GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS);
    mesEl.querySelectorAll('[data-bbt-gsp-hist-text="true"]').forEach((el) => {
        cleanupFrontendBlocksInContainer(el);
        el.remove();
    });
    mesEl.querySelectorAll('[data-bbt-gsp-hist-reasoning="true"]').forEach((el) => {
        el.remove();
    });
    mesEl.querySelectorAll(`.${GENERATION_SWIPE_PREVIEW_BAR_CLASS}`).forEach((el) => {
        el.remove();
    });
    mesEl.querySelectorAll('.swipe_left, .swipe_right').forEach((el) => {
        el.classList.remove('bbt-gsp-arrow-disabled');
    });
}

function syncNativeCounterText(mesEl, mesId) {
    const chatArr = getChatArray();
    const message = chatArr[mesId];
    if (!message || !(mesEl instanceof HTMLElement)) {
        return;
    }
    const counter = mesEl.querySelector('.swipes-counter');
    if (!(counter instanceof HTMLElement)) {
        return;
    }
    const total = Array.isArray(message.swipes) ? Math.max(1, message.swipes.length) : 1;
    const current = Number.isInteger(message.swipe_id) ? Math.max(0, Math.min(message.swipe_id, total - 1)) : 0;
    counter.textContent = `${current + 1}/${total}`;
}

function teardownSession({ restoreCounter = true, refreshLiveDom = false } = {}) {
    const state = getPreviewState();
    const session = state.session;
    state.session = null;
    state.touchGesture = null;

    if (session) {
        clearSessionTimers(session);
        const mesEl = getMessageElementById(session.mesId);
        if (mesEl) {
            if (session.liveParked) {
                restoreLiveNodesFromBackground(session, mesEl);
            } else {
                disconnectMesBlockObserver(session);
                removeHistoricalDomNodes(session, mesEl);
            }
            cleanupDomForMessage(mesEl);

            const chatArr = getChatArray();
            const message = chatArr[session.mesId];
            if (refreshLiveDom && message && message === session.messageRef) {
                refreshNativeLiveMessage(session.mesId, message);
            } else if (message) {
                schedulePostRefreshReconcile(session.mesId, message, [0, 90, 300]);
            }
            if (restoreCounter) {
                syncNativeCounterText(mesEl, session.mesId);
            }
        } else {
            disconnectMesBlockObserver(session);
            if (session.bgProxy instanceof HTMLElement) {
                session.bgProxy.remove();
            }
        }
    }

    // 兜底清掉残留的状态条与历史占位节点
    document.querySelectorAll(`#chat .${GENERATION_SWIPE_PREVIEW_BAR_CLASS}`).forEach((el) => {
        el.remove();
    });
    document.querySelectorAll('#chat [data-bbt-gsp-hist-text="true"]').forEach((el) => {
        cleanupFrontendBlocksInContainer(el);
        el.remove();
    });
    document.querySelectorAll('#chat [data-bbt-gsp-hist-reasoning="true"]').forEach((el) => {
        el.remove();
    });
    document.querySelectorAll(`#chat .mes.${GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS}`).forEach((el) => {
        el.classList.remove(GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS);
        el.querySelectorAll('.swipe_left, .swipe_right').forEach((btn) => btn.classList.remove('bbt-gsp-arrow-disabled'));
    });

    const sink = document.getElementById(BG_SINK_ID);
    if (sink instanceof HTMLElement) {
        sink.innerHTML = '';
    }

    if (session && Number.isInteger(session.mesId)) {
        refreshModelPresetSlipForMessage(session.mesId, true);
    }
}

function refreshSessionSnapshotFromMessage(session) {
    if (!session) {
        return false;
    }
    const chatArr = getChatArray();
    const message = chatArr[session.mesId];
    if (!message || message !== session.messageRef) {
        return false;
    }

    const updated = resolveSwipeGenerationSnapshot(message, session.generationType, session);
    if (!updated) {
        return false;
    }

    session.totalSwipes = updated.totalSwipes;
    session.liveIndex = updated.liveIndex;
    session.pendingNewSlot = updated.pendingNewSlot;
    if (updated.fallbackSwipe0) {
        session.fallbackSwipe0 = updated.fallbackSwipe0;
    }
    if (session.viewIndex >= session.totalSwipes) {
        session.viewIndex = session.totalSwipes - 1;
    }
    if (session.viewIndex < 0) {
        session.viewIndex = 0;
    }
    return true;
}

function renderSessionUi() {
    const state = getPreviewState();
    const session = state.session;
    if (!session) {
        return;
    }

    const chatArr = getChatArray();
    const message = chatArr[session.mesId];
    const mesEl = getMessageElementById(session.mesId);
    if (!message || message !== session.messageRef || !(mesEl instanceof HTMLElement)) {
        return;
    }

    ensureStreamingProcessorShielded();
    mesEl.classList.add(GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS);

    const mesBlock = getMesBlock(mesEl);
    if (!mesBlock) {
        return;
    }

    const isPeeking = isSessionPeeking(session);
    const canPrev = session.viewIndex > 0;
    const canNext = session.viewIndex < session.totalSwipes - 1;

    // 同步原生左右箭头状态
    mesEl.querySelectorAll('.swipe_left').forEach((btn) => {
        btn.classList.toggle('bbt-gsp-arrow-disabled', !canPrev);
    });
    mesEl.querySelectorAll('.swipe_right').forEach((btn) => {
        btn.classList.toggle('bbt-gsp-arrow-disabled', !canNext);
    });

    // 同步页码计数显示
    const counter = mesEl.querySelector('.swipes-counter');
    if (counter instanceof HTMLElement) {
        counter.textContent = `${session.viewIndex + 1}/${session.totalSwipes}`;
    }

    // 1. 渲染或更新顶部状态条
    let bar = mesEl.querySelector(`.${GENERATION_SWIPE_PREVIEW_BAR_CLASS}`);
    if (!(bar instanceof HTMLElement)) {
        bar = document.createElement('div');
        bar.className = GENERATION_SWIPE_PREVIEW_BAR_CLASS;
        bar.dataset.bbtGspBar = 'true';
        const anchor = mesBlock.querySelector(':scope > .mes_reasoning_details, :scope > details.mes_reasoning_details, :scope > .mes_text');
        if (anchor instanceof HTMLElement) {
            anchor.insertAdjacentElement('beforebegin', bar);
        } else {
            mesBlock.prepend(bar);
        }
    }

    bar.dataset.mode = isPeeking ? 'peeking' : 'live';
    bar.dataset.status = session.status;

    const barRenderKey = `${session.status}|${session.viewIndex}|${session.liveIndex}|${session.totalSwipes}`;
    if (bar.dataset.barRenderKey !== barRenderKey) {
        const currentPageLabel = `${session.viewIndex + 1}/${session.totalSwipes}`;
        const livePageLabel = `${session.liveIndex + 1}/${session.totalSwipes}`;

        let statusText = '';
        if (session.status === 'generating') {
            statusText = isPeeking
                ? `第 ${currentPageLabel} 页（第 ${livePageLabel} 页后台生成中…）`
                : `第 ${livePageLabel} 页生成中 · 左右滑可看其他页`;
        } else if (session.status === 'finished') {
            statusText = `新回复（第 ${livePageLabel} 页）已就绪，当前停留在第 ${currentPageLabel} 页`;
        } else {
            statusText = `生成已停止（第 ${livePageLabel} 页），当前停留在第 ${currentPageLabel} 页`;
        }

        const actionsHtml = [];
        actionsHtml.push(
            `<button type="button" class="bbt-gsp-btn" data-bbt-gsp-action="prev" ${canPrev ? '' : 'disabled'} title="上一页">◀</button>`,
            `<button type="button" class="bbt-gsp-btn" data-bbt-gsp-action="next" ${canNext ? '' : 'disabled'} title="下一页">▶</button>`,
        );

        if (isPeeking) {
            if (session.status === 'generating') {
                actionsHtml.push(
                    `<button type="button" class="bbt-gsp-btn bbt-gsp-btn-primary" data-bbt-gsp-action="return-live">回到生成中 (${livePageLabel})</button>`,
                );
            } else {
                actionsHtml.push(
                    `<button type="button" class="bbt-gsp-btn bbt-gsp-btn-primary" data-bbt-gsp-action="return-live">查看新回复 (${livePageLabel})</button>`,
                    `<button type="button" class="bbt-gsp-btn" data-bbt-gsp-action="commit-current">留在并切换到此页</button>`,
                );
            }
        }

        bar.innerHTML = `
            <span class="bbt-gsp-status">
                <span class="bbt-gsp-dot" aria-hidden="true"></span>
                <span>${escapeHtmlBasic(statusText)}</span>
            </span>
            <span class="bbt-gsp-actions">${actionsHtml.join('')}</span>
        `;
        bar.dataset.barRenderKey = barRenderKey;
    }

    // 2. 前台展示切换：回到实时页 vs 完整原生渲染历史页
    if (!isPeeking) {
        if (session.liveParked) {
            const needRefresh = session.status !== 'generating' || session.liveNeedsNativeRefresh;
            restoreLiveNodesFromBackground(session, mesEl);
            if (needRefresh && session.status !== 'generating') {
                session.liveNeedsNativeRefresh = false;
                refreshNativeLiveMessage(session.mesId, message);
            }
        }
        refreshModelPresetSlipForMessage(session.mesId, true);
        return;
    }

    mountHistoricalSwipeIntoRealDom(session, mesEl, message);
    refreshModelPresetSlipForMessage(session.mesId, true);
}

function navigatePreviewByDelta(delta) {
    const state = getPreviewState();
    const session = state.session;
    if (!session) {
        return;
    }
    refreshSessionSnapshotFromMessage(session);
    const nextIndex = stepSwipePreviewIndex(session.viewIndex, session.totalSwipes, delta);
    if (nextIndex === session.viewIndex) {
        return;
    }
    session.viewIndex = nextIndex;

    // 若生成已结束且翻回了新生成的那一页，直接结束会话并完整渲染新回复
    if (session.status !== 'generating' && session.viewIndex === session.liveIndex) {
        teardownSession({ restoreCounter: true, refreshLiveDom: true });
        return;
    }

    renderSessionUi();
}

function returnToLiveSwipe() {
    const state = getPreviewState();
    const session = state.session;
    if (!session) {
        return;
    }
    refreshSessionSnapshotFromMessage(session);
    session.viewIndex = session.liveIndex;

    if (session.status !== 'generating') {
        teardownSession({ restoreCounter: true, refreshLiveDom: true });
        return;
    }

    renderSessionUi();
}

async function commitCurrentPreviewSwipeAfterGeneration() {
    const state = getPreviewState();
    const session = state.session;
    if (!session || session.status === 'generating') {
        return;
    }

    const { mesId, viewIndex, messageRef } = session;
    const chatArr = getChatArray();
    const message = chatArr[mesId];
    if (!message || message !== messageRef) {
        teardownSession({ restoreCounter: true, refreshLiveDom: false });
        return;
    }

    const applied = applyCommittedSwipeToMessage(message, viewIndex);
    teardownSession({ restoreCounter: true, refreshLiveDom: false });

    if (!applied) {
        return;
    }

    try {
        const ctx = getStContext();
        await safeRefreshMessageDisplay(mesId, message, {
            emitUpdated: false,
            emitThRender: true,
            allowManagedRedisplay: true,
        });

        const mesEl = getMessageElementById(mesId);
        if (mesEl) {
            syncNativeCounterText(mesEl, mesId);
        }

        const eventSource = scriptModule.eventSource || ctx?.eventSource;
        const eventTypes = scriptModule.event_types || ctx?.event_types;
        if (eventSource && eventTypes?.MESSAGE_SWIPED) {
            await eventSource.emit(eventTypes.MESSAGE_SWIPED, mesId);
        }

        if (typeof scriptModule.saveChatConditional === 'function') {
            await scriptModule.saveChatConditional();
        } else if (typeof ctx?.saveChat === 'function') {
            await ctx.saveChat();
        }
    } catch (error) {
        console.debug(`${LOG_PREFIX} generation swipe preview commit failed`, error);
    }
}

function handleGenerationStarted(type, _options, dryRun) {
    if (dryRun || !isGenerationSwipePreviewActive()) {
        return;
    }

    ensureStreamingProcessorShielded();

    const state = getPreviewState();
    if (!isSupportedSwipePreviewGenerationType(type)) {
        if (state.session) {
            teardownSession({ restoreCounter: true, refreshLiveDom: false });
        }
        return;
    }

    const chatArr = getChatArray();
    const mesId = chatArr.length - 1;
    if (mesId < 0) {
        return;
    }

    const message = chatArr[mesId];
    const isSameFloorRetry = state.session && state.session.mesId === mesId && state.session.messageRef === message;
    const snapshot = resolveSwipeGenerationSnapshot(
        message,
        type,
        isSameFloorRetry ? state.session : null,
    );

    if (!snapshot) {
        if (state.session) {
            teardownSession({ restoreCounter: true, refreshLiveDom: false });
        }
        return;
    }

    if (isSameFloorRetry) {
        clearSessionTimers(state.session);
        state.session.generationType = snapshot.generationType;
        state.session.totalSwipes = snapshot.totalSwipes;
        state.session.liveIndex = snapshot.liveIndex;
        state.session.pendingNewSlot = snapshot.pendingNewSlot;
        state.session.status = 'generating';
        state.session.liveNeedsNativeRefresh = false;
        if (state.session.viewIndex >= snapshot.totalSwipes) {
            state.session.viewIndex = snapshot.totalSwipes - 1;
        }
    } else {
        if (state.session) {
            teardownSession({ restoreCounter: true, refreshLiveDom: false });
        }
        state.session = {
            mesId,
            messageRef: message,
            generationType: snapshot.generationType,
            totalSwipes: snapshot.totalSwipes,
            liveIndex: snapshot.liveIndex,
            viewIndex: snapshot.liveIndex,
            pendingNewSlot: snapshot.pendingNewSlot,
            fallbackSwipe0: snapshot.fallbackSwipe0,
            status: 'generating',
            recheckTimers: [],
            renderTimers: [],
            liveParked: false,
            bgProxy: null,
            bgProxyBlock: null,
            liveAnchor: null,
            liveMesText: null,
            liveReasoningDetails: [],
            histMesText: null,
            histReasoningEl: null,
            renderedHistKey: '',
            mesBlockObserver: null,
            isApplyingDom: false,
            liveNeedsNativeRefresh: false,
        };
    }

    renderSessionUi();

    const sessionRef = state.session;
    for (const delay of [60, 260]) {
        const timer = setTimeout(() => {
            if (state.session !== sessionRef) {
                return;
            }
            ensureStreamingProcessorShielded();
            if (refreshSessionSnapshotFromMessage(sessionRef)) {
                renderSessionUi();
            }
        }, delay);
        sessionRef.recheckTimers.push(timer);
    }
}

function handleStreamTokenOrMessageRendered(renderedMesId) {
    ensureStreamingProcessorShielded();

    const state = getPreviewState();
    const session = state.session;
    if (!session) {
        return;
    }

    if (renderedMesId !== undefined && renderedMesId !== null && Number.isInteger(Number(renderedMesId))) {
        if (Number(renderedMesId) !== session.mesId) {
            return;
        }
    }

    if (!refreshSessionSnapshotFromMessage(session)) {
        return;
    }

    renderSessionUi();
}

function handleGenerationFinished(isStopped = false) {
    const state = getPreviewState();
    const session = state.session;
    if (!session) {
        return;
    }

    clearSessionTimers(session);
    refreshSessionSnapshotFromMessage(session);

    const isPeeking = isSessionPeeking(session);
    if (!isPeeking || settings.generationSwipePreviewAutoReturn === true) {
        teardownSession({ restoreCounter: true, refreshLiveDom: isPeeking });
        return;
    }

    session.status = isStopped ? 'stopped' : 'finished';
    session.liveNeedsNativeRefresh = true;
    renderSessionUi();
}

function isEditableElement(node) {
    if (!(node instanceof Element)) {
        return false;
    }
    if (node.closest('input, textarea, select, option, [contenteditable="true"], [contenteditable=""]')) {
        return true;
    }
    return node instanceof HTMLElement && node.isContentEditable;
}

function hasHorizontalScrollableAncestor(node, stopEl) {
    let cur = node instanceof Element ? node : null;
    while (cur && cur !== stopEl && cur !== document.body && cur !== document.documentElement) {
        if (cur.scrollWidth > cur.clientWidth + 4) {
            try {
                const ox = window.getComputedStyle(cur).overflowX;
                if (ox === 'auto' || ox === 'scroll') {
                    return true;
                }
            } catch {
                // ignore
            }
        }
        cur = cur.parentElement;
    }
    return false;
}

function handleTouchStart(event) {
    const state = getPreviewState();
    const session = state.session;
    state.touchGesture = null;

    if (!session || settings.generationSwipePreviewEnabled === false) {
        return;
    }
    if (!event.touches || event.touches.length !== 1) {
        return;
    }

    const target = event.target instanceof Element ? event.target : null;
    if (!target) {
        return;
    }

    const mesEl = target.closest('#chat .mes[mesid]');
    if (!(mesEl instanceof HTMLElement) || Number(mesEl.getAttribute('mesid')) !== session.mesId) {
        return;
    }

    if (
        isEditableElement(target)
        || target.closest(`.${GENERATION_SWIPE_PREVIEW_BAR_CLASS}`)
        || hasHorizontalScrollableAncestor(target, mesEl)
    ) {
        return;
    }

    const touch = event.touches[0];
    state.touchGesture = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: Date.now(),
        mesId: session.mesId,
    };
}

function handleTouchEnd(event) {
    const state = getPreviewState();
    const gesture = state.touchGesture;
    state.touchGesture = null;

    const session = state.session;
    if (!gesture || !session || settings.generationSwipePreviewEnabled === false) {
        return;
    }
    if (gesture.mesId !== session.mesId || !event.changedTouches || event.changedTouches.length === 0) {
        return;
    }

    const touch = event.changedTouches[0];
    const delta = evaluateHorizontalSwipeGesture({
        startX: gesture.startX,
        startY: gesture.startY,
        endX: touch.clientX,
        endY: touch.clientY,
        durationMs: Date.now() - gesture.startTime,
    });

    if (delta !== 0) {
        navigatePreviewByDelta(delta);
    }
}

function handleTouchCancel() {
    const state = getPreviewState();
    state.touchGesture = null;
}

function handleSwipedEventCapture(event) {
    const state = getPreviewState();
    const session = state.session;
    if (!session || settings.generationSwipePreviewEnabled === false) {
        return;
    }

    const target = event.target instanceof Element ? event.target : null;
    const mesEl = target?.closest?.('#chat .mes[mesid]');
    if (!(mesEl instanceof HTMLElement) || Number(mesEl.getAttribute('mesid')) !== session.mesId) {
        return;
    }

    // 屏蔽酒馆原生 swiped-left / swiped-right，防止重复翻页或在生成结束后误篡改底层 swipe_id
    event.stopPropagation();
    event.stopImmediatePropagation();
}

function handleIframeSwipeMessage(event) {
    const state = getPreviewState();
    const session = state.session;
    if (!session || settings.generationSwipePreviewEnabled === false) {
        return;
    }

    const data = event?.data;
    if (!data || typeof data !== 'object' || data.type !== GENERATION_SWIPE_IFRAME_SWIPE_MSG_TYPE) {
        return;
    }
    if (data.delta !== -1 && data.delta !== 1) {
        return;
    }

    const mesEl = getMessageElementById(session.mesId);
    if (!(mesEl instanceof HTMLElement)) {
        return;
    }

    const frameId = typeof data.frameId === 'string' ? data.frameId : '';
    let matched = false;
    if (frameId) {
        const iframes = mesEl.querySelectorAll('iframe[data-bbt-sbrg-frame-id]');
        for (const iframe of iframes) {
            if (iframe.getAttribute('data-bbt-sbrg-frame-id') === frameId) {
                if (!event.source || iframe.contentWindow === event.source) {
                    matched = true;
                    break;
                }
            }
        }
    } else if (event.source) {
        const iframes = mesEl.querySelectorAll('iframe');
        for (const iframe of iframes) {
            if (iframe.contentWindow === event.source) {
                matched = true;
                break;
            }
        }
    }

    if (!matched) {
        return;
    }

    navigatePreviewByDelta(data.delta);
}

function handleKeydownCapture(event) {
    const state = getPreviewState();
    const session = state.session;
    if (!session || settings.generationSwipePreviewEnabled === false) {
        return;
    }

    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
        return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
    }

    if (isEditableElement(document.activeElement) || isEditableElement(event.target)) {
        return;
    }

    if (document.querySelector('dialog[open], .popup[open]')) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    navigatePreviewByDelta(event.key === 'ArrowLeft' ? -1 : 1);
}

function handleClickCapture(event) {
    const state = getPreviewState();
    const session = state.session;
    if (!session || settings.generationSwipePreviewEnabled === false) {
        return;
    }

    const target = event.target instanceof Element ? event.target : null;
    if (!target) {
        return;
    }

    // 1. 状态条按钮点击
    const actionBtn = target.closest(`.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} [data-bbt-gsp-action]`);
    if (actionBtn instanceof HTMLElement) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();

        const action = actionBtn.dataset.bbtGspAction;
        if (action === 'prev') {
            navigatePreviewByDelta(-1);
        } else if (action === 'next') {
            navigatePreviewByDelta(1);
        } else if (action === 'return-live') {
            returnToLiveSwipe();
        } else if (action === 'commit-current') {
            void commitCurrentPreviewSwipeAfterGeneration();
        }
        return;
    }

    // 1.5 用户在预览态下点击目标楼层的铅笔编辑按钮时，先安全卸载预览节点还原真实 DOM，避免双 .mes_text / 残留状态栏
    const editBtn = target.closest('.mes_edit');
    if (editBtn instanceof HTMLElement) {
        const editMesEl = editBtn.closest('.mes[mesid]');
        if (editMesEl instanceof HTMLElement && Number(editMesEl.getAttribute('mesid')) === session.mesId) {
            teardownSession({ restoreCounter: true, refreshLiveDom: false });
        }
        return;
    }

    // 2. 拦截当前生成中楼层的原生 .swipe_left / .swipe_right 点击
    const swipeArrow = target.closest('.swipe_left, .swipe_right');
    if (!(swipeArrow instanceof HTMLElement)) {
        return;
    }

    const mesEl = swipeArrow.closest('.mes[mesid]');
    if (!(mesEl instanceof HTMLElement)) {
        return;
    }

    const mesId = Number(mesEl.getAttribute('mesid'));
    if (mesId !== session.mesId) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    if (swipeArrow.classList.contains('swipe_left')) {
        navigatePreviewByDelta(-1);
    } else {
        navigatePreviewByDelta(1);
    }
}

function installGenerationSwipePreview() {
    const state = getPreviewState();
    if (state.installed) {
        return;
    }

    const eventSource = scriptModule.eventSource || getStContext()?.eventSource;
    const eventTypes = scriptModule.event_types || getStContext()?.event_types;
    if (!eventSource || typeof eventSource.on !== 'function' || !eventTypes) {
        return;
    }

    const addEvent = (eventName, handler) => {
        if (!eventName) return;
        eventSource.on(eventName, handler);
        state.eventHandlers.push({ eventName, handler });
    };

    addEvent(eventTypes.GENERATION_STARTED, (type, options, dryRun) => {
        handleGenerationStarted(type, options, dryRun);
    });
    addEvent(eventTypes.STREAM_TOKEN_RECEIVED, () => {
        handleStreamTokenOrMessageRendered();
    });
    addEvent(eventTypes.CHARACTER_MESSAGE_RENDERED, (mesId) => {
        handleStreamTokenOrMessageRendered(mesId);
    });
    addEvent(eventTypes.GENERATION_ENDED, () => {
        handleGenerationFinished(false);
    });
    addEvent(eventTypes.GENERATION_STOPPED, () => {
        handleGenerationFinished(true);
    });
    addEvent(eventTypes.CHAT_CHANGED, () => {
        teardownSession({ restoreCounter: false, refreshLiveDom: false });
    });
    addEvent(eventTypes.CHAT_LOADED, () => {
        teardownSession({ restoreCounter: false, refreshLiveDom: false });
    });
    addEvent(eventTypes.MESSAGE_DELETED, () => {
        teardownSession({ restoreCounter: false, refreshLiveDom: false });
    });
    addEvent(eventTypes.MESSAGE_EDITED, (mesId) => {
        const current = getPreviewState().session;
        if (current && Number(mesId) === current.mesId) {
            teardownSession({ restoreCounter: true, refreshLiveDom: false });
        }
    });

    state.clickCaptureHandler = (event) => handleClickCapture(event);
    state.touchStartHandler = (event) => handleTouchStart(event);
    state.touchEndHandler = (event) => handleTouchEnd(event);
    state.touchCancelHandler = () => handleTouchCancel();
    state.swipedEventCaptureHandler = (event) => handleSwipedEventCapture(event);
    state.keydownCaptureHandler = (event) => handleKeydownCapture(event);
    state.iframeSwipeMessageHandler = (event) => handleIframeSwipeMessage(event);

    document.addEventListener('click', state.clickCaptureHandler, true);
    document.addEventListener('touchstart', state.touchStartHandler, { capture: true, passive: true });
    document.addEventListener('touchend', state.touchEndHandler, { capture: true, passive: true });
    document.addEventListener('touchcancel', state.touchCancelHandler, { capture: true, passive: true });
    document.addEventListener('swiped-left', state.swipedEventCaptureHandler, true);
    document.addEventListener('swiped-right', state.swipedEventCaptureHandler, true);
    document.addEventListener('keydown', state.keydownCaptureHandler, true);
    window.addEventListener('message', state.iframeSwipeMessageHandler);
    state.installed = true;
}

function uninstallGenerationSwipePreview() {
    const state = getPreviewState();
    teardownSession({ restoreCounter: true, refreshLiveDom: false });

    if (state.clickCaptureHandler) {
        document.removeEventListener('click', state.clickCaptureHandler, true);
        state.clickCaptureHandler = null;
    }
    if (state.touchStartHandler) {
        document.removeEventListener('touchstart', state.touchStartHandler, { capture: true });
        state.touchStartHandler = null;
    }
    if (state.touchEndHandler) {
        document.removeEventListener('touchend', state.touchEndHandler, { capture: true });
        state.touchEndHandler = null;
    }
    if (state.touchCancelHandler) {
        document.removeEventListener('touchcancel', state.touchCancelHandler, { capture: true });
        state.touchCancelHandler = null;
    }
    if (state.swipedEventCaptureHandler) {
        document.removeEventListener('swiped-left', state.swipedEventCaptureHandler, true);
        document.removeEventListener('swiped-right', state.swipedEventCaptureHandler, true);
        state.swipedEventCaptureHandler = null;
    }
    if (state.keydownCaptureHandler) {
        document.removeEventListener('keydown', state.keydownCaptureHandler, true);
        state.keydownCaptureHandler = null;
    }
    if (state.iframeSwipeMessageHandler) {
        window.removeEventListener('message', state.iframeSwipeMessageHandler);
        state.iframeSwipeMessageHandler = null;
    }

    const eventSource = scriptModule.eventSource || getStContext()?.eventSource;
    for (const entry of state.eventHandlers || []) {
        eventSource?.removeListener?.(entry.eventName, entry.handler);
    }
    state.eventHandlers = [];
    unshieldAllStreamingProcessors();
    document.getElementById(BG_SINK_ID)?.remove();
    state.installed = false;
}

function applyGenerationSwipePreview() {
    const enabled = isGenerationSwipePreviewActive();
    ensureGenerationSwipePreviewStyle(enabled);

    if (enabled) {
        installGenerationSwipePreview();
    } else {
        uninstallGenerationSwipePreview();
    }
}

export {
    applyGenerationSwipePreview,
    teardownSession as resetGenerationSwipePreviewSession,
};
