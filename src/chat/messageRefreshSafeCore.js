/**
 * 消息安全刷新、跨层/同层状态栏去重及脱敏 DOM 诊断快照纯逻辑（无 DOM / 宿主副作用，便于单元测试）
 */

const STANDARD_HTML_AND_PROSE_TAGS = new Set([
    'a', 'abbr', 'article', 'aside', 'audio', 'b', 'bdi', 'bdo', 'blockquote', 'body', 'br', 'button',
    'canvas', 'caption', 'center', 'cite', 'code', 'col', 'colgroup', 'data', 'dd', 'del', 'details',
    'dfn', 'dialog', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'font', 'footer', 'form',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hgroup', 'hr', 'html', 'i', 'iframe', 'img',
    'input', 'ins', 'kbd', 'label', 'legend', 'li', 'link', 'main', 'map', 'mark', 'menu', 'meta',
    'meter', 'nav', 'noscript', 'ol', 'optgroup', 'option', 'output', 'p', 'picture', 'pre', 'progress',
    'q', 'rp', 'rt', 'ruby', 's', 'samp', 'script', 'search', 'section', 'select', 'small', 'source',
    'span', 'strong', 'style', 'sub', 'summary', 'sup', 'svg', 'path', 'g', 'circle', 'rect', 'line',
    'polygon', 'polyline', 'table', 'tbody', 'td', 'template', 'textarea', 'tfoot', 'th', 'thead',
    'time', 'title', 'tr', 'track', 'u', 'ul', 'var', 'video', 'wbr',
    'think', 'thinking', 'thought', 'reasoning', 'content', 'story', 'chapter', 'response', 'reply',
    'text', 'narrative', 'prose', 'scene', 'dialogue', 'plot', 'main_text', 'body_text',
]);

