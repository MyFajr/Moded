'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../library-model');
const fs = require('node:fs');
const path = require('node:path');
const mainSource = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const modelSource = fs.readFileSync(path.join(__dirname, '..', 'library-model.js'), 'utf8');

const defaults = {
  palettes: [
    { id: 'mine-p', name: 'Мои палитры', protected: true, order: 99 },
    { id: 'system-p', name: 'Стандарт', protected: true, order: 0 }
  ],
  backgrounds: [
    { id: 'mine-b', name: 'Мои фоны', protected: true, order: 99 },
    { id: 'system-b', name: 'Стандартные фоны', protected: true, order: 0 }
  ],
  blockStyles: [
    { id: 'mine-s', name: 'Мои стили', protected: true, order: 99 }
  ]
};

function library(overrides = {}) {
  const data = {
    schemaVersion: 4,
    categories: { palettes: [], backgrounds: [], blockStyles: [] },
    palettes: [], backgrounds: [], blockStyles: [],
    favoriteItems: [], favorites: [], recent: [],
    ...overrides
  };
  return Model.migrateLibraryToV4(data, defaults).data;
}

function category(data, kind, id) {
  return data.categories[kind].find(entry => entry.id === id);
}

test('migration assigns explicit root parentId and preserves an empty category', () => {
  const result = Model.migrateLibraryToV4({
    schemaVersion: 3,
    categories: { palettes: [{ id: 'empty', name: 'Empty' }], backgrounds: [], blockStyles: [] },
    palettes: [], backgrounds: [], blockStyles: []
  }, defaults);
  assert.equal(category(result.data, 'palettes', 'empty').parentId, '');
  assert.ok(category(result.data, 'palettes', 'empty'));
  assert.equal(Model.categoryCounts(result.data, 'palettes').aggregate.get('empty'), 0);
  assert.equal(result.data.schemaVersion, 4);
  assert.equal(Model.validateLibraryV4(result.data).valid, true);
});

test('migration assigns items by valid categoryId before legacy display name', () => {
  const result = Model.migrateLibraryToV4({
    schemaVersion: 3,
    categories: { palettes: [{ id: 'target', name: 'Correct' }, { id: 'other', name: 'Legacy' }], backgrounds: [], blockStyles: [] },
    palettes: [{ id: 'p1', name: 'Palette', category: 'Legacy', categoryId: 'target' }],
    backgrounds: [], blockStyles: []
  }, defaults);
  assert.equal(result.data.palettes[0].categoryId, 'target');
  assert.equal(result.data.palettes[0].category, 'Correct');
  assert.equal(result.report.assignedById, 1);
});

test('migration uses a unique legacy name when there is exactly one match', () => {
  const result = Model.migrateLibraryToV4({
    schemaVersion: 3,
    categories: { palettes: [{ id: 'unique', name: 'Unique' }], backgrounds: [], blockStyles: [] },
    palettes: [{ id: 'p1', name: 'Palette', category: 'Unique' }],
    backgrounds: [], blockStyles: []
  }, defaults);
  assert.equal(result.data.palettes[0].categoryId, 'unique');
  assert.equal(result.report.assignedByName, 1);
});

test('migration does not guess when a legacy category name is duplicated in separate branches', () => {
  const result = Model.migrateLibraryToV4({
    schemaVersion: 3,
    categories: { palettes: [
      { id: 'a', name: 'A' }, { id: 'b', name: 'B' },
      { id: 'a-shared', name: 'Shared', parentId: 'a' },
      { id: 'b-shared', name: 'Shared', parentId: 'b' }
    ], backgrounds: [], blockStyles: [] },
    palettes: [{ id: 'p1', name: 'Legacy palette', category: 'Shared' }],
    backgrounds: [], blockStyles: []
  }, defaults);
  const target = category(result.data, 'palettes', result.data.palettes[0].categoryId);
  assert.equal(target.name, 'Мои палитры');
  assert.equal(result.report.fallbackItems, 1);
  assert.ok(result.report.issues.some(issue => issue.type === 'orphan-item'));
  assert.equal(category(result.data, 'palettes', 'a-shared').name, 'Shared');
  assert.equal(category(result.data, 'palettes', 'b-shared').name, 'Shared');
});

