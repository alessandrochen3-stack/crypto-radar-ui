import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adjustY, altBounds, retainY, setGroups, stitchFour, stitchHistory, fourFactors, GROUPS, anchorCommand, botViewport, chartSeries, computeRadar, factorIndex,
  btcReference, clampGridBtcRatio, isDoubleTap, decodeSkew, groupOf, parseStart, placeLabels, priceBounds, skewValue, validate, vrs,
} from '../app.js';

const closeTo = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10,
  `expected ${expected}, got ${actual}`);
const meta = (closes, fields = {}) => ({
  closes, beta: [1.5, 2.5], s_tot: [.2, .4], s_res: [.1, .6],
  stale: false, thin: false, ...fields,
});
const data = {
  ts: [900, 1800, 2700],
  factor_ts: [0, 1800],
  coins: {
    BTC: meta([100, 103, 110], { s_tot: [.08, .3] }),
    ALT: meta([100, 110, 125]),
    STALE: meta([100, 100, 100], { stale: true }),
    GAP: meta([null, 100, 120]),
    NOSIG: meta([100, 102, 120], { s_tot: [null, .2], s_res: [null, .1] }),
  },
};
const coin = (result, name = 'ALT') => result.rows.find(row => row.coin === name);

test('Raw % includes BTC, supports stale prices, and leaves vRS blank', () => {
  const result = computeRadar(data, 0, 'raw');
  closeTo(coin(result).endVal, 25);
  closeTo(result.benchmark.endVal, 10);
  assert.equal(coin(result, 'STALE').endVal, 0);
  assert.equal(coin(result).vrs, null);
});

test('Vol scales the entire curve by the viewport horizon and anchor sigma', () => {
  const result = computeRadar(data, 0, 'vol');
  closeTo(coin(result).endVal, Math.log(1.25) / (.2 * Math.sqrt(2 / 96)));
  closeTo(coin(result).raw, 25);
  closeTo(coin(result).curve[1], Math.log(1.10) / (.2 * Math.sqrt(2 / 96)));
  closeTo(coin(computeRadar(data, 0, 'vol', { last: 1 })).endVal, Math.log(1.10) / (.2 * Math.sqrt(1 / 96)));
  closeTo(coin(computeRadar(data, 0, 'vol', { last: 0 })).endVal, 0);
  closeTo(result.benchmark.endVal, Math.log(1.10) / (.08 * Math.sqrt(2 / 96)));
});

test('Beta+Vol uses residual sigma and excludes BTC', () => {
  const result = computeRadar(data, 0, 'betaVol');
  const expected = (Math.log(1.25) - 1.5 * Math.log(1.10)) / (.1 * Math.sqrt(2 / 96));
  closeTo(coin(result).curve[1], (Math.log(1.10) - 1.5 * Math.log(1.03)) / (.1 * Math.sqrt(2 / 96)));
  closeTo(coin(result).endVal, expected);
  closeTo(coin(result).curve[0], 0);
  closeTo(coin(result).vrs, expected * 2);
  assert.equal(result.benchmark, null);
  assert.equal(coin(result, 'BTC'), undefined);
});

test('lagged lookup uses exact or prior slot and never consumes future data', () => {
  assert.equal(factorIndex([100, 200, 300], 50), 0);
  assert.equal(factorIndex([100, 200, 300], 199), 0);
  assert.equal(factorIndex([100, 200, 300], 200), 1);
  assert.equal(factorIndex([100, 200, 300], 999), 2);
  const exact = computeRadar(data, 1, 'vol');
  closeTo(coin(exact).endVal, Math.log(125 / 110) / (.4 * Math.sqrt(1 / 96)));
  const future = computeRadar({ ...data, factor_ts: [1000, 1800] }, 0, 'vol');
  assert.equal(coin(future).curve, null);
});

test('vRS uses the 0.25 day floor and elapsed candle time above it', () => {
  assert.equal(vrs(8, 0), 16);
  assert.equal(vrs(8, .24), 16);
  assert.equal(vrs(8, .25), 16);
  assert.equal(vrs(8, 4), 4);
  assert.equal(vrs(null, 4), null);
});

