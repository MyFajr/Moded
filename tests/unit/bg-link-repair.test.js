'use strict';
// TZ 4.1 BG-001..BG-008 / CAT-002: defaultBackground link repair and neutral fallback.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const Model = require('../../library-model');
const source = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');

function baseData(overrides = {}) {
  return {
    schemaVersion: 4,
    categories: {
      palettes: [{ id: 'cat-p', name: 'P', parentId: '', order: 0 }],
      backgrounds: [{ id: 'cat-b', name: 'B', parentId: '', order: 0 }],
      blockStyles: []
    },
    palettes: [], backgrounds: [], blockStyles: [], favoriteItems: [], favorites: [], recent: [],
    ...overrides
  };
}

test('repairPaletteBackgroundLinks repoints broken links at a built-in background', () => {
  const data = baseData({ backgrounds: [{ id: 'bg-01' }, { id: 'bg-02' }], palettes: [{ id: 'p1', name: 'P1', categoryId: 'cat-p', defaultBackground: 'bg-gone' }] });
  const report = Model.repairPaletteBackgroundLinks(data, { builtinBackgroundIds: ['bg-01', 'bg-02'] });
  assert.equal(report.repaired, 1);
  assert.equal(data.palettes[0].defaultBackground, 'bg-01');
});

test('repairPaletteBackgroundLinks keeps valid links untouched and is idempotent', () => {
  const data = baseData({ backgrounds: [{ id: 'bg-02' }], palettes: [{ id: 'p1', categoryId: 'cat-p', defaultBackground: 'bg-02' }] });
  Model.repairPaletteBackgroundLinks(data, { builtinBackgroundIds: ['bg-01', 'bg-02'] });
  assert.equal(data.palettes[0].defaultBackground, 'bg-02');
  const again = Model.repairPaletteBackgroundLinks(data, { builtinBackgroundIds: ['bg-01', 'bg-02'] });
  assert.equal(again.repaired, 0);
});

test('repairPaletteBackgroundLinks removes the link when no background survives', () => {
  const data = baseData({ backgrounds: [], palettes: [{ id: 'p1', categoryId: 'cat-p', defaultBackground: 'bg-gone' }] });
  const report = Model.repairPaletteBackgroundLinks(data, { builtinBackgroundIds: ['bg-01'] });
  assert.equal(report.repaired, 1);
  assert.equal('defaultBackground' in data.palettes[0], false);
});

test('repairPaletteBackgroundLinks can exclude backgrounds that are being deleted right now', () => {
  const removed = new Set(['bg-01']);
  const data = baseData({ backgrounds: [{ id: 'bg-01' }, { id: 'bg-02' }], palettes: [{ id: 'p1', categoryId: 'cat-p', defaultBackground: 'bg-gone' }] });
  Model.repairPaletteBackgroundLinks(data, { builtinBackgroundIds: ['bg-01', 'bg-02'], excludeIds: removed });
  assert.equal(data.palettes[0].defaultBackground, 'bg-02');
});

test('deleteCategory(backgrounds, cascade+delete) repairs palette links (BG-001)', () => {
  const data = baseData({
    categories: {
      palettes: [{ id: 'cat-p', name: 'P', parentId: '', order: 0 }],
      backgrounds: [{ id: 'cat-b', name: 'B', parentId: '', order: 0 }, { id: 'cat-b2', name: 'B2', parentId: '', order: 10 }],
      blockStyles: []
    },
    palettes: [{ id: 'p1', categoryId: 'cat-p', category: 'P', defaultBackground: 'bg-user' }],
    backgrounds: [
      { id: 'bg-user', categoryId: 'cat-b', group: 'B', category: 'B' },
      { id: 'bg-builtin', categoryId: 'cat-b2', group: 'B2', category: 'B2' }
    ]
  });
  const outcome = Model.deleteCategory(data, 'backgrounds', 'cat-b', { items: 'delete', children: 'cascade', builtinBackgroundIds: ['bg-builtin'] });
  assert.ok(outcome.removedCategoryIds.includes('cat-b'));
  assert.deepEqual(data.backgrounds.map(bg => bg.id), ['bg-builtin']);
  assert.equal(data.palettes[0].defaultBackground, 'bg-builtin');
  assert.equal(Model.validateLibraryV4(data).valid, true);
});

test('fallback never resurrects a deleted default name (CAT-002)', () => {
  const data = baseData({
    categories: { palettes: [{ id: 'mine', name: 'Мои палитры', parentId: '', order: 0 }], backgrounds: [], blockStyles: [] },
    palettes: [{ id: 'p1', name: 'A', categoryId: 'mine', category: 'Мои палитры' }]
  });
  const outcome = Model.deleteCategory(data, 'palettes', 'mine', { items: 'move', children: 'promote' });
  assert.deepEqual(data.categories.palettes.map(node => node.name), ['Палитры без категории']);
  assert.equal(data.palettes[0].categoryId, outcome.fallbackCategoryId);
  assert.equal(data.palettes[0].category, 'Палитры без категории');
  assert.equal(Model.validateLibraryV4(data).valid, true);
});

test('legacy default root is still preferred when it survives (no orphan sprawl)', () => {
  const defaults = {
    palettes: [{ id: 'mine-p', name: 'Мои палитры', protected: true, order: 99 }],
    backgrounds: [{ id: 'mine-b', name: 'Мои фоны', protected: true, order: 99 }],
    blockStyles: [{ id: 'mine-s', name: 'Мои стили', protected: true, order: 99 }]
  };
  const migrated = Model.migrateLibraryToV4({
    schemaVersion: 3, categories: { palettes: [], backgrounds: [], blockStyles: [] },
    palettes: [{ id: 'p1', name: 'P' }], backgrounds: [], blockStyles: []
  }, defaults);
  assert.equal(migrated.data.palettes[0].categoryId, 'mine-p');
});

