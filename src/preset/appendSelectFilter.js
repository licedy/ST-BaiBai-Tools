// 提示词管理器「待插入条目下拉框」精准过滤与实时同步
// 彻底剔除所有已存在于当前 prompt_order 的条目，只保留真正未插入的条目，并兼容 TauriTavern / Select2 下拉包装器。
import { t } from '@sillytavern/scripts/i18n';
import { promptManager } from '@sillytavern/scripts/openai';
import { PRESET_APPEND_SELECT_HANDLER_KEY } from './constants.js';
import { computeUninsertedPromptOptions } from './multiSelectCore.js';
import { LOG_PREFIX, extensionState } from './state.js';

function getPromptManagerContainerElement() {
    if (promptManager?.containerElement instanceof HTMLElement && promptManager.containerElement.isConnected) {
        return promptManager.containerElement;
    }

    const container = document.querySelector('#completion_prompt_manager');
    return container instanceof HTMLElement ? container : null;
}

function findPresetPromptAppendSelectElement() {
    const container = getPromptManagerContainerElement();
    if (!(container instanceof HTMLElement)) {
        return null;
    }

    const prefix = String(promptManager?.configuration?.prefix || 'completion_');
    const directCandidates = [
        `#${prefix}prompt_manager_footer_append_prompt`,
        '#completion_prompt_manager_footer_append_prompt',
        'select[id$="prompt_manager_footer_append_prompt"]',
        'select[id*="append_prompt"]',
        'select[class*="append_prompt"]',
        '.completion_prompt_manager_footer select',
    ];

    for (const selector of directCandidates) {
        try {
            const matched = container.querySelector(selector);
            if (matched instanceof HTMLSelectElement && !matched.closest('#completion_prompt_manager_popup')) {
                return matched;
            }
        } catch {
            // ignore invalid selector if prefix contains unexpected characters
        }
    }

    // 兜底：找位于提示词管理器内、紧邻插入(fa-link)/删除按钮且不在编辑弹窗里的 <select>
    const selects = container.querySelectorAll('select');
    for (const select of selects) {
        if (!(select instanceof HTMLSelectElement) || select.closest('#completion_prompt_manager_popup')) {
            continue;
        }
        const bar = select.closest('.completion_prompt_manager_footer, .flex-container, div');
        if (bar?.querySelector('.prompt-manager-insert-action, .fa-link, [data-i18n*="Insert"]')) {
            return select;
        }
    }

    return null;
}

function getSelectOptionsSignature(select) {
    return Array.from(select.options)
        .map(option => `${option.disabled ? 'D' : 'E'}:${option.value}:${option.textContent ?? ''}`)
        .join('\u0002');
}

function syncPresetPromptAppendSelect({ force = false } = {}) {
    if (!promptManager || !Array.isArray(promptManager.serviceSettings?.prompts)) {
        return false;
    }

    const select = findPresetPromptAppendSelectElement();
    if (!(select instanceof HTMLSelectElement)) {
        return false;
    }

    const promptOrder = promptManager.activeCharacter && typeof promptManager.getPromptOrderForCharacter === 'function'
        ? (promptManager.getPromptOrderForCharacter(promptManager.activeCharacter) ?? [])
        : [];
    const uninserted = computeUninsertedPromptOptions({
        prompts: promptManager.serviceSettings.prompts,
        promptOrder,
    });

    const emptyLabel = t`（当前无未插入条目）`;
    const desiredSignature = uninserted.length > 0
        ? uninserted.map(item => `E:${item.identifier}:${item.name}`).join('\u0002')
        : `D::${emptyLabel}`;

    const currentSignature = getSelectOptionsSignature(select);
    if (!force && currentSignature === desiredSignature) {
        return false;
    }

    const previousValue = select.value;
    const fragment = document.createDocumentFragment();

    if (uninserted.length === 0) {
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = emptyLabel;
        placeholder.disabled = true;
        placeholder.selected = true;
        fragment.appendChild(placeholder);
    } else {
        for (const item of uninserted) {
            const option = document.createElement('option');
            option.value = item.identifier;
            option.textContent = item.name;
            fragment.appendChild(option);
        }
    }

    select.replaceChildren(fragment);

    if (uninserted.length === 0) {
        select.value = '';
    } else if (previousValue && uninserted.some(item => item.identifier === previousValue)) {
        select.value = previousValue;
    } else {
        select.value = uninserted[0].identifier;
    }

    // 同步 Select2 或自定义下拉框的展示文本（不触发酒馆保存）
    try {
        const $select = globalThis.jQuery?.(select);
        if ($select?.data?.('select2')) {
            $select.trigger('change.select2');
        }
    } catch (error) {
        console.debug(`${LOG_PREFIX} Failed to notify select2 for append prompt select`, error);
    }

    return true;
}

function scheduleSyncPresetPromptAppendSelect(delayMs = 0) {
    if (delayMs <= 0) {
        queueMicrotask(() => {
            syncPresetPromptAppendSelect();
        });
        return;
    }

    window.setTimeout(() => {
        syncPresetPromptAppendSelect();
    }, delayMs);
}

function installPresetPromptAppendSelectSyncHandlers() {
    if (extensionState[PRESET_APPEND_SELECT_HANDLER_KEY]) {
        return;
    }

    const syncBeforeOpen = event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) {
            return;
        }
        const container = getPromptManagerContainerElement();
        if (!container || !container.contains(target)) {
            return;
        }

        // 在用户点击待插入下拉框（或其 Select2 / TauriTavern 增强包装器）前做一次轻量幂等校验
        if (
            target.closest('select[id*="append_prompt"], .completion_prompt_manager_footer, .select2-container')
            || target.closest('#completion_prompt_manager')
        ) {
            syncPresetPromptAppendSelect();
        }
    };

    const syncAfterInsertOrDelete = event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) {
            return;
        }
        const container = getPromptManagerContainerElement();
        if (!container || !container.contains(target)) {
            return;
        }
        if (target.closest('.prompt-manager-insert-action, .prompt-manager-delete-action, .completion_prompt_manager_footer .menu_button')) {
            scheduleSyncPresetPromptAppendSelect(30);
            scheduleSyncPresetPromptAppendSelect(180);
        }
    };

    document.addEventListener('pointerdown', syncBeforeOpen, true);
    document.addEventListener('focusin', syncBeforeOpen, true);
    document.addEventListener('click', syncAfterInsertOrDelete, false);
    extensionState[PRESET_APPEND_SELECT_HANDLER_KEY] = {
        syncBeforeOpen,
        syncAfterInsertOrDelete,
    };
}

function removePresetPromptAppendSelectSyncHandlers() {
    const handlers = extensionState[PRESET_APPEND_SELECT_HANDLER_KEY];
    if (!handlers) {
        return;
    }

    document.removeEventListener('pointerdown', handlers.syncBeforeOpen, true);
    document.removeEventListener('focusin', handlers.syncBeforeOpen, true);
    document.removeEventListener('click', handlers.syncAfterInsertOrDelete, false);
    delete extensionState[PRESET_APPEND_SELECT_HANDLER_KEY];
}

export {
    computeUninsertedPromptOptions,
    findPresetPromptAppendSelectElement,
    installPresetPromptAppendSelectSyncHandlers,
    removePresetPromptAppendSelectSyncHandlers,
    scheduleSyncPresetPromptAppendSelect,
    syncPresetPromptAppendSelect,
};
