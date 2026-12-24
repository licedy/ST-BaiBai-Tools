// 柏宝砚「全文逐段过堂审读」纯算法核心（无浏览器/宿主副作用，可直接用于 Node 单元测试）
// 包含：
// 1. 两级嵌套作用范围提取与剥离引擎（一级目标正文白名单标签 + 同行粘连外壳无损保留；二级带属性/自闭合/跨行/同名嵌套保护子标签栈式剥离；二级美化与特殊块正则屏蔽；单段手动打叉排除）
// 2. 多套写作审读规则库方案按「模型预设笺」模型关键字自动匹配
// 3. 单次 API 极速审读提示词构造与输出解析（含完整逐段过堂裁决明细 verdicts 供审读历史回放）

const PURE_XML_WRAPPER_LINE_RE = /^<\/?[a-zA-Z_\u4e00-\u9fa5][\w\u4e00-\u9fa5:-]*(?:\s+[^<>]*)?\/?>$/;
const VALID_TAG_NAME_RE = /^[a-zA-Z_\u4e00-\u9fa5][\w\u4e00-\u9fa5:-]*$/;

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

export const SAMPLE_POLISH_STYLE_TEMPLATE = `- 叙事质感：用具体可感的肢体微动作、物件触感与光影动线自然承载情绪，克制直接给角色心理贴形容词标签。
- 句式节奏：打散绵长粘腻的排比与套路复句，长短句错落有致，动作与停顿留有呼吸感。
- 对白鲜活度：贴合角色身份、性格与当前场域气氛，剔除书面化说教腔，但 100% 保留每句台词原本的潜台词与意图。`;

export const DEFAULT_POLISH_PROTOCOL_PROMPT = `<full_text_holistic_polish_protocol>
你将对已写完的当前楼层正文执行【单次请求 · 全文分块重写润色提质】。

### 三大铁律（提质不越界，自然避雷不换壳）
1. **剧情与状态栏锚点 100% 守恒（绝对红线）**：
   - 严禁增删任何剧情事件，严禁擅自推进到下一幕或替角色做新决定。
   - 角色所处位置、衣着状态、手持道具、伤势体感、时间天气必须 100% 与原稿一致（正文外围与段间已被剥离的状态栏、生图块与原剧情强绑定，擅改事实会导致严重穿帮）。
   - 人物对白的核心含义、情绪立场与原有露骨程度必须完整守恒。
2. **防缩写水化（篇幅与细节颗粒度守恒）**：
   - 每个 [block:N] 重写后的字数与动作/感官细节密度，必须保持在该块原稿的 **90%–115%** 区间。
   - 严禁把细致描写压缩成梗概摘要，严禁吞掉原有的微动作、视线交互与环境质感。
3. **整块重组提质 · 从源头自然避雷**：
   - 不要死盯原句骨架做生硬的“近义词找替”！允许在同一个 [block:N] 内部自由重组句群顺序、调整断句节奏、合理拆段或合段（块内多段之间用空行分隔）。
   - 将【写作避雷与禁词规则库】（若有）作为写作底线内化于心，在重写构句时从源头自然绕开所有陈词滥调、模板句式与 AI 腔，按【目标文风与润色导向】写出兼具画面感、节奏感与人物呼吸感的成品。
   - 若某一个 [block:N] 原稿本身已极度精炼传神且未触碰任何禁令，强改反而折损神韵时，可对该块输出 \`<!-- block:N | 保持原稿 -->\`。

### 单次极速输出协议（按 block:1 到最后一块依次输出，严禁跨块挪动剧情）
请在本次回复中直接输出 <polish_output> 标签，按 block:1 到最后一块的顺序依次给出结果：
- **已重写润色的区块**：先输出一行注释 \`<!-- block:N | 润色重点：简述本块节奏重组、避雷或质感提升点（35字以内） -->\`，紧接着换行输出重写后的该块完整正文（块内自然段之间用空行分隔，不要带 \`[block:N]\` 前缀，不要加任何标签或解释）。
- **原稿已极佳无需改动的区块**：只输出一行注释 \`<!-- block:N | 保持原稿 -->\`，不要重复抄写该块原文。

输出示例：
<polish_output>
<!-- block:1 | 润色重点：打散心理贴标签长句，改用挑灯与推杯动作自然落地 -->
窗外雨声渐歇，沈砚执起银签将灯芯挑亮半分。昏黄火光漫过案几，他指节抵着桌沿顿了一瞬，终究没把那句试探问出口。

“先坐吧。”他将热茶推过去，指尖在温热的杯壁上停了片刻。
<!-- block:2 | 保持原稿 -->
</polish_output>

注意：每个 [block:N] 之间可能夹有已被系统锁定的生图提示词或状态块，因此各区块的剧情范围必须严格留在本块之内，绝不能把 block:2 的剧情提前写进 block:1。除 <polish_output> 外不要输出多余寒暄或代码块围栏。
</full_text_holistic_polish_protocol>`;

export const WHITELIST_TAG_PRESETS = [
    { tag: 'context', label: 'context', chip: '<context> 正文' },
    { tag: 'content', label: 'content', chip: '<content> 正文' },
    { tag: 'story', label: 'story', chip: '<story> 正文' },
    { tag: '正文', label: '正文', chip: '<正文> 正文' },
];

export const PROTECTED_TAG_PRESETS = [
    { tag: 'status', label: '状态栏', chip: '<status> 状态栏' },
    { tag: 'summary', label: '摘要', chip: '<summary> 摘要' },
    { tag: 'options', label: '选项', chip: '<options> 选项' },
    { tag: 'newspaper', label: '报刊抬头', chip: '<newspaper> 报刊' },
    { tag: 'think', label: '思维链', chip: '<think> 思维链' },
    { tag: 'details', label: '折叠块', chip: '<details> 折叠块' },
];

export const SHIELD_REGEX_PRESETS = [
    {
        name: '生图块',
        pattern: '(?:image|img|pic|draw)###[\\s\\S]*?###',
        chip: 'image###...### 生图块',
    },
    {
        name: 'HTML注释',
        pattern: '<!--[\\s\\S]*?-->',
        chip: '<!-- ... --> 注释',
    },
    {
        name: '〖...〗状态栏',
        pattern: '〖[\\s\\S]*?〗',
        chip: '〖...〗 状态栏',
    },
    {
        name: '代码块',
        pattern: '```[\\s\\S]*?```',
        chip: '``` 代码块',
    },
    {
        name: '中文标签状态块',
        pattern: '<([\\u4e00-\\u9fa5][\\w\\u4e00-\\u9fa5-]*)\\b[^>]*>[\\s\\S]*?<\\/\\1\\s*>',
        chip: '<中文> 状态块',
    },
];

