'use strict';
// Deterministic generator for a de-identified dashboard.overview() payload (fake plates ZZA-0001 ..., fake data only).
//   node tests/fixtures/make_synthetic_overview.cjs                       -> writes tests/fixtures/synthetic_overview.json (~41 vehicles, ~120 reminders)
//   node tests/fixtures/make_synthetic_overview.cjs --size 1000 <out>     -> large variant for performance tests (3 reminders per vehicle); do NOT commit it
// today is fixed to 2026-12-21 so output never depends on the real clock.
const fs = require('node:fs');
const path = require('node:path');

const TODAY = '2026-12-21';
const day = n => { const d = new Date(Date.UTC(2026, 11, 21) + n * 86400000); return d.toISOString().slice(0, 10); };
const args = process.argv.slice(2);
let size = 40, out = path.join(__dirname, 'synthetic_overview.json');
for (let i = 0; i < args.length; i++) { if (args[i] === '--size') size = Number(args[++i]); else out = path.resolve(args[i]); }
if (!Number.isInteger(size) || size < 1) throw new Error('--size must be a positive integer');
let seed = 20261221;
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = a => a[Math.floor(rnd() * a.length)];
const num4 = n => String(n).padStart(4, '0');

const assets = [], reminders = [];
let recNo = 0;
const addAsset = (n, kind, priority, plate) => {
  const a = {id: `ZZ-ASSET-${num4(n)}`, plate: plate || `ZZA-${num4(n)}`, kind, status: kind === 'Truck' ? '營運中' : null, reminder_priority: priority, low_priority: priority === '低優先', native: false, archive_id: null, status_known: kind === 'Truck',
    priority_version: 'ZZ-V1', version: 'ZZ-V1',   // the fields the real desk page reads (detail view, priority/note saves)
    profile: {make: pick(['測試廠牌甲', '測試廠牌乙', '測試廠牌丙']), model: `型式${num4(n)}`, source_year: null, source: null, legacy_tags: [], general_note: '', reminders: [],
      historical_records: [], notes: [], review_notes: '測試資料（去識別化）。', record_counts: {reminders: 0, historical_records: 0, notes: 0}}};
  assets.push(a); return a;
};
// date: string | null | undefined; recorded defaults to the same date (no notification set).
const addRem = (asset, category, description, date, extra = {}) => {
  const recorded = extra.recorded !== undefined ? extra.recorded : date, effective = extra.effective !== undefined ? extra.effective : date;
  const valid = typeof effective === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(effective) && !isNaN(Date.parse(effective)) && new Date(effective + 'T00:00:00Z').toISOString().slice(0, 10) === effective;
  const r = {record_id: extra.record_id || `ZZ-REC-${String(++recNo).padStart(5, '0')}`, asset_id: asset.id, plate: asset.plate, category, description,
    recorded_due_date: recorded ?? null, effective_date: effective ?? null, days_remaining: valid ? Math.round((Date.parse(effective) - Date.parse(TODAY)) / 86400000) : null,
    date_type: extra.date_type || '原記錄提醒日', manual: extra.manual === true, reminder_priority: asset.reminder_priority, low_priority: asset.low_priority, notes: extra.notes || '', notification_at: extra.notification_at || null};
  reminders.push(r); asset.profile.reminders.push(r); return r;
};

