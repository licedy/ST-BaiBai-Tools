import { CHAT_BACKUP_ITEM_INTRINSIC_FALLBACK_PX, CHAT_BACKUP_ITEM_INTRINSIC_SIZE_VAR, CHAT_BACKUP_ITEM_SELECTOR, CHAT_BACKUP_LIST_SELECTOR, CHAT_MANAGEMENT_LIST_SELECTOR, CHAT_MANAGEMENT_POPUP_SELECTOR, FAST_CHAT_LIST_SCROLL_STYLE_ID } from './constants.js';
import { extensionState, settings } from './state.js';

function applyFastChatListScrollOptimization() {
    const existingStyle = document.getElementById(FAST_CHAT_LIST_SCROLL_STYLE_ID);

    if (!settings.chatListScrollOptimizationEnabled) {
        existingStyle?.remove();
        clearChatBackupItemIntrinsicHeightMeasurement();
        return;
    }

    if (!existingStyle) {
        const style = document.createElement('style');
        style.id = FAST_CHAT_LIST_SCROLL_STYLE_ID;
        style.textContent = `
${CHAT_MANAGEMENT_POPUP_SELECTOR} ${CHAT_MANAGEMENT_LIST_SELECTOR} > .select_chat_block_wrapper {
    content-visibility: auto;
    contain: layout paint style;
    contain-intrinsic-size: 72px;
}

${CHAT_MANAGEMENT_POPUP_SELECTOR} ${CHAT_BACKUP_LIST_SELECTOR} > ${CHAT_BACKUP_ITEM_SELECTOR} {
    content-visibility: auto;
    contain: layout paint style;
    contain-intrinsic-size: auto var(${CHAT_BACKUP_ITEM_INTRINSIC_SIZE_VAR}, ${CHAT_BACKUP_ITEM_INTRINSIC_FALLBACK_PX}px);
}
`;
        document.head.append(style);
    }

    const popup = document.querySelector(CHAT_MANAGEMENT_POPUP_SELECTOR);
    if (popup) {
        observeChatBackupListIntrinsicHeight(popup);
    }
}

function observeChatBackupListIntrinsicHeight(popup) {
    if (!(popup instanceof Element)) {
        return false;
    }

    const list = popup.querySelector(CHAT_BACKUP_LIST_SELECTOR);
    if (list instanceof HTMLElement) {
        extensionState.chatBackupListAttachObserver?.disconnect();
        extensionState.chatBackupListAttachObserver = null;

        if (extensionState.chatBackupListObserverTarget !== list) {
            extensionState.chatBackupListMutationObserver?.disconnect();
            extensionState.chatBackupListResizeObserver?.disconnect();

            extensionState.chatBackupListObserverTarget = list;
            extensionState.chatBackupListMutationObserver = new MutationObserver(() => {
                scheduleChatBackupItemIntrinsicHeightMeasurement(popup);
            });
            extensionState.chatBackupListMutationObserver.observe(list, {
                childList: true,
            });

            extensionState.chatBackupListResizeObserver = typeof ResizeObserver === 'function'
                ? new ResizeObserver(() => {
                    scheduleChatBackupItemIntrinsicHeightMeasurement(popup);
                })
                : null;
            extensionState.chatBackupListResizeObserver?.observe(list);
        }

        scheduleChatBackupItemIntrinsicHeightMeasurement(popup);
        return true;
    }

    if (extensionState.chatBackupListAttachObserver) {
        return false;
    }

    const attachObserver = new MutationObserver(() => {
        if (observeChatBackupListIntrinsicHeight(popup)) {
            attachObserver.disconnect();
            if (extensionState.chatBackupListAttachObserver === attachObserver) {
                extensionState.chatBackupListAttachObserver = null;
            }
        }
    });
    attachObserver.observe(popup, {
        childList: true,
        subtree: true,
    });
    extensionState.chatBackupListAttachObserver = attachObserver;
    return false;
}

