# Implementation plan (ESDS UI audit branch)

## Done gates

| Gate | Item | Status |
|------|------|--------|
| G0 | Branch from exact commit, baseline tests | DONE |
| G1 | P1 category order siblings | DONE |
| G2 | P1 menu lifecycle + positioning | DONE |
| G3 | P1 clipboard helper | DONE |
| G4 | Async busy helper on primary + bulk actions | DONE |
| G5 | data-esds-action registry + fixture | DONE (expanding) |
| G6 | Touch targets 44px | DONE |
| G7 | Single-instance studio modal | DONE |
| G8 | Bulk category move semantics clarified | DONE |

## Remaining

| Priority | Item | Notes |
|----------|------|-------|
| P1 | Complete inventory of all ~147 buttons | Partial fixture 68 IDs |
| P1 | Nested role=button systematic test harness | stopPropagation present in many places |
| P2 | Playwright E2E | Needs package setup |
| P2 | Performance on large library | Measure on device |
| BLOCKED | Physical Android matrix | No device in CI/agent env |

## Commit series

See `git log --oneline fix/categories-id-safe-library-v4-ci-followup..HEAD`