// ---- hand-made edge cases (today = 2026-12-21) ----
const v = (n, kind, prio = '一般') => addAsset(n, kind, prio);
let a;
a = v(1, 'Truck', '高優先');   // yesterday / today / day 30 boundary
addRem(a, '驗車', '驗車（定期檢驗）', day(-1)); addRem(a, '保險', '強制險', day(0)); addRem(a, '通行證', '港區通行證 字第A0001號', day(30));
a = v(2, 'Truck');             // day 31 / 60 / 90
addRem(a, '驗車', '驗車（定期檢驗）', day(31)); addRem(a, '保險', '強制險', day(60)); addRem(a, '通行證', '港區通行證 字第A0002號', day(90));
a = v(3, 'Truck');             // three permits on one vehicle
addRem(a, '通行證', '港區通行證 字第P3001號', day(5)); addRem(a, '通行證', '道路通行證 字第P3002號', day(12)); addRem(a, '通行證', '臨時通行證 字第P3003號', day(40));
addRem(a, '驗車', '驗車（定期檢驗）', day(100)); addRem(a, '保險', '任意險', day(200));
a = v(4, 'Trailer');           // only undated reminders
addRem(a, '保險', '強制險', null); addRem(a, '驗車', '驗車（定期檢驗）', '', {recorded: ''});
a = v(5, 'Trailer');           // impossible / garbage dates
addRem(a, '驗車', '驗車（定期檢驗）', '2026-02-30'); addRem(a, '保險', '強制險', 'abc');
addRem(a, '通行證', '港區通行證 字第A0005號', day(10));
a = v(6, 'Passenger');         // no records at all
a = v(7, 'Truck');             // true duplicates: same name + same date, different record ids, no certificate numbers
addRem(a, '保險', '強制險', day(15)); addRem(a, '保險', '強制險', day(15)); addRem(a, '驗車', '驗車（定期檢驗）', day(45));
a = v(8, 'Truck');             // NOT duplicates: same name, same date, different certificate numbers
addRem(a, '通行證', '港區通行證 字第B1111號', day(20)); addRem(a, '通行證', '港區通行證 字第B2222號', day(20)); addRem(a, '保險', '強制險', day(70));
a = v(9, 'Passenger');         // other-category reminders
addRem(a, '其他提醒', '牌照稅', day(8)); addRem(a, '其他提醒', '燃料費', day(9)); addRem(a, '驗車', '驗車（定期檢驗）', day(25));
a = v(10, 'Truck');            // manual reminder + notification date different from the source date
addRem(a, '通行證', '港區通行證 字第M1000號', day(40), {effective: day(10), notification_at: day(10) + ' 08:30:00'});
addRem(a, '保險', '手動：續保確認', day(6), {manual: true, date_type: '提醒日期'});
addRem(a, '驗車', '驗車（定期檢驗）', day(-5));
a = v(11, 'Truck', '低優先'); // low-priority vehicle: everything hidden when showLow=false
addRem(a, '驗車', '驗車（定期檢驗）', day(3)); addRem(a, '保險', '強制險', day(4)); addRem(a, '其他提醒', '牌照稅', day(5));
a = v(12, 'Truck');            // dated + undated in the same cell (extra)
addRem(a, '保險', '強制險', day(9)); addRem(a, '保險', '任意險', null); addRem(a, '保險', '貨物險', 'not-a-date');
a = v(13, 'Trailer');          // the very same record id twice (must count once)
{ const r = addRem(a, '驗車', '驗車（定期檢驗）', day(2), {record_id: 'ZZ-REC-DUP-1'}); reminders.push({...r}); }
a = v(14, 'Truck');            // outside-permission record + company-level record live in the payload but must not leak
addRem(a, '驗車', '驗車（定期檢驗）', day(14));
reminders.push({record_id: 'ZZ-REC-OUT-1', asset_id: 'ZZ-ASSET-9999', plate: 'ZZA-9999', category: '保險', description: '強制險', recorded_due_date: day(3), effective_date: day(3), days_remaining: 3,
  date_type: '原記錄提醒日', manual: false, reminder_priority: '一般', low_priority: false, notes: '', notification_at: null});
reminders.push({record_id: 'ZZ-REC-CO-1', asset_id: null, plate: '', category: '保險', description: '公司層級保單', recorded_due_date: day(20), effective_date: day(20), days_remaining: 20,
  date_type: '原記錄提醒日', manual: true, reminder_priority: '一般', low_priority: false, notes: '', notification_at: null});
