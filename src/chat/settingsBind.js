import { saveSettingsDebounced } from '@sillytavern/script';
import { power_user } from '@sillytavern/scripts/power-user';
import { applyFastChatListScrollOptimization } from './chatList.js';
import { applyMessageCompletionScrollToMiddle } from './completionScroll.js';
import { initializeMessageCompletionSoundControls } from './completionSound.js';
import { LONG_CHAT_DOM_RENDER_FORCE_DISABLED, REDUCE_LOADED_FLOORS_CHAT_PATHS, REDUCE_LOADED_FLOORS_FETCH_KEY, REDUCE_LOADED_FLOORS_INPUT_IDS, REDUCE_LOADED_FLOORS_LIMIT } from './constants.js';
import { applyChatDeleteEditFlowOptimization, isChatDeleteEditFlowSupported, isWelcomeRecentChatDirectOpenCompatibilityMode } from './deleteEditFlow.js';
import { applyMessageEditBottomActions } from './editBottomActions.js';
import {
    getFlightRecorderStatus,
    startFlightRecording,
    stopAndExportFlightRecording,
    subscribeFlightRecorderStatus,
} from './flightRecorder.js';
import { applyGenerationSwipePreview } from './generationSwipePreview.js';
import { applyChatKeyboardScanReduction } from './keyboardScanReduction.js';
import { applyLongChatDomRenderOptimization } from './longChatRender.js';
import { applyMessageStatusBarHygiene } from './messageRefreshSafe.js';
import { applyMobileAutoKeyboardSuppression, applyMobileMessageEditScrollGuard } from './mobileKeyboard.js';
import { DEFAULT_SLIP_ICON, applyModelPresetSlip, refreshAllModelPresetSlips } from './modelPresetSlip.js';
import { normalizeSlipDisplayMode, normalizeSlipIcon } from './modelPresetSlipCore.js';
import { settings } from './state.js';
import { applyStatusBarRenderGuard } from './statusBarRenderGuard.js';
import { applyStreamingRegexDefer, isStreamingRegexDeferSupported } from './streamingRegexDefer.js';
import { applyMessageTripleClickEdit } from './tripleClickEdit.js';
import { applyWelcomeRecentChatDirectOpenOptimization } from './welcomeRecent.js';

