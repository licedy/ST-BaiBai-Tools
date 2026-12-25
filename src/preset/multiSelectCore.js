// 预设条目多选模式纯逻辑核心（批量拖拽落位、批量分组聚拢、Shift 连续区间选）
// 无 SillyTavern 运行时或 DOM 依赖，便于独立单元测试。

function orderSelectedPromptIdsByModel(model, selectedIdSet) {
    if (!model || !Array.isArray(model.items) || !(selectedIdSet instanceof Set) || selectedIdSet.size === 0) {
        return [];
    }

    const ordered = [];
    const seen = new Set();

    for (const item of model.items) {
        if (item?.type === 'prompt') {
            if (selectedIdSet.has(item.id) && !seen.has(item.id)) {
                seen.add(item.id);
                ordered.push(item.id);
            }
            continue;
        }

        if (item?.type === 'group' && Array.isArray(item.children)) {
            for (const child of item.children) {
                if (child?.type === 'prompt' && selectedIdSet.has(child.id) && !seen.has(child.id)) {
                    seen.add(child.id);
                    ordered.push(child.id);
                }
            }
        }
    }

    return ordered;
}

function computeRangeSelectionIds(orderedIds, anchorId, targetId) {
    if (!Array.isArray(orderedIds) || !targetId) {
        return targetId ? [targetId] : [];
    }

    const targetIndex = orderedIds.indexOf(targetId);
    if (targetIndex < 0) {
        return [targetId];
    }

    const anchorIndex = anchorId ? orderedIds.indexOf(anchorId) : -1;
    if (anchorIndex < 0) {
        return [targetId];
    }

    const from = Math.min(anchorIndex, targetIndex);
    const to = Math.max(anchorIndex, targetIndex);
    return orderedIds.slice(from, to + 1);
}

function extractPromptItemsInOrder(model, promptIds) {
    if (!Array.isArray(model?.items) || !Array.isArray(promptIds) || promptIds.length === 0) {
        return [];
    }

    const idSet = new Set(promptIds.filter(Boolean));
    if (idSet.size === 0) {
        return [];
    }

    const extractedById = new Map();

    for (let i = model.items.length - 1; i >= 0; i -= 1) {
        const item = model.items[i];

        if (item?.type === 'prompt' && idSet.has(item.id)) {
            extractedById.set(item.id, item);
            model.items.splice(i, 1);
            continue;
        }

        if (item?.type === 'group' && Array.isArray(item.children)) {
            let groupChanged = false;
            for (let j = item.children.length - 1; j >= 0; j -= 1) {
                const child = item.children[j];
                if (child?.type === 'prompt' && idSet.has(child.id)) {
                    extractedById.set(child.id, child);
                    item.children.splice(j, 1);
                    groupChanged = true;
                }
            }
            if (groupChanged) {
                item.count = item.children.length;
            }
        }
    }

    const orderedItems = [];
    for (const id of promptIds) {
        const found = extractedById.get(id);
        if (found) {
            orderedItems.push(found);
            extractedById.delete(id);
        }
    }
    return orderedItems;
}

function getDefaultTopLevelContentStartIndex(model) {
    if (!Array.isArray(model?.items)) {
        return 0;
    }

    let index = 0;
    while (index < model.items.length) {
        const type = model.items[index]?.type;
        if (type !== 'header' && type !== 'global-library' && type !== 'favorites' && type !== 'separator') {
            break;
        }
        index += 1;
    }
    return index;
}

function snapshotModelPromptOrderAndGroups(model) {
    const order = [];
    const assignments = {};

    for (const item of model?.items ?? []) {
        if (item?.type === 'prompt' && item.id) {
            order.push(item.id);
            assignments[item.id] = null;
            continue;
        }
        if (item?.type === 'group' && Array.isArray(item.children)) {
            for (const child of item.children) {
                if (child?.type === 'prompt' && child.id) {
                    order.push(child.id);
                    assignments[child.id] = item.groupId ?? null;
                }
            }
        }
    }

    return { order, assignments };
}

function areSnapshotsIdentical(before, after) {
    if (before.order.length !== after.order.length) {
        return false;
    }
    for (let i = 0; i < before.order.length; i += 1) {
        if (before.order[i] !== after.order[i]) {
            return false;
        }
    }
    const keys = new Set([...Object.keys(before.assignments), ...Object.keys(after.assignments)]);
    for (const key of keys) {
        if ((before.assignments[key] ?? null) !== (after.assignments[key] ?? null)) {
            return false;
        }
    }
    return true;
}

