import { saveSettingsDebounced } from '@sillytavern/script';
import { extension_settings } from '@sillytavern/scripts/extensions';
import { t } from '@sillytavern/scripts/i18n';
import { oai_settings, promptManager } from '@sillytavern/scripts/openai';
import { uuidv4 } from '@sillytavern/scripts/utils';
import { SETTINGS_KEY } from '../features/constants.js';
import { OPENAI_SETTINGS_SELECTOR, PRESET_GLOBAL_LIBRARY_DATABASE, PRESET_GLOBAL_LIBRARY_KEY, PRESET_GLOBAL_LIBRARY_LINKS_EXTENSION_PATH, PRESET_GLOBAL_LIBRARY_STORE, PRESET_GLOBAL_LIBRARY_VERSION, PRESET_PROMPT_MANAGER_LIST_SELECTOR, PRESET_UPGRADE_BASELINE_KEY, PRESET_UPGRADE_BASELINE_MAX_COUNT, PRESET_UPGRADE_BASELINE_STORE, PRESET_VUE_EMPTY_INSERT_THRESHOLD_PX, PRESET_VUE_GLOBAL_LIBRARY_DRAG_GROUP, PRESET_VUE_GLOBAL_LIBRARY_ENTRY_ID, refreshPromptManagerTokensDebounced } from './constants.js';
import { mergePresetUpgradeBaselinesMaps, pickBestGlobalLibrarySnapshot } from './globalLibrarySyncCore.js';
import { getPresetPromptGroupState, savePresetPromptGroupSettings } from './groupState.js';
import { closePresetPromptActionMenus, createUniquePresetPromptIdentifier, handlePresetPromptActionButtonClick, refreshPresetPromptListAfterCopy } from './listActions.js';
import { flushPendingPresetPromptChanges, markOpenAiPresetSavePending, markPresetPromptServiceSettingsSavePending } from './pendingChanges.js';
import { LOG_PREFIX, extensionState, settings } from './state.js';
import { isPromptManagerReadyForFastPresetSwitch, renderPromptManagerListWithoutTokenStats } from './switchFast.js';
import { buildDefaultAnchorFromRuntime, buildGlobalLibraryPlacementRecord, compactBaselineSnapshot, compactBaselinesMap, getPresetFamilyKey, normalizeGlobalLibraryPlacementRecord, normalizePresetEntryName, resolveGlobalLibraryPlacementForOrder } from './upgradeMigrateCore.js';
import { readCurrentPresetExtensionField, setObjectPath } from './util.js';
import { applyPresetVueDragGestureOptions, getPresetVuePromptDragHandleSelector, isPresetVuePromptDragStartFiltered, notifyPresetVuePromptDragStarted } from './vueDrag.js';
import { clearPresetVuePromptGroupBodyUnmountTimer, getPresetVuePromptListManagerState, isPresetVuePromptGroupBodyMounted, markPresetVuePromptListSyncSignatureCurrent, runPresetVuePromptBodyHeightTransition, schedulePresetVuePromptGroupBodyUnmount, setPresetVuePromptGroupBodyMounted, syncPresetVuePromptListManagerState } from './vueList.js';
import { renderPresetVuePromptActionButton } from './vueRender.js';

function getPresetGlobalLibrarySelectedIds(manager = getPresetVuePromptListManagerState()) {
    if (!(manager.globalLibrarySelectedIds instanceof Set)) {
        manager.globalLibrarySelectedIds = new Set();
    }

    return manager.globalLibrarySelectedIds;
}

function getCurrentPresetNameForGlobalLibrary() {
    return String(oai_settings?.preset_settings_openai || '').trim();
}

function getCurrentPresetFamilyKeyForGlobalLibrary() {
    return getPresetFamilyKey(getCurrentPresetNameForGlobalLibrary());
}

function getCurrentPresetPromptMatchContext() {
    const promptOrder = promptManager?.activeCharacter
        ? (promptManager.getPromptOrderForCharacter?.(promptManager.activeCharacter) ?? [])
        : [];
    const prompts = Array.isArray(promptManager?.serviceSettings?.prompts)
        ? promptManager.serviceSettings.prompts
        : [];
    const promptById = new Map(
        prompts
            .filter(prompt => prompt?.identifier)
            .map(prompt => [String(prompt.identifier), prompt]),
    );
    const links = getCurrentPresetGlobalLibraryLinks();
    const linkedItemIds = new Set();
    const activeExactNames = new Set();
    const activeNormalizedNames = new Set();

    for (const orderEntry of promptOrder) {
        const id = String(orderEntry?.identifier || '').trim();
        if (!id) {
            continue;
        }
        const linkedItemId = links[id]?.itemId;
        if (linkedItemId) {
            linkedItemIds.add(String(linkedItemId));
        }
        const prompt = promptById.get(id);
        if (prompt?.name) {
            activeExactNames.add(String(prompt.name).trim());
            const norm = normalizePresetEntryName(prompt.name);
            if (norm) {
                activeNormalizedNames.add(norm);
            }
        }
    }

    return {
        promptOrder,
        promptById,
        links,
        linkedItemIds,
        activeExactNames,
        activeNormalizedNames,
    };
}

function isGlobalLibraryItemPresentInPresetContext(item, context) {
    if (!item?.id || !context) {
        return false;
    }
    if (context.linkedItemIds.has(item.id)) {
        return true;
    }
    const exactName = String(item.name || '').trim();
    if (exactName && context.activeExactNames.has(exactName)) {
        return true;
    }
    const normName = normalizePresetEntryName(item.name);
    return Boolean(normName && normName.length >= 2 && context.activeNormalizedNames.has(normName));
}

function buildPresetVueGlobalLibraryItem() {
    const manager = getPresetVuePromptListManagerState();
    const items = normalizePresetGlobalPromptLibraryItems(manager.globalLibraryItems);
    const groups = normalizePresetGlobalPromptLibraryGroups(manager.globalLibraryGroups);
    const validGroupIds = new Set(groups.map(group => group.id));
    const selectedIds = getPresetGlobalLibrarySelectedIds(manager);
    const selecting = Boolean(manager.globalLibrarySelecting);
    const currentFamilyKey = getCurrentPresetFamilyKeyForGlobalLibrary();
    const matchContext = currentFamilyKey ? getCurrentPresetPromptMatchContext() : null;
    const ungrouped = [];
    const childrenByGroupId = new Map(groups.map(group => [group.id, []]));
    let selectedCount = 0;
    let recordedPlacementCount = 0;
    let pendingPlacementCount = 0;

    for (const item of items) {
        const groupId = item.groupId && validGroupIds.has(item.groupId) ? item.groupId : null;
        const selected = selectedIds.has(item.id);
        const currentFamilyPlacement = currentFamilyKey && item.presetPlacements?.[currentFamilyKey]
            ? item.presetPlacements[currentFamilyKey]
            : null;
        const presentInCurrentPreset = Boolean(
            currentFamilyPlacement && isGlobalLibraryItemPresentInPresetContext(item, matchContext),
        );

        if (currentFamilyPlacement) {
            recordedPlacementCount += 1;
            if (!presentInCurrentPreset) {
                pendingPlacementCount += 1;
            }
        }

        const node = {
            id: item.id,
            name: item.name,
            content: item.content,
            role: item.role,
            enabled: item.enabled,
            injection_position: item.injection_position,
            injection_depth: item.injection_depth,
            injection_order: item.injection_order,
            injection_trigger: item.injection_trigger,
            forbid_overrides: item.forbid_overrides,
            defaultAnchor: item.defaultAnchor,
            presetPlacements: item.presetPlacements,
            currentFamilyPlacement,
            presentInCurrentPreset,
            groupId,
            type: 'global-library-prompt',
            selecting,
            selected,
        };

        if (selected) {
            selectedCount += 1;
        }

        if (groupId) {
            childrenByGroupId.get(groupId)?.push(node);
        } else {
            ungrouped.push(node);
        }
    }

    const groupNodes = groups.map(group => {
        const children = childrenByGroupId.get(group.id) ?? [];

        return {
            id: `global-library-group:${group.id}`,
            type: 'global-library-group',
            groupId: group.id,
            name: group.name,
            collapsed: Boolean(group.collapsed),
            count: children.length,
            children,
        };
    });

    return {
        id: PRESET_VUE_GLOBAL_LIBRARY_ENTRY_ID,
        type: 'global-library',
        count: items.length,
        selecting,
        selectedCount,
        currentFamilyKey,
        recordedPlacementCount,
        pendingPlacementCount,
        collapsed: Boolean(manager.globalLibraryCollapsed),
        loading: Boolean(manager.globalLibraryLoading),
        error: manager.globalLibraryError ? String(manager.globalLibraryError) : '',
        hasGroups: groupNodes.length > 0,
        ungrouped,
        groups: groupNodes,
    };
}

function syncPresetVueGlobalLibraryModelState(model) {
    if (!model) {
        return;
    }

    const nextLibrary = buildPresetVueGlobalLibraryItem();

    if (!model.globalLibrary) {
        model.globalLibrary = nextLibrary;
        return;
    }

    const library = model.globalLibrary;
    library.id = nextLibrary.id;
    library.type = nextLibrary.type;
    library.count = nextLibrary.count;
    library.selecting = nextLibrary.selecting;
    library.selectedCount = nextLibrary.selectedCount;
    library.currentFamilyKey = nextLibrary.currentFamilyKey;
    library.recordedPlacementCount = nextLibrary.recordedPlacementCount;
    library.pendingPlacementCount = nextLibrary.pendingPlacementCount;
    library.collapsed = nextLibrary.collapsed;
    library.loading = nextLibrary.loading;
    library.error = nextLibrary.error;
    library.hasGroups = nextLibrary.hasGroups;
    library.ungrouped = syncPresetVueGlobalLibraryNodeList(library.ungrouped, nextLibrary.ungrouped);
    library.groups = syncPresetVueGlobalLibraryGroupList(library.groups, nextLibrary.groups);
}

function syncPresetVueGlobalLibraryNodeList(currentList, nextList) {
    const currentById = new Map(
        (Array.isArray(currentList) ? currentList : [])
            .filter(item => item?.id)
            .map(item => [item.id, item]),
    );
    const synced = nextList.map(nextItem => {
        const currentItem = currentById.get(nextItem.id);

        if (!currentItem) {
            return nextItem;
        }

        currentItem.name = nextItem.name;
        currentItem.content = nextItem.content;
        currentItem.role = nextItem.role;
        currentItem.enabled = nextItem.enabled;
        currentItem.injection_position = nextItem.injection_position;
        currentItem.injection_depth = nextItem.injection_depth;
        currentItem.injection_order = nextItem.injection_order;
        currentItem.injection_trigger = nextItem.injection_trigger;
        currentItem.forbid_overrides = nextItem.forbid_overrides;
        currentItem.defaultAnchor = nextItem.defaultAnchor;
        currentItem.presetPlacements = nextItem.presetPlacements;
        currentItem.currentFamilyPlacement = nextItem.currentFamilyPlacement;
        currentItem.presentInCurrentPreset = nextItem.presentInCurrentPreset;
        currentItem.groupId = nextItem.groupId;
        currentItem.type = nextItem.type;
        currentItem.selecting = nextItem.selecting;
        currentItem.selected = nextItem.selected;
        return currentItem;
    });

    if (Array.isArray(currentList)) {
        currentList.splice(0, currentList.length, ...synced);
        return currentList;
    }

    return synced;
}

function syncPresetVueGlobalLibraryGroupList(currentList, nextList) {
    const currentById = new Map(
        (Array.isArray(currentList) ? currentList : [])
            .filter(group => group?.groupId)
            .map(group => [group.groupId, group]),
    );
    const synced = nextList.map(nextGroup => {
        const currentGroup = currentById.get(nextGroup.groupId);

        if (!currentGroup) {
            return nextGroup;
        }

        currentGroup.id = nextGroup.id;
        currentGroup.type = nextGroup.type;
        currentGroup.groupId = nextGroup.groupId;
        currentGroup.name = nextGroup.name;
        currentGroup.collapsed = nextGroup.collapsed;
        currentGroup.count = nextGroup.count;
        currentGroup.children = syncPresetVueGlobalLibraryNodeList(currentGroup.children, nextGroup.children);
        return currentGroup;
    });

    if (Array.isArray(currentList)) {
        currentList.splice(0, currentList.length, ...synced);
        return currentList;
    }

    return synced;
}

function syncPresetVueGlobalLibrarySelectionState(model = getPresetVuePromptListManagerState().state) {
    const library = model?.globalLibrary;

    if (!library) {
        return false;
    }

    const manager = getPresetVuePromptListManagerState();
    const selectedIds = getPresetGlobalLibrarySelectedIds(manager);
    const selecting = Boolean(manager.globalLibrarySelecting);
    let selectedCount = 0;
    const syncNode = node => {
        if (!node?.id) {
            return;
        }

        const selected = selectedIds.has(node.id);
        node.selecting = selecting;
        node.selected = selected;

        if (selected) {
            selectedCount += 1;
        }
    };

    for (const node of library.ungrouped ?? []) {
        syncNode(node);
    }

    for (const group of library.groups ?? []) {
        for (const node of group.children ?? []) {
            syncNode(node);
        }
    }

    library.selecting = selecting;
    library.selectedCount = selectedCount;
    return true;
}

