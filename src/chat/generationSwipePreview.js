// 生成期间翻看历史 Swipe（生成翻页）模块
// 架构原则：纯视图层隔离预览。
// 生成进行中绝不修改 chat[mesId].swipe_id / mes / swipes，确保流式与非流式生成零干扰、零覆盖风险。
// 翻看历史页时仅视觉隐藏实时 .mes_text / .mes_reasoning_details，并在其后挂载独立预览容器；
// 随时可 0 延迟切回正在生成的最新页，生成结束后支持停留在当前阅读页并一键查看新回复或正式切换到该页。

import * as scriptModule from '@sillytavern/script';
import {
    GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS,
    GENERATION_SWIPE_PREVIEW_BAR_CLASS,
    GENERATION_SWIPE_PREVIEW_HOST_CLASS,
    GENERATION_SWIPE_PREVIEW_LIVE_HIDDEN_CLASS,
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
    cleanupFrontendBlocksInContainer,
    renderFrontendBlocksInContainer,
} from './statusBarRenderGuard.js';
import { extensionState, LOG_PREFIX, settings } from './state.js';

const GENERATION_SWIPE_IFRAME_SWIPE_MSG_TYPE = 'bai_bai_toolkit_gsp_iframe_swipe';

function getPreviewState() {
    return extensionState[GENERATION_SWIPE_PREVIEW_STATE_KEY] ??= {
        installed: false,
        session: null, // { mesId, messageRef, generationType, totalSwipes, liveIndex, viewIndex, pendingNewSlot, fallbackSwipe0, status: 'generating'|'finished'|'stopped', recheckTimers: [], liveTypography: null }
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
            const html = formatter(
                raw,
                message?.name ?? '',
                Boolean(message?.is_system),
                Boolean(message?.is_user),
                mesId,
            );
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

function captureLiveTypography(liveMesText, session) {
    if (!(liveMesText instanceof HTMLElement) || !session) {
        return;
    }
    if (liveMesText.classList.contains(GENERATION_SWIPE_PREVIEW_LIVE_HIDDEN_CLASS)) {
        return;
    }
    try {
        const cs = window.getComputedStyle(liveMesText);
        if (!cs) {
            return;
        }
        session.liveTypography = {
            fontFamily: cs.fontFamily,
            fontSize: cs.fontSize,
            lineHeight: cs.lineHeight,
            fontWeight: cs.fontWeight,
            letterSpacing: cs.letterSpacing,
            color: cs.color,
            textAlign: cs.textAlign,
            paddingTop: cs.paddingTop,
            paddingRight: cs.paddingRight,
            paddingBottom: cs.paddingBottom,
            paddingLeft: cs.paddingLeft,
        };
    } catch {
        // ignore
    }
}

function syncPreviewTypographyFromLive(previewTextEl, liveMesText, session) {
    if (!(previewTextEl instanceof HTMLElement)) {
        return;
    }
    if (!session?.liveTypography && liveMesText instanceof HTMLElement) {
        captureLiveTypography(liveMesText, session);
    }
    const typo = session?.liveTypography;
    if (!typo) {
        return;
    }
    const props = [
        'fontFamily',
        'fontSize',
        'lineHeight',
        'fontWeight',
        'letterSpacing',
        'color',
        'textAlign',
        'paddingTop',
        'paddingRight',
        'paddingBottom',
        'paddingLeft',
    ];
    for (const prop of props) {
        if (typo[prop]) {
            previewTextEl.style[prop] = typo[prop];
        }
    }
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
.${GENERATION_SWIPE_PREVIEW_LIVE_HIDDEN_CLASS} {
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
    gap: 6px 10px;
    margin: 6px 0 8px 0;
    padding: 6px 10px;
    border-radius: 7px;
    border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.18));
    background: var(--SmartThemeBlurTintColor, rgba(30, 32, 42, 0.55));
    font-size: 0.86em;
    line-height: 1.35;
    user-select: none;
    box-sizing: border-box;
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS}[data-mode="peeking"] {
    border-color: var(--SmartThemeQuoteColor, var(--SmartThemeBorderColor));
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} .bbt-gsp-status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1 1 160px;
    color: var(--SmartThemeBodyColor, inherit);
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} .bbt-gsp-dot {
    width: 8px;
    height: 8px;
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
    gap: 5px;
    flex-shrink: 0;
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} .bbt-gsp-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-height: 26px;
    padding: 2px 8px;
    border-radius: 5px;
    border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.22));
    background: rgba(128, 128, 145, 0.14);
    color: var(--SmartThemeBodyColor, inherit);
    font-size: 0.92em;
    cursor: pointer;
    line-height: 1.2;
    transition: background-color 0.15s ease, opacity 0.15s ease, border-color 0.15s ease;
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} .bbt-gsp-btn:hover:not(:disabled) {
    background: rgba(128, 128, 145, 0.28);
    border-color: var(--SmartThemeQuoteColor, var(--SmartThemeBorderColor));
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} .bbt-gsp-btn:disabled {
    opacity: 0.35;
    cursor: default;
}

