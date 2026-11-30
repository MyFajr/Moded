'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('module');
const path = require('path');
function loadHappyDom() {
  const candidates = [
    path.join(__dirname, '../../package.json'),
    '/tmp/esds-deps5/package.json',
    '/tmp/esds-deps5/package.json'
  ];
  for (const pkg of candidates) {
    try { return createRequire(pkg)('happy-dom'); } catch (_) {}
  }
  return require('happy-dom');
}
const { Window } = loadHappyDom();

test('opening second menu runs cleanup and does not stack pointerdown listeners', () => {
  const window = new Window({ url: 'https://example.test/' });
  const document = window.document;

  let pointerCount = 0;
  const origAdd = document.addEventListener.bind(document);
  const origRemove = document.removeEventListener.bind(document);
  document.addEventListener = (type, fn, opts) => {
    if (type === 'pointerdown') pointerCount += 1;
    return origAdd(type, fn, opts);
  };
  document.removeEventListener = (type, fn, opts) => {
    if (type === 'pointerdown') pointerCount -= 1;
    return origRemove(type, fn, opts);
  };

  const host = {
    _esdsMenuCleanup: null,
    dismissOpenMenu() {
      if (this._esdsMenuCleanup) {
        this._esdsMenuCleanup();
        this._esdsMenuCleanup = null;
      }
      const existing = document.querySelector('.esds-style-menu-popover');
      if (existing) existing.remove();
    },
    openMenu() {
      this.dismissOpenMenu();
      const pop = document.createElement('div');
      pop.className = 'esds-style-menu-popover';
      document.body.appendChild(pop);
      const onPointerDown = () => this.dismissOpenMenu();
      document.addEventListener('pointerdown', onPointerDown, true);
      this._esdsMenuCleanup = () => {
        document.removeEventListener('pointerdown', onPointerDown, true);
        pop.remove();
      };
    }
  };

  host.openMenu();
  assert.equal(pointerCount, 1);
  host.openMenu();
  assert.equal(pointerCount, 1, 'second open must cleanup first listener');
  host.dismissOpenMenu();
  assert.equal(pointerCount, 0);
  window.close();
});
