import * as scriptModule from '@sillytavern/script';
import { power_user } from '@sillytavern/scripts/power-user';
import { cancelDebounce } from '@sillytavern/scripts/utils';
import { CUSTOM_CSS_CODEMIRROR_EDITOR_KEY, CUSTOM_CSS_THEME_SYNC_SETTLE_DELAYS_MS, LAZY_THEME_CHANGE_GUARD_KEY, THEME_APPLY_REFLOW_GUARD_METRICS, THEME_APPLY_REFLOW_GUARD_PATCH_KEY, THEME_APPLY_REFLOW_GUARD_WINDOW_MS } from './constants.js';
import { syncCustomCssStateFromSettings } from './customCss.js';
import { extensionState, settings } from './state.js';

function getLazyThemeChangeGuardState() {
    if (!globalThis[LAZY_THEME_CHANGE_GUARD_KEY] || typeof globalThis[LAZY_THEME_CHANGE_GUARD_KEY] !== 'object') {
        globalThis[LAZY_THEME_CHANGE_GUARD_KEY] = {
            pointerdownPrewarmInstalled: false,
        };
    }

    return globalThis[LAZY_THEME_CHANGE_GUARD_KEY];
}

function syncCustomCssCodeMirrorFromThemeChange() {
    return syncCustomCssStateFromSettings('theme change', {
        forceEditor: true,
        refreshTarget: true,
        clearThemePending: true,
    });
}

function scheduleCustomCssCodeMirrorThemeSync() {
    beginThemeApplyReflowGuardWindow();

    const state = extensionState[CUSTOM_CSS_CODEMIRROR_EDITOR_KEY];

    if (!state?.enabled) {
        syncCustomCssStateFromSettings('theme change without CodeMirror', {
            forceEditor: false,
            refreshTarget: false,
            clearThemePending: false,
        });
        return;
    }

    const token = (state?.themeSyncToken ?? 0) + 1;

    state.themeSyncPending = true;
    state.themeSyncToken = token;
    state.themeSyncTimers ||= [];
    state.themeSyncFrames ||= [];
    clearCustomCssCodeMirrorThemeSyncTimers(state);

    const sync = () => {
        if (state?.enabled && state.themeSyncToken !== token) {
            return;
        }

        try {
            const complete = syncCustomCssCodeMirrorFromThemeChange();

            if (complete) {
                clearCustomCssCodeMirrorThemeSyncTimers(state);
            }
        } catch {
            // ignore theme sync errors
        }
    };

    if (typeof requestAnimationFrame === 'function') {
        const frame = requestAnimationFrame(() => sync('animation frame'));
        state.themeSyncFrames.push(frame);
    } else {
        queueCustomCssThemeSyncPass(state, token, () => sync('microtask'));
    }

    for (const delay of CUSTOM_CSS_THEME_SYNC_SETTLE_DELAYS_MS) {
        const timer = setTimeout(() => sync(`timeout ${delay}ms`), delay);
        state.themeSyncTimers.push(timer);
    }
}

function queueCustomCssThemeSyncPass(state, token, callback) {
    const run = () => {
        if (state?.enabled && state.themeSyncToken !== token) {
            return;
        }

        callback();
    };

    if (typeof queueMicrotask === 'function') {
        queueMicrotask(run);
    } else {
        const timer = setTimeout(run, 0);
        if (state?.enabled) {
            state.themeSyncTimers ||= [];
            state.themeSyncTimers.push(timer);
        }
    }
}

function snapshotThemePrintCharactersKeys() {
    if (!settings.customCssShadowPropertyEnabled) {
        return null;
    }

    return {
        bogusFolders: power_user.bogus_folders,
    };
}

function cancelThemePrintCharactersIfUnchanged(snapshot) {
    if (!snapshot || power_user.bogus_folders !== snapshot.bogusFolders) {
        return;
    }

    const printCharactersDebounced = scriptModule.printCharactersDebounced;

    if (typeof printCharactersDebounced === 'function') {
        cancelDebounce(printCharactersDebounced);
    }
}

function getThemeApplyReflowGuardState() {
    if (!extensionState.themeApplyReflowGuard) {
        extensionState.themeApplyReflowGuard = {
            installed: false,
            windowUntil: 0,
            cache: null,
            originalGetters: null,
            originalScrollTopSetter: null,
            pendingScrollTop: null,
            scrollTopFlushFrame: 0,
            endTimer: null,
        };
    }

    return extensionState.themeApplyReflowGuard;
}

function beginThemeApplyReflowGuardWindow() {
    if (!settings.customCssShadowPropertyEnabled) {
        return;
    }

    const state = getThemeApplyReflowGuardState();
    const windowActive = Date.now() < state.windowUntil && state.cache;
    state.windowUntil = Date.now() + THEME_APPLY_REFLOW_GUARD_WINDOW_MS;

    if (windowActive) {
        return;
    }

    state.cache = new Map();
    installThemeApplyReflowGuard(state);
    prewarmThemeApplyReflowGuardCache(state);
}

