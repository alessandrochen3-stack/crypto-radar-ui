const DAY = 86400;
const ROME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
export const GROUPS = {
  AI: ['AIXBT', 'FIL', 'GRASS', 'KAITO', 'RENDER', 'TAO', 'VIRTUAL', 'WLD'],
  Memes: ['BONK', 'DOGE', 'FARTCOIN', 'FLOKI', 'MOODENG', 'PENGU', 'PEPE', 'PNUT', 'PUMP', 'SHIB', 'TRUMP', 'WIF'],
  DeFi: ['AAVE', 'CRV', 'ENA', 'ETHFI', 'JTO', 'JUP', 'LDO', 'ONDO', 'PENDLE', 'UNI'],
  L1: ['ADA', 'ALGO', 'APT', 'ATOM', 'AVAX', 'BNB', 'DOT', 'HBAR', 'ICP', 'MON', 'NEAR', 'S', 'SOL', 'SUI'],
  L2: ['ARB', 'LINK', 'OP', 'POL', 'STX', 'TIA', 'ZRO'],
  Perps: ['ASTER', 'HYPE', 'INJ', 'LIT'],
  PoW: ['BCH', 'ETC', 'LTC', 'ZEC'],
  Pay: ['XLM', 'XPL', 'XRP'],
};
const groupBySymbol = new Map(Object.entries(GROUPS).flatMap(([name, coins]) => coins.map(coin => [coin, name])));
export const groupOf = coin => groupBySymbol.get(coin) ?? 'Other';
const LEADERS = ['#00e676', '#26a69a', '#4dd0e1', '#80cbc4', '#a5d6a7', '#38dba9', '#77efbb', '#48b9b0'];
const LAGGARDS = ['#ff5252', '#ff7043', '#ff8a65', '#ef9a9a', '#ffab91', '#ff657f', '#ff9966', '#ffb2b9'];
const DISTINCT = ['#55c4ff', '#ff9e54', '#40dc9a', '#dd93ff', '#ff6988', '#b4dd58', '#8e9fff', '#51e1da'];
const GOLD = '#ffd54f';
const PEER = 'rgba(148,163,184,0.12)';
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

export function botViewport({ ts, anchor }) {
  const end = ts.length - 1;
  return { start: atOrBefore(ts, Number.isFinite(anchor.ts) ? anchor.ts : ts[end] - DAY), end };
}

