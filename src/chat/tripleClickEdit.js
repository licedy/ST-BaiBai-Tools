import * as scriptModule from '@sillytavern/script';
import { callGenericPopup, POPUP_TYPE } from '@sillytavern/scripts/popup';
import {
    GENERATION_SWIPE_PREVIEW_BAR_CLASS,
    GENERATION_SWIPE_PREVIEW_HOST_CLASS,
    MESSAGE_EDIT_BOTTOM_ACTIONS_RELEVANT_SELECTOR,
    STATUS_BAR_RENDER_GUARD_SHELL_CLASS,
    STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS,
} from './constants.js';
import { ensureMobileMessageEditCaretVisible } from './mobileKeyboard.js';
import {
    applyEditedTextToMessageObject,
    applyRawRangeReplacement,
    findBestRawSegmentRange,
    stripZeroWidth,
} from './paragraphEditCore.js';
import { extensionState, LOG_PREFIX, settings } from './state.js';

const PARAGRAPH_EDIT_STYLE_ID = 'bai_bai_toolkit_paragraph_edit_style';
const PARAGRAPH_EDIT_STATE_KEY = '__baiBaiToolkitParagraphEditState';
const TRIPLE_TAP_DELAY_MS = 500;
const MAX_TAP_DISTANCE_PX = 30;
const MAX_MOVE_DISTANCE_PX = 15;
const TOUCH_SYNTHETIC_CLICK_GUARD_MS = 700;

function getParagraphEditState() {
    return extensionState[PARAGRAPH_EDIT_STATE_KEY] ??= {
        tapCount: 0,
        tapTimer: null,
        lastTapX: 0,
        lastTapY: 0,
        lastTouchTriggerAt: 0,
        editingPopupOpen: false,
        deferredSavePending: false,
        deferredSaveHooked: false,
    };
}

function ensureParagraphEditStyle(enabled) {
    const existing = document.getElementById(PARAGRAPH_EDIT_STYLE_ID);
    if (!enabled) {
        existing?.remove();
        return;
    }
    if (existing) {
        return;
    }

    const style = document.createElement('style');
    style.id = PARAGRAPH_EDIT_STYLE_ID;
    style.textContent = `
.popup--animation-fast > * > textarea,
.popup > * > textarea {
    min-height: 72px !important;
    field-sizing: content !important;
    resize: vertical !important;
}
#chat .mes_text hr {
    cursor: pointer;
    position: relative;
}
#chat .mes_text hr::after {
    content: "";
    position: absolute;
    top: -15px;
    bottom: -15px;
    left: 0;
    right: 0;
}
`;
    document.head.append(style);
}

function applyMessageTripleClickEdit() {
    const chatElement = document.getElementById('chat');
    if (!chatElement) return;

    chatElement.removeEventListener('click', handleMessageTripleClickEdit);
    chatElement.removeEventListener('touchstart', handleParagraphTouchStart);
    chatElement.removeEventListener('touchmove', handleParagraphTouchMove);

    const doubleEnabled = Boolean(settings.messageDoubleClickEditEnabled);
    const tripleEnabled = Boolean(settings.messageTripleClickEditEnabled);

    ensureParagraphEditStyle(tripleEnabled);

    if (doubleEnabled || tripleEnabled) {
        chatElement.addEventListener('click', handleMessageTripleClickEdit);
    }
    if (tripleEnabled) {
        chatElement.addEventListener('touchstart', handleParagraphTouchStart, { passive: true });
        chatElement.addEventListener('touchmove', handleParagraphTouchMove, { passive: true });
    } else {
        resetTouchTapState();
    }
}

function resetTouchTapState() {
    const state = getParagraphEditState();
    state.tapCount = 0;
    if (state.tapTimer) {
        clearTimeout(state.tapTimer);
        state.tapTimer = null;
    }
}

function isIgnoredParagraphClickTarget(target) {
    if (!(target instanceof Element)) {
        return true;
    }
    if (target.closest(MESSAGE_EDIT_BOTTOM_ACTIONS_RELEVANT_SELECTOR)) {
        return true;
    }
    if (target.closest(`.${STATUS_BAR_RENDER_GUARD_SHELL_CLASS}, .${STATUS_BAR_RENDER_GUARD_UNHIDDEN_FRAME_CLASS}`)) {
        return true;
    }
    if (target.closest(`.${GENERATION_SWIPE_PREVIEW_BAR_CLASS}, .${GENERATION_SWIPE_PREVIEW_HOST_CLASS}, [data-bbt-gsp-hist-text="true"]`)) {
        return true;
    }
    if (target.closest('button, a, input, select, textarea, summary, .mes_button, .menu_button')) {
        return true;
    }
    return false;
}

