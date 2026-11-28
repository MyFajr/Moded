# ESDS schema v4 / category and ZIP audit — completion report

## Source and release

- Repository: `MyFajr/Moded`
- Audited source branch: `fix/categories-id-safe-library-v4`
- Delivery branch: `fix/categories-id-safe-library-v4-release`
- Plugin version: `0.9.35`
- Minimum Obsidian version: `1.5.7`
- The source branch was used as the base; its history and files were not overwritten.
- User library data (`data.json`) was not edited or replaced.

## Implemented and covered by automated regression tests

1. **Schema 4 category model.** Palettes, backgrounds and block styles use stable category IDs and `parentId`; items are assigned through `categoryId`. Duplicate names in different branches remain independent. Duplicate IDs are repaired without choosing an arbitrary first match; ambiguous item and parent references are reported and routed safely.
2. **Migration safety.** Migration keeps a raw backup, validates the normalized schema, reads saved data back, checks the persisted result and attempts to restore the original data if writing or verification fails. Valid IDs and empty categories are preserved.
3. **Category operations.** Rename, move and delete act on IDs; sibling-name collisions, protected nodes, cycles, descendant policies, item references, favorites and recents have regression coverage.
4. **Transactional library writes.** Mutations refresh current disk data, use a serialized write path, validate, save and read back. External changes are not silently overwritten: local, baseline and remote snapshots are preserved in `ESDS Exports` before the fresh state is applied.
5. **Diagnostics command.** `ESDS: экспорт диагностики` reads raw stored data before normalization and writes a local JSON report to `ESDS Exports`. It includes environment/schema versions, IDs, parent links, category/item counts, empty and descendant-only categories, duplicate/orphan/cycle/cache issues, migration preview and report size. The user can choose to anonymize names.
6. **ZIP parser.** Central and local headers, file names, flags, sizes, compression methods and CRC32 are checked. Encrypted, multi-volume and ZIP64 archives are rejected explicitly. Traversal paths and decompression limits are enforced, including nested archives.
7. **ZIP import atomicity.** New destination categories are staged, duplicate detection is scoped to the destination category ID, item verification checks persisted IDs and full paths, and cancellation restores the pre-import in-memory snapshot instead of leaving empty categories.
8. **Write-result handling.** Favorites, recent items, selected block style and palette application use verified library mutation results. Import and rollback paths check save/read-back outcomes.
9. **Regression harness.** Node tests cover migration, ID-based category operations, ZIP path resolution, parser integrity checks, cancellation behavior, diagnostics and the parity between the separately tested category model and the model embedded in `main.js`.

## Automated validation

The repository workflow `.github/workflows/categories-regression.yml` runs:

```sh
node --check main.js
node --check library-model.js
node --test tests/
```

The workflow also listens to pushes on this release branch. The current CI run status is authoritative; this document does not pre-empt its result.

## Device/manual verification still required

These checks require the actual Obsidian Android app and user vault; they cannot be proven from GitHub source alone:

- Import a representative ZIP on Android 12 / the supported Obsidian WebView, then reopen the vault and confirm category trees, item counts, palette/background previews and replacement results.
- Cancel an import after several files have been staged and confirm that no new category or item remains after reload.
- Exercise all manual palette/background editor forms, including invalid input and a deliberately failed save, and confirm the modal remains open until verified success.
- Run a real two-device Obsidian Sync conflict test. Confirm the conflict JSON is retained locally and that no stale snapshot overwrites the other device's data.
- Reproduce the reported stray `s` in the rendered category/navigation UI and inspect the live Android DOM. Static source checks cannot certify that this visual defect is absent.
- Confirm touch targets, scrolling, bulk selection and category-tree rendering on the target Android device.

Back up the vault before testing a migration or ZIP replacement against the user's live library.
