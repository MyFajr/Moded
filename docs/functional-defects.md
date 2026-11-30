# Functional defects tracker (ESDS UI audit)

## Fixed in this branch

| ID | Severity | Summary | Status |
|----|----------|---------|--------|
| DEF-ORDER-001 | P1 | CategoryManagerModal ↑/↓ global index vs siblings | **FIXED** |
| DEF-MENU-001 | P1 | Context menu listener leaks / no Escape / dual paths | **FIXED** |
| DEF-MENU-002 | P1 | Menu positioning magic numbers | **IMPROVED** |
| DEF-CLIP-001 | P1 | Clipboard without confirmed success/fallback | **FIXED** |
| DEF-ASYNC-001 | P1 | Inconsistent busy/disabled on primary async buttons | **MOSTLY FIXED** — esdsRunBusy on studio/preview/save/note-style/library bulk/palette bulk/background bulk |
| DEF-BULK-001 | P1 | Bulk category palette move semantics unclear | **CLARIFIED** — direct categoryId only; UI title + notice; no double-count by ID |

## Still open

| ID | Severity | Summary | Status |
|----|----------|---------|--------|
| DEF-ASYNC-001b | P2 | ZIP long import progress uses cancel flag (OK); remaining edge async buttons | LOW remaining |
| DEF-NEST-001 | P1 | Systematic audit of all role=button + nested controls | OPEN (many stopPropagation already present) |
| DEF-INV-001 | P1 | Full control inventory + data-esds-action coverage | IN PROGRESS |
| DEF-A11Y-001 | P2 | TalkBack / full keyboard matrix | OPEN (TalkBack needs device) |
| DEF-PERF-001 | P2 | onload cost with large library | OPEN |

## Tests

- `node --test tests/*.js` → **52 pass**
- Physical Android → **BLOCKED / NOT TESTED**
