'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');

const mainSource = fs.readFileSync(path.join(__dirname, '../../main.js'), 'utf8');

test('esdsRunBusy sets and clears aria-busy', () => {
  assert.match(mainSource, /setAttribute\(\s*['"]aria-busy['"]\s*,\s*['"]true['"]\s*\)/);
  assert.match(mainSource, /removeAttribute\(\s*['"]aria-busy['"]\s*\)/);
});

test('background catalog search clears bulkBackgroundSelection', () => {
  // The background section input handler must clear selection before re-render
  const idx = mainSource.indexOf('renderBlocksSection');
  assert.ok(idx > 0);
  const bgSection = mainSource.slice(mainSource.lastIndexOf('bulkBackgroundSelection', idx), idx);
  assert.match(bgSection, /bulkBackgroundSelection\.clear\(\)/);
});

test('library catalog search clears bulkSelection', () => {
  assert.match(mainSource, /search\.addEventListener\('input',\s*\(\)\s*=>\s*\{\s*this\.bulkSelection\.clear\(\)/);
});

test('palette catalog search clears bulkPaletteSelection', () => {
  assert.match(mainSource, /bulkPaletteSelection\.clear\(\)/);
});
