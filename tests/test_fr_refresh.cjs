'use strict';
// node tests/test_fr_refresh.cjs - refresh.js with stub DOM objects (no jsdom, no network).
const assert = require('node:assert/strict');
const path = require('node:path');
const R = require(path.join(__dirname, '..', 'src/apps/fleet_bridge/fleet_bridge/public/js/fleet_review/refresh.js'));

// ---- tiny DOM stub: tag/#id/.class/[attr]/[attr="v"] selectors, comma lists, '*' ----------------
function parseSel(sel) {
  const m = /^([a-zA-Z*][\w-]*)?((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/.exec(sel.trim());
  assert.ok(m, 'unsupported selector ' + sel);
  const attrs = [...m[3].matchAll(/\[([\w-]+)(?:="((?:[^"\\]|\\.)*)")?\]/g)].map(x => [x[1], x[2] === undefined ? undefined : x[2].replace(/\\(["\\])/g, '$1').replace(/\\a /g, '\n')]);
  return {tag: m[1], classes: m[2].split('.').filter(Boolean), attrs};
}
class El {
  constructor(tag, attrs = {}, children = []) {
    this.tagName = tag.toUpperCase(); this.attrs = {...attrs}; this.children = []; this.parentElement = null;
    this.scrollTop = 0; this.scrollLeft = 0; this.ownerDocument = null; this.focusCalls = [];
    this.value = attrs.value || ''; this.defaultValue = attrs.value || ''; this.selectionStart = null; this.selectionEnd = null; this.selectionDirection = 'none';
    this.open = 'open' in attrs; this.checked = false;
    children.forEach(c => this.add(c));
  }
  add(c) { c.parentElement = this; this.children.push(c); return c; }
  get attributes() { return Object.entries(this.attrs).map(([name, value]) => ({name, value})); }
  getAttribute(n) { return n in this.attrs ? String(this.attrs[n]) : null; }
  hasAttribute(n) { return n in this.attrs; }
  contains(el) { for (let e = el; e; e = e.parentElement) if (e === this) return true; return false; }
  all() { return this.children.flatMap(c => [c, ...c.all()]); }
  matches(sel) {
    const p = parseSel(sel), cls = (this.attrs.class || '').split(/\s+/);
    if (p.tag && p.tag !== '*' && p.tag.toUpperCase() !== this.tagName) return false;
    if (!p.classes.every(c => cls.includes(c))) return false;
    return p.attrs.every(([n, v]) => (v === undefined ? n in this.attrs : String(this.attrs[n]) === v));
  }
  matchesPath(sel) {
    const parts = sel.trim().split(/\s+/), last = parts.pop();
    if (!this.matches(last)) return false;
    let anc = this.parentElement;
    for (let i = parts.length - 1; i >= 0; i--) { while (anc && !anc.matches(parts[i])) anc = anc.parentElement; if (!anc) return false; anc = anc.parentElement; }
    return true;
  }
  querySelectorAll(sel) { const parts = sel.split(','); return this.all().filter(e => parts.some(s => e.matchesPath(s))); }
  focus(opts) { this.focusCalls.push(opts); this.ownerDocument.activeElement = this; }
  setSelectionRange(s, e, d) { this.selectionStart = s; this.selectionEnd = e; this.selectionDirection = d || 'none'; }
}
function makeDoc(rootEl) {
  const body = new El('body'); body.add(rootEl);
  const win = {pageXOffset: 0, pageYOffset: 0, scrollTo(x, y) { this.pageXOffset = x; this.pageYOffset = y; this.calls = (this.calls || 0) + 1; }};
  const doc = {body, activeElement: body, defaultView: win, documentElement: new El('html'), listeners: {},
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, querySelectorAll(s) { return body.querySelectorAll(s); }};
  for (const e of [body, ...body.all()]) e.ownerDocument = doc;
  return {doc, win, body};
}
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
// the page rebuilds its DOM from scratch: build the "same" tree again
const page = () => {
  const list = new El('div', {class: 'fc-list'}, [new El('button', {'data-asset': 'A1', class: 'fc-asset'}), new El('button', {'data-asset': 'A2', class: 'fc-asset'})]);
  const search = new El('input', {type: 'search', 'aria-label': '搜尋車牌', value: ''});
  const note = new El('textarea', {'aria-label': '備註', 'data-note-box': 'x'});
  const det = new El('details', {class: 'fc-undated'});
  const wrap = new El('div', {class: 'fc-table-wrap'});
  const root = new El('div', {class: 'fc-content'}, [search, list, note, det, wrap]);
  return {root, list, search, note, det, wrap};
};
const rebuild = (root, fresh) => { const doc = root.ownerDocument; root.children.splice(0).forEach(c => { c.parentElement = null; }); if (doc && !doc.body.contains(doc.activeElement)) doc.activeElement = doc.body; /* a removed node drops focus to body, as browsers do */ fresh.root.children.forEach(c => root.add(c)); for (const e of root.all()) e.ownerDocument = root.ownerDocument; };

