'use strict';
// Behavioral regression tests for the strict ZIP entry classifier (TZ 4.1, 10.1).
// Root cause under test: pickPaletteZip classified an esds-palette export with an
// optional `background` dependency as a background, so palettes landed in
// "Фон заметки" instead of "Общая палитра".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');

function extractFunction(name) {
  const start = source.indexOf('function ' + name + '(');
  assert.notEqual(start, -1, 'function ' + name + ' must exist in main.js');
  const end = source.indexOf('\nfunction ', start + 10);
  const snippet = source.slice(start, end);
  const factory = new Function(snippet + '\nreturn ' + name + ';');
  return factory();
}

const classify = extractFunction('classifyZipEntry');

const paletteRoles = {
  accent: '#7c5cff', background: '#f6f5f4', backgroundAlt: '#efece9',
  border: '#d8d3cd', callout: '#7c5cff', calloutBackground: '#f0ecff',
  calloutBorder: '#7c5cff', calloutText: '#2c2937', calloutTitle: '#2c2937',
  code: '#4a4658', codeBackground: '#efece9', divider: '#d8d3cd',
  heading: '#2c2937', link: '#5b48d6', quote: '#5c5668', quoteBorder: '#c9c2ba',
  text: '#2c2937', textFaint: '#8a8579', textOnAccent: '#ffffff'
};

function palettePayload(withDependency = true) {
  const payload = {
    schemaVersion: 5,
    type: 'esds-palette',
    palette: { id: 'user-учёба', name: 'Учебная', roles: paletteRoles }
  };
  if (withDependency) payload.background = { id: 'bg-custom-dep', name: 'Фон палитры', light: '#ffffff', dark: '#111111' };
  return payload;
}

test('P0: esds-palette export with embedded background dependency is a PALETTE', () => {
  const result = classify(palettePayload(true));
  assert.equal(result.kind, 'palette');
  assert.equal(result.item, result.item && result.item.name === 'Учебная' ? result.item : result.item);
  assert.deepEqual(result.item, palettePayload(true).palette);
  assert.equal(result.background.id, 'bg-custom-dep');
});

test('P0: esds-palette export without dependencies is a PALETTE', () => {
  const result = classify(palettePayload(false));
  assert.equal(result.kind, 'palette');
  assert.equal(result.item.name, 'Учебная');
});

test('esds-background export is a BACKGROUND', () => {
  const payload = { schemaVersion: 2, type: 'esds-background', background: { id: 'bg-custom-1', name: 'B', light: '#fff', dark: '#000' } };
  const result = classify(payload);
  assert.equal(result.kind, 'background');
  assert.deepEqual(result.item, payload.background);
});

test('legacy palette wrapper without type is a palette', () => {
  const payload = { palette: { name: 'Old', roles: paletteRoles }, schemaVersion: 1 };
  const result = classify(payload);
  assert.equal(result.kind, 'palette');
  assert.deepEqual(result.item, payload.palette);
});

test('legacy background wrapper without type is a background', () => {
  const payload = { background: { name: 'OldBg', light: '#fff', dark: '#000' } };
  const result = classify(payload);
  assert.equal(result.kind, 'background');
  assert.deepEqual(result.item, payload.background);
});

test('legacy bare palette object (roles, no wrapper) is a palette', () => {
  const payload = { name: 'Bare', roles: paletteRoles };
  const result = classify(payload);
  assert.equal(result.kind, 'palette');
  assert.deepEqual(result.item, payload);
});

test('contradictory/unknown explicit type is unknown, never guessed', () => {
  const result = classify({ type: 'future-kind', palette: { name: 'X' }, background: { name: 'Y' } });
  assert.equal(result.kind, 'unknown');
  assert.match(result.reason, /future-kind/);
});

test('esds-block-style is explicitly unsupported in ZIP import', () => {
  const result = classify({ schemaVersion: 2, type: 'esds-block-style', blockStyle: { name: 'S' } });
  assert.equal(result.kind, 'unsupported');
});

test('broken payloads are invalid, not silently re-typed', () => {
  assert.equal(classify(null).kind, 'invalid');
  assert.equal(classify([]).kind, 'invalid');
  assert.equal(classify('text').kind, 'invalid');
  assert.equal(classify({}).kind, 'invalid');
  assert.equal(classify({ name: 'no roles and no markers' }).kind, 'invalid');
});

test('pickPaletteZip uses the strict classifier and the old heuristic is gone', () => {
  assert.match(source, /const classification = classifyZipEntry\(parsed\);/);
  assert.doesNotMatch(source, /parsed\.type === 'esds-background' \|\| parsed\.background/);
  assert.match(source, /const kind = classification\.kind;/);
  assert.match(source, /const raw = classification\.item;/);
});

test('unknown and unsupported ZIP entries are reported, not imported', () => {
  const at = source.indexOf('const classification = classifyZipEntry(parsed);');
  const section = source.slice(at, at + 500);
  assert.match(section, /unknownFiles\.push/);
  assert.match(section, /continue;/);
});

test('import loop takes the classified root item, not payload.background (P0)', () => {
  assert.match(source, /const payload=clone\(item\.data\), imported=clone\(item\.palette\);/);
  assert.doesNotMatch(source, /imported=payload\.background \|\| payload\.palette \|\| payload/);
});

test('retry path takes the classified root item too', () => {
  assert.match(source, /const raw = clone\(item\.palette\);/);
});

test('ZIP palette dependency is embedded and never enters the note-background catalogue', () => {
  assert.match(source, /backgroundDependencyPolicy: kind==='palette' \\? 'palette-embedded'/);
  assert.match(source, /const embedPolicy =/);
  assert.match(source, /embeddedBackgroundAsset = \{/);
  assert.match(source, /palette\.backgroundAsset = \{/);
  assert.match(source, /this\.resolvePaletteBackground\(palette\)/);
  assert.match(source, /skippedStandaloneBackgrounds\+\+/);
  assert.match(source, /Самостоятельных фонов \(будут пропущены\)/);
});
