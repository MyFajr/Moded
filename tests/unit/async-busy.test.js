'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

/** Pure reimplementation of esdsRunBusy contract used by main.js — behavioral unit test without Obsidian. */
async function esdsRunBusy(button, options, work) {
  if (!button || button.disabled || button.dataset.esdsBusy === '1') return false;
  const busyText = options && options.busyText != null ? options.busyText : '…';
  const successText = options && options.successText;
  const originalText = button.textContent;
  button.disabled = true;
  button.dataset.esdsBusy = '1';
  button.setAttribute('aria-busy', 'true');
  if (busyText) button.textContent = busyText;
  try {
    const result = await work();
    if (successText && result) {
      button.textContent = successText;
      await new Promise(r => setTimeout(r, 10));
    }
    return result;
  } finally {
    button.disabled = false;
    delete button.dataset.esdsBusy;
    button.removeAttribute('aria-busy');
    button.textContent = originalText;
  }
}

function fakeButton(text) {
  return {
    textContent: text,
    disabled: false,
    dataset: {},
    setAttribute(k, v) { this['attr_' + k] = v; },
    removeAttribute(k) { delete this['attr_' + k]; }
  };
}

test('esdsRunBusy blocks concurrent double invocation', async () => {
  const btn = fakeButton('Save');
  let runs = 0;
  const slow = () => esdsRunBusy(btn, { busyText: 'Busy…' }, async () => {
    runs += 1;
    await new Promise(r => setTimeout(r, 30));
    return true;
  });
  const p1 = slow();
  const p2 = slow();
  const [a, b] = await Promise.all([p1, p2]);
  assert.equal(runs, 1);
  assert.equal(a, true);
  assert.equal(b, false);
  assert.equal(btn.disabled, false);
  assert.notEqual(btn.dataset.esdsBusy, '1');
  assert.equal(btn.textContent, 'Save');
});

test('esdsRunBusy restores state after thrown error', async () => {
  const btn = fakeButton('Apply');
  await assert.rejects(() => esdsRunBusy(btn, { busyText: '…' }, async () => {
    throw new Error('fail');
  }), /fail/);
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, 'Apply');
  assert.notEqual(btn.dataset.esdsBusy, '1');
});

test('esdsRunBusy sets aria-busy during work', async () => {
  const btn = fakeButton('Go');
  let seenBusy = false;
  await esdsRunBusy(btn, { busyText: 'Working' }, async () => {
    seenBusy = btn['attr_aria-busy'] === 'true';
    return true;
  });
  assert.equal(seenBusy, true);
});
