# Functional defects tracker (ESDS UI audit)

## Fixed in this branch

| ID | Severity | Summary | Status |
|----|----------|---------|--------|
| DEF-ORDER-001 | P1 | CategoryManagerModal ↑/↓ used global list index; arrows could appear at parent boundaries and then no-op | **FIXED** — siblings by parentId |
| DEF-MENU-001 | P1 | Context menu lifecycle: item click left document pointerdown listener; no Escape; duplicate menu paths | **FIXED** — shared `openItemMenu` + `dismissOpenMenu`, Escape, cleanup on all paths, block style menu reuses helper |
| DEF-MENU-002 | P1 | Menu positioning used fixed magic sizes | **IMPROVED** — measure size, flip vertical, clamp horizontal, maxHeight scroll |
| DEF-CLIP-001 | P1 | ZIP report and other copy buttons used bare clipboard without reliable success/fallback | **FIXED** — `esdsCopyToClipboard` + success-only Notice |

## Still open

| ID | Severity | Summary | Status |
|----|----------|---------|--------|
| DEF-ASYNC-001 | P1 | Inconsistent busy/disabled restore on async save/import/export handlers | OPEN |
| DEF-NEST-001 | P1 | Cards with role=button containing real buttons/checkboxes | OPEN |
| DEF-BULK-001 | P1 | Bulk category selection: clarify direct vs subtree; no double-processing | OPEN |
| DEF-INV-001 | P1 | Incomplete control inventory + missing data-esds-action on most controls | IN PROGRESS |
| DEF-A11Y-001 | P2 | Focus management after re-render; TalkBack labels on all icon-only controls | OPEN (TalkBack needs device) |
| DEF-PERF-001 | P2 | Large main.js onload path measurement | OPEN |

## Tests

- Existing + new source-contract tests: **50 pass** (`node --test tests/*.js`)
- Physical Android: **BLOCKED / NOT TESTED**
