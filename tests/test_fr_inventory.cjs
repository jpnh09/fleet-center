'use strict';
const assert = require('node:assert');
const test = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const inv = require('../src/apps/fleet_bridge/fleet_bridge/public/js/fleet_review/inventory.js');

const rec = (id, date, extra = {}) => ({ recordId: id, description: extra.description || '項目' + id, date, dateKind: '到期日', state: extra.state || (date ? 'ok' : 'undated'), days: null, rel: date ? '10 天後' : '', notes: extra.notes || '', manual: !!extra.manual, priority: '一般', source: extra.source || '' });
const cell = (state, date, records = [], extra = {}) => ({ state, label: extra.label || (date || STATE[state]), date, dateKind: '到期日', rel: '', days: null, hit: !!extra.hit, extra: Math.max(0, records.length - 1), records });
const STATE = { none: '未見紀錄', undated: '缺日期', ok: '尚遠' };
function fixture() {
  const mk = (id, plate, kind, cells, review = 0) => ({ id, plate, kind, priority: '一般', low: false, cells, reviewCount: review, inWindow: true, sortDate: null });
  return {
    today: '2026-01-10', window: 'all', categories: ['驗車', '保險', '通行證'],
    rows: [
      mk('A3', 'ZZA-0003', 'Truck', { 驗車: cell('ok', '2026-03-01', [rec('r1', '2026-03-01')]), 保險: cell('none', null), 通行證: cell('ok', '2026-02-01', [rec('p1', '2026-02-01'), rec('p2', null), rec('p3', '2026-01-15')], { hit: true }) }, 2),
      mk('A1', 'ZZA-0001', 'Trailer', { 驗車: cell('undated', null, [rec('r2', null)]), 保險: cell('ok', '2026-05-01', [rec('i1', '2026-05-01')]), 通行證: cell('none', null) }),
      mk('A2', 'ZZA-0002', 'Truck', { 驗車: cell('ok', '2026-03-01', [rec('r3', '2026-03-01')]), 保險: cell('none', null), 通行證: cell('none', null) }),
      mk('H1', '<img src=x onerror=alert(1)>', 'Truck"><script>x</script>', { 驗車: cell('ok', '2026-04-01', [rec('h1', '2026-04-01', { description: '<b onclick=1>名稱</b>', notes: '<script>alert(1)</script>', source: '"&\'' })]), 保險: cell('none', null), 通行證: cell('none', null) }),
    ],
    summary: { vehicles: 4, vehiclesInWindow: 4, records: 7, overdue: 0, undated: 2, invalid: 0, noRecord: 5, review: 2, hiddenLow: 1, otherCategoryRecords: 3 },
    review: [{ kind: 'missing_date', id: 'x1', assetId: 'A1', plate: 'ZZA-0001', category: '驗車', recordIds: ['r2'], message: '缺日期 <i>' }, { kind: 'possible_duplicate', id: 'x2', assetId: 'A3', plate: 'ZZA-0003', category: '通行證', recordIds: ['p1', 'p2'], message: '疑似重複' }],
    coverage: { complete: false, notes: ['低優先已隱藏 1 筆', '其他類別不列入'] },
  };
}
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

test('columnDefs: frozen plate, sortable columns, filters', () => {
  const cols = inv.columnDefs(fixture());
  assert.deepStrictEqual(cols.map(c => c.field), ['plate', 'kind', 'insp', 'ins', 'permit', 'review']);
  assert.strictEqual(cols[0].frozen, true);
  assert.ok(cols.every(c => c.sort));
  assert.ok(cols[1].options.includes('Truck'));
  assert.strictEqual(cols[2].title, '驗車');
});

test('tableRows maps categories to keys and keeps ids', () => {
  const rows = inv.tableRows(fixture());
  assert.strictEqual(rows.length, 4);
  assert.strictEqual(rows[0].permit.records.length, 3);
  assert.strictEqual(rows[0].review, 2);
});

