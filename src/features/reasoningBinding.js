// 推理内容格式化自动切换 — 宿主事件监听与柏宝箱设置面板 UI（移植自 ST-BaiBai-Book）
import * as scriptModule from '@sillytavern/script';
import { callGenericPopup, POPUP_TYPE } from '@sillytavern/scripts/popup';
import { LOG_PREFIX } from './constants.js';
import {
    getHostContext,
    isRelevantHostControl,
    listAvailableChatPresets,
    listAvailableReasoningPresets,
    matchReasoningBinding,
    newReasoningBindingRule,
    normalizeReasoningBindingRules,
    readReasoningRuntimeSnapshot,
    runReasoningFormattingSync,
} from './reasoningBindingCore.js';
import { extensionState, saveExtensionSettings, settings } from './state.js';

const REASONING_BINDING_STYLE_ID = 'bai_bai_toolkit_reasoning_binding_style';
const REASONING_BINDING_STATE_KEY = '__baiBaiToolkitReasoningBinding';

function getReasoningBindingState() {
    return extensionState[REASONING_BINDING_STATE_KEY] ??= {
        installed: false,
        applying: false,
        debounceTimer: null,
        refreshPanelUi: null,
    };
}

function getRules() {
    if (!Array.isArray(settings.reasoningBindingRules)) {
        settings.reasoningBindingRules = [];
    }
    return settings.reasoningBindingRules;
}

function showToast(message, type = 'info') {
    try {
        if (typeof toastr?.[type] === 'function') {
            toastr[type](message, '推理格式化自动切换');
            return;
        }
        if (typeof toastr?.info === 'function') {
            toastr.info(message, '推理格式化自动切换');
        }
    } catch {
        // ignore
    }
}

function syncReasoningFormattingBinding({ force = false, silent = false } = {}) {
    const state = getReasoningBindingState();
    const enabled = settings.reasoningBindingEnabled === true;
    const rules = getRules();

    if (state.applying) {
        const snapshot = readReasoningRuntimeSnapshot();
        return {
            status: 'unchanged',
            snapshot,
            match: null,
            fromPreset: snapshot.reasoningPreset,
            toPreset: snapshot.reasoningPreset,
        };
    }

    state.applying = true;
    let res;
    try {
        res = runReasoningFormattingSync({ enabled, rules, force });
    } finally {
        state.applying = false;
    }

    if (res.status === 'switched' && !silent && settings.reasoningBindingShowToast !== false && res.match) {
        const by = res.match.matchedBy === 'model'
            ? `模型「${res.match.rule.pattern}」`
            : `预设「${res.match.rule.pattern}」`;
        showToast(`已按${by}切换推理格式化 → ${res.toPreset}`, 'info');
    }

    if (typeof state.refreshPanelUi === 'function') {
        try {
            state.refreshPanelUi();
        } catch {
            // ignore
        }
    }

    return res;
}

function scheduleReasoningSync(delayMs = 80) {
    const state = getReasoningBindingState();
    if (settings.reasoningBindingEnabled !== true) {
        return;
    }
    if (state.debounceTimer !== null) {
        clearTimeout(state.debounceTimer);
    }
    state.debounceTimer = setTimeout(() => {
        state.debounceTimer = null;
        syncReasoningFormattingBinding();
    }, delayMs);
}

