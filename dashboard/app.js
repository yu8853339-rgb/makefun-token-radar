// Token Radar dashboard: renders window.RADAR (written by main.ts) as a
// sortable, filterable board with a detail view per protocol. No network:
// every number on this page comes from the snapshot the program scored.
(function () {
  'use strict';
  var D = window.RADAR;
  if (!D) {
    document.body.innerHTML =
      '<p style="padding:40px">Token Radar data is missing: run main.ts to write data.js.</p>';
    return;
  }

  function money(usd) {
    if (usd >= 1e9) return '$' + (usd / 1e9).toFixed(2) + 'B';
    if (usd >= 1e6) return '$' + (usd / 1e6).toFixed(1) + 'M';
    if (usd >= 1e3) return '$' + (usd / 1e3).toFixed(0) + 'K';
    return '$' + usd;
  }
  function pct(v) {
    if (v === null || v === undefined) return '—';
    var s = (v > 0 ? '+' : '') + v.toFixed(1) + '%';
    return '<span class="' + (v > 0 ? 'up' : v < 0 ? 'down' : '') + '">' + s + '</span>';
  }
  function ageText(days) {
    if (days === null || days === undefined) return '—';
    if (days < 30) return days + 'd';
    if (days < 365) return (days / 30).toFixed(1) + 'mo';
    return (days / 365).toFixed(1) + 'y';
  }
  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  var state = { q: '', cat: '', chain: '', watchlist: false, sort: 'rank', dir: 1 };

  var SORTS = {
    rank: function (a, b) { return a.rank - b.rank; },
    name: function (a, b) { return a.name.localeCompare(b.name); },
    category: function (a, b) { return a.category.localeCompare(b.category); },
    tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
    growth: function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0); },
    age: function (a, b) { return (b.age_days || 0) - (a.age_days || 0); },
    implied: function (a, b) { return b.implied_value_usd - a.implied_value_usd; },
    multiple: function (a, b) { return b.multiple - a.multiple; },
  };

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    var rows = D.rows.filter(function (r) {
      if (state.watchlist && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var fn = SORTS[state.sort] || SORTS.rank;
    rows.sort(function (a, b) { return fn(a, b) * state.dir; });
    return rows;
  }

  var rowsEl = document.getElementById('rows');
  var countEl = document.getElementById('count');
  var emptyEl = document.getElementById('empty');

  function renderTable() {
    var rows = filteredRows();
    var html = '';
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var chains = r.chains.slice(0, 2).join(', ') + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '');
      html +=
        '<tr data-slug="' + esc(r.slug) + '">' +
        '<td>' + r.rank + '</td>' +
        '<td><b>' + esc(r.name) + '</b>' + (r.watchlist ? '<span class="badge">WATCHLIST</span>' : '') +
        '<br><span class="slug">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category) + '</td>' +
        '<td>' + esc(chains) + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + ageText(r.age_days) + '</td>' +
        '<td class="num"><b>' + money(r.implied_value_usd) + '</b></td>' +
        '<td class="num">' + r.multiple.toFixed(2) + 'x</td>' +
        '</tr>';
    }
    rowsEl.innerHTML = html;
    emptyEl.hidden = rows.length > 0;
    countEl.textContent = rows.length + ' of ' + D.rows.length + ' protocols';
    var ths = document.querySelectorAll('#board th[data-sort]');
    for (var j = 0; j < ths.length; j++) {
      ths[j].classList.toggle('sorted', ths[j].getAttribute('data-sort') === state.sort);
    }
  }

  rowsEl.addEventListener('click', function (ev) {
    var tr = ev.target.closest('tr');
    if (tr) openDetail(tr.getAttribute('data-slug'));
  });

  var detailEl = document.getElementById('detail');
  var detailBody = document.getElementById('detailBody');

  function openDetail(slug) {
    var r = null;
    for (var i = 0; i < D.rows.length; i++) {
      if (D.rows[i].slug === slug) { r = D.rows[i]; break; }
    }
    if (!r) return;
    var rows = document.querySelectorAll('#rows tr');
    for (var j = 0; j < rows.length; j++) {
      rows[j].classList.toggle('selected', rows[j].getAttribute('data-slug') === slug);
    }
    var steps = '';
    for (var k = 0; k < r.farm_steps.length; k++) {
      steps += '<li>' + esc(r.farm_steps[k]) + '</li>';
    }
    var same = D.live.filter(function (l) { return l.category === r.category; }).slice(0, 3);
    var comps = same.length
      ? '<table><tbody>' + same.map(function (l) {
          return '<tr><td>' + esc(l.name) + '</td><td class="num">' + money(l.tvl_usd) + ' TVL</td><td class="num">' + money(l.mcap_usd) + ' mcap</td><td class="num">' + l.multiple.toFixed(2) + 'x</td></tr>';
        }).join('') + '</tbody></table>'
      : '<p class="note">No traded token in the ' + esc(r.category) + ' category is in the top twelve, so this row uses the global median multiple of ' + D.global_multiple.toFixed(2) + 'x, shrunk the same way.</p>';
    detailBody.innerHTML =
      '<h2>' + esc(r.name) + '</h2>' +
      '<p class="sub">' + esc(r.slug) + ' · ' + esc(r.category) + ' · rank #' + r.rank +
      (r.watchlist ? ' · <span class="badge">WATCHLIST</span>' : '') + '</p>' +
      '<h3>Implied value — the model, step by step</h3>' +
      '<table><tbody>' +
      '<tr><td>TVL</td><td class="num">' + money(r.tvl_usd) + '</td></tr>' +
      '<tr><td>Category multiple (' + esc(r.category) + ')</td><td class="num">' + r.multiple.toFixed(2) + 'x</td></tr>' +
      '<tr><td>Growth factor (7d ' + (r.change_7d === null ? 'not reported' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + ')</td><td class="num">' + r.growth_factor.toFixed(2) + 'x</td></tr>' +
      '<tr><td>Age factor (' + ageText(r.age_days) + ' with no token)</td><td class="num">' + r.age_factor.toFixed(2) + 'x</td></tr>' +
      '<tr><td>Reach factor (' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's') + ')</td><td class="num">' + r.chain_factor.toFixed(2) + 'x</td></tr>' +
      '<tr><td><b>Implied value</b></td><td class="num"><b>' + money(r.implied_value_usd) + '</b></td></tr>' +
      '</tbody></table>' +
      '<h3>How to farm it</h3><ol class="steps">' + steps + '</ol>' +
      '<h3>Traded comparables in ' + esc(r.category) + '</h3>' + comps +
      '<p class="note">Chains: ' + esc(r.chains.join(', ') || '—') + '. The snapshot records no token for this protocol; that is not proof it has none.</p>';
    detailEl.hidden = false;
    try { history.replaceState(null, '', '?detail=' + encodeURIComponent(slug)); } catch (e) {}
  }

  document.getElementById('closeDetail').addEventListener('click', function () {
    detailEl.hidden = true;
    var rows = document.querySelectorAll('#rows tr.selected');
    for (var i = 0; i < rows.length; i++) rows[i].classList.remove('selected');
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
  });

  // Header, stats, method and the live table.
  document.getElementById('asof').textContent =
    'Snapshot ' + D.as_of + '\n' + D.protocols_total + ' protocols · ' + D.watchlist_total + ' on the watchlist';
  document.getElementById('formula').textContent = D.formula + '.';
  var stats = [
    [D.rows.length, 'pre-token protocols ranked'],
    [D.watchlist_total, 'watchlist protocols covered'],
    [D.global_multiple.toFixed(2) + 'x', 'global median multiple'],
    [money(D.rows[0].implied_value_usd), 'top implied value'],
  ];
  document.getElementById('stats').innerHTML = stats.map(function (s) {
    return '<div class="stat"><b>' + s[0] + '</b><span>' + s[1] + '</span></div>';
  }).join('');
  var liveHtml = '';
  for (var m = 0; m < D.live.length; m++) {
    var l = D.live[m];
    liveHtml += '<tr><td><b>' + esc(l.name) + '</b><br><span class="slug">' + esc(l.slug) + '</span></td>' +
      '<td>' + esc(l.category) + '</td>' +
      '<td class="num">' + money(l.tvl_usd) + '</td>' +
      '<td class="num">' + money(l.mcap_usd) + '</td>' +
      '<td class="num">' + l.multiple.toFixed(2) + 'x</td></tr>';
  }
  document.getElementById('liveRows').innerHTML = liveHtml;

  // Controls: fill the selects, wire the filters, honour deep links.
  var cats = [];
  var chains = [];
  D.rows.forEach(function (r) {
    if (cats.indexOf(r.category) < 0) cats.push(r.category);
    r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
  });
  cats.sort();
  chains.sort();
  var catSel = document.getElementById('cat');
  cats.forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c;
    catSel.appendChild(o);
  });
  var chainSel = document.getElementById('chain');
  chains.forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c;
    chainSel.appendChild(o);
  });

  document.getElementById('q').addEventListener('input', function (e) { state.q = e.target.value; renderTable(); });
  catSel.addEventListener('change', function (e) { state.cat = e.target.value; renderTable(); });
  chainSel.addEventListener('change', function (e) { state.chain = e.target.value; renderTable(); });
  document.getElementById('watchlist').addEventListener('change', function (e) { state.watchlist = e.target.checked; renderTable(); });
  document.getElementById('sort').addEventListener('change', function (e) { state.sort = e.target.value; state.dir = 1; renderTable(); });
  var ths = document.querySelectorAll('#board th[data-sort]');
  for (var n = 0; n < ths.length; n++) {
    ths[n].addEventListener('click', function (e) {
      var key = e.currentTarget.getAttribute('data-sort');
      if (state.sort === key) { state.dir = -state.dir; } else { state.sort = key; state.dir = 1; }
      document.getElementById('sort').value = state.sort;
      renderTable();
    });
  }

  var params = new URLSearchParams(location.search);
  if (params.get('cat')) { state.cat = params.get('cat'); catSel.value = state.cat; }
  if (params.get('chain')) { state.chain = params.get('chain'); chainSel.value = state.chain; }
  if (params.get('watchlist') === '1') { state.watchlist = true; document.getElementById('watchlist').checked = true; }
  if (params.get('q')) { state.q = params.get('q'); document.getElementById('q').value = state.q; }
  if (params.get('sort') && SORTS[params.get('sort')]) { state.sort = params.get('sort'); document.getElementById('sort').value = state.sort; }
  renderTable();
  if (params.get('detail')) openDetail(params.get('detail'));
})();
