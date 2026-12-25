// 预设升级迁移（1.2 -> 1.3 一键继承魔改）核心纯逻辑
// 零 DOM / 宿主依赖，可直接用于 Node 独立单元测试

const SYSTEM_ANCHOR_PROMPT_IDS = new Set([
    'main',
    'nsfw',
    'jailbreak',
    'worldInfoBefore',
    'worldInfoAfter',
    'charDescription',
    'charPersonality',
    'scenario',
    'personaDescription',
    'dialogueExamples',
    'chatHistory',
    'enhanceDefinitions',
]);

const SYSTEM_ANCHOR_LABELS = {
    main: '主提示词',
    nsfw: '辅助提示词',
    jailbreak: '后置指令',
    worldInfoBefore: '世界书(前)',
    worldInfoAfter: '世界书(后)',
    charDescription: '角色描述',
    charPersonality: '角色性格',
    scenario: '场景',
    personaDescription: '用户设定',
    dialogueExamples: '对话示例',
    chatHistory: '聊天记录',
    enhanceDefinitions: '增强定义',
};

const DUMMY_CHAR_ID = 100001;

function normalizeNewlines(value) {
    return String(value ?? '').replace(/\r\n?/g, '\n');
}

function computePromptContentHash(content) {
    const text = normalizeNewlines(content);
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;

    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        h1 ^= code;
        h1 = Math.imul(h1, 0x01000193);
        h2 ^= (code + ((i + 1) & 0xff));
        h2 = Math.imul(h2, 0x85ebca6b);
    }

    h1 ^= h1 >>> 16;
    h1 = Math.imul(h1, 0x7feb352d);
    h1 ^= h1 >>> 15;
    h2 ^= h2 >>> 13;
    h2 = Math.imul(h2, 0xc2b2ae35);
    h2 ^= h2 >>> 16;

    return `${text.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function compactBaselineEntry(entry) {
    if (!entry || typeof entry !== 'object') {
        return null;
    }

    const identifier = String(entry.identifier || '').trim();
    if (!identifier) {
        return null;
    }

    const compact = {
        identifier,
        name: String(entry.name ?? '').trim() || identifier,
        enabled: entry.enabled !== false,
        contentHash: typeof entry.contentHash === 'string' && entry.contentHash
            ? entry.contentHash
            : computePromptContentHash(entry.content),
    };

    const role = normalizeRole(entry.role);
    if (role !== 'system') {
        compact.role = role;
    }

    const position = normalizeInjectionPosition(entry.injection_position);
    if (position === 1) {
        compact.injection_position = 1;
        const depth = normalizeFiniteNumber(entry.injection_depth, 4);
        const order = normalizeFiniteNumber(entry.injection_order, 100);
        if (depth !== 4) {
            compact.injection_depth = depth;
        }
        if (order !== 100) {
            compact.injection_order = order;
        }
    }

    const triggers = normalizeInjectionTrigger(entry.injection_trigger);
    if (triggers.length > 0) {
        compact.injection_trigger = triggers;
    }

    if (Boolean(entry.forbid_overrides)) {
        compact.forbid_overrides = true;
    }
    if (Boolean(entry.marker)) {
        compact.marker = true;
    }
    if (Boolean(entry.system_prompt)) {
        compact.system_prompt = true;
    }

    return compact;
}

function compactBaselineSnapshot(snapshot, fallbackName = '') {
    if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.entries)) {
        return null;
    }

    const entries = [];
    for (const entry of snapshot.entries) {
        const compacted = compactBaselineEntry(entry);
        if (compacted) {
            entries.push(compacted);
        }
    }

    if (entries.length === 0) {
        return null;
    }

    const capturedAt = Number(snapshot.capturedAt || 0) || Date.now();
    const lastUsedAt = Number(snapshot.lastUsedAt || 0) || capturedAt;

    return {
        version: 2,
        compact: true,
        presetName: String(snapshot.presetName || fallbackName || '').trim(),
        capturedAt,
        lastUsedAt,
        entries,
    };
}

function compactBaselinesMap(rawMap) {
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
        return {};
    }

    const result = {};
    for (const [presetName, snapshot] of Object.entries(rawMap)) {
        const key = String(presetName || '').trim();
        if (!key) {
            continue;
        }
        const compacted = compactBaselineSnapshot(snapshot, key);
        if (compacted) {
            result[key] = compacted;
        }
    }
    return result;
}

function normalizePresetEntryName(name) {
    return String(name ?? '')
        .trim()
        .toLowerCase()
        // 去掉常见版本号后缀（如 v1.2 / 1.3.0 / ver2）
        .replace(/[\s\-_（(\[【]*v(?:er)?\.?\s*\d+(?:\.\d+)*[a-z]?[\s）)\]】]*/gi, '')
        // 去掉首尾装饰括号与标点空白
        .replace(/^[\s【】\[\]()（）《》<>「」『』·•\-_—:：|｜/\\✨⭐🔥💡🎯📌]+/, '')
        .replace(/[\s【】\[\]()（）《》<>「」『』·•\-_—:：|｜/\\✨⭐🔥💡🎯📌]+$/, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizePresetTitleCore(presetName) {
    const raw = String(presetName ?? '').trim().toLowerCase();
    if (!raw) {
        return '';
    }

    const stripped = raw
        // v1.2 / ver2.0 / v1.3-beta
        .replace(/[\s\-_（(\[【]*v(?:er)?\.?\s*\d+(?:\.\d+)*[a-z0-9\-]*[\s）)\]】]*/gi, ' ')
        // 1.2 / 1.3.0
        .replace(/(?:^|[\s\-_（(\[【])\d+(?:\.\d+)+[a-z]?(?=$|[\s\-_）)\]】])/gi, ' ')
        // YYYY-MM-DD / YYYYMMDD
        .replace(/\d{4}[-/.]?\d{2}[-/.]?\d{2}/g, ' ')
        // 3~6 位日期/批次号（如 _1209_ / -1210 / (0315) / 251209）
        .replace(/(?:^|[\s\-_（(\[【])\d{3,6}[a-z]?(?=$|[\s\-_）)\]】])/gi, ' ')
        // 末尾独立短版本号（如 预设_2 / 预设 3）
        .replace(/[\s\-_（(\[【]+\d{1,2}[a-z]?[\s\-_）)\]】]*$/gi, ' ')
        .replace(/[\s\-_（）()\[\]【】]+/g, ' ')
        .trim();

    return stripped || raw.replace(/[\s\-_（）()\[\]【】]+/g, ' ').trim();
}

function getPresetFamilyKey(presetName) {
    return normalizePresetTitleCore(presetName);
}

function scorePresetCandidateSimilarity(candidateName, targetName) {
    const candidate = String(candidateName ?? '').trim();
    const target = String(targetName ?? '').trim();

    if (!candidate || !target || candidate === target) {
        return -1;
    }

    const candidateCore = normalizePresetTitleCore(candidate);
    const targetCore = normalizePresetTitleCore(target);
    let score = 0;

    if (candidateCore && targetCore && candidateCore === targetCore) {
        score += 1000;
    } else if (candidateCore && targetCore && (candidateCore.includes(targetCore) || targetCore.includes(candidateCore))) {
        score += 650;
    }

    // 公共前缀长度加权
    const minLen = Math.min(candidate.length, target.length);
    let commonPrefix = 0;
    for (let i = 0; i < minLen; i += 1) {
        if (candidate[i].toLowerCase() === target[i].toLowerCase()) {
            commonPrefix += 1;
        } else {
            break;
        }
    }
    score += commonPrefix * 18;

    // 共同字符 bigram 重叠度
    if (candidateCore.length >= 2 && targetCore.length >= 2) {
        const makeBigrams = text => {
            const set = new Set();
            for (let i = 0; i < text.length - 1; i += 1) {
                set.add(text.slice(i, i + 2));
            }
            return set;
        };
        const left = makeBigrams(candidateCore);
        const right = makeBigrams(targetCore);
        let overlap = 0;
        for (const gram of left) {
            if (right.has(gram)) {
                overlap += 1;
            }
        }
        const union = left.size + right.size - overlap;
        if (union > 0) {
            score += Math.round((overlap / union) * 400);
        }
    }

    return score;
}

function normalizeRole(role) {
    const value = String(role ?? 'system').trim().toLowerCase();
    return value === 'user' || value === 'assistant' || value === 'system' ? value : 'system';
}

function normalizeInjectionPosition(value) {
    const num = Number(value);
    return num === 1 ? 1 : 0;
}

function normalizeFiniteNumber(value, fallback) {
    const num = Number(value);
    return Number.isFinite(num) ? num : fallback;
}

function normalizeInjectionTrigger(trigger) {
    if (!Array.isArray(trigger)) {
        return [];
    }
    return trigger
        .map(item => String(item ?? '').trim())
        .filter(Boolean);
}

function extractPresetPromptOrder(presetData, preferredCharId = DUMMY_CHAR_ID) {
    if (Array.isArray(presetData?.order)) {
        return presetData.order.filter(item => item && item.identifier);
    }

    const promptOrders = Array.isArray(presetData?.prompt_order) ? presetData.prompt_order : [];
    if (!promptOrders.length) {
        return [];
    }

    const exact = promptOrders.find(entry => Number(entry?.character_id) === Number(preferredCharId) && Array.isArray(entry?.order));
    if (exact) {
        return exact.order.filter(item => item && item.identifier);
    }

    const dummy = promptOrders.find(entry => Number(entry?.character_id) === DUMMY_CHAR_ID && Array.isArray(entry?.order));
    if (dummy) {
        return dummy.order.filter(item => item && item.identifier);
    }

    let best = [];
    for (const entry of promptOrders) {
        if (Array.isArray(entry?.order) && entry.order.length >= best.length) {
            best = entry.order;
        }
    }
    return best.filter(item => item && item.identifier);
}

function extractGroupMetaLookup(presetData, overrideGroupState = null) {
    const groupState = overrideGroupState
        || presetData?.extensions?.baibaiToolkit?.presetPromptGroups
        || null;
    const groupsById = new Map();
    const promptGroupById = new Map();
    const groups = [];

    if (!groupState || typeof groupState !== 'object') {
        return { groups, groupsById, promptGroupById };
    }

    for (const group of Array.isArray(groupState.groups) ? groupState.groups : []) {
        if (!group?.id) {
            continue;
        }
        const normalized = {
            id: String(group.id),
            name: String(group.name || '').trim(),
            enabled: group.enabled !== false,
        };
        groupsById.set(normalized.id, normalized);
        if (normalized.name) {
            groups.push(normalized);
        }
    }

    for (const [promptId, meta] of Object.entries(groupState.prompts ?? {})) {
        const groupId = String(meta?.groupId || '').trim();
        const group = groupsById.get(groupId);
        if (group && group.name) {
            promptGroupById.set(promptId, group);
        }
    }

    return { groups, groupsById, promptGroupById };
}

function createPresetSnapshot(presetData, { presetName = '', groupState = null, capturedAt = Date.now(), preferredCharId = DUMMY_CHAR_ID } = {}) {
    const prompts = Array.isArray(presetData?.prompts) ? presetData.prompts.filter(Boolean) : [];
    const promptById = new Map(prompts.map(prompt => [String(prompt.identifier || ''), prompt]));
    const order = extractPresetPromptOrder(presetData, preferredCharId);
    const { groups, promptGroupById } = extractGroupMetaLookup(presetData, groupState);
    const entries = [];
    const seenIds = new Set();

    for (const orderItem of order) {
        const identifier = String(orderItem?.identifier || '').trim();
        if (!identifier || seenIds.has(identifier)) {
            continue;
        }

        const prompt = promptById.get(identifier);
        if (!prompt) {
            continue;
        }

        seenIds.add(identifier);
        const group = promptGroupById.get(identifier) ?? null;
        entries.push({
            identifier,
            name: String(prompt.name ?? '').trim() || identifier,
            content: typeof prompt.content === 'string' ? prompt.content : String(prompt.content ?? ''),
            role: normalizeRole(prompt.role),
            enabled: orderItem.enabled !== false,
            injection_position: normalizeInjectionPosition(prompt.injection_position),
            injection_depth: normalizeFiniteNumber(prompt.injection_depth, 4),
            injection_order: normalizeFiniteNumber(prompt.injection_order, 100),
            injection_trigger: normalizeInjectionTrigger(prompt.injection_trigger),
            forbid_overrides: Boolean(prompt.forbid_overrides),
            marker: Boolean(prompt.marker),
            system_prompt: Boolean(prompt.system_prompt),
            groupName: group?.name || '',
            groupEnabled: group ? group.enabled !== false : true,
        });
    }

    return {
        version: 1,
        presetName: String(presetName || '').trim(),
        capturedAt: Number(capturedAt) || Date.now(),
        entries,
        orderIds: entries.map(entry => entry.identifier),
        groups: groups.map(group => ({ name: group.name, enabled: group.enabled })),
    };
}

function comparePromptPayloads(left, right) {
    if (!left || !right) {
        return { equal: false, changedFields: ['content'] };
    }

    const changedFields = [];
    const leftHasHash = typeof left.contentHash === 'string' && left.contentHash.length > 0;
    const rightHasHash = typeof right.contentHash === 'string' && right.contentHash.length > 0;

    if (leftHasHash || rightHasHash) {
        const leftHash = leftHasHash ? left.contentHash : computePromptContentHash(left.content);
        const rightHash = rightHasHash ? right.contentHash : computePromptContentHash(right.content);
        if (leftHash !== rightHash) {
            changedFields.push('content');
        }
    } else {
        const leftContent = normalizeNewlines(left.content);
        const rightContent = normalizeNewlines(right.content);
        if (leftContent !== rightContent) {
            changedFields.push('content');
        }
    }

    if (normalizeRole(left.role) !== normalizeRole(right.role)) {
        changedFields.push('role');
    }

    const leftPos = normalizeInjectionPosition(left.injection_position);
    const rightPos = normalizeInjectionPosition(right.injection_position);
    if (leftPos !== rightPos) {
        changedFields.push('injection_position');
    }

    if (leftPos === 1 || rightPos === 1) {
        if (normalizeFiniteNumber(left.injection_depth, 4) !== normalizeFiniteNumber(right.injection_depth, 4)) {
            changedFields.push('injection_depth');
        }
        if (normalizeFiniteNumber(left.injection_order, 100) !== normalizeFiniteNumber(right.injection_order, 100)) {
            changedFields.push('injection_order');
        }
    }

    if (Boolean(left.forbid_overrides) !== Boolean(right.forbid_overrides)) {
        changedFields.push('forbid_overrides');
    }

    const leftTrigger = normalizeInjectionTrigger(left.injection_trigger).join('\u0000');
    const rightTrigger = normalizeInjectionTrigger(right.injection_trigger).join('\u0000');
    if (leftTrigger !== rightTrigger) {
        changedFields.push('injection_trigger');
    }

    return {
        equal: changedFields.length === 0,
        changedFields,
    };
}

function matchEntriesBetweenSnapshots(sourceEntries = [], targetEntries = []) {
    const sourceToTarget = new Map();
    const targetToSource = new Map();
    const matchTypeBySourceId = new Map();

    const targetById = new Map();
    for (const target of targetEntries) {
        if (target?.identifier) {
            targetById.set(target.identifier, target);
        }
    }

    // 第 1 轮：按 identifier 精确匹配（最准确，哪怕作者改了中文名也能认出来）
    for (const source of sourceEntries) {
        const target = targetById.get(source.identifier);
        if (target && !targetToSource.has(target.identifier)) {
            sourceToTarget.set(source.identifier, target);
            targetToSource.set(target.identifier, source);
            matchTypeBySourceId.set(source.identifier, 'id');
        }
    }

    const remainingSources = () => sourceEntries.filter(entry => !sourceToTarget.has(entry.identifier));
    const remainingTargets = () => targetEntries.filter(entry => !targetToSource.has(entry.identifier));

    // 第 2 轮：按去除首尾空格后的精确名称 1-to-1 匹配
    const buildUniqueMap = (list, keyFn) => {
        const map = new Map();
        const duplicates = new Set();
        for (const item of list) {
            const key = keyFn(item);
            if (!key) {
                continue;
            }
            if (map.has(key)) {
                duplicates.add(key);
            } else {
                map.set(key, item);
            }
        }
        for (const key of duplicates) {
            map.delete(key);
        }
        return map;
    };

    const exactSourceMap = buildUniqueMap(remainingSources(), item => String(item.name || '').trim());
    const exactTargetMap = buildUniqueMap(remainingTargets(), item => String(item.name || '').trim());
    for (const [nameKey, source] of exactSourceMap.entries()) {
        const target = exactTargetMap.get(nameKey);
        if (target && !targetToSource.has(target.identifier)) {
            sourceToTarget.set(source.identifier, target);
            targetToSource.set(target.identifier, source);
            matchTypeBySourceId.set(source.identifier, 'exactName');
        }
    }

    // 第 3 轮：按去版本号/装饰符的标准化名称 1-to-1 匹配
    const normSourceMap = buildUniqueMap(remainingSources(), item => {
        const key = normalizePresetEntryName(item.name);
        return key.length >= 2 ? key : '';
    });
    const normTargetMap = buildUniqueMap(remainingTargets(), item => {
        const key = normalizePresetEntryName(item.name);
        return key.length >= 2 ? key : '';
    });
    for (const [normKey, source] of normSourceMap.entries()) {
        const target = normTargetMap.get(normKey);
        if (target && !targetToSource.has(target.identifier)) {
            sourceToTarget.set(source.identifier, target);
            targetToSource.set(target.identifier, source);
            matchTypeBySourceId.set(source.identifier, 'normalizedName');
        }
    }

    return {
        sourceToTarget,
        targetToSource,
        matchTypeBySourceId,
    };
}

function getSystemAnchorLabel(identifier, fallbackName = '') {
    return SYSTEM_ANCHOR_LABELS[identifier] || fallbackName || identifier;
}

function computeEntryAnchorFromEntries(entries, index) {
    const entry = entries[index];
    const prevNeighbors = [];
    for (let i = index - 1; i >= 0 && prevNeighbors.length < 3; i -= 1) {
        const item = entries[i];
        if (!item?.identifier) {
            continue;
        }
        prevNeighbors.push({
            identifier: item.identifier,
            name: item.name || item.identifier,
            normalizedName: normalizePresetEntryName(item.name),
        });
    }

    const nextNeighbors = [];
    for (let i = index + 1; i < entries.length && nextNeighbors.length < 3; i += 1) {
        const item = entries[i];
        if (!item?.identifier) {
            continue;
        }
        nextNeighbors.push({
            identifier: item.identifier,
            name: item.name || item.identifier,
            normalizedName: normalizePresetEntryName(item.name),
        });
    }

    let nearestSystemBefore = null;
    for (let i = index - 1; i >= 0; i -= 1) {
        const item = entries[i];
        if (item?.identifier && SYSTEM_ANCHOR_PROMPT_IDS.has(item.identifier)) {
            nearestSystemBefore = {
                identifier: item.identifier,
                name: getSystemAnchorLabel(item.identifier, item.name),
                distance: index - i,
            };
            break;
        }
    }

    let nearestSystemAfter = null;
    for (let i = index + 1; i < entries.length; i += 1) {
        const item = entries[i];
        if (item?.identifier && SYSTEM_ANCHOR_PROMPT_IDS.has(item.identifier)) {
            nearestSystemAfter = {
                identifier: item.identifier,
                name: getSystemAnchorLabel(item.identifier, item.name),
                distance: i - index,
            };
            break;
        }
    }

    const total = Math.max(1, entries.length - 1);
    return {
        prevNeighbors,
        nextNeighbors,
        nearestSystemBefore,
        nearestSystemAfter,
        groupName: String(entry?.groupName || '').trim(),
        relativeRatio: entries.length <= 1 ? 0 : index / total,
    };
}

function findNeighborIndexInTarget(neighbor, targetEntries, sourceToTargetMap = null) {
    if (!neighbor) {
        return -1;
    }

    if (sourceToTargetMap?.has?.(neighbor.identifier)) {
        const mapped = sourceToTargetMap.get(neighbor.identifier);
        const mappedIdx = targetEntries.findIndex(item => item.identifier === mapped?.identifier);
        if (mappedIdx >= 0) {
            return mappedIdx;
        }
    }

    const byId = targetEntries.findIndex(item => item.identifier === neighbor.identifier);
    if (byId >= 0) {
        return byId;
    }

    const exactName = String(neighbor.name || '').trim();
    if (exactName) {
        const byExact = targetEntries.findIndex(item => String(item.name || '').trim() === exactName);
        if (byExact >= 0) {
            return byExact;
        }
    }

    const norm = neighbor.normalizedName || normalizePresetEntryName(neighbor.name);
    if (norm && norm.length >= 2) {
        const matches = [];
        for (let i = 0; i < targetEntries.length; i += 1) {
            if (normalizePresetEntryName(targetEntries[i]?.name) === norm) {
                matches.push(i);
            }
        }
        if (matches.length === 1) {
            return matches[0];
        }
    }

    return -1;
}

function resolveAnchorInsertionPoint(anchor, targetEntries = [], sourceToTargetMap = null, targetGroupNames = null) {
    const safeTargetGroupNames = targetGroupNames instanceof Set
        ? targetGroupNames
        : new Set(targetEntries.map(item => String(item?.groupName || '').trim()).filter(Boolean));
    const matchedGroupName = anchor?.groupName && safeTargetGroupNames.has(anchor.groupName)
        ? anchor.groupName
        : '';

    // 1. 优先匹配上方最近邻（紧跟在其后）
    for (const prev of anchor?.prevNeighbors ?? []) {
        const idx = findNeighborIndexInTarget(prev, targetEntries, sourceToTargetMap);
        if (idx >= 0) {
            const targetItem = targetEntries[idx];
            return {
                index: idx + 1,
                anchorIdentifier: targetItem.identifier,
                position: 'after',
                strategy: 'prev-neighbor',
                confidence: 'high',
                targetGroupName: matchedGroupName,
                label: `紧跟在「${targetItem.name}」之后`,
            };
        }
    }

    // 2. 其次匹配下方最近邻（插入在其前）
    for (const next of anchor?.nextNeighbors ?? []) {
        const idx = findNeighborIndexInTarget(next, targetEntries, sourceToTargetMap);
        if (idx >= 0) {
            const targetItem = targetEntries[idx];
            return {
                index: idx,
                anchorIdentifier: targetItem.identifier,
                position: 'before',
                strategy: 'next-neighbor',
                confidence: 'high',
                targetGroupName: matchedGroupName,
                label: `插入在「${targetItem.name}」之前`,
            };
        }
    }

    // 3. 再次匹配最近的官方系统占位符
    const sysBefore = anchor?.nearestSystemBefore;
    const sysAfter = anchor?.nearestSystemAfter;
    const preferBefore = sysBefore && (!sysAfter || sysBefore.distance <= sysAfter.distance);
    const systemCandidates = preferBefore
        ? [
            sysBefore ? { ...sysBefore, position: 'after' } : null,
            sysAfter ? { ...sysAfter, position: 'before' } : null,
        ]
        : [
            sysAfter ? { ...sysAfter, position: 'before' } : null,
            sysBefore ? { ...sysBefore, position: 'after' } : null,
        ];

    for (const candidate of systemCandidates.filter(Boolean)) {
        const idx = targetEntries.findIndex(item => item.identifier === candidate.identifier);
        if (idx >= 0) {
            const targetItem = targetEntries[idx];
            const sysLabel = getSystemAnchorLabel(targetItem.identifier, targetItem.name);
            return {
                index: candidate.position === 'after' ? idx + 1 : idx,
                anchorIdentifier: targetItem.identifier,
                position: candidate.position,
                strategy: 'system-anchor',
                confidence: 'medium',
                targetGroupName: matchedGroupName,
                label: candidate.position === 'after'
                    ? `紧跟在系统位「${sysLabel}」之后`
                    : `插入在系统位「${sysLabel}」之前`,
            };
        }
    }

    // 4. 最终兜底：按原相对比例放在顶部或底部
    const placeAtTop = Number(anchor?.relativeRatio ?? 0) < 0.35;
    return {
        index: placeAtTop ? 0 : targetEntries.length,
        anchorIdentifier: null,
        position: placeAtTop ? 'top' : 'bottom',
        strategy: 'fallback',
        confidence: 'low',
        targetGroupName: matchedGroupName,
        label: placeAtTop ? '兜底：预设最顶部' : '兜底：预设最底部',
    };
}

function buildCompactTextDiffPreview(oldText, newText, { maxLines = 10 } = {}) {
    const oldLines = normalizeNewlines(oldText).split('\n');
    const newLines = normalizeNewlines(newText).split('\n');

    let prefix = 0;
    while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
        prefix += 1;
    }

    let suffix = 0;
    while (
        suffix < oldLines.length - prefix
        && suffix < newLines.length - prefix
        && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
    ) {
        suffix += 1;
    }

    const removed = oldLines.slice(prefix, oldLines.length - suffix);
    const added = newLines.slice(prefix, newLines.length - suffix);
    const snippet = [];

    if (prefix > 0) {
        snippet.push({ type: 'context', text: oldLines[prefix - 1] });
    }
    for (const line of removed.slice(0, maxLines)) {
        snippet.push({ type: 'removed', text: line });
    }
    if (removed.length > maxLines) {
        snippet.push({ type: 'ellipsis', text: `... 省略其余 ${removed.length - maxLines} 行原内容 ...` });
    }
    for (const line of added.slice(0, maxLines)) {
        snippet.push({ type: 'added', text: line });
    }
    if (added.length > maxLines) {
        snippet.push({ type: 'ellipsis', text: `... 省略其余 ${added.length - maxLines} 行新内容 ...` });
    }
    if (suffix > 0) {
        snippet.push({ type: 'context', text: oldLines[oldLines.length - suffix] });
    }

    return {
        removedCount: removed.length,
        addedCount: added.length,
        lines: snippet,
    };
}

function describePayloadChanges(targetEntry, sourceEntry, changedFields = []) {
    const labels = [];
    for (const field of changedFields) {
        if (field === 'content') {
            labels.push('正文内容');
        } else if (field === 'role') {
            labels.push(`角色 (${targetEntry.role} → ${sourceEntry.role})`);
        } else if (field === 'injection_position') {
            const fromLabel = targetEntry.injection_position === 1 ? '聊天内@D' : '相对位置';
            const toLabel = sourceEntry.injection_position === 1 ? '聊天内@D' : '相对位置';
            labels.push(`位置 (${fromLabel} → ${toLabel})`);
        } else if (field === 'injection_depth') {
            labels.push(`深度 (@D${targetEntry.injection_depth} → @D${sourceEntry.injection_depth})`);
        } else if (field === 'injection_order') {
            labels.push(`顺序 (${targetEntry.injection_order} → ${sourceEntry.injection_order})`);
        } else if (field === 'forbid_overrides') {
            labels.push('禁止覆盖设置');
        } else if (field === 'injection_trigger') {
            labels.push('触发条件');
        }
    }
    return labels;
}

function buildPresetUpgradeMigrationPlan({
    sourceSnapshot,
    targetSnapshot,
    baselineSnapshot = null,
    compareMode = 'auto',
} = {}) {
    const sourceEntries = Array.isArray(sourceSnapshot?.entries) ? sourceSnapshot.entries : [];
    const targetEntries = Array.isArray(targetSnapshot?.entries) ? targetSnapshot.entries : [];
    const baselineEntries = Array.isArray(baselineSnapshot?.entries) ? baselineSnapshot.entries : null;
    const hasStoredBaseline = Boolean(baselineSnapshot && baselineEntries && baselineEntries.length > 0);
    const normalizedCompareMode = compareMode === 'two-way' || compareMode === 'three-way'
        ? compareMode
        : 'auto';
    const useBaseline = hasStoredBaseline && normalizedCompareMode !== 'two-way';
    const mode = useBaseline ? 'three-way' : 'two-way';
    const forcedTwoWay = hasStoredBaseline && normalizedCompareMode === 'two-way';

    const sourceTargetMatch = matchEntriesBetweenSnapshots(sourceEntries, targetEntries);
    const baselineSourceMatch = useBaseline
        ? matchEntriesBetweenSnapshots(baselineEntries, sourceEntries)
        : null;
    const baselineTargetMatch = useBaseline
        ? matchEntriesBetweenSnapshots(baselineEntries, targetEntries)
        : null;

    const targetGroupNames = new Set(
        [
            ...(Array.isArray(targetSnapshot?.groups) ? targetSnapshot.groups.map(group => group?.name) : []),
            ...targetEntries.map(entry => entry.groupName),
        ].map(name => String(name || '').trim()).filter(Boolean),
    );

    const addedEntries = [];
    const toggleChanges = [];
    const contentChanges = [];
    const conflicts = [];
    let authorUpdatedCount = 0;

    // 1. 识别你在旧版里额外缝入、而新版缺失的条目
    for (let index = 0; index < sourceEntries.length; index += 1) {
        const sourceEntry = sourceEntries[index];
        if (!sourceEntry?.identifier) {
            continue;
        }
        // 新版已经匹配到这条，不需要新增
        if (sourceTargetMatch.sourceToTarget.has(sourceEntry.identifier)) {
            continue;
        }
        // 系统占位符不作为用户缝入条目
        if (sourceEntry.marker || SYSTEM_ANCHOR_PROMPT_IDS.has(sourceEntry.identifier)) {
            continue;
        }

        // 三方模式下：如果该条目原本就在「原厂 1.2」里，说明是作者在 1.3 主动删掉的官方条目，不应误判为用户缝入
        if (useBaseline && baselineSourceMatch.targetToSource.has(sourceEntry.identifier)) {
            continue;
        }

        const anchor = computeEntryAnchorFromEntries(sourceEntries, index);
        const placement = resolveAnchorInsertionPoint(anchor, targetEntries, sourceTargetMatch.sourceToTarget, targetGroupNames);

        addedEntries.push({
            id: `add:${sourceEntry.identifier}`,
            sourceId: sourceEntry.identifier,
            sourceEntry,
            anchor,
            placement,
            selectedByDefault: true,
        });
    }

    // 2. 识别共有条目的「开关修改」与「内容/属性修改」
    for (const sourceEntry of sourceEntries) {
        const targetEntry = sourceTargetMatch.sourceToTarget.get(sourceEntry.identifier);
        if (!targetEntry) {
            continue;
        }

        const baselineEntry = useBaseline
            ? (baselineSourceMatch.targetToSource.get(sourceEntry.identifier)
                || baselineTargetMatch.targetToSource.get(targetEntry.identifier)
                || null)
            : null;

        // 2a. 开关状态比对
        if (sourceEntry.enabled !== targetEntry.enabled) {
            if (useBaseline && baselineEntry) {
                const userToggled = sourceEntry.enabled !== baselineEntry.enabled;
                if (userToggled) {
                    toggleChanges.push({
                        id: `toggle:${targetEntry.identifier}`,
                        targetId: targetEntry.identifier,
                        sourceId: sourceEntry.identifier,
                        name: targetEntry.name || sourceEntry.name,
                        fromEnabled: targetEntry.enabled,
                        toEnabled: sourceEntry.enabled,
                        baselineEnabled: baselineEntry.enabled,
                        authorAlsoChanged: targetEntry.enabled !== baselineEntry.enabled,
                        selectedByDefault: true,
                    });
                }
            } else {
                toggleChanges.push({
                    id: `toggle:${targetEntry.identifier}`,
                    targetId: targetEntry.identifier,
                    sourceId: sourceEntry.identifier,
                    name: targetEntry.name || sourceEntry.name,
                    fromEnabled: targetEntry.enabled,
                    toEnabled: sourceEntry.enabled,
                    baselineEnabled: null,
                    authorAlsoChanged: false,
                    selectedByDefault: true,
                });
            }
        }

        // 2b. 内容与属性比对（跳过纯空系统标记位）
        if (sourceEntry.marker && targetEntry.marker && !normalizeNewlines(sourceEntry.content) && !normalizeNewlines(targetEntry.content)) {
            continue;
        }

        const sourceTargetDiff = comparePromptPayloads(targetEntry, sourceEntry);
        if (sourceTargetDiff.equal) {
            continue;
        }

        const fieldLabels = describePayloadChanges(targetEntry, sourceEntry, sourceTargetDiff.changedFields);
        const diffPreview = sourceTargetDiff.changedFields.includes('content')
            ? buildCompactTextDiffPreview(targetEntry.content, sourceEntry.content)
            : null;

        if (useBaseline && baselineEntry) {
            const userModified = !comparePromptPayloads(baselineEntry, sourceEntry).equal;
            const authorModified = !comparePromptPayloads(baselineEntry, targetEntry).equal;

            if (!userModified && authorModified) {
                // 你没改过，作者在 1.3 里更新了 -> 严格保护作者新版！
                authorUpdatedCount += 1;
                continue;
            }

            if (userModified && !authorModified) {
                // 你改过，作者在 1.3 里没动 -> 无冲突，默认勾选继承你的修改！
                contentChanges.push({
                    id: `content:${targetEntry.identifier}`,
                    targetId: targetEntry.identifier,
                    sourceId: sourceEntry.identifier,
                    name: targetEntry.name || sourceEntry.name,
                    sourceEntry,
                    targetEntry,
                    changedFields: sourceTargetDiff.changedFields,
                    fieldLabels,
                    diffPreview,
                    selectedByDefault: true,
                    reason: 'user-only',
                });
                continue;
            }

            if (userModified && authorModified) {
                // 双向冲突：你改了，作者也改了 -> 单独标红，默认保留作者新版供勾选覆盖
                conflicts.push({
                    id: `conflict:${targetEntry.identifier}`,
                    targetId: targetEntry.identifier,
                    sourceId: sourceEntry.identifier,
                    name: targetEntry.name || sourceEntry.name,
                    sourceEntry,
                    targetEntry,
                    baselineEntry,
                    changedFields: sourceTargetDiff.changedFields,
                    fieldLabels,
                    diffPreview,
                    selectedByDefault: false,
                    reason: 'both-modified',
                });
                continue;
            }
        } else {
            // 两方对比模式（无原厂留底，或用户主动切换当前对照模式）：默认不盲目覆盖，列出来让用户按需勾选（例如勾「正文字数」）
            contentChanges.push({
                id: `content:${targetEntry.identifier}`,
                targetId: targetEntry.identifier,
                sourceId: sourceEntry.identifier,
                name: targetEntry.name || sourceEntry.name,
                sourceEntry,
                targetEntry,
                changedFields: sourceTargetDiff.changedFields,
                fieldLabels,
                diffPreview,
                selectedByDefault: false,
                reason: 'two-way',
            });
        }
    }

    return {
        mode,
        compareMode: normalizedCompareMode,
        hasBaseline: hasStoredBaseline,
        forcedTwoWay,
        sourceName: sourceSnapshot?.presetName || '',
        targetName: targetSnapshot?.presetName || '',
        baselineCapturedAt: hasStoredBaseline ? baselineSnapshot.capturedAt : null,
        addedEntries,
        toggleChanges,
        contentChanges,
        conflicts,
        authorUpdatedCount,
        summary: {
            addedCount: addedEntries.length,
            toggleCount: toggleChanges.length,
            contentCount: contentChanges.length,
            conflictCount: conflicts.length,
            authorUpdatedCount,
            totalActionable: addedEntries.length + toggleChanges.length + contentChanges.length + conflicts.length,
        },
    };
}

function buildDefaultAnchorFromRuntime(orderEntries, promptIndex) {
    if (!Array.isArray(orderEntries) || promptIndex < 0 || promptIndex >= orderEntries.length) {
        return { position: 'top', anchorId: null, label: '预设最顶部' };
    }

    // 优先看紧邻的前方或后方官方系统占位符，跨不同预设最通用
    let beforeSystem = null;
    for (let i = promptIndex - 1; i >= 0; i -= 1) {
        const id = orderEntries[i]?.identifier;
        if (id && SYSTEM_ANCHOR_PROMPT_IDS.has(id)) {
            beforeSystem = { id, distance: promptIndex - i };
            break;
        }
    }

    let afterSystem = null;
    for (let i = promptIndex + 1; i < orderEntries.length; i += 1) {
        const id = orderEntries[i]?.identifier;
        if (id && SYSTEM_ANCHOR_PROMPT_IDS.has(id)) {
            afterSystem = { id, distance: i - promptIndex };
            break;
        }
    }

    if (beforeSystem && (!afterSystem || beforeSystem.distance <= afterSystem.distance)) {
        return {
            position: 'after',
            anchorId: beforeSystem.id,
            label: `在「${getSystemAnchorLabel(beforeSystem.id)}」之后`,
        };
    }

    if (afterSystem) {
        return {
            position: 'before',
            anchorId: afterSystem.id,
            label: `在「${getSystemAnchorLabel(afterSystem.id)}」之前`,
        };
    }

    return {
        position: promptIndex < orderEntries.length / 2 ? 'top' : 'bottom',
        anchorId: null,
        label: promptIndex < orderEntries.length / 2 ? '预设最顶部' : '预设最底部',
    };
}

function describePlacementAnchorLabel(anchor) {
    if (!anchor || typeof anchor !== 'object') {
        return '';
    }
    if (Array.isArray(anchor.prevNeighbors) && anchor.prevNeighbors[0]?.name) {
        return `紧跟在「${anchor.prevNeighbors[0].name}」之后`;
    }
    if (Array.isArray(anchor.nextNeighbors) && anchor.nextNeighbors[0]?.name) {
        return `插入在「${anchor.nextNeighbors[0].name}」之前`;
    }
    if (anchor.nearestSystemBefore?.name) {
        return `紧跟在「${anchor.nearestSystemBefore.name}」之后`;
    }
    if (anchor.nearestSystemAfter?.name) {
        return `插入在「${anchor.nearestSystemAfter.name}」之前`;
    }
    return Number(anchor.relativeRatio ?? 0) < 0.35 ? '预设顶部' : '预设底部';
}

function normalizePlacementNeighborList(list) {
    if (!Array.isArray(list)) {
        return [];
    }
    return list
        .filter(item => item && typeof item === 'object' && (item.identifier || item.name))
        .slice(0, 3)
        .map(item => ({
            identifier: String(item.identifier || '').trim(),
            name: String(item.name || item.identifier || '').trim(),
            normalizedName: String(item.normalizedName || normalizePresetEntryName(item.name || '')).trim(),
        }))
        .filter(item => item.identifier || item.name);
}

function normalizePlacementSystemRef(ref) {
    if (!ref || typeof ref !== 'object' || !ref.identifier) {
        return null;
    }
    const identifier = String(ref.identifier).trim();
    if (!identifier) {
        return null;
    }
    return {
        identifier,
        name: String(ref.name || getSystemAnchorLabel(identifier)).trim(),
        distance: Math.max(1, Number(ref.distance) || 1),
    };
}

function normalizeGlobalLibraryPlacementRecord(raw, fallbackFamilyKey = '') {
    if (!raw || typeof raw !== 'object') {
        return null;
    }

    const familyKey = String(raw.familyKey || fallbackFamilyKey || '').trim()
        || getPresetFamilyKey(raw.sourcePresetName || '');
    if (!familyKey) {
        return null;
    }

    const rawAnchor = raw.anchor && typeof raw.anchor === 'object' ? raw.anchor : {};
    const groupName = String(raw.groupName ?? rawAnchor.groupName ?? '').trim();
    const relativeRatio = Number.isFinite(Number(rawAnchor.relativeRatio))
        ? Math.max(0, Math.min(1, Number(rawAnchor.relativeRatio)))
        : 0;
    const anchor = {
        prevNeighbors: normalizePlacementNeighborList(rawAnchor.prevNeighbors),
        nextNeighbors: normalizePlacementNeighborList(rawAnchor.nextNeighbors),
        nearestSystemBefore: normalizePlacementSystemRef(rawAnchor.nearestSystemBefore),
        nearestSystemAfter: normalizePlacementSystemRef(rawAnchor.nearestSystemAfter),
        groupName,
        relativeRatio,
    };

    return {
        familyKey,
        sourcePresetName: String(raw.sourcePresetName || '').trim(),
        enabled: raw.enabled !== false,
        groupName,
        anchor,
        label: String(raw.label || '').trim() || describePlacementAnchorLabel(anchor),
        updatedAt: Number(raw.updatedAt) || Date.now(),
    };
}

function buildGlobalLibraryPlacementRecord(orderEntries, promptLookup, promptIndex, {
    groupName = '',
    presetName = '',
    updatedAt = Date.now(),
} = {}) {
    if (!Array.isArray(orderEntries) || promptIndex < 0 || promptIndex >= orderEntries.length) {
        return null;
    }

    const familyKey = getPresetFamilyKey(presetName);
    if (!familyKey) {
        return null;
    }

    const getPrompt = id => {
        if (!id) {
            return null;
        }
        if (typeof promptLookup === 'function') {
            return promptLookup(id);
        }
        if (promptLookup instanceof Map) {
            return promptLookup.get(id) ?? null;
        }
        return null;
    };

    const normalizedGroupName = String(groupName || '').trim();
    const entries = orderEntries.map((entry, idx) => {
        const identifier = String(entry?.identifier || '').trim();
        const prompt = getPrompt(identifier);
        return {
            identifier,
            name: String(prompt?.name ?? '').trim() || identifier,
            enabled: entry?.enabled !== false,
            groupName: idx === promptIndex ? normalizedGroupName : '',
        };
    });

    const anchor = computeEntryAnchorFromEntries(entries, promptIndex);
    anchor.groupName = normalizedGroupName;

    return {
        familyKey,
        sourcePresetName: String(presetName || '').trim(),
        enabled: orderEntries[promptIndex]?.enabled !== false,
        groupName: normalizedGroupName,
        anchor,
        label: describePlacementAnchorLabel(anchor),
        updatedAt: Number(updatedAt) || Date.now(),
    };
}

function resolveGlobalLibraryPlacementForOrder(placement, targetEntries = [], targetGroupNames = null) {
    const normalized = normalizeGlobalLibraryPlacementRecord(placement);
    if (!normalized) {
        return null;
    }

    const resolved = resolveAnchorInsertionPoint(normalized.anchor, targetEntries, null, targetGroupNames);
    return {
        ...resolved,
        enabled: normalized.enabled !== false,
        familyKey: normalized.familyKey,
        sourcePresetName: normalized.sourcePresetName,
    };
}

export {
    DUMMY_CHAR_ID,
    SYSTEM_ANCHOR_LABELS,
    SYSTEM_ANCHOR_PROMPT_IDS,
    buildCompactTextDiffPreview,
    buildDefaultAnchorFromRuntime,
    buildGlobalLibraryPlacementRecord,
    buildPresetUpgradeMigrationPlan,
    compactBaselineEntry,
    compactBaselineSnapshot,
    compactBaselinesMap,
    comparePromptPayloads,
    computeEntryAnchorFromEntries,
    computePromptContentHash,
    createPresetSnapshot,
    describePayloadChanges,
    extractPresetPromptOrder,
    getPresetFamilyKey,
    getSystemAnchorLabel,
    matchEntriesBetweenSnapshots,
    normalizeGlobalLibraryPlacementRecord,
    normalizePresetEntryName,
    normalizePresetTitleCore,
    resolveAnchorInsertionPoint,
    resolveGlobalLibraryPlacementForOrder,
    scorePresetCandidateSimilarity,
};
