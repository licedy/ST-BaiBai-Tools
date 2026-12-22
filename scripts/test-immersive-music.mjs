import test from 'node:test';
import assert from 'node:assert/strict';

import {
    IMMERSIVE_MUSIC_AMBIENT_RADIO_COLOR_META,
    buildImmersiveMusicPrompt,
    buildSubApiSongPickerMessages,
    clampAmbientDrawerHeight,
    clampAmbientOpacity,
    clampAmbientSidePad,
    clampLyricBoxHeight,
    exportPlaylistToJson,
    exportPlaylistToPlainText,
    extractExplicitSongFromStory,
    extractMainApiBgmDirective,
    extractStoryMusicQuery,
    findActiveLyricIndex,
    formatDurationSeconds,
    formatFullLyricsCopyText,
    formatLyricEntryCopyText,
    formatLyricLineForDisplay,
    formatTrackCopyText,
    getLyricSnippetForPrompt,
    isInstrumentalOnlyLyrics,
    isMetadataLyricLine,
    mergeTracksDedupe,
    normalizeAmbientDensity,
    normalizeAmbientDockMode,
    normalizeAmbientDrawerTab,
    normalizeAmbientFxMode,
    normalizeAmbientRadioColor,
    normalizeAmbientStyle,
    normalizeApiMode,
    normalizeLyricTransMode,
    normalizeNeteaseCookie,
    normalizeSkinMode,
    normalizeSubApiTiming,
    normalizeTrack,
    parseCustomStoryMoodRules,
    parseImportedPlaylistPayload,
    parseLrcLyrics,
    parseNeteasePlaylistId,
    parsePlainTextPlaylist,
    parseSubApiSongPickerResponse,
    rankStorySearchResults,
    resolveAmbientEffect,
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

test('getLyricSnippetForPrompt strips credit metadata, handles prelude smart segment, full_summary and current_line', () => {
    const richLrc = [
        '[00:00.00]作词 : 方文山',
        '[00:01.00]作曲 : 周杰伦',
        '[00:02.00]编曲 : 洪敬尧',
        '[00:03.00]制作人 : 周杰伦',
        '[00:15.00]故事的小黄花',
        '[00:18.00]从出生那年就飘着',
        '[00:22.00]童年的荡秋千',
        '[00:25.00]随记忆一直晃到现在',
        '[00:30.00]吹着前奏望着天空',
        '[00:34.00]我想起花瓣试着掉落',
        '[00:39.00]为你翘课的那一天',
        '[00:42.00]花落的那一天',
        '[00:45.00]教室的那一间',
        '[00:48.00]我怎么看不见',
        '[00:52.00]消失的下雨天',
        '[00:55.00]我好想再淋一遍',
    ].join('\n');

    const parsed = parseLrcLyrics(richLrc);
    assert.equal(isMetadataLyricLine('作词 : 方文山'), true);
    assert.equal(isMetadataLyricLine('故事的小黄花'), false);

    // 1. 刚切歌还在前奏或作词名单（activeIndex = 1）时，segment 模式必须跳过作词作曲并提取 7 句核心段落！
    const preludeSegment = getLyricSnippetForPrompt(parsed, 1, '', { lyricMode: 'segment' });
    assert.equal(preludeSegment.includes('作词'), false);
    assert.equal(preludeSegment.includes('编曲'), false);
    assert.equal(preludeSegment.split(' / ').length, 7);
    assert.ok(preludeSegment.includes('为你翘课的那一天'));

    // 2. 正在唱到第 8 行（吹着前奏望着天空）时，segment 取前 1 句 + 当前句 + 后 5 句连贯段落
    const playingSegment = getLyricSnippetForPrompt(parsed, 8, '', { lyricMode: 'segment' });
    const playingLines = playingSegment.split(' / ');
    assert.equal(playingLines.length, 7);
    assert.equal(playingLines[0], '随记忆一直晃到现在');
    assert.equal(playingLines[1], '吹着前奏望着天空');

    // 3. full_summary 提取全曲去重核心句
    const summary = getLyricSnippetForPrompt(parsed, -1, '', { lyricMode: 'full_summary' });
    assert.equal(summary.includes('作曲'), false);
    assert.equal(summary.split(' / ').length, 12);

    // 4. current_line 兼容 3 句极简实时模式与无时间戳回退
    const plainCurrent = getLyricSnippetForPrompt(
        [],
        -1,
        '作词：某某\n晚风吹过旧街口\n灯火映在你眼眸\n无需言语也温柔\n第四行应截断',
        { lyricMode: 'current_line' },
    );
    assert.equal(plainCurrent, '晚风吹过旧街口 / 灯火映在你眼眸 / 无需言语也温柔');

    // 5. 纯音乐占位歌词不注入伪台词
    const instLrc = '[00:00.00]纯音乐，请欣赏';
    assert.equal(isInstrumentalOnlyLyrics(instLrc), true);
    assert.equal(getLyricSnippetForPrompt(parseLrcLyrics(instLrc), 0), '');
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

test('extractExplicitSongFromStory recognizes in-story songs while ignoring books/manuals/contracts', () => {
    const nonMusic = '他翻开了桌上的古籍《九阴真经》，随后又签下了那份《保密协议》。';
    assert.equal(extractExplicitSongFromStory(nonMusic), null);

    const withArtist = '耳机里正单曲循环着周杰伦的《晴天》，窗外的蝉鸣忽远忽近。';
    const m1 = extractExplicitSongFromStory(withArtist);
    assert.ok(m1);
    assert.equal(m1.title, '晴天');
    assert.equal(m1.artist, '周杰伦');
    assert.equal(m1.query, '晴天 周杰伦');
    assert.equal(m1.explicitSong, true);

    const colonPlay = '车载屏幕亮着——正在播放：平凡之路 - 朴树';
    const m2 = extractExplicitSongFromStory(colonPlay);
    assert.ok(m2);
    assert.equal(m2.title, '平凡之路');
    assert.equal(m2.artist, '朴树');
});

test('extractStoryMusicQuery matches scenario+mood vocal pools, explicit songs, rotation and custom rules', () => {
    // <think> 中的“战斗爆炸”不应干扰可见正文里的雨夜离别情景
    const story = '<think>分析一下是不是要写战斗和爆炸，先不写。</think>\n```html\n<div>战斗</div>\n```\n窗外正下着暴雨，她在雨夜里轻轻擦去眼泪，独自告别。';
    const clean = stripNonStoryMarkup(story);
    assert.equal(clean.includes('爆炸'), false);

    const extracted = extractStoryMusicQuery(story, '', { rotationSeed: 0 });
    assert.equal(extracted.moodLabel, '雨夜思念 · 伤感离别');
    assert.ok(extracted.matchedKeywords.includes('暴雨'));
    assert.equal(extracted.query, '雨天 孙燕姿');
    assert.equal(extracted.candidates.length, 3);

    // 近期已播防重复轮换
    const rotated = extractStoryMusicQuery(story, '', {
        rotationSeed: 0,
        excludeTitles: ['雨天'],
    });
    assert.notEqual(rotated.candidates[0].title, '雨天');

    // 正文写到在听具体歌曲时直接最高优先（仅次于用户自定义规则）
    const explicitStory = '两人在酒吧吧台微醺碰杯，驻唱歌手正低声唱着伍佰的《Last Dance》。';
    const expExtracted = extractStoryMusicQuery(explicitStory);
    assert.equal(expExtracted.explicitSong, true);
    assert.equal(expExtracted.query, 'Last Dance 伍佰');

    // 自定义规则优先于内置规则，支持 | 多候选
    const customRulesText = '雨夜,告别 => 日系钢琴 坂本龙一 | 晴天 周杰伦\n海边,落日 -> CityPop';
    const parsedRules = parseCustomStoryMoodRules(customRulesText);
    assert.equal(parsedRules.length, 2);

    const customExtracted = extractStoryMusicQuery(story, customRulesText, { rotationSeed: 0 });
    assert.equal(customExtracted.query, '日系钢琴 坂本龙一');
});

test('rankStorySearchResults penalizes instrumental/BGM/karaoke tracks when vocalPreference is vocal', () => {
    const rawTracks = [
        normalizeTrack({ id: '1', source: 'netease', title: '雨夜伤感（纯音乐）', artist: '轻音乐馆' }),
        normalizeTrack({ id: '2', source: 'netease', title: '雨天 (伴奏)', artist: '孙燕姿' }),
        normalizeTrack({ id: '3', source: 'tencent', title: '雨天', artist: '孙燕姿' }),
    ];

    const vocalRanked = rankStorySearchResults(rawTracks, {
        targetTitle: '雨天',
        targetArtist: '孙燕姿',
        vocalPreference: 'vocal',
    });
    assert.equal(vocalRanked[0].id, '3');

    const instRanked = rankStorySearchResults(rawTracks, {
        vocalPreference: 'instrumental',
    });
    assert.equal(instRanked[0].id, '1');
});

test('Sub-API prompt builder & response parser handle JSON, <think> reasoning, keep and plain fallback', () => {
    const msgs = buildSubApiSongPickerMessages({
        storyText: '【角色】\n推开酒馆木门，吧台边放着一杯威士忌。',
        latestUserText: '我坐到她身边点了一杯金汤力。',
        currentTrack: { title: '孤勇者', artist: '陈奕迅' },
        vocalPreference: 'vocal',
        recentTrackTitles: ['孤勇者'],
    });
    assert.equal(msgs.length, 2);
    assert.ok(msgs[0].content.includes('正文点歌最高优先'));
    assert.ok(msgs[1].content.includes('《孤勇者》'));

    const parsedJson = parseSubApiSongPickerResponse(
        '<think>酒吧微醺暧昧场景，孤勇者太燃了不搭，换莫文蔚的阴天。</think>\n```json\n{"action":"switch","scene":"微醺酒吧夜谈","candidates":[{"title":"阴天","artist":"莫文蔚"},{"title":"迷宫","artist":"王若琳"}]}\n```',
    );
    assert.equal(parsedJson.action, 'switch');
    assert.equal(parsedJson.scene, '微醺酒吧夜谈');
    assert.equal(parsedJson.candidates.length, 2);
    assert.equal(parsedJson.candidates[0].query, '阴天 莫文蔚');

    const parsedKeep = parseSubApiSongPickerResponse('{"action":"keep","scene":"氛围依旧契合","candidates":[]}');
    assert.equal(parsedKeep.action, 'keep');

    const parsedPlain = parseSubApiSongPickerResponse('1. 晴天 - 周杰伦\n2. 七里香 - 周杰伦');
    assert.equal(parsedPlain.action, 'switch');
    assert.equal(parsedPlain.candidates[0].title, '晴天');
});

test('extractMainApiBgmDirective parses hidden HTML comment tags while ignoring unclosed <think> drafts', () => {
    // 流式生成还在 <think> 里打草稿时绝不能误触发搜歌
    const streamingThink = '<think>等会儿结尾可以配 <!--bgm: 孤勇者 - 陈奕迅 | 战斗--> 先构思正文...';
    assert.equal(extractMainApiBgmDirective(streamingThink), null);

    // 正文末尾输出隐藏 HTML 注释配乐标记
    const completedMsg = '<think>写完了。</think>\n雨停之后，阳光洒在教室窗台。\n<!--bgm: 晴天 - 周杰伦 | 校园雨后初晴-->';
    const dir = extractMainApiBgmDirective(completedMsg);
    assert.ok(dir);
    assert.equal(dir.title, '晴天');
    assert.equal(dir.artist, '周杰伦');
    assert.equal(dir.query, '晴天 周杰伦');
    assert.equal(dir.scene, '校园雨后初晴');
});

test('buildImmersiveMusicPrompt enforces strict zero-residue guards and supports main_api director mode', () => {
    const sampleTrack = normalizeTrack({
        id: '1001',
        source: 'netease',
        title: '晴天',
        artist: '周杰伦',
        album: '叶惠美',
    });

    // 1. 总开关关闭 -> 即使开启了 main_api 也必须严格为空（零残留）
    assert.equal(buildImmersiveMusicPrompt({
        enabled: false,
        immersionLevel: 'deep',
        track: sampleTrack,
        isPlaying: true,
        lyricSnippet: '刮风这天我试过握着你手',
        storyAutoSwitch: true,
        storySearchMode: 'main_api',
    }), '');

    // 2. 融入程度为 off（纯听歌）且未开启 main_api 选歌 -> 必须为空
    assert.equal(buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'off',
        track: sampleTrack,
        isPlaying: true,
        lyricSnippet: '刮风这天我试过握着你手',
        storyAutoSwitch: true,
        storySearchMode: 'sub_api',
    }), '');

    // 3. 融入程度为 off（纯听歌），但开启了 main_api 跟随正文选歌 -> 仅注入配乐联动指令，不注入歌词融入要求
    const directorOnly = buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'off',
        track: sampleTrack,
        isPlaying: true,
        storyAutoSwitch: true,
        storySearchMode: 'main_api',
    });
    assert.ok(directorOnly.includes('[剧情配乐实时联动指令]'));
    assert.equal(directorOnly.includes('[当前伴随剧情播放的背景音乐]'), false);

    // 4. 无曲目且非 main_api -> 必须为空
    assert.equal(buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'medium',
        track: null,
        isPlaying: true,
    }), '');

    // 5. 暂停且未开启暂停保持 -> 必须为空
    assert.equal(buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'subtle',
        track: sampleTrack,
        isPlaying: false,
        injectWhenPaused: false,
    }), '');

    // 6. 暂停但开启了暂停保持 -> 正常注入
    const pausedPrompt = buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'subtle',
        track: sampleTrack,
        isPlaying: false,
        injectWhenPaused: true,
    });
    assert.ok(pausedPrompt.includes('《晴天》'));
    assert.ok(pausedPrompt.includes('轻度（氛围点缀）'));

    // 7. 外置伴侣模式无需浏览器内 isPlaying 也应注入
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

