'use strict';
// Integration + static-guarantee tests for the fleet-review modules (RFC 0003 phases 1-2), no browser needed.
// Loads plate, filters, refresh, matrix and inventory (pure parts) together over the de-identified synthetic payload,
// with the REAL frappe.fleet_calendar / sourceKind extracted from fleet_center.js.
// Run: node tests/test_fr_integration.cjs   (from the repository root). Offline; fixture plates are fake (ZZA-nnnn).
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '..');
const app = path.join(root, 'src', 'apps', 'fleet_bridge', 'fleet_bridge');
const pageFile = path.join(app, 'fleet_bridge', 'page', 'fleet_center', 'fleet_center.js');
const jsDir = path.join(app, 'public', 'js', 'fleet_review');
const cssDir = path.join(app, 'public', 'css');
const vendorDir = path.join(app, 'public', 'vendor', 'tabulator');
const modFiles = ['plate', 'filters', 'refresh', 'matrix', 'inventory'].map(n => path.join(jsDir, n + '.js'));

const code = fs.readFileSync(pageFile, 'utf8');
const pick = (a, b) => { const i = code.indexOf(a); assert.ok(i >= 0, a); const j = code.indexOf(b, i); assert.ok(j > i, b); return code.slice(i, j); };
const box = {frappe: {}, console};
vm.createContext(box);
vm.runInContext(pick('frappe.fleet_calendar = (() => {', 'frappe.pages["fleet-center"]'), box);
vm.runInContext(pick('  const sourceKind = ', '\n') + '\n this.sourceKind = sourceKind;', box);
const calendar = box.frappe.fleet_calendar, sourceKind = box.sourceKind;

const plate = require(path.join(jsDir, 'plate.js'));
const filters = require(path.join(jsDir, 'filters.js'));
const refresh = require(path.join(jsDir, 'refresh.js'));
const matrix = require(path.join(jsDir, 'matrix.js'));
const inventory = require(path.join(jsDir, 'inventory.js'));
const fixture = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic_overview.json'), 'utf8'));
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

const base = {calendar, sourceKind, window: 'all', showLow: true, onlyHigh: false, kind: ''};
const ids = (data, q) => new Set(plate.search(data.assets, q).assets.map(a => a.id));
const scoped = (data, q, o = {}) => matrix.build(data, {...base, ...o, assetIds: q ? ids(data, q) : null});
const cellKey = (id, cat) => id + '\t' + cat;

// minimal slot for inventory.mount (native table path; node has no Tabulator and no DOM)
function fakeSlot() {
  return {innerHTML: '', querySelector: () => null, contains: () => false, addEventListener() {}, removeEventListener() {}, ownerDocument: null};
}
function mkCtx(data, o = {}) {
  let state = {view: 'inventory', query: '', kind: '', period: 'all', category: '', onlyHigh: false, showLow: true};
  return Object.assign({data, calendar, esc, sourceKind, userKey: 'tester@example.invalid', storage: null, inv: {}, plate, matrix,
    getState: () => state, setState: p => { state = {...state, ...p}; }, openAsset() {}, persist() {}}, o);
}

let passed = 0, failed = 0;
const queue = [];
const test = (name, fn) => queue.push([name, fn]);

// ---------------------------------------------------------------------------------------------------------------
// 1. RFC acceptance cases, end to end: plate search -> assetIds -> matrix.build -> nativeTableHtml
test('plate search variants find the same vehicle (full/half width, case, hyphen, suffix)', () => {
  const d = fixture();
  const want = ['ZZ-ASSET-0003'];
  for (const q of ['ZZA-0003', 'zza-0003', 'zza0003', 'ＺＺＡ－０００３', 'ｚｚａ－０００３', ' zza 0003 ', 'ZZA‑0003', 'ZZA–0003', 'ZZA.0003', '0003', 'A0003'])
    assert.deepEqual([...ids(d, q)], want, `query ${JSON.stringify(q)}`);
});

test('multi-plate search: union in input order, unmatched reported, never merges vehicles', () => {
  const d = fixture();
  const r = plate.search(d.assets, 'zza-0002, ＺＺＡ０００１　ZZA-9999\nzza-0003');
  assert.deepEqual(r.assets.map(a => a.plate), ['ZZA-0002', 'ZZA-0001', 'ZZA-0003']);
  assert.deepEqual(r.unmatched, ['ZZA-9999']);
  const m = scoped(d, 'zza-0002, ZZA-0001, ZZA-0003');
  assert.deepEqual(m.rows.map(x => x.plate).sort(), ['ZZA-0001', 'ZZA-0002', 'ZZA-0003']);
  assert.equal(m.summary.vehicles, 3);
});

