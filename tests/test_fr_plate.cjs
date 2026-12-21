'use strict';
// Offline checks for fleet_review/plate.js (de-identified plates only). Run: node tests/test_fr_plate.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const P = require(path.join(__dirname, '..', 'src', 'apps', 'fleet_bridge', 'fleet_bridge', 'public', 'js', 'fleet_review', 'plate.js'));
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };
const mk = (id, plate, make = '', model = '', tags = []) => ({ id, plate, kind: 'Truck', profile: { make, model, legacy_tags: tags } });
const A = [mk('a1', 'ZZA-1234', 'Hino', '700'), mk('a2', 'ZZB-1234', 'Isuzu', 'FVR'), mk('a3', 'ZZC-5678', 'Hino', '500', ['bridge']),
  mk('a4', '12-ZZ', 'Volvo'), mk('a5', 'ZZ9999'), mk('a6', 'ZZA-12345')];
const ids = r => r.assets.map(a => a.id);

test('normalize: width, case, dashes, spaces', () => {
  assert.equal(P.normalize('ｋｌａ－１２３４'), 'KLA1234');
  for (const d of ['-', '\u2010', '\u2011', '\u2012', '\u2013', '\u2014', '\u2015', '\u2212', '\uFF0D', '\uFE58', '\uFE63']) assert.equal(P.normalize('zza' + d + '1234'), 'ZZA1234', JSON.stringify(d));
  assert.equal(P.normalize(' zza 1234\u3000'), 'ZZA1234');
  assert.equal(P.normalize('ZZ·A.12_34'), 'ZZA1234');
  assert.equal(P.normalize(null), ''); assert.equal(P.normalize(undefined), '');
});
test('acceptance: width/case/hyphen variants hit the same asset', () => {
  for (const q of ['ZZA-1234', 'zza-1234', 'ＺＺＡ－１２３４', 'ZZA1234', 'zza1234', 'ｚｚａ１２３４', 'ZZA–1234', 'ZZA 1234', 'Z-Z-A-1-2-3-4']) {
    const r = P.search(A, q);
    assert.equal(ids(r)[0], 'a1', q); assert.equal(r.matchKind.a1, 'exact', q);
  }
});
test('hyphen may sit anywhere (12-ZZ, ZZ9999)', () => {
  assert.deepEqual(ids(P.search(A, '12zz')), ['a4']);
  assert.equal(ids(P.search(A, 'ZZ-9999'))[0], 'a5');
  assert.equal(ids(P.search(A, '１２－ＺＺ'))[0], 'a4');
});
test('suffix lists every vehicle, never merges', () => {
  const r = P.search(A, '1234');
  assert.deepEqual(ids(r).slice(0, 2), ['a1', 'a2']);   // suffix before contains
  assert.equal(r.matchKind.a1, 'suffix'); assert.equal(r.matchKind.a2, 'suffix');
  assert.equal(r.matchKind.a6, 'contains');
  assert.equal(r.assets.length, 3);
  assert.equal(new Set(ids(r)).size, 3);
});
test('rank: exact > prefix > suffix > contains > text', () => {
  const L = [mk('c', 'XX1ZZ1YY'), mk('s', 'QQ1ZZ1'), mk('p', 'ZZ1AB'), mk('e', 'ZZ1'), mk('t', 'ZZ9', 'ZZ1 maker')];
  const r = P.search(L, 'zz1');
  assert.deepEqual(ids(r), ['e', 'p', 's', 'c', 't']);
  assert.deepEqual(['e', 'p', 's', 'c', 't'].map(i => r.matchKind[i]), ['exact', 'prefix', 'suffix', 'contains', 'text']);
});
test('multi-plate: separators, union in token order, unmatched reported', () => {
  for (const q of ['ZZC-5678,ZZA-1234', 'ZZC-5678，ZZA-1234', 'ZZC-5678、ZZA-1234', 'ZZC-5678;ZZA-1234', 'ZZC-5678；ZZA-1234', 'ZZC-5678\nZZA-1234', 'ZZC-5678 ZZA-1234', 'ＺＺＣ５６７８　ｚｚａ１２３４']) {
    const r = P.search(A, q);
    assert.deepEqual(ids(r)[0], 'a3', q); assert.ok(ids(r).includes('a1'), q);
    assert.equal(r.tokens.length, 2); assert.deepEqual(r.unmatched, []);
  }
  const r = P.search(A, 'ZZA-1234, QQQ-0000，ZZB-1234');
  assert.deepEqual(ids(r), ['a1', 'a6', 'a2']);                       // token order; a6 is a prefix hit of token 1
  assert.deepEqual(r.unmatched, ['QQQ-0000']);
  assert.deepEqual(r.tokens.map(t => t.kind), ['exact', null, 'exact']);
  assert.deepEqual(r.tokens[1].ids, []);
});
test('space inside one plate vs two plates', () => {
  assert.equal(ids(P.search(A, 'ZZA 1234'))[0], 'a1');
  assert.equal(P.search(A, 'ZZA 1234').tokens.length, 1);
  const r = P.search(A, 'ZZA-1234 ZZB-1234');
  assert.equal(r.tokens.length, 2); assert.deepEqual(ids(r), ['a1', 'a6', 'a2']);
  assert.equal(P.search(A, 'ZZA 1234, ZZC 5678').tokens.length, 2);
});
test('legacy make/model/tag text search preserved', () => {
  assert.deepEqual(ids(P.search(A, 'hino')), ['a1', 'a3']);
  assert.deepEqual(ids(P.search(A, 'HINO')), ['a1', 'a3']);
  assert.deepEqual(ids(P.search(A, 'bridge')), ['a3']);
  assert.deepEqual(ids(P.search(A, 'hino 700')), ['a1', 'a3']);       // token union keeps the legacy hit
  assert.equal(P.search(A, 'hino 700').matchKind.a1, 'text');
  assert.deepEqual(ids(P.search(A, 'fvr')), ['a2']);
  assert.deepEqual(P.filterAssets(A, 'isuzu').map(a => a.id), ['a2']);
  assert.deepEqual(ids(P.search([mk('x', 'ZZ-1'), mk('y', 'ZZ1')], '-')), ['x']);   // separator-only query falls back to legacy
});
test('empty / whitespace query returns everything unchanged; unmatched query is empty', () => {
  for (const q of ['', '  ', null, undefined, '\n']) { const r = P.search(A, q); assert.deepEqual(ids(r), A.map(a => a.id)); assert.deepEqual(r.unmatched, []); assert.equal(P.hintHtml(r, String), ''); }
  assert.deepEqual(ids(P.search(A, 'nomatch')), []);
  assert.deepEqual(P.search(A, 'nomatch').unmatched, ['nomatch']);
});
test('robust to missing profile fields and null plate', () => {
  const L = [{ id: 'm', plate: null }, { id: 'n', plate: 'ZZ-1', profile: {} }];
  assert.deepEqual(ids(P.search(L, 'zz1')), ['n']);
});
test('cache refreshes when an asset field changes', () => {
  const a = mk('k', 'ZZ-1'); assert.equal(ids(P.search([a], 'zz2')).length, 0);
  a.plate = 'ZZ-2'; assert.equal(ids(P.search([a], 'zz2')).length, 1);
});
test('hintHtml escapes and summarises', () => {
  const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const h = P.hintHtml(P.search(A, 'ZZA-1234,<b>x</b>'), esc);
  assert.match(h, /^<div class="fc-muted">2 筆符合；未找到：&lt;b&gt;x&lt;\/b&gt;<\/div>$/);
  assert.ok(!h.includes('<b>'));
});
test('performance: 2000 assets x 10 tokens < 50ms (warm cache)', () => {
  const big = []; for (let i = 0; i < 2000; i++) big.push(mk('p' + i, `ZZ-${String(i).padStart(4, '0')}`, 'Hino', 'M' + i));
  const q = Array.from({ length: 10 }, (_, i) => (i % 2 ? String(i * 150).padStart(4, '0') : `zz-${String(i * 190).padStart(4, '0')}`)).join(' ');
  P.search(big, q);                       // build cache once (refresh keeps asset objects between keystrokes)
  const t0 = process.hrtime.bigint(); const r = P.search(big, q); const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log('   10 tokens x 2000 assets:', ms.toFixed(2), 'ms, hits', r.assets.length);
  assert.ok(r.assets.length >= 10, 'benchmark must actually hit'); assert.ok(ms < 50, 'took ' + ms);
  const t1 = process.hrtime.bigint(); P.search(big.map(a => ({ ...a })), q); const cold = Number(process.hrtime.bigint() - t1) / 1e6;
  console.log('   cold cache:', cold.toFixed(2), 'ms'); assert.ok(cold < 50, 'cold ' + cold);
});
console.log(`\n${passed} tests passed`);
