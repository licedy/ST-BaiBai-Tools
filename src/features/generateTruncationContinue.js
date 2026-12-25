// 截断自动续写 — 运行时编排与设置页绑定
// 职责：
// 1. 监听生成生命周期，在 AI 回复收尾（且黑名单重试已放行）后检测正文/思维链/代码块截断；
// 2. 经 1.5 秒可取消缓冲期后调用酒馆原生 continue 自动续写，并遵守独立最大续写次数与无进展熔断；
// 3. 仅对本模块发起的自动续写请求通过 CHAT_COMPLETION_SETTINGS_READY 注入防失忆截断锚点；
// 4. 在思维链跨 extra.reasoning 与正文截断续写完成后自动缝合半段思考；
// 5. 与黑名单重试、完成提示音、手动停止、酒馆原生 auto_continue 保持严格协同。
import * as script from '@sillytavern/script';
import { getContext } from '@sillytavern/scripts/extensions';
import {
    GENERATE_BLACKLIST_SETTLED_EVENT,
    GENERATE_RETRY_BASE_DELAY_MS,
    GENERATE_TRUNCATION_CONTINUE_SETTLED_EVENT,
    LOG_PREFIX,
} from './constants.js';
import {
    TRUNCATION_CONTINUE_DEFAULT_BODY_TAGS,
    clampTruncationContinueMaxAttempts,
    detectReplyTruncation,
    enhanceContinueCompletionPayload,
    extractHostReasoningTagSpec,
    hasMeaningfulContinueProgress,
    normalizeAnchorMode,
    stitchSplitReasoningAfterContinue,
} from './generateTruncationContinueCore.js';
import { isCurrentGenerationStopped } from './generationLifecycle.js';
import { extensionState, settings } from './state.js';

const SUPPORTED_INITIAL_TYPES = new Set(['normal', 'regenerate', 'swipe', 'continue']);
const SETTLE_TIMEOUT_MS = 60_000;
const PENDING_ANCHOR_TTL_MS = 30_000;
const TRUNCATION_TOAST_TITLE = '截断自动续写';

function getTruncationContinueState() {
    return extensionState.generateTruncationContinue ??= {
        installed: false,
        run: null,
        timer: null,
        launching: null,
        pendingAnchor: null,
        refreshHostTagPreview: null,
    };
}

function isHostAutoContinueEnabled(context) {
    const ac = context?.powerUserSettings?.auto_continue;
    return ac === true || Boolean(ac && typeof ac === 'object' && ac.enabled === true);
}

function getTruncationContinueMaxAttempts() {
    return clampTruncationContinueMaxAttempts(settings.generateTruncationContinueMaxAttempts);
}

function buildDetectionOptions(context) {
    return {
        bodyTagsText: typeof settings.generateTruncationContinueBodyTags === 'string'
            ? settings.generateTruncationContinueBodyTags
            : TRUNCATION_CONTINUE_DEFAULT_BODY_TAGS,
        checkThinking: settings.generateTruncationContinueCheckThinking !== false,
        autoReadHostReasoning: settings.generateTruncationContinueAutoReadHostReasoning !== false,
        customThinkingTagsText: String(settings.generateTruncationContinueThinkingTags || ''),
        checkCodeFence: settings.generateTruncationContinueCheckCodeFence === true,
        powerUserSettings: context?.powerUserSettings || null,
    };
}

function isTruncationRunCurrent(run, context) {
    return getTruncationContinueState().run === run
        && settings.generateTruncationContinueEnabled === true
        && context.chat === run.chat
        && context.characterId === run.characterId
        && context.chatId === run.chatId
        && !isHostAutoContinueEnabled(context);
}

function clearPendingAnchor(state = getTruncationContinueState()) {
    state.pendingAnchor = null;
}

function finishTruncationContinueRun(run = getTruncationContinueState().run, completed = false) {
    const state = getTruncationContinueState();
    if (!run || state.run !== run) {
        return;
    }

    state.run = null;
    state.launching = null;
    clearPendingAnchor(state);
    clearTimeout(state.timer);
    state.timer = null;

    // 先通知完成提示音等下游模块，再解锁发送按钮（activateSendButtons 可能再次派发事件）
    void script.eventSource?.emit?.(GENERATE_TRUNCATION_CONTINUE_SETTLED_EVENT, completed);

    if (run.uiLocked) {
        run.uiLocked = false;
        try {
            getContext().activateSendButtons?.();
        } catch {
            // ignore
        }
    }
}

