// STUB — replaced by its owner (see docs/fleet-review/ARCHITECTURE.md)
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { const f = (root.frappe = root.frappe || {}); f.fleet_review = f.fleet_review || {}; f.fleet_review[api.name] = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  return { name: 'plate', filterAssets: (assets, q) => { const s = String(q || '').trim().toLocaleLowerCase(); return assets.filter(a => !s || [a.plate, a.profile.make, a.profile.model, ...a.profile.legacy_tags].join(' ').toLocaleLowerCase().includes(s)); } };
});