test('migration resolves a legacy full category path', () => {
  const result = Model.migrateLibraryToV4({
    schemaVersion: 3,
    categories: { palettes: [
      { id: 'a', name: 'A' }, { id: 'b', name: 'B' },
      { id: 'shared-a', name: 'Shared', parentId: 'a' },
      { id: 'shared-b', name: 'Shared', parentId: 'b' }
    ], backgrounds: [], blockStyles: [] },
    palettes: [{ id: 'p1', name: 'P', category: 'Shared', categoryPath: ['B', 'Shared'] }],
    backgrounds: [], blockStyles: []
  }, defaults);
  assert.equal(result.data.palettes[0].categoryId, 'shared-b');
  assert.equal(result.report.assignedByPath, 1);
});

test('migration repairs dangling parents, self-parent and cycles without dropping nodes', () => {
  const result = Model.migrateLibraryToV4({
    schemaVersion: 3,
    categories: { palettes: [
      { id: 'orphan', name: 'Orphan', parentId: 'missing' },
      { id: 'self', name: 'Self', parentId: 'self' },
      { id: 'cycle-a', name: 'Cycle A', parentId: 'cycle-b' },
      { id: 'cycle-b', name: 'Cycle B', parentId: 'cycle-a' }
    ], backgrounds: [], blockStyles: [] },
    palettes: [], backgrounds: [], blockStyles: []
  }, defaults);
  for (const id of ['orphan', 'self', 'cycle-a', 'cycle-b']) assert.ok(category(result.data, 'palettes', id));
  assert.equal(Model.validateLibraryV4(result.data).valid, true);
  assert.ok(result.report.repairedParents >= 2);
});

test('migration is idempotent and keeps valid IDs', () => {
  const first = Model.migrateLibraryToV4({
    schemaVersion: 3,
    categories: { palettes: [{ id: 'stable', name: 'Stable' }], backgrounds: [], blockStyles: [] },
    palettes: [{ id: 'p1', name: 'P', category: 'Stable' }],
    backgrounds: [], blockStyles: []
  }, defaults).data;
  const second = Model.migrateLibraryToV4(first, defaults).data;
  assert.equal(second.categories.palettes.find(node => node.name === 'Stable').id, 'stable');
  assert.equal(second.palettes[0].categoryId, first.palettes[0].categoryId);
  assert.deepEqual(second, first);
});

test('createCategory makes a root node with parentId empty and an ID', () => {
  const data = library();
  const created = Model.createCategory(data, 'palettes', 'New root', '');
  assert.equal(created.parentId, '');
  assert.ok(created.id);
  assert.equal(category(data, 'palettes', created.id).name, 'New root');
});

test('createCategory validates parent and prevents duplicate siblings with a suggested name', () => {
  const data = library();
  const parent = Model.createCategory(data, 'palettes', 'Parent', '');
  Model.createCategory(data, 'palettes', 'Same', parent.id);
  assert.throws(() => Model.createCategory(data, 'palettes', 'Same', parent.id), error => {
    assert.equal(error.code, 'CATEGORY_NAME_EXISTS');
    assert.equal(error.suggestedName, 'Same (2)');
    return true;
  });
  assert.throws(() => Model.createCategory(data, 'palettes', 'No parent', 'missing'));
});

test('equal category names in different branches remain independent by ID', () => {
  const data = library();
  const a = Model.createCategory(data, 'palettes', 'Branch A');
  const b = Model.createCategory(data, 'palettes', 'Branch B');
  const aChild = Model.createCategory(data, 'palettes', 'Shared', a.id);
  const bChild = Model.createCategory(data, 'palettes', 'Shared', b.id);
  data.palettes.push(
    { id: 'p-a', name: 'A palette', categoryId: aChild.id, category: 'Shared' },
    { id: 'p-b', name: 'B palette', categoryId: bChild.id, category: 'Shared' }
  );
  assert.notEqual(aChild.id, bChild.id);
  assert.deepEqual(Model.pathOf(data, 'palettes', aChild.id), ['Branch A', 'Shared']);
  assert.deepEqual(Model.pathOf(data, 'palettes', bChild.id), ['Branch B', 'Shared']);
});

