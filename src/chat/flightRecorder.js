/**
 * 后台全活动黑匣子录制器（Flight Recorder）运行时采集模块：
 * - 默认完全休眠（0 监听、0 原型包装、0 性能开销）；
 * - 用户点击「开始录制黑匣子」后：
 *   1) 自动盘点当前酒馆全部扩展插件、酒馆助手配置与脚本、全局/角色卡/预设正则规则（完全脱敏）；
 *   2) 拦截记录录制窗口内的全部 eventSource 事件时间线；
 *   3) 对 #chat 最新楼层（及编辑态楼层）的全部 DOM 写入（innerHTML / insertAdjacent* / appendChild / insertBefore / removeChild / classList）
 *      做毫秒级追踪与调用栈（Stack Trace）抓拍；
 *   4) 在状态栏数量从 1 跳变为 2（或打开铅笔编辑框）的精确瞬间自动冻结完整 DOM 快照与肇事函数调用栈；
 * - 用户点击「停止并导出」后 100% 恢复所有原生方法并支持一键下载 .txt 报告文件或复制到剪贴板。
 */
import * as scriptModule from '@sillytavern/script';
import { extension_settings, extensionNames } from '@sillytavern/scripts/extensions';
import { getScriptsByType, SCRIPT_TYPES } from '@sillytavern/scripts/extensions/regex/engine';
import { EXTENSION_VERSION } from '../features/constants.js';
import {
    analyzeRenderedStatusBarCopies,
    formatFlightRecorderReport,
    sanitizeStackTrace,
    summarizeRegexScript,
    summarizeTavernHelperEnvironment,
} from './flightRecorderCore.js';
import {
    buildLatestFloorsDomDiagnosticSnapshot,
    isManagedTauriTavernChatSurface,
} from './messageRefreshSafe.js';
import {
    extractCustomXmlStatusPayloads,
    normalizeCompactText,
} from './messageRefreshSafeCore.js';
import { extensionState, settings } from './state.js';

const RECORDER_STATE_KEY = '__baiBaiToolkitFlightRecorderState';
const MAX_TIMELINE_ENTRIES = 900;
const MAX_SNAPSHOTS = 8;

const STATUS_MARKER_SELECTOR = [
    'iframe:not(.bbt-sbrg-iframe)',
    '.TH-render',
    '[data-th-render]',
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
].join(', ');

const NATIVE_MES_BLOCK_SKIP_SELECTOR = [
    'textarea', 'style', 'script', 'link', '.ch_name', '.mes_reasoning_details',
    '.mes_reasoning_header', '.mes_reasoning', '.mes_text', '.mes_edit_buttons',
    '.mes_buttons', '.extraMesButtons', '.mes_bias', '.mes_media', '.mes_img_container',
    '.mes_file_container', '.mes_edit_bottom_actions', '.bai-bai-toolkit-message-edit-bottom-actions',
    '.bbt-gsp-bar', '.bbt-mps-wrap', '.bbt-sbrg-shell', '.bbt-sbrg-unhidden-frame',
].join(', ');