test('normalizeApiMode and normalizeSubApiTiming default safely and support all modes', () => {
    assert.equal(normalizeApiMode(''), 'builtin');
    assert.equal(normalizeApiMode('unknown'), 'builtin');
    assert.equal(normalizeApiMode('builtin'), 'builtin');
    assert.equal(normalizeApiMode('netease'), 'netease');
    assert.equal(normalizeApiMode('local'), 'local');

    assert.equal(normalizeSubApiTiming(''), 'async_zero_delay');
    assert.equal(normalizeSubApiTiming('invalid'), 'async_zero_delay');
    assert.equal(normalizeSubApiTiming('async_zero_delay'), 'async_zero_delay');
    assert.equal(normalizeSubApiTiming('blocking_pre_inject'), 'blocking_pre_inject');
});

test('custom Main-API and Sub-API prompt templates render user edits and clear to zero residue when toggled off', () => {
    const sampleTrack = normalizeTrack({
        id: '2002',
        source: 'netease',
        title: '阴天',
        artist: '莫文蔚',
    });

    const customMainTpl = '[自定义主API配乐条目]\n当前={{current_title}}({{current_artist}})\n偏好={{vocal_guide}}\n请在末尾输出 <!--bgm: 歌名 - 歌手 | 场景-->';
    const activeMain = buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'off',
        track: sampleTrack,
        isPlaying: true,
        storyAutoSwitch: true,
        storySearchMode: 'main_api',
        vocalPreference: 'vocal',
        customMainApiTemplate: customMainTpl,
    });
    assert.ok(activeMain.includes('[自定义主API配乐条目]'));
    assert.ok(activeMain.includes('当前=阴天(莫文蔚)'));
    assert.ok(activeMain.includes('带有人声歌词的知名歌曲'));

    // 一旦关闭“根据剧情自动搜歌”、切换走 main_api 或关闭总开关，自定义主 API 注入词也必须立即 100% 清零
    assert.equal(buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'off',
        track: sampleTrack,
        isPlaying: true,
        storyAutoSwitch: false,
        storySearchMode: 'main_api',
        customMainApiTemplate: customMainTpl,
    }), '');
    assert.equal(buildImmersiveMusicPrompt({
        enabled: true,
        immersionLevel: 'off',
        track: sampleTrack,
        isPlaying: true,
        storyAutoSwitch: true,
        storySearchMode: 'sub_api',
        customMainApiTemplate: customMainTpl,
    }), '');
    assert.equal(buildImmersiveMusicPrompt({
        enabled: false,
        immersionLevel: 'deep',
        track: sampleTrack,
        isPlaying: true,
        storyAutoSwitch: true,
        storySearchMode: 'main_api',
        customTemplate: '自定义融入={{title}}',
        customMainApiTemplate: customMainTpl,
    }), '');

    // 副 API 自定义系统提示词模板编辑与 {{vocal_rule}} 渲染
    const customSubMsgs = buildSubApiSongPickerMessages({
        storyText: '夜晚的海风吹过甲板。',
        vocalPreference: 'instrumental',
        customSystemTemplate: '你是我的专属配乐师。\n{{vocal_rule}}\n请输出 JSON。',
    });
    assert.ok(customSubMsgs[0].content.startsWith('你是我的专属配乐师。'));
    assert.ok(customSubMsgs[0].content.includes('经典电影原声'));
    assert.ok(customSubMsgs[0].content.endsWith('请输出 JSON。'));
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