function bindChatOptimizationSettings({ saveSettings } = {}) {
    const persistSettings = () => {
        if (typeof saveSettings === 'function') {
            saveSettings();
        }
    };

    $('#bai_bai_toolkit_welcome_recent_chat_direct_open_enabled')
        .prop('checked', settings.welcomeRecentChatDirectOpenEnabled)
        .on('input', function () {
            settings.welcomeRecentChatDirectOpenEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyWelcomeRecentChatDirectOpenOptimization();
        });

    $('#bai_bai_toolkit_long_chat_dom_render_optimization_enabled')
        .prop('checked', settings.longChatDomRenderOptimizationEnabled && !LONG_CHAT_DOM_RENDER_FORCE_DISABLED)
        .prop('disabled', LONG_CHAT_DOM_RENDER_FORCE_DISABLED)
        .on('input', function () {
            if (LONG_CHAT_DOM_RENDER_FORCE_DISABLED) {
                settings.longChatDomRenderOptimizationEnabled = false;
                $(this).prop('checked', false);
                persistSettings();
                applyLongChatDomRenderOptimization();
                return;
            }
            settings.longChatDomRenderOptimizationEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyLongChatDomRenderOptimization();
        });

    $('#bai_bai_toolkit_streaming_regex_defer_enabled')
        .prop('checked', settings.streamingRegexDeferEnabled !== false)
        .on('input', function () {
            settings.streamingRegexDeferEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyStreamingRegexDefer();
        });

    $('#bai_bai_toolkit_status_bar_auto_recover_enabled')
        .prop('checked', settings.statusBarAutoRecoverEnabled !== false)
        .on('input', function () {
            settings.statusBarAutoRecoverEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyStatusBarRenderGuard();
        });

    $('#bai_bai_toolkit_hidden_floor_frontend_fold_enabled')
        .prop('checked', settings.hiddenFloorFrontendFoldEnabled !== false)
        .on('input', function () {
            settings.hiddenFloorFrontendFoldEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyStatusBarRenderGuard();
        });

    $('#bai_bai_toolkit_chat_keyboard_scan_reduction_enabled')
        .prop('checked', settings.chatKeyboardScanReductionEnabled !== false)
        .on('input', function () {
            settings.chatKeyboardScanReductionEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyChatKeyboardScanReduction();
        });

    $('#bai_bai_toolkit_force_clean_refresh_on_gen_end_enabled')
        .prop('checked', settings.forceCleanRefreshOnGenerationEndEnabled === true)
        .on('input', function () {
            const enabled = Boolean($(this).prop('checked'));
            settings.forceCleanRefreshOnGenerationEndEnabled = enabled;
            persistSettings();
            applyMessageStatusBarHygiene();
            if (enabled) {
                globalThis.toastr?.success?.('已开启「生成结束强制静态净重绘」：每次生成落盘后自动还原为等同左右翻页后的干净状态。', '柏宝箱');
            }
        });

    $('#bai_bai_toolkit_chat_render_zero_interference_enabled')
        .prop('checked', settings.chatRenderZeroInterferenceEnabled === true)
        .on('input', function () {
            const active = Boolean($(this).prop('checked'));
            settings.chatRenderZeroInterferenceEnabled = active;
            persistSettings();
            applyLongChatDomRenderOptimization();
            applyStreamingRegexDefer();
            applyMessageStatusBarHygiene();
            applyStatusBarRenderGuard();
            applyMessageCompletionScrollToMiddle();
            applyGenerationSwipePreview();
            if (active) {
                globalThis.toastr?.info?.('已开启排查隔离模式：柏宝箱所有聊天渲染与流式后台接管已 100% 物理卸载（预设/世界书/正则功能照常可用）。', '柏宝箱');
            } else {
                globalThis.toastr?.success?.('已退出排查隔离模式：聊天渲染优化与状态栏消重守护已恢复。', '柏宝箱');
            }
        });

    const recorderToggleBtn = $('#bai_bai_toolkit_flight_recorder_toggle_btn');
    const recorderExportBtn = $('#bai_bai_toolkit_flight_recorder_export_btn');
    const diagStatusEl = $('#bai_bai_toolkit_dom_diagnostic_status');

    const syncFlightRecorderToggleUi = (status = getFlightRecorderStatus()) => {
        if (!recorderToggleBtn.length) {
            return;
        }
        const iconEl = recorderToggleBtn.find('i');
        const labelEl = recorderToggleBtn.find('span');
        if (status.active) {
            iconEl.attr('class', 'fa-solid fa-stop');
            labelEl.text('录制中…点击停止并导出 (.txt)');
            recorderToggleBtn.css({
                borderColor: '#e05252',
                color: '#ff7b7b',
            });
        } else {
            iconEl.attr('class', 'fa-solid fa-circle-dot');
            labelEl.text('开始录制黑匣子');
            recorderToggleBtn.css({
                borderColor: '',
                color: '',
            });
        }
    };

    const presentExportOutcome = (outcome, fromRecording) => {
        const ways = [];
        if (outcome.downloaded) {
            ways.push(`已下载 ${outcome.filename}`);
        }
        if (outcome.copied) {
            ways.push('已复制到剪贴板');
        }
        const jumpNote = outcome.hasAlertJump
            ? '（已精准抓到状态栏 1->2 跳变瞬间与肇事栈！）'
            : `（共 ${outcome.entryCount} 条记录，零密钥零正文隐私）`;
        if (ways.length > 0) {
            const msg = `${ways.join(' + ')} ${jumpNote}`;
            diagStatusEl.text(msg);
            globalThis.toastr?.success?.(
                fromRecording
                    ? `黑匣子录制已导出：${msg}，请直接把 .txt 文件或剪贴板内容发给作者。`
                    : `环境与末楼诊断已导出：${msg}`,
                '柏宝箱',
            );
        } else {
            diagStatusEl.text('导出受限，请保持窗口激活后重试');
            globalThis.toastr?.warning?.('未能触发下载或写入剪贴板，请确认窗口处于激活状态后重试。', '柏宝箱');
        }
    };

    syncFlightRecorderToggleUi();
    if (recorderToggleBtn.data('bbtRecorderUnsub')) {
        try {
            recorderToggleBtn.data('bbtRecorderUnsub')();
        } catch {
            // ignore
        }
    }
    recorderToggleBtn.data('bbtRecorderUnsub', subscribeFlightRecorderStatus(syncFlightRecorderToggleUi));

    recorderToggleBtn
        .off('click.bbtFlightRec')
        .on('click.bbtFlightRec', async function () {
            const cur = getFlightRecorderStatus();
            if (!cur.active) {
                startFlightRecording();
                syncFlightRecorderToggleUi();
                diagStatusEl.text('● 正在后台录制全部事件与末楼 DOM 写入…请去发一条消息复现双状态栏，出现后回来点红色按钮停止导出！');
                globalThis.toastr?.info?.('后台黑匣子已开始录制！请正常发消息复现问题，出现双状态栏后再回来点击停止导出。', '柏宝箱');
                return;
            }
            diagStatusEl.text('正在停止录制并生成全环境脱敏报告…');
            const outcome = await stopAndExportFlightRecording({ downloadFile: true, copyClipboard: true });
            syncFlightRecorderToggleUi();
            presentExportOutcome(outcome, true);
        });

    recorderExportBtn
        .off('click.bbtFlightExport')
        .on('click.bbtFlightExport', async function () {
            const wasActive = getFlightRecorderStatus().active;
            diagStatusEl.text('正在盘点全部插件/脚本/正则与末楼 DOM 结构…');
            const outcome = await stopAndExportFlightRecording({ downloadFile: true, copyClipboard: true });
            syncFlightRecorderToggleUi();
            presentExportOutcome(outcome, wasActive);
        });

    $('#bai_bai_toolkit_reduce_loaded_floors_enabled')
        .prop('checked', settings.reduceLoadedFloorsEnabled === true)
        .on('input', function () {
            settings.reduceLoadedFloorsEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyReduceLoadedFloors();
        });

    $('#bai_bai_toolkit_message_completion_scroll_to_middle_enabled')
        .prop('checked', settings.messageCompletionScrollToMiddleEnabled !== false)
        .on('input', function () {
            settings.messageCompletionScrollToMiddleEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyMessageCompletionScrollToMiddle();
        });

    $('#bai_bai_toolkit_chat_list_scroll_optimization_enabled')
        .prop('checked', settings.chatListScrollOptimizationEnabled)
        .on('input', function () {
            settings.chatListScrollOptimizationEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyFastChatListScrollOptimization();
        });

    $('#bai_bai_toolkit_chat_list_auto_clear_enabled')
        .prop('checked', settings.chatListAutoClearEnabled)
        .on('input', function () {
            settings.chatListAutoClearEnabled = Boolean($(this).prop('checked'));
            persistSettings();
        });

    $('#bai_bai_toolkit_mobile_auto_keyboard_suppression_enabled')
        .prop('checked', settings.mobileAutoKeyboardSuppressionEnabled)
        .on('input', function () {
            settings.mobileAutoKeyboardSuppressionEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyMobileAutoKeyboardSuppression();
        });

    $('#bai_bai_toolkit_mobile_message_edit_scroll_guard_enabled')
        .prop('checked', settings.mobileMessageEditScrollGuardEnabled)
        .on('input', function () {
            settings.mobileMessageEditScrollGuardEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyMobileMessageEditScrollGuard();
        });

    $('#bai_bai_toolkit_chat_delete_edit_flow_optimization_enabled')
        .prop('checked', settings.chatDeleteEditFlowOptimizationEnabled)
        .on('input', function () {
            settings.chatDeleteEditFlowOptimizationEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyChatDeleteEditFlowOptimization();
        });

    $('#bai_bai_toolkit_message_edit_bottom_actions_enabled')
        .prop('checked', settings.messageEditBottomActionsEnabled !== false)
        .on('input', function () {
            settings.messageEditBottomActionsEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyMessageEditBottomActions();
        });

    initializeMessageCompletionSoundControls(persistSettings);

    $('#bai_bai_toolkit_message_double_click_edit_enabled')
        .prop('checked', settings.messageDoubleClickEditEnabled)
        .on('input', function () {
            settings.messageDoubleClickEditEnabled = Boolean($(this).prop('checked'));
            if (settings.messageDoubleClickEditEnabled) {
                settings.messageTripleClickEditEnabled = false;
                $('#bai_bai_toolkit_message_triple_click_edit_enabled').prop('checked', false);
            }
            persistSettings();
            applyMessageTripleClickEdit();
        });

    $('#bai_bai_toolkit_message_triple_click_edit_enabled')
        .prop('checked', settings.messageTripleClickEditEnabled)
        .on('input', function () {
            settings.messageTripleClickEditEnabled = Boolean($(this).prop('checked'));
            if (settings.messageTripleClickEditEnabled) {
                settings.messageDoubleClickEditEnabled = false;
                $('#bai_bai_toolkit_message_double_click_edit_enabled').prop('checked', false);
            }
            persistSettings();
            applyMessageTripleClickEdit();
        });

    $('#bai_bai_toolkit_generation_swipe_preview_enabled')
        .prop('checked', settings.generationSwipePreviewEnabled !== false)
        .on('input', function () {
            settings.generationSwipePreviewEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyGenerationSwipePreview();
        });

    $('#bai_bai_toolkit_generation_swipe_preview_auto_return')
        .prop('checked', settings.generationSwipePreviewAutoReturn === true)
        .on('input', function () {
            settings.generationSwipePreviewAutoReturn = Boolean($(this).prop('checked'));
            persistSettings();
        });

    $('#bai_bai_toolkit_model_preset_slip_enabled')
        .prop('checked', settings.modelPresetSlipEnabled === true)
        .on('input', function () {
            settings.modelPresetSlipEnabled = Boolean($(this).prop('checked'));
            persistSettings();
            applyModelPresetSlip();
        });

    $('#bai_bai_toolkit_model_preset_slip_mode')
        .val(normalizeSlipDisplayMode(settings.modelPresetSlipDisplayMode))
        .on('change', function () {
            settings.modelPresetSlipDisplayMode = normalizeSlipDisplayMode(String($(this).val() || 'both'));
            persistSettings();
            refreshAllModelPresetSlips(true);
        });

    const slipIconInput = $('#bai_bai_toolkit_model_preset_slip_icon');
    slipIconInput
        .val(normalizeSlipIcon(settings.modelPresetSlipIcon))
        .on('input change', function () {
            settings.modelPresetSlipIcon = normalizeSlipIcon(String($(this).val() || DEFAULT_SLIP_ICON));
            persistSettings();
            refreshAllModelPresetSlips(true);
        });

    $('#bai_bai_toolkit_model_preset_slip_icon_reset')
        .on('click', function () {
            settings.modelPresetSlipIcon = DEFAULT_SLIP_ICON;
            slipIconInput.val(DEFAULT_SLIP_ICON);
            persistSettings();
            refreshAllModelPresetSlips(true);
        });
}

