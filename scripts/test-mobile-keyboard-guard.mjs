import assert from 'node:assert/strict';
import test from 'node:test';
import {
    isEditableInputDescriptor,
    isMobileVerticalKeyboardResize,
    shouldBlockProgrammaticFocusSteal,
    shouldBlockSpuriousEditableBlur,
    shouldProtectEditableFocusDuringKeyboardOpen,
} from '../src/chat/mobileKeyboardCore.js';

test('isEditableInputDescriptor identifies text inputs, textareas, and contenteditable across plugins', () => {
    assert.equal(isEditableInputDescriptor({ tagName: 'TEXTAREA' }), true);
    assert.equal(isEditableInputDescriptor({ tagName: 'INPUT', type: 'text' }), true);
    assert.equal(isEditableInputDescriptor({ tagName: 'INPUT', type: 'search' }), true);
    assert.equal(isEditableInputDescriptor({ tagName: 'INPUT', type: 'number' }), true);
    assert.equal(isEditableInputDescriptor({ tagName: 'DIV', contentEditable: 'true' }), true);
    assert.equal(isEditableInputDescriptor({ tagName: 'DIV', contentEditable: 'plaintext-only' }), true);

    assert.equal(isEditableInputDescriptor({ tagName: 'INPUT', type: 'checkbox' }), false);
    assert.equal(isEditableInputDescriptor({ tagName: 'INPUT', type: 'range' }), false);
    assert.equal(isEditableInputDescriptor({ tagName: 'INPUT', type: 'button' }), false);
    assert.equal(isEditableInputDescriptor({ tagName: 'INPUT', type: 'text', disabled: true }), false);
    assert.equal(isEditableInputDescriptor({ tagName: 'TEXTAREA', readOnly: true }), false);
    assert.equal(isEditableInputDescriptor({ tagName: 'DIV', contentEditable: 'false' }), false);
});

test('shouldBlockProgrammaticFocusSteal blocks focus theft during mobile keyboard-open window and releases cleanly', () => {
    assert.equal(shouldBlockProgrammaticFocusSteal({
        isMobileDevice: true,
        enabled: true,
        hasProtectedEditable: true,
        protectedTargetConnected: true,
        protectedAt: 1000,
        now: 1450,
        windowMs: 650,
        explicitlyDismissed: false,
        incomingIsSameTarget: false,
        incomingIsRecentlyTapped: false,
    }), true);

    // Same target is not a focus steal
    assert.equal(shouldBlockProgrammaticFocusSteal({
        isMobileDevice: true,
        enabled: true,
        hasProtectedEditable: true,
        protectedTargetConnected: true,
        protectedAt: 1000,
        now: 1450,
        incomingIsSameTarget: true,
    }), false);

    // User tapped outside / pressed Escape -> immediately allowed
    assert.equal(shouldBlockProgrammaticFocusSteal({
        isMobileDevice: true,
        enabled: true,
        hasProtectedEditable: true,
        protectedTargetConnected: true,
        protectedAt: 1000,
        now: 1200,
        explicitlyDismissed: true,
    }), false);

    // After 650ms window -> allowed
    assert.equal(shouldBlockProgrammaticFocusSteal({
        isMobileDevice: true,
        enabled: true,
        hasProtectedEditable: true,
        protectedTargetConnected: true,
        protectedAt: 1000,
        now: 1800,
        windowMs: 650,
    }), false);

    // Desktop is never blocked
    assert.equal(shouldBlockProgrammaticFocusSteal({
        isMobileDevice: false,
        enabled: true,
        hasProtectedEditable: true,
        protectedTargetConnected: true,
        protectedAt: 1000,
        now: 1200,
    }), false);
});

test('shouldBlockSpuriousEditableBlur blocks plugin auto-blur bounce while respecting internal blur and explicit dismiss', () => {
    assert.equal(shouldBlockSpuriousEditableBlur({
        isMobileDevice: true,
        enabled: true,
        isInternalBlur: false,
        isProtectedTarget: true,
        targetConnected: true,
        targetDisabledOrReadOnly: false,
        protectedAt: 2000,
        now: 2300,
        windowMs: 500,
        explicitlyDismissed: false,
    }), true);

    // Internal suppression/resume blur must always pass
    assert.equal(shouldBlockSpuriousEditableBlur({
        isMobileDevice: true,
        enabled: true,
        isInternalBlur: true,
        isProtectedTarget: true,
        protectedAt: 2000,
        now: 2200,
    }), false);

    // Outside tap or Escape/Enter dismiss releases immediately
    assert.equal(shouldBlockSpuriousEditableBlur({
        isMobileDevice: true,
        enabled: true,
        isInternalBlur: false,
        isProtectedTarget: true,
        protectedAt: 2000,
        now: 2200,
        explicitlyDismissed: true,
    }), false);

    // Detached or disabled element is allowed to blur
    assert.equal(shouldBlockSpuriousEditableBlur({
        isMobileDevice: true,
        enabled: true,
        isInternalBlur: false,
        isProtectedTarget: true,
        targetConnected: false,
        protectedAt: 2000,
        now: 2200,
    }), false);
});

test('isMobileVerticalKeyboardResize coalesces vertical keyboard resize storms while allowing orientation changes', () => {
    // Vertical height shrink with same width while plugin input is focused -> coalesce!
    assert.equal(isMobileVerticalKeyboardResize({
        isMobileDevice: true,
        enabled: true,
        prevWidth: 390,
        nextWidth: 390,
        prevHeight: 844,
        nextHeight: 512,
        editableFocused: true,
    }), true);

    // Recent tap on editable input even if focus is still transitioning -> coalesce!
    assert.equal(isMobileVerticalKeyboardResize({
        isMobileDevice: true,
        enabled: true,
        prevWidth: 390,
        nextWidth: 391,
        prevHeight: 844,
        nextHeight: 540,
        editableFocused: false,
        recentEditableTapMsAgo: 350,
    }), true);

    // Screen rotation (width changed) -> MUST pass through immediately
    assert.equal(isMobileVerticalKeyboardResize({
        isMobileDevice: true,
        enabled: true,
        prevWidth: 390,
        nextWidth: 844,
        prevHeight: 844,
        nextHeight: 390,
        editableFocused: true,
    }), false);

    // No editable active and not recently tapped -> pass through
    assert.equal(isMobileVerticalKeyboardResize({
        isMobileDevice: true,
        enabled: true,
        prevWidth: 390,
        nextWidth: 390,
        prevHeight: 844,
        nextHeight: 790,
        editableFocused: false,
        recentEditableTapMsAgo: 5000,
    }), false);

    // Desktop -> pass through
    assert.equal(isMobileVerticalKeyboardResize({
        isMobileDevice: false,
        enabled: true,
        prevWidth: 1440,
        nextWidth: 1440,
        prevHeight: 900,
        nextHeight: 700,
        editableFocused: true,
    }), false);
});

test('shouldProtectEditableFocusDuringKeyboardOpen guards only valid connected targets in window', () => {
    assert.equal(shouldProtectEditableFocusDuringKeyboardOpen({
        isMobileDevice: true,
        enabled: true,
        protectedTargetExists: true,
        protectedTargetConnected: true,
        protectedAt: 500,
        now: 900,
        windowMs: 650,
    }), true);

    assert.equal(shouldProtectEditableFocusDuringKeyboardOpen({
        isMobileDevice: true,
        enabled: true,
        protectedTargetExists: true,
        protectedTargetConnected: false,
        protectedAt: 500,
        now: 900,
        windowMs: 650,
    }), false);
});