test('Stale prices, missing anchor closes, and missing sigma stay out of normalized curves and highlights', () => {
  for (const mode of ['vol', 'betaVol']) {
    const result = computeRadar(data, 0, mode);
    for (const name of ['STALE', 'GAP', 'NOSIG']) {
      assert.equal(coin(result, name).stale, true);
      assert.equal(coin(result, name).curve, null);
      assert.equal(coin(result, name).endVal, null);
      assert.ok(![...result.top, ...result.bottom].some(row => row.coin === name));
    }
  }
});

test('Copy anchor floors Rome wall time to a half-hour across date and DST changes', () => {
  const seconds = iso => Date.parse(iso) / 1000;
  assert.equal(anchorCommand(seconds('2026-12-19T23:29:59Z')), '/anchor 12-20 00:00');
  assert.equal(anchorCommand(seconds('2026-12-31T23:44:59Z')), '/anchor 01-01 00:30');
  assert.equal(anchorCommand(seconds('2026-07-12T10:59:59Z')), '/anchor 07-12 12:30');
  assert.equal(anchorCommand(seconds('2026-03-29T01:15:00Z')), '/anchor 03-29 03:00');
  assert.equal(anchorCommand(seconds('2026-10-25T01:45:00Z')), '/anchor 10-25 02:30');
});

test('Viewport rebase selects the visible left bar and its latest available factor slot', () => {
  const snapshot = {
    ...data,
    ts: [900, 1800, 2700, 3600, 4500],
    factor_ts: [0, 3600],
    coins: {
      BTC: meta([100, 103, 105, 107, 110], { s_tot: [.08, .3] }),
      ALT: meta([100, 110, 115, 120, 125]),
    },
  };
  const expected = {
    raw: (125 / 115 - 1) * 100,
    vol: Math.log(125 / 115) / (.2 * Math.sqrt(2 / 96)),
    betaVol: (Math.log(125 / 115) - 1.5 * Math.log(110 / 105)) / (.1 * Math.sqrt(2 / 96)),
  };
  for (const mode of Object.keys(expected)) {
    const window = computeRadar(snapshot, 2, mode);
    assert.equal(window.i0, 2);
    closeTo(coin(window).curve[0], 0);
    closeTo(coin(window).endVal, expected[mode]);
    assert.ok(coin(window).curve.every(Number.isFinite));
  }
  const exact = computeRadar(snapshot, 3, 'vol');
  closeTo(coin(exact).endVal, Math.log(125 / 120) / (.4 * Math.sqrt(1 / 96)));
  const noPriorSlot = computeRadar({ ...snapshot, factor_ts: [3000, 3600] }, 2, 'betaVol');
  assert.equal(coin(noPriorSlot).curve, null);
});

test('Copy anchor stays yearless and floors a quarter-hour Rome candle', () => {
  const command = anchorCommand(Date.parse('2026-07-12T10:45:00Z') / 1000);
  assert.match(command, /^\/anchor \d{2}-\d{2} \d{2}:(00|30)$/);
  assert.equal(command, '/anchor 07-12 12:30');
});

test('Bot viewport starts at the anchor with no margin and ends at the newest bar', () => {
  for (const [ts, start] of [[0, 0], [1800, 1], [1900, 1], [2700, 2]]) {
    assert.deepEqual(botViewport({ ...data, anchor: { ts } }), { start, end: 2 });
  }
});

test('Moving either handle recomputes visible returns, ranks and the copy timestamp', () => {
  const snapshot = {
    ...data,
    coins: { ...data.coins, SOL: meta([100, 120, 110]) },
  };
  const early = computeRadar(snapshot, 0, 'raw', { last: 1 });
  assert.equal(early.top[0].coin, 'SOL');
  assert.equal(coin(early).curve.length, 2);
  const later = computeRadar(snapshot, 1, 'raw');
  assert.equal(later.top[0].coin, 'GAP');
  for (const row of later.rows) closeTo(row.curve[0], 0);
  assert.equal(anchorCommand(snapshot.ts[later.i0]), '/anchor 01-01 01:30');
});

