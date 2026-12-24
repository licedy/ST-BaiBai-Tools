// 柏宝砚「生成结束自动审读」后台编排器
// 职责：
// 1. 监听酒馆 AI 回复生成完整收尾（严格等待黑名单重试与截断自动续写 settled 完成后才触发，绝不在半截残文上抢跑）；
// 2. 排除 dryRun、quiet 静默请求与柏宝砚自身 API 调用，100% 杜绝死循环；
// 3. 自动读取该楼当前翻页在「模型预设笺」中的生成模型并匹配对应的规则库方案；
// 4. 审读结果一律写入审读历史，并按设置执行「抓出病灶弹开确认（全通过不弹窗打扰）」或「后台静默自动改写落盘（可一键撤回）」。

import * as stScript from '@sillytavern/script';
import {
  appendAuditHistoryRecord,
  type AuditHistoryRecord,
} from '@pen/api/auditHistory';
import { isPenApiRequestActive } from '@pen/api/client';
import {
  auditCurrentFloor,
  chunkSegmentsForPolish,
  detectFloorModelAndPreset,
  matchAuditRuleProfileByModel,
  partitionFloorForAudit,
  type FullAuditResult,
} from '@pen/api/fullAudit';
import { penSettings } from '@pen/api/settings';
import { channels } from '@pen/api/sharedChannels';
import { applyRewriteChanges, ui } from '@pen/state/ui';
import { getContext, getOpenChatId } from '@pen/st/context';
import { paragraphIdsCoveredByRanges } from '@pen/st/floorPreview';
import { applyFloorText, getFloorSourceText, openFloorInPen } from '@pen/st/openFloor';
import { collectHideScripts, findHiddenRanges } from '@pen/st/regexHide';
import { ref, shallowRef } from 'vue';
import { isTrackedSlipGenerationType } from '../../chat/modelPresetSlipCore.js';
import {
  GENERATE_BLACKLIST_SETTLED_EVENT,
  GENERATE_TRUNCATION_CONTINUE_SETTLED_EVENT,
} from '../../features/constants.js';
import { extensionState } from '../../features/state.js';

export interface PendingAutoReviewPayload {
  floor: number;
  chatId: string;
  originalText: string;
  result: FullAuditResult;
  historyRecordId: string;
}

export const autoAuditRunningFloor = ref<number | null>(null);
export const pendingAutoAuditReview = shallowRef<PendingAutoReviewPayload | null>(null);

let watcherInstalled = false;
let generationActive = false;
let generationStopped = false;
let waitingForBlacklist = false;
let waitingForTruncationContinue = false;
let settleTimer: number | null = null;
let activeAutoController: AbortController | null = null;
let lastAuditedSignature = '';

const boundHandlers: Array<{ event: string; handler: (...args: any[]) => void }> = [];

function clearSettleTimer(): void {
  if (settleTimer !== null) {
    window.clearTimeout(settleTimer);
    settleTimer = null;
  }
}

export function cancelActiveAutoAudit(notify = false): void {
  clearSettleTimer();
  if (activeAutoController) {
    activeAutoController.abort();
    activeAutoController = null;
  }
  if (autoAuditRunningFloor.value !== null) {
    autoAuditRunningFloor.value = null;
    if (notify) {
      toastr?.info?.('已取消后台自动审读', '柏宝砚');
    }
  }
}

function resolveChannelForAutoAudit() {
  if (!penSettings.defaultChannelId) return null;
  return channels.find(ch => ch.id === penSettings.defaultChannelId) ?? null;
}

function formatChannelLabel() {
  const ch = resolveChannelForAutoAudit();
  if (!ch) return '跟随主 API';
  return `${ch.name || '未命名渠道'} · ${ch.model || '未设模型'}`;
}

function computeRegexProtectedIds(text: string, floor: number): Set<number> {
  const context = getContext();
  const chat = context?.chat ?? [];
  const scripts = collectHideScripts();
  if (!scripts.length) return new Set<number>();
  const ranges = findHiddenRanges(
    text,
    { isUser: chat[floor]?.is_user === true, depth: chat.length - 1 - floor },
    scripts,
  );
  const covered = paragraphIdsCoveredByRanges(text, ranges);
  return covered.size > 0 ? covered : new Set<number>();
}

