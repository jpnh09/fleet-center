// STUB — replaced by its owner (see docs/fleet-review/ARCHITECTURE.md)
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { const f = (root.frappe = root.frappe || {}); f.fleet_review = f.fleet_review || {}; f.fleet_review[api.name] = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  return { name: 'inventory', mount(slot) { slot.innerHTML = '<div class="fc-empty">盤點表建置中。</div>'; }, update() {}, destroy() {} };
});
