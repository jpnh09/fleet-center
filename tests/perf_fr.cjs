'use strict';
// Performance budget check (RFC 0003 section 5): 1000 vehicles / 3000 reminders. De-identified synthetic data, generated outside the repo.
// Run: node tests/perf_fr.cjs [scratchDir]      exit code 1 if a budget is exceeded. Budgets: build < 100 ms, search < 50 ms.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const app = path.join(root, 'src', 'apps', 'fleet_bridge', 'fleet_bridge');
const jsDir = path.join(app, 'public', 'js', 'fleet_review');
const code = fs.readFileSync(path.join(app, 'fleet_bridge', 'page', 'fleet_center', 'fleet_center.js'), 'utf8');
const pick = (a, b) => { const i = code.indexOf(a), j = code.indexOf(b, i); return code.slice(i, j); };
const box = {frappe: {}, console};
vm.createContext(box);
vm.runInContext(pick('frappe.fleet_calendar = (() => {', 'frappe.pages["fleet-center"]'), box);
vm.runInContext(pick('  const sourceKind = ', '\n') + '\n this.sourceKind = sourceKind;', box);
const calendar = box.frappe.fleet_calendar, sourceKind = box.sourceKind;
const plate = require(path.join(jsDir, 'plate.js')), matrix = require(path.join(jsDir, 'matrix.js')), inventory = require(path.join(jsDir, 'inventory.js')), refresh = require(path.join(jsDir, 'refresh.js'));
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

const dir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'fr_perf_'));
fs.mkdirSync(dir, {recursive: true});
const file = path.join(dir, 'big_overview.json');
execFileSync(process.execPath, [path.join(__dirname, 'fixtures', 'make_synthetic_overview.cjs'), '--size', '1000', file], {stdio: 'pipe'});
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
console.log(`payload ${file}: ${data.assets.length} vehicles, ${data.reminders.length} reminders, ${(fs.statSync(file).size / 1e6).toFixed(2)} MB`);

const t = fn => { const s = process.hrtime.bigint(); const r = fn(); return [Number(process.hrtime.bigint() - s) / 1e6, r]; };
const med = a => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
const base = {calendar, sourceKind, window: 'all', showLow: true, onlyHigh: false, kind: ''};
const rows = [];
let failed = 0;
const report = (name, runs, budget) => {
  const first = runs[0], m = med(runs), over = budget != null && (first > budget || m > budget);
  if (over) failed++;
  rows.push(`${over ? 'OVER ' : 'ok   '} ${name.padEnd(46)} first ${first.toFixed(1).padStart(7)} ms   median ${m.toFixed(1).padStart(7)} ms   max ${Math.max(...runs).toFixed(1).padStart(7)} ms${budget != null ? `   (budget ${budget} ms)` : ''}`);
};
const N = 7;
const bench = (fn) => Array.from({length: N}, () => t(fn)[0]);

let model;
report('matrix.build (all 1000 vehicles)', bench(() => { model = matrix.build(data, base); }), 100);
report('matrix.build window=30', bench(() => matrix.build(data, {...base, window: 30})), 100);
report('plate.search 1 plate (suffix, 1000 vehicles)', bench(() => plate.search(data.assets, '0007')), 50);
report('plate.search 10 plates', bench(() => plate.search(data.assets, Array.from({length: 10}, (_, i) => 'zza-' + String(i * 37).padStart(4, '0')).join(', '))), 50);
report('plate.search 50 plates (token cap)', bench(() => plate.search(data.assets, Array.from({length: 50}, (_, i) => 'zza-' + String(i * 17).padStart(4, '0')).join(', '))), 50);
report('search -> assetIds -> build (the real query path)', bench(() => matrix.build(data, {...base, assetIds: new Set(plate.search(data.assets, 'zza-00, 0123').assets.map(a => a.id))})), 100);
report('inventory.nativeTableHtml (1000 rows, collapsed)', bench(() => inventory.nativeTableHtml(model, {}, esc)));
const open = model.rows.slice(0, 200).flatMap(r => ['驗車', '保險', '通行證'].map(c => r.id + '\t' + c));
report('inventory.nativeTableHtml (200 rows expanded)', bench(() => inventory.nativeTableHtml(model, {expanded: open}, esc)));
report('inventory.tableRows (Tabulator data, 1000 rows)', bench(() => inventory.tableRows(model)));
report('inventory.applyView (sort+filter)', bench(() => inventory.applyView(model, inventory.sanitizeInv({sort: {field: 'permit', dir: 'asc'}, filters: {plate: '12'}}))));
report('refresh.signature (whole payload)', bench(() => refresh.signature(data)));
const slot = {innerHTML: '', querySelector: () => null, contains: () => false, addEventListener() {}, removeEventListener() {}};
const ctx = {data, calendar, esc, sourceKind, inv: {}, plate, matrix, getState: () => ({query: '', kind: '', showLow: true}), persist() {}};
report('inventory.mount (native, incl. build + html)', bench(() => { ctx.inv = {}; inventory.destroy(slot); inventory.mount(slot, ctx); }));
report('inventory.update, unchanged data (signature skip)', Array.from({length: N}, () => t(() => inventory.update(slot, ctx))[0]));
console.log(rows.join('\n'));
console.log(failed ? `${failed} budget(s) exceeded` : 'all budgets met');
fs.rmSync(dir, {recursive: true, force: true});
process.exit(failed ? 1 : 0);
