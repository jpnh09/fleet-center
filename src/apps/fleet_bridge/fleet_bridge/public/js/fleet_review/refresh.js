// Fleet Review - role C: background refresh helpers (UI state capture/restore, signature, edit guard, stale tracker).
// Pure of any network or storage. DOM access goes through the standard element API only, so tests can use stubs.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { const f = (root.frappe = root.frappe || {}); f.fleet_review = f.fleet_review || {}; f.fleet_review[api.name] = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  // ---- selectors / identity -------------------------------------------------------------------
  const attrSel = (name, value) => `[${name}="${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ')}"]`;
  const getAttr = (el, n) => { try { return el.getAttribute ? el.getAttribute(n) : null; } catch (_) { return null; } };
  const SAFE_CLASS = /^[A-Za-z_][\w-]*$/;
  const STABLE_ATTRS = ['name', 'aria-label', 'placeholder', 'type'];
  const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'tel', 'url', 'password', 'number', 'date', 'datetime-local', 'month', 'time', 'week']);

  // A selector that names the element by tag + id/data-*/aria-label/name (or its classes when it has none of those).
  function selectorFor(el) {
    const tag = String(el.tagName || '*').toLowerCase();
    let s = tag, any = false;
    const id = getAttr(el, 'id');
    if (id) { s += attrSel('id', id); any = true; }
    for (const a of Array.from(el.attributes || [])) {
      if (/^data-[\w-]+$/.test(a.name) && a.name.length < 60 && String(a.value).length <= 200) { s += attrSel(a.name, a.value); any = true; }
    }
    for (const n of STABLE_ATTRS) {
      const v = getAttr(el, n);
      if (v != null && v !== '' && String(v).length <= 200) { s += attrSel(n, v); any = true; }
    }
    if (!any) s += String(getAttr(el, 'class') || '').split(/\s+/).filter(c => c && SAFE_CLASS.test(c)).map(c => '.' + c).join('');
    return s;
  }
  const listOf = (rootEl, sel) => { try { return Array.from(rootEl.querySelectorAll(sel)); } catch (_) { return []; } };
  function identify(rootEl, el) {
    if (!el) return null;
    if (el === rootEl) return {self: true};
    const sel = selectorFor(el), ord = listOf(rootEl, sel).indexOf(el);
    return ord < 0 ? null : {sel, ord};
  }
  function resolve(rootEl, id) {
    if (!id) return null;
    if (id.self) return rootEl;
    return listOf(rootEl, id.sel)[id.ord] || null;
  }

  const isTextInput = el => {
    const tag = String(el && el.tagName || '').toUpperCase();
    return tag === 'TEXTAREA' || (tag === 'INPUT' && TEXT_INPUT_TYPES.has(String(getAttr(el, 'type') || el.type || '').toLowerCase()));
  };
  const isDirty = el => isTextInput(el) && typeof el.value === 'string' && el.value !== (el.defaultValue == null ? '' : el.defaultValue);
  const readSelection = el => {
    try { return {start: el.selectionStart, end: el.selectionEnd, dir: el.selectionDirection || 'none'}; } catch (_) { return {start: null, end: null, dir: 'none'}; }
  };

  // ---- capture / restore ----------------------------------------------------------------------
  function capture(rootEl) {
    const snap = {focus: null, scroll: [], details: [], drafts: [], checks: [], win: null};
    if (!rootEl || !rootEl.querySelectorAll) return snap;
    const doc = rootEl.ownerDocument, win = doc && doc.defaultView;
    if (win && typeof win.scrollTo === 'function') snap.win = {x: win.pageXOffset || win.scrollX || 0, y: win.pageYOffset || win.scrollY || 0};
    const ae = doc && doc.activeElement;
    if (ae && ae !== doc.body && ae !== doc.documentElement && (ae === rootEl || (rootEl.contains && rootEl.contains(ae)))) {
      const id = identify(rootEl, ae);
      if (id) snap.focus = {id, text: isTextInput(ae), ...readSelection(ae)};
    }
    for (const el of [rootEl].concat(listOf(rootEl, '*'))) {
      if ((el.scrollTop || el.scrollLeft) && String(el.tagName || '').toUpperCase() !== 'HTML') {
        const id = identify(rootEl, el);
        if (id) snap.scroll.push({id, top: el.scrollTop || 0, left: el.scrollLeft || 0});
      }
    }
    for (const el of listOf(rootEl, 'details')) {
      const id = identify(rootEl, el);
      if (id) snap.details.push({id, open: !!el.open});
    }
    for (const el of listOf(rootEl, 'input,textarea')) {
      if (!isDirty(el)) continue;   // an untouched field is re-derived by the page; only unsaved text is a draft
      const id = identify(rootEl, el);
      if (id) snap.drafts.push({id, value: el.value, ...readSelection(el)});
    }
    for (const el of listOf(rootEl, '[data-fr-keep]')) {   // checkboxes/radios the page does not re-derive
      const id = identify(rootEl, el);
      if (id && 'checked' in el) snap.checks.push({id, checked: !!el.checked});
    }
    return snap;
  }

  const isBlank = (doc, ae) => !ae || ae === doc.body || ae === doc.documentElement;
  function restore(rootEl, snap, opts) {
    if (!rootEl || !snap || !rootEl.querySelectorAll) return;
    const doc = (opts && opts.doc) || rootEl.ownerDocument, win = (opts && opts.win) || (doc && doc.defaultView);
    for (const d of snap.details || []) { const el = resolve(rootEl, d.id); if (el && 'open' in el && el.open !== d.open) el.open = d.open; }
    for (const c of snap.checks || []) { const el = resolve(rootEl, c.id); if (el && el.checked !== c.checked) el.checked = c.checked; }
    for (const d of snap.drafts || []) {
      const el = resolve(rootEl, d.id);
      if (el && isTextInput(el) && el.value !== d.value) {
        el.value = d.value;
        try { if (d.start != null) el.setSelectionRange(d.start, d.end, d.dir); } catch (_) {}
      }
    }
    for (const s of snap.scroll || []) {
      const el = resolve(rootEl, s.id);
      if (el) { if (el.scrollTop !== s.top) el.scrollTop = s.top; if (el.scrollLeft !== s.left) el.scrollLeft = s.left; }
    }
    if (snap.focus && doc && isBlank(doc, doc.activeElement)) {   // never steal focus from a dialog or another control
      const el = resolve(rootEl, snap.focus.id);
      if (el && typeof el.focus === 'function') {
        try { el.focus({preventScroll: true}); } catch (_) { try { el.focus(); } catch (__) {} }
        if (snap.focus.text && snap.focus.start != null) { try { el.setSelectionRange(snap.focus.start, snap.focus.end, snap.focus.dir); } catch (_) {} }
      }
    }
    if (snap.win && win && typeof win.scrollTo === 'function') {
      const x = win.pageXOffset || win.scrollX || 0, y = win.pageYOffset || win.scrollY || 0;
      if (x !== snap.win.x || y !== snap.win.y) win.scrollTo(snap.win.x, snap.win.y);
    }
  }

  // capture -> renderFn -> restore (restore also runs when renderFn throws, so a failed render never loses the position)
  function rerender(rootEl, renderFn, opts) {
    const snap = capture(rootEl);
    try { return renderFn(); } finally { restore(rootEl, snap, opts); }
  }

  // ---- signature --------------------------------------------------------------------------------
  function stable(v, top) {
    if (v === null || typeof v !== 'object') return v === undefined ? 'u' : JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(x => stable(x, false)).join(',') + ']';
    return '{' + Object.keys(v).filter(k => !(top && k === 'as_of') && v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + stable(v[k], false)).join(',') + '}';
  }
  function cyrb53(str, seed) {
    let h1 = 0xdeadbeef ^ (seed || 0), h2 = 0x41c6ce57 ^ (seed || 0);
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }
  // Object key order never matters, array order does; the top-level as_of timestamp is ignored.
  function signature(data) {
    const s = stable(data, true);
    return s.length.toString(36) + '.' + cyrb53(s);
  }

  // ---- edit guard ---------------------------------------------------------------------------------
  let composing = null;   // element currently receiving IME composition
  function watch(doc) {   // idempotent; lets isEditing see an IME composition that has no value change yet
    if (!doc || !doc.addEventListener || doc.__frComposition) return;
    doc.__frComposition = true;
    doc.addEventListener('compositionstart', e => { composing = e.target; }, true);
    doc.addEventListener('compositionend', () => { composing = null; }, true);
  }
  const isComposing = () => !!composing;   // true between compositionstart and compositionend
  const inScope = (within, el) => !within || within.some(w => w && (w === el || (w.contains && w.contains(el))));
  // opts.within: only elements inside these nodes count (nodes a refresh does not rebuild are safe to leave focused).
  // opts.dialogs: also treat a dirty field in an open dialog as editing (off by default: refresh never rebuilds dialog inputs).
  function isEditing(doc, opts) {
    if (!doc) return false;
    const within = opts && opts.within ? opts.within.filter(Boolean) : null;
    if (composing && inScope(within, composing)) return true;
    const ae = doc.activeElement;
    if (ae && !isBlank(doc, ae) && inScope(within, ae)) {
      if (isDirty(ae) || ae.isContentEditable === true) return true;
    }
    if (opts && opts.dialogs && doc.querySelectorAll) {
      for (const el of listOf(doc, '.modal.show textarea, .modal.show input')) if (isDirty(el)) return true;
    }
    return false;
  }

  // ---- partial header patch -------------------------------------------------------------------------
  // Swap only the named regions of `live` for the matching nodes of `fresh` (a detached render of the same page) and refresh the
  // <option> labels of opts.optionSelect. Everything else (toolbar, search input, chips, results) is never touched, so focus, caret
  // and IME composition survive. A region that holds opts.keep (the focused element) is skipped. Returns what changed / was skipped.
  function patchRegions(live, fresh, selectors, opts) {
    const out = {changed: [], skipped: []};
    if (!live || !fresh || !live.querySelectorAll || !fresh.querySelectorAll) return out;
    const keep = opts && opts.keep;
    const first = (rootEl, sel) => listOf(rootEl, sel)[0] || null;
    for (const sel of selectors || []) {
      const a = first(live, sel), b = first(fresh, sel);
      if (!a || !b || (typeof a.isEqualNode === 'function' ? a.isEqualNode(b) : a.textContent === b.textContent)) continue;   // identical region: leave the live node alone
      if ((keep && a.contains && a.contains(keep)) || typeof a.replaceWith !== 'function') { out.skipped.push(sel); continue; }
      a.replaceWith(b); out.changed.push(sel);
    }
    const os = opts && opts.optionSelect;
    if (os) {
      const a = first(live, os), b = first(fresh, os);
      if (a && b) {
        const freshOpts = listOf(b, 'option');
        let n = 0;
        for (const o of listOf(a, 'option')) {
          const f = freshOpts.find(x => getAttr(x, 'value') === getAttr(o, 'value'));
          if (f && f.textContent !== o.textContent) { o.textContent = f.textContent; n++; }
        }
        if (n) out.changed.push(os + ' option');
      }
    }
    return out;
  }

  // ---- stale-data tracker ---------------------------------------------------------------------------
  const pad = n => String(n).padStart(2, '0');
  const toDate = v => (v instanceof Date ? v : new Date(v));
  const hms = d => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  function tracker(opts) {
    const now = (opts && opts.now) || (() => new Date());
    let last = null, failures = 0, error = '';
    return {
      success() { last = toDate(now()); failures = 0; error = ''; },
      failure(err) { failures += 1; error = String(err && err.message || err || ''); },
      state() { return {stale: failures > 0, lastSuccess: last, failures, error}; },
      bannerHtml(esc) {
        if (!failures) return '';
        const e = esc || (x => String(x));
        return `<div class="fr-stale-banner" role="status">資料可能已過時，${last ? `最後成功更新 ${e(hms(last))}` : '尚未成功讀取'}，重新連線中</div>`;
      },
    };
  }
  const pendingHtml = () => '<button type="button" class="fr-update-pending btn btn-xs btn-primary" data-fr-apply-update>有新資料，按此更新</button>';

  return {name: 'refresh', capture, restore, rerender, signature, isEditing, isComposing, patchRegions, watch, tracker, pendingHtml};
});
