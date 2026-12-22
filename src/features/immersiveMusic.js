// 声临其境（沉浸听歌）— 主控制器、零残留提示词注入、扫码登录弹窗与设置面板绑定
// 核心保证：
// 1. 总开关关闭时：立即停止播放、卸载播放器 DOM/样式/事件、彻底清空酒馆扩展提示词槽，发给模型的上下文零残留；
// 2. 融入程度为「不融入（纯听歌）」时：绝不注入任何提示词；
// 3. 开启融入且正在播放时：发消息前实时同步歌名/歌手/当前歌词句/融入强度，支持自定义模板与实时预览；
// 4. 支持「根据最新剧情自动搜歌」及网易云二维码扫码登录 / Cookie 登录 VIP 听歌。
import * as script from '@sillytavern/script';
import { getContext } from '@sillytavern/scripts/extensions';
import { callGenericPopup, POPUP_TYPE } from '@sillytavern/scripts/popup';
import { LOG_PREFIX } from './constants.js';
import {
    checkNeteaseQrStatus,
    createNeteaseQrLogin,
    fetchNeteaseLoginStatus,
    testApiConnection,
} from './immersiveMusicApi.js';
import {
    DEFAULT_IMMERSIVE_MUSIC_PROMPT_TEMPLATE,
    DEFAULT_MAIN_API_BGM_PROMPT_TEMPLATE,
    DEFAULT_SUB_API_BGM_PROMPT_TEMPLATE,
    IMMERSIVE_MUSIC_PROMPT_KEY,
    buildImmersiveMusicPrompt,
    buildSubApiSongPickerMessages,
    clampAmbientOpacity,
    clampAmbientSidePad,
    exportPlaylistToJson,
    exportPlaylistToPlainText,
    extractExplicitSongFromStory,
    extractMainApiBgmDirective,
    extractStoryMusicQuery,
    mergeTracksDedupe,
    normalizeAmbientDensity,
    normalizeAmbientDockMode,
    normalizeAmbientFxMode,
    normalizeAmbientRadioColor,
    normalizeAmbientStyle,
    normalizeApiBaseUrl,
    normalizeApiMode,
    normalizeImmersionLevel,
    normalizeLyricMode,
    normalizeLyricTransMode,
    normalizeNeteaseCookie,
    normalizeQuality,
    normalizeSkinMode,
    normalizeStorySearchMode,
    normalizeSubApiSource,
    normalizeSubApiTiming,
    normalizeVocalPreference,
    parseImportedPlaylistPayload,
    parseSubApiSongPickerResponse,
} from './immersiveMusicCore.js';
import {
    SHARED_CHANNELS_EVENT,
    fetchSubApiModels,
    listSharedSubApiChannels,
    normalizeSubApiBaseUrl,
    requestSubApiCompletion,
    testSubApiConnection,
} from './immersiveMusicLlm.js';
import {
    isCurrentGenerationStopped,
    subscribeGenerationStop,
} from './generationLifecycle.js';
import { createImmersiveMusicPlayer } from './immersiveMusicPlayer.js';
import { extensionState, saveExtensionSettings, settings } from './state.js';

const IMMERSIVE_MUSIC_STATE_KEY = '__baiBaiToolkitImmersiveMusic';
const DEFAULT_STORY_AUTO_COOLDOWN_SEC = 60;
const STREAM_BGM_CHECK_THROTTLE_MS = 480;
const QR_TOGGLE_STYLE_ID = 'bbt-immersive-music-qr-style';
const QR_TOGGLE_WRAP_ID = 'bbt-im-qr-entry-wrap';
const QR_TOGGLE_BTN_ID = 'bbt-im-qr-toggle-btn';

function getImmersiveMusicState() {
    return extensionState[IMMERSIVE_MUSIC_STATE_KEY] ??= {
        player: null,
        eventHandlers: [],
        lastAutoStoryMood: '',
        lastAutoStoryAt: 0,
        lastExplicitSongKey: '',
        lastMainApiBgmKey: '',
        lastSubApiContextKey: '',
        lastStreamBgmCheckAt: 0,
        subApiPickingInFlight: false,
        sharedChannelListenerBound: false,
        qrBarObserver: null,
        qrObservedSendForm: null,
        qrObservedBar: null,
        qrReadyHookBound: false,
        slashCommandRegistered: false,
        lastInjectedPrompt: '',
        refreshPanelUi: null,
    };
}

function getLatestStoryText(maxCount = 2) {
    const context = getContext();
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    const snippets = [];
    for (let i = chat.length - 1; i >= 0 && snippets.length < maxCount; i -= 1) {
        const msg = chat[i];
        if (!msg || msg.is_system) continue;
        const text = String(msg.mes || '').trim();
        if (text) {
            snippets.push(text);
        }
    }
    return snippets.reverse().join('\n');
}

function getStoryContextForSubApi(maxMessages = 4) {
    const context = getContext();
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    const picked = [];
    for (let i = chat.length - 1; i >= 0 && picked.length < maxMessages; i -= 1) {
        const msg = chat[i];
        if (!msg || msg.is_system) continue;
        const text = String(msg.mes || '').trim();
        if (!text) continue;
        const speaker = msg.name || (msg.is_user ? '玩家' : '角色');
        picked.push({
            isUser: Boolean(msg.is_user),
            formatted: `【${speaker}】\n${text}`,
            raw: text,
        });
    }
    picked.reverse();
    const last = picked[picked.length - 1];
    const latestUserText = last?.isUser ? last.raw : '';
    const storyParts = last?.isUser ? picked.slice(0, -1) : picked;
    return {
        storyText: storyParts.map(item => item.formatted).join('\n\n'),
        latestUserText,
        combinedRaw: picked.map(item => item.raw).join('\n'),
    };
}

function getStorySearchRecommendation(customText) {
    const state = getImmersiveMusicState();
    const text = customText !== undefined ? customText : getLatestStoryText(2);
    return extractStoryMusicQuery(text, settings.immersiveMusicStoryMoodRules || '', {
        vocalPreference: settings.immersiveMusicVocalPreference,
        excludeTitles: state.player?.getRecentPlayedTitles?.() || [],
    });
}

function isSameTrackPlaying(track, candidateTitle) {
    if (!track || !track.title || !candidateTitle) return false;
    const normA = String(track.title).trim().toLowerCase().replace(/\s+/g, '');
    const normB = String(candidateTitle).trim().toLowerCase().replace(/\s+/g, '');
    return Boolean(normA && normA === normB);
}

async function requestSubApiSongDecision({ signal } = {}) {
    const state = getImmersiveMusicState();
    const snap = state.player?.getPlaybackSnapshot?.() || {};
    const { storyText, latestUserText, combinedRaw } = getStoryContextForSubApi(4);
    if (!combinedRaw.trim()) {
        return { action: 'none', scene: '', candidates: [] };
    }

    const messages = buildSubApiSongPickerMessages({
        storyText,
        latestUserText,
        currentTrack: snap.track || null,
        vocalPreference: settings.immersiveMusicVocalPreference,
        recentTrackTitles: state.player?.getRecentPlayedTitles?.() || [],
        customSystemTemplate: settings.immersiveMusicSubApiPromptTemplate,
    });

    const rawReply = await requestSubApiCompletion({
        source: normalizeSubApiSource(settings.immersiveMusicSubApiSource),
        sharedChannelId: String(settings.immersiveMusicSubApiSharedChannelId || ''),
        url: String(settings.immersiveMusicSubApiUrl || ''),
        apiKey: String(settings.immersiveMusicSubApiKey || ''),
        model: String(settings.immersiveMusicSubApiModel || ''),
        timeoutSec: Number(settings.immersiveMusicSubApiTimeoutSec) || 15,
        messages,
        signal,
    });

    return parseSubApiSongPickerResponse(rawReply);
}

/**
 * 彻底清空酒馆扩展提示词槽，确保零残留。
 */
function clearImmersiveMusicPrompt() {
    const state = getImmersiveMusicState();
    state.lastInjectedPrompt = '';
    try {
        const context = getContext();
        if (typeof context?.setExtensionPrompt === 'function') {
            // position=1 (IN_CHAT), depth=0, scan=false, role=0 (SYSTEM)
            context.setExtensionPrompt(IMMERSIVE_MUSIC_PROMPT_KEY, '', 1, 0, false, 0);
        } else if (typeof script.setExtensionPrompt === 'function') {
            script.setExtensionPrompt(IMMERSIVE_MUSIC_PROMPT_KEY, '', 1, 0, false, 0);
        }
        if (context?.extensionPrompts && Object.prototype.hasOwnProperty.call(context.extensionPrompts, IMMERSIVE_MUSIC_PROMPT_KEY)) {
            delete context.extensionPrompts[IMMERSIVE_MUSIC_PROMPT_KEY];
        }
    } catch (error) {
        console.debug(`${LOG_PREFIX} [声临其境] 清理扩展提示词失败`, error);
    }
    refreshPromptPreview();
}

/**
 * 实时计算并同步注入酒馆的提示词；任一前提不满足立即清空，绝不残留。
 */
function syncImmersiveMusicPrompt() {
    const state = getImmersiveMusicState();
    if (settings.immersiveMusicEnabled !== true || !state.player) {
        clearImmersiveMusicPrompt();
        return '';
    }

    const snap = state.player.getPlaybackSnapshot();
    const promptText = buildImmersiveMusicPrompt({
        enabled: settings.immersiveMusicEnabled === true,
        immersionLevel: settings.immersiveMusicImmersionLevel,
        track: snap.track,
        isPlaying: snap.isPlaying,
        injectWhenPaused: settings.immersiveMusicInjectWhenPaused === true,
        lyricSnippet: snap.lyricSnippet,
        moodLabel: snap.moodLabel,
        customTemplate: settings.immersiveMusicPromptTemplate,
        customMainApiTemplate: settings.immersiveMusicMainApiPromptTemplate,
        storyAutoSwitch: settings.immersiveMusicStoryAutoSwitch === true,
        storySearchMode: settings.immersiveMusicStorySearchMode,
        vocalPreference: settings.immersiveMusicVocalPreference,
    });

    if (!promptText) {
        clearImmersiveMusicPrompt();
        return '';
    }

    state.lastInjectedPrompt = promptText;
    try {
        const context = getContext();
        if (typeof context?.setExtensionPrompt === 'function') {
            context.setExtensionPrompt(IMMERSIVE_MUSIC_PROMPT_KEY, promptText, 1, 0, false, 0);
        } else if (typeof script.setExtensionPrompt === 'function') {
            script.setExtensionPrompt(IMMERSIVE_MUSIC_PROMPT_KEY, promptText, 1, 0, false, 0);
        }
    } catch (error) {
        console.warn(`${LOG_PREFIX} [声临其境] 注入剧情提示词失败`, error);
    }

    refreshPromptPreview();
    return promptText;
}

