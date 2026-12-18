// 截断自动续写 — 纯核心逻辑（零 DOM / 宿主强依赖，便于单测与跨环境复用）
// 职责：
// 1. 解析正文/思维链闭合标签规则（支持自动读取酒馆推理格式化起止标记 + 自定义标签/起止分隔符）；
// 2. 检测回复截断（原文未闭合思维链、仅剩 extra.reasoning 的空正文截断、未闭合正文标签、可选未闭合代码块）；
// 3. 判断续写是否有实质进展（无进展/重复熔断防死循环）；
// 4. 在仅属于插件自动续写的请求上构建并注入「防失忆截断锚点」上下文；
// 5. 修复思维链跨 extra.reasoning 与 mes 截断后出现的半段缝合问题。

const TRUNCATION_CONTINUE_MIN_ATTEMPTS = 1;
const TRUNCATION_CONTINUE_MAX_ATTEMPTS = 5;
const TRUNCATION_CONTINUE_DEFAULT_ATTEMPTS = 2;
const TRUNCATION_CONTINUE_DEFAULT_BODY_TAGS = 'content';
const TRUNCATION_CONTINUE_ANCHOR_MODES = new Set(['auto', 'force']);
const TRUNCATION_CONTINUE_MIN_PROGRESS_CHARS = 4;
const TRUNCATION_CONTINUE_ANCHOR_TAIL_LENGTH = 110;

const XML_TAG_NAME_RE = /^[a-zA-Z][\w:-]*$/;
const XML_OPEN_WRAPPER_RE = /^<([a-zA-Z][\w:-]*)(?:\s[^<>]*)?>$/;
const XML_PAIR_LINE_RE = /^<([a-zA-Z][\w:-]*)(?:\s[^<>]*)?>(?:\s*<\/\1\s*>)?$/i;

function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function clampTruncationContinueMaxAttempts(value) {
    const num = Math.trunc(Number(value));
    if (!Number.isFinite(num)) {
        return TRUNCATION_CONTINUE_DEFAULT_ATTEMPTS;
    }
    return Math.min(Math.max(num, TRUNCATION_CONTINUE_MIN_ATTEMPTS), TRUNCATION_CONTINUE_MAX_ATTEMPTS);
}

function normalizeAnchorMode(mode) {
    const normalized = String(mode || 'auto').trim().toLowerCase();
    return TRUNCATION_CONTINUE_ANCHOR_MODES.has(normalized) ? normalized : 'auto';
}

function makeXmlTagSpec(tagName) {
    const clean = String(tagName || '').trim();
    if (!XML_TAG_NAME_RE.test(clean)) {
        return null;
    }
    return {
        isXml: true,
        tagName: clean,
        open: `<${clean}>`,
        close: `</${clean}>`,
        label: `<${clean}>`,
    };
}

function makeDelimiterTagSpec(openRaw, closeRaw) {
    const open = String(openRaw || '').trim();
    const close = String(closeRaw || '').trim();
    if (!open || !close) {
        return null;
    }
    const openMatch = open.match(XML_OPEN_WRAPPER_RE);
    if (openMatch) {
        const tagName = openMatch[1];
        const expectedClose = new RegExp(`^</${escapeRegExp(tagName)}\\s*>$`, 'i');
        if (expectedClose.test(close)) {
            return makeXmlTagSpec(tagName);
        }
    }
    return {
        isXml: false,
        tagName: '',
        open,
        close,
        label: `${open}...${close}`,
    };
}

function parseSingleTagSpecLine(rawLine) {
    const line = String(rawLine || '').trim();
    if (!line) {
        return null;
    }

    // 1. 自定义起止分隔符格式：前缀 | 后缀
    const pipeIndex = line.indexOf('|');
    if (pipeIndex > 0 && pipeIndex < line.length - 1) {
        const left = line.slice(0, pipeIndex).trim();
        const right = line.slice(pipeIndex + 1).trim();
        const spec = makeDelimiterTagSpec(left, right);
        if (spec) {
            return spec;
        }
    }

    // 2. 带尖括号的 XML 标签写法：<content> 或 <content></content>
    const xmlPairMatch = line.match(XML_PAIR_LINE_RE);
    if (xmlPairMatch) {
        return makeXmlTagSpec(xmlPairMatch[1]);
    }

    // 3. 纯 XML 标签名写法：content / think / check_list
    if (XML_TAG_NAME_RE.test(line)) {
        return makeXmlTagSpec(line);
    }

    return null;
}

