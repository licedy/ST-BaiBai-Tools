// 扩展面板左右分栏整理 — DOM 监听、无损搬运、可逆还原与设置绑定
// 职责：
// 1. 启用时将酒馆扩展面板整理为「左栏（#extensions_settings）= 系统自带 / 右栏（#extensions_settings2）= 外来安装」；
// 2. 仅移动所在栏位不符的节点（原地搬运 DOM 节点，不克隆不重绘，零破坏其他插件事件与状态）；
// 3. 通过轻量化 childList MutationObserver 自动归位异步晚加载的第三方插件；
// 4. 关闭开关时按 WeakMap 原始记录无损还原全部扩展至原栏位，无需刷新页面。
import * as script from '@sillytavern/script';
import { LOG_PREFIX } from './constants.js';
import {
    classifyExtensionItem,
    extractExtensionElementMeta,
    isMovableExtensionElement,
} from './extensionPanelSortCore.js';
import { extensionState, saveExtensionSettings, settings } from './state.js';

const EXTENSION_PANEL_SORT_STATE_KEY = '__baiBaiToolkitExtensionPanelSort';
const LEFT_COLUMN_SELECTOR = '#extensions_settings';
const RIGHT_COLUMN_SELECTOR = '#extensions_settings2';

function getExtensionPanelSortState() {
    return extensionState[EXTENSION_PANEL_SORT_STATE_KEY] ??= {
        installed: false,
        observer: null,
        debounceTimer: null,
        settleTimers: [],
        isMutating: false,
        originSeq: 0,
        originMap: new WeakMap(),
        trackedElements: new Set(),
        refreshStatusUi: null,
    };
}

function getExtensionColumns() {
    if (typeof document === 'undefined') {
        return { leftCol: null, rightCol: null };
    }
    return {
        leftCol: document.querySelector(LEFT_COLUMN_SELECTOR),
        rightCol: document.querySelector(RIGHT_COLUMN_SELECTOR),
    };
}

function recordElementOrigin(state, element, columnId) {
    if (!element || state.originMap.has(element)) {
        return;
    }
    state.originSeq += 1;
    state.originMap.set(element, {
        originalColumnId: columnId,
        seq: state.originSeq,
    });
    state.trackedElements.add(element);
}

function collectMovableChildren(columnEl, columnId, state) {
    if (!columnEl) {
        return [];
    }
    const items = [];
    for (const child of Array.from(columnEl.children)) {
        if (!isMovableExtensionElement(child)) {
            continue;
        }
        recordElementOrigin(state, child, columnId);
        items.push(child);
    }
    return items;
}

function updateStatusSummary(leftCount, rightCount) {
    const state = getExtensionPanelSortState();
    if (typeof state.refreshStatusUi === 'function') {
        try {
            state.refreshStatusUi(leftCount, rightCount);
        } catch {
            // ignore
        }
    }
}

/**
 * 执行一次左右分栏整理。仅搬运当前栏位不正确的扩展节点。
 */
function sortExtensionPanelColumns() {
    const state = getExtensionPanelSortState();
    const { leftCol, rightCol } = getExtensionColumns();
    if (!leftCol || !rightCol) {
        return { leftCount: 0, rightCount: 0, moved: 0 };
    }

    const leftItems = collectMovableChildren(leftCol, 'left', state);
    const rightItems = collectMovableChildren(rightCol, 'right', state);

    if (settings.extensionPanelSortEnabled !== true) {
        updateStatusSummary(leftItems.length, rightItems.length);
        return { leftCount: leftItems.length, rightCount: rightItems.length, moved: 0 };
    }

    const overrideOptions = {
        forceLeftText: String(settings.extensionPanelSortForceLeft || ''),
        forceRightText: String(settings.extensionPanelSortForceRight || ''),
    };

    const allItems = [...leftItems, ...rightItems];
    let moved = 0;

    state.isMutating = true;
    try {
        for (const item of allItems) {
            const meta = extractExtensionElementMeta(item);
            const decision = classifyExtensionItem(meta, overrideOptions);
            const targetCol = decision.column === 'left' ? leftCol : rightCol;

            if (item.parentElement !== targetCol) {
                targetCol.appendChild(item);
                moved += 1;
            }
        }
    } catch (error) {
        console.warn(`${LOG_PREFIX} [扩展分栏] 整理扩展栏位时发生异常`, error);
    } finally {
        state.isMutating = false;
    }

    const finalLeftCount = Array.from(leftCol.children).filter(isMovableExtensionElement).length;
    const finalRightCount = Array.from(rightCol.children).filter(isMovableExtensionElement).length;
    updateStatusSummary(finalLeftCount, finalRightCount);

    if (moved > 0) {
        console.debug(`${LOG_PREFIX} [扩展分栏] 已整理 ${moved} 个扩展（左栏 ${finalLeftCount} / 右栏 ${finalRightCount}）`);
    }

    return { leftCount: finalLeftCount, rightCount: finalRightCount, moved };
}