function refreshPromptPreview() {
    const state = getImmersiveMusicState();
    if (typeof state.refreshPanelUi === 'function') {
        try {
            state.refreshPanelUi();
        } catch {
            // ignore
        }
    }
}

function getCooldownMs() {
    const sec = Number(settings.immersiveMusicStoryCooldownSec);
    const validSec = Number.isFinite(sec) && sec >= 0 ? sec : DEFAULT_STORY_AUTO_COOLDOWN_SEC;
    return validSec * 1000;
}

function getSubApiContextFingerprint(recentRaw) {
    const context = getContext();
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    const lastMsg = chat[chat.length - 1];
    return `${chat.length}:${lastMsg?.swipe_id ?? 0}:${String(recentRaw || '').slice(-180)}`;
}

/**
 * 执行一次副 API 思考选歌 + 搜歌开播 + LRC 歌词预拉取 + 提示词槽同步。
 * 既可用于「零延迟模式」下的后台闲时预选/发送并发，也可用于「本轮强注入模式」下的发送前等待。
 */
async function executeSubApiAutoPick({
    toastTitle = '声临其境',
    bindToGenerationStop = false,
} = {}) {
    const state = getImmersiveMusicState();
    if (
        settings.immersiveMusicEnabled !== true
        || settings.immersiveMusicStoryAutoSwitch !== true
        || settings.immersiveMusicApiMode === 'local'
        || normalizeStorySearchMode(settings.immersiveMusicStorySearchMode) !== 'sub_api'
        || !state.player
        || state.subApiPickingInFlight
    ) {
        return;
    }

    const snap = state.player.getPlaybackSnapshot();
    const recentRaw = getLatestStoryText(2);
    if (!recentRaw.trim()) {
        return;
    }

    const contextKey = getSubApiContextFingerprint(recentRaw);
    if (state.lastSubApiContextKey === contextKey) {
        return;
    }

    const explicitMention = extractExplicitSongFromStory(recentRaw);
    const now = Date.now();
    const hasActiveTrack = Boolean(snap.track && snap.track.title);

    // 已有正在播放的歌且正文未新点播歌曲时，遵守冷却时间
    if (hasActiveTrack && !explicitMention && (now - Number(state.lastAutoStoryAt || 0) < getCooldownMs())) {
        return;
    }

    const abortController = new AbortController();
    const unsubscribeStop = bindToGenerationStop
        ? subscribeGenerationStop(() => {
            abortController.abort();
        })
        : () => {};
    state.subApiPickingInFlight = true;

    try {
        const decision = await requestSubApiSongDecision({ signal: abortController.signal });
        if (abortController.signal.aborted || (bindToGenerationStop && isCurrentGenerationStopped())) {
            return;
        }

        state.lastSubApiContextKey = contextKey;
        state.lastAutoStoryAt = Date.now();
        if (decision.action === 'keep' || decision.candidates.length === 0) {
            syncImmersiveMusicPrompt();
            return;
        }

        const primary = decision.candidates[0];
        const latestSnap = state.player?.getPlaybackSnapshot?.() || snap;
        if (isSameTrackPlaying(latestSnap.track, primary.title) && latestSnap.isPlaying) {
            syncImmersiveMusicPrompt();
            return;
        }

        const matchedTrack = await state.player.playStoryRecommendation({
            title: primary.title,
            artist: primary.artist,
            query: primary.query,
            moodLabel: decision.scene || `AI 选歌《${primary.title}》`,
            candidates: decision.candidates,
        }, {
            autoPlay: true,
            awaitLyricsMs: 2400,
        });

        if (abortController.signal.aborted || (bindToGenerationStop && isCurrentGenerationStopped())) {
            return;
        }

        syncImmersiveMusicPrompt();

        if (matchedTrack) {
            state.lastAutoStoryMood = decision.scene || matchedTrack.title;
            globalThis.toastr?.info(
                `副 API 选歌：《${matchedTrack.title}》 - ${matchedTrack.artist}${decision.scene ? `（${decision.scene}）` : ''}`,
                toastTitle,
                { timeOut: 2600 },
            );
        }
    } catch (error) {
        if (abortController.signal.aborted || (bindToGenerationStop && isCurrentGenerationStopped())) {
            return;
        }
        console.warn(`${LOG_PREFIX} [声临其境] 副 API 选歌失败，尝试本地正文点歌兜底`, error);
        if (explicitMention && !isSameTrackPlaying(snap.track, explicitMention.title)) {
            const fbTrack = await state.player?.playStoryRecommendation({
                ...explicitMention,
                candidates: [{ title: explicitMention.title, artist: explicitMention.artist, query: explicitMention.query }],
            }, { autoPlay: true, awaitLyricsMs: 1800 });
            syncImmersiveMusicPrompt();
            if (fbTrack) {
                globalThis.toastr?.info(`已识别正文曲目并切歌：《${fbTrack.title}》`, '声临其境', { timeOut: 2400 });
            }
        }
    } finally {
        state.subApiPickingInFlight = false;
        unsubscribeStop();
    }
}

/**
 * 发送消息前钩子（GENERATION_AFTER_COMMANDS）：
 * - 默认 `async_zero_delay`（零延迟模式）：立刻同步已预选就绪的歌曲与歌词提示词并 0 毫秒放行主 API，绝不卡回复速度！同时后台并发启动副 API 补选；
 * - 可选 `blocking_pre_inject`（本轮强注入模式）：先 await 副 API 选歌搜曲拉完歌词，再放行主 API。
 */
async function handlePreGenerationStoryMusic(type, options, dryRun) {
    syncImmersiveMusicPrompt();
    if (dryRun || type === 'quiet' || isCurrentGenerationStopped()) {
        return;
    }

    if (
        settings.immersiveMusicEnabled !== true
        || settings.immersiveMusicStoryAutoSwitch !== true
        || settings.immersiveMusicApiMode === 'local'
        || normalizeStorySearchMode(settings.immersiveMusicStorySearchMode) !== 'sub_api'
    ) {
        return;
    }

    const timing = normalizeSubApiTiming(settings.immersiveMusicSubApiTiming);
    if (timing === 'blocking_pre_inject') {
        await executeSubApiAutoPick({
            toastTitle: '声临其境 · 已注入本轮',
            bindToGenerationStop: true,
        });
        return;
    }

    // 默认零延迟模式：不 await，主 API 0 毫秒直发，副 API 在后台与主模型思考并行工作
    void executeSubApiAutoPick({
        toastTitle: '声临其境 · 后台并行切歌',
        bindToGenerationStop: true,
    });
}

/**
 * 方式三（主 API 跟随正文选歌）：监听流式输出与消息渲染完成，实时捕获 <!--bgm: 歌名 - 歌手 | 情景--> 标记并搜歌开播。
 */
function checkMainApiBgmDirectiveFromLatestMessage({ isFinalRender = false } = {}) {
    const state = getImmersiveMusicState();
    if (
        settings.immersiveMusicEnabled !== true
        || settings.immersiveMusicStoryAutoSwitch !== true
        || settings.immersiveMusicApiMode === 'local'
        || normalizeStorySearchMode(settings.immersiveMusicStorySearchMode) !== 'main_api'
        || !state.player
    ) {
        return;
    }

    const now = Date.now();
    if (!isFinalRender && now - Number(state.lastStreamBgmCheckAt || 0) < STREAM_BGM_CHECK_THROTTLE_MS) {
        return;
    }
    state.lastStreamBgmCheckAt = now;

    const context = getContext();
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    if (chat.length === 0) return;

    const mesId = chat.length - 1;
    const msg = chat[mesId];
    if (!msg || msg.is_user || msg.is_system) return;

    const rawMes = String(msg.mes || '');
    if (!rawMes) return;

    const swipeId = msg.swipe_id ?? 0;
    const directive = extractMainApiBgmDirective(rawMes);
    const snap = state.player.getPlaybackSnapshot();

    if (directive && directive.query) {
        const dedupeKey = `${mesId}:${swipeId}:${directive.query.toLowerCase()}`;
        if (state.lastMainApiBgmKey === dedupeKey) {
            return;
        }
        state.lastMainApiBgmKey = dedupeKey;
        state.lastAutoStoryAt = now;
        state.lastAutoStoryMood = directive.scene || directive.title;

        if (isSameTrackPlaying(snap.track, directive.title) && snap.isPlaying) {
            return;
        }

        void state.player.playStoryRecommendation({
            ...directive,
            moodLabel: directive.scene,
        }, { autoPlay: true, awaitLyricsMs: 1800 }).then((matched) => {
            if (matched) {
                globalThis.toastr?.info(
                    `跟随正文配乐：《${matched.title}》 - ${matched.artist}${directive.scene ? `（${directive.scene}）` : ''}`,
                    '声临其境',
                    { timeOut: 2600 },
                );
            }
        });
        return;
    }

    // 若生成结束主模型未写 <!--bgm:...--> 标记，但正文中明确描写了正在听/唱《某首歌》，同样精准兜底搜播！
    if (isFinalRender) {
        const explicit = extractExplicitSongFromStory(rawMes);
        if (explicit) {
            const expKey = `${mesId}:${swipeId}:explicit:${explicit.query.toLowerCase()}`;
            if (state.lastExplicitSongKey === expKey || (isSameTrackPlaying(snap.track, explicit.title) && snap.isPlaying)) {
                return;
            }
            state.lastExplicitSongKey = expKey;
            state.lastAutoStoryAt = now;
            void state.player.playStoryRecommendation({
                ...explicit,
                candidates: [{ title: explicit.title, artist: explicit.artist, query: explicit.query }],
            }, { autoPlay: true, awaitLyricsMs: 1800 }).then((matched) => {
                if (matched) {
                    globalThis.toastr?.info(`识别到正文曲目《${matched.title}》，已自动播放`, '声临其境', { timeOut: 2600 });
                }
            });
        }
    }
}

/**
 * 方式一（免 API 本地情景+点歌识曲）及消息完成兜底：
 */
