> **Update (lead, final seam):** this report was written against an earlier scaffold seam; section 6 item 1 records the re-run on the final code. The first harness run on the final seam caught a real regression (the Tabulator instance was rebuilt on background refresh); it was fixed by keeping the `.fc-results` node across a soft refresh and the harness then passed 13/13.

# Fleet Review phase 1-2: test report (role F)

Date of the runs: 2026-12-21. Worktree `D:/Sandbox/fleet-center-review`, branch `feat/fleet-review-phase1-2` (uncommitted tree).
Everything below was run in this session; nothing is carried over from other agents' claims. Data is the de-identified synthetic payload (`ZZA-nnnn`).

## 1. What ran and what it showed

| Command | Result |
|---|---|
| `node tests/test_fleet_center_ui.cjs` (pre-existing) | 8 of 8 passed |
| `node tests/test_fr_plate.cjs` | 13 passed |
| `node tests/test_fr_filters.cjs` | 15 passed |
| `node tests/test_fr_refresh.cjs` | 16 of 16 passed |
| `node tests/test_fr_matrix.cjs` | 22 passed, 0 failed |
| `node tests/test_fr_inventory.cjs` (node:test) | 17 tests, 17 pass, 0 fail |
| `node tests/test_fr_integration.cjs` (new) | 17 of 17 passed |
| `node tests/test_fr_security.cjs` (new) | 12 of 12 passed |
| `python -I tests/test_gov_egress.py` (pre-existing) | 16 tests OK |
| `python -I tests/test_road_events_core.py` (pre-existing) | 30 tests OK |
| `python -I tests/test_vehicle_access.py` (pre-existing) | 16 PASS lines, no failure lines |
| `node --check` on every module, test and harness script, and on `fleet_center.js` | no errors |
| `node tests/perf_fr.cjs <scratch dir>` (new) | all budgets met, see section 4 |
| In-browser harness (`tests/harness`), Browser pane, Chromium at 1024 px wide | **DONE 13/13** (see section 3) |

Totals for the node suites: 8 + 13 + 15 + 16 + 22 + 17 + 17 + 12 = 120 node tests, 0 failed. Python: 62 checks, 0 failed.

### What the new integration test covers (`tests/test_fr_integration.cjs`)
The real `frappe.fleet_calendar` and `sourceKind` are extracted from `fleet_center.js` by `vm`; plate, filters, refresh, matrix and inventory (pure parts and `mount` over a fake slot) are loaded together on `tests/fixtures/synthetic_overview.json`.
- RFC acceptance cases end to end: plate variants (full/half width, case, hyphen, dash kinds, dot, suffix) -> `assetIds` -> `matrix.build` -> `nativeTableHtml`; multi-plate union order and unmatched list; the three-permit cell shows exactly 3 records when expanded and `另 2 筆` when collapsed; undated records sort last and stay reachable through the review list; window narrowing through `mount`.
- Permission scoping: an asset that is absent from `data.assets` (while its reminders remain in the payload) never appears in search, rows, counts, review list, HTML or the mounted slot; `assetIds` can only narrow; company-level and orphan reminders are not spread to vehicles.
- Static read-only checks over `public/js/fleet_review/*.js` (comments stripped): no `frappe.call`, `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket`, `EventSource`, `eval`, `Function(`, `document.write`, string timers, clipboard, `window.open`, cookies, `postMessage`; no write method names (`set_reminder_priority`, note, manual reminder, notification, `expected_version`, ...) in any module or the stylesheet; the directory holds exactly the five agreed files; every `innerHTML` assignment is a known renderer or an `esc()` template.
- No external URL in the modules, the stylesheet, the vendored Tabulator JS/CSS, or the fleet-review seam lines; the only external hosts left in `fleet_center.js` are the pre-existing #9 map ones (`cdnjs.cloudflare.com`, `wmts.nlsc.gov.tw`, plus the `www.w3.org` SVG namespace). A new host fails the test.
- `ensureLibs()` run against a recording `document`: exactly one `<script>` (`/assets/fleet_bridge/vendor/tabulator/tabulator.min.js`) plus local stylesheets; a 404 rejects without throwing into the page.
- Vendored bytes match `public/vendor/tabulator/SHA256SUMS`; only Tabulator is vendored; no source-map reference.