setGroups({
  AI: ['AIXBT', ...Array.from({ length: 7 }, (_, i) => 'A' + i)],
  DeFi: ['JUP', 'UNI', 'D1', 'D2'], L2: ['LINK'], Perps: ['P1', 'P2'],
  PoW: ['W1', 'W2'], Pay: ['X1', 'X2', 'X3', 'XRP'],
});

test('Feed groups map each ticker with future symbols in Other', () => {
  assert.equal(groupOf('LINK'), 'L2');
  assert.equal(groupOf('NEW'), 'Other');
  const other = computeRadar(data, 0, 'raw', { group: 'Other' });
  assert.deepEqual(other.rows.map(row => row.coin), ['ALT', 'STALE', 'GAP', 'NOSIG']);
});

test('All highlights only the requested extremes and pins, isolated small groups use distinct hues', () => {
  const coins = { BTC: data.coins.BTC };
  Object.values(GROUPS).flat().forEach((symbol, i) => { coins[symbol] = meta([100, 101, 70 + i]); });
  const pinned = new Set(['JUP']);
  for (const count of [3, 5, 8]) {
    const result = computeRadar({ ...data, coins }, 0, 'raw', { count });
    const lines = chartSeries(result, 'All', pinned);
    assert.equal(lines.filter(row => row.priority).length, count * 2 + 1);
    assert.equal(lines.find(row => row.coin === 'XRP').color, '#00e676');
    assert.equal(lines.find(row => row.coin === 'AIXBT').color, '#ff5252');
    assert.equal(lines.find(row => row.coin === 'JUP').color, '#ffd54f');
    assert.equal(lines.find(row => row.coin === 'UNI').color, 'rgba(148,163,184,0.12)');
  }
  const ai = computeRadar({ ...data, coins }, 0, 'raw', { group: 'AI' });
  const isolated = chartSeries(ai, 'AI', pinned);
  assert.equal(isolated.length, 8);
  assert.equal(new Set(isolated.map(row => row.color)).size, 8);
  const pins = computeRadar({ ...data, coins }, 0, 'raw', { group: 'Pinned', pinned });
  assert.deepEqual(pins.rows.map(row => row.coin), ['JUP']);
});

test('Coincident ticker pills respect capacity, spacing, bounds and selected priority', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ endVal: 3, priority: i === 19 ? 4 : 2 }));
  for (const target of [0, 50, 100]) {
    const labels = placeLabels(rows, () => target, 10, 100);
    assert.equal(labels.length, 5);
    assert.ok(labels.some(label => label.row === rows[19]));
    assert.ok(labels.every(({ position }, i) => position >= 10 && position <= 100 &&
      (!i || position - labels[i - 1].position >= 21)));
  }
});

const bars = [[95, 200, 50, 100], [100, 108, 95, 103], [103, 115, 98, 110]];

test('BTC bounds include visible wicks only with 6% padding on both sides', () => {
  const prices = data.coins.BTC.closes;
  assert.deepEqual(priceBounds(bars, prices, 1, 2), { min: 93.8, max: 116.2 });
  assert.deepEqual(priceBounds(undefined, prices, 1, 2), { min: 102.58, max: 110.42 });
  const flat = priceBounds([[100, 100, 100, 100]], prices, 0, 0);
  assert.ok(flat.min < 100 && flat.max > 100);
});

test('Only absent OHLC falls back to closes. Reject malformed, inverted or misaligned bars', () => {
  const snapshot = {
    ...data, schema_version: 1, generated_at_s: 2700, anchor: { ts: 900 },
    coins: { BTC: { ...data.coins.BTC, badges: [], derivs: {} } },
  };
  assert.equal(validate(snapshot), snapshot);
  assert.equal(validate({ ...snapshot, btc_ohlc: bars }).btc_ohlc, bars);
  for (const invalid of [null, bars.slice(1), ...[null, [1, 2, 1], [2, 1, 1, 1], [1, 3, 2, 3], [1, 2, 0, 1]]
    .map(bar => [bar, ...bars.slice(1)])]) {
    assert.throws(() => validate({ ...snapshot, btc_ohlc: invalid }), /Unexpected radar data/);
  }
});

