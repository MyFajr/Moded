'use strict';
// Regression tests for the P0 "категория защищена" defect family (TZ v4).
// v4 semantics: NO visible category is undeletable. Built-in defaults the user
// deletes must not be resurrected by ensureLibraryShape / migrateLibraryToV4
// (tombstones in data.deletedDefaults).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');
const modelSource = fs.readFileSync(path.join(__dirname, '..', '..', 'library-model.js'), 'utf8');
const Model = require('../../library-model');

test('model: no blocking protection guards remain in library-model.js', () => {
  assert.doesNotMatch(modelSource, /защищена|защищены|защищён/);
});

test('model: built-in default category can be deleted, its items move to fallback', () => {
  const data = {
    schemaVersion: 4,
    deletedDefaults: { palettes: [], backgrounds: [], blockStyles: [] },
    categories: { palettes: [{ id: 'mine', name: 'Мои палитры', protected: true, parentId: '', order: 99 }], backgrounds: [], blockStyles: [] },
    palettes: [{ id: 'p1', name: 'A', categoryId: 'mine', category: 'Мои палитры' }],
    backgrounds: [], blockStyles: [], favoriteItems: [], favorites: [], recent: []
  };
  const outcome = Model.deleteCategory(data, 'palettes', 'mine', { items: 'move', children: 'promote' });
  // The deleted category is gone and its ID is never reused (TZ v4: no resurrection).
  assert.equal(data.categories.palettes.some(node => node.id === 'mine'), false);
  // The last remaining destination is a fresh technical fallback, not a resurrected copy.
  assert.equal(data.categories.palettes.length, 1);
  assert.notEqual(data.categories.palettes[0].id, 'mine');
  assert.equal(data.palettes.length, 1, 'items must survive');
  assert.equal(data.palettes[0].categoryId, data.categories.palettes[0].id);
  assert.equal(outcome.removedCategoryIds.includes('mine'), true);
  assert.equal(outcome.movedItems, 1);
  assert.equal(Model.validateLibraryV4(data).valid, true);
});

test('model: user category with stale protected flag is deletable', () => {
  const data = {
    schemaVersion: 4,
    categories: { palettes: [{ id: 'user-old', name: 'Старая', protected: true, parentId: '', order: 0 }], backgrounds: [], blockStyles: [] },
    palettes: [], backgrounds: [], blockStyles: [], favoriteItems: [], favorites: [], recent: []
  };
  Model.deleteCategory(data, 'palettes', 'user-old', { items: 'delete', children: 'cascade' });
  assert.equal(data.categories.palettes.length, 0);
});

test('migration honors deletedDefaults tombstones: deleted defaults are not resurrected', () => {
  const defaults = {
    palettes: [
      { id: 'pastel', name: 'Пастельные', protected: true, order: 1 },
      { id: 'mine', name: 'Мои палитры', protected: true, order: 99 }
    ],
    backgrounds: [], blockStyles: []
  };
  const data = {
    schemaVersion: 4,
    deletedDefaults: { palettes: ['pastel', 'mine'], backgrounds: [], blockStyles: [] },
    categories: { palettes: [], backgrounds: [], blockStyles: [] },
    palettes: [], backgrounds: [], blockStyles: [], favoriteItems: [], favorites: [], recent: []
  };
  const result = Model.migrateLibraryToV4(JSON.parse(JSON.stringify(data)), defaults);
  assert.equal(result.data.categories.palettes.some(node => node.id === 'pastel'), false);
  assert.equal(result.data.categories.palettes.some(node => node.id === 'mine'), false);
  // Non-tombstoned defaults are still re-added.
  const clean = { schemaVersion: 4, categories: { palettes: [], backgrounds: [], blockStyles: [] }, palettes: [], backgrounds: [], blockStyles: [], favoriteItems: [], favorites: [], recent: [] };
  const second = Model.migrateLibraryToV4(clean, defaults);
  assert.ok(second.data.categories.palettes.some(node => node.id === 'pastel'));
});

test('migration preserves the tombstone key for the next reload', () => {
  const defaults = { palettes: [{ id: 'pastel', name: 'Пастельные', protected: true, order: 1 }], backgrounds: [], blockStyles: [] };
  const data = { schemaVersion: 4, deletedDefaults: { palettes: ['pastel'], backgrounds: [], blockStyles: [] }, categories: { palettes: [], backgrounds: [], blockStyles: [] }, palettes: [], backgrounds: [], blockStyles: [], favoriteItems: [], favorites: [], recent: [] };
  const result = Model.migrateLibraryToV4(JSON.parse(JSON.stringify(data)), defaults);
  assert.deepEqual(result.data.deletedDefaults, { palettes: ['pastel'], backgrounds: [], blockStyles: [] });
});

test('ensureLibraryShape skips tombstoned defaults', () => {
  const start = source.indexOf('const deletedDefaultIds = new Set(');
  assert.notEqual(start, -1);
  const section = source.slice(start, start + 500);
  assert.match(section, /deletedDefaults/);
  assert.match(section, /if \(deletedDefaultIds\.has\(String\(defaultCategory\.id\)\)\) return;/);
});

test('UI no longer disables delete/rename/move for any visible category', () => {
  assert.doesNotMatch(source, /del\.disabled = cat\.protected === true/);
  assert.doesNotMatch(source, /rename\.disabled = cat\.protected === true/);
  assert.doesNotMatch(source, /move\.disabled = cat\.protected === true/);
  assert.doesNotMatch(source, /Стандартная категория защищена/);
});

test('UI records tombstones for deleted defaults in single and bulk delete', () => {
  assert.match(source, /esdsRecordDeletedDefaults\(data, categoryKind, outcome\?\.removedCategoryIds \|\| \[\]\)/);
  assert.match(source, /esdsRecordDeletedDefaults\(data, this\.kind, outcome\.removedCategoryIds\)/);
});