function dedupeTagSpecs(specs) {
    const result = [];
    const seen = new Set();
    for (const spec of specs) {
        if (!spec || !spec.open || !spec.close) {
            continue;
        }
        const key = spec.isXml
            ? `xml:${spec.tagName.toLowerCase()}`
            : `raw:${spec.open.toLowerCase()}\u0000${spec.close.toLowerCase()}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        result.push(spec);
    }
    return result;
}

/**
 * 解析多行标签配置文本，支持：
 * - 纯标签名：content / think / check_list
 * - XML 形式：<content> / <check_list></check_list>
 * - 自定义起止对：前缀 | 后缀（如 【思考】|【/思考】）
 */
function parseTagSpecs(rawText) {
    const lines = String(rawText || '').split(/\r?\n/);
    const specs = [];
    for (const line of lines) {
        const spec = parseSingleTagSpecLine(line);
        if (spec) {
            specs.push(spec);
        }
    }
    return dedupeTagSpecs(specs);
}

/**
 * 从酒馆 powerUserSettings.reasoning 读取当前激活的「推理内容格式化」起止标记。
 */
function extractHostReasoningTagSpec(powerUserSettings) {
    const reasoning = powerUserSettings?.reasoning;
    if (!reasoning || typeof reasoning !== 'object') {
        return null;
    }
    const open = String(reasoning.prefix || '').trim();
    const close = String(reasoning.suffix || '').trim();
    if (!open || !close || open === close) {
        return null;
    }
    return makeDelimiterTagSpec(open, close);
}

function collectThinkingTagSpecs({
    autoReadHost = true,
    customText = '',
    powerUserSettings = null,
} = {}) {
    const specs = [];
    if (autoReadHost) {
        const hostSpec = extractHostReasoningTagSpec(powerUserSettings);
        if (hostSpec) {
            specs.push(hostSpec);
        }
    }
    specs.push(...parseTagSpecs(customText));
    return dedupeTagSpecs(specs);
}

/**
 * 检查单个标签规则在文本中是否存在未闭合的起标签。
 * 未出现起标签返回 unclosed: false（不会误判不含该标签的普通回复）。
 */
function inspectTagSpecClosure(text, spec) {
    const source = String(text || '');
    if (!source || !spec) {
        return { unclosed: false, openCount: 0, closeCount: 0, lastOpenIndex: -1 };
    }

    if (spec.isXml && spec.tagName) {
        const escaped = escapeRegExp(spec.tagName);
        const tokenRe = new RegExp(`<(/?)${escaped}(?:\\s+[^<>]*?)?\\s*(/?)>`, 'gi');
        let depth = 0;
        let openCount = 0;
        let closeCount = 0;
        let lastOpenIndex = -1;
        let match;

        while ((match = tokenRe.exec(source)) !== null) {
            const isClosing = match[1] === '/';
            const isSelfClosing = match[2] === '/';
            if (isSelfClosing) {
                continue;
            }
            if (isClosing) {
                closeCount += 1;
                if (depth > 0) {
                    depth -= 1;
                }
            } else {
                openCount += 1;
                depth += 1;
                lastOpenIndex = match.index;
            }
        }

        return {
            unclosed: depth > 0,
            openCount,
            closeCount,
            lastOpenIndex,
        };
    }

    // 自定义非 XML 起止分隔符：按出现顺序做栈深计数
    const openEsc = escapeRegExp(spec.open);
    const closeEsc = escapeRegExp(spec.close);
    if (spec.open.toLowerCase() === spec.close.toLowerCase()) {
        const sameRe = new RegExp(openEsc, 'gi');
        let count = 0;
        let lastIndex = -1;
        let match;
        while ((match = sameRe.exec(source)) !== null) {
            count += 1;
            lastIndex = match.index;
        }
        return {
            unclosed: count % 2 === 1,
            openCount: Math.ceil(count / 2),
            closeCount: Math.floor(count / 2),
            lastOpenIndex: lastIndex,
        };
    }

    // 较长模式放前，避免 close 包含 open 前缀时错拆
    const openFirst = spec.open.length >= spec.close.length;
    const tokenRe = new RegExp(openFirst ? `(${openEsc})|(${closeEsc})` : `(${closeEsc})|(${openEsc})`, 'gi');
    let depth = 0;
    let openCount = 0;
    let closeCount = 0;
    let lastOpenIndex = -1;
    let match;

    while ((match = tokenRe.exec(source)) !== null) {
        const isOpen = openFirst ? Boolean(match[1]) : Boolean(match[2]);
        if (isOpen) {
            openCount += 1;
            depth += 1;
            lastOpenIndex = match.index;
        } else {
            closeCount += 1;
            if (depth > 0) {
                depth -= 1;
            }
        }
    }

    return {
        unclosed: depth > 0,
        openCount,
        closeCount,
        lastOpenIndex,
    };
}

/**
 * 检测文本中是否存在未闭合的 Markdown 代码块围栏（``` 或 ~~~）。
 */
function inspectCodeFenceClosure(text) {
    const lines = String(text || '').split(/\r?\n/);
    let inFence = false;
    let fenceChar = '';
    let fenceLength = 0;

    for (const line of lines) {
        const match = line.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
        if (!match) {
            continue;
        }
        const marker = match[1];
        const rest = match[2] || '';
        const char = marker[0];
        const length = marker.length;

        if (!inFence) {
            inFence = true;
            fenceChar = char;
            fenceLength = length;
        } else if (char === fenceChar && length >= fenceLength && rest.trim() === '') {
            inFence = false;
            fenceChar = '';
            fenceLength = 0;
        }
    }

    return {
        unclosed: inFence,
        fence: inFence ? fenceChar.repeat(fenceLength) : '',
    };
}

function extractAnchorTail(text, maxChars = TRUNCATION_CONTINUE_ANCHOR_TAIL_LENGTH) {
    const cleaned = String(text || '').replace(/\r\n/g, '\n').trimEnd();
    if (!cleaned) {
        return '';
    }
    if (cleaned.length <= maxChars) {
        return cleaned;
    }
    return cleaned.slice(-maxChars);
}

/**
 * 综合检测最新一条 AI 回复是否发生了截断。
 */
function detectReplyTruncation(message, {
    bodyTagsText = TRUNCATION_CONTINUE_DEFAULT_BODY_TAGS,
    checkThinking = true,
    autoReadHostReasoning = true,
    customThinkingTagsText = '',
    checkCodeFence = false,
    powerUserSettings = null,
} = {}) {
    const mes = String(message?.mes || '');
    const reasoning = String(message?.extra?.reasoning || '');
    const mesTrimmed = mes.trim();
    const reasoningTrimmed = reasoning.trim();

    const bodySpecs = parseTagSpecs(bodyTagsText);
    const thinkingSpecs = checkThinking
        ? collectThinkingTagSpecs({
            autoReadHost: autoReadHostReasoning,
            customText: customThinkingTagsText,
            powerUserSettings,
        })
        : [];

    const emptyResult = {
        truncated: false,
        kind: '',
        reason: '',
        unclosedSpecs: [],
        missingClosers: [],
        bodySpecs,
        anchorTail: '',
        thinkingContextToRestore: '',
        activeThinkingSpec: null,
    };

    // 1. 思维链在原文 mes 内未闭合（最常见的思维链截断形态）
    if (checkThinking && mesTrimmed.length > 0 && thinkingSpecs.length > 0) {
        const unclosedThinking = [];
        for (const spec of thinkingSpecs) {
            if (inspectTagSpecClosure(mes, spec).unclosed) {
                unclosedThinking.push(spec);
            }
        }
        if (unclosedThinking.length > 0) {
            const primary = unclosedThinking[0];
            return {
                truncated: true,
                kind: 'thinking_in_mes',
                reason: `思维链 ${primary.open} 未闭合（缺少 ${primary.close}）`,
                unclosedSpecs: unclosedThinking,
                missingClosers: unclosedThinking.map(s => s.close),
                bodySpecs,
                anchorTail: extractAnchorTail(mes),
                thinkingContextToRestore: '',
                activeThinkingSpec: primary,
            };
        }
    }

    // 2. 思维链已被抽进 extra.reasoning，但正文 mes 完全为空（在思考阶段用尽输出上限）
    if (checkThinking && mesTrimmed.length === 0 && reasoningTrimmed.length > 0) {
        const activeThinkingSpec = extractHostReasoningTagSpec(powerUserSettings)
            || thinkingSpecs[0]
            || makeXmlTagSpec('think');
        return {
            truncated: true,
            kind: 'thinking_only_empty_body',
            reason: `仅输出了思维链（未产出正文）`,
            unclosedSpecs: [activeThinkingSpec],
            missingClosers: [activeThinkingSpec.close],
            bodySpecs,
            anchorTail: extractAnchorTail(reasoning),
            thinkingContextToRestore: `${activeThinkingSpec.open}\n${reasoning.trimEnd()}`,
            activeThinkingSpec,
        };
    }

    // 正文为空且无思维链，属于空回复/失败响应，不做截断续写
    if (mesTrimmed.length === 0) {
        return emptyResult;
    }

    // 3. 正文监测标签未闭合（如存在 <content> 但缺少 </content>）
    if (bodySpecs.length > 0) {
        const unclosedBody = [];
        for (const spec of bodySpecs) {
            if (inspectTagSpecClosure(mes, spec).unclosed) {
                unclosedBody.push(spec);
            }
        }
        if (unclosedBody.length > 0) {
            const missingClosers = unclosedBody.map(s => s.close);
            return {
                truncated: true,
                kind: 'body_tag',
                reason: `正文缺少闭合标签 ${missingClosers.join('、')}`,
                unclosedSpecs: unclosedBody,
                missingClosers,
                bodySpecs,
                anchorTail: extractAnchorTail(mes),
                thinkingContextToRestore: '',
                activeThinkingSpec: null,
            };
        }
    }

    // 4. 可选：未闭合代码块围栏（防状态栏前端代码截断）
    if (checkCodeFence) {
        const fenceCheck = inspectCodeFenceClosure(mes);
        if (fenceCheck.unclosed) {
            return {
                truncated: true,
                kind: 'code_fence',
                reason: `代码块围栏（${fenceCheck.fence}）未闭合`,
                unclosedSpecs: [],
                missingClosers: [fenceCheck.fence],
                bodySpecs,
                anchorTail: extractAnchorTail(mes),
                thinkingContextToRestore: '',
                activeThinkingSpec: null,
            };
        }
    }

    return emptyResult;
}

/**
 * 判断一次自动续写后，内容是否有实质增长（防止空续写或原地重复死循环）。
 */
function hasMeaningfulContinueProgress(beforeSnapshot, afterSnapshot) {
    const beforeMes = String(beforeSnapshot?.mes || '');
    const beforeReasoning = String(beforeSnapshot?.reasoning || '');
    const afterMes = String(afterSnapshot?.mes || '');
    const afterReasoning = String(afterSnapshot?.reasoning || '');

    const beforeTotalLen = beforeMes.trim().length + beforeReasoning.trim().length;
    const afterTotalLen = afterMes.trim().length + afterReasoning.trim().length;
    const addedTotal = afterTotalLen - beforeTotalLen;

    if (addedTotal < TRUNCATION_CONTINUE_MIN_PROGRESS_CHARS) {
        return false;
    }

    // 若新追加的片段几乎完全重复截断前的尾部，说明模型卡死复读
    if (afterMes.startsWith(beforeMes) && beforeMes.length >= 40) {
        const appended = afterMes.slice(beforeMes.length).trim();
        if (appended.length >= 20 && beforeMes.trimEnd().endsWith(appended)) {
            return false;
        }
    }

    return true;
}

function getMessageTextContent(msg) {
    if (!msg) return '';
    if (typeof msg.content === 'string') return msg.content;
    if (Array.isArray(msg.content)) {
        return msg.content
            .filter(part => part && part.type === 'text' && typeof part.text === 'string')
            .map(part => part.text)
            .join('\n');
    }
    return '';
}

function setMessageTextContent(msg, nextText) {
    if (!msg) return;
    if (Array.isArray(msg.content)) {
        const nonTextParts = msg.content.filter(part => !part || part.type !== 'text');
        msg.content = [...nonTextParts, { type: 'text', text: nextText }];
        return;
    }
    msg.content = nextText;
}

/**
 * 构建精准的「防失忆截断续写指令」。
 */
function buildAnchorContinueInstruction(detection) {
    if (!detection || !detection.truncated) {
        return '';
    }

    const tail = detection.anchorTail ? detection.anchorTail.trim() : '';
    const tailBlock = tail ? `\n截断前的最后片段如下：\n「${tail}」\n` : '\n';
    const bodyReminder = Array.isArray(detection.bodySpecs) && detection.bodySpecs.length > 0
        ? `并继续按原格式输出完整正文（确保闭合 ${detection.bodySpecs.map(s => s.close).join('、')}）`
        : '并继续输出完整正文';

    if (detection.kind === 'thinking_in_mes' || detection.kind === 'thinking_only_empty_body') {
        const closeTag = detection.activeThinkingSpec?.close || detection.missingClosers[0] || '</think>';
        return (
            `[系统续写指令] 你上一条回复在思维链内部被截断，尚未闭合 ${closeTag}。${tailBlock}`
            + `请直接紧接上述末尾最后一个字无缝继续完成剩余思考并闭合 ${closeTag}，随后${bodyReminder}。`
            + `严禁重复已经输出的内容，不要从头重新开始，不要解释或道歉。`
        );
    }

    if (detection.kind === 'body_tag') {
        const closers = detection.missingClosers.join('、') || '</content>';
        return (
            `[系统续写指令] 你上一条回复在输出正文时被截断，尚未闭合 ${closers}。${tailBlock}`
            + `请直接紧接上述末尾最后一个字无缝续写剩余内容，自然写完本回合剧情并完整闭合 ${closers}。`
            + `严禁重复前文、不要重新开头、不要重新输出已开启的标签。`
        );
    }

    if (detection.kind === 'code_fence') {
        const fence = detection.missingClosers[0] || '```';
        return (
            `[系统续写指令] 你上一条回复在代码块内部被截断，尚未闭合 ${fence}。${tailBlock}`
            + `请直接紧接上述末尾无缝补全剩余代码并闭合 ${fence}（如有后续正文或标签请一并补完）。`
            + `严禁重复已输出的代码行或重新开头。`
        );
    }

    return '';
}

/**
 * 在 CHAT_COMPLETION_SETTINGS_READY 阶段，为插件自己发起的截断自动续写请求
 * 注入防失忆锚点与缺失的思维链上下文（不改动正常发送与手动续写）。
 */
function enhanceContinueCompletionPayload(body, detection, {
    anchorEnabled = true,
    anchorMode = 'auto',
} = {}) {
    if (!anchorEnabled || !detection?.truncated) {
        return { modified: false, strategy: 'disabled' };
    }
    if (!body || typeof body !== 'object' || !Array.isArray(body.messages) || body.messages.length === 0) {
        return { modified: false, strategy: 'no-messages' };
    }

    const mode = normalizeAnchorMode(anchorMode);
    const messages = body.messages;
    const instruction = buildAnchorContinueInstruction(detection);
    if (!instruction) {
        return { modified: false, strategy: 'no-instruction' };
    }

    let modified = false;

    // Step 1: 如果是「仅思维链、正文为空」截断，确保半截思维链真的存在于发给模型的上下文中
    if (detection.kind === 'thinking_only_empty_body' && detection.thinkingContextToRestore) {
        const lastMsg = messages[messages.length - 1];
        const prevMsg = messages.length >= 2 ? messages[messages.length - 2] : null;
        const tailProbe = detection.anchorTail.slice(-24).trim();

        const hasReasoningIn = (msg) => {
            if (!msg || msg.role !== 'assistant') return false;
            const text = getMessageTextContent(msg);
            if (!text.trim()) return false;
            return tailProbe ? text.includes(tailProbe) : true;
        };

        if (lastMsg.role === 'assistant') {
            if (!hasReasoningIn(lastMsg)) {
                const existing = getMessageTextContent(lastMsg).trim();
                setMessageTextContent(
                    lastMsg,
                    existing ? `${detection.thinkingContextToRestore}\n${existing}` : detection.thinkingContextToRestore,
                );
                modified = true;
            }
        } else if (lastMsg.role === 'user' && prevMsg?.role === 'assistant') {
            if (!hasReasoningIn(prevMsg)) {
                const existing = getMessageTextContent(prevMsg).trim();
                setMessageTextContent(
                    prevMsg,
                    existing ? `${detection.thinkingContextToRestore}\n${existing}` : detection.thinkingContextToRestore,
                );
                modified = true;
            }
        } else if (lastMsg.role === 'user') {
            // ST 在正文为空时甚至可能完全没把残缺的 assistant 放进 messages
            messages.push({ role: 'assistant', content: detection.thinkingContextToRestore });
            modified = true;
        }
    }

    // Step 2: 根据末尾角色与模式决定如何注入防失忆锚点指令
    const tailMsg = messages[messages.length - 1];
    const beforeTailMsg = messages.length >= 2 ? messages[messages.length - 2] : null;

    if (tailMsg.role === 'user' && beforeTailMsg?.role === 'assistant') {
        // 末尾已是 ST 追加的 Continue Nudge（Gemini / GPT / 关预填充场景）→ 升级为带断点锚点的精准指令
        setMessageTextContent(tailMsg, instruction);
        return { modified: true, strategy: 'replace-nudge' };
    }

    if (tailMsg.role === 'assistant') {
        if (mode === 'force') {
            // 强锚点模式：追加一条明确的 user 断点指令，专治不支持 Prefill 却误开预填充导致失忆的渠道
            messages.push({ role: 'user', content: instruction });
            return { modified: true, strategy: 'force-append-anchor' };
        }
        // 自动兼容模式：保留原生 assistant Prefill（Claude / DeepSeek 等原生无缝接续）
        return { modified, strategy: modified ? 'prefill-restored-thinking' : 'keep-prefill' };
    }

    // 其他末尾角色（如 system）：直接追加锚点提示
    messages.push({ role: 'user', content: instruction });
    return { modified: true, strategy: 'append-anchor' };
}

/**
 * 跨段思维链缝合：
 * 若续写前是「半截思维链在 extra.reasoning，正文 mes 为空」，
 * 续写后 ST 把「后半段思考</tag>\n<content>...</content>」直接拼进了 mes，
 * 本函数将闭合标签之前的后半段思考无缝缝合回 extra.reasoning，并让 mes 保持干净正文。
 */
function stitchSplitReasoningAfterContinue(beforeSnapshot, message, activeThinkingSpec) {
    if (!beforeSnapshot || beforeSnapshot.kind !== 'thinking_only_empty_body' || !activeThinkingSpec?.close) {
        return { stitched: false };
    }

    const beforeReasoning = String(beforeSnapshot.reasoning || '');
    const currentMes = String(message?.mes || '');
    const currentReasoning = String(message?.extra?.reasoning || '');

    if (!beforeReasoning.trim() || !currentMes.trim()) {
        return { stitched: false };
    }

    const closePattern = activeThinkingSpec.isXml && activeThinkingSpec.tagName
        ? new RegExp(`</${escapeRegExp(activeThinkingSpec.tagName)}\\s*>`, 'i')
        : new RegExp(escapeRegExp(activeThinkingSpec.close), 'i');

    const closeMatch = closePattern.exec(currentMes);
    if (!closeMatch) {
        return { stitched: false };
    }

    // 如果 mes 开头在闭合标签之前又出现了完整的起标签，说明模型重开了一段思维链，不强行拆合
    const prefixBeforeClose = currentMes.slice(0, closeMatch.index);
    const openPattern = activeThinkingSpec.isXml && activeThinkingSpec.tagName
        ? new RegExp(`<${escapeRegExp(activeThinkingSpec.tagName)}(?:\\s+[^<>]*?)?>`, 'i')
        : new RegExp(escapeRegExp(activeThinkingSpec.open), 'i');
    if (openPattern.test(prefixBeforeClose)) {
        return { stitched: false };
    }

    const reasoningTail = prefixBeforeClose.trimEnd();
    const baseReasoning = (currentReasoning || beforeReasoning).trimEnd();
    const nextReasoning = reasoningTail
        ? (baseReasoning ? `${baseReasoning}\n${reasoningTail.replace(/^\n+/, '')}` : reasoningTail)
        : baseReasoning;
    const nextMes = currentMes.slice(closeMatch.index + closeMatch[0].length).replace(/^\r?\n/, '');

    return {
        stitched: true,
        nextReasoning,
        nextMes,
    };
}

export {
    TRUNCATION_CONTINUE_ANCHOR_MODES,
    TRUNCATION_CONTINUE_ANCHOR_TAIL_LENGTH,
    TRUNCATION_CONTINUE_DEFAULT_ATTEMPTS,
    TRUNCATION_CONTINUE_DEFAULT_BODY_TAGS,
    TRUNCATION_CONTINUE_MAX_ATTEMPTS,
    TRUNCATION_CONTINUE_MIN_ATTEMPTS,
    buildAnchorContinueInstruction,
    clampTruncationContinueMaxAttempts,
    collectThinkingTagSpecs,
    detectReplyTruncation,
    enhanceContinueCompletionPayload,
    extractAnchorTail,
    extractHostReasoningTagSpec,
    hasMeaningfulContinueProgress,
    inspectCodeFenceClosure,
    inspectTagSpecClosure,
    normalizeAnchorMode,
    parseTagSpecs,
    stitchSplitReasoningAfterContinue,
};