function handleChatCompletionSettingsReady(body) {
    const state = getTruncationContinueState();
    const pending = state.pendingAnchor;
    if (!pending) {
        return;
    }

    const expired = Date.now() - Number(pending.armedAt || 0) > PENDING_ANCHOR_TTL_MS;
    if (expired || pending.run !== state.run) {
        clearPendingAnchor(state);
        return;
    }

    // 仅放行本次 continue 请求，不干扰后台工具/静默请求
    if (body?.type && body.type !== 'continue') {
        return;
    }

    clearPendingAnchor(state);

    const anchorEnabled = settings.generateTruncationContinueAnchorEnabled !== false;
    const anchorMode = normalizeAnchorMode(settings.generateTruncationContinueAnchorMode);
    const result = enhanceContinueCompletionPayload(body, pending.detection, {
        anchorEnabled,
        anchorMode,
    });

    if (result.modified) {
        console.debug(`${LOG_PREFIX} [截断续写] 已注入防失忆锚点（策略：${result.strategy}）`);
    }
}

function installGenerateTruncationContinue() {
    const state = getTruncationContinueState();
    if (state.installed) {
        return;
    }
    state.installed = true;

    const { eventSource, event_types } = script;
    if (!eventSource || !event_types) {
        return;
    }

    eventSource.on(event_types.GENERATION_STARTED, (type, options, dryRun) => {
        if (dryRun) return;
        const run = state.run;
        if (run) {
            run.uiLocked = false;
        }
        const isOurContinue = type === 'continue' && options?.automatic_trigger === true && run && state.launching === run;
        if (isOurContinue) {
            state.launching = null;
            return;
        }
        finishTruncationContinueRun(run, false);
    });

    eventSource.on(event_types.GENERATION_AFTER_COMMANDS, startTruncationContinueTracking);

    if (event_types.CHAT_COMPLETION_SETTINGS_READY) {
        eventSource.on(event_types.CHAT_COMPLETION_SETTINGS_READY, handleChatCompletionSettingsReady);
    }

    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, (messageId) => {
        const run = state.run;
        if (!run || run.phase !== 'generating' || !Number.isInteger(messageId) || messageId < run.minimumId) {
            return;
        }
        if (run.messageId !== null && run.messageId !== messageId) {
            finishTruncationContinueRun(run, false);
            return;
        }
        run.messageId = messageId;
        run.processor ??= getContext().streamingProcessor;
        queueTruncationCheck(run);
    });

    eventSource.on(event_types.GENERATION_ENDED, () => {
        clearPendingAnchor(state);
        if (state.run?.phase === 'generating') {
            state.run.ended = true;
            queueTruncationCheck(state.run);
        }
    });

    eventSource.on(GENERATE_BLACKLIST_SETTLED_EVENT, (completed) => {
        const run = state.run;
        if (!run) return;
        if (!completed) {
            finishTruncationContinueRun(run, false);
            return;
        }
        if (run.ended) {
            queueTruncationCheck(run, 60);
        }
    });

    if (event_types.GENERATION_STOPPED) {
        eventSource.on(event_types.GENERATION_STOPPED, () => {
            clearPendingAnchor(state);
            finishTruncationContinueRun(state.run, false);
        });
    }

    if (event_types.CHAT_CHANGED) {
        eventSource.on(event_types.CHAT_CHANGED, () => {
            clearPendingAnchor(state);
            finishTruncationContinueRun(state.run, false);
        });
    }

    for (const ev of [event_types.MESSAGE_UPDATED, event_types.MESSAGE_SWIPED]) {
        if (!ev) continue;
        eventSource.on(ev, (messageId) => {
            const run = state.run;
            // 本模块内部缝合触发的更新忽略
            if (run?.stitchingSelf) return;
            if (run?.phase === 'waiting' && run.messageId != null && Number(messageId) === run.messageId) {
                finishTruncationContinueRun(run, false);
            }
        });
    }

    if (event_types.MESSAGE_DELETED) {
        eventSource.on(event_types.MESSAGE_DELETED, () => {
            if (state.run?.messageId != null) {
                finishTruncationContinueRun(state.run, false);
            }
        });
    }

    for (const ev of [event_types.SETTINGS_UPDATED, event_types.PRESET_CHANGED, event_types.OAI_PRESET_CHANGED_AFTER]) {
        if (!ev) continue;
        eventSource.on(ev, () => {
            if (typeof state.refreshHostTagPreview === 'function') {
                setTimeout(() => {
                    try {
                        state.refreshHostTagPreview?.();
                    } catch {
                        // ignore
                    }
                }, 120);
            }
        });
    }
}

