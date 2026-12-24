// 柏宝砚「审读历史记录」本机大仓库（IndexedDB 持久化，零占用 10MB localStorage 与跨端 settings.json）
// 支持：
// 1. 保存最近 N 次（默认 10 次）完整审读过程（模型推理 <think>、逐段裁决、原文与修订稿）；
// 2. 防手滑返回/关闭丢失：随时一键把某次历史记录恢复回「对照审阅」界面继续应用；
// 3. 后台静默自动应用兜底：记录应用前后的楼层文本，支持一键撤回还原审读前原稿。

import type { AuditSegmentVerdict } from '@pen/api/fullAudit';
import type { RewriteChange } from '@pen/api/rewrite';
import { penSettings, type AuditExecutionMode } from '@pen/api/settings';
import { ref } from 'vue';

export type AuditHistorySource = 'manual' | 'auto-confirm' | 'auto-silent';

export interface AuditHistoryRecord {
  id: string;
  createdAt: number;
  source: AuditHistorySource;
  auditMode?: AuditExecutionMode;
  chatId: string;
  floor: number;
  swipeId: number;
  speaker: string;
  detectedModel: string;
  detectedPreset: string;
  channelLabel: string;
  profileId: string;
  profileName: string;
  matchedKeyword: string;
  auditedCount: number;
  passedCount: number;
  changedCount: number;
  allPassed: boolean;
  /** 审读前的原始楼层全文 */
  originalFloorText: string;
  /** 已写入楼层后的全文（手动应用或静默自动应用后记录，供一键撤回校验） */
  appliedFloorText: string;
  /** 是否已被撤回还原 */
  reverted: boolean;
  changes: RewriteChange[];
  verdicts: AuditSegmentVerdict[];
  rawOutput: string;
}

const DB_NAME = 'baibai-pen-db';
const DB_VERSION = 1;
const STORE_NAME = 'audit-history';
const LIST_KEY = 'records-v1';

export const auditHistoryList = ref<AuditHistoryRecord[]>([]);

let initialized = false;
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openHistoryDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise(resolve => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function readStoredRecords(): Promise<AuditHistoryRecord[]> {
  const db = await openHistoryDb();
  if (!db) return [];
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(LIST_KEY);
      req.onsuccess = () => {
        const list = Array.isArray(req.result) ? (req.result as AuditHistoryRecord[]) : [];
        resolve(list);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function writeStoredRecords(records: AuditHistoryRecord[]): Promise<void> {
  const db = await openHistoryDb();
  if (!db) return;
  const plain = JSON.parse(JSON.stringify(records));
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(plain, LIST_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function initializeAuditHistory(): Promise<void> {
  if (initialized) return;
  initialized = true;
  const loaded = await readStoredRecords();
  const limit = Math.max(3, Math.min(30, penSettings.auditHistoryLimit || 10));
  auditHistoryList.value = loaded.slice(0, limit);
}

export async function appendAuditHistoryRecord(
  payload: Omit<AuditHistoryRecord, 'id' | 'createdAt' | 'reverted'>,
): Promise<AuditHistoryRecord> {
  await initializeAuditHistory();
  const record: AuditHistoryRecord = {
    ...JSON.parse(JSON.stringify(payload)),
    id: `ah-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
    reverted: false,
  };
  const limit = Math.max(3, Math.min(30, penSettings.auditHistoryLimit || 10));
  // 若同一聊天同一楼层同一原文已有未应用的重复手动草稿，替换掉最顶上一条同源旧草稿避免刷屏
  const filtered = auditHistoryList.value.filter(
    item =>
      !(
        item.chatId === record.chatId &&
        item.floor === record.floor &&
        item.originalFloorText === record.originalFloorText &&
        !item.appliedFloorText &&
        !record.appliedFloorText
      ),
  );
  const next = [record, ...filtered].slice(0, limit);
  auditHistoryList.value = next;
  await writeStoredRecords(next);
  return record;
}

export async function markAuditHistoryApplied(
  recordId: string,
  appliedFloorText: string,
): Promise<void> {
  if (!recordId) return;
  await initializeAuditHistory();
  const target = auditHistoryList.value.find(item => item.id === recordId);
  if (!target) return;
  target.appliedFloorText = appliedFloorText;
  target.reverted = false;
  await writeStoredRecords(auditHistoryList.value);
}

export async function markAuditHistoryReverted(recordId: string): Promise<void> {
  if (!recordId) return;
  await initializeAuditHistory();
  const target = auditHistoryList.value.find(item => item.id === recordId);
  if (!target) return;
  target.reverted = true;
  await writeStoredRecords(auditHistoryList.value);
}

export async function removeAuditHistoryRecord(recordId: string): Promise<void> {
  await initializeAuditHistory();
  auditHistoryList.value = auditHistoryList.value.filter(item => item.id !== recordId);
  await writeStoredRecords(auditHistoryList.value);
}

export async function clearAuditHistoryRecords(): Promise<void> {
  await initializeAuditHistory();
  auditHistoryList.value = [];
  await writeStoredRecords([]);
}

export async function trimAuditHistoryToLimit(limit: number): Promise<void> {
  await initializeAuditHistory();
  const safe = Math.max(3, Math.min(30, Math.round(limit) || 10));
  if (auditHistoryList.value.length > safe) {
    auditHistoryList.value = auditHistoryList.value.slice(0, safe);
    await writeStoredRecords(auditHistoryList.value);
  }
}
