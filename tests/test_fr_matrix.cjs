'use strict';
// Offline checks for fleet_review/matrix.js (certificate expiry matrix, RFC 0003 acceptance cases). De-identified synthetic data only.
// Run: node tests/test_fr_matrix.cjs   (from the repository root)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const pageFile = path.join(root, 'src', 'apps', 'fleet_bridge', 'fleet_bridge', 'fleet_bridge', 'page', 'fleet_center', 'fleet_center.js');
const matrixFile = path.join(root, 'src', 'apps', 'fleet_bridge', 'fleet_bridge', 'public', 'js', 'fleet_review', 'matrix.js');
const code = fs.readFileSync(pageFile, 'utf8');
const pick = (a, b) => { const i = code.indexOf(a); assert.ok(i >= 0, a); const j = code.indexOf(b, i); assert.ok(j > i, b); return code.slice(i, j); };
const box = {frappe: {}, console};
vm.createContext(box);
vm.runInContext(pick('frappe.fleet_calendar = (() => {', 'frappe.pages["fleet-center"]'), box);   // the real date helpers
vm.runInContext(pick('  const sourceKind = ', '\n') + '\n this.sourceKind = sourceKind;', box);       // the real sourceKind
const calendar = box.frappe.fleet_calendar, sourceKind = box.sourceKind;
const M = require(matrixFile);
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic_overview.json'), 'utf8'));

const base = {calendar, sourceKind, window: 'all', showLow: true, onlyHigh: false, kind: ''};
const build = (data = fixture, o = {}) => M.build(data, {...base, ...o});
const rowOf = (m, n) => m.rows.find(r => r.id === `ZZ-ASSET-${String(n).padStart(4, '0')}`);
const reviewOf = (m, n, kind) => m.review.filter(x => x.assetId === `ZZ-ASSET-${String(n).padStart(4, '0')}` && (!kind || x.kind === kind));
const THREE = ['驗車', '保險', '通行證'];

let passed = 0, failed = 0;
const queue = [];
const test = (name, fn) => queue.push([name, fn]);

