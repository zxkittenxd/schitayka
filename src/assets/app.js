/* Считайка — общий скрипт: живое обновление курсов НБРБ + утилиты. */
(function () {
  'use strict';
  window.SC = window.SC || {};
  var SC = window.SC;

  SC.fmt = function (x, d) {
    if (d === undefined) d = 2;
    if (!isFinite(x)) return '—';
    return new Intl.NumberFormat('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d }).format(x);
  };
  SC.parse = function (s) {
    if (typeof s === 'number') return s;
    var v = parseFloat(String(s).replace(/\s/g, '').replace(',', '.'));
    return isFinite(v) ? v : 0;
  };

  /* Курсы, запечённые при сборке (fallback). JS страниц читает SC.rates. */
  SC.rates = window.__RATES__ || {};
  SC.ratesDate = window.__RATES_DATE__ || '';

  SC.perUnit = function (code) {
    if (code === 'BYN') return 1;
    var r = SC.rates[code];
    return r ? r.rate / r.scale : NaN;
  };

  /* Подсветка активного пункта меню */
  var path = location.pathname.split('/').pop() || 'index.html';
  document.querySelectorAll('.nav a').forEach(function (a) {
    if (a.getAttribute('href').indexOf(path) !== -1) a.classList.add('active');
  });

  /* Живое обновление курсов напрямую из API НБРБ (CORS разрешён).
     При неудаче остаются запечённые при сборке значения. */
  function refresh() {
    var ctl = new AbortController();
    var t = setTimeout(function () { ctl.abort(); }, 8000);
    fetch('https://api.nbrb.by/exrates/rates?periodicity=0', { signal: ctl.signal })
      .then(function (r) { clearTimeout(t); if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (list) {
        var date = '';
        list.forEach(function (r) {
          date = r.Date.slice(0, 10);
          SC.rates[r.Cur_Abbreviation] = { rate: r.Cur_OfficialRate, scale: r.Cur_Scale, perUnit: r.Cur_OfficialRate / r.Cur_Scale, name: r.Cur_Name };
          document.querySelectorAll('[data-rate-cell="' + r.Cur_Abbreviation + '"]').forEach(function (el) {
            el.textContent = SC.fmt(r.Cur_OfficialRate, 4);
          });
          document.querySelectorAll('[data-rate-card="' + r.Cur_Abbreviation + '"]').forEach(function (el) {
            el.textContent = SC.fmt(r.Cur_OfficialRate, 4);
          });
        });
        if (date) {
          SC.ratesDate = date;
          document.querySelectorAll('[data-rates-date]').forEach(function (el) {
            var d = date.split('-');
            el.textContent = d[2] + '.' + d[1] + '.' + d[0];
          });
        }
        document.dispatchEvent(new CustomEvent('sc:rates'));
      })
      .catch(function () { clearTimeout(t); /* остаёмся на запечённых данных */ });
  }
  if (Object.keys(SC.rates).length) refresh();
})();
