import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildImmersiveMusicPrompt,
    exportPlaylistToJson,
    exportPlaylistToPlainText,
    extractStoryMusicQuery,
    findActiveLyricIndex,
    formatDurationSeconds,
    getLyricSnippetForPrompt,
    mergeTracksDedupe,
    normalizeApiMode,
    normalizeNeteaseCookie,
    normalizeTrack,
    parseCustomStoryMoodRules,
    parseImportedPlaylistPayload,
    parseLrcLyrics,
    parseNeteasePlaylistId,
    parsePlainTextPlaylist,
    stripNonStoryMarkup,
} from '../src/features/immersiveMusicCore.js';

test('parseLrcLyrics handles multi-timestamp lines, ms precision and chronological sorting', () => {
    const lrc = [
        '[ti:夜曲]',
        '[00:12.50][01:02.345]为你弹奏萧邦的夜曲',
        '[00:05.2]一群嗜血的蚂蚁',
        '[00:20.00]   ',
        '[00:18.10]纪念我死去的爱情',
    ].join('\n');

    const parsed = parseLrcLyrics(lrc);
    assert.equal(parsed.length, 4);
    assert.equal(parsed[0].text, '一群嗜血的蚂蚁');
    assert.ok(Math.abs(parsed[0].time - 5.2) < 1e-6);
    assert.equal(parsed[1].text, '为你弹奏萧邦的夜曲');
    assert.ok(Math.abs(parsed[1].time - 12.5) < 1e-6);
    assert.equal(parsed[2].text, '纪念我死去的爱情');
    assert.ok(Math.abs(parsed[2].time - 18.1) < 1e-6);
    assert.equal(parsed[3].text, '为你弹奏萧邦的夜曲');
    assert.ok(Math.abs(parsed[3].time - 62.345) < 1e-6);

    assert.equal(findActiveLyricIndex(parsed, 1.0), -1);
    assert.equal(findActiveLyricIndex(parsed, 5.2), 0);
    assert.equal(findActiveLyricIndex(parsed, 15.0), 1);
    assert.equal(findActiveLyricIndex(parsed, 80.0), 3);

    const snippet = getLyricSnippetForPrompt(parsed, 1);
    assert.equal(snippet, '为你弹奏萧邦的夜曲 / 纪念我死去的爱情 / 为你弹奏萧邦的夜曲');
});

test('getLyricSnippetForPrompt falls back to plain lyrics when no LRC timestamps exist', () => {
    const snippet = getLyricSnippetForPrompt([], -1, '晚风吹过旧街口\n灯火映在你眼眸\n无需言语也温柔\n第四行应截断');
    assert.equal(snippet, '晚风吹过旧街口 / 灯火映在你眼眸 / 无需言语也温柔');
});

test('parseNeteasePlaylistId and normalizeNeteaseCookie parse all common user inputs', () => {
    assert.equal(parseNeteasePlaylistId('3778678'), '3778678');
    assert.equal(parseNeteasePlaylistId('https://music.163.com/#/playlist?id=24381616'), '24381616');
    assert.equal(parseNeteasePlaylistId('https://y.music.163.com/m/playlist?id=987654321&userid=123'), '987654321');
    assert.equal(parseNeteasePlaylistId('https://music.163.com/playlist/55667788/'), '55667788');
    assert.equal(parseNeteasePlaylistId('not-a-playlist'), '');

    assert.equal(normalizeNeteaseCookie('  '), '');
    assert.equal(normalizeNeteaseCookie('abc123token'), 'MUSIC_U=abc123token');
    assert.equal(normalizeNeteaseCookie('MUSIC_U=abc123; __csrf=xyz'), 'MUSIC_U=abc123; __csrf=xyz');
});

test('extractStoryMusicQuery strips hidden reasoning tags and supports custom user rules', () => {
    // <think> 中的“战斗爆炸”不应干扰可见正文里的雨夜离别情绪
    const story = '<think>分析一下是不是要写战斗和爆炸，先不写。</think>\n```html\n<div>战斗</div>\n```\n窗外正下着暴雨，她在雨夜里轻轻擦去眼泪，独自告别。';
    const clean = stripNonStoryMarkup(story);
    assert.equal(clean.includes('爆炸'), false);

    const extracted = extractStoryMusicQuery(story);
    assert.equal(extracted.moodLabel, '雨夜忧伤');
    assert.ok(extracted.matchedKeywords.includes('暴雨'));

    // 自定义规则优先于内置规则
    const customRulesText = '雨夜,告别 => 日系钢琴 坂本龙一\n海边,落日 -> CityPop';
    const parsedRules = parseCustomStoryMoodRules(customRulesText);
    assert.equal(parsedRules.length, 2);

    const customExtracted = extractStoryMusicQuery(story, customRulesText);
    assert.equal(customExtracted.query, '日系钢琴 坂本龙一');
});