test('sort: undated last in both directions, stable ties by plate', () => {
  const rows = inv.tableRows(fixture());
  const asc = inv.sortRows(rows, { field: 'permit', dir: 'asc' }).map(r => r.id);
  assert.strictEqual(asc[0], 'A3'); // only dated permit cell
  assert.deepStrictEqual(asc.slice(1), inv.sortRows(rows, { field: 'plate', dir: 'asc' }).map(r => r.id).filter(x => x !== 'A3'), 'undated ties fall back to plate order');
  const desc = inv.sortRows(rows, { field: 'permit', dir: 'desc' }).map(r => r.id);
  assert.strictEqual(desc[0], 'A3');
  assert.deepStrictEqual(asc.slice(1), desc.slice(1), 'ties identical regardless of direction');
  // tie on 驗車 2026-03-01 between A3 and A2 -> plate asc (ZZA-0002 before ZZA-0003)
  const ins = inv.sortRows(rows, { field: 'insp', dir: 'asc' }).map(r => r.id);
  assert.deepStrictEqual(ins, ['A2', 'A3', 'H1', 'A1']);
  const insD = inv.sortRows(rows, { field: 'insp', dir: 'desc' }).map(r => r.id);
  assert.deepStrictEqual(insD, ['H1', 'A2', 'A3', 'A1']);
  const input = rows.map(r => r.id);
  assert.deepStrictEqual(rows.map(r => r.id), input, 'input not mutated');
});

test('filterRows: plate normalised, state, kind', () => {
  const rows = inv.tableRows(fixture());
  assert.deepStrictEqual(inv.filterRows(rows, { plate: 'ｚｚａ0001' }).map(r => r.id), ['A1']);
  assert.deepStrictEqual(inv.filterRows(rows, { plate: 'zza-000' }).length, 3);
  assert.deepStrictEqual(inv.filterRows(rows, { insp: 'undated' }).map(r => r.id), ['A1']);
  assert.deepStrictEqual(inv.filterRows(rows, { kind: 'Trailer' }).map(r => r.id), ['A1']);
  assert.strictEqual(inv.filterRows(rows, {}).length, 4);
});

test('visibleRows: window and onlyReview', () => {
  const m = fixture(); m.rows[1].inWindow = false;
  assert.strictEqual(inv.visibleRows(m, inv.sanitizeInv({ window: 30 })).length, 3);
  assert.strictEqual(inv.visibleRows(m, inv.sanitizeInv({ window: 'all' })).length, 4);
  assert.deepStrictEqual(inv.visibleRows(m, inv.sanitizeInv({ onlyReview: true })).map(r => r.id), ['A3']);
});

test('sanitizeInv: garbage tolerated', () => {
  const d = inv.sanitizeInv(null);
  assert.deepStrictEqual(d, { window: 'all', onlyReview: false, sort: null, filters: {}, expanded: [], scroll: { top: 0, left: 0 }, native: false });
  const s = inv.sanitizeInv({ window: '30', onlyReview: 'yes', sort: [{ field: 'permit', dir: 'desc' }], filters: { plate: 'x'.repeat(100), bogus: 'z', review: '1', ins: 5 }, expanded: ['a\tb', 5, 'a\tb'], scroll: { top: -3, left: 'q' }, native: 1 });
  assert.strictEqual(s.window, 30); assert.strictEqual(s.onlyReview, false);
  assert.deepStrictEqual(s.sort, { field: 'permit', dir: 'desc' });
  assert.deepStrictEqual(Object.keys(s.filters), ['plate']); assert.strictEqual(s.filters.plate.length, 60);
  assert.deepStrictEqual(s.expanded, ['a\tb']); assert.deepStrictEqual(s.scroll, { top: 0, left: 0 });
  assert.strictEqual(inv.sanitizeInv({ window: 365 }).window, 'all');
  assert.strictEqual(inv.sanitizeInv({ sort: { field: '__proto__', dir: 'asc' } }).sort, null);
});

