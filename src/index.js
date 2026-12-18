// 柏宝箱入口（TauriTavern 2.5 纯前端适配重构版）:模块装配与顶层接线
import * as chatOptimizations from './chat/index.js';
import * as presetOptimizations from './preset/index.js';
import * as worldInfoPageOptimization from './worldinfo/index.js';
import { configureFloorManager, installFloorManager } from './floorManager.js';
import { DESCRIPTION_CODEMIRROR_HISTORY_MAX_LENGTH, LOG_PREFIX } from './features/constants.js';
import { loadDescriptionCodeMirrorModules } from './features/descEditor.js';
import { installGenerateBlacklistRetry } from './features/generateBlacklistRetry.js';
import { installGenerateRetryFetchHook } from './features/generateRetry.js';
import { installGenerateTruncationContinue } from './features/generateTruncationContinue.js';
import { installGenerationLifecycle } from './features/generationLifecycle.js';
import { installPageRestoreSelectionGuard } from './features/globalGuards.js';
import { installPerformanceTraceFetchHook, recordPerformanceTraceLongDomRefresh } from './features/perfTrace.js';
import { installReloadGreetingGuard } from './features/reloadGuard.js';
import { applyFeatureSettings, renderSettingsPanel } from './features/settingsPanel.js';
import { extensionState, initializeSettings, saveExtensionSettings, settings } from './features/state.js';

chatOptimizations.configureChatOptimizations({
    settings,
    extensionState,
    logPrefix: LOG_PREFIX,
    recordLongDomRefresh: recordPerformanceTraceLongDomRefresh,
});
presetOptimizations.configurePresetOptimizations({
    settings,
    extensionState,
    logPrefix: LOG_PREFIX,
    loadCodeMirrorModules: loadDescriptionCodeMirrorModules,
    codeMirrorHistoryMaxLength: DESCRIPTION_CODEMIRROR_HISTORY_MAX_LENGTH,
    saveSettings: saveExtensionSettings,
});
worldInfoPageOptimization.configureWorldInfoPageOptimization({
    settings,
    extensionState,
    logPrefix: LOG_PREFIX,
    saveSettings: saveExtensionSettings,
});
configureFloorManager({
    settings,
    extensionState,
    logPrefix: LOG_PREFIX,
    saveSettings: saveExtensionSettings,
});

initializeSettings();

if (!extensionState.installed) {
    extensionState.installed = true;
    console.debug(`${LOG_PREFIX} Installed (TauriTavern 2.5 Pure-Frontend Edition)`);
}

installPerformanceTraceFetchHook();
installGenerationLifecycle();
installGenerateRetryFetchHook();
installGenerateBlacklistRetry();
installGenerateTruncationContinue();
installReloadGreetingGuard();
installPageRestoreSelectionGuard();
chatOptimizations.observeChatManagementPopupCleanup();
applyFeatureSettings();
jQuery(renderSettingsPanel);
jQuery(installFloorManager);
