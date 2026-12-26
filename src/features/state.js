import { saveSettingsDebounced } from '@sillytavern/script';
import { extension_settings } from '@sillytavern/scripts/extensions';
import { EXTENSION_KEY, SETTINGS_KEY } from './constants.js';

const MODULE_NAME = getModuleName();
const EXTENSION_ID = getExtensionId();
const defaultSettings = {
    resizeGuardEnabled: true,
    worldInfoDrawerOptimizationEnabled: true,
    worldInfoPageOptimizationEnabled: true,
    worldInfoListOptimizationEnabled: true,
    worldInfoSearchReplaceEnabled: true,
    characterSearchInputOptimizationEnabled: true,
    chatKeyboardScanReductionEnabled: true,
    characterListAvatarLazyLoadEnabled: true,
    welcomeRecentChatDirectOpenEnabled: true,
    translateMessageUpdatedOptimizationEnabled: true,
    longChatDomRenderOptimizationEnabled: true,
    streamingRegexDeferEnabled: true,
    statusBarAutoRecoverEnabled: true,
    hiddenFloorFrontendFoldEnabled: true,
    forceCleanRefreshOnGenerationEndEnabled: false,
    chatRenderZeroInterferenceEnabled: false,
    reduceLoadedFloorsEnabled: true,
    messageCompletionScrollToMiddleEnabled: true,
    chatListScrollOptimizationEnabled: true,
    chatListAutoClearEnabled: true,
    chatLossMitigationEnabled: true,
    mobileAutoKeyboardSuppressionEnabled: true,
    mobileMessageEditScrollGuardEnabled: true,
    presetScrollOptimizationEnabled: true,
    presetDragOptimizationEnabled: true,
    presetVueDragLocked: false,
    presetMobileWholeRowDragEnabled: true,
    presetSwitchOptimizationEnabled: true,
    presetToggleOptimizationEnabled: true,
    presetGroupingEnabled: true,
    presetGroupingEditButtonInMenuEnabled: false,
    presetInterfaceCollapseEnabled: true,
    presetAutoSaveAfterPromptEditEnabled: false,
    presetUpgradeMigrateEnabled: true,
    presetEntryStatesEnabled: true,
    presetEntryStatesWandMenuEnabled: true,
    presetEntryStatesSaveWorldBindings: true,
    presetEntryStatesSaveApiBindings: true,
    presetEntryStatesAutoSwitchApi: false,
    presetEntryStatesApiProvider: 'acm',
    presetEntryStatesFilterMode: 'all',
    presetEntryStatesLsMigrated: false,
    regexQuickOperationOptimizationEnabled: true,
    regexListGroups: {},
    chatDeleteEditFlowOptimizationEnabled: true,
    messageEditBottomActionsEnabled: true,
    messageDoubleClickEditEnabled: false,
    messageTripleClickEditEnabled: true,
    messageCompletionSoundEnabled: false,
    messageCompletionSoundSource: 'builtin',
    messageCompletionSoundBuiltinId: 'guoke-bell',
    messageCompletionSoundUrl: '',
    messageCompletionSoundVolume: 0.8,
    messageCompletionSoundLocalFileName: '',
    messageCompletionSoundKeepAliveEnabled: true,
    generateRetryEnabled: false,
    generateRetryMaxRetries: 3,
    generateBlacklistRetryEnabled: false,
    generateBlacklistRetryText: '',
    generateTruncationContinueEnabled: false,
    generateTruncationContinueMaxAttempts: 2,
    generateTruncationContinueBodyTags: 'content',
    generateTruncationContinueCheckThinking: true,
    generateTruncationContinueAutoReadHostReasoning: true,
    generateTruncationContinueThinkingTags: '',
    generateTruncationContinueCheckCodeFence: false,
    generateTruncationContinueAnchorEnabled: true,
    generateTruncationContinueAnchorMode: 'auto',
    reasoningBindingEnabled: false,
    reasoningBindingShowToast: true,
    reasoningBindingRules: [],
    generationSwipePreviewEnabled: true,
    generationSwipePreviewAutoReturn: false,
    extensionPanelSortEnabled: false,
    extensionPanelSortForceLeft: '',
    extensionPanelSortForceRight: '',
    baibaiPenEnabled: false,
    modelPresetSlipEnabled: false,
    modelPresetSlipDisplayMode: 'both',
    modelPresetSlipIcon: '✞',
};
const linkedPresetOptimizationSettingKeys = [
    'presetScrollOptimizationEnabled',
    'presetDragOptimizationEnabled',
    'presetMobileWholeRowDragEnabled',
    'presetToggleOptimizationEnabled',
];
const legacySettingsKeys = [
    'generateBlacklistRetryMaxRetries',
    'textareaScrollOptimizationEnabled',
    'descriptionShadowEditorEnabled',
    'descriptionCodeMirrorEditorEnabled',
    'descriptionInputBubbleOptimizationEnabled',
    'descriptionInputIdleSaveEnabled',
    'customCssInputOptimizationEnabled',
    'customCssShadowPropertyEnabled',
    'presetPromptCodeMirrorEditorEnabled',
    'newFloorManagerEnabled',
    'imeCommitOptimizationEnabled',
    'mobileChatEntryKeyboardSuppressionEnabled',
    'fastSettingsBootstrapEnabled',
    'fastCharacterListEnabled',
    'baibaokuSettingsAccelerationEnabled',
    'baibaokuLazyThemeLoadingEnabled',
    'recentChatListAccelerationEnabled',
    'progressiveChatLoadingEnabled',
    'saveGenerateEnabled',
    'saveGenerateDefaultEnabledMigrated',
    'tokenizerBulkCountEnabled',
    'extensionManifestBundleEnabled',
    'presetAutoBackupEnabled',
    'presetBackupAutoCleanupEnabled',
    'presetBackupKeepCount',
    'fastChatListEnabled',
    'saveRequestGzipEnabled',
    'updatePromptOnAvailableEnabled',
    'immersiveMusicEnabled',
    'immersiveMusicQrQuickToggle',
    'immersiveMusicSkinMode',
    'immersiveMusicAmbientStyle',
    'immersiveMusicAmbientOpacity',
    'immersiveMusicAmbientDock',
    'immersiveMusicAmbientPushChat',
    'immersiveMusicAmbientSidePad',
    'immersiveMusicAmbientDrawerTab',
    'immersiveMusicAmbientDrawerHeight',
    'immersiveMusicAmbientFx',
    'immersiveMusicAmbientRadioColor',
    'immersiveMusicAmbientDensity',
    'immersiveMusicAmbientAutoDim',
    'immersiveMusicPlayMode',
    'immersiveMusicVolume',
    'immersiveMusicImmersionLevel',
    'immersiveMusicLyricMode',
    'immersiveMusicLyricTransMode',
    'immersiveMusicLyricBoxHeight',
    'immersiveMusicDrawerCollapsed',
    'immersiveMusicInjectWhenPaused',
    'immersiveMusicPromptTemplate',
    'immersiveMusicApiMode',
    'immersiveMusicApiBaseUrl',
    'immersiveMusicRealIpEnabled',
    'immersiveMusicQuality',
    'immersiveMusicNeteaseCookie',
    'immersiveMusicNeteaseUserId',
    'immersiveMusicNeteaseNickname',
    'immersiveMusicNeteaseVipType',
    'immersiveMusicStoryAutoSwitch',
    'immersiveMusicStorySearchMode',
    'immersiveMusicVocalPreference',
    'immersiveMusicStoryCooldownSec',
    'immersiveMusicMainApiPromptTemplate',
    'immersiveMusicSubApiTiming',
    'immersiveMusicSubApiSource',
    'immersiveMusicSubApiSharedChannelId',
    'immersiveMusicSubApiUrl',
    'immersiveMusicSubApiKey',
    'immersiveMusicSubApiModel',
    'immersiveMusicSubApiTimeoutSec',
    'immersiveMusicSubApiPromptTemplate',
    'immersiveMusicStoryMoodRules',
    'immersiveMusicMyPlaylist',
    'immersiveMusicPlayerX',
    'immersiveMusicPlayerY',
];
const settings = { ...defaultSettings };
const extensionState = getExtensionState();

