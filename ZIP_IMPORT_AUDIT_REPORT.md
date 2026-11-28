# ZIP import audit and fix report

## Scope and limitations
Static audit of branch `fix/zip-palette-import-categories`, with the ZIP import flow traced through `readPaletteZipEntries`, `pickPaletteZip`, `importJson`, category path creation, library save/read-back, and palette directory grouping. The reported issue was not reproducible on a physical Obsidian Android device in this environment. Device/WebView and restart verification remain pending.

## Confirmed defects from code inspection
1. **Root category resolution was not root-safe.** In ZIP category path creation, a path's first segment was matched by name without requiring a root parent. A same-named nested category could therefore be reused as the destination root, leaving the intended collection attached to a different branch and causing it to be absent from the root category view.
2. **Category names were not globally disambiguated across branches.** The renderer and category-selection flow rely heavily on category names, so same-leaf categories in different branches can collide. ZIP path creation previously only considered sibling names when choosing a unique label.
3. **Persistence verification was weak.** The import verification accepted a category match by name and checked an item by name plus its final category segment; it did not confirm the exact category ancestry or persisted item ID. This could produce false-positive import success.
4. **Palette replacement could change its ID.** For the ZIP duplicate=replace path, the prior palette is removed before calling the generic importer, which can generate a new ID. The fix retains the replaced palette's ID after the new palette is inserted.

## Changes made
- Root category lookup now explicitly requires an empty parent ID; nested path segments match their exact parent ID.
- Category-name collision handling considers all existing category names, avoiding ambiguous leaf labels across branches.
- Newly created category records always store an explicit `parentId` (empty string for root).
- ZIP import immediately verifies that each palette/background was inserted into its intended category; a missing insert is treated as an error.
- The verification path is reconstructed from the actual category nodes (including collision-renamed segments), then persisted verification traverses the complete path with exact parent IDs and verifies the item by ID, name, and category after a fresh `loadData()` read.
- ZIP palette replacement preserves the replaced palette ID.
- Added a Node built-in test file: `tests/zip-import-regression.test.js`.

## Validation
- JavaScript syntax validation of the modified `main.js`: **passed** in the available JS runtime.
- Focused behavioral checks of the actual extracted category-path helper: **passed** for (a) root destination does not reuse a nested node and (b) same leaf name in two branches is disambiguated.
- Regression tests are committed for execution with `node --test tests/zip-import-regression.test.js`. The repository checkout could not be made locally because outbound GitHub access from the shell is unavailable; the test file was therefore not run with Node. The actual extracted helper checks were run in the available JavaScript runtime.
- Official Obsidian Vault guidance recommends `cachedRead()` for display-only reads, `read()` for read-modify-write, and `Vault.process()` to avoid stale overwrites. Official plugin guidance also emphasizes mobile-compatible APIs and testing mobile constraints. This ZIP importer uses plugin `loadData()/saveData()` for its plugin data, which is the appropriate storage API; physical Android verification is still required.

## Manual QA status
All 20 manual scenarios in the audit specification remain **not device-verified**. Particularly pending: nested ZIP import on Android, category navigation after import, reopening the modal, restarting Obsidian, duplicate skip/rename/replace, cancellation, corrupt archive, and large-library responsiveness.

## Risk / follow-up
The code's directory UI still has broader name-based category navigation/selection behavior. The ZIP importer now prevents new ambiguous imported category labels, but legacy libraries containing duplicate category names should be separately inspected and tested. This patch does not claim complete Android acceptance or comprehensive ZIP edge-case coverage.