test('fixture is de-identified, deterministic and big enough', () => {
  assert.equal(fixture.today, '2026-12-21');
  assert.ok(fixture.assets.length >= 38 && fixture.assets.length <= 45, `vehicles ${fixture.assets.length}`);
  assert.ok(fixture.reminders.length >= 110 && fixture.reminders.length <= 130, `reminders ${fixture.reminders.length}`);
  fixture.assets.forEach(a => assert.match(a.plate, /^ZZA-\d{4}$/));
  const tmp = path.join(os.tmpdir(), `fr_syn_${process.pid}.json`);
  execFileSync(process.execPath, [path.join(__dirname, 'fixtures', 'make_synthetic_overview.cjs'), tmp], {stdio: 'pipe'});
  const again = fs.readFileSync(tmp, 'utf8'); fs.unlinkSync(tmp);
  assert.equal(again, fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic_overview.json'), 'utf8'));
});

test('uses the real calendar / sourceKind from fleet_center.js; local sourceKind fallback is equal', () => {
  const withInjected = build(), withFallback = M.build(fixture, {...base, sourceKind: undefined});
  assert.deepEqual(withFallback, withInjected);
  assert.equal(typeof sourceKind, 'function');
});

test('RFC 1: yesterday / today / day 30 / day 31 / day 60 / day 90 group correctly', () => {
  const m30 = build(fixture, {window: 30});
  const r1 = rowOf(m30, 1), r2 = rowOf(m30, 2);
  assert.equal(r1.cells['驗車'].days, -1); assert.equal(r1.cells['驗車'].state, 'overdue'); assert.equal(r1.cells['驗車'].rel, '已過 1 天');
  assert.equal(r1.cells['保險'].days, 0); assert.equal(r1.cells['保險'].state, 'soon'); assert.equal(r1.cells['保險'].rel, '今天');
  assert.equal(r1.cells['通行證'].days, 30); assert.equal(r1.cells['通行證'].state, 'soon');
  assert.equal(r1.cells['驗車'].hit, false, 'yesterday (overdue) is NOT inside numeric window 30');
  assert.equal(r1.cells['保險'].hit, true, 'today is inside window 30'); assert.equal(r1.cells['通行證'].hit, true, 'day 30 is inside window 30');
  assert.equal(r1.inWindow, true);
  assert.equal(r2.cells['驗車'].days, 31); assert.equal(r2.cells['驗車'].state, 'ok');
  assert.ok(THREE.every(c => !r2.cells[c].hit), 'day 31, 60, 90 are outside window 30');
  assert.equal(r2.inWindow, false);
  const hits = (w, n, c) => rowOf(build(fixture, {window: w}), n).cells[c].hit;
  assert.equal(hits(60, 2, '驗車'), true); assert.equal(hits(60, 2, '保險'), true); assert.equal(hits(60, 2, '通行證'), false);
  assert.equal(hits(90, 2, '通行證'), true);
  assert.equal(hits(7, 1, '通行證'), false); assert.equal(hits(7, 1, '驗車'), false, 'overdue is not a hit for numeric windows');
  assert.equal(hits('past', 1, '驗車'), true); assert.equal(hits('past', 1, '保險'), false);
  assert.equal(hits('30', 1, '通行證'), true, 'numeric strings are accepted');
  assert.equal(build(fixture, {window: 30}).window, 30);
  assert.equal(build(fixture, {window: 'bogus'}).window, 'all');
  assert.equal(M.dateState(30, '到期日').state, 'soon'); assert.equal(M.dateState(31, '到期日').state, 'ok');
  assert.equal(M.dateState(-1, '到期日').rel, '已過期 1 天'); assert.equal(M.dateState(-2, '定檢日').rel, '已過 2 天');
  assert.equal(M.dateState(1, '到期日').rel, '明天'); assert.equal(M.dateState(null, '到期日').state, 'undated');
});

test('window rule: 0 <= days <= N; overdue is independent (past); all = any valid date', () => {
  const recs = [['A', '2026-12-20'], ['B', '2026-12-21'], ['C', '2026-12-28'], ['D', '2026-12-29'], ['E', '2027-01-20'], ['F', '2027-01-21']];
  const one = (date, w) => build({today: '2026-12-21', assets: [{id: 'A1', plate: 'ZZA-7100', kind: 'Truck'}],
    reminders: [{record_id: 'R', asset_id: 'A1', category: '保險', recorded_due_date: date, effective_date: date, description: 'x'}]}, {window: w});
  const hit = (date, w) => one(date, w).rows[0].cells['保險'].hit;
  assert.equal(hit('2026-12-20', 7), false); assert.equal(hit('2026-12-20', 'past'), true); assert.equal(hit('2026-12-20', 'all'), true);
  assert.equal(hit('2026-12-21', 7), true); assert.equal(hit('2026-12-21', 'past'), false);
  assert.equal(hit('2026-12-28', 7), true); assert.equal(hit('2026-12-29', 7), false);
  assert.equal(hit('2027-01-20', 30), true); assert.equal(hit('2027-01-21', 30), false);
  assert.equal(hit('2026-12-20', 0), false, 'window 0 = today only'); assert.equal(hit('2026-12-21', 0), true);
  assert.equal(hit(null, 'all'), false); assert.equal(hit('2026-02-30', 'all'), false, 'undated / invalid never hit');
  assert.equal(one('2026-12-20', 30).rows[0].inWindow, false); assert.equal(one('2026-12-20', 30).summary.vehiclesInWindow, 0);
  assert.equal(one('2026-12-20', 'past').summary.vehiclesInWindow, 1);
  assert.equal(recs.length, 6);
});

test('window rule: a cell with several records is a hit if ANY record is in the window (earliest overdue + one due in 12 days)', () => {
  const mk = w => build({today: '2026-12-21', assets: [{id: 'A1', plate: 'ZZA-7101', kind: 'Truck'}, {id: 'A2', plate: 'ZZA-7102', kind: 'Truck'}],
    reminders: [
      {record_id: 'R1', asset_id: 'A1', category: '通行證', recorded_due_date: '2026-12-10', effective_date: '2026-12-10', description: '舊證 字第P1號'},
      {record_id: 'R2', asset_id: 'A1', category: '通行證', recorded_due_date: '2027-01-02', effective_date: '2027-01-02', description: '新證 字第P2號'},
      {record_id: 'R3', asset_id: 'A2', category: '通行證', recorded_due_date: '2026-12-10', effective_date: '2026-12-10', description: '舊證 字第P3號'}]}, {window: w});
  const m30 = mk(30), c = m30.rows.find(r => r.id === 'A1').cells['通行證'];
  assert.equal(c.state, 'overdue', 'primary is still the earliest (overdue) record'); assert.equal(c.date, '2026-12-10'); assert.equal(c.extra, 1);
  assert.equal(c.hit, true, 'window 30: the second record (day 12) is inside');
  assert.deepEqual(c.records.map(r => r.hit), [false, true]);
  assert.equal(m30.rows.find(r => r.id === 'A1').inWindow, true);
  assert.equal(m30.rows.find(r => r.id === 'A1').sortDate, '2027-01-02', 'sortDate = earliest date inside the window');
  assert.equal(m30.rows.find(r => r.id === 'A2').inWindow, false); assert.equal(m30.summary.vehiclesInWindow, 1);
  assert.equal(m30.rows[0].id, 'A1', 'rows inside the window come first');
  assert.equal(mk('past').rows.find(r => r.id === 'A1').cells['通行證'].hit, true, 'the overdue record also hits past');
  assert.deepEqual(mk('past').rows.find(r => r.id === 'A1').cells['通行證'].records.map(r => r.hit), [true, false]);
  assert.equal(mk(7).rows.find(r => r.id === 'A1').cells['通行證'].hit, false, 'day 12 is outside window 7');
  assert.equal(mk(30).rows.find(r => r.id === 'A2').sortDate, '2026-12-10', 'no hit: falls back to the earliest date');
});

test('RFC 1: blank and invalid dates are not mixed with "none" and not mistaken for dates', () => {
  const m = build();
  const r4 = rowOf(m, 4), r5 = rowOf(m, 5), r6 = rowOf(m, 6);
  assert.equal(r4.cells['保險'].state, 'undated'); assert.equal(r4.cells['保險'].label, '缺日期'); assert.equal(r4.cells['保險'].date, null);
  assert.equal(r4.cells['驗車'].state, 'undated');       // '' counts as blank
  assert.equal(r4.cells['通行證'].state, 'none'); assert.equal(r4.cells['通行證'].label, '未見紀錄');
  assert.equal(r5.cells['驗車'].state, 'invalid'); assert.equal(r5.cells['驗車'].label, '日期異常');   // 2026-02-30 is impossible
  assert.equal(r5.cells['保險'].state, 'invalid');       // 'abc'
  assert.equal(r5.cells['通行證'].state, 'soon');
  assert.ok(THREE.every(c => r6.cells[c].state === 'none' && r6.cells[c].label === '未見紀錄'));
  assert.equal(r6.reviewCount, 1);
  assert.equal(reviewOf(m, 6)[0].kind, 'no_record');
  assert.ok(!JSON.stringify(m).includes('失效'), 'never concludes a certificate is invalid');
  assert.ok(m.summary.undated >= 3 && m.summary.invalid >= 2);
});

test('RFC 1: a vehicle with only undated reminders stays reachable through review even when the window excludes it', () => {
  [7, 30, 'past'].forEach(w => {
    const m = build(fixture, {window: w});
    assert.equal(rowOf(m, 4).inWindow, false, `window ${w}`);
    const items = reviewOf(m, 4, 'missing_date');
    assert.equal(items.length, 2);
    assert.ok(items.every(x => x.recordIds.length === 1 && x.plate === 'ZZA-0004'));
    assert.equal(m.review.some(x => x.assetId === 'ZZ-ASSET-0004'), true);
  });
  assert.equal(reviewOf(build(), 5, 'invalid_date').length, 2);
});

test('RFC 3: three permits on one vehicle are all present, sorted by date, extra = 2', () => {
  const c = rowOf(build(), 3).cells['通行證'];
  assert.equal(c.records.length, 3); assert.equal(c.extra, 2);
  assert.deepEqual(c.records.map(r => r.date), [5, 12, 40].map(n => new Date(Date.UTC(2026, 11, 21 + n)).toISOString().slice(0, 10)));
  assert.equal(c.date, c.records[0].date); assert.equal(c.state, 'soon');
  assert.ok(c.records.every(r => r.description && r.recordId && r.source && r.dateKind === '到期日'));
  const m7 = rowOf(build(fixture, {window: 7}), 3).cells['通行證'];
  assert.equal(m7.records.length, 3, 'window never drops cell records');
});

test('cell shows the earliest date including past dates; undated records sort last and count as extra', () => {
  const c = rowOf(build(), 12).cells['保險'];
  assert.deepEqual(c.records.map(r => r.state), ['soon', 'undated', 'invalid']);
  assert.equal(c.state, 'soon'); assert.equal(c.extra, 2);
  const r10 = rowOf(build(), 10).cells['驗車'];
  assert.equal(r10.days, -5); assert.equal(r10.state, 'overdue');
});

test('RFC 3: different certificate numbers on the same date are NOT possible duplicates', () => {
  const m = build();
  assert.equal(reviewOf(m, 8, 'possible_duplicate').length, 0);
  const c = rowOf(m, 8).cells['通行證'];
  assert.equal(c.records.length, 2); assert.ok(c.records.every(r => r.dup === false));
});

test('RFC 3: true duplicates are flagged yet the original counts are unchanged', () => {
  const m = build();
  const dups = reviewOf(m, 7, 'possible_duplicate');
  assert.equal(dups.length, 1); assert.equal(dups[0].recordIds.length, 2); assert.equal(dups[0].category, '保險');
  const c = rowOf(m, 7).cells['保險'];
  assert.equal(c.records.length, 2); assert.equal(c.extra, 1); assert.ok(c.records.every(r => r.dup === true));
  // same certificate number written differently (full width, hyphen, case, No./證號) -> duplicates; counts still intact
  assert.equal(reviewOf(m, 17, 'possible_duplicate').length, 1);
  assert.equal(reviewOf(m, 18, 'possible_duplicate').length, 1);
  assert.equal(rowOf(m, 18).cells['通行證'].records.length, 2);
  // flags never reduce the record count
  const total = m.rows.reduce((n, r) => n + THREE.reduce((k, c2) => k + r.cells[c2].records.length, 0), 0);
  assert.equal(total, m.summary.records);
});

test('duplicate rule details: one-sided certificate, different dates, different names, empty names, manual items', () => {
  const mk = list => build({today: '2026-12-21', assets: [{id: 'A1', plate: 'ZZA-7001', kind: 'Truck', reminder_priority: '一般'}],
    reminders: list.map((x, i) => ({record_id: `R${i}`, asset_id: 'A1', plate: 'ZZA-7001', category: '通行證', reminder_priority: '一般', recorded_due_date: x[1], effective_date: x[1], description: x[0]}))});
  const dupCount = list => mk(list).review.filter(x => x.kind === 'possible_duplicate').length;
  assert.equal(dupCount([['港區通行證 字第X123號', '2027-01-05'], ['港區通行證', '2027-01-05']]), 1, 'only one side carries a number: still flagged for human review');
  assert.equal(dupCount([['港區通行證 字第X123號', '2027-01-05'], ['港區通行證 字第X124號', '2027-01-05']]), 0);
  assert.equal(dupCount([['港區通行證', '2027-01-05'], ['港區通行證', '2027-01-06']]), 0, 'different dates');
  assert.equal(dupCount([['港區通行證', '2027-01-05'], ['道路通行證', '2027-01-05']]), 0, 'different names');
  assert.equal(dupCount([['', '2027-01-05'], ['', '2027-01-05']]), 0, 'empty names are never matched');
  assert.equal(dupCount([['港區通行證', null], ['港區通行證', null]]), 0, 'two blank dates are not a duplicate (they are missing_date)');
  assert.equal(dupCount([['港區通行證（１）', '2027-01-05'], ['港區通行證(1)', '2027-01-05']]), 1, 'full/half width and punctuation normalised');
  assert.equal(dupCount([['港區通行證 字第X1號', '2027-01-05'], ['港區通行證 字第X2號', '2027-01-05'], ['港區通行證 字第X1號', '2027-01-05']]), 1, 'X1 twice, X2 excluded from the pair');
  assert.deepEqual(M.extractCertNumbers('北字第A-12號 NO. b99 證號：ｃ８８８').sort(), ['A12', 'B99', 'C888']);
  assert.deepEqual(M.extractCertNumbers('強制險 note 2 NO TRUCK'), [], 'a number must contain a digit');
  assert.equal(M.normalizeItemName('港區通行證　字第A12號 (續)'), '港區通行證續');
});

test('duplicates: an un-numbered record never bridges two different certificate numbers (A111 / none / B222)', () => {
  const D = '2027-01-05', ids = ['R-A', 'R-U', 'R-B'];
  const specs = {'R-A': '港區通行證 字第A111號', 'R-U': '港區通行證', 'R-B': '港區通行證 字第B222號'};
  const run = order => build({today: '2026-12-21', assets: [{id: 'A1', plate: 'ZZA-7200', kind: 'Truck'}],
    reminders: order.map(id => ({record_id: id, asset_id: 'A1', category: '通行證', recorded_due_date: D, effective_date: D, description: specs[id]}))});
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]].map(p => p.map(i => ids[i]));
  let reference = null;
  perms.forEach(order => {
    const m = run(order), dups = m.review.filter(x => x.kind === 'possible_duplicate');
    assert.ok(dups.length >= 1, order.join());
    dups.forEach(g => assert.ok(!(g.recordIds.includes('R-A') && g.recordIds.includes('R-B')), `group joins A111 and B222: ${g.recordIds}`));
    assert.ok(dups.some(g => g.recordIds.includes('R-U') && g.recordIds.includes('R-A')), 'un-numbered record is flagged against A111');
    assert.ok(dups.some(g => g.recordIds.includes('R-U') && g.recordIds.includes('R-B')), 'and (separately) against B222');
    const c = m.rows[0].cells['通行證'];
    assert.equal(c.records.length, 3, 'all original records retained'); assert.equal(c.extra, 2); assert.equal(m.summary.records, 3);
    assert.ok(c.records.every(r => r.dup === true));
    const sig = JSON.stringify(dups.map(g => g.recordIds)); if (reference === null) reference = sig; assert.equal(sig, reference, 'order independent');
    assert.equal(new Set(dups.map(g => g.id)).size, dups.length, 'review ids are unique');
  });
  // same certificate number + nothing else: still grouped; two un-numbered together: grouped
  const two = specs2 => build({today: '2026-12-21', assets: [{id: 'A1', plate: 'ZZA-7201', kind: 'Truck'}],
    reminders: specs2.map((d, i) => ({record_id: `S${i}`, asset_id: 'A1', category: '通行證', recorded_due_date: D, effective_date: D, description: d}))}).review.filter(x => x.kind === 'possible_duplicate');
  assert.deepEqual(two(['港區通行證 字第A111號', '港區通行證 NO. a-111']).map(g => g.recordIds), [['S0', 'S1']]);
  assert.deepEqual(two(['港區通行證', '港區通行證']).map(g => g.recordIds), [['S0', 'S1']]);
  assert.equal(two(['港區通行證 字第A111號', '港區通行證 字第B222號']).length, 0, 'different numbers, nothing else');
  // two un-numbered + A111 + B222: each numbered cluster is flagged with both un-numbered records, never together
  const four = two(['港區通行證 字第A111號', '港區通行證', '港區通行證 字第B222號', '港區通行證']);
  assert.equal(four.length, 2); four.forEach(g => { assert.equal(g.recordIds.length, 3); assert.ok(!(g.recordIds.includes('S0') && g.recordIds.includes('S2'))); });
  // multi-number chain A{1,2} B{2,3} C{3,4}? A-C share nothing: never one group
  const chain = two(['港區通行證 證號：X11 編號 X22', '港區通行證 證號：X22 編號 X33', '港區通行證 證號：X33 編號 X44']);
  chain.forEach(g => assert.ok(!(g.recordIds.includes('S0') && g.recordIds.includes('S2')), 'S0 and S2 share no number'));
  assert.ok(chain.length >= 2, 'chain pairs S0-S1 and S1-S2 are still surfaced');
});

