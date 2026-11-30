# Test strategy

## Automated

```bash
node --check main.js
node --check library-model.js
node --test tests/
```

CI (GitHub Actions) runs `node --test tests/` on every push to the branches listed
in `.github/workflows/categories-regression.yml`.

v4 cycle additions:

- `tests/unit/category-protection.test.js` — full deletion semantics: no blocking
  protection anywhere, deleted built-in defaults stay deleted (tombstones),
  items move to a safe fallback.
- `tests/unit/zip-destination.test.js` — exact destination IDs for palettes and
  backgrounds, post-import open location (real final category or nearest common
  ancestor), honest partial-import reporting.

## Component / Playwright

```bash
npm run test:e2e
```

Do not claim mobile WebView coverage from Playwright alone.

## Android physical

Protocol in TZ section 14. Status for this environment: **BLOCKED / NOT TESTED**.