function renderPresetVuePromptGlobalLibrary(h, vueDraggableNext, item, { outsideList = false } = {}) {
    if (!item) {
        return null;
    }

    const model = getPresetVuePromptListManagerState().state;
    const mounted = isPresetVuePromptGroupBodyMounted(model, item);
    const selecting = Boolean(item.selecting);
    const tag = outsideList ? 'div' : 'li';
    const bodyContent = (() => {
        if (!mounted) {
            return [];
        }

        if (item.loading) {
            return [h('div', { class: 'bai-bai-preset-global-library-empty' }, t`全局库加载中...`)];
        }

        if (item.error) {
            return [h('div', { class: 'bai-bai-preset-global-library-empty' }, t`全局库加载失败`)];
        }

        if (item.count === 0 && !item.hasGroups) {
            return [h('div', { class: 'bai-bai-preset-global-library-empty' }, t`暂无全局条目`)];
        }

        const sections = [];

        if (selecting) {
            sections.push(renderPresetVueGlobalLibrarySelectionBar(h, item));
        }

        sections.push(renderPresetVueGlobalLibraryDraggable(h, vueDraggableNext, item.ungrouped, { groupId: null }));

        for (const group of item.groups) {
            sections.push(renderPresetVueGlobalLibraryGroup(h, vueDraggableNext, group));
        }

        return sections;
    })();

    return h(tag, {
        class: [
            'bai-bai-preset-global-library',
            outsideList ? 'bai-bai-preset-global-library-outside' : '',
            item.collapsed ? 'bai-bai-preset-global-library-collapsed' : '',
            selecting ? 'bai-bai-preset-global-library-selecting' : '',
        ],
        key: PRESET_VUE_GLOBAL_LIBRARY_ENTRY_ID,
    }, [
        h('div', {
            class: 'bai-bai-preset-group-header bai-bai-preset-global-library-header',
            onClick: event => {
                event.preventDefault();
                event.stopPropagation();
                togglePresetVuePromptGlobalLibraryCollapsed();
            },
        }, [
            h('span', { class: 'bai-bai-preset-group-title', title: t`全局库` }, [
                h('span', {
                    class: [
                        'menu_button',
                        'bai-bai-preset-group-toggle',
                        'fa-solid',
                        'fa-chevron-down',
                    ],
                    title: item.collapsed ? t`展开全局库` : t`收起全局库`,
                }),
                h('span', { class: 'bai-bai-preset-group-title-content' }, [
                    h('strong', null, t`全局库`),
                    h('small', { class: 'bai-bai-preset-group-count' }, `(${item.count})`),
                ]),
            ]),
            h('span', { class: 'bai-bai-preset-group-actions' }, [
                item.recordedPlacementCount > 0
                    ? h('span', {
                        class: [
                            'menu_button',
                            'bai-bai-preset-global-library-apply-btn',
                            item.pendingPlacementCount > 0 ? 'has-pending' : '',
                        ],
                        title: item.pendingPlacementCount > 0
                            ? `一键将本系列已记住位置的 ${item.pendingPlacementCount} 条全局库条目插回原位并启用（暂不自动存盘）`
                            : `当前预设已包含本系列全部 ${item.recordedPlacementCount} 条已记位置条目`,
                        'data-preset-prompt-action': 'global-library-apply-placements',
                        onClick: event => {
                            event.stopPropagation();
                            handlePresetPromptActionButtonClick(event);
                        },
                    }, [
                        h('span', { class: 'fa-solid fa-wand-magic-sparkles' }),
                        h('span', null, item.pendingPlacementCount > 0
                            ? `插回原位 (${item.pendingPlacementCount})`
                            : t`插回原位`),
                    ])
                    : null,
                renderPresetVuePromptActionButton(h, {
                    action: 'global-library-record-placements',
                    icon: 'fa-thumbtack',
                    text: t`记住当前预设中全局库条目的位置与开关状态`,
                    onClick: event => {
                        event.stopPropagation();
                        handlePresetPromptActionButtonClick(event);
                    },
                }),
                renderPresetVuePromptActionButton(h, {
                    action: 'global-library-new-group',
                    icon: 'fa-folder-plus',
                    text: t`新建分组`,
                    onClick: event => {
                        event.stopPropagation();
                        handlePresetPromptActionButtonClick(event);
                    },
                }),
                renderPresetVuePromptActionButton(h, {
                    action: 'global-library-toggle-select',
                    icon: selecting ? 'fa-square-check' : 'fa-list-check',
                    text: selecting ? t`退出多选` : t`多选`,
                    extraClasses: selecting ? ['bai-bai-preset-global-library-select-active'] : [],
                    onClick: event => {
                        event.stopPropagation();
                        handlePresetPromptActionButtonClick(event);
                    },
                }),
            ]),
        ]),
        h('div', {
            class: 'bai-bai-preset-group-body',
            'aria-hidden': item.collapsed ? 'true' : 'false',
        }, [
            h('div', { class: 'bai-bai-preset-group-body-inner' }, bodyContent),
        ]),
    ]);
}

function renderPresetVueGlobalLibrarySelectionBar(h, item) {
    const selectedCount = item.selectedCount ?? 0;

    return h('div', { class: 'bai-bai-preset-global-library-selection-bar', key: 'global-library-selection-bar' }, [
        h('span', { class: 'bai-bai-preset-global-library-selection-count' }, `${t`已选`} ${selectedCount}`),
        h('span', { class: 'bai-bai-preset-global-library-selection-actions' }, [
            renderPresetVuePromptActionButton(h, {
                action: 'global-library-insert-selected',
                icon: 'fa-plus',
                text: t`添加选中到当前预设`,
                onClick: event => handlePresetPromptActionButtonClick(event),
            }),
            renderPresetVuePromptActionButton(h, {
                action: 'global-library-move-selected',
                icon: 'fa-folder-tree',
                text: t`移动选中到分组`,
                onClick: event => handlePresetPromptActionButtonClick(event),
            }),
            renderPresetVuePromptActionButton(h, {
                action: 'global-library-delete-selected',
                icon: 'fa-trash',
                text: t`删除选中`,
                caution: true,
                onClick: event => handlePresetPromptActionButtonClick(event),
            }),
        ]),
    ]);
}

function buildPresetVueGlobalLibraryDraggableProps(list, { groupId }) {
    const handleSelector = getPresetVuePromptDragHandleSelector();
    const selecting = Boolean(getPresetVuePromptListManagerState().state?.globalLibrary?.selecting);
    const dragDisabled = selecting;
    const draggableProps = {
        tag: 'ul',
        class: [
            'bai-bai-preset-group-list',
            'bai-bai-preset-global-library-list',
            list.length ? '' : 'bai-bai-preset-group-list-empty',
        ],
        list,
        group: {
            name: PRESET_VUE_GLOBAL_LIBRARY_DRAG_GROUP,
            pull: !dragDisabled,
            put: dragDisabled ? false : canPutPresetVueGlobalLibraryItem,
        },
        draggable: 'li.completion_prompt_manager_prompt_draggable',
        filter: isPresetVuePromptDragStartFiltered,
        preventOnFilter: false,
        sort: true,
        disabled: dragDisabled,
        animation: 0,
        emptyInsertThreshold: PRESET_VUE_EMPTY_INSERT_THRESHOLD_PX,
        forceFallback: true,
        fallbackOnBody: true,
        fallbackClass: 'bai-bai-preset-vue-sortable-fallback',
        ghostClass: 'bai-bai-preset-vue-sortable-ghost',
        chosenClass: 'bai-bai-preset-vue-sortable-chosen',
        dragClass: 'bai-bai-preset-vue-sortable-drag',
        'data-global-library-group-id': groupId || '',
        onChoose: () => {
            closePresetPromptActionMenus();
        },
        onStart: () => notifyPresetVuePromptDragStarted(),
        onEnd: () => {
            void handlePresetGlobalLibraryDrop();
        },
    };
    applyPresetVueDragGestureOptions(draggableProps);

    if (handleSelector) {
        draggableProps.handle = handleSelector;
    }

    return draggableProps;
}

function renderPresetVueGlobalLibraryDraggable(h, vueDraggableNext, list, { groupId }) {
    const items = Array.isArray(list) ? list : [];
    const selecting = Boolean(getPresetVuePromptListManagerState().state?.globalLibrary?.selecting);

    if (selecting || !vueDraggableNext?.VueDraggableNext) {
        return h('ul', {
            class: [
                'bai-bai-preset-group-list',
                'bai-bai-preset-global-library-list',
                items.length ? '' : 'bai-bai-preset-group-list-empty',
            ],
            'data-global-library-group-id': groupId || '',
        }, items.map(child => renderPresetVuePromptGlobalLibraryRow(h, child)));
    }

    const draggableProps = buildPresetVueGlobalLibraryDraggableProps(items, { groupId });

    return h(vueDraggableNext.VueDraggableNext, draggableProps, {
        default: () => items.map(child => renderPresetVuePromptGlobalLibraryRow(h, child)),
    });
}

function canPutPresetVueGlobalLibraryItem(to, from, dragElement) {
    return dragElement instanceof HTMLElement && dragElement.matches('li.completion_prompt_manager_prompt_draggable');
}

function renderPresetVueGlobalLibraryGroup(h, vueDraggableNext, group) {
    return h('div', {
        class: [
            'bai-bai-preset-group',
            'bai-bai-preset-global-library-group',
            group.collapsed ? 'bai-bai-preset-group-collapsed' : '',
        ],
        'data-preset-global-library-group-id': group.groupId,
        key: group.id,
    }, [
        h('div', {
            class: 'bai-bai-preset-group-header bai-bai-preset-global-library-group-header',
            onClick: event => {
                event.preventDefault();
                event.stopPropagation();
                togglePresetGlobalLibraryGroupCollapsed(group.groupId);
            },
        }, [
            h('span', { class: 'bai-bai-preset-group-title', title: group.name }, [
                h('span', {
                    class: [
                        'menu_button',
                        'bai-bai-preset-group-toggle',
                        'fa-solid',
                        'fa-chevron-down',
                    ],
                    title: group.collapsed ? t`展开分组` : t`收起分组`,
                }),
                h('span', { class: 'bai-bai-preset-group-title-content' }, [
                    h('span', { class: 'fa-solid fa-folder bai-bai-preset-global-library-group-icon' }),
                    h('strong', null, group.name),
                    h('small', { class: 'bai-bai-preset-group-count' }, `(${group.count})`),
                ]),
            ]),
            h('span', { class: 'bai-bai-preset-group-actions' }, [
                renderPresetVuePromptActionButton(h, {
                    action: 'global-library-group-insert',
                    icon: 'fa-plus',
                    text: t`整组添加到当前预设`,
                    onClick: event => {
                        event.stopPropagation();
                        handlePresetPromptActionButtonClick(event);
                    },
                }),
                renderPresetVuePromptActionButton(h, {
                    action: 'global-library-group-rename',
                    icon: 'fa-pencil',
                    text: t`重命名分组`,
                    onClick: event => {
                        event.stopPropagation();
                        handlePresetPromptActionButtonClick(event);
                    },
                }),
                renderPresetVuePromptActionButton(h, {
                    action: 'global-library-group-delete',
                    icon: 'fa-trash',
                    text: t`删除分组`,
                    caution: true,
                    onClick: event => {
                        event.stopPropagation();
                        handlePresetPromptActionButtonClick(event);
                    },
                }),
            ]),
        ]),
        h('div', {
            class: 'bai-bai-preset-group-body',
            'aria-hidden': group.collapsed ? 'true' : 'false',
        }, [
            h('div', { class: 'bai-bai-preset-group-body-inner' }, group.collapsed ? [] : [
                renderPresetVueGlobalLibraryDraggable(h, vueDraggableNext, group.children, { groupId: group.groupId }),
            ]),
        ]),
    ]);
}

function renderPresetVuePromptGlobalLibraryRow(h, item) {
    const prefix = promptManager?.configuration?.prefix ?? '';
    const name = item.name || t`未命名条目`;
    const selecting = Boolean(item.selecting);
    const selected = Boolean(item.selected);
    const leadingCell = selecting
        ? h('span', {
            class: [
                'bai-bai-preset-global-library-row-marker',
                'bai-bai-preset-global-library-select-box',
                selected ? 'bai-bai-preset-global-library-select-box-checked' : '',
                'fa-solid',
                selected ? 'fa-square-check' : 'fa-square',
            ],
            'data-preset-prompt-action': 'global-library-select-item',
            title: selected ? t`取消选择` : t`选择`,
            onClick: event => handlePresetPromptActionButtonClick(event),
        })
        : h('span', {
            class: 'drag-handle ui-sortable-handle bai-bai-preset-global-library-row-marker',
            title: t`拖动以移动到分组`,
        }, '\u2630');

    return h('li', {
        class: [
            `${prefix}prompt_manager_prompt`,
            'completion_prompt_manager_prompt_draggable',
            'bai-bai-preset-global-library-prompt',
            selected ? 'bai-bai-preset-global-library-prompt-selected' : '',
        ],
        'data-preset-global-library-id': item.id,
        key: `global-library:${item.id}`,
    }, [
        leadingCell,
        h('span', {
            class: `${prefix}prompt_manager_prompt_name`,
            title: item.currentFamilyPlacement
                ? `${name}（已记本系列位置：${item.currentFamilyPlacement.label} · ${item.currentFamilyPlacement.enabled ? '开启' : '关闭'}）`
                : (item.defaultAnchor?.label ? `${name}（参考位置：${item.defaultAnchor.label}）` : name),
            'data-pm-name': name,
        }, [
            h('span', null, name),
            item.currentFamilyPlacement
                ? h('span', {
                    class: 'fa-solid fa-thumbtack bai-bai-preset-global-library-row-pin',
                    title: `已记本系列位置：${item.currentFamilyPlacement.label}（${item.currentFamilyPlacement.enabled ? '开启' : '关闭'}）`,
                })
                : null,
        ]),
        h('span', null, [
            h('span', { class: 'prompt_manager_prompt_controls' }, [
                renderPresetVuePromptActionButton(h, {
                    action: 'global-library-delete',
                    icon: 'fa-trash',
                    text: t`删除全局库条目`,
                    caution: true,
                    onClick: event => handlePresetPromptActionButtonClick(event),
                }),
                renderPresetVuePromptActionButton(h, {
                    action: 'global-library-edit',
                    icon: 'fa-pencil',
                    text: t`编辑全局库条目`,
                    onClick: event => handlePresetPromptActionButtonClick(event),
                }),
                renderPresetVuePromptActionButton(h, {
                    action: 'global-library-sync',
                    icon: 'fa-rotate',
                    text: t`同步内容到当前预设`,
                    onClick: event => handlePresetPromptActionButtonClick(event),
                }),
                renderPresetVuePromptActionButton(h, {
                    action: 'global-library-insert',
                    icon: 'fa-plus',
                    text: t`添加到当前预设`,
                    onClick: event => handlePresetPromptActionButtonClick(event),
                }),
            ]),
        ]),
        h('span', { class: 'prompt_manager_prompt_tokens' }, '-'),
    ]);
}

function createEmptyPresetGlobalPromptLibrary() {
    return {
        version: PRESET_GLOBAL_LIBRARY_VERSION,
        items: [],
        groups: [],
    };
}

function normalizePresetGlobalPromptLibrary(value) {
    const sourceItems = Array.isArray(value)
        ? value
        : Array.isArray(value?.items)
            ? value.items
            : [];
    const sourceGroups = Array.isArray(value?.groups) ? value.groups : [];
    const groups = normalizePresetGlobalPromptLibraryGroups(sourceGroups);
    const validGroupIds = new Set(groups.map(group => group.id));

    return {
        version: PRESET_GLOBAL_LIBRARY_VERSION,
        items: normalizePresetGlobalPromptLibraryItems(sourceItems, validGroupIds),
        groups,
    };
}

function normalizePresetGlobalPromptLibraryGroups(groups) {
    if (!Array.isArray(groups)) {
        return [];
    }

    const seenIds = new Set();
    const normalizedGroups = [];

    for (const group of groups) {
        if (!group || typeof group !== 'object') {
            continue;
        }

        let id = String(group.id || '').trim();

        if (!id || seenIds.has(id)) {
            id = uuidv4();
        }

        seenIds.add(id);
        normalizedGroups.push({
            id,
            name: normalizePresetGlobalPromptLibraryName(group.name),
            collapsed: Boolean(group.collapsed),
        });
    }

    return normalizedGroups;
}

function normalizePresetGlobalLibraryRole(role) {
    const value = String(role || 'system').trim().toLowerCase();
    return value === 'user' || value === 'assistant' || value === 'system' ? value : 'system';
}

function normalizePresetGlobalLibraryInjectionPosition(value) {
    return Number(value) === 1 ? 1 : 0;
}

function normalizePresetGlobalLibraryNumber(value, fallback) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizePresetGlobalLibraryTriggers(value) {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.map(item => String(item ?? '').trim()).filter(Boolean);
}

function normalizePresetGlobalLibraryAnchor(anchor) {
    if (!anchor || typeof anchor !== 'object') {
        return null;
    }

    const position = ['top', 'bottom', 'before', 'after'].includes(anchor.position)
        ? anchor.position
        : null;

    if (!position) {
        return null;
    }

    const anchorId = anchor.anchorId ? String(anchor.anchorId).trim() : null;
    if ((position === 'before' || position === 'after') && !anchorId) {
        return null;
    }

    return {
        position,
        anchorId,
        label: String(anchor.label || '').trim(),
    };
}

function normalizePresetGlobalLibraryPlacements(rawPlacements) {
    if (!rawPlacements || typeof rawPlacements !== 'object' || Array.isArray(rawPlacements)) {
        return {};
    }

    const normalized = {};
    for (const [familyKey, rawRecord] of Object.entries(rawPlacements)) {
        const record = normalizeGlobalLibraryPlacementRecord(rawRecord, familyKey);
        if (record?.familyKey) {
            normalized[record.familyKey] = record;
        }
    }

    return normalized;
}