function movePromptBatchToTopLevelIndex(model, promptIds, targetIndex, { minIndex = null } = {}) {
    if (!Array.isArray(model?.items) || !Array.isArray(promptIds) || promptIds.length === 0) {
        return false;
    }

    const orderedIds = orderSelectedPromptIdsByModel(model, new Set(promptIds));
    if (orderedIds.length === 0) {
        return false;
    }

    const before = snapshotModelPromptOrderAndGroups(model);
    const extracted = extractPromptItemsInOrder(model, orderedIds);
    if (extracted.length === 0) {
        return false;
    }

    for (const item of extracted) {
        item.groupId = null;
    }

    const floorIndex = Number.isFinite(minIndex) ? minIndex : getDefaultTopLevelContentStartIndex(model);
    const clampedIndex = Math.max(floorIndex, Math.min(Number(targetIndex) || floorIndex, model.items.length));
    model.items.splice(clampedIndex, 0, ...extracted);

    const after = snapshotModelPromptOrderAndGroups(model);
    return !areSnapshotsIdentical(before, after);
}

function movePromptBatchToGroupIndex(model, promptIds, targetGroupId, targetIndex) {
    if (!Array.isArray(model?.items) || !Array.isArray(promptIds) || promptIds.length === 0 || !targetGroupId) {
        return false;
    }

    const groupItem = model.items.find(item => item?.type === 'group' && item.groupId === targetGroupId);
    if (!groupItem) {
        return false;
    }

    const orderedIds = orderSelectedPromptIdsByModel(model, new Set(promptIds));
    if (orderedIds.length === 0) {
        return false;
    }

    const before = snapshotModelPromptOrderAndGroups(model);
    const extracted = extractPromptItemsInOrder(model, orderedIds);
    if (extracted.length === 0) {
        return false;
    }

    for (const item of extracted) {
        item.groupId = targetGroupId;
    }

    groupItem.children = Array.isArray(groupItem.children) ? groupItem.children : [];
    const clampedIndex = Math.max(0, Math.min(Number(targetIndex) || 0, groupItem.children.length));
    groupItem.children.splice(clampedIndex, 0, ...extracted);
    groupItem.count = groupItem.children.length;

    const after = snapshotModelPromptOrderAndGroups(model);
    return !areSnapshotsIdentical(before, after);
}