const EXPLICIT_STATUS_BAR_TAG_REGEX = /<(?:newspaper|status_?bar|statusbar|novel_header|infobox|dashboard|hud_?panel|status_?card)\b/i;
const REASONING_OR_DRAFT_BLOCK_REGEX = /<(think|thinking|thought|reasoning|check_list|checklist)(?:\s[^>]*)?>[\s\S]*?<\/\1>|<(?:think|thinking|thought|reasoning)(?:\s[^>]*)?>[\s\S]*$/gi;
const PAIRED_XML_BLOCK_REGEX = /<([a-zA-Z\u4e00-\u9fa5][a-zA-Z0-9_\u4e00-\u9fa5-]{0,31})(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;

function normalizeCompactText(value) {
    return String(value || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\s+/g, '')
        .trim();
}

function hashCompactText(compactText) {
    const str = String(compactText || '');
    if (!str) {
        return '';
    }
    let hash = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

function countSubstringOccurrences(haystack, needle) {
    const src = String(haystack || '');
    const sub = String(needle || '');
    if (!src || !sub || sub.length > src.length) {
        return 0;
    }
    let count = 0;
    let pos = 0;
    while (pos <= src.length - sub.length) {
        const idx = src.indexOf(sub, pos);
        if (idx === -1) {
            break;
        }
        count += 1;
        pos = idx + sub.length;
    }
    return count;
}

function isFrontendHtmlCodeText(text) {
    const raw = String(text || '');
    if (raw.length < 16) {
        return false;
    }
    return /(?:<!doctype\s+html\b|<html[\s>]|<head[\s>]|<body[\s>])/i.test(raw);
}

function stripReasoningAndDraftBlocks(rawText) {
    const src = String(rawText || '');
    if (!src || !src.includes('<')) {
        return src;
    }
    REASONING_OR_DRAFT_BLOCK_REGEX.lastIndex = 0;
    return src.replace(REASONING_OR_DRAFT_BLOCK_REGEX, '');
}

/**
 * 从消息原文中提取自定义 XML 状态栏块（如 <newspaper>...</newspaper>）的紧凑特征片段与出现次数，
 * 用于在 DOM 层面精准匹配跨层（.mes_block vs .mes_text / .TH-streaming）及同层重复渲染的状态栏卡片。
 * 提取前自动剔除 <think>/<thinking>/<reasoning>/<check_list> 思维链草稿块，防止模型思考草稿虚增标签计数。
 */
function extractCustomXmlStatusPayloads(rawText) {
    const text = stripReasoningAndDraftBlocks(rawText);
    if (!text || !text.includes('<')) {
        return [];
    }

    const tagCounts = new Map();
    const rawMatches = [];
    PAIRED_XML_BLOCK_REGEX.lastIndex = 0;
    let match;

    while ((match = PAIRED_XML_BLOCK_REGEX.exec(text)) !== null) {
        const tag = String(match[1] || '').toLowerCase();
        if (!tag || STANDARD_HTML_AND_PROSE_TAGS.has(tag)) {
            continue;
        }
        const inner = String(match[2] || '').trim();
        if (!inner) {
            continue;
        }
        tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
        rawMatches.push({ tag, inner });
    }

    const payloads = [];
    const seenKeys = new Set();

    for (const item of rawMatches) {
        const { tag, inner } = item;
        const rawTokens = inner
            .split(/[\r\n|#／/✦•·｜]+/)
            .map(part => normalizeCompactText(part))
            .filter(part => part.length >= 2 && part.length <= 80);

        const uniqueTokens = [];
        const tokenSet = new Set();
        for (const tok of rawTokens) {
            if (!tokenSet.has(tok)) {
                tokenSet.add(tok);
                uniqueTokens.push(tok);
            }
            if (uniqueTokens.length >= 12) {
                break;
            }
        }

        const compactInner = normalizeCompactText(inner);
        if (uniqueTokens.length === 0 && compactInner.length >= 4) {
            uniqueTokens.push(compactInner.slice(0, 60));
        }

        if (uniqueTokens.length > 0) {
            const key = `${tag}:${uniqueTokens[0]}`;
            if (!seenKeys.has(key)) {
                seenKeys.add(key);
                payloads.push({
                    tag,
                    isExplicitStatusTag: EXPLICIT_STATUS_BAR_TAG_REGEX.test(`<${tag}>`),
                    occurrenceCount: tagCounts.get(tag) || 1,
                    compactInner,
                    tokens: uniqueTokens,
                });
            }
        }
    }

    return payloads;
}

function findMatchingStatusPayload(compactText, payloads) {
    if (!compactText || !Array.isArray(payloads) || payloads.length === 0) {
        return null;
    }

    for (const payload of payloads) {
        const tokens = Array.isArray(payload?.tokens) ? payload.tokens : [];
        if (tokens.length === 0) {
            continue;
        }

        let matched = 0;
        let longestMatchLen = 0;
        for (const token of tokens) {
            if (compactText.includes(token)) {
                matched += 1;
                if (token.length > longestMatchLen) {
                    longestMatchLen = token.length;
                }
            }
        }

        const requiredMatches = tokens.length >= 2 ? 2 : 1;
        if (matched >= requiredMatches && (matched >= 2 || longestMatchLen >= 6)) {
            return payload;
        }
    }

    return null;
}

function doesTextMatchAnyStatusPayload(compactText, payloads) {
    return Boolean(findMatchingStatusPayload(compactText, payloads));
}

/**
 * 判定挂载在 .mes_block / .mes 外部（正文容器之外）的状态栏卡片是否已与任一可见正文容器（.mes_text 或 .TH-streaming）重复。
 */
function isExternalStatusBarDuplicateOfMesText({
    extCompactText = '',
    mesCompactText = '',
    bodyCompactTexts = null,
    extIsStatusCard = false,
    payloads = [],
} = {}) {
    const candidateBodies = Array.isArray(bodyCompactTexts) && bodyCompactTexts.length > 0
        ? bodyCompactTexts.map(item => String(item || '')).filter(Boolean)
        : (mesCompactText ? [String(mesCompactText)] : []);

    if (candidateBodies.length === 0) {
        return false;
    }

    for (const bodyText of candidateBodies) {
        if (extCompactText.length >= 6 && bodyText.includes(extCompactText)) {
            return true;
        }

        if (Array.isArray(payloads) && payloads.length > 0 && (extIsStatusCard || extCompactText.length >= 10)) {
            for (const payload of payloads) {
                const tokens = Array.isArray(payload?.tokens) ? payload.tokens : [];
                if (tokens.length === 0) {
                    continue;
                }
                let matchedInExt = 0;
                let matchedInBody = 0;
                let maxMatchedLen = 0;
                for (const token of tokens) {
                    const inExt = extCompactText.includes(token);
                    const inBody = bodyText.includes(token);
                    if (inExt) {
                        matchedInExt += 1;
                    }
                    if (inBody) {
                        matchedInBody += 1;
                    }
                    if (inExt && inBody && token.length > maxMatchedLen) {
                        maxMatchedLen = token.length;
                    }
                }
                const required = tokens.length >= 2 ? 2 : 1;
                if (matchedInExt >= required && matchedInBody >= required && (required >= 2 || maxMatchedLen >= 6)) {
                    return true;
                }
            }
        }
    }

    return false;
}

/**
 * 识别单个可见正文容器（如 .mes_text 或 .TH-streaming）内部重复渲染的顶层状态栏卡片下标：
 * - 绝不触碰受保护节点（pre / code / iframe / .TH-render / style / script / textarea / 插件自有 UI）；
 * - 仅当两个顶层兄弟块可见紧凑文本完全一致（>= 12 字），且：
 *   a) 命中消息原文中仅出现 1 次的自定义 XML 标签（如 <newspaper>...</newspaper>），或
 *   b) 相邻并排且该段文字在消息原文中出现不超过 1 次
 *   时，判定为同层重复渲染，优先保留含 <style> 的那一份（若均含或均不含则保留后一份）。
 */
function findIntraContainerDuplicateIndices(blockDescriptors = [], payloads = [], rawMessageText = '') {
    if (!Array.isArray(blockDescriptors) || blockDescriptors.length < 2) {
        return [];
    }

    const compactRawMessage = normalizeCompactText(stripReasoningAndDraftBlocks(rawMessageText));
    const seenByCompactText = new Map();
    const indicesToRemove = new Set();

    for (let pos = 0; pos < blockDescriptors.length; pos++) {
        const desc = blockDescriptors[pos];
        if (!desc || desc.isProtected || desc.isHidden || desc.hasCodeOrIframe) {
            continue;
        }
        const compactText = normalizeCompactText(desc.compactText);
        if (compactText.length < 12) {
            continue;
        }

        const prevEntry = seenByCompactText.get(compactText);
        if (!prevEntry) {
            seenByCompactText.set(compactText, { desc, pos });
            continue;
        }

        const matchedPayload = findMatchingStatusPayload(compactText, payloads);
        const isIntentionalMultiXml = Boolean(matchedPayload && (matchedPayload.occurrenceCount || 1) > 1);
        if (isIntentionalMultiXml) {
            seenByCompactText.set(compactText, { desc, pos });
            continue;
        }

        const singleXmlOccurrence = Boolean(matchedPayload && (matchedPayload.occurrenceCount || 1) <= 1);

        let isAdjacentMeaningfulSibling = true;
        for (let k = prevEntry.pos + 1; k < pos; k++) {
            const between = blockDescriptors[k];
            if (
                between
                && !between.isIgnorableSpacer
                && !between.isPluginUiBadge
                && normalizeCompactText(between.compactText).length > 0
            ) {
                isAdjacentMeaningfulSibling = false;
                break;
            }
        }

        const rawOccurrenceCount = compactRawMessage ? countSubstringOccurrences(compactRawMessage, compactText) : 0;
        const singleAdjacentCard = isAdjacentMeaningfulSibling
            && compactText.length >= 16
            && rawOccurrenceCount <= 1;

        const classSig = typeof desc.classSignature === 'string' ? desc.classSignature : '';
        const prevClassSig = typeof prevEntry.desc.classSignature === 'string' ? prevEntry.desc.classSignature : '';
        const sameCustomStyledCard = Boolean(
            classSig
            && classSig === prevClassSig
            && rawOccurrenceCount <= 1,
        );

        if (!singleXmlOccurrence && !singleAdjacentCard && !sameCustomStyledCard) {
            seenByCompactText.set(compactText, { desc, pos });
            continue;
        }

        // 若前一份自带内联 <style> 而后一份没有，保留前一份、移除后一份；否则移除前一份、保留最新一份
        if (prevEntry.desc.hasInlineStyleTag && !desc.hasInlineStyleTag) {
            indicesToRemove.add(desc.index);
        } else {
            indicesToRemove.add(prevEntry.desc.index);
            seenByCompactText.set(compactText, { desc, pos });
        }
    }

    return Array.from(indicesToRemove).sort((a, b) => a - b);
}

/**
 * 将提取好的 DOM 节点树描述格式化为纯结构、零隐私正文的诊断文本，专供无 F12 的封包版 TauriTavern 一键复制排查。
 */
function formatSanitizedDomDiagnosticReport({
    version = '',
    timestamp = '',
    managedSurface = false,
    flags = {},
    floors = [],
} = {}) {
    const lines = [];
    lines.push(`[柏宝箱 DOM 结构诊断快照 v${version || 'unknown'}]`);
    if (timestamp) {
        lines.push(`time: ${timestamp}`);
    }
    lines.push(`managedChatSurface: ${Boolean(managedSurface)}`);
    const flagPairs = Object.entries(flags || {}).map(([k, v]) => `${k}=${Boolean(v)}`);
    if (flagPairs.length > 0) {
        lines.push(`flags: ${flagPairs.join(', ')}`);
    }

    if (!Array.isArray(floors) || floors.length === 0) {
        lines.push('floors: (none found in #chat)');
        return lines.join('\n');
    }

    const renderNodeLine = (node, indent = '  ') => {
        if (!node || typeof node !== 'object') {
            return;
        }
        const idPart = node.id ? `#${node.id}` : '';
        const clsList = Array.isArray(node.classes) && node.classes.length > 0
            ? `.${node.classes.join('.')}`
            : '';
        const meta = [];
        if (node.attrs && typeof node.attrs === 'object') {
            for (const [ak, av] of Object.entries(node.attrs)) {
                if (av !== undefined && av !== null && av !== '') {
                    meta.push(`${ak}="${String(av).slice(0, 40)}"`);
                }
            }
        }
        if (node.hiddenState) {
            meta.push(`hidden=${node.hiddenState}`);
        }
        if (typeof node.textLen === 'number' && node.textLen > 0) {
            meta.push(`textLen=${node.textLen}`);
        }
        if (node.textHash) {
            meta.push(`hash=${node.textHash}`);
        }
        if (node.matchedXmlTag) {
            meta.push(`xml=<${node.matchedXmlTag}>`);
        }
        if (node.childCount > (Array.isArray(node.children) ? node.children.length : 0)) {
            meta.push(`totalChildren=${node.childCount}`);
        }
        const metaStr = meta.length > 0 ? ` [${meta.join(' ')}]` : '';
        lines.push(`${indent}<${node.tag || 'node'}${idPart}${clsList}>${metaStr}`);

        if (Array.isArray(node.children)) {
            for (const child of node.children) {
                renderNodeLine(child, `${indent}  `);
            }
        }
    };

    for (const floor of floors) {
        lines.push('---');
        const xmlSummary = Array.isArray(floor.xmlTags) && floor.xmlTags.length > 0
            ? floor.xmlTags.map(item => `<${item.tag}>x${item.count}`).join(',')
            : 'none';
        lines.push(
            `floor mesid=${floor.mesId} is_user=${Boolean(floor.isUser)} is_system=${Boolean(floor.isSystem)} `
            + `swipe=${floor.swipeInfo || '0/1'} editing=${Boolean(floor.isEditing)} rawLen=${floor.rawLen || 0} xml=${xmlSummary}`,
        );
        if (floor.tree) {
            renderNodeLine(floor.tree, '  ');
        }
    }

    return lines.join('\n');
}

/**
 * 判定流式正则延迟模块是否允许在「同步流式预览单帧」期间跳过某条正则脚本：
 * 仅跳过纯显示美化正则（markdownOnly === true 且非 promptOnly），且替换内容包含 ``` 代码块；
 * 绝不跳过变量更新/提示词注入/非 AI_OUTPUT 正则。
 */
function shouldDeferStreamingRegexScript(script, { replaceMarker = '```', aiOutputPlacement = 2 } = {}) {
    if (!script || script.disabled) {
        return false;
    }

    if (script.markdownOnly !== true || script.promptOnly === true) {
        return false;
    }

    if (typeof script.replaceString !== 'string' || !script.replaceString.includes(replaceMarker)) {
        return false;
    }

    if (
        Array.isArray(script.placement)
        && script.placement.length > 0
        && !script.placement.includes(aiOutputPlacement)
    ) {
        return false;
    }

    return true;
}

export {
    EXPLICIT_STATUS_BAR_TAG_REGEX,
    countSubstringOccurrences,
    doesTextMatchAnyStatusPayload,
    extractCustomXmlStatusPayloads,
    findIntraContainerDuplicateIndices,
    findMatchingStatusPayload,
    formatSanitizedDomDiagnosticReport,
    hashCompactText,
    isExternalStatusBarDuplicateOfMesText,
    isFrontendHtmlCodeText,
    normalizeCompactText,
    shouldDeferStreamingRegexScript,
};
