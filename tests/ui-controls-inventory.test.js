
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mainSource = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'ui-controls.json'), 'utf8'));

test('ui-controls fixture lists only IDs present in main.js', () => {
  assert.ok(Array.isArray(fixture.controls));
  assert.ok(fixture.controls.length >= 40);
  for (const c of fixture.controls) {
    assert.ok(c.controlId, 'controlId required');
    assert.match(mainSource, new RegExp(c.controlId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('critical control IDs from TZ are registered', () => {
  const ids = new Set(fixture.controls.map(c => c.controlId));
  for (const required of [
    'studio.apply-note',
    'studio.remove-design',
    'palette.import-zip',
    'palette.export-zip',
    'category.row.move-up',
    'category.row.move-down',
    'library.bulk.delete',
    'zip.preview.continue',
    'zip.report.copy',
    'clipboard.copy-ai-instruction',
    'note-style.apply'
  ]) {
    assert.ok(ids.has(required) || mainSource.includes(required), 'missing ' + required);
  }
});
