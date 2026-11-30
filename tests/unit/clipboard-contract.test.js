'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

/** Contract of esdsCopyToClipboard: success only when write succeeds or fallback succeeds. */
async function esdsCopyToClipboard(text, deps) {
  const value = String(text ?? '');
  if (!value) return false;
  if (deps.clipboardWrite) {
    try {
      await deps.clipboardWrite(value);
      return true;
    } catch (_) { /* fall through */ }
  }
  if (deps.execCommandCopy) {
    try {
      return !!deps.execCommandCopy(value);
    } catch (_) {
      return false;
    }
  }
  return false;
}

test('clipboard success path via async write', async () => {
  let written = null;
  const ok = await esdsCopyToClipboard('hello', {
    clipboardWrite: async (t) => { written = t; },
    execCommandCopy: () => false
  });
  assert.equal(ok, true);
  assert.equal(written, 'hello');
});

test('clipboard falls back when write rejects', async () => {
  let fallback = null;
  const ok = await esdsCopyToClipboard('x', {
    clipboardWrite: async () => { throw new Error('denied'); },
    execCommandCopy: (t) => { fallback = t; return true; }
  });
  assert.equal(ok, true);
  assert.equal(fallback, 'x');
});

test('clipboard returns false when all paths fail', async () => {
  const ok = await esdsCopyToClipboard('x', {
    clipboardWrite: async () => { throw new Error('denied'); },
    execCommandCopy: () => false
  });
  assert.equal(ok, false);
});

test('clipboard empty string is not success', async () => {
  const ok = await esdsCopyToClipboard('', {
    clipboardWrite: async () => {},
    execCommandCopy: () => true
  });
  assert.equal(ok, false);
});
