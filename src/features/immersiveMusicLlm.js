// 声临其境（沉浸听歌）— 副 API 剧情选歌通信模块（纯前端，同时兼容 SillyTavern 桌面端与 TauriTavern 移动端 WebView）
// 支持三种副 API 来源：
// 1. shared  ：零配置直接复用内置柏宝砚 / 柏宝书已配置的共享副 API 渠道（baibai_api_channels）
// 2. custom  ：独立填写任意 OpenAI 兼容接口地址、Key 与模型（优先走酒馆 /api/backends/chat-completions/generate 防跨域，失败自动兜底直连）
// 3. st_main ：调用酒馆 context.generateRaw 静默复用当前主连接选歌
import { getContext } from '@sillytavern/scripts/extensions';

const ST_GENERATE_URL = '/api/backends/chat-completions/generate';
const ST_STATUS_URL = '/api/backends/chat-completions/status';
const SHARED_CHANNELS_KEY = 'baibai_api_channels';
const LEGACY_BOOK_KEY = 'baibai_book';
const SHARED_CHANNELS_EVENT = 'st-baibai-api-channels:changed';

function normalizeSubApiBaseUrl(rawUrl) {
    const value = String(rawUrl || '').trim().replace(/\/+$/, '');
    if (!value) return '';
    if (/\/chat\/completions$/i.test(value)) {
        return value.replace(/\/chat\/completions$/i, '');
    }
    if (/^https?:\/\/[^/?#]+$/i.test(value)) {
        return `${value}/v1`;
    }
    return value;
}

function alternateSubApiBaseUrl(url) {
    const clean = String(url || '').trim().replace(/\/+$/, '');
    if (!clean) return '';
    return /\/v1$/i.test(clean) ? clean.replace(/\/v1$/i, '') : `${clean}/v1`;
}

function clampTimeoutSec(rawSec, fallbackSec = 15) {
    const num = Number(rawSec);
    if (!Number.isFinite(num) || num <= 0) return fallbackSec;
    return Math.max(4, Math.min(120, Math.floor(num)));
}

function extractChatCompletionText(data) {
    if (!data || typeof data !== 'object') return '';
    const content =
        data?.choices?.[0]?.message?.content
        ?? data?.choices?.[0]?.text
        ?? data?.content
        ?? '';
    if (Array.isArray(content)) {
        return content
            .map(part => (typeof part === 'string' ? part : (part?.text || '')))
            .join('')
            .trim();
    }
    return String(content || '').trim();
}

/**
 * 读取内置柏宝砚 / 柏宝书共享副 API 渠道列表（只读，不改动原渠道配置）。
 */
function listSharedSubApiChannels() {
    const context = getContext();
    const extSettings = context?.extensionSettings;
    if (!extSettings || typeof extSettings !== 'object') {
        return [];
    }

    const sharedRaw = extSettings[SHARED_CHANNELS_KEY];
    const legacyRaw = extSettings[LEGACY_BOOK_KEY];
    const rawList = Array.isArray(sharedRaw?.channels)
        ? sharedRaw.channels
        : (Array.isArray(legacyRaw?.channels) ? legacyRaw.channels : []);

    return rawList
        .filter(item => item && typeof item === 'object')
        .map((item, idx) => ({
            id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `shared_${idx}`,
            name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : `渠道 ${idx + 1}`,
            url: typeof item.url === 'string' ? item.url.trim() : '',
            key: typeof item.key === 'string' ? item.key : '',
            model: typeof item.model === 'string' ? item.model.trim() : '',
            timeoutSec: Number.isFinite(Number(item.timeoutSec)) && Number(item.timeoutSec) > 0
                ? Math.floor(Number(item.timeoutSec))
                : 30,
            reasoningEffort: typeof item.reasoningEffort === 'string' ? item.reasoningEffort.trim() : '',
            excludeParams: Array.isArray(item.excludeParams)
                ? item.excludeParams.filter(p => typeof p === 'string')
                : [],
        }));
}

async function runWithTimeout(timeoutSec, externalSignal, task) {
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort();
    if (externalSignal?.aborted) {
        controller.abort();
    } else if (externalSignal) {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, clampTimeoutSec(timeoutSec, 15) * 1000);

    try {
        return await task(controller.signal);
    } catch (error) {
        if (timedOut) {
            throw new Error(`副 API 选歌超时（>${clampTimeoutSec(timeoutSec, 15)} 秒）`);
        }
        throw error;
    } finally {
        clearTimeout(timer);
        externalSignal?.removeEventListener?.('abort', onExternalAbort);
    }
}

function buildStBackendGenerateBody(channel, messages, reverseProxy) {
    const effort = String(channel.reasoningEffort || '').trim();
    const common = {
        model: channel.model,
        messages,
        temperature: 0.65,
        max_tokens: 550,
        stream: false,
        presence_penalty: 0,
        frequency_penalty: 0,
    };

    const body = effort
        ? {
            chat_completion_source: 'custom',
            custom_url: reverseProxy,
            custom_include_headers: JSON.stringify({ Authorization: `Bearer ${channel.key || ''}` }),
            custom_include_body: JSON.stringify({ reasoning_effort: effort }),
            ...common,
        }
        : {
            chat_completion_source: 'openai',
            reverse_proxy: reverseProxy,
            proxy_password: channel.key || '',
            ...common,
        };

    for (const param of (channel.excludeParams || [])) {
        const k = String(param || '').trim();
        if (k) delete body[k];
    }
    return body;
}

async function postViaStBackendOrDirect(channel, messages, baseUrl, requestSignal) {
    const context = getContext();
    const reqHeaders = typeof context?.getRequestHeaders === 'function'
        ? context.getRequestHeaders()
        : { 'Content-Type': 'application/json' };

    // 1. 优先通过酒馆同源 /api/backends/chat-completions/generate 转发（免 CORS 且密钥不直连跨域）
    try {
        const stResp = await fetch(ST_GENERATE_URL, {
            method: 'POST',
            headers: reqHeaders,
            body: JSON.stringify(buildStBackendGenerateBody(channel, messages, baseUrl)),
            signal: requestSignal,
        });
        if (stResp.ok) {
            const data = await stResp.json();
            const text = extractChatCompletionText(data);
            if (text) return text;
            throw new Error('副 API 返回内容为空');
        }
        // 若不是宿主端点缺失（而是上游 401/403/429/500 等真实报错），记录状态并尝试在 404/405 时走直连或备用 /v1
        const errBody = await stResp.text().catch(() => '');
        if (stResp.status !== 404 && stResp.status !== 405 && stResp.status !== 502) {
            const err = new Error(`副 API 请求失败 (${stResp.status})：${errBody.slice(0, 180)}`);
            err.status = stResp.status;
            throw err;
        }
    } catch (error) {
        if (requestSignal?.aborted) throw error;
        if (error?.status && error.status !== 404 && error.status !== 405) {
            throw error;
        }
        // 宿主转发不可用或 404 时继续尝试浏览器/WebView 直连 OpenAI 兼容接口
    }

    // 2. 兼容纯前端 WebView 直连 `${baseUrl}/chat/completions`
    const directHeaders = {
        'Content-Type': 'application/json',
    };
    if (channel.key) {
        directHeaders.Authorization = `Bearer ${channel.key}`;
    }
    const directResp = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: directHeaders,
        body: JSON.stringify({
            model: channel.model,
            messages,
            temperature: 0.65,
            max_tokens: 550,
            stream: false,
        }),
        signal: requestSignal,
    });
    if (!directResp.ok) {
        const errText = await directResp.text().catch(() => '');
        const err = new Error(`副 API 请求失败 (${directResp.status})：${errText.slice(0, 180)}`);
        err.status = directResp.status;
        throw err;
    }
    const data = await directResp.json();
    const content = extractChatCompletionText(data);
    if (!content) {
        throw new Error('副 API 返回内容为空');
    }
    return content;
}