function handleCharacterMessageRenderedForStoryMusic() {
    const state = getImmersiveMusicState();
    if (
        settings.immersiveMusicEnabled !== true
        || settings.immersiveMusicStoryAutoSwitch !== true
        || settings.immersiveMusicApiMode === 'local'
        || !state.player
    ) {
        return;
    }

    const mode = normalizeStorySearchMode(settings.immersiveMusicStorySearchMode);
    if (mode === 'main_api') {
        checkMainApiBgmDirectiveFromLatestMessage({ isFinalRender: true });
        return;
    }
    if (mode === 'sub_api') {
        const context = getContext();
        const chat = Array.isArray(context?.chat) ? context.chat : [];
        const lastMsg = chat[chat.length - 1];
        if (lastMsg && !lastMsg.is_user && !lastMsg.is_system) {
            // 1. 若 AI 新生成的正文里明确写了在听/唱某首《歌名》，立即精准切歌并同步提示词槽
            const explicit = extractExplicitSongFromStory(lastMsg.mes || '');
            const snap = state.player.getPlaybackSnapshot();
            if (explicit && !isSameTrackPlaying(snap.track, explicit.title)) {
                const expKey = `${chat.length - 1}:${lastMsg.swipe_id ?? 0}:${explicit.query.toLowerCase()}`;
                if (state.lastExplicitSongKey !== expKey) {
                    state.lastExplicitSongKey = expKey;
                    state.lastAutoStoryAt = Date.now();
                    void state.player.playStoryRecommendation({
                        ...explicit,
                        candidates: [{ title: explicit.title, artist: explicit.artist, query: explicit.query }],
                    }, { autoPlay: true, awaitLyricsMs: 1800 }).then(() => {
                        syncImmersiveMusicPrompt();
                    });
                    return;
                }
            }

            // 2. 零延迟模式下：趁玩家看文与打字的闲暇时间，在后台静默让副 API 读最新剧情选好歌并提前写入提示词槽，下一轮发送 0 延迟直接生效！
            if (normalizeSubApiTiming(settings.immersiveMusicSubApiTiming) === 'async_zero_delay') {
                void executeSubApiAutoPick({
                    toastTitle: '声临其境 · 闲时预选就绪',
                    bindToGenerationStop: false,
                });
            }
        }
        return;
    }

    // mode === 'local'：免 API 本地情景 + 正文点歌识曲
    const now = Date.now();
    const rec = getStorySearchRecommendation();
    const snap = state.player.getPlaybackSnapshot();

    if (rec.explicitSong) {
        if (isSameTrackPlaying(snap.track, rec.candidates?.[0]?.title || rec.query) && snap.isPlaying) {
            return;
        }
        state.lastAutoStoryMood = rec.moodLabel;
        state.lastAutoStoryAt = now;
        void state.player.playStoryRecommendation(rec, { autoPlay: true, awaitLyricsMs: 1800 }).then((matched) => {
            if (matched) {
                globalThis.toastr?.info(
                    `识别到正文听歌《${matched.title}》，已自动搜歌播放。`,
                    '声临其境',
                    { timeOut: 2600 },
                );
            }
        });
        return;
    }

    if (now - Number(state.lastAutoStoryAt || 0) < getCooldownMs()) {
        return;
    }
    if (!rec.matchedKeywords.length || rec.moodLabel === state.lastAutoStoryMood) {
        return;
    }

    state.lastAutoStoryMood = rec.moodLabel;
    state.lastAutoStoryAt = now;
    void state.player.playStoryRecommendation(rec, { autoPlay: true, awaitLyricsMs: 1800 }).then((matched) => {
        if (matched) {
            globalThis.toastr?.info(
                `剧情情景切换为「${rec.moodLabel}」，已自动切曲：《${matched.title}》`,
                '声临其境',
                { timeOut: 2600 },
            );
        }
    });
}

function installImmersiveMusicEventHandlers() {
    const state = getImmersiveMusicState();
    if (state.eventHandlers.length > 0) {
        return;
    }
    const { eventSource, event_types } = script;
    if (!eventSource || !event_types) {
        return;
    }

    const add = (ev, handler, first = false) => {
        if (!ev) return;
        if (first && typeof eventSource.makeFirst === 'function') {
            eventSource.makeFirst(ev, handler);
        } else {
            eventSource.on(ev, handler);
        }
        state.eventHandlers.push({ ev, handler });
    };

    const preGenStartSync = () => {
        syncImmersiveMusicPrompt();
    };
    const onStreamToken = () => {
        checkMainApiBgmDirectiveFromLatestMessage({ isFinalRender: false });
    };

    add(event_types.GENERATION_STARTED, preGenStartSync, true);
    add(event_types.GENERATION_AFTER_COMMANDS, handlePreGenerationStoryMusic, true);
    if (event_types.STREAM_TOKEN_RECEIVED) {
        add(event_types.STREAM_TOKEN_RECEIVED, onStreamToken, false);
    }
    add(event_types.CHARACTER_MESSAGE_RENDERED, handleCharacterMessageRenderedForStoryMusic);
}

function removeImmersiveMusicEventHandlers() {
    const state = getImmersiveMusicState();
    const { eventSource } = script;
    for (const entry of state.eventHandlers) {
        try {
            eventSource?.removeListener?.(entry.ev, entry.handler);
        } catch {
            // ignore
        }
    }
    state.eventHandlers = [];
}

async function handleManualDrawerStorySearch() {
    const mode = normalizeStorySearchMode(settings.immersiveMusicStorySearchMode);
    if (mode === 'sub_api') {
        try {
            const decision = await requestSubApiSongDecision();
            if (decision.candidates.length > 0) {
                return {
                    query: decision.candidates[0].query,
                    title: decision.candidates[0].title,
                    artist: decision.candidates[0].artist,
                    moodLabel: decision.scene || `副 API 选歌《${decision.candidates[0].title}》`,
                    candidates: decision.candidates,
                };
            }
        } catch (error) {
            globalThis.toastr?.warning(`副 API 选歌失败，已改用本地情景识曲：${error?.message || ''}`, '声临其境');
        }
    }
    return getStorySearchRecommendation();
}

function ensurePlayerInstance() {
    const state = getImmersiveMusicState();
    if (!state.player) {
        state.player = createImmersiveMusicPlayer({
            getSettings: () => settings,
            saveSettings: saveExtensionSettings,
            onStateChange: () => {
                syncImmersiveMusicPrompt();
            },
            onAmbientSettingsChange: () => {
                refreshPromptPreview();
                getImmersiveMusicState().refreshPanelUi?.();
            },
            onRequestStorySearch: () => handleManualDrawerStorySearch(),
            onOpenImportPlaylist: () => {
                void openPlaylistImportPopup();
            },
            onOpenExportPlaylist: () => {
                void openPlaylistExportPopup();
            },
        });
    }
    return state.player;
}

function ensureQrToggleStyle() {
    if (typeof document === 'undefined' || document.getElementById(QR_TOGGLE_STYLE_ID)) {
        return;
    }
    const style = document.createElement('style');
    style.id = QR_TOGGLE_STYLE_ID;
    style.textContent = `
#${QR_TOGGLE_WRAP_ID} {
    display: inline-flex;
    align-items: center;
}
#${QR_TOGGLE_WRAP_ID}.is-fallback-bar {
    display: flex;
    width: 100%;
    padding: 2px 4px 0;
    box-sizing: border-box;
}
#${QR_TOGGLE_BTN_ID} {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
    user-select: none;
    -webkit-user-select: none;
    transition: opacity 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}
#${QR_TOGGLE_BTN_ID}:not(.is-im-on) {
    opacity: 0.66;
}
#${QR_TOGGLE_BTN_ID}:not(.is-im-on):hover {
    opacity: 0.92;
}
#${QR_TOGGLE_BTN_ID}.is-im-on {
    opacity: 1;
    border-color: var(--SmartThemeQuoteColor, rgba(135, 185, 255, 0.58));
}
#${QR_TOGGLE_BTN_ID}.is-im-on i {
    color: var(--SmartThemeQuoteColor, inherit);
}
`;
    document.head.appendChild(style);
}

function removeQrQuickToggleDom() {
    if (typeof document === 'undefined') return;
    const state = getImmersiveMusicState();
    if (state.qrBarObserver) {
        state.qrBarObserver.disconnect();
        state.qrBarObserver = null;
    }
    state.qrObservedSendForm = null;
    state.qrObservedBar = null;
    document.getElementById(QR_TOGGLE_WRAP_ID)?.remove();
    document.getElementById(QR_TOGGLE_STYLE_ID)?.remove();
}

function setImmersiveMusicEnabledState(nextEnabled, { showToast = true } = {}) {
    const normalized = Boolean(nextEnabled);
    if (Boolean(settings.immersiveMusicEnabled) === normalized) {
        return normalized;
    }
    settings.immersiveMusicEnabled = normalized;
    saveExtensionSettings();
    if (typeof $ === 'function') {
        $('#bai_bai_toolkit_immersive_music_enabled').prop('checked', normalized);
    }
    applyImmersiveMusic();
    getImmersiveMusicState().refreshPanelUi?.();
    if (showToast) {
        globalThis.toastr?.info(
            normalized ? '已开启声临其境' : '已关闭声临其境（悬浮条与注入已清除）',
            '声临其境',
            { timeOut: 1400 },
        );
    }
    return normalized;
}

function updateQrToggleButtonVisual(btn) {
    if (!btn) return;
    const isOn = settings.immersiveMusicEnabled === true;
    btn.classList.toggle('is-im-on', isOn);
    btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    btn.title = isOn
        ? '声临其境：已开启（点击一键关闭）'
        : '声临其境：已关闭（点击一键开启）';
}

function registerImmersiveMusicSlashCommand() {
    const state = getImmersiveMusicState();
    if (state.slashCommandRegistered) return;
    try {
        const ctx = getContext();
        const parser = ctx?.SlashCommandParser;
        const cmdCls = ctx?.SlashCommand;
        if (parser && cmdCls && typeof parser.addCommandObject === 'function' && typeof cmdCls.fromProps === 'function') {
            if (!parser.commands?.['immersive-music']) {
                parser.addCommandObject(cmdCls.fromProps({
                    name: 'immersive-music',
                    aliases: ['声临其境'],
                    helpString: '一键切换「声临其境（沉浸听歌）」开关（可选参数：on / off / toggle）',
                    callback: (_namedArgs, unnamedArgs) => {
                        const arg = String(unnamedArgs || '').trim().toLowerCase();
                        if (arg === 'on' || arg === 'true' || arg === '1' || arg === '开' || arg === '开启') {
                            setImmersiveMusicEnabledState(true);
                        } else if (arg === 'off' || arg === 'false' || arg === '0' || arg === '关' || arg === '关闭') {
                            setImmersiveMusicEnabledState(false);
                        } else {
                            setImmersiveMusicEnabledState(!(settings.immersiveMusicEnabled === true));
                        }
                        return '';
                    },
                }));
            }
            state.slashCommandRegistered = true;
        }
    } catch {
        // 忽略斜杠命令注册异常
    }
}