function normalizePresetGlobalPromptLibraryItems(items, validGroupIds = null) {
    if (!Array.isArray(items)) {
        return [];
    }

    const seenIds = new Set();
    const normalizedItems = [];

    for (const item of items) {
        if (!item || typeof item !== 'object') {
            continue;
        }

        let id = String(item.id || '').trim();

        if (!id || seenIds.has(id)) {
            id = uuidv4();
        }

        seenIds.add(id);

        const rawGroupId = String(item.groupId || '').trim();
        const groupId = rawGroupId && (!validGroupIds || validGroupIds.has(rawGroupId))
            ? rawGroupId
            : null;

        normalizedItems.push({
            id,
            name: normalizePresetGlobalPromptLibraryName(item.name),
            content: typeof item.content === 'string' ? item.content : String(item.content ?? ''),
            role: normalizePresetGlobalLibraryRole(item.role),
            enabled: item.enabled !== false,
            injection_position: normalizePresetGlobalLibraryInjectionPosition(item.injection_position),
            injection_depth: normalizePresetGlobalLibraryNumber(item.injection_depth, 4),
            injection_order: normalizePresetGlobalLibraryNumber(item.injection_order, 100),
            injection_trigger: normalizePresetGlobalLibraryTriggers(item.injection_trigger),
            forbid_overrides: Boolean(item.forbid_overrides),
            defaultAnchor: normalizePresetGlobalLibraryAnchor(item.defaultAnchor),
            presetPlacements: normalizePresetGlobalLibraryPlacements(item.presetPlacements),
            groupId,
        });
    }

    return normalizedItems;
}

function normalizePresetGlobalPromptLibraryName(name) {
    return String(name || '').trim() || t`未命名条目`;
}

let localGlobalLibraryIdbPromise = null;
let legacyLocalStorageMirrorsPurged = false;
const LOCAL_STORAGE_FALLBACK_MAX_CHARS = 512 * 1024;
const GLOBAL_LIBRARY_SETTINGS_FIELD = 'presetGlobalPromptLibrary';
const UPGRADE_BASELINES_SETTINGS_FIELD = 'presetUpgradeBaselines';

function isGlobalLibraryStoreKey(storeName, key) {
    return storeName === PRESET_GLOBAL_LIBRARY_STORE && key === PRESET_GLOBAL_LIBRARY_KEY;
}

function isUpgradeBaselinesStoreKey(storeName, key) {
    return storeName === PRESET_UPGRADE_BASELINE_STORE && key === PRESET_UPGRADE_BASELINE_KEY;
}

function readGlobalLibraryFromExtensionSettings() {
    try {
        const container = extension_settings?.[SETTINGS_KEY];
        const raw = container && typeof container === 'object'
            ? container[GLOBAL_LIBRARY_SETTINGS_FIELD]
            : settings?.[GLOBAL_LIBRARY_SETTINGS_FIELD];
        if (!raw || typeof raw !== 'object') {
            return null;
        }
        return JSON.parse(JSON.stringify(raw));
    } catch {
        return null;
    }
}

function writeGlobalLibraryToExtensionSettings(value, { persist = true } = {}) {
    try {
        if (!extension_settings || typeof extension_settings !== 'object') {
            return false;
        }
        if (!extension_settings[SETTINGS_KEY] || typeof extension_settings[SETTINGS_KEY] !== 'object') {
            extension_settings[SETTINGS_KEY] = {};
        }
        const cloned = value && typeof value === 'object'
            ? JSON.parse(JSON.stringify(value))
            : null;
        extension_settings[SETTINGS_KEY][GLOBAL_LIBRARY_SETTINGS_FIELD] = cloned;
        if (settings && typeof settings === 'object') {
            settings[GLOBAL_LIBRARY_SETTINGS_FIELD] = cloned;
        }
        if (persist && typeof saveSettingsDebounced === 'function') {
            saveSettingsDebounced();
        }
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to write global prompt library to extension_settings`, error);
        return false;
    }
}

function readUpgradeBaselinesFromExtensionSettings() {
    try {
        const container = extension_settings?.[SETTINGS_KEY];
        const raw = container && typeof container === 'object'
            ? container[UPGRADE_BASELINES_SETTINGS_FIELD]
            : settings?.[UPGRADE_BASELINES_SETTINGS_FIELD];
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return null;
        }
        return JSON.parse(JSON.stringify(raw));
    } catch {
        return null;
    }
}

function writeUpgradeBaselinesToExtensionSettings(value, { persist = true } = {}) {
    try {
        if (!extension_settings || typeof extension_settings !== 'object') {
            return false;
        }
        if (!extension_settings[SETTINGS_KEY] || typeof extension_settings[SETTINGS_KEY] !== 'object') {
            extension_settings[SETTINGS_KEY] = {};
        }
        const compacted = compactBaselinesMap(value);
        const cloned = JSON.parse(JSON.stringify(compacted));
        extension_settings[SETTINGS_KEY][UPGRADE_BASELINES_SETTINGS_FIELD] = cloned;
        if (settings && typeof settings === 'object') {
            settings[UPGRADE_BASELINES_SETTINGS_FIELD] = cloned;
        }
        if (persist && typeof saveSettingsDebounced === 'function') {
            saveSettingsDebounced();
        }
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to write compact upgrade baselines to extension_settings`, error);
        return false;
    }
}

function getPresetGlobalLibraryLocalStorageFallbackKey(storeName = PRESET_GLOBAL_LIBRARY_STORE, key = PRESET_GLOBAL_LIBRARY_KEY) {
    return `${PRESET_GLOBAL_LIBRARY_DATABASE}:${storeName}:${key}`;
}

function removeLegacyLocalStorageFallbackKey(storeName, key) {
    if (typeof localStorage === 'undefined') {
        return;
    }

    try {
        localStorage.removeItem(getPresetGlobalLibraryLocalStorageFallbackKey(storeName, key));
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to remove legacy localStorage key`, error);
    }
}

function readLegacyLocalStorageKey(storeName, key) {
    if (typeof localStorage === 'undefined') {
        return null;
    }
    try {
        const raw = localStorage.getItem(getPresetGlobalLibraryLocalStorageFallbackKey(storeName, key));
        if (raw === null) {
            return null;
        }
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

async function idbGetKey(db, storeName, key) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const req = store.get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB get failed'));
    });
}

async function idbPutKey(db, storeName, key, value) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        const req = store.put(value, key);
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error || req.error || new Error('IndexedDB put failed'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
}

async function migrateAndPurgeLegacyLocalStorageKey(db, storeName, key) {
    if (!db || typeof localStorage === 'undefined') {
        return;
    }

    const storageKey = getPresetGlobalLibraryLocalStorageFallbackKey(storeName, key);
    let raw = null;
    try {
        raw = localStorage.getItem(storageKey);
    } catch {
        return;
    }

    if (raw === null) {
        return;
    }

    try {
        const existing = await idbGetKey(db, storeName, key);
        const parsed = JSON.parse(raw);
        if (existing === undefined) {
            await idbPutKey(db, storeName, key, parsed);
        }
        if (isGlobalLibraryStoreKey(storeName, key)) {
            const existingSettings = readGlobalLibraryFromExtensionSettings();
            const picked = pickBestGlobalLibrarySnapshot({
                settingsData: existingSettings,
                indexedDbData: existing !== undefined ? existing : null,
                localStorageData: parsed,
            });
            if (picked.exists && picked.needsSettingsBackfill) {
                writeGlobalLibraryToExtensionSettings(picked.value, { persist: true });
            }
        } else if (isUpgradeBaselinesStoreKey(storeName, key)) {
            const existingSettings = readUpgradeBaselinesFromExtensionSettings();
            const merged = mergePresetUpgradeBaselinesMaps({
                settingsMap: existingSettings,
                indexedDbMap: existing !== undefined ? existing : null,
                localStorageMap: parsed,
                compactFn: compactBaselineSnapshot,
                maxCount: PRESET_UPGRADE_BASELINE_MAX_COUNT,
            });
            if (merged.exists) {
                if (merged.needsSettingsBackfill) {
                    writeUpgradeBaselinesToExtensionSettings(merged.mergedMap, { persist: true });
                }
                if (merged.needsIndexedDbBackfill) {
                    await idbPutKey(db, storeName, key, merged.mergedMap);
                }
            }
        }
        removeLegacyLocalStorageFallbackKey(storeName, key);
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to migrate/purge legacy localStorage mirror "${storageKey}"`, error);
    }
}

function schedulePurgeLegacyLocalStorageMirrors(db) {
    if (!db || legacyLocalStorageMirrorsPurged || typeof localStorage === 'undefined') {
        return;
    }

    legacyLocalStorageMirrorsPurged = true;
    void Promise.all([
        migrateAndPurgeLegacyLocalStorageKey(db, PRESET_UPGRADE_BASELINE_STORE, PRESET_UPGRADE_BASELINE_KEY),
        migrateAndPurgeLegacyLocalStorageKey(db, PRESET_GLOBAL_LIBRARY_STORE, PRESET_GLOBAL_LIBRARY_KEY),
    ]).catch(() => {});
}

function openPresetGlobalPromptLibraryIndexedDb() {
    if (localGlobalLibraryIdbPromise) {
        return localGlobalLibraryIdbPromise;
    }

    if (typeof indexedDB === 'undefined' || typeof indexedDB.open !== 'function') {
        return Promise.resolve(null);
    }

    localGlobalLibraryIdbPromise = new Promise(resolve => {
        try {
            const request = indexedDB.open(PRESET_GLOBAL_LIBRARY_DATABASE, PRESET_GLOBAL_LIBRARY_VERSION);

            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(PRESET_GLOBAL_LIBRARY_STORE)) {
                    db.createObjectStore(PRESET_GLOBAL_LIBRARY_STORE);
                }
                if (!db.objectStoreNames.contains(PRESET_UPGRADE_BASELINE_STORE)) {
                    db.createObjectStore(PRESET_UPGRADE_BASELINE_STORE);
                }
            };

            request.onsuccess = () => {
                const db = request.result;
                db.onversionchange = () => {
                    db.close();
                    localGlobalLibraryIdbPromise = null;
                };
                schedulePurgeLegacyLocalStorageMirrors(db);
                resolve(db);
            };

            request.onerror = () => {
                console.debug(`${LOG_PREFIX} IndexedDB unavailable for global prompt library, using fallback storage`, request.error);
                localGlobalLibraryIdbPromise = null;
                resolve(null);
            };

            request.onblocked = () => {
                localGlobalLibraryIdbPromise = null;
                resolve(null);
            };
        } catch (error) {
            console.debug(`${LOG_PREFIX} Failed to open IndexedDB for global prompt library`, error);
            localGlobalLibraryIdbPromise = null;
            resolve(null);
        }
    });

    return localGlobalLibraryIdbPromise;
}

const localPresetGlobalPromptLibraryDatabase = {
    async get(storeName = PRESET_GLOBAL_LIBRARY_STORE, key = PRESET_GLOBAL_LIBRARY_KEY) {
        const db = await openPresetGlobalPromptLibraryIndexedDb();

        // 全局库条目同时对接酒馆配置文件（data/settings.json，随跨端同步）与本机 IndexedDB，
        // 启动读取时自动取最新有效快照并无损互相回填，且零占用 10MB localStorage 配额。
        if (isGlobalLibraryStoreKey(storeName, key)) {
            const settingsData = readGlobalLibraryFromExtensionSettings();
            let indexedDbData = null;

            if (db) {
                try {
                    const idbResult = await idbGetKey(db, storeName, key);
                    if (idbResult !== undefined) {
                        indexedDbData = idbResult;
                    }
                } catch (error) {
                    console.debug(`${LOG_PREFIX} IndexedDB read failed for global prompt library`, error);
                }
            }

            const localStorageData = readLegacyLocalStorageKey(storeName, key);
            const picked = pickBestGlobalLibrarySnapshot({
                settingsData,
                indexedDbData,
                localStorageData,
            });

            if (picked.exists) {
                const payloadWithTimestamp = {
                    ...picked.value,
                    updatedAt: Number(picked.value?.updatedAt || 0) || Date.now(),
                };

                if (picked.needsSettingsBackfill) {
                    writeGlobalLibraryToExtensionSettings(payloadWithTimestamp, { persist: true });
                }

                if (db && picked.needsIndexedDbBackfill) {
                    try {
                        await idbPutKey(db, storeName, key, payloadWithTimestamp);
                    } catch {
                        // ignore local cache backfill failure
                    }
                }

                if (localStorageData !== null) {
                    removeLegacyLocalStorageFallbackKey(storeName, key);
                }

                return { exists: true, value: payloadWithTimestamp };
            }

            return { exists: false, value: null };
        }

        // 预设原厂留底采用精简指纹格式（体积缩小约 50 倍），同时对接酒馆配置文件（随 data 跨端同步）
        // 与本机 IndexedDB，启动读取时按预设逐套合并并自动将旧版全文留底无损瘦身回填，零占用 localStorage。
        if (isUpgradeBaselinesStoreKey(storeName, key)) {
            const settingsMap = readUpgradeBaselinesFromExtensionSettings();
            let indexedDbMap = null;

            if (db) {
                try {
                    const idbResult = await idbGetKey(db, storeName, key);
                    if (idbResult !== undefined) {
                        indexedDbMap = idbResult;
                    }
                } catch (error) {
                    console.debug(`${LOG_PREFIX} IndexedDB read failed for preset upgrade baselines`, error);
                }
            }

            const localStorageMap = readLegacyLocalStorageKey(storeName, key);
            const merged = mergePresetUpgradeBaselinesMaps({
                settingsMap,
                indexedDbMap,
                localStorageMap,
                compactFn: compactBaselineSnapshot,
                maxCount: PRESET_UPGRADE_BASELINE_MAX_COUNT,
            });

            if (merged.exists) {
                if (merged.needsSettingsBackfill) {
                    writeUpgradeBaselinesToExtensionSettings(merged.mergedMap, { persist: true });
                }

                if (db && merged.needsIndexedDbBackfill) {
                    try {
                        await idbPutKey(db, storeName, key, merged.mergedMap);
                    } catch {
                        // ignore local cache backfill failure
                    }
                }

                if (localStorageMap !== null) {
                    removeLegacyLocalStorageFallbackKey(storeName, key);
                }

                return { exists: true, value: merged.mergedMap };
            }

            return { exists: false, value: null };
        }

        if (db) {
            try {
                const idbResult = await idbGetKey(db, storeName, key);

                if (idbResult !== undefined) {
                    removeLegacyLocalStorageFallbackKey(storeName, key);
                    return { exists: true, value: idbResult };
                }
            } catch (error) {
                console.debug(`${LOG_PREFIX} IndexedDB read failed for store "${storeName}"`, error);
            }
        }

        if (typeof localStorage !== 'undefined') {
            try {
                const raw = localStorage.getItem(getPresetGlobalLibraryLocalStorageFallbackKey(storeName, key));
                if (raw !== null) {
                    const parsed = JSON.parse(raw);
                    if (db) {
                        try {
                            await idbPutKey(db, storeName, key, parsed);
                            removeLegacyLocalStorageFallbackKey(storeName, key);
                        } catch {
                            // keep localStorage copy if IndexedDB write fails
                        }
                    }
                    return { exists: true, value: parsed };
                }
            } catch (error) {
                console.debug(`${LOG_PREFIX} localStorage read failed for store "${storeName}"`, error);
            }
        }

        return { exists: false, value: null };
    },

    async set(storeName = PRESET_GLOBAL_LIBRARY_STORE, key = PRESET_GLOBAL_LIBRARY_KEY, value = null) {
        let serializableValue = value && typeof value === 'object'
            ? JSON.parse(JSON.stringify(value))
            : value;

        if (isGlobalLibraryStoreKey(storeName, key) && serializableValue && typeof serializableValue === 'object') {
            const hasContent = (Array.isArray(serializableValue.items) && serializableValue.items.length > 0)
                || (Array.isArray(serializableValue.groups) && serializableValue.groups.length > 0);
            serializableValue.updatedAt = Date.now();
            serializableValue.explicitClear = !hasContent;
        } else if (isUpgradeBaselinesStoreKey(storeName, key) && serializableValue && typeof serializableValue === 'object') {
            serializableValue = compactBaselinesMap(serializableValue);
        }

        const db = await openPresetGlobalPromptLibraryIndexedDb();
        let savedToSettings = false;
        let savedToIndexedDb = false;

        if (isGlobalLibraryStoreKey(storeName, key)) {
            savedToSettings = writeGlobalLibraryToExtensionSettings(serializableValue, { persist: true });
        } else if (isUpgradeBaselinesStoreKey(storeName, key)) {
            savedToSettings = writeUpgradeBaselinesToExtensionSettings(serializableValue, { persist: true });
        }

        if (db) {
            try {
                await idbPutKey(db, storeName, key, serializableValue);
                savedToIndexedDb = true;
                // 写入成功后绝不再镜像写入 localStorage，并自动清理历史残留键释放配额
                removeLegacyLocalStorageFallbackKey(storeName, key);
            } catch (error) {
                console.debug(`${LOG_PREFIX} IndexedDB write failed for store "${storeName}"`, error);
            }
        }

        if (savedToSettings || savedToIndexedDb) {
            if (savedToSettings) {
                removeLegacyLocalStorageFallbackKey(storeName, key);
            }
            return { ok: true };
        }

        // 预设原厂留底严禁写入 5~10MB 限额的 localStorage 以防挤爆网页存储
        if (storeName === PRESET_UPGRADE_BASELINE_STORE) {
            removeLegacyLocalStorageFallbackKey(storeName, key);
            return { ok: false, skippedLocalStorage: true };
        }

        if (typeof localStorage !== 'undefined') {
            const serialized = JSON.stringify(serializableValue);
            if (serialized.length <= LOCAL_STORAGE_FALLBACK_MAX_CHARS) {
                localStorage.setItem(
                    getPresetGlobalLibraryLocalStorageFallbackKey(storeName, key),
                    serialized,
                );
                return { ok: true };
            }
        }

        throw new Error('IndexedDB unavailable and payload exceeds safe localStorage fallback limit');
    },
};