// ---- signature ----------------------------------------------------------------------------------
const base = () => ({today: '2026-01-10', as_of: '2026-01-10T08:00:00', assets: [{id: 'a1', plate: 'ZZA-0001', profile: {make: 'X', reminders: []}}],
  reminders: [{record_id: 'r1', asset_id: 'a1', category: '驗車', recorded_due_date: '2026-02-01', days_remaining: 22}], counts: {assets: 1}});
test('signature ignores as_of and key order, is stable', () => {
  const a = base(), b = base();
  b.as_of = '2026-01-10T08:05:00';
  const reordered = {counts: b.counts, reminders: [{days_remaining: 22, recorded_due_date: '2026-02-01', asset_id: 'a1', category: '驗車', record_id: 'r1'}], assets: b.assets, as_of: b.as_of, today: b.today};
  assert.equal(R.signature(a), R.signature(b));
  assert.equal(R.signature(a), R.signature(reordered));
  assert.equal(R.signature(a), R.signature(a));
});
test('signature detects a changed reminder date, a new record, array order, and today', () => {
  const a = base(), b = base(), c = base(), d = base();
  b.reminders[0].recorded_due_date = '2026-02-02';
  c.reminders.push({record_id: 'r2', asset_id: 'a1', category: '保險'});
  d.today = '2026-01-11';
  assert.notEqual(R.signature(a), R.signature(b));
  assert.notEqual(R.signature(a), R.signature(c));
  assert.notEqual(R.signature(a), R.signature(d));
  const e = base(); e.assets.push({id: 'a2', plate: 'ZZA-0002', profile: {reminders: []}});
  const f = base(); f.assets.unshift({id: 'a2', plate: 'ZZA-0002', profile: {reminders: []}});
  assert.notEqual(R.signature(e), R.signature(f), 'array order is meaningful');
});
test('signature: nested as_of is NOT ignored, undefined keys are, null/empty differ', () => {
  const a = base(), b = base(); b.assets[0].profile.as_of = 'x';
  assert.notEqual(R.signature(a), R.signature(b));
  const c = base(); c.extra = undefined;
  assert.equal(R.signature(a), R.signature(c));
  const d = base(), e = base(); d.x = null; e.x = '';
  assert.notEqual(R.signature(d), R.signature(e));
});

// ---- tracker ------------------------------------------------------------------------------------
test('tracker: stale text, role=status, escaped, recovery', () => {
  let t = new Date(2026, 0, 1, 9, 5, 3);
  const tr = R.tracker({now: () => t});
  assert.equal(tr.bannerHtml(String), '');
  assert.equal(tr.state().stale, false);
  tr.success();
  t = new Date(2026, 0, 1, 9, 6, 0);
  tr.failure(new Error('boom'));
  const html = tr.bannerHtml(s => s);
  assert.match(html, /role="status"/);
  assert.match(html, /資料可能已過時，最後成功更新 09:05:03，重新連線中/);
  assert.equal(tr.state().stale, true); assert.equal(tr.state().failures, 1);
  tr.failure('again'); assert.equal(tr.state().failures, 2);
  tr.success();
  assert.equal(tr.bannerHtml(String), ''); assert.equal(tr.state().stale, false);
  assert.equal(tr.state().lastSuccess.getSeconds(), 0);
});
test('tracker: failure before any success, escape function applied, numeric clock', () => {
  const tr = R.tracker({now: () => new Date(2026, 0, 1, 1, 2, 3).getTime()});
  tr.failure(new Error('x'));
  assert.match(tr.bannerHtml(s => s), /尚未成功讀取/);
  tr.success(); tr.failure('y');
  assert.match(tr.bannerHtml(s => `<${s}>`), /最後成功更新 <01:02:03>/);
});

