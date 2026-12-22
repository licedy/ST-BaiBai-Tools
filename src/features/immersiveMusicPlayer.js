// 声临其境（沉浸听歌）— 5 形态悬浮播放器、音频引擎与歌词/搜歌/歌单抽屉
// 形态：
// 1. pill    （迷你胶囊）：旋转小封面 + 歌名/当前句滚动 + 极简控键
// 2. vinyl   （灵动唱片）：黑胶唱片圆盘 + SVG 进度环，轻点展开/控播，手机看文零遮挡
// 3. lyrics  （悬浮歌词）：网易云风双行同步歌词条，悬停/轻点显出极简控制条
// 4. ambient （情景微条）：22px 极窄单行（支持实色满宽贴顶融顶栏 & 自由悬浮双态 + 100% 跟随酒馆当前美化配色 + 4 款排版子风格 + 条下 36px 渐隐微特效）
// 5. full    （完整面板）：封面、进度条、音量、循环模式、可点击跳转滚动歌词、融入档位快切、搜歌/剧情找歌/网易云歌单/我的歌单抽屉
//
// 关闭总开关时调用 destroy()：立刻停播释放音频、停止动画帧并移除全部 DOM/样式/事件监听，做到零残余。
import {
    IMMERSIVE_MUSIC_AMBIENT_DOCK_META,
    IMMERSIVE_MUSIC_AMBIENT_FX_META,
    IMMERSIVE_MUSIC_AMBIENT_RADIO_COLOR_META,
    IMMERSIVE_MUSIC_AMBIENT_STYLE_META,
    IMMERSIVE_MUSIC_LEVEL_META,
    IMMERSIVE_MUSIC_LYRIC_TRANS_META,
    clampAmbientDrawerHeight,
    clampAmbientOpacity,
    clampAmbientSidePad,
    clampLyricBoxHeight,
    clampVolume,
    findActiveLyricIndex,
    formatDurationSeconds,
    formatFullLyricsCopyText,
    formatLyricEntryCopyText,
    formatLyricLineForDisplay,
    formatTrackCopyText,
    getLyricSnippetForPrompt,
    isLikelyInstrumentalTrack,
    isMetadataLyricLine,
    mergeTracksDedupe,
    normalizeAmbientDensity,
    normalizeAmbientDockMode,
    normalizeAmbientDrawerTab,
    normalizeAmbientFxMode,
    normalizeAmbientRadioColor,
    normalizeAmbientStyle,
    normalizeImmersionLevel,
    normalizeLyricMode,
    normalizeLyricTransMode,
    normalizePlayMode,
    normalizeSkinMode,
    normalizeTrack,
    normalizeVocalPreference,
    parseLrcLyrics,
    rankStorySearchResults,
    resolveAmbientEffect,
} from './immersiveMusicCore.js';
import {
    fetchNeteaseUserPlaylists,
    fetchOnlinePlaylistTracks,
    fetchOnlineSongLyric,
    resolveFallbackSongUrl,
    resolveOnlineSongCandidates,
    searchOnlineSongs,
} from './immersiveMusicApi.js';
import {
    deleteLocalAudioFile,
    getLocalAudioBlobUrl,
    revokeAllLocalAudioUrls,
    saveLocalAudioFile,
} from './immersiveMusicStore.js';

const PLAYER_STYLE_ID = 'bai_bai_toolkit_immersive_music_style';
const PLAYER_DOCK_PUSH_STYLE_ID = 'bai_bai_toolkit_immersive_music_dock_push_style';
const PLAYER_ROOT_ID = 'bai_bai_toolkit_immersive_music_root';
const AMBIENT_DOCK_BAR_HEIGHT = 22;

const DEFAULT_COVER_SVG = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">'
    + '<defs><radialGradient id="g" cx="50%" cy="50%" r="55%">'
    + '<stop offset="0%" stop-color="#3a3d52"/><stop offset="55%" stop-color="#1e202c"/><stop offset="100%" stop-color="#12131a"/>'
    + '</radialGradient></defs>'
    + '<rect width="120" height="120" fill="url(#g)"/>'
    + '<circle cx="60" cy="60" r="42" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="1.5"/>'
    + '<circle cx="60" cy="60" r="28" fill="none" stroke="rgba(255,255,255,0.1)" stroke-width="1"/>'
    + '<circle cx="60" cy="60" r="14" fill="#d97757" opacity="0.9"/>'
    + '<circle cx="60" cy="60" r="4" fill="#12131a"/>'
    + '</svg>',
)}`;

function injectPlayerStyles() {
    if (typeof document === 'undefined' || document.getElementById(PLAYER_STYLE_ID)) {
        return;
    }
    const style = document.createElement('style');
    style.id = PLAYER_STYLE_ID;
    style.textContent = `
#${PLAYER_ROOT_ID} {
    position: fixed;
    z-index: 9000;
    font-family: inherit;
    color: var(--SmartThemeBodyColor, #f1f1f5);
    user-select: none;
    -webkit-user-select: none;
    box-sizing: border-box;
    pointer-events: auto;
}
#${PLAYER_ROOT_ID}.is-amb-docked {
    top: 0 !important;
    left: 0 !important;
    right: 0 !important;
    width: 100% !important;
    z-index: 9010;
}
#${PLAYER_ROOT_ID} * {
    box-sizing: border-box;
}
#${PLAYER_ROOT_ID} .bbt-im-spin {
    animation: bbtImSpin 14s linear infinite;
    animation-play-state: paused;
}
#${PLAYER_ROOT_ID}.is-playing .bbt-im-spin {
    animation-play-state: running;
}
@keyframes bbtImSpin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
}

/* 公共毛玻璃壳 */
#${PLAYER_ROOT_ID} .bbt-im-surface {
    background: var(--SmartThemeBlurTintColor, rgba(22, 23, 32, 0.84));
    backdrop-filter: blur(18px) saturate(145%);
    -webkit-backdrop-filter: blur(18px) saturate(145%);
    border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.16));
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.34);
}
#${PLAYER_ROOT_ID} .bbt-im-icon-btn {
    appearance: none;
    border: 0;
    background: transparent;
    color: inherit;
    width: 28px;
    height: 28px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
    opacity: 0.86;
    transition: background-color 0.15s ease, opacity 0.15s ease, transform 0.12s ease;
    flex-shrink: 0;
}
#${PLAYER_ROOT_ID} .bbt-im-icon-btn:hover {
    background: rgba(255, 255, 255, 0.12);
    opacity: 1;
}
#${PLAYER_ROOT_ID} .bbt-im-icon-btn:active {
    transform: scale(0.92);
}
#${PLAYER_ROOT_ID} .bbt-im-icon-btn.is-accent {
    background: var(--SmartThemeQuoteColor, #d97757);
    color: #fff;
    opacity: 1;
}
#${PLAYER_ROOT_ID} .is-copied {
    color: #38d9a9 !important;
    border-color: rgba(56, 217, 169, 0.55) !important;
    opacity: 1 !important;
}

/* 1. 迷你胶囊态 */
#${PLAYER_ROOT_ID} .bbt-im-pill {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 8px 5px 6px;
    border-radius: 999px;
    max-width: min(320px, calc(100vw - 24px));
    min-width: 196px;
}
#${PLAYER_ROOT_ID} .bbt-im-pill-drag {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1;
    cursor: grab;
    touch-action: none;
}
#${PLAYER_ROOT_ID} .bbt-im-pill-drag:active {
    cursor: grabbing;
}
#${PLAYER_ROOT_ID} .bbt-im-pill-cover {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    object-fit: cover;
    border: 2px solid rgba(255, 255, 255, 0.22);
    flex-shrink: 0;
}
#${PLAYER_ROOT_ID} .bbt-im-pill-meta {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
    gap: 1px;
}
#${PLAYER_ROOT_ID} .bbt-im-pill-title {
    font-size: 12.5px;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: 1.25;
}
#${PLAYER_ROOT_ID} .bbt-im-pill-sub {
    font-size: 11px;
    opacity: 0.74;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: 1.25;
}
#${PLAYER_ROOT_ID} .bbt-im-pill-acts {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
}

/* 2. 灵动黑胶唱片态 */
#${PLAYER_ROOT_ID} .bbt-im-vinyl-wrap {
    position: relative;
    width: 58px;
    height: 58px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: grab;
    touch-action: none;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
    background: radial-gradient(circle at center, #252630 0%, #14151c 70%, #0b0c10 100%);
    border: 1.5px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.22));
}
#${PLAYER_ROOT_ID} .bbt-im-vinyl-wrap:active {
    cursor: grabbing;
}
#${PLAYER_ROOT_ID} .bbt-im-vinyl-ring {
    position: absolute;
    inset: -2px;
    width: calc(100% + 4px);
    height: calc(100% + 4px);
    transform: rotate(-90deg);
    pointer-events: none;
}
#${PLAYER_ROOT_ID} .bbt-im-vinyl-cover {
    width: 38px;
    height: 38px;
    border-radius: 50%;
    object-fit: cover;
    border: 2px solid rgba(255, 255, 255, 0.2);
}
#${PLAYER_ROOT_ID} .bbt-im-vinyl-badge {
    position: absolute;
    right: -2px;
    bottom: -2px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--SmartThemeQuoteColor, #d97757);
    color: #fff;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 9px;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
    pointer-events: none;
}

