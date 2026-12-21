// In-page scenarios for the fleet-review harness. Results: window.__results (array of 'PASS n name - detail' / 'FAIL n name - why'),
// document.title ('DONE passed/total') and the <pre id="out"> list. Read-only: any frappe.call that is not a read is a failure.
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const now = () => performance.now();
  async function waitFor(fn, ms, what) {
    const t = now();
    for (;;) {
      let v; try { v = fn(); } catch (e) { v = null; }
      if (v) return v;
      if (now() - t > (ms || 5000)) throw new Error('timeout waiting for ' + (what || fn.toString().slice(0, 60)));
      await sleep(40);
    }
  }
  const ok = (c, m) => { if (!c) throw new Error(m); };
  const fr = window.__fr;
  let bumpN = 0;
  const bump = () => { const d = JSON.parse(JSON.stringify(fr.data)); d.reminders.find(r => r.category === '驗車').notes = 'harness-' + (++bumpN); d.as_of = '2026-12-21 10:' + String(10 + bumpN).padStart(2, '0') + ':00'; fr.setData(d); };
  const refreshWithChange = async () => { const n = fr.overviewCount; bump(); await fr.triggerRealtime(); ok(fr.overviewCount > n, 'no overview call was made'); };
  const box = () => $('.fc-toolbar input[type=search]');
  function setInput(el, value, selStart, selEnd) {
    el.focus(); el.value = value;
    if (selStart != null) el.setSelectionRange(selStart, selEnd == null ? selStart : selEnd);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const tab = async name => { const b = $(`[data-view="${name}"]`); ok(b, 'tab ' + name + ' missing'); b.click(); await sleep(60); };
  const stamp = () => ($('.fc-date') || {}).textContent || '';
  const cellBtn = (id, cat) => $(`[data-fr-cell="${id}"][data-fr-cat="${cat}"]`);

  const scenarios = [];
  const scenario = (name, fn) => scenarios.push([name, fn]);

  scenario('plate search variants in the real search box (full/half width, case, hyphen, suffix, several plates)', async () => {
    await tab('assets');
    const el = box(); ok(el, 'search box missing');
    setInput(el, ''); await sleep(30);
    const all = $$('.fc-asset').length; ok(all >= 38, 'asset list size ' + all);
    const cases = [['ｚｚａ－０００３', 1], ['zza0003', 1], ['ZZA 0003', 1], ['0003', 1], ['ZZA-0001, zza 0002、ＺＺＡ－０００３', 3], ['ZZA-9999', 0], ['', all]];
    for (const [q, n] of cases) {
      setInput(box(), q); await sleep(30);
      const got = $$('.fc-asset').length;
      ok(got === n, `query ${JSON.stringify(q)} -> ${got} rows, expected ${n}`);
    }
    return `${cases.length} queries ok, ${all} vehicles`;
  });

  scenario('盤點表 tab renders Tabulator (or the native fallback) with a frozen plate column, local assets only', async () => {
    await tab('inventory');
    await waitFor(() => $('.fr-root'), 5000, '.fr-root');
    await waitFor(() => $('.tabulator') || ($('.fr-table') && !/正在載入/.test(($('.fr-notice') || {}).textContent || '')), 12000, 'table');
    const mode = $('.tabulator') ? 'tabulator' : 'native';
    if (mode === 'tabulator') {
      await waitFor(() => $('.tabulator-row'), 5000, 'tabulator rows');
      ok($('.tabulator-frozen') || $('.tabulator-col.tabulator-frozen'), 'no frozen column in Tabulator');
      ok(!!window.Tabulator, 'window.Tabulator missing');
      const res = performance.getEntriesByType('resource').map(r => r.name);
      ok(res.some(n => n.endsWith('/assets/fleet_bridge/vendor/tabulator/tabulator.min.js')), 'tabulator.min.js not loaded from /assets/fleet_bridge');
      ok(res.some(n => n.endsWith('/assets/fleet_bridge/vendor/tabulator/tabulator.min.css')), 'tabulator.min.css not loaded from /assets/fleet_bridge');
    } else {
      ok($('.fr-frozen'), 'no frozen column in the native table');
      if (innerWidth >= 800) throw new Error('native fallback on a wide screen: ' + (($('.fr-notice') || {}).textContent || '').trim());
    }
    const rows = mode === 'tabulator' ? $$('.tabulator-row').length : $$('[data-fr-row]').length;
    return `mode=${mode}, ${rows} rows rendered, innerWidth=${innerWidth}`;
  });

  scenario('expanding a three-permit cell shows all 3 records', async () => {
    setInput(box(), 'ZZA-0003'); await sleep(200);
    const b = await waitFor(() => cellBtn('ZZ-ASSET-0003', '通行證'), 6000, 'permit cell button');
    ok(/另 2 筆/.test(b.closest('.fr-cell').textContent), 'cell should say 另 2 筆: ' + b.closest('.fr-cell').textContent);
    if (b.getAttribute('aria-expanded') !== 'true') { b.click(); await sleep(150); }
    const cell = await waitFor(() => { const x = cellBtn('ZZ-ASSET-0003', '通行證'); return x && x.getAttribute('aria-expanded') === 'true' && x.closest('.fr-cell'); }, 4000, 'expanded cell');
    const n = $$('.fr-recs li', cell).length;
    ok(n === 3, 'expanded permit cell lists ' + n + ' records, expected 3');
    return '3 records listed, aria-expanded=true';
  });

  scenario('refresh keeps inventory sort, expanded cell and (Tabulator) table node', async () => {
    const sel = $('[data-fr-sortsel]'); ok(sel, 'sort select missing');
    sel.value = 'permit:asc'; sel.dispatchEvent(new Event('change', { bubbles: true })); await sleep(150);
    const tabNode = $('.tabulator');
    await refreshWithChange();
    ok($('[data-fr-sortsel]').value === 'permit:asc', 'sort lost: ' + $('[data-fr-sortsel]').value);
    const c = cellBtn('ZZ-ASSET-0003', '通行證');
    ok(c && c.getAttribute('aria-expanded') === 'true', 'expanded cell collapsed after refresh');
    ok($$('.fr-recs li', c.closest('.fr-cell')).length === 3, 'records lost after refresh');
    if (tabNode) ok($('.tabulator') === tabNode, 'Tabulator instance was rebuilt on refresh');
    ok(/10:/.test(stamp()), 'refresh was not applied (stamp ' + stamp() + ')');
    return tabNode ? 'same Tabulator node, sort + expansion kept' : 'native table, sort + expansion kept';
  });

  scenario('refresh while typing keeps focus, caret and selection of the search box', async () => {
    await tab('assets');
    const el = box(); setInput(el, 'zza', 1, 2);
    await refreshWithChange();
    const now2 = box();
    ok(now2 === el, 'search box element was replaced');
    ok(document.activeElement === el, 'focus lost, active=' + (document.activeElement && document.activeElement.tagName));
    ok(el.value === 'zza' && el.selectionStart === 1 && el.selectionEnd === 2, `caret/selection lost: ${el.selectionStart}-${el.selectionEnd} value=${el.value}`);
    ok(!$('.fr-update-pending'), 'refresh was needlessly deferred');
    setInput(el, ''); await sleep(30);
    return 'same element, focus + selection 1-2 kept';
  });

  scenario('refresh with the search box focused also updates cards, kind counts, notice and timestamp; focus, caret and IME composition kept', async () => {
    await tab('assets');
    const el = box(); setInput(el, 'zza', 1, 2);
    let blurs = 0, focuses = 0; el.addEventListener('blur', () => blurs++); el.addEventListener('focus', () => focuses++);
    const num = sel => ($(sel) || {}).textContent;
    const before = { assets: num('[data-card="assets"] strong'), d30: num('[data-card="30"] strong'), opt: num('select[data-filter="kind"] option[value="Truck"]'), notice: num('.fc-notice'), stamp: stamp() };
    const toolbar = $('.fc-toolbar'), tabs = $('.fc-tabs'), slot = $('.fr-filter-slot'), results = $('.fc-results');
    const orig = JSON.parse(JSON.stringify(fr.data)), d = JSON.parse(JSON.stringify(orig));
    d.counts.assets += 3; d.counts.kinds.Truck += 3; d.counts.next_30_days += 2; d.notice = (d.notice || '') + ' 已更新'; d.as_of = '2026-12-21 11:11:11';
    fr.setData(d);
    const RF = frappe.fleet_review.refresh;
    try {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
      ok(RF.isComposing(), 'composition not tracked');
      const n = fr.overviewCount; await fr.triggerRealtime(); ok(fr.overviewCount > n, 'no overview call');
      ok(box() === el && document.activeElement === el, 'search box replaced or focus lost during composition');
      ok(el.value === 'zza' && el.selectionStart === 1 && el.selectionEnd === 2, 'value/selection changed: ' + el.value + ' ' + el.selectionStart + '-' + el.selectionEnd);
      ok(!$('.fr-update-pending'), 'refresh was deferred instead of patched');
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
      ok(!RF.isComposing(), 'composition still tracked');
      ok(num('[data-card="assets"] strong') === String(orig.counts.assets + 3), 'assets card is stale: ' + num('[data-card="assets"] strong') + ' (was ' + before.assets + ')');
      ok(num('[data-card="30"] strong') === String(orig.counts.next_30_days + 2), '30-day card is stale: ' + num('[data-card="30"] strong'));
      ok(/貨車/.test(num('.fc-cards')) && num('select[data-filter="kind"] option[value="Truck"]') !== before.opt && num('select[data-filter="kind"] option[value="Truck"]').includes('（' + (orig.counts.kinds.Truck + 3) + '）'), 'kind count not updated: ' + num('select[data-filter="kind"] option[value="Truck"]'));
      ok(num('.fc-notice') !== before.notice && /已更新/.test(num('.fc-notice')), 'notice not updated');
      ok(stamp() !== before.stamp && /11:11:11/.test(stamp()), 'timestamp not updated: ' + stamp());
      ok($('.fc-toolbar') === toolbar && $('.fc-tabs') === tabs && $('.fr-filter-slot') === slot && $('.fc-results') === results, 'toolbar, tabs, filter slot or results node was replaced');
      ok(box() === el && document.activeElement === el && el.value === 'zza' && el.selectionStart === 1 && el.selectionEnd === 2, 'input state changed after composition end');
      ok(blurs === 0 && focuses === 0, 'focus churn on the search box: blur=' + blurs + ' focus=' + focuses);
    } finally {
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
      fr.setData(orig); await fr.triggerRealtime();
      setInput(box(), ''); await sleep(30);
    }
    ok(num('[data-card="assets"] strong') === before.assets, 'cards did not follow the data back');
    return 'cards/kind counts/notice/stamp patched; same input element, value, selection 1-2, blur=0 focus=0, composition kept';
  });

  const invReady = () => waitFor(() => $('.fr-root') && ($('.tabulator-row') || $('[data-fr-row]')), 12000, 'inventory rows');
  scenario('leaving 盤點表 destroys the table, resize listener and timers; rapid switching, Alt+7 and openAsset leak nothing', async () => {
    await tab('assets'); await sleep(100);
    const INV = frappe.fleet_review.inventory, baseL = fr.resizeListenerCount();
    await tab('inventory'); await invReady();
    const slot = $('.fc-results');
    ok(fr.resizeListenerCount() === baseL + 1, 'inventory should add one resize listener: ' + baseL + ' -> ' + fr.resizeListenerCount());
    ok(INV._state(slot), 'inventory state not registered for the results node');
    const t0 = fr.pendingTimerIds(); window.dispatchEvent(new Event('resize'));
    const mine = [...fr.pendingTimerIds()].filter(id => !t0.has(id)); ok(mine.length >= 1, 'a resize should schedule the debounce timer');
    await tab('assets');
    ok($$('.tabulator').length === 0 && !$('.fr-root'), 'inventory markup remains after leaving');
    ok(fr.resizeListenerCount() === baseL, 'resize listener leaked: ' + baseL + ' -> ' + fr.resizeListenerCount());
    ok(!INV._state(slot), 'inventory state of the discarded node still registered');
    const left = fr.pendingTimerIds(); ok(mine.every(id => !left.has(id)), 'resize debounce timer still pending after leaving');
    if (typeof INV._stats === 'function') { const st = INV._stats(); ok(!st || !st.states, 'inventory reports live states: ' + JSON.stringify(st)); }
    // rapid switching without waiting
    for (let i = 0; i < 4; i++) { $('[data-view="inventory"]').click(); $('[data-view="assets"]').click(); }
    await sleep(150);
    ok(fr.resizeListenerCount() === baseL && $$('.tabulator').length === 0, 'rapid switching leaked: listeners ' + fr.resizeListenerCount() + ' vs ' + baseL);
    // Alt+7 then Alt+1
    const key = code => document.dispatchEvent(new KeyboardEvent('keydown', { code, altKey: true, bubbles: true }));
    key('Digit7'); await invReady();
    ok(fr.resizeListenerCount() === baseL + 1 && $$('.tabulator').length <= 1, 'Alt+7 should mount exactly one inventory');
    key('Digit1'); await sleep(150);
    ok(fr.resizeListenerCount() === baseL && !$('.fr-root') && $$('.tabulator').length === 0, 'Alt+1 left the inventory mounted');
    // openAsset from a plate link
    key('Digit7'); await invReady();
    const link = await waitFor(() => $('[data-fr-open]'), 4000, 'plate link'); link.click(); await sleep(150);
    ok($('.fc-asset') && !$('.fr-root') && fr.resizeListenerCount() === baseL, 'openAsset left the inventory mounted (listeners ' + fr.resizeListenerCount() + ')');
    // away and back: a working table again
    await tab('inventory'); await invReady();
    ok($$('.fr-root').length === 1 && $$('.tabulator').length <= 1 && fr.resizeListenerCount() === baseL + 1, 'second visit is not a single clean instance');
    const rows = $$('.tabulator-row').length || $$('[data-fr-row]').length; ok(rows > 0, 'no rows after returning');
    await tab('assets');
    return 'listeners ' + baseL + '->+1->' + baseL + ' on every exit path, timer cleared, state gone, ' + rows + ' rows on return';
  });

  scenario('background refresh in 盤點表 keeps the same table node and does not destroy it', async () => {
    await tab('inventory'); await invReady();
    const node = $('.tabulator') || $('.fr-table'), baseL = fr.resizeListenerCount(), slot = $('.fc-results');
    await refreshWithChange();
    ok(($('.tabulator') || $('.fr-table')) === node, 'table node rebuilt on refresh');
    ok(frappe.fleet_review.inventory._state($('.fc-results')) && $('.fc-results') === slot, 'results node or inventory state replaced by a refresh');
    ok(fr.resizeListenerCount() === baseL, 'refresh changed the listener count');
    await tab('assets');
    return 'same node, same state, listener count unchanged';
  });

  scenario('refresh keeps the vehicle list scroll position and selected vehicle', async () => {
    await tab('assets');
    const list = $('.fc-list'); ok(list, 'list missing'); ok(list.scrollHeight > list.clientHeight + 400, 'list is not scrollable in this viewport');
    $$('.fc-asset')[10].click(); await sleep(40);
    const sel = $('.fc-asset[aria-current="true"]'); ok(sel, 'no selected vehicle');
    const id = sel.dataset.asset;
    $('.fc-list').scrollTop = 420; const top = $('.fc-list').scrollTop; ok(top > 300, 'scrollTop not applied ' + top);
    await refreshWithChange();
    const after = $('.fc-list').scrollTop;
    ok(Math.abs(after - top) <= 2, `scroll moved ${top} -> ${after}`);
    ok($('.fc-asset[aria-current="true"]').dataset.asset === id, 'selection changed');
    return `scrollTop ${top} -> ${after}`;
  });

  scenario('refresh during an unsaved textarea draft defers, keeps the draft, and applies on request', async () => {
    await tab('assets');
    const ta = document.createElement('textarea'); ta.id = 'h-draft'; $('.fc-results').appendChild(ta);
    ta.focus(); ta.value = '尚未儲存的草稿'; ta.dispatchEvent(new Event('input', { bubbles: true })); ta.setSelectionRange(2, 4);
    const before = stamp(); await refreshWithChange();
    ok(document.getElementById('h-draft') === ta, 'draft textarea was replaced');
    ok(ta.value === '尚未儲存的草稿' && document.activeElement === ta && ta.selectionStart === 2 && ta.selectionEnd === 4, 'draft, focus or selection changed');
    const btn = $('.fr-status-slot .fr-update-pending'); ok(btn, 'no 「有新資料，按此更新」 control');
    ok(/有新資料/.test(btn.textContent), 'label: ' + btn.textContent);
    ok(stamp() === before, 'DOM was replaced while an edit was in progress');
    btn.click(); await sleep(150);
    ok(!$('.fr-update-pending'), 'pending control still shown after applying');
    ok(stamp() !== before, 'new data not shown after applying');
    ta.remove();
    return 'deferred, draft intact, applied after click';
  });

  scenario('refresh keeps an unsaved draft inside an open dialog (outside the rebuilt area)', async () => {
    const m = document.createElement('div'); m.className = 'modal show'; m.innerHTML = '<textarea id="h-modal-ta"></textarea>'; document.body.appendChild(m);
    const ta = $('#h-modal-ta'); ta.focus(); ta.value = '對話框草稿'; ta.setSelectionRange(1, 3);
    await refreshWithChange();
    ok($('#h-modal-ta') === ta && ta.value === '對話框草稿' && document.activeElement === ta && ta.selectionStart === 1 && ta.selectionEnd === 3, 'dialog draft/focus lost');
    m.remove();
    return 'same node, value, focus, selection';
  });

  scenario('failed refresh shows the stale banner, keeps the data, and recovers', async () => {
    await tab('assets');
    const before = $$('.fc-asset').length; ok(before > 0, 'no list');
    fr.setFail(true); bump(); await fr.triggerRealtime();
    const ban = await waitFor(() => $('.fr-stale-banner'), 3000, 'stale banner');
    ok(ban.getAttribute('role') === 'status' && /資料可能已過時/.test(ban.textContent), 'banner text: ' + ban.textContent);
    ok(!/stub failure|blocked/.test(ban.textContent), 'banner leaks the error text');
    ok($$('.fc-asset').length === before, 'list was wiped by a failed refresh');
    fr.setFail(false); await fr.triggerRealtime();
    await waitFor(() => !$('.fr-stale-banner'), 3000, 'banner cleared');
    return 'banner shown with role=status, list kept, cleared on success';
  });

  scenario('favourite filters: save, apply, state kept in storage, delete', async () => {
    await tab('assets');
    const key = 'fleet-center-filters-v1:tester@example.invalid';
    localStorage.removeItem(key);
    setInput(box(), 'zza-0002'); await sleep(30);
    const slot = () => $('.fr-filter-slot'); ok(slot(), 'no .fr-filter-slot');
    $('[data-fr-act="add"]', slot()).click(); await sleep(30);
    const inp = $('[data-fr-input]', slot()); ok(inp, 'name input missing'); inp.value = '甲組'; inp.dispatchEvent(new Event('input', { bubbles: true }));
    $('[data-fr-act="commit-add"]', slot()).click(); await sleep(30);
    const chip = $('.fr-fav-chip', slot()); ok(chip && chip.textContent === '甲組', 'chip missing');
    const stored = JSON.parse(localStorage.getItem(key) || 'null'); ok(stored && stored.length === 1 && stored[0].state.query === 'zza-0002', 'not stored');
    ok(!/ZZ-|ZZA-/.test(JSON.stringify(stored).replace('zza-0002', '')), 'storage holds more than conditions');
    setInput(box(), ''); await sleep(30); ok($$('.fc-asset').length > 30, 'query not cleared');
    $('.fr-fav-chip', slot()).click(); await sleep(80);
    ok(box().value === 'zza-0002' && $$('.fc-asset').length === 1, 'favourite not applied: ' + box().value);
    ok($('.fr-fav-chip', slot()).getAttribute('aria-pressed') === 'true', 'active favourite not highlighted');
    $('[data-fr-act="ask-delete"]', slot()).click(); await sleep(30);
    $('[data-fr-act="confirm-delete"]', slot()).click(); await sleep(30);
    ok(!$('.fr-fav-chip', slot()), 'chip still shown');
    ok(JSON.parse(localStorage.getItem(key) || '[]').length === 0, 'not deleted from storage');
    setInput(box(), ''); await sleep(30);
    return 'saved, stored as conditions only, applied (aria-pressed), deleted';
  });

  scenario('hostile plate / description / notes / favourite name render as plain text everywhere (no injected markup runs)', async () => {
    const orig = JSON.parse(JSON.stringify(fr.data)), d = JSON.parse(JSON.stringify(fr.data));
    const H1 = '"><img src=x onerror="window.__xss=1">', H2 = '<img src=x onerror=window.__xss=2>', H3 = '<svg onload=window.__xss=3>';
    delete window.__xss;
    d.assets.find(x => x.id === 'ZZ-ASSET-0005').plate = H1;
    d.reminders.filter(r => r.asset_id === 'ZZ-ASSET-0005').forEach(r => { r.plate = H1; });
    d.reminders.filter(r => r.asset_id === 'ZZ-ASSET-0003').forEach((r, i) => { r.description = H2 + i; r.notes = H3; });
    fr.setData(d);
    try {
      await tab('inventory'); setInput(box(), ''); await sleep(60);
      await fr.triggerRealtime(); await sleep(400);
      const b = await waitFor(() => cellBtn('ZZ-ASSET-0003', '通行證'), 6000, 'permit cell button');
      if (b.getAttribute('aria-expanded') !== 'true') { b.click(); await sleep(250); }
      const root = $('.fr-root'); ok(root, 'inventory missing');
      ok(root.textContent.includes('<img src=x onerror=window.__xss=2>0'), 'hostile description is not shown as text');
      ok(root.textContent.includes(H1) || $$('.tabulator-cell,.fr-plate').some(e => e.textContent.includes('<img src=x')), 'hostile plate is not shown as text');
      // favourites bar with a hostile name
      const slot = $('.fr-filter-slot'); $('[data-fr-act="add"]', slot).click(); await sleep(30);
      const inp = $('[data-fr-input]', slot); inp.value = '<img src=x onerror=window.__xss=4>'; inp.dispatchEvent(new Event('input', { bubbles: true }));
      $('[data-fr-act="commit-add"]', slot).click(); await sleep(60);
      ok(/<img src=x/.test(($('.fr-fav-chip', slot) || {}).textContent || ''), 'hostile favourite name not shown as text');
      await tab('assets'); await sleep(100);
      ok($$('.fc-asset').some(e => e.textContent.includes('<img src=x')), 'hostile plate missing in the vehicle list');
      await sleep(300);
      ok(window.__xss === undefined, 'injected handler ran: __xss=' + window.__xss);
      ok(!$('img[src="x"]') && !$('svg[onload]') && !$('[onerror]') && !$('[onload]'), 'injected element present in the DOM');
      const del = $('[data-fr-act="ask-delete"]', $('.fr-filter-slot')); if (del) { del.click(); await sleep(30); $('[data-fr-act="confirm-delete"]', $('.fr-filter-slot')).click(); await sleep(30); }
    } finally { fr.setData(orig); await fr.triggerRealtime(); }
    return 'tabulator cells, expanded records, plate list and favourite chip show the text; no handler ran';
  });

  scenario('zero write calls: every frappe.call was a read; none blocked', async () => {
    ok(fr.violations.length === 0, 'violations: ' + fr.violations.join(' | '));
    const methods = [...new Set(fr.callLog.map(c => c.method))];
    ok(fr.callLog.length > 0 && methods.every(m => /dashboard\.overview$/.test(m)), 'unexpected methods: ' + methods.join(', '));
    ok(fr.callLog.every(c => (c.type || 'GET').toUpperCase() === 'GET' && !c.blocked), 'non-GET call recorded');
    ok(!fr.msgs.some(m => /^confirm:/.test(m)), 'a confirm dialog (write path) was opened');
    return `${fr.callLog.length} calls, all GET ${methods.join(',')}`;
  });

  scenario('zero requests to non-local hosts (resource timing + DOM)', async () => {
    const origin = location.origin;
    const bad = performance.getEntriesByType('resource').map(r => r.name).filter(n => !n.startsWith(origin + '/') && !n.startsWith('data:'));
    ok(bad.length === 0, 'external requests: ' + bad.join(', '));
    const refs = $$('script[src],link[href],img[src],iframe[src]').map(e => e.src || e.href).filter(u => u && !u.startsWith(origin + '/'));
    ok(refs.length === 0, 'external references in the DOM: ' + refs.join(', '));
    ok(!fr.loaded.some(f => /^FAILED/.test(f)), 'a module failed to load: ' + fr.loaded.filter(f => /^FAILED/.test(f)).join(', '));
    return `${performance.getEntriesByType('resource').length} resources, all ${origin}`;
  });

  let running = false;
  async function run() {
    if (running) return; running = true;
    const out = $('#out'); out.textContent = ''; window.__results = []; document.title = 'RUNNING';
    let pass = 0;
    for (let i = 0; i < scenarios.length; i++) {
      const [name, fn] = scenarios[i];
      let line;
      try {
        const detail = await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('scenario timeout 25 s')), 25000))]);
        pass++; line = `PASS ${i + 1} ${name} - ${detail || ''}`;
      } catch (e) { line = `FAIL ${i + 1} ${name} - ${e && e.message || e}`; }
      window.__results.push(line);
      const d = document.createElement('div'); d.className = line.startsWith('PASS') ? 'pass' : 'fail'; d.textContent = line; out.appendChild(d);
    }
    document.title = `DONE ${pass}/${scenarios.length}`;
    $('#status').textContent = document.title;
    window.__done = true; running = false;
  }
  fr.run = () => { window.__done = false; return run(); };
  fr.scenarioCount = scenarios.length;

  async function boot() {
    const st = $('#status');
    try {
      try { sessionStorage.clear(); localStorage.removeItem('fleet-center-filters-v1:tester@example.invalid'); localStorage.removeItem('fleet-review-off'); } catch (_) { /* a clean start: page state is kept per tab */ }
      const r = await fetch('/fixtures/synthetic_overview.json', { cache: 'no-store' });
      fr.setData(await r.json());
      const first = fr.nextOverview();
      frappe.pages['fleet-center'].on_page_load($('#wrapper'));
      await first;
      await waitFor(() => $('.fc-tabs'), 8000, 'page render');
      st.textContent = 'page ready; modules: ' + fr.loaded.map(f => f.split('/').pop()).join(', ');
    } catch (e) { window.__results = ['FAIL boot - ' + (e && e.message || e)]; document.title = 'DONE 0/' + scenarios.length; st.textContent = 'boot failed: ' + (e && e.message); window.__done = true; return; }
    $('#run').addEventListener('click', () => fr.run());
    if (!/[?&]manual=1/.test(location.search)) await run();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
