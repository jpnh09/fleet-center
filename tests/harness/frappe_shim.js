// Stub of the parts of Frappe that the fleet-center desk page uses, for the in-browser harness (tests/harness/index.html).
// It never talks to a server: fleet_bridge.dashboard.overview is answered from tests/fixtures/synthetic_overview.json and
// any other frappe.call is recorded and REJECTED. Only same-origin scripts are loaded. De-identified data only.
(function () {
  'use strict';
  const realNow = Date.now.bind(Date);
  let skew = 0;
  Date.now = () => realNow() + skew;                       // lets scenarios step over the page's 4 s refresh gap without waiting
  let visible = true;
  // leak probes for the destroy scenarios: live window 'resize' listeners and pending timers (counted, behaviour unchanged)
  const resizeListeners = new Set(), pendingTimers = new Set();
  const addL = window.addEventListener.bind(window), remL = window.removeEventListener.bind(window);
  window.addEventListener = function (type, fn, o) { if (type === 'resize' && fn) resizeListeners.add(fn); return addL(type, fn, o); };
  window.removeEventListener = function (type, fn, o) { if (type === 'resize' && fn) resizeListeners.delete(fn); return remL(type, fn, o); };
  const nativeSet = window.setTimeout.bind(window), nativeClear = window.clearTimeout.bind(window);
  window.setTimeout = function (fn, ms, ...rest) {
    if (typeof fn !== 'function') return nativeSet(fn, ms, ...rest);
    const id = nativeSet(function () { pendingTimers.delete(id); return fn.apply(this, arguments); }, ms, ...rest);
    pendingTimers.add(id); return id;
  };
  window.clearTimeout = function (id) { pendingTimers.delete(id); return nativeClear(id); };
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (visible ? 'visible' : 'hidden') });

  const READ_METHODS = new Set(['fleet_bridge.dashboard.overview', 'fleet_bridge.road_events.road_overview', 'fleet_bridge.priorities.dashboard_priority_history']);
  const clone = o => JSON.parse(JSON.stringify(o));
  const fr = window.__fr = {
    callLog: [], violations: [], alerts: [], msgs: [], loaded: [], realtime: {}, fail: false, delay: 20, overviewCount: 0, waiters: [],
    data: null, primary: null, pageFn: null,
    setFail(v) { fr.fail = !!v; },
    resizeListenerCount() { return resizeListeners.size; },
    pendingTimerIds() { return new Set(pendingTimers); },
    setData(obj) { fr.data = clone(obj); },
    advance(ms) { skew += ms; },
    setVisible(v) { visible = !!v; document.dispatchEvent(new Event('visibilitychange')); },
    // fire the realtime event the page listens to; resolves once the next overview call has settled and the page has re-rendered
    triggerRealtime(event) {
      fr.advance(5000);                                       // past the 4 s minimum gap
      const done = fr.nextOverview();
      (fr.realtime[event || 'fleet_reminders_changed'] || []).forEach(fn => fn({}));
      return done;
    },
    nextOverview() { return new Promise(res => fr.waiters.push(res)); },
    manualRefresh() { const done = fr.nextOverview(); if (fr.primary) fr.primary(); return done; },
    // mount the page again into a fresh wrapper (document-level listeners of the previous mount stay: use sparingly)
    reload() {
      const old = document.getElementById('wrapper'); if (old) old.remove();
      const w = document.createElement('div'); w.id = 'wrapper'; document.body.appendChild(w);
      const done = fr.nextOverview();
      frappe.pages['fleet-center'].on_page_load(w);
      return done;
    },
  };

  window.frappe = {
    pages: { 'fleet-center': {} },
    session: { user: 'tester@example.invalid' },
    router: { slug: s => String(s).toLowerCase().replace(/\s+/g, '-') },
    get_route: () => ['fleet-center'],
    set_route() { fr.msgs.push('set_route'); },
    show_alert(o) { fr.alerts.push(o && o.message || String(o)); },
    msgprint(m) { fr.msgs.push(typeof m === 'string' ? m : (m && m.message) || ''); },
    confirm(msg) { fr.msgs.push('confirm:' + msg); },        // never auto-accepts: the harness must not confirm any write
    realtime: { on(ev, fn) { (fr.realtime[ev] = fr.realtime[ev] || []).push(fn); }, trigger(ev) { return fr.triggerRealtime(ev); } },
    require(files, cb) {
      const list = (Array.isArray(files) ? files : [files]).slice();
      const next = () => {
        const f = list.shift();
        if (!f) { if (cb) cb(); return; }
        if (!/^\/assets\/fleet_bridge\//.test(f)) { fr.violations.push('frappe.require of non-local file ' + f); next(); return; }
        const s = document.createElement('script'); s.src = f;
        s.onload = () => { fr.loaded.push(f); next(); };
        s.onerror = () => { fr.loaded.push('FAILED ' + f); next(); };
        document.head.appendChild(s);
      };
      next();
    },
    call(opts) {
      const method = opts && opts.method, entry = { method, type: opts && opts.type || 'GET', args: opts && opts.args, t: realNow(), blocked: false };
      fr.callLog.push(entry);
      if (!READ_METHODS.has(method) || entry.type.toUpperCase() === 'POST') {          // anything else counts as a write attempt and fails the run
        entry.blocked = true; fr.violations.push('blocked frappe.call ' + method + ' ' + entry.type);
        return Promise.reject({ message: 'blocked by harness: ' + method });
      }
      return new Promise((resolve, reject) => setTimeout(() => {
        if (method !== 'fleet_bridge.dashboard.overview') return resolve({ message: { installed: false, events: [], counts: {} } });
        fr.overviewCount++;
        const settle = () => { const w = fr.waiters.splice(0); setTimeout(() => w.forEach(f => f()), 120); };   // leave the page time to render
        if (fr.fail) { settle(); return reject({ message: 'stub failure', status: 500 }); }
        resolve({ message: clone(fr.data) }); settle();
      }, fr.delay));
    },
    ui: {
      make_app_page(o) {
        const body = document.createElement('div'); body.className = 'page-body';
        o.parent.appendChild(body);
        return { body, title: o.title, set_primary_action(label, fn) { fr.primary = fn; }, add_inner_button() {}, set_title() {} };
      },
      // enough of a Dialog for the page to open without a jQuery dependency; its $wrapper offers the few calls the page makes
      Dialog: function Dialog(opts) {
        const el = document.createElement('div'); el.className = 'modal';
        const wrap = node => {
          const w = {
            0: node, find: () => wrap(document.createElement('span')), on() { return w; }, attr() { return w; }, addClass() { return w; }, removeClass() { return w; },
            html(h) { if (h === undefined) return node.innerHTML; node.innerHTML = h; return w; }, append(x) { node.append(x); return w; }, empty() { node.innerHTML = ''; return w; },
            is(sel) { return sel === ':visible' ? node.classList.contains('show') : false; }, text(t) { node.textContent = t; return w; },
          };
          return w;
        };
        this.$wrapper = wrap(el); this.fields_dict = {};
        (opts && opts.fields || []).forEach(f => { if (f.fieldname) this.fields_dict[f.fieldname] = { $wrapper: wrap(document.createElement('div')), df: f }; });
        this.show = () => { el.classList.add('show'); document.body.appendChild(el); return this; };
        this.hide = () => { el.classList.remove('show'); el.remove(); };
        this.set_primary_action = () => {}; this.set_secondary_action = () => {}; this.set_value = () => {}; this.get_value = () => ''; this.get_values = () => ({}); this.refresh = () => {};
        this.set_title = () => {};
      },
    },
  };
})();
