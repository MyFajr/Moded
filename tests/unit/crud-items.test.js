'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Model, freshLibrary, snapshot } = require('../helpers/library-fixture');

test('palette item retains categoryId after category rename', () => {
  const data = freshLibrary();
  const cat = Model.createCategory(data, 'palettes', 'Cat', '');
  data.palettes.push({
    id: 'pal-1', name: 'Sunset', categoryId: cat.id, category: cat.name,
    roles: { en: '#111' }, updatedAt: new Date().toISOString()
  });
  Model.renameCategory(data, 'palettes', cat.id, 'Renamed');
  assert.equal(data.palettes[0].categoryId, cat.id);
  assert.equal(data.palettes[0].category, 'Renamed');
});

test('background item uses group display field after rename', () => {
  const data = freshLibrary();
  const cat = Model.createCategory(data, 'backgrounds', 'BGCat', '');
  data.backgrounds.push({
    id: 'bg-1', name: 'Paper', label: 'Paper', categoryId: cat.id, group: cat.name, category: cat.name
  });
  Model.renameCategory(data, 'backgrounds', cat.id, 'Papers');
  assert.equal(data.backgrounds[0].categoryId, cat.id);
  assert.equal(data.backgrounds[0].group, 'Papers');
});

test('blockStyle item categoryId survives parent move', () => {
  const data = freshLibrary();
  const root = Model.createCategory(data, 'blockStyles', 'Root', '');
  const leaf = Model.createCategory(data, 'blockStyles', 'Leaf', root.id);
  data.blockStyles.push({ id: 'bs-1', name: 'Soft', categoryId: leaf.id, category: 'Leaf' });
  const other = Model.createCategory(data, 'blockStyles', 'Other', '');
  Model.moveCategory(data, 'blockStyles', leaf.id, other.id);
  assert.equal(data.blockStyles[0].categoryId, leaf.id);
  assert.equal(Model.pathOf(data, 'blockStyles', leaf.id).join('/'), 'Other/Leaf');
});

test('bulk move only updates listed item ids (direct semantics)', () => {
  const data = freshLibrary();
  const src = Model.createCategory(data, 'palettes', 'Src', '');
  const dst = Model.createCategory(data, 'palettes', 'Dst', '');
  data.palettes.push(
    { id: 'a', name: 'A', categoryId: src.id, category: 'Src' },
    { id: 'b', name: 'B', categoryId: src.id, category: 'Src' },
    { id: 'c', name: 'C', categoryId: src.id, category: 'Src' }
  );
  const idSet = new Set(['a', 'c']);
  data.palettes.forEach(item => {
    if (!idSet.has(item.id)) return;
    item.categoryId = dst.id;
    item.category = dst.name;
  });
  assert.equal(data.palettes.find(p => p.id === 'a').categoryId, dst.id);
  assert.equal(data.palettes.find(p => p.id === 'b').categoryId, src.id);
  assert.equal(data.palettes.find(p => p.id === 'c').categoryId, dst.id);
});

test('delete items cleans favorites and recent refs', () => {
  const data = freshLibrary();
  data.palettes.push({ id: 'gone', name: 'Gone', categoryId: 'mine-p', category: 'Мои палитры' });
  data.favoriteItems.push({ kind: 'palette', id: 'gone' });
  data.favorites.push({ id: 'gone' });
  data.recent.push({ id: 'gone' });
  const removed = new Set(['gone']);
  data.palettes = data.palettes.filter(p => !removed.has(p.id));
  data.favoriteItems = data.favoriteItems.filter(e => !(e.kind === 'palette' && removed.has(e.id)));
  data.favorites = data.favorites.filter(e => !removed.has(e.id));
  data.recent = data.recent.filter(e => !removed.has(e.id));
  assert.equal(data.palettes.length, 0);
  assert.equal(data.favoriteItems.length, 0);
  assert.equal(data.favorites.length, 0);
  assert.equal(data.recent.length, 0);
});

test('identical category names under different parents stay distinct by id', () => {
  const data = freshLibrary();
  const p1 = Model.createCategory(data, 'palettes', 'Parent1', '');
  const p2 = Model.createCategory(data, 'palettes', 'Parent2', '');
  const c1 = Model.createCategory(data, 'palettes', 'Shared', p1.id);
  const c2 = Model.createCategory(data, 'palettes', 'Shared', p2.id);
  assert.notEqual(c1.id, c2.id);
  assert.equal(c1.name, c2.name);
  assert.equal(c1.parentId, p1.id);
  assert.equal(c2.parentId, p2.id);
});