function getExtensionState() {
    if (!globalThis[EXTENSION_KEY] || typeof globalThis[EXTENSION_KEY] !== 'object') {
        globalThis[EXTENSION_KEY] = {};
    }

    return globalThis[EXTENSION_KEY];
}

function getModuleName() {
    const extensionPathMarker = '/scripts/extensions/';
    const currentUrl = new URL(import.meta.url);
    const currentPath = decodeURIComponent(currentUrl.pathname.replace(/\\/g, '/'));
    const markerIndex = currentPath.indexOf(extensionPathMarker);

    if (markerIndex === -1) {
        return 'third-party/SillyTavern-Mobile-Resize-Guard';
    }

    return currentPath
        .slice(markerIndex + extensionPathMarker.length)
        .replace(/\/(?:(?:dist|bundle)\/)?index\.js$/i, '');
}

function getExtensionId() {
    return MODULE_NAME.split('/').pop() || MODULE_NAME;
}

function initializeSettings() {
    if (!extension_settings[SETTINGS_KEY] || typeof extension_settings[SETTINGS_KEY] !== 'object') {
        extension_settings[SETTINGS_KEY] = {};
    }

    let removedLegacySetting = false;

    for (const key of legacySettingsKeys) {
        if (Object.prototype.hasOwnProperty.call(extension_settings[SETTINGS_KEY], key)) {
            delete extension_settings[SETTINGS_KEY][key];
            removedLegacySetting = true;
        }
    }

    for (const [key, value] of Object.entries(defaultSettings)) {
        if (Array.isArray(value)) {
            if (!Array.isArray(extension_settings[SETTINGS_KEY][key])) {
                extension_settings[SETTINGS_KEY][key] = [];
            }
        } else if (typeof extension_settings[SETTINGS_KEY][key] !== typeof value) {
            extension_settings[SETTINGS_KEY][key] = value;
        }
    }

    Object.assign(settings, defaultSettings, extension_settings[SETTINGS_KEY]);
    const migratedEntryStatesPrefs = migratePresetEntryStatesLocalStorageOnce();
    const normalizedPresetLinkedOptimizationSettings = normalizeLinkedPresetOptimizationSettings();
    const normalizedMessageEditClickSetting = normalizeMessageEditClickSettings();

    if (
        removedLegacySetting
        || migratedEntryStatesPrefs
        || normalizedPresetLinkedOptimizationSettings
        || normalizedMessageEditClickSetting
    ) {
        saveSettingsDebounced();
    }
}