test('renaming a category changes only items assigned to its ID', () => {
  const data = library();
  const a = Model.createCategory(data, 'palettes', 'A');
  const b = Model.createCategory(data, 'palettes', 'B');
  const ac = Model.createCategory(data, 'palettes', 'Shared', a.id);
  const bc = Model.createCategory(data, 'palettes', 'Shared', b.id);
  data.palettes.push(
    { id: 'p1', name: 'one', categoryId: ac.id, category: 'Shared' },
    { id: 'p2', name: 'two', categoryId: bc.id, category: 'Shared' }
  );
  Model.renameCategory(data, 'palettes', ac.id, 'Renamed');
  assert.equal(data.palettes.find(item => item.id === 'p1').category, 'Renamed');
  assert.equal(data.palettes.find(item => item.id === 'p2').category, 'Shared');
  assert.equal(data.palettes.find(item => item.id === 'p2').categoryId, bc.id);
});

test('moving category rejects cycles and preserves child item IDs', () => {
  const data = library();
  const root = Model.createCategory(data, 'palettes', 'Root');
  const child = Model.createCategory(data, 'palettes', 'Child', root.id);
  const grandchild = Model.createCategory(data, 'palettes', 'Grandchild', child.id);
  assert.throws(() => Model.moveCategory(data, 'palettes', root.id, grandchild.id), /собственного поддерева/);
  const moved = Model.moveCategory(data, 'palettes', grandchild.id, '');
  assert.equal(moved.parentId, '');
});

test('deleting an empty category removes it and does not recreate it', () => {
  const data = library();
  const node = Model.createCategory(data, 'palettes', 'Empty');
  const result = Model.deleteCategory(data, 'palettes', node.id, { items: 'move', children: 'promote' });
  assert.ok(result.removedCategoryIds.includes(node.id));
  assert.equal(category(data, 'palettes', node.id), undefined);
  const normalizedAgain = Model.migrateLibraryToV4(data, defaults).data;
  assert.equal(category(normalizedAgain, 'palettes', node.id), undefined);
});

test('deleting a category with move policy moves only direct items to fallback and promotes children', () => {
  const data = library();
  const parent = Model.createCategory(data, 'palettes', 'Parent');
  const child = Model.createCategory(data, 'palettes', 'Child', parent.id);
  data.palettes.push(
    { id: 'direct', name: 'Direct', categoryId: parent.id, category: 'Parent' },
    { id: 'nested', name: 'Nested', categoryId: child.id, category: 'Child' }
  );
  const result = Model.deleteCategory(data, 'palettes', parent.id, { items: 'move', children: 'promote' });
  assert.equal(category(data, 'palettes', parent.id), undefined);
  assert.equal(category(data, 'palettes', child.id).parentId, '');
  assert.equal(data.palettes.find(item => item.id === 'direct').categoryId, result.fallbackCategoryId);
  assert.equal(data.palettes.find(item => item.id === 'nested').categoryId, child.id);
});

test('cascading deletion removes category subtree and its items, favorites and recents by ID', () => {
  const data = library({ favoriteItems: [
    { kind: 'palette', id: 'inside' }, { kind: 'palette', id: 'outside' }
  ], favorites: [{ id: 'inside' }, { id: 'outside' }], recent: [{ id: 'inside' }, { id: 'outside' }] });
  const parent = Model.createCategory(data, 'palettes', 'Parent');
  const child = Model.createCategory(data, 'palettes', 'Child', parent.id);
  const other = Model.createCategory(data, 'palettes', 'Other');
  data.palettes.push(
    { id: 'inside', name: 'Inside', categoryId: child.id, category: 'Child' },
    { id: 'outside', name: 'Outside', categoryId: other.id, category: 'Other' }
  );
  const result = Model.deleteCategory(data, 'palettes', parent.id, { items: 'delete', children: 'cascade' });
  assert.equal(result.deletedItems, 1);
  assert.deepEqual(data.palettes.map(item => item.id), ['outside']);
  assert.deepEqual(data.favoriteItems.map(item => item.id), ['outside']);
  assert.deepEqual(data.favorites.map(item => item.id), ['outside']);
  assert.deepEqual(data.recent.map(item => item.id), ['outside']);
  assert.equal(category(data, 'palettes', child.id), undefined);
});

