# ESDS UI Control Inventory (working draft)

**Branch:** `fix/esds-ui-audit-category-order-and-baseline`  
**Source HEAD at audit start:** `89d76bbcef8b8b8124ad489fde61164d69224b0a`  
**Method:** static scan of `main.js` (`createEl('button')`, role=button, checkbox, menu builders, Ribbon/commands).  
**Status:** draft — entries will be expanded with handler → mutation → readback as work continues.  
**Physical Android:** NOT TESTED (no device). All PASS below are code/unit/source-contract level only.

## Counts (static)

| Kind | Approx count |
|------|----------------|
| `createEl('button')` sites | ~147 |
| Unique visible labels | ~84 |
| Context menu builders | `openItemMenu`, `openCategoryMenu`, `openMoveCategoryMenu`, `openBlockStyleMenu` (delegates), `openPaletteCategoryMenu` |
| Modals | PreviewModal, LibraryItemPreviewModal, TextPromptModal, PaletteBuilderModal, BackgroundBuilderModal, CategoryManagerModal, DesignStudioModal, NoteBlockStyleModal, ZIP/import report modals |

## High-priority controls (P1 fixes this branch)

| controlId | Screen | Label | Handler path | Persistence | Test | Status |
|-----------|--------|-------|--------------|-------------|------|--------|
| category.row.move-up | CategoryManagerModal | ↑ | sibling group by parentId → mutateLibrary order swap → render | yes | source + unit suite | FIXED |
| category.row.move-down | CategoryManagerModal | ↓ | same | yes | source + unit suite | FIXED |
| menu.* (shared) | studio menus | ⋯ / menu items | `openItemMenu` + `dismissOpenMenu`; Escape; outside pointerdown; cleanup on item click and modal close | n/a | source contract tests | FIXED lifecycle |
| zip.report.copy | ZIP import report | Копировать отчёт | `esdsCopyToClipboard` → Notice only on success | n/a | source contract | FIXED |
| clipboard.* | AI / classes / CSS | several copy buttons | `esdsCopyToClipboard` with fallback | n/a | source contract | FIXED |

## Menu lifecycle (code verification)

- Single popover class `.esds-style-menu-popover`
- `dismissOpenMenu()` clears `_esdsMenuCleanup` and DOM
- Item click calls `dismissOpenMenu` **before** action (no orphaned pointerdown)
- Escape closes and focuses anchor
- Outside pointerdown closes
- Studio `onClose` calls `dismissOpenMenu`
- `openBlockStyleMenu` builds actions and calls `openItemMenu` (no second listener path)
- Positioning measures menu size; flips above if needed; clamps to viewport; maxHeight + scroll if overflowing

## Clipboard

- `esdsCopyToClipboard(text)`: Clipboard API then textarea+`execCommand('copy')` fallback
- Success Notice only when helper returns true
- Failure Notice with manual save guidance
- ZIP report wired with `data-esds-action="zip.report.copy"`

## Remaining inventory work (must continue)

1. Map every button in DesignStudioModal sections (studio home, palettes, backgrounds, blocks, favorites, recent, library bulk).
2. Assign stable `data-esds-action` / test ids to remaining controls.
3. Trace apply / remove design / import ZIP continue-cancel / bulk delete-move for busy state + double-click guard.
4. Nested card + checkbox + ⋯ propagation cases.
5. Bulk category selection semantics (direct vs subtree).
6. CSS hit-target / focus-visible pass for icon buttons.
7. Playwright component harness where Obsidian API can be mocked.
8. Android physical checklist — keep BLOCKED until device available.

## Explicit non-claims

- No claim that every of the ~147 buttons has been clicked in Obsidian UI.
- No physical Android PASS.
- No full E2E Playwright suite yet.


## Updated control IDs (this branch)

| controlId | Location |
|-----------|----------|
| studio.apply-note | Main footer |
| studio.reset-default | Main footer |
| studio.remove-design | Main footer |
| preview.apply | PreviewModal |
| library-preview.apply | LibraryItemPreviewModal |
| palette.save | PaletteBuilderModal |
| background.save | BackgroundBuilderModal |
| palette.bulk.move-from-categories | Palette catalog bulk bar |
| category.row.move-up / move-down | CategoryManagerModal |
| zip.report.copy | ZIP import report |

Helper: `esdsRunBusy(button, { busyText, successText, successMs }, action)` — single-flight, restores in `finally`.


## data-esds-action registry (automated scan)

Total unique IDs currently in main.js: **32**

```
background.bulk.clear
background.bulk.delete
background.bulk.move
background.bulk.select-all
background.save
category.clear-selection
category.create-root
category.delete-preserve-items
category.delete-with-items
category.move-selected
category.row.move-down
category.row.move-up
category.select-all
library.bulk.clear
library.bulk.delete
library.bulk.export-json
library.bulk.export-zip
library.bulk.move
library.bulk.select-all
note-style.apply
palette.bulk.clear
palette.bulk.delete
palette.bulk.move
palette.bulk.move-from-categories
palette.bulk.select-all
palette.create
palette.export-zip
palette.import-zip
palette.save
zip.preview.cancel
zip.preview.continue
zip.report.copy
```

Plus studio footer IDs set via setAttribute: studio.apply-note, studio.reset-default, studio.remove-design, preview.apply, library-preview.apply.