// ---- capture / restore / rerender -----------------------------------------------------------------
test('rerender keeps focus, caret, draft text, scroll, details and window position', () => {
  const p = page(); const {doc, win} = makeDoc(p.root);
  p.search.value = 'zza'; p.search.selectionStart = 1; p.search.selectionEnd = 3; p.search.defaultValue = '';
  p.list.scrollTop = 240; p.wrap.scrollLeft = 55; p.det.open = true;
  p.note.value = '請先打電話給司機'; p.note.selectionStart = 2; p.note.selectionEnd = 2;
  win.pageYOffset = 780; doc.activeElement = p.search;
  let fresh;
  R.rerender(p.root, () => { fresh = page(); rebuild(p.root, fresh); win.pageYOffset = 0; });
  assert.equal(doc.activeElement, fresh.search, 'focus returns to the rebuilt search box');
  assert.deepEqual(fresh.search.focusCalls, [{preventScroll: true}]);
  assert.equal(fresh.search.selectionStart, 1); assert.equal(fresh.search.selectionEnd, 3);
  assert.equal(fresh.list.scrollTop, 240); assert.equal(fresh.wrap.scrollLeft, 55);
  assert.equal(fresh.det.open, true);
  assert.equal(fresh.note.value, '請先打電話給司機', 'unsaved draft survives');
  assert.equal(win.pageYOffset, 780);
});
test('restore never steals focus from another control (e.g. a dialog)', () => {
  const p = page(); const {doc} = makeDoc(p.root);
  doc.activeElement = p.search;
  const snap = R.capture(p.root);
  const fresh = page(); rebuild(p.root, fresh);
  const other = new El('input', {id: 'dlg'}); other.ownerDocument = doc; doc.activeElement = other;
  R.restore(p.root, snap);
  assert.equal(doc.activeElement, other); assert.equal(fresh.search.focusCalls.length, 0);
});
test('focus on an element that no longer exists is dropped without error; duplicate items resolve by ordinal', () => {
  const p = page(); const {doc} = makeDoc(p.root);
  doc.activeElement = p.list.children[1];
  const snap = R.capture(p.root);
  const fresh = page(); rebuild(p.root, fresh);
  R.restore(p.root, snap);
  assert.equal(doc.activeElement, fresh.list.children[1]);
  const p2 = page(); const d2 = makeDoc(p2.root);
  d2.doc.activeElement = p2.list.children[0];
  const snap2 = R.capture(p2.root);
  const f2 = page(); f2.list.children.pop(); f2.list.children[0].attrs['data-asset'] = 'GONE'; rebuild(p2.root, f2);
  R.restore(p2.root, snap2);
  assert.equal(d2.doc.activeElement, d2.body, 'nothing to focus: stays blank');
});
test('an untouched field is not treated as a draft; dirty one restored; checks only with data-fr-keep', () => {
  const p = page(); const {doc} = makeDoc(p.root);
  const keep = p.root.add(new El('input', {type: 'checkbox', 'data-fr-keep': '1', 'aria-label': 'k'})); keep.checked = true;
  const plain = p.root.add(new El('input', {type: 'checkbox', 'aria-label': 'p'})); plain.checked = true;
  for (const e of p.root.all()) e.ownerDocument = doc;
  const snap = R.capture(p.root);
  assert.equal(snap.drafts.length, 0); assert.equal(snap.checks.length, 1);
  const f = page(); f.root.add(new El('input', {type: 'checkbox', 'data-fr-keep': '1', 'aria-label': 'k'})); f.root.add(new El('input', {type: 'checkbox', 'aria-label': 'p'}));
  rebuild(p.root, f); R.restore(p.root, snap);
  assert.equal(f.root.children[5].checked, true); assert.equal(f.root.children[6].checked, false);
});
test('rerender restores even when the render function throws', () => {
  const p = page(); const {doc} = makeDoc(p.root);
  p.list.scrollTop = 99;
  assert.throws(() => R.rerender(p.root, () => { rebuild(p.root, page()); throw new Error('render failed'); }), /render failed/);
  assert.equal(p.root.children[1].scrollTop, 99);
});
test('attribute values with quotes/newlines still resolve', () => {
  const p = page(); const {doc} = makeDoc(p.root);
  const odd = p.root.add(new El('button', {'data-x': 'a"b\\c'})); odd.ownerDocument = doc;
  doc.activeElement = odd;
  const snap = R.capture(p.root);
  const f = page(); const odd2 = f.root.add(new El('button', {'data-x': 'a"b\\c'})); rebuild(p.root, f);
  R.restore(p.root, snap);
  assert.equal(doc.activeElement, odd2);
});