function startTruncationContinueTracking(type, options, dryRun) {
    if (dryRun) return;
    const state = getTruncationContinueState();

    if (settings.generateTruncationContinueEnabled !== true) {
        finishTruncationContinueRun(state.run, false);
        return;
    }

    const context = getContext();
    const normalizedType = String(type || 'normal');
    if (
        !SUPPORTED_INITIAL_TYPES.has(normalizedType)
        || !context.chatId
        || !Array.isArray(context.chat)
        || options?.quietToLoud
    ) {
        finishTruncationContinueRun(state.run, false);
        return;
    }

    if (isHostAutoContinueEnabled(context)) {
        finishTruncationContinueRun(state.run, false);
        globalThis.toastr?.warning(
            '酒馆原生「自动继续」已开启，截断自动续写本轮暂停，避免重复续写。',
            TRUNCATION_TOAST_TITLE,
        );
        return;
    }

    if (isCurrentGenerationStopped()) {
        finishTruncationContinueRun(state.run, false);
        return;
    }

    const isContinuingSameChain = normalizedType === 'continue'
        && options?.automatic_trigger === true
        && state.run
        && state.run.chat === context.chat
        && state.run.chatId === context.chatId;

    const tail = context.chat.at(-1);
    const tailIndex = context.chat.length - 1;
    const replacesOrAppendsTail = (normalizedType === 'regenerate' || normalizedType === 'swipe' || normalizedType === 'continue')
        && tail
        && !tail.is_user;

    const run = isContinuingSameChain
        ? state.run
        : {
            chat: context.chat,
            characterId: context.characterId,
            chatId: context.chatId,
            attempts: 0,
            maxAttempts: getTruncationContinueMaxAttempts(),
            lastContinueSnapshot: null,
            stitchingSelf: false,
        };

    Object.assign(run, {
        phase: 'generating',
        minimumId: isContinuingSameChain && run.messageId != null
            ? run.messageId
            : Math.max(0, context.chat.length - (replacesOrAppendsTail ? 1 : 0)),
        messageId: isContinuingSameChain
            ? run.messageId
            : (normalizedType === 'continue' && replacesOrAppendsTail ? tailIndex : null),
        processor: null,
        ended: false,
        settleDeadline: 0,
        pendingDetection: null,
    });

    state.run = run;
}

function queueTruncationCheck(run, delay = 120) {
    const state = getTruncationContinueState();
    if (state.run !== run || !run.ended) {
        return;
    }
    clearTimeout(state.timer);
    run.settleDeadline ||= Date.now() + SETTLE_TIMEOUT_MS;
    state.timer = setTimeout(() => {
        void evaluateTruncationContinue(run);
    }, delay);
}

function tryStitchSplitReasoning(run, context, messageId, message) {
    const prev = run.lastContinueSnapshot;
    if (!prev || prev.kind !== 'thinking_only_empty_body') {
        return false;
    }

    const stitched = stitchSplitReasoningAfterContinue(prev, message, prev.activeThinkingSpec);
    if (!stitched.stitched) {
        return false;
    }

    run.stitchingSelf = true;
    try {
        if (!message.extra || typeof message.extra !== 'object') {
            message.extra = {};
        }
        message.extra.reasoning = stitched.nextReasoning;
        message.mes = stitched.nextMes;

        if (Array.isArray(message.swipes) && Number.isInteger(message.swipe_id)
            && message.swipe_id >= 0 && message.swipe_id < message.swipes.length) {
            message.swipes[message.swipe_id] = stitched.nextMes;
            if (Array.isArray(message.swipe_info) && message.swipe_info[message.swipe_id]) {
                message.swipe_info[message.swipe_id].extra = {
                    ...(message.swipe_info[message.swipe_id].extra || {}),
                    reasoning: stitched.nextReasoning,
                };
            }
        }

        if (typeof context.updateMessageBlock === 'function') {
            context.updateMessageBlock(messageId, message);
            const eventSource = script.eventSource || context.eventSource;
            const eventTypes = script.event_types || context.event_types;
            if (eventSource && typeof eventSource.emit === 'function' && eventTypes?.MESSAGE_UPDATED) {
                void Promise.resolve(eventSource.emit(eventTypes.MESSAGE_UPDATED, messageId)).catch(() => {});
            }
        }
        if (typeof script.saveChatConditional === 'function') {
            void script.saveChatConditional();
        } else if (typeof context.saveChat === 'function') {
            void context.saveChat();
        }
        console.debug(`${LOG_PREFIX} [截断续写] 已自动缝合跨段思维链并清理正文头部闭合标签`);
        return true;
    } catch (error) {
        console.warn(`${LOG_PREFIX} [截断续写] 跨段思维链缝合失败`, error);
        return false;
    } finally {
        run.stitchingSelf = false;
    }
}