test('Ambient Micro-Bar skin, 4 luxury sub-styles, opacity bounds and story-linked micro-effects resolve accurately', () => {
    assert.equal(normalizeSkinMode('ambient'), 'ambient');
    assert.equal(normalizeSkinMode('AMBIENT'), 'ambient');
    assert.equal(normalizeSkinMode('invalid_skin'), 'pill');

    for (const st of ['vision', 'editorial', 'acoustic', 'aura']) {
        assert.equal(normalizeAmbientStyle(st), st);
    }
    assert.equal(normalizeAmbientStyle('unknown'), 'vision');

    for (const fx of ['auto', 'off', 'snow', 'rain', 'petals', 'fireflies', 'radio', 'mist']) {
        assert.equal(normalizeAmbientFxMode(fx), fx);
    }
    // 旧版存档中的暖烬（embers）自动无感迁移至电台（radio）
    assert.equal(normalizeAmbientFxMode('embers'), 'radio');
    assert.equal(normalizeAmbientFxMode('invalid'), 'auto');

    for (const dk of ['dock_auto', 'float']) {
        assert.equal(normalizeAmbientDockMode(dk), dk);
    }
    // 旧版 dock_top 自动归入置顶融栏 dock_auto（始终居最顶 0px + 自动下推可见顶栏 / 全屏无缝）
    assert.equal(normalizeAmbientDockMode('dock_top'), 'dock_auto');
    assert.equal(normalizeAmbientDockMode('invalid_dock'), 'dock_auto');

    assert.equal(normalizeAmbientDensity('subtle'), 'subtle');
    assert.equal(normalizeAmbientDensity('rich'), 'rich');
    assert.equal(normalizeAmbientDensity('other'), 'subtle');

    assert.equal(clampAmbientOpacity(undefined), 0.72);
    assert.equal(clampAmbientOpacity(-0.2), 0);
    assert.equal(clampAmbientOpacity(1.4), 1);
    assert.equal(clampAmbientOpacity(0.35), 0.35);

    // 自动随剧情/曲名/歌词切换渐隐微特效
    assert.equal(resolveAmbientEffect({ fxMode: 'auto', moodLabel: '雨夜思念 · 伤感离别' }).fx, 'rain');
    assert.equal(resolveAmbientEffect({ fxMode: 'auto', trackTitle: '发如雪' }).fx, 'snow');
    assert.equal(resolveAmbientEffect({ fxMode: 'auto', moodLabel: '微醺酒吧 · 霓虹电台' }).fx, 'radio');
    assert.equal(resolveAmbientEffect({ fxMode: 'auto', moodLabel: '古风江湖 · 侠客剑影' }).fx, 'petals');
    assert.equal(resolveAmbientEffect({ fxMode: 'auto', moodLabel: '深夜兜风 · 星空海边' }).fx, 'fireflies');
    assert.equal(resolveAmbientEffect({ fxMode: 'auto' }).fx, 'snow');
    assert.equal(resolveAmbientEffect({ fxMode: 'mist' }).auraRgb, '255, 255, 255');

    // 手动固定或关闭微特效优先于自动推导
    const manualRain = resolveAmbientEffect({ fxMode: 'rain', moodLabel: '古风初雪' });
    assert.equal(manualRain.fx, 'rain');
    assert.equal(manualRain.isAuto, false);
    assert.equal(resolveAmbientEffect({ fxMode: 'off', moodLabel: '雨夜思念' }).fx, 'off');
});

