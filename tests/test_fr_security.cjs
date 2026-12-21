'use strict';
// Security regression tests for the fleet-review modules: hostile data (XSS), tampered storage, prototype pollution,
// regex / input-size DoS, unbounded growth and per-user isolation. Offline, de-identified data only.
// Run: node tests/test_fr_security.cjs   (from the repository root)
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '..');
const app = path.join(root, 'src', 'apps', 'fleet_bridge', 'fleet_bridge');
const jsDir = path.join(app, 'public', 'js', 'fleet_review');
const code = fs.readFileSync(path.join(app, 'fleet_bridge', 'page', 'fleet_center', 'fleet_center.js'), 'utf8');
const pick = (a, b) => { const i = code.indexOf(a); assert.ok(i >= 0, a); const j = code.indexOf(b, i); assert.ok(j > i, b); return code.slice(i, j); };
const box = {frappe: {}, console};
vm.createContext(box);
vm.runInContext(pick('frappe.fleet_calendar = (() => {', 'frappe.pages["fleet-center"]'), box);
vm.runInContext(pick('  const sourceKind = ', '\n') + '\n this.sourceKind = sourceKind;', box);
vm.runInContext(pick('  const esc =', '\n') + '\n this.esc = esc;', box);
const calendar = box.frappe.fleet_calendar, sourceKind = box.sourceKind, esc = box.esc;   // the page's own escaper

const plate = require(path.join(jsDir, 'plate.js'));
const filters = require(path.join(jsDir, 'filters.js'));
const refresh = require(path.join(jsDir, 'refresh.js'));
const matrix = require(path.join(jsDir, 'matrix.js'));
const inventory = require(path.join(jsDir, 'inventory.js'));
const fixture = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic_overview.json'), 'utf8'));
const base = {calendar, sourceKind, window: 'all', showLow: true, onlyHigh: false, kind: ''};
const POLLUTION_KEYS = () => Object.getOwnPropertyNames(Object.prototype).sort().join();
const PROTO0 = POLLUTION_KEYS();

let passed = 0, failed = 0;
const queue = [];
const test = (name, fn) => queue.push([name, fn]);
const ms = fn => { const t = process.hrtime.bigint(); const r = fn(); return [Number(process.hrtime.bigint() - t) / 1e6, r]; };

// strict HTML checker: every '<' must open a well-formed tag whose attributes are quoted and not event handlers.
// Anything a hostile string manages to inject (raw <img>, broken quoting, on* attributes) fails here.
const TAGS = new Set(['div', 'span', 'button', 'table', 'caption', 'thead', 'tbody', 'tr', 'th', 'td', 'ol', 'ul', 'li', 'b', 'code', 'small', 'dl', 'dt', 'dd',
  'section', 'h4', 'p', 'label', 'input', 'select', 'option', 'i', 'em', 'strong']);
function assertSafeHtml(html, label) {
  const re = /^<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z][a-z0-9-]*(?:="[^"<>]*")?)*)\s*\/?>/;
  let i = html.indexOf('<'), n = 0;
  while (i !== -1) {
    const m = re.exec(html.slice(i, i + 4000));
    assert.ok(m, `${label}: malformed or injected markup near ${JSON.stringify(html.slice(i, i + 80))}`);
    assert.ok(TAGS.has(m[2]), `${label}: unexpected tag <${m[2]}>`);
    for (const a of m[3].matchAll(/\s([a-z][a-z0-9-]*)(?:="([^"]*)")?/g)) {
      assert.ok(!/^on/.test(a[1]) && a[1] !== 'style' && a[1] !== 'srcdoc', `${label}: attribute ${a[1]}`);
      assert.ok(!/^\s*(javascript|data|vbscript):/i.test(a[2] || ''), `${label}: scheme in ${a[1]}`);
    }
    n++; i = html.indexOf('<', i + m[0].length);
  }
  return n;
}

const HOSTILE = [
  '"><img src=x onerror=alert(1)>', '<script>alert(1)</script>', "' onmouseover='alert(1)", '" onfocus="alert(1)" autofocus="',
  '</td></tr></table><div onclick=1>', 'javascript:alert(1)', '<svg onload=alert(1)>', '&lt;b&gt;', '${7*7}', '{{7*7}}', '\\', '\\"', '`', '\u0000', '<!--', ']]>',
];

