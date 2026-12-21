'use strict';
// P3 regression: line-ending rules must cover JSON, LICENSE and SHA256SUMS, and the checked-out bytes must hash like the lockfile says.
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const root = path.join(__dirname, '..');
const vendor = path.join(root, 'src', 'apps', 'fleet_bridge', 'fleet_bridge', 'public', 'vendor', 'tabulator');
let passed = 0; const run = (name, fn) => { try { fn(); passed++; console.log('PASS ' + name); } catch (e) { console.log('FAIL ' + name + '\n' + (e.stack || e)); process.exitCode = 1; } };
const attrs = fs.readFileSync(path.join(root, '.gitattributes'), 'utf8');
run('.gitattributes has explicit LF rules for json, LICENSE, SHA256SUMS and VENDOR.md', () => {
  for (const pat of [/^\*\.json\s+text\s+eol=lf/m, /^LICENSE\s+text\s+eol=lf/m, /^SHA256SUMS\s+text\s+eol=lf/m, /^VENDOR\.md\s+text\s+eol=lf/m, /^\*\.js\s+text\s+eol=lf/m, /^\*\.cjs\s+text\s+eol=lf/m]) assert.match(attrs, pat, String(pat));
});
run('git reports eol=lf for fixtures, LICENSE, SHA256SUMS and the vendored library', () => {
  const files = ['tests/fixtures/synthetic_overview.json', 'src/apps/fleet_bridge/fleet_bridge/public/vendor/tabulator/LICENSE', 'src/apps/fleet_bridge/fleet_bridge/public/vendor/tabulator/SHA256SUMS', 'src/apps/fleet_bridge/fleet_bridge/public/vendor/tabulator/tabulator.min.js', 'src/apps/fleet_bridge/fleet_bridge/public/vendor/tabulator/tabulator.min.css', 'tests/test_fr_eol.cjs'];
  let out; try { out = cp.execFileSync('git', ['check-attr', 'eol', '--', ...files], {cwd: root, encoding: 'utf8'}); } catch (e) { console.log('  (git not available, attribute check skipped)'); return; }
  for (const f of files) assert.match(out, new RegExp(f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ': eol: lf'), f + '\n' + out);
});
run('no CR bytes in text files whose bytes are hashed or parsed (json, LICENSE, SHA256SUMS, vendored js/css)', () => {
  const list = [path.join(vendor, 'LICENSE'), path.join(vendor, 'SHA256SUMS'), path.join(vendor, 'VENDOR.md'), path.join(vendor, 'tabulator.min.js'), path.join(vendor, 'tabulator.min.css')];
  for (const f of fs.readdirSync(path.join(root, 'tests', 'fixtures'))) if (f.endsWith('.json')) list.push(path.join(root, 'tests', 'fixtures', f));
  for (const f of list) assert.ok(!fs.readFileSync(f).includes(13), 'CR found in ' + path.relative(root, f));
});
run('SHA256SUMS lines match the shipped bytes (hash is eol-sensitive)', () => {
  const lines = fs.readFileSync(path.join(vendor, 'SHA256SUMS'), 'utf8').split('\n').filter(Boolean);
  assert.ok(lines.length >= 3);
  for (const l of lines) { const m = /^([0-9a-f]{64}) \*?(.+)$/.exec(l); assert.ok(m, l); assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(vendor, m[2]))).digest('hex'), m[1], m[2]); }
});
console.log(`${passed} tests passed`);
