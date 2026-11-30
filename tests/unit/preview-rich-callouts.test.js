'use strict';
// TZ 4.1 PREV-001 / BG-006: full palette preview callouts and honest background fallback.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');

test('full palette preview renders the complete callout set (PREV-001)', () => {
  const start = source.indexOf('renderPaletteRichSampleContent(container) {');
  assert.notEqual(start, -1);
  const end = source.indexOf('\n  renderPaletteCardThumbnail', start);
  const section = source.slice(start, end);
  assert.match(section, /renderBlockGallery\(sample, \['rule', 'example', 'important', 'tip', 'practice', 'success'\]\)/);
  const keys = section.match(/'rule', 'example', 'important', 'tip', 'practice', 'success'/);
  assert.ok(keys && keys[0].split(',').length >= 4);
});

test('compact card thumbnail stays compact (no full gallery)', () => {
  const start = source.indexOf('renderPaletteCardThumbnail(preview) {');
  const section = source.slice(start, start + 800);
  assert.doesNotMatch(section, /renderBlockGallery/);
});

test('preview and catalog cards fall back to a built-in background (BG-006)', () => {
  assert.match(source, /s\.findBackground\(item\.defaultBackground\) \|\| s\.findBackground\(BUILTIN_BACKGROUND_IDS\[0\]\) \|\| s\.selectedBackground/);
  assert.match(source, /this\.findBackground\(palette\.defaultBackground\) \|\| this\.findBackground\(BUILTIN_BACKGROUND_IDS\[0\]\)/);
  assert.match(source, /this\.findBackground\(item\.defaultBackground\) \|\| this\.findBackground\(BUILTIN_BACKGROUND_IDS\[0\]\)/);
});