test('plate -> matrix -> native table: three-permit cell shows all 3 records when expanded, a count when collapsed', () => {
  const d = fixture();
  const m = scoped(d, 'ｚｚａ－０００３');
  assert.deepEqual(m.rows.map(r => r.id), ['ZZ-ASSET-0003']);
  const row = m.rows[0], permit = row.cells['通行證'];
  assert.equal(permit.records.length, 3, 'permit cell keeps every record');
  assert.equal(permit.extra, 2);
  const collapsed = inventory.nativeTableHtml(m, {}, esc);
  assert.ok(collapsed.includes('ZZA-0003') && collapsed.includes('另 2 筆'));
  assert.ok(!collapsed.includes('fr-recs'), 'collapsed: no record list');
  const open = inventory.nativeTableHtml(m, {expanded: [cellKey('ZZ-ASSET-0003', '通行證')]}, esc);
  const list = open.slice(open.indexOf('fr-recs'));
  assert.equal((list.match(/<li>/g) || []).length, 3, 'all three permit records visible');
  permit.records.forEach(x => assert.ok(open.includes(esc(x.description)), x.description));
  // only that vehicle is in the table
  assert.ok(!open.includes('ZZA-0001') && !open.includes('ZZA-0002'));
});

test('plate -> inventory.mount (real matrix + plate, fake slot): rows follow the search and window state', () => {
  const d = fixture(), slot = fakeSlot(), ctx = mkCtx(d);
  inventory.mount(slot, ctx);
  const all = (slot.innerHTML.match(/data-fr-row=/g) || []).length;
  assert.equal(all, d.assets.length);
  ctx.setState({query: 'zza-0003 ZZA-0001'});
  inventory.update(slot, ctx);
  assert.equal((slot.innerHTML.match(/data-fr-row=/g) || []).length, 2);
  ctx.setState({query: ''}); ctx.inv.window = 7;
  inventory.update(slot, ctx);
  const n7 = (slot.innerHTML.match(/data-fr-row=/g) || []).length;
  assert.ok(n7 > 0 && n7 < all, `window 7 narrows rows (${n7}/${all})`);
  inventory.destroy(slot);
  assert.equal(slot.innerHTML, '');
});

test('undated records sort last in an expanded cell and the review list still reaches them', () => {
  const d = fixture();
  const m = scoped(d, '');
  m.rows.forEach(r => Object.values(r.cells).forEach(c => {
    const dated = c.records.map(x => !!x.date);
    assert.deepEqual(dated, [...dated].sort((a, b) => b - a), `${r.plate}: dated first`);
  }));
  assert.ok(m.review.some(x => x.kind === 'missing_date'));
  assert.ok(m.summary.review === m.review.length);
});

// ---------------------------------------------------------------------------------------------------------------
// 2. permission scoping: an asset that is not in data.assets must never appear anywhere
test('asset outside data.assets never appears in search, rows, counts, review list or HTML', () => {
  const d = fixture();
  const hidden = d.assets.find(a => a.id === 'ZZ-ASSET-0003');
  const hiddenRecs = d.reminders.filter(r => r.asset_id === hidden.id);
  assert.ok(hiddenRecs.length >= 3);
  const full = scoped(d, '');
  const d2 = fixture();
  d2.assets = d2.assets.filter(a => a.id !== hidden.id);               // the server did not return it: permission scope
  // reminders for it may still be present in the payload (leaked rows); they must stay invisible
  assert.ok(d2.reminders.some(r => r.asset_id === hidden.id));
  assert.deepEqual([...ids(d2, hidden.plate)], [], 'search cannot find it');
  assert.deepEqual([...ids(d2, '0003')], []);
  const m = scoped(d2, '');
  assert.ok(!m.rows.some(r => r.id === hidden.id));
  assert.equal(m.summary.vehicles, full.summary.vehicles - 1);
  assert.equal(m.summary.records, full.summary.records - hiddenRecs.filter(r => ['驗車', '保險', '通行證'].includes(r.category)).length);
  assert.ok(!m.review.some(x => x.assetId === hidden.id || x.plate === hidden.plate));
  assert.equal(JSON.stringify(m).includes(hidden.plate), false, 'plate absent from the whole model');
  hiddenRecs.forEach(r => assert.equal(JSON.stringify(m).includes(r.record_id), false, r.record_id));
  const html = inventory.nativeTableHtml(m, {expanded: m.rows.flatMap(r => ['驗車', '保險', '通行證'].map(c => cellKey(r.id, c)))}, esc);
  assert.ok(!html.includes(hidden.plate));
  hiddenRecs.forEach(r => assert.ok(!html.includes(r.record_id)));
  const slot = fakeSlot(); inventory.mount(slot, mkCtx(d2));
  assert.ok(!slot.innerHTML.includes(hidden.plate));
  hiddenRecs.forEach(r => assert.ok(!slot.innerHTML.includes(r.record_id)));
  assert.equal(JSON.stringify(plate.search(d2.assets, '').assets).includes(hidden.plate), false);
});

