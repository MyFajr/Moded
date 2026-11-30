'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('module');
const path = require('path');
function loadHappyDom() {
  const candidates = [
    path.join(__dirname, '../../package.json'),
    '/tmp/esds-deps4/package.json',
    '/tmp/esds-deps2/package.json'
  ];
  for (const pkg of candidates) {
    try { return createRequire(pkg)('happy-dom'); } catch (_) {}
  }
  return require('happy-dom');
}
const { Window } = loadHappyDom();

async function esdsRunBusy(button, options, work) {
  if (!button || button.disabled || button.dataset.esdsBusy === '1') return false;
  const busyText = options && options.busyText != null ? options.busyText : '…';
  const originalText = button.textContent;
  button.disabled = true;
  button.dataset.esdsBusy = '1';
  button.setAttribute('aria-busy', 'true');
  if (busyText) button.textContent = busyText;
  try {
    return await work();
  } finally {
    button.disabled = false;
    delete button.dataset.esdsBusy;
    button.removeAttribute('aria-busy');
    button.textContent = originalText;
  }
}

test('DOM button busy state prevents double click handler side effects', async () => {
  const window = new Window({ url: 'https://example.test/' });
  const document = window.document;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Apply';
  btn.setAttribute('data-esds-action', 'studio.apply-note');
  document.body.appendChild(btn);
  let clicks = 0;
  btn.addEventListener('click', () => {
    esdsRunBusy(btn, { busyText: 'Applying…' }, async () => {
      clicks += 1;
      await new Promise(r => setTimeout(r, 25));
      return true;
    });
  });
  btn.click();
  btn.click();
  await new Promise(r => setTimeout(r, 60));
  assert.equal(clicks, 1);
  assert.equal(btn.disabled, false);
  assert.equal(btn.getAttribute('data-esds-action'), 'studio.apply-note');
  assert.equal(btn.textContent, 'Apply');
  window.close();
});

test('menu popover dismiss pattern removes outside listeners (contract)', () => {
  const window = new Window({ url: 'https://example.test/' });
  const document = window.document;
  let pointerHandlers = 0;
  let keyHandlers = 0;
  const originalAdd = document.addEventListener.bind(document);
  const originalRemove = document.removeEventListener.bind(document);
  document.addEventListener = (type, fn, opts) => {
    if (type === 'pointerdown') pointerHandlers += 1;
    if (type === 'keydown') keyHandlers += 1;
    return originalAdd(type, fn, opts);
  };
  document.removeEventListener = (type, fn, opts) => {
    if (type === 'pointerdown') pointerHandlers -= 1;
    if (type === 'keydown') keyHandlers -= 1;
    return originalRemove(type, fn, opts);
  };

  const pop = document.body.appendChild(document.createElement('div'));
  const onPointer = () => {};
  const onKey = (e) => { if (e.key === 'Escape') dismiss(); };
  let open = true;
  function dismiss() {
    if (!open) return;
    open = false;
    document.removeEventListener('pointerdown', onPointer, true);
    document.removeEventListener('keydown', onKey, true);
    pop.remove();
  }
  document.addEventListener('pointerdown', onPointer, true);
  document.addEventListener('keydown', onKey, true);
  assert.equal(pointerHandlers, 1);
  assert.equal(keyHandlers, 1);
  dismiss();
  assert.equal(pointerHandlers, 0);
  assert.equal(keyHandlers, 0);
  dismiss();
  assert.equal(pointerHandlers, 0);
  window.close();
});

test('nested button click does not fire parent card handler when stopPropagation used', () => {
  const window = new Window({ url: 'https://example.test/' });
  const document = window.document;
  const card = document.createElement('div');
  card.setAttribute('role', 'button');
  let cardClicks = 0;
  let menuClicks = 0;
  card.addEventListener('click', () => { cardClicks += 1; });
  const menu = document.createElement('button');
  menu.type = 'button';
  menu.textContent = '⋯';
  menu.setAttribute('data-esds-action', 'item.menu.open');
  menu.addEventListener('click', (e) => { e.stopPropagation(); menuClicks += 1; });
  card.appendChild(menu);
  document.body.appendChild(card);
  menu.click();
  assert.equal(menuClicks, 1);
  assert.equal(cardClicks, 0);
  card.click();
  assert.equal(cardClicks, 1);
  window.close();
});
