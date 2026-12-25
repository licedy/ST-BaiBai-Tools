import assert from 'node:assert/strict';
import test from 'node:test';

import {
    assignPromptBatchToGroupInOrder,
    computeRangeSelectionIds,
    computeUninsertedPromptOptions,
    movePromptBatchToGroupIndex,
    movePromptBatchToTopLevelIndex,
    orderSelectedPromptIdsByModel,
} from '../src/preset/multiSelectCore.js';

function createSampleModel() {
    return {
        items: [
            { id: '__header__', type: 'header' },
            { id: '__separator__', type: 'separator' },
            { id: 'p1', type: 'prompt', groupId: null },
            {
                id: 'group:g1',
                type: 'group',
                groupId: 'g1',
                count: 2,
                children: [
                    { id: 'p2', type: 'prompt', groupId: 'g1' },
                    { id: 'p3', type: 'prompt', groupId: 'g1' },
                ],
            },
            { id: 'p4', type: 'prompt', groupId: null },
            {
                id: 'group:g2',
                type: 'group',
                groupId: 'g2',
                count: 2,
                children: [
                    { id: 'p5', type: 'prompt', groupId: 'g2' },
                    { id: 'p6', type: 'prompt', groupId: 'g2' },
                ],
            },
            { id: 'p7', type: 'prompt', groupId: null },
        ],
    };
}

function flattenModelOrder(model) {
    const ids = [];
    for (const item of model.items) {
        if (item.type === 'prompt') {
            ids.push(item.id);
        } else if (item.type === 'group') {
            for (const child of item.children) {
                ids.push(child.id);
            }
        }
    }
    return ids;
}

test('orderSelectedPromptIdsByModel preserves visual order across top-level and groups', () => {
    const model = createSampleModel();
    const ordered = orderSelectedPromptIdsByModel(model, new Set(['p7', 'p2', 'p5', 'p1']));
    assert.deepEqual(ordered, ['p1', 'p2', 'p5', 'p7']);
});

test('computeRangeSelectionIds handles forward, backward, and missing anchor ranges', () => {
    const visible = ['p1', 'p2', 'p3', 'p4', 'p5'];
    assert.deepEqual(computeRangeSelectionIds(visible, 'p2', 'p4'), ['p2', 'p3', 'p4']);
    assert.deepEqual(computeRangeSelectionIds(visible, 'p4', 'p2'), ['p2', 'p3', 'p4']);
    assert.deepEqual(computeRangeSelectionIds(visible, null, 'p3'), ['p3']);
    assert.deepEqual(computeRangeSelectionIds(visible, 'missing', 'p3'), ['p3']);
});

test('movePromptBatchToTopLevelIndex moves mixed group and top-level prompts together in order', () => {
    const model = createSampleModel();
    // Move p1 (top-level), p3 (in g1), and p5 (in g2) to top-level index 4 (after g2)
    const changed = movePromptBatchToTopLevelIndex(model, ['p5', 'p1', 'p3'], 5, { minIndex: 2 });
    assert.equal(changed, true);

    const g1 = model.items.find(item => item.type === 'group' && item.groupId === 'g1');
    const g2 = model.items.find(item => item.type === 'group' && item.groupId === 'g2');
    assert.deepEqual(g1.children.map(child => child.id), ['p2']);
    assert.equal(g1.count, 1);
    assert.deepEqual(g2.children.map(child => child.id), ['p6']);
    assert.equal(g2.count, 1);

    // Remaining top-level before splice: header(0), separator(1), g1(2), p4(3), g2(4), p7(5)
    // Inserted at index 5 -> before p7
    assert.deepEqual(flattenModelOrder(model), ['p2', 'p4', 'p6', 'p1', 'p3', 'p5', 'p7']);
    const topPrompts = model.items.filter(item => item.type === 'prompt');
    for (const prompt of topPrompts) {
        assert.equal(prompt.groupId, null);
    }
});

test('movePromptBatchToTopLevelIndex clamps drop index above header/separator minIndex', () => {
    const model = createSampleModel();
    const changed = movePromptBatchToTopLevelIndex(model, ['p4', 'p7'], 0, { minIndex: 2 });
    assert.equal(changed, true);
    assert.equal(model.items[0].type, 'header');
    assert.equal(model.items[1].type, 'separator');
    assert.equal(model.items[2].id, 'p4');
    assert.equal(model.items[3].id, 'p7');
});

test('movePromptBatchToGroupIndex moves multiple prompts into a target group at exact index', () => {
    const model = createSampleModel();
    // Move p1 (top-level) and p6 (from g2) into g1 at index 1 (between p2 and p3)
    const changed = movePromptBatchToGroupIndex(model, ['p6', 'p1'], 'g1', 1);
    assert.equal(changed, true);

    const g1 = model.items.find(item => item.type === 'group' && item.groupId === 'g1');
    const g2 = model.items.find(item => item.type === 'group' && item.groupId === 'g2');
    assert.deepEqual(g1.children.map(child => child.id), ['p2', 'p1', 'p6', 'p3']);
    assert.equal(g1.count, 4);
    assert.equal(g1.children.every(child => child.groupId === 'g1'), true);
    assert.deepEqual(g2.children.map(child => child.id), ['p5']);
    assert.equal(g2.count, 1);
});