function applyChatOptimizationCompatibilityIndicators(container) {
    if (isWelcomeRecentChatDirectOpenCompatibilityMode()) {
        markSettingCompatibility(
            container,
            '#bai_bai_toolkit_welcome_recent_chat_direct_open_enabled',
            '（兼容模式）',
            false,
            '当前酒馆版本未导出 createOrEditCharacter，已使用兼容模式。',
        );
    }

    if (!isChatDeleteEditFlowSupported()) {
        markSettingCompatibility(
            container,
            '#bai_bai_toolkit_chat_delete_edit_flow_optimization_enabled',
            '（当前酒馆版本过低，请更新）',
            true,
            '当前酒馆版本未导出 messageEdit，请更新酒馆后使用。',
        );
    }

    if (!isStreamingRegexDeferSupported()) {
        markSettingCompatibility(
            container,
            '#bai_bai_toolkit_streaming_regex_defer_enabled',
            '（需要新版柏宝库）',
            true,
            '未检测到柏宝库的正则桥接，请安装柏宝库或重启酒馆让柏宝库更新到最新版本，然后刷新页面。',
        );
    }
}

function applyReduceLoadedFloors() {
    const state = installReduceLoadedFloorsGuard();
    if (state) {
        state.isEnabled = () => settings.reduceLoadedFloorsEnabled === true;
        state.enforce = enforceReducedLoadedFloors;
    }

    if (settings.reduceLoadedFloorsEnabled === true) {
        enforceReducedLoadedFloors({ persist: true });
    }
}

