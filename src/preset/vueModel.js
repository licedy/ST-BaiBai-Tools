import { t } from '@sillytavern/scripts/i18n';
import { promptManager } from '@sillytavern/scripts/openai';
import { callGenericPopup, POPUP_TYPE } from '@sillytavern/scripts/popup';
import { escapeHtml, uuidv4 } from '@sillytavern/scripts/utils';
import { syncPresetPromptAppendSelect } from './appendSelectFilter.js';
import { FORCE_TOGGLE_PROMPTS, PRESET_GROUP_DELETE_CHOICE_KEEP_ITEMS, PRESET_GROUP_DELETE_CHOICE_WITH_ITEMS, PRESET_PROMPT_DELETE_CHOICE_DELETE, PRESET_PROMPT_DELETE_CHOICE_DETACH, refreshPromptManagerTokensDebounced } from './constants.js';
import { addPresetPromptsBatchToGlobalLibrary, scheduleRecordCurrentPresetGlobalLibraryPlacements } from './globalLibrary.js';
import { getCurrentPresetPromptOrderIds, getPresetPromptGroupState, normalizePresetPromptGroupState, savePresetPromptGroupSettings } from './groupState.js';
import { deletePresetPromptEntriesBatch, detachPresetPromptEntriesBatch } from './listActions.js';
import { assignPromptBatchToGroupInOrder, computeRangeSelectionIds, orderSelectedPromptIdsByModel } from './multiSelectCore.js';
import { markOpenAiPresetSavePending, markPresetPromptServiceSettingsSavePending, removeUnusedPresetPromptGroups, updatePresetVuePromptItemEnabled } from './pendingChanges.js';
import { closePresetVuePromptSearch, getPresetVuePromptSearchView, isPresetVuePromptSearchFiltering, isPresetVuePromptSearchOpen, togglePresetVuePromptSearchGroupCollapsed } from './search.js';
import { updatePresetEffectiveTokenHeaderDisplay } from './switchFast.js';
import { clearPresetVuePromptGroupBodyUnmountTimer, getPresetVuePromptListManagerState, runPresetVuePromptBodyHeightTransition, schedulePresetVuePromptGroupBodyUnmount, setPresetVuePromptGroupBodyMounted, syncPresetVuePromptListManagerState } from './vueList.js';
import { isPresetPromptDeleteOrDetachAllowed } from './vueRender.js';

async function startPresetVuePromptGroupRangeSelection(model, { startId = null } = {}) {
    exitPresetVuePromptMultiSelectMode(model);
    const promptIds = getPresetVuePromptFlatIds(model);

    if (promptIds.length === 0) {
        toastr.warning(t`没有可用于分组的预设条目。`);
        return;
    }

    if (startId && !promptIds.includes(startId)) {
        toastr.warning(t`不能将这个预设条目作为分组起点。`);
        return;
    }

    // 选分组范围要看完整列表,搜索开着就先退出;从某个条目发起时让它停在原处。
    if (isPresetVuePromptSearchOpen(model)) {
        closePresetVuePromptSearch({ revealPromptId: startId });
    }

    model.rangeSelection = {
        active: true,
        name: '',
        startId,
        endId: null,
        hoverId: startId,
    };
    getPresetVuePromptListManagerState().dragSnapshot = null;
    toastr.info(startId ? t`请选择分组的结束条目。` : t`请选择分组的起始条目。`);
}

function cancelPresetVuePromptGroupRangeSelection(model) {
    if (!model) {
        return;
    }

    model.rangeSelection = {
        active: false,
        name: '',
        startId: null,
        endId: null,
        hoverId: null,
    };
}

function handlePresetVuePromptRangeSelectionClick(model, item, event) {
    if (!model?.rangeSelection?.active || item?.type !== 'prompt') {
        return;
    }

    event.preventDefault?.();
    event.stopPropagation?.();
    event.stopImmediatePropagation?.();

    if (model.rangeSelection.endId) {
        return;
    }

    if (!model.rangeSelection.startId) {
        model.rangeSelection.startId = item.id;
        model.rangeSelection.hoverId = item.id;
        toastr.info(t`请选择分组的结束条目。`);
        return;
    }

    if (model.rangeSelection.startId === item.id && !model.rangeSelection.endId) {
        model.rangeSelection.startId = null;
        model.rangeSelection.hoverId = null;
        toastr.info(t`已取消起点选择，请重新选择分组的起始条目。`);
        return;
    }

    model.rangeSelection.endId = item.id;
    void finishPresetVuePromptGroupRangeSelection(model);
}

