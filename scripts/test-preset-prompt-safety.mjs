import assert from 'node:assert/strict';
import test from 'node:test';
import {
    NATIVE_BUILT_IN_SYSTEM_PROMPT_IDS,
    isPresetPromptDeletable,
    isProtectedNativeSystemPrompt,
    sanitizeCopiedPresetPrompt,
} from '../src/preset/promptSafetyCore.js';

test('true native built-in SillyTavern system prompts and non-UUID extension markers remain strictly protected', () => {
    for (const id of NATIVE_BUILT_IN_SYSTEM_PROMPT_IDS) {
        const nativePrompt = {
            identifier: id,
            name: id,
            system_prompt: true,
            marker: ['chatHistory', 'worldInfoBefore', 'worldInfoAfter'].includes(id),
        };
        assert.equal(isProtectedNativeSystemPrompt(nativePrompt), true, `${id} must stay protected`);
        assert.equal(isPresetPromptDeletable(nativePrompt, false), false, `${id} must not be deletable`);
    }

    const extensionMarker = {
        identifier: 'extension_custom_memory_slot',
        name: '扩展记忆插槽',
        system_prompt: true,
        marker: true,
    };
    assert.equal(isProtectedNativeSystemPrompt(extensionMarker), true);
    assert.equal(isPresetPromptDeletable(extensionMarker, false), false);
});

test('accidentally copied system_prompt or marker entries with UUID identifiers are unlocked for permanent deletion', () => {
    const copiedMain = {
        identifier: '550e8400-e29b-41d4-a716-446655440000',
        name: '主提示词 副本',
        system_prompt: true,
        marker: false,
        content: '被复制出来的主提示词',
    };
    assert.equal(isProtectedNativeSystemPrompt(copiedMain), false);
    assert.equal(isPresetPromptDeletable(copiedMain, false), true);

    const copiedMarker = {
        identifier: 'a91f7b2c-3d4e-4f5a-8b6c-7d8e9f0a1b2c',
        name: '世界书(前) 副本',
        system_prompt: true,
        marker: true,
        content: '',
    };
    assert.equal(isProtectedNativeSystemPrompt(copiedMarker), false);
    assert.equal(isPresetPromptDeletable(copiedMarker, false), true);

    const thirdPartyFakeSystemPrompt = {
        identifier: 'custom_jailbreak_clone_2',
        name: '第三方预设假系统条目',
        system_prompt: true,
        marker: false,
        content: '普通内容',
    };
    assert.equal(isProtectedNativeSystemPrompt(thirdPartyFakeSystemPrompt), false);
    assert.equal(isPresetPromptDeletable(thirdPartyFakeSystemPrompt, false), true);
});

test('sanitizeCopiedPresetPrompt strips system_prompt and marker flags while preserving content and role', () => {
    const sourceSystemPrompt = {
        identifier: 'main',
        name: '主提示词',
        role: 'system',
        content: '核心规则文本',
        system_prompt: true,
        marker: false,
        injection_position: 0,
        injection_depth: 4,
        forbid_overrides: false,
    };

    const copied = sanitizeCopiedPresetPrompt(sourceSystemPrompt, {
        copyId: '11111111-2222-4333-8444-555555555555',
        copyName: '主提示词 副本',
    });

    assert.equal(copied.identifier, '11111111-2222-4333-8444-555555555555');
    assert.equal(copied.name, '主提示词 副本');
    assert.equal(copied.content, '核心规则文本');
    assert.equal(copied.role, 'system');
    assert.equal(copied.system_prompt, false);
    assert.equal(copied.marker, false);
    // 不修改原对象
    assert.equal(sourceSystemPrompt.system_prompt, true);
    assert.equal(sourceSystemPrompt.identifier, 'main');

    const sourceMarker = {
        identifier: 'chatHistory',
        name: 'Chat History',
        role: 'system',
        system_prompt: true,
        marker: true,
    };
    const copiedMarker = sanitizeCopiedPresetPrompt(sourceMarker, {
        copyId: '22222222-3333-4444-8555-666666666666',
        copyName: 'Chat History 副本',
    });
    assert.equal(copiedMarker.system_prompt, false);
    assert.equal(copiedMarker.marker, false);
    assert.equal(isPresetPromptDeletable(copiedMarker, true), true);
});