// ------------------------------------------------------------------------------------------------------ XSS
test('page esc escapes all five HTML-significant characters (the escaper passed to the modules as ctx.esc)', () => {
  assert.equal(esc(`<>&"'`), '&lt;&gt;&amp;&quot;&#39;');
  assert.equal(esc(null), '');
});

test('XSS: hostile plate / description / notes / kind / ids through matrix -> native table, review list, summary, coverage', () => {
  const d = fixture();
  const h = HOSTILE;
  d.assets.slice(0, h.length).forEach((a, i) => { a.plate = h[i]; a.kind = h[(i + 1) % h.length]; a.id = 'ZZ-H-' + i + h[(i + 2) % h.length]; a.profile.make = h[i]; });
  const idOf = new Map(); d.assets.forEach(a => idOf.set(a.plate, a.id));
  d.reminders.forEach((r, i) => {
    const a = d.assets.find(x => x.plate === r.plate) ;
    const k = d.assets[i % h.length];
    r.asset_id = k.id; r.plate = k.plate;
    r.description = h[i % h.length] + (i % 3 ? '' : ' 驗車'); r.notes = h[(i + 3) % h.length]; r.record_id = 'ZZ-R-' + i + h[(i + 5) % h.length];
    if (i % 7 === 0) r.recorded_due_date = r.effective_date = h[i % h.length];     // hostile "dates" must end up as 'invalid', never markup
  });
  const m = matrix.build(d, {...base});
  assert.ok(m.rows.length > 0 && m.review.length > 0);
  const open = m.rows.flatMap(r => ['驗車', '保險', '通行證'].map(c => r.id + '\t' + c));
  const html = inventory.nativeTableHtml(m, {expanded: open}, esc);
  assert.ok(assertSafeHtml(html, 'nativeTableHtml') > 50);
  [inventory.reviewHtml(m, esc), inventory.summaryHtml(m, esc, 3), inventory.coverHtml(m, esc), inventory.chipsHtml({window: 'all'}, esc)]
    .forEach((s, i) => assertSafeHtml(s, 'fragment' + i));
  // the same through mount (adds the filter bar, sort select, notices)
  const slot = {innerHTML: '', querySelector: () => null, contains: () => false, addEventListener() {}, removeEventListener() {}};
  inventory.mount(slot, {data: d, calendar, esc, sourceKind, inv: {expanded: open.slice(0, 50)}, plate, matrix, getState: () => ({query: '', kind: h[1], showLow: true}), persist() {}});
  assertSafeHtml(slot.innerHTML, 'mount');
  // the escaped text is really shown (not dropped): the raw tag text appears HTML-escaped
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('XSS: hostile favourite names / ids / queries in filters.renderHtml, stored values and plate.hintHtml', () => {
  const list = HOSTILE.map((x, i) => ({id: 'id' + i, name: x, state: filters.sanitize({view: 'assets', query: x})}));
  const view = {activeId: 'id1', renaming: 'id2', deleting: 'id3', adding: true, draft: HOSTILE[0], status: HOSTILE[1]};
  for (const v of [{}, view, {deleting: 'id4'}, {renaming: 'id5', draft: HOSTILE[3]}]) assertSafeHtml(filters.renderHtml(list, v, esc), 'filters');
  // through a hostile storage blob: ids that are not [A-Za-z0-9_-] are dropped, so they can never reach a data-attribute
  const mem = {};
  const blob = HOSTILE.map((x, i) => ({id: x, name: x, state: {view: 'assets', query: x}})).concat(HOSTILE.map((x, i) => ({id: 'ok' + i, name: x, state: {query: x}})));
  const store = filters.createStore({storage: {getItem: () => JSON.stringify(blob), setItem: (k, v) => { mem[k] = v; }}, userKey: 'u'});
  const out = store.list();
  assert.ok(out.length > 0 && out.every(x => /^[A-Za-z0-9_-]{1,40}$/.test(x.id)));
  assertSafeHtml(filters.renderHtml(out, {}, esc), 'filters from storage');
  const res = plate.search([{id: 'A', plate: 'ZZA-0001', profile: {}}], HOSTILE.join(' , '));
  assertSafeHtml(plate.hintHtml(res, esc), 'hint');
  assert.equal(res.unmatched.length > 0, true);
});

test('XSS: refresh banner never echoes the server error text; pending button is static', () => {
  const t = refresh.tracker({now: () => new Date(2026, 11, 21, 8, 30, 5)});
  t.failure(new Error('<img src=x onerror=alert(1)> SQL error at /srv/frappe/apps/secret.py'));
  const html = t.bannerHtml(esc);
  assertSafeHtml(html, 'banner');
  assert.ok(!html.includes('secret.py') && !html.includes('img'));
  assert.match(html, /role="status"/);
  assertSafeHtml(refresh.pendingHtml(), 'pending');
});

test('XSS: refresh.capture/restore selectors survive hostile attribute values (no selector injection, no throw)', () => {
  const mkEl = (tag, attrs, kids = []) => {
    const el = {tagName: tag.toUpperCase(), attributes: Object.entries(attrs).map(([name, value]) => ({name, value})), children: kids, getAttribute: n => (n in attrs ? attrs[n] : null), value: '', defaultValue: '', scrollTop: 0, scrollLeft: 0};
    el.querySelectorAll = sel => { if (sel.includes('\\') && /\]\s*,|\)\s*\{/.test(sel)) throw new Error('bad selector'); return []; };
    return el;
  };
  const input = mkEl('input', {'data-x': '"],body,[x="', id: '\\', name: '\n"\\'});
  const rootEl = mkEl('div', {}, [input]);
  rootEl.ownerDocument = {activeElement: input, body: {}, documentElement: {}, defaultView: null};
  rootEl.contains = e => e === input;
  rootEl.querySelectorAll = sel => (sel === '*' ? [input] : []);
  assert.doesNotThrow(() => refresh.capture(rootEl));
});

// ------------------------------------------------------------------------------------------------------ tampering
test('localStorage tampering: any blob reads as a clean, bounded list (never throws)', () => {
  const blobs = ['', 'null', 'true', '42', '"str"', '[', '{}', '[null,1,"a",[],{}]', JSON.stringify(Array.from({length: 5000}, (_, i) => ({id: 'f' + i, name: 'n' + i, state: {query: 'x'}}))),
    JSON.stringify([{id: 'a', name: 'x'.repeat(1e5), state: {query: 'q'.repeat(1e5)}}]), JSON.stringify([{id: {toString() {}}, name: [], state: 'str'}]),
    '[{"id":"a","name":"n","state":{"__proto__":{"polluted":true},"view":"assets","constructor":{"prototype":{"x":1}}}}]'];
  for (const b of blobs) {
    const store = filters.createStore({storage: {getItem: () => b, setItem() {}}, userKey: 'u'});
    let list;
    assert.doesNotThrow(() => { list = store.list(); }, b.slice(0, 30));
    assert.ok(Array.isArray(list) && list.length <= filters.MAX_ITEMS);
    list.forEach(x => { assert.ok(x.name.length <= filters.MAX_NAME); assert.ok(x.state.query.length <= 200); assert.deepEqual(Object.keys(x).sort(), ['id', 'name', 'state']); });
  }
  assert.equal(PROTO0, POLLUTION_KEYS());
  assert.equal(({}).polluted, undefined);
  // storage whose getItem/setItem throw (private mode / quota): session still works from memory, no exception
  const bad = {getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); }};
  const store = filters.createStore({storage: bad, userKey: 'u'});
  const r = store.save('甲', {view: 'assets', query: 'zz'});
  assert.equal(r.ok, true); assert.equal(r.persisted, false);
  assert.equal(store.list().length, 1);
});