async function executeSettledAutoAudit(): Promise<void> {
  if (!penSettings.autoAuditEnabled) return;
  if (isPenApiRequestActive()) return;

  const context = getContext();
  const chat = context?.chat;
  if (!context || !Array.isArray(chat) || chat.length === 0) return;

  const chatId = getOpenChatId(context);
  if (!chatId) return;

  const floor = chat.length - 1;
  const message = chat[floor];
  if (!message || message.is_user || message.is_system) return;

  const originalText = getFloorSourceText(floor) ?? '';
  if (!originalText.trim()) return;

  const execMode = penSettings.auditMode === 'polish' ? 'polish' : 'surgical';
  const actionNoun = execMode === 'polish' ? '润色' : '审读';
  const unitNoun = execMode === 'polish' ? '块' : '段';

  const slip = detectFloorModelAndPreset(floor);
  const signature = `${chatId}|${floor}|${slip.swipeId}|${execMode}|${originalText}`;
  if (signature === lastAuditedSignature) {
    return;
  }

  const matched = matchAuditRuleProfileByModel(
    penSettings.auditRuleProfiles,
    slip.model,
  );
  const profile = matched.profile;
  const rulesText = profile?.rules?.trim() ?? '';
  const styleGuideText = profile?.polishStyleGuide?.trim() ?? '';
  if (execMode === 'surgical' && !rulesText) {
    toastr?.info?.(
      `自动审读已跳过：方案「${profile?.name || '默认规则'}」尚未填写审读规则`,
      '柏宝砚',
    );
    return;
  }

  const extraProtected = computeRegexProtectedIds(originalText, floor);
  const partition = partitionFloorForAudit(originalText, extraProtected, {
    auditScope: penSettings.auditScope,
  });
  if (!partition.segments.length) {
    return;
  }
  const targetUnitCount =
    execMode === 'polish'
      ? chunkSegmentsForPolish(partition.segments).length
      : partition.segments.length;

  lastAuditedSignature = signature;
  cancelActiveAutoAudit(false);

  const controller = new AbortController();
  activeAutoController = controller;
  autoAuditRunningFloor.value = floor;

  const mode = penSettings.autoAuditApplyMode;
  const profileLabel = matched.autoMatched
    ? `${profile?.name}（命中 ${matched.matchedKeyword}）`
    : profile?.name || '默认规则';

  toastr?.info?.(
    `正在后台自动${actionNoun} #${floor}（共 ${targetUnitCount} ${unitNoun} · ${profileLabel}）…`,
    '柏宝砚',
  );

  try {
    const channel = resolveChannelForAutoAudit();
    const result = await auditCurrentFloor({
      floor,
      originalText,
      mode: execMode,
      extraProtectedIds: extraProtected,
      auditScope: penSettings.auditScope,
      auditRules: rulesText,
      polishStyleGuide: styleGuideText,
      extraNote: '',
      contextRounds: penSettings.defaultContextRounds,
      includeWorldInfo: true,
      includeCharacterDescription: true,
      includeUserDescription: true,
      channel,
      signal: controller.signal,
    });

    if (controller.signal.aborted) return;

    const speaker = message.name || 'AI';
    const historySource = mode === 'silent' ? 'auto-silent' : 'auto-confirm';
    let appliedFloorText = '';

    // 1. 全员通过：无论是确认模式还是静默模式都不弹窗打扰，仅记录历史 + 轻提示
    if (result.allPassed || result.changes.length === 0) {
      await appendAuditHistoryRecord({
        source: historySource,
        auditMode: execMode,
        chatId,
        floor,
        swipeId: slip.swipeId,
        speaker,
        detectedModel: slip.model,
        detectedPreset: slip.preset,
        channelLabel: formatChannelLabel(),
        profileId: profile?.id ?? '',
        profileName: profile?.name ?? '默认规则',
        matchedKeyword: matched.matchedKeyword,
        auditedCount: result.auditedCount,
        passedCount: result.passedCount,
        changedCount: 0,
        allPassed: true,
        originalFloorText: originalText,
        appliedFloorText: '',
        changes: [],
        verdicts: result.verdicts,
        rawOutput: result.rawOutput,
      });
      toastr?.success?.(
        `#${floor} 自动${actionNoun}完毕（共 ${result.auditedCount} ${unitNoun}）：原稿质量良好，无需修改`,
        '柏宝砚',
      );
      return;
    }

    // 2. 抓出需修改段落/区块 —— 分支 A：后台静默自动应用
    if (mode === 'silent') {
      const nextText = applyRewriteChanges(originalText, result.changes);
      const saveState = await applyFloorText(floor, originalText, nextText, chatId);

      if (saveState === 'saved') {
        appliedFloorText = nextText;
        // 若柏宝砚恰好开着同一层楼且未处于手动编辑态，同步刷新工作台原文
        if (ui.open && ui.chatId === chatId && ui.floor === floor && ui.stage === 'annotate') {
          openFloorInPen(floor);
        }
        await appendAuditHistoryRecord({
          source: 'auto-silent',
          auditMode: execMode,
          chatId,
          floor,
          swipeId: slip.swipeId,
          speaker,
          detectedModel: slip.model,
          detectedPreset: slip.preset,
          channelLabel: formatChannelLabel(),
          profileId: profile?.id ?? '',
          profileName: profile?.name ?? '默认规则',
          matchedKeyword: matched.matchedKeyword,
          auditedCount: result.auditedCount,
          passedCount: result.passedCount,
          changedCount: result.changes.length,
          allPassed: false,
          originalFloorText: originalText,
          appliedFloorText,
          changes: result.changes,
          verdicts: result.verdicts,
          rawOutput: result.rawOutput,
        });
        toastr?.success?.(
          `#${floor} 已后台静默${actionNoun}并更新 ${result.changes.length} ${unitNoun}（可在审读历史查看明细或一键撤回）`,
          '柏宝砚',
        );
      } else {
        await appendAuditHistoryRecord({
          source: 'auto-confirm',
          auditMode: execMode,
          chatId,
          floor,
          swipeId: slip.swipeId,
          speaker,
          detectedModel: slip.model,
          detectedPreset: slip.preset,
          channelLabel: formatChannelLabel(),
          profileId: profile?.id ?? '',
          profileName: profile?.name ?? '默认规则',
          matchedKeyword: matched.matchedKeyword,
          auditedCount: result.auditedCount,
          passedCount: result.passedCount,
          changedCount: result.changes.length,
          allPassed: false,
          originalFloorText: originalText,
          appliedFloorText: '',
          changes: result.changes,
          verdicts: result.verdicts,
          rawOutput: result.rawOutput,
        });
        toastr?.warning?.(
          `#${floor} ${actionNoun}完成（${result.changes.length} ${unitNoun}修订），但楼层或聊天已变化，未自动覆盖（已存入审读历史）`,
          '柏宝砚',
        );
      }
      return;
    }

    // 3. 抓出需修改段落/区块 —— 分支 B：审完弹开对照确认
    const record: AuditHistoryRecord = await appendAuditHistoryRecord({
      source: 'auto-confirm',
      auditMode: execMode,
      chatId,
      floor,
      swipeId: slip.swipeId,
      speaker,
      detectedModel: slip.model,
      detectedPreset: slip.preset,
      channelLabel: formatChannelLabel(),
      profileId: profile?.id ?? '',
      profileName: profile?.name ?? '默认规则',
      matchedKeyword: matched.matchedKeyword,
      auditedCount: result.auditedCount,
      passedCount: result.passedCount,
      changedCount: result.changes.length,
      allPassed: false,
      originalFloorText: originalText,
      appliedFloorText: '',
      changes: result.changes,
      verdicts: result.verdicts,
      rawOutput: result.rawOutput,
    });

    const currentNowId = getOpenChatId();
    const currentNowText = getFloorSourceText(floor);
    if (currentNowId !== chatId || currentNowText !== originalText) {
      toastr?.info?.(
        `#${floor} 自动${actionNoun}产出 ${result.changes.length} ${unitNoun}修订，已存入柏宝砚审读历史`,
        '柏宝砚',
      );
      return;
    }

    pendingAutoAuditReview.value = {
      floor,
      chatId,
      originalText,
      result,
      historyRecordId: record.id,
    };
    openFloorInPen(floor);
  } catch (error) {
    if (controller.signal.aborted) return;
    toastr?.warning?.(
      `#${floor} 自动${actionNoun}失败：${error instanceof Error ? error.message : String(error)}`,
      '柏宝砚',
    );
  } finally {
    if (activeAutoController === controller) {
      activeAutoController = null;
      autoAuditRunningFloor.value = null;
    }
  }
}