test('parseLrcLyrics synchronizes bilingual Chinese translations across separate tlyric/trans, dual-line timestamps, and Meting inline parens', () => {
    // 1. 独立 tlyric / VKeys trans（含 // 空占位符与近似时间戳对齐）
    const origLrc = [
        '[00:00.00] 作词 : Flo Rida / David Guetta',
        '[00:19.80]Scream out im in the building (hey!)',
        '[00:22.40]The club can\'t even handle me right now',
        '[00:26.10]Watchin\' you watchin\' me we go all out',
    ].join('\n');
    const transLrc = [
        '[00:00.00]//',
        '[00:19.85]大声尖叫 我已登场',
        '[00:22.40]此刻整个夜店都无法招架我的锋芒',
        '[00:26.05]//',
    ].join('\n');

    const bilingual = parseLrcLyrics(origLrc, transLrc);
    assert.equal(bilingual.length, 4);
    assert.equal(bilingual[1].text, 'Scream out im in the building (hey!)');
    assert.equal(bilingual[1].trans, '大声尖叫 我已登场');
    assert.equal(bilingual[2].text, 'The club can\'t even handle me right now');
    assert.equal(bilingual[2].trans, '此刻整个夜店都无法招架我的锋芒');
    // `//` 占位符必须被干净过滤，绝不显示成无意义斜杠
    assert.equal(bilingual[3].trans, '');

    // 2. Meting 内联双语格式：`Foreign line (中文译文)` 自动拆分，且绝不误拆英文 `(hey!)` 或纯中文 `(伴唱)`
    const metingLrc = [
        '[00:10.00]Scream out im in the building (hey!)',
        '[00:14.00]They watchin i know this (我知道他们都在注视着我)',
        '[00:18.00]为你弹奏萧邦的夜曲（纪念我死去的爱情）',
    ].join('\n');
    const parsedMeting = parseLrcLyrics(metingLrc);
    assert.equal(parsedMeting[0].text, 'Scream out im in the building (hey!)');
    assert.equal(parsedMeting[0].trans, '');
    assert.equal(parsedMeting[1].text, 'They watchin i know this');
    assert.equal(parsedMeting[1].trans, '我知道他们都在注视着我');
    assert.equal(parsedMeting[2].text, '为你弹奏萧邦的夜曲（纪念我死去的爱情）');
    assert.equal(parsedMeting[2].trans, '');

    // 3. 同一时间戳双行合并（外文行 + 中文译文行）
    const dualLineLrc = [
        '[00:30.00]君の名は',
        '[00:30.00]你的名字',
    ].join('\n');
    const parsedDual = parseLrcLyrics(dualLineLrc);
    assert.equal(parsedDual.length, 1);
    assert.equal(parsedDual[0].text, '君の名は');
    assert.equal(parsedDual[0].trans, '你的名字');
});

