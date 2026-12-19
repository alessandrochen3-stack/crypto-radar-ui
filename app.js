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

function validate(data) {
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

function geometry(width, height) {
  return { left: 47, right: width - 58, width, height, split: Math.round(height * .24), bottom: height - 23 };
}

function drawChart(ctx, g, data, result, mode, focus, highlighted, pinned) {
  const { width, height, left, right, split, bottom } = g;
  ctx.clearRect(0, 0, width, height);
  if (!data || !result) return;

  const { ts, btc_ohlc } = data;
  const { i0, benchmark, rows } = result;
  const x = i => left + i / Math.max(ts.length - 1, 1) * (right - left);
  const xAnchor = x(i0);
  const top = 23;
  const chartTop = split + 21;
  const high = Math.max(...btc_ohlc.map(bar => bar[1]));
  const low = Math.min(...btc_ohlc.map(bar => bar[2]));
  const btcY = price => split - 4 - (price - low) / (high - low || 1) * (split - top - 4);

  let min = 0;
  let max = 0;
  for (const row of benchmark ? [...rows, benchmark] : rows) {
    if (!row.curve) continue;
    for (const val of row.curve) {
      if (!Number.isFinite(val)) continue;
      if (val < min) min = val;
      if (val > max) max = val;
    }
  }
  const pad = (max - min || 1) * .06;
  min -= pad;
  max += pad;
  const y = value => bottom - (value - min) / (max - min) * (bottom - chartTop);
  const font = '10px system-ui, sans-serif';
  ctx.font = font;
  ctx.textBaseline = 'middle';

  function gridLine(py, text) {
    ctx.strokeStyle = '#283343';
    ctx.beginPath();
    ctx.moveTo(left, py);
    ctx.lineTo(right, py);
    ctx.stroke();
    ctx.fillStyle = '#a7b4c8';
    ctx.textAlign = 'right';
    ctx.fillText(text, left - 5, py);
  }

  gridLine(btcY(high), fmt(high, 0));
  gridLine(btcY(low), fmt(low, 0));
  gridLine(split, '');
  for (let step = 0; step <= 4; step++) {
    const value = min + (max - min) * step / 4;
    gridLine(y(value), fmt(value, 1));
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = '#a7b4c8';
  ctx.fillText('BTC · 15m', 7, 11);
  ctx.fillText(mode === 'raw' ? 'Raw %' : mode === 'vol' ? 'Vol · dσ' : 'Beta+Vol · dσ', 7, split + 11);

  const candleWidth = Math.max(.65, (right - left) / ts.length * .72);
  for (let i = 0; i < btc_ohlc.length; i++) {
    const [open, wickHigh, wickLow, close] = btc_ohlc[i];
    const color = close >= open ? '#5bcba8' : '#f28192';
    ctx.fillStyle = color;
    const px = x(i);
    ctx.fillRect(px - .35, btcY(wickHigh), .7, Math.max(.8, btcY(wickLow) - btcY(wickHigh)));
    ctx.fillRect(px - candleWidth / 2, Math.min(btcY(open), btcY(close)),
      candleWidth, Math.max(1, Math.abs(btcY(open) - btcY(close))));
  }

  function plot(curve, color, alpha, lineWidth, dashed = false) {
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dashed ? [4, 4] : []);
    ctx.beginPath();
    let connected = false;
    for (let j = 0; j < curve.length; j++) {
      if (!Number.isFinite(curve[j])) {
        connected = false;
        continue;
      }
      const px = x(i0 + j);
      const py = y(curve[j]);
      if (connected) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
      connected = true;
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
  }

  for (const row of rows) {
    if (row.curve && !highlighted.has(row.coin)) plot(row.curve, coinColor(row), focus ? .12 : .73, .85);
  }
  for (const row of rows) {
    if (row.curve && highlighted.has(row.coin)) plot(row.curve, coinColor(row), 1, pinned.has(row.coin) ? 2 : 1.35);
  }

  if (benchmark?.curve) plot(benchmark.curve, '#e8d294', 1, 1.2, true);
  if (mode === 'beta') {
    ctx.strokeStyle = '#c9d2e0';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(left, y(0));
    ctx.lineTo(right, y(0));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#c9d2e0';
    ctx.textAlign = 'right';
    ctx.fillText('0.0', left - 5, y(0));
  }

  const labels = [];
  for (const row of rows) {
    if (!highlighted.has(row.coin) || !row.curve) continue;
    const value = row.curve.findLast(Number.isFinite);
    if (value !== undefined) labels.push({ text: row.coin, color: coinColor(row), target: y(value) });
  }
  if (benchmark?.endVal != null) labels.push({ text: 'BTC', color: '#e8d294', target: y(benchmark.endVal) });
  labels.sort((a, b) => a.target - b.target);
  const spacing = 12;
  for (let i = 0; i < labels.length; i++) {
    const prev = i ? labels[i - 1].position + spacing : chartTop;
    labels[i].position = Math.min(bottom - (labels.length - 1 - i) * spacing, Math.max(prev, labels[i].target));
  }
  ctx.textAlign = 'left';
  for (const { text, color, target, position } of labels) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(right, target);
    ctx.lineTo(right + 7, position);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fillText(text, right + 9, position, width - right - 11);
  }

  ctx.strokeStyle = '#87e9ca';
  ctx.beginPath();
  ctx.moveTo(xAnchor, 19);
  ctx.lineTo(xAnchor, bottom + 3);
  ctx.stroke();
  ctx.fillStyle = '#87e9ca';
  ctx.fillRect(xAnchor - 3, split - 6, 6, 12);
  const stamp = romeTime(ts[i0], false) + ' Rome';
  const tagWidth = Math.ceil(ctx.measureText(stamp).width) + 10;
  const tagX = Math.max(1, Math.min(width - tagWidth - 1, xAnchor - tagWidth / 2));
  ctx.fillStyle = '#87e9ca';
  ctx.fillRect(tagX, bottom + 4, tagWidth, 16);
  ctx.fillStyle = '#10201c';
  ctx.fillText(stamp, tagX + 5, bottom + 12);
}

function startApp() {
  const byId = id => document.getElementById(id);
  const canvas = byId('chart');
  const ctx = canvas.getContext('2d');
  const table = byId('rankings');
  const refresh = byId('refresh');
  const status = byId('status');
  const pinned = new Set();
  let data, result, draggedTs, pendingTs, pointer;
  let mode = 'beta', sector = 'all', preset = 'bot';
  let sort = 'endVal', ascending = false, frame = 0, statusTimer;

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
    if (preset === 'drag') return atOrBefore(ts, draggedTs);
    if (preset === 'bot' && Number.isFinite(anchor.ts)) return atOrBefore(ts, anchor.ts);
    return atOrBefore(ts, ts.at(-1) - (preset === 'bot' ? 24 : Number(preset)) * 3600);
  }

  function detail(row) {
    const { meta, beta, total, residual, coin } = row;
    const values = [
      ['24h Vol', Number.isFinite(meta.vol24m) ? `$${fmt(meta.vol24m, 1)}M` : '—'],
      ['β_7d', fmt(beta)],
      ['σ_tot', fmt(total, 4)],
      ['σ_res', fmt(residual, 4)],
      ['OI7 z', fmt(meta.derivs.oi7)],
      ['FND z', fmt(meta.derivs.fnd)],
      ['LIQ L z', fmt(meta.derivs.liq_l)],
      ['LIQ S z', fmt(meta.derivs.liq_s)],
    ];
    return `<tr class="detail" id="detail-${coin}"><td colspan="5"><dl>${values.map(([key, val]) =>
      `<div><dt>${key}</dt><dd>${val}</dd></div>`).join('')}</dl>
      <button data-copy="${coin}" aria-label="Copy ${coin}">Copy Coin</button></td></tr>`;
  }

  function renderTable() {
    const rows = [...result.rows].sort((a, b) => {
      if (mode !== 'raw' && a.stale !== b.stale) return Number(a.stale) - Number(b.stale);
      const x = sort === 'badges' ? a.meta.badges.join(' ') : a[sort];
      const y = sort === 'badges' ? b.meta.badges.join(' ') : b[sort];
      if (x === y) return a.coin.localeCompare(b.coin);
      if (x === null) return 1;
      if (y === null) return -1;
      return (ascending ? 1 : -1) * (typeof x === 'number' ? x - y : x.localeCompare(y));
    });
    const restoreFocus = table.contains(document.activeElement)
      ? document.activeElement.dataset.coin || document.activeElement.dataset.copy : null;
    table.innerHTML = rows.map(row => {
      const coin = escape(row.coin);
      const open = pinned.has(row.coin);
      const color = GROUP_COLORS[row.meta.group] || '#a7b4c8';
      const flags = (row.meta.thin ? '<span class="flag">THIN</span>' : '') +
        (row.stale ? '<span class="flag">STALE</span>' : '');
      const badges = row.meta.badges.map(badge => `<span class="flag">${escape(badge)}</span>`).join('');
      return `<tr data-coin="${coin}" class="${open ? 'pinned' : ''}">
        <td><button data-coin="${coin}" aria-pressed="${open}" aria-expanded="${open}">
        <span class="dot" style="background:${color}"></span>${coin}</button>${flags}</td>
        <td>${fmt(row.endVal)}</td><td>${fmt(row.vrs)}</td><td>${fmt(row.raw)}</td><td>${badges || '—'}</td>
        </tr>${open ? detail({ ...row, coin }) : ''}`;
    }).join('') || '<tr><td colspan="5">No coins match these filters.</td></tr>';
    if (restoreFocus) {
      table.querySelector(`button[data-coin="${CSS.escape(restoreFocus)}"]`)?.focus({ preventScroll: true });
    }
  }

  function paint() {
    const highlighted = new Set([...pinned, ...(result?.top ?? []).map(row => row.coin),
      ...(result?.bottom ?? []).map(row => row.coin)]);
    const count = result?.rows.filter(row => row.curve && highlighted.has(row.coin)).length ?? 0;
    const labels = count + Number(result?.benchmark?.endVal != null);
    canvas.style.minHeight = labels > 16 ? `${Math.ceil((labels * 12 + 45) / .76)}px` : '';
    const { width, height } = canvas.getBoundingClientRect();
    const dpr = devicePixelRatio || 1;
    const pxWidth = Math.round(width * dpr);
    const pxHeight = Math.round(height * dpr);
    if (canvas.width !== pxWidth || canvas.height !== pxHeight) {
      canvas.width = pxWidth;
      canvas.height = pxHeight;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawChart(ctx, geometry(width, height), data, result, mode, byId('focus').checked, highlighted, pinned);
  }

  function lockAnchor(timestamp) {
    draggedTs = timestamp;
    preset = 'drag';
    pressed('presets', preset);
  }

  function update() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!data) return;
      if (pendingTs !== undefined) {
        lockAnchor(pendingTs);
        pendingTs = undefined;
      }
      result = computeRadar(data, anchorIndex(), mode, { sector, hideThin: byId('thin').checked });
      byId('unit').textContent = mode === 'raw' ? '%' : 'dσ';
      paint();
      renderTable();
    });
  }

  function freshness() {
    if (!data) return;
    const minutes = Math.max(0, (Date.now() / 1000 - data.generated_at_s) / 60);
    byId('freshness').textContent = `Updated ${Math.floor(minutes)}m ago`;
    byId('freshness').classList.toggle('late', minutes > 20);
  }

  async function load() {
    if (refresh.disabled) return;
    refresh.disabled = true;
    try {
      const response = await fetch('./latest.json?t=' + Date.now(), { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      data = validate(await response.json());
      byId('copy-anchor').disabled = false;
      const bot = byId('presets').querySelector('[data-value="bot"]');
      bot.disabled = !Number.isFinite(data.anchor.ts);
      bot.title = bot.disabled ? 'No active bot anchor' : '';
      if (bot.disabled && preset === 'bot') {
        preset = '24';
        pressed('presets', preset);
      }
      showStatus('');
      freshness();
      update();
    } catch (error) {
      showStatus(`Refresh failed (${error.message}).${data ? ' Showing last loaded data.' : ''}`);
      if (!data) byId('freshness').textContent = 'Data unavailable';
    } finally {
      refresh.disabled = false;
    }
  }

  async function copy(value) {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
      else {
        const input = document.createElement('textarea');
        input.value = value;
        input.readOnly = true;
        input.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
        document.body.append(input);
        input.select();
        try {
          if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
        } finally {
          input.remove();
        }
      }
      showStatus('Copied', true);
    } catch {
      showStatus(`Copy manually · ${value}`);
    }
  }

  function select(group, handler) {
    byId(group).addEventListener('click', event => {
      const button = event.target.closest('button[data-value]');
      if (!button) return;
      handler(button.dataset.value);
      pressed(group, button.dataset.value);
      update();
    });
  }
  select('modes', value => { mode = value; });
  select('sectors', value => { sector = value; });
  select('presets', value => { preset = value; pendingTs = undefined; });
  byId('thin').addEventListener('change', update);
  byId('focus').addEventListener('change', paint);
  byId('copy-anchor').addEventListener('click', () => copy(anchorCommand(pendingTs ?? data.ts[anchorIndex()])));
  refresh.addEventListener('click', load);

  document.querySelector('thead').addEventListener('click', event => {
    const button = event.target.closest('[data-sort]');
    if (!button || !result) return;
    const field = button.dataset.sort;
    ascending = sort === field ? !ascending : field === 'coin' || field === 'badges';
    sort = field;
    document.querySelector('th[aria-sort]')?.removeAttribute('aria-sort');
    button.closest('th').setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
    renderTable();
  });

  table.addEventListener('click', event => {
    const coin = event.target.closest('button[data-copy]')?.dataset.copy;
    if (coin) {
      copy(coin);
      return;
    }
    const row = event.target.closest('tr[data-coin]');
    if (!row) return;
    const name = row.dataset.coin;
    if (pinned.has(name)) pinned.delete(name);
    else pinned.add(name);
    paint();
    renderTable();
  });

  function selectPointer(event) {
    const box = canvas.getBoundingClientRect();
    const { left, right } = geometry(box.width, box.height);
    const fraction = Math.max(0, Math.min(1, (event.clientX - box.left - left) / (right - left)));
    const timestamp = data.ts[Math.round(fraction * (data.ts.length - 1))];
    if (timestamp === (pendingTs ?? draggedTs) && preset === 'drag') return;
    pendingTs = timestamp;
    update();
  }

  canvas.addEventListener('pointerdown', event => {
    if (!data || pointer !== undefined || event.button !== 0) return;
    pointer = event.pointerId;
    canvas.setPointerCapture(pointer);
    selectPointer(event);
  });
  canvas.addEventListener('pointermove', event => {
    if (pointer === event.pointerId) selectPointer(event);
  });
  canvas.addEventListener('pointerup', event => {
    if (pointer === event.pointerId) selectPointer(event);
  });
  canvas.addEventListener('lostpointercapture', event => {
    if (pointer === event.pointerId) pointer = undefined;
  });
  canvas.addEventListener('keydown', event => {
    if (!data || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const current = pendingTs === undefined ? anchorIndex() : atOrBefore(data.ts, pendingTs);
    const next = current + (event.key === 'ArrowLeft' ? -1 : 1);
    pendingTs = data.ts[Math.max(0, Math.min(data.ts.length - 1, next))];
    update();
  });

  pressed('modes', mode);
  pressed('sectors', sector);
  pressed('presets', preset);
  new ResizeObserver(paint).observe(canvas);
  load();
  setInterval(load, 15 * 60 * 1000);
  setInterval(freshness, 15 * 1000);
  try {
    const webApp = window.Telegram?.WebApp;
    webApp?.ready?.();
    webApp?.expand?.();
  } catch {
    // The radar also runs when the host bridge is unavailable.
  }
}

if (typeof document !== 'undefined') startApp();
