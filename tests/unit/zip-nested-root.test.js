'use strict';
// TZ 4.1 ZIP-001/ZIP-002: nested ZIP root normalization.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');

function extractNormalizer() {
  const start = source.indexOf('function esdsNormalizeZipCategoryPath(');
  assert.notEqual(start, -1);
  const end = source.indexOf('\nfunction ', start + 10);
  const factory = new Function(source.slice(start, end) + '\nreturn esdsNormalizeZipCategoryPath;');
  return factory();
}

test('consecutive duplicate segments collapse ("A/A" -> "A")', () => {
  const normalize = extractNormalizer();
  assert.equal(normalize('Collection/Collection', '', ''), 'Collection');
  assert.equal(normalize('Collection/Collection/Sub', '', ''), 'Collection/Sub');
});

test('nested ZIP root that repeats the destination collapses (ZIP-001)', () => {
  const normalize = extractNormalizer();
  assert.equal(normalize('Pack/Sub', 'Pack', 'Pack'), 'Sub');
  assert.equal(normalize('Pack/Pack/Sub', 'Pack', 'Pack'), 'Sub');
  assert.equal(normalize('Коллекция/Sub', 'Библиотека/Коллекция', 'Коллекция'), 'Sub');
  assert.equal(normalize('MyPack/Sub', 'Pack', 'Pack'), 'MyPack/Sub');
  assert.equal(normalize('Pack', 'Pack', 'Pack'), 'Pack');
});

test('ZIP import targetSpec uses the normalizer for both import passes', () => {
  assert.match(source, /const importedCategoryPath = esdsNormalizeZipCategoryPath\(item\.category, destinationPath, destination\)/);
  assert.match(source, /esdsNormalizeZipCategoryPath\(item\.category, destinationPath, String\(destinationPath \|\| ''\)\.split\('\/'\)\.pop\(\)\)/);
});

test('single-segment path equal to the destination goes directly into the destination category', () => {
  const at = source.indexOf('const importedCategoryPath = esdsNormalizeZipCategoryPath(item.category, destinationPath, destination);');
  assert.notEqual(at, -1);
  const section = source.slice(at, at + 1400);
  assert.match(section, /if \(kind === 'background' \|\| !destinationCategoryId\)/);
  assert.match(section, /targetSpec = relativePath\s*\?\s*\{ path: relativePath, parentId: destinationCategoryId \}\s*:\s*\{ directId: destinationCategoryId, path: destinationPath, parentId: '' \}/);
});
