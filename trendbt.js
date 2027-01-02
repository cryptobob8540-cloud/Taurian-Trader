/* Taurian Trader — Trend Following backtest (v0.13.0, owner 31 Dec 2026).
 * Compares three exits on the same entry rules as trend.js (40-day closing high + above the 50 SMA + 9-day cooldown):
 *   tp100  — sell everything at +100% (limit), otherwise at the 20-day closing low   (the original strategy)
 *   trail  — no take profit: ride until the 20-day closing low
 *   half   — sell half at +100%, let the other half ride until the 20-day closing low
 * Fills: entries at the next day's open (taker fee); 20-day-low exits the moment price touches the line (stop order,
 * taker fee; v0.14.0, owner 2 Jan 2027); take profits at the limit price (maker fee). cfg.touchExits = false: old close-based exit.
 * Plain script: browser (window.TaurianTrendBT) and Node (module.exports). Pure: no fetching, no DOM.
 */
(function (root) {
  "use strict";
  const T = typeof module !== "undefined" && module.exports ? require("./trend.js") : root.GPTrend;
  const MODES = [
    { key: "tp100", name: "Fixed +100% take profit", short: "+100% TP" },
    { key: "trail", name: "20-day closing low only", short: "20-day low" },
    { key: "half", name: "Half at +100%, rest to the 20-day low", short: "Half + ride" },
  ];
  const DEFAULTS = { takerPct: 0.055, makerPct: 0.02, tpPct: 100 };

  function maxPrev(c, i, n) { let m = -Infinity; for (let k = Math.max(0, i - n); k < i; k++) if (c[k] > m) m = c[k]; return m; }
  function minPrev(c, i, n) { let m = Infinity; for (let k = Math.max(0, i - n); k < i; k++) if (c[k] < m) m = c[k]; return m; }

  // One coin, one exit mode. closedBars: closed daily candles, oldest first.
  // Returns closed trades and, if still in a trade, the open one marked to the last close.
  function simulate(closedBars, mode, o = {}) {
    const cfg = { ...T.CFG, ...o.cfg }, fee = { ...DEFAULTS, ...o };
    const tk = fee.takerPct / 100, mk = fee.makerPct / 100, tpMult = 1 + fee.tpPct / 100;
    const lev = Math.max(1, +o.leverage || 1), mmr = (o.mmrPct ?? 0.5) / 100; // Bybit-style liquidation: entry × (1 − 1/leverage + maintenance margin)
    const c = closedBars.map((b) => b.c), avg = T.sma(c, cfg.smaLen);
    const first = Math.max(cfg.breakoutLen, cfg.smaLen - 1);
    const trades = [];
    let pos = null, lastExit = -Infinity, pendEntry = false, pendExit = false;
    for (let i = 0; i < closedBars.length; i++) {
      const b = closedBars[i];
      if (pendExit && pos) close(i, b.o, "20-day closing low", tk);
      pendExit = false;
      if (pendEntry && !pos) pos = { entryIdx: i, entryT: b.t, entry: b.o, tp: b.o * tpMult, left: 1, booked: 0, tpHit: false, peak: b.h, trough: b.l, liq: b.o * (1 - 1 / lev + mmr) };
      pendEntry = false;
      if (pos) {
        pos.peak = Math.max(pos.peak, b.h); pos.trough = Math.min(pos.trough, b.l);
        // v0.13.2 (owner, 31 Dec): a dip can liquidate a leveraged position before it closes below the 20-day low.
        // Checked before the take profit on the same day (we can't see which came first, so assume the worse).
        // v0.14.0: a stop resting above the liquidation price fills first, unless the day opens below it.
        const stop = cfg.touchExits ? minPrev(c, i, cfg.exitLen) : -Infinity, tpOpen = mode !== "trail" && !pos.tpHit && b.o >= pos.tp;
        if (lev > 1 && b.l <= pos.liq && (stop <= pos.liq || b.o <= pos.liq)) { liquidate(i); }
        else if (b.l <= stop && !tpOpen) close(i, Math.min(b.o, stop), "Touched the 20-day low", tk);
      }
      // v0.13.3: the +100% limit order sits from the fill, so it can fill on the entry day too (TNSR 20 Nov 2025 opened
      // the next day at +217%: it had already passed +100% intraday on the entry day, so the fill is +100%, not +217%).
      if (pos && i >= pos.entryIdx && !pos.tpHit && mode !== "trail") {
        const px = b.o >= pos.tp ? b.o : b.h >= pos.tp ? pos.tp : null;
        if (px != null) {
          if (mode === "tp100") close(i, px, "Take profit (+100%)", b.o >= pos.tp ? tk : mk);
          else { pos.booked = 0.5 * ((px * (1 - (b.o >= pos.tp ? tk : mk))) / (pos.entry * (1 + tk)) - 1); pos.left = 0.5; pos.tpHit = true; pos.tpT = b.t; }
        }
      }
      if (i < first) continue;
      if (pos) { if (c[i] < minPrev(c, i, cfg.exitLen)) pendExit = true; }
      else if (i >= (o.minHistory || 0) && (!o.gate || o.gate(b.t)) && i - lastExit >= cfg.cooldown && c[i] > maxPrev(c, i, cfg.breakoutLen) && c[i] > avg[i]) pendEntry = true; // minHistory: like the scanner's 365-day filter, at the time
    }
    function close(i, px, why, f) {
      const legRet = (px * (1 - f)) / (pos.entry * (1 + tk)) - 1; // both fees counted
      trades.push(mk_(pos, closedBars[i].t, px, pos.tpHit ? "Half at +100%, rest: " + why : why, pos.booked + pos.left * legRet, i - pos.entryIdx));
      pos = null; lastExit = i;
    }
    function liquidate(i) { // the remaining position loses its whole margin (1/leverage of its size)
      trades.push({ ...mk_(pos, closedBars[i].t, pos.liq, pos.tpHit ? "Half at +100%, rest: LIQUIDATED" : "LIQUIDATED", pos.booked + pos.left * (-1 / lev), i - pos.entryIdx), liquidated: true });
      pos = null; lastExit = i;
    }
    function mk_(p, exitT, exit, why, ret, days) { return { entryT: p.entryT, entry: p.entry, exitT, exit, why, ret, days, tpHit: p.tpHit || why.startsWith("Take profit"), peak: p.peak, peakRet: p.peak / p.entry - 1, dip: p.trough / p.entry - 1 }; }
    let open = null;
    if (pos) {
      const last = closedBars[closedBars.length - 1], legRet = (last.c * (1 - tk)) / (pos.entry * (1 + tk)) - 1;
      open = { ...mk_(pos, last.t, last.c, "Still open (marked at the last close)", pos.booked + pos.left * legRet, closedBars.length - 1 - pos.entryIdx), open: true };
    }
    return { trades, open };
  }
  // Stats for a list of trades (each with .ret as a fraction and .exitT). Equal stake per trade: $stake each.
  function stats(trades, stake = 100) {
    const n = trades.length;
    if (!n) return { n: 0 };
    const rets = trades.map((t) => t.ret), wins = rets.filter((r) => r > 0), losses = rets.filter((r) => r <= 0);
    const sum = rets.reduce((a, b) => a + b, 0), gw = wins.reduce((a, b) => a + b, 0), gl = -losses.reduce((a, b) => a + b, 0);
    const byExit = [...trades].sort((a, b) => a.exitT - b.exitT);
    let eq = 0, peak = 0, dd = 0, streak = 0, worst = 0; const curve = [{ t: byExit[0].entryT, eq: 0 }];
    for (const t of byExit) {
      eq += t.ret * stake; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); curve.push({ t: t.exitT, eq });
      if (t.ret <= 0) { streak++; worst = Math.max(worst, streak); } else streak = 0;
    }
    const sorted = [...rets].sort((a, b) => b - a);
    return {
      n, winRate: wins.length / n, avgWin: wins.length ? gw / wins.length : 0, avgLoss: losses.length ? -gl / losses.length : 0,
      expectancy: sum / n, profitFactor: gl > 0 ? gw / gl : Infinity, profit: sum * stake, maxDD: dd, worstStreak: worst,
      best: sorted[0], median: sorted[Math.floor(n / 2)], curve,
      avgDip: trades.reduce((a, t) => a + (t.dip || 0), 0) / n, worstDip: Math.min(...trades.map((t) => t.dip ?? 0)),
      dip20: trades.filter((t) => t.dip <= -0.2).length / n, dip30: trades.filter((t) => t.dip <= -0.3).length / n, dip50: trades.filter((t) => t.dip <= -0.5).length / n,
      liquidated: trades.filter((t) => t.liquidated).length,
    };
  }
  // Same stats with the biggest k winners removed (shows whether a result rests on one or two monster trades).
  function withoutTop(trades, k) { const s = [...trades].sort((a, b) => b.ret - a.ret); return s.slice(k); }

  // Run all modes over many coins. coins: [{symbol, bars}] (closed daily candles). fromT: only trades entered on/after.
  // v0.13.4 (owner, 31 Dec): rank coins by what they traded AT THE TIME, not by today's turnover (today's big coins are
  // partly today's winners). rankAt(t) = this coin's place among all coins by average daily turnover over the 30 days
  // before t (0 = biggest). Needs bars with .v (daily turnover in USDT); returns null without it.
  function turnoverRanker(coins, days = 30) {
    const DAY = 864e5, idx = coins.map(({ bars }) => {
      if (!bars.length || bars[0].v == null) return null;
      const t0 = bars[0].t, pre = [0]; for (const b of bars) pre.push(pre[pre.length - 1] + (b.v || 0));
      return { t0, n: bars.length, pre };
    });
    if (idx.every((x) => !x)) return null;
    const avg = (k, t) => { const x = idx[k]; if (!x) return -1; const end = Math.min(x.n, Math.floor((t - x.t0) / DAY)); if (end < days) return -1; return (x.pre[end] - x.pre[end - days]) / days; };
    const cache = new Map();
    return (k, t) => { const key = t; let a = cache.get(key); if (!a) { a = coins.map((_, j) => avg(j, t)); cache.set(key, a); } const me = a[k]; if (me < 0) return Infinity; let r = 0; for (const v of a) if (v > me) r++; return r; };
  }

  // v0.13.5 (owner, 31 Dec): market filter — only take NEW entries while BTC's daily close is above its own N-day SMA
  // (on the signal day). Open trades are managed as usual. Returns a gate(t) function, or null when off / no BTC data.
  function btcGate(coins, smaLen) {
    if (!smaLen) return null;
    const btc = coins.find((c) => c.symbol === "BTCUSDT"); if (!btc) return null;
    const cl = btc.bars.map((b) => b.c), avg = T.sma(cl, smaLen), ok = new Map();
    btc.bars.forEach((b, i) => ok.set(b.t, Number.isFinite(avg[i]) ? cl[i] > avg[i] : true));
    return (t) => (ok.has(t) ? ok.get(t) : true);
  }

  function runAll(coins, o = {}) {
    const fromT = o.fromT || 0, out = {}, rankAt = turnoverRanker(coins);
    const gate = btcGate(coins, +o.btcSma || 0); if (gate) o = { ...o, gate };
    for (const m of MODES) {
      const all = [], open = [];
      coins.forEach(({ symbol, bars, rank }, k) => {
        const r = simulate(bars, m.key, o), then = (t) => (rankAt ? rankAt(k, t.entryT) : rank);
        for (const t of r.trades) if (t.entryT >= fromT) all.push({ symbol, rank, rankThen: then(t), ...t });
        if (r.open && r.open.entryT >= fromT) open.push({ symbol, rank, rankThen: then(r.open), ...r.open });
      });
      out[m.key] = { mode: m, trades: all, open, stats: stats(all, o.stake), top1: stats(withoutTop(all, 1), o.stake), top3: stats(withoutTop(all, 3), o.stake) };
    }
    return out;
  }

  // v0.13.1 (owner, 31 Dec): replay the trades as ONE account, like real trading.
  // trades: [{symbol, rank, entryT, exitT, ret}] (rank 0 = biggest coin). Rules:
  //   - at most o.maxOpen trades at once; when more signals arrive the same day, the biggest coins go first
  //   - size = balance × riskPct / stopPct (a stopPct drop on the position loses riskPct of the balance), taken from the
  //     balance when the trade opens; capped so all open positions together stay within maxExposure × balance
  //   - exits on a day are settled before that day's entries (both fill at the open)
  // Drawdown is on the balance after each closed trade (open trades aren't marked to market).
  function account(trades, o = {}) {
    const start = o.start || 10000, risk = (o.riskPct ?? 1) / 100, stop = (o.stopPct ?? 20) / 100;
    const maxOpen = o.maxOpen || 5, maxExp = o.maxExposure ?? 1, top = o.topN || Infinity;
    const R = (t) => (o.rankBy === "today" || t.rankThen == null ? t.rank ?? 0 : t.rankThen); // v0.13.4: rank at the time by default
    const ev = [];
    for (const t of trades) if (R(t) < top) { ev.push({ t: t.exitT, k: 0, tr: t }); ev.push({ t: t.entryT, k: 1, tr: t }); }
    ev.sort((a, b) => a.t - b.t || a.k - b.k || R(a.tr) - R(b.tr));
    let bal = start, peak = start, dd = 0, streak = 0, worst = 0, taken = 0, skipped = 0, wins = 0, maxConc = 0;
    const open = new Map(), curve = [{ t: ev.length ? ev[0].t : 0, bal }];
    for (const e of ev) {
      if (e.k === 0) {
        const p = open.get(e.tr); if (!p) continue; open.delete(e.tr);
        bal += p.size * e.tr.ret; curve.push({ t: e.t, bal });
        peak = Math.max(peak, bal); dd = Math.max(dd, (peak - bal) / peak);
        if (e.tr.ret > 0) { wins++; streak = 0; } else { streak++; worst = Math.max(worst, streak); }
      } else {
        if (open.size >= maxOpen || bal <= 0) { skipped++; continue; }
        const used = [...open.values()].reduce((a, p) => a + p.size, 0);
        const size = Math.min(bal * risk / stop, Math.max(0, bal * maxExp - used));
        if (size <= 0) { skipped++; continue; }
        open.set(e.tr, { size }); taken++; maxConc = Math.max(maxConc, open.size);
      }
    }
    const t0 = curve[0].t, t1 = curve[curve.length - 1].t, yrs = (t1 - t0) / (365.25 * 864e5);
    const closed = taken - open.size;
    return { start, end: bal, ret: bal / start - 1, cagr: yrs > 0.25 && bal > 0 ? Math.pow(bal / start, 1 / yrs) - 1 : NaN, maxDD: dd, worstStreak: worst,
      taken, closed, skipped, stillOpen: open.size, winRate: closed ? wins / closed : NaN, maxConc, curve, years: yrs };
  }
  // The same account at several risk levels; best = highest return whose drawdown stays within ddLimit.
  function riskGrid(trades, o = {}, levels = [0.25, 0.5, 0.75, 1, 1.5, 2, 3]) {
    const rows = levels.map((r) => ({ riskPct: r, ...account(trades, { ...o, riskPct: r }) }));
    const ok = rows.filter((r) => r.maxDD <= (o.ddLimit ?? 0.25));
    const best = ok.length ? ok.reduce((b, r) => (r.end > b.end ? r : b)) : null;
    return { rows, best };
  }

  const API = { MODES, DEFAULTS, simulate, stats, withoutTop, runAll, account, riskGrid, turnoverRanker, btcGate };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.TaurianTrendBT = API;
})(typeof window !== "undefined" ? window : globalThis);