function getRecorderState() {
    return extensionState[RECORDER_STATE_KEY] ??= {
        active: false,
        startedAtMs: 0,
        startedAtIso: '',
        endedAtIso: '',
        durationMs: 0,
        environment: null,
        timeline: [],
        snapshots: [],
        lastReportText: '',
        lastStatusCountByMesId: new Map(),
        capturedFirstDuplicateMesIds: new Set(),
        capturedEditSnapshotMesIds: new Set(),
        streamTokenTickCount: 0,
        lastStreamTokenLoggedAt: 0,
        lastRawTagCount: 0,
        restorers: [],
        chatObserver: null,
        reentrancyDepth: 0,
        onStateChangeCallbacks: new Set(),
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

function elapsedMs(state) {
    return Math.max(0, Date.now() - (state.startedAtMs || Date.now()));
}

function formatElementShortSelector(el) {
    if (typeof Element === 'undefined' || !(el instanceof Element)) {
        return String(el?.nodeName || 'node').toLowerCase();
    }
    const tag = String(el.tagName || 'el').toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const classes = Array.from(el.classList || []).slice(0, 5);
    const cls = classes.length > 0 ? `.${classes.join('.')}` : '';
    const mesId = el.hasAttribute('mesid') ? `[mesid=${el.getAttribute('mesid')}]` : '';
    return `${tag}${id}${cls}${mesId}`;
}

function isElementVisiblyHidden(el) {
    if (typeof HTMLElement === 'undefined' || !(el instanceof HTMLElement)) {
        return true;
    }
    if (
        el.hidden
        || el.classList.contains('hidden')
        || el.classList.contains('hidden!')
        || el.classList.contains('bbt-ext-sb-hidden-during-edit')
        || el.classList.contains('bbt-hygiene-muted-mes-text')
        || el.style.display === 'none'
        || el.style.visibility === 'hidden'
    ) {
        return true;
    }
    try {
        const cs = getComputedStyle(el);
        return cs.display === 'none' || cs.visibility === 'hidden';
    } catch {
        return false;
    }
}

function extractCleanTextForHash(el) {
    if (typeof HTMLElement === 'undefined' || !(el instanceof HTMLElement)) {
        return '';
    }
    try {
        const clone = el.cloneNode(true);
        if (clone instanceof HTMLElement) {
            clone.querySelectorAll('style, script, noscript, template, textarea, pre').forEach(n => n.remove());
            return String(clone.textContent || '');
        }
    } catch {
        // ignore
    }
    return String(el.textContent || '');
}

function inspectFloorStatusBarCopies(mesEl) {
    if (typeof HTMLElement === 'undefined' || !(mesEl instanceof HTMLElement)) {
        return { count: 0, copies: [] };
    }
    const mesId = Number(mesEl.getAttribute('mesid'));
    const message = Number.isInteger(mesId) && mesId >= 0 ? getChatArray()[mesId] : null;
    const rawText = String(message?.extra?.display_text ?? message?.mes ?? '');
    const payloads = extractCustomXmlStatusPayloads(rawText);

    const candidateBlocks = [];

    // 1. .mes 直接非原生子节点
    for (const child of Array.from(mesEl.children)) {
        if (!(child instanceof HTMLElement)) continue;
        if (child.matches('.mes_block, .mesAvatarWrapper, .avatar, .swipe_left, .swipe_right, .swipeRightBlock, .del_checkbox, .mes_Select, input, style, script, link')) {
            continue;
        }
        candidateBlocks.push({
            location: '.mes > external',
            selector: formatElementShortSelector(child),
            isHidden: isElementVisiblyHidden(child),
            compactText: extractCleanTextForHash(child),
            hasStatusMarker: Boolean(child.matches(STATUS_MARKER_SELECTOR) || child.querySelector(STATUS_MARKER_SELECTOR)),
        });
    }

    const mesBlock = mesEl.querySelector('.mes_block');
    if (mesBlock instanceof HTMLElement) {
        // 2. .mes_block 下除 .mes_text / .TH-streaming 之外的外部节点
        for (const child of Array.from(mesBlock.children)) {
            if (!(child instanceof HTMLElement)) continue;
            if (child.classList.contains('TH-streaming') || child.matches(NATIVE_MES_BLOCK_SKIP_SELECTOR)) {
                continue;
            }
            candidateBlocks.push({
                location: '.mes_block > external',
                selector: formatElementShortSelector(child),
                isHidden: isElementVisiblyHidden(child),
                compactText: extractCleanTextForHash(child),
                hasStatusMarker: Boolean(child.matches(STATUS_MARKER_SELECTOR) || child.querySelector(STATUS_MARKER_SELECTOR)),
            });
        }

        // 3. .TH-streaming 内部顶层子块（若 .TH-streaming 可见）
        for (const streamEl of Array.from(mesBlock.querySelectorAll(':scope > .TH-streaming'))) {
            if (!(streamEl instanceof HTMLElement) || isElementVisiblyHidden(streamEl)) {
                continue;
            }
            const innerChildren = Array.from(streamEl.children).filter(
                c => c instanceof HTMLElement && !['STYLE', 'SCRIPT', 'LINK', 'BR', 'HR'].includes(c.tagName),
            );
            if (innerChildren.length === 0) {
                candidateBlocks.push({
                    location: '.TH-streaming(root)',
                    selector: formatElementShortSelector(streamEl),
                    isHidden: false,
                    compactText: extractCleanTextForHash(streamEl),
                    hasStatusMarker: Boolean(streamEl.querySelector(STATUS_MARKER_SELECTOR)),
                });
            } else {
                for (const sub of innerChildren) {
                    // 若是 .TH-streaming 内部的普通渲染包裹层，再展开一层检查其子卡片
                    const grandChildren = Array.from(sub.children).filter(
                        gc => gc instanceof HTMLElement && !['STYLE', 'SCRIPT', 'LINK', 'BR', 'HR', 'P'].includes(gc.tagName),
                    );
                    if (grandChildren.length >= 2 && !sub.classList.contains('TH-render')) {
                        for (const gc of grandChildren) {
                            candidateBlocks.push({
                                location: `.TH-streaming > ${formatElementShortSelector(sub)}`,
                                selector: formatElementShortSelector(gc),
                                isHidden: isElementVisiblyHidden(gc),
                                compactText: extractCleanTextForHash(gc),
                                hasStatusMarker: Boolean(gc.matches(STATUS_MARKER_SELECTOR) || gc.querySelector(STATUS_MARKER_SELECTOR)),
                            });
                        }
                    } else {
                        candidateBlocks.push({
                            location: '.TH-streaming > child',
                            selector: formatElementShortSelector(sub),
                            isHidden: isElementVisiblyHidden(sub),
                            compactText: extractCleanTextForHash(sub),
                            hasStatusMarker: Boolean(sub.matches(STATUS_MARKER_SELECTOR) || sub.querySelector(STATUS_MARKER_SELECTOR)),
                        });
                    }
                }
            }
        }

        // 4. .mes_text 内部顶层子块（若 .mes_text 可见）
        const mesText = mesBlock.querySelector(':scope > .mes_text:not([data-bbt-gsp-hist-text="true"])');
        if (mesText instanceof HTMLElement && !isElementVisiblyHidden(mesText)) {
            for (const sub of Array.from(mesText.children)) {
                if (!(sub instanceof HTMLElement)) continue;
                if (['STYLE', 'SCRIPT', 'LINK', 'BR', 'HR', 'TEXTAREA'].includes(sub.tagName)) continue;
                candidateBlocks.push({
                    location: '.mes_text > child',
                    selector: formatElementShortSelector(sub),
                    isHidden: isElementVisiblyHidden(sub),
                    compactText: extractCleanTextForHash(sub),
                    hasStatusMarker: Boolean(sub.matches(STATUS_MARKER_SELECTOR) || sub.querySelector(STATUS_MARKER_SELECTOR)),
                });
            }
        }
    }

    return analyzeRenderedStatusBarCopies(candidateBlocks, payloads);
}

function collectEnvironmentInventory() {
    const disabledList = Array.isArray(extension_settings?.disabledExtensions)
        ? extension_settings.disabledExtensions.map(String)
        : [];
    const disabledSet = new Set(disabledList);
    const allExtNames = Array.isArray(extensionNames) ? extensionNames.map(String) : [];
    const activeExtensions = allExtNames.filter(name => !disabledSet.has(name));

    const mountedDrawerTitles = [];
    if (typeof document !== 'undefined') {
        document.querySelectorAll('#extensions_settings .inline-drawer-header, #extensions_settings2 .inline-drawer-header')
            .forEach((hdr) => {
                const txt = normalizeCompactText(hdr.textContent);
                if (txt && txt.length <= 50 && !mountedDrawerTitles.includes(txt)) {
                    mountedDrawerTitles.push(txt);
                }
            });
    }

    const activeRegexes = [];
    const scopePairs = [
        ['GLOBAL', SCRIPT_TYPES?.GLOBAL],
        ['SCOPED', SCRIPT_TYPES?.SCOPED],
        ['PRESET', SCRIPT_TYPES?.PRESET],
    ];
    for (const [scopeLabel, scriptType] of scopePairs) {
        if (scriptType === undefined) continue;
        try {
            const list = getScriptsByType(scriptType);
            if (Array.isArray(list)) {
                for (const item of list) {
                    if (!item || item.disabled) continue;
                    const summary = summarizeRegexScript(item, scopeLabel);
                    if (summary) {
                        activeRegexes.push(summary);
                    }
                }
            }
        } catch {
            // ignore
        }
    }

    const baibaiSettings = {
        version: EXTENSION_VERSION,
        zeroInterference: settings.chatRenderZeroInterferenceEnabled === true,
        forceCleanRefreshOnEnd: settings.forceCleanRefreshOnGenerationEndEnabled === true,
        streamingRegexDefer: settings.streamingRegexDeferEnabled !== false,
        statusBarAutoRecover: settings.statusBarAutoRecoverEnabled !== false,
        hiddenFloorFold: settings.hiddenFloorFrontendFoldEnabled !== false,
        generationSwipePreview: settings.generationSwipePreviewEnabled !== false,
        generationSwipeAutoReturn: settings.generationSwipePreviewAutoReturn === true,
        longChatDomOpt: Boolean(settings.longChatDomRenderOptimizationEnabled),
        completionScroll: settings.messageCompletionScrollToMiddleEnabled !== false,
        keyboardScanReduction: settings.chatKeyboardScanReductionEnabled !== false,
        modelPresetSlip: settings.modelPresetSlipEnabled === true,
        baibaiPen: settings.baibaiPenEnabled === true,
        tripleClickEdit: Boolean(settings.messageTripleClickEditEnabled),
        doubleClickEdit: Boolean(settings.messageDoubleClickEditEnabled),
    };

    return {
        managedSurface: isManagedTauriTavernChatSurface(),
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
        baibaiSettings,
        activeExtensions,
        disabledExtensions: disabledList,
        mountedDrawerTitles,
        tavernHelper: summarizeTavernHelperEnvironment(extension_settings, globalThis),
        activeRegexes,
    };
}

function pushTimelineEntry(state, entry) {
    if (!state.active) {
        return;
    }
    if (state.timeline.length >= MAX_TIMELINE_ENTRIES) {
        // 优先保留所有带 isAlert 的关键跳变帧，淘汰最早的普通帧
        const dropIdx = state.timeline.findIndex(item => !item.isAlert);
        if (dropIdx >= 0) {
            state.timeline.splice(dropIdx, 1);
        } else {
            state.timeline.shift();
        }
    }
    state.timeline.push({
        tMs: elapsedMs(state),
        ...entry,
    });
}

function captureMilestoneSnapshot(state, label) {
    if (!state.active || state.snapshots.length >= MAX_SNAPSHOTS) {
        return;
    }
    try {
        const domReport = buildLatestFloorsDomDiagnosticSnapshot();
        state.snapshots.push({
            tMs: elapsedMs(state),
            label,
            domReport,
        });
    } catch {
        // ignore
    }
}

function checkTargetFloorAndRecordJump(state, mesEl, triggerLabel, rawStack = '') {
    if (!state.active || !(mesEl instanceof HTMLElement)) {
        return;
    }
    const rawMesId = mesEl.getAttribute('mesid') || 'active';
    const prevCount = state.lastStatusCountByMesId.get(rawMesId) ?? 0;
    const { count, copies } = inspectFloorStatusBarCopies(mesEl);

    if (count !== prevCount) {
        state.lastStatusCountByMesId.set(rawMesId, count);
        const isDuplicateJump = count >= 2 && count > prevCount;
        const stack = sanitizeStackTrace(rawStack || new Error().stack, isDuplicateJump ? 10 : 6);

        pushTimelineEntry(state, {
            kind: 'STATUS_COUNT',
            isAlert: isDuplicateJump,
            summary: `mesid=${rawMesId} 状态栏可见副本数 ${prevCount} -> ${count} (触发点: ${triggerLabel})`,
            copies,
            stack,
        });

        if (isDuplicateJump && !state.capturedFirstDuplicateMesIds.has(rawMesId)) {
            state.capturedFirstDuplicateMesIds.add(rawMesId);
            captureMilestoneSnapshot(state, `⚠️ FIRST_DUPLICATE_DETECTED (mesid=${rawMesId}, count=${count}, via ${triggerLabel})`);
        }
    }
}

function isTargetRecordedMesElement(mesEl) {
    if (typeof document === 'undefined' || !(mesEl instanceof HTMLElement)) {
        return false;
    }
    if (mesEl.querySelector('#curEditTextarea, .edit_textarea')) {
        return true;
    }
    const chatEl = document.getElementById('chat');
    if (!(chatEl instanceof HTMLElement)) {
        return false;
    }
    const allMes = chatEl.querySelectorAll(':scope > .mes');
    if (allMes.length === 0) {
        return true;
    }
    const last1 = allMes[allMes.length - 1];
    const last2 = allMes.length >= 2 ? allMes[allMes.length - 2] : null;
    return mesEl === last1 || mesEl === last2;
}

function installDomWriteProbes(state) {
    if (typeof Element === 'undefined' || typeof Node === 'undefined') {
        return;
    }

    const recordDomOp = (targetNode, opName, detailText, forceStack = false) => {
        if (!state.active || state.reentrancyDepth > 0) {
            return;
        }
        const el = targetNode instanceof Element ? targetNode : targetNode?.parentElement;
        if (!(el instanceof Element)) {
            return;
        }
        const mesEl = el.closest('#chat .mes');
        if (!(mesEl instanceof HTMLElement) || !isTargetRecordedMesElement(mesEl)) {
            return;
        }

        state.reentrancyDepth += 1;
        try {
            const rawStack = new Error().stack || '';
            const isHighInterestTarget = el === mesEl
                || el.classList.contains('mes_block')
                || el.classList.contains('TH-streaming')
                || forceStack;

            const mesId = mesEl.getAttribute('mesid') || 'unassigned';
            if (isHighInterestTarget) {
                pushTimelineEntry(state, {
                    kind: 'DOM_WRITE',
                    isAlert: false,
                    summary: `mesid=${mesId} ${opName} on ${formatElementShortSelector(el)} ${detailText}`,
                    stack: sanitizeStackTrace(rawStack, 6),
                });
            }

            checkTargetFloorAndRecordJump(state, mesEl, `${opName} on ${formatElementShortSelector(el)} ${detailText}`, rawStack);

            if (
                mesEl.querySelector('#curEditTextarea, .edit_textarea')
                && !state.capturedEditSnapshotMesIds.has(mesId)
            ) {
                state.capturedEditSnapshotMesIds.add(mesId);
                captureMilestoneSnapshot(state, `✏️ EDIT_TEXTAREA_OPENED (mesid=${mesId})`);
            }
        } finally {
            state.reentrancyDepth = Math.max(0, state.reentrancyDepth - 1);
        }
    };

    // 1. 包装 Element.prototype.innerHTML setter
    const innerHtmlDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    if (innerHtmlDesc && typeof innerHtmlDesc.set === 'function') {
        const origSet = innerHtmlDesc.set;
        Object.defineProperty(Element.prototype, 'innerHTML', {
            ...innerHtmlDesc,
            set(value) {
                const res = origSet.call(this, value);
                if (state.active && this instanceof Element && (this.classList.contains('mes_text') || this.classList.contains('mes_block') || this.classList.contains('TH-streaming') || Boolean(this.closest?.('#chat .mes')))) {
                    const strLen = String(value ?? '').length;
                    const force = this.classList.contains('mes_block') || !isStreamingTokenFlood(state);
                    recordDomOp(this, 'innerHTML=', `(htmlLen=${strLen})`, force);
                }
                return res;
            },
        });
        state.restorers.push(() => {
            Object.defineProperty(Element.prototype, 'innerHTML', innerHtmlDesc);
        });
    }

    // 2. 包装 Node.prototype.appendChild / insertBefore / removeChild
    for (const methodName of ['appendChild', 'insertBefore', 'removeChild']) {
        const origMethod = Node.prototype[methodName];
        if (typeof origMethod !== 'function') continue;

        Node.prototype[methodName] = function (childNode, ...rest) {
            const res = origMethod.call(this, childNode, ...rest);
            if (state.active && this instanceof Element && childNode instanceof Element) {
                const isDirectContainer = this.classList.contains('mes')
                    || this.classList.contains('mes_block')
                    || this.classList.contains('TH-streaming')
                    || childNode.id === 'curEditTextarea'
                    || childNode.classList.contains('edit_textarea')
                    || childNode.classList.contains('TH-streaming');
                if (isDirectContainer || this.classList.contains('mes_text')) {
                    recordDomOp(
                        this,
                        methodName,
                        `child=${formatElementShortSelector(childNode)}`,
                        isDirectContainer,
                    );
                }
            }
            return res;
        };
        state.restorers.push(() => {
            Node.prototype[methodName] = origMethod;
        });
    }

    // 3. 包装 Element.prototype.insertAdjacentElement / insertAdjacentHTML
    for (const methodName of ['insertAdjacentElement', 'insertAdjacentHTML']) {
        const origMethod = Element.prototype[methodName];
        if (typeof origMethod !== 'function') continue;

        Element.prototype[methodName] = function (position, payload) {
            const res = origMethod.call(this, position, payload);
            if (state.active) {
                const targetParent = (position === 'beforebegin' || position === 'afterend')
                    ? (this.parentElement || this)
                    : this;
                const desc = payload instanceof Element
                    ? `pos=${position} el=${formatElementShortSelector(payload)}`
                    : `pos=${position} htmlLen=${String(payload ?? '').length}`;
                recordDomOp(targetParent, methodName, desc, true);
            }
            return res;
        };
        state.restorers.push(() => {
            Element.prototype[methodName] = origMethod;
        });
    }

    // 4. 包装 Element.prototype.prepend / append / replaceChildren（捕捉 TauriTavern morphRun 批量节点替换与首尾插入）
    for (const methodName of ['prepend', 'append', 'replaceChildren']) {
        const origMethod = Element.prototype[methodName];
        if (typeof origMethod !== 'function') continue;

        Element.prototype[methodName] = function (...nodes) {
            const res = origMethod.apply(this, nodes);
            if (state.active && this instanceof Element) {
                const isDirectContainer = this.classList.contains('mes')
                    || this.classList.contains('mes_block')
                    || this.classList.contains('TH-streaming');
                if (isDirectContainer || this.classList.contains('mes_text')) {
                    const nodeDesc = nodes
                        .slice(0, 4)
                        .map(n => (n instanceof Element ? formatElementShortSelector(n) : '#text'))
                        .join(',');
                    recordDomOp(
                        this,
                        methodName,
                        `count=${nodes.length}${nodeDesc ? ` [${nodeDesc}]` : ''}`,
                        isDirectContainer || methodName === 'replaceChildren' || !isStreamingTokenFlood(state),
                    );
                }
            }
            return res;
        };
        state.restorers.push(() => {
            Element.prototype[methodName] = origMethod;
        });
    }

    // 5. 包装 Element.prototype.remove / replaceWith（在脱离父节点前先锁定所属楼层容器）
    for (const methodName of ['remove', 'replaceWith']) {
        const origMethod = Element.prototype[methodName];
        if (typeof origMethod !== 'function') continue;

        Element.prototype[methodName] = function (...args) {
            const priorParent = state.active ? this.parentElement : null;
            const selfLabel = state.active ? formatElementShortSelector(this) : '';
            const res = origMethod.apply(this, args);
            if (state.active && priorParent instanceof Element) {
                const isDirectContainer = priorParent.classList.contains('mes')
                    || priorParent.classList.contains('mes_block')
                    || priorParent.classList.contains('TH-streaming');
                if (isDirectContainer || priorParent.classList.contains('mes_text')) {
                    recordDomOp(
                        priorParent,
                        `el.${methodName}`,
                        `target=${selfLabel}`,
                        isDirectContainer || !isStreamingTokenFlood(state),
                    );
                }
            }
            return res;
        };
        state.restorers.push(() => {
            Element.prototype[methodName] = origMethod;
        });
    }

    // 6. 包装 DOMTokenList.prototype.add / remove（捕捉 .mes_text 上 hidden! 的真实增删是谁干的）
    if (typeof DOMTokenList !== 'undefined') {
        const findMesTextByClassList = (tokenList) => {
            const chatEl = typeof document !== 'undefined' ? document.getElementById('chat') : null;
            if (!(chatEl instanceof HTMLElement)) return null;
            const candidates = chatEl.querySelectorAll('.mes_text, .TH-streaming');
            for (const i of Array.from(candidates).slice(-4)) {
                if (i.classList === tokenList) return i;
            }
            return null;
        };

        for (const methodName of ['add', 'remove']) {
            const origTokenMethod = DOMTokenList.prototype[methodName];
            if (typeof origTokenMethod !== 'function') continue;

            DOMTokenList.prototype[methodName] = function (...tokens) {
                const beforeStr = state.active ? this.value : '';
                const res = origTokenMethod.apply(this, tokens);
                if (
                    state.active
                    && this.value !== beforeStr
                    && tokens.some(t => t === 'hidden!' || t === 'hidden' || t === 'bbt-hygiene-muted-mes-text' || t === 'bbt-ext-sb-hidden-during-edit')
                ) {
                    const matchedEl = findMesTextByClassList(this);
                    if (matchedEl) {
                        recordDomOp(matchedEl, `classList.${methodName}`, `(${tokens.join(',')})`, true);
                    }
                }
                return res;
            };
            state.restorers.push(() => {
                DOMTokenList.prototype[methodName] = origTokenMethod;
            });
        }
    }
}

function isStreamingTokenFlood(state) {
    const now = Date.now();
    if (now - state.lastStreamTokenLoggedAt < 450) {
        return true;
    }
    state.lastStreamTokenLoggedAt = now;
    return false;
}

function installEventSourceProbe(state) {
    const ctx = getStContext();
    const eventSource = scriptModule.eventSource || ctx?.eventSource;
    if (!eventSource || typeof eventSource.emit !== 'function') {
        return;
    }

    const origEmit = eventSource.emit;
    eventSource.emit = function (eventName, ...args) {
        if (!state.active) {
            return origEmit.call(this, eventName, ...args);
        }

        const evtStr = String(eventName || 'unknown');
        const isStreamTick = /stream_token_received/i.test(evtStr);

        if (isStreamTick) {
            state.streamTokenTickCount += 1;
            const chatArr = getChatArray();
            const lastMsg = chatArr.length > 0 ? chatArr[chatArr.length - 1] : null;
            const rawMes = String(lastMsg?.mes || '');
            const closingTagMatches = rawMes.match(/<\/[a-zA-Z0-9_-]+>/g) || [];
            const tagCountChanged = closingTagMatches.length !== state.lastRawTagCount;
            if (tagCountChanged) {
                state.lastRawTagCount = closingTagMatches.length;
                const latestTags = closingTagMatches.slice(-3).join('');
                pushTimelineEntry(state, {
                    kind: 'STREAM_TAG_CLOSED',
                    isAlert: false,
                    summary: `tick#${state.streamTokenTickCount} rawLen=${rawMes.length} 检测到闭合标签: ${latestTags}`,
                });
            } else if (state.streamTokenTickCount === 1 || state.streamTokenTickCount % 45 === 0) {
                pushTimelineEntry(state, {
                    kind: 'EVENT',
                    isAlert: false,
                    summary: `${evtStr} (tick#${state.streamTokenTickCount}, rawLen=${rawMes.length})`,
                });
            }
        } else {
            const firstArg = args[0];
            const argSummary = (typeof firstArg === 'number' || typeof firstArg === 'string' || typeof firstArg === 'boolean')
                ? `arg0=${String(firstArg).slice(0, 40)}`
                : '';
            pushTimelineEntry(state, {
                kind: 'EVENT',
                isAlert: false,
                summary: `${evtStr} ${argSummary}`.trim(),
            });
        }

        const result = origEmit.call(this, eventName, ...args);

        const afterEventCheck = () => {
            if (!state.active || typeof document === 'undefined') return;
            const chatEl = document.getElementById('chat');
            const lastMes = chatEl?.querySelector(':scope > .mes:last-of-type');
            if (lastMes instanceof HTMLElement) {
                checkTargetFloorAndRecordJump(state, lastMes, `after event:${evtStr}`);
            }
            if (/character_message_rendered|generation_ended|generation_stopped/i.test(evtStr)) {
                captureMilestoneSnapshot(state, `AFTER_${evtStr.toUpperCase()}`);
            }
        };

        if (result && typeof result.then === 'function') {
            return result.finally(afterEventCheck);
        }
        afterEventCheck();
        return result;
    };

    state.restorers.push(() => {
        if (eventSource.emit === origEmit) return;
        eventSource.emit = origEmit;
    });
}

function notifyRecorderListeners(state) {
    for (const fn of state.onStateChangeCallbacks) {
        try {
            fn(getFlightRecorderStatus());
        } catch {
            // ignore
        }
    }
}

function startFlightRecording() {
    const state = getRecorderState();
    if (state.active) {
        return getFlightRecorderStatus();
    }

    state.active = true;
    state.startedAtMs = Date.now();
    state.startedAtIso = new Date(state.startedAtMs).toISOString();
    state.endedAtIso = '';
    state.durationMs = 0;
    state.timeline = [];
    state.snapshots = [];
    state.lastStatusCountByMesId.clear();
    state.capturedFirstDuplicateMesIds.clear();
    state.capturedEditSnapshotMesIds.clear();
    state.streamTokenTickCount = 0;
    state.lastStreamTokenLoggedAt = 0;
    state.lastRawTagCount = 0;
    state.restorers = [];
    state.environment = collectEnvironmentInventory();

    pushTimelineEntry(state, {
        kind: 'RECORDER_START',
        isAlert: false,
        summary: '后台黑匣子录制已启动（等待生成或楼层操作…）',
    });
    captureMilestoneSnapshot(state, 'INITIAL_ON_START');

    installEventSourceProbe(state);
    installDomWriteProbes(state);

    notifyRecorderListeners(state);
    return getFlightRecorderStatus();
}

function buildCurrentFlightReportText(state) {
    const nowMs = Date.now();
    const endedIso = state.endedAtIso || new Date(nowMs).toISOString();
    const duration = state.active
        ? Math.max(0, nowMs - state.startedAtMs)
        : state.durationMs;

    return formatFlightRecorderReport({
        version: EXTENSION_VERSION,
        startedAtIso: state.startedAtIso || endedIso,
        endedAtIso: endedIso,
        durationMs: duration,
        environment: state.environment || collectEnvironmentInventory(),
        timeline: state.timeline,
        snapshots: state.snapshots,
    });
}

function stopFlightRecording() {
    const state = getRecorderState();
    if (state.active) {
        captureMilestoneSnapshot(state, 'FINAL_ON_STOP');
        pushTimelineEntry(state, {
            kind: 'RECORDER_STOP',
            isAlert: false,
            summary: `后台黑匣子录制结束（总事件/DOM 记录数: ${state.timeline.length}）`,
        });

        for (let i = state.restorers.length - 1; i >= 0; i--) {
            try {
                state.restorers[i]();
            } catch {
                // ignore
            }
        }
        state.restorers = [];
        state.chatObserver?.disconnect();
        state.chatObserver = null;

        const nowMs = Date.now();
        state.endedAtIso = new Date(nowMs).toISOString();
        state.durationMs = Math.max(0, nowMs - state.startedAtMs);
        state.active = false;
    }

    state.lastReportText = buildCurrentFlightReportText(state);
    notifyRecorderListeners(state);
    return state.lastReportText;
}

function downloadTextFile(filename, content) {
    if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
        return false;
    }
    try {
        const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        setTimeout(() => {
            link.remove();
            URL.revokeObjectURL(url);
        }, 1200);
        return true;
    } catch {
        return false;
    }
}

async function copyTextCompat(text) {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            // fallback below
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

/**
 * 停止录制（若正在录制）或直接导出全环境＋当前最新黑匣子报告（同时支持下载 .txt 文件与复制剪贴板）。
 */
async function stopAndExportFlightRecording({ downloadFile = true, copyClipboard = true } = {}) {
    const state = getRecorderState();
    let reportText = '';
    if (state.active) {
        reportText = stopFlightRecording();
    } else if (state.lastReportText) {
        reportText = state.lastReportText;
    } else {
        // 即使未提前点录制，点导出也能一键抓取全插件/脚本/正则环境盘点 + 当前末楼 DOM 结构快照！
        state.environment = collectEnvironmentInventory();
        state.startedAtMs = Date.now();
        state.startedAtIso = new Date().toISOString();
        state.endedAtIso = state.startedAtIso;
        state.durationMs = 0;
        state.timeline = [{
            tMs: 0,
            kind: 'INSTANT_EXPORT',
            isAlert: false,
            summary: '即时导出当前全插件/脚本/正则环境盘点与末楼 DOM 快照（未开启流式过程录像）',
        }];
        state.snapshots = [{
            tMs: 0,
            label: 'INSTANT_CURRENT_DOM',
            domReport: buildLatestFloorsDomDiagnosticSnapshot(),
        }];
        reportText = buildCurrentFlightReportText(state);
        state.lastReportText = reportText;
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `baibai-blackbox-v${EXTENSION_VERSION}-${stamp}.txt`;
    const downloaded = downloadFile ? downloadTextFile(filename, reportText) : false;
    const copied = copyClipboard ? await copyTextCompat(reportText) : false;

    return {
        downloaded,
        copied,
        filename,
        entryCount: state.timeline.length,
        hasAlertJump: state.timeline.some(item => item.isAlert),
        reportText,
    };
}

function getFlightRecorderStatus() {
    const state = getRecorderState();
    return {
        active: Boolean(state.active),
        entryCount: state.timeline.length,
        hasAlertJump: state.timeline.some(item => item.isAlert),
        hasSavedReport: Boolean(state.lastReportText),
    };
}

function subscribeFlightRecorderStatus(callback) {
    const state = getRecorderState();
    if (typeof callback === 'function') {
        state.onStateChangeCallbacks.add(callback);
    }
    return () => {
        state.onStateChangeCallbacks.delete(callback);
    };
}

export {
    collectEnvironmentInventory,
    getFlightRecorderStatus,
    startFlightRecording,
    stopAndExportFlightRecording,
    stopFlightRecording,
    subscribeFlightRecorderStatus,
};