function handleParagraphTouchStart(event) {
    if (!settings.messageTripleClickEditEnabled) {
        return;
    }
    if (!(event.target instanceof Element) || !event.target.closest('.mes_text') || isIgnoredParagraphClickTarget(event.target)) {
        resetTouchTapState();
        return;
    }
    if (event.touches?.length !== 1) {
        resetTouchTapState();
        return;
    }

    const touch = event.touches[0];
    const curX = touch.clientX;
    const curY = touch.clientY;
    const state = getParagraphEditState();

    if (state.tapCount > 0) {
        const dist = Math.hypot(curX - state.lastTapX, curY - state.lastTapY);
        if (dist > MAX_TAP_DISTANCE_PX) {
            state.tapCount = 0;
        }
    }

    state.tapCount += 1;
    state.lastTapX = curX;
    state.lastTapY = curY;

    if (state.tapCount >= 3) {
        resetTouchTapState();
        state.lastTouchTriggerAt = Date.now();
        void openParagraphEditorForEvent(event, { clientX: curX, clientY: curY });
    } else {
        if (state.tapTimer) {
            clearTimeout(state.tapTimer);
        }
        state.tapTimer = setTimeout(() => {
            state.tapCount = 0;
            state.tapTimer = null;
        }, TRIPLE_TAP_DELAY_MS);
    }
}

function handleParagraphTouchMove(event) {
    const state = getParagraphEditState();
    if (state.tapCount === 0) {
        return;
    }
    const touch = event.touches?.[0];
    if (!touch) {
        return;
    }

    const moveDist = Math.hypot(touch.clientX - state.lastTapX, touch.clientY - state.lastTapY);
    if (moveDist > MAX_MOVE_DISTANCE_PX) {
        resetTouchTapState();
    }
}

function handleMessageTripleClickEdit(e) {
    if (!isMessageClickEditTrigger(e) || !(e.target instanceof Element)) {
        return;
    }

    if (e.target.closest(MESSAGE_EDIT_BOTTOM_ACTIONS_RELEVANT_SELECTOR)) {
        return;
    }

    if (document.querySelector('#chat #curEditTextarea')) {
        return;
    }

    // 三击编辑楼层：启用段落精准编辑（移动端由 touchstart 防滑屏触发，桌面端由 detail === 3 触发）
    if (settings.messageTripleClickEditEnabled && e.detail === 3) {
        const state = getParagraphEditState();
        if (Date.now() - state.lastTouchTriggerAt < TOUCH_SYNTHETIC_CLICK_GUARD_MS) {
            return;
        }
        if (isIgnoredParagraphClickTarget(e.target)) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        void openParagraphEditorForEvent(e);
        return;
    }

    // 双击编辑楼层：保留原生整楼编辑 + 光标定位
    if (!settings.messageDoubleClickEditEnabled || e.detail !== 2) {
        return;
    }

    const mesText = e.target.closest('.mes_text');
    if (!(mesText instanceof HTMLElement)) {
        return;
    }

    const mes = mesText.closest('.mes[mesid]');
    if (!(mes instanceof HTMLElement)) {
        return;
    }

    const editBtn = mes.querySelector('.mes_button.mes_edit');
    if (!(editBtn instanceof HTMLElement)) {
        return;
    }

    const caretOffset = getMessageTripleClickRawCaretOffset(e, mes, mesText);
    editBtn.click();

    if (Number.isInteger(caretOffset)) {
        scheduleMessageTripleClickEditorCaret(mes, caretOffset);
    }

    const selection = window.getSelection();
    if (selection) {
        selection.removeAllRanges();
    }
}

function isMessageClickEditTrigger(event) {
    return Boolean(
        (settings.messageDoubleClickEditEnabled && event.detail === 2)
        || (settings.messageTripleClickEditEnabled && event.detail === 3),
    );
}

function isAnyGenerationActive() {
    const processor = scriptModule.streamingProcessor;
    if (processor && !processor.isFinished && !processor.isStopped) {
        return true;
    }
    if (typeof scriptModule.isGenerating === 'function') {
        try {
            return Boolean(scriptModule.isGenerating());
        } catch {
            return false;
        }
    }
    return false;
}

function isFloorActivelyStreaming(mesId) {
    const processor = scriptModule.streamingProcessor;
    if (!processor || processor.isFinished || processor.isStopped) {
        return false;
    }
    return Number(processor.messageId) === mesId;
}

function ensureDeferredSaveHook() {
    const state = getParagraphEditState();
    if (state.deferredSaveHooked) {
        return;
    }
    const eventSource = scriptModule.eventSource;
    const eventTypes = scriptModule.event_types;
    if (!eventSource || typeof eventSource.on !== 'function' || !eventTypes) {
        return;
    }

    const flushSave = () => {
        if (!state.deferredSavePending) {
            return;
        }
        state.deferredSavePending = false;
        setTimeout(() => {
            if (typeof scriptModule.saveChatConditional === 'function') {
                void scriptModule.saveChatConditional();
            }
        }, 120);
    };

    for (const ev of [eventTypes.GENERATION_ENDED, eventTypes.GENERATION_STOPPED]) {
        if (ev) {
            eventSource.on(ev, flushSave);
        }
    }
    state.deferredSaveHooked = true;
}