function updatePresetVuePromptRangeSelectionHover(model, item) {
    if (!model?.rangeSelection?.active || !model.rangeSelection.startId || model.rangeSelection.endId || item?.type !== 'prompt') {
        return;
    }

    model.rangeSelection.hoverId = item.id;
}

async function finishPresetVuePromptGroupRangeSelection(model) {
    const rangeIds = getPresetVuePromptRangeIds(model);

    if (rangeIds.length === 0) {
        toastr.warning(t`没有选中可分组的预设条目。`);
        cancelPresetVuePromptGroupRangeSelection(model);
        return;
    }

    const name = await callGenericPopup(t`预设分组名称`, POPUP_TYPE.INPUT, model.rangeSelection?.name || '', {
        okButton: t`创建分组`,
        cancelButton: t`取消`,
    });

    if (!model?.rangeSelection?.active) {
        return;
    }

    if (typeof name !== 'string') {
        model.rangeSelection.endId = null;
        return;
    }

    const trimmedName = name.trim();

    if (!trimmedName) {
        toastr.warning(t`分组名称不能为空。`);
        model.rangeSelection.endId = null;
        return;
    }

    const groupState = getPresetPromptGroupState();
    normalizePresetPromptGroupState(groupState, new Set(getPresetVuePromptFlatIds(model)));
    const groupId = uuidv4();
    model.rangeSelection.name = trimmedName;
    groupState.groups.push({
        id: groupId,
        name: trimmedName,
        order: groupState.groups.length,
        collapsed: true,
        enabled: true,
    });

    for (const promptId of rangeIds) {
        groupState.prompts[promptId] = { groupId };
    }

    removeUnusedPresetPromptGroups(groupState);
    getPresetVuePromptListManagerState().dragSnapshot = null;
    cancelPresetVuePromptGroupRangeSelection(model);
    savePresetPromptGroupSettings();
    syncPresetVuePromptListManagerState();
}

function getPresetVuePromptFlatIds(model = getPresetVuePromptListManagerState().state) {
    const seenPromptIds = new Set();
    const promptIds = [];

    for (const item of getPresetVuePromptItemsFromModel(model)) {
        if (!item?.id || seenPromptIds.has(item.id)) {
            continue;
        }

        seenPromptIds.add(item.id);
        promptIds.push(item.id);
    }

    return promptIds;
}

function getPresetVuePromptItemsFromModel(
    model = getPresetVuePromptListManagerState().state,
    { includeFavoriteMirrors = false } = {},
) {
    const promptItems = [];

    for (const item of model?.items ?? []) {
        if (item?.type === 'prompt') {
            promptItems.push(item);
            continue;
        }

        if (item?.type === 'favorites') {
            if (includeFavoriteMirrors) {
                promptItems.push(...(item.children ?? []).filter(child => child?.type === 'prompt'));
            }
            continue;
        }

        if (item?.type === 'global-library') {
            continue;
        }

        if (item?.type === 'group') {
            promptItems.push(...(item.children ?? []).filter(child => child?.type === 'prompt'));
        }
    }

    return promptItems;
}

function sanitizePresetVuePromptListModel(model) {
    if (!Array.isArray(model?.items)) {
        return false;
    }

    const nextItems = [];
    const seenPromptIds = new Set();
    const seenStaticIds = new Set();
    const groupById = new Map();
    let changed = false;

    const pushPromptOnce = (promptItem, targetItems, groupId = null) => {
        if (!promptItem?.id || promptItem.type !== 'prompt') {
            changed = true;
            return;
        }

        if (seenPromptIds.has(promptItem.id)) {
            changed = true;
            return;
        }

        seenPromptIds.add(promptItem.id);
        if ((promptItem.groupId ?? null) !== (groupId ?? null)) {
            promptItem.groupId = groupId ?? null;
            changed = true;
        }
        targetItems.push(promptItem);
    };

    for (const item of model.items) {
        if (
            item?.type === 'header'
            || item?.type === 'separator'
            || item?.type === 'global-library'
            || item?.type === 'favorites'
        ) {
            if (seenStaticIds.has(item.type)) {
                changed = true;
                continue;
            }

            seenStaticIds.add(item.type);
            nextItems.push(item);
            continue;
        }

        if (item?.type === 'prompt') {
            pushPromptOnce(item, nextItems, null);
            continue;
        }

        if (item?.type === 'group') {
            const children = Array.isArray(item.children) ? [...item.children] : [];

            if (!item.groupId) {
                changed = true;
                continue;
            }

            let groupItem = groupById.get(item.groupId);

            if (!groupItem) {
                groupItem = item;
                groupItem.children = [];
                groupById.set(item.groupId, groupItem);
                nextItems.push(groupItem);
            } else {
                changed = true;
            }

            for (const child of children) {
                pushPromptOnce(child, groupItem.children, item.groupId);
            }

            groupItem.count = groupItem.children.length;
            continue;
        }

        changed = true;
    }

    if (!changed && nextItems.length === model.items.length) {
        return false;
    }

    model.items = nextItems;
    return true;
}

