// 预设条目删除保护与复制清洗纯逻辑（零 DOM / 宿主依赖，支持 Node 独立单元测试）

const NATIVE_BUILT_IN_SYSTEM_PROMPT_IDS = new Set([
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

const UUID_LIKE_IDENTIFIER_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 判断一条预设条目是否属于酒馆真正受保护的内置核心系统条目（不可彻底删除）：
 * 1. 12 个酒馆原生核心系统 ID（主提示词 / 辅助 / 后置 / 聊天记录 / 世界书前后端 / 角色与用户插槽等）；
 * 2. 其他带非 UUID 语义 ID 的扩展注册占位锚点（marker === true）。
 *
 * 凡是误复制出来的随机 UUID 副本，或第三方预设里带 system_prompt: true 但非原生核心 ID 的普通条目，
 * 均不属于受保护核心条目，允许彻底删除，不会破坏酒馆任何插槽绑定。
 */
function isProtectedNativeSystemPrompt(prompt) {
    if (!prompt || typeof prompt !== 'object') {
        return false;
    }

    const id = typeof prompt.identifier === 'string' ? prompt.identifier.trim() : '';
    if (!id) {
        return Boolean(prompt.system_prompt || prompt.marker);
    }

    if (NATIVE_BUILT_IN_SYSTEM_PROMPT_IDS.has(id)) {
        return true;
    }

    if (prompt.marker === true && !UUID_LIKE_IDENTIFIER_REGEX.test(id)) {
        return true;
    }

    return false;
}

/**
 * 判断一条预设条目是否允许彻底删除（同时兼容单条删除与多选批量彻底删除）：
 * - 普通条目（宿主允许删除或 system_prompt === false）：允许；
 * - 误复制出来的带 system_prompt: true / marker: true 的副本（非原生受保护核心 ID）：解锁允许删除；
 * - 真正受保护的酒馆原生 12 个核心条目及非 UUID 系统锚点：继续严格保护，不允许彻底删除。
 */
function isPresetPromptDeletable(prompt, hostAllowsDeletion = null) {
    if (!prompt || typeof prompt !== 'object') {
        return false;
    }

    if (hostAllowsDeletion === true || prompt.system_prompt === false) {
        return true;
    }

    return !isProtectedNativeSystemPrompt(prompt);
}

/**
 * 清洗复制出的预设条目副本：
 * 强制将副本设为普通用户条目（system_prompt: false, marker: false），
 * 从源头杜绝复制系统锁定条目时产生无法删除的“僵尸副本”。
 */
function sanitizeCopiedPresetPrompt(sourcePrompt, { copyId = '', copyName = null } = {}) {
    const promptCopy = structuredClone(sourcePrompt);

    if (copyId) {
        promptCopy.identifier = copyId;
    }

    if (typeof copyName === 'string') {
        promptCopy.name = copyName;
    }

    promptCopy.system_prompt = false;
    promptCopy.marker = false;
    return promptCopy;
}

export {
    NATIVE_BUILT_IN_SYSTEM_PROMPT_IDS,
    UUID_LIKE_IDENTIFIER_REGEX,
    isPresetPromptDeletable,
    isProtectedNativeSystemPrompt,
    sanitizeCopiedPresetPrompt,
};