// ---- isEditing ----------------------------------------------------------------------------------------
test('isEditing: dirty text field in scope yes; empty/clean no; out of scope no; contenteditable yes', () => {
  const p = page(); const {doc} = makeDoc(p.root);
  const within = [p.root];
  assert.equal(R.isEditing(doc, {within}), false);
  doc.activeElement = p.note;
  assert.equal(R.isEditing(doc, {within}), false, 'focused but nothing typed');
  p.note.value = 'abc';
  assert.equal(R.isEditing(doc, {within}), true);
  assert.equal(R.isEditing(doc), true);
  assert.equal(R.isEditing(doc, {within: [new El('div')]}), false, 'a node the refresh does not rebuild is safe');
  const btn = new El('button'); btn.ownerDocument = doc; p.root.add(btn); doc.activeElement = btn;
  assert.equal(R.isEditing(doc, {within}), false);
  const ce = new El('div'); ce.isContentEditable = true; ce.ownerDocument = doc; p.root.add(ce); doc.activeElement = ce;
  assert.equal(R.isEditing(doc, {within}), true);
  assert.equal(R.isEditing(null), false);
});
test('isEditing: checkbox/radio focus is not text editing; dialog drafts only when asked', () => {
  const p = page(); const {doc} = makeDoc(p.root);
  const cb = p.root.add(new El('input', {type: 'checkbox'})); cb.ownerDocument = doc; cb.value = 'on'; doc.activeElement = cb;
  assert.equal(R.isEditing(doc, {within: [p.root]}), false);
  const modal = p.root.add(new El('div', {class: 'modal show'})); modal.ownerDocument = doc;
  const field = modal.add(new El('textarea')); field.ownerDocument = doc; field.value = 'draft';
  doc.activeElement = doc.body;
  assert.equal(R.isEditing(doc, {within: [p.root]}), false);
  assert.equal(R.isEditing(doc, {dialogs: true}), true);
});
test('isEditing: IME composition counts while it lasts', () => {
  const p = page(); const {doc} = makeDoc(p.root);
  R.watch(doc); R.watch(doc);
  assert.equal(doc.listeners.compositionstart.length, 1, 'watch is idempotent');
  doc.listeners.compositionstart[0]({target: p.note});
  assert.equal(R.isEditing(doc, {within: [p.root]}), true);
  assert.equal(R.isEditing(doc, {within: [new El('div')]}), false);
  doc.listeners.compositionend[0]({target: p.note});
  assert.equal(R.isEditing(doc, {within: [p.root]}), false);
});

