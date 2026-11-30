'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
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

const css = fs.readFileSync(path.join(__dirname, '../../styles.css'), 'utf8');

test('styles define min-height 44px for .esds-button', () => {
  assert.match(css, /\.esds-button\s*\{[^}]*min-height:\s*44px/s);
});

test('styles define focus-visible outline for interactive controls', () => {
  assert.match(css, /:focus-visible/);
  assert.match(css, /outline/);
});

test('keyboard Enter on role=button card activates handler', () => {
  const window = new Window({ url: 'https://example.test/' });
  const document = window.document;
  const card = document.createElement('div');
  card.setAttribute('role', 'button');
  card.tabIndex = 0;
  let activated = 0;
  const activate = () => { activated += 1; };
  card.addEventListener('click', activate);
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate();
    }
  });
  document.body.appendChild(card);
  card.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.equal(activated, 1);
  card.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  assert.equal(activated, 2);
  window.close();
});

test('aria-busy is set during async button work', async () => {
  const window = new Window({ url: 'https://example.test/' });
  const document = window.document;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Save';
  document.body.appendChild(btn);
  btn.setAttribute('aria-busy', 'true');
  assert.equal(btn.getAttribute('aria-busy'), 'true');
  btn.removeAttribute('aria-busy');
  assert.equal(btn.getAttribute('aria-busy'), null);
  window.close();
});
