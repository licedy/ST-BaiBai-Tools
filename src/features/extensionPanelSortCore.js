// 扩展面板左右分栏整理 — 纯核心分类逻辑（零 DOM 写入，便于单测）
// 职责：
// 1. 识别酒馆（SillyTavern）及 TauriTavern 官方内置扩展 vs 第三方外来安装扩展；
// 2. 支持用户按关键词强制归入左栏（系统自带）或右栏（外来安装）；
// 3. 过滤非扩展折叠面板节点（如 <style>/<script>/隐藏辅助节点），确保只搬运真正的扩展卡片。

const BUILTIN_CONTAINER_IDS = new Set([
    'assets_container',
    'download_extensions_assets',
    'qr--settings',
    'quick-reply-settings',
    'quick_reply_settings',
    'regex_container',
    'caption_container',
    'caption_settings',
    'sd_container',
    'sd_settings',
    'memory_container',
    'summarize_container',
    'summary_container',
    'translate_container',
    'translation_container',
    'vectors_container',
    'vectors_settings',
    'tts_container',
    'tts_settings',
    'speech_recognition_container',
    'stt_settings',
    'expressions_container',
    'expressions_settings',
    'attachments_container',
    'databank_container',
    'data_bank_container',
    'connection_manager_settings',
    'connection_profiles_container',
    'objective_container',
    'objective_settings',
    'live2d_container',
    'vrm_container',
    'rvc_container',
    'chromadb_container',
    'websearch_container',
    'dice_container',
    'gallery_container',
    'silence_container',
    'idle_container',
    'hypebot_container',
    'classify_container',
    'floating_prompt_container',
    'author_note_container',
    'token_counter_container',
    'tt_toolbar_settings',
    'tt_code_render_settings',
    'tt_data_migration_settings',
    'tt_version_settings',
]);

const BUILTIN_I18N_KEYS = new Set([
    'download extensions & assets',
    'quick reply',
    'quick replies',
    'regex',
    'image captioning',
    'image generation',
    'summarize',
    'chat translation',
    'translate',
    'vector storage',
    'tts',
    'speech recognition',
    'character expressions',
    'expressions',
    'connection manager',
    'data bank',
    'web search',
    'dice',
    'objective',
    'gallery',
    'live2d',
    'vrm',
    'rvc',
    'idle',
    'silence',
]);

// 精确匹配的内置扩展标题（去掉前后空白与首部图标/符号后按小写比对）
// 避免「正则增强」「快速回复美化」等第三方扩展被误判为系统自带。
const BUILTIN_EXACT_TITLES = new Set([
    // SillyTavern 官方内置（中文 / 英文）
    '下载扩展和资源菜单',
    '下载扩展与资源菜单',
    'download extensions & assets',
    '快速回复',
    'quick reply',
    'quick replies',
    '正则',
    '正则表达式',
    'regex',
    '图像描述',
    '图片描述',
    'image captioning',
    '图像生成',
    '图片生成',
    'image generation',
    '总结',
    '摘要',
    'summarize',
    '翻译',
    '聊天翻译',
    '自动翻译',
    'translate',
    'chat translation',
    '向量存储',
    'vector storage',
    '语音',
    '语音合成',
    '文本转语音',
    'tts',
    '语音识别',
    'speech recognition',
    '角色表情',
    '表情',
    'character expressions',
    'expressions',
    '连接管理器',
    '连接配置文件',
    'connection manager',
    '数据银行',
    'data bank',
    '掷骰子',
    'dice',
    'd&d dice',
    '网络搜索',
    'web search',
    '目标',
    'objective',
    '画廊',
    'gallery',
    'live2d',
    'vrm',
    'rvc',
    '空闲',
    'idle',
    '静音',
    'silence',
    // TauriTavern 官方内置
    '快捷工具栏',
    'quick toolbar',
    '代码渲染',
    'code render',
    'code rendering',
    '数据迁移',
    'data migration',
    'tauritavern 版本',
    'tauritavern version',
]);