test('RFC: low-priority hiding is counted, shown in coverage and in the cell', () => {
  const all = build(fixture, {showLow: true}), hid = build(fixture, {showLow: false});
  const lowIn3 = fixture.reminders.filter(r => r.reminder_priority === '低優先' && THREE.includes(r.category) && fixture.assets.some(a => a.id === r.asset_id)).length;
  assert.ok(lowIn3 >= 3);
  assert.equal(all.summary.hiddenLow, 0);
  assert.equal(hid.summary.hiddenLow, lowIn3);
  assert.equal(hid.summary.records, all.summary.records - lowIn3);
  const c = rowOf(hid, 11).cells['驗車'];
  assert.equal(c.state, 'hiddenLow'); assert.match(c.label, /已隱藏 1 筆低優先/); assert.equal(c.records.length, 0);
  assert.equal(rowOf(hid, 11).cells['通行證'].state, 'none', 'nothing hidden there: still "未見紀錄"');
  assert.equal(hid.coverage.complete, false);
  assert.ok(hid.coverage.notes.some(n => n.includes(String(lowIn3)) && n.includes('低優先')));
  assert.equal(rowOf(hid, 11).low, true); assert.equal(rowOf(hid, 11).priority, '低優先');
  assert.equal(hid.rows.length, all.rows.length, 'vehicles are still listed');
  // onlyHigh hides normal-priority records and says so
  const hi = build(fixture, {onlyHigh: true});
  assert.ok(hi.summary.hiddenOther > 0); assert.ok(hi.coverage.notes.some(n => n.includes('僅看高優先')));
  assert.equal(rowOf(hi, 1).cells['保險'].records.length, 1, 'ZZA-0001 is 高優先');
});

