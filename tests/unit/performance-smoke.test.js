'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Model, freshLibrary } = require('../helpers/library-fixture');

test('creating 200 categories stays under 500ms', () => {
  const data = freshLibrary();
  const t0 = Date.now();
  for (let i = 0; i < 200; i++) {
    Model.createCategory(data, 'palettes', 'Cat' + i, '');
  }
  const dt = Date.now() - t0;
  assert.ok(dt < 500, 'took ' + dt + 'ms');
  assert.ok(data.categories.palettes.length >= 200);
});

test('migrateLibraryToV4 on mid-size library under 300ms', () => {
  const raw = {
    schemaVersion: 3,
    categories: { palettes: [], backgrounds: [], blockStyles: [] },
    palettes: [], backgrounds: [], blockStyles: []
  };
  for (let i = 0; i < 100; i++) {
    raw.categories.palettes.push({ id: 'c' + i, name: 'C' + i });
    raw.palettes.push({ id: 'p' + i, name: 'P' + i, categoryId: 'c' + (i % 10), category: 'C' + (i % 10) });
  }
  const t0 = Date.now();
  const result = Model.migrateLibraryToV4(raw, require('../helpers/library-fixture').defaults);
  const dt = Date.now() - t0;
  assert.ok(dt < 300, 'took ' + dt + 'ms');
  assert.equal(result.data.schemaVersion, 4);
});
