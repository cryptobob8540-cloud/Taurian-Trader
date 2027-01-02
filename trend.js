/* Taurian Trader — Trend Following strategy engine (v0.7, owner 13 Dec 2026).
 * A rebuild of "The Inspired Traders Trend Following Strategy" (RhysSharman, TradingView),
 * fitted to its published BINANCE:BTCUSDT 1D trade list: 21/21 entries and 20/21 exits match.
 * Plain script: works in the browser (window.GPTrend) and in Node (module.exports).
 *
 * Rules (daily candles, long only):
 *   ENTRY  close > highest close of the previous 39 days (i.e. a 40-day closing high)
 *          AND close > 50-day simple moving average
 *          AND at least 9 days since the last exit filled
 *   EXIT   price touches the 20-day low line (lowest close of the previous 19 days): a stop order resting there
 *          OR price touches the +100% take profit: a limit order resting there
 *   Entries are judged on the daily close and filled at the next day's open.
 *   Exits happen the moment price hits the level (owner, 2 Jan 2027: "when price hits the TP or the Stoploss it need to
 *   close the trade. ATM it waits for price to close beyond both"). CFG.touchExits = false gives the original's
 *   close-then-next-open exit, which is what the BTC calibration test checks.
 *   The 20% line is a reference only.
 */