function installReasoningBinding() {
    const state = getReasoningBindingState();
    if (state.installed) {
        return;
    }
    state.installed = true;

    const ctx = getHostContext();
    const eventSource = scriptModule.eventSource || ctx?.eventSource;
    const evTypes = scriptModule.event_types || ctx?.eventTypes || ctx?.event_types || {};

    const subscribed = new Set();
    const subscribe = (key, handler, first = false) => {
        const evName = evTypes[key];
        if (!evName || subscribed.has(evName) || !eventSource) {
            return;
        }
        subscribed.add(evName);
        try {
            if (first && typeof eventSource.makeFirst === 'function') {
                eventSource.makeFirst(evName, handler);
            } else if (typeof eventSource.on === 'function') {
                eventSource.on(evName, handler);
            }
        } catch (error) {
            console.debug(`${LOG_PREFIX} reasoningBinding subscribe failed: ${key}`, error);
        }
    };

    const handleHostChange = () => {
        scheduleReasoningSync(80);
        if (typeof state.refreshPanelUi === 'function') {
            setTimeout(() => {
                try {
                    state.refreshPanelUi?.();
                } catch {
                    // ignore
                }
            }, 120);
        }
    };

    // 发送消息前同步校对一次，防止手动切换模型未派发事件导致本轮漏切
    const handlePreGenerationSync = () => {
        if (settings.reasoningBindingEnabled === true) {
            syncReasoningFormattingBinding();
        }
    };

    subscribe('GENERATION_STARTED', handlePreGenerationSync, true);
    subscribe('CHAT_COMPLETION_SETTINGS_READY', handlePreGenerationSync, true);
    subscribe('PRESET_CHANGED', handleHostChange);
    subscribe('OAI_PRESET_CHANGED_AFTER', handleHostChange);
    subscribe('SETTINGS_UPDATED', handleHostChange);
    subscribe('CONNECTION_PROFILE_LOADED', handleHostChange);
    subscribe('CHAT_CHANGED', handleHostChange);
    subscribe('APP_READY', () => scheduleReasoningSync(150));

    if (typeof document !== 'undefined') {
        document.addEventListener(
            'change',
            (ev) => {
                if (isRelevantHostControl(ev.target)) {
                    if (settings.reasoningBindingEnabled === true) {
                        scheduleReasoningSync(100);
                    }
                    if (typeof state.refreshPanelUi === 'function') {
                        setTimeout(() => {
                            try {
                                state.refreshPanelUi?.();
                            } catch {
                                // ignore
                            }
                        }, 130);
                    }
                }
            },
            true,
        );
    }
}

function applyReasoningBinding() {
    installReasoningBinding();
    if (settings.reasoningBindingEnabled === true) {
        scheduleReasoningSync(120);
    }
}

