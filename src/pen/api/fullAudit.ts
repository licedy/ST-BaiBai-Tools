import {
  requestCompletion,
  requestViaMainApi,
  type ChatMessage,
} from '@pen/api/client';
import {
  buildFullAuditUserPrompt,
  buildFullPolishUserPrompt,
  chunkSegmentsForPolish,
  computeInlineDiff,
  DEFAULT_AUDIT_PROTOCOL_PROMPT,
  DEFAULT_POLISH_PROTOCOL_PROMPT,
  matchAuditRuleProfileByModel,
  parseFullAuditOutput,
  parseFullPolishOutput,
  partitionFloorForAudit,
  SAMPLE_AUDIT_RULES_TEMPLATE,
  SAMPLE_POLISH_STYLE_TEMPLATE,
  summarizeAuditScope,
} from '@pen/api/fullAuditCore.js';
import { JAILBREAK_PROMPT, resolvePrompt } from '@pen/api/prompts';
import type { RewriteResult } from '@pen/api/rewrite';
import {
  penSettings,
  type AuditExecutionMode,
  type AuditScopeConfig,
} from '@pen/api/settings';
import type { ApiChannel } from '@pen/api/sharedChannels';
import { collectRewriteStoryContext } from '@pen/api/storyContext';
import { getContext } from '@pen/st/context';
import {
  resolveDisplayedSwipeIndex,
  resolveLiveSwipeIndex,
  resolveSwipeModelPresetSlip,
} from '../../chat/modelPresetSlipCore.js';
import { extensionState } from '../../features/state.js';

export {
  chunkSegmentsForPolish,
  computeInlineDiff,
  DEFAULT_AUDIT_PROTOCOL_PROMPT,
  DEFAULT_POLISH_PROTOCOL_PROMPT,
  matchAuditRuleProfileByModel,
  partitionFloorForAudit,
  parseFullAuditOutput,
  parseFullPolishOutput,
  SAMPLE_AUDIT_RULES_TEMPLATE,
  SAMPLE_POLISH_STYLE_TEMPLATE,
  summarizeAuditScope,
};

export interface AuditSegmentVerdict {
  seg: number;
  block?: number;
  paragraph: number;
  endParagraph?: number;
  passed: boolean;
  reason: string;
  original: string;
  replacement: string;
}

export interface FullAuditRequest {
  floor: number;
  originalText: string;
  mode?: AuditExecutionMode;
  extraProtectedIds?: Iterable<number>;
  auditScope?: AuditScopeConfig;
  manualExcludedIds?: Iterable<number>;
  auditRules: string;
  polishStyleGuide?: string;
  extraNote: string;
  contextRounds: number;
  includeWorldInfo: boolean;
  includeCharacterDescription: boolean;
  includeUserDescription: boolean;
  channel: ApiChannel | null;
  signal?: AbortSignal;
}

export interface FullAuditResult extends RewriteResult {
  mode: AuditExecutionMode;
  allPassed: boolean;
  auditedCount: number;
  passedCount: number;
  verdicts: AuditSegmentVerdict[];
  rawOutput: string;
}

export interface FloorSlipDetection {
  swipeId: number;
  model: string;
  modelMissing: boolean;
  preset: string;
  presetMissing: boolean;
}

/**
 * 从「模型预设笺」核心逻辑读取目标楼层当前正在查看翻页的原始生成模型与预设。
 */
export function detectFloorModelAndPreset(floor: number): FloorSlipDetection {
  const context = getContext();
  const message = context?.chat?.[floor];
  if (!message || message.is_user) {
    return {
      swipeId: 0,
      model: '',
      modelMissing: true,
      preset: '',
      presetMissing: true,
    };
  }

  const previewSession =
    (extensionState as Record<string, any>)?.generationSwipePreview?.session ?? null;
  const displayedSwipeId = resolveDisplayedSwipeIndex(message, floor, previewSession);
  const liveSwipeId = resolveLiveSwipeIndex(message, floor, previewSession);
  const timestampTitle =
    typeof document !== 'undefined'
      ? document
          .querySelector<HTMLElement>(`#chat .mes[mesid="${floor}"] .timestamp`)
          ?.getAttribute('title') ?? ''
      : '';

  const resolved = resolveSwipeModelPresetSlip({
    message,
    mesId: floor,
    displayedSwipeId,
    liveSwipeId,
    chatId: context?.getCurrentChatId?.() ?? '',
    timestampTitle,
  });

  if (!resolved) {
    return {
      swipeId: displayedSwipeId,
      model: '',
      modelMissing: true,
      preset: '',
      presetMissing: true,
    };
  }

  return {
    swipeId: resolved.swipeId,
    model: resolved.modelMissing ? '' : resolved.modelText,
    modelMissing: resolved.modelMissing,
    preset: resolved.presetMissing ? '' : resolved.presetText,
    presetMissing: resolved.presetMissing,
  };
}

function systemBlock(title: string, description: string, content: string): string {
  return `【${title}】\n${description}\n\n${content.trim()}`;
}

/**
 * 执行单次 API 全文逐段过堂审读（surgical）或全文分块通篇重写润色（polish）（全程严格只发起 1 次请求）。
 */
