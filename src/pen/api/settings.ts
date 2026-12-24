import {
  createDefaultAuditScope,
  normalizeAuditScope,
} from '@pen/api/fullAuditCore.js';
import { getContext } from '@pen/st/context';
import type { ThemeName } from '@pen/state/ui';
import { reactive, watch } from 'vue';

export interface QuickPhrase {
  id: number;
  name: string;
  instruction: string;
  favorite: boolean;
}

export interface PenPrompts {
  /** 破限提示词:置顶 system 附加在改写请求里;空串=用内置默认。 */
  jailbreak: string;
  /** 思维链提示词:在最终改写任务之后追加;空串=用内置默认。 */
  chainOfThought: string;
  /** 全文逐段审读协议提示词:控制单次 API 逐段过堂裁决与输出格式;空串=用内置默认。 */
  auditProtocol: string;
  /** 全文润色重写协议提示词:控制单次 API 分块通篇重写润色与防缩水守恒准则;空串=用内置默认。 */
  polishProtocol: string;
}

/** 查找替换规则:对楼层全文做确定性替换,不经过 AI。 */
export interface ReplaceRule {
  id: number;
  name: string;
  /** 匹配内容;isRegex 时按正则解析。 */
  pattern: string;
  /** 替换为;空串 = 删除匹配内容。 */
  replacement: string;
  isRegex: boolean;
  /** 勾选后对当前楼层生效。 */
  enabled: boolean;
}

export interface WhitelistTagItem {
  id: string;
  tag: string;
  label: string;
  enabled: boolean;
}

export interface ProtectedTagGroup {
  id: string;
  name: string;
  enabled: boolean;
  collapsed: boolean;
}

export interface ProtectedTagItem {
  id: string;
  tag: string;
  label: string;
  groupId: string;
  enabled: boolean;
}

export interface ShieldRegexItem {
  id: string;
  name: string;
  pattern: string;
  enabled: boolean;
}

export interface AuditScopeConfig {
  whitelistTags: WhitelistTagItem[];
  protectedGroups: ProtectedTagGroup[];
  protectedTags: ProtectedTagItem[];
  shieldRegexes: ShieldRegexItem[];
}

export interface AuditRuleProfile {
  id: string;
  name: string;
  /** 模型预设笺关键字匹配（如 "claude" 或 "claude, sonnet"，逗号分隔，忽略大小写） */
  modelKeywords: string;
  rules: string;
  /** 全文润色模式下的正向目标文风与润色导向（随当前方案一并保存与按模型切换） */
  polishStyleGuide: string;
  isDefault: boolean;
}

export type AuditExecutionMode = 'surgical' | 'polish';
export type AutoAuditApplyMode = 'confirm' | 'silent';

/** 楼层列表筛选:全部 / 角色 / 用户 / 隐藏 */
export type FloorFilter = 'all' | 'char' | 'user' | 'hidden';
/** 楼层列表排序:desc 最新在前 / asc 最早在前 */
export type FloorOrder = 'desc' | 'asc';

/** 悬浮球形状,与柏宝书/柏宝绘一致 */
export type OrbShape = 'bookmark' | 'circle' | 'square';
export const ORB_SHAPES: Array<{ value: OrbShape; label: string }> = [
  { value: 'bookmark', label: '书签' },
  { value: 'circle', label: '圆形' },
  { value: 'square', label: '方形' },
];

export interface PenSettings {
  defaultChannelId: string;
  defaultContextRounds: number;
  theme: ThemeName;
  floorFilter: FloorFilter;
  floorOrder: FloorOrder;
  /** 楼层预览和工作台收起思维链与非正文保护块,只影响显示 */
  hideThinking: boolean;
  showOrb: boolean;
  /** 自定义悬浮球图标(ST 服务器图片路径),空=默认画笔 */
  orbImage: string;
  orbShape: OrbShape;
  /** 静止不透明度 20–100(%) */
  orbOpacity: number;
  /** 基准尺寸 32–80(px) */
  orbSize: number;
  quickPhraseDefaultsVersion: number;
  phrases: QuickPhrase[];
  prompts: PenPrompts;
  replaceRules: ReplaceRule[];
  /** 旧版单份规则字段（保留向后兼容，实际读写统一走 auditRuleProfiles） */
  auditRules: string;
  /** 多套写作审读规则库方案（可按模型预设笺识别的模型关键字自动切换，跨端同步） */
  auditRuleProfiles: AuditRuleProfile[];
  /** 两级嵌套作用范围配置（跨端同步） */
  auditScope: AuditScopeConfig;
  /** 审读执行档位：surgical=逐段审读（只修病灶）；polish=全文润色（通篇重写提质） */
  auditMode: AuditExecutionMode;
  /** 生成结束后自动触发全文审读/润色 */
  autoAuditEnabled: boolean;
  /** 自动审读完成后的处理模式：confirm=抓出病灶时弹开对照确认；silent=后台静默直接应用 */
  autoAuditApplyMode: AutoAuditApplyMode;
  /** 本机审读历史最多保留条数（默认 10 条） */
  auditHistoryLimit: number;
}

