// Screenshot driver for the PR documentation: http://127.0.0.1:8765/?manual=1&shot=<name>   (read-only; synthetic data)
(() => {
  const name = new URLSearchParams(location.search).get('shot');
  if (!name) return;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(50); } return null; };
  const byText = (sel, text) => [...document.querySelectorAll(sel)].find(b => b.textContent.trim() === text);
  const setSearch = v => { const box = document.querySelector('.fc-toolbar input[type=search]'); box.value = v; box.dispatchEvent(new Event('input', {bubbles: true})); };
  window.addEventListener('load', async () => {
    try {
      sessionStorage.clear(); try { localStorage.clear(); } catch (_) {}
      await until(() => document.querySelector('.fc-tabs'));
      const tab = v => document.querySelector(`.fc-tabs [data-view="${v}"]`).click();
      if (name === 'search') { setSearch('ｚｚａ0001， 0005 zza-0010 nope-9'); }
      else if (name === 'favourites') {
        tab('reminders'); await sleep(200);
        byText('.fc-chip-btn', '30 天內').click(); await sleep(100);
        document.querySelector('.fr-filter-slot button').click(); await sleep(100);
        const inp = document.querySelector('.fr-filter-slot input'); if (inp) { inp.value = '30 天內・高優先'; inp.dispatchEvent(new Event('input', {bubbles: true})); inp.form ? inp.form.requestSubmit() : inp.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true})); }
      } else {
        tab('inventory'); await until(() => document.querySelector('.tabulator-row, .fc-table tbody tr'));
        if (name === 'inventory30') { byText('button', '30 天').click(); }
        if (name === 'expand') {
          const btn = [...document.querySelectorAll('button[aria-expanded="false"]')].find(b => /另 2|\+2|2 筆|共 3/.test(b.textContent)) || document.querySelector('button[aria-expanded="false"]');
          btn && btn.click();
        }
        if (name === 'review') { document.querySelector('.fr-review, [data-fr-review], .fr-panel-review')?.scrollIntoView(); const h = [...document.querySelectorAll('h3,h4,summary,div')].find(e => e.textContent.trim().startsWith('待核對') && e.children.length < 3); h && h.scrollIntoView(); }
        if (name === 'stale') { window.__fr.setFail(true); window.__fr.triggerRealtime('fleet_reminders_changed'); }
      }
      if (name === 'stale') { tab('assets'); window.__fr.setFail(true); window.__fr.triggerRealtime('fleet_reminders_changed'); }
      await sleep(1500); document.title = 'SHOT ' + name;
    } catch (e) { document.title = 'SHOTFAIL ' + e.message; }
  });
})();
