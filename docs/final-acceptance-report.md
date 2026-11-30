# Final acceptance report (partial — code/agent environment)

**Branch:** `fix/esds-ui-audit-category-order-and-baseline`  
**Base:** `89d76bbcef8b8b8124ad489fde61164d69224b0a`  
**HEAD:** see `git rev-parse HEAD`  
**Date:** 2026-11-30  

## Overall status: PARTIAL

Not a full TZ PASS. Physical Android **BLOCKED**. Inventory not 100% of ~147 buttons. Critical P1 functional defects addressed in code with unit/source contracts.

## Automated results

| Check | Result |
|-------|--------|
| `node --check main.js` | PASS |
| `node --check library-model.js` | PASS |
| `node --test tests/` | **58 PASS** |
| Physical Android matrix | **NOT TESTED / BLOCKED** |
| Playwright E2E | **NOT RUN** (not installed) |

## P1 from TZ static audit

| ID | Result |
|----|--------|
| Category order siblings | FIXED + model API + tests |
| Menu lifecycle / Escape / cleanup | FIXED |
| Menu positioning | IMPROVED |
| Clipboard | FIXED |
| Async busy primary/bulk | FIXED for major paths |
| Bulk category palette move semantics | CLARIFIED (direct only) |
| Single studio instance | FIXED |

## Artifacts

- `docs/ui-control-inventory.md`
- `tests/fixtures/ui-controls.json` (~68 action IDs)
- `docs/functional-defects.md`
- `docs/implementation-plan.md`
- `docs/test-strategy.md`
- Release ZIP under `/home/workdir/artifacts/release/` (no `data.json`)

## Remaining before full DoD

1. Finish inventory of every interactive control instance.
2. Playwright component harness for menus/busy.
3. Physical Android checklist (device required).
4. Optional: more async buttons on esdsRunBusy edge paths.