test('nativeTableHtml: escapes hostile strings', () => {
  const m = fixture();
  const html = inv.nativeTableHtml(m, { expanded: ['H1\t驗車'] }, esc) + inv.reviewHtml(m, esc);
  assert.ok(!/<img src=x/.test(html) && !/<script/i.test(html) && !/<b onclick/.test(html), 'no raw hostile tags');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&quot;&amp;&#39;'));
  assert.ok(html.includes('缺日期 &lt;i&gt;'));
  assert.ok(!/ onerror=alert\(1\)>/.test(html));
});

test('nativeTableHtml: sort indicator, aria-sort, expansion lists all records undated last', () => {
  const m = fixture();
  const html = inv.nativeTableHtml(m, { sort: { field: 'permit', dir: 'asc' }, expanded: ['A3\t通行證'] }, esc);
  assert.ok(html.includes('aria-sort="ascending"') && html.includes('通行證 ▲'));
  assert.ok(html.includes('aria-expanded="true"') && html.includes('aria-expanded="false"'));
  const ol = html.slice(html.indexOf('<ol class="fr-recs"'), html.indexOf('</ol>'));
  const ids = [...ol.matchAll(/<code>(\w+)<\/code>/g)].map(x => x[1]);
  assert.deepStrictEqual(ids, ['p3', 'p1', 'p2'], 'dated asc then undated last');
  assert.ok(ol.includes('此格全部 3 筆紀錄') && ol.includes('日期：缺'));
  assert.ok(html.includes('data-fr-open="A3"'));
  const first = [...html.matchAll(/data-fr-row="(\w+)"/g)].map(x => x[1])[0];
  assert.strictEqual(first, 'A3');
});

test('nativeTableHtml: filters, empty state, collapsed by default', () => {
  const m = fixture();
  const none = inv.nativeTableHtml(m, { filters: { plate: 'nomatch' } }, esc);
  assert.ok(none.includes('這個條件沒有符合的車輛'));
  const all = inv.nativeTableHtml(m, {}, esc);
  assert.ok(!all.includes('fr-recs') && (all.match(/aria-expanded="false"/g) || []).length >= 4);
  assert.ok(inv.nativeTableHtml({ rows: [], categories: [] }, {}, esc).includes('沒有可顯示的車輛'));
});

test('chips, summary, review, coverage html', () => {
  assert.strictEqual((inv.chipsHtml(inv.sanitizeInv({ window: 30 }), esc).match(/aria-pressed="true"/g) || []).length, 1);
  assert.ok(inv.chipsHtml(inv.sanitizeInv({ window: 30 }), esc).match(/data-fr-win="30" aria-pressed="true"/));
  ['全部', '已過', '7 天', '30 天', '60 天', '90 天'].forEach(t => assert.ok(inv.chipsHtml(inv.sanitizeInv({}), esc).includes(t)));
  const m = fixture();
  const sum = inv.summaryHtml(m, esc, 3);
  assert.ok(sum.includes('低優先已隱藏') && sum.includes('目前顯示 3') && sum.includes('其他提醒'));
  const rv = inv.reviewHtml(m, esc);
  assert.ok(rv.includes('待核對（2）') && rv.includes('<code>p1</code>') && rv.includes('data-fr-open="A1"') && rv.includes('疑似重複'));
  assert.ok(inv.reviewHtml({ review: [] }, esc).includes('目前沒有待核對項目'));
  const cv = inv.coverHtml(m, esc);
  assert.ok(cv.includes('低優先已隱藏 1 筆') && cv.includes('不等於證件到期日'));
});

