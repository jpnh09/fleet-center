// Smart plate search (fleet-review phase 1). Pure, DOM-free; see docs/fleet-review/ARCHITECTURE.md.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { const f = (root.frappe = root.frappe || {}); f.fleet_review = f.fleet_review || {}; f.fleet_review[api.name] = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  // whitespace (incl. NBSP / ideographic), every dash-like char, dots, middots, underscores, soft hyphen
  const STRIP = /[\s\u00A0\u3000\u00AD\u058A\u05BE\u1806\u2010-\u2015\u2043\u2212\u207B\u208B\u2E3A\u2E3B\uFE58\uFE63\uFF0D\-._\u00B7\u2022\u2027\u30FB\uFF65\u2219\u22C5\uFF0E\u3002\uFF3F]+/g;
  const SPLIT = /[\s\u00A0\u3000,，、;；\n\r]+/;
  const HARD = /[,，、;；\n\r]/;   // separators that always mean "several plates"
  const RANK = { exact: 0, prefix: 1, suffix: 2, contains: 3, text: 4 };
  // Bounds so a pasted/tampered query can never freeze the page (cost is tokens x vehicles): measured 100 tokens = 67 ms on 3000 vehicles.
  const MAX_QUERY = 1000, MAX_TOKENS = 50;

  function normalize(str) {
    return String(str == null ? '' : str).normalize('NFKC').toUpperCase().replace(STRIP, '');
  }

  function parseQuery(str) {
    let s = String(str == null ? '' : str), truncated = false;
    if (s.length > MAX_QUERY) { s = s.slice(0, MAX_QUERY); truncated = true; }
    const tokens = [], groups = [];   // groups = whitespace-separated runs between hard separators
    outer: for (const seg of s.split(HARD)) {
      const g = [];
      for (const raw of seg.split(SPLIT)) {
        if (!raw) continue;
        const norm = normalize(raw);
        if (!norm) continue;
        if (tokens.length >= MAX_TOKENS) { truncated = true; if (g.length) groups.push(g); break outer; }
        const t = { raw, norm }; g.push(t); tokens.push(t);
      }
      if (g.length) groups.push(g);
    }
    return { tokens, groups, text: s.trim(), whole: normalize(s), hard: HARD.test(s), truncated };
  }

  const cache = new WeakMap();   // asset object -> {sig, n, hay}
  function entry(a, textOf) {
    const p = a.profile || {}, tags = p.legacy_tags || [];
    const sig = a.plate + '\u0001' + p.make + '\u0001' + p.model + '\u0001' + tags.length;
    let e = textOf ? null : cache.get(a);
    if (!e || e.sig !== sig) {
      const hay = textOf ? String(textOf(a) ?? '') : [a.plate, p.make, p.model, ...tags].join(' ');
      e = { sig, n: normalize(a.plate), hay: hay.toLocaleLowerCase() };
      if (!textOf) cache.set(a, e);
    }
    return e;
  }

  function plateKind(n, t) {
    if (!n) return null;
    if (n === t) return 'exact';
    if (n.startsWith(t)) return 'prefix';
    if (n.endsWith(t)) return 'suffix';
    return n.includes(t) ? 'contains' : null;
  }

  function search(assets, query, opts) {
    const list = Array.isArray(assets) ? assets : [];
    const textOf = opts && opts.textOf;
    const parsed = parseQuery(query);
    if (!parsed.text) return { assets: list.slice(), matchKind: {}, tokens: [], unmatched: [], query: '', truncated: false };
    const ents = list.map(a => entry(a, textOf));
    // "ABC 1234" typed with a space inside one plate: a whitespace-only run whose joined form hits a plate is one plate
    const tokens = [];
    for (const g of parsed.groups) {
      const joined = g.map(t => t.norm).join('');
      if (g.length > 1 && ents.some(e => e.n && e.n.includes(joined))) tokens.push({ raw: g.map(t => t.raw).join(' '), norm: joined });
      else tokens.push(...g);
    }
    const matchKind = {}, out = [], seen = new Set(), res = [];
    const take = (i, kind) => {
      const id = list[i].id;
      if (!seen.has(id)) { seen.add(id); out.push(list[i]); matchKind[id] = kind; }
      else if (RANK[kind] < RANK[matchKind[id]]) matchKind[id] = kind;
    };
    for (const t of tokens) {
      const low = t.raw.toLocaleLowerCase(), hits = [];
      ents.forEach((e, i) => {
        const k = plateKind(e.n, t.norm) || (e.hay.includes(low) ? 'text' : null);
        if (k) hits.push([RANK[k], i, k]);
      });
      hits.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      let best = null;
      for (const [, i, k] of hits) { take(i, k); if (!best) best = k; }
      res.push({ raw: t.raw, norm: t.norm, ids: hits.map(h => list[h[1]].id), kind: best });
    }
    // legacy whole-string text match (e.g. "Hino 700", or a query made only of separators such as "-")
    const lowAll = parsed.text.toLocaleLowerCase();
    if (tokens.length !== 1 || tokens[0].raw.toLocaleLowerCase() !== lowAll)
      ents.forEach((e, i) => { if (e.hay.includes(lowAll)) take(i, 'text'); });
    const unmatched = res.filter(t => !t.ids.length).map(t => t.raw);
    if (!tokens.length && !out.length) unmatched.push(parsed.text);
    return { assets: out, matchKind, tokens: res, unmatched, query: parsed.text, truncated: parsed.truncated };
  }

  const filterAssets = (assets, query) => search(assets, query).assets;

  function hintHtml(result, esc) {
    if (!result || !result.query) return '';
    const e = esc || (v => String(v));
    const n = result.assets.length;
    const miss = result.unmatched.length ? `；未找到：${result.unmatched.map(e).join('、')}` : '';
    const cut = result.truncated ? `；查詢過長，只比對前 ${MAX_TOKENS} 組／${MAX_QUERY} 字` : '';
    return `<div class="fc-muted">${n} 筆符合${miss}${cut}</div>`;
  }

  return { name: 'plate', normalize, parseQuery, search, filterAssets, hintHtml };
});