test('deleting a category by ID never touches same-name items in another branch', () => {
  const data = library();
  const a = Model.createCategory(data, 'palettes', 'A');
  const b = Model.createCategory(data, 'palettes', 'B');
  const ac = Model.createCategory(data, 'palettes', 'Same', a.id);
  const bc = Model.createCategory(data, 'palettes', 'Same', b.id);
  data.palettes.push(
    { id: 'keep', name: 'Keep', categoryId: bc.id, category: 'Same' },
    { id: 'move', name: 'Move', categoryId: ac.id, category: 'Same' }
  );
  Model.deleteCategory(data, 'palettes', ac.id, { items: 'delete', children: 'cascade' });
  assert.deepEqual(data.palettes.map(item => item.id), ['keep']);
  assert.ok(category(data, 'palettes', bc.id));
});

test('default category is deletable by direct model call (no protection block)', () => {
  const data = library();
  const result = Model.deleteCategory(data, 'palettes', 'mine-p', { items: 'delete', children: 'cascade' });
  assert.ok(result.removedCategoryIds.includes('mine-p'));
  assert.equal(data.categories.palettes.find(node => node.id === 'mine-p'), undefined);
});

test('default category can be renamed and moved (no protection block)', () => {
  const data = library();
  const renamed = Model.renameCategory(data, 'palettes', 'mine-p', 'Renamed');
  assert.equal(renamed.name, 'Renamed');
  const moved = Model.moveCategory(data, 'palettes', 'mine-p', '');
  assert.equal(moved.parentId, '');
});

test('background delete cleans references and keeps unrelated backgrounds', () => {
  const data = library({ favoriteItems: [
    { kind: 'background', id: 'gone' }, { kind: 'background', id: 'keep' }
  ] });
  const category = Model.createCategory(data, 'backgrounds', 'Custom backgrounds');
  data.backgrounds.push(
    { id: 'gone', label: 'Gone', group: category.name, category: category.name, categoryId: category.id },
    { id: 'keep', label: 'Keep', group: 'Мои фоны', category: 'Мои фоны', categoryId: 'mine-b' }
  );
  Model.deleteCategory(data, 'backgrounds', category.id, { items: 'delete', children: 'cascade' });
  assert.deepEqual(data.backgrounds.map(item => item.id), ['keep']);
  assert.deepEqual(data.favoriteItems.map(item => item.id), ['keep']);
});

test('individual element deletion is independent from categories', () => {
  const data = library();
  const cat = Model.createCategory(data, 'backgrounds', 'Images');
  data.backgrounds.push({ id: 'bg-a', categoryId: cat.id, group: cat.name, category: cat.name });
  data.backgrounds = data.backgrounds.filter(item => item.id !== 'bg-a');
  assert.ok(category(data, 'backgrounds', cat.id));
  assert.equal(Model.categoryCounts(data, 'backgrounds').aggregate.get(cat.id), 0);
});

test('aggregate counts include all descendants exactly once', () => {
  const data = library();
  const root = Model.createCategory(data, 'palettes', 'Root');
  const child = Model.createCategory(data, 'palettes', 'Child', root.id);
  const grand = Model.createCategory(data, 'palettes', 'Grandchild', child.id);
  data.palettes.push(
    { id: 'a', categoryId: root.id },
    { id: 'b', categoryId: child.id },
    { id: 'c', categoryId: grand.id }
  );
  const counts = Model.categoryCounts(data, 'palettes');
  assert.equal(counts.direct.get(root.id), 1);
  assert.equal(counts.aggregate.get(root.id), 3);
  assert.equal(counts.aggregate.get(child.id), 2);
  assert.equal(counts.aggregate.get(grand.id), 1);
});