test('RFC 5: permission scope — only passed assets appear, assetIds respected, no leaks into counts', () => {
  const m = build();
  assert.ok(!m.rows.some(r => r.id === 'ZZ-ASSET-9999'));
  assert.ok(!JSON.stringify(m).includes('ZZ-REC-OUT-1') && !JSON.stringify(m).includes('ZZA-9999'));
  assert.ok(!JSON.stringify(m).includes('ZZ-REC-CO-1'), 'company-level item is not spread to vehicles');
  assert.equal(m.summary.unlinkedRecords, 1);
  assert.ok(m.coverage.notes.some(n => n.includes('公司層級')));
  // restrict the payload to a subset (what a narrower server scope would send)
  const keep = new Set(['ZZ-ASSET-0001', 'ZZ-ASSET-0002', 'ZZ-ASSET-0003']);
  const sub = {...fixture, assets: fixture.assets.filter(a => keep.has(a.id))};
  const ms = build(sub);
  assert.deepEqual(ms.rows.map(r => r.id).sort(), [...keep]);
  const expected = fixture.reminders.filter(r => keep.has(r.asset_id)).length;
  assert.equal(ms.summary.records, expected); assert.equal(ms.summary.vehicles, 3);
  assert.equal(ms.summary.otherCategoryRecords, 0);
  assert.ok(ms.review.every(x => keep.has(x.assetId)));
  // assetIds filter (Set and Array) narrows further, never widens
  const mf = build(fixture, {assetIds: new Set(['ZZ-ASSET-0001', 'ZZ-ASSET-9999'])});
  assert.deepEqual(mf.rows.map(r => r.id), ['ZZ-ASSET-0001']); assert.equal(mf.summary.vehicles, 1); assert.equal(mf.summary.records, 3);
  assert.deepEqual(build(fixture, {assetIds: ['ZZ-ASSET-0002']}).rows.map(r => r.id), ['ZZ-ASSET-0002']);
  assert.equal(build(fixture, {assetIds: []}).rows.length, 0);
  assert.equal(build(fixture, {kind: 'Passenger'}).rows.every(r => r.kind === 'Passenger'), true);
  // plate is only a label: a record whose plate matches but whose asset id is unknown is not joined
  const stray = build({today: fixture.today, assets: [{id: 'X1', plate: 'ZZA-0100', kind: 'Truck'}], reminders: [{record_id: 'S1', asset_id: 'X2', plate: 'ZZA-0100', category: '驗車', effective_date: '2027-01-01', recorded_due_date: '2027-01-01'}]});
  assert.equal(stray.summary.records, 0); assert.equal(stray.rows[0].cells['驗車'].state, 'none');
});