/**
 * 关闭开关时，将已搬运过的扩展按原始记录无损还原回原栏位。
 */
function restoreExtensionPanelColumns() {
    const state = getExtensionPanelSortState();
    const { leftCol, rightCol } = getExtensionColumns();
    if (!leftCol || !rightCol) {
        return 0;
    }

    const tracked = Array.from(state.trackedElements).filter(el => el && el.isConnected);
    tracked.sort((a, b) => (state.originMap.get(a)?.seq || 0) - (state.originMap.get(b)?.seq || 0));

    let restored = 0;
    state.isMutating = true;
    try {
        for (const el of tracked) {
            const origin = state.originMap.get(el);
            if (!origin) continue;
            const targetCol = origin.originalColumnId === 'left' ? leftCol : rightCol;
            if (el.parentElement !== targetCol) {
                targetCol.appendChild(el);
                restored += 1;
            }
        }
    } catch (error) {
        console.warn(`${LOG_PREFIX} [扩展分栏] 还原扩展栏位时发生异常`, error);
    } finally {
        state.isMutating = false;
    }

    const finalLeftCount = Array.from(leftCol.children).filter(isMovableExtensionElement).length;
    const finalRightCount = Array.from(rightCol.children).filter(isMovableExtensionElement).length;
    updateStatusSummary(finalLeftCount, finalRightCount);
    return restored;
}

function clearScheduledTimers(state) {
    if (state.debounceTimer !== null) {
        clearTimeout(state.debounceTimer);
        state.debounceTimer = null;
    }
    for (const timer of state.settleTimers) {
        clearTimeout(timer);
    }
    state.settleTimers = [];
}

function scheduleExtensionPanelSort(delayMs = 120) {
    const state = getExtensionPanelSortState();
    if (settings.extensionPanelSortEnabled !== true) {
        return;
    }
    if (state.debounceTimer !== null) {
        clearTimeout(state.debounceTimer);
    }
    state.debounceTimer = setTimeout(() => {
        state.debounceTimer = null;
        sortExtensionPanelColumns();
    }, delayMs);
}

function disconnectObserver(state) {
    if (state.observer) {
        try {
            state.observer.disconnect();
        } catch {
            // ignore
        }
        state.observer = null;
    }
}

function ensureObserverInstalled(state) {
    if (state.observer || typeof MutationObserver !== 'function') {
        return;
    }
    const { leftCol, rightCol } = getExtensionColumns();
    if (!leftCol || !rightCol) {
        return;
    }

    const observer = new MutationObserver((mutations) => {
        if (state.isMutating || settings.extensionPanelSortEnabled !== true) {
            return;
        }
        const hasChildChange = mutations.some(m => m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0));
        if (hasChildChange) {
            scheduleExtensionPanelSort(120);
        }
    });

    observer.observe(leftCol, { childList: true });
    observer.observe(rightCol, { childList: true });
    state.observer = observer;
}

function installExtensionPanelSortLifecycle() {
    const state = getExtensionPanelSortState();
    if (state.installed) {
        return;
    }
    state.installed = true;

    const { eventSource, event_types } = script;
    if (eventSource && event_types?.APP_READY) {
        eventSource.on(event_types.APP_READY, () => {
            if (settings.extensionPanelSortEnabled === true) {
                applyExtensionPanelSort();
            }
        });
    }
}