.${GENERATION_SWIPE_PREVIEW_BAR_CLASS} .bbt-gsp-btn-primary {
    border-color: var(--SmartThemeQuoteColor, rgba(229, 169, 60, 0.65));
    background: rgba(229, 169, 60, 0.18);
    font-weight: 600;
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} {
    margin-top: 2px;
    word-break: break-word;
    overflow-wrap: anywhere;
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-reasoning-details {
    margin: 0 0 8px 0;
    padding: 6px 10px;
    border-radius: 6px;
    border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.14));
    background: rgba(128, 128, 145, 0.08);
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-reasoning-summary {
    cursor: pointer;
    font-size: 0.9em;
    opacity: 0.8;
    user-select: none;
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-reasoning-body {
    margin-top: 6px;
    font-size: 0.92em;
    opacity: 0.85;
    line-height: 1.5;
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-text {
    font-family: var(--mainFontFamily, inherit);
    font-size: var(--mainFontSize, inherit);
    color: var(--SmartThemeBodyColor, inherit);
    max-width: 100%;
    overflow-wrap: break-word;
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-text p:first-child {
    margin-top: 0;
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-text p:last-child {
    margin-bottom: 0;
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-text q {
    color: var(--SmartThemeQuoteColor, inherit);
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-text em {
    color: var(--SmartThemeEmColor, inherit);
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-text u {
    color: var(--SmartThemeUnderlineColor, inherit);
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-text blockquote {
    margin: 0.6em 0;
    padding: 0.25em 0.85em;
    border-left: 3px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.28));
    opacity: 0.92;
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-text pre {
    overflow-x: auto;
    max-width: 100%;
    border-radius: 6px;
    padding: 8px 10px;
    background: var(--SmartThemeBlurTintColor, rgba(0, 0, 0, 0.28));
    border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.14));
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-text code {
    font-family: var(--monoFontFamily, monospace);
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-text img {
    max-width: 100%;
    height: auto;
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-text hr {
    border: none;
    border-top: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.22));
    margin: 0.8em 0;
}

.${GENERATION_SWIPE_PREVIEW_HOST_CLASS} .bbt-gsp-preview-text table {
    max-width: 100%;
    border-collapse: collapse;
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

function getLiveNodes(mesEl) {
    if (!(mesEl instanceof HTMLElement)) {
        return { mesBlock: null, liveMesText: null, liveReasoningDetails: [] };
    }
    const mesBlock = mesEl.querySelector('.mes_block') || mesEl;
    // 取第一个（原生） .mes_text，预览容器永不使用 .mes_text 类名，彻底避免流式覆写冲突
    const liveMesText = mesBlock.querySelector(':scope > .mes_text') || mesEl.querySelector('.mes_text');
    const liveReasoningDetails = Array.from(mesBlock.querySelectorAll(':scope > .mes_reasoning_details, :scope > details.mes_reasoning_details'));
    return { mesBlock, liveMesText, liveReasoningDetails };
}

function clearSessionTimers(session) {
    if (!session || !Array.isArray(session.recheckTimers)) {
        return;
    }
    for (const timer of session.recheckTimers) {
        clearTimeout(timer);
    }
    session.recheckTimers = [];
}

function removePreviewHostSafely(el) {
    if (!(el instanceof HTMLElement)) {
        return;
    }
    cleanupFrontendBlocksInContainer(el);
    el.remove();
}

function cleanupDomForMessage(mesEl) {
    if (!(mesEl instanceof HTMLElement)) {
        return;
    }
    mesEl.classList.remove(GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS);
    mesEl.querySelectorAll(`.${GENERATION_SWIPE_PREVIEW_LIVE_HIDDEN_CLASS}`).forEach((el) => {
        el.classList.remove(GENERATION_SWIPE_PREVIEW_LIVE_HIDDEN_CLASS);
    });
    mesEl.querySelectorAll(`.${GENERATION_SWIPE_PREVIEW_HOST_CLASS}`).forEach((el) => {
        removePreviewHostSafely(el);
    });
    mesEl.querySelectorAll(`.${GENERATION_SWIPE_PREVIEW_BAR_CLASS}`).forEach((el) => {
        el.remove();
    });
    mesEl.querySelectorAll('.swipe_left, .swipe_right').forEach((el) => {
        el.classList.remove('bbt-gsp-arrow-disabled');
    });
}

function teardownSession({ restoreCounter = true } = {}) {
    const state = getPreviewState();
    const session = state.session;
    state.session = null;
    state.touchGesture = null;

    if (session) {
        clearSessionTimers(session);
        const mesEl = getMessageElementById(session.mesId);
        if (mesEl) {
            cleanupDomForMessage(mesEl);
            if (restoreCounter) {
                syncNativeCounterText(mesEl, session.mesId);
            }
        }
    }

    // 兜底清掉可能残留在其他楼层上的预览节点
    document.querySelectorAll(`#chat .${GENERATION_SWIPE_PREVIEW_HOST_CLASS}`).forEach((el) => {
        removePreviewHostSafely(el);
    });
    document.querySelectorAll(`#chat .${GENERATION_SWIPE_PREVIEW_BAR_CLASS}`).forEach((el) => {
        el.remove();
    });
    document.querySelectorAll(`#chat .${GENERATION_SWIPE_PREVIEW_LIVE_HIDDEN_CLASS}`).forEach((el) => {
        el.classList.remove(GENERATION_SWIPE_PREVIEW_LIVE_HIDDEN_CLASS);
    });
    document.querySelectorAll(`#chat .mes.${GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS}`).forEach((el) => {
        el.classList.remove(GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS);
        el.querySelectorAll('.swipe_left, .swipe_right').forEach((btn) => btn.classList.remove('bbt-gsp-arrow-disabled'));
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

    mesEl.classList.add(GENERATION_SWIPE_PREVIEW_ACTIVE_CLASS);

    const { mesBlock, liveMesText, liveReasoningDetails } = getLiveNodes(mesEl);
    if (!mesBlock || !liveMesText) {
        return;
    }

    // 趁 liveMesText 可见时采样真实排版样式，确保历史页视觉完全一致
    captureLiveTypography(liveMesText, session);

    const isPeeking = session.viewIndex !== session.liveIndex;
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

    // 1. 渲染或更新顶部状态条（放在原生 .mes_text / 思维链之前）
    let bar = mesEl.querySelector(`.${GENERATION_SWIPE_PREVIEW_BAR_CLASS}`);
    if (!(bar instanceof HTMLElement)) {
        bar = document.createElement('div');
        bar.className = GENERATION_SWIPE_PREVIEW_BAR_CLASS;
        bar.dataset.bbtGspBar = 'true';
        const anchor = liveReasoningDetails[0] || liveMesText;
        anchor.insertAdjacentElement('beforebegin', bar);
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
                ? `正在查看第 ${currentPageLabel} 页（第 ${livePageLabel} 页后台生成中…）`
                : `第 ${livePageLabel} 页生成中 · 可左/右滑或点击箭头翻看其他 ${session.totalSwipes - 1} 页`;
        } else if (session.status === 'finished') {
            statusText = `新回复（第 ${livePageLabel} 页）已生成完成，当前停留在第 ${currentPageLabel} 页`;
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

    // 2. 控制实时节点显隐 + 预览容器内容
    let previewHost = mesEl.querySelector(`.${GENERATION_SWIPE_PREVIEW_HOST_CLASS}`);

    if (!isPeeking) {
        liveMesText.classList.remove(GENERATION_SWIPE_PREVIEW_LIVE_HIDDEN_CLASS);
        for (const detailsEl of liveReasoningDetails) {
            detailsEl.classList.remove(GENERATION_SWIPE_PREVIEW_LIVE_HIDDEN_CLASS);
        }
        if (previewHost instanceof HTMLElement) {
            removePreviewHostSafely(previewHost);
        }
        return;
    }

    // 翻看历史页：视觉隐藏实时节点，后台继续静默更新
    liveMesText.classList.add(GENERATION_SWIPE_PREVIEW_LIVE_HIDDEN_CLASS);
    for (const detailsEl of liveReasoningDetails) {
        detailsEl.classList.add(GENERATION_SWIPE_PREVIEW_LIVE_HIDDEN_CLASS);
    }

    if (!(previewHost instanceof HTMLElement)) {
        previewHost = document.createElement('div');
        previewHost.className = GENERATION_SWIPE_PREVIEW_HOST_CLASS;
        previewHost.dataset.bbtGspHost = 'true';
        liveMesText.insertAdjacentElement('afterend', previewHost);
    }

    const renderKey = `${session.mesId}:${session.viewIndex}`;
    if (previewHost.dataset.renderKey !== renderKey) {
        cleanupFrontendBlocksInContainer(previewHost);

        const swipeData = extractHistoricalSwipeData(message, session.viewIndex, session.fallbackSwipe0);
        const bodyHtml = formatSwipeTextToHtml(swipeData.text, message, session.mesId);
        const reasoningHtml = formatReasoningToHtml(swipeData.reasoning);

        const parts = [];
        if (reasoningHtml) {
            parts.push(`
                <details class="bbt-gsp-preview-reasoning-details">
                    <summary class="bbt-gsp-preview-reasoning-summary">思考过程（历史第 ${session.viewIndex + 1} 页）</summary>
                    <div class="bbt-gsp-preview-reasoning-body">${reasoningHtml}</div>
                </details>
            `);
        }
        parts.push(`<div class="bbt-gsp-preview-text">${bodyHtml}</div>`);
        previewHost.innerHTML = parts.join('');
        previewHost.dataset.renderKey = renderKey;

        const previewTextEl = previewHost.querySelector('.bbt-gsp-preview-text');
        if (previewTextEl instanceof HTMLElement) {
            syncPreviewTypographyFromLive(previewTextEl, liveMesText, session);
            renderFrontendBlocksInContainer(previewTextEl, {
                mesId: session.mesId,
                enableSwipeBridge: true,
                swipeMsgType: GENERATION_SWIPE_IFRAME_SWIPE_MSG_TYPE,
            });
        }
    }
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

    // 若生成已结束且翻回了新生成的那一页，直接结束预览并恢复原生显示
    if (session.status !== 'generating' && session.viewIndex === session.liveIndex) {
        teardownSession({ restoreCounter: true });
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
        teardownSession({ restoreCounter: true });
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
        teardownSession({ restoreCounter: true });
        return;
    }

    const applied = applyCommittedSwipeToMessage(message, viewIndex);
    teardownSession({ restoreCounter: true });

    if (!applied) {
        return;
    }

    try {
        const ctx = getStContext();
        if (typeof scriptModule.updateMessageBlock === 'function') {
            scriptModule.updateMessageBlock(mesId, message);
        } else if (typeof ctx?.updateMessageBlock === 'function') {
            ctx.updateMessageBlock(mesId, message);
        }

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
    if (dryRun || settings.generationSwipePreviewEnabled === false) {
        return;
    }

    const state = getPreviewState();
    if (!isSupportedSwipePreviewGenerationType(type)) {
        // 普通发消息 / 冒充 / 静默生成：清理可能残留的“生成完成停留态”预览
        if (state.session) {
            teardownSession({ restoreCounter: true });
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
            teardownSession({ restoreCounter: true });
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
        if (state.session.viewIndex >= snapshot.totalSwipes) {
            state.session.viewIndex = snapshot.totalSwipes - 1;
        }
    } else {
        if (state.session) {
            teardownSession({ restoreCounter: true });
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
            liveTypography: null,
        };
    }

    renderSessionUi();

    // 部分酒馆版本在 GENERATION_STARTED 稍后几毫秒才推送空槽位或刷新按钮，做两次轻量复核
    const sessionRef = state.session;
    for (const delay of [60, 260]) {
        const timer = setTimeout(() => {
            if (state.session !== sessionRef) {
                return;
            }
            if (refreshSessionSnapshotFromMessage(sessionRef)) {
                renderSessionUi();
            }
        }, delay);
        sessionRef.recheckTimers.push(timer);
    }
}

function handleStreamTokenOrMessageRendered(renderedMesId) {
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

    // 实时同步隐藏状态，防止流式途中新挂载的思维链/重绘的 .mes_text 盖掉历史预览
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

    const isPeeking = session.viewIndex !== session.liveIndex;
    if (!isPeeking || settings.generationSwipePreviewAutoReturn === true) {
        teardownSession({ restoreCounter: true });
        return;
    }

    session.status = isStopped ? 'stopped' : 'finished';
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

    // 1. 生成翻页状态条按钮点击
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
        teardownSession({ restoreCounter: false });
    });
    addEvent(eventTypes.CHAT_LOADED, () => {
        teardownSession({ restoreCounter: false });
    });
    addEvent(eventTypes.MESSAGE_DELETED, () => {
        teardownSession({ restoreCounter: false });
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
    teardownSession({ restoreCounter: true });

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
    state.installed = false;
}

function applyGenerationSwipePreview() {
    const enabled = settings.generationSwipePreviewEnabled !== false;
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
