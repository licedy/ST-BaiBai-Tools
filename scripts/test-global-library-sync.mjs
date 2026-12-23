import assert from 'node:assert/strict';
import test from 'node:test';
import {
    countLibraryEntries,
    mergePresetUpgradeBaselinesMaps,
    pickBestGlobalLibrarySnapshot,
} from '../src/preset/globalLibrarySyncCore.js';
import { compactBaselineSnapshot } from '../src/preset/upgradeMigrateCore.js';

const samplePcLibrary = {
    version: 1,
    items: [
        { id: 'item-1', name: '文风加强', content: 'abc' },
        { id: 'item-2', name: '破限补充', content: 'def' },
    ],
    groups: [{ id: 'grp-1', name: '常用' }],
    updatedAt: 1700000001000,
};

test('PC upgrade: IndexedDB has data while settings.json is empty -> backfills settings.json', () => {
    const result = pickBestGlobalLibrarySnapshot({
        settingsData: null,
        indexedDbData: samplePcLibrary,
        localStorageData: null,
    });

    assert.equal(result.exists, true);
    assert.equal(result.source, 'indexedDb');
    assert.deepEqual(countLibraryEntries(result.value), { itemCount: 2, groupCount: 1, hasContent: true });
    assert.equal(result.needsSettingsBackfill, true);
    assert.equal(result.needsIndexedDbBackfill, false);
});

test('Phone sync: settings.json synced from PC while phone IndexedDB is empty -> loads & backfills IndexedDB', () => {
    const result = pickBestGlobalLibrarySnapshot({
        settingsData: samplePcLibrary,
        indexedDbData: null,
        localStorageData: null,
    });

    assert.equal(result.exists, true);
    assert.equal(result.source, 'settings');
    assert.deepEqual(countLibraryEntries(result.value), { itemCount: 2, groupCount: 1, hasContent: true });
    assert.equal(result.needsSettingsBackfill, false);
    assert.equal(result.needsIndexedDbBackfill, true);
});

test('Phone has stale empty IndexedDB (no explicitClear) while settings.json has synced items -> prefers synced settings.json', () => {
    const result = pickBestGlobalLibrarySnapshot({
        settingsData: samplePcLibrary,
        indexedDbData: { version: 1, items: [], groups: [] },
        localStorageData: null,
    });

    assert.equal(result.exists, true);
    assert.equal(result.source, 'settings');
    assert.deepEqual(countLibraryEntries(result.value), { itemCount: 2, groupCount: 1, hasContent: true });
    assert.equal(result.needsIndexedDbBackfill, true);
});

test('Newer timestamp wins between PC settings.json and IndexedDB when both have entries', () => {
    const newerSettings = {
        ...samplePcLibrary,
        items: [...samplePcLibrary.items, { id: 'item-3', name: '新增条目', content: 'ghi' }],
        updatedAt: 1700000099000,
    };

    const result = pickBestGlobalLibrarySnapshot({
        settingsData: newerSettings,
        indexedDbData: samplePcLibrary,
        localStorageData: null,
    });

    assert.equal(result.exists, true);
    assert.equal(result.source, 'settings');
    assert.equal(result.value.items.length, 3);
    assert.equal(result.needsSettingsBackfill, false);
    assert.equal(result.needsIndexedDbBackfill, true);
});

test('Explicit clear with newer timestamp is respected across devices', () => {
    const explicitCleared = {
        version: 1,
        items: [],
        groups: [],
        updatedAt: 1700000200000,
        explicitClear: true,
    };

    const result = pickBestGlobalLibrarySnapshot({
        settingsData: explicitCleared,
        indexedDbData: samplePcLibrary,
        localStorageData: null,
    });

    assert.equal(result.exists, true);
    assert.equal(result.source, 'settings');
    assert.equal(result.value.items.length, 0);
    assert.equal(result.needsIndexedDbBackfill, true);
});

test('Legacy localStorage fallback is picked and backfilled to both settings.json and IndexedDB', () => {
    const result = pickBestGlobalLibrarySnapshot({
        settingsData: null,
        indexedDbData: null,
        localStorageData: samplePcLibrary,
    });

    assert.equal(result.exists, true);
    assert.equal(result.source, 'localStorage');
    assert.equal(result.needsSettingsBackfill, true);
    assert.equal(result.needsIndexedDbBackfill, true);
});

test('All stores empty -> returns exists=false cleanly', () => {
    const result = pickBestGlobalLibrarySnapshot({
        settingsData: null,
        indexedDbData: null,
        localStorageData: null,
    });

    assert.equal(result.exists, false);
    assert.equal(result.source, null);
    assert.equal(result.value, null);
});

test('mergePresetUpgradeBaselinesMaps compacts legacy full-text PC IndexedDB baselines and merges per preset across devices', () => {
    const legacyFullTextPcBaseline = {
        version: 1,
        presetName: 'Raindrop_1209',
        capturedAt: 1700000010000,
        entries: [
            { identifier: 'main', name: 'Main Prompt', enabled: true, content: 'A'.repeat(4000), role: 'system' },
        ],
    };
    const syncedPhoneBaseline = {
        version: 2,
        compact: true,
        presetName: 'Starlight_v2',
        capturedAt: 1700000020000,
        entries: [
            { identifier: 'main', name: 'Main Prompt', enabled: true, contentHash: '10:abc:def' },
        ],
    };

    const merged = mergePresetUpgradeBaselinesMaps({
        settingsMap: { Starlight_v2: syncedPhoneBaseline },
        indexedDbMap: { Raindrop_1209: legacyFullTextPcBaseline },
        compactFn: compactBaselineSnapshot,
    });

    assert.equal(merged.exists, true);
    assert.equal(merged.presetCount, 2);
    assert.equal(merged.mergedMap.Raindrop_1209.compact, true);
    assert.equal(merged.mergedMap.Raindrop_1209.entries[0].content, undefined);
    assert.ok(merged.mergedMap.Raindrop_1209.entries[0].contentHash.startsWith('4000:'));
    assert.equal(merged.mergedMap.Starlight_v2.compact, true);
    assert.equal(merged.needsSettingsBackfill, true);
    assert.equal(merged.needsIndexedDbBackfill, true);
});