function syncImmersiveMusicQrQuickToggle() {
    if (typeof document === 'undefined') return;
    registerImmersiveMusicSlashCommand();

    if (settings.immersiveMusicQrQuickToggle === false) {
        removeQrQuickToggleDom();
        return;
    }

    const sendForm = document.getElementById('send_form');
    const qrBar = document.getElementById('qr--bar');
    if (!sendForm && !qrBar) {
        const state = getImmersiveMusicState();
        if (!state.qrReadyHookBound && typeof jQuery === 'function') {
            state.qrReadyHookBound = true;
            jQuery(() => {
                getImmersiveMusicState().qrReadyHookBound = false;
                syncImmersiveMusicQrQuickToggle();
            });
        }
        return;
    }

    ensureQrToggleStyle();
    const hostContainer = qrBar || sendForm;
    const isFallback = !qrBar;

    let wrap = document.getElementById(QR_TOGGLE_WRAP_ID);
    let btn = document.getElementById(QR_TOGGLE_BTN_ID);
    if (!wrap || !btn) {
        wrap?.remove();
        wrap = document.createElement('div');
        wrap.id = QR_TOGGLE_WRAP_ID;
        wrap.className = 'qr--buttons';

        btn = document.createElement('div');
        btn.id = QR_TOGGLE_BTN_ID;
        btn.className = 'qr--button menu_button interactable';
        btn.setAttribute('role', 'button');
        btn.tabIndex = 0;
        btn.innerHTML = '<i class="fa-solid fa-headphones"></i><span>声临其境</span>';

        const onTrigger = (e) => {
            e.preventDefault();
            e.stopPropagation();
            setImmersiveMusicEnabledState(!(settings.immersiveMusicEnabled === true));
        };
        btn.addEventListener('click', onTrigger);
        btn.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                onTrigger(e);
            }
        });
        wrap.appendChild(btn);
    }

    wrap.classList.toggle('is-fallback-bar', isFallback);
    if (wrap.parentElement !== hostContainer) {
        if (qrBar) {
            qrBar.appendChild(wrap);
        } else if (sendForm) {
            sendForm.insertBefore(wrap, sendForm.firstChild);
        }
    }
    updateQrToggleButtonVisual(btn);

    const state = getImmersiveMusicState();
    if (typeof MutationObserver !== 'undefined') {
        if (!state.qrBarObserver) {
            state.qrBarObserver = new MutationObserver(() => {
                if (settings.immersiveMusicQrQuickToggle === false) return;
                const curWrap = document.getElementById(QR_TOGGLE_WRAP_ID);
                const curQrBar = document.getElementById('qr--bar');
                if (!curWrap || (curQrBar && curWrap.parentElement !== curQrBar)) {
                    syncImmersiveMusicQrQuickToggle();
                }
            });
        }
        if (sendForm && state.qrObservedSendForm !== sendForm) {
            state.qrBarObserver.observe(sendForm, { childList: true });
            state.qrObservedSendForm = sendForm;
        }
        if (qrBar && state.qrObservedBar !== qrBar) {
            state.qrBarObserver.observe(qrBar, { childList: true });
            state.qrObservedBar = qrBar;
        }
    }
}

/**
 * 启停总入口：
 * - 开启：挂载悬浮播放器、安装事件监听、按当前设置同步提示词；
 * - 关闭：彻底停止播放、销毁播放器 DOM/样式、卸载事件监听、清空提示词槽，零残留；
 * - 同步维护快速回复栏（#qr--bar）中的「声临其境」一键开关按钮状态。
 */
function applyImmersiveMusic() {
    const state = getImmersiveMusicState();
    if (settings.immersiveMusicEnabled === true) {
        const player = ensurePlayerInstance();
        player.mount();
        installImmersiveMusicEventHandlers();
        syncImmersiveMusicPrompt();
    } else {
        removeImmersiveMusicEventHandlers();
        if (state.player) {
            state.player.destroy();
            state.player = null;
        }
        state.lastAutoStoryMood = '';
        state.lastAutoStoryAt = 0;
        state.lastExplicitSongKey = '';
        state.lastMainApiBgmKey = '';
        state.lastSubApiContextKey = '';
        clearImmersiveMusicPrompt();
    }
    syncImmersiveMusicQrQuickToggle();
}

async function openNeteaseQrLoginPopup(onLoggedIn) {
    const baseUrl = normalizeApiBaseUrl(settings.immersiveMusicApiBaseUrl);
    if (!baseUrl) {
        globalThis.toastr?.warning('请先填写网易云 API 地址并测试连通。', '声临其境');
        return;
    }

    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.alignItems = 'center';
    wrap.style.gap = '10px';
    wrap.style.padding = '8px 4px';

    const title = document.createElement('h4');
    title.style.margin = '0';
    title.textContent = '网易云音乐 App 扫码登录';

    const imgWrap = document.createElement('div');
    imgWrap.style.width = '184px';
    imgWrap.style.height = '184px';
    imgWrap.style.borderRadius = '10px';
    imgWrap.style.background = '#fff';
    imgWrap.style.display = 'flex';
    imgWrap.style.alignItems = 'center';
    imgWrap.style.justifyContent = 'center';
    imgWrap.style.overflow = 'hidden';

    const statusEl = document.createElement('div');
    statusEl.style.fontSize = '0.9em';
    statusEl.style.opacity = '0.86';
    statusEl.textContent = '正在获取二维码...';

    const tipEl = document.createElement('small');
    tipEl.style.opacity = '0.72';
    tipEl.style.textAlign = 'center';
    tipEl.textContent = '登录凭证仅保存在你的本机酒馆配置中，只发往你自己填写的 API 地址；如遇云端节点风控无法扫码，可使用备用「粘贴 Cookie 登录」。';

    wrap.append(title, imgWrap, statusEl, tipEl);

    let pollTimer = null;
    let stopped = false;
    const stopPolling = () => {
        stopped = true;
        if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
    };

    const startQr = async () => {
        try {
            const { key, qrimg } = await createNeteaseQrLogin({
                baseUrl,
                realIpEnabled: settings.immersiveMusicRealIpEnabled !== false,
            });
            if (stopped) return;
            imgWrap.textContent = '';
            const img = document.createElement('img');
            img.src = qrimg;
            img.alt = '网易云登录二维码';
            img.style.width = '100%';
            img.style.height = '100%';
            imgWrap.append(img);
            statusEl.textContent = '请打开手机网易云音乐 App 扫一扫';

            pollTimer = setInterval(async () => {
                if (stopped) return;
                try {
                    const check = await checkNeteaseQrStatus({
                        baseUrl,
                        key,
                        realIpEnabled: settings.immersiveMusicRealIpEnabled !== false,
                    });
                    if (stopped) return;
                    if (check.code === 800) {
                        statusEl.textContent = '二维码已过期，请关闭弹窗重新打开。';
                        stopPolling();
                    } else if (check.code === 801) {
                        statusEl.textContent = '等待扫码...';
                    } else if (check.code === 802) {
                        statusEl.textContent = '已扫码，请在手机上点击确认登录...';
                    } else if (check.code === 803) {
                        stopPolling();
                        statusEl.textContent = '扫码成功！正在同步账号信息...';
                        const cookie = normalizeNeteaseCookie(check.cookie);
                        settings.immersiveMusicNeteaseCookie = cookie;
                        try {
                            const account = await fetchNeteaseLoginStatus({
                                baseUrl,
                                cookie,
                                realIpEnabled: settings.immersiveMusicRealIpEnabled !== false,
                            });
                            settings.immersiveMusicNeteaseUserId = account.userId || '';
                            settings.immersiveMusicNeteaseNickname = account.nickname || '网易云用户';
                            settings.immersiveMusicNeteaseVipType = Number(account.vipType || 0);
                        } catch {
                            settings.immersiveMusicNeteaseNickname = '已登录（Cookie）';
                        }
                        saveExtensionSettings();
                        onLoggedIn?.();
                        statusEl.textContent = `登录成功：${settings.immersiveMusicNeteaseNickname}！可以关闭此窗口了。`;
                        globalThis.toastr?.success(`网易云登录成功：${settings.immersiveMusicNeteaseNickname}`, '声临其境');
                    }
                } catch {
                    // 单次轮询网络抖动忽略
                }
            }, 2200);
        } catch (error) {
            statusEl.textContent = `获取二维码失败：${error?.message || '请检查 API 地址'}`;
        }
    };

    void startQr();
    await callGenericPopup(wrap, POPUP_TYPE.TEXT, '', {
        okButton: '完成 / 关闭',
        allowVerticalScrolling: true,
    });
    stopPolling();
}