test('signature changes with content, not identity', () => {
  const a = fixture(), b = fixture();
  const i = inv.sanitizeInv({});
  assert.strictEqual(inv.signature(a, i), inv.signature(b, i));
  b.rows[0].cells['驗車'].records[0].notes = 'changed';
  assert.notStrictEqual(inv.signature(a, i), inv.signature(b, i));
  assert.notStrictEqual(inv.signature(a, i), inv.signature(a, inv.sanitizeInv({ window: 7 })));
});

function fakeSlot() {
  const listeners = [];
  return { innerHTML: '', listeners, addEventListener(t, f) { listeners.push([t, f]); }, removeEventListener(t, f) { const i = listeners.findIndex(x => x[0] === t && x[1] === f); if (i >= 0) listeners.splice(i, 1); }, querySelector() { return null; } };
}
function mkCtx(model, over = {}) {
  let opened = null, persisted = 0, built = 0;
  const ctx = { data: { assets: [] }, calendar: {}, esc, sourceKind: () => '', inv: {}, matrix: { build: (d, o) => { built++; ctx.lastOpts = o; return model; } }, getState: () => ({ query: '', kind: '', showLow: false, onlyHigh: false }), openAsset: id => { opened = id; }, persist: () => { persisted++; }, ...over };
  Object.defineProperties(ctx, { opened: { get: () => opened }, built: { get: () => built } });
  return ctx;
}

test('mount fallback path (no Tabulator, no DOM): native table, idempotent, destroy', () => {
  const slot = fakeSlot(), ctx = mkCtx(fixture());
  inv.mount(slot, ctx);
  assert.ok(slot.innerHTML.includes('class="fc-table fr-table"') && slot.innerHTML.includes('data-fr-root'));
  assert.ok(slot.innerHTML.includes('ZZA-0003') && slot.innerHTML.includes('待核對（2）') && slot.innerHTML.includes('data-fr-filter="plate"'));
  assert.strictEqual(slot.listeners.length, 4);
  const html1 = slot.innerHTML;
  inv.mount(slot, ctx); inv.update(slot, ctx);
  assert.strictEqual(slot.listeners.length, 4, 'listeners not duplicated');
  assert.strictEqual(slot.innerHTML, html1);
  // click plate -> openAsset
  const st = inv._state(slot);
  inv._handleClick(st, { target: { closest: sel => (sel === '[data-fr-open]' ? { getAttribute: () => 'A3' } : null) } });
  assert.strictEqual(ctx.opened, 'A3');
  // expand a cell
  inv._handleClick(st, { target: { closest: sel => (sel === '[data-fr-cell]' ? { getAttribute: n => (n === 'data-fr-cell' ? 'A3' : '通行證') } : null) } });
  assert.deepStrictEqual(ctx.inv.expanded, ['A3\t通行證']);
  assert.ok(slot.innerHTML.includes('此格全部 3 筆紀錄'));
  // window chip
  inv._handleClick(st, { target: { closest: sel => (sel === '[data-fr-win]' ? { getAttribute: () => '30' } : null) } });
  assert.strictEqual(ctx.inv.window, 30); assert.strictEqual(ctx.lastOpts.window, 30);
  inv.destroy(slot);
  assert.strictEqual(slot.listeners.length, 0); assert.strictEqual(slot.innerHTML, '');
  assert.strictEqual(inv._state(slot), undefined);
});

test('mount tolerates garbage ctx.inv and passes query ids to matrix', () => {
  const slot = fakeSlot();
  const plate = { search: (assets, q) => ({ assets: [{ id: 'A1' }, { id: 'A2' }] }) };
  const ctx = mkCtx(fixture(), { inv: 'garbage', plate, getState: () => ({ query: 'zza', kind: 'Truck', showLow: true, onlyHigh: false }), data: { assets: [{ id: 'A1' }] } });
  inv.mount(slot, ctx);
  assert.strictEqual(ctx.inv.window, 'all');
  assert.deepStrictEqual([...ctx.lastOpts.assetIds], ['A1', 'A2']);
  assert.strictEqual(ctx.lastOpts.kind, 'Truck'); assert.strictEqual(ctx.lastOpts.showLow, true);
  const s2 = fakeSlot();
  inv.mount(s2, mkCtx(null, { matrix: { build() { throw new Error('boom <x>'); } } }));
  assert.ok(s2.innerHTML.includes('role="alert"') && s2.innerHTML.includes('boom &lt;x&gt;'));
});

