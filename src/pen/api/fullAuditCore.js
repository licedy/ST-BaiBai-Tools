// 柏宝砚「全文逐段过堂审读」纯算法核心（无浏览器/宿主副作用，可直接用于 Node 单元测试）

const THINKING_TAG_NAMES = 'think|thinking|thinging|reasoning|analysis|check_list|thought';
const THINKING_OPEN_RE = new RegExp(`<(${THINKING_TAG_NAMES})\\b[^>]*>`, 'i');

const PROTECTED_BLOCK_TAG_NAMES = 'details|horae|status|statusbar|status_bar|summary|style|script';
const PROTECTED_BLOCK_OPEN_RE = new RegExp(`<(${PROTECTED_BLOCK_TAG_NAMES})\\b[^>]*>`, 'i');

const CODE_FENCE_RE = /^\s*(`{3,}|~{3,})/;
const PURE_XML_WRAPPER_LINE_RE = /^<\/?[a-zA-Z_][\w:-]*(?:\s+[^<>]*)?>$/;

export const SAMPLE_AUDIT_RULES_TEMPLATE = `<HARD_BAN>
<!-- 在此粘贴你的硬性禁令条目，例如禁用句式、AI高频套话、禁用词汇等 -->
- 禁止使用“不是……而是……”及其变体句式推进情绪或拔高定义。
- 禁止出现“不容置疑”“某种名为……的情绪”“石子投入湖面”等套路化表达。
</HARD_BAN>

<Rhetorical_Devices>
<!-- 在此粘贴你的修辞与描写规范，例如比喻节制、感官描写要求等 -->
</Rhetorical_Devices>

<LANGUAGE_OVERRIDE>
<!-- 在此粘贴你的语言习惯、人称与文风覆盖规则 -->
</LANGUAGE_OVERRIDE>`;

export const DEFAULT_AUDIT_PROTOCOL_PROMPT = `<full_text_segmented_audit_protocol>
你将对已写完的当前楼层正文执行【单次请求 · 全文逐段过堂审读】。

### 核心裁决准则（只治真病灶，不误杀正常汉语）
1. **防换壳（治真病灶）**：按审读规则的“本意”与当前语境下的“实际观感”裁决。若句子实质落入了禁令要根治的套路、冗余、模板化句式或 AI 腔，即便换了近义词避开原词，也必须抓出并修改。
2. **防误杀（护正常汉语）**：禁令限制的是“滥用与坏写法”，不封杀语境中自然贴切的惯用表达与正常语法成分。词句在上下文里自然成立、未引发禁令指向的负面观感时，一律放行，严禁脱离语境牵强归类，严禁为了凑修改数量而硬挑刺。
3. **只修表达，不改剧情**：无实质问题，或修改后反而损失自然流畅度的段落，必须原样放行，不得擅自润色或扩写。确需修改时，仅修复违规表达，不得增删剧情事件、不得改变人物立场关系、叙述视角与原有露骨程度；规则与文风冲突时，规则优先。
4. **单段对齐**：每个 [seg:N] 对应原文的一个自然段。修订后的正文必须保持为单个自然段（内部不要换行拆段，也不要把相邻段合并）。

### 单次极速输出协议（严禁跳段，严禁重抄无问题原文）
请在本次回复中直接输出 <audit_output> 标签，并按 seg:1 到最后一段的顺序逐段给出裁决：
- **无实质问题的段落**：只输出一行注释 \`<!-- seg:N | 通过 -->\`，**绝对不要重复输出该段原文**！
- **确属实质违规的段落**：先输出一行注释 \`<!-- seg:N | 病灶：简明指出命中的规则或病灶（35字以内） -->\`，紧接着换行输出修订后的该段完整正文（不要带 \`[seg:N]\` 前缀，不要加解释）。

输出示例：
<audit_output>
<!-- seg:1 | 通过 -->
<!-- seg:2 | 病灶：命中“不是…而是…”套路句式及情绪贴标签 -->
他指节抵着桌沿停了一瞬，终究没把那句反驳说出口，只垂眼将杯底余温一饮而尽。
<!-- seg:3 | 通过 -->
</audit_output>

注意：除 <audit_output> 内的逐段注释与违规段修订正文外，不要输出多余寒暄、总结、字数统计或代码块围栏。
</full_text_segmented_audit_protocol>`;

/**
 * 与 state/ui.ts 中 splitParagraphs 完全一致的分段规则（每个非空行为一个段落，1-indexed）。
 * @param {string} text
 * @returns {Array<{ id: number, text: string }>}
 */
export function splitParagraphsForAudit(text) {
    const parts = String(text ?? '')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(part => part.trim())
        .filter(Boolean);
    return parts.map((part, index) => ({
        id: index + 1,
        text: part,
    }));
}

/**
 * 识别楼层中应受保护、绝不送入全文审读的段落（思维链、HTML注释、Markdown代码块、状态栏块、纯XML外壳标签行）。
 * @param {string} originalText
 * @param {Iterable<number>} [extraProtectedIds] 例如酒馆仅显示隐藏正则命中的行号
 */
export function partitionFloorForAudit(originalText, extraProtectedIds = []) {
    const paragraphs = splitParagraphsForAudit(originalText);
    const hardProtectedIds = new Set();

    let closingThinkRe = null;
    let closingProtectedTagRe = null;
    let activeFenceMarker = '';
    let inHtmlComment = false;

    for (const paragraph of paragraphs) {
        const line = paragraph.text;

        // 1. Markdown 围栏代码块 ``` / ~~~（状态栏、前端面板等）
        if (activeFenceMarker) {
            hardProtectedIds.add(paragraph.id);
            const fenceClose = new RegExp(`^\\s*${activeFenceMarker[0]}{${activeFenceMarker.length},}\\s*$`);
            if (fenceClose.test(line)) {
                activeFenceMarker = '';
            }
            continue;
        }
        const fenceMatch = CODE_FENCE_RE.exec(line);
        if (fenceMatch) {
            hardProtectedIds.add(paragraph.id);
            const marker = fenceMatch[1];
            const rest = line.slice(fenceMatch[0].length);
            // 单行闭合围栏如 ```text``` 则不跨行
            if (!rest.trim().endsWith(marker) || rest.trim() === marker) {
                activeFenceMarker = marker;
            }
            continue;
        }

        // 2. HTML 注释 <!-- ... -->（含历史草稿审读注释）
        if (inHtmlComment) {
            hardProtectedIds.add(paragraph.id);
            if (line.includes('-->')) {
                inHtmlComment = false;
            }
            continue;
        }
        if (line.startsWith('<!--')) {
            hardProtectedIds.add(paragraph.id);
            if (!line.includes('-->')) {
                inHtmlComment = true;
            }
            continue;
        }

        // 3. 思维链块 <think>...</think> 等
        if (closingThinkRe) {
            hardProtectedIds.add(paragraph.id);
            if (closingThinkRe.test(line)) {
                closingThinkRe = null;
            }
            continue;
        }
        const thinkOpen = THINKING_OPEN_RE.exec(line);
        if (thinkOpen) {
            hardProtectedIds.add(paragraph.id);
            const closeRe = new RegExp(`<\\/${thinkOpen[1]}\\s*>`, 'i');
            const afterOpen = line.slice(thinkOpen.index + thinkOpen[0].length);
            if (!closeRe.test(afterOpen)) {
                closingThinkRe = closeRe;
            }
            continue;
        }

        // 4. 状态栏 / 折叠详情等保护标签块 <details> / <horae> / <status>
        if (closingProtectedTagRe) {
            hardProtectedIds.add(paragraph.id);
            if (closingProtectedTagRe.test(line)) {
                closingProtectedTagRe = null;
            }
            continue;
        }
        const blockOpen = PROTECTED_BLOCK_OPEN_RE.exec(line);
        if (blockOpen) {
            hardProtectedIds.add(paragraph.id);
            const closeRe = new RegExp(`<\\/${blockOpen[1]}\\s*>`, 'i');
            const afterOpen = line.slice(blockOpen.index + blockOpen[0].length);
            if (!closeRe.test(afterOpen)) {
                closingProtectedTagRe = closeRe;
            }
            continue;
        }

        // 5. 独占一行的纯 XML/HTML 结构标签（如 <content>、</content>、<Draft>、</Draft>、--- 分隔符）
        if (PURE_XML_WRAPPER_LINE_RE.test(line) || /^[-*_]{3,}$/.test(line)) {
            hardProtectedIds.add(paragraph.id);
        }
    }

    const protectedParagraphIds = new Set(hardProtectedIds);
    const extraSet = new Set(extraProtectedIds || []);
    if (extraSet.size > 0) {
        const candidateCount = paragraphs.filter(p => !protectedParagraphIds.has(p.id) && !extraSet.has(p.id)).length;
        // 仅在合并额外隐藏行后仍剩有正文段落时才纳入，防止整楼被宽泛显示正则包住导致无可审段落
        if (candidateCount > 0) {
            for (const id of extraSet) {
                protectedParagraphIds.add(id);
            }
        }
    }

    const segments = [];
    const paragraphToSeg = new Map();
    let segCounter = 0;
    for (const paragraph of paragraphs) {
        if (protectedParagraphIds.has(paragraph.id)) {
            continue;
        }
        segCounter += 1;
        segments.push({
            seg: segCounter,
            paragraph: paragraph.id,
            paragraphId: paragraph.id,
            text: paragraph.text,
        });
        paragraphToSeg.set(paragraph.id, segCounter);
    }

    return {
        paragraphs,
        protectedIds: protectedParagraphIds,
        protectedParagraphIds,
        segments,
        paragraphToSeg,
    };
}

/**
 * 构建单次 API 全文逐段审读的用户任务指令。
 */
export function buildFullAuditUserPrompt({
    segments,
    auditRules = '',
    extraNote = '',
}) {
    const trimmedRules = String(auditRules ?? '').trim();
    const trimmedExtra = String(extraNote ?? '').trim();

    const formattedSegments = segments
        .map(item => `[seg:${item.seg}]\n${item.text}`)
        .join('\n\n');

    const rulesSection = trimmedRules
        ? `【写作审读规则库（唯一裁决依据）】\n${trimmedRules}`
        : '【写作审读规则库】\n（未提供额外自定义规则库，请结合下方本轮审读叮嘱，重点排查明显的模板化 AI 套话、重复句式与语病；自然成立的原句一律放行。）';

    const extraSection = trimmedExtra
        ? `\n\n【本轮补充审读叮嘱】\n${trimmedExtra}`
        : '';

    return `请对以下当前楼层的 ${segments.length} 个正文自然段（seg:1 至 seg:${segments.length}）依次执行逐段过堂审读，并在单次回复中按协议输出全部段落的裁决结果。

${rulesSection}${extraSection}

【待审读正文段落（共 ${segments.length} 段）】
${formattedSegments}`;
}

function stripLeadingReasoningBlocks(raw) {
    return String(raw ?? '')
        .replace(/<(?:think|thinking|thinging|reasoning|analysis)\b[^>]*>[\s\S]*?<\/(?:think|thinking|thinging|reasoning|analysis)\s*>/gi, '')
        .trim();
}

function isPassVerdictText(verdict) {
    const normalized = String(verdict ?? '')
        .replace(/^[\s|｜:：-]+/, '')
        .trim();
    if (!normalized) {
        return false;
    }
    if (/(?:病灶|违规|问题|修改|改为|替换|重写|删改)/.test(normalized) && !/^无(?:实质)?(?:问题|病灶|违规)/.test(normalized)) {
        return false;
    }
    return /^(?:通过|放行|无(?:实质)?(?:问题|病灶|违规)|无需修改|保留原句)(?:$|[\s。！!，,；;）)])/i.test(normalized);
}

