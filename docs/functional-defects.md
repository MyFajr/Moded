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
| DEF-CARD-001 | P0 | Палитры не отображаются в категории / в поиске: `renderPaletteCard` не существует, TypeError после заголовка и счётчика («35 палитр» при пустом списке) | **FIXED** — renderPaletteCard + renderPaletteCardThumbnail реализованы (main.js); static test гарантирует, что все `this.*(` вызовы разрешаются |
| DEF-SEARCH-001 | P0 | Поиск по общей палитре не возвращает результаты (тот же TypeError в render pipeline) | **FIXED** — общий esdsItemSearchHaystack: имя/label/описание/категория/HEX; нормализация пробелов/регистра; состояние ввода сохраняется синхронно |
| DEF-HEAD-001 | P1 | Двойной заголовок открытой категории (палитры и фоны) | **FIXED** — results heading не повторяет имя категории |
| DEF-PROT-001 | P0 | Пользовательские категории палитр/фонов нельзя удалить: «защищена» из-за устаревшего сохранённого флага `protected` | **FIXED** — защита выводится только из DEFAULT_CATEGORIES (id+name); stale-флаги игнорируются; тесты: category-protection.test.js |
| DEF-BGMENU-001 | P1 | «⋯» у фона: openBackgroundMenu не существует → TypeError | **FIXED** — делегирование в manageLibraryCatalogItem |
| DEF-PREVIEW-001 | P1 | Предпросмотр палитры / избранное: renderPaletteRichSampleContent не существует → TypeError | **FIXED** |
| DEF-REORDER-001 | P1 | «Поднять/Опустить» палитру: reorderUserPalette не существует → TypeError | **FIXED** |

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


## v4 cycle (branch fix/esds-category-delete-and-zip-destination)

| ID | Severity | Summary | Status |
|----|----------|---------|--------|
| DEF-PROT-002 | P0 | Любая видимая категория (включая встроенные дефолты) не удалялась: блокирующие проверки protected в UI и модели | **FIXED** — все блокировки сняты; модель едина (embedded LibraryModel синхронизирован с library-model.js) |
| DEF-PROT-003 | P0 | Удалённая дефолтная категория воскрешалась при перезапуске/нормализации | **FIXED** — томбстоуны deletedDefaults в ensureLibraryShape + migrateLibraryToV4 |
| DEF-FALLBACK-001 | P1 | При отсутствии fallback-категории импорт/удаление теряли безопасное место | **FIXED** — ensureFallbackCategoryId создаёт пользовательскую категорию |