export function createDefaultAuditScope() {
    return {
        whitelistTags: [
            { id: 'wl-content', tag: 'content', label: 'content', enabled: true },
        ],
        protectedGroups: [
            { id: 'grp-default', name: '默认分组', enabled: true, collapsed: false },
        ],
        protectedTags: [
            { id: 'pt-think', tag: 'think', label: '思维链', groupId: 'grp-default', enabled: true },
            { id: 'pt-thinking', tag: 'thinking', label: '思维链', groupId: 'grp-default', enabled: true },
            { id: 'pt-reasoning', tag: 'reasoning', label: '推理块', groupId: 'grp-default', enabled: true },
            { id: 'pt-analysis', tag: 'analysis', label: '分析块', groupId: 'grp-default', enabled: true },
            { id: 'pt-details', tag: 'details', label: '折叠块', groupId: 'grp-default', enabled: true },
            { id: 'pt-status', tag: 'status', label: '状态栏', groupId: 'grp-default', enabled: true },
            { id: 'pt-horae', tag: 'horae', label: '状态栏', groupId: 'grp-default', enabled: true },
            { id: 'pt-newspaper', tag: 'newspaper', label: '报刊抬头', groupId: 'grp-default', enabled: true },
            { id: 'pt-summary', tag: 'summary', label: '摘要', groupId: 'grp-default', enabled: true },
            { id: 'pt-options', tag: 'options', label: '选项', groupId: 'grp-default', enabled: true },
        ],
        shieldRegexes: [
            {
                id: 'rx-image',
                name: '生图块',
                pattern: '(?:image|img|pic|draw)###[\\s\\S]*?###',
                enabled: true,
            },
            {
                id: 'rx-comment',
                name: 'HTML注释',
                pattern: '<!--[\\s\\S]*?-->',
                enabled: true,
            },
            {
                id: 'rx-codefence',
                name: '代码块',
                pattern: '(?:```|~~~)[\\s\\S]*?(?:```|~~~)',
                enabled: true,
            },
            {
                id: 'rx-cn-xml',
                name: '中文标签状态块',
                pattern: '<([\\u4e00-\\u9fa5][\\w\\u4e00-\\u9fa5-]*)\\b[^>]*>[\\s\\S]*?<\\/\\1\\s*>',
                enabled: true,
            },
            {
                id: 'rx-cn-xml-multiline',
                name: '中文未闭合兜底标签行',
                pattern: '^\\s*<[\\u4e00-\\u9fa5][\\w\\u4e00-\\u9fa5-]*\\b[^>]*>[^\\n]*$',
                enabled: false,
            },
        ],
    };
}

export function normalizeAuditScope(raw) {
    const defaults = createDefaultAuditScope();
    if (!raw || typeof raw !== 'object') {
        return defaults;
    }

    const whitelistTags = Array.isArray(raw.whitelistTags)
        ? raw.whitelistTags
            .filter(item => item && typeof item === 'object')
            .map((item, idx) => {
                const tag = sanitizeTagName(item.tag);
                if (!tag) return null;
                return {
                    id: typeof item.id === 'string' && item.id ? item.id : `wl-${idx}-${tag}`,
                    tag,
                    label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : tag,
                    enabled: item.enabled !== false,
                };
            })
            .filter(Boolean)
        : defaults.whitelistTags;

    const protectedGroups = Array.isArray(raw.protectedGroups) && raw.protectedGroups.length > 0
        ? raw.protectedGroups
            .filter(group => group && typeof group === 'object' && typeof group.name === 'string' && group.name.trim())
            .map((group, idx) => ({
                id: typeof group.id === 'string' && group.id ? group.id : `grp-${idx}`,
                name: group.name.trim(),
                enabled: group.enabled !== false,
                collapsed: group.collapsed === true,
            }))
        : defaults.protectedGroups;

    if (protectedGroups.length === 0) {
        protectedGroups.push({ id: 'grp-default', name: '默认分组', enabled: true, collapsed: false });
    }
    const validGroupIds = new Set(protectedGroups.map(g => g.id));
    const fallbackGroupId = protectedGroups[0].id;

    const protectedTags = Array.isArray(raw.protectedTags)
        ? raw.protectedTags
            .filter(item => item && typeof item === 'object')
            .map((item, idx) => {
                const tag = sanitizeTagName(item.tag);
                if (!tag) return null;
                const groupId = typeof item.groupId === 'string' && validGroupIds.has(item.groupId)
                    ? item.groupId
                    : fallbackGroupId;
                return {
                    id: typeof item.id === 'string' && item.id ? item.id : `pt-${idx}-${tag}`,
                    tag,
                    label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : '标签范围',
                    groupId,
                    enabled: item.enabled !== false,
                };
            })
            .filter(Boolean)
        : defaults.protectedTags;

    const shieldRegexes = Array.isArray(raw.shieldRegexes)
        ? raw.shieldRegexes
            .filter(item => item && typeof item === 'object' && typeof item.pattern === 'string' && item.pattern.trim())
            .map((item, idx) => ({
                id: typeof item.id === 'string' && item.id ? item.id : `rx-${idx}`,
                name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '正则屏蔽',
                pattern: item.pattern.trim(),
                enabled: item.enabled !== false,
            }))
        : defaults.shieldRegexes;

    return {
        whitelistTags,
        protectedGroups,
        protectedTags,
        shieldRegexes,
    };
}

export function sanitizeTagName(rawTag) {
    if (typeof rawTag !== 'string') return '';
    let cleaned = rawTag.trim();
    if (!cleaned) return '';
    // 支持 "<context> ... </context>" 或 "<status id='1'>" 或 "</status>"
    const match = cleaned.match(/^<\/?\s*([a-zA-Z_\u4e00-\u9fa5][\w\u4e00-\u9fa5:-]*)/);
    if (match) {
        cleaned = match[1];
    }
    return VALID_TAG_NAME_RE.test(cleaned) ? cleaned : '';
}

/**
 * 解析「标签输入栏」快捷语法，例如：
 * - "context" -> { tag: "context", label: "context" }
 * - "<context>//正文" -> { tag: "context", label: "正文" }
 * - "status//状态栏" -> { tag: "status", label: "状态栏" }
 */
export function parseTagRuleInput(rawInput, defaultLabel = '') {
    const trimmed = String(rawInput ?? '').trim();
    if (!trimmed) {
        return { ok: false, error: '请输入标签名' };
    }
    const slashIdx = trimmed.indexOf('//');
    const tagPart = (slashIdx >= 0 ? trimmed.slice(0, slashIdx) : trimmed).trim();
    const labelPart = (slashIdx >= 0 ? trimmed.slice(slashIdx + 2) : '').trim();
    const tag = sanitizeTagName(tagPart);
    if (!tag) {
        return { ok: false, error: '标签名格式无效（请填写如 content 或 <status>//状态栏）' };
    }
    return {
        ok: true,
        tag,
        label: labelPart || defaultLabel || tag,
    };
}

export function compileShieldRegex(rawPattern) {
    const trimmed = String(rawPattern ?? '').trim();
    if (!trimmed) return null;
    const slashMatch = trimmed.match(/^\/(.+)\/([a-z]*)$/i);
    if (slashMatch) {
        const rawFlags = slashMatch[2].toLowerCase();
        const flags = rawFlags.includes('g') ? rawFlags : `${rawFlags}g`;
        return new RegExp(slashMatch[1], flags);
    }
    return new RegExp(trimmed, 'gim');
}

/**
 * 解析「正则屏蔽输入栏」快捷语法，例如：
 * - "image###[\\s\\S]*?###//生图块" -> { pattern: "image###[\\s\\S]*?###", name: "生图块" }
 * - "/<!--.*?-->/gs//HTML注释" -> { pattern: "/<!--.*?-->/gs", name: "HTML注释" }
 */
export function parseRegexRuleInput(rawInput) {
    const trimmed = String(rawInput ?? '').trim();
    if (!trimmed) {
        return { ok: false, error: '请输入正则表达式' };
    }
    let patternPart = trimmed;
    let namePart = '';

    const lastCommentSep = trimmed.lastIndexOf('//');
    if (
        lastCommentSep > 0
        && trimmed[lastCommentSep - 1] !== '\\'
        && trimmed[lastCommentSep - 1] !== ':'
    ) {
        const candidateName = trimmed.slice(lastCommentSep + 2).trim();
        const candidatePattern = trimmed.slice(0, lastCommentSep).trim();
        if (candidatePattern && candidateName && !candidateName.includes('/')) {
            patternPart = candidatePattern;
            namePart = candidateName;
        }
    }

    try {
        compileShieldRegex(patternPart);
    } catch (error) {
        return {
            ok: false,
            error: `正则表达式语法无效：${error instanceof Error ? error.message : String(error)}`,
        };
    }

    return {
        ok: true,
        pattern: patternPart,
        name: namePart || '自定义屏蔽块',
    };
}

