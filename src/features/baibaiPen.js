import { extension_settings, extensionNames } from '@sillytavern/scripts/extensions';
import { openPenWindow, startPen, stopPen } from '../pen/index.ts';
import { settings } from './state.js';

const STANDALONE_PEN_RE = /^(?:third-party\/)?st-baibai-(?:pen|inkwell)$/i;

/**
 * 检测是否已安装且启用了独立版柏宝砚插件（ST-BaiBai-Pen / ST-BaiBai-Inkwell）。
 * 若独立版正在运行，内置柏宝砚自动退让以避免双悬浮球与双宿主冲突。
 */
function findStandalonePen() {
    if (!Array.isArray(extensionNames)) {
        return null;
    }
    const disabled = Array.isArray(extension_settings?.disabledExtensions)
        ? extension_settings.disabledExtensions
        : [];
    return extensionNames.find(name => STANDALONE_PEN_RE.test(String(name)) && !disabled.includes(name)) || null;
}

function isBaibaiPenActive() {
    return settings.baibaiPenEnabled === true && !findStandalonePen();
}

function applyBaibaiPen() {
    if (isBaibaiPenActive()) {
        startPen();
    } else {
        stopPen();
    }
    syncBaibaiPenCompatibilityHint();
}

function openBaibaiPenWorkspace() {
    const conflict = findStandalonePen();
    if (conflict) {
        globalThis.toastr?.warning?.('检测到已启用独立版「柏宝砚」插件，请先停用独立版后再使用内置版。', '柏宝箱');
        return;
    }
    if (!settings.baibaiPenEnabled) {
        globalThis.toastr?.info?.('请先勾选启用「柏宝砚」开关。', '柏宝箱');
        return;
    }
    openPenWindow();
}

function syncBaibaiPenCompatibilityHint() {
    const conflict = findStandalonePen();
    const toggle = $('#bai_bai_toolkit_baibai_pen_enabled');
    const hint = $('#bai_bai_toolkit_baibai_pen_conflict_hint');
    const openBtn = $('#bai_bai_toolkit_baibai_pen_open_btn');

    if (!toggle.length) {
        return;
    }

    if (conflict) {
        toggle.prop('checked', false).prop('disabled', true);
        hint.text('检测到已启用独立版「柏宝砚」插件，内置版已自动退让以避免冲突。如需使用内置二合一审读版，请在扩展列表中停用独立版后刷新。').show();
        openBtn.prop('disabled', true);
    } else {
        toggle.prop('disabled', false).prop('checked', settings.baibaiPenEnabled === true);
        hint.hide();
        openBtn.prop('disabled', settings.baibaiPenEnabled !== true);
    }
}

function bindBaibaiPenSettings({ saveSettings }) {
    const toggle = $('#bai_bai_toolkit_baibai_pen_enabled');
    const openBtn = $('#bai_bai_toolkit_baibai_pen_open_btn');

    toggle.off('input.bbtPen').on('input.bbtPen', function () {
        if (findStandalonePen()) {
            $(this).prop('checked', false);
            syncBaibaiPenCompatibilityHint();
            return;
        }
        settings.baibaiPenEnabled = Boolean($(this).prop('checked'));
        if (typeof saveSettings === 'function') {
            saveSettings();
        }
        applyBaibaiPen();
    });

    openBtn.off('click.bbtPen').on('click.bbtPen', function () {
        openBaibaiPenWorkspace();
    });

    syncBaibaiPenCompatibilityHint();
}

export {
    applyBaibaiPen,
    bindBaibaiPenSettings,
    findStandalonePen,
    isBaibaiPenActive,
    openBaibaiPenWorkspace,
};