// 允许前缀匹配的内置标题（例如带版本号后缀的「TauriTavern 版本 2.5」）
const BUILTIN_PREFIX_TITLES = [
    'tauritavern 版本',
    'tauritavern version',
    '下载扩展和资源菜单',
    'download extensions & assets',
];

const NON_MOVABLE_TAGS = new Set(['STYLE', 'SCRIPT', 'LINK', 'META', 'TEMPLATE', 'NOSCRIPT']);

/**
 * 解析用户自定义的覆盖关键词列表（每行一条，忽略空行并去重）。
 */
function parseOverrideKeywords(rawText) {
    return [...new Set(
        String(rawText || '')
            .split(/\r?\n/)
            .map(line => line.trim().toLowerCase())
            .filter(Boolean),
    )];
}

/**
 * 规范化扩展标题文本：折叠空白、去掉前导 emoji / 装饰符号。
 */
function normalizeExtensionTitle(rawTitle) {
    const collapsed = String(rawTitle || '').replace(/\s+/g, ' ').trim();
    if (!collapsed) {
        return '';
    }
    // 去掉开头的常见装饰符号（emoji/符号）+ 空白，仅用于内置标题精确比对
    const stripped = collapsed.replace(/^[\p{Extended_Pictographic}\p{Symbol}\p{Punctuation}\s]+/u, '').trim();
    return (stripped || collapsed).toLowerCase();
}

/**
 * 判断扩展项元数据是否命中内置（系统自带）扩展。
 */
