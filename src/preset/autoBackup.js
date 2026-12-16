import { oai_settings } from '@sillytavern/scripts/openai';
import { PRESET_AUTO_BACKUP_FETCH_KEY, PRESET_RENAME_SAVE_GATE_TIMEOUT_MS, PRESET_SAVE_URL } from './constants.js';
import { clearPendingPresetPromptChangesForSavedRevision, getPresetPromptSaveRevision } from './pendingChanges.js';
import { LOG_PREFIX, extensionState } from './state.js';

let presetAutoBackupBackendAvailable = false;

function applyPresetAutoBackup() {
    installPresetAutoBackupFetchHook();
}

function setPresetAutoBackupBackendAvailable() {
    presetAutoBackupBackendAvailable = false;
}

function installPresetAutoBackupFetchHook() {
    const existing = globalThis[PRESET_AUTO_BACKUP_FETCH_KEY];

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
        skipCount: 0,
        isEnabled: () => false,
    };

    state.wrappedFetch = function baiBaiToolkitPresetSaveTrackerFetch(input, init) {
        const isPresetSaveRequest = isPresetAutoBackupSourceRequest(input, init);
        const presetSaveBody = isPresetSaveRequest ? readPresetSaveBodySync(init) : null;
        const requestPromise = state.originalFetch(input, init);

        if (isOpenAiPresetSaveBody(presetSaveBody)) {
            trackOpenAiPresetSaveRequest(state, presetSaveBody, requestPromise);
        }

        return requestPromise;
    };

    state.wrappedFetch[PRESET_AUTO_BACKUP_FETCH_KEY] = true;
    globalThis[PRESET_AUTO_BACKUP_FETCH_KEY] = state;
    globalThis.fetch = state.wrappedFetch;
    return state;
}

function skipNextPresetAutoBackup() {
    return null;
}

function isPresetAutoBackupSourceRequest(input, init) {
    if (getPresetAutoBackupFetchMethod(input, init) !== 'POST') {
        return false;
    }

    const url = getPresetAutoBackupFetchUrl(input);

    if (!url || !url.includes(PRESET_SAVE_URL)) {
        return false;
    }

    try {
        return new URL(url, location.href).pathname === PRESET_SAVE_URL;
    } catch {
        return false;
    }
}

function beginPresetRenameBackupSuppression() {}
function capturePresetRenameBackupBodySync() {}
function flushPresetRenameBackup() {}

function isPresetRenameInProgress() {
    return Boolean(getOpenAiPresetRenameSaveGate());
}

