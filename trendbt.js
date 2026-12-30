/* Taurian Trader — Trend Following backtest (v0.13.0, owner 31 Dec 2026).
 * Compares three exits on the same entry rules as trend.js (40-day closing high + above the 50 SMA + 9-day cooldown):
 *   tp100  — sell everything at +100% (limit), otherwise at the 20-day closing low   (the original strategy)
 *   trail  — no take profit: ride until the 20-day closing low
 *   half   — sell half at +100%, let the other half ride until the 20-day closing low
 * Fills: entries and 20-day-low exits at the next day's open (taker fee), take profits at the limit price (maker fee).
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
    const c = closedBars.map((b) => b.c), avg = T.sma(c, cfg.smaLen);
    const first = Math.max(cfg.breakoutLen, cfg.smaLen - 1);
    const trades = [];
    let pos = null, lastExit = -Infinity, pendEntry = false, pendExit = false;
    for (let i = 0; i < closedBars.length; i++) {
      const b = closedBars[i];
      if (pendExit && pos) close(i, b.o, "20-day closing low", tk);
      pendExit = false;
      if (pendEntry && !pos) pos = { entryIdx: i, entryT: b.t, entry: b.o, tp: b.o * tpMult, left: 1, booked: 0, tpHit: false, peak: b.h };
      pendEntry = false;
      if (pos) pos.peak = Math.max(pos.peak, b.h);
      if (pos && i > pos.entryIdx && !pos.tpHit && mode !== "trail") {
        const px = b.o >= pos.tp ? b.o : b.h >= pos.tp ? pos.tp : null;
        if (px != null) {
          if (mode === "tp100") close(i, px, "Take profit (+100%)", b.o >= pos.tp ? tk : mk);
          else { pos.booked = 0.5 * ((px * (1 - (b.o >= pos.tp ? tk : mk))) / (pos.entry * (1 + tk)) - 1); pos.left = 0.5; pos.tpHit = true; pos.tpT = b.t; }
        }
      }
      if (i < first) continue;
      if (pos) { if (c[i] < minPrev(c, i, cfg.exitLen)) pendExit = true; }
      else if (i >= (o.minHistory || 0) && i - lastExit >= cfg.cooldown && c[i] > maxPrev(c, i, cfg.breakoutLen) && c[i] > avg[i]) pendEntry = true; // minHistory: like the scanner's 365-day filter, at the time
    }
    function close(i, px, why, f) {
      const legRet = (px * (1 - f)) / (pos.entry * (1 + tk)) - 1; // both fees counted
      trades.push(mk_(pos, closedBars[i].t, px, pos.tpHit ? "Half at +100%, rest: " + why : why, pos.booked + pos.left * legRet, i - pos.entryIdx));
      pos = null; lastExit = i;
    }
    function mk_(p, exitT, exit, why, ret, days) { return { entryT: p.entryT, entry: p.entry, exitT, exit, why, ret, days, tpHit: p.tpHit || why.startsWith("Take profit"), peak: p.peak, peakRet: p.peak / p.entry - 1 }; }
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
    };
  }
  // Same stats with the biggest k winners removed (shows whether a result rests on one or two monster trades).
  function withoutTop(trades, k) { const s = [...trades].sort((a, b) => b.ret - a.ret); return s.slice(k); }

  // Run all modes over many coins. coins: [{symbol, bars}] (closed daily candles). fromT: only trades entered on/after.
  function runAll(coins, o = {}) {
    const fromT = o.fromT || 0, out = {};
    for (const m of MODES) {
      const all = [], open = [];
      for (const { symbol, bars } of coins) {
        const r = simulate(bars, m.key, o);
        for (const t of r.trades) if (t.entryT >= fromT) all.push({ symbol, ...t });
        if (r.open && r.open.entryT >= fromT) open.push({ symbol, ...r.open });
      }
      out[m.key] = { mode: m, trades: all, open, stats: stats(all, o.stake), top1: stats(withoutTop(all, 1), o.stake), top3: stats(withoutTop(all, 3), o.stake) };
    }
    return out;
  }

  const API = { MODES, DEFAULTS, simulate, stats, withoutTop, runAll };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.TaurianTrendBT = API;
})(typeof window !== "undefined" ? window : globalThis);
