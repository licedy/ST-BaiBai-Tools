/**
 * 预设全局库跨端同步合并纯逻辑（无 DOM / 宿主副作用，便于单元测试）：
 * 比较酒馆配置文件（settings.json）、本机 IndexedDB 与历史 localStorage 三份快照，
 * 在保护旧设备数据不丢失的前提下选出最新有效快照，并判断是否需要回填到酒馆配置或本地库。
 */

function countLibraryEntries(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') {
        return { itemCount: 0, groupCount: 0, hasContent: false };
    }
    const itemCount = Array.isArray(snapshot.items) ? snapshot.items.length : 0;
    const groupCount = Array.isArray(snapshot.groups) ? snapshot.groups.length : 0;
    return {
        itemCount,
        groupCount,
        hasContent: itemCount > 0 || groupCount > 0,
    };
}

function getSnapshotTimestamp(snapshot) {
    const raw = Number(snapshot?.updatedAt || 0);
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function isExplicitClearSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') {
        return false;
    }
    const { hasContent } = countLibraryEntries(snapshot);
    return !hasContent && snapshot.explicitClear === true && getSnapshotTimestamp(snapshot) > 0;
}

function isValidLibrarySnapshot(snapshot) {
    return Boolean(
        snapshot
        && typeof snapshot === 'object'
        && (Array.isArray(snapshot.items) || Array.isArray(snapshot.groups)),
    );
}

function pickBestGlobalLibrarySnapshot({
    settingsData = null,
    indexedDbData = null,
    localStorageData = null,
} = {}) {
    const candidates = [
        { source: 'settings', data: settingsData, priority: 3 },
        { source: 'indexedDb', data: indexedDbData, priority: 2 },
        { source: 'localStorage', data: localStorageData, priority: 1 },
    ]
        .filter(entry => isValidLibrarySnapshot(entry.data))
        .map((entry) => {
            const counts = countLibraryEntries(entry.data);
            return {
                ...entry,
                ...counts,
                updatedAt: getSnapshotTimestamp(entry.data),
                explicitClear: isExplicitClearSnapshot(entry.data),
            };
        });

    if (candidates.length === 0) {
        return {
            exists: false,
            source: null,
            value: null,
            needsSettingsBackfill: false,
            needsIndexedDbBackfill: false,
        };
    }

    // 优先筛选有实质内容或带明确清空时间戳的候选，避免历史空白占位覆盖已有条目
    const meaningful = candidates.filter(entry => entry.hasContent || entry.explicitClear);
    const pool = meaningful.length > 0 ? meaningful : candidates;

    pool.sort((a, b) => {
        // 两者都有明确 updatedAt 时，严格按时间最新者胜出（支持跨端主动清空同步）
        if (a.updatedAt > 0 && b.updatedAt > 0 && a.updatedAt !== b.updatedAt) {
            return b.updatedAt - a.updatedAt;
        }

        // 若一方有内容而另一方只是无时间戳的空对象，优先保住有内容的一方
        if (a.hasContent !== b.hasContent) {
            if (a.explicitClear && a.updatedAt > b.updatedAt) {
                return -1;
            }
            if (b.explicitClear && b.updatedAt > a.updatedAt) {
                return 1;
            }
            return a.hasContent ? -1 : 1;
        }

        // 都有内容时：带有效时间戳的优先于旧无时间戳快照
        if (a.updatedAt !== b.updatedAt) {
            return b.updatedAt - a.updatedAt;
        }

        // 都没有时间戳时：条目+分组总数更多者优先，再按 settings > indexedDb > localStorage
        const totalA = a.itemCount + a.groupCount;
        const totalB = b.itemCount + b.groupCount;
        if (totalA !== totalB) {
            return totalB - totalA;
        }

        return b.priority - a.priority;
    });

    const winner = pool[0];
    const settingsEntry = candidates.find(entry => entry.source === 'settings') || null;
    const indexedDbEntry = candidates.find(entry => entry.source === 'indexedDb') || null;

    const needsSettingsBackfill = Boolean(
        winner.source !== 'settings'
        && (
            !settingsEntry
            || (winner.hasContent && !settingsEntry.hasContent)
            || (winner.updatedAt > settingsEntry.updatedAt)
            || (winner.hasContent && settingsEntry.updatedAt === 0 && winner.itemCount + winner.groupCount > settingsEntry.itemCount + settingsEntry.groupCount)
        ),
    );

    const needsIndexedDbBackfill = Boolean(
        winner.source !== 'indexedDb'
        && (
            !indexedDbEntry
            || (winner.hasContent && !indexedDbEntry.hasContent)
            || (winner.updatedAt > indexedDbEntry.updatedAt)
            || (winner.explicitClear && indexedDbEntry.hasContent)
        ),
    );

    return {
        exists: true,
        source: winner.source,
        value: winner.data,
        needsSettingsBackfill,
        needsIndexedDbBackfill,
    };
}