test('assetIds can only narrow, never widen, the permitted scope', () => {
  const d = fixture();
  const m = matrix.build(d, {...base, assetIds: ['ZZ-ASSET-0001', 'ZZ-ASSET-NOT-MINE', '__proto__']});
  assert.deepEqual(m.rows.map(r => r.id), ['ZZ-ASSET-0001']);
});

test('company-level / orphan reminders (no asset in scope) are not spread to vehicles', () => {
  const d = fixture();
  d.reminders.push({record_id: 'ZZ-ORPHAN-1', asset_id: 'ADMIN', admin: true, category: '保險', description: '貨物險（公司）', recorded_due_date: '2026-12-25', effective_date: '2026-12-25', reminder_priority: '一般'});
  d.reminders.push({record_id: 'ZZ-ORPHAN-2', asset_id: '', category: '保險', description: '無車籍', recorded_due_date: '2026-12-25', effective_date: '2026-12-25'});
  const before = scoped(fixture(), ''), m = scoped(d, '');
  assert.equal(m.summary.records, before.summary.records);
  assert.ok(!JSON.stringify(m.rows).includes('ZZ-ORPHAN'));
});

// ---------------------------------------------------------------------------------------------------------------
// 3. read-only and no-egress guarantees (static)
const strip = src => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map(l => l.replace(/(^|\s)\/\/.*$/, '$1')).join('\n');
const sources = modFiles.map(f => [path.basename(f), strip(fs.readFileSync(f, 'utf8'))]);

