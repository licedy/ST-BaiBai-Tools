// 流式生成时跳过美化正则（纯前端本地化实现，兼容 TauriTavern 2.5 与原版酒馆）:
// 流式期间每个 tick 都会把正在生成的整条消息重新跑一遍显示正则。
// 状态栏/前端美化面板这类正则的替换内容里带 ``` 代码块，流式预览时每 tick 重跑会导致严重卡顿。
// 本实现通过拦截 streamingProcessor 的同步流式预览渲染 (writeMesText / onProgressStreaming non-final)，
// 在单次同步 messageFormatting 调用栈内临时跳过替换内容包含 ``` 的美化正则，并在 finally 中立即恢复；
// 生成结束 (isFinished / isFinal) 或中断补渲时正常执行完整美化正则。
import { chat, event_types, eventSource, streamingProcessor, updateMessageBlock } from '@sillytavern/script';
import { getScriptsByType, regex_placement, SCRIPT_TYPES } from '@sillytavern/scripts/extensions/regex/engine';
import { STREAMING_REGEX_DEFER_BRIDGE_KEY, STREAMING_REGEX_DEFER_REPLACE_MARKER, STREAMING_REGEX_DEFER_STATE_KEY } from './constants.js';
import { LOG_PREFIX, extensionState, settings } from './state.js';

const STREAMING_PROCESSOR_PATCH_FLAG = '__baiBaiToolkitStreamingRegexDeferPatched';

function getStreamingRegexDeferState() {
    return extensionState[STREAMING_REGEX_DEFER_STATE_KEY] ??= {
        installed: false,
        pending: null,
        activeDepth: 0,
        bypassCount: 0,
    };
}

function runWithoutStreamingRegexDefer(callback) {
    const state = getStreamingRegexDeferState();
    state.bypassCount = (state.bypassCount || 0) + 1;
    try {
        return callback();
    } finally {
        state.bypassCount = Math.max(0, (state.bypassCount || 1) - 1);
    }
}

function isStreamingBeautifyRegexScript(script) {
    if (!script || script.disabled) {
        return false;
    }

    if (typeof script.replaceString !== 'string' || !script.replaceString.includes(STREAMING_REGEX_DEFER_REPLACE_MARKER)) {
        return false;
    }

    if (Array.isArray(script.placement) && script.placement.length > 0 && !script.placement.includes(regex_placement.AI_OUTPUT)) {
        return false;
    }

    return true;
}

function temporarilyDisableStreamingBeautifyRegexes(processor) {
    const restorers = [];
    const scriptTypes = [SCRIPT_TYPES?.GLOBAL, SCRIPT_TYPES?.SCOPED, SCRIPT_TYPES?.PRESET].filter(v => v !== undefined);

    for (const scriptType of scriptTypes) {
        let scripts = null;
        try {
            scripts = getScriptsByType(scriptType);
        } catch {
            scripts = null;
        }

        if (!Array.isArray(scripts)) {
            continue;
        }

        for (const script of scripts) {
            if (!isStreamingBeautifyRegexScript(script)) {
                continue;
            }

            const prevDisabled = script.disabled;
            script.disabled = true;
            restorers.push(() => {
                script.disabled = prevDisabled;
            });
        }
    }

    if (restorers.length > 0 && processor && processor.messageId >= 0) {
        const state = getStreamingRegexDeferState();
        const message = chat?.[processor.messageId];
        if (message && state.pending?.processor !== processor) {
            state.pending = { processor, messageId: processor.messageId, message };
        }
    }

    return restorers;
}

function runWithStreamingBeautifyRegexesDeferred(processor, callback) {
    if (
        settings.streamingRegexDeferEnabled === false
        || !processor
        || processor.isFinished
        || processor.isStopped
        || !(processor.messageId >= 0)
    ) {
        return callback();
    }

    const state = getStreamingRegexDeferState();
    if (state.bypassCount > 0 || state.activeDepth > 0) {
        return callback();
    }

    state.activeDepth += 1;
    const restorers = temporarilyDisableStreamingBeautifyRegexes(processor);
    try {
        return callback();
    } finally {
        for (let i = restorers.length - 1; i >= 0; i--) {
            try {
                restorers[i]();
            } catch {
                // ignore restore errors
            }
        }
        state.activeDepth = Math.max(0, state.activeDepth - 1);
    }
}