test('join by asset id: two masters sharing a plate stay separate', () => {
  const m = build();
  const same = m.rows.filter(r => r.plate === 'ZZA-0015');
  assert.equal(same.length, 2);
  const a = rowOf(m, 15), b = rowOf(m, 41);
  assert.equal(a.cells['驗車'].days, 1); assert.equal(b.cells['驗車'].days, 80);
  assert.equal(a.cells['保險'].state, 'none'); assert.equal(b.cells['保險'].state, 'overdue');
  assert.equal(build({...fixture, assets: [...fixture.assets, fixture.assets[0]]}).rows.length, fixture.assets.length, 'assets de-duplicated by id');
});

test('records are de-duplicated by record id', () => {
  const m = build();
  assert.equal(rowOf(m, 13).cells['驗車'].records.length, 1);
  assert.equal(m.summary.duplicateRecordIds, 1);
  assert.ok(m.coverage.notes.some(n => n.includes('重複的紀錄編號')));
  const ids = []; m.rows.forEach(r => THREE.forEach(c => r.cells[c].records.forEach(x => ids.push(x.recordId))));
  assert.equal(new Set(ids).size, ids.length);
});

test('other-category records are counted, noted and kept out of the columns', () => {
  const m = build();
  const expected = fixture.reminders.filter(r => !THREE.includes(r.category) && fixture.assets.some(a => a.id === r.asset_id)).length;
  assert.ok(expected >= 5);
  assert.equal(m.summary.otherCategoryRecords, expected);
  assert.deepEqual(m.categories, THREE);
  assert.ok(m.coverage.notes.some(n => n.includes('其他提醒')));
  assert.equal(m.coverage.complete, false);
  assert.equal(rowOf(m, 9).cells['保險'].state, 'none'); assert.equal(rowOf(m, 9).cells['驗車'].days, 25);
  assert.equal(m.review.some(x => x.assetId === 'ZZ-ASSET-0009'), false, 'a vehicle with other-category records is not "no record"');
  assert.deepEqual(Object.keys(rowOf(m, 9).cells), THREE);
});

