# ESDS UI Audit Baseline

**Date:** 2026-11-30  
**Source branch:** `fix/categories-id-safe-library-v4-ci-followup`  
**Source commit:** `89d76bbcef8b8b8124ad489fde61164d69224b0a`  
**Feature branch:** `fix/esds-ui-audit-category-order-and-baseline`  
**Plugin version (manifest):** 0.9.35  
**isDesktopOnly:** false  

## Environment used for baseline

- Node: current CI-compatible (syntax + node:test)
- Tests executed: `node --check main.js`, `node --check library-model.js`, `node --test tests/*.js`
- Result: 46/46 existing tests PASS
- Physical Android device: **NOT AVAILABLE** in this environment → Android checklist remains BLOCKED / NOT TESTED
- Playwright / Appium / real Obsidian vault UI: not run in this session

## Confirmed static findings (from TZ + code)

1. **P1 CategoryManagerModal order arrows** — FIXED in this branch.  
   Previously: global `list` sorted by `order`, ↑/↓ used `list[index±1]` then checked `parentId`.  
   On parent boundaries an arrow could be visible but the mutate threw / no-op.  
   Now: siblings grouped by `parentId`, arrows only among true siblings, swap only same-parent pairs.  
   `data-esds-action` added for the two controls.

2. Remaining high-priority items from TZ (still open):  
   - Context menu lifecycle / single popover helper / listener cleanup  
   - Menu positioning (measure real size, safe area, scroll)  
   - Clipboard helper with fallback + success-only-after-copy  
   - Unified async busy-state for save/import/export buttons  
   - Nested interactive cards / role=button + inner buttons  
   - Bulk category selection semantics (direct vs subtree, no double-count)  
   - Full control inventory + test IDs on all interactive elements  
   - Playwright E2E + physical Android matrix

## What this branch claims

- Correct sibling-scoped reorder UI for CategoryManagerModal (all three trees).  
- Existing 46 model/ZIP tests still green.  
- No change to data schema, migration, or protected categories.  
- No claim of full TZ completion, full Android PASS, or complete control inventory.

## Next required steps (per TZ)

1. Complete `docs/ui-control-inventory.md` (read-only scan of every interactive control).  
2. Fix menu lifecycle + clipboard + busy-state helpers with tests.  
3. Add component / Playwright coverage where feasible.  
4. Physical Android verification on a real device (USB debugging + chrome://inspect).  
5. Only after gates: release ZIP from exact tested commit, no user `data.json`.


## Build artifact

- Feature commits: see `git log --oneline 89d76bb..HEAD`
- Latest HEAD at packaging time: see release zip name `esds-<shortsha>.zip`
- ZIP excludes user `data.json` by design
- Tests at packaging: `node --test tests/` must be green
