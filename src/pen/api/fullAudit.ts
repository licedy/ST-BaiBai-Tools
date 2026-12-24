import {
  requestCompletion,
  requestViaMainApi,
  type ChatMessage,
} from '@pen/api/client';
import {
  buildFullAuditUserPrompt,
  DEFAULT_AUDIT_PROTOCOL_PROMPT,
  parseFullAuditOutput,
  partitionFloorForAudit,
  SAMPLE_AUDIT_RULES_TEMPLATE,
} from '@pen/api/fullAuditCore.js';
import { JAILBREAK_PROMPT, resolvePrompt } from '@pen/api/prompts';
import type { RewriteResult } from '@pen/api/rewrite';
import { penSettings } from '@pen/api/settings';
import type { ApiChannel } from '@pen/api/sharedChannels';
import { collectRewriteStoryContext } from '@pen/api/storyContext';

export {
  DEFAULT_AUDIT_PROTOCOL_PROMPT,
  SAMPLE_AUDIT_RULES_TEMPLATE,
  partitionFloorForAudit,
  parseFullAuditOutput,
};

export interface FullAuditRequest {
  floor: number;
  originalText: string;
  extraProtectedIds?: Iterable<number>;
  auditRules: string;
  extraNote: string;
  contextRounds: number;
  includeWorldInfo: boolean;
  includeCharacterDescription: boolean;
  includeUserDescription: boolean;
  channel: ApiChannel | null;
  signal?: AbortSignal;
}

export interface FullAuditResult extends RewriteResult {
  allPassed: boolean;
  auditedCount: number;
  passedCount: number;
}

function systemBlock(title: string, description: string, content: string): string {
  return `【${title}】\n${description}\n\n${content.trim()}`;
}

/**
 * 执行单次 API 全文逐段过堂审读（全程严格只发起 1 次请求）。
 */
export async function auditCurrentFloor(request: FullAuditRequest): Promise<FullAuditResult> {
  const { segments } = partitionFloorForAudit(request.originalText, request.extraProtectedIds);
  if (!segments.length) {
    throw new Error('当前楼层除受保护的思维链/代码块外，没有可审读的正文段落');
  }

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
      '你是严守“防换壳 + 防误杀 + 只修表达不改剧情”准则的小说逐段审读编辑。你必须在一次回复内对所有正文自然段完成过堂裁决，无问题的段落只输出 <!-- seg:N | 通过 -->，严禁重抄无问题原文。',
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

  const userTask = buildFullAuditUserPrompt({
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

  const auditProtocol = resolvePrompt(
    penSettings.prompts.auditProtocol,
    DEFAULT_AUDIT_PROTOCOL_PROMPT,
  );
  if (auditProtocol) {
    messages.push({ role: 'system', content: auditProtocol });
  }

  // 严格只发起 1 次 API 请求（副 API 或跟随主 API）
  const raw = request.channel
    ? await requestCompletion(request.channel, messages, request.signal)
    : await requestViaMainApi(messages, request.signal);

  const parsed = parseFullAuditOutput(raw, segments);

  return {
    changes: parsed.changes,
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