function hydratePresetGlobalPromptLibrarySyncOnStartup() {
    void Promise.all([
        localPresetGlobalPromptLibraryDatabase.get(PRESET_GLOBAL_LIBRARY_STORE, PRESET_GLOBAL_LIBRARY_KEY),
        localPresetGlobalPromptLibraryDatabase.get(PRESET_UPGRADE_BASELINE_STORE, PRESET_UPGRADE_BASELINE_KEY),
    ]).catch(() => {});
}

async function ensureBaiBaoKuBridge() {
    return {
        isAvailable: async () => true,
        database: () => localPresetGlobalPromptLibraryDatabase,
    };
}

async function getPresetGlobalPromptLibraryDatabase() {
    return localPresetGlobalPromptLibraryDatabase;
}

function setPresetGlobalPromptLibraryRuntimeState(library, { loaded = true, loading = false, error = null } = {}) {
    const manager = getPresetVuePromptListManagerState();
    const normalized = normalizePresetGlobalPromptLibrary(library);

    manager.globalLibraryItems = normalized.items;
    manager.globalLibraryGroups = normalized.groups;
    manager.globalLibraryLoaded = loaded;
    manager.globalLibraryLoading = loading;
    manager.globalLibraryError = error;
    pruneGlobalLibrarySelectionToItems(manager);

    syncPresetVuePromptListManagerState();
    return normalized;
}

function pruneGlobalLibrarySelectionToItems(manager = getPresetVuePromptListManagerState()) {
    const selectedIds = getPresetGlobalLibrarySelectedIds(manager);

    if (selectedIds.size === 0) {
        return;
    }

    const validIds = new Set(
        normalizePresetGlobalPromptLibraryItems(manager.globalLibraryItems).map(item => item.id),
    );

    for (const id of Array.from(selectedIds)) {
        if (!validIds.has(id)) {
            selectedIds.delete(id);
        }
    }
}

async function loadPresetGlobalPromptLibrary({ force = false, showLoading = true, auto = false } = {}) {
    const manager = getPresetVuePromptListManagerState();

    if (!force && manager.globalLibraryLoaded) {
        return normalizePresetGlobalPromptLibrary({ items: manager.globalLibraryItems, groups: manager.globalLibraryGroups });
    }

    if (!force && manager.globalLibraryLoadPromise) {
        return manager.globalLibraryLoadPromise;
    }

    manager.globalLibraryError = null;

    if (showLoading) {
        manager.globalLibraryLoading = true;
        syncPresetVuePromptListManagerState();
    }

    manager.globalLibraryLoadPromise = (async () => {
        try {
            const database = await getPresetGlobalPromptLibraryDatabase({ auto });
            const result = await database.get(PRESET_GLOBAL_LIBRARY_STORE, PRESET_GLOBAL_LIBRARY_KEY);
            const library = normalizePresetGlobalPromptLibrary(result?.exists ? result.value : createEmptyPresetGlobalPromptLibrary());

            setPresetGlobalPromptLibraryRuntimeState(library, { loaded: true, loading: false, error: null });
            return library;
        } catch (error) {
            manager.globalLibraryLoading = false;
            manager.globalLibraryLoaded = false;
            manager.globalLibraryError = error?.message || String(error);
            syncPresetVuePromptListManagerState();
            throw error;
        } finally {
            manager.globalLibraryLoadPromise = null;
        }
    })();

    return manager.globalLibraryLoadPromise;
}

async function updatePresetGlobalPromptLibrary(mutator) {
    const manager = getPresetVuePromptListManagerState();
    const previousSave = manager.globalLibrarySavePromise || Promise.resolve();
    const run = async () => {
        const currentLibrary = await loadPresetGlobalPromptLibrary({ force: true, showLoading: false });
        const draft = normalizePresetGlobalPromptLibrary(currentLibrary);
        const nextLibrary = normalizePresetGlobalPromptLibrary(await mutator(draft) || draft);
        const database = await getPresetGlobalPromptLibraryDatabase();

        await database.set(PRESET_GLOBAL_LIBRARY_STORE, PRESET_GLOBAL_LIBRARY_KEY, nextLibrary);
        setPresetGlobalPromptLibraryRuntimeState(nextLibrary, { loaded: true, loading: false, error: null });
        return nextLibrary;
    };

    const savePromise = previousSave.then(run, run);
    const trackedPromise = savePromise.finally(() => {
        if (manager.globalLibrarySavePromise === trackedPromise) {
            manager.globalLibrarySavePromise = null;
        }
    });

    manager.globalLibrarySavePromise = trackedPromise;
    return manager.globalLibrarySavePromise;
}

async function getPresetGlobalPromptLibraryItem(itemId) {
    if (!itemId) {
        return null;
    }

    const library = await loadPresetGlobalPromptLibrary();
    return library.items.find(item => item.id === itemId) ?? null;
}

function getPresetGlobalLibraryDialogHost() {
    return document.querySelector('#completion_prompt_manager')
        || document.querySelector(OPENAI_SETTINGS_SELECTOR)
        || document.body;
}

function isPresetGlobalLibraryDialogOpen() {
    return (extensionState.presetGlobalLibraryDialogOpenCount ?? 0) > 0;
}

function beginPresetGlobalLibraryDialogOpen() {
    extensionState.presetGlobalLibraryDialogOpenCount = (extensionState.presetGlobalLibraryDialogOpenCount ?? 0) + 1;
}

function endPresetGlobalLibraryDialogOpen() {
    const next = (extensionState.presetGlobalLibraryDialogOpenCount ?? 0) - 1;
    extensionState.presetGlobalLibraryDialogOpenCount = Math.max(0, next);

    if (extensionState.presetGlobalLibraryDialogOpenCount > 0) {
        return;
    }

    if (extensionState.presetPromptListRebuildDeferredByDialog) {
        extensionState.presetPromptListRebuildDeferredByDialog = false;

        if (settings.presetSwitchOptimizationEnabled && isPromptManagerReadyForFastPresetSwitch()) {
            void renderPromptManagerListWithoutTokenStats();
        }
    }
}

function shouldAutoFocusPresetGlobalLibraryDialog() {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return true;
    }

    return !window.matchMedia('(pointer: coarse)').matches;
}

function isPresetGlobalLibraryDialogMobileLayout() {
    return Boolean(
        typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(max-width: 600px)').matches
    );
}

function clearPresetGlobalLibraryDialogLayerBounds(layer) {
    if (!(layer instanceof HTMLElement)) {
        return;
    }

    layer.style.removeProperty('--bai-bai-preset-global-library-dialog-top');
    layer.style.removeProperty('--bai-bai-preset-global-library-dialog-left');
    layer.style.removeProperty('--bai-bai-preset-global-library-dialog-width');
    layer.style.removeProperty('--bai-bai-preset-global-library-dialog-height');
}

function updatePresetGlobalLibraryDialogLayerBounds(host, layer) {
    if (!(host instanceof HTMLElement) || !(layer instanceof HTMLElement)) {
        return;
    }

    if (isPresetGlobalLibraryDialogMobileLayout()) {
        clearPresetGlobalLibraryDialogLayerBounds(layer);
        return;
    }

    const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 0;
    const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 0;

    if (!viewportWidth || !viewportHeight) {
        return;
    }

    const rect = host.getBoundingClientRect();
    const visibleVertically = rect.bottom > 0 && rect.top < viewportHeight;
    const visibleTop = visibleVertically ? Math.max(0, rect.top) : 0;
    const visibleBottom = visibleVertically ? Math.min(viewportHeight, rect.bottom) : viewportHeight;
    const width = Math.max(280, Math.min(rect.width || 420, viewportWidth));
    const left = Math.min(Math.max(0, rect.left), Math.max(0, viewportWidth - width));
    const availableHeight = Math.max(240, viewportHeight - visibleTop);
    const height = Math.min(availableHeight, Math.max(320, visibleBottom - visibleTop));
    const top = Math.min(visibleTop, Math.max(0, viewportHeight - height));

    layer.style.setProperty('--bai-bai-preset-global-library-dialog-top', `${top}px`);
    layer.style.setProperty('--bai-bai-preset-global-library-dialog-left', `${left}px`);
    layer.style.setProperty('--bai-bai-preset-global-library-dialog-width', `${width}px`);
    layer.style.setProperty('--bai-bai-preset-global-library-dialog-height', `${height}px`);
}

function showPresetGlobalLibraryDialog({
    title,
    message = '',
    fields = [],
    advancedFields = [],
    advancedSummary = t`高级属性（角色 / 默认开关 / 注入设置）`,
    advancedNote = '',
    confirmText = t`确定`,
    cancelText = t`取消`,
    danger = false,
} = {}) {
    const host = getPresetGlobalLibraryDialogHost();

    if (!(host instanceof HTMLElement)) {
        return Promise.resolve(null);
    }

    beginPresetGlobalLibraryDialogOpen();

    return new Promise(resolve => {
        const values = {};
        const previousHostPosition = host.style.position;
        const hadHostClass = host.classList.contains('bai-bai-preset-global-library-dialog-host');
        const layer = document.createElement('div');
        const dialog = document.createElement('div');
        const head = document.createElement('div');
        const titleElement = document.createElement('strong');
        const closeButton = document.createElement('span');
        const body = document.createElement('div');
        const actions = document.createElement('div');
        const cancelButton = document.createElement('span');
        const confirmButton = document.createElement('span');
        let updateDialogLayerBounds = null;

        let cleanedUp = false;
        const cleanup = result => {
            if (cleanedUp) {
                return;
            }
            cleanedUp = true;
            endPresetGlobalLibraryDialogOpen();
            document.removeEventListener('keydown', handleKeydown, true);

            if (updateDialogLayerBounds) {
                window.removeEventListener('resize', updateDialogLayerBounds);
                document.removeEventListener('scroll', updateDialogLayerBounds, true);
            }

            layer.remove();

            if (!hadHostClass && !host.querySelector('.bai-bai-preset-global-library-dialog-layer')) {
                host.classList.remove('bai-bai-preset-global-library-dialog-host');
                host.style.position = previousHostPosition;
            }

            resolve(result);
        };
        const confirm = () => cleanup({ ...values });
        const cancel = () => cleanup(null);
        const handleKeydown = event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                cancel();
                return;
            }

            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                confirm();
            }
        };
        const stopPropagation = event => event.stopPropagation();

        const appendFieldToContainer = (container, field) => {
            if (!field?.id) {
                return;
            }

            const fieldWrapper = document.createElement('div');
            const label = document.createElement('label');
            let control = null;

            fieldWrapper.className = 'bai-bai-preset-global-library-dialog-field';
            label.textContent = field.label || field.id;
            label.setAttribute('for', `bai_bai_preset_global_library_${field.id}`);

            if (field.type === 'textarea') {
                control = document.createElement('textarea');
                control.rows = Number(field.rows) || 8;
            } else if (field.type === 'select') {
                control = document.createElement('select');

                for (const option of field.options ?? []) {
                    const optionElement = document.createElement('option');

                    optionElement.value = String(option.value ?? '');
                    optionElement.textContent = String(option.label ?? option.value ?? '');
                    control.appendChild(optionElement);
                }
            } else {
                control = document.createElement('input');
                control.type = 'text';
            }

            control.id = `bai_bai_preset_global_library_${field.id}`;
            control.classList.add('text_pole');
            control.value = String(field.value ?? '');
            values[field.id] = control.value;
            control.addEventListener('input', () => {
                values[field.id] = control.value;
            });
            control.addEventListener('change', () => {
                values[field.id] = control.value;
            });

            if (field.copyable) {
                const fieldHead = document.createElement('div');
                const copyBtn = document.createElement('button');
                fieldHead.className = 'bai-bai-preset-global-library-dialog-field-head';
                copyBtn.type = 'button';
                copyBtn.className = 'bai-bai-preset-global-library-dialog-copy-btn';
                copyBtn.innerHTML = '<span class="fa-solid fa-copy"></span><span>复制</span>';
                copyBtn.addEventListener('click', async event => {
                    event.preventDefault();
                    event.stopPropagation();
                    const text = control.value || '';
                    try {
                        if (navigator.clipboard?.writeText) {
                            await navigator.clipboard.writeText(text);
                        } else {
                            control.focus();
                            control.select();
                            document.execCommand?.('copy');
                        }
                        toastr.success(t`已复制内容。`);
                    } catch {
                        control.focus();
                        control.select();
                        document.execCommand?.('copy');
                        toastr.success(t`已复制内容。`);
                    }
                });
                fieldHead.append(label, copyBtn);
                fieldWrapper.appendChild(fieldHead);
            } else {
                fieldWrapper.appendChild(label);
            }

            fieldWrapper.appendChild(control);
            container.appendChild(fieldWrapper);
        };

        host.classList.add('bai-bai-preset-global-library-dialog-host');
        layer.className = 'bai-bai-preset-global-library-dialog-layer';
        dialog.className = 'bai-bai-preset-global-library-dialog';
        dialog.tabIndex = -1;
        head.className = 'bai-bai-preset-global-library-dialog-head';
        body.className = 'bai-bai-preset-global-library-dialog-body';
        actions.className = 'bai-bai-preset-global-library-dialog-actions';
        titleElement.textContent = title || '';
        closeButton.className = 'menu_button fa-solid fa-xmark bai-bai-preset-global-library-dialog-button';
        closeButton.title = t`取消`;
        cancelButton.className = 'menu_button bai-bai-preset-global-library-dialog-button';
        cancelButton.textContent = cancelText;
        confirmButton.className = [
            'menu_button',
            'bai-bai-preset-global-library-dialog-button',
            danger ? 'bai-bai-preset-global-library-dialog-danger' : '',
        ].filter(Boolean).join(' ');
        confirmButton.textContent = confirmText;

        if (message) {
            const messageElement = document.createElement('div');

            messageElement.className = 'bai-bai-preset-global-library-dialog-message';
            messageElement.textContent = message;
            body.appendChild(messageElement);
        }

        for (const field of fields) {
            appendFieldToContainer(body, field);
        }

        if ((Array.isArray(advancedFields) && advancedFields.length > 0) || advancedNote) {
            const details = document.createElement('details');
            const summary = document.createElement('summary');
            const advancedBody = document.createElement('div');
            details.className = 'bai-bai-preset-global-library-dialog-advanced';
            summary.textContent = advancedSummary;
            advancedBody.className = 'bai-bai-preset-global-library-dialog-advanced-body';

            for (const field of advancedFields) {
                appendFieldToContainer(advancedBody, field);
            }

            if (advancedNote) {
                const noteEl = document.createElement('div');
                noteEl.className = 'bai-bai-preset-global-library-dialog-placement-note';
                noteEl.textContent = advancedNote;
                advancedBody.appendChild(noteEl);
            }

            details.append(summary, advancedBody);
            body.appendChild(details);
        }

        closeButton.addEventListener('click', cancel);
        cancelButton.addEventListener('click', cancel);
        confirmButton.addEventListener('click', confirm);
        layer.addEventListener('click', event => {
            if (event.target === layer) {
                cancel();
            }
        });
        dialog.addEventListener('mousedown', stopPropagation);
        dialog.addEventListener('pointerdown', stopPropagation);
        dialog.addEventListener('touchstart', stopPropagation, { passive: true });
        dialog.addEventListener('touchmove', stopPropagation, { passive: true });
        dialog.addEventListener('wheel', stopPropagation, { passive: true });
        dialog.addEventListener('click', stopPropagation);
        document.addEventListener('keydown', handleKeydown, true);

        head.append(titleElement, closeButton);
        actions.append(cancelButton, confirmButton);
        dialog.append(head, body, actions);
        layer.appendChild(dialog);
        host.appendChild(layer);
        updateDialogLayerBounds = () => updatePresetGlobalLibraryDialogLayerBounds(host, layer);
        updateDialogLayerBounds();
        window.addEventListener('resize', updateDialogLayerBounds);
        document.addEventListener('scroll', updateDialogLayerBounds, true);

        if (shouldAutoFocusPresetGlobalLibraryDialog()) {
            dialog.focus({ preventScroll: true });
        }
    });
}

