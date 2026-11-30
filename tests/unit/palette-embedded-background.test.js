'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');

function extractMethod(methodStart, methodEnd, methodName, helpers = {}) {
  const start = source.indexOf(methodStart);
  assert.notEqual(start, -1, methodName + ' must exist');
  const end = source.indexOf(methodEnd, start);
  assert.notEqual(end, -1, methodName + ' end must exist');
  const method = source.slice(start, end).trim();
  const names = Object.keys(helpers);
  const values = names.map(name => helpers[name]);
  return new Function(...names, 'return ({ ' + method + ' }).' + methodName)(...values);
}

function safeCssBackground(value) {
  return typeof value === 'string' && (value.startsWith('#') || value.startsWith('linear-gradient('));
}
function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}
function colorToHex(value) { return value; }
function slugify(value) { return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }

test('resolvePaletteBackground returns a palette-owned asset without registering it globally', () => {
  const resolver = extractMethod('  resolvePaletteBackground(palette) {', '\n  findBlockStyle(', 'resolvePaletteBackground', {
    safeCssBackground,
    slugify
  });
  const asset = { id: 'bg-embedded-p1', name: 'Palette only', light: '#ffffff', dark: '#111111', source: 'embedded' };
  const studio = { findBackground: () => null };
  const result = resolver.call(studio, { id: 'user-p1', defaultBackground: asset.id, backgroundAsset: asset });
  assert.equal(result.id, asset.id);
  assert.equal(result.source, 'embedded');
  assert.equal(result.embedded, true);
  assert.equal(studio.findBackground(asset.id), null);
});

test('resolvePaletteBackground falls back to the existing global background when no embedded asset exists', () => {
  const resolver = extractMethod('  resolvePaletteBackground(palette) {', '\n  findBlockStyle(', 'resolvePaletteBackground', {
    safeCssBackground,
    slugify
  });
  const global = { id: 'bg-custom-global', light: '#ffffff', dark: '#111111', source: 'user' };
  const studio = { findBackground: id => id === global.id ? global : null };
  assert.equal(resolver.call(studio, { defaultBackground: global.id }), global);
});

test('embedded CSS is scoped to the owning palette and includes both theme colors', () => {
  const start = source.indexOf('function makePaletteEmbeddedBackgroundCss(palette) {');
  assert.notEqual(start, -1);
  const end = source.indexOf('\nfunction makePaletteCss(', start);
  assert.notEqual(end, -1);
  const fn = new Function('safeCssBackground', 'isHexColor', 'colorToHex',
    source.slice(start, end) + '\nreturn makePaletteEmbeddedBackgroundCss;'
  )(safeCssBackground, isHexColor, colorToHex);
  const css = fn({
    id: 'user-p1',
    backgroundAsset: {
      id: 'bg-embedded-p1',
      light: '#ffffff',
      dark: '#111111',
      textColor: '#222222',
      darkTextColor: '#eeeeee'
    }
  });
  assert.match(css, /esds-palette-user-p1\.bg-embedded-p1/);
  assert.match(css, /body\.theme-dark/);
  assert.match(css, /--note-background:#ffffff/);
  assert.match(css, /--note-background:#111111/);
  assert.match(css, /\n/);
  assert.equal(fn({ id: 'unsafe palette', backgroundAsset: { id: 'bg-x', light: '#fff' } }), '');
});

test('embedded assets stay out of allBackgrounds but palette UI, export and generated CSS resolve them', () => {
  assert.match(source, /allBackgrounds\(\)\s*\{\s*return \[\.\.\.BACKGROUNDS,\s*\.\.\.\(this\.plugin\.userData\.backgrounds \|\| \[\]\)\];/);
  assert.match(source, /__esds_palette_embedded__/);
  assert.match(source, /this\.resolvePaletteBackground\(item\)/);
  assert.match(source, /const background = palette\.backgroundAsset \|\| this\.findBackground\(palette\.defaultBackground\);/);
  assert.match(source, /if \(palette\.backgroundAsset\) delete palette\.backgroundAsset;/);
  assert.match(source, /const embeddedBackgrounds = \(this\.userData\.palettes \|\| \[\]\)\.map\(makePaletteEmbeddedBackgroundCss\)/);
  assert.match(source, /\[palettes, backgrounds, embeddedBackgrounds, blockStyles\]/);
});

test('ZIP primary and retry imports use the same embedded dependency policy', () => {
  const matches = source.match(/backgroundDependencyPolicy: kind ?===? ?'palette' ?\? ?'palette-embedded'/g) || [];
  assert.equal(matches.length, 2);
  assert.match(source, /if \(kind === 'background'\) \{[\s\S]{0,300}skippedStandaloneBackgrounds\+\+/);
  assert.match(source, /if \(kind === 'background'\) \{ skippedStandaloneBackgrounds\+\+; continue; \}/);
});

test('ZIP embedded dependency branch stores its asset on the palette, not in userData.backgrounds', () => {
  const importStart = source.indexOf('async importJson(kind, data, options');
  assert.notEqual(importStart, -1);
  const embedStart = source.indexOf('if (embedPolicy) {', importStart);
  assert.notEqual(embedStart, -1);
  const elseStart = source.indexOf('} else {', embedStart);
  assert.notEqual(elseStart, -1);
  const embedBranch = source.slice(embedStart, elseStart);
  assert.match(embedBranch, /embeddedBackgroundAsset = \{/);
  assert.doesNotMatch(embedBranch, /this\.plugin\.userData\.backgrounds\s*=/);
  const globalWrite = source.indexOf('this.plugin.userData.backgrounds = existingBackground', elseStart);
  assert.ok(globalWrite > elseStart);
  assert.match(source.slice(importStart), /palette\.backgroundAsset = \{/);
  assert.match(source.slice(importStart), /palette\.defaultBackground = embeddedId/);
});