function cleanAuditReason(verdict) {
    const normalized = String(verdict ?? '')
        .replace(/^[\s|｜:：-]+/, '')
        .replace(/^(?:病灶|问题|违规|修改理由|审读)\s*[:：]\s*/i, '')
        .trim();
    return normalized || '表达审读修订';
}

function cleanRevisedSegmentBody(bodyRaw, segNumber) {
    let text = String(bodyRaw ?? '').trim();
    if (!text) {
        return '';
    }
    // 清理可能尾随的进度注释、闭合标签或代码块围栏
    text = text
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<\/?(?:audit_output|Draft|content|answer)\b[^>]*>/gi, '')
        .trim();

    const fenced = text.match(/^```(?:\w+)?\s*\n([\s\S]*?)\n```$/);
    if (fenced) {
        text = fenced[1].trim();
    }

    // 清理模型偶发回显的 [seg:N] 或 P编号 前缀
    const prefixRe = new RegExp(`^(?:\\[\\s*seg\\s*:\\s*${segNumber}\\s*\\]|seg\\s*:\\s*${segNumber}\\b|\\[\\s*P\\d+\\s*\\])\\s*[:：]?\\s*`, 'i');
    text = text.replace(prefixRe, '').trim();

    // 清理偶发包裹的「改后：」「修订后：」前缀
    text = text.replace(/^(?:改后正文|修订后正文|修订后|修改后|最终正文)\s*[:：]\s*/, '').trim();

    // 将段内意外软换行合并为单自然段，确保与 splitParagraphs / applyParagraphReplacements 行号严丝合缝
    const lines = text
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
    if (lines.length <= 1) {
        return lines[0] ?? '';
    }
    return lines.reduce((acc, cur) => {
        if (!acc) return cur;
        const needSpace = /[A-Za-z0-9]$/.test(acc) && /^[A-Za-z0-9]/.test(cur);
        return needSpace ? `${acc} ${cur}` : `${acc}${cur}`;
    }, '');
}