function togglePresetVuePromptGlobalLibraryCollapsed() {
    const manager = getPresetVuePromptListManagerState();
    const model = manager.state;
    const nextCollapsed = !manager.globalLibraryCollapsed;
    const mountId = PRESET_VUE_GLOBAL_LIBRARY_ENTRY_ID;

    runPresetVuePromptBodyHeightTransition(mountId, !nextCollapsed, () => {
        manager.globalLibraryCollapsed = nextCollapsed;

        if (!nextCollapsed) {
            clearPresetVuePromptGroupBodyUnmountTimer(manager, mountId);
            setPresetVuePromptGroupBodyMounted(model, mountId, true);
        }

        const modelLibrary = model?.globalLibrary;

        if (modelLibrary) {
            modelLibrary.collapsed = nextCollapsed;
        }

        if (nextCollapsed) {
            schedulePresetVuePromptGroupBodyUnmount(mountId);
        }

        markPresetVuePromptListSyncSignatureCurrent();
    });
}

function togglePresetGlobalLibrarySelecting() {
    const manager = getPresetVuePromptListManagerState();
    manager.globalLibrarySelecting = !manager.globalLibrarySelecting;

    if (!manager.globalLibrarySelecting) {
        getPresetGlobalLibrarySelectedIds(manager).clear();
    }

    syncPresetVueGlobalLibrarySelectionState(manager.state);
}

function togglePresetGlobalLibrarySelectedItem(itemId) {
    if (!itemId) {
        return;
    }

    const manager = getPresetVuePromptListManagerState();
    const selectedIds = getPresetGlobalLibrarySelectedIds(manager);

    if (selectedIds.has(itemId)) {
        selectedIds.delete(itemId);
    } else {
        selectedIds.add(itemId);
    }

    syncPresetVueGlobalLibrarySelectionState(manager.state);
}

function getPresetGlobalLibrarySelectedItemIds() {
    const manager = getPresetVuePromptListManagerState();
    const selectedIds = getPresetGlobalLibrarySelectedIds(manager);
    // 按库内条目顺序返回,保证批量插入顺序稳定。
    return normalizePresetGlobalPromptLibraryItems(manager.globalLibraryItems)
        .map(item => item.id)
        .filter(id => selectedIds.has(id));
}

async function insertSelectedPresetGlobalLibraryItemsToCurrentPreset() {
    const ids = getPresetGlobalLibrarySelectedItemIds();

    if (ids.length === 0) {
        toastr.warning(t`请先选择要添加的条目。`);
        return;
    }

    const inserted = await insertPresetGlobalLibraryItemsToCurrentPreset(ids);

    if (inserted) {
        togglePresetGlobalLibrarySelecting();
    }
}

async function moveSelectedPresetGlobalLibraryItemsToGroup() {
    const ids = getPresetGlobalLibrarySelectedItemIds();

    if (ids.length === 0) {
        toastr.warning(t`请先选择要移动的条目。`);
        return;
    }

    const library = await loadPresetGlobalPromptLibrary();
    const result = await showPresetGlobalLibraryDialog({
        title: t`移动选中到分组`,
        fields: [{
            id: 'target',
            type: 'select',
            label: t`目标分组`,
            value: '',
            options: [
                { value: '', label: t`未分组` },
                ...library.groups.map(group => ({ value: group.id, label: group.name })),
            ],
        }],
        confirmText: t`移动`,
        cancelText: t`取消`,
    });

    if (!result) {
        return;
    }

    const targetGroupId = String(result.target || '').trim() || null;
    const idSet = new Set(ids);

    try {
        await updatePresetGlobalPromptLibrary(currentLibrary => {
            const validGroupIds = new Set(currentLibrary.groups.map(group => group.id));
            const groupId = targetGroupId && validGroupIds.has(targetGroupId) ? targetGroupId : null;
            currentLibrary.items = currentLibrary.items.map(item => idSet.has(item.id)
                ? { ...item, groupId }
                : item);
            return currentLibrary;
        });
        toastr.success(t`已移动 ${ids.length} 条。`);
        togglePresetGlobalLibrarySelecting();
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to move selected global library items`, error);
        toastr.error(t`移动条目失败。`);
    }
}

async function deleteSelectedPresetGlobalLibraryItems() {
    const ids = getPresetGlobalLibrarySelectedItemIds();

    if (ids.length === 0) {
        toastr.warning(t`请先选择要删除的条目。`);
        return;
    }

    const confirmed = await showPresetGlobalLibraryDialog({
        title: t`删除选中`,
        message: t`要删除选中的 ${ids.length} 条全局库条目吗？`,
        confirmText: t`删除`,
        cancelText: t`取消`,
        danger: true,
    });

    if (!confirmed) {
        return;
    }

    const idSet = new Set(ids);

    try {
        await updatePresetGlobalPromptLibrary(currentLibrary => {
            currentLibrary.items = currentLibrary.items.filter(item => !idSet.has(item.id));
            return currentLibrary;
        });
        toastr.success(t`已删除 ${ids.length} 条。`);
        togglePresetGlobalLibrarySelecting();
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to delete selected global library items`, error);
        toastr.error(t`删除条目失败。`);
    }
}

function getPresetPromptGroupNameById(promptId) {
    if (!promptId) {
        return '';
    }
    const groupState = getPresetPromptGroupState();
    const groupId = groupState?.prompts?.[promptId]?.groupId;
    if (!groupId) {
        return '';
    }
    const group = (Array.isArray(groupState?.groups) ? groupState.groups : [])
        .find(entry => entry?.id === groupId);
    return String(group?.name || '').trim();
}

function buildPlacementSignature(record) {
    if (!record) {
        return '';
    }
    return JSON.stringify({
        enabled: record.enabled !== false,
        groupName: record.groupName || '',
        prev: (record.anchor?.prevNeighbors || []).map(item => `${item.identifier}|${item.name}`),
        next: (record.anchor?.nextNeighbors || []).map(item => `${item.identifier}|${item.name}`),
        sysB: record.anchor?.nearestSystemBefore?.identifier || '',
        sysA: record.anchor?.nearestSystemAfter?.identifier || '',
        ratio: Math.round(Number(record.anchor?.relativeRatio || 0) * 1000),
    });
}

async function addPresetPromptToGlobalLibrary(promptId) {
    if (!promptId) {
        toastr.warning(t`没有找到要添加到全局库的条目。`);
        return false;
    }

    const sourcePrompt = promptManager?.getPromptById?.(promptId);

    if (!sourcePrompt) {
        toastr.warning(t`没有找到要添加到全局库的条目。`);
        return false;
    }

    const promptOrder = promptManager?.activeCharacter
        ? promptManager.getPromptOrderForCharacter?.(promptManager.activeCharacter)
        : null;
    const orderIndex = Array.isArray(promptOrder)
        ? promptOrder.findIndex(entry => entry?.identifier === promptId)
        : -1;
    const orderEntry = orderIndex >= 0
        ? promptOrder[orderIndex]
        : promptManager?.getPromptOrderEntry?.(promptManager.activeCharacter, promptId);
    const defaultAnchor = Array.isArray(promptOrder) && orderIndex >= 0
        ? buildDefaultAnchorFromRuntime(promptOrder, orderIndex)
        : null;

    const currentPresetName = getCurrentPresetNameForGlobalLibrary();
    const prompts = Array.isArray(promptManager?.serviceSettings?.prompts)
        ? promptManager.serviceSettings.prompts
        : [];
    const promptById = new Map(prompts.filter(p => p?.identifier).map(p => [String(p.identifier), p]));
    const presetPlacements = {};

    if (Array.isArray(promptOrder) && orderIndex >= 0 && currentPresetName) {
        const placement = buildGlobalLibraryPlacementRecord(promptOrder, promptById, orderIndex, {
            groupName: getPresetPromptGroupNameById(promptId),
            presetName: currentPresetName,
        });
        if (placement?.familyKey) {
            presetPlacements[placement.familyKey] = placement;
        }
    }

    const item = {
        id: uuidv4(),
        name: normalizePresetGlobalPromptLibraryName(sourcePrompt.name),
        content: typeof sourcePrompt.content === 'string' ? sourcePrompt.content : String(sourcePrompt.content ?? ''),
        role: normalizePresetGlobalLibraryRole(sourcePrompt.role),
        enabled: orderEntry ? orderEntry.enabled !== false : true,
        injection_position: normalizePresetGlobalLibraryInjectionPosition(sourcePrompt.injection_position),
        injection_depth: normalizePresetGlobalLibraryNumber(sourcePrompt.injection_depth, 4),
        injection_order: normalizePresetGlobalLibraryNumber(sourcePrompt.injection_order, 100),
        injection_trigger: normalizePresetGlobalLibraryTriggers(sourcePrompt.injection_trigger),
        forbid_overrides: Boolean(sourcePrompt.forbid_overrides),
        defaultAnchor,
        presetPlacements,
        groupId: null,
    };

    try {
        await updatePresetGlobalPromptLibrary(library => {
            library.items.push(item);
            return library;
        });
        const links = getCurrentPresetGlobalLibraryLinks();
        links[promptId] = { itemId: item.id, syncedAt: Date.now() };
        saveCurrentPresetGlobalLibraryLinks(links);
        toastr.success(Object.keys(presetPlacements).length > 0
            ? t`已添加到全局库，并记住在本预设系列中的位置。`
            : t`已添加到全局库。`);
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to add preset prompt to global library`, error);
        toastr.error(t`添加到全局库失败。`);
        return false;
    }
}

async function addPresetPromptsBatchToGlobalLibrary(promptIds) {
    const uniqueIds = Array.from(new Set((Array.isArray(promptIds) ? promptIds : []).filter(Boolean)));
    if (uniqueIds.length === 0) {
        toastr.warning(t`请先勾选要添加到全局库的条目。`);
        return { addedCount: 0, skippedCount: 0 };
    }

    const promptOrder = promptManager?.activeCharacter
        ? promptManager.getPromptOrderForCharacter?.(promptManager.activeCharacter)
        : null;
    const currentPresetName = getCurrentPresetNameForGlobalLibrary();
    const prompts = Array.isArray(promptManager?.serviceSettings?.prompts)
        ? promptManager.serviceSettings.prompts
        : [];
    const promptById = new Map(prompts.filter(p => p?.identifier).map(p => [String(p.identifier), p]));
    const links = getCurrentPresetGlobalLibraryLinks();
    const library = await loadPresetGlobalPromptLibrary({ showLoading: false });
    const existingItemIds = new Set(library.items.map(item => item.id));
    const existingNames = new Set(library.items.map(item => normalizePresetGlobalPromptLibraryName(item.name)));

    const itemsToAdd = [];
    const addedLinkPairs = [];
    let skippedCount = 0;

    for (const promptId of uniqueIds) {
        const sourcePrompt = promptManager?.getPromptById?.(promptId);
        if (!sourcePrompt) {
            skippedCount += 1;
            continue;
        }

        const linkedId = links[promptId]?.itemId;
        const normalizedName = normalizePresetGlobalPromptLibraryName(sourcePrompt.name);
        if ((linkedId && existingItemIds.has(linkedId)) || existingNames.has(normalizedName)) {
            skippedCount += 1;
            continue;
        }

        const orderIndex = Array.isArray(promptOrder)
            ? promptOrder.findIndex(entry => entry?.identifier === promptId)
            : -1;
        const orderEntry = orderIndex >= 0
            ? promptOrder[orderIndex]
            : promptManager?.getPromptOrderEntry?.(promptManager.activeCharacter, promptId);
        const defaultAnchor = Array.isArray(promptOrder) && orderIndex >= 0
            ? buildDefaultAnchorFromRuntime(promptOrder, orderIndex)
            : null;
        const presetPlacements = {};

        if (Array.isArray(promptOrder) && orderIndex >= 0 && currentPresetName) {
            const placement = buildGlobalLibraryPlacementRecord(promptOrder, promptById, orderIndex, {
                groupName: getPresetPromptGroupNameById(promptId),
                presetName: currentPresetName,
            });
            if (placement?.familyKey) {
                presetPlacements[placement.familyKey] = placement;
            }
        }

        const item = {
            id: uuidv4(),
            name: normalizedName,
            content: typeof sourcePrompt.content === 'string' ? sourcePrompt.content : String(sourcePrompt.content ?? ''),
            role: normalizePresetGlobalLibraryRole(sourcePrompt.role),
            enabled: orderEntry ? orderEntry.enabled !== false : true,
            injection_position: normalizePresetGlobalLibraryInjectionPosition(sourcePrompt.injection_position),
            injection_depth: normalizePresetGlobalLibraryNumber(sourcePrompt.injection_depth, 4),
            injection_order: normalizePresetGlobalLibraryNumber(sourcePrompt.injection_order, 100),
            injection_trigger: normalizePresetGlobalLibraryTriggers(sourcePrompt.injection_trigger),
            forbid_overrides: Boolean(sourcePrompt.forbid_overrides),
            defaultAnchor,
            presetPlacements,
            groupId: null,
        };

        itemsToAdd.push(item);
        addedLinkPairs.push([promptId, item.id]);
        existingItemIds.add(item.id);
        existingNames.add(normalizedName);
    }

    if (itemsToAdd.length === 0) {
        toastr.info(t`所选条目均已在全局库中，无需重复添加。`);
        return { addedCount: 0, skippedCount };
    }

    try {
        await updatePresetGlobalPromptLibrary(currentLibrary => {
            currentLibrary.items.push(...itemsToAdd);
            return currentLibrary;
        });
        const now = Date.now();
        for (const [promptId, itemId] of addedLinkPairs) {
            links[promptId] = { itemId, syncedAt: now };
        }
        saveCurrentPresetGlobalLibraryLinks(links);
        const skipNote = skippedCount > 0 ? `（跳过 ${skippedCount} 条已存在）` : '';
        toastr.success(`已批量添加 ${itemsToAdd.length} 条到全局库${skipNote}。`);
        return { addedCount: itemsToAdd.length, skippedCount };
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to batch add preset prompts to global library`, error);
        toastr.error(t`批量添加到全局库失败。`);
        return { addedCount: 0, skippedCount };
    }
}