test('date meaning: reminder date and certificate expiry are labelled separately; N/A only when the source says so', () => {
  const m = build();
  const p = rowOf(m, 10).cells['通行證'].records[0];
  assert.equal(p.dateKind, '提醒日期'); assert.equal(p.recordedDate, '2027-01-30');           // notification date shown, source date kept
  assert.equal(rowOf(m, 10).cells['保險'].records[0].dateKind, '提醒日期'); assert.equal(rowOf(m, 10).cells['保險'].records[0].manual, true);
  assert.equal(rowOf(m, 10).cells['保險'].records[0].source, '手動新增');
  assert.equal(rowOf(m, 1).cells['驗車'].dateKind, '定檢日'); assert.equal(rowOf(m, 1).cells['保險'].dateKind, '到期日');
  assert.equal(rowOf(m, 16).cells['通行證'].dateKind, '開始日');
  assert.equal(rowOf(m, 16).cells['保險'].state, 'na'); assert.equal(rowOf(m, 16).cells['保險'].label, '不適用');
  assert.equal(rowOf(m, 5).cells['驗車'].state, 'invalid', 'a blank/garbage date is never turned into "not applicable"');
  assert.equal(rowOf(m, 4).cells['保險'].state, 'undated');
  assert.ok(m.coverage.notes.some(n => n.includes('不判斷證件是否有效')));
  // missing recorded date but a display date -> "顯示日期"
  const x = build({today: '2026-12-21', assets: [{id: 'A', plate: 'ZZA-0002', kind: 'Truck'}], reminders: [{record_id: 'R', asset_id: 'A', category: '保險', effective_date: '2027-01-02', recorded_due_date: null, description: 'x'}]});
  assert.equal(x.rows[0].cells['保險'].dateKind, '顯示日期');
});