function readPresetSaveBodySync(init) {
    try {
        const raw = init && typeof init.body === 'string' ? init.body : null;
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

function isOpenAiPresetSaveBody(body) {
    return Boolean(isPresetAutoBackupBody(body) && body.apiId === 'openai');
}

function trackOpenAiPresetSaveRequest(state, body, requestPromise) {
    if (!(state.activeOpenAiPresetSaveRequests instanceof Map)) {
        state.activeOpenAiPresetSaveRequests = new Map();
    }

    const presetName = body.name;
    const requests = state.activeOpenAiPresetSaveRequests.get(presetName) ?? new Set();
    const trackedPromise = Promise.resolve(requestPromise).then(
        response => new Promise(resolve => setTimeout(resolve, 0, response)),
        error => new Promise((_, reject) => setTimeout(reject, 0, error)),
    );
    requests.add(trackedPromise);
    state.activeOpenAiPresetSaveRequests.set(presetName, requests);

    const renameGate = getOpenAiPresetRenameSaveGate();

    if (renameGate && (presetName === renameGate.oldName || presetName === renameGate.newName)) {
        renameGate.latestSaveRequest = {
            presetName,
            revision: getPresetPromptSaveRevision(presetName),
            promise: trackedPromise,
        };
    }

    const cleanup = () => {
        requests.delete(trackedPromise);

        if (!requests.size) {
            state.activeOpenAiPresetSaveRequests.delete(presetName);
        }
    };

    trackedPromise.then(cleanup, cleanup);
}

function getActiveOpenAiPresetSaveRequests(presetName) {
    const state = globalThis[PRESET_AUTO_BACKUP_FETCH_KEY];
    const requests = state?.activeOpenAiPresetSaveRequests?.get(presetName);
    return requests instanceof Set ? Array.from(requests) : [];
}

function getOpenAiPresetRenameSaveGate() {
    const gate = extensionState.openAiPresetRenameSaveGate;
    return gate && typeof gate === 'object' ? gate : null;
}

function isOpenAiPresetRenameSaveGateActive() {
    return Boolean(getOpenAiPresetRenameSaveGate());
}

function beginOpenAiPresetRenameSaveGate(oldName, newName) {
    const existingGate = getOpenAiPresetRenameSaveGate();

    if (existingGate) {
        settleOpenAiPresetRenameSaveGate(existingGate, getOpenAiPresetRenameFallbackName(existingGate));
    }

    installPresetAutoBackupFetchHook();

    let resolveCompletion;
    const gate = {
        oldName,
        newName,
        renamed: false,
        latestSaveRequest: null,
        finalSavedRevision: null,
        deferredSaveTail: Promise.resolve(),
        completionPromise: new Promise(resolve => {
            resolveCompletion = resolve;
        }),
        resolveCompletion: null,
        timeout: 0,
    };

    gate.resolveCompletion = resolveCompletion;
    gate.timeout = setTimeout(() => {
        if (getOpenAiPresetRenameSaveGate() !== gate) {
            return;
        }

        console.debug(`${LOG_PREFIX} Preset rename save gate timed out`, {
            oldName: gate.oldName,
            newName: gate.newName,
            renamed: gate.renamed,
        });
        settleOpenAiPresetRenameSaveGate(gate, getOpenAiPresetRenameFallbackName(gate));
    }, PRESET_RENAME_SAVE_GATE_TIMEOUT_MS);
    extensionState.openAiPresetRenameSaveGate = gate;

    const activeRequests = [
        ...getActiveOpenAiPresetSaveRequests(oldName),
        ...getActiveOpenAiPresetSaveRequests(newName),
    ];

    return Promise.allSettled(Array.from(new Set(activeRequests)));
}

function markOpenAiPresetRenameSaveGateRenamed(oldName, newName) {
    const gate = getOpenAiPresetRenameSaveGate();

    if (!gate || gate.oldName !== oldName || gate.newName !== newName) {
        return false;
    }

    gate.renamed = true;
    return true;
}

function getOpenAiPresetRenameFallbackName(gate) {
    if (gate?.renamed || oai_settings?.preset_settings_openai === gate?.newName) {
        return gate?.newName;
    }

    return gate?.oldName;
}

function settleOpenAiPresetRenameSaveGate(gate, resolvedPresetName) {
    if (!gate || getOpenAiPresetRenameSaveGate() !== gate) {
        return false;
    }

    clearTimeout(gate.timeout);
    delete extensionState.openAiPresetRenameSaveGate;
    gate.resolveCompletion(resolvedPresetName);
    return true;
}

async function finishOpenAiPresetRenameSaveGateAfterFinalSave() {
    const gate = getOpenAiPresetRenameSaveGate();

    if (!gate || !gate.renamed) {
        return;
    }

    const finalSaveRequest = gate.latestSaveRequest;
    let saved = false;

    if (finalSaveRequest?.promise) {
        try {
            const response = await finalSaveRequest.promise;
            saved = response?.ok !== false;
        } catch (error) {
            console.debug(`${LOG_PREFIX} Failed to finish the final renamed preset save`, error);
        }
    }

    if (saved && Number.isFinite(finalSaveRequest.revision)) {
        gate.finalSavedRevision = finalSaveRequest.revision;
        clearPendingPresetPromptChangesForSavedRevision(
            finalSaveRequest.presetName,
            finalSaveRequest.revision,
        );
    }

    settleOpenAiPresetRenameSaveGate(gate, gate.newName);
}

function getOpenAiPresetSaveStateName(presetName) {
    const gate = getOpenAiPresetRenameSaveGate();

    if (!gate || (presetName !== gate.oldName && presetName !== gate.newName)) {
        return presetName;
    }

    return gate.renamed ? gate.newName : gate.oldName;
}

function isPresetAutoBackupBody(body) {
    return Boolean(
        body
        && typeof body === 'object'
        && !Array.isArray(body)
        && typeof body.name === 'string'
        && body.name.trim()
        && body.preset
        && typeof body.preset === 'object',
    );
}

function getPresetAutoBackupFetchUrl(input) {
    if (typeof input === 'string') {
        return input;
    }

    if (input instanceof URL) {
        return input.href;
    }

    if (isPresetAutoBackupRequest(input)) {
        return input.url;
    }

    return '';
}

function getPresetAutoBackupFetchMethod(input, init) {
    return String(init?.method || (isPresetAutoBackupRequest(input) ? input.method : '') || 'GET').toUpperCase();
}

function isPresetAutoBackupRequest(value) {
    return typeof Request === 'function' && value instanceof Request;
}

export {
    applyPresetAutoBackup,
    beginOpenAiPresetRenameSaveGate,
    beginPresetRenameBackupSuppression,
    capturePresetRenameBackupBodySync,
    finishOpenAiPresetRenameSaveGateAfterFinalSave,
    flushPresetRenameBackup,
    getActiveOpenAiPresetSaveRequests,
    getOpenAiPresetRenameFallbackName,
    getOpenAiPresetRenameSaveGate,
    getOpenAiPresetSaveStateName,
    getPresetAutoBackupFetchMethod,
    getPresetAutoBackupFetchUrl,
    installPresetAutoBackupFetchHook,
    isOpenAiPresetRenameSaveGateActive,
    isOpenAiPresetSaveBody,
    isPresetAutoBackupBody,
    isPresetAutoBackupRequest,
    isPresetAutoBackupSourceRequest,
    isPresetRenameInProgress,
    markOpenAiPresetRenameSaveGateRenamed,
    presetAutoBackupBackendAvailable,
    readPresetSaveBodySync,
    setPresetAutoBackupBackendAvailable,
    settleOpenAiPresetRenameSaveGate,
    skipNextPresetAutoBackup,
    trackOpenAiPresetSaveRequest,
};