/**
 * 生成两级嵌套作用范围顶部实时状态摘要信息。
 */
export function summarizeAuditScope(rawScope) {
    const scope = normalizeAuditScope(rawScope);
    const activeWhitelist = scope.whitelistTags.filter(item => item.enabled);
    const enabledGroupIds = new Set(scope.protectedGroups.filter(g => g.enabled).map(g => g.id));
    const activeProtectedTags = scope.protectedTags.filter(
        item => item.enabled && enabledGroupIds.has(item.groupId),
    );
    const activeShieldRegexes = scope.shieldRegexes.filter(item => item.enabled);

    const targetDesc = activeWhitelist.length > 0
        ? `仅审读 ${activeWhitelist.map(item => `<${item.tag}>`).join(' / ')} 内部正文`
        : '对整条消息生效';

    return {
        activeWhitelist,
        enabledWhitelistTags: activeWhitelist.map(item => item.tag),
        activeProtectedTags,
        activeShieldRegexes,
        bannerText: `当前生效：${targetDesc}；内部已剥离 ${activeProtectedTags.length} 个保护子标签、${activeShieldRegexes.length} 条美化正则。`,
    };
}

function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 栈式平衡标签匹配器：自动支持带属性开标签 `<tag a="1">`、自闭合 `<tag />`、跨多行闭合与同名嵌套 `<tag>...<tag>...</tag>...</tag>`。
 * @param {string} text
 * @param {string} tagName
 * @returns {Array<{ outerStart: number, innerStart: number, innerEnd: number, outerEnd: number, selfClosing: boolean }>}
 */
export function findBalancedTagSpans(text, tagName) {
    const cleanTag = sanitizeTagName(tagName);
    if (!cleanTag || !text) return [];
    const escaped = escapeRegExp(cleanTag);
    // 匹配开标签、自闭合标签或闭标签；边界使用 (?=[\s/>]) 确保 <status> 不会误匹配 <statusbar>
    const tokenRe = new RegExp(
        `<(\\/)?${escaped}(?=[\\s/>])([^<>]*?)(\\/)?\\s*>`,
        'gi',
    );

    const spans = [];
    const stack = [];

    for (const match of text.matchAll(tokenRe)) {
        const index = match.index ?? 0;
        const fullToken = match[0];
        const isClosing = Boolean(match[1]);
        const attrPart = match[2] ?? '';
        const explicitSelfClose = Boolean(match[3]) || /\/\s*$/.test(attrPart);

        if (!isClosing && explicitSelfClose) {
            if (stack.length === 0) {
                spans.push({
                    outerStart: index,
                    innerStart: index + fullToken.length,
                    innerEnd: index + fullToken.length,
                    outerEnd: index + fullToken.length,
                    selfClosing: true,
                });
            }
            continue;
        }

        if (!isClosing) {
            stack.push({
                outerStart: index,
                innerStart: index + fullToken.length,
            });
        } else if (stack.length > 0) {
            const top = stack.pop();
            if (stack.length === 0 && top) {
                spans.push({
                    outerStart: top.outerStart,
                    innerStart: top.innerStart,
                    innerEnd: index,
                    outerEnd: index + fullToken.length,
                    selfClosing: false,
                });
            }
        }
    }

    return spans;
}

/**
 * 与 state/ui.ts 中 splitParagraphs 完全一致的分段规则（每个非空行为一个段落，1-indexed），
 * 同时附带在标准化文本中的精确字符起止区间 [start, end)。
 * @param {string} text
 * @returns {Array<{ id: number, text: string, start: number, end: number }>}
 */
export function splitParagraphsWithOffsets(text) {
    const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
    const result = [];
    let id = 0;

    for (const match of normalized.matchAll(/[^\n]+/g)) {
        const rawLine = match[0];
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        id += 1;
        const lineOffset = match.index ?? 0;
        const leadSpaces = rawLine.indexOf(trimmed);
        const start = lineOffset + Math.max(0, leadSpaces);
        const end = start + trimmed.length;
        result.push({
            id,
            text: trimmed,
            start,
            end,
        });
    }

    return result;
}

export function splitParagraphsForAudit(text) {
    return splitParagraphsWithOffsets(text).map(({ id, text: lineText }) => ({
        id,
        text: lineText,
    }));
}

function isStandaloneNonStoryText(str) {
    const trimmed = String(str ?? '').trim();
    if (!trimmed) return true;
    if (PURE_XML_WRAPPER_LINE_RE.test(trimmed)) return true;
    if (/^[-*_]{3,}$/.test(trimmed)) return true;
    return false;
}

/**
 * 按「两级嵌套作用范围 + 酒馆隐藏正则 + 用户单段手动打叉排除」划分当前楼层段落。
 *
 * @param {string} originalText
 * @param {Iterable<number>} [extraProtectedIds] 例如酒馆仅格式显示隐藏正则覆盖的行号
 * @param {object} [options]
 * @param {object} [options.auditScope] 两级嵌套作用范围配置
 * @param {Iterable<number>} [options.manualExcludedIds] 用户在审读列表点 × 手动排除的段落号
 */
