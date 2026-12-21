import * as chatOptimizations from '../chat/index.js';
import * as presetOptimizations from '../preset/index.js';
import { bindFloorManagerSettings } from '../floorManager.js';
import settingsTemplateHtml from '../settings.html?raw';
import * as worldInfoPageOptimization from '../worldinfo/index.js';
import { renderExtensionTemplateAsync } from '@sillytavern/scripts/extensions';
import { applyCharacterListAvatarLazyLoadOptimization, applyCharacterSearchInputOptimization } from './characterList.js';
import { EXTENSION_VERSION, LOG_PREFIX } from './constants.js';
import { applyCustomCssInputOptimization } from './customCss.js';
import { applyDescriptionCodeMirrorEditorOptimization } from './descEditor.js';
import { applyExtensionPanelSort, bindExtensionPanelSortSettings } from './extensionPanelSort.js';
import { bindGenerateBlacklistRetrySettings } from './generateBlacklistRetry.js';
import { bindGenerateRetrySettings } from './generateRetry.js';
import { bindGenerateTruncationContinueSettings } from './generateTruncationContinue.js';
import { applyImmersiveMusic, bindImmersiveMusicSettings } from './immersiveMusic.js';
import { applyTranslateMessageUpdatedOptimization, patchAutoCompletePositioning, patchPowerUserResizeHandler, restoreAutoCompletePositioning, restorePowerUserResizeHandler } from './miscPatches.js';
import { startPerformanceTrace, stopPerformanceTraceAndExport, updatePerformanceTraceControls } from './perfTrace.js';
import { applyReasoningBinding, bindReasoningBindingSettings } from './reasoningBinding.js';
import { applyRegexQuickOperationOptimization } from './regexQuickOps.js';
import { isChatLossMitigationSupported } from './reloadGuard.js';
import { MODULE_NAME, saveExtensionSettings, settings } from './state.js';
import { installThemeSwitchPointerdownPrewarm } from './theme.js';

const FEATURE_TAB_STYLE_ID = 'bai_bai_toolkit_feature_tab_style';

function ensureFeatureTabStyles() {
    if (document.getElementById(FEATURE_TAB_STYLE_ID)) {
        return;
    }

    const style = document.createElement('style');
    style.id = FEATURE_TAB_STYLE_ID;
    style.textContent = `
        #bai_bai_toolkit_tab_features .bbt-feature-list {
            gap: 9px;
        }
        #bai_bai_toolkit_tab_features .bbt-feature-card {
            border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.16));
            border-radius: 7px;
            background: rgba(128, 128, 145, 0.06);
            overflow: hidden;
            transition: border-color 0.15s ease, background-color 0.15s ease;
        }
        #bai_bai_toolkit_tab_features .bbt-feature-card:hover {
            border-color: var(--SmartThemeQuoteColor, var(--SmartThemeBorderColor));
        }
        #bai_bai_toolkit_tab_features .bbt-feature-card-title {
            display: inline-flex;
            align-items: center;
            gap: 7px;
            font-size: 1em;
            font-weight: 700;
            line-height: 1.35;
            color: var(--SmartThemeBodyColor, inherit);
        }
        #bai_bai_toolkit_tab_features .bbt-feature-card-title i {
            width: 16px;
            text-align: center;
            opacity: 0.9;
            flex-shrink: 0;
        }
        #bai_bai_toolkit_tab_features .bbt-feature-collapsible .bbt-feature-card-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            padding: 10px 12px;
            cursor: pointer;
            user-select: none;
        }
        #bai_bai_toolkit_tab_features .bbt-feature-collapsible .bbt-feature-card-header:hover {
            background: rgba(128, 128, 145, 0.08);
        }
        #bai_bai_toolkit_tab_features .bbt-feature-chevron {
            font-size: 0.85em;
            opacity: 0.72;
            transition: transform 0.2s ease;
            flex-shrink: 0;
        }
        #bai_bai_toolkit_tab_features .bbt-feature-collapsible[data-bbt-drawer-open="true"] .bbt-feature-chevron {
            transform: rotate(180deg);
        }
        #bai_bai_toolkit_tab_features .bbt-feature-collapsible[data-bbt-drawer-open="false"] .bbt-feature-card-body {
            display: none;
        }
        #bai_bai_toolkit_tab_features .bbt-feature-collapsible[data-bbt-drawer-open="true"] .bbt-feature-card-body {
            padding: 10px 12px;
            border-top: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.14));
        }
        #bai_bai_toolkit_tab_features .bbt-feature-standalone-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 10px 12px;
            margin: 0;
            cursor: pointer;
            width: 100%;
            box-sizing: border-box;
        }
        #bai_bai_toolkit_tab_features .bbt-feature-standalone-row:hover {
            background: rgba(128, 128, 145, 0.08);
        }
        #bai_bai_toolkit_tab_features .bbt-feature-standalone-text {
            display: flex;
            flex-direction: column;
            gap: 3px;
            flex: 1;
            min-width: 0;
        }
        #bai_bai_toolkit_tab_features .bbt-feature-standalone-desc {
            font-size: 0.84em;
            opacity: 0.72;
            line-height: 1.4;
        }
        #bai_bai_toolkit_tab_features .bbt-feature-standalone-check {
            flex-shrink: 0;
            margin: 0;
            transform: scale(1.1);
        }
    `;
    document.head.appendChild(style);
}