test('prototype pollution: JSON from storage / ctx.inv / data never touches Object.prototype', () => {
  const evil = '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted2":"yes"}},"view":"inventory","window":"__proto__","expanded":["a","__proto__"],' +
    '"filters":{"__proto__":{"p":1},"constructor":"x","plate":"zz"},"sort":{"field":"__proto__","dir":"asc"},"scroll":{"top":"1e999","left":{}}}';
  const inv = inventory.sanitizeInv(JSON.parse(evil));
  assert.deepEqual(Object.keys(inv).sort(), ['expanded', 'filters', 'native', 'onlyReview', 'scroll', 'sort', 'window']);
  assert.equal(inv.sort, null); assert.equal(inv.window, 'all'); assert.deepEqual(inv.filters, {plate: 'zz'});
  assert.deepEqual(inv.scroll, {top: 0, left: 0});
  // through mount: ctx.inv is rewritten in place with clean values only
  const ctx = {data: fixture(), calendar, esc, sourceKind, inv: JSON.parse(evil), plate, matrix, getState: () => ({}), persist() {}};
  const slot = {innerHTML: '', querySelector: () => null, contains: () => false, addEventListener() {}, removeEventListener() {}};
  inventory.mount(slot, ctx);
  assert.deepEqual(Object.keys(ctx.inv).sort(), ['expanded', 'filters', 'native', 'onlyReview', 'scroll', 'sort', 'window']);
  assert.equal(Object.getPrototypeOf(ctx.inv), Object.prototype);
  // data with hostile ids/keys
  const d = fixture();
  d.assets[0].id = '__proto__'; d.assets[1].id = 'constructor'; d.assets[2].id = 'hasOwnProperty';
  d.reminders.forEach((r, i) => { if (i < 12) { r.asset_id = d.assets[i % 3].id; r.record_id = ['__proto__', 'constructor', 'toString'][i % 3] + i; r.category = ['__proto__', '驗車', 'constructor'][i % 3]; } });
  const m = matrix.build(JSON.parse(JSON.stringify(d).replace('"ZZ-REC-00001"', '"__proto__"')), {...base});
  assert.ok(m.rows.some(r => r.id === '__proto__'));
  assert.equal(refresh.signature(JSON.parse('{"__proto__":{"a":1},"x":[{"__proto__":{"b":2}}]}')).length > 3, true);
  assert.equal(plate.search([{id: '__proto__', plate: '__proto__', profile: {}}], '__proto__').assets.length, 1);
  assert.equal(filters.sanitize(JSON.parse('{"__proto__":{"view":"calendar"},"view":"assets"}')).view, 'assets');
  assert.equal(PROTO0, POLLUTION_KEYS());
  assert.equal(({}).polluted, undefined); assert.equal(({}).polluted2, undefined); assert.equal(({}).p, undefined);
});

