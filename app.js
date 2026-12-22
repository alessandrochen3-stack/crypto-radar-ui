const DAY = 86400;
const BAR = 900;
const HIST_BASE = 'https://alessandrochen3-stack.github.io/crypto-radar-hist/hist_15m';
const utcDate = ts => new Date(ts * 1000).toISOString().slice(0, 10);
const ROME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
export let GROUPS = {};
const groupBySymbol = new Map();
export function setGroups(groups) {
  GROUPS = groups;
  groupBySymbol.clear();
  for (const [name, members] of Object.entries(groups)) {
    for (const coin of members) groupBySymbol.set(coin, name);
  }
}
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

export function botViewport({ ts, anchor, four }) {
  const end = ts.length - 1;
  if (four) return { start: Math.max(0, end - 125), end };
  return { start: atOrBefore(ts, Number.isFinite(anchor.ts) ? anchor.ts : ts[end] - DAY), end };
}

const FOUR = 14400;

export function stitchFour(history, latest) {
  const boundary = history.ts.at(-1) + FOUR;
  const first = latest.ts.findIndex(t => t > boundary);
  const ts = history.ts.slice();
  const btc_ohlc = history.btc_ohlc.slice();
  const live = first >= 0;
  if (live) {
    const bars = latest.btc_ohlc.slice(first);
    ts.push(boundary);
    btc_ohlc.push([bars[0][0], Math.max(...bars.map(b => b[1])),
      Math.min(...bars.map(b => b[2])), bars.at(-1)[3]]);
  }
  const coins = {};
  for (const [coin, meta] of Object.entries(latest.coins)) {
    const closes = history.coins[coin].closes;
    if (closes.length !== history.ts.length) throw new Error('Invalid 4H series');
    coins[coin] = { ...meta, stale: false, closes: live ? [...closes, meta.closes.at(-1)] : closes };
  }
  return { ...latest, ts, btc_ohlc, coins, four: true, live };
}

export function stitchHistory(shards, latest, includeLatest = true) {
  const sources = includeLatest ? [...shards, latest] : shards;
  function merge(key) {
    const rows = new Map();
    for (const source of sources) {
      source[key].forEach((time, index) => rows.set(time, { time, source, index }));
    }
    return [...rows.values()].sort((a, b) => a.time - b.time);
  }
  const bars = merge('ts');
  const factors = merge('factor_ts');
  const symbols = new Set([...shards, latest].flatMap(source => Object.keys(source.coins)));
  const coins = {};
  for (const symbol of symbols) {
    const meta = latest.coins[symbol] ?? shards.find(shard => shard.coins[symbol]).coins[symbol];
    const aligned = (rows, key) => rows.map(({ source, index }) => source.coins[symbol]?.[key]?.[index] ?? null);
    coins[symbol] = { ...meta, closes: aligned(bars, 'closes') };
    for (const key of ['beta', 's_tot', 's_res']) coins[symbol][key] = aligned(factors, key);
  }
  return {
    ...latest, coins, ts: bars.map(row => row.time),
    btc_ohlc: bars.map(({ source, index }) => source.btc_ohlc?.[index] ??
      Array(4).fill(source.coins.BTC.closes[index])),
    factor_ts: factors.map(row => row.time),
  };
}

function dailySigma(values, barsPerDay) {
  const median = a => {
    a.sort((x, y) => x - y);
    const middle = Math.floor(a.length / 2);
    return a.length % 2 ? a[middle] : (a[middle - 1] + a[middle]) / 2;
  };
  const center = median(values.slice());
  return 1.4826 * Math.sqrt(barsPerDay) * median(values.map(v => Math.abs(v - center)));
}

function logReturns(series, anchor, count) {
  // At the left history edge use the first complete window.
  const end = Math.max(count, anchor);
  const returns = [];
  for (let i = end - count + 1; i <= end; i++) {
    if (!positive(series[i]) || !positive(series[i - 1])) return [];
    returns.push(Math.log(series[i] / series[i - 1]));
  }
  return returns;
}

export function fourFactors(btc, prices, anchor) {
  const returns = series => logReturns(series, anchor, 42);
  const x = returns(btc), y = returns(prices);
  if (!x.length || !y.length) return [null, null, null];
  const mean = a => a.reduce((sum, v) => sum + v, 0) / a.length;
  const mx = mean(x), my = mean(y);
  const variance = mean(x.map(v => (v - mx) ** 2));
  const beta = clamp(mean(x.map((v, i) => (v - mx) * (y[i] - my))) / variance, 0.3, 3);
  return [beta, dailySigma(y, 6), dailySigma(y.map((v, i) => v - beta * x[i]), 6)];
}

const btcCloses = data => data.btc_ohlc?.map(bar => bar[3]) ?? data.coins.BTC.closes;
const candlesPerDay = data => data.four ? DAY / FOUR : 96;

function horizonScale(data, start, end) {
  return Math.sqrt(Math.max((data.ts[end] - data.ts[start]) / DAY, 1 / candlesPerDay(data)));
}

export function btcReference(data, start, end, mode, prices = btcCloses(data)) {
  const curve = new Float64Array(end - start + 1);
  if (mode === 'betaVol') return curve;
  if (!positive(prices[start])) return null;
  let divisor = 1;
  if (mode === 'vol') {
    const barsPerDay = candlesPerDay(data);
    const factor = data.four ? -1 : factorIndex(data.factor_ts, data.ts[start]);
    let daily = data.factor_ts[factor] <= data.ts[start] ? data.coins.BTC.s_tot?.[factor] : null;
    if (!positive(daily) && !data.historical) {
      const count = Math.min(7 * barsPerDay, prices.length - 1);
      const returns = logReturns(prices, start, count);
      daily = returns.length ? dailySigma(returns, barsPerDay) : null;
    }
    if (!positive(daily)) return null;
    divisor = daily * horizonScale(data, start, end);
  }
  for (let i = start; i <= end; i++) {
    curve[i - start] = !positive(prices[i]) ? NaN : mode === 'vol'
      ? Math.log(prices[i] / prices[start]) / divisor
      : rawReturn(prices[i], prices[start]);
  }
  return curve;
}