function getPresetVuePromptRangeIds(model, { includeHover = false } = {}) {
    const selection = model?.rangeSelection;
    const rangeEndId = selection?.endId || (includeHover ? selection?.hoverId : null);

    if (!selection?.startId || !rangeEndId) {
        return [];
    }

    const ids = getPresetVuePromptFlatIds(model);
    const startIndex = ids.indexOf(selection.startId);
    const endIndex = ids.indexOf(rangeEndId);

    if (startIndex < 0 || endIndex < 0) {
        return [];
    }

    const from = Math.min(startIndex, endIndex);
    const to = Math.max(startIndex, endIndex);
    return ids.slice(from, to + 1);
}

function getPresetVuePromptRangeClasses(model, item) {
    const selection = model?.rangeSelection;

    if (!selection?.active || item?.type !== 'prompt') {
        return [];
    }

    const classes = ['bai-bai-preset-range-selectable'];

    if (selection.startId === item.id) {
        classes.push('bai-bai-preset-range-start');
    }

    if ((selection.endId || selection.hoverId) === item.id && selection.startId) {
        classes.push('bai-bai-preset-range-end');
    }

    const rangeIds = getPresetVuePromptRangeIds(model, { includeHover: true });

    if (rangeIds.includes(item.id)) {
        classes.push('bai-bai-preset-range-inside');
    }

    return classes;
}

function togglePresetVuePromptGroupCollapsed(groupId) {
    // 搜索过滤时分组是临时展开的,这里也只临时收起/展开结果里的这一组,不写回折叠设置,免得退出搜索后和原状态对不上。
    if (isPresetVuePromptSearchFiltering()) {
        togglePresetVuePromptSearchGroupCollapsed(groupId);
        return;
    }

    const groupState = getPresetPromptGroupState();
    const group = groupState.groups.find(group => group.id === groupId);

    if (!group) {
        return;
    }

    const manager = getPresetVuePromptListManagerState();
    const model = manager.state;
    const nextCollapsed = !group.collapsed;

    runPresetVuePromptBodyHeightTransition(groupId, !nextCollapsed, () => {
        if (!nextCollapsed) {
            clearPresetVuePromptGroupBodyUnmountTimer(manager, groupId);
            setPresetVuePromptGroupBodyMounted(model, groupId, true);
        }

        group.collapsed = nextCollapsed;
        const modelGroup = model?.items?.find(item => item?.type === 'group' && item.groupId === groupId);

        if (modelGroup) {
            modelGroup.collapsed = group.collapsed;

            if (modelGroup.group) {
                modelGroup.group.collapsed = group.collapsed;
            }
        }

        if (nextCollapsed) {
            schedulePresetVuePromptGroupBodyUnmount(groupId);
        }

        savePresetPromptGroupSettings();
    });
}

function togglePresetVuePromptGroupEnabled(groupId) {
    const manager = getPresetVuePromptListManagerState();
    const groupState = getPresetPromptGroupState();
    const group = groupState.groups.find(group => group.id === groupId);

    if (!group) {
        return;
    }

    group.enabled = group.enabled === false;
    const groupItem = manager.state?.items?.find(item => item?.type === 'group' && item.groupId === groupId);

    if (groupItem) {
        groupItem.enabled = group.enabled;

        if (groupItem.group) {
            groupItem.group.enabled = group.enabled;
        }
    }

    updatePresetEffectiveTokenHeaderDisplay();
    savePresetPromptGroupSettings();
    refreshPromptManagerTokensDebounced();
}

async function renamePresetVuePromptGroup(groupId) {
    const groupState = getPresetPromptGroupState();
    const group = groupState.groups.find(group => group.id === groupId);

    if (!group) {
        return;
    }

    const name = await callGenericPopup(t`预设分组名称`, POPUP_TYPE.INPUT, group.name || '', {
        okButton: t`保存`,
        cancelButton: t`取消`,
    });

    if (typeof name !== 'string') {
        return;
    }

    const trimmedName = name.trim();

    if (!trimmedName) {
        toastr.warning(t`分组名称不能为空。`);
        return;
    }

    group.name = trimmedName;
    savePresetPromptGroupSettings();
    syncPresetVuePromptListManagerState();
}

