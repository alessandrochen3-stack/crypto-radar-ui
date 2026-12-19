const DAY = 86400;
const ROME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const GROUP_COLORS = {
  TL_L1: '#79c7ff', TR_DEFI: '#87e9ca', BL_INFRA: '#c9a7ff', BR_MEME: '#ffac84',
};
const positive = value => Number.isFinite(value) && value > 0;
const rawReturn = (end, start) => positive(end) && positive(start) ? (end / start - 1) * 100 : null;

function atOrBefore(timestamps, target) {
  let lo = 0;
  let hi = timestamps.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (timestamps[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

export function factorIndex(factorTs, anchorTs) {
  return atOrBefore(factorTs, anchorTs);
}

export function vrs(endVal, deltaDays) {
  return Number.isFinite(endVal) ? endVal / Math.sqrt(Math.max(deltaDays, 0.25)) : null;
}

function romeTime(timestamp, rounded) {
  const { year, month, day, hour, minute } = Object.fromEntries(
    ROME.formatToParts(timestamp * 1000).map(({ type, value }) => [type, value]),
  );
  const date = rounded ? `${month}-${day}` : `${year}-${month}-${day}`;
  const minutes = rounded ? (Number(minute) < 30 ? '00' : '30') : minute;
  return `${date} ${hour}:${minutes}`;
}

export function anchorCommand(timestamp) {
  return `/anchor ${romeTime(timestamp, true)}`;
}

export function computeRadar(data, i0, mode, { sector = 'all', hideThin = true } = {}) {
  const { ts, factor_ts, groups, coins } = data;
  const k = factorIndex(factor_ts, ts[i0]);
  const lagged = factor_ts[k] <= ts[i0];
  const last = ts.length - 1;
  const btc = coins.BTC.closes;
  const btcLog = mode === 'beta' ? new Float64Array(ts.length - i0) : null;
  if (btcLog) {
    for (let i = i0; i <= last; i++) {
      btcLog[i - i0] = positive(btc[i]) && positive(btc[i0]) ? Math.log(btc[i] / btc[i0]) : NaN;
    }
  }

  const rows = [];
  let benchmark = null;
  const members = sector === 'all' ? null : new Set(groups[sector]);
  for (const [coin, meta] of Object.entries(coins)) {
    if (coin !== 'BTC' && ((members && !members.has(coin)) || (hideThin && meta.thin))) continue;
    if (coin === 'BTC' && mode === 'beta') continue;
    const c = meta.closes;
    const start = c[i0];
    const beta = lagged ? meta.beta[k] : null;
    const total = lagged ? meta.s_tot[k] : null;
    const residual = lagged ? meta.s_res[k] : null;
    const stale = meta.stale || !positive(start) || (mode === 'vol' && !positive(total)) ||
      (mode === 'beta' && (!positive(residual) || !Number.isFinite(beta) || !positive(btc[i0])));
    const raw = rawReturn(c[last], start);
    let curve = null;
    if (positive(start) && (mode === 'raw' || !stale)) {
      curve = new Float64Array(ts.length - i0);
      for (let i = i0; i <= last; i++) {
        const j = i - i0;
        if (!positive(c[i])) curve[j] = NaN;
        else if (mode === 'raw') curve[j] = (c[i] / start - 1) * 100;
        else if (mode === 'vol') curve[j] = Math.log(c[i] / start) / total;
        else curve[j] = (Math.log(c[i] / start) - beta * btcLog[j]) / residual;
      }
    }
    const end = curve?.at(-1);
    const endVal = Number.isFinite(end) ? end : null;
    const row = {
      coin, meta, stale, beta, total, residual, raw, curve, endVal,
      vrs: mode === 'raw' ? null : vrs(endVal, (ts[last] - ts[i0]) / DAY),
    };
    if (coin === 'BTC') benchmark = row;
    else rows.push(row);
  }
  const ranked = rows.filter(row => row.endVal !== null && (mode === 'raw' || !row.stale))
    .sort((a, b) => b.endVal - a.endVal || a.coin.localeCompare(b.coin));
  return { rows, benchmark, top: ranked.slice(0, 5), bottom: ranked.slice(-5).reverse(), i0 };
}

export function validate(data) {
  const { ts, btc_ohlc, factor_ts, groups, coins } = data;
  if (data.schema_version !== 1 || !Number.isFinite(data.generated_at_s) || !data.anchor ||
      !Array.isArray(ts) || !ts.length || !ts.every((t, i) => Number.isFinite(t) && (!i || t - ts[i - 1] === 900)) ||
      !Array.isArray(btc_ohlc) || btc_ohlc.length !== ts.length ||
      !btc_ohlc.every(bar => bar.length === 4 && bar.every(positive)) ||
      !Array.isArray(factor_ts) || !factor_ts.length ||
      !factor_ts.every((t, i) => Number.isFinite(t) && (!i || t > factor_ts[i - 1])) ||
      !groups || !Object.keys(GROUP_COLORS).every(key => Array.isArray(groups[key])) ||
      !coins?.BTC || !Object.values(coins).every(row => row.closes?.length === ts.length &&
        ['beta', 's_tot', 's_res'].every(key => row[key]?.length === factor_ts.length) &&
        Array.isArray(row.badges) && row.derivs)) {
    throw new Error('Unexpected radar data format');
  }
  return data;
}

const fmt = (n, digits = 2) => Number.isFinite(n) ? n.toFixed(digits) : '—';
const escape = input => String(input).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

function coinColor(row) {
  let hue = 0;
  for (const letter of row.coin) hue = (hue * 31 + letter.charCodeAt(0)) % 360;
  return `hsl(${hue} 79% 70%)`;
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const MIN_SPAN = 4;
const BTC_COLOR = '#63c9ff';
const AXIS_FONT = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
const dollars = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const priceText = value => '$' + dollars.format(value);
const shortRome = timestamp => romeTime(timestamp, false).slice(5);
const signed = (value, digits, unit = '') => Number.isFinite(value)
  ? (value > 0 ? '+' : '') + value.toFixed(digits) + unit : '—';

export function computeViewRadar(data, anchorIdx, viewStartIdx, mode, rebase, options) {
  return computeRadar(data, rebase === 'window' ? viewStartIdx : anchorIdx, mode, options);
}

function surface(canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const pxWidth = Math.round(width * dpr);
  const pxHeight = Math.round(height * dpr);
  if (!pxWidth || !pxHeight) return null;
  if (canvas.width !== pxWidth || canvas.height !== pxHeight) {
    canvas.width = pxWidth;
    canvas.height = pxHeight;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(pxWidth / width, 0, 0, pxHeight / height, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.font = AXIS_FONT;
  ctx.textBaseline = 'middle';
  return { ctx, width, height };
}

function plotBounds(width) {
  return { left: 8, right: Math.max(9, width - 106) };
}

function line(ctx, x1, y1, x2, y2, color, dash = []) {
  ctx.strokeStyle = color;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.setLineDash([]);
}

function trace(ctx, start, end, valueAt, x, y) {
  ctx.beginPath();
  let connected = false;
  for (let i = start; i <= end; i++) {
    const value = valueAt(i);
    if (!Number.isFinite(value)) {
      connected = false;
      continue;
    }
    if (connected) ctx.lineTo(x(i), y(value));
    else ctx.moveTo(x(i), y(value));
    connected = true;
  }
}

function badge(ctx, text, x, y, width, background, color) {
  ctx.fillStyle = background;
  ctx.fillRect(x, y - 7, width, 14);
  ctx.textAlign = 'center';
  ctx.fillStyle = color;
  ctx.fillText(text, x + width / 2, y, width - 4);
}

function drawPane(canvas, isBtc, view) {
  const target = surface(canvas);
  if (!target) return;
  const { ctx, width, height } = target;
  const { data, btcPrices, start, end, anchor, cursor, mode, series } = view;
  const { left, right } = plotBounds(width);
  const top = 14;
  const bottom = Math.max(top + 1, height - (isBtc ? 20 : 10));
  const x = i => left + (i - start) / Math.max(1, end - start) * (right - left);
  const prices = btcPrices;
  let min = Infinity;
  let max = -Infinity;
  const values = isBtc ? [i => prices[i]] : series.map(row => row.valueAt);
  for (const valueAt of values) {
    for (let i = start; i <= end; i++) {
      const value = valueAt(i);
      if (!Number.isFinite(value)) continue;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  const hasValues = Number.isFinite(min);
  if (!hasValues) [min, max] = [-1, 1];
  const padding = (max - min || (isBtc ? Math.max(max * .001, 1) : 1)) * .06;
  min -= padding;
  max += padding;
  const y = value => bottom - (value - min) / (max - min) * (bottom - top);
  const unit = mode === 'raw' ? '%' : 'σ';
  const ticks = clamp(Math.floor((bottom - top) / 32), 2, 6);
  ctx.fillStyle = '#111824';
  ctx.fillRect(right, 0, width - right, height);
  line(ctx, right, 0, right, bottom, '#293545');
  for (let step = 0; step <= ticks; step++) {
    const ratio = step / ticks;
    const value = min + (max - min) * ratio;
    const py = y(value);
    line(ctx, left, py, right, py, '#202a38');
    ctx.textAlign = 'right';
    ctx.fillStyle = '#a4b3c5';
    if (hasValues) ctx.fillText(isBtc ? priceText(value) : fmt(value, 1) + unit, width - 5, py, 48);
  }
  const timeTicks = clamp(Math.floor((right - left) / 90), 2, 8);
  for (let step = 0; step <= timeTicks; step++) {
    const idx = Math.round(start + (end - start) * step / timeTicks);
    const px = x(idx);
    line(ctx, px, top, px, bottom, '#202a38');
    if (isBtc) {
      ctx.textAlign = step === 0 ? 'left' : step === timeTicks ? 'right' : 'center';
      ctx.fillStyle = '#a4b3c5';
      ctx.fillText(shortRome(data.ts[idx]), px, bottom + 12);
    }
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(left, 0, right - left, bottom + 1);
  ctx.clip();
  const anchorValue = isBtc ? prices[anchor] : 0;
  if (anchorValue >= min && anchorValue <= max) {
    line(ctx, left, y(anchorValue), right, y(anchorValue), '#70b4a7', [2, 3]);
  }
  if (isBtc) {
    const gradient = ctx.createLinearGradient(0, top, 0, bottom);
    gradient.addColorStop(0, '#399dd960');
    gradient.addColorStop(1, '#399dd907');
    const valueAt = i => prices[i];
    trace(ctx, start, end, valueAt, x, y);
    ctx.lineTo(x(end), bottom);
    ctx.lineTo(x(start), bottom);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();
    trace(ctx, start, end, valueAt, x, y);
    ctx.strokeStyle = BTC_COLOR;
    ctx.lineWidth = 1.65;
    ctx.stroke();
  } else {
    for (const row of series) {
      trace(ctx, start, end, row.valueAt, x, y);
      ctx.strokeStyle = row.color;
      ctx.globalAlpha = row.highlight ? 1 : .24;
      ctx.lineWidth = row.strong ? 2 : row.highlight ? 1.4 : .8;
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1;
  if (anchor >= start && anchor <= end) {
    line(ctx, x(anchor), 0, x(anchor), bottom, '#58bdab', [5, 3]);
  }
  if (cursor != null) {
    line(ctx, x(cursor), 0, x(cursor), bottom, '#b8c5d5', [3, 3]);
    const cursorValue = isBtc ? prices[cursor] : view.focused?.valueAt(cursor);
    if (Number.isFinite(cursorValue)) {
      ctx.fillStyle = isBtc ? BTC_COLOR : view.focused.color;
      ctx.beginPath();
      ctx.arc(x(cursor), y(cursorValue), 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  ctx.fillStyle = '#bdd0e3';
  ctx.textAlign = 'left';
  ctx.fillText(isBtc ? 'BTC / USD' : 'ALTS · ' + (mode === 'raw' ? 'RAW %' : mode === 'vol' ? 'VOL' : 'BETA+VOL'), left + 3, 7);
  if (isBtc) {
    const last = prices.at(-1);
    const arrow = last > max ? '↑' : last < min ? '↓' : '';
    badge(ctx, arrow + priceText(last), right + 3, clamp(y(last), top, bottom - 2),
      66, '#2174a6', '#fff');
    if (cursor != null) {
      const stamp = shortRome(data.ts[cursor]);
      const size = ctx.measureText(stamp).width + 8;
      badge(ctx, stamp, clamp(x(cursor) - size / 2, left, right - size), bottom + 12, size, '#3c4c62', '#fff');
    }
  } else {
    const spacing = 15;
    const capacity = Math.max(0, Math.floor((bottom - top) / spacing) + 1);
    const labels = series.filter(row => row.highlight && Number.isFinite(row.valueAt(end)))
      .sort((a, b) => b.priority - a.priority).slice(0, capacity)
      .map(row => ({ row, target: y(row.valueAt(end)) })).sort((a, b) => a.target - b.target);
    let next = top;
    for (let i = 0; i < labels.length; i++) {
      const { row, target } = labels[i];
      const position = clamp(target, next, bottom - (labels.length - 1 - i) * spacing);
      next = position + spacing;
      line(ctx, right, target, right + 6, position, row.color);
      badge(ctx, row.coin, right + 6, position, 49, '#202e3d', row.color);
    }
    if (!hasValues) {
      ctx.fillStyle = '#a4b3c5';
      ctx.fillText('No alt values in this range', left + 5, (top + bottom) / 2);
    }
  }
}

function drawOverview(canvas, prices) {
  const target = surface(canvas);
  if (!target) return;
  const { ctx, width, height } = target;
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  trace(ctx, 0, prices.length - 1, i => prices[i], i => i / (prices.length - 1) * width,
    price => height - 4 - (price - min) / (max - min || 1) * (height - 8));
  ctx.strokeStyle = '#669bb6';
  ctx.stroke();
}

function startApp() {
  const byId = id => document.getElementById(id);
  const alts = byId('alts');
  const btc = byId('btc');
  const overview = byId('overview');
  const drawer = byId('filters');
  const table = byId('rankings');
  const refresh = byId('refresh');
  const status = byId('status');
  const pinned = new Set();
  let data, btcPrices, cursor, localAnchor, view, model, mathCache, statusTimer, frame;
  let mode = 'beta', rebase = 'anchor', sector = 'all', horizon = 'anchor';
  let sort = 'endVal', ascending = false, focus = '', split = 65;
  let start = 0, end = 0;

  function showStatus(message, temporary = false) {
    clearTimeout(statusTimer);
    status.textContent = message;
    status.hidden = !message;
    if (temporary) statusTimer = setTimeout(() => showStatus(''), 2400);
  }

  function pressed(group, value) {
    for (const button of byId(group).querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.value === value));
    }
  }

  function anchorIndex() {
    const { ts, anchor } = data;
    const timestamp = localAnchor ?? (Number.isFinite(anchor.ts) ? anchor.ts : ts.at(-1) - DAY);
    return atOrBefore(ts, timestamp);
  }

  function setRange(left, right) {
    const last = data.ts.length - 1;
    const span = clamp(Math.round(right - left), Math.min(MIN_SPAN, last), last);
    start = clamp(Math.round(left), 0, last - span);
    end = start + span;
    if (cursor != null) cursor = clamp(cursor, start, end);
    schedule();
  }

  function setHorizon() {
    const last = data.ts.length - 1;
    if (horizon === 'anchor') {
      const anchor = anchorIndex();
      const margin = Math.max(2, Math.ceil((last - anchor) * .04));
      setRange(Math.min(anchor - margin, last - MIN_SPAN), last);
    } else {
      setRange(last - Number(horizon) * 4 + 1, last);
    }
  }

  function customRange(left, right) {
    if (horizon) {
      horizon = '';
      pressed('horizons', horizon);
    }
    setRange(left, right);
  }

  function describe(row) {
    const { meta, beta, total, residual, coin } = row;
    const values = [
      ['24h Vol', Number.isFinite(meta.vol24m) ? `$${fmt(meta.vol24m, 1)}M` : '—'],
      ['β₇d', fmt(beta)], ['σ_tot', fmt(total, 4)], ['σ_res', fmt(residual, 4)],
      ['OI7 z', fmt(meta.derivs.oi7)], ['FND z', fmt(meta.derivs.fnd)],
      ['LIQ L z', fmt(meta.derivs.liq_l)], ['LIQ S z', fmt(meta.derivs.liq_s)],
    ];
    return `<tr class="detail"><td colspan="4"><dl>${values.map(([key, val]) =>
      `<div><dt>${key}</dt><dd>${val}</dd></div>`).join('')}</dl>
      <button data-copy="${coin}" aria-label="Copy ${coin}">Copy Coin</button></td></tr>`;
  }

  function renderDrawer() {
    if (!drawer.open || !model) return;
    const { rows, visible, staleCount } = model;
    const query = byId('search').value.trim().toUpperCase();
    const focusSelect = byId('focus');
    const choices = '<option value="">Auto leader</option>' + rows.map(row =>
      `<option value="${escape(row.coin)}">${escape(row.coin)}</option>`).join('');
    if (focusSelect.innerHTML !== choices) focusSelect.innerHTML = choices;
    focusSelect.value = rows.some(row => row.coin === focus) ? focus : '';
    byId('stale-count').textContent = '(' + staleCount + ')';
    byId('unit').textContent = mode === 'raw' ? 'Val %' : 'Val dσ';
    const matching = visible.filter(row => row.coin.toUpperCase().includes(query)).sort((a, b) => {
      if (mode !== 'raw' && a.stale !== b.stale) return Number(a.stale) - Number(b.stale);
      const x = a[sort];
      const y = b[sort];
      if (x === y) return a.coin.localeCompare(b.coin);
      if (x == null) return 1;
      if (y == null) return -1;
      return (ascending ? 1 : -1) * (typeof x === 'number' ? x - y : x.localeCompare(y));
    });
    const restore = table.contains(document.activeElement) ? document.activeElement.dataset.coin : '';
    table.innerHTML = matching.map(row => {
      const coin = escape(row.coin);
      const open = pinned.has(row.coin);
      const flags = [open && 'PIN', row.meta.thin && 'THIN', row.stale && 'STALE', ...row.meta.badges]
        .filter(Boolean).map(flag => `<span class="flag">${escape(flag)}</span>`).join('');
      return `<tr class="${open ? 'pinned' : ''}">
        <td><button data-coin="${coin}" aria-pressed="${open}" aria-label="Pin ${coin}"
          style="color:${row.color}">${coin}</button>${flags}</td>
        <td>${fmt(row.endVal)}</td><td>${fmt(row.vrs)}</td><td>${fmt(row.raw)}</td>
        </tr>${open ? describe({ ...row, coin }) : ''}`;
    }).join('') || '<tr><td colspan="4">No matching symbols.</td></tr>';
    if (restore) table.querySelector(`button[data-coin="${CSS.escape(restore)}"]`)?.focus({ preventScroll: true });
  }

  function buildModel() {
    const anchor = anchorIndex();
    const base = rebase === 'window' ? start : anchor;
    const hideThin = byId('thin').checked;
    const key = [base, mode, sector, hideThin].join(':');
    if (mathCache?.key !== key) {
      mathCache = { key, result: computeViewRadar(data, anchor, start, mode, rebase, { sector, hideThin }) };
    }
    const { rows, benchmark, i0 } = mathCache.result;
    const summarize = row => {
      const valueAt = i => row.curve?.[i - i0];
      const val = valueAt(end);
      const endVal = Number.isFinite(val) ? val : null;
      return { ...row, valueAt, endVal, color: coinColor(row),
        raw: rawReturn(row.meta.closes[end], row.meta.closes[i0]),
        vrs: mode === 'raw' ? null : vrs(endVal, (data.ts[end] - data.ts[i0]) / DAY) };
    };
    const altRows = rows.map(summarize);
    const allowed = byId('stale').checked ? altRows.filter(row => !row.stale) : altRows;
    const ranked = allowed.filter(row => row.endVal !== null && (mode === 'raw' || !row.stale))
      .sort((a, b) => b.endVal - a.endVal || a.coin.localeCompare(b.coin));
    const topN = Number(byId('top-n').value);
    const focused = allowed.find(row => row.coin === focus) ?? ranked[0];
    const leaders = ranked.slice(0, topN || 5);
    const visible = topN ? allowed.filter(row => leaders.includes(row) || pinned.has(row.coin) || row === focused) : allowed;
    const laggards = topN ? [] : ranked.slice(-5);
    const highlighted = new Set([...leaders, ...laggards]);
    const priority = row => row === focused ? 4 : pinned.has(row.coin) ? 3 : highlighted.has(row) ? 2 : 0;
    const series = visible.map(row => ({ ...row, highlight: priority(row) > 0,
      strong: priority(row) >= 3, priority: priority(row) })).filter(row => row.curve);
    if (benchmark?.curve) series.push({ ...summarize(benchmark), color: '#e8d294', highlight: true, priority: 1 });
    series.sort((a, b) => a.priority - b.priority);
    model = { rows: [...allowed].sort((a, b) => a.coin.localeCompare(b.coin)), visible,
      staleCount: altRows.filter(row => row.stale).length };
    view = { data, btcPrices, start, end, anchor, mode, series, focused };
    renderDrawer();
  }

  function updateReadout() {
    const i = cursor ?? end;
    const base = rebase === 'window' ? start : view.anchor;
    const focused = view.focused;
    const stamp = shortRome(data.ts[i]) + ' (Rome)';
    byId('hud-time').textContent = stamp;
    byId('hud-time').dateTime = new Date(data.ts[i] * 1000).toISOString();
    const btcText = `BTC ${priceText(btcPrices[i])} (${signed(rawReturn(btcPrices[i], btcPrices[base]), 1, '%')})`;
    byId('hud-btc').textContent = btcText;
    const alt = byId('hud-alt');
    alt.textContent = focused ? `${focused.coin} ${signed(focused.valueAt(i), 2, mode === 'raw' ? '%' : 'σ')}` : '';
    alt.style.color = focused?.color ?? '';
    byId('readout').title = [stamp, btcText, alt.textContent].filter(Boolean).join(' | ');
  }

  function syncRange() {
    const last = data.ts.length - 1;
    byId('selection').style.left = (last ? start * 100 / last : 0) + '%';
    byId('selection').style.right = (last ? (last - end) * 100 / last : 0) + '%';
    const minSpan = Math.min(MIN_SPAN, last);
    for (const [id, min, max, now] of [
      ['range-start', 0, end - minSpan, start], ['range-end', start + minSpan, last, end],
    ]) {
      const handle = byId(id);
      handle.setAttribute('aria-valuemin', min);
      handle.setAttribute('aria-valuemax', max);
      handle.setAttribute('aria-valuenow', now);
      handle.setAttribute('aria-valuetext', shortRome(data.ts[now]) + ' Rome');
    }
  }

  function schedule(rebuild = true) {
    if (rebuild) view = null;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!data) return;
      if (!view) {
        buildModel();
        syncRange();
      }
      view.cursor = cursor;
      updateReadout();
      drawPane(alts, false, view);
      drawPane(btc, true, view);
    });
  }

  function freshness() {
    if (!data) return;
    const minutes = Math.max(0, Math.floor((Date.now() / 1000 - data.generated_at_s) / 60));
    byId('freshness').textContent = `Updated ${minutes}m ago`;
    byId('freshness').classList.toggle('late', minutes > 20);
  }

  async function load() {
    if (refresh.disabled) return;
    refresh.disabled = true;
    try {
      const response = await fetch('./latest.json?t=' + Date.now(), { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const next = validate(await response.json());
      const previous = data;
      const cursorTs = previous?.ts[cursor];
      data = next;
      btcPrices = data.btc_ohlc.map(bar => bar[3]);
      mathCache = null;
      cursor = cursorTs == null ? null : atOrBefore(data.ts, cursorTs);
      if (horizon) setHorizon();
      else {
        const last = data.ts.length - 1;
        const span = end - start;
        const right = end === previous.ts.length - 1 ? last : atOrBefore(data.ts, previous.ts[end]);
        setRange(right - span, right);
      }
      byId('set-anchor').disabled = false;
      byId('copy-anchor').disabled = false;
      showStatus('');
      freshness();
      drawOverview(overview, btcPrices);
    } catch (error) {
      showStatus(`Refresh failed (${error.message}).${data ? ' Showing last loaded data.' : ''}`);
      if (!data) byId('freshness').textContent = 'Data unavailable';
    } finally {
      refresh.disabled = false;
    }
  }

  function fallbackCopy(value) {
    const input = document.createElement('textarea');
    input.value = value;
    input.readOnly = true;
    input.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    (drawer.open ? drawer : document.body).append(input);
    input.select();
    try {
      if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
    } finally {
      input.remove();
    }
  }

  async function copy(value) {
    try {
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(value);
        } catch {
          fallbackCopy(value);
        }
      } else fallbackCopy(value);
      showStatus('Copied', true);
    } catch {
      showStatus(value);
    }
  }

  function select(group, handler) {
    byId(group).addEventListener('click', event => {
      const button = event.target.closest('button[data-value]');
      if (!button) return;
      handler(button.dataset.value);
      pressed(group, button.dataset.value);
      schedule();
    });
  }
  select('modes', value => { mode = value; });
  select('rebase', value => { rebase = value; });
  select('sectors', value => { sector = value; });
  select('horizons', value => {
    horizon = value;
    cursor = null;
    if (data) setHorizon();
  });
  for (const id of ['thin', 'stale', 'top-n']) byId(id).addEventListener('change', () => schedule());
  byId('focus').addEventListener('change', event => {
    focus = event.target.value;
    schedule();
  });
  byId('search').addEventListener('input', renderDrawer);
  byId('open-filters').addEventListener('click', () => {
    drawer.showModal();
    renderDrawer();
  });
  byId('close-filters').addEventListener('click', () => drawer.close());
  drawer.addEventListener('click', event => {
    if (event.target === drawer && event.clientX < drawer.getBoundingClientRect().left) drawer.close();
  });
  byId('set-anchor').addEventListener('click', () => {
    localAnchor = data.ts[cursor ?? end];
    if (horizon === 'anchor') setHorizon();
    schedule();
    showStatus('Anchor set · ' + shortRome(localAnchor), true);
  });
  byId('copy-anchor').addEventListener('click', () => copy(anchorCommand(data.ts[anchorIndex()])));
  refresh.addEventListener('click', load);

  document.querySelector('thead').addEventListener('click', event => {
    const button = event.target.closest('[data-sort]');
    if (!button) return;
    const field = button.dataset.sort;
    ascending = sort === field ? !ascending : field === 'coin';
    sort = field;
    document.querySelector('th[aria-sort]')?.removeAttribute('aria-sort');
    button.closest('th').setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
    renderDrawer();
  });
  table.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (button?.dataset.copy) copy(button.dataset.copy);
    const coin = button?.dataset.coin;
    if (!coin) return;
    if (pinned.has(coin)) pinned.delete(coin);
    else pinned.add(coin);
    schedule();
  });

  function selectCursor(fraction) {
    cursor = Math.round(start + clamp(fraction, 0, 1) * (end - start));
    schedule(false);
  }

  function zoom(span, center, fraction) {
    const width = clamp(Math.round(span), MIN_SPAN, data.ts.length - 1);
    const left = center - width * fraction;
    customRange(left, left + width);
  }

  function attachChart(canvas) {
    const pointers = new Map();
    let drag, pinch, holdTimer;
    const localX = event => event.clientX - canvas.getBoundingClientRect().left;
    const bounds = () => plotBounds(canvas.getBoundingClientRect().width);
    function fraction(x) {
      const { left, right } = bounds();
      return clamp((x - left) / (right - left), 0, 1);
    }
    function beginDrag(x, pan = false) {
      drag = { x, start, end, pan, hold: false };
    }
    function beginPinch() {
      const [a, b] = pointers.values();
      const middle = fraction((a + b) / 2);
      pinch = { distance: Math.max(1, Math.abs(a - b)), span: end - start, center: start + (end - start) * middle };
      cursor = null;
    }

    canvas.addEventListener('pointerdown', event => {
      if (!data || event.button !== 0 || pointers.size >= 2) return;
      const x = localX(event);
      pointers.set(event.pointerId, x);
      canvas.setPointerCapture(event.pointerId);
      clearTimeout(holdTimer);
      if (pointers.size === 2) {
        beginPinch();
        return;
      }
      beginDrag(x);
      if (event.pointerType === 'mouse') selectCursor(fraction(x));
      else holdTimer = setTimeout(() => {
        drag.hold = true;
        selectCursor(fraction(x));
      }, 300);
    });
    canvas.addEventListener('pointermove', event => {
      if (!data) return;
      const x = localX(event);
      if (!pointers.has(event.pointerId)) {
        if (!pointers.size && event.pointerType === 'mouse') selectCursor(fraction(x));
        return;
      }
      pointers.set(event.pointerId, x);
      if (pinch) {
        const [a, b] = pointers.values();
        zoom(pinch.span * pinch.distance / Math.max(1, Math.abs(a - b)), pinch.center, fraction((a + b) / 2));
        return;
      }
      const dx = x - drag.x;
      if (drag.hold) selectCursor(fraction(x));
      else if (drag.pan || Math.abs(dx) >= 5) {
        clearTimeout(holdTimer);
        drag.pan = true;
        const { left, right } = bounds();
        const shift = Math.round(dx * (drag.end - drag.start) / (right - left));
        cursor = null;
        customRange(drag.start - shift, drag.end - shift);
      }
    });
    function release(event) {
      if (!pointers.has(event.pointerId)) return;
      clearTimeout(holdTimer);
      const wasPinching = Boolean(pinch);
      pointers.delete(event.pointerId);
      pinch = null;
      if (pointers.size) beginDrag(pointers.values().next().value, true);
      else if (!wasPinching && !drag.pan && !drag.hold && event.type === 'pointerup') {
        selectCursor(fraction(localX(event)));
      }
    }
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, release);
    canvas.addEventListener('wheel', event => {
      if (!data) return;
      event.preventDefault();
      const f = fraction(localX(event));
      const span = end - start;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 300 : 1);
      zoom(span * Math.exp(clamp(delta * .0025, -1.5, 1.5)), start + span * f, f);
      selectCursor(f);
    }, { passive: false });
    canvas.addEventListener('keydown', event => {
      if (!data || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      cursor = clamp((cursor ?? end) + (event.key === 'ArrowLeft' ? -1 : 1), start, end);
      schedule(false);
    });
  }

  const range = byId('range');
  let rangeDrag;
  function adjustRange(kind, left, right, delta) {
    const last = data.ts.length - 1;
    const minSpan = Math.min(MIN_SPAN, last);
    cursor = null;
    if (kind === 'start') customRange(clamp(left + delta, 0, right - minSpan), right);
    else if (kind === 'end') customRange(left, clamp(right + delta, left + minSpan, last));
    else customRange(left + delta, right + delta);
  }
  range.addEventListener('pointerdown', event => {
    if (!data || rangeDrag || event.button !== 0) return;
    const kind = event.target.closest('[data-drag]')?.dataset.drag;
    const box = range.getBoundingClientRect();
    const last = data.ts.length - 1;
    const f = clamp((event.clientX - box.left) / box.width, 0, 1);
    if (!kind) {
      const span = end - start;
      customRange(f * last - span / 2, f * last + span / 2);
    }
    rangeDrag = { id: event.pointerId, x: event.clientX, kind: kind ?? 'pan', start, end };
    range.setPointerCapture(event.pointerId);
  });
  range.addEventListener('pointermove', event => {
    if (rangeDrag?.id !== event.pointerId) return;
    const delta = Math.round((event.clientX - rangeDrag.x) / range.clientWidth * (data.ts.length - 1));
    adjustRange(rangeDrag.kind, rangeDrag.start, rangeDrag.end, delta);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    range.addEventListener(type, event => {
      if (rangeDrag?.id === event.pointerId) rangeDrag = null;
    });
  }
  range.addEventListener('keydown', event => {
    if (!data || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    const kind = event.target.dataset.drag;
    if (!kind) return;
    event.preventDefault();
    adjustRange(kind, start, end, (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 8 : 1));
  });

  const panes = byId('panes');
  const splitter = byId('splitter');
  function resizeSplit(value) {
    split = clamp(Math.round(value), 40, 80);
    panes.style.setProperty('--alt', split + 'fr');
    panes.style.setProperty('--btc', (100 - split) + 'fr');
    splitter.setAttribute('aria-valuenow', split);
    schedule(false);
  }
  splitter.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    splitter.setPointerCapture(event.pointerId);
  });
  splitter.addEventListener('pointermove', event => {
    if (!splitter.hasPointerCapture(event.pointerId)) return;
    const box = panes.getBoundingClientRect();
    const handle = splitter.offsetHeight;
    resizeSplit((event.clientY - box.top - handle / 2) * 100 / Math.max(1, box.height - handle));
  });
  splitter.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    resizeSplit({ ArrowUp: split - 2, ArrowDown: split + 2, Home: 40, End: 80 }[event.key]);
  });

  attachChart(alts);
  attachChart(btc);
  const observer = new ResizeObserver(() => {
    if (!data) return;
    drawOverview(overview, btcPrices);
    schedule(false);
  });
  for (const element of [alts, btc, overview]) observer.observe(element);

  function initTelegram() {
    const webApp = window.Telegram?.WebApp;
    for (const method of ['ready', 'expand', 'disableVerticalSwipes']) {
      try {
        webApp?.[method]?.();
      } catch {
        // The charts also run outside Telegram and in older clients.
      }
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initTelegram, { once: true });
  else initTelegram();
  load();
  setInterval(load, 15 * 60 * 1000);
  setInterval(freshness, 15 * 1000);
}

if (typeof document !== 'undefined') startApp();