test('main.js wires the repair into bulk delete, single delete, category delete and normalization', () => {
  assert.match(source, /LibraryModel\.repairPaletteBackgroundLinks\(data, \{ builtinBackgroundIds: BUILTIN_BACKGROUND_IDS, excludeIds: removed \}\)/);
  assert.match(source, /if \(kind === 'background'\) LibraryModel\.repairPaletteBackgroundLinks\(data, \{ builtinBackgroundIds: BUILTIN_BACKGROUND_IDS, excludeIds: idSet \}\)/);
  assert.match(source, /LibraryModel\.repairPaletteBackgroundLinks\(lib, \{ builtinBackgroundIds: BUILTIN_BACKGROUND_IDS \}\)/);
  assert.match(source, /builtinBackgroundIds: categoryKind === 'backgrounds' \? BUILTIN_BACKGROUND_IDS : undefined/);
  assert.match(source, /const BUILTIN_BACKGROUND_IDS = BACKGROUNDS\.map\(bg => bg\.id\);/);
});

test('deleting the note-background category does not repair or remove a palette-owned embedded background', () => {
  const data = baseData({
    categories: {
      palettes: [{ id: 'cat-p', name: 'P', parentId: '', order: 0 }],
      backgrounds: [{ id: 'cat-b', name: 'Notes', parentId: '', order: 0 }],
      blockStyles: []
    },
    palettes: [{
      id: 'p-embedded',
      name: 'Embedded palette',
      categoryId: 'cat-p',
      category: 'P',
      defaultBackground: 'bg-embedded-p-1',
      backgroundAsset: {
        id: 'bg-embedded-p-1',
        name: 'Palette-only background',
        light: '#ffffff',
        dark: '#111111',
        source: 'embedded',
        embedded: true
      }
    }],
    backgrounds: [{ id: 'bg-note-1', name: 'Note background', categoryId: 'cat-b', group: 'Notes' }]
  });
  const result = Model.deleteCategory(data, 'backgrounds', 'cat-b', {
    items: 'delete',
    children: 'cascade',
    builtinBackgroundIds: []
  });
  assert.ok(result.removedCategoryIds.includes('cat-b'));
  assert.deepEqual(data.backgrounds, []);
  assert.equal(data.palettes[0].defaultBackground, 'bg-embedded-p-1');
  assert.equal(data.palettes[0].backgroundAsset.name, 'Palette-only background');
  assert.equal(Model.validateLibraryV4(data).valid, true);
});

test('deleting legacy note backgrounds detaches their assets into linked palettes instead of resetting them', () => {
  const data = baseData({
    categories: {
      palettes: [{ id: 'cat-p', name: 'P', parentId: '', order: 0 }],
      backgrounds: [{ id: 'cat-b', name: 'Notes', parentId: '', order: 0 }],
      blockStyles: []
    },
    palettes: [{
      id: 'legacy-palette',
      name: 'Legacy imported palette',
      categoryId: 'cat-p',
      category: 'P',
      defaultBackground: 'bg-legacy-note'
    }],
    backgrounds: [{
      id: 'bg-legacy-note',
      name: 'Old ZIP background',
      label: 'Old ZIP background',
      categoryId: 'cat-b',
      group: 'Notes',
      light: '#fefefe',
      dark: '#111111',
      textColor: '#222222',
      darkTextColor: '#eeeeee'
    }]
  });
  const result = Model.deleteCategory(data, 'backgrounds', 'cat-b', {
    items: 'delete',
    children: 'cascade',
    builtinBackgroundIds: []
  });
  const palette = data.palettes[0];
  assert.ok(result.removedCategoryIds.includes('cat-b'));
  assert.deepEqual(data.backgrounds, []);
  assert.equal(palette.defaultBackground, palette.backgroundAsset.id);
  assert.match(palette.backgroundAsset.id, /^bg-embedded-/);
  assert.equal(palette.backgroundAsset.name, 'Old ZIP background');
  assert.equal(palette.backgroundAsset.light, '#fefefe');
  assert.equal(palette.backgroundAsset.dark, '#111111');
  assert.equal(palette.backgroundAsset.source, 'embedded');
  assert.equal(palette.backgroundAsset.embedded, true);
  assert.equal(Model.validateLibraryV4(data).valid, true);
});

test('bulk removal can detach legacy palette background before filtering it from note backgrounds', () => {
  const data = baseData({
    palettes: [{
      id: 'legacy-bulk-palette',
      name: 'Legacy bulk palette',
      defaultBackground: 'bg-legacy-bulk'
    }],
    backgrounds: [{
      id: 'bg-legacy-bulk',
      name: 'Legacy bulk background',
      light: '#fafafa',
      dark: '#121212'
    }]
  });
  const result = Model.repairPaletteBackgroundLinks(data, {
    builtinBackgroundIds: [],
    excludeIds: new Set(['bg-legacy-bulk'])
  });
  data.backgrounds = data.backgrounds.filter(item => item.id !== 'bg-legacy-bulk');
  assert.equal(result.preservedAsEmbedded, 1);
  assert.equal(data.palettes[0].defaultBackground, data.palettes[0].backgroundAsset.id);
  assert.equal(data.palettes[0].backgroundAsset.name, 'Legacy bulk background');
  assert.deepEqual(data.backgrounds, []);
});