async function loadVersionedSettingsTemplate() {
    if (typeof settingsTemplateHtml === 'string' && settingsTemplateHtml.length > 0) {
        return settingsTemplateHtml;
    }

    console.debug(`${LOG_PREFIX} Bundled settings template unavailable; falling back to SillyTavern template loader.`);
    return renderExtensionTemplateAsync(MODULE_NAME, 'settings');
}

async function renderSettingsPanel() {
    const root = $('#extensions_settings2');

    if (!root.length) {
        return;
    }

    let container = $('#bai_bai_toolkit_container');

    if (!container.length) {
        container = $('<div id="bai_bai_toolkit_container" class="extension_container"></div>');
        root.append(container);
    }

    const template = await loadVersionedSettingsTemplate();
    ensureFeatureTabStyles();
    container.empty().append(template);

    container.find('.bai_bai_toolkit_current_version').text(EXTENSION_VERSION);

    // 功能页折叠卡片交互（独立绑定，不与酒馆外层 inline-drawer 冲突）
    container.find('.bbt-feature-collapsible .bbt-feature-card-header').on('click keydown', function (event) {
        if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') {
            return;
        }
        if (event.type === 'keydown') {
            event.preventDefault();
        }
        const card = $(this).closest('.bbt-feature-collapsible');
        const nextOpen = card.attr('data-bbt-drawer-open') !== 'true';
        card.attr('data-bbt-drawer-open', nextOpen ? 'true' : 'false');
        $(this).attr('aria-expanded', nextOpen ? 'true' : 'false');
    });

    // Initialize tabs
    const tabs = container.find('.bai_bai_toolkit_tab');
    const tabContents = container.find('.bai_bai_toolkit_tab_content');

    tabs.on('click', function () {
        const tab = $(this);
        const targetId = tab.data('target');

        tabs.removeClass('active').css({
            'color': '',
            'border-bottom': '2px solid transparent',
            'opacity': '0.6',
        });

        tab.addClass('active').css({
            'color': 'var(--SmartThemeQuoteColor)',
            'border-bottom': '2px solid var(--SmartThemeQuoteColor)',
            'opacity': '1',
        });

        tabContents.hide();
        container.find(`#${targetId}`).show();
    });

    $('#bai_bai_toolkit_resize_guard_enabled')
        .prop('checked', settings.resizeGuardEnabled)
        .on('input', function () {
            settings.resizeGuardEnabled = Boolean($(this).prop('checked'));
            saveExtensionSettings();
            applyFeatureSettings();
        });

    const chatLossMitigationSupported = isChatLossMitigationSupported();
    const chatLossMitigationToggle = $('#bai_bai_toolkit_chat_loss_mitigation_enabled');
    chatLossMitigationToggle
        .prop('checked', chatLossMitigationSupported && settings.chatLossMitigationEnabled)
        .prop('disabled', !chatLossMitigationSupported)
        .on('input', function () {
            if (!isChatLossMitigationSupported()) {
                return;
            }
            settings.chatLossMitigationEnabled = Boolean($(this).prop('checked'));
            saveExtensionSettings();
        });
    chatLossMitigationToggle.closest('label')
        .toggleClass('disabled', !chatLossMitigationSupported)
        .css('opacity', chatLossMitigationSupported ? '' : '0.55')
        .find('span')
        .text(chatLossMitigationSupported ? '缓解酒馆丢失聊天问题' : '缓解酒馆丢失聊天问题（1.16 及以上版本可用）');

    $('#bai_bai_toolkit_description_codemirror_editor_enabled')
        .prop('checked', settings.descriptionCodeMirrorEditorEnabled)
        .on('input', function () {
            settings.descriptionCodeMirrorEditorEnabled = Boolean($(this).prop('checked'));
            saveExtensionSettings();
            applyDescriptionCodeMirrorEditorOptimization();
        });

    $('#bai_bai_toolkit_custom_css_input_optimization_enabled')
        .prop('checked', settings.customCssInputOptimizationEnabled)
        .on('input', function () {
            settings.customCssInputOptimizationEnabled = Boolean($(this).prop('checked'));

            if (!settings.customCssInputOptimizationEnabled && settings.customCssShadowPropertyEnabled) {
                settings.customCssShadowPropertyEnabled = false;
                $('#bai_bai_toolkit_custom_css_shadow_property_enabled').prop('checked', false);
            }

            saveExtensionSettings();
            applyCustomCssInputOptimization();
        });

    $('#bai_bai_toolkit_custom_css_shadow_property_enabled')
        .prop('checked', settings.customCssShadowPropertyEnabled)
        .on('input', function () {
            settings.customCssShadowPropertyEnabled = Boolean($(this).prop('checked'));

            if (settings.customCssShadowPropertyEnabled && !settings.customCssInputOptimizationEnabled) {
                settings.customCssInputOptimizationEnabled = true;
                $('#bai_bai_toolkit_custom_css_input_optimization_enabled').prop('checked', true);
            }

            saveExtensionSettings();
            applyCustomCssInputOptimization();
        });

    $('#bai_bai_toolkit_world_info_drawer_optimization_enabled')
        .prop('checked', settings.worldInfoDrawerOptimizationEnabled || settings.worldInfoPageOptimizationEnabled)
        .on('input', function () {
            const enabled = Boolean($(this).prop('checked'));
            settings.worldInfoDrawerOptimizationEnabled = enabled;
            settings.worldInfoPageOptimizationEnabled = enabled;
            if (!enabled) {
                worldInfoPageOptimization.initializeDeferredWorldInfoSelect2(document);
            }
            saveExtensionSettings();
            worldInfoPageOptimization.applyWorldInfoDrawerOptimization();
            worldInfoPageOptimization.applyWorldInfoLazySelect2Optimization();
            worldInfoPageOptimization.applyWorldInfoCharacterFilterOptionsOptimization();
            worldInfoPageOptimization.applyWorldInfoPageOptimization();
        });

    worldInfoPageOptimization.bindWorldInfoPageOptimizationSettings({ saveSettings: saveExtensionSettings });

    $('#bai_bai_toolkit_world_info_list_optimization_enabled')
        .prop('checked', settings.worldInfoListOptimizationEnabled)
        .on('input', function () {
            settings.worldInfoListOptimizationEnabled = Boolean($(this).prop('checked'));
            saveExtensionSettings();
            worldInfoPageOptimization.applyWorldInfoListOptimization();
            worldInfoPageOptimization.refreshWorldInfoEditorIfOpen();
        });

    $('#bai_bai_toolkit_world_info_search_replace_enabled')
        .prop('checked', settings.worldInfoSearchReplaceEnabled !== false)
        .on('input', function () {
            settings.worldInfoSearchReplaceEnabled = Boolean($(this).prop('checked'));
            saveExtensionSettings();
            worldInfoPageOptimization.applyWorldInfoListOptimization();
        });

    $('#bai_bai_toolkit_character_search_input_optimization_enabled')
        .prop('checked', settings.characterSearchInputOptimizationEnabled)
        .on('input', function () {
            settings.characterSearchInputOptimizationEnabled = Boolean($(this).prop('checked'));
            saveExtensionSettings();
            applyCharacterSearchInputOptimization();
        });

    $('#bai_bai_toolkit_character_list_avatar_lazy_load_enabled')
        .prop('checked', settings.characterListAvatarLazyLoadEnabled)
        .on('input', function () {
            settings.characterListAvatarLazyLoadEnabled = Boolean($(this).prop('checked'));
            saveExtensionSettings();
            applyCharacterListAvatarLazyLoadOptimization();
        });

    chatOptimizations.bindChatOptimizationSettings({ saveSettings: saveExtensionSettings });
    bindGenerateRetrySettings({ saveSettings: saveExtensionSettings });
    bindFloorManagerSettings();
    bindGenerateBlacklistRetrySettings({ saveSettings: saveExtensionSettings });
    bindGenerateTruncationContinueSettings({ saveSettings: saveExtensionSettings });
    bindReasoningBindingSettings({ saveSettings: saveExtensionSettings });
    bindExtensionPanelSortSettings({ saveSettings: saveExtensionSettings });
    if (settings.extensionPanelSortEnabled === true) {
        applyExtensionPanelSort();
    }
    bindImmersiveMusicSettings({ saveSettings: saveExtensionSettings });

    $('#bai_bai_toolkit_translate_message_updated_optimization_enabled')
        .prop('checked', settings.translateMessageUpdatedOptimizationEnabled)
        .on('input', function () {
            settings.translateMessageUpdatedOptimizationEnabled = Boolean($(this).prop('checked'));
            saveExtensionSettings();
            applyTranslateMessageUpdatedOptimization();
        });

    $('#bai_bai_toolkit_perf_trace_start')
        .on('click', function () {
            if ($(this).hasClass('disabled')) {
                return;
            }
            startPerformanceTrace();
        });

    $('#bai_bai_toolkit_perf_trace_stop')
        .on('click', function () {
            if ($(this).hasClass('disabled')) {
                return;
            }
            stopPerformanceTraceAndExport();
        });

    updatePerformanceTraceControls();

    presetOptimizations.bindPresetOptimizationSettings({ saveSettings: saveExtensionSettings });

    $('#bai_bai_toolkit_regex_quick_operation_enabled')
        .prop('checked', settings.regexQuickOperationOptimizationEnabled)
        .on('input', function () {
            settings.regexQuickOperationOptimizationEnabled = Boolean($(this).prop('checked'));
            saveExtensionSettings();
            applyRegexQuickOperationOptimization();
        });

    chatOptimizations.applyChatOptimizationCompatibilityIndicators(container);
}

