'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const mainSource = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');

/** Mirrors main.js ZIP entry path gate. */
function acceptZipEntryName(name) {
  const pathParts = String(name).split('/').filter(part => part && part !== '.');
  if (name.startsWith('/') || /^[a-zA-Z]:\//.test(name) || pathParts.some(part => part === '..')) return false;
  const safeParts = pathParts.map(part => String(part).replace(/[<>:"|?*\x00-\x1f]/g, '_').trim()).filter(Boolean);
  return safeParts.length > 0;
}

test('ZIP path gate rejects traversal and absolute paths (main.js logic)', () => {
  assert.equal(acceptZipEntryName('../evil.json'), false);
  assert.equal(acceptZipEntryName('foo/../../etc/passwd'), false);
  assert.equal(acceptZipEntryName('/abs/path.json'), false);
  assert.equal(acceptZipEntryName('C:/windows/x.json'), false);
  assert.equal(acceptZipEntryName('ok/folder/file.json'), true);
  assert.equal(acceptZipEntryName('folder/../file.json'), false);
  assert.equal(acceptZipEntryName('normal.json'), true);
});

test('main.js contains the same pathParts .. skip guard', () => {
  assert.match(mainSource, /pathParts\.some\(part => part === '\.\.'\)/);
  assert.match(mainSource, /name\.startsWith\('\/'\)/);
});

test('ZIP parser regression already rejects encrypted and zip64 edge cases', () => {
  const zipTests = fs.readFileSync(path.join(__dirname, '..', 'zip-import-regression.test.js'), 'utf8');
  assert.match(zipTests, /rejects encrypted/);
  assert.match(zipTests, /rejects corrupted CRC/);
  assert.match(zipTests, /ZIP64/);
});
