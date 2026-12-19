import assert from 'node:assert/strict';
import test from 'node:test';
import { anchorCommand, computeRadar, computeViewRadar, factorIndex, vrs } from '../app.js';

const closeTo = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10,
  `expected ${expected}, got ${actual}`);
const meta = (closes, fields = {}) => ({
  closes, beta: [1.5, 2.5], s_tot: [.2, .4], s_res: [.1, .6],
  stale: false, thin: false, ...fields,
});
const data = {
  ts: [900, 1800, 2700],
  factor_ts: [0, 1800],
  groups: { BR_MEME: ['PNUT'], TL_L1: ['ALT', 'GAP', 'NOSIG'] },
  coins: {
    BTC: meta([100, 103, 110], { s_tot: [.08, .3] }),
    ALT: meta([100, 110, 125]),
    PNUT: meta([100, 100, 100], { stale: true }),
    GAP: meta([null, 100, 120]),
    NOSIG: meta([100, 102, 120], { s_tot: [null, .2], s_res: [null, .1] }),
  },
};
const coin = (result, name = 'ALT') => result.rows.find(row => row.coin === name);

test('Raw % includes BTC, supports stale prices, and leaves vRS blank', () => {
  const result = computeRadar(data, 0, 'raw');
  closeTo(coin(result).endVal, 25);
  closeTo(result.benchmark.endVal, 10);
  assert.equal(coin(result, 'PNUT').endVal, 0);
  assert.equal(coin(result).vrs, null);
});

test('Vol uses the coin and BTC daily total sigmas from the anchor slot', () => {
  const result = computeRadar(data, 0, 'vol');
  closeTo(coin(result).endVal, Math.log(1.25) / .2);
  closeTo(coin(result).raw, 25);
  closeTo(result.benchmark.endVal, Math.log(1.10) / .08);
});

test('Beta+Vol uses residual sigma and excludes BTC', () => {
  const result = computeRadar(data, 0, 'beta');
  const expected = (Math.log(1.25) - 1.5 * Math.log(1.10)) / .1;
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
  closeTo(coin(exact).endVal, Math.log(125 / 110) / .4);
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

test('PNUT, missing anchor closes, and missing sigma stay out of normalized curves and highlights', () => {
  for (const mode of ['vol', 'beta']) {
    const result = computeRadar(data, 0, mode);
    for (const name of ['PNUT', 'GAP', 'NOSIG']) {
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

test('Window rebase selects the visible left bar and its latest available factor slot', () => {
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
    vol: Math.log(125 / 115) / .2,
    beta: (Math.log(125 / 115) - 1.5 * Math.log(110 / 105)) / .1,
  };
  for (const mode of Object.keys(expected)) {
    const window = computeViewRadar(snapshot, 0, 2, mode, 'window');
    assert.equal(window.i0, 2);
    closeTo(coin(window).curve[0], 0);
    closeTo(coin(window).endVal, expected[mode]);
    assert.ok(coin(window).curve.every(Number.isFinite));
    assert.deepEqual(computeViewRadar(snapshot, 0, 2, mode, 'anchor'), computeRadar(snapshot, 0, mode));
  }
  const exact = computeViewRadar(snapshot, 0, 3, 'vol', 'window');
  closeTo(coin(exact).endVal, Math.log(125 / 120) / .4);
  const noPriorSlot = computeViewRadar({ ...snapshot, factor_ts: [3000, 3600] }, 0, 2, 'beta', 'window');
  assert.equal(coin(noPriorSlot).curve, null);
});

test('Copy anchor stays yearless and floors a quarter-hour Rome candle', () => {
  const command = anchorCommand(Date.parse('2026-07-12T10:45:00Z') / 1000);
  assert.match(command, /^\/anchor \d{2}-\d{2} \d{2}:(00|30)$/);
  assert.equal(command, '/anchor 07-12 12:30');
});