function applyFeatureSettings() {
    if (settings.resizeGuardEnabled) {
        patchAutoCompletePositioning();
        patchPowerUserResizeHandler();
    } else {
        restoreAutoCompletePositioning();
        restorePowerUserResizeHandler();
    }

    chatOptimizations.applyFastChatListScrollOptimization();
    worldInfoPageOptimization.applyWorldInfoDrawerOptimization();
    worldInfoPageOptimization.applyWorldInfoLazySelect2Optimization();
    worldInfoPageOptimization.applyWorldInfoCharacterFilterOptionsOptimization();
    worldInfoPageOptimization.applyWorldInfoPageOptimization();
    worldInfoPageOptimization.applyWorldInfoListOptimization();
    applyCharacterSearchInputOptimization();
    applyCharacterListAvatarLazyLoadOptimization();
    applyDescriptionCodeMirrorEditorOptimization();
    applyCustomCssInputOptimization();
    presetOptimizations.applyPresetScrollOptimization();
    presetOptimizations.applyPresetInterfaceCollapse();
    presetOptimizations.applyPresetDragOptimization();
    presetOptimizations.applyPresetGrouping();
    presetOptimizations.applyPresetAutoBackup();
    presetOptimizations.applyPresetSwitchOptimization();
    presetOptimizations.applyPresetToggleOptimization();
    presetOptimizations.applyPresetPromptCodeMirrorEditorOptimization();
    presetOptimizations.applyPresetSaveOptimization();
    presetOptimizations.applyPresetEntryStates();
    applyRegexQuickOperationOptimization();
    chatOptimizations.applyWelcomeRecentChatDirectOpenOptimization();
    chatOptimizations.applyChatDeleteEditFlowOptimization();
    applyTranslateMessageUpdatedOptimization();
    chatOptimizations.applyReduceLoadedFloors();
    chatOptimizations.applyLongChatDomRenderOptimization();
    chatOptimizations.applyStreamingRegexDefer();
    chatOptimizations.applyStatusBarRenderGuard();
    chatOptimizations.applyChatKeyboardScanReduction();
    chatOptimizations.applyMessageCompletionScrollToMiddle();
    chatOptimizations.applyMobileAutoKeyboardSuppression();
    chatOptimizations.applyMobileMessageEditScrollGuard();
    chatOptimizations.applyMessageEditBottomActions();
    chatOptimizations.applyMessageTripleClickEdit();
    chatOptimizations.applyGenerationSwipePreview();
    chatOptimizations.applyMessageCompletionSound();
    applyReasoningBinding();
    applyExtensionPanelSort();
    applyImmersiveMusic();
    installThemeSwitchPointerdownPrewarm();
}

export {
    applyFeatureSettings,
    loadVersionedSettingsTemplate,
    renderSettingsPanel,
};