const SETTINGS_KEY = 'baibai_pen';
const QUICK_PHRASE_DEFAULTS_VERSION = 1;

export const DEFAULT_QUICK_PHRASES: readonly QuickPhrase[] = [
  {
    id: 1,
    name: '吃点别的',
    instruction: '吃点别的东西，不要老吃这个',
    favorite: false,
  },
  {
    id: 2,
    name: '禁慢点吃',
    instruction: '不要出现“慢点吃，没人跟你抢”之类的句式',
    favorite: false,
  },
  {
    id: 3,
    name: '别老吃饭',
    instruction: '角色没有这么爱吃饭，不要老是提起吃饭',
    favorite: false,
  },
  {
    id: 4,
    name: '禁老子',
    instruction: '不要使用老子自称',
    favorite: false,
  },
  {
    id: 5,
    name: '禁投石',
    instruction: '不要出现石子投入湖面这样的描写，包括其变体也不要',
    favorite: false,
  },
  {
    id: 6,
    name: '禁不是而是',
    instruction: '不要使用“不是而是”的句式',
    favorite: false,
  },
  {
    id: 7,
    name: '禁发白衬衫和军靴',
    instruction: '不要写衣服写得发白，换一个，也不要穿军靴',
    favorite: false,
  },
  {
    id: 8,
    name: '禁不容置疑等',
    instruction: '不要出现不容置疑，掌控欲，占有欲，野兽，低吼，猎物猎手等词',
    favorite: false,
  },
  {
    id: 9,
    name: '别做完就睡',
    instruction: '不要性爱之后马上睡觉，除了睡觉还有很多事情可以做',
    favorite: false,
  },
  {
    id: 10,
    name: '禁绝望',
    instruction: '不要动不动就崩溃绝望，角色的心理没有这么脆弱',
    favorite: false,
  },
];

function cloneDefaultQuickPhrases(): QuickPhrase[] {
  return DEFAULT_QUICK_PHRASES.map(phrase => ({ ...phrase }));
}

const LEGACY_PLACEHOLDER_REPLACE_RULES: readonly ReplaceRule[] = [
  {
    id: 1,
    name: '统一省略号',
    pattern: '\\.{3,}',
    replacement: '……',
    isRegex: true,
    enabled: true,
  },
  {
    id: 2,
    name: '清理行尾空白',
    pattern: '[ \\t]+$',
    replacement: '',
    isRegex: true,
    enabled: false,
  },
];

function isLegacyPlaceholderReplaceRule(rule: ReplaceRule): boolean {
  return LEGACY_PLACEHOLDER_REPLACE_RULES.some(
    placeholder =>
      rule.id === placeholder.id &&
      rule.name === placeholder.name &&
      rule.pattern === placeholder.pattern &&
      rule.replacement === placeholder.replacement &&
      rule.isRegex === placeholder.isRegex,
  );
}

function normalizeReplaceRules(raw: unknown): ReplaceRule[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(item => item && typeof item === 'object')
    .map(item => {
      const rule = item as Partial<ReplaceRule>;
      return {
        id: typeof rule.id === 'number' ? rule.id : Date.now() + Math.random(),
        name: typeof rule.name === 'string' ? rule.name : '',
        pattern: typeof rule.pattern === 'string' ? rule.pattern : '',
        replacement: typeof rule.replacement === 'string' ? rule.replacement : '',
        isRegex: rule.isRegex === true,
        enabled: rule.enabled !== false,
      };
    })
    .filter(item => item.name.trim() && item.pattern)
    .filter(item => !isLegacyPlaceholderReplaceRule(item));
}