test('assignPromptBatchToGroupInOrder creates new group and gathers scattered prompts at first selected position', () => {
    const result = assignPromptBatchToGroupInOrder({
        orderIds: ['p1', 'p2', 'p3', 'p4', 'p5'],
        groupState: {
            groups: [{ id: 'g1', name: '旧组', order: 0, collapsed: false, enabled: true }],
            prompts: { p2: { groupId: 'g1' } },
        },
        selectedIds: ['p5', 'p2', 'p4'],
        createGroup: { id: 'g-new', name: '新分组' },
    });

    assert.equal(result.changed, true);
    assert.equal(result.targetGroupId, 'g-new');
    // p2 was first selected at index 1 -> gather [p2, p4, p5] at index 1
    assert.deepEqual(result.nextOrderIds, ['p1', 'p2', 'p4', 'p5', 'p3']);
    assert.equal(result.nextPrompts.p2.groupId, 'g-new');
    assert.equal(result.nextPrompts.p4.groupId, 'g-new');
    assert.equal(result.nextPrompts.p5.groupId, 'g-new');
    // Emptied g1 should be pruned
    assert.deepEqual(result.nextGroups.map(group => group.id), ['g-new']);
});

test('assignPromptBatchToGroupInOrder moves selected prompts into existing group contiguously', () => {
    const result = assignPromptBatchToGroupInOrder({
        orderIds: ['p1', 'p2', 'p3', 'p4', 'p5'],
        groupState: {
            groups: [{ id: 'g1', name: '第一组', order: 0, collapsed: false, enabled: true }],
            prompts: { p1: { groupId: 'g1' }, p2: { groupId: 'g1' } },
        },
        selectedIds: ['p4', 'p5'],
        targetGroupId: 'g1',
    });

    assert.equal(result.changed, true);
    assert.deepEqual(result.nextOrderIds, ['p1', 'p2', 'p4', 'p5', 'p3']);
    assert.equal(result.nextPrompts.p4.groupId, 'g1');
    assert.equal(result.nextPrompts.p5.groupId, 'g1');
});

test('assignPromptBatchToGroupInOrder ungroups selected prompts without splitting remaining group members', () => {
    const result = assignPromptBatchToGroupInOrder({
        orderIds: ['p1', 'p2', 'p3', 'p4'],
        groupState: {
            groups: [{ id: 'g1', name: '组A', order: 0, collapsed: false, enabled: true }],
            prompts: {
                p1: { groupId: 'g1' },
                p2: { groupId: 'g1' },
                p3: { groupId: 'g1' },
            },
        },
        selectedIds: ['p2'],
        targetGroupId: null,
    });

    assert.equal(result.changed, true);
    // Remaining members of g1 (p1, p3) stay contiguous, p2 is standalone after g1
    assert.deepEqual(result.nextOrderIds, ['p1', 'p3', 'p2', 'p4']);
    assert.equal(result.nextPrompts.p2, undefined);
    assert.equal(result.nextPrompts.p1.groupId, 'g1');
    assert.equal(result.nextPrompts.p3.groupId, 'g1');
    assert.deepEqual(result.nextGroups.map(group => group.id), ['g1']);
});

test('computeUninsertedPromptOptions strictly excludes all prompts already in promptOrder, deduplicates, and sorts', () => {
    const options = computeUninsertedPromptOptions({
        prompts: [
            { identifier: 'main', name: 'Main Prompt' },
            { identifier: 'jailbreak', name: '顶部越狱①' },
            { identifier: 'extra_b', name: 'B 条目' },
            { identifier: 'extra_a', name: 'A 条目' },
            { identifier: 'extra_a', name: 'A 条目重复' },
            { identifier: 'unnamed_prompt', name: '' },
            { identifier: '   ', name: '空 ID 应忽略' },
        ],
        promptOrder: [
            { identifier: 'main', enabled: true },
            { identifier: 'jailbreak', enabled: false },
        ],
    });

    assert.deepEqual(options, [
        { identifier: 'extra_a', name: 'A 条目' },
        { identifier: 'extra_b', name: 'B 条目' },
        { identifier: 'unnamed_prompt', name: 'unnamed_prompt' },
    ]);
});

test('computeUninsertedPromptOptions returns empty array when all prompts are already inserted', () => {
    const options = computeUninsertedPromptOptions({
        prompts: [
            { identifier: 'a', name: '甲' },
            { identifier: 'b', name: '乙' },
        ],
        promptOrder: [
            { identifier: 'a', enabled: true },
            { identifier: 'b', enabled: true },
        ],
    });

    assert.deepEqual(options, []);
});