function resolveChannelFromConfig({
    source = 'custom',
    sharedChannelId = '',
    url = '',
    apiKey = '',
    model = '',
    timeoutSec = 15,
} = {}) {
    if (source === 'shared') {
        const list = listSharedSubApiChannels();
        if (list.length === 0) {
            throw new Error('尚未在柏宝砚/柏宝书中配置共享副 API 渠道，请切换到「独立填写副 API」或先添加共享渠道。');
        }
        const matched = (sharedChannelId && list.find(ch => ch.id === sharedChannelId)) || list[0];
        if (!matched.url || !matched.model) {
            throw new Error(`共享渠道「${matched.name}」缺少 API 地址或模型名称。`);
        }
        return {
            ...matched,
            timeoutSec: clampTimeoutSec(timeoutSec, Math.min(25, matched.timeoutSec || 15)),
        };
    }

    const cleanUrl = normalizeSubApiBaseUrl(url);
    const cleanModel = String(model || '').trim();
    if (!cleanUrl || !cleanModel) {
        throw new Error('请先在声临其境设置中填好副 API 地址与模型名称。');
    }
    return {
        id: 'immersive_custom',
        name: '声临其境独立副 API',
        url: cleanUrl,
        key: String(apiKey || '').trim(),
        model: cleanModel,
        timeoutSec: clampTimeoutSec(timeoutSec, 15),
        reasoningEffort: '',
        excludeParams: [],
    };
}

/**
 * 调用副 API 完成剧情选歌推理。
 */
