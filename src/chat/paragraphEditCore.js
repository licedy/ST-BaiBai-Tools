// 三击段落精准编辑 — 纯文本定位与偏移替换核心（无宿主导入，可直接单测）
// 1. 保留原始文本偏移区间 [start, end]，彻底杜绝 rawText.replace() 误改前面隐藏的 <think> 或重复句；
// 2. 支持普通自然段、特殊标题块、【时间线节点摘要】、分隔线 hr、代码块、正则渲染卡片重合度匹配；
// 3. 当存在多处命中时，优先避开 <think>/<thinking> 隐藏区，并按点击偏移量选择最近的一处。

function escapeRegex(string) {
    return String(string || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripZeroWidth(text) {
    return String(text || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
}

function getFlexibleFingerprint(text) {
    if (!text) {
        return '';
    }
    return String(text)
        .replace(/<[^>]+>/g, '')
        .replace(/[\s`*~_#\-|·•◎♡→/\\"'“”‘’()（）【】[\],，.。:：;；!！?？]/g, '')
        .trim();
}

function extractTokens(text) {
    if (!text) {
        return [];
    }
    const cleaned = String(text).replace(/<[^>]+>/g, ' ');
    const matches = cleaned.match(/[\u4e00-\u9fa5]{2,}|[a-zA-Z0-9._\-:°]+/g) || [];
    return [...new Set(matches.filter(t => t.length >= 2))];
}

function findThinkRanges(rawText) {
    const ranges = [];
    const regex = /<(?:think|thinking)\b[^>]*>[\s\S]*?<\/(?:think|thinking)>/gi;
    let match;
    while ((match = regex.exec(rawText)) !== null) {
        ranges.push({ start: match.index, end: match.index + match[0].length });
    }
    return ranges;
}

function isRangeInsideSpans(start, end, spans) {
    for (const span of spans) {
        if (start >= span.start && end <= span.end) {
            return true;
        }
    }
    return false;
}

function trimSliceRange(rawText, start, end) {
    let s = start;
    let e = end;
    while (s < e && /\s/.test(rawText[s])) {
        s += 1;
    }
    while (e > s && /\s/.test(rawText[e - 1])) {
        e -= 1;
    }
    if (s >= e) {
        return null;
    }
    return {
        start: s,
        end: e,
        text: rawText.slice(s, e),
    };
}

/**
 * 将原始消息按空行、外层包裹标签（<content>/<thinking> 等）与 HTML 注释切分成带精确偏移量的段落列表。
 */
function splitRawParagraphsWithOffsets(rawText) {
    const source = String(rawText || '');
    if (!source) {
        return [];
    }

    const thinkSpans = findThinkRanges(source);
    const separatorRegex = /<!--[\s\S]*?-->|^[ \t]*<\/?(?:content|thinking|think|output|response|story|body|main)>[ \t]*(?:\r?\n|$)|\r?\n[ \t]*\r?\n+/gim;

    const segments = [];
    let cursor = 0;
    let match;

    while ((match = separatorRegex.exec(source)) !== null) {
        const piece = trimSliceRange(source, cursor, match.index);
        if (piece) {
            piece.insideThink = isRangeInsideSpans(piece.start, piece.end, thinkSpans);
            segments.push(piece);
        }
        cursor = match.index + match[0].length;
    }

    const tail = trimSliceRange(source, cursor, source.length);
    if (tail) {
        tail.insideThink = isRangeInsideSpans(tail.start, tail.end, thinkSpans);
        segments.push(tail);
    }

    return segments;
}

function splitRawLinesWithOffsets(rawText) {
    const source = String(rawText || '');
    if (!source) {
        return [];
    }

    const thinkSpans = findThinkRanges(source);
    const lines = [];
    let cursor = 0;

    while (cursor <= source.length) {
        const nextNl = source.indexOf('\n', cursor);
        const lineEnd = nextNl === -1 ? source.length : nextNl;
        const piece = trimSliceRange(source, cursor, lineEnd);
        if (piece) {
            piece.insideThink = isRangeInsideSpans(piece.start, piece.end, thinkSpans);
            lines.push(piece);
        }
        if (nextNl === -1) {
            break;
        }
        cursor = nextNl + 1;
    }

    return lines;
}

function pickBestCandidate(candidates, expectedRawOffset = null, preferInsideThink = false) {
    if (!candidates.length) {
        return null;
    }
    if (candidates.length === 1) {
        return candidates[0];
    }

    const preferredPool = preferInsideThink
        ? candidates
        : candidates.filter(c => !c.insideThink);
    const pool = preferredPool.length > 0 ? preferredPool : candidates;

    if (!Number.isInteger(expectedRawOffset)) {
        return pool[0];
    }

    let best = pool[0];
    let bestDist = Number.POSITIVE_INFINITY;

    for (const item of pool) {
        const mid = (item.start + item.end) / 2;
        const dist = expectedRawOffset >= item.start && expectedRawOffset <= item.end
            ? 0
            : Math.min(Math.abs(expectedRawOffset - item.start), Math.abs(expectedRawOffset - item.end), Math.abs(expectedRawOffset - mid));
        if (dist < bestDist) {
            bestDist = dist;
            best = item;
        }
    }

    return best;
}

function findRegexMatchesWithOffsets(rawText, regex, thinkSpans) {
    const matches = [];
    const globalFlags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
    const re = new RegExp(regex.source, globalFlags);
    let m;
    while ((m = re.exec(rawText)) !== null) {
        const trimmed = trimSliceRange(rawText, m.index, m.index + m[0].length);
        if (trimmed) {
            trimmed.insideThink = isRangeInsideSpans(trimmed.start, trimmed.end, thinkSpans);
            matches.push(trimmed);
        }
        if (m[0].length === 0) {
            re.lastIndex += 1;
        }
    }
    return matches;
}

/**
 * 根据用户点击的可见文本与上下文信息，在 rawText 中精确定位要编辑的原文区间 { start, end, text }。
 */
function findBestRawSegmentRange(rawText, renderedText, {
    cardCleanText = '',
    isCodeBlock = false,
    isHr = false,
    expectedRawOffset = null,
    preferInsideThink = false,
} = {}) {
    const source = String(rawText || '');
    if (!source) {
        return null;
    }

    const thinkSpans = findThinkRanges(source);

    if (isHr) {
        const hrMatches = findRegexMatchesWithOffsets(source, /^([-*_])\1{2,}[ \t]*$/gm, thinkSpans);
        return pickBestCandidate(hrMatches, expectedRawOffset, preferInsideThink);
    }

    const cleanRendered = stripZeroWidth(renderedText);
    if (!cleanRendered) {
        return null;
    }

    // 0. 特殊区块匹配（时间线节点摘要 / 独立【短标题】块）
    if (cleanRendered.includes('时间线节点摘要')) {
        const matches = findRegexMatchesWithOffsets(
            source,
            /(【时间线节点摘要】[\s\S]*?)(?=\n\n<div align="center">【馆藏封存】<\/div>|$)/g,
            thinkSpans,
        );
        const picked = pickBestCandidate(matches, expectedRawOffset, preferInsideThink);
        if (picked) {
            return picked;
        }
    } else if (cleanRendered.startsWith('【') && cleanRendered.endsWith('】') && cleanRendered.length < 20) {
        const titleEscaped = escapeRegex(cleanRendered);
        const matches = findRegexMatchesWithOffsets(
            source,
            new RegExp(`(${titleEscaped}[\\s\\S]*?)(?=\\n\\n【|$)`, 'g'),
            thinkSpans,
        );
        const picked = pickBestCandidate(matches, expectedRawOffset, preferInsideThink);
        if (picked) {
            return picked;
        }
    }

    const renderedFp = getFlexibleFingerprint(cleanRendered);

    // 1. 点击在 <pre>/<code> 内时优先匹配三反引号代码块
    if (isCodeBlock) {
        const codeMatches = findRegexMatchesWithOffsets(source, /```[\s\S]*?```|~~~[\s\S]*?~~~/g, thinkSpans);
        const matchedBlocks = codeMatches.filter(
            block => block.text.includes(cleanRendered)
                || (renderedFp.length >= 2 && getFlexibleFingerprint(block.text).includes(renderedFp)),
        );
        const picked = pickBestCandidate(matchedBlocks, expectedRawOffset, preferInsideThink);
        if (picked) {
            return picked;
        }
    }

    const rawParagraphs = splitRawParagraphsWithOffsets(source);

    // 2. 单个自然段精确包含匹配 / 弹性指纹匹配
    const exactParaHits = [];
    const fpParaHits = [];

    for (const p of rawParagraphs) {
        if (p.text.includes(cleanRendered)) {
            exactParaHits.push(p);
        } else if (renderedFp.length >= 2 && getFlexibleFingerprint(p.text).includes(renderedFp)) {
            fpParaHits.push(p);
        }
    }

    if (exactParaHits.length > 0) {
        return pickBestCandidate(exactParaHits, expectedRawOffset, preferInsideThink);
    }
    if (fpParaHits.length > 0) {
        return pickBestCandidate(fpParaHits, expectedRawOffset, preferInsideThink);
    }

    // 3. 针对正则美化渲染卡片（调换顺序/增加装饰词），做单段分词重合度匹配
    const candidates = [cleanRendered];
    const cleanCard = stripZeroWidth(cardCleanText);
    if (cleanCard && cleanCard.length < 600 && !candidates.includes(cleanCard)) {
        candidates.push(cleanCard);
    }

    let bestScore = 0;
    let bestHits = [];

    for (const cand of candidates) {
        const candTokens = extractTokens(cand);
        if (!candTokens.length) {
            continue;
        }

        for (const p of rawParagraphs) {
            const pPlain = p.text.replace(/<[^>]+>/g, ' ');
            let hitCount = 0;
            for (const token of candTokens) {
                if (pPlain.includes(token)) {
                    hitCount += 1;
                }
            }
            if (hitCount === 0) {
                continue;
            }

            const coverage = hitCount / candTokens.length;
            const pTokens = extractTokens(pPlain);
            const reverseCoverage = pTokens.length ? (hitCount / pTokens.length) : 0;
            const score = coverage * 0.6 + reverseCoverage * 0.4;

            if ((hitCount >= 2 || (candTokens.length === 1 && hitCount === 1)) && score >= 0.35) {
                if (score > bestScore + 0.02) {
                    bestScore = score;
                    bestHits = [p];
                } else if (Math.abs(score - bestScore) <= 0.02) {
                    bestHits.push(p);
                }
            }
        }
    }

    if (bestHits.length > 0) {
        return pickBestCandidate(bestHits, expectedRawOffset, preferInsideThink);
    }

    // 4. 单行回退匹配（未用空行隔开的单行文本）
    const rawLines = splitRawLinesWithOffsets(source);
    const exactLineHits = [];
    const fpLineHits = [];

    for (const line of rawLines) {
        if (line.text.includes(cleanRendered)) {
            exactLineHits.push(line);
        } else if (renderedFp.length >= 2 && getFlexibleFingerprint(line.text).includes(renderedFp)) {
            fpLineHits.push(line);
        }
    }

    if (exactLineHits.length > 0) {
        return pickBestCandidate(exactLineHits, expectedRawOffset, preferInsideThink);
    }
    if (fpLineHits.length > 0) {
        return pickBestCandidate(fpLineHits, expectedRawOffset, preferInsideThink);
    }

    return null;
}

/**
 * 按精确偏移区间替换原文（不走 String.prototype.replace，防止 $& / $1 误解析及误改前面重复文本）。
 */
function applyRawRangeReplacement(rawText, range, replacement) {
    const source = String(rawText || '');
    if (!range || !Number.isInteger(range.start) || !Number.isInteger(range.end)) {
        return null;
    }
    if (range.start < 0 || range.end > source.length || range.start > range.end) {
        return null;
    }
    if (typeof range.text === 'string' && source.slice(range.start, range.end) !== range.text) {
        return null;
    }
    return source.slice(0, range.start) + String(replacement ?? '') + source.slice(range.end);
}

/**
 * 将编辑后的正文同步写入 message.mes 与当前激活候选回复 message.swipes[message.swipe_id]。
 */
function applyEditedTextToMessageObject(message, finalText) {
    if (!message || typeof message !== 'object') {
        return false;
    }
    message.mes = finalText;
    if (
        Array.isArray(message.swipes)
        && Number.isInteger(message.swipe_id)
        && message.swipe_id >= 0
        && message.swipe_id < message.swipes.length
    ) {
        message.swipes[message.swipe_id] = finalText;
    }
    return true;
}

export {
    applyEditedTextToMessageObject,
    applyRawRangeReplacement,
    escapeRegex,
    extractTokens,
    findBestRawSegmentRange,
    findThinkRanges,
    getFlexibleFingerprint,
    splitRawLinesWithOffsets,
    splitRawParagraphsWithOffsets,
    stripZeroWidth,
};