test('Legacy Beta mode falls back to Raw', () => {
  const legacy = computeRadar(data, 0, 'beta');
  const raw = computeRadar(data, 0, 'raw');
  assert.deepEqual(legacy.benchmark, raw.benchmark);
  assert.deepEqual(legacy.rows.map(({ curve, endVal, vrs }) => ({ curve, endVal, vrs })),
    raw.rows.map(({ curve, endVal, vrs }) => ({ curve, endVal, vrs })));
});

test('Mobile combined groups isolate the union, with no extra symbols', () => {
  const coins = { BTC: data.coins.BTC };
  for (const name of Object.values(GROUPS).flat()) coins[name] = data.coins.ALT;
  for (const group of ['DeFi+Perps', 'Pay+PoW']) {
    const { rows } = computeRadar({ ...data, coins }, 0, 'raw', { group });
    assert.deepEqual(rows.map(row => row.coin).sort(), group.split('+').flatMap(key => GROUPS[key]).sort());
  }
});

test('Telegram start parameter wins, with a case-insensitive URL fallback', () => {
  assert.deepEqual(parseStart('tao', '?startapp=skew'), { tab: 'radar', symbol: 'TAO' });
  assert.deepEqual(parseStart('SKEW', '?startapp=SOL'), { tab: 'skew' });
  assert.deepEqual(parseStart(undefined, '?startapp=sKeW'), { tab: 'skew' });
  assert.deepEqual(parseStart(' ', '?foo=1&startapp=sol'), { tab: 'radar', symbol: 'SOL' });
  assert.deepEqual(parseStart(undefined, ''), { tab: 'radar', symbol: '' });
});

const skewSnapshot = {
  schema_version: 1,
  latest: { z30_7d: null, z30_30d: null, z60_7d: 0.123, z60_30d: 0 },
  series: {
    start_s: 900, step_s: 1800, scale: 1000,
    columns: ['skew_7d', 'z30_7d', 'z60_7d', 'skew_30d', 'z30_30d', 'z60_30d'],
    rows: [[0, -6000, 0, 340, -8900, 100, -16], [2, -6410, null, 123, -8762, null, 0]],
  },
};

test('Skew decodes scaled rows, leaving gaps and explicit nulls distinct from zero', () => {
  const { points, timeAt } = decodeSkew(skewSnapshot);
  assert.equal(timeAt(2), 4500);
  assert.equal(points[0].z30_7d, 0);
  assert.equal(points[1], undefined);
  assert.equal(points[2].z30_7d, null);
  assert.equal(points[2].skew_30d, -8.762);
  assert.equal(points[2].z60_7d, 0.123);
  assert.equal(skewValue(points[2].z30_30d, true), 'n/a (<99% cov)');
  assert.equal(skewValue(points[2].z60_30d, true), '0.00 Z');
});

test('Skew prefers live 30d including zero and otherwise selects 60d', () => {
  assert.equal(decodeSkew(skewSnapshot).baseline, '60');
  const latest = { ...skewSnapshot.latest, z30_7d: 0 };
  assert.equal(decodeSkew({ ...skewSnapshot, latest }).baseline, '30');
  assert.throws(() => decodeSkew({ ...skewSnapshot, series: { ...skewSnapshot.series, columns: [] } }));
});

test('4H stitch excludes boundary, combines OHLC and keeps source immutable', () => {
  const h = { ts: [0], btc_ohlc: [[1, 2, 1, 2]], coins: { BTC: meta([2]), ALT: meta([4]) } };
  const m = { ts: [14400, 15300, 16200], btc_ohlc: [[1, 99, 1, 2], [2, 5, 2, 4], [4, 6, 3, 5]],
    coins: { BTC: meta([2, 4, 5]), ALT: meta([4, 6, 8]) } };
  const live = stitchFour(h, m);
  assert.deepEqual(live.ts, [0, 14400]);
  assert.deepEqual(live.btc_ohlc.at(-1), [2, 6, 2, 5]);
  assert.deepEqual(live.coins.ALT.closes, [4, 8]);
  const closed = stitchFour(h, { ...m, ts: [14400] });
  assert.equal(closed.live, false);
  assert.deepEqual(closed.btc_ohlc, [[1, 2, 1, 2]]);
});