function migratePresetEntryStatesLocalStorageOnce() {
    if (settings.presetEntryStatesLsMigrated === true) {
        return false;
    }
    try {
        const ls = globalThis.localStorage;
        if (ls) {
            const rawWb = ls.getItem('preset-transfer-entry-states-save-world-bindings');
            if (rawWb !== null) {
                settings.presetEntryStatesSaveWorldBindings = rawWb !== 'false';
            }
            const rawApi = ls.getItem('preset-transfer-entry-states-save-api-bindings');
            if (rawApi !== null) {
                settings.presetEntryStatesSaveApiBindings = rawApi !== 'false';
            }
            const rawAutoApi = ls.getItem('preset-transfer-entry-states-auto-preset-api');
            if (rawAutoApi !== null) {
                settings.presetEntryStatesAutoSwitchApi = rawAutoApi === 'true';
            }
            const rawProv = ls.getItem('preset-transfer-entry-states-api-provider');
            if (rawProv === 'acm' || rawProv === 'router') {
                settings.presetEntryStatesApiProvider = rawProv;
            }
            const rawFilter = ls.getItem('preset-transfer-entry-states-pm-filter');
            if (rawFilter === 'all' || rawFilter === 'enabled' || rawFilter === 'disabled') {
                settings.presetEntryStatesFilterMode = rawFilter;
            }
        }
    } catch {
        // ignore storage access errors
    }

    settings.presetEntryStatesLsMigrated = true;
    Object.assign(extension_settings[SETTINGS_KEY], {
        presetEntryStatesSaveWorldBindings: settings.presetEntryStatesSaveWorldBindings,
        presetEntryStatesSaveApiBindings: settings.presetEntryStatesSaveApiBindings,
        presetEntryStatesAutoSwitchApi: settings.presetEntryStatesAutoSwitchApi,
        presetEntryStatesApiProvider: settings.presetEntryStatesApiProvider,
        presetEntryStatesFilterMode: settings.presetEntryStatesFilterMode,
        presetEntryStatesLsMigrated: true,
    });
    return true;
}

function normalizeMessageEditClickSettings() {
    if (settings.messageDoubleClickEditEnabled && settings.messageTripleClickEditEnabled) {
        settings.messageDoubleClickEditEnabled = false;
        extension_settings[SETTINGS_KEY].messageDoubleClickEditEnabled = false;
        return true;
    }

    return false;
}

function normalizeLinkedPresetOptimizationSettings() {
    const enabled = linkedPresetOptimizationSettingKeys.some(key => settings[key] === true);
    let changed = false;

    for (const key of linkedPresetOptimizationSettingKeys) {
        if (settings[key] !== enabled) {
            settings[key] = enabled;
            extension_settings[SETTINGS_KEY][key] = enabled;
            changed = true;
        }
    }

    return changed;
}

function saveExtensionSettings() {
    const persistedSettings = { ...settings };
    for (const key of legacySettingsKeys) {
        delete persistedSettings[key];
        delete extension_settings[SETTINGS_KEY][key];
    }
    Object.assign(extension_settings[SETTINGS_KEY], persistedSettings);
    saveSettingsDebounced();
}

export {
    EXTENSION_ID,
    MODULE_NAME,
    defaultSettings,
    extensionState,
    getExtensionId,
    getExtensionState,
    getModuleName,
    initializeSettings,
    legacySettingsKeys,
    linkedPresetOptimizationSettingKeys,
    normalizeLinkedPresetOptimizationSettings,
    normalizeMessageEditClickSettings,
    saveExtensionSettings,
    settings,
};
