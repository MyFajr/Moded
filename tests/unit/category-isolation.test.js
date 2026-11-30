'use strict';
// Behavioral isolation tests: palettes and backgrounds are two independent
// category systems with two independent item arrays (TZ 2.2, 3.1, 5.2, 10.3).
// Identical display names AND identical string ids across kinds must never let
// one kind's operations touch the other kind's data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Model, freshLibrary, snapshot, defaults } = require('../helpers/library-fixture');

const mainSource = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');
const modelSource = fs.readFileSync(path.join(__dirname, '..', '..', 'library-model.js'), 'utf8');

// Library where a background category and a palette category share the same
// name and the same string id, and a background and a palette share item id.
function buildIsolatedLibrary() {
  const data = freshLibrary();
  const bgCat = Model.createCategory(data, 'backgrounds', 'Учёба', '');
  const bgChild = Model.createCategory(data, 'backgrounds', 'Грамматика', bgCat.id);
  const palCat = Model.createCategory(data, 'palettes', 'Учёба', '');
  // Force a cross-kind id collision (schema guarantees uniqueness only inside one kind).
  data.categories.palettes.find(node => node.id === palCat.id).id = bgCat.id;
  data.backgrounds.push(
    { id: 'shared-1', name: 'Same', label: 'Same', categoryId: bgCat.id, group: 'Учёба', category: 'Учёба', light: '#ffffff', dark: '#111111' },
    { id: 'shared-2', name: 'Child', label: 'Child', categoryId: bgChild.id, group: 'Грамматика', category: 'Грамматика', light: '#eeeeee', dark: '#222222' }
  );
  data.palettes.push(
    { id: 'shared-1', name: 'Same', categoryId: bgCat.id, category: 'Учёба', roles: { accent: '#000000' } },
    { id: 'pal-2', name: 'Other', categoryId: 'mine-p', category: 'Мои палитры', roles: { accent: '#111111' } }
  );
  data.favoriteItems = [
    { kind: 'palette', id: 'shared-1' },
    { kind: 'background', id: 'shared-1' },
    { kind: 'palette', id: 'pal-2' }
  ];
  assert.equal(Model.validateLibraryV4(data).valid, true);
  // Snapshots for comparisons are taken from the canonical (migrated) state so
  // that migration-added createdAt/updatedAt stamps do not mask real changes.
  const canonical = Model.migrateLibraryToV4(snapshot(data), defaults).data;
  assert.equal(Model.validateLibraryV4(canonical).valid, true);
  return { data: canonical, bgCat, bgChild, palCatId: bgCat.id };
}

function paletteSide(data) {
  return {
    categories: snapshot(data.categories.palettes),
    items: snapshot(data.palettes),
    favorites: snapshot((data.favoriteItems || []).filter(ref => ref.kind === 'palette'))
  };
}

function backgroundSide(data) {
  return {
    categories: snapshot(data.categories.backgrounds),
    items: snapshot(data.backgrounds),
    favorites: snapshot((data.favoriteItems || []).filter(ref => ref.kind === 'background'))
  };
}

test('P0: deleting a BACKGROUND category (preserve) leaves palettes untouched', () => {
  const { data, bgCat } = buildIsolatedLibrary();
  const palettesBefore = paletteSide(data);
  const outcome = Model.deleteCategory(data, 'backgrounds', bgCat.id, { items: 'move', children: 'promote' });
  assert.equal(outcome.deletedItems, 0);
  assert.equal(outcome.movedItems >= 1, true);
  assert.deepEqual(paletteSide(data), palettesBefore);
  assert.equal(Model.validateLibraryV4(data).valid, true);
});

test('P0: deleting a BACKGROUND category (cascade+delete) leaves palettes untouched', () => {
  const { data, bgCat, bgChild } = buildIsolatedLibrary();
  const palettesBefore = paletteSide(data);
  const outcome = Model.deleteCategory(data, 'backgrounds', bgCat.id, { items: 'delete', children: 'cascade' });
  // Background subtree removed exactly once (no double counting).
  assert.equal(outcome.removedCategoryIds.length, 2);
  assert.deepEqual(outcome.removedCategoryIds.sort(), [bgCat.id, bgChild.id].sort());
  assert.equal(outcome.deletedItems, 2);
  assert.equal(data.backgrounds.length, 0);
  assert.deepEqual(paletteSide(data), palettesBefore);
  assert.equal(Model.validateLibraryV4(data).valid, true);
});

test('P0: deleting a PALETTE category leaves backgrounds untouched (reverse test)', () => {
  const { data, palCatId } = buildIsolatedLibrary();
  const backgroundsBefore = backgroundSide(data);
  const outcome = Model.deleteCategory(data, 'palettes', palCatId, { items: 'delete', children: 'cascade' });
  assert.equal(outcome.deletedItems, 1);
  assert.deepEqual(backgroundSide(data), backgroundsBefore);
  assert.equal(Model.validateLibraryV4(data).valid, true);
});