// ---- finding 4: patch only the header regions (search box keeps focus / caret / IME composition) ----------------
class PEl extends El {   // adds what patchRegions needs on top of the stub
  constructor(tag, attrs, children, text) { super(tag, attrs, children); this.own = text || ''; this.writes = 0; }
  get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this.own = v; this.children.forEach(c => { c.parentElement = null; }); this.children = []; this.writes++; }
  isEqualNode(o) { return this.tagName === o.tagName && this.textContent === o.textContent && JSON.stringify(this.attrs) === JSON.stringify(o.attrs); }
  replaceWith(n) { const par = this.parentElement, i = par.children.indexOf(this); if (n.parentElement) n.parentElement.children.splice(n.parentElement.children.indexOf(n), 1); par.children[i] = n; n.parentElement = par; this.parentElement = null; }
}
const header = (cards, plates, notice) => {
  const root = new PEl('div', {class: 'fc-content'});
  const hero = root.add(new PEl('div', {class: 'fc-hero'}, [new PEl('div', {class: 'fc-date'}, [], '資料讀取時間 ' + cards)]));
  root.add(new PEl('div', {class: 'fc-cards'}, [new PEl('button', {'data-card': 'assets'}, [], String(cards))]));
  const noticeEl = root.add(new PEl('div', {class: 'fc-notice'}, [], notice));
  const input = new PEl('input', {type: 'search', 'aria-label': '搜尋'});
  const sel = new PEl('select', {'data-filter': 'kind'}, [new PEl('option', {value: ''}, [], '所有分類'), new PEl('option', {value: 'Truck'}, [], '貨車（' + plates + '）')]);
  const toolbar = root.add(new PEl('div', {class: 'fc-toolbar'}, [input, sel]));
  const results = root.add(new PEl('div', {class: 'fc-results'}, [new PEl('div', {class: 'fc-list'})]));
  return {root, hero, noticeEl, input, sel, toolbar, results};
};
test('patchRegions: swaps hero/cards/notice and option labels, never touches the search input, toolbar or results', () => {
  const live = header(5, 9, '舊'), fresh = header(6, 10, '新');
  const {doc} = makeDoc(live.root); live.input.ownerDocument = doc; doc.activeElement = live.input;
  live.input.value = '中文'; live.input.setSelectionRange(1, 2);
  const freshCards = fresh.root.children[1], oldCards = live.root.querySelectorAll('.fc-cards')[0], resultsKids = live.results.children.slice();
  const out = R.patchRegions(live.root, fresh.root, ['.fc-hero', '.fc-cards', '.fc-notice'], {optionSelect: 'select[data-filter="kind"]', keep: doc.activeElement});
  assert.deepEqual(out.changed, ['.fc-hero', '.fc-cards', '.fc-notice', 'select[data-filter="kind"] option']);
  assert.equal(live.root.querySelectorAll('.fc-cards')[0], freshCards, 'fresh cards node moved in');
  assert.notEqual(live.root.querySelectorAll('.fc-cards')[0], oldCards);
  assert.match(live.root.querySelectorAll('.fc-cards')[0].textContent, /6/);
  assert.match(live.root.querySelectorAll('.fc-notice')[0].textContent, /新/);
  assert.equal(live.sel.children[1].textContent, '貨車（10）'); assert.equal(live.sel.children[1].attrs.value, 'Truck');
  assert.equal(live.sel.children[0].writes, 0, 'an unchanged option is not rewritten');
  // untouched: same nodes, same state, no focus churn
  assert.equal(live.toolbar.parentElement, live.root); assert.equal(live.input.parentElement, live.toolbar); assert.equal(live.sel.parentElement, live.toolbar);
  assert.equal(live.results.children.length, resultsKids.length); assert.ok(live.results.children.every((c, i) => c === resultsKids[i]));
  assert.equal(doc.activeElement, live.input); assert.equal(live.input.focusCalls.length, 0);
  assert.equal(live.input.value, '中文'); assert.equal(live.input.selectionStart, 1); assert.equal(live.input.selectionEnd, 2);
});
test('patchRegions: identical regions are left alone; a region that holds the focused element is skipped; missing nodes are ignored', () => {
  const live = header(5, 9, '同'), fresh = header(5, 9, '同');
  const before = live.root.children.slice();
  let out = R.patchRegions(live.root, fresh.root, ['.fc-hero', '.fc-cards', '.fc-notice', '.fc-nope'], {optionSelect: 'select[data-filter="kind"]'});
  assert.deepEqual(out.changed, []); assert.ok(live.root.children.every((c, i) => c === before[i]));
  const f2 = header(7, 9, '同');
  out = R.patchRegions(live.root, f2.root, ['.fc-cards'], {keep: live.root.querySelectorAll('.fc-cards button')[0]});
  assert.deepEqual(out.changed, []); assert.deepEqual(out.skipped, ['.fc-cards']);
  assert.equal(R.patchRegions(null, f2.root, ['.fc-cards']).changed.length, 0);
});
test('isComposing follows compositionstart / compositionend (the patch never writes to the input while composing)', () => {
  const live = header(5, 9, '舊'), fresh = header(6, 10, '新'); const {doc} = makeDoc(live.root);
  R.watch(doc); doc.listeners.compositionstart[0]({target: live.input});
  assert.equal(R.isComposing(), true);
  const writes = []; Object.defineProperty(live.input, 'value', {get: () => 'ㄅ', set: v => writes.push(v), configurable: true});
  R.patchRegions(live.root, fresh.root, ['.fc-hero', '.fc-cards', '.fc-notice'], {optionSelect: 'select[data-filter="kind"]', keep: live.input});
  assert.deepEqual(writes, [], 'input.value never assigned'); assert.equal(live.input.focusCalls.length, 0);
  doc.listeners.compositionend[0]({target: live.input});
  assert.equal(R.isComposing(), false);
});

test('pendingHtml is a keyboard-reachable button with the agreed label', () => {
  const h = R.pendingHtml();
  assert.match(h, /<button type="button"/); assert.match(h, /有新資料，按此更新/); assert.match(h, /data-fr-apply-update/);
});
test('module shape', () => { assert.equal(R.name, 'refresh'); for (const k of ['capture', 'restore', 'signature', 'isEditing', 'isComposing', 'patchRegions', 'tracker', 'rerender']) assert.equal(typeof R[k], 'function'); });

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('PASS ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && e.stack || e)); }
}
console.log(`${tests.length - failed} of ${tests.length} tests passed`);
process.exit(failed ? 1 : 0);
