'use strict';
// Regression for the duplicated category heading:
// with a category open, renderPaletteSection / renderBackgroundSection used to render the
// category name twice: once in the directory header and again in the results heading.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');

function sectionOf(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, 'start marker missing: ' + startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(end, -1, 'end marker missing: ' + endMarker);
  return source.slice(start, end);
}

test('palette section: results heading shows the category title only once', () => {
  const section = sectionOf('renderPaletteSection(parent)', 'renderBackgroundSection(parent)');
  // Directory header keeps the title (with the back button)…
  assert.match(section, /header\.createEl\('strong', \{ text: selectedMeta\.name \}\);/);
  // …and the results heading must not repeat it when no query is active.
  const resultsHeading = section.indexOf("const resultHeader = results.createDiv({ cls: 'esds-catalog-results-heading' });");
  assert.notEqual(resultsHeading, -1);
  const headingBlock = section.slice(resultsHeading, section.indexOf("matching.length + ' палитр'", resultsHeading));
  assert.doesNotMatch(headingBlock, /selectedMeta\.name/);
  assert.match(headingBlock, /if \(query\) resultHeader\.createEl\('strong'/);
});

test('background section: results heading shows the category title only once', () => {
  const section = sectionOf('renderBackgroundSection(parent)', 'renderBlocksSection(parent)');
  const resultsHeading = section.indexOf("const heading = results.createDiv({ cls: 'esds-catalog-results-heading' });");
  assert.notEqual(resultsHeading, -1);
  const headingBlock = section.slice(resultsHeading, section.indexOf("filtered.length + ' фонов'", resultsHeading));
  assert.doesNotMatch(headingBlock, /current\?\.name/);
  assert.match(headingBlock, /if \(query\) heading\.createEl\('strong'/);
});

test('library catalog keeps a single heading for a selected category', () => {
  const start = source.indexOf('renderLibraryCatalog(');
  const section = source.slice(start, start + 9000);
  // Only one header carries selected.name.
  const count = (section.match(/selected\.name/g) || []).length;
  assert.equal(count, 1, 'library catalog must render selected.name exactly once, got ' + count);
});

test('counter invariant: heading count always equals the rendered collection length', () => {
  const palette = sectionOf('renderPaletteSection(parent)', 'renderBackgroundSection(parent)');
  assert.match(palette, /matching\.length \+ ' палитр'/);
  assert.match(palette, /const batch = matching\.slice\(rendered/);
  const background = sectionOf('renderBackgroundSection(parent)', 'renderBlocksSection(parent)');
  assert.match(background, /filtered\.length \+ ' фонов'/);
  assert.match(background, /const batch = filtered\.slice\(rendered/);
  const library = sectionOf('renderLibraryCatalog(parent)', 'renderLibraryView(parent)');
  assert.match(library, /visible\.length \+ ' элементов'/);
  assert.match(library, /const batch = visible\.slice\(rendered/);
});