function installReduceLoadedFloorsGuard() {
    const existing = globalThis[REDUCE_LOADED_FLOORS_FETCH_KEY];
    if (existing?.wrappedFetch) {
        return existing;
    }

    const originalFetch = globalThis.fetch;
    if (typeof originalFetch !== 'function') {
        return null;
    }

    const state = {
        originalFetch: originalFetch.bind(globalThis),
        wrappedFetch: null,
        inputHandler: null,
        isEnabled: () => settings.reduceLoadedFloorsEnabled === true,
        enforce: enforceReducedLoadedFloors,
    };

    state.inputHandler = (event) => {
        const target = event.target;
        if (!(target instanceof HTMLInputElement)
            || !REDUCE_LOADED_FLOORS_INPUT_IDS.has(target.id)
            || !state.isEnabled()
            || target.value.trim() === '') {
            return;
        }

        state.enforce({
            candidateValue: target.value,
            persist: true,
        });
    };

    document.addEventListener('input', state.inputHandler);

    state.wrappedFetch = async function baiBaiToolkitReduceLoadedFloorsFetch(input, init) {
        if (state.isEnabled() && isChatLoadRequest(input, init)) {
            state.enforce({ persist: true });
        }

        return state.originalFetch(input, init);
    };

    state.wrappedFetch[REDUCE_LOADED_FLOORS_FETCH_KEY] = true;
    state.wrappedFetch.__baiBaiToolkitOriginalFetch = originalFetch;
    globalThis[REDUCE_LOADED_FLOORS_FETCH_KEY] = state;
    globalThis.fetch = state.wrappedFetch;
    return state;
}