async function openNeteaseCookieLoginPopup(onLoggedIn) {
    const baseUrl = normalizeApiBaseUrl(settings.immersiveMusicApiBaseUrl);
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '8px';
    wrap.style.textAlign = 'left';

    const title = document.createElement('h4');
    title.style.margin = '0';
    title.textContent = '粘贴网易云 Cookie（MUSIC_U）登录';

    const hint = document.createElement('small');
    hint.style.opacity = '0.78';
    hint.style.lineHeight = '1.5';
    hint.textContent = '在电脑浏览器打开 music.163.com 登录账号 → 按 F12 打开开发者工具 → Application / 存储 → Cookies → 找到 MUSIC_U 的值复制粘贴到下方即可（也可粘贴完整 Cookie 串）。';

    const textarea = document.createElement('textarea');
    textarea.className = 'text_pole';
    textarea.rows = 4;
    textarea.placeholder = '粘贴 MUSIC_U 的值或完整 Cookie 串...';
    textarea.value = String(settings.immersiveMusicNeteaseCookie || '');

    wrap.append(title, hint, textarea);

    const confirmed = await callGenericPopup(wrap, POPUP_TYPE.CONFIRM, '', {
        okButton: '保存并校验',
        cancelButton: '取消',
    });
    if (!confirmed) return;

    const normalized = normalizeNeteaseCookie(textarea.value);
    settings.immersiveMusicNeteaseCookie = normalized;
    if (!normalized) {
        settings.immersiveMusicNeteaseUserId = '';
        settings.immersiveMusicNeteaseNickname = '';
        settings.immersiveMusicNeteaseVipType = 0;
        saveExtensionSettings();
        onLoggedIn?.();
        globalThis.toastr?.info('已清除网易云登录凭证', '声临其境');
        return;
    }

    if (baseUrl) {
        try {
            const account = await fetchNeteaseLoginStatus({
                baseUrl,
                cookie: normalized,
                realIpEnabled: settings.immersiveMusicRealIpEnabled !== false,
            });
            if (account.loggedIn) {
                settings.immersiveMusicNeteaseUserId = account.userId;
                settings.immersiveMusicNeteaseNickname = account.nickname;
                settings.immersiveMusicNeteaseVipType = account.vipType;
                saveExtensionSettings();
                onLoggedIn?.();
                const vipText = account.vipType > 0 ? 'VIP 有效' : '普通账号';
                globalThis.toastr?.success(`校验成功：${account.nickname}（${vipText}）`, '声临其境');
                return;
            }
            globalThis.toastr?.warning('Cookie 已保存，但接口返回未登录状态，请确认 MUSIC_U 未过期。', '声临其境');
        } catch (error) {
            globalThis.toastr?.warning(`Cookie 已保存，校验时接口报错：${error?.message || ''}`, '声临其境');
        }
    }
    saveExtensionSettings();
    onLoggedIn?.();
}

function downloadTextFile(filename, content, mimeType = 'text/plain;charset=utf-8') {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyTextToClipboard(text) {
    if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand?.('copy');
    ta.remove();
    return Boolean(ok);
}

async function openPlaylistImportPopup() {
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '8px';
    wrap.style.textAlign = 'left';

    const title = document.createElement('h4');
    title.style.margin = '0';
    title.textContent = '导入我的歌单（JSON / 纯文本清单）';

    const hint = document.createElement('small');
    hint.style.opacity = '0.8';
    hint.style.lineHeight = '1.5';
    hint.textContent = '直接粘贴「歌名 - 歌手」文本清单（每行一首），或选择之前导出的 .json / .txt 歌单文件。导入后点播时插件会自动搜歌播放，无需任何部署或登录。';

    const fileRow = document.createElement('div');
    fileRow.style.display = 'flex';
    fileRow.style.alignItems = 'center';
    fileRow.style.gap = '8px';
    fileRow.style.flexWrap = 'wrap';

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,.txt,application/json,text/plain';
    fileInput.style.display = 'none';

    const chooseBtn = document.createElement('div');
    chooseBtn.className = 'menu_button menu_button_icon';
    chooseBtn.style.padding = '4px 10px';
    chooseBtn.style.fontSize = '0.88em';
    chooseBtn.innerHTML = '<i class="fa-solid fa-folder-open"></i><span>选择 .json / .txt 文件</span>';

    const fileStatus = document.createElement('small');
    fileStatus.style.opacity = '0.78';

    const textarea = document.createElement('textarea');
    textarea.className = 'text_pole';
    textarea.rows = 7;
    textarea.placeholder = '可直接粘贴歌单文本（每行一首），例如：\n晴天 - 周杰伦\n孤勇者 - 陈奕迅\n平凡之路 - 朴树\n或粘贴之前导出的 JSON 内容...';

    chooseBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        fileInput.value = '';
        if (!file) return;
        try {
            const text = await file.text();
            textarea.value = text;
            const parsed = parseImportedPlaylistPayload(text);
            fileStatus.textContent = `已读取 ${file.name}（识别到 ${parsed.tracks.length} 首曲目）`;
        } catch (error) {
            fileStatus.textContent = `读取文件失败：${error?.message || ''}`;
        }
    });
    fileRow.append(fileInput, chooseBtn, fileStatus);

    const replaceLabel = document.createElement('label');
    replaceLabel.className = 'checkbox_label';
    replaceLabel.style.alignItems = 'center';
    const replaceCheck = document.createElement('input');
    replaceCheck.type = 'checkbox';
    replaceCheck.className = 'checkbox';
    const replaceText = document.createElement('span');
    replaceText.textContent = '覆盖现有歌单（默认关闭：自动去重并追加到现有歌单）';
    replaceLabel.append(replaceCheck, replaceText);

    wrap.append(title, hint, fileRow, textarea, replaceLabel);

    const confirmed = await callGenericPopup(wrap, POPUP_TYPE.CONFIRM, '', {
        okButton: '确认导入',
        cancelButton: '取消',
        allowVerticalScrolling: true,
    });
    if (!confirmed) return;

    const parsed = parseImportedPlaylistPayload(textarea.value);
    if (parsed.tracks.length === 0) {
        globalThis.toastr?.warning('未识别到有效曲目，请确认每行至少包含一首歌名或为合法 JSON。', '声临其境');
        return;
    }

    const currentMine = Array.isArray(settings.immersiveMusicMyPlaylist) ? settings.immersiveMusicMyPlaylist : [];
    if (replaceCheck.checked) {
        settings.immersiveMusicMyPlaylist = parsed.tracks.slice(0, 200);
        saveExtensionSettings();
        getImmersiveMusicState().player?.render();
        globalThis.toastr?.success(`已导入并替换我的歌单（共 ${settings.immersiveMusicMyPlaylist.length} 首）`, '声临其境');
    } else {
        const merged = mergeTracksDedupe(currentMine, parsed.tracks);
        settings.immersiveMusicMyPlaylist = merged.tracks.slice(0, 200);
        saveExtensionSettings();
        getImmersiveMusicState().player?.render();
        globalThis.toastr?.success(`已导入 ${merged.addedCount} 首新曲目（歌单共 ${settings.immersiveMusicMyPlaylist.length} 首）`, '声临其境');
    }
}

async function openPlaylistExportPopup() {
    const mine = Array.isArray(settings.immersiveMusicMyPlaylist) ? settings.immersiveMusicMyPlaylist : [];
    if (mine.length === 0) {
        globalThis.toastr?.info('我的歌单目前为空，先收藏或导入几首歌吧。', '声临其境');
        return;
    }

    const plainText = exportPlaylistToPlainText(mine);
    const jsonText = exportPlaylistToJson(mine, '我的声临其境歌单');
    const dateStamp = new Date().toISOString().slice(0, 10);

    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '8px';
    wrap.style.textAlign = 'left';

    const title = document.createElement('h4');
    title.style.margin = '0';
    title.textContent = `导出我的歌单（共 ${mine.length} 首）`;

    const hint = document.createElement('small');
    hint.style.opacity = '0.8';
    hint.textContent = 'JSON 备份适合换设备无损还原；纯文本「歌名 - 歌手」清单方便直接复制、编辑或在其他地方保存。';

    const btnRow = document.createElement('div');
    btnRow.style.display = 'flex';
    btnRow.style.gap = '6px';
    btnRow.style.flexWrap = 'wrap';

    const dlJsonBtn = document.createElement('div');
    dlJsonBtn.className = 'menu_button menu_button_icon';
    dlJsonBtn.style.padding = '5px 10px';
    dlJsonBtn.innerHTML = '<i class="fa-solid fa-file-code"></i><span>下载 JSON 备份</span>';
    dlJsonBtn.addEventListener('click', () => {
        downloadTextFile(`声临其境歌单_${dateStamp}.json`, jsonText, 'application/json;charset=utf-8');
        globalThis.toastr?.success('已下载 JSON 歌单备份', '声临其境');
    });

    const dlTxtBtn = document.createElement('div');
    dlTxtBtn.className = 'menu_button menu_button_icon';
    dlTxtBtn.style.padding = '5px 10px';
    dlTxtBtn.innerHTML = '<i class="fa-solid fa-file-lines"></i><span>下载 TXT 清单</span>';
    dlTxtBtn.addEventListener('click', () => {
        downloadTextFile(`声临其境歌单_${dateStamp}.txt`, plainText, 'text/plain;charset=utf-8');
        globalThis.toastr?.success('已下载纯文本歌单', '声临其境');
    });

    const copyTxtBtn = document.createElement('div');
    copyTxtBtn.className = 'menu_button menu_button_icon';
    copyTxtBtn.style.padding = '5px 10px';
    copyTxtBtn.innerHTML = '<i class="fa-solid fa-copy"></i><span>复制文本清单</span>';
    copyTxtBtn.addEventListener('click', async () => {
        try {
            await copyTextToClipboard(plainText);
            globalThis.toastr?.success('已复制「歌名 - 歌手」清单到剪贴板', '声临其境');
        } catch {
            globalThis.toastr?.warning('复制失败，可直接全选下方文本框手动复制', '声临其境');
        }
    });

    btnRow.append(dlJsonBtn, dlTxtBtn, copyTxtBtn);

    const preview = document.createElement('textarea');
    preview.className = 'text_pole';
    preview.rows = 7;
    preview.readOnly = true;
    preview.value = plainText;

    wrap.append(title, hint, btnRow, preview);

    await callGenericPopup(wrap, POPUP_TYPE.TEXT, '', {
        okButton: '关闭',
        allowVerticalScrolling: true,
    });
}

