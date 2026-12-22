// 声临其境（沉浸听歌）— 纯核心逻辑（零 DOM / 网络强依赖，便于单测）
// 职责：
// 1. LRC 逐句歌词解析、制作人员杂讯过滤、多档歌词段落摘取（智能精华段落 / 全曲核心摘要 / 实时当前句）；
// 2. 网易云歌单链接/ID 解析、Cookie 规范化、曲目结构归一化、人声/纯音乐候选排序；
// 3. 三引擎剧情选歌核心逻辑：
//    - 免 API 本地引擎：正文点歌/听歌精准识别 + 16 组「具体情景 + 情绪」真实人声代表曲库轮换；
//    - 副 API 选歌引擎：读取最近剧情构建选歌消息与容错 JSON/文本响应解析；
//    - 主 API 跟随正文引擎：配乐联动指令构建与 <!--bgm: 歌名 - 歌手 | 情景--> 隐藏标记提取；
// 4. 4 档剧情融入提示词构建与「严格零残留」守卫。

const IMMERSIVE_MUSIC_PROMPT_KEY = 'bai_bai_toolkit_immersive_music';
const IMMERSIVE_MUSIC_SKIN_MODES = new Set(['pill', 'vinyl', 'lyrics', 'ambient', 'full']);
const IMMERSIVE_MUSIC_AMBIENT_STYLES = new Set(['vision', 'editorial', 'acoustic', 'aura']);
const IMMERSIVE_MUSIC_AMBIENT_DOCK_MODES = new Set(['dock_auto', 'float']);
const IMMERSIVE_MUSIC_AMBIENT_FX_MODES = new Set(['auto', 'off', 'snow', 'rain', 'petals', 'fireflies', 'radio', 'mist']);
const IMMERSIVE_MUSIC_AMBIENT_RADIO_COLORS = new Set(['rgb', 'theme']);
const IMMERSIVE_MUSIC_AMBIENT_DENSITIES = new Set(['subtle', 'rich']);
const IMMERSIVE_MUSIC_PLAY_MODES = new Set(['list', 'single', 'shuffle']);
const IMMERSIVE_MUSIC_API_MODES = new Set(['builtin', 'netease', 'meting', 'local']);
const IMMERSIVE_MUSIC_QUALITIES = new Set(['standard', 'higher', 'exhigh', 'lossless']);
const IMMERSIVE_MUSIC_IMMERSION_LEVELS = new Set(['off', 'subtle', 'medium', 'deep']);
const IMMERSIVE_MUSIC_LYRIC_MODES = new Set(['segment', 'full_summary', 'current_line']);
const IMMERSIVE_MUSIC_LYRIC_TRANS_MODES = new Set(['bilingual', 'orig', 'trans']);
const IMMERSIVE_MUSIC_AMBIENT_DRAWER_TABS = new Set(['lyrics', 'playlist']);
const IMMERSIVE_MUSIC_STORY_SEARCH_MODES = new Set(['local', 'sub_api', 'main_api']);
const IMMERSIVE_MUSIC_VOCAL_PREFERENCES = new Set(['vocal', 'any', 'instrumental']);
const IMMERSIVE_MUSIC_SUB_API_SOURCES = new Set(['custom', 'shared', 'st_main']);
const IMMERSIVE_MUSIC_SUB_API_TIMINGS = new Set(['async_zero_delay', 'blocking_pre_inject']);

const IMMERSIVE_MUSIC_LYRIC_TRANS_META = {
    bilingual: { label: '双语对照（原文 + 中文译文）', shortLabel: '原+译' },
    orig: { label: '仅显示原文歌词', shortLabel: '原文' },
    trans: { label: '仅显示中文译文（无译文回退原文）', shortLabel: '译文' },
};

const IMMERSIVE_MUSIC_AMBIENT_STYLE_META = {
    vision: { label: '原生极简（脉冲微光）', shortLabel: '极简' },
    editorial: { label: '留白书签（衬线居中）', shortLabel: '书签' },
    acoustic: { label: '声学时间码（顶弦进度）', shortLabel: '时间码' },
    aura: { label: '微封面拾色（微缩专辑）', shortLabel: '微封面' },
};

const IMMERSIVE_MUSIC_AMBIENT_DOCK_META = {
    dock_auto: { label: '贴顶融栏（居最顶 0px · 自动下推可见顶栏 / 全屏无缝）', shortLabel: '贴顶融栏' },
    float: { label: '自由悬浮（可拖拽 · 可调透明）', shortLabel: '自由悬浮' },
};

const IMMERSIVE_MUSIC_AMBIENT_FX_META = {
    auto: { label: '随情景自动联动', shortLabel: '自动' },
    snow: { label: '初雪落絮', shortLabel: '初雪' },
    rain: { label: '细雨微澜', shortLabel: '细雨' },
    petals: { label: '落花微尘', shortLabel: '落花' },
    fireflies: { label: '星尘萤火（跟随美化）', shortLabel: '萤火' },
    radio: { label: '律动电台（连绵流光灯带 · 再点一下切换七彩/美化单色）', shortLabel: '电台' },
    mist: { label: '纯白雾霭', shortLabel: '雾霭' },
    off: { label: '关闭特效', shortLabel: '无' },
};

const IMMERSIVE_MUSIC_AMBIENT_RADIO_COLOR_META = {
    rgb: { label: '七彩幻彩流光（机箱 ARGB 灯带）', shortLabel: '电台·彩' },
    theme: { label: '跟随当前美化单色流光', shortLabel: '电台·单' },
};

const IMMERSIVE_MUSIC_LEVEL_META = {
    off: {
        label: '不融入（纯听歌）',
        shortLabel: '纯听',
        guide: '',
    },
    subtle: {
        label: '轻度（氛围点缀）',
        shortLabel: '轻度',
        guide: '请仅将这首歌的整体氛围、节奏与情绪底色轻轻融入环境光影或细微心境描写中；不要生硬点破歌名，不要直接照搬歌词，保持剧情自然流畅。',
    },
    medium: {
        label: '中度（情绪与意象共振）',
        shortLabel: '中度',
        guide: '请将这首歌的情绪张力、画面意象以及歌词段落传达的意境自然化入接下来的环境描写、人物心理变化与叙事节奏中，让剧情与音乐产生情绪共振，但仍以自然叙事为主。',
    },
    deep: {
        label: '深度（声画同频 / 歌词台词融入）',
        shortLabel: '深度',
        guide: '请让接下来的剧情与这首歌深度同频：可以在合理场景中体现背景旋律或相似意象，并将歌词中的情绪与句意自然化用为角色的心理独白、对话台词或情节转折点。',
    },
};

const DEFAULT_IMMERSIVE_MUSIC_PROMPT_TEMPLATE = [
    '[当前伴随剧情播放的背景音乐]',
    '曲目：《{{title}}》 - {{artist}}',
    '{{lyric_block}}',
    '融入要求（{{level_label}}）：{{level_guide}}',
].join('\n');

const DEFAULT_MAIN_API_BGM_PROMPT_TEMPLATE = [
    '[剧情配乐实时联动指令]',
    '{{current_track_info}}',
    '选曲准则：结合当前具体场景、人物关系与情绪张力挑选贴切的真实歌曲（若正文中明确写到角色正在收听/播放/哼唱某首歌，最高优先选该曲）；{{vocal_guide}}。',
    '输出格式：当需要配乐或切歌时，请在回复正文最末尾（思维链之外）附带一行隐藏配乐标记（HTML 注释在界面上会自动隐藏，不影响正文排版）：',
    '<!--bgm: 准确歌名 - 歌手 | 情景简述-->',
].join('\n');

const DEFAULT_SUB_API_BGM_PROMPT_TEMPLATE = [
    '你是一位极其敏锐的互动小说与角色扮演配乐导演。你的任务是阅读最近的剧情上下文与玩家最新输入，选出最贴合当下【具体情景 + 人物关系 + 情绪张力】的真实音乐曲目。',
    '核心决策准则：',
    '1. 【正文点歌最高优先】：如果上文或玩家最新输入中明确写到正在听、播放、点播、弹奏或哼唱某首具体歌曲，必须将它作为第 1 候选（若正在播的就是这首则保持 keep）！',
    '2. 【情景与氛围并重】：不要只看单一情绪词，要综合场景地点（如酒吧、雨夜街头、车内、校园、古风客栈、战场）、时代世界观、角色互动状态（如暧昧试探、冷战决裂、久别重逢、日常闲聊）选出词意与曲风都契合的歌。',
    '3. {{vocal_rule}}',
    '4. 【避免频繁打断】：如果当前正在播放的歌曲依然非常贴合眼下的情景与情绪，且正文没有点播新歌，请返回 "action": "keep"。如果当前未播放歌曲，或情景/情绪已发生明显转换，请返回 "action": "switch" 并按匹配度给出 3 首真实存在的候选曲（防止第 1 首因版权无源时自动顺延第 2、3 首）。',
    '5. 音乐搜索引擎只支持按「准确歌名 + 歌手名」检索，绝不能把形容词当歌名！只输出纯 JSON，不要任何额外解释：',
    '{"action":"switch","scene":"6到12字情景概括","candidates":[{"title":"准确歌名1","artist":"准确歌手1"},{"title":"准确歌名2","artist":"准确歌手2"},{"title":"准确歌名3","artist":"准确歌手3"}]}',
].join('\n');