### What the security test covers (`tests/test_fr_security.cjs`)
Hostile strings in plate, description, notes, kind, ids, record ids, "dates" and favourite names are pushed through matrix -> native table, review list, summary, coverage, filter bar and search hint, and the output is checked with a strict tag/attribute scanner (every `<` must open a well-formed, allow-listed tag; no `on*`, `style` or script-scheme attributes). Also: tampered localStorage blobs, prototype pollution (`__proto__`, `constructor` keys in storage, `ctx.inv`, ids, categories), sessionStorage clamping, regex and query-size DoS, growth caps, per-user storage isolation, no direct storage use by the modules.

## 2. Fixes I made (all minimal, each with a regression test)

| File | Change | Reason |
|---|---|---|
| `public/js/fleet_review/plate.js` | `parseQuery` caps the query at 1000 chars and 50 tokens and reports `truncated`; `hintHtml` says so | Search cost is tokens x vehicles. Measured on 3000 vehicles: 1000 tokens = 475 ms, 5000 = 2.4 s, a pasted 200 KB query (`a a a ...`) = **84 s** UI freeze. Now about 30 ms. |
| `public/js/fleet_review/matrix.js` | `CERT_RES` patterns 2 and 3: `\s*[:#]?\s*` became `\s*(?:[:#]\s*)?` (same language) | Adjacent `\s*` quantifiers backtrack quadratically: a description of `證號` plus 100k blanks took **20 s** inside `matrix.build`. Now under 2 ms. |
| `public/js/fleet_review/inventory.js` | `applyInv` tests own keys with `hasOwnProperty` instead of `k in clean` | `'__proto__' in {}` and `'constructor' in {}` are true, so tampered own keys of `ctx.inv` survived sanitising and were written back to sessionStorage. Not a prototype pollution, but junk persisted. |
| `public/js/fleet_review/inventory.js` | `toggleCell` builds its selector with a `cssStr` escaper (backslash, quote, newline) | An asset id containing a backslash made `querySelector` throw `SyntaxError` after expanding a cell. |
| `tests/fixtures/make_synthetic_overview.cjs` + regenerated `synthetic_overview.json` | Added the fields the real page reads: `counts.{assets,kinds,past_dates,next_30_days,next_90_days,records}`, `company`, `notice`, asset `version/priority_version/archive_id/status_known`, profile `historical_records/notes/source_year/source/review_notes/record_counts` | The first harness run showed the real page could not render the old fixture (`c.kinds` undefined, then `p.historical_records` undefined): the fixture did not have the shape of `dashboard.overview()`. Matrix tests were unaffected (all still pass). |
| Line endings | The five module files and the `test_fr_*` files were converted CRLF -> LF | Mixed endings were in the tree (A's blocker). `fleet_center.js` was NOT touched and is still CRLF (see known issues). |

No test was weakened. One test bug was fixed while writing: my first loader-URL assertion used a regex that did not tolerate the CRLF line ending of `fleet_center.js`.

## 3. In-browser harness (`tests/harness/`)

Files: `index.html`, `frappe_shim.js`, `scenarios.js`, `serve.py`. Start: `python -I tests/harness/serve.py --port 8765`, open `http://127.0.0.1:8765/` (add `?manual=1` to not auto-run; `window.__fr.run()` reruns). Results are in `window.__results`, `document.title` ("DONE passed/total") and the page.
- `serve.py` binds 127.0.0.1 only, serves a fixed whitelist (the harness files, `tests/fixtures`, the real page script, and `/assets/fleet_bridge/*` mapped to the app `public/` folder), answers 404 for everything else (path traversal checked: 404), 405 for non-GET, 403 for a foreign `Host` header, and sends `Content-Security-Policy: default-src 'none'; script-src 'self'; connect-src 'self'; ...` so any stray CDN request is blocked and visible. Verified with curl: `/`, shim, scenarios, page script, fixture, modules, Tabulator js/css, css all HTTP 200; the server was started by me on port 8765 and stopped by process id afterwards.
- The shim answers `fleet_bridge.dashboard.overview` from the fixture and records every `frappe.call`. Any other method, or any POST, is rejected and listed in `__fr.violations` (negative control run: a `set_reminder_priority` POST was rejected and recorded). `frappe.confirm` never auto-accepts. `__fr` exposes `callLog, triggerRealtime(), setFail(bool), reload(), setData(obj), manualRefresh(), advance(ms), setVisible(bool), run()`. `Date.now` is skewed by `triggerRealtime` so the page's 4 s refresh gap does not need real waiting.
- A browser tool was directly available to me, so I did run it (Browser pane, Chromium, window width 1024). First runs found the fixture-shape problem above and a test-isolation problem (page state persists in sessionStorage, so the previous run's expanded cell toggled shut); both fixed. Final run: **DONE 13/13** (the first 12 scenarios passed twice in a row after the last fix; scenario 11 was added afterwards and the full list then passed once):
  1. plate search variants in the real search box (7 queries, 40 vehicles);
  2. 盤點表 tab: real Tabulator 6.7.1 rendered, frozen plate column, `tabulator.min.js/css` loaded from `/assets/fleet_bridge/vendor/tabulator/`;
  3. three-permit cell expands to 3 records;
  4. refresh keeps sort, expanded cell and the same Tabulator node;
  5. refresh while typing keeps the same input, focus and selection 1-2;
  6. refresh keeps list scroll (420 -> 420) and the selected vehicle;
  7. refresh during an unsaved textarea draft defers, shows 「有新資料，按此更新」, keeps node/value/focus/selection, and applies on click;
  8. an unsaved draft inside an open dialog survives a refresh;
  9. failed refresh shows `role="status"` stale banner (no error text), keeps the list, and clears on recovery;
  10. favourites: save, stored as conditions only, apply (aria-pressed), delete;
  11. hostile plate/description/notes/favourite name render as text in Tabulator cells, expanded records, the vehicle list and the chip; no handler ran, no injected element;
  12. zero write calls (10 calls, all GET overview);
  13. zero requests to non-local hosts (12 resources, all the harness origin).
- Narrow screens: the pane never reports `innerWidth` below about 981, so I overrode `window.innerWidth` to 500 and fired `resize`: the view switched to the native stacked table (notice 「螢幕較窄，使用原生堆疊表格。」, 40 rows, frozen plate) and back to Tabulator at 981. This is a simulation, not a real phone viewport.

## 4. Performance (1000 vehicles / 3000 reminders, node 22, 3.39 MB payload generated by E's generator into a scratch folder)

| Operation | first | median of 7 | budget |
|---|---|---|---|
| `matrix.build` all vehicles | 15.9 ms | 9.5 ms | 100 ms: met |
| `matrix.build` window 30 | 9.5 ms | 8.9 ms | 100 ms: met |
| `plate.search` one plate (suffix) | 2.0 ms | 0.7 ms | 50 ms: met |
| `plate.search` 10 plates | 4.4 ms | 1.9 ms | 50 ms: met |
| `plate.search` 50 plates (the new token cap) | 6.9 ms | 4.3 ms | 50 ms: met |
| search -> `assetIds` -> build | 4.1 ms | 2.5 ms | 100 ms: met |
| `inventory.nativeTableHtml` 1000 rows collapsed | 7.6 ms | 6.3 ms | none |
| `nativeTableHtml` 200 rows expanded | 7.6 ms | 5.5 ms | none |
| `inventory.applyView` sort + filter | 1.0 ms | 0.6 ms | none |
| `refresh.signature` whole payload (every refresh) | 46 ms | 37.5 ms | none |
| `inventory.mount` (native, includes build + HTML) | 20.4 ms | 18.3 ms | none |
| `inventory.update` with unchanged data | 11.3 ms | 10.0 ms | none |

Nothing is over budget. Numbers are from an office PC with other processes running; a slow device will be slower, and the second full run gave slightly lower values. Browser-side cost (Tabulator layout for 1000 rows) was measured by D at about 515 ms to `tableBuilt`; I did not re-measure it and it is outside these node figures.

## 5. Security review

| # | Finding | Severity | Status |
|---|---|---|---|
| 1 | Search query had no size limit: a pasted or tampered (`sessionStorage`) query of 100k tokens froze the page for 84 s | Medium (self-inflicted, but trivial to trigger) | Fixed (caps 1000 chars / 50 tokens, user is told), regression test |
| 2 | Quadratic regex backtracking in certificate-number extraction on long blank runs in a reminder description (data from the ERP) | Medium (data-driven DoS of the inventory view) | Fixed, regression test with 200k blanks, 500 KB description |
| 3 | `applyInv` kept own `__proto__` / `constructor` keys of a tampered `ctx.inv` and re-saved them | Low (no pollution, junk persistence) | Fixed, regression test |
| 4 | Asset id with a backslash broke the cell-expand selector (`SyntaxError`) | Low | Fixed |
| 5 | XSS: hostile plate, description, notes, kind, ids, favourite names, search text, server error text | none found | Verified by the strict HTML scanner (node) and in a real browser with Tabulator. Formatters and templates escape every interpolated value; the stale banner never prints the server error; `ctx.esc` is the page escaper (checked to escape `& < > " '`) |
| 6 | localStorage tampering of favourites (corrupt, oversized, foreign, huge arrays, bad ids) | none found | Reads as a clean list capped at 20; ids restricted to `[A-Za-z0-9_-]`, names 30 chars, queries 200 chars, whitelisted keys only |
| 7 | Prototype pollution through storage, `ctx.inv`, ids, categories, `JSON.parse('{"__proto__":...}')` | none found | `Object.prototype` unchanged after the whole battery (checked by property list) |
| 8 | User isolation | none found | Favourites key `fleet-center-filters-v1:<user>`; users `a`, `a:x`, undefined never see each other's list. Modules never touch storage except through `ctx.storage` (test greps for it) |
| 9 | Shared browser: favourites stay in localStorage after logout | Low, informational | Open by design. They contain only filter conditions (typed search text, which may be a plate number), never vehicle or reminder content, and are namespaced per user. If the company treats plate numbers in search text as sensitive, clear the key on logout; not done |
| 10 | If `frappe.session.user` is empty the key falls back to `guest` (shared) | Low | Open. Desk pages always have a user; mention only |
| 11 | Unbounded growth | none left | Favourites 20, expanded keys 200, filter text 60, query 1000, tokens 50; plate cache is a `WeakMap` |
| 12 | Read-only / audit / version protection | none found | The modules contain no call or write API (static test). The harness records only GET overview. `expected_version` and request-id paths in `fleet_center.js` are untouched by the new code |
| 13 | External requests | none new | No CDN or external URL in new code or vendored files; CSP in the harness enforces it. Pre-existing #9 Leaflet from cdnjs and NLSC tiles are untouched (road map only) and should be listed as a known issue in the PR |

## 6. Could NOT be verified (the lead needs to do this)

1. **Final seam: verified by the lead after the minimal-seam rewrite** (2026-12-21): all 8 node suites pass (8+13+15+16+23+17+17+12 tests incl. the existing `test_fleet_center_ui.cjs`), the 3 Python suites pass, and the in-browser harness reports `DONE 13/13` with no write-call violations. A trial merge of this branch into the tips of #11, #12, #13, #14 and #16 is conflict-free, passes `node --check` and the existing UI tests (8/9/9/9/11) plus all `test_fr_*` suites.
2. **The real Frappe desk.** The shim replaces `frappe.call`, `require`, the page framework and `Dialog`. Not verified: real `frappe.require` ordering, `/assets/fleet_bridge/...` paths after `bench build` (CSS in `public/css`, vendored files in `public/vendor`), real jQuery dialogs (the note dialog and reminder summary dialog were never opened; only a stand-in `.modal.show` textarea was tested), Frappe's own CSS and dark theme, session expiry during a refresh, and the real `overview()` payload (the fixture now has its shape but is synthetic).
3. **Other browsers and devices.** Only the Browser pane (Chromium). Not run: Firefox, Safari, Edge, a real phone or tablet, IME composition (注音/倉頡) while a refresh arrives, screen readers, keyboard-only walk-through (Tabulator header cells are not tab stops; the sort `<select>` is the keyboard path), touch scrolling.
4. **Window scroll and long sessions.** Window scroll restore is implemented but the harness page is short; list scroll was tested. No soak test (hours of refreshes, memory growth, listener accumulation).
5. **1000-row Tabulator in a browser** was measured by D only; narrow-viewport switching was simulated with an `innerWidth` override.
6. **Road tab / map / bulk notification / priority save / note save flows** were not exercised (the harness rejects all writes by design), so nothing here proves they still work after the seam edits. Only the pre-existing `test_fleet_center_ui.cjs` (8 tests) covers some of them.
7. **Merge with #9/#11-#16** was A's analysis; I did not repeat it.

## 7. Commands to reproduce

```
node tests/test_fleet_center_ui.cjs && for t in plate filters refresh matrix inventory integration security; do node tests/test_fr_$t.cjs; done
for t in tests/test_gov_egress.py tests/test_road_events_core.py tests/test_vehicle_access.py; do python -I $t; done
node tests/perf_fr.cjs "$TMPDIR/fr_perf"
python -I tests/harness/serve.py --port 8765      # then open http://127.0.0.1:8765/ and read document.title
```

## 8. Round 2: Codex review fixes (2026-12-21)

| # | Finding | Fix | Regression test (fails on the old code) |
|---|---|---|---|
| 1 (P1) | Window used `days <= N` so overdue counted as a hit; cell hit looked only at the primary record | Numeric windows are `0 <= days <= N`; overdue is its own filter (`past`); each record carries `hit`, a cell is a hit if **any** record hits; row `sortDate` = earliest in-window date | `test_fr_matrix.cjs`: RFC 1 grouping, window rule, multi-record cell (earliest overdue + another due in 12 days is a hit for 30 and for past) |
| 2 (P1) | An un-numbered record bridged A111 and B222 into one duplicate group | Numbered records group only by shared certificate number; each un-numbered record is flagged against each numbered cluster separately (groups `[A,U]` and `[U,B]`, never `[A,U,B]`); order-independent | A111 / none / B222 test incl. permutations |
| 3 (P2) | `inventory.signature` missed priority, low, dateKind, source, manual … | Signature is the JSON of the whole model + window + onlyReview, so new display fields are covered automatically (1000 rows ≈ 30–40 ms) | one test per field family changes the signature; unchanged model does not |
| 4 (P2) | Stat cards stale while the search box is focused | `frPatchHeader` renders the real `render()` into a detached element and replaces only `.fc-hero/.fc-cards/.fc-notice` and kind-option labels; the input is never moved (focus, caret, IME kept) | harness scenarios: card number changes, same input element, selection kept, composition keeps element and value, no blur churn |
| 5 (P2) | Leaving 盤點表 never called `destroy` | Seam destroys the inventory when a non-inventory view renders or `render()` discards the node; soft refresh moves the old results node back and still reuses the table. `destroy` removes Tabulator, resize/slot listeners and timers, drops state, ignores a library that finishes loading afterwards, is idempotent | node tests with fake window/slot/timers; harness: no `.tabulator` left, resize listener count back to baseline; table reuse scenario |
| 6 (P3) | `.gitattributes` did not cover JSON, LICENSE, SHA256SUMS | explicit `eol=lf` rules for these plus `* text=auto eol=lf` | `test_fr_eol.cjs` (git check-attr, no CR bytes, SHA256SUMS still matches) |

Final runs (this session): node `test_fleet_center_ui` 8, `test_fr_plate` 13, `test_fr_filters` 15, `test_fr_refresh` 19, `test_fr_matrix` 26, `test_fr_inventory` 22, `test_fr_integration` 17, `test_fr_security` 12, `test_fr_eol` 4 — all pass; Python `test_gov_egress`, `test_road_events_core`, `test_vehicle_access` pass; browser harness **DONE 16/16** (no write calls, no non-local requests). Trial merges into #11, #12, #13, #14 and #16: conflict-free, `node --check` ok, existing UI tests and all `test_fr_*` pass.

Known remaining: the non-background load-failure line in `load()` (not a fleet-review line, left untouched) replaces the content without destroying a mounted inventory; its resize listener is released at the next `render()`. Un-numbered records can appear in several overlapping duplicate groups by design. The signature is key-order sensitive (a reorder costs one extra `replaceData`).
