// 减少酒馆键盘扫描（纯前端本地化实现，兼容 TauriTavern 2.5 与原版酒馆）:
// 酒馆原生 legacy-controls.js / keyboard.js 会挂全局 document.body MutationObserver(childList + subtree)，
// 每次流式 token 更新或消息渲染改动 #chat 子树时，都会对变动节点调用 querySelectorAll(SELECTORS)
// 扫描 .menu_button / .inline-drawer-toggle / .custom_interactable 等并改写 tabindex。
// 本模块通过给 #chat 标记 .not_focusable 并短路 #chat 子树内的 legacy-controls 选择器扫描，
// 在纯前端彻底消除流式生成与长聊天渲染时的冗余 DOM 扫描开销。
import { event_types, eventSource } from '@sillytavern/script';
import { isMobile } from '@sillytavern/scripts/RossAscends-mods';
import { extensionState, settings } from './state.js';

const KEYBOARD_SCAN_REDUCTION_STATE_KEY = 'chatKeyboardScanReductionState';
const KEYBOARD_SCAN_QSA_PATCH_FLAG = '__baiBaiToolkitKeyboardScanReductionPatched';
const KEYBOARD_SCAN_SELECTOR_MARKER = '.custom_interactable';
const KEYBOARD_SCAN_MANAGED_ATTR = 'data-bai-bai-chat-not-focusable';

function getChatKeyboardScanReductionState() {
    return extensionState[KEYBOARD_SCAN_REDUCTION_STATE_KEY] ??= {
        installed: false,
    };
}

function isChatKeyboardScanReductionEnabled() {
    return settings.chatKeyboardScanReductionEnabled !== false;
}

function syncChatElementNotFocusableClass() {
    if (typeof document === 'undefined') {
        return;
    }

    const chatElement = document.getElementById('chat');
    if (!(chatElement instanceof HTMLElement)) {
        return;
    }

    if (isChatKeyboardScanReductionEnabled()) {
        if (!chatElement.classList.contains('not_focusable')) {
            chatElement.classList.add('not_focusable');
            chatElement.setAttribute(KEYBOARD_SCAN_MANAGED_ATTR, 'true');
        }
    } else if (chatElement.getAttribute(KEYBOARD_SCAN_MANAGED_ATTR) === 'true') {
        chatElement.classList.remove('not_focusable');
        chatElement.removeAttribute(KEYBOARD_SCAN_MANAGED_ATTR);
    }
}

function installKeyboardScanQuerySelectorAllPatch() {
    if (typeof Element === 'undefined' || !Element.prototype || typeof Element.prototype.querySelectorAll !== 'function') {
        return;
    }

    if (Element.prototype.querySelectorAll[KEYBOARD_SCAN_QSA_PATCH_FLAG]) {
        return;
    }

    const originalQuerySelectorAll = Element.prototype.querySelectorAll;
    const patchedQuerySelectorAll = function (selector) {
        if (
            isChatKeyboardScanReductionEnabled()
            && typeof selector === 'string'
            && selector.includes(KEYBOARD_SCAN_SELECTOR_MARKER)
            && this instanceof Element
            && (isMobile() || this.id === 'chat' || this.closest?.('#chat') !== null)
        ) {
            return [];
        }

        return originalQuerySelectorAll.call(this, selector);
    };

    Object.defineProperty(patchedQuerySelectorAll, KEYBOARD_SCAN_QSA_PATCH_FLAG, {
        value: true,
        configurable: true,
        enumerable: false,
    });

    Element.prototype.querySelectorAll = patchedQuerySelectorAll;
}

function applyChatKeyboardScanReduction() {
    installKeyboardScanQuerySelectorAllPatch();
    syncChatElementNotFocusableClass();

    const state = getChatKeyboardScanReductionState();
    if (state.installed || typeof eventSource?.on !== 'function') {
        return;
    }

    state.installed = true;

    for (const event of [event_types?.APP_READY, event_types?.CHAT_CHANGED, event_types?.CHAT_LOADED]) {
        if (event) {
            eventSource.on(event, syncChatElementNotFocusableClass);
        }
    }
}

export {
    applyChatKeyboardScanReduction,
    isChatKeyboardScanReductionEnabled,
    syncChatElementNotFocusableClass,
};
