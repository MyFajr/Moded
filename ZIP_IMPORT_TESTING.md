# ZIP import and Android acceptance tests

This checklist is for manual verification on Obsidian Android. **Items are not marked passed until they are actually tested.**

## ZIP import
- [ ] Import a ZIP with 1,000 valid palettes; verify the count, no UI freeze, progress, and correct saved total.
- [ ] Import a ZIP containing nested ZIP files; verify nested folders/categories are created at the expected depth.
- [ ] Import an archive containing valid palettes, one malformed JSON, unknown file types, and one bad nested archive; valid items must continue and failures must appear in the report.
- [ ] Import background JSON alongside palettes; verify separate destination selection and that palette/background categories remain separate.
- [ ] Import the same archive again; verify each duplicate rule (skip, copy/rename, replace) and name-only conflicts.
- [ ] Test the CRC validation option with a corrupted-CRC archive.
- [ ] Test ZIP size, single-file size, and nested-depth limits; oversized files should be skipped with a clear error.
- [ ] Cancel during a large import; already saved items must remain. Re-select the same archive and verify resume/restart choice.
- [ ] Retry write failures from the result report where practical.
- [ ] Copy and save the report; verify it contains counts, created categories, paths, stages, and reasons.

## Bulk management
- [ ] Select one, several, and all items in the current category/search context; verify counters and clear-selection behavior.
- [ ] Verify parent categories select only the clearly labeled current level in catalog views.
- [ ] Bulk move and delete palettes; verify built-in items are protected.
- [ ] Bulk move and delete backgrounds; verify built-in items are protected.
- [ ] Select categories and move them into another category or root; verify child categories and metadata remain.
- [ ] Bulk delete categories with items and without items; verify the expected contents are preserved or deleted.

## Folder hierarchy and persistence
- [ ] Create at least 5 levels of nested folders.
- [ ] Rename and move a folder with subfolders and items.
- [ ] Attempt to move a folder into itself and into its descendant; both must be blocked.
- [ ] Restart Obsidian and verify folder hierarchy, palettes, backgrounds, and selection defaults.

## Android regressions
- [ ] Test file picker, scrolling, touch targets, checkbox state, dialogs, cancellation, and report buttons on a real device.
- [ ] Test with Obsidian minimized and resumed, and with an interrupted app restart.
- [ ] Verify the existing library and other plugin features remain unchanged.