function normalizeQuickPhrases(raw: unknown): QuickPhrase[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(item => item && typeof item === 'object')
    .map(item => {
      const phrase = item as Partial<QuickPhrase>;
      return {
        id: typeof phrase.id === 'number' ? phrase.id : Date.now() + Math.random(),
        name: typeof phrase.name === 'string' ? phrase.name : '',
        instruction: typeof phrase.instruction === 'string' ? phrase.instruction : '',
        favorite: phrase.favorite === true,
      };
    })
    .filter(item => item.name.trim() && item.instruction.trim());
}

function createDefaultAuditRuleProfiles(initialRules = ''): AuditRuleProfile[] {
  return [
    {
      id: 'profile-default',
      name: '默认通用规则',
      modelKeywords: '',
      rules: initialRules,
      polishStyleGuide: '',
      isDefault: true,
    },
  ];
}

function normalizeAuditRuleProfiles(rawProfiles: unknown, legacyAuditRules: string): AuditRuleProfile[] {
  if (!Array.isArray(rawProfiles) || rawProfiles.length === 0) {
    return createDefaultAuditRuleProfiles(legacyAuditRules);
  }
  const normalized = rawProfiles
    .filter(item => item && typeof item === 'object')
    .map((item, idx) => {
      const prof = item as Partial<AuditRuleProfile>;
      return {
        id: typeof prof.id === 'string' && prof.id.trim() ? prof.id.trim() : `profile-${idx + 1}`,
        name: typeof prof.name === 'string' && prof.name.trim() ? prof.name.trim() : `规则方案 ${idx + 1}`,
        modelKeywords: typeof prof.modelKeywords === 'string' ? prof.modelKeywords.trim() : '',
        rules: typeof prof.rules === 'string' ? prof.rules : '',
        polishStyleGuide: typeof prof.polishStyleGuide === 'string' ? prof.polishStyleGuide : '',
        isDefault: prof.isDefault === true,
      };
    });

  if (normalized.length === 0) {
    return createDefaultAuditRuleProfiles(legacyAuditRules);
  }

  // 确保至少且只有一个默认方案
  let foundDefault = false;
  for (const prof of normalized) {
    if (prof.isDefault && !foundDefault) {
      foundDefault = true;
    } else {
      prof.isDefault = false;
    }
  }
  if (!foundDefault) {
    normalized[0].isDefault = true;
  }

  // 若升级前老字段有内容而迁移首项为空，则无损补回
  if (legacyAuditRules.trim() && normalized.every(p => !p.rules.trim())) {
    const def = normalized.find(p => p.isDefault) ?? normalized[0];
    def.rules = legacyAuditRules;
  }

  return normalized;
}

function defaults(): PenSettings {
  return {
    defaultChannelId: '',
    defaultContextRounds: 1,
    theme: 'day',
    floorFilter: 'all',
    floorOrder: 'desc',
    hideThinking: true,
    showOrb: false,
    orbImage: '',
    orbShape: 'bookmark',
    orbOpacity: 62,
    orbSize: 48,
    quickPhraseDefaultsVersion: QUICK_PHRASE_DEFAULTS_VERSION,
    phrases: cloneDefaultQuickPhrases(),
    prompts: { jailbreak: '', chainOfThought: '', auditProtocol: '', polishProtocol: '' },
    replaceRules: [],
    auditRules: '',
    auditRuleProfiles: createDefaultAuditRuleProfiles(''),
    auditScope: createDefaultAuditScope() as AuditScopeConfig,
    auditMode: 'surgical',
    autoAuditEnabled: false,
    autoAuditApplyMode: 'confirm',
    auditHistoryLimit: 10,
  };
}

function normalizeFloorFilter(value: Record<string, unknown>): FloorFilter {
  const filter = value.floorFilter;
  if (filter === 'all' || filter === 'char' || filter === 'user' || filter === 'hidden') return filter;
  if ('showUserFloors' in value) return value.showUserFloors === true ? 'all' : 'char';
  return 'all';
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback;
}