test('4H beta, vol and residual use 42 returns ending at viewport anchor', () => {
  const prices = f => {
    const p = [1, 100];
    for (let i = 0; i < 60; i++) p.push(p.at(-1) * Math.exp(f(i)));
    return p;
  };
  const btc = prices(i => (i % 2 ? 1 : -1) * 0.01);
  const alt = prices(i => (i % 2 ? 1 : -1) * 0.02 + (i % 6 - i % 2 - 2) * 0.001);
  const [beta, vol, res] = fourFactors(btc, alt, 43);
  closeTo(beta, 2);
  closeTo(vol, 0.02 * 1.4826 * Math.sqrt(6));
  closeTo(res, 0.002 * 1.4826 * Math.sqrt(6));
  const snapshot = { four: true, ts: btc.map((_, i) => i * 14400), coins: { BTC: meta(btc), ALT: meta(alt) } };
  for (const [mode, expected] of [['vol', -0.022 / (vol * Math.sqrt(1 / 6))], ['betaVol', -0.002 / (res * Math.sqrt(1 / 6))]]) {
    closeTo(computeRadar(snapshot, 43, mode, { last: 44 }).rows[0].endVal, expected);
  }

  const [windowBeta, windowVol, windowRes] = fourFactors(btc, alt, 42);
  const totalCurve = computeRadar(snapshot, 42, 'vol', { last: 44 }).rows[0].curve;
  const residualCurve = computeRadar(snapshot, 42, 'betaVol', { last: 44 }).rows[0].curve;
  for (const i of [43, 44]) {
    const altReturn = Math.log(alt[i] / alt[42]);
    const btcReturn = Math.log(btc[i] / btc[42]);
    closeTo(totalCurve[i - 42], altReturn / (windowVol * Math.sqrt(2 / 6)));
    closeTo(residualCurve[i - 42], (altReturn - windowBeta * btcReturn) / (windowRes * Math.sqrt(2 / 6)));
  }
});

test('A three-day window scales daily total and residual sigma by square root of three', () => {
  for (const [four, seconds, bars] of [[false, 900, 288], [true, 14400, 18]]) {
    const start = four ? 42 : 0;
    const end = start + bars;
    const ts = Array.from({ length: end + 1 }, (_, i) => i * seconds);
    const btc = ts.map((_, i) => Math.exp(4 + 0.01 * (i % 2)));
    const alt = ts.map((_, i) => Math.exp(4 + 0.02 * (i % 2) + 0.003 * (i % 3) + 0.01 * Math.max(0, i - start)));
    const snapshot = { four, ts, factor_ts: [0], coins: { BTC: meta(btc), ALT: meta(alt) } };
    const [beta, total, residual] = four ? fourFactors(btc, alt, start) : [1.5, .2, .1];
    const totalReturn = Math.log(alt[end] / alt[start]);
    const residualReturn = totalReturn - beta * Math.log(btc[end] / btc[start]);
    closeTo(coin(computeRadar(snapshot, start, 'vol')).endVal, totalReturn / (total * Math.sqrt(3)));
    closeTo(coin(computeRadar(snapshot, start, 'betaVol')).endVal, residualReturn / (residual * Math.sqrt(3)));
  }
});

test('BTC reference uses OHLC closes, with a zero residual curve', () => {
  const market = { ...data, btc_ohlc: [100, 105, 120].map(c => [c, c, c, c]) };
  const raw = btcReference(market, 1, 2, 'raw');
  assert.equal(raw[0], 0);
  closeTo(raw[1], (120 / 105 - 1) * 100);
  assert.deepEqual([...btcReference(market, 1, 2, 'betaVol')], [0, 0]);
  assert.ok(computeRadar(market, 1, 'raw').rows.every(row => row.coin !== 'BTC'));
});

