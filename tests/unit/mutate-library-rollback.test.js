'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Model, freshLibrary, snapshot, defaults } = require('../helpers/library-fixture');

function clone(v) { return JSON.parse(JSON.stringify(v)); }

/**
 * In-memory stand-in for Plugin.mutateLibrary core safety:
 * mutate on working copy, validate, optional fail, rollback.
 */
function simulateMutate(userData, mutator, { failAfterMutate = false, failValidation = false } = {}) {
  const rollback = clone(userData);
  try {
    mutator(userData);
    if (failValidation) {
      userData.categories = null;
    }
    const validation = Model.validateLibraryV4(userData);
    if (!validation.valid) throw new Error('validation: ' + validation.errors[0]);
    if (failAfterMutate) throw new Error('simulated write failure');
    const serialized = JSON.stringify(userData);
    const reloaded = Model.migrateLibraryToV4(JSON.parse(serialized), defaults).data;
    Object.keys(userData).forEach(k => delete userData[k]);
    Object.assign(userData, reloaded);
    return { ok: true, rollback };
  } catch (error) {
    Object.keys(userData).forEach(k => delete userData[k]);
    Object.assign(userData, rollback);
    return { ok: false, error, rollback };
  }
}

test('P0: failed mutation restores exact pre-mutation library including items', () => {
  const data = freshLibrary();
  const cat = Model.createCategory(data, 'palettes', 'Keep', '');
  data.palettes.push({ id: 'precious', name: 'Precious', categoryId: cat.id, category: 'Keep' });
  const before = snapshot(data);
  const result = simulateMutate(data, d => {
    Model.createCategory(d, 'palettes', 'Temp', '');
    d.palettes.push({ id: 'ephemeral', name: 'Ephemeral', categoryId: cat.id, category: 'Keep' });
  }, { failAfterMutate: true });
  assert.equal(result.ok, false);
  assert.deepEqual(snapshot(data), before);
  assert.ok(data.palettes.some(p => p.id === 'precious'));
  assert.ok(!data.palettes.some(p => p.id === 'ephemeral'));
});

test('P0: failed validation after mutate does not keep broken categories=null', () => {
  const data = freshLibrary();
  data.palettes.push({ id: 'p1', name: 'P', categoryId: 'mine-p', category: 'Мои палитры' });
  const before = snapshot(data);
  const result = simulateMutate(data, d => {
    Model.createCategory(d, 'palettes', 'X', '');
  }, { failValidation: true });
  assert.equal(result.ok, false);
  assert.deepEqual(snapshot(data), before);
  assert.ok(Array.isArray(data.categories.palettes));
  assert.equal(Model.validateLibraryV4(data).valid, true);
});

test('P0: cascade delete removes nested items and leaves protected categories', () => {
  const data = freshLibrary();
  const root = Model.createCategory(data, 'palettes', 'Root', '');
  const child = Model.createCategory(data, 'palettes', 'Child', root.id);
  data.palettes.push(
    { id: 'a', name: 'A', categoryId: root.id, category: 'Root' },
    { id: 'b', name: 'B', categoryId: child.id, category: 'Child' }
  );
  data.favoriteItems = [{ kind: 'palette', id: 'a' }, { kind: 'palette', id: 'b' }];
  Model.deleteCategory(data, 'palettes', root.id, { items: 'delete', children: 'cascade' });
  assert.equal(data.palettes.length, 0);
  assert.equal(data.favoriteItems.length, 0);
  assert.ok(data.categories.palettes.every(c => c.id !== root.id && c.id !== child.id));
  assert.ok(data.categories.palettes.some(c => c.protected));
});

test('P0: promote+move does not delete child items, only reparents tree', () => {
  const data = freshLibrary();
  const root = Model.createCategory(data, 'palettes', 'Root', '');
  const child = Model.createCategory(data, 'palettes', 'Child', root.id);
  data.palettes.push({ id: 'b', name: 'B', categoryId: child.id, category: 'Child' });
  Model.deleteCategory(data, 'palettes', root.id, { items: 'move', children: 'promote' });
  assert.ok(data.palettes.find(p => p.id === 'b'));
  assert.equal(data.palettes.find(p => p.id === 'b').categoryId, child.id);
  const childNode = data.categories.palettes.find(c => c.id === child.id);
  assert.equal(childNode.parentId, '');
  assert.ok(!data.categories.palettes.find(c => c.id === root.id));
});

test('P0: concurrent simulated mutations serialize via queue pattern', async () => {
  const data = freshLibrary();
  let chain = Promise.resolve();
  const enqueue = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
  const order = [];
  const p1 = enqueue(async () => {
    order.push('a-start');
    await new Promise(r => setTimeout(r, 20));
    Model.createCategory(data, 'palettes', 'A', '');
    order.push('a-end');
  });
  const p2 = enqueue(async () => {
    order.push('b-start');
    Model.createCategory(data, 'palettes', 'B', '');
    order.push('b-end');
  });
  await Promise.all([p1, p2]);
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);
  assert.ok(data.categories.palettes.some(c => c.name === 'A'));
  assert.ok(data.categories.palettes.some(c => c.name === 'B'));
});