a = v(15, 'Truck');            // two master records sharing one plate: join by asset id, not plate
addRem(a, '驗車', '驗車（定期檢驗）', day(1)); addRem(a, '通行證', '港區通行證 字第S1500號', day(33));
const twin = addAsset(41, 'Truck', '一般', 'ZZA-0015');
addRem(twin, '驗車', '驗車（定期檢驗）', day(80)); addRem(twin, '保險', '強制險', day(-3));
a = v(16, 'Truck', '高優先');  // a notice-only 'start date' record and a source-says-N/A record
addRem(a, '通行證', '港區通行證 開始日 字第S1600號', day(7), {date_type: '開始日'}); addRem(a, '保險', '強制險（不適用）', null, {date_type: '不適用'});
a = v(17, 'Truck');            // full-width / mixed-case plate-like descriptions and a cert given as 證號 / No.
addRem(a, '通行證', '港區通行證　證號：Ｃ１７００　', day(18)); addRem(a, '通行證', '港區通行證 證號 c-1700', day(18));
addRem(a, '保險', '強制險', day(300));
a = v(18, 'Truck');            // same name, same cert number, same date -> true duplicates with certs
addRem(a, '通行證', '道路通行證 No. D1800', day(22)); addRem(a, '通行證', '道路通行證 NO.D-1800', day(22));

// ---- deterministic filler up to `size` vehicles and `size * 3` reminders ----
const kinds = ['Truck', 'Trailer', 'Passenger'], prios = ['高優先', '一般', '一般', '一般', '低優先'];
const targetV = Math.max(size, assets.length), targetR = Math.max(size * 3, reminders.length);
for (let n = 19; n <= 40 || assets.length < targetV; n++) {
  if (n === 41) continue;                         // reserved for the plate twin
  if (assets.length >= targetV) break;
  v(n, pick(kinds), pick(prios));
}
const cats = ['驗車', '保險', '通行證', '通行證', '其他提醒'], pool = assets.filter(x => x.id !== 'ZZ-ASSET-0006' && Number(x.id.slice(-4)) >= 19 || x.id === 'ZZ-ASSET-0041');
let guard = 0;
while (reminders.length < targetR && guard++ < targetR * 5) {
  const x = pick(pool), cat = pick(cats), off = Math.floor(rnd() * 190) - 40, no = `${pick(['E', 'F', 'G'])}${num4(Math.floor(rnd() * 9999))}`;
  const desc = cat === '通行證' ? `港區通行證 字第${no}號` : cat === '驗車' ? '驗車（定期檢驗）' : cat === '保險' ? pick(['強制險', '任意險', '貨物險']) : pick(['牌照稅', '燃料費']);
  if (['驗車', '保險'].includes(cat) && x.profile.reminders.some(r => r.category === cat && r.description === desc)) continue;   // keep filler duplicate-free
  addRem(x, cat, desc, rnd() < 0.04 ? null : day(off));
}

// same shape as fleet_bridge.dashboard.overview() so the real page can render it (counts.kinds, past_dates, next_30_days ...)
const due = reminders.map(r => r.days_remaining).filter(d => d !== null && d !== undefined);
const kindCount = {}; assets.forEach(a => { kindCount[a.kind] = (kindCount[a.kind] || 0) + 1; });
const payload = {today: TODAY, as_of: `${TODAY} 08:00:00`, company: '測試公司（去識別化）', assets, reminders,
  counts: {assets: assets.length, kinds: kindCount, reminders: reminders.length, past_dates: due.filter(d => d < 0).length,
    next_30_days: due.filter(d => d >= 0 && d <= 30).length, next_90_days: due.filter(d => d >= 0 && d <= 90).length, records: 0,
    vehicles: assets.length},
  notice: '測試資料：全部為去識別化的假資料（ZZA-nnnn），僅供自動化測試與畫面驗證。'};
fs.writeFileSync(out, JSON.stringify(payload, null, 1) + '\n');
console.log(`wrote ${out}: ${assets.length} vehicles, ${reminders.length} reminders`);