function ensureStreamingProcessorPatched(processor = streamingProcessor) {
    if (!processor || typeof processor !== 'object' || processor[STREAMING_PROCESSOR_PATCH_FLAG]) {
        return;
    }

    Object.defineProperty(processor, STREAMING_PROCESSOR_PATCH_FLAG, {
        value: true,
        configurable: true,
        enumerable: false,
    });

    if (typeof processor.writeMesText === 'function') {
        const originalWriteMesText = processor.writeMesText;
        processor.writeMesText = function (...args) {
            return runWithStreamingBeautifyRegexesDeferred(this, () => originalWriteMesText.apply(this, args));
        };
    }

    if (typeof processor.onProgressStreaming === 'function') {
        const originalOnProgressStreaming = processor.onProgressStreaming;
        processor.onProgressStreaming = function (messageId, text, isFinal, ...rest) {
            if (!isFinal && typeof this.writeMesText !== 'function') {
                return runWithStreamingBeautifyRegexesDeferred(
                    this,
                    () => originalOnProgressStreaming.call(this, messageId, text, isFinal, ...rest),
                );
            }
            return originalOnProgressStreaming.call(this, messageId, text, isFinal, ...rest);
        };
    }
}

function applyStreamingRegexDefer() {
    installStreamingRegexDeferBridge();
    ensureStreamingProcessorPatched();

    const state = getStreamingRegexDeferState();
    if (state.installed || typeof eventSource?.on !== 'function') {
        return;
    }

    state.installed = true;

    const registerFirst = (event, handler) => {
        if (!event) {
            return;
        }
        if (typeof eventSource.makeFirst === 'function') {
            eventSource.makeFirst(event, handler);
        } else {
            eventSource.on(event, handler);
        }
    };

    registerFirst(event_types.STREAM_TOKEN_RECEIVED, () => {
        ensureStreamingProcessorPatched();
    });

    registerFirst(event_types.GENERATION_STARTED, () => {
        ensureStreamingProcessorPatched();
    });

    // 抢在其它监听器(酒馆助手重建 iframe、生成结束定位等)之前补渲,让它们拿到完整渲染后的楼层。
    registerFirst(event_types.CHARACTER_MESSAGE_RENDERED, () => flushStreamingRegexDeferredRender({ emitUpdated: false }));
    registerFirst(event_types.GENERATION_ENDED, () => flushStreamingRegexDeferredRender({ emitUpdated: true }));

    if (event_types.CHAT_CHANGED) {
        eventSource.on(event_types.CHAT_CHANGED, () => {
            state.pending = null;
        });
    }
}

function installStreamingRegexDeferBridge() {
    const existing = globalThis[STREAMING_REGEX_DEFER_BRIDGE_KEY];
    const bridge = existing && typeof existing === 'object' ? existing : {};

    bridge.installed = true;
    bridge.version = 1;
    bridge.beforeScript = beforeStreamingRegexScript;
    globalThis[STREAMING_REGEX_DEFER_BRIDGE_KEY] = bridge;
}

function beforeStreamingRegexScript(script, text, context) {
    if (getStreamingRegexDeferState().bypassCount > 0
        || settings.streamingRegexDeferEnabled === false
        || context?.isMarkdown !== true
        || context.depth !== 0
        || context.placement !== regex_placement.AI_OUTPUT
        || script?.disabled
        || typeof script?.replaceString !== 'string'
        || !script.replaceString.includes(STREAMING_REGEX_DEFER_REPLACE_MARKER)) {
        return undefined;
    }

    const processor = streamingProcessor;
    if (!processor || processor.isFinished || processor.isStopped || !(processor.messageId >= 0)) {
        return undefined;
    }

    const message = chat[processor.messageId];
    if (!message || context.characterOverride !== message.name) {
        return undefined;
    }

    const state = getStreamingRegexDeferState();
    if (state.pending?.processor !== processor) {
        state.pending = { processor, messageId: processor.messageId, message };
    }

    return text;
}

function flushStreamingRegexDeferredRender({ emitUpdated = false } = {}) {
    const state = getStreamingRegexDeferState();
    const pending = state.pending;
    if (!pending) {
        return;
    }

    const { processor, messageId, message } = pending;
    if (!processor.isStopped) {
        // 还在生成就继续等;已经 isFinished 的那次最终渲染不会跳过,不用补。
        if (processor.isFinished) {
            state.pending = null;
        }
        return;
    }

    state.pending = null;
    if (chat[messageId] !== message) {
        return;
    }

    try {
        updateMessageBlock(messageId, message);
        if (emitUpdated && typeof eventSource?.emit === 'function' && event_types?.MESSAGE_UPDATED) {
            void Promise.resolve(eventSource.emit(event_types.MESSAGE_UPDATED, messageId)).catch(() => {});
        }
    } catch (error) {
        console.debug(`${LOG_PREFIX} streaming regex deferred render failed`, error);
    }
}

// 纯前端实现无需依赖柏宝库修改 engine.js，在 TauriTavern 2.5 与原版酒馆下均原生支持。
function isStreamingRegexDeferSupported() {
    return true;
}

export {
    applyStreamingRegexDefer,
    ensureStreamingProcessorPatched,
    isStreamingRegexDeferSupported,
    runWithoutStreamingRegexDefer,
};