function assignPromptBatchToGroupInOrder({
    orderIds,
    groupState,
    selectedIds,
    targetGroupId = null,
    createGroup = null,
} = {}) {
    const validOrderIds = Array.isArray(orderIds) ? orderIds.filter(Boolean) : [];
    const selectedSet = new Set(Array.isArray(selectedIds) ? selectedIds.filter(Boolean) : []);
    const orderedSelected = validOrderIds.filter(id => selectedSet.has(id));

    if (orderedSelected.length === 0) {
        return { changed: false, nextOrderIds: validOrderIds, targetGroupId: null };
    }

    const nextGroups = Array.isArray(groupState?.groups)
        ? groupState.groups.map(group => ({ ...group }))
        : [];
    const nextPrompts = groupState?.prompts && typeof groupState.prompts === 'object'
        ? { ...groupState.prompts }
        : {};

    let resolvedGroupId = targetGroupId || null;

    if (createGroup?.id && createGroup?.name) {
        resolvedGroupId = createGroup.id;
        nextGroups.push({
            id: createGroup.id,
            name: String(createGroup.name).trim(),
            order: nextGroups.length,
            collapsed: Boolean(createGroup.collapsed ?? false),
            enabled: createGroup.enabled !== false,
        });
    }

    let nextOrderIds = [...validOrderIds];

    if (resolvedGroupId) {
        const remaining = validOrderIds.filter(id => !selectedSet.has(id));

        if (createGroup?.id) {
            // 新建分组：把选中的条目按原相对顺序聚拢到第一个被选条目所在位置
            const firstSelectedIndex = validOrderIds.indexOf(orderedSelected[0]);
            let insertAt = 0;
            for (let i = 0; i < firstSelectedIndex; i += 1) {
                if (!selectedSet.has(validOrderIds[i])) {
                    insertAt += 1;
                }
            }
            nextOrderIds = [
                ...remaining.slice(0, insertAt),
                ...orderedSelected,
                ...remaining.slice(insertAt),
            ];
        } else {
            // 移入已有分组：紧接在该分组最后一个现有成员之后，保证组内成员在 prompt_order 中连续
            let lastTargetMemberIndex = -1;
            for (let i = 0; i < remaining.length; i += 1) {
                if (nextPrompts[remaining[i]]?.groupId === resolvedGroupId) {
                    lastTargetMemberIndex = i;
                }
            }

            if (lastTargetMemberIndex >= 0) {
                const insertAt = lastTargetMemberIndex + 1;
                nextOrderIds = [
                    ...remaining.slice(0, insertAt),
                    ...orderedSelected,
                    ...remaining.slice(insertAt),
                ];
            } else {
                // 目标分组之前全部成员都在本次选中集合里：聚拢到第一个原目标成员（或首个选中项）位置
                const firstAnchorId = orderedSelected.find(id => nextPrompts[id]?.groupId === resolvedGroupId) || orderedSelected[0];
                const anchorIndex = validOrderIds.indexOf(firstAnchorId);
                let insertAt = 0;
                for (let i = 0; i < anchorIndex; i += 1) {
                    if (!selectedSet.has(validOrderIds[i])) {
                        insertAt += 1;
                    }
                }
                nextOrderIds = [
                    ...remaining.slice(0, insertAt),
                    ...orderedSelected,
                    ...remaining.slice(insertAt),
                ];
            }
        }

        for (const promptId of orderedSelected) {
            nextPrompts[promptId] = { groupId: resolvedGroupId };
        }
    } else {
        // 移出分组（变回独立条目）：清除这些条目的 groupId，并将原所属分组内剩余成员整理连续
        for (const promptId of orderedSelected) {
            delete nextPrompts[promptId];
        }

        // 重排以匹配分组展示顺序（组内剩余成员紧靠一起，移出的条目保持相对位置不拆裂原分组）
        const emittedGroups = new Set();
        const rebuiltOrder = [];
        for (const promptId of validOrderIds) {
            const gid = nextPrompts[promptId]?.groupId || null;
            if (!gid) {
                rebuiltOrder.push(promptId);
                continue;
            }
            if (emittedGroups.has(gid)) {
                continue;
            }
            emittedGroups.add(gid);
            for (const candidateId of validOrderIds) {
                if (nextPrompts[candidateId]?.groupId === gid) {
                    rebuiltOrder.push(candidateId);
                }
            }
        }
        nextOrderIds = rebuiltOrder;
    }

    // 清理空分组
    const usedGroupIds = new Set(
        Object.values(nextPrompts)
            .map(meta => meta?.groupId)
            .filter(Boolean),
    );
    const prunedGroups = nextGroups.filter(group => usedGroupIds.has(group.id));

    return {
        changed: true,
        nextOrderIds,
        nextGroups: prunedGroups,
        nextPrompts,
        targetGroupId: resolvedGroupId,
    };
}

function computeUninsertedPromptOptions({ prompts = [], promptOrder = [] } = {}) {
    const insertedIds = new Set();

    if (Array.isArray(promptOrder)) {
        for (const entry of promptOrder) {
            const id = String(entry?.identifier || '').trim();
            if (id) {
                insertedIds.add(id);
            }
        }
    }

    const seenIds = new Set();
    const uninserted = [];

    if (Array.isArray(prompts)) {
        for (const prompt of prompts) {
            const identifier = String(prompt?.identifier || '').trim();
            if (!identifier || insertedIds.has(identifier) || seenIds.has(identifier)) {
                continue;
            }
            seenIds.add(identifier);
            const rawName = typeof prompt?.name === 'string' ? prompt.name.trim() : '';
            uninserted.push({
                identifier,
                name: rawName || identifier,
            });
        }
    }

    uninserted.sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
    return uninserted;
}

export {
    assignPromptBatchToGroupInOrder,
    computeRangeSelectionIds,
    computeUninsertedPromptOptions,
    movePromptBatchToGroupIndex,
    movePromptBatchToTopLevelIndex,
    orderSelectedPromptIdsByModel,
};