test('Quick copy formatters, bilingual display modes, prompt injection, and layout clamps work accurately', () => {
    const track = normalizeTrack({
        id: 'netease_17793656',
        source: 'netease',
        songId: '17793656',
        title: 'Club Can\'t Handle Me',
        artist: 'Flo Rida / David Guetta',
        lrc: '[00:22.40]The club can\'t even handle me right now',
        tlyric: '[00:22.40]此刻整个夜店都无法招架我的锋芒',
    });

    assert.equal(track.tlyric, '[00:22.40]此刻整个夜店都无法招架我的锋芒');
    assert.equal(formatTrackCopyText(track), 'Club Can\'t Handle Me - Flo Rida / David Guetta');
    assert.equal(formatTrackCopyText({ title: '无名曲', artist: '' }), '无名曲');

    const entries = parseLrcLyrics(track.lrc, track.tlyric);
    const entry = entries[0];

    const dispBi = formatLyricLineForDisplay(entry, 'bilingual');
    assert.equal(dispBi.primary, 'The club can\'t even handle me right now');
    assert.equal(dispBi.secondary, '此刻整个夜店都无法招架我的锋芒');

    const dispOrig = formatLyricLineForDisplay(entry, 'orig');
    assert.equal(dispOrig.primary, 'The club can\'t even handle me right now');
    assert.equal(dispOrig.secondary, '');

    const dispTrans = formatLyricLineForDisplay(entry, 'trans');
    assert.equal(dispTrans.primary, '此刻整个夜店都无法招架我的锋芒');
    assert.equal(dispTrans.secondary, '');

    assert.equal(
        formatLyricEntryCopyText(entry, 'bilingual'),
        'The club can\'t even handle me right now\n此刻整个夜店都无法招架我的锋芒',
    );
    assert.equal(
        formatLyricEntryCopyText(entry, 'orig'),
        'The club can\'t even handle me right now',
    );

    const fullCopied = formatFullLyricsCopyText(entries, { track, transMode: 'bilingual' });
    assert.ok(fullCopied.startsWith('Club Can\'t Handle Me - Flo Rida / David Guetta'));
    assert.ok(fullCopied.includes('The club can\'t even handle me right now\n此刻整个夜店都无法招架我的锋芒'));

    const promptBi = getLyricSnippetForPrompt(entries, 0, track.lrc, { lyricMode: 'current_line', transMode: 'bilingual' });
    assert.equal(promptBi, 'The club can\'t even handle me right now（此刻整个夜店都无法招架我的锋芒）');

    const promptSegBi = getLyricSnippetForPrompt(entries, 0, track.lrc, { lyricMode: 'segment', transMode: 'bilingual' });
    assert.equal(promptSegBi, 'The club can\'t even handle me right now（此刻整个夜店都无法招架我的锋芒）');

    const promptTransOnly = getLyricSnippetForPrompt(entries, 0, track.lrc, { lyricMode: 'current_line', transMode: 'trans' });
    assert.equal(promptTransOnly, '此刻整个夜店都无法招架我的锋芒');

    const promptOrig = getLyricSnippetForPrompt(entries, 0, track.lrc, { lyricMode: 'current_line', transMode: 'orig' });
    assert.equal(promptOrig, 'The club can\'t even handle me right now');

    // Clamps & normalizers for resizable lyrics, rounded-corner safe padding, and ambient dropdown drawer
    assert.equal(normalizeLyricTransMode(''), 'bilingual');
    assert.equal(normalizeLyricTransMode('orig'), 'orig');
    assert.equal(normalizeLyricTransMode('trans'), 'trans');
    assert.equal(normalizeAmbientDrawerTab(''), 'lyrics');
    assert.equal(normalizeAmbientDrawerTab('playlist'), 'playlist');

    assert.equal(clampLyricBoxHeight(undefined), 132);
    assert.equal(clampLyricBoxHeight(30), 76);
    assert.equal(clampLyricBoxHeight(999), 380);
    assert.equal(clampAmbientSidePad(undefined), 22);
    assert.equal(clampAmbientSidePad(2), 8);
    assert.equal(clampAmbientSidePad(90), 44);
    assert.equal(clampAmbientDrawerHeight(undefined), 196);
    assert.equal(clampAmbientDrawerHeight(40), 96);
    assert.equal(clampAmbientDrawerHeight(900), 500);

    // Radio continuous ARGB color mode normalizer & metadata
    assert.equal(normalizeAmbientRadioColor(''), 'rgb');
    assert.equal(normalizeAmbientRadioColor('rgb'), 'rgb');
    assert.equal(normalizeAmbientRadioColor('theme'), 'theme');
    assert.equal(normalizeAmbientRadioColor('mono'), 'theme');
    assert.equal(normalizeAmbientRadioColor('invalid'), 'rgb');
    assert.equal(IMMERSIVE_MUSIC_AMBIENT_RADIO_COLOR_META.rgb.shortLabel, '电台·彩');
    assert.equal(IMMERSIVE_MUSIC_AMBIENT_RADIO_COLOR_META.theme.shortLabel, '电台·单');
});