export function partitionFloorForAudit(originalText, extraProtectedIds = [], options = {}) {
    const normalizedText = String(originalText ?? '').replace(/\r\n?/g, '\n');
    const paragraphsWithOffsets = splitParagraphsWithOffsets(normalizedText);
    const paragraphs = paragraphsWithOffsets.map(({ id, text }) => ({ id, text }));
    const textLen = normalizedText.length;

    const scope = normalizeAuditScope(options?.auditScope);
    const manualSet = new Set(options?.manualExcludedIds || []);

    // —— 一级：目标正文标签（白名单） ——
    const activeWhitelist = scope.whitelistTags.filter(item => item.enabled);
    const whitelistSpans = [];
    for (const item of activeWhitelist) {
        for (const span of findBalancedTagSpans(normalizedText, item.tag)) {
            if (!span.selfClosing && span.innerEnd > span.innerStart) {
                whitelistSpans.push(span);
            }
        }
    }

    const whitelistConfigured = activeWhitelist.length > 0;
    const whitelistMatched = whitelistSpans.length > 0;
    const whitelistFallback = whitelistConfigured && !whitelistMatched;

    const allowedMask = new Uint8Array(textLen);
    if (whitelistMatched) {
        for (const span of whitelistSpans) {
            allowedMask.fill(1, Math.max(0, span.innerStart), Math.min(textLen, span.innerEnd));
        }
    } else {
        allowedMask.fill(1);
    }

    // —— 二级 A：内部保护子标签（剥离，受分组总开关与单条开关共同控制） ——
    const shieldMask = new Uint8Array(textLen);
    const enabledGroupIds = new Set(scope.protectedGroups.filter(g => g.enabled).map(g => g.id));
    for (const item of scope.protectedTags) {
        if (!item.enabled || !enabledGroupIds.has(item.groupId)) continue;
        const spans = findBalancedTagSpans(normalizedText, item.tag);
        for (const span of spans) {
            shieldMask.fill(1, Math.max(0, span.outerStart), Math.min(textLen, span.outerEnd));
        }
        // 兜底：若思维链标签（如 <think>）或保护块未闭合到文末，仍保护未闭合尾部防泄漏（仅限常见思考标签）
        if (/^(?:think|thinking|thinging|reasoning|analysis)$/i.test(item.tag) && spans.length === 0) {
            const unclosedRe = new RegExp(`<${escapeRegExp(item.tag)}(?=[\\s>])[^>]*>[\\s\\S]*$`, 'i');
            const m = unclosedRe.exec(normalizedText);
            if (m && typeof m.index === 'number') {
                shieldMask.fill(1, m.index, textLen);
            }
        }
    }

    // —— 二级 B：内部美化与特殊块正则屏蔽 ——
    for (const item of scope.shieldRegexes) {
        if (!item.enabled || !item.pattern) continue;
        let compiled = null;
        try {
            compiled = compileShieldRegex(item.pattern);
        } catch {
            continue;
        }
        if (!compiled) continue;
        compiled.lastIndex = 0;
        let safety = 0;
        let match;
        while ((match = compiled.exec(normalizedText)) !== null && safety < 5000) {
            safety += 1;
            const start = match.index ?? 0;
            const len = match[0].length;
            if (len === 0) {
                compiled.lastIndex += 1;
                continue;
            }
            shieldMask.fill(1, Math.max(0, start), Math.min(textLen, start + len));
        }
    }

    // 先对每一行判定两级作用域自动剥离结果与同行粘连外壳（如 <content>第一段正文...）
    const scopeProtectedIds = new Set();
    const paragraphShellMap = new Map();

    for (const para of paragraphsWithOffsets) {
        let firstAuditable = -1;
        let lastAuditable = -1;

        for (let idx = para.start; idx < para.end; idx += 1) {
            const ch = normalizedText[idx];
            if (!ch || !ch.trim()) continue;
            const isAuditable = allowedMask[idx] === 1 && shieldMask[idx] === 0;
            if (isAuditable) {
                if (firstAuditable < 0) firstAuditable = idx;
                lastAuditable = idx;
            }
        }

        if (firstAuditable < 0 || lastAuditable < firstAuditable) {
            scopeProtectedIds.add(para.id);
            continue;
        }

        // 检查 [firstAuditable, lastAuditable] 内部是否存在被屏蔽的子块（例如正文段末尾或中间嵌了生图串/注释）
        let contiguous = true;
        for (let idx = firstAuditable; idx <= lastAuditable; idx += 1) {
            const ch = normalizedText[idx];
            if (ch && ch.trim() && (allowedMask[idx] !== 1 || shieldMask[idx] !== 0)) {
                contiguous = false;
                break;
            }
        }

        let cleanText = '';
        let prefix = '';
        let suffix = '';

        if (contiguous) {
            prefix = normalizedText.slice(para.start, firstAuditable);
            cleanText = normalizedText.slice(firstAuditable, lastAuditable + 1);
            suffix = normalizedText.slice(lastAuditable + 1, para.end);
        } else {
            // 若段中夹了行内注释/小标签，拼出纯可审正文供预览，同时若可审字符占比极低则整行视为保护块
            let auditableChars = 0;
            let totalNonSpace = 0;
            let extracted = '';
            for (let idx = para.start; idx < para.end; idx += 1) {
                const ch = normalizedText[idx];
                if (ch && ch.trim()) totalNonSpace += 1;
                if (allowedMask[idx] === 1 && shieldMask[idx] === 0) {
                    if (ch && ch.trim()) auditableChars += 1;
                    extracted += ch;
                }
            }
            if (totalNonSpace === 0 || auditableChars / totalNonSpace < 0.35) {
                scopeProtectedIds.add(para.id);
                continue;
            }
            cleanText = extracted.trim();
        }

        if (isStandaloneNonStoryText(cleanText)) {
            scopeProtectedIds.add(para.id);
            continue;
        }

        paragraphShellMap.set(para.id, {
            cleanText,
            prefix,
            suffix,
            contiguous,
        });
    }

    // 合并酒馆仅格式显示隐藏正则（仅在合并后仍剩有可审段落时纳入，防止宽泛显示正则误吞整楼）
    const extraSet = new Set(extraProtectedIds || []);
    if (extraSet.size > 0) {
        const remainingCount = paragraphs.filter(
            p => !scopeProtectedIds.has(p.id) && !extraSet.has(p.id),
        ).length;
        if (remainingCount > 0) {
            for (const id of extraSet) {
                scopeProtectedIds.add(id);
            }
        }
    }

    const manualExcludedIds = new Set();
    for (const id of manualSet) {
        if (!scopeProtectedIds.has(id) && paragraphs.some(p => p.id === id)) {
            manualExcludedIds.add(id);
        }
    }

    const protectedParagraphIds = new Set([...scopeProtectedIds, ...manualExcludedIds]);

    const segments = [];
    const paragraphToSeg = new Map();
    let segCounter = 0;

    for (const paragraph of paragraphs) {
        if (protectedParagraphIds.has(paragraph.id)) {
            continue;
        }
        const shell = paragraphShellMap.get(paragraph.id);
        const cleanText = shell ? shell.cleanText : paragraph.text;
        segCounter += 1;
        segments.push({
            seg: segCounter,
            paragraph: paragraph.id,
            paragraphId: paragraph.id,
            text: cleanText,
            fullLineText: paragraph.text,
            prefix: shell?.contiguous ? shell.prefix : '',
            suffix: shell?.contiguous ? shell.suffix : '',
        });
        paragraphToSeg.set(paragraph.id, segCounter);
    }

    return {
        paragraphs,
        protectedIds: protectedParagraphIds,
        protectedParagraphIds,
        scopeProtectedIds,
        manualExcludedIds,
        segments,
        paragraphToSeg,
        whitelistConfigured,
        whitelistMatched,
        whitelistFallback,
    };
}

/**
 * 按模型预设笺识别到的楼层原始模型名，匹配对应的审读规则库方案。
 * @param {Array<{ id: string, name: string, modelKeywords?: string, rules?: string, isDefault?: boolean }>} profiles
 * @param {string} detectedModel
 * @param {string} [preferredFallbackId]
 */