let recordPlacementsDebounceTimer = null;

function scheduleRecordCurrentPresetGlobalLibraryPlacements(delayMs = 550) {
    if (recordPlacementsDebounceTimer !== null) {
        clearTimeout(recordPlacementsDebounceTimer);
    }

    recordPlacementsDebounceTimer = setTimeout(() => {
        recordPlacementsDebounceTimer = null;
        void recordCurrentPresetGlobalLibraryPlacements({ silent: true }).catch(error => {
            console.debug(`${LOG_PREFIX} Failed to auto-record global library placements`, error);
        });
    }, delayMs);
}

async function recordCurrentPresetGlobalLibraryPlacements({ silent = false } = {}) {
    const currentPresetName = getCurrentPresetNameForGlobalLibrary();
    const familyKey = getPresetFamilyKey(currentPresetName);

    if (!familyKey || !promptManager?.activeCharacter || !Array.isArray(promptManager.serviceSettings?.prompts)) {
        if (!silent) {
            toastr.warning(t`当前预设尚未就绪，无法记录位置。`);
        }
        return { recordedCount: 0, changedCount: 0 };
    }

    const promptOrder = promptManager.getPromptOrderForCharacter?.(promptManager.activeCharacter);
    if (!Array.isArray(promptOrder) || promptOrder.length === 0) {
        if (!silent) {
            toastr.warning(t`当前预设条目列表为空。`);
        }
        return { recordedCount: 0, changedCount: 0 };
    }

    const library = await loadPresetGlobalPromptLibrary({ showLoading: false });
    if (!library.items.length) {
        if (!silent) {
            toastr.info(t`全局库暂无条目。`);
        }
        return { recordedCount: 0, changedCount: 0 };
    }

    const prompts = promptManager.serviceSettings.prompts;
    const promptById = new Map(prompts.filter(p => p?.identifier).map(p => [String(p.identifier), p]));
    const links = getCurrentPresetGlobalLibraryLinks();
    const orderIndexByPromptId = new Map();
    for (let i = 0; i < promptOrder.length; i += 1) {
        const id = String(promptOrder[i]?.identifier || '').trim();
        if (id && !orderIndexByPromptId.has(id)) {
            orderIndexByPromptId.set(id, i);
        }
    }

    const itemById = new Map(library.items.map(item => [item.id, item]));
    const matchedOrderIndexByItemId = new Map();

    // 1. 优先用 links 精确关联
    for (const [promptId, meta] of Object.entries(links)) {
        const itemId = String(meta?.itemId || '').trim();
        if (!itemId || !itemById.has(itemId) || matchedOrderIndexByItemId.has(itemId)) {
            continue;
        }
        const orderIndex = orderIndexByPromptId.get(promptId);
        if (Number.isInteger(orderIndex)) {
            matchedOrderIndexByItemId.set(itemId, { promptId, orderIndex });
        }
    }

    // 2. 兜底按同名/标准化名匹配
    for (const item of library.items) {
        if (matchedOrderIndexByItemId.has(item.id)) {
            continue;
        }
        const exactName = String(item.name || '').trim();
        const normName = normalizePresetEntryName(item.name);

        for (let i = 0; i < promptOrder.length; i += 1) {
            const promptId = String(promptOrder[i]?.identifier || '').trim();
            const prompt = promptById.get(promptId);
            if (!prompt) {
                continue;
            }
            const promptExact = String(prompt.name || '').trim();
            const promptNorm = normalizePresetEntryName(prompt.name);
            if (
                (exactName && promptExact === exactName)
                || (normName && normName.length >= 2 && promptNorm === normName)
            ) {
                matchedOrderIndexByItemId.set(item.id, { promptId, orderIndex: i });
                break;
            }
        }
    }

    if (matchedOrderIndexByItemId.size === 0) {
        if (!silent) {
            toastr.info(t`当前预设中未检测到来自全局库（或与全局库同名）的条目，请先从全局库添加到预设并摆好位置。`);
        }
        return { recordedCount: 0, changedCount: 0 };
    }

    const now = Date.now();
    const nextPlacementByItemId = new Map();
    let changedCount = 0;
    let linksUpdated = false;

    for (const [itemId, { promptId, orderIndex }] of matchedOrderIndexByItemId.entries()) {
        const item = itemById.get(itemId);
        if (!item) {
            continue;
        }
        const placement = buildGlobalLibraryPlacementRecord(promptOrder, promptById, orderIndex, {
            groupName: getPresetPromptGroupNameById(promptId),
            presetName: currentPresetName,
            updatedAt: now,
        });
        if (!placement) {
            continue;
        }

        const prevPlacement = item.presetPlacements?.[familyKey] ?? null;
        if (buildPlacementSignature(prevPlacement) !== buildPlacementSignature(placement)) {
            changedCount += 1;
        }
        nextPlacementByItemId.set(itemId, placement);

        if (links[promptId]?.itemId !== itemId) {
            links[promptId] = { itemId, syncedAt: now };
            linksUpdated = true;
        }
    }

    if (linksUpdated) {
        saveCurrentPresetGlobalLibraryLinks(links);
    }

    if (changedCount > 0 || !silent) {
        await updatePresetGlobalPromptLibrary(currentLibrary => {
            currentLibrary.items = currentLibrary.items.map(entry => {
                const nextPlacement = nextPlacementByItemId.get(entry.id);
                if (!nextPlacement) {
                    return entry;
                }
                return {
                    ...entry,
                    presetPlacements: {
                        ...(entry.presetPlacements || {}),
                        [familyKey]: nextPlacement,
                    },
                };
            });
            return currentLibrary;
        });
    }

    if (!silent) {
        toastr.success(`已记住 ${nextPlacementByItemId.size} 条全局库条目在当前预设系列中的位置与开关状态；下次打开同系列新版点「插回原位」即可一键套用。`);
    }

    return { recordedCount: nextPlacementByItemId.size, changedCount };
}

function buildLiveTargetEntriesForPlacement(promptOrder) {
    const prompts = Array.isArray(promptManager?.serviceSettings?.prompts)
        ? promptManager.serviceSettings.prompts
        : [];
    const promptById = new Map(prompts.filter(p => p?.identifier).map(p => [String(p.identifier), p]));
    const groupState = getPresetPromptGroupState();
    const groupsById = new Map(
        (Array.isArray(groupState?.groups) ? groupState.groups : [])
            .filter(group => group?.id && String(group.name || '').trim())
            .map(group => [group.id, String(group.name).trim()]),
    );
    const targetGroupNames = new Set(groupsById.values());
    const targetGroupsByName = new Map(
        (Array.isArray(groupState?.groups) ? groupState.groups : [])
            .filter(group => group?.id && String(group.name || '').trim())
            .map(group => [String(group.name).trim(), group]),
    );

    const entries = promptOrder.map(orderEntry => {
        const identifier = String(orderEntry?.identifier || '').trim();
        const prompt = promptById.get(identifier);
        const groupId = groupState?.prompts?.[identifier]?.groupId;
        return {
            identifier,
            name: String(prompt?.name ?? '').trim() || identifier,
            enabled: orderEntry?.enabled !== false,
            groupName: groupId ? (groupsById.get(groupId) || '') : '',
        };
    });

    return { entries, groupState, targetGroupNames, targetGroupsByName };
}

function insertSingleItemByFamilyPlacement(promptOrder, orderEntry, placement) {
    const { entries, groupState, targetGroupNames, targetGroupsByName } = buildLiveTargetEntriesForPlacement(promptOrder);
    const resolved = resolveGlobalLibraryPlacementForOrder(placement, entries, targetGroupNames);

    if (!resolved) {
        promptOrder.unshift(orderEntry);
        return { inserted: true, groupDirty: false, resolved: null };
    }

    orderEntry.enabled = resolved.enabled !== false;
    const clampedIndex = Math.max(0, Math.min(promptOrder.length, resolved.index));
    promptOrder.splice(clampedIndex, 0, orderEntry);

    let groupDirty = false;
    if (resolved.targetGroupName && targetGroupsByName.has(resolved.targetGroupName)) {
        const targetGroup = targetGroupsByName.get(resolved.targetGroupName);
        if (!groupState.prompts || typeof groupState.prompts !== 'object') {
            groupState.prompts = {};
        }
        groupState.prompts[orderEntry.identifier] = { groupId: targetGroup.id };
        groupDirty = true;
    }

    return { inserted: true, groupDirty, resolved };
}

