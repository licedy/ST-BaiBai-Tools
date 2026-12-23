// 柏宝箱入口（TauriTavern 2.5 纯前端精简维护版）:模块装配与顶层接线
import * as chatOptimizations from './chat/index.js';
import * as presetOptimizations from './preset/index.js';
import * as worldInfoPageOptimization from './worldinfo/index.js';
import { LOG_PREFIX } from './features/constants.js';
import { installGenerateBlacklistRetry } from './features/generateBlacklistRetry.js';
import { installGenerateRetryFetchHook } from './features/generateRetry.js';
import { installGenerateTruncationContinue } from './features/generateTruncationContinue.js';
import { installGenerationLifecycle } from './features/generationLifecycle.js';
import { installPageRestoreSelectionGuard } from './features/globalGuards.js';
import { installReloadGreetingGuard } from './features/reloadGuard.js';
import { applyFeatureSettings, renderSettingsPanel } from './features/settingsPanel.js';
import { extensionState, initializeSettings, saveExtensionSettings, settings } from './features/state.js';

chatOptimizations.configureChatOptimizations({
    settings,
    extensionState,
    logPrefix: LOG_PREFIX,
});
presetOptimizations.configurePresetOptimizations({
    settings,
    extensionState,
    logPrefix: LOG_PREFIX,
    saveSettings: saveExtensionSettings,
});
worldInfoPageOptimization.configureWorldInfoPageOptimization({
    settings,
    extensionState,
    logPrefix: LOG_PREFIX,
    saveSettings: saveExtensionSettings,
});

initializeSettings();
presetOptimizations.hydratePresetGlobalPromptLibrarySyncOnStartup();

if (!extensionState.installed) {
    extensionState.installed = true;
    console.debug(`${LOG_PREFIX} Installed (TauriTavern 2.5 Pure-Frontend Edition)`);
}

installGenerationLifecycle();
installGenerateRetryFetchHook();
installGenerateBlacklistRetry();
installGenerateTruncationContinue();
installReloadGreetingGuard();
installPageRestoreSelectionGuard();
chatOptimizations.observeChatManagementPopupCleanup();
applyFeatureSettings();
jQuery(renderSettingsPanel);