/**
 * 解析单次 API 返回的全文逐段审读输出。
 * @param {string} raw 模型原始输出
 * @param {Array<{ seg: number, paragraphId: number, text: string }>} segments
 * @returns {{ changes: Array<{ paragraph: number, seg: number, replacement: string, reason: string }>, auditedCount: number, passedCount: number, allPassed: boolean }}
 */
export function parseFullAuditOutput(raw, segments) {
    if (!Array.isArray(segments) || segments.length === 0) {
        throw new Error('当前楼层没有可审读的正文段落');
    }

    const stripped = stripLeadingReasoningBlocks(raw);
    const scopedMatch = stripped.match(/<audit_output\b[^>]*>([\s\S]*?)<\/audit_output>/i);
    const targetText = (scopedMatch ? scopedMatch[1] : stripped).trim();

    const segMap = new Map(segments.map(item => [item.seg, item]));
    const markerRe = /<!--\s*seg\s*:\s*(\d+)\b([\s\S]*?)-->/gi;
    const matches = [...targetText.matchAll(markerRe)];

    if (matches.length > 0) {
        const byParagraph = new Map();
        let recognizedMarkers = 0;

        for (let i = 0; i < matches.length; i += 1) {
            const current = matches[i];
            const segNum = Number(current[1]);
            const segment = segMap.get(segNum);
            if (!segment) {
                continue;
            }
            recognizedMarkers += 1;

            const verdictPart = String(current[2] ?? '').trim();
            const bodyStart = (current.index ?? 0) + current[0].length;
            const bodyEnd = i + 1 < matches.length
                ? (matches[i + 1].index ?? targetText.length)
                : targetText.length;
            const bodyRaw = targetText.slice(bodyStart, bodyEnd);

            if (isPassVerdictText(verdictPart)) {
                continue;
            }

            const cleanedBody = cleanRevisedSegmentBody(bodyRaw, segNum);
            if (!cleanedBody || cleanedBody === segment.text) {
                continue;
            }

            byParagraph.set(segment.paragraphId, {
                paragraph: segment.paragraphId,
                seg: segNum,
                replacement: cleanedBody,
                reason: cleanAuditReason(verdictPart),
            });
        }

        if (recognizedMarkers > 0) {
            const changes = [...byParagraph.values()].sort((a, b) => a.paragraph - b.paragraph);
            return {
                changes,
                auditedCount: segments.length,
                passedCount: Math.max(0, segments.length - changes.length),
                allPassed: changes.length === 0,
            };
        }
    }

    // 兜底兼容：若部分模型未写 HTML 注释而改写成了 JSON {"changes":[{"seg":2,"replacement":"...","reason":"..."}]}
    const jsonStart = targetText.indexOf('{');
    const jsonEnd = targetText.lastIndexOf('}');
    if (jsonStart >= 0 && jsonEnd > jsonStart) {
        try {
            const parsed = JSON.parse(targetText.slice(jsonStart, jsonEnd + 1));
            if (parsed && Array.isArray(parsed.changes)) {
                const byParagraph = new Map();
                for (const item of parsed.changes) {
                    if (!item || typeof item !== 'object') continue;
                    const segNum = Number(item.seg ?? item.segment ?? item.paragraph);
                    const segment = segMap.get(segNum);
                    if (!segment || typeof item.replacement !== 'string') continue;
                    const cleanedBody = cleanRevisedSegmentBody(item.replacement, segNum);
                    if (!cleanedBody || cleanedBody === segment.text) continue;
                    byParagraph.set(segment.paragraphId, {
                        paragraph: segment.paragraphId,
                        seg: segNum,
                        replacement: cleanedBody,
                        reason: cleanAuditReason(item.reason ?? item.verdict ?? ''),
                    });
                }
                const changes = [...byParagraph.values()].sort((a, b) => a.paragraph - b.paragraph);
                return {
                    changes,
                    auditedCount: segments.length,
                    passedCount: Math.max(0, segments.length - changes.length),
                    allPassed: changes.length === 0,
                };
            }
        } catch {
            // ignore fallback JSON error
        }
    }

    throw new Error('AI 未按逐段审读协议（<!-- seg:N | 通过 / 病灶 -->）返回有效结果，请检查模型或重试');
}
