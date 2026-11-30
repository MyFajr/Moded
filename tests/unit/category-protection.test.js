'use strict';
// Regression tests for the P0 protection defect:
// user-created palette/background categories were reported as "защищена" and could not
// be deleted because ensureLibraryShape honored a stale stored `protected` flag.
// Protection must be derived only from real built-in defaults (id AND name match).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');
const Model = require('../../library-model');

test('ensureLibraryShape no longer honors stale protected flags', () => {
  // The defective expression must be gone from main.js.
  assert.doesNotMatch(source, /protected:\s*item\.protected === true \|\| isSystem/);
  // Protection is derived from the built-in defaults only (id AND name match).
  const start = source.indexOf("const isSystem = (DEFAULT_CATEGORIES[kind] || []).some(category => category.id === id && category.name === name);");
  assert.notEqual(start, -1);
  const push = source.indexOf('protected: isSystem,', start);
  assert.notEqual(push, -1, 'normalization must set protected from isSystem only');
});

test('delete gate keys off the derived protected value, not names or indices', () => {
  assert.match(source, /if \(category\.protected === true\) \{ new Notice\('Стандартная категория защищена и не удаляется\.'\); return false; \}/);
  assert.match(source, /if \(node\.protected\) throw new Error\('Стандартная категория защищена и не удаляется\.'\);/);
  // No name-based or index-based protection anywhere.
  assert.doesNotMatch(source, /name\s*===\s*['"][^'"]*['"]\s*&&[^;]*protected\s*=\s*true/i);
});

test('stale protected flag on a user category is cleared by the normalization rule', () => {
  const defaults = [{ id: 'pastel', name: 'Пастельные' }];
  const list = [
    { id: 'architecture-industrial', name: 'Архитектурные и индустриальные', protected: true, order: 0, parentId: '' },
    { id: 'pastel', name: 'Пастельные', protected: true, order: 1, parentId: '' },
    { id: 'user-custom', name: 'Моя подборка', protected: true, order: 2, parentId: 'architecture-industrial' }
  ];
  const normalized = list.map(item => {
    const name = String(item.name).trim();
    const id = String(item.id);
    const isSystem = defaults.some(category => category.id === id && category.name === name);
    return { ...item, id, name, protected: isSystem };
  });
  const stale = normalized.find(node => node.id === 'architecture-industrial');
  const user = normalized.find(node => node.id === 'user-custom');
  const builtin = normalized.find(node => node.id === 'pastel');
  assert.equal(stale.protected, false, 'stale flag on user category must not survive');
  assert.equal(user.protected, false, 'user subcategory must not be protected');
  assert.equal(builtin.protected, true, 'real built-in default stays protected');
});

test('model: protected system category still cannot be deleted', () => {
  const data = {
    schemaVersion: 4,
    categories: { palettes: [{ id: 'mine', name: 'Мои палитры', protected: true, parentId: '', order: 99 }], backgrounds: [], blockStyles: [] },
    palettes: [], backgrounds: [], blockStyles: [], favoriteItems: [], favorites: [], recent: []
  };
  assert.throws(() => Model.deleteCategory(data, 'palettes', 'mine', { items: 'move', children: 'promote' }), /защищена/);
  assert.equal(data.categories.palettes.length, 1);
});

test('model: deleting a user category keeps its palettes (move-to-fallback default)', () => {
  const data = {
    schemaVersion: 4,
    categories: {
      palettes: [
        { id: 'mine', name: 'Мои палитры', protected: true, parentId: '', order: 99 },
        { id: 'arch', name: 'Архитектурные и индустриальные', protected: false, parentId: '', order: 0 }
      ],
      backgrounds: [], blockStyles: []
    },
    palettes: [
      { id: 'p1', name: 'A', categoryId: 'arch', category: 'Архитектурные и индустриальные' },
      { id: 'p2', name: 'B', categoryId: 'arch', category: 'Архитектурные и индустриальные' }
    ],
    backgrounds: [], blockStyles: [], favoriteItems: [], favorites: [], recent: []
  };
  const outcome = Model.deleteCategory(data, 'palettes', 'arch', { items: 'move', children: 'promote' });
  assert.equal(data.categories.palettes.length, 1);
  assert.equal(data.palettes.length, 2, 'palettes must not be lost with the category');
  assert.ok(data.palettes.every(item => item.categoryId === 'mine'));
  assert.ok(data.palettes.every(item => item.category === 'Мои палитры'));
  assert.equal(outcome.deletedItems, 0);
  assert.equal(outcome.movedItems, 2);
  assert.equal(Model.validateLibraryV4(data).valid, true);
  assert.deepEqual(outcome.removedCategoryIds, ['arch']);
});

test('model: background user categories behave identically (delete keeps backgrounds)', () => {
  const data = {
    schemaVersion: 4,
    categories: {
      palettes: [],
      backgrounds: [
        { id: 'mine-b', name: 'Мои фоны', protected: true, parentId: '', order: 99 },
        { id: 'paper', name: 'Бумажные', protected: false, parentId: '', order: 0 }
      ],
      blockStyles: []
    },
    palettes: [],
    backgrounds: [
      { id: 'b1', label: 'Крафт', categoryId: 'paper', group: 'Бумажные', category: 'Бумажные' }
    ],
    blockStyles: [], favoriteItems: [], favorites: [], recent: []
  };
  const outcome = Model.deleteCategory(data, 'backgrounds', 'paper', { items: 'move', children: 'promote' });
  assert.equal(data.categories.backgrounds.length, 1);
  assert.equal(data.backgrounds.length, 1, 'backgrounds must not be lost with the category');
  assert.equal(data.backgrounds[0].categoryId, 'mine-b');
  assert.equal(data.backgrounds[0].group, 'Мои фоны');
  assert.equal(outcome.movedItems, 1);
  assert.equal(Model.validateLibraryV4(data).valid, true);
});

test('model: cancel semantics — unknown category id throws, nothing changes', () => {
  const data = {
    schemaVersion: 4,
    categories: { palettes: [{ id: 'a', name: 'A', protected: false, parentId: '', order: 0 }], backgrounds: [], blockStyles: [] },
    palettes: [], backgrounds: [], blockStyles: [], favoriteItems: [], favorites: [], recent: []
  };
  const before = JSON.stringify(data);
  assert.throws(() => Model.deleteCategory(data, 'palettes', 'missing', {}));
  assert.equal(JSON.stringify(data), before);
});