function getCleanElementText(el) {
    if (!(el instanceof Element)) {
        return '';
    }
    const clone = el.cloneNode(true);
    if (clone instanceof Element) {
        for (const junk of clone.querySelectorAll('style, script, noscript, svg, button')) {
            junk.remove();
        }
    }
    return stripZeroWidth(clone.textContent || '');
}

function getClickedLineFromTextNode(textNode, offset) {
    if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
        return '';
    }
    const parentTag = textNode.parentElement?.tagName?.toLowerCase() || '';
    if (parentTag === 'style' || parentTag === 'script') {
        return '';
    }
    const textContent = textNode.textContent || '';
    let lineStart = Math.min(offset, textContent.length);
    while (lineStart > 0 && textContent[lineStart - 1] !== '\n') {
        lineStart -= 1;
    }
    let lineEnd = Math.min(offset, textContent.length);
    while (lineEnd < textContent.length && textContent[lineEnd] !== '\n') {
        lineEnd += 1;
    }
    return stripZeroWidth(textContent.slice(lineStart, lineEnd));
}

function getClickedParagraphText(event, element, mesTextEl, pointerOverride = null) {
    const pointer = pointerOverride || getMessageTripleClickPointer(event);

    if (pointer && Number.isFinite(pointer.clientX) && Number.isFinite(pointer.clientY)) {
        const range = getCaretRangeFromPoint(pointer.clientX, pointer.clientY);
        if (range && range.startContainer?.nodeType === Node.TEXT_NODE && isRangeInsideElement(range, mesTextEl)) {
            const clickedLine = getClickedLineFromTextNode(range.startContainer, range.startOffset);
            if (clickedLine) {
                return clickedLine;
            }
        }
    }

    const sel = window.getSelection?.();
    if (sel && sel.anchorNode && mesTextEl.contains(sel.anchorNode) && sel.anchorNode.nodeType === Node.TEXT_NODE) {
        const lineFromSel = getClickedLineFromTextNode(sel.anchorNode, sel.anchorOffset || 0);
        if (lineFromSel) {
            return lineFromSel;
        }
    }

    const codeEl = element.closest('pre, code');
    if (codeEl && mesTextEl.contains(codeEl)) {
        const codeText = getCleanElementText(codeEl);
        if (codeText) {
            return codeText;
        }
    }

    const tagName = element.tagName?.toLowerCase() || '';
    const isWholeContainer = element === mesTextEl
        || tagName === 'content'
        || element.querySelectorAll('p').length > 2;

    if (!isWholeContainer) {
        const cleanElText = getCleanElementText(element);
        if (cleanElText) {
            return cleanElText;
        }
    }

    return '';
}

function getClickedCardCleanText(targetEl, mesTextEl) {
    if (!(targetEl instanceof Element) || !(mesTextEl instanceof Element)) {
        return '';
    }
    let cardEl = targetEl;
    while (cardEl && cardEl !== mesTextEl && cardEl.parentElement !== mesTextEl) {
        if (cardEl.tagName?.toLowerCase() === 'content') {
            break;
        }
        cardEl = cardEl.parentElement;
    }
    if (cardEl && cardEl !== mesTextEl && cardEl.tagName?.toLowerCase() !== 'content') {
        const text = getCleanElementText(cardEl);
        if (text && text.length < 600) {
            return text;
        }
    }
    return '';
}