export function computeRadar(data, i0, mode, {
  last = data.ts.length - 1, group = 'All', pinned = new Set(), count = 5, hidden = new Set(),
} = {}) {
  if (mode !== 'vol' && mode !== 'betaVol') mode = 'raw';
  const { ts, factor_ts, coins } = data;
  const k = data.four ? -1 : factorIndex(factor_ts, ts[i0]);
  const lagged = !data.four && factor_ts[k] <= ts[i0];
  const btc = coins.BTC.closes;
  const residualize = mode === 'betaVol';
  const scale = horizonScale(data, i0, last);
  const groups = group.split('+');
  const btcLog = residualize ? new Float64Array(last - i0 + 1) : null;
  if (btcLog) {
    for (let i = i0; i <= last; i++) {
      btcLog[i - i0] = positive(btc[i]) && positive(btc[i0]) ? Math.log(btc[i] / btc[i0]) : NaN;
    }
  }

  const rows = [];
  let benchmark = null;
  for (const [coin, meta] of Object.entries(coins)) {
    if (coin === 'BTC') {
      if (residualize) continue;
    } else if (group !== 'All' && (group === 'Pinned' ? !pinned.has(coin) : !groups.includes(groupOf(coin)))) continue;
    if (coin !== 'BTC' && hidden.has(coin)) continue;
    const c = meta.closes;
    const start = c[i0];
    const [beta, total, residual] = data.four && mode !== 'raw'
      ? fourFactors(btc, c, i0)
      : lagged ? [meta.beta[k], meta.s_tot[k], meta.s_res[k]] : [null, null, null];
    const stale = (!data.historical && meta.stale) || !positive(start) || (mode === 'vol' && !positive(total)) ||
      (residualize && (!Number.isFinite(beta) || !positive(btc[i0]))) ||
      (mode === 'betaVol' && !positive(residual));
    const raw = rawReturn(c[last], start);
    let curve = null;
    if (positive(start) && (mode === 'raw' || !stale)) {
      curve = new Float64Array(last - i0 + 1);
      for (let i = i0; i <= last; i++) {
        const j = i - i0;
        if (!positive(c[i])) curve[j] = NaN;
        else if (mode === 'raw') curve[j] = (c[i] / start - 1) * 100;
        else if (mode === 'vol') curve[j] = Math.log(c[i] / start) / (total * scale);
        else {
          const excess = Math.log(c[i] / start) - beta * btcLog[j];
          curve[j] = excess / (residual * scale);
        }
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

export const clampGridBtcRatio = ratio => clamp(ratio, .15, .55);

export function isDoubleTap(first, second) {
  if (!first || first.dragged || second.dragged || first.type !== second.type) return false;
  const elapsed = second.time - first.time;
  return elapsed >= 0 && elapsed <= 300 && Math.hypot(second.x - first.x, second.y - first.y) <= 12;
}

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

export function adjustY({ min, max }, dy, height, pan) {
  const mid = (min + max) / 2;
  const half = (max - min) / 2;
  const shift = pan ? dy * 2 * half / height : 0;
  const radius = pan ? half : half * Math.exp(clamp(dy / 150, -5, 5));
  return { min: mid + shift - radius, max: mid + shift + radius };
}

export function retainY(domain, previous, next) {
  return previous === next ? domain : null;
}

export function altBounds(series, reference) {
  let min = 0, max = 0;
  for (const { curve } of reference ? [...series, reference] : series) {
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

const radarUnit = mode => mode === 'raw' ? '%' : 'σ';

function plotBounds(width) {
  return { left: 8, right: Math.max(9, width - (width < 1024 ? 58 : 78)) };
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
  const { data, btcPrices, start, end, cursor, mode, series, focused, reference } = view;
  const { left, right } = plotBounds(width);
  const top = isBtc ? 30 : view.compact ? 11 : 36;
  const bottom = Math.max(top + 1, height - (isBtc ? 24 : 13));
  const pitch = (right - left) / (end - start + 1);
  const x = i => left + (i - start + .5) * pitch;
  const bars = data.btc_ohlc;
  const { min, max } = isBtc ? priceBounds(bars, btcPrices, start, end) : view.yOverride ?? altBounds(series, reference);
  const y = value => bottom - (value - min) / (max - min) * (bottom - top);
  const unit = radarUnit(mode);
  const markIndex = data.historical ? end : btcPrices.length - 1;
  const live = btcPrices[markIndex];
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
    ctx.fillStyle = '#8291a9';
    const label = mode === 'betaVol' && !tick ? (view.compact ? '0' : '0σ · BTC') : fmt(value, digits) + unit;
    ctx.fillText(isBtc ? priceText(value) : label, right - 4, py, isBtc ? 74 : 58);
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
    if (reference) {
      trace(ctx, start, end, reference.valueAt, x, y);
      if (start === end) ctx.lineTo(x(start) + 2, y(0));
      ctx.strokeStyle = reference.color;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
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
    const up = live >= (bars?.[markIndex]?.[0] ?? btcPrices[markIndex - 1]);
    ctx.font = '600 11px system-ui, sans-serif';
    badge(ctx, arrow + priceText(live), right + 2, liveY, width - right - 5, up ? '#26a69a' : '#ef5350', '#090f18');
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

  const labels = placeLabels(reference && !view.compact ? [...series, reference] : series, y, top, bottom);
  ctx.font = '600 10px system-ui, sans-serif';
  for (const { row, target, position } of labels) {
    line(ctx, x(end), target, right, target, row.color, row === reference ? [4, 3] : []);
    line(ctx, right, target, right + 5, position, row.color);
    const removable = row !== reference && (row.selected || row.priority === 3 || row.coin === view.hover || view.pinned.has(row.coin));
    const labelWidth = Math.min(55, width - right - 7);
    const ink = row.selected ? '#090f18' : row.color;
    badge(ctx, row.coin, right + 5, position, labelWidth - (removable ? 13 : 0),
      row.selected ? row.color : '#222d40', ink);
    if (removable) badge(ctx, '×', right + labelWidth - 8, position, 13, '#324669', '#dde8ff');
  }
  if (!series.length) {
    ctx.fillStyle = '#a4b1c6';
    ctx.textAlign = 'left';
    ctx.fillText('No values here. Try Raw or another range.', left, (top + bottom) / 2, right - left);
  }
  view.hit = { min, max, height: bottom - top, right, left, labels: labels.filter(label => label.row !== reference), pitch, x, y };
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

export function parseStart(telegram, search) {
  const value = telegram?.trim() || new URLSearchParams(search).get('startapp')?.trim();
  if (value?.toLowerCase() === 'skew') return { tab: 'skew' };
  return { tab: 'radar', symbol: value?.toUpperCase() || '' };
}

const tenors = ['7d', '30d'];
const tenorColors = [BTC_COLOR, '#f5ae69'];

export function decodeSkew({ schema_version, latest, series }) {
  const { start_s, step_s, scale, columns, rows } = series ?? {};
  if (schema_version !== 1 || !latest || !Number.isFinite(start_s) || !positive(step_s) ||
      !positive(scale) || !Array.isArray(columns) || !Array.isArray(rows) || !rows.length) {
    throw new Error('Unexpected skew data format');
  }
  const fields = tenors.flatMap(t => ['skew', 'z30', 'z60'].map(key => key + '_' + t));
  const indices = fields.map(key => columns.indexOf(key));
  if (indices.includes(-1)) throw new Error('Missing skew column');
  const points = [];
  for (const [offset, ...values] of rows) {
    if (!Number.isSafeInteger(offset) || offset < points.length || offset > 1e6) {
      throw new Error('Invalid skew offset');
    }
    // Sparse half-hour slots and explicit nulls both break the trace.
    const point = {};
    fields.forEach((key, i) => {
      const value = values[indices[i]];
      point[key] = Number.isFinite(value) ? value / scale : null;
    });
    points[offset] = point;
  }
  const baseline = tenors.some(t => Number.isFinite(latest['z30_' + t])) ? '30' : '60';
  return { points, baseline, timeAt: i => start_s + step_s * i };
}

export function skewValue(value, z) {
  if (!Number.isFinite(value)) return z ? 'n/a (<99% cov)' : 'n/a';
  return signed(value, 2, z ? ' Z' : '');
}

function skewBounds(width) {
  return { left: 12, right: width - 49 };
}

function drawSkew(canvas, model, key, cursor) {
  const target = surface(canvas);
  if (!target) return;
  const { width, height, ctx } = target;
  const { points, timeAt } = model;
  const last = points.length - 1;
  const z = key !== 'skew';
  const fields = tenors.map(t => key + '_' + t);
  let min = z ? -2.5 : 0, max = -min;
  for (const point of points) {
    for (const field of fields) {
      const value = point?.[field];
      if (!Number.isFinite(value)) continue;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  ({ min, max } = paddedBounds(min, max));
  const { left, right } = skewBounds(width);
  const top = 10, bottom = height - 23;
  const x = i => left + i / Math.max(1, last) * (right - left);
  const y = v => top + (max - v) / (max - min) * (bottom - top);
  const ticks = clamp(Math.floor(height / 48), 2, 8);
  const step = Math.max(1, Math.ceil((max - min) / ticks));
  function tick(value, threshold = false) {
    const py = y(value);
    line(ctx, left, py, right, py, threshold ? '#b2996d' : value ? '#222a39' : '#52617b', threshold ? [5, 4] : []);
    ctx.textAlign = 'left';
    ctx.fillStyle = threshold ? '#f5c27e' : '#9daac0';
    ctx.fillText(signed(value, 0, z ? ' Z' : ''), right + 5, py);
  }
  for (let i = Math.ceil(min / step); i <= Math.floor(max / step); i++) {
    if (!z || Math.abs(Math.abs(i * step) - 2) * (bottom - top) / (max - min) > 14) tick(i * step);
  }
  if (z) { tick(-2, true); tick(2, true); }
  const intervals = clamp(Math.floor(width / 85), 1, 12);
  for (let i = 0; i <= intervals; i++) {
    const slot = Math.round(i * last / intervals);
    line(ctx, x(slot), top, x(slot), bottom, '#222a39');
    ctx.textAlign = i === 0 ? 'left' : i === intervals ? 'right' : 'center';
    ctx.fillStyle = '#9daac0';
    ctx.fillText(shortRome(timeAt(slot)).slice(0, 5), x(slot), bottom + 12);
  }
  fields.forEach((field, j) => {
    trace(ctx, 0, last, i => points[i]?.[field], x, y);
    ctx.strokeStyle = tenorColors[j];
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.lineWidth = 1;
    const i = cursor ?? last;
    const value = points[i]?.[field];
    if (Number.isFinite(value)) {
      ctx.fillStyle = tenorColors[j];
      ctx.beginPath();
      ctx.arc(x(i), y(value), 3, 0, Math.PI * 2);
      ctx.fill();
    }
  });
  if (cursor != null) line(ctx, x(cursor), top, x(cursor), bottom, '#b8c5d5', [3, 3]);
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
  const hidden = new Set();
  let yOverride = null, yContext;
  function setY(domain) {
    yOverride = domain;
    byId('auto-y').hidden = !domain;
    if (view) view.yOverride = domain;
    schedule(false);
  }
  byId('auto-y').onclick = () => setY(null);
  function toggleHidden(coin) {
    if (!coin || coin === 'BTC') return;
    if (!hidden.delete(coin)) hidden.add(coin);
    if (focus === coin) focus = '';
    cursor = null;
    schedule();
  }
  byId('hide').onclick = () => toggleHidden(focus);
  byId('show-all').onclick = () => { hidden.clear(); schedule(); };
  byId('coin-list').onclick = event => toggleHidden(event.target.dataset.coin);
  function renderCoins() {
    const names = group.split('+');
    const coins = Object.keys(data.coins).filter(coin => coin !== 'BTC' &&
      (grid || group === 'All' || (group === 'Pinned' ? pinned.has(coin) : names.includes(groupOf(coin)))));
    const n = coins.filter(coin => hidden.has(coin)).length;
    byId('coins').textContent = n ? 'Hidden (' + n + ')' : 'Coins';
    if (!byId('coin-menu').matches(':popover-open')) return;
    byId('coin-list').replaceChildren(...coins.sort().map(coin => {
      const button = document.createElement('button');
      button.dataset.coin = button.textContent = coin;
      button.setAttribute('aria-pressed', !hidden.has(coin));
      return button;
    }));
  }
  byId('coin-menu').ontoggle = () => { if (data) renderCoins(); };
  let symbols = [], cleared = [];
  let latest, history, pending, wantFour = false;
  let data, btcPrices, cursor, view, statusTimer, frame;
  const main = document.querySelector('main');
  const wall = byId('wall');
  const hud = byId('hud');
  const mobile = matchMedia('(max-width: 1023px)');
  const mobileGroups = ['AI', 'Memes', 'DeFi+Perps', 'L1', 'L2', 'Pay+PoW'];
  let grid = false, tiles = [], activeTile;
  let tab = 'radar', startSymbol, skew, skewCursor, baseline, skewLoading;
  let mode = 'raw', group = 'All', count = 5, focus = '', split = 65;
  const gridSplitKey = 'radar-grid-btc-ratio';
  let gridBtcRatio = .25;
  try {
    const saved = Number(localStorage.getItem(gridSplitKey) ?? NaN);
    if (Number.isFinite(saved)) gridBtcRatio = clampGridBtcRatio(saved);
  } catch {
    // Storage can be unavailable in embedded browsers.
  }
  let start = 0, end = 0;
  let indexRequest, archiveWeeks, archiveView = false, historyRequest = 0, deepLink;
  const shards = new Map();
  const dateJump = byId('hist-date');
  dateJump.disabled = true;

  async function archiveIndex() {
    indexRequest ??= fetch(HIST_BASE + '/index.json', { cache: 'no-cache' })
      .then(async response => {
        if (!response.ok) throw new Error('Archive index unavailable');
        const index = await response.json();
        if (index.schema_version !== 1 || !Array.isArray(index.weeks) || !index.weeks.length ||
            !index.weeks.every(({ id, start_ts, end_ts }) => /^\d{4}-W\d{2}$/.test(id) &&
              Number.isSafeInteger(start_ts) && Number.isSafeInteger(end_ts) && end_ts - start_ts === 671 * BAR)) {
          throw new Error('Invalid archive index');
        }
        archiveWeeks = index.weeks.slice().sort((a, b) => a.start_ts - b.start_ts);
        archiveMin = index.min_ts ?? archiveWeeks[0].start_ts;
        return archiveWeeks;
      }).catch(error => {
        indexRequest = null;
        throw error;
      });
    return indexRequest;
  }

  async function loadShard(week) {
    if (!shards.has(week.id)) {
      const response = await fetch(HIST_BASE + '/' + week.id + '.json');
      if (!response.ok) throw new Error('Archive week unavailable');
      const shard = await response.json();
      if (shard.schema_version !== 1 || shard.week !== week.id || shard.ts?.length !== 672 ||
          !shard.ts.every((time, i) => time === week.start_ts + i * BAR) ||
          shard.btc_ohlc?.length !== 672 || !shard.coins?.BTC || !Array.isArray(shard.factor_ts) ||
          !Object.values(shard.coins).every(row => row.closes?.length === 672 &&
            ['beta', 's_tot', 's_res'].every(key => row[key]?.length === shard.factor_ts.length))) {
        throw new Error('Invalid archive week');
      }
      shards.set(week.id, shard);
      if (shards.size > 5) shards.delete(shards.keys().next().value);
    }
    return shards.get(week.id);
  }

  function showLive(keepWidth = false) {
    const span = keepWidth && data && !data.four ? data.ts[end] - data.ts[start] : null;
    ++historyRequest;
    archiveView = false;
    timeframe(false);
    if (span !== null) {
      const last = data.ts.length - 1;
      setRange(atOrBefore(data.ts, data.ts[last] - span), last);
    }
  }

  async function navigateHistory(right, span) {
    if (!latest) return;
    const request = ++historyRequest;
    showStatus('Loading history…');
    try {
      const weeks = await archiveIndex();
      const last = latest.ts.at(-1);
      const first = archiveMin;
      const minimum = Math.min(first + span, last);
      right = clamp(right, minimum, last);
      let left = Math.max(first, right - span);
      // Snap weekends still awaiting publication to the closest covered window.
      const lastArchived = weeks.at(-1).end_ts;
      if (right < latest.ts[0] && right > lastArchived) {
        right = Math.max(minimum, lastArchived);
        left = Math.max(first, right - span);
      }
      const selected = weeks.filter(week => week.start_ts <= right && week.end_ts >= left);
      const loaded = [];
      for (let i = 0; i < selected.length; i += 5) {
        loaded.push(...await Promise.all(selected.slice(i, i + 5).map(loadShard)));
        if (request !== historyRequest) return;
      }
      if (request !== historyRequest) return;
      archiveView = right < last || left < latest.ts[0];
      wantFour = false;
      const overlapsLive = right >= latest.ts[0] && left <= latest.ts.at(-1);
      data = loaded.length ? stitchHistory(loaded, latest, overlapsLive) : latest;
      data = { ...data, historical: archiveView };
      syncTimeframe();
      const rightIndex = atOrBefore(data.ts, right);
      const before = atOrBefore(data.ts, left);
      const leftIndex = before < rightIndex && data.ts[before] < left ? before + 1 : before;
      setRange(leftIndex, rightIndex);
      if (tab === 'radar') showStatus('');
    } catch {
      if (request === historyRequest && tab === 'radar') showStatus('History unavailable. Try again.', true);
    }
  }

  function showPreset(days) {
    if (!data || !latest) return;
    const span = (days * 96 - 1) * BAR;
    const right = data.ts[end];
    if (archiveView || right - span < latest.ts[0]) navigateHistory(right, span);
    else setRange(atOrBefore(data.ts, right - span), end);
  }

  function stepHistory(direction) {
    if (!data || data.four) return;
    const span = data.ts[end] - data.ts[start];
    const step = Math.max(BAR, Math.round(span / (2 * BAR)) * BAR);
    const right = data.ts[end] + direction * step;
    if (right >= latest.ts.at(-1) && latest.ts.at(-1) - span >= latest.ts[0]) showLive(true);
    else navigateHistory(right, span);
  }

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
    return !archiveView && start === bot.start && end === bot.end;
  }

  function reset() {
    ({ start, end } = botViewport(data));
    cursor = null;
    schedule();
  }

  function setRange(left, right) {
    const last = data.ts.length - 1;
    const span = clamp(Math.round(right - left), 0, data.four ? last : Math.min(last, 30 * 96 - 1));
    start = clamp(Math.round(left), 0, last - span);
    end = start + span;
    cursor = null;
    schedule();
  }

  function renderGroups() {
    const names = ['All', ...Object.keys(GROUPS)];
    if (group.includes('+')) names.unshift(group);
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

  function modelFor(name, compact, reference) {
    const result = computeRadar(data, start, mode, { last: end, group: name, pinned, count, hidden });
    const series = chartSeries(result, name, pinned, compact ? '' : focus);
    const focused = series.find(row => row.selected);
    return { data, btcPrices, start, end, mode, series, focused, compact, reference, pinned, yOverride: compact ? null : yOverride, top: result.top };
  }

  function buildModel() {
    const context = [mode, !!data.four, group, grid].join('/');
    yOverride = retainY(yOverride, yContext, context);
    yContext = context;
    byId('auto-y').hidden = !yOverride;
    renderCoins();
    const curve = mode === 'betaVol' ? null : btcReference(data, start, end, mode, btcPrices);
    const reference = curve && {
      coin: 'BTC', curve, valueAt: i => curve[i - start], endVal: curve.at(-1),
      color: 'rgba(245, 197, 66, 0.80)', priority: 5,
    };
    if (grid) {
      for (const tile of tiles) tile.view = modelFor(tile.name, true, reference);
      view = { data, btcPrices, start, end, mode };
    } else view = modelFor(group, false, reference);
    const { focused } = view;
    const stamp = byId('stamp');
    stamp.textContent = shortRome(data.ts[start]);
    stamp.dateTime = new Date(data.ts[start] * 1000).toISOString();
    pressed('presets', String((end - start + 1) / 6));
    byId('reset').disabled = atBot();
    dateJump.disabled = false;
    if (!data.four) {
      const historical = archiveView || data.ts[end] < latest.ts.at(-1);
      byId('hist-summary').hidden = !historical;
      byId('hist-range').textContent = utcDate(data.ts[start]) + ' – ' + utcDate(data.ts[end]) + ' UTC';
      byId('hist-forward').disabled = data.ts[end] >= latest.ts.at(-1);
      byId('hist-back').disabled = !!archiveWeeks && data.ts[start] <= archiveWeeks[0].start_ts;
      dateJump.textContent = shortDate(data.ts[start]) + ' – ' + shortDate(data.ts[end]);
      pressed('hist-width', String((data.ts[end] - data.ts[start] + BAR) / DAY));
    }
    byId('hide').hidden = byId('pin').hidden = !focused;
    byId('pin').setAttribute('aria-pressed', pinned.has(focus));
    byId('pin').textContent = pinned.has(focus) ? 'Unpin' : 'Pin';
  }

  function updateReadout() {
    const row = view.focused;
    const symbol = byId('symbol');
    const value = row && signed(row.valueAt(cursor ?? end), 2, radarUnit(mode));
    const text = row ? `${row.coin} · ${value} · ${groupOf(row.coin)}` : `${group} · ${view.series.length} alts · ${data.four ? "4H" : "15m"}`;
    if (symbol.textContent !== text) symbol.textContent = text;
    symbol.style.color = row?.color ?? 'var(--muted)';
  }

  function altText(row) {
    return row.coin + ' ' + signed(row.curve?.[(cursor ?? end) - start], 2, radarUnit(mode));
  }

  hud.addEventListener('pointerleave', () => { cursor = null; schedule(false); });
  function renderHud() {
    hud.hidden = cursor == null;
    if (hud.hidden) return;
    const price = btcPrices[cursor];
    const change = signed(rawReturn(price, btcPrices[start]), 2, '%');
    const bar = data.btc_ohlc?.[cursor];
    const ohlc = bar ? bar.map((value, i) => 'OHLC'[i] + ' ' + priceText(value)).join('  ') : priceText(price);
    const current = grid ? (activeTile ?? tiles[0]).view : view;
    const rows = current.top.filter(row => row.coin !== current.focused?.coin);
    if (current.focused) rows.unshift(current.focused);
    hud.textContent = [(data.live && cursor === data.ts.length - 1 ? "● Live · " : "") + shortRome(data.ts[cursor]) + ' Rome  ·  BTC ' + change, ohlc].join('\n') + '\n';
    for (const row of rows.slice(0, mobile.matches ? 2 : 3)) {
      const button = document.createElement('button');
      button.textContent = '×';
      button.setAttribute('aria-label', 'Hide ' + row.coin);
      button.onclick = () => toggleHidden(row.coin);
      hud.append(altText(row) + ' ', button, '  ');
    }
    hud.classList.toggle('flip', cursor < (start + end) / 2);
  }

  function isolate(name) {
    group = name;
    focus = '';
    setGrid(false);
    renderGroups();
  }

  function setGrid(enabled) {
    tileGesture?.clear();
    grid = enabled;
    cursor = null;
    activeTile = null;
    main.classList.toggle('is-grid', enabled);
    pressed('layout', enabled ? 'grid' : 'single');
    updateSplit();
    const names = mobile.matches ? mobileGroups : Object.keys(GROUPS);
    tiles = enabled ? names.map(name => {
      const tile = document.createElement('div');
      tile.className = 'tile';
      const header = document.createElement('div');
      header.className = 'tile-header';
      const button = document.createElement('button');
      button.textContent = '⤢';
      button.setAttribute('aria-label', 'Expand ' + name);
      const size = document.createElement('small');
      size.textContent = name.split('+').reduce((n, key) => n + (GROUPS[key]?.length ?? 0), 0);
      const value = document.createElement('span');
      header.append(name, size, value, button);
      button.addEventListener('click', () => isolate(name));
      const canvas = document.createElement('canvas');
      canvas.setAttribute('aria-label', name + ' performance');
      tile.append(header, canvas);
      const entry = { name, tile, canvas, value };
      attachChart(canvas, entry);
      attachTileExpand(entry, header);
      return entry;
    }) : [];
    wall.replaceChildren(...tiles.map(entry => entry.tile));
    schedule();
  }
  mobile.addEventListener('change', () => { if (grid) setGrid(true); });

  function switchTab(value) {
    tab = value;
    cursor = skewCursor = null;
    main.classList.toggle('is-skew', tab === 'skew');
    pressed('tabs', tab);
    showStatus('');
    if (tab === 'skew') loadSkew();
    else {
      if (data) renderGroups();
      if (!latest || Date.now() / 1000 - latest.generated_at_s >= 900) load();
    }
    schedule();
  }

  async function loadSkew() {
    if (skewLoading) return;
    skewLoading = true;
    if (!skew) byId('skew-time').textContent = 'Loading…';
    try {
      const response = await fetch('./btc_skew.json', { cache: 'no-store' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      skew = decodeSkew(await response.json());
      skewCursor = null;
      pressed('baseline', baseline ?? skew.baseline);
      if (tab === 'skew') showStatus('');
      schedule(false);
    } catch (error) {
      if (!skew) byId('skew-time').textContent = 'Unavailable';
      if (tab === 'skew') showStatus(`Skew refresh failed (${error.message}).${skew ? ' Showing last loaded data.' : ''}`);
    } finally {
      skewLoading = false;
    }
  }

  function renderSkew() {
    const index = skewCursor ?? skew.points.length - 1;
    byId('skew-time').textContent = shortRome(skew.timeAt(index)) + ' Rome';
    for (const id of ['rr', 'z']) {
      const key = id === 'rr' ? 'skew' : 'z' + (baseline ?? skew.baseline);
      const values = byId(id + '-values');
      values.replaceChildren(...tenors.map((tenor, i) => {
        const label = document.createElement('span');
        label.style.color = tenorColors[i];
        label.textContent = tenor.toUpperCase() + '  ' + skewValue(skew.points[index]?.[key + '_' + tenor], id === 'z');
        return label;
      }));
      drawSkew(byId(id), skew, key, skewCursor);
    }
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
      if (tab === 'skew') {
        if (skew) renderSkew();
        return;
      }
      if (!data) return;
      if (!view) {
        buildModel();
        syncRange();
      }
      view.cursor = cursor;
      if (grid) {
        for (const tile of tiles) {
          tile.view.cursor = cursor;
          drawPane(tile.canvas, false, tile.view);
          const leader = tile.view.top[0];
          tile.value.textContent = leader ? altText(leader) : '';
          tile.value.style.color = tile.view.series.find(row => row.coin === leader?.coin)?.color ?? '';
        }
      } else {
        updateReadout();
        drawPane(alts, false, view);
      }
      renderHud();
      drawPane(btc, true, view);
    });
  }

  function freshness() {
    if (!data) return;
    const minutes = Math.max(0, Math.floor((Date.now() / 1000 - data.generated_at_s) / 60));
    byId('freshness').textContent = `Updated ${minutes}m ago`;
    byId('freshness').classList.toggle('late', minutes > 20);
  }

  function syncTimeframe() {
    pressed('timeframe', data.four ? '4h' : '15m');
    byId('presets').hidden = !data.four;
    byId('inspect-15m').hidden = !data.four;
    byId('hist-nav').hidden = !!data.four;
    byId('live').hidden = !data.live;
    btcPrices = btcCloses(data);
    drawOverview(overview, btcPrices);
  }

  async function timeframe(four, refreshing = false) {
    wantFour = four;
    if (!latest) return;
    let message = '';
    if (four) {
      try {
        if (!history || latest.ts.at(-1) >= history.last_closed_ts + FOUR) {
          showStatus('Loading 4H…');
          pending ??= fetch('./latest_4h.json?t=' + Date.now(), { cache: 'no-store' })
            .then(response => {
              if (!response.ok) throw new Error('4H unavailable');
              return response.json();
            }).finally(() => { pending = null; });
          const next = await pending;
          if (!wantFour) return;
          if (next.ts.length !== 360 || next.ts.at(-1) + FOUR !== next.last_closed_ts ||
              next.last_closed_ts % FOUR !== 0 || !next.ts.every((t, i) => t === next.ts[0] + FOUR * i) ||
              next.btc_ohlc.length !== 360 || !next.btc_ohlc.every(validCandle)) throw new Error('Invalid history');
          history = next;
        }
        if (latest.ts.at(-1) > history.last_closed_ts + FOUR) throw new Error('Stale history');
        data = stitchFour(history, latest);
      } catch {
        if (!wantFour) return;
        history = null;
        wantFour = false;
        message = '4H unavailable. Showing 15m.';
      }
    }
    if (!wantFour) data = latest;
    syncTimeframe();
    if (!refreshing) reset();
    if (tab === 'radar') showStatus(message);
  }

  byId('timeframe').addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.value === '15m') showLive();
    else {
      ++historyRequest;
      archiveView = false;
      timeframe(true);
    }
  });
  select('presets', days => setRange(data.ts.length - Number(days) * 6, data.ts.length - 1));

  select('hist-width', showPreset);
  byId('hist-back').addEventListener('click', () => stepHistory(-1));
  byId('hist-forward').addEventListener('click', () => stepHistory(1));
  byId('hist-live').addEventListener('click', () => showLive(true));
  byId('inspect-15m').addEventListener('click', () => {
    if (data?.four) navigateHistory(data.ts[end], 3 * DAY - BAR);
  });
  const calendar = byId('calendar'), from = byId('from'), to = byId('to');
  const shortDate = ts => new Date(ts * 1000).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', timeZone: 'UTC',
  });
  const parseDay = value => {
    const ts = Date.parse(value + 'T00:00:00Z') / 1000;
    return Number.isFinite(ts) && utcDate(ts) === value ? ts : NaN;
  };
  let archiveMin, month, choosingEnd;
  function positionCalendar() {
    const rect = dateJump.getBoundingClientRect();
    const bottom = Math.min(innerHeight - 8, rect.top - 6);
    calendar.style.bottom = innerHeight - bottom + 'px';
    calendar.style.maxHeight = Math.max(0, bottom - 8) + 'px';
    calendar.style.left = clamp(rect.left, 8, innerWidth - calendar.offsetWidth - 8) + 'px';
  }
  window.addEventListener('resize', positionCalendar);
  function paintCalendar() {
    const first = utcDate(archiveMin), last = utcDate(latest.ts.at(-1));
    const a = parseDay(from.value), b = parseDay(to.value);
    const valid = a <= b && from.value >= first && to.value <= last;
    const long = valid && b - a >= 30 * DAY;
    byId('apply').disabled = !valid;
    byId('switch-four').hidden = !long;
    byId('hint').textContent = long ? '15m limit · last 30 days' : !valid ? first + ' – ' + last :
      choosingEnd ? 'Choose end date' : 'Choose start date';
    byId('month').textContent = month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const key = month.toISOString().slice(0, 7);
    byId('prev').disabled = key <= first.slice(0, 7);
    byId('next').disabled = key >= last.slice(0, 7);
    const days = byId('days');
    days.replaceChildren();
    for (const name of ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']) {
      const span = document.createElement('span');
      span.textContent = name;
      days.append(span);
    }
    for (let i = 0; i < 31; i++) {
      const date = utcDate(month.getTime() / 1000 + i * DAY);
      if (!date.startsWith(key)) break;
      const button = document.createElement('button');
      if (!i) button.style.gridColumnStart = (month.getUTCDay() + 6) % 7 + 1;
      button.textContent = i + 1;
      button.title = date;
      button.disabled = date < first || date > last;
      button.setAttribute('aria-pressed', date === from.value || date === to.value);
      if (date > from.value && date < to.value) button.className = 'within';
      button.onclick = () => {
        if (!choosingEnd || date < from.value) {
          from.value = to.value = date;
          choosingEnd = true;
        } else {
          to.value = date;
          choosingEnd = false;
        }
        paintCalendar();
      };
      days.append(button);
    }
    positionCalendar();
  }
  function showMonth(date) {
    month = new Date(date.slice(0, 7) + '-01T00:00:00Z');
    paintCalendar();
  }
  calendar.ontoggle = async event => {
    if (event.newState !== 'open') return;
    calendar.inert = true;
    positionCalendar();
    try {
      await archiveIndex();
      calendar.inert = false;
      if (!calendar.matches(':popover-open')) return;
      from.value = utcDate(data.ts[start]);
      to.value = utcDate(data.ts[end]);
      choosingEnd = false;
      showMonth(to.value);
    } catch {
      calendar.hidePopover();
      showStatus('History unavailable. Try again.', true);
    }
  };
  for (const [id, delta] of [['prev', -1], ['next', 1]]) {
    byId(id).onclick = () => {
      month.setUTCMonth(month.getUTCMonth() + delta);
      paintCalendar();
    };
  }
  for (const input of [from, to]) {
    input.oninput = () => {
      choosingEnd = false;
      const ts = parseDay(input.value);
      if (Number.isFinite(ts)) showMonth(utcDate(clamp(ts, archiveMin, latest.ts.at(-1))));
      else paintCalendar();
    };
    input.onkeydown = event => {
      if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const ts = parseDay(input.value);
      if (!Number.isFinite(ts)) return;
      input.value = utcDate(clamp(ts + (event.key === 'ArrowUp' ? DAY : -DAY), archiveMin, latest.ts.at(-1)));
      input.oninput();
    };
  }
  byId('apply').onclick = () => {
    const right = Math.min(parseDay(to.value) + DAY - BAR, latest.ts.at(-1));
    const left = Math.max(parseDay(from.value), archiveMin, parseDay(to.value) - 29 * DAY);
    calendar.hidePopover();
    navigateHistory(right, right - left);
  };
  byId('switch-four').onclick = () => {
    calendar.hidePopover();
    byId('timeframe').querySelector('[data-value="4h"]').click();
  };

  async function load() {
    if (refresh.disabled) return;
    refresh.disabled = true;
    try {
      const response = await fetch('./latest.json?t=' + Date.now(), { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const next = validate(await response.json());
      const previous = data;
      if (archiveView && previous) {
        latest = next;
        return;
      }
      const followBot = !previous || atBot();
      latest = next;
      setGroups(next.groups);
      if (wantFour) await timeframe(true, true);
      else { data = next; syncTimeframe(); }
      if (grid && !previous) setGrid(true);
      btcPrices = btcCloses(data);
      symbols = Object.keys(data.coins).filter(coin => coin !== 'BTC').sort();
      if (!previous && symbols.includes(startSymbol)) {
        group = groupOf(startSymbol);
        focus = startSymbol;
      }
      for (const coin of pinned) if (!symbols.includes(coin)) pinned.delete(coin);
      cleared = cleared.filter(coin => symbols.includes(coin));
      if (followBot || previous.four !== data.four) reset();
      else {
        const right = end === previous.ts.length - 1 ? data.ts.length - 1 : atOrBefore(data.ts, previous.ts[end]);
        const left = data.four && end === previous.ts.length - 1
          ? right - (end - start) : atOrBefore(data.ts, previous.ts[start]);
        setRange(left, right);
      }
      renderGroups();
      renderSheet();
      byId('copy').disabled = false;
      if (tab === 'radar' && !previous?.four) showStatus('');
      freshness();
      drawOverview(overview, btcPrices);
      if (deepLink) {
        const { target, span } = deepLink;
        deepLink = null;
        navigateHistory(target, span);
      }
    } catch (error) {
      if (tab === 'radar') showStatus(`Refresh failed (${error.message}).${data ? ' Showing last loaded data.' : ''}`);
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
  select('tabs', switchTab);
  select('layout', value => setGrid(value === 'grid'));
  select('baseline', value => { baseline = value; });
  select('modes', value => { mode = value; });
  select('groups', value => {
    const leavingPair = group.includes('+') && group !== value;
    group = value;
    if (leavingPair) renderGroups();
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
  byId('reset').addEventListener('click', () => archiveView ? showLive() : reset());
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

  let tileGesture;
  document.addEventListener('pointerdown', event => {
    if (tileGesture && (!event.isPrimary || !tileGesture.tile.contains(event.target))) tileGesture.clear();
  }, true);

  function attachTileExpand(entry, header) {
    const { tile, canvas, name, value } = entry;
    let down, previous;
    const point = event => ({
      x: event.clientX, y: event.clientY, time: event.timeStamp, type: event.pointerType,
    });
    function ignored(event) {
      if (event.target.closest('button') || event.target === value) return true;
      const hit = entry.view?.hit;
      if (event.target !== canvas || !hit) return false;
      const box = canvas.getBoundingClientRect();
      const x = event.clientX - box.left;
      const y = event.clientY - box.top;
      return x >= hit.right + 5 && hit.labels.some(label => Math.abs(label.position - y) <= 10);
    }
    function clear() {
      down = previous = null;
      if (tileGesture?.tile === tile) tileGesture = null;
    }
    tile.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || ignored(event)) {
        clear();
        return;
      }
      tileGesture = { tile, clear };
      down = { ...point(event), id: event.pointerId };
      if (header.contains(event.target)) header.setPointerCapture(event.pointerId);
    });
    tile.addEventListener('pointermove', event => {
      if (down?.id === event.pointerId && Math.hypot(event.clientX - down.x, event.clientY - down.y) >= 6) clear();
    });
    tile.addEventListener('pointerup', event => {
      if (down?.id !== event.pointerId) return;
      const tap = point(event);
      tap.dragged = Math.hypot(tap.x - down.x, tap.y - down.y) >= 6;
      if (tap.dragged || tap.time - down.time >= 250 || ignored(event)) {
        clear();
        return;
      }
      down = null;
      if (isDoubleTap(previous, tap)) {
        clear();
        isolate(name);
      } else previous = tap;
    });
    tile.addEventListener('pointercancel', clear);
    tile.addEventListener('lostpointercapture', event => {
      if (down?.id === event.pointerId) clear();
    });
  }

  function attachChart(canvas, tile) {
    const isSkew = canvas.id === 'rr' || canvas.id === 'z';
    const ready = () => isSkew ? skew : data;
    const pointers = new Map();
    let drag, pinch, holdTimer, tap;
    const localX = event => event.clientX - canvas.getBoundingClientRect().left;
    const bounds = () => (isSkew ? skewBounds : plotBounds)(canvas.getBoundingClientRect().width);
    function inspect(x) {
      if (isSkew) {
        const { left, right } = bounds();
        skewCursor = Math.round(clamp((x - left) / (right - left), 0, 1) * (skew.points.length - 1));
        schedule(false);
      } else {
        activeTile = tile;
        selectCursor(fraction(x));
      }
    }
    function clearCursor() {
      if (isSkew) skewCursor = null;
      else cursor = null;
      schedule(false);
    }
    canvas.addEventListener('pointerleave', () => {
      if (canvas === alts && view) view.hover = '';
      if (!pointers.size && !hud.contains(event.relatedTarget)) clearCursor();
    });
    canvas.addEventListener('blur', event => { if (!hud.contains(event.relatedTarget)) clearCursor(); });
    const model = () => tile ? tile.view : canvas === alts ? view : null;
    const labelAt = event => {
      const current = model();
      return localX(event) >= current?.hit?.right
        ? tickerAt(current, localX(event), event.clientY - canvas.getBoundingClientRect().top) : '';
    };
    canvas.addEventListener('contextmenu', event => {
      event.preventDefault();
      toggleHidden(labelAt(event));
    });
    function fraction(x) {
      const { left, right } = bounds();
      const pitch = (right - left) / (end - start + 1);
      return clamp((x - left - pitch / 2) / Math.max(1, right - left - pitch), 0, 1);
    }
    function beginDrag(x, y, pan = false) {
      drag = { x, y, start, end, pan, hold: false };
    }
    function beginPinch() {
      const [a, b] = pointers.values();
      const middle = fraction((a + b) / 2);
      pinch = { distance: Math.max(1, Math.abs(a - b)), span: end - start, center: start + (end - start) * middle };
      cursor = null;
    }

    canvas.addEventListener('pointerdown', event => {
      if (!ready() || event.button !== 0 || pointers.size >= 2) return;
      const x = localX(event);
      pointers.set(event.pointerId, x);
      canvas.setPointerCapture(event.pointerId);
      clearTimeout(holdTimer);
      if (pointers.size === 2) {
        clearCursor();
        if (isSkew) drag.pan = true;
        else beginPinch();
        return;
      }
      beginDrag(x, event.clientY);
      const current = model();
      const coin = labelAt(event);
      if (coin && (coin === current.hover || coin === focus || pinned.has(coin)) &&
          x >= current.hit.right + Math.min(47, canvas.clientWidth - current.hit.right - 15) &&
          x <= current.hit.right + 60) {
        drag.remove = coin;
      }
      if (canvas === alts && current?.hit && (event.shiftKey || x >= current.hit.right)) {
        drag.domain = current.hit;
        drag.verticalPan = x < current.hit.right;
        return;
      }
      if (event.pointerType === 'mouse') inspect(x);
      else holdTimer = setTimeout(() => {
        drag.hold = true;
        inspect(x);
      }, 250);
    });
    canvas.addEventListener('pointermove', event => {
      if (!ready()) return;
      const x = localX(event);
      if (!pointers.has(event.pointerId)) {
        if (!pointers.size && event.pointerType === 'mouse') {
          if (model()) model().hover = labelAt(event);
          inspect(x);
        }
        return;
      }
      pointers.set(event.pointerId, x);
      if (pinch) {
        const [a, b] = pointers.values();
        zoom(pinch.span * pinch.distance / Math.max(1, Math.abs(a - b)), pinch.center, fraction((a + b) / 2));
        return;
      }
      const dx = x - drag.x;
      if (drag.domain) {
        const dy = event.clientY - drag.y;
        if (drag.pan || Math.abs(dy) >= 4) {
          drag.pan = true;
          cursor = null;
          setY(adjustY(drag.domain, dy, drag.domain.height, drag.verticalPan));
        }
        return;
      }
      if (drag.hold && pointers.size === 1) inspect(x);
      else if (drag.pan || Math.hypot(dx, event.clientY - drag.y) >= 6) {
        clearTimeout(holdTimer);
        drag.pan = true;
        if (isSkew) return;
        const { left, right } = bounds();
        const shift = Math.round(dx * (drag.end - drag.start + 1) / (right - left));
        cursor = null;
        setRange(drag.start - shift, drag.end - shift);
      }
    });
    function release(event) {
      if (!pointers.has(event.pointerId)) return;
      clearTimeout(holdTimer);
      pointers.delete(event.pointerId);
      pinch = null;
      if (pointers.size) beginDrag(pointers.values().next().value, event.clientY, true);
      else if (isSkew || drag.hold || event.type !== 'pointerup') clearCursor();
      else if (!drag.pan) {
        const x = localX(event), y = event.clientY - canvas.getBoundingClientRect().top;
        if (drag.remove) {
          tileGesture?.clear();
          toggleHidden(drag.remove);
          return;
        }
        if (tile) {
          clearCursor();
          return;
        }
        if (tap && event.timeStamp - tap.time < 320 && Math.hypot(x - tap.x, y - tap.y) < 24) {
          tap = null;
          if (canvas === alts && x >= bounds().right) setY(null);
          else reset();
          return;
        }
        tap = { time: event.timeStamp, x, y };
        cursor = null;
        if (canvas === alts) focus = tickerAt(view, x, y);
        schedule();
      }
    }
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, release);
    canvas.addEventListener('dblclick', event => {
      if (canvas === alts && localX(event) >= bounds().right) setY(null);
      else if (!tile && !isSkew && data) reset();
    });
    canvas.addEventListener('wheel', event => {
      if (isSkew || !data) return;
      event.preventDefault();
      const f = fraction(localX(event));
      const span = end - start;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 300 : 1);
      zoom(span * Math.exp(clamp(delta * .0025, -1.5, 1.5)), start + span * f, f);
      selectCursor(f);
    }, { passive: false });
    canvas.addEventListener('keydown', event => {
      if (!ready()) return;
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
      const delta = event.key === 'ArrowLeft' ? -1 : 1;
      if (isSkew) {
        const last = skew.points.length - 1;
        skewCursor = clamp((skewCursor ?? last) + delta, 0, last);
      } else cursor = clamp((cursor ?? end) + delta, start, end);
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
  function updateSplit() {
    const btcPercent = grid ? gridBtcRatio * 100 : 100 - split;
    panes.style.setProperty('--alt', (100 - btcPercent) + 'fr');
    panes.style.setProperty('--btc', btcPercent + 'fr');
    splitter.setAttribute('aria-label', grid ? 'BTC pane height' : 'Alt pane height');
    splitter.setAttribute('aria-controls', grid ? 'wall btc' : 'alts btc');
    splitter.setAttribute('aria-valuemin', grid ? 15 : 40);
    splitter.setAttribute('aria-valuemax', grid ? 55 : 80);
    splitter.setAttribute('aria-valuenow', grid ? Math.round(btcPercent) : split);
    schedule(false);
  }

  function resizeSplit(value) {
    if (grid) gridBtcRatio = clampGridBtcRatio(1 - value / 100);
    else split = clamp(Math.round(value), 40, 80);
    updateSplit();
  }

  function saveGridSplit() {
    if (!grid) return;
    try {
      localStorage.setItem(gridSplitKey, gridBtcRatio);
    } catch {
      // Resizing still works without storage.
    }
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
  splitter.addEventListener('lostpointercapture', saveGridSplit);
  splitter.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const altPercent = grid ? (1 - gridBtcRatio) * 100 : split;
    resizeSplit({
      ArrowUp: altPercent - 2, ArrowDown: altPercent + 2,
      Home: grid ? 85 : 40, End: grid ? 45 : 80,
    }[event.key]);
    saveGridSplit();
  });

  attachChart(alts);
  attachChart(btc);
  attachChart(byId('rr'));
  attachChart(byId('z'));
  const observer = new ResizeObserver(() => {
    if (data && tab === 'radar') drawOverview(overview, btcPrices);
    schedule(false);
  });
  for (const element of [alts, btc, overview, byId('rr'), byId('z')]) observer.observe(element);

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
  function initialize() {
    initTelegram();
    const route = parseStart(window.Telegram?.WebApp?.initDataUnsafe?.start_param, location.search);
    startSymbol = route.symbol;
    const params = new URLSearchParams(location.search);
    const target = Number(params.get('ts'));
    if (Number.isSafeInteger(target) && target > 0) {
      const days = Number(params.get('win'));
      const span = (Math.round(clamp(days > 0 ? days : 3, 1 / 48, 30) * 96) - 1) * BAR;
      deepLink = { target, span };
    }
    switchTab(deepLink ? 'radar' : route.tab);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true });
  else initialize();
  setInterval(() => tab === 'skew' ? loadSkew() : load(), 15 * 60 * 1000);
  setInterval(freshness, 15 * 1000);
}

if (typeof document !== 'undefined') startApp();
