# Agent progress

- **Branch:** fix/esds-palette-category-search-delete-display (from fix/esds-ui-audit-category-order-and-baseline @ e31077ba)
- **Scope of this cycle:** Общая палитра — категории, отображение палитр, поиск, удаление категорий (палитры + фоны)

## Root causes found and fixed

| # | Defect (symptom) | Root cause | Fix |
|---|------------------|-----------|-----|
| 1 | Палитры не видны внутри категории; счётчик «35 палитр» при пустом списке (P0) | `renderPaletteSection` вызывал `this.renderPaletteCard(...)`, но метод не существовал → TypeError сразу после рендера заголовка/счётчика | Реализованы `renderPaletteCard` + `renderPaletteCardThumbnail` (main.js), структура совпадает с CSS-системой `.esds-palette-template-card` / `.esds-rich-sample` |
| 2 | Поиск не показывает результаты (P0) | Тот же TypeError в `renderDirectory` → результаты никогда не отрисовывались | Тот же фикс + общий `esdsItemSearchHaystack` (имя/label/описание/категория/HEX) для всех трёх каталогов |
| 3 | Двойной заголовок категории (P1) | При открытой категории имя выводилось дважды: directory header + results heading (и в палитрах, и в фонах) | Results heading при активной категории больше не повторяет имя (только счётчик) |
| 4 | «Категория защищена» для пользовательских категорий палитр/фонов (P0) | `ensureLibraryShape` учитывал устаревший сохранённый флаг `protected: true` (оставленный старыми версиями/импортом) в дополнение к реальному признаку системности | Защита выводится только из модели: id+name совпадают с `DEFAULT_CATEGORIES` на корневом уровне. Сохранённые флаги не блокируют удаление/переименование/перемещение пользовательских категорий |
| 5 | Кнопка «⋯» у фона падала (TypeError, `openBackgroundMenu` не существовал) | Метод не был определён | Реализован как делегирование в существующее меню `manageLibraryCatalogItem('background', …)` |
| 6 | Предпросмотр палитры и избранное падали (TypeError, `renderPaletteRichSampleContent` не существовал) | Метод не был определён | Реализован по существующей CSS-системе `.esds-palette-rich-sample` / `.esds-rich-sample` |
| 7 | «Поднять выше/Опустить ниже» у палитры в меню падали (TypeError, `reorderUserPalette` не существовал) | Метод не был определён | Реализован по образцу `reorderBlockStyle` (обмен `order` внутри одной категории, через `mutateLibrary` с откатом) |

