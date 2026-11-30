'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Model, freshLibrary, snapshot } = require('../helpers/library-fixture');

test('createCategory assigns unique id and parentId', () => {
  const data = freshLibrary();
  const created = Model.createCategory(data, 'palettes', 'Work', '');
  assert.ok(created.id);
  assert.equal(created.parentId, '');
  assert.equal(created.name, 'Work');
  const child = Model.createCategory(data, 'palettes', 'Nested', created.id);
  assert.equal(child.parentId, created.id);
  assert.deepEqual(Model.pathOf(data, 'palettes', child.id), ['Work', 'Nested']);
});

test('createCategory rejects duplicate sibling names with suggestedName', () => {
  const data = freshLibrary();
  const a = Model.createCategory(data, 'palettes', 'Same', '');
  assert.throws(() => Model.createCategory(data, 'palettes', 'Same', ''), (err) => {
    assert.equal(err.code, 'CATEGORY_NAME_EXISTS');
    assert.ok(err.suggestedName);
    return true;
  });
  const suggested = Model.suggestUniqueName('Same', data.categories.palettes.filter(c => !c.parentId).map(c => c.name));
  const b = Model.createCategory(data, 'palettes', suggested, '');
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.name, b.name);
});

test('renameCategory preserves id and updates display field on items', () => {
  const data = freshLibrary();
  const cat = Model.createCategory(data, 'palettes', 'OldName', '');
  data.palettes.push({ id: 'p1', name: 'P', categoryId: cat.id, category: cat.name });
  const renamed = Model.renameCategory(data, 'palettes', cat.id, 'NewName');
  assert.equal(renamed.id, cat.id);
  assert.equal(renamed.name, 'NewName');
  assert.equal(data.palettes[0].category, 'NewName');
  assert.equal(data.palettes[0].categoryId, cat.id);
});

test('moveCategory rejects cycles into own descendant', () => {
  const data = freshLibrary();
  const root = Model.createCategory(data, 'palettes', 'Root', '');
  const child = Model.createCategory(data, 'palettes', 'Child', root.id);
  assert.throws(() => Model.moveCategory(data, 'palettes', root.id, child.id));
});

test('moveCategory re-parents and keeps item categoryId', () => {
  const data = freshLibrary();
  const a = Model.createCategory(data, 'palettes', 'A', '');
  const b = Model.createCategory(data, 'palettes', 'B', '');
  data.palettes.push({ id: 'p1', name: 'P', categoryId: a.id, category: a.name });
  Model.moveCategory(data, 'palettes', a.id, b.id);
  assert.equal(data.categories.palettes.find(c => c.id === a.id).parentId, b.id);
  assert.equal(data.palettes[0].categoryId, a.id);
});

test('deleteCategory preserve moves items to fallback', () => {
  const data = freshLibrary();
  const cat = Model.createCategory(data, 'palettes', 'Temp', '');
  data.palettes.push({ id: 'p1', name: 'P', categoryId: cat.id, category: 'Temp' });
  const before = snapshot(data);
  Model.deleteCategory(data, 'palettes', cat.id, { items: 'move', children: 'promote' });
  assert.ok(!data.categories.palettes.find(c => c.id === cat.id));
  assert.ok(data.palettes.find(p => p.id === 'p1'));
  assert.notEqual(data.palettes[0].categoryId, cat.id);
  assert.notDeepEqual(data, before);
});

test('deleteCategory cascade removes items', () => {
  const data = freshLibrary();
  const cat = Model.createCategory(data, 'palettes', 'Temp', '');
  data.palettes.push({ id: 'p1', name: 'P', categoryId: cat.id, category: 'Temp' });
  Model.deleteCategory(data, 'palettes', cat.id, { items: 'delete', children: 'cascade' });
  assert.ok(!data.palettes.find(p => p.id === 'p1'));
});

test('swapCategoryOrder only same parent', () => {
  const data = freshLibrary();
  const a = Model.createCategory(data, 'palettes', 'A', '');
  const b = Model.createCategory(data, 'palettes', 'B', '');
  const a1 = Model.createCategory(data, 'palettes', 'A1', a.id);
  const a2 = Model.createCategory(data, 'palettes', 'A2', a.id);
  const n1 = data.categories.palettes.find(c => c.id === a1.id);
  const n2 = data.categories.palettes.find(c => c.id === a2.id);
  n1.order = 10; n2.order = 20;
  Model.swapCategoryOrder(data, 'palettes', a1.id, a2.id);
  assert.equal(n1.order, 20);
  assert.equal(n2.order, 10);
  assert.throws(() => Model.swapCategoryOrder(data, 'palettes', a1.id, b.id));
});

test('validateLibraryV4 rejects non-object', () => {
  assert.equal(Model.validateLibraryV4(null).valid, false);
  assert.equal(Model.validateLibraryV4([]).valid, false);
});

test('migration round-trip keeps schemaVersion 4 and valid', () => {
  const data = freshLibrary({
    categories: {
      palettes: [{ id: 'c1', name: 'C1', parentId: '', order: 0 }],
      backgrounds: [],
      blockStyles: []
    },
    palettes: [{ id: 'p1', name: 'P', categoryId: 'c1', category: 'C1' }]
  });
  const again = Model.migrateLibraryToV4(JSON.parse(JSON.stringify(data)), require('../helpers/library-fixture').defaults);
  assert.equal(again.data.schemaVersion, 4);
  assert.equal(Model.validateLibraryV4(again.data).valid, true);
  assert.equal(again.data.palettes[0].categoryId, 'c1');
});

test('renameCategory allows previously protected (default) categories', () => {
  const data = freshLibrary();
  const protectedId = data.categories.palettes.find(c => c.protected)?.id;
  assert.ok(protectedId);
  const renamed = Model.renameCategory(data, 'palettes', protectedId, 'Renamed defaults');
  assert.equal(renamed.name, 'Renamed defaults');
});

test('moveCategory allows previously protected (default) categories', () => {
  const data = freshLibrary();
  const protectedId = data.categories.palettes.find(c => c.protected)?.id;
  const other = Model.createCategory(data, 'palettes', 'Dest', '');
  const moved = Model.moveCategory(data, 'palettes', protectedId, other.id);
  assert.equal(moved.parentId, other.id);
});