test('today comes from data.today (server), never from the browser clock', () => {
  const realNow = Date.now, RealDate = global.Date;
  global.Date.now = () => { throw new Error('clock used'); };
  try {
    const m = build({...fixture, today: '2026-12-31'});
    assert.equal(m.today, '2026-12-31');
    assert.equal(rowOf(m, 1).cells['驗車'].days, -11);
    assert.equal(rowOf(m, 1).cells['通行證'].days, 20);
    const none = build({...fixture, today: undefined});
    assert.equal(none.today, null);
    assert.equal(rowOf(none, 1).cells['驗車'].state, 'invalid');
    assert.ok(none.coverage.notes.some(n => n.includes('伺服器日期')));
    assert.equal(none.coverage.complete, false);
  } finally { global.Date.now = realNow; assert.equal(global.Date, RealDate); }
  assert.throws(() => M.build(fixture, {}), /calendar/);
});

test('summary counts agree with an independent recount of the fixture', () => {
  const m = build();
  const ids = new Set(fixture.assets.map(a => a.id)), seen = new Set(); let overdue = 0, undated = 0, invalid = 0, records = 0;
  fixture.reminders.forEach(r => {
    if (!r.asset_id || !ids.has(r.asset_id) || seen.has(r.record_id)) return;
    seen.add(r.record_id);
    if (!THREE.includes(r.category)) return;
    records++;
    const d = r.effective_date ?? r.recorded_due_date;
    if (d === null || d === undefined || String(d).trim() === '') { if (r.date_type !== '不適用') undated++; return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) !== d) { invalid++; return; }
    if (d < fixture.today) overdue++;
  });
  assert.equal(m.summary.records, records); assert.equal(m.summary.overdue, overdue);
  assert.equal(m.summary.undated, undated); assert.equal(m.summary.invalid, invalid);
  assert.equal(m.summary.vehicles, fixture.assets.length); assert.equal(m.summary.review, m.review.length);
  assert.equal(m.summary.noRecord, 1);
  assert.equal(m.summary.vehiclesInWindow, m.rows.filter(r => r.inWindow).length);
  assert.equal(m.rows.reduce((n, r) => n + r.reviewCount, 0), m.review.length);
});