async function openParagraphEditorForEvent(event, pointerOverride = null) {
    const state = getParagraphEditState();
    if (state.editingPopupOpen) {
        return;
    }

    const targetEl = event.target instanceof Element ? event.target : null;
    if (!targetEl) {
        return;
    }

    const mesTextEl = targetEl.closest('.mes_text');
    const mesEl = mesTextEl?.closest('.mes[mesid]');
    if (!(mesTextEl instanceof HTMLElement) || !(mesEl instanceof HTMLElement)) {
        return;
    }

    if (document.querySelector('#chat #curEditTextarea')) {
        return;
    }

    const mesId = Number(mesEl.getAttribute('mesid'));
    const chatList = Array.isArray(scriptModule.chat) ? scriptModule.chat : (globalThis.SillyTavern?.getContext?.()?.chat || []);
    const message = Number.isInteger(mesId) && mesId >= 0 ? chatList[mesId] : null;
    if (!message) {
        return;
    }

    // 正在流式输出的那一层本身无法边吐字边改（下个 token 会直接覆盖）
    if (isFloorActivelyStreaming(mesId)) {
        toastr?.info?.('当前楼层正在流式生成中，请等生成结束后再编辑', '三击段落编辑');
        return;
    }

    const rawText = String(message.mes ?? '');
    if (!rawText) {
        return;
    }

    const chatEl = document.getElementById('chat');
    const scrollTopBefore = chatEl ? chatEl.scrollTop : 0;

    // 记录所有展开的 details 索引，确保刷新后准确恢复折叠状态
    const openDetailIndices = [];
    const detailsListBefore = mesTextEl.querySelectorAll('details');
    detailsListBefore.forEach((el, idx) => {
        if (el.hasAttribute('open') || el.open) {
            openDetailIndices.push(idx);
        }
    });

    const isHr = targetEl.tagName?.toLowerCase() === 'hr';
    const isCodeBlock = Boolean(targetEl.closest('pre, code'));
    const clickedDetails = targetEl.closest('details');
    const preferInsideThink = Boolean(
        clickedDetails && (
            clickedDetails.classList.contains('mes_reasoning_details')
            || /think|思维|思考/i.test(clickedDetails.querySelector('summary')?.textContent || '')
        ),
    );

    const clickedRenderedText = isHr ? '' : getClickedParagraphText(event, targetEl, mesTextEl, pointerOverride);
    if (!isHr && !clickedRenderedText) {
        return;
    }

    const fakePointerEvent = pointerOverride
        ? { clientX: pointerOverride.clientX, clientY: pointerOverride.clientY }
        : event;
    const expectedRawOffset = getMessageTripleClickRawCaretOffset(fakePointerEvent, mesEl, mesTextEl);
    const cardCleanText = getClickedCardCleanText(targetEl, mesTextEl);

    const matchedRange = findBestRawSegmentRange(rawText, clickedRenderedText, {
        cardCleanText,
        isCodeBlock,
        isHr,
        expectedRawOffset,
        preferInsideThink,
    });

    if (!matchedRange) {
        toastr?.info?.('未定位到对应原文段落，已取消编辑', '三击段落编辑');
        return;
    }

    // 清除三击产生的文本选中高亮
    window.getSelection?.()?.removeAllRanges?.();

    state.editingPopupOpen = true;
    let editedText;
    try {
        editedText = await callGenericPopup('编辑段落内容', POPUP_TYPE.INPUT, matchedRange.text, {
            okButton: '确认',
            cancelButton: '取消',
            rows: Math.min(14, Math.max(4, matchedRange.text.split('\n').length + 1)),
            allowVerticalScrolling: true,
        });
    } catch (error) {
        console.error(`${LOG_PREFIX} 段落编辑弹窗异常`, error);
        return;
    } finally {
        state.editingPopupOpen = false;
    }

    if (editedText === undefined || editedText === null || editedText === false) {
        return;
    }

    const nextSegmentText = String(editedText);
    if (nextSegmentText === matchedRange.text) {
        return;
    }

    // 二次校验当前内存文本未在弹窗期间被外部覆盖
    const latestRawText = String(message.mes ?? '');
    let finalText = applyRawRangeReplacement(latestRawText, matchedRange, nextSegmentText);
    if (finalText === null) {
        const reMatched = findBestRawSegmentRange(latestRawText, clickedRenderedText, {
            cardCleanText,
            isCodeBlock,
            isHr,
            expectedRawOffset,
            preferInsideThink,
        });
        if (!reMatched) {
            toastr?.warning?.('该楼层内容已变化，未能安全写回，请重试', '三击段落编辑');
            return;
        }
        finalText = applyRawRangeReplacement(latestRawText, reMatched, nextSegmentText);
    }
    if (finalText === null) {
        return;
    }

    try {
        // 同步更新 mes 与当前激活 swipe，杜绝刷新后回退成旧文本
        applyEditedTextToMessageObject(message, finalText);

        if (typeof scriptModule.updateMessageBlock === 'function') {
            scriptModule.updateMessageBlock(mesId, message);
        } else {
            const ctx = globalThis.SillyTavern?.getContext?.();
            ctx?.updateMessageBlock?.(mesId, message);
        }

        // 通知宿主与扩展（酒馆助手、状态栏等）楼层已编辑更新
        const eventSource = scriptModule.eventSource;
        const eventTypes = scriptModule.event_types;
        if (eventSource && typeof eventSource.emit === 'function' && eventTypes) {
            if (eventTypes.MESSAGE_EDITED) {
                void eventSource.emit(eventTypes.MESSAGE_EDITED, mesId);
            }
            if (eventTypes.MESSAGE_UPDATED) {
                void eventSource.emit(eventTypes.MESSAGE_UPDATED, mesId);
            }
        }

        // 若底部另有楼层正在流式，先保持内存与 DOM 生效并在流式结束后自动补存盘；否则立刻存盘
        if (isAnyGenerationActive()) {
            ensureDeferredSaveHook();
            state.deferredSavePending = true;
        } else if (typeof scriptModule.saveChatConditional === 'function') {
            await scriptModule.saveChatConditional();
        }

        const restoreFoldingAndScroll = () => {
            const updatedMesText = document.querySelector(`#chat .mes[mesid="${mesId}"] .mes_text`);
            if (updatedMesText && openDetailIndices.length > 0) {
                const updatedDetails = updatedMesText.querySelectorAll('details');
                for (const idx of openDetailIndices) {
                    const detailEl = updatedDetails[idx];
                    if (detailEl) {
                        detailEl.setAttribute('open', '');
                        detailEl.open = true;
                    }
                }
            }
            if (chatEl) {
                chatEl.scrollTop = scrollTopBefore;
            }
        };

        restoreFoldingAndScroll();
        setTimeout(restoreFoldingAndScroll, 50);
        setTimeout(restoreFoldingAndScroll, 150);
    } catch (error) {
        console.error(`${LOG_PREFIX} 段落编辑保存失败`, error);
        toastr?.error?.('段落保存失败，请查看控制台日志', '三击段落编辑');
    }
}

