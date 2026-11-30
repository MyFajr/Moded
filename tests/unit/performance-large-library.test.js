'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Model, freshLibrary, defaults } = require('../helpers/library-fixture');

test('1000 categories create + validate under 2s', () => {
  const data = freshLibrary();
  const t0 = Date.now();
  for (let i = 0; i < 1000; i++) {
    Model.createCategory(data, 'palettes', 'Cat' + i, '');
  }
  const valid = Model.validateLibraryV4(data);
  const dt = Date.now() - t0;
  assert.equal(valid.valid, true);
  assert.ok(dt < 2000, 'took ' + dt + 'ms');
});

test('migrate 500 palettes under 1s', () => {
  const raw = {
    schemaVersion: 3,
    categories: { palettes: [], backgrounds: [], blockStyles: [] },
    palettes: [], backgrounds: [], blockStyles: []
  };
  for (let i = 0; i < 50; i++) raw.categories.palettes.push({ id: 'c' + i, name: 'C' + i });
  for (let i = 0; i < 500; i++) {
    raw.palettes.push({ id: 'p' + i, name: 'P' + i, categoryId: 'c' + (i % 50), category: 'C' + (i % 50) });
  }
  const t0 = Date.now();
  const result = Model.migrateLibraryToV4(raw, defaults);
  const dt = Date.now() - t0;
  assert.equal(result.data.palettes.length, 500);
  assert.ok(dt < 1000, 'took ' + dt + 'ms');
});