test('migration does not guess when category IDs are duplicated', () => {
  const result = Model.migrateLibraryToV4({
    schemaVersion: 3,
    categories: { palettes: [
      { id: 'dup', name: 'First', parentId: '' },
      { id: 'dup', name: 'Second', parentId: '' },
      { id: 'child', name: 'Child', parentId: 'dup' }
    ], backgrounds: [], blockStyles: [] },
    palettes: [{ id: 'p-ambiguous', name: 'Ambiguous', categoryId: 'dup' }]
  }, defaults);
  assert.notEqual(result.data.palettes[0].categoryId, 'dup');
  assert.equal(result.report.issues.some(issue => issue.type === 'ambiguous-item-category-id'), true);
  assert.equal(result.report.issues.some(issue => issue.type === 'ambiguous-parent-id'), true);
  assert.equal(Model.validateLibraryV4(result.data).valid, true);
});

test('migration remaps a user category colliding with a system ID and keeps its item attached', () => {
  const result = Model.migrateLibraryToV4({
    schemaVersion: 3,
    categories: { palettes: [
      { id: 'mine-p', name: 'My custom folder', parentId: '' },
      { id: 'child', name: 'Child', parentId: 'mine-p' }
    ], backgrounds: [], blockStyles: [] },
    palettes: [{ id: 'custom-item', name: 'Custom', categoryId: 'mine-p', category: 'My custom folder' }]
  }, defaults);
  const customRoot = result.data.categories.palettes.find(node => node.name === 'My custom folder');
  const customChild = result.data.categories.palettes.find(node => node.name === 'Child');
  const systemRoot = result.data.categories.palettes.find(node => node.id === 'mine-p');
  assert.ok(customRoot && customChild && systemRoot);
  assert.notEqual(customRoot.id, 'mine-p');
  assert.equal(customChild.parentId, customRoot.id);
  assert.equal(result.data.palettes[0].categoryId, customRoot.id);
});

test('moving a category into a parent that already has the same child name is rejected', () => {
  const data = library();
  const first = Model.createCategory(data, 'palettes', 'First');
  const second = Model.createCategory(data, 'palettes', 'Second');
  const childA = Model.createCategory(data, 'palettes', 'Shared', first.id);
  Model.createCategory(data, 'palettes', 'Shared', second.id);
  assert.throws(() => Model.moveCategory(data, 'palettes', childA.id, second.id), error => {
    assert.equal(error.code, 'CATEGORY_NAME_EXISTS');
    assert.equal(error.suggestedName, 'Shared (2)');
    return true;
  });
});

test('validator rejects items with missing categoryId and categories with dangling parentId', () => {
  const data = library();
  data.palettes.push({ id: 'missing-link', name: 'Bad' });
  const result = Model.validateLibraryV4(data);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(error => error.includes('categoryId')));
});

test('fallback categories are created for orphan items and all items have categoryId', () => {
  const result = Model.migrateLibraryToV4({
    schemaVersion: 3, categories: { palettes: [], backgrounds: [], blockStyles: [] },
    palettes: [{ id: 'p', name: 'P' }],
    backgrounds: [{ id: 'b', label: 'B' }],
    blockStyles: [{ id: 's', name: 'S' }]
  }, defaults);
  assert.equal(result.data.palettes[0].categoryId, 'mine-p');
  assert.equal(result.data.backgrounds[0].categoryId, 'mine-b');
  assert.equal(result.data.blockStyles[0].categoryId, 'mine-s');
  assert.equal(Model.validateLibraryV4(result.data).valid, true);
});


test('diagnostic command exports raw categories, environment, mismatch and tree statistics', () => {
  assert.match(mainSource, /ESDS: экспорт диагностики/);
  const diagnosticsStart = mainSource.indexOf('async exportLibraryDiagnostics()');
  const diagnosticsEnd = mainSource.indexOf('async exportLibrary()', diagnosticsStart);
  assert.notEqual(diagnosticsStart, -1);
  assert.notEqual(diagnosticsEnd, -1);
  const diagnosticsSource = mainSource.slice(diagnosticsStart, diagnosticsEnd);
  assert.match(diagnosticsSource, /const raw = await this\.loadData\(\)/);
  assert.match(diagnosticsSource, /includesRealNames:\s*includeNames/);
  assert.match(mainSource, /duplicateNamesAcrossBranches/);
  assert.match(mainSource, /displayNameMismatches/);
  assert.match(mainSource, /descendantOnlyCategories/);
  assert.match(mainSource, /reportSizeBytes/);
  assert.match(mainSource, /obsidianVersion/);
  assert.match(mainSource, /webView/);
  assert.match(mainSource, /order: Number\.isFinite\(Number\(node\?\.order\)\)/);
});