async function applyRecordedGlobalLibraryPlacementsToCurrentPreset() {
    const currentPresetName = getCurrentPresetNameForGlobalLibrary();
    const familyKey = getPresetFamilyKey(currentPresetName);

    if (
        !familyKey
        || !promptManager?.activeCharacter
        || !Array.isArray(promptManager.serviceSettings?.prompts)
        || typeof promptManager.addPrompt !== 'function'
    ) {
        toastr.warning(t`当前预设列表不可用，无法插回全局库条目。`);
        return false;
    }

    const promptOrder = promptManager.getPromptOrderForCharacter?.(promptManager.activeCharacter);
    if (!Array.isArray(promptOrder)) {
        toastr.warning(t`当前预设列表不可用。`);
        return false;
    }

    const library = await loadPresetGlobalPromptLibrary();
    const recordedItems = library.items.filter(item => Boolean(item?.presetPlacements?.[familyKey]));

    if (recordedItems.length === 0) {
        toastr.info(t`当前预设系列还没有记住位置的全局库条目。可先在旧版摆好位置后点图钉图标记住位置。`);
        return false;
    }

    const matchContext = getCurrentPresetPromptMatchContext();
    const pendingItems = recordedItems
        .filter(item => !isGlobalLibraryItemPresentInPresetContext(item, matchContext))
        .sort((a, b) => {
            const ratioA = Number(a.presetPlacements?.[familyKey]?.anchor?.relativeRatio ?? 0);
            const ratioB = Number(b.presetPlacements?.[familyKey]?.anchor?.relativeRatio ?? 0);
            return ratioA - ratioB;
        });

    if (pendingItems.length === 0) {
        toastr.info(`当前预设已包含本系列全部 ${recordedItems.length} 条已记位置的全局库条目。`);
        return false;
    }

    const counts = promptManager.tokenHandler?.getCounts?.();
    const links = getCurrentPresetGlobalLibraryLinks();
    const now = Date.now();
    let groupStateDirty = false;
    let insertedCount = 0;

    for (const item of pendingItems) {
        const placement = item.presetPlacements[familyKey];
        const promptId = createUniquePresetPromptIdentifier();
        const promptName = createPresetGlobalPromptInsertName(item.name);

        promptManager.addPrompt({
            name: promptName,
            role: item.role || 'system',
            content: item.content,
            injection_position: item.injection_position ?? 0,
            injection_depth: item.injection_depth ?? 4,
            injection_order: item.injection_order ?? 100,
            injection_trigger: Array.isArray(item.injection_trigger) ? [...item.injection_trigger] : [],
            forbid_overrides: Boolean(item.forbid_overrides),
            system_prompt: false,
            marker: false,
        }, promptId);

        const createdPrompt = promptManager.getPromptById?.(promptId);
        if (createdPrompt) {
            createdPrompt.role = item.role || 'system';
            createdPrompt.injection_position = item.injection_position ?? 0;
            createdPrompt.injection_depth = item.injection_depth ?? 4;
            createdPrompt.injection_order = item.injection_order ?? 100;
            createdPrompt.injection_trigger = Array.isArray(item.injection_trigger) ? [...item.injection_trigger] : [];
            createdPrompt.forbid_overrides = Boolean(item.forbid_overrides);
            createdPrompt.system_prompt = false;
            createdPrompt.marker = false;
        }

        const orderEntry = { identifier: promptId, enabled: placement.enabled !== false };
        const result = insertSingleItemByFamilyPlacement(promptOrder, orderEntry, placement);
        if (result.groupDirty) {
            groupStateDirty = true;
        }

        links[promptId] = { itemId: item.id, syncedAt: now };
        if (counts) {
            counts[promptId] = null;
        }
        insertedCount += 1;
        promptManager.log?.(`Applied global library placement: ${item.id} -> ${promptId}.`);
    }

    if (groupStateDirty) {
        savePresetPromptGroupSettings({ force: true });
    }

    saveCurrentPresetGlobalLibraryLinks(links);
    refreshPresetPromptListAfterCopy();

    try {
        markPresetPromptServiceSettingsSavePending();
        markOpenAiPresetSavePending();
        await flushPendingPresetPromptChanges({ includeOpenAiPresetSaves: false });
        const skippedCount = recordedItems.length - insertedCount;
        const skipNote = skippedCount > 0 ? `（跳过 ${skippedCount} 条已存在）` : '';
        toastr.success(`已按记住的位置插回 ${insertedCount} 条到当前列表${skipNote}；暂未存盘，确认后请手动保存预设。`);
        refreshPromptManagerTokensDebounced();
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to apply recorded global library placements`, error);
        toastr.error(t`按已记位置插入失败。`);
        return false;
    }
}

function getCurrentPresetGlobalLibraryLinks() {
    const raw = readCurrentPresetExtensionField(PRESET_GLOBAL_LIBRARY_LINKS_EXTENSION_PATH);
    return raw && typeof raw === 'object' ? { ...raw } : {};
}

function saveCurrentPresetGlobalLibraryLinks(links) {
    if (!oai_settings || typeof oai_settings !== 'object') {
        return false;
    }

    if (!oai_settings.extensions || typeof oai_settings.extensions !== 'object') {
        oai_settings.extensions = {};
    }

    setObjectPath(oai_settings.extensions, PRESET_GLOBAL_LIBRARY_LINKS_EXTENSION_PATH, links);

    if (promptManager?.serviceSettings && promptManager.serviceSettings !== oai_settings) {
        if (!promptManager.serviceSettings.extensions || typeof promptManager.serviceSettings.extensions !== 'object') {
            promptManager.serviceSettings.extensions = {};
        }
        setObjectPath(promptManager.serviceSettings.extensions, PRESET_GLOBAL_LIBRARY_LINKS_EXTENSION_PATH, structuredClone(links));
    }

    return true;
}

async function insertPresetGlobalPromptLibraryItemToCurrentPreset(itemId) {
    return insertPresetGlobalLibraryItemsToCurrentPreset(itemId ? [itemId] : []);
}

async function insertPresetGlobalLibraryGroupToCurrentPreset(groupId) {
    if (!groupId) {
        return false;
    }

    const library = await loadPresetGlobalPromptLibrary();
    const ids = library.items
        .filter(item => item.groupId === groupId)
        .map(item => item.id);

    if (ids.length === 0) {
        toastr.warning(t`这个分组里还没有条目。`);
        return false;
    }

    return insertPresetGlobalLibraryItemsToCurrentPreset(ids);
}

async function insertPresetGlobalLibraryItemsToCurrentPreset(itemIds) {
    const ids = Array.isArray(itemIds) ? itemIds.filter(Boolean) : [];

    if (ids.length === 0) {
        toastr.warning(t`没有要添加的全局库条目。`);
        return false;
    }

    if (
        !promptManager?.activeCharacter
        || !Array.isArray(promptManager.serviceSettings?.prompts)
        || typeof promptManager.addPrompt !== 'function'
    ) {
        toastr.warning(t`当前无法添加全局库条目。`);
        return false;
    }

    const promptOrder = promptManager.getPromptOrderForCharacter?.(promptManager.activeCharacter);

    if (!Array.isArray(promptOrder)) {
        toastr.warning(t`当前预设列表不可用。`);
        return false;
    }

    const library = await loadPresetGlobalPromptLibrary();
    const itemsById = new Map(library.items.map(item => [item.id, item]));
    const items = ids.map(id => itemsById.get(id)).filter(Boolean);

    if (items.length === 0) {
        toastr.warning(t`没有找到要添加的全局库条目。`);
        return false;
    }

    const target = await choosePresetGlobalPromptInsertTarget(items);

    if (!target) {
        return false;
    }

    const counts = promptManager.tokenHandler?.getCounts?.();
    const links = getCurrentPresetGlobalLibraryLinks();
    const slotCursor = new Map();
    const now = Date.now();
    const currentFamilyKey = getCurrentPresetFamilyKeyForGlobalLibrary();
    let groupStateDirty = false;

    const orderedItems = target?.type === 'family-placement' && currentFamilyKey
        ? [...items].sort((a, b) => {
            const ratioA = Number(a.presetPlacements?.[currentFamilyKey]?.anchor?.relativeRatio ?? 0);
            const ratioB = Number(b.presetPlacements?.[currentFamilyKey]?.anchor?.relativeRatio ?? 0);
            return ratioA - ratioB;
        })
        : items;

    for (const item of orderedItems) {
        const promptId = createUniquePresetPromptIdentifier();
        const promptName = createPresetGlobalPromptInsertName(item.name);

        promptManager.addPrompt({
            name: promptName,
            role: item.role || 'system',
            content: item.content,
            injection_position: item.injection_position ?? 0,
            injection_depth: item.injection_depth ?? 4,
            injection_order: item.injection_order ?? 100,
            injection_trigger: Array.isArray(item.injection_trigger) ? [...item.injection_trigger] : [],
            forbid_overrides: Boolean(item.forbid_overrides),
            system_prompt: false,
            marker: false,
        }, promptId);

        const createdPrompt = promptManager.getPromptById?.(promptId);
        if (createdPrompt) {
            createdPrompt.role = item.role || 'system';
            createdPrompt.injection_position = item.injection_position ?? 0;
            createdPrompt.injection_depth = item.injection_depth ?? 4;
            createdPrompt.injection_order = item.injection_order ?? 100;
            createdPrompt.injection_trigger = Array.isArray(item.injection_trigger) ? [...item.injection_trigger] : [];
            createdPrompt.forbid_overrides = Boolean(item.forbid_overrides);
            createdPrompt.system_prompt = false;
            createdPrompt.marker = false;
        }

        const familyPlacement = target?.type === 'family-placement' && currentFamilyKey
            ? item.presetPlacements?.[currentFamilyKey]
            : null;

        if (familyPlacement) {
            const orderEntry = { identifier: promptId, enabled: familyPlacement.enabled !== false };
            const placed = insertSingleItemByFamilyPlacement(promptOrder, orderEntry, familyPlacement);
            if (placed.groupDirty) {
                groupStateDirty = true;
            }
        } else {
            insertPresetGlobalPromptOrderEntry(
                promptOrder,
                { identifier: promptId, enabled: item.enabled !== false },
                target,
                item,
                slotCursor,
            );
        }
        links[promptId] = { itemId: item.id, syncedAt: now };

        if (counts) {
            counts[promptId] = null;
        }

        promptManager.log?.(`Added global library prompt: ${item.id} -> ${promptId}.`);
    }

    if (groupStateDirty) {
        savePresetPromptGroupSettings({ force: true });
    }

    saveCurrentPresetGlobalLibraryLinks(links);
    refreshPresetPromptListAfterCopy();

    try {
        markPresetPromptServiceSettingsSavePending();
        markOpenAiPresetSavePending();
        await flushPendingPresetPromptChanges({ includeOpenAiPresetSaves: false });
        if (target?.type !== 'family-placement') {
            scheduleRecordCurrentPresetGlobalLibraryPlacements(200);
        }
        toastr.success(orderedItems.length > 1 ? t`已添加 ${orderedItems.length} 条到当前列表（暂未存盘）。` : t`已添加到当前列表（暂未存盘）。`);
        refreshPromptManagerTokensDebounced();
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to save global library prompt insert`, error);
        toastr.error(t`添加到当前预设后更新状态失败。`);
        return false;
    }
}

async function choosePresetGlobalPromptInsertTarget(items = []) {
    const groupState = getPresetPromptGroupState();
    const groups = Array.isArray(groupState?.groups)
        ? groupState.groups.filter(group => group?.id && String(group.name || '').trim())
        : [];
    const currentFamilyKey = getCurrentPresetFamilyKeyForGlobalLibrary();
    const hasFamilyPlacement = Boolean(
        currentFamilyKey
        && Array.isArray(items)
        && items.some(item => Boolean(item?.presetPlacements?.[currentFamilyKey])),
    );
    const singleFamilyPlacement = items.length === 1 && currentFamilyKey
        ? items[0]?.presetPlacements?.[currentFamilyKey]
        : null;
    const hasRecordedAnchor = Array.isArray(items) && items.some(item => Boolean(item?.defaultAnchor));
    const singleAnchorLabel = items.length === 1 ? items[0]?.defaultAnchor?.label : '';
    const options = [];

    if (hasFamilyPlacement) {
        options.push({
            value: 'family-placement',
            label: singleFamilyPlacement?.label
                ? `按本系列已记位置（${singleFamilyPlacement.label} · ${singleFamilyPlacement.enabled ? '开启' : '关闭'}）`
                : t`按本预设系列已记住的位置（推荐）`,
        });
    }

    if (hasRecordedAnchor) {
        options.push({
            value: 'auto',
            label: singleAnchorLabel
                ? `按记录的系统参考位置（${singleAnchorLabel}）`
                : t`按各条记录的系统参考位置`,
        });
    }

    options.push(
        { value: 'top', label: t`独立在预设最上方` },
        { value: 'before:chatHistory', label: t`插入在「聊天记录」之前` },
        { value: 'after:chatHistory', label: t`紧跟在「聊天记录」之后` },
        { value: 'bottom', label: t`独立在预设最底部` },
        ...groups.map(group => ({
            value: `group:${group.id}`,
            label: `放入分组：${group.name}`,
        })),
    );

    const defaultValue = hasFamilyPlacement
        ? 'family-placement'
        : hasRecordedAnchor
            ? 'auto'
            : 'top';

    const result = await showPresetGlobalLibraryDialog({
        title: t`添加到当前预设`,
        fields: [{
            id: 'target',
            type: 'select',
            label: t`添加位置`,
            value: defaultValue,
            options,
        }],
        confirmText: t`添加`,
        cancelText: t`取消`,
    });

    if (!result) {
        return null;
    }

    const choice = String(result.target || 'top');

    if (choice === 'family-placement') {
        return { type: 'family-placement' };
    }
    if (choice === 'auto') {
        return { type: 'auto' };
    }
    if (choice === 'top') {
        return { type: 'top' };
    }
    if (choice === 'bottom') {
        return { type: 'bottom' };
    }
    if (choice.startsWith('before:')) {
        return { type: 'anchor', position: 'before', anchorId: choice.slice(7) };
    }
    if (choice.startsWith('after:')) {
        return { type: 'anchor', position: 'after', anchorId: choice.slice(6) };
    }
    if (choice.startsWith('group:')) {
        return { type: 'group', groupId: choice.slice(6) };
    }

    return { type: 'top' };
}

function insertPresetGlobalPromptAtSlot(promptOrder, orderEntry, { slotKey, baseIndex }, slotCursor) {
    const previousId = slotCursor instanceof Map ? slotCursor.get(slotKey) : null;
    let insertIndex = baseIndex;

    if (previousId) {
        const prevIndex = promptOrder.findIndex(entry => entry?.identifier === previousId);
        if (prevIndex >= 0) {
            insertIndex = prevIndex + 1;
        }
    }

    const clampedIndex = Math.max(0, Math.min(promptOrder.length, insertIndex));
    promptOrder.splice(clampedIndex, 0, orderEntry);

    if (slotCursor instanceof Map) {
        slotCursor.set(slotKey, orderEntry.identifier);
    }
}

function resolveAnchorSlotForPromptOrder(promptOrder, anchorSpec) {
    if (!anchorSpec || anchorSpec.position === 'top') {
        return { slotKey: 'top', baseIndex: 0 };
    }

    if (anchorSpec.position === 'bottom') {
        return { slotKey: 'bottom', baseIndex: promptOrder.length };
    }

    if ((anchorSpec.position === 'before' || anchorSpec.position === 'after') && anchorSpec.anchorId) {
        const anchorIndex = promptOrder.findIndex(entry => entry?.identifier === anchorSpec.anchorId);
        if (anchorIndex >= 0) {
            return {
                slotKey: `${anchorSpec.position}:${anchorSpec.anchorId}`,
                baseIndex: anchorSpec.position === 'before' ? anchorIndex : anchorIndex + 1,
            };
        }
        return anchorSpec.position === 'after'
            ? { slotKey: 'bottom', baseIndex: promptOrder.length }
            : { slotKey: 'top', baseIndex: 0 };
    }

    return { slotKey: 'top', baseIndex: 0 };
}

function insertPresetGlobalPromptOrderEntry(promptOrder, orderEntry, target, item = null, slotCursor = null) {
    if (!Array.isArray(promptOrder) || !orderEntry?.identifier) {
        return;
    }

    if (target?.type === 'auto') {
        const slot = resolveAnchorSlotForPromptOrder(promptOrder, item?.defaultAnchor || null);
        insertPresetGlobalPromptAtSlot(promptOrder, orderEntry, slot, slotCursor);
        return;
    }

    if (target?.type === 'anchor') {
        const slot = resolveAnchorSlotForPromptOrder(promptOrder, target);
        insertPresetGlobalPromptAtSlot(promptOrder, orderEntry, slot, slotCursor);
        return;
    }

    if (target?.type === 'bottom') {
        promptOrder.push(orderEntry);
        return;
    }

    if (target?.type !== 'group' || !target.groupId) {
        insertPresetGlobalPromptAtSlot(promptOrder, orderEntry, { slotKey: 'top', baseIndex: 0 }, slotCursor);
        return;
    }

    const groupState = getPresetPromptGroupState();
    const groupExists = Array.isArray(groupState.groups)
        && groupState.groups.some(group => group?.id === target.groupId);

    if (!groupExists) {
        insertPresetGlobalPromptAtSlot(promptOrder, orderEntry, { slotKey: 'top', baseIndex: 0 }, slotCursor);
        return;
    }

    if (!groupState.prompts || typeof groupState.prompts !== 'object') {
        groupState.prompts = {};
    }

    const groupPromptIds = new Set(
        Object.entries(groupState.prompts ?? {})
            .filter(([, meta]) => meta?.groupId === target.groupId)
            .map(([promptId]) => promptId),
    );
    let insertIndex = 0;

    for (let index = 0; index < promptOrder.length; index += 1) {
        if (groupPromptIds.has(promptOrder[index]?.identifier)) {
            insertIndex = index + 1;
        }
    }

    promptOrder.splice(insertIndex, 0, orderEntry);
    groupState.prompts[orderEntry.identifier] = { groupId: target.groupId };
    savePresetPromptGroupSettings({ force: true });
}

