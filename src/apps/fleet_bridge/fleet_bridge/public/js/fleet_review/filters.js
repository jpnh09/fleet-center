// Favourite filter presets (fleet-review phase 1). Stores filter CONDITIONS only, never vehicle/reminder content.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { const f = (root.frappe = root.frappe || {}); f.fleet_review = f.fleet_review || {}; f.fleet_review[api.name] = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const FILTER_KEYS = ['view', 'query', 'kind', 'period', 'category', 'onlyHigh', 'showLow'];
  const ENUMS = {
    view: ['assets', 'reminders', 'calendar', 'inventory'],
    kind: ['', 'Truck', 'Trailer', 'Passenger', 'Insurance Folder', 'Needs Review'],
    period: ['all', '7', '30', '60', '90', 'past'],
    category: ['', '保險', '通行證', '驗車', '其他提醒'],
  };
  const DEFAULTS = { view: 'assets', query: '', kind: '', period: 'all', category: '', onlyHigh: false, showLow: false };
  const MAX_STR = 200, MAX_NAME = 30, MAX_ITEMS = 20, PREFIX = 'fleet-center-filters-v1:';
  const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

  function sanitize(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const out = {};
    for (const k of FILTER_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
      const v = obj[k];
      if (k === 'onlyHigh' || k === 'showLow') { if (typeof v === 'boolean') out[k] = v; }
      else if (k === 'query') { if (typeof v === 'string' && v.length <= MAX_STR) out[k] = v; }
      else {
        const s = typeof v === 'number' ? String(v) : v;   // period may arrive as number 7/30/...
        if (typeof s === 'string' && ENUMS[k].includes(s)) out[k] = s;
      }
    }
    return Object.keys(out).length ? out : null;
  }
  const full = state => Object.assign({}, DEFAULTS, sanitize(state) || {});
  const sameState = (a, b) => FILTER_KEYS.every(k => (full(a)[k] === full(b)[k]) || (k === 'query' && full(a).query.trim() === full(b).query.trim()));
  const cleanName = n => (typeof n === 'string' ? n.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_NAME) : '');

  function cleanList(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [], ids = new Set();
    for (const e of raw) {
      if (out.length >= MAX_ITEMS) break;
      if (!e || typeof e !== 'object') continue;
      const name = cleanName(e.name), state = sanitize(e.state);
      if (!name || !state || typeof e.id !== 'string' || !ID_RE.test(e.id) || ids.has(e.id)) continue;
      ids.add(e.id);
      out.push({ id: e.id, name, state: full(state) });
    }
    return out;
  }

  function createStore(opts) {
    const o = opts || {};
    const key = PREFIX + String(o.userKey || 'guest');
    const idGen = o.idGen || (() => 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
    let mem = null;   // in-memory copy, used when storage is missing or writes fail
    const read = () => {
      if (mem) return mem;
      try { const s = o.storage && o.storage.getItem(key); return s ? cleanList(JSON.parse(s)) : []; }
      catch (e) { return []; }
    };
    const write = list => {
      try { if (!o.storage) throw new Error('no storage'); o.storage.setItem(key, JSON.stringify(list)); mem = null; return true; }
      catch (e) { mem = list; return false; }
    };
    const store = {
      key, storage: o.storage,
      list: () => read().map(x => Object.assign({}, x, { state: Object.assign({}, x.state) })),
      get: id => store.list().find(x => x.id === id) || null,
      save(name, state) {
        const n = cleanName(name), s = sanitize(state), list = read().slice();
        if (!n) return { ok: false, reason: 'name' };
        if (!s) return { ok: false, reason: 'state' };
        if (list.length >= MAX_ITEMS) return { ok: false, reason: 'max' };
        if (list.some(x => x.name.toLocaleLowerCase() === n.toLocaleLowerCase())) return { ok: false, reason: 'dup' };
        let id = idGen(), i = 0;
        while (list.some(x => x.id === id) || !ID_RE.test(id)) id = 'f' + Date.now().toString(36) + (++i);
        const item = { id, name: n, state: full(s) };
        list.push(item);
        return { ok: true, entry: item, persisted: write(list) };
      },
      rename(id, name) {
        const n = cleanName(name), list = read().slice(), it = list.find(x => x.id === id);
        if (!it) return { ok: false, reason: 'missing' };
        if (!n) return { ok: false, reason: 'name' };
        if (list.some(x => x.id !== id && x.name.toLocaleLowerCase() === n.toLocaleLowerCase())) return { ok: false, reason: 'dup' };
        const next = list.map(x => x.id === id ? Object.assign({}, x, { name: n }) : x);
        return { ok: true, persisted: write(next) };
      },
      remove(id) {
        const list = read();
        if (!list.some(x => x.id === id)) return { ok: false, reason: 'missing' };
        return { ok: true, persisted: write(list.filter(x => x.id !== id)) };
      },
    };
    return store;
  }

  // ---- pure rendering + event handling (node-testable) ----
  const MSG = { max: `最多 ${MAX_ITEMS} 組常用篩選，請先刪除一組`, dup: '已有同名的常用篩選', name: '請輸入名稱', state: '目前沒有可儲存的篩選條件', missing: '找不到該筆常用篩選' };

  function renderHtml(list, view, esc) {
    const e = esc || (v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
    const v = view || {};
    const input = (label, act, val) => `<span class="fr-fav-edit"><input type="text" class="form-control input-sm" data-fr-input maxlength="${MAX_NAME}" aria-label="${e(label)}" placeholder="${e(label)}" value="${e(val || '')}"> <button type="button" class="btn btn-primary btn-xs" data-fr-act="${act}"${v.renaming ? ` data-fr-id="${e(v.renaming)}"` : ''}>儲存</button> <button type="button" class="btn btn-default btn-xs" data-fr-act="cancel">取消</button></span>`;
    let h = '<div class="fr-fav" role="group" aria-label="常用篩選"><span class="fc-muted">常用篩選</span> ';
    for (const f of list) {
      const n = e(f.name), id = e(f.id);
      if (v.renaming === f.id) { h += input('新名稱', 'commit-rename', v.draft != null ? v.draft : f.name); continue; }
      const on = v.activeId === f.id;
      h += `<span class="fr-fav-item"><button type="button" class="btn btn-default btn-xs fr-fav-chip${on ? ' active' : ''}" data-fr-act="apply" data-fr-id="${id}" aria-pressed="${on ? 'true' : 'false'}">${n}</button>`;
      if (v.deleting === f.id) h += ` <span class="fr-fav-confirm" role="alert">刪除「${n}」？ <button type="button" class="btn btn-danger btn-xs" data-fr-act="confirm-delete" data-fr-id="${id}">確定刪除</button> <button type="button" class="btn btn-default btn-xs" data-fr-act="cancel">取消</button></span>`;
      else h += `<button type="button" class="btn btn-link btn-xs" data-fr-act="rename" data-fr-id="${id}" aria-label="重新命名 ${n}" title="重新命名">✎</button><button type="button" class="btn btn-link btn-xs" data-fr-act="ask-delete" data-fr-id="${id}" aria-label="刪除 ${n}" title="刪除">✕</button>`;
      h += '</span> ';
    }
    h += v.adding ? input('常用篩選名稱', 'commit-add', v.draft) : `<button type="button" class="btn btn-default btn-xs" data-fr-act="add">＋存目前篩選</button>`;
    h += `<span class="fc-muted fr-fav-status" role="status" aria-live="polite">${e(v.status || '')}</span></div>`;
    return h;
  }

  // dispatch(action, payload, env) -> true when the bar must re-render. env = {store, ctx, ui}
  function dispatch(action, payload, env) {
    const { store, ctx, ui } = env, p = payload || {};
    ui.status = '';
    const fail = r => { ui.status = MSG[r.reason] || '儲存失敗'; return true; };
    const done = msg => { ui.status = msg; ui.adding = ui.renaming = ui.deleting = null; ui.draft = null; ui.focus = false; return true; };
    switch (action) {
      case 'apply': { const f = store.get(p.id); if (!f) return fail({ reason: 'missing' }); ui.deleting = null; ctx.setState(Object.assign({}, f.state)); ui.status = `已套用「${f.name}」`; return true; }
      case 'add': ui.adding = true; ui.renaming = ui.deleting = null; ui.draft = ''; ui.focus = true; return true;
      case 'commit-add': { const r = store.save(p.value != null ? p.value : ui.draft, ctx.getState()); if (!r.ok) { ui.draft = p.value; ui.focus = true; return fail(r); } return done(r.persisted ? `已儲存「${r.entry.name}」` : `已儲存「${r.entry.name}」（僅限本次瀏覽，瀏覽器未允許保存）`); }
      case 'rename': { const f = store.get(p.id); if (!f) return fail({ reason: 'missing' }); ui.renaming = f.id; ui.adding = ui.deleting = null; ui.draft = f.name; ui.focus = true; return true; }
      case 'commit-rename': { const r = store.rename(p.id || ui.renaming, p.value != null ? p.value : ui.draft); if (!r.ok) { ui.draft = p.value; ui.focus = true; return fail(r); } return done('已重新命名'); }
      case 'ask-delete': ui.deleting = p.id; ui.adding = ui.renaming = null; return true;
      case 'confirm-delete': { const r = store.remove(p.id); return r.ok ? done('已刪除') : fail(r); }
      case 'cancel': return done('');
      default: return false;
    }
  }

  // ---- DOM glue (browser only; guarded) ----
  const mounts = new WeakMap();    // slot -> {ctx, ui, off}
  const storeByUser = new Map();   // keeps the in-memory fallback when storage is unavailable
  const uiByUser = new Map();      // keeps an in-progress edit alive when the toolbar is rebuilt with a new slot

  function paint(slot, m) {
    const uk = String(m.ctx.userKey || 'guest');
    let store = storeByUser.get(uk);
    if (!store || store.storage !== m.ctx.storage) { store = createStore({ storage: m.ctx.storage, userKey: uk }); storeByUser.set(uk, store); }
    m.store = store;
    let cur = null; try { cur = m.ctx.getState(); } catch (e) { /* ignore */ }
    const list = store.list(), act = cur && list.find(f => sameState(f.state, cur));
    slot.innerHTML = renderHtml(list, Object.assign({}, m.ui, { activeId: act ? act.id : null }), m.ctx.esc);
    if (m.ui.focus) { const i = slot.querySelector && slot.querySelector('[data-fr-input]'); if (i && i.focus) i.focus(); m.ui.focus = false; }
  }

  function mount(slot, ctx) {
    if (!slot || !ctx) return;
    let m = mounts.get(slot);
    if (m) { m.ctx = ctx; paint(slot, m); return; }
    const uk = String(ctx.userKey || 'guest');
    const ui = uiByUser.get(uk) || { adding: null, renaming: null, deleting: null, draft: null, status: '', focus: false };
    uiByUser.set(uk, ui);
    ui.status = '';
    m = { ctx, ui, store: null };
    const valueOf = () => { const i = slot.querySelector('[data-fr-input]'); return i ? i.value : null; };
    const onClick = ev => {
      const b = ev.target && ev.target.closest && ev.target.closest('[data-fr-act]');
      if (!b || !slot.contains || !slot.contains(b)) return;
      const act = b.dataset.frAct;
      if (dispatch(act, { id: b.dataset.frId, value: valueOf() }, { store: m.store, ctx: m.ctx, ui: m.ui })) paint(slot, m);
    };
    const onKey = ev => {
      if (!ev.target || !ev.target.hasAttribute || !ev.target.hasAttribute('data-fr-input')) return;
      if (ev.key === 'Enter') { ev.preventDefault(); const act = m.ui.renaming ? 'commit-rename' : 'commit-add'; if (dispatch(act, { id: m.ui.renaming, value: ev.target.value }, { store: m.store, ctx: m.ctx, ui: m.ui })) paint(slot, m); }
      else if (ev.key === 'Escape') { ev.preventDefault(); dispatch('cancel', {}, { store: m.store, ctx: m.ctx, ui: m.ui }); paint(slot, m); }
    };
    const onInput = ev => { if (ev.target && ev.target.hasAttribute && ev.target.hasAttribute('data-fr-input')) m.ui.draft = ev.target.value; };
    slot.addEventListener('click', onClick); slot.addEventListener('keydown', onKey); slot.addEventListener('input', onInput);
    m.off = () => { slot.removeEventListener('click', onClick); slot.removeEventListener('keydown', onKey); slot.removeEventListener('input', onInput); };
    mounts.set(slot, m);
    paint(slot, m);
  }

  function destroy(slot) {
    const m = slot && mounts.get(slot);
    if (!m) return;
    m.off(); mounts.delete(slot);
    if ('innerHTML' in slot) slot.innerHTML = '';
  }

  return { name: 'filters', FILTER_KEYS, DEFAULTS, MAX_ITEMS, MAX_NAME, sanitize, createStore, renderHtml, dispatch, mount, destroy };
});