async function evaluateTruncationContinue(run) {
    const context = getContext();
    const failedStream = run.processor?.isStopped === true && run.processor?.isFinished === false;

    if (
        !isTruncationRunCurrent(run, context)
        || isCurrentGenerationStopped()
        || (!failedStream && (run.processor?.abortController?.signal?.aborted || run.processor?.isStopped))
    ) {
        finishTruncationContinueRun(run, false);
        return;
    }

    // 黑名单重试优先：如果黑名单模块还在检测/等待重试，让其先裁决
    if (extensionState.generateBlacklistRetry?.run) {
        if (Date.now() >= run.settleDeadline) {
            finishTruncationContinueRun(run, true);
        } else {
            queueTruncationCheck(run, 150);
        }
        return;
    }

    // 等待酒馆完成流式收尾与保存，避免在未落盘时发起 continue
    const processor = context.streamingProcessor;
    const waitingForSave = script.isChatSaving;
    const waitingForSend = script.is_send_press && !run.uiLocked;
    const waitingForStream = processor && !(processor === run.processor && failedStream);
    if (waitingForSave || waitingForSend || waitingForStream) {
        if (Date.now() >= run.settleDeadline) {
            globalThis.toastr?.warning('等待酒馆收尾超时，已停止截断自动续写，当前回复已保留。', TRUNCATION_TOAST_TITLE);
            finishTruncationContinueRun(run, true);
        } else {
            queueTruncationCheck(run, 120);
        }
        return;
    }

    const tailIndex = context.chat.length - 1;
    const message = context.chat[tailIndex];
    if (
        tailIndex < run.minimumId
        || (run.messageId !== null && run.messageId !== tailIndex)
        || !message
        || message.is_user
        || message.is_system
    ) {
        finishTruncationContinueRun(run, true);
        return;
    }
    run.messageId = tailIndex;

    // 1. 若上一轮是思维链空正文截断后的续写，先尝试缝合跨段思维链
    if (run.phase === 'generating' && run.lastContinueSnapshot) {
        tryStitchSplitReasoning(run, context, tailIndex, message);

        // 2. 无进展/重复熔断：如果续写一次后内容几乎无实质增长，立即停止防死循环
        const afterSnapshot = {
            mes: String(message.mes || ''),
            reasoning: String(message.extra?.reasoning || ''),
        };
        if (!hasMeaningfulContinueProgress(run.lastContinueSnapshot, afterSnapshot)) {
            globalThis.toastr?.warning(
                '检测到本次续写未产生有效新内容，已触发保护熔断并保留当前回复。',
                TRUNCATION_TOAST_TITLE,
                { timeOut: 3500 },
            );
            finishTruncationContinueRun(run, true);
            return;
        }
        run.lastContinueSnapshot = null;
    }

    // 3. 检测当前回复是否仍存在截断
    const detection = detectReplyTruncation(message, buildDetectionOptions(context));
    if (!detection.truncated) {
        if (run.attempts > 0) {
            globalThis.toastr?.success(
                `截断续写完成（共续写 ${run.attempts} 次）。`,
                TRUNCATION_TOAST_TITLE,
                { timeOut: 2500 },
            );
        }
        finishTruncationContinueRun(run, true);
        return;
    }

    // 4. 检查独立最大续写次数上限
    if (run.attempts >= run.maxAttempts) {
        globalThis.toastr?.warning(
            `已达最大自动续写次数（${run.maxAttempts} 次），但${detection.reason}，已保留当前回复。`,
            TRUNCATION_TOAST_TITLE,
            { escapeHtml: true, timeOut: 4000 },
        );
        finishTruncationContinueRun(run, true);
        return;
    }

    // 5. 第一阶段：进入 1.5 秒可取消缓冲期（可点酒馆停止按钮取消）
    if (run.phase === 'generating') {
        run.phase = 'waiting';
        run.pendingDetection = detection;
        run.uiLocked = true;
        try {
            script.setSendButtonState?.(true);
            context.deactivateSendButtons?.();
        } catch {
            // ignore
        }
        globalThis.toastr?.info(
            `检测到${detection.reason}，1.5 秒后自动续写（第 ${run.attempts + 1}/${run.maxAttempts} 次）。`,
            TRUNCATION_TOAST_TITLE,
            { escapeHtml: true, timeOut: 2500 },
        );
        run.settleDeadline = Date.now() + GENERATE_RETRY_BASE_DELAY_MS + SETTLE_TIMEOUT_MS;
        queueTruncationCheck(run, GENERATE_RETRY_BASE_DELAY_MS);
        return;
    }

    // 6. 第二阶段：发起酒馆原生 continue，并武装一次性防失忆锚点钩子
    const activeDetection = run.pendingDetection || detection;
    run.attempts += 1;
    run.lastContinueSnapshot = {
        mes: String(message.mes || ''),
        reasoning: String(message.extra?.reasoning || ''),
        kind: activeDetection.kind,
        activeThinkingSpec: activeDetection.activeThinkingSpec,
    };

    const state = getTruncationContinueState();
    state.launching = run;
    state.pendingAnchor = {
        run,
        detection: activeDetection,
        armedAt: Date.now(),
    };

    try {
        await context.generate('continue', { automatic_trigger: true });
    } catch (error) {
        console.warn(`${LOG_PREFIX} [截断续写] 原生继续生成抛出异常`, error);
        finishTruncationContinueRun(run, false);
    } finally {
        if (state.launching === run) {
            finishTruncationContinueRun(run, false);
        }
    }
}

