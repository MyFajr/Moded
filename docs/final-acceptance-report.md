# Final acceptance report

**Branch:** `fix/esds-ui-audit-category-order-and-baseline`  
**HEAD:** see git  

## Automated results

| Suite | Result |
|-------|--------|
| Unit + component | **122 PASS** |
| Playwright E2E | **10 PASS** |
| **Total** | **132 PASS / 0 FAIL** |

## P0 coverage added

- Mutation failure restores exact library snapshot (no data loss)
- Validation failure after mutate does not leave corrupted state
- Cascade delete removes nested items + favorite refs; keeps protected categories
- Promote+move reparents children and keeps child items
- Mutation queue serialization order
- Menu listener cleanup does not stack pointerdown handlers

## Still BLOCKED

Physical Android / WebView / TalkBack / system file picker / system clipboard.

## CI

`docs/github-actions-regression.yml` — enable in `.github/workflows/` with a token that has `workflow` scope.