(function (root) {
  "use strict";

  const CFG = {
    breakoutLen: 39, // previous closes the close must beat
    smaLen: 50,
    exitLen: 19,     // previous closes the close must fall below
    cooldown: 9,     // days after an exit fills before a new entry signal counts
    tpPct: 100,      // null/0 = no take profit (v0.7.2 option): ride until the 20-day closing low
    minHistory: 365, // scanner filter: days of daily history a coin needs (v0.7.2)
    touchExits: true, // v0.14.0: close on touch (see above)
    refStopPct: 20,  // drawn only, never placed (matches the original)
    watchPct: 5,     // "near a breakout": last close within this % of the breakout level
  };
  const DAY = 86400000;

  function sma(values, n) {
    const out = new Array(values.length).fill(NaN); let s = 0;
    for (let i = 0; i < values.length; i++) { s += values[i]; if (i >= n) s -= values[i - n]; if (i >= n - 1) out[i] = s / n; }
    return out;
  }
  function maxPrev(c, i, n) { let m = -Infinity; for (let k = Math.max(0, i - n); k < i; k++) if (c[k] > m) m = c[k]; return m; }
  function minPrev(c, i, n) { let m = Infinity; for (let k = Math.max(0, i - n); k < i; k++) if (c[k] < m) m = c[k]; return m; }

  // Did this daily candle hit the stop line or the take profit, and at what price? A gap past a level fills at the open.
  // When one candle hits both we can't see which came first, so the stop is assumed (the worse case).
  function touchExit(b, stop, tp) {
    if (b.o >= tp) return { tp: true, px: b.o };
    if (b.l <= stop) return { tp: false, px: Math.min(b.o, stop) };
    if (b.h >= tp) return { tp: true, px: tp };
    return null;
  }

  // Replays the strategy over closed daily candles (oldest first).
  // Returns every trade plus the state after the latest close, including orders waiting for the next open.
  function replay(closedBars, cfg = CFG) {
    const c = closedBars.map((b) => b.c), avg = sma(c, cfg.smaLen);
    const first = Math.max(cfg.breakoutLen, cfg.smaLen - 1);
    const trades = [];
    let pos = null, lastExit = -Infinity, pendEntry = false, pendExit = false;
    for (let i = 0; i < closedBars.length; i++) {
      const b = closedBars[i];
      if (pendExit && pos) { closeTrade(i, b.o, "Exit (20-day closing low)"); }
      pendExit = false;
      if (pendEntry && !pos) { pos = { entryIdx: i, entryT: b.t, entry: b.o, tp: cfg.tpPct ? b.o * (1 + cfg.tpPct / 100) : Infinity }; }
      pendEntry = false;
      if (pos && cfg.touchExits) {
        const x = touchExit(b, minPrev(c, i, cfg.exitLen), pos.tp);
        if (x) closeTrade(i, x.px, x.tp ? "Take profit (+100%)" : "Exit (touched the 20-day low)");
      } else if (pos && i > pos.entryIdx) {
        if (b.o >= pos.tp) closeTrade(i, b.o, "Take profit (+100%)");
        else if (b.h >= pos.tp) closeTrade(i, pos.tp, "Take profit (+100%)");
      }
      if (i < first) continue;
      if (pos) { if (c[i] < minPrev(c, i, cfg.exitLen)) pendExit = true; }
      else if (i - lastExit >= cfg.cooldown && c[i] > maxPrev(c, i, cfg.breakoutLen) && c[i] > avg[i]) pendEntry = true;
    }
    function closeTrade(i, px, why) {
      trades.push({ entryT: pos.entryT, entry: pos.entry, tp: pos.tp, exitT: closedBars[i].t, exit: px, why, ret: px / pos.entry - 1, days: i - pos.entryIdx });
      pos = null; lastExit = i;
    }
    const n = closedBars.length, li = n - 1;
    return {
      trades, pos, pendEntry, pendExit, lastIdx: li,
      daysSinceExit: Number.isFinite(lastExit) ? li - lastExit : Infinity,
      ready: n > first,
      sma: avg[li],
      // Levels for the NEXT close (today's close is part of the window).
      breakoutLevel: maxPrev(c, n, cfg.breakoutLen),
      exitLevel: minPrev(c, n, cfg.exitLen),
    };
  }

  // Scanner view for one symbol. bars: parsed daily candles (closed + the forming one).
  function evaluate(symbol, bars, cfg = CFG) {
    const closed = bars.filter((b) => b.closed), live = bars.find((b) => !b.closed) || null;
    const res = { symbol, strategy: "trend", entry: "Daily", direction: "Long", checks: [], status: "None", alert: false, historyDays: closed.length, tpOn: !!cfg.tpPct };
    if (closed.length < Math.max(cfg.breakoutLen, cfg.smaLen) + 1) { res.reason = `Needs ${Math.max(cfg.breakoutLen, cfg.smaLen) + 1}+ daily candles (has ${closed.length})`; return res; }
    const r = replay(closed, cfg), last = closed[closed.length - 1];
    const price = live ? live.c : last.c;
    Object.assign(res, {
      close: last.c, closeT: last.t, price, sma: r.sma, breakoutLevel: r.breakoutLevel, exitLevel: r.exitLevel,
      nextClose: (live ? live.t : last.t + DAY) + DAY, liveT: live ? live.t : null,
      recentTrades: r.trades.slice(-5).reverse(),
      history: { trades: r.trades.length, wins: r.trades.filter((t) => t.ret > 0).length, fromT: closed[0].t },
    });
    const prevClose = closed[closed.length - 2].c, cPrev = closed.map((b) => b.c);
    const brkLvlToday = maxPrev(cPrev, closed.length - 1, cfg.breakoutLen), exitLvlToday = minPrev(cPrev, closed.length - 1, cfg.exitLen);
    const pct = (a, b) => `${((a / b - 1) * 100).toFixed(1)}%`;

    // v0.9.5: the signal is judged on the last CLOSED candle and fills at the following open. Once the new daily
    // candle has started (11am Melbourne), that open has already happened: it's the forming candle's open,
    // which is where TradingView draws its Enter Long / Exit label.
    const sigDay = dateStr(last.t), when = live ? `today's open (${dateStr(live.t)}, 11am Melbourne) at ${fmt(live.o)}` : "the next daily open";
    res.fillOpen = live ? live.o : null;
    if (r.pendEntry) {
      res.status = "Entry"; res.alert = true;
      res.statusDetail = `The ${sigDay} daily close made a new 40-day closing high above the 50-day SMA. Original rule: buy at ${when}.`;
      const ep = live ? live.o : last.c;
      res.plan = { entry: ep, tp: cfg.tpPct ? ep * (1 + cfg.tpPct / 100) : null, refStop: ep * (1 - cfg.refStopPct / 100), note: live ? "Levels from today's open (the fill price)." : "Levels from today's close; the real fill is the next open." };
      const hit = cfg.touchExits && live ? touchExit(live, r.exitLevel, res.plan.tp ?? Infinity) : null;
      if (hit) res.preview = `Today's candle already hit the ${hit.tp ? "+100% take profit" : "20-day low exit"} at ${fmt(hit.px)}: this trade would already be closed.`;
    } else if (r.pos && cfg.touchExits && live && touchExit(live, r.exitLevel, r.pos.tp)) {
      const x = touchExit(live, r.exitLevel, r.pos.tp);
      res.status = "Exit"; res.alert = true;
      res.statusDetail = `Price hit the ${x.tp ? "+100% take profit" : "20-day low exit"} today: the trade is closed at ${fmt(x.px)}.`;
    } else if (!r.pos && cfg.touchExits && r.daysSinceExit === 0) {
      const x = r.trades[r.trades.length - 1];
      res.status = "Exit"; res.alert = true;
      res.statusDetail = `Price hit the ${x.why.startsWith("Take profit") ? "+100% take profit" : "20-day low exit"} on the ${sigDay} candle: the trade closed at ${fmt(x.exit)} (${((x.ret) * 100).toFixed(1)}%).`;
    } else if (r.pos && r.pendExit) {
      res.status = "Exit"; res.alert = true;
      res.statusDetail = `The ${sigDay} daily close fell to a new 20-day closing low. Original rule: sell at ${when}.`;
    } else if (r.pos) {
      res.status = "In trade";
      res.statusDetail = `Long since ${dateStr(r.pos.entryT)} at ${fmt(r.pos.entry)}.`;
    } else if (r.daysSinceExit < cfg.cooldown) {
      res.status = "Cooling off";
      res.statusDetail = `Last trade closed ${r.daysSinceExit} day(s) ago; new entries count after ${cfg.cooldown}.`;
    } else if (last.c > r.sma && r.breakoutLevel / last.c - 1 <= cfg.watchPct / 100) {
      res.status = "Watch";
      res.statusDetail = `Close is ${pct(r.breakoutLevel, last.c)} below the breakout level, above the 50-day SMA.`;
    }
    if (r.pos) {
      res.trade = {
        entryT: r.pos.entryT, entry: r.pos.entry, tp: r.pos.tp, refStop: r.pos.entry * (1 - cfg.refStopPct / 100),
        days: r.lastIdx - r.pos.entryIdx + 1, gain: price / r.pos.entry - 1,
      };
    }
    // v0.10.1 (owner, 19 Dec: "alert us about the days entry earlier… atm I would have to do the scan after the open
    // at 11am"): if the forming daily candle closed right now at its live price, would it be a new entry? Same three
    // rules, measured with the live price as today's close. Unconfirmed until the 11am close; never res.alert.
    if (live && !r.pos && res.status !== "Entry" && res.status !== "Exit" && r.daysSinceExit + 1 >= cfg.cooldown) {
      const cl = [...cPrev, live.c], i = cl.length - 1;
      const lvl = maxPrev(cl, i, cfg.breakoutLen), smaLive = cl.slice(-cfg.smaLen).reduce((x, y) => x + y, 0) / cfg.smaLen;
      if (live.c > lvl && live.c > smaLive) {
        res.status = "Entry likely";
        res.liveLevel = lvl; res.liveSma = smaLive;
        res.statusDetail = `Live price ${fmt(live.c)} is above the 40-day closing high ${fmt(lvl)} and the 50-day SMA ${fmt(smaLive)}. If today's daily candle closes above ${fmt(Math.max(lvl, smaLive))} at 11am Melbourne, it's a new entry, bought at that open. Unconfirmed until the close.`;
      }
    }
    // Forming-candle previews: never a confirmed signal.
    if (live && res.status === "Watch" && live.c > r.breakoutLevel)
      res.preview = `Live price ${fmt(live.c)} is above the breakout level ${fmt(r.breakoutLevel)}. Unconfirmed: it only counts if the daily candle closes above it.`;
    if (live && !cfg.touchExits && res.status === "In trade" && live.c < r.exitLevel)
      res.preview = `Live price ${fmt(live.c)} is below the exit level ${fmt(r.exitLevel)}. Unconfirmed: it only counts if the daily candle closes below it.`;
    if (live && res.trade && res.status === "In trade" && live.h >= res.trade.tp)
      res.preview = `Live high reached the +100% take-profit ${fmt(res.trade.tp)}: the limit order would have filled.`;

    // Checks on the latest close, in the same shape as the Cradle checks.
    const D = "Daily";
    if (r.pos && !r.pendEntry) {
      res.checks.push({ tf: D, name: "Still above the 20-day closing low", pass: !r.pendExit, detail: `close ${fmt(last.c)} vs lowest of previous ${cfg.exitLen} closes ${fmt(exitLvlToday)}` });
      if (cfg.tpPct) res.checks.push({ tf: D, name: "Take profit not yet hit", pass: true, detail: `TP ${fmt(r.pos.tp)} (+${cfg.tpPct}%)` });
    } else {
      res.checks.push({ tf: D, name: "40-day closing high", pass: last.c > brkLvlToday, detail: `close ${fmt(last.c)} vs highest of previous ${cfg.breakoutLen} closes ${fmt(brkLvlToday)}` });
      res.checks.push({ tf: D, name: "Above the 50-day SMA", pass: last.c > r.sma, detail: `SMA ${fmt(r.sma)}` });
      res.checks.push({ tf: D, name: `${cfg.cooldown}+ days since the last exit`, pass: r.daysSinceExit >= cfg.cooldown, detail: Number.isFinite(r.daysSinceExit) ? `${r.daysSinceExit} day(s)` : "no earlier trade in the data" });
    }
    res.checks.push({ tf: D, name: "Previous close (for reference)", pass: true, detail: fmt(prevClose) });
    return res;
  }

  // Everything the levels chart needs (v0.7.3): per-bar SMA and exit level, past trades with bar indexes,
  // and the open position. bars = closed candles followed by the forming one, oldest first.
  function chartData(bars, cfg = CFG) {
    const closed = bars.filter((b) => b.closed);
    const r = replay(closed, cfg), c = bars.map((b) => b.c), sma50 = sma(c.slice(0, closed.length), cfg.smaLen);
    const idx = new Map(bars.map((b, i) => [b.t, i]));
    const exitLvl = bars.map((_, i) => (i >= cfg.exitLen ? minPrev(c, Math.min(i, closed.length), cfg.exitLen) : NaN));
    return {
      bars, sma: [...sma50, ...new Array(bars.length - closed.length).fill(sma50[sma50.length - 1])], exitLvl,
      trades: r.trades.map((t) => ({ ...t, entryIdx: idx.get(t.entryT), exitIdx: idx.get(t.exitT) })),
      pos: r.pos ? { ...r.pos } : null, pendEntry: r.pendEntry, pendExit: r.pendExit,
      tpPct: cfg.tpPct, refStopPct: cfg.refStopPct, nextExitLevel: r.exitLevel, breakoutLevel: r.breakoutLevel,
    };
  }

  const STATUS_ORDER = { Entry: 0, "Entry likely": 1, Exit: 2, "In trade": 3, Watch: 4, "Cooling off": 5, None: 6 };
  function sortResults(a, b) {
    return (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) || ((b.turnover || 0) - (a.turnover || 0));
  }

  function dateStr(t) { return new Date(t).toISOString().slice(0, 10); }
  function fmt(x) { if (!Number.isFinite(x)) return String(x); const a = Math.abs(x); return a >= 100 ? x.toFixed(2) : a >= 1 ? x.toFixed(4) : x.toPrecision(5); }

  const API = { CFG, sma, touchExit, replay, evaluate, chartData, sortResults, STATUS_ORDER, dateStr, fmt };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.GPTrend = API;
})(typeof window !== "undefined" ? window : globalThis);
