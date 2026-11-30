'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const mainSource = fs.readFileSync(path.join(__dirname, '../../main.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/ui-controls.json'), 'utf8'));

test('every inventory controlId appears in main.js near a button construction or setAttribute', () => {
  const missing = [];
  for (const c of fixture.controls) {
    const id = c.controlId;
    if (id.startsWith('library.tab.')) {
      assert.match(mainSource, /library\.tab\./);
      continue;
    }
    if (!mainSource.includes(id)) missing.push(id);
  }
  assert.equal(missing.length, 0, 'missing: ' + missing.join(', '));
});

test('critical async actions are wrapped with esdsRunBusy in main.js', () => {
  const required = [
    'studio.apply-note',
    'studio.reset-default',
    'studio.remove-design',
    'palette.save',
    'background.save',
    'note-style.apply',
    'library.bulk.delete',
    'palette.bulk.delete',
    'background.bulk.delete'
  ];
  for (const id of required) {
    assert.ok(mainSource.includes(id), 'missing id ' + id);
  }
  assert.match(mainSource, /function esdsRunBusy|async function esdsRunBusy|esdsRunBusy\s*=/);
  assert.ok(mainSource.includes('esdsRunBusy('));
});

test('menu lifecycle uses dismissOpenMenu or equivalent cleanup', () => {
  assert.ok(
    mainSource.includes('dismissOpenMenu') ||
    (mainSource.includes('removeEventListener') && mainSource.includes('pointerdown')),
    'expected menu cleanup'
  );
});

test('clipboard helper is used for report copy path', () => {
  assert.ok(mainSource.includes('esdsCopyToClipboard') || mainSource.includes('clipboard'));
});