test('default row order: earliest date first, then plate; rows without any date last; stable', () => {
  const m = build();
  for (let i = 1; i < m.rows.length; i++) {
    const a = m.rows[i - 1], b = m.rows[i];
    if (a.sortDate === null) assert.equal(b.sortDate, null);
    else if (b.sortDate !== null) assert.ok(a.sortDate < b.sortDate || (a.sortDate === b.sortDate && a.plate <= b.plate), `${a.plate} ${b.plate}`);
  }
  assert.equal(m.rows[0].sortDate, m.rows.reduce((min, r) => (r.sortDate && (!min || r.sortDate < min) ? r.sortDate : min), null));
  assert.deepEqual(build().rows.map(r => r.id), build({...fixture, assets: fixture.assets.slice().reverse()}).rows.map(r => r.id), 'input order does not change the default order');
  assert.equal(rowOf(m, 6).sortDate, null); assert.equal(m.rows[m.rows.length - 1].sortDate, null);
});

test('input is not mutated; model is JSON-serialisable', () => {
  const copy = JSON.stringify(fixture);
  const m = build(fixture, {window: 30, showLow: false});
  assert.equal(JSON.stringify(fixture), copy);
  assert.doesNotThrow(() => JSON.stringify(m));
  assert.deepEqual(build({}).rows, []);
  assert.deepEqual(build({assets: null, reminders: null}).summary.vehicles, 0);
});

test('module is pure: no network or write calls in matrix.js', () => {
  const src = fs.readFileSync(matrixFile, 'utf8');
  [/frappe\.call/, /\bfetch\(/, /XMLHttpRequest/, /https?:\/\//, /document\./, /Date\.now/, /new Date\(\)/].forEach(re => assert.ok(!re.test(src), String(re)));
});

test('RFC 5 performance: 1000 vehicles / 3000 reminders build in < 100 ms', () => {
  const big = path.join(os.tmpdir(), `fr_big_${process.pid}.json`);
  execFileSync(process.execPath, [path.join(__dirname, 'fixtures', 'make_synthetic_overview.cjs'), '--size', '1000', big], {stdio: 'pipe'});
  const data = JSON.parse(fs.readFileSync(big, 'utf8')); fs.unlinkSync(big);
  assert.equal(data.assets.length, 1000); assert.equal(data.reminders.length, 3000);
  const times = [];
  for (let i = 0; i < 7; i++) { const t = process.hrtime.bigint(); const m = build(data, {window: 30}); times.push(Number(process.hrtime.bigint() - t) / 1e6); assert.equal(m.rows.length, 1000); }
  const sorted = times.slice().sort((a, b) => a - b), median = sorted[3];
  console.log(`  perf: 1000 vehicles / 3000 reminders, build ms = [${times.map(t => t.toFixed(1)).join(', ')}], first ${times[0].toFixed(1)}, median ${median.toFixed(1)}`);
  assert.ok(times[0] < 100, `first (cold) build ${times[0]} ms`);
  assert.ok(median < 100, `median ${median} ms`);
});

test('PR #11 company-level items (asset_id ADMIN / admin:true) never appear in rows, counts, review or other-category totals', () => {
  const before = build();
  const data = JSON.parse(JSON.stringify(fixture));
  data.reminders.push({record_id: 'ZZ-ADMIN-1', asset_id: 'ADMIN', plate: '公司', category: '貨物險', admin: true, description: '貨物險', recorded_due_date: '2026-12-25', effective_date: '2026-12-25', days_remaining: 4, reminder_priority: '一般'},
    {record_id: 'ZZ-ADMIN-2', asset_id: 'ADMIN', plate: '公司', category: '保險', admin: true, description: '保險', recorded_due_date: null, effective_date: null, days_remaining: null, reminder_priority: '一般'});
  const after = build(data);
  assert.equal(after.rows.length, before.rows.length);
  assert.deepEqual(after.summary, before.summary);
  assert.equal(after.review.length, before.review.length);
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; console.log('ok   - ' + name); }
    catch (e) { failed++; console.log('FAIL - ' + name + '\n' + (e && e.stack || e)); }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
