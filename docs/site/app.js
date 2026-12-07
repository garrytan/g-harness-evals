// harness-evals interactive Pareto scoreboard & study explorer (zero external dependencies)
(function () {
  'use strict';

  var PALETTE = {
    'Claude Code': '#2563eb',
    'Codex': '#059669',
    'OpenClaw': '#d97706',
    'Hermes Agent': '#7c3aed',
    'Pi': '#db2777',
    'QM': '#0891b2',
    'QM (Pi loop)': '#0891b2',
    'Gemini CLI': '#ea580c',
    'Grok Build': '#4f46e5',
    'Muse Code': '#65a30d',
  };
  var FALLBACK_COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#db2777', '#0891b2', '#ea580c', '#4f46e5'];

  var state = {
    data: null,
    category: 'coding',
    benchmarkId: null,
    model: 'all',
    setup: 'all',
    showFrontier: true,
    showCi: true,
    logScale: false,
    selectedRowId: null,
    sortKey: 'usd_per_solved',
    sortDir: 1,
    studyQuery: '',
    studyCategory: 'all',
    studyGrade: 'all',
    studyVerdict: 'all',
  };

  function el(id) { return document.getElementById(id); }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtPct(v) { return (v * 100).toFixed(1) + '%'; }
  function fmtUsd(v, digits) {
    if (v === null || v === undefined || !isFinite(v)) return 'n/a';
    var d = digits !== undefined ? digits : (v < 0.1 ? 3 : 2);
    return '$' + v.toFixed(d);
  }
  function fmtCiPct(ci) { return ci ? '[' + fmtPct(ci[0]) + ', ' + fmtPct(ci[1]) + ']' : ''; }
  function fmtCiUsd(ci) { return ci ? '[' + fmtUsd(ci[0]) + ', ' + fmtUsd(ci[1]) + ']' : ''; }

  function shortModel(m) {
    var map = {
      'Claude Opus 5.5': 'Opus 5.5',
      'Claude Fable 5.2': 'Fable 5.2',
      'GPT-6 Astra': 'GPT-6 Astra',
      'GPT-6.1 Sol': 'Sol 6.1',
      'GPT-6.2 Sol': 'Sol 6.2',
      'Gemini 4 Carbon': 'Carbon',
      'Gemini 4 Hydrogen': 'Hydrogen',
      'DeepSeek V4.1 Flash 1017': 'DeepSeek V4.1',
      'Kimi K3.1 Pro': 'Kimi K3.1',
      'GLM 5.3 on Novita fp8 host': 'GLM 5.3',
      'Grok 4.7': 'Grok 4.7',
      'Muse Wonder': 'Muse Wonder',
      'particle-1': 'particle-1',
    };
    return map[m] || m;
  }

  function colorFor(harness) {
    if (PALETTE[harness]) return PALETTE[harness];
    var h = 0;
    for (var i = 0; i < harness.length; i++) h = (h * 31 + harness.charCodeAt(i)) >>> 0;
    return FALLBACK_COLORS[h % FALLBACK_COLORS.length];
  }

  function computePareto(rows) {
    var valid = rows.filter(function (r) {
      return typeof r.usd_per_solved === 'number' && isFinite(r.usd_per_solved) && r.usd_per_solved > 0 && isFinite(r.pass_rate);
    });
    var front = valid.filter(function (p) {
      return !valid.some(function (q) {
        return q.id !== p.id && q.usd_per_solved <= p.usd_per_solved && q.pass_rate >= p.pass_rate &&
          (q.usd_per_solved < p.usd_per_solved || q.pass_rate > p.pass_rate);
      });
    });
    front.sort(function (a, b) { return a.usd_per_solved - b.usd_per_solved || b.pass_rate - a.pass_rate; });
    return front;
  }

  function initTheme() {
    var btn = el('theme-toggle');
    var icon = el('theme-icon');
    function syncIcon() {
      var dark = document.documentElement.getAttribute('data-theme') === 'dark';
      icon.textContent = dark ? '☀' : '☾';
    }
    syncIcon();
    btn.addEventListener('click', function () {
      var cur = document.documentElement.getAttribute('data-theme');
      var next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('he-theme', next); } catch (e) {}
      syncIcon();
    });
  }

  function currentBenchmark() {
    var list = state.data.benchmarks.filter(function (b) { return b.category === state.category; });
    var found = list.find(function (b) { return b.id === state.benchmarkId; });
    return found || list[0] || state.data.benchmarks[0];
  }

  function filteredRows(bench) {
    return bench.rows.filter(function (r) {
      if (state.model !== 'all' && r.model !== state.model) return false;
      if (state.setup !== 'all' && (r.harness + ' · ' + r.setup) !== state.setup && r.harness !== state.setup) return false;
      return true;
    });
  }

  function renderCategoryTabs() {
    var wrap = el('category-tabs');
    wrap.innerHTML = state.data.categories.map(function (c) {
      var active = c.id === state.category ? ' active' : '';
      return '<button type="button" role="tab" aria-selected="' + (c.id === state.category) + '" class="pill' + active + '" data-cat="' + escapeHtml(c.id) + '">' + escapeHtml(c.label) + '</button>';
    }).join('');
    wrap.querySelectorAll('button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.category = btn.getAttribute('data-cat');
        var first = state.data.benchmarks.find(function (b) { return b.category === state.category; });
        state.benchmarkId = first ? first.id : null;
        state.model = 'all';
        state.setup = 'all';
        state.selectedRowId = null;
        renderAllBenchmarkViews();
      });
    });
  }

  function renderBenchmarkTabs() {
    var list = state.data.benchmarks.filter(function (b) { return b.category === state.category; });
    var bench = currentBenchmark();
    state.benchmarkId = bench.id;
    var wrap = el('benchmark-tabs');
    wrap.innerHTML = list.map(function (b) {
      var active = b.id === bench.id ? ' active' : '';
      return '<button type="button" role="tab" aria-selected="' + (b.id === bench.id) + '" class="pill' + active + '" data-bid="' + escapeHtml(b.id) + '">' + escapeHtml(b.short_title) + '</button>';
    }).join('');
    wrap.querySelectorAll('button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.benchmarkId = btn.getAttribute('data-bid');
        state.model = 'all';
        state.setup = 'all';
        state.selectedRowId = null;
        renderAllBenchmarkViews();
      });
    });
  }

  function renderFilterSelects(bench) {
    var models = Array.from(new Set(bench.rows.map(function (r) { return r.model; })));
    var setups = Array.from(new Set(bench.rows.map(function (r) {
      return r.setup === 'Plain install' ? r.harness : (r.harness + ' · ' + r.setup);
    })));
    var mSel = el('model-filter');
    mSel.innerHTML = '<option value="all">All models (' + models.length + ')</option>' +
      models.map(function (m) { return '<option value="' + escapeHtml(m) + '">' + escapeHtml(m) + '</option>'; }).join('');
    mSel.value = models.includes(state.model) ? state.model : 'all';
    state.model = mSel.value;

    var sSel = el('setup-filter');
    sSel.innerHTML = '<option value="all">All setups (' + setups.length + ')</option>' +
      setups.map(function (s) { return '<option value="' + escapeHtml(s) + '">' + escapeHtml(s) + '</option>'; }).join('');
    sSel.value = setups.includes(state.setup) ? state.setup : 'all';
    state.setup = sSel.value;
  }

  function renderBannerAndCaveats(bench) {
    var reportUrl = state.data.repo_blob_base + bench.report;
    el('benchmark-banner').innerHTML =
      '<div class="benchmark-banner-top">' +
        '<h3>' + escapeHtml(bench.title) + '</h3>' +
        '<div class="meta-pills">' +
          '<span class="meta-pill">' + escapeHtml(bench.effort_label) + '</span>' +
          '<span class="meta-pill">' + escapeHtml(bench.split + (bench.public ? ' · public' : ' · sealed')) + '</span>' +
          '<a class="meta-pill" href="' + escapeHtml(reportUrl) + '" target="_blank" rel="noopener noreferrer">Full report ↗</a>' +
        '</div>' +
      '</div>' +
      '<p>' + escapeHtml(bench.lead) + '</p>';

    var cavs = bench.caveats.slice();
    if (bench.cant_run && bench.cant_run.length) {
      cavs.push('Could not run: ' + bench.cant_run.map(function (c) {
        return c.harness + ' on ' + c.model + ' (' + c.reason + ')';
      }).join('; ') + '.');
    }
    el('benchmark-caveats').innerHTML = cavs.length
      ? '<strong>Benchmark caveats:</strong><ul>' + cavs.map(function (c) { return '<li>' + escapeHtml(c) + '</li>'; }).join('') + '</ul>'
      : '';
  }

  function showTooltip(row, bench, isPareto, evt) {
    var tip = el('chart-tooltip');
    var wrap = el('pareto-chart-wrap');
    var rect = wrap.getBoundingClientRect();
    var secLine = row.secondary_metric
      ? '<dt>' + escapeHtml(row.secondary_metric.label) + '</dt><dd>' + fmtPct(row.secondary_metric.value) + ' ' + fmtCiPct(row.secondary_metric.ci95) + '</dd>'
      : '';
    var timeLine = row.wall_median_s !== null
      ? '<dt>Median time / try</dt><dd>' + row.wall_median_s.toFixed(1) + ' s</dd>'
      : '';
    tip.innerHTML =
      '<div class="tooltip-title">' + escapeHtml(row.harness) + (isPareto ? ' <span class="pareto-badge">Pareto</span>' : '') + '</div>' +
      '<div class="tooltip-sub">' + escapeHtml(row.model + ' · ' + row.setup) + '</div>' +
      '<dl class="tooltip-grid">' +
        '<dt>' + escapeHtml(bench.y_label) + '</dt><dd>' + fmtPct(row.pass_rate) + ' ' + fmtCiPct(row.pass_ci95) + '</dd>' +
        secLine +
        '<dt>Passes / scored</dt><dd>' + row.passes + ' / ' + row.scored + '</dd>' +
        '<dt>' + escapeHtml(bench.x_label) + '</dt><dd>' + fmtUsd(row.usd_per_solved) + (row.cost_corrected ? '‡' : '') + ' ' + fmtCiUsd(row.usd_per_solved_ci95) + '</dd>' +
        '<dt>Cost / trial</dt><dd>' + fmtUsd(row.usd_per_trial, 3) + '</dd>' +
        timeLine +
      '</dl>' +
      '<div class="tooltip-call">' + escapeHtml(row.call) + '</div>';
    tip.hidden = false;
    var x = evt.clientX - rect.left + 14;
    var y = evt.clientY - rect.top - 12;
    if (x + 315 > rect.width) x = Math.max(8, evt.clientX - rect.left - 320);
    if (y + tip.offsetHeight > rect.height) y = Math.max(8, rect.height - tip.offsetHeight - 8);
    if (y < 6) y = 6;
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }

  function hideTooltip() { el('chart-tooltip').hidden = true; }

  function renderInspector(bench, rows, paretoIds) {
    var empty = el('inspector-empty');
    var body = el('inspector-body');
    var row = rows.find(function (r) { return r.id === state.selectedRowId; });
    if (!row) {
      empty.hidden = false;
      body.hidden = true;
      return;
    }
    empty.hidden = true;
    body.hidden = false;
    var isPareto = paretoIds.has(row.id);
    var reportUrl = state.data.repo_blob_base + bench.report;
    var extra = [];
    if (row.cost_corrected && row.original_usd_per_solved !== null) {
      extra.push('‡ Inline corrected cost from trial records (originally published as ' + fmtUsd(row.original_usd_per_solved) + ').');
    }
    if (row.pass_guarded) {
      extra.push('§ Held out of rank 1 because pass rate trails the model leader on paired tasks.');
    }
    var allCavs = extra.concat(row.caveats || []);
    body.innerHTML =
      '<div class="insp-head">' +
        '<h3>' + escapeHtml(row.harness) + (isPareto ? '<span class="pareto-badge">Pareto</span>' : '') + '</h3>' +
        '<span class="meta-pill">' + escapeHtml(row.version) + '</span>' +
      '</div>' +
      '<div class="insp-model">' + escapeHtml(row.model + ' · ' + row.setup + ' · ' + row.effort) + '</div>' +
      '<div class="insp-metrics">' +
        '<div class="insp-stat"><span class="k">Pass rate</span><span class="v">' + fmtPct(row.pass_rate) + '</span><span class="ci">' + (fmtCiPct(row.pass_ci95) || (row.passes + ' / ' + row.scored)) + '</span></div>' +
        '<div class="insp-stat"><span class="k">Cost / solve</span><span class="v">' + fmtUsd(row.usd_per_solved) + (row.cost_corrected ? '‡' : '') + '</span><span class="ci">' + (fmtCiUsd(row.usd_per_solved_ci95) || (fmtUsd(row.usd_per_trial, 3) + ' / try')) + '</span></div>' +
        '<div class="insp-stat"><span class="k">Passes / scored</span><span class="v">' + row.passes + ' / ' + row.scored + '</span><span class="ci">' + (bench.has_ranks ? 'Ranks in README' : 'Unranked view') + '</span></div>' +
        '<div class="insp-stat"><span class="k">' + (row.secondary_metric ? escapeHtml(row.secondary_metric.label) : 'Median time') + '</span><span class="v">' +
          (row.secondary_metric ? fmtPct(row.secondary_metric.value) : (row.wall_median_s !== null ? row.wall_median_s.toFixed(1) + ' s' : 'n/a')) +
        '</span><span class="ci">' +
          (row.secondary_metric ? fmtCiPct(row.secondary_metric.ci95) : (row.vs_cheapest && row.vs_cheapest.ratio ? row.vs_cheapest.ratio.toFixed(2) + 'x cheapest' : (row.cheapest ? 'cheapest on model' : ''))) +
        '</span></div>' +
      '</div>' +
      '<p class="insp-note"><strong>Call:</strong> ' + escapeHtml(row.call) + '</p>' +
      (allCavs.length ? '<ul class="insp-caveats">' + allCavs.map(function (c) { return '<li>' + escapeHtml(c) + '</li>'; }).join('') + '</ul>' : '') +
      '<div class="insp-actions">' +
        '<a class="btn-outline" href="' + escapeHtml(reportUrl) + '" target="_blank" rel="noopener noreferrer">Open report ↗</a>' +
        '<button type="button" class="btn-outline" id="clear-insp">Clear</button>' +
      '</div>';
    el('clear-insp').addEventListener('click', function () {
      state.selectedRowId = null;
      renderChartAndTable(bench);
    });
  }

  function renderChart(bench, rows, pareto, paretoIds) {
    var svg = el('pareto-svg');
    var wrap = el('pareto-chart-wrap');
    var width = Math.max(320, Math.floor(wrap.clientWidth || 760));
    var height = width < 560 ? 340 : 410;
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);

    var plotted = rows.filter(function (r) {
      return typeof r.usd_per_solved === 'number' && isFinite(r.usd_per_solved) && r.usd_per_solved > 0;
    });

    var harnesses = Array.from(new Set(rows.map(function (r) { return r.harness; })));
    var visibleModels = new Set(rows.map(function (r) { return r.model; }));
    el('chart-legend').innerHTML = harnesses.map(function (h) {
      return '<span class="legend-item"><span class="legend-dot" style="background:' + colorFor(h) + '"></span>' + escapeHtml(h) + '</span>';
    }).join('');
    var hint = document.querySelector('.chart-hint');
    if (hint) {
      hint.textContent = visibleModels.size > 1
        ? 'Showing model-harness combinations across ' + visibleModels.size + ' models (select one model above to isolate harness effects)'
        : 'Fixed-model harness comparison (point-estimate Pareto line; hover or click for 95% intervals)';
    }

    if (!plotted.length) {
      svg.innerHTML = '<text x="' + (width / 2) + '" y="' + (height / 2) + '" text-anchor="middle" class="axis-title">No setups with positive solved cost match these filters.</text>';
      return;
    }

    var pad = { top: 24, right: 26, bottom: 48, left: 56 };
    var pw = width - pad.left - pad.right;
    var ph = height - pad.top - pad.bottom;

    var xs = plotted.map(function (r) { return r.usd_per_solved; });
    var ys = plotted.map(function (r) { return r.pass_rate; });
    if (state.showCi) {
      plotted.forEach(function (r) {
        if (r.usd_per_solved_ci95 && r.usd_per_solved_ci95[0] > 0) {
          xs.push(r.usd_per_solved_ci95[0], r.usd_per_solved_ci95[1]);
        }
        if (r.pass_ci95) ys.push(r.pass_ci95[0], r.pass_ci95[1]);
      });
    }

    var xMinRaw = Math.min.apply(null, xs);
    var xMaxRaw = Math.max.apply(null, xs);
    var yMinRaw = Math.min.apply(null, ys);
    var yMaxRaw = Math.max.apply(null, ys);

    var xMin, xMax, sx;
    if (state.logScale) {
      xMin = Math.max(0.01, xMinRaw * 0.82);
      xMax = Math.max(xMin * 1.5, xMaxRaw * 1.18);
      var lMin = Math.log10(xMin);
      var lMax = Math.log10(xMax);
      sx = function (v) { return pad.left + ((Math.log10(Math.max(xMin, v)) - lMin) / (lMax - lMin)) * pw; };
    } else {
      xMin = Math.max(0, xMinRaw - (xMaxRaw - xMinRaw) * 0.12);
      if (xMin < xMaxRaw * 0.12) xMin = 0;
      xMax = xMaxRaw + Math.max(0.05, (xMaxRaw - xMin) * 0.12);
      sx = function (v) { return pad.left + ((v - xMin) / (xMax - xMin)) * pw; };
    }

    var yMin = Math.max(0, Math.floor((yMinRaw - 0.06) * 10) / 10);
    var yMax = Math.min(1, Math.ceil((yMaxRaw + 0.05) * 10) / 10);
    if (yMax - yMin < 0.15) { yMin = Math.max(0, yMin - 0.1); yMax = Math.min(1, yMax + 0.1); }
    var sy = function (v) { return pad.top + ph - ((v - yMin) / (yMax - yMin)) * ph; };

    var parts = [];
    var ySteps = 5;
    for (var yi = 0; yi <= ySteps; yi++) {
      var yv = yMin + ((yMax - yMin) * yi) / ySteps;
      var py = sy(yv);
      parts.push('<line class="grid-line" x1="' + pad.left + '" x2="' + (pad.left + pw) + '" y1="' + py + '" y2="' + py + '" />');
      parts.push('<text class="axis-text" x="' + (pad.left - 8) + '" y="' + (py + 4) + '" text-anchor="end">' + Math.round(yv * 100) + '%</text>');
    }
    var xSteps = 5;
    var tickDigits = xMax < 0.5 ? 3 : 2;
    for (var xi = 0; xi <= xSteps; xi++) {
      var xv = state.logScale
        ? Math.pow(10, Math.log10(xMin) + ((Math.log10(xMax) - Math.log10(xMin)) * xi) / xSteps)
        : xMin + ((xMax - xMin) * xi) / xSteps;
      var px = sx(xv);
      parts.push('<line class="grid-line" x1="' + px + '" x2="' + px + '" y1="' + pad.top + '" y2="' + (pad.top + ph) + '" />');
      parts.push('<text class="axis-text" x="' + px + '" y="' + (pad.top + ph + 18) + '" text-anchor="middle">' + fmtUsd(xv, tickDigits) + '</text>');
    }

    parts.push('<line class="axis-line" x1="' + pad.left + '" x2="' + (pad.left + pw) + '" y1="' + (pad.top + ph) + '" y2="' + (pad.top + ph) + '" />');
    parts.push('<line class="axis-line" x1="' + pad.left + '" x2="' + pad.left + '" y1="' + pad.top + '" y2="' + (pad.top + ph) + '" />');
    parts.push('<text class="axis-title" x="' + (pad.left + pw / 2) + '" y="' + (height - 8) + '" text-anchor="middle">' + escapeHtml(bench.x_label + (state.logScale ? ' (log scale)' : '')) + '</text>');
    parts.push('<text class="axis-title" transform="rotate(-90)" x="' + (-(pad.top + ph / 2)) + '" y="16" text-anchor="middle">' + escapeHtml(bench.y_label) + '</text>');
    parts.push('<text class="axis-text" x="' + (pad.left + 8) + '" y="' + (pad.top + 14) + '" text-anchor="start">↖ Better (cheaper &amp; higher pass)</text>');

    if (state.showFrontier && pareto.length > 1) {
      var poly = pareto.map(function (r) { return sx(r.usd_per_solved).toFixed(1) + ',' + sy(r.pass_rate).toFixed(1); }).join(' ');
      parts.push('<polyline class="pareto-line" points="' + poly + '" />');
    }

    if (state.showCi) {
      plotted.forEach(function (r) {
        var col = colorFor(r.harness);
        var cx = sx(r.usd_per_solved);
        var cy = sy(r.pass_rate);
        if (r.usd_per_solved_ci95 && r.usd_per_solved_ci95[0] > 0) {
          parts.push('<line class="ci-bar" stroke="' + col + '" x1="' + sx(r.usd_per_solved_ci95[0]) + '" x2="' + sx(r.usd_per_solved_ci95[1]) + '" y1="' + cy + '" y2="' + cy + '" />');
        }
        if (r.pass_ci95) {
          parts.push('<line class="ci-bar" stroke="' + col + '" x1="' + cx + '" x2="' + cx + '" y1="' + sy(r.pass_ci95[0]) + '" y2="' + sy(r.pass_ci95[1]) + '" />');
        }
      });
    }

    function shortSetup(setup) {
      return String(setup || '')
        .replace(/^Plain notes \(.*\)$/, 'Plain notes')
        .replace(/^gbrain v[0-9.]+\b.*$/, 'gbrain')
        .replace(/^gstack installed \(no trigger\)$/, 'gstack (no trigger)')
        .replace(/^gstack triggered\b.*$/, 'gstack (triggered)');
    }
    var showLabels = plotted.length <= 10;
    var placedLabels = [];
    var labelParts = [];
    var orderedPoints = plotted.slice().sort(function (a, b) {
      return sy(a.pass_rate) - sy(b.pass_rate) || sx(a.usd_per_solved) - sx(b.usd_per_solved);
    });
    orderedPoints.forEach(function (r) {
      var cx = sx(r.usd_per_solved);
      var cy = sy(r.pass_rate);
      var col = colorFor(r.harness);
      var isP = paretoIds.has(r.id);
      var isSel = r.id === state.selectedRowId;
      var wantLabel = showLabels || isP || isSel;
      if (wantLabel) {
        var labelText = r.setup === 'Plain install'
          ? (r.harness + (state.model === 'all' ? ' (' + shortModel(r.model) + ')' : ''))
          : (r.harness + ' · ' + shortSetup(r.setup));
        if (labelText.length > 34) labelText = labelText.slice(0, 32) + '...';
        var estW = labelText.length * 6.4;
        var anchor = 'start';
        var lx = cx + 11;
        var ly = cy + 4;
        if (isP && !showLabels) {
          // Place Pareto frontier labels above the frontier envelope where no points sit.
          lx = cx;
          ly = Math.max(pad.top + 26, cy - 14);
          if (cx - estW / 2 < pad.left + 4) { anchor = 'start'; lx = Math.max(pad.left + 4, cx - 4); }
          else if (cx + estW / 2 > pad.left + pw - 4) { anchor = 'end'; lx = Math.min(pad.left + pw - 4, cx + 4); }
          else { anchor = 'middle'; }
        } else if (cx + 11 + estW > pad.left + pw - 4) {
          anchor = 'end';
          lx = cx - 11;
        }
        var boxLeft = anchor === 'start' ? lx : (anchor === 'end' ? lx - estW : lx - estW / 2);
        var boxRight = boxLeft + estW;
        for (var tries = 0; tries < 8; tries++) {
          var hit = placedLabels.some(function (prev) {
            return !(boxRight + 6 < prev.left || boxLeft - 6 > prev.right) && Math.abs(prev.y - ly) < 16;
          });
          if (!hit) break;
          ly += (isP && !showLabels ? -16 : 16);
          if (ly < pad.top + 16) ly = cy + 18 + tries * 14;
          if (ly > pad.top + ph - 6) ly = Math.max(pad.top + 16, cy - 14 - tries * 14);
        }
        placedLabels.push({ left: boxLeft, right: boxRight, y: ly });
        var anchorAttr = anchor === 'start' ? '' : ' text-anchor="' + anchor + '"';
        labelParts.push('<text class="point-label" style="pointer-events:none" x="' + lx.toFixed(1) + '" y="' + ly.toFixed(1) + '"' + anchorAttr + '>' + escapeHtml(labelText) + '</text>');
      }
      parts.push(
        '<g class="point-group' + (isSel ? ' selected' : '') + '" data-rid="' + escapeHtml(r.id) + '" tabindex="0" role="button" aria-label="' + escapeHtml(r.harness + ' ' + r.model + ' ' + fmtPct(r.pass_rate) + ' at ' + fmtUsd(r.usd_per_solved)) + '">' +
          '<circle class="point-hit" cx="' + cx + '" cy="' + cy + '" r="13" fill="transparent" />' +
          (isP ? '<circle class="point-halo" cx="' + cx + '" cy="' + cy + '" r="10" />' : '') +
          '<circle class="point-core" cx="' + cx + '" cy="' + cy + '" r="' + (isSel ? 7.5 : 6) + '" fill="' + col + '" stroke="#ffffff" stroke-width="1.5" />' +
        '</g>'
      );
    });
    parts.push.apply(parts, labelParts);

    svg.innerHTML = parts.join('');
    var rowById = new Map(plotted.map(function (r) { return [r.id, r]; }));
    svg.querySelectorAll('.point-group').forEach(function (g) {
      var rid = g.getAttribute('data-rid');
      var row = rowById.get(rid);
      if (!row) return;
      g.addEventListener('mouseenter', function (ev) { showTooltip(row, bench, paretoIds.has(rid), ev); });
      g.addEventListener('mousemove', function (ev) { showTooltip(row, bench, paretoIds.has(rid), ev); });
      g.addEventListener('mouseleave', hideTooltip);
      g.addEventListener('click', function () {
        state.selectedRowId = state.selectedRowId === rid ? null : rid;
        renderChartAndTable(bench);
      });
      g.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          state.selectedRowId = state.selectedRowId === rid ? null : rid;
          renderChartAndTable(bench);
        }
      });
    });
  }

  function renderTable(bench, rows, paretoIds) {
    var sorted = rows.slice().sort(function (a, b) {
      var k = state.sortKey;
      var va = a[k];
      var vb = b[k];
      var aNil = va === null || va === undefined;
      var bNil = vb === null || vb === undefined;
      if (aNil && bNil) return 0;
      if (aNil) return 1;
      if (bNil) return -1;
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * state.sortDir;
      return String(va).localeCompare(String(vb)) * state.sortDir;
    });
    el('table-count').textContent = sorted.length + ' setup' + (sorted.length === 1 ? '' : 's') + ' (' + paretoIds.size + ' on Pareto frontier)';
    var tbody = el('benchmark-tbody');
    tbody.innerHTML = sorted.map(function (r) {
      var isP = paretoIds.has(r.id);
      var isSel = r.id === state.selectedRowId;
      return '<tr data-rid="' + escapeHtml(r.id) + '" class="' + (isSel ? 'selected' : '') + '">' +
        '<td><span class="legend-dot" style="background:' + colorFor(r.harness) + ';margin-right:6px;"></span><strong>' + escapeHtml(r.harness) + '</strong>' + (isP ? '<span class="pareto-badge">Pareto</span>' : '') + '</td>' +
        '<td>' + escapeHtml(r.model) + '</td>' +
        '<td>' + escapeHtml(r.setup) + '</td>' +
        '<td class="num">' + fmtPct(r.pass_rate) + (r.pass_ci95 ? ' <span class="muted">' + fmtCiPct(r.pass_ci95) + '</span>' : '') + '</td>' +
        '<td class="num">' + r.passes + ' / ' + r.scored + '</td>' +
        '<td class="num">' + (r.usd_per_solved !== null ? fmtUsd(r.usd_per_solved) + (r.cost_corrected ? '‡' : '') : 'no solves') + (r.usd_per_solved_ci95 ? ' <span class="muted">' + fmtCiUsd(r.usd_per_solved_ci95) + '</span>' : '') + '</td>' +
        '<td class="num">' + fmtUsd(r.usd_per_trial, 3) + '</td>' +
        '<td class="num">' + (r.wall_median_s !== null ? r.wall_median_s.toFixed(1) + ' s' : 'n/a') + '</td>' +
        '<td>' + escapeHtml(r.call) + '</td>' +
      '</tr>';
    }).join('');
    tbody.querySelectorAll('tr').forEach(function (tr) {
      tr.addEventListener('click', function () {
        var rid = tr.getAttribute('data-rid');
        state.selectedRowId = state.selectedRowId === rid ? null : rid;
        renderChartAndTable(bench);
      });
    });
  }

  function renderChartAndTable(bench, autoPick) {
    var rows = filteredRows(bench);
    var pareto = computePareto(rows);
    var paretoIds = new Set(pareto.map(function (r) { return r.id; }));
    if (state.selectedRowId && !rows.some(function (r) { return r.id === state.selectedRowId; })) {
      state.selectedRowId = null;
    }
    if (autoPick && !state.selectedRowId && bench.has_ranks && pareto.length) {
      state.selectedRowId = pareto[pareto.length - 1].id;
    }
    renderChart(bench, rows, pareto, paretoIds);
    renderInspector(bench, rows, paretoIds);
    renderTable(bench, rows, paretoIds);
  }

  function renderAllBenchmarkViews() {
    var bench = currentBenchmark();
    var validCosts = bench.rows
      .map(function (r) { return r.usd_per_solved; })
      .filter(function (v) { return typeof v === 'number' && isFinite(v) && v > 0; });
    var spread = validCosts.length >= 2 ? (Math.max.apply(null, validCosts) / Math.min.apply(null, validCosts)) : 1;
    state.logScale = spread > 12;
    el('toggle-log').checked = state.logScale;
    renderCategoryTabs();
    renderBenchmarkTabs();
    renderFilterSelects(bench);
    renderBannerAndCaveats(bench);
    renderChartAndTable(bench, true);
  }

  function copyText(text, btn) {
    function flash(label, ok) {
      var prev = btn.textContent;
      btn.textContent = label;
      if (ok) btn.classList.add('copied');
      setTimeout(function () {
        btn.textContent = prev;
        btn.classList.remove('copied');
      }, 1600);
    }
    function done() { flash('Copied!', true); }
    function fail() { flash('Copy failed', false); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done, fail); });
    } else {
      fallbackCopy(text, done, fail);
    }
  }

  function fallbackCopy(text, onOk, onFail) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = Boolean(document.execCommand('copy')); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    if (ok) onOk(); else onFail();
  }

  function renderRecipes() {
    var grid = el('recipes-grid');
    grid.innerHTML = state.data.recipes.map(function (r, idx) {
      return '<article class="recipe-card">' +
        '<div class="recipe-head">' +
          '<h3>' + escapeHtml(r.title) + '</h3>' +
          '<span class="meta-pill">' + escapeHtml(r.category) + '</span>' +
        '</div>' +
        '<div class="impact-pill">' + escapeHtml(r.impact) + '</div>' +
        '<p class="recipe-meta"><strong>When to use:</strong> ' + escapeHtml(r.when_to_use) + ' <strong>Caveat:</strong> ' + escapeHtml(r.caveat) + '</p>' +
        '<div class="snippet-box">' +
          '<div class="snippet-bar"><span>' + escapeHtml(r.snippet_label) + '</span><div class="copy-actions">' +
            '<button type="button" class="copy-btn" data-recipe-idx="' + idx + '" data-variant="primary">' + (r.alt_snippet ? 'Copy CLAUDE.md' : 'Copy snippet') + '</button>' +
            (r.alt_snippet ? '<button type="button" class="copy-btn" data-recipe-idx="' + idx + '" data-variant="alt">Copy AGENTS.md</button>' : '') +
          '</div></div>' +
          '<pre class="snippet-pre">' + escapeHtml(r.snippet) + (r.alt_snippet ? '\n\n# ' + escapeHtml(r.alt_snippet_label || 'Alternate') + ':\n' + escapeHtml(r.alt_snippet) : '') + '</pre>' +
        '</div>' +
        '<div class="recipe-links">' +
          '<a href="' + escapeHtml(state.data.repo_blob_base + r.recipe_path) + '" target="_blank" rel="noopener noreferrer">Full recipe ↗</a>' +
          '<a href="' + escapeHtml(state.data.repo_blob_base + r.report_path) + '" target="_blank" rel="noopener noreferrer">Source report ↗</a>' +
        '</div>' +
      '</article>';
    }).join('');
    grid.querySelectorAll('.copy-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = Number(btn.getAttribute('data-recipe-idx'));
        var variant = btn.getAttribute('data-variant');
        var rec = state.data.recipes[idx];
        if (rec) copyText(variant === 'alt' && rec.alt_snippet ? rec.alt_snippet : rec.snippet, btn);
      });
    });
  }

  function verdictBadge(v) {
    if (v === 'KEEP') return '<span class="badge badge-keep">KEEP</span>';
    if (v === 'FIX-METHOD') return '<span class="badge badge-fix">FIX-METHOD</span>';
    if (v === 'CUT-CANDIDATE') return '<span class="badge badge-cut">CUT-CANDIDATE</span>';
    if (v === 'INCONCLUSIVE') return '<span class="badge badge-fix">INCONCLUSIVE</span>';
    return '<span class="badge badge-neutral">Descriptive</span>';
  }

  function renderStudies() {
    var q = state.studyQuery.trim().toLowerCase();
    var hits = state.data.studies.filter(function (s) {
      if (state.studyCategory !== 'all' && s.category !== state.studyCategory) return false;
      if (state.studyGrade !== 'all' && s.grade !== state.studyGrade) return false;
      if (state.studyVerdict === 'none' && s.verdict !== null) return false;
      if (state.studyVerdict !== 'all' && state.studyVerdict !== 'none' && s.verdict !== state.studyVerdict) return false;
      if (q) {
        var hay = (s.folder + ' ' + s.title + ' ' + s.question + ' ' + s.summary + ' ' + (s.verdict || '')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    el('studies-count').textContent = hits.length + ' of ' + state.data.studies.length + ' studies';
    var list = el('studies-list');
    if (!hits.length) {
      list.innerHTML = '<p class="muted">No studies match these filters.</p>';
      return;
    }
    list.innerHTML = hits.map(function (s) {
      var repUrl = state.data.repo_blob_base + s.report;
      var reproLink = s.reproduce
        ? '<a href="' + escapeHtml(state.data.repo_blob_base + s.reproduce) + '" target="_blank" rel="noopener noreferrer">Reproduce ↗</a>'
        : '';
      var sup = s.superseded_by ? '<span class="muted">Superseded by <code>' + escapeHtml(s.superseded_by) + '</code></span>' : '';
      return '<article class="study-card">' +
        '<div class="study-top">' +
          '<span class="study-date">' + escapeHtml(s.date + ' · ' + s.folder) + '</span>' +
          '<div class="badge-row">' +
            '<span class="badge badge-neutral">' + escapeHtml(s.grade) + '</span>' +
            '<span class="badge badge-neutral">' + escapeHtml(s.category) + '</span>' +
            verdictBadge(s.verdict) +
          '</div>' +
        '</div>' +
        '<h3 class="study-title"><a href="' + escapeHtml(repUrl) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(s.question) + '</a></h3>' +
        '<p class="study-summary">' + escapeHtml(s.summary) + '</p>' +
        '<div class="study-foot">' +
          '<a href="' + escapeHtml(repUrl) + '" target="_blank" rel="noopener noreferrer">Read report ↗</a>' +
          reproLink +
          sup +
        '</div>' +
      '</article>';
    }).join('');
  }

  function renderDisclosures() {
    el('disclosures-list').innerHTML = state.data.disclosures.map(function (line) {
      return '<li>' + escapeHtml(line) + '</li>';
    }).join('');
  }

  function bindControls() {
    el('model-filter').addEventListener('change', function (e) {
      if (!state.data) return;
      state.model = e.target.value;
      renderChartAndTable(currentBenchmark());
    });
    el('setup-filter').addEventListener('change', function (e) {
      if (!state.data) return;
      state.setup = e.target.value;
      renderChartAndTable(currentBenchmark());
    });
    el('toggle-frontier').addEventListener('change', function (e) {
      if (!state.data) return;
      state.showFrontier = e.target.checked;
      renderChartAndTable(currentBenchmark());
    });
    el('toggle-ci').addEventListener('change', function (e) {
      if (!state.data) return;
      state.showCi = e.target.checked;
      renderChartAndTable(currentBenchmark());
    });
    el('toggle-log').addEventListener('change', function (e) {
      if (!state.data) return;
      state.logScale = e.target.checked;
      renderChartAndTable(currentBenchmark());
    });
    document.querySelectorAll('#benchmark-table th[data-sort]').forEach(function (th) {
      th.addEventListener('click', function () {
        if (!state.data) return;
        var key = th.getAttribute('data-sort');
        if (state.sortKey === key) state.sortDir *= -1;
        else { state.sortKey = key; state.sortDir = key === 'pass_rate' ? -1 : 1; }
        renderChartAndTable(currentBenchmark());
      });
    });
    el('study-search').addEventListener('input', function (e) {
      if (!state.data) return;
      state.studyQuery = e.target.value;
      renderStudies();
    });
    el('study-category').addEventListener('change', function (e) {
      if (!state.data) return;
      state.studyCategory = e.target.value;
      renderStudies();
    });
    el('study-grade').addEventListener('change', function (e) {
      if (!state.data) return;
      state.studyGrade = e.target.value;
      renderStudies();
    });
    el('study-verdict').addEventListener('change', function (e) {
      if (!state.data) return;
      state.studyVerdict = e.target.value;
      renderStudies();
    });
    var resizeTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (state.data) renderChartAndTable(currentBenchmark());
      }, 120);
    });
  }

  initTheme();
  bindControls();

  fetch('./data.json')
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' loading data.json');
      return r.json();
    })
    .then(function (data) {
      state.data = data;
      el('model-filter').disabled = false;
      el('setup-filter').disabled = false;
      renderAllBenchmarkViews();
      renderRecipes();
      renderStudies();
      renderDisclosures();
    })
    .catch(function (err) {
      el('benchmark-banner').innerHTML = '<strong>Could not load scoreboard data:</strong> ' + escapeHtml(err.message);
    });
})();