function prewarmThemeApplyReflowGuardCache(state) {
    const chat = document.getElementById('chat');

    if (!(chat instanceof HTMLElement) || !state.cache) {
        return;
    }

    for (const metric of THEME_APPLY_REFLOW_GUARD_METRICS) {
        const originalGet = state.originalGetters?.[metric];

        if (typeof originalGet === 'function') {
            state.cache.set(metric, { value: originalGet.call(chat), at: Date.now() });
        }
    }
}

function installThemeApplyReflowGuard(state) {
    if (state.installed) {
        return;
    }

    const prototype = globalThis.Element?.prototype;

    if (!prototype) {
        return;
    }

    for (const metric of THEME_APPLY_REFLOW_GUARD_METRICS) {
        const descriptor = Object.getOwnPropertyDescriptor(prototype, metric);

        if (!descriptor?.get || descriptor.get[THEME_APPLY_REFLOW_GUARD_PATCH_KEY]) {
            continue;
        }

        const originalGet = descriptor.get;

        state.originalGetters ||= {};
        state.originalGetters[metric] = originalGet;

        function guardedMetricGetter() {
            if (this instanceof HTMLElement && this.id === 'chat' && Date.now() < state.windowUntil && state.cache) {
                const entry = state.cache.get(metric);

                if (entry) {
                    return entry.value;
                }

                const value = originalGet.call(this);
                state.cache.set(metric, { value, at: Date.now() });
                return value;
            }

            return originalGet.call(this);
        }

        guardedMetricGetter[THEME_APPLY_REFLOW_GUARD_PATCH_KEY] = true;
        guardedMetricGetter.__baiBaiToolkitOriginalMetricGetter = originalGet;

        Object.defineProperty(prototype, metric, {
            ...descriptor,
            get: guardedMetricGetter,
        });
    }

    installThemeApplyScrollTopWriteDeferral(state, prototype);

    state.installed = true;
}

function installThemeApplyScrollTopWriteDeferral(state, prototype) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'scrollTop');

    if (!descriptor?.set || descriptor.set[THEME_APPLY_REFLOW_GUARD_PATCH_KEY]) {
        return;
    }

    const originalSet = descriptor.set;

    function themeWindowScrollTopSetter(value) {
        if (this instanceof HTMLElement && this.id === 'chat' && Date.now() < state.windowUntil) {
            state.pendingScrollTop = { element: this, value };

            if (!state.scrollTopFlushFrame && typeof requestAnimationFrame === 'function') {
                state.scrollTopFlushFrame = requestAnimationFrame(() => {
                    state.scrollTopFlushFrame = 0;
                    const pending = state.pendingScrollTop;
                    state.pendingScrollTop = null;

                    if (pending?.element?.isConnected) {
                        originalSet.call(pending.element, pending.value);
                    }
                });
            }

            return;
        }

        return originalSet.call(this, value);
    }

    themeWindowScrollTopSetter[THEME_APPLY_REFLOW_GUARD_PATCH_KEY] = true;
    themeWindowScrollTopSetter.__baiBaiToolkitOriginalScrollTopSetter = originalSet;

    Object.defineProperty(prototype, 'scrollTop', {
        ...descriptor,
        set: themeWindowScrollTopSetter,
    });
}

function clearCustomCssCodeMirrorThemeSyncTimers(state = extensionState[CUSTOM_CSS_CODEMIRROR_EDITOR_KEY]) {
    if (!state) {
        return;
    }

    for (const timer of state.themeSyncTimers || []) {
        clearTimeout(timer);
    }

    if (typeof cancelAnimationFrame === 'function') {
        for (const frame of state.themeSyncFrames || []) {
            cancelAnimationFrame(frame);
        }
    }

    state.themeSyncTimers = [];
    state.themeSyncFrames = [];
}

function installThemeSwitchPointerdownPrewarm() {
    const state = getLazyThemeChangeGuardState();
    if (state.pointerdownPrewarmInstalled || typeof document === 'undefined') {
        return;
    }

    document.addEventListener('pointerdown', (event) => {
        const target = event?.target;
        if (target instanceof Element
            && target.closest('#themes, #UI-presets-block, #theme-manager-panel')) {
            beginThemeApplyReflowGuardWindow();
        }
    }, true);

    state.pointerdownPrewarmInstalled = true;
}

export {
    beginThemeApplyReflowGuardWindow,
    cancelThemePrintCharactersIfUnchanged,
    clearCustomCssCodeMirrorThemeSyncTimers,
    getLazyThemeChangeGuardState,
    getThemeApplyReflowGuardState,
    installThemeApplyReflowGuard,
    installThemeApplyScrollTopWriteDeferral,
    installThemeSwitchPointerdownPrewarm,
    prewarmThemeApplyReflowGuardCache,
    queueCustomCssThemeSyncPass,
    scheduleCustomCssCodeMirrorThemeSync,
    snapshotThemePrintCharactersKeys,
    syncCustomCssCodeMirrorFromThemeChange,
};