async function deletePresetVuePromptGroup(groupId) {
    const groupState = getPresetPromptGroupState();
    const group = groupState.groups.find(group => group.id === groupId);

    if (!group) {
        return;
    }

    const currentOrderIds = getCurrentPresetPromptOrderIds();
    const groupPromptIds = currentOrderIds.filter(promptId => groupState.prompts?.[promptId]?.groupId === groupId);
    const deletablePromptIds = [];
    const protectedPromptIds = [];

    for (const promptId of groupPromptIds) {
        const prompt = promptManager?.getPromptById?.(promptId);

        if (isPresetPromptDeleteOrDetachAllowed(prompt)) {
            deletablePromptIds.push(promptId);
        } else {
            protectedPromptIds.push(promptId);
        }
    }

    const groupName = escapeHtml(String(group.name || t`未命名分组`));
    const customButtons = [
        {
            text: t`保留条目`,
            icon: 'fa-folder-minus',
            result: PRESET_GROUP_DELETE_CHOICE_KEEP_ITEMS,
        },
    ];

    if (deletablePromptIds.length > 0) {
        customButtons.push({
            text: t`删除分组`,
            icon: 'fa-trash',
            result: PRESET_GROUP_DELETE_CHOICE_WITH_ITEMS,
            classes: ['caution'],
        });
    }

    const detailLine = deletablePromptIds.length > 0
        ? protectedPromptIds.length > 0
            ? t`「保留条目」仅删除分组；「删除分组」将连同彻底删除 ${deletablePromptIds.length} 条条目（${protectedPromptIds.length} 条系统条目自动保留）。`
            : t`「保留条目」仅删除分组，条目留在原位置；「删除分组」将连同彻底删除组内 ${deletablePromptIds.length} 条条目。`
        : t`仅删除分组，组内系统条目将保留在原位置。`;

    const choice = await callGenericPopup(
        `<div class="bai-bai-preset-group-delete-choice">
            <p>${t`删除预设分组`}「<strong>${groupName}</strong>」？</p>
            <p>${detailLine}</p>
        </div>`,
        POPUP_TYPE.TEXT,
        '',
        {
            okButton: false,
            cancelButton: t`取消`,
            customButtons,
        },
    );

    if (
        choice !== PRESET_GROUP_DELETE_CHOICE_KEEP_ITEMS
        && choice !== PRESET_GROUP_DELETE_CHOICE_WITH_ITEMS
    ) {
        return;
    }

    groupState.groups = groupState.groups.filter(item => item.id !== groupId);

    for (const [promptId, meta] of Object.entries(groupState.prompts ?? {})) {
        if (meta?.groupId === groupId) {
            delete groupState.prompts[promptId];
        }
    }

    if (choice === PRESET_GROUP_DELETE_CHOICE_WITH_ITEMS) {
        const { deletedIds } = await deletePresetPromptEntriesBatch(deletablePromptIds, {
            skipGroupCleanup: true,
            silent: true,
        });

        normalizePresetPromptGroupState(groupState, new Set(getCurrentPresetPromptOrderIds()));
        savePresetPromptGroupSettings();
        syncPresetVuePromptListManagerState();

        if (deletedIds.length > 0) {
            if (protectedPromptIds.length > 0) {
                toastr.success(t`已删除预设分组及 ${deletedIds.length} 条预设条目，${protectedPromptIds.length} 条系统受保护条目已保留在原位置。`);
            } else {
                toastr.success(t`已删除预设分组及 ${deletedIds.length} 条预设条目。`);
            }
        } else {
            toastr.success(t`已删除预设分组，条目已保留在原位置。`);
        }

        return;
    }

    normalizePresetPromptGroupState(groupState, new Set(getCurrentPresetPromptOrderIds()));
    savePresetPromptGroupSettings();
    syncPresetVuePromptListManagerState();
}

function ensurePresetVuePromptMultiSelectionState(model) {
    if (!model) {
        return null;
    }

    if (!model.multiSelection || typeof model.multiSelection !== 'object') {
        model.multiSelection = {
            active: false,
            selectedIds: {},
            lastAnchorId: null,
            draggingIds: {},
        };
    }

    if (!model.multiSelection.selectedIds || typeof model.multiSelection.selectedIds !== 'object') {
        model.multiSelection.selectedIds = {};
    }

    if (!model.multiSelection.draggingIds || typeof model.multiSelection.draggingIds !== 'object') {
        model.multiSelection.draggingIds = {};
    }

    return model.multiSelection;
}

function isPresetVuePromptMultiSelectActive(model) {
    return Boolean(model?.multiSelection?.active);
}

