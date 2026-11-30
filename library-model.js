'use strict';

function clone(value) {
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

module.exports = {
  clone, pathOf, descendantIds, categoryCounts, validateLibraryV4,
  migrateLibraryToV4, createCategory, renameCategory, moveCategory, deleteCategory, swapCategoryOrder,
  suggestUniqueName, fallbackNameFor, itemKeyFor, displayFieldFor, makeFallback,
  repairPaletteBackgroundLinks
};