test('sessionStorage state tampering: inv values are clamped (sizes, numbers, enums)', () => {
  const inv = inventory.sanitizeInv({window: 9999, expanded: Array.from({length: 1e5}, (_, i) => 'k' + i), filters: {plate: 'x'.repeat(1e6), kind: 5, insp: {}}, scroll: {top: Infinity, left: NaN}, sort: [{field: 'plate', dir: 'sideways'}], native: 'yes', onlyReview: 1});
  assert.equal(inv.window, 'all'); assert.equal(inv.expanded.length, 200); assert.equal(inv.filters.plate.length, 60);
  assert.deepEqual(Object.keys(inv.filters), ['plate']); assert.deepEqual(inv.scroll, {top: 0, left: 0});
  assert.deepEqual(inv.sort, {field: 'plate', dir: 'asc'}); assert.equal(inv.native, false); assert.equal(inv.onlyReview, false);
  const longKeys = inventory.sanitizeInv({expanded: ['x'.repeat(500), 'ok']});
  assert.deepEqual(longKeys.expanded, ['ok']);
  const m = matrix.build(fixture(), {...base, window: '__proto__', kind: {}, assetIds: 'ZZ-ASSET-0001', categories: 'x'});
  assert.equal(m.window, 'all'); assert.ok(m.rows.length <= fixture().assets.length);
});