export function computeRadar(data, i0, mode, {
  last = data.ts.length - 1, group = 'All', pinned = new Set(), count = 5,
} = {}) {
  const { ts, factor_ts, coins } = data;
  const k = factorIndex(factor_ts, ts[i0]);
  const lagged = factor_ts[k] <= ts[i0];
  const btc = coins.BTC.closes;
  const btcLog = mode === 'beta' ? new Float64Array(last - i0 + 1) : null;
  if (btcLog) {
    for (let i = i0; i <= last; i++) {
      btcLog[i - i0] = positive(btc[i]) && positive(btc[i0]) ? Math.log(btc[i] / btc[i0]) : NaN;
    }
  }

  const rows = [];
  let benchmark = null;
  for (const [coin, meta] of Object.entries(coins)) {
    if (coin === 'BTC') {
      if (mode === 'beta') continue;
    } else if (group !== 'All' && (group === 'Pinned' ? !pinned.has(coin) : groupOf(coin) !== group)) continue;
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
      curve = new Float64Array(last - i0 + 1);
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
  return { rows, benchmark, top: ranked.slice(0, count), bottom: ranked.slice(-count).reverse(), i0 };
}

export function chartSeries(result, group, pinned, focus) {
  const { rows, top, bottom, i0 } = result;
  const small = group !== 'All' && rows.length <= 8;
  return rows.map((row, index) => {
    const leader = top.indexOf(row);
    const laggard = bottom.indexOf(row);
    const selected = row.coin === focus;
    const pin = group !== 'Pinned' && pinned.has(row.coin);
    let color = PEER;
    if (small) color = DISTINCT[index];
    else if (leader >= 0 && (laggard < 0 || leader <= laggard)) color = LEADERS[leader];
    else if (laggard >= 0) color = LAGGARDS[laggard];
    if (pin && !small) color = GOLD;
    if (selected && color === PEER) color = '#91baff';
    const priority = selected ? 4 : pin ? 3 : color !== PEER ? 2 : 0;
    return { ...row, valueAt: i => row.curve?.[i - i0], color, priority, selected };
  }).filter(row => row.curve).sort((a, b) => a.priority - b.priority);
}

export function validCandle(bar) {
  if (!Array.isArray(bar) || bar.length !== 4 || !bar.every(positive)) return false;
  const [open, high, low, close] = bar;
  return low <= Math.min(open, close) && high >= Math.max(open, close);
}

export function validate(data) {
  const { ts, btc_ohlc, factor_ts, coins } = data;
  if (data.schema_version !== 1 || !Number.isFinite(data.generated_at_s) || !data.anchor ||
      !Array.isArray(ts) || !ts.length || !ts.every((t, i) => Number.isFinite(t) && (!i || t - ts[i - 1] === 900)) ||
      (btc_ohlc !== undefined && (!Array.isArray(btc_ohlc) || btc_ohlc.length !== ts.length ||
        !btc_ohlc.every(validCandle))) ||
      !Array.isArray(factor_ts) || !factor_ts.length ||
      !factor_ts.every((t, i) => Number.isFinite(t) && (!i || t > factor_ts[i - 1])) ||
      !coins?.BTC || !Object.values(coins).every(row => row.closes?.length === ts.length &&
        ['beta', 's_tot', 's_res'].every(key => row[key]?.length === factor_ts.length) &&
        Array.isArray(row.badges) && row.derivs)) {
    throw new Error('Unexpected radar data format');
  }
  return data;
}

const fmt = (n, digits = 2) => Number.isFinite(n) ? n.toFixed(digits) : '—';
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const MIN_SPAN = 1;
const BTC_COLOR = '#63c9ff';
const AXIS_FONT = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
const dollars = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const priceText = value => '$' + dollars.format(value);
const shortRome = timestamp => romeTime(timestamp, false).slice(5);
const signed = (value, digits, unit = '') => Number.isFinite(value)
  ? (value > 0 ? '+' : '') + value.toFixed(digits) + unit : '—';

export function priceBounds(bars, prices, start, end) {
  let min = Infinity, max = -Infinity;
  for (let i = start; i <= end; i++) {
    const low = bars ? bars[i][2] : prices[i];
    const high = bars ? bars[i][1] : prices[i];
    if (!positive(low) || !positive(high)) continue;
    min = Math.min(min, low);
    max = Math.max(max, high);
  }
  return paddedBounds(min, max);
}

function paddedBounds(min, max) {
  if (!Number.isFinite(min)) return { min: -1, max: 1 };
  const padding = (max - min || Math.max(Math.abs(min) * .001, 1)) * .06;
  return { min: min - padding, max: max + padding };
}

function altBounds(series) {
  let min = 0, max = 0;
  for (const { curve } of series) {
    for (const value of curve) {
      if (!Number.isFinite(value)) continue;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  return paddedBounds(min, max);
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
  return { left: 8, right: Math.max(9, width - 108) };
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
  ctx.beginPath();
  ctx.roundRect(x, y - 9, width, 18, 5);
  ctx.fill();
  ctx.textAlign = 'center';
  ctx.fillStyle = color;
  ctx.fillText(text, x + width / 2, y + .5, width - 6);
}

export function placeLabels(series, y, top, bottom) {
  const gap = 21;
  const capacity = Math.max(0, Math.floor((bottom - top) / gap) + 1);
  const labels = series.filter(row => row.priority && Number.isFinite(row.endVal))
    .sort((a, b) => b.priority - a.priority || Math.abs(b.endVal) - Math.abs(a.endVal))
    .slice(0, capacity).map(row => ({ row, target: y(row.endVal) })).sort((a, b) => a.target - b.target);
  let next = top;
  for (const [i, label] of labels.entries()) {
    label.position = clamp(label.target, next, bottom - (labels.length - 1 - i) * gap);
    next = label.position + gap;
  }
  return labels;
}

function drawCandles(ctx, bars, start, end, x, y, pitch) {
  const scale = ctx.getTransform().a;
  const pixel = 1 / scale;
  const body = Math.max(1, Math.round(Math.min(16, pitch * .76) * scale)) * pixel;
  const snap = n => Math.round(n * scale) * pixel;
  for (let i = start; i <= end; i++) {
    const [open, high, low, close] = bars[i];
    const center = snap(x(i));
    ctx.fillStyle = close >= open ? '#26a69a' : '#ef5350';
    ctx.globalAlpha = .8;
    ctx.fillRect(center, snap(y(high)), pixel, Math.max(pixel, snap(y(low)) - snap(y(high))));
    ctx.globalAlpha = 1;
    const a = snap(y(open)), b = snap(y(close));
    ctx.fillRect(snap(center - (body - pixel) / 2), Math.min(a, b), body, Math.max(pixel, Math.abs(b - a)));
  }
}

function drawPane(canvas, isBtc, view) {
  const target = surface(canvas);
  if (!target) return;
  const { ctx, width, height } = target;
  const { data, btcPrices, start, end, cursor, mode, series, focused } = view;
  const { left, right } = plotBounds(width);
  const top = isBtc ? 30 : 36;
  const bottom = Math.max(top + 1, height - (isBtc ? 24 : 13));
  const pitch = (right - left) / (end - start + 1);
  const x = i => left + (i - start + .5) * pitch;
  const bars = data.btc_ohlc;
  const { min, max } = isBtc ? priceBounds(bars, btcPrices, start, end) : altBounds(series);
  const y = value => bottom - (value - min) / (max - min) * (bottom - top);
  const unit = mode === 'raw' ? '%' : 'σ';
  const live = btcPrices.at(-1);
  const liveY = clamp(y(live), top, bottom);
  const grid = '#222a39';
  ctx.fillStyle = '#131925';
  ctx.fillRect(right, 0, width - right, height);
  line(ctx, right, 0, right, bottom, '#2b3343');
  const rough = (max - min) / clamp(Math.floor((bottom - top) / 40), 1, 9);
  const scale = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(isBtc ? 1 : 0, [1, 2, 2.5, 5, 10].find(n => n * scale >= rough) * scale);
  const digits = clamp(Math.ceil(-Math.log10(scale)) + Number(step === 2.5 * scale), 1, 4);
  for (let tick = Math.ceil(min / step); tick <= Math.floor(max / step); tick++) {
    const value = tick * step;
    const py = y(value);
    line(ctx, left, py, right, py, tick ? grid : '#59677e', tick ? [] : [3, 3]);
    if (isBtc && Math.abs(py - liveY) < 17) continue;
    ctx.textAlign = 'right';
    ctx.fillStyle = '#a4b1c6';
    ctx.fillText(isBtc ? priceText(value) : fmt(value, digits) + unit, width - 4, py, isBtc ? 74 : 42);
  }
  const intervals = Math.min(end - start, clamp(Math.floor((right - left) / 110), 1, 8));
  for (let i = 0; i <= intervals; i++) {
    const index = start + Math.round((end - start) * i / (intervals || 1));
    const px = x(index);
    line(ctx, px, top, px, bottom, grid);
    if (isBtc && cursor == null) {
      ctx.textAlign = !i ? 'left' : i === intervals ? 'right' : 'center';
      ctx.fillStyle = '#a4b1c6';
      ctx.fillText(shortRome(data.ts[index]), !i ? left : i === intervals ? right : px, bottom + 13);
    }
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top - 4, right - left, bottom - top + 8);
  ctx.clip();
  if (isBtc) {
    if (bars) drawCandles(ctx, bars, start, end, x, y, pitch);
    else {
      trace(ctx, start, end, i => btcPrices[i], x, y);
      ctx.strokeStyle = BTC_COLOR;
      ctx.lineWidth = 1.65;
      ctx.stroke();
    }
  } else {
    for (const row of series) {
      trace(ctx, start, end, row.valueAt, x, y);
      ctx.strokeStyle = row.color;
      ctx.lineWidth = row.selected ? 2.6 : row.priority === 3 ? 2 : row.priority ? 1.5 : 1;
      ctx.stroke();
      if (start === end) {
        ctx.fillStyle = row.color;
        ctx.fillRect(x(start) - 1, y(0) - 1, 2, 2);
      }
    }
  }
  ctx.lineWidth = 1;
  if (cursor != null) {
    line(ctx, x(cursor), top, x(cursor), bottom, '#b8c5d5', [3, 3]);
    const value = isBtc ? btcPrices[cursor] : focused?.valueAt(cursor);
    if (Number.isFinite(value)) {
      ctx.fillStyle = isBtc ? BTC_COLOR : focused.color;
      ctx.beginPath();
      ctx.arc(x(cursor), y(value), 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  if (isBtc) {
    const arrow = live > max ? '↑' : live < min ? '↓' : '';
    const price = btcPrices[cursor ?? end];
    const change = signed(rawReturn(price, btcPrices[start]), 1, '%');
    const up = live >= (bars?.at(-1)[0] ?? btcPrices.at(-2));
    ctx.font = '600 11px system-ui, sans-serif';
    badge(ctx, arrow + priceText(live), width - 76, liveY, 73, up ? '#26a69a' : '#ef5350', '#090f18');
    ctx.textAlign = 'left';
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.fillStyle = '#e2e8f4';
    ctx.fillText(`BTC/USDT · ${priceText(price)} (${change})`, left, 15, width - 16);
    if (cursor != null) {
      ctx.font = AXIS_FONT;
      badge(ctx, shortRome(data.ts[cursor]), clamp(x(cursor) - 42, left, right - 84), bottom + 13, 84, '#35425a', '#fff');
    }
    return;
  }

  const labels = placeLabels(series, y, top, bottom);
  ctx.font = '600 10px system-ui, sans-serif';
  for (const { row, target, position } of labels) {
    line(ctx, x(end), target, right, target, row.color);
    line(ctx, right, target, right + 7, position, row.color);
    badge(ctx, row.coin, right + 7, position, 55, row.selected ? row.color : '#222d40',
      row.selected ? '#090f18' : row.color);
  }
  if (!series.length) {
    ctx.fillStyle = '#a4b1c6';
    ctx.textAlign = 'left';
    ctx.fillText('No values here. Try Raw or another range.', left, (top + bottom) / 2, right - left);
  }
  view.hit = { right, left, labels, pitch, x, y };
}

function tickerAt(view, px, py) {
  if (!view?.hit) return '';
  const { right, left, labels, pitch, x, y } = view.hit;
  if (px >= right) {
    return px <= right + 64 ? labels.find(label => Math.abs(label.position - py) <= 10)?.row.coin ?? '' : '';
  }
  // Check nearby line segments, including steep moves between consecutive bars.
  const index = view.start + (px - left) / pitch - .5;
  const first = Math.max(view.start, Math.floor(index - 9 / pitch));
  const last = Math.min(view.end, Math.ceil(index + 9 / pitch));
  let best = 9, coin = '';
  for (const row of view.series) {
    for (let i = first; i < last; i++) {
      const ax = x(i), ay = y(row.valueAt(i));
      const dy = y(row.valueAt(i + 1)) - ay;
      const t = clamp(((px - ax) * pitch + (py - ay) * dy) / (pitch * pitch + dy * dy), 0, 1);
      const distance = Math.hypot(px - ax - t * pitch, py - ay - t * dy);
      if (distance <= best) {
        best = distance;
        coin = row.coin;
      }
    }
  }
  return coin;
}

function drawOverview(canvas, prices) {
  const target = surface(canvas);
  if (!target) return;
  const { ctx, width, height } = target;
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  trace(ctx, 0, prices.length - 1, i => prices[i], i => i / Math.max(1, prices.length - 1) * width,
    price => height - 4 - (price - min) / (max - min || 1) * (height - 8));
  ctx.strokeStyle = '#669bb6';
  ctx.stroke();
}

function startApp() {
  const byId = id => document.getElementById(id);
  const alts = byId('alts');
  const btc = byId('btc');
  const overview = byId('overview');
  const sheet = byId('sheet');
  const results = byId('results');
  const search = byId('search');
  const refresh = byId('refresh');
  const status = byId('status');
  const pinned = new Set();
  let symbols = [], cleared = [];
  let data, btcPrices, cursor, view, statusTimer, frame;
  let mode = 'beta', group = 'All', count = 5, focus = '', split = 65;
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

  function atBot() {
    const bot = botViewport(data);
    return start === bot.start && end === bot.end;
  }

  function reset() {
    ({ start, end } = botViewport(data));
    cursor = null;
    schedule();
  }

  function setRange(left, right) {
    const last = data.ts.length - 1;
    const span = clamp(Math.round(right - left), 0, last);
    start = clamp(Math.round(left), 0, last - span);
    end = start + span;
    cursor = null;
    schedule();
  }

  function renderGroups() {
    const names = ['All', ...Object.keys(GROUPS)];
    if (pinned.size) names.push('Pinned');
    if (symbols.some(coin => groupOf(coin) === 'Other')) names.push('Other');
    if (!names.includes(group)) group = 'All';
    const bar = byId('groups');
    const active = document.activeElement?.dataset.value;
    bar.replaceChildren(...names.map(name => {
      const button = document.createElement('button');
      button.dataset.value = name;
      button.textContent = name;
      return button;
    }));
    pressed('groups', group);
    if (names.includes(active)) bar.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
    bar.querySelector('[aria-pressed="true"]').scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function renderSheet() {
    if (!sheet.open) return;
    const query = search.value.trim().toUpperCase();
    const matching = symbols.filter(coin => coin.toUpperCase().includes(query));
    const restore = document.activeElement?.dataset.coin;
    const buttons = matching.map(coin => {
      const button = document.createElement('button');
      button.dataset.coin = coin;
      button.setAttribute('aria-pressed', pinned.has(coin));
      const name = document.createElement('strong');
      name.textContent = coin;
      const tag = document.createElement('span');
      tag.textContent = groupOf(coin);
      const action = document.createElement('b');
      action.textContent = pinned.has(coin) ? 'Unpin' : 'Pin';
      button.append(name, tag, action);
      return button;
    });
    results.replaceChildren(...buttons);
    if (!buttons.length) results.textContent = data ? 'No matching tickers.' : 'Waiting for data…';
    buttons.find(button => button.dataset.coin === restore)?.focus({ preventScroll: true });
    byId('clear').disabled = !pinned.size && !cleared.length;
    byId('clear').textContent = cleared.length ? 'Undo Clear' : 'Clear Pins';
  }

  function togglePin(coin) {
    if (!coin) return;
    cleared = [];
    if (!pinned.delete(coin)) pinned.add(coin);
    if (group === 'Pinned' && !pinned.has(focus)) focus = '';
    renderGroups();
    renderSheet();
    schedule();
  }

  function buildModel() {
    const result = computeRadar(data, start, mode, { last: end, group, pinned, count });
    const series = chartSeries(result, group, pinned, focus);
    const focused = series.find(row => row.selected);
    view = { data, btcPrices, start, end, mode, series, focused };
    const stamp = byId('stamp');
    stamp.textContent = shortRome(data.ts[start]);
    stamp.dateTime = new Date(data.ts[start] * 1000).toISOString();
    byId('reset').disabled = atBot();
    byId('pin').hidden = !focused;
    byId('pin').setAttribute('aria-pressed', pinned.has(focus));
    byId('pin').textContent = pinned.has(focus) ? 'Unpin' : 'Pin';
  }

  function updateReadout() {
    const row = view.focused;
    const symbol = byId('symbol');
    const value = row && signed(row.valueAt(cursor ?? end), 2, mode === 'raw' ? '%' : 'σ');
    const text = row ? `${row.coin} · ${value} · ${groupOf(row.coin)}` : `${group} · ${view.series.length} alts · 15m`;
    if (symbol.textContent !== text) symbol.textContent = text;
    symbol.style.color = row?.color ?? 'var(--muted)';
  }

  function syncRange() {
    const last = data.ts.length - 1;
    byId('selection').style.left = (last ? start * 100 / last : 0) + '%';
    byId('selection').style.right = (last ? (last - end) * 100 / last : 0) + '%';
    const minSpan = Math.min(MIN_SPAN, end - start);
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
      const followBot = !previous || atBot();
      data = next;
      btcPrices = data.btc_ohlc?.map(bar => bar[3]) ?? data.coins.BTC.closes;
      symbols = Object.keys(data.coins).filter(coin => coin !== 'BTC').sort();
      for (const coin of pinned) if (!symbols.includes(coin)) pinned.delete(coin);
      cleared = cleared.filter(coin => symbols.includes(coin));
      if (followBot) reset();
      else {
        const right = end === previous.ts.length - 1 ? data.ts.length - 1 : atOrBefore(data.ts, previous.ts[end]);
        setRange(atOrBefore(data.ts, previous.ts[start]), right);
      }
      renderGroups();
      renderSheet();
      byId('copy').disabled = false;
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
    document.body.append(input);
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
      showStatus('Copied ' + value, true);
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
  select('groups', value => {
    group = value;
    focus = '';
    cursor = null;
    byId('groups').querySelector(`[data-value="${group}"]`).scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  select('top-n', value => { count = Number(value); });
  search.addEventListener('input', () => {
    results.scrollTop = 0;
    renderSheet();
  });
  byId('open-sheet').addEventListener('click', () => {
    search.value = '';
    sheet.showModal();
    renderSheet();
    results.scrollTop = 0;
  });
  byId('close-sheet').addEventListener('click', () => sheet.close());
  sheet.addEventListener('click', event => {
    if (event.target === sheet && event.clientY < sheet.getBoundingClientRect().top) sheet.close();
  });
  byId('clear').addEventListener('click', () => {
    if (cleared.length) {
      for (const coin of cleared) pinned.add(coin);
      cleared = [];
    } else {
      cleared = [...pinned];
      pinned.clear();
    }
    renderGroups();
    renderSheet();
    schedule();
  });
  results.addEventListener('click', event => togglePin(event.target.closest('button')?.dataset.coin));
  byId('pin').addEventListener('click', () => togglePin(focus));
  byId('reset').addEventListener('click', reset);
  byId('copy').addEventListener('click', () => copy(anchorCommand(data.ts[start])));
  refresh.addEventListener('click', load);

  function selectCursor(fraction) {
    cursor = Math.round(start + clamp(fraction, 0, 1) * (end - start));
    schedule(false);
  }

  function zoom(span, center, fraction) {
    const width = clamp(Math.round(span), Math.min(MIN_SPAN, data.ts.length - 1), data.ts.length - 1);
    const left = center - width * fraction;
    setRange(left, left + width);
  }

  function attachChart(canvas) {
    const pointers = new Map();
    let drag, pinch, holdTimer, tap;
    const localX = event => event.clientX - canvas.getBoundingClientRect().left;
    const bounds = () => plotBounds(canvas.getBoundingClientRect().width);
    function fraction(x) {
      const { left, right } = bounds();
      const pitch = (right - left) / (end - start + 1);
      return clamp((x - left - pitch / 2) / Math.max(1, right - left - pitch), 0, 1);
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
        const shift = Math.round(dx * (drag.end - drag.start + 1) / (right - left));
        cursor = null;
        setRange(drag.start - shift, drag.end - shift);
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
        const x = localX(event), y = event.clientY - canvas.getBoundingClientRect().top;
        if (tap && event.timeStamp - tap.time < 320 && Math.hypot(x - tap.x, y - tap.y) < 24) {
          tap = null;
          reset();
          return;
        }
        tap = { time: event.timeStamp, x, y };
        cursor = null;
        if (canvas === alts) focus = tickerAt(view, x, y);
        schedule();
      }
    }
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, release);
    canvas.addEventListener('dblclick', () => {
      if (data) reset();
    });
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
      if (!data) return;
      if (canvas === alts && view?.series.length && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault();
        const coins = view.series.map(row => row.coin).sort();
        const i = coins.indexOf(focus);
        const next = event.key === 'ArrowUp' ? Math.max(i, 0) - 1 : i + 1;
        focus = coins[(next + coins.length) % coins.length];
        schedule();
        return;
      }
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      cursor = clamp((cursor ?? end) + (event.key === 'ArrowLeft' ? -1 : 1), start, end);
      schedule(false);
    });
  }

  const range = byId('range');
  let rangeDrag;
  function adjustRange(kind, left, right, delta) {
    const last = data.ts.length - 1;
    const minSpan = Math.min(MIN_SPAN, end - start);
    cursor = null;
    if (kind === 'start') setRange(clamp(left + delta, 0, right - minSpan), right);
    else if (kind === 'end') setRange(left, clamp(right + delta, left + minSpan, last));
    else setRange(left + delta, right + delta);
  }
  range.addEventListener('pointerdown', event => {
    if (!data || rangeDrag || event.button !== 0) return;
    const kind = event.target.closest('[data-drag]')?.dataset.drag;
    const box = range.getBoundingClientRect();
    const last = data.ts.length - 1;
    const f = clamp((event.clientX - box.left) / box.width, 0, 1);
    if (!kind) {
      const span = end - start;
      setRange(f * last - span / 2, f * last + span / 2);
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