function applyExtensionPanelSort() {
    installExtensionPanelSortLifecycle();
    const state = getExtensionPanelSortState();
    clearScheduledTimers(state);

    if (settings.extensionPanelSortEnabled === true) {
        ensureObserverInstalled(state);
        sortExtensionPanelColumns();
        // 兜底覆盖晚于柏宝箱初始化才异步挂载的第三方插件
        for (const delay of [350, 1200, 3000]) {
            const timer = setTimeout(() => {
                if (settings.extensionPanelSortEnabled === true) {
                    ensureObserverInstalled(state);
                    sortExtensionPanelColumns();
                }
            }, delay);
            state.settleTimers.push(timer);
        }
    } else {
        disconnectObserver(state);
        restoreExtensionPanelColumns();
    }
}

function bindExtensionPanelSortSettings({ saveSettings = saveExtensionSettings } = {}) {
    installExtensionPanelSortLifecycle();

    const enabledEl = $('#bai_bai_toolkit_extension_panel_sort_enabled');
    const optionsPanel = $('#bai_bai_toolkit_extension_panel_sort_options');
    const statusEl = $('#bai_bai_toolkit_extension_panel_sort_status');
    const runNowBtn = $('#bai_bai_toolkit_extension_panel_sort_run_now');
    const forceLeftEl = $('#bai_bai_toolkit_extension_panel_sort_force_left');
    const forceRightEl = $('#bai_bai_toolkit_extension_panel_sort_force_right');

    if (!enabledEl.length) {
        return;
    }

    const persist = () => {
        saveSettings?.();
    };

    const renderCounts = (leftCount, rightCount) => {
        if (!statusEl.length) return;
        const cols = getExtensionColumns();
        const l = Number.isInteger(leftCount)
            ? leftCount
            : (cols.leftCol ? Array.from(cols.leftCol.children).filter(isMovableExtensionElement).length : 0);
        const r = Number.isInteger(rightCount)
            ? rightCount
            : (cols.rightCol ? Array.from(cols.rightCol.children).filter(isMovableExtensionElement).length : 0);
        statusEl.text(`当前分栏统计：左栏 ${l} 个 / 右栏 ${r} 个`);
    };

    const syncVisibility = () => {
        optionsPanel.toggle(settings.extensionPanelSortEnabled === true);
        renderCounts();
    };

    enabledEl
        .prop('checked', settings.extensionPanelSortEnabled === true)
        .off('input.baiBaiToolkitExtensionPanelSort')
        .on('input.baiBaiToolkitExtensionPanelSort', function () {
            settings.extensionPanelSortEnabled = Boolean($(this).prop('checked'));
            persist();
            applyExtensionPanelSort();
            syncVisibility();
        });

    forceLeftEl
        .val(String(settings.extensionPanelSortForceLeft || ''))
        .off('input.baiBaiToolkitExtensionPanelSort')
        .on('input.baiBaiToolkitExtensionPanelSort', function () {
            settings.extensionPanelSortForceLeft = String($(this).val() || '');
            persist();
            scheduleExtensionPanelSort(200);
        });

    forceRightEl
        .val(String(settings.extensionPanelSortForceRight || ''))
        .off('input.baiBaiToolkitExtensionPanelSort')
        .on('input.baiBaiToolkitExtensionPanelSort', function () {
            settings.extensionPanelSortForceRight = String($(this).val() || '');
            persist();
            scheduleExtensionPanelSort(200);
        });

    runNowBtn
        .off('click.baiBaiToolkitExtensionPanelSort')
        .on('click.baiBaiToolkitExtensionPanelSort', function () {
            const res = sortExtensionPanelColumns();
            globalThis.toastr?.info(
                `分栏已刷新：左栏 ${res.leftCount} 个 / 右栏 ${res.rightCount} 个`,
                '扩展面板分栏整理',
                { timeOut: 2000 },
            );
        });

    getExtensionPanelSortState().refreshStatusUi = renderCounts;
    syncVisibility();
}

export {
    applyExtensionPanelSort,
    bindExtensionPanelSortSettings,
    restoreExtensionPanelColumns,
    sortExtensionPanelColumns,
};