async function syncPresetGlobalPromptLibraryItemToCurrentPreset(itemId) {
    const item = await getPresetGlobalPromptLibraryItem(itemId);

    if (!item) {
        toastr.warning(t`没有找到这个全局库条目。`);
        return false;
    }

    if (!Array.isArray(promptManager?.serviceSettings?.prompts)) {
        toastr.warning(t`当前预设列表不可用。`);
        return false;
    }

    const links = getCurrentPresetGlobalLibraryLinks();
    const matchedIds = new Set();

    for (const [promptId, meta] of Object.entries(links)) {
        if (meta?.itemId === itemId && promptManager.getPromptById?.(promptId)) {
            matchedIds.add(promptId);
        }
    }

    if (matchedIds.size === 0) {
        const targetName = normalizePresetGlobalPromptLibraryName(item.name);
        for (const prompt of promptManager.serviceSettings.prompts) {
            if (prompt?.identifier && normalizePresetGlobalPromptLibraryName(prompt.name) === targetName) {
                matchedIds.add(prompt.identifier);
            }
        }
    }

    if (matchedIds.size === 0) {
        toastr.warning(t`当前预设中未找到来自该全局库条目的对应项，可先点击 + 添加到当前预设。`);
        return false;
    }

    const counts = promptManager.tokenHandler?.getCounts?.();
    const now = Date.now();
    let updatedCount = 0;

    for (const promptId of matchedIds) {
        const prompt = promptManager.getPromptById?.(promptId);
        if (!prompt) {
            continue;
        }

        prompt.content = item.content;
        prompt.role = item.role || 'system';
        prompt.injection_position = item.injection_position ?? 0;
        prompt.injection_depth = item.injection_depth ?? 4;
        prompt.injection_order = item.injection_order ?? 100;
        prompt.injection_trigger = Array.isArray(item.injection_trigger) ? [...item.injection_trigger] : [];
        prompt.forbid_overrides = Boolean(item.forbid_overrides);
        links[promptId] = { itemId: item.id, syncedAt: now };

        if (counts) {
            counts[promptId] = null;
        }

        updatedCount += 1;
    }

    if (updatedCount === 0) {
        toastr.warning(t`当前预设中未找到可同步的条目。`);
        return false;
    }

    saveCurrentPresetGlobalLibraryLinks(links);
    refreshPresetPromptListAfterCopy();

    try {
        markPresetPromptServiceSettingsSavePending();
        markOpenAiPresetSavePending();
        await flushPendingPresetPromptChanges({ includeOpenAiPresetSaves: false });
        toastr.success(updatedCount > 1
            ? `已同步最新内容到当前预设的 ${updatedCount} 条对应项。`
            : `已将「${item.name}」同步到当前预设。`);
        refreshPromptManagerTokensDebounced();
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to sync global library item to preset`, error);
        toastr.error(t`同步到当前预设后保存失败。`);
        return false;
    }
}

function createPresetGlobalPromptInsertName(name) {
    const baseName = normalizePresetGlobalPromptLibraryName(name);
    const existingNames = new Set(
        (promptManager?.serviceSettings?.prompts ?? [])
            .map(prompt => prompt?.name)
            .filter(name => typeof name === 'string'),
    );

    if (!existingNames.has(baseName)) {
        return baseName;
    }

    for (let index = 2; index < 1000; index++) {
        const candidate = `${baseName} ${index}`;

        if (!existingNames.has(candidate)) {
            return candidate;
        }
    }

    return `${baseName} ${Date.now()}`;
}

async function editPresetGlobalPromptLibraryItem(itemId) {
    const item = await getPresetGlobalPromptLibraryItem(itemId);

    if (!item) {
        toastr.warning(t`没有找到这个全局库条目。`);
        return false;
    }

    const placementSummaryList = Object.values(item.presetPlacements || {})
        .filter(Boolean)
        .map(record => `${record.sourcePresetName || record.familyKey}：${record.label}（${record.enabled ? '开启' : '关闭'}）`);

    const result = await showPresetGlobalLibraryDialog({
        title: t`编辑全局库条目`,
        fields: [
            {
                id: 'name',
                type: 'text',
                label: t`名称`,
                value: item.name,
            },
            {
                id: 'content',
                type: 'textarea',
                label: t`内容`,
                value: item.content,
                rows: 12,
                copyable: true,
            },
        ],
        advancedSummary: t`高级属性（角色 / 默认开关 / 注入设置）`,
        advancedFields: [
            {
                id: 'role',
                type: 'select',
                label: t`角色 (Role)`,
                value: item.role || 'system',
                options: [
                    { value: 'system', label: 'System' },
                    { value: 'user', label: 'User' },
                    { value: 'assistant', label: 'Assistant' },
                ],
            },
            {
                id: 'enabled',
                type: 'select',
                label: t`默认开关`,
                value: item.enabled === false ? 'false' : 'true',
                options: [
                    { value: 'true', label: t`默认开启` },
                    { value: 'false', label: t`默认关闭` },
                ],
            },
            {
                id: 'injection_position',
                type: 'select',
                label: t`注入位置`,
                value: String(item.injection_position ?? 0),
                options: [
                    { value: '0', label: t`相对顺序 (Relative)` },
                    { value: '1', label: t`聊天内注入 (In-Chat)` },
                ],
            },
            {
                id: 'injection_depth',
                type: 'text',
                label: t`注入深度 (Depth)`,
                value: String(item.injection_depth ?? 4),
            },
            {
                id: 'injection_order',
                type: 'text',
                label: t`注入顺序 (Order)`,
                value: String(item.injection_order ?? 100),
            },
        ],
        advancedNote: placementSummaryList.length > 0
            ? `已记住的预设位置：${placementSummaryList.join('；')}`
            : '',
        confirmText: t`保存`,
        cancelText: t`取消`,
    });

    if (!result) {
        return false;
    }

    const normalizedName = normalizePresetGlobalPromptLibraryName(result.name);
    const nextContent = typeof result.content === 'string' ? result.content : String(result.content ?? '');
    const nextRole = normalizePresetGlobalLibraryRole(result.role);
    const nextEnabled = result.enabled !== 'false';
    const nextPosition = normalizePresetGlobalLibraryInjectionPosition(result.injection_position);
    const nextDepth = normalizePresetGlobalLibraryNumber(result.injection_depth, item.injection_depth ?? 4);
    const nextOrder = normalizePresetGlobalLibraryNumber(result.injection_order, item.injection_order ?? 100);

    try {
        await updatePresetGlobalPromptLibrary(library => {
            library.items = library.items.map(entry => entry.id === itemId
                ? {
                    ...entry,
                    id: entry.id,
                    name: normalizedName,
                    content: nextContent,
                    role: nextRole,
                    enabled: nextEnabled,
                    injection_position: nextPosition,
                    injection_depth: nextDepth,
                    injection_order: nextOrder,
                }
                : entry);
            return library;
        });
        toastr.success(t`已更新全局库条目。`);
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to edit preset global library item`, error);
        toastr.error(t`更新全局库条目失败。`);
        return false;
    }
}

async function deletePresetGlobalPromptLibraryItem(itemId) {
    const item = await getPresetGlobalPromptLibraryItem(itemId);

    if (!item) {
        toastr.warning(t`没有找到这个全局库条目。`);
        return false;
    }

    const confirmed = await showPresetGlobalLibraryDialog({
        title: t`删除全局库条目`,
        message: t`要删除这个全局库条目吗？`,
        confirmText: t`删除`,
        cancelText: t`取消`,
        danger: true,
    });

    if (!confirmed) {
        return false;
    }

    try {
        await updatePresetGlobalPromptLibrary(library => {
            library.items = library.items.filter(entry => entry.id !== itemId);
            return library;
        });
        toastr.success(t`已删除全局库条目。`);
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to delete preset global library item`, error);
        toastr.error(t`删除全局库条目失败。`);
        return false;
    }
}

// 拖拽落地:vue-draggable 已就地改动 model.globalLibrary 的 ungrouped / groups[].children,
// 从中读出每个条目的最终归属与顺序,写回权威 library 并持久化。失败时重载还原。
async function handlePresetGlobalLibraryDrop() {
    const model = getPresetVuePromptListManagerState().state;
    const library = model?.globalLibrary;

    if (!library) {
        return;
    }

    const desired = [];
    const seen = new Set();
    const pushNode = (node, groupId) => {
        if (!node?.id || seen.has(node.id)) {
            return;
        }
        seen.add(node.id);
        desired.push({ id: node.id, groupId: groupId || null });
    };

    for (const node of Array.isArray(library.ungrouped) ? library.ungrouped : []) {
        pushNode(node, null);
    }

    for (const group of Array.isArray(library.groups) ? library.groups : []) {
        for (const node of Array.isArray(group.children) ? group.children : []) {
            pushNode(node, group.groupId);
        }
    }

    const desiredById = new Map(desired.map(entry => [entry.id, entry.groupId]));

    try {
        await updatePresetGlobalPromptLibrary(currentLibrary => {
            const validGroupIds = new Set(currentLibrary.groups.map(group => group.id));
            const remaining = currentLibrary.items.slice();
            const reordered = [];

            for (const entry of desired) {
                const index = remaining.findIndex(item => item.id === entry.id);

                if (index === -1) {
                    continue;
                }

                const [item] = remaining.splice(index, 1);
                item.groupId = entry.groupId && validGroupIds.has(entry.groupId) ? entry.groupId : null;
                reordered.push(item);
            }

            for (const item of remaining) {
                if (desiredById.has(item.id)) {
                    const groupId = desiredById.get(item.id);
                    item.groupId = groupId && validGroupIds.has(groupId) ? groupId : null;
                }
                reordered.push(item);
            }

            currentLibrary.items = reordered;
            return currentLibrary;
        });
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to persist global library drag`, error);
        toastr.error(t`移动全局库条目失败。`);
        void loadPresetGlobalPromptLibrary({ force: true, showLoading: false });
    }
}

async function createPresetGlobalLibraryGroup() {
    const result = await showPresetGlobalLibraryDialog({
        title: t`新建分组`,
        fields: [{
            id: 'name',
            type: 'text',
            label: t`分组名称`,
            value: '',
        }],
        confirmText: t`创建`,
        cancelText: t`取消`,
    });

    if (!result) {
        return false;
    }

    const name = normalizePresetGlobalPromptLibraryName(result.name);

    try {
        await updatePresetGlobalPromptLibrary(library => {
            library.groups.push({ id: uuidv4(), name, collapsed: false });
            return library;
        });
        toastr.success(t`已新建分组。`);
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to create global library group`, error);
        toastr.error(t`新建分组失败。`);
        return false;
    }
}

async function renamePresetGlobalLibraryGroup(groupId) {
    if (!groupId) {
        return false;
    }

    const library = await loadPresetGlobalPromptLibrary();
    const group = library.groups.find(entry => entry.id === groupId);

    if (!group) {
        toastr.warning(t`没有找到这个分组。`);
        return false;
    }

    const result = await showPresetGlobalLibraryDialog({
        title: t`重命名分组`,
        fields: [{
            id: 'name',
            type: 'text',
            label: t`分组名称`,
            value: group.name,
        }],
        confirmText: t`保存`,
        cancelText: t`取消`,
    });

    if (!result) {
        return false;
    }

    const name = normalizePresetGlobalPromptLibraryName(result.name);

    try {
        await updatePresetGlobalPromptLibrary(currentLibrary => {
            currentLibrary.groups = currentLibrary.groups.map(entry => entry.id === groupId
                ? { ...entry, name }
                : entry);
            return currentLibrary;
        });
        toastr.success(t`已重命名分组。`);
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to rename global library group`, error);
        toastr.error(t`重命名分组失败。`);
        return false;
    }
}

async function deletePresetGlobalLibraryGroup(groupId) {
    if (!groupId) {
        return false;
    }

    const library = await loadPresetGlobalPromptLibrary();
    const group = library.groups.find(entry => entry.id === groupId);

    if (!group) {
        toastr.warning(t`没有找到这个分组。`);
        return false;
    }

    const confirmed = await showPresetGlobalLibraryDialog({
        title: t`删除分组`,
        message: t`删除分组后,组内条目会移到未分组,条目本身不会被删除。确定删除吗？`,
        confirmText: t`删除`,
        cancelText: t`取消`,
        danger: true,
    });

    if (!confirmed) {
        return false;
    }

    try {
        await updatePresetGlobalPromptLibrary(currentLibrary => {
            currentLibrary.groups = currentLibrary.groups.filter(entry => entry.id !== groupId);
            currentLibrary.items = currentLibrary.items.map(item => item.groupId === groupId
                ? { ...item, groupId: null }
                : item);
            return currentLibrary;
        });
        toastr.success(t`已删除分组。`);
        return true;
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to delete global library group`, error);
        toastr.error(t`删除分组失败。`);
        return false;
    }
}

function togglePresetGlobalLibraryGroupCollapsed(groupId) {
    if (!groupId) {
        return;
    }

    // UI-only state: expanding/collapsing global-library groups must not hit storage.
    const model = getPresetVuePromptListManagerState().state;
    const modelGroup = model?.globalLibrary?.groups?.find(group => group.groupId === groupId);
    const nextCollapsed = modelGroup ? !modelGroup.collapsed : true;

    if (modelGroup) {
        modelGroup.collapsed = nextCollapsed;
    }

    const manager = getPresetVuePromptListManagerState();
    manager.globalLibraryGroups = normalizePresetGlobalPromptLibraryGroups(manager.globalLibraryGroups)
        .map(group => group.id === groupId ? { ...group, collapsed: nextCollapsed } : group);
    markPresetVuePromptListSyncSignatureCurrent();
}

function getPresetGlobalLibraryItemIdFromAction(action) {
    const row = action instanceof Element
        ? action.closest('.bai-bai-preset-global-library-prompt[data-preset-global-library-id]')
        : null;

    return row?.dataset?.presetGlobalLibraryId || null;
}

function getPresetGlobalLibraryGroupIdFromAction(action) {
    const group = action instanceof Element
        ? action.closest('[data-preset-global-library-group-id]')
        : null;

    return group?.dataset?.presetGlobalLibraryGroupId || null;
}

function getPresetPromptIdFromAction(action) {
    const row = action instanceof Element
        ? action.closest(`${PRESET_PROMPT_MANAGER_LIST_SELECTOR} li.completion_prompt_manager_prompt[data-pm-identifier]`)
        : null;

    return row?.dataset?.pmIdentifier || null;
}

function isPresetPromptAssignedToExistingGroup(promptId) {
    if (!promptId) {
        return false;
    }

    const groupState = getPresetPromptGroupState();
    const groupId = groupState.prompts?.[promptId]?.groupId;

    return Boolean(groupId && groupState.groups?.some(group => group?.id === groupId));
}

export {
    addPresetPromptToGlobalLibrary,
    addPresetPromptsBatchToGlobalLibrary,
    applyRecordedGlobalLibraryPlacementsToCurrentPreset,
    beginPresetGlobalLibraryDialogOpen,
    buildPresetVueGlobalLibraryDraggableProps,
    buildPresetVueGlobalLibraryItem,
    canPutPresetVueGlobalLibraryItem,
    choosePresetGlobalPromptInsertTarget,
    clearPresetGlobalLibraryDialogLayerBounds,
    createEmptyPresetGlobalPromptLibrary,
    createPresetGlobalLibraryGroup,
    createPresetGlobalPromptInsertName,
    deletePresetGlobalLibraryGroup,
    deletePresetGlobalPromptLibraryItem,
    deleteSelectedPresetGlobalLibraryItems,
    editPresetGlobalPromptLibraryItem,
    endPresetGlobalLibraryDialogOpen,
    ensureBaiBaoKuBridge,
    getPresetGlobalLibraryDialogHost,
    getPresetGlobalLibraryGroupIdFromAction,
    getPresetGlobalLibraryItemIdFromAction,
    getPresetGlobalLibrarySelectedIds,
    getPresetGlobalLibrarySelectedItemIds,
    getPresetGlobalPromptLibraryDatabase,
    getPresetGlobalPromptLibraryItem,
    getPresetPromptIdFromAction,
    handlePresetGlobalLibraryDrop,
    hydratePresetGlobalPromptLibrarySyncOnStartup,
    insertPresetGlobalLibraryGroupToCurrentPreset,
    insertPresetGlobalLibraryItemsToCurrentPreset,
    insertPresetGlobalPromptLibraryItemToCurrentPreset,
    insertPresetGlobalPromptOrderEntry,
    insertSelectedPresetGlobalLibraryItemsToCurrentPreset,
    isPresetGlobalLibraryDialogMobileLayout,
    isPresetGlobalLibraryDialogOpen,
    isPresetPromptAssignedToExistingGroup,
    loadPresetGlobalPromptLibrary,
    moveSelectedPresetGlobalLibraryItemsToGroup,
    normalizePresetGlobalPromptLibrary,
    normalizePresetGlobalPromptLibraryGroups,
    normalizePresetGlobalPromptLibraryItems,
    normalizePresetGlobalPromptLibraryName,
    pruneGlobalLibrarySelectionToItems,
    recordCurrentPresetGlobalLibraryPlacements,
    renamePresetGlobalLibraryGroup,
    renderPresetVueGlobalLibraryDraggable,
    renderPresetVueGlobalLibraryGroup,
    renderPresetVueGlobalLibrarySelectionBar,
    renderPresetVuePromptGlobalLibrary,
    renderPresetVuePromptGlobalLibraryRow,
    scheduleRecordCurrentPresetGlobalLibraryPlacements,
    setPresetGlobalPromptLibraryRuntimeState,
    shouldAutoFocusPresetGlobalLibraryDialog,
    showPresetGlobalLibraryDialog,
    syncPresetGlobalPromptLibraryItemToCurrentPreset,
    syncPresetVueGlobalLibraryGroupList,
    syncPresetVueGlobalLibraryModelState,
    syncPresetVueGlobalLibraryNodeList,
    syncPresetVueGlobalLibrarySelectionState,
    togglePresetGlobalLibraryGroupCollapsed,
    togglePresetGlobalLibrarySelectedItem,
    togglePresetGlobalLibrarySelecting,
    togglePresetVuePromptGlobalLibraryCollapsed,
    updatePresetGlobalLibraryDialogLayerBounds,
    updatePresetGlobalPromptLibrary,
};
