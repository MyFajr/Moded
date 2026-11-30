'use strict';
// ZIP import destination contract (TZ v4): exact target IDs, visible post-import
// location, honest partial-import reporting.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');

function extractCommonAncestor() {
  const start = source.indexOf('function esdsCommonAncestorId(categories, ids) {');
  assert.notEqual(start, -1);
  const end = source.indexOf('\nfunction ', start + 10);
  const snippet = source.slice(start, end);
  const factory = new Function(snippet + '\nreturn esdsCommonAncestorId;');
  return factory();
}

test('single final category opens directly after import', () => {
  const commonAncestor = extractCommonAncestor();
  const categories = [
    { id: 'root', name: 'Root', parentId: '' },
    { id: 'child', name: 'Child', parentId: 'root' },
    { id: 'leaf', name: 'Leaf', parentId: 'child' }
  ];
  assert.equal(commonAncestor(categories, ['leaf']), 'leaf');
});

test('multiple final categories open their nearest common ancestor', () => {
  const commonAncestor = extractCommonAncestor();
  const categories = [
    { id: 'root', name: 'Root', parentId: '' },
    { id: 'a', name: 'A', parentId: 'root' },
    { id: 'b', name: 'B', parentId: 'root' },
    { id: 'a1', name: 'A1', parentId: 'a' },
    { id: 'b1', name: 'B1', parentId: 'b' }
  ];
  assert.equal(commonAncestor(categories, ['a1', 'b1']), 'root');
  assert.equal(commonAncestor(categories, ['a', 'a1']), 'a');
  assert.equal(commonAncestor(categories, ['a', 'b']), 'root');
  assert.equal(commonAncestor(categories, ['a', 'missing']), 'a');
  assert.equal(commonAncestor(categories, []), '');
});

test('unknown category ids in the final target set are filtered before opening', () => {
  const at = source.indexOf('finalPaletteIds');
  assert.notEqual(at, -1);
  const block = source.slice(at, at + 400);
  assert.match(block, /\.filter\(id => id && this\.getCategoryById\('palettes', id\)\)/);
});

test('backgrounds keep their exact target categoryId during import', () => {
  assert.match(source, /typeof b\.categoryId === 'string' && this\.getCategoryById\('backgrounds', b\.categoryId\)/);
});

test('background import no longer force-clears categoryId before name resolution', () => {
  const at = source.indexOf("const resolvedBackgroundCategoryId = (typeof b.categoryId === 'string'");
  assert.notEqual(at, -1);
  const section = source.slice(at, at + 400);
  assert.match(section, /\? b\.categoryId/);
  assert.match(section, /categoryIdForItem\('backgrounds', \{ \.\.\.b, categoryId: undefined/);
});

test('palette importJson does not override a valid exact categoryId', () => {
  const at = source.indexOf("const paletteCategoryId = (typeof palette.categoryId === 'string'");
  assert.notEqual(at, -1);
  const section = source.slice(at, at + 300);
  assert.match(section, /\? palette\.categoryId/);
});

test('post-import UI opens the real destination, not the chosen parent', () => {
  assert.match(source, /const paletteTargets = verificationTargets\.filter\(target => target\.kind === 'palette'\)/);
  assert.match(source, /finalPaletteIds\.length === 1 \? finalPaletteIds\[0\] : esdsCommonAncestorId\(this\.getCategories\('palettes'\), finalPaletteIds\)/);
  assert.match(source, /this\.paletteSearchText = '';/);
});

test('report modal lists final paths with counts and open actions', () => {
  assert.match(source, /esds-zip-import-path-row/);
  assert.match(source, /data-esds-action':'zip\.report\.open-path'/);
  assert.match(source, /target\.categoryPath\|\|target\.category/);
});

test('partial import is reported honestly', () => {
  assert.match(source, /partial\?'Импорт завершён частично':'Импорт завершён'/);
});