function scheduleChatBackupItemIntrinsicHeightMeasurement(popup) {
    if (!settings.chatListScrollOptimizationEnabled || !(popup instanceof Element)) {
        return;
    }

    if (extensionState.chatBackupItemMeasureFrame !== undefined
        && extensionState.chatBackupItemMeasureFrame !== null) {
        return;
    }

    extensionState.chatBackupItemMeasureFrame = requestAnimationFrame(() => {
        extensionState.chatBackupItemMeasureFrame = null;
        measureChatBackupItemIntrinsicHeight(popup);
    });
}

function measureChatBackupItemIntrinsicHeight(popup) {
    const list = popup.querySelector(CHAT_BACKUP_LIST_SELECTOR);
    if (!(list instanceof HTMLElement)) {
        return;
    }

    if (!list.classList.contains('open')) {
        return;
    }

    const listRect = list.getBoundingClientRect();
    const item = list.firstElementChild;

    if (!(item instanceof HTMLElement) || !item.matches(CHAT_BACKUP_ITEM_SELECTOR)) {
        return;
    }

    const itemRect = item.getBoundingClientRect();
    if (itemRect.height <= 0 || itemRect.bottom <= listRect.top || itemRect.top >= listRect.bottom) {
        return;
    }

    const measuredHeight = Math.ceil(itemRect.height);
    if (!Number.isFinite(measuredHeight) || measuredHeight <= 0) {
        return;
    }

    const previousHeight = Number(list.dataset.baiBaiToolkitBackupItemHeight || 0);
    if (previousHeight === measuredHeight) {
        return;
    }

    list.dataset.baiBaiToolkitBackupItemHeight = String(measuredHeight);
    list.style.setProperty(CHAT_BACKUP_ITEM_INTRINSIC_SIZE_VAR, `${measuredHeight}px`);
}

function clearChatBackupItemIntrinsicHeightMeasurement() {
    if (extensionState.chatBackupItemMeasureFrame !== undefined
        && extensionState.chatBackupItemMeasureFrame !== null) {
        cancelAnimationFrame(extensionState.chatBackupItemMeasureFrame);
    }

    extensionState.chatBackupItemMeasureFrame = null;
    extensionState.chatBackupListAttachObserver?.disconnect();
    extensionState.chatBackupListAttachObserver = null;
    extensionState.chatBackupListMutationObserver?.disconnect();
    extensionState.chatBackupListMutationObserver = null;
    extensionState.chatBackupListResizeObserver?.disconnect();
    extensionState.chatBackupListResizeObserver = null;
    extensionState.chatBackupListObserverTarget = null;
}

function observeChatManagementPopupCleanup() {
    if (extensionState.chatManagementPopupObserver) {
        return true;
    }

    const popup = document.querySelector(CHAT_MANAGEMENT_POPUP_SELECTOR);
    if (!popup) {
        return false;
    }

    let wasVisible = isElementDisplayed(popup);
    const observer = new MutationObserver(() => {
        const isVisible = isElementDisplayed(popup);

        if (wasVisible && !isVisible) {
            clearChatManagementPopupContent(popup);
        }

        if (!wasVisible && isVisible) {
            scheduleChatBackupItemIntrinsicHeightMeasurement(popup);
        }
        wasVisible = isVisible;
    });

    observer.observe(popup, {
        attributes: true,
        attributeFilter: ['style', 'class'],
    });

    observeChatBackupListIntrinsicHeight(popup);
    extensionState.chatManagementPopupObserver = observer;
    return true;
}

function isElementDisplayed(element) {
    return getComputedStyle(element).display !== 'none';
}

function clearChatManagementPopupContent(popup) {
    if (!settings.chatListAutoClearEnabled) {
        return;
    }

    const list = popup.querySelector(CHAT_MANAGEMENT_LIST_SELECTOR);

    if (!list || !list.children.length) {
        return;
    }

    list.replaceChildren();
}

export {
    applyFastChatListScrollOptimization,
    clearChatBackupItemIntrinsicHeightMeasurement,
    clearChatManagementPopupContent,
    isElementDisplayed,
    measureChatBackupItemIntrinsicHeight,
    observeChatBackupListIntrinsicHeight,
    observeChatManagementPopupCleanup,
    scheduleChatBackupItemIntrinsicHeightMeasurement,
};