export function normalizePenSettings(raw: unknown): PenSettings {
  const value = raw && typeof raw === 'object' ? (raw as Partial<PenSettings>) : {};
  const theme =
    value.theme === 'day' ||
      value.theme === 'night' ||
      value.theme === 'pastel' ||
      value.theme === 'green' ||
      value.theme === 'st'
      ? value.theme
      : 'day';
  const legacyAuditRules = typeof value.auditRules === 'string' ? value.auditRules : '';
  const profiles = normalizeAuditRuleProfiles(value.auditRuleProfiles, legacyAuditRules);
  const defaultProfile = profiles.find(p => p.isDefault) ?? profiles[0];

  return {
    defaultChannelId: typeof value.defaultChannelId === 'string' ? value.defaultChannelId : '',
    defaultContextRounds:
      typeof value.defaultContextRounds === 'number' && Number.isFinite(value.defaultContextRounds)
        ? Math.min(10, Math.max(0, Math.floor(value.defaultContextRounds)))
        : 1,
    theme,
    floorFilter: normalizeFloorFilter(value as Record<string, unknown>),
    floorOrder: value.floorOrder === 'asc' ? 'asc' : 'desc',
    hideThinking: value.hideThinking !== false,
    showOrb: value.showOrb === true,
    orbImage: typeof value.orbImage === 'string' ? value.orbImage : '',
    orbShape: ORB_SHAPES.some(shape => shape.value === value.orbShape) ? (value.orbShape as OrbShape) : 'bookmark',
    orbOpacity: clampNumber(value.orbOpacity, 20, 100, 62),
    orbSize: clampNumber(value.orbSize, 32, 80, 48),
    quickPhraseDefaultsVersion: QUICK_PHRASE_DEFAULTS_VERSION,
    phrases:
      value.quickPhraseDefaultsVersion === QUICK_PHRASE_DEFAULTS_VERSION
        ? normalizeQuickPhrases(value.phrases)
        : cloneDefaultQuickPhrases(),
    prompts: {
      jailbreak: typeof value.prompts?.jailbreak === 'string' ? value.prompts.jailbreak : '',
      chainOfThought:
        typeof value.prompts?.chainOfThought === 'string' ? value.prompts.chainOfThought : '',
      auditProtocol:
        typeof value.prompts?.auditProtocol === 'string' ? value.prompts.auditProtocol : '',
      polishProtocol:
        typeof value.prompts?.polishProtocol === 'string' ? value.prompts.polishProtocol : '',
    },
    replaceRules: Array.isArray(value.replaceRules)
      ? normalizeReplaceRules(value.replaceRules)
      : [],
    auditRules: defaultProfile?.rules ?? legacyAuditRules,
    auditRuleProfiles: profiles,
    auditScope: normalizeAuditScope(value.auditScope) as AuditScopeConfig,
    auditMode: value.auditMode === 'polish' ? 'polish' : 'surgical',
    autoAuditEnabled: value.autoAuditEnabled === true,
    autoAuditApplyMode: value.autoAuditApplyMode === 'silent' ? 'silent' : 'confirm',
    auditHistoryLimit: clampNumber(value.auditHistoryLimit, 3, 30, 10),
  };
}

export const penSettings = reactive<PenSettings>(defaults());

let ready = false;

function persist(): void {
  const context = getContext();
  if (!context?.extensionSettings) return;
  const def = penSettings.auditRuleProfiles.find(p => p.isDefault) ?? penSettings.auditRuleProfiles[0];
  if (def && penSettings.auditRules !== def.rules) {
    penSettings.auditRules = def.rules;
  }
  context.extensionSettings[SETTINGS_KEY] = JSON.parse(JSON.stringify(penSettings));
  context.saveSettingsDebounced?.();
}

export async function initializePenSettings(): Promise<void> {
  if (ready) return;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const context = getContext();
    if (context?.extensionSettings) {
      Object.assign(penSettings, normalizePenSettings(context.extensionSettings[SETTINGS_KEY]));
      context.extensionSettings[SETTINGS_KEY] = JSON.parse(JSON.stringify(penSettings));
      context.saveSettingsDebounced?.();
      ready = true;
      return;
    }
    await new Promise(resolve => window.setTimeout(resolve, 250));
  }
  ready = true;
}

watch(
  penSettings,
  () => {
    if (ready) persist();
  },
  { deep: true },
);
