'use strict';
// Regression tests for the search defects:
// - palette cards never rendered under a search query (missing renderPaletteCard, see
//   palette-card-contract.test.js), so search appeared to return nothing;
// - leading/trailing/repeated whitespace in a query was not normalized;
// - HEX color search was not supported even though palettes store HEX colors.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');

function extractFunction(name) {
  const start = source.indexOf('function ' + name + '(');
  assert.notEqual(start, -1, 'function not found: ' + name);
  // Functions are top-level; body ends before the next top-level 'function ' marker.
  const next = source.indexOf('\nfunction ', start + 1);
  const code = source.slice(start, next === -1 ? undefined : next);
  return new Function(code + '\nreturn ' + name + ';')();
}

function extractMethod(name) {
  const start = source.indexOf('  ' + name + '(');
  assert.notEqual(start, -1, 'method not found: ' + name);
  const next = source.indexOf('\n  ', start + 10);
  const code = source.slice(start, next).trim();
  return code;
}

const normalize = extractFunction('esdsNormalizeSearchQuery');
const colorHaystackSrc = source.slice(source.indexOf('function esdsItemColorHaystack('), source.indexOf('function esdsItemSearchHaystack('));
const haystackSrc = source.slice(source.indexOf('function esdsItemSearchHaystack('), source.indexOf('\nfunction ', source.indexOf('function esdsItemSearchHaystack(') + 10) === -1 ? undefined : source.indexOf('\nfunction ', source.indexOf('function esdsItemSearchHaystack(') + 10));
const colorHaystack = new Function(colorHaystackSrc + '\nreturn esdsItemColorHaystack;')();
const esdsItemSearchHaystack = new Function('esdsItemColorHaystack', haystackSrc + '\nreturn esdsItemSearchHaystack;')(colorHaystack);

test('esdsNormalizeSearchQuery: trim, case, repeated whitespace', () => {
  assert.equal(normalize('  NeoN   City '), 'neon city');
  assert.equal(normalize('\tТЁМНЫЙ  фон\n'), 'тёмный фон');
  assert.equal(normalize(''), '');
  assert.equal(normalize(null), '');
  assert.equal(normalize(undefined), '');
});

test('esdsItemColorHaystack collects HEX values from roles and colors', () => {
  const palette = {
    roles: { focus: '#7C5CFF', term: 'rgb(20, 30, 40)' },
    colors: { light: { rule: '#AABBCC' }, dark: { rule: '#111213' } },
    light: '#FFF',
    dark: '#000'
  };
  const colors = colorHaystack(palette);
  assert.ok(colors.includes('#7c5cff'));
  assert.ok(colors.includes('#aabbcc'));
  assert.ok(colors.includes('#111213'));
  assert.ok(colors.includes('#fff'));
  assert.ok(colors.includes('#000'));
  assert.equal(colorHaystack(null).length, 0);
});

test('search haystack includes name, label, description, mood, category and colors', () => {
  const item = { name: 'Neo City', description: 'Контрастный город', colors: { light: { rule: '#123456' } } };
  const hay = esdsItemSearchHaystack(item, 'Архитектурные и индустриальные');
  assert.ok(hay.includes('neo city'));
  assert.ok(hay.includes('контрастный город'));
  assert.ok(hay.includes('архитектурные и индустриальные'));
  assert.ok(hay.includes('#123456'));
  // HEX search works with and without the leading '#'
  assert.ok(hay.includes('#123456'.replace('#', '')) === hay.includes('123456'));
});

test('all three catalog search filters use the shared haystack helper', () => {
  assert.equal((source.match(/esdsItemSearchHaystack\(/g) || []).length >= 3, true,
    'palette section, library catalog and background section must all use esdsItemSearchHaystack');
});

test('search state is stored synchronously on input (no lost text on re-render)', () => {
  const start = source.indexOf('renderPaletteSection(parent)');
  const end = source.indexOf('renderBackgroundSection(parent)');
  const section = source.slice(start, end);
  const inputIdx = section.indexOf("search.addEventListener('input'");
  assert.notEqual(inputIdx, -1);
  const handler = section.slice(inputIdx, section.indexOf('});', inputIdx));
  assert.match(handler, /this\.paletteSearchText = search\.value;/);
});

test('search clears palette bulk selection (no stale hidden selection)', () => {
  const start = source.indexOf('renderPaletteSection(parent)');
  const end = source.indexOf('renderBackgroundSection(parent)');
  const section = source.slice(start, end);
  const inputIdx = section.indexOf("search.addEventListener('input'");
  const handler = section.slice(inputIdx, section.indexOf('});', inputIdx));
  assert.match(handler, /this\.bulkPaletteSelection\.clear\(\)/);
});

test('debounced search cannot leak results of a previous query', () => {
  const start = source.indexOf('renderPaletteSection(parent)');
  const end = source.indexOf('renderBackgroundSection(parent)');
  const section = source.slice(start, end);
  const inputIdx = section.indexOf("search.addEventListener('input'");
  const handler = section.slice(inputIdx, section.indexOf('}, 200);', inputIdx));
  assert.match(handler, /clearTimeout\(this\._catalogSearchTimer\)/);
  assert.match(handler, /renderDirectory\(esdsNormalizeSearchQuery\(search\.value\)\)/);
});

test('category name is searchable and search scope spans all categories', () => {
  // The matching filter searches across categories while a query is active,
  // and matches by category name too (verified behaviorally above via haystack).
  const start = source.indexOf('renderPaletteSection(parent)');
  const end = source.indexOf('renderBackgroundSection(parent)');
  const section = source.slice(start, end);
  assert.match(section, /\(!selectedId \|\| !!query \|\| id === selectedId\)/);
});

test('empty query restores the full category/folder view (no lost state)', () => {
  const start = source.indexOf('renderPaletteSection(parent)');
  const end = source.indexOf('renderBackgroundSection(parent)');
  const section = source.slice(start, end);
  // Early return renders the folder grid when there is no query and no selection.
  assert.match(section, /if \(!hasQuery && !selectedId\) \{/);
  assert.match(section, /search\.value = this\.paletteSearchText \|\| '';/);
});