function getPresetVuePromptMultiSelectedIds(model) {
    const multi = model?.multiSelection;
    if (!multi?.selectedIds) {
        return [];
    }

    const selectedSet = new Set(
        Object.entries(multi.selectedIds)
            .filter(([, selected]) => Boolean(selected))
            .map(([id]) => id),
    );
    if (selectedSet.size === 0) {
        return [];
    }

    return orderSelectedPromptIdsByModel(model, selectedSet);
}

function getPresetVuePromptVisibleIds(model) {
    const flatIds = getPresetVuePromptFlatIds(model);
    const searchView = getPresetVuePromptSearchView(model);
    if (!searchView) {
        return flatIds;
    }

    return flatIds.filter(id => Boolean(searchView.rows.get(id)?.visible));
}

function isPresetVuePromptMultiSelected(model, promptId) {
    return Boolean(promptId && model?.multiSelection?.selectedIds?.[promptId]);
}

function isPresetVuePromptMultiDraggingMember(model, promptId) {
    return Boolean(promptId && model?.multiSelection?.draggingIds?.[promptId]);
}

function setPresetVuePromptMultiDraggingIds(model, promptIds = []) {
    const multi = ensurePresetVuePromptMultiSelectionState(model);
    if (!multi) {
        return;
    }

    const next = {};
    for (const id of promptIds ?? []) {
        if (id) {
            next[id] = true;
        }
    }
    multi.draggingIds = next;
}

function getPresetVuePromptGroupMultiSelectState(model, groupItem) {
    const children = Array.isArray(groupItem?.children) ? groupItem.children : [];
    const searchView = getPresetVuePromptSearchView(model);
    const targetIds = children
        .map(child => child?.id)
        .filter(id => id && (!searchView || Boolean(searchView.rows.get(id)?.visible)));

    if (targetIds.length === 0) {
        return 'none';
    }

    let selectedCount = 0;
    for (const id of targetIds) {
        if (isPresetVuePromptMultiSelected(model, id)) {
            selectedCount += 1;
        }
    }

    if (selectedCount === 0) {
        return 'none';
    }
    if (selectedCount === targetIds.length) {
        return 'all';
    }
    return 'partial';
}

function togglePresetVuePromptMultiSelectMode(model, forceActive = null) {
    const multi = ensurePresetVuePromptMultiSelectionState(model);
    if (!multi) {
        return false;
    }

    const nextActive = typeof forceActive === 'boolean' ? forceActive : !multi.active;
    if (nextActive) {
        cancelPresetVuePromptGroupRangeSelection(model);
        multi.active = true;
        return true;
    }

    multi.active = false;
    multi.selectedIds = {};
    multi.lastAnchorId = null;
    multi.draggingIds = {};
    return false;
}

function exitPresetVuePromptMultiSelectMode(model) {
    return togglePresetVuePromptMultiSelectMode(model, false);
}

function togglePresetVuePromptMultiSelectItem(model, promptId, { shiftKey = false } = {}) {
    const multi = ensurePresetVuePromptMultiSelectionState(model);
    if (!multi || !multi.active || !promptId) {
        return;
    }

    const nextSelected = { ...(multi.selectedIds ?? {}) };
    const shouldSelect = !nextSelected[promptId];

    if (shiftKey && multi.lastAnchorId && multi.lastAnchorId !== promptId) {
        const rangeIds = computeRangeSelectionIds(
            getPresetVuePromptVisibleIds(model),
            multi.lastAnchorId,
            promptId,
        );
        for (const id of rangeIds) {
            if (shouldSelect) {
                nextSelected[id] = true;
            } else {
                delete nextSelected[id];
            }
        }
    } else if (shouldSelect) {
        nextSelected[promptId] = true;
    } else {
        delete nextSelected[promptId];
    }

    multi.selectedIds = nextSelected;
    multi.lastAnchorId = promptId;
}

function togglePresetVuePromptGroupMultiSelect(model, groupId) {
    const multi = ensurePresetVuePromptMultiSelectionState(model);
    if (!multi || !multi.active || !groupId) {
        return;
    }

    const groupItem = (model?.items ?? []).find(item => item?.type === 'group' && item.groupId === groupId);
    if (!groupItem) {
        return;
    }

    const searchView = getPresetVuePromptSearchView(model);
    const targetIds = (groupItem.children ?? [])
        .map(child => child?.id)
        .filter(id => id && (!searchView || Boolean(searchView.rows.get(id)?.visible)));

    if (targetIds.length === 0) {
        return;
    }

    const allSelected = targetIds.every(id => Boolean(multi.selectedIds?.[id]));
    const nextSelected = { ...(multi.selectedIds ?? {}) };

    for (const id of targetIds) {
        if (allSelected) {
            delete nextSelected[id];
        } else {
            nextSelected[id] = true;
        }
    }

    multi.selectedIds = nextSelected;
    multi.lastAnchorId = targetIds[targetIds.length - 1] ?? null;
}