function getMessageTripleClickRawCaretOffset(event, mes, mesText) {
    const messageId = Number(mes.getAttribute('mesid'));
    const rawText = Number.isInteger(messageId) && messageId >= 0
        ? scriptModule.chat?.[messageId]?.mes
        : null;

    if (typeof rawText !== 'string' || rawText.length === 0) {
        return null;
    }

    const pointer = getMessageTripleClickPointer(event);
    if (!pointer) {
        return null;
    }

    const caretRange = getCaretRangeFromPoint(pointer.clientX, pointer.clientY);
    if (!caretRange || !isRangeInsideElement(caretRange, mesText)) {
        return null;
    }

    const renderedText = mesText.textContent || '';
    if (!renderedText) {
        return null;
    }

    const renderedOffset = getRangeTextOffset(mesText, caretRange);
    if (!Number.isInteger(renderedOffset)) {
        return null;
    }

    const clickedTextInfo = getCaretTextNodeInfo(caretRange);
    return mapRenderedMessageOffsetToRawOffset(rawText, renderedText, renderedOffset, clickedTextInfo)
        ?? estimateRawCaretOffsetByRenderedRatio(rawText, renderedText, renderedOffset);
}

function getMessageTripleClickPointer(event) {
    const touch = event.changedTouches?.[0] || event.touches?.[0];
    if (touch && Number.isFinite(touch.clientX) && Number.isFinite(touch.clientY)) {
        return touch;
    }

    if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        return event;
    }

    return null;
}

function getCaretRangeFromPoint(clientX, clientY) {
    if (typeof document.caretRangeFromPoint === 'function') {
        return document.caretRangeFromPoint(clientX, clientY);
    }

    if (typeof document.caretPositionFromPoint === 'function') {
        const position = document.caretPositionFromPoint(clientX, clientY);
        if (position) {
            const range = document.createRange();
            range.setStart(position.offsetNode, position.offset);
            range.setEnd(position.offsetNode, position.offset);
            return range;
        }
    }

    return null;
}

function isRangeInsideElement(range, element) {
    const container = range.startContainer;
    return container === element || element.contains(container);
}

function getRangeTextOffset(container, range) {
    try {
        const prefixRange = document.createRange();
        prefixRange.selectNodeContents(container);
        prefixRange.setEnd(range.startContainer, range.startOffset);
        return prefixRange.toString().length;
    } catch {
        return null;
    }
}

function getCaretTextNodeInfo(range) {
    if (range.startContainer?.nodeType !== Node.TEXT_NODE) {
        return null;
    }

    return {
        text: range.startContainer.textContent || '',
        offset: Math.max(0, Math.min(range.startOffset, (range.startContainer.textContent || '').length)),
    };
}

function mapRenderedMessageOffsetToRawOffset(rawText, renderedText, renderedOffset, clickedTextInfo = null) {
    const rawProjection = buildRawMessageTextProjection(rawText);
    const rawComparable = buildComparableTextIndex(rawProjection.text, rawProjection.offsets);
    const renderedComparable = buildComparableTextIndex(renderedText);
    const renderedComparableOffset = getComparableOffsetBeforeSourceOffset(renderedComparable, renderedOffset);

    if (!rawComparable.text || !renderedComparable.text) {
        return null;
    }

    if (rawComparable.text === renderedComparable.text) {
        return getRawOffsetForComparableOffset(rawComparable, rawText, renderedComparableOffset);
    }

    const contextOffset = findRawOffsetByComparableContext(
        rawComparable,
        rawText,
        renderedComparable,
        renderedComparableOffset,
    );

    if (Number.isInteger(contextOffset)) {
        return contextOffset;
    }

    const clickedTextOffset = findRawOffsetByClickedText(
        rawComparable,
        rawText,
        clickedTextInfo,
        renderedComparable,
        renderedComparableOffset,
    );

    if (Number.isInteger(clickedTextOffset)) {
        return clickedTextOffset;
    }

    return null;
}