function isBuiltinExtensionMeta(meta) {
    if (!meta || typeof meta !== 'object') {
        return false;
    }

    const ids = [
        meta.id,
        ...(Array.isArray(meta.nestedIds) ? meta.nestedIds : []),
    ]
        .map(v => String(v || '').trim().toLowerCase())
        .filter(Boolean);

    for (const id of ids) {
        if (BUILTIN_CONTAINER_IDS.has(id)) {
            return true;
        }
    }

    const i18nKeys = Array.isArray(meta.i18nKeys) ? meta.i18nKeys : [];
    for (const rawKey of i18nKeys) {
        const key = String(rawKey || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (key && BUILTIN_I18N_KEYS.has(key)) {
            return true;
        }
    }

    const normalizedTitle = normalizeExtensionTitle(meta.title);
    if (!normalizedTitle) {
        return false;
    }

    if (BUILTIN_EXACT_TITLES.has(normalizedTitle)) {
        return true;
    }

    for (const prefix of BUILTIN_PREFIX_TITLES) {
        if (normalizedTitle.startsWith(prefix)) {
            return true;
        }
    }

    return false;
}

function matchesAnyOverrideKeyword(meta, keywords) {
    if (!Array.isArray(keywords) || keywords.length === 0) {
        return false;
    }

    const titleRaw = String(meta?.title || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const titleNormalized = normalizeExtensionTitle(meta?.title);
    const idCandidates = [
        meta?.id,
        ...(Array.isArray(meta?.nestedIds) ? meta.nestedIds : []),
    ]
        .map(v => String(v || '').trim().toLowerCase())
        .filter(Boolean);

    for (const keyword of keywords) {
        if (!keyword) continue;
        if (titleRaw.includes(keyword) || titleNormalized.includes(keyword)) {
            return true;
        }
        if (idCandidates.some(id => id.includes(keyword))) {
            return true;
        }
    }

    return false;
}

/**
 * 综合判断一个扩展面板节点应归入左栏（left = 系统自带）还是右栏（right = 外来安装）。
 * 优先级：
 * 1. 用户手动「强制归入左栏」关键词 -> left
 * 2. 用户手动「强制归入右栏」关键词 -> right
 * 3. 内置系统扩展识别（ID / data-i18n / 精确标题） -> left
 * 4. 其余外来安装扩展 -> right
 */
function classifyExtensionItem(meta, { forceLeftText = '', forceRightText = '' } = {}) {
    const forceLeft = parseOverrideKeywords(forceLeftText);
    const forceRight = parseOverrideKeywords(forceRightText);

    if (matchesAnyOverrideKeyword(meta, forceLeft)) {
        return { column: 'left', reason: 'force-left' };
    }
    if (matchesAnyOverrideKeyword(meta, forceRight)) {
        return { column: 'right', reason: 'force-right' };
    }
    if (isBuiltinExtensionMeta(meta)) {
        return { column: 'left', reason: 'builtin' };
    }
    return { column: 'right', reason: 'third-party' };
}

/**
 * 判断 DOM 节点是否为可安全搬运的扩展折叠卡片节点。
 */
function isMovableExtensionElement(element) {
    if (!element || typeof element !== 'object') {
        return false;
    }
    const tagName = String(element.tagName || '').toUpperCase();
    if (!tagName || NON_MOVABLE_TAGS.has(tagName)) {
        return false;
    }
    if (element.classList?.contains('extension_container') || element.classList?.contains('inline-drawer')) {
        return true;
    }
    if (typeof element.querySelector === 'function') {
        return Boolean(element.querySelector('.inline-drawer, .inline-drawer-toggle, .inline-drawer-header'));
    }
    return false;
}

/**
 * 从真实 DOM 节点中只读提取扩展识别元数据（ID、标题、data-i18n）。
 */
function extractExtensionElementMeta(element) {
    if (!element || typeof element !== 'object') {
        return { id: '', nestedIds: [], title: '', i18nKeys: [] };
    }

    const id = String(element.id || '').trim();
    const nestedIds = [];
    const i18nKeys = [];

    if (typeof element.querySelectorAll === 'function') {
        // 收集卡片本身及内部折叠壳层 ID（限前 4 个，避免扫整个大表单）
        const idNodes = element.querySelectorAll(':scope > [id], .inline-drawer[id], .inline-drawer-header[id]');
        for (const node of Array.from(idNodes).slice(0, 6)) {
            const nid = String(node.id || '').trim();
            if (nid && nid !== id) {
                nestedIds.push(nid);
            }
        }
    }

    let title = '';
    if (typeof element.querySelector === 'function') {
        const header = element.querySelector('.inline-drawer-toggle.inline-drawer-header')
            || element.querySelector('.inline-drawer-header')
            || element.querySelector('.inline-drawer-toggle');

        if (header) {
            const headerI18n = header.getAttribute?.('data-i18n');
            if (headerI18n) {
                i18nKeys.push(headerI18n);
            }
            if (typeof header.querySelectorAll === 'function') {
                for (const node of header.querySelectorAll('[data-i18n]')) {
                    const key = node.getAttribute?.('data-i18n');
                    if (key) {
                        i18nKeys.push(key);
                    }
                }
            }

            // 克隆头部并移除展开箭头图标与纯功能按钮，提取干净标题文字
            if (typeof header.cloneNode === 'function') {
                const clone = header.cloneNode(true);
                if (typeof clone.querySelectorAll === 'function') {
                    for (const noise of clone.querySelectorAll('.inline-drawer-icon, button, .menu_button')) {
                        noise.remove?.();
                    }
                }
                title = String(clone.textContent || '').replace(/\s+/g, ' ').trim();
            } else {
                title = String(header.textContent || '').replace(/\s+/g, ' ').trim();
            }
        }
    }

    return {
        id,
        nestedIds,
        title,
        i18nKeys,
    };
}

export {
    BUILTIN_CONTAINER_IDS,
    BUILTIN_EXACT_TITLES,
    BUILTIN_I18N_KEYS,
    classifyExtensionItem,
    extractExtensionElementMeta,
    isBuiltinExtensionMeta,
    isMovableExtensionElement,
    normalizeExtensionTitle,
    parseOverrideKeywords,
};