function selectAllVisiblePresetVuePrompts(model) {
    const multi = ensurePresetVuePromptMultiSelectionState(model);
    if (!multi || !multi.active) {
        return;
    }

    const visibleIds = getPresetVuePromptVisibleIds(model);
    const nextSelected = { ...(multi.selectedIds ?? {}) };
    for (const id of visibleIds) {
        nextSelected[id] = true;
    }
    multi.selectedIds = nextSelected;
}

function invertVisiblePresetVuePrompts(model) {
    const multi = ensurePresetVuePromptMultiSelectionState(model);
    if (!multi || !multi.active) {
        return;
    }

    const visibleIds = getPresetVuePromptVisibleIds(model);
    const nextSelected = { ...(multi.selectedIds ?? {}) };
    for (const id of visibleIds) {
        if (nextSelected[id]) {
            delete nextSelected[id];
        } else {
            nextSelected[id] = true;
        }
    }
    multi.selectedIds = nextSelected;
    multi.lastAnchorId = null;
}

function clearPresetVuePromptMultiSelection(model) {
    const multi = ensurePresetVuePromptMultiSelectionState(model);
    if (!multi) {
        return;
    }

    multi.selectedIds = {};
    multi.lastAnchorId = null;
}

function isPresetPromptToggleableById(prompt) {
    if (!prompt?.identifier) {
        return false;
    }

    if (typeof promptManager.isPromptToggleAllowed === 'function') {
        return Boolean(promptManager.isPromptToggleAllowed(prompt));
    }

    if (prompt.marker && !FORCE_TOGGLE_PROMPTS.has(prompt.identifier)) {
        return false;
    }

    return !(promptManager.configuration?.toggleDisabled ?? []).includes(prompt.identifier);
}

function batchSetPresetVuePromptsEnabled(model, enabled) {
    const selectedIds = getPresetVuePromptMultiSelectedIds(model);
    if (selectedIds.length === 0) {
        toastr.info(t`请先勾选需要操作的预设条目。`);
        return;
    }

    const targetEnabled = Boolean(enabled);
    const prompts = Array.isArray(promptManager.serviceSettings?.prompts)
        ? promptManager.serviceSettings.prompts.filter(Boolean)
        : [];
    const promptById = new Map(prompts.map(prompt => [prompt.identifier, prompt]));
    let changedCount = 0;
    let skippedCount = 0;

    for (const promptId of selectedIds) {
        const prompt = promptById.get(promptId);
        const orderEntry = promptManager.getPromptOrderEntry?.(promptManager.activeCharacter, promptId);

        if (!prompt || !orderEntry || !isPresetPromptToggleableById(prompt)) {
            skippedCount += 1;
            continue;
        }

        if ((orderEntry.enabled !== false) === targetEnabled) {
            continue;
        }

        orderEntry.enabled = targetEnabled;
        updatePresetVuePromptItemEnabled(promptId, targetEnabled);
        changedCount += 1;
    }

    if (changedCount === 0) {
        if (skippedCount === selectedIds.length) {
            toastr.info(t`所选条目均为不可切换状态的系统占位项。`);
        } else {
            toastr.info(targetEnabled ? t`所选可切换条目均已处于开启状态。` : t`所选可切换条目均已处于关闭状态。`);
        }
        return;
    }

    updatePresetEffectiveTokenHeaderDisplay();
    markPresetPromptServiceSettingsSavePending();
    markOpenAiPresetSavePending();
    refreshPromptManagerTokensDebounced();
    scheduleRecordCurrentPresetGlobalLibraryPlacements();

    const actionText = targetEnabled ? t`开启` : t`关闭`;
    if (skippedCount > 0) {
        toastr.success(t`已批量${actionText} ${changedCount} 条预设条目（${skippedCount} 条不可切换已跳过）。`);
    } else {
        toastr.success(t`已批量${actionText} ${changedCount} 条预设条目。`);
    }
}