test('new modules contain no network, write or dynamic-code APIs', () => {
  const banned = [/\bfrappe\s*\.\s*call\b/, /\bfrappe\s*\.\s*xcall\b/, /\bfetch\s*\(/, /XMLHttpRequest/, /sendBeacon/, /\bWebSocket\b/, /\bEventSource\b/, /\bimportScripts\b/,
    /\beval\s*\(/, /\bnew\s+Function\b/, /(^|[^\w.])Function\s*\(/, /document\s*\.\s*write/, /\bsetTimeout\s*\(\s*['"`]/, /\bsetInterval\s*\(\s*['"`]/,
    /\bnavigator\s*\.\s*clipboard/, /\.\s*download\s*\(/, /\bwindow\s*\.\s*open\b/, /document\s*\.\s*cookie/, /\bpostMessage\b/, /\bBroadcastChannel\b/, /\bindexedDB\b/];
  for (const [name, src] of sources) for (const re of banned) assert.ok(!re.test(src), `${name} matches ${re}`);
});

test('new modules reference no write/notification/note/priority method names', () => {
  const writes = ['set_reminder_priority', 'dashboard_priority', 'save_note', 'dashboard_note_update', 'dashboard_manual_update', 'dashboard_manual_create',
    'dashboard_manual_delete', 'dashboard_notification_update', 'notification_set', 'expected_version', 'road_refresh', 'frappe.client', 'frappe.desk', 'insert', 'submit_doc', 'delete_doc', 'save_doc'];
  for (const f of [...modFiles, ...fs.readdirSync(cssDir).map(n => path.join(cssDir, n))]) {
    const src = fs.readFileSync(f, 'utf8');
    for (const w of writes) assert.ok(!src.includes(w), `${path.basename(f)} mentions ${w}`);
  }
  const names = fs.readdirSync(jsDir).sort();
  assert.deepEqual(names, ['filters.js', 'inventory.js', 'matrix.js', 'plate.js', 'refresh.js'], 'unexpected extra file in fleet_review/');
});

test('every innerHTML assignment is an escaped template or a known renderer', () => {
  const ok = /innerHTML\s*=\s*(''|renderHtml\(|wrapParts\(|parts\[name\]|`[^`]*\$\{esc\(|'<option value="">全部<\/option>' \+)/;
  let n = 0;
  for (const [name, src] of sources) src.split('\n').forEach((l, i) => {
    if (!/innerHTML\s*=(?!=)/.test(l)) return;
    n++; assert.ok(ok.test(l), `${name}:${i + 1} unvetted innerHTML: ${l.trim().slice(0, 120)}`);
  });
  assert.ok(n >= 6 && n <= 12, `innerHTML sites ${n}`);
  for (const [name, src] of sources) assert.ok(!/insertAdjacentHTML|outerHTML|createContextualFragment|DOMParser/.test(src), name);
});

test('no external URL in the new modules, stylesheet, vendored Tabulator or the fleet-review seam', () => {
  const ext = /(?:https?:)?\/\/(?!localhost\b|127\.0\.0\.1\b|\[::1\]|www\.w3\.org\/2000\/svg)[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z]{2,}/;
  const cdnWords = /unpkg|jsdelivr|googleapis|gstatic|cloudflare|cdnjs|bootstrapcdn/i;
  const files = [...modFiles, ...fs.readdirSync(cssDir).map(n => path.join(cssDir, n)), path.join(vendorDir, 'tabulator.min.js'), path.join(vendorDir, 'tabulator.min.css')];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!ext.test(src.replace(/https:\/\/github\.com\/olifolkerd\/tabulator/g, '')), `${path.basename(f)} has an external URL: ${(src.match(ext) || [])[0]}`);
    assert.ok(!cdnWords.test(src), `${path.basename(f)} names a CDN`);
  }
  // the seam in fleet_center.js: lines that belong to fleet-review must stay local
  const seam = code.split('\n').filter(l => /fleet-review|FR_FILES|fleet_review|FR\(/.test(l));
  assert.ok(seam.length > 5, 'seam marker lines found');
  seam.forEach(l => assert.ok(!ext.test(l), `seam line has an external URL: ${l.trim().slice(0, 100)}`));
  // what remains in the whole page is only the pre-existing #9 map (Leaflet on cdnjs + NLSC tiles): nothing new may be added
  const hosts = [...new Set((code.match(/https?:\/\/[A-Za-z0-9.-]+/g) || []).map(u => u.replace(/^https?:\/\//, '')))].sort();
  const allowed = ['cdnjs.cloudflare.com', 'wmts.nlsc.gov.tw', 'www.w3.org'];
  hosts.forEach(h => assert.ok(allowed.includes(h), `new external host in fleet_center.js: ${h}`));
});

test('module loader URLs point at /assets/fleet_bridge/ only; Tabulator JS is the only vendored script', () => {
  const frFiles = code.match(/const FR_FILES = (.*?)\r?\n/)[1];
  assert.ok(frFiles.includes('/assets/fleet_bridge/js/fleet_review/'));
  assert.ok(!/https?:|\/\/[a-z]/i.test(frFiles), 'loader paths are same-origin');
  // run ensureLibs against a recording document: it must create exactly one script and local stylesheets
  const created = [], appended = [];
  const el = tag => { const e = {tag, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }}; created.push(e); return e; };
  const g = globalThis, prev = {document: g.document, window: g.window};
  g.document = {createElement: el, querySelector: () => null, head: {appendChild: e => appended.push(e)}};
  try {
    const p = inventory.ensureLibs();
    assert.ok(p && typeof p.then === 'function');
    const scripts = appended.filter(e => e.tag === 'script'), links = appended.filter(e => e.tag === 'link');
    assert.equal(scripts.length, 1);
    assert.equal(scripts[0].src, '/assets/fleet_bridge/vendor/tabulator/tabulator.min.js');
    links.forEach(l => assert.match(l.href, /^\/assets\/fleet_bridge\/(vendor\/tabulator\/tabulator\.min\.css|css\/fleet_review\.css)$/));
    assert.equal(appended.length, scripts.length + links.length);
    scripts[0].onerror();                                                   // simulate a 404: rejects, never throws into the page
    return p.then(() => assert.fail('should reject'), e => assert.match(String(e.message), /failed/));
  } finally { g.document = prev.document; if (prev.document === undefined) delete g.document; }
});

test('vendored Tabulator bytes match public/vendor/tabulator/SHA256SUMS; no other vendored file is shipped', () => {
  const sums = fs.readFileSync(path.join(vendorDir, 'SHA256SUMS'), 'utf8').split(/\r?\n/).filter(Boolean).map(l => l.match(/^([0-9a-f]{64}) \*?(.+)$/));
  assert.ok(sums.length >= 3 && sums.every(Boolean));
  const listed = new Set();
  for (const [, hash, name] of sums) {
    listed.add(name);
    const h = crypto.createHash('sha256').update(fs.readFileSync(path.join(vendorDir, name))).digest('hex');
    assert.equal(h, hash, `${name} hash`);
  }
  const shipped = fs.readdirSync(vendorDir).filter(n => n !== 'SHA256SUMS' && n !== 'VENDOR.md').sort();
  assert.deepEqual(shipped, [...listed].sort(), 'every shipped file is listed and vice versa');
  assert.deepEqual(fs.readdirSync(path.join(app, 'public', 'vendor')), ['tabulator'], 'only Tabulator is vendored');
  const js = fs.readFileSync(path.join(vendorDir, 'tabulator.min.js'), 'utf8');
  assert.ok(!/sourceMappingURL/.test(js), 'no source map reference (would 404)');
  assert.match(js, /6\.7\.1|Tabulator/);
});

// ---------------------------------------------------------------------------------------------------------------
// 4. cross-module wiring
test('favourite filter -> ctx.setState: stored conditions are applied as-is and drive the inventory', () => {
  const d = fixture(), mem = {};
  const storage = {getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }};
  const store = filters.createStore({storage, userKey: 'tester@example.invalid'});
  assert.equal(store.save('我的盤點', {view: 'inventory', query: 'zza-0003 ZZA-0001', kind: '', period: 'all', category: '', onlyHigh: false, showLow: true}).ok, true);
  const f = store.list()[0];
  const ctx = mkCtx(d);
  ctx.setState(f.state);
  assert.equal(ctx.getState().query, 'zza-0003 ZZA-0001');
  const slot = fakeSlot(); inventory.mount(slot, ctx);
  assert.equal((slot.innerHTML.match(/data-fr-row=/g) || []).length, 2);
  // the stored blob holds conditions only: no plate/description/notes of any vehicle
  const raw = Object.values(mem).join('');
  d.reminders.slice(0, 20).forEach(r => assert.ok(!raw.includes(r.description) || r.description.length < 3));
  assert.ok(!raw.includes('ZZ-REC-'));
});

test('refresh.signature: ignores as_of, notices any record change; matrix model is a pure function of the payload', () => {
  const a = fixture(), b = fixture();
  b.as_of = '2030-01-01 00:00:00';
  assert.equal(refresh.signature(a), refresh.signature(b));
  b.reminders[5].recorded_due_date = '2031-01-01';
  assert.notEqual(refresh.signature(a), refresh.signature(b));
  assert.deepEqual(scoped(a, ''), scoped(fixture(), ''), 'deterministic');
  const before = JSON.stringify(a);
  scoped(a, 'zza'); inventory.nativeTableHtml(scoped(a, ''), {}, esc);
  assert.equal(JSON.stringify(a), before, 'inputs are never mutated');
});

test('module exports follow the contract (UMD names and function shapes)', () => {
  assert.equal(plate.name, 'plate'); assert.equal(filters.name, 'filters'); assert.equal(refresh.name, 'refresh');
  assert.equal(matrix.name, 'matrix'); assert.equal(inventory.name, 'inventory');
  ['normalize', 'parseQuery', 'search', 'filterAssets', 'hintHtml'].forEach(k => assert.equal(typeof plate[k], 'function', 'plate.' + k));
  ['sanitize', 'createStore', 'mount', 'destroy'].forEach(k => assert.equal(typeof filters[k], 'function', 'filters.' + k));
  ['capture', 'restore', 'rerender', 'signature', 'isEditing', 'tracker'].forEach(k => assert.equal(typeof refresh[k], 'function', 'refresh.' + k));
  ['build', 'dateState', 'normalizeItemName'].forEach(k => assert.equal(typeof matrix[k], 'function', 'matrix.' + k));
  ['ensureLibs', 'mount', 'update', 'destroy'].forEach(k => assert.equal(typeof inventory[k], 'function', 'inventory.' + k));
  assert.deepEqual(filters.FILTER_KEYS, ['view', 'query', 'kind', 'period', 'category', 'onlyHigh', 'showLow']);
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; console.log('PASS', name); }
    catch (e) { failed++; console.log('FAIL', name, '\n    ', String(e && e.stack || e).split('\n').slice(0, 6).join('\n     ')); }
  }
  console.log(`${passed} of ${passed + failed} tests passed`);
  process.exit(failed ? 1 : 0);
})();