for (const [label, step, four] of [['15m', 900, false], ['4H', 14400, true]]) {
  test(`BTC Vol shares the alt horizon scale on ${label}`, () => {
    const closes = Array.from({ length: 60 }, (_, i) => 100 + i + Math.sin(i));
    const market = {
      ts: closes.map((_, i) => i * step), four, factor_ts: [0],
      btc_ohlc: closes.map(c => [c, c, c, c]),
      coins: { BTC: meta(closes, { s_tot: [.2] }), ALT: meta(closes) },
    };
    const start = 42;
    const daily = four ? fourFactors(closes, closes, start)[1] : .2;
    for (const end of [start, start + 1, start + 12]) {
      const expected = Math.log(closes[end] / closes[start]) /
        (daily * Math.sqrt(Math.max(end - start, 1) * step / 86400));
      const reference = btcReference(market, start, end, 'vol');
      closeTo(reference.at(-1), expected);
      closeTo(reference.at(-1), coin(computeRadar(market, start, 'vol', { last: end })).endVal);
    }
  });
}

test('BTC Vol estimates missing 15m daily sigma from a seven-day window', () => {
  const closes = Array.from({ length: 673 }, (_, i) =>
    100 * Math.exp(Math.floor(i / 2) * .01 + i % 2 * .002));
  const market = {
    ts: closes.map((_, i) => i * 900), factor_ts: [0],
    btc_ohlc: closes.map(c => [c, c, c, c]),
    coins: { BTC: meta(closes, { s_tot: [null] }) },
  };
  closeTo(btcReference(market, 0, 2, 'vol')[2],
    .01 / (1.4826 * .003 * Math.sqrt(96) * Math.sqrt(2 / 96)));
});

test('Grid BTC split clamps at 15% and 55%', () => {
  assert.deepEqual([.05, .15, .31, .55, .8].map(clampGridBtcRatio), [.15, .15, .31, .55, .55]);
});

test('Double tap requires nearby, timely taps without dragging', () => {
  const first = { x: 10, y: 10, time: 100, type: 'touch' };
  const second = { ...first, x: 16, y: 16, time: 399 };
  assert.ok(isDoubleTap(first, second));
  assert.ok(isDoubleTap(first, { ...second, x: 22, y: 10, time: 400 }));
  assert.ok(!isDoubleTap(first, { ...second, time: 401 }));
  assert.ok(!isDoubleTap(first, { ...second, x: 21, y: 21 }));
  assert.ok(!isDoubleTap(first, { ...second, dragged: true }));
  assert.ok(!isDoubleTap({ ...first, dragged: true }, second));
});

function historyFixture(ts, factor_ts, closes, beta, fields = {}) {
  const row = { closes, beta, s_tot: beta.map(value => value / 10), s_res: beta.map(value => value / 20) };
  return {
    ts, factor_ts, btc_ohlc: closes.map(close => [close, close, close, close]),
    coins: { BTC: row, ALT: { ...row, ...fields } },
  };
}

test('history stitches out-of-order shards and deduplicates Monday boundary', () => {
  const monday = Date.UTC(2026, 11, 21) / 1000;
  const sunday = historyFixture([monday - 900, monday], [monday - 21600, monday], [100, 101], [1, 2]);
  const next = historyFixture([monday, monday + 900], [monday], [101, 102], [2]);
  const live = historyFixture([monday + 1800], [monday], [103], [2]);
  const stitched = stitchHistory([next, sunday], live);
  assert.deepEqual(stitched.ts, [monday - 900, monday, monday + 900, monday + 1800]);
  assert.deepEqual(stitched.coins.ALT.closes, [100, 101, 102, 103]);
  assert.deepEqual(stitched.btc_ohlc.map(bar => bar[3]), [100, 101, 102, 103]);
  assert.deepEqual(stitched.factor_ts, [monday - 21600, monday]);
});

test('overlapping live bars and factors take precedence and preserve metadata', () => {
  const older = historyFixture([0, 900], [0], [100, 101], [1]);
  const latest = {
    ...historyFixture([900, 1800], [0, 1800], [105, 106], [2, 3], { badges: ['test'], derivs: { oi: 5 } }),
    anchor: { ts: 900 },
  };
  const stitched = stitchHistory([older], latest);
  assert.deepEqual(stitched.coins.ALT.closes, [100, 105, 106]);
  assert.deepEqual(stitched.btc_ohlc[1], latest.btc_ohlc[0]);
  assert.deepEqual(stitched.coins.ALT.beta, [2, 3]);
  assert.deepEqual(stitched.coins.ALT.badges, ['test']);
  assert.deepEqual(stitched.coins.ALT.derivs, { oi: 5 });
  assert.equal(stitched.anchor, latest.anchor);
});

