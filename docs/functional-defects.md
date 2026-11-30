# Functional defects tracker (ESDS UI audit)

## Fixed in this branch

| ID | Severity | Summary | Status |
|----|----------|---------|--------|
| DEF-ORDER-001 | P1 | CategoryManagerModal ↑/↓ used global list index; arrows could appear at parent boundaries and then no-op because of parentId check | **FIXED** — siblings grouped by parentId; arrows only for true previous/next sibling |

## Still open (from TZ static audit — require reproduction + tests)

| ID | Severity | Summary | Status |
|----|----------|---------|--------|
| DEF-MENU-001 | P1 | Context menu lifecycle (openItemMenu / openBlockStyleMenu): global pointerdown, cleanup on all close paths | OPEN |
| DEF-MENU-002 | P1 | Menu positioning: fixed assumptions about size; risk of clipping on small viewport / keyboard | OPEN |
| DEF-CLIP-001 | P1 | ZIP report “Копировать отчёт” uses navigator.clipboard without full await/catch/fallback | OPEN |
| DEF-ASYNC-001 | P1 | Inconsistent busy/disabled restore on async save/import/export handlers | OPEN |
| DEF-NEST-001 | P1 | Cards with role=button containing real buttons/checkboxes — event/ARIA conflicts | OPEN |
| DEF-BULK-001 | P1 | Bulk category selection: clarify direct vs subtree; no double-processing of parent+child | OPEN |

## Notes

- Physical Android results: all related rows **NOT TESTED / BLOCKED** (no device in this environment).  
- Full control inventory and E2E matrix still required before any “complete” claim.
