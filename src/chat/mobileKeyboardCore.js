// 移动端软键盘防回弹与防卡顿纯逻辑核心（零 DOM/SillyTavern 依赖，便于单元测试）：
// 1. 通用可编辑控件识别（覆盖酒馆正文、设置页与所有第三方插件面板中的 input / textarea / contenteditable）
// 2. 键盘弹起保护窗口内的焦点防抢占与防误 blur 判定
// 3. 移动端纯竖向键盘 resize 风暴判定（放行横竖屏切换，仅合并键盘动画期竖向尺寸抖动）

const NON_TEXT_INPUT_TYPES = new Set([
    'button',
    'checkbox',
    'color',
    'file',
    'hidden',
    'image',
    'radio',
    'range',
    'reset',
    'submit',
]);

const DEFAULT_FOCUS_PROTECT_WINDOW_MS = 650;
const DEFAULT_BLUR_PROTECT_WINDOW_MS = 500;
const DEFAULT_RESIZE_TAP_GRACE_MS = 1200;

function isEditableInputDescriptor({
    tagName = '',
    type = '',
    contentEditable = '',
    disabled = false,
    readOnly = false,
} = {}) {
    if (disabled || readOnly) {
        return false;
    }

    const normalizedTag = String(tagName || '').trim().toLowerCase();
    if (normalizedTag === 'textarea') {
        return true;
    }

    if (normalizedTag === 'input') {
        const normalizedType = String(type || 'text').trim().toLowerCase() || 'text';
        return !NON_TEXT_INPUT_TYPES.has(normalizedType);
    }

    if (contentEditable === true) {
        return true;
    }

    const normalizedEditable = String(contentEditable ?? '').trim().toLowerCase();
    return normalizedEditable === 'true' || normalizedEditable === 'plaintext-only';
}

function isWithinProtectionWindow(protectedAt, now, windowMs) {
    const start = Number(protectedAt || 0);
    const current = Number(now || 0);
    const limit = Number(windowMs || 0);
    if (!Number.isFinite(start) || !Number.isFinite(current) || !Number.isFinite(limit) || start <= 0 || limit <= 0) {
        return false;
    }
    const elapsed = current - start;
    return elapsed >= 0 && elapsed <= limit;
}

function shouldProtectEditableFocusDuringKeyboardOpen({
    isMobileDevice = false,
    enabled = true,
    protectedTargetExists = false,
    protectedTargetConnected = true,
    protectedAt = 0,
    now = 0,
    windowMs = DEFAULT_FOCUS_PROTECT_WINDOW_MS,
    explicitlyDismissed = false,
} = {}) {
    if (!isMobileDevice || !enabled || !protectedTargetExists || !protectedTargetConnected || explicitlyDismissed) {
        return false;
    }

    return isWithinProtectionWindow(protectedAt, now, windowMs);
}

function shouldBlockProgrammaticFocusSteal({
    isMobileDevice = false,
    enabled = true,
    hasProtectedEditable = false,
    protectedTargetConnected = true,
    protectedAt = 0,
    now = 0,
    windowMs = DEFAULT_FOCUS_PROTECT_WINDOW_MS,
    explicitlyDismissed = false,
    incomingIsSameTarget = false,
    incomingIsRecentlyTapped = false,
} = {}) {
    if (incomingIsSameTarget || incomingIsRecentlyTapped) {
        return false;
    }

    return shouldProtectEditableFocusDuringKeyboardOpen({
        isMobileDevice,
        enabled,
        protectedTargetExists: hasProtectedEditable,
        protectedTargetConnected,
        protectedAt,
        now,
        windowMs,
        explicitlyDismissed,
    });
}

function shouldBlockSpuriousEditableBlur({
    isMobileDevice = false,
    enabled = true,
    isInternalBlur = false,
    isProtectedTarget = false,
    targetConnected = true,
    targetDisabledOrReadOnly = false,
    protectedAt = 0,
    now = 0,
    windowMs = DEFAULT_BLUR_PROTECT_WINDOW_MS,
    explicitlyDismissed = false,
} = {}) {
    if (isInternalBlur || !isProtectedTarget || !targetConnected || targetDisabledOrReadOnly) {
        return false;
    }

    return shouldProtectEditableFocusDuringKeyboardOpen({
        isMobileDevice,
        enabled,
        protectedTargetExists: true,
        protectedTargetConnected: targetConnected,
        protectedAt,
        now,
        windowMs,
        explicitlyDismissed,
    });
}

function isMobileVerticalKeyboardResize({
    isMobileDevice = false,
    enabled = true,
    prevWidth = 0,
    nextWidth = 0,
    prevHeight = 0,
    nextHeight = 0,
    widthTolerancePx = 2,
    editableFocused = false,
    recentEditableTapMsAgo = Infinity,
    recentTapGraceMs = DEFAULT_RESIZE_TAP_GRACE_MS,
} = {}) {
    if (!isMobileDevice || !enabled) {
        return false;
    }

    const oldW = Number(prevWidth);
    const newW = Number(nextWidth);
    const oldH = Number(prevHeight);
    const newH = Number(nextHeight);

    if (!Number.isFinite(oldW) || !Number.isFinite(newW) || oldW <= 0 || newW <= 0) {
        return false;
    }

    // 宽度明显变化通常是横竖屏切换或分屏调整，必须立即放行
    if (Math.abs(newW - oldW) > Math.max(0, Number(widthTolerancePx || 0))) {
        return false;
    }

    // 高度完全没变说明不是键盘动画引发的尺寸抖动
    if (Number.isFinite(oldH) && Number.isFinite(newH) && oldH > 0 && newH > 0 && oldH === newH) {
        return false;
    }

    if (editableFocused) {
        return true;
    }

    const tapAgo = Number(recentEditableTapMsAgo);
    return Number.isFinite(tapAgo) && tapAgo >= 0 && tapAgo <= Number(recentTapGraceMs || DEFAULT_RESIZE_TAP_GRACE_MS);
}

export {
    DEFAULT_BLUR_PROTECT_WINDOW_MS,
    DEFAULT_FOCUS_PROTECT_WINDOW_MS,
    DEFAULT_RESIZE_TAP_GRACE_MS,
    NON_TEXT_INPUT_TYPES,
    isEditableInputDescriptor,
    isMobileVerticalKeyboardResize,
    shouldBlockProgrammaticFocusSteal,
    shouldBlockSpuriousEditableBlur,
    shouldProtectEditableFocusDuringKeyboardOpen,
};