test('P0: typed favorites survive cross-kind id collision on item delete', () => {
  const { data, bgCat } = buildIsolatedLibrary();
  // Remove the background item with the shared id, cascade on its category.
  Model.deleteCategory(data, 'backgrounds', bgCat.id, { items: 'delete', children: 'cascade' });
  assert.equal(data.backgrounds.some(bg => bg.id === 'shared-1'), false);
  // The palette favorite with the SAME id must survive (typed refs, TZ 10.4).
  assert.deepEqual(data.favoriteItems.filter(ref => ref.kind === 'palette'), [
    { kind: 'palette', id: 'shared-1' },
    { kind: 'palette', id: 'pal-2' }
  ]);
});

test('P0: rename/move of a background category never touches palette display fields', () => {
  const { data, bgCat, bgChild } = buildIsolatedLibrary();
  const palettesBefore = paletteSide(data);
  Model.renameCategory(data, 'backgrounds', bgCat.id, 'Учёба renamed');
  Model.moveCategory(data, 'backgrounds', bgChild.id, '');
  assert.deepEqual(paletteSide(data), palettesBefore);
  assert.equal(data.backgrounds.find(bg => bg.id === 'shared-1').group, 'Учёба renamed');
  assert.equal(data.backgrounds.find(bg => bg.id === 'shared-2').group, 'Грамматика');
});

test('migration keeps cross-kind identical ids separate', () => {
  const { data } = buildIsolatedLibrary();
  const palettesBefore = paletteSide(data);
  const backgroundsBefore = backgroundSide(data);
  const migrated = Model.migrateLibraryToV4(snapshot(data), require('../helpers/library-fixture').defaults);
  assert.equal(migrated.report.issues.length, 0);
  assert.deepEqual(paletteSide(migrated.data), palettesBefore);
  assert.deepEqual(backgroundSide(migrated.data), backgroundsBefore);
});

test('deleting a default category does not resurrect it with the same id', () => {
  const data = freshLibrary();
  const mine = data.categories.palettes.find(node => node.id === 'mine-p');
  assert.ok(mine);
  data.palettes.push({ id: 'p1', name: 'P', categoryId: 'mine-p', category: 'Мои палитры' });
  const outcome = Model.deleteCategory(data, 'palettes', 'mine-p', { items: 'move', children: 'promote' });
  assert.equal(outcome.fallbackCategoryId !== 'mine-p', true);
  // The UI mutator records the tombstone (esdsRecordDeletedDefaults) before save;
  // emulate that contract here, then verify the restart path (migration).
  if (!data.deletedDefaults || typeof data.deletedDefaults !== 'object') data.deletedDefaults = { palettes: [], backgrounds: [], blockStyles: [] };
  if (!Array.isArray(data.deletedDefaults.palettes)) data.deletedDefaults.palettes = [];
  data.deletedDefaults.palettes.push('mine-p');
  const second = Model.migrateLibraryToV4(snapshot(data), defaults);
  assert.equal(second.data.categories.palettes.some(node => node.id === 'mine-p'), false);
  assert.equal(second.data.palettes.some(item => item.id === 'p1'), true);
});

test('UI: active library category state is reset only on kind+id match', () => {
  const at = mainSource.indexOf('async deleteCategoryById(categoryKind, categoryId, options = {}) {');
  assert.notEqual(at, -1);
  const section = mainSource.slice(at, at + 2600);
  assert.match(section, /activeLibraryCategoryKind === categoryKind && removed\.has\(this\.libraryCategoryId\)/);
  // paletteCategoryId/backgroundCategoryId checks remain kind-guarded
  assert.match(section, /categoryKind === 'palettes' && removed\.has\(this\.paletteCategoryId\)/);
  assert.match(section, /categoryKind === 'backgrounds' && removed\.has\(this\.backgroundCategoryId\)/);
});

test('model: deleteCategory filters typed favorites by kind and id', () => {
  assert.match(modelSource, /data\.favoriteItems = \(data\.favoriteItems \|\| \[\]\)\.filter\(ref => !\(ref && ref\.kind === \(kind === 'palettes' \? 'palette' : kind === 'backgrounds' \? 'background' : 'blockStyle'\) && removedIds\.has\(ref\.id\)\)\)/);
});

test('UI: bulk background delete filters typed favorites by kind', () => {
  const at = mainSource.indexOf("'background.bulk.delete'");
  assert.notEqual(at, -1);
  const section = mainSource.slice(at, at + 1600);
  assert.match(section, /ref\.kind === 'background' && removed\.has\(ref\.id\)/);
});