function bindGenerateTruncationContinueSettings({ saveSettings } = {}) {
    settings.generateTruncationContinueMaxAttempts = getTruncationContinueMaxAttempts();
    settings.generateTruncationContinueAnchorMode = normalizeAnchorMode(settings.generateTruncationContinueAnchorMode);

    const enabledEl = $('#bai_bai_toolkit_truncation_continue_enabled');
    const subPanel = $('#bai_bai_toolkit_truncation_continue_options');
    const maxAttemptsEl = $('#bai_bai_toolkit_truncation_continue_max_attempts');
    const bodyTagsEl = $('#bai_bai_toolkit_truncation_continue_body_tags');
    const checkThinkingEl = $('#bai_bai_toolkit_truncation_continue_check_thinking');
    const thinkingSubPanel = $('#bai_bai_toolkit_truncation_continue_thinking_options');
    const autoHostReasoningEl = $('#bai_bai_toolkit_truncation_continue_auto_host_reasoning');
    const hostReasoningPreviewEl = $('#bai_bai_toolkit_truncation_continue_host_reasoning_preview');
    const thinkingTagsEl = $('#bai_bai_toolkit_truncation_continue_thinking_tags');
    const checkCodeFenceEl = $('#bai_bai_toolkit_truncation_continue_check_code_fence');
    const anchorEnabledEl = $('#bai_bai_toolkit_truncation_continue_anchor_enabled');
    const anchorModeRow = $('#bai_bai_toolkit_truncation_continue_anchor_mode_row');
    const anchorModeEl = $('#bai_bai_toolkit_truncation_continue_anchor_mode');

    if (!enabledEl.length) {
        return;
    }

    const persist = () => {
        saveSettings?.();
    };

    const refreshHostTagPreview = () => {
        if (!hostReasoningPreviewEl.length) return;
        const hostSpec = extractHostReasoningTagSpec(getContext()?.powerUserSettings);
        if (hostSpec) {
            hostReasoningPreviewEl.text(`当前酒馆方案已识别：${hostSpec.open} … ${hostSpec.close}`);
        } else {
            hostReasoningPreviewEl.text('当前酒馆未配置推理起止标记（可在下方手动填自定义标签）');
        }
    };

    const syncVisibility = () => {
        const enabled = settings.generateTruncationContinueEnabled === true;
        subPanel.toggle(enabled);
        thinkingSubPanel.toggle(enabled && settings.generateTruncationContinueCheckThinking !== false);
        anchorModeRow.toggle(enabled && settings.generateTruncationContinueAnchorEnabled !== false);
        refreshHostTagPreview();
    };

    enabledEl
        .prop('checked', settings.generateTruncationContinueEnabled === true)
        .off('input.baiBaiToolkitTruncationContinue')
        .on('input.baiBaiToolkitTruncationContinue', function () {
            settings.generateTruncationContinueEnabled = Boolean($(this).prop('checked'));
            if (!settings.generateTruncationContinueEnabled) {
                finishTruncationContinueRun(undefined, false);
            }
            syncVisibility();
            persist();
        });

    maxAttemptsEl
        .val(String(getTruncationContinueMaxAttempts()))
        .off('change.baiBaiToolkitTruncationContinue')
        .on('change.baiBaiToolkitTruncationContinue', function () {
            settings.generateTruncationContinueMaxAttempts = clampTruncationContinueMaxAttempts($(this).val());
            $(this).val(String(settings.generateTruncationContinueMaxAttempts));
            persist();
        });

    bodyTagsEl
        .val(typeof settings.generateTruncationContinueBodyTags === 'string'
            ? settings.generateTruncationContinueBodyTags
            : TRUNCATION_CONTINUE_DEFAULT_BODY_TAGS)
        .off('input.baiBaiToolkitTruncationContinue')
        .on('input.baiBaiToolkitTruncationContinue', function () {
            settings.generateTruncationContinueBodyTags = String($(this).val() || '');
            persist();
        });

    checkThinkingEl
        .prop('checked', settings.generateTruncationContinueCheckThinking !== false)
        .off('input.baiBaiToolkitTruncationContinue')
        .on('input.baiBaiToolkitTruncationContinue', function () {
            settings.generateTruncationContinueCheckThinking = Boolean($(this).prop('checked'));
            syncVisibility();
            persist();
        });

    autoHostReasoningEl
        .prop('checked', settings.generateTruncationContinueAutoReadHostReasoning !== false)
        .off('input.baiBaiToolkitTruncationContinue')
        .on('input.baiBaiToolkitTruncationContinue', function () {
            settings.generateTruncationContinueAutoReadHostReasoning = Boolean($(this).prop('checked'));
            refreshHostTagPreview();
            persist();
        });

    thinkingTagsEl
        .val(String(settings.generateTruncationContinueThinkingTags || ''))
        .off('input.baiBaiToolkitTruncationContinue')
        .on('input.baiBaiToolkitTruncationContinue', function () {
            settings.generateTruncationContinueThinkingTags = String($(this).val() || '');
            persist();
        });

    checkCodeFenceEl
        .prop('checked', settings.generateTruncationContinueCheckCodeFence === true)
        .off('input.baiBaiToolkitTruncationContinue')
        .on('input.baiBaiToolkitTruncationContinue', function () {
            settings.generateTruncationContinueCheckCodeFence = Boolean($(this).prop('checked'));
            persist();
        });

    anchorEnabledEl
        .prop('checked', settings.generateTruncationContinueAnchorEnabled !== false)
        .off('input.baiBaiToolkitTruncationContinue')
        .on('input.baiBaiToolkitTruncationContinue', function () {
            settings.generateTruncationContinueAnchorEnabled = Boolean($(this).prop('checked'));
            syncVisibility();
            persist();
        });

    anchorModeEl
        .val(normalizeAnchorMode(settings.generateTruncationContinueAnchorMode))
        .off('change.baiBaiToolkitTruncationContinue')
        .on('change.baiBaiToolkitTruncationContinue', function () {
            settings.generateTruncationContinueAnchorMode = normalizeAnchorMode($(this).val());
            $(this).val(settings.generateTruncationContinueAnchorMode);
            persist();
        });

    getTruncationContinueState().refreshHostTagPreview = refreshHostTagPreview;
    syncVisibility();
}

export {
    bindGenerateTruncationContinueSettings,
    finishTruncationContinueRun,
    getTruncationContinueMaxAttempts,
    installGenerateTruncationContinue,
};