/* 3. 悬浮同步歌词态 */
#${PLAYER_ROOT_ID} .bbt-im-lyrics-bar {
    width: min(440px, calc(100vw - 24px));
    padding: 8px 14px;
    border-radius: 14px;
    text-align: center;
    cursor: grab;
    touch-action: none;
    position: relative;
}
#${PLAYER_ROOT_ID} .bbt-im-lyrics-bar:active {
    cursor: grabbing;
}
#${PLAYER_ROOT_ID} .bbt-im-lyrics-main {
    font-size: 14.5px;
    font-weight: 700;
    line-height: 1.4;
    color: var(--SmartThemeQuoteColor, #ffd4a3);
    text-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
#${PLAYER_ROOT_ID} .bbt-im-lyrics-next {
    font-size: 11.5px;
    opacity: 0.72;
    line-height: 1.35;
    margin-top: 2px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
#${PLAYER_ROOT_ID} .bbt-im-lyrics-tools {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    margin-top: 6px;
    padding-top: 5px;
    border-top: 1px solid rgba(255, 255, 255, 0.1);
}
#${PLAYER_ROOT_ID} .bbt-im-lyrics-song {
    font-size: 11px;
    opacity: 0.72;
    max-width: 150px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* 4. 情景微条态（Ambient Micro-Bar：实色满宽贴顶融顶栏 & 极窄悬浮双态 + 100% 跟随当前酒馆美化配色） */
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap {
    position: relative;
    --bbt-amb-alpha: 0.72;
    --bbt-amb-blur: 10px;
    --bbt-amb-border-alpha: 0.16;
    --bbt-amb-shadow-alpha: 0.18;
    --bbt-amb-chrome-bg: 33, 32, 31;
    --bbt-amb-ink-rgb: 226, 224, 219;
    --bbt-amb-ink: rgba(226, 224, 219, 0.92);
    --bbt-amb-sub: rgba(226, 224, 219, 0.62);
    --bbt-amb-border: rgba(226, 224, 219, 0.14);
    --bbt-amb-accent-rgb: 186, 178, 166;
    --bbt-amb-aura: 186, 178, 166;
    --bbt-amb-hairline: 226, 224, 219;
    --bbt-amb-text-shadow: none;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-docked {
    width: 100%;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 23px;
    width: min(326px, calc(100vw - 16px));
    padding: 0 6px 0 9px;
    cursor: grab;
    touch-action: none;
    transition: background-color 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar:active {
    cursor: grabbing;
}
/* 自由悬浮态：4 款子风格均由宿主当前美化色动态派生（不再硬编码配色） */
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="vision"] {
    border-radius: 999px;
    background: rgba(var(--bbt-amb-chrome-bg), var(--bbt-amb-alpha));
    backdrop-filter: blur(var(--bbt-amb-blur));
    -webkit-backdrop-filter: blur(var(--bbt-amb-blur));
    border: 1px solid var(--bbt-amb-border);
    box-shadow: 0 4px 16px rgba(0, 0, 0, var(--bbt-amb-shadow-alpha));
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="vision"] .bbt-im-amb-prog-track {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: 0;
    height: 1px;
    border-radius: 999px;
    background: rgba(var(--bbt-amb-hairline), 0.08);
    overflow: hidden;
    pointer-events: none;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="vision"] .bbt-im-amb-prog-fill {
    height: 100%;
    width: 0%;
    background: rgba(var(--bbt-amb-accent-rgb), 0.78);
    border-radius: 999px;
    transition: width 0.28s linear;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="editorial"] {
    width: min(340px, calc(100vw - 12px));
    height: 22px;
    border-radius: 0;
    padding: 0 14px;
    background: linear-gradient(
        90deg,
        transparent 0%,
        rgba(var(--bbt-amb-chrome-bg), var(--bbt-amb-alpha)) 14%,
        rgba(var(--bbt-amb-chrome-bg), var(--bbt-amb-alpha)) 86%,
        transparent 100%
    );
    backdrop-filter: blur(var(--bbt-amb-blur));
    -webkit-backdrop-filter: blur(var(--bbt-amb-blur));
    border-top: 1px solid transparent;
    border-bottom: 1px solid transparent;
    border-image: linear-gradient(
        90deg,
        transparent 2%,
        rgba(var(--bbt-amb-hairline), var(--bbt-amb-border-alpha)) 24%,
        rgba(var(--bbt-amb-hairline), var(--bbt-amb-border-alpha)) 76%,
        transparent 98%
    ) 1;
    box-shadow: none;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="editorial"] .bbt-im-amb-lyric {
    font-family: "Noto Serif SC", "Songti SC", "STSong", Georgia, serif;
    letter-spacing: 0.03em;
    text-align: center;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="editorial"] .bbt-im-amb-prog-track {
    position: absolute;
    left: 20%;
    right: 20%;
    bottom: 0;
    height: 1px;
    background: transparent;
    overflow: hidden;
    pointer-events: none;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="editorial"] .bbt-im-amb-prog-fill {
    height: 100%;
    width: 0%;
    background: linear-gradient(90deg, transparent, rgba(var(--bbt-amb-accent-rgb), 0.78), transparent);
    transition: width 0.28s linear;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="acoustic"] {
    height: 22px;
    border-radius: 4px;
    padding: 0 6px 0 8px;
    background: rgba(var(--bbt-amb-chrome-bg), var(--bbt-amb-alpha));
    backdrop-filter: blur(var(--bbt-amb-blur));
    -webkit-backdrop-filter: blur(var(--bbt-amb-blur));
    border: 1px solid var(--bbt-amb-border);
    box-shadow: 0 4px 16px rgba(0, 0, 0, var(--bbt-amb-shadow-alpha));
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="acoustic"] .bbt-im-amb-prog-track {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 1px;
    background: rgba(var(--bbt-amb-hairline), 0.08);
    overflow: hidden;
    pointer-events: none;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="acoustic"] .bbt-im-amb-prog-fill {
    height: 100%;
    width: 0%;
    background: rgba(var(--bbt-amb-accent-rgb), 0.85);
    transition: width 0.28s linear;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="aura"] {
    height: 24px;
    border-radius: 7px;
    padding: 0 6px 0 5px;
    background: linear-gradient(
        105deg,
        rgba(var(--bbt-amb-aura), calc(var(--bbt-amb-alpha) * 0.24)) 0%,
        rgba(var(--bbt-amb-chrome-bg), var(--bbt-amb-alpha)) 42%,
        rgba(var(--bbt-amb-chrome-bg), var(--bbt-amb-alpha)) 100%
    );
    backdrop-filter: blur(var(--bbt-amb-blur));
    -webkit-backdrop-filter: blur(var(--bbt-amb-blur));
    border: 1px solid var(--bbt-amb-border);
    box-shadow: 0 4px 16px rgba(0, 0, 0, var(--bbt-amb-shadow-alpha));
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="aura"] .bbt-im-amb-prog-track {
    position: absolute;
    left: 6px;
    right: 6px;
    bottom: 0;
    height: 1px;
    background: rgba(var(--bbt-amb-hairline), 0.08);
    overflow: hidden;
    pointer-events: none;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="aura"] .bbt-im-amb-prog-fill {
    height: 100%;
    width: 0%;
    background: rgba(var(--bbt-amb-aura), 0.86);
    transition: width 0.28s linear;
}
/* 独立贴顶通栏态（Docked）：100% 满宽、左右上下 0px 贴边、纯实色无毛玻璃、彻底融入非阅读 UI 顶栏；内边距自动避让圆角手机屏幕两角 */
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-docked .bbt-im-amb-bar {
    width: 100% !important;
    height: ${AMBIENT_DOCK_BAR_HEIGHT}px !important;
    border-radius: 0 !important;
    padding-top: 0 !important;
    padding-bottom: 0 !important;
    padding-left: max(var(--bbt-amb-side-pad, 22px), calc(env(safe-area-inset-left, 0px) + 14px)) !important;
    padding-right: max(var(--bbt-amb-side-pad, 22px), calc(env(safe-area-inset-right, 0px) + 14px)) !important;
    background: rgb(var(--bbt-amb-chrome-bg)) !important;
    backdrop-filter: none !important;
    -webkit-backdrop-filter: none !important;
    border: 0 !important;
    border-image: none !important;
    border-bottom: 1px solid var(--bbt-amb-border) !important;
    box-shadow: none !important;
    cursor: ns-resize;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-docked .bbt-im-amb-bar[data-amb-style="aura"] {
    background: linear-gradient(
        90deg,
        rgba(var(--bbt-amb-aura), 0.14) 0%,
        rgb(var(--bbt-amb-chrome-bg)) 22%,
        rgb(var(--bbt-amb-chrome-bg)) 100%
    ), rgb(var(--bbt-amb-chrome-bg)) !important;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-docked .bbt-im-amb-bar .bbt-im-amb-prog-track {
    left: 0 !important;
    right: 0 !important;
    border-radius: 0 !important;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-lead {
    appearance: none;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    height: 18px;
    padding: 0 5px 0 2px;
    margin: 0;
    border-radius: 4px;
    border-right: 1px solid var(--bbt-amb-border);
    cursor: pointer;
    transition: background-color 0.14s ease, opacity 0.14s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-lead:hover,
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-drawer-open .bbt-im-amb-lead {
    background: rgba(var(--bbt-amb-hairline), 0.12);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-lead:active {
    transform: scale(0.96);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-lead-caret {
    font-size: 8px;
    color: var(--bbt-amb-sub);
    opacity: 0.75;
    transition: transform 0.18s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-drawer-open .bbt-im-amb-lead-caret {
    transform: rotate(180deg);
    color: var(--bbt-amb-ink);
    opacity: 1;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-eq {
    display: inline-flex;
    align-items: flex-end;
    gap: 1.5px;
    height: 8px;
    width: 9px;
    opacity: 0.78;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-eq span {
    width: 1.5px;
    height: 3px;
    border-radius: 1px;
    background: rgba(var(--bbt-amb-accent-rgb), 0.88);
    transition: height 0.18s ease;
}
#${PLAYER_ROOT_ID}.is-playing .bbt-im-amb-eq span:nth-child(1) {
    animation: bbtImAmbEq 0.95s ease-in-out infinite;
}
#${PLAYER_ROOT_ID}.is-playing .bbt-im-amb-eq span:nth-child(2) {
    animation: bbtImAmbEq 0.76s ease-in-out 0.18s infinite;
}
#${PLAYER_ROOT_ID}.is-playing .bbt-im-amb-eq span:nth-child(3) {
    animation: bbtImAmbEq 1.05s ease-in-out 0.34s infinite;
}
@keyframes bbtImAmbEq {
    0%, 100% { height: 2px; opacity: 0.48; }
    50% { height: 8px; opacity: 0.95; }
}
#${PLAYER_ROOT_ID} .bbt-im-amb-time {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-variant-numeric: tabular-nums;
    font-size: 9.5px;
    color: var(--bbt-amb-sub);
    line-height: 1;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-drawer-open .bbt-im-amb-time {
    color: var(--bbt-amb-ink);
    font-weight: 600;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-cover {
    width: 15px;
    height: 15px;
    border-radius: 3px;
    object-fit: cover;
    border: 1px solid var(--bbt-amb-border);
    flex-shrink: 0;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-lyric-vp {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    -webkit-mask-image: linear-gradient(90deg, transparent 0%, #000 3%, #000 95%, transparent 100%);
    mask-image: linear-gradient(90deg, transparent 0%, #000 3%, #000 95%, transparent 100%);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-lyric {
    font-size: 11px;
    font-weight: 400;
    color: var(--bbt-amb-ink);
    text-shadow: var(--bbt-amb-text-shadow);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: ${AMBIENT_DOCK_BAR_HEIGHT}px;
    padding: 0 2px;
    transition: opacity 0.18s ease, transform 0.18s cubic-bezier(0.16, 1, 0.3, 1);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-lyric.is-switching {
    opacity: 0;
    transform: translate3d(0, 2px, 0);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-acts {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
    opacity: 0.86;
    transition: opacity 0.2s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-auto-dim:not(:hover):not(.is-popover-open):not(.is-drawer-open) .bbt-im-amb-acts {
    opacity: 0.36;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-btn {
    appearance: none;
    border: 0;
    background: transparent;
    color: var(--bbt-amb-ink);
    width: 19px;
    height: 18px;
    border-radius: 4px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    cursor: pointer;
    font-size: 9.5px;
    opacity: 0.84;
    transition: background-color 0.14s ease, opacity 0.14s ease, transform 0.12s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-btn:hover {
    opacity: 1;
    background: rgba(var(--bbt-amb-hairline), 0.12);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-btn:active {
    transform: scale(0.92);
}
/* 条下 36px 纤细渐隐微特效裙摆：严格局部渲染且完全点击穿透 */
#${PLAYER_ROOT_ID} .bbt-im-amb-curtain {
    position: absolute;
    left: 2px;
    right: 2px;
    top: 100%;
    height: 36px;
    pointer-events: none;
    overflow: hidden;
    -webkit-mask-image: linear-gradient(
        180deg,
        rgba(0, 0, 0, 0.94) 0%,
        rgba(0, 0, 0, 0.56) 46%,
        rgba(0, 0, 0, 0.14) 78%,
        transparent 100%
    );
    mask-image: linear-gradient(
        180deg,
        rgba(0, 0, 0, 0.94) 0%,
        rgba(0, 0, 0, 0.56) 46%,
        rgba(0, 0, 0, 0.14) 78%,
        transparent 100%
    );
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-docked .bbt-im-amb-curtain {
    left: 0;
    right: 0;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-canvas {
    width: 100%;
    height: 100%;
    display: block;
    pointer-events: none;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-mist {
    position: absolute;
    inset: 0;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.4s ease;
    background:
        linear-gradient(
            180deg,
            rgba(255, 255, 255, calc(0.46 * var(--bbt-amb-mist-mult, 1))) 0%,
            rgba(255, 255, 255, calc(0.20 * var(--bbt-amb-mist-mult, 1))) 52%,
            rgba(255, 255, 255, 0) 100%
        ),
        radial-gradient(64% 96% at 26% 0%, rgba(255, 255, 255, calc(0.52 * var(--bbt-amb-mist-mult, 1))), rgba(255, 255, 255, 0) 76%),
        radial-gradient(62% 92% at 74% 0%, rgba(255, 255, 255, calc(0.46 * var(--bbt-amb-mist-mult, 1))), rgba(255, 255, 255, 0) 74%);
    filter: blur(1.2px);
    transform-origin: top center;
}
#${PLAYER_ROOT_ID}.is-playing .bbt-im-amb-wrap[data-amb-fx="mist"] .bbt-im-amb-mist {
    opacity: 1;
    animation: bbtImAmbMist 4.8s ease-in-out infinite;
}
@keyframes bbtImAmbMist {
    0%, 100% { transform: scaleY(0.82) translate3d(-1.8%, 0, 0); opacity: 0.62; }
    50% { transform: scaleY(1.06) translate3d(1.8%, 0, 0); opacity: 0.96; }
}
@media (prefers-reduced-motion: reduce) {
    #${PLAYER_ROOT_ID}.is-playing .bbt-im-amb-eq span,
    #${PLAYER_ROOT_ID}.is-playing .bbt-im-amb-wrap[data-amb-fx="mist"] .bbt-im-amb-mist {
        animation: none;
    }
}
/* 微条内置快调浮层（同样 100% 跟随宿主当前美化配色） */
#${PLAYER_ROOT_ID} .bbt-im-amb-pop {
    position: absolute;
    right: 8px;
    top: calc(100% + 6px);
    width: 248px;
    padding: 9px 10px;
    border-radius: 10px;
    background: rgba(var(--bbt-amb-chrome-bg), 0.97);
    border: 1px solid var(--bbt-amb-border);
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.28);
    color: var(--bbt-amb-ink);
    font-size: 11px;
    display: none;
    flex-direction: column;
    gap: 7px;
    z-index: 30;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-docked .bbt-im-amb-pop {
    right: max(var(--bbt-amb-side-pad, 22px), 10px);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop.is-flip-up {
    top: auto;
    bottom: calc(100% + 6px);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-popover-open .bbt-im-amb-pop {
    display: flex;
}
/* 微条前方时间点击展开的「歌词 / 歌单」可拖拽高度下拉抽屉（100% 跟随宿主当前美化配色） */
#${PLAYER_ROOT_ID} .bbt-im-amb-drawer {
    position: absolute;
    left: 0;
    top: calc(100% + 5px);
    width: min(352px, calc(100vw - 16px));
    border-radius: 10px;
    background: rgba(var(--bbt-amb-chrome-bg), 0.98);
    border: 1px solid var(--bbt-amb-border);
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.26);
    color: var(--bbt-amb-ink);
    display: none;
    flex-direction: column;
    overflow: hidden;
    z-index: 28;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-docked .bbt-im-amb-drawer {
    top: 100%;
    left: 0;
    right: 0;
    width: 100%;
    border-radius: 0 0 12px 12px;
    border-top: 0;
    border-left: 0;
    border-right: 0;
    border-bottom: 1px solid var(--bbt-amb-border);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drawer.is-flip-up {
    top: auto;
    bottom: calc(100% + 5px);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-drawer-open .bbt-im-amb-drawer {
    display: flex;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 5px 10px;
    border-bottom: 1px solid var(--bbt-amb-border);
    background: rgba(var(--bbt-amb-hairline), 0.03);
    flex-wrap: wrap;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-docked .bbt-im-amb-drw-head,
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-docked .bbt-im-amb-drw-subbar,
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-docked .bbt-im-amb-drw-body {
    padding-left: max(var(--bbt-amb-side-pad, 22px), calc(env(safe-area-inset-left, 0px) + 14px));
    padding-right: max(var(--bbt-amb-side-pad, 22px), calc(env(safe-area-inset-right, 0px) + 14px));
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-tabs {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    background: rgba(var(--bbt-amb-hairline), 0.07);
    padding: 2px;
    border-radius: 6px;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-tab {
    appearance: none;
    border: 0;
    background: transparent;
    color: var(--bbt-amb-sub);
    font-size: 11px;
    padding: 2px 9px;
    border-radius: 4px;
    cursor: pointer;
    transition: all 0.14s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-tab.is-active {
    background: rgba(var(--bbt-amb-accent-rgb), 0.24);
    color: var(--bbt-amb-ink);
    font-weight: 600;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-song {
    flex: 1;
    min-width: 72px;
    appearance: none;
    border: 0;
    background: transparent;
    color: var(--bbt-amb-sub);
    font-size: 10.5px;
    text-align: left;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
    padding: 2px 4px;
    border-radius: 4px;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-song:hover {
    color: var(--bbt-amb-ink);
    background: rgba(var(--bbt-amb-hairline), 0.08);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-tools {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-subbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 5px;
    padding: 4px 10px;
    border-bottom: 1px solid var(--bbt-amb-border);
    font-size: 10.5px;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-body {
    overflow-y: auto;
    padding: 6px 10px;
    user-select: text;
    -webkit-user-select: text;
    position: relative;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-body.is-lyrics-mode {
    text-align: center;
    -webkit-mask-image: linear-gradient(180deg, transparent 0%, #000 12px, #000 calc(100% - 12px), transparent 100%);
    mask-image: linear-gradient(180deg, transparent 0%, #000 12px, #000 calc(100% - 12px), transparent 100%);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-resizer {
    height: 16px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: ns-resize;
    touch-action: none;
    border-top: 1px solid var(--bbt-amb-border);
    background: rgba(var(--bbt-amb-hairline), 0.04);
    flex-shrink: 0;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-resizer:hover {
    background: rgba(var(--bbt-amb-hairline), 0.1);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-grip {
    width: 36px;
    height: 3.5px;
    border-radius: 999px;
    background: rgba(var(--bbt-amb-hairline), 0.32);
    transition: background-color 0.15s ease, width 0.15s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-resizer:hover .bbt-im-amb-drw-grip,
#${PLAYER_ROOT_ID} .bbt-im-amb-drw-resizer:active .bbt-im-amb-drw-grip {
    width: 46px;
    background: rgba(var(--bbt-amb-accent-rgb), 0.85);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop-grid2 {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 4px;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop-grid3 {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 4px;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop-grid4 {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 4px;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop-chip {
    appearance: none;
    border: 1px solid var(--bbt-amb-border);
    background: rgba(var(--bbt-amb-hairline), 0.05);
    color: var(--bbt-amb-sub);
    font-size: 10.5px;
    padding: 3px 4px;
    border-radius: 5px;
    cursor: pointer;
    white-space: nowrap;
    text-align: center;
    transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop-chip:hover {
    background: rgba(var(--bbt-amb-hairline), 0.12);
    color: var(--bbt-amb-ink);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop-chip.is-active {
    background: rgba(var(--bbt-amb-accent-rgb), 0.22);
    border-color: rgba(var(--bbt-amb-accent-rgb), 0.65);
    color: var(--bbt-amb-ink);
    font-weight: 600;
}

/* 5. 完整音乐面板态 */
#${PLAYER_ROOT_ID} .bbt-im-full {
    width: min(354px, calc(100vw - 20px));
    max-height: min(760px, calc(100vh - 24px));
    border-radius: 16px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
}
#${PLAYER_ROOT_ID} .bbt-im-full-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 8px 10px;
    border-bottom: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.12));
    cursor: grab;
    touch-action: none;
}
#${PLAYER_ROOT_ID} .bbt-im-full-header:active {
    cursor: grabbing;
}
#${PLAYER_ROOT_ID} .bbt-im-brand {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    font-weight: 700;
    opacity: 0.92;
}
#${PLAYER_ROOT_ID} .bbt-im-header-acts {
    display: inline-flex;
    align-items: center;
    gap: 2px;
}
#${PLAYER_ROOT_ID} .bbt-im-now {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 12px 6px;
}
#${PLAYER_ROOT_ID} .bbt-im-full-cover {
    width: 54px;
    height: 54px;
    border-radius: 10px;
    object-fit: cover;
    border: 1px solid rgba(255, 255, 255, 0.18);
    flex-shrink: 0;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
}
#${PLAYER_ROOT_ID} .bbt-im-now-info {
    min-width: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 3px;
    user-select: text;
    -webkit-user-select: text;
    border-radius: 6px;
    padding: 2px 4px;
    margin: -2px -4px;
    transition: background-color 0.15s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-now-info.is-copyable {
    cursor: pointer;
}
#${PLAYER_ROOT_ID} .bbt-im-now-info.is-copyable:hover {
    background: rgba(128, 128, 145, 0.14);
}
#${PLAYER_ROOT_ID} .bbt-im-now-acts {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
}
#${PLAYER_ROOT_ID} .bbt-im-now-title {
    font-size: 14px;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
#${PLAYER_ROOT_ID} .bbt-im-now-artist {
    font-size: 11.5px;
    opacity: 0.74;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
#${PLAYER_ROOT_ID} .bbt-im-immersion-row {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 12px 6px;
    flex-wrap: wrap;
}
#${PLAYER_ROOT_ID} .bbt-im-chip {
    appearance: none;
    border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.18));
    background: rgba(128, 128, 145, 0.12);
    color: inherit;
    border-radius: 999px;
    padding: 2px 8px;
    font-size: 11px;
    cursor: pointer;
    opacity: 0.8;
    transition: all 0.15s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-chip.is-active {
    background: var(--SmartThemeQuoteColor, #d97757);
    border-color: var(--SmartThemeQuoteColor, #d97757);
    color: #fff;
    opacity: 1;
    font-weight: 600;
}
#${PLAYER_ROOT_ID} .bbt-im-progress-row {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 2px 12px 4px;
    font-size: 10.5px;
    opacity: 0.8;
}
#${PLAYER_ROOT_ID} .bbt-im-range {
    flex: 1;
    min-width: 0;
    height: 4px;
    accent-color: var(--SmartThemeQuoteColor, #d97757);
    cursor: pointer;
}
#${PLAYER_ROOT_ID} .bbt-im-controls {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 12px 6px;
    gap: 6px;
}
#${PLAYER_ROOT_ID} .bbt-im-controls-main {
    display: inline-flex;
    align-items: center;
    gap: 6px;
}
#${PLAYER_ROOT_ID} .bbt-im-vol-wrap {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    width: 82px;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    padding: 3px 10px;
    border-top: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.1));
    background: rgba(128, 128, 145, 0.08);
    font-size: 10.5px;
    flex-shrink: 0;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-tb-group {
    display: inline-flex;
    align-items: center;
    gap: 4px;
}
#${PLAYER_ROOT_ID} .bbt-im-mini-pill {
    appearance: none;
    border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.16));
    background: rgba(128, 128, 145, 0.12);
    color: inherit;
    border-radius: 5px;
    padding: 1.5px 6px;
    font-size: 10.5px;
    line-height: 1.4;
    cursor: pointer;
    opacity: 0.82;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    white-space: nowrap;
    transition: all 0.14s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-mini-pill:hover {
    opacity: 1;
    background: rgba(128, 128, 145, 0.24);
}
#${PLAYER_ROOT_ID} .bbt-im-mini-pill.is-active {
    border-color: var(--SmartThemeQuoteColor, #d97757);
    color: var(--SmartThemeQuoteColor, #ffd4a3);
    background: rgba(128, 128, 145, 0.18);
    font-weight: 600;
    opacity: 1;
}
#${PLAYER_ROOT_ID} .bbt-im-recenter-btn {
    display: none;
}
#${PLAYER_ROOT_ID} .is-manual-scrolled .bbt-im-recenter-btn {
    display: inline-flex;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-box {
    position: relative;
    flex-shrink: 0;
    height: 132px;
    overflow-y: auto;
    padding: 10px 12px;
    background: rgba(0, 0, 0, 0.12);
    text-align: center;
    font-size: 12.5px;
    line-height: 1.55;
    user-select: text;
    -webkit-user-select: text;
    -webkit-mask-image: linear-gradient(180deg, transparent 0%, #000 12px, #000 calc(100% - 12px), transparent 100%);
    mask-image: linear-gradient(180deg, transparent 0%, #000 12px, #000 calc(100% - 12px), transparent 100%);
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-line {
    position: relative;
    padding: 3px 24px;
    opacity: 0.58;
    cursor: pointer;
    border-radius: 6px;
    transition: opacity 0.16s ease, color 0.16s ease, background-color 0.15s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-line:hover {
    opacity: 0.9;
    background: rgba(128, 128, 145, 0.1);
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-line.is-active {
    opacity: 1;
    font-weight: 700;
    color: var(--SmartThemeQuoteColor, #ffd4a3);
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-orig {
    word-break: break-word;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-trans {
    font-size: 11px;
    line-height: 1.42;
    margin-top: 1.5px;
    opacity: 0.84;
    font-weight: 400;
    word-break: break-word;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-line.is-active .bbt-im-lyric-trans {
    font-weight: 500;
    opacity: 0.92;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-copy-btn {
    position: absolute;
    right: 3px;
    top: 50%;
    transform: translateY(-50%);
    appearance: none;
    border: 0;
    background: transparent;
    color: inherit;
    width: 20px;
    height: 20px;
    border-radius: 4px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 10px;
    cursor: pointer;
    opacity: 0;
    padding: 0;
    transition: opacity 0.14s ease, background-color 0.14s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-line:hover .bbt-im-lyric-copy-btn,
#${PLAYER_ROOT_ID} .bbt-im-lyric-line.is-active .bbt-im-lyric-copy-btn {
    opacity: 0.65;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-copy-btn:hover {
    opacity: 1 !important;
    background: rgba(128, 128, 145, 0.22);
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-resizer {
    height: 13px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: ns-resize;
    touch-action: none;
    border-top: 1px solid rgba(128, 128, 145, 0.12);
    border-bottom: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.1));
    background: rgba(128, 128, 145, 0.06);
    transition: background-color 0.15s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-resizer:hover {
    background: rgba(128, 128, 145, 0.15);
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-resizer-grip {
    width: 34px;
    height: 3px;
    border-radius: 999px;
    background: rgba(150, 150, 165, 0.42);
    transition: width 0.15s ease, background-color 0.15s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-resizer:hover .bbt-im-lyric-resizer-grip,
#${PLAYER_ROOT_ID} .bbt-im-lyric-resizer:active .bbt-im-lyric-resizer-grip {
    width: 46px;
    background: var(--SmartThemeQuoteColor, #d97757);
}
#${PLAYER_ROOT_ID} .bbt-im-tabs {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    border-bottom: 1px solid rgba(255, 255, 255, 0.1);
    flex-shrink: 0;
}
#${PLAYER_ROOT_ID} .bbt-im-tab {
    appearance: none;
    border: 0;
    background: transparent;
    color: inherit;
    padding: 7px 4px;
    font-size: 11.5px;
    cursor: pointer;
    opacity: 0.68;
    border-bottom: 2px solid transparent;
}
#${PLAYER_ROOT_ID} .bbt-im-tab.is-active {
    opacity: 1;
    font-weight: 700;
    color: var(--SmartThemeQuoteColor, inherit);
    border-bottom-color: var(--SmartThemeQuoteColor, currentColor);
}
#${PLAYER_ROOT_ID} .bbt-im-drawer {
    flex: 1;
    min-height: 104px;
    max-height: 220px;
    overflow-y: auto;
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    user-select: text;
    -webkit-user-select: text;
}
#${PLAYER_ROOT_ID} .bbt-im-search-row {
    display: flex;
    gap: 5px;
    align-items: center;
}
#${PLAYER_ROOT_ID} .bbt-im-input {
    flex: 1;
    min-width: 0;
    padding: 5px 8px;
    border-radius: 7px;
    border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.2));
    background: rgba(0, 0, 0, 0.22);
    color: inherit;
    font-size: 12px;
}
#${PLAYER_ROOT_ID} .bbt-im-btn {
    appearance: none;
    border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.2));
    background: rgba(128, 128, 145, 0.18);
    color: inherit;
    border-radius: 7px;
    padding: 5px 9px;
    font-size: 11.5px;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
}
#${PLAYER_ROOT_ID} .bbt-im-btn:hover {
    background: rgba(128, 128, 145, 0.3);
}
#${PLAYER_ROOT_ID} .bbt-im-btn.is-primary {
    background: var(--SmartThemeQuoteColor, #d97757);
    border-color: var(--SmartThemeQuoteColor, #d97757);
    color: #fff;
}
#${PLAYER_ROOT_ID} .bbt-im-track-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
}
#${PLAYER_ROOT_ID} .bbt-im-track-row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 7px;
    border-radius: 7px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid transparent;
    cursor: pointer;
    font-size: 12px;
}
#${PLAYER_ROOT_ID} .bbt-im-track-row:hover {
    background: rgba(255, 255, 255, 0.1);
}
#${PLAYER_ROOT_ID} .bbt-im-track-row.is-current {
    border-color: var(--SmartThemeQuoteColor, #d97757);
    background: rgba(217, 119, 87, 0.14);
}
#${PLAYER_ROOT_ID} .bbt-im-track-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
}
#${PLAYER_ROOT_ID} .bbt-im-track-name {
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
#${PLAYER_ROOT_ID} .bbt-im-track-sub {
    font-size: 10.5px;
    opacity: 0.7;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
#${PLAYER_ROOT_ID} .bbt-im-tag {
    font-size: 10px;
    padding: 1px 5px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.12);
    opacity: 0.85;
    flex-shrink: 0;
}
#${PLAYER_ROOT_ID} .bbt-im-empty {
    text-align: center;
    font-size: 11.5px;
    opacity: 0.68;
    padding: 14px 6px;
    line-height: 1.5;
}
`;
    document.head.appendChild(style);
}

function removePlayerStyles() {
    document.getElementById(PLAYER_STYLE_ID)?.remove();
    document.getElementById(PLAYER_DOCK_PUSH_STYLE_ID)?.remove();
}

function createImmersiveMusicPlayer({
    getSettings,
    saveSettings,
    onStateChange,
    onAmbientSettingsChange,
    onRequestStorySearch,
    onOpenImportPlaylist,
    onOpenExportPlaylist,
}) {
    const audio = new Audio();
    audio.preload = 'auto';

    let root = null;
    let mounted = false;
    let activeDrawerTab = 'queue'; // queue | search | netease | mine
    let queue = [];
    let currentIndex = -1;
    let currentTrack = null;
    let parsedLyrics = [];
    let activeLyricIndex = -1;
    let isPlaying = false;
    let isLoadingTrack = false;
    let searchResults = [];
    let searchStatusText = '';
    let userPlaylists = [];
    let userPlaylistsLoadedForUid = '';
    let neteaseStatusText = '';
    let activeMoodLabel = '';
    let dragCleanup = null;
    let resizeHandler = null;
    let docPointerDownHandler = null;
    let lastPos = { x: null, y: null };
    let lastLyricRenderKey = '';
    let pendingPlayCandidates = [];
    let fallbackAttemptedForTrackId = '';
    let playbackSessionToken = 0;
    let recentPlayedTitles = [];
    let pendingLyricPromises = new Map();
    let manualLyricScrollPauseUntil = 0;
    let manualScrollResetTimer = null;
    let ambientPopoverOpen = false;
    let ambientDrawerOpen = false;
    let ambientPlaylistSubTab = 'queue'; // queue | mine | search
    let ambientFxRafId = 0;
    let ambientFxLastFrameAt = 0;
    let ambientParticles = [];
    let ambientRipples = [];
    let ambientCanvasSize = { w: 334, h: 36 };
    let ambientActiveFx = 'off';
    let ambientIsLightHost = false;
    let ambientThemeFireflyRgbs = ['194, 186, 174', '226, 224, 219'];
    let ambientThemeFireflyCoreRgb = '255, 255, 255';
    let ambientThemeAccentRgbArr = [194, 186, 174];
    let ambientThemeCoreRgbArr = [255, 255, 255];
    let radioLyricPulse = 0;
    let ambientThemeObserver = null;
    let ambientTopBarResizeObserver = null;
    let ambientThemeRefreshTimer = null;
    let coverAuraCache = new Map();
    let activeCoverAuraRgb = '';
    let lyricSwitchTimer = null;

    function recordRecentTrackTitle(track) {
        const title = String(track?.title || '').trim();
        if (!title) return;
        recentPlayedTitles = [
            title,
            ...recentPlayedTitles.filter(item => item.toLowerCase() !== title.toLowerCase()),
        ].slice(0, 8);
    }

    function getEffectiveTransMode() {
        return normalizeLyricTransMode(getSettings()?.immersiveMusicLyricTransMode);
    }

    function computeCurrentLyricSnippet() {
        const s = getSettings();
        return getLyricSnippetForPrompt(
            parsedLyrics,
            activeLyricIndex,
            currentTrack?.lrc || '',
            {
                lyricMode: normalizeLyricMode(s?.immersiveMusicLyricMode),
                transMode: normalizeLyricTransMode(s?.immersiveMusicLyricTransMode),
            },
        );
    }

    function emitStateChange() {
        const lyricSnippet = computeCurrentLyricSnippet();
        const activeEntry = activeLyricIndex >= 0 ? parsedLyrics[activeLyricIndex] : null;
        onStateChange?.({
            track: currentTrack,
            isPlaying,
            activeLyric: activeEntry?.text || '',
            activeLyricTrans: activeEntry?.trans || '',
            lyricSnippet,
            moodLabel: activeMoodLabel,
        });
    }

    async function writeClipboardText(rawText) {
        const text = String(rawText || '').trim();
        if (!text) return false;
        try {
            if (globalThis.navigator?.clipboard?.writeText) {
                await globalThis.navigator.clipboard.writeText(text);
                return true;
            }
        } catch {
            // 回退 WebView textarea 复制方案
        }
        if (typeof document === 'undefined') return false;
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', 'readonly');
            ta.style.position = 'fixed';
            ta.style.top = '-9999px';
            ta.style.left = '-9999px';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            ta.setSelectionRange(0, ta.value.length);
            const ok = document.execCommand('copy');
            ta.remove();
            return Boolean(ok);
        } catch {
            return false;
        }
    }

    async function copyWithFeedback(rawText, toastTitle, triggerEl = null) {
        const text = String(rawText || '').trim();
        if (!text) {
            globalThis.toastr?.info('当前暂无可复制的内容', '声临其境', { timeOut: 1400 });
            return false;
        }
        const ok = await writeClipboardText(text);
        if (!ok) {
            globalThis.toastr?.warning('复制失败，请长按选中文本手动复制', '声临其境', { timeOut: 1800 });
            return false;
        }
        if (triggerEl && triggerEl.isConnected) {
            triggerEl.classList.add('is-copied');
            const iconEl = triggerEl.querySelector('i');
            const prevClass = iconEl ? iconEl.className : '';
            if (iconEl) {
                iconEl.className = 'fa-solid fa-check';
            }
            setTimeout(() => {
                if (!triggerEl.isConnected) return;
                triggerEl.classList.remove('is-copied');
                if (iconEl && prevClass) {
                    iconEl.className = prevClass;
                }
            }, 1100);
        }
        globalThis.toastr?.success(toastTitle, '声临其境', { timeOut: 1400 });
        return true;
    }

    function copyTrackInfo(track, triggerEl = null) {
        const formatted = formatTrackCopyText(track);
        if (!formatted) {
            globalThis.toastr?.info('当前尚未选择曲目', '声临其境', { timeOut: 1400 });
            return;
        }
        void copyWithFeedback(formatted, `已复制曲名：${formatted}`, triggerEl);
    }

    function copySingleLyricEntry(entry, triggerEl = null) {
        const formatted = formatLyricEntryCopyText(entry, getEffectiveTransMode());
        if (!formatted) return;
        const preview = formatted.replace(/\s+/g, ' ').slice(0, 26);
        void copyWithFeedback(
            formatted,
            `已复制歌词：${preview}${formatted.length > 26 ? '…' : ''}`,
            triggerEl,
        );
    }

    function copyCurrentLyricLine(triggerEl = null) {
        let targetEntry = activeLyricIndex >= 0 ? parsedLyrics[activeLyricIndex] : null;
        if (!targetEntry && parsedLyrics.length > 0) {
            targetEntry = parsedLyrics.find(item => !isMetadataLyricLine(item.text)) || parsedLyrics[0];
        }
        if (targetEntry) {
            copySingleLyricEntry(targetEntry, triggerEl);
            return;
        }
        if (currentTrack?.lrc) {
            const firstLine = currentTrack.lrc.split(/\r?\n/).map(s => s.trim()).find(Boolean) || '';
            void copyWithFeedback(firstLine, '已复制当前歌词', triggerEl);
            return;
        }
        globalThis.toastr?.info('当前曲目暂无可复制的同步歌词', '声临其境', { timeOut: 1400 });
    }

    function copyFullSongLyrics(triggerEl = null) {
        if (!currentTrack && parsedLyrics.length === 0) {
            globalThis.toastr?.info('当前尚未播放歌曲', '声临其境', { timeOut: 1400 });
            return;
        }
        const transMode = getEffectiveTransMode();
        const fullText = formatFullLyricsCopyText(parsedLyrics, {
            track: currentTrack,
            transMode,
            rawLrcFallback: currentTrack?.lrc || '',
        });
        if (!fullText || (currentTrack && fullText === formatTrackCopyText(currentTrack))) {
            globalThis.toastr?.info('当前曲目暂无可复制的歌词文本', '声临其境', { timeOut: 1400 });
            return;
        }
        const modeLabel = IMMERSIVE_MUSIC_LYRIC_TRANS_META[transMode]?.shortLabel || '原+译';
        void copyWithFeedback(fullText, `已复制整首歌词（${modeLabel}）`, triggerEl);
    }

    function cycleLyricTransMode() {
        const s = getSettings();
        const order = ['bilingual', 'orig', 'trans'];
        const cur = normalizeLyricTransMode(s.immersiveMusicLyricTransMode);
        s.immersiveMusicLyricTransMode = order[(order.indexOf(cur) + 1) % order.length];
        saveSettings?.();
        onAmbientSettingsChange?.();
        render();
        emitStateChange();
    }

    function resolveCompactLyricDisplay(idx = activeLyricIndex) {
        const transMode = getEffectiveTransMode();
        const curEntry = idx >= 0 ? parsedLyrics[idx] : null;
        const nextEntry = idx >= 0 ? parsedLyrics[idx + 1] : parsedLyrics[0];

        let singleLine = '';
        if (curEntry?.text) {
            if (transMode === 'orig' || !curEntry.trans) {
                singleLine = curEntry.text;
            } else if (transMode === 'trans') {
                singleLine = curEntry.trans || curEntry.text;
            } else {
                singleLine = `${curEntry.text}  ${curEntry.trans}`;
            }
        }

        let floatingMain = '';
        let floatingSub = '';
        if (curEntry?.text) {
            if (transMode === 'bilingual' && curEntry.trans) {
                floatingMain = curEntry.text;
                floatingSub = curEntry.trans;
            } else if (transMode === 'trans') {
                floatingMain = curEntry.trans || curEntry.text;
                floatingSub = nextEntry ? (nextEntry.trans || nextEntry.text || '') : '';
            } else {
                floatingMain = curEntry.text;
                floatingSub = nextEntry?.text || '';
            }
        } else if (nextEntry?.text) {
            floatingSub = transMode === 'trans' ? (nextEntry.trans || nextEntry.text) : nextEntry.text;
        }

        return { singleLine, floatingMain, floatingSub };
    }

    function markManualLyricScroll(hostContainer = null) {
        manualLyricScrollPauseUntil = Date.now() + 4200;
        if (hostContainer) {
            hostContainer.classList.add('is-manual-scrolled');
        }
        if (manualScrollResetTimer) {
            clearTimeout(manualScrollResetTimer);
        }
        manualScrollResetTimer = setTimeout(() => {
            manualScrollResetTimer = null;
            if (Date.now() >= manualLyricScrollPauseUntil) {
                root?.querySelectorAll('.is-manual-scrolled').forEach(el => el.classList.remove('is-manual-scrolled'));
            }
        }, 4300);
    }

    function recenterToActiveLyric(hostContainer = null) {
        manualLyricScrollPauseUntil = 0;
        if (manualScrollResetTimer) {
            clearTimeout(manualScrollResetTimer);
            manualScrollResetTimer = null;
        }
        if (hostContainer) {
            hostContainer.classList.remove('is-manual-scrolled');
        }
        root?.querySelectorAll('.is-manual-scrolled').forEach(el => el.classList.remove('is-manual-scrolled'));
        scrollActiveLyricIntoView({ smooth: true, force: true });
    }

    function populateSynchronizedLyricViewport(viewportEl, hostWrapperEl = null) {
        const transMode = getEffectiveTransMode();
        viewportEl.textContent = '';

        const onUserScroll = () => markManualLyricScroll(hostWrapperEl);
        viewportEl.addEventListener('wheel', onUserScroll, { passive: true });
        viewportEl.addEventListener('touchmove', onUserScroll, { passive: true });

        if (parsedLyrics.length === 0) {
            const noLrc = document.createElement('div');
            noLrc.style.opacity = '0.62';
            noLrc.style.padding = '12px 6px';
            noLrc.textContent = currentTrack?.lrc
                ? currentTrack.lrc.slice(0, 180)
                : (currentTrack ? '纯音乐 / 暂无同步歌词' : '播放歌曲后在此同步显示歌词');
            viewportEl.append(noLrc);
            return;
        }

        parsedLyrics.forEach((entry, i) => {
            const { primary, secondary } = formatLyricLineForDisplay(entry, transMode);
            const line = document.createElement('div');
            line.className = `bbt-im-lyric-line${i === activeLyricIndex ? ' is-active' : ''}`;
            line.title = '轻点跳转到该句进度；点右侧图标 / 右键 / 长按复制该句歌词';

            const origDiv = document.createElement('div');
            origDiv.className = 'bbt-im-lyric-orig';
            origDiv.textContent = primary;
            line.append(origDiv);

            if (secondary) {
                const transDiv = document.createElement('div');
                transDiv.className = 'bbt-im-lyric-trans';
                transDiv.textContent = secondary;
                line.append(transDiv);
            }

            const copyLineBtn = document.createElement('button');
            copyLineBtn.type = 'button';
            copyLineBtn.className = 'bbt-im-lyric-copy-btn';
            copyLineBtn.title = '复制这句歌词';
            copyLineBtn.innerHTML = '<i class="fa-regular fa-copy"></i>';
            copyLineBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                copySingleLyricEntry(entry, copyLineBtn);
            });
            line.append(copyLineBtn);

            let longPressTriggered = false;
            let longPressTimer = null;
            let touchStartX = 0;
            let touchStartY = 0;

            line.addEventListener('touchstart', (e) => {
                if (e.target.closest('button')) return;
                const t = e.touches?.[0];
                if (!t) return;
                longPressTriggered = false;
                touchStartX = t.clientX;
                touchStartY = t.clientY;
                if (longPressTimer) clearTimeout(longPressTimer);
                longPressTimer = setTimeout(() => {
                    longPressTimer = null;
                    longPressTriggered = true;
                    copySingleLyricEntry(entry, copyLineBtn);
                }, 520);
            }, { passive: true });

            line.addEventListener('touchmove', (e) => {
                if (!longPressTimer) return;
                const t = e.touches?.[0];
                if (!t || Math.hypot(t.clientX - touchStartX, t.clientY - touchStartY) > 8) {
                    clearTimeout(longPressTimer);
                    longPressTimer = null;
                }
            }, { passive: true });

            const clearLongPress = () => {
                if (longPressTimer) {
                    clearTimeout(longPressTimer);
                    longPressTimer = null;
                }
            };
            line.addEventListener('touchend', clearLongPress, { passive: true });
            line.addEventListener('touchcancel', clearLongPress, { passive: true });

            line.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                copySingleLyricEntry(entry, copyLineBtn);
            });

            line.addEventListener('click', () => {
                if (longPressTriggered) {
                    longPressTriggered = false;
                    return;
                }
                const sel = globalThis.getSelection?.();
                if (sel && String(sel.toString()).trim().length > 0) {
                    return;
                }
                if (currentTrack?.source !== 'companion' && Number.isFinite(entry.time)) {
                    recenterToActiveLyric(hostWrapperEl);
                    audio.currentTime = entry.time;
                    updateLivePlaybackDom();
                    scrollActiveLyricIntoView({ smooth: true, force: true });
                }
            });

            viewportEl.append(line);
        });
    }

    function attachVerticalHeightResizer(handleEl, targetEl, {
        minHeight = 80,
        getMaxHeight = () => 360,
        onCommitHeight = null,
        onSwipeCollapse = null,
        onDoubleClick = null,
    } = {}) {
        if (!handleEl || !targetEl) return;
        let resizing = false;
        let moved = false;
        let startY = 0;
        let startHeight = 0;
        let currentHeight = 0;

        const onPointerDown = (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            e.stopPropagation();
            resizing = true;
            moved = false;
            startY = e.clientY;
            startHeight = targetEl.getBoundingClientRect().height || minHeight;
            currentHeight = startHeight;
            handleEl.setPointerCapture?.(e.pointerId);
        };

        const onPointerMove = (e) => {
            if (!resizing) return;
            const dy = e.clientY - startY;
            if (!moved && Math.abs(dy) > 3) {
                moved = true;
            }
            if (!moved) return;
            const rawTarget = startHeight + dy;
            if (typeof onSwipeCollapse === 'function' && rawTarget < minHeight - 32) {
                resizing = false;
                handleEl.releasePointerCapture?.(e.pointerId);
                onSwipeCollapse();
                return;
            }
            const maxH = Math.max(minHeight, getMaxHeight());
            currentHeight = Math.round(Math.max(minHeight, Math.min(maxH, rawTarget)));
            targetEl.style.height = `${currentHeight}px`;
            scrollActiveLyricIntoView({ smooth: false, force: true });
            clampPositionToViewport();
        };

        const onPointerUp = (e) => {
            if (!resizing) return;
            resizing = false;
            handleEl.releasePointerCapture?.(e.pointerId);
            if (moved && currentHeight > 0) {
                onCommitHeight?.(currentHeight);
            }
        };

        const onDblClick = (e) => {
            if (typeof onDoubleClick === 'function') {
                e.stopPropagation();
                onDoubleClick();
            }
        };

        handleEl.addEventListener('pointerdown', onPointerDown);
        handleEl.addEventListener('pointermove', onPointerMove);
        handleEl.addEventListener('pointerup', onPointerUp);
        handleEl.addEventListener('pointercancel', onPointerUp);
        if (onDoubleClick) {
            handleEl.addEventListener('dblclick', onDblClick);
        }

        const prevCleanup = dragCleanup;
        dragCleanup = () => {
            prevCleanup?.();
            handleEl.removeEventListener('pointerdown', onPointerDown);
            handleEl.removeEventListener('pointermove', onPointerMove);
            handleEl.removeEventListener('pointerup', onPointerUp);
            handleEl.removeEventListener('pointercancel', onPointerUp);
            if (onDoubleClick) {
                handleEl.removeEventListener('dblclick', onDblClick);
            }
        };
    }

    function getMyPlaylist() {
        const s = getSettings();
        if (!Array.isArray(s.immersiveMusicMyPlaylist)) {
            s.immersiveMusicMyPlaylist = [];
        }
        return s.immersiveMusicMyPlaylist;
    }

    function saveMyPlaylist(list) {
        const s = getSettings();
        s.immersiveMusicMyPlaylist = list.slice(0, 200);
        saveSettings?.();
    }

    function isTrackInMyPlaylist(track) {
        if (!track) return false;
        return getMyPlaylist().some(item => item.id === track.id);
    }

    function toggleFavoriteTrack(track) {
        if (!track) return;
        const list = getMyPlaylist();
        const idx = list.findIndex(item => item.id === track.id);
        if (idx >= 0) {
            list.splice(idx, 1);
            saveMyPlaylist(list);
            globalThis.toastr?.info(`已从我的歌单移除《${track.title}》`, '声临其境', { timeOut: 1600 });
        } else {
            list.unshift(normalizeTrack(track));
            saveMyPlaylist(list);
            globalThis.toastr?.success(`已收藏到我的歌单：《${track.title}》`, '声临其境', { timeOut: 1600 });
        }
        render();
    }

    function isAmbientDockedMode() {
        const s = getSettings();
        if (normalizeSkinMode(s?.immersiveMusicSkinMode) !== 'ambient') return false;
        return normalizeAmbientDockMode(s?.immersiveMusicAmbientDock) !== 'float';
    }

    function detectHostTopBar() {
        if (typeof window === 'undefined' || typeof document === 'undefined') return null;
        const vw = window.innerWidth || 0;
        if (vw <= 0) return null;

        const isValidTopBar = (el) => {
            if (!el || el === root || root?.contains(el)) return false;
            try {
                const cs = window.getComputedStyle(el);
                if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
                if (parseFloat(cs.opacity || '1') < 0.05) return false;
                const rect = el.getBoundingClientRect();
                if (rect.width < Math.min(180, vw * 0.32)) return false;
                if (rect.height < 12 || rect.height > 96) return false;
                // 兼容尚未下推（top≈0）与已被微条下推 22px（top≈22）两种状态，同时排除全屏上收隐藏（bottom<=4）
                if (rect.bottom <= 4 || rect.top > 42 || rect.bottom > 116) return false;
                return { el, top: Math.round(rect.top), bottom: Math.round(rect.bottom), height: Math.round(rect.height) };
            } catch {
                return null;
            }
        };

        // 优先检测 SillyTavern 原生顶栏容器
        const prioritySelectors = ['#top-bar', '#top-settings-holder'];
        for (const sel of prioritySelectors) {
            const found = isValidTopBar(document.querySelector(sel));
            if (found) return found;
        }

        // 兜底检测自定义美化主题的固定/粘性顶栏（如独立 header / topbar）
        const candidates = document.querySelectorAll('header, [id*="top-bar"], [id*="topbar"], [class*="top-bar"], [class*="topbar"], [class*="header-bar"]');
        for (const el of candidates) {
            const cs = window.getComputedStyle(el);
            if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
            const found = isValidTopBar(el);
            if (found) return found;
        }
        return null;
    }

    function computeAmbientDockTopPx() {
        // 贴顶态始终固定在屏幕最顶端 0px（歌词在酒馆顶栏上方），确保全屏隐藏顶栏时上方绝不留空隙
        return { top: 0, hostTopBar: detectHostTopBar() };
    }

    function clampPositionToViewport() {
        if (!root || typeof window === 'undefined') return;
        const s = getSettings();
        const skin = normalizeSkinMode(s?.immersiveMusicSkinMode);

        // 贴顶通栏模式：始终 0px 贴死屏幕最顶边，并智能把可见的酒馆顶栏与阅读区整体下推 22px
        if (skin === 'ambient' && isAmbientDockedMode()) {
            root.classList.add('is-amb-docked');
            root.style.left = '0px';
            root.style.top = '0px';
            syncAmbientDockPush();
            return;
        }

        root.classList.remove('is-amb-docked');
        clearAmbientDockPush();

        const rect = root.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const w = rect.width || 220;
        const h = rect.height || 56;
        const isAmbient = skin === 'ambient';
        const minX = isAmbient ? 0 : 8;
        const minY = isAmbient ? 0 : 8;
        const maxX = Math.max(minX, vw - w - (isAmbient ? 0 : 8));
        const maxY = Math.max(minY, vh - h - (isAmbient ? 4 : 8));

        if (lastPos.x === null || lastPos.y === null) {
            if (
                Number.isFinite(s.immersiveMusicPlayerX)
                && Number.isFinite(s.immersiveMusicPlayerY)
                && s.immersiveMusicPlayerX >= 0
                && s.immersiveMusicPlayerY >= 0
            ) {
                lastPos.x = s.immersiveMusicPlayerX;
                lastPos.y = s.immersiveMusicPlayerY;
            } else {
                lastPos.x = isAmbient ? Math.round((vw - w) / 2) : Math.max(12, vw - w - 18);
                lastPos.y = isAmbient ? 0 : Math.max(56, vh - h - 84);
            }
        }
        const x = Math.max(minX, Math.min(maxX, lastPos.x));
        const y = Math.max(minY, Math.min(maxY, lastPos.y));
        lastPos = { x, y };
        root.style.left = `${Math.round(x)}px`;
        root.style.top = `${Math.round(y)}px`;
    }

    function attachDockedBarDragToDetach(handleEl) {
        if (!handleEl || !root) return;
        let dragging = false;
        let startY = 0;

        const onPointerDown = (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            if (e.target.closest('button, input, select, textarea, a')) return;
            dragging = true;
            startY = e.clientY;
            handleEl.setPointerCapture?.(e.pointerId);
        };

        const onPointerMove = (e) => {
            if (!dragging || !root) return;
            const dy = e.clientY - startY;
            // 向下拖拽超过 24px 时顺滑脱离顶边切换为自由悬浮微条
            if (dy > 24) {
                dragging = false;
                handleEl.releasePointerCapture?.(e.pointerId);
                const s = getSettings();
                s.immersiveMusicAmbientDock = 'float';
                const vw = window.innerWidth || 360;
                lastPos = {
                    x: Math.max(0, Math.round((vw - Math.min(326, vw - 16)) / 2)),
                    y: Math.max(0, Math.round(e.clientY - 12)),
                };
                s.immersiveMusicPlayerX = lastPos.x;
                s.immersiveMusicPlayerY = lastPos.y;
                saveSettings?.();
                onAmbientSettingsChange?.();
                render();
            }
        };

        const onPointerUp = (e) => {
            if (!dragging) return;
            dragging = false;
            handleEl.releasePointerCapture?.(e.pointerId);
        };

        handleEl.addEventListener('pointerdown', onPointerDown);
        handleEl.addEventListener('pointermove', onPointerMove);
        handleEl.addEventListener('pointerup', onPointerUp);
        handleEl.addEventListener('pointercancel', onPointerUp);

        const prevCleanup = dragCleanup;
        dragCleanup = () => {
            prevCleanup?.();
            handleEl.removeEventListener('pointerdown', onPointerDown);
            handleEl.removeEventListener('pointermove', onPointerMove);
            handleEl.removeEventListener('pointerup', onPointerUp);
            handleEl.removeEventListener('pointercancel', onPointerUp);
        };
    }

    function attachDragBehavior(handleEl, { onTap = null } = {}) {
        if (!handleEl || !root) return;
        let dragging = false;
        let moved = false;
        let startX = 0;
        let startY = 0;
        let originLeft = 0;
        let originTop = 0;

        const onPointerDown = (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            if (e.target.closest('button, input, select, textarea, a')) return;
            dragging = true;
            moved = false;
            startX = e.clientX;
            startY = e.clientY;
            const rect = root.getBoundingClientRect();
            originLeft = rect.left;
            originTop = rect.top;
            handleEl.setPointerCapture?.(e.pointerId);
        };

        const onPointerMove = (e) => {
            if (!dragging || !root) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            if (!moved && Math.hypot(dx, dy) > 6) {
                moved = true;
            }
            if (!moved) return;
            const rect = root.getBoundingClientRect();
            const isAmbient = normalizeSkinMode(getSettings()?.immersiveMusicSkinMode) === 'ambient';
            const minX = isAmbient ? 0 : 8;
            const minY = isAmbient ? 0 : 8;
            const maxX = Math.max(minX, window.innerWidth - rect.width - (isAmbient ? 0 : 8));
            const maxY = Math.max(minY, window.innerHeight - rect.height - (isAmbient ? 4 : 8));
            let nextX = Math.max(minX, Math.min(maxX, originLeft + dx));
            const nextY = Math.max(minY, Math.min(maxY, originTop + dy));
            // 情景微条靠近视口水平中线（±9px）时提供柔和居中轻磁吸，方便对齐聊天阅读栏中轴
            if (isAmbient) {
                const centerX = (window.innerWidth - rect.width) / 2;
                if (Math.abs(nextX - centerX) < 9) {
                    nextX = Math.max(minX, Math.min(maxX, centerX));
                }
            }
            lastPos.x = nextX;
            lastPos.y = nextY;
            root.style.left = `${Math.round(lastPos.x)}px`;
            root.style.top = `${Math.round(lastPos.y)}px`;
            syncAmbientPopoverFlip();
        };

        const onPointerUp = (e) => {
            if (!dragging) return;
            dragging = false;
            handleEl.releasePointerCapture?.(e.pointerId);
            if (moved) {
                const s = getSettings();
                const isAmbient = normalizeSkinMode(s?.immersiveMusicSkinMode) === 'ambient';
                if (isAmbient) {
                    const hostTopBar = detectHostTopBar();
                    const snapAnchorY = hostTopBar ? hostTopBar.bottom : 0;
                    // 拖至屏幕顶边或宿主顶栏底边 14px 内松手：自动磁吸切换为实色满宽贴顶通栏态
                    if (lastPos.y <= 14 || (hostTopBar && Math.abs(lastPos.y - snapAnchorY) <= 14)) {
                        s.immersiveMusicAmbientDock = 'dock_auto';
                        saveSettings?.();
                        onAmbientSettingsChange?.();
                        render();
                        return;
                    }
                }
                s.immersiveMusicPlayerX = Math.round(lastPos.x);
                s.immersiveMusicPlayerY = Math.round(lastPos.y);
                saveSettings?.();
            } else if (typeof onTap === 'function') {
                onTap();
            }
        };

        handleEl.addEventListener('pointerdown', onPointerDown);
        handleEl.addEventListener('pointermove', onPointerMove);
        handleEl.addEventListener('pointerup', onPointerUp);
        handleEl.addEventListener('pointercancel', onPointerUp);

        const prevCleanup = dragCleanup;
        dragCleanup = () => {
            prevCleanup?.();
            handleEl.removeEventListener('pointerdown', onPointerDown);
            handleEl.removeEventListener('pointermove', onPointerMove);
            handleEl.removeEventListener('pointerup', onPointerUp);
            handleEl.removeEventListener('pointercancel', onPointerUp);
        };
    }

    function cacheMatchedTrackBack(originalTrackId, matchedTrack) {
        if (!matchedTrack) return;
        const applyEnrich = (item) => ({
            ...item,
            source: matchedTrack.source,
            songId: matchedTrack.songId,
            artist: item.artist && item.artist !== '未知歌手' ? item.artist : matchedTrack.artist,
            album: item.album || matchedTrack.album,
            cover: item.cover || matchedTrack.cover,
            url: matchedTrack.url || item.url,
            lrcUrl: matchedTrack.lrcUrl || item.lrcUrl,
        });

        const qIdx = queue.findIndex(t => t.id === originalTrackId);
        if (qIdx >= 0) {
            queue[qIdx] = normalizeTrack(applyEnrich(queue[qIdx])) || queue[qIdx];
        }
        const mine = getMyPlaylist();
        const mIdx = mine.findIndex(t => t.id === originalTrackId);
        if (mIdx >= 0) {
            mine[mIdx] = normalizeTrack(applyEnrich(mine[mIdx])) || mine[mIdx];
            saveMyPlaylist(mine);
        }
    }

    function requestLyricInBackground(trackForLyric, token) {
        if (!trackForLyric) return Promise.resolve('');
        if (!['netease', 'tencent', 'meting'].includes(trackForLyric.source) && !trackForLyric.lrcUrl) {
            return Promise.resolve(trackForLyric.lrc || '');
        }
        const s = getSettings();
        const promise = fetchOnlineSongLyric({
            mode: s.immersiveMusicApiMode,
            baseUrl: s.immersiveMusicApiBaseUrl,
            track: trackForLyric,
            cookie: s.immersiveMusicNeteaseCookie,
            realIpEnabled: s.immersiveMusicRealIpEnabled !== false,
        }).then((lyricRes) => {
            const lrcText = typeof lyricRes === 'string' ? lyricRes : String(lyricRes?.lrc || '');
            const tlyricText = typeof lyricRes === 'string' ? '' : String(lyricRes?.tlyric || '');
            if (token !== playbackSessionToken || !currentTrack || !lrcText) return '';
            currentTrack.lrc = lrcText;
            currentTrack.tlyric = tlyricText;
            if (currentIndex >= 0 && queue[currentIndex] && queue[currentIndex].id === currentTrack.id) {
                queue[currentIndex].lrc = lrcText;
                queue[currentIndex].tlyric = tlyricText;
            }
            parsedLyrics = parseLrcLyrics(lrcText, tlyricText);
            activeLyricIndex = findActiveLyricIndex(parsedLyrics, audio.currentTime);
            render();
            emitStateChange();
            return lrcText;
        }).catch(() => '').finally(() => {
            if (pendingLyricPromises.get(token) === promise) {
                pendingLyricPromises.delete(token);
            }
        });
        pendingLyricPromises.set(token, promise);
        return promise;
    }

    async function tryStartCandidateUrl(url, { autoPlay = true, token } = {}) {
        if (!url || token !== playbackSessionToken) return false;
        const s = getSettings();
        audio.volume = clampVolume(s.immersiveMusicVolume);
        audio.src = url;
        audio.load();
        if (autoPlay) {
            try {
                await audio.play();
                if (token !== playbackSessionToken) return false;
                isPlaying = true;
            } catch (err) {
                if (err?.name === 'NotAllowedError') {
                    // 移动端 WebView 手势门控拦截自动播放时保留已就绪的音源，不误判为坏链
                    isPlaying = false;
                    return true;
                }
                throw err;
            }
        } else {
            isPlaying = false;
        }
        return true;
    }

    async function handlePlaybackChannelFailover(token) {
        if (token !== playbackSessionToken || !currentTrack) return false;
        if (currentTrack.source === 'companion' || currentTrack.source === 'local') {
            return false;
        }

        // 1. 优先尝试当前曲目的下一个备用节点
        while (pendingPlayCandidates.length > 0) {
            const nextUrl = pendingPlayCandidates.shift();
            if (!nextUrl) continue;
            try {
                const ok = await tryStartCandidateUrl(nextUrl, { autoPlay: true, token });
                if (ok) {
                    isLoadingTrack = false;
                    render();
                    emitStateChange();
                    return true;
                }
            } catch {
                // 继续尝试下一个候选直链
            }
        }

        // 2. 自动跨渠道静默换源兜底（例如网易云版权受限自动切至 QQ 渠道播放同曲）
        if (fallbackAttemptedForTrackId !== currentTrack.id) {
            fallbackAttemptedForTrackId = currentTrack.id;
            isLoadingTrack = true;
            render();
            try {
                const fb = await resolveFallbackSongUrl(currentTrack);
                if (token !== playbackSessionToken) return false;
                if (fb.fallbackTrack && !currentTrack.cover && fb.fallbackTrack.cover) {
                    currentTrack.cover = fb.fallbackTrack.cover;
                }
                if (fb.fallbackTrack && !currentTrack.lrc) {
                    requestLyricInBackground(fb.fallbackTrack, token);
                }
                const fbUrls = Array.isArray(fb.candidates) ? [...fb.candidates] : [];
                while (fbUrls.length > 0) {
                    const url = fbUrls.shift();
                    pendingPlayCandidates = [...fbUrls];
                    try {
                        const ok = await tryStartCandidateUrl(url, { autoPlay: true, token });
                        if (ok) {
                            isLoadingTrack = false;
                            render();
                            emitStateChange();
                            return true;
                        }
                    } catch {
                        // 尝试下一兜底地址
                    }
                }
            } catch {
                // 全部渠道均失败
            }
        }

        if (token === playbackSessionToken) {
            isLoadingTrack = false;
            isPlaying = false;
            render();
            emitStateChange();
            globalThis.toastr?.warning(
                `《${currentTrack.title}》暂时无法播放，已自动尝试所有内置渠道，可换一首或导入本地音频。`,
                '声临其境',
                { timeOut: 3200 },
            );
        }
        return false;
    }

    async function playTrackAtIndex(index, { autoPlay = true } = {}) {
        if (!Array.isArray(queue) || index < 0 || index >= queue.length) {
            return false;
        }
        const track = normalizeTrack(queue[index]);
        if (!track) return false;

        playbackSessionToken += 1;
        const token = playbackSessionToken;
        pendingPlayCandidates = [];
        fallbackAttemptedForTrackId = '';

        currentIndex = index;
        currentTrack = track;
        recordRecentTrackTitle(track);
        parsedLyrics = parseLrcLyrics(track.lrc || '', track.tlyric || '');
        activeLyricIndex = -1;
        lastLyricRenderKey = '';
        manualLyricScrollPauseUntil = 0;
        isLoadingTrack = true;
        render();

        const s = getSettings();
        // 外置伴侣模式：不触发浏览器音频播放，仅加载曲目与歌词供剧情融入
        if (track.source === 'companion') {
            audio.pause();
            audio.removeAttribute('src');
            audio.load();
            isLoadingTrack = false;
            isPlaying = true;
            render();
            emitStateChange();
            return true;
        }

        try {
            let candidates = [];
            let trackForLyric = track;

            if (track.source === 'local') {
                const localUrl = await getLocalAudioBlobUrl(track.localKey);
                if (!localUrl) {
                    throw new Error('本机未找到该本地音频文件（可能已清除缓存）。');
                }
                candidates = [localUrl];
            } else {
                const resolved = await resolveOnlineSongCandidates({
                    mode: s.immersiveMusicApiMode,
                    baseUrl: s.immersiveMusicApiBaseUrl,
                    track,
                    quality: s.immersiveMusicQuality,
                    cookie: s.immersiveMusicNeteaseCookie,
                    realIpEnabled: s.immersiveMusicRealIpEnabled !== false,
                });
                if (token !== playbackSessionToken) return false;

                candidates = Array.isArray(resolved.candidates) ? [...resolved.candidates] : [];
                if (resolved.matchedTrack) {
                    // 文本清单导入的曲目首次播放匹配成功后回填封面/ID，下次点击秒播
                    cacheMatchedTrackBack(track.id, resolved.matchedTrack);
                    trackForLyric = resolved.matchedTrack;
                    if (!currentTrack.cover && resolved.matchedTrack.cover) {
                        currentTrack.cover = resolved.matchedTrack.cover;
                    }
                    if ((!currentTrack.artist || currentTrack.artist === '未知歌手') && resolved.matchedTrack.artist) {
                        currentTrack.artist = resolved.matchedTrack.artist;
                    }
                    currentTrack.source = resolved.matchedTrack.source;
                    currentTrack.songId = resolved.matchedTrack.songId;
                }
            }

            // 异步拉取同步歌词（不阻塞开播）
            requestLyricInBackground(trackForLyric, token);

            if (candidates.length === 0) {
                return await handlePlaybackChannelFailover(token);
            }

            const firstUrl = candidates.shift();
            pendingPlayCandidates = candidates;
            isLoadingTrack = false;

            try {
                await tryStartCandidateUrl(firstUrl, { autoPlay, token });
                if (token !== playbackSessionToken) return false;
                render();
                emitStateChange();
                return true;
            } catch {
                // 首个直链播放报错时自动无缝切换备用节点或跨渠道换源
                if (autoPlay) {
                    return await handlePlaybackChannelFailover(token);
                }
                return false;
            }
        } catch (error) {
            if (token !== playbackSessionToken) return false;
            if (track.source !== 'local' && autoPlay) {
                return await handlePlaybackChannelFailover(token);
            }
            isLoadingTrack = false;
            isPlaying = false;
            render();
            emitStateChange();
            globalThis.toastr?.warning(error?.message || `播放《${track.title}》失败`, '声临其境', { timeOut: 3200 });
            return false;
        }
    }

    async function togglePlayPause() {
        if (!currentTrack) {
            if (queue.length > 0) {
                await playTrackAtIndex(0, { autoPlay: true });
            } else {
                const mine = getMyPlaylist();
                if (mine.length > 0) {
                    queue = mine.map(normalizeTrack).filter(Boolean);
                    await playTrackAtIndex(0, { autoPlay: true });
                } else {
                    setSkinMode('full');
                    activeDrawerTab = 'search';
                    render();
                }
            }
            return;
        }

        if (currentTrack.source === 'companion') {
            isPlaying = !isPlaying;
            render();
            emitStateChange();
            return;
        }

        if (audio.paused) {
            try {
                if (!audio.src) {
                    await playTrackAtIndex(currentIndex >= 0 ? currentIndex : 0, { autoPlay: true });
                    return;
                }
                await audio.play();
                isPlaying = true;
            } catch (error) {
                globalThis.toastr?.warning(error?.message || '音频播放失败', '声临其境');
                isPlaying = false;
            }
        } else {
            audio.pause();
            isPlaying = false;
        }
        render();
        emitStateChange();
    }

    function playNext(step = 1) {
        if (queue.length === 0) return;
        const mode = normalizePlayMode(getSettings().immersiveMusicPlayMode);
        let nextIdx = currentIndex;
        if (mode === 'shuffle' && queue.length > 1) {
            do {
                nextIdx = Math.floor(Math.random() * queue.length);
            } while (nextIdx === currentIndex);
        } else {
            nextIdx = (currentIndex + step + queue.length) % queue.length;
        }
        void playTrackAtIndex(nextIdx, { autoPlay: true });
    }

    function setSkinMode(nextMode) {
        const s = getSettings();
        s.immersiveMusicSkinMode = normalizeSkinMode(nextMode);
        if (s.immersiveMusicSkinMode !== 'ambient') {
            ambientPopoverOpen = false;
            ambientDrawerOpen = false;
            stopAmbientFxLoop();
            clearAmbientDockPush();
            teardownAmbientThemeObserver();
        }
        manualLyricScrollPauseUntil = 0;
        saveSettings?.();
        onAmbientSettingsChange?.();
        render();
        clampPositionToViewport();
    }

    function cycleSkinMode() {
        const order = ['pill', 'vinyl', 'lyrics', 'ambient', 'full'];
        const cur = normalizeSkinMode(getSettings().immersiveMusicSkinMode);
        const next = order[(order.indexOf(cur) + 1) % order.length];
        setSkinMode(next);
    }

    function clearAmbientDockPush() {
        if (typeof document === 'undefined') return;
        document.getElementById(PLAYER_DOCK_PUSH_STYLE_ID)?.remove();
    }

    function createsFixedContainingBlock(cs) {
        if (!cs) return false;
        const hasVal = v => Boolean(v && v !== 'none');
        if (hasVal(cs.transform) || hasVal(cs.filter) || hasVal(cs.perspective)) return true;
        if (hasVal(cs.backdropFilter) || hasVal(cs.webkitBackdropFilter)) return true;
        const contain = String(cs.contain || '');
        if (contain.includes('paint') || contain.includes('layout') || contain.includes('strict') || contain.includes('content')) {
            return true;
        }
        const willChange = String(cs.willChange || '');
        return /(?:^|,\s*)(?:transform|filter|perspective|backdrop-filter)(?:$|,|\s)/.test(willChange);
    }

    function syncAmbientDockPush() {
        if (typeof document === 'undefined' || typeof window === 'undefined') return;
        const s = getSettings();
        const skin = normalizeSkinMode(s?.immersiveMusicSkinMode);
        if (skin !== 'ambient' || !isAmbientDockedMode() || s?.immersiveMusicAmbientPushChat === false) {
            clearAmbientDockPush();
            return;
        }

        // 先同步移除旧下推样式以读取宿主最真实的自然布局位置（同时识别全屏隐藏顶栏状态，避免累加偏移）
        clearAmbientDockPush();

        const pushPx = AMBIENT_DOCK_BAR_HEIGHT;
        const vw = window.innerWidth || 0;
        const vh = window.innerHeight || 0;
        const cssRules = [];

        const inspectNaturalTopBar = (el) => {
            if (!el || el === root || root?.contains(el)) return null;
            const cs = window.getComputedStyle(el);
            if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return null;
            if (parseFloat(cs.opacity || '1') < 0.05) return null;
            const rect = el.getBoundingClientRect();
            // 全屏隐藏顶栏时（height:0、top:-40px 或 translateY(-100%)），rect.bottom <= 4，此时绝不下推以免把隐藏顶栏推出半截
            if (rect.width < Math.min(160, vw * 0.28) || rect.height < 10) return null;
            if (rect.bottom <= 4 || rect.top > 36) return null;
            return { el, cs, rect };
        };

        const buildPushRuleForBar = (selector, info) => {
            const pos = info.cs.position;
            if (pos === 'fixed' || pos === 'sticky' || pos === 'absolute') {
                const baseTop = parseFloat(info.cs.top);
                if (Number.isFinite(baseTop)) {
                    return `${selector} { top: ${Math.round(baseTop + pushPx)}px !important; }`;
                }
            }
            const baseMarginTop = parseFloat(info.cs.marginTop || '0') || 0;
            return `${selector} { margin-top: ${Math.round(baseMarginTop + pushPx)}px !important; }`;
        };

        const topBarEl = document.getElementById('top-bar');
        const topHolderEl = document.getElementById('top-settings-holder');
        const topBarInfo = inspectNaturalTopBar(topBarEl);
        const topHolderInfo = (topHolderEl && (!topBarEl || !topBarEl.contains(topHolderEl)))
            ? inspectNaturalTopBar(topHolderEl)
            : null;

        let naturalTopChromeBottom = 0;

        if (topBarInfo) {
            cssRules.push(buildPushRuleForBar('#top-bar', topBarInfo));
            naturalTopChromeBottom = Math.max(naturalTopChromeBottom, topBarInfo.rect.bottom);
        }
        if (topHolderInfo) {
            cssRules.push(buildPushRuleForBar('#top-settings-holder', topHolderInfo));
            naturalTopChromeBottom = Math.max(naturalTopChromeBottom, topHolderInfo.rect.bottom);

            // 若 #top-settings-holder 未创建 fixed 包含块，则其内部展开抽屉（如用户设置 .drawer-content）是相对视口 fixed 的，需同步下移 22px
            const sampleDrawer = topHolderEl.querySelector(':scope > .drawer > .drawer-content')
                || topHolderEl.querySelector('.drawer-content');
            if (sampleDrawer) {
                const drawerCs = window.getComputedStyle(sampleDrawer);
                if (drawerCs.position === 'fixed' && !createsFixedContainingBlock(topHolderInfo.cs)) {
                    const baseDrawerMargin = parseFloat(drawerCs.marginTop || '0') || 0;
                    const safeDrawerMaxCut = Math.max(48, Math.round(naturalTopChromeBottom + pushPx + 6));
                    cssRules.push(
                        `#top-settings-holder > .drawer > .drawer-content { margin-top: ${Math.round(baseDrawerMargin + pushPx)}px !important; max-height: calc(100dvh - ${safeDrawerMaxCut}px) !important; }`,
                    );
                }
            }
        }

        // 兼容部分美化主题自建的独立 fixed 顶栏（仅当原生顶栏不存在时）
        if (!topBarInfo && !topHolderInfo) {
            const customHeaders = document.querySelectorAll('header[id], [id*="top-bar"], [id*="topbar"]');
            for (const cand of customHeaders) {
                if (cand.id === 'top-bar' || cand.id === 'top-settings-holder' || cand === root || root?.contains(cand)) continue;
                const candCs = window.getComputedStyle(cand);
                if (candCs.position !== 'fixed' && candCs.position !== 'sticky') continue;
                const info = inspectNaturalTopBar(cand);
                if (info && cand.id && /^[A-Za-z0-9_-]+$/.test(cand.id)) {
                    cssRules.push(buildPushRuleForBar(`#${cand.id}`, info));
                    naturalTopChromeBottom = Math.max(naturalTopChromeBottom, info.rect.bottom);
                    break;
                }
            }
        }

        // 左右侧固定导航抽屉（若处于顶栏下方视口固定定位，同步下移并收缩最大高度防止底部被裁）
        if (naturalTopChromeBottom > 0) {
            for (const navId of ['left-nav-panel', 'right-nav-panel']) {
                const navEl = document.getElementById(navId);
                if (!navEl) continue;
                const navCs = window.getComputedStyle(navEl);
                if (navCs.position !== 'fixed') continue;
                const baseNavTop = parseFloat(navCs.top);
                if (Number.isFinite(baseNavTop) && baseNavTop >= 0 && baseNavTop <= naturalTopChromeBottom + 16) {
                    const nextNavTop = Math.round(baseNavTop + pushPx);
                    cssRules.push(
                        `#${navId} { top: ${nextNavTop}px !important; max-height: calc(100dvh - ${nextNavTop}px) !important; }`,
                    );
                }
            }
        }

        // 实际占用顶区底边：顶栏可见时为 (原顶栏底边 + 22px)，全屏隐藏顶栏时仅为微条自身的 22px
        const effectiveChromeBottom = naturalTopChromeBottom > 0
            ? Math.round(naturalTopChromeBottom + pushPx)
            : pushPx;

        const chatEl = document.getElementById('chat');
        const sheldEl = document.getElementById('sheld');

        if (sheldEl) {
            const sheldCs = window.getComputedStyle(sheldEl);
            const sheldRect = sheldEl.getBoundingClientRect();
            const isSheldPositionedBelowTop = sheldRect.top >= 12;

            if (isSheldPositionedBelowTop) {
                const deltaSheld = Math.max(0, Math.min(48, Math.ceil(effectiveChromeBottom - sheldRect.top)));
                if (deltaSheld > 0) {
                    if (sheldCs.position === 'fixed' || sheldCs.position === 'absolute') {
                        const baseSheldTop = Number.isFinite(parseFloat(sheldCs.top))
                            ? parseFloat(sheldCs.top)
                            : sheldRect.top;
                        const nextSheldTop = Math.round(baseSheldTop + deltaSheld);
                        const bottomGap = vh > 0 ? Math.max(0, Math.round(vh - sheldRect.bottom)) : 0;
                        cssRules.push(
                            `#sheld { top: ${nextSheldTop}px !important; height: calc(100dvh - ${nextSheldTop + bottomGap}px) !important; max-height: calc(100dvh - ${nextSheldTop}px) !important; }`,
                        );
                    } else {
                        const origPadTop = parseFloat(sheldCs.paddingTop || '0') || 0;
                        cssRules.push(
                            `#sheld { padding-top: ${Math.round(origPadTop + deltaSheld)}px !important; box-sizing: border-box !important; }`,
                        );
                    }
                }
            } else if (chatEl) {
                // 全屏沉浸底板（#sheld 从 top:0 铺满 100dvh，顶栏浮于其上）：只为 #chat 增加 padding-top，绝不把底部发送栏挤出屏幕
                const chatCs = window.getComputedStyle(chatEl);
                const chatRect = chatEl.getBoundingClientRect();
                const origChatPadTop = parseFloat(chatCs.paddingTop || '0') || 0;
                const naturalFirstLineTop = chatRect.top + origChatPadTop;
                const deltaChat = Math.max(0, Math.min(64, Math.ceil(effectiveChromeBottom - naturalFirstLineTop)));
                if (deltaChat > 0) {
                    cssRules.push(
                        `#chat { padding-top: ${Math.round(origChatPadTop + deltaChat)}px !important; box-sizing: border-box !important; }`,
                    );
                }
            }
        } else if (chatEl) {
            const chatCs = window.getComputedStyle(chatEl);
            const chatRect = chatEl.getBoundingClientRect();
            const origChatPadTop = parseFloat(chatCs.paddingTop || '0') || 0;
            const deltaChat = Math.max(0, Math.min(64, Math.ceil(effectiveChromeBottom - (chatRect.top + origChatPadTop))));
            if (deltaChat > 0) {
                cssRules.push(
                    `#chat { padding-top: ${Math.round(origChatPadTop + deltaChat)}px !important; box-sizing: border-box !important; }`,
                );
            }
        }

        if (cssRules.length === 0) return;

        const style = document.createElement('style');
        style.id = PLAYER_DOCK_PUSH_STYLE_ID;
        style.textContent = cssRules.join('\n');
        document.head.appendChild(style);
    }

    function parseCssRgba(str) {
        const raw = String(str || '').trim();
        if (!raw || raw === 'transparent' || raw === 'none') return null;
        const rgbMatch = raw.match(/rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i);
        if (rgbMatch) {
            let a = 1;
            if (rgbMatch[4] !== undefined) {
                a = rgbMatch[4].endsWith('%') ? parseFloat(rgbMatch[4]) / 100 : parseFloat(rgbMatch[4]);
            }
            return [
                Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1])))),
                Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2])))),
                Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3])))),
                Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 1,
            ];
        }
        const hexMatch = raw.match(/^#([0-9a-f]{3,8})$/i);
        if (hexMatch) {
            const h = hexMatch[1];
            if (h.length === 3 || h.length === 4) {
                const r = parseInt(h[0] + h[0], 16);
                const g = parseInt(h[1] + h[1], 16);
                const b = parseInt(h[2] + h[2], 16);
                const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1;
                return [r, g, b, a];
            }
            if (h.length === 6 || h.length === 8) {
                const r = parseInt(h.slice(0, 2), 16);
                const g = parseInt(h.slice(2, 4), 16);
                const b = parseInt(h.slice(4, 6), 16);
                const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
                return [r, g, b, a];
            }
        }
        return null;
    }

    function compositeRgbaOverRgb(fg, bgRgb) {
        if (!fg) return bgRgb;
        const a = fg[3] ?? 1;
        if (a >= 0.99) return [fg[0], fg[1], fg[2]];
        return [
            Math.round(fg[0] * a + bgRgb[0] * (1 - a)),
            Math.round(fg[1] * a + bgRgb[1] * (1 - a)),
            Math.round(fg[2] * a + bgRgb[2] * (1 - a)),
        ];
    }

    function getRgbLuminance([r, g, b]) {
        return 0.299 * r + 0.587 * g + 0.114 * b;
    }

    function shiftRgbTone([r, g, b], delta) {
        return [
            Math.max(0, Math.min(255, Math.round(r + delta))),
            Math.max(0, Math.min(255, Math.round(g + delta))),
            Math.max(0, Math.min(255, Math.round(b + delta))),
        ];
    }

    /**
     * 100% 跟随当前酒馆美化采样真实配色（非阅读 UI 实底 / 文字 / 细分隔线 / 点缀色）。
     * 通过逐层合成半透明背景到真实底层，杜绝深色主题被半透明白蒙层误判为浅色导致黑底黑字。
     */
    function sampleHostThemePalette(hostTopBar = null) {
        const fallbackDark = {
            chromeRgb: [33, 32, 31],
            inkRgb: [226, 224, 219],
            borderCss: 'rgba(226, 224, 219, 0.14)',
            accentRgb: [194, 186, 174],
            isLight: false,
        };
        if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) {
            return fallbackDark;
        }
        try {
            const rootStyle = window.getComputedStyle(document.documentElement);
            const bodyStyle = window.getComputedStyle(document.body);
            const chatEl = document.getElementById('chat');
            const sheldEl = document.getElementById('sheld');
            const chatStyle = chatEl ? window.getComputedStyle(chatEl) : null;
            const sheldStyle = sheldEl ? window.getComputedStyle(sheldEl) : null;
            const topBarStyle = hostTopBar?.el ? window.getComputedStyle(hostTopBar.el) : null;

            const bodyTextRgba = parseCssRgba(rootStyle.getPropertyValue('--SmartThemeBodyColor'))
                || parseCssRgba(chatStyle?.color)
                || parseCssRgba(bodyStyle.color);
            const guessedDarkFromText = bodyTextRgba ? getRgbLuminance(bodyTextRgba) > 135 : true;
            let pageBaseRgb = guessedDarkFromText ? [24, 24, 26] : [248, 247, 244];

            // 逐层从底层向上合成出真实可见的阅读区实底色
            const bgLayers = [
                parseCssRgba(rootStyle.backgroundColor),
                parseCssRgba(bodyStyle.backgroundColor),
                parseCssRgba(sheldStyle?.backgroundColor),
                parseCssRgba(chatStyle?.backgroundColor),
            ];
            for (const layer of bgLayers) {
                if (layer && layer[3] > 0.04) {
                    pageBaseRgb = compositeRgbaOverRgb(layer, pageBaseRgb);
                }
            }

            // 优先直接吸取宿主非阅读 UI 顶栏/输入栏的真实底色，让贴顶条与顶栏像素级融为一体
            let chromeRgb = null;
            let matchedHostTopBarSurface = false;
            if (topBarStyle) {
                const tbBg = parseCssRgba(topBarStyle.backgroundColor);
                if (tbBg && tbBg[3] > 0.08) {
                    chromeRgb = compositeRgbaOverRgb(tbBg, pageBaseRgb);
                    matchedHostTopBarSurface = true;
                }
            }
            if (!chromeRgb) {
                const uiSelectors = ['#top-bar', '#top-settings-holder', '#form_sheld', '#send_form'];
                for (const sel of uiSelectors) {
                    const el = document.querySelector(sel);
                    if (!el) continue;
                    const bg = parseCssRgba(window.getComputedStyle(el).backgroundColor);
                    if (bg && bg[3] > 0.15) {
                        chromeRgb = compositeRgbaOverRgb(bg, pageBaseRgb);
                        break;
                    }
                }
            }
            if (!chromeRgb) {
                const smartTint = parseCssRgba(rootStyle.getPropertyValue('--SmartThemeBlurTintColor'))
                    || parseCssRgba(bodyStyle.getPropertyValue('--SmartThemeBlurTintColor'))
                    || parseCssRgba(rootStyle.getPropertyValue('--SmartThemeChatTintColor'));
                if (smartTint && smartTint[3] > 0.12) {
                    chromeRgb = compositeRgbaOverRgb(smartTint, pageBaseRgb);
                }
            }
            if (!chromeRgb) {
                chromeRgb = [...pageBaseRgb];
            }

            const pageLum = getRgbLuminance(pageBaseRgb);
            const chromeLum = getRgbLuminance(chromeRgb);
            const isLight = chromeLum > 142;

            // 无可见宿主顶栏且采到的颜色与正文底几乎无差时，微调 6~7 阶明度做出精致的“独立非阅读顶栏”质感
            if (!matchedHostTopBarSurface && Math.abs(chromeLum - pageLum) < 4) {
                chromeRgb = shiftRgbTone(chromeRgb, isLight ? -7 : 8);
            }

            const finalChromeLum = getRgbLuminance(chromeRgb);
            const finalIsLight = finalChromeLum > 142;

            // 文字色优先跟随顶栏文字色 / --SmartThemeBodyColor，并做强对比度兜底防止黑底黑字或白底白字
            let inkRgba = (topBarStyle && parseCssRgba(topBarStyle.color))
                || parseCssRgba(rootStyle.getPropertyValue('--SmartThemeBodyColor'))
                || parseCssRgba(bodyStyle.getPropertyValue('--SmartThemeBodyColor'))
                || parseCssRgba(chatStyle?.color)
                || parseCssRgba(bodyStyle.color);
            let inkRgb = inkRgba ? [inkRgba[0], inkRgba[1], inkRgba[2]] : (finalIsLight ? [44, 44, 46] : [224, 222, 218]);
            if (Math.abs(getRgbLuminance(inkRgb) - finalChromeLum) < 62) {
                inkRgb = finalIsLight ? [44, 44, 46] : [224, 222, 218];
            }

            // 分隔线优先跟随宿主顶栏底边线或 --SmartThemeBorderColor
            const borderRgba = (topBarStyle && parseCssRgba(topBarStyle.borderBottomColor))
                || parseCssRgba(rootStyle.getPropertyValue('--SmartThemeBorderColor'))
                || parseCssRgba(bodyStyle.getPropertyValue('--SmartThemeBorderColor'));
            let borderCss = `rgba(${inkRgb.join(', ')}, ${finalIsLight ? '0.13' : '0.12'})`;
            if (borderRgba && borderRgba[3] > 0.04) {
                const clampedBorderAlpha = Math.max(0.08, Math.min(0.28, borderRgba[3]));
                borderCss = `rgba(${borderRgba[0]}, ${borderRgba[1]}, ${borderRgba[2]}, ${clampedBorderAlpha.toFixed(2)})`;
            }

            // 进度丝与活跃点缀色跟随美化强调色（Quote / Em），同时提取次强调色供萤火粒子双色呼吸
            const quoteRgba = parseCssRgba(rootStyle.getPropertyValue('--SmartThemeQuoteColor'))
                || parseCssRgba(bodyStyle.getPropertyValue('--SmartThemeQuoteColor'));
            const emRgba = parseCssRgba(rootStyle.getPropertyValue('--SmartThemeEmColor'))
                || parseCssRgba(bodyStyle.getPropertyValue('--SmartThemeEmColor'))
                || parseCssRgba(rootStyle.getPropertyValue('--SmartThemeUnderlineColor'));

            const ensureGlowContrast = (rgb) => {
                if (!rgb) return inkRgb;
                let out = [rgb[0], rgb[1], rgb[2]];
                if (Math.abs(getRgbLuminance(out) - finalChromeLum) < 42) {
                    out = shiftRgbTone(out, finalIsLight ? -58 : 64);
                }
                if (Math.abs(getRgbLuminance(out) - finalChromeLum) < 34) {
                    out = inkRgb;
                }
                return out;
            };

            const primaryCand = quoteRgba || emRgba;
            const accentRgb = ensureGlowContrast(primaryCand ? [primaryCand[0], primaryCand[1], primaryCand[2]] : inkRgb);
            const secondaryCand = (emRgba && quoteRgba)
                ? [emRgba[0], emRgba[1], emRgba[2]]
                : [
                    Math.round(accentRgb[0] * 0.65 + inkRgb[0] * 0.35),
                    Math.round(accentRgb[1] * 0.65 + inkRgb[1] * 0.35),
                    Math.round(accentRgb[2] * 0.65 + inkRgb[2] * 0.35),
                ];
            const accentAltRgb = ensureGlowContrast(secondaryCand);

            return {
                chromeRgb,
                inkRgb,
                borderCss,
                accentRgb,
                accentAltRgb,
                isLight: finalIsLight,
            };
        } catch {
            return {
                ...fallbackDark,
                accentAltRgb: [226, 224, 219],
            };
        }
    }

    function teardownAmbientThemeObserver() {
        if (ambientThemeRefreshTimer) {
            clearTimeout(ambientThemeRefreshTimer);
            ambientThemeRefreshTimer = null;
        }
        if (ambientThemeObserver) {
            try {
                ambientThemeObserver.disconnect();
            } catch {
                // ignore
            }
            ambientThemeObserver = null;
        }
        if (ambientTopBarResizeObserver) {
            try {
                ambientTopBarResizeObserver.disconnect();
            } catch {
                // ignore
            }
            ambientTopBarResizeObserver = null;
        }
    }

    function setupAmbientThemeObserver() {
        if (ambientThemeObserver || typeof MutationObserver === 'undefined' || typeof document === 'undefined') {
            return;
        }
        const scheduleRefresh = () => {
            if (ambientThemeRefreshTimer) clearTimeout(ambientThemeRefreshTimer);
            ambientThemeRefreshTimer = setTimeout(() => {
                ambientThemeRefreshTimer = null;
                if (!mounted || !root || normalizeSkinMode(getSettings()?.immersiveMusicSkinMode) !== 'ambient') return;
                clampPositionToViewport();
                applyAmbientCssVariables();
                resizeAmbientCanvas();
            }, 60);
        };
        ambientThemeObserver = new MutationObserver(scheduleRefresh);
        try {
            ambientThemeObserver.observe(document.documentElement, {
                attributes: true,
                attributeFilter: ['style', 'class'],
            });
            if (document.body) {
                // 监听全屏模式 / 自动隐藏顶栏在 body 上切换 class 或 style
                ambientThemeObserver.observe(document.body, {
                    attributes: true,
                    attributeFilter: ['style', 'class'],
                });
            }
            for (const barId of ['top-bar', 'top-settings-holder']) {
                const barEl = document.getElementById(barId);
                if (barEl) {
                    ambientThemeObserver.observe(barEl, {
                        attributes: true,
                        attributeFilter: ['style', 'class', 'hidden'],
                    });
                }
            }
            const customStyleEl = document.getElementById('custom-style');
            if (customStyleEl) {
                ambientThemeObserver.observe(customStyleEl, { childList: true, characterData: true, subtree: true });
            }
            if (typeof ResizeObserver !== 'undefined') {
                ambientTopBarResizeObserver = new ResizeObserver(scheduleRefresh);
                for (const barId of ['top-bar', 'top-settings-holder']) {
                    const barEl = document.getElementById(barId);
                    if (barEl) ambientTopBarResizeObserver.observe(barEl);
                }
            }
        } catch {
            // ignore
        }
    }

    function tryExtractCoverAuraRgb(coverUrl) {
        if (!coverUrl || coverUrl.startsWith('data:image/svg+xml')) {
            activeCoverAuraRgb = '';
            return;
        }
        if (coverAuraCache.has(coverUrl)) {
            activeCoverAuraRgb = coverAuraCache.get(coverUrl) || '';
            return;
        }
        if (typeof Image === 'undefined' || typeof document === 'undefined') {
            return;
        }
        const targetTrackId = currentTrack?.id || '';
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.referrerPolicy = 'no-referrer';
        img.onload = () => {
            try {
                const c = document.createElement('canvas');
                c.width = 12;
                c.height = 12;
                const cctx = c.getContext('2d');
                if (!cctx) return;
                cctx.drawImage(img, 0, 0, 12, 12);
                const data = cctx.getImageData(0, 0, 12, 12).data;
                let rSum = 0;
                let gSum = 0;
                let bSum = 0;
                let count = 0;
                for (let i = 0; i < data.length; i += 4) {
                    if (data[i + 3] < 128) continue;
                    rSum += data[i];
                    gSum += data[i + 1];
                    bSum += data[i + 2];
                    count += 1;
                }
                if (count > 0) {
                    let r = Math.round(rSum / count);
                    let g = Math.round(gSum / count);
                    let b = Math.round(bSum / count);
                    const avg = (r + g + b) / 3;
                    if (avg < 95) {
                        const lift = 95 - avg;
                        r = Math.min(240, Math.round(r + lift * 0.85));
                        g = Math.min(240, Math.round(g + lift * 0.85));
                        b = Math.min(245, Math.round(b + lift * 0.9));
                    }
                    const rgbStr = `${r}, ${g}, ${b}`;
                    coverAuraCache.set(coverUrl, rgbStr);
                    if (currentTrack?.id === targetTrackId) {
                        activeCoverAuraRgb = rgbStr;
                        applyAmbientCssVariables();
                    }
                }
            } catch {
                coverAuraCache.set(coverUrl, '');
            }
        };
        img.onerror = () => {
            coverAuraCache.set(coverUrl, '');
        };
        img.src = coverUrl;
    }

    function syncAmbientPopoverFlip() {
        if (!root || typeof window === 'undefined') return;
        const rect = root.getBoundingClientRect();
        const pop = root.querySelector('.bbt-im-amb-pop');
        if (pop) {
            pop.classList.toggle('is-flip-up', rect.bottom > window.innerHeight - 275);
        }
        const drw = root.querySelector('.bbt-im-amb-drawer');
        if (drw) {
            const docked = isAmbientDockedMode();
            drw.classList.toggle('is-flip-up', !docked && rect.bottom > window.innerHeight - 240);
        }
    }

    function computeCurrentAmbientResolved() {
        const s = getSettings();
        const activeLine = activeLyricIndex >= 0 ? parsedLyrics[activeLyricIndex]?.text || '' : '';
        return resolveAmbientEffect({
            fxMode: s.immersiveMusicAmbientFx,
            moodLabel: activeMoodLabel,
            trackTitle: currentTrack?.title || '',
            lyricText: activeLine,
        });
    }

    function hslToRgbComma(hDeg, sNorm, lNorm) {
        const h = (((hDeg % 360) + 360) % 360) / 360;
        const s = Math.max(0, Math.min(1, sNorm));
        const l = Math.max(0, Math.min(1, lNorm));
        if (s === 0) {
            const gray = Math.round(l * 255);
            return `${gray}, ${gray}, ${gray}`;
        }
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        const hue2rgb = (tVal) => {
            let t = tVal;
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1 / 6) return p + (q - p) * 6 * t;
            if (t < 1 / 2) return q;
            if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
            return p;
        };
        const r = Math.round(hue2rgb(h + 1 / 3) * 255);
        const g = Math.round(hue2rgb(h) * 255);
        const b = Math.round(hue2rgb(h - 1 / 3) * 255);
        return `${r}, ${g}, ${b}`;
    }

    function estimateRadioTempoBpm() {
        if (!Array.isArray(parsedLyrics) || parsedLyrics.length < 4) return 108;
        const center = activeLyricIndex >= 1 ? activeLyricIndex : Math.min(3, parsedLyrics.length - 1);
        const start = Math.max(1, center - 3);
        const end = Math.min(parsedLyrics.length - 1, center + 4);
        let sumGap = 0;
        let count = 0;
        for (let i = start; i <= end; i += 1) {
            const gap = (parsedLyrics[i]?.time || 0) - (parsedLyrics[i - 1]?.time || 0);
            if (gap >= 0.8 && gap <= 8.5) {
                sumGap += gap;
                count += 1;
            }
        }
        if (count === 0) return 108;
        const avgGap = sumGap / count;
        // 典型流行/电音 1 句约 4~8 拍：句距越密节奏越快（限制在 78~138 BPM 舒适视觉区间）
        const derived = 60 * (4 / Math.max(1.75, Math.min(5.2, avgGap)));
        return Math.max(78, Math.min(138, derived));
    }

    function applyAmbientCssVariables() {
        if (!root) return;
        const wrap = root.querySelector('.bbt-im-amb-wrap');
        if (!wrap) return;
        const s = getSettings();
        const docked = isAmbientDockedMode();
        const { hostTopBar } = docked ? computeAmbientDockTopPx() : { hostTopBar: detectHostTopBar() };
        const palette = sampleHostThemePalette(hostTopBar);
        ambientIsLightHost = palette.isLight;
        ambientThemeAccentRgbArr = palette.accentRgb.slice(0, 3);
        ambientThemeFireflyRgbs = [
            palette.accentRgb.join(', '),
            (palette.accentAltRgb || palette.inkRgb).join(', '),
        ];
        const coreTone = shiftRgbTone(
            palette.accentRgb,
            palette.isLight ? -24 : 46,
        );
        ambientThemeCoreRgbArr = coreTone.slice(0, 3);
        ambientThemeFireflyCoreRgb = coreTone.join(', ');

        const opacity = clampAmbientOpacity(s.immersiveMusicAmbientOpacity);
        const sidePad = clampAmbientSidePad(s.immersiveMusicAmbientSidePad);
        const density = normalizeAmbientDensity(s.immersiveMusicAmbientDensity);
        const blurPx = docked ? 0 : Math.round(opacity * 14);
        const borderAlpha = (0.08 + opacity * 0.16).toFixed(3);
        const shadowAlpha = (0.04 + opacity * 0.22).toFixed(3);
        const resolved = computeCurrentAmbientResolved();
        const auraRgb = activeCoverAuraRgb || palette.accentRgb.join(', ');

        wrap.style.setProperty('--bbt-amb-side-pad', `${sidePad}px`);
        wrap.style.setProperty('--bbt-amb-mist-mult', density === 'rich' ? '1.3' : '0.96');
        wrap.style.setProperty('--bbt-amb-chrome-bg', palette.chromeRgb.join(', '));
        wrap.style.setProperty('--bbt-amb-ink-rgb', palette.inkRgb.join(', '));
        wrap.style.setProperty('--bbt-amb-ink', `rgba(${palette.inkRgb.join(', ')}, 0.88)`);
        wrap.style.setProperty('--bbt-amb-sub', `rgba(${palette.inkRgb.join(', ')}, 0.58)`);
        wrap.style.setProperty('--bbt-amb-hairline', palette.inkRgb.join(', '));
        wrap.style.setProperty('--bbt-amb-border', palette.borderCss);
        wrap.style.setProperty('--bbt-amb-accent-rgb', palette.accentRgb.join(', '));
        wrap.style.setProperty('--bbt-amb-aura', auraRgb);
        wrap.style.setProperty('--bbt-amb-alpha', (docked ? 1 : opacity).toFixed(2));
        wrap.style.setProperty('--bbt-amb-blur', `${blurPx}px`);
        wrap.style.setProperty('--bbt-amb-border-alpha', borderAlpha);
        wrap.style.setProperty('--bbt-amb-shadow-alpha', shadowAlpha);
        wrap.style.setProperty(
            '--bbt-amb-text-shadow',
            docked || opacity >= 0.72
                ? 'none'
                : (palette.isLight ? '0 1px 4px rgba(255, 255, 255, 0.75)' : '0 1px 5px rgba(0, 0, 0, 0.5)'),
        );
        wrap.classList.toggle('is-docked', docked);
        wrap.classList.toggle('is-auto-dim', s.immersiveMusicAmbientAutoDim !== false);

        if (wrap.dataset.ambFx !== resolved.fx) {
            wrap.dataset.ambFx = resolved.fx;
        }
        const targetParticleCount = getAmbientTargetParticleCount(resolved.fx);
        if (ambientActiveFx !== resolved.fx || ambientParticles.length !== targetParticleCount) {
            ambientActiveFx = resolved.fx;
            rebuildAmbientParticles();
        }
        syncAmbientFxLoopState();
    }

    function getAmbientTargetParticleCount(fxName) {
        if (!fxName || fxName === 'off' || fxName === 'mist') return 0;
        if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
            return 0;
        }
        const density = normalizeAmbientDensity(getSettings()?.immersiveMusicAmbientDensity);
        const mult = density === 'rich' ? 1.5 : 1;
        if (fxName === 'rain') return Math.round(18 * mult);
        if (fxName === 'snow') return Math.round(14 * mult);
        if (fxName === 'petals') return Math.round(11 * mult);
        if (fxName === 'fireflies') return Math.round(12 * mult);
        if (fxName === 'radio') return 1;
        return 0;
    }

    function spawnAmbientParticle(p, randomY = false) {
        const cw = ambientCanvasSize.w;
        const ch = ambientCanvasSize.h;
        p.x = 8 + Math.random() * Math.max(40, cw - 16);
        p.y = randomY ? Math.random() * ch : -4 - Math.random() * 10;
        p.phase = Math.random() * Math.PI * 2;
        p.alpha = 0.4 + Math.random() * 0.5;

        if (ambientActiveFx === 'snow') {
            p.r = 1.1 + Math.random() * 1.85;
            p.vy = 0.34 + Math.random() * 0.46;
            p.vx = (Math.random() - 0.5) * 0.24;
            p.sway = 0.2 + Math.random() * 0.32;
        } else if (ambientActiveFx === 'rain') {
            p.len = 7 + Math.random() * 8;
            p.vy = 2.1 + Math.random() * 1.45;
            p.vx = -0.36 - Math.random() * 0.22;
            p.alpha = 0.24 + Math.random() * 0.32;
        } else if (ambientActiveFx === 'petals') {
            p.r = 2.0 + Math.random() * 1.75;
            p.vy = 0.35 + Math.random() * 0.4;
            p.vx = 0.18 + Math.random() * 0.3;
            p.rot = Math.random() * Math.PI * 2;
            p.vrot = (Math.random() - 0.5) * 0.045;
        } else if (ambientActiveFx === 'fireflies') {
            p.y = 4 + Math.random() * Math.max(20, ch - 14);
            p.r = 1.15 + Math.random() * 1.4;
            p.vx = (Math.random() - 0.5) * 0.2;
            p.vy = (Math.random() - 0.45) * 0.16;
            p.colorSlot = Math.random() < 0.64 ? 0 : 1;
        } else if (ambientActiveFx === 'radio') {
            p.freqMult = 0.75 + Math.random() * 1.15;
            p.hueOffset = (Math.random() - 0.5) * 24;
            p.energy = 0.25 + Math.random() * 0.35;
        }
        return p;
    }

    function resizeAmbientCanvas() {
        if (!root) return;
        const canvas = root.querySelector('.bbt-im-amb-canvas');
        if (!canvas || !canvas.parentElement) return;
        const rect = canvas.parentElement.getBoundingClientRect();
        const dpr = Math.min((typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1, 2);
        const w = Math.max(180, Math.round(rect.width || 330));
        const h = Math.max(30, Math.round(rect.height || 36));
        ambientCanvasSize = { w, h };
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        const ctx = canvas.getContext('2d');
        ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function rebuildAmbientParticles() {
        const count = getAmbientTargetParticleCount(ambientActiveFx);
        ambientParticles = Array.from({ length: count }, () => spawnAmbientParticle({}, true));
        ambientRipples = [];
        const canvas = root?.querySelector('.bbt-im-amb-canvas');
        const ctx = canvas?.getContext('2d');
        ctx?.clearRect(0, 0, ambientCanvasSize.w, ambientCanvasSize.h);
    }

    function stopAmbientFxLoop() {
        if (ambientFxRafId && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(ambientFxRafId);
        }
        ambientFxRafId = 0;
    }

    function tickAmbientFxFrame(now) {
        ambientFxRafId = 0;
        if (!mounted || !root || normalizeSkinMode(getSettings()?.immersiveMusicSkinMode) !== 'ambient') {
            return;
        }
        if (!isPlaying || ambientActiveFx === 'off' || ambientActiveFx === 'mist' || ambientParticles.length === 0) {
            const canvas = root.querySelector('.bbt-im-amb-canvas');
            canvas?.getContext('2d')?.clearRect(0, 0, ambientCanvasSize.w, ambientCanvasSize.h);
            return;
        }

        ambientFxRafId = requestAnimationFrame(tickAmbientFxFrame);
        if (typeof document !== 'undefined' && document.hidden) {
            return;
        }
        // 严格节流至 ~30fps（32ms 间隔），省电零卡顿
        if (now - ambientFxLastFrameAt < 32) {
            return;
        }
        ambientFxLastFrameAt = now;

        const canvas = root.querySelector('.bbt-im-amb-canvas');
        const ctx = canvas?.getContext('2d');
        if (!ctx) return;

        const cw = ambientCanvasSize.w;
        const ch = ambientCanvasSize.h;
        ctx.clearRect(0, 0, cw, ch);

        if (ambientActiveFx === 'snow') {
            const snowRgb = ambientIsLightHost ? '122, 146, 182' : '236, 244, 255';
            for (let i = 0; i < ambientParticles.length; i += 1) {
                const p = ambientParticles[i];
                p.phase += 0.035;
                p.y += p.vy;
                p.x += p.vx + Math.sin(p.phase) * p.sway;
                if (p.y > ch || p.x < 2 || p.x > cw - 2) {
                    spawnAmbientParticle(p, false);
                }
                const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 1.6);
                g.addColorStop(0, `rgba(${snowRgb}, ${p.alpha})`);
                g.addColorStop(1, `rgba(${snowRgb}, 0)`);
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.r * 1.6, 0, Math.PI * 2);
                ctx.fill();
            }
        } else if (ambientActiveFx === 'rain') {
            const rainRgb = ambientIsLightHost ? '96, 128, 172' : '186, 214, 255';
            ctx.lineWidth = 1;
            ctx.lineCap = 'round';
            for (let i = 0; i < ambientParticles.length; i += 1) {
                const p = ambientParticles[i];
                p.x += p.vx;
                p.y += p.vy;
                if (p.y < 3 && Math.random() < 0.08 && ambientRipples.length < 4) {
                    ambientRipples.push({ x: p.x, r: 1, alpha: 0.4 });
                }
                if (p.y > ch + 6 || p.x < 0) {
                    spawnAmbientParticle(p, false);
                }
                ctx.strokeStyle = `rgba(${rainRgb}, ${p.alpha})`;
                ctx.beginPath();
                ctx.moveTo(p.x, p.y);
                ctx.lineTo(p.x + p.vx * 2.1, p.y + p.len);
                ctx.stroke();
            }
            for (let j = ambientRipples.length - 1; j >= 0; j -= 1) {
                const rp = ambientRipples[j];
                rp.r += 0.42;
                rp.alpha -= 0.028;
                if (rp.alpha <= 0) {
                    ambientRipples.splice(j, 1);
                    continue;
                }
                ctx.strokeStyle = `rgba(${rainRgb}, ${rp.alpha})`;
                ctx.beginPath();
                ctx.ellipse(rp.x, 1.5, rp.r * 1.9, rp.r * 0.55, 0, 0, Math.PI * 2);
                ctx.stroke();
            }
        } else if (ambientActiveFx === 'petals') {
            for (let i = 0; i < ambientParticles.length; i += 1) {
                const p = ambientParticles[i];
                p.phase += 0.04;
                p.rot += p.vrot;
                p.y += p.vy;
                p.x += p.vx + Math.sin(p.phase) * 0.28;
                if (p.y > ch || p.x > cw - 2) {
                    spawnAmbientParticle(p, false);
                }
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot);
                ctx.fillStyle = ambientIsLightHost
                    ? `rgba(210, 122, 148, ${p.alpha * 0.85})`
                    : `rgba(246, 194, 210, ${p.alpha * 0.85})`;
                ctx.beginPath();
                ctx.ellipse(0, 0, p.r * 1.25, p.r * 0.62, 0, 0, Math.PI * 2);
                ctx.fill();
                ctx.restore();
            }
        } else if (ambientActiveFx === 'fireflies') {
            // 萤火 100% 跟随当前酒馆美化的主/次强调色呼吸闪烁
            for (let i = 0; i < ambientParticles.length; i += 1) {
                const p = ambientParticles[i];
                p.phase += 0.05;
                p.x += p.vx + Math.cos(p.phase * 0.7) * 0.14;
                p.y += p.vy + Math.sin(p.phase) * 0.12;
                if (p.x < 6 || p.x > cw - 6 || p.y < 2 || p.y > ch - 4) {
                    spawnAmbientParticle(p, true);
                }
                const fireRgb = ambientThemeFireflyRgbs[p.colorSlot || 0] || ambientThemeFireflyRgbs[0];
                const glowAlpha = (0.24 + (Math.sin(p.phase) * 0.5 + 0.5) * 0.72) * p.alpha;
                const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 2.9);
                g.addColorStop(0, `rgba(${ambientThemeFireflyCoreRgb}, ${Math.min(1, glowAlpha * 0.95)})`);
                g.addColorStop(0.32, `rgba(${fireRgb}, ${glowAlpha * 0.86})`);
                g.addColorStop(1, `rgba(${fireRgb}, 0)`);
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.r * 2.9, 0, Math.PI * 2);
                ctx.fill();
            }
        } else if (ambientActiveFx === 'radio') {
            // 律动电台：机箱 ARGB 连绵流光导光条（无缝全宽流淌，无竖条断层；支持七彩流光 / 跟随当前美化单色）
            radioLyricPulse *= 0.89;
            const songSec = (Number.isFinite(audio.currentTime) && audio.currentTime > 0)
                ? audio.currentTime
                : (now * 0.001);
            const bpm = estimateRadioTempoBpm();
            const beatOmega = songSec * (bpm / 60) * Math.PI * 2;
            const bassKick = Math.pow(0.5 + 0.5 * Math.sin(beatOmega), 2.0);
            const midPulse = Math.pow(0.5 + 0.5 * Math.sin(beatOmega * 2 + 1.15), 1.7);
            const globalBeat = Math.min(1, 0.3 + bassKick * 0.42 + midPulse * 0.18 + radioLyricPulse * 0.32);

            const sCur = getSettings();
            const isRich = normalizeAmbientDensity(sCur?.immersiveMusicAmbientDensity) === 'rich';
            const radioColorMode = normalizeAmbientRadioColor(sCur?.immersiveMusicAmbientRadioColor);
            const alphaScale = (isRich ? 1.24 : 0.96) * (ambientIsLightHost ? 0.92 : 1);
            const lightBase = ambientIsLightHost ? 0.53 : 0.61;
            const [ar, ag, ab] = ambientThemeAccentRgbArr;
            const [cr, cg, cb] = ambientThemeCoreRgbArr;

            const sampleStripStop = (u) => {
                const wave = 0.5 + 0.5 * (
                    Math.sin(u * Math.PI * 2.2 - songSec * 2.35 + Math.sin(beatOmega * 0.5) * 0.45) * 0.68
                    + Math.sin(u * Math.PI * 4.4 + songSec * 1.45) * 0.32
                );
                if (radioColorMode === 'theme') {
                    const mix = Math.pow(wave, 1.35) * (0.55 + globalBeat * 0.35);
                    const r = Math.round(ar + (cr - ar) * mix);
                    const g = Math.round(ag + (cg - ag) * mix);
                    const b = Math.round(ab + (cb - ab) * mix);
                    return {
                        rgb: `${r}, ${g}, ${b}`,
                        intensity: 0.44 + wave * 0.56,
                    };
                }
                const hue = (songSec * 52 - u * 265 + Math.sin(u * Math.PI * 2 + songSec * 1.3) * 20) % 360;
                const light = Math.min(0.76, lightBase + wave * 0.08 + globalBeat * 0.04);
                return {
                    rgb: hslToRgbComma(hue, 0.92, light),
                    intensity: 0.72 + wave * 0.28,
                };
            };

            const stopCount = 12;
            const glowH = Math.max(14, ch * (0.58 + globalBeat * 0.4));
            const sheetBaseAlpha = (0.34 + globalBeat * 0.26) * alphaScale;

            // 1) 全宽无缝连绵流光渐变幕 + 宽幅漫游波腹 + 垂直柔和羽化遮罩
            ctx.save();
            const hGrad = ctx.createLinearGradient(0, 0, cw, 0);
            const coreGrad = ctx.createLinearGradient(0, 0, cw, 0);
            for (let i = 0; i <= stopCount; i += 1) {
                const u = i / stopCount;
                const { rgb, intensity } = sampleStripStop(u);
                const aSheet = Math.min(0.78, sheetBaseAlpha * intensity);
                const aCore = Math.min(0.96, (0.56 + globalBeat * 0.34) * alphaScale * (0.64 + intensity * 0.36));
                hGrad.addColorStop(u, `rgba(${rgb}, ${aSheet})`);
                coreGrad.addColorStop(u, `rgba(${rgb}, ${aCore})`);
            }
            ctx.fillStyle = hGrad;
            ctx.fillRect(0, 0, cw, glowH);

            for (let c = 0; c < 2; c += 1) {
                const uCenter = 0.26 + c * 0.48 + Math.sin(songSec * (0.62 + c * 0.21) + c * 2.2) * 0.2;
                const cx = cw * uCenter;
                const radiusX = cw * (0.34 + globalBeat * 0.12);
                const radiusY = glowH * 0.95;
                const { rgb } = sampleStripStop(Math.max(0, Math.min(1, uCenter)));
                const bloomAlpha = Math.min(0.42, (0.14 + globalBeat * 0.18) * alphaScale);
                ctx.save();
                ctx.translate(cx, 0);
                ctx.scale(1, Math.max(0.14, radiusY / Math.max(16, radiusX)));
                const rg = ctx.createRadialGradient(0, 0, 0, 0, 0, radiusX);
                rg.addColorStop(0, `rgba(${rgb}, ${bloomAlpha})`);
                rg.addColorStop(0.55, `rgba(${rgb}, ${bloomAlpha * 0.4})`);
                rg.addColorStop(1, `rgba(${rgb}, 0)`);
                ctx.fillStyle = rg;
                ctx.beginPath();
                ctx.arc(0, 0, radiusX, 0, Math.PI * 2);
                ctx.fill();
                ctx.restore();
            }

            ctx.globalCompositeOperation = 'destination-in';
            const vMask = ctx.createLinearGradient(0, 0, 0, glowH);
            vMask.addColorStop(0, 'rgba(0, 0, 0, 1)');
            vMask.addColorStop(0.36, 'rgba(0, 0, 0, 0.64)');
            vMask.addColorStop(0.74, 'rgba(0, 0, 0, 0.18)');
            vMask.addColorStop(1, 'rgba(0, 0, 0, 0)');
            ctx.fillStyle = vMask;
            ctx.fillRect(0, 0, cw, glowH + 2);
            ctx.restore();

            // 2) 紧贴微条底沿的 ~2px 机箱 ARGB 高亮导光芯线
            const coreH = isRich ? 2.4 : 1.9;
            ctx.fillStyle = coreGrad;
            ctx.fillRect(0, 0, cw, coreH);
        }
    }

    function syncAmbientFxLoopState() {
        const shouldRun = mounted
            && normalizeSkinMode(getSettings()?.immersiveMusicSkinMode) === 'ambient'
            && isPlaying
            && ambientActiveFx !== 'off'
            && ambientActiveFx !== 'mist'
            && ambientParticles.length > 0
            && typeof requestAnimationFrame === 'function';

        if (shouldRun && !ambientFxRafId) {
            ambientFxRafId = requestAnimationFrame(tickAmbientFxFrame);
        } else if (!shouldRun && ambientFxRafId) {
            stopAmbientFxLoop();
        }
    }

    function setImmersionLevel(nextLevel) {
        const s = getSettings();
        s.immersiveMusicImmersionLevel = normalizeImmersionLevel(nextLevel);
        saveSettings?.();
        render();
        emitStateChange();
    }

    function setQueueAndPlay(tracks, startIndex = 0, { moodLabel = '' } = {}) {
        const normalized = (tracks || []).map(normalizeTrack).filter(Boolean);
        if (normalized.length === 0) return;
        queue = normalized;
        if (moodLabel) {
            activeMoodLabel = moodLabel;
        }
        void playTrackAtIndex(Math.max(0, Math.min(startIndex, queue.length - 1)), { autoPlay: true });
    }

    function addAndPlayTrack(rawTrack, { moodLabel = '' } = {}) {
        const track = normalizeTrack(rawTrack);
        if (!track) return;
        if (moodLabel) {
            activeMoodLabel = moodLabel;
        }
        const existingIdx = queue.findIndex(t => t.id === track.id);
        if (existingIdx >= 0) {
            void playTrackAtIndex(existingIdx, { autoPlay: true });
        } else {
            queue.unshift(track);
            void playTrackAtIndex(0, { autoPlay: true });
        }
    }

    async function runSearch(keywords, { autoPlayFirst = false, moodLabel = '', targetTitle = '', targetArtist = '', rankForStory = false } = {}) {
        const s = getSettings();
        const kw = String(keywords || '').trim();
        if (!kw) return [];

        if (s.immersiveMusicApiMode === 'local') {
            searchStatusText = '当前为本地/伴侣模式，请先在设置中配置免部署内置搜歌或自建接口后再在线搜歌。';
            searchResults = [];
            render();
            return [];
        }

        searchStatusText = `正在搜索「${kw}」...`;
        render();
        try {
            const rawList = await searchOnlineSongs({
                mode: s.immersiveMusicApiMode,
                baseUrl: s.immersiveMusicApiBaseUrl,
                keywords: kw,
                limit: 20,
                cookie: s.immersiveMusicNeteaseCookie,
                realIpEnabled: s.immersiveMusicRealIpEnabled !== false,
            });
            const list = rankForStory
                ? rankStorySearchResults(rawList, {
                    targetTitle,
                    targetArtist,
                    vocalPreference: normalizeVocalPreference(s.immersiveMusicVocalPreference),
                })
                : rawList;
            searchResults = list;
            searchStatusText = list.length > 0
                ? (moodLabel ? `已按剧情情景「${moodLabel}」搜到 ${list.length} 首歌曲` : `找到 ${list.length} 首结果`)
                : `未找到「${kw}」相关歌曲`;
            if (moodLabel) {
                activeMoodLabel = moodLabel;
            }
            render();
            if (autoPlayFirst && list.length > 0) {
                setQueueAndPlay(list, 0, { moodLabel });
            }
            return list;
        } catch (error) {
            searchResults = [];
            searchStatusText = `搜索失败：${error?.message || '请检查网络或搜歌模式'}`;
            render();
            return [];
        }
    }

    /**
     * 按剧情推荐候选列表（支持多首顺延兜底 + 人声过滤纯音乐 + 生成前预拉取 LRC 歌词）搜歌并开播。
     */
    async function playStoryRecommendation(recommendation, { autoPlay = true, awaitLyricsMs = 2400 } = {}) {
        const s = getSettings();
        if (!recommendation || s.immersiveMusicApiMode === 'local') {
            return null;
        }
        const vocalPref = normalizeVocalPreference(s.immersiveMusicVocalPreference);
        const moodLabel = String(recommendation.moodLabel || recommendation.scene || '').trim();
        const rawCandidates = Array.isArray(recommendation.candidates) && recommendation.candidates.length > 0
            ? recommendation.candidates
            : [{
                title: recommendation.title || '',
                artist: recommendation.artist || '',
                query: recommendation.query || [recommendation.title, recommendation.artist].filter(Boolean).join(' '),
            }];

        let fallbackRankedList = null;

        for (let i = 0; i < rawCandidates.length; i += 1) {
            const cand = rawCandidates[i];
            const kw = String(cand?.query || [cand?.title, cand?.artist].filter(Boolean).join(' ')).trim();
            if (!kw) continue;

            try {
                const rawList = await searchOnlineSongs({
                    mode: s.immersiveMusicApiMode,
                    baseUrl: s.immersiveMusicApiBaseUrl,
                    keywords: kw,
                    limit: 14,
                    cookie: s.immersiveMusicNeteaseCookie,
                    realIpEnabled: s.immersiveMusicRealIpEnabled !== false,
                });
                if (!Array.isArray(rawList) || rawList.length === 0) {
                    continue;
                }

                const ranked = rankStorySearchResults(rawList, {
                    targetTitle: cand.title || '',
                    targetArtist: cand.artist || '',
                    vocalPreference: vocalPref,
                });

                // 若偏好为人声歌曲但当前候选搜出来的榜首仍是纯音乐且还有下一候选，先存作保底继续试下一首
                if (
                    vocalPref === 'vocal'
                    && isLikelyInstrumentalTrack(ranked[0])
                    && !isLikelyInstrumentalTrack({ title: cand.title, artist: cand.artist })
                    && i < rawCandidates.length - 1
                ) {
                    if (!fallbackRankedList) {
                        fallbackRankedList = ranked;
                    }
                    continue;
                }

                searchResults = ranked;
                if (moodLabel) {
                    activeMoodLabel = moodLabel;
                }
                searchStatusText = moodLabel
                    ? `已按剧情「${moodLabel}」选播《${ranked[0].title}》`
                    : `已选播《${ranked[0].title}》`;
                queue = ranked.map(normalizeTrack).filter(Boolean);
                const startedOk = await playTrackAtIndex(0, { autoPlay });
                if (!startedOk && i < rawCandidates.length - 1) {
                    continue;
                }

                // 若需要生成前注入本轮提示词，等待 LRC 歌词就绪（上限 awaitLyricsMs，绝不卡死主流程）
                const activeToken = playbackSessionToken;
                const lyricTask = pendingLyricPromises.get(activeToken);
                if (awaitLyricsMs > 0 && lyricTask && !currentTrack?.lrc) {
                    await Promise.race([
                        lyricTask,
                        new Promise(resolve => setTimeout(resolve, awaitLyricsMs)),
                    ]);
                }
                emitStateChange();
                return currentTrack;
            } catch {
                // 当前候选检索失败，顺延下一候选
            }
        }

        if (fallbackRankedList && fallbackRankedList.length > 0) {
            searchResults = fallbackRankedList;
            if (moodLabel) activeMoodLabel = moodLabel;
            queue = fallbackRankedList.map(normalizeTrack).filter(Boolean);
            await playTrackAtIndex(0, { autoPlay });
            const lyricTask = pendingLyricPromises.get(playbackSessionToken);
            if (awaitLyricsMs > 0 && lyricTask && !currentTrack?.lrc) {
                await Promise.race([
                    lyricTask,
                    new Promise(resolve => setTimeout(resolve, awaitLyricsMs)),
                ]);
            }
            emitStateChange();
            return currentTrack;
        }

        return null;
    }

    async function loadNeteasePlaylist(playlistInput, { saveToMine = false } = {}) {
        const s = getSettings();
        neteaseStatusText = '正在读取公开歌单...';
        render();
        try {
            const { name, tracks } = await fetchOnlinePlaylistTracks({
                mode: s.immersiveMusicApiMode,
                baseUrl: s.immersiveMusicApiBaseUrl,
                playlistInput,
                cookie: s.immersiveMusicNeteaseCookie,
                realIpEnabled: s.immersiveMusicRealIpEnabled !== false,
            });
            if (tracks.length === 0) {
                neteaseStatusText = '该歌单为空或未设为公开状态。';
                render();
                return false;
            }
            if (saveToMine) {
                const merged = mergeTracksDedupe(getMyPlaylist(), tracks);
                saveMyPlaylist(merged.tracks);
                neteaseStatusText = `已存入我的歌单（新增 ${merged.addedCount} 首，共 ${merged.tracks.length} 首）`;
                globalThis.toastr?.success(`已导入《${name}》的 ${merged.addedCount} 首新曲目到我的歌单`, '声临其境');
                activeDrawerTab = 'mine';
                render();
                return true;
            }
            neteaseStatusText = `已载入《${name}》（${tracks.length} 首）`;
            setQueueAndPlay(tracks, 0);
            activeDrawerTab = 'queue';
            render();
            return true;
        } catch (error) {
            neteaseStatusText = `读取失败：${error?.message || '请检查歌单链接是否为公开歌单'}`;
            render();
            return false;
        }
    }

    async function ensureUserPlaylistsLoaded(force = false) {
        const s = getSettings();
        if (s.immersiveMusicApiMode !== 'netease' || !s.immersiveMusicNeteaseUserId || !s.immersiveMusicNeteaseCookie) {
            return;
        }
        if (!force && userPlaylistsLoadedForUid === s.immersiveMusicNeteaseUserId && userPlaylists.length > 0) {
            return;
        }
        neteaseStatusText = '正在加载你的网易云歌单...';
        render();
        try {
            userPlaylists = await fetchNeteaseUserPlaylists({
                baseUrl: s.immersiveMusicApiBaseUrl,
                userId: s.immersiveMusicNeteaseUserId,
                cookie: s.immersiveMusicNeteaseCookie,
                realIpEnabled: s.immersiveMusicRealIpEnabled !== false,
            });
            userPlaylistsLoadedForUid = s.immersiveMusicNeteaseUserId;
            neteaseStatusText = userPlaylists.length > 0
                ? `已同步 ${userPlaylists.length} 张账号歌单`
                : '未获取到账号歌单';
            render();
        } catch (error) {
            neteaseStatusText = `加载账号歌单失败：${error?.message || ''}`;
            render();
        }
    }

    function scrollActiveLyricIntoView({ smooth = true, force = false } = {}) {
        if (!root || !mounted || activeLyricIndex < 0) return;
        if (!force && Date.now() < manualLyricScrollPauseUntil) return;
        const lyricBox = root.querySelector('.bbt-im-lyric-box, .bbt-im-amb-drw-body.is-lyrics-mode');
        if (!lyricBox) return;
        const lines = lyricBox.querySelectorAll('.bbt-im-lyric-line');
        const activeEl = lines[activeLyricIndex];
        if (!activeEl) return;

        const computeAndScroll = () => {
            if (!lyricBox.isConnected || !activeEl.isConnected) return;
            const boxHeight = lyricBox.clientHeight;
            if (boxHeight <= 0) return;
            const boxRect = lyricBox.getBoundingClientRect();
            const lineRect = activeEl.getBoundingClientRect();
            let lineTopInContent;
            if (boxRect.height > 0 && lineRect.height > 0) {
                const innerBoxTop = boxRect.top + (lyricBox.clientTop || 0);
                lineTopInContent = (lineRect.top - innerBoxTop) + lyricBox.scrollTop;
            } else {
                lineTopInContent = activeEl.offsetParent === lyricBox
                    ? activeEl.offsetTop
                    : (activeEl.offsetTop - lyricBox.offsetTop);
            }
            const lineHeight = lineRect.height || activeEl.clientHeight || 20;
            const targetTop = Math.max(0, lineTopInContent - (boxHeight / 2) + (lineHeight / 2));
            if (smooth) {
                lyricBox.scrollTo({ top: targetTop, behavior: 'smooth' });
            } else {
                lyricBox.scrollTop = targetTop;
            }
        };

        computeAndScroll();
        if (!smooth && lyricBox.clientHeight <= 0 && typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(computeAndScroll);
        }
    }

    function updateLivePlaybackDom() {
        if (!root || !mounted) return;
        const duration = Number.isFinite(audio.duration) && audio.duration > 0
            ? audio.duration
            : (currentTrack?.duration || 0);
        const currentTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
        const ratio = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;

        // 实时同步进度条与时间
        const progressEl = root.querySelector('.bbt-im-progress-input');
        if (progressEl && document.activeElement !== progressEl) {
            progressEl.value = String(Math.round(ratio * 1000));
        }
        const curTimeEl = root.querySelector('.bbt-im-time-cur');
        const totTimeEl = root.querySelector('.bbt-im-time-tot');
        if (curTimeEl) curTimeEl.textContent = formatDurationSeconds(currentTime);
        if (totTimeEl) totTimeEl.textContent = formatDurationSeconds(duration);

        // 唱片环形进度
        const ringEl = root.querySelector('.bbt-im-vinyl-progress');
        if (ringEl) {
            const c = 2 * Math.PI * 28;
            ringEl.setAttribute('stroke-dashoffset', String(c * (1 - ratio)));
        }

        // 情景微条进度细丝与等宽时间码
        const ambProgEl = root.querySelector('.bbt-im-amb-prog-fill');
        if (ambProgEl) {
            ambProgEl.style.width = `${(ratio * 100).toFixed(1)}%`;
        }
        const ambTimeEl = root.querySelector('.bbt-im-amb-time');
        if (ambTimeEl) {
            ambTimeEl.textContent = formatDurationSeconds(currentTime);
        }

        // 同步歌词高亮
        const nextIdx = findActiveLyricIndex(parsedLyrics, currentTime);
        if (nextIdx !== activeLyricIndex) {
            activeLyricIndex = nextIdx;
            radioLyricPulse = 1;
            const { singleLine, floatingMain, floatingSub } = resolveCompactLyricDisplay(activeLyricIndex);

            const pillSub = root.querySelector('.bbt-im-pill-sub');
            if (pillSub && singleLine) {
                pillSub.textContent = singleLine;
            }
            const lyrMain = root.querySelector('.bbt-im-lyrics-main');
            const lyrNext = root.querySelector('.bbt-im-lyrics-next');
            if (lyrMain) lyrMain.textContent = floatingMain || (currentTrack ? `${currentTrack.title} - ${currentTrack.artist}` : '暂无歌词');
            if (lyrNext) lyrNext.textContent = floatingSub || '';

            const ambLyricEl = root.querySelector('.bbt-im-amb-lyric');
            if (ambLyricEl) {
                const nextAmbText = singleLine || (currentTrack ? `${currentTrack.title} · ${currentTrack.artist}` : '声临其境 · 点右侧展开选歌');
                if (ambLyricEl.textContent !== nextAmbText) {
                    if (lyricSwitchTimer) clearTimeout(lyricSwitchTimer);
                    ambLyricEl.classList.add('is-switching');
                    lyricSwitchTimer = setTimeout(() => {
                        ambLyricEl.textContent = nextAmbText;
                        ambLyricEl.classList.remove('is-switching');
                        lyricSwitchTimer = null;
                    }, 150);
                }
                if (normalizeAmbientFxMode(getSettings()?.immersiveMusicAmbientFx) === 'auto') {
                    applyAmbientCssVariables();
                }
            }

            const lyricBox = root.querySelector('.bbt-im-lyric-box, .bbt-im-amb-drw-body.is-lyrics-mode');
            if (lyricBox) {
                const lines = lyricBox.querySelectorAll('.bbt-im-lyric-line');
                lines.forEach((el, i) => {
                    el.classList.toggle('is-active', i === activeLyricIndex);
                });
                scrollActiveLyricIntoView({ smooth: true, force: false });
            }

            const renderKey = `${currentTrack?.id || ''}:${activeLyricIndex}`;
            if (renderKey !== lastLyricRenderKey) {
                lastLyricRenderKey = renderKey;
                emitStateChange();
            }
        }
    }

    function createTrackCopyIconBtn(track) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'bbt-im-icon-btn';
        btn.title = '复制「歌名 - 歌手」';
        btn.innerHTML = '<i class="fa-regular fa-copy"></i>';
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            copyTrackInfo(track, btn);
        });
        return btn;
    }

    function renderDrawerContent(container) {
        const s = getSettings();
        container.textContent = '';

        if (activeDrawerTab === 'queue') {
            if (queue.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'bbt-im-empty';
                empty.textContent = '播放队列还是空的～去「搜歌」「网易云」或「我的」挑一首歌吧。';
                container.append(empty);
                return;
            }
            const list = document.createElement('div');
            list.className = 'bbt-im-track-list';
            queue.forEach((track, idx) => {
                const row = document.createElement('div');
                row.className = `bbt-im-track-row${idx === currentIndex ? ' is-current' : ''}`;
                row.addEventListener('click', () => {
                    void playTrackAtIndex(idx, { autoPlay: true });
                });

                const textWrap = document.createElement('div');
                textWrap.className = 'bbt-im-track-text';
                const name = document.createElement('div');
                name.className = 'bbt-im-track-name';
                name.textContent = track.title;
                const sub = document.createElement('div');
                sub.className = 'bbt-im-track-sub';
                sub.textContent = track.artist;
                textWrap.append(name, sub);

                const copyBtn = createTrackCopyIconBtn(track);

                const favBtn = document.createElement('button');
                favBtn.type = 'button';
                favBtn.className = 'bbt-im-icon-btn';
                favBtn.title = isTrackInMyPlaylist(track) ? '移出我的歌单' : '收藏到我的歌单';
                favBtn.innerHTML = isTrackInMyPlaylist(track)
                    ? '<i class="fa-solid fa-heart" style="color:#ff6b81"></i>'
                    : '<i class="fa-regular fa-heart"></i>';
                favBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    toggleFavoriteTrack(track);
                });

                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'bbt-im-icon-btn';
                delBtn.title = '从队列移除';
                delBtn.innerHTML = '<i class="fa-solid fa-xmark"></i>';
                delBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    queue.splice(idx, 1);
                    if (idx === currentIndex) {
                        currentIndex = -1;
                    } else if (idx < currentIndex) {
                        currentIndex -= 1;
                    }
                    render();
                });

                row.append(textWrap, copyBtn, favBtn, delBtn);
                list.append(row);
            });
            container.append(list);
            return;
        }

        if (activeDrawerTab === 'search') {
            const searchRow = document.createElement('div');
            searchRow.className = 'bbt-im-search-row';
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'bbt-im-input';
            input.placeholder = '输入歌名 / 歌手 / 氛围关键词';
            const searchBtn = document.createElement('button');
            searchBtn.type = 'button';
            searchBtn.className = 'bbt-im-btn is-primary';
            searchBtn.textContent = '搜歌';

            const doSearch = () => {
                void runSearch(input.value);
            };
            searchBtn.addEventListener('click', doSearch);
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') doSearch();
            });
            searchRow.append(input, searchBtn);

            const storyBtn = document.createElement('button');
            storyBtn.type = 'button';
            storyBtn.className = 'bbt-im-btn';
            storyBtn.style.width = '100%';
            storyBtn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i> 根据当前最新剧情找歌';
            storyBtn.addEventListener('click', async () => {
                if (storyBtn.disabled) return;
                storyBtn.disabled = true;
                const origHtml = storyBtn.innerHTML;
                storyBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 正在读取剧情分析选歌...';
                try {
                    const storyMatch = await onRequestStorySearch?.();
                    if (!storyMatch || !storyMatch.query) return;
                    input.value = storyMatch.query;
                    const firstCand = Array.isArray(storyMatch.candidates) ? storyMatch.candidates[0] : null;
                    await runSearch(storyMatch.query, {
                        autoPlayFirst: false,
                        moodLabel: storyMatch.moodLabel || storyMatch.scene || '',
                        targetTitle: firstCand?.title || storyMatch.title || '',
                        targetArtist: firstCand?.artist || storyMatch.artist || '',
                        rankForStory: true,
                    });
                } finally {
                    storyBtn.disabled = false;
                    storyBtn.innerHTML = origHtml;
                }
            });

            container.append(searchRow, storyBtn);

            if (searchStatusText) {
                const status = document.createElement('div');
                status.style.fontSize = '11px';
                status.style.opacity = '0.75';
                status.textContent = searchStatusText;
                container.append(status);
            }

            if (searchResults.length > 0) {
                const list = document.createElement('div');
                list.className = 'bbt-im-track-list';
                for (const item of searchResults) {
                    const row = document.createElement('div');
                    row.className = 'bbt-im-track-row';
                    row.addEventListener('click', () => addAndPlayTrack(item));

                    const textWrap = document.createElement('div');
                    textWrap.className = 'bbt-im-track-text';
                    const name = document.createElement('div');
                    name.className = 'bbt-im-track-name';
                    name.textContent = item.title;
                    const sub = document.createElement('div');
                    sub.className = 'bbt-im-track-sub';
                    sub.textContent = `${item.artist}${item.album ? ` · ${item.album}` : ''}`;
                    textWrap.append(name, sub);

                    if (item.fee === 1) {
                        const vipTag = document.createElement('span');
                        vipTag.className = 'bbt-im-tag';
                        vipTag.textContent = 'VIP';
                        row.append(textWrap, vipTag);
                    } else {
                        row.append(textWrap);
                    }

                    const copyBtn = createTrackCopyIconBtn(item);
                    const favBtn = document.createElement('button');
                    favBtn.type = 'button';
                    favBtn.className = 'bbt-im-icon-btn';
                    favBtn.title = '收藏到我的歌单';
                    favBtn.innerHTML = isTrackInMyPlaylist(item)
                        ? '<i class="fa-solid fa-heart" style="color:#ff6b81"></i>'
                        : '<i class="fa-regular fa-heart"></i>';
                    favBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        toggleFavoriteTrack(item);
                    });

                    row.append(copyBtn, favBtn);
                    list.append(row);
                }
                container.append(list);
            }
            return;
        }

        if (activeDrawerTab === 'netease') {
            const importRow = document.createElement('div');
            importRow.className = 'bbt-im-search-row';
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'bbt-im-input';
            input.placeholder = '粘贴公开网易云歌单链接或歌单 ID';
            const loadBtn = document.createElement('button');
            loadBtn.type = 'button';
            loadBtn.className = 'bbt-im-btn is-primary';
            loadBtn.textContent = '播歌单';
            loadBtn.addEventListener('click', () => {
                void loadNeteasePlaylist(input.value, { saveToMine: false });
            });
            const saveBtn = document.createElement('button');
            saveBtn.type = 'button';
            saveBtn.className = 'bbt-im-btn';
            saveBtn.title = '直接把公开歌单里的歌存进我的歌单，方便随时离线管理与导出';
            saveBtn.textContent = '存入我的';
            saveBtn.addEventListener('click', () => {
                void loadNeteasePlaylist(input.value, { saveToMine: true });
            });
            importRow.append(input, loadBtn, saveBtn);
            container.append(importRow);

            if (neteaseStatusText) {
                const status = document.createElement('div');
                status.style.fontSize = '11px';
                status.style.opacity = '0.76';
                status.textContent = neteaseStatusText;
                container.append(status);
            }

            if (s.immersiveMusicApiMode === 'netease' && s.immersiveMusicNeteaseUserId) {
                const head = document.createElement('div');
                head.style.display = 'flex';
                head.style.justifyContent = 'space-between';
                head.style.alignItems = 'center';
                head.style.fontSize = '11.5px';
                const label = document.createElement('span');
                label.textContent = `账号歌单（${s.immersiveMusicNeteaseNickname || '已登录'}）`;
                const refresh = document.createElement('button');
                refresh.type = 'button';
                refresh.className = 'bbt-im-btn';
                refresh.textContent = '刷新';
                refresh.addEventListener('click', () => {
                    void ensureUserPlaylistsLoaded(true);
                });
                head.append(label, refresh);
                container.append(head);

                if (userPlaylists.length > 0) {
                    const list = document.createElement('div');
                    list.className = 'bbt-im-track-list';
                    for (const pl of userPlaylists) {
                        const row = document.createElement('div');
                        row.className = 'bbt-im-track-row';
                        row.addEventListener('click', () => {
                            void loadNeteasePlaylist(pl.id);
                        });
                        const textWrap = document.createElement('div');
                        textWrap.className = 'bbt-im-track-text';
                        const name = document.createElement('div');
                        name.className = 'bbt-im-track-name';
                        name.textContent = pl.name;
                        const sub = document.createElement('div');
                        sub.className = 'bbt-im-track-sub';
                        sub.textContent = `${pl.trackCount} 首${pl.creator ? ` · ${pl.creator}` : ''}`;
                        textWrap.append(name, sub);
                        row.append(textWrap);
                        list.append(row);
                    }
                    container.append(list);
                }
            } else {
                const tip = document.createElement('div');
                tip.className = 'bbt-im-empty';
                tip.textContent = '无需登录或部署：只要网易云歌单为公开状态，直接粘贴链接或 ID 即可导入播放或存进「我的歌单」；私有歌单也可在「我的歌单」里用文本清单导入，播放时自动搜歌放歌。';
                container.append(tip);
            }
            return;
        }

        // mine: 我的自建歌单 + 本机上传 / 直链 / 外置 App 伴侣录入
        const actionsRow = document.createElement('div');
        actionsRow.style.display = 'flex';
        actionsRow.style.gap = '5px';
        actionsRow.style.flexWrap = 'wrap';

        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = 'audio/*,.mp3,.flac,.wav,.ogg,.m4a,.aac';
        fileInput.style.display = 'none';
        fileInput.addEventListener('change', async () => {
            const file = fileInput.files?.[0];
            fileInput.value = '';
            if (!file) return;
            try {
                const saved = await saveLocalAudioFile(file);
                const newTrack = normalizeTrack({
                    id: saved.key,
                    source: 'local',
                    localKey: saved.key,
                    title: saved.title,
                    artist: saved.artist,
                    lrc: saved.lrc,
                });
                const list = getMyPlaylist();
                list.unshift(newTrack);
                saveMyPlaylist(list);
                addAndPlayTrack(newTrack);
                globalThis.toastr?.success(`已导入本地歌曲《${newTrack.title}》`, '声临其境');
            } catch (error) {
                globalThis.toastr?.warning(error?.message || '导入本地歌曲失败', '声临其境');
            }
        });

        const uploadBtn = document.createElement('button');
        uploadBtn.type = 'button';
        uploadBtn.className = 'bbt-im-btn';
        uploadBtn.innerHTML = '<i class="fa-solid fa-upload"></i> 导入本地音频';
        uploadBtn.addEventListener('click', () => fileInput.click());

        const addCompanionBtn = document.createElement('button');
        addCompanionBtn.type = 'button';
        addCompanionBtn.className = 'bbt-im-btn';
        addCompanionBtn.innerHTML = '<i class="fa-solid fa-headphones"></i> 外置听歌/直链';
        addCompanionBtn.addEventListener('click', () => {
            const existingForm = container.querySelector('.bbt-im-add-form');
            if (existingForm) {
                existingForm.remove();
                return;
            }
            const form = document.createElement('div');
            form.className = 'bbt-im-add-form';
            form.style.display = 'flex';
            form.style.flexDirection = 'column';
            form.style.gap = '5px';
            form.style.padding = '7px';
            form.style.borderRadius = '8px';
            form.style.background = 'rgba(255,255,255,0.06)';

            const titleIn = document.createElement('input');
            titleIn.className = 'bbt-im-input';
            titleIn.placeholder = '歌名（必填）';
            const artistIn = document.createElement('input');
            artistIn.className = 'bbt-im-input';
            artistIn.placeholder = '歌手（可选）';
            const urlIn = document.createElement('input');
            urlIn.className = 'bbt-im-input';
            urlIn.placeholder = '音频直链 URL（留空则为外置 App 伴侣模式）';
            const lrcIn = document.createElement('textarea');
            lrcIn.className = 'bbt-im-input';
            lrcIn.rows = 2;
            lrcIn.placeholder = '粘贴 LRC 歌词或几句代表性歌词（可选）';
            const submitBtn = document.createElement('button');
            submitBtn.type = 'button';
            submitBtn.className = 'bbt-im-btn is-primary';
            submitBtn.textContent = '加入我的歌单并播放';
            submitBtn.addEventListener('click', () => {
                const t = titleIn.value.trim();
                if (!t) {
                    globalThis.toastr?.warning('请填写歌名', '声临其境');
                    return;
                }
                const urlVal = urlIn.value.trim();
                const track = normalizeTrack({
                    source: urlVal ? 'url' : 'companion',
                    title: t,
                    artist: artistIn.value.trim() || (urlVal ? '网络直链' : '外置听歌'),
                    url: urlVal,
                    lrc: lrcIn.value.trim(),
                });
                const list = getMyPlaylist();
                list.unshift(track);
                saveMyPlaylist(list);
                addAndPlayTrack(track);
                render();
            });
            form.append(titleIn, artistIn, urlIn, lrcIn, submitBtn);
            actionsRow.after(form);
        });

        const importPlBtn = document.createElement('button');
        importPlBtn.type = 'button';
        importPlBtn.className = 'bbt-im-btn';
        importPlBtn.title = '支持导入 JSON 备份文件，或直接粘贴「歌名 - 歌手」文本歌单（点播时自动搜歌）';
        importPlBtn.innerHTML = '<i class="fa-solid fa-file-import"></i> 导入歌单';
        importPlBtn.addEventListener('click', () => {
            onOpenImportPlaylist?.();
        });

        const exportPlBtn = document.createElement('button');
        exportPlBtn.type = 'button';
        exportPlBtn.className = 'bbt-im-btn';
        exportPlBtn.title = '导出为 JSON 备份或纯文本「歌名 - 歌手」清单';
        exportPlBtn.innerHTML = '<i class="fa-solid fa-file-export"></i> 导出歌单';
        exportPlBtn.addEventListener('click', () => {
            onOpenExportPlaylist?.();
        });

        const playAllBtn = document.createElement('button');
        playAllBtn.type = 'button';
        playAllBtn.className = 'bbt-im-btn is-primary';
        playAllBtn.textContent = '播全部';
        playAllBtn.addEventListener('click', () => {
            const list = getMyPlaylist();
            if (list.length > 0) {
                setQueueAndPlay(list, 0);
            }
        });

        actionsRow.append(fileInput, importPlBtn, exportPlBtn, uploadBtn, addCompanionBtn, playAllBtn);
        container.append(actionsRow);

        const mine = getMyPlaylist();
        if (mine.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'bbt-im-empty';
            empty.textContent = '还没有自建歌单：可以点「导入歌单」粘贴文本歌名清单或 JSON，也可收藏搜歌结果、导入本地音频。';
            container.append(empty);
            return;
        }

        const listEl = document.createElement('div');
        listEl.className = 'bbt-im-track-list';
        mine.forEach((track, idx) => {
            const row = document.createElement('div');
            row.className = `bbt-im-track-row${currentTrack?.id === track.id ? ' is-current' : ''}`;
            row.addEventListener('click', () => setQueueAndPlay(mine, idx));

            const textWrap = document.createElement('div');
            textWrap.className = 'bbt-im-track-text';
            const name = document.createElement('div');
            name.className = 'bbt-im-track-name';
            name.textContent = track.title;
            const sub = document.createElement('div');
            sub.className = 'bbt-im-track-sub';
            const sourceLabel = track.source === 'local'
                ? '本机'
                : track.source === 'companion'
                    ? '外置伴侣'
                    : track.source === 'query'
                        ? '自动搜播'
                        : '在线';
            sub.textContent = track.artist && track.artist !== '未知歌手'
                ? `${track.artist} · ${sourceLabel}`
                : sourceLabel;
            textWrap.append(name, sub);

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'bbt-im-icon-btn';
            delBtn.title = '删除';
            delBtn.innerHTML = '<i class="fa-solid fa-trash"></i>';
            delBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (track.source === 'local' && track.localKey) {
                    void deleteLocalAudioFile(track.localKey);
                }
                mine.splice(idx, 1);
                saveMyPlaylist(mine);
                render();
            });

            const copyBtn = createTrackCopyIconBtn(track);
            row.append(textWrap, copyBtn, delBtn);
            listEl.append(row);
        });
        container.append(listEl);
    }

    function renderAmbientDropdownPlaylist(container) {
        container.textContent = '';
        if (ambientPlaylistSubTab === 'queue') {
            if (queue.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'bbt-im-empty';
                empty.textContent = '当前播放队列为空，可切到「我的」或「搜歌」点播曲目。';
                container.append(empty);
                return;
            }
            const list = document.createElement('div');
            list.className = 'bbt-im-track-list';
            queue.forEach((track, idx) => {
                const row = document.createElement('div');
                row.className = `bbt-im-track-row${idx === currentIndex ? ' is-current' : ''}`;
                row.addEventListener('click', () => {
                    void playTrackAtIndex(idx, { autoPlay: true });
                });
                const textWrap = document.createElement('div');
                textWrap.className = 'bbt-im-track-text';
                const name = document.createElement('div');
                name.className = 'bbt-im-track-name';
                name.textContent = track.title;
                const sub = document.createElement('div');
                sub.className = 'bbt-im-track-sub';
                sub.textContent = track.artist;
                textWrap.append(name, sub);

                const copyBtn = createTrackCopyIconBtn(track);
                const favBtn = document.createElement('button');
                favBtn.type = 'button';
                favBtn.className = 'bbt-im-icon-btn';
                favBtn.title = isTrackInMyPlaylist(track) ? '移出我的歌单' : '收藏到我的歌单';
                favBtn.innerHTML = isTrackInMyPlaylist(track)
                    ? '<i class="fa-solid fa-heart" style="color:#ff6b81"></i>'
                    : '<i class="fa-regular fa-heart"></i>';
                favBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    toggleFavoriteTrack(track);
                });
                row.append(textWrap, copyBtn, favBtn);
                list.append(row);
            });
            container.append(list);
            return;
        }

        if (ambientPlaylistSubTab === 'mine') {
            const mine = getMyPlaylist();
            if (mine.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'bbt-im-empty';
                empty.textContent = '「我的歌单」还是空的，可在搜歌时点爱心收藏，或展开完整面板导入歌单。';
                container.append(empty);
                return;
            }
            const list = document.createElement('div');
            list.className = 'bbt-im-track-list';
            mine.forEach((track, idx) => {
                const row = document.createElement('div');
                row.className = `bbt-im-track-row${currentTrack?.id === track.id ? ' is-current' : ''}`;
                row.addEventListener('click', () => setQueueAndPlay(mine, idx));
                const textWrap = document.createElement('div');
                textWrap.className = 'bbt-im-track-text';
                const name = document.createElement('div');
                name.className = 'bbt-im-track-name';
                name.textContent = track.title;
                const sub = document.createElement('div');
                sub.className = 'bbt-im-track-sub';
                sub.textContent = track.artist;
                textWrap.append(name, sub);
                row.append(textWrap, createTrackCopyIconBtn(track));
                list.append(row);
            });
            container.append(list);
            return;
        }

        // search
        const searchRow = document.createElement('div');
        searchRow.className = 'bbt-im-search-row';
        searchRow.style.marginBottom = '6px';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'bbt-im-input';
        input.placeholder = '输入歌名 / 歌手在线搜歌';
        const searchBtn = document.createElement('button');
        searchBtn.type = 'button';
        searchBtn.className = 'bbt-im-btn is-primary';
        searchBtn.textContent = '搜歌';
        const doSearch = () => { void runSearch(input.value); };
        searchBtn.addEventListener('click', doSearch);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') doSearch();
        });
        const storyBtn = document.createElement('button');
        storyBtn.type = 'button';
        storyBtn.className = 'bbt-im-btn';
        storyBtn.title = '根据当前最新剧情选歌';
        storyBtn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i> 剧情';
        storyBtn.addEventListener('click', async () => {
            if (storyBtn.disabled) return;
            storyBtn.disabled = true;
            try {
                const storyMatch = await onRequestStorySearch?.();
                if (!storyMatch || !storyMatch.query) return;
                input.value = storyMatch.query;
                const firstCand = Array.isArray(storyMatch.candidates) ? storyMatch.candidates[0] : null;
                await runSearch(storyMatch.query, {
                    autoPlayFirst: false,
                    moodLabel: storyMatch.moodLabel || storyMatch.scene || '',
                    targetTitle: firstCand?.title || storyMatch.title || '',
                    targetArtist: firstCand?.artist || storyMatch.artist || '',
                    rankForStory: true,
                });
            } finally {
                storyBtn.disabled = false;
            }
        });
        searchRow.append(input, searchBtn, storyBtn);
        container.append(searchRow);

        if (searchStatusText) {
            const status = document.createElement('div');
            status.style.fontSize = '10.5px';
            status.style.opacity = '0.75';
            status.style.marginBottom = '4px';
            status.textContent = searchStatusText;
            container.append(status);
        }
        if (searchResults.length > 0) {
            const list = document.createElement('div');
            list.className = 'bbt-im-track-list';
            for (const item of searchResults) {
                const row = document.createElement('div');
                row.className = 'bbt-im-track-row';
                row.addEventListener('click', () => addAndPlayTrack(item));
                const textWrap = document.createElement('div');
                textWrap.className = 'bbt-im-track-text';
                const name = document.createElement('div');
                name.className = 'bbt-im-track-name';
                name.textContent = item.title;
                const sub = document.createElement('div');
                sub.className = 'bbt-im-track-sub';
                sub.textContent = `${item.artist}${item.album ? ` · ${item.album}` : ''}`;
                textWrap.append(name, sub);
                const favBtn = document.createElement('button');
                favBtn.type = 'button';
                favBtn.className = 'bbt-im-icon-btn';
                favBtn.title = '收藏到我的歌单';
                favBtn.innerHTML = isTrackInMyPlaylist(item)
                    ? '<i class="fa-solid fa-heart" style="color:#ff6b81"></i>'
                    : '<i class="fa-regular fa-heart"></i>';
                favBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    toggleFavoriteTrack(item);
                });
                row.append(textWrap, createTrackCopyIconBtn(item), favBtn);
                list.append(row);
            }
            container.append(list);
        }
    }

    function render() {
        if (!mounted || !root) return;
        dragCleanup?.();
        dragCleanup = null;

        const s = getSettings();
        const skin = normalizeSkinMode(s.immersiveMusicSkinMode);
        if (skin !== 'ambient') {
            stopAmbientFxLoop();
            clearAmbientDockPush();
            teardownAmbientThemeObserver();
            root.classList.remove('is-amb-docked');
        }
        const immersionLevel = normalizeImmersionLevel(s.immersiveMusicImmersionLevel);
        const playMode = normalizePlayMode(s.immersiveMusicPlayMode);
        const transMode = getEffectiveTransMode();
        const coverSrc = currentTrack?.cover || DEFAULT_COVER_SVG;
        const { singleLine: activeLineText, floatingMain, floatingSub } = resolveCompactLyricDisplay(activeLyricIndex);

        root.classList.toggle('is-playing', isPlaying);
        root.textContent = '';

        // 1. 迷你胶囊态
        if (skin === 'pill') {
            const pill = document.createElement('div');
            pill.className = 'bbt-im-pill bbt-im-surface';

            const dragZone = document.createElement('div');
            dragZone.className = 'bbt-im-pill-drag';
            dragZone.title = '拖拽移动；轻点展开完整音乐面板';

            const img = document.createElement('img');
            img.className = 'bbt-im-pill-cover bbt-im-spin';
            img.src = coverSrc;
            img.alt = '';

            const meta = document.createElement('div');
            meta.className = 'bbt-im-pill-meta';
            const title = document.createElement('div');
            title.className = 'bbt-im-pill-title';
            title.textContent = currentTrack ? currentTrack.title : '声临其境 · 点此选歌';
            const sub = document.createElement('div');
            sub.className = 'bbt-im-pill-sub';
            sub.textContent = activeLineText
                || (currentTrack ? `${currentTrack.artist} · ${IMMERSIVE_MUSIC_LEVEL_META[immersionLevel].shortLabel}` : '搜歌 / 网易云歌单 / 剧情荐歌');
            meta.append(title, sub);
            dragZone.append(img, meta);

            const acts = document.createElement('div');
            acts.className = 'bbt-im-pill-acts';

            const playBtn = document.createElement('button');
            playBtn.type = 'button';
            playBtn.className = 'bbt-im-icon-btn is-accent';
            playBtn.title = isPlaying ? '暂停' : '播放';
            playBtn.innerHTML = isLoadingTrack
                ? '<i class="fa-solid fa-spinner fa-spin"></i>'
                : (isPlaying ? '<i class="fa-solid fa-pause"></i>' : '<i class="fa-solid fa-play"></i>');
            playBtn.addEventListener('click', () => { void togglePlayPause(); });

            const nextBtn = document.createElement('button');
            nextBtn.type = 'button';
            nextBtn.className = 'bbt-im-icon-btn';
            nextBtn.title = '下一首';
            nextBtn.innerHTML = '<i class="fa-solid fa-forward-step"></i>';
            nextBtn.addEventListener('click', () => playNext(1));

            const skinBtn = document.createElement('button');
            skinBtn.type = 'button';
            skinBtn.className = 'bbt-im-icon-btn';
            skinBtn.title = '切换播放器形态（胶囊 / 唱片 / 歌词 / 情景微条 / 完整）';
            skinBtn.innerHTML = '<i class="fa-solid fa-layer-group"></i>';
            skinBtn.addEventListener('click', cycleSkinMode);

            acts.append(playBtn, nextBtn, skinBtn);
            pill.append(dragZone, acts);
            root.append(pill);

            attachDragBehavior(dragZone, { onTap: () => setSkinMode('full') });
            clampPositionToViewport();
            return;
        }

        // 2. 灵动黑胶唱片态
        if (skin === 'vinyl') {
            const wrap = document.createElement('div');
            wrap.className = 'bbt-im-vinyl-wrap';
            wrap.title = currentTrack
                ? `${currentTrack.title} - ${currentTrack.artist}（拖拽移动，轻点展开面板）`
                : '声临其境（拖拽移动，轻点展开面板）';

            const circumference = 2 * Math.PI * 28;
            const ringSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            ringSvg.setAttribute('class', 'bbt-im-vinyl-ring');
            ringSvg.setAttribute('viewBox', '0 0 60 60');
            ringSvg.innerHTML = `<circle cx="30" cy="30" r="28" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="2.5"></circle>`
                + `<circle class="bbt-im-vinyl-progress" cx="30" cy="30" r="28" fill="none" stroke="var(--SmartThemeQuoteColor, #d97757)" stroke-width="2.5" stroke-dasharray="${circumference}" stroke-dashoffset="${circumference}" stroke-linecap="round"></circle>`;

            const cover = document.createElement('img');
            cover.className = 'bbt-im-vinyl-cover bbt-im-spin';
            cover.src = coverSrc;
            cover.alt = '';

            const badge = document.createElement('span');
            badge.className = 'bbt-im-vinyl-badge';
            badge.innerHTML = isPlaying ? '<i class="fa-solid fa-music"></i>' : '<i class="fa-solid fa-play"></i>';

            wrap.append(ringSvg, cover, badge);
            root.append(wrap);

            attachDragBehavior(wrap, { onTap: () => setSkinMode('full') });
            updateLivePlaybackDom();
            clampPositionToViewport();
            return;
        }

        // 3. 悬浮同步歌词态（开启双语且当前外语歌有译文时，上行原文 + 下行中文译文实时对照）
        if (skin === 'lyrics') {
            const bar = document.createElement('div');
            bar.className = 'bbt-im-lyrics-bar bbt-im-surface';

            const main = document.createElement('div');
            main.className = 'bbt-im-lyrics-main';
            main.textContent = floatingMain || (currentTrack ? `${currentTrack.title} - ${currentTrack.artist}` : '声临其境 · 点下方按钮选歌播放');

            const next = document.createElement('div');
            next.className = 'bbt-im-lyrics-next';
            next.textContent = floatingSub || (currentTrack ? `融入：${IMMERSIVE_MUSIC_LEVEL_META[immersionLevel].label}` : '支持外语双语歌词同步与剧情融入');

            const tools = document.createElement('div');
            tools.className = 'bbt-im-lyrics-tools';

            const songTag = document.createElement('span');
            songTag.className = 'bbt-im-lyrics-song';
            songTag.style.cursor = currentTrack ? 'pointer' : 'default';
            songTag.title = currentTrack ? '点击复制「歌名 - 歌手」' : '';
            songTag.textContent = currentTrack ? currentTrack.title : '未播放';
            if (currentTrack) {
                songTag.addEventListener('click', () => copyTrackInfo(currentTrack));
            }

            const transBtn = document.createElement('button');
            transBtn.type = 'button';
            transBtn.className = 'bbt-im-icon-btn';
            transBtn.style.fontSize = '10.5px';
            transBtn.style.fontWeight = '700';
            transBtn.title = `歌词显示：${IMMERSIVE_MUSIC_LYRIC_TRANS_META[transMode].label}（点击切换）`;
            transBtn.textContent = transMode === 'bilingual' ? '译' : (transMode === 'trans' ? '中' : '原');
            transBtn.addEventListener('click', cycleLyricTransMode);

            const copyLineBtn = document.createElement('button');
            copyLineBtn.type = 'button';
            copyLineBtn.className = 'bbt-im-icon-btn';
            copyLineBtn.title = '复制当前句歌词';
            copyLineBtn.innerHTML = '<i class="fa-regular fa-copy"></i>';
            copyLineBtn.addEventListener('click', () => copyCurrentLyricLine(copyLineBtn));

            const prevBtn = document.createElement('button');
            prevBtn.type = 'button';
            prevBtn.className = 'bbt-im-icon-btn';
            prevBtn.title = '上一首';
            prevBtn.innerHTML = '<i class="fa-solid fa-backward-step"></i>';
            prevBtn.addEventListener('click', () => playNext(-1));

            const playBtn = document.createElement('button');
            playBtn.type = 'button';
            playBtn.className = 'bbt-im-icon-btn is-accent';
            playBtn.title = isPlaying ? '暂停' : '播放';
            playBtn.innerHTML = isPlaying ? '<i class="fa-solid fa-pause"></i>' : '<i class="fa-solid fa-play"></i>';
            playBtn.addEventListener('click', () => { void togglePlayPause(); });

            const nextBtn = document.createElement('button');
            nextBtn.type = 'button';
            nextBtn.className = 'bbt-im-icon-btn';
            nextBtn.title = '下一首';
            nextBtn.innerHTML = '<i class="fa-solid fa-forward-step"></i>';
            nextBtn.addEventListener('click', () => playNext(1));

            const expandBtn = document.createElement('button');
            expandBtn.type = 'button';
            expandBtn.className = 'bbt-im-icon-btn';
            expandBtn.title = '展开完整面板';
            expandBtn.innerHTML = '<i class="fa-solid fa-sliders"></i>';
            expandBtn.addEventListener('click', () => setSkinMode('full'));

            const skinBtn = document.createElement('button');
            skinBtn.type = 'button';
            skinBtn.className = 'bbt-im-icon-btn';
            skinBtn.title = '切到情景微条';
            skinBtn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i>';
            skinBtn.addEventListener('click', () => setSkinMode('ambient'));

            tools.append(songTag, transBtn, copyLineBtn, prevBtn, playBtn, nextBtn, expandBtn, skinBtn);
            bar.append(main, next, tools);
            root.append(bar);

            attachDragBehavior(bar);
            clampPositionToViewport();
            return;
        }

        // 4. 情景微条态（独立贴顶通栏融顶栏 & 自由悬浮双态 + 圆角屏安全边距 + 点击前方时间展开「歌词/歌单」可拖动下拉抽屉）
        if (skin === 'ambient') {
            const ambStyle = normalizeAmbientStyle(s.immersiveMusicAmbientStyle);
            const ambDock = normalizeAmbientDockMode(s.immersiveMusicAmbientDock);
            const isDocked = ambDock !== 'float';
            const ambFxSetting = normalizeAmbientFxMode(s.immersiveMusicAmbientFx);
            const ambRadioColor = normalizeAmbientRadioColor(s.immersiveMusicAmbientRadioColor);
            const ambDensity = normalizeAmbientDensity(s.immersiveMusicAmbientDensity);
            const ambOpacity = clampAmbientOpacity(s.immersiveMusicAmbientOpacity);
            const ambSidePad = clampAmbientSidePad(s.immersiveMusicAmbientSidePad);
            const ambDrawerTab = normalizeAmbientDrawerTab(s.immersiveMusicAmbientDrawerTab);

            if (currentTrack?.cover) {
                tryExtractCoverAuraRgb(currentTrack.cover);
            } else {
                activeCoverAuraRgb = '';
            }

            const wrap = document.createElement('div');
            wrap.className = `bbt-im-amb-wrap${isDocked ? ' is-docked' : ''}${s.immersiveMusicAmbientAutoDim !== false ? ' is-auto-dim' : ''}${ambientPopoverOpen ? ' is-popover-open' : ''}${ambientDrawerOpen ? ' is-drawer-open' : ''}`;

            const bar = document.createElement('div');
            bar.className = 'bbt-im-amb-bar';
            bar.dataset.ambStyle = ambStyle;
            bar.title = isDocked
                ? '已实色融入顶边栏；点最前方时间可展开歌词/歌单抽屉，向下拖动可脱离为悬浮微条'
                : '点最前方时间可展开歌词/歌单抽屉；按住拖动至屏幕顶边自动实色贴顶融合';

            // 左侧前导时间/微件按钮：点击即可展开或收起「歌词 / 歌单」可拖动下拉抽屉
            const lead = document.createElement('button');
            lead.type = 'button';
            lead.className = 'bbt-im-amb-lead';
            lead.title = ambientDrawerOpen ? '收起下拉歌词/歌单面板' : '点击展开下拉界面（可切换歌词 / 歌单并自由拖动高度）';
            lead.addEventListener('click', (e) => {
                e.stopPropagation();
                ambientDrawerOpen = !ambientDrawerOpen;
                if (ambientDrawerOpen) {
                    ambientPopoverOpen = false;
                }
                render();
                if (ambientDrawerOpen && normalizeAmbientDrawerTab(getSettings()?.immersiveMusicAmbientDrawerTab) === 'lyrics') {
                    scrollActiveLyricIntoView({ smooth: false, force: true });
                }
            });

            if (ambStyle === 'aura') {
                const miniCover = document.createElement('img');
                miniCover.className = 'bbt-im-amb-cover';
                miniCover.src = coverSrc;
                miniCover.alt = '';
                lead.append(miniCover);
            }
            if (ambStyle === 'vision' || ambStyle === 'aura') {
                const eq = document.createElement('span');
                eq.className = 'bbt-im-amb-eq';
                eq.setAttribute('aria-hidden', 'true');
                eq.innerHTML = '<span></span><span></span><span></span>';
                lead.append(eq);
            }
            if (ambStyle === 'acoustic' || ambStyle === 'vision' || ambStyle === 'editorial') {
                const timeEl = document.createElement('span');
                timeEl.className = 'bbt-im-amb-time';
                timeEl.textContent = formatDurationSeconds(Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
                lead.append(timeEl);
            }
            const caretEl = document.createElement('i');
            caretEl.className = 'fa-solid fa-caret-down bbt-im-amb-lead-caret';
            lead.append(caretEl);
            bar.append(lead);

            // 单行纤细歌词视窗
            const lyricVp = document.createElement('div');
            lyricVp.className = 'bbt-im-amb-lyric-vp';
            const lyricLine = document.createElement('div');
            lyricLine.className = 'bbt-im-amb-lyric';
            lyricLine.textContent = activeLineText
                || (currentTrack ? `${currentTrack.title} · ${currentTrack.artist}` : '声临其境 · 点左侧时间或右侧按钮选歌');
            lyricVp.append(lyricLine);

            // 右侧极微控制栏
            const acts = document.createElement('div');
            acts.className = 'bbt-im-amb-acts';

            const playBtn = document.createElement('button');
            playBtn.type = 'button';
            playBtn.className = 'bbt-im-amb-btn';
            playBtn.title = isPlaying ? '暂停' : '播放';
            playBtn.innerHTML = isLoadingTrack
                ? '<i class="fa-solid fa-spinner fa-spin"></i>'
                : (isPlaying ? '<i class="fa-solid fa-pause"></i>' : '<i class="fa-solid fa-play"></i>');
            playBtn.addEventListener('click', () => { void togglePlayPause(); });

            const nextBtn = document.createElement('button');
            nextBtn.type = 'button';
            nextBtn.className = 'bbt-im-amb-btn';
            nextBtn.title = '下一首';
            nextBtn.innerHTML = '<i class="fa-solid fa-forward-step"></i>';
            nextBtn.addEventListener('click', () => playNext(1));

            const tuneBtn = document.createElement('button');
            tuneBtn.type = 'button';
            tuneBtn.className = 'bbt-im-amb-btn';
            tuneBtn.title = '切换融顶栏/悬浮、圆角边距、排版风格与条下渐隐微特效';
            tuneBtn.innerHTML = '<i class="fa-solid fa-sliders"></i>';
            tuneBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                ambientPopoverOpen = !ambientPopoverOpen;
                if (ambientPopoverOpen) {
                    ambientDrawerOpen = false;
                    wrap.classList.remove('is-drawer-open');
                }
                wrap.classList.toggle('is-popover-open', ambientPopoverOpen);
                syncAmbientPopoverFlip();
            });

            const expandBtn = document.createElement('button');
            expandBtn.type = 'button';
            expandBtn.className = 'bbt-im-amb-btn';
            expandBtn.title = '展开完整音乐面板（搜歌 / 歌单 / 剧情融入）';
            expandBtn.innerHTML = '<i class="fa-solid fa-up-right-and-down-left-from-center"></i>';
            expandBtn.addEventListener('click', () => setSkinMode('full'));

            acts.append(playBtn, nextBtn, tuneBtn, expandBtn);

            const progTrack = document.createElement('div');
            progTrack.className = 'bbt-im-amb-prog-track';
            const progFill = document.createElement('div');
            progFill.className = 'bbt-im-amb-prog-fill';
            progTrack.append(progFill);

            bar.append(lyricVp, acts, progTrack);

            // 条下 36px 纤细渐隐情景特效裙摆（pointer-events: none 完全穿透）
            const curtain = document.createElement('div');
            curtain.className = 'bbt-im-amb-curtain';
            curtain.setAttribute('aria-hidden', 'true');
            const mistEl = document.createElement('div');
            mistEl.className = 'bbt-im-amb-mist';
            const canvasEl = document.createElement('canvas');
            canvasEl.className = 'bbt-im-amb-canvas';
            curtain.append(mistEl, canvasEl);

            // 点击前方时间展开的「歌词 / 歌单」可拖动下拉界面
            const ambDrawer = document.createElement('div');
            ambDrawer.className = 'bbt-im-amb-drawer';

            const drwHead = document.createElement('div');
            drwHead.className = 'bbt-im-amb-drw-head';

            const drwTabs = document.createElement('div');
            drwTabs.className = 'bbt-im-amb-drw-tabs';
            for (const tabDef of [
                { key: 'lyrics', label: '歌词' },
                { key: 'playlist', label: '歌单' },
            ]) {
                const tBtn = document.createElement('button');
                tBtn.type = 'button';
                tBtn.className = `bbt-im-amb-drw-tab${ambDrawerTab === tabDef.key ? ' is-active' : ''}`;
                tBtn.textContent = tabDef.label;
                tBtn.addEventListener('click', () => {
                    s.immersiveMusicAmbientDrawerTab = tabDef.key;
                    saveSettings?.();
                    render();
                });
                drwTabs.append(tBtn);
            }

            const drwSongBtn = document.createElement('button');
            drwSongBtn.type = 'button';
            drwSongBtn.className = 'bbt-im-amb-drw-song';
            drwSongBtn.title = currentTrack ? '点击快速复制「歌名 - 歌手」' : '';
            drwSongBtn.innerHTML = currentTrack
                ? `<i class="fa-regular fa-copy" style="margin-right:4px;opacity:0.75"></i>${ '' }`
                : '';
            const songSpan = document.createElement('span');
            songSpan.textContent = currentTrack ? formatTrackCopyText(currentTrack) : '暂未选择曲目';
            drwSongBtn.append(songSpan);
            if (currentTrack) {
                drwSongBtn.addEventListener('click', () => copyTrackInfo(currentTrack, drwSongBtn));
            }

            const drwTools = document.createElement('div');
            drwTools.className = 'bbt-im-amb-drw-tools';
            const closeDrwBtn = document.createElement('button');
            closeDrwBtn.type = 'button';
            closeDrwBtn.className = 'bbt-im-amb-pop-chip';
            closeDrwBtn.title = '收起下拉面板';
            closeDrwBtn.innerHTML = '<i class="fa-solid fa-chevron-up"></i>';
            closeDrwBtn.addEventListener('click', () => {
                ambientDrawerOpen = false;
                render();
            });
            drwTools.append(closeDrwBtn);
            drwHead.append(drwTabs, drwSongBtn, drwTools);

            const drwSubbar = document.createElement('div');
            drwSubbar.className = 'bbt-im-amb-drw-subbar';

            if (ambDrawerTab === 'lyrics') {
                const leftGrp = document.createElement('div');
                leftGrp.className = 'bbt-im-lyric-tb-group';

                const transChip = document.createElement('button');
                transChip.type = 'button';
                transChip.className = `bbt-im-amb-pop-chip${transMode !== 'orig' ? ' is-active' : ''}`;
                transChip.title = `切换外语翻译显示：${IMMERSIVE_MUSIC_LYRIC_TRANS_META[transMode].label}`;
                transChip.textContent = `译 · ${IMMERSIVE_MUSIC_LYRIC_TRANS_META[transMode].shortLabel}`;
                transChip.addEventListener('click', cycleLyricTransMode);

                const recenterBtn = document.createElement('button');
                recenterBtn.type = 'button';
                recenterBtn.className = 'bbt-im-amb-pop-chip bbt-im-recenter-btn';
                recenterBtn.title = '回到当前正在唱的歌词行';
                recenterBtn.innerHTML = '<i class="fa-solid fa-crosshairs"></i> 当前句';
                recenterBtn.addEventListener('click', () => recenterToActiveLyric(ambDrawer));

                leftGrp.append(transChip, recenterBtn);

                const rightGrp = document.createElement('div');
                rightGrp.className = 'bbt-im-lyric-tb-group';

                const cpCurBtn = document.createElement('button');
                cpCurBtn.type = 'button';
                cpCurBtn.className = 'bbt-im-amb-pop-chip';
                cpCurBtn.title = '复制当前正在唱的歌词句';
                cpCurBtn.innerHTML = '<i class="fa-regular fa-copy"></i> 复制当前句';
                cpCurBtn.addEventListener('click', () => copyCurrentLyricLine(cpCurBtn));

                const cpAllBtn = document.createElement('button');
                cpAllBtn.type = 'button';
                cpAllBtn.className = 'bbt-im-amb-pop-chip';
                cpAllBtn.title = '复制整首歌词';
                cpAllBtn.innerHTML = '<i class="fa-regular fa-file-lines"></i> 全词';
                cpAllBtn.addEventListener('click', () => copyFullSongLyrics(cpAllBtn));

                rightGrp.append(cpCurBtn, cpAllBtn);
                drwSubbar.append(leftGrp, rightGrp);
            } else {
                const subPills = document.createElement('div');
                subPills.className = 'bbt-im-lyric-tb-group';
                for (const pDef of [
                    { key: 'queue', label: `队列(${queue.length})` },
                    { key: 'mine', label: `我的(${getMyPlaylist().length})` },
                    { key: 'search', label: '搜歌' },
                ]) {
                    const pBtn = document.createElement('button');
                    pBtn.type = 'button';
                    pBtn.className = `bbt-im-amb-pop-chip${ambientPlaylistSubTab === pDef.key ? ' is-active' : ''}`;
                    pBtn.textContent = pDef.label;
                    pBtn.addEventListener('click', () => {
                        ambientPlaylistSubTab = pDef.key;
                        render();
                    });
                    subPills.append(pBtn);
                }

                const moreBtn = document.createElement('button');
                moreBtn.type = 'button';
                moreBtn.className = 'bbt-im-amb-pop-chip';
                moreBtn.title = '打开完整面板管理歌单或导入导出';
                moreBtn.textContent = '完整歌单';
                moreBtn.addEventListener('click', () => setSkinMode('full'));

                drwSubbar.append(subPills, moreBtn);
            }

            const drwBody = document.createElement('div');
            drwBody.className = `bbt-im-amb-drw-body${ambDrawerTab === 'lyrics' ? ' is-lyrics-mode' : ''}`;
            const maxAllowedAmbH = typeof window !== 'undefined'
                ? Math.max(96, Math.min(500, window.innerHeight - 96))
                : 340;
            drwBody.style.height = `${Math.min(maxAllowedAmbH, clampAmbientDrawerHeight(s.immersiveMusicAmbientDrawerHeight))}px`;

            if (ambientDrawerOpen) {
                if (ambDrawerTab === 'lyrics') {
                    populateSynchronizedLyricViewport(drwBody, ambDrawer);
                } else {
                    renderAmbientDropdownPlaylist(drwBody);
                }
            }

            const drwResizer = document.createElement('div');
            drwResizer.className = 'bbt-im-amb-drw-resizer';
            drwResizer.title = '上下拖动自由调节下拉面板高度；往上推到底可快速收起';
            const drwGrip = document.createElement('span');
            drwGrip.className = 'bbt-im-amb-drw-grip';
            drwResizer.append(drwGrip);

            ambDrawer.append(drwHead, drwSubbar, drwBody, drwResizer);

            // 微条内置快调浮层（100% 跟随当前美化配色）
            const pop = document.createElement('div');
            pop.className = 'bbt-im-amb-pop';

            // 1) 贴顶形态快切：贴顶融栏（始终居最顶 0px · 自动下推可见顶栏 / 全屏无缝） / 自由悬浮
            const dockGrid = document.createElement('div');
            dockGrid.className = 'bbt-im-amb-pop-grid2';
            for (const dkKey of ['dock_auto', 'float']) {
                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = `bbt-im-amb-pop-chip${ambDock === dkKey ? ' is-active' : ''}`;
                chip.textContent = IMMERSIVE_MUSIC_AMBIENT_DOCK_META[dkKey].shortLabel;
                chip.title = IMMERSIVE_MUSIC_AMBIENT_DOCK_META[dkKey].label;
                chip.addEventListener('click', () => {
                    s.immersiveMusicAmbientDock = dkKey;
                    saveSettings?.();
                    onAmbientSettingsChange?.();
                    render();
                });
                dockGrid.append(chip);
            }

            // 2) 4 款排版子风格快切
            const styleGrid = document.createElement('div');
            styleGrid.className = 'bbt-im-amb-pop-grid4';
            for (const stKey of ['vision', 'editorial', 'acoustic', 'aura']) {
                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = `bbt-im-amb-pop-chip${ambStyle === stKey ? ' is-active' : ''}`;
                chip.textContent = IMMERSIVE_MUSIC_AMBIENT_STYLE_META[stKey].shortLabel;
                chip.title = IMMERSIVE_MUSIC_AMBIENT_STYLE_META[stKey].label;
                chip.addEventListener('click', () => {
                    s.immersiveMusicAmbientStyle = stKey;
                    saveSettings?.();
                    onAmbientSettingsChange?.();
                    render();
                });
                styleGrid.append(chip);
            }

            // 3) 贴顶态：阅读区让位开关 + 圆角屏左右留白滑杆；悬浮态：底板实度滑杆
            const midControlWrap = document.createElement('div');
            midControlWrap.style.display = 'flex';
            midControlWrap.style.flexDirection = 'column';
            midControlWrap.style.gap = '6px';

            if (isDocked) {
                const pushRow = document.createElement('div');
                pushRow.className = 'bbt-im-amb-pop-row';
                const pushBtn = document.createElement('button');
                pushBtn.type = 'button';
                pushBtn.className = `bbt-im-amb-pop-chip${s.immersiveMusicAmbientPushChat !== false ? ' is-active' : ''}`;
                pushBtn.style.flex = '1';
                pushBtn.textContent = s.immersiveMusicAmbientPushChat !== false ? '阅读区自动让位：开' : '阅读区自动让位：关';
                pushBtn.title = '贴顶时为聊天区自动下移 22px，彻底避免正文顶部被遮挡';
                pushBtn.addEventListener('click', () => {
                    s.immersiveMusicAmbientPushChat = !(s.immersiveMusicAmbientPushChat !== false);
                    saveSettings?.();
                    onAmbientSettingsChange?.();
                    render();
                });
                pushRow.append(pushBtn);

                const padRow = document.createElement('div');
                padRow.className = 'bbt-im-amb-pop-row';
                padRow.title = '避让手机圆角屏幕边缘，防止最左时间与最右按钮太靠边点不到';
                const padLabel = document.createElement('span');
                padLabel.textContent = '圆角边距';
                padLabel.style.opacity = '0.82';
                const padRange = document.createElement('input');
                padRange.type = 'range';
                padRange.className = 'bbt-im-range';
                padRange.min = '8';
                padRange.max = '44';
                padRange.value = String(ambSidePad);
                const padVal = document.createElement('span');
                padVal.style.fontFamily = 'ui-monospace, monospace';
                padVal.style.width = '34px';
                padVal.style.textAlign = 'right';
                padVal.textContent = `${ambSidePad}px`;
                padRange.addEventListener('input', () => {
                    const nextPad = clampAmbientSidePad(padRange.value);
                    s.immersiveMusicAmbientSidePad = nextPad;
                    padVal.textContent = `${nextPad}px`;
                    applyAmbientCssVariables();
                    saveSettings?.();
                    onAmbientSettingsChange?.();
                });
                padRow.append(padLabel, padRange, padVal);
                midControlWrap.append(pushRow, padRow);
            } else {
                const opRow = document.createElement('div');
                opRow.className = 'bbt-im-amb-pop-row';
                const opLabel = document.createElement('span');
                opLabel.textContent = '实度';
                opLabel.style.opacity = '0.82';
                const opRange = document.createElement('input');
                opRange.type = 'range';
                opRange.className = 'bbt-im-range';
                opRange.min = '0';
                opRange.max = '100';
                opRange.value = String(Math.round(ambOpacity * 100));
                const opVal = document.createElement('span');
                opVal.style.fontFamily = 'ui-monospace, monospace';
                opVal.style.width = '34px';
                opVal.style.textAlign = 'right';
                opVal.textContent = `${Math.round(ambOpacity * 100)}%`;
                opRange.addEventListener('input', () => {
                    const nextOp = clampAmbientOpacity(Number(opRange.value) / 100);
                    s.immersiveMusicAmbientOpacity = nextOp;
                    opVal.textContent = `${Math.round(nextOp * 100)}%`;
                    applyAmbientCssVariables();
                    saveSettings?.();
                    onAmbientSettingsChange?.();
                });
                opRow.append(opLabel, opRange, opVal);
                midControlWrap.append(opRow);
            }

            // 4) 8 档情景微特效快切（已启用「电台」时再点一下切换七彩 / 跟随当前美化单色）
            const fxGrid = document.createElement('div');
            fxGrid.className = 'bbt-im-amb-pop-grid4';
            for (const fxKey of ['auto', 'snow', 'rain', 'petals', 'fireflies', 'radio', 'mist', 'off']) {
                const chip = document.createElement('button');
                chip.type = 'button';
                const isCurrentFx = ambFxSetting === fxKey;
                chip.className = `bbt-im-amb-pop-chip${isCurrentFx ? ' is-active' : ''}`;
                if (fxKey === 'radio') {
                    chip.textContent = isCurrentFx
                        ? IMMERSIVE_MUSIC_AMBIENT_RADIO_COLOR_META[ambRadioColor].shortLabel
                        : IMMERSIVE_MUSIC_AMBIENT_FX_META.radio.shortLabel;
                    chip.title = isCurrentFx
                        ? `当前：${IMMERSIVE_MUSIC_AMBIENT_RADIO_COLOR_META[ambRadioColor].label}（再点一下切换七彩 / 跟随当前美化单色）`
                        : IMMERSIVE_MUSIC_AMBIENT_FX_META.radio.label;
                } else {
                    chip.textContent = IMMERSIVE_MUSIC_AMBIENT_FX_META[fxKey].shortLabel;
                    chip.title = IMMERSIVE_MUSIC_AMBIENT_FX_META[fxKey].label;
                }
                chip.addEventListener('click', () => {
                    if (fxKey === 'radio' && ambFxSetting === 'radio') {
                        const nextColor = ambRadioColor === 'rgb' ? 'theme' : 'rgb';
                        s.immersiveMusicAmbientRadioColor = nextColor;
                        globalThis.toastr?.info(
                            nextColor === 'theme' ? '电台灯带已切为：跟随当前美化单色' : '电台灯带已切为：七彩幻彩流光',
                            '声临其境',
                            { timeOut: 1400 },
                        );
                    } else {
                        s.immersiveMusicAmbientFx = fxKey;
                    }
                    saveSettings?.();
                    onAmbientSettingsChange?.();
                    render();
                });
                fxGrid.append(chip);
            }

            // 5) 特效浓度 + 闲置半隐按钮
            const footRow = document.createElement('div');
            footRow.className = 'bbt-im-amb-pop-row';
            const densityBtn = document.createElement('button');
            densityBtn.type = 'button';
            densityBtn.className = 'bbt-im-amb-pop-chip';
            densityBtn.style.flex = '1';
            densityBtn.textContent = ambDensity === 'rich' ? '浓度：沉浸氛围' : '浓度：轻盈点缀';
            densityBtn.addEventListener('click', () => {
                s.immersiveMusicAmbientDensity = ambDensity === 'rich' ? 'subtle' : 'rich';
                saveSettings?.();
                onAmbientSettingsChange?.();
                render();
            });

            const autoDimBtn = document.createElement('button');
            autoDimBtn.type = 'button';
            autoDimBtn.className = `bbt-im-amb-pop-chip${s.immersiveMusicAmbientAutoDim !== false ? ' is-active' : ''}`;
            autoDimBtn.style.flex = '1';
            autoDimBtn.textContent = '闲置半隐按钮';
            autoDimBtn.addEventListener('click', () => {
                s.immersiveMusicAmbientAutoDim = !(s.immersiveMusicAmbientAutoDim !== false);
                saveSettings?.();
                onAmbientSettingsChange?.();
                render();
            });
            footRow.append(densityBtn, autoDimBtn);

            pop.append(dockGrid, styleGrid, midControlWrap, fxGrid, footRow);
            wrap.append(bar, curtain, ambDrawer, pop);
            root.append(wrap);

            if (isDocked) {
                attachDockedBarDragToDetach(bar);
            } else {
                attachDragBehavior(bar);
            }
            attachVerticalHeightResizer(drwResizer, drwBody, {
                minHeight: 96,
                getMaxHeight: () => Math.max(120, Math.min(500, (typeof window !== 'undefined' ? window.innerHeight : 640) - 96)),
                onCommitHeight: (nextH) => {
                    s.immersiveMusicAmbientDrawerHeight = clampAmbientDrawerHeight(nextH);
                    saveSettings?.();
                },
                onSwipeCollapse: () => {
                    ambientDrawerOpen = false;
                    render();
                },
            });
            clampPositionToViewport();
            setupAmbientThemeObserver();
            resizeAmbientCanvas();
            ambientActiveFx = '';
            applyAmbientCssVariables();
            updateLivePlaybackDom();
            if (ambientDrawerOpen && ambDrawerTab === 'lyrics') {
                scrollActiveLyricIntoView({ smooth: false, force: true });
            }
            syncAmbientPopoverFlip();
            return;
        }

        // 5. 完整音乐面板态
        const drawerCollapsed = s.immersiveMusicDrawerCollapsed === true;
        const savedLyricHeight = clampLyricBoxHeight(s.immersiveMusicLyricBoxHeight);
        const card = document.createElement('div');
        card.className = 'bbt-im-full bbt-im-surface';

        const header = document.createElement('div');
        header.className = 'bbt-im-full-header';
        const brand = document.createElement('span');
        brand.className = 'bbt-im-brand';
        brand.innerHTML = '<i class="fa-solid fa-compact-disc"></i><span>声临其境</span>';

        const headerActs = document.createElement('div');
        headerActs.className = 'bbt-im-header-acts';
        const skinButtons = [
            { mode: 'ambient', icon: 'fa-wand-magic-sparkles', title: '情景微条态（贴顶融顶栏 / 悬浮双态 · 渐隐微特效）' },
            { mode: 'pill', icon: 'fa-minus', title: '迷你胶囊态' },
            { mode: 'vinyl', icon: 'fa-record-vinyl', title: '灵动黑胶唱片态' },
            { mode: 'lyrics', icon: 'fa-closed-captioning', title: '悬浮双行歌词态' },
        ];
        for (const def of skinButtons) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'bbt-im-icon-btn';
            btn.title = def.title;
            btn.innerHTML = `<i class="fa-solid ${def.icon}"></i>`;
            btn.addEventListener('click', () => setSkinMode(def.mode));
            headerActs.append(btn);
        }
        header.append(brand, headerActs);

        // 当前歌曲信息区（点击曲名区或右侧复制图标可一键复制「歌名 - 歌手」）
        const now = document.createElement('div');
        now.className = 'bbt-im-now';
        const cover = document.createElement('img');
        cover.className = 'bbt-im-full-cover';
        cover.src = coverSrc;
        cover.alt = '';

        const nowInfo = document.createElement('div');
        nowInfo.className = `bbt-im-now-info${currentTrack ? ' is-copyable' : ''}`;
        if (currentTrack) {
            nowInfo.title = '点击快速复制「歌名 - 歌手」';
            nowInfo.addEventListener('click', () => {
                const sel = globalThis.getSelection?.();
                if (sel && String(sel.toString()).trim().length > 0) return;
                copyTrackInfo(currentTrack);
            });
        }
        const nowTitle = document.createElement('div');
        nowTitle.className = 'bbt-im-now-title';
        nowTitle.textContent = currentTrack ? currentTrack.title : '尚未选择曲目';
        const nowArtist = document.createElement('div');
        nowArtist.className = 'bbt-im-now-artist';
        nowArtist.textContent = currentTrack
            ? `${currentTrack.artist}${currentTrack.source === 'companion' ? ' · 外置伴侣' : ''}`
            : '在下方搜歌、导入歌单或按剧情找歌';
        nowInfo.append(nowTitle, nowArtist);

        const nowActs = document.createElement('div');
        nowActs.className = 'bbt-im-now-acts';

        const copyNowBtn = document.createElement('button');
        copyNowBtn.type = 'button';
        copyNowBtn.className = 'bbt-im-icon-btn';
        copyNowBtn.title = '复制「歌名 - 歌手」';
        copyNowBtn.innerHTML = '<i class="fa-regular fa-copy"></i>';
        copyNowBtn.addEventListener('click', () => copyTrackInfo(currentTrack, copyNowBtn));

        const favNowBtn = document.createElement('button');
        favNowBtn.type = 'button';
        favNowBtn.className = 'bbt-im-icon-btn';
        favNowBtn.title = isTrackInMyPlaylist(currentTrack) ? '移出我的歌单' : '收藏到我的歌单';
        favNowBtn.innerHTML = isTrackInMyPlaylist(currentTrack)
            ? '<i class="fa-solid fa-heart" style="color:#ff6b81"></i>'
            : '<i class="fa-regular fa-heart"></i>';
        favNowBtn.addEventListener('click', () => toggleFavoriteTrack(currentTrack));

        nowActs.append(copyNowBtn, favNowBtn);
        now.append(cover, nowInfo, nowActs);

        // 剧情融入程度快切条
        const immersionRow = document.createElement('div');
        immersionRow.className = 'bbt-im-immersion-row';
        const immLabel = document.createElement('span');
        immLabel.style.fontSize = '11px';
        immLabel.style.opacity = '0.72';
        immLabel.textContent = '剧情融入:';
        immersionRow.append(immLabel);

        for (const lvl of ['off', 'subtle', 'medium', 'deep']) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = `bbt-im-chip${immersionLevel === lvl ? ' is-active' : ''}`;
            chip.textContent = IMMERSIVE_MUSIC_LEVEL_META[lvl].shortLabel;
            chip.title = IMMERSIVE_MUSIC_LEVEL_META[lvl].label;
            chip.addEventListener('click', () => setImmersionLevel(lvl));
            immersionRow.append(chip);
        }

        // 进度条
        const progressRow = document.createElement('div');
        progressRow.className = 'bbt-im-progress-row';
        const curSpan = document.createElement('span');
        curSpan.className = 'bbt-im-time-cur';
        curSpan.textContent = '00:00';
        const range = document.createElement('input');
        range.type = 'range';
        range.min = '0';
        range.max = '1000';
        range.value = '0';
        range.className = 'bbt-im-range bbt-im-progress-input';
        range.addEventListener('change', () => {
            if (Number.isFinite(audio.duration) && audio.duration > 0) {
                recenterToActiveLyric(card);
                audio.currentTime = (Number(range.value) / 1000) * audio.duration;
                updateLivePlaybackDom();
                scrollActiveLyricIntoView({ smooth: true, force: true });
            }
        });
        const totSpan = document.createElement('span');
        totSpan.className = 'bbt-im-time-tot';
        totSpan.textContent = formatDurationSeconds(currentTrack?.duration || 0);
        progressRow.append(curSpan, range, totSpan);

        // 控制行
        const controls = document.createElement('div');
        controls.className = 'bbt-im-controls';

        const modeBtn = document.createElement('button');
        modeBtn.type = 'button';
        modeBtn.className = 'bbt-im-icon-btn';
        modeBtn.title = playMode === 'list' ? '列表循环' : playMode === 'single' ? '单曲循环' : '随机播放';
        modeBtn.innerHTML = playMode === 'list'
            ? '<i class="fa-solid fa-repeat"></i>'
            : playMode === 'single'
                ? '<i class="fa-solid fa-1"></i>'
                : '<i class="fa-solid fa-shuffle"></i>';
        modeBtn.addEventListener('click', () => {
            const order = ['list', 'single', 'shuffle'];
            const next = order[(order.indexOf(playMode) + 1) % order.length];
            s.immersiveMusicPlayMode = next;
            saveSettings?.();
            render();
        });

        const mainControls = document.createElement('div');
        mainControls.className = 'bbt-im-controls-main';

        const prevBtn = document.createElement('button');
        prevBtn.type = 'button';
        prevBtn.className = 'bbt-im-icon-btn';
        prevBtn.title = '上一首';
        prevBtn.innerHTML = '<i class="fa-solid fa-backward-step"></i>';
        prevBtn.addEventListener('click', () => playNext(-1));

        const playBtn = document.createElement('button');
        playBtn.type = 'button';
        playBtn.className = 'bbt-im-icon-btn is-accent';
        playBtn.style.width = '34px';
        playBtn.style.height = '34px';
        playBtn.title = isPlaying ? '暂停' : '播放';
        playBtn.innerHTML = isLoadingTrack
            ? '<i class="fa-solid fa-spinner fa-spin"></i>'
            : (isPlaying ? '<i class="fa-solid fa-pause"></i>' : '<i class="fa-solid fa-play"></i>');
        playBtn.addEventListener('click', () => { void togglePlayPause(); });

        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'bbt-im-icon-btn';
        nextBtn.title = '下一首';
        nextBtn.innerHTML = '<i class="fa-solid fa-forward-step"></i>';
        nextBtn.addEventListener('click', () => playNext(1));

        mainControls.append(prevBtn, playBtn, nextBtn);

        const volWrap = document.createElement('div');
        volWrap.className = 'bbt-im-vol-wrap';
        const volIcon = document.createElement('i');
        volIcon.className = 'fa-solid fa-volume-high';
        volIcon.style.fontSize = '11px';
        volIcon.style.opacity = '0.75';
        const volInput = document.createElement('input');
        volInput.type = 'range';
        volInput.className = 'bbt-im-range';
        volInput.min = '0';
        volInput.max = '1';
        volInput.step = '0.05';
        volInput.value = String(clampVolume(s.immersiveMusicVolume));
        volInput.addEventListener('input', () => {
            const v = clampVolume(volInput.value);
            s.immersiveMusicVolume = v;
            audio.volume = v;
            saveSettings?.();
        });
        volWrap.append(volIcon, volInput);

        controls.append(modeBtn, mainControls, volWrap);

        // 歌词微工具栏：双语切换 + 手动滚屏归位 + 复制当前句/全曲歌词 + 一键大歌词（收起/展开下方歌单）
        const lyricToolbar = document.createElement('div');
        lyricToolbar.className = 'bbt-im-lyric-toolbar';

        const tbLeft = document.createElement('div');
        tbLeft.className = 'bbt-im-lyric-tb-group';

        const transPill = document.createElement('button');
        transPill.type = 'button';
        transPill.className = `bbt-im-mini-pill${transMode !== 'orig' ? ' is-active' : ''}`;
        transPill.title = `歌词翻译模式：${IMMERSIVE_MUSIC_LYRIC_TRANS_META[transMode].label}（点击切换 原+译 / 原文 / 译文）`;
        transPill.textContent = `译 · ${IMMERSIVE_MUSIC_LYRIC_TRANS_META[transMode].shortLabel}`;
        transPill.addEventListener('click', cycleLyricTransMode);

        const recenterPill = document.createElement('button');
        recenterPill.type = 'button';
        recenterPill.className = 'bbt-im-mini-pill bbt-im-recenter-btn';
        recenterPill.title = '回到当前高亮唱词';
        recenterPill.innerHTML = '<i class="fa-solid fa-crosshairs"></i><span>归位</span>';
        recenterPill.addEventListener('click', () => recenterToActiveLyric(card));

        tbLeft.append(transPill, recenterPill);

        const tbRight = document.createElement('div');
        tbRight.className = 'bbt-im-lyric-tb-group';

        const copyCurPill = document.createElement('button');
        copyCurPill.type = 'button';
        copyCurPill.className = 'bbt-im-mini-pill';
        copyCurPill.title = '复制当前正在唱的这句歌词';
        copyCurPill.innerHTML = '<i class="fa-regular fa-copy"></i><span>当前句</span>';
        copyCurPill.addEventListener('click', () => copyCurrentLyricLine(copyCurPill));

        const copyAllPill = document.createElement('button');
        copyAllPill.type = 'button';
        copyAllPill.className = 'bbt-im-mini-pill';
        copyAllPill.title = '复制整首歌词（跟随当前原+译/原文/译文模式）';
        copyAllPill.innerHTML = '<i class="fa-regular fa-file-lines"></i><span>全词</span>';
        copyAllPill.addEventListener('click', () => copyFullSongLyrics(copyAllPill));

        const toggleDrawerData = () => {
            s.immersiveMusicDrawerCollapsed = !(s.immersiveMusicDrawerCollapsed === true);
            saveSettings?.();
            render();
        };
        const expandLyricPill = document.createElement('button');
        expandLyricPill.type = 'button';
        expandLyricPill.className = `bbt-im-mini-pill${drawerCollapsed ? ' is-active' : ''}`;
        expandLyricPill.title = drawerCollapsed ? '展开下方歌单抽屉' : '收起下方歌单抽屉，专注大空间看歌词';
        expandLyricPill.innerHTML = drawerCollapsed
            ? '<i class="fa-solid fa-list-ul"></i><span>歌单</span>'
            : '<i class="fa-solid fa-up-down"></i><span>大歌词</span>';
        expandLyricPill.addEventListener('click', toggleDrawerData);

        tbRight.append(copyCurPill, copyAllPill, expandLyricPill);
        lyricToolbar.append(tbLeft, tbRight);

        // 同步双语歌词视窗（可自由上下拖拽调节高度）
        const lyricBox = document.createElement('div');
        lyricBox.className = 'bbt-im-lyric-box';
        const viewportSafeMax = typeof window !== 'undefined'
            ? Math.max(96, Math.min(380, window.innerHeight - (drawerCollapsed ? 225 : 330)))
            : 320;
        const effectiveLyricH = Math.min(
            viewportSafeMax,
            drawerCollapsed ? Math.max(savedLyricHeight, 228) : savedLyricHeight,
        );
        lyricBox.style.height = `${effectiveLyricH}px`;
        populateSynchronizedLyricViewport(lyricBox, card);

        const lyricResizer = document.createElement('div');
        lyricResizer.className = 'bbt-im-lyric-resizer';
        lyricResizer.title = '上下拖动自由调节歌词区高度；双击一键收起/展开下方歌单';
        const resizerGrip = document.createElement('span');
        resizerGrip.className = 'bbt-im-lyric-resizer-grip';
        lyricResizer.append(resizerGrip);

        // 底部 4 标签抽屉
        const tabs = document.createElement('div');
        tabs.className = 'bbt-im-tabs';
        if (drawerCollapsed) {
            tabs.style.display = 'none';
        }
        const tabDefs = [
            { id: 'queue', label: `队列(${queue.length})` },
            { id: 'search', label: '搜歌/剧情' },
            { id: 'netease', label: '网易云' },
            { id: 'mine', label: '我的歌单' },
        ];
        for (const def of tabDefs) {
            const tabBtn = document.createElement('button');
            tabBtn.type = 'button';
            tabBtn.className = `bbt-im-tab${activeDrawerTab === def.id ? ' is-active' : ''}`;
            tabBtn.textContent = def.label;
            tabBtn.addEventListener('click', () => {
                activeDrawerTab = def.id;
                s.immersiveMusicDrawerCollapsed = false;
                saveSettings?.();
                render();
                if (def.id === 'netease') {
                    void ensureUserPlaylistsLoaded(false);
                }
            });
            tabs.append(tabBtn);
        }

        const drawer = document.createElement('div');
        drawer.className = 'bbt-im-drawer';
        if (drawerCollapsed) {
            drawer.style.display = 'none';
        } else {
            renderDrawerContent(drawer);
        }

        card.append(header, now, immersionRow, progressRow, controls, lyricToolbar, lyricBox, lyricResizer, tabs, drawer);
        root.append(card);

        attachDragBehavior(header);
        attachVerticalHeightResizer(lyricResizer, lyricBox, {
            minHeight: 76,
            getMaxHeight: () => Math.max(
                96,
                Math.min(380, (typeof window !== 'undefined' ? window.innerHeight : 680) - (drawerCollapsed ? 220 : 320)),
            ),
            onCommitHeight: (nextH) => {
                s.immersiveMusicLyricBoxHeight = clampLyricBoxHeight(nextH);
                saveSettings?.();
            },
            onDoubleClick: toggleDrawerData,
        });
        updateLivePlaybackDom();
        scrollActiveLyricIntoView({ smooth: false, force: true });
        clampPositionToViewport();
    }

    const onTimeUpdate = () => updateLivePlaybackDom();
    const onPlay = () => {
        isPlaying = true;
        root?.classList.add('is-playing');
        syncAmbientFxLoopState();
        emitStateChange();
    };
    const onPause = () => {
        if (currentTrack?.source === 'companion') return;
        isPlaying = false;
        root?.classList.remove('is-playing');
        syncAmbientFxLoopState();
        emitStateChange();
    };
    const onEnded = () => {
        const mode = normalizePlayMode(getSettings().immersiveMusicPlayMode);
        if (mode === 'single' && currentTrack) {
            audio.currentTime = 0;
            void audio.play().catch(() => {});
            return;
        }
        playNext(1);
    };
    const onAudioError = () => {
        if (!mounted || !currentTrack) return;
        if (currentTrack.source === 'companion' || currentTrack.source === 'local') return;
        void handlePlaybackChannelFailover(playbackSessionToken);
    };

    function mount() {
        if (mounted || typeof document === 'undefined') return;
        injectPlayerStyles();
        document.getElementById(PLAYER_ROOT_ID)?.remove();

        root = document.createElement('div');
        root.id = PLAYER_ROOT_ID;
        document.body.appendChild(root);

        audio.addEventListener('timeupdate', onTimeUpdate);
        audio.addEventListener('loadedmetadata', onTimeUpdate);
        audio.addEventListener('play', onPlay);
        audio.addEventListener('pause', onPause);
        audio.addEventListener('ended', onEnded);
        audio.addEventListener('error', onAudioError);

        resizeHandler = () => {
            clampPositionToViewport();
            if (normalizeSkinMode(getSettings()?.immersiveMusicSkinMode) === 'ambient') {
                applyAmbientCssVariables();
                resizeAmbientCanvas();
                syncAmbientPopoverFlip();
            }
        };
        window.addEventListener('resize', resizeHandler);

        docPointerDownHandler = (e) => {
            if (!ambientPopoverOpen || !root) return;
            if (!root.contains(e.target)) {
                ambientPopoverOpen = false;
                root.querySelector('.bbt-im-amb-wrap')?.classList.remove('is-popover-open');
            }
        };
        document.addEventListener('pointerdown', docPointerDownHandler);

        mounted = true;
        render();
    }

    function destroy() {
        playbackSessionToken += 1;
        pendingPlayCandidates = [];
        fallbackAttemptedForTrackId = '';
        stopAmbientFxLoop();
        clearAmbientDockPush();
        teardownAmbientThemeObserver();
        if (lyricSwitchTimer) {
            clearTimeout(lyricSwitchTimer);
            lyricSwitchTimer = null;
        }
        if (manualScrollResetTimer) {
            clearTimeout(manualScrollResetTimer);
            manualScrollResetTimer = null;
        }
        ambientParticles = [];
        ambientRipples = [];
        ambientPopoverOpen = false;
        ambientDrawerOpen = false;
        activeCoverAuraRgb = '';
        coverAuraCache.clear();
        dragCleanup?.();
        dragCleanup = null;

        if (resizeHandler) {
            window.removeEventListener('resize', resizeHandler);
            resizeHandler = null;
        }
        if (docPointerDownHandler) {
            document.removeEventListener('pointerdown', docPointerDownHandler);
            docPointerDownHandler = null;
        }

        audio.removeEventListener('timeupdate', onTimeUpdate);
        audio.removeEventListener('loadedmetadata', onTimeUpdate);
        audio.removeEventListener('play', onPlay);
        audio.removeEventListener('pause', onPause);
        audio.removeEventListener('ended', onEnded);
        audio.removeEventListener('error', onAudioError);

        try {
            audio.pause();
            audio.removeAttribute('src');
            audio.load();
        } catch {
            // ignore
        }

        revokeAllLocalAudioUrls();

        root?.remove();
        document.getElementById(PLAYER_ROOT_ID)?.remove();
        removePlayerStyles();

        root = null;
        mounted = false;
        isPlaying = false;
        isLoadingTrack = false;
        currentTrack = null;
        currentIndex = -1;
        parsedLyrics = [];
        activeLyricIndex = -1;
        activeMoodLabel = '';
        lastLyricRenderKey = '';
        emitStateChange();
    }

    return {
        mount,
        destroy,
        render,
        refreshAmbientVisuals: () => {
            if (!mounted || !root) return;
            if (normalizeSkinMode(getSettings()?.immersiveMusicSkinMode) === 'ambient') {
                clampPositionToViewport();
                applyAmbientCssVariables();
                resizeAmbientCanvas();
            }
        },
        setSkinMode,
        setImmersionLevel,
        runSearch,
        playStoryRecommendation,
        loadNeteasePlaylist,
        ensureUserPlaylistsLoaded,
        getRecentPlayedTitles: () => [...recentPlayedTitles],
        getPlaybackSnapshot: () => ({
            track: currentTrack,
            isPlaying,
            activeLyric: activeLyricIndex >= 0 ? parsedLyrics[activeLyricIndex]?.text || '' : '',
            lyricSnippet: computeCurrentLyricSnippet(),
            moodLabel: activeMoodLabel,
        }),
        openDrawerTab: (tabId) => {
            activeDrawerTab = tabId;
            setSkinMode('full');
            if (tabId === 'netease') {
                void ensureUserPlaylistsLoaded(false);
            }
        },
        resetAccountCache: () => {
            userPlaylists = [];
            userPlaylistsLoadedForUid = '';
            neteaseStatusText = '';
            if (mounted) render();
        },
    };
}

export {
    PLAYER_ROOT_ID,
    PLAYER_STYLE_ID,
    createImmersiveMusicPlayer,
};
