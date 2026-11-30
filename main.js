const { Plugin, Modal, Notice, parseYaml } = require('obsidian');
const LibraryModel = (() => {function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function slug(value) {
  const result = String(value || '').normalize('NFKD').toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return result || 'category';
}

function uniqueId(base, used) {
  const clean = slug(base);
  let candidate = clean;
  let suffix = 2;
  while (used.has(candidate)) candidate = clean + '-' + suffix++;
  used.add(candidate);
  return candidate;
}

function categoryArray(data, kind) {
  if (!data.categories || typeof data.categories !== 'object') data.categories = {};
  if (!Array.isArray(data.categories[kind])) data.categories[kind] = [];
  return data.categories[kind];
}

function itemKeyFor(kind) {
  return kind === 'palettes' ? 'palettes' : kind === 'backgrounds' ? 'backgrounds' : 'blockStyles';
}

function displayFieldFor(kind) {
  return kind === 'backgrounds' ? 'group' : 'category';
}

function fallbackNameFor(kind) {
  return kind === 'backgrounds' ? 'Мои фоны' : kind === 'palettes' ? 'Мои палитры' : 'Мои стили';
}

// TZ 4.1 (BG-001..BG-008): repairs palette.defaultBackground links that point at
// backgrounds which no longer exist. Prefers a stable built-in background over
// whichever background happened to be selected last; removes the link when no
// background survives at all.
function repairPaletteBackgroundLinks(data, options = {}) {
  const allBackgrounds = Array.isArray(data.backgrounds) ? data.backgrounds : [];
  const excludedIds = options.excludeIds instanceof Set
    ? new Set([...options.excludeIds].map(id => String(id)))
    : new Set();
  const backgroundIds = new Set(allBackgrounds
    .map(item => String((item && item.id) || '')).filter(Boolean));
  for (const excluded of excludedIds) backgroundIds.delete(excluded);
  const builtinIds = Array.isArray(options.builtinBackgroundIds)
    ? options.builtinBackgroundIds.map(id => String(id)).filter(id => backgroundIds.has(id))
    : [];
  const firstSurvivor = backgroundIds.size ? backgroundIds.values().next().value : null;
  const palettes = Array.isArray(data.palettes) ? data.palettes : [];
  const usedEmbeddedIds = new Set([
    ...allBackgrounds.map(item => String((item && item.id) || '')).filter(Boolean),
    ...palettes.map(item => item && item.backgroundAsset && String(item.backgroundAsset.id || '')).filter(Boolean),
    ...(Array.isArray(options.builtinBackgroundIds) ? options.builtinBackgroundIds.map(id => String(id)) : [])
  ]);
  let repaired = 0;
  let preservedAsEmbedded = 0;
  for (const item of palettes) {
    if (!item || typeof item !== 'object') continue;
    // Palette-owned assets are independent from the global note-background library.
    if (item.backgroundAsset && typeof item.backgroundAsset === 'object' && (item.backgroundAsset.light || item.backgroundAsset.dark)) continue;
    if (typeof item.defaultBackground !== 'string' || !item.defaultBackground) continue;
    if (backgroundIds.has(item.defaultBackground)) continue;

    // Legacy ZIP imports linked a palette to a global note background. When that
    // background is being deleted, detach a copy into the palette before removal.
    const removedBackground = excludedIds.has(item.defaultBackground)
      ? allBackgrounds.find(background => background && String(background.id || '') === item.defaultBackground)
      : null;
    if (removedBackground && typeof removedBackground.light === 'string' && removedBackground.light) {
      const embeddedId = uniqueId('bg-embedded-' + slug(item.id || item.name || removedBackground.id), usedEmbeddedIds);
      const label = String(removedBackground.name || removedBackground.label || 'Встроенный фон палитры');
      item.backgroundAsset = {
        ...clone(removedBackground),
        id: embeddedId,
        name: label,
        label,
        source: 'embedded',
        embedded: true,
        createdAt: removedBackground.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      item.defaultBackground = embeddedId;
      repaired++;
      preservedAsEmbedded++;
      continue;
    }

    const replacement = builtinIds.length ? builtinIds[0] : firstSurvivor;
    if (replacement) item.defaultBackground = replacement; else delete item.defaultBackground;
    repaired++;
  }
  return {
    repaired,
    preservedAsEmbedded,
    replacementId: builtinIds.length ? builtinIds[0] : firstSurvivor
  };
}

function pathOf(data, kind, id) {
  const list = categoryArray(data, kind);
  const byId = new Map(list.map(node => [node.id, node]));
  let node = byId.get(id);
  const path = [];
  const seen = new Set();
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    path.unshift(node.name);
    node = node.parentId ? byId.get(node.parentId) : null;
  }
  return path;
}

function descendantIds(data, kind, id) {
  const list = categoryArray(data, kind);
  const ids = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of list) {
      if (!ids.has(node.id) && ids.has(node.parentId || '')) {
        ids.add(node.id);
        changed = true;
      }
    }
  }
  return ids;
}

function makeFallback(data, kind, excludeIds = null) {
  const list = categoryArray(data, kind);
  const excluded = excludeIds instanceof Set ? excludeIds : new Set();
  // Never return a category that this very operation is about to delete,
  // otherwise items are moved into the doomed node and left dangling.
  // TZ 4.1 (CAT-002): the fallback must not resurrect a category the user just
  // deleted: prefer an existing neutral node, then the legacy default root, and
  // only create a fresh neutral node when neither survives.
  const neutralName = kind === 'backgrounds' ? 'Фоны без категории' : kind === 'palettes' ? 'Палитры без категории' : 'Стили без категории';
  const neutral = list.find(node => node.name === neutralName && !node.parentId && !excluded.has(node.id));
  if (neutral) return neutral;
  const legacyName = fallbackNameFor(kind);
  const legacyRoot = list.find(node => node.name === legacyName && !node.parentId && !excluded.has(node.id));
  if (legacyRoot) return legacyRoot;
  const ids = new Set(list.map(node => node.id));
  const createdAt = new Date().toISOString();
  const node = {
    id: uniqueId(neutralName, ids),
    name: neutralName,
    order: list.length * 10,
    protected: false,
    parentId: '',
    createdAt,
    updatedAt: createdAt
  };
  list.push(node);
  return node;
}

function resolveLegacyCategory(data, kind, item) {
  const list = categoryArray(data, kind);
  const rawPath = Array.isArray(item.categoryPath) ? item.categoryPath
    : typeof item.categoryPath === 'string' ? item.categoryPath.split('/')
    : typeof item.categoryPathText === 'string' ? item.categoryPathText.split('/') : null;
  if (rawPath && rawPath.length) {
    const parts = rawPath.map(part => String(part || '').trim()).filter(Boolean);
    let parentId = '';
    let current = null;
    for (const part of parts) {
      const matches = list.filter(node => node.name.toLocaleLowerCase() === part.toLocaleLowerCase()
        && (node.parentId || '') === parentId);
      if (matches.length !== 1) { current = null; break; }
      current = matches[0];
      parentId = current.id;
    }
    if (current && parts.length) return current;
  }
  const field = displayFieldFor(kind);
  const legacyName = String(kind === 'backgrounds'
    ? (item.group || item.category || '')
    : (item.category || item.group || '')).trim();
  if (!legacyName) return null;
  const matches = list.filter(node => node.name.toLocaleLowerCase() === legacyName.toLocaleLowerCase());
  return matches.length === 1 ? matches[0] : null;
}

function validateLibraryV4(data) {
  const errors = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { valid: false, errors: ['Library must be an object.'] };
  if (Number(data.schemaVersion) !== 4) errors.push('schemaVersion must equal 4.');
  for (const kind of ['palettes', 'backgrounds', 'blockStyles']) {
    const categories = data.categories && data.categories[kind];
    const items = data[itemKeyFor(kind)];
    if (!Array.isArray(categories)) { errors.push(kind + ': categories must be an array.'); continue; }
    if (!Array.isArray(items)) { errors.push(kind + ': items must be an array.'); continue; }
    const ids = new Set();
    for (const node of categories) {
      if (!node || typeof node.id !== 'string' || !node.id) { errors.push(kind + ': category without ID.'); continue; }
      if (ids.has(node.id)) errors.push(kind + ': duplicate category ID ' + node.id + '.');
      ids.add(node.id);
      if (typeof node.name !== 'string' || !node.name.trim()) errors.push(kind + ': category without name ' + node.id + '.');
      if (typeof node.parentId !== 'string') errors.push(kind + ': category parentId must be a string ' + node.id + '.');
    }
    for (const node of categories) {
      if (!node || !node.id) continue;
      if (node.parentId && !ids.has(node.parentId)) errors.push(kind + ': dangling parentId ' + node.parentId + ' on ' + node.id + '.');
      if (node.parentId === node.id) errors.push(kind + ': self-parent ' + node.id + '.');
      const seen = new Set([node.id]);
      let cursor = node;
      while (cursor && cursor.parentId) {
        if (seen.has(cursor.parentId)) { errors.push(kind + ': category cycle at ' + node.id + '.'); break; }
        seen.add(cursor.parentId);
        cursor = categories.find(entry => entry && entry.id === cursor.parentId);
      }
    }
    for (const item of items) {
      if (!item || typeof item !== 'object') { errors.push(kind + ': invalid item.'); continue; }
      if (typeof item.categoryId !== 'string' || !ids.has(item.categoryId)) {
        errors.push(kind + ': item ' + String(item.id || item.name || '?') + ' has missing or dangling categoryId.');
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

function migrateLibraryToV4(rawData, defaultCategories = {}) {
  const source = rawData && typeof rawData === 'object' && !Array.isArray(rawData) ? clone(rawData) : {};
  const data = source;
  const report = { changed: Number(source.schemaVersion || 1) < 4, schemaFrom: Number(source.schemaVersion || 1), issues: [], assignedById: 0, assignedByPath: 0, assignedByName: 0, fallbackItems: 0, repairedParents: 0 };
  for (const key of ['palettes', 'backgrounds', 'blockStyles', 'favorites', 'favoriteItems', 'recent']) {
    if (!Array.isArray(data[key])) data[key] = [];
  }
  if (!data.categories || typeof data.categories !== 'object') data.categories = {};
  const categoryIdRemaps = {};
  const categoryIdFrequencies = {};
  for (const kind of ['palettes', 'backgrounds', 'blockStyles']) {
    const raw = Array.isArray(data.categories[kind]) ? data.categories[kind] : [];
    const seenIds = new Set();
    const idFrequency = new Map();
    for (const node of raw) if (node && node.id) idFrequency.set(String(node.id), (idFrequency.get(String(node.id)) || 0) + 1);
    categoryIdFrequencies[kind] = idFrequency;
    const normalized = [];
    raw.forEach((value, index) => {
      const node = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
      const name = String(node.name || ('Категория ' + (index + 1))).trim();
      const originalId = String(node.id || '');
      let id;
      if (originalId && !seenIds.has(originalId)) {
        id = originalId;
        seenIds.add(id);
      } else {
        id = uniqueId(originalId || name, seenIds);
      }
      if (originalId && idFrequency.get(originalId) === 1 && id !== originalId) {
        categoryIdRemaps[kind + ':' + originalId] = id;
      }
      if (originalId && id !== originalId) report.issues.push({ type: 'duplicate-category-id', kind, oldId: originalId, newId: id, name });
      normalized.push({ ...node, id, name, order: Number.isFinite(Number(node.order)) ? Number(node.order) : index * 10,
        protected: node.protected === true, parentId: typeof node.parentId === 'string' ? node.parentId : '',
        createdAt: typeof node.createdAt === 'string' && node.createdAt ? node.createdAt : new Date().toISOString(),
        updatedAt: typeof node.updatedAt === 'string' && node.updatedAt ? node.updatedAt
          : (typeof node.createdAt === 'string' && node.createdAt ? node.createdAt : new Date().toISOString()) });
    });
    const defaults = Array.isArray(defaultCategories[kind]) ? defaultCategories[kind] : [];
    // Tombstones: defaults the user explicitly deleted must not be resurrected by
    // repeated migrations/normalization (data.deletedDefaults[kind] holds their ids).
    const deletedDefaults = data.deletedDefaults && typeof data.deletedDefaults === 'object' && Array.isArray(data.deletedDefaults[kind]) ? data.deletedDefaults[kind].map(String) : [];
    for (const def of defaults) {
      if (deletedDefaults.includes(String(def.id))) continue;
      const exactDefault = normalized.some(node => node.id === def.id && node.name === def.name && !node.parentId);
      const sameNamedRoot = normalized.some(node => node.name.toLocaleLowerCase() === String(def.name).toLocaleLowerCase() && !node.parentId);
      if (exactDefault || sameNamedRoot) continue;
      const collision = normalized.find(node => node.id === def.id);
      if (collision) {
        const oldId = collision.id;
        const occupied = new Set(normalized.filter(node => node !== collision).map(node => node.id));
        const replacementId = uniqueId(String(collision.name || 'custom') + '-custom', occupied);
        collision.id = replacementId;
        if (idFrequency.get(oldId) === 1) categoryIdRemaps[kind + ':' + oldId] = replacementId;
        else report.issues.push({ type: 'ambiguous-default-id-collision', kind, oldId, replacementId, name: collision.name });
      }
      const usedIds = new Set(normalized.map(node => node.id));
      let id = String(def.id || uniqueId(def.name, usedIds));
      if (usedIds.has(id)) id = uniqueId(id, usedIds); else usedIds.add(id);
      const createdAt = new Date().toISOString();
      normalized.push({ ...clone(def), id, parentId: '', protected: true, createdAt, updatedAt: createdAt });
    }
    const ids = new Set(normalized.map(node => node.id));
    const byId = new Map(normalized.map(node => [node.id, node]));
    for (const node of normalized) {
      const originalParent = node.parentId;
      if (originalParent && idFrequency.get(originalParent) > 1) {
        report.issues.push({ type: 'ambiguous-parent-id', kind, id: node.id, parentId: originalParent });
        node.parentId = '';
      } else if (originalParent && categoryIdRemaps[kind + ':' + originalParent]) {
        node.parentId = categoryIdRemaps[kind + ':' + originalParent];
      }
      if (node.parentId && (!ids.has(node.parentId) || node.parentId === node.id)) {
        report.issues.push({ type: 'orphan-parent', kind, id: node.id, parentId: node.parentId });
        node.parentId = '';
        report.repairedParents++;
      }
    }
    // Break parent cycles deterministically without dropping nodes.
    for (const node of normalized) {
      const seen = new Set([node.id]);
      let cursor = node;
      let cycle = false;
      while (cursor && cursor.parentId && byId.has(cursor.parentId)) {
        if (seen.has(cursor.parentId)) { cycle = true; break; }
        seen.add(cursor.parentId);
        cursor = byId.get(cursor.parentId);
      }
      if (cycle) {
        report.issues.push({ type: 'category-cycle', kind, id: node.id });
        node.parentId = '';
        report.repairedParents++;
      }
    }
    data.categories[kind] = normalized;
  }

  for (const kind of ['palettes', 'backgrounds', 'blockStyles']) {
    const categories = categoryArray(data, kind);
    const byId = new Map(categories.map(node => [node.id, node]));
    const fallback = makeFallback(data, kind);
    const items = Array.isArray(data[itemKeyFor(kind)]) ? data[itemKeyFor(kind)] : [];
    const idFrequency = categoryIdFrequencies[kind] || new Map();
    for (const item of items) {
      const oldId = typeof item.categoryId === 'string' ? item.categoryId : '';
      const ambiguousOldId = !!oldId && idFrequency.get(oldId) > 1;
      let target = oldId && !ambiguousOldId && !categoryIdRemaps[kind + ':' + oldId] ? byId.get(oldId) : null;
      if (target) report.assignedById++;
      if (!target && oldId && !ambiguousOldId) {
        const remapped = categoryIdRemaps[kind + ':' + oldId];
        if (remapped) target = byId.get(remapped);
      }
      if (ambiguousOldId) report.issues.push({ type: 'ambiguous-item-category-id', kind, itemId: String(item.id || ''), categoryId: oldId });
      if (!target) {
        const path = Array.isArray(item.categoryPath) || typeof item.categoryPath === 'string' || typeof item.categoryPathText === 'string';
        target = resolveLegacyCategory(data, kind, item);
        if (target && path) report.assignedByPath++;
        else if (target) report.assignedByName++;
      }
      if (!target) {
        target = fallback;
        report.fallbackItems++;
        report.issues.push({ type: 'orphan-item', kind, itemId: String(item.id || ''), name: String(item.name || item.label || '') });
      }
      item.categoryId = target.id;
      const field = displayFieldFor(kind);
      if (kind === 'backgrounds') {
        item.group = target.name;
        item.category = target.name;
      } else {
        item.category = target.name;
      }
      if (typeof item.createdAt !== 'string' || !item.createdAt) item.createdAt = new Date().toISOString();
      if (typeof item.updatedAt !== 'string' || !item.updatedAt) item.updatedAt = item.createdAt;
      delete item.categoryPath;
      delete item.categoryPathText;
    }
  }
  data.schemaVersion = 4;
  data.libraryRevision = Number.isSafeInteger(data.libraryRevision) ? data.libraryRevision : 0;
  const validation = validateLibraryV4(data);
  if (!validation.valid) {
    const error = new Error('Library migration to schema 4 failed: ' + validation.errors.join(' '));
    error.validationErrors = validation.errors;
    error.report = report;
    throw error;
  }
  return { data, report, changed: report.changed || JSON.stringify(rawData || {}) !== JSON.stringify(data) };
}

function createCategory(data, kind, requestedName, parentId = '') {
  const name = String(requestedName || '').trim();
  if (!name) throw new Error('Название категории не может быть пустым.');
  const list = categoryArray(data, kind);
  const parent = parentId ? list.find(node => node.id === parentId) : null;
  if (parentId && !parent) throw new Error('Родительская категория не найдена.');
  const key = name.toLocaleLowerCase();
  if (list.some(node => (node.parentId || '') === (parentId || '') && node.name.toLocaleLowerCase() === key)) {
    const error = new Error('Категория с таким именем уже существует на этом уровне.');
    error.code = 'CATEGORY_NAME_EXISTS';
    error.suggestedName = suggestUniqueName(name, list.filter(node => (node.parentId || '') === (parentId || '')).map(node => node.name));
    throw error;
  }
  const ids = new Set(list.map(node => node.id));
  const createdAt = new Date().toISOString();
  const category = { id: uniqueId(name, ids), name, order: list.filter(node => (node.parentId || '') === (parentId || '')).length * 10, protected: false, parentId: parentId || '', createdAt, updatedAt: createdAt };
  list.push(category);
  return clone(category);
}

function suggestUniqueName(name, names) {
  const used = new Set(names.map(value => String(value).toLocaleLowerCase()));
  if (!used.has(name.toLocaleLowerCase())) return name;
  let suffix = 2;
  while (used.has((name + ' (' + suffix + ')').toLocaleLowerCase())) suffix++;
  return name + ' (' + suffix + ')';
}

function renameCategory(data, kind, id, requestedName) {
  const list = categoryArray(data, kind);
  const node = list.find(item => item.id === id);
  if (!node) throw new Error('Категория не найдена.');
  const name = String(requestedName || '').trim();
  if (!name) throw new Error('Название категории не может быть пустым.');
  const siblingNames = list.filter(item => item.id !== id && (item.parentId || '') === (node.parentId || '')).map(item => item.name);
  if (siblingNames.some(value => value.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    const error = new Error('Категория с таким именем уже существует у этого родителя.');
    error.code = 'CATEGORY_NAME_EXISTS';
    error.suggestedName = suggestUniqueName(name, siblingNames);
    throw error;
  }
  node.name = name;
  node.updatedAt = new Date().toISOString();
  const key = displayFieldFor(kind);
  for (const item of data[itemKeyFor(kind)] || []) {
    if (item.categoryId !== id) continue;
    if (kind === 'backgrounds') { item.group = name; item.category = name; }
    else item[key] = name;
  }
  return clone(node);
}

function moveCategory(data, kind, id, newParentId = '') {
  const list = categoryArray(data, kind);
  const node = list.find(item => item.id === id);
  if (!node) throw new Error('Категория не найдена.');
  if (newParentId && !list.some(item => item.id === newParentId)) throw new Error('Целевая родительская категория не найдена.');
  if (newParentId && descendantIds(data, kind, id).has(newParentId)) throw new Error('Нельзя переместить категорию внутрь собственного поддерева.');
  const sibling = list.find(item => item.id !== id && (item.parentId || '') === (newParentId || '')
    && item.name.toLocaleLowerCase() === node.name.toLocaleLowerCase());
  if (sibling) {
    const error = new Error('В целевой папке уже есть категория с таким именем.');
    error.code = 'CATEGORY_NAME_EXISTS';
    error.suggestedName = suggestUniqueName(node.name, list.filter(item => (item.parentId || '') === (newParentId || '')).map(item => item.name));
    throw error;
  }
  node.parentId = newParentId || '';
  node.updatedAt = new Date().toISOString();
  return clone(node);
}

function deleteCategory(data, kind, id, options = {}) {
  const list = categoryArray(data, kind);
  const node = list.find(item => item.id === id);
  if (!node) throw new Error('Категория не найдена.');
  const itemKey = itemKeyFor(kind);
  const field = displayFieldFor(kind);
  const subtree = descendantIds(data, kind, id);
  const childPolicy = options.children || 'promote';
  const itemPolicy = options.items || 'move';
  if (!['promote', 'cascade'].includes(childPolicy)) throw new Error('Неизвестная политика подкатегорий.');
  if (!['move', 'delete'].includes(itemPolicy)) throw new Error('Неизвестная политика элементов.');
  const fallback = itemPolicy === 'move' ? makeFallback(data, kind, subtree) : null;
  const affected = (data[itemKey] || []).filter(item => subtree.has(item.categoryId));
  if (itemPolicy === 'delete') {
    const removedIds = new Set(affected.map(item => item.id));
    if (kind === 'backgrounds') {
      // Preserve backgrounds used by palettes before deleting their legacy global records.
      repairPaletteBackgroundLinks(data, { builtinBackgroundIds: options.builtinBackgroundIds || [], excludeIds: removedIds });
    }
    data[itemKey] = (data[itemKey] || []).filter(item => !removedIds.has(item.id));
    data.favoriteItems = (data.favoriteItems || []).filter(ref => !(ref && ref.kind === (kind === 'palettes' ? 'palette' : kind === 'backgrounds' ? 'background' : 'blockStyle') && removedIds.has(ref.id)));
    data.favorites = (data.favorites || []).filter(ref => !(ref && removedIds.has(ref.id)));
    data.recent = (data.recent || []).filter(ref => !(ref && removedIds.has(ref.id)));
  } else {
    for (const item of affected) {
      const shouldMove = childPolicy === 'cascade' || item.categoryId === id;
      if (!shouldMove) continue;
      item.categoryId = fallback.id;
      if (kind === 'backgrounds') { item.group = fallback.name; item.category = fallback.name; }
      else item[field] = fallback.name;
    }
  }
  const removedCategoryIds = childPolicy === 'cascade' ? subtree : new Set([id]);
  if (childPolicy === 'promote') {
    for (const child of list) if (child.parentId === id) child.parentId = node.parentId || '';
  }
  data.categories[kind] = list.filter(category => !removedCategoryIds.has(category.id));
  if (kind === 'backgrounds' && itemPolicy === 'delete' && Array.isArray(options.builtinBackgroundIds)) {
    // TZ 4.1 (BG-001): deleting backgrounds must not leave palettes with a
    // dangling defaultBackground link.
    repairPaletteBackgroundLinks(data, { builtinBackgroundIds: options.builtinBackgroundIds });
  }
  return {
    removedCategoryIds: [...removedCategoryIds],
    preservedCategoryIds: list.filter(category => !removedCategoryIds.has(category.id)).map(category => category.id),
    movedItems: itemPolicy === 'move' ? affected.filter(item => item.categoryId === fallback?.id).length : 0,
    deletedItems: itemPolicy === 'delete' ? affected.length : 0,
    subtreeSize: subtree.size,
    fallbackCategoryId: fallback?.id || null
  };
}


function swapCategoryOrder(data, kind, idA, idB) {
  const list = categoryArray(data, kind);
  const a = list.find(node => node.id === idA);
  const b = list.find(node => node.id === idB);
  if (!a || !b) throw new Error('Category not found for order swap.');
  if ((a.parentId || '') !== (b.parentId || '')) throw new Error('Order swap requires the same parentId.');
  const tmp = a.order;
  a.order = b.order;
  b.order = tmp;
  return true;
}

function categoryCounts(data, kind) {
  const categories = categoryArray(data, kind);
  const items = data[itemKeyFor(kind)] || [];
  const direct = new Map(categories.map(node => [node.id, 0]));
  for (const item of items) if (direct.has(item.categoryId)) direct.set(item.categoryId, direct.get(item.categoryId) + 1);
  const aggregate = new Map();
  for (const node of categories) {
    const ids = descendantIds(data, kind, node.id);
    aggregate.set(node.id, [...ids].reduce((sum, id) => sum + (direct.get(id) || 0), 0));
  }
  return { direct, aggregate };
}

return {
  clone, pathOf, descendantIds, categoryCounts, validateLibraryV4,
  migrateLibraryToV4, createCategory, renameCategory, moveCategory, deleteCategory, swapCategoryOrder,
  suggestUniqueName, fallbackNameFor, itemKeyFor, displayFieldFor, makeFallback,
  repairPaletteBackgroundLinks
};})();


const PALETTES = [
  {
    id: 'candy-pop', name: 'Candy Pop', category: 'Конфетные и десертные', mood: 'Яркая конфетная палитра',
    description: 'Кобальтовые акценты для иностранных слов, фиолетовое произношение и зелёный перевод.', defaultBackground: 'bg-08-reading-rose-cloud', defaultBlocks: 'soft',
    swatches: ['#2868d8', '#9251bd', '#16845e', '#ef6684', '#f0a33b'],
    roles: {
      en: '#2868d8', ipa: '#9251bd', translation: '#16845e', term: '#a23b83',
      definition: '#53627d', focus: '#e74e70', secondary: '#c27a18', soft: '#9555b5', heading: '#6540a2', ink: '#352a45'
    },
    dark: {
      en: '#8fc1ff', ipa: '#d4a4f2', translation: '#82ddb4', term: '#f0a5d7',
      definition: '#bdc1d6', focus: '#ff91aa', secondary: '#f2c078', soft: '#d1a2f0', heading: '#d0b3ff', ink: '#f0e8f7'
    },
    callouts: {
      rule: [48, 112, 210], example: [142, 82, 194], important: [228, 72, 112],
      tip: [31, 145, 103], warning: [209, 132, 34], question: [25, 151, 177],
      practice: [223, 111, 48], success: [28, 153, 102], info: [67, 111, 207],
      note: [119, 111, 151], quote: [194, 82, 143], abstract: [125, 83, 185]
    },
    darkCallouts: {
      rule: [112, 166, 255], example: [194, 146, 235], important: [255, 137, 169],
      tip: [105, 214, 170], warning: [247, 193, 112], question: [99, 211, 231],
      practice: [255, 164, 112], success: [103, 219, 163], info: [133, 171, 255],
      note: [185, 177, 215], quote: [241, 143, 203], abstract: [185, 149, 239]
    }
  },
  {
    id: 'ocean-breeze', name: 'Ocean Breeze', category: 'Морские и водные', mood: 'Свежая морская палитра',
    description: 'Голубые акценты для иностранных слов, аметистовое произношение и бирюзовый перевод.', defaultBackground: 'bg-12-sea-glass', defaultBlocks: 'soft',
    swatches: ['#087eac', '#7854bb', '#13866e', '#e08b49', '#54b9c7'],
    roles: {
      en: '#087eac', ipa: '#7854bb', translation: '#13866e', term: '#197b89',
      definition: '#516c7b', focus: '#d46d3c', secondary: '#9b762d', soft: '#508da9', heading: '#145d82', ink: '#203a49'
    },
    dark: {
      en: '#7bd4ff', ipa: '#c3a7ff', translation: '#75dfbd', term: '#81d5dc',
      definition: '#b6cbd3', focus: '#ffad80', secondary: '#e4c27d', soft: '#8ec5df', heading: '#8dd8f3', ink: '#e4f3f7'
    },
    callouts: {
      rule: [28, 126, 171], example: [121, 86, 184], important: [210, 100, 63],
      tip: [28, 139, 112], warning: [203, 139, 55], question: [20, 151, 179],
      practice: [202, 113, 61], success: [29, 147, 105], info: [48, 118, 179],
      note: [93, 123, 139], quote: [172, 92, 143], abstract: [109, 91, 174]
    },
    darkCallouts: {
      rule: [105, 204, 241], example: [186, 157, 244], important: [255, 160, 126],
      tip: [101, 215, 186], warning: [238, 195, 117], question: [94, 219, 237],
      practice: [255, 169, 119], success: [100, 219, 177], info: [118, 186, 239],
      note: [167, 201, 214], quote: [226, 151, 207], abstract: [175, 157, 232]
    }
  },
  {
    id: 'royal-plum', name: 'Royal Plum', category: 'Ретро, винтаж и поп-арт', mood: 'Насыщенная благородная палитра',
    description: 'Сапфировые акценты для иностранных слов, сливовое произношение и нефритовый перевод.', defaultBackground: 'bg-14-wisteria-haze', defaultBlocks: 'outline',
    swatches: ['#3156a8', '#9a4f91', '#23836e', '#be7b35', '#7651b8'],
    roles: {
      en: '#3156a8', ipa: '#9a4f91', translation: '#23836e', term: '#8b467c',
      definition: '#5c5a70', focus: '#bd5d78', secondary: '#ad762c', soft: '#8562b5', heading: '#493c87', ink: '#30283e'
    },
    dark: {
      en: '#9bb8ff', ipa: '#e0a5d5', translation: '#8bd9c0', term: '#dc9acb',
      definition: '#c9bfd2', focus: '#f29bb5', secondary: '#e8c17f', soft: '#c6a4ec', heading: '#c5b4ff', ink: '#f1eaf6'
    },
    callouts: {
      rule: [61, 94, 174], example: [145, 79, 151], important: [191, 76, 112],
      tip: [38, 132, 108], warning: [187, 125, 49], question: [56, 129, 164],
      practice: [183, 102, 65], success: [37, 139, 103], info: [63, 100, 174],
      note: [112, 100, 136], quote: [178, 79, 132], abstract: [112, 76, 165]
    },
    darkCallouts: {
      rule: [139, 164, 242], example: [221, 148, 218], important: [245, 143, 174],
      tip: [100, 204, 170], warning: [239, 195, 117], question: [127, 197, 226],
      practice: [241, 158, 125], success: [104, 212, 171], info: [138, 166, 232],
      note: [190, 173, 207], quote: [232, 151, 198], abstract: [190, 155, 232]
    }
  }
];

// Built-in palettes also carry distinct callout frame identities. Geometry is
// activated only when the note uses the explicit palette-frame mode.
PALETTES[0].calloutFrames = {
  rule:{preset:'classic',width:1.5,radius:12}, example:{preset:'dashed',width:2,radius:10}, important:{preset:'double',width:3,radius:8},
  tip:{preset:'dotted',width:2,radius:12}, warning:{preset:'left',width:3,radius:8}, question:{preset:'top',width:2,radius:8},
  practice:{preset:'dashed',width:1.5,radius:10}, success:{preset:'classic',width:1.5,radius:12}, info:{preset:'classic',width:1.5,radius:10},
  note:{preset:'left',width:2,radius:10}, quote:{preset:'dotted',width:2,radius:12}, abstract:{preset:'double',width:2,radius:10}
};
PALETTES[1].calloutFrames = {
  rule:{preset:'dashed',width:2,radius:10}, example:{preset:'classic',width:1.5,radius:12}, important:{preset:'left',width:3,radius:8},
  tip:{preset:'double',width:2,radius:10}, warning:{preset:'dotted',width:2,radius:8}, question:{preset:'top',width:2,radius:10},
  practice:{preset:'left',width:2,radius:10}, success:{preset:'classic',width:1.5,radius:12}, info:{preset:'dashed',width:1.5,radius:10},
  note:{preset:'top',width:2,radius:8}, quote:{preset:'double',width:2,radius:10}, abstract:{preset:'dotted',width:2,radius:10}
};
PALETTES[2].calloutFrames = {
  rule:{preset:'dotted',width:2,radius:8}, example:{preset:'double',width:2,radius:10}, important:{preset:'double',width:3,radius:8},
  tip:{preset:'left',width:3,radius:8}, warning:{preset:'dashed',width:2,radius:10}, question:{preset:'classic',width:1.5,radius:8},
  practice:{preset:'top',width:2,radius:8}, success:{preset:'dashed',width:1.5,radius:10}, info:{preset:'left',width:2,radius:8},
  note:{preset:'classic',width:1.5,radius:10}, quote:{preset:'double',width:2,radius:8}, abstract:{preset:'top',width:2,radius:8}
};

const BASE_BLOCK_STYLE = {
  light: {
    backgroundOpacity: 0.13,
    borderWidth: 1,
    borderOpacity: 0.48,
    borderRadius: 12,
    paddingY: 9,
    paddingX: 10,
    gap: 8,
    titleWeight: 600,
    titleSize: 12.2,
    bodySize: 11.7,
    bodyWeight: 500,
    shadow: 'none'
  },
  dark: {
    backgroundOpacity: 0.18,
    borderWidth: 1,
    borderOpacity: 0.55,
    borderRadius: 12,
    paddingY: 9,
    paddingX: 10,
    gap: 8,
    titleWeight: 600,
    titleSize: 12.2,
    bodySize: 11.7,
    bodyWeight: 500,
    shadow: 'none'
  }
};

const BUILTIN_BLOCK_STYLES = [
  {
    id: 'soft',
    name: 'Мягкие цветные',
    description: 'Нежная заливка и спокойная рамка',
    category: 'Мягкие цветные',
    source: 'builtin',
    order: 0,
    base: 'soft',
    style: {
      light: { ...BASE_BLOCK_STYLE.light, backgroundOpacity: 0.13, borderOpacity: 0.48, borderRadius: 12 },
      dark:  { ...BASE_BLOCK_STYLE.dark,  backgroundOpacity: 0.18, borderOpacity: 0.55, borderRadius: 12 }
    },
    calloutOverrides: {},
    colors: { light: {}, dark: {} },
    previewCallouts: ['rule', 'example', 'important', 'tip', 'practice', 'success']
  },
  {
    id: 'rich',
    name: 'Насыщенные',
    description: 'Более заметная заливка и рамка',
    category: 'Насыщенные',
    source: 'builtin',
    order: 1,
    base: 'rich',
    style: {
      light: { ...BASE_BLOCK_STYLE.light, backgroundOpacity: 0.21, borderOpacity: 0.72, borderRadius: 10 },
      dark:  { ...BASE_BLOCK_STYLE.dark,  backgroundOpacity: 0.26, borderOpacity: 0.78, borderRadius: 10 }
    },
    calloutOverrides: {},
    colors: { light: {}, dark: {} },
    previewCallouts: ['rule', 'example', 'important', 'tip', 'practice', 'success']
  },
  {
    id: 'outline',
    name: 'Контурные',
    description: 'Почти прозрачный фон, выразительная рамка',
    category: 'Контурные',
    source: 'builtin',
    order: 2,
    base: 'outline',
    style: {
      light: { ...BASE_BLOCK_STYLE.light, backgroundOpacity: 0.045, borderOpacity: 0.82, borderRadius: 8, borderWidth: 1.5 },
      dark:  { ...BASE_BLOCK_STYLE.dark,  backgroundOpacity: 0.07,  borderOpacity: 0.88, borderRadius: 8, borderWidth: 1.5 }
    },
    calloutOverrides: {},
    colors: { light: {}, dark: {} },
    previewCallouts: ['rule', 'example', 'important', 'tip', 'practice', 'success']
  },
  {
    id: 'glass', name: 'Стеклянные', description: 'Лёгкая полупрозрачная заливка и мягкие границы', category: 'Современные', source: 'builtin', order: 3, base: 'soft',
    style: {
      light: { ...BASE_BLOCK_STYLE.light, backgroundOpacity: 0.09, borderOpacity: 0.34, borderRadius: 16, borderWidth: 1, paddingY: 12, paddingX: 13, gap: 7, titleSize: 12.5, bodySize: 12 },
      dark:  { ...BASE_BLOCK_STYLE.dark,  backgroundOpacity: 0.15, borderOpacity: 0.42, borderRadius: 16, borderWidth: 1, paddingY: 12, paddingX: 13, gap: 7, titleSize: 12.5, bodySize: 12 }
    },
    calloutOverrides: {}, colors: { light: {}, dark: {} }, previewCallouts: ['example', 'tip']
  },
  {
    id: 'bold', name: 'Выразительные', description: 'Более плотная заливка и сильный контраст', category: 'Выразительные', source: 'builtin', order: 4, base: 'rich',
    style: {
      light: { ...BASE_BLOCK_STYLE.light, backgroundOpacity: 0.23, borderOpacity: 0.86, borderRadius: 8, borderWidth: 2, paddingY: 10, paddingX: 12, gap: 8, titleWeight: 750, titleSize: 13, bodySize: 12 },
      dark:  { ...BASE_BLOCK_STYLE.dark,  backgroundOpacity: 0.29, borderOpacity: 0.92, borderRadius: 8, borderWidth: 2, paddingY: 10, paddingX: 12, gap: 8, titleWeight: 750, titleSize: 13, bodySize: 12 }
    },
    calloutOverrides: {}, colors: { light: {}, dark: {} }, previewCallouts: ['important', 'warning']
  },
  {
    id: 'minimal', name: 'Минималистичные', description: 'Почти чистая поверхность с тонким контуром', category: 'Минималистичные', source: 'builtin', order: 5, base: 'outline',
    style: {
      light: { ...BASE_BLOCK_STYLE.light, backgroundOpacity: 0.025, borderOpacity: 0.58, borderRadius: 5, borderWidth: 1, paddingY: 8, paddingX: 10, gap: 5, titleWeight: 600, titleSize: 11.8, bodySize: 11.4 },
      dark:  { ...BASE_BLOCK_STYLE.dark,  backgroundOpacity: 0.045, borderOpacity: 0.66, borderRadius: 5, borderWidth: 1, paddingY: 8, paddingX: 10, gap: 5, titleWeight: 600, titleSize: 11.8, bodySize: 11.4 }
    },
    calloutOverrides: {}, colors: { light: {}, dark: {} }, previewCallouts: ['rule', 'note']
  },
  {
    id: 'rounded', name: 'Скруглённые', description: 'Мягкие заливки, большие скругления и свободные отступы', category: 'Мягкие цветные', source: 'builtin', order: 6, base: 'soft',
    style: {
      light: { ...BASE_BLOCK_STYLE.light, backgroundOpacity: 0.12, borderOpacity: 0.43, borderRadius: 20, borderWidth: 1, paddingY: 13, paddingX: 14, gap: 9, titleWeight: 650, titleSize: 12.5, bodySize: 12 },
      dark:  { ...BASE_BLOCK_STYLE.dark,  backgroundOpacity: 0.18, borderOpacity: 0.5, borderRadius: 20, borderWidth: 1, paddingY: 13, paddingX: 14, gap: 9, titleWeight: 650, titleSize: 12.5, bodySize: 12 }
    },
    calloutOverrides: {}, colors: { light: {}, dark: {} }, previewCallouts: ['tip', 'success']
  },
  {
    id: 'compact', name: 'Компактные', description: 'Экономят место в длинных заметках', category: 'Практичные', source: 'builtin', order: 7, base: 'soft',
    style: {
      light: { ...BASE_BLOCK_STYLE.light, backgroundOpacity: 0.085, borderOpacity: 0.54, borderRadius: 7, borderWidth: 1, paddingY: 6, paddingX: 9, gap: 4, titleWeight: 650, titleSize: 11, bodySize: 10.8 },
      dark:  { ...BASE_BLOCK_STYLE.dark,  backgroundOpacity: 0.13, borderOpacity: 0.62, borderRadius: 7, borderWidth: 1, paddingY: 6, paddingX: 9, gap: 4, titleWeight: 650, titleSize: 11, bodySize: 10.8 }
    },
    calloutOverrides: {}, colors: { light: {}, dark: {} }, previewCallouts: ['abstract', 'example']
  }
];

// Backward-compatible alias used throughout the old code
const BLOCK_STYLES = BUILTIN_BLOCK_STYLES;

const CALLOUTS = [
  ['rule', 'Правило'], ['example', 'Пример'], ['important', 'Важно'],
  ['tip', 'Подсказка'], ['warning', 'Предупреждение'], ['question', 'Вопрос'],
  ['practice', 'Практика'], ['success', 'Успех'], ['info', 'Информация'],
  ['note', 'Заметка'], ['quote', 'Цитата'], ['abstract', 'Кратко']
];

// Five additional themed palettes. The original three palettes remain unchanged.
function esdsHexToRgb(hex) {
  const value = String(hex || '#777777').replace('#', '');
  const full = value.length === 3 ? value.split('').map(ch => ch + ch).join('') : value.slice(0, 6);
  return [0, 2, 4].map(index => parseInt(full.slice(index, index + 2), 16));
}
function esdsBuildThemedPalette(config) {
  const roles = config.roles;
  const dark = config.dark;
  const roleForCallout = {
    rule: 'heading', example: 'ipa', important: 'focus', tip: 'translation', warning: 'secondary',
    question: 'en', practice: 'term', success: 'translation', info: 'en', note: 'definition',
    quote: 'ipa', abstract: 'soft'
  };
  const frames = config.frames || ['classic', 'dashed', 'double', 'left', 'dotted', 'top'];
  const calloutFrames = {};
  CALLOUTS.forEach(([key], index) => {
    calloutFrames[key] = { preset: frames[index % frames.length], width: config.frameWidth || 1.5, radius: config.frameRadius || 10 };
  });
  const callouts = Object.fromEntries(CALLOUTS.map(([key]) => [key, esdsHexToRgb(roles[roleForCallout[key]])]));
  const darkCallouts = Object.fromEntries(CALLOUTS.map(([key]) => [key, esdsHexToRgb(dark[roleForCallout[key]])]));
  return {
    id: config.id, name: config.name, category: config.category, mood: config.mood,
    description: config.description, defaultBackground: config.defaultBackground,
    defaultBlocks: config.defaultBlocks, swatches: config.swatches || [roles.en, roles.ipa, roles.translation, roles.focus, roles.secondary],
    roles, dark, callouts, darkCallouts, calloutFrames, source: 'builtin'
  };
}
PALETTES.push(
  esdsBuildThemedPalette({
    id: 'graphite-amber', name: 'Graphite Amber', category: 'Элегантные и премиальные', mood: 'Сдержанная деловая палитра',
    description: 'Графитовая основа, спокойный синий и янтарные акценты для финансов, экономики и аналитики.',
    defaultBackground: 'bg-05-reading-mist', defaultBlocks: 'minimal', frameWidth: 1.5, frameRadius: 8,
    roles: { en:'#315C7D', ipa:'#80614D', translation:'#34765C', term:'#A65D3B', definition:'#5A6470', focus:'#C58A2A', secondary:'#8C6D42', soft:'#76879A', heading:'#294B63', ink:'#28313A' },
    dark: { en:'#8CC8F0', ipa:'#DAB99B', translation:'#88D4AC', term:'#F0A982', definition:'#C0C9D3', focus:'#F0C36B', secondary:'#D7B981', soft:'#A8BDD0', heading:'#A9D8F5', ink:'#E8EEF4' },
    frames:['classic','left','double','dotted','top','dashed']
  }),
  esdsBuildThemedPalette({
    id: 'forest-sage', name: 'Forest Sage', category: 'Природные и земные', mood: 'Спокойная природная палитра',
    description: 'Шалфейные, хвойные и тёплые зелёные оттенки для науки, природы и длительного чтения.',
    defaultBackground: 'bg-06-reading-sage', defaultBlocks: 'glass', frameWidth: 1.5, frameRadius: 12,
    roles: { en:'#356B55', ipa:'#75619A', translation:'#3F8064', term:'#946A4A', definition:'#647568', focus:'#B17A3B', secondary:'#71864E', soft:'#7E9A83', heading:'#315C49', ink:'#293C32' },
    dark: { en:'#91D5B2', ipa:'#C5B2EC', translation:'#9BE0BD', term:'#E0B48C', definition:'#C1D0C4', focus:'#EFC17D', secondary:'#B8D28B', soft:'#B4D0B8', heading:'#A6E0C1', ink:'#E7F0E9' },
    frames:['left','classic','dotted','top','dashed','double']
  }),
  esdsBuildThemedPalette({
    id: 'terracotta-editorial', name: 'Terracotta Editorial', category: 'Ретро, винтаж и поп-арт', mood: 'Тёплая редакционная палитра',
    description: 'Терракота, охра и чернильные оттенки для истории, культуры и больших текстовых заметок.',
    defaultBackground: 'bg-02-reading-parchment', defaultBlocks: 'outline', frameWidth: 1.5, frameRadius: 8,
    roles: { en:'#9B563B', ipa:'#725B88', translation:'#56765A', term:'#A24F45', definition:'#76675B', focus:'#BF7839', secondary:'#98703D', soft:'#9B7C8C', heading:'#754231', ink:'#3C302A' },
    dark: { en:'#F0AC8B', ipa:'#D0B5E8', translation:'#A9D5A7', term:'#F0A19A', definition:'#D1C1B4', focus:'#F0B777', secondary:'#D9B47B', soft:'#D1B0C2', heading:'#F0B49A', ink:'#F5ECE4' },
    frames:['double','dashed','left','classic','top','dotted']
  }),
  esdsBuildThemedPalette({
    id: 'midnight-signal', name: 'Midnight Signal', category: 'Неоновые и электрические', mood: 'Холодная технологичная палитра',
    description: 'Ночной синий, электрический циан и фиолетовые акценты для технологий, программирования и цифровых тем.',
    defaultBackground: 'bg-29-cobalt-dusk', defaultBlocks: 'bold', frameWidth: 2, frameRadius: 8,
    roles: { en:'#267DBB', ipa:'#8664C7', translation:'#258E8B', term:'#B35A9B', definition:'#566A83', focus:'#1AA6C2', secondary:'#A47A32', soft:'#6C87C4', heading:'#244F86', ink:'#24364E' },
    dark: { en:'#78C9FF', ipa:'#C4A8FF', translation:'#71D8D0', term:'#F0A1D6', definition:'#B5C9E1', focus:'#65E2F5', secondary:'#EBC477', soft:'#AFC4FF', heading:'#A6D1FF', ink:'#E7F1FF' },
    frames:['dashed','double','top','left','classic','dotted']
  }),
  esdsBuildThemedPalette({
    id: 'rose-quartz', name: 'Rose Quartz', category: 'Цветочные и ботанические', mood: 'Мягкая розово-лиловая палитра',
    description: 'Розовый кварц, пыльная роза и ягодные акценты для творческих, личных и дневниковых заметок.',
    defaultBackground: 'bg-13-blush-silk', defaultBlocks: 'rounded', frameWidth: 1.5, frameRadius: 16,
    roles: { en:'#A34E78', ipa:'#7955A3', translation:'#4F8878', term:'#A34A86', definition:'#756477', focus:'#C05F78', secondary:'#B27B45', soft:'#A47BAA', heading:'#784A79', ink:'#463342' },
    dark: { en:'#F0A6C9', ipa:'#C9AEF2', translation:'#9EDCC9', term:'#F3A9D8', definition:'#D2C2D5', focus:'#FF9FB7', secondary:'#E7C08B', soft:'#D4B4DE', heading:'#E2B2E3', ink:'#F4EAF3' },
    frames:['dotted','double','classic','left','top','dashed']
  })
);

// Built-in palettes also use one canonical role/callout set. Legacy dark
// variants are intentionally discarded after palette definitions are assembled.
PALETTES.forEach(palette => {
  ['dark', 'darkCallouts', 'darkCalloutFills', 'darkCalloutTexts', 'darkCalloutBorders'].forEach(key => delete palette[key]);
});

const BACKGROUNDS = [
  { id: 'bg-01-reading-ivory', label: '01 · Слоновая кость', group: 'Для чтения' },
  { id: 'bg-02-reading-parchment', label: '02 · Пергамент', group: 'Для чтения' },
  { id: 'bg-03-reading-linen', label: '03 · Натуральный лён', group: 'Для чтения' },
  { id: 'bg-04-reading-oatmilk', label: '04 · Овсяное молоко', group: 'Для чтения' },
  { id: 'bg-05-reading-mist', label: '05 · Туманный серый', group: 'Для чтения' },
  { id: 'bg-06-reading-sage', label: '06 · Шалфейный туман', group: 'Для чтения' },
  { id: 'bg-07-reading-powder-blue', label: '07 · Пудрово-голубой', group: 'Для чтения' },
  { id: 'bg-08-reading-rose-cloud', label: '08 · Розовое облако', group: 'Для чтения' },
  { id: 'bg-09-reading-lavender', label: '09 · Лавандовая бумага', group: 'Для чтения' },
  { id: 'bg-10-reading-sand', label: '10 · Мягкий песок', group: 'Для чтения' },
  { id: 'bg-11-pearl-glow', label: '11 · Жемчужное сияние', group: 'Мягкие градиенты' },
  { id: 'bg-12-sea-glass', label: '12 · Морское стекло', group: 'Мягкие градиенты' },
  { id: 'bg-13-blush-silk', label: '13 · Шёлковый румянец', group: 'Мягкие градиенты' },
  { id: 'bg-14-wisteria-haze', label: '14 · Глициниевая дымка', group: 'Мягкие градиенты' },
  { id: 'bg-15-glacier', label: '15 · Ледник', group: 'Мягкие градиенты' },
  { id: 'bg-16-matcha-cream', label: '16 · Матча со сливками', group: 'Мягкие градиенты' },
  { id: 'bg-17-apricot-haze', label: '17 · Абрикосовая дымка', group: 'Мягкие градиенты' },
  { id: 'bg-18-blue-hour', label: '18 · Синий час', group: 'Мягкие градиенты' },
  { id: 'bg-19-rich-midnight', label: '19 · Полночные чернила', group: 'Тёмные фоны' },
  { id: 'bg-20-rich-navy', label: '20 · Глубокий navy', group: 'Тёмные фоны' },
  { id: 'bg-21-rich-forest', label: '21 · Ночной лес', group: 'Тёмные фоны' },
  { id: 'bg-22-rich-emerald', label: '22 · Изумрудный бархат', group: 'Тёмные фоны' },
  { id: 'bg-23-rich-plum', label: '23 · Сливовый бархат', group: 'Тёмные фоны' },
  { id: 'bg-24-rich-burgundy', label: '24 · Бордовый нуар', group: 'Тёмные фоны' },
  { id: 'bg-25-rich-cocoa', label: '25 · Какао-бархат', group: 'Тёмные фоны' },
  { id: 'bg-26-rich-slate', label: '26 · Графитовый сланец', group: 'Тёмные фоны' },
  { id: 'bg-27-terracotta-wash', label: '27 · Терракотовая вуаль', group: 'Выразительные фоны' },
  { id: 'bg-28-saffron-cream', label: '28 · Шафрановые сливки', group: 'Выразительные фоны' },
  { id: 'bg-29-cobalt-dusk', label: '29 · Кобальтовые сумерки', group: 'Выразительные фоны' },
  { id: 'bg-30-deep-lagoon', label: '30 · Глубокая лагуна', group: 'Выразительные фоны' }
];
// Stable immutable built-in backgrounds: preferred repair targets when a palette's
// linked background disappears (TZ 4.1 BG-001..BG-008).
const BUILTIN_BACKGROUND_IDS = BACKGROUNDS.map(bg => bg.id);

// Built-in background IDs are immutable; reuse one Set for ownership checks.
const BUILTIN_BG_IDS = new Set(BACKGROUNDS.map(item => item.id));

// Legacy location is read only for one-time migration; new data uses Plugin.loadData/saveData.
const LEGACY_LIBRARY_PATH = '.obsidian/english-study-design-studio/user-library.json';
const LIBRARY_SCHEMA = 4;
// Keep legacy serialized role keys so existing palette files remain compatible: `en` now labels foreign-language text, `ipa` labels pronunciation/transcription.
const ROLE_KEYS = ['en', 'letter', 'ipa', 'translation', 'term', 'definition', 'focus', 'secondary', 'soft', 'heading', 'ink'];
const CALLOUT_KEYS = CALLOUTS.map(([key]) => key);
const BLOCK_FRAME_PRESET_KEYS = ['classic', 'dashed', 'dotted', 'double', 'left', 'none', 'top'];
const THEME_PACK_SCHEMA_VERSION = 1;

// Legacy contentProfiles are retained in userData for backward compatibility,
// but the current workflow never asks the user to classify a note by subject.
const CONTENT_PROFILES = [
  { id: 'general', name: 'Универсальный материал', paletteId: 'candy-pop', backgroundId: 'bg-05-reading-mist', blockStyleId: 'soft', description: 'Единая инструкция для любого содержания.', guidance: 'Определяй смысловые роли по содержимому, не по предметной категории.' }
];

const SEMANTIC_ROLES = [
  ['lead', 'Вступление', 'Вводный абзац'], ['focus', 'Главная мысль', 'Ключевая идея'],
  ['focus-secondary', 'Дополнительный акцент', 'Второстепенная идея'], ['focus-soft', 'Мягкий акцент', 'Ненавязчивое выделение'], ['term', 'Термин', 'Важное понятие'],
  ['definition', 'Определение', 'Объяснение понятия'], ['stat', 'Статистика', 'Число или показатель'],
  ['quote', 'Цитата', 'Цитируемый фрагмент'], ['summary', 'Вывод', 'Итоговая мысль'],
  ['source', 'Источник', 'Ссылка или примечание к источнику'], ['note', 'Примечание', 'Дополнительная информация'],
  ['warning', 'Предупреждение', 'Ограничение или риск'], ['example', 'Пример', 'Иллюстрация идеи'],
  ['fact', 'Факт', 'Проверяемая информация'], ['argument', 'Аргумент', 'Обоснование позиции'],
  ['counterpoint', 'Контраргумент', 'Альтернативная позиция'], ['cause', 'Причина', 'Причинно-следственная связь'],
  ['consequence', 'Последствие', 'Результат события'], ['date', 'Дата', 'Важная дата или период'],
  ['person', 'Личность', 'Человек, упомянутый в материале'], ['event', 'Событие', 'Историческое или актуальное событие'],
  ['trend', 'Тренд', 'Направление изменения'], ['risk', 'Риск', 'Риск или потенциальная проблема']
];

// Public, compact class names. Full meanings are shown in the in-plugin registry.
const SHORT_SEMANTIC_CLASSES = [
  ['st-le', 'Вступление', 'Вводный или контекстный абзац', 'lead'],
  ['st-mi', 'Главная мысль', 'Главная идея или ключевой тезис', 'focus'],
  ['st-ac', 'Дополнительный акцент', 'Второстепенный, но полезный акцент', 'focus-secondary'],
  ['st-so', 'Мягкий акцент', 'Ненавязчивое выделение', 'focus-soft'],
  ['st-te', 'Термин', 'Термин или специальное понятие', 'term'],
  ['st-fo', 'Иностранное слово или выражение', 'Слово или выражение на другом языке', 'foreign'],
  ['st-lt', 'Иностранная буква или буквосочетание', 'Одна иностранная буква или короткое сочетание из 2–3 букв', 'foreign-letter'],
  ['st-tr', 'Перевод', 'Перевод или краткое значение', 'translation'],
  ['st-pr', 'Произношение', 'Произношение, транскрипция или романизация', 'pronunciation'],
  ['st-de', 'Определение', 'Объяснение понятия', 'definition'],
  ['st-ex', 'Пример', 'Пример или иллюстрация', 'example'],
  ['st-im', 'Важное', 'Ключевой факт или важное замечание', 'important'],
  ['st-wa', 'Предупреждение', 'Предупреждение, ограничение или исключение', 'warning'],
  ['st-qu', 'Вопрос', 'Вопрос для изучения или размышления', 'question'],
  ['st-su', 'Краткое резюме', 'Краткое содержание', 'summary'],
  ['st-co', 'Вывод', 'Итоговое заключение', 'conclusion'],
  ['st-sc', 'Источник', 'Источник, ссылка или ссылка на материал', 'source'],
  ['st-no', 'Примечание', 'Дополнительная информация', 'note'],
  ['st-nu', 'Число и статистика', 'Числовое значение или показатель', 'stat'],
  ['st-qt', 'Цитата', 'Цитируемый фрагмент', 'quote'],
  ['st-fa', 'Факт', 'Проверяемая информация', 'fact'],
  ['st-ar', 'Аргумент', 'Обоснование позиции', 'argument'],
  ['st-ct', 'Контраргумент', 'Альтернативная позиция', 'counterpoint'],
  ['st-ca', 'Причина', 'Причинная связь', 'cause'],
  ['st-rs', 'Результат', 'Последствие или результат', 'consequence'],
  ['st-da', 'Дата', 'Дата или временной период', 'date'],
  ['st-pe', 'Личность', 'Человек или историческая фигура', 'person'],
  ['st-ev', 'Событие', 'Событие или процесс', 'event'],
  ['st-td', 'Тренд', 'Направление изменения', 'trend'],
  ['st-ri', 'Риск', 'Риск или потенциальная проблема', 'risk']
];

function buildUniversalAiInstruction() {
  const classLines = SHORT_SEMANTIC_CLASSES.map(([code, name, description]) => `- ${code}: ${name} — ${description}`).join('\n');
  return `Оформи предоставленный материал для Obsidian по универсальному стандарту ESDS. Не проси пользователя выбирать предмет, язык или тип заметки: самостоятельно определи смысл материала по содержимому.\n\nИСПОЛЬЗУЙ НАТИВНЫЙ MARKDOWN\n- Заголовки и подзаголовки оформляй Markdown-заголовками (#, ##, ### и т. д.).\n- Таблицы, списки, цитаты и обычные абзацы оставляй Markdown.\n- Не оборачивай большие разделы, таблицы и списки в HTML.\n- HTML span используй только для коротких смысловых фрагментов: <span class=\"st-te\">термин</span>.\n\nУНИВЕРСАЛЬНЫЕ КЛАССЫ ESDS\n${classLines}\n\nПРАВИЛА ПРИМЕНЕНИЯ\n- Отмечай иностранные слова и выражения независимо от языка с помощью st-fo. Не ограничивайся английским.\n- Для отдельной иностранной буквы или короткого буквосочетания из 2–3 букв используй отдельный класс st-lt; не используй st-fo для одиночных букв и таких коротких сочетаний.\n- Отдельно отмечай перевод, значение и пояснение: st-tr и st-de.\n- Произношение, IPA или романизацию обозначай st-pr только когда это действительно нужно.\n- Специальные термины и ключевые понятия обозначай st-te.\n- Выделяй главные мысли, важные факты и предупреждения умеренно.\n- Не выделяй каждое предложение и не превращай заметку в цветную мозаику.\n- Для крупных смысловых блоков используй стандартные Obsidian Callout: [!important], [!warning], [!tip], [!info], [!example], [!quote], [!abstract]. Используй их только по смыслу.\n- Не создавай предметные или языковые CSS-классы. Не придумывай новые коды.\n- Не используй inline style для цветов и оформления. Палитра ESDS сама задаст внешний вид всех поддерживаемых классов.\n- В таблицах также применяй семантические классы к отдельным коротким фрагментам при необходимости.\n- При проектировании будущего оформления таблиц допускай визуальное различие колонок по смысловой роли: собственные оттенки фона и текста, оформление заголовка и умеренные акценты. Это должно задаваться дизайн-системой/палитрой, а не inline-стилями в заметке; не делай все колонки разноцветными без смысловой причины.\n- Сохраняй смысл, факты и формулировки источника. Не выдумывай цифры, цитаты, источники или переводы.\n\nВерни готовую заметку Markdown, совместимую с Obsidian.`;
}

const DEFAULT_CATEGORIES = {
  palettes: [
    { id: 'airy', name: 'Светлые и воздушные', description: 'Чистые светлые оттенки, много пространства и мягкий контраст.', order: 0, protected: true },
    { id: 'pastel', name: 'Пастельные', description: 'Мягкие приглушённые тона и спокойные цветовые сочетания.', order: 1, protected: true },
    { id: 'citrus', name: 'Цитрусовые', description: 'Лимонные, лаймовые, апельсиновые и другие цитрусовые сочетания.', order: 2, protected: true },
    { id: 'fruit-berry', name: 'Фруктовые и ягодные', description: 'Сочные фруктовые и ягодные оттенки.', order: 3, protected: true },
    { id: 'candy-dessert', name: 'Конфетные и десертные', description: 'Сладкие, яркие и игривые цветовые комбинации.', order: 4, protected: true },
    { id: 'tropical', name: 'Сочные и тропические', description: 'Тропические, насыщенные и солнечные оттенки.', order: 5, protected: true },
    { id: 'neon', name: 'Неоновые и электрические', description: 'Контрастные яркие цвета и энергичные акценты.', order: 6, protected: true },
    { id: 'rainbow', name: 'Радужные и многоцветные', description: 'Смелые многоцветные палитры с согласованными акцентами.', order: 7, protected: true },
    { id: 'botanical', name: 'Цветочные и ботанические', description: 'Цветочные, листовые и природные оттенки.', order: 8, protected: true },
    { id: 'ocean', name: 'Морские и водные', description: 'Морская глубина, вода, бирюза и прохладные оттенки.', order: 9, protected: true },
    { id: 'earth', name: 'Природные и земные', description: 'Землистые, древесные, каменные и натуральные оттенки.', order: 10, protected: true },
    { id: 'warm-sun', name: 'Тёплые и солнечные', description: 'Тёплые золотистые, песочные и солнечные сочетания.', order: 11, protected: true },
    { id: 'cosmic', name: 'Космические и фантазийные', description: 'Космические, сияющие и фантазийные цветовые миры.', order: 12, protected: true },
    { id: 'dark-deep', name: 'Тёмные и глубокие', description: 'Глубокие тёмные фоны с читаемыми выразительными акцентами.', order: 13, protected: true },
    { id: 'retro-pop', name: 'Ретро, винтаж и поп-арт', description: 'Ретро-эстетика, винтажные тона и поп-арт контрасты.', order: 14, protected: true },
    { id: 'elegant', name: 'Элегантные и премиальные', description: 'Сдержанные премиальные сочетания и тонкие детали.', order: 15, protected: true },
    { id: 'playful', name: 'Игровые и мультяшные', description: 'Дружелюбные, яркие и мультяшные цветовые решения.', order: 16, protected: true },
    { id: 'artistic', name: 'Артистические и экспериментальные', description: 'Необычные художественные сочетания и смелые эксперименты.', order: 17, protected: true },
    { id: 'mine', name: 'Мои палитры', order: 99, protected: true }
  ],
  backgrounds: [
    { id: 'reading', name: 'Для чтения', description: 'Спокойные нейтральные фоны для длительного чтения.', order: 0, protected: true },
    { id: 'gradients', name: 'Мягкие градиенты', description: 'Плавные переходы цвета и лёгкие атмосферные оттенки.', order: 1, protected: true },
    { id: 'dark', name: 'Тёмные фоны', description: 'Глубокие фоны для комфортного тёмного режима.', order: 2, protected: true },
    { id: 'expressive', name: 'Выразительные фоны', description: 'Более характерные и насыщенные фоновые решения.', order: 3, protected: true },
    { id: 'mine', name: 'Мои фоны', order: 99, protected: true }
  ],
  blockStyles: [
    { id: 'soft', name: 'Мягкие цветные', description: 'Нежные заливки и спокойные границы блоков.', order: 0, protected: true },
    { id: 'rich', name: 'Насыщенные', description: 'Выразительные заливки и более заметные рамки.', order: 1, protected: true },
    { id: 'outline', name: 'Контурные', description: 'Минимум заливки, акцент на границах блоков.', order: 2, protected: true },
    { id: 'modern', name: 'Современные', description: 'Современные лаконичные блоки и детали.', order: 3, protected: true },
    { id: 'expressive', name: 'Выразительные', description: 'Контрастные блоки для особо важных сообщений.', order: 4, protected: true },
    { id: 'minimal', name: 'Минималистичные', description: 'Тонкие линии и минимальное визуальное вмешательство.', order: 5, protected: true },
    { id: 'practical', name: 'Практичные', description: 'Сбалансированное оформление для повседневных конспектов.', order: 6, protected: true },
    { id: 'mine', name: 'Мои стили', order: 99, protected: true }
  ]
};

const DEFAULT_LIBRARY = {
  schemaVersion: LIBRARY_SCHEMA,
  palettes: [],
  backgrounds: [],
  blockStyles: [],
  categories: JSON.parse(JSON.stringify(DEFAULT_CATEGORIES)),
  favorites: [],
  favoriteItems: [],
  recent: [],
  frameSource: 'palette',
  contentProfiles: clone(CONTENT_PROFILES)
};

function ensureLibraryShape(data) {
  const lib = { ...JSON.parse(JSON.stringify(DEFAULT_LIBRARY)), ...(data || {}) };
  lib.schemaVersion = LIBRARY_SCHEMA;
  lib.libraryRevision = Number.isSafeInteger(lib.libraryRevision) ? lib.libraryRevision : 0;
  lib.frameSource = 'palette';
  ['palettes', 'backgrounds', 'blockStyles', 'favorites', 'favoriteItems', 'recent'].forEach(key => {
    if (!Array.isArray(lib[key])) lib[key] = [];
  });
  ['palettes', 'backgrounds', 'blockStyles'].forEach(key => {
    lib[key] = lib[key].filter(item => item && typeof item === 'object' && !Array.isArray(item));
  });
  lib.palettes = lib.palettes.map(normalizeSingleModePalette);
  if (!Array.isArray(lib.contentProfiles)) lib.contentProfiles = clone(CONTENT_PROFILES);
  const profileMap = new Map(CONTENT_PROFILES.map(profile => [profile.id, clone(profile)]));
  lib.contentProfiles.forEach(profile => {
    if (profile && typeof profile === 'object' && /^[a-z0-9][a-z0-9-]{0,48}$/.test(profile.id || '') && profile.name) {
      profileMap.set(profile.id, { ...(profileMap.get(profile.id) || {}), ...profile });
    }
  });
  lib.contentProfiles = [...profileMap.values()];

  if (!lib.categories || typeof lib.categories !== 'object') lib.categories = JSON.parse(JSON.stringify(DEFAULT_CATEGORIES));
  const availableBlockStyleIds = new Set([
    ...BUILTIN_BLOCK_STYLES.map(item => item.id),
    ...lib.blockStyles.map(item => item && item.id).filter(id => typeof id === 'string')
  ]);
  if (typeof lib.activeBlockStyleId !== 'string' || !availableBlockStyleIds.has(lib.activeBlockStyleId)) delete lib.activeBlockStyleId;
  ['palettes', 'backgrounds', 'blockStyles'].forEach(kind => {
    if (!Array.isArray(lib.categories[kind])) lib.categories[kind] = [];
    const list = lib.categories[kind];
    const seenIds = new Set(list.map(item => item && item.id).filter(Boolean));
    const deletedDefaultIds = new Set(Array.isArray(lib.deletedDefaults && lib.deletedDefaults[kind]) ? lib.deletedDefaults[kind].map(String) : []);
    (DEFAULT_CATEGORIES[kind] || []).forEach(defaultCategory => {
      // A default the user deliberately deleted stays deleted (tombstone).
      if (deletedDefaultIds.has(String(defaultCategory.id))) return;
      const hasDefault = list.some(item => item && (
        (item.id === defaultCategory.id && item.name === defaultCategory.name) ||
        (String(item.name || '').toLocaleLowerCase() === String(defaultCategory.name).toLocaleLowerCase() && !(item.parentId || ''))
      ));
      if (!hasDefault) {
        const collision = list.find(item => item && item.id === defaultCategory.id);
        if (collision) {
          const base = slugify(String(collision.name || 'custom') + '-custom');
          let safeId = base, suffix = 2;
          while (seenIds.has(safeId)) safeId = base + '-' + suffix++;
          seenIds.delete(collision.id); collision.id = safeId; seenIds.add(safeId);
        }
        list.push({ ...clone(defaultCategory), parentId: '', protected: true });
        seenIds.add(defaultCategory.id);
      }
    });
    const normalized = [];
    const usedIds = new Set();
    list.forEach((sourceItem, index) => {
      const item = sourceItem && typeof sourceItem === 'object' && !Array.isArray(sourceItem)
        ? sourceItem : { name: 'Категория ' + (index + 1), order: index };
      const name = String(item.name || 'Категория ' + (index + 1)).trim();
      const originalId = String(item.id || slugify(name));
      const baseId = /^[a-z0-9][a-z0-9-]{0,63}$/i.test(originalId) ? originalId.toLowerCase() : slugify(name);
      let id = baseId, suffix = 2;
      while (usedIds.has(id)) id = baseId + '-' + suffix++;
      usedIds.add(id);
      const isSystem = (DEFAULT_CATEGORIES[kind] || []).some(category => category.id === id && category.name === name);
      // Protection is derived from the model (built-in default category matched by id AND name),
      // never from a stored flag alone. Stale `protected: true` left by older versions on
      // user-created categories must not block delete/rename/move, so the stored flag is
      // intentionally not honored here (regression: tests/unit/category-protection.test.js).
      normalized.push({
        ...item, id, name,
        order: typeof item.order === 'number' ? item.order : index,
        protected: isSystem,
        parentId: typeof item.parentId === 'string' ? item.parentId : ''
      });
    });
    const categoryIds = new Set(normalized.map(item => item.id));
    const byId = new Map(normalized.map(item => [item.id, item]));
    normalized.forEach(item => {
      if (!item.parentId || !categoryIds.has(item.parentId) || item.parentId === item.id) {
        item.parentId = '';
        return;
      }
      const seen = new Set([item.id]);
      let cursor = item;
      while (cursor && cursor.parentId && byId.has(cursor.parentId)) {
        if (seen.has(cursor.parentId)) { item.parentId = ''; break; }
        seen.add(cursor.parentId);
        cursor = byId.get(cursor.parentId);
      }
    });
    lib.categories[kind] = normalized;
  });
  try {
    LibraryModel.repairPaletteBackgroundLinks(lib, { builtinBackgroundIds: BUILTIN_BACKGROUND_IDS });
  } catch (repairError) {
    console.error('[ESDS] defaultBackground repair failed:', repairError);
  }
  return lib;
}


// Canonical, key-order-insensitive serialization used ONLY for equality checks
// between library snapshots. Object keys are sorted on every level; array order
// is preserved because item/category order is meaningful. Library data itself
// is never rewritten through this function (TZ 7.3).
function stableStringify(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(item => stableStringify(item)).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(key => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}';
}
function libraryStatesEqual(a, b) {
  return stableStringify(a === undefined ? null : a) === stableStringify(b === undefined ? null : b);
}
// Single normalization pipeline shared by the fresh-read conflict check and the
// commit path. Earlier the commit path normalized with ensureLibraryShape only,
// while the fresh-read path also ran migrateLibraryToV4; for identical logical
// data the two produced different JSON (missing createdAt/updatedAt stamps,
// stale protected flags, order coercion), so every guarded write could report a
// false "external changes" conflict. Both sides now use the exact same pipeline.
function normalizeLibraryState(raw) {
  return ensureLibraryShape(LibraryModel.migrateLibraryToV4(raw, DEFAULT_CATEGORIES).data);
}


// Strict ZIP entry classification (TZ 4.1). Pure function: no DOM, no library
// access. An explicit recognized `type` always wins over optional dependency
// fields: a palette export may legitimately carry a `background` dependency,
// which must never re-classify the whole file as a background.
function classifyZipEntry(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { kind: 'invalid', reason: 'в файле отсутствует объект элемента' };
  }
  const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const rawType = typeof parsed.type === 'string' ? parsed.type.trim() : '';
  if (rawType === 'esds-palette') {
    return {
      kind: 'palette',
      item: isObject(parsed.palette) ? parsed.palette : parsed,
      background: isObject(parsed.background) ? parsed.background : null,
      blockStyle: isObject(parsed.blockStyle) ? parsed.blockStyle : null
    };
  }
  if (rawType === 'esds-background') {
    return { kind: 'background', item: isObject(parsed.background) ? parsed.background : parsed };
  }
  if (rawType === 'esds-block-style') {
    return { kind: 'unsupported', reason: 'стили блоков не поддерживаются ZIP-импортом палитр и фонов' };
  }
  if (rawType) {
    return { kind: 'unknown', reason: 'неизвестный тип элемента: ' + rawType };
  }
  // Legacy files without `type`: decide only by unambiguous structure.
  // A `background` field alone is NOT a background marker while a recognizable
  // palette payload is present (it is the palette's dependency).
  if (isObject(parsed.palette)) {
    return {
      kind: 'palette',
      item: parsed.palette,
      background: isObject(parsed.background) ? parsed.background : null,
      blockStyle: isObject(parsed.blockStyle) ? parsed.blockStyle : null
    };
  }
  if (isObject(parsed.background)) {
    return { kind: 'background', item: parsed.background };
  }
  // Bare legacy palette object (roles object without a wrapper).
  if (isObject(parsed.roles)) {
    return { kind: 'palette', item: parsed, background: null, blockStyle: null };
  }
  return { kind: 'invalid', reason: 'не удалось определить формат элемента ESDS (нет type, palette или background)' };
}


// TZ 4.1 (ZIP-001/ZIP-002): nested ZIPs repeat their root name as the first
// category path segment ("Pack.zip" -> "Pack/..."). When that leading segment
// only duplicates the chosen destination (its name or its path), collapse it
// instead of creating "Pack/Pack" inside the destination. Consecutive duplicate
// segments ("A/A/B") collapse as well.
function esdsNormalizeZipCategoryPath(rawPath, destinationPath, destinationName) {
  const segments = String(rawPath || '').split('/').map(part => String(part || '').trim()).filter(Boolean);
  const collapsed = [];
  for (const segment of segments) {
    if (collapsed.length && collapsed[collapsed.length - 1].toLocaleLowerCase() === segment.toLocaleLowerCase()) continue;
    collapsed.push(segment);
  }
  const redundant = new Set(String(destinationPath || '').split('/')
    .map(part => part.trim().toLocaleLowerCase()).filter(Boolean));
  const destinationKey = String(destinationName || '').trim().toLocaleLowerCase();
  if (destinationKey) redundant.add(destinationKey);
  while (collapsed.length > 1 && redundant.has(collapsed[0].toLocaleLowerCase())) collapsed.shift();
  return collapsed.join('/');
}

// Tombstones for built-in default categories the user deleted: keep them from
// being resurrected by ensureLibraryShape / migrateLibraryToV4 on the next reload.
function esdsRecordDeletedDefaults(data, kind, removedCategoryIds) {
  if (!Array.isArray(removedCategoryIds) || !removedCategoryIds.length) return;
  const defaults = DEFAULT_CATEGORIES[kind] || [];
  const matched = defaults.filter(def => removedCategoryIds.some(id => String(id) === def.id));
  if (!matched.length) return;
  if (!data.deletedDefaults || typeof data.deletedDefaults !== 'object') data.deletedDefaults = {};
  if (!Array.isArray(data.deletedDefaults[kind])) data.deletedDefaults[kind] = [];
  const tombstones = data.deletedDefaults[kind];
  matched.forEach(def => { if (!tombstones.includes(def.id)) tombstones.push(def.id); });
}

// Deepest shared ancestor of the given category ids ('' when they span several roots).
function esdsCommonAncestorId(categories, ids) {
  const valid = (ids || []).map(String).filter(id => categories.some(category => category.id === id));
  if (!valid.length) return '';
  if (valid.length === 1) return valid[0];
  const chains = valid.map(id => {
    const chain = [];
    let node = categories.find(category => category.id === id);
    const seen = new Set();
    while (node && !seen.has(node.id)) { seen.add(node.id); chain.unshift(node.id); const parentId = node.parentId; node = parentId ? categories.find(category => category.id === parentId) : null; }
    return chain;
  });
  let prefixChain = chains[0];
  for (const chain of chains.slice(1)) {
    const next = [];
    for (let i = 0; i < Math.min(prefixChain.length, chain.length); i++) {
      if (prefixChain[i] !== chain[i]) break;
      next.push(prefixChain[i]);
    }
    prefixChain = next;
  }
  return prefixChain[prefixChain.length - 1] || '';
}

function normalizeClasses(value) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === 'string') return value.split(/[\s,]+/).filter(Boolean);
  return [];
}

// Remove only ESDS-owned class tokens from HTML tags in note content.
// Fenced code blocks are protected so literal examples remain untouched.
function stripEsdsClassesFromNoteContent(content) {
  if (typeof content !== 'string' || !content) return content;
  // These study-* classes are semantic wrappers used by ESDS lesson notes.
  // Keep the span and its text, but remove the class that supplies its colour.
  const studyClasses = new Set([
    'study-en', 'study-ipa', 'study-translation', 'study-term',
    'study-definition', 'study-focus', 'study-focus-secondary', 'study-focus-soft'
  ]);
  const parts = content.split(/(^|\n)(```[^\n]*\n[\s\S]*?\n```|~~~[^\n]*\n[\s\S]*?\n~~~)(?=\n|$)/g);
  return parts.map((part, index) => {
    if (index % 3 === 2) return part;
    return part.replace(/<([a-z][\w:-]*)(\s[^<>]*?)?>/gi, (tag, name, attrs = '') => {
      if (!/\bclass\s*=\s*([\"'])/i.test(attrs)) return tag;
      const nextAttrs = attrs.replace(/\s+class\s*=\s*([\"'])(.*?)\1/gi, (attribute, quote, value) => {
        const kept = value.split(/\s+/).filter(Boolean).filter(token =>
          !token.toLowerCase().startsWith('esds-') && !studyClasses.has(token.toLowerCase())
        );
        return kept.length ? ` class=${quote}${kept.join(' ')}${quote}` : '';
      });
      return `<${name}${nextAttrs}>`;
    });
  }).join('');
}

// Remove ESDS-owned classes from the live DOM of a specific open note.
// Obsidian can keep cssclasses-derived classes on an already-rendered Markdown
// view after vault.process() has updated the file. ESDS Callout CSS is scoped
// to .markdown-preview-view.esds-note / .markdown-source-view.esds-note, so
// removing the classes from the view roots immediately restores the theme CSS.
function stripEsdsClassesFromOpenViews(app, file, isOwnedClass) {
  if (!app || !file || !app.workspace || typeof app.workspace.getLeavesOfType !== 'function') return 0;
  const studyClasses = new Set([
    'study-en', 'study-ipa', 'study-translation', 'study-term',
    'study-definition', 'study-focus', 'study-focus-secondary', 'study-focus-soft'
  ]);
  let removedCount = 0;
  const leaves = app.workspace.getLeavesOfType('markdown') || [];

  leaves.forEach(leaf => {
    const view = leaf && leaf.view;
    if (!view || !view.file || view.file.path !== file.path) return;

    // Refresh the rendered preview/editor first, then strip stale class tokens
    // from the resulting DOM. Do not clear inline styles: this plugin's inline
    // Callout styles are used only by its own settings previews, not note blocks.
    try {
      if (view.previewMode && typeof view.previewMode.rerender === 'function') {
        view.previewMode.rerender(true);
      }
    } catch (error) {
      console.debug('ESDS: Markdown preview refresh skipped during formatting reset.', error);
    }
    try {
      if (view.editor && typeof view.editor.refresh === 'function') view.editor.refresh();
    } catch (error) {
      console.debug('ESDS: Markdown editor refresh skipped during formatting reset.', error);
    }

    const roots = [];
    const outerRoot = view.containerEl || null;
    const innerRoot = view.contentEl || null;
    if (outerRoot) roots.push(outerRoot);
    if (innerRoot && (!outerRoot || typeof outerRoot.contains !== 'function' || !outerRoot.contains(innerRoot))) {
      roots.push(innerRoot);
    }
    roots.forEach(root => {
      const elements = [root];
      if (typeof root.querySelectorAll === 'function') {
        elements.push(...root.querySelectorAll('[class]'));
      }
      elements.forEach(element => {
        if (!element || !element.classList) return;
        Array.from(element.classList).forEach(className => {
          const lower = String(className).toLowerCase();
          const owned = lower.startsWith('esds-') ||
            lower.startsWith(String(NOTE_STYLE_CLASS_PREFIX).toLowerCase()) ||
            studyClasses.has(lower) ||
            (typeof isOwnedClass === 'function' && isOwnedClass(className));
          if (owned && element.classList.contains(className)) {
            element.classList.remove(className);
            removedCount += 1;
          }
        });
      });
    });
  });

  return removedCount;
}

// Remove ESDS-owned class tokens from the cssclasses frontmatter property
// without reserializing the rest of YAML. Every other property, comment and
// value remains byte-for-byte intact. The original cssclasses key is retained
// as an empty list when no classes remain.
function stripEsdsClassesFromFrontmatter(content, isOwnedClass) {
  if (typeof content !== 'string' || !content) return content;
  const match = content.match(/^(---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/);
  if (!match) return content;

  // Parse only to understand the value of cssclasses. The original YAML is
  // edited surgically below, so unrelated Properties and YAML formatting stay.
  const frontmatter = parseYaml(match[2]);
  if (!frontmatter || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) return content;
  if (!Object.prototype.hasOwnProperty.call(frontmatter, 'cssclasses')) return content;

  const originalValue = frontmatter.cssclasses;
  const retained = normalizeClasses(originalValue).filter(name => {
    const lower = name.toLowerCase();
    return !isOwnedClass(name) &&
      !lower.startsWith('esds-') &&
      !lower.startsWith(String(NOTE_STYLE_CLASS_PREFIX).toLowerCase());
  });

  const lines = match[2].split(/\r\n|\n|\r/);
  const keyIndex = lines.findIndex(line => /^(['"]?cssclasses['"]?)\s*:/i.test(line));
  if (keyIndex < 0) return content;
  const keyMatch = lines[keyIndex].match(/^(['"]?cssclasses['"]?)\s*:/i);
  if (!keyMatch) return content;

  // A block value may contain indented list items and blank lines. Stop at
  // the next non-empty top-level YAML key/comment so no adjacent property is
  // swallowed when the class list is replaced.
  let blockEnd = keyIndex + 1;
  while (blockEnd < lines.length) {
    const line = lines[blockEnd];
    if (line.trim() && !/^\s/.test(line)) break;
    blockEnd += 1;
  }

  const indent = '';
  const key = keyMatch[1];
  let replacement;
  if (typeof originalValue === 'string') {
    replacement = [`${indent}${key}: ${JSON.stringify(retained.join(' '))}`];
  } else if (retained.length) {
    replacement = [`${indent}${key}:`, ...retained.map(name => `${indent}  - ${JSON.stringify(name)}`)];
  } else {
    replacement = [`${indent}${key}: []`];
  }

  const newline = match[2].includes('\r\n') ? '\r\n' : (match[2].includes('\r') ? '\r' : '\n');
  const updatedFrontmatter = [
    ...lines.slice(0, keyIndex),
    ...replacement,
    ...lines.slice(blockEnd)
  ].join(newline);

  return match[1] + updatedFrontmatter + match[3] + content.slice(match[0].length);
}

function slugify(value) {
  return String(value || 'custom').toLowerCase().trim()
    .replace(/[^a-z0-9а-яё]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/[а-яё]/g, ch => ({ а:'a', б:'b', в:'v', г:'g', д:'d', е:'e', ё:'e', ж:'zh', з:'z', и:'i', й:'i', к:'k', л:'l', м:'m', н:'n', о:'o', п:'p', р:'r', с:'s', т:'t', у:'u', ф:'f', х:'h', ц:'ts', ч:'ch', ш:'sh', щ:'shch', ъ:'', ы:'y', ь:'', э:'e', ю:'yu', я:'ya' }[ch] || ''))
    .slice(0, 48) || 'custom';
}

// Search query normalization shared by all catalog search fields:
// case-insensitive, trimmed, and repeated inner whitespace collapsed,
// so "  термин   " and "термин" behave identically.
function esdsNormalizeSearchQuery(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

// Collect color-like strings (HEX etc.) from an item so search can match
// palette/background colors, e.g. "#7c5cff" or "7c5cff".
function esdsItemColorHaystack(item) {
  const colors = [];
  const push = value => { if (typeof value === 'string' && value.trim()) colors.push(value.trim().toLocaleLowerCase()); };
  const walk = value => {
    if (!value) return;
    if (typeof value === 'string') { push(value); return; }
    if (typeof value === 'object') { Object.values(value).forEach(walk); return; }
  };
  if (item && typeof item === 'object') {
    walk(item.roles);
    walk(item.colors);
    push(item.light);
    push(item.dark);
    push(item.textColor);
    push(item.darkTextColor);
  }
  return colors;
}

// Full searchable text for a catalog item: name/label, description/mood,
// owning category name and color values (HEX search).
function esdsItemSearchHaystack(item, categoryName) {
  const parts = [
    item && item.name,
    item && item.label,
    item && item.description,
    item && item.mood,
    categoryName,
    ...(item ? esdsItemColorHaystack(item) : [])
  ];
  return parts.filter(part => typeof part === 'string').join(' ').toLocaleLowerCase();
}


function esdsUniqueName(requested, existingNames, maxLength = 100) {
  const base = String(requested || 'Новый элемент').trim().slice(0, maxLength) || 'Новый элемент';
  const used = new Set((existingNames || []).map(value => String(value || '').trim().toLocaleLowerCase()).filter(Boolean));
  if (!used.has(base.toLocaleLowerCase())) return base;
  let index = 2, candidate = '';
  do { const suffix = ` (${index++})`; candidate = base.slice(0, Math.max(1, maxLength - suffix.length)).trimEnd() + suffix; }
  while (used.has(candidate.toLocaleLowerCase()));
  return candidate;
}
function esdsUniqueId(base, existingIds) {
  const root = String(base || 'custom'), used = new Set((existingIds || []).map(value => String(value || '').toLowerCase()));
  if (!used.has(root.toLowerCase())) return root;
  let index = 2, candidate = '';
  do { candidate = `${root}-${index++}`; } while (used.has(candidate.toLowerCase()));
  return candidate;
}

function isHexColor(value) {
  return typeof value === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value);
}

function isValidPaletteColor(value) {
  return isHexColor(value) || (Array.isArray(value) && value.length === 3 && value.every(n => Number.isFinite(n) && n >= 0 && n <= 255));
}

function rgbValue(value) {
  if (Array.isArray(value) && value.length === 3 && value.every(n => Number.isFinite(n) && n >= 0 && n <= 255)) return value.join(', ');
  if (isHexColor(value)) {
    let hex = value.slice(1);
    if (hex.length === 3) hex = hex.split('').map(x => x + x).join('');
    if (hex.length >= 6) return [parseInt(hex.slice(0,2),16), parseInt(hex.slice(2,4),16), parseInt(hex.slice(4,6),16)].join(', ');
  }
  return '120, 120, 120';
}

function colorToHex(value) {
  if (Array.isArray(value) && value.length === 3 && value.every(n => Number.isFinite(n) && n >= 0 && n <= 255)) {
    return `#${value.map(n => Math.round(n).toString(16).padStart(2, '0')).join('')}`;
  }
  if (isHexColor(value)) {
    let hex = value.slice(1).toLowerCase();
    if (hex.length === 3) hex = hex.split('').map(ch => ch + ch).join('');
    if (hex.length >= 6) return `#${hex.slice(0, 6)}`;
  }
  return '#787878';
}

function safeCssBackground(value) {
  if (typeof value !== 'string' || value.length > 600) return false;
  if (/[;{}<>]|url\s*\(|expression\s*\(/i.test(value)) return false;
  if (/^#[0-9a-f]{3,8}$/i.test(value)) return true;
  const layers = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth < 0) return false;
    } else if (char === ',' && depth === 0) {
      layers.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (depth !== 0) return false;
  layers.push(value.slice(start).trim());
  return layers.length >= 1 && layers.length <= 3
    && layers.every(layer => /^(linear|radial)-gradient\([a-z0-9\s#%,.%()-]+\)$/i.test(layer));
}

function clone(value) {
  if (typeof structuredClone === 'function') {
    try { return structuredClone(value); } catch (error) { /* JSON-safe fallback below. */ }
  }
  return JSON.parse(JSON.stringify(value));
}

// Schema 4 stores one canonical color set; legacy alternate dark fields are discarded.
function normalizeSingleModePalette(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const palette = clone(raw);
  ['dark', 'darkCallouts', 'darkCalloutFills', 'darkCalloutTexts', 'darkCalloutBorders'].forEach(key => delete palette[key]);
  // New independent role for foreign letters; migrate older schema-4 palettes safely.
  if (!palette.roles || typeof palette.roles !== 'object' || Array.isArray(palette.roles)) palette.roles = {};
  if (!isHexColor(palette.roles.letter)) {
    palette.roles.letter = isHexColor(palette.roles.en) ? palette.roles.en
      : (isHexColor(palette.roles.ipa) ? palette.roles.ipa : '#8b5cf6');
  }
  return palette;
}

function makePaletteEmbeddedBackgroundCss(palette) {
  const asset = palette && palette.backgroundAsset;
  if (!palette || !asset || typeof asset !== 'object' || !palette.id || !asset.id
    || !/^[a-z0-9_-]+$/i.test(String(palette.id)) || !/^[a-z0-9_-]+$/i.test(String(asset.id))
    || !safeCssBackground(asset.light) || !safeCssBackground(asset.dark || asset.light)) return '';
  const paletteClass = 'esds-palette-' + palette.id;
  const backgroundClass = asset.id;
  const light = asset.light;
  const dark = asset.dark || asset.light;
  const fg = isHexColor(asset.textColor) ? colorToHex(asset.textColor) : '#302d31';
  const darkFg = isHexColor(asset.darkTextColor) ? colorToHex(asset.darkTextColor) : '#e9eaf0';
  const lightSelector = `.markdown-preview-view.esds-note.${paletteClass}.${backgroundClass},.markdown-source-view.esds-note.${paletteClass}.${backgroundClass}`;
  const darkSelector = `body.theme-dark .markdown-preview-view.esds-note.${paletteClass}.${backgroundClass},body.theme-dark .markdown-source-view.esds-note.${paletteClass}.${backgroundClass}`;
  const headings = '.markdown-preview-view.esds-note.' + paletteClass + '.' + backgroundClass + ' h1,.markdown-preview-view.esds-note.' + paletteClass + '.' + backgroundClass + ' h2,.markdown-preview-view.esds-note.' + paletteClass + '.' + backgroundClass + ' h3,.markdown-preview-view.esds-note.' + paletteClass + '.' + backgroundClass + ' h4,.markdown-preview-view.esds-note.' + paletteClass + '.' + backgroundClass + ' h5,.markdown-preview-view.esds-note.' + paletteClass + '.' + backgroundClass + ' h6';
  return lightSelector + '{--note-background:' + light + ';--esds-bg-fg:' + fg + ';--text-normal:' + fg + ';color:' + fg + ';}\n'
    + darkSelector + '{--note-background:' + dark + ';--esds-bg-fg:' + darkFg + ';--text-normal:' + darkFg + ';color:' + darkFg + ';}\n'
    + headings + '{color:var(--esds-heading,var(--esds-bg-fg));}';
}

function makePaletteCss(palette) {
  const cls = `esds-palette-${palette.id}`;
  const roles = normalizeSingleModePalette(palette).roles || {};
  const callouts = palette.callouts || {};
  const selectors = [
    `.markdown-preview-view.esds-note.${cls}`,
    `.markdown-source-view.esds-note.${cls}`,
    `.esds-preview.${cls}`
  ].join(',');
  const roleVars = ROLE_KEYS.map(key => `--esds-${key}: ${isHexColor(roles[key]) ? roles[key] : '#777777'};`).join(' ');
  const calloutVars = CALLOUT_KEYS.map(key => `--esds-callout-${key}: ${rgbValue(callouts[key])};`).join(' ');
  const mapVars = (fill, text, border) => CALLOUT_KEYS.map(key => {
    const vars = [];
    if (fill && fill[key] && isValidPaletteColor(fill[key])) vars.push(`--esds-callout-fill-${key}:${rgbValue(fill[key])};`);
    if (text && text[key] && isValidPaletteColor(text[key])) vars.push(`--esds-callout-text-${key}:${rgbValue(text[key])};`);
    if (border && border[key] && isValidPaletteColor(border[key])) vars.push(`--esds-callout-border-${key}:${rgbValue(border[key])};`);
    return vars.join(' ');
  }).join(' ');
  const extraVars = mapVars(palette.calloutFills, palette.calloutTexts, palette.calloutBorders);
  const frameCss = CALLOUT_KEYS.map(type => {
    const frame = (palette.calloutFrames && palette.calloutFrames[type]) || { preset: 'classic', width: 1.5, radius: 10 };
    if (!BLOCK_FRAME_PRESET_KEYS.includes(frame.preset)) return '';
    const preset = NOTE_STYLE_FRAME_PRESETS[frame.preset] || NOTE_STYLE_FRAME_PRESETS.classic;
    const width = Math.max(0, Math.min(8, Number.isFinite(Number(frame.width)) ? Number(frame.width) : 1.5));
    const radius = Math.max(0, Math.min(32, Number.isFinite(Number(frame.radius)) ? Number(frame.radius) : 10));
    const widths = ['top','right','bottom','left'].map(side => preset.style !== 'none' && preset.sides[side] ? `${width}px` : '0px').join(' ');
    const noteSelector = `.markdown-preview-view.esds-note:not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).esds-frames-from-palette.${cls} .callout[data-callout="${type}"],.markdown-source-view.esds-note:not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).esds-frames-from-palette.${cls} .callout[data-callout="${type}"]`;
    const previewSelector = `.esds-preview.esds-frames-from-palette.${cls} .esds-demo-callout.esds-callout-${type}`;
    return `${noteSelector},${previewSelector}{border-style:${preset.style} !important;border-width:${widths} !important;border-radius:${radius}px !important;}`;
  }).join('\n');
  return `${selectors}{${roleVars} ${calloutVars} ${extraVars}}\n${frameCss}`;
}

function mergeStyleProps(base, override) {
  return { ...(base || {}), ...(override || {}) };
}

function stylePropsToVars(props) {
  if (!props) return '';
  const ranges = {
    backgroundOpacity: [0, 1, ''], borderOpacity: [0, 1, ''],
    borderRadius: [0, 32, 'px'], borderWidth: [0, 8, 'px'],
    paddingY: [0, 40, 'px'], paddingX: [0, 48, 'px'], gap: [0, 32, 'px'],
    titleWeight: [100, 900, ''], titleSize: [8, 32, 'px'], bodySize: [8, 28, 'px'], bodyWeight: [100, 900, '']
  };
  const parts = [];
  Object.entries(ranges).forEach(([key, [min, max, unit]]) => {
    if (props[key] == null) return;
    const number = Number(props[key]);
    if (!Number.isFinite(number)) return;
    const safe = Math.min(max, Math.max(min, number));
    parts.push(`--esds-block-${({ backgroundOpacity: 'opacity', borderOpacity: 'border-opacity', borderRadius: 'radius', borderWidth: 'border-width', paddingY: 'padding-y', paddingX: 'padding-x', gap: 'gap', titleWeight: 'title-weight', titleSize: 'title-size', bodySize: 'body-size', bodyWeight: 'body-weight' })[key]}:${safe}${unit}`);
  });
  return parts.join(';');
}

function makeBlockStyleCss(style) {
  if (!style || !/^[a-z0-9][a-z0-9-]{0,89}$/.test(style.id || '') || BUILTIN_BLOCK_STYLES.some(item => item.id === style.id) || style.source === 'builtin') return '';
  const cls = `esds-blocks-${style.id}`;
  const lightBase = mergeStyleProps(BASE_BLOCK_STYLE.light, (style.style && style.style.light) || {});
  const darkBase = mergeStyleProps(BASE_BLOCK_STYLE.dark, (style.style && style.style.dark) || {});
  const lightVars = stylePropsToVars(lightBase);
  const darkVars = stylePropsToVars(darkBase);

  let css = `
.markdown-preview-view.esds-note:not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls} .callout,
.markdown-source-view.esds-note:not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls} .callout,
.esds-preview.${cls} { ${lightVars} }
body.theme-dark .markdown-preview-view.esds-note:not([class*="esds-palette-"]):not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls} .callout,
body.theme-dark .markdown-source-view.esds-note:not([class*="esds-palette-"]):not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls} .callout,
body.theme-dark .esds-preview:not([class*="esds-palette-"]).${cls} { ${darkVars} }
`;

  // Per-callout overrides
  const overrides = style.calloutOverrides || {};
  Object.keys(overrides).filter(type => CALLOUT_KEYS.includes(type)).forEach(type => {
    const ov = overrides[type] || {};
    const lightOv = mergeStyleProps(lightBase, ov.light || {});
    const darkOv = mergeStyleProps(darkBase, ov.dark || {});
    const lVars = stylePropsToVars(lightOv);
    const dVars = stylePropsToVars(darkOv);
    if (lVars) {
      css += `.markdown-preview-view.esds-note:not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls} .callout[data-callout="${type}"],.esds-preview.${cls} .esds-callout-${type},.esds-preview.${cls} .esds-demo-callout.esds-callout-${type}{${lVars}}\n`;
    }
    if (dVars) {
      css += `body.theme-dark .markdown-preview-view.esds-note:not([class*="esds-palette-"]):not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls} .callout[data-callout="${type}"],body.theme-dark .esds-preview:not([class*="esds-palette-"]).${cls} .esds-callout-${type},body.theme-dark .esds-preview:not([class*="esds-palette-"]).${cls} .esds-demo-callout.esds-callout-${type}{${dVars}}\n`;
    }
  });

  // Frame presets are part of the block style itself. Note-local styling has
  // higher selector specificity and can still override these defaults.
  const frameConfig = {
    classic: { style: 'solid', sides: { top: true, right: true, bottom: true, left: true } },
    dashed: { style: 'dashed', sides: { top: true, right: true, bottom: true, left: true } },
    dotted: { style: 'dotted', sides: { top: true, right: true, bottom: true, left: true } },
    double: { style: 'double', sides: { top: true, right: true, bottom: true, left: true } },
    left: { style: 'solid', sides: { top: false, right: false, bottom: false, left: true } },
    none: { style: 'none', sides: { top: false, right: false, bottom: false, left: false } },
    top: { style: 'solid', sides: { top: true, right: false, bottom: false, left: false } }
  };
  ['light', 'dark'].forEach(mode => {
    const modePrefix = mode === 'dark' ? 'body.theme-dark ' : '';
    const modeBase = mode === 'dark' ? darkBase : lightBase;
    CALLOUT_KEYS.forEach(type => {
      const presetId = style.frameOverrides && style.frameOverrides[type] || style.framePreset || 'classic';
      const preset = frameConfig[presetId] || frameConfig.classic;
      const calloutModeProps = mergeStyleProps(modeBase, (((style.calloutOverrides || {})[type] || {})[mode]) || {});
      const parsedWidth = Number(calloutModeProps.borderWidth);
      const width = Number.isFinite(parsedWidth) ? Math.max(0, Math.min(8, parsedWidth)) : 1;
      const widths = ['top', 'right', 'bottom', 'left'].map(side => preset.style !== 'none' && preset.sides[side] ? `${width}px` : '0px').join(' ');
      const declaration = `border-style:${preset.style} !important;border-width:${widths} !important;`;
      css += `${modePrefix}.markdown-preview-view.esds-note:not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls}:not(.esds-frames-from-palette) .callout[data-callout="${type}"],${modePrefix}.markdown-source-view.esds-note:not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls}:not(.esds-frames-from-palette) .callout[data-callout="${type}"]{${declaration}}\n`;
      css += `${modePrefix}.esds-preview.${cls}:not(.esds-frames-from-palette) .esds-demo-callout.esds-callout-${type}{${declaration}}\n`;
    });
  });

  // Palette owns all callout colours. Legacy style.colors are retained in data
  // for backwards compatibility, but deliberately do not override the active palette.

  return css;
}

function normalizeBlockStyle(raw = {}) {
  raw = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = BUILTIN_BLOCK_STYLES.find(b => b.id === (raw.base || 'soft')) || BUILTIN_BLOCK_STYLES[0];
  const candidateId = String(raw.id || `user-blocks-${slugify(raw.name || 'style')}-${Date.now().toString(36).slice(-4)}`);
  const safeId = /^[a-z0-9-]{1,90}$/i.test(candidateId) && !BUILTIN_BLOCK_STYLES.some(item => item.id === candidateId.toLowerCase()) ? candidateId.toLowerCase() : `user-blocks-${slugify(candidateId)}-${Date.now().toString(36).slice(-4)}`;
  const safeOverrides = {};
  Object.keys(raw.calloutOverrides && typeof raw.calloutOverrides === 'object' ? raw.calloutOverrides : {}).filter(type => CALLOUT_KEYS.includes(type)).forEach(type => {
    const item = raw.calloutOverrides[type] || {};
    const cleanMode = mode => Object.fromEntries(Object.entries(item[mode] || {}).filter(([key, value]) => ['backgroundOpacity','borderOpacity','borderRadius','borderWidth','paddingY','paddingX','gap','titleWeight','titleSize','bodySize','bodyWeight'].includes(key) && Number.isFinite(Number(value))).map(([key, value]) => [key, Number(value)]));
    safeOverrides[type] = { light: cleanMode('light'), dark: cleanMode('dark') };
  });
  const safeColors = mode => Object.fromEntries(Object.entries((raw.colors && raw.colors[mode]) || {}).filter(([key, value]) => CALLOUT_KEYS.includes(key) && (isHexColor(value) || (Array.isArray(value) && value.length === 3 && value.every(n => Number.isFinite(n) && n >= 0 && n <= 255)))));
  const safeFrameOverrides = Object.fromEntries(Object.entries(raw.frameOverrides && typeof raw.frameOverrides === 'object' ? raw.frameOverrides : {})
    .filter(([type, preset]) => CALLOUT_KEYS.includes(type) && BLOCK_FRAME_PRESET_KEYS.includes(preset)));
  const style = {
    id: safeId,
    name: String(raw.name || 'Пользовательский стиль').slice(0, 120),
    description: String(raw.description || '').slice(0, 500),
    category: String(raw.category || 'Мои стили').slice(0, 80),
    source: raw.source === 'builtin' ? 'builtin' : 'user',
    order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : 50,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    base: base.id,
    framePreset: BLOCK_FRAME_PRESET_KEYS.includes(raw.framePreset) ? raw.framePreset : 'classic',
    frameOverrides: safeFrameOverrides,
    style: {
      light: mergeStyleProps(base.style.light, (raw.style && raw.style.light) || {}),
      dark:  mergeStyleProps(base.style.dark,  (raw.style && raw.style.dark)  || {})
    },
    calloutOverrides: safeOverrides,
    colors: { light: safeColors('light'), dark: safeColors('dark') },
    previewCallouts: Array.isArray(raw.previewCallouts)
      ? raw.previewCallouts.filter(type => CALLOUT_KEYS.includes(type)).slice(0, 12)
      : ['rule', 'example', 'important', 'tip', 'practice', 'success']
  };
  return style;
}


// Per-note block styling is embedded as a hidden comment in that note. It never
// writes to the shared ESDS library (data.json) or creates external files.
const NOTE_STYLE_MARKER = 'ESDS_NOTE_STYLE_V1';
const NOTE_STYLE_CLASS_PREFIX = 'esds-note-style-';
const CALLOUTS_DISABLED_ATTRIBUTE = 'data-esds-callouts-disabled';
const NEUTRAL_CALLOUTS_CLASS = 'esds-callouts-neutral';
const NOTE_STYLE_BORDER_TYPES = ['none', 'solid', 'dashed', 'dotted', 'double'];
const NOTE_STYLE_FRAME_PRESETS = {
  classic: { style: 'solid', sides: { top: true, right: true, bottom: true, left: true } },
  dashed: { style: 'dashed', sides: { top: true, right: true, bottom: true, left: true } },
  dotted: { style: 'dotted', sides: { top: true, right: true, bottom: true, left: true } },
  double: { style: 'double', sides: { top: true, right: true, bottom: true, left: true } },
  left: { style: 'solid', sides: { top: false, right: false, bottom: false, left: true } },
  none: { style: 'none', sides: { top: false, right: false, bottom: false, left: false } },
  top: { style: 'solid', sides: { top: true, right: false, bottom: false, left: false } }
};
const NOTE_STYLE_FRAME_PRESET_LABELS = [
  ['classic', 'Классическая'],
  ['dashed', 'Пунктирная'],
  ['dotted', 'Точечная'],
  ['double', 'Двойная'],
  ['left', 'Боковой акцент'],
  ['none', 'Без рамки'],
  ['top', 'Верхний акцент']
];
const NOTE_STYLE_PROP_RANGES = {
  backgroundOpacity: [0, 1], borderOpacity: [0, 1], borderWidth: [0, 8],
  borderRadius: [0, 24], paddingY: [4, 24], paddingX: [4, 28], gap: [0, 20],
  titleWeight: [400, 800], titleSize: [10, 20], bodySize: [10, 18]
};

function makeNoteStyleId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function safeNoteStyleId(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,44}$/i.test(value)
    ? value.toLowerCase() : null;
}

function encodeNoteStyleMarker(config) {
  return `<!-- ${NOTE_STYLE_MARKER}:${encodeURIComponent(JSON.stringify(config))} -->`;
}

function decodeNoteStyleMarker(content) {
  if (typeof content !== 'string') return null;
  const match = content.match(new RegExp(`<!--\\s*${NOTE_STYLE_MARKER}:([^\\s]+)\\s*-->`));
  if (!match) return null;
  try { return JSON.parse(decodeURIComponent(match[1])); }
  catch (error) { console.warn('ESDS local note style marker is invalid:', error); return null; }
}

function upsertNoteStyleMarker(content, config) {
  const marker = encodeNoteStyleMarker(config);
  const pattern = new RegExp(`<!--\\s*${NOTE_STYLE_MARKER}:[\\s\\S]*?-->`);
  if (pattern.test(content)) return content.replace(pattern, marker);
  const frontmatter = /^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/.exec(content);
  if (frontmatter) {
    const index = frontmatter[0].length;
    return `${content.slice(0, index)}${marker}\n${content.slice(index)}`;
  }
  return `${marker}\n${content}`;
}

function normalizeNoteStyleProps(value, defaults) {
  const out = { ...(defaults || {}) };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  Object.entries(NOTE_STYLE_PROP_RANGES).forEach(([key, [min, max]]) => {
    if (value[key] == null) return;
    const number = Number(value[key]);
    if (Number.isFinite(number)) out[key] = Math.min(max, Math.max(min, number));
  });
  return out;
}

function normalizeNoteBorder(value, defaults) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const defaultSides = (defaults && defaults.sides) || { top: true, right: true, bottom: true, left: true };
  const style = NOTE_STYLE_BORDER_TYPES.includes(source.style) ? source.style : ((defaults && defaults.style) || 'solid');
  const sides = source.sides && typeof source.sides === 'object' ? source.sides : {};
  return {
    style,
    sides: {
      top: sides.top == null ? !!defaultSides.top : !!sides.top,
      right: sides.right == null ? !!defaultSides.right : !!sides.right,
      bottom: sides.bottom == null ? !!defaultSides.bottom : !!sides.bottom,
      left: sides.left == null ? !!defaultSides.left : !!sides.left
    }
  };
}

function getNoteStyleFramePresetId(borderValue) {
  const border = normalizeNoteBorder(borderValue, null);
  if (border.style === 'none' || !Object.values(border.sides).some(Boolean)) return 'none';
  for (const [id, preset] of Object.entries(NOTE_STYLE_FRAME_PRESETS)) {
    if (border.style !== preset.style) continue;
    if (['top', 'right', 'bottom', 'left'].every(side => border.sides[side] === preset.sides[side])) return id;
  }
  return null;
}

function normalizeNoteStyleColors(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const result = {};
  ['all', ...CALLOUT_KEYS].forEach(key => {
    const item = source[key] && typeof source[key] === 'object' ? source[key] : {};
    const clean = {};
    ['fillColor', 'borderColor', 'textColor'].forEach(colorKey => {
      if (isHexColor(item[colorKey])) clean[colorKey] = colorToHex(item[colorKey]);
    });
    if (Object.keys(clean).length) result[key] = clean;
  });
  return result;
}

function normalizeLocalNoteStyle(raw = {}, fallbackId = null) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
  const id = safeNoteStyleId(raw.id) || safeNoteStyleId(fallbackId);
  if (!id) return null;
  const base = BUILTIN_BLOCK_STYLES.find(item => item.id === raw.base) || BUILTIN_BLOCK_STYLES[0];
  const styleSource = raw.style && typeof raw.style === 'object' ? raw.style : {};
  const calloutSource = raw.calloutOverrides && typeof raw.calloutOverrides === 'object' ? raw.calloutOverrides : {};
  const borderSource = raw.border && typeof raw.border === 'object' ? raw.border : {};
  const borderOverrideSource = raw.borderOverrides && typeof raw.borderOverrides === 'object' ? raw.borderOverrides : {};
  const colorsSource = raw.colors && typeof raw.colors === 'object' ? raw.colors : {};
  const calloutOverrides = {};
  const borderOverrides = {};
  CALLOUT_KEYS.forEach(type => {
    const source = calloutSource[type] && typeof calloutSource[type] === 'object' ? calloutSource[type] : {};
    const light = normalizeNoteStyleProps(source.light, {});
    const dark = normalizeNoteStyleProps(source.dark, {});
    if (Object.keys(light).length || Object.keys(dark).length) calloutOverrides[type] = { light, dark };
    const border = borderOverrideSource[type] && typeof borderOverrideSource[type] === 'object' ? borderOverrideSource[type] : {};
    const cleanBorderOverride = {};
    if (border.light) cleanBorderOverride.light = normalizeNoteBorder(border.light, null);
    if (border.dark) cleanBorderOverride.dark = normalizeNoteBorder(border.dark, null);
    if (Object.keys(cleanBorderOverride).length) borderOverrides[type] = cleanBorderOverride;
  });
  const cleanColorModes = mode => normalizeNoteStyleColors(colorsSource[mode]);
  return {
    id,
    name: String(raw.name || 'Локальное оформление заметки').slice(0, 100),
    base: base.id,
    frameSource: raw.frameSource === 'palette' ? 'palette' : 'local',
    style: {
      light: normalizeNoteStyleProps(styleSource.light, base.style.light),
      dark: normalizeNoteStyleProps(styleSource.dark, base.style.dark)
    },
    calloutOverrides,
    border: {
      light: normalizeNoteBorder(borderSource.light, null),
      dark: normalizeNoteBorder(borderSource.dark, null)
    },
    borderOverrides,
    colors: { light: cleanColorModes('light'), dark: cleanColorModes('dark') }
  };
}

function makeLocalNoteStyleCss(raw) {
  const config = normalizeLocalNoteStyle(raw);
  if (!config) return '';
  const cls = `${NOTE_STYLE_CLASS_PREFIX}${config.id}`;
  let css = '';
  ['light', 'dark'].forEach(mode => {
    const prefix = mode === 'dark' ? 'body.theme-dark ' : '';
    const allColors = (config.colors[mode] || {}).all || {};
    CALLOUT_KEYS.forEach(type => {
      const props = mergeStyleProps(config.style[mode], (config.calloutOverrides[type] && config.calloutOverrides[type][mode]) || {});
      const border = normalizeNoteBorder(
        (config.borderOverrides[type] && config.borderOverrides[type][mode]) || config.border[mode],
        config.border[mode]
      );
      const customColors = { ...allColors, ...(((config.colors[mode] || {})[type]) || {}) };
      const fallbackPalette = PALETTES[0];
      const fallbackCalloutColor = mode === 'dark'
        ? ((fallbackPalette.darkCallouts || fallbackPalette.callouts)[type] || fallbackPalette.callouts[type])
        : fallbackPalette.callouts[type];
      const declarations = [stylePropsToVars(props)];
      if (customColors.fillColor) declarations.push(`--esds-callout-fill-${type}:${rgbValue(customColors.fillColor)}`);
      if (customColors.borderColor) declarations.push(`--esds-callout-border-${type}:${rgbValue(customColors.borderColor)}`);
      if (customColors.textColor) declarations.push(`--esds-callout-text-${type}:${rgbValue(customColors.textColor)}`);
      declarations.push(`--callout-color:var(--esds-callout-border-${type},var(--esds-callout-${type},${rgbValue(fallbackCalloutColor)}))`);
      declarations.push(`--esds-callout-fill:var(--esds-callout-fill-${type},var(--esds-callout-${type},${rgbValue(fallbackCalloutColor)}))`);
      declarations.push(`--esds-callout-text:var(--esds-callout-text-${type},var(--esds-callout-${type},${rgbValue(fallbackCalloutColor)}))`);
      declarations.push(`--esds-callout-border:var(--esds-callout-border-${type},var(--esds-callout-${type},${rgbValue(fallbackCalloutColor)}))`);
      declarations.push(`--callout-background-opacity:${props.backgroundOpacity}`);
      declarations.push(`--callout-border-opacity:${props.borderOpacity}`);
      if (config.frameSource === 'local') {
        const widths = ['top', 'right', 'bottom', 'left'].map(side => border.style !== 'none' && border.sides[side] ? `${props.borderWidth}px` : '0px').join(' ');
        declarations.push(`border-style:${border.style === 'none' ? 'none' : border.style} !important`);
        declarations.push(`border-width:${widths} !important`);
        declarations.push(`border-radius:${props.borderRadius}px !important`);
      }
      declarations.push(`padding:${props.paddingY}px ${props.paddingX}px !important`);
      declarations.push('box-shadow:none !important');
      declarations.push(`border-color:rgba(var(--esds-callout-border),${props.borderOpacity}) !important`);
      declarations.push(`background-color:rgba(var(--esds-callout-fill),${props.backgroundOpacity}) !important`);
      const selector = `${prefix}.markdown-preview-view.esds-note:not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls} .callout[data-callout="${type}"],${prefix}.markdown-source-view.esds-note:not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls} .callout[data-callout="${type}"]`;
      css += `${selector}{${declarations.filter(Boolean).join(';')}}\n`;
      const titleSelector = `${prefix}.markdown-preview-view.esds-note:not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls} .callout[data-callout="${type}"] .callout-title,${prefix}.markdown-source-view.esds-note:not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls} .callout[data-callout="${type}"] .callout-title`;
      css += `${titleSelector}{color:rgb(var(--esds-callout-text)) !important;gap:${props.gap}px !important;font-size:${props.titleSize}px !important;font-weight:${props.titleWeight} !important}\n`;
      const contentSelector = `${prefix}.markdown-preview-view.esds-note:not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls} .callout[data-callout="${type}"] .callout-content,${prefix}.markdown-source-view.esds-note:not([${CALLOUTS_DISABLED_ATTRIBUTE}="true"]).${cls} .callout[data-callout="${type}"] .callout-content`;
      css += `${contentSelector}{color:rgb(var(--esds-callout-text)) !important;font-size:${props.bodySize}px !important}\n`;
    });
  });
  return css;
}

class PreviewModal extends Modal {
  constructor(app, studio) { super(app); this.studio = studio; }
  onOpen() {
    this.modalEl.addClass('esds-preview-modal');
    this.contentEl.addClass('esds-preview-modal-content');
    this.render();
  }
  onClose() { this.contentEl.empty(); }
  render() {
    const p = this.studio.selectedPalette;
    const b = this.studio.selectedBackground;
    const root = this.contentEl; root.empty();

    const header = root.createDiv({ cls: 'esds-header esds-preview-modal-header' });
    const title = header.createDiv({ cls: 'esds-heading-wrap' });
    title.createEl('h2', { text: 'Предпросмотр оформления' });
    title.createEl('p', { text: `${p.name} · ${b.label || b.name} · Геометрия рамок палитры` });

    const preview = root.createDiv({ cls: `esds-preview ${p.id} esds-palette-${p.id} ${b.id} esds-frames-from-palette` });
    this.studio.renderPreview(preview);

    const actions = root.createDiv({ cls: 'esds-preview-actions' });
    const apply = actions.createEl('button', { cls: 'esds-button esds-primary esds-btn-teal', text: '✓ Применить', attr: { type: 'button', 'data-esds-action': 'preview.apply' } });
    apply.setAttribute('data-esds-action', 'preview.apply');
    apply.addEventListener('click', () => esdsRunBusy(apply, { busyText: 'Применяем…' }, async () => {
      const ok = await this.studio.applySelected();
      if (ok) { this.close(); this.studio.close(); }
      return ok;
    }));

    const cancel = actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Закрыть', attr: { type: 'button', 'data-esds-action': 'modal.close' } });
    cancel.addEventListener('click', () => this.close());

    const alreadyFavorite = this.studio.isFavorite();
    const fav = actions.createEl('button', { cls: 'esds-button esds-btn-coral', text: alreadyFavorite ? '★ В избранном' : '☆ В избранное', attr: { type: 'button', 'data-esds-action': 'combo.favorite' } });
    if (alreadyFavorite) fav.addClass('is-saved');
    fav.addEventListener('click', async () => {
      const added = await this.studio.addFavorite();
      fav.setText(added ? '★ В избранном' : '★ Уже в избранном');
      fav.addClass('is-saved');
    });
  }
}

class LibraryItemPreviewModal extends Modal {
  constructor(app, studio, kind, items, index = 0) {
    super(app);
    this.studio = studio;
    this.kind = kind;
    this.items = Array.isArray(items) ? items : [];
    this.index = Math.max(0, Math.min(index, this.items.length - 1));
    this.mode = document.body.classList.contains('theme-dark') ? 'dark' : 'light';
    this.touchStartX = null;
  }
  onOpen() {
    this.modalEl.addClass('esds-preview-modal', 'esds-library-preview-modal');
    this.contentEl.addClass('esds-preview-modal-content', 'esds-library-preview-content');
    this.render();
  }
  onClose() { this.contentEl.empty(); }
  current() { return this.items[this.index]; }
  render() {
    const root = this.contentEl;
    root.empty();
    const item = this.current();
    if (!item) return;
    const s = this.studio;
    const palette = this.kind === 'palette' ? item : s.selectedPalette;
    const background = this.kind === 'background' ? item : (this.kind === 'palette' ? (s.resolvePaletteBackground(item) || s.selectedBackground) : s.selectedBackground);
    const block = this.kind === 'blockStyle' ? item : s.getPreferredBlockStyle(palette);
    const name = item.name || item.label || 'Элемент оформления';

    const header = root.createDiv({ cls: 'esds-header esds-preview-modal-header' });
    const heading = header.createDiv({ cls: 'esds-heading-wrap' });
    heading.createEl('h2', { text: name });
    heading.createEl('p', { text: `${this.kind === 'palette' ? 'Палитра' : this.kind === 'background' ? 'Фон заметки' : 'Стиль блоков'} · ${item.category || item.group || 'Моя библиотека'} · ${this.index + 1} из ${this.items.length}` });

    if (this.kind !== 'palette') {
      const modeBar = root.createDiv({ cls: 'esds-library-preview-mode' });
      ['light', 'dark'].forEach(mode => {
        const button = modeBar.createEl('button', { cls: `esds-button esds-btn-quiet${this.mode === mode ? ' is-active' : ''}`, text: mode === 'light' ? '☀ Светлая' : '☾ Тёмная', attr: { type: 'button', 'data-esds-action': mode === 'light' ? 'preview.theme.light' : 'preview.theme.dark', 'aria-pressed': this.mode === mode ? 'true' : 'false' } });
        button.addEventListener('click', () => { this.mode = mode; this.render(); });
      });
    }

    const preview = root.createDiv({ cls: `esds-library-large-preview esds-preview ${palette.id} esds-palette-${palette.id} ${background.id || ''} esds-frames-from-palette` });
    // Palette preview is one fixed design, not two theme variants.
    s.setPreviewTheme(preview, palette, background, block, this.kind === 'palette' ? 'light' : this.mode);
    if (this.kind === 'palette') s.renderPaletteRichSampleContent(preview);
    else if (this.kind === 'background') s.renderMiniNote(preview, true);
    else s.renderBlockGallery(preview, item.previewCallouts || ['rule', 'example', 'important', 'tip', 'warning', 'success']);

    const navigation = root.createDiv({ cls: 'esds-library-preview-navigation' });
    const previous = navigation.createEl('button', { cls: 'esds-button esds-btn-quiet', text: '‹ Предыдущий', attr: { type: 'button', 'data-esds-action': 'library-preview.prev' } });
    previous.disabled = this.items.length < 2;
    previous.addEventListener('click', () => { this.index = (this.index - 1 + this.items.length) % this.items.length; this.render(); });
    const next = navigation.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Следующий ›', attr: { type: 'button', 'data-esds-action': 'library-preview.next' } });
    next.disabled = this.items.length < 2;
    next.addEventListener('click', () => { this.index = (this.index + 1) % this.items.length; this.render(); });
    preview.addEventListener('touchstart', event => { this.touchStartX = event.changedTouches && event.changedTouches[0] ? event.changedTouches[0].clientX : null; }, { passive: true });
    preview.addEventListener('touchend', event => {
      if (this.touchStartX == null || !event.changedTouches || !event.changedTouches[0]) return;
      const delta = event.changedTouches[0].clientX - this.touchStartX;
      this.touchStartX = null;
      if (Math.abs(delta) < 55 || this.items.length < 2) return;
      this.index = (this.index + (delta < 0 ? 1 : -1) + this.items.length) % this.items.length;
      this.render();
    }, { passive: true });

    const actions = root.createDiv({ cls: 'esds-preview-actions esds-library-preview-actions' });
    const apply = actions.createEl('button', { cls: 'esds-button esds-primary esds-btn-teal', text: '✓ Применить', attr: { type: 'button', 'data-esds-action': 'preview.apply' } });
    apply.setAttribute('data-esds-action', 'library-preview.apply');
    apply.addEventListener('click', () => esdsRunBusy(apply, { busyText: 'Применяем…' }, async () => {
      if (this.kind === 'palette') s.selectPalette(item, false);
      else if (this.kind === 'background') s.selectBackground(item, false);
      else { s.selectedBlocks = item; s.activeView = 'studio'; s.activeSection = 'palette'; }
      const applied = await s.applySelected();
      if (applied) {
        this.close();
        s.render();
        new Notice(`Оформление «${name}» применено к текущей заметке.`);
      }
      return applied;
    }));
    const favorite = actions.createEl('button', { cls: 'esds-button esds-btn-coral', text: s.isItemFavorite(this.kind, item.id) ? '★ В избранном' : '☆ В избранное', attr: { type: 'button', 'data-esds-action': 'item.favorite' } });
    favorite.addEventListener('click', async () => {
      await s.toggleItemFavorite(this.kind, item);
      favorite.setText(s.isItemFavorite(this.kind, item.id) ? '★ В избранном' : '☆ В избранное');
    });
    const close = actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Закрыть', attr: { type: 'button', 'data-esds-action': 'modal.close' } });
    close.addEventListener('click', () => this.close());
  }
}

// Electron/Obsidian не поддерживает window.prompt(); все текстовые вводы идут через этот модал.
class TextPromptModal extends Modal {
  constructor(app, options = {}) {
    super(app);
    this.title = options.title || 'Введите значение';
    this.description = options.description || '';
    this.placeholder = options.placeholder || '';
    this.value = options.value || '';
    this.submitLabel = options.submitLabel || 'Сохранить';
    this.onSubmit = options.onSubmit || (() => {});
    this._settled = false;
  }
  finish(value) {
    if (this._settled) return;
    this._settled = true;
    const callback = this.onSubmit;
    this.close();
    if (callback) callback(value);
  }
  onOpen() {
    this.modalEl.addClass('esds-prompt-modal');
    this.contentEl.addClass('esds-prompt-content');
    const root = this.contentEl;
    root.createEl('h2', { text: this.title });
    if (this.description) root.createEl('p', { cls: 'esds-prompt-description', text: this.description });
    const field = root.createDiv({ cls: 'esds-prompt-field' });
    const input = field.createEl('input', { cls: 'esds-text-input', attr: { type: 'text', maxlength: '100', placeholder: this.placeholder } });
    input.value = this.value;
    const actions = root.createDiv({ cls: 'esds-prompt-actions' });
    const cancel = actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Отмена', attr: { type: 'button', 'data-esds-action': 'modal.cancel' } });
    const submit = actions.createEl('button', { cls: 'esds-button esds-primary esds-btn-teal', text: this.submitLabel, attr: { type: 'button', 'data-esds-action': 'prompt.submit' } });
    const apply = () => { const value = String(input.value || '').trim(); if (!value) { input.focus(); return; } this.finish(value); };
    cancel.addEventListener('click', () => this.close());
    submit.addEventListener('click', apply);
    input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); apply(); } });
    window.setTimeout(() => { input.focus(); input.select(); }, 30);
  }
  onClose() {
    this.contentEl.empty();
    if (!this._settled) { this._settled = true; if (this.onSubmit) this.onSubmit(null); }
  }
}
function promptText(app, options = {}) {
  return new Promise(resolve => new TextPromptModal(app, { ...options, onSubmit: resolve }).open());
}

function esdsPlural(count, forms) {
  const value = Math.abs(count) % 100, last = value % 10;
  if (value > 10 && value < 20) return forms[2];
  if (last > 1 && last < 5) return forms[1];
  if (last === 1) return forms[0];
  return forms[2];
}

class PaletteBuilderModal extends Modal {
  constructor(app, studio, existing = null) { super(app); this.studio = studio; this.existing = existing; this.base = normalizeSingleModePalette(existing || studio.selectedPalette); this.inputs = {}; this.categoryId = existing ? studio.categoryIdForItem('palettes', existing) : (studio.getCategories('palettes').find(category => category.name === 'Мои палитры' && !category.parentId)?.id || ''); this.calloutType = 'important'; }
  onOpen() { this.modalEl.addClass('esds-builder-modal'); this.contentEl.addClass('esds-builder-content'); this.render(); }
  onClose() { this.contentEl.empty(); }
  render() {
    const root = this.contentEl; root.empty();
    const header = root.createDiv({ cls: 'esds-header esds-builder-header' });
    const back = header.createEl('button', { cls: 'esds-button esds-btn-quiet esds-back-button esds-builder-back-button', attr: { type: 'button', 'aria-label': 'Назад', 'data-esds-action': 'modal.back' } });
    back.createSpan({ cls: 'esds-back-arrow', text: '‹' }); back.createSpan({ cls: 'esds-back-label', text: 'Назад' });
    back.addEventListener('click', () => this.close());
    const h = header.createDiv({ cls: 'esds-heading-wrap' }); h.createEl('h2', { text: this.existing ? 'Редактировать палитру' : 'Создать свою палитру' }); h.createEl('p', { text: 'Настрой цвета ролей. Встроенные шаблоны остаются неизменными.' });
    const body = root.createDiv({ cls: 'esds-builder-body' });
    this.nameInput = body.createEl('input', { cls: 'esds-text-input', attr: { type: 'text', placeholder: 'Название палитры' } });
    this.nameInput.value = this.existing ? this.base.name : `${this.base.name} — моя версия`;
    body.createEl('label', { text: 'Категория' });
    const categorySelect = body.createEl('select', { cls: 'esds-select' });
    this.studio.getCategories('palettes').forEach(cat => {
      const option = categorySelect.createEl('option', { text: this.studio.categoryPath('palettes', cat.id).join(' / '), attr: { value: cat.id } });
      if (cat.id === this.categoryId) option.selected = true;
    });
    categorySelect.value = this.categoryId;
    categorySelect.addEventListener('change', () => { this.categoryId = categorySelect.value; });

    // The palette owns its complete default visual treatment: colours, background,
    // Callout frame geometry and its recommended base block preset. Advanced overrides remain optional.
    const linkedDesign = body.createDiv({ cls: 'esds-palette-linked-design' });
    linkedDesign.createEl('h3', { text: 'Оформление палитры' });
    linkedDesign.createEl('p', { cls: 'esds-section-note', text: 'Палитра задаёт согласованную систему цветов, оформление блоков и рамки. При смене палитры весь связанный дизайн обновляется автоматически.' });
    linkedDesign.createEl('label', { text: 'Фон по умолчанию' });
    this.defaultBackgroundSelect = linkedDesign.createEl('select', { cls: 'esds-select' });
    const embeddedBackgroundOption = '__esds_palette_embedded__';
    if (this.base.backgroundAsset && typeof this.base.backgroundAsset === 'object') {
      const embeddedOption = this.defaultBackgroundSelect.createEl('option', { text: 'Встроенный фон палитры · ' + (this.base.backgroundAsset.name || this.base.backgroundAsset.label || 'Без названия'), attr: { value: embeddedBackgroundOption } });
      embeddedOption.selected = true;
    }
    this.studio.allBackgrounds().forEach(bg => {
      const option = this.defaultBackgroundSelect.createEl('option', { text: bg.label || bg.name, attr: { value: bg.id } });
      if (!this.base.backgroundAsset && bg.id === (this.base.defaultBackground || this.studio.selectedBackground.id)) option.selected = true;
    });
    let refreshLinkedPreview = () => {};
    this.defaultBackgroundSelect.addEventListener('change', () => {
      if (this.defaultBackgroundSelect.value !== embeddedBackgroundOption) {
        this.base.defaultBackground = this.defaultBackgroundSelect.value;
      }
      refreshLinkedPreview();
    });

    const singleModeNote = body.createDiv({ cls: 'esds-palette-frame-mode esds-palette-frame-mode-info' });
    singleModeNote.createEl('strong', { text: 'Единая цветовая схема палитры' });
    singleModeNote.createEl('small', { text: 'Цвета палитры не меняются при переключении светлой и тёмной темы Obsidian.' });
    const swatches = body.createDiv({ cls: 'esds-color-grid' });
    const labels = { en:'Иностранные слова', letter:'Иностранные буквы', ipa:'Произношение / транскрипция', translation:'Перевод', term:'Термины', definition:'Определения', focus:'Главный акцент', secondary:'Второй акцент', soft:'Мягкий акцент', heading:'Заголовки', ink:'Основной текст' };
    const currentRoles = this.base.roles || {};
    ROLE_KEYS.forEach(key => {
      const field = swatches.createDiv({ cls: 'esds-color-field' });
      field.createEl('label', { text: labels[key] });
      const value = isHexColor(currentRoles[key]) ? currentRoles[key] : '#777777';
      const input = field.createEl('input', { attr: { type: 'color', value } });
      input.value = value; this.inputs[key] = input;
      input.addEventListener('input', () => {
        this.base.roles = { ...(this.base.roles || {}), [key]: input.value };
        if (this.palettePreview) this.palettePreview.style.setProperty(`--esds-${key}`, input.value);
      });
    });
    const calloutColorsSection = body.createDiv({ cls: 'esds-palette-callout-colors' });
    calloutColorsSection.createEl('h3', { text: 'Цвета информационных блоков' });
    calloutColorsSection.createEl('p', { cls: 'esds-section-note', text: 'Здесь задаются отдельные цвета и геометрия рамки каждого типа блока. Эти рамки применяются вместе с выбранной палитрой; настройки конкретной заметки могут их переопределить.' });
    const calloutTypeSelect = calloutColorsSection.createEl('select', { cls: 'esds-select' });
    CALLOUTS.forEach(([key, label]) => {
      const option = calloutTypeSelect.createEl('option', { text: label, attr: { value: key } });
      if (key === this.calloutType) option.selected = true;
    });
    calloutTypeSelect.addEventListener('change', () => { this.calloutType = calloutTypeSelect.value; this.render(); });
    const calloutColorGrid = calloutColorsSection.createDiv({ cls: 'esds-palette-callout-color-grid' });
    const calloutColorMaps = { fill: 'calloutFills', text: 'calloutTexts', border: 'calloutBorders', base: this.base.callouts };
    [['fill', 'Заливка'], ['text', 'Цвет текста блока'], ['border', 'Обводка']].forEach(([kind, label]) => {
      const mapName = calloutColorMaps[kind];
      const map = this.base[mapName] && typeof this.base[mapName] === 'object' ? this.base[mapName] : {};
      const fallback = calloutColorMaps.base && calloutColorMaps.base[this.calloutType] ? calloutColorMaps.base[this.calloutType] : '#777777';
      const value = map[this.calloutType] || fallback;
      const cell = calloutColorGrid.createDiv({ cls: 'esds-color-field' });
      cell.createEl('label', { text: label });
      const input = cell.createEl('input', { attr: { type: 'color', value: colorToHex(value) } });
      input.addEventListener('input', () => {
        this.base[mapName] = { ...(this.base[mapName] || {}), [this.calloutType]: input.value };
        refreshLinkedPreview();
      });
      const reset = cell.createEl('button', { cls: 'esds-icon-btn', text: '×', attr: { type: 'button', title: 'Использовать основной цвет этого блока', 'aria-label': 'Сбросить цвет блока', 'data-esds-action': 'palette.reset-callout-color' } });
      reset.addEventListener('click', () => { if (this.base[mapName]) delete this.base[mapName][this.calloutType]; this.render(); });
    });
    const frameSection = body.createDiv({ cls: 'esds-palette-frame-settings' });
    frameSection.createEl('h4', { text: 'Рамка этого блока в палитре' });
    frameSection.createEl('p', { cls: 'esds-section-note', text: 'Задаёт собственную геометрию этого блока. Эти рамки автоматически применяются к заметке вместе с выбранной палитрой; локальные настройки заметки могут их переопределить.' });
    const frameConfig = (this.base.calloutFrames && this.base.calloutFrames[this.calloutType]) || { preset: 'classic', width: 1.5, radius: 10 };
    const framePresetRow = frameSection.createDiv({ cls: 'esds-prop-field' });
    framePresetRow.createEl('label', { text: 'Тип обрамления' });
    const framePresetSelect = framePresetRow.createEl('select', { cls: 'esds-select' });
    NOTE_STYLE_FRAME_PRESET_LABELS.forEach(([id, label]) => {
      const option = framePresetSelect.createEl('option', { text: label, attr: { value: id } });
      if (frameConfig.preset === id) option.selected = true;
    });
    framePresetSelect.addEventListener('change', () => {
      this.base.calloutFrames = { ...(this.base.calloutFrames || {}), [this.calloutType]: { ...frameConfig, preset: framePresetSelect.value } };
      refreshLinkedPreview();
    });
    [['Толщина рамки', 'width', 0, 8, 0.5], ['Скругление', 'radius', 0, 32, 1]].forEach(([label, key, min, max, step]) => {
      const row = frameSection.createDiv({ cls: 'esds-prop-field' });
      const current = Number.isFinite(Number(frameConfig[key])) ? Number(frameConfig[key]) : (key === 'width' ? 1.5 : 10);
      const labelEl = row.createEl('label', { text: `${label}: ${current} px` });
      const input = row.createEl('input', { cls: 'esds-palette-frame-range', attr: { type: 'range', min: String(min), max: String(max), step: String(step), value: String(current), 'aria-label': label } });
      input.disabled = false;
      let lastApplied = String(input.value);
      const applyFrameValue = () => {
        if (input.disabled) return;
        const numeric = Number(input.value);
        if (!Number.isFinite(numeric)) return;
        const next = Math.max(min, Math.min(max, numeric));
        if (next !== numeric) input.value = String(next);
        const currentValue = String(input.value);
        labelEl.setText(`${label}: ${Number(currentValue).toFixed((String(step).split('.')[1] || '').length)} px`);
        if (currentValue === lastApplied) return;
        lastApplied = currentValue;
        this.base.calloutFrames = { ...(this.base.calloutFrames || {}), [this.calloutType]: { ...(this.base.calloutFrames?.[this.calloutType] || frameConfig), [key]: Number(currentValue) } };
        refreshLinkedPreview();
      };
      input.addEventListener('input', applyFrameValue);
      input.addEventListener('change', applyFrameValue);
    });

    const previewWrap = body.createDiv({ cls: 'esds-block-builder-preview esds-palette-builder-preview' });
    previewWrap.createEl('strong', { text: 'Предпросмотр всей заметки и блоков' });
    this.palettePreview = previewWrap.createDiv({ cls: 'esds-preview esds-inline-theme' });
    refreshLinkedPreview = () => {
      const bg = this.defaultBackgroundSelect.value === '__esds_palette_embedded__'
        ? (this.studio.resolvePaletteBackground(this.base) || this.studio.selectedBackground)
        : (this.studio.findBackground(this.defaultBackgroundSelect.value) || this.studio.selectedBackground);
      const blocks = this.studio.findBlockStyle(this.base.defaultBlocks) || this.studio.getPreferredBlockStyle(this.base);
      this.palettePreview.className = `esds-preview esds-inline-theme ${this.base.id} esds-palette-${this.base.id} ${bg.id} esds-frames-from-palette`;
      this.studio.setPreviewTheme(this.palettePreview, this.base, bg, blocks);
    };
    this.palettePreview.style.setProperty('--esds-en', currentRoles.en || '#187b75');
    this.palettePreview.style.setProperty('--esds-ipa', currentRoles.ipa || '#7450a8');
    this.palettePreview.style.setProperty('--esds-translation', currentRoles.translation || '#a64b32');
    this.palettePreview.style.setProperty('--esds-term', currentRoles.term || '#235da5');
    this.palettePreview.style.setProperty('--esds-definition', currentRoles.definition || '#36734b');
    this.palettePreview.style.setProperty('--esds-heading', currentRoles.heading || '#51417d');
    const paletteSample = this.palettePreview.createDiv({ cls: 'esds-rich-sample' });
    paletteSample.createEl('div', { cls: 'esds-rich-title', text: 'Образец оформления' });
    paletteSample.createEl('div', { cls: 'esds-role st-fo', text: 'Foreign word · مصطلح · Begriff' });
    paletteSample.createEl('div', { cls: 'esds-role st-pr', text: 'Произношение / транскрипция' });

    paletteSample.createEl('div', { cls: 'esds-role st-tr', text: 'Перевод или значение понятия' });
    const articleSample = this.palettePreview.createDiv({ cls: 'esds-article-sample' });
    articleSample.createEl('h3', { text: 'Краткий конспект' });
    const termLine = articleSample.createEl('p');
    termLine.createEl('span', { cls: 'st-te', text: 'Термин' });
    termLine.appendText(' — ');
    termLine.createEl('span', { cls: 'st-de', text: 'краткое определение' });
    articleSample.createEl('p', { cls: 'st-mi', text: 'Главная мысль и смысловой акцент.' });
    articleSample.createEl('p', { cls: 'st-nu', text: 'Показатель: 3,5%' });
    this.studio.renderBlockGallery(this.palettePreview, ['rule', 'example', 'important', 'tip', 'warning', 'question']);
    const applyPaletteFramePreview = () => {
      this.palettePreview.querySelectorAll('.esds-demo-callout').forEach(node => {
        const type = Array.from(node.classList).find(name => name.startsWith('esds-callout-'))?.replace('esds-callout-', '');
        const frame = this.base.calloutFrames && this.base.calloutFrames[type];
        if (!frame || !BLOCK_FRAME_PRESET_KEYS.includes(frame.preset)) return;
        const preset = NOTE_STYLE_FRAME_PRESETS[frame.preset] || NOTE_STYLE_FRAME_PRESETS.classic;
        const width = Math.max(0, Math.min(8, Number(frame.width) || 0));
        const widths = ['top','right','bottom','left'].map(side => preset.style !== 'none' && preset.sides[side] ? `${width}px` : '0px').join(' ');
        node.style.setProperty('border-style', preset.style, 'important');
        node.style.setProperty('border-width', widths, 'important');
        node.style.setProperty('border-radius', `${Math.max(0, Math.min(32, Number(frame.radius) || 0))}px`, 'important');
      });
    };
    const baseRefreshLinkedPreview = refreshLinkedPreview;
    refreshLinkedPreview = () => { baseRefreshLinkedPreview(); applyPaletteFramePreview(); };
    refreshLinkedPreview();
    const actions = root.createDiv({ cls: 'esds-preview-actions' });
    const save = actions.createEl('button', { cls: 'esds-button esds-primary esds-btn-teal', text: '✓ Сохранить палитру', attr: { type: 'button', 'data-esds-action': 'palette.save' } });
    save.addEventListener('click', () => esdsRunBusy(save, { busyText: 'Сохраняем…' }, async () => {
      const name = this.nameInput.value.trim();
      if (!name) { new Notice('Введи название палитры.'); return false; }
      const palette = normalizeSingleModePalette(this.base);
      const paletteItems = this.studio.plugin.userData.palettes || [];
      const finalName = esdsUniqueName(name, paletteItems.filter(item => !this.existing || item.id !== this.existing.id).map(item => item.name), 100);
      palette.name = finalName; palette.mood = palette.mood || 'Пользовательская палитра'; palette.description = palette.description || 'Создана в English Study Design Studio.';
      if (!this.existing) palette.id = esdsUniqueId(`user-${slugify(finalName)}`, paletteItems.map(item => item.id));
      if (this.defaultBackgroundSelect.value === '__esds_palette_embedded__' && palette.backgroundAsset) {
        palette.backgroundAsset = clone(palette.backgroundAsset);
        palette.defaultBackground = palette.backgroundAsset.id;
      } else {
        if (palette.backgroundAsset) delete palette.backgroundAsset;
        palette.defaultBackground = this.defaultBackgroundSelect.value || palette.defaultBackground || this.studio.selectedBackground.id;
      }
      // The palette stores its recommended base block preset; it is selected automatically.
      palette.defaultBlocks = palette.defaultBlocks || this.studio.selectedBlocks.id;
      palette.roles = { ...(palette.roles || {}) };
      ROLE_KEYS.forEach(key => {
        if (this.inputs[key]) palette.roles[key] = this.inputs[key].value;
      });
      palette.swatches = [palette.roles.en, palette.roles.ipa, palette.roles.translation, palette.roles.term, palette.roles.focus];
      const now = new Date().toISOString();
      palette.createdAt = palette.createdAt || now;
      palette.updatedAt = now;
      palette.source = 'user';
      const categoryId = this.categoryId || this.studio.getCategories('palettes').find(category => category.name === 'Мои палитры' && !category.parentId)?.id;
      if (!categoryId) { new Notice('Не найдена категория «Мои палитры». Создайте категорию и повторите сохранение.'); return false; }
      const category = this.studio.getCategoryById('palettes', categoryId);
      if (!category) { new Notice('Выбранная категория уже отсутствует. Выберите другую категорию.'); return false; }
      palette.categoryId = category.id;
      palette.category = category.name;
      const saved = await this.studio.plugin.mutateLibrary('Сохранение палитры', data => {
        if (this.existing) {
          const index = (data.palettes || []).findIndex(item => item.id === this.existing.id);
          if (index >= 0) data.palettes[index] = clone(palette);
          else data.palettes.push(clone(palette));
        } else data.palettes.push(clone(palette));
      }, { render: false });
      if (!saved) return false;
      this.studio.selectedPalette = this.studio.findPalette(palette.id) || palette;
      this.studio.selectedBackground = this.studio.resolvePaletteBackground(palette) || BACKGROUNDS[0];
      this.studio.selectedBlocks = this.studio.getPreferredBlockStyle(palette);
      this.studio.backgroundOverridden = false;
      this.studio.activeView = 'studio';
      this.studio.activeSection = 'palette';
      this.studio.paletteCategoryId = category.id;
      this.studio.paletteCategory = category.name;
      this.studio.render();
      this.close();
      new Notice(finalName !== name ? 'Название занято. Палитра сохранена как «' + finalName + '».' : (this.existing ? 'Палитра «' + finalName + '» обновлена.' : 'Палитра «' + finalName + '» добавлена в «' + category.name + '».'));
      return true;
    }));
  }
}

class BackgroundBuilderModal extends Modal {
  constructor(app, studio, existing = null) { super(app); this.studio = studio; this.existing = existing; this.categoryId = existing ? studio.categoryIdForItem('backgrounds', existing) : (studio.getCategories('backgrounds').find(category => category.name === 'Мои фоны' && !category.parentId)?.id || ''); this.themeMode = 'light'; const stops = (value, a, b) => { const found = String(value || '').match(/#[0-9a-f]{6}/ig) || []; return [found[0] || a, found[1] || b]; }; this.colors = { light: stops(existing && existing.light, '#e8f1ed', '#d6e6df'), dark: stops(existing && existing.dark, '#292d35', '#20242d') }; }
  onOpen() { this.modalEl.addClass('esds-builder-modal'); this.contentEl.addClass('esds-builder-content'); this.render(); }
  onClose() { this.contentEl.empty(); }
  render() {
    const root = this.contentEl; root.empty();
    const header = root.createDiv({ cls: 'esds-header esds-builder-header' });
    const back = header.createEl('button', { cls: 'esds-button esds-btn-quiet esds-back-button esds-builder-back-button', attr: { type: 'button', 'aria-label': 'Назад', 'data-esds-action': 'modal.back' } });
    back.createSpan({ cls: 'esds-back-arrow', text: '‹' }); back.createSpan({ cls: 'esds-back-label', text: 'Назад' });
    back.addEventListener('click', () => this.close());
    const h = header.createDiv({ cls: 'esds-heading-wrap' }); h.createEl('h2', { text: this.existing ? 'Редактировать фон' : 'Создать свой фон' }); h.createEl('p', { text: 'Настрой цвета и сохрани фон в собственной библиотеке.' });
    const body = root.createDiv({ cls: 'esds-builder-body' });
    body.createEl('label', { text: 'Название фона' });
    const name = body.createEl('input', { cls: 'esds-text-input', attr: { type: 'text', placeholder: 'Например, Mint Paper' } });
    name.value = this.existing ? (this.existing.label || this.existing.name || '') : '';
    body.createEl('label', { text: 'Категория' });
    const categorySelect = body.createEl('select', { cls: 'esds-select' });
    this.studio.getCategories('backgrounds').forEach(cat => {
      const option = categorySelect.createEl('option', { text: this.studio.categoryPath('backgrounds', cat.id).join(' / '), attr: { value: cat.id } });
      if (cat.id === this.categoryId) option.selected = true;
    });
    categorySelect.value = this.categoryId;
    categorySelect.addEventListener('change', () => { this.categoryId = categorySelect.value; });
    const themeToggle = body.createDiv({ cls: 'esds-theme-toggle' });
    const lightBtn = themeToggle.createEl('button', { cls: `esds-button ${this.themeMode === 'light' ? 'esds-primary' : 'esds-btn-quiet'}`, text: 'Light', attr: { type: 'button', 'data-esds-action': 'builder.theme.light', 'aria-pressed': this.themeMode === 'light' ? 'true' : 'false' } });
    const darkBtn = themeToggle.createEl('button', { cls: `esds-button ${this.themeMode === 'dark' ? 'esds-primary' : 'esds-btn-quiet'}`, text: 'Dark', attr: { type: 'button', 'data-esds-action': 'builder.theme.dark', 'aria-pressed': this.themeMode === 'dark' ? 'true' : 'false' } });
    lightBtn.addEventListener('click', () => { this.themeMode = 'light'; this.render(); });
    darkBtn.addEventListener('click', () => { this.themeMode = 'dark'; this.render(); });
    const colors = body.createDiv({ cls: 'esds-color-grid esds-background-colors' });
    const c1f = colors.createDiv({ cls: 'esds-color-field' }); c1f.createEl('label', { text: 'Первый цвет' }); const c1 = c1f.createEl('input', { attr: { type: 'color', value: this.colors[this.themeMode][0] } });
    const c2f = colors.createDiv({ cls: 'esds-color-field' }); c2f.createEl('label', { text: 'Второй цвет' }); const c2 = c2f.createEl('input', { attr: { type: 'color', value: this.colors[this.themeMode][1] } });
    const preview = body.createDiv({ cls: 'esds-custom-bg-preview' });
    const previewTitle = preview.createEl('strong', { text: 'Универсальный конспект' });
    const previewText = preview.createEl('span', { text: 'Ключевой термин или иностранное выражение' });
    const previewTranslation = preview.createEl('small', { text: 'Перевод, объяснение или значение' });
    const update = () => {
      this.colors[this.themeMode] = [c1.value, c2.value];
      preview.style.background = `linear-gradient(135deg, ${c1.value} 0%, ${c2.value} 100%)`;
      const textColor = this.themeMode === 'dark' ? '#f1edf5' : '#292b31';
      previewTitle.style.color = textColor; previewText.style.color = textColor; previewTranslation.style.color = textColor;
    };
    c1.addEventListener('input', update); c2.addEventListener('input', update); update();
    const actions = root.createDiv({ cls: 'esds-preview-actions' });
    const save = actions.createEl('button', { cls: 'esds-button esds-primary esds-btn-teal', text: '✓ Сохранить фон', attr: { type: 'button', 'data-esds-action': 'background.save' } });
    save.addEventListener('click', () => esdsRunBusy(save, { busyText: 'Сохраняем…' }, async () => {
      const label = name.value.trim(); if (!label) { new Notice('Введи название фона.'); return false; }
      const now = new Date().toISOString();
      const bgItems = this.studio.plugin.userData.backgrounds || [];
      const finalLabel = esdsUniqueName(label, bgItems.filter(item => !this.existing || item.id !== this.existing.id).map(item => item.name || item.label), 120);
      const finalId = this.existing ? this.existing.id : esdsUniqueId(`bg-custom-${slugify(finalLabel)}`, bgItems.map(item => item.id));
      const categoryId = this.categoryId || this.studio.getCategories('backgrounds').find(category => category.name === 'Мои фоны' && !category.parentId)?.id;
      if (!categoryId) { new Notice('Не найдена категория «Мои фоны». Создайте категорию и повторите сохранение.'); return false; }
      const category = this.studio.getCategoryById('backgrounds', categoryId);
      if (!category) { new Notice('Выбранная категория уже отсутствует. Выберите другую категорию.'); return false; }
      const background = {
        ...(this.existing || {}),
        id: finalId,
        createdAt: (this.existing && this.existing.createdAt) || now, updatedAt: now,
        name: finalLabel, label: finalLabel, group: category.name, category: category.name, categoryId: category.id,
        light: `linear-gradient(135deg, ${this.colors.light[0]} 0%, ${this.colors.light[1]} 100%)`,
        dark: `linear-gradient(135deg, ${this.colors.dark[0]} 0%, ${this.colors.dark[1]} 100%)`,
        textColor: (this.existing && this.existing.textColor) || '#302d31',
        darkTextColor: (this.existing && this.existing.darkTextColor) || '#e9eaf0', source: 'user'
      };
      const saved = await this.studio.plugin.mutateLibrary('Сохранение фона', data => {
        if (this.existing) {
          const index = (data.backgrounds || []).findIndex(item => item.id === this.existing.id);
          if (index >= 0) data.backgrounds[index] = clone(background);
          else data.backgrounds.push(clone(background));
        } else data.backgrounds.push(clone(background));
      }, { render: false });
      if (!saved) return false;
      this.studio.selectedBackground = this.studio.findBackground(background.id) || background;
      this.studio.backgroundOverridden = true;
      this.studio.backgroundCategoryId = category.id;
      this.studio.backgroundCategory = category.name;
      this.studio.activeView = 'studio'; this.studio.activeSection = 'background';
      this.studio.render(); this.close();
      new Notice(finalLabel !== label ? 'Название занято. Фон сохранён как «' + finalLabel + '».' : (this.existing ? 'Фон «' + finalLabel + '» обновлён.' : 'Фон «' + finalLabel + '» добавлен в «' + category.name + '».'));
      return true;
    }));
  }
}

class CategoryManagerModal extends Modal {
  constructor(app, studio, kind) {
    super(app);
    this.studio = studio;
    this.kind = kind; // 'palettes' | 'backgrounds' | 'blockStyles'
  }
  onOpen() {
    this.modalEl.addClass('esds-builder-modal');
    this.contentEl.addClass('esds-builder-content');
    this.render();
  }
  onClose() { this.contentEl.empty(); }
  render() {
    const root = this.contentEl;
    root.empty();
    const titles = { palettes: 'Категории палитр', backgrounds: 'Категории фонов', blockStyles: 'Категории стилей блоков' };
    const header = root.createDiv({ cls: 'esds-header esds-builder-header' });
    const back = header.createEl('button', { cls: 'esds-button esds-btn-quiet esds-back-button', attr: { type: 'button', 'data-esds-action': 'modal.back' } });
    back.createSpan({ cls: 'esds-back-arrow', text: '‹' });
    back.createSpan({ cls: 'esds-back-label', text: 'Назад' });
    back.addEventListener('click', () => this.close());
    const h = header.createDiv({ cls: 'esds-heading-wrap' });
    h.createEl('h2', { text: titles[this.kind] || 'Категории' });

    const body = root.createDiv({ cls: 'esds-builder-body' });
    const list = this.studio.plugin.userData.categories[this.kind] || [];
    list.sort((a, b) => (a.order || 0) - (b.order || 0));
    this.selectedCategoryIds = this.selectedCategoryIds || new Set();
    this.selectedCategoryIds = new Set([...this.selectedCategoryIds].filter(id => list.some(cat => cat.id === id)));
    const studio = this.studio;
    const itemKind = this.kind === 'palettes' ? 'palette' : this.kind === 'backgrounds' ? 'background' : 'blockStyle';
    const byId = new Map(list.map(cat => [cat.id, cat]));
    // Sibling groups by parentId — order arrows must only act within the same parent
    const siblingsByParent = new Map();
    for (const cat of list) {
      const pid = cat.parentId || '';
      if (!siblingsByParent.has(pid)) siblingsByParent.set(pid, []);
      siblingsByParent.get(pid).push(cat);
    }
    for (const siblings of siblingsByParent.values()) {
      siblings.sort((a, b) => (a.order || 0) - (b.order || 0));
    }
    const depthOf = cat => {
      let depth = 0, cursor = cat;
      const visited = new Set([cat.id]);
      while (cursor.parentId && byId.has(cursor.parentId) && !visited.has(cursor.parentId)) {
        visited.add(cursor.parentId);
        depth += 1;
        cursor = byId.get(cursor.parentId);
      }
      return depth;
    };
    const totalOf = cat => studio.categoryTotalItems(this.kind, itemKind, cat.id);
    const bulk = body.createDiv({ cls: 'esds-category-bulk-toolbar' });
    const bulkInfo = bulk.createSpan({ cls: 'esds-category-bulk-count', text: `Выбрано категорий: ${this.selectedCategoryIds.size}` });
    const refreshBulk = () => { bulkInfo.textContent = `Выбрано категорий: ${this.selectedCategoryIds.size}`; };
    const selectAll = bulk.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Выбрать все категории', attr: { type: 'button', 'data-esds-action': 'category.select-all' } });
    selectAll.addEventListener('click', () => { list.forEach(cat => this.selectedCategoryIds.add(cat.id)); this.render(); });
    const clearSelection = bulk.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Снять выбор', attr: { type: 'button', 'data-esds-action': 'category.clear-selection' } });
    clearSelection.addEventListener('click', () => { this.selectedCategoryIds.clear(); this.render(); });
    const bulkDelete = async (withItems) => {
      const requestedIds = [...this.selectedCategoryIds].filter(id => list.some(cat => cat.id === id));
      if (!requestedIds.length) { new Notice('Сначала выберите категории.'); return; }
      const ids = requestedIds;
      const selected = new Set(ids);
      const roots = list.filter(cat => selected.has(cat.id) && !list.some(parent => selected.has(parent.id) && studio.categoryDescendantIds(this.kind, parent.id).has(cat.id)));
      const itemCount = [...new Set(roots.flatMap(cat => [...studio.categoryDescendantIds(this.kind, cat.id)]))].reduce((sum, id) => {
        const cat = studio.getCategoryById(this.kind, id);
        return sum + (cat ? totalOf(cat) : 0);
      }, 0);
      const policy = withItems ? { items: 'delete', children: 'cascade' } : { items: 'move', children: 'promote' };
      const message = withItems
        ? 'Удалить ' + roots.length + ' выбранных категорий вместе с подкатегориями и элементами (до ' + itemCount + ' записей)? Действие нельзя отменить.'
        : 'Удалить ' + ids.length + ' выбранных категорий, сохранить элементы в fallback-категориях и поднять подкатегории на уровень выше?';
      if (!confirm(message)) return;
      const orderedIds = ids.slice().sort((a, b) => depthOf(list.find(node => node.id === b)) - depthOf(list.find(node => node.id === a)));
      const ok = await studio.plugin.mutateLibrary('Массовое удаление категорий', data => {
        for (const id of orderedIds) {
          const existing = (data.categories[this.kind] || []).find(node => node.id === id);
          if (!existing) continue;
          const outcome = LibraryModel.deleteCategory(data, this.kind, id, policy);
          esdsRecordDeletedDefaults(data, this.kind, outcome.removedCategoryIds);
        }
        if (this.kind === 'backgrounds') {
          LibraryModel.repairPaletteBackgroundLinks(data, { builtinBackgroundIds: BUILTIN_BACKGROUND_IDS });
        }
      }, { render: false });
      if (!ok) return;
      this.selectedCategoryIds.clear();
      studio.plugin.refreshGeneratedStyles();
      studio.render();
      this.render();
    };
    const deleteCategories = bulk.createEl('button', { cls: 'esds-button esds-btn-outline-coral', text: 'Удалить выбранные, сохранив элементы', attr: { type: 'button', 'data-esds-action': 'category.delete-preserve-items' } });
    deleteCategories.addEventListener('click', () => esdsRunBusy(deleteCategories, { busyText: 'Удаляем…' }, async () => { await bulkDelete(false); return true; }));
    const deleteWithItems = bulk.createEl('button', { cls: 'esds-button esds-btn-outline-coral', text: 'Удалить выбранные вместе с элементами', attr: { type: 'button', 'data-esds-action': 'category.delete-with-items' } });
    deleteWithItems.addEventListener('click', () => esdsRunBusy(deleteWithItems, { busyText: 'Удаляем…' }, async () => { await bulkDelete(true); return true; }));
    const moveSelected = bulk.createEl('button', { cls: 'esds-button esds-btn-cyan', text: 'Переместить выбранные', attr: { type: 'button', 'data-esds-action': 'category.move-selected' } });
    moveSelected.addEventListener('click', () => esdsRunBusy(moveSelected, { busyText: 'Перемещаем…' }, async () => {
      const ids = [...this.selectedCategoryIds].filter(id => list.some(cat => cat.id === id));
      if (!ids.length) { new Notice('Сначала выберите категории.'); return false; }
      const selected = new Set(ids);
      const roots = list.filter(cat => selected.has(cat.id) && !list.some(parent => selected.has(parent.id) && studio.categoryDescendantIds(this.kind, parent.id).has(cat.id)));
      const choices = [{ name: 'Корень (без родителя)', id: '' }, ...list.filter(cat => !selected.has(cat.id) && !roots.some(root => studio.categoryDescendantIds(this.kind, root.id).has(cat.id))).map(cat => ({ name: cat.name, id: cat.id }))];
      const options = choices.map((choice, index) => `${index + 1}. ${choice.name}`).join('\n');
      const answer = await promptText(this.app, { title: 'Переместить категории', description: 'Введите номер категории назначения или 1 для корня:\n' + options, placeholder: 'Номер назначения', submitLabel: 'Переместить' });
      if (answer === null || !answer.trim()) return false;
      const choice = choices[Number(answer.trim()) - 1];
      if (!choice) { new Notice('Неизвестная категория назначения.'); return false; }
      for (const cat of roots) {
        if (choice.id && studio.categoryDescendantIds(this.kind, cat.id).has(choice.id)) { new Notice('Нельзя переместить категорию внутрь её собственной подкатегории.'); return false; }
      }
      for (const cat of roots) {
        if (!await studio.moveCategoryInto(this.kind, cat.id, choice.id)) return false;
      }
      this.selectedCategoryIds.clear();
      this.render();
      return true;
    }));

    list.forEach((cat, index) => {
      const row = body.createDiv({ cls: 'esds-category-manage-row esds-category-manage-tree-row' });
      row.style.paddingLeft = `${8 + depthOf(cat) * 18}px`;
      const label = row.createDiv({ cls: 'esds-category-manage-label' });
      label.createEl('strong', { text: cat.name });
      const meta = label.createDiv({ cls: 'esds-category-manage-meta' });
      meta.createEl('small', { text: `${totalOf(cat)} эл.` });
      if (cat.protected) meta.createEl('span', { cls: 'esds-badge-protected', text: 'стандартная' });
      {
        const selectLabel = row.createEl('label', { cls: 'esds-category-bulk-check' });
        const selectBox = selectLabel.createEl('input', { attr: { type: 'checkbox', 'aria-label': 'Выбрать категорию ' + cat.name } });
        selectBox.checked = this.selectedCategoryIds.has(cat.id);
        selectBox.addEventListener('change', () => {
          if (selectBox.checked) this.selectedCategoryIds.add(cat.id);
          else this.selectedCategoryIds.delete(cat.id);
          refreshBulk();
        });
      }
      const buttons = row.createDiv({ cls: 'esds-category-manage-actions' });
      const move = buttons.createEl('button', { cls: 'esds-button esds-btn-quiet', text: '↳ В категорию', attr: { type: 'button', title: 'Переместить в другую категорию', 'data-esds-action': 'category.row.move-into' } });
      move.addEventListener('click', () => studio.openMoveCategoryMenu(this.kind, cat.id, move));
      const sub = buttons.createEl('button', { cls: 'esds-button esds-btn-quiet', text: '✚ Подкатегория', attr: { type: 'button', title: 'Создать подкатегорию внутри', 'data-esds-action': 'category.row.create-child' } });
      sub.addEventListener('click', async () => {
        const name = await promptText(this.app, { title: 'Новая подкатегория', description: `Вложена в «${cat.name}».`, placeholder: 'Название подкатегории', submitLabel: 'Создать' });
        if (!name || !name.trim()) return;
        const created = await studio.createCategoryIn(this.kind, name, cat.id);
        if (created) this.render();
      });
      {
        const rename = buttons.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Переименовать', attr: { type: 'button', title: 'Переименовать категорию', 'data-esds-action': 'category.row.rename' } });
        rename.addEventListener('click', async () => {
          const name = await promptText(this.app, { title: 'Переименование категории', description: 'Категория: ' + cat.name, value: cat.name, placeholder: 'Новое название категории', submitLabel: 'Переименовать' });
          if (!name || !name.trim()) return;
          if (await studio.renameCategoryById(this.kind, cat.id, name)) this.render();
        });
        const del = buttons.createEl('button', {
          cls: 'esds-button esds-btn-outline-coral', text: 'Удалить…',
          attr: { type: 'button', title: 'Выбрать судьбу элементов и подкатегорий', 'data-esds-action': 'category.row.delete' }
        });
        del.addEventListener('click', async () => {
          const policy = await studio.confirmDeleteCategory(this.kind, cat.id);
          if (policy && await studio.deleteCategoryById(this.kind, cat.id, policy)) this.render();
        });
      }
      // Arrows operate only among siblings that share the same parentId
      const pid = cat.parentId || '';
      const siblings = siblingsByParent.get(pid) || [];
      const siblingIndex = siblings.findIndex(s => s.id === cat.id);
      if (siblingIndex > 0) {
        const up = buttons.createEl('button', {
          cls: 'esds-button esds-btn-quiet', text: '↑',
          attr: { type: 'button', title: 'Выше (в пределах той же родительской категории)', 'aria-label': 'Переместить категорию выше', 'data-esds-action': 'category.row.move-up' }
        });
        up.addEventListener('click', async () => {
          const currentId = cat.id;
          const siblingId = siblings[siblingIndex - 1].id;
          const saved = await studio.plugin.mutateLibrary('Изменение порядка категорий', data => {
            LibraryModel.swapCategoryOrder(data, this.kind, currentId, siblingId);
          }, { render: false });
          if (saved) this.render();
        });
      }
      if (siblingIndex >= 0 && siblingIndex < siblings.length - 1) {
        const down = buttons.createEl('button', {
          cls: 'esds-button esds-btn-quiet', text: '↓',
          attr: { type: 'button', title: 'Ниже (в пределах той же родительской категории)', 'aria-label': 'Переместить категорию ниже', 'data-esds-action': 'category.row.move-down' }
        });
        down.addEventListener('click', async () => {
          const currentId = cat.id;
          const siblingId = siblings[siblingIndex + 1].id;
          const saved = await studio.plugin.mutateLibrary('Изменение порядка категорий', data => {
            LibraryModel.swapCategoryOrder(data, this.kind, currentId, siblingId);
          }, { render: false });
          if (saved) this.render();
        });
      }
    });

    const add = body.createEl('button', { cls: 'esds-button esds-btn-teal', text: '＋ Новая категория', attr: { type: 'button', 'data-esds-action': 'category.create-root' } });
    add.addEventListener('click', async () => {
      const name = await promptText(this.app, { title: 'Новая категория', description: 'Название для нового раздела библиотеки.', placeholder: 'Название категории', submitLabel: 'Создать' });
      if (!name || !name.trim()) return;
      const created = await studio.createCategoryIn(this.kind, name, '');
      if (created) { if (created.name !== name.trim()) new Notice(`Категория уже существует. Создана «${created.name}».`); this.render(); }
    });
  }
}

class DesignStudioModal extends Modal {
  constructor(app, plugin) {
    super(app); this.plugin = plugin;
    this.selectedPalette = PALETTES[0];
    this.selectedBackground = BACKGROUNDS.find(b => b.id === PALETTES[0].defaultBackground) || BACKGROUNDS[0];
    this.selectedBlocks = this.getPreferredBlockStyle(PALETTES[0]);
    this.activeSection = 'palette'; this.activeView = 'studio'; this.advancedOpen = false; this.searchText = ''; this.searchGroup = 'Все'; this.backgroundOverridden = false; this.selectedProfile = CONTENT_PROFILES[0]; this.favoriteGroupsOpen = Object.create(null);
    this.sortModes = { palettes: 'custom', backgrounds: 'custom', blockStyles: 'custom' };
    this.categorySortModes = { palettes: 'custom', backgrounds: 'custom', blockStyles: 'custom' };
    this.libraryKind = 'palette';
    this.libraryCategory = null;
    this.libraryCategoryId = null;
    this.librarySearchText = '';
    this.paletteCategory = null;
    this.paletteCategoryId = null;
    this.backgroundCategory = null;
    this.backgroundCategoryId = null;
    this.catalogPageSize = 24;
    this.bulkMode = false;
    this.bulkSelection = new Set();
    this.plugin.userData.frameSource = 'palette';
    this.frameSource = 'palette';
    this._lastRenderedView = null;
    this.readCurrentSelection();
  }
  sortItems(items, mode) {
    const copy = items.slice();
    if (mode === 'name') return copy.sort((a, b) => String(a.name || a.label || '').localeCompare(String(b.name || b.label || ''), 'ru'));
    if (mode === 'nameDesc') return copy.sort((a, b) => String(b.name || b.label || '').localeCompare(String(a.name || a.label || ''), 'ru'));
    if (mode === 'category') return copy.sort((a, b) => {
      const catCompare = String(a.categoryId || '').localeCompare(String(b.categoryId || ''), 'ru');
      if (catCompare !== 0) return catCompare;
      const order = item => Number.isFinite(Number(item.order)) ? Number(item.order) : 0;
      if (order(a) !== order(b)) return order(a) - order(b);
      return String(a.name || a.label || '').localeCompare(String(b.name || b.label || ''), 'ru');
    });
    if (mode === 'newest') {
      const timestamp = item => {
        const value = Date.parse(item.updatedAt || item.createdAt || '');
        return Number.isFinite(value) ? value : 0;
      };
      return copy.sort((a, b) => timestamp(b) - timestamp(a));
    }
    if (mode === 'oldest') {
      const timestamp = item => {
        const value = Date.parse(item.updatedAt || item.createdAt || '');
        return Number.isFinite(value) ? value : 0;
      };
      return copy.sort((a, b) => timestamp(a) - timestamp(b));
    }
    return copy.sort((a, b) => {
      const order = item => Number.isFinite(Number(item.order)) ? Number(item.order) : 0;
      return order(a) - order(b);
    });
  }
  addSortSelect(parent, kind) {
    const select = parent.createEl('select', { cls: 'esds-select esds-sort-select' });
    [['custom', 'Порядок добавления'], ['name', 'По названию: А—Я'], ['nameDesc', 'По названию: Я—А'], ['newest', 'Сначала новые'], ['oldest', 'Сначала старые'], ['category', 'По категориям']].forEach(([value, label]) => {
      const option = select.createEl('option', { text: label, attr: { value } });
      if ((this.sortModes[kind] || 'custom') === value) option.selected = true;
    });
    select.addEventListener('change', () => { this.sortModes[kind] = select.value; this.render(); });
    return select;
  }
  getPreferredBlockStyle(palette = this.selectedPalette) {
    // A palette is a complete visual package: its own block treatment wins by default.
    // The legacy activeBlockStyleId remains available for old notes and explicit advanced use.
    return (palette && palette.defaultBlocks && this.findBlockStyle(palette.defaultBlocks)) ||
      BUILTIN_BLOCK_STYLES[0];
  }
  async activateBlockStyle(block, rerender = true) {
    const chosen = block && this.findBlockStyle(block.id) || BUILTIN_BLOCK_STYLES[0];
    const saved = await this.plugin.mutateLibrary('Выбор стиля блоков', data => {
      data.activeBlockStyleId = chosen.id;
    }, { render: false });
    if (!saved) {
      new Notice('Стиль блоков не изменён: сохранение библиотеки не подтверждено.');
      return false;
    }
    this.selectedBlocks = chosen;
    if (rerender) {
      this.activeView = 'studio';
      this.activeSection = 'blocks';
      this.render();
    }
    return true;
  }
  allPalettes() { return [...PALETTES, ...(this.plugin.userData.palettes || [])]; }
  allBackgrounds() { return [...BACKGROUNDS, ...(this.plugin.userData.backgrounds || [])]; }
  allBlockStyles() {
    const user = (this.plugin.userData.blockStyles || []).map(normalizeBlockStyle);
    return [...BUILTIN_BLOCK_STYLES, ...user];
  }
  findPalette(id) { return this.allPalettes().find(item => item.id === id); }
  findBackground(id) { return this.allBackgrounds().find(item => item.id === id); }
  resolvePaletteBackground(palette) {
    if (!palette || typeof palette !== 'object') return null;
    const asset = palette.backgroundAsset;
    if (asset && typeof asset === 'object' && safeCssBackground(asset.light) && safeCssBackground(asset.dark || asset.light)) {
      return { ...asset, id: String(asset.id || palette.defaultBackground || ('bg-embedded-' + slugify(palette.id || palette.name || 'palette'))),
        name: String(asset.name || asset.label || 'Встроенный фон палитры'), label: String(asset.label || asset.name || 'Встроенный фон палитры'),
        source: 'embedded', embedded: true };
    }
    return this.findBackground(palette.defaultBackground) || this.findBackground(BUILTIN_BACKGROUND_IDS[0]) || null;
  }
  findBlockStyle(id) { return this.allBlockStyles().find(item => item.id === id); }
  getCategories(kind) {
    const fallback = Array.isArray(DEFAULT_CATEGORIES[kind]) ? DEFAULT_CATEGORIES[kind] : [];
    const stored = this.plugin.userData && this.plugin.userData.categories ? this.plugin.userData.categories[kind] : null;
    const source = Array.isArray(stored) ? stored : fallback;
    return source.filter(item => item && typeof item === 'object' && !Array.isArray(item)
      && typeof item.id === 'string' && item.id && typeof item.name === 'string' && item.name.trim())
      .slice().sort((a, b) => {
        const ao = Number(a.order), bo = Number(b.order);
        return (Number.isFinite(ao) ? ao : 0) - (Number.isFinite(bo) ? bo : 0);
      });
  }
  getCategoryById(categoryKind, id) {
    return this.getCategories(categoryKind).find(item => item.id === id) || null;
  }
  categoryChildren(categoryKind, parentId) {
    return this.getCategories(categoryKind).filter(item => (item.parentId || '') === (parentId || ''));
  }
  categoryDescendantIds(categoryKind, categoryId) {
    return LibraryModel.descendantIds(this.plugin.userData, categoryKind, categoryId);
  }
  categoryPath(categoryKind, categoryId) {
    return LibraryModel.pathOf(this.plugin.userData, categoryKind, categoryId);
  }
  // Technical fallback id for items without a usable category (used by imports).
  // Reuses the visible fallback when it exists; otherwise creates a fresh,
  // user-manageable category instead of resurrecting a deleted default.
  ensureFallbackCategoryId(categoryKind) {
    const categories = this.getCategories(categoryKind);
    const name = LibraryModel.fallbackNameFor(categoryKind);
    const existing = categories.find(cat => cat.name === name && !cat.parentId);
    if (existing) return existing.id;
    const id = esdsUniqueId(slugify(name) || 'category', categories.map(cat => cat.id));
    const now = new Date().toISOString();
    if (!this.plugin.userData.categories || typeof this.plugin.userData.categories !== 'object') this.plugin.userData.categories = {};
    const list = Array.isArray(this.plugin.userData.categories[categoryKind]) ? this.plugin.userData.categories[categoryKind] : [];
    const node = { id, name, order: list.length * 10, protected: false, parentId: '', createdAt: now, updatedAt: now };
    this.plugin.userData.categories[categoryKind] = [...list, node];
    return id;
  }
  categoryIdForItem(categoryKind, item) {
    if (!item) return '';
    const categories = this.getCategories(categoryKind);
    if (typeof item.categoryId === 'string' && categories.some(category => category.id === item.categoryId)) return item.categoryId;
    const collection = categoryKind === 'palettes' ? (this.plugin.userData.palettes || [])
      : categoryKind === 'backgrounds' ? (this.plugin.userData.backgrounds || [])
        : (this.plugin.userData.blockStyles || []);
    if (collection.some(entry => entry && entry.id === item.id)) return '';
    const legacy = String(categoryKind === 'backgrounds'
      ? (item.group || item.category || '')
      : (item.category || item.group || '')).trim().toLocaleLowerCase();
    const matches = categories.filter(category => category.name.toLocaleLowerCase() === legacy);
    if (matches.length === 1) return matches[0].id;
    const rootMatches = matches.filter(category => !category.parentId);
    if (rootMatches.length === 1) return rootMatches[0].id;
    const fallbackName = LibraryModel.fallbackNameFor(categoryKind);
    return categories.find(category => category.name === fallbackName && !category.parentId)?.id || '';
  }
  categoryItemNames(categoryKind, itemKind) {
    const counts = new Map();
    this.libraryItems(itemKind).forEach(item => {
      const id = this.categoryIdForItem(categoryKind, item);
      if (id) counts.set(id, (counts.get(id) || 0) + 1);
    });
    return counts;
  }
  categoryTotalItems(categoryKind, itemKind, categoryId) {
    const ids = this.categoryDescendantIds(categoryKind, categoryId);
    let total = 0;
    (this.libraryItems(itemKind) || []).forEach(item => {
      if (ids.has(this.categoryIdForItem(categoryKind, item))) total++;
    });
    return total;
  }
  sortedCategories(categoryKind, categoryIds, counts = null) {
    const mode = (this.categorySortModes && this.categorySortModes[categoryKind]) || 'custom';
    const list = this.getCategories(categoryKind);
    const byId = new Map(list.map(category => [category.id, category]));
    const copy = categoryIds.slice();
    if (mode === 'name') return copy.sort((a, b) => (byId.get(a)?.name || '').localeCompare(byId.get(b)?.name || '', 'ru'));
    if (mode === 'nameDesc') return copy.sort((a, b) => (byId.get(b)?.name || '').localeCompare(byId.get(a)?.name || '', 'ru'));
    if (mode === 'count' && counts) return copy.sort((a, b) => (counts.get(b) || 0) - (counts.get(a) || 0) || (byId.get(a)?.name || '').localeCompare(byId.get(b)?.name || '', 'ru'));
    return copy;
  }
  addCategorySortSelect(parent, categoryKind) {
    const select = parent.createEl('select', { cls: 'esds-select esds-sort-select esds-category-sort-select' });
    [['custom', 'Категории: вручную'], ['name', 'Категории: А—Я'], ['nameDesc', 'Категории: Я—А'], ['count', 'Категории: по количеству']].forEach(([value, label]) => {
      const option = select.createEl('option', { text: label, attr: { value } });
      if (((this.categorySortModes && this.categorySortModes[categoryKind]) || 'custom') === value) option.selected = true;
    });
    select.addEventListener('change', () => { this.categorySortModes[categoryKind] = select.value; this.render(); });
    return select;
  }
  async createCategoryIn(categoryKind, requestedName, parentId = '') {
    let name = String(requestedName || '').trim();
    if (!name) { new Notice('Введите название категории.'); return null; }
    const parent = parentId ? this.getCategoryById(categoryKind, parentId) : null;
    if (parentId && !parent) { new Notice('Родительская категория не найдена.'); return null; }
    const siblings = this.getCategories(categoryKind).filter(category => (category.parentId || '') === (parentId || ''));
    const duplicate = siblings.find(category => category.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (duplicate) {
      const suggestion = LibraryModel.suggestUniqueName(name, siblings.map(category => category.name));
      if (!confirm('Категория «' + name + '» уже существует в этой папке. Создать «' + suggestion + '»?')) return null;
      name = suggestion;
    }
    let created = null;
    const saved = await this.plugin.mutateLibrary('Создание категории', data => {
      created = LibraryModel.createCategory(data, categoryKind, name, parentId || '');
    }, { render: false });
    if (!saved) return null;
    const path = this.categoryPath(categoryKind, created.id).join(' / ');
    new Notice('Создана категория «' + created.name + '»' + (path ? ' · ' + path : '') + '.');
    return created;
  }
  async moveCategoryInto(categoryKind, categoryId, newParentId) {
    let moved = null;
    const ok = await this.plugin.mutateLibrary('Перемещение категории', data => {
      moved = LibraryModel.moveCategory(data, categoryKind, categoryId, newParentId || '');
    }, { render: false });
    if (ok) {
      const path = this.categoryPath(categoryKind, categoryId).join(' / ');
      new Notice('Категория перемещена: ' + path + '.');
      this.render();
    }
    return ok;
  }
  async renameCategoryById(categoryKind, categoryId, requestedName) {
    let renamed = null;
    const ok = await this.plugin.mutateLibrary('Переименование категории', data => {
      renamed = LibraryModel.renameCategory(data, categoryKind, categoryId, requestedName);
    }, { render: false });
    if (ok) {
      const path = this.categoryPath(categoryKind, categoryId).join(' / ');
      new Notice('Категория переименована: ' + path + '.');
      this.render();
    }
    return ok;
  }
  async deleteCategoryById(categoryKind, categoryId, options = {}) {
    const category = this.getCategoryById(categoryKind, categoryId);
    if (!category) { new Notice('Категория уже отсутствует.'); return false; }
    const itemPolicy = options.items || (options.withItems ? 'delete' : 'move');
    const childPolicy = options.children || (options.withItems ? 'cascade' : 'promote');
    let outcome = null;
    const ok = await this.plugin.mutateLibrary('Удаление категории', data => {
      outcome = LibraryModel.deleteCategory(data, categoryKind, categoryId, {
        items: itemPolicy,
        children: childPolicy,
        builtinBackgroundIds: categoryKind === 'backgrounds' ? BUILTIN_BACKGROUND_IDS : undefined
      });
      esdsRecordDeletedDefaults(data, categoryKind, outcome?.removedCategoryIds || []);
    }, { render: false, checkFresh: true });
    if (!ok) return false;
    const removed = new Set(outcome?.removedCategoryIds || [categoryId]);
    if (categoryKind === 'palettes' && removed.has(this.paletteCategoryId)) {
      this.paletteCategoryId = category.parentId || null;
      this.paletteCategory = this.getCategoryById('palettes', this.paletteCategoryId)?.name || null;
    }
    if (categoryKind === 'backgrounds' && removed.has(this.backgroundCategoryId)) {
      this.backgroundCategoryId = category.parentId || null;
      this.backgroundCategory = this.getCategoryById('backgrounds', this.backgroundCategoryId)?.name || null;
    }
    // libraryCategoryId belongs to the library tab (this.libraryKind holds
    // 'palette' | 'background' | 'blockStyle'). Reset it only when the deleted
    // category kind matches the open tab: identical string ids across
    // palettes/backgrounds must never reset the wrong screen state (TZ 2.3/5.2).
    const activeLibraryCategoryKind = this.libraryKind === 'palette' ? 'palettes'
      : this.libraryKind === 'background' ? 'backgrounds' : 'blockStyles';
    if (activeLibraryCategoryKind === categoryKind && removed.has(this.libraryCategoryId)) {
      this.libraryCategoryId = category.parentId || null;
      this.libraryCategory = this.getCategoryById(categoryKind, this.libraryCategoryId)?.name || null;
    }
    this.plugin.refreshGeneratedStyles();
    this.render();
    const summary = itemPolicy === 'delete'
      ? 'удалено элементов: ' + (outcome?.deletedItems || 0)
      : 'перемещено элементов: ' + (outcome?.movedItems || 0);
    new Notice('Удаление завершено. Категорий удалено: ' + (outcome?.removedCategoryIds.length || 0) + '; ' + summary + '.');
    return true;
  }
  confirmDeleteCategory(categoryKind, categoryId) {
    const category = this.getCategoryById(categoryKind, categoryId);
    if (!category) {
      new Notice('Категория не найдена.');
      return Promise.resolve(null);
    }
    const itemKind = categoryKind === 'palettes' ? 'palette' : categoryKind === 'backgrounds' ? 'background' : 'blockStyle';
    const total = this.categoryTotalItems(categoryKind, itemKind, categoryId);
    const direct = (this.plugin.userData[itemKind === 'palette' ? 'palettes' : itemKind === 'background' ? 'backgrounds' : 'blockStyles'] || [])
      .filter(item => this.categoryIdForItem(categoryKind, item) === categoryId).length;
    const descendants = this.categoryDescendantIds(categoryKind, categoryId);
    const childCount = Math.max(0, descendants.size - 1);
    return new Promise(resolve => {
      let settled = false;
      const modal = new class extends Modal {
        finish(value) { if (settled) return; settled = true; this.close(); resolve(value); }
        onOpen() {
          this.modalEl.addClass('esds-delete-category-modal');
          const root = this.contentEl; root.empty();
          root.createEl('h2', { text: 'Удалить категорию «' + category.name + '»?' });
          root.createEl('p', { text: 'Прямых элементов: ' + direct + ' · всего с подкатегориями: ' + total + ' · подкатегорий: ' + childCount + '.' });
          root.createEl('p', { text: 'Выберите судьбу элементов и вложенных категорий. Сторонние категории с таким же названием не затрагиваются.' });
          const actions = root.createDiv({ cls: 'esds-delete-category-actions' });
          const removeAll = actions.createEl('button', { cls: 'esds-button esds-btn-outline-coral', text: 'Удалить категорию, подкатегории и все элементы', attr: { type: 'button', 'data-esds-action': 'category.delete-cascade' } });
          removeAll.addEventListener('click', () => this.finish({ items: 'delete', children: 'cascade' }));
          const move = actions.createEl('button', { cls: 'esds-button esds-btn-cyan', text: 'Переместить прямые элементы в «' + LibraryModel.fallbackNameFor(categoryKind) + '» и поднять подкатегории', attr: { type: 'button', 'data-esds-action': 'category.delete-promote' } });
          move.addEventListener('click', () => this.finish({ items: 'move', children: 'promote' }));
          const cancel = actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Отмена', attr: { type: 'button', 'data-esds-action': 'modal.cancel' } });
          cancel.addEventListener('click', () => this.finish(null));
        }
        onClose() { if (!settled) { settled = true; resolve(null); } }
      }(this.app);
      modal.open();
    });
  }
  /**
   * Shared popover menu helper.
   * - Only one menu at a time
   * - Removes previous DOM + document listeners + Escape handler
   * - Positions using measured size and available viewport space
   * - Closes on outside pointerdown, Escape, item select
   * - Does not leave orphaned listeners after item click
   */
  dismissOpenMenu() {
    if (this._esdsMenuCleanup) {
      try { this._esdsMenuCleanup(); } catch (_) { /* ignore */ }
      this._esdsMenuCleanup = null;
    }
    const existing = document.querySelector('.esds-style-menu-popover');
    if (existing) existing.remove();
  }
  openItemMenu(anchorEl, actions) {
    this.dismissOpenMenu();
    const pop = document.body.createDiv({ cls: 'esds-style-menu-popover', attr: { role: 'menu' } });
    const rect = anchorEl && anchorEl.getBoundingClientRect ? anchorEl.getBoundingClientRect() : { top: 8, bottom: 8, left: 8, right: 8, width: 0, height: 0 };

    actions.forEach(entry => {
      const [text, cls, fn] = entry;
      const btn = pop.createEl('button', {
        cls: `esds-menu-item ${cls || ''}`,
        text,
        attr: { type: 'button', role: 'menuitem', 'data-esds-action': 'menu.item' }
      });
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this.dismissOpenMenu();
        try { fn(); } catch (err) { console.error(err); new Notice('Действие меню завершилось с ошибкой.'); }
      });
    });

    pop.style.position = 'fixed';
    pop.style.zIndex = '10000';
    pop.style.visibility = 'hidden';
    const menuW = Math.max(pop.offsetWidth || 180, 160);
    const menuH = Math.max(pop.offsetHeight || 120, 40);
    const gap = 4;
    const pad = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let top = rect.bottom + gap;
    let left = rect.left;
    if (top + menuH > vh - pad && rect.top - gap - menuH >= pad) {
      top = rect.top - gap - menuH;
    }
    if (top + menuH > vh - pad) {
      const available = Math.max(80, vh - pad - top);
      pop.style.maxHeight = `${available}px`;
      pop.style.overflowY = 'auto';
    }
    if (top < pad) top = pad;
    if (left + menuW > vw - pad) left = Math.max(pad, vw - pad - menuW);
    if (left < pad) left = pad;
    pop.style.top = `${Math.round(top)}px`;
    pop.style.left = `${Math.round(left)}px`;
    pop.style.visibility = 'visible';

    const onPointerDown = (ev) => {
      if (!pop.isConnected) { cleanup(); return; }
      if (pop.contains(ev.target) || (anchorEl && (ev.target === anchorEl || (anchorEl.contains && anchorEl.contains(ev.target))))) {
        return;
      }
      cleanup();
    };
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        cleanup();
        if (anchorEl && typeof anchorEl.focus === 'function') {
          try { anchorEl.focus(); } catch (_) { /* ignore */ }
        }
      }
    };
    const cleanup = () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      if (pop.isConnected) pop.remove();
      if (this._esdsMenuCleanup === cleanup) this._esdsMenuCleanup = null;
    };
    this._esdsMenuCleanup = cleanup;
    setTimeout(() => {
      document.addEventListener('pointerdown', onPointerDown, true);
      document.addEventListener('keydown', onKeyDown, true);
    }, 0);
  }
  openCategoryMenu(categoryKind, categoryId, anchorEl) {
    const category = this.getCategoryById(categoryKind, categoryId);
    if (!category) { new Notice('Категория не найдена.'); return; }
    const actions = [
      ['✚ Подкатегория…', '', async () => {
        const name = await promptText(this.app, { title: 'Новая подкатегория', description: 'Вложена в «' + category.name + '».', placeholder: 'Название подкатегории', submitLabel: 'Создать' });
        if (!name || !name.trim()) return;
        const created = await this.createCategoryIn(categoryKind, name, category.id);
        if (created) this.render();
      }],
      ['✏ Переименовать…', '', async () => {
        const name = await promptText(this.app, { title: 'Переименование категории', description: 'Категория: ' + category.name, value: category.name, placeholder: 'Новое название категории', submitLabel: 'Переименовать' });
        if (!name || !name.trim()) return;
        if (await this.renameCategoryById(categoryKind, category.id, name)) this.render();
      }],
      ['↳ Переместить…', '', () => {
        this.openMoveCategoryMenu(categoryKind, category.id, anchorEl);
      }],
      ['▤ Управление категориями', '', () => this.openCategoryManager(categoryKind)],
      ['🗑 Удалить…', 'esds-menu-danger', async () => {
        const policy = await this.confirmDeleteCategory(categoryKind, category.id);
        if (policy && await this.deleteCategoryById(categoryKind, category.id, policy)) this.render();
      }]
    ];
    this.openItemMenu(anchorEl, actions);
  }
  openPaletteCategoryMenu(categoryId, anchorEl) {
    this.openCategoryMenu('palettes', categoryId, anchorEl);
  }
  // Background item menu ("⋯" on background cards). Previously missing, so tapping it
  // threw TypeError. Delegates to the shared item menu (rename/move/duplicate/export/delete).
  openBackgroundMenu(background, anchorEl) {
    if (!background) { new Notice('Фон не найден.'); return; }
    this.manageLibraryCatalogItem('background', background, anchorEl);
  }
  openMoveCategoryMenu(categoryKind, categoryId, anchorEl) {
    const category = this.getCategoryById(categoryKind, categoryId);
    if (!category) return;
    const forbidden = this.categoryDescendantIds(categoryKind, categoryId);
    const actions = [['⌂ В корень (без родителя)', '', () => this.moveCategoryInto(categoryKind, categoryId, '')]];
    this.getCategories(categoryKind).forEach(other => {
      if (forbidden.has(other.id) || other.id === categoryId) return;
      actions.push(['↳ ' + this.categoryPath(categoryKind, other.id).join(' / '), '', () => this.moveCategoryInto(categoryKind, categoryId, other.id)]);
    });
    actions.push(['＋ Новая категория…', '', async () => {
      const name = await promptText(this.app, { title: 'Новая категория-родитель', description: 'Категория «' + category.name + '» будет вложена в новую категорию.', placeholder: 'Название категории', submitLabel: 'Создать' });
      if (!name || !name.trim()) return;
      const created = await this.createCategoryIn(categoryKind, name, '');
      if (created) await this.moveCategoryInto(categoryKind, categoryId, created.id);
    }]);
    this.openItemMenu(anchorEl, actions);
  }


  readCurrentSelection() {
    const file = this.app.workspace.getActiveFile(); if (!file) return;
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter; if (!fm) return;
    const classes = normalizeClasses(fm.cssclasses);
    this.frameSource = 'palette';
    const pClass = classes.find(item => item.startsWith('esds-palette-'));
    const pId = pClass ? pClass.replace(/^esds-palette-/, '') : null;
    const p = pId ? this.findPalette(pId) : null;
    if (p) this.selectedPalette = p;
    const bgClass = classes.find(item => this.findBackground(item));
    const bg = bgClass ? this.findBackground(bgClass) : null;
    if (bg) this.selectedBackground = bg;
    else if (p) this.selectedBackground = this.resolvePaletteBackground(p) || this.selectedBackground || BACKGROUNDS[0];
    this.backgroundOverridden = !!(p && bg && bg.id !== p.defaultBackground);
    // Subject/content profiles are intentionally not part of the current workflow.
    this.selectedProfile = CONTENT_PROFILES[0];
    const blockClass = classes.find(item => item.startsWith('esds-blocks-'));
    const blockId = blockClass ? blockClass.replace(/^esds-blocks-/, '') : null;
    const block = blockId ? this.findBlockStyle(blockId) : null;
    this.selectedBlocks = block || this.getPreferredBlockStyle(p || this.selectedPalette);
  }
  onOpen() { this.modalEl.addClass('esds-main-modal'); this.contentEl.addClass('esds-main-content'); this.render(); }
  onClose() {
    if (this.plugin.activeStudioModal === this) this.plugin.activeStudioModal = null;
    if (this._catalogSearchTimer) window.clearTimeout(this._catalogSearchTimer);
    this._catalogSearchTimer = null;
    if (typeof this.dismissOpenMenu === 'function') this.dismissOpenMenu();
    this.contentEl.empty();
  }
  section(root, id, title, subtitle, icon, builder = null) {
    const isOpen = this.activeSection === id;
    const wrap = root.createDiv({ cls: `esds-accordion esds-section-${id}${isOpen ? ' is-open' : ''}` });
    const triggerId = `esds-section-trigger-${id}`;
    const bodyId = `esds-section-body-${id}`;
    const header = wrap.createEl('button', {
      cls: 'esds-accordion-trigger',
      attr: { type: 'button', id: triggerId, 'aria-expanded': isOpen ? 'true' : 'false', 'aria-controls': bodyId, 'data-esds-action': 'studio.section-toggle' }
    });
    header.createSpan({ cls: 'esds-accordion-icon', text: icon || '›' });
    const labels = header.createDiv({ cls: 'esds-accordion-labels' });
    labels.createEl('strong', { text: title });
    if (subtitle) labels.createEl('small', { text: subtitle });
    header.createSpan({
      cls: 'esds-chevron esds-accordion-chevron',
      text: '›',
      attr: { 'aria-hidden': 'true' }
    });
    header.addEventListener('click', () => {
      const willOpen = this.activeSection !== id;
      this.activeSection = willOpen ? id : '';
      if (builder) {
        wrap.classList.toggle('is-open', willOpen);
        header.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        if (willOpen) {
          body.style.display = '';
          if (!body.dataset.esdsBuilt) { builder(body); body.dataset.esdsBuilt = 'true'; }
        } else {
          body.style.display = 'none';
        }
        return;
      }
      this._focusSectionId = id;
      this.render();
    });
    const body = wrap.createDiv({ cls: 'esds-accordion-body', attr: { id: bodyId, role: 'region', 'aria-labelledby': triggerId } });
    if (!isOpen) body.style.display = 'none';
    if (isOpen && builder) { builder(body); body.dataset.esdsBuilt = 'true'; }
    return { wrap, body: isOpen ? body : null };
  }
  render() {
    if (this._catalogSearchTimer) window.clearTimeout(this._catalogSearchTimer);
    this._catalogSearchTimer = null;
    const root = this.contentEl;
    const sameView = this._lastRenderedView === this.activeView;
    const previousScrollTop = sameView ? (root.querySelector('.esds-main-scroll')?.scrollTop || 0) : 0;
    root.empty();
    if (this.activeView !== 'studio') {
      this.renderSubView();
      const subScroll = root.querySelector('.esds-main-scroll');
      if (subScroll) subScroll.scrollTop = previousScrollTop;
      this._lastRenderedView = this.activeView;
      this.restoreRenderFocus();
      return;
    }

    const scroll = root.createDiv({ cls: 'esds-main-scroll' });

    // Improved current selection indicator
    const summary = scroll.createDiv({ cls: 'esds-current-summary esds-summary-card' });
    const summaryTitle = summary.createDiv({ cls: 'esds-summary-title' });
    summaryTitle.createEl('strong', { text: 'Сейчас выбрано' });
    const summaryBody = summary.createDiv({ cls: 'esds-summary-body' });
    summaryBody.createEl('span', { cls: 'esds-summary-palette', text: `◉ ${this.selectedPalette.name}` });
    summaryBody.createEl('span', { cls: 'esds-summary-sep', text: '·' });
    summaryBody.createEl('span', { cls: 'esds-summary-bg', text: `▧ ${this.selectedBackground.label || this.selectedBackground.name || this.selectedBackground.id}` });
    if (this.backgroundOverridden) {
      const badge = summaryBody.createEl('span', { cls: 'esds-summary-override-badge', text: 'фон переопределён' });
      badge.setAttribute('title', 'Фон отличается от рекомендуемого палитрой');
    }

    const quick = scroll.createDiv({ cls: 'esds-quick-actions' });
    const random = quick.createEl('button', {
      cls: 'esds-button esds-btn-amber',
      text: '✦ Случайное',
      attr: { type: 'button', title: 'Случайное сочетание палитры и фона', 'data-esds-action': 'studio.random' }
    });
    random.addEventListener('click', () => this.randomize());

    const shortcuts = scroll.createDiv({ cls: 'esds-library-shortcuts' });
    const lastPalette = (this.plugin.userData.palettes || []).slice(-1)[0];
    const lastAdded = shortcuts.createEl('button', {
      cls: 'esds-button esds-btn-violet',
      text: lastPalette ? `✦ ${lastPalette.name}` : '＋ Создать палитру',
      attr: { type: 'button', title: lastPalette ? `Последняя палитра: ${lastPalette.name}` : 'Создать новую палитру' }
    });
    lastAdded.addEventListener('click', () => {
      if (lastPalette) this.selectPalette(lastPalette);
      else { this.activeView = 'library'; this.render(); }
    });

    // Unified Favorites entry point
    const favCount = (this.plugin.userData.favorites || []).length + (this.plugin.userData.favoriteItems || []).length;
    const favorites = shortcuts.createEl('button', {
      cls: 'esds-button esds-btn-coral',
      text: `★ Избранное (${favCount})`,
      attr: { type: 'button', title: 'Избранные комбинации и элементы', 'data-esds-action': 'studio.open-favorites' }
    });
    favorites.addEventListener('click', () => { this.activeView = 'favorites'; this.render(); });

    const recent = shortcuts.createEl('button', {
      cls: 'esds-button esds-btn-cyan',
      text: `◷ Недавние (${(this.plugin.userData.recent || []).length})`,
      attr: { type: 'button', title: 'Недавно применённые оформления', 'data-esds-action': 'studio.open-recent' }
    });
    recent.addEventListener('click', () => { this.activeView = 'recent'; this.render(); });

    const library = shortcuts.createEl('button', {
      cls: 'esds-button esds-btn-teal',
      text: '▣ Библиотека',
      attr: { type: 'button', title: 'Моя библиотека палитр, фонов и стилей', 'data-esds-action': 'studio.open-library' }
    });
    library.addEventListener('click', () => { this.activeView = 'library'; this.render(); });

    const palette = this.section(scroll, 'palette', 'Общая палитра', 'Меняет текст, фон и блоки сразу', '◉', body => this.renderPaletteSection(body));
    const background = this.section(scroll, 'background', 'Фон заметки', 'Можно заменить отдельно, не меняя палитру', '▧', body => this.renderBackgroundSection(body));
    const blocksAuto = scroll.createDiv({ cls: 'esds-palette-frame-mode esds-palette-frame-mode-info esds-blocks-auto-note' });
    blocksAuto.createEl('strong', { text: 'Оформление блоков подбирается автоматически вместе с палитрой.' });

    blocksAuto.createEl('small', { text: 'У каждой палитры свои формы рамок, заливки, скругления, отступы и акценты. Отдельно выбирать стиль блоков не требуется.' });
    const fineTune = blocksAuto.createEl('button', { cls: 'esds-button esds-btn-quiet esds-auto-blocks-fine-tune', text: 'Дополнительная настройка этой заметки', attr: { type: 'button', 'data-esds-action': 'studio.open-note-style' } });
    fineTune.addEventListener('click', () => {
      const file = this.app.workspace.getActiveFile();
      if (!file) { new Notice('Сначала открой заметку.'); return; }
      new NoteBlockStyleModal(this.app, this.plugin, this, file).open();
    });
    const aiInstruction = this.section(scroll, 'ai-instruction', 'Универсальная инструкция для ИИ', 'Одна система оформления для любых языков, предметов и конспектов', '✧', body => this.renderAiInstructionSection(body));
    const reference = this.section(scroll, 'reference', 'Справочник и экспорт для ИИ', 'Классы, типы блоков, переменные и правила создания палитр', '⌘', body => this.renderReferenceSection(body));

    const actions = root.createDiv({ cls: 'esds-main-footer' });
    const apply = actions.createEl('button', {
      cls: 'esds-button esds-btn-violet esds-main-cta esds-apply-note',
      text: '✓ Применить к заметке',
      attr: { type: 'button', 'data-esds-action': 'studio.apply-note' }
    });
    apply.addEventListener('click', () => esdsRunBusy(apply, {
      busyText: 'Применяем…',
      successText: '✓ Применено',
      successMs: 1400
    }, () => this.applySelected()));
    const reset = actions.createEl('button', { cls: 'esds-button esds-btn-amber esds-footer-default', text: '↺ Применить по умолчанию', attr: { type: 'button', title: 'Вернуть стандартную палитру и фон и применить их к открытой заметке', 'data-esds-action': 'studio.reset-default' } });
    reset.addEventListener('click', () => esdsRunBusy(reset, {
      busyText: 'Возвращаем…',
      successText: '✓ По умолчанию',
      successMs: 1500
    }, async () => {
      this.resetDraft();
      return this.applySelected();
    }));
    const previewBtn = actions.createEl('button', {
      cls: 'esds-button esds-btn-quiet',
      text: '👁 Предпросмотр',
      attr: { type: 'button', title: 'Открыть предпросмотр выбранного оформления', 'data-esds-action': 'studio.preview' }
    });
    previewBtn.addEventListener('click', () => this.openPreview());

    const remove = actions.createEl('button', {
      cls: 'esds-button esds-danger esds-btn-outline-coral',
      text: 'Убрать оформление',
      attr: { type: 'button', title: 'Удалить все классы оформления ESDS из текущей заметки', 'data-esds-action': 'studio.remove-design' }
    });
    remove.addEventListener('click', async () => {
      if (remove.disabled || remove.dataset.esdsBusy === '1') return;
      const confirmed = window.confirm('Убрать оформление ESDS с текущей заметки?\n\nКлассы палитры, фона и локальные стили блоков будут удалены. Текст заметки сохранится.');
      if (!confirmed) return;
      await esdsRunBusy(remove, {
        busyText: 'Удаляем…',
        successText: '✓ Убрано',
        successMs: 1600
      }, () => this.removeDesign());
    });

    scroll.scrollTop = previousScrollTop;
    this._lastRenderedView = this.activeView;
    this.restoreRenderFocus();
  }
  restoreRenderFocus() {
    // Full re-render moves focus to <body>; give it back to the control the
    // user just interacted with so keyboard navigation stays continuous.
    let target = null;
    if (this._focusSectionId) {
      target = this.contentEl.querySelector(`.esds-section-${this._focusSectionId} .esds-accordion-trigger`);
      this._focusSectionId = null;
    } else if (this._focusLibraryTab) {
      target = this.contentEl.querySelector('.esds-library-catalog-tab.is-active');
      this._focusLibraryTab = false;
    } else if (this._focusAdvancedToggle) {
      target = this.contentEl.querySelector('.esds-advanced-toggle');
      this._focusAdvancedToggle = false;
    }
    if (target && typeof target.focus === 'function') {
      try { target.focus(); } catch (focusError) { /* element may be gone */ }
    }
  }
  renderReferenceSection(parent) {
    parent.createEl('p', { cls: 'esds-section-note', text: 'Короткие коды используются в заметках. Полное назначение каждого кода хранится в справочнике ESDS. Все классы универсальны и не привязаны к конкретному языку или предмету.' });
    const list = parent.createDiv({ cls: 'esds-reference-list' });
    SHORT_SEMANTIC_CLASSES.forEach(([code, name, description]) => {
      const row = list.createDiv({ cls: 'esds-reference-row' });
      row.createEl('code', { text: code });
      row.createSpan({ text: `${name} — ${description}` });
      row.createSpan({ cls: 'esds-reference-status', text: 'CSS поддерживается' });
    });
    const legacy = parent.createDiv({ cls: 'esds-reference-legacy-note' });
    legacy.createEl('small', { text: 'Старые классы esds-* и study-* сохраняют поддержку для совместимости со старыми заметками. Для новых заметок используй st-xx.' });
    const callouts = parent.createDiv({ cls: 'esds-reference-callouts' });
    callouts.createEl('strong', { text: 'Стандартные Callout Obsidian' });
    callouts.createEl('p', { text: CALLOUTS.map(([key, label]) => `${key} — ${label}`).join(' · ') });
    parent.createEl('p', { cls: 'esds-section-note', text: 'Палитра задаёт согласованные цвета и рамки, фон — фон заметки, а стиль блоков автоматически берётся из выбранной палитры. Обычная Markdown-разметка остаётся нетронутой.' });
    const actions = parent.createDiv({ cls: 'esds-profile-tools' });
    const copyAll = actions.createEl('button', { cls: 'esds-button esds-btn-violet', text: 'Скопировать универсальную инструкцию ИИ', attr: { type: 'button', 'data-esds-action': 'clipboard.copy-ai-instruction' } });
    copyAll.addEventListener('click', async () => {
      if (await esdsCopyToClipboard(buildUniversalAiInstruction())) new Notice('Универсальная инструкция ESDS скопирована.');
      else new Notice('Не удалось скопировать. Сохраните текст вручную или экспортируйте файл.');
    });
    const copyClasses = actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Скопировать короткие классы', attr: { type: 'button', 'data-esds-action': 'clipboard.copy-short-classes' } });
    copyClasses.addEventListener('click', async () => {
      if (await esdsCopyToClipboard(SHORT_SEMANTIC_CLASSES.map(([code]) => code).join('\n'))) new Notice('Список коротких классов скопирован.');
      else new Notice('Не удалось скопировать. Сохраните текст вручную.');
    });
  }

  renderAiInstructionSection(parent) {
    parent.createEl('p', { cls: 'esds-section-note', text: 'Не нужно выбирать английский, арабский, историю, экономику или другой тип материала. ИИ самостоятельно распознаёт содержание и применяет общие семантические классы ESDS.' });
    const summary = parent.createDiv({ cls: 'esds-universal-ai-card' });
    summary.createEl('strong', { text: 'Единый стандарт для любых заметок' });
    summary.createEl('p', { text: 'Markdown для структуры; короткие st-xx классы для смысловых фрагментов; стандартные Callout только для действительно важных блоков. Акценты, таблицы, фон и блоки оформляются активной палитрой.' });
    const copy = parent.createEl('button', { cls: 'esds-button esds-btn-violet', text: '⧉ Скопировать инструкцию для ИИ', attr: { type: 'button', 'data-esds-action': 'clipboard.copy-ai-instruction' } });
    copy.addEventListener('click', async () => {
      if (await esdsCopyToClipboard(buildUniversalAiInstruction())) new Notice('Универсальная инструкция для ИИ скопирована.');
      else new Notice('Не удалось скопировать. Сохраните текст вручную или экспортируйте файл.');
    });
    const preview = parent.createDiv({ cls: 'esds-semantic-preview esds-preview esds-note' });
    this.setPreviewTheme(preview, this.selectedPalette, this.selectedBackground, this.selectedBlocks);
    preview.createEl('h3', { text: 'Пример универсального оформления' });
    preview.createEl('p', { cls: 'st-fo', text: 'Foreign word / مصطلح' });
    preview.createEl('p', { cls: 'st-lt', text: 'Foreign letter(s): ñ · th · sch' });
    preview.createEl('p', { cls: 'st-pr', text: 'Транскрипция или произношение' });
    preview.createEl('p', { cls: 'st-tr', text: 'Перевод или значение' });
    preview.createEl('p', { cls: 'st-te', text: 'Ключевой термин' });
    preview.createEl('p', { cls: 'st-de', text: 'Краткое определение понятия.' });
    preview.createEl('p', { cls: 'st-mi', text: 'Главная мысль материала.' });
    preview.createEl('p', { cls: 'st-nu', text: 'Показатель: 3,5%' });
    this.renderBlockGallery(preview, ['important', 'warning', 'example', 'quote']);
  }

  renderSubView() {
    const root = this.contentEl;
    const scroll = root.createDiv({ cls: 'esds-main-scroll esds-subview-scroll' });
    const header = scroll.createDiv({ cls: 'esds-header esds-subview-header' });
    const back = header.createEl('button', { cls: 'esds-button esds-btn-quiet esds-back-button', attr: { type: 'button', 'aria-label': 'Назад', 'data-esds-action': 'studio.back' } });
    back.createSpan({ cls: 'esds-back-arrow', text: '‹' });
    back.createSpan({ cls: 'esds-back-label', text: 'Назад' });
    back.addEventListener('click', () => { this.activeView = 'studio'; this.render(); });
    const heading = header.createDiv({ cls: 'esds-heading-wrap' });
    if (this.activeView === 'favorites' || this.activeView === 'itemFavorites') {
      heading.createEl('h2', { text: 'Избранное' });
      heading.createEl('p', { text: 'Сохранённые сочетания и отдельные элементы.' });

      // Tabs for combinations vs items
      const tabs = scroll.createDiv({ cls: 'esds-fav-tabs' });
      const tabCombos = tabs.createEl('button', {
        cls: `esds-button esds-btn-quiet esds-fav-tab${this.activeView === 'favorites' ? ' is-active' : ''}`,
        text: `Сочетания (${(this.plugin.userData.favorites || []).length})`,
        attr: { type: 'button', 'data-esds-action': 'favorites.tab.combos', 'aria-pressed': this.activeView === 'favorites' ? 'true' : 'false' }
      });
      const tabItems = tabs.createEl('button', {
        cls: `esds-button esds-btn-quiet esds-fav-tab${this.activeView === 'itemFavorites' ? ' is-active' : ''}`,
        text: `Элементы (${(this.plugin.userData.favoriteItems || []).length})`,
        attr: { type: 'button', 'data-esds-action': 'favorites.tab.items', 'aria-pressed': this.activeView === 'itemFavorites' ? 'true' : 'false' }
      });
      tabCombos.addEventListener('click', () => { this.activeView = 'favorites'; this.render(); });
      tabItems.addEventListener('click', () => { this.activeView = 'itemFavorites'; this.render(); });

      if (this.activeView === 'favorites') {
        this.renderComboList(scroll, this.plugin.userData.favorites || [], true);
      } else {
        this.renderFavoriteItems(scroll);
      }
    } else if (this.activeView === 'recent') {
      heading.createEl('h2', { text: 'Недавние' });
      heading.createEl('p', { text: 'Последние применённые оформления.' });
      this.renderComboList(scroll, this.plugin.userData.recent || [], false);
    } else {
      heading.createEl('h2', { text: 'Моя библиотека' });
      heading.createEl('p', { text: 'Твои палитры, фоны и инструменты управления коллекцией.' });
      this.renderLibraryView(scroll);
    }
  }
  isItemFavorite(kind, id) {
    return (this.plugin.userData.favoriteItems || []).some(item => item.kind === kind && item.id === id);
  }
  async toggleItemFavorite(kind, item) {
    const exists = (this.plugin.userData.favoriteItems || []).some(entry => entry.kind === kind && entry.id === item.id);
    const saved = await this.plugin.mutateLibrary(exists ? 'Удаление из избранного' : 'Добавление в избранное', data => {
      if (!Array.isArray(data.favoriteItems)) data.favoriteItems = [];
      const index = data.favoriteItems.findIndex(entry => entry.kind === kind && entry.id === item.id);
      if (index >= 0) data.favoriteItems.splice(index, 1);
      else data.favoriteItems.unshift({ kind, id: item.id, name: item.name || item.label || item.id, addedAt: new Date().toISOString() });
    }, { render: false });
    if (!saved) return false;
    new Notice(exists ? 'Удалено из избранного.' : 'Добавлено в избранное.');
    this.render();
    return true;
  }
  renderFavoriteItems(parent) {
    const saved = (this.plugin.userData.favoriteItems || []).filter(entry =>
      entry && ['palette', 'background', 'blockStyle'].includes(entry.kind)
    );
    const groups = [
      { kind: 'palette', title: 'Палитры', itemType: 'Палитра', icon: '◉', resolve: id => this.findPalette(id), open: (item, items) => this.openLibraryItemPreview('palette', item, items) },
      { kind: 'background', title: 'Фоны', itemType: 'Фон заметки', icon: '▧', resolve: id => this.findBackground(id), open: (item, items) => this.openLibraryItemPreview('background', item, items) },
      { kind: 'blockStyle', title: 'Дополнительные стили блоков', itemType: 'Дополнительный стиль блоков', icon: '▤', resolve: id => this.findBlockStyle(id), open: (item, items) => this.openLibraryItemPreview('blockStyle', item, items) }
    ];
    const resolvedGroups = groups.map(group => ({
      ...group,
      items: saved
        .filter(entry => entry.kind === group.kind)
        .map(entry => ({ entry, item: group.resolve(entry.id) }))
        .filter(row => row.item)
    }));
    const total = resolvedGroups.reduce((sum, group) => sum + group.items.length, 0);
    if (!total) {
      const empty = parent.createDiv({ cls: 'esds-empty-panel esds-favorite-empty' });
      empty.createEl('strong', { text: 'Пока нет избранных элементов' });
      empty.createEl('p', { text: 'Нажимай ☆ на карточках палитр, фонов и стилей блоков, чтобы сохранить их здесь.' });
      return;
    }

    // Start folded: the user opens only the category they want to browse.
    resolvedGroups.filter(group => group.items.length).forEach(group => {
      const section = parent.createDiv({ cls: `esds-favorite-group esds-favorite-group-${group.kind}` });
      const expanded = this.favoriteGroupsOpen[group.kind] === true;
      const listId = `esds-favorite-group-list-${group.kind}`;
      const heading = section.createEl('button', {
        cls: 'esds-favorite-group-heading',
        attr: { type: 'button', 'aria-expanded': expanded ? 'true' : 'false', 'aria-controls': listId, 'data-esds-action': 'favorites.group-toggle' }
      });
      heading.createSpan({ cls: 'esds-favorite-group-icon', text: group.icon });
      heading.createEl('strong', { text: group.title });
      const groupCount = heading.createSpan({ cls: 'esds-favorite-group-count', text: String(group.items.length) });
      const chevron = heading.createSpan({ cls: 'esds-favorite-group-chevron', text: '›', attr: { 'aria-hidden': 'true' } });
      const list = section.createDiv({ cls: 'esds-user-background-list esds-favorite-items-list', attr: { id: listId } });
      list.hidden = !expanded;
      if (expanded) heading.addClass('is-open');
      heading.addEventListener('click', () => {
        const next = !this.favoriteGroupsOpen[group.kind];
        this.favoriteGroupsOpen[group.kind] = next;
        list.hidden = !next;
        heading.setAttribute('aria-expanded', next ? 'true' : 'false');
        heading.toggleClass('is-open', next);
        chevron.setText('›');
      });

      group.items.forEach(({ entry, item }) => {
        const card = list.createDiv({ cls: 'esds-favorite-card' });
        const head = card.createDiv({ cls: 'esds-favorite-card-head' });
        const info = head.createDiv({ cls: 'esds-favorite-item-info' });
        info.createEl('strong', { text: item.name || item.label || entry.name || 'Элемент' });
        const detail = [group.itemType, item.category || item.group].filter(Boolean).join(' · ');
        info.createEl('small', { text: detail || group.itemType });

        // Actions live on their own full-width row so neither button can be pushed off-screen.
        const actions = card.createDiv({ cls: 'esds-favorite-card-actions' });
        const open = actions.createEl('button', { cls: 'esds-button esds-btn-cyan esds-favorite-open-button', text: 'Открыть', attr: { type: 'button', 'data-esds-action': 'favorite.open' } });
        open.addEventListener('click', () => group.open(item, group.items.map(row => row.item)));
        const remove = actions.createEl('button', { cls: 'esds-button esds-btn-outline-coral esds-favorite-remove-button', text: 'Убрать', attr: { type: 'button', title: 'Убрать из избранного', 'aria-label': 'Убрать из избранного', 'data-esds-action': 'favorite.remove' } });
        remove.addEventListener('click', async () => {
          const saved = await this.plugin.mutateLibrary('Удаление из избранного', data => {
            data.favoriteItems = (data.favoriteItems || []).filter(savedItem => !(savedItem.kind === entry.kind && savedItem.id === entry.id));
          }, { render: false });
          if (!saved) return;
          card.remove();
          const remaining = list.querySelectorAll('.esds-favorite-card').length;
          groupCount.setText(String(remaining));
          if (!remaining) section.remove();
          if (!parent.querySelector('.esds-favorite-group')) {
            const empty = parent.createDiv({ cls: 'esds-empty-panel esds-favorite-empty' });
            empty.createEl('strong', { text: 'Пока нет избранных элементов' });
            empty.createEl('p', { text: 'Нажимай ☆ на карточках палитр, фонов и стилей блоков, чтобы сохранить их здесь.' });
          }
        });
        const preview = card.createDiv({ cls: `esds-favorite-card-preview esds-favorite-preview-${group.kind}` });
        this.renderFavoriteItemPreview(preview, group.kind, item);
      });
    });
  }
  renderFavoriteItemPreview(parent, kind, item) {
    const fallbackPalette = PALETTES[0];
    const palette = kind === 'palette' ? item : (this.selectedPalette || fallbackPalette);
    const background = kind === 'palette'
      ? (this.resolvePaletteBackground(item) || BACKGROUNDS[0])
      : (kind === 'background' ? item : (this.selectedBackground || BACKGROUNDS[0]));
    const block = kind === 'blockStyle'
      ? item
      : (this.findBlockStyle(kind === 'palette' ? item.defaultBlocks : (this.selectedBlocks && this.selectedBlocks.id)) || BUILTIN_BLOCK_STYLES[0]);
    if (kind === 'palette') {
      // Use the same live preview renderer as the palette-selection cards,
      // so Favorites and the palette picker always show an identical sample.
      const sample = parent.createDiv({
        cls: `esds-palette-rich-sample esds-preview esds-inline-theme ${palette.id} esds-palette-${palette.id} ${background.id} esds-frames-from-palette`
      });
      this.setPreviewTheme(sample, palette, background, block);
      this.renderPaletteRichSampleContent(sample);
      return;
    }

    const sample = parent.createDiv({
      cls: `esds-preview esds-inline-theme esds-favorite-item-preview ${palette.id} esds-palette-${palette.id} ${background.id} esds-blocks-${block.id} esds-frames-from-palette`
    });
    this.setPreviewTheme(sample, palette, background, block);
    if (kind === 'blockStyle') sample.removeClass('esds-frames-from-palette');

    if (kind === 'background') {
      this.renderBackgroundSampleNote(sample);
    } else {
      this.renderBlockGallery(sample, item.previewCallouts || ['example', 'important']);
    }
  }
  renderComboThumbnail(parent, combo) {
    const palette = this.findPalette(combo.paletteId) || PALETTES[0];
    const background = this.findBackground(combo.backgroundId) || this.resolvePaletteBackground(palette) || BACKGROUNDS[0];
    const thumb = parent.createDiv({ cls: `esds-combo-thumb esds-preview ${palette.id} esds-palette-${palette.id} ${background.id} esds-frames-from-palette` });
    const note = thumb.createDiv({ cls: 'esds-combo-thumb-note' });
    note.createEl('strong', { cls: 'esds-combo-thumb-heading', text: 'Термин' });
    note.createEl('span', { cls: 'esds-combo-thumb-en', text: 'Ключевое понятие' });
    note.createEl('small', { cls: 'esds-combo-thumb-ipa', text: 'Произношение / пояснение' });
    const callout = note.createDiv({ cls: 'esds-demo-callout esds-callout-important' });
    callout.createEl('strong', { text: 'Важная мысль' });
    callout.createEl('p', { text: 'Образец оформления из палитры' });
    return thumb;
  }
  renderComboList(parent, combos, allowDelete) {
    if (!combos.length) {
      const empty = parent.createDiv({ cls: 'esds-empty-panel' });
      empty.createEl('strong', { text: allowDelete ? 'Пока нет избранных сочетаний' : 'История пока пуста' });
      empty.createEl('p', { text: allowDelete ? 'Добавляй понравившиеся варианты в избранное из окна предпросмотра.' : 'После применения оформления оно автоматически появится здесь.' });
      return;
    }
    const list = parent.createDiv({ cls: 'esds-combo-list' });
    combos.forEach((combo, index) => {
      const card = list.createDiv({ cls: 'esds-combo-card esds-combo-card-clickable', attr: { role: 'button', tabindex: '0', 'aria-label': `Открыть предпросмотр: ${combo.label || 'Оформление'}` } });
      this.renderComboThumbnail(card, combo);
      const info = card.createDiv({ cls: 'esds-combo-info' });
      info.createEl('strong', { text: combo.label || 'Оформление' });
      const palette = this.findPalette(combo.paletteId) || PALETTES[0];
      const background = this.findBackground(combo.backgroundId);
      info.createEl('small', { text: `${palette.name} · ${background ? (background.label || background.name) : 'Фон'} · рамки палитры` });
      const openPreview = () => this.loadCombo(combo);
      card.addEventListener('click', event => { if (event.target.closest('button')) return; openPreview(); });
      card.addEventListener('keydown', event => {
        if (event.target !== card) return;
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openPreview(); }
      });
      if (allowDelete) {
        const actions = card.createDiv({ cls: 'esds-combo-actions' });
        const remove = actions.createEl('button', { cls: 'esds-button esds-btn-outline-coral', text: 'Убрать', attr: { type: 'button', 'data-esds-action': 'favorite.remove' } });
        remove.addEventListener('click', async event => {
          event.stopPropagation();
          const saved = await this.plugin.mutateLibrary('Удаление сочетания из избранного', data => {
            data.favorites = (data.favorites || []).filter(entry => entry.key !== combo.key);
          }, { render: false });
          if (saved) this.render();
        });
      }
    });
  }
  libraryItems(kind) {
    if (kind === 'palette') return this.plugin.userData.palettes || [];
    if (kind === 'background') return this.plugin.userData.backgrounds || [];
    return (this.plugin.userData.blockStyles || []).map(normalizeBlockStyle);
  }
  libraryCategoryName(kind, item) {
    return kind === 'background' ? (item.group || item.category || 'Мои фоны') : (item.category || (kind === 'palette' ? 'Мои палитры' : 'Мои стили'));
  }
  openLibraryItemPreview(kind, item, visibleItems = null) {
    const items = visibleItems && visibleItems.length ? visibleItems : this.libraryItems(kind);
    const index = Math.max(0, items.findIndex(entry => entry.id === item.id));
    new LibraryItemPreviewModal(this.app, this, kind, items, index).open();
  }
  manageLibraryCatalogItem(kind, item, anchorEl, action = null) {
    const arrayKey = kind === 'palette' ? 'palettes' : kind === 'background' ? 'backgrounds' : 'blockStyles';
    const getName = value => value.name || value.label || value.id;
    const run = async (label, mutator, notice) => {
      const saved = await this.plugin.mutateLibrary(label, mutator, { render: false });
      if (!saved) return false;
      this.plugin.refreshGeneratedStyles();
      this.render();
      if (notice) new Notice(notice);
      return true;
    };
    const actions = [
      ...(kind === 'palette' ? [
        ['✎ Переименовать', '', async () => {
          const value = await promptText(this.app, { title: 'Переименование палитры', value: getName(item), placeholder: 'Новое название палитры', submitLabel: 'Переименовать' });
          if (value === null || !value.trim()) return;
          const requested = value.trim();
          const current = (this.plugin.userData.palettes || []).find(entry => entry.id === item.id);
          if (!current) { new Notice('Палитра уже отсутствует в библиотеке.'); return; }
          const finalName = esdsUniqueName(requested, (this.plugin.userData.palettes || []).filter(entry => entry.id !== item.id).map(entry => entry.name), 100);
          await run('Переименование палитры', data => {
            const live = (data.palettes || []).find(entry => entry.id === item.id);
            if (!live) throw new Error('Палитра уже отсутствует.');
            live.name = finalName; live.updatedAt = new Date().toISOString();
          }, finalName === requested ? 'Палитра переименована.' : 'Палитра переименована в «' + finalName + '».');
        }],
        ['↑ Поднять выше', '', () => this.reorderUserPalette(item, -1)],
        ['↓ Опустить ниже', '', () => this.reorderUserPalette(item, 1)]
      ] : [
        ['✎ Переименовать', '', async () => {
          const value = await promptText(this.app, {
            title: kind === 'background' ? 'Переименование фона' : 'Переименование стиля блоков',
            value: getName(item), placeholder: 'Новое название', submitLabel: 'Переименовать'
          });
          if (value === null || !value.trim()) return;
          const requested = value.trim();
          const finalName = esdsUniqueName(requested, (this.plugin.userData[arrayKey] || []).filter(entry => entry.id !== item.id).map(entry => entry.name || entry.label), 120);
          await run('Переименование элемента', data => {
            const live = (data[arrayKey] || []).find(entry => entry.id === item.id);
            if (!live) throw new Error('Элемент уже отсутствует.');
            if (live.name || kind === 'blockStyle') live.name = finalName;
            if (live.label || kind === 'background') live.label = finalName;
            live.updatedAt = new Date().toISOString();
          }, finalName === requested ? 'Переименовано.' : 'Переименовано в «' + finalName + '».');
        }]
      ]),
      ['↗ Переместить в категорию', '', async () => {
        const categoryKind = arrayKey;
        const currentId = this.categoryIdForItem(categoryKind, item);
        const choice = await this.chooseCategory(categoryKind, {
          title: 'Перемещение в категорию',
          description: 'Выберите категорию назначения для «' + getName(item) + '».',
          suggestedCategoryId: currentId
        });
        if (!choice) return;
        await run('Перемещение элемента', data => {
          const target = (data.categories[categoryKind] || []).find(category => category.id === choice.categoryId);
          if (!target) throw new Error('Категория назначения больше не существует.');
          const live = (data[arrayKey] || []).find(entry => entry.id === item.id);
          if (!live) throw new Error('Элемент уже отсутствует в библиотеке.');
          live.categoryId = target.id;
          live.category = target.name;
          if (kind === 'background') live.group = target.name;
          live.updatedAt = new Date().toISOString();
        }, 'Элемент перемещён в «' + (choice.path || choice.name) + '».');
      }],
      ['⧉ Дублировать', '', async () => {
        const currentItems = this.plugin.userData[arrayKey] || [];
        const copyName = esdsUniqueName(getName(item) + ' (копия)', currentItems.map(entry => entry.name || entry.label), 120);
        const copy = clone(item);
        copy.id = esdsUniqueId((kind === 'background' ? 'bg-custom-' : 'user-') + slugify(copyName), currentItems.map(entry => entry.id));
        if (copy.name || kind !== 'background') copy.name = copyName;
        if (copy.label || kind === 'background') copy.label = copyName;
        copy.source = 'user'; copy.createdAt = new Date().toISOString(); copy.updatedAt = copy.createdAt;
        await run('Дублирование элемента', data => {
          if (!(data[arrayKey] || []).some(entry => entry.id === item.id)) throw new Error('Исходный элемент уже отсутствует.');
          data[arrayKey].push(clone(copy));
        }, 'Создана копия «' + copyName + '».');
      }],
      ['⇩ Экспорт JSON', '', async () => {
        const props = kind === 'palette' ? ['selectedPalette'] : kind === 'background' ? ['selectedBackground'] : ['selectedBlocks'];
        const previous = props.map(key => this[key]);
        this[props[0]] = item;
        try { await this.exportItem(kind); } finally { props.forEach((key, index) => { this[key] = previous[index]; }); }
      }],
      ['✕ Удалить', 'esds-menu-danger', async () => {
        if (!confirm('Удалить «' + getName(item) + '» из библиотеки?')) return;
        const saved = await run('Удаление элемента', data => {
          const idSet = new Set([item.id]);
          if (kind === 'background') LibraryModel.repairPaletteBackgroundLinks(data, { builtinBackgroundIds: BUILTIN_BACKGROUND_IDS, excludeIds: idSet });
          data[arrayKey] = (data[arrayKey] || []).filter(entry => entry.id !== item.id);
          data.favoriteItems = (data.favoriteItems || []).filter(entry => !(entry.kind === kind && entry.id === item.id));
          data.favorites = (data.favorites || []).filter(entry => !idSet.has(entry.id));
          data.recent = (data.recent || []).filter(entry => !idSet.has(entry.id));
        }, 'Элемент удалён.');
        if (saved && kind === 'palette' && this.selectedPalette?.id === item.id) this.selectPalette(PALETTES[0], false);
        if (saved && kind === 'background' && this.selectedBackground?.id === item.id) this.selectBackground(BACKGROUNDS[0], false);
        if (saved && kind === 'blockStyle' && this.selectedBlocks?.id === item.id) this.selectedBlocks = BUILTIN_BLOCK_STYLES[0];
      }]
    ];
    if (action) {
      const selectedAction = actions.find(entry => entry[0].includes(action));
      if (selectedAction) { selectedAction[2](); return; }
    }
    this.openItemMenu(anchorEl, actions);
  }
  // Rich live sample for palette previews (LibraryItemPreviewModal + favorites).
  // Previously missing: opening a palette preview or the favorites view threw TypeError.
  // Structure matches the .esds-palette-rich-sample / .esds-rich-sample CSS design system.
  renderPaletteRichSampleContent(container) {
    const sample = container.createDiv({ cls: 'esds-rich-sample' });
    sample.createEl('strong', { cls: 'esds-rich-title', text: 'Ключевое понятие' });
    sample.createEl('span', { cls: 'esds-en', text: 'Foreign term' });
    sample.createEl('span', { cls: 'esds-ipa', text: 'Произношение / транскрипция' });
    sample.createEl('span', { cls: 'esds-translation', text: 'Перевод или краткое значение' });
    // TZ 4.1 (PREV-001): the full palette preview must demonstrate the complete
    // callout set, not a single block. The compact card thumbnail
    // (renderPaletteCardThumbnail) intentionally stays minimal.
    this.renderBlockGallery(sample, ['rule', 'example', 'important', 'tip', 'practice', 'success']);
    return sample;
  }
  // Compact palette thumbnail inside catalog cards.
  // Previously missing: every palette card under a category or a search query threw
  // TypeError, so palettes were invisible (counter said "35 палитр" over an empty grid).
  renderPaletteCardThumbnail(preview) {
    const sample = preview.createDiv({ cls: 'esds-rich-sample' });
    sample.createEl('strong', { cls: 'esds-rich-title', text: 'Ключевое понятие' });
    sample.createEl('span', { cls: 'esds-en', text: 'Foreign term' });
    sample.createEl('span', { cls: 'esds-ipa', text: 'Произношение / транскрипция' });
    sample.createEl('span', { cls: 'esds-translation', text: 'Перевод или краткое значение' });
    const callout = sample.createDiv({ cls: 'esds-rich-mini-callout esds-demo-callout esds-callout-important' });
    callout.createEl('strong', { text: 'Важно' });
    callout.createEl('span', { text: 'Образец оформления из палитры' });
    return sample;
  }
  // Palette card for renderPaletteSection results (category view + search results).
  // Previously this method was missing entirely: every attempt to render palette cards
  // inside a category or under a search query threw TypeError, so the counter said
  // "35 палитр" while no cards were visible (see tests/unit/palette-card-contract.test.js).
  renderPaletteCard(parent, palette, visibleItems = null) {
    if (!palette) return null;
    const userOwned = (this.plugin.userData.palettes || []).some(entry => entry.id === palette.id);
    const isSelectedForBulk = userOwned && this.bulkMode && this.bulkPaletteSelection.has('palette:' + palette.id);
    const paletteName = palette.name || palette.label || 'Без названия';
    const card = parent.createDiv({
      cls: 'esds-template-card esds-palette-template-card' + (isSelectedForBulk ? ' is-bulk-selected' : ''),
      attr: { 'data-palette-id': palette.id }
    });
    const categoryId = this.categoryIdForItem('palettes', palette);
    const category = this.getCategoryById('palettes', categoryId);
    const background = this.resolvePaletteBackground(palette) || this.selectedBackground || BACKGROUNDS[0];
    const block = this.getPreferredBlockStyle(palette);
    const thumbnail = card.createDiv({
      cls: 'esds-palette-rich-sample esds-preview ' + palette.id + ' esds-palette-' + palette.id + ' ' + (background.id || '') + ' esds-frames-from-palette',
      attr: { 'aria-hidden': 'true' }
    });
    this.setPreviewTheme(thumbnail, palette, background, block);
    this.renderPaletteCardThumbnail(thumbnail);
    const heading = card.createDiv({ cls: 'esds-template-card-heading' });
    heading.createEl('strong', { text: paletteName });
    const actions = heading.createDiv({ cls: 'esds-card-manage-tools' });
    if (this.bulkMode && userOwned) {
      const wrap = actions.createEl('label', { cls: 'esds-bulk-check-wrap', attr: { 'aria-label': 'Выбрать палитру ' + paletteName } });
      const box = wrap.createEl('input', { attr: { type: 'checkbox' } });
      box.checked = isSelectedForBulk;
      wrap.createSpan({ cls: 'esds-bulk-check-label', text: 'выбрать' });
      box.addEventListener('change', () => {
        const key = 'palette:' + palette.id;
        if (box.checked) this.bulkPaletteSelection.add(key); else this.bulkPaletteSelection.delete(key);
        card.classList.toggle('is-bulk-selected', box.checked);
        if (this._paletteBulkCountEl && Number.isFinite(this._paletteBulkTotal)) {
          const selectedNow = [...this.bulkPaletteSelection].filter(key0 => key0.startsWith('palette:')
            && (this.plugin.userData.palettes || []).some(entry => entry.id === key0.slice('palette:'.length))).length;
          this._paletteBulkCountEl.textContent = 'Выбрано: ' + selectedNow + ' из ' + this._paletteBulkTotal + ' пользовательских палитр';
        }
      });
      box.addEventListener('click', event => event.stopPropagation());
      wrap.addEventListener('click', event => event.stopPropagation());
    }
    const favorite = actions.createEl('button', {
      cls: 'esds-icon-btn esds-item-favorite-button',
      text: this.isItemFavorite('palette', palette.id) ? '★' : '☆',
      attr: { type: 'button', title: this.isItemFavorite('palette', palette.id) ? 'Убрать из избранных элементов' : 'В избранные элементы', 'aria-label': this.isItemFavorite('palette', palette.id) ? 'Убрать из избранных элементов' : 'В избранные элементы', 'data-esds-action': 'item.favorite' }
    });
    favorite.addEventListener('click', event => { event.stopPropagation(); this.toggleItemFavorite('palette', palette); });
    if (userOwned) {
      const menu = actions.createEl('button', {
        cls: 'esds-icon-btn esds-more-btn esds-palette-manage-menu', text: '⋯',
        attr: { type: 'button', title: 'Действия с палитрой', 'aria-label': 'Меню действий палитры', 'data-esds-action': 'item.menu.open' }
      });
      menu.addEventListener('click', event => { event.stopPropagation(); this.manageLibraryCatalogItem('palette', palette, menu); });
    }
    const info = card.createDiv({ cls: 'esds-palette-template-info' });
    info.createEl('small', { text: category ? this.categoryPath('palettes', categoryId).join(' / ') : this.libraryCategoryName('palette', palette) });
    const view = card.createEl('button', {
      cls: 'esds-button esds-btn-quiet esds-palette-card-view',
      text: 'Просмотр и применение',
      attr: { type: 'button', 'data-esds-action': 'item.preview-apply', 'aria-label': 'Просмотр и применение палитры ' + paletteName }
    });
    view.addEventListener('click', event => { event.stopPropagation(); this.openLibraryItemPreview('palette', palette, visibleItems); });
    card.addEventListener('click', event => { if (!event.target.closest('button,input,label')) this.openLibraryItemPreview('palette', palette, visibleItems); });
    card.addEventListener('keydown', event => {
      if (event.target !== card) return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.openLibraryItemPreview('palette', palette, visibleItems); }
    });
    return card;
  }
  renderLibraryCatalogCard(parent, kind, item, visibleItems) {
    const arrayKey = kind === 'palette' ? 'palettes' : kind === 'background' ? 'backgrounds' : 'blockStyles';
    const userOwned = (this.plugin.userData[arrayKey] || []).some(entry => entry.id === item.id);
    const palette = kind === 'palette' ? item : this.selectedPalette;
    const background = kind === 'background' ? item : (kind === 'palette' ? (this.resolvePaletteBackground(item) || this.selectedBackground) : this.selectedBackground);
    const block = kind === 'blockStyle' ? item : this.getPreferredBlockStyle(palette);
    const isSelectedForBulk = userOwned && this.bulkMode && this.bulkSelection.has(kind + ':' + item.id);
    const card = parent.createDiv({ cls: 'esds-library-catalog-card esds-library-catalog-' + kind + (isSelectedForBulk ? ' is-bulk-selected' : '') });
    const heading = card.createDiv({ cls: 'esds-library-catalog-heading' });
    heading.createEl('strong', { text: item.name || item.label || 'Без названия' });
    const categoryId = this.categoryIdForItem(arrayKey, item);
    const category = this.getCategoryById(arrayKey, categoryId);
    heading.createEl('small', { text: category ? this.categoryPath(arrayKey, categoryId).join(' / ') : this.libraryCategoryName(kind, item) });
    const preview = card.createDiv({ cls: 'esds-library-catalog-thumb esds-preview ' + palette.id + ' esds-palette-' + palette.id + ' ' + (background.id || '') + ' esds-frames-from-palette' });
    this.setPreviewTheme(preview, palette, background, block);
    if (kind === 'palette') this.renderPaletteCardThumbnail(preview);
    else if (kind === 'background') this.renderMiniNote(preview, true);
    else this.renderBlockGallery(preview, item.previewCallouts || ['example', 'important', 'tip']);
    const actions = card.createDiv({ cls: 'esds-library-catalog-actions' });
    if (this.bulkMode && userOwned) {
      const wrap = actions.createEl('label', { cls: 'esds-bulk-check-wrap', attr: { 'aria-label': 'Выбрать «' + (item.name || item.label || item.id) + '»' } });
      const box = wrap.createEl('input', { attr: { type: 'checkbox' } });
      box.checked = isSelectedForBulk;
      wrap.createSpan({ cls: 'esds-bulk-check-label', text: 'выбрать' });
      box.addEventListener('change', () => {
        const key = kind + ':' + item.id;
        if (box.checked) this.bulkSelection.add(key); else this.bulkSelection.delete(key);
        card.classList.toggle('is-bulk-selected', box.checked);
        if (this._bulkCounterEl) this._bulkCounterEl.textContent = String(this.bulkSelection.size);
      });
      box.addEventListener('click', event => event.stopPropagation());
      wrap.addEventListener('click', event => event.stopPropagation());
    }
    const view = actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Просмотр и применение', attr: { type: 'button', 'data-esds-action': 'item.preview-apply' } });
    view.addEventListener('click', event => { event.stopPropagation(); this.openLibraryItemPreview(kind, item, visibleItems); });
    if (userOwned) {
      if (kind === 'palette') {
        const rename = actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Переименовать', attr: { type: 'button', title: 'Переименовать палитру', 'data-esds-action': 'item.rename' } });
        rename.addEventListener('click', event => { event.stopPropagation(); this.manageLibraryCatalogItem(kind, item, rename, 'Переименовать'); });
      }
      const move = actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Переместить', attr: { type: 'button', title: 'Переместить в другую категорию', 'data-esds-action': 'item.move' } });
      move.addEventListener('click', event => { event.stopPropagation(); this.manageLibraryCatalogItem(kind, item, move, 'Переместить'); });
      const remove = actions.createEl('button', { cls: 'esds-button esds-btn-outline-coral', text: 'Удалить', attr: { type: 'button', title: 'Удалить из пользовательской библиотеки', 'data-esds-action': 'item.delete' } });
      remove.addEventListener('click', event => { event.stopPropagation(); this.manageLibraryCatalogItem(kind, item, remove, 'Удалить'); });
      const more = actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: '⋯', attr: { type: 'button', title: 'Все действия с элементом', 'aria-label': 'Меню действий элемента', 'data-esds-action': 'item.menu.open' } });
      more.addEventListener('click', event => { event.stopPropagation(); this.manageLibraryCatalogItem(kind, item, more); });
    }
    card.addEventListener('click', event => { if (!event.target.closest('button,input,label')) this.openLibraryItemPreview(kind, item, visibleItems); });
  }


  renderBulkBar(parent, itemKind, categoryKind) {
    const arrayKey = categoryKind;
    const itemsAll = this.plugin.userData[arrayKey] || [];
    const contextCategoryId = this.libraryCategoryId || null;
    const contextQuery = String(this.librarySearchText || '').trim().toLocaleLowerCase();
    const items = itemsAll.filter(item => {
      const inCategory = !contextCategoryId || this.categoryIdForItem(categoryKind, item) === contextCategoryId;
      const searchable = String(item.name || item.label || '').toLocaleLowerCase();
      return inCategory && (!contextQuery || searchable.includes(contextQuery));
    });
    const selectedIds = () => [...this.bulkSelection]
      .filter(key => key.startsWith(itemKind + ':'))
      .map(key => key.slice(key.indexOf(':') + 1))
      .filter(id => items.some(item => item.id === id));
    const bar = parent.createDiv({ cls: 'esds-bulk-bar' });
    const info = bar.createDiv({ cls: 'esds-bulk-bar-info' });
    const counter = info.createSpan({ cls: 'esds-bulk-count' });
    const categoryName = contextCategoryId ? this.getCategoryById(categoryKind, contextCategoryId)?.name : '';
    const contextLabel = categoryName ? 'Категория: ' + categoryName : (contextQuery ? 'Результаты поиска' : 'Вся библиотека');
    const refreshCounter = () => { counter.textContent = contextLabel + ' · Выбрано: ' + selectedIds().length + ' из ' + items.length; };
    refreshCounter(); this._bulkCounterEl = counter;
    const actions = bar.createDiv({ cls: 'esds-bulk-bar-actions' });
    const requireSelection = () => {
      const ids = selectedIds();
      if (!ids.length) { new Notice('Сначала отметьте пользовательские элементы.'); return null; }
      return ids;
    };
    actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Выбрать всё', attr: { type: 'button', 'data-esds-action': 'library.bulk.select-all' } })
      .addEventListener('click', () => { items.forEach(item => this.bulkSelection.add(itemKind + ':' + item.id)); this.render(); });
    actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Снять выбор', attr: { type: 'button', 'data-esds-action': 'library.bulk.clear' } })
      .addEventListener('click', () => { items.forEach(item => this.bulkSelection.delete(itemKind + ':' + item.id)); this.render(); });
    const move = actions.createEl('button', { cls: 'esds-button esds-btn-cyan', text: '↗ Переместить', attr: { type: 'button', title: 'Переместить выбранные элементы в категорию', 'data-esds-action': 'library.bulk.move' } });
    move.addEventListener('click', () => esdsRunBusy(move, { busyText: 'Перемещаем…' }, async () => {
      const ids = requireSelection(); if (!ids) return false;
      const choice = await this.chooseCategory(categoryKind, { title: 'Массовое перемещение', description: 'Выберите категорию назначения.' });
      if (!choice) return false;
      const ok = await this.plugin.mutateLibrary('Массовое перемещение элементов', data => {
        const destination = data.categories[categoryKind].find(category => category.id === choice.categoryId);
        if (!destination) throw new Error('Категория назначения больше не существует.');
        const idSet = new Set(ids);
        (data[arrayKey] || []).forEach(item => {
          if (!idSet.has(item.id)) return;
          item.categoryId = destination.id;
          if (categoryKind === 'backgrounds') { item.group = destination.name; item.category = destination.name; }
          else item.category = destination.name;
          item.updatedAt = new Date().toISOString();
        });
      }, { render: false });
      if (ok) { this.bulkSelection.clear(); this.plugin.refreshGeneratedStyles(); this.render(); new Notice('Перемещено элементов: ' + ids.length + '.'); }
      return !!ok;
    }));
    actions.createEl('button', { cls: 'esds-button esds-btn-teal', text: '↘ ZIP', attr: { type: 'button', title: 'Экспорт выбранных в ZIP', 'data-esds-action': 'library.bulk.export-zip' } })
      .addEventListener('click', () => { const ids = requireSelection(); if (ids) { const set = new Set(ids); this.exportBulkZip(itemKind, items.filter(item => set.has(item.id))); } });
    actions.createEl('button', { cls: 'esds-button esds-btn-teal', text: '↘ JSON', attr: { type: 'button', title: 'Экспорт выбранных в JSON', 'data-esds-action': 'library.bulk.export-json' } })
      .addEventListener('click', () => { const ids = requireSelection(); if (ids) { const set = new Set(ids); this.exportBulkJson(itemKind, items.filter(item => set.has(item.id))); } });
    const remove = actions.createEl('button', { cls: 'esds-button esds-btn-outline-coral', text: '✕ Удалить', attr: { type: 'button', title: 'Удалить выбранные из личной библиотеки', 'data-esds-action': 'library.bulk.delete' } });
    remove.addEventListener('click', async () => {
      if (remove.disabled || remove.dataset.esdsBusy === '1') return;
      const ids = requireSelection(); if (!ids) return;
      if (!confirm('Удалить выбранные элементы (' + ids.length + ') из личной библиотеки?')) return;
      await esdsRunBusy(remove, { busyText: 'Удаляем…', successText: '✓ Удалено' }, async () => {
        const idSet = new Set(ids);
        const ok = await this.plugin.mutateLibrary('Массовое удаление элементов', data => {
          data[arrayKey] = (data[arrayKey] || []).filter(item => !idSet.has(item.id));
          data.favoriteItems = (data.favoriteItems || []).filter(entry => !(entry.kind === itemKind && idSet.has(entry.id)));
          data.favorites = (data.favorites || []).filter(entry => !idSet.has(entry.id));
          data.recent = (data.recent || []).filter(entry => !idSet.has(entry.id));
        }, { render: false });
        if (!ok) return false;
        if (itemKind === 'palette' && idSet.has(this.selectedPalette?.id)) this.selectPalette(PALETTES[0], false);
        if (itemKind === 'background' && idSet.has(this.selectedBackground?.id)) this.selectBackground(BACKGROUNDS[0], false);
        if (itemKind === 'blockStyle' && idSet.has(this.selectedBlocks?.id)) this.selectedBlocks = BUILTIN_BLOCK_STYLES[0];
        this.bulkSelection.clear(); this.plugin.refreshGeneratedStyles(); this.render();
        new Notice('Удалено элементов: ' + ids.length + '.');
        return true;
      });
    });
  }


  renderLibraryCatalog(parent) {
    const tabs = parent.createDiv({ cls: 'esds-library-catalog-tabs' });
    [['palette', 'Палитры'], ['background', 'Фоны'], ['blockStyle', 'Стили блоков']].forEach(([kind, label]) => {
      const button = tabs.createEl('button', { cls: 'esds-button ' + (this.libraryKind === kind ? 'esds-primary' : 'esds-btn-quiet'), text: label, attr: { type: 'button', 'aria-pressed': this.libraryKind === kind ? 'true' : 'false', 'data-esds-action': 'library.tab.' + (kind === 'blockStyle' ? 'block-styles' : kind === 'background' ? 'backgrounds' : 'palettes') } });
      button.addEventListener('click', () => {
        this.libraryKind = kind; this.libraryCategoryId = null; this.libraryCategory = null;
        this.librarySearchText = ''; this.bulkMode = false; this.bulkSelection.clear(); this._focusLibraryTab = true; this.render();
      });
    });
    const kind = this.libraryKind;
    const categoryKind = kind === 'palette' ? 'palettes' : kind === 'background' ? 'backgrounds' : 'blockStyles';
    const allItems = this.sortItems(this.libraryItems(kind), this.sortModes[categoryKind]);
    const categories = this.getCategories(categoryKind);
    const byId = new Map(categories.map(category => [category.id, category]));
    const groupItems = new Map(categories.map(category => [category.id, []]));
    allItems.forEach(item => {
      const id = this.categoryIdForItem(categoryKind, item);
      if (!groupItems.has(id)) groupItems.set(id, []);
      groupItems.get(id).push(item);
    });
    const directCounts = new Map([...groupItems].map(([id, items]) => [id, items.length]));
    const totalCounts = new Map(categories.map(category => {
      let total = 0;
      this.categoryDescendantIds(categoryKind, category.id).forEach(id => total += directCounts.get(id) || 0);
      return [category.id, total];
    }));
    const rootIds = () => this.sortedCategories(categoryKind, categories.filter(category => !category.parentId).map(category => category.id), totalCounts);
    const childIds = id => this.sortedCategories(categoryKind, categories.filter(category => category.parentId === id).map(category => category.id), totalCounts);
    if (this.bulkMode) this.renderBulkBar(parent, kind, categoryKind);
    const controls = parent.createDiv({ cls: 'esds-library-catalog-controls' });
    this.addSortSelect(controls, categoryKind);
    this.addCategorySortSelect(controls, categoryKind);
    const bulkToggle = controls.createEl('button', {
      cls: 'esds-button esds-btn-quiet' + (this.bulkMode ? ' is-active' : ''),
      text: this.bulkMode ? '✕ Выйти из выделения' : '☑ Выделение',
      attr: { type: 'button', 'aria-pressed': this.bulkMode ? 'true' : 'false', title: 'Массовые операции с элементами этого типа', 'data-esds-action': 'library.bulk.toggle' }
    });
    bulkToggle.addEventListener('click', () => { this.bulkMode = !this.bulkMode; this.bulkSelection.clear(); this.render(); });
    const search = controls.createEl('input', { cls: 'esds-text-input', attr: { type: 'search', placeholder: 'Поиск по всей коллекции…' } });
    search.value = this.librarySearchText || '';
    const count = controls.createEl('small', { cls: 'esds-library-catalog-count', text: '' });
    const directory = parent.createDiv({ cls: 'esds-catalog-directory' });
    const grid = parent.createDiv({ cls: 'esds-library-catalog-grid' });
    const getSelectedId = () => this.libraryCategoryId && byId.has(this.libraryCategoryId)
      ? this.libraryCategoryId : null;
    const drawFolder = (target, id) => {
      const category = byId.get(id);
      if (!category) return;
      const direct = groupItems.get(id) || [];
      const total = totalCounts.get(id) || direct.length;
      const folder = target.createDiv({ cls: 'esds-catalog-folder', attr: { role: 'button', tabindex: '0', 'aria-label': 'Открыть категорию ' + category.name + ', ' + total + ' элементов' } });
      const visual = folder.createDiv({ cls: 'esds-catalog-folder-visual' });
      let swatches = [];
      if (kind === 'palette') {
        const sample = direct[0];
        swatches = sample?.roles ? [sample.roles.heading, sample.roles.term, sample.roles.focus, sample.roles.translation] : ['var(--interactive-accent)', 'var(--color-purple)', 'var(--color-green)', 'var(--color-orange)'];
      } else if (kind === 'background') {
        swatches = ['var(--background-secondary)', 'var(--background-primary-alt)', 'var(--interactive-accent)', 'var(--background-modifier-border)'];
      } else {
        const sample = direct[0];
        swatches = [sample?.colors?.light?.rule, sample?.colors?.light?.important, sample?.colors?.light?.tip, 'var(--interactive-accent)'];
      }
      swatches.forEach(color => {
        const swatch = visual.createSpan({ cls: 'esds-catalog-folder-swatch' });
        if (color) { if (typeof color === 'string' && color.startsWith('var(')) swatch.style.background = color; else swatch.style.backgroundColor = colorToHex(color); }
      });
      const info = folder.createDiv({ cls: 'esds-catalog-folder-info' });
      info.createEl('strong', { text: category.name });
      info.createEl('small', { text: category.description || 'Категория библиотеки.' });
      const footer = folder.createDiv({ cls: 'esds-catalog-folder-footer' });
      footer.createSpan({ text: total + ' элементов · прямо: ' + direct.length });
      footer.createSpan({ text: 'Открыть ›' });
      const menu = folder.createEl('button', { cls: 'esds-icon-btn esds-catalog-folder-menu', text: '⋯', attr: { type: 'button', title: 'Управление категорией', 'aria-label': 'Управление категорией ' + category.name, 'data-esds-action': 'category.menu.open' } });
      menu.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); this.openCategoryMenu(categoryKind, id, menu); });
      const open = () => { this.bulkSelection.clear(); this.libraryCategoryId = id; this.libraryCategory = category.name; render(); };
      folder.addEventListener('click', event => { if (!event.target.closest('button,input,label')) open(); });
      folder.addEventListener('keydown', event => { if (event.target !== folder) return; if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } });
    };
    const render = () => {
      directory.empty(); grid.empty();
      const query = esdsNormalizeSearchQuery(search.value);
      this.librarySearchText = search.value;
      const selectedId = getSelectedId();
      if (!query && !selectedId) {
        const heading = directory.createDiv({ cls: 'esds-catalog-directory-heading' });
        heading.createEl('strong', { text: kind === 'palette' ? 'Категории палитр' : kind === 'background' ? 'Категории фонов' : 'Категории стилей блоков' });
        heading.createEl('small', { text: allItems.length + ' элементов · ' + categories.length + ' категорий' });
        const folders = directory.createDiv({ cls: 'esds-catalog-folder-grid' });
        rootIds().forEach(id => drawFolder(folders, id));
        if (!categories.length) directory.createEl('p', { cls: 'esds-empty', text: 'Категорий пока нет. Создайте категорию или импортируйте элементы.' });
        count.setText(categories.length + ' категорий');
        return;
      }
      const selected = selectedId ? byId.get(selectedId) : null;
      const visible = allItems.filter(item => {
        const categoryId = this.categoryIdForItem(categoryKind, item);
        const categoryName = byId.get(categoryId)?.name || '';
        const haystack = esdsItemSearchHaystack(item, categoryName);
        const matchesQuery = !query || haystack.includes(query);
        const matchesCategory = !selectedId || !!query || categoryId === selectedId;
        return matchesQuery && matchesCategory;
      });
      const header = grid.createDiv({ cls: 'esds-catalog-results-heading' });
      if (selected && !query) {
        const parentCategory = selected.parentId ? byId.get(selected.parentId) : null;
        const back = header.createEl('button', { cls: 'esds-button esds-btn-quiet', text: parentCategory ? '‹ ' + parentCategory.name : '‹ Все категории', attr: { type: 'button', 'data-esds-action': 'catalog.back' } });
        back.addEventListener('click', () => {
          this.bulkSelection.clear();
          this.libraryCategoryId = parentCategory?.id || null;
          this.libraryCategory = parentCategory?.name || null;
          render();
        });
        header.createEl('strong', { text: selected.name });
      } else header.createEl('strong', { text: 'Результаты поиска по всей коллекции' });
      header.createEl('small', { text: visible.length + ' элементов' });
      count.setText(visible.length + ' из ' + allItems.length);
      if (selected && !query) {
        const children = childIds(selected.id);
        if (children.length) {
          const subHeading = directory.createDiv({ cls: 'esds-catalog-directory-heading' });
          subHeading.createEl('strong', { text: 'Подкатегории' });
          subHeading.createEl('small', { text: String(children.length) });
          const subGrid = directory.createDiv({ cls: 'esds-catalog-folder-grid' });
          children.forEach(id => drawFolder(subGrid, id));
        }
      }
      if (!visible.length) {
        grid.createEl('p', { cls: 'esds-empty esds-library-catalog-empty', text: query ? 'По запросу ничего не найдено.' : 'В этой категории пока нет элементов. Подкатегории показаны выше, если они есть.' });
        return;
      }
      let rendered = 0;
      const appendBatch = () => {
        const batch = visible.slice(rendered, rendered + this.catalogPageSize);
        batch.forEach(item => this.renderLibraryCatalogCard(grid, kind, item, visible));
        rendered += batch.length;
        const old = grid.querySelector('.esds-catalog-more'); if (old) old.remove();
        if (rendered < visible.length) {
          const more = grid.createEl('button', { cls: 'esds-button esds-btn-quiet esds-catalog-more', text: 'Показать ещё · ' + (visible.length - rendered), attr: { type: 'button', 'data-esds-action': 'catalog.show-more' } });
          more.addEventListener('click', appendBatch);
        }
      };
      appendBatch();
    };
    search.addEventListener('input', () => {
      this.bulkSelection.clear();
      if (this._bulkCounterEl) this._bulkCounterEl.textContent = 'Выбрано: 0';

      if (this._catalogSearchTimer) window.clearTimeout(this._catalogSearchTimer);
      this._catalogSearchTimer = window.setTimeout(() => { this._catalogSearchTimer = null; render(); }, 250);
    });
    render();
  }


  renderLibraryView(parent) {
    const palettes = this.plugin.userData.palettes || [];
    const backgrounds = this.plugin.userData.backgrounds || [];
    const blockStyles = this.plugin.userData.blockStyles || [];

    const intro = parent.createDiv({ cls: 'esds-subsection esds-library-section esds-library-intro' });
    intro.createEl('h3', { text: 'Личная коллекция оформления' });
    intro.createEl('p', { cls: 'esds-section-note', text: 'Импортированные элементы сохраняются в библиотеке плагина. Палитры имеют один фиксированный вид; фоны и дополнительные стили можно просматривать отдельно.' });
    const catalog = parent.createDiv({ cls: 'esds-subsection esds-library-section esds-library-catalog' });
    catalog.createEl('h3', { text: `Каталог · ${palettes.length + backgrounds.length + blockStyles.length} элементов` });
    this.renderLibraryCatalog(catalog);

    const copySection = parent.createDiv({ cls: 'esds-subsection esds-library-section esds-library-copy-section' });
    copySection.createEl('h3', { text: 'Быстрое копирование' });
    copySection.createEl('p', { cls: 'esds-section-note', text: 'Скопируй классы отдельно или готовый блок свойств для заметки.' });
    const copyActions = copySection.createDiv({ cls: 'esds-library-copy-actions' });
    const copyClasses = copyActions.createEl('button', { cls: 'esds-button esds-btn-violet', text: '⧉ Копировать CSS-классы', attr: { type: 'button', 'data-esds-action': 'clipboard.copy-css-classes' } });
    copyClasses.addEventListener('click', () => this.copyClassNames());
    const copyProperties = copyActions.createEl('button', { cls: 'esds-button esds-btn-cyan', text: '▤ Копировать свойства', attr: { type: 'button', 'data-esds-action': 'clipboard.copy-properties' } });
    copyProperties.addEventListener('click', () => this.copyProperties());

    const packSection = parent.createDiv({ cls: 'esds-subsection esds-library-section esds-theme-pack-section' });
    packSection.createEl('h3', { text: 'Полные дизайнерские наборы' });
    packSection.createEl('p', { cls: 'esds-section-note', text: 'Один файл переносит палитру и фон вместе с совместимыми настройками оформления блоков.' });
    const packActions = packSection.createDiv({ cls: 'esds-library-actions esds-library-tool-grid' });
    const importPack = packActions.createEl('button', { cls: 'esds-button esds-btn-cyan', text: '⇧ Импорт дизайнерского набора', attr: { type: 'button', 'data-esds-action': 'theme-pack.import' } });
    importPack.addEventListener('click', () => this.pickJson('themePack'));
    const exportPack = packActions.createEl('button', { cls: 'esds-button esds-btn-teal', text: '⇩ Экспорт текущего набора', attr: { type: 'button', 'data-esds-action': 'theme-pack.export' } });
    exportPack.addEventListener('click', () => this.exportThemePack());

    const tools = parent.createDiv({ cls: 'esds-subsection esds-library-section' });
    tools.createEl('h3', { text: 'Импорт, экспорт и создание' });
    const actions = tools.createDiv({ cls: 'esds-library-actions esds-library-tool-grid' });
    const createPalette = actions.createEl('button', { cls: 'esds-button esds-btn-violet', text: '+ Создать палитру', attr: { type: 'button', 'data-esds-action': 'palette.create' } });
    createPalette.addEventListener('click', () => new PaletteBuilderModal(this.app, this).open());
    const createBackground = actions.createEl('button', { cls: 'esds-button esds-btn-lime', text: '+ Создать фон', attr: { type: 'button', 'data-esds-action': 'background.create' } });
    createBackground.addEventListener('click', () => new BackgroundBuilderModal(this.app, this).open());
    const importPalette = actions.createEl('button', { cls: 'esds-button esds-btn-cyan', text: '⇧ Импорт палитр (можно несколько)', attr: { type: 'button', 'data-esds-action': 'palette.import-json' } });
    importPalette.addEventListener('click', () => this.pickJson('palette'));
    const importBackground = actions.createEl('button', { cls: 'esds-button esds-btn-cyan', text: '⇧ Импорт фона', attr: { type: 'button', 'data-esds-action': 'background.import-json' } });
    importBackground.addEventListener('click', () => this.pickJson('background'));
    const importBlocks = actions.createEl('button', { cls: 'esds-button esds-btn-cyan', text: '⇧ Импорт стиля блоков', attr: { type: 'button', 'data-esds-action': 'blockStyle.import-json' } });
    importBlocks.addEventListener('click', () => this.pickJson('blockStyle'));
    const exportPalette = actions.createEl('button', { cls: 'esds-button esds-btn-teal', text: '⇩ Экспорт палитры', attr: { type: 'button', 'data-esds-action': 'palette.export-json' } });
    exportPalette.addEventListener('click', () => this.exportItem('palette'));
    const exportBackground = actions.createEl('button', { cls: 'esds-button esds-btn-teal', text: '⇩ Экспорт фона', attr: { type: 'button', 'data-esds-action': 'background.export-json' } });
    exportBackground.addEventListener('click', () => this.exportItem('background'));
    const exportBlocks = actions.createEl('button', { cls: 'esds-button esds-btn-teal', text: '⇩ Экспорт стиля блоков', attr: { type: 'button', 'data-esds-action': 'blockStyle.export-json' } });
    exportBlocks.addEventListener('click', () => this.exportItem('blockStyle'));
    const importAll = actions.createEl('button', { cls: 'esds-button esds-btn-cyan', text: '⇧ Восстановить библиотеку', attr: { type: 'button', 'data-esds-action': 'library.import-restore' } });
    importAll.addEventListener('click', () => this.pickJson('library'));

    const advanced = parent.createDiv({ cls: 'esds-subsection esds-advanced-tools' });
    const toggle = advanced.createEl('button', { cls: 'esds-advanced-toggle', text: `${this.advancedOpen ? '⌄' : '›'} Дополнительно`, attr: { type: 'button', 'aria-expanded': this.advancedOpen ? 'true' : 'false', 'data-esds-action': 'library.advanced-toggle' } });
    toggle.addEventListener('click', () => { this.advancedOpen = !this.advancedOpen; this._focusAdvancedToggle = true; this.render(); });
    if (this.advancedOpen) {
      const details = advanced.createDiv({ cls: 'esds-advanced-content' });
      details.createEl('p', { cls: 'esds-path-note', text: 'Пользовательская библиотека автоматически хранится в data.json этого плагина — в его стандартной папке Obsidian. Архив обновления не содержит data.json и не заменяет личную коллекцию.' });
    }
  }
  paletteSwatches(palette) {
    const roleKeys = [
      ['en', 'Иностранные слова'], ['ipa', 'Произношение / транскрипция'], ['translation', 'Перевод'],
      ['term', 'Термин'], ['focus', 'Акцент'], ['secondary', 'Второй акцент']
    ];
    return roleKeys.map(([key, label]) => ({
      label,
      color: colorToHex(palette.roles && palette.roles[key])
    }));
  }
  renderPaletteSection(parent) {
    this.bulkPaletteSelection = this.bulkPaletteSelection || new Set();
    this.bulkCategorySelection = this.bulkCategorySelection || new Set();
    this._paletteBulkCountEl = null;
    this._paletteBulkTotal = NaN;
    const frameMode = parent.createDiv({ cls: 'esds-palette-frame-mode esds-palette-frame-mode-info' });
    frameMode.createEl('strong', { text: 'Каждая палитра — законченный дизайн всей заметки.' });
    frameMode.createEl('small', { text: 'Цвета, акценты, фон и оформление блоков согласованы. Категории навигируются по ID.' });
    const toolbar = parent.createDiv({ cls: 'esds-block-toolbar' });
    toolbar.createEl('button', { cls: 'esds-button esds-btn-violet', text: '＋ Создать палитру', attr: { type: 'button', 'data-esds-action': 'palette.create' } })
      .addEventListener('click', () => new PaletteBuilderModal(this.app, this).open());
    toolbar.createEl('button', { cls: 'esds-button esds-btn-cyan', text: '⇧ ZIP-коллекция', attr: { type: 'button', 'data-esds-action': 'palette.import-zip' } })
      .addEventListener('click', () => this.pickPaletteZip(this.paletteCategoryId || null));
    toolbar.createEl('button', { cls: 'esds-button esds-btn-teal', text: '⇩ ZIP экспорт', attr: { type: 'button', 'data-esds-action': 'palette.export-zip' } })
      .addEventListener('click', () => this.exportPaletteCategoryZip(this.paletteCategoryId || null));
    toolbar.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Категории…', attr: { type: 'button', 'data-esds-action': 'palette.category-manager' } })
      .addEventListener('click', () => this.openCategoryManager('palettes'));
    const search = parent.createEl('input', { cls: 'esds-text-input esds-palette-search', attr: { type: 'search', placeholder: 'Поиск по всем палитрам…' } });
    search.value = this.paletteSearchText || '';
    this.addSortSelect(parent, 'palettes'); this.addCategorySortSelect(parent, 'palettes');
    const directory = parent.createDiv({ cls: 'esds-catalog-directory' });
    const results = parent.createDiv({ cls: 'esds-palette-template-list esds-catalog-results' });
    const all = this.sortItems(this.allPalettes(), this.sortModes.palettes);
    const categories = this.getCategories('palettes');
    const byId = new Map(categories.map(category => [category.id, category]));
    const groups = new Map(categories.map(category => [category.id, []]));
    all.forEach(item => {
      const id = this.categoryIdForItem('palettes', item);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(item);
    });
    const directCounts = new Map([...groups].map(([id, items]) => [id, items.length]));
    const totalCounts = new Map(categories.map(category => {
      let total = 0;
      this.categoryDescendantIds('palettes', category.id).forEach(id => total += directCounts.get(id) || 0);
      return [category.id, total];
    }));
    const roots = () => this.sortedCategories('palettes', categories.filter(category => !category.parentId).map(category => category.id), totalCounts);
    const childrenOf = id => this.sortedCategories('palettes', categories.filter(category => category.parentId === id).map(category => category.id), totalCounts);
    const getSelected = () => this.paletteCategoryId && byId.has(this.paletteCategoryId)
      ? this.paletteCategoryId : null;
    const drawFolder = (target, id) => {
      const meta = byId.get(id); if (!meta) return;
      const items = groups.get(id) || [], total = totalCounts.get(id) || items.length;
      const selected = this.bulkCategorySelection.has(id);
      const folder = target.createDiv({ cls: 'esds-catalog-folder' + (selected ? ' is-category-selected' : ''), attr: { role: 'button', tabindex: '0', 'aria-label': 'Открыть категорию ' + meta.name + ', всего палитр ' + total } });
      const checkLabel = folder.createEl('label', { cls: 'esds-category-folder-check', attr: { title: 'Выделить категорию' } });
      const check = checkLabel.createEl('input', { attr: { type: 'checkbox', 'aria-label': 'Выделить категорию ' + meta.name } });
      check.checked = selected; check.addEventListener('click', event => event.stopPropagation());
      checkLabel.addEventListener('click', event => event.stopPropagation());
      check.addEventListener('change', event => {
        event.stopPropagation();
        if (check.checked) this.bulkCategorySelection.add(id); else this.bulkCategorySelection.delete(id);
        renderDirectory('');
      });
      const visual = folder.createDiv({ cls: 'esds-catalog-folder-visual' });
      const sample = items[0];
      const swatches = sample?.roles ? [sample.roles.heading, sample.roles.term, sample.roles.focus, sample.roles.translation] : ['var(--interactive-accent)', 'var(--color-purple)', 'var(--color-green)', 'var(--color-orange)'];
      swatches.forEach(color => { const swatch = visual.createSpan({ cls: 'esds-catalog-folder-swatch' }); if (color) { if (typeof color === 'string' && color.startsWith('var(')) swatch.style.background = color; else swatch.style.backgroundColor = colorToHex(color); } });
      const info = folder.createDiv({ cls: 'esds-catalog-folder-info' });
      info.createEl('strong', { text: meta.name });
      info.createEl('small', { text: meta.description || 'Палитры с единым визуальным характером.' });
      const footer = folder.createDiv({ cls: 'esds-catalog-folder-footer' });
      footer.createSpan({ text: total + ' палитр · прямо: ' + items.length });
      footer.createSpan({ text: 'Открыть ›' });
      const menu = folder.createEl('button', { cls: 'esds-icon-btn esds-catalog-folder-menu', text: '⋯', attr: { type: 'button', title: 'Управление категорией', 'aria-label': 'Управление категорией ' + meta.name, 'data-esds-action': 'category.menu.open' } });
      menu.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); this.openPaletteCategoryMenu(id, menu); });
      const open = () => { this.paletteCategoryId = id; this.paletteCategory = meta.name; renderDirectory(''); };
      folder.addEventListener('click', event => { if (!event.target.closest('button,input,label')) open(); });
      folder.addEventListener('keydown', event => { if (event.target === folder && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); open(); } });
    };
    const renderDirectory = query => {
      directory.empty(); results.empty();
      const selectedId = getSelected(), selectedMeta = selectedId ? byId.get(selectedId) : null;
      const hasQuery = !!query;
      if (!hasQuery && !selectedId) {
        const heading = directory.createDiv({ cls: 'esds-catalog-directory-heading' });
        heading.createEl('strong', { text: 'Категории палитр' });
        heading.createEl('small', { text: all.length + ' палитр · ' + categories.length + ' категорий' });
        const selection = directory.createDiv({ cls: 'esds-category-select-toolbar' });
        selection.createSpan({ cls: 'esds-category-select-count', text: 'Выбрано категорий: ' + this.bulkCategorySelection.size + ' из ' + categories.length });
        const selectAll = selection.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Выделить всё', attr: { type: 'button', 'data-esds-action': 'category.bulk.select-all-visual' } });
        selectAll.addEventListener('click', () => { categories.forEach(category => this.bulkCategorySelection.add(category.id)); renderDirectory(''); });
        const clear = selection.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Снять выделение', attr: { type: 'button', 'data-esds-action': 'category.bulk.clear-visual' } });
        clear.addEventListener('click', () => { this.bulkCategorySelection.clear(); renderDirectory(''); });
        const move = selection.createEl('button', { cls: 'esds-button esds-btn-cyan', text: 'Переместить палитры из категорий', attr: { type: 'button', title: 'Перемещает только прямые палитры выбранных категорий (без вложенных подкатегорий)', 'data-esds-action': 'palette.bulk.move-from-categories' } });
        move.disabled = this.bulkCategorySelection.size === 0;
        move.addEventListener('click', async () => {
          const selectedIds = [...this.bulkCategorySelection].filter(id => byId.has(id));
          if (!selectedIds.length) { new Notice('Сначала выделите категории.'); return; }
          // Direct membership only: item.categoryId must match a selected category ID.
          // Selecting both parent and child does not double-count items (each item has one categoryId).
          const sourceIds = new Set(selectedIds);
          const sourceItems = (this.plugin.userData.palettes || []).filter(item => sourceIds.has(this.categoryIdForItem('palettes', item)));
          if (!sourceItems.length) { new Notice('В выбранных категориях нет прямых пользовательских палитр (подкатегории не включаются автоматически).'); return; }
          const choice = await this.chooseCategory('palettes', { title: 'Перемещение палитр', description: 'Будет перемещено ' + sourceItems.length + ' прямых палитр выбранных категорий (без элементов вложенных подкатегорий, если те не выбраны отдельно). Выберите категорию назначения.' });
          if (!choice) return;
          const ok = await this.plugin.mutateLibrary('Массовое перемещение палитр', data => {
            const ids = new Set(sourceItems.map(item => item.id));
            const dest = data.categories.palettes.find(category => category.id === choice.categoryId);
            if (!dest) throw new Error('Категория назначения больше не существует.');
            (data.palettes || []).forEach(item => {
              if (!ids.has(item.id)) return;
              item.categoryId = dest.id; item.category = dest.name; item.updatedAt = new Date().toISOString();
            });
          }, { render: false });
          if (ok) { this.bulkCategorySelection.clear(); this.plugin.refreshGeneratedStyles(); renderDirectory(''); new Notice('Перемещено палитр: ' + sourceItems.length); }
        });
        const folderGrid = directory.createDiv({ cls: 'esds-catalog-folder-grid' });
        roots().forEach(id => drawFolder(folderGrid, id));
        return;
      }
      const matching = all.filter(item => {
        const id = this.categoryIdForItem('palettes', item);
        const categoryName = byId.get(id)?.name || '';
        const haystack = esdsItemSearchHaystack(item, categoryName);
        return (!selectedId || !!query || id === selectedId) && (!query || haystack.includes(query));
      });
      if (selectedMeta && !query) {
        const parentMeta = selectedMeta.parentId ? byId.get(selectedMeta.parentId) : null;
        const header = directory.createDiv({ cls: 'esds-catalog-directory-heading' });
        const back = header.createEl('button', { cls: 'esds-button esds-btn-quiet', text: parentMeta ? '‹ ' + parentMeta.name : '‹ Все категории', attr: { type: 'button', 'data-esds-action': 'catalog.back' } });
        back.addEventListener('click', () => { this.paletteCategoryId = parentMeta?.id || null; this.paletteCategory = parentMeta?.name || null; renderDirectory(''); });
        header.createEl('strong', { text: selectedMeta.name });
        const children = childrenOf(selectedMeta.id);
        if (children.length) {
          const childHeading = directory.createDiv({ cls: 'esds-catalog-directory-heading' });
          childHeading.createEl('strong', { text: 'Подкатегории' });
          childHeading.createEl('small', { text: String(children.length) });
          const subGrid = directory.createDiv({ cls: 'esds-catalog-folder-grid' });
          children.forEach(id => drawFolder(subGrid, id));
        }
      }
      const resultHeader = results.createDiv({ cls: 'esds-catalog-results-heading' });
      // When a category is selected, its name is already shown in the directory header above;
      // repeating it here produced the duplicated category title (defect: duplicate heading).
      if (query) resultHeader.createEl('strong', { text: 'Результаты поиска по всем категориям' });
      resultHeader.createEl('small', { text: matching.length + ' палитр' });
      if (this.bulkMode) {
        const userItems = matching.filter(item => (this.plugin.userData.palettes || []).some(entry => entry.id === item.id));
        const bulkBar = directory.createDiv({ cls: 'esds-bulk-bar esds-palette-bulk-bar' });
        const selected = userItems.filter(item => this.bulkPaletteSelection.has('palette:' + item.id));
        this._paletteBulkCountEl = bulkBar.createSpan({ cls: 'esds-bulk-count', text: 'Выбрано: ' + selected.length + ' из ' + userItems.length + ' пользовательских палитр' });
        this._paletteBulkTotal = userItems.length;
        const selectAll = bulkBar.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Выбрать всё', attr: { type: 'button', 'data-esds-action': 'palette.bulk.select-all' } });
        selectAll.addEventListener('click', () => { userItems.forEach(item => this.bulkPaletteSelection.add('palette:' + item.id)); renderDirectory(query); });
        const clear = bulkBar.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Снять выбор', attr: { type: 'button', 'data-esds-action': 'palette.bulk.clear' } });
        clear.addEventListener('click', () => { userItems.forEach(item => this.bulkPaletteSelection.delete('palette:' + item.id)); renderDirectory(query); });
        const move = bulkBar.createEl('button', { cls: 'esds-button esds-btn-cyan', text: 'Переместить', attr: { type: 'button', 'data-esds-action': 'palette.bulk.move' } });
        move.addEventListener('click', () => esdsRunBusy(move, { busyText: 'Перемещаем…' }, async () => {
          const ids = userItems.filter(item => this.bulkPaletteSelection.has('palette:' + item.id)).map(item => item.id);
          if (!ids.length) { new Notice('Выберите пользовательские палитры.'); return false; }
          const choice = await this.chooseCategory('palettes', { title: 'Перемещение палитр', description: 'Выберите категорию назначения.' });
          if (!choice) return false;
          const ok = await this.plugin.mutateLibrary('Перемещение палитр', data => {
            const destination = data.categories.palettes.find(category => category.id === choice.categoryId);
            if (!destination) throw new Error('Категория назначения не найдена.');
            (data.palettes || []).forEach(item => { if (ids.includes(item.id)) { item.categoryId = destination.id; item.category = destination.name; item.updatedAt = new Date().toISOString(); } });
          }, { render: false });
          if (ok) { this.bulkPaletteSelection.clear(); this.plugin.refreshGeneratedStyles(); renderDirectory(query); new Notice('Перемещено палитр: ' + ids.length); }
          return !!ok;
        }));
        const remove = bulkBar.createEl('button', { cls: 'esds-button esds-btn-outline-coral', text: 'Удалить выбранное', attr: { type: 'button', 'data-esds-action': 'palette.bulk.delete' } });
        remove.addEventListener('click', async () => {
          if (remove.disabled || remove.dataset.esdsBusy === '1') return;
          const ids = userItems.filter(item => this.bulkPaletteSelection.has('palette:' + item.id)).map(item => item.id);
          if (!ids.length || !confirm('Удалить выбранные пользовательские палитры (' + ids.length + ')?')) return;
          await esdsRunBusy(remove, { busyText: 'Удаляем…', successText: '✓ Удалено' }, async () => {
            const ok = await this.plugin.mutateLibrary('Удаление палитр', data => {
              const removed = new Set(ids);
              data.palettes = (data.palettes || []).filter(item => !removed.has(item.id));
              data.favoriteItems = (data.favoriteItems || []).filter(entry => !(entry.kind === 'palette' && removed.has(entry.id)));
              data.favorites = (data.favorites || []).filter(entry => !removed.has(entry.id));
              data.recent = (data.recent || []).filter(entry => !removed.has(entry.id));
            }, { render: false });
            if (!ok) return false;
            if (ids.includes(this.selectedPalette?.id)) this.selectPalette(PALETTES[0], false);
            this.bulkPaletteSelection.clear(); this.plugin.refreshGeneratedStyles(); renderDirectory(query);
            new Notice('Удалено палитр: ' + ids.length);
            return true;
          });
        });
      }
      if (!matching.length) {
        const empty = results.createDiv({ cls: 'esds-empty-panel' });
        empty.createEl('strong', { text: query ? 'Ничего не найдено' : 'В этой категории пока нет палитр' });
        empty.createEl('p', { text: query ? 'Попробуйте изменить поисковый запрос.' : 'Создайте палитру или импортируйте ZIP-коллекцию.' });
        empty.createEl('button', { cls: 'esds-button esds-btn-violet', text: '＋ Создать палитру', attr: { type: 'button', 'data-esds-action': 'palette.create' } })
          .addEventListener('click', () => new PaletteBuilderModal(this.app, this).open());
        return;
      }
      const cardGrid = results.createDiv({ cls: 'esds-template-card-list esds-catalog-palette-grid' });
      let rendered = 0;
      const appendBatch = () => {
        const batch = matching.slice(rendered, rendered + this.catalogPageSize);
        batch.forEach(item => this.renderPaletteCard(cardGrid, item, matching));
        rendered += batch.length;
        const old = results.querySelector('.esds-catalog-more'); if (old) old.remove();
        if (rendered < matching.length) {
          const more = results.createEl('button', { cls: 'esds-button esds-btn-quiet esds-catalog-more', text: 'Показать ещё · ' + (matching.length - rendered), attr: { type: 'button', 'data-esds-action': 'catalog.show-more' } });
          more.addEventListener('click', appendBatch);
        }
      };
      appendBatch();
    };
    search.addEventListener('input', () => {
      // Store the raw text synchronously so an unrelated re-render (sort change, CRUD)
      // restores exactly what the user typed instead of the last debounced value.
      this.paletteSearchText = search.value;
      if (this._catalogSearchTimer) window.clearTimeout(this._catalogSearchTimer);
      this._catalogSearchTimer = window.setTimeout(() => {
        this._catalogSearchTimer = null; this.bulkPaletteSelection.clear();
        renderDirectory(esdsNormalizeSearchQuery(search.value));
      }, 200);
    });
    renderDirectory(esdsNormalizeSearchQuery(search.value));
  }


  renderBackgroundSection(parent) {
    const toolbar = parent.createDiv({ cls: 'esds-block-toolbar' });
    toolbar.createEl('button', { cls: 'esds-button esds-btn-lime', text: '＋ Создать фон', attr: { type: 'button', 'data-esds-action': 'background.create' } })
      .addEventListener('click', () => new BackgroundBuilderModal(this.app, this).open());
    toolbar.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Категории…', attr: { type: 'button', 'data-esds-action': 'background.category-manager' } })
      .addEventListener('click', () => this.openCategoryManager('backgrounds'));
    const bulkToggle = toolbar.createEl('button', { cls: 'esds-button esds-btn-quiet', text: this.bulkBackgroundMode ? '✕ Выйти из выделения' : '☑ Выделение фонов', attr: { type: 'button', 'data-esds-action': 'background.bulk.toggle' } });
    bulkToggle.addEventListener('click', () => { this.bulkBackgroundMode = !this.bulkBackgroundMode; this.bulkBackgroundSelection.clear(); this.render(); });
    const search = parent.createEl('input', { cls: 'esds-text-input esds-bg-search', attr: { type: 'search', placeholder: 'Поиск по всем фонам…' } });
    search.value = this.searchText || '';
    this.addSortSelect(parent, 'backgrounds'); this.addCategorySortSelect(parent, 'backgrounds');
    const directory = parent.createDiv({ cls: 'esds-catalog-directory' });
    const results = parent.createDiv({ cls: 'esds-background-grid esds-background-template-grid esds-catalog-results' });
    const all = this.sortItems(this.allBackgrounds(), this.sortModes.backgrounds);
    const categories = this.getCategories('backgrounds');
    const byId = new Map(categories.map(category => [category.id, category]));
    const groups = new Map(categories.map(category => [category.id, []]));
    const groupOf = bg => this.categoryIdForItem('backgrounds', bg);
    all.forEach(bg => { const id = groupOf(bg); if (!groups.has(id)) groups.set(id, []); groups.get(id).push(bg); });
    const directCounts = new Map([...groups].map(([id, items]) => [id, items.length]));
    const totals = new Map(categories.map(category => {
      let total = 0;
      this.categoryDescendantIds('backgrounds', category.id).forEach(id => total += directCounts.get(id) || 0);
      return [category.id, total];
    }));
    const roots = () => this.sortedCategories('backgrounds', categories.filter(category => !category.parentId).map(category => category.id), totals);
    const childrenOf = id => this.sortedCategories('backgrounds', categories.filter(category => category.parentId === id).map(category => category.id), totals);
    const selectedId = () => this.backgroundCategoryId && byId.has(this.backgroundCategoryId)
      ? this.backgroundCategoryId : null;
    const drawFolder = (target, id) => {
      const category = byId.get(id); if (!category) return;
      const items = groups.get(id) || [], total = totals.get(id) || items.length;
      const folder = target.createDiv({ cls: 'esds-catalog-folder', attr: { role: 'button', tabindex: '0', 'aria-label': 'Открыть категорию ' + category.name + ', всего фонов ' + total } });
      const visual = folder.createDiv({ cls: 'esds-catalog-folder-visual esds-catalog-folder-visual-background' });
      ['var(--background-secondary)', 'var(--background-primary-alt)', 'var(--interactive-accent)', 'var(--background-modifier-border)'].forEach(color => {
        const swatch = visual.createSpan({ cls: 'esds-catalog-folder-swatch' }); swatch.style.background = color;
      });
      const info = folder.createDiv({ cls: 'esds-catalog-folder-info' });
      info.createEl('strong', { text: category.name });
      info.createEl('small', { text: category.description || 'Варианты фонового оформления заметок.' });
      const footer = folder.createDiv({ cls: 'esds-catalog-folder-footer' });
      footer.createSpan({ text: total + ' фонов · прямо: ' + items.length }); footer.createSpan({ text: 'Открыть ›' });
      const menu = folder.createEl('button', { cls: 'esds-icon-btn esds-catalog-folder-menu', text: '⋯', attr: { type: 'button', title: 'Управление категорией', 'aria-label': 'Управление категорией ' + category.name, 'data-esds-action': 'category.menu.open' } });
      menu.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); this.openCategoryMenu('backgrounds', id, menu); });
      const open = () => { this.backgroundCategoryId = id; this.backgroundCategory = category.name; render(); };
      folder.addEventListener('click', event => { if (!event.target.closest('button')) open(); });
      folder.addEventListener('keydown', event => { if (event.target === folder && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); open(); } });
    };
    const render = () => {
      directory.empty(); results.empty();
      const query = esdsNormalizeSearchQuery(search.value);
      this.searchText = search.value;
      const currentId = selectedId();
      const current = currentId ? byId.get(currentId) : null;
      if (!query && !currentId) {
        const heading = directory.createDiv({ cls: 'esds-catalog-directory-heading' });
        heading.createEl('strong', { text: 'Категории фонов' });
        heading.createEl('small', { text: all.length + ' фонов · ' + categories.length + ' категорий' });
        const grid = directory.createDiv({ cls: 'esds-catalog-folder-grid' });
        roots().forEach(id => drawFolder(grid, id));
        return;
      }
      if (current && !query) {
        const heading = directory.createDiv({ cls: 'esds-catalog-directory-heading' });
        const parentCategory = current.parentId ? byId.get(current.parentId) : null;
        const back = heading.createEl('button', { cls: 'esds-button esds-btn-quiet', text: parentCategory ? '‹ ' + parentCategory.name : '‹ Все категории', attr: { type: 'button', 'data-esds-action': 'catalog.back' } });
        back.addEventListener('click', () => { this.backgroundCategoryId = parentCategory?.id || null; this.backgroundCategory = parentCategory?.name || null; render(); });
        heading.createEl('strong', { text: current.name });
        const childIds = childrenOf(current.id);
        if (childIds.length) {
          const childHeading = directory.createDiv({ cls: 'esds-catalog-directory-heading' });
          childHeading.createEl('strong', { text: 'Подкатегории' });
          childHeading.createEl('small', { text: String(childIds.length) });
          const subGrid = directory.createDiv({ cls: 'esds-catalog-folder-grid' });
          childIds.forEach(id => drawFolder(subGrid, id));
        }
      }
      const filtered = all.filter(bg => {
        const id = groupOf(bg);
        const categoryName = byId.get(id)?.name || '';
        const haystack = esdsItemSearchHaystack(bg, categoryName);
        return (!currentId || !!query || id === currentId) && (!query || haystack.includes(query));
      });
      const customFiltered = filtered.filter(bg => (this.plugin.userData.backgrounds || []).some(entry => entry.id === bg.id));
      const heading = results.createDiv({ cls: 'esds-catalog-results-heading' });
      // Category name is already shown in the directory header when a category is open;
      // do not repeat it here (duplicate heading defect, same as palette section).
      if (query) heading.createEl('strong', { text: 'Результаты поиска по всем фонам' });
      heading.createEl('small', { text: filtered.length + ' фонов' });
      if (this.bulkBackgroundMode) {
        const bulkBar = directory.createDiv({ cls: 'esds-bulk-bar esds-background-bulk-bar' });
        const chosen = customFiltered.filter(bg => this.bulkBackgroundSelection.has('background:' + bg.id));
        bulkBar.createSpan({ cls: 'esds-bulk-count', text: 'Режим выделения включён · Выбрано: ' + chosen.length + ' из ' + customFiltered.length + ' пользовательских фонов' });
        // Scope of "select all" must be explicit: search results, open category,
        // or the whole custom list (TZ 6.2) — never an ambiguous "delete all".
        const selectAllLabel = query
          ? 'Выбрать все результаты поиска (' + customFiltered.length + ')'
          : currentId
            ? 'Выбрать все фоны категории (' + customFiltered.length + ')'
            : 'Выбрать все пользовательские фоны (' + customFiltered.length + ')';
        const selectAll = bulkBar.createEl('button', { cls: 'esds-button esds-btn-quiet', text: selectAllLabel, attr: { type: 'button', 'data-esds-action': 'background.bulk.select-all' } });
        selectAll.addEventListener('click', () => { customFiltered.forEach(bg => this.bulkBackgroundSelection.add('background:' + bg.id)); render(); });
        const clear = bulkBar.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Снять выбор', attr: { type: 'button', 'data-esds-action': 'background.bulk.clear' } });
        clear.addEventListener('click', () => { customFiltered.forEach(bg => this.bulkBackgroundSelection.delete('background:' + bg.id)); render(); });
        const move = bulkBar.createEl('button', { cls: 'esds-button esds-btn-cyan', text: 'Переместить', attr: { type: 'button', 'data-esds-action': 'background.bulk.move' } });
        move.addEventListener('click', () => esdsRunBusy(move, { busyText: 'Перемещаем…' }, async () => {
          const ids = customFiltered.filter(bg => this.bulkBackgroundSelection.has('background:' + bg.id)).map(bg => bg.id);
          if (!ids.length) { new Notice('Выберите пользовательские фоны.'); return false; }
          const choice = await this.chooseCategory('backgrounds', { title: 'Перемещение фонов', description: 'Выберите категорию назначения.' });
          if (!choice) return false;
          const ok = await this.plugin.mutateLibrary('Перемещение фонов', data => {
            const destination = data.categories.backgrounds.find(category => category.id === choice.categoryId);
            if (!destination) throw new Error('Категория назначения не найдена.');
            (data.backgrounds || []).forEach(bg => { if (ids.includes(bg.id)) { bg.categoryId = destination.id; bg.group = destination.name; bg.category = destination.name; bg.updatedAt = new Date().toISOString(); } });
          }, { render: false });
          if (ok) { this.bulkBackgroundSelection.clear(); this.plugin.refreshGeneratedStyles(); render(); new Notice('Перемещено фонов: ' + ids.length); }
          return !!ok;
        }));
        const remove = bulkBar.createEl('button', { cls: 'esds-button esds-btn-outline-coral', text: 'Удалить выбранное', attr: { type: 'button', 'data-esds-action': 'background.bulk.delete' } });
        remove.addEventListener('click', async () => {
          if (remove.disabled || remove.dataset.esdsBusy === '1') return;
          const ids = customFiltered.filter(bg => this.bulkBackgroundSelection.has('background:' + bg.id)).map(bg => bg.id);
          if (!ids.length || !confirm('Удалить выбранные фоны (' + ids.length + ')?')) return;
          await esdsRunBusy(remove, { busyText: 'Удаляем…', successText: '✓ Удалено' }, async () => {
            const ok = await this.plugin.mutateLibrary('Удаление фонов', data => {
              const removed = new Set(ids);
              // TZ 4.1 (BG-001): palettes must not keep dangling defaultBackground links.
              LibraryModel.repairPaletteBackgroundLinks(data, { builtinBackgroundIds: BUILTIN_BACKGROUND_IDS, excludeIds: removed });
              data.backgrounds = (data.backgrounds || []).filter(bg => !removed.has(bg.id));
              data.favoriteItems = (data.favoriteItems || []).filter(ref => !(ref.kind === 'background' && removed.has(ref.id)));
              data.favorites = (data.favorites || []).filter(ref => !removed.has(ref.id));
              data.recent = (data.recent || []).filter(ref => !removed.has(ref.id));
            }, { render: false });
            if (!ok) return false;
            if (ids.includes(this.selectedBackground?.id)) this.selectBackground(BACKGROUNDS[0], false);
            this.bulkBackgroundSelection.clear(); this.plugin.refreshGeneratedStyles(); render();
            new Notice('Удалено фонов: ' + ids.length);
            return true;
          });
        });
      }
      if (!filtered.length) {
        const empty = results.createDiv({ cls: 'esds-empty-panel' });
        empty.createEl('strong', { text: query ? 'Ничего не найдено' : 'В этой категории пока нет фонов' });
        empty.createEl('p', { text: query ? 'Попробуйте изменить запрос.' : 'Создайте фон или импортируйте фон JSON.' });
        empty.createEl('button', { cls: 'esds-button esds-btn-lime', text: '＋ Создать фон', attr: { type: 'button', 'data-esds-action': 'background.create' } })
          .addEventListener('click', () => new BackgroundBuilderModal(this.app, this).open());
        return;
      }
      let rendered = 0;
      const appendBatch = () => {
        const batch = filtered.slice(rendered, rendered + this.catalogPageSize);
        batch.forEach(bg => {
          const isSelected = this.selectedBackground && this.selectedBackground.id === bg.id;
          const card = results.createDiv({ cls: 'esds-bg-card esds-background-template-card' + (isSelected ? ' is-selected' : ''), attr: { role: 'button', tabindex: '0', 'aria-pressed': isSelected ? 'true' : 'false', 'aria-label': (bg.label || bg.name) + (isSelected ? ', выбран' : '') } });
          const thumb = card.createDiv({ cls: 'esds-bg-thumb esds-preview esds-background-live-preview ' + this.selectedPalette.id + ' esds-palette-' + this.selectedPalette.id + ' ' + bg.id + ' esds-frames-from-palette' });
          this.setPreviewTheme(thumb, this.selectedPalette, bg, this.selectedBlocks);
          this.renderBackgroundSampleNote(thumb);
          const info = card.createDiv({ cls: 'esds-bg-template-info' });
          if (this.bulkBackgroundMode && customFiltered.some(entry => entry.id === bg.id)) {
            const label = info.createEl('label', { cls: 'esds-bulk-check-wrap', attr: { 'aria-label': 'Выбрать фон ' + (bg.label || bg.name) } });
            const box = label.createEl('input', { attr: { type: 'checkbox' } });
            box.checked = this.bulkBackgroundSelection.has('background:' + bg.id);
            box.addEventListener('change', () => { if (box.checked) this.bulkBackgroundSelection.add('background:' + bg.id); else this.bulkBackgroundSelection.delete('background:' + bg.id); render(); });
            box.addEventListener('click', event => event.stopPropagation());
            label.addEventListener('click', event => event.stopPropagation());
          }
          info.createEl('span', { text: bg.label || bg.name });
          const assigned = byId.get(groupOf(bg));
          if (assigned) info.createEl('small', { text: assigned.name });
          if (isSelected) info.createSpan({ cls: 'esds-card-check esds-bg-check', text: '✓', attr: { 'aria-label': 'Выбранный фон' } });
          const favorite = info.createEl('button', { cls: 'esds-icon-btn esds-item-favorite-button', text: this.isItemFavorite('background', bg.id) ? '★' : '☆', attr: { type: 'button', title: this.isItemFavorite('background', bg.id) ? 'Убрать из избранных элементов' : 'В избранные элементы', 'aria-label': this.isItemFavorite('background', bg.id) ? 'Убрать из избранных элементов' : 'В избранные элементы', 'data-esds-action': 'item.favorite' } });
          favorite.addEventListener('click', event => { event.stopPropagation(); this.toggleItemFavorite('background', bg); });
          if ((this.plugin.userData.backgrounds || []).some(item => item.id === bg.id)) {
            const menu = info.createEl('button', { cls: 'esds-icon-btn esds-more-btn esds-background-manage-menu', text: '⋯', attr: { type: 'button', title: 'Действия с фоном', 'aria-label': 'Меню действий фона', 'data-esds-action': 'item.menu.open' } });
            menu.addEventListener('click', event => { event.stopPropagation(); this.openBackgroundMenu(bg, menu); });
          }
          const preview = () => this.openLibraryItemPreview('background', bg, filtered);
          card.addEventListener('click', event => { if (!event.target.closest('button,input,label')) preview(); });
          card.addEventListener('keydown', event => { if (event.target === card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); preview(); } });
        });
        rendered += batch.length;
        const old = results.querySelector('.esds-catalog-more'); if (old) old.remove();
        if (rendered < filtered.length) {
          const more = results.createEl('button', { cls: 'esds-button esds-btn-quiet esds-catalog-more', text: 'Показать ещё · ' + (filtered.length - rendered), attr: { type: 'button', 'data-esds-action': 'catalog.show-more' } });
          more.addEventListener('click', appendBatch);
        }
      };
      appendBatch();
    };
    search.addEventListener('input', () => {
      this.searchText = search.value;
      if (this._catalogSearchTimer) window.clearTimeout(this._catalogSearchTimer);
      this._catalogSearchTimer = window.setTimeout(() => {
        this._catalogSearchTimer = null;
        this.bulkBackgroundSelection = this.bulkBackgroundSelection || new Set();
        this.bulkBackgroundSelection.clear();
        render();
      }, 250);
    });
    render();
  }


  renderBlocksSection(parent) {
    parent.createEl('p', { cls: 'esds-section-note', text: 'Выбери готовый шаблон оформления блоков. Для точной настройки рамок, толщины, прозрачности и цветов открой настройки текущей заметки.' });

    const toolbar = parent.createDiv({ cls: 'esds-block-toolbar esds-note-style-toolbar' });
    const noteStyleBtn = toolbar.createEl('button', { cls: 'esds-button esds-btn-quiet esds-note-style-launch', text: 'Настройки для этой заметки', attr: { type: 'button', 'data-esds-action': 'note-style.open' } });
    noteStyleBtn.addEventListener('click', () => {
      const file = this.app.workspace.getActiveFile();
      if (!file) { new Notice('Сначала открой заметку, для которой нужно настроить оформление.'); return; }
      new NoteBlockStyleModal(this.app, this.plugin, this, file).open();
    });

    const search = parent.createEl('input', { cls: 'esds-text-input esds-block-style-search', attr: { type: 'search', placeholder: 'Поиск шаблона блоков…' } });
    search.value = this.blockSearchText || '';
    this.addSortSelect(parent, 'blockStyles');

    const allStyles = this.sortItems(this.allBlockStyles(), this.sortModes.blockStyles);
    const categories = this.getCategories('blockStyles');
    const list = parent.createDiv({ cls: 'esds-block-template-list' });
    const byCategory = new Map();
    allStyles.forEach(style => {
      const catId = this.categoryIdForItem('blockStyles', style);
      if (!byCategory.has(catId)) byCategory.set(catId, []);
      byCategory.get(catId).push(style);
    });
    const orderedIds = [];
    categories.forEach(category => { if (byCategory.has(category.id)) orderedIds.push(category.id); });
    byCategory.forEach((_, id) => { if (id && !orderedIds.includes(id)) orderedIds.push(id); });
    if (byCategory.has('')) orderedIds.push('');

    orderedIds.forEach(catId => {
      const styles = byCategory.get(catId) || [];
      const categoryMeta = catId ? categories.find(category => category.id === catId) : null;
      const group = list.createDiv({ cls: 'esds-block-template-group' });
      const categoryHeading = group.createDiv({ cls: 'esds-block-style-divider' });
      categoryHeading.createSpan({ cls: 'esds-block-style-name', text: categoryMeta ? categoryMeta.name : 'Без категории' });
      if (categoryMeta) {
        const categoryMenu = categoryHeading.createEl('button', { cls: 'esds-icon-btn esds-catalog-folder-menu esds-block-category-menu', text: '⋯', attr: { type: 'button', title: 'Управление категорией', 'aria-label': 'Управление категорией стилей блоков', 'data-esds-action': 'category.menu.open' } });
        categoryMenu.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); this.openCategoryMenu('blockStyles', categoryMeta.id, categoryMenu); });
      }
      styles.forEach(block => {
        const itemGroup = group.createDiv({ cls: 'esds-block-style-item' });
        const itemHeading = itemGroup.createDiv({ cls: 'esds-block-style-divider' });
        itemHeading.createSpan({ cls: 'esds-block-style-name', text: block.name });
        const favorite = itemHeading.createEl('button', { cls: 'esds-icon-btn esds-item-favorite-button', text: this.isItemFavorite('blockStyle', block.id) ? '★' : '☆', attr: { type: 'button', title: this.isItemFavorite('blockStyle', block.id) ? 'Убрать из избранного' : 'В избранное', 'aria-label': this.isItemFavorite('blockStyle', block.id) ? 'Убрать из избранного' : 'В избранное', 'data-esds-action': 'item.favorite' } });
        favorite.addEventListener('click', event => { event.stopPropagation(); this.toggleItemFavorite('blockStyle', block); });
        const isSelected = this.selectedBlocks && this.selectedBlocks.id === block.id;
        const card = itemGroup.createDiv({
          cls: `esds-block-template-card${isSelected ? ' is-selected' : ''}`,
          attr: { role: 'button', tabindex: '0', 'aria-pressed': isSelected ? 'true' : 'false', 'aria-label': `Выбрать шаблон «${block.name}»` }
        });
        if (isSelected) card.createSpan({ cls: 'esds-card-selected-badge', text: '✓' });
        const preview = card.createDiv({
          cls: `esds-block-style-preview esds-preview esds-inline-theme ${this.selectedPalette.id} esds-palette-${this.selectedPalette.id} ${this.selectedBackground.id} esds-blocks-${block.id}`
        });
        this.setPreviewTheme(preview, this.selectedPalette, this.selectedBackground, block);
        this.renderBlockGallery(preview, block.previewCallouts || ['rule', 'example', 'important', 'tip', 'practice', 'success']);
        const activate = () => this.activateBlockStyle(block, true);
        card.addEventListener('click', activate);
        card.addEventListener('keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); }
        });
      });
    });

    const filterCards = () => {
      const query = (search.value || '').trim().toLowerCase();
      this.blockSearchText = search.value;
      let visible = 0;
      list.querySelectorAll('.esds-block-template-card').forEach(card => {
        const show = !query || card.textContent.toLowerCase().includes(query);
        card.style.display = show ? '' : 'none';
        if (show) visible++;
      });
      list.querySelectorAll('.esds-block-style-item').forEach(item => {
        const card = item.querySelector('.esds-block-template-card');
        item.style.display = card && card.style.display !== 'none' ? '' : 'none';
      });
      list.querySelectorAll('.esds-block-template-group').forEach(group => {
        const items = Array.from(group.querySelectorAll(':scope > .esds-block-style-item'));
        group.style.display = items.some(item => item.style.display !== 'none') ? '' : 'none';
      });
      let empty = list.querySelector('.esds-search-empty');
      if (!visible && query) {
        if (!empty) empty = list.createEl('p', { cls: 'esds-empty esds-search-empty', text: 'Шаблоны не найдены.' });
      } else if (empty) empty.remove();
    };
    search.addEventListener('input', filterCards);
    if (search.value) filterCards();
  }

  // Reorder a user palette among siblings of its own category ("↑ Поднять выше / ↓ Опустить ниже").
  // Previously missing: both menu actions threw TypeError. Mirrors reorderBlockStyle semantics.
  async reorderUserPalette(item, direction) {
    const list = this.plugin.userData.palettes || [];
    const palette = list.find(entry => entry.id === item.id);
    if (!palette) { new Notice('Палитра уже отсутствует в библиотеке.'); return; }
    const categoryId = this.categoryIdForItem('palettes', palette);
    const sameCategory = list.filter(entry => this.categoryIdForItem('palettes', entry) === categoryId)
      .sort((a, b) => (Number.isFinite(Number(a.order)) ? Number(a.order) : 0) - (Number.isFinite(Number(b.order)) ? Number(b.order) : 0));
    const index = sameCategory.findIndex(entry => entry.id === palette.id);
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= sameCategory.length) return;
    const otherId = sameCategory[targetIndex].id;
    const saved = await this.plugin.mutateLibrary('Изменение порядка палитр', data => {
      const entries = data.palettes || [];
      const current = entries.find(entry => entry.id === palette.id);
      const other = entries.find(entry => entry.id === otherId);
      if (!current || !other || this.categoryIdForItem('palettes', current) !== categoryId ||
          this.categoryIdForItem('palettes', other) !== categoryId) throw new Error('Категория палитры изменилась.');
      const temporary = current.order;
      current.order = other.order;
      other.order = temporary;
      const now = new Date().toISOString();
      current.updatedAt = now; other.updatedAt = now;
    }, { render: false });
    if (saved) this.render();
  }

  async reorderBlockStyle(id, direction) {
    const list = this.plugin.userData.blockStyles || [];
    const style = list.find(item => item.id === id);
    if (!style) return;
    const categoryId = this.categoryIdForItem('blockStyles', style);
    const sameCategory = list.filter(item => this.categoryIdForItem('blockStyles', item) === categoryId)
      .sort((a, b) => (a.order || 0) - (b.order || 0));
    const index = sameCategory.findIndex(item => item.id === id);
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= sameCategory.length) return;
    const otherId = sameCategory[targetIndex].id;
    const saved = await this.plugin.mutateLibrary('Изменение порядка стилей блоков', data => {
      const entries = data.blockStyles || [];
      const current = entries.find(item => item.id === id);
      const other = entries.find(item => item.id === otherId);
      if (!current || !other || this.categoryIdForItem('blockStyles', current) !== categoryId ||
          this.categoryIdForItem('blockStyles', other) !== categoryId) throw new Error('Категория стиля изменилась.');
      const temporary = current.order;
      current.order = other.order;
      other.order = temporary;
    }, { render: false });
    if (saved) this.render();
  }

  openBlockStyleMenu(block, anchorEl) {
    const actions = [
      ['⧉ Дублировать', '', async () => {
        const existingStyles = this.plugin.userData.blockStyles || [];
        const copyName = esdsUniqueName(String(block.name || 'Стиль') + ' (копия)', this.allBlockStyles().map(item => item.name), 120);
        const copy = normalizeBlockStyle({
          ...clone(block),
          id: esdsUniqueId('user-blocks-' + slugify(copyName), this.allBlockStyles().map(item => item.id)),
          name: copyName,
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          source: 'user',
          order: (block.order || 50) + 1
        });
        const saved = await this.plugin.mutateLibrary('Дублирование стиля блоков', data => {
          if (!(data.blockStyles || []).some(item => item.id === block.id)) throw new Error('Исходный стиль уже отсутствует.');
          data.blockStyles.push(clone(copy));
        }, { render: false });
        if (!saved) return;
        this.plugin.refreshGeneratedStyles();
        this.render();
        new Notice('Создана копия «' + copy.name + '».');
      }],
      ['⇩ Экспорт', '', async () => {
        const prev = this.selectedBlocks;
        this.selectedBlocks = block;
        await this.exportItem('blockStyle');
        this.selectedBlocks = prev;
      }],
      ['✕ Удалить', 'esds-menu-danger', async () => {
        if (!confirm('Удалить стиль «' + block.name + '»?')) return;
        const saved = await this.plugin.mutateLibrary('Удаление стиля блоков', data => {
          data.blockStyles = (data.blockStyles || []).filter(item => item.id !== block.id);
          data.favoriteItems = (data.favoriteItems || []).filter(item => !(item.kind === 'blockStyle' && item.id === block.id));
          data.favorites = (data.favorites || []).filter(item => item.id !== block.id);
          data.recent = (data.recent || []).filter(item => item.id !== block.id);
          if (data.activeBlockStyleId === block.id) data.activeBlockStyleId = BUILTIN_BLOCK_STYLES[0].id;
        }, { render: false });
        if (!saved) return;
        if (this.selectedBlocks && this.selectedBlocks.id === block.id) this.selectedBlocks = BUILTIN_BLOCK_STYLES[0];
        this.plugin.refreshGeneratedStyles();
        this.render();
        new Notice('Стиль удалён.');
      }]
    ];
    this.openItemMenu(anchorEl, actions);
  }

  openCategoryManager(kind) {
    new CategoryManagerModal(this.app, this, kind).open();
  }
  selectPalette(p, rerender = true) {
    this.selectedPalette = p;
    this.selectedBackground = this.resolvePaletteBackground(p) || this.selectedBackground || BACKGROUNDS[0];
    // Always switch block geometry/spacing to this palette's authored default.
    // This prevents a previous palette's block design from leaking into the new one.
    this.selectedBlocks = this.getPreferredBlockStyle(p);
    this.frameSource = 'palette';
    this.backgroundOverridden = false;
    this.activeView = 'studio'; this.activeSection = 'palette'; if (rerender) this.render();
  }
  selectBackground(bg, rerender = true) {
    this.selectedBackground = bg;
    this.backgroundOverridden = bg.id !== this.selectedPalette.defaultBackground;
    this.activeView = 'studio'; this.activeSection = 'background'; if (rerender) this.render();
  }
  openPreview() { new PreviewModal(this.app, this).open(); }
  randomize() {
    const palettes = this.allPalettes(); const p = palettes[Math.floor(Math.random()*palettes.length)];
    this.selectedPalette = p; this.selectedBackground = this.resolvePaletteBackground(p) || this.selectedBackground || BACKGROUNDS[0];
    this.selectedBlocks = this.getPreferredBlockStyle(p);
    this.frameSource = 'palette'; this.backgroundOverridden = false; this.activeView = 'studio'; this.render();
  }
  resetDraft() {
    this.selectedPalette = PALETTES[0]; this.selectedBackground = this.findBackground(PALETTES[0].defaultBackground) || BACKGROUNDS[0];
    this.selectedBlocks = this.findBlockStyle(PALETTES[0].defaultBlocks) || BUILTIN_BLOCK_STYLES[0];
    this.selectedProfile = CONTENT_PROFILES[0];
    this.frameSource = 'palette';
    this.backgroundOverridden = false; this.activeView = 'studio'; this.render();
  }
  loadCombo(combo) {
    const p = this.findPalette(combo.paletteId) || PALETTES[0]; this.selectedPalette = p;
    this.selectedBackground = this.findBackground(combo.backgroundId) || this.resolvePaletteBackground(p) || BACKGROUNDS[0];
    this.selectedBlocks = this.findBlockStyle(combo.blocksId) || this.findBlockStyle(p.defaultBlocks) || BUILTIN_BLOCK_STYLES[0];
    this.frameSource = 'palette';
    this.backgroundOverridden = this.selectedBackground.id !== p.defaultBackground; this.activeView = 'studio'; this.render(); this.openPreview();
  }
  setPreviewTheme(container, palette, background, block, modeOverride = null) {
    container.addClass('esds-inline-theme');
    container.addClass('esds-frames-from-palette');
    container.addClass(palette.id);
    container.addClass(`esds-palette-${palette.id}`);
    if (background && background.id) container.addClass(background.id);
    if (block && block.id) container.addClass(`esds-blocks-${block.id}`);
    // The palette chooses its own default block preset automatically. The preset supplies
    // base density/spacing while calloutFrames and palette variables supply the authored theme.
    // No separate block-style choice is required in the normal workflow.
    const darkMode = modeOverride ? modeOverride === 'dark' : document.body.classList.contains('theme-dark');
    if (darkMode) {
      container.addClass('esds-preview-dark-mode');
      container.removeClass('esds-preview-light-mode');
    } else {
      container.removeClass('esds-preview-dark-mode');
      if (modeOverride === 'light') container.addClass('esds-preview-light-mode');
      else container.removeClass('esds-preview-light-mode');
    }
    const roles = normalizeSingleModePalette(palette).roles;
    if (roles) {
      ROLE_KEYS.forEach(key => {
        if (roles[key]) container.style.setProperty(`--esds-${key}`, roles[key]);
      });
    }
    const callouts = palette.callouts;
    if (callouts) {
      CALLOUT_KEYS.forEach(key => {
        if (callouts[key]) container.style.setProperty(`--esds-callout-${key}`, rgbValue(callouts[key]));
      });
    }
    const mapPairs = [['calloutFills', null, 'fill'], ['calloutTexts', null, 'text'], ['calloutBorders', null, 'border']];
    mapPairs.forEach(([primary, fallback, kind]) => {
      const values = palette[primary] || (fallback ? palette[fallback] : null) || {};
      CALLOUT_KEYS.forEach(key => {
        if (isValidPaletteColor(values[key])) container.style.setProperty(`--esds-callout-${kind}-${key}`, rgbValue(values[key]));
      });
    });
    // ZIP palette-owned backgrounds stay out of global note backgrounds, but must render in previews.
    if (background && (background.source === 'user' || background.source === 'embedded' || background.embedded === true)) {
      const bgValue = darkMode ? (background.dark || background.light) : background.light;
      if (bgValue) container.style.setProperty('--note-background', bgValue);
      const fg = darkMode ? background.darkTextColor : background.textColor;
      if (fg) container.style.setProperty('--esds-bg-fg', fg);
    } else if (background) {
      // built-in backgrounds rely on CSS classes; ensure readable text
      container.style.setProperty('--esds-ink', roles && roles.ink ? roles.ink : '');
    }
  }
  renderMiniNote(container, includeCallouts = true) {
    const sample = container.createDiv({ cls: 'esds-sample-note esds-inline-sample-note' });
    sample.createEl('span', { cls: 'esds-kicker', text: 'UNIVERSAL NOTE' });
    sample.createEl('h2', { text: 'Ключевое понятие' });
    const roles = sample.createDiv({ cls: 'esds-inline-role-list' });
    roles.createEl('p', { cls: 'esds-role st-fo', text: 'مصطلح · Foreign term' });
    roles.createEl('p', { cls: 'esds-role st-pr', text: 'Произношение / транскрипция' });
    roles.createEl('p', { cls: 'esds-role st-tr', text: 'Перевод или краткое значение' });
    const grammar = sample.createDiv({ cls: 'esds-preview-grammar' });
    grammar.createEl('strong', { cls: 'st-te', text: 'Ключевой термин или понятие' });
    grammar.createEl('span', { cls: 'st-de', text: 'Краткое пояснение смысла.' });
    if (includeCallouts) this.renderBlockGallery(sample);
  }
  renderBackgroundSampleNote(container) {
    const sample = container.createDiv({ cls: 'esds-background-sample' });
    sample.createEl('strong', { cls: 'st-te', text: 'Основное понятие' });
    sample.createEl('span', { cls: 'st-de', text: 'Краткое определение' });

    sample.createEl('span', { cls: 'st-tr', text: 'Перевод или пояснение' });
    const line = sample.createDiv({ cls: 'esds-background-sample-line' });
    line.style.background = 'var(--esds-heading, var(--text-accent))';
  }
  renderBlockGallery(container, calloutKeys) {
    const grid = container.createDiv({ cls: 'esds-example-grid esds-inline-example-grid esds-block-gallery-large' });
    const allExamples = {
      rule: ['rule', 'Правило', 'Сформулируй основной принцип.'],
      example: ['example', 'Пример', 'Короткий пример применения понятия.'],
      important: ['important', 'Важно', 'Главная мысль, которую стоит запомнить.'],
      tip: ['tip', 'Совет', 'Практическая рекомендация по теме.'],
      practice: ['practice', 'Практика', 'Примени изученный принцип.'],
      success: ['success', 'Результат', 'Ожидаемый или достигнутый результат.'],
      warning: ['warning', 'Предупреждение', 'Обрати внимание на ограничение или риск.'],
      question: ['question', 'Вопрос', 'Вопрос для проверки понимания.'],
      info: ['info', 'Информация', 'Дополнительная справочная информация.'],
      note: ['note', 'Заметка', 'Полезное дополнительное замечание.'],
      quote: ['quote', 'Цитата', 'Краткая выдержка из источника.'],
      abstract: ['abstract', 'Кратко', 'Сжатое изложение основной мысли.']
    };
    const keys = Array.isArray(calloutKeys) && calloutKeys.length
      ? calloutKeys
      : ['rule', 'example', 'important', 'tip', 'practice', 'success'];
    keys.forEach(key => {
      const example = allExamples[key] || [key, key, '…'];
      this.makeCallout(grid, example[0], example[1], example[2]);
    });
  }
  renderPreview(container) {
    this.setPreviewTheme(container, this.selectedPalette, this.selectedBackground, this.selectedBlocks);
    this.renderMiniNote(container, true);
  }
  makeCallout(parent, type, title, body) {
    const box = parent.createDiv({ cls: `esds-demo-callout esds-callout-${type}` });
    box.createEl('strong', { text: title });
    box.createEl('p', { text: body });
  }
  getSelectedClasses() {
    return ['esds-note', `esds-palette-${this.selectedPalette.id}`, this.selectedBackground.id, `esds-blocks-${this.selectedBlocks.id}`, 'esds-frames-from-palette'];
  }
  isOwnedClass(name) {
    return name === 'esds-note' || name === NEUTRAL_CALLOUTS_CLASS || name.startsWith('esds-palette-') || name.startsWith('esds-blocks-') || name.startsWith('esds-profile-') || name === 'esds-frames-from-palette' ||
      BUILTIN_BG_IDS.has(name) || (this.plugin.userData.backgrounds || []).some(bg => bg.id === name);
  }
  async applySelected() {
    const file = this.app.workspace.getActiveFile();
    if (!file) { new Notice('Сначала открой заметку.'); return false; }
    try {
      const selected = this.getSelectedClasses();
      await this.app.fileManager.processFrontMatter(file, fm => {
        const currentClasses = normalizeClasses(fm.cssclasses);
        const retained = currentClasses.filter(name => !this.isOwnedClass(name));
        fm.cssclasses = [...new Set([...retained, ...selected])];
      });
      const combo = this.currentCombo();
      const saved = await this.plugin.mutateLibrary('Применение оформления', data => {
        data.activeBlockStyleId = this.selectedBlocks.id;
        data.frameSource = 'palette';
        const recent = Array.isArray(data.recent) ? data.recent : [];
        data.recent = [combo, ...recent.filter(item => item && item.key !== combo.key)].slice(0, 10);
      }, { render: false });
      if (!saved) {
        new Notice('Оформление заметки применено, но сохранение библиотеки не подтверждено. Повтори действие после проверки Sync.');
        return false;
      }
      this.plugin.setCalloutStylesDisabledForFile(file, false);
      this.frameSource = 'palette';
      new Notice('Палитра применена: ' + this.selectedPalette.name + '. Геометрия рамок взята из палитры.');
      return true;
    } catch (error) {
      console.error('English Study Design Studio:', error);
      new Notice(error && error.message
        ? 'Не удалось полностью сохранить применение оформления: ' + error.message
        : 'Не удалось изменить cssclasses. Проверь доступ к заметке.');
      return false;
    }
  }

  async recordRecent() {
    const combo = this.currentCombo();
    return this.plugin.mutateLibrary('Запись недавнего оформления', data => {
      const recent = Array.isArray(data.recent) ? data.recent : [];
      data.recent = [combo, ...recent.filter(item => item && item.key !== combo.key)].slice(0, 10);
    }, { render: false });
  }
  currentCombo() {
    const bgName = this.selectedBackground.label || this.selectedBackground.name;
    return { key: `${this.selectedPalette.id}|${this.selectedBackground.id}|${this.selectedBlocks.id}|palette`, label: `${this.selectedPalette.name} · ${bgName}`, paletteId: this.selectedPalette.id, backgroundId: this.selectedBackground.id, blocksId: this.selectedBlocks.id, frameSource: 'palette' };
  }
  isFavorite() {
    const combo = this.currentCombo();
    return (this.plugin.userData.favorites || []).some(item => item.key === combo.key);
  }
  async addFavorite() {
    const combo = this.currentCombo();
    const saved = await this.plugin.mutateLibrary('Добавление сочетания в избранное', data => {
      if (!Array.isArray(data.favorites)) data.favorites = [];
      if (!data.favorites.some(item => item.key === combo.key)) data.favorites.unshift(combo);
    }, { render: false });
    if (!saved) return false;
    new Notice('Сочетание добавлено в избранное.');
    return true;
  }
  async copyClassNames() {
    const text = this.getSelectedClasses().join(' ');
    if (await esdsCopyToClipboard(text)) new Notice('CSS-классы скопированы.');
    else new Notice('Не удалось скопировать CSS-классы.');
  }
  async copyProperties() {
    const text = `cssclasses:\n${this.getSelectedClasses().map(item => `  - ${item}`).join('\n')}`;
    if (await esdsCopyToClipboard(text)) new Notice('Блок свойств скопирован.');
    else new Notice('Не удалось скопировать блок свойств.');
  }
  async removeDesign() {
    // A single vault.process call updates Properties and the Markdown body
    // together. Promise.resolve().then() assigns the lock before work begins,
    // preventing fast repeated taps from opening a second operation.
    if (this._removeDesignPromise) return this._removeDesignPromise;
    const file = this.app.workspace.getActiveFile();
    if (!file) { new Notice('Сначала открой заметку.'); return false; }

    const operation = Promise.resolve().then(async () => {
      try {
        // Disable Callout styling on the live view before touching the file.
        // This closes the window in which stale cssclasses can keep ESDS fill visible.
        this.plugin.setCalloutStylesDisabledForFile(file, true);
        await this.app.vault.process(file, content => {
          const withoutEsdsFrontmatter = stripEsdsClassesFromFrontmatter(
            content,
            name => this.isOwnedClass(name)
          );
          const markerPattern = new RegExp('<!--\\s*' + NOTE_STYLE_MARKER + ':[\\s\\S]*?-->\\s*\\r?\\n?');
          const withoutMarker = withoutEsdsFrontmatter.replace(markerPattern, '');
          // Callout syntax, Markdown structure, HTML wrappers and text remain;
          // only ESDS/study classes are removed (fenced code blocks are guarded).
          return stripEsdsClassesFromNoteContent(withoutMarker);
        });

        // The file now has neither the local-style marker nor its ESDS classes.
        // Drop the cached local CSS directly; do not reread stale metadata.
        this.plugin.noteStyleCache?.delete(file.path);
        this.plugin.updateNoteStyleCss();
        this.plugin.setCalloutStylesDisabledForFile(file, true);

        // Obsidian may leave cssclasses-derived tokens (especially esds-note)
        // on the live Markdown view after the file has changed. Since the
        // plugin's Callout rules are scoped through that root class, remove
        // only ESDS-owned tokens from views displaying this exact file.
        const isOwned = name => this.isOwnedClass(name);
        stripEsdsClassesFromOpenViews(this.app, file, isOwned);

        // A metadata-driven rerender can occur just after vault.process().
        // Repeat the narrowly-scoped DOM cleanup once to catch that late pass.
        window.setTimeout(() => {
          try { stripEsdsClassesFromOpenViews(this.app, file, isOwned); }
          catch (error) { console.warn('ESDS: delayed view cleanup skipped.', error); }
        }, 180);

        new Notice('Оформление ESDS удалено. Свойства заметки сохранены, Callout-блоки используют оформление темы Obsidian.');
        return true;
      } catch (error) {
        console.error('English Study Design Studio: remove formatting failed', error);
        new Notice('Не удалось полностью удалить оформление. Свойства заметки не удалены; проверь консоль Obsidian.');
        return false;
      }
    });

    this._removeDesignPromise = operation;
    try {
      return await operation;
    } finally {
      if (this._removeDesignPromise === operation) this._removeDesignPromise = null;
    }
  }


  async ensureCategory(categoryKind = 'palettes', requestedName = '', parentId = '') {
    const requested = String(requestedName || '').trim() || LibraryModel.fallbackNameFor(categoryKind);
    const existing = this.getCategories(categoryKind).find(category =>
      (category.parentId || '') === (parentId || '') &&
      category.name.toLocaleLowerCase() === requested.toLocaleLowerCase()
    );
    if (existing) return existing;
    return this.createCategoryIn(categoryKind, requested, parentId || '');
  }
  async ensurePaletteCategory(name) { return this.ensureCategory('palettes', name); }
  async choosePaletteCategory(options = {}) { return this.chooseCategory('palettes', options); }
  async chooseCategory(categoryKind = 'palettes', options = {}) {
    const categories = (options.categories || this.getCategories(categoryKind)).slice();
    const byId = new Map(categories.map(item => [item.id, item]));
    const suggestedId = options.suggestedCategoryId || '';
    const suggestedName = String(options.suggestedName || '').trim();
    const nameMatches = suggestedName ? categories.filter(item => item.name.toLocaleLowerCase() === suggestedName.toLocaleLowerCase()) : [];
    const match = byId.get(suggestedId) || (nameMatches.length === 1 ? nameMatches[0] : null);
    const studio = this;
    return await new Promise(resolve => {
      let settled = false;
      const modal = new class extends Modal {
        constructor(app) {
          super(app);
          this.mode = match ? 'existing' : 'new';
          this.selected = match ? match.id : '';
          this.newName = suggestedName;
        }
        finish(value) { if (settled) return; settled = true; this.close(); resolve(value); }
        onOpen() {
          this.modalEl.addClass('esds-category-picker-modal');
          this.contentEl.addClass('esds-category-picker');
          this.renderPicker();
        }
        onClose() { this.contentEl.empty(); if (!settled) { settled = true; resolve(null); } }
        renderPicker() {
          const root = this.contentEl; root.empty();
          const head = root.createDiv({ cls: 'esds-category-picker-header' });
          head.createEl('h2', { text: options.title || 'Выберите категорию' });
          head.createEl('p', { text: options.description || 'Выберите существующую категорию или создайте новую.' });
          if (options.summary) root.createEl('p', { cls: 'esds-category-picker-summary', text: options.summary });
          const modeWrap = root.createDiv({ cls: 'esds-category-picker-mode' });
          const existingBtn = modeWrap.createEl('button', { cls: 'esds-button ' + (this.mode === 'existing' ? 'esds-primary' : 'esds-btn-quiet'), text: 'Существующая категория', attr: { type: 'button', 'data-esds-action': 'chooser.mode.existing' } });
          const newBtn = modeWrap.createEl('button', { cls: 'esds-button ' + (this.mode === 'new' ? 'esds-primary' : 'esds-btn-quiet'), text: 'Новая категория', attr: { type: 'button', 'data-esds-action': 'chooser.mode.new' } });
          existingBtn.addEventListener('click', () => { this.mode = 'existing'; this.renderPicker(); });
          newBtn.addEventListener('click', () => { this.mode = 'new'; this.renderPicker(); });
          const field = root.createDiv({ cls: 'esds-category-picker-field' });
          if (this.mode === 'existing') {
            field.createEl('label', { text: 'Категория назначения' });
            const select = field.createEl('select', { cls: 'esds-select' });
            categories.slice().sort((a,b) => studio.categoryPath(categoryKind,a.id).join(' / ').localeCompare(studio.categoryPath(categoryKind,b.id).join(' / '),'ru'))
              .forEach(category => {
                const option = select.createEl('option', { text: studio.categoryPath(categoryKind,category.id).join(' / '), attr: { value: category.id } });
                if (category.id === this.selected) option.selected = true;
              });
            if (!this.selected && categories[0]) { this.selected = categories[0].id; select.value = this.selected; }
            select.addEventListener('change', () => { this.selected = select.value; });
            if (!categories.length) field.createEl('small', { text: 'Пока нет категорий. Создайте новую.' });
          } else {
            field.createEl('label', { text: 'Название новой категории' });
            const input = field.createEl('input', { cls: 'esds-text-input', attr: { type: 'text', maxlength: '100', placeholder: 'Введите название категории' } });
            input.value = this.newName || '';
            input.addEventListener('input', () => { this.newName = input.value; confirm.disabled = !String(this.newName || '').trim(); });
          }
          const actions = root.createDiv({ cls: 'esds-category-picker-actions' });
          const cancel = actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Отмена', attr: { type: 'button', 'data-esds-action': 'modal.cancel' } });
          cancel.addEventListener('click', () => this.finish(null));
          const confirm = actions.createEl('button', { cls: 'esds-button esds-primary esds-btn-teal', text: this.mode === 'existing' ? 'Выбрать категорию' : 'Создать категорию', attr: { type: 'button', 'data-esds-action': 'chooser.confirm' } });
          confirm.disabled = this.mode === 'existing' ? (!this.selected || !categories.some(category => category.id === this.selected)) : !String(this.newName || '').trim();
          confirm.addEventListener('click', async () => {
            confirm.disabled = true;
            if (this.mode === 'existing') {
              const selectedCategory = byId.get(this.selected);
              if (!selectedCategory) { confirm.disabled = false; return; }
              this.finish({
                mode: 'existing', name: selectedCategory.name, categoryId: selectedCategory.id, id: selectedCategory.id,
                parentId: selectedCategory.parentId || '', path: studio.categoryPath(categoryKind, selectedCategory.id).join('/')
              });
              return;
            }
            const name = String(this.newName || '').trim().slice(0, 100);
            if (!name) { confirm.disabled = false; return; }
            if (options.deferCreate === true) {
              this.finish({ mode: 'new', name, parentId: options.parentId || '', path: name, pendingCreate: true });
              return;
            }
            const created = await studio.createCategoryIn(categoryKind, name, options.parentId || '');
            if (!created) { confirm.disabled = false; return; }
            this.finish({
              mode: 'new', name: created.name, categoryId: created.id, id: created.id,
              parentId: created.parentId || '', path: studio.categoryPath(categoryKind, created.id).join('/')
            });
          });
        }
      }(this.app);
      modal.open();
    });
  }


  async readPaletteZipEntries(buffer, options = {}) {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const crc32 = data => {
      let crc = -1;
      for (const byte of data) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
      return (crc ^ -1) >>> 0;
    };
    const decodeName = (rawBytes, flags) => {
      if (flags & 0x0800) {
        try { return new TextDecoder('utf-8', { fatal: true }).decode(rawBytes); }
        catch (_) { throw new Error('В ZIP указана некорректная UTF-8-кодировка имени файла.'); }
      }
      for (const label of ['ibm437', 'ibm866', 'windows-1252']) {
        try { return new TextDecoder(label, { fatal: true }).decode(rawBytes); } catch (_) {}
      }
      return new TextDecoder().decode(rawBytes);
    };
    const validateExtraFields = (start, length, label) => {
      const end = start + length;
      if (start < 0 || end > bytes.length) throw new Error('Повреждены дополнительные поля ZIP (' + label + ').');
      let cursor = start;
      while (cursor < end) {
        if (cursor + 4 > end) throw new Error('Повреждены дополнительные поля ZIP (' + label + ').');
        const tag = view.getUint16(cursor, true);
        const size = view.getUint16(cursor + 2, true);
        cursor += 4;
        if (cursor + size > end) throw new Error('Повреждены дополнительные поля ZIP (' + label + ').');
        if (tag === 0x0001) throw new Error('ZIP64 не поддерживается этим импортёром. Пересоздай архив в обычном ZIP-формате.');
        cursor += size;
      }
    };
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (i + 4 <= bytes.length && view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('ZIP-архив не распознан: отсутствует каталог ZIP.');
    if (eocd + 22 > bytes.length) throw new Error('Повреждён заголовок конца ZIP-архива.');
    const diskNumber = view.getUint16(eocd + 4, true);
    const centralDisk = view.getUint16(eocd + 6, true);
    const entriesOnDisk = view.getUint16(eocd + 8, true);
    const count = view.getUint16(eocd + 10, true);
    const directorySize = view.getUint32(eocd + 12, true);
    const directoryOffset = view.getUint32(eocd + 16, true);
    const commentLength = view.getUint16(eocd + 20, true);
    if (eocd + 22 + commentLength > bytes.length) throw new Error('Повреждён комментарий конца ZIP-архива.');
    if (count === 0xffff || entriesOnDisk === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
      throw new Error('ZIP64 не поддерживается этим импортёром. Пересоздай архив в обычном ZIP-формате.');
    }
    if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== count) {
      throw new Error('Многотомные ZIP-архивы не поддерживаются.');
    }
    if (directoryOffset + directorySize > eocd || directoryOffset > bytes.length) {
      throw new Error('Центральный каталог ZIP выходит за границы архива.');
    }
    const entries = [];
    const budget = options.budget || { totalBytes: 0, files: 0, entries: 0, zipCount: 0 };
    budget.totalBytes = Number(budget.totalBytes) || 0;
    budget.files = Number(budget.files) || 0;
    budget.entries = Number(budget.entries) || 0;
    budget.zipCount = Number(budget.zipCount) || 0;
    budget.entries += count;
    if (budget.entries > 5000) throw new Error('В ZIP слишком много записей (лимит 5000, включая вложенные архивы).');
    let offset = directoryOffset;
    for (let n = 0; n < count; n++) {
      if (offset + 46 > directoryOffset + directorySize || view.getUint32(offset, true) !== 0x02014b50) {
        throw new Error('Повреждён центральный каталог ZIP.');
      }
      const flags = view.getUint16(offset + 8, true);
      const method = view.getUint16(offset + 10, true);
      const expectedCrc = view.getUint32(offset + 16, true);
      const compressedSize = view.getUint32(offset + 20, true);
      const uncompressedSize = view.getUint32(offset + 24, true);
      const nameLength = view.getUint16(offset + 28, true);
      const extraLength = view.getUint16(offset + 30, true);
      const commentSize = view.getUint16(offset + 32, true);
      const diskStart = view.getUint16(offset + 34, true);
      const localOffset = view.getUint32(offset + 42, true);
      const nameStart = offset + 46;
      const extraStart = nameStart + nameLength;
      const commentStart = extraStart + extraLength;
      if (commentStart + commentSize > directoryOffset + directorySize) throw new Error('Повреждена запись центрального каталога ZIP.');
      validateExtraFields(extraStart, extraLength, 'central directory');
      const rawName = bytes.slice(nameStart, extraStart);
      const decodedName = decodeName(rawName, flags);
      const name = decodedName.replace(/\\/g, '/');
      offset = commentStart + commentSize;
      if (diskStart !== 0) throw new Error('Многотомные ZIP-архивы не поддерживаются.');
      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
        throw new Error('ZIP64 не поддерживается этим импортёром. Пересоздай архив в обычном ZIP-формате.');
      }
      if (flags & (0x0001 | 0x0040 | 0x2000)) throw new Error('Зашифрованные ZIP-файлы не поддерживаются.');
      if (method !== 0 && method !== 8) throw new Error('Метод сжатия ZIP (' + method + ') не поддерживается.');
      const pathParts = name.split('/').filter(part => part && part !== '.');
      if (name.startsWith('/') || /^[a-zA-Z]:\//.test(name) || pathParts.some(part => part === '..')) continue;
      const safeParts = pathParts.map(part => String(part).replace(/[<>:"|?*\x00-\x1f]/g, '_').trim()).filter(Boolean);
      if (!safeParts.length) continue;
      const isDirectory = name.endsWith('/');
      const fileName = safeParts[safeParts.length - 1];
      const directoryParts = isDirectory ? safeParts : safeParts.slice(0, -1);
      const inheritedCategory = String(options.category || '').split('/').filter(Boolean);
      const categoryParts = [...inheritedCategory, ...directoryParts];

      if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
        throw new Error('ZIP содержит повреждённый локальный заголовок: ' + name);
      }
      const localFlags = view.getUint16(localOffset + 6, true);
      const localMethod = view.getUint16(localOffset + 8, true);
      const localCrc = view.getUint32(localOffset + 14, true);
      const localCompressedSize = view.getUint32(localOffset + 18, true);
      const localUncompressedSize = view.getUint32(localOffset + 22, true);
      const localNameLength = view.getUint16(localOffset + 26, true);
      const localExtraLength = view.getUint16(localOffset + 28, true);
      const localNameStart = localOffset + 30;
      const localExtraStart = localNameStart + localNameLength;
      const dataStart = localExtraStart + localExtraLength;
      if (dataStart > bytes.length || dataStart + compressedSize > bytes.length) throw new Error('ZIP содержит повреждённый или обрезанный файл: ' + name);
      validateExtraFields(localExtraStart, localExtraLength, 'local header');
      if (localFlags !== flags || localMethod !== method) throw new Error('Локальный заголовок не совпадает с центральным каталогом: ' + name);
      if (localNameLength !== rawName.length) throw new Error('Имя файла в локальном заголовке не совпадает: ' + name);
      for (let j = 0; j < rawName.length; j++) {
        if (bytes[localNameStart + j] !== rawName[j]) throw new Error('Имя файла в локальном заголовке не совпадает: ' + name);
      }
      if (!(flags & 0x0008) && (localCrc !== expectedCrc || localCompressedSize !== compressedSize || localUncompressedSize !== uncompressedSize)) {
        throw new Error('Размер или CRC локального заголовка не совпадает с каталогом ZIP: ' + name);
      }
      if (!isDirectory) {
        if (uncompressedSize > 20 * 1024 * 1024) throw new Error('ZIP-файл слишком большой (лимит 20 МБ на распакованный файл): ' + name);
        if (budget.totalBytes + uncompressedSize > 50 * 1024 * 1024) throw new Error('Суммарный размер распакованных данных превышает лимит 50 МБ.');
      }
      const compressed = bytes.slice(dataStart, dataStart + compressedSize);
      let data;
      if (method === 0) data = compressed;
      else {
        if (typeof DecompressionStream === 'undefined' || typeof Blob === 'undefined'
          || !Blob.prototype || typeof Blob.prototype.stream !== 'function') {
          throw new Error('Этот Android WebView не поддерживает потоковую распаковку DEFLATE. Обнови Android System WebView или пересоздай архив без сжатия (Store).');
        }
        let stream;
        try { stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw')); }
        catch (error) { throw new Error('WebView не может открыть DEFLATE-поток: ' + (error.message || 'неподдерживаемый формат.')); }
        const reader = stream.getReader();
        const chunks = [];
        let actualSize = 0;
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          const chunk = part.value instanceof Uint8Array ? part.value : new Uint8Array(part.value);
          actualSize += chunk.byteLength;
          if (actualSize > 20 * 1024 * 1024 || budget.totalBytes + actualSize > 50 * 1024 * 1024) {
            try { await reader.cancel(); } catch (_) {}
            throw new Error('Распакованные данные превышают установленный лимит ZIP.');
          }
          chunks.push(chunk);
        }
        data = new Uint8Array(actualSize);
        let writeOffset = 0;
        for (const chunk of chunks) { data.set(chunk, writeOffset); writeOffset += chunk.byteLength; }
      }
      if (uncompressedSize !== data.length) throw new Error('Размер файла после распаковки не совпал: ' + name);
      if (crc32(data) !== expectedCrc) throw new Error('Проверка CRC32 не пройдена: ' + name);
      if (isDirectory) continue;
      budget.totalBytes += data.length;
      budget.files++;
      if (budget.totalBytes > 50 * 1024 * 1024) throw new Error('Суммарный размер распакованных данных превышает лимит 50 МБ.');
      if (budget.files > 5000) throw new Error('В ZIP слишком много файлов (лимит 5000).');
      const lower = fileName.toLowerCase();
      const entryCategory = categoryParts.join('/') || null;
      if (lower.endsWith('.json')) {
        let text;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); }
        catch (_) { throw new Error('JSON-файл не является корректным UTF-8: ' + name); }
        entries.push({ name: safeParts.join('/'), text, category: entryCategory });
      } else if (lower.endsWith('.zip')) {
        budget.zipCount++;
        const depth = Number(options.depth || 0);
        if (depth >= 3) throw new Error('Слишком глубокая вложенность ZIP (максимум 3 уровня).');
        const base = fileName.toLowerCase().endsWith('.zip') ? fileName.slice(0, -4).trim() : fileName;
        const category = [...categoryParts, base].filter(Boolean).join('/');
        try {
          const nested = await this.readPaletteZipEntries(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), { depth: depth + 1, category: category || options.category || null, budget });
          entries.push(...nested);
        } catch (error) {
          entries.push({ name: safeParts.join('/'), category: entryCategory, archiveError: error.message || 'Ошибка вложенного ZIP' });
        }
      } else entries.push({ name: safeParts.join('/'), category: entryCategory, unknown: true });
    }
    if (offset !== directoryOffset + directorySize) throw new Error('Размер центрального каталога ZIP не совпадает с фактическим.');
    if (entries.length > 2000) throw new Error('В ZIP слишком много файлов (лимит 2000 JSON).');
    entries.zipCount = budget.zipCount || 0;
    return entries;
  }
  async pickPaletteZip(defaultCategory = null) {
    const input = this.contentEl.createEl('input', { attr: { type: 'file', accept: '.zip,application/zip' } });
    input.style.display = 'none';
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) { input.remove(); return; }
      let progressModal = null, cancelled = false, report = null;
      const importStartedAt = Date.now();
      const errors = [];
      try {
        const fileBase = String(file.name || '').replace(/\.zip$/i, '').trim() || 'Импортированная коллекция';
        new Notice('Анализ ZIP-архива…');
        const entries = await this.readPaletteZipEntries(await file.arrayBuffer());
        const candidates = [], invalid = [], unknownFiles = [], nestedCategoryNames = new Set();
        let manifestName = '';
        for (const entry of entries) {
          if (entry.unknown) { unknownFiles.push(entry.name); continue; }
          if (entry.archiveError) { invalid.push({ file: entry.name, reason: entry.archiveError }); continue; }
          try {
            const parsed = JSON.parse(entry.text);
            if (entry.name.split('/').pop().toLowerCase() === 'collection-manifest.json') {
              if (parsed && parsed.type === 'esds-palette-collection' && typeof parsed.name === 'string') manifestName = parsed.name.trim();
              continue;
            }
            const classification = classifyZipEntry(parsed);
            if (classification.kind === 'unknown' || classification.kind === 'unsupported') {
              unknownFiles.push(entry.name + ' (' + (classification.reason || 'неизвестный формат') + ')');
              continue;
            }
            if (classification.kind === 'invalid') throw new Error(classification.reason || 'Неизвестный формат элемента ESDS.');
            const kind = classification.kind;
            const raw = classification.item;
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('в файле отсутствует объект элемента');
            if (!(raw.name || raw.label)) throw new Error('у элемента отсутствует название');
            if (kind === 'palette' && (!raw.roles || typeof raw.roles !== 'object' || !ROLE_KEYS.every(key => isHexColor(raw.roles[key])))) throw new Error('неполные или неверные цветовые роли палитры ESDS');
            if (kind === 'background' && (!safeCssBackground(raw.light) || !safeCssBackground(raw.dark || raw.light))) throw new Error('недопустимые значения фона');
            const schema = Number(parsed.schemaVersion || 1);
            if (!Number.isInteger(schema) || schema < 1 || schema > 5) throw new Error('версия элемента не поддерживается');
            candidates.push({ data: parsed, palette: raw, kind, category: entry.category || null, source: entry.name });
            if (entry.category) nestedCategoryNames.add(entry.category);
          } catch (error) { invalid.push({ file: entry.name, reason: error.message || 'Ошибка проверки JSON' }); }
        }
        if (!candidates.length) throw new Error('В ZIP не найдено корректных палитр или фонов ESDS.');
        const duplicateCount = candidates.filter(item => {
          const existing = item.kind === 'background' ? this.allBackgrounds() : this.allPalettes();
          return existing.some(entry => String(entry.name || entry.label || '').toLocaleLowerCase() === String(item.palette.name || item.palette.label || '').toLocaleLowerCase() || (item.palette.id && entry.id === item.palette.id));
        }).length;
        const preview = await new Promise(resolve => {
          let done = false;
          const modal = new class extends Modal {
            finish(value) { if (done) return; done = true; this.close(); resolve(value); }
            onOpen() {
              this.modalEl.addClass('esds-zip-import-preview-modal');
              const root = this.contentEl; root.addClass('esds-zip-import-preview'); root.empty();
              root.createEl('h2', { text: 'Предпросмотр импорта ZIP' });
              root.createEl('p', { text: 'Архив: ' + file.name });
              const stats = root.createDiv({ cls: 'esds-zip-import-preview-stats' });
              [['Палитр к импорту', candidates.filter(item => item.kind === 'palette').length], ['Самостоятельных фонов (будут пропущены)', candidates.filter(item => item.kind === 'background').length], ['ZIP внутри архива', entries.zipCount || nestedCategoryNames.size], ['Категорий', nestedCategoryNames.size], ['Некорректных JSON', invalid.length], ['Неизвестных форматов', unknownFiles.length], ['Возможных дубликатов', duplicateCount]].forEach(([label, value]) => {
                const card = stats.createDiv(); card.createEl('strong', { text: String(value) }); card.createEl('small', { text: label });
              });
              if (nestedCategoryNames.size) root.createEl('p', { text: 'Вложенные ZIP создадут категории: ' + Array.from(nestedCategoryNames).join(', ') });
              if (invalid.length) root.createEl('p', { text: 'Ошибочные файлы будут пропущены, импорт остальных продолжится.' });
              const samples = root.createEl('ul');
              candidates.slice(0, 8).forEach(item => samples.createEl('li', { text: item.palette.name + (item.category ? ' · ' + item.category : '') }));
              if (candidates.length > 8) root.createEl('small', { text: 'И ещё ' + (candidates.length - 8) + ' палитр…' });
              const actions = root.createDiv({ cls: 'esds-zip-import-preview-actions' });
              const cancel = actions.createEl('button', { text: 'Отмена', attr: { type: 'button', 'data-esds-action': 'zip.preview.cancel' } });
              cancel.addEventListener('click', () => this.finish(null));
              const proceed = actions.createEl('button', { cls: 'esds-button esds-primary esds-btn-teal', text: 'Продолжить', attr: { type: 'button', 'data-esds-action': 'zip.preview.continue' } });
              proceed.addEventListener('click', () => {
                if (proceed.disabled || proceed.dataset.esdsBusy === '1') return;
                proceed.disabled = true;
                proceed.dataset.esdsBusy = '1';
                proceed.textContent = 'Продолжаем…';
                this.finish(true);
              });
            }
            onClose() { if (!done) { done = true; resolve(null); } }
          }(this.app);
          modal.open();
        });
        if (!preview) return;
        const defaultCategoryNode = typeof defaultCategory === 'string' ? this.getCategoryById('palettes', defaultCategory) : null;
        const defaultCategoryName = defaultCategoryNode?.name || (typeof defaultCategory === 'string' ? '' : String(defaultCategory || ''));
        const choice = await this.choosePaletteCategory({
          title: 'Место импорта ZIP',
          description: nestedCategoryNames.size ? 'Вложенные ZIP создают свои категории. Выберите категорию для файлов верхнего уровня.' : 'Выберите категорию для импортируемых палитр и фонов.',
          summary: 'Элементов: ' + candidates.length + ' · возможных дубликатов: ' + duplicateCount + ' · ошибок проверки: ' + invalid.length + ' · неизвестных: ' + unknownFiles.length,
          suggestedCategoryId: defaultCategoryNode?.id || '',
          suggestedName: manifestName || fileBase || defaultCategoryName || '',
          categories: this.getCategories('palettes'),
          deferCreate: true
        });
        if (!choice) return;
        const duplicateRule = candidates.length ? await new Promise(resolve => {
          let done = false;
          const modal = new class extends Modal {
            finish(value) { if (done) return; done = true; this.close(); resolve(value); }
            onOpen() {
              this.contentEl.createEl('h2', { text: 'Правило дубликатов' });
              this.contentEl.createEl('p', { text: 'Как поступить с палитрами, совпадающими по имени или ID?' });
              const select = this.contentEl.createEl('select');
              [['skip','Пропустить совпадения'],['rename','Импортировать как копии (переименовать)'],['replace','Заменить существующие']].forEach(([value,label])=>select.createEl('option',{text:label,attr:{value}}));
              const buttons=this.contentEl.createDiv();
              buttons.createEl('button',{text:'Назад',attr:{type:'button','data-esds-action':'wizard.back'}}).addEventListener('click',()=>this.finish(null));
              buttons.createEl('button',{text:'Далее',attr:{type:'button','data-esds-action':'wizard.next'}}).addEventListener('click',()=>this.finish(select.value));
            }
            onClose(){if(!done){done=true;resolve(null);}}
          }(this.app);
          modal.open();
        }) : 'skip';
        if (!duplicateRule) return;
        if (!(await this.plugin.refreshLibraryFromDisk())) return;
        if (choice.categoryId && !this.getCategoryById('palettes', choice.categoryId)) {
          throw new Error('Выбранная категория изменилась во время импорта. Откройте каталог и выберите её заново.');
        }
        const before = clone(this.plugin.userData);
        let destination = null, destinationPath = null, destinationCategoryId = null, successes = 0, skipped = 0, replaced = 0;
        const verificationTargets = [];
        progressModal = new class extends Modal {
          onOpen() {
            this.modalEl.addClass('esds-zip-import-progress-modal');
            const root=this.contentEl; root.createEl('h2',{text:'Импорт палитр'});
            this.status=root.createEl('p',{text:'Подготовка палитр и фонов…'});
            this.bar=root.createEl('progress',{attr:{max:String(Math.max(candidates.length,1)),value:'0'}});
            this.count=root.createEl('p',{text:'0 из '+candidates.length});
            const cancel=root.createEl('button',{text:'Отменить импорт',attr:{type:'button','data-esds-action':'zip.progress.cancel'}});
            cancel.addEventListener('click',()=>{cancelled=true;cancel.disabled=true;cancel.textContent='Останавливаем…';});
          }
          update(done,total,current) {
            if(!this.status)return;
            this.status.textContent=current||'Импорт…';
            this.bar.value=done; this.count.textContent=done+' из '+total+' · успешно '+successes+' · пропущено '+skipped+' · ошибок '+errors.length;
          }
        }(this.app);
        progressModal.open();
        try {
          destination = choice.name;
          destinationPath = choice.path || choice.name;
          destinationCategoryId = choice.categoryId || null;
          const categoryCache = new Map();
          const itemArray = kind => kind === 'background' ? (this.plugin.userData.backgrounds || []) : (this.plugin.userData.palettes || []);
          const categoryKindOf = kind => kind === 'background' ? 'backgrounds' : 'palettes';
          const ensureCategoryPath = async (categoryKind, path, baseParentId = '') => {
            if (!this.plugin.userData.categories || typeof this.plugin.userData.categories !== 'object') this.plugin.userData.categories = {};
            if (!Array.isArray(this.plugin.userData.categories[categoryKind])) this.plugin.userData.categories[categoryKind] = [];
            const segments = String(path || '').split('/').map(part => part.trim()).filter(Boolean);
            if (!segments.length) {
              const base = baseParentId ? this.getCategoryById(categoryKind, baseParentId) : null;
              if (base) return { name: base.name, id: base.id };
              const fallback = await this.ensureCategory(categoryKind, path || LibraryModel.fallbackNameFor(categoryKind), '');
              return { name: fallback.name, id: fallback.id };
            }
            let parentId = baseParentId || '', leafName = '';
            for (const segment of segments) {
              const categories = this.getCategories(categoryKind);
              let current = categories.find(cat =>
                cat.name.toLocaleLowerCase() === segment.toLocaleLowerCase() &&
                (cat.parentId || '') === (parentId || '')
              );
              if (!current) {
                const siblingNames = categories.filter(cat => (cat.parentId || '') === (parentId || '')).map(cat => cat.name);
                const uniqueName = esdsUniqueName(segment, siblingNames, 100);
                const id = esdsUniqueId(slugify(uniqueName), categories.map(cat => cat.id));
                const createdAt = new Date().toISOString();
                current = { id, name: uniqueName, order: categories.filter(cat => (cat.parentId || '') === (parentId || '')).length * 10 + 10, protected: false, parentId: parentId || '', createdAt, updatedAt: createdAt };
                this.plugin.userData.categories[categoryKind] = [...categories, current];
              }
              if (!parentId && !destinationCategoryId && categoryKind === 'palettes' && segments[0] === segment) destinationCategoryId = current.id;
              parentId = current.id;
              leafName = current.name;
            }
            return { name: leafName, id: parentId };
          };

          let skippedStandaloneBackgrounds = 0;
          let embeddedDependenciesSaved = 0;
          for (let i=0;i<candidates.length;i++) {
            if (cancelled) { skipped += candidates.length-i; break; }
            const item=candidates[i], kind=item.kind || 'palette';
            if (kind === 'background') {
              skippedStandaloneBackgrounds++;
              skipped++;
              progressModal.update(i+1,candidates.length,'Пропущен самостоятельный фон: '+(item.palette && (item.palette.name || item.palette.label) || item.source || ''));
              continue;
            }
            const itemBefore=clone(this.plugin.userData);
            const oldName=String(item.palette.name || item.palette.label || 'Imported item').trim();
            const oldId=String(item.palette.id || '');
            const existing=itemArray(kind);
            const importedCategoryPath = esdsNormalizeZipCategoryPath(item.category, destinationPath, destination);
            let targetSpec;
            if (kind === 'background' || !destinationCategoryId) {
              targetSpec = { path: [destinationPath, importedCategoryPath].filter(Boolean).join('/'), parentId: '' };
            } else {
              const destinationKey = String(destination || '').trim().toLocaleLowerCase();
              const pathSegments = importedCategoryPath.split('/').map(part => part.trim()).filter(Boolean);
              const relativePath = pathSegments.length && destinationKey && pathSegments[0].toLocaleLowerCase() === destinationKey
                ? pathSegments.slice(1).join('/')
                : importedCategoryPath;
              targetSpec = relativePath
                ? { path: relativePath, parentId: destinationCategoryId }
                : { directId: destinationCategoryId, path: destinationPath, parentId: '' };
            }
            const cacheKey = kind + ':' + (targetSpec.directId || targetSpec.parentId || '') + ':' + targetSpec.path;
            let target = categoryCache.get(cacheKey);
            try {
              if (!target) {
                target = targetSpec.directId
                  ? this.getCategoryById(categoryKindOf(kind), targetSpec.directId)
                  : await ensureCategoryPath(categoryKindOf(kind), targetSpec.path, targetSpec.parentId);
                if (!target) throw new Error('Не найдена категория назначения для ' + kind + '.');
                categoryCache.set(cacheKey, target);
              }
              const duplicate=itemArray(kind).find(entry =>
                (oldId && entry.id === oldId) ||
                (String(entry.categoryId || '') === String(target.id) &&
                  String(entry.name || entry.label || '').toLocaleLowerCase() === oldName.toLocaleLowerCase())
              );
              if (duplicate && duplicateRule==='skip') {
                this.plugin.userData=itemBefore;
                categoryCache.clear();
                skipped++;
                progressModal.update(i+1,candidates.length,'Пропуск дубликата: '+oldName);
                continue;
              }
              // The classified item (item.palette) is the root element; for an
              // esds-palette export payload.background is only a dependency and
              // must not be mistaken for the imported item (P0 regression).
              const payload=clone(item.data), imported=clone(item.palette);
              if(kind==='background') { imported.group=target.name; imported.category=target.name; imported.categoryId=target.id; payload.background=imported; }
              else { imported.category=target.name; imported.categoryId=target.id; payload.palette=imported; }
              if(duplicate && duplicateRule==='replace' && kind==='background') {
                const replacement={...clone(imported),id:duplicate.id,name:oldName,label:oldName,group:target.name,category:target.name,categoryId:target.id,createdAt:duplicate.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString(),source:'user',dark:imported.dark||imported.light,textColor:imported.textColor||'#302d31',darkTextColor:imported.darkTextColor||'#e9eaf0'};
                const list=this.plugin.userData.backgrounds||[];
                const idx=list.findIndex(entry=>entry.id===duplicate.id);
                if(idx>=0)list[idx]=replacement;
                if(this.selectedBackground && this.selectedBackground.id===duplicate.id) this.selectedBackground=replacement;
                const categoryPath=[];let categoryNode=this.getCategoryById(categoryKindOf(kind),target.id);let categoryGuard=0;while(categoryNode&&categoryGuard++<32){categoryPath.unshift(categoryNode.name);categoryNode=categoryNode.parentId?this.getCategoryById(categoryKindOf(kind),categoryNode.parentId):null;}
                verificationTargets.push({kind,id:String(replacement.id),name:String(replacement.name||replacement.label||oldName),category:target.name,categoryId:target.id,categoryPath:categoryPath.join('/')});
                
                this.plugin.refreshGeneratedStyles(); replaced++;
              } else {
                if(duplicate && duplicateRule==='replace' && kind==='palette') {
                  imported.id=duplicate.id; imported.name=duplicate.name; imported.category=target.name; imported.categoryId=target.id;
                  // Keep the existing record so importJson can preserve the palette-owned asset ID.
                } else if(duplicate) {
                  const names=itemArray(kind).map(entry=>entry.name||entry.label||'');
                  const finalName=esdsUniqueName(oldName,names,100);
                  imported.name=finalName; imported.label=finalName;
                  imported.id=esdsUniqueId((kind==='background'?'bg-custom-':'user-')+slugify(finalName),itemArray(kind).map(entry=>entry.id).filter(Boolean));
                }
                await this.importJson(kind,payload,{batch:true, backgroundDependencyPolicy: kind==='palette' ? 'palette-embedded' : undefined});
                const verifiedItem=itemArray(kind).find(entry=>String(entry.name || entry.label || '')===String(imported.name || imported.label || oldName) && String(entry.categoryId || '') === String(target.id));
                if(!verifiedItem) throw new Error('Импорт не добавил элемент в целевую категорию: '+oldName);
                if(duplicate && duplicateRule==='replace' && kind==='palette') verifiedItem.id=duplicate.id;
                const verifiedCategory=this.getCategoryById(categoryKindOf(kind),target.id) || this.getCategories(categoryKindOf(kind)).find(cat=>cat.name===target.name);
                const verifiedPath=[];let pathNode=verifiedCategory;let pathGuard=0;
                while(pathNode && pathGuard++<32){verifiedPath.unshift(pathNode.name);pathNode=pathNode.parentId?this.getCategoryById(categoryKindOf(kind),pathNode.parentId):null;}
                verifiedItem.categoryId=target.id;
                verificationTargets.push({kind,id:String(verifiedItem.id || ''),name:String(verifiedItem.name || verifiedItem.label || oldName),category:target.name,categoryId:target.id,categoryPath:verifiedPath.join('/')});
                if (kind === 'palette' && verifiedItem.backgroundAsset) embeddedDependenciesSaved++;
                if(duplicate && duplicateRule==='replace') replaced++;
              }
              successes++;
            } catch(error) {
              this.plugin.userData=itemBefore;
              categoryCache.clear();
              errors.push({file:item.source,stage:'Запись',reason:error.message||'Ошибка импорта'});
            }
            progressModal.update(i+1,candidates.length,(kind==='background'?'Фон: ':'Палитра: ')+oldName);
          }
          if (cancelled) {
            this.plugin.userData = before;
            categoryCache.clear();
            verificationTargets.length = 0;
            skipped += successes;
            successes = 0;
            replaced = 0;
            this.plugin.refreshGeneratedStyles();
          } else if (successes > 0) {
            const saved = await this.plugin.saveUserLibrary();
            if (saved === false) throw new Error('Не удалось сохранить импортированные элементы. Выполнен откат изменений.');
            // Read the persisted plugin data back before reporting success.
            const persistedRaw = await this.plugin.loadData();
            const persisted = ensureLibraryShape(persistedRaw);
            const missing = [];
            verificationTargets.forEach(target => {
              const categoryKind = target.kind === 'background' ? 'backgrounds' : 'palettes';
              const categories = persisted.categories && persisted.categories[categoryKind] || [];
              const pathParts = String(target.categoryPath || target.category || '').split('/').map(part => part.trim()).filter(Boolean);
              let parentId = '';
              for (const part of pathParts) {
                const node = categories.find(cat => cat.name === part && (parentId ? cat.parentId === parentId : !(cat.parentId || '')));
                if (!node) { missing.push('Категория: ' + target.category); break; }
                parentId = node.id;
              }
              const items = target.kind === 'background' ? (persisted.backgrounds || []) : (persisted.palettes || []);
              const itemCategory = target.kind === 'background' ? (item => item.group || item.category || '') : (item => item.category || '');
              if (!items.some(item => String(item.id || '') === target.id
                && String(item.name || item.label || '') === target.name
                && itemCategory(item) === pathParts[pathParts.length - 1]
                && String(item.categoryId || '') === String(target.categoryId || '')
              )) missing.push('Элемент: ' + target.name + ' · категория ' + target.category + ' · ID ' + target.id);
            });
            if (missing.length) throw new Error('Проверка сохранения ZIP-импорта не пройдена: ' + missing.slice(0,8).join('; '));
            this.plugin.refreshGeneratedStyles();
            const containsPalettes = candidates.some(item => item.kind === 'palette');
            this.activeView='studio'; this.activeSection=containsPalettes ? 'palette' : 'backgrounds';
            this.paletteSearchText = '';
            this.bulkPaletteSelection.clear();
            const paletteTargets = verificationTargets.filter(target => target.kind === 'palette');
            const finalPaletteIds = [...new Set(paletteTargets.map(target => String(target.categoryId || '')))].filter(id => id && this.getCategoryById('palettes', id));
            const backgroundTargets = verificationTargets.filter(target => target.kind === 'background');
            const finalBackgroundIds = [...new Set(backgroundTargets.map(target => String(target.categoryId || '')))].filter(id => id && this.getCategoryById('backgrounds', id));
            if (containsPalettes && finalPaletteIds.length) {
              // Open the category that actually holds the imported palettes: the single
              // final target, or the nearest common ancestor for several targets.
              const openId = finalPaletteIds.length === 1 ? finalPaletteIds[0] : esdsCommonAncestorId(this.getCategories('palettes'), finalPaletteIds);
              this.paletteCategoryId = openId || null;
              this.paletteCategory = openId ? (this.getCategoryById('palettes', openId)?.name || destination) : null;
            } else {
              this.paletteCategoryId = containsPalettes ? destinationCategoryId : null;
              this.paletteCategory = containsPalettes ? (this.getCategoryById('palettes',destinationCategoryId)?.name||destination) : null;
            }
            if (backgroundTargets.length && finalBackgroundIds.length) {
              const openBgId = finalBackgroundIds.length === 1 ? finalBackgroundIds[0] : esdsCommonAncestorId(this.getCategories('backgrounds'), finalBackgroundIds);
              if (openBgId) { this.backgroundCategoryId = openBgId; this.backgroundCategory = this.getCategoryById('backgrounds', openBgId)?.name || null; }
            }
            this.render();
          }
          report={successes,skipped,errors,invalid,unknownFiles,replaced,cancelled,total:candidates.length,destination,durationMs:Date.now()-importStartedAt};
        } catch(error) {
          this.plugin.userData=before;
          try {
            const restored = await this.plugin.saveUserLibrary();
            if (restored === false) this.plugin._libraryWriteBlocked = true;
            this.plugin.refreshGeneratedStyles();
          } catch (rollbackError) {
            this.plugin._libraryWriteBlocked = true;
            console.error('ESDS ZIP import rollback could not be verified:', rollbackError);
          }
          throw error;
        } finally { progressModal.close(); }
        const durationText='';
        const studio=this;
        const reportModal=new class extends Modal {
          onOpen(){
            const root=this.contentEl;
            const renderReport=()=>{
              root.empty();
              const importableCandidates=candidates.filter(item => item.kind !== 'background').length;
              const partial=!cancelled&&successes<importableCandidates;
              root.createEl('h2',{text:cancelled?'Импорт отменён':(partial?'Импорт завершён частично':'Импорт завершён')});
              root.createEl('p',{text:'Успешно: '+successes+' · пропущено: '+skipped+' · ошибок: '+(errors.length+invalid.length)+' · неизвестных форматов: '+unknownFiles.length+' · заменено: '+replaced});
              root.createEl('p',{text:'Встроенных фонов палитр: '+embeddedDependenciesSaved+' · самостоятельных фонов не добавлено в «Фоны заметки»: '+skippedStandaloneBackgrounds});
              root.createEl('p',{text:'Длительность: '+Math.max(0,Math.round((report&&report.durationMs||Date.now()-importStartedAt)/1000))+' сек. · импортировано элементов: '+candidates.length});
              if(errors.length||invalid.length||unknownFiles.length){
                const details=root.createEl('details');details.createEl('summary',{text:'Журнал ошибок и форматов ('+(errors.length+invalid.length+unknownFiles.length)+')'});
                [...invalid,...errors].slice(0,100).forEach(e=>details.createEl('p',{text:(e.file||'Файл')+' · '+(e.stage||'Проверка')+' · '+e.reason}));
                unknownFiles.slice(0,100).forEach(name=>details.createEl('p',{text:name+' · неизвестный формат, пропущен'}));
              }
              const pathCounts=new Map();
              verificationTargets.forEach(target => {
                const path=String(target.categoryPath||target.category||'');
                if (!path) return;
                const key=target.kind+':'+path;
                const entry=pathCounts.get(key)||{kind:target.kind,path,categoryId:String(target.categoryId||''),count:0};
                entry.count++; pathCounts.set(key,entry);
              });
              if (pathCounts.size) {
                root.createEl('p',{text:'Места сохранения:'});
                const paths=root.createDiv({ cls: 'esds-zip-import-paths' });
                [...pathCounts.values()].sort((a,b)=>b.count-a.count).forEach(entry => {
                  const row=paths.createDiv({ cls: 'esds-zip-import-path-row' });
                  row.createEl('span',{text:(entry.kind==='background'?'Фоны · ':'Палитры · ')+entry.path+' · '+entry.count});
                  const open=row.createEl('button',{text:'Открыть',attr:{type:'button','data-esds-action':'zip.report.open-path'}});
                  open.addEventListener('click',()=>{
                    const categoryKind = entry.kind==='background' ? 'backgrounds' : 'palettes';
                    if (!studio.getCategoryById(categoryKind, entry.categoryId)) { new Notice('Категория больше не существует.'); return; }
                    if (entry.kind==='background') { studio.backgroundCategoryId=entry.categoryId; studio.backgroundCategory=entry.path.split('/').filter(Boolean).pop()||null; studio.activeView='studio'; studio.activeSection='backgrounds'; }
                    else { studio.paletteCategoryId=entry.categoryId; studio.paletteCategory=entry.path.split('/').filter(Boolean).pop()||null; studio.activeView='studio'; studio.activeSection='palette'; }
                    studio.bulkPaletteSelection && studio.bulkPaletteSelection.clear();
                    studio.render();
                    this.close();
                  });
                });
              }
              const actions=root.createDiv();
              const retryCandidates = candidates.filter(item => errors.some(error => error.file === item.source && error.stage === 'Запись'));
              if (retryCandidates.length) {
                const retry = actions.createEl('button', { text: 'Повторить ошибки (' + retryCandidates.length + ')', attr: { type: 'button', 'data-esds-action': 'zip.report.retry' } });
                retry.addEventListener('click', async () => {
                  retry.disabled = true;
                  retry.textContent = 'Повтор…';
                  if (!(await studio.plugin.refreshLibraryFromDisk())) {
                    retry.disabled = false;
                    retry.textContent = 'Повторить ошибки (' + retryCandidates.length + ')';
                    renderReport();
                    return;
                  }
                  const retryBefore = clone(studio.plugin.userData);
                  const retryTargets = [];
                  const retriedSources = [];
                  let retried = 0;
                  for (const item of retryCandidates) {
                    const oneBefore = clone(studio.plugin.userData);
                    try {
                      const kind = item.kind || 'palette';
                      if (kind === 'background') { skippedStandaloneBackgrounds++; continue; }
                      const categoryKind = kind === 'background' ? 'backgrounds' : 'palettes';
                      const importedCategoryPath = esdsNormalizeZipCategoryPath(item.category, destinationPath, String(destinationPath || '').split('/').pop());
                      let targetSpec;
                      if (kind === 'background' || !destinationCategoryId) {
                        targetSpec = { path: [destinationPath, importedCategoryPath].filter(Boolean).join('/'), parentId: '' };
                      } else {
                        const destinationKey = String(destinationPath || '').split('/').pop().trim().toLocaleLowerCase();
                        const pathSegments = importedCategoryPath.split('/').map(part => part.trim()).filter(Boolean);
                        const relativePath = pathSegments.length && destinationKey && pathSegments[0].toLocaleLowerCase() === destinationKey
                          ? pathSegments.slice(1).join('/')
                          : importedCategoryPath;
                        targetSpec = relativePath
                          ? { path: relativePath, parentId: destinationCategoryId }
                          : { directId: destinationCategoryId, path: destinationPath, parentId: '' };
                      }
                      const target = targetSpec.directId
                        ? studio.getCategoryById(categoryKind, targetSpec.directId)
                        : await ensureCategoryPath(categoryKind, targetSpec.path, targetSpec.parentId);
                      if (!target) throw new Error('Не найдена категория назначения для повтора.');
                      const payload = clone(item.data);
                      const raw = clone(item.palette);
                      const originalName = String(raw.name || raw.label || 'Imported item');
                      if (kind === 'background') {
                        raw.group = target.name; raw.category = target.name; raw.categoryId = target.id; payload.background = raw;
                      } else {
                        raw.category = target.name; raw.categoryId = target.id; payload.palette = raw;
                      }
                      const beforeIds = new Set((kind === 'background' ? oneBefore.backgrounds : oneBefore.palettes).map(entry => String(entry.id || '')));
                      await studio.importJson(kind, payload, { batch: true, backgroundDependencyPolicy: kind === 'palette' ? 'palette-embedded' : undefined });
                      const afterItems = kind === 'background' ? (studio.plugin.userData.backgrounds || []) : (studio.plugin.userData.palettes || []);
                      const inserted = afterItems.find(entry =>
                        String(entry.categoryId || '') === String(target.id) &&
                        (!beforeIds.has(String(entry.id || '')) || String(entry.name || entry.label || '') === originalName)
                      );
                      if (!inserted) throw new Error('Не найден элемент с categoryId после повторного импорта.');
                      retryTargets.push({ kind, id: String(inserted.id), name: String(inserted.name || inserted.label || ''), categoryId: String(target.id) });
                      retriedSources.push(item.source);
                      retried++;
                    } catch (error) {
                      studio.plugin.userData = oneBefore;
                      console.warn('ZIP retry failed', item.source, error);
                    }
                  }
                  if (retried) {
                    const saved = await studio.plugin.saveUserLibrary();
                    if (saved === false) {
                      studio.plugin.userData = retryBefore;
                      retried = 0;
                      new Notice('Повтор не сохранён; восстановлено прежнее состояние.');
                    } else {
                      try {
                        const persisted = ensureLibraryShape(await studio.plugin.loadData());
                        const missing = retryTargets.filter(target => {
                          const items = target.kind === 'background' ? (persisted.backgrounds || []) : (persisted.palettes || []);
                          return !items.some(entry => String(entry.id || '') === target.id &&
                            String(entry.categoryId || '') === target.categoryId &&
                            String(entry.name || entry.label || '') === target.name);
                        });
                        if (missing.length) throw new Error('После записи не найдены ID: ' + missing.map(target => target.id).join(', '));
                        studio.plugin.refreshGeneratedStyles();
                        studio.render();
                        errors.splice(0, errors.length, ...errors.filter(error => !retriedSources.includes(error.file)));
                        successes += retried;
                        report.successes = successes;
                        report.errors = errors;
                        report.durationMs = Date.now() - importStartedAt;
                        new Notice('Повторно импортировано: ' + retried);
                      } catch (verifyError) {
                        studio.plugin.userData = retryBefore;
                        const rollbackSaved = await studio.plugin.saveUserLibrary();
                        if (!rollbackSaved) studio.plugin._libraryWriteBlocked = true;
                        retried = 0;
                        new Notice('Повтор не прошёл проверку сохранения: ' + (verifyError.message || 'ошибка') + '. Изменения отменены.');
                      }
                    }
                  }
                  renderReport();
                  retry.disabled = false;
                  retry.textContent = 'Повторить ошибки (' + retryCandidates.length + ')';
                });
              }

              actions.createEl('button',{text:'Закрыть',attr:{type:'button','data-esds-action':'modal.close'}}).addEventListener('click',()=>this.close());
              actions.createEl('button',{text:'Копировать отчёт',attr:{type:'button','data-esds-action':'zip.report.copy'}}).addEventListener('click',async()=>{const ok=await esdsCopyToClipboard(JSON.stringify(report,null,2));new Notice(ok?'Отчёт скопирован.':'Не удалось скопировать отчёт. Сохраните его файлом.');});
            };
            renderReport();
          }
        }(this.app);
        reportModal.open();

        this.paletteCategoryId=destinationCategoryId;this.paletteCategory=this.getCategoryById('palettes',destinationCategoryId)?.name||destination;this.activeView='studio';this.activeSection='palette';this.render();
      } catch(error) {
        console.error('ESDS ZIP import failed:',error);
        new Notice('ZIP импорт не выполнен: '+(error.message||'неизвестная ошибка'));
      } finally { input.remove(); }
    });
    input.click();
  }
  async exportPaletteCategoryZip(categoryId = null) {
    const studio = this;
    const all = this.allPalettes();
    if (!all.length) { new Notice('В библиотеке пока нет палитр для экспорта.'); return; }
    const selectedCategory = categoryId ? this.getCategoryById('palettes', categoryId) : null;
    if (categoryId && !selectedCategory) { new Notice('Категория уже отсутствует. Обновите каталог и повторите экспорт.'); return; }
    const scopeIds = categoryId ? this.categoryDescendantIds('palettes', categoryId) : null;
    const scopedItems = all.filter(item => !scopeIds || scopeIds.has(this.categoryIdForItem('palettes', item)));
    const selectedIds = await new Promise(resolve => {
      let completed = false;
      const selected = new Set(scopedItems.map(item => item.id));
      const modal = new class extends Modal {
        constructor(app) { super(app); }
        finish(value) { if (completed) return; completed = true; this.close(); resolve(value); }
        onOpen() { this.modalEl.addClass('esds-zip-export-modal'); this.contentEl.addClass('esds-zip-export-content'); this.renderPicker(); }
        onClose() { this.contentEl.empty(); if (!completed) { completed = true; resolve(null); } }
        renderPicker() {
          const root = this.contentEl; root.empty();
          root.createEl('h2', { text: 'Экспорт палитр в ZIP' });
          root.createEl('p', { text: selectedCategory
            ? 'Экспорт категории «' + selectedCategory.name + '» и её подкатегорий. Отметьте нужные элементы.'
            : 'Отметьте палитры, которые попадут в ZIP-файл.' });
          const toolbar = root.createDiv({ cls: 'esds-zip-export-toolbar' });
          const count = toolbar.createEl('span', { cls: 'esds-zip-export-count' });
          const updateCount = () => { count.textContent = 'Выбрано: ' + selected.size + ' из ' + scopedItems.length; };
          toolbar.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Выбрать всё', attr: { type: 'button', 'data-esds-action': 'export.select-all' } })
            .addEventListener('click', () => { scopedItems.forEach(item => selected.add(item.id)); this.renderPicker(); });
          toolbar.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Снять выбор', attr: { type: 'button', 'data-esds-action': 'export.clear' } })
            .addEventListener('click', () => { selected.clear(); this.renderPicker(); });
          updateCount();
          const list = root.createDiv({ cls: 'esds-zip-export-list' });
          const groups = new Map();
          scopedItems.forEach(item => {
            const itemCategoryId = studio.categoryIdForItem('palettes', item);
            const categoryPath = studio.categoryPath('palettes', itemCategoryId).join(' / ') || 'Мои палитры';
            if (!groups.has(categoryPath)) groups.set(categoryPath, []);
            groups.get(categoryPath).push(item);
          });
          [...groups.entries()].forEach(([path, items]) => {
            const section = list.createDiv({ cls: 'esds-zip-export-group' });
            section.createEl('strong', { text: path });
            items.forEach(item => {
              const row = section.createEl('label', { cls: 'esds-zip-export-row' + (selected.has(item.id) ? ' is-selected' : '') });
              const checkbox = row.createEl('input', { attr: { type: 'checkbox' } });
              checkbox.checked = selected.has(item.id);
              row.createSpan({ cls: 'esds-zip-export-label', text: item.name || item.id });
              checkbox.addEventListener('change', () => { if (checkbox.checked) selected.add(item.id); else selected.delete(item.id); row.classList.toggle('is-selected', checkbox.checked); updateCount(); });
            });
          });
          const actions = root.createDiv({ cls: 'esds-zip-export-actions' });
          actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Отмена', attr: { type: 'button', 'data-esds-action': 'modal.cancel' } })
            .addEventListener('click', () => this.finish(null));
          const exportBtn = actions.createEl('button', { cls: 'esds-button esds-primary esds-btn-teal', text: 'Экспортировать выбранные', attr: { type: 'button', 'data-esds-action': 'export.selected' } });
          exportBtn.disabled = selected.size === 0;
          exportBtn.addEventListener('click', () => this.finish([...selected]));
        }
      }(this.app);
      modal.open();
    });
    if (!selectedIds || !selectedIds.length) return;
    const selectedSet = new Set(selectedIds);
    const items = scopedItems.filter(item => selectedSet.has(item.id));
    if (!items.length) { new Notice('Не выбраны палитры для экспорта.'); return; }
    const categories = [...new Set(items.map(item => this.categoryPath('palettes', this.categoryIdForItem('palettes', item)).join(' / ')))];
    const files = this.buildExportFiles('palette', items, {
      name: categories.length === 1 ? categories[0] : 'Выбранные палитры',
      categories,
      paletteCount: items.length
    });
    await this.saveZipArchive(files, 'palettes-' + items.length, 'палитр: ' + items.length);
  }


  buildExportPayload(itemKind, item) {
    if (itemKind === 'palette') {
      const palette = normalizeSingleModePalette(item);
      const payload = { schemaVersion: 5, type: 'esds-palette', palette };
      const background = palette.backgroundAsset || this.findBackground(palette.defaultBackground);
      if (palette.backgroundAsset) delete palette.backgroundAsset;
      const blockStyle = this.findBlockStyle(palette.defaultBlocks);
      // Built-in backgrounds ship with styles.css; custom/embedded dependencies travel with the palette export.
      if (background && (background.source === 'user' || background.source === 'embedded' || background.embedded === true) && background.light) payload.background = clone(background);
      if (blockStyle) payload.blockStyle = clone(normalizeBlockStyle(blockStyle));
      return payload;
    }
    if (itemKind === 'background') return { schemaVersion: 2, type: 'esds-background', background: clone(item) };
    return { schemaVersion: 2, type: 'esds-block-style', blockStyle: normalizeBlockStyle(clone(item)) };
  }
  buildExportFiles(itemKind, items, manifest = {}) {
    const encoder = new TextEncoder();
    const files = items.map((item, index) => ({
      name: `${String(index + 1).padStart(3, '0')}-${slugify(item.category || item.group || 'item')}-${slugify(item.name || item.label || item.id)}.json`,
      data: encoder.encode(JSON.stringify(this.buildExportPayload(itemKind, item), null, 2))
    }));
    const categories = [...new Set(items.map(item => String(item.category || item.group || '').trim()).filter(Boolean))];
    files.push({ name: 'collection-manifest.json', data: encoder.encode(JSON.stringify({
      type: itemKind === 'palette' ? 'esds-palette-collection' : 'esds-export-collection',
      kind: itemKind,
      name: categories.length === 1 ? categories[0] : 'Выбранные элементы',
      categories,
      exportedAt: new Date().toISOString(),
      itemCount: items.length,
      ...manifest
    }, null, 2)) });
    return files;
  }
  async saveZipArchive(files, baseName, countLabel = '') {
    const encoder = new TextEncoder();
    const crc32 = data => {
      let crc = -1;
      for (const byte of data) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
      return (crc ^ -1) >>> 0;
    };
    const chunks = [], central = []; let offset = 0;
    const push16 = (arr, value) => { arr.push(value & 255, (value >>> 8) & 255); };
    const push32 = (arr, value) => { arr.push(value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255); };
    for (const file of files) {
      const name = encoder.encode(file.name), data = file.data, crc = crc32(data);
      const local = []; push32(local, 0x04034b50); push16(local, 20); push16(local, 0); push16(local, 0); push16(local, 0); push16(local, 0); push32(local, crc); push32(local, data.length); push32(local, data.length); push16(local, name.length); push16(local, 0);
      chunks.push(new Uint8Array([...local, ...name, ...data]));
      const c = []; push32(c, 0x02014b50); push16(c, 20); push16(c, 20); push16(c, 0); push16(c, 0); push16(c, 0); push16(c, 0); push32(c, crc); push32(c, data.length); push32(c, data.length); push16(c, name.length); push16(c, 0); push16(c, 0); push16(c, 0); push16(c, 0); push32(c, 0); push32(c, offset);
      central.push(new Uint8Array([...c, ...name])); offset += local.length + name.length + data.length;
    }
    const centralLength = central.reduce((sum, chunk) => sum + chunk.length, 0);
    const end = []; push32(end, 0x06054b50); push16(end, 0); push16(end, 0); push16(end, files.length); push16(end, files.length); push32(end, centralLength); push32(end, offset); push16(end, 0);
    const archive = new Uint8Array(offset + centralLength + end.length); let cursor = 0;
    for (const chunk of [...chunks, ...central, new Uint8Array(end)]) { archive.set(chunk, cursor); cursor += chunk.length; }
    try {
      const adapter = this.app.vault.adapter, folder = 'ESDS Exports';
      if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
      const path = `${folder}/${baseName}-${Date.now()}.zip`;
      await adapter.writeBinary(path, archive.buffer);
      new Notice(`ZIP сохранён: ${path}${countLabel ? ' · ' + countLabel : ''}`);
      return path;
    } catch (error) { console.error(error); new Notice('Не удалось сохранить ZIP-архив.'); return null; }
  }
  async exportBulkZip(itemKind, items) {
    if (!items.length) { new Notice('Ничего не выбрано для экспорта.'); return; }
    const files = this.buildExportFiles(itemKind, items);
    await this.saveZipArchive(files, `esds-${itemKind}-${items.length}`, `элементов: ${items.length}`);
  }
  async exportBulkJson(itemKind, items) {
    if (!items.length) { new Notice('Ничего не выбрано для экспорта.'); return; }
    try {
      const payload = { schemaVersion: LIBRARY_SCHEMA, type: 'esds-export', kind: itemKind, exportedAt: new Date().toISOString(), items: items.map(item => this.buildExportPayload(itemKind, item)) };
      const adapter = this.app.vault.adapter, folder = 'ESDS Exports';
      if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
      const path = `${folder}/esds-export-${itemKind}-${items.length}-${Date.now()}.json`;
      await adapter.write(path, JSON.stringify(payload, null, 2));
      new Notice(`JSON сохранён: ${path} · элементов: ${items.length}`);
    } catch (error) { console.error(error); new Notice('Не удалось сохранить JSON-файл экспорта.'); }
  }
  async importBulkExport(data) {
    if (!(await this.plugin.refreshLibraryFromDisk())) return;
    const items = (data.items || []).filter(item => item && typeof item === 'object');
    if (!items.length) { new Notice('В файле экспорта нет элементов.'); return; }
    if (!confirm('Импортировать ' + items.length + ' элементов? Совпадающие названия будут автоматически переименованы. Все корректные элементы будут сохранены.')) return;
    const names = { palette: this.allPalettes().map(x => x.name), background: this.allBackgrounds().map(x => x.name || x.label), blockStyle: this.allBlockStyles().map(x => x.name) };
    let added = 0, renamed = 0, failed = 0;
    const before = clone(this.plugin.userData);
    for (const source of items) {
      const itemBefore = clone(this.plugin.userData);
      try {
        const payload = clone(source);
        const kind = payload.type === 'esds-background' ? 'background' : payload.type === 'esds-block-style' ? 'blockStyle' : 'palette';
        const key = kind === 'palette' ? 'palette' : kind === 'background' ? 'background' : 'blockStyle';
        const item = payload[key] || (kind === 'blockStyle' ? payload.style : payload);
        if (!item || typeof item !== 'object') throw new Error('В элементе отсутствуют данные.');
        const oldName = String(item.name || item.label || item.id || 'Импортированный элемент').trim();
        const finalName = esdsUniqueName(oldName, names[kind], kind === 'palette' ? 100 : 120);
        if (finalName !== oldName) renamed++;
        if (item.name || kind !== 'background') item.name = finalName;
        if (item.label || kind === 'background') item.label = finalName;
        names[kind].push(finalName);
        if (payload[key]) payload[key] = item;
        else if (kind === 'blockStyle' && payload.style) payload.style = item;
        else Object.assign(payload, item);
        await this.importJson(kind, payload, { batch: true });
        added++;
      } catch (error) {
        this.plugin.userData = itemBefore;
        failed++;
        console.warn('ESDS bulk import item failed:', error);
      }
    }
    if (!added) {
      this.plugin.userData = before;
      throw new Error('Не удалось импортировать элементы: ' + failed + '. Проверьте формат файла.');
    }
    const saved = await this.plugin.saveUserLibrary();
    if (saved === false) {
      this.plugin.userData = before;
      this.plugin.refreshGeneratedStyles();
      throw new Error('Пакетный импорт не сохранён. Исходная библиотека восстановлена.');
    }
    this.plugin.refreshGeneratedStyles();
    this.render();
    new Notice('Импорт завершён: добавлено ' + added + ', автоматически переименовано ' + renamed + ', ошибок ' + failed + '. Дубликаты не пропускались.');
  }

  pickJson(kind) {
    const input = this.contentEl.createEl('input', { attr: { type: 'file', accept: '.json,.esds-theme.json,application/json', ...(kind === 'palette' ? { multiple: 'multiple' } : {}) } });
    input.style.display = 'none';
    input.addEventListener('change', async () => {
      const files = input.files ? Array.from(input.files) : [];
      if (!files.length) { input.remove(); return; }
      try {
        if (kind === 'palette') {
          if (!(await this.plugin.refreshLibraryFromDisk())) return;
          const parsedItems = [], errors = [];
          for (const file of files) {
            try {
              const data = JSON.parse(await file.text());
              const palette = normalizeSingleModePalette(data && data.palette ? data.palette : data);
              if (!palette || typeof palette !== 'object' || Array.isArray(palette) || !palette.name) throw new Error('в JSON отсутствует название палитры');
              if (!palette.roles || !ROLE_KEYS.every(key => isHexColor(palette.roles[key]))) throw new Error('неполные или неверные цветовые роли палитры ESDS');
              const schema = Number(data.schemaVersion || 1);
              if (!Number.isInteger(schema) || schema < 1 || schema > 5) throw new Error('версия формата палитры не поддерживается');
              parsedItems.push({ data, palette, fileName: file.name });
            } catch (error) { errors.push(file.name + ': ' + (error.message || 'ошибка JSON')); }
          }
          if (!parsedItems.length) throw new Error('Не найдено корректных JSON-палитр ESDS. ' + errors.slice(0, 3).join('; '));
          const suggested = parsedItems.length === 1
            ? String(parsedItems[0].palette.category || parsedItems[0].palette.name).trim()
            : 'Импортированные палитры';
          const choice = await this.choosePaletteCategory({
            title: parsedItems.length === 1 ? 'Импорт одной палитры' : 'Импорт нескольких палитр',
            description: 'Выберите существующую категорию или создайте новую.',
            summary: 'Корректных палитр: ' + parsedItems.length + (errors.length ? ' · пропущено файлов: ' + errors.length : ''),
            suggestedName: suggested,
            categories: this.getCategories('palettes')
          });
          if (!choice) return;
          const existingNames = this.allPalettes().map(item => item.name || '');
          const renamed = [];
          parsedItems.forEach(item => {
            const oldName = String(item.palette.name || 'Импортированная палитра').trim();
            const existingPalette = (this.plugin.userData.palettes || []).find(existing =>
              existing.id === item.palette.id ||
              String(existing.name || '').toLocaleLowerCase() === oldName.toLocaleLowerCase()
            );
            const finalName = existingPalette ? existingPalette.name : esdsUniqueName(oldName, existingNames, 100);
            if (!existingPalette && finalName !== oldName) renamed.push(finalName);
            item.palette.name = finalName;
            if (!existingPalette) existingNames.push(finalName);
          });
          if (!confirm('Добавить или обновить ' + parsedItems.length + ' палитр в категории «' + choice.name + '»? Новые совпадающие названия будут автоматически переименованы.')) return;
          const before = clone(this.plugin.userData);
          try {
            const destination = choice.categoryId
              ? this.getCategoryById('palettes', choice.categoryId)
              : await this.ensurePaletteCategory(choice.name);
            if (!destination) throw new Error('Категория назначения больше не существует.');
            for (const item of parsedItems) {
              const payload = clone(item.data), palette = payload.palette || payload;
              palette.categoryId = destination.id;
              palette.category = destination.name;
              if (payload.palette) payload.palette = palette;
              else Object.assign(payload, palette);
              await this.importJson('palette', payload, { batch: true });
            }
            const saved = await this.plugin.saveUserLibrary();
            if (saved === false) throw new Error('Пакетный импорт не сохранён.');
            new Notice('Импорт завершён: добавлено ' + parsedItems.length + ', автоматически переименовано ' + renamed.length + ', ошибок файлов ' + errors.length + '.');
            if (errors.length) console.warn('ESDS multi-file import: skipped files', errors);
            this.paletteCategoryId = destination.id; this.paletteCategory = destination.name;
            this.activeView = 'studio'; this.activeSection = 'palette'; this.render();
          } catch (error) {
            this.plugin.userData = before;
            const restored = await this.plugin.saveUserLibrary();
            if (!restored) this.plugin._libraryWriteBlocked = true;
            this.plugin.refreshGeneratedStyles();
            throw error;
          }
          return;
        }
        if (!(await this.plugin.refreshLibraryFromDisk())) return;
        const data = JSON.parse(await files[0].text());
        if (data && data.type === 'esds-export' && Array.isArray(data.items)) { await this.importBulkExport(data); return; }
        await this.importJson(kind, data);
      } catch (error) {
        console.error('ESDS import failed:', error);
        new Notice(error && error.message ? `Импорт не выполнен: ${error.message}` : 'Не удалось импортировать файл. Проверь формат JSON.');
      } finally { input.remove(); }
    });
    input.click();
  }
  async exportThemePack() {
    try {
      const palette = normalizeSingleModePalette(this.selectedPalette);
      const background = clone(this.selectedBackground);
      const blockStyle = clone(normalizeBlockStyle(this.selectedBlocks));
      // Store the currently selected pairing, not merely the palette's old defaults.
      palette.defaultBackground = background.id;
      palette.defaultBlocks = blockStyle.id;
      const pack = {
        schemaVersion: THEME_PACK_SCHEMA_VERSION,
        type: 'esds-theme-pack',
        plugin: 'english-study-design-studio',
        exportedAt: new Date().toISOString(),
        name: `${palette.name} — дизайнерский набор`,
        description: 'Полный набор: цветовая палитра, фон заметки и оформление информационных блоков.',
        frameSource: 'palette',
        items: { palette, background, blockStyle }
      };
      const adapter = this.app.vault.adapter;
      const folder = 'ESDS Exports';
      if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
      const fileName = `${slugify(palette.name || 'design-pack')}-${Date.now()}.esds-theme.json`;
      const path = `${folder}/${fileName}`;
      await adapter.write(path, JSON.stringify(pack, null, 2));
      new Notice(`Дизайнерский набор сохранён: ${path}`);
    } catch (error) {
      console.error('ESDS theme pack export failed:', error);
      new Notice('Не удалось экспортировать дизайнерский набор.');
    }
  }
  async importThemePack(input) {
    const pack = input && input.themePack ? input.themePack : input;
    if (!pack || typeof pack !== 'object' || Array.isArray(pack) || pack.type !== 'esds-theme-pack') {
      throw new Error('Это не файл дизайнерского набора ESDS.');
    }
    const schemaVersion = Number(pack.schemaVersion || 1);
    if (!Number.isInteger(schemaVersion) || schemaVersion < 1 || schemaVersion > THEME_PACK_SCHEMA_VERSION) {
      throw new Error('Версия дизайнерского набора не поддерживается.');
    }
    const items = pack.items && typeof pack.items === 'object' ? pack.items : pack;
    const rawPalette = normalizeSingleModePalette(items.palette);
    const rawBackground = items.background;
    const rawBlockStyle = items.blockStyle;
    if (!rawPalette || !rawBackground || !rawBlockStyle) {
      throw new Error('В наборе должны быть палитра, фон и стиль блоков.');
    }
    const roles = rawPalette.roles && typeof rawPalette.roles === 'object' ? rawPalette.roles : {};
    if (!rawPalette.name || !ROLE_KEYS.every(key => isHexColor(roles[key]))) {
      throw new Error('Палитра содержит неполные или недопустимые цветовые роли.');
    }
    const bgLight = rawBackground.light;
    const bgDark = rawBackground.dark || bgLight;
    if (!(rawBackground.name || rawBackground.label) || !safeCssBackground(bgLight) || !safeCssBackground(bgDark)) {
      throw new Error('Фон содержит недопустимое описание или CSS-значение.');
    }
    if (!rawBlockStyle.name && !rawBlockStyle.id) throw new Error('В наборе отсутствует название стиля блоков.');

    const uniqueName = (requested, allNames) => {
      const base = String(requested || 'Новый дизайн').trim().slice(0, 100) || 'Новый дизайн';
      if (!allNames.some(name => name.toLowerCase() === base.toLowerCase())) return base;
      let index = 2;
      let next = `${base} (${index})`;
      while (allNames.some(name => name.toLowerCase() === next.toLowerCase())) next = `${base} (${++index})`;
      return next;
    };
    const uniqueId = (prefix, name, occupied) => {
      const base = `${prefix}${slugify(name) || 'design'}`;
      let id = base;
      let index = 2;
      while (occupied.has(id)) id = `${base}-${index++}`;
      occupied.add(id);
      return id;
    };
    const now = new Date().toISOString();
    const paletteNames = this.allPalettes().map(item => item.name || '');
    const bgNames = this.allBackgrounds().map(item => item.name || item.label || '');
    const blockNames = this.allBlockStyles().map(item => item.name || '');
    const paletteName = uniqueName(rawPalette.name, paletteNames);
    const backgroundName = uniqueName(rawBackground.name || rawBackground.label, bgNames);
    const blockName = uniqueName(rawBlockStyle.name || 'Стиль блоков', blockNames);
    const paletteIds = new Set(this.allPalettes().map(item => item.id));
    const backgroundIds = new Set(this.allBackgrounds().map(item => item.id));
    const blockIds = new Set(this.allBlockStyles().map(item => item.id));
    const paletteId = uniqueId('user-', paletteName, paletteIds);
    const backgroundId = uniqueId('bg-custom-', backgroundName, backgroundIds);
    const blockStyleId = uniqueId('user-blocks-', blockName, blockIds);

    const background = {
      id: backgroundId,
      name: backgroundName,
      label: backgroundName,
      group: String(rawBackground.group || rawBackground.category || 'Мои фоны').slice(0, 80),
      light: bgLight,
      dark: bgDark,
      textColor: isHexColor(rawBackground.textColor) ? colorToHex(rawBackground.textColor) : '#302d31',
      darkTextColor: isHexColor(rawBackground.darkTextColor) ? colorToHex(rawBackground.darkTextColor) : '#e9eaf0',
      source: 'user', createdAt: now, updatedAt: now
    };
    const blockStyle = normalizeBlockStyle({ ...rawBlockStyle, id: blockStyleId, name: blockName, category: String(rawBlockStyle.category || 'Мои стили').slice(0, 80), source: 'user', createdAt: now, updatedAt: now });
    const cleanColorMap = (source, fallback) => Object.fromEntries(CALLOUT_KEYS.map(key => {
      const value = source && source[key];
      if (isHexColor(value)) return [key, colorToHex(value)];
      if (Array.isArray(value) && value.length === 3 && value.every(n => Number.isFinite(n) && n >= 0 && n <= 255)) return [key, value.map(n => Math.round(n))];
      return fallback && fallback[key] ? [key, clone(fallback[key])] : null;
    }).filter(Boolean));
    const palette = {
      id: paletteId,
      name: paletteName,
      mood: String(rawPalette.mood || 'Пользовательская дизайнерская палитра').slice(0, 120),
      description: String(rawPalette.description || pack.description || 'Импортированный дизайнерский набор.').slice(0, 500),
      category: String(rawPalette.category || 'Мои палитры').slice(0, 80),
      source: 'user',
      defaultBackground: backgroundId,
      defaultBlocks: blockStyleId,
      roles: Object.fromEntries(ROLE_KEYS.map(key => [key, colorToHex(roles[key])])),
      callouts: cleanColorMap(rawPalette.callouts, PALETTES[0].callouts),
      calloutFrames: rawPalette.calloutFrames && typeof rawPalette.calloutFrames === 'object' ? Object.fromEntries(CALLOUT_KEYS.map(key => { const frame = rawPalette.calloutFrames[key]; return frame && BLOCK_FRAME_PRESET_KEYS.includes(frame.preset) ? [key, { preset: frame.preset, width: Math.max(0, Math.min(8, Number.isFinite(Number(frame.width)) ? Number(frame.width) : 1.5)), radius: Math.max(0, Math.min(32, Number.isFinite(Number(frame.radius)) ? Number(frame.radius) : 10)) }] : null; }).filter(Boolean)) : undefined,
      ...Object.fromEntries(['calloutFills','calloutTexts','calloutBorders'].map(mapName => {
        const source = rawPalette[mapName];
        if (!source || typeof source !== 'object' || Array.isArray(source)) return [mapName, undefined];
        return [mapName, cleanColorMap(source, null)];
      }).filter(([, value]) => value && Object.keys(value).length)),
      swatches: Array.isArray(rawPalette.swatches) ? rawPalette.swatches.filter(isHexColor).slice(0, 8).map(colorToHex) : ROLE_KEYS.slice(0, 5).map(key => colorToHex(roles[key])),
      createdAt: now, updatedAt: now
    };

    const backgroundCategoryId = this.categoryIdForItem('backgrounds', { group: background.group, category: background.group });
    const backgroundCategory = this.getCategoryById('backgrounds', backgroundCategoryId);
    background.categoryId = backgroundCategoryId;
    background.group = backgroundCategory?.name || 'Мои фоны';
    background.category = background.group;
    const blockCategoryId = this.categoryIdForItem('blockStyles', blockStyle);
    const blockCategory = this.getCategoryById('blockStyles', blockCategoryId);
    blockStyle.categoryId = blockCategoryId;
    blockStyle.category = blockCategory?.name || 'Мои стили';
    const paletteCategoryId = this.categoryIdForItem('palettes', palette);
    const paletteCategory = this.getCategoryById('palettes', paletteCategoryId);
    palette.categoryId = paletteCategoryId;
    palette.category = paletteCategory?.name || 'Мои палитры';

    const saved = await this.plugin.mutateLibrary('Импорт дизайнерского набора', data => {
      if ((data.palettes || []).some(item => item.id === paletteId) ||
          (data.backgrounds || []).some(item => item.id === backgroundId) ||
          (data.blockStyles || []).some(item => item.id === blockStyleId)) {
        throw new Error('Один из элементов набора уже существует. Повторите импорт после обновления библиотеки.');
      }
      data.palettes.push(clone(palette));
      data.backgrounds.push(clone(background));
      data.blockStyles.push(clone(blockStyle));
      data.activeBlockStyleId = blockStyleId;
      data.frameSource = 'palette';
    }, { render: false });
    if (!saved) throw new Error('Не удалось сохранить библиотеку. Импорт дизайнерского набора отменён.');

    this.plugin.refreshGeneratedStyles();
    this.selectedPalette = palette;
    this.selectedBackground = background;
    this.selectedBlocks = blockStyle;
    this.frameSource = 'palette';
    this.backgroundOverridden = false;
    this.activeView = 'studio';
    this.activeSection = 'palette';
    this.render();
    new Notice(`Набор «${palette.name}» импортирован: палитра, фон и стиль блоков связаны между собой.`);
  }
  async importJson(kind, data, options = {}) {
    if (kind === 'themePack') return this.importThemePack(data);
    let previousBlockStyles = null;
    let importedBlockStyle = false;
    let previousPaletteState = null;
    if (kind === 'library') {
      let source = data && data.library ? data.library : data;
      if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('Library structure is invalid');
      if (Number(source.schemaVersion || 1) > LIBRARY_SCHEMA) throw new Error('Library version is newer than this plugin');
      source = { ...source, palettes: Array.isArray(source.palettes) ? source.palettes : [], backgrounds: Array.isArray(source.backgrounds) ? source.backgrounds : [], blockStyles: Array.isArray(source.blockStyles) ? source.blockStyles : [] };
      if (!confirm('Заменить текущую библиотеку импортируемой? Перед заменой желательно сохранить резервную копию.')) return;
      const restored = ensureLibraryShape(LibraryModel.migrateLibraryToV4(source, DEFAULT_CATEGORIES).data);
      const unique = (items, prefix) => {
        const used = new Set();
        return items.map((item, index) => {
          const copy = clone(item);
          let id = String(copy.id || `${prefix}-${index + 1}`);
          if (used.has(id)) id = `${id}-${Date.now().toString(36)}-${index}`;
          used.add(id); copy.id = id; copy.source = 'user'; return copy;
        });
      };
      restored.palettes = unique(restored.palettes, 'user-palette').map(normalizeSingleModePalette).filter(p => p.name && p.roles && ROLE_KEYS.every(key => isHexColor(p.roles[key]))).map(p => {
        if (!/^user-[a-z0-9-]+$/.test(p.id)) p.id = `user-${slugify(p.name)}-${Date.now().toString(36).slice(-4)}`;
        p.source = 'user'; return p;
      });
      restored.backgrounds = unique(restored.backgrounds, 'bg-custom').filter(bg => (bg.name || bg.label) && safeCssBackground(bg.light) && safeCssBackground(bg.dark || bg.light)).map(bg => {
        if (!/^bg-custom-[a-z0-9-]+$/.test(bg.id)) bg.id = `bg-custom-${slugify(bg.name || bg.label)}-${Date.now().toString(36).slice(-4)}`;
        bg.source = 'user'; return bg;
      });
      restored.blockStyles = unique(restored.blockStyles, 'user-blocks').filter(style => style && (style.name || style.id)).map(style => normalizeBlockStyle({ ...style, source: 'user' }));
      restored.favoriteItems = (restored.favoriteItems || []).filter(entry => {
        if (!entry || !['palette', 'background', 'blockStyle'].includes(entry.kind)) return false;
        if (entry.kind === 'palette') return restored.palettes.some(item => item.id === entry.id) || PALETTES.some(item => item.id === entry.id);
        if (entry.kind === 'background') return restored.backgrounds.some(item => item.id === entry.id) || BACKGROUNDS.some(item => item.id === entry.id);
        return restored.blockStyles.some(item => item.id === entry.id) || BUILTIN_BLOCK_STYLES.some(item => item.id === entry.id);
      });
      restored.palettes.forEach(p => {
        if (!p.backgroundAsset && !restored.backgrounds.some(bg => bg.id === p.defaultBackground) && !BACKGROUNDS.some(bg => bg.id === p.defaultBackground)) p.defaultBackground = BACKGROUNDS[0].id;
        if (!restored.blockStyles.some(b => b.id === p.defaultBlocks) && !BUILTIN_BLOCK_STYLES.some(b => b.id === p.defaultBlocks)) p.defaultBlocks = BUILTIN_BLOCK_STYLES[0].id;
      });
      const saved = await this.plugin.mutateLibrary('Восстановление библиотеки', data => {
        Object.keys(data).forEach(key => { delete data[key]; });
        Object.assign(data, clone(restored));
      }, { render: false });
      if (!saved) throw new Error('Восстановление не сохранено. Исходная библиотека оставлена без изменений.');
      this.plugin.refreshGeneratedStyles();
      this.selectedPalette = this.findPalette(restored.palettes[0]?.id) || PALETTES[0];
      this.selectedBackground = this.resolvePaletteBackground(this.selectedPalette) || BACKGROUNDS[0];
      this.selectedBlocks = this.getPreferredBlockStyle(this.selectedPalette);
      this.backgroundOverridden = false;
      this.activeView = 'studio'; this.activeSection = 'palette'; this.render();
      new Notice('Библиотека восстановлена из файла.');
      return;
    }
    if (kind === 'palette') {
      const paletteSchemaVersion = Number(data.schemaVersion || 1);
      if (!Number.isInteger(paletteSchemaVersion) || paletteSchemaVersion < 1 || paletteSchemaVersion > 5) throw new Error('Версия формата палитры не поддерживается.');
      let p = normalizeSingleModePalette(data.palette || data);
      const roles = p.roles || {};
      if (!p.name || !ROLE_KEYS.every(key => isHexColor(roles[key]))) throw new Error('Palette roles are missing or invalid');

      // A complete palette export may carry its own background and block style.
      // Import these dependencies before resolving the palette defaults; otherwise
      // unknown IDs silently fall back to the currently selected (often ivory) background.
      const rawBackground = data.background || (data.items && data.items.background) || p.backgroundAsset || p.background || null;
      const rawBlockStyle = data.blockStyle || (data.items && data.items.blockStyle) || p.blockStyle || null;
      const embedPolicy = !!((options && options.backgroundDependencyPolicy === 'palette-embedded')
        || (p.backgroundAsset && typeof p.backgroundAsset === 'object' && (p.backgroundAsset.embedded === true || p.backgroundAsset.source === 'embedded'))
        || (rawBackground && (rawBackground.embedded === true || rawBackground.source === 'embedded')));
      const bgLight = rawBackground && rawBackground.light;
      const bgDark = rawBackground && (rawBackground.dark || rawBackground.light);
      if (rawBackground && (!(rawBackground.name || rawBackground.label) || !safeCssBackground(bgLight) || !safeCssBackground(bgDark))) {
        throw new Error('Фон палитры содержит недопустимое описание или CSS-значение.');
      }
      if (rawBlockStyle && !(rawBlockStyle.name || rawBlockStyle.id)) {
        throw new Error('В палитре указан некорректный стиль блоков.');
      }

      previousPaletteState = {
        palettes: [...(this.plugin.userData.palettes || [])],
        backgrounds: [...(this.plugin.userData.backgrounds || [])],
        blockStyles: [...(this.plugin.userData.blockStyles || [])]
      };
      const importedAt = new Date().toISOString();
      let importedBackground = null;
      let embeddedBackgroundAsset = null;
      if (rawBackground) {
        const requestedBackgroundName = String(rawBackground.name || rawBackground.label).trim().slice(0, 120);
        const bgLightSafe = bgLight;
        const bgDarkSafe = bgDark;
        const textColorSafe = isHexColor(rawBackground.textColor) ? colorToHex(rawBackground.textColor) : '#302d31';
        const darkTextColorSafe = isHexColor(rawBackground.darkTextColor) ? colorToHex(rawBackground.darkTextColor) : '#e9eaf0';
        if (embedPolicy) {
          // A bundled palette background belongs to that palette and never enters the note-background catalogue.
          embeddedBackgroundAsset = {
            id: String(rawBackground.id || ''),
            name: requestedBackgroundName || 'Встроенный фон',
            label: requestedBackgroundName || 'Встроенный фон',
            light: bgLightSafe, dark: bgDarkSafe,
            textColor: textColorSafe, darkTextColor: darkTextColorSafe,
            source: 'embedded', embedded: true,
            createdAt: typeof rawBackground.createdAt === 'string' && rawBackground.createdAt ? rawBackground.createdAt : importedAt,
            updatedAt: importedAt
          };
        } else {
          const currentBackgrounds = this.plugin.userData.backgrounds || [];
          const existingBackground = currentBackgrounds.find(item =>
            item.id === rawBackground.id ||
            String(item.name || item.label || '').toLocaleLowerCase() === requestedBackgroundName.toLocaleLowerCase()
          );
          const backgroundName = existingBackground
            ? String(existingBackground.name || existingBackground.label || requestedBackgroundName)
            : esdsUniqueName(requestedBackgroundName, this.allBackgrounds().map(item => item.name || item.label), 120);
          const preferredBackgroundId = /^bg-custom-[a-z0-9-]+$/i.test(String(rawBackground.id || '')) &&
            !this.allBackgrounds().some(item => item.id === rawBackground.id) ? rawBackground.id : '';
          const backgroundId = existingBackground ? existingBackground.id :
            (preferredBackgroundId || esdsUniqueId(`bg-custom-${slugify(backgroundName)}`, this.allBackgrounds().map(item => item.id)));
          const requestedGroup = String(rawBackground.group || rawBackground.category || 'Мои фоны').slice(0, 80);
          const resolvedBackgroundCategoryId = existingBackground?.categoryId
            || (typeof rawBackground.categoryId === 'string' && this.getCategoryById('backgrounds', rawBackground.categoryId)
              ? rawBackground.categoryId
              : this.categoryIdForItem('backgrounds', { ...rawBackground, categoryId: undefined, group: requestedGroup, category: requestedGroup }));
          const backgroundCategoryId = resolvedBackgroundCategoryId || this.ensureFallbackCategoryId('backgrounds');
          const backgroundCategory = this.getCategoryById('backgrounds', backgroundCategoryId);
          importedBackground = {
            ...clone(rawBackground), id: backgroundId, name: backgroundName, label: backgroundName,
            categoryId: backgroundCategoryId, group: backgroundCategory?.name || requestedGroup,
            category: backgroundCategory?.name || requestedGroup, light: bgLightSafe, dark: bgDarkSafe,
            textColor: textColorSafe, darkTextColor: darkTextColorSafe,
            source: 'user', createdAt: existingBackground?.createdAt || importedAt, updatedAt: importedAt
          };
          this.plugin.userData.backgrounds = existingBackground
            ? currentBackgrounds.map(item => item.id === existingBackground.id ? importedBackground : item)
            : [...currentBackgrounds, importedBackground];
        }
      }

      let importedBlockStyle = null;
      if (rawBlockStyle) {
        const requestedStyleName = String(rawBlockStyle.name || rawBlockStyle.id).trim().slice(0, 120) || 'Импортированный стиль';
        const currentBlockStyles = this.plugin.userData.blockStyles || [];
        const existingBlockStyle = currentBlockStyles.find(item =>
          item.id === rawBlockStyle.id ||
          String(item.name || '').toLocaleLowerCase() === requestedStyleName.toLocaleLowerCase()
        );
        const styleName = existingBlockStyle
          ? existingBlockStyle.name
          : esdsUniqueName(requestedStyleName, this.allBlockStyles().map(item => item.name), 120);
        const preferredStyleId = /^user-blocks-[a-z0-9-]+$/i.test(String(rawBlockStyle.id || '')) &&
          !this.allBlockStyles().some(item => item.id === rawBlockStyle.id) ? rawBlockStyle.id : '';
        const styleId = existingBlockStyle ? existingBlockStyle.id :
          (preferredStyleId || esdsUniqueId(`user-blocks-${slugify(styleName) || 'imported'}`, this.allBlockStyles().map(item => item.id)));
        const styleCategoryName = String(rawBlockStyle.category || 'Мои стили').slice(0, 80);
        const resolvedStyleCategoryId = existingBlockStyle?.categoryId
          || (typeof rawBlockStyle.categoryId === 'string' && this.getCategoryById('blockStyles', rawBlockStyle.categoryId)
            ? rawBlockStyle.categoryId
            : this.categoryIdForItem('blockStyles', { ...rawBlockStyle, categoryId: undefined, category: styleCategoryName }));
        const styleCategoryId = resolvedStyleCategoryId || this.ensureFallbackCategoryId('blockStyles');
        const styleCategory = this.getCategoryById('blockStyles', styleCategoryId);
        importedBlockStyle = normalizeBlockStyle({
          ...clone(rawBlockStyle), id: styleId, name: styleName,
          categoryId: styleCategoryId,
          category: styleCategory?.name || styleCategoryName,
          source: 'user', createdAt: existingBlockStyle?.createdAt || importedAt, updatedAt: importedAt
        });
        this.plugin.userData.blockStyles = existingBlockStyle
          ? currentBlockStyles.map(item => item.id === existingBlockStyle.id ? importedBlockStyle : item)
          : [...currentBlockStyles, importedBlockStyle];
      }

      const palette = normalizeSingleModePalette(p);
      const requestedName = palette.name;
      const currentPalettes = this.plugin.userData.palettes || [];
      const existingPalette = currentPalettes.find(item =>
        item.id === p.id ||
        String(item.name || '').toLocaleLowerCase() === String(requestedName || '').toLocaleLowerCase()
      );
      palette.name = existingPalette
        ? existingPalette.name
        : esdsUniqueName(requestedName, this.allPalettes().map(item => item.name), 100);
      palette.id = existingPalette
        ? existingPalette.id
        : esdsUniqueId(`user-${slugify(palette.name)}`, this.allPalettes().map(item => item.id));
      const paletteCategoryId = (typeof palette.categoryId === 'string' && this.getCategoryById('palettes', palette.categoryId))
        ? palette.categoryId
        : this.categoryIdForItem('palettes', palette);
      const safePaletteCategoryId = paletteCategoryId || this.ensureFallbackCategoryId('palettes');
      const paletteCategory = this.getCategoryById('palettes', safePaletteCategoryId);
      palette.categoryId = safePaletteCategoryId;
      palette.category = paletteCategory?.name || 'Мои палитры';
      palette.createdAt = existingPalette?.createdAt || importedAt; palette.updatedAt = importedAt; palette.source = 'user';
      if (palette.name !== requestedName) new Notice(`Палитра уже существует. Импортирована как «${palette.name}».`);
      if (embeddedBackgroundAsset) {
        const usedEmbeddedIds = [
          ...this.allBackgrounds().map(item => String(item.id || '')),
          ...currentPalettes.filter(item => !existingPalette || item.id !== existingPalette.id)
            .map(item => item.backgroundAsset && String(item.backgroundAsset.id || '')).filter(Boolean)
        ].filter(Boolean);
        const existingEmbeddedId = existingPalette && existingPalette.backgroundAsset && String(existingPalette.backgroundAsset.id || '');
        const requestedEmbeddedId = String(embeddedBackgroundAsset.id || '');
        const safeExistingEmbeddedId = existingEmbeddedId && /^[a-z0-9_-]+$/i.test(existingEmbeddedId) && !usedEmbeddedIds.includes(existingEmbeddedId) ? existingEmbeddedId : '';
        const safeRequestedEmbeddedId = /^bg-custom-[a-z0-9-]+$/i.test(requestedEmbeddedId) && !usedEmbeddedIds.includes(requestedEmbeddedId) ? requestedEmbeddedId : '';
        const preferredEmbeddedId = safeExistingEmbeddedId || safeRequestedEmbeddedId;
        const embeddedId = preferredEmbeddedId || esdsUniqueId('bg-embedded-' + slugify(palette.id || palette.name || 'palette'), usedEmbeddedIds);
        palette.backgroundAsset = { ...embeddedBackgroundAsset, id: embeddedId,
          createdAt: existingPalette?.backgroundAsset?.createdAt || embeddedBackgroundAsset.createdAt || importedAt,
          updatedAt: importedAt, source: 'embedded', embedded: true };
        palette.defaultBackground = embeddedId;
      } else {
        palette.defaultBackground = importedBackground ? importedBackground.id : (this.findBackground(p.defaultBackground)?.id || this.selectedBackground.id);
        if (palette.backgroundAsset) delete palette.backgroundAsset;
      }
      palette.defaultBlocks = importedBlockStyle ? importedBlockStyle.id : (this.findBlockStyle(p.defaultBlocks)?.id || this.selectedBlocks.id);
      palette.callouts = palette.callouts || clone(PALETTES[0].callouts);
      ['calloutFills','calloutTexts','calloutBorders'].forEach(mapName => {
        const source = palette[mapName];
        if (!source || typeof source !== 'object' || Array.isArray(source)) { delete palette[mapName]; return; }
        const clean = Object.fromEntries(CALLOUT_KEYS.map(key => [key, source[key]]).filter(([, value]) => isValidPaletteColor(value)));
        if (Object.keys(clean).length) palette[mapName] = clean; else delete palette[mapName];
      });
      if (palette.calloutFrames && typeof palette.calloutFrames === 'object' && !Array.isArray(palette.calloutFrames)) {
        const cleanFrames = {};
        CALLOUT_KEYS.forEach(key => {
          const frame = palette.calloutFrames[key];
          if (!frame || !BLOCK_FRAME_PRESET_KEYS.includes(frame.preset)) return;
          cleanFrames[key] = { preset: frame.preset, width: Math.max(0, Math.min(8, Number.isFinite(Number(frame.width)) ? Number(frame.width) : 1.5)), radius: Math.max(0, Math.min(32, Number.isFinite(Number(frame.radius)) ? Number(frame.radius) : 10)) };
        });
        if (Object.keys(cleanFrames).length) palette.calloutFrames = cleanFrames; else delete palette.calloutFrames;
      } else delete palette.calloutFrames;
      palette.swatches = palette.swatches || ROLE_KEYS.slice(0,5).map(k => palette.roles[k]);
      palette.category = paletteCategory?.name || 'Мои палитры';
      this.plugin.userData.palettes = existingPalette
        ? currentPalettes.map(item => item.id === existingPalette.id ? palette : item)
        : [...currentPalettes, palette];
      if (!options.batch) this.plugin.refreshGeneratedStyles();
      this.selectedPalette = palette;
      this.selectedBackground = this.resolvePaletteBackground(palette) || this.selectedBackground;
      this.selectedBlocks = this.findBlockStyle(palette.defaultBlocks) || this.selectedBlocks;
      this.backgroundOverridden = false;
    } else if (kind === 'background') {
      const b = data.background || data;
      if (!b.name && !b.label) throw new Error('Background name is required');
      if (!safeCssBackground(b.light) || !safeCssBackground(b.dark || b.light)) throw new Error('Unsafe or invalid CSS background');
      const label = b.name || b.label;
      const requestedGroup = String(b.group || b.category || 'Мои фоны').slice(0, 80);
      // Exact target ID wins: the ZIP import plan resolved it against the background
      // category tree. Name-based resolution stays only for legacy files without a
      // trustworthy categoryId (same leaf names in different branches must not collide).
      const resolvedBackgroundCategoryId = (typeof b.categoryId === 'string' && this.getCategoryById('backgrounds', b.categoryId))
        ? b.categoryId
        : this.categoryIdForItem('backgrounds', { ...b, categoryId: undefined, group: requestedGroup, category: requestedGroup });
      const categoryId = resolvedBackgroundCategoryId || this.ensureFallbackCategoryId('backgrounds');
      const category = this.getCategoryById('backgrounds', categoryId);
      const group = category?.name || 'Мои фоны';
      const importedAt = new Date().toISOString();
      const finalLabel = esdsUniqueName(label, this.allBackgrounds().map(item => item.name || item.label), 120);
      const bg = { ...b, id: esdsUniqueId(`bg-custom-${slugify(finalLabel)}`, this.allBackgrounds().map(item => item.id)), categoryId, name: finalLabel, label: finalLabel, category: group, group, createdAt: importedAt, updatedAt: importedAt, source: 'user', dark: b.dark || b.light, textColor: isHexColor(b.textColor) ? b.textColor : '#302d31', darkTextColor: isHexColor(b.darkTextColor) ? b.darkTextColor : '#e9eaf0' };
      if (finalLabel !== label) new Notice(`Фон уже существует. Импортирован как «${finalLabel}».`);
      this.plugin.userData.backgrounds.push(bg); this.plugin.refreshGeneratedStyles(); this.selectedBackground = bg; this.backgroundOverridden = true;
    } else if (kind === 'blockStyle' || kind === 'blocks') {
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('Файл стиля блоков должен содержать JSON-объект.');
      }
      if (data.type && data.type !== 'esds-block-style') {
        throw new Error('Это не файл стиля блоков ESDS.');
      }
      if (data.schemaVersion != null) {
        const schemaVersion = Number(data.schemaVersion);
        if (!Number.isInteger(schemaVersion) || schemaVersion < 1 || schemaVersion > 2) {
          throw new Error('Версия формата стиля блоков не поддерживается.');
        }
      }
      const raw = data.blockStyle || data.style || (data.type === 'esds-block-style' ? null : data);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !(raw.name || raw.id)) {
        throw new Error('В файле отсутствует корректный стиль блоков.');
      }
      const requestedStyleName = String(raw.name || raw.id).trim().slice(0, 120) || 'Импортированный стиль';
      const styleName = esdsUniqueName(requestedStyleName, this.allBlockStyles().map(item => item.name), 120);
      if (styleName !== requestedStyleName) new Notice(`Стиль уже существует. Импортирован как «${styleName}».`);
      const occupiedIds = new Set([
        ...BUILTIN_BLOCK_STYLES.map(item => item.id),
        ...(this.plugin.userData.blockStyles || []).map(item => item.id)
      ].filter(Boolean));
      const idBase = `user-blocks-${slugify(styleName) || 'imported'}`;
      let id = idBase;
      let suffix = 2;
      while (occupiedIds.has(id)) id = `${idBase}-${suffix++}`;
      const importedAt = new Date().toISOString();
      const requestedCategory = String(raw.category || 'Мои стили').slice(0, 80);
      const categoryId = this.categoryIdForItem('blockStyles', { ...raw, categoryId: undefined, category: requestedCategory });
      const category = this.getCategoryById('blockStyles', categoryId);
      const style = normalizeBlockStyle({
        ...raw,
        id,
        name: styleName,
        categoryId,
        category: category?.name || 'Мои стили',
        source: 'user',
        createdAt: importedAt,
        updatedAt: importedAt
      });
      // Import adds a new item only. It never replaces the library or silently
      // makes the imported style active.
      previousBlockStyles = this.plugin.userData.blockStyles || [];
      this.plugin.userData.blockStyles = [...previousBlockStyles, style];
      importedBlockStyle = true;
    } else {
      throw new Error('Unknown import kind');
    }
    if (!options.batch) {
    const saved = await this.plugin.saveUserLibrary();
    if (saved === false) {
      if (previousPaletteState) {
        this.plugin.userData.palettes = previousPaletteState.palettes;
        this.plugin.userData.backgrounds = previousPaletteState.backgrounds;
        this.plugin.userData.blockStyles = previousPaletteState.blockStyles;
        this.plugin.refreshGeneratedStyles();
      }
      if (importedBlockStyle) {
        this.plugin.userData.blockStyles = previousBlockStyles;
        this.plugin.refreshGeneratedStyles();
      }
      throw new Error('Не удалось сохранить библиотеку. Импорт отменён, прежние элементы сохранены.');
    }
    this.plugin.refreshGeneratedStyles();
    this.activeView = 'studio';
    this.activeSection = kind === 'palette' ? 'palette' : (kind === 'background' ? 'background' : 'blocks');
    this.render();
    new Notice(kind === 'blockStyle' || kind === 'blocks' ? 'Стиль блоков добавлен в библиотеку. Выбери его карточку, чтобы сделать основным.' : 'Оформление импортировано и добавлено в библиотеку.');
    }
  }
  async exportItem(kind) {
    let item, payload;
    if (kind === 'palette') {
      item = this.selectedPalette;
      payload = this.buildExportPayload('palette', item);
    } else if (kind === 'background') {
      item = this.selectedBackground;
      payload = { schemaVersion: 2, type: 'esds-background', background: item };
    } else {
      item = this.selectedBlocks;
      payload = { schemaVersion: 2, type: 'esds-block-style', blockStyle: item };
    }
    try {
      const adapter = this.app.vault.adapter;
      const folder = 'ESDS Exports';
      if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
      const fileName = `${slugify(item.name || item.label || item.id)}-${Date.now()}.json`;
      const path = `${folder}/${fileName}`;
      await adapter.write(path, JSON.stringify(payload, null, 2));
      new Notice(`Экспорт сохранён в хранилище: ${path}`);
    } catch (error) { console.error(error); new Notice('Не удалось сохранить JSON-файл экспорта.'); }
  }
}


class NoteBlockStyleModal extends Modal {
  constructor(app, plugin, studio, file) {
    super(app);
    this.plugin = plugin;
    this.studio = studio;
    this.file = file;
    this.draft = normalizeLocalNoteStyle({ id: makeNoteStyleId(), base: 'soft', frameSource: 'palette' });
    this.hadStyle = false;
    this.themeMode = document.body.classList.contains('theme-dark') ? 'dark' : 'light';
    this.activeCallout = null;
  }

  async onOpen() {
    this.modalEl.addClass('esds-builder-modal');
    this.modalEl.addClass('esds-note-style-modal');
    this.contentEl.addClass('esds-builder-content');
    this.contentEl.addClass('esds-note-style-content');
    try {
      const content = await this.app.vault.cachedRead(this.file);
      const saved = decodeNoteStyleMarker(content);
      if (saved) {
        const normalized = normalizeLocalNoteStyle(saved, saved.id);
        if (normalized) { this.draft = normalized; this.hadStyle = true; }
      }
    } catch (error) {
      console.warn('ESDS could not read local note styling:', error);
    }
    this.renderSafely();
  }

  onClose() { this.contentEl.empty(); }

  renderSafely() {
    try { this.render(); return true; }
    catch (error) {
      console.error('ESDS note style editor failed:', error);
      this.contentEl.empty();
      const box = this.contentEl.createDiv({ cls: 'esds-builder-error' });
      box.createEl('h3', { text: 'Не удалось открыть настройки этой заметки' });
      box.createEl('p', { text: 'Настройки не были изменены. Закрой окно и попробуй открыть его ещё раз.' });
      const close = box.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Закрыть', attr: { type: 'button', 'data-esds-action': 'modal.close' } });
      close.addEventListener('click', () => this.close());
      return false;
    }
  }

  scopeKey() { return this.activeCallout || 'all'; }

  getCurrentProps() {
    const mode = this.themeMode;
    const base = this.draft.style[mode] || {};
    if (!this.activeCallout) return base;
    const props = mergeStyleProps(base, (this.draft.calloutOverrides[this.activeCallout] || {})[mode] || {});
    if (this.draft.frameSource === 'palette') {
      const frame = (this.studio.selectedPalette.calloutFrames || {})[this.activeCallout] || { width: 1.5, radius: 10 };
      props.borderWidth = Number.isFinite(Number(frame.width)) ? Number(frame.width) : 1.5;
      props.borderRadius = Number.isFinite(Number(frame.radius)) ? Number(frame.radius) : 10;
    }
    return props;
  }

  setProp(key, value) {
    const mode = this.themeMode;
    if (!this.activeCallout) {
      this.draft.style[mode][key] = value;
      // "Всем" means every callout, including callouts that already have
      // individual overrides for this property. Otherwise their old opacity
      // or border values mask the new shared slider value.
      CALLOUT_KEYS.forEach(type => {
        const override = this.draft.calloutOverrides[type] && this.draft.calloutOverrides[type][mode];
        if (override && Object.prototype.hasOwnProperty.call(override, key)) override[key] = value;
      });
      return;
    }
    if (!this.draft.calloutOverrides[this.activeCallout]) this.draft.calloutOverrides[this.activeCallout] = { light: {}, dark: {} };
    if (!this.draft.calloutOverrides[this.activeCallout][mode]) this.draft.calloutOverrides[this.activeCallout][mode] = {};
    this.draft.calloutOverrides[this.activeCallout][mode][key] = value;
  }

  getCurrentBorder() {
    const mode = this.themeMode;
    if (!this.activeCallout) return normalizeNoteBorder(this.draft.border[mode], null);
    return normalizeNoteBorder(
      (this.draft.borderOverrides[this.activeCallout] || {})[mode],
      this.draft.border[mode]
    );
  }

  getBorderForType(type, mode = this.themeMode) {
    if (this.draft.frameSource === 'palette') {
      const frame = (this.studio.selectedPalette.calloutFrames || {})[type] || { preset: 'classic', width: 1.5, radius: 10 };
      const preset = NOTE_STYLE_FRAME_PRESETS[frame.preset] || NOTE_STYLE_FRAME_PRESETS.classic;
      return { style: preset.style, sides: clone(preset.sides), width: Number.isFinite(Number(frame.width)) ? Number(frame.width) : 1.5, radius: Number.isFinite(Number(frame.radius)) ? Number(frame.radius) : 10 };
    }
    const border = normalizeNoteBorder(
      (this.draft.borderOverrides[type] || {})[mode],
      this.draft.border[mode]
    );
    const props = mergeStyleProps(this.draft.style[mode], (this.draft.calloutOverrides[type] || {})[mode] || {});
    return { ...border, width: props.borderWidth, radius: props.borderRadius };
  }

  seedLocalBordersFromPalette() {
    const paletteFrames = this.studio.selectedPalette.calloutFrames || {};
    CALLOUT_KEYS.forEach(type => {
      const frame = paletteFrames[type] || { preset: 'classic', width: 1.5, radius: 10 };
      const preset = NOTE_STYLE_FRAME_PRESETS[frame.preset] || NOTE_STYLE_FRAME_PRESETS.classic;
      const border = { style: preset.style, sides: clone(preset.sides) };
      if (!this.draft.borderOverrides[type]) this.draft.borderOverrides[type] = { light: clone(border), dark: clone(border) };
      if (!this.draft.calloutOverrides[type]) this.draft.calloutOverrides[type] = { light: {}, dark: {} };
      ['light', 'dark'].forEach(mode => {
        if (!this.draft.calloutOverrides[type][mode]) this.draft.calloutOverrides[type][mode] = {};
        if (this.draft.calloutOverrides[type][mode].borderWidth == null) this.draft.calloutOverrides[type][mode].borderWidth = Math.max(0, Math.min(8, Number.isFinite(Number(frame.width)) ? Number(frame.width) : 1.5));
        if (this.draft.calloutOverrides[type][mode].borderRadius == null) this.draft.calloutOverrides[type][mode].borderRadius = Math.max(0, Math.min(24, Number.isFinite(Number(frame.radius)) ? Number(frame.radius) : 10));
      });
    });
  }

  setCurrentBorder(key, value) {
    const mode = this.themeMode;
    if (key === 'preset') {
      const preset = NOTE_STYLE_FRAME_PRESETS[value];
      if (!preset) return;
      this.draft.frameSource = 'local';
      if (!this.activeCallout) {
        this.draft.border[mode] = { style: preset.style, sides: clone(preset.sides) };
        CALLOUT_KEYS.forEach(type => {
          if (this.draft.borderOverrides[type]) delete this.draft.borderOverrides[type][mode];
          if (this.draft.calloutOverrides[type] && this.draft.calloutOverrides[type][mode]) {
            delete this.draft.calloutOverrides[type][mode].borderWidth;
            delete this.draft.calloutOverrides[type][mode].borderRadius;
          }
        });
      } else {
        if (!this.draft.borderOverrides[this.activeCallout]) this.draft.borderOverrides[this.activeCallout] = { light: null, dark: null };
        this.draft.borderOverrides[this.activeCallout][mode] = { style: preset.style, sides: clone(preset.sides) };
      }
    }
  }

  setCurrentBorderSide(side, checked) {
    if (!['top', 'right', 'bottom', 'left'].includes(side)) return;
    const mode = this.themeMode;
    this.draft.frameSource = 'local';
    const applySide = target => {
      const border = normalizeNoteBorder(target, null);
      border.sides[side] = !!checked;
      if (!Object.values(border.sides).some(Boolean)) border.style = 'none';
      else if (border.style === 'none') border.style = 'solid';
      return border;
    };
    if (!this.activeCallout) {
      this.draft.border[mode] = applySide(this.draft.border[mode]);
      CALLOUT_KEYS.forEach(type => {
        if (this.draft.borderOverrides[type]) delete this.draft.borderOverrides[type][mode];
        if (this.draft.calloutOverrides[type] && this.draft.calloutOverrides[type][mode]) {
          delete this.draft.calloutOverrides[type][mode].borderWidth;
          delete this.draft.calloutOverrides[type][mode].borderRadius;
        }
      });
    } else {
      if (!this.draft.borderOverrides[this.activeCallout]) this.draft.borderOverrides[this.activeCallout] = { light: null, dark: null };
      const current = this.draft.borderOverrides[this.activeCallout][mode] || this.draft.border[mode];
      this.draft.borderOverrides[this.activeCallout][mode] = applySide(current);
    }
  }

  getCurrentColors() {
    const modeColors = this.draft.colors[this.themeMode] || {};
    if (!this.activeCallout) return modeColors.all || {};
    return { ...(modeColors.all || {}), ...(modeColors[this.activeCallout] || {}) };
  }

  getColorsForType(type, mode = this.themeMode) {
    const byMode = this.draft.colors[mode] || {};
    return { ...(byMode.all || {}), ...(byMode[type] || {}) };
  }

  setCurrentColor(key, value) {
    const mode = this.themeMode;
    if (!this.draft.colors[mode]) this.draft.colors[mode] = {};
    if (!this.draft.colors[mode][this.scopeKey()]) this.draft.colors[mode][this.scopeKey()] = {};
    if (value) this.draft.colors[mode][this.scopeKey()][key] = colorToHex(value);
    else delete this.draft.colors[mode][this.scopeKey()][key];
  }

  paletteColor(type, kind = 'text') {
    const palette = this.studio.selectedPalette || PALETTES[0];
    const base = palette.callouts;
    const mapName = { fill: 'calloutFills', text: 'calloutTexts', border: 'calloutBorders' }[kind];
    const map = mapName && palette[mapName];
    return colorToHex((map && isValidPaletteColor(map[type]) ? map[type] : null) || (base && base[type]) || '#5a7dc8');
  }

  updatePreview(preview) {
    if (!preview) return;
    const mode = this.themeMode;
    preview.querySelectorAll('.esds-demo-callout').forEach(node => {
      const type = Array.from(node.classList).find(cls => cls.startsWith('esds-callout-'))?.replace('esds-callout-', '');
      if (!type || !CALLOUT_KEYS.includes(type)) return;
      const props = mergeStyleProps(this.draft.style[mode], (this.draft.calloutOverrides[type] || {})[mode] || {});
      const border = this.getBorderForType(type, mode);
      const custom = this.getColorsForType(type, mode);
      const fillColor = custom.fillColor || this.paletteColor(type, 'fill');
      const borderColor = custom.borderColor || this.paletteColor(type, 'border');
      const textColor = custom.textColor || this.paletteColor(type, 'text');
      const widths = ['top', 'right', 'bottom', 'left'].map(side => border.style !== 'none' && border.sides[side] ? `${border.width}px` : '0px').join(' ');
      node.style.setProperty('background-color', `rgba(${rgbValue(fillColor)}, ${props.backgroundOpacity})`, 'important');
      node.style.setProperty('border-color', `rgba(${rgbValue(borderColor)}, ${props.borderOpacity})`, 'important');
      node.style.setProperty('border-style', border.style, 'important');
      node.style.setProperty('border-width', widths, 'important');
      node.style.setProperty('border-radius', `${border.radius}px`, 'important');
      node.style.setProperty('padding', `${props.paddingY}px ${props.paddingX}px`, 'important');
      node.style.setProperty('box-shadow', 'none', 'important');
      node.style.setProperty('color', textColor, 'important');
      const title = node.querySelector('strong');
      const content = node.querySelector('p');
      if (title) {
        title.style.setProperty('color', textColor, 'important');
        title.style.setProperty('font-size', `${props.titleSize}px`, 'important');
        title.style.setProperty('font-weight', String(props.titleWeight), 'important');
        title.style.setProperty('margin-bottom', `${props.gap}px`, 'important');
      }

      if (content) { content.style.setProperty('color', textColor, 'important'); content.style.setProperty('font-size', `${props.bodySize}px`, 'important'); }
    });
  }

  createRangeControl(parent, label, key, min, max, step, scale = 1, suffix = '', disabled = false, invert = false) {
    const row = parent.createDiv({ cls: `esds-note-style-range${disabled ? ' is-disabled' : ''}` });
    const top = row.createDiv({ cls: 'esds-note-style-range-top' });
    top.createEl('label', { text: label });
    const value = top.createEl('output', { cls: 'esds-note-style-range-value' });

    // Do not put `disabled: undefined` in Obsidian's attr map. Some DOM helper
    // implementations stringify it as disabled="undefined", which disables
    // every range input even when the control is intended to be enabled.
    const attrs = { type: 'range', min: String(min), max: String(max), step: String(step) };
    if (disabled) attrs.disabled = true;
    const input = row.createEl('input', { cls: 'esds-note-style-range-input', attr: attrs });
    input.disabled = Boolean(disabled);
    input.setAttribute('aria-label', label);

    const props = this.getCurrentProps();
    const initial = Number(props[key] ?? min / scale);
    const displayInitial = invert ? (1 - initial) * scale : initial * scale;
    input.value = String(Math.max(min, Math.min(max, displayInitial)));
    const format = number => `${Number(number).toFixed((String(step).split('.')[1] || '').length)}${suffix}`;
    value.textContent = format(input.value);

    let lastAppliedValue = String(input.value);
    const applyValue = () => {
      if (input.disabled) return;
      const numericValue = Number(input.value);
      if (!Number.isFinite(numericValue)) return;
      const boundedValue = Math.max(min, Math.min(max, numericValue));
      if (boundedValue !== numericValue) input.value = String(boundedValue);
      const currentValue = String(input.value);
      value.textContent = format(currentValue);
      // Mobile WebViews may emit the final `change` without a useful stream of
      // `input` events. Process both, but avoid applying the same value twice.
      if (currentValue === lastAppliedValue) return;
      lastAppliedValue = currentValue;

      const displayed = Number(currentValue) / scale;
      const next = invert ? 1 - displayed : displayed;
      const needsLocalFrame = (key === 'borderWidth' || key === 'borderRadius') && this.draft.frameSource !== 'local';
      if (needsLocalFrame) {
        this.seedLocalBordersFromPalette();
        this.draft.frameSource = 'local';
      }
      this.setProp(key, next);
      if (needsLocalFrame) {
        if (this.frameSourceSelect) this.frameSourceSelect.value = 'local';
        if (this.frameSourceHint) this.frameSourceHint.textContent = 'Геометрия рамок настраивается здесь отдельно для каждого типа блока.';
      }
      this.updatePreview(this.preview);
    };
    input.addEventListener('input', applyValue);
    input.addEventListener('change', applyValue);
    return row;
  }

  renderColorControls(parent) {
    const section = parent.createDiv({ cls: 'esds-note-style-color-section' });
    section.createEl('strong', { text: 'Цвета блока' });
    [['fillColor', 'Цвет заливки', 'fill'], ['borderColor', 'Цвет обводки', 'border'], ['textColor', 'Цвет текста', 'text']].forEach(([key, label, kind]) => {
      const row = section.createDiv({ cls: 'esds-note-style-color-row' });
      row.createEl('label', { text: label });
      const color = row.createEl('input', { attr: { type: 'color', 'aria-label': label } });
      const existing = this.getCurrentColors()[key];
      color.value = existing || this.paletteColor(this.activeCallout || 'note', kind);
      color.disabled = !existing;
      const source = row.createEl('select', { cls: 'esds-select esds-note-style-color-source' });
      source.createEl('option', { text: 'Из палитры', attr: { value: 'palette' } });
      source.createEl('option', { text: 'Свой цвет', attr: { value: 'custom' } });
      source.value = existing ? 'custom' : 'palette';
      source.addEventListener('change', () => {
        if (source.value === 'custom') {
          color.disabled = false;
          this.setCurrentColor(key, color.value);
        } else {
          color.disabled = true;
          this.setCurrentColor(key, null);
        }
        this.updatePreview(this.preview);
      });
      color.addEventListener('input', () => {
        this.setCurrentColor(key, color.value);
        this.updatePreview(this.preview);
      });
    });
  }

  render() {
    const root = this.contentEl;
    root.empty();
    const header = root.createDiv({ cls: 'esds-header esds-builder-header' });
    const back = header.createEl('button', { cls: 'esds-button esds-btn-quiet esds-back-button esds-builder-back-button', text: '‹ Назад', attr: { type: 'button', 'data-esds-action': 'note-style.back' } });
    back.addEventListener('click', () => this.close());
    const heading = header.createDiv({ cls: 'esds-heading-wrap' });
    heading.createEl('h2', { text: 'Настройки для этой заметки' });
    heading.createEl('p', { text: this.file ? this.file.basename : 'Текущая заметка' });

    const body = root.createDiv({ cls: 'esds-builder-body esds-note-style-body' });
    const info = body.createDiv({ cls: 'esds-note-style-scope-info' });
    info.createEl('strong', { text: 'Только эта заметка' });
    info.createEl('p', { text: 'Все изменения сохраняются внутри этой заметки. Общая библиотека, data.json и другие заметки не изменяются.' });

    const themeToggle = body.createDiv({ cls: 'esds-theme-toggle' });
    const lightBtn = themeToggle.createEl('button', { cls: `esds-button ${this.themeMode === 'light' ? 'esds-primary' : 'esds-btn-quiet'}`, text: 'Светлая тема', attr: { type: 'button', 'data-esds-action': 'note-style.theme.light' } });
    const darkBtn = themeToggle.createEl('button', { cls: `esds-button ${this.themeMode === 'dark' ? 'esds-primary' : 'esds-btn-quiet'}`, text: 'Тёмная тема', attr: { type: 'button', 'data-esds-action': 'note-style.theme.dark' } });
    lightBtn.addEventListener('click', () => { this.themeMode = 'light'; this.renderSafely(); });
    darkBtn.addEventListener('click', () => { this.themeMode = 'dark'; this.renderSafely(); });
    const copyBtn = themeToggle.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Копировать в другую тему', attr: { type: 'button', 'data-esds-action': 'note-style.copy-theme' } });
    copyBtn.addEventListener('click', () => {
      const from = this.themeMode;
      const to = from === 'light' ? 'dark' : 'light';
      if (this.activeCallout) {
        if (!this.draft.calloutOverrides[this.activeCallout]) this.draft.calloutOverrides[this.activeCallout] = { light: {}, dark: {} };
        this.draft.calloutOverrides[this.activeCallout][to] = clone(this.draft.calloutOverrides[this.activeCallout][from] || {});
        if (!this.draft.borderOverrides[this.activeCallout]) this.draft.borderOverrides[this.activeCallout] = { light: null, dark: null };
        this.draft.borderOverrides[this.activeCallout][to] = clone(this.draft.borderOverrides[this.activeCallout][from] || this.draft.border[from]);
        if (!this.draft.colors[to]) this.draft.colors[to] = {};
        if (this.draft.colors[from][this.activeCallout]) this.draft.colors[to][this.activeCallout] = clone(this.draft.colors[from][this.activeCallout]);
      } else {
        this.draft.style[to] = clone(this.draft.style[from]);
        this.draft.border[to] = clone(this.draft.border[from]);
        if (!this.draft.colors[to]) this.draft.colors[to] = {};
        if (this.draft.colors[from].all) this.draft.colors[to].all = clone(this.draft.colors[from].all);
      }
      new Notice('Настройки скопированы в другую тему.');
      this.renderSafely();
    });

    const sourceSection = body.createDiv({ cls: 'esds-note-style-source-section' });
    sourceSection.createEl('label', { text: 'Источник геометрии рамок' });
    const sourceSelect = sourceSection.createEl('select', { cls: 'esds-select' });
    sourceSelect.createEl('option', { text: 'Из выбранной палитры', attr: { value: 'palette' } });
    sourceSelect.createEl('option', { text: 'Индивидуально для этой заметки', attr: { value: 'local' } });
    sourceSelect.value = this.draft.frameSource;
    const sourceHint = sourceSection.createEl('small', { cls: 'esds-note-style-source-hint', text: this.draft.frameSource === 'palette'
      ? 'Тип линии и стороны берутся из палитры. Изменение толщины или скругления ниже автоматически создаст локальное переопределение.'
      : 'Геометрия рамок настраивается здесь отдельно для каждого типа блока.' });
    this.frameSourceSelect = sourceSelect;
    this.frameSourceHint = sourceHint;
    sourceSelect.addEventListener('change', () => {
      if (sourceSelect.value === 'local' && this.draft.frameSource !== 'local') this.seedLocalBordersFromPalette();
      this.draft.frameSource = sourceSelect.value === 'local' ? 'local' : 'palette';
      this.renderSafely();
    });

    body.createEl('label', { text: 'Для каких блоков менять параметры' });
    const targets = body.createDiv({ cls: 'esds-callout-target-row' });
    const allBtn = targets.createEl('button', { cls: `esds-button ${!this.activeCallout ? 'esds-primary' : 'esds-btn-quiet'}`, text: 'Всем', attr: { type: 'button', 'data-esds-action': 'note-style.apply-to-all-callouts' } });
    allBtn.addEventListener('click', () => { this.activeCallout = null; this.renderSafely(); });
    CALLOUTS.forEach(([key, label]) => {
      const button = targets.createEl('button', { cls: `esds-button ${this.activeCallout === key ? 'esds-primary' : 'esds-btn-quiet'}`, text: label, attr: { type: 'button', 'data-esds-action': 'note-style.callout-tab' } });
      button.addEventListener('click', () => { this.activeCallout = key; this.renderSafely(); });
    });
    if (this.activeCallout) {
      const copyAll = body.createEl('button', { cls: 'esds-button esds-btn-quiet esds-note-style-copy-all', text: 'Применить параметры этого блока ко всем', attr: { type: 'button', 'data-esds-action': 'note-style.propagate-callout' } });
      copyAll.addEventListener('click', () => {
        const source = this.activeCallout;
        CALLOUT_KEYS.forEach(type => {
          if (type === source) return;
          this.draft.calloutOverrides[type] = clone(this.draft.calloutOverrides[source] || { light: {}, dark: {} });
          this.draft.borderOverrides[type] = clone(this.draft.borderOverrides[source] || { light: null, dark: null });
          ['light', 'dark'].forEach(mode => {
            const sourceColors = (this.draft.colors[mode] || {})[source];
            if (!this.draft.colors[mode]) this.draft.colors[mode] = {};
            if (sourceColors) this.draft.colors[mode][type] = clone(sourceColors);
            else delete this.draft.colors[mode][type];
          });
        });
        new Notice('Настройки скопированы на остальные блоки.');
        this.renderSafely();
      });
    }

    if (this.draft.frameSource === 'local') {
      const frameSection = body.createDiv({ cls: 'esds-note-style-frame-section' });
      const frameHeading = frameSection.createDiv({ cls: 'esds-note-style-frame-heading' });
      frameHeading.createEl('label', { text: 'Вид обрамления' });
      const resetFrame = frameHeading.createEl('button', { cls: 'esds-button esds-btn-quiet esds-note-style-reset-frame', text: 'Сбросить', attr: { type: 'button', title: 'Вернуть рамку, заданную палитрой', 'data-esds-action': 'note-style.reset-frame' } });
      const frameGrid = frameSection.createDiv({ cls: 'esds-frame-presets' });
      const selectedId = getNoteStyleFramePresetId(this.getCurrentBorder());
      NOTE_STYLE_FRAME_PRESET_LABELS.forEach(([id, label]) => {
        const button = frameGrid.createEl('button', {
          cls: `esds-frame-preset${selectedId === id ? ' is-selected' : ''}`,
          attr: { type: 'button', 'data-preset': id, 'aria-pressed': selectedId === id ? 'true' : 'false', 'data-esds-action': 'note-style.frame-preset' }
        });
        button.createDiv({ cls: `esds-frame-preset-sample esds-frame-preset-sample--${id}` });
        button.createSpan({ cls: 'esds-frame-preset-name', text: label });
        button.addEventListener('click', () => { this.setCurrentBorder('preset', id); this.renderSafely(); });
      });
      resetFrame.addEventListener('click', () => {
        if (this.activeCallout) {
          const type = this.activeCallout;
          const frame = (this.studio.selectedPalette.calloutFrames || {})[type] || { preset: 'classic', width: 1.5, radius: 10 };
          const preset = NOTE_STYLE_FRAME_PRESETS[frame.preset] || NOTE_STYLE_FRAME_PRESETS.classic;
          this.draft.borderOverrides[type] = { light: { style: preset.style, sides: clone(preset.sides) }, dark: { style: preset.style, sides: clone(preset.sides) } };
          if (!this.draft.calloutOverrides[type]) this.draft.calloutOverrides[type] = { light: {}, dark: {} };
          ['light', 'dark'].forEach(mode => {
            this.draft.calloutOverrides[type][mode].borderWidth = Number.isFinite(Number(frame.width)) ? Number(frame.width) : 1.5;
            this.draft.calloutOverrides[type][mode].borderRadius = Number.isFinite(Number(frame.radius)) ? Number(frame.radius) : 10;
          });
        } else {
          this.draft.frameSource = 'palette';
          this.draft.border = { light: normalizeNoteBorder(null, null), dark: normalizeNoteBorder(null, null) };
          this.draft.borderOverrides = {};
        }
        this.renderSafely();
      });
      const sideTitle = frameSection.createEl('p', { cls: 'esds-note-style-subheading', text: 'Отображаемые стороны' });
      const sides = frameSection.createDiv({ cls: 'esds-note-style-sides' });
      const border = this.getCurrentBorder();
      [['top', 'Сверху'], ['right', 'Справа'], ['bottom', 'Снизу'], ['left', 'Слева']].forEach(([side, label]) => {
        const item = sides.createEl('label', { cls: 'esds-note-style-side' });
        const checkbox = item.createEl('input', { attr: { type: 'checkbox' } });
        checkbox.checked = !!border.sides[side];
        item.createSpan({ text: label });
        checkbox.addEventListener('change', () => { this.setCurrentBorderSide(side, checkbox.checked); this.updatePreview(this.preview); });
      });
    }

    const controls = body.createDiv({ cls: 'esds-note-style-settings-section' });
    controls.createEl('strong', { text: 'Толщина, прозрачность и отступы' });
    controls.createEl('small', { cls: 'esds-note-style-help', text: 'Для прозрачности: 0% — полностью непрозрачно, 100% — полностью прозрачно. Текст блока остаётся непрозрачным.' });
    this.createRangeControl(controls, 'Прозрачность заливки', 'backgroundOpacity', 0, 100, 1, 100, '%', false, true);
    this.createRangeControl(controls, 'Прозрачность обводки', 'borderOpacity', 0, 100, 1, 100, '%', false, true);
    this.createRangeControl(controls, 'Толщина рамки', 'borderWidth', 0, 8, 0.25, 1, ' px');
    this.createRangeControl(controls, 'Скругление углов', 'borderRadius', 0, 24, 1, 1, ' px');
    this.createRangeControl(controls, 'Внутренний отступ сверху и снизу', 'paddingY', 4, 24, 1, 1, ' px');
    this.createRangeControl(controls, 'Внутренний отступ слева и справа', 'paddingX', 4, 28, 1, 1, ' px');
    this.createRangeControl(controls, 'Расстояние между заголовком и текстом', 'gap', 0, 20, 1, 1, ' px');
    this.createRangeControl(controls, 'Размер заголовка', 'titleSize', 10, 20, 0.5, 1, ' px');
    this.createRangeControl(controls, 'Размер текста', 'bodySize', 10, 18, 0.5, 1, ' px');
    this.renderColorControls(body);

    const previewWrap = body.createDiv({ cls: 'esds-block-builder-preview esds-note-style-preview-wrap' });
    previewWrap.createEl('strong', { text: 'Предпросмотр' });
    const preview = previewWrap.createDiv({ cls: `esds-preview esds-template-live-preview ${this.studio.selectedPalette.id} esds-palette-${this.studio.selectedPalette.id} ${this.studio.selectedBackground.id} esds-frames-from-palette` });
    this.studio.setPreviewTheme(preview, this.studio.selectedPalette, this.studio.selectedBackground, this.studio.selectedBlocks);
    this.studio.renderBlockGallery(preview, CALLOUTS.map(([key]) => key));
    this.preview = preview;
    this.updatePreview(preview);

    const actions = root.createDiv({ cls: 'esds-preview-actions esds-note-style-actions' });
    const reset = actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Сбросить локальные настройки', attr: { type: 'button', 'data-esds-action': 'note-style.reset-local' } });
    reset.addEventListener('click', () => {
      if (this.activeCallout) {
        delete this.draft.calloutOverrides[this.activeCallout];
        delete this.draft.borderOverrides[this.activeCallout];
        ['light', 'dark'].forEach(mode => { if (this.draft.colors[mode]) delete this.draft.colors[mode][this.activeCallout]; });
      } else {
        const base = BUILTIN_BLOCK_STYLES.find(item => item.id === 'soft') || BUILTIN_BLOCK_STYLES[0];
        this.draft.base = base.id;
        this.draft.style = { light: clone(base.style.light), dark: clone(base.style.dark) };
        this.draft.calloutOverrides = {};
        this.draft.border = { light: normalizeNoteBorder(null, null), dark: normalizeNoteBorder(null, null) };
        this.draft.borderOverrides = {};
        this.draft.colors = { light: {}, dark: {} };
        this.draft.frameSource = 'palette';
      }
      this.renderSafely();
    });
    const cancel = actions.createEl('button', { cls: 'esds-button esds-btn-quiet', text: 'Отмена', attr: { type: 'button', 'data-esds-action': 'modal.cancel' } });
    cancel.addEventListener('click', () => this.close());
    const apply = actions.createEl('button', { cls: 'esds-button esds-primary esds-btn-teal', text: 'Применить к этой заметке', attr: { type: 'button', 'data-esds-action': 'note-style.apply' } });
    apply.addEventListener('click', () => esdsRunBusy(apply, { busyText: 'Сохраняем…', successText: '✓ Применено' }, async () => {
      if (!this.file || !this.app.vault.getAbstractFileByPath(this.file.path)) {
        new Notice('Исходная заметка больше недоступна. Настройки не сохранены.');
        return false;
      }
      try {
        const currentId = safeNoteStyleId(this.draft.id) || makeNoteStyleId();
        const currentClass = `${NOTE_STYLE_CLASS_PREFIX}${currentId}`;
        const duplicateId = this.app.vault.getMarkdownFiles().some(noteFile => {
          if (noteFile.path === this.file.path) return false;
          const classes = normalizeClasses(this.app.metadataCache.getFileCache(noteFile)?.frontmatter?.cssclasses);
          return classes.includes(currentClass);
        });
        if (duplicateId) this.draft.id = makeNoteStyleId();
        const payload = normalizeLocalNoteStyle(this.draft, this.draft.id);
        if (!payload) throw new Error('Invalid local note style ID');
        await this.app.fileManager.processFrontMatter(this.file, frontmatter => {
          const classes = normalizeClasses(frontmatter.cssclasses);
          if (!classes.includes('esds-note')) classes.push('esds-note');
          const localClass = `${NOTE_STYLE_CLASS_PREFIX}${payload.id}`;
          const withoutOldLocal = classes.filter(name => !name.startsWith(NOTE_STYLE_CLASS_PREFIX) && name !== 'esds-frames-from-palette');
          if (!withoutOldLocal.includes(localClass)) withoutOldLocal.push(localClass);
          if (payload.frameSource === 'palette') withoutOldLocal.push('esds-frames-from-palette');
          frontmatter.cssclasses = [...new Set(withoutOldLocal)];
        });
        this.plugin.setCalloutStylesDisabledForFile(this.file, false);
        await this.app.vault.process(this.file, content => upsertNoteStyleMarker(content, payload));
        await this.plugin.refreshNoteStyles(this.file);
        new Notice(`Оформление применено только к заметке «${this.file.basename}».`);
        this.close();
        return true;
      } catch (error) {
        console.error('ESDS local note style save failed:', error);
        new Notice('Не удалось сохранить оформление в эту заметку. Другие данные не изменены.');
        return false;
      }
    }));
  }
}


/**
 * Run an async UI action with single-flight busy state on a button.
 * - Ignores re-entry while busy
 * - Sets disabled + optional busy label
 * - Restores label in finally (or briefly shows successText)
 * - Returns the action result (or undefined if skipped)
 */
async function esdsRunBusy(button, options, action) {
  if (!button || typeof action !== 'function') return undefined;
  if (button.disabled || button.dataset.esdsBusy === '1') return undefined;
  const opts = options && typeof options === 'object' ? options : {};
  const busyText = opts.busyText;
  const successText = opts.successText;
  const successMs = Number.isFinite(opts.successMs) ? opts.successMs : 1400;
  const previousText = button.textContent;
  button.dataset.esdsBusy = '1';
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  if (busyText) button.textContent = busyText;
  let result;
  let succeeded = false;
  try {
    result = await action();
    succeeded = !!result;
    return result;
  } catch (error) {
    console.error('ESDS busy action failed:', error);
    throw error;
  } finally {
    button.dataset.esdsBusy = '0';
    button.disabled = false;
    button.removeAttribute('aria-busy');
    if (button.isConnected) {
      if (succeeded && successText) {
        button.textContent = successText;
        window.setTimeout(() => {
          if (button.isConnected && button.dataset.esdsBusy !== '1') button.textContent = previousText;
        }, successMs);
      } else {
        button.textContent = previousText;
      }
    }
  }
}

/**
 * Clipboard helper with fallback. Returns true only after a successful copy.
 * Never shows success Notice itself — caller decides messaging.
 */
async function esdsCopyToClipboard(text) {
  const value = text == null ? '' : String(text);
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (err) {
      // fall through to execCommand fallback
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand && document.execCommand('copy');
    document.body.removeChild(ta);
    return !!ok;
  } catch (err) {
    return false;
  }
}

module.exports = class EnglishStudyDesignStudio extends Plugin {
  async onload() {
    this.userData = ensureLibraryShape(null);
    await this.loadUserLibrary();
    this._refreshGeneratedStylesNow();
    this._generatedStylesTimer = null;
    this.noteStyleCache = new Map();
    this.disabledCalloutFilePaths = new Set();
    this.calloutDomObserver = null;
    this.registerEvent(this.app.metadataCache.on('changed', file => this.refreshNoteStyles(file)));
    this.registerEvent(this.app.vault.on('modify', file => {
      if (file && file.extension === 'md') this.refreshNoteStyles(file);
    }));
    this.registerEvent(this.app.vault.on('delete', file => {
      if (file && file.path) this.noteStyleCache.delete(file.path);
      this.updateNoteStyleCss();
    }));
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      if (oldPath) this.noteStyleCache.delete(oldPath);
      if (file && file.extension === 'md') this.refreshNoteStyles(file);
      else this.updateNoteStyleCss();
    }));
    this.app.workspace.onLayoutReady(() => this.refreshNoteStyles());
    this.addRibbonIcon('palette', 'English Study Design Studio', () => this.openStudio());
    this.addCommand({ id: 'open-design-studio', name: 'Open English Study Design Studio', callback: () => this.openStudio() });
    this.addCommand({ id: 'export-library-diagnostics', name: 'ESDS: экспорт диагностики', callback: () => this.exportLibraryDiagnostics() });
  }
  onunload() {
    if (this._externalSettingsTimer) { window.clearTimeout(this._externalSettingsTimer); this._externalSettingsTimer = null; }
    if (this._generatedStylesTimer) {
      window.clearTimeout(this._generatedStylesTimer);
      this._generatedStylesTimer = null;
    }
    if (this._calloutRefreshFrame !== null && this._calloutRefreshFrame !== undefined) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._calloutRefreshFrame);
      else window.clearTimeout(this._calloutRefreshFrame);
      this._calloutRefreshFrame = null;
    }
    if (this.calloutDomObserver) {
      this.calloutDomObserver.disconnect();
      this.calloutDomObserver = null;
    }
    this.disabledCalloutFilePaths?.clear();
    if (this.generatedStyle) this.generatedStyle.remove();
    if (this.noteStylesStyle) this.noteStylesStyle.remove();
    const localStyleNode = document.getElementById('esds-note-local-styles');
    if (localStyleNode) localStyleNode.remove();
  }
  collectCalloutViewRoots(view) {
    const found = new Set();
    const candidates = [view && view.containerEl, view && view.contentEl,
      view && view.previewMode && view.previewMode.containerEl,
      view && view.editor && view.editor.containerEl];
    candidates.forEach(node => {
      if (!node) return;
      if (typeof node.matches === 'function' && node.matches('.markdown-preview-view, .markdown-source-view')) found.add(node);
      if (typeof node.querySelectorAll === 'function') {
        node.querySelectorAll('.markdown-preview-view, .markdown-source-view').forEach(el => found.add(el));
      }
    });
    return found;
  }
  refreshDisabledCalloutViews() {
    if (!this.disabledCalloutFilePaths || !this.disabledCalloutFilePaths.size) return;
    const leaves = this.app.workspace.getLeavesOfType('markdown') || [];
    const openPaths = new Set();
    leaves.forEach(leaf => {
      const view = leaf && leaf.view;
      if (!view || !view.file) return;
      openPaths.add(view.file.path);
      if (!this.disabledCalloutFilePaths.has(view.file.path)) return;
      this.collectCalloutViewRoots(view).forEach(root => {
        if (root.getAttribute(CALLOUTS_DISABLED_ATTRIBUTE) !== 'true') {
          root.setAttribute(CALLOUTS_DISABLED_ATTRIBUTE, 'true');
        }
      });
    });
    // A closed note no longer needs a live-DOM opt-out. Its file already has
    // its ESDS classes removed, so a future fresh view will use the theme.
    this.disabledCalloutFilePaths.forEach(path => {
      if (!openPaths.has(path)) this.disabledCalloutFilePaths.delete(path);
    });
    if (!this.disabledCalloutFilePaths.size && this.calloutDomObserver) {
      this.calloutDomObserver.disconnect();
      this.calloutDomObserver = null;
    }
  }
  setCalloutStylesDisabledForFile(file, disabled) {
    if (!file || !file.path || !this.app.workspace || typeof this.app.workspace.getLeavesOfType !== 'function') return 0;
    if (!this.disabledCalloutFilePaths) this.disabledCalloutFilePaths = new Set();
    if (disabled) this.disabledCalloutFilePaths.add(file.path);
    else this.disabledCalloutFilePaths.delete(file.path);

    let changed = 0;
    const leaves = this.app.workspace.getLeavesOfType('markdown') || [];
    leaves.forEach(leaf => {
      const view = leaf && leaf.view;
      if (!view || !view.file || view.file.path !== file.path) return;
      this.collectCalloutViewRoots(view).forEach(root => {
        if (disabled) {
          if (root.getAttribute(CALLOUTS_DISABLED_ATTRIBUTE) !== 'true') {
            root.setAttribute(CALLOUTS_DISABLED_ATTRIBUTE, 'true');
            changed += 1;
          }
        } else if (root.hasAttribute(CALLOUTS_DISABLED_ATTRIBUTE)) {
          root.removeAttribute(CALLOUTS_DISABLED_ATTRIBUTE);
          changed += 1;
        }
      });
    });

    // Watch the workspace only while at least one note has had its ESDS Callout
    // styling removed. This catches replacement Reading/Live Preview roots and
    // applies the opt-out to newly created views of the same note. Attribute
    // changes are not observed, so setting the marker cannot cause a loop.
    const workspaceRoot = this.app.workspace && this.app.workspace.containerEl;
    if (disabled && !this.calloutDomObserver && typeof MutationObserver !== 'undefined' && workspaceRoot) {
      this.calloutDomObserver = new MutationObserver(() => {
        if (this._calloutRefreshFrame) return;
        const schedule = typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame
          : callback => window.setTimeout(callback, 16);
        this._calloutRefreshFrame = schedule(() => {
          this._calloutRefreshFrame = null;
          this.refreshDisabledCalloutViews();
        });
      });
      // Obsidian may restore cssclasses on an existing Markdown root without
      // replacing the node. Watch class changes only; our marker is not observed.
      this.calloutDomObserver.observe(workspaceRoot, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['class']
      });
    } else if (!this.disabledCalloutFilePaths.size && this.calloutDomObserver) {
      this.calloutDomObserver.disconnect();
      this.calloutDomObserver = null;
    }
    return changed;
  }
  async loadUserLibrary() {
    try {
      const stored = await this.loadData();
      const adapter = this.app.vault.adapter;
      let legacy = null;
      if (await adapter.exists(LEGACY_LIBRARY_PATH)) {
        try {
          const parsed = JSON.parse(await adapter.read(LEGACY_LIBRARY_PATH));
          if (parsed && typeof parsed === 'object') legacy = parsed;
        } catch (migrationError) {
          console.warn('ESDS legacy library could not be parsed:', migrationError);
        }
      }
      const hasStoredItems = stored && typeof stored === 'object' && (
        (typeof stored.activeBlockStyleId === 'string' && stored.activeBlockStyleId.length > 0) ||
        ['palettes', 'backgrounds', 'blockStyles', 'favorites', 'favoriteItems', 'recent', 'contentProfiles']
          .some(key => Array.isArray(stored[key]) && stored[key].length > 0) ||
        ['palettes', 'backgrounds', 'blockStyles'].some(kind => {
          const categories = stored.categories && stored.categories[kind];
          const builtins = DEFAULT_CATEGORIES[kind] || [];
          return Array.isArray(categories) && categories.some(category =>
            category && !builtins.some(item => item.id === category.id && item.name === category.name)
          );
        })
      );
      const raw = hasStoredItems ? stored : (legacy || stored || null);
      if (!raw) {
        this.userData = ensureLibraryShape(null);
        this._libraryBaselineData = clone(this.userData);
        this._libraryBaseline = JSON.stringify(this.userData);
        this._libraryWriteBlocked = false;
        return;
      }
      const migrated = LibraryModel.migrateLibraryToV4(raw, DEFAULT_CATEGORIES);
      const prepared = ensureLibraryShape(migrated.data);
      const validation = LibraryModel.validateLibraryV4(prepared);
      if (!validation.valid) throw new Error('Миграция обнаружила ошибки: ' + validation.errors.slice(0, 8).join(' '));
      const needsWrite = Number(raw.schemaVersion || 1) !== 4 || !libraryStatesEqual(raw, prepared);
      if (needsWrite) {
        let persisted;
        try {
          await this.saveData(prepared);
          const persistedRaw = await this.loadData();
          if (!persistedRaw || typeof persistedRaw !== 'object') throw new Error('Не удалось перечитать библиотеку после миграции.');
          persisted = ensureLibraryShape(persistedRaw);
          const persistedValidation = LibraryModel.validateLibraryV4(persisted);
          if (!persistedValidation.valid || JSON.stringify(persisted) !== JSON.stringify(prepared)) {
            throw new Error('Проверка data.json после миграции не пройдена: ' + (persistedValidation.errors || []).slice(0, 8).join(' '));
          }
        } catch (migrationWriteError) {
          try {
            await this.saveData(raw);
            const restored = await this.loadData();
            if (!restored || JSON.stringify(restored) !== JSON.stringify(raw)) throw new Error('Исходные данные не подтверждены после rollback.');
          } catch (rollbackError) {
            this._libraryWriteBlocked = true;
            console.error('ESDS schema migration rollback failed:', rollbackError);
          }
          throw new Error('Миграция не зафиксирована. ' + (migrationWriteError.message || 'Ошибка сохранения.'));
        }
        this.userData = persisted;
      }
      this._libraryBaselineData = clone(this.userData);
      this._libraryBaseline = JSON.stringify(this.userData);
      this._libraryWriteBlocked = false;
      if (raw === legacy) {
        try {
          await adapter.remove(LEGACY_LIBRARY_PATH);
          const legacyFolder = '.obsidian/english-study-design-studio';
          const remaining = await adapter.list(legacyFolder);
          if (!remaining.files.length && !remaining.folders.length) await adapter.rmdir(legacyFolder, false);
        } catch (cleanupError) {
          console.warn('ESDS old library cleanup skipped:', cleanupError);
        }
      }
    } catch (error) {
      console.error('ESDS library load/migration:', error);
      this._libraryWriteBlocked = true;
      new Notice('Не удалось безопасно прочитать/обновить библиотеку. Данные не сброшены; запись заблокирована до устранения ошибки.');
      if (!this.userData || !LibraryModel.validateLibraryV4(this.userData).valid) this.userData = ensureLibraryShape(null);
    }
  }


  async preserveLibraryConflictSnapshot() {
    // Conflict snapshots are intentionally disabled; users manage their own backups.
    return null;
  }

  async _enqueueLibraryCommit(label, expectedInput, rollbackInput) {
    const previous = this._libraryMutationQueue || Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      const rollback = clone(rollbackInput || this._libraryBaselineData || this.userData);
      let writeStarted = false;
      let freshReadFailed = false;
      try {
        if (this._libraryWriteBlocked) throw new Error('Запись временно заблокирована до успешной синхронизации библиотеки.');
        let latestRaw;
        try {
          latestRaw = await this.loadData();
        } catch (readError) {
          freshReadFailed = true;
          throw new Error('Не удалось перечитать актуальный data.json перед сохранением. Запись отменена, чтобы не затереть данные.');
        }
        if (latestRaw && typeof latestRaw === 'object') {
          const latest = normalizeLibraryState(latestRaw);
          if (!libraryStatesEqual(latest, this._libraryBaselineData || rollback)) {
            const localPending = clone(expectedInput || this.userData);
            const baseSnapshot = clone(this._libraryBaselineData || rollback);
            const conflictPath = await this.preserveLibraryConflictSnapshot('save-detected-external-change', localPending, latest, baseSnapshot);
            this.userData = latest;
            this._libraryBaselineData = clone(latest);
            this._libraryBaseline = JSON.stringify(latest);
            if (this.activeStudioModal) this.activeStudioModal.render();
            new Notice('Обнаружены внешние изменения библиотеки. ' + (conflictPath
              ? 'Локальная несохранённая версия сохранена отдельно: ' + conflictPath + '.'
              : 'Несохранённых локальных изменений не было; загружены актуальные данные.')
              + ' Повторите действие поверх актуальных данных.');
            return false;
          }
        }
        const expected = normalizeLibraryState(clone(expectedInput));
        expected.libraryRevision = Math.max(Number(expected.libraryRevision) || 0, Number(this.userData.libraryRevision) || 0) + 1;
        const validation = LibraryModel.validateLibraryV4(expected);
        if (!validation.valid) throw new Error('Проверка библиотеки не пройдена: ' + validation.errors.slice(0, 5).join(' '));
        writeStarted = true;
        await this.saveData(expected);
        const persistedRaw = await this.loadData();
        if (!persistedRaw || typeof persistedRaw !== 'object') throw new Error('После записи data.json не удалось прочитать сохранённые данные.');
        const persisted = normalizeLibraryState(persistedRaw);
        const persistedValidation = LibraryModel.validateLibraryV4(persisted);
        if (!persistedValidation.valid) throw new Error('После записи найдены ошибки: ' + persistedValidation.errors.slice(0, 5).join(' '));
        if (!libraryStatesEqual(persisted, expected)) throw new Error('Состояние data.json после сохранения не совпадает с ожидаемым. Изменения не подтверждены.');
        this.userData = persisted;
        this._libraryBaselineData = clone(persisted);
        this._libraryBaseline = JSON.stringify(persisted);
        this._libraryWriteBlocked = false;
        return true;
      } catch (error) {
        this.userData = clone(rollback);
        if (freshReadFailed) {
          this._libraryWriteBlocked = true;
          console.error('ESDS fresh read failed before library save:', error);
          new Notice(label + ': ' + (error.message || 'не удалось прочитать data.json. Запись заблокирована без изменения файла.'));
          return false;
        }
        if (writeStarted) {
          try {
            await this.saveData(rollback);
            const restoredRaw = await this.loadData();
            if (!restoredRaw || !libraryStatesEqual(normalizeLibraryState(restoredRaw), normalizeLibraryState(rollback))) {
              throw new Error('Диск не подтвердил восстановление резервного состояния.');
            }
            this._libraryBaselineData = normalizeLibraryState(restoredRaw);
            this._libraryBaseline = stableStringify(this._libraryBaselineData);
          } catch (rollbackError) {
            this._libraryWriteBlocked = true;
            console.error('ESDS disk rollback failed:', rollbackError);
            new Notice('Не удалось подтвердить откат на диске. Запись заблокирована, чтобы не затереть данные.');
          }
        }
        console.error('ESDS library mutation failed (' + label + '):', error);
        new Notice(label + ': ' + (error && error.message ? error.message : 'не удалось сохранить библиотеку. Изменения отменены.'));
        return false;
      }
    });
    this._libraryMutationQueue = task.catch(() => {});
    return task;
  }
  async mutateLibrary(label, mutator, options = {}) {
    const previous = this._libraryMutationQueue || Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      let rollback = clone(this.userData);
      let writeStarted = false;
      let freshReadFailed = false;
      try {
        if (this._libraryWriteBlocked) throw new Error('Запись временно заблокирована до успешной синхронизации библиотеки.');
        if (options.checkFresh !== false) {
          let fresh;
          try {
            fresh = await this.loadData();
          } catch (readError) {
            freshReadFailed = true;
            throw new Error('Не удалось перечитать актуальный data.json. Изменение отменено, чтобы не затереть данные.');
          }
          if (!fresh || typeof fresh !== 'object') {
            freshReadFailed = true;
            throw new Error('Актуальный data.json недоступен. Изменение отменено.');
          }
          const migrated = LibraryModel.migrateLibraryToV4(fresh, DEFAULT_CATEGORIES);
          const canonical = ensureLibraryShape(migrated.data);
          if (!libraryStatesEqual(canonical, this._libraryBaselineData || this.userData)) {
            const localPending = clone(this.userData);
            const baseSnapshot = clone(this._libraryBaselineData || this.userData);
            const conflictPath = await this.preserveLibraryConflictSnapshot('mutation-detected-external-change', localPending, canonical, baseSnapshot);
            this.userData = canonical;
            this._libraryBaselineData = clone(canonical);
            if (this.activeStudioModal) this.activeStudioModal.render();
            new Notice('Обнаружены внешние изменения библиотеки. ' + (conflictPath
              ? 'Локальная несохранённая версия сохранена отдельно: ' + conflictPath + '.'
              : 'Несохранённых локальных изменений не было; загружены актуальные данные.')
              + ' Повторите действие поверх актуальных данных.');
            return false;
          }
          this._libraryBaseline = JSON.stringify(canonical);
        }
        rollback = clone(this.userData);
        await mutator(this.userData);
        const expected = normalizeLibraryState(this.userData);
        expected.libraryRevision = Math.max(Number(expected.libraryRevision) || 0, Number(rollback.libraryRevision) || 0) + 1;
        const validation = LibraryModel.validateLibraryV4(expected);
        if (!validation.valid) throw new Error('Проверка библиотеки не пройдена: ' + validation.errors.slice(0, 5).join(' '));
        writeStarted = true;
        await this.saveData(expected);
        const persistedRaw = await this.loadData();
        if (!persistedRaw || typeof persistedRaw !== 'object') throw new Error('После записи data.json не удалось прочитать сохранённые данные.');
        const persisted = normalizeLibraryState(persistedRaw);
        const persistedValidation = LibraryModel.validateLibraryV4(persisted);
        if (!persistedValidation.valid) throw new Error('После записи найдены ошибки: ' + persistedValidation.errors.slice(0, 5).join(' '));
        if (!libraryStatesEqual(persisted, expected)) throw new Error('Состояние data.json после сохранения не совпадает с ожидаемым.');
        this.userData = persisted;
        this._libraryBaselineData = clone(persisted);
        this._libraryBaseline = JSON.stringify(persisted);
        if (options.refresh !== false) this.refreshGeneratedStyles();
        if (options.render !== false && this.activeStudioModal) this.activeStudioModal.render();
        return true;
      } catch (error) {
        this.userData = rollback;
        if (freshReadFailed) {
          this._libraryWriteBlocked = true;
          console.error('ESDS fresh read failed before mutation:', error);
          new Notice(label + ': ' + (error.message || 'не удалось прочитать data.json. Запись заблокирована.'));
          return false;
        }
        if (writeStarted) {
          try {
            await this.saveData(rollback);
            const restoredRaw = await this.loadData();
            if (!restoredRaw || !libraryStatesEqual(normalizeLibraryState(restoredRaw), normalizeLibraryState(rollback))) {
              throw new Error('Диск не подтвердил восстановление резервного состояния.');
            }
            this._libraryBaselineData = normalizeLibraryState(restoredRaw);
            this._libraryBaseline = stableStringify(this._libraryBaselineData);
          } catch (rollbackError) {
            this._libraryWriteBlocked = true;
            console.error('ESDS disk rollback failed:', rollbackError);
            new Notice('Не удалось подтвердить откат на диске. Запись заблокирована, чтобы не затереть данные.');
          }
        }
        console.error('ESDS library mutation failed (' + label + '):', error);
        new Notice(label + ': ' + (error && error.message ? error.message : 'изменения отменены.'));
        return false;
      }
    });
    this._libraryMutationQueue = task.catch(() => {});
    return task;
  }


  async refreshLibraryFromDisk() {
    try {
      const raw = await this.loadData();
      if (!raw || typeof raw !== 'object') throw new Error('data.json недоступен для проверки.');
      const migrated = LibraryModel.migrateLibraryToV4(raw, DEFAULT_CATEGORIES);
      const next = ensureLibraryShape(migrated.data);
      const validation = LibraryModel.validateLibraryV4(next);
      if (!validation.valid) throw new Error(validation.errors.slice(0, 8).join(' '));
      const changed = !libraryStatesEqual(next, this._libraryBaselineData || this.userData);
      if (changed) {
        const conflictPath = await this.preserveLibraryConflictSnapshot('refreshLibraryFromDisk', this.userData, next, this._libraryBaselineData || this.userData);
        this.userData = next;
        this._libraryBaselineData = clone(next);
        this._libraryBaseline = JSON.stringify(next);
        if (this.activeStudioModal) this.activeStudioModal.render();
        new Notice(conflictPath
          ? 'Перед операцией загружены актуальные данные. Локальная версия сохранена: ' + conflictPath
          : 'Перед операцией загружены актуальные изменения библиотеки из data.json / Sync.');
      }
      return true;
    } catch (error) {
      this._libraryWriteBlocked = true;
      console.error('ESDS fresh library read failed:', error);
      new Notice('Не удалось перечитать актуальный data.json. Изменение отменено, запись заблокирована.');
      return false;
    }
  }
  async onExternalSettingsChange() {
    if (this._externalSettingsTimer) window.clearTimeout(this._externalSettingsTimer);
    this._externalSettingsTimer = window.setTimeout(async () => {
      this._externalSettingsTimer = null;
      try {
        if (this._libraryMutationQueue) await this._libraryMutationQueue;
        const raw = await this.loadData();
        if (!raw || typeof raw !== 'object') throw new Error('Внешний data.json недоступен.');
        const migrated = LibraryModel.migrateLibraryToV4(raw, DEFAULT_CATEGORIES);
        const next = ensureLibraryShape(migrated.data);
        const validation = LibraryModel.validateLibraryV4(next);
        if (!validation.valid) throw new Error(validation.errors.slice(0, 5).join(' '));
        if (libraryStatesEqual(next, this._libraryBaselineData || this.userData)) return;
        const localSnapshot = clone(this.userData);
        const baseSnapshot = clone(this._libraryBaselineData || this.userData);
        const conflictPath = await this.preserveLibraryConflictSnapshot('onExternalSettingsChange', localSnapshot, next, baseSnapshot);
        this.userData = next;
        this._libraryBaselineData = clone(next);
        this._libraryBaseline = JSON.stringify(next);
        this._libraryWriteBlocked = false;
        if (this.activeStudioModal) this.activeStudioModal.render();
        new Notice(conflictPath
          ? 'Библиотека обновлена из Sync. Локальная несинхронизированная версия сохранена отдельно: ' + conflictPath
          : 'Библиотека обновлена из внешних изменений / Obsidian Sync.');
      } catch (error) {
        this._libraryWriteBlocked = true;
        console.error('ESDS external settings reload failed:', error);
        new Notice('Не удалось перечитать изменения библиотеки из Sync. Запись временно заблокирована, чтобы не затереть данные.');
      }
    }, 350);
  }
  async saveUserLibrary() {
    // Compatibility path for editor actions that still mutate before saving.
    const expected = clone(this.userData);
    const rollback = clone(this._libraryBaselineData || this.userData);
    return this._enqueueLibraryCommit('Сохранение библиотеки', expected, rollback);
  }


  refreshGeneratedStyles() {
    // Coalesce bursts of library CRUD into one generated-CSS rebuild.
    if (this._generatedStylesTimer) window.clearTimeout(this._generatedStylesTimer);
    this._generatedStylesTimer = window.setTimeout(() => {
      this._generatedStylesTimer = null;
      this._refreshGeneratedStylesNow();
    }, 32);
  }
  _refreshGeneratedStylesNow() {
    // User-generated CSS is optional. Avoid adding an empty style node for a fresh library.
    let style = this.generatedStyle;
    if (!style || !style.isConnected) {
      style = document.getElementById('esds-generated-user-styles');
    }
    const palettes = [...PALETTES.map(makePaletteCss), ...(this.userData.palettes || [])
      .filter(p => p && /^user-[a-z0-9-]+$/.test(p.id || '') && p.roles && ROLE_KEYS.every(k => isHexColor(p.roles[k])))
      .map(makePaletteCss)].join('\n');
    const backgrounds = (this.userData.backgrounds || [])
      .filter(bg => bg && /^bg-custom-[a-z0-9-]+$/.test(bg.id || '') && safeCssBackground(bg.light) && safeCssBackground(bg.dark || bg.light))
      .map(bg => {
        const light = bg.light;
        const dark = bg.dark || bg.light;
        const fg = isHexColor(bg.textColor) ? bg.textColor : '#302d31';
        const darkFg = isHexColor(bg.darkTextColor) ? bg.darkTextColor : '#e9eaf0';
        return `.markdown-preview-view.esds-note.${bg.id},.markdown-source-view.esds-note.${bg.id}{--note-background:${light};--esds-bg-fg:${fg};}\nbody.theme-dark .markdown-preview-view.esds-note:not([class*="esds-palette-"]).${bg.id},body.theme-dark .markdown-source-view.esds-note:not([class*="esds-palette-"]).${bg.id}{--note-background:${dark};--esds-bg-fg:${darkFg};}\n.esds-preview.${bg.id}{--note-background:${light};}\nbody.theme-dark .esds-preview:not([class*="esds-palette-"]).${bg.id}{--note-background:${dark};}\n.markdown-preview-view.esds-note.${bg.id},.markdown-source-view.esds-note.${bg.id}{color:var(--esds-bg-fg);--text-normal:var(--esds-bg-fg);}\n.markdown-preview-view.esds-note.${bg.id} h1,.markdown-preview-view.esds-note.${bg.id} h2,.markdown-preview-view.esds-note.${bg.id} h3,.markdown-preview-view.esds-note.${bg.id} h4,.markdown-preview-view.esds-note.${bg.id} h5,.markdown-preview-view.esds-note.${bg.id} h6{color:var(--esds-heading,var(--esds-bg-fg));}`;
      }).join('\n');
    const embeddedBackgrounds = (this.userData.palettes || []).map(makePaletteEmbeddedBackgroundCss).filter(Boolean).join('\n');
    const blockStyles = (this.userData.blockStyles || [])
      .map(normalizeBlockStyle)
      .map(makeBlockStyleCss)
      .join('\n');
    const generatedCss = [palettes, backgrounds, embeddedBackgrounds, blockStyles].filter(Boolean).join('\n');
    if (!generatedCss) {
      if (style) style.remove();
      this.generatedStyle = null;
      return;
    }
    if (!style) {
      style = document.createElement('style');
      style.id = 'esds-generated-user-styles';
    }
    if (style.textContent !== generatedCss) style.textContent = generatedCss;
    if (!style.isConnected) document.head.appendChild(style);
    this.generatedStyle = style;
  }
  async refreshNoteStyles(file = null) {
    try {
      if (!this.noteStyleCache) this.noteStyleCache = new Map();
      if (file) {
        if (file.extension !== 'md') return;
        try {
          const content = await this.app.vault.cachedRead(file);
          const saved = decodeNoteStyleMarker(content);
          const config = saved ? normalizeLocalNoteStyle(saved, saved.id) : null;
          const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
          const classes = normalizeClasses(frontmatter.cssclasses);
          const localClass = config ? `${NOTE_STYLE_CLASS_PREFIX}${config.id}` : '';
          if (config && classes.includes('esds-note') && classes.includes(localClass)) {
            this.noteStyleCache.set(file.path, config);
          } else {
            this.noteStyleCache.delete(file.path);
          }
        } catch (readError) {
          this.noteStyleCache.delete(file.path);
          console.warn('ESDS local note style read failed:', readError);
        }
      } else {
        this.noteStyleCache.clear();
        const files = this.app.vault.getMarkdownFiles().filter(noteFile => {
          const frontmatter = this.app.metadataCache.getFileCache(noteFile)?.frontmatter || {};
          return normalizeClasses(frontmatter.cssclasses).includes('esds-note');
        });
        // Scan sequentially to keep memory use predictable on Android devices.
        for (const noteFile of files) {
          try {
            const content = await this.app.vault.cachedRead(noteFile);
            const saved = decodeNoteStyleMarker(content);
            const config = saved ? normalizeLocalNoteStyle(saved, saved.id) : null;
            if (!config) continue;
            const frontmatter = this.app.metadataCache.getFileCache(noteFile)?.frontmatter || {};
            const classes = normalizeClasses(frontmatter.cssclasses);
            const localClass = `${NOTE_STYLE_CLASS_PREFIX}${config.id}`;
            if (classes.includes(localClass)) this.noteStyleCache.set(noteFile.path, config);
          } catch (readError) {
            console.warn('ESDS local note style scan skipped:', noteFile.path, readError);
          }
        }
      }
      this.updateNoteStyleCss();
    } catch (error) {
      console.error('ESDS local note styles refresh failed:', error);
    }
  }
  updateNoteStyleCss() {
    const rules = [...(this.noteStyleCache || new Map()).values()].map(makeLocalNoteStyleCss).filter(Boolean);
    const css = rules.join('\n');
    let style = this.noteStylesStyle;
    if (!style || !style.isConnected) style = document.getElementById('esds-note-local-styles');
    if (!css) {
      if (style) style.remove();
      this.noteStylesStyle = null;
      return;
    }
    if (!style) {
      style = document.createElement('style');
      style.id = 'esds-note-local-styles';
    }
    if (style.textContent !== css) style.textContent = css;
    if (!style.isConnected) document.head.appendChild(style);
    this.noteStylesStyle = style;
  }
  openStudio() {
    // Single instance: do not stack duplicate studio modals on rapid ribbon/command taps.
    if (this.activeStudioModal) {
      try {
        if (this.activeStudioModal.modalEl && this.activeStudioModal.modalEl.isConnected) {
          this.activeStudioModal.modalEl.focus();
          return;
        }
      } catch (_) { /* fall through to open a fresh modal */ }
      this.activeStudioModal = null;
    }
    const modal = new DesignStudioModal(this.app, this);
    this.activeStudioModal = modal;
    modal.open();
  }
  async exportLibraryDiagnostics() {
    try {
      // Read the actual stored settings before ensureLibraryShape or migration changes them.
      const raw = await this.loadData();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('data.json не удалось прочитать; диагностика по пустым данным запрещена.');
      }
      const includeNames = confirm('Диагностика содержит названия ваших палитр, фонов и категорий. Включить реальные названия в локальный JSON-отчёт? Нажмите «Отмена», чтобы экспортировать анонимизированный отчёт.');
      const now = new Date();
      const generatedAt = now.toISOString();
      const userAgent = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
      const platformLabel = /android/i.test(userAgent) ? 'Android'
        : /iphone|ipad|ipod/i.test(userAgent) ? 'iOS'
          : /windows/i.test(userAgent) ? 'Windows'
            : /macintosh|mac os/i.test(userAgent) ? 'macOS'
              : /linux/i.test(userAgent) ? 'Linux' : 'unknown';
      const chromeVersion = (userAgent.match(/(?:Chrome|CriOS)\/([0-9.]+)/i) || [])[1] || null;
      const kinds = ['palettes', 'backgrounds', 'blockStyles'];
      const details = {};
      let problemCount = 0;
      const collectionStats = {};

      for (const kind of kinds) {
        const categories = raw.categories && Array.isArray(raw.categories[kind]) ? raw.categories[kind] : [];
        const itemKey = kind;
        const items = Array.isArray(raw[itemKey]) ? raw[itemKey] : [];
        const categoryById = new Map();
        const idGroups = new Map();
        const nameGroups = new Map();
        const siblingNameGroups = new Map();
        const emptyCategoryIds = [];
        const invalidCategoryIds = [];

        for (const node of categories) {
          if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
          const id = typeof node.id === 'string' ? node.id.trim() : '';
          if (!id) {
            invalidCategoryIds.push({ id: node.id === undefined ? null : node.id, name: includeNames ? (node.name || '') : undefined });
            continue;
          }
          if (!idGroups.has(id)) idGroups.set(id, []);
          idGroups.get(id).push(node);
          if (!categoryById.has(id)) categoryById.set(id, node);
          const normalizedName = String(node.name || '').trim().toLocaleLowerCase();
          if (normalizedName) {
            if (!nameGroups.has(normalizedName)) nameGroups.set(normalizedName, []);
            nameGroups.get(normalizedName).push(node);
            const parentId = typeof node.parentId === 'string' ? node.parentId : '';
            const siblingKey = parentId + '\u0000' + normalizedName;
            if (!siblingNameGroups.has(siblingKey)) siblingNameGroups.set(siblingKey, []);
            siblingNameGroups.get(siblingKey).push(node);
          }
        }

        const duplicateCategoryIds = [];
        idGroups.forEach((nodes, id) => {
          if (nodes.length > 1) duplicateCategoryIds.push({
            id,
            count: nodes.length,
            names: includeNames ? nodes.map(node => String(node.name || '')) : undefined
          });
        });
        const duplicateSiblingNames = [];
        siblingNameGroups.forEach((nodes, key) => {
          if (nodes.length > 1) duplicateSiblingNames.push({
            parentId: key.split('\u0000')[0] || '',
            name: includeNames ? String(nodes[0].name || '') : undefined,
            categoryIds: nodes.map(node => String(node.id || ''))
          });
        });
        const duplicateNamesAcrossBranches = [];
        nameGroups.forEach(nodes => {
          const parents = new Set(nodes.map(node => String(node.parentId || '')));
          if (nodes.length > 1 && parents.size > 1) duplicateNamesAcrossBranches.push({
            name: includeNames ? String(nodes[0].name || '') : undefined,
            categoryIds: nodes.map(node => String(node.id || '')),
            parentIds: nodes.map(node => String(node.parentId || ''))
          });
        });

        const orphanParents = [];
        const selfParents = [];
        const cycles = [];
        const categoryPath = node => {
          const parts = [];
          const seen = new Set();
          let current = node;
          while (current && current.id && !seen.has(String(current.id)) && parts.length < 64) {
            seen.add(String(current.id));
            parts.unshift(String(includeNames ? (current.name || '') : current.id));
            current = current.parentId ? categoryById.get(String(current.parentId)) : null;
          }
          return parts.join('/');
        };
        for (const node of categories) {
          if (!node || typeof node !== 'object') continue;
          const id = String(node.id || '');
          const parentId = typeof node.parentId === 'string' ? node.parentId : '';

          if (parentId && parentId === id) selfParents.push({ id: id || null, name: includeNames ? (node.name || '') : undefined });
          else if (parentId && !categoryById.has(parentId)) orphanParents.push({ id: id || null, parentId, name: includeNames ? (node.name || '') : undefined });
          if (id) {
            const seen = new Set([id]);
            let current = node;
            while (current && current.parentId && categoryById.has(String(current.parentId))) {
              const nextId = String(current.parentId);
              if (seen.has(nextId)) {
                cycles.push({ categoryId: id, at: nextId });
                break;
              }
              seen.add(nextId);
              current = categoryById.get(nextId);
            }
          }
        }

        const directCounts = new Map(categories.filter(node => node && node.id).map(node => [String(node.id), 0]));
        const orphanItems = [];
        const itemsWithoutCategoryId = [];
        const itemsWithoutId = [];
        const itemIdGroups = new Map();
        const displayNameMismatches = [];
        for (const item of items) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
          const itemId = typeof item.id === 'string' ? item.id.trim() : '';
          if (!itemId) itemsWithoutId.push({ name: includeNames ? (item.name || item.label || '') : undefined });
          else {
            if (!itemIdGroups.has(itemId)) itemIdGroups.set(itemId, []);
            itemIdGroups.get(itemId).push(item);
          }
          const categoryId = typeof item.categoryId === 'string' ? item.categoryId : '';
          if (!categoryId) {
            itemsWithoutCategoryId.push({
              id: itemId || null,
              name: includeNames ? (item.name || item.label || '') : undefined,
              category: includeNames ? (item.category || '') : undefined,
              group: includeNames ? (item.group || '') : undefined
            });
            continue;
          }
          const category = categoryById.get(categoryId);
          if (!category) {
            orphanItems.push({ id: itemId || null, categoryId, name: includeNames ? (item.name || item.label || '') : undefined });
            continue;
          }
          directCounts.set(categoryId, (directCounts.get(categoryId) || 0) + 1);
          const expected = String(category.name || '').trim();
          const fields = kind === 'backgrounds' ? ['group', 'category'] : ['category'];
          const mismatched = fields.filter(field => typeof item[field] === 'string'
            && item[field].trim() && item[field].trim() !== expected);
          if (mismatched.length) displayNameMismatches.push({
            id: itemId || null,
            categoryId,
            fields: mismatched,
            actual: includeNames ? Object.fromEntries(mismatched.map(field => [field, item[field]])) : undefined,
            expected: includeNames ? expected : undefined
          });
        }
        const duplicateItemIds = [];
        itemIdGroups.forEach((rows, id) => { if (rows.length > 1) duplicateItemIds.push({ id, count: rows.length }); });

        const descendantIds = (rootId) => {
          const found = new Set();
          const queue = [String(rootId)];
          while (queue.length) {
            const parentId = queue.shift();
            for (const child of categories) {
              if (!child || String(child.parentId || '') !== parentId || !child.id) continue;
              const childId = String(child.id);
              if (found.has(childId) || childId === String(rootId)) continue;
              found.add(childId);
              queue.push(childId);
            }
          }
          return found;
        };
        const categoryCounts = categories.filter(node => node && node.id).map(node => {
          const id = String(node.id);
          const direct = directCounts.get(id) || 0;
          const descendants = descendantIds(id);
          let aggregate = direct;
          descendants.forEach(childId => { aggregate += directCounts.get(childId) || 0; });
          const path = categoryPath(node);
          return {
            id,
            name: includeNames ? String(node.name || '') : undefined,
            parentId: String(node.parentId || ''),
            path: includeNames ? path : undefined,
            order: Number.isFinite(Number(node.order)) ? Number(node.order) : null,
            protected: node.protected === true,
            directItems: direct,
            aggregateItems: aggregate,
            hasItemsOnlyInDescendants: direct === 0 && aggregate > 0
          };
        });
        const emptyCategories = categoryCounts.filter(node => node.aggregateItems === 0)
          .map(node => ({ id: node.id, name: node.name, parentId: node.parentId, path: node.path }));
        const descendantOnlyCategories = categoryCounts.filter(node => node.hasItemsOnlyInDescendants)
          .map(node => ({ id: node.id, name: node.name, parentId: node.parentId, path: node.path, aggregateItems: node.aggregateItems }));
        const categoryExport = categories.map(node => ({
          id: node?.id || null,
          name: includeNames ? (node?.name || '') : undefined,
          parentId: typeof node?.parentId === 'string' ? node.parentId : '',
          protected: node?.protected === true,
          order: Number.isFinite(Number(node?.order)) ? Number(node.order) : null
        }));
        const itemExport = items.map(item => ({
          id: item?.id || null,
          name: includeNames ? (item?.name || item?.label || '') : undefined,
          categoryId: typeof item?.categoryId === 'string' ? item.categoryId : null,
          category: includeNames ? (item?.category || '') : undefined,
          group: kind === 'backgrounds' && includeNames ? (item?.group || '') : undefined
        }));
        details[kind] = {
          categories: categoryExport,
          items: itemExport,
          invalidCategoryIds,
          duplicateCategoryIds,
          duplicateSiblingNames,
          duplicateNamesAcrossBranches,
          orphanParents,
          selfParents,
          categoryCycles: cycles,
          itemsWithoutId,
          duplicateItemIds,
          itemsWithoutCategoryId,
          orphanItems,
          displayNameMismatches,
          categoryCounts,
          emptyCategories,
          descendantOnlyCategories
        };
        collectionStats[kind] = {
          items: items.length,
          categories: categories.length,
          itemsWithCategoryId: items.length - itemsWithoutCategoryId.length,
          invalidCategoryReferences: orphanItems.length,
          categoriesWithoutAnyItems: emptyCategories.length
        };
        problemCount += invalidCategoryIds.length + duplicateCategoryIds.length + duplicateSiblingNames.length
          + duplicateNamesAcrossBranches.length + orphanParents.length + selfParents.length + cycles.length
          + itemsWithoutId.length + duplicateItemIds.length + itemsWithoutCategoryId.length
          + orphanItems.length + displayNameMismatches.length;
      }

      let migrationPreview = null;
      try {
        const migrated = LibraryModel.migrateLibraryToV4(raw, DEFAULT_CATEGORIES);
        const validation = LibraryModel.validateLibraryV4(migrated.data);
        migrationPreview = {
          valid: validation.valid,
          schemaFrom: migrated.report.schemaFrom,
          assignedById: migrated.report.assignedById,
          assignedByPath: migrated.report.assignedByPath,
          assignedByName: migrated.report.assignedByName,
          fallbackItems: migrated.report.fallbackItems,
          repairedParents: migrated.report.repairedParents,
          issues: includeNames ? migrated.report.issues : migrated.report.issues.map(issue => ({
            type: issue.type, kind: issue.kind, id: issue.id || null, oldId: issue.oldId || null, newId: issue.newId || null
          }))
        };
      } catch (error) {
        migrationPreview = { valid: false, error: error.message || 'Ошибка миграции' };
      }

      const report = {
        plugin: 'English Study Design Studio',
        pluginVersion: this.manifest && this.manifest.version || null,
        generatedAt,
        sourceSchemaVersion: raw.schemaVersion || 1,
        requiredSchemaVersion: 4,
        includesRealNames: includeNames,
        environment: {
          obsidianVersion: this.app && this.app.version || null,
          platform: platformLabel,
          isMobile: !!(this.app && this.app.isMobile),
          userAgent: userAgent || null,
          webView: { engine: chromeVersion ? 'Chromium' : null, version: chromeVersion }
        },
        counts: {
          palettes: Array.isArray(raw.palettes) ? raw.palettes.length : 0,
          backgrounds: Array.isArray(raw.backgrounds) ? raw.backgrounds.length : 0,
          blockStyles: Array.isArray(raw.blockStyles) ? raw.blockStyles.length : 0,
          categories: kinds.reduce((sum, kind) => sum + (raw.categories && Array.isArray(raw.categories[kind]) ? raw.categories[kind].length : 0), 0)
        },
        collectionStats,
        categories: details,
        migrationPreview,
        problemCount,
        reportSizeBytes: 0
      };
      const adapter = this.app.vault.adapter;
      const folder = 'ESDS Exports';
      if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
      const stamp = generatedAt.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, '').replace('T', '-');
      let serialized = JSON.stringify(report, null, 2);
      for (let pass = 0; pass < 3; pass++) {
        report.reportSizeBytes = new TextEncoder().encode(serialized).length;
        serialized = JSON.stringify(report, null, 2);
      }
      const path = folder + '/esds-diagnostics-' + stamp + '.json';
      await adapter.write(path, serialized);
      new Notice('Диагностика сохранена: ' + path + ' · проблем найдено: ' + problemCount);
    } catch (error) {
      console.error('ESDS diagnostics export failed:', error);
      new Notice('Не удалось экспортировать диагностику: ' + (error.message || 'ошибка чтения/записи.'));
    }
  }

};
