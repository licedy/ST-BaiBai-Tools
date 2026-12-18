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
    IMMERSIVE_MUSIC_PROMPT_KEY,
    buildImmersiveMusicPrompt,
    exportPlaylistToJson,
    exportPlaylistToPlainText,
    extractStoryMusicQuery,
    mergeTracksDedupe,
    normalizeApiBaseUrl,
    normalizeApiMode,
    normalizeImmersionLevel,
    normalizeNeteaseCookie,
    normalizeQuality,
    normalizeSkinMode,
    parseImportedPlaylistPayload,
} from './immersiveMusicCore.js';
import { createImmersiveMusicPlayer } from './immersiveMusicPlayer.js';
import { extensionState, saveExtensionSettings, settings } from './state.js';

const IMMERSIVE_MUSIC_STATE_KEY = '__baiBaiToolkitImmersiveMusic';
const STORY_AUTO_SWITCH_COOLDOWN_MS = 90_000;

function getImmersiveMusicState() {
    return extensionState[IMMERSIVE_MUSIC_STATE_KEY] ??= {
        player: null,
        eventHandlers: [],
        lastAutoStoryMood: '',
        lastAutoStoryAt: 0,
        lastInjectedPrompt: '',
        refreshPanelUi: null,
    };
}

function getLatestStoryText() {
    const context = getContext();
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    const snippets = [];
    for (let i = chat.length - 1; i >= 0 && snippets.length < 2; i -= 1) {
        const msg = chat[i];
        if (!msg || msg.is_system) continue;
        const text = String(msg.mes || '').trim();
        if (text) {
            snippets.push(text);
        }
    }
    return snippets.reverse().join('\n');
}

function getStorySearchRecommendation() {
    const text = getLatestStoryText();
    return extractStoryMusicQuery(text, settings.immersiveMusicStoryMoodRules || '');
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

    const now = Date.now();
    if (now - Number(state.lastAutoStoryAt || 0) < STORY_AUTO_SWITCH_COOLDOWN_MS) {
        return;
    }

    const rec = getStorySearchRecommendation();
    if (!rec.matchedKeywords.length || rec.moodLabel === state.lastAutoStoryMood) {
        return;
    }

    state.lastAutoStoryMood = rec.moodLabel;
    state.lastAutoStoryAt = now;
    void state.player.runSearch(rec.query, { autoPlayFirst: true, moodLabel: rec.moodLabel });
    globalThis.toastr?.info(
        `剧情氛围切换为「${rec.moodLabel}」，已自动搜歌切曲。`,
        '声临其境',
        { timeOut: 2600 },
    );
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

    // 发送请求前二次同步（或强制清零），杜绝任何残余提示词进入上下文
    const preGenSync = () => {
        syncImmersiveMusicPrompt();
    };
    add(event_types.GENERATION_STARTED, preGenSync, true);
    add(event_types.GENERATION_AFTER_COMMANDS, preGenSync, true);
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

function ensurePlayerInstance() {
    const state = getImmersiveMusicState();
    if (!state.player) {
        state.player = createImmersiveMusicPlayer({
            getSettings: () => settings,
            saveSettings: saveExtensionSettings,
            onStateChange: () => {
                syncImmersiveMusicPrompt();
            },
            onRequestStorySearch: () => getStorySearchRecommendation(),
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

/**
 * 启停总入口：
 * - 开启：挂载悬浮播放器、安装事件监听、按当前设置同步提示词；
 * - 关闭：彻底停止播放、销毁播放器 DOM/样式、卸载事件监听、清空提示词槽，零残留。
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
        clearImmersiveMusicPrompt();
    }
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
    settings.immersiveMusicImmersionLevel = normalizeImmersionLevel(settings.immersiveMusicImmersionLevel);
    // 自动迁移旧版尚未填任何自建地址的用户到「免部署内置搜歌」模式，真正开箱即用
    if (settings.immersiveMusicApiMode === 'netease' && !normalizeApiBaseUrl(settings.immersiveMusicApiBaseUrl)) {
        settings.immersiveMusicApiMode = 'builtin';
    }
    settings.immersiveMusicApiMode = normalizeApiMode(settings.immersiveMusicApiMode);
    settings.immersiveMusicQuality = normalizeQuality(settings.immersiveMusicQuality);

    const enabledEl = $('#bai_bai_toolkit_immersive_music_enabled');
    const bodyPanel = $('#bai_bai_toolkit_immersive_music_options');
    const skinEl = $('#bai_bai_toolkit_immersive_music_skin_mode');
    const focusBtn = $('#bai_bai_toolkit_immersive_music_focus_player');
    const levelEl = $('#bai_bai_toolkit_immersive_music_immersion_level');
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
    const storyRulesEl = $('#bai_bai_toolkit_immersive_music_story_rules');
    const importPlaylistBtn = $('#bai_bai_toolkit_immersive_music_import_playlist');
    const exportPlaylistBtn = $('#bai_bai_toolkit_immersive_music_export_playlist');

    if (!enabledEl.length) {
        return;
    }

    const persist = () => {
        saveSettings?.();
    };

    const renderPanelDynamic = () => {
        const enabled = settings.immersiveMusicEnabled === true;
        const apiMode = normalizeApiMode(settings.immersiveMusicApiMode);
        const state = getImmersiveMusicState();

        bodyPanel.toggle(enabled);
        apiUrlRow.toggle(apiMode === 'netease' || apiMode === 'meting');
        neteaseOnlyBox.toggle(apiMode === 'netease');

        if (skinEl.length) {
            skinEl.val(normalizeSkinMode(settings.immersiveMusicSkinMode));
        }
        if (levelEl.length) {
            levelEl.val(normalizeImmersionLevel(settings.immersiveMusicImmersionLevel));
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

    enabledEl
        .prop('checked', settings.immersiveMusicEnabled === true)
        .off('input.baiBaiToolkitImmersiveMusic')
        .on('input.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicEnabled = Boolean($(this).prop('checked'));
            persist();
            applyImmersiveMusic();
            renderPanelDynamic();
        });

    skinEl
        .val(normalizeSkinMode(settings.immersiveMusicSkinMode))
        .off('change.baiBaiToolkitImmersiveMusic')
        .on('change.baiBaiToolkitImmersiveMusic', function () {
            settings.immersiveMusicSkinMode = normalizeSkinMode($(this).val());
            persist();
            getImmersiveMusicState().player?.setSkinMode(settings.immersiveMusicSkinMode);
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
