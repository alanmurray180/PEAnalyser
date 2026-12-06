import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInsights, rangePosition } from '../../site/insights.js';

const pt = (price, ttm, ntm, extra = {}) => ({ price, ttm, ntm, ...extra });
const stock = (symbol, price, now, { lo, hi, ev = [], chg = 0 } = {}) => ({
  symbol, type: 'stock', status: 'ok', price, changePct: chg, now, lo52: lo, hi52: hi, events: ev,
});

test('insights: trends, outliers, caveats', () => {
  const events = [{ date: '2025-04-08', label: 'Tariff low' }, { date: '2022-01-03', label: '2022 peak' }];
  const ev = (p25, e25, p22, e22) => [
    { id: '2025-04-08', ...pt(p25, e25, e25 * 1.1) },
    { id: '2022-01-03', ...pt(p22, e22, e22 * 1.1) },
  ];
  const rows = [
    // re-rated: price doubled, EPS flat
    stock('AAA', 200, pt(200, 5, 5.5), { lo: pt(100, 5, 5.5), hi: pt(205, 5, 5.5), ev: ev(100, 5, 120, 5) }),
    // earnings-driven: price +20%, EPS +60%
    stock('BBB', 120, pt(120, 8, 9), { lo: pt(90, 6, 7), hi: pt(130, 8, 9), ev: ev(100, 5, 110, 4) }),
    stock('CCC', 50, pt(50, 2.5, 2.7), { lo: pt(40, 2.5, 2.7), hi: pt(52, 2.5, 2.7), ev: ev(40, 2.5, 45, 2.4), chg: -4.5 }),
    stock('DDD', 300, pt(300, 2, 3), { lo: pt(200, 2, 3), hi: pt(310, 2, 3), ev: ev(200, 2, 250, 2) }), // dear + steep growth
    stock('EEE', 30, pt(30, 3, 2.7), { lo: pt(28, 3, 2.7), hi: pt(40, 3, 2.7), ev: ev(29, 3, 35, 3) }), // falling EPS
    { symbol: 'PND', type: 'stock', status: 'pending' },
    { symbol: 'SPY', type: 'etf', status: 'ok', price: 600, now: pt(600, 25, 28, { covNtm: 0.8 }), lo52: pt(500, 24, 27), hi52: pt(610, 25, 28), events: [] },
  ];
  const items = buildInsights({ rows, events }, { today: Date.parse('2026-12-06') });
  const txt = items.map((i) => `${i.kind}: ${i.text}`).join('\n');
  assert.match(txt, /Median stock forward PE is/);
  assert.match(txt, /Since Tariff low/);
  assert.match(txt, /Re-rating rather than earnings: AAA/);
  assert.match(txt, /Earnings outran the price: BBB/);
  assert.match(txt, /dearest DDD/);
  assert.match(txt, /steep growth: DDD/);
  assert.match(txt, /lower earnings: EEE/);
  assert.match(txt, /Big moves today: CCC −4\.5%/);
  assert.match(txt, /ETF forward PEs \(look-through\): SPY/);
  assert.match(txt, /1 still loading \(PND\)/);
  assert.ok(items.find((i) => /Re-rating/.test(i.text)).syms.includes('AAA'));
  // ordering: trends before outliers
  assert.equal(items[0].kind, 'Trend');
});

test('insights: empty and sparse data do not throw', () => {
  assert.deepEqual(buildInsights(null), []);
  assert.deepEqual(buildInsights({ rows: [], events: [] }), []);
  const one = buildInsights({ rows: [{ symbol: 'X', type: 'stock', status: 'ok', price: 10, now: { ttm: -1, ntm: null } }], events: [] });
  assert.ok(Array.isArray(one));
});

test('rangePosition', () => {
  const r = { price: 150, now: { ntm: 10 }, lo52: { price: 100, ntm: 10 }, hi52: { price: 200, ntm: 10 } };
  assert.equal(rangePosition(r), 0.5);
});