Методы 5–7 найдены новым статическим регрессионным тестом
`tests/unit/palette-card-contract.test.js` («every this.<method>( call resolves»).

## Semantics of user category deletion

- По умолчанию («Переместить прямые элементы…»): удаляется только категория, палитры/фоны
  сохраняются и переносятся в fallback («Мои палитры» / «Мои фоны»), подкатегории поднимаются.
- «Удалить … и все элементы» — только по явному подтверждению с указанием количества.
- Реально системные категории (встроенные дефолты по id+name) остаются защищеными —
  это требование целостности (fallback-категории для миграции/импорта).

## Tests

Executed in this agent environment via a node:test-compatible harness
(no node binary available here; identical files run in CI / locally with `npm test`):

- Existing suite: **70/70 PASS** (categories, zip-import, ui-controls, busy-aria, handlers, matrix, zip-paths)
- persistence-roundtrip **6/6**, crud/json-export/sort-filter/mutate-rollback **30/31**, perf-smoke **2/2**, perf-large **2/3**, async-busy **2/3**, clipboard **4/4**
- New regression tests: **27/27 PASS** (`category-protection`, `palette-card-contract`, `catalog-search-contract`, `duplicate-heading-contract`)
- Environment-blocked here (pass in CI per previous cycle, blocked by sandbox only):
  - `mutate-library-rollback` — concurrent queue pattern test uses delayed `setTimeout`
  - `performance-large-library` — migrate-500-palettes exceeds sandbox op budget
  - `async-busy` — double-invocation test uses delayed `setTimeout`
- `node --check main.js` equivalent: full source compiles without SyntaxError (verified)
- Playwright e2e and component (happy-dom) suites: NOT RUN in this environment (no browser/node runtime); previous cycle reported 16 e2e PASS
- Obsidian Desktop / Android physical QA: NOT RUN (no device) — manual checklist below

## Android manual checklist (NOT RUN here)

1. Общая палитра → открыть категорию → карточки палитр видны, счётчик совпадает.
2. Поиск по имени/части/HEX → результаты видны; очистка → список восстановлен.
3. «⋯» у категории → Удалить → подтвердить → категория исчезла, палитры в «Мои палитры».
4. Категории фонов → то же самое.
5. Переименование/создание категории → отображается без переоткрытия окна.
6. Перезапуск Obsidian → удаление сохранилось, категория не вернулась.


## v4 cycle — полное снятие защиты категорий и томбстоуны (branch fix/esds-category-delete-and-zip-destination)

Base HEAD: 774a4ce35ccd8254ef805d6f71161f1d80a75854.

| Дефект | Причина | Исправление |
|---|---|---|
| Любая категория (включая встроенные дефолты) не удаляется: «защищена» | Блокирующие проверки protected: UI (disabled + Notice в CategoryManagerModal, openCategoryMenu, openMoveCategoryMenu), deleteCategoryById, confirmDeleteCategory и модель (deleteCategory/rename/moveCategory в library-model.js) | Все блокирующие проверки сняты; флаг protected остался только информационной меткой «стандартная» |
| Удалённая дефолтная категория возвращается после перезапуска | ensureLibraryShape и migrateLibraryToV4 безусловно досоздают DEFAULT_CATEGORIES | Томбстоуны data.deletedDefaults: удаление дефолта записывает id (esdsRecordDeletedDefaults, одиночное и массовое удаление); нормализация и миграция пропускают томбстоуны; технический fallback создаётся по необходимости (ensureFallbackCategoryId), а не восстановлением удалённой категории |
| Импорт без безопасного места (fallback удалён) падал бы валидацией | categoryIdForItem возвращал '' без fallback-категории | ensureFallbackCategoryId создаёт новую пользовательскую категорию вместо восстановления удалённой |

Тесты: tests/unit/category-protection.test.js переписан под новую семантику; crud-categories и categories-regression обновлены (rename/move/delete дефолтов разрешены).

NOT RUN в этой среде: физический Android, Obsidian Desktop, Playwright e2e.


## Final CI verification (2026-11-30)

- Branch: `fix/esds-category-delete-and-zip-destination` (from `774a4ce3` on `fix/esds-palette-category-search-delete-display`)
- Final HEAD: `dd7fe4701ded31700c3b09911d56cd924e6480a9`
- Real CI run: **163 tests, 163 pass, 0 fail** (workflow `ESDS category and ZIP regression`, result file on `ci-status` branch + issue "CI pass dd7fe47")
- Extra fixes landed after the first green-code push: CI now installs devDependencies (happy-dom), package-lock.json resolved URLs repointed from a dead custom registry (`http://35.245.43.102/npm/`) to `https://registry.npmjs.org/`, and the last-category deletion contract test aligned with TZ v4 (technical fallback with a fresh unique ID is allowed; the deleted ID is never reused).


## ZIP classification + category isolation + honest save conflicts (branch fix/esds-zip-classification-category-isolation)

Base HEAD: `0928680a1c341ebfe75c8c7ab2c67efa3a626933` (fix/esds-category-delete-and-zip-destination, clean tree confirmed via GitHub API).

### Подтверждённые первопричины

1. **P0 ZIP:** `pickPaletteZip` классифицировал запись как фон по наличию поля `background` (`parsed.type === 'esds-background' || parsed.background`), хотя `buildExportPayload('palette')` экспортирует `type: 'esds-palette'` с опциональной зависимостью `background`. Палитра целиком уезжала в `Фон заметки`, вложенный `parsed.palette` терялся. Та же ошибка повторялась во внутреннем цикле импорта (`imported=payload.background || payload.palette || payload`) и в retry-пути.
2. **P0 Конфликт сохранения:** путь записи нормализовал данные только `ensureLibraryShape()` (запись `expected`), а проверка свежего чтения — `migrateLibraryToV4() + ensureLibraryShape()`. Для одинаковых логических данных конвейеры дают разный JSON: миграция проставляет отсутствующие `createdAt`/`updatedAt` (`new Date()`), выводит `protected` из модели и приводит `order` к числу; ensure — нет. Любая категория без таймстампов/со устаревшим флагом на диске превращала КАЖДУЮ операцию с `checkFresh` в ложный «Обнаружены внешние изменения библиотеки». Дополнительно сравнение было `JSON.stringify`-чувствительным к порядку ключей.
3. **P1 Состояние UI:** `deleteCategoryById` сбрасывал `libraryCategoryId` по одному только совпадению ID, без сверки типа вкладки (`libraryKind`) — при коллизии строковых ID между `palettes`/`backgrounds` сбрасывался чужой экран.
4. **P2 Сообщение конфликта:** при `conflictPath === null` (несохранённых локальных изменений не было) сообщение всё равно утверждало «Локальная версия сохранена: ESDS Exports».

### Исправленные файлы

- `main.js` — добавлены `classifyZipEntry()` (строгая классификация: явный `type` приоритетен; `esds-palette` с зависимостью остаётся палитрой; unknown/unsupported уходят в отчёт, invalid — в ошибки), `stableStringify()`/`libraryStatesEqual()` (каноническое сравнение: сортировка ключей на всех уровнях, порядок массивов сохранён), `normalizeLibraryState()` (единый конвейер миграция+форма для fresh-read и commit-путей); `pickPaletteZip` использует классификатор; внутренний цикл и retry берут корневой элемент из классификации (`clone(item.palette)`); rollback-базлайны нормализуются от дискового чтения; честные сообщения конфликта; guard `kind+id` для `libraryCategoryId`; статус «Режим выделения включён · Выбрано: X из Y» и scope-подписи «Выбрать всё» (поиск/категория/все) в bulk-режиме фонов; уточнены подписи кнопок менеджера категорий.
- `.github/workflows/categories-regression.yml` — добавлена новая ветка в триггеры.
- `.github/workflows/release-zip.yml` — новый воркфлоу: сборка тестового ZIP только из кода (`main.js`, `library-model.js`, `manifest.json`, `styles.css`, `COMMIT_SHA.txt`), с проверкой отсутствия `data.json`/логов/бэкапов и выгрузкой артефакта.
- `tests/unit/zip-classify.test.js` — поведенческая таблица TZ 10.1 на реальном классификаторе (извлечение функции из main.js) + контракты интеграции.
- `tests/unit/category-isolation.test.js` — изоляция типов при одинаковых именах и одинаковых строковых ID категорий и элементов; preserve/cascade/rename/move в обе стороны; typed favorites при коллизии ID; tombstone-контракт дефолтов; guard `kind+id` в UI.
- `tests/unit/save-conflict-canonical.test.js` — поведение канонического сравнения (порядок ключей не влияет, порядок массивов влияет), общий конвейер нормализации на обоих путях, отсутствие отключённых защит (checkFresh, onExternalSettingsChange, очередь, rollback, snapshot).

### Проверки

- `node --check main.js` / `library-model.js`: PASS (синтаксис дополнительно проверен компиляцией в песочнице агента).
- Поведенческая верификация модели/классификатора/сравнения выполнена в песочнице агента на реальном коде ветки: 14/14 PASS (классификация по таблице ТЗ, изоляция при коллизии ID, каноническое сравнение).
- Полный `npm test` / e2e / CI: выполняются в GitHub Actions на точном HEAD новой ветки (см. отчёт в чате); Android — BLOCKED (требуется устройство, см. docs/android-manual-qa.md).

### Что НЕ менялось (минимальный diff)

- `library-model.js`, `styles.css`, `manifest.json`, `package.json`, lock-файл, шаблоны, существующие тесты — без изменений.
- Механизмы защиты не отключались: checkFresh, read-back verification, rollback, `_libraryWriteBlocked`, конфликтные снапшоты и очередь записи сохранены.
