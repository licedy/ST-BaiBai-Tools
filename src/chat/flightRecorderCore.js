/**
 * 后台全活动黑匣子录制器（Flight Recorder）纯逻辑核心：
 * - 调用栈脱敏清洗（保留完整扩展脚本路径、函数名与行列号，剥离操作系统用户名与敏感查询串）
 * - 正则脚本结构摘要（仅提取名称、匹配式、作用域与替换模板 HTML 标签骨架，零正文隐私泄露）
 * - 酒馆助手（TavernHelper / JS-Slash-Runner）配置与已启用脚本元数据盘点（零密钥泄露）
 * - 楼层状态栏副本计数与 1 -> 2 跳变判定
 */
import {
    doesTextMatchAnyStatusPayload,
    hashCompactText,
    normalizeCompactText,
} from './messageRefreshSafeCore.js';

const PLACEMENT_LABELS = {
    0: 'MD_DISPLAY(0)',
    1: 'USER_INPUT(1)',
    2: 'AI_OUTPUT(2)',
    3: 'SLASH_COMMAND(3)',
    5: 'WORLD_INFO(5)',
    6: 'REASONING(6)',
};

function sanitizeStackTrace(rawStack, maxFrames = 8) {
    const text = String(rawStack || '').trim();
    if (!text) {
        return [];
    }

    const lines = text
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    const frames = [];
    for (const line of lines) {
        if (/^Error\b/i.test(line)) {
            continue;
        }
        // 跳过黑匣子自身包装函数栈帧，直达真实调用者
        if (/flightRecorder(?:\.js|Core\.js)|__bbtFlightRecorder/i.test(line)) {
            continue;
        }

        const cleaned = line
            // 脱敏可能出现的本地绝对路径用户名，但完整保留 /scripts/... 及扩展目录名
            .replace(/(?:[A-Za-z]:\\Users\\[^\\]+\\|\/Users\/[^/]+\/|\/home\/[^/]+\/)/g, '~/')
            // 剥离 URL 中可能附带的 token/key/auth 查询参数（保留 ?ver= 等版本号参数以及末尾 :行:列）
            .replace(/([?&](?:token|api_?key|key|secret|auth|password)=)[^&#):\s]+/gi, '$1***');

        frames.push(cleaned.slice(0, 240));
        if (frames.length >= maxFrames) {
            break;
        }
    }

    return frames;
}

function summarizeReplaceTemplateStructure(replaceString) {
    const raw = String(replaceString ?? '');
    if (!raw) {
        return 'empty';
    }

    const hasCodeFence = raw.includes('```') || raw.includes('~~~');
    const hasHtmlDoc = /(?:<!doctype\s+html\b|<html[\s>]|<head[\s>]|<body[\s>])/i.test(raw);
    const hasStyle = /<style[\s>]/i.test(raw);
    const hasScript = /<script[\s>]/i.test(raw);

    const tagClassTokens = [];
    const seen = new Set();
    const tagRe = /<([a-zA-Z][a-zA-Z0-9_-]{0,28})([^>]*)>/g;
    let match;
    while ((match = tagRe.exec(raw)) !== null && tagClassTokens.length < 10) {
        const tag = String(match[1] || '').toLowerCase();
        const attrs = String(match[2] || '');
        const clsMatch = attrs.match(/\bclass\s*=\s*["']([^"']+)["']/i);
        const firstCls = clsMatch
            ? String(clsMatch[1]).trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.')
            : '';
        const token = firstCls ? `${tag}.${firstCls}` : tag;
        if (!seen.has(token)) {
            seen.add(token);
            tagClassTokens.push(token);
        }
    }

    const parts = [`len=${raw.length}`];
    if (hasCodeFence) parts.push('fenced=true');
    if (hasHtmlDoc) parts.push('htmlDoc=true');
    if (hasStyle) parts.push('hasStyle=true');
    if (hasScript) parts.push('hasScript=true');
    if (tagClassTokens.length > 0) {
        parts.push(`tags=[${tagClassTokens.join(', ')}]`);
    }
    return parts.join(' ');
}

function summarizeRegexScript(script, scope = 'unknown') {
    if (!script || typeof script !== 'object') {
        return null;
    }

    const placements = Array.isArray(script.placement)
        ? script.placement.map(p => PLACEMENT_LABELS[p] || String(p))
        : [];

    return {
        scope,
        name: String(script.scriptName || script.name || '(unnamed)').slice(0, 80),
        disabled: Boolean(script.disabled),
        markdownOnly: Boolean(script.markdownOnly),
        promptOnly: Boolean(script.promptOnly),
        runOnEdit: Boolean(script.runOnEdit),
        minDepth: script.minDepth ?? null,
        maxDepth: script.maxDepth ?? null,
        placement: placements,
        findRegex: String(script.findRegex || '').replace(/\s+/g, ' ').slice(0, 140),
        replaceSummary: summarizeReplaceTemplateStructure(script.replaceString),
    };
}

function collectScriptItemsFromUnknownTree(node, bucket, scopePrefix = '', depth = 0) {
    if (!node || typeof node !== 'object' || depth > 5 || bucket.length >= 120) {
        return;
    }

    if (Array.isArray(node)) {
        for (const item of node) {
            collectScriptItemsFromUnknownTree(item, bucket, scopePrefix, depth + 1);
        }
        return;
    }

    const maybeName = typeof node.name === 'string'
        ? node.name
        : (typeof node.scriptName === 'string' ? node.scriptName : '');
    const looksLikeScriptEntry = Boolean(
        maybeName
        && (
            'enabled' in node
            || 'content' in node
            || 'type' in node
            || 'button' in node
            || 'id' in node
        ),
    );

    if (looksLikeScriptEntry) {
        bucket.push({
            scope: scopePrefix || String(node.type || 'script'),
            name: maybeName.slice(0, 80),
            enabled: node.enabled !== undefined ? Boolean(node.enabled) : !node.disabled,
            codeLen: typeof node.content === 'string' ? node.content.length : 0,
        });
    }

    for (const [key, val] of Object.entries(node)) {
        if (key === 'content' || key === 'data' || /key|token|secret|password/i.test(key)) {
            continue;
        }
        if (val && typeof val === 'object') {
            const nextScope = scopePrefix ? `${scopePrefix}.${key}` : key;
            collectScriptItemsFromUnknownTree(val, bucket, nextScope, depth + 1);
        }
    }
}

function summarizeTavernHelperEnvironment(extensionSettings = {}, globalObj = {}) {
    const thRaw = extensionSettings?.TavernHelper
        || extensionSettings?.['JS-Slash-Runner']
        || extensionSettings?.tavern_helper
        || null;
    const hasGlobalApi = Boolean(globalObj?.TavernHelper || globalObj?.getTavernHelperVersion);

    if (!thRaw && !hasGlobalApi) {
        return { detected: false };
    }

    const configSummary = {};
    if (thRaw && typeof thRaw === 'object') {
        for (const [k, v] of Object.entries(thRaw)) {
            if (/key|token|secret|password/i.test(k)) {
                continue;
            }
            if (typeof v === 'boolean' || typeof v === 'number' || (typeof v === 'string' && v.length <= 40)) {
                configSummary[k] = v;
            } else if (v && typeof v === 'object' && !Array.isArray(v) && k !== 'scripts') {
                const sub = {};
                for (const [sk, sv] of Object.entries(v)) {
                    if (/key|token|secret|password/i.test(sk)) {
                        continue;
                    }
                    if (typeof sv === 'boolean' || typeof sv === 'number' || (typeof sv === 'string' && sv.length <= 40)) {
                        sub[sk] = sv;
                    }
                }
                if (Object.keys(sub).length > 0) {
                    configSummary[k] = sub;
                }
            }
        }
    }

    const scripts = [];
    if (thRaw && typeof thRaw === 'object') {
        collectScriptItemsFromUnknownTree(thRaw, scripts, '', 0);
    }

    return {
        detected: true,
        hasGlobalApi,
        config: configSummary,
        scripts,
    };
}

/**
 * 统计单个楼层中已渲染出的可见状态栏副本数（纯结构与文本指纹判定，兼容无变量卡、不限类名）：
 * 输入为楼层内候选可视块列表（每个块含 location、selector、compactText、hasStatusMarker），
 * 返回命中的状态栏块总数与每个副本的位置签名，供黑匣子精确捕捉 1 -> 2 的跳变瞬间。
 */
function analyzeRenderedStatusBarCopies(candidateBlocks = [], payloads = []) {
    if (!Array.isArray(candidateBlocks) || candidateBlocks.length === 0) {
        return { count: 0, copies: [] };
    }

    const matchedCopies = [];
    const hashFrequency = new Map();

    for (const block of candidateBlocks) {
        if (!block || block.isHidden) {
            continue;
        }
        const compact = normalizeCompactText(block.compactText);
        if (compact.length >= 12) {
            const h = hashCompactText(compact);
            hashFrequency.set(h, (hashFrequency.get(h) || 0) + 1);
        }
    }

    for (const block of candidateBlocks) {
        if (!block || block.isHidden) {
            continue;
        }
        const compact = normalizeCompactText(block.compactText);
        const hash = compact.length > 0 ? hashCompactText(compact) : '';
        const matchesPayload = compact.length >= 6 && doesTextMatchAnyStatusPayload(compact, payloads);
        const isRepeatedSiblingHash = Boolean(hash && (hashFrequency.get(hash) || 0) >= 2 && compact.length >= 12);

        if (matchesPayload || block.hasStatusMarker || isRepeatedSiblingHash) {
            matchedCopies.push({
                location: block.location || 'unknown',
                selector: block.selector || 'node',
                textLen: compact.length,
                textHash: hash,
                matchesPayload,
                hasStatusMarker: Boolean(block.hasStatusMarker),
                isRepeatedHash: isRepeatedSiblingHash,
            });
        }
    }

    return {
        count: matchedCopies.length,
        copies: matchedCopies,
    };
}

function formatFlightRecorderReport({
    version = '',
    startedAtIso = '',
    endedAtIso = '',
    durationMs = 0,
    environment = {},
    timeline = [],
    snapshots = [],
} = {}) {
    const lines = [];
    lines.push('================================================================');
    lines.push(`[柏宝箱 后台黑匣子全活动诊断报告 v${version || 'unknown'}]`);
    lines.push(`recordingWindow: ${startedAtIso} -> ${endedAtIso} (${durationMs}ms)`);
    lines.push('privacyNotice: 已自动脱敏（不含任何 API 密钥、不含任何小说聊天正文原文）');
    lines.push('================================================================');
    lines.push('');

    // 1. 环境与插件盘点
    lines.push('【一、宿主与插件环境盘点】');
    lines.push(`managedTauriChatSurface: ${Boolean(environment.managedSurface)}`);
    lines.push(`userAgent: ${String(environment.userAgent || 'unknown')}`);
    if (environment.baibaiSettings && typeof environment.baibaiSettings === 'object') {
        lines.push(`baibaiSettings: ${JSON.stringify(environment.baibaiSettings)}`);
    }

    const activeExts = Array.isArray(environment.activeExtensions) ? environment.activeExtensions : [];
    const disabledExts = Array.isArray(environment.disabledExtensions) ? environment.disabledExtensions : [];
    const panelDrawers = Array.isArray(environment.mountedDrawerTitles) ? environment.mountedDrawerTitles : [];
    lines.push(`activeExtensions (${activeExts.length}): ${activeExts.join(', ') || '(none)'}`);
    lines.push(`disabledExtensions (${disabledExts.length}): ${disabledExts.join(', ') || '(none)'}`);
    if (panelDrawers.length > 0) {
        lines.push(`mountedExtensionPanels (${panelDrawers.length}): ${panelDrawers.join(' | ')}`);
    }
    lines.push('');

    // 2. 酒馆助手盘点
    lines.push('【二、酒馆助手 (TavernHelper / JS-Slash-Runner) 状态与脚本】');
    const th = environment.tavernHelper || { detected: false };
    lines.push(`detected: ${Boolean(th.detected)} (globalApi=${Boolean(th.hasGlobalApi)})`);
    if (th.config && Object.keys(th.config).length > 0) {
        lines.push(`config: ${JSON.stringify(th.config)}`);
    }
    if (Array.isArray(th.scripts) && th.scripts.length > 0) {
        lines.push(`scripts (${th.scripts.length}):`);
        for (const s of th.scripts) {
            lines.push(`  - [${s.enabled ? 'ON' : 'off'}] (${s.scope}) ${s.name} (len=${s.codeLen})`);
        }
    } else {
        lines.push('scripts: (none detected in extension_settings)');
    }
    lines.push('');

    // 3. 正则脚本盘点
    lines.push('【三、当前生效的正则脚本清单（全局 / 角色卡 / 预设）】');
    const regexList = Array.isArray(environment.activeRegexes) ? environment.activeRegexes : [];
    if (regexList.length === 0) {
        lines.push('  (no active regex scripts detected)');
    } else {
        for (const rx of regexList) {
            lines.push(
                `  - [${rx.scope}] "${rx.name}" placement=[${(rx.placement || []).join(',')}] `
                + `mdOnly=${rx.markdownOnly} promptOnly=${rx.promptOnly} edit=${rx.runOnEdit} `
                + `depth=[${rx.minDepth ?? '-'},${rx.maxDepth ?? '-'}] `
                + `find=${JSON.stringify(rx.findRegex)} -> ${rx.replaceSummary}`,
            );
        }
    }
    lines.push('');

    // 4. 毫秒级后台活动与状态栏跳变时间线
    lines.push(`【四、后台活动毫秒级时间线（共 ${timeline.length} 条记录）】`);
    for (const entry of timeline) {
        const prefix = `[+${String(entry.tMs ?? 0).padStart(6, ' ')}ms]`;
        const alertTag = entry.isAlert ? ' ⚠️JUMP! ' : ' ';
        lines.push(`${prefix}${alertTag}[${entry.kind || 'LOG'}] ${entry.summary || ''}`);
        if (Array.isArray(entry.copies) && entry.copies.length > 0) {
            for (let i = 0; i < entry.copies.length; i++) {
                const c = entry.copies[i];
                lines.push(
                    `           copy#${i + 1}: loc=${c.location} node=${c.selector} len=${c.textLen} hash=${c.textHash} `
                    + `xmlMatch=${c.matchesPayload} marker=${c.hasStatusMarker}`,
                );
            }
        }
        if (Array.isArray(entry.stack) && entry.stack.length > 0) {
            for (const frame of entry.stack) {
                lines.push(`           stack: ${frame}`);
            }
        }
    }
    lines.push('');

    // 5. 关键节点全楼层 DOM 快照
    lines.push(`【五、关键时刻末楼脱敏 DOM 结构快照（共 ${snapshots.length} 份）】`);
    for (const snap of snapshots) {
        lines.push(`>>> Snapshot: ${snap.label || 'snapshot'} (+${snap.tMs ?? 0}ms) <<<`);
        lines.push(String(snap.domReport || '(empty)'));
        lines.push('');
    }

    return lines.join('\n');
}

export {
    analyzeRenderedStatusBarCopies,
    formatFlightRecorderReport,
    sanitizeStackTrace,
    summarizeRegexScript,
    summarizeReplaceTemplateStructure,
    summarizeTavernHelperEnvironment,
};