function injectReasoningBindingStyles() {
    if (document.getElementById(REASONING_BINDING_STYLE_ID)) {
        return;
    }

    const style = document.createElement('style');
    style.id = REASONING_BINDING_STYLE_ID;
    style.textContent = `
.bbt-rb-hint {
    margin: 0;
    font-size: 0.86em;
    line-height: 1.5;
    opacity: 0.78;
}

.bbt-rb-status-card {
    border: 1px solid var(--SmartThemeBorderColor, rgba(160, 160, 175, 0.3));
    border-radius: 6px;
    padding: 8px 10px;
    background: rgba(128, 128, 145, 0.08);
    display: flex;
    flex-direction: column;
    gap: 5px;
}

.bbt-rb-status-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 0.9em;
    font-weight: bold;
    opacity: 0.9;
}

.bbt-rb-kv {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    font-size: 0.88em;
    line-height: 1.4;
}

.bbt-rb-k {
    opacity: 0.75;
    flex-shrink: 0;
}

.bbt-rb-v {
    max-width: 72%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.92em;
    padding: 1px 6px;
    border-radius: 4px;
    background: rgba(128, 128, 145, 0.14);
}

.bbt-rb-match {
    text-align: right;
    opacity: 0.75;
    word-break: break-word;
}

.bbt-rb-match.is-hit {
    opacity: 1;
    color: var(--SmartThemeQuoteColor, inherit);
    font-weight: 600;
}

.bbt-rb-quick-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
}

.bbt-rb-quick-row .menu_button {
    flex: 1 1 auto;
    justify-content: center;
    padding: 4px 8px;
    font-size: 0.86em;
    min-height: 28px;
}

.bbt-rb-rules-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.bbt-rb-rule-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.bbt-rb-rule-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px;
    border: 1px solid var(--SmartThemeBorderColor, rgba(160, 160, 175, 0.28));
    border-radius: 6px;
    background: rgba(128, 128, 145, 0.06);
}

.bbt-rb-rule-item.is-disabled {
    opacity: 0.52;
}

.bbt-rb-rule-main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px;
    cursor: pointer;
    font-size: 0.88em;
}

.bbt-rb-kind {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 4px;
    font-size: 0.82em;
    font-weight: 600;
    flex-shrink: 0;
    border: 1px solid var(--SmartThemeBorderColor, rgba(160, 160, 175, 0.35));
}

.bbt-rb-kind.is-model {
    color: var(--SmartThemeQuoteColor, inherit);
    border-color: var(--SmartThemeQuoteColor, rgba(160, 160, 175, 0.5));
}

.bbt-rb-pattern,
.bbt-rb-target {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
}

.bbt-rb-arrow {
    opacity: 0.6;
}

.bbt-rb-rule-acts {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
}

.bbt-rb-icon-btn {
    appearance: none;
    -webkit-appearance: none;
    border: 1px solid var(--SmartThemeBorderColor, rgba(160, 160, 175, 0.3));
    background: rgba(128, 128, 145, 0.12);
    color: var(--SmartThemeBodyColor, inherit);
    border-radius: 5px;
    width: 26px;
    height: 26px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
    font-size: 0.82em;
}

.bbt-rb-icon-btn:hover {
    background: rgba(128, 128, 145, 0.24);
}

.bbt-rb-editor-form {
    display: flex;
    flex-direction: column;
    gap: 10px;
    text-align: left;
    padding: 4px 2px;
}

.bbt-rb-editor-field {
    display: flex;
    flex-direction: column;
    gap: 5px;
}

.bbt-rb-editor-field-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 0.92em;
    font-weight: 600;
}

.bbt-rb-link-btn {
    appearance: none;
    background: none;
    border: 0;
    padding: 0;
    color: var(--SmartThemeQuoteColor, inherit);
    font-size: 0.88em;
    cursor: pointer;
    text-decoration: underline;
}

.bbt-rb-segmented {
    display: flex;
    gap: 6px;
}

.bbt-rb-seg-btn {
    flex: 1;
    appearance: none;
    border: 1px solid var(--SmartThemeBorderColor, rgba(160, 160, 175, 0.35));
    background: rgba(128, 128, 145, 0.1);
    color: var(--SmartThemeBodyColor, inherit);
    border-radius: 6px;
    padding: 6px 10px;
    cursor: pointer;
    font-size: 0.9em;
}

.bbt-rb-seg-btn.is-active {
    border-color: var(--SmartThemeQuoteColor, rgba(160, 160, 175, 0.7));
    color: var(--SmartThemeQuoteColor, inherit);
    background: rgba(128, 128, 145, 0.22);
    font-weight: 600;
}
`;
    document.head.append(style);
}