test('read-only: source has no write calls, no CDN, no editors', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/apps/fleet_bridge/fleet_bridge/public/js/fleet_review/inventory.js'), 'utf8');
  assert.ok(!/frappe\.call|\beditor\s*:|cellEdited|clipboard|download\(/.test(src));
  assert.ok(!/https?:\/\//.test(src), 'no absolute URLs');
  const css = fs.readFileSync(path.join(__dirname, '../src/apps/fleet_bridge/fleet_bridge/public/css/fleet_review.css'), 'utf8');
  assert.ok(!/https?:\/\/|@import/.test(css));
});

test('ensureLibs rejects without DOM (native fallback stays)', async () => {
  await assert.rejects(inv.ensureLibs(), /no DOM/);
});

test('1000 rows: pure pipeline fast', () => {
  const m = fixture(); const base = m.rows[0];
  m.rows = Array.from({ length: 1000 }, (_, i) => ({ ...base, id: 'V' + i, plate: 'ZZB-' + String(i).padStart(4, '0') }));
  const t = Date.now();
  const v = inv.applyView(m, inv.sanitizeInv({ sort: { field: 'permit', dir: 'asc' } }));
  inv.nativeTableHtml(m, {}, esc);
  assert.strictEqual(v.length, 1000);
  assert.ok(Date.now() - t < 1000, 'took ' + (Date.now() - t) + 'ms');
});

test('matrix.build integration on synthetic fixture (real fleet_calendar from fleet_center.js)', () => {
  const vm = require('node:vm');
  const matrix = require('../src/apps/fleet_bridge/fleet_bridge/public/js/fleet_review/matrix.js');
  const ov = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/synthetic_overview.json'), 'utf8'));
  const code = fs.readFileSync(path.join(__dirname, '../src/apps/fleet_bridge/fleet_bridge/fleet_bridge/page/fleet_center/fleet_center.js'), 'utf8');
  const a = code.indexOf('frappe.fleet_calendar = (() => {'), b = code.indexOf('frappe.pages["fleet-center"]', a);
  const box = { frappe: {} }; vm.createContext(box); vm.runInContext(code.slice(a, b), box);
  const calendar = box.frappe.fleet_calendar;
  for (const w of ['all', 'past', 7, 30, 90]) {
    const model = matrix.build(ov, { calendar, window: w, showLow: true, onlyHigh: false, kind: '' });
    const rows = inv.tableRows(model);
    assert.strictEqual(rows.length, model.rows.length);
    const html = inv.nativeTableHtml(model, { window: w, expanded: rows.length ? [rows[0].id + '\t驗車'] : [] }, esc) + inv.reviewHtml(model, esc) + inv.coverHtml(model, esc) + inv.summaryHtml(model, esc);
    assert.ok(html.includes('<table'));
    // every record of every displayed cell is reachable in the expansion lists
    const all = model.rows.flatMap(r => Object.values(r.cells).flatMap(c => c.records.map(x => x.recordId)));
    const open = inv.nativeTableHtml(model, { window: 'all', expanded: model.rows.flatMap(r => model.categories.map(c => r.id + '\t' + c)) }, esc);
    if (w === 'all') all.forEach(id => assert.ok(open.includes('<code>' + id + '</code>'), 'record ' + id));
    const slot = fakeSlot(); inv.mount(slot, mkCtx(model, { calendar })); assert.ok(slot.innerHTML.includes('fr-table')); inv.destroy(slot);
  }
});
