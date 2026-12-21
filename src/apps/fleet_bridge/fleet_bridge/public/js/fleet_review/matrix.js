// fleet-review: certificate expiry matrix model (pure, no DOM). Contract: docs/fleet-review/ARCHITECTURE.md, rules: RFC 0003.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { const f = (root.frappe = root.frappe || {}); f.fleet_review = f.fleet_review || {}; f.fleet_review[api.name] = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const CATEGORIES = ['驗車', '保險', '通行證'];
  const SOON_DAYS = 30;                                   // 'soon' = today .. day 30 (inclusive); day 31 is 'ok'
  const DASH = '\\-\\u2010-\\u2015\\u2212';
  const isBlank = v => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
  const nfkc = v => String(v ?? '').normalize('NFKC').toUpperCase();

  // ---- certificate numbers -------------------------------------------------------------------------------------
  // Conservative extraction, applied to NFKC upper-cased descriptions. A number counts only if it contains a digit:
  //   1. 字第<alnum/-> 號      e.g. 北字第A1234號  -> A1234
  //   2. 證號 / 證字號 / 許可證號 / 編號 / 號碼 / 保單號(碼) followed by [:] and <alnum/-> (>= 3 chars)
  //   3. NO. / NO: / NO <x> / #<x>  followed by <alnum/-> (>= 3 chars)
  // Hyphens are dropped from the extracted value (A-123 == A123). Anything else is "no certificate number".
  const CERT_RES = [
    () => new RegExp(`字第\\s*([A-Z0-9][A-Z0-9${DASH}]*)\\s*號`, 'g'),
    () => new RegExp(`(?:許可證號|保單號碼|保單號|證字號|證號|編號|號碼)\\s*(?:[:#]\\s*)?([A-Z0-9][A-Z0-9${DASH}]{2,})`, 'g'),   // no adjacent \\s* quantifiers (quadratic backtracking on long blanks)
    () => new RegExp(`(?:\\bNO(?:\\.|:|\\s)|#)\\s*(?::\\s*)?([A-Z0-9][A-Z0-9${DASH}]{2,})`, 'g'),
  ];
  const certValue = s => s.replace(new RegExp(`[${DASH}]`, 'g'), '');
  function extractCertNumbers(text) {
    const s = nfkc(text), out = new Set();
    CERT_RES.forEach(mk => { for (const m of s.matchAll(mk())) if (/\d/.test(m[1])) out.add(certValue(m[1])); });
    return [...out];
  }
  // Item name for duplicate comparison: certificate-number tokens, whitespace and punctuation removed, so two permits that
  // differ only by certificate number still share a name (and are then excluded by the certificate-number rule).
  function normalizeItemName(str) {
    let s = nfkc(str);
    CERT_RES.forEach(mk => { s = s.replace(mk(), m => (/\d/.test(m) ? '' : m)); });
    return s.replace(new RegExp(`[\\s\\u3000.,，。、;；:：·・'"“”‘’「」『』()（）\\[\\]【】<>《》_/\\\\|!?！？*#${DASH}]`, 'g'), '');
  }

  // ---- dates ---------------------------------------------------------------------------------------------------
  const relText = (days, kind) => days === 0 ? '今天' : days === 1 ? '明天' : days > 0 ? `${days} 天後` : kind === '到期日' ? `已過期 ${-days} 天` : `已過 ${-days} 天`;
  // days = source date minus server today. Returns {state, rel}. Describes the date only; it never says a certificate is invalid.
  function dateState(days, kindLabel) {
    if (typeof days !== 'number' || !Number.isFinite(days)) return {state: 'undated', rel: ''};
    return {state: days < 0 ? 'overdue' : days <= SOON_DAYS ? 'soon' : 'ok', rel: relText(days, kindLabel)};
  }
  // Local copy of fleet_center.js sourceKind (used only when the caller injects none; a test asserts it stays equal).
  const fallbackSourceKind = r => r.manual ? '提醒日期' : r.category === '驗車' ? '定檢日' : r.date_type === '開始日' ? '開始日' : ['保險', '通行證'].includes(r.category) ? '到期日' : '記錄日';
  const DATED = {ok: 1, soon: 1, overdue: 1};
  const isNa = r => r.na === true || r.not_applicable === true || r.date_type === '不適用';   // only when the source says so
  const prioRank = p => ({'高優先': 0, '一般': 1, '低優先': 2}[p] ?? 1);
  const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;

  function normWindow(w) {
    if (w === 'past' || w === 'all') return w;
    const n = typeof w === 'string' && /^\d+$/.test(w) ? Number(w) : w;
    return Number.isInteger(n) && n >= 0 && n <= 3650 ? n : 'all';
  }

  function build(data, opts) {
    data = data || {}; opts = opts || {};
    const cal = opts.calendar || (typeof globalThis !== 'undefined' && globalThis.frappe && globalThis.frappe.fleet_calendar);
    if (!cal || !cal.parseDate || !cal.dayDiff || !cal.dayLabel) throw new Error('matrix.build: opts.calendar (frappe.fleet_calendar) is required');
    // per-build memo: the same few hundred dates repeat across thousands of records
    const memo = new Map(), dayOf = d => { let m = memo.get(d); if (!m) memo.set(d, m = {ok: cal.parseDate(d) !== null, days: null, label: ''}); return m; };
    const sk = typeof opts.sourceKind === 'function' ? opts.sourceKind : fallbackSourceKind;
    const today = cal.parseDate(data.today) ? data.today : null;       // server date only; never the browser clock
    const win = normWindow(opts.window), showLow = opts.showLow !== false, onlyHigh = opts.onlyHigh === true;
    const kindFilter = opts.kind || '', idSet = opts.assetIds ? new Set(opts.assetIds) : null;
    const categories = Array.isArray(opts.categories) ? CATEGORIES.filter(c => opts.categories.includes(c)) : CATEGORIES.slice();
    const notes = [];

    // 1. vehicles: de-duplicated by asset id, only what the server already returned (permission scope) and the filters allow.
    const scope = new Map();
    (Array.isArray(data.assets) ? data.assets : []).forEach(a => {
      if (!a || isBlank(a.id) || scope.has(a.id)) return;
      if (idSet && !idSet.has(a.id)) return;
      if (kindFilter && a.kind !== kindFilter) return;
      const priority = a.reminder_priority || '一般';
      scope.set(a.id, {asset: a, priority, low: a.low_priority === true || priority === '低優先', cats: {}, hidden: {}, any: false});
    });

    // 2. records: join by asset id (never plate), de-duplicate by record id, split by category and visibility.
    const seen = new Set();
    let anon = 0, unlinked = 0, dupIds = 0, other = 0, hiddenLow = 0, hiddenOther = 0, skippedCat = 0, visible = 0, badToday = 0, naCount = 0;
    (Array.isArray(data.reminders) ? data.reminders : []).forEach(r => {
      if (!r) return;
      if (r.admin === true || r.asset_id === 'ADMIN') return;           // PR #11 company-level items: not vehicles, not counted anywhere
      if (isBlank(r.asset_id)) { unlinked++; return; }                  // company-level items are never spread to vehicles
      const s = scope.get(r.asset_id);
      if (!s) return;                                                     // outside the permitted / filtered scope: invisible
      const rid = isBlank(r.record_id) ? `anon:${++anon}` : String(r.record_id);
      if (seen.has(rid)) { dupIds++; return; }
      seen.add(rid);
      s.any = true;
      const cat = r.category;
      if (!CATEGORIES.includes(cat)) { other++; return; }
      if (!categories.includes(cat)) { skippedCat++; return; }
      const priority = r.reminder_priority || s.asset.reminder_priority || '一般';
      const low = priority === '低優先' || r.low_priority === true;
      if ((!showLow && low) || (onlyHigh && priority !== '高優先')) {
        (s.hidden[cat] = s.hidden[cat] || {low: 0, other: 0})[low ? 'low' : 'other']++;
        if (low) hiddenLow++; else hiddenOther++;
        return;
      }
      visible++;
      (s.cats[cat] = s.cats[cat] || []).push(interpret(r, rid, priority));
    });

    function interpret(r, rid, priority) {
      const eff = r.effective_date, rec = r.recorded_due_date;
      const raw = !isBlank(eff) ? eff : rec;
      let dateKind = sk(r);
      if (!r.manual) dateKind = isBlank(rec) ? '顯示日期' : (!isBlank(eff) && eff !== rec) ? '提醒日期' : dateKind;
      const o = {recordId: rid, description: r.description ?? '', date: null, dateKind, state: 'undated', days: null, rel: '', notes: r.notes ?? '',
        manual: r.manual === true, priority, source: r.manual ? '手動新增' : '原記錄', recordedDate: isBlank(rec) ? null : String(rec), dup: false, hit: false};
      if (isNa(r)) { o.state = 'na'; naCount++; return o; }
      if (isBlank(raw)) return o;
      const dm = dayOf(raw);
      if (!dm.ok) { o.state = 'invalid'; return o; }
      o.date = raw;
      if (!today) { o.state = 'invalid'; badToday++; return o; }
      if (dm.days === null) dm.days = cal.dayDiff(today, raw);
      o.days = dm.days;
      Object.assign(o, dateState(o.days, dateKind));
      o.hit = hitOf(o.state, o.days);
      return o;
    }

    const rank = r => DATED[r.state] ? 0 : r.state === 'na' ? 1 : r.state === 'undated' ? 2 : 3;
    const recSort = (a, b) => rank(a) - rank(b) || cmp(a.date || '', b.date || '') || prioRank(a.priority) - prioRank(b.priority) || cmp(a.description, b.description) || cmp(a.recordId, b.recordId);
    // Window rule: numeric N = 0 <= days <= N (today .. day N); overdue (days < 0) is NOT inside a numeric window, it is its own
    // independent window 'past' (days < 0); 'all' = any valid date. Evaluated per record (a cell hits if ANY record hits).
    function hitOf(state, days) { return !!DATED[state] && typeof days === 'number' && (win === 'all' || (win === 'past' ? days < 0 : days >= 0 && days <= win)); }

    function makeCell(recs, hid) {
      const hidden = hid ? hid.low + hid.other : 0;
      const base = {state: 'none', label: '未見紀錄', date: null, dateKind: '', rel: '', days: null, hit: false, extra: 0, records: [], hidden};
      if (!recs || !recs.length) {
        if (!hidden) return base;
        const label = hid.other === 0 ? `已隱藏 ${hidden} 筆低優先` : hid.low === 0 ? `已隱藏 ${hidden} 筆（僅看高優先）` : `已隱藏 ${hidden} 筆`;
        return {...base, state: 'hiddenLow', label};
      }
      const sorted = recs.slice().sort(recSort), p = sorted[0], cell = {...base, records: sorted, extra: sorted.length - 1};
      if (DATED[p.state]) {
        Object.assign(cell, {state: p.state, date: p.date, dateKind: p.dateKind, rel: p.rel, days: p.days, hit: sorted.some(x => x.hit),
          label: `${dayOf(p.date).label || (dayOf(p.date).label = cal.dayLabel(p.date))} · ${p.rel}`});
      } else if (sorted.every(x => x.state === 'na')) Object.assign(cell, {state: 'na', label: '不適用', dateKind: p.dateKind});
      else if (sorted.some(x => x.state === 'undated')) Object.assign(cell, {state: 'undated', label: '缺日期', dateKind: p.dateKind});
      else if (sorted.some(x => x.state === 'invalid')) Object.assign(cell, {state: 'invalid', label: '日期異常', dateKind: p.dateKind});
      else Object.assign(cell, {state: 'na', label: '不適用'});
      return cell;
    }

    // 3. rows, review list
    const rows = [], review = [];
    const sum = {vehicles: 0, vehiclesInWindow: 0, records: visible, overdue: 0, undated: 0, invalid: 0, noRecord: 0, review: 0, hiddenLow, otherCategoryRecords: other};
    scope.forEach((s, id) => {
      const a = s.asset, plate = String(a.plate ?? '');
      const cells = {}, flagged = [];
      let sortDate = null, hitDate = null, inWindow = false;
      categories.forEach(cat => {
        const cell = cells[cat] = makeCell(s.cats[cat], s.hidden[cat]);
        if (cell.hit) inWindow = true;
        if (cell.date && (sortDate === null || cell.date < sortDate)) sortDate = cell.date;
        cell.records.forEach(x => { if (x.hit && (hitDate === null || x.date < hitDate)) hitDate = x.date; });   // earliest date among records inside the window
        cell.records.forEach(x => { if (x.state === 'overdue') sum.overdue++; else if (x.state === 'undated') sum.undated++; else if (x.state === 'invalid') sum.invalid++; });
        const blank = cell.records.filter(x => x.state === 'undated'), bad = cell.records.filter(x => x.state === 'invalid');
        const item = (kind, list, text) => flagged.push({kind, id: `${kind}:${id}:${cat}`, assetId: id, plate, category: cat, recordIds: list.map(x => x.recordId), message: `${plate} ${cat}：${list.length} 筆${text}`});
        if (blank.length) item('missing_date', blank, '缺日期（提醒日期空白，需另行核對）');
        if (bad.length) item('invalid_date', bad, '日期無法判讀（格式錯誤或不存在的日期）');
        dupGroups(cell.records).forEach(g => {
          g.forEach(x => { x.dup = true; });
          flagged.push({kind: 'possible_duplicate', id: `possible_duplicate:${id}:${cat}:${g[0].date}:${g.map(x => x.recordId).join('+')}`, assetId: id, plate, category: cat,
            recordIds: g.map(x => x.recordId), message: `${plate} ${cat}：${g.length} 筆同名稱、同日期（${g[0].date}），疑似重複；原始紀錄均保留，請人工核對`});
        });
      });
      if (!s.any) flagged.push({kind: 'no_record', id: `no_record:${id}`, assetId: id, plate, category: '', recordIds: [], message: `${plate}：未見任何提醒紀錄`});
      if (!s.any) sum.noRecord++;
      flagged.forEach(f => review.push(f));
      if (inWindow) sum.vehiclesInWindow++;
      rows.push({id, plate, kind: a.kind ?? '', priority: s.priority, low: s.low, cells, reviewCount: flagged.length, inWindow, sortDate: hitDate !== null ? hitDate : sortDate});
    });
    rows.sort((a, b) => (b.inWindow - a.inWindow) || (a.sortDate === null) - (b.sortDate === null) || cmp(a.sortDate || '', b.sortDate || '') || cmp(a.plate, b.plate) || cmp(a.id, b.id));
    const kindOrder = {missing_date: 0, invalid_date: 1, possible_duplicate: 2, no_record: 3};
    review.sort((a, b) => cmp(a.plate, b.plate) || cmp(a.assetId, b.assetId) || cmp(a.category, b.category) || kindOrder[a.kind] - kindOrder[b.kind] || cmp(a.id, b.id));
    sum.vehicles = rows.length; sum.review = review.length; sum.na = naCount;
    sum.hiddenOther = hiddenOther; sum.unlinkedRecords = unlinked; sum.duplicateRecordIds = dupIds;

    // 4. honest coverage
    if (hiddenLow) notes.push(`已隱藏 ${hiddenLow} 筆低優先提醒，未列入表內格子與統計；開啟「顯示低優先」可一併核對。`);
    if (hiddenOther) notes.push(`僅看高優先：另有 ${hiddenOther} 筆非高優先提醒未顯示。`);
    if (other) notes.push(`另有 ${other} 筆「其他提醒」不屬驗車／保險／通行證三欄，留在原提醒清單，不列入本表。`);
    if (skippedCat) notes.push(`有 ${skippedCat} 筆提醒屬未選取的欄位，未列入。`);
    if (unlinked) notes.push(`有 ${unlinked} 筆提醒未綁定車籍主檔（公司層級），不分攤到各車，未列入。`);
    if (dupIds) notes.push(`有 ${dupIds} 筆重複的紀錄編號，只計算一次。`);
    if (!today || badToday) notes.push('缺少或無法判讀伺服器日期，無法計算天數，日期一律標為無法判讀。');
    if (data.truncated === true || (data.counts && data.counts.truncated === true)) notes.push('來源資料已被截斷，本表可能不完整，請另案確認後端範圍。');
    const complete = notes.length === 0;
    const notExpiry = rows.some(r => categories.some(c => r.cells[c].records.some(x => x.dateKind === '提醒日期' || x.dateKind === '顯示日期')));
    if (notExpiry) notes.push('部分日期為提醒日期或顯示日期，並非證件到期日；本表只呈現日期，不判斷證件是否有效。');

    return {today, window: win, categories, rows, summary: sum, review, coverage: {complete, notes}};
  }

  // Possible duplicates inside one cell: same normalised item name, same valid date, different record id (ids are already
  // unique). Certificate-number rule (conservative, order independent): a group NEVER contains two records that both carry known
  // certificate numbers sharing none. Records with numbers form clusters only with records sharing a number (a cluster whose
  // members are not pairwise compatible is broken into compatible pairs). An un-numbered record cannot bridge clusters: it is
  // flagged against EACH numbered cluster separately (one group per cluster, so it may appear in several groups, never joining
  // A111 with B222); with no numbered cluster, un-numbered records group among themselves. All records are kept.
  function dupGroups(records) {
    if (records.length < 2) return [];
    const buckets = new Map();
    records.forEach(r => {
      if (!DATED[r.state]) return;                                          // needs a valid, non-empty date
      const name = normalizeItemName(r.description);
      if (!name) return;
      const key = `${name}\u0000${r.date}`;
      (buckets.get(key) || buckets.set(key, []).get(key)).push(r);
    });
    const byId = (a, b) => cmp(a.recordId, b.recordId), out = [];
    buckets.forEach(list => {
      if (list.length < 2) return;
      const items = list.map(r => ({r, c: extractCertNumbers(r.description)}));
      const numbered = items.filter(x => x.c.length), plain = items.filter(x => !x.c.length).map(x => x.r);
      const share = (a, b) => a.c.some(c => b.c.includes(c));
      const parent = numbered.map((_, i) => i), find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
      for (let i = 0; i < numbered.length; i++) for (let j = i + 1; j < numbered.length; j++) if (share(numbered[i], numbered[j])) parent[find(i)] = find(j);
      const comps = new Map();
      numbered.forEach((x, i) => { const k = find(i); (comps.get(k) || comps.set(k, []).get(k)).push(x); });
      const clusters = [];
      comps.forEach(c => {
        const clique = c.every((a, i) => c.every((b, j) => i >= j || share(a, b)));
        if (clique) clusters.push(c.map(x => x.r));
        else for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) if (share(c[i], c[j])) clusters.push([c[i].r, c[j].r]);
      });
      if (!clusters.length) { if (plain.length >= 2) out.push(plain.slice().sort(byId)); return; }
      clusters.forEach(cl => { const g = cl.concat(plain); if (g.length >= 2) out.push(g.sort(byId)); });
    });
    return out.sort((a, b) => cmp(a.map(x => x.recordId).join('+'), b.map(x => x.recordId).join('+')));
  }

  return {name: 'matrix', CATEGORIES, SOON_DAYS, build, dateState, normalizeItemName, extractCertNumbers};
});
