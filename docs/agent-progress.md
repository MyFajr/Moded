# Agent progress

- **Branch:** fix/esds-ui-audit-category-order-and-baseline
- **HEAD:** pending commit
- **Status:** final functional audit cycle

## Fixed this cycle
1. `esdsRunBusy` now sets/clears `aria-busy` for a11y.
2. Background catalog search clears `bulkBackgroundSelection` (was stale after filter change).

## Files
- main.js
- tests/unit/busy-aria-and-bulk-search.test.js
- docs/agent-progress.md

## Tests
- Targeted: node --test tests/unit/busy-aria-and-bulk-search.test.js
- Full suite at end

## Remaining
- CI workflow enable needs PAT with `workflow` scope
- Physical Android checklist BLOCKED

## Next
- Run regression, commit, push