function isValidBaselineSnapshot(snapshot) {
    return Boolean(
        snapshot
        && typeof snapshot === 'object'
        && Array.isArray(snapshot.entries)
        && snapshot.entries.length > 0,
    );
}

function getBaselineSnapshotFreshness(snapshot) {
    const capturedAt = Number(snapshot?.capturedAt || 0);
    const lastUsedAt = Number(snapshot?.lastUsedAt || 0);
    return {
        capturedAt: Number.isFinite(capturedAt) && capturedAt > 0 ? capturedAt : 0,
        lastUsedAt: Number.isFinite(lastUsedAt) && lastUsedAt > 0 ? lastUsedAt : 0,
        isCompact: Boolean(snapshot?.compact),
    };
}

function pickPreferredBaselineSnapshot(existing, incoming) {
    if (!existing) {
        return incoming;
    }
    if (!incoming) {
        return existing;
    }

    const a = getBaselineSnapshotFreshness(existing);
    const b = getBaselineSnapshotFreshness(incoming);

    // 若两份留底的记录时间不同，取更新时间较新的一份（兼容用户在某端手动重设底子）
    if (a.capturedAt !== b.capturedAt) {
        return b.capturedAt > a.capturedAt ? incoming : existing;
    }

    if (a.lastUsedAt !== b.lastUsedAt) {
        return b.lastUsedAt > a.lastUsedAt ? incoming : existing;
    }

    // 同一时间记录时优先精简指纹版
    if (a.isCompact !== b.isCompact) {
        return b.isCompact ? incoming : existing;
    }

    return existing;
}

function mergePresetUpgradeBaselinesMaps({
    settingsMap = null,
    indexedDbMap = null,
    localStorageMap = null,
    compactFn = snapshot => snapshot,
    maxCount = 40,
} = {}) {
    const normalizeRawMap = (raw) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return {};
        }
        const out = {};
        for (const [name, snapshot] of Object.entries(raw)) {
            const key = String(name || '').trim();
            if (!key || !isValidBaselineSnapshot(snapshot)) {
                continue;
            }
            out[key] = snapshot;
        }
        return out;
    };

    const settingsNormalized = normalizeRawMap(settingsMap);
    const idbNormalized = normalizeRawMap(indexedDbMap);
    const lsNormalized = normalizeRawMap(localStorageMap);

    const allKeys = new Set([
        ...Object.keys(settingsNormalized),
        ...Object.keys(idbNormalized),
        ...Object.keys(lsNormalized),
    ]);

    if (allKeys.size === 0) {
        return {
            exists: false,
            mergedMap: {},
            presetCount: 0,
            needsSettingsBackfill: false,
            needsIndexedDbBackfill: false,
        };
    }

    const combined = {};
    for (const key of allKeys) {
        let winner = null;
        if (settingsNormalized[key]) {
            winner = pickPreferredBaselineSnapshot(winner, settingsNormalized[key]);
        }
        if (idbNormalized[key]) {
            winner = pickPreferredBaselineSnapshot(winner, idbNormalized[key]);
        }
        if (lsNormalized[key]) {
            winner = pickPreferredBaselineSnapshot(winner, lsNormalized[key]);
        }
        if (winner) {
            const compacted = compactFn(winner, key);
            if (isValidBaselineSnapshot(compacted)) {
                combined[key] = compacted;
            }
        }
    }

    let entries = Object.entries(combined);
    const limit = Math.max(1, Number(maxCount || 40));
    if (entries.length > limit) {
        entries.sort((a, b) => {
            const timeA = Number(a[1]?.lastUsedAt || a[1]?.capturedAt || 0);
            const timeB = Number(b[1]?.lastUsedAt || b[1]?.capturedAt || 0);
            return timeB - timeA;
        });
        entries = entries.slice(0, limit);
    }

    const mergedMap = {};
    for (const [key, value] of entries) {
        mergedMap[key] = value;
    }

    const needsBackfillInto = (targetNormalized) => {
        const targetKeys = Object.keys(targetNormalized);
        if (targetKeys.length !== entries.length) {
            return true;
        }
        for (const [key, mergedSnapshot] of entries) {
            const existing = targetNormalized[key];
            if (!existing) {
                return true;
            }
            if (!existing.compact) {
                return true;
            }
            const existingTime = Number(existing.capturedAt || 0);
            const mergedTime = Number(mergedSnapshot.capturedAt || 0);
            if (mergedTime !== existingTime) {
                return true;
            }
        }
        return false;
    };

    return {
        exists: entries.length > 0,
        mergedMap,
        presetCount: entries.length,
        needsSettingsBackfill: entries.length > 0 && needsBackfillInto(settingsNormalized),
        needsIndexedDbBackfill: entries.length > 0 && needsBackfillInto(idbNormalized),
    };
}

export {
    countLibraryEntries,
    getSnapshotTimestamp,
    isExplicitClearSnapshot,
    isValidBaselineSnapshot,
    isValidLibrarySnapshot,
    mergePresetUpgradeBaselinesMaps,
    pickBestGlobalLibrarySnapshot,
};