async function requestSubApiCompletion({
    source = 'custom',
    sharedChannelId = '',
    url = '',
    apiKey = '',
    model = '',
    timeoutSec = 15,
    messages = [],
    signal,
} = {}) {
    if (source === 'st_main') {
        const context = getContext();
        if (typeof context?.generateRaw !== 'function') {
            throw new Error('当前酒馆环境不支持 generateRaw 复用主连接，请改用独立副 API 或共享渠道。');
        }
        return runWithTimeout(timeoutSec, signal, async (reqSignal) => {
            if (reqSignal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            const raw = await context.generateRaw({
                prompt: messages,
                responseLength: 550,
            });
            if (reqSignal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            const text = String(raw || '').trim();
            if (!text) {
                throw new Error('主连接静默选歌返回为空');
            }
            return text;
        });
    }

    const channel = resolveChannelFromConfig({
        source,
        sharedChannelId,
        url,
        apiKey,
        model,
        timeoutSec,
    });
    const primaryBaseUrl = normalizeSubApiBaseUrl(channel.url);

    return runWithTimeout(channel.timeoutSec, signal, async (reqSignal) => {
        try {
            return await postViaStBackendOrDirect(channel, messages, primaryBaseUrl, reqSignal);
        } catch (error) {
            if (reqSignal.aborted) throw error;
            if (error?.status === 404 || error?.status === 405) {
                const fallbackBaseUrl = alternateSubApiBaseUrl(primaryBaseUrl);
                if (fallbackBaseUrl && fallbackBaseUrl !== primaryBaseUrl) {
                    return await postViaStBackendOrDirect(channel, messages, fallbackBaseUrl, reqSignal);
                }
            }
            throw error;
        }
    });
}

/**
 * 拉取独立副 API 可用模型列表（优先走酒馆 /status，自动回退直连 GET /models）。
 */
async function fetchSubApiModels({ url = '', apiKey = '', timeoutSec = 15 } = {}) {
    const primaryBaseUrl = normalizeSubApiBaseUrl(url);
    if (!primaryBaseUrl) {
        throw new Error('请先填写副 API 地址');
    }
    const cleanKey = String(apiKey || '').trim();
    const context = getContext();

    return runWithTimeout(timeoutSec, undefined, async (reqSignal) => {
        const parseModelsPayload = (data) => {
            const list = data?.data ?? data?.models ?? [];
            if (!Array.isArray(list)) return [];
            return list
                .map(item => (typeof item === 'string' ? item.trim() : String(item?.id || '').trim()))
                .filter(Boolean)
                .sort();
        };

        // 1. 尝试酒馆后端 /status
        try {
            const reqHeaders = typeof context?.getRequestHeaders === 'function'
                ? context.getRequestHeaders()
                : { 'Content-Type': 'application/json' };
            const resp = await fetch(ST_STATUS_URL, {
                method: 'POST',
                headers: reqHeaders,
                body: JSON.stringify({
                    chat_completion_source: 'openai',
                    reverse_proxy: primaryBaseUrl,
                    proxy_password: cleanKey,
                }),
                signal: reqSignal,
            });
            if (resp.ok) {
                const data = await resp.json();
                const models = parseModelsPayload(data);
                if (models.length > 0) return models;
            }
        } catch {
            // 继续尝试直连 /models
        }

        // 2. 直连 GET `${baseUrl}/models`
        const headers = {};
        if (cleanKey) {
            headers.Authorization = `Bearer ${cleanKey}`;
        }
        const tryDirectModels = async (base) => {
            const r = await fetch(`${base}/models`, {
                method: 'GET',
                headers,
                signal: reqSignal,
            });
            if (!r.ok) {
                const text = await r.text().catch(() => '');
                throw new Error(`拉取模型失败 (${r.status})：${text.slice(0, 140)}`);
            }
            const data = await r.json();
            return parseModelsPayload(data);
        };

        try {
            return await tryDirectModels(primaryBaseUrl);
        } catch (err) {
            const alt = alternateSubApiBaseUrl(primaryBaseUrl);
            if (alt && alt !== primaryBaseUrl) {
                return await tryDirectModels(alt);
            }
            throw err;
        }
    });
}

/**
 * 测试当前配置的副 API 连通性。
 */
async function testSubApiConnection(config = {}) {
    try {
        const reply = await requestSubApiCompletion({
            ...config,
            timeoutSec: clampTimeoutSec(config.timeoutSec, 15),
            messages: [{ role: 'user', content: '请只回复 ok 两个字母。' }],
        });
        return {
            ok: true,
            message: `副 API 连通正常（返回：${reply.replace(/\s+/g, ' ').slice(0, 36)}）`,
        };
    } catch (error) {
        return {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
        };
    }
}

export {
    SHARED_CHANNELS_EVENT,
    alternateSubApiBaseUrl,
    clampTimeoutSec,
    fetchSubApiModels,
    listSharedSubApiChannels,
    normalizeSubApiBaseUrl,
    requestSubApiCompletion,
    testSubApiConnection,
};
