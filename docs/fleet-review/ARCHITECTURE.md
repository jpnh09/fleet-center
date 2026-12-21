# Fleet Review — phase 1 + 2 architecture and interface contract

Scope: RFC 0003 (PR #17) phases 1–2 only. Phase 3/4 items (待核對 workflow actions, export, FullCalendar, any write path) are out of scope.
Base branch: `road-info-lane-rule` (PR #9, the commit that holds the desktop UI). Stacked PRs #11–#16 must still merge cleanly (see COMPATIBILITY.md).

## Principles
1. **No new server endpoints.** All data comes from the existing `fleet_bridge.dashboard.overview` (already permission-scoped, `System Manager` only, returns every visible vehicle and reminder). The inventory view and search never call a write API. Server permission, audit logs and `expected_version` conflict protection are untouched.
2. **Additive modules, thin seam.** New code lives in `fleet_bridge/public/js/fleet_review/*.js`, loaded with `frappe.require` from `/assets/fleet_bridge/...`. `fleet_center.js` gets only a small, marked seam (`// fleet-review:` comments) so rebases against #11–#16 stay trivial.
3. **Pure logic is node-testable.** Every module is a UMD file: `module.exports` under node, `frappe.fleet_review.<name>` in the browser. DOM/Tabulator code is isolated in `inventory.js`/`refresh.js` and guarded so tests can load the pure parts without a browser.
4. **Fallback everywhere.** Every seam call is guarded (`FR.x?.fn ? new : legacy`). A feature can be disabled with `localStorage['fleet-review-off']="search,inventory,favorites,refresh"` (comma list); legacy behaviour then runs unchanged.
5. **No CDN, no network.** Tabulator 6.7.1 (MIT) is vendored in `public/vendor/tabulator/` (see `VENDOR.md`, `SHA256SUMS`). Inventory is read-only by default (no cell editors, no row moves, no clipboard/export modules wired).
6. **De-identified test data only.** Fixture plates use the `ZZ`-prefixed fake pattern (e.g. `ZZA-0001`); no real plates, companies or people.

## Files and owners
| File | Owner | Purpose |
|---|---|---|
| `public/js/fleet_review/plate.js` | B | plate normalisation, multi-plate smart search |
| `public/js/fleet_review/filters.js` | B | favourite filter presets (conditions only) |
| `public/js/fleet_review/refresh.js` | C | UI state capture/restore, stale banner, edit guard |
| `public/js/fleet_review/matrix.js` | E | inventory model: cells, dates, review list (pure) |
| `public/js/fleet_review/inventory.js` | D | Tabulator wrapper + native fallback table + view UI |
| `public/vendor/tabulator/*` | main | vendored library |
| `fleet_center.js` seam | main; **C may edit load/refresh code only** | |
| `tests/fixtures/synthetic_overview.json` | E | de-identified overview payload |
| `tests/test_fr_*.cjs` | each owner for own module | node tests |

Only the owner edits a file. Others read it. If you need a change in a file you do not own, put it under `seam_requests` in your result.

## UMD wrapper (every module)
```js
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { const f = (root.frappe = root.frappe || {}); f.fleet_review = f.fleet_review || {}; f.fleet_review[api.name] = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () { 'use strict'; /* ... */ return { name: 'plate', /* exports */ }; });
```
Browser access: `frappe.fleet_review.plate`, `.filters`, `.refresh`, `.matrix`, `.inventory`. Code style: match `fleet_center.js` (2-space, Traditional-Chinese UI strings, escape every interpolated string with `esc`).

## Data the modules receive (from `overview()`)
`data = {today:'YYYY-MM-DD', as_of, assets:[{id, plate, kind:'Truck'|'Trailer'|'Passenger'|'Insurance Folder'|'Needs Review', status, reminder_priority:'高優先'|'一般'|'低優先', low_priority, native, profile:{make, model, legacy_tags:[], general_note, reminders:[...]}}], reminders:[{record_id, asset_id, plate, category:'驗車'|'保險'|'通行證'|'其他提醒', description, recorded_due_date|null, effective_date|null, days_remaining|null, date_type, manual?:bool, reminder_priority, low_priority, notes, ...}], counts}`.
`effective_date` = display date (notification date if set, else recorded date). `recorded_due_date` = the source record date. Reminder date ≠ certificate expiry: label them separately, never infer a certificate is invalid.
The initial `.fc-content` is rebuilt by `render()`; `.fc-results` by `renderResults()`.

## ctx object (given by seam to `mount`)
```js
ctx = {
  data,                       // latest overview payload (replaced on each refresh; modules must not mutate)
  calendar,                   // frappe.fleet_calendar (parseDate, dayDiff, addDays, dayLabel, priorityRank)
  esc, sourceKind,            // helpers from fleet_center.js (sourceKind(r) -> '到期日'|'定檢日'|'提醒日期'|'開始日'|'記錄日')
  userKey,                    // frappe.session.user (namespace for any storage)
  storage,                    // window.localStorage (may throw/undefined: always try/catch)
  getState(),                 // -> {view, query, kind, period, category, onlyHigh, showLow}
  setState(patch),            // apply a subset of those keys, saveState(), re-render. Unknown keys ignored.
  openAsset(id),              // jump to 車籍總覽 detail for that asset
  inv,                        // persistent plain object for inventory UI state (sort, window, columns, scroll...). Saved in sessionStorage with the page state. Module owns its shape; must tolerate {} / garbage.
  persist(),                  // saveState() without re-render
}
```

## Module contracts

### plate.js (B)  — `frappe.fleet_review.plate`
- `normalize(str) -> string`: NFKC, upper-case, remove all whitespace, hyphens/dashes of every Unicode kind, dots, middots, underscores. `normalize('ｋｌａ－１２３４')==='KLA1234'`.
- `parseQuery(str) -> {tokens:[{raw, norm}], text:string}`: split on whitespace/`,`/`，`/`、`/`;`/`；`/newline. (Also keep whole-string `norm` so `ABC 1234` typed with a space still finds `ABC-1234`.)
- `search(assets, query, {textOf?}) -> {assets:Asset[], matchKind:Object<id,'exact'|'prefix'|'suffix'|'contains'|'text'>, tokens:[{raw,norm,ids:[...],kind}], unmatched:[raw]}`. Empty query returns all assets, unchanged order. Multi-plate query = union (OR) in input-token order; within a token: exact > prefix > suffix > contains > make/model/legacy_tags text (the legacy behaviour is preserved as `text`). A suffix/partial token lists **all** vehicles it matches; never merges vehicles. Fuzzy/edit-distance matching is NOT used.
- `filterAssets(assets, query) -> Asset[]` thin wrapper over `search().assets` (the seam calls this).
- `hintHtml(result, esc) -> string`: one-line `<div class="fc-muted">` summary: "N 筆符合；未找到：X、Y" ('' when query empty).
- Only visible (already permission-filtered) `assets` are ever searched. Search suggestions, if any, come only from that list.

### filters.js (B) — `frappe.fleet_review.filters`
- `FILTER_KEYS = ['view','query','kind','period','category','onlyHigh','showLow']` (whitelist).
- `sanitize(obj) -> obj|null`: whitelist keys, validate value types/enums (`view∈assets|reminders|calendar|inventory`, `period∈all|7|30|60|90|past`, `category∈''|保險|通行證|驗車|其他提醒`), cap strings at 200 chars.
- `createStore({storage, userKey}) -> {list(), save(name, state), rename(id,name), remove(id), get(id)}` persisting `fleet-center-filters-v1:<userKey>` (max 20, name ≤ 30 chars, unique ids). Persists conditions only — never vehicle/reminder contents. A corrupt/foreign value reads as `[]`. Different `userKey` never sees another user's list.
- `mount(slot, ctx)`: renders the favourites bar into `slot` (chips, "＋存目前篩選", rename/delete) and handles its own events (delegated, idempotent re-mount). Applying a favourite calls `ctx.setState(sanitized)`; the active favourite is highlighted when `getState()` matches. Keyboard accessible (buttons, aria-pressed, aria-live status). `destroy(slot)` removes listeners.

### refresh.js (C) — `frappe.fleet_review.refresh`
- `capture(rootEl) -> snap`: focused element identity (id / data-attrs / path), selection start/end + value of text inputs/textareas/contenteditable, scroll positions (window + every element with `overflow:auto|scroll` inside root, keyed by class/data-key), `<details open>` states, checked boxes the page does not re-derive, and **any dirty textarea/input drafts**.
- `restore(rootEl, snap)`: put them back after re-render; focus without scrolling the page (`preventScroll`).
- `signature(data) -> string`: stable hash of overview data ignoring `as_of`, used to skip a re-render when nothing changed.
- `isEditing(doc) -> boolean`: true when an input/textarea with unsaved changes is focused or a dirty dialog is open; a background refresh must then update data but **defer** DOM replacement (show "有新資料，按此更新").
- `tracker({now}) -> {success(), failure(err), state(), bannerHtml(esc)}`: last-success time; after a failed refresh the banner says "資料可能已過時，最後成功更新 HH:MM:SS，重新連線中" with `role="status"`; cleared on success.
- `rerender(rootEl, renderFn, opts) -> void`: `capture → renderFn → restore` (what the seam's `load(true)` calls).
C also owns hardening the existing refresh code in `fleet_center.js` (`load`, `scheduleRefresh`, the open-dialog re-show, the realtime/visibility/focus/interval listeners) so unsaved note drafts, dialog fields, search cursor and list position survive; failures keep stale data with the banner.

### matrix.js (E) — `frappe.fleet_review.matrix` (pure, no DOM)
`build(data, opts) -> Model` with `opts = {calendar, sourceKind, window:'all'|'past'|7|30|60|90, showLow:boolean, onlyHigh:boolean, kind:'', assetIds?:Set<string>|null, categories?:['驗車','保險','通行證']}`.
```
Model = {
  today, window, categories,
  rows: [{ id, plate, kind, priority, low, cells: {驗車:Cell, 保險:Cell, 通行證:Cell},
           reviewCount, inWindow: boolean /* any cell hit */, sortDate: 'YYYY-MM-DD'|null /* earliest record date inside the window; no hit -> earliest date; none -> null */ }],
  summary: { vehicles, vehiclesInWindow, records /* de-duplicated by record_id */, overdue, undated, invalid, noRecord, review, hiddenLow, otherCategoryRecords },
  review: [{ kind:'missing_date'|'invalid_date'|'possible_duplicate'|'no_record', id, assetId, plate, category, recordIds:[...], message }],
  coverage: { complete:boolean, notes:[string] }   // honest limits, e.g. low-priority hidden, other categories excluded
}
Cell = { state:'none'|'ok'|'soon'|'overdue'|'undated'|'invalid'|'na'|'hiddenLow',
         label:string,                 // short display text, e.g. "07/12（日）· 7 天後" / "未見紀錄" / "缺日期" / "日期異常"
         date:'YYYY-MM-DD'|null, dateKind:string /* sourceKind label */, rel:string, days:number|null,
         hit:boolean,                  // ANY record of the cell is inside the selected window: numeric N = 0 <= days <= N (overdue is NOT a hit); 'past' = days < 0; 'all' = any valid date; undated/invalid never hit
         extra:number,                 // other records in the cell beyond the primary
         records:[{recordId, description, date, dateKind, state, days, rel, notes, manual, priority, source, hit /* this record is inside the window */, dup}] /* sorted: dated by date asc, undated last */ }
```
Rules (from RFC 0003): join by asset id never plate; vehicle count de-dupes by asset, record count by `record_id`; today is `data.today` (server); window N = 0 <= days <= N (includes today and day N; overdue dates are not in a numeric window and are reachable through the independent 'past' window); a cell is a hit when any of its records is (the primary shown date is still the earliest, including past dates, so an overdue primary can sit in a hit cell); the cell primary is the earliest valid display date including past dates, remaining records are `extra`; reminder date and certificate expiry are labelled separately and nothing is inferred as "invalid certificate"; `none` ("未見紀錄") only when no visible record, `undated`/`invalid` only when records exist but dates are blank/unparseable; `na` only if the source explicitly says so; low-priority hidden → count in `summary.hiddenLow` and cell `hiddenLow` when that is all there is; duplicates = same asset + category + same normalised description + same non-empty date + different record_id (never two records with known certificate numbers sharing none in one group; an un-numbered record is flagged against each numbered cluster separately and never bridges A111 with B222); all original records are kept. Company-level items (no asset) are not spread to vehicles. Rows with `assetIds` filter are the only ones returned.
Also exports `dateState(days, kindLabel)` and `normalizeItemName(str)` for tests.

### inventory.js (D) — `frappe.fleet_review.inventory`
- `ensureLibs() -> Promise`: `frappe.require` for `/assets/fleet_bridge/vendor/tabulator/tabulator.min.css` and `.js` (local only). Rejection → native table fallback and a visible notice, never a blank page.
- `mount(slot, ctx)` (idempotent: re-calling with the same slot updates, does not rebuild) renders: window chips (全部／已過／7／30／60／90 天), 只看有待核對, summary strip (vehicles, records, overdue, undated, review, hidden low), the table, the 待核對 panel, coverage notes. Uses `matrix.build` with `ctx.getState()` (query via `plate.search` ids, kind, showLow, onlyHigh). Table: sortable columns (plate, kind, 驗車, 保險, 通行證, 待核對), header filters (text for plate; select for state), **frozen plate column**, row click on a cell expands that cell's full record list (RowFormatter/detail row; all records visible, undated last), click on plate → `ctx.openAsset(id)`; keyboard operable; narrow screens (<800px) fall back to the native stacked table. Hit cells are highlighted, other cells keep context.
- State (`ctx.inv`): window, sort, header filters, expanded cell keys, horizontal+vertical scroll. Survives refresh and view switches.
- `update(slot, ctx)`: called after a background refresh; replaces data in place (`setData`/`replaceData`) preserving sort/filter/scroll/expanded rows/selection.
- `destroy(slot)`: destroys the Tabulator instance (no leaks).
- Read-only: no editors, no `frappe.call`, no export, no clipboard module. Native `<table class="fc-table">` fallback implements the same columns/expansions/sort for no-Tabulator, narrow-screen and test use.

## Seam in `fleet_center.js` (main)
Marked with `// fleet-review:`. Initial load waits for the module scripts (`frappe.require`), but a failed load only disables the new features. Uses: `plate.filterAssets` in `filteredAssets`; a `.fr-filter-slot` inside the toolbar for `filters.mount`; a fifth tab `盤點表` (`Alt+7`, because #11 uses Alt+5), injected by `frDecorate()` so the template lines stay untouched; `frFetch`/`frSoft` hooks in `load()` (two inserted lines) rendering `inventory.mount` from `renderResults`; `refresh.rerender/tracker` in `load()`; `inv` state persisted by `saveState`.

## Out of scope / known non-goals
Third/fourth phase features; export; editing from the inventory; back-end changes; FullCalendar; morphdom unless C proves the capture/restore approach insufficient.