function estimateRawCaretOffsetByRenderedRatio(rawText, renderedText, renderedOffset) {
    if (!renderedText.length) {
        return null;
    }

    return Math.max(0, Math.min(rawText.length, Math.round(rawText.length * renderedOffset / renderedText.length)));
}

function buildRawMessageTextProjection(rawText) {
    const text = [];
    const offsets = [];
    let index = 0;
    let atLineStart = true;

    while (index < rawText.length) {
        if (atLineStart) {
            const fenceEnd = getMarkdownFenceLineEnd(rawText, index);
            if (Number.isInteger(fenceEnd)) {
                index = fenceEnd;
                atLineStart = true;
                continue;
            }

            const skippedIndex = skipMarkdownLinePrefix(rawText, index);
            if (skippedIndex > index) {
                index = skippedIndex;
                atLineStart = false;
                continue;
            }
        }

        const char = rawText[index];
        const nextChar = rawText[index + 1];

        if (char === '\n') {
            appendProjectedChar(text, offsets, char, index);
            index += 1;
            atLineStart = true;
            continue;
        }

        if (rawText.startsWith('<!--', index)) {
            const commentEnd = rawText.indexOf('-->', index + 4);
            index = commentEnd === -1 ? rawText.length : commentEnd + 3;
            atLineStart = false;
            continue;
        }

        if (char === '<') {
            const tagEnd = rawText.indexOf('>', index + 1);
            const tagText = tagEnd !== -1 ? rawText.slice(index, tagEnd + 1) : '';
            if (tagEnd !== -1 && isProjectedHtmlTag(tagText)) {
                if (/^<\s*br\b/i.test(tagText)) {
                    appendProjectedChar(text, offsets, '\n', index);
                }
                index = tagEnd + 1;
                atLineStart = false;
                continue;
            }
        }

        const entity = decodeHtmlEntityAt(rawText, index);
        if (entity) {
            appendProjectedChar(text, offsets, entity.text, index);
            index += entity.length;
            atLineStart = false;
            continue;
        }

        if (char === '!' && nextChar === '[') {
            const imageEnd = findMarkdownLinkEnd(rawText, index + 1);
            if (Number.isInteger(imageEnd)) {
                index = imageEnd;
                atLineStart = false;
                continue;
            }
        }

        if (char === '[') {
            const link = getMarkdownLinkParts(rawText, index);
            if (link) {
                appendProjectedRawRange(text, offsets, rawText, link.textStart, link.textEnd);
                index = link.end;
                atLineStart = false;
                continue;
            }
        }

        appendProjectedChar(text, offsets, char, index);
        index += 1;
        atLineStart = false;
    }

    return { text: text.join(''), offsets };
}

function appendProjectedRawRange(text, offsets, rawText, start, end) {
    for (let index = start; index < end; index++) {
        appendProjectedChar(text, offsets, rawText[index], index);
    }
}

function appendProjectedChar(text, offsets, char, rawOffset) {
    text.push(char);
    offsets.push(rawOffset);
}

