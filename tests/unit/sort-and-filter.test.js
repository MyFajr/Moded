'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

/** Copy of DesignStudioModal.sortItems for pure testing */
function sortItems(items, mode) {
  const copy = items.slice();
  if (mode === 'name') return copy.sort((a, b) => String(a.name || a.label || '').localeCompare(String(b.name || b.label || ''), 'ru'));
  if (mode === 'nameDesc') return copy.sort((a, b) => String(b.name || b.label || '').localeCompare(String(a.name || a.label || ''), 'ru'));
  if (mode === 'category') return copy.sort((a, b) => {
    const catCompare = String(a.categoryId || '').localeCompare(String(b.categoryId || ''), 'ru');
    if (catCompare !== 0) return catCompare;
    const order = item => Number.isFinite(Number(item.order)) ? Number(item.order) : 0;
    if (order(a) !== order(b)) return order(a) - order(b);
    return String(a.name || a.label || '').localeCompare(String(b.name || b.label || ''), 'ru');
  });
  if (mode === 'newest') {
    const timestamp = item => {
      const value = Date.parse(item.updatedAt || item.createdAt || '');
      return Number.isFinite(value) ? value : 0;
    };
    return copy.sort((a, b) => timestamp(b) - timestamp(a));
  }
  if (mode === 'oldest') {
    const timestamp = item => {
      const value = Date.parse(item.updatedAt || item.createdAt || '');
      return Number.isFinite(value) ? value : 0;
    };
    return copy.sort((a, b) => timestamp(a) - timestamp(b));
  }
  return copy.sort((a, b) => {
    const order = item => Number.isFinite(Number(item.order)) ? Number(item.order) : 0;
    return order(a) - order(b);
  });
}

function filterByQuery(items, query, getCategoryName) {
  const q = String(query || '').trim().toLocaleLowerCase();
  if (!q) return items.slice();
  return items.filter(item => {
    const name = String(item.name || item.label || '').toLocaleLowerCase();
    const description = String(item.description || item.mood || '').toLocaleLowerCase();
    const categoryName = String(getCategoryName(item) || '').toLocaleLowerCase();
    return (name + ' ' + description + ' ' + categoryName).includes(q);
  });
}

test('sort by name ascending is stable locale ru', () => {
  const items = [{ name: 'Ягода' }, { name: 'Абрикос' }, { name: 'Манго' }];
  const sorted = sortItems(items, 'name');
  assert.deepEqual(sorted.map(i => i.name), ['Абрикос', 'Манго', 'Ягода']);
});

test('sort by newest uses updatedAt', () => {
  const items = [
    { name: 'old', updatedAt: '2020-01-01T00:00:00.000Z' },
    { name: 'new', updatedAt: '2024-06-01T00:00:00.000Z' }
  ];
  assert.equal(sortItems(items, 'newest')[0].name, 'new');
  assert.equal(sortItems(items, 'oldest')[0].name, 'old');
});

test('sort by category groups categoryId then order', () => {
  const items = [
    { name: 'b', categoryId: 'c2', order: 0 },
    { name: 'a', categoryId: 'c1', order: 10 },
    { name: 'c', categoryId: 'c1', order: 0 }
  ];
  const sorted = sortItems(items, 'category');
  assert.deepEqual(sorted.map(i => i.name), ['c', 'a', 'b']);
});

test('search filter matches name and category', () => {
  const items = [
    { name: 'Sunset', description: 'warm', categoryId: 'c1' },
    { name: 'Ocean', description: 'cool', categoryId: 'c2' }
  ];
  const names = { c1: 'Warm tones', c2: 'Cool tones' };
  const byName = filterByQuery(items, 'sun', i => names[i.categoryId]);
  assert.equal(byName.length, 1);
  assert.equal(byName[0].name, 'Sunset');
  const byCat = filterByQuery(items, 'cool tones', i => names[i.categoryId]);
  assert.equal(byCat.length, 1);
  assert.equal(byCat[0].name, 'Ocean');
});

test('bulk selection only includes ids present in filtered user set', () => {
  const userItems = [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }];
  const selection = new Set(['palette:u1', 'palette:u9']);
  const visibleSelected = userItems.filter(item => selection.has('palette:' + item.id));
  assert.equal(visibleSelected.length, 1);
  assert.equal(visibleSelected[0].id, 'u1');
});