function finishReplySettlement(completed: boolean): void {
  const shouldTrigger =
    completed &&
    generationActive &&
    !generationStopped &&
    penSettings.autoAuditEnabled &&
    !isPenApiRequestActive();

  waitingForBlacklist = false;
  waitingForTruncationContinue = false;
  generationActive = false;
  generationStopped = false;

  if (!shouldTrigger) return;

  clearSettleTimer();
  settleTimer = window.setTimeout(() => {
    settleTimer = null;
    void executeSettledAutoAudit();
  }, 450);
}

export function startAutoAuditWatcher(): void {
  if (watcherInstalled) return;
  const { eventSource, event_types } = stScript as Record<string, any>;
  if (typeof eventSource?.on !== 'function' || !event_types) return;

  const addHandler = (event: string | undefined, handler: (...args: any[]) => void) => {
    if (!event) return;
    eventSource.on(event, handler);
    boundHandlers.push({ event, handler });
  };

  addHandler(event_types.GENERATION_STARTED, (type: unknown, _options: unknown, dryRun: unknown) => {
    if (dryRun || isPenApiRequestActive()) return;
    const typeStr = typeof type === 'string' ? type.trim() : '';
    if (typeStr.toLowerCase() === 'quiet' || !isTrackedSlipGenerationType(typeStr)) {
      return;
    }
    waitingForBlacklist = false;
    waitingForTruncationContinue = false;
    generationActive = true;
    generationStopped = false;
    cancelActiveAutoAudit(false);
  });

  addHandler(event_types.GENERATION_STOPPED, () => {
    if (generationActive) {
      generationStopped = true;
    }
    cancelActiveAutoAudit(false);
  });

  addHandler(event_types.GENERATION_ENDED, () => {
    if (generationActive && !generationStopped) {
      const waitBlacklist = Boolean((extensionState as Record<string, any>)?.generateBlacklistRetry?.run);
      const waitTruncation = Boolean((extensionState as Record<string, any>)?.generateTruncationContinue?.run);
      if (waitBlacklist || waitTruncation) {
        waitingForBlacklist = waitBlacklist;
        waitingForTruncationContinue = waitTruncation;
        return;
      }
    }
    finishReplySettlement(true);
  });

  addHandler(GENERATE_BLACKLIST_SETTLED_EVENT, (completed: boolean) => {
    if (!waitingForBlacklist) return;
    waitingForBlacklist = false;
    if (!completed) {
      finishReplySettlement(false);
      return;
    }
    if (
      waitingForTruncationContinue ||
      Boolean((extensionState as Record<string, any>)?.generateTruncationContinue?.run)
    ) {
      waitingForTruncationContinue = true;
      return;
    }
    finishReplySettlement(true);
  });

  addHandler(GENERATE_TRUNCATION_CONTINUE_SETTLED_EVENT, (completed: boolean) => {
    if (!waitingForTruncationContinue) return;
    waitingForTruncationContinue = false;
    if (!completed) {
      finishReplySettlement(false);
      return;
    }
    if (
      waitingForBlacklist ||
      Boolean((extensionState as Record<string, any>)?.generateBlacklistRetry?.run)
    ) {
      return;
    }
    finishReplySettlement(true);
  });

  addHandler(event_types.CHAT_CHANGED, () => {
    finishReplySettlement(false);
    cancelActiveAutoAudit(false);
  });

  watcherInstalled = true;
}

export function stopAutoAuditWatcher(): void {
  cancelActiveAutoAudit(false);
  const { eventSource } = stScript as Record<string, any>;
  for (const entry of boundHandlers) {
    eventSource?.removeListener?.(entry.event, entry.handler);
  }
  boundHandlers.length = 0;
  watcherInstalled = false;
  generationActive = false;
  generationStopped = false;
  waitingForBlacklist = false;
  waitingForTruncationContinue = false;
}