async function batchGroupSelectedPresetVuePrompts(model) {
    const selectedIds = getPresetVuePromptMultiSelectedIds(model);
    if (selectedIds.length === 0) {
        toastr.info(t`请先勾选需要分组的预设条目。`);
        return;
    }

    const promptOrder = promptManager.getPromptOrderForCharacter?.(promptManager.activeCharacter) ?? [];
    const orderIds = promptOrder.map(entry => entry?.identifier).filter(Boolean);
    const groupState = getPresetPromptGroupState();
    normalizePresetPromptGroupState(groupState, new Set(orderIds));

    const hasAnyGrouped = selectedIds.some(id => Boolean(groupState.prompts?.[id]?.groupId));
    const CHOICE_CREATE = '__bai_bai_batch_group_create__';
    const CHOICE_UNGROUP = '__bai_bai_batch_group_ungroup__';
    const customButtons = [
        {
            text: t`新建分组并放入所选`,
            result: CHOICE_CREATE,
            classes: ['menu_button_icon'],
        },
        ...groupState.groups.map(group => ({
            text: t`移入「${group.name}」`,
            result: `group:${group.id}`,
        })),
    ];

    if (hasAnyGrouped) {
        customButtons.push({
            text: t`移出分组（变回独立条目）`,
            result: CHOICE_UNGROUP,
        });
    }

    const choice = await callGenericPopup(
        `<div class="bai-bai-preset-batch-group-choice">
            <p>${t`已选`} <strong>${selectedIds.length}</strong> ${t`条预设条目，请选择目标分组操作：`}</p>
            <p class="bai-bai-preset-batch-group-hint">${t`所选条目将保持彼此相对顺序聚拢到同一分组中。`}</p>
        </div>`,
        POPUP_TYPE.TEXT,
        '',
        {
            okButton: false,
            cancelButton: t`取消`,
            customButtons,
        },
    );

    if (typeof choice !== 'string' || !choice) {
        return;
    }

    let createGroup = null;
    let targetGroupId = null;
    let targetGroupName = '';

    if (choice === CHOICE_CREATE) {
        const inputName = await callGenericPopup(t`新建预设分组名称`, POPUP_TYPE.INPUT, '', {
            okButton: t`创建并放入`,
            cancelButton: t`取消`,
        });
        if (typeof inputName !== 'string') {
            return;
        }
        const trimmed = inputName.trim();
        if (!trimmed) {
            toastr.warning(t`请输入分组名称。`);
            return;
        }
        createGroup = {
            id: uuidv4(),
            name: trimmed,
            collapsed: false,
            enabled: true,
        };
        targetGroupName = trimmed;
    } else if (choice === CHOICE_UNGROUP) {
        targetGroupId = null;
    } else if (choice.startsWith('group:')) {
        targetGroupId = choice.slice('group:'.length);
        targetGroupName = groupState.groups.find(group => group.id === targetGroupId)?.name ?? '';
        if (!targetGroupId || !targetGroupName) {
            return;
        }
    } else {
        return;
    }

    const result = assignPromptBatchToGroupInOrder({
        orderIds,
        groupState,
        selectedIds,
        targetGroupId,
        createGroup,
    });

    if (!result.changed) {
        return;
    }

    const entryById = new Map(promptOrder.filter(Boolean).map(entry => [entry.identifier, entry]));
    const updatedPromptOrder = result.nextOrderIds
        .map(id => entryById.get(id))
        .filter(Boolean);

    if (
        updatedPromptOrder.length > 0
        && typeof promptManager.removePromptOrderForCharacter === 'function'
        && typeof promptManager.addPromptOrderForCharacter === 'function'
    ) {
        promptManager.removePromptOrderForCharacter(promptManager.activeCharacter);
        promptManager.addPromptOrderForCharacter(promptManager.activeCharacter, updatedPromptOrder);
    }

    groupState.groups = result.nextGroups;
    groupState.prompts = result.nextPrompts;
    normalizePresetPromptGroupState(groupState, new Set(result.nextOrderIds));
    markPresetPromptServiceSettingsSavePending();
    markOpenAiPresetSavePending();
    savePresetPromptGroupSettings();
    syncPresetVuePromptListManagerState();
    syncPresetPromptAppendSelect();
    scheduleRecordCurrentPresetGlobalLibraryPlacements();

    if (choice === CHOICE_UNGROUP) {
        toastr.success(t`已将 ${selectedIds.length} 条预设条目移出分组。`);
    } else if (choice === CHOICE_CREATE) {
        toastr.success(t`已新建分组「${targetGroupName}」并放入 ${selectedIds.length} 条预设条目。`);
    } else {
        toastr.success(t`已将 ${selectedIds.length} 条预设条目移入分组「${targetGroupName}」。`);
    }
}

