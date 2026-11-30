'use strict';
// Save-protection regression tests (TZ 7.1-7.3, 10.7).
// Root cause of the false "Обнаружены внешние изменения библиотеки" conflict:
// the commit path normalized with ensureLibraryShape() only while the fresh-read
// check also ran migrateLibraryToV4(); the two produced different JSON for
// identical logical data (missing createdAt/updatedAt stamps, stale protected
// flags, order coercion). Comparisons are now canonical (key-order insensitive)
// and both sides share one normalization pipeline.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Model, defaults } = require('../helpers/library-fixture');

const mainSource = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');
const modelSource = fs.readFileSync(path.join(__dirname, '..', '..', 'library-model.js'), 'utf8');

function extractEqualPair() {
  const start = mainSource.indexOf('function stableStringify(value) {');
  assert.notEqual(start, -1);
  const end = mainSource.indexOf('\nfunction ', start + 10);
  const stable = mainSource.slice(start, end);
  const start2 = mainSource.indexOf('function libraryStatesEqual(a, b) {');
  assert.notEqual(start2, -1);
  const end2 = mainSource.indexOf('\nfunction ', start2 + 10);
  const equal = mainSource.slice(start2, end2);
  return new Function(stable + '\n' + equal + '\nreturn { stableStringify, libraryStatesEqual };')();
}

const { stableStringify, libraryStatesEqual } = extractEqualPair();

test('stableStringify: object key order does not affect equality', () => {
  const a = { b: 1, a: { d: 2, c: 3 } };
  const b = { a: { c: 3, d: 2 }, b: 1 };
  assert.notEqual(JSON.stringify(a), JSON.stringify(b));
  assert.equal(stableStringify(a), stableStringify(b));
  assert.equal(libraryStatesEqual(a, b), true);
});

test('stableStringify: array order IS significant', () => {
  const a = { palettes: [{ id: 'x' }, { id: 'y' }] };
  const b = { palettes: [{ id: 'y' }, { id: 'x' }] };
  assert.equal(libraryStatesEqual(a, b), false);
});

test('stableStringify: real value differences are still detected', () => {
  const a = { palettes: [{ id: 'x', name: 'A' }], categories: { palettes: [{ id: 'c1', name: 'C' }] } };
  const b = { palettes: [{ id: 'x', name: 'B' }], categories: { palettes: [{ id: 'c1', name: 'C' }] } };
  assert.equal(libraryStatesEqual(a, b), false);
  assert.equal(libraryStatesEqual(null, {}), false);
  assert.equal(libraryStatesEqual(undefined, null), true);
});

test('stableStringify: nested structures and unicode survive round-trip', () => {
  const value = { z: 1, а: 'Я', list: [1, 'x', { k: [true, null] }] };
  assert.equal(JSON.parse(stableStringify(value)).а, 'Я');
  assert.deepEqual(JSON.parse(stableStringify(value)), JSON.parse(JSON.stringify(value)));
});

test('documentation: migration stamps missing category timestamps (the old asymmetry source)', () => {
  // This test documents WHY ensure-only vs migrate+ensure comparisons diverged.
  const data = {
    schemaVersion: 4,
    categories: { palettes: [{ id: 'c1', name: 'C', parentId: '', order: 0 }], backgrounds: [], blockStyles: [] },
    palettes: [], backgrounds: [], blockStyles: [], favoriteItems: [], favorites: [], recent: []
  };
  const migrated = Model.migrateLibraryToV4(JSON.parse(JSON.stringify(data)), defaults).data;
  const node = migrated.categories.palettes.find(item => item.id === 'c1');
  assert.equal(typeof node.createdAt, 'string');
  assert.equal(typeof node.updatedAt, 'string');
});

test('commit path and fresh-read path share one normalization pipeline', () => {
  // Fresh-read checks (mutateLibrary, _enqueueLibraryCommit, refresh, external).
  assert.match(mainSource, /const latest = normalizeLibraryState\(latestRaw\);/);
  assert.match(mainSource, /const canonical = ensureLibraryShape\(migrated\.data\);/);
  assert.match(mainSource, /const expected = normalizeLibraryState\(clone\(expectedInput\)\);/);
  assert.match(mainSource, /const expected = normalizeLibraryState\(this\.userData\);/);
  // Both post-save readbacks use the shared pipeline, so the recorded baseline
  // is comparable to the next fresh read.
  assert.equal((mainSource.match(/const persisted = normalizeLibraryState\(persistedRaw\);/g) || []).length, 2);
  // Rollback baselines are normalized from the disk readback, not from raw memory.
  assert.equal((mainSource.match(/this\._libraryBaselineData = normalizeLibraryState\(restoredRaw\);/g) || []).length, 2);
});

test('all snapshot comparisons are canonical, old stringify comparisons are gone', () => {
  assert.equal((mainSource.match(/libraryStatesEqual\(/g) || []).length >= 8, true);
  assert.doesNotMatch(mainSource, /JSON\.stringify\(latest\) !== JSON\.stringify/);
  assert.doesNotMatch(mainSource, /JSON\.stringify\(canonical\) !== JSON\.stringify/);
  assert.doesNotMatch(mainSource, /JSON\.stringify\(next\) !== JSON\.stringify/);
  assert.doesNotMatch(mainSource, /JSON\.stringify\(next\) === JSON\.stringify/);
  assert.doesNotMatch(mainSource, /JSON\.stringify\(persisted\) !== JSON\.stringify\(expected\)/);
  assert.doesNotMatch(mainSource, /JSON\.stringify\(raw\) !== JSON\.stringify\(prepared\)/);
});

test('external-change protection is NOT disabled (TZ 7.2)', () => {
  assert.match(mainSource, /if \(options\.checkFresh !== false\) \{/);
  assert.match(mainSource, /async onExternalSettingsChange\(\) \{/);
  assert.match(mainSource, /if \(this\._libraryMutationQueue\) await this\._libraryMutationQueue;/);
  assert.match(mainSource, /Обнаружены внешние изменения библиотеки/);
  assert.match(mainSource, /_libraryWriteBlocked/);
  assert.match(mainSource, /preserveLibraryConflictSnapshot\(/);
  // Every fresh read still happens before the write (read-modify-write kept).
  assert.equal((mainSource.match(/await this\.loadData\(\);/g) || []).length >= 5, true);
});

test('write path is serialized: every commit still goes through the queue', () => {
  assert.match(mainSource, /async _enqueueLibraryCommit\(label, expectedInput, rollbackInput\) \{/);
  assert.equal((mainSource.match(/this\._libraryMutationQueue = task\.catch\(\(\) => \{\}\);/g) || []).length, 2);
});