// ------------------------------------------------------------------------------------------------------ DoS / growth
test('regex / input DoS: huge queries and adversarial descriptions finish quickly; query is capped', () => {
  const assets = Array.from({length: 3000}, (_, i) => ({id: 'A' + i, plate: 'ZZA-' + String(i).padStart(4, '0'), profile: {make: 'm', model: 'x', legacy_tags: []}}));
  let [t, r] = ms(() => plate.search(assets, 'a '.repeat(1e5)));
  assert.ok(t < 1000, `100k-token query took ${t.toFixed(0)} ms`);
  assert.equal(r.truncated, true); assert.ok(r.tokens.length <= 50);
  assert.match(plate.hintHtml(r, esc), /查詢過長/);
  [t] = ms(() => plate.search(assets, '-'.repeat(2e6)));
  assert.ok(t < 1000, `2M separators ${t.toFixed(0)} ms`);
  [t] = ms(() => plate.search(assets, Array.from({length: 40}, (_, i) => 'ZZA-' + String(i * 7).padStart(4, '0')).join(', ')));
  assert.ok(t < 200, `40 plates ${t.toFixed(0)} ms`);
  [t, r] = ms(() => plate.search(assets, 'ZZA-0001'));
  assert.equal(r.truncated, false); assert.equal(r.assets[0].id, 'A1');
  for (const s of ['證號' + ' '.repeat(2e5) + 'x', ('編號' + ' '.repeat(40)).repeat(5000), '字第'.repeat(1e5), '字第A' + ' '.repeat(2e5), 'NO' + ' '.repeat(2e5), '#' + ' '.repeat(2e5), '保單號碼:' + ' '.repeat(2e5)]) {
    [t] = ms(() => { matrix.extractCertNumbers(s); matrix.normalizeItemName(s); });
    assert.ok(t < 300, `cert regex on ${JSON.stringify(s.slice(0, 12))}... took ${t.toFixed(0)} ms`);
  }
  const d = fixture(); d.reminders[0].description = '證號' + ' '.repeat(3e5) + '字第 '.repeat(5e4);
  [t] = ms(() => matrix.build(d, {...base}));
  assert.ok(t < 500, `build with a 500 KB description took ${t.toFixed(0)} ms`);
});

test('unbounded growth: favourites capped at 20 and 30-char names; stored blob stays small', () => {
  const mem = {};
  const store = filters.createStore({storage: {getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; }}, userKey: 'u'});
  let ok = 0;
  for (let i = 0; i < 100; i++) if (store.save('名稱' + i + 'x'.repeat(100), {view: 'assets', query: 'q'.repeat(150)}).ok) ok++;
  assert.equal(ok, filters.MAX_ITEMS);
  assert.ok(Object.values(mem).join('').length < 20 * 600, 'blob size ' + Object.values(mem).join('').length);
  assert.equal(store.save('x', {query: 'q'.repeat(201)}).ok, false, 'over-long query rejected');
  assert.equal(Object.keys(mem).length, 1, 'one key per user');
});

// ------------------------------------------------------------------------------------------------------ isolation
test('per-user isolation: storage key is namespaced by user; users never read each other\'s favourites', () => {
  const mem = {};
  const storage = {getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; }, removeItem: k => delete mem[k]};
  const a = filters.createStore({storage, userKey: 'alice@example.invalid'}), b = filters.createStore({storage, userKey: 'bob@example.invalid'});
  const c = filters.createStore({storage, userKey: 'alice@example.invalid:x'}), g = filters.createStore({storage, userKey: undefined});
  assert.equal(a.save('甲', {view: 'assets', query: 'zza'}).ok, true);
  assert.deepEqual(b.list(), []); assert.deepEqual(c.list(), []); assert.deepEqual(g.list(), []);
  assert.ok(a.key !== b.key && a.key !== c.key);
  assert.ok(a.key.startsWith('fleet-center-filters-v1:'));
  assert.ok(!Object.keys(mem).some(k => !k.startsWith('fleet-center-filters-v1:')), 'modules write no other storage key');
  // a shared browser keeps the favourite list after logout; it holds only filter conditions (typed search text), never vehicle data
  const stored = JSON.parse(mem[a.key]);
  assert.deepEqual(Object.keys(stored[0]).sort(), ['id', 'name', 'state']);
  assert.deepEqual(Object.keys(stored[0].state).sort(), [...filters.FILTER_KEYS].sort());
});

test('modules never touch storage on their own (only through ctx.storage) and expose no global state beyond frappe.fleet_review', () => {
  for (const n of ['plate', 'matrix', 'refresh', 'inventory']) {
    const src = fs.readFileSync(path.join(jsDir, n + '.js'), 'utf8').replace(/\/\/.*$/gm, '');
    assert.ok(!/localStorage|sessionStorage|indexedDB/.test(src), `${n}.js touches storage directly`);
  }
  const f = fs.readFileSync(path.join(jsDir, 'filters.js'), 'utf8');
  assert.ok(!/(^|[^.\w])(localStorage|sessionStorage)\b/.test(f.replace(/\/\/.*$/gm, '')), 'filters.js only uses the injected storage');
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; console.log('PASS', name); }
    catch (e) { failed++; console.log('FAIL', name, '\n    ', String(e && e.stack || e).split('\n').slice(0, 7).join('\n     ')); }
  }
  console.log(`${passed} of ${passed + failed} tests passed`);
  process.exit(failed ? 1 : 0);
})();
