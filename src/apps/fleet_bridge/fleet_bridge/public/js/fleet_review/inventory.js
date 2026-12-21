// Fleet Review - inventory view (role D). Tabulator wrapper + accessible native fallback table. READ-ONLY: no editors, no server calls.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { const f = (root.frappe = root.frappe || {}); f.fleet_review = f.fleet_review || {}; f.fleet_review[api.name] = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';
  const BASE = '/assets/fleet_bridge';
  const CSS_URLS = [BASE + '/vendor/tabulator/tabulator.min.css', BASE + '/css/fleet_review.css'];
  const JS_URL = BASE + '/vendor/tabulator/tabulator.min.js';
  const DEFAULT_CATS = ['驗車', '保險', '通行證'];
  const CAT_KEYS = { 驗車: 'insp', 保險: 'ins', 通行證: 'permit' };
  const WINDOWS = [['all', '全部'], ['past', '已過'], [7, '7 天'], [30, '30 天'], [60, '60 天'], [90, '90 天']];
  const STATE_TEXT = { overdue: '日期已過', soon: '近期', ok: '尚遠', undated: '缺日期', invalid: '日期異常', none: '未見紀錄', na: '不適用', hiddenLow: '低優先已隱藏' };
  const STATE_ORDER = ['overdue', 'soon', 'ok', 'undated', 'invalid', 'none', 'na', 'hiddenLow'];
  const REVIEW_TEXT = { missing_date: '缺日期', invalid_date: '日期異常', possible_duplicate: '疑似重複', no_record: '未見紀錄' };
  const MOBILE_PX = 800;

  const escHtml = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const normPlate = s => String(s ?? '').normalize('NFKC').toUpperCase().replace(/[\s\-\u2010-\u2015\u2212\uFE58\uFE63\uFF0D._\u00B7\u30FB]+/g, '');

  // ---------- pure: model -> columns / rows ----------
  function catKey(cat, i) { return CAT_KEYS[cat] || 'c' + i; }
  function catsOf(model) { return Array.isArray(model && model.categories) && model.categories.length ? model.categories : DEFAULT_CATS; }

  function columnDefs(model) {
    const cats = catsOf(model);
    const kinds = [...new Set(((model && model.rows) || []).map(r => r.kind).filter(Boolean))].sort();
    return [
      { field: 'plate', title: '車牌／主檔', frozen: true, sort: 'text', filter: 'text', width: 150 },
      { field: 'kind', title: '類別', sort: 'text', filter: 'select', options: kinds, width: 110 },
      ...cats.map((cat, i) => ({ field: catKey(cat, i), title: cat, cat, sort: 'date', filter: 'state', minWidth: 190 })),
      { field: 'review', title: '待核對', sort: 'number', filter: null, width: 100 },
    ];
  }

  function tableRows(model) {
    const cats = catsOf(model);
    return ((model && model.rows) || []).map(r => {
      const o = { id: r.id, plate: r.plate || '', kind: r.kind || '', priority: r.priority || '', low: !!r.low, review: num(r.reviewCount), sortDate: r.sortDate || null, inWindow: r.inWindow !== false };
      cats.forEach((cat, i) => { o[catKey(cat, i)] = (r.cells && r.cells[cat]) || { state: 'none', label: '未見紀錄', date: null, records: [], extra: 0, hit: false }; });
      return o;
    });
  }

  function cellSortValue(c) { return c && c.date ? c.date : null; }
  // Compare two values; null (undated) always sorts last regardless of direction.
  function compareField(field, a, b, dir) {
    const sign = dir === 'desc' ? -1 : 1;
    const va = fieldValue(field, a), vb = fieldValue(field, b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (va < vb) return -sign;
    if (va > vb) return sign;
    return 0;
  }
  function rawValue(field, v) {
    if (field === 'plate') return normPlate(v) || null;
    if (field === 'kind') return v || null;
    if (field === 'review') return num(v);
    return cellSortValue(v);
  }
  function fieldValue(field, row) { return rawValue(field, row[field]); }
  // Stable: ties fall back to plate asc then id asc (independent of direction), so repeated sorts are deterministic.
  function sortRows(rows, sort) {
    const list = rows.slice();
    if (!sort || !sort.field) return list;
    const idx = new Map(list.map((r, i) => [r, i]));
    return list.sort((a, b) => compareField(sort.field, a, b, sort.dir) || (normPlate(a.plate) < normPlate(b.plate) ? -1 : normPlate(a.plate) > normPlate(b.plate) ? 1 : 0) || idx.get(a) - idx.get(b));
  }
  function filterRows(rows, filters) {
    const f = isObj(filters) ? filters : {};
    return rows.filter(r => Object.keys(f).every(k => {
      const v = f[k];
      if (!v) return true;
      if (k === 'plate') return normPlate(r.plate).includes(normPlate(v));
      if (k === 'kind') return r.kind === v;
      const c = r[k];
      return !!c && c.state === v;
    }));
  }
  function visibleRows(model, inv) {
    let rows = tableRows(model);
    if (inv.window !== 'all') rows = rows.filter(r => r.inWindow);
    if (inv.onlyReview) rows = rows.filter(r => r.review > 0);
    return rows;
  }
  function applyView(model, inv) { return sortRows(filterRows(visibleRows(model, inv), inv.filters), inv.sort); }

  // ---------- state sanitiser ----------
  function sanitizeWindow(w) {
    if (w === 'all' || w === 'past') return w;
    const n = Number(w);
    return [7, 30, 60, 90].includes(n) ? n : 'all';
  }
  function sanitizeInv(raw) {
    const r = isObj(raw) ? raw : {};
    const fields = new Set(['plate', 'kind', 'review', 'insp', 'ins', 'permit']);
    for (let i = 0; i < 12; i++) fields.add('c' + i);
    let sort = null;
    const s = Array.isArray(r.sort) ? r.sort[0] : r.sort;
    if (isObj(s) && fields.has(s.field)) sort = { field: s.field, dir: s.dir === 'desc' ? 'desc' : 'asc' };
    const filters = {};
    if (isObj(r.filters)) Object.keys(r.filters).forEach(k => { const v = r.filters[k]; if (fields.has(k) && k !== 'review' && typeof v === 'string' && v) filters[k] = v.slice(0, 60); });
    const expanded = Array.isArray(r.expanded) ? [...new Set(r.expanded.filter(x => typeof x === 'string' && x.length < 200))].slice(0, 200) : [];
    const sc = isObj(r.scroll) ? r.scroll : {};
    return { window: sanitizeWindow(r.window), onlyReview: r.onlyReview === true, sort, filters, expanded, scroll: { top: Math.max(0, num(sc.top)), left: Math.max(0, num(sc.left)) }, native: r.native === true };
  }
  // own-key test: '__proto__' / 'constructor' are 'in' every object, so `k in clean` would keep tampered own keys
  function applyInv(target, clean) { Object.keys(target).forEach(k => { if (!Object.prototype.hasOwnProperty.call(clean, k)) delete target[k]; }); Object.assign(target, clean); return target; }
  const cellKey = (id, cat) => String(id) + '\t' + cat;
  // value for a quoted CSS attribute selector (an id with a backslash or newline must not break querySelector)
  const cssStr = v => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ');

  // ---------- pure: HTML fragments ----------
  const stateTag = (state, esc) => `<span class="fr-st fr-s-${esc(state)}">${esc(STATE_TEXT[state] || state)}</span>`;

  function recordsHtml(cell, esc) {
    const recs = (cell.records || []).slice();
    const rank = new Map(recs.map((x, i) => [x, i]));
    recs.sort((a, b) => (a.date ? 0 : 1) - (b.date ? 0 : 1) || ((a.date || '') < (b.date || '') ? -1 : (a.date || '') > (b.date || '') ? 1 : 0) || rank.get(a) - rank.get(b));
    return `<ol class="fr-recs" aria-label="此格全部 ${recs.length} 筆紀錄">${recs.map(x => `<li>${stateTag(x.state || 'ok', esc)} <b>${esc(x.description || '（無名稱）')}</b><div class="fr-rec-meta">${x.date ? `${esc(x.dateKind || '顯示日期')}：${esc(x.date)}${x.rel ? '（' + esc(x.rel) + '）' : ''}` : '日期：缺'}${x.manual ? ' · 手動提醒' : ''}${x.source ? ' · 來源：' + esc(x.source) : ''}${x.priority ? ' · ' + esc(x.priority) : ''}${x.recordId ? ' · <code>' + esc(x.recordId) + '</code>' : ''}</div>${x.notes ? `<div class="fr-rec-notes">${esc(x.notes)}</div>` : ''}</li>`).join('')}</ol>`;
  }

  function cellHtml(cell, rowId, cat, expanded, esc) {
    const c = cell || { state: 'none', label: '未見紀錄', records: [] };
    const has = (c.records || []).length > 0;
    const body = `${stateTag(c.state, esc)} <span class="fr-lbl">${esc(c.label || '')}</span>${c.extra ? ` <span class="fr-extra">另 ${esc(c.extra)} 筆</span>` : ''}`;
    if (!has) return `<div class="fr-cell fr-s-${esc(c.state)}${c.hit ? ' fr-hit' : ''}">${body}</div>`;
    return `<div class="fr-cell fr-s-${esc(c.state)}${c.hit ? ' fr-hit' : ''}"><button type="button" class="fr-cellbtn" data-fr-cell="${esc(rowId)}" data-fr-cat="${esc(cat)}" aria-expanded="${expanded ? 'true' : 'false'}">${body} <span aria-hidden="true">${expanded ? '▾' : '▸'}</span><span class="fr-sr">${expanded ? '收合' : '展開'}全部紀錄</span></button>${expanded ? recordsHtml(c, esc) : ''}</div>`;
  }

  function plateHtml(row, esc) { return `<button type="button" class="fr-plate" data-fr-open="${esc(row.id)}" title="開啟車籍詳情">${esc(row.plate || '（無車牌）')}</button>`; }

  function chipsHtml(inv, esc) {
    return `<div class="fr-chips" role="group" aria-label="期間">${WINDOWS.map(([v, t]) => `<button type="button" class="fc-chip-btn" data-fr-win="${esc(v)}" aria-pressed="${inv.window === v ? 'true' : 'false'}">${esc(t)}</button>`).join('')}</div>`;
  }
  function sortSelectHtml(cols, inv, esc) {
    const cur = inv.sort ? inv.sort.field + ':' + inv.sort.dir : '';
    const opts = ['<option value="">預設順序</option>'];
    cols.forEach(c => { if (!c.sort) return; ['asc', 'desc'].forEach(d => { const v = c.field + ':' + d; opts.push(`<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(c.title)} ${d === 'asc' ? '▲ 小到大／早到晚' : '▼ 大到小／晚到早'}</option>`); }); });
    return `<label class="fr-sortsel">排序 <select data-fr-sortsel data-fr-key="sortsel">${opts.join('')}</select></label>`;
  }
  function barHtml(model, inv, esc) {
    return `${chipsHtml(inv, esc)}<label class="fr-onlyreview"><input type="checkbox" data-fr-onlyreview data-fr-key="onlyreview"${inv.onlyReview ? ' checked' : ''}> 只看待核對</label>${sortSelectHtml(columnDefs(model), inv, esc)}`;
  }
  function summaryHtml(model, esc, shown) {
    const s = (model && model.summary) || {};
    const items = [['車輛', s.vehicles, shown != null && shown !== s.vehicles ? `（目前顯示 ${shown}）` : ''], ['紀錄', s.records], ['已過', s.overdue], ['缺日期', s.undated], ['日期異常', s.invalid], ['未見紀錄', s.noRecord], ['待核對', s.review], ['低優先已隱藏', s.hiddenLow]];
    if (s.otherCategoryRecords) items.push(['其他提醒（不列入）', s.otherCategoryRecords]);
    return `<dl class="fr-summary" aria-label="盤點摘要">${items.map(([k, v, x]) => `<div><dt>${esc(k)}</dt><dd>${esc(num(v))}${x ? `<small>${esc(x)}</small>` : ''}</dd></div>`).join('')}</dl>`;
  }
  function reviewHtml(model, esc) {
    const list = (model && model.review) || [];
    if (!list.length) return `<section class="fr-review" aria-labelledby="fr-review-h"><h4 id="fr-review-h">待核對</h4><p class="fc-muted">目前沒有待核對項目。</p></section>`;
    return `<section class="fr-review" aria-labelledby="fr-review-h"><h4 id="fr-review-h">待核對（${list.length}）</h4><p class="fc-muted">僅供人工核對；不會批次改期、合併或刪除。</p><ul>${list.map(it => `<li><span class="fr-st fr-s-review">${esc(REVIEW_TEXT[it.kind] || it.kind)}</span> ${it.assetId ? `<button type="button" class="fr-plate" data-fr-open="${esc(it.assetId)}">${esc(it.plate || '（無車牌）')}</button>` : `<b>${esc(it.plate || '公司層級')}</b>`}${it.category ? ' · ' + esc(it.category) : ''} <span>${esc(it.message || '')}</span>${(it.recordIds || []).length ? ` <small>紀錄：${it.recordIds.map(x => `<code>${esc(x)}</code>`).join('、')}</small>` : ''}</li>`).join('')}</ul></section>`;
  }
  function coverHtml(model, esc) {
    const c = (model && model.coverage) || { complete: true, notes: [] };
    const notes = c.notes || [];
    return `<div class="fr-cover fc-muted" role="note">${c.complete ? '資料涵蓋：目前可見資料已完整納入。' : '資料涵蓋有限制：'}${notes.length ? `<ul>${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}<p>日期為「顯示日期」（提醒日或記錄日），不等於證件到期日，也不代表證件是否有效。</p></div>`;
  }
  function filterBarHtml(model, inv, esc) {
    const cols = columnDefs(model);
    const f = inv.filters || {};
    return `<div class="fr-filters" role="group" aria-label="欄位篩選">${cols.map(c => {
      if (c.filter === 'text') return `<label>${esc(c.title)} <input type="search" data-fr-filter="${esc(c.field)}" data-fr-key="f-${esc(c.field)}" value="${esc(f[c.field] || '')}" placeholder="輸入車牌"></label>`;
      if (c.filter === 'select') return `<label>${esc(c.title)} <select data-fr-filter="${esc(c.field)}" data-fr-key="f-${esc(c.field)}"><option value="">全部</option>${c.options.map(o => `<option value="${esc(o)}"${f[c.field] === o ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
      if (c.filter === 'state') return `<label>${esc(c.title)} <select data-fr-filter="${esc(c.field)}" data-fr-key="f-${esc(c.field)}"><option value="">全部</option>${STATE_ORDER.map(o => `<option value="${o}"${f[c.field] === o ? ' selected' : ''}>${esc(STATE_TEXT[o])}</option>`).join('')}</select></label>`;
      return '';
    }).join('')}</div>`;
  }

  // Complete accessible fallback: table (sorted/filtered, expansions) + review panel.
  function nativeTableHtml(model, state, esc) {
    esc = esc || escHtml;
    const inv = sanitizeInv(state);
    const cols = columnDefs(model);
    const rows = applyView(model, inv);
    const open = new Set(inv.expanded);
    const th = c => {
      const active = inv.sort && inv.sort.field === c.field;
      const aria = active ? (inv.sort.dir === 'desc' ? 'descending' : 'ascending') : 'none';
      const ind = active ? (inv.sort.dir === 'desc' ? ' ▼' : ' ▲') : '';
      return `<th scope="col"${c.frozen ? ' class="fr-frozen"' : ''} aria-sort="${aria}">${c.sort ? `<button type="button" class="fr-sortbtn" data-fr-sort="${esc(c.field)}">${esc(c.title)}${ind}</button>` : esc(c.title)}</th>`;
    };
    const body = rows.map(r => `<tr data-fr-row="${esc(r.id)}"><th scope="row" class="fr-frozen">${plateHtml(r, esc)}</th><td>${esc(r.kind)}${r.low ? ' <small class="fc-muted">低優先</small>' : ''}</td>${cols.filter(c => c.cat).map(c => `<td>${cellHtml(r[c.field], r.id, c.cat, open.has(cellKey(r.id, c.cat)), esc)}</td>`).join('')}<td>${r.review ? `<span class="fr-st fr-s-review">${esc(r.review)} 筆</span>` : '<span class="fc-muted">0</span>'}</td></tr>`).join('');
    const empty = `<tr><td colspan="${cols.length}" class="fc-empty">${(model && model.rows && model.rows.length) ? '這個條件沒有符合的車輛。' : '沒有可顯示的車輛。'}</td></tr>`;
    return `<div class="fr-scroll" data-fr-scroll tabindex="0" role="region" aria-label="盤點表（可捲動）"><table class="fc-table fr-table"><caption class="fr-sr">車輛證件盤點表，共 ${rows.length} 台</caption><thead><tr>${cols.map(th).join('')}</tr></thead><tbody>${body || empty}</tbody></table></div>`;
  }

  // Serialises EVERY field of the model (rows, cells, records, summary, review, coverage, window...) with native JSON.stringify
  // (fast: ~1000 rows well under 50 ms). No hand-picked field list, so a new display field can never silently drift out of the signature.
  // Key order is part of the signature on purpose: matrix.build emits a deterministic order, a reorder only costs one harmless replaceData.
  let sigSeq = 0;
  function signature(model, inv) {
    try { return JSON.stringify({ w: inv && inv.window, r: !!(inv && inv.onlyReview), m: model || null }); } catch (e) { return 'unserialisable#' + (++sigSeq); }
  }

  // ---------- browser layer ----------
  const states = new WeakMap();
  const live = { states: 0, listeners: 0, timers: new Set() };
  function setT(fn, ms) { const id = setTimeout(() => { live.timers.delete(id); fn(); }, ms); live.timers.add(id); return id; }
  function clearT(id) { if (id == null) return; live.timers.delete(id); clearTimeout(id); }
  function addL(target, type, fn, cap) { if (!target || !target.addEventListener) return false; target.addEventListener(type, fn, cap); live.listeners++; return true; }
  function remL(target, type, fn, cap) { if (!target || !target.removeEventListener) return; target.removeEventListener(type, fn, cap); live.listeners--; }
  let libsPromise = null;
  const hasDom = () => typeof document !== 'undefined' && !!document.createElement;

  function ensureStyle() {
    if (!hasDom() || document.querySelector('link[data-fr-css]')) return;
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = CSS_URLS[1]; l.setAttribute('data-fr-css', '1'); document.head.appendChild(l);
  }
  function loadCss(href) {
    if (document.querySelector(`link[href="${href}"]`)) return;
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l);
  }
  function ensureLibs() {
    if (root.Tabulator) return Promise.resolve(root.Tabulator);
    if (libsPromise) return libsPromise;
    libsPromise = new Promise((resolve, reject) => {
      if (!hasDom()) return reject(new Error('no DOM'));
      try {
        loadCss(CSS_URLS[0]);
        const s = document.createElement('script'); s.src = JS_URL; s.async = true;
        s.onload = () => (root.Tabulator ? resolve(root.Tabulator) : reject(new Error('Tabulator missing after load')));
        s.onerror = () => reject(new Error('Tabulator script failed to load'));
        document.head.appendChild(s);
      } catch (e) { reject(e); }
    });
    libsPromise.catch(() => { libsPromise = null; });
    return libsPromise;
  }

  const width = () => (typeof window !== 'undefined' && window.innerWidth) || 1366;
  const lib = (ctx, name) => (ctx && ctx[name]) || (root.frappe && root.frappe.fleet_review && root.frappe.fleet_review[name]) || null;

  function buildModel(ctx) {
    const matrix = lib(ctx, 'matrix');
    if (!matrix || !matrix.build) throw new Error('matrix module missing');
    const gs = (ctx.getState && ctx.getState()) || {};
    let assetIds = null;
    const plate = lib(ctx, 'plate');
    if (gs.query && plate && plate.search) assetIds = new Set(plate.search((ctx.data && ctx.data.assets) || [], gs.query).assets.map(a => a.id));
    return matrix.build(ctx.data || {}, { calendar: ctx.calendar, sourceKind: ctx.sourceKind, window: ctx.inv.window, showLow: !!gs.showLow, onlyHigh: !!gs.onlyHigh, kind: gs.kind || '', assetIds });
  }

  function persistSoon(st) {
    if (st.destroyed || st.persistTimer || typeof setTimeout !== 'function') return;
    st.persistTimer = setT(() => { st.persistTimer = null; if (st.destroyed) return; try { st.ctx.persist && st.ctx.persist(); } catch (e) { /* ignore */ } }, 250);
  }
  function wantTabulator(st) { return !!root.Tabulator && width() >= MOBILE_PX && !st.ctx.inv.native; }

  function tableHeight() { const h = (typeof window !== 'undefined' && window.innerHeight) || 768; return Math.max(320, Math.min(900, Math.round(h * 0.7))) + 'px'; }

  function wrapParts(p) {
    return `<div class="fr-root" data-fr-root><div class="fr-bar" data-fr-part="bar">${p.bar}</div><div data-fr-part="sum">${p.sum}</div><div class="fr-notice" data-fr-part="notice" role="status" aria-live="polite">${p.notice}</div>${p.filters != null ? `<div data-fr-part="filters">${p.filters}</div>` : ''}<div class="fr-tabhost" data-fr-part="table">${p.table}</div><div data-fr-part="review">${p.review}</div><div data-fr-part="cover">${p.cover}</div></div>`;
  }

  function withFocus(slot, fn) {
    let key = null, ss = null, se = null;
    try { const a = slot.ownerDocument && slot.ownerDocument.activeElement; if (a && a.getAttribute && slot.contains && slot.contains(a)) { key = a.getAttribute('data-fr-key'); ss = a.selectionStart; se = a.selectionEnd; } } catch (e) { key = null; }
    fn();
    if (!key || !slot.querySelector) return;
    try { const el = slot.querySelector(`[data-fr-key="${key}"]`); if (el && el.focus) { el.focus({ preventScroll: true }); if (ss != null && el.setSelectionRange) el.setSelectionRange(ss, se); } } catch (e) { /* ignore */ }
  }

  function notice(st) {
    const parts = [];
    if (st.libErr) parts.push('Tabulator 載入失敗，已改用原生表格（功能相同）：' + escHtml(st.libErr));
    else if (st.loading) parts.push('正在載入表格元件，先顯示原生表格…');
    else if (!st.tabulatorOk && width() < MOBILE_PX) parts.push('螢幕較窄，使用原生堆疊表格。');
    return parts.join(' ');
  }

  function destroyTable(st) {
    if (st.table) { try { st.table.destroy(); } catch (e) { /* ignore */ } st.table = null; }
    st.tabKey = null;
  }

  function render(st, force) {
    if (st.destroyed) return;
    const { slot, ctx } = st;
    const esc = ctx.esc || escHtml;
    applyInv(ctx.inv, sanitizeInv(ctx.inv));
    const inv = ctx.inv;
    let model;
    try { model = buildModel(ctx); } catch (e) { slot.innerHTML = `<div class="fc-empty" role="alert">盤點表無法建立：${esc(e.message)}</div>`; st.sig = null; return; }
    st.model = model;
    const sig = signature(model, inv);
    const mode = wantTabulator(st) ? 'tabulator' : 'native';
    st.tabulatorOk = mode === 'tabulator';
    if (!force && sig === st.sig && mode === st.mode) return;
    const dataSame = sig === st.sig;
    st.sig = sig;
    if (st.mode !== mode) { destroyTable(st); st.mode = mode; st.skeleton = false; }
    const shown = applyView(model, { ...inv, filters: {} }).length;
    const parts = { bar: barHtml(model, inv, esc), sum: summaryHtml(model, esc, shown), notice: notice(st), review: reviewHtml(model, esc), cover: coverHtml(model, esc) };
    if (mode === 'native') {
      const prev = slot.querySelector && slot.querySelector('[data-fr-scroll]');
      const pos = prev ? { top: prev.scrollTop, left: prev.scrollLeft } : null;
      parts.filters = filterBarHtml(model, inv, esc);
      parts.table = nativeTableHtml(model, inv, esc);
      withFocus(slot, () => { slot.innerHTML = wrapParts(parts); });
      const sc = pos || inv.scroll;
      const el = slot.querySelector && slot.querySelector('[data-fr-scroll]');
      if (el && sc) { el.scrollTop = sc.top; el.scrollLeft = sc.left; }
      return;
    }
    // Tabulator mode: partial updates; the table node survives.
    withFocus(slot, () => {
      if (!st.skeleton) { parts.table = '<div class="fr-tab" data-fr-tab aria-label="車輛證件盤點表"></div>'; slot.innerHTML = wrapParts({ ...parts, filters: null }); st.skeleton = true; st.last = {}; }
      Object.keys(parts).forEach(name => {
        if (name === 'table' || st.last[name] === parts[name]) return;
        const el = slot.querySelector(`[data-fr-part="${name}"]`);
        if (el) { el.innerHTML = parts[name]; st.last[name] = parts[name]; }
      });
    });
    st.last.bar = parts.bar;
    const rows = visibleRows(model, inv);
    const colSig = JSON.stringify(columnDefs(model).map(c => c.field + (c.options ? c.options.join(',') : '')));
    if (!st.table || st.tabKey !== colSig) buildTable(st, rows, model, colSig);
    else if (!dataSame || force) replaceTableData(st, rows);
  }

  function holderOf(st) { return st.slot.querySelector && st.slot.querySelector('.tabulator-tableholder'); }

  function replaceTableData(st, rows) {
    if (!st.table || !st.built) return;
    const h = holderOf(st);
    const pos = h ? { top: h.scrollTop, left: h.scrollLeft } : null;
    const p = st.table.replaceData(rows);
    const back = () => { const h2 = holderOf(st); if (h2 && pos) { h2.scrollTop = pos.top; h2.scrollLeft = pos.left; } };
    if (p && p.then) p.then(back, () => {}); else back();
  }

  function tabulatorColumns(st, model, esc) {
    return columnDefs(model).map(d => {
      const col = { title: d.title, field: d.field, headerSort: !!d.sort, headerTooltip: false };
      if (d.frozen) col.frozen = true;
      if (d.width) col.width = d.width; if (d.minWidth) col.minWidth = d.minWidth;
      col.sorter = (a, b, ra, rb, c, dir) => {
        const fa = rawValue(d.field, a), fb = rawValue(d.field, b);
        if (fa == null && fb == null) return 0;
        if (fa == null) return dir === 'desc' ? -1 : 1; // Tabulator swaps operands for desc: this keeps undated last in both directions
        if (fb == null) return dir === 'desc' ? 1 : -1;
        return fa < fb ? -1 : fa > fb ? 1 : 0;
      };
      if (d.field === 'plate') col.formatter = cell => plateHtml(cell.getData(), esc);
      else if (d.field === 'kind') col.formatter = cell => esc(cell.getValue()) + (cell.getData().low ? ' <small class="fc-muted">低優先</small>' : '');
      else if (d.cat) col.formatter = cell => { const r = cell.getData(); const el = cell.getElement(); const c = r[d.field]; if (el && el.classList) el.classList.toggle('fr-hit-cell', !!(c && c.hit)); return cellHtml(c, r.id, d.cat, st.ctx.inv.expanded.includes(cellKey(r.id, d.cat)), esc); };
      else col.formatter = cell => (cell.getValue() ? `<span class="fr-st fr-s-review">${esc(cell.getValue())} 筆</span>` : '<span class="fc-muted">0</span>');
      if (d.filter) {
        col.headerFilter = (cell, onRendered, success) => {
          const f = d.field; const cur = st.ctx.inv.filters[f] || '';
          let el;
          if (d.filter === 'text') { el = document.createElement('input'); el.type = 'search'; el.placeholder = '篩選'; el.setAttribute('aria-label', d.title + ' 篩選'); el.addEventListener('input', () => success(el.value)); }
          else { el = document.createElement('select'); el.setAttribute('aria-label', d.title + ' 篩選'); const opts = d.filter === 'select' ? d.options.map(o => [o, o]) : STATE_ORDER.map(o => [o, STATE_TEXT[o]]); el.innerHTML = '<option value="">全部</option>' + opts.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join(''); el.addEventListener('change', () => success(el.value)); }
          el.value = cur;
          return el;
        };
        col.headerFilterFunc = (hv, rv, rowData) => {
          if (!hv) return true;
          if (d.field === 'plate') return normPlate(rv).includes(normPlate(hv));
          if (d.field === 'kind') return rv === hv;
          return !!rv && rv.state === hv;
        };
        col.headerFilterLiveFilter = true;
      }
      return col;
    });
  }

  function buildTable(st, rows, model, colSig) {
    destroyTable(st);
    const el = st.slot.querySelector('[data-fr-tab]');
    if (!el || !root.Tabulator) return;
    const esc = st.ctx.esc || escHtml;
    const inv = st.ctx.inv;
    st.built = false; st.tabKey = colSig;
    let table;
    try {
      table = new root.Tabulator(el, {
        data: rows, index: 'id', layout: 'fitColumns', height: tableHeight(), renderVertical: 'virtual', columns: tabulatorColumns(st, model, esc),
        initialSort: inv.sort ? [{ column: inv.sort.field, dir: inv.sort.dir }] : [], placeholder: '這個條件沒有符合的車輛。', movableColumns: false, selectable: false, headerSortClickElement: 'header',
      });
    } catch (e) { st.libErr = String(e && e.message || e); st.ctx.inv.native = false; st.mode = null; st.skeleton = false; st.sig = null; destroyTable(st); fallbackNative(st); return; }
    st.table = table;
    table.on('tableBuilt', () => {
      if (st.destroyed) return;
      st.built = true;
      Object.keys(inv.filters).forEach(f => { try { table.setHeaderFilterValue(f, inv.filters[f]); } catch (e) { /* column missing */ } });
      const h = holderOf(st);
      if (h) { if (inv.scroll) { h.scrollTop = inv.scroll.top; h.scrollLeft = inv.scroll.left; } }
    });
    table.on('dataSorted', sorters => {
      const s = sorters && sorters[0];
      inv.sort = s ? sanitizeInv({ sort: { field: s.column.getField(), dir: s.dir } }).sort : null;
      const sel = st.slot.querySelector('[data-fr-sortsel]'); if (sel) sel.value = inv.sort ? inv.sort.field + ':' + inv.sort.dir : '';
      persistSoon(st);
    });
    table.on('dataFiltered', () => {
      try { const f = {}; table.getHeaderFilters().forEach(x => { if (x.value) f[x.field] = String(x.value).slice(0, 60); }); inv.filters = f; persistSoon(st); } catch (e) { /* ignore */ }
    });
  }

  function fallbackNative(st) { st.sig = null; render(st, true); }

  function toggleCell(st, id, cat) {
    const inv = st.ctx.inv; const k = cellKey(id, cat);
    const i = inv.expanded.indexOf(k);
    if (i >= 0) inv.expanded.splice(i, 1); else inv.expanded.push(k);
    persistSoon(st);
    if (st.mode === 'tabulator' && st.table && st.built) {
      const row = st.table.getRow(id);
      if (row) { row.reformat(); try { row.normalizeHeight(); } catch (e) { /* older API */ } try { st.table.redraw(); } catch (e) { /* ignore */ } }
      const btn = st.slot.querySelector(`[data-fr-cell="${cssStr(id)}"][data-fr-cat="${cssStr(cat)}"]`);
      if (btn && btn.focus) btn.focus({ preventScroll: true });
    } else render(st, true);
  }

  function setSort(st, field, dir) {
    const inv = st.ctx.inv;
    inv.sort = field ? sanitizeInv({ sort: { field, dir } }).sort : null;
    persistSoon(st);
    if (st.mode === 'tabulator' && st.table && st.built) { if (inv.sort) st.table.setSort(inv.sort.field, inv.sort.dir); else st.table.clearSort(); } else render(st, true);
  }

  function handleClick(st, ev) {
    const t = ev.target && ev.target.closest ? ev.target : null;
    if (!t) return;
    const inv = st.ctx.inv;
    let el;
    if ((el = t.closest('[data-fr-open]'))) { ev.preventDefault && ev.preventDefault(); if (st.ctx.openAsset) st.ctx.openAsset(el.getAttribute('data-fr-open')); return; }
    if ((el = t.closest('[data-fr-cell]'))) { toggleCell(st, el.getAttribute('data-fr-cell'), el.getAttribute('data-fr-cat')); return; }
    if ((el = t.closest('[data-fr-win]'))) { inv.window = sanitizeWindow(el.getAttribute('data-fr-win')); persistSoon(st); render(st, true); return; }
    if ((el = t.closest('[data-fr-sort]'))) {
      const f = el.getAttribute('data-fr-sort');
      if (!inv.sort || inv.sort.field !== f) setSort(st, f, 'asc'); else if (inv.sort.dir === 'asc') setSort(st, f, 'desc'); else setSort(st, null);
    }
  }
  function handleChange(st, ev) {
    const t = ev.target; if (!t || !t.closest) return;
    const inv = st.ctx.inv;
    if (t.closest('[data-fr-onlyreview]')) { inv.onlyReview = !!t.checked; persistSoon(st); render(st, true); return; }
    if (t.closest('[data-fr-sortsel]')) { const [f, d] = String(t.value || '').split(':'); setSort(st, f || null, d); return; }
    const fe = t.closest('[data-fr-filter]');
    if (fe && st.mode === 'native') { const f = fe.getAttribute('data-fr-filter'); const v = String(fe.value || '').slice(0, 60); if (v) inv.filters[f] = v; else delete inv.filters[f]; persistSoon(st); render(st, true); }
  }
  function handleScroll(st, ev) {
    const t = ev.target; if (!t || !t.classList) return;
    if (t.classList.contains('tabulator-tableholder') || (t.hasAttribute && t.hasAttribute('data-fr-scroll'))) { st.ctx.inv.scroll = { top: t.scrollTop, left: t.scrollLeft }; persistSoon(st); }
  }

  function mount(slot, ctx) {
    ensureStyle();
    ctx.inv = isObj(ctx.inv) ? ctx.inv : {};
    let st = states.get(slot);
    if (st && !st.destroyed) { st.ctx = ctx; render(st); return st; }
    st = { slot, ctx, mode: null, sig: null, table: null, built: false, skeleton: false, last: {}, libErr: '', loading: false };
    st.onClick = e => handleClick(st, e); st.onChange = e => handleChange(st, e); st.onInput = e => { if (e.target && e.target.matches && e.target.matches('input[data-fr-filter]')) handleChange(st, e); }; st.onScroll = e => handleScroll(st, e);
    st.slotL = [['click', st.onClick, false], ['change', st.onChange, false], ['input', st.onInput, false], ['scroll', st.onScroll, true]].filter(x => addL(slot, x[0], x[1], x[2]));
    st.onResize = () => { if (st.destroyed) return; clearT(st.rz); st.rz = setT(() => { st.rz = null; if (st.destroyed || states.get(slot) !== st) return; if ((wantTabulator(st) ? 'tabulator' : 'native') !== st.mode) render(st, true); else if (st.table && st.built) { try { st.table.setHeight(tableHeight()); st.table.redraw(); } catch (e) { /* ignore */ } } }, 150); };
    st.winL = typeof window !== 'undefined' && addL(window, 'resize', st.onResize);
    states.set(slot, st); live.states++;
    render(st, true);
    if (!root.Tabulator && width() >= MOBILE_PX && !ctx.inv.native && hasDom()) {
      st.loading = true; st.sig = null; render(st, true);
      ensureLibs().then(() => { st.loading = false; if (!st.destroyed && states.get(slot) === st) { st.sig = null; render(st, true); } }, err => { st.loading = false; if (st.destroyed) return; st.libErr = String(err && err.message || err); if (states.get(slot) === st) { st.sig = null; render(st, true); } });
    }
    return st;
  }
  function update(slot, ctx) { return mount(slot, ctx); }
  function destroy(slot) {
    const st = slot && states.get(slot);
    if (!st || st.destroyed) return;
    st.destroyed = true; st.loading = false;
    const pending = !!st.persistTimer;
    clearT(st.rz); st.rz = null; clearT(st.persistTimer); st.persistTimer = null;
    destroyTable(st);
    (st.slotL || []).forEach(x => remL(slot, x[0], x[1], x[2])); st.slotL = [];
    if (st.winL) { remL(window, 'resize', st.onResize); st.winL = false; }
    states.delete(slot); live.states--;
    st.model = null; st.last = {}; 
    if (pending) { try { st.ctx.persist && st.ctx.persist(); } catch (e) { /* ignore */ } } // flush unsaved view state once
    slot.innerHTML = '';
  }
  function stats() { return { states: live.states, listeners: live.listeners, timers: live.timers.size }; }

  return { name: 'inventory', ensureLibs, mount, update, destroy, columnDefs, tableRows, sortRows, filterRows, applyView, visibleRows, sanitizeInv, nativeTableHtml, recordsHtml, cellHtml, chipsHtml, summaryHtml, reviewHtml, coverHtml, signature, _handleClick: handleClick, _state: slot => states.get(slot), _stats: stats };
});