test('history factors stay aligned and select only the grid point known at the anchor', () => {
  const monday = Date.UTC(2026, 11, 21) / 1000;
  const old = historyFixture([monday - 900], [monday - 21600], [100], [1]);
  const next = historyFixture([monday, monday + 900], [monday], [101, 102], [2]);
  const live = historyFixture([monday + 21600], [monday + 21600], [105], [3]);
  const stitched = stitchHistory([next, old], live);
  const from = anchor => coin(computeRadar(stitched, anchor, 'betaVol'));
  assert.equal(from(0).beta, 1);
  assert.equal(from(1).beta, 2);
  assert.equal(from(2).beta, 2);
  assert.equal(from(2).total, .2);
  assert.equal(from(2).residual, .1);
});

test('archive-only overview excludes a disjoint live feed while retaining live metadata', () => {
  const older = historyFixture([0, 900], [0], [100, 101], [1]);
  const live = historyFixture([604800], [604800], [106], [3], { badges: ['test'] });
  const archived = stitchHistory([older], live, false);
  assert.deepEqual(archived.ts, [0, 900]);
  assert.deepEqual(archived.factor_ts, [0]);
  assert.deepEqual(archived.coins.ALT.badges, ['test']);
});

for (const [days, weeks] of [[14, 3], [30, 5]]) {
  test(days + 'D stitch deduplicates overlapping weeks and aligns ordered factors', () => {
    const shards = Array.from({ length: weeks }, (_, w) => {
      const times = Array.from({ length: 673 }, (_, i) => (w * 672 + i) * 900);
      const factors = times.filter((_, i) => i % 24 === 0);
      return historyFixture(times, factors, times, factors);
    });
    const data = stitchHistory(shards.reverse(), shards[0], false);
    assert.equal(data.ts.length, weeks * 672 + 1);
    assert.equal(data.ts.slice(96, 96 + days * 96).length, days * 96);
    assert.deepEqual(data.coins.ALT.closes, data.ts);
    assert.equal(data.factor_ts.length, weeks * 28 + 1);
    assert.ok(data.factor_ts.every((t, i) => t === i * 21600));
    assert.deepEqual(data.coins.ALT.beta, data.factor_ts);
  });
}

test('hidden extreme leaves rankings and auto bounds while BTC stays', () => {
  const data = historyFixture([0, 900], [0], [100, 102], [1]);
  data.coins.SPIKE = { ...data.coins.ALT, closes: [100, 900] };
  const full = computeRadar(data, 0, 'raw');
  const visible = computeRadar(data, 0, 'raw', { hidden: new Set(['SPIKE', 'BTC']) });
  assert.equal(visible.benchmark.coin, 'BTC');
  for (const rows of [visible.top, visible.bottom, visible.rows]) {
    assert.deepEqual(rows.map(row => row.coin), ['ALT']);
  }
  assert.ok(altBounds(visible.rows).max < altBounds(full.rows).max / 10);
});

test('manual zoom preserves midpoint and pan preserves span', () => {
  const domain = { min: -4, max: 6 };
  const zoom = adjustY(domain, -150, 200, false);
  closeTo(zoom.min + zoom.max, 2);
  closeTo(zoom.max - zoom.min, 10 / Math.E);
  closeTo(adjustY(zoom, 150, 200, false).max, 6);
  assert.deepEqual(adjustY(domain, 40, 200, true), { min: -2, max: 8 });
});

test('manual bounds reset on mode, timeframe, group or layout change', () => {
  const domain = { min: -4, max: 6 };
  const key = 'raw/false/All/false';
  assert.equal(retainY(domain, key, key), domain);
  for (const next of ['vol/false/All/false', 'raw/true/All/false', 'raw/false/AI/false', 'raw/false/All/true']) {
    assert.equal(retainY(domain, key, next), null);
  }
});