export async function auditCurrentFloor(request: FullAuditRequest): Promise<FullAuditResult> {
  const execMode: AuditExecutionMode = request.mode === 'polish' ? 'polish' : 'surgical';
  const { segments } = partitionFloorForAudit(request.originalText, request.extraProtectedIds, {
    auditScope: request.auditScope ?? penSettings.auditScope,
    manualExcludedIds: request.manualExcludedIds,
  });
  if (!segments.length) {
    throw new Error(
      execMode === 'polish'
        ? '当前楼层按两级作用范围过滤后，没有剩余可润色的正文段落'
        : '当前楼层按两级作用范围过滤后，没有剩余可审读的正文段落',
    );
  }

  const polishBlocks = execMode === 'polish' ? chunkSegmentsForPolish(segments) : [];

  const story = await collectRewriteStoryContext(
    request.floor,
    request.originalText,
    request.contextRounds,
    {
      includeWorldInfo: request.includeWorldInfo,
      includeCharacterDescription: request.includeCharacterDescription,
      includeUserDescription: request.includeUserDescription,
    },
  );

  const messages: ChatMessage[] = [];
  const jailbreak = resolvePrompt(penSettings.prompts.jailbreak, JAILBREAK_PROMPT);
  if (jailbreak) {
    messages.push({ role: 'system', content: jailbreak });
  }

  messages.push({
    role: 'system',
    content:
      execMode === 'polish'
        ? '你是严守“剧情与状态锚点 100% 守恒 + 90%~115% 篇幅细节守恒 + 从源头自然避雷”准则的资深小说润色总编。你必须在一次回复内对所有连续正文区块（block:1..M）完成通篇重写润色提质，块与块之间夹有被锁定的状态栏或生图块，严禁跨块挪动剧情。'
        : '你是严守“防换壳 + 防误杀 + 只修表达不改剧情”准则的小说逐段审读编辑。你必须在一次回复内对所有正文自然段完成过堂裁决，无问题的段落只输出 <!-- seg:N | 通过 -->，严禁重抄无问题原文。',
  });

  if (story.charCard) {
    messages.push({
      role: 'system',
      content: systemBlock(
        '角色设定（角色卡设定，只读参考）',
        '以下是当前角色的人物设定，用于核对角色语气与言行；严禁据此增加新剧情。',
        story.charCard,
      ),
    });
  }
  if (story.persona) {
    messages.push({
      role: 'system',
      content: systemBlock(
        '主角设定（用户主角设定，只读参考）',
        '以下是用户主角设定，仅用于核对人称与设定一致性。',
        story.persona,
      ),
    });
  }
  if (story.worldInfo) {
    messages.push({
      role: 'system',
      content: systemBlock(
        '世界设定（世界书激活设定，只读参考）',
        '仅用于核对语境，不得编造新设定或扩写剧情。',
        story.worldInfo,
      ),
    });
  }
  if (story.historyReference) {
    messages.push({
      role: 'system',
      content: systemBlock(
        '前文剧情参考（只读）',
        '以下来自目标楼层之前的聊天，仅用于判断语境是否自然成立，绝不对其进行改写。',
        story.historyReference,
      ),
    });
  }

  const userTask =
    execMode === 'polish'
      ? buildFullPolishUserPrompt({
          blocks: polishBlocks,
          auditRules: request.auditRules,
          polishStyleGuide: request.polishStyleGuide ?? '',
          extraNote: request.extraNote,
        })
      : buildFullAuditUserPrompt({
          segments,
          auditRules: request.auditRules,
          extraNote: request.extraNote,
        });

  messages.push({
    role: 'user',
    content: story.latestUserMessage
      ? `【触发当前楼层的用户原始输入（只读语境）】\n${story.latestUserMessage}\n\n${userTask}`
      : userTask,
  });

  const protocolPrompt =
    execMode === 'polish'
      ? resolvePrompt(penSettings.prompts.polishProtocol, DEFAULT_POLISH_PROTOCOL_PROMPT)
      : resolvePrompt(penSettings.prompts.auditProtocol, DEFAULT_AUDIT_PROTOCOL_PROMPT);
  if (protocolPrompt) {
    messages.push({ role: 'system', content: protocolPrompt });
  }

  // 严格只发起 1 次 API 请求（副 API 或跟随主 API）
  const raw = request.channel
    ? await requestCompletion(request.channel, messages, request.signal)
    : await requestViaMainApi(messages, request.signal);

  const parsed =
    execMode === 'polish'
      ? parseFullPolishOutput(raw, polishBlocks)
      : parseFullAuditOutput(raw, segments);

  return {
    mode: execMode,
    changes: parsed.changes,
    verdicts: parsed.verdicts as AuditSegmentVerdict[],
    rawOutput: parsed.rawOutput,
    allPassed: parsed.allPassed,
    auditedCount: parsed.auditedCount,
    passedCount: parsed.passedCount,
    historyMessageCount: story.historyMessageCount,
    contextParts: {
      charCard: !!story.charCard,
      persona: !!story.persona,
      worldInfo: !!story.worldInfo,
    },
  };
}
