'use strict';
// Regression for the P0 "35 палитр, но карточек нет" defect:
// renderPaletteSection called this.renderPaletteCard(...) and
// renderLibraryCatalogCard called this.renderPaletteCardThumbnail(...), but neither method
// existed, so every category open / search render threw TypeError right after the headers.
// This test statically guarantees every `this.<method>(` call in main.js resolves to a
// definition in the same file (or a known external platform API).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');

// Obsidian/plugin host APIs that exist at runtime but are not defined in main.js.
const EXTERNAL_METHODS = new Set([
  'addCommand', 'addRibbonIcon', 'registerEvent', 'registerDomEvent', 'loadData', 'saveData',
  'close', 'open', 'onOpen', 'onClose', 'onSubmit', 'registerObsidianProtocolHandler'
]);

// Internal state fields that are callable callbacks (defined via assignment, not method syntax).
const CALLABLE_FIELDS = new Set(['_esdsMenuCleanup', '_esdsMenuCleanupPending']);

test('renderPaletteCard and renderPaletteCardThumbnail are defined', () => {
  assert.match(source, /\n  renderPaletteCard\(parent, palette, visibleItems = null\) \{/);
  assert.match(source, /\n  renderPaletteCardThumbnail\(preview\) \{/);
  assert.match(source, /this\.renderPaletteCard\(cardGrid, item, matching\)/);
  assert.match(source, /this\.renderPaletteCardThumbnail\(preview\)/);
});

test('openBackgroundMenu is defined and reachable', () => {
  assert.match(source, /\n  openBackgroundMenu\(background, anchorEl\) \{/);
  assert.match(source, /this\.openBackgroundMenu\(bg, menu\)/);
});

test('every this.<method>( call in main.js resolves to a definition', () => {
  const calls = new Set();
  const callRe = /this\.([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/g;
  let m;
  while ((m = callRe.exec(source))) calls.add(m[1]);

  const definitions = new Set();
  const defRe = /(?:^|\n)\s*(?:async\s+)?([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(([^)]*)\)\s*\{/g;
  while ((m = defRe.exec(source))) definitions.add(m[1]);
  // Assigned callables: name = (...) => / name = function
  const assignRe = /([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[a-zA-Z_$][a-zA-Z0-9_$]*)\s*=>/g;
  while ((m = assignRe.exec(source))) definitions.add(m[1]);
  const assignFnRe = /([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*function\s*\(/g;
  while ((m = assignFnRe.exec(source))) definitions.add(m[1]);

  const missing = [...calls].filter(name =>
    !definitions.has(name) && !EXTERNAL_METHODS.has(name) && !CALLABLE_FIELDS.has(name));
  assert.deepEqual(missing, [], 'methods called via this. but never defined: ' + missing.join(', '));
});

test('palette results render into the card grid with pagination contract', () => {
  // appendBatch paginates via catalogPageSize; counter must equal rendered collection length.
  assert.match(source, /const batch = matching\.slice\(rendered, rendered \+ this\.catalogPageSize\);/);
  assert.match(source, /resultHeader\.createEl\('small', \{ text: matching\.length \+ ' палитр' \}\);/);
  assert.ok(source.includes('this.catalogPageSize = 24;'), 'catalogPageSize must be initialized');
});

test('palette preview and favorites use a defined rich sample renderer', () => {
  assert.match(source, /\n  renderPaletteRichSampleContent\(container\) \{/);
  assert.match(source, /s\.renderPaletteRichSampleContent\(preview\)/);
  assert.match(source, /this\.renderPaletteRichSampleContent\(sample\)/);
});

test('palette reorder menu actions use a defined reorder method', () => {
  assert.match(source, /\n  async reorderUserPalette\(item, direction\) \{/);
  assert.match(source, /this\.reorderUserPalette\(item, -1\)/);
  assert.match(source, /this\.reorderUserPalette\(item, 1\)/);
});

test('no empty-state masking: palette empty panel only when zero matches', () => {
  const start = source.indexOf('renderPaletteSection(parent)');
  const end = source.indexOf('renderBackgroundSection(parent)');
  const section = source.slice(start, end);
  const emptyIdx = section.indexOf("if (!matching.length) {");
  assert.notEqual(emptyIdx, -1);
  const headIdx = section.indexOf("resultHeader.createEl('small'");
  assert.ok(headIdx > -1 && headIdx < emptyIdx, 'results heading (counter) must render before the empty-state check');
});