function bindReasoningBindingSettings({ saveSettings = saveExtensionSettings } = {}) {
    injectReasoningBindingStyles();
    installReasoningBinding();

    settings.reasoningBindingRules = normalizeReasoningBindingRules(settings.reasoningBindingRules);

    const enabledEl = document.getElementById('bai_bai_toolkit_reasoning_binding_enabled');
    const toastEl = document.getElementById('bai_bai_toolkit_reasoning_binding_show_toast');
    const refreshBtn = document.getElementById('bai_bai_toolkit_reasoning_binding_refresh');
    const modelValEl = document.getElementById('bai_bai_toolkit_reasoning_binding_cur_model');
    const presetValEl = document.getElementById('bai_bai_toolkit_reasoning_binding_cur_preset');
    const reasoningValEl = document.getElementById('bai_bai_toolkit_reasoning_binding_cur_reasoning');
    const matchValEl = document.getElementById('bai_bai_toolkit_reasoning_binding_cur_match');
    const quickModelBtn = document.getElementById('bai_bai_toolkit_reasoning_binding_quick_model');
    const quickPresetBtn = document.getElementById('bai_bai_toolkit_reasoning_binding_quick_preset');
    const testBtn = document.getElementById('bai_bai_toolkit_reasoning_binding_test');
    const addBtn = document.getElementById('bai_bai_toolkit_reasoning_binding_add');
    const countEl = document.getElementById('bai_bai_toolkit_reasoning_binding_count');
    const listEl = document.getElementById('bai_bai_toolkit_reasoning_binding_list');
    const emptyEl = document.getElementById('bai_bai_toolkit_reasoning_binding_empty');

    if (!(enabledEl instanceof HTMLInputElement)) {
        return;
    }

    const persist = () => {
        if (typeof saveSettings === 'function') {
            saveSettings();
        }
    };

    const renderStatusAndRules = () => {
        const snapshot = readReasoningRuntimeSnapshot();
        const rules = getRules();
        const currentMatch = matchReasoningBinding(rules, snapshot);

        if (modelValEl) {
            modelValEl.textContent = snapshot.model || '未检测到';
            modelValEl.title = snapshot.model || '';
        }
        if (presetValEl) {
            presetValEl.textContent = snapshot.preset || '未检测到';
            presetValEl.title = snapshot.preset || '';
        }
        if (reasoningValEl) {
            reasoningValEl.textContent = snapshot.reasoningPreset || '未检测到';
            reasoningValEl.title = snapshot.reasoningPreset || '';
        }
        if (matchValEl) {
            if (currentMatch) {
                const kindText = currentMatch.matchedBy === 'model' ? '模型' : '预设';
                matchValEl.textContent = `${kindText}「${currentMatch.rule.pattern}」→ ${currentMatch.targetPreset}`;
                matchValEl.classList.add('is-hit');
            } else {
                matchValEl.textContent = '未命中规则（保持当前不变）';
                matchValEl.classList.remove('is-hit');
            }
        }
        if (countEl) {
            countEl.textContent = String(rules.length);
        }

        if (listEl && emptyEl) {
            listEl.textContent = '';
            if (rules.length === 0) {
                listEl.style.display = 'none';
                emptyEl.style.display = '';
            } else {
                listEl.style.display = '';
                emptyEl.style.display = 'none';
                for (const rule of rules) {
                    listEl.append(createRuleListItem(rule));
                }
            }
        }
    };

    const createRuleListItem = (rule) => {
        const li = document.createElement('li');
        li.className = `bbt-rb-rule-item${rule.enabled ? '' : ' is-disabled'}`;

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'checkbox';
        checkbox.checked = rule.enabled !== false;
        checkbox.title = rule.enabled ? '已启用（点击停用）' : '已停用（点击启用）';
        checkbox.addEventListener('change', () => {
            rule.enabled = checkbox.checked;
            persist();
            renderStatusAndRules();
            if (settings.reasoningBindingEnabled === true) {
                syncReasoningFormattingBinding();
            }
        });

        const main = document.createElement('div');
        main.className = 'bbt-rb-rule-main';
        main.addEventListener('click', () => {
            void openRuleEditor(rule);
        });

        const kind = document.createElement('span');
        kind.className = `bbt-rb-kind ${rule.matchType === 'model' ? 'is-model' : 'is-preset'}`;
        kind.textContent = rule.matchType === 'model' ? '模型' : '预设';

        const pattern = document.createElement('span');
        pattern.className = 'bbt-rb-pattern';
        pattern.textContent = rule.pattern;
        pattern.title = rule.pattern;

        const arrow = document.createElement('span');
        arrow.className = 'bbt-rb-arrow';
        arrow.textContent = '→';

        const target = document.createElement('span');
        target.className = 'bbt-rb-target';
        target.textContent = rule.reasoningPreset;
        target.title = rule.reasoningPreset;

        main.append(kind, pattern, arrow, target);

        const acts = document.createElement('div');
        acts.className = 'bbt-rb-rule-acts';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'bbt-rb-icon-btn';
        editBtn.title = '编辑规则';
        editBtn.setAttribute('aria-label', '编辑规则');
        editBtn.innerHTML = '<i class="fa-solid fa-pen"></i>';
        editBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            void openRuleEditor(rule);
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'bbt-rb-icon-btn';
        delBtn.title = '删除规则';
        delBtn.setAttribute('aria-label', '删除规则');
        delBtn.innerHTML = '<i class="fa-solid fa-trash"></i>';
        delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const rules = getRules();
            const idx = rules.findIndex(r => r.id === rule.id);
            if (idx >= 0) {
                rules.splice(idx, 1);
                persist();
                renderStatusAndRules();
                showToast('已删除绑定规则', 'info');
            }
        });

        acts.append(editBtn, delBtn);
        li.append(checkbox, main, acts);
        return li;
    };

    const openRuleEditor = async (editingRule = null, defaults = null) => {
        const snapshot = readReasoningRuntimeSnapshot();
        const chatPresets = listAvailableChatPresets();
        const reasoningPresets = listAvailableReasoningPresets();

        const draft = editingRule
            ? { ...editingRule }
            : newReasoningBindingRule(
                defaults?.matchType ?? 'model',
                defaults?.pattern ?? '',
                defaults?.reasoningPreset ?? snapshot.reasoningPreset,
            );

        let manualPresetInput = chatPresets.length === 0;
        let manualReasoningInput = reasoningPresets.length === 0;

        const form = document.createElement('div');
        form.className = 'bbt-rb-editor-form';

        const titleEl = document.createElement('h4');
        titleEl.style.margin = '0 0 2px';
        titleEl.textContent = editingRule ? '编辑绑定规则' : '新增绑定规则';
        form.append(titleEl);

        // 1. 匹配方式
        const typeField = document.createElement('div');
        typeField.className = 'bbt-rb-editor-field';
        const typeHead = document.createElement('div');
        typeHead.className = 'bbt-rb-editor-field-head';
        typeHead.textContent = '匹配方式';
        const segmented = document.createElement('div');
        segmented.className = 'bbt-rb-segmented';
        const modelSegBtn = document.createElement('button');
        modelSegBtn.type = 'button';
        modelSegBtn.className = 'bbt-rb-seg-btn';
        modelSegBtn.textContent = '按模型（关键词）';
        const presetSegBtn = document.createElement('button');
        presetSegBtn.type = 'button';
        presetSegBtn.className = 'bbt-rb-seg-btn';
        presetSegBtn.textContent = '按对话预设';
        segmented.append(modelSegBtn, presetSegBtn);
        typeField.append(typeHead, segmented);
        form.append(typeField);

        // 2. 匹配条件区域（按类型动态渲染）
        const patternField = document.createElement('div');
        patternField.className = 'bbt-rb-editor-field';
        form.append(patternField);

        // 3. 目标推理格式化方案区域
        const reasoningField = document.createElement('div');
        reasoningField.className = 'bbt-rb-editor-field';
        form.append(reasoningField);

        const renderPatternField = () => {
            patternField.textContent = '';
            const head = document.createElement('div');
            head.className = 'bbt-rb-editor-field-head';

            if (draft.matchType === 'model') {
                const lbl = document.createElement('span');
                lbl.textContent = '模型关键词（不区分大小写包含匹配）';
                head.append(lbl);
                if (snapshot.model) {
                    const fillBtn = document.createElement('button');
                    fillBtn.type = 'button';
                    fillBtn.className = 'bbt-rb-link-btn';
                    fillBtn.textContent = '填入当前模型';
                    fillBtn.addEventListener('click', () => {
                        draft.pattern = snapshot.model;
                        input.value = draft.pattern;
                    });
                    head.append(fillBtn);
                }

                const input = document.createElement('input');
                input.type = 'text';
                input.className = 'text_pole';
                input.placeholder = '例如 4c、4n、gemini-2.5 或完整模型名';
                input.value = draft.pattern;
                input.addEventListener('input', () => {
                    draft.pattern = input.value;
                });

                const hint = document.createElement('small');
                hint.style.opacity = '0.75';
                hint.textContent = '提示：可把完整模型名精简成关键词（如 4c、4n），模型规则优先于预设规则。';

                patternField.append(head, input, hint);
            } else {
                const lbl = document.createElement('span');
                lbl.textContent = '对话预设名称（精确匹配）';
                head.append(lbl);

                if (chatPresets.length > 0) {
                    const toggleBtn = document.createElement('button');
                    toggleBtn.type = 'button';
                    toggleBtn.className = 'bbt-rb-link-btn';
                    toggleBtn.textContent = manualPresetInput ? '改为下拉选择' : '改为手动输入';
                    toggleBtn.addEventListener('click', () => {
                        manualPresetInput = !manualPresetInput;
                        renderPatternField();
                    });
                    head.append(toggleBtn);
                }

                patternField.append(head);

                if (manualPresetInput || chatPresets.length === 0) {
                    const input = document.createElement('input');
                    input.type = 'text';
                    input.className = 'text_pole';
                    input.placeholder = '请输入对话预设名称';
                    input.value = draft.pattern;
                    input.addEventListener('input', () => {
                        draft.pattern = input.value;
                    });
                    patternField.append(input);
                } else {
                    const select = document.createElement('select');
                    select.className = 'text_pole';
                    const options = [
                        { value: '', label: '请选择对话预设' },
                        ...chatPresets.map(n => ({ value: n, label: n })),
                    ];
                    if (draft.pattern && !chatPresets.includes(draft.pattern)) {
                        options.push({ value: draft.pattern, label: draft.pattern });
                    }
                    for (const optDef of options) {
                        const opt = document.createElement('option');
                        opt.value = optDef.value;
                        opt.textContent = optDef.label;
                        select.append(opt);
                    }
                    select.value = draft.pattern;
                    select.addEventListener('change', () => {
                        draft.pattern = select.value;
                    });
                    patternField.append(select);
                }
            }
        };

        const renderReasoningField = () => {
            reasoningField.textContent = '';
            const head = document.createElement('div');
            head.className = 'bbt-rb-editor-field-head';
            const lbl = document.createElement('span');
            lbl.textContent = '目标推理格式化方案';
            head.append(lbl);

            if (reasoningPresets.length > 0) {
                const toggleBtn = document.createElement('button');
                toggleBtn.type = 'button';
                toggleBtn.className = 'bbt-rb-link-btn';
                toggleBtn.textContent = manualReasoningInput ? '改为下拉选择' : '改为手动输入';
                toggleBtn.addEventListener('click', () => {
                    manualReasoningInput = !manualReasoningInput;
                    renderReasoningField();
                });
                head.append(toggleBtn);
            }
            reasoningField.append(head);

            if (manualReasoningInput || reasoningPresets.length === 0) {
                const input = document.createElement('input');
                input.type = 'text';
                input.className = 'text_pole';
                input.placeholder = '例如 Think XML、check_list';
                input.value = draft.reasoningPreset;
                input.addEventListener('input', () => {
                    draft.reasoningPreset = input.value;
                });
                reasoningField.append(input);
            } else {
                const select = document.createElement('select');
                select.className = 'text_pole';
                const options = [
                    { value: '', label: '请选择推理格式化方案' },
                    ...reasoningPresets.map(n => ({ value: n, label: n })),
                ];
                if (draft.reasoningPreset && !reasoningPresets.includes(draft.reasoningPreset)) {
                    options.push({ value: draft.reasoningPreset, label: draft.reasoningPreset });
                }
                for (const optDef of options) {
                    const opt = document.createElement('option');
                    opt.value = optDef.value;
                    opt.textContent = optDef.label;
                    select.append(opt);
                }
                select.value = draft.reasoningPreset;
                select.addEventListener('change', () => {
                    draft.reasoningPreset = select.value;
                });
                reasoningField.append(select);
            }
        };

        const updateSegButtons = () => {
            modelSegBtn.classList.toggle('is-active', draft.matchType === 'model');
            presetSegBtn.classList.toggle('is-active', draft.matchType === 'preset');
        };

        modelSegBtn.addEventListener('click', () => {
            if (draft.matchType === 'model') {
                return;
            }
            draft.matchType = 'model';
            draft.pattern = snapshot.model || '';
            updateSegButtons();
            renderPatternField();
        });

        presetSegBtn.addEventListener('click', () => {
            if (draft.matchType === 'preset') {
                return;
            }
            draft.matchType = 'preset';
            draft.pattern = snapshot.preset || '';
            updateSegButtons();
            renderPatternField();
        });

        updateSegButtons();
        renderPatternField();
        renderReasoningField();

        const confirmed = await callGenericPopup(form, POPUP_TYPE.CONFIRM, '', {
            okButton: '保存',
            cancelButton: '取消',
            allowVerticalScrolling: true,
            onClosing: (popup) => {
                if (popup.result !== 1 && popup.result !== true) {
                    return true;
                }
                const pattern = String(draft.pattern || '').trim();
                const reasoningPreset = String(draft.reasoningPreset || '').trim();
                if (!pattern) {
                    showToast(draft.matchType === 'model' ? '请填写模型关键词（如 4c / 4n）' : '请选择或填写对话预设名', 'warning');
                    return false;
                }
                if (!reasoningPreset) {
                    showToast('请选择或填写目标推理格式化方案', 'warning');
                    return false;
                }
                return true;
            },
        });

        if (!confirmed) {
            return;
        }

        const normalized = {
            ...draft,
            pattern: String(draft.pattern || '').trim(),
            reasoningPreset: String(draft.reasoningPreset || '').trim(),
        };

        const rules = getRules();
        if (editingRule) {
            const idx = rules.findIndex(r => r.id === editingRule.id);
            if (idx >= 0) {
                rules[idx] = normalized;
            } else {
                rules.push(normalized);
            }
        } else {
            rules.push(normalized);
        }

        persist();
        renderStatusAndRules();
        showToast('绑定规则已保存', 'success');

        if (settings.reasoningBindingEnabled === true) {
            syncReasoningFormattingBinding();
        }
    };

    const quickBindCurrent = (matchType) => {
        const snapshot = readReasoningRuntimeSnapshot();
        const pattern = matchType === 'model' ? snapshot.model : snapshot.preset;
        if (!pattern) {
            showToast(matchType === 'model' ? '未检测到当前模型，请手动添加规则' : '未检测到当前对话预设，请手动添加规则', 'warning');
            void openRuleEditor(null, { matchType, pattern: '', reasoningPreset: snapshot.reasoningPreset });
            return;
        }

        const existing = getRules().find(
            r => r.matchType === matchType && r.pattern.trim().toLowerCase() === pattern.toLowerCase(),
        );
        if (existing) {
            void openRuleEditor({
                ...existing,
                reasoningPreset: snapshot.reasoningPreset || existing.reasoningPreset,
            });
            return;
        }

        void openRuleEditor(null, {
            matchType,
            pattern,
            reasoningPreset: snapshot.reasoningPreset,
        });
    };

    enabledEl.checked = settings.reasoningBindingEnabled === true;
    enabledEl.addEventListener('input', () => {
        settings.reasoningBindingEnabled = Boolean(enabledEl.checked);
        persist();
        if (settings.reasoningBindingEnabled) {
            scheduleReasoningSync(120);
        }
        renderStatusAndRules();
    });

    if (toastEl instanceof HTMLInputElement) {
        toastEl.checked = settings.reasoningBindingShowToast !== false;
        toastEl.addEventListener('input', () => {
            settings.reasoningBindingShowToast = Boolean(toastEl.checked);
            persist();
        });
    }

    refreshBtn?.addEventListener('click', () => {
        renderStatusAndRules();
    });

    quickModelBtn?.addEventListener('click', () => {
        quickBindCurrent('model');
    });

    quickPresetBtn?.addEventListener('click', () => {
        quickBindCurrent('preset');
    });

    testBtn?.addEventListener('click', () => {
        const res = syncReasoningFormattingBinding({ force: true, silent: true });
        renderStatusAndRules();
        if (res.status === 'switched') {
            showToast(`已切换推理格式化 → ${res.toPreset}`, 'success');
        } else if (res.status === 'unchanged') {
            showToast(`当前已是目标方案「${res.toPreset}」，无需切换`, 'info');
        } else if (res.status === 'no-match') {
            showToast('当前模型与预设未命中任何已启用规则（保持不变）', 'info');
        } else if (res.status === 'unavailable') {
            showToast(`未在酒馆「推理内容格式化」列表中找到「${res.toPreset}」`, 'warning');
        }
    });

    addBtn?.addEventListener('click', () => {
        void openRuleEditor(null);
    });

    const state = getReasoningBindingState();
    state.refreshPanelUi = renderStatusAndRules;
    renderStatusAndRules();
}

export {
    applyReasoningBinding,
    bindReasoningBindingSettings,
    installReasoningBinding,
    syncReasoningFormattingBinding,
};
