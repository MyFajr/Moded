# Final acceptance report

**Branch:** `fix/esds-ui-audit-category-order-and-baseline`  
**HEAD:** `2197d45`  
**Base:** `89d76bb`

## Automated results (this environment)

| Suite | Result |
|-------|--------|
| `node --check` | PASS |
| Unit + component | **109 PASS / 0 FAIL** |
| Playwright E2E | **10 PASS / 0 FAIL** |
| **Total** | **119 PASS** |

## What is covered without Android

- Category/item CRUD, protected guards, sibling reorder, parentId integrity
- Persistence simulation (mutate → JSON → migrate/reload)
- JSON export/import id preservation
- ZIP parser security (CRC, encryption, ZIP64, path `..` skip parity with main.js)
- Clipboard success/fallback/empty contracts
- Async busy double-click + aria-busy + DOM nested clicks
- Keyboard Enter/Space on role=button, CSS 44px / focus-visible contracts
- Playwright: apply/reset/remove busy, menu Escape, navigation, mobile+landscape viewports
- Full `data-esds-action` inventory matrix + handler presence

## CI

Workflow definition: `docs/github-actions-regression.yml`  
Active `.github/workflows/` update requires a GitHub token with **workflow** scope (current PAT lacks it).

## BLOCKED (physical Android only)

Obsidian Mobile WebView, system file picker, system clipboard, TalkBack, real touch/gestures, safe-area, cold-start on device.