test('all user-facing favorites and application actions use verified library mutation results', () => {
  const actionBlocks = [
    mainSource.slice(mainSource.indexOf('async activateBlockStyle('), mainSource.indexOf('allPalettes()', mainSource.indexOf('async activateBlockStyle('))),
    mainSource.slice(mainSource.indexOf('async toggleItemFavorite('), mainSource.indexOf('renderFavoriteItems(parent)', mainSource.indexOf('async toggleItemFavorite(')))
  ];
  // Applying selected classes writes the active note's frontmatter, not the plugin library.
  const applySelectedStart = mainSource.indexOf('async applySelected()');
  assert.notEqual(applySelectedStart, -1);
  assert.match(mainSource.slice(applySelectedStart, applySelectedStart + 1800), /processFrontMatter/);
  for (const block of actionBlocks) {
    assert.match(block, /mutateLibrary\(/);
    assert.doesNotMatch(block, /saveUserLibrary\(/);
  }
  assert.match(mainSource, /Удаление из избранного[\s\S]{0,400}if \(!saved\) return;/);
  assert.match(mainSource, /Удаление сочетания из избранного[\s\S]{0,400}if \(saved\) this\.render\(\)/);
});

test('ZIP creation of a new destination is deferred and cancellation restores the pre-import snapshot', () => {
  assert.match(mainSource, /deferCreate: true/);
  assert.match(mainSource, /options\.deferCreate === true/);
  assert.match(mainSource, /if \(cancelled\) \{[\s\S]{0,500}this\.plugin\.userData = before/);
});

test('production main.js embeds the exact tested category model', () => {
  const prefix = 'const LibraryModel = (() => {';
  const start = mainSource.indexOf(prefix);
  assert.notEqual(start, -1);
  const end = mainSource.indexOf('})();', start);
  assert.notEqual(end, -1);
  const embedded = mainSource.slice(start + prefix.length, end).trim();
  let cleanModel = modelSource;
  const strictDirective = "'use strict';";
  if (cleanModel.startsWith(strictDirective)) cleanModel = cleanModel.slice(strictDirective.length).trimStart();
  const exportMarker = 'module.exports = ';
  const exportStart = cleanModel.lastIndexOf(exportMarker);
  assert.notEqual(exportStart, -1);
  const objectStart = cleanModel.indexOf('{', exportStart);
  const objectEnd = cleanModel.lastIndexOf('};');
  assert.ok(objectStart > exportStart && objectEnd > objectStart);
  cleanModel = cleanModel.slice(0, exportStart) + 'return ' + cleanModel.slice(objectStart, objectEnd + 1) + ';';
  assert.equal(embedded, cleanModel.trim());
  assert.equal(mainSource.includes("require('./library-model')"), false);
});;


test('category and item context menus are implemented and addressed by ID', () => {
  assert.match(mainSource, /  openItemMenu\(anchorEl, actions\) \{/);
  assert.match(mainSource, /  openCategoryMenu\(categoryKind, categoryId, anchorEl\) \{/);
  assert.match(mainSource, /  openPaletteCategoryMenu\(categoryId, anchorEl\) \{/);
  assert.doesNotMatch(mainSource, /this\.openCategoryMenu\('blockStyles', catName, categoryMenu\)/);
});

test('block styles gallery groups items by categoryId, not by display name', () => {
  const start = mainSource.indexOf('renderBlocksSection(');
  assert.notEqual(start, -1);
  const section = mainSource.slice(start, start + 6000);
  assert.match(section, /categoryIdForItem\('blockStyles', style\)/);
  assert.doesNotMatch(section, /const catName = style\.category/);
  assert.match(section, /openCategoryMenu\('blockStyles', categoryMeta\.id, categoryMenu\)/);
});

test('ZIP64 markers are rejected before multi-volume entry-count mismatch', () => {
  const start = mainSource.indexOf('async readPaletteZipEntries(buffer, options = {}) {');
  assert.notEqual(start, -1);
  const end = mainSource.indexOf('\n  async pickPaletteZip', start);
  const method = mainSource.slice(start, end);
  const zip64 = method.indexOf('if (count === 0xffff || entriesOnDisk === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {');
  const multi = method.indexOf('if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== count) {');
  assert.notEqual(zip64, -1);
  assert.notEqual(multi, -1);
  assert.ok(zip64 < multi);
});

test('openItemMenu cleans up listeners and supports Escape; openBlockStyleMenu reuses shared helper', () => {
  assert.match(mainSource, /dismissOpenMenu\s*\(/);
  assert.match(mainSource, /_esdsMenuCleanup/);
  assert.match(mainSource, /document\.removeEventListener\('pointerdown'/);
  assert.match(mainSource, /document\.removeEventListener\('keydown'/);
  assert.match(mainSource, /ev\.key === 'Escape'/);
  // openBlockStyleMenu must delegate to openItemMenu (no second independent listener path)
  const start = mainSource.indexOf('openBlockStyleMenu(block, anchorEl)');
  assert.notEqual(start, -1);
  const section = mainSource.slice(start, start + 2500);
  assert.match(section, /this\.openItemMenu\(anchorEl, actions\)/);
  assert.doesNotMatch(section, /document\.addEventListener\('pointerdown'/);
});

test('clipboard uses shared esdsCopyToClipboard helper with success-only feedback', () => {
  assert.match(mainSource, /async function esdsCopyToClipboard\(text\)/);
  assert.match(mainSource, /document\.execCommand && document\.execCommand\('copy'\)/);
  // ZIP report must use the helper, not bare navigator.clipboard?.writeText
  assert.match(mainSource, /data-esds-action':'zip\.report\.copy'/);
  assert.match(mainSource, /await esdsCopyToClipboard\(JSON\.stringify\(report/);
  assert.doesNotMatch(mainSource, /navigator\.clipboard\?\.writeText/);
  // Call sites should not claim success before the helper returns true
  assert.match(mainSource, /if \(await esdsCopyToClipboard/);
});

test('CategoryManagerModal order arrows are scoped to siblings by parentId', () => {
  assert.match(mainSource, /siblingsByParent/);
  assert.match(mainSource, /data-esds-action': 'category\.row\.move-up'/);
  assert.match(mainSource, /data-esds-action': 'category\.row\.move-down'/);
  // Must not use global list[index-1] without sibling grouping
  assert.doesNotMatch(mainSource, /siblingId = list\[index - 1\]\.id/);
  assert.doesNotMatch(mainSource, /siblingId = list\[index \+ 1\]\.id/);
});

test('studio modal dismisses open menu on close', () => {
  const start = mainSource.indexOf('onClose() {\n    if (this.plugin.activeStudioModal === this)');
  assert.notEqual(start, -1);
  const section = mainSource.slice(start, start + 400);
  assert.match(section, /dismissOpenMenu/);
});

test('esdsRunBusy helper guards double-click and restores button state', () => {
  assert.match(mainSource, /async function esdsRunBusy\(button, options, action\)/);
  assert.match(mainSource, /dataset\.esdsBusy === '1'/);
  assert.match(mainSource, /data-esds-action': 'studio\.apply-note'/);
  assert.match(mainSource, /data-esds-action': 'studio\.reset-default'/);
  assert.match(mainSource, /data-esds-action': 'studio\.remove-design'/);
  assert.match(mainSource, /data-esds-action': 'palette\.save'/);
  assert.match(mainSource, /data-esds-action': 'background\.save'/);
  assert.match(mainSource, /esdsRunBusy\(apply/);
  assert.match(mainSource, /esdsRunBusy\(save/);
});

test('bulk palette move from categories uses direct categoryId membership only', () => {
  assert.match(mainSource, /data-esds-action': 'palette\.bulk\.move-from-categories'/);
  assert.match(mainSource, /sourceIds\.has\(this\.categoryIdForItem\('palettes', item\)\)/);
  assert.match(mainSource, /без вложенных подкатегорий/);
});

test('library and palette bulk actions use esdsRunBusy and data-esds-action', () => {
  assert.match(mainSource, /data-esds-action': 'library\.bulk\.move'/);
  assert.match(mainSource, /data-esds-action': 'library\.bulk\.delete'/);
  assert.match(mainSource, /data-esds-action': 'palette\.bulk\.move'/);
  assert.match(mainSource, /data-esds-action': 'palette\.bulk\.delete'/);
  assert.match(mainSource, /data-esds-action': 'background\.bulk\.move'/);
  assert.match(mainSource, /data-esds-action': 'background\.bulk\.delete'/);
  assert.match(mainSource, /data-esds-action': 'zip\.preview\.continue'/);
  assert.match(mainSource, /data-esds-action': 'category\.delete-preserve-items'/);
  assert.match(mainSource, /esdsRunBusy\(move/);
  assert.match(mainSource, /esdsRunBusy\(remove/);
});

test('openStudio reuses a single active studio modal instance', () => {
  const start = mainSource.indexOf('openStudio() {');
  assert.notEqual(start, -1);
  const section = mainSource.slice(start, start + 800);
  assert.match(section, /activeStudioModal/);
  assert.match(section, /modalEl\.isConnected/);
  assert.match(mainSource, /data-esds-action': 'studio\.random'/);
  assert.match(mainSource, /data-esds-action': 'studio\.open-library'/);
});

test('sibling order swap only affects same parentId nodes in model data', () => {
  const data = library({
    categories: {
      palettes: [
        { id: 'a', name: 'A', parentId: '', order: 0 },
        { id: 'b', name: 'B', parentId: '', order: 1 },
        { id: 'a1', name: 'A1', parentId: 'a', order: 0 },
        { id: 'a2', name: 'A2', parentId: 'a', order: 1 },
        { id: 'b1', name: 'B1', parentId: 'b', order: 0 }
      ],
      backgrounds: [],
      blockStyles: []
    }
  });
  const nodes = data.categories.palettes;
  const byParent = new Map();
  for (const cat of nodes) {
    const pid = cat.parentId || '';
    if (!byParent.has(pid)) byParent.set(pid, []);
    byParent.get(pid).push(cat);
  }
  for (const siblings of byParent.values()) siblings.sort((a, b) => (a.order || 0) - (b.order || 0));
  const aSiblings = byParent.get('a');
  assert.equal(aSiblings.length, 2);
  assert.equal(aSiblings[0].id, 'a1');
  assert.equal(aSiblings[1].id, 'a2');
  // swap a2 with a1
  const tmp = aSiblings[0].order; aSiblings[0].order = aSiblings[1].order; aSiblings[1].order = tmp;
  aSiblings.sort((a, b) => (a.order || 0) - (b.order || 0));
  assert.equal(aSiblings[0].id, 'a2');
  assert.equal(aSiblings[1].id, 'a1');
  // B branch untouched
  assert.equal(byParent.get('b')[0].id, 'b1');
  assert.equal(byParent.get('')[0].id, 'a');
});

test('LibraryModel.swapCategoryOrder swaps only same-parent siblings', () => {
  const data = library({
    categories: {
      palettes: [
        { id: 'a', name: 'A', parentId: '', order: 0 },
        { id: 'b', name: 'B', parentId: '', order: 1 },
        { id: 'a1', name: 'A1', parentId: 'a', order: 10 },
        { id: 'a2', name: 'A2', parentId: 'a', order: 20 }
      ],
      backgrounds: [],
      blockStyles: []
    }
  });
  Model.swapCategoryOrder(data, 'palettes', 'a2', 'a1');
  const a1 = data.categories.palettes.find(c => c.id === 'a1');
  const a2 = data.categories.palettes.find(c => c.id === 'a2');
  assert.equal(a1.order, 20);
  assert.equal(a2.order, 10);
  assert.throws(() => Model.swapCategoryOrder(data, 'palettes', 'a1', 'b'), /same parentId/);
});