function bindImmersiveMusicSettings({ saveSettings = saveExtensionSettings } = {}) {
    settings.immersiveMusicSkinMode = normalizeSkinMode(settings.immersiveMusicSkinMode);
    settings.immersiveMusicAmbientStyle = normalizeAmbientStyle(settings.immersiveMusicAmbientStyle);
    settings.immersiveMusicAmbientOpacity = clampAmbientOpacity(settings.immersiveMusicAmbientOpacity);
    settings.immersiveMusicAmbientSidePad = clampAmbientSidePad(settings.immersiveMusicAmbientSidePad);
    settings.immersiveMusicAmbientFx = normalizeAmbientFxMode(settings.immersiveMusicAmbientFx);
    settings.immersiveMusicAmbientRadioColor = normalizeAmbientRadioColor(settings.immersiveMusicAmbientRadioColor);
    settings.immersiveMusicAmbientDensity = normalizeAmbientDensity(settings.immersiveMusicAmbientDensity);
    settings.immersiveMusicImmersionLevel = normalizeImmersionLevel(settings.immersiveMusicImmersionLevel);
    settings.immersiveMusicLyricMode = normalizeLyricMode(settings.immersiveMusicLyricMode);
    settings.immersiveMusicLyricTransMode = normalizeLyricTransMode(settings.immersiveMusicLyricTransMode);
    settings.immersiveMusicStorySearchMode = normalizeStorySearchMode(settings.immersiveMusicStorySearchMode);
    settings.immersiveMusicVocalPreference = normalizeVocalPreference(settings.immersiveMusicVocalPreference);
    settings.immersiveMusicSubApiSource = normalizeSubApiSource(settings.immersiveMusicSubApiSource);
    settings.immersiveMusicSubApiTiming = normalizeSubApiTiming(settings.immersiveMusicSubApiTiming);
    // 自动迁移旧版尚未填任何自建地址的用户到「免部署内置搜歌」模式，真正开箱即用
    if (settings.immersiveMusicApiMode === 'netease' && !normalizeApiBaseUrl(settings.immersiveMusicApiBaseUrl)) {
        settings.immersiveMusicApiMode = 'builtin';
    }
    settings.immersiveMusicApiMode = normalizeApiMode(settings.immersiveMusicApiMode);
    settings.immersiveMusicQuality = normalizeQuality(settings.immersiveMusicQuality);

    const enabledEl = $('#bai_bai_toolkit_immersive_music_enabled');
    const qrToggleEl = $('#bai_bai_toolkit_immersive_music_qr_toggle');
    const bodyPanel = $('#bai_bai_toolkit_immersive_music_options');
    const skinEl = $('#bai_bai_toolkit_immersive_music_skin_mode');
    const focusBtn = $('#bai_bai_toolkit_immersive_music_focus_player');
    const ambientBox = $('#bai_bai_toolkit_immersive_music_ambient_box');
    const ambientDockEl = $('#bai_bai_toolkit_immersive_music_ambient_dock');
    const ambientStyleEl = $('#bai_bai_toolkit_immersive_music_ambient_style');
    const ambientFxEl = $('#bai_bai_toolkit_immersive_music_ambient_fx');
    const ambientRadioColorRow = $('#bai_bai_toolkit_immersive_music_ambient_radio_color_row');
    const ambientRadioColorEl = $('#bai_bai_toolkit_immersive_music_ambient_radio_color');
    const ambientDensityEl = $('#bai_bai_toolkit_immersive_music_ambient_density');
    const ambientPushRow = $('#bai_bai_toolkit_immersive_music_ambient_push_row');
    const ambientPushChatEl = $('#bai_bai_toolkit_immersive_music_ambient_push_chat');
    const ambientSidePadRow = $('#bai_bai_toolkit_immersive_music_ambient_side_pad_row');
    const ambientSidePadEl = $('#bai_bai_toolkit_immersive_music_ambient_side_pad');
    const ambientSidePadValEl = $('#bai_bai_toolkit_immersive_music_ambient_side_pad_val');
    const ambientOpacityRow = $('#bai_bai_toolkit_immersive_music_ambient_opacity_row');
    const ambientOpacityEl = $('#bai_bai_toolkit_immersive_music_ambient_opacity');
    const ambientOpacityValEl = $('#bai_bai_toolkit_immersive_music_ambient_opacity_val');
    const ambientAutoDimEl = $('#bai_bai_toolkit_immersive_music_ambient_autodim');
    const levelEl = $('#bai_bai_toolkit_immersive_music_immersion_level');
    const lyricModeEl = $('#bai_bai_toolkit_immersive_music_lyric_mode');
    const lyricTransModeEl = $('#bai_bai_toolkit_immersive_music_lyric_trans_mode');
    const injectPausedEl = $('#bai_bai_toolkit_immersive_music_inject_paused');
    const templateEl = $('#bai_bai_toolkit_immersive_music_prompt_template');
    const resetTemplateBtn = $('#bai_bai_toolkit_immersive_music_reset_template');
    const previewEl = $('#bai_bai_toolkit_immersive_music_prompt_preview');
    const apiModeEl = $('#bai_bai_toolkit_immersive_music_api_mode');
    const apiUrlRow = $('#bai_bai_toolkit_immersive_music_api_url_row');
    const apiUrlEl = $('#bai_bai_toolkit_immersive_music_api_url');
    const testApiBtn = $('#bai_bai_toolkit_immersive_music_test_api');
    const apiStatusEl = $('#bai_bai_toolkit_immersive_music_api_status');
    const neteaseOnlyBox = $('#bai_bai_toolkit_immersive_music_netease_box');
    const realIpEl = $('#bai_bai_toolkit_immersive_music_real_ip');
    const qualityEl = $('#bai_bai_toolkit_immersive_music_quality');
    const accountLabelEl = $('#bai_bai_toolkit_immersive_music_account_status');
    const qrLoginBtn = $('#bai_bai_toolkit_immersive_music_qr_login');
    const cookieLoginBtn = $('#bai_bai_toolkit_immersive_music_cookie_login');
    const logoutBtn = $('#bai_bai_toolkit_immersive_music_logout');
    const storyAutoEl = $('#bai_bai_toolkit_immersive_music_story_auto');
    const storyModeEl = $('#bai_bai_toolkit_immersive_music_story_mode');
    const vocalPrefEl = $('#bai_bai_toolkit_immersive_music_vocal_pref');
    const mainApiBox = $('#bai_bai_toolkit_immersive_music_main_api_box');
    const mainApiTemplateEl = $('#bai_bai_toolkit_immersive_music_main_api_template');
    const resetMainApiTemplateBtn = $('#bai_bai_toolkit_immersive_music_reset_main_api_template');
    const subApiBox = $('#bai_bai_toolkit_immersive_music_sub_api_box');
    const subApiTimingEl = $('#bai_bai_toolkit_immersive_music_sub_api_timing');
    const subApiSourceEl = $('#bai_bai_toolkit_immersive_music_sub_api_source');
    const subApiSharedRow = $('#bai_bai_toolkit_immersive_music_sub_api_shared_row');
    const subApiChannelEl = $('#bai_bai_toolkit_immersive_music_sub_api_channel');
    const subApiCustomBox = $('#bai_bai_toolkit_immersive_music_sub_api_custom_box');
    const subApiUrlEl = $('#bai_bai_toolkit_immersive_music_sub_api_url');
    const subApiKeyEl = $('#bai_bai_toolkit_immersive_music_sub_api_key');
    const subApiModelEl = $('#bai_bai_toolkit_immersive_music_sub_api_model');
    const subApiModelsListEl = $('#bai_bai_toolkit_immersive_music_sub_api_models_list');
    const fetchSubModelsBtn = $('#bai_bai_toolkit_immersive_music_fetch_sub_models');
    const testSubApiBtn = $('#bai_bai_toolkit_immersive_music_test_sub_api');
    const testSubPickBtn = $('#bai_bai_toolkit_immersive_music_sub_api_test_pick');
    const subApiStatusEl = $('#bai_bai_toolkit_immersive_music_sub_api_status');
    const subApiTemplateEl = $('#bai_bai_toolkit_immersive_music_sub_api_template');
    const resetSubApiTemplateBtn = $('#bai_bai_toolkit_immersive_music_reset_sub_api_template');
    const storyRulesEl = $('#bai_bai_toolkit_immersive_music_story_rules');
    const importPlaylistBtn = $('#bai_bai_toolkit_immersive_music_import_playlist');
    const exportPlaylistBtn = $('#bai_bai_toolkit_immersive_music_export_playlist');

    if (!enabledEl.length) {
        return;
    }

    const persist = () => {
        saveSettings?.();
    };

    const renderSharedChannelsSelect = () => {
        if (!subApiChannelEl.length) return;
        const channels = listSharedSubApiChannels();
        subApiChannelEl.empty();
        if (channels.length === 0) {
            const opt = document.createElement('option');
            opt.value = '';
            opt.textContent = '（暂未检测到柏宝砚/柏宝书共享渠道，可切至独立填写）';
            subApiChannelEl.append(opt);
            return;
        }
        for (const ch of channels) {
            const opt = document.createElement('option');
            opt.value = ch.id;
            opt.textContent = `${ch.name}${ch.model ? ` (${ch.model})` : ''}`;
            subApiChannelEl.append(opt);
        }
        const savedId = String(settings.immersiveMusicSubApiSharedChannelId || '');
        const matched = channels.some(ch => ch.id === savedId) ? savedId : channels[0].id;
        subApiChannelEl.val(matched);
        if (settings.immersiveMusicSubApiSharedChannelId !== matched) {
            settings.immersiveMusicSubApiSharedChannelId = matched;
            persist();
        }
    };

    const renderPanelDynamic = () => {
        const enabled = settings.immersiveMusicEnabled === true;
        const apiMode = normalizeApiMode(settings.immersiveMusicApiMode);
        const storyMode = normalizeStorySearchMode(settings.immersiveMusicStorySearchMode);
        const subSource = normalizeSubApiSource(settings.immersiveMusicSubApiSource);
        const state = getImmersiveMusicState();

        const skinMode = normalizeSkinMode(settings.immersiveMusicSkinMode);
        const ambDockMode = normalizeAmbientDockMode(settings.immersiveMusicAmbientDock);
        const ambFxMode = normalizeAmbientFxMode(settings.immersiveMusicAmbientFx);
        const ambRadioColor = normalizeAmbientRadioColor(settings.immersiveMusicAmbientRadioColor);
        const ambIsDocked = ambDockMode !== 'float';
        const ambOpacityPct = Math.round(clampAmbientOpacity(settings.immersiveMusicAmbientOpacity) * 100);
        const ambSidePadPx = clampAmbientSidePad(settings.immersiveMusicAmbientSidePad);

        enabledEl.prop('checked', enabled);
        if (qrToggleEl.length) {
            qrToggleEl.prop('checked', settings.immersiveMusicQrQuickToggle !== false);
        }
        bodyPanel.toggle(enabled);
        ambientBox.toggle(skinMode === 'ambient');
        ambientRadioColorRow.toggle(ambFxMode === 'radio' || ambFxMode === 'auto');
        ambientPushRow.toggle(ambIsDocked);
        ambientSidePadRow.toggle(ambIsDocked);
        ambientOpacityRow.toggle(!ambIsDocked);
        apiUrlRow.toggle(apiMode === 'netease' || apiMode === 'meting');
        neteaseOnlyBox.toggle(apiMode === 'netease');
        mainApiBox.toggle(storyMode === 'main_api');
        subApiBox.toggle(storyMode === 'sub_api');
        subApiSharedRow.toggle(subSource === 'shared');
        subApiCustomBox.toggle(subSource === 'custom');

        if (skinEl.length) {
            skinEl.val(skinMode);
        }
        if (ambientDockEl.length) {
            ambientDockEl.val(ambDockMode);
        }
        if (ambientStyleEl.length) {
            ambientStyleEl.val(normalizeAmbientStyle(settings.immersiveMusicAmbientStyle));
        }
        if (ambientFxEl.length) {
            ambientFxEl.val(ambFxMode);
        }
        if (ambientRadioColorEl.length) {
            ambientRadioColorEl.val(ambRadioColor);
        }
        if (ambientDensityEl.length) {
            ambientDensityEl.val(normalizeAmbientDensity(settings.immersiveMusicAmbientDensity));
        }
        if (ambientPushChatEl.length) {
            ambientPushChatEl.prop('checked', settings.immersiveMusicAmbientPushChat !== false);
        }
        if (ambientSidePadEl.length) {
            ambientSidePadEl.val(String(ambSidePadPx));
        }
        if (ambientSidePadValEl.length) {
            ambientSidePadValEl.text(`${ambSidePadPx}px`);
        }
        if (ambientOpacityEl.length) {
            ambientOpacityEl.val(String(ambOpacityPct));
        }
        if (ambientOpacityValEl.length) {
            ambientOpacityValEl.text(`${ambOpacityPct}%`);
        }
        if (ambientAutoDimEl.length) {
            ambientAutoDimEl.prop('checked', settings.immersiveMusicAmbientAutoDim !== false);
        }
        if (levelEl.length) {
            levelEl.val(normalizeImmersionLevel(settings.immersiveMusicImmersionLevel));
        }
        if (lyricModeEl.length) {
            lyricModeEl.val(normalizeLyricMode(settings.immersiveMusicLyricMode));
        }
        if (lyricTransModeEl.length) {
            lyricTransModeEl.val(normalizeLyricTransMode(settings.immersiveMusicLyricTransMode));
        }
        if (storyModeEl.length) {
            storyModeEl.val(storyMode);
        }
        if (vocalPrefEl.length) {
            vocalPrefEl.val(normalizeVocalPreference(settings.immersiveMusicVocalPreference));
        }
        if (subApiTimingEl.length) {
            subApiTimingEl.val(normalizeSubApiTiming(settings.immersiveMusicSubApiTiming));
        }
        if (subApiSourceEl.length) {
            subApiSourceEl.val(subSource);
        }
        if (storyMode === 'sub_api' && subSource === 'shared') {
            renderSharedChannelsSelect();
        }

        if (accountLabelEl.length) {
            if (settings.immersiveMusicNeteaseCookie) {
                const nick = settings.immersiveMusicNeteaseNickname || '已配置 Cookie';
                const vip = Number(settings.immersiveMusicNeteaseVipType || 0) > 0 ? ' · VIP' : '';
                accountLabelEl.text(`账号状态：${nick}${vip}`);
                logoutBtn.show();
            } else {
                accountLabelEl.text('账号状态：未登录（登录后可听 VIP 曲目并读取个人歌单）');
                logoutBtn.hide();
            }
        }

        if (previewEl.length) {
            previewEl.text(
                state.lastInjectedPrompt
                    ? state.lastInjectedPrompt
                    : '当前未注入任何提示词（零残留）',
            );
        }
    };

    const imState = getImmersiveMusicState();
    if (!imState.sharedChannelListenerBound && typeof window !== 'undefined') {
        imState.sharedChannelListenerBound = true;
        window.addEventListener(SHARED_CHANNELS_EVENT, () => {
            getImmersiveMusicState().refreshPanelUi?.();
        });
    }

    enabledEl
        .prop('checked', settings.immersiveMusicEnabled === true)
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicEnabled = Boolean($(this).prop('checked'));
            persist();
            applyImmersiveMusic();
            renderPanelDynamic();
        });

    qrToggleEl
        .prop('checked', settings.immersiveMusicQrQuickToggle !== false)
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicQrQuickToggle = Boolean($(this).prop('checked'));
            persist();
            syncImmersiveMusicQrQuickToggle();
        });

    skinEl
        .val(normalizeSkinMode(settings.immersiveMusicSkinMode))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicSkinMode = normalizeSkinMode($(this).val());
            persist();
            renderPanelDynamic();
            getImmersiveMusicState().player?.setSkinMode(settings.immersiveMusicSkinMode);
        });

    ambientDockEl
        .val(normalizeAmbientDockMode(settings.immersiveMusicAmbientDock))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicAmbientDock = normalizeAmbientDockMode($(this).val());
            persist();
            renderPanelDynamic();
            getImmersiveMusicState().player?.render();
        });

    ambientStyleEl
        .val(normalizeAmbientStyle(settings.immersiveMusicAmbientStyle))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicAmbientStyle = normalizeAmbientStyle($(this).val());
            persist();
            getImmersiveMusicState().player?.render();
        });

    ambientFxEl
        .val(normalizeAmbientFxMode(settings.immersiveMusicAmbientFx))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicAmbientFx = normalizeAmbientFxMode($(this).val());
            persist();
            renderPanelDynamic();
            getImmersiveMusicState().player?.render();
        });

    ambientRadioColorEl
        .val(normalizeAmbientRadioColor(settings.immersiveMusicAmbientRadioColor))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicAmbientRadioColor = normalizeAmbientRadioColor($(this).val());
            persist();
            getImmersiveMusicState().player?.render();
        });

    ambientDensityEl
        .val(normalizeAmbientDensity(settings.immersiveMusicAmbientDensity))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicAmbientDensity = normalizeAmbientDensity($(this).val());
            persist();
            getImmersiveMusicState().player?.render();
        });

    ambientPushChatEl
        .prop('checked', settings.immersiveMusicAmbientPushChat !== false)
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicAmbientPushChat = Boolean($(this).prop('checked'));
            persist();
            getImmersiveMusicState().player?.refreshAmbientVisuals?.();
        });

    ambientSidePadEl
        .val(String(clampAmbientSidePad(settings.immersiveMusicAmbientSidePad)))
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            const nextPad = clampAmbientSidePad($(this).val());
            settings.immersiveMusicAmbientSidePad = nextPad;
            ambientSidePadValEl.text(`${nextPad}px`);
            persist();
            getImmersiveMusicState().player?.refreshAmbientVisuals?.();
        });

    ambientOpacityEl
        .val(String(Math.round(clampAmbientOpacity(settings.immersiveMusicAmbientOpacity) * 100)))
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            const nextOpacity = clampAmbientOpacity(Number($(this).val()) / 100);
            settings.immersiveMusicAmbientOpacity = nextOpacity;
            ambientOpacityValEl.text(`${Math.round(nextOpacity * 100)}%`);
            persist();
            getImmersiveMusicState().player?.refreshAmbientVisuals?.();
        });

    ambientAutoDimEl
        .prop('checked', settings.immersiveMusicAmbientAutoDim !== false)
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicAmbientAutoDim = Boolean($(this).prop('checked'));
            persist();
            getImmersiveMusicState().player?.refreshAmbientVisuals?.();
        });

    focusBtn
        .off('click.baiBaiToolkitImmersiveMusic')
        .on('click.baiBaiToolkitImmersiveMusic', function () {
            if (settings.immersiveMusicEnabled !== true) return;
            const player = ensurePlayerInstance();
            player.mount();
            player.openDrawerTab('search');
        });

    levelEl
        .val(normalizeImmersionLevel(settings.immersiveMusicImmersionLevel))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicImmersionLevel = normalizeImmersionLevel($(this).val());
            persist();
            getImmersiveMusicState().player?.render();
            syncImmersiveMusicPrompt();
        });

    lyricModeEl
        .val(normalizeLyricMode(settings.immersiveMusicLyricMode))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicLyricMode = normalizeLyricMode($(this).val());
            persist();
            syncImmersiveMusicPrompt();
        });

    lyricTransModeEl
        .val(normalizeLyricTransMode(settings.immersiveMusicLyricTransMode))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicLyricTransMode = normalizeLyricTransMode($(this).val());
            persist();
            getImmersiveMusicState().player?.render();
            syncImmersiveMusicPrompt();
        });

    injectPausedEl
        .prop('checked', settings.immersiveMusicInjectWhenPaused === true)
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicInjectWhenPaused = Boolean($(this).prop('checked'));
            persist();
            syncImmersiveMusicPrompt();
        });

    templateEl
        .val(String(settings.immersiveMusicPromptTemplate || DEFAULT_IMMERSIVE_MUSIC_PROMPT_TEMPLATE))
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicPromptTemplate = String($(this).val() || '');
            persist();
            syncImmersiveMusicPrompt();
        });

    resetTemplateBtn
        .off('click.baiBaiToolkitImmersiveMusic')
        .on('click.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicPromptTemplate = DEFAULT_IMMERSIVE_MUSIC_PROMPT_TEMPLATE;
            templateEl.val(DEFAULT_IMMERSIVE_MUSIC_PROMPT_TEMPLATE);
            persist();
            syncImmersiveMusicPrompt();
        });

    apiModeEl
        .val(normalizeApiMode(settings.immersiveMusicApiMode))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicApiMode = normalizeApiMode($(this).val());
            persist();
            renderPanelDynamic();
        });

    apiUrlEl
        .val(String(settings.immersiveMusicApiBaseUrl || ''))
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicApiBaseUrl = normalizeApiBaseUrl($(this).val());
            persist();
        });

    testApiBtn
        .off('click.baiBaiToolkitImmersiveMusic')
        .on('click.baiBaiToolkitImmersiveMusic', async function () {
            apiStatusEl.text('正在测试连通性...').css('color', '');
            try {
                const res = await testApiConnection({
                    mode: settings.immersiveMusicApiMode,
                    baseUrl: settings.immersiveMusicApiBaseUrl,
                    cookie: settings.immersiveMusicNeteaseCookie,
                    realIpEnabled: settings.immersiveMusicRealIpEnabled !== false,
                });
                apiStatusEl
                    .text(res.message)
                    .css('color', res.ok ? 'var(--SmartThemeQuoteColor, #7bd88f)' : '#ff7675');
                if (res.account?.loggedIn) {
                    settings.immersiveMusicNeteaseUserId = res.account.userId;
                    settings.immersiveMusicNeteaseNickname = res.account.nickname;
                    settings.immersiveMusicNeteaseVipType = res.account.vipType;
                    persist();
                    renderPanelDynamic();
                }
            } catch (error) {
                apiStatusEl
                    .text(`连接失败：${error?.message || '请检查地址或跨域配置'}`)
                    .css('color', '#ff7675');
            }
        });

    realIpEl
        .prop('checked', settings.immersiveMusicRealIpEnabled !== false)
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicRealIpEnabled = Boolean($(this).prop('checked'));
            persist();
        });

    qualityEl
        .val(normalizeQuality(settings.immersiveMusicQuality))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicQuality = normalizeQuality($(this).val());
            persist();
        });

    const onAccountChanged = () => {
        getImmersiveMusicState().player?.resetAccountCache();
        renderPanelDynamic();
    };

    qrLoginBtn
        .off('click.baiBaiToolkitImmersiveMusic')
        .on('click.baiBaiToolkitImmersiveMusic', () => {
            void openNeteaseQrLoginPopup(onAccountChanged);
        });

    cookieLoginBtn
        .off('click.baiBaiToolkitImmersiveMusic')
        .on('click.baiBaiToolkitImmersiveMusic', () => {
            void openNeteaseCookieLoginPopup(onAccountChanged);
        });

    logoutBtn
        .off('click.baiBaiToolkitImmersiveMusic')
        .on('click.baiBaiToolkitImmersiveMusic', () => {
            settings.immersiveMusicNeteaseCookie = '';
            settings.immersiveMusicNeteaseUserId = '';
            settings.immersiveMusicNeteaseNickname = '';
            settings.immersiveMusicNeteaseVipType = 0;
            persist();
            onAccountChanged();
            globalThis.toastr?.info('已退出网易云账号登录', '声临其境');
        });

    storyAutoEl
        .prop('checked', settings.immersiveMusicStoryAutoSwitch === true)
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicStoryAutoSwitch = Boolean($(this).prop('checked'));
            persist();
            syncImmersiveMusicPrompt();
        });

    storyModeEl
        .val(normalizeStorySearchMode(settings.immersiveMusicStorySearchMode))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicStorySearchMode = normalizeStorySearchMode($(this).val());
            persist();
            renderPanelDynamic();
            syncImmersiveMusicPrompt();
        });

    vocalPrefEl
        .val(normalizeVocalPreference(settings.immersiveMusicVocalPreference))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicVocalPreference = normalizeVocalPreference($(this).val());
            persist();
            syncImmersiveMusicPrompt();
        });

    mainApiTemplateEl
        .val(String(settings.immersiveMusicMainApiPromptTemplate || DEFAULT_MAIN_API_BGM_PROMPT_TEMPLATE))
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicMainApiPromptTemplate = String($(this).val() || '');
            persist();
            syncImmersiveMusicPrompt();
        });

    resetMainApiTemplateBtn
        .off('click.baiBaiToolkitImmersiveMusic')
        .on('click.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicMainApiPromptTemplate = DEFAULT_MAIN_API_BGM_PROMPT_TEMPLATE;
            mainApiTemplateEl.val(DEFAULT_MAIN_API_BGM_PROMPT_TEMPLATE);
            persist();
            syncImmersiveMusicPrompt();
        });

    subApiTimingEl
        .val(normalizeSubApiTiming(settings.immersiveMusicSubApiTiming))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicSubApiTiming = normalizeSubApiTiming($(this).val());
            persist();
        });

    subApiSourceEl
        .val(normalizeSubApiSource(settings.immersiveMusicSubApiSource))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicSubApiSource = normalizeSubApiSource($(this).val());
            persist();
            renderPanelDynamic();
        });

    subApiTemplateEl
        .val(String(settings.immersiveMusicSubApiPromptTemplate || DEFAULT_SUB_API_BGM_PROMPT_TEMPLATE))
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicSubApiPromptTemplate = String($(this).val() || '');
            persist();
        });

    resetSubApiTemplateBtn
        .off('click.baiBaiToolkitImmersiveMusic')
        .on('click.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicSubApiPromptTemplate = DEFAULT_SUB_API_BGM_PROMPT_TEMPLATE;
            subApiTemplateEl.val(DEFAULT_SUB_API_BGM_PROMPT_TEMPLATE);
            persist();
        });

    subApiChannelEl
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicSubApiSharedChannelId = String($(this).val() || '');
            persist();
        });

    subApiUrlEl
        .val(String(settings.immersiveMusicSubApiUrl || ''))
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicSubApiUrl = String($(this).val() || '').trim();
            persist();
        });

    subApiKeyEl
        .val(String(settings.immersiveMusicSubApiKey || ''))
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicSubApiKey = String($(this).val() || '').trim();
            persist();
        });

    subApiModelEl
        .val(String(settings.immersiveMusicSubApiModel || ''))
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicSubApiModel = String($(this).val() || '').trim();
            persist();
        });

    fetchSubModelsBtn
        .off('click.baiBaiToolkitImmersiveMusic')
        .on('click.baiBaiToolkitImmersiveMusic', async function () {
            subApiStatusEl.text('正在拉取副 API 模型列表...').css('color', '');
            try {
                const models = await fetchSubApiModels({
                    url: settings.immersiveMusicSubApiUrl,
                    apiKey: settings.immersiveMusicSubApiKey,
                    timeoutSec: settings.immersiveMusicSubApiTimeoutSec || 15,
                });
                subApiModelsListEl.empty();
                for (const m of models) {
                    const opt = document.createElement('option');
                    opt.value = m;
                    subApiModelsListEl.append(opt);
                }
                if (models.length > 0 && !settings.immersiveMusicSubApiModel) {
                    settings.immersiveMusicSubApiModel = models[0];
                    subApiModelEl.val(models[0]);
                    persist();
                }
                const normalized = normalizeSubApiBaseUrl(settings.immersiveMusicSubApiUrl);
                if (normalized && settings.immersiveMusicSubApiUrl !== normalized) {
                    settings.immersiveMusicSubApiUrl = normalized;
                    subApiUrlEl.val(normalized);
                    persist();
                }
                subApiStatusEl
                    .text(models.length > 0 ? `已拉取 ${models.length} 个模型，可在模型框中点选或搜索。` : '接口已连通，但未返回模型列表，可手动输入模型名。')
                    .css('color', 'var(--SmartThemeQuoteColor, #7bd88f)');
            } catch (error) {
                subApiStatusEl
                    .text(`拉取失败：${error?.message || '请检查地址与 Key'}`)
                    .css('color', '#ff7675');
            }
        });

    testSubApiBtn
        .off('click.baiBaiToolkitImmersiveMusic')
        .on('click.baiBaiToolkitImmersiveMusic', async function () {
            subApiStatusEl.text('正在测试选歌副 API 连通性...').css('color', '');
            const res = await testSubApiConnection({
                source: normalizeSubApiSource(settings.immersiveMusicSubApiSource),
                sharedChannelId: settings.immersiveMusicSubApiSharedChannelId,
                url: settings.immersiveMusicSubApiUrl,
                apiKey: settings.immersiveMusicSubApiKey,
                model: settings.immersiveMusicSubApiModel,
                timeoutSec: settings.immersiveMusicSubApiTimeoutSec || 15,
            });
            subApiStatusEl
                .text(res.message)
                .css('color', res.ok ? 'var(--SmartThemeQuoteColor, #7bd88f)' : '#ff7675');
        });

    testSubPickBtn
        .off('click.baiBaiToolkitImmersiveMusic')
        .on('click.baiBaiToolkitImmersiveMusic', async function () {
            if (settings.immersiveMusicEnabled !== true) {
                subApiStatusEl.text('请先打开声临其境总开关。').css('color', '#ff7675');
                return;
            }
            subApiStatusEl.text('正在读取当前剧情由副 API 思考选歌...').css('color', '');
            try {
                const decision = await requestSubApiSongDecision();
                if (decision.action === 'keep' && decision.candidates.length === 0) {
                    subApiStatusEl
                        .text(`副 API 判断当前正在播放的曲目依然契合${decision.scene ? `（${decision.scene}）` : ''}，无需切歌。`)
                        .css('color', 'var(--SmartThemeQuoteColor, #7bd88f)');
                    return;
                }
                if (decision.candidates.length === 0) {
                    subApiStatusEl.text('当前聊天暂无足够剧情上下文可供选歌。').css('color', '#ff7675');
                    return;
                }
                const player = ensurePlayerInstance();
                const primary = decision.candidates[0];
                const matched = await player.playStoryRecommendation({
                    title: primary.title,
                    artist: primary.artist,
                    query: primary.query,
                    moodLabel: decision.scene || `AI 选歌《${primary.title}》`,
                    candidates: decision.candidates,
                }, { autoPlay: true, awaitLyricsMs: 2400 });
                syncImmersiveMusicPrompt();
                if (matched) {
                    subApiStatusEl
                        .text(`选歌并开播成功：《${matched.title}》 - ${matched.artist}${decision.scene ? `（${decision.scene}）` : ''}`)
                        .css('color', 'var(--SmartThemeQuoteColor, #7bd88f)');
                } else {
                    subApiStatusEl
                        .text(`副 API 推荐了《${primary.title}》，但音源检索未命中可播曲目。`)
                        .css('color', '#ff7675');
                }
            } catch (error) {
                subApiStatusEl
                    .text(`试选失败：${error?.message || '请检查副 API 配置'}`)
                    .css('color', '#ff7675');
            }
        });

    storyRulesEl
        .val(String(settings.immersiveMusicStoryMoodRules || ''))
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicStoryMoodRules = String($(this).val() || '');
            persist();
        });

    importPlaylistBtn
        .off('click.baiBaiToolkitImmersiveMusic')
        .on('click.baiBaiToolkitImmersiveMusic', () => {
            void openPlaylistImportPopup();
        });

    exportPlaylistBtn
        .off('click.baiBaiToolkitImmersiveMusic')
        .on('click.baiBaiToolkitImmersiveMusic', () => {
            void openPlaylistExportPopup();
        });

    getImmersiveMusicState().refreshPanelUi = renderPanelDynamic;
    renderPanelDynamic();
}

export {
    applyImmersiveMusic,
    bindImmersiveMusicSettings,
    clearImmersiveMusicPrompt,
    syncImmersiveMusicPrompt,
};