test('buildImmersiveMusicPrompt enforces strict zero-residue guards', () => {
    const sampleTrack = normalizeTrack({
        id: '1001',
        source: 'netease',
        title: '晴天',
        artist: '周杰伦',
        album: '叶惠美',
    });

    // 1. 总开关关闭 -> 必须为空
    assert.equal(buildImmersiveMusicPrompt({
        enabled: false,
        immersionLevel: 'deep',
        track: sampleTrack,
        isPlaying: true,
        lyricSnippet: '刮风这天我试过握着你手',
    }), '');

    // 2. 融入程度为 off（纯听歌）-> 必须为空
    assert.equal(buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'off',
        track: sampleTrack,
        isPlaying: true,
        lyricSnippet: '刮风这天我试过握着你手',
    }), '');

    // 3. 无曲目 -> 必须为空
    assert.equal(buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'medium',
        track: null,
        isPlaying: true,
    }), '');

    // 4. 暂停且未开启暂停保持 -> 必须为空
    assert.equal(buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'subtle',
        track: sampleTrack,
        isPlaying: false,
        injectWhenPaused: false,
    }), '');

    // 5. 暂停但开启了暂停保持 -> 正常注入
    const pausedPrompt = buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'subtle',
        track: sampleTrack,
        isPlaying: false,
        injectWhenPaused: true,
    });
    assert.ok(pausedPrompt.includes('《晴天》'));
    assert.ok(pausedPrompt.includes('轻度（氛围点缀）'));

    // 6. 外置伴侣模式无需浏览内 isPlaying 也应注入
    const companionTrack = normalizeTrack({
        source: 'companion',
        title: '富士山下',
        artist: '陈奕迅',
    });
    const companionPrompt = buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'deep',
        track: companionTrack,
        isPlaying: false,
        lyricSnippet: '谁都只得那双手',
    });
    assert.ok(companionPrompt.includes('《富士山下》'));
    assert.ok(companionPrompt.includes('谁都只得那双手'));
    assert.ok(companionPrompt.includes('深度（声画同频 / 歌词台词融入）'));
});

test('buildImmersiveMusicPrompt supports custom prompt templates and duration formatting', () => {
    const track = normalizeTrack({
        source: 'local',
        title: 'Summer',
        artist: '久石让',
        album: '菊次郎的夏天',
    });
    const rendered = buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'medium',
        track,
        isPlaying: true,
        moodLabel: '轻松日常',
        customTemplate: 'BGM={{title}}|{{artist}}|{{album}}|{{mood}}|{{level_label}}',
    });
    assert.equal(rendered, 'BGM=Summer|久石让|菊次郎的夏天|轻松日常|中度（情绪与意象共振）');
    assert.equal(formatDurationSeconds(0), '00:00');
    assert.equal(formatDurationSeconds(125.9), '02:05');
});

test('normalizeApiMode defaults to builtin and supports all modes', () => {
    assert.equal(normalizeApiMode(''), 'builtin');
    assert.equal(normalizeApiMode('unknown'), 'builtin');
    assert.equal(normalizeApiMode('builtin'), 'builtin');
    assert.equal(normalizeApiMode('netease'), 'netease');
    assert.equal(normalizeApiMode('local'), 'local');
});

test('parsePlainTextPlaylist parses diverse text song list formats and deduplicates', () => {
    const raw = [
        '# 我的常用歌单',
        '1. 晴天 - 周杰伦',
        '02、孤勇者 — 陈奕迅',
        '《起风了》 买辣椒也用券',
        '平凡之路',
        '晴天 - 周杰伦',
        '// 注释行应跳过',
        '- 夜曲 / 周杰伦',
    ].join('\n');

    const tracks = parsePlainTextPlaylist(raw);
    assert.equal(tracks.length, 5);
    assert.equal(tracks[0].title, '晴天');
    assert.equal(tracks[0].artist, '周杰伦');
    assert.equal(tracks[0].source, 'query');
    assert.equal(tracks[1].title, '孤勇者');
    assert.equal(tracks[1].artist, '陈奕迅');
    assert.equal(tracks[2].title, '起风了');
    assert.equal(tracks[2].artist, '买辣椒也用券');
    assert.equal(tracks[3].title, '平凡之路');
    assert.equal(tracks[3].artist, '');
    assert.equal(tracks[4].title, '夜曲');
    assert.equal(tracks[4].artist, '周杰伦');
});

test('exportPlaylistToJson / exportPlaylistToPlainText roundtrip with parseImportedPlaylistPayload and mergeTracksDedupe', () => {
    const initial = [
        normalizeTrack({ id: 'netease_1901371647', source: 'netease', songId: '1901371647', title: '孤勇者', artist: '陈奕迅' }),
        normalizeTrack({ id: 'local_1', source: 'local', localKey: 'local_1', title: '本机曲目', artist: '我' }),
        normalizeTrack({ id: 'q_1', source: 'query', title: '平凡之路', artist: '朴树' }),
    ];

    const plain = exportPlaylistToPlainText(initial);
    assert.equal(plain, '孤勇者 - 陈奕迅\n本机曲目 - 我\n平凡之路 - 朴树');

    const json = exportPlaylistToJson(initial, '测试备份');
    const parsedJson = parseImportedPlaylistPayload(json);
    assert.equal(parsedJson.format, 'json');
    assert.equal(parsedJson.name, '测试备份');
    // 本地 Blob 曲目不导出进 JSON
    assert.equal(parsedJson.tracks.length, 2);
    assert.equal(parsedJson.tracks[0].songId, '1901371647');

    const parsedText = parseImportedPlaylistPayload('晴天 - 周杰伦\n平凡之路 - 朴树');
    assert.equal(parsedText.format, 'text');
    assert.equal(parsedText.tracks.length, 2);

    const merged = mergeTracksDedupe(parsedJson.tracks, parsedText.tracks);
    assert.equal(merged.addedCount, 1);
    assert.equal(merged.tracks.length, 3);
});
