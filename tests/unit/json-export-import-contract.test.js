'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Model, freshLibrary, snapshot, defaults } = require('../helpers/library-fixture');

test('JSON export/import of palette items preserves ids and categoryId', () => {
  const data = freshLibrary();
  const cat = Model.createCategory(data, 'palettes', 'ExportCat', '');
  data.palettes.push({
    id: 'exp-1',
    name: 'Exported',
    categoryId: cat.id,
    category: cat.name,
    roles: { en: '#112233' }
  });
  const payload = {
    schemaVersion: 4,
    palettes: snapshot(data.palettes),
    categories: { palettes: snapshot(data.categories.palettes) }
  };
  const json = JSON.stringify(payload);
  const parsed = JSON.parse(json);
  const restored = Model.migrateLibraryToV4({
    schemaVersion: 4,
    categories: {
      palettes: parsed.categories.palettes,
      backgrounds: [],
      blockStyles: []
    },
    palettes: parsed.palettes,
    backgrounds: [],
    blockStyles: []
  }, defaults).data;
  const item = restored.palettes.find(p => p.id === 'exp-1');
  assert.ok(item);
  assert.equal(item.categoryId, cat.id);
  assert.equal(item.roles.en, '#112233');
});

test('duplicate palette id on import is detectable before merge', () => {
  const data = freshLibrary();
  data.palettes.push({ id: 'dup', name: 'A', categoryId: 'mine-p', category: 'Мои палитры' });
  const incoming = { id: 'dup', name: 'B', categoryId: 'mine-p', category: 'Мои палитры' };
  const exists = data.palettes.some(p => p.id === incoming.id);
  assert.equal(exists, true);
  // skip vs replace policy: skip keeps original
  if (exists) {
    assert.equal(data.palettes.find(p => p.id === 'dup').name, 'A');
  }
});

test('theme pack shape: palette + background pair stays linked by id after clone', () => {
  const pack = {
    palette: { id: 'tp-p', name: 'PackP', categoryId: 'mine-p', category: 'Мои палитры' },
    background: { id: 'tp-b', name: 'PackB', categoryId: 'mine-b', group: 'Мои фоны' }
  };
  const cloned = JSON.parse(JSON.stringify(pack));
  assert.equal(cloned.palette.id, 'tp-p');
  assert.equal(cloned.background.id, 'tp-b');
});
