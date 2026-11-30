# Test strategy

## Automated (available now)

```bash
node --check main.js
node --check library-model.js
node --test tests/
```

Current: 57 tests (categories + zip + ui-controls inventory contracts).

## Component / Playwright

Not yet installed. Recommended later:

```bash
npm init -y
npm i -D playwright happy-dom
```

Do not claim mobile WebView coverage from Playwright alone.

## Android physical

Protocol in TZ section 14. Status for this environment: **BLOCKED / NOT TESTED**.
