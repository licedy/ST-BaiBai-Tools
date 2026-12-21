// 声临其境（沉浸听歌）— 5 形态悬浮播放器、音频引擎与歌词/搜歌/歌单抽屉
// 形态：
// 1. pill    （迷你胶囊）：旋转小封面 + 歌名/当前句滚动 + 极简控键
// 2. vinyl   （灵动唱片）：黑胶唱片圆盘 + SVG 进度环，轻点展开/控播，手机看文零遮挡
// 3. lyrics  （悬浮歌词）：网易云风双行同步歌词条，悬停/轻点显出极简控制条
// 4. ambient （情景微条）：27~30px 极窄单行毛玻璃横条（4 款高级子风格 + 独立底壳调透 + 条下 56px 渐隐雨雪落花萤火微特效）
// 5. full    （完整面板）：封面、进度条、音量、循环模式、可点击跳转滚动歌词、融入档位快切、搜歌/剧情找歌/网易云歌单/我的歌单抽屉
//
// 关闭总开关时调用 destroy()：立刻停播释放音频、停止动画帧并移除全部 DOM/样式/事件监听，做到零残余。
import {
    IMMERSIVE_MUSIC_AMBIENT_FX_META,
    IMMERSIVE_MUSIC_AMBIENT_STYLE_META,
    IMMERSIVE_MUSIC_LEVEL_META,
    clampAmbientOpacity,
    clampVolume,
    findActiveLyricIndex,
    formatDurationSeconds,
    getLyricSnippetForPrompt,
    isLikelyInstrumentalTrack,
    mergeTracksDedupe,
    normalizeAmbientDensity,
    normalizeAmbientFxMode,
    normalizeAmbientStyle,
    normalizeImmersionLevel,
    normalizeLyricMode,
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
const PLAYER_ROOT_ID = 'bai_bai_toolkit_immersive_music_root';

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

/* 4. 情景微条态（Ambient Micro-Bar：4 款子风格 + 独立底壳调透 + 条下 56px 渐隐微特效） */
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap {
    position: relative;
    --bbt-amb-alpha: 0.46;
    --bbt-amb-blur: 14px;
    --bbt-amb-border-alpha: 0.16;
    --bbt-amb-shadow-alpha: 0.22;
    --bbt-amb-aura: 154, 192, 238;
    --bbt-amb-glass-base: 18, 21, 29;
    --bbt-amb-ink: rgba(244, 246, 252, 0.95);
    --bbt-amb-sub: rgba(200, 208, 224, 0.7);
    --bbt-amb-hairline: 255, 255, 255;
    --bbt-amb-text-shadow: 0 1px 8px rgba(0, 0, 0, 0.52);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-light-host {
    --bbt-amb-glass-base: 248, 244, 236;
    --bbt-amb-ink: rgba(34, 30, 24, 0.94);
    --bbt-amb-sub: rgba(78, 70, 58, 0.74);
    --bbt-amb-hairline: 60, 50, 38;
    --bbt-amb-text-shadow: 0 1px 6px rgba(255, 255, 255, 0.78);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar {
    position: relative;
    display: flex;
    align-items: center;
    gap: 7px;
    height: 29px;
    width: min(342px, calc(100vw - 22px));
    padding: 0 8px 0 11px;
    cursor: grab;
    touch-action: none;
    transition: background-color 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar:active {
    cursor: grabbing;
}
/* 子风格 1：凝霜浮光 (vision) */
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="vision"] {
    border-radius: 999px;
    background: rgba(var(--bbt-amb-glass-base), var(--bbt-amb-alpha));
    backdrop-filter: blur(var(--bbt-amb-blur)) saturate(165%);
    -webkit-backdrop-filter: blur(var(--bbt-amb-blur)) saturate(165%);
    border: 1px solid rgba(var(--bbt-amb-hairline), var(--bbt-amb-border-alpha));
    box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, calc(var(--bbt-amb-border-alpha) * 1.15)),
        0 8px 24px rgba(0, 0, 0, var(--bbt-amb-shadow-alpha));
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="vision"] .bbt-im-amb-prog-track {
    position: absolute;
    left: 14px;
    right: 14px;
    bottom: -0.5px;
    height: 1.5px;
    border-radius: 999px;
    background: rgba(var(--bbt-amb-hairline), 0.08);
    overflow: hidden;
    pointer-events: none;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="vision"] .bbt-im-amb-prog-fill {
    height: 100%;
    width: 0%;
    background: linear-gradient(90deg, transparent, rgba(var(--bbt-amb-aura), 0.95));
    border-radius: 999px;
    transition: width 0.28s linear;
}
/* 子风格 2：留白书签 (editorial 无界羽化) */
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="editorial"] {
    width: min(358px, calc(100vw - 20px));
    height: 27px;
    border-radius: 0;
    padding: 0 20px;
    background: linear-gradient(
        90deg,
        transparent 0%,
        rgba(var(--bbt-amb-glass-base), var(--bbt-amb-alpha)) 16%,
        rgba(var(--bbt-amb-glass-base), var(--bbt-amb-alpha)) 84%,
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
    letter-spacing: 0.035em;
    text-align: center;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="editorial"] .bbt-im-amb-prog-track {
    position: absolute;
    left: 18%;
    right: 18%;
    bottom: -1px;
    height: 1px;
    background: transparent;
    overflow: hidden;
    pointer-events: none;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="editorial"] .bbt-im-amb-prog-fill {
    height: 100%;
    width: 0%;
    background: linear-gradient(90deg, transparent, rgba(212, 163, 115, 0.88), transparent);
    transition: width 0.28s linear;
}
/* 子风格 3：黑金弦线 (acoustic 声学标尺) */
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="acoustic"] {
    height: 28px;
    border-radius: 6px;
    padding: 0 7px 0 10px;
    background: rgba(var(--bbt-amb-glass-base), calc(var(--bbt-amb-alpha) * 1.08));
    backdrop-filter: blur(var(--bbt-amb-blur)) contrast(104%);
    -webkit-backdrop-filter: blur(var(--bbt-amb-blur)) contrast(104%);
    border: 1px solid rgba(212, 163, 115, calc(var(--bbt-amb-border-alpha) * 1.38));
    box-shadow:
        inset 0 1px 0 rgba(238, 209, 175, calc(var(--bbt-amb-border-alpha) * 0.65)),
        0 10px 26px rgba(0, 0, 0, var(--bbt-amb-shadow-alpha));
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="acoustic"] .bbt-im-amb-prog-track {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 1.5px;
    background: rgba(212, 163, 115, 0.1);
    overflow: hidden;
    border-radius: 6px 6px 0 0;
    pointer-events: none;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="acoustic"] .bbt-im-amb-prog-fill {
    height: 100%;
    width: 0%;
    background: linear-gradient(90deg, rgba(212, 163, 115, 0.35), #e5bc8a);
    transition: width 0.28s linear;
}
/* 子风格 4：流光拾色 (aura 封面/情景晕染) */
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="aura"] {
    height: 30px;
    border-radius: 10px;
    padding: 0 7px 0 6px;
    background: linear-gradient(
        105deg,
        rgba(var(--bbt-amb-aura), calc(var(--bbt-amb-alpha) * 0.44)) 0%,
        rgba(var(--bbt-amb-glass-base), var(--bbt-amb-alpha)) 48%,
        rgba(var(--bbt-amb-aura), calc(var(--bbt-amb-alpha) * 0.24)) 100%
    );
    backdrop-filter: blur(calc(var(--bbt-amb-blur) * 1.15)) saturate(180%);
    -webkit-backdrop-filter: blur(calc(var(--bbt-amb-blur) * 1.15)) saturate(180%);
    border: 1px solid rgba(var(--bbt-amb-aura), calc(var(--bbt-amb-border-alpha) * 1.45));
    box-shadow:
        0 8px 26px rgba(0, 0, 0, var(--bbt-amb-shadow-alpha)),
        0 2px 14px rgba(var(--bbt-amb-aura), calc(var(--bbt-amb-alpha) * 0.22));
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="aura"] .bbt-im-amb-prog-track {
    position: absolute;
    left: 8px;
    right: 8px;
    bottom: 0;
    height: 1.5px;
    background: rgba(var(--bbt-amb-hairline), 0.08);
    overflow: hidden;
    pointer-events: none;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-bar[data-amb-style="aura"] .bbt-im-amb-prog-fill {
    height: 100%;
    width: 0%;
    background: rgba(var(--bbt-amb-aura), 0.92);
    transition: width 0.28s linear;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-lead {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-eq {
    display: inline-flex;
    align-items: flex-end;
    gap: 2px;
    height: 11px;
    width: 11px;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-eq span {
    width: 2px;
    height: 4px;
    border-radius: 2px;
    background: rgba(var(--bbt-amb-aura), 0.92);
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
    0%, 100% { height: 3px; opacity: 0.55; }
    50% { height: 11px; opacity: 1; }
}
#${PLAYER_ROOT_ID} .bbt-im-amb-time {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-variant-numeric: tabular-nums;
    font-size: 10.5px;
    color: var(--bbt-amb-sub);
    padding-right: 6px;
    border-right: 1px solid rgba(var(--bbt-amb-hairline), 0.15);
    line-height: 1;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-cover {
    width: 19px;
    height: 19px;
    border-radius: 5px;
    object-fit: cover;
    border: 1px solid rgba(255, 255, 255, 0.22);
    flex-shrink: 0;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-lyric-vp {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    -webkit-mask-image: linear-gradient(90deg, transparent 0%, #000 5%, #000 93%, transparent 100%);
    mask-image: linear-gradient(90deg, transparent 0%, #000 5%, #000 93%, transparent 100%);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-lyric {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--bbt-amb-ink);
    text-shadow: var(--bbt-amb-text-shadow);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: 27px;
    padding: 0 4px;
    transition: opacity 0.18s ease, transform 0.18s cubic-bezier(0.16, 1, 0.3, 1);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-lyric.is-switching {
    opacity: 0;
    transform: translate3d(0, 3px, 0);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-acts {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    flex-shrink: 0;
    opacity: 0.88;
    transition: opacity 0.2s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-auto-dim:not(:hover):not(.is-popover-open) .bbt-im-amb-acts {
    opacity: 0.25;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-btn {
    appearance: none;
    border: 0;
    background: transparent;
    color: var(--bbt-amb-ink);
    width: 21px;
    height: 21px;
    border-radius: 5px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    cursor: pointer;
    font-size: 10px;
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
/* 条下 56px 渐隐微特效裙摆：严格局部渲染且完全点击穿透 */
#${PLAYER_ROOT_ID} .bbt-im-amb-curtain {
    position: absolute;
    left: 4px;
    right: 4px;
    top: 100%;
    height: 56px;
    pointer-events: none;
    overflow: hidden;
    -webkit-mask-image: linear-gradient(
        180deg,
        rgba(0, 0, 0, 0.96) 0%,
        rgba(0, 0, 0, 0.62) 45%,
        rgba(0, 0, 0, 0.16) 78%,
        transparent 100%
    );
    mask-image: linear-gradient(
        180deg,
        rgba(0, 0, 0, 0.96) 0%,
        rgba(0, 0, 0, 0.62) 45%,
        rgba(0, 0, 0, 0.16) 78%,
        transparent 100%
    );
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
    transition: opacity 0.35s ease;
    background:
        radial-gradient(60% 90% at 32% 0%, rgba(var(--bbt-amb-aura), 0.35), transparent 72%),
        radial-gradient(55% 85% at 70% 0%, rgba(255, 255, 255, 0.16), transparent 68%);
    transform-origin: top center;
}
#${PLAYER_ROOT_ID}.is-playing .bbt-im-amb-wrap[data-amb-fx="mist"] .bbt-im-amb-mist {
    opacity: 1;
    animation: bbtImAmbMist 4.6s ease-in-out infinite;
}
@keyframes bbtImAmbMist {
    0%, 100% { transform: scaleY(0.78) translate3d(-2%, 0, 0); opacity: 0.62; }
    50% { transform: scaleY(1.05) translate3d(2%, 0, 0); opacity: 0.95; }
}
@media (prefers-reduced-motion: reduce) {
    #${PLAYER_ROOT_ID}.is-playing .bbt-im-amb-eq span,
    #${PLAYER_ROOT_ID}.is-playing .bbt-im-amb-wrap[data-amb-fx="mist"] .bbt-im-amb-mist {
        animation: none;
    }
}
/* 微条内置迷你快调浮层（子风格 / 毛玻璃浓度 / 情景微特效一键调，近底边自动向上翻转） */
#${PLAYER_ROOT_ID} .bbt-im-amb-pop {
    position: absolute;
    right: 0;
    top: calc(100% + 8px);
    width: 244px;
    padding: 10px 11px;
    border-radius: 12px;
    background: rgba(18, 20, 28, 0.92);
    backdrop-filter: blur(20px) saturate(160%);
    -webkit-backdrop-filter: blur(20px) saturate(160%);
    border: 1px solid rgba(255, 255, 255, 0.15);
    box-shadow: 0 14px 34px rgba(0, 0, 0, 0.44);
    color: #eef0f6;
    font-size: 11px;
    display: none;
    flex-direction: column;
    gap: 8px;
    z-index: 30;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop.is-flip-up {
    top: auto;
    bottom: calc(100% + 8px);
}
#${PLAYER_ROOT_ID} .bbt-im-amb-wrap.is-popover-open .bbt-im-amb-pop {
    display: flex;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop-grid4 {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 4px;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop-chip {
    appearance: none;
    border: 1px solid rgba(255, 255, 255, 0.11);
    background: rgba(255, 255, 255, 0.05);
    color: #cfd4e2;
    font-size: 10.5px;
    padding: 3px 4px;
    border-radius: 5px;
    cursor: pointer;
    white-space: nowrap;
    text-align: center;
    transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop-chip:hover {
    background: rgba(255, 255, 255, 0.12);
    color: #fff;
}
#${PLAYER_ROOT_ID} .bbt-im-amb-pop-chip.is-active {
    background: rgba(217, 154, 108, 0.28);
    border-color: rgba(217, 154, 108, 0.72);
    color: #fff;
    font-weight: 600;
}

/* 5. 完整音乐面板态 */
#${PLAYER_ROOT_ID} .bbt-im-full {
    width: min(354px, calc(100vw - 20px));
    max-height: min(560px, calc(100vh - 36px));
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
    padding: 4px 12px 8px;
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
#${PLAYER_ROOT_ID} .bbt-im-lyric-box {
    position: relative;
    flex-shrink: 0;
    max-height: 92px;
    overflow-y: auto;
    padding: 6px 12px;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(0, 0, 0, 0.14);
    text-align: center;
    font-size: 12px;
    line-height: 1.65;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-line {
    padding: 1px 4px;
    opacity: 0.56;
    cursor: pointer;
    border-radius: 4px;
    transition: opacity 0.15s ease, color 0.15s ease;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-line:hover {
    opacity: 0.85;
}
#${PLAYER_ROOT_ID} .bbt-im-lyric-line.is-active {
    opacity: 1;
    font-weight: 700;
    color: var(--SmartThemeQuoteColor, #ffd4a3);
}
#${PLAYER_ROOT_ID} .bbt-im-tabs {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    border-bottom: 1px solid rgba(255, 255, 255, 0.1);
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
    min-height: 120px;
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
    let ambientPopoverOpen = false;
    let ambientFxRafId = 0;
    let ambientFxLastFrameAt = 0;
    let ambientParticles = [];
    let ambientRipples = [];
    let ambientCanvasSize = { w: 334, h: 56 };
    let ambientActiveFx = 'off';
    let ambientIsLightHost = false;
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

    function computeCurrentLyricSnippet() {
        const s = getSettings();
        return getLyricSnippetForPrompt(
            parsedLyrics,
            activeLyricIndex,
            currentTrack?.lrc || '',
            { lyricMode: normalizeLyricMode(s?.immersiveMusicLyricMode) },
        );
    }

    function emitStateChange() {
        const lyricSnippet = computeCurrentLyricSnippet();
        onStateChange?.({
            track: currentTrack,
            isPlaying,
            activeLyric: activeLyricIndex >= 0 ? parsedLyrics[activeLyricIndex]?.text || '' : '',
            lyricSnippet,
            moodLabel: activeMoodLabel,
        });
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

    function clampPositionToViewport() {
        if (!root || typeof window === 'undefined') return;
        const rect = root.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const w = rect.width || 220;
        const h = rect.height || 56;
        if (lastPos.x === null || lastPos.y === null) {
            const s = getSettings();
            if (
                Number.isFinite(s.immersiveMusicPlayerX)
                && Number.isFinite(s.immersiveMusicPlayerY)
                && s.immersiveMusicPlayerX >= 0
                && s.immersiveMusicPlayerY >= 0
            ) {
                lastPos.x = s.immersiveMusicPlayerX;
                lastPos.y = s.immersiveMusicPlayerY;
            } else {
                lastPos.x = Math.max(12, vw - w - 18);
                lastPos.y = Math.max(56, vh - h - 84);
            }
        }
        const x = Math.max(8, Math.min(vw - w - 8, lastPos.x));
        const y = Math.max(8, Math.min(vh - h - 8, lastPos.y));
        lastPos = { x, y };
        root.style.left = `${Math.round(x)}px`;
        root.style.top = `${Math.round(y)}px`;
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
            const maxX = Math.max(8, window.innerWidth - rect.width - 8);
            const maxY = Math.max(8, window.innerHeight - rect.height - 8);
            let nextX = Math.max(8, Math.min(maxX, originLeft + dx));
            const nextY = Math.max(8, Math.min(maxY, originTop + dy));
            // 情景微条靠近视口水平中线（±9px）时提供柔和居中轻磁吸，方便对齐聊天阅读栏中轴
            if (normalizeSkinMode(getSettings()?.immersiveMusicSkinMode) === 'ambient') {
                const centerX = (window.innerWidth - rect.width) / 2;
                if (Math.abs(nextX - centerX) < 9) {
                    nextX = Math.max(8, Math.min(maxX, centerX));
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
        if (!trackForLyric || trackForLyric.lrc) return Promise.resolve(trackForLyric?.lrc || '');
        if (!['netease', 'tencent', 'meting'].includes(trackForLyric.source)) return Promise.resolve('');
        const s = getSettings();
        const promise = fetchOnlineSongLyric({
            mode: s.immersiveMusicApiMode,
            baseUrl: s.immersiveMusicApiBaseUrl,
            track: trackForLyric,
            cookie: s.immersiveMusicNeteaseCookie,
            realIpEnabled: s.immersiveMusicRealIpEnabled !== false,
        }).then((lrcText) => {
            if (token !== playbackSessionToken || !currentTrack || !lrcText) return '';
            currentTrack.lrc = lrcText;
            parsedLyrics = parseLrcLyrics(lrcText);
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
        parsedLyrics = parseLrcLyrics(track.lrc || '');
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
            stopAmbientFxLoop();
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

    function detectIsLightHostTheme() {
        if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) {
            return false;
        }
        try {
            const style = window.getComputedStyle(document.body);
            const parseRgb = (str) => {
                const m = String(str || '').match(/rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)/i);
                return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
            };
            const lum = ([r, g, b]) => (0.299 * r + 0.587 * g + 0.114 * b);
            const tint = parseRgb(style.getPropertyValue('--SmartThemeBlurTintColor'));
            if (tint) {
                return lum(tint) > 165;
            }
            const bg = parseRgb(style.backgroundColor);
            if (bg && (bg[0] + bg[1] + bg[2] > 0)) {
                return lum(bg) > 165;
            }
            const fg = parseRgb(style.color);
            if (fg) {
                return lum(fg) < 95;
            }
        } catch {
            // ignore
        }
        return false;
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
                    // 适度提亮并柔和化，防止极暗封面抽取出死黑灰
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
                // 跨域无 CORS 头图片静默回退情景主题色，绝不报错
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
        const pop = root.querySelector('.bbt-im-amb-pop');
        if (!pop) return;
        const rect = root.getBoundingClientRect();
        pop.classList.toggle('is-flip-up', rect.bottom > window.innerHeight - 235);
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

    function applyAmbientCssVariables() {
        if (!root) return;
        const wrap = root.querySelector('.bbt-im-amb-wrap');
        if (!wrap) return;
        const s = getSettings();
        const opacity = clampAmbientOpacity(s.immersiveMusicAmbientOpacity);
        const blurPx = Math.round(4 + opacity * 20);
        const borderAlpha = (0.05 + opacity * 0.24).toFixed(3);
        const shadowAlpha = (0.04 + opacity * 0.34).toFixed(3);
        const resolved = computeCurrentAmbientResolved();
        const auraRgb = activeCoverAuraRgb || resolved.auraRgb;

        wrap.style.setProperty('--bbt-amb-alpha', opacity.toFixed(2));
        wrap.style.setProperty('--bbt-amb-blur', `${blurPx}px`);
        wrap.style.setProperty('--bbt-amb-border-alpha', borderAlpha);
        wrap.style.setProperty('--bbt-amb-shadow-alpha', shadowAlpha);
        wrap.style.setProperty('--bbt-amb-aura', auraRgb);
        wrap.classList.toggle('is-auto-dim', s.immersiveMusicAmbientAutoDim !== false);

        if (wrap.dataset.ambFx !== resolved.fx) {
            wrap.dataset.ambFx = resolved.fx;
        }
        if (ambientActiveFx !== resolved.fx) {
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
        if (fxName === 'embers') return Math.round(13 * mult);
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
            p.r = 1.1 + Math.random() * 1.35;
            p.vx = (Math.random() - 0.5) * 0.2;
            p.vy = (Math.random() - 0.45) * 0.16;
        } else if (ambientActiveFx === 'embers') {
            p.r = 1.0 + Math.random() * 1.45;
            p.vy = 0.32 + Math.random() * 0.44;
            p.vx = (Math.random() - 0.35) * 0.34;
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
        const h = Math.max(44, Math.round(rect.height || 56));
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
            const fireRgb = ambientIsLightHost ? '196, 138, 44' : '248, 220, 145';
            for (let i = 0; i < ambientParticles.length; i += 1) {
                const p = ambientParticles[i];
                p.phase += 0.05;
                p.x += p.vx + Math.cos(p.phase * 0.7) * 0.14;
                p.y += p.vy + Math.sin(p.phase) * 0.12;
                if (p.x < 6 || p.x > cw - 6 || p.y < 2 || p.y > ch - 4) {
                    spawnAmbientParticle(p, true);
                }
                const glowAlpha = (0.22 + (Math.sin(p.phase) * 0.5 + 0.5) * 0.68) * p.alpha;
                const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 2.8);
                g.addColorStop(0, `rgba(${fireRgb}, ${glowAlpha})`);
                g.addColorStop(1, `rgba(${fireRgb}, 0)`);
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.r * 2.8, 0, Math.PI * 2);
                ctx.fill();
            }
        } else if (ambientActiveFx === 'embers') {
            for (let i = 0; i < ambientParticles.length; i += 1) {
                const p = ambientParticles[i];
                p.phase += 0.045;
                p.y += p.vy;
                p.x += p.vx + Math.sin(p.phase) * 0.22;
                if (p.y > ch || p.x < 4 || p.x > cw - 4) {
                    spawnAmbientParticle(p, false);
                }
                const flicker = (0.55 + Math.sin(p.phase * 1.7) * 0.35) * p.alpha;
                const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 2.3);
                g.addColorStop(0, `rgba(255, 196, 128, ${flicker})`);
                g.addColorStop(0.5, `rgba(226, 122, 64, ${flicker * 0.6})`);
                g.addColorStop(1, 'rgba(226, 122, 64, 0)');
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.r * 2.3, 0, Math.PI * 2);
                ctx.fill();
            }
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
        const lyricBox = root.querySelector('.bbt-im-lyric-box');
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
            const currentLine = activeLyricIndex >= 0 ? parsedLyrics[activeLyricIndex]?.text || '' : '';
            const nextLine = activeLyricIndex >= 0 ? parsedLyrics[activeLyricIndex + 1]?.text || '' : (parsedLyrics[0]?.text || '');

            const pillSub = root.querySelector('.bbt-im-pill-sub');
            if (pillSub && currentLine) {
                pillSub.textContent = currentLine;
            }
            const lyrMain = root.querySelector('.bbt-im-lyrics-main');
            const lyrNext = root.querySelector('.bbt-im-lyrics-next');
            if (lyrMain) lyrMain.textContent = currentLine || (currentTrack ? `${currentTrack.title} - ${currentTrack.artist}` : '暂无歌词');
            if (lyrNext) lyrNext.textContent = nextLine || '';

            const ambLyricEl = root.querySelector('.bbt-im-amb-lyric');
            if (ambLyricEl) {
                const nextAmbText = currentLine || (currentTrack ? `${currentTrack.title} · ${currentTrack.artist}` : '声临其境 · 点右侧展开选歌');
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

            const lyricBox = root.querySelector('.bbt-im-lyric-box');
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

                row.append(textWrap, favBtn, delBtn);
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

                    row.append(favBtn);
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

            row.append(textWrap, delBtn);
            listEl.append(row);
        });
        container.append(listEl);
    }

    function render() {
        if (!mounted || !root) return;
        dragCleanup?.();
        dragCleanup = null;

        const s = getSettings();
        const skin = normalizeSkinMode(s.immersiveMusicSkinMode);
        if (skin !== 'ambient') {
            stopAmbientFxLoop();
        }
        const immersionLevel = normalizeImmersionLevel(s.immersiveMusicImmersionLevel);
        const playMode = normalizePlayMode(s.immersiveMusicPlayMode);
        const coverSrc = currentTrack?.cover || DEFAULT_COVER_SVG;
        const activeLineText = activeLyricIndex >= 0 ? parsedLyrics[activeLyricIndex]?.text || '' : '';
        const nextLineText = activeLyricIndex >= 0 ? parsedLyrics[activeLyricIndex + 1]?.text || '' : (parsedLyrics[0]?.text || '');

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

        // 3. 悬浮同步歌词态
        if (skin === 'lyrics') {
            const bar = document.createElement('div');
            bar.className = 'bbt-im-lyrics-bar bbt-im-surface';

            const main = document.createElement('div');
            main.className = 'bbt-im-lyrics-main';
            main.textContent = activeLineText || (currentTrack ? `${currentTrack.title} - ${currentTrack.artist}` : '声临其境 · 点下方按钮选歌播放');

            const next = document.createElement('div');
            next.className = 'bbt-im-lyrics-next';
            next.textContent = nextLineText || (currentTrack ? `融入：${IMMERSIVE_MUSIC_LEVEL_META[immersionLevel].label}` : '支持同步歌词与剧情融入');

            const tools = document.createElement('div');
            tools.className = 'bbt-im-lyrics-tools';

            const songTag = document.createElement('span');
            songTag.className = 'bbt-im-lyrics-song';
            songTag.textContent = currentTrack ? currentTrack.title : '未播放';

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

            tools.append(songTag, prevBtn, playBtn, nextBtn, expandBtn, skinBtn);
            bar.append(main, next, tools);
            root.append(bar);

            attachDragBehavior(bar);
            clampPositionToViewport();
            return;
        }

        // 4. 情景微条态（Ambient Micro-Bar：4 款子风格 + 独立底壳调透 + 条下 56px 渐隐微特效）
        if (skin === 'ambient') {
            ambientIsLightHost = detectIsLightHostTheme();
            const ambStyle = normalizeAmbientStyle(s.immersiveMusicAmbientStyle);
            const ambFxSetting = normalizeAmbientFxMode(s.immersiveMusicAmbientFx);
            const ambDensity = normalizeAmbientDensity(s.immersiveMusicAmbientDensity);
            const ambOpacity = clampAmbientOpacity(s.immersiveMusicAmbientOpacity);

            if (currentTrack?.cover) {
                tryExtractCoverAuraRgb(currentTrack.cover);
            } else {
                activeCoverAuraRgb = '';
            }

            const wrap = document.createElement('div');
            wrap.className = `bbt-im-amb-wrap${ambientIsLightHost ? ' is-light-host' : ''}${s.immersiveMusicAmbientAutoDim !== false ? ' is-auto-dim' : ''}${ambientPopoverOpen ? ' is-popover-open' : ''}`;

            const bar = document.createElement('div');
            bar.className = 'bbt-im-amb-bar';
            bar.dataset.ambStyle = ambStyle;
            bar.title = '按住拖动（近中线自动轻磁吸）；右侧可调毛玻璃透明度、切换 4 款风格与渐隐微特效';

            // 左侧前导微件：随 4 款子风格自适应切换
            if (ambStyle !== 'editorial') {
                const lead = document.createElement('div');
                lead.className = 'bbt-im-amb-lead';

                if (ambStyle === 'aura') {
                    const miniCover = document.createElement('img');
                    miniCover.className = 'bbt-im-amb-cover';
                    miniCover.src = coverSrc;
                    miniCover.alt = '';
                    lead.append(miniCover);
                } else if (ambStyle === 'acoustic') {
                    const timeEl = document.createElement('span');
                    timeEl.className = 'bbt-im-amb-time';
                    timeEl.textContent = formatDurationSeconds(Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
                    lead.append(timeEl);
                }

                if (ambStyle === 'vision' || ambStyle === 'aura') {
                    const eq = document.createElement('span');
                    eq.className = 'bbt-im-amb-eq';
                    eq.setAttribute('aria-hidden', 'true');
                    eq.innerHTML = '<span></span><span></span><span></span>';
                    lead.append(eq);
                }

                bar.append(lead);
            }

            // 单行羽化歌词视窗
            const lyricVp = document.createElement('div');
            lyricVp.className = 'bbt-im-amb-lyric-vp';
            const lyricLine = document.createElement('div');
            lyricLine.className = 'bbt-im-amb-lyric';
            lyricLine.textContent = activeLineText
                || (currentTrack ? `${currentTrack.title} · ${currentTrack.artist}` : '声临其境 · 点右侧展开选歌');
            lyricVp.append(lyricLine);

            // 右侧极微控制栏（平时半隐不抢正文，悬停/轻点清晰显现）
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
            tuneBtn.title = '调节毛玻璃透明度 / 切换 4 款微条风格与情景微特效';
            tuneBtn.innerHTML = '<i class="fa-solid fa-sliders"></i>';
            tuneBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                ambientPopoverOpen = !ambientPopoverOpen;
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

            // 条下 56px 渐隐情景特效裙摆（pointer-events: none 完全穿透）
            const curtain = document.createElement('div');
            curtain.className = 'bbt-im-amb-curtain';
            curtain.setAttribute('aria-hidden', 'true');
            const mistEl = document.createElement('div');
            mistEl.className = 'bbt-im-amb-mist';
            const canvasEl = document.createElement('canvas');
            canvasEl.className = 'bbt-im-amb-canvas';
            curtain.append(mistEl, canvasEl);

            // 微条内置快调浮层
            const pop = document.createElement('div');
            pop.className = 'bbt-im-amb-pop';

            // 1) 4 款高级子风格快切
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

            // 2) 毛玻璃底壳浓度滑杆（无重绘顺滑实时调节）
            const opacityRow = document.createElement('div');
            opacityRow.className = 'bbt-im-amb-pop-row';
            const opLabel = document.createElement('span');
            opLabel.textContent = '毛玻璃';
            opLabel.style.opacity = '0.82';
            const opRange = document.createElement('input');
            opRange.type = 'range';
            opRange.className = 'bbt-im-range';
            opRange.min = '8';
            opRange.max = '92';
            opRange.value = String(Math.round(ambOpacity * 100));
            const opVal = document.createElement('span');
            opVal.style.fontFamily = 'ui-monospace, monospace';
            opVal.style.width = '30px';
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
            opacityRow.append(opLabel, opRange, opVal);

            // 3) 8 档情景微特效快切
            const fxGrid = document.createElement('div');
            fxGrid.className = 'bbt-im-amb-pop-grid4';
            for (const fxKey of ['auto', 'snow', 'rain', 'petals', 'fireflies', 'embers', 'mist', 'off']) {
                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = `bbt-im-amb-pop-chip${ambFxSetting === fxKey ? ' is-active' : ''}`;
                chip.textContent = IMMERSIVE_MUSIC_AMBIENT_FX_META[fxKey].shortLabel;
                chip.title = IMMERSIVE_MUSIC_AMBIENT_FX_META[fxKey].label;
                chip.addEventListener('click', () => {
                    s.immersiveMusicAmbientFx = fxKey;
                    saveSettings?.();
                    onAmbientSettingsChange?.();
                    render();
                });
                fxGrid.append(chip);
            }

            // 4) 特效浓度 + 闲置按钮半隐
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

            pop.append(styleGrid, opacityRow, fxGrid, footRow);
            wrap.append(bar, curtain, pop);
            root.append(wrap);

            attachDragBehavior(bar);
            clampPositionToViewport();
            resizeAmbientCanvas();
            ambientActiveFx = '';
            applyAmbientCssVariables();
            updateLivePlaybackDom();
            syncAmbientPopoverFlip();
            return;
        }

        // 5. 完整音乐面板态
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
            { mode: 'ambient', icon: 'fa-wand-magic-sparkles', title: '情景微条态（极窄毛玻璃 · 渐隐微特效）' },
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

        // 当前歌曲信息区
        const now = document.createElement('div');
        now.className = 'bbt-im-now';
        const cover = document.createElement('img');
        cover.className = 'bbt-im-full-cover';
        cover.src = coverSrc;
        cover.alt = '';

        const nowInfo = document.createElement('div');
        nowInfo.className = 'bbt-im-now-info';
        const nowTitle = document.createElement('div');
        nowTitle.className = 'bbt-im-now-title';
        nowTitle.textContent = currentTrack ? currentTrack.title : '尚未选择曲目';
        const nowArtist = document.createElement('div');
        nowArtist.className = 'bbt-im-now-artist';
        nowArtist.textContent = currentTrack
            ? `${currentTrack.artist}${currentTrack.source === 'companion' ? ' · 外置伴侣' : ''}`
            : '在下方搜歌、导入歌单或按剧情找歌';
        nowInfo.append(nowTitle, nowArtist);

        const favNowBtn = document.createElement('button');
        favNowBtn.type = 'button';
        favNowBtn.className = 'bbt-im-icon-btn';
        favNowBtn.title = isTrackInMyPlaylist(currentTrack) ? '移出我的歌单' : '收藏到我的歌单';
        favNowBtn.innerHTML = isTrackInMyPlaylist(currentTrack)
            ? '<i class="fa-solid fa-heart" style="color:#ff6b81"></i>'
            : '<i class="fa-regular fa-heart"></i>';
        favNowBtn.addEventListener('click', () => toggleFavoriteTrack(currentTrack));

        now.append(cover, nowInfo, favNowBtn);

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
                manualLyricScrollPauseUntil = 0;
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

        // 同步歌词区
        const lyricBox = document.createElement('div');
        lyricBox.className = 'bbt-im-lyric-box';
        const markManualLyricScroll = () => {
            manualLyricScrollPauseUntil = Date.now() + 3500;
        };
        lyricBox.addEventListener('wheel', markManualLyricScroll, { passive: true });
        lyricBox.addEventListener('touchmove', markManualLyricScroll, { passive: true });
        if (parsedLyrics.length > 0) {
            parsedLyrics.forEach((entry, i) => {
                const line = document.createElement('div');
                line.className = `bbt-im-lyric-line${i === activeLyricIndex ? ' is-active' : ''}`;
                line.textContent = entry.text;
                line.addEventListener('click', () => {
                    if (currentTrack?.source !== 'companion' && Number.isFinite(entry.time)) {
                        manualLyricScrollPauseUntil = 0;
                        audio.currentTime = entry.time;
                        updateLivePlaybackDom();
                        scrollActiveLyricIntoView({ smooth: true, force: true });
                    }
                });
                lyricBox.append(line);
            });
        } else {
            const noLrc = document.createElement('div');
            noLrc.style.opacity = '0.62';
            noLrc.textContent = currentTrack?.lrc
                ? currentTrack.lrc.slice(0, 140)
                : (currentTrack ? '纯音乐 / 暂无同步歌词' : '播放歌曲后在此同步显示歌词');
            lyricBox.append(noLrc);
        }

        // 底部 4 标签抽屉
        const tabs = document.createElement('div');
        tabs.className = 'bbt-im-tabs';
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
                render();
                if (def.id === 'netease') {
                    void ensureUserPlaylistsLoaded(false);
                }
            });
            tabs.append(tabBtn);
        }

        const drawer = document.createElement('div');
        drawer.className = 'bbt-im-drawer';
        renderDrawerContent(drawer);

        card.append(header, now, immersionRow, progressRow, controls, lyricBox, tabs, drawer);
        root.append(card);

        attachDragBehavior(header);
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
        if (lyricSwitchTimer) {
            clearTimeout(lyricSwitchTimer);
            lyricSwitchTimer = null;
        }
        ambientParticles = [];
        ambientRipples = [];
        ambientPopoverOpen = false;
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
                applyAmbientCssVariables();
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
