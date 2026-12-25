/**
 * 消息安全刷新与外部状态栏去重纯逻辑（无 DOM / 宿主副作用，便于单元测试）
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
const PAIRED_XML_BLOCK_REGEX = /<([a-z][a-z0-9_-]{1,31})(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;

function normalizeCompactText(value) {
    return String(value || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\s+/g, '')
        .trim();
}

function isFrontendHtmlCodeText(text) {
    const raw = String(text || '');
    if (raw.length < 16) {
        return false;
    }
    return /(?:<!doctype\s+html\b|<html[\s>]|<head[\s>]|<body[\s>])/i.test(raw);
}

/**
 * 从消息原文中提取自定义 XML 状态栏块（如 <newspaper>...</newspaper>）的紧凑特征片段，
 * 用于在 DOM 层面精准匹配挂载到 .mes_block 外部的状态栏卡片，避免误伤普通插件 UI。
 */
function extractCustomXmlStatusPayloads(rawText) {
    const text = String(rawText || '');
    if (!text || !text.includes('<')) {
        return [];
    }

    const payloads = [];
    const seenTags = new Set();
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

        if (uniqueTokens.length === 0) {
            const fallback = normalizeCompactText(inner);
            if (fallback.length >= 4) {
                uniqueTokens.push(fallback.slice(0, 60));
            }
        }

        if (uniqueTokens.length > 0) {
            const key = `${tag}:${uniqueTokens[0]}`;
            if (!seenTags.has(key)) {
                seenTags.add(key);
                payloads.push({
                    tag,
                    isExplicitStatusTag: EXPLICIT_STATUS_BAR_TAG_REGEX.test(`<${tag}>`),
                    tokens: uniqueTokens,
                });
            }
        }
    }

    return payloads;
}

function doesTextMatchAnyStatusPayload(compactText, payloads) {
    if (!compactText || !Array.isArray(payloads) || payloads.length === 0) {
        return false;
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
            return true;
        }
    }

    return false;
}

/**
 * 判定挂载在 .mes_block 外部（.mes_text 之外）的状态栏卡片是否已与 .mes_text 内可见渲染结果重复。
 */
function isExternalStatusBarDuplicateOfMesText({
    extCompactText = '',
    mesCompactText = '',
    extIsStatusCard = false,
    payloads = [],
    extHasRichMarker = false,
    mesHasRichMarker = false,
} = {}) {
    if (!mesCompactText) {
        return false;
    }

    if (extCompactText.length >= 8 && mesCompactText.includes(extCompactText)) {
        return true;
    }

    if (extIsStatusCard && Array.isArray(payloads) && payloads.length > 0) {
        for (const payload of payloads) {
            const tokens = Array.isArray(payload?.tokens) ? payload.tokens : [];
            if (tokens.length === 0) {
                continue;
            }
            let matchedInExt = 0;
            let matchedInMes = 0;
            let maxMatchedLen = 0;
            for (const token of tokens) {
                const inExt = extCompactText.includes(token);
                const inMes = mesCompactText.includes(token);
                if (inExt) {
                    matchedInExt += 1;
                }
                if (inMes) {
                    matchedInMes += 1;
                }
                if (inExt && inMes && token.length > maxMatchedLen) {
                    maxMatchedLen = token.length;
                }
            }
            const required = tokens.length >= 2 ? 2 : 1;
            if (matchedInExt >= required && matchedInMes >= required && (required >= 2 || maxMatchedLen >= 6)) {
                return true;
            }
        }
    }

    return false;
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

    // 仅跳过纯显示（markdownOnly）正则；未勾选 markdownOnly 或开启了 promptOnly 的正则（含部分变量脚本）一律放行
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
    doesTextMatchAnyStatusPayload,
    extractCustomXmlStatusPayloads,
    isExternalStatusBarDuplicateOfMesText,
    isFrontendHtmlCodeText,
    normalizeCompactText,
    shouldDeferStreamingRegexScript,
};
