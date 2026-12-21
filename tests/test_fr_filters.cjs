'use strict';
// Offline checks for fleet_review/filters.js (store, sanitize, rendering, event dispatch, mount with a fake slot).
// Run: node tests/test_fr_filters.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const F = require(path.join(__dirname, '..', 'src', 'apps', 'fleet_bridge', 'fleet_bridge', 'public', 'js', 'fleet_review', 'filters.js'));
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mem = (init = {}) => { const m = { ...init }; return { m, getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } }; };
const S1 = { view: 'reminders', query: 'ZZA-0001', kind: 'Truck', period: '30', category: '驗車', onlyHigh: true, showLow: false };

test('sanitize: whitelist, enums, types, oversize', () => {
  assert.deepEqual(F.sanitize(S1), S1);
  assert.deepEqual(F.sanitize({ ...S1, id: 'x', notes: 'secret', plate: 'ZZA-0001', assets: [1] }), S1);   // foreign keys dropped
  assert.equal(F.sanitize(null), null); assert.equal(F.sanitize('x'), null); assert.equal(F.sanitize([1]), null); assert.equal(F.sanitize({}), null);
  assert.equal(F.sanitize({ view: 'admin' }), null);
  assert.deepEqual(F.sanitize({ view: 'nope', period: '30' }), { period: '30' });
  assert.deepEqual(F.sanitize({ period: 7 }), { period: '7' });
  assert.equal(F.sanitize({ period: '8' }), null); assert.equal(F.sanitize({ category: '<b>' }), null); assert.equal(F.sanitize({ kind: 'Boat' }), null);
  assert.equal(F.sanitize({ onlyHigh: 'true' }), null); assert.equal(F.sanitize({ showLow: 1 }), null);
  assert.equal(F.sanitize({ query: 'x'.repeat(201) }), null);
  assert.deepEqual(F.sanitize({ query: 'x'.repeat(200) }), { query: 'x'.repeat(200) });
  assert.equal(F.sanitize({ query: { a: 1 } }), null);
  assert.deepEqual(F.FILTER_KEYS, ['view', 'query', 'kind', 'period', 'category', 'onlyHigh', 'showLow']);
});
test('store: save / list / get / rename / remove round trip', () => {
  const st = mem(), s = F.createStore({ storage: st, userKey: 'u1@example.test' });
  assert.deepEqual(s.list(), []);
  const r = s.save('  本週驗車  ', S1); assert.ok(r.ok && r.persisted);
  assert.equal(r.entry.name, '本週驗車'); assert.deepEqual(r.entry.state, S1);
  assert.equal(s.list().length, 1); assert.equal(s.get(r.entry.id).name, '本週驗車');
  assert.ok(s.rename(r.entry.id, '驗車').ok); assert.equal(s.get(r.entry.id).name, '驗車');
  assert.ok(s.remove(r.entry.id).ok); assert.deepEqual(s.list(), []);
  assert.equal(s.remove('nope').ok, false); assert.equal(s.rename('nope', 'a').reason, 'missing');
  assert.equal(s.key, 'fleet-center-filters-v1:u1@example.test');
});
test('store persists conditions only (no vehicle / reminder content)', () => {
  const st = mem(), s = F.createStore({ storage: st, userKey: 'u' });
  s.save('x', { ...S1, assets: [{ id: 'a1', plate: 'ZZA-0001' }], reminders: [{ notes: 'SECRET-NOTE' }], notes: 'SECRET-NOTE', id: 'a1', profile: { make: 'X' } });
  const raw = st.m['fleet-center-filters-v1:u'];
  assert.ok(!raw.includes('SECRET-NOTE')); assert.ok(!raw.includes('profile')); assert.ok(!raw.includes('"assets"'));
  const parsed = JSON.parse(raw); assert.deepEqual(Object.keys(parsed[0]).sort(), ['id', 'name', 'state']);
  assert.ok(Object.keys(parsed[0].state).every(k => F.FILTER_KEYS.includes(k)));
});
test('save fills defaults so applying restores the whole condition set', () => {
  const s = F.createStore({ storage: mem(), userKey: 'u' });
  const e = s.save('只看高優先', { onlyHigh: true }).entry;
  assert.deepEqual(e.state, { view: 'assets', query: '', kind: '', period: 'all', category: '', onlyHigh: true, showLow: false });
});
test('per-user isolation', () => {
  const st = mem(), a = F.createStore({ storage: st, userKey: 'a' }), b = F.createStore({ storage: st, userKey: 'b' });
  a.save('A-only', S1);
  assert.equal(a.list().length, 1); assert.equal(b.list().length, 0);
  b.save('B-only', S1); assert.equal(a.list()[0].name, 'A-only'); assert.equal(b.list()[0].name, 'B-only');
  assert.notEqual(a.key, b.key);
});
test('max 20 entries; further save refused', () => {
  const s = F.createStore({ storage: mem(), userKey: 'u' });
  for (let i = 0; i < 20; i++) assert.ok(s.save('n' + i, { ...S1, query: 'q' + i }).ok);
  const r = s.save('n20', S1); assert.equal(r.ok, false); assert.equal(r.reason, 'max'); assert.equal(s.list().length, 20);
  const big = []; for (let i = 0; i < 30; i++) big.push({ id: 'i' + i, name: 'n' + i, state: S1 });
  const s2 = F.createStore({ storage: mem({ 'fleet-center-filters-v1:u': JSON.stringify(big) }), userKey: 'u' });
  assert.equal(s2.list().length, 20);   // oversized stored list is truncated on read
});
test('name rules: empty, duplicate, 30 chars, control chars', () => {
  const s = F.createStore({ storage: mem(), userKey: 'u' });
  assert.equal(s.save('   ', S1).reason, 'name'); assert.equal(s.save(123, S1).reason, 'name');
  assert.equal(s.save('x', null).reason, 'state'); assert.equal(s.save('x', { view: 'bad' }).reason, 'state');
  const long = s.save('甲'.repeat(50), S1).entry; assert.equal(long.name.length, 30);
  assert.equal(s.save('Ab', S1).ok, true); assert.equal(s.save('aB', S1).reason, 'dup');
  const id = s.save('Cd', S1).entry.id; assert.equal(s.rename(id, 'ab').reason, 'dup'); assert.ok(s.rename(id, 'Cd').ok);
  assert.equal(s.save('a\u0000b\nc', S1).entry.name, 'a b c');
});
test('corrupt / foreign storage reads as []', () => {
  const k = 'fleet-center-filters-v1:u';
  for (const bad of ['{not json', 'null', '123', '"str"', '{"a":1}', '[1,2,3]', '[null]', '[{"id":"a","name":"n"}]', '[{"id":"a","name":"n","state":{"view":"zz"}}]', '[{"id":"<x>","name":"n","state":{"view":"assets"}}]', '']) {
    const s = F.createStore({ storage: mem({ [k]: bad }), userKey: 'u' }); assert.deepEqual(s.list(), [], bad);
  }
  // valid entries survive next to junk; duplicate ids dropped; extra keys stripped
  const s = F.createStore({ storage: mem({ [k]: JSON.stringify([{ id: 'a', name: 'ok', state: { view: 'assets', evil: '<script>' }, extra: 1 }, { id: 'a', name: 'dup', state: { view: 'assets' } }, 7]) }), userKey: 'u' });
  const l = s.list(); assert.equal(l.length, 1); assert.deepEqual(Object.keys(l[0]).sort(), ['id', 'name', 'state']); assert.ok(!('evil' in l[0].state));
  assert.ok(s.save('new', S1).ok);   // can still write after a bad read
});
test('storage that throws is tolerated (memory fallback)', () => {
  const boom = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); } };
  const s = F.createStore({ storage: boom, userKey: 'u' });
  assert.deepEqual(s.list(), []);
  const r = s.save('x', S1); assert.ok(r.ok); assert.equal(r.persisted, false);
  assert.equal(s.list().length, 1);                      // still usable for this session
  assert.ok(s.rename(r.entry.id, 'y').ok); assert.equal(s.get(r.entry.id).name, 'y');
  const none = F.createStore({ storage: undefined, userKey: 'u' }); assert.ok(none.save('x', S1).ok); assert.equal(none.list().length, 1);
});
test('renderHtml escapes names and ids; aria-pressed; no raw HTML', () => {
  const evil = '<img src=x onerror=alert(1)>"\'&';
  const html = F.renderHtml([{ id: 'a1', name: evil, state: S1 }], { activeId: 'a1', status: '<b>s</b>' }, esc);
  assert.ok(!html.includes('<img')); assert.ok(!html.includes('<b>s</b>'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;'));
  assert.ok(html.includes('aria-pressed="true"')); assert.ok(html.includes('role="status"')); assert.ok(html.includes('aria-live="polite"'));
  assert.ok(F.renderHtml([{ id: 'a1', name: 'n', state: S1 }], {}, esc).includes('aria-pressed="false"'));
  assert.ok(!html.includes('window.prompt'));
  const hostile = F.renderHtml([{ id: 'a"1', name: 'n', state: S1 }], {}, esc); assert.ok(!hostile.includes('a"1'));
  const edit = F.renderHtml([], { adding: true, draft: '"><x>' }, esc); assert.ok(edit.includes('data-fr-input') && !edit.includes('"><x>') && edit.includes('maxlength="30"'));
});
test('renderHtml with a stored hostile name round-trips through the store escaped', () => {
  const k = 'fleet-center-filters-v1:u';
  const s = F.createStore({ storage: mem({ [k]: JSON.stringify([{ id: 'a', name: '<script>alert(1)</script>', state: { view: 'assets' } }]) }), userKey: 'u' });
  const html = F.renderHtml(s.list(), {}, esc); assert.ok(!html.includes('<script>')); assert.ok(html.includes('&lt;script&gt;'));
});
test('dispatch: add -> save -> apply -> rename -> delete (two-step confirm)', () => {
  const store = F.createStore({ storage: mem(), userKey: 'u' }); const applied = []; let cur = { ...S1 };
  const ctx = { getState: () => cur, setState: p => { applied.push(p); Object.assign(cur, p); } };
  const ui = { adding: null, renaming: null, deleting: null, draft: null, status: '', focus: false }, env = { store, ctx, ui };
  assert.ok(F.dispatch('add', {}, env)); assert.equal(ui.adding, true); assert.equal(ui.focus, true);
  assert.ok(F.dispatch('commit-add', { value: '  ' }, env)); assert.equal(ui.adding, true); assert.match(ui.status, /名稱/); assert.equal(store.list().length, 0);
  assert.ok(F.dispatch('commit-add', { value: '常用甲' }, env)); assert.equal(ui.adding, null); assert.equal(store.list().length, 1); assert.match(ui.status, /已儲存/);
  const id = store.list()[0].id;
  cur = { view: 'assets', query: '', kind: '', period: 'all', category: '', onlyHigh: false, showLow: false };
  F.dispatch('apply', { id }, env); assert.deepEqual(applied.at(-1), S1); assert.match(ui.status, /已套用/);
  F.dispatch('rename', { id }, env); assert.equal(ui.renaming, id); assert.equal(ui.draft, '常用甲');
  F.dispatch('commit-rename', { id, value: '常用乙' }, env); assert.equal(store.get(id).name, '常用乙'); assert.equal(ui.renaming, null);
  F.dispatch('ask-delete', { id }, env); assert.equal(store.list().length, 1); assert.equal(ui.deleting, id);   // nothing deleted yet
  F.dispatch('cancel', {}, env); assert.equal(store.list().length, 1); assert.equal(ui.deleting, null);
  F.dispatch('ask-delete', { id }, env); F.dispatch('confirm-delete', { id }, env); assert.equal(store.list().length, 0);
  assert.ok(F.dispatch('apply', { id: 'ghost' }, env)); assert.match(ui.status, /找不到/);
  assert.equal(F.dispatch('bogus', {}, env), false);
  assert.ok(applied.every(a => Object.keys(a).every(k => F.FILTER_KEYS.includes(k))));
});
test('dispatch: max reached shows message; apply only passes whitelisted keys', () => {
  const store = F.createStore({ storage: mem(), userKey: 'u' }); for (let i = 0; i < 20; i++) store.save('n' + i, { ...S1, query: 'q' + i });
  const ui = { status: '' }, got = [], ctx = { getState: () => S1, setState: p => got.push(p) };
  F.dispatch('commit-add', { value: 'extra' }, { store, ctx, ui }); assert.match(ui.status, /最多 20/);
  F.dispatch('apply', { id: store.list()[3].id }, { store, ctx, ui }); assert.deepEqual(Object.keys(got[0]).sort(), [...F.FILTER_KEYS].sort());
});
test('mount / destroy with a fake slot: delegated events, idempotent, aria-pressed highlight', () => {
  const st = mem(), listeners = {}; let focused = 0;
  const slot = {
    innerHTML: '', contains: () => true,
    addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f); }, removeEventListener(t, f) { listeners[t] = (listeners[t] || []).filter(x => x !== f); },
    querySelector: sel => (sel === '[data-fr-input]' && /data-fr-input/.test(slot.innerHTML) ? { value: slot._val || '', focus() { focused++; } } : null),
  };
  const btn = (act, id) => ({ target: { closest: () => ({ dataset: { frAct: act, frId: id } }) } });
  let cur = { ...S1 }; const ctx = { storage: st, userKey: 'u', esc, getState: () => cur, setState: p => { cur = { ...cur, ...p }; } };
  F.mount(slot, ctx); F.mount(slot, ctx);
  assert.equal(listeners.click.length, 1);                      // idempotent: one listener set
  assert.ok(slot.innerHTML.includes('＋存目前篩選'));
  listeners.click[0](btn('add')); assert.ok(slot.innerHTML.includes('data-fr-input')); assert.equal(focused, 1);
  slot._val = '本週'; listeners.click[0](btn('commit-add'));
  assert.ok(slot.innerHTML.includes('本週')); assert.ok(slot.innerHTML.includes('aria-pressed="true"'));   // current state equals saved -> highlighted
  cur = { ...cur, query: 'other' }; F.mount(slot, ctx); assert.ok(slot.innerHTML.includes('aria-pressed="false"'));
  assert.equal(JSON.parse(st.m['fleet-center-filters-v1:u']).length, 1);
  // Enter key commits, Escape cancels
  listeners.click[0](btn('add'));
  const input = { value: '第二組', hasAttribute: a => a === 'data-fr-input' };
  listeners.keydown[0]({ target: input, key: 'Enter', preventDefault() {} });
  assert.equal(JSON.parse(st.m['fleet-center-filters-v1:u']).length, 2);
  listeners.click[0](btn('add')); listeners.keydown[0]({ target: input, key: 'Escape', preventDefault() {} }); assert.ok(!slot.innerHTML.includes('data-fr-input'));
  // clicks outside the bar (no data-fr-act) are ignored
  listeners.click[0]({ target: { closest: () => null } });
  F.destroy(slot); assert.equal(listeners.click.length, 0); assert.equal(slot.innerHTML, '');
  F.destroy(slot); F.mount(null, ctx); F.destroy(null);          // no throw
});
test('mount tolerates throwing storage and missing getState', () => {
  const slot = { innerHTML: '', contains: () => true, addEventListener() {}, removeEventListener() {}, querySelector: () => null };
  F.mount(slot, { storage: { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } }, userKey: 'z', esc, getState() { throw new Error('x'); }, setState() {} });
  assert.ok(slot.innerHTML.includes('常用篩選'));
});
console.log(`\n${passed} tests passed`);