export function matchAuditRuleProfileByModel(profiles, detectedModel, preferredFallbackId = '') {
    const safeProfiles = Array.isArray(profiles) ? profiles.filter(p => p && typeof p === 'object') : [];
    if (safeProfiles.length === 0) {
        return {
            profile: null,
            matchedKeyword: '',
            autoMatched: false,
        };
    }

    const rawModel = typeof detectedModel === 'string' ? detectedModel.trim() : '';
    const modelLower = rawModel && rawModel !== '模型未记录' ? rawModel.toLowerCase() : '';

    if (modelLower) {
        for (const profile of safeProfiles) {
            const keywords = String(profile.modelKeywords ?? '')
                .split(/[,，、;；|\r\n]+/)
                .map(kw => kw.trim())
                .filter(Boolean);
            for (const kw of keywords) {
                if (modelLower.includes(kw.toLowerCase())) {
                    return {
                        profile,
                        matchedKeyword: kw,
                        autoMatched: true,
                    };
                }
            }
        }
    }

    const fallback = (preferredFallbackId && safeProfiles.find(p => p.id === preferredFallbackId))
        || safeProfiles.find(p => p.isDefault === true)
        || safeProfiles[0];

    return {
        profile: fallback,
        matchedKeyword: '',
        autoMatched: false,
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
    text = text
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<\/?(?:audit_output|Draft|content|answer)\b[^>]*>/gi, '')
        .trim();

    const fenced = text.match(/^```(?:\w+)?\s*\n([\s\S]*?)\n```$/);
    if (fenced) {
        text = fenced[1].trim();
    }

    const prefixRe = new RegExp(`^(?:\\[\\s*seg\\s*:\\s*${segNumber}\\s*\\]|seg\\s*:\\s*${segNumber}\\b|\\[\\s*P\\d+\\s*\\])\\s*[:：]?\\s*`, 'i');
    text = text.replace(prefixRe, '').trim();
    text = text.replace(/^(?:改后正文|修订后正文|修订后|修改后|最终正文)\s*[:：]\s*/, '').trim();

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

function composeSegmentReplacement(segment, cleanedBody) {
    const prefix = typeof segment.prefix === 'string' ? segment.prefix : '';
    const suffix = typeof segment.suffix === 'string' ? segment.suffix : '';
    return `${prefix}${cleanedBody}${suffix}`;
}

/**
 * 解析单次 API 返回的全文逐段审读输出。
 * @param {string} raw 模型原始输出
 * @param {Array<{ seg: number, paragraphId: number, text: string, fullLineText?: string, prefix?: string, suffix?: string }>} segments
 */
export function parseFullAuditOutput(raw, segments) {
    if (!Array.isArray(segments) || segments.length === 0) {
        throw new Error('当前楼层没有可审读的正文段落');
    }

    const rawOutput = String(raw ?? '').trim();
    const stripped = stripLeadingReasoningBlocks(rawOutput);
    const scopedMatch = stripped.match(/<audit_output\b[^>]*>([\s\S]*?)<\/audit_output>/i);
    const targetText = (scopedMatch ? scopedMatch[1] : stripped).trim();

    const segMap = new Map(segments.map(item => [item.seg, item]));
    const markerRe = /<!--\s*seg\s*:\s*(\d+)\b([\s\S]*?)-->/gi;
    const matches = [...targetText.matchAll(markerRe)];

    if (matches.length > 0) {
        const byParagraph = new Map();
        const verdictBySeg = new Map();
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
                verdictBySeg.set(segNum, {
                    seg: segNum,
                    paragraph: segment.paragraphId,
                    passed: true,
                    reason: '通过',
                    original: segment.text,
                    replacement: segment.text,
                });
                continue;
            }

            const cleanedBody = cleanRevisedSegmentBody(bodyRaw, segNum);
            if (!cleanedBody || cleanedBody === segment.text) {
                verdictBySeg.set(segNum, {
                    seg: segNum,
                    paragraph: segment.paragraphId,
                    passed: true,
                    reason: '通过（无实质变动）',
                    original: segment.text,
                    replacement: segment.text,
                });
                continue;
            }

            const reason = cleanAuditReason(verdictPart);
            const fullReplacement = composeSegmentReplacement(segment, cleanedBody);

            byParagraph.set(segment.paragraphId, {
                paragraph: segment.paragraphId,
                seg: segNum,
                replacement: fullReplacement,
                reason,
            });
            verdictBySeg.set(segNum, {
                seg: segNum,
                paragraph: segment.paragraphId,
                passed: false,
                reason,
                original: segment.text,
                replacement: cleanedBody,
            });
        }

        if (recognizedMarkers > 0) {
            const changes = [...byParagraph.values()].sort((a, b) => a.paragraph - b.paragraph);
            const verdicts = segments.map(segment => verdictBySeg.get(segment.seg) ?? {
                seg: segment.seg,
                paragraph: segment.paragraphId,
                passed: true,
                reason: '通过',
                original: segment.text,
                replacement: segment.text,
            });
            return {
                changes,
                verdicts,
                rawOutput,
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
                const verdictBySeg = new Map();
                for (const item of parsed.changes) {
                    if (!item || typeof item !== 'object') continue;
                    const segNum = Number(item.seg ?? item.segment ?? item.paragraph);
                    const segment = segMap.get(segNum);
                    if (!segment || typeof item.replacement !== 'string') continue;
                    const cleanedBody = cleanRevisedSegmentBody(item.replacement, segNum);
                    if (!cleanedBody || cleanedBody === segment.text) continue;
                    const reason = cleanAuditReason(item.reason ?? item.verdict ?? '');
                    byParagraph.set(segment.paragraphId, {
                        paragraph: segment.paragraphId,
                        seg: segNum,
                        replacement: composeSegmentReplacement(segment, cleanedBody),
                        reason,
                    });
                    verdictBySeg.set(segNum, {
                        seg: segNum,
                        paragraph: segment.paragraphId,
                        passed: false,
                        reason,
                        original: segment.text,
                        replacement: cleanedBody,
                    });
                }
                const changes = [...byParagraph.values()].sort((a, b) => a.paragraph - b.paragraph);
                const verdicts = segments.map(segment => verdictBySeg.get(segment.seg) ?? {
                    seg: segment.seg,
                    paragraph: segment.paragraphId,
                    passed: true,
                    reason: '通过',
                    original: segment.text,
                    replacement: segment.text,
                });
                return {
                    changes,
                    verdicts,
                    rawOutput,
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

function pushMergedDiffSpan(list, type, text) {
    if (!text) return;
    const prev = list[list.length - 1];
    if (prev && prev.type === type) {
        prev.text += text;
    } else {
        list.push({ type, text });
    }
}

function tokenizeForLargeDiff(str) {
    // 超长段落降级按中文单字 / 英文单词 / 标点切块做 LCS，确保毫秒级响应不卡界面
    return String(str).match(/[A-Za-z0-9_]+|\s+|[\u4e00-\u9fa5]|[^\sA-Za-z0-9_\u4e00-\u9fa5]/g) || [];
}

/**
 * 计算原文与改写结果的逐字/逐词差异片段，用于在对照审阅界面渲染淡淡的红绿底色高亮。
 * @param {string} originalText
 * @param {string} revisedText
 * @returns {{
 *   originalSpans: Array<{ type: 'equal' | 'del', text: string }>,
 *   revisedSpans: Array<{ type: 'equal' | 'add', text: string }>
 * }}
 */
export function computeInlineDiff(originalText, revisedText) {
    const orig = String(originalText ?? '');
    const rev = String(revisedText ?? '');

    if (orig === rev) {
        return {
            originalSpans: orig ? [{ type: 'equal', text: orig }] : [],
            revisedSpans: rev ? [{ type: 'equal', text: rev }] : [],
        };
    }
    if (!orig) {
        return {
            originalSpans: [],
            revisedSpans: rev ? [{ type: 'add', text: rev }] : [],
        };
    }
    if (!rev) {
        return {
            originalSpans: orig ? [{ type: 'del', text: orig }] : [],
            revisedSpans: [],
        };
    }

    const origChars = Array.from(orig);
    const revChars = Array.from(rev);

    // 1. O(N) 剥离完全一致的公共前缀与公共后缀
    let prefixLen = 0;
    const minLen = Math.min(origChars.length, revChars.length);
    while (prefixLen < minLen && origChars[prefixLen] === revChars[prefixLen]) {
        prefixLen += 1;
    }

    let origEnd = origChars.length;
    let revEnd = revChars.length;
    while (
        origEnd > prefixLen
        && revEnd > prefixLen
        && origChars[origEnd - 1] === revChars[revEnd - 1]
    ) {
        origEnd -= 1;
        revEnd -= 1;
    }

    const prefixStr = origChars.slice(0, prefixLen).join('');
    const suffixStr = origChars.slice(origEnd).join('');
    const midOrigSlice = origChars.slice(prefixLen, origEnd);
    const midRevSlice = revChars.slice(prefixLen, revEnd);

    const originalSpans = [];
    const revisedSpans = [];
    if (prefixStr) {
        pushMergedDiffSpan(originalSpans, 'equal', prefixStr);
        pushMergedDiffSpan(revisedSpans, 'equal', prefixStr);
    }

    // 2. 对中间差异区间执行 LCS 动态规划
    const aTokens = (midOrigSlice.length * midRevSlice.length <= 360000)
        ? midOrigSlice
        : tokenizeForLargeDiff(midOrigSlice.join(''));
    const bTokens = (midOrigSlice.length * midRevSlice.length <= 360000)
        ? midRevSlice
        : tokenizeForLargeDiff(midRevSlice.join(''));

    const m = aTokens.length;
    const n = bTokens.length;

    if (m === 0) {
        pushMergedDiffSpan(revisedSpans, 'add', bTokens.join(''));
    } else if (n === 0) {
        pushMergedDiffSpan(originalSpans, 'del', aTokens.join(''));
    } else if (m * n > 640000) {
        // 极端万字整段全换时直接整体标红/标绿，绝不阻塞主线程
        pushMergedDiffSpan(originalSpans, 'del', aTokens.join(''));
        pushMergedDiffSpan(revisedSpans, 'add', bTokens.join(''));
    } else {
        const cols = n + 1;
        const dp = new Uint16Array((m + 1) * cols);
        for (let i = m - 1; i >= 0; i -= 1) {
            const rowOffset = i * cols;
            const nextRowOffset = (i + 1) * cols;
            const aTok = aTokens[i];
            for (let j = n - 1; j >= 0; j -= 1) {
                if (aTok === bTokens[j]) {
                    dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
                } else {
                    const down = dp[nextRowOffset + j];
                    const right = dp[rowOffset + j + 1];
                    dp[rowOffset + j] = down >= right ? down : right;
                }
            }
        }

        let i = 0;
        let j = 0;
        while (i < m && j < n) {
            if (aTokens[i] === bTokens[j]) {
                pushMergedDiffSpan(originalSpans, 'equal', aTokens[i]);
                pushMergedDiffSpan(revisedSpans, 'equal', bTokens[j]);
                i += 1;
                j += 1;
            } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
                pushMergedDiffSpan(originalSpans, 'del', aTokens[i]);
                i += 1;
            } else {
                pushMergedDiffSpan(revisedSpans, 'add', bTokens[j]);
                j += 1;
            }
        }
        while (i < m) {
            pushMergedDiffSpan(originalSpans, 'del', aTokens[i]);
            i += 1;
        }
        while (j < n) {
            pushMergedDiffSpan(revisedSpans, 'add', bTokens[j]);
            j += 1;
        }
    }

    if (suffixStr) {
        pushMergedDiffSpan(originalSpans, 'equal', suffixStr);
        pushMergedDiffSpan(revisedSpans, 'equal', suffixStr);
    }

    return {
        originalSpans,
        revisedSpans,
    };
}

/**
 * 将提取出的可审正文段落切分为适合「全文润色」的连续场景区块（block:1 .. block:M）：
 * 1. 硬边界：遇到任何被剥离的保护块（如段间 image###...### 生图块、状态栏）、用户点 × 手动排除的段落、或内联外壳闭合/重开边界时，立即切开区块，确保锚点位置 100% 锁定不漂移；
 * 2. 软边界：同一连续正文段群累计达到 targetChars（默认约 750 字）或 maxParagraphs（默认 10 段）时自然切块（若尾部仅剩极短孤行则自动并入当前块），让模型在块内自由拆合段落与重组句群，同时保持极高颗粒度不缩水。
 *
 * @param {Array<{ seg: number, paragraph: number, paragraphId: number, text: string, fullLineText?: string, prefix?: string, suffix?: string }>} segments
 * @param {{ targetChars?: number, maxParagraphs?: number, minOrphanChars?: number, maxOrphanParagraphs?: number }} [options]
 */
export function chunkSegmentsForPolish(segments, options = {}) {
    if (!Array.isArray(segments) || segments.length === 0) {
        return [];
    }
    const targetChars = Math.max(200, Number(options.targetChars) || 750);
    const maxParagraphs = Math.max(2, Number(options.maxParagraphs) || 10);
    const minOrphanChars = Math.max(40, Number(options.minOrphanChars) || 140);
    const maxOrphanParagraphs = Math.max(1, Number(options.maxOrphanParagraphs) || 2);

    // 第一步：按硬边界（非连续段落号、内联标签闭合/开启、非连续行内嵌块）切为连续段群 runs
    const contiguousRuns = [];
    let currentRun = [];

    for (const seg of segments) {
        const expectedFull = `${seg.prefix ?? ''}${seg.text}${seg.suffix ?? ''}`;
        const hasMidLineShield = typeof seg.fullLineText === 'string' && seg.fullLineText !== expectedFull;

        if (currentRun.length === 0) {
            currentRun.push(seg);
            if (hasMidLineShield || Boolean(seg.suffix)) {
                contiguousRuns.push(currentRun);
                currentRun = [];
            }
            continue;
        }

        const prev = currentRun[currentRun.length - 1];
        const isAdjacentParagraph = seg.paragraphId === prev.paragraphId + 1;
        const crossesShellBoundary = Boolean(prev.suffix) || Boolean(seg.prefix) || hasMidLineShield;

        if (!isAdjacentParagraph || crossesShellBoundary) {
            contiguousRuns.push(currentRun);
            currentRun = [seg];
            if (hasMidLineShield || Boolean(seg.suffix)) {
                contiguousRuns.push(currentRun);
                currentRun = [];
            }
        } else {
            currentRun.push(seg);
            if (Boolean(seg.suffix)) {
                contiguousRuns.push(currentRun);
                currentRun = [];
            }
        }
    }
    if (currentRun.length > 0) {
        contiguousRuns.push(currentRun);
    }

    // 第二步：在每个连续段群内部按场景篇幅做软切分，避免单块过长导致模型偷懒缩写
    const rawGroups = [];
    for (const run of contiguousRuns) {
        let group = [];
        let groupChars = 0;

        for (let i = 0; i < run.length; i += 1) {
            const seg = run[i];
            group.push(seg);
            groupChars += seg.text.length;

            const remainingCount = run.length - 1 - i;
            if (remainingCount <= 0) {
                continue;
            }

            const reachedTarget = groupChars >= targetChars || group.length >= maxParagraphs;
            if (!reachedTarget) {
                continue;
            }

            let remainingChars = 0;
            for (let k = i + 1; k < run.length; k += 1) {
                remainingChars += run[k].text.length;
            }

            const isTinyOrphanTail =
                remainingCount <= maxOrphanParagraphs
                && remainingChars < minOrphanChars
                && group.length + remainingCount <= maxParagraphs + maxOrphanParagraphs;

            if (!isTinyOrphanTail) {
                rawGroups.push(group);
                group = [];
                groupChars = 0;
            }
        }

        if (group.length > 0) {
            rawGroups.push(group);
        }
    }

    // 第三步：生成标准化区块对象 block:1 .. block:M
    return rawGroups.map((group, idx) => {
        const first = group[0];
        const last = group[group.length - 1];
        const cleanText = group.map(s => s.text).join('\n\n');
        const fullOriginalText = group
            .map(s => (typeof s.fullLineText === 'string' ? s.fullLineText : `${s.prefix ?? ''}${s.text}${s.suffix ?? ''}`))
            .join('\n\n');

        return {
            block: idx + 1,
            startParagraph: first.paragraphId,
            endParagraph: last.paragraphId,
            startSeg: first.seg,
            endSeg: last.seg,
            paragraphIds: group.map(s => s.paragraphId),
            segmentIds: group.map(s => s.seg),
            segments: group,
            charCount: cleanText.length,
            text: cleanText,
            fullOriginalText,
            prefix: typeof first.prefix === 'string' ? first.prefix : '',
            suffix: typeof last.suffix === 'string' ? last.suffix : '',
        };
    });
}

/**
 * 构建单次 API 全文分块重写润色的用户任务指令。
 */
export function buildFullPolishUserPrompt({
    blocks,
    auditRules = '',
    polishStyleGuide = '',
    extraNote = '',
}) {
    const trimmedRules = String(auditRules ?? '').trim();
    const trimmedStyle = String(polishStyleGuide ?? '').trim();
    const trimmedExtra = String(extraNote ?? '').trim();

    const formattedBlocks = blocks
        .map(item => {
            const rangeHint = item.startParagraph === item.endParagraph
                ? `原 P${item.startParagraph} · 约 ${item.charCount} 字`
                : `原 P${item.startParagraph}-P${item.endParagraph} 共 ${item.segments.length} 段 · 约 ${item.charCount} 字`;
            return `[block:${item.block}]（${rangeHint}）\n${item.text}`;
        })
        .join('\n\n');

    const styleSection = trimmedStyle
        ? `【目标文风与正向润色导向】\n${trimmedStyle}`
        : `【目标文风与正向润色导向】\n${SAMPLE_POLISH_STYLE_TEMPLATE}`;

    const rulesSection = trimmedRules
        ? `\n\n【写作避雷与禁词规则库（重写时从源头自然绕开，严禁生硬换词）】\n${trimmedRules}`
        : '\n\n【写作避雷底线】\n从源头自然消除模板化 AI 套话（如“不是…而是…”“名为…的情绪”“不容置疑”等）、粘腻长排比与空洞心理总结。';

    const extraSection = trimmedExtra
        ? `\n\n【本轮补充润色叮嘱】\n${trimmedExtra}`
        : '';

    return `请对以下当前楼层的 ${blocks.length} 个连续正文区块（block:1 至 block:${blocks.length}）执行通篇重写润色提质，并在单次回复中按 <polish_output> 协议输出全部区块的结果。
务必严守：各区块剧情事件、人物状态衣着与台词核心原意 100% 守恒；每块重写篇幅保持在该块原字数的 90%–115%（严禁缩写成梗概）；块与块之间夹有被锁定的非正文锚点，严禁跨块挪动剧情。

${styleSection}${rulesSection}${extraSection}

【待重写润色正文区块（共 ${blocks.length} 块）】
${formattedBlocks}`;
}

function isKeepOriginalBlockVerdict(verdict) {
    const normalized = String(verdict ?? '')
        .replace(/^[\s|｜:：-]+/, '')
        .trim();
    if (!normalized) {
        return false;
    }
    if (/(?:润色重点|重写|提质|优化|重组|打散|消除|避开)/.test(normalized)) {
        return false;
    }
    return /^(?:保持原稿|保留原稿|无需润色|无需修改|原稿极佳|通过|放行)(?:$|[\s。！!，,；;）)])/i.test(normalized);
}

function cleanPolishReason(verdict) {
    const normalized = String(verdict ?? '')
        .replace(/^[\s|｜:：-]+/, '')
        .replace(/^(?:润色重点|润色说明|重写重点|提质点|润色|修改理由|病灶)\s*[:：]\s*/i, '')
        .trim();
    return normalized || '整块节奏重组与文风润色提质';
}

function cleanPolishedBlockBody(bodyRaw, blockNumber) {
    let text = String(bodyRaw ?? '').trim();
    if (!text) {
        return '';
    }
    text = text
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<\/?(?:polish_output|audit_output|Draft|content|answer)\b[^>]*>/gi, '')
        .trim();

    const fenced = text.match(/^```(?:\w+)?\s*\n([\s\S]*?)\n```$/);
    if (fenced) {
        text = fenced[1].trim();
    }

    const prefixRe = new RegExp(
        `^(?:\\[\\s*block\\s*:\\s*${blockNumber}\\s*\\](?:（[^）]*）|\\([^)]*\\))?|block\\s*:\\s*${blockNumber}\\b|\\[\\s*P\\d+(?:-P\\d+)?\\s*\\])\\s*[:：]?\\s*`,
        'i',
    );
    text = text.replace(prefixRe, '').trim();
    text = text.replace(/^(?:润色后正文|重写后正文|润色后|重写后|最终正文)\s*[:：]\s*/, '').trim();

    // 保留块内自然分段，统一规范为双换行分隔，剔除多余空行与行首尾空白
    const paragraphs = text
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    return paragraphs.join('\n\n');
}

function composeBlockReplacement(block, cleanedBody) {
    const prefix = typeof block.prefix === 'string' ? block.prefix : '';
    const suffix = typeof block.suffix === 'string' ? block.suffix : '';
    return `${prefix}${cleanedBody}${suffix}`;
}

/**
 * 解析单次 API 返回的全文分块重写润色输出。
 * @param {string} raw
 * @param {ReturnType<typeof chunkSegmentsForPolish>} blocks
 */
export function parseFullPolishOutput(raw, blocks) {
    if (!Array.isArray(blocks) || blocks.length === 0) {
        throw new Error('当前楼层没有可润色的正文区块');
    }

    const rawOutput = String(raw ?? '').trim();
    const stripped = stripLeadingReasoningBlocks(rawOutput);
    const scopedMatch =
        stripped.match(/<polish_output\b[^>]*>([\s\S]*?)<\/polish_output>/i)
        || stripped.match(/<audit_output\b[^>]*>([\s\S]*?)<\/audit_output>/i);
    const targetText = (scopedMatch ? scopedMatch[1] : stripped).trim();

    const blockMap = new Map(blocks.map(item => [item.block, item]));
    const markerRe = /<!--\s*(?:block|seg)\s*:\s*(\d+)\b([\s\S]*?)-->/gi;
    const matches = [...targetText.matchAll(markerRe)];

    if (matches.length > 0) {
        const byStartParagraph = new Map();
        const verdictByBlock = new Map();
        let recognizedMarkers = 0;

        for (let i = 0; i < matches.length; i += 1) {
            const current = matches[i];
            const blockNum = Number(current[1]);
            const block = blockMap.get(blockNum);
            if (!block) {
                continue;
            }
            recognizedMarkers += 1;

            const verdictPart = String(current[2] ?? '').trim();
            const bodyStart = (current.index ?? 0) + current[0].length;
            const bodyEnd = i + 1 < matches.length
                ? (matches[i + 1].index ?? targetText.length)
                : targetText.length;
            const bodyRaw = targetText.slice(bodyStart, bodyEnd);

            if (isKeepOriginalBlockVerdict(verdictPart)) {
                verdictByBlock.set(blockNum, {
                    seg: blockNum,
                    block: blockNum,
                    paragraph: block.startParagraph,
                    endParagraph: block.endParagraph,
                    passed: true,
                    reason: '保持原稿',
                    original: block.text,
                    replacement: block.text,
                });
                continue;
            }

            const cleanedBody = cleanPolishedBlockBody(bodyRaw, blockNum);
            if (!cleanedBody || cleanedBody === block.text) {
                verdictByBlock.set(blockNum, {
                    seg: blockNum,
                    block: blockNum,
                    paragraph: block.startParagraph,
                    endParagraph: block.endParagraph,
                    passed: true,
                    reason: '保持原稿（无实质变动）',
                    original: block.text,
                    replacement: block.text,
                });
                continue;
            }

            const reason = cleanPolishReason(verdictPart);
            const fullReplacement = composeBlockReplacement(block, cleanedBody);

            byStartParagraph.set(block.startParagraph, {
                paragraph: block.startParagraph,
                endParagraph: block.endParagraph,
                block: blockNum,
                seg: blockNum,
                replacement: fullReplacement,
                reason,
            });
            verdictByBlock.set(blockNum, {
                seg: blockNum,
                block: blockNum,
                paragraph: block.startParagraph,
                endParagraph: block.endParagraph,
                passed: false,
                reason,
                original: block.text,
                replacement: cleanedBody,
            });
        }

        if (recognizedMarkers > 0) {
            const changes = [...byStartParagraph.values()].sort((a, b) => a.paragraph - b.paragraph);
            const verdicts = blocks.map(block => verdictByBlock.get(block.block) ?? {
                seg: block.block,
                block: block.block,
                paragraph: block.startParagraph,
                endParagraph: block.endParagraph,
                passed: true,
                reason: '保持原稿',
                original: block.text,
                replacement: block.text,
            });
            return {
                changes,
                verdicts,
                rawOutput,
                auditedCount: blocks.length,
                passedCount: Math.max(0, blocks.length - changes.length),
                allPassed: changes.length === 0,
            };
        }
    }

    // 兜底：若整楼仅 1 个区块且模型未打 <!-- block:1 --> 注释、直接输出了润色正文
    if (blocks.length === 1 && targetText && !/^[{[]/.test(targetText)) {
        const onlyBlock = blocks[0];
        const cleanedBody = cleanPolishedBlockBody(targetText, 1);
        if (cleanedBody && cleanedBody !== onlyBlock.text) {
            const reason = '全文通篇润色提质';
            const change = {
                paragraph: onlyBlock.startParagraph,
                endParagraph: onlyBlock.endParagraph,
                block: 1,
                seg: 1,
                replacement: composeBlockReplacement(onlyBlock, cleanedBody),
                reason,
            };
            return {
                changes: [change],
                verdicts: [
                    {
                        seg: 1,
                        block: 1,
                        paragraph: onlyBlock.startParagraph,
                        endParagraph: onlyBlock.endParagraph,
                        passed: false,
                        reason,
                        original: onlyBlock.text,
                        replacement: cleanedBody,
                    },
                ],
                rawOutput,
                auditedCount: 1,
                passedCount: 0,
                allPassed: false,
            };
        }
    }

    throw new Error('AI 未按分块润色协议（<!-- block:N | 润色重点 / 保持原稿 -->）返回有效结果，请检查模型或重试');
}

/**
 * 将单段补丁或跨多段区块补丁（[paragraph .. endParagraph]）无损写回原始楼层文本：
 * - 支持块内段落数量自由增减（如原 4 段合并为 2 段、或原 1 段拆为 3 段），自动对齐原楼层段落空行分隔风格且绝不残留多余空行；
 * - 所有未命中的段落及被剥离的锚点（<newspaper>、段间 image###...###、尾部状态栏、手动打叉排除段）100% 原位原样保留。
 *
 * @param {string} text
 * @param {ReadonlyArray<{ paragraph: number, endParagraph?: number, replacement: string }>} changes
 * @returns {string}
 */
export function applyChangesToFloorText(text, changes) {
    const source = String(text ?? '');
    if (!Array.isArray(changes) || changes.length === 0) {
        return source;
    }

    const parts = source.split(/(\r\n|\n|\r)/);
    const paraTokenIndices = [];
    for (let idx = 0; idx < parts.length; idx += 2) {
        if ((parts[idx] ?? '').trim()) {
            paraTokenIndices.push(idx);
        }
    }
    const totalParagraphs = paraTokenIndices.length;
    if (totalParagraphs === 0) {
        return source;
    }

    // 探测原楼层的换行符与相邻段落默认分隔符（双换行空行 vs 单换行）
    const defaultNewline = source.includes('\r\n') ? '\r\n' : '\n';
    let floorParagraphSep = `${defaultNewline}${defaultNewline}`;
    if (paraTokenIndices.length >= 2) {
        const sampleGap = parts.slice(paraTokenIndices[0] + 1, paraTokenIndices[1]).join('');
        if (sampleGap) {
            floorParagraphSep = sampleGap;
        }
    }

    // 按起始段落排好序并过滤越界/重叠项
    const normalizedChanges = [...changes]
        .filter(item => item && Number.isInteger(item.paragraph) && item.paragraph >= 1 && item.paragraph <= totalParagraphs)
        .map(item => {
            const startP = item.paragraph;
            const rawEnd = Number.isInteger(item.endParagraph) ? Number(item.endParagraph) : startP;
            const endP = Math.min(totalParagraphs, Math.max(startP, rawEnd));
            return {
                startP,
                endP,
                replacement: typeof item.replacement === 'string' ? item.replacement : '',
            };
        })
        .sort((a, b) => a.startP - b.startP);

    const changeByStartToken = new Map();
    let lastCoveredP = 0;
    for (const item of normalizedChanges) {
        if (item.startP <= lastCoveredP) {
            continue;
        }
        lastCoveredP = item.endP;
        changeByStartToken.set(paraTokenIndices[item.startP - 1], item);
    }

    if (changeByStartToken.size === 0) {
        return source;
    }

    let output = '';
    for (let idx = 0; idx < parts.length; idx += 2) {
        const change = changeByStartToken.get(idx);
        if (!change) {
            const line = parts[idx] ?? '';
            const lineEnding = parts[idx + 1] ?? '';
            output += line + lineEnding;
            continue;
        }

        const startToken = paraTokenIndices[change.startP - 1];
        const endToken = paraTokenIndices[change.endP - 1];

        // 整段或连续区块删除：一并吸收紧跟其后的空白分隔行，避免残留连串空行
        if (change.replacement === '') {
            let skipTo = endToken;
            while (skipTo + 2 < parts.length && !(parts[skipTo + 2] ?? '').trim()) {
                skipTo += 2;
            }
            idx = skipTo;
            continue;
        }

        // 探测该区间内部原有的段落间分隔（若为单段拆多段则回退使用整楼默认段落分隔）
        let spanSep = floorParagraphSep;
        if (change.endP > change.startP) {
            const localGap = parts
                .slice(paraTokenIndices[change.startP - 1] + 1, paraTokenIndices[change.startP])
                .join('');
            if (localGap) {
                spanSep = localGap;
            }
        }

        const formattedReplacement = change.replacement.includes('\n')
            ? change.replacement
                .split(/\r?\n/)
                .map(line => line.trim())
                .filter(Boolean)
                .join(spanSep)
            : change.replacement;

        const firstLine = parts[startToken] ?? '';
        const firstTrimmed = firstLine.trim();
        const leadStart = firstLine.indexOf(firstTrimmed);
        const leadingIndent = leadStart > 0 ? firstLine.slice(0, leadStart) : '';

        const lastLine = parts[endToken] ?? '';
        const lastTrimmed = lastLine.trim();
        const lastEndPos = lastLine.indexOf(lastTrimmed) + lastTrimmed.length;
        const trailingSpaces = lastEndPos < lastLine.length ? lastLine.slice(lastEndPos) : '';
        const endLineEnding = parts[endToken + 1] ?? '';

        output += `${leadingIndent}${formattedReplacement}${trailingSpaces}${endLineEnding}`;
        idx = endToken;
    }

    if (!output.trim()) {
        return '';
    }

    const sourceEndsWithNewline = /(?:\r\n|\n|\r)$/.test(source);
    if (!sourceEndsWithNewline) {
        output = output.replace(/(?:\r\n|\n|\r)+$/, '');
    } else {
        const trailingMatch = source.match(/(?:\r\n|\n|\r)+$/);
        const originalTrailing = trailingMatch ? trailingMatch[0] : defaultNewline;
        output = output.replace(/(?:\r\n|\n|\r)+$/, '') + originalTrailing;
    }

    return output;
}