function enforceReducedLoadedFloors({
    candidateValue = power_user.chat_truncation,
    persist = false,
} = {}) {
    if (settings.reduceLoadedFloorsEnabled !== true) {
        return false;
    }

    const normalizedCandidate = String(candidateValue ?? '').trim();
    if (!normalizedCandidate) {
        return false;
    }

    const value = Number(normalizedCandidate);
    if (!Number.isFinite(value) || (value !== 0 && value <= REDUCE_LOADED_FLOORS_LIMIT)) {
        return false;
    }

    const changed = Number(power_user.chat_truncation) !== REDUCE_LOADED_FLOORS_LIMIT
        || value !== REDUCE_LOADED_FLOORS_LIMIT;

    power_user.chat_truncation = REDUCE_LOADED_FLOORS_LIMIT;
    syncReducedLoadedFloorsControls();

    if (changed && persist) {
        saveSettingsDebounced();
    }

    return changed;
}

function syncReducedLoadedFloorsControls() {
    for (const id of REDUCE_LOADED_FLOORS_INPUT_IDS) {
        const input = document.getElementById(id);
        if (input instanceof HTMLInputElement) {
            input.value = String(REDUCE_LOADED_FLOORS_LIMIT);
        }
    }
}

function isChatLoadRequest(input, init) {
    try {
        const isRequest = typeof Request !== 'undefined' && input instanceof Request;
        const rawUrl = isRequest ? input.url : String(input);
        const url = new URL(rawUrl, location.origin);
        const method = String(init?.method || (isRequest ? input.method : 'GET')).toUpperCase();

        return method === 'POST'
            && url.origin === location.origin
            && REDUCE_LOADED_FLOORS_CHAT_PATHS.has(url.pathname);
    } catch {
        return false;
    }
}

function markSettingCompatibility(container, inputSelector, badgeText, disabled, titleNote) {
    const input = container.find(inputSelector);
    const label = input.closest('label');
    const text = label.find('span').first();

    if (!input.length || !label.length || !text.length) {
        return;
    }

    const badgeClass = `${input.attr('id')}_compat_badge`;
    let badge = text.find(`.${badgeClass}`);

    if (!badge.length) {
        badge = $(`<small class="${badgeClass} bai_bai_toolkit_compat_badge"></small>`);
        text.append(' ', badge);
    }

    badge
        .text(badgeText)
        .css({
            opacity: 0.75,
            'font-size': '0.9em',
            'white-space': 'nowrap',
        });

    if (titleNote) {
        const currentTitle = String(label.attr('title') || '');
        if (!currentTitle.includes(titleNote)) {
            label.attr('title', currentTitle ? `${currentTitle} ${titleNote}` : titleNote);
        }
    }

    if (disabled) {
        input.prop('checked', false).prop('disabled', true);
        label.css('opacity', 0.65);
    }
}

export {
    applyChatOptimizationCompatibilityIndicators,
    applyReduceLoadedFloors,
    bindChatOptimizationSettings,
    enforceReducedLoadedFloors,
    installReduceLoadedFloorsGuard,
    isChatLoadRequest,
    markSettingCompatibility,
    syncReducedLoadedFloorsControls,
};