// 内置「具体情景 + 情绪」双维曲库规则（每组均配真实人声代表曲目池，避免搜抽象词返回满屏流水线纯音乐）
const BUILTIN_STORY_MOOD_RULES = [
    {
        mood: '微醺酒吧 · 夜色暧昧',
        keywords: ['酒吧', '酒馆', '吧台', '调酒', '威士忌', '金汤力', '微醺', '夜店', '酒杯', '驻唱', '买醉', '碰杯', '摇晃的红酒杯'],
        vocalCandidates: [
            { title: '阴天', artist: '莫文蔚' },
            { title: '戒烟', artist: '李荣浩' },
            { title: '迷宫', artist: '王若琳' },
            { title: '处处吻', artist: '杨千嬅' },
            { title: 'Last Dance', artist: '伍佰' },
            { title: '模特', artist: '李荣浩' },
            { title: '红色高跟鞋', artist: '蔡健雅' },
        ],
        instrumentalQuery: '慵懒 爵士 萨克斯 酒吧 BGM',
    },
    {
        mood: '深夜兜风 · 城市公路',
        keywords: ['车窗', '副驾驶', '方向盘', '车载', '高架桥', '兜风', '高速', '油门', '后视镜', '街灯', '电台', '夜车', '公路'],
        vocalCandidates: [
            { title: '平凡之路', artist: '朴树' },
            { title: '夜空中最亮的星', artist: '逃跑计划' },
            { title: '兜风', artist: '颜人中' },
            { title: 'Yellow', artist: 'Coldplay' },
            { title: '公路之歌', artist: '痛仰' },
            { title: 'Blinding Lights', artist: 'The Weeknd' },
            { title: '海阔天空', artist: 'Beyond' },
        ],
        instrumentalQuery: 'CityPop 夜晚 兜风 律动',
    },
    {
        mood: '雨夜思念 · 伤感离别',
        keywords: ['下雨', '暴雨', '雨夜', '细雨', '雨滴', '雨声', '泪水', '眼泪', '哭泣', '哽咽', '失落', '悲伤', '孤单', '寂寞', '分别', '告别', '遗忘', '心碎', '遗憾'],
        vocalCandidates: [
            { title: '雨天', artist: '孙燕姿' },
            { title: '空白格', artist: '蔡健雅' },
            { title: '说好的幸福呢', artist: '周杰伦' },
            { title: '突然好想你', artist: '五月天' },
            { title: '成全', artist: '林宥嘉' },
            { title: '泡沫', artist: '邓紫棋' },
            { title: '阴天快乐', artist: '陈奕迅' },
        ],
        instrumentalQuery: '雨夜 伤感 钢琴 大提琴',
    },
    {
        mood: '争吵决裂 · 虐心拉扯',
        keywords: ['争吵', '决裂', '分手', '背叛', '冷战', '质问', '摔门', '沙哑', '绝望', '放手', '拉扯', '撕裂', '转身离开', '不再见'],
        vocalCandidates: [
            { title: '可惜没如果', artist: '林俊杰' },
            { title: '说散就散', artist: '袁娅维' },
            { title: '搁浅', artist: '周杰伦' },
            { title: '体面', artist: '于文文' },
            { title: '演员', artist: '薛之谦' },
            { title: '淘汰', artist: '陈奕迅' },
            { title: '人质', artist: '张惠妹' },
        ],
        instrumentalQuery: '悲怆 弦乐 虐心 电影原声',
    },
    {
        mood: '温柔暧昧 · 心动靠近',
        keywords: ['心跳', '脸红', '耳畔', '暧昧', '呼吸', '指尖', '贴近', '温柔', '缱绻', '低喃', '心动', '依偎', '眼神交汇', '发梢', '试探'],
        vocalCandidates: [
            { title: '慢慢喜欢你', artist: '莫文蔚' },
            { title: '特别的人', artist: '方大同' },
            { title: '简单爱', artist: '周杰伦' },
            { title: '小宇', artist: '张震岳' },
            { title: '喜欢你', artist: '陈洁仪' },
            { title: '告白气球', artist: '周杰伦' },
            { title: '私奔到月球', artist: '五月天' },
        ],
        instrumentalQuery: '浪漫 温柔 吉他 钢琴',
    },
    {
        mood: '深情拥吻 · 热恋沦陷',
        keywords: ['吻', '热吻', '拥吻', '相拥', '拥抱', '唇瓣', '十指紧扣', '告白', '我爱你', '沦陷', '滚烫', '耳鬓厮磨', '深情'],
        vocalCandidates: [
            { title: '刻在我心底的名字', artist: '卢广仲' },
            { title: '永不失联的爱', artist: '周兴哲' },
            { title: '偏爱', artist: '张芸京' },
            { title: '光年之外', artist: '邓紫棋' },
            { title: 'Love Story', artist: 'Taylor Swift' },
            { title: '最长的电影', artist: '周杰伦' },
            { title: '唯一', artist: '告五人' },
        ],
        instrumentalQuery: '深情 浪漫 电影配乐 弦乐',
    },
    {
        mood: '久别重逢 · 岁月回首',
        keywords: ['重逢', '好久不见', '多年以后', '故人', '旧照片', '回忆', '往事', '恍如隔世', '重遇', '释怀', '别来无恙'],
        vocalCandidates: [
            { title: '好久不见', artist: '陈奕迅' },
            { title: '起风了', artist: '买辣椒也用券' },
            { title: '匆匆那年', artist: '王菲' },
            { title: '这世界那么多人', artist: '莫文蔚' },
            { title: '十年', artist: '陈奕迅' },
            { title: '后来', artist: '刘若英' },
            { title: '岁月神偷', artist: '金玟岐' },
        ],
        instrumentalQuery: '怀旧 温暖 大提琴 钢琴',
    },
    {
        mood: '海边晚风 · 夏日落日',
        keywords: ['海边', '海浪', '海风', '沙滩', '浪花', '潮汐', '礁石', '落日', '黄昏', '晚霞', '海鸥', '海岸线'],
        vocalCandidates: [
            { title: '珊瑚海', artist: '周杰伦' },
            { title: '夏天的风', artist: '温岚' },
            { title: '想去海边', artist: '夏日入侵企画' },
            { title: '温柔', artist: '五月天' },
            { title: 'Mojito', artist: '周杰伦' },
            { title: '海芋恋', artist: '萧敬腾' },
        ],
        instrumentalQuery: '海浪 夏日 清新 吉他',
    },
    {
        mood: '校园青春 · 蝉鸣暗恋',
        keywords: ['教室', '课桌', '黑板', '操场', '校服', '下课铃', '图书馆', '蝉鸣', '单车', '毕业', '天台', '学长', '学姐', '同桌', '校园'],
        vocalCandidates: [
            { title: '晴天', artist: '周杰伦' },
            { title: '七里香', artist: '周杰伦' },
            { title: '那些年', artist: '胡夏' },
            { title: '小幸运', artist: '田馥甄' },
            { title: '追光者', artist: '岑宁儿' },
            { title: '稻香', artist: '周杰伦' },
        ],
        instrumentalQuery: '青春 校园 清新 钢琴',
    },
    {
        mood: '咖啡午后 · 轻松日常',
        keywords: ['咖啡', '拿铁', '阳光', '午后', '微风', '笑声', '早餐', '甜点', '面包', '散步', '惬意', '周末', '猫咪', '懒洋洋', '书店', '厨房'],
        vocalCandidates: [
            { title: '旅行的意义', artist: '陈绮贞' },
            { title: '宝贝', artist: '张悬' },
            { title: '咖啡', artist: '张学友' },
            { title: '乌克丽丽', artist: '周杰伦' },
            { title: 'Sunday Morning', artist: 'Maroon 5' },
            { title: '出现又离开', artist: '梁博' },
        ],
        instrumentalQuery: '午后 咖啡馆 轻松 Bossa Nova',
    },
    {
        mood: '古风江湖 · 侠客剑影',
        keywords: ['长剑', '江湖', '客栈', '酒肆', '青衫', '竹林', '少侠', '宗门', '仙侠', '御剑', '策马', '刀客', '武林', '古道', '天涯'],
        vocalCandidates: [
            { title: '红尘客栈', artist: '周杰伦' },
            { title: '刀剑如梦', artist: '周华健' },
            { title: '沧海一声笑', artist: '许冠杰' },
            { title: '发如雪', artist: '周杰伦' },
            { title: '逍遥叹', artist: '胡歌' },
            { title: '难念的经', artist: '周华健' },
            { title: '天下', artist: '张杰' },
        ],
        instrumentalQuery: '古风 江湖 武侠 笛子 古筝',
    },
    {
        mood: '古风宫闱 · 宿命情深',
        keywords: ['长安', '宫殿', '衣袂', '茶盏', '亭台', '月下', '折扇', '红妆', '陛下', '娘娘', '朱墙', '画舫', '灯会', '凤冠', '青砖'],
        vocalCandidates: [
            { title: '青花瓷', artist: '周杰伦' },
            { title: '兰亭序', artist: '周杰伦' },
            { title: '凉凉', artist: '杨宗纬' },
            { title: '不染', artist: '毛不易' },
            { title: '大鱼', artist: '周深' },
            { title: '菊花台', artist: '周杰伦' },
            { title: '赤伶', artist: 'HITA' },
        ],
        instrumentalQuery: '古风 唯美 古琴 琵琶',
    },
    {
        mood: '热血战斗 · 绝境燃魂',
        keywords: ['战斗', '决战', '拔剑', '刀光', '厮杀', '爆炸', '血战', '交锋', '冲锋', '沸腾', '宿命', '对决', '枪声', '危机', '迎战', '咆哮'],
        vocalCandidates: [
            { title: '孤勇者', artist: '陈奕迅' },
            { title: '逆战', artist: '张杰' },
            { title: 'Believer', artist: 'Imagine Dragons' },
            { title: 'Legends Never Die', artist: 'Against The Current' },
            { title: '霍元甲', artist: '周杰伦' },
            { title: '光辉岁月', artist: 'Beyond' },
        ],
        instrumentalQuery: '史诗 燃 战斗 交响',
    },
    {
        mood: '悬疑诡谲 · 暗夜潜行',
        keywords: ['诡异', '阴影', '阴冷', '脚步声', '秘密', '真相', '线索', '血迹', '黑影', '走廊', '低语', '寒意', '谜团', '潜入', '监视', '审讯'],
        vocalCandidates: [
            { title: '夜的第七章', artist: '周杰伦' },
            { title: '以父之名', artist: '周杰伦' },
            { title: '易燃易爆炸', artist: '陈粒' },
            { title: 'Bad Guy', artist: 'Billie Eilish' },
            { title: '来自天堂的魔鬼', artist: '邓紫棋' },
            { title: '浮夸', artist: '陈奕迅' },
        ],
        instrumentalQuery: '悬疑 暗黑 紧张 电影配乐',
    },
    {
        mood: '赛博霓虹 · 星际未来',
        keywords: ['霓虹', '义体', '赛博', '全息', '终端', '黑客', '代码', '摩天楼', '数据流', '飞船', '星海', '空间站', '机甲', '废土'],
        vocalCandidates: [
            { title: '光年之外', artist: '邓紫棋' },
            { title: 'Starboy', artist: 'The Weeknd' },
            { title: 'Faded', artist: 'Alan Walker' },
            { title: '太空', artist: '吴青峰' },
            { title: '达尔文', artist: '蔡健雅' },
        ],
        instrumentalQuery: '赛博朋克 Synthwave 电子',
    },
    {
        mood: '静谧夜晚 · 孤独治愈',
        keywords: ['星空', '晚风', '炉火', '安静', '沉睡', '梦境', '宁静', '治愈', '雪花', '初雪', '深夜', '阳台', '月光', '失眠'],
        vocalCandidates: [
            { title: '消愁', artist: '毛不易' },
            { title: '像我这样的人', artist: '毛不易' },
            { title: '成都', artist: '赵雷' },
            { title: '安和桥', artist: '宋冬野' },
            { title: '星晴', artist: '周杰伦' },
            { title: '夜曲', artist: '周杰伦' },
        ],
        instrumentalQuery: '安静 治愈 夜晚 钢琴',
    },
];

const DEFAULT_FALLBACK_VOCAL_CANDIDATES = [
    { title: '起风了', artist: '买辣椒也用券' },
    { title: '平凡之路', artist: '朴树' },
    { title: '这世界那么多人', artist: '莫文蔚' },
    { title: '晴天', artist: '周杰伦' },
    { title: '好久不见', artist: '陈奕迅' },
];

const MUSIC_CONTEXT_CUE_RE = /(?:听着?|在听|收听|播放|放着|放起|放了|播着|响起|流淌出|传来|飘来|单曲循环|循环播放|切歌|切到|点播|点了(?:一)?首|唱着?|唱起|哼着?|哼起|哼唱|弹唱|驻唱|清唱|合唱|翻唱|伴奏|前奏|间奏|副歌|尾奏|旋律|歌声|歌词|曲调|音符|耳机|耳塞|音响|音箱|扬声器|黑胶|唱片|留声机|电台|广播|车载|音乐|歌单|切了首|一首歌?|这首歌?|那首歌?|曲目|BGM|bgm|OST|ost)/i;

const NON_MUSIC_OBJECT_BEFORE_TITLE_RE = /(?:翻开|阅读|读着|研读|修炼|翻阅|批阅|秘籍|功法|心法|剑法|刀法|阵法|剧本|小说|书籍|古籍|课本|教材|杂志|报纸|文件|合同|法案|条约|电影|电视剧|纪录片|画作|油画)[^，。！？；\n]{0,8}$/;