async function batchDeleteSelectedPresetVuePrompts(model) {
    const selectedIds = getPresetVuePromptMultiSelectedIds(model);
    if (selectedIds.length === 0) {
        toastr.info(t`请先勾选需要移除或删除的预设条目。`);
        return;
    }

    const prompts = Array.isArray(promptManager.serviceSettings?.prompts)
        ? promptManager.serviceSettings.prompts.filter(Boolean)
        : [];
    const promptById = new Map(prompts.map(prompt => [prompt.identifier, prompt]));
    const deletableIds = [];
    const protectedIds = [];

    for (const id of selectedIds) {
        const prompt = promptById.get(id);
        if (prompt && isPresetPromptDeleteOrDetachAllowed(prompt)) {
            deletableIds.push(id);
        } else {
            protectedIds.push(id);
        }
    }

    if (deletableIds.length === 0) {
        toastr.warning(t`所选 ${selectedIds.length} 条均为系统受保护条目，无法移除或删除。`);
        return;
    }

    const protectedNote = protectedIds.length > 0
        ? t`（其中 ${protectedIds.length} 条系统受保护条目会自动跳过保留）`
        : '';

    const choice = await callGenericPopup(
        `<div class="bai-bai-preset-batch-delete-choice">
            <p>${t`批量处理所选`} <strong>${deletableIds.length}</strong> ${t`条预设条目`}${protectedNote}：</p>
            <p>${t`「仅移除」会从当前预设列表中移出（保留在顶部未插入下拉列表中，随时可再插回）；「彻底删除」会连同条目定义一起永久删除。`}</p>
        </div>`,
        POPUP_TYPE.TEXT,
        '',
        {
            okButton: false,
            cancelButton: t`取消`,
            customButtons: [
                {
                    text: t`仅移除 (${deletableIds.length})`,
                    result: PRESET_PROMPT_DELETE_CHOICE_DETACH,
                },
                {
                    text: t`彻底删除 (${deletableIds.length})`,
                    result: PRESET_PROMPT_DELETE_CHOICE_DELETE,
                    classes: ['caution'],
                },
            ],
        },
    );

    if (choice !== PRESET_PROMPT_DELETE_CHOICE_DETACH && choice !== PRESET_PROMPT_DELETE_CHOICE_DELETE) {
        return;
    }

    let affectedIds = [];
    if (choice === PRESET_PROMPT_DELETE_CHOICE_DETACH) {
        const result = await detachPresetPromptEntriesBatch(deletableIds, { silent: false });
        affectedIds = result?.detachedIds ?? [];
    } else {
        const result = await deletePresetPromptEntriesBatch(deletableIds, { silent: false });
        affectedIds = result?.deletedIds ?? [];
    }

    if (affectedIds.length > 0 && model?.multiSelection?.selectedIds) {
        const nextSelected = { ...model.multiSelection.selectedIds };
        for (const id of affectedIds) {
            delete nextSelected[id];
        }
        model.multiSelection.selectedIds = nextSelected;
        if (affectedIds.includes(model.multiSelection.lastAnchorId)) {
            model.multiSelection.lastAnchorId = null;
        }
    }
}

async function batchAddSelectedPresetVuePromptsToGlobalLibrary(model) {
    const selectedIds = getPresetVuePromptMultiSelectedIds(model);
    if (selectedIds.length === 0) {
        toastr.info(t`请先勾选需要加入全局库的预设条目。`);
        return;
    }

    await addPresetPromptsBatchToGlobalLibrary(selectedIds);
}

export {
    batchAddSelectedPresetVuePromptsToGlobalLibrary,
    batchDeleteSelectedPresetVuePrompts,
    batchGroupSelectedPresetVuePrompts,
    batchSetPresetVuePromptsEnabled,
    cancelPresetVuePromptGroupRangeSelection,
    clearPresetVuePromptMultiSelection,
    deletePresetVuePromptGroup,
    exitPresetVuePromptMultiSelectMode,
    finishPresetVuePromptGroupRangeSelection,
    getPresetVuePromptFlatIds,
    getPresetVuePromptGroupMultiSelectState,
    getPresetVuePromptItemsFromModel,
    getPresetVuePromptMultiSelectedIds,
    getPresetVuePromptRangeClasses,
    getPresetVuePromptRangeIds,
    getPresetVuePromptVisibleIds,
    handlePresetVuePromptRangeSelectionClick,
    invertVisiblePresetVuePrompts,
    isPresetVuePromptMultiDraggingMember,
    isPresetVuePromptMultiSelectActive,
    isPresetVuePromptMultiSelected,
    renamePresetVuePromptGroup,
    sanitizePresetVuePromptListModel,
    selectAllVisiblePresetVuePrompts,
    setPresetVuePromptMultiDraggingIds,
    startPresetVuePromptGroupRangeSelection,
    togglePresetVuePromptGroupCollapsed,
    togglePresetVuePromptGroupEnabled,
    togglePresetVuePromptGroupMultiSelect,
    togglePresetVuePromptMultiSelectItem,
    togglePresetVuePromptMultiSelectMode,
    updatePresetVuePromptRangeSelectionHover,
};
