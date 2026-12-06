// Rules-based commentary on the dashboard data: trends first, then outliers, then things to watch.
// Pure function of the /api/dashboard payload, so it is independent of the view toggles and testable.
// Always uses point-in-time EPS and live prices for "now".

const DAY = 86400000;

const median = (a) => {
  const v = a.filter(Number.isFinite).sort((x, y) => x - y);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const x1 = (v) => (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + '×';
const pct = (v, dp = 0) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v * 100).toFixed(dp) + '%';
const dShort = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' });
const rel = (v) => `${Math.abs(v * 100).toFixed(0)}% ${v >= 0 ? 'above' : 'below'}`;
const list = (a) => (a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);

/** PE at a point: price / EPS, or null when EPS missing or non-positive. */
function pe(price, eps) {
  return Number.isFinite(price) && Number.isFinite(eps) && eps > 0 ? price / eps : null;
}
const nowPe = (r, m) => pe(r.price, r.now?.[m]);
const ptPe = (pt, m) => (pt && !pt.missing ? pe(pt.price, pt[m]) : null);
const evPt = (r, date) => (r.events || []).find((e) => e.id === date || e.date === date) || null;

/** Where today's multiple sits between the multiples at the 52-week price low (0) and high (1). */
export function rangePosition(r, m = 'ntm') {
  const lo = ptPe(r.lo52, m), hi = ptPe(r.hi52, m), cur = nowPe(r, m);
  if (lo === null || hi === null || cur === null || Math.abs(hi - lo) < 1e-9) return null;
  return (cur - lo) / (hi - lo);
}

export function buildInsights(data, { today = Date.now() } = {}) {
  const out = [];
  const rows = (data?.rows || []).filter((r) => r.status === 'ok');
  const stocks = rows.filter((r) => r.type !== 'etf');
  const etfs = rows.filter((r) => r.type === 'etf');
  const events = (data?.events || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  const add = (kind, text, syms = []) => out.push({ kind, text, syms });

  if (stocks.length >= 3) {
    // 1. Basket multiple now vs each reference date (forward, then trailing as cross-check).
    const medNow = median(stocks.map((r) => nowPe(r, 'ntm')));
    const evMeds = events
      .map((e) => ({ ...e, v: median(stocks.map((r) => ptPe(evPt(r, e.date), 'ntm'))) }))
      .filter((e) => e.v !== null);
    if (medNow !== null && evMeds.length) {
      const above = evMeds.filter((e) => e.v > medNow).sort((a, b) => a.v - b.v);
      const below = evMeds.filter((e) => e.v <= medNow).sort((a, b) => b.v - a.v);
      const fmtE = (e) => `${e.label} (${x1(e.v)})`;
      let s = `Median stock forward PE is ${x1(medNow)}: `;
      if (!above.length) s += `above every reference date, the closest being ${fmtE(below[0])}.`;
      else if (!below.length) s += `below every reference date, the closest being ${fmtE(above[0])}.`;
      else s += `between ${fmtE(below[0])} and ${fmtE(above[0])}.`;
      const hiE = evMeds.reduce((a, b) => (b.v > a.v ? b : a)), loE = evMeds.reduce((a, b) => (b.v < a.v ? b : a));
      if (hiE !== loE) s += ` That is ${rel(medNow / loE.v - 1)} the ${loE.label} multiple and ${rel(medNow / hiE.v - 1)} the ${hiE.label} multiple.`;
      s += ' Historical forward PEs use realised earnings, so treat them as indicative.';
      add('Trend', s);
    }

    // 2. Where stocks sit in their own 52-week multiple range.
    const pos = stocks.map((r) => ({ s: r.symbol, p: rangePosition(r, 'ntm') })).filter((x) => x.p !== null);
    if (pos.length >= 3) {
      const top = pos.filter((x) => x.p >= 0.8).sort((a, b) => b.p - a.p).map((x) => x.s);
      const bot = pos.filter((x) => x.p <= 0.2).sort((a, b) => a.p - b.p).map((x) => x.s);
      const share = top.length / pos.length;
      let s;
      if (top.length && share >= 0.5) s = `Stretched: ${top.length} of ${pos.length} stocks trade in the top fifth of their 52-week forward-PE range (${list(top)}).`;
      else if (bot.length / pos.length >= 0.5) s = `Compressed: ${bot.length} of ${pos.length} stocks trade in the bottom fifth of their 52-week forward-PE range (${list(bot)}).`;
      else if (!top.length && !bot.length) s = `No extremes: every stock sits mid-way in its 52-week forward-PE range (median position ${Math.round(median(pos.map((x) => x.p)) * 100)}% from low to high).`;
      else s = `Mixed positioning in 52-week forward-PE ranges: ${top.length} near the top${top.length ? ` (${list(top)})` : ''}, ${bot.length} near the bottom${bot.length ? ` (${list(bot)})` : ''}.`;
      add('Trend', s, [...top, ...bot]);
    }

    // 3. Earnings vs multiple since the latest reference date at least 90 days old (trailing EPS: no hindsight).
    const ref = events.filter((e) => Date.parse(e.date) <= today - 90 * DAY).pop() || events[0];
    if (ref) {
      const dec = stocks
        .map((r) => {
          const p = evPt(r, ref.date);
          if (!p || p.missing || !(p.ttm > 0) || !(r.now?.ttm > 0) || !(p.price > 0) || !Number.isFinite(r.price)) return null;
          const px = r.price / p.price - 1, eps = r.now.ttm / p.ttm - 1;
          return { s: r.symbol, px, eps, mult: (1 + px) / (1 + eps) - 1 };
        })
        .filter(Boolean);
      if (dec.length >= 3) {
        const mPx = median(dec.map((d) => d.px)), mEps = median(dec.map((d) => d.eps)), mMult = median(dec.map((d) => d.mult));
        const driver = Math.abs(Math.log1p(mEps)) >= Math.abs(Math.log1p(mMult)) ? 'mostly earnings-driven' : `mostly multiple ${mMult >= 0 ? 'expansion' : 'contraction'}`;
        add('Trend', `Since ${ref.label} (${dShort(ref.date)}) the median stock is ${pct(mPx)}: trailing EPS ${pct(mEps)}, trailing multiple ${pct(mMult)}. The move is ${driver}.`);
        const rerated = dec.filter((d) => d.mult > 0.3 && d.mult > d.eps).sort((a, b) => b.mult - a.mult).slice(0, 3);
        if (rerated.length)
          add('Outlier', `Re-rating rather than earnings: ${rerated.map((d) => `${d.s} (price ${pct(d.px)}, EPS ${pct(d.eps)})`).join('; ')}. These are the most exposed if sentiment turns.`, rerated.map((d) => d.s));
        const earned = dec.filter((d) => d.eps > 0.2 && d.mult < 0).sort((a, b) => a.mult - b.mult).slice(0, 3);
        if (earned.length)
          add('Outlier', `Earnings outran the price: ${earned.map((d) => `${d.s} (EPS ${pct(d.eps)}, multiple ${pct(d.mult)})`).join('; ')}. These now trade on a lower multiple than at ${ref.label}.`, earned.map((d) => d.s));
      }
    }

    // 4. Valuation outliers vs the basket median.
    const fwd = stocks.map((r) => ({ s: r.symbol, v: nowPe(r, 'ntm') })).filter((x) => x.v !== null).sort((a, b) => b.v - a.v);
    const medF = median(fwd.map((x) => x.v));
    if (fwd.length >= 3 && medF) {
      const dear = fwd.filter((x) => x.v >= 1.6 * medF).slice(0, 3);
      const cheap = fwd.filter((x) => x.v <= 0.6 * medF).reverse().slice(0, 3);
      if (dear.length || cheap.length) {
        const bits = [];
        if (dear.length) bits.push(`dearest ${dear.map((x) => `${x.s} ${x1(x.v)} (${(x.v / medF).toFixed(1)}× median)`).join(', ')}`);
        if (cheap.length) bits.push(`cheapest ${cheap.map((x) => `${x.s} ${x1(x.v)}`).join(', ')}`);
        add('Outlier', `Forward-PE outliers against the ${x1(medF)} median: ${bits.join('; ')}.`, [...dear, ...cheap].map((x) => x.s));
      } else add('Outlier', `No forward-PE outliers: every stock is within 0.6–1.6× the ${x1(medF)} median (range ${fwd[fwd.length - 1].s} ${x1(fwd[fwd.length - 1].v)} to ${fwd[0].s} ${x1(fwd[0].v)}).`);
    }

    // 5. Implied earnings growth (NTM vs TTM): where the forward multiple depends on delivery.
    const gr = stocks
      .filter((r) => r.now?.ttm > 0 && Number.isFinite(r.now?.ntm))
      .map((r) => ({ s: r.symbol, g: r.now.ntm / r.now.ttm - 1, t: nowPe(r, 'ttm'), f: nowPe(r, 'ntm') }));
    const fast = gr.filter((x) => x.g >= 0.35).sort((a, b) => b.g - a.g).slice(0, 3);
    const falling = gr.filter((x) => x.g < 0).sort((a, b) => a.g - b.g).slice(0, 3);
    if (fast.length)
      add('Watch', `Forward multiple relies on steep growth: ${fast.map((x) => `${x.s} (EPS ${pct(x.g)} expected, ${x.t ? x1(x.t) : 'n/m'} trailing vs ${x.f ? x1(x.f) : 'n/m'} forward)`).join('; ')}. A miss re-prices these on the trailing multiple.`, fast.map((x) => x.s));
    if (falling.length)
      add('Watch', `Consensus expects lower earnings: ${falling.map((x) => `${x.s} (${pct(x.g)})`).join(', ')}. The forward PE is dearer than the trailing PE suggests.`, falling.map((x) => x.s));
  }

  // 6. ETFs: level and position, with the dearest-to-cheapest spread.
  const ef = etfs.map((r) => ({ s: r.symbol, f: nowPe(r, 'ntm'), p: rangePosition(r, 'ntm'), cov: r.now?.covNtm })).filter((x) => x.f !== null);
  if (ef.length) {
    const where = (p) => (p === null ? '' : p >= 0.8 ? ' (top of 52W range)' : p <= 0.2 ? ' (bottom of 52W range)' : '');
    let s = `ETF forward PEs (look-through): ${ef.map((x) => `${x.s} ${x1(x.f)}${where(x.p)}`).join(', ')}.`;
    if (ef.length >= 2) {
      const srt = ef.slice().sort((a, b) => b.f - a.f);
      s += ` ${srt[0].s} trades at a ${Math.round((srt[0].f / srt[srt.length - 1].f - 1) * 100)}% premium to ${srt[srt.length - 1].s}.`;
    }
    const low = ef.filter((x) => Number.isFinite(x.cov) && x.cov < 0.5).map((x) => x.s);
    if (low.length) s += ` Low holdings coverage for ${list(low)}: lower confidence.`;
    add('Trend', s, ef.map((x) => x.s));
  }

  // 7. Today's big movers.
  const movers = rows.filter((r) => Number.isFinite(r.changePct) && Math.abs(r.changePct) >= 3).sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct)).slice(0, 4);
  if (movers.length) add('Watch', `Big moves today: ${movers.map((r) => `${r.symbol} ${pct(r.changePct / 100, 1)}`).join(', ')}.`, movers.map((r) => r.symbol));

  // 8. Data caveats that affect the reading.
  const nm = stocks.filter((r) => !(r.now?.ntm > 0) || !(r.now?.ttm > 0)).map((r) => r.symbol);
  const pending = (data?.rows || []).filter((r) => r.status !== 'ok').map((r) => r.symbol);
  const mixed = rows.filter((r) => r.basis?.mixed).map((r) => r.symbol);
  const cav = [];
  if (pending.length) cav.push(`${pending.length} still loading (${list(pending.slice(0, 6))}${pending.length > 6 ? '…' : ''})`);
  if (nm.length) cav.push(`negative or missing EPS excluded from some measures: ${list(nm)}`);
  if (mixed.length) cav.push(`mixed GAAP/adjusted EPS bases: ${list(mixed)}`);
  if (cav.length) add('Data', `Caveats: ${cav.join('; ')}.`, [...nm, ...mixed]);

  const order = { Trend: 0, Outlier: 1, Watch: 2, Data: 3 };
  return out.map((x, i) => [x, i]).sort((a, b) => order[a[0].kind] - order[b[0].kind] || a[1] - b[1]).map(([x]) => x);
}
