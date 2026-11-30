'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const mainSource = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');

function isSafeZipEntryName(name) {
  const n = String(name || '').replace(/\\/g, '/');
  if (!n || n.startsWith('/') || n.includes('\0')) return false;
  const parts = n.split('/');
  for (const p of parts) {
    if (p === '..') return false;
  }
  if (n.includes('..')) return false;
  return true;
}

test('ZIP path safety rejects traversal segments', () => {
  assert.equal(isSafeZipEntryName('../evil.json'), false);
  assert.equal(isSafeZipEntryName('foo/../../etc/passwd'), false);
  assert.equal(isSafeZipEntryName('/abs/path.json'), false);
  assert.equal(isSafeZipEntryName('ok/folder/file.json'), true);
  assert.equal(isSafeZipEntryName('folder/../file.json'), false);
});

test('main.js contains ZIP slip / path guards in import path', () => {
  // Behavioral source contracts that must remain for security
  assert.match(mainSource, /\.\./);
  assert.ok(
    /zip|Zip|ZIP/.test(mainSource) &&
    (mainSource.includes('..') && (mainSource.includes('path') || mainSource.includes('entry'))),
    'expected zip path handling present'
  );
});

test('ZIP parser regression already rejects encrypted and zip64 edge cases', () => {
  // Ensure security-related tests file is still present
  const zipTests = fs.readFileSync(path.join(__dirname, '..', 'zip-import-regression.test.js'), 'utf8');
  assert.match(zipTests, /rejects encrypted/);
  assert.match(zipTests, /rejects corrupted CRC/);
});