function getMarkdownFenceLineEnd(rawText, index) {
    const lineEnd = getLineEnd(rawText, index);
    const line = rawText.slice(index, lineEnd);

    if (!/^[ \t]{0,3}(```+|~~~+)/.test(line)) {
        return null;
    }

    return lineEnd < rawText.length ? lineEnd + 1 : lineEnd;
}

function skipMarkdownLinePrefix(rawText, index) {
    const lineEnd = getLineEnd(rawText, index);
    const line = rawText.slice(index, lineEnd);
    let offset = 0;

    const quoteMatch = line.match(/^(?:[ \t]{0,3}>\s*)+/);
    if (quoteMatch) {
        offset += quoteMatch[0].length;
    }

    const rest = line.slice(offset);
    const headingMatch = rest.match(/^[ \t]{0,3}#{1,6}[ \t]+/);
    if (headingMatch) {
        return index + offset + headingMatch[0].length;
    }

    const listMatch = rest.match(/^[ \t]{0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/);
    if (listMatch) {
        return index + offset + listMatch[0].length;
    }

    return index + offset;
}

function getLineEnd(text, index) {
    const lineEnd = text.indexOf('\n', index);
    return lineEnd === -1 ? text.length : lineEnd;
}

function decodeHtmlEntityAt(text, index) {
    const namedEntities = {
        amp: '&',
        apos: "'",
        gt: '>',
        lt: '<',
        nbsp: ' ',
        quot: '"',
    };

    const match = text.slice(index, index + 16).match(/^&(#x[\da-f]+|#\d+|[a-z]+);/i);
    if (!match) {
        return null;
    }

    const token = match[1];
    let decoded = namedEntities[token.toLowerCase()];

    if (!decoded && token[0] === '#') {
        const codePoint = token[1]?.toLowerCase() === 'x'
            ? Number.parseInt(token.slice(2), 16)
            : Number.parseInt(token.slice(1), 10);
        if (Number.isFinite(codePoint)) {
            try {
                decoded = String.fromCodePoint(codePoint);
            } catch {
                decoded = null;
            }
        }
    }

    return decoded ? { text: decoded, length: match[0].length } : null;
}

function isProjectedHtmlTag(text) {
    return /^<\/?[a-z][\w:-]*(?:\s[^>]*)?\/?>$/i.test(text);
}

function getMarkdownLinkParts(rawText, index) {
    const textEnd = findUnescapedChar(rawText, ']', index + 1);
    if (textEnd === -1 || rawText[textEnd + 1] !== '(') {
        return null;
    }

    const linkEnd = findMarkdownLinkDestinationEnd(rawText, textEnd + 2);
    if (linkEnd === -1) {
        return null;
    }

    return {
        textStart: index + 1,
        textEnd,
        end: linkEnd + 1,
    };
}

function findMarkdownLinkEnd(rawText, index) {
    const parts = getMarkdownLinkParts(rawText, index);
    return parts ? parts.end : null;
}

function findMarkdownLinkDestinationEnd(rawText, index) {
    let depth = 0;

    for (let cursor = index; cursor < rawText.length; cursor++) {
        if (rawText[cursor] === '\\') {
            cursor += 1;
            continue;
        }

        if (rawText[cursor] === '(') {
            depth += 1;
            continue;
        }

        if (rawText[cursor] === ')') {
            if (depth === 0) {
                return cursor;
            }
            depth -= 1;
        }
    }

    return -1;
}

function findUnescapedChar(text, char, index) {
    for (let cursor = index; cursor < text.length; cursor++) {
        if (text[cursor] === '\\') {
            cursor += 1;
            continue;
        }

        if (text[cursor] === char) {
            return cursor;
        }
    }

    return -1;
}

function buildComparableTextIndex(text, rawOffsets = null) {
    const comparable = [];
    const comparableToRaw = [];
    const sourceToComparable = new Array(text.length + 1);

    for (let index = 0; index < text.length; index++) {
        sourceToComparable[index] = comparable.length;

        if (!isComparableMessageChar(text[index])) {
            continue;
        }

        comparable.push(normalizeComparableMessageChar(text[index]));
        comparableToRaw.push(rawOffsets?.[index] ?? index);
    }

    sourceToComparable[text.length] = comparable.length;

    return {
        text: comparable.join(''),
        comparableToRaw,
        sourceToComparable,
    };
}

function isComparableMessageChar(char) {
    return !/[\s`*_~]/.test(char);
}

function normalizeComparableMessageChar(char) {
    return char;
}

function getComparableOffsetBeforeSourceOffset(index, sourceOffset) {
    const clampedOffset = Math.max(0, Math.min(sourceOffset, index.sourceToComparable.length - 1));
    return index.sourceToComparable[clampedOffset] ?? 0;
}

function getRawOffsetForComparableOffset(rawComparable, rawText, comparableOffset) {
    if (comparableOffset <= 0) {
        return 0;
    }

    if (comparableOffset >= rawComparable.comparableToRaw.length) {
        return rawText.length;
    }

    return rawComparable.comparableToRaw[comparableOffset];
}

function findRawOffsetByComparableContext(rawComparable, rawText, renderedComparable, renderedComparableOffset) {
    for (const radius of [80, 48, 28, 16, 10]) {
        const start = Math.max(0, renderedComparableOffset - radius);
        const end = Math.min(renderedComparable.text.length, renderedComparableOffset + radius);
        const needle = renderedComparable.text.slice(start, end);

        if (needle.length < 6) {
            continue;
        }

        const matchIndex = findBestComparableOccurrence(
            rawComparable.text,
            needle,
            getExpectedComparableOffset(rawComparable, renderedComparable, renderedComparableOffset),
        );

        if (matchIndex !== -1) {
            return getRawOffsetForComparableOffset(
                rawComparable,
                rawText,
                matchIndex + (renderedComparableOffset - start),
            );
        }
    }

    return null;
}

function findRawOffsetByClickedText(rawComparable, rawText, clickedTextInfo, renderedComparable, renderedComparableOffset) {
    if (!clickedTextInfo?.text) {
        return null;
    }

    const clickedComparable = buildComparableTextIndex(clickedTextInfo.text);
    if (clickedComparable.text.length < 3) {
        return null;
    }

    const clickedComparableOffset = getComparableOffsetBeforeSourceOffset(clickedComparable, clickedTextInfo.offset);
    const matchIndex = findBestComparableOccurrence(
        rawComparable.text,
        clickedComparable.text,
        getExpectedComparableOffset(rawComparable, renderedComparable, renderedComparableOffset),
    );

    if (matchIndex === -1) {
        return null;
    }

    return getRawOffsetForComparableOffset(rawComparable, rawText, matchIndex + clickedComparableOffset);
}

function getExpectedComparableOffset(rawComparable, renderedComparable, renderedComparableOffset) {
    if (renderedComparable.text.length === 0) {
        return 0;
    }

    return Math.round(renderedComparableOffset / renderedComparable.text.length * rawComparable.text.length);
}

function findBestComparableOccurrence(haystack, needle, expectedIndex) {
    let bestIndex = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    let index = haystack.indexOf(needle);

    while (index !== -1) {
        const distance = Math.abs(index - expectedIndex);
        if (distance < bestDistance) {
            bestIndex = index;
            bestDistance = distance;
        }

        index = haystack.indexOf(needle, index + 1);
    }

    return bestIndex;
}

function scheduleMessageTripleClickEditorCaret(mes, rawOffset) {
    const messageId = Number(mes.getAttribute('mesid'));
    let attempts = 0;

    const tryApply = () => {
        attempts += 1;

        const editor = document.querySelector('#curEditTextarea');
        const editorMes = editor?.closest?.('.mes[mesid]');
        const editorMessageId = Number(editorMes?.getAttribute('mesid'));

        if (editor instanceof HTMLTextAreaElement && Number.isInteger(editorMessageId) && editorMessageId === messageId) {
            const initialValue = editor.value;
            applyMessageTripleClickEditorCaret(editor, rawOffset, initialValue);
            requestAnimationFrame(() => applyMessageTripleClickEditorCaret(editor, rawOffset, initialValue));
            setTimeout(() => applyMessageTripleClickEditorCaret(editor, rawOffset, initialValue), 60);
            setTimeout(() => applyMessageTripleClickEditorCaret(editor, rawOffset, initialValue), 180);
            return;
        }

        if (attempts < 20) {
            setTimeout(tryApply, 25);
        }
    };

    tryApply();
}

function applyMessageTripleClickEditorCaret(editor, rawOffset, initialValue) {
    if (!editor.isConnected || editor.value !== initialValue) {
        return;
    }

    const caretOffset = Math.max(0, Math.min(rawOffset, editor.value.length));

    try {
        editor.focus({ preventScroll: true });
    } catch {
        editor.focus();
    }

    editor.setSelectionRange(caretOffset, caretOffset);
    scrollMessageTripleClickEditorCaretIntoView(editor, caretOffset);
}

function scrollMessageTripleClickEditorCaretIntoView(editor, caretOffset) {
    if (editor instanceof HTMLTextAreaElement) {
        ensureMobileMessageEditCaretVisible(editor);
        return;
    }

    if (editor.scrollHeight <= editor.clientHeight || editor.value.length === 0) {
        return;
    }

    const targetTop = Math.round(
        (editor.scrollHeight - editor.clientHeight)
        * caretOffset
        / editor.value.length,
    );

    editor.scrollTop = Math.max(0, Math.min(targetTop, editor.scrollHeight - editor.clientHeight));
}

export {
    appendProjectedChar,
    appendProjectedRawRange,
    applyMessageTripleClickEdit,
    applyMessageTripleClickEditorCaret,
    buildComparableTextIndex,
    buildRawMessageTextProjection,
    decodeHtmlEntityAt,
    estimateRawCaretOffsetByRenderedRatio,
    findBestComparableOccurrence,
    findMarkdownLinkDestinationEnd,
    findMarkdownLinkEnd,
    findRawOffsetByClickedText,
    findRawOffsetByComparableContext,
    findUnescapedChar,
    getCaretRangeFromPoint,
    getCaretTextNodeInfo,
    getComparableOffsetBeforeSourceOffset,
    getExpectedComparableOffset,
    getLineEnd,
    getMarkdownFenceLineEnd,
    getMarkdownLinkParts,
    getMessageTripleClickPointer,
    getMessageTripleClickRawCaretOffset,
    getRangeTextOffset,
    getRawOffsetForComparableOffset,
    handleMessageTripleClickEdit,
    isComparableMessageChar,
    isMessageClickEditTrigger,
    isProjectedHtmlTag,
    isRangeInsideElement,
    mapRenderedMessageOffsetToRawOffset,
    normalizeComparableMessageChar,
    scheduleMessageTripleClickEditorCaret,
    scrollMessageTripleClickEditorCaretIntoView,
    skipMarkdownLinePrefix,
};