const ARTIST_STOPWORDS = new Set([
    '他', '她', '你', '我', '它', '自己', '两人', '我们', '他们', '她们',
    '熟悉', '最爱', '最喜欢', '喜欢', '偏爱', '经典', '温柔', '悲伤', '伤感', '轻柔', '舒缓', '怀旧',
    '一首', '这首', '那首', '半首', '整首', '手机里', '耳机里', '音响里', '车载', '电台里', '广播里', '列表里', '歌单里', '酒吧里', '店里',
    '播放', '放着', '听着', '唱着', '哼着', '响起', '传来', '循环', '单曲循环',
]);

const LYRIC_METADATA_LINE_RE = /^(?:作词|作詞|作曲|编曲|編曲|制作人|製作人|词|曲|词曲|プロデューサー|Lyricist|Composer|Arranger|Producer|Mixing|Mastering|混音|混音师|母带|录音|錄音|录音师|吉他|木吉他|电吉他|贝斯|鼓|弦乐|和声|和音|伴唱|监制|统筹|出品|发行|宣发|宣传|企划|文案|封面|设计|鸣谢|演唱|原唱|翻唱|配唱|OP|SP|ISRC|版权|Copyright)\s*[:：/／]/i;

const INSTRUMENTAL_PLACEHOLDER_LYRIC_RE = /^(?:纯音乐[，,\s]*请欣赏|純音樂[，,\s]*請欣賞|此处为纯音乐|无歌词|暂无歌词|纯音乐|Instrumental|No\s+Lyrics?)\s*[。.!！~～]*$/i;

const INSTRUMENTAL_TRACK_MARKER_RE = /(?:纯音乐|純音樂|轻音乐|輕音樂|伴奏|instrumental|off\s*vocal|karaoke|カラオケ|\bbgm\b|钢琴版|钢琴曲|古筝版|笛子版|小提琴版|萨克斯版|八音盒|音乐盒|助眠|白噪音|冥想|胎教|催眠|铃声|手机铃声|dj版|慢摇)/i;

function normalizeSkinMode(mode) {
    const val = String(mode || 'pill').trim().toLowerCase();
    return IMMERSIVE_MUSIC_SKIN_MODES.has(val) ? val : 'pill';
}

function normalizeAmbientStyle(style) {
    const val = String(style || 'vision').trim().toLowerCase();
    return IMMERSIVE_MUSIC_AMBIENT_STYLES.has(val) ? val : 'vision';
}

function normalizeAmbientDockMode(dock) {
    const val = String(dock || 'dock_auto').trim().toLowerCase();
    if (val === 'dock_top') return 'dock_auto';
    return IMMERSIVE_MUSIC_AMBIENT_DOCK_MODES.has(val) ? val : 'dock_auto';
}

function normalizeAmbientFxMode(fx) {
    const val = String(fx || 'auto').trim().toLowerCase();
    if (val === 'embers') return 'radio';
    return IMMERSIVE_MUSIC_AMBIENT_FX_MODES.has(val) ? val : 'auto';
}

function normalizeAmbientRadioColor(color) {
    const val = String(color || 'rgb').trim().toLowerCase();
    if (val === 'mono') return 'theme';
    return IMMERSIVE_MUSIC_AMBIENT_RADIO_COLORS.has(val) ? val : 'rgb';
}

function normalizeAmbientDensity(density) {
    const val = String(density || 'subtle').trim().toLowerCase();
    return IMMERSIVE_MUSIC_AMBIENT_DENSITIES.has(val) ? val : 'subtle';
}

function clampAmbientOpacity(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0.72;
    return Math.max(0, Math.min(1, Math.round(num * 100) / 100));
}

const AMBIENT_SCENE_FX_RULES = [
    {
        fx: 'rain',
        auraRgb: '126, 168, 224',
        re: /(?:雨|暴雨|细雨|骤雨|雷雨|潮湿|伞|水洼|泪|哭泣|哽咽|湿透)/i,
    },
    {
        fx: 'snow',
        auraRgb: '154, 192, 238',
        re: /(?:雪|初雪|暴风雪|冰|寒冬|霜|冬夜|银装|白头|富士山)/i,
    },
    {
        fx: 'radio',
        auraRgb: '186, 138, 246',
        re: /(?:电台|夜店|迪斯科|蹦迪|舞池|DJ|律动|电子|摇滚|酒吧|酒馆|吧台|微醺|威士忌|红酒|炉火|壁炉|篝火|咖啡|午后|拿铁|燃|战斗|决战|刀光|硝烟|霓虹|赛博)/i,
    },
    {
        fx: 'petals',
        auraRgb: '226, 156, 178',
        re: /(?:古风|江湖|宫闱|长安|亭台|画舫|落花|花瓣|樱|桃|春风|校园|青春|晴天|七里香|暧昧|心动|脸红|吻|告白|热恋)/i,
    },
    {
        fx: 'fireflies',
        auraRgb: '164, 196, 236',
        re: /(?:星|夜空|月光|海边|海浪|晚风|夏夜|萤火|兜风|公路|太空|星际|光年|梦境|治愈)/i,
    },
];

const DEFAULT_FX_AURA_MAP = {
    snow: '154, 192, 238',
    rain: '126, 168, 224',
    petals: '226, 156, 178',
    fireflies: '172, 202, 238',
    radio: '186, 138, 246',
    mist: '255, 255, 255',
    off: '164, 182, 214',
};

/**
 * 解析情景微条当前应呈现的渐隐微特效与氛围主题色（RGB 逗号串）。
 * - 当 `fxMode === 'auto'` 时，根据当前剧情情景标签、曲名与当前歌词智能联动贴合的微特效；
 * - 当指定了具体特效或 `'off'` 时，直接采用用户指定特效，并仍按情景或特效默认色提供柔和氛围色。
 */
function resolveAmbientEffect({
    fxMode = 'auto',
    moodLabel = '',
    trackTitle = '',
    lyricText = '',
} = {}) {
    const normalizedMode = normalizeAmbientFxMode(fxMode);
    const corpus = `${String(moodLabel || '')} ${String(trackTitle || '')} ${String(lyricText || '')}`.trim();

    let matchedRule = null;
    if (corpus) {
        for (const rule of AMBIENT_SCENE_FX_RULES) {
            if (rule.re.test(corpus)) {
                matchedRule = rule;
                break;
            }
        }
    }

    if (normalizedMode === 'auto') {
        const resolvedFx = matchedRule ? matchedRule.fx : 'snow';
        const auraRgb = matchedRule ? matchedRule.auraRgb : DEFAULT_FX_AURA_MAP[resolvedFx];
        return {
            fx: resolvedFx,
            auraRgb,
            isAuto: true,
        };
    }

    return {
        fx: normalizedMode,
        auraRgb: matchedRule ? matchedRule.auraRgb : (DEFAULT_FX_AURA_MAP[normalizedMode] || DEFAULT_FX_AURA_MAP.snow),
        isAuto: false,
    };
}

function normalizePlayMode(mode) {
    const val = String(mode || 'list').trim().toLowerCase();
    return IMMERSIVE_MUSIC_PLAY_MODES.has(val) ? val : 'list';
}

function normalizeApiMode(mode) {
    const val = String(mode || 'builtin').trim().toLowerCase();
    return IMMERSIVE_MUSIC_API_MODES.has(val) ? val : 'builtin';
}

function normalizeQuality(quality) {
    const val = String(quality || 'exhigh').trim().toLowerCase();
    return IMMERSIVE_MUSIC_QUALITIES.has(val) ? val : 'exhigh';
}

function normalizeImmersionLevel(level) {
    const val = String(level || 'off').trim().toLowerCase();
    return IMMERSIVE_MUSIC_IMMERSION_LEVELS.has(val) ? val : 'off';
}

function normalizeLyricMode(mode) {
    const val = String(mode || 'segment').trim().toLowerCase();
    return IMMERSIVE_MUSIC_LYRIC_MODES.has(val) ? val : 'segment';
}

function normalizeLyricTransMode(mode) {
    const val = String(mode || 'bilingual').trim().toLowerCase();
    return IMMERSIVE_MUSIC_LYRIC_TRANS_MODES.has(val) ? val : 'bilingual';
}

function normalizeAmbientDrawerTab(tab) {
    const val = String(tab || 'lyrics').trim().toLowerCase();
    return IMMERSIVE_MUSIC_AMBIENT_DRAWER_TABS.has(val) ? val : 'lyrics';
}

function clampLyricBoxHeight(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 132;
    return Math.round(Math.max(76, Math.min(380, num)));
}

function clampAmbientSidePad(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 22;
    return Math.round(Math.max(8, Math.min(44, num)));
}

function clampAmbientDrawerHeight(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 196;
    return Math.round(Math.max(96, Math.min(500, num)));
}

function normalizeStorySearchMode(mode) {
    const val = String(mode || 'local').trim().toLowerCase();
    return IMMERSIVE_MUSIC_STORY_SEARCH_MODES.has(val) ? val : 'local';
}

function normalizeVocalPreference(pref) {
    const val = String(pref || 'vocal').trim().toLowerCase();
    return IMMERSIVE_MUSIC_VOCAL_PREFERENCES.has(val) ? val : 'vocal';
}

function normalizeSubApiSource(src) {
    const val = String(src || 'custom').trim().toLowerCase();
    return IMMERSIVE_MUSIC_SUB_API_SOURCES.has(val) ? val : 'custom';
}

function normalizeSubApiTiming(timing) {
    const val = String(timing || 'async_zero_delay').trim().toLowerCase();
    return IMMERSIVE_MUSIC_SUB_API_TIMINGS.has(val) ? val : 'async_zero_delay';
}

function clampVolume(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0.7;
    return Math.max(0, Math.min(1, num));
}

function normalizeApiBaseUrl(url) {
    return String(url || '').trim().replace(/\/+$/, '');
}

/**
 * 规范化用户粘贴的网易云 Cookie（兼容直接粘贴 MUSIC_U 裸值或完整 Cookie 串）。
 */
function normalizeNeteaseCookie(rawCookie) {
    const trimmed = String(rawCookie || '').trim();
    if (!trimmed) return '';
    if (trimmed.includes('=')) {
        return trimmed;
    }
    return `MUSIC_U=${trimmed}`;
}

/**
 * 从网易云分享链接或纯数字文本中提取歌单 ID。
 */
