// 预设优化功能的公共出口(由原 presetOptimizations.js 拆分而来)
export { applyPresetAutoBackup, setPresetAutoBackupBackendAvailable } from './autoBackup.js';
export { applyPresetDragOptimization, cancelPromptManagerCustomDragPending, finishPromptManagerCustomDrag } from './dragCustom.js';
export { applyPresetEntryStates, bindPresetEntryStatesSettings, openEntryStatesModal } from './entryStates.js';
export { hydratePresetGlobalPromptLibrarySyncOnStartup } from './globalLibrary.js';
export { applyPresetInterfaceCollapse } from './interfaceCollapse.js';
export { applyPresetSaveOptimization, applyPresetToggleOptimization } from './saveToggle.js';
export { applyPresetScrollOptimization } from './scroll.js';
export { bindPresetOptimizationSettings, configurePresetOptimizations } from './state.js';
export { applyPresetSwitchOptimization } from './switchFast.js';
export { installOpenAITokenizerBulkBridge } from './tokenizer.js';
export { applyPresetUpgradeMigrate, openPresetUpgradeMigrateModal } from './upgradeMigrate.js';
export { applyPresetGrouping } from './vueList.js';