function parseNeteasePlaylistId(input) {
    const text = String(input || '').trim();
    if (!text) return '';
    if (/^\d{4,}$/.test(text)) {
        return text;
    }
    const queryMatch = text.match(/[?&#]id=(\d{4,})/i);
    if (queryMatch) {
        return queryMatch[1];
    }
    const pathMatch = text.match(/playlist\/(\d{4,})/i);
    if (pathMatch) {
        return pathMatch[1];
    }
    return '';
}

/**
 * 归一化曲目对象，兼容网易云 / QQ 音乐 / Meting / 文本待搜 / 本地文件 / 音频直链 / 外置伴侣七种来源。
 */
function normalizeTrack(raw) {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const title = String(raw.title || raw.name || raw.song || '').trim();
    if (!title) {
        return null;
    }
    const allowedSources = ['netease', 'tencent', 'meting', 'query', 'local', 'url', 'companion'];
    const source = allowedSources.includes(raw.source)
        ? raw.source
        : (raw.url ? 'url' : 'query');
    const rawId = raw.id != null && String(raw.id).trim() !== ''
        ? String(raw.id).trim()
        : `${source}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    return {
        id: rawId,
        source,
        songId: raw.songId != null
            ? String(raw.songId).trim()
            : ((source === 'netease' || source === 'tencent') ? rawId.replace(/^(netease|tencent)_/, '') : ''),
        title,
        artist: String(raw.artist || raw.singer || raw.author || (source === 'query' ? '' : '未知歌手')).trim() || (source === 'query' ? '' : '未知歌手'),
        album: String(raw.album || '').trim(),
        cover: String(raw.cover || raw.pic || '').trim(),
        url: String(raw.url || '').trim(),
        lrc: String(raw.lrc || '').trim(),
        tlyric: String(raw.tlyric || '').trim(),
        lrcUrl: String(raw.lrcUrl || '').trim(),
        duration: Number.isFinite(Number(raw.duration)) && Number(raw.duration) > 0 ? Number(raw.duration) : 0,
        fee: Number.isFinite(Number(raw.fee)) ? Number(raw.fee) : 0,
        localKey: String(raw.localKey || '').trim(),
    };
}

function getTrackDedupeKey(track) {
    if (!track) return '';
    if ((track.source === 'netease' || track.source === 'tencent') && track.songId) {
        return `${track.source}:${track.songId}`;
    }
    if (track.source === 'local' && track.localKey) {
        return `local:${track.localKey}`;
    }
    const normTitle = String(track.title || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const normArtist = String(track.artist || '').trim().toLowerCase().replace(/\s+/g, ' ');
    return `name:${normTitle}::${normArtist === '未知歌手' ? '' : normArtist}`;
}

function isLikelyInstrumentalTrack(track) {
    if (!track) return false;
    const text = `${track.title || ''} ${track.album || ''} ${track.artist || ''}`;
    if (INSTRUMENTAL_TRACK_MARKER_RE.test(text)) {
        return true;
    }
    if (track.lrc && isInstrumentalOnlyLyrics(track.lrc)) {
        return true;
    }
    return false;
}

/**
 * 剧情搜歌结果智能排序：支持精确歌名+歌手优先，并根据用户选曲偏好过滤或提权纯音乐/伴奏。
 */
function rankStorySearchResults(tracks, { targetTitle = '', targetArtist = '', vocalPreference = 'vocal' } = {}) {
    const list = Array.isArray(tracks) ? tracks.filter(Boolean) : [];
    if (list.length <= 1) return [...list];

    const pref = normalizeVocalPreference(vocalPreference);
    const tTitle = String(targetTitle || '').trim().toLowerCase().replace(/\s+/g, '');
    const tArtist = String(targetArtist || '').trim().toLowerCase().replace(/\s+/g, '');
    const targetExplicitlyInstrumental = INSTRUMENTAL_TRACK_MARKER_RE.test(`${targetTitle} ${targetArtist}`);

    const scoreItem = (item, originalIdx) => {
        let score = Math.max(0, 20 - originalIdx);
        const cTitle = String(item.title || '').trim().toLowerCase().replace(/\s+/g, '');
        const cArtist = String(item.artist || '').trim().toLowerCase().replace(/\s+/g, '');

        if (tTitle) {
            if (cTitle === tTitle) score += 60;
            else if (cTitle.startsWith(tTitle) || tTitle.startsWith(cTitle)) score += 36;
            else if (cTitle.includes(tTitle) || tTitle.includes(cTitle)) score += 22;
        }
        if (tArtist && tArtist !== '未知歌手') {
            if (cArtist === tArtist) score += 45;
            else if (cArtist.includes(tArtist) || tArtist.includes(cArtist)) score += 26;
        }

        const isInst = isLikelyInstrumentalTrack(item);
        if (pref === 'vocal' && !targetExplicitlyInstrumental) {
            if (isInst) {
                score -= 90;
            }
            if (/翻唱|cover|dj|remix|铃声|伴奏|live版/i.test(cTitle) && !/live|翻唱|dj|remix/i.test(tTitle)) {
                score -= 18;
            }
        } else if (pref === 'instrumental') {
            if (isInst) {
                score += 35;
            }
        }

        if (item.source === 'netease') {
            score += 3;
        }
        return score;
    };

    return [...list]
        .map((item, idx) => ({ item, score: scoreItem(item, idx) }))
        .sort((a, b) => b.score - a.score)
        .map(entry => entry.item);
}

/**
 * 解析纯文本歌单（每行一首，支持「歌名 - 歌手」「1. 歌名 - 歌手」「《歌名》 歌手」或纯歌名）。
 */
function parsePlainTextPlaylist(rawText) {
    const lines = String(rawText || '').split(/\r?\n/);
    const tracks = [];
    const seen = new Set();

    for (let i = 0; i < lines.length; i += 1) {
        let line = lines[i].trim();
        if (!line || line.startsWith('#') || line.startsWith('//')) {
            continue;
        }
        line = line.replace(/^(?:\[\d+\]|\(\d+\)|\d+\s*[.)、:：]|[-•·*]\s+)/, '').trim();
        if (!line) continue;

        let title = '';
        let artist = '';

        const bookMatch = line.match(/^《([^》]+)》\s*(?:[-—–/|·]\s*)?(.*)$/);
        if (bookMatch) {
            title = bookMatch[1].trim();
            artist = bookMatch[2].trim();
        } else {
            const sepMatch = line.match(/^(.+?)\s*(?:\t|\s+[-—–/|]\s+|—|–|\|)\s*(.+)$/);
            if (sepMatch) {
                title = sepMatch[1].trim();
                artist = sepMatch[2].trim();
            } else {
                const tightDash = line.match(/^(.+?)-(.+)$/);
                if (tightDash && tightDash[1].trim() && tightDash[2].trim()) {
                    title = tightDash[1].trim();
                    artist = tightDash[2].trim();
                } else {
                    title = line;
                }
            }
        }

        title = title.replace(/^《|》$/g, '').trim();
        if (!title) continue;

        const track = normalizeTrack({
            id: `query_${i}_${title.slice(0, 16)}_${artist.slice(0, 12)}`.replace(/\s+/g, '_'),
            source: 'query',
            title,
            artist,
        });
        if (!track) continue;

        const key = getTrackDedupeKey(track);
        if (seen.has(key)) continue;
        seen.add(key);
        tracks.push(track);
    }

    return tracks;
}

/**
 * 导出歌单为易读纯文本（每行「歌名 - 歌手」）。
 */
function exportPlaylistToPlainText(tracks) {
    return (Array.isArray(tracks) ? tracks : [])
        .map(normalizeTrack)
        .filter(Boolean)
        .map((t) => {
            const artist = t.artist && t.artist !== '未知歌手' ? t.artist : '';
            return artist ? `${t.title} - ${artist}` : t.title;
        })
        .join('\n');
}

/**
 * 导出歌单为柏宝箱标准 JSON 字符串（自动剔除仅本机有效的临时 Blob 字段）。
 */
function exportPlaylistToJson(tracks, name = '我的歌单') {
    const cleanTracks = (Array.isArray(tracks) ? tracks : [])
        .map(normalizeTrack)
        .filter(Boolean)
        .filter(t => t.source !== 'local')
        .map(t => ({
            id: t.id,
            source: t.source,
            songId: t.songId,
            title: t.title,
            artist: t.artist,
            album: t.album,
            cover: t.cover,
            url: t.url,
            lrc: t.lrc,
            tlyric: t.tlyric,
            lrcUrl: t.lrcUrl,
            duration: t.duration,
        }));

    return JSON.stringify({
        format: 'bai-bai-toolkit-playlist',
        version: 1,
        name: String(name || '我的歌单').trim() || '我的歌单',
        exportedAt: new Date().toISOString(),
        tracks: cleanTracks,
    }, null, 2);
}

/**
 * 通用歌单导入解析器：自动识别 JSON 备份文件（标准导出/数组/多歌单对象）或纯文本清单。
 */
function parseImportedPlaylistPayload(rawText) {
    const text = String(rawText || '').trim();
    if (!text) {
        return { format: 'text', name: '', tracks: [] };
    }

    if (text.startsWith('{') || text.startsWith('[')) {
        try {
            const parsed = JSON.parse(text);
            let rawItems = [];
            let name = '';
            if (Array.isArray(parsed)) {
                rawItems = parsed;
            } else if (parsed && typeof parsed === 'object') {
                name = String(parsed.name || parsed.playlistName || '').trim();
                if (Array.isArray(parsed.tracks)) {
                    rawItems = parsed.tracks;
                } else if (Array.isArray(parsed.songs)) {
                    rawItems = parsed.songs;
                } else if (Array.isArray(parsed.list)) {
                    rawItems = parsed.list;
                } else if (Array.isArray(parsed.playlists)) {
                    for (const pl of parsed.playlists) {
                        if (Array.isArray(pl?.tracks)) rawItems.push(...pl.tracks);
                    }
                }
            }
            const tracks = [];
            const seen = new Set();
            for (const item of rawItems) {
                const track = typeof item === 'string'
                    ? parsePlainTextPlaylist(item)[0]
                    : normalizeTrack(item);
                if (!track) continue;
                const key = getTrackDedupeKey(track);
                if (seen.has(key)) continue;
                seen.add(key);
                tracks.push(track);
            }
            return { format: 'json', name, tracks };
        } catch {
            // 非合法 JSON，回退按纯文本歌单解析
        }
    }

    return {
        format: 'text',
        name: '',
        tracks: parsePlainTextPlaylist(text),
    };
}

/**
 * 合并两份曲目列表并按曲目去重（返回新数组与新增条数）。
 */
function mergeTracksDedupe(existingTracks = [], incomingTracks = []) {
    const result = [];
    const seen = new Set();
    for (const raw of (Array.isArray(existingTracks) ? existingTracks : [])) {
        const track = normalizeTrack(raw);
        if (!track) continue;
        const key = getTrackDedupeKey(track);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(track);
    }
    let addedCount = 0;
    for (const raw of (Array.isArray(incomingTracks) ? incomingTracks : [])) {
        const track = normalizeTrack(raw);
        if (!track) continue;
        const key = getTrackDedupeKey(track);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(track);
        addedCount += 1;
    }
    return { tracks: result, addedCount };
}

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;
const FOREIGN_SCRIPT_RE = /[A-Za-z\u00C0-\u024F\u0400-\u04FF\u3040-\u30FF\uAC00-\uD7AF]/;
const KANA_OR_HANGUL_RE = /[\u3040-\u30FF\uAC00-\uD7AF]/;
const EMPTY_TRANS_MARKER_RE = /^(?:\/+|\\+|-+|—+|_+|…+|\.+|\*+|~+|\[[^\]]*\])$/;

function parseRawTimedLrcEntries(rawText) {
    const raw = String(rawText || '').trim();
    if (!raw) return [];
    const lines = raw.split(/\r?\n/);
    const entries = [];
    const timeTagRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    let order = 0;

    for (const line of lines) {
        const timestamps = [];
        let match;
        timeTagRe.lastIndex = 0;
        while ((match = timeTagRe.exec(line)) !== null) {
            const minutes = Number(match[1]);
            const seconds = Number(match[2]);
            const fracRaw = match[3] || '0';
            const frac = fracRaw.length === 1
                ? Number(fracRaw) / 10
                : fracRaw.length === 2
                    ? Number(fracRaw) / 100
                    : Number(fracRaw) / 1000;
            if (Number.isFinite(minutes) && Number.isFinite(seconds) && Number.isFinite(frac)) {
                timestamps.push(minutes * 60 + seconds + frac);
            }
        }
        if (timestamps.length === 0) continue;
        const text = line.replace(timeTagRe, '').trim();
        if (!text) continue;
        for (const time of timestamps) {
            entries.push({ time, text, order: order += 1 });
        }
    }

    entries.sort((a, b) => (a.time - b.time) || (a.order - b.order));
    return entries;
}

function cleanTranslationLyricText(rawTrans) {
    const text = String(rawTrans || '')
        .replace(/^\[[^\]]+\]/g, '')
        .trim();
    if (!text) return '';
    if (EMPTY_TRANS_MARKER_RE.test(text)) return '';
    if (isMetadataLyricLine(text)) return '';
    return text;
}

function normalizeLyricCompareKey(str) {
    return String(str || '')
        .trim()
        .toLowerCase()
        .replace(/[\s\p{P}\p{S}]+/gu, '');
}

/**
 * 尝试拆分 Meting 等源常见的行内括号双语格式，例如：
 * `You know i know how (你知道我了该如何)` -> `{ text: 'You know i know how', trans: '你知道我了该如何' }`
 * 严格保护英文伴唱 `(hey!)` / `(ooh)` 与纯中文歌括号伴唱不被误拆。
 */
function splitInlineBilingualLyric(lineText) {
    const raw = String(lineText || '').trim();
    if (!raw || !CJK_CHAR_RE.test(raw)) {
        return { text: raw, trans: '' };
    }
    const match = raw.match(/^(.+?)\s+[(（【]([^)）】]{2,90})[)）】]\s*$/);
    if (!match) {
        return { text: raw, trans: '' };
    }
    const mainPart = match[1].trim();
    const innerPart = cleanTranslationLyricText(match[2]);
    if (!mainPart || !innerPart) {
        return { text: raw, trans: '' };
    }
    // 仅当主句为外语（不含汉字，或含日文假名/韩文谚文）且括号内含中文且不含假名/谚文时才判定为行内译文
    const mainIsPureNonCjkForeign = FOREIGN_SCRIPT_RE.test(mainPart) && !CJK_CHAR_RE.test(mainPart);
    const mainIsJpOrKr = KANA_OR_HANGUL_RE.test(mainPart);
    const innerIsChineseTrans = CJK_CHAR_RE.test(innerPart) && !KANA_OR_HANGUL_RE.test(innerPart);
    if ((mainIsPureNonCjkForeign || mainIsJpOrKr) && innerIsChineseTrans) {
        if (normalizeLyricCompareKey(mainPart) !== normalizeLyricCompareKey(innerPart)) {
            return { text: mainPart, trans: innerPart };
        }
    }
    return { text: raw, trans: '' };
}

function isForeignToChinesePair(origText, candTransText) {
    const orig = String(origText || '').trim();
    const trans = cleanTranslationLyricText(candTransText);
    if (!orig || !trans || isMetadataLyricLine(orig)) return false;
    if (!CJK_CHAR_RE.test(trans) || KANA_OR_HANGUL_RE.test(trans)) return false;
    const origIsPureForeign = FOREIGN_SCRIPT_RE.test(orig) && !CJK_CHAR_RE.test(orig);
    const origIsJpOrKr = KANA_OR_HANGUL_RE.test(orig);
    return (origIsPureForeign || origIsJpOrKr)
        && normalizeLyricCompareKey(orig) !== normalizeLyricCompareKey(trans);
}

/**
 * 解析标准 LRC 歌词文本并自动融合外语中文翻译，支持：
 * 1. 单行多时间戳（如 [00:12.34][01:02.50]副歌）与毫秒精度；
 * 2. 独立翻译轨（`tlyricText`，来自网易云 `tlyric` / VKeys 网易云与 QQ `trans`），自动过滤 `//` 空占位并按时间戳容差对齐；
 * 3. 同时间戳双行 LRC（原文行 + 相同时间戳的中文译文行自动合并为单条 `{ time, text, trans }`）；
 * 4. Meting 等通道行内括号附带中文翻译自动拆分。
 */
function parseLrcLyrics(lrcText, tlyricText = '') {
    const rawOrigEntries = parseRawTimedLrcEntries(lrcText);
    if (rawOrigEntries.length === 0) {
        return [];
    }

    const hasSeparateTlyric = Boolean(String(tlyricText || '').trim());
    const entries = [];

    for (let i = 0; i < rawOrigEntries.length; i += 1) {
        const cur = rawOrigEntries[i];
        // 若无独立翻译轨，支持合并同一时间戳紧邻的“外语原文 + 中文翻译”双行 LRC
        if (!hasSeparateTlyric && entries.length > 0) {
            const prev = entries[entries.length - 1];
            if (
                !prev.trans
                && Math.abs(cur.time - prev.time) <= 0.025
                && isForeignToChinesePair(prev.text, cur.text)
            ) {
                prev.trans = cleanTranslationLyricText(cur.text);
                continue;
            }
        }

        if (!hasSeparateTlyric) {
            const split = splitInlineBilingualLyric(cur.text);
            entries.push({
                time: cur.time,
                text: split.text,
                trans: split.trans,
            });
        } else {
            entries.push({
                time: cur.time,
                text: cur.text,
                trans: '',
            });
        }
    }

    if (hasSeparateTlyric) {
        const transEntries = parseRawTimedLrcEntries(tlyricText);
        for (const tItem of transEntries) {
            const cleanTrans = cleanTranslationLyricText(tItem.text);
            if (!cleanTrans) continue;

            let bestIdx = -1;
            let bestDiff = 0.46;
            for (let i = 0; i < entries.length; i += 1) {
                const candidate = entries[i];
                if (isMetadataLyricLine(candidate.text)) continue;
                const diff = Math.abs(candidate.time - tItem.time);
                if (diff <= bestDiff) {
                    bestDiff = diff;
                    bestIdx = i;
                } else if (candidate.time - tItem.time > 0.5) {
                    break;
                }
            }

            if (bestIdx >= 0) {
                const target = entries[bestIdx];
                if (normalizeLyricCompareKey(target.text) !== normalizeLyricCompareKey(cleanTrans)) {
                    target.trans = cleanTrans;
                }
            }
        }
    }

    return entries;
}

/**
 * 根据双语显示模式（`bilingual` 原+译 / `orig` 仅原文 / `trans` 仅译文）格式化单行歌词主次文本。
 */
function formatLyricLineForDisplay(entry, transMode = 'bilingual') {
    if (!entry || !entry.text) {
        return { primary: '', secondary: '' };
    }
    const mode = normalizeLyricTransMode(transMode);
    const orig = String(entry.text || '').trim();
    const trans = String(entry.trans || '').trim();

    if (mode === 'orig' || !trans) {
        return { primary: orig, secondary: '' };
    }
    if (mode === 'trans') {
        return { primary: trans || orig, secondary: '' };
    }
    return { primary: orig, secondary: trans };
}

/**
 * 生成曲目快捷复制文本（`歌名 - 歌手`；未知歌手仅返回歌名）。
 */
function formatTrackCopyText(track) {
    if (!track) return '';
    const title = String(track.title || '').trim();
    if (!title) return '';
    const artist = String(track.artist || '').trim();
    if (!artist || artist === '未知歌手' || artist === '外置听歌' || artist === '网络直链') {
        return title;
    }
    return `${title} - ${artist}`;
}

/**
 * 生成单句歌词复制文本（随双语模式输出原文+换行译文 / 纯原文 / 纯译文）。
 */
function formatLyricEntryCopyText(entry, transMode = 'bilingual') {
    const { primary, secondary } = formatLyricLineForDisplay(entry, transMode);
    if (!primary) return '';
    return secondary ? `${primary}\n${secondary}` : primary;
}

/**
 * 生成整首歌词快捷复制文本（自动剔除 `//` 空占位，随双语模式包含译文与顶部曲名信息）。
 */
function formatFullLyricsCopyText(parsedLyrics, { track = null, transMode = 'bilingual', rawLrcFallback = '' } = {}) {
    const header = track ? formatTrackCopyText(track) : '';
    const bodyBlocks = [];

    if (Array.isArray(parsedLyrics) && parsedLyrics.length > 0) {
        for (const entry of parsedLyrics) {
            if (!entry || !entry.text) continue;
            if (EMPTY_TRANS_MARKER_RE.test(entry.text)) continue;
            const formatted = formatLyricEntryCopyText(entry, transMode);
            if (formatted) {
                bodyBlocks.push(formatted);
            }
        }
    } else if (rawLrcFallback) {
        const plain = String(rawLrcFallback)
            .replace(/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/g, '')
            .split(/\r?\n/)
            .map(s => s.trim())
            .filter(Boolean);
        bodyBlocks.push(...plain);
    }

    if (bodyBlocks.length === 0) {
        return header;
    }
    return header ? `${header}\n\n${bodyBlocks.join('\n')}` : bodyBlocks.join('\n');
}

/**
 * 判断单行歌词是否属于作词/作曲/编曲/混音或“纯音乐请欣赏”等非正文杂讯。
 */
function isMetadataLyricLine(lineText) {
    const text = String(lineText || '').trim();
    if (!text) return true;
    if (LYRIC_METADATA_LINE_RE.test(text)) return true;
    if (INSTRUMENTAL_PLACEHOLDER_LYRIC_RE.test(text)) return true;
    if (/^https?:\/\//i.test(text)) return true;
    if (/^(?:未经著作权人许可|腾讯音乐|网易云音乐)/.test(text)) return true;
    return false;
}

/**
 * 判断整份 LRC 是否实质为无唱词的纯音乐。
 */
function isInstrumentalOnlyLyrics(lrcText) {
    const raw = String(lrcText || '').trim();
    if (!raw) return false;
    if (/纯音乐[，,\s]*请欣赏|純音樂[，,\s]*請欣賞/i.test(raw)) {
        return true;
    }
    const parsed = parseLrcLyrics(raw);
    if (parsed.length === 0) return false;
    const clean = parsed.filter(item => !isMetadataLyricLine(item.text));
    return clean.length === 0;
}

/**
 * 根据当前播放秒数查找激活歌词行下标（二分查找）。
 */
function findActiveLyricIndex(parsedLyrics, currentTimeSec) {
    if (!Array.isArray(parsedLyrics) || parsedLyrics.length === 0) {
        return -1;
    }
    const t = Number(currentTimeSec);
    if (!Number.isFinite(t) || t < parsedLyrics[0].time) {
        return -1;
    }

    let low = 0;
    let high = parsedLyrics.length - 1;
    let ans = 0;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if (parsedLyrics[mid].time <= t + 0.08) {
            ans = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    return ans;
}

/**
 * 摘取注入给 AI 的歌词片段，彻底过滤作词/作曲/纯音乐占位杂讯，支持三种模式：
 * - `segment`（智能精华段落 · 默认）：若正唱到具体歌词，取当前位置前后连贯的 6~8 句完整段落；
 *   若刚切歌还在前奏/制作人员名单，自动跳到歌曲主歌+副歌核心段落（7~8 句），绝不只发干巴巴一句话；
 * - `full_summary`（全曲核心歌词 · 不随秒数变）：提取全曲去重后的核心主歌与副歌（约 12~16 句）；
 * - `current_line`（仅发送瞬间当前 1~3 句）：极简实时模式。
 */
function getLyricSnippetForPrompt(parsedLyrics, activeIndex, rawLrcFallback = '', options = {}) {
    const mode = normalizeLyricMode(options?.lyricMode);
    const transMode = normalizeLyricTransMode(options?.transMode);

    const formatPromptLine = (item) => {
        if (!item?.text) return '';
        if (transMode === 'orig' || !item.trans) return item.text;
        if (transMode === 'trans') return item.trans || item.text;
        return `${item.text}（${item.trans}）`;
    };

    if (Array.isArray(parsedLyrics) && parsedLyrics.length > 0) {
        const cleanEntries = [];
        let mappedCleanIdx = -1;
        let hasAnyTrans = false;

        for (let i = 0; i < parsedLyrics.length; i += 1) {
            const item = parsedLyrics[i];
            if (!item || isMetadataLyricLine(item.text)) {
                continue;
            }
            if (item.trans) {
                hasAnyTrans = true;
            }
            if (i <= activeIndex) {
                mappedCleanIdx = cleanEntries.length;
            }
            cleanEntries.push(item);
        }

        if (cleanEntries.length === 0) {
            return '';
        }

        const bilingualBoost = (hasAnyTrans && transMode === 'bilingual') ? 1.65 : 1;

        if (mode === 'current_line') {
            const start = mappedCleanIdx >= 0 ? mappedCleanIdx : 0;
            return cleanEntries
                .slice(start, Math.min(cleanEntries.length, start + 3))
                .map(formatPromptLine)
                .join(' / ')
                .slice(0, Math.round(180 * bilingualBoost));
        }

        if (mode === 'full_summary') {
            const uniqueLines = [];
            const seen = new Set();
            for (const entry of cleanEntries) {
                const norm = entry.text.replace(/\s+/g, '');
                if (!norm || seen.has(norm)) continue;
                seen.add(norm);
                uniqueLines.push(formatPromptLine(entry));
                if (uniqueLines.length >= 15) break;
            }
            return uniqueLines.join(' / ').slice(0, Math.round(420 * bilingualBoost));
        }

        // 默认 `segment`：智能精华段落
        const total = cleanEntries.length;
        if (total <= 5) {
            const start = mappedCleanIdx >= 0 ? mappedCleanIdx : 0;
            return cleanEntries
                .slice(start)
                .map(formatPromptLine)
                .join(' / ')
                .slice(0, Math.round(300 * bilingualBoost));
        }

        let windowStart = 0;
        if (activeIndex < 0 || mappedCleanIdx < 0) {
            // 歌曲刚开头尚在前奏/制作名单：直接取主歌过渡到副歌的核心代表段（约全曲 25% 处）
            windowStart = Math.max(0, Math.min(total - 7, Math.floor(total * 0.25)));
        } else {
            // 正在播放唱词：包含前 1~2 句上文 + 当前句 + 后 5 句下文，组成完整连贯段落
            windowStart = Math.max(0, Math.min(total - 7, mappedCleanIdx - 1));
        }
        return cleanEntries
            .slice(windowStart, Math.min(total, windowStart + 7))
            .map(formatPromptLine)
            .join(' / ')
            .slice(0, Math.round(320 * bilingualBoost));
    }

    // 兼容无时间戳纯文本歌词
    const cleanPlainLines = String(rawLrcFallback || '')
        .replace(/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/g, '')
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(s => s && !isMetadataLyricLine(s));

    if (cleanPlainLines.length === 0) {
        return '';
    }

    const maxLines = mode === 'current_line' ? 3 : (mode === 'full_summary' ? 15 : 7);
    const maxChars = mode === 'current_line' ? 180 : (mode === 'full_summary' ? 420 : 320);
    return cleanPlainLines.slice(0, maxLines).join(' / ').slice(0, maxChars);
}

/**
 * 清理楼层文本中的思维链、隐藏 BGM 注释、代码块与 HTML 标签，仅保留可见剧情正文。
 */
function stripNonStoryMarkup(rawText) {
    return String(rawText || '')
        .replace(/<(think|thinking|thought|check_list|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<bgm\b[^>]*>[\s\S]*?<\/bgm\s*>/gi, ' ')
        .replace(/<bgm\b[^>]*\/?>/gi, ' ')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

const BEFORE_ARTIST_SPLIT_RE = /(?:单曲循环着?|循环播放着?|循环着|播放着?|播放了?|正在放|正放着|放着|放起|放了|播着|收听着?|在听|听着|驻唱着?|弹唱着?|清唱着?|合唱着?|翻唱着?|低声唱着?|轻声唱着?|唱起了?|唱着|唱起|唱了|哼唱着?|低声哼着?|轻声哼着?|哼起了?|哼着|哼起|点播了?|点了(?:一)?首|切到了?|切了(?:一)?首|流淌出|飘出了?|飘来|传来了?|传来|响起了?|响起|一首|那首|这首|[，。！？；：、“”‘’"'\s])/g;

function cleanCandidateArtist(rawArtist) {
    const trimmed = String(rawArtist || '')
        .trim()
        .replace(/^[的之由唱听放播哼《》"“”'‘’()（）[\]【】\-—/|\s]+/, '')
        .replace(/[的之唱听放播《》"“”'‘’()（）[\]【】\-—/|\s]+$/, '')
        .trim();
    if (!trimmed || trimmed.length < 2 || trimmed.length > 18) {
        return '';
    }
    if (ARTIST_STOPWORDS.has(trimmed)) {
        return '';
    }
    if (/(?:耳机|音响|音箱|电台|广播|手机|车里|房间|客厅|酒吧|咖啡|一首|这首|那首|播放|单曲|循环|最爱|最喜欢|熟悉|温柔|伤感|经典|歌手|乐队)/.test(trimmed)) {
        return '';
    }
    return trimmed;
}

function extractArtistBeforeBookTitle(beforeText) {
    const tailMatch = String(beforeText || '').match(/^(.*?)(?:的|(?:的)?(?:那首|这首|一首))\s*$/);
    if (!tailMatch) {
        return '';
    }
    const prefix = tailMatch[1];
    let lastEnd = 0;
    let m;
    BEFORE_ARTIST_SPLIT_RE.lastIndex = 0;
    while ((m = BEFORE_ARTIST_SPLIT_RE.exec(prefix)) !== null) {
        lastEnd = m.index + m[0].length;
    }
    const candidate = prefix.slice(lastEnd).trim();
    if (!/^[\u4e00-\u9fa5A-Za-z0-9·.& ]{2,16}$/.test(candidate)) {
        return '';
    }
    return cleanCandidateArtist(candidate);
}

/**
 * 从正文中精准识别角色正在听 / 播放 / 哼唱的具体歌曲（如“耳机里正放着周杰伦的《晴天》”）。
 * 自动排除书籍、功法、剧本、合同等非音乐书名号，避免误搜。
 */
function extractExplicitSongFromStory(rawStoryText) {
    const clean = stripNonStoryMarkup(rawStoryText);
    if (!clean) {
        return null;
    }

    const matches = [];
    const bookTitleRe = /《([^《》\n]{1,34})》/g;
    let m;
    while ((m = bookTitleRe.exec(clean)) !== null) {
        const rawTitle = m[1].trim();
        if (!rawTitle) continue;

        const startIdx = m.index;
        const endIdx = startIdx + m[0].length;
        const beforeText = clean.slice(Math.max(0, startIdx - 34), startIdx);
        const afterText = clean.slice(endIdx, Math.min(clean.length, endIdx + 30));
        const contextWindow = `${beforeText}《${rawTitle}》${afterText}`;

        // 书名号紧邻“翻开/修炼/秘籍/合同/课本”且无直接听歌动词时跳过
        if (NON_MUSIC_OBJECT_BEFORE_TITLE_RE.test(beforeText) && !/(?:主题曲|插曲|片尾曲|原声|OST|ost|BGM|bgm|唱|听|哼)/.test(contextWindow)) {
            continue;
        }
        if (!MUSIC_CONTEXT_CUE_RE.test(contextWindow)) {
            continue;
        }

        let artist = extractArtistBeforeBookTitle(beforeText);
        if (!artist) {
            const afterArtistMatch = afterText.match(/^\s*(?:[-—–/]|（|\()\s*([\u4e00-\u9fa5A-Za-z0-9·.& ]{2,16}?)(?:）|\)|[，。！？；\s]|$)/);
            if (afterArtistMatch) {
                artist = cleanCandidateArtist(afterArtistMatch[1]);
            }
        }

        const query = [rawTitle, artist].filter(Boolean).join(' ').trim();
        matches.push({
            title: rawTitle,
            artist,
            query,
            moodLabel: `剧情点播《${rawTitle}》`,
            explicitSong: true,
        });
    }

    if (matches.length > 0) {
        // 优先取正文中最新（最后出现）的一首点播歌曲
        return matches[matches.length - 1];
    }

    // 兼容无书名号的明确播放格式，例如：“正在播放：晴天 - 周杰伦”
    const explicitColonMatch = clean.match(/(?:正在播放|播放曲目|当前播放|切到了?|点播了?)\s*[:：]\s*《?([^《》，。！？；\n\-—/]{1,26})》?\s*[-—/]\s*([\u4e00-\u9fa5A-Za-z0-9·.& ]{2,16})/);
    if (explicitColonMatch) {
        const title = explicitColonMatch[1].trim();
        const artist = cleanCandidateArtist(explicitColonMatch[2]);
        if (title) {
            return {
                title,
                artist,
                query: [title, artist].filter(Boolean).join(' ').trim(),
                moodLabel: `剧情点播《${title}》`,
                explicitSong: true,
            };
        }
    }

    return null;
}

/**
 * 解析用户自定义剧情搜歌规则：每行格式「关键词1,关键词2 => 歌名 歌手（或搜歌词，支持用 | 分隔多首候选）」
 */
function parseCustomStoryMoodRules(rawText) {
    const lines = String(rawText || '').split(/\r?\n/);
    const rules = [];
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || line.startsWith('//')) continue;
        const sepIdx = line.indexOf('=>') >= 0 ? line.indexOf('=>') : line.indexOf('->');
        if (sepIdx <= 0) continue;
        const left = line.slice(0, sepIdx).trim();
        const right = line.slice(sepIdx + 2).trim();
        if (!left || !right) continue;
        const keywords = left.split(/[,，、|]/).map(k => k.trim()).filter(Boolean);
        const rightOptions = right.split('|').map(item => item.trim()).filter(Boolean);
        if (keywords.length > 0 && rightOptions.length > 0) {
            rules.push({
                mood: keywords[0],
                keywords,
                query: rightOptions[0],
                customQueries: rightOptions,
                custom: true,
            });
        }
    }
    return rules;
}

function computeSimpleTextHash(str) {
    const s = String(str || '');
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return Math.abs(h >>> 0);
}

function pickRotatedCandidates(candidates, seedNum = 0, excludeTitles = []) {
    const list = Array.isArray(candidates) ? candidates.filter(Boolean) : [];
    if (list.length === 0) return [];
    const excluded = new Set(
        (Array.isArray(excludeTitles) ? excludeTitles : [])
            .map(t => String(t || '').trim().toLowerCase().replace(/\s+/g, '')),
    );

    const start = Math.abs(Number(seedNum) || 0) % list.length;
    const rotated = [];
    const fallbackExcluded = [];
    for (let i = 0; i < list.length; i += 1) {
        const item = list[(start + i) % list.length];
        const titleNorm = String(item.title || item || '').trim().toLowerCase().replace(/\s+/g, '');
        if (titleNorm && excluded.has(titleNorm)) {
            fallbackExcluded.push(item);
        } else {
            rotated.push(item);
        }
    }
    return [...rotated, ...fallbackExcluded];
}

/**
 * 免 API 本地智能选歌：
 * 1. 自定义映射规则若命中优先执行；
 * 2. 自动识别正文中角色正在听/唱/放的具体歌曲（如《晴天》），直接精准搜那首歌；
 * 3. 结合 16 组「具体情景 + 情绪」矩阵挑选真实人声代表曲（支持轮换防重复与纯音乐偏好切换）。
 */
function extractStoryMusicQuery(storyText, customRulesText = '', options = {}) {
    const vocalPreference = normalizeVocalPreference(options?.vocalPreference);
    const excludeTitles = Array.isArray(options?.excludeTitles) ? options.excludeTitles : [];
    const rotationSeed = options?.rotationSeed !== undefined
        ? Number(options.rotationSeed)
        : computeSimpleTextHash(storyText);

    const clean = stripNonStoryMarkup(storyText);
    if (!clean) {
        if (vocalPreference === 'instrumental') {
            return {
                query: '安静 治愈 钢琴',
                candidates: [{ title: '', artist: '', query: '安静 治愈 钢琴' }],
                moodLabel: '默认氛围',
                matchedKeywords: [],
                explicitSong: false,
            };
        }
        const picked = pickRotatedCandidates(DEFAULT_FALLBACK_VOCAL_CANDIDATES, rotationSeed, excludeTitles).slice(0, 3);
        const first = picked[0];
        const firstQuery = `${first.title} ${first.artist}`.trim();
        return {
            query: firstQuery,
            candidates: picked.map(c => ({ title: c.title, artist: c.artist, query: `${c.title} ${c.artist}`.trim() })),
            moodLabel: '叙事日常',
            matchedKeywords: [],
            explicitSong: false,
        };
    }

    const lower = clean.toLowerCase();

    // 1. 用户自定义规则最高优先级
    const customRules = parseCustomStoryMoodRules(customRulesText);
    let bestCustom = null;
    for (const rule of customRules) {
        const hits = rule.keywords.filter(kw => kw && lower.includes(kw.toLowerCase()));
        if (hits.length === 0) continue;
        if (!bestCustom || hits.length > bestCustom.hits.length) {
            bestCustom = { rule, hits };
        }
    }
    if (bestCustom) {
        const queries = bestCustom.rule.customQueries || [bestCustom.rule.query];
        const chosen = queries[Math.abs(rotationSeed) % queries.length] || bestCustom.rule.query;
        return {
            query: chosen,
            candidates: queries.map(q => ({ title: '', artist: '', query: q })),
            moodLabel: bestCustom.rule.mood,
            matchedKeywords: bestCustom.hits.slice(0, 4),
            explicitSong: false,
        };
    }

    // 2. 正文明确写到正在听/唱/播放某首歌时，直接搜那首歌！
    const explicit = extractExplicitSongFromStory(storyText);
    if (explicit) {
        return {
            query: explicit.query,
            candidates: [{ title: explicit.title, artist: explicit.artist, query: explicit.query }],
            moodLabel: explicit.moodLabel,
            matchedKeywords: [explicit.title],
            explicitSong: true,
        };
    }

    // 3. 「具体情景 + 情绪」双维匹配
    let best = null;
    for (const rule of BUILTIN_STORY_MOOD_RULES) {
        const hits = [];
        for (const kw of rule.keywords) {
            if (kw && lower.includes(kw.toLowerCase())) {
                hits.push(kw);
            }
        }
        if (hits.length === 0) continue;
        if (!best || hits.length > best.score) {
            best = {
                score: hits.length,
                rule,
                matchedKeywords: hits.slice(0, 4),
            };
        }
    }

    if (best) {
        if (vocalPreference === 'instrumental') {
            return {
                query: best.rule.instrumentalQuery,
                candidates: [{ title: '', artist: '', query: best.rule.instrumentalQuery }],
                moodLabel: best.rule.mood,
                matchedKeywords: best.matchedKeywords,
                explicitSong: false,
            };
        }
        const rotated = pickRotatedCandidates(best.rule.vocalCandidates, rotationSeed, excludeTitles).slice(0, 3);
        const candidates = rotated.map(c => ({
            title: c.title,
            artist: c.artist,
            query: `${c.title} ${c.artist}`.trim(),
        }));
        return {
            query: candidates[0]?.query || best.rule.instrumentalQuery,
            candidates,
            moodLabel: best.rule.mood,
            matchedKeywords: best.matchedKeywords,
            explicitSong: false,
        };
    }

    // 4. 未命中特定词时的通用兜底（默认走真实人声代表曲而非“轻音乐”）
    if (vocalPreference === 'instrumental') {
        return {
            query: '电影原声 氛围 钢琴',
            candidates: [{ title: '', artist: '', query: '电影原声 氛围 钢琴' }],
            moodLabel: '通用叙事',
            matchedKeywords: [],
            explicitSong: false,
        };
    }
    const fallbackPicked = pickRotatedCandidates(DEFAULT_FALLBACK_VOCAL_CANDIDATES, rotationSeed, excludeTitles).slice(0, 3);
    const fallbackCandidates = fallbackPicked.map(c => ({
        title: c.title,
        artist: c.artist,
        query: `${c.title} ${c.artist}`.trim(),
    }));
    return {
        query: fallbackCandidates[0].query,
        candidates: fallbackCandidates,
        moodLabel: '通用叙事',
        matchedKeywords: [],
        explicitSong: false,
    };
}

/**
 * 构建发给「副 API」的剧情思考选歌消息（先读上下文选出真实歌曲，搜完再注入给主 API）。
 */
function buildSubApiSongPickerMessages({
    storyText = '',
    latestUserText = '',
    currentTrack = null,
    vocalPreference = 'vocal',
    recentTrackTitles = [],
    customSystemTemplate = '',
} = {}) {
    const pref = normalizeVocalPreference(vocalPreference);
    const cleanStory = stripNonStoryMarkup(storyText).slice(-2400);
    const cleanUser = stripNonStoryMarkup(latestUserText).slice(-600);
    const currentDesc = currentTrack && currentTrack.title
        ? `《${currentTrack.title}》 - ${currentTrack.artist || '未知歌手'}`
        : '（当前未播放任何歌曲）';
    const avoidDesc = Array.isArray(recentTrackTitles) && recentTrackTitles.length > 0
        ? `近期已播过（若需切歌请尽量避开重复）：${recentTrackTitles.slice(0, 6).join('、')}`
        : '';

    const vocalRule = pref === 'instrumental'
        ? '选曲偏好：优先挑选贴合情景的经典电影原声 / 器乐配乐（给出准确的曲名与作曲家/演奏者）。'
        : pref === 'any'
            ? '选曲偏好：真实存在的人声歌曲或经典原声配乐均可，必须给出准确歌名与歌手，严禁输出“轻音乐/纯音乐/伤感BGM”这类泛搜索词。'
            : '选曲偏好：【必须优先挑选真实存在、带有人声唱词的知名歌曲】（华语/欧美/日韩/ACG 均可，看剧情语境与时代背景），严禁推荐“纯音乐/轻音乐/伴奏/钢琴版”（除非正文中明确描写角色正在弹奏某首纯器乐曲）。';

    const rawTemplate = String(customSystemTemplate || '').trim() || DEFAULT_SUB_API_BGM_PROMPT_TEMPLATE;
    const systemPrompt = rawTemplate
        .replace(/\{\{\s*vocal_rule\s*\}\}/gi, vocalRule)
        .trim();

    const userParts = [
        `当前正在播放：${currentDesc}`,
        avoidDesc,
        cleanStory ? `【最近剧情上下文】\n${cleanStory}` : '',
        cleanUser ? `【本轮最新消息】\n${cleanUser}` : '',
        '请输出 JSON 选歌决策：',
    ].filter(Boolean);

    return [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userParts.join('\n\n') },
    ];
}

function parseSingleSongSpec(specText) {
    const raw = String(specText || '')
        .trim()
        .replace(/^[-•*\d.)、\s]+/, '')
        .trim();
    if (!raw) return null;
    if (/^(?:keep|none|null|保持|不切歌|无需切歌|维持)$/i.test(raw)) {
        return { keep: true };
    }

    const parsedTrack = parsePlainTextPlaylist(raw)[0];
    if (!parsedTrack || !parsedTrack.title) {
        return null;
    }
    const title = parsedTrack.title.replace(/^《|》$/g, '').trim();
    const artist = parsedTrack.artist === '未知歌手' ? '' : String(parsedTrack.artist || '').trim();
    if (!title) return null;
    return {
        title,
        artist,
        query: [title, artist].filter(Boolean).join(' ').trim(),
    };
}

/**
 * 解析副 API 返回的选歌结果（兼容思考模型 <think>、```json 代码块以及纯文本兜底）。
 */
function parseSubApiSongPickerResponse(rawResponse) {
    const stripped = String(rawResponse || '')
        .replace(/<(think|thinking|thought|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
        .trim();
    if (!stripped) {
        return { action: 'none', scene: '', candidates: [] };
    }

    const fenceMatch = stripped.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const jsonSource = fenceMatch ? fenceMatch[1].trim() : stripped;
    const firstBrace = jsonSource.indexOf('{');
    const lastBrace = jsonSource.lastIndexOf('}');

    if (firstBrace >= 0 && lastBrace > firstBrace) {
        const jsonCandidate = jsonSource.slice(firstBrace, lastBrace + 1);
        try {
            const obj = JSON.parse(jsonCandidate);
            const rawAction = String(obj?.action || '').trim().toLowerCase();
            const scene = String(obj?.scene || obj?.mood || obj?.reason || '').trim().slice(0, 28);
            const rawList = Array.isArray(obj?.candidates)
                ? obj.candidates
                : (obj?.song || obj?.title ? [obj] : []);

            const candidates = [];
            const seen = new Set();
            for (const item of rawList) {
                let c = null;
                if (typeof item === 'string') {
                    const spec = parseSingleSongSpec(item);
                    if (spec && !spec.keep) c = spec;
                } else if (item && typeof item === 'object') {
                    const title = String(item.title || item.song || item.name || '').replace(/^《|》$/g, '').trim();
                    const artist = String(item.artist || item.singer || item.author || '').trim();
                    if (title) {
                        c = {
                            title,
                            artist,
                            query: [title, artist].filter(Boolean).join(' ').trim(),
                        };
                    }
                }
                if (!c) continue;
                const key = `${c.title.toLowerCase()}::${c.artist.toLowerCase()}`;
                if (seen.has(key)) continue;
                seen.add(key);
                candidates.push(c);
            }

            if (rawAction === 'keep' && candidates.length === 0) {
                return { action: 'keep', scene, candidates: [] };
            }
            if (candidates.length > 0) {
                return {
                    action: rawAction === 'keep' ? 'keep' : 'switch',
                    scene: scene || `AI 选歌《${candidates[0].title}》`,
                    candidates,
                };
            }
        } catch {
            // JSON 解析失败则走下方纯文本容错
        }
    }

    if (/^(?:keep|保持|不切歌|无需切歌)\b/i.test(stripped)) {
        return { action: 'keep', scene: '', candidates: [] };
    }

    const fallbackTracks = parsePlainTextPlaylist(stripped);
    if (fallbackTracks.length > 0) {
        const candidates = fallbackTracks.slice(0, 3).map(t => ({
            title: t.title,
            artist: t.artist,
            query: [t.title, t.artist].filter(Boolean).join(' ').trim(),
        }));
        return {
            action: 'switch',
            scene: `AI 选歌《${candidates[0].title}》`,
            candidates,
        };
    }

    return { action: 'none', scene: '', candidates: [] };
}

/**
 * 构建注入给「主 API」的顺带选歌指令（支持用户自由编辑模板；写正文时在末尾附带隐藏标记，关闭开关时彻底清零）。
 */
function buildMainApiMusicDirectorInstruction({
    currentTrack = null,
    vocalPreference = 'vocal',
    customTemplate = '',
} = {}) {
    const pref = normalizeVocalPreference(vocalPreference);
    const currentTitle = currentTrack && currentTrack.title ? String(currentTrack.title).trim() : '';
    const currentArtist = currentTrack && currentTrack.title ? String(currentTrack.artist || '未知歌手').trim() : '';
    const currentInfo = currentTitle
        ? `当前正在播放：《${currentTitle}》 - ${currentArtist}（若本轮情景与情绪依然贴合该曲，且正文未点播新歌，则无需输出配乐标记）`
        : '当前尚未播放背景音乐（请为本轮剧情挑选一首契合的歌曲）';

    const styleRequirement = pref === 'instrumental'
        ? '优先选择契合场景的真实经典电影配乐或器乐曲（写明准确曲名与作曲/演奏者）'
        : pref === 'any'
            ? '必须填写真实存在的准确歌名与歌手，禁止写“轻音乐/伤感BGM”等泛词'
            : '必须填写真实存在、带有人声歌词的知名歌曲（除非正文中明确在演奏纯器乐，否则禁止写纯音乐/轻音乐/伴奏）';

    const template = String(customTemplate || '').trim() || DEFAULT_MAIN_API_BGM_PROMPT_TEMPLATE;
    return template
        .replace(/\{\{\s*current_track_info\s*\}\}/gi, currentInfo)
        .replace(/\{\{\s*current_title\s*\}\}/gi, currentTitle || '无')
        .replace(/\{\{\s*current_artist\s*\}\}/gi, currentArtist)
        .replace(/\{\{\s*vocal_guide\s*\}\}/gi, styleRequirement)
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * 从主 API 输出的回复文本中提取隐藏配乐标记（忽略 <think> 内部草稿，取正文中最新一条指令）。
 * 支持：
 * - <!--bgm: 晴天 - 周杰伦 | 校园雨后-->
 * - <bgm>晴天 - 周杰伦 | 校园雨后</bgm>
 * - <bgm song="晴天 - 周杰伦" scene="校园雨后" />
 * - [bgm: 晴天 - 周杰伦]
 */
function extractMainApiBgmDirective(rawMessageText) {
    const withoutThinking = String(rawMessageText || '')
        .replace(/<(think|thinking|thought|check_list|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
        // 若流式途中思维链尚未闭合，剥离未闭合的开头思考块，绝不误读思考草稿里的歌名
        .replace(/<(think|thinking|thought|check_list|reasoning)\b[^>]*>[\s\S]*$/i, ' ')
        .replace(/```[\s\S]*?```/g, ' ');

    if (!withoutThinking.trim()) {
        return null;
    }

    const payloads = [];
    const patterns = [
        /<!--\s*bgm\s*[:：]\s*([\s\S]*?)-->/gi,
        /<bgm\b[^>]*?(?:song|track|query|title)\s*=\s*["']([^"']+)["'][^>]*\/?>/gi,
        /<bgm\s*>([\s\S]*?)<\/bgm\s*>/gi,
        /\[bgm\s*[:：]\s*([^\][\n]+)\]/gi,
    ];

    for (const re of patterns) {
        let m;
        while ((m = re.exec(withoutThinking)) !== null) {
            payloads.push({
                index: m.index,
                rawTag: m[0],
                body: String(m[1] || '').trim(),
            });
        }
    }

    if (payloads.length === 0) {
        return null;
    }

    payloads.sort((a, b) => a.index - b.index);
    const latest = payloads[payloads.length - 1];
    const parts = latest.body.split('|').map(s => s.trim()).filter(Boolean);
    if (parts.length === 0) {
        return null;
    }

    const spec = parseSingleSongSpec(parts[0]);
    if (!spec || spec.keep) {
        return null;
    }

    const scene = parts[1] ? parts[1].slice(0, 28) : `剧情选歌《${spec.title}》`;
    return {
        title: spec.title,
        artist: spec.artist,
        query: spec.query,
        scene,
        candidates: [{ title: spec.title, artist: spec.artist, query: spec.query }],
        rawTag: latest.rawTag,
    };
}

/**
 * 构建注入酒馆的剧情融入与主 API 选歌提示词。
 * 严格零残留守卫：
 * - 总开关关闭 (`enabled === false`) 时，一律返回 `''`；
 * - 曲目融入部分：仅当 `immersionLevel !== 'off'` 且存在有效播放曲目（或开启暂停保持/伴侣模式）时才生成；
 * - 主 API 选歌指令部分：仅当 `storyAutoSwitch === true && storySearchMode === 'main_api'` 时才生成；
 * - 两者皆不满足时，严格返回空字符串 `''`，确保上下文零残留！
 */
function buildImmersiveMusicPrompt({
    enabled = false,
    immersionLevel = 'off',
    track = null,
    isPlaying = false,
    injectWhenPaused = false,
    lyricSnippet = '',
    moodLabel = '',
    customTemplate = '',
    customMainApiTemplate = '',
    storyAutoSwitch = false,
    storySearchMode = 'local',
    vocalPreference = 'vocal',
} = {}) {
    if (!enabled) {
        return '';
    }

    const blocks = [];
    const level = normalizeImmersionLevel(immersionLevel);
    const activePlayback = track && track.title
        ? (track.source === 'companion' ? true : (Boolean(isPlaying) || Boolean(injectWhenPaused)))
        : false;

    if (level !== 'off' && activePlayback) {
        const meta = IMMERSIVE_MUSIC_LEVEL_META[level];
        if (meta && meta.guide) {
            const title = String(track.title || '').trim();
            const artist = String(track.artist || '未知歌手').trim();
            const album = String(track.album || '').trim();
            const lyric = String(lyricSnippet || '').trim();
            const mood = String(moodLabel || '').trim();
            let lyricBlock = '';
            if (lyric) {
                lyricBlock = `歌词意境参考：「${lyric}」`;
            } else if (track.lrc && isInstrumentalOnlyLyrics(track.lrc)) {
                lyricBlock = '曲目类型：纯器乐曲（无唱词，侧重旋律氛围）';
            }

            const template = String(customTemplate || '').trim() || DEFAULT_IMMERSIVE_MUSIC_PROMPT_TEMPLATE;
            const rendered = template
                .replace(/\{\{\s*title\s*\}\}/gi, title)
                .replace(/\{\{\s*artist\s*\}\}/gi, artist)
                .replace(/\{\{\s*album\s*\}\}/gi, album)
                .replace(/\{\{\s*lyric\s*\}\}/gi, lyric)
                .replace(/\{\{\s*lyric_block\s*\}\}/gi, lyricBlock)
                .replace(/\{\{\s*mood\s*\}\}/gi, mood)
                .replace(/\{\{\s*level_label\s*\}\}/gi, meta.label)
                .replace(/\{\{\s*level_guide\s*\}\}/gi, meta.guide)
                .replace(/\n{3,}/g, '\n\n')
                .trim();

            if (rendered) {
                blocks.push(rendered);
            }
        }
    }

    if (storyAutoSwitch === true && normalizeStorySearchMode(storySearchMode) === 'main_api') {
        const activeTrackForDirector = activePlayback ? track : null;
        const directorBlock = buildMainApiMusicDirectorInstruction({
            currentTrack: activeTrackForDirector,
            vocalPreference,
            customTemplate: customMainApiTemplate,
        });
        if (directorBlock) {
            blocks.push(directorBlock);
        }
    }

    return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

function formatDurationSeconds(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const min = Math.floor(s / 60);
    const sec = s % 60;
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export {
    BUILTIN_STORY_MOOD_RULES,
    DEFAULT_IMMERSIVE_MUSIC_PROMPT_TEMPLATE,
    DEFAULT_MAIN_API_BGM_PROMPT_TEMPLATE,
    DEFAULT_SUB_API_BGM_PROMPT_TEMPLATE,
    IMMERSIVE_MUSIC_AMBIENT_DENSITIES,
    IMMERSIVE_MUSIC_AMBIENT_DOCK_META,
    IMMERSIVE_MUSIC_AMBIENT_DOCK_MODES,
    IMMERSIVE_MUSIC_AMBIENT_DRAWER_TABS,
    IMMERSIVE_MUSIC_AMBIENT_FX_META,
    IMMERSIVE_MUSIC_AMBIENT_FX_MODES,
    IMMERSIVE_MUSIC_AMBIENT_RADIO_COLORS,
    IMMERSIVE_MUSIC_AMBIENT_RADIO_COLOR_META,
    IMMERSIVE_MUSIC_AMBIENT_STYLES,
    IMMERSIVE_MUSIC_AMBIENT_STYLE_META,
    IMMERSIVE_MUSIC_API_MODES,
    IMMERSIVE_MUSIC_IMMERSION_LEVELS,
    IMMERSIVE_MUSIC_LEVEL_META,
    IMMERSIVE_MUSIC_LYRIC_MODES,
    IMMERSIVE_MUSIC_LYRIC_TRANS_META,
    IMMERSIVE_MUSIC_LYRIC_TRANS_MODES,
    IMMERSIVE_MUSIC_PLAY_MODES,
    IMMERSIVE_MUSIC_PROMPT_KEY,
    IMMERSIVE_MUSIC_QUALITIES,
    IMMERSIVE_MUSIC_SKIN_MODES,
    IMMERSIVE_MUSIC_STORY_SEARCH_MODES,
    IMMERSIVE_MUSIC_SUB_API_SOURCES,
    IMMERSIVE_MUSIC_SUB_API_TIMINGS,
    IMMERSIVE_MUSIC_VOCAL_PREFERENCES,
    buildImmersiveMusicPrompt,
    buildMainApiMusicDirectorInstruction,
    buildSubApiSongPickerMessages,
    clampAmbientDrawerHeight,
    clampAmbientOpacity,
    clampAmbientSidePad,
    clampLyricBoxHeight,
    clampVolume,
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
    getTrackDedupeKey,
    isInstrumentalOnlyLyrics,
    isLikelyInstrumentalTrack,
    isMetadataLyricLine,
    mergeTracksDedupe,
    normalizeAmbientDensity,
    normalizeAmbientDockMode,
    normalizeAmbientDrawerTab,
    normalizeAmbientFxMode,
    normalizeAmbientRadioColor,
    normalizeAmbientStyle,
    normalizeApiBaseUrl,
    normalizeApiMode,
    normalizeImmersionLevel,
    normalizeLyricMode,
    normalizeLyricTransMode,
    normalizeNeteaseCookie,
    normalizePlayMode,
    normalizeQuality,
    normalizeSkinMode,
    normalizeStorySearchMode,
    normalizeSubApiSource,
    normalizeSubApiTiming,
    normalizeTrack,
    normalizeVocalPreference,
    parseCustomStoryMoodRules,
    parseImportedPlaylistPayload,
    parseLrcLyrics,
    parseNeteasePlaylistId,
    parsePlainTextPlaylist,
    parseSubApiSongPickerResponse,
    rankStorySearchResults,
    resolveAmbientEffect,
    stripNonStoryMarkup,
};
