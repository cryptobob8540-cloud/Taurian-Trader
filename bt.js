/* Taurian Trader — backtest engine (v0.6, 12 Dec 2026).
 * Replays the scanner over past candles and trades the owner's entry rules (project note GP_Entry_Calibration):
 *   Rule A  entry candle small on CSμ (range below the median of the last 10 ranges, itself included)
 *   Rule A2 close in the trade-side 30% of the range
 *   Rule B  TP1 (whole-trade breakeven after fees) within the 0.7 fib of the pullback
 *   Rule D  pending order: move to a new eligible candle (stop stays), cancel after 2 closes against,
 *           cancel if the stop level is hit before entry
 * then manages the trade with each exit plan, and finally applies the owner's risk rules across all coins.
 * Works in the browser (window.TaurianBT) and in Node (tests). Uses engine.js for every scanner check, so the
 * backtest trades exactly what the scanner would have shown as an alert at that candle's close.
 * Shorts are handled by mirroring prices (as in engine.js): every rule is written once, for longs.
 */
(function (root) {
  "use strict";
  const G = root.GPEngine || (typeof require !== "undefined" ? require("./engine.js") : null);

  const DEFAULTS = {
    // which scanner alerts can be traded
    grades: "A-grade",        // "A-grade" | "Both" (A-grade + Be aware)
    dirMode: "Both",          // "Both" | "Long only" | "Short only"
    // entry candle and order (Rules A, A2, B, D)
    csLen: 10, closeFrac: 0.35, closeFracWon: 0.43, maxZone: 4, fibMax: 0.70, againstN: 2,
    // Rule A2 (owner, 13 Dec, ZKC 12H / ID Daily): a candle that closed the trade's way (red for a short) passes
    // if it closes in the trade-side 43%; one that closed the other way (green for a short) passes if it closes in
    // the trade-side 35%. Tuned on 13 labelled ZKC 12H candles (13 Dec): pass 40% / fail 47%; pass 33% / fail 50%.
    spikeMult: 5, spikeLook: 30, // skip if a candle in the last 30 is ≥ 5× the normal size, any shape (owner, LUNA2 2H, 12 Dec)
    makerPct: 0.018, takerPct: 0.05, slipPct: 0.20,
    // management
    exitPlan: "trail", trailMethod: "swing", // see PLANS / METHODS
    twoCandle: false, twoN: 2,
    // risk rules (owner, 12 Dec)
    balance: 3428, riskPct: 1.3,
    dailyLimitPct: 2, dayOff: true,          // daily loss limit; stop trading for the rest of the day (+ the next day off)
    splitRisk: true, maxTrades: 2, minShare: 0.25, // total risk at once = one trade's risk, split between trades
    streakN: 3, reduceTo: 0.5, winsBack: 2, beResets: true, // losing streak → reduced risk until N wins
    tz: "Australia/Melbourne",
  };
  // Exit plans (owner, 12 Dec). Every plan except 100% at TP1 trails the rest with the chosen method.
  const PLANS = {
    trail: "50% at TP1 + trail",
    beTrail: "50% at TP1 + stop to entry + trail",
    s2R: "50% at TP1 + 25% at 2R + trail",
    s3R: "50% at TP1 + 25% at 3R + trail",
    noTP: "No TP: stop to entry at 1R + trail",
    tp1: "100% at TP1",
  };
  const PLAN_CFG = {
    trail: { tp1: 0.5 }, beTrail: { tp1: 0.5, be: true }, s2R: { tp1: 0.5, extraR: 2, extraShare: 0.25 },
    s3R: { tp1: 0.5, extraR: 3, extraShare: 0.25 }, noTP: { tp1: 0, be: true }, tp1: { tp1: 1 },
  };
  // Trailing methods: "swing" = 2-candle pivot once price closes past it (v1, owner found it better on BTC/ADA);
  // "confirmed" = his written rule (LH + bear candle + a candle moving on, ADA 2H).
  const METHODS = { swing: "Swing pivot (v1)", confirmed: "Confirmed lower high / higher low" };
  const variantKey = (plan, method, two) => `${plan}|${plan === "tp1" ? "swing" : method}|${two ? 1 : 0}`;
  const WARM = 300;           // candles of history handed to the scanner at each check
  const WIN_R = 0.25, LOSS_R = -0.5; // outcome: win above +0.25R, loss below −0.5R, otherwise breakeven

  // ---------- helpers ----------
  function rollingMedian(vals, n) {
    const out = new Array(vals.length).fill(NaN);
    for (let i = n - 1; i < vals.length; i++) out[i] = G.median(vals.slice(i - n + 1, i + 1));
    return out;
  }
  // last index with t + ms <= T (closed by time T), or -1
  function lastClosedBy(bars, ms, T) {
    let lo = 0, hi = bars.length - 1, ans = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (bars[m].t + ms <= T) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans;
  }
  // Fees are a share of |price|, so they work unchanged on mirrored (negative) prices. sgn = 1 long, -1 mirrored.
  function pnlUnit(E, X, fee, mk, sgn) { return X * (1 - sgn * fee) - E * (1 + sgn * mk); } // per unit, entry fee included
  function lossUnit(E, S, mk, tk, sgn) { return -pnlUnit(E, S, tk, mk, sgn); }                // 1R per unit (positive)
  // TP1 = whole-trade breakeven: 50% out at TP1 (maker) + 50% stopped (taker) nets zero. Matches the owner's calculator.
  function tp1Price(E, S, mk, tk, sgn) { const L = pnlUnit(E, S, tk, mk, sgn); return (E * (1 + sgn * mk) - L) / (1 - sgn * mk); }

  // ---------- Phase 1: one coin, every timeframe → orders and their trades ----------
  // native: parsed Bybit bars by interval ({ "240": [...] }), now: data time, presets: which entry TFs,
  // fromT/toT: only entry candles closing in this window are traded.
  function coinSignals(symbol, tick, native, now, presets, o, fromT, toT) {
    const out = [];
    for (const p of presets) {
      const tfMs = G.TF[p.entry].ms;
      const E = G.barsFor(p.entry, native, now).filter((b) => b.closed);
      const B = G.barsFor(p.backup, native, now).filter((b) => b.closed);
      const C = G.barsFor(p.context, native, now).filter((b) => b.closed);
      if (E.length < 60) continue;
      const msB = G.TF[p.backup].ms, msC = G.TF[p.context].ms;
      const scanAt = (i) => { // the scanner's view at the close of entry candle i
        const T = E[i].t + tfMs, jb = lastClosedBy(B, msB, T), jc = lastClosedBy(C, msC, T);
        return G.evaluateBars(symbol, p, { entry: E.slice(Math.max(0, i - WARM + 1), i + 1), backup: jb < 0 ? [] : B.slice(Math.max(0, jb - WARM + 1), jb + 1), context: jc < 0 ? [] : C.slice(Math.max(0, jc - WARM + 1), jc + 1) });
      };
      for (const long of [true, false]) {
        if (o.dirMode === "Long only" && !long) continue;
        if (o.dirMode === "Short only" && long) continue;
        tfSignals(out, symbol, tick, p, E, long ? E : G.mirror(E), long, tfMs, scanAt, o, fromT, toT);
      }
    }
    return out;
  }

  function tfSignals(out, symbol, tick, p, E, X, long, tfMs, scanAt, o, fromT, toT) {
    const sgn = long ? 1 : -1, real = (x) => (long ? x : -x);
    const mk = o.makerPct / 100, tk = o.takerPct / 100, slip = o.slipPct / 100;
    const n = X.length, cl = X.map((b) => b.c), e10 = G.ema(cl, 10), e20 = G.ema(cl, 20);
    const rng = X.map((b) => b.h - b.l), med = rollingMedian(rng, o.csLen), typ = rollingMedian(rng, 20);
    // leg + pullback tracking (as in the Pine script): leg = running extreme of the move, pb = deepest point since
    let leg = null, legI = -1, pb = null, zone = 0, used = false, prevUp = false;
    const legAt = new Array(n);
    for (let i = 0; i < n; i++) {
      const b = X[i], up = e10[i] > e20[i];
      if (leg === null || b.h > leg || (up && !prevUp)) { leg = b.h; legI = i; pb = null; zone = 0; used = false; }
      else {
        pb = pb === null ? b.l : Math.min(pb, b.l);
        if (b.l <= e10[i]) zone++;
        if (b.l < e20[i] - typ[i]) used = true; // a candle blew through the 20 EMA: this leg is broken
      }
      prevUp = up;
      legAt[i] = { leg, legI, pb, zone, used };
    }
    // Rules A, A2, B on candle i (cheap). Returns the order levels or null.
    // Funnel (o.funnel, optional): why candles that touch the zone in a trend didn't become orders.
    const F = o.funnel, no = (why) => { if (F && why) F[why] = (F[why] || 0) + 1; return null; };
    const candidate = (i, stopFixed, count) => {
      const b = X[i], L = legAt[i], f = count ? no : () => null;
      if (!(e10[i] > e20[i]) || L.pb === null || i - L.legI < 2) return null;
      if (!(b.l <= e10[i] && b.c >= e20[i])) return null;                  // touches the zone, not closed through the 20
      if (count && F) F["Touched the zone in a trend"] = (F["Touched the zone in a trend"] || 0) + 1;
      if (L.used) return f("Leg already broken (blew through the 20 EMA)");
      if (L.zone > o.maxZone) return f(`More than ${o.maxZone} candles in the zone`);
      if (o.spikeMult > 0) { let big = 0; for (let q = Math.max(0, i - o.spikeLook + 1); q <= i; q++) big = Math.max(big, rng[q]); if (big >= o.spikeMult * typ[i]) return f(`Abnormal candle (≥ ${o.spikeMult}× normal) in the last ${o.spikeLook}`); }
      if (!(rng[i] < med[i])) return f("Rule A: candle not small (CSμ)");
      const tradeWay = b.c > b.o, lim2 = tradeWay ? Math.max(o.closeFrac, o.closeFracWon) : o.closeFrac;
      if (b.h - b.c > lim2 * rng[i]) return f(tradeWay ? `Rule A2: closed the trade's way but not in the trade-side ${Math.round(o.closeFracWon * 100)}%` : `Rule A2: closed against the trade and not in the trade-side ${Math.round(o.closeFrac * 100)}%`);
      const stop = stopFixed ?? L.pb - tick, trig = b.h + tick, lim = trig + slip * Math.abs(trig);
      if (!(stop < trig)) return f("Stop not beyond the entry");
      const tp = tp1Price(lim, stop, mk, tk, sgn);
      const fib = (tp - L.pb) / (L.leg - L.pb);
      if (!(fib <= o.fibMax)) return f(`Rule B: TP1 beyond the ${o.fibMax} fib`);   // TP1 reachable
      return { stop, trig, lim, tp, fib, legI: L.legI };
    };
    let i = 1;
    while (i < n) {
      const closeT = X[i].t + tfMs;
      if (closeT < fromT || closeT > toT) { i++; continue; }
      const c = candidate(i, undefined, true);
      if (!c) { i++; continue; }
      const r = scanAt(i);                                                  // full scanner check at this close
      const dirOk = r.direction === (long ? "Long" : "Short");
      const gradeOk = o.grades === "Both" ? (r.grade === "A-grade" || r.grade === "Be aware") : r.grade === "A-grade";
      if (!(dirOk && r.alert && r.stage === "In the zone" && gradeOk)) {
        no(!r.trending ? "Scanner: trend checks failed" : r.grade === "Reject" ? "Scanner: price action rejected" : !gradeOk ? "Scanner: Be aware, not A-grade" : "Scanner: not in the alert window");
        i++; continue;
      }
      no("Order placed");
      // order placed at the close of candle i
      const sig = { id: `${symbol}|${p.entry}|${long ? "L" : "S"}|${X[i].t}`, symbol, tf: p.entry, dir: long ? "Long" : "Short",
        placedT: closeT, grade: r.grade, score: +G.qualityScore(r).toFixed(2), fib: +c.fib.toFixed(3),
        stop: real(c.stop), trigger: real(c.trig), limit: real(c.lim), tp1Planned: real(c.tp), moves: 0, variants: {} };
      let ord = { ...c }, against = 0, triggered = false, fillI = -1, fillP = NaN, j = i + 1;
      for (; j < n; j++) {
        const b = X[j];
        if (!triggered && b.h >= ord.trig) { const op = Math.max(b.o, ord.trig); if (op <= ord.lim) { fillP = op; fillI = j; break; } triggered = true; if (b.l <= ord.lim) { fillP = ord.lim; fillI = j; break; } }
        else if (triggered && b.l <= ord.lim) { fillP = Math.min(b.o, ord.lim); fillI = j; break; }
        if (b.l <= ord.stop) { sig.cancel = "Stop level hit before entry"; break; }
        if (!(e10[j] > e20[j])) { sig.cancel = "EMAs crossed before entry"; break; }
        const nc = legAt[j].legI === ord.legI ? candidate(j, ord.stop) : null;
        if (nc) { ord = { ...nc, stop: ord.stop }; against = 0; sig.moves++; sig.trigger = real(nc.trig); sig.limit = real(nc.lim); continue; }
        if (b.c < b.o) { if (++against >= o.againstN) { sig.cancel = `${o.againstN} candles closed against`; break; } }
        else against = 0;
      }
      if (fillI < 0 && !sig.cancel) sig.cancel = "Not filled before the data ended";
      let lastI = j;
      if (fillI >= 0) {
        sig.fill = { t: X[fillI].t, price: real(fillP) };
        sig.tp1 = real(tp1Price(fillP, ord.stop, mk, tk, sgn));             // TP1 from the actual fill
        sig.stop = real(ord.stop);
        for (const plan of Object.keys(PLANS)) for (const method of plan === "tp1" ? ["swing"] : Object.keys(METHODS)) for (const two of [false, true]) {
          const v = manage(X, fillI, fillP, ord.stop, tick, plan, method, two ? o.twoN : 0, mk, tk, sgn, tfMs);
          v.realizations.forEach((z) => { z.price = real(z.price); });
          sig.variants[variantKey(plan, method, two)] = v;
          lastI = Math.max(lastI, v.exitI);
        }
      }
      // chart snapshot (real prices) for the trade list
      const a = Math.max(0, i - 60), z = Math.min(n - 1, lastI + 12, a + 200);
      sig.bars = []; for (let k = a; k <= z; k++) sig.bars.push([E[k].t, E[k].o, E[k].h, E[k].l, E[k].c, real(e10[k]), real(e20[k])]);
      sig.entryCandleT = X[i].t;
      out.push(sig);
      // one order per leg: carry on after the order ends (filled trades are managed independently)
      i = Math.max(i + 1, fillI >= 0 ? fillI + 1 : j + 1);
      while (i < n && legAt[i].legI === ord.legI) i++;
    }
  }

  // Manage a filled trade candle by candle (mirrored space, long logic). Conservative on candles that touch both
  // the stop and a target (or the stop on the fill candle): the stop is assumed first, and the trade is flagged "unclear".
  // plan: see PLANS. method: "swing" (v1 2-candle pivot) | "confirmed" (owner's LH/HL + candle moving on).
  function manage(X, fillI, E, stop0, tick, plan, method, twoN, mk, tk, sgn, tfMs) {
    const P = PLAN_CFG[plan];
    const risk = lossUnit(E, stop0, mk, tk, sgn), tp = tp1Price(E, stop0, mk, tk, sgn), dist = E - stop0;
    const extraAt = P.extraR ? E + P.extraR * dist : Infinity;
    const R = (share, X1, fee) => share * pnlUnit(E, X1, fee, mk, sgn) / risk;
    const real = [], n = X.length;
    let left = 1, stop = stop0, first = false, extraDone = false, k = fillI, why = "", unclear = false;
    for (; k < n; k++) {
      const b = X[k], tEnd = b.t + tfMs;
      if (b.l <= stop) {
        if (k === fillI || (!first && b.h >= tp)) unclear = true;
        const px = k === fillI ? stop : Math.min(b.o, stop);
        why = first ? "Runner stopped" : "Stopped out";
        real.push({ t: tEnd, R: R(left, px, tk), price: px, kind: first ? "Runner stopped" : "Stopped" }); left = 0; break;
      }
      if (!first && b.h >= tp) {
        first = true;
        if (P.tp1 === 1) { real.push({ t: tEnd, R: R(1, tp, mk), price: tp, kind: "TP1 (100%)", tp1: true }); left = 0; why = "TP1 (100%)"; break; }
        if (P.tp1 > 0) { real.push({ t: tEnd, R: R(P.tp1, tp, mk), price: tp, kind: "TP1", tp1: true }); left -= P.tp1; }
        else real.push({ t: tEnd, R: 0, price: tp, kind: "1R reached: stop to entry", tp1: true });
        if (P.be) stop = Math.max(stop, E);
      }
      if (first && !extraDone && b.h >= extraAt) { extraDone = true; real.push({ t: tEnd, R: R(P.extraShare, extraAt, mk), price: extraAt, kind: `${P.extraR}R scale-out` }); left -= P.extraShare; }
      if (first) {
        if (method === "confirmed") stop = Math.max(stop, trailLevel(X, k, fillI, tick));
        else if (k - 2 >= fillI && k - 4 >= 0) { // v1 swing trail: a 2-candle swing low formed after the fill, once price has closed above it
          const q = k - 2, l = X[q].l;
          const pivot = l < X[q - 1].l && l < X[q - 2].l && l <= X[q + 1].l && l <= X[q + 2].l;
          if (pivot && l - tick > stop && b.c > l) stop = l - tick;
        }
      }
      if (twoN && !first && k - fillI >= twoN) { real.push({ t: tEnd, R: R(left, b.c, tk), price: b.c, kind: "2-candle rule" }); left = 0; why = "2-candle rule"; break; }
    }
    if (left > 1e-9) { const b = X[n - 1]; real.push({ t: b.t + tfMs, R: R(left, b.c, tk), price: b.c, kind: "Still open at the end" }); why = "Still open at the end"; k = n - 1; }
    const total = real.reduce((s, z) => s + z.R, 0);
    return { realizations: real, R: +total.toFixed(3), exitI: Math.min(k, n - 1), exitT: real[real.length - 1].t, tp1Hit: first, why, unclear, open: why === "Still open at the end" };
  }

  // Most recent confirmed higher low (long view) as of candle k's close, minus a tick; -Infinity if none.
  // Higher low h: its low is below the previous candle's low (a real pullback) and nothing after it went lower.
  // Confirmed: some candle from h on closed green (buyers won it; red on a short) and candle k's high beat that candle's high.
  function trailLevel(X, k, fillI, tick) {
    let minAfter = X[k].l, bullMinH = Infinity;
    for (let q = k - 1; q > fillI && q >= k - 40; q--) {
      const b = X[q];
      if (b.c > b.o) bullMinH = Math.min(bullMinH, b.h);
      if (b.l < X[q - 1].l && b.l <= minAfter && X[k].h > bullMinH) return b.l - tick;
      minAfter = Math.min(minAfter, b.l);
    }
    return -Infinity;
  }

  // ---------- Phase 2: the account — risk rules across every coin ----------
  const dayFmt = {};
  function dayKey(t, tz) { const f = dayFmt[tz] || (dayFmt[tz] = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" })); return f.format(new Date(t)); }
  function outcome(R) { return R > WIN_R ? "Win" : R < LOSS_R ? "Loss" : "Breakeven"; }

  function account(signals, o, vKey) {
    const key = vKey || variantKey(o.exitPlan, o.trailMethod, o.twoCandle);
    const filled = signals.filter((s) => s.fill && s.variants[key]);
    const rows = filled.map((s) => ({ s, v: s.variants[key], taken: false }));
    const ev = [];
    rows.forEach((r) => { ev.push({ t: r.s.fill.t, fill: r }); r.v.realizations.forEach((z, k) => ev.push({ t: z.t, real: r, z, last: k === r.v.realizations.length - 1 })); });
    ev.sort((a, b) => a.t - b.t || (a.fill ? 1 : 0) - (b.fill ? 1 : 0)); // exits before new fills at the same moment
    let eq = o.balance, peak = eq, maxDD = 0, maxDDusd = 0, day = null, dayStart = eq, dayPnl = 0;
    const locked = new Set(), open = new Map(), curve = [{ t: ev.length ? ev[0].t : Date.now(), eq }];
    let lossRun = 0, winsWhileReduced = 0, reduced = false, worstRun = 0, curRun = 0;
    const log = { daysOff: 0, reductions: 0, restores: 0 };
    const newDay = (t) => { const d = dayKey(t, o.tz); if (d !== day) { day = d; dayStart = eq; dayPnl = 0; } };
    for (let x = 0; x < ev.length; x++) {
      const e = ev[x];
      newDay(e.t);
      if (e.real) {
        const r = e.real; if (!r.taken) continue;
        const usd = e.z.R * r.riskUsd; eq += usd; dayPnl += usd; r.pnl += usd;
        if (e.z.tp1) r.riskOn = false;
        if (e.last) {
          open.delete(r.s.symbol);
          r.outcome = outcome(r.v.R);
          if (!r.v.open) {
            if (r.outcome === "Loss") { lossRun++; curRun++; worstRun = Math.max(worstRun, curRun); winsWhileReduced = 0; if (!reduced && lossRun >= o.streakN) { reduced = true; log.reductions++; } }
            else if (r.outcome === "Win") { lossRun = 0; curRun = 0; if (reduced && ++winsWhileReduced >= o.winsBack) { reduced = false; winsWhileReduced = 0; log.restores++; } }
            else if (o.beResets) { lossRun = 0; curRun = 0; }
          }
        }
        peak = Math.max(peak, eq); const dd = peak - eq; if (dd > maxDDusd) { maxDDusd = dd; maxDD = dd / peak; }
        curve.push({ t: e.t, eq });
        if (o.dailyLimitPct > 0 && dayPnl <= -o.dailyLimitPct / 100 * dayStart && !locked.has(day)) {
          locked.add(day); if (o.dayOff) locked.add(dayKey(e.t + 864e5, o.tz)); log.daysOff++;
        }
        continue;
      }
      // fills at the same moment are decided together, best first
      const group = [e.fill]; while (x + 1 < ev.length && ev[x + 1].fill && ev[x + 1].t === e.t) group.push(ev[++x].fill);
      group.sort((a, b) => (a.s.grade === "A-grade" ? 0 : 1) - (b.s.grade === "A-grade" ? 0 : 1) || G.TF[b.s.tf].ms - G.TF[a.s.tf].ms || a.s.fib - b.s.fib || b.s.score - a.s.score);
      const cur = o.riskPct * (reduced ? o.reduceTo : 1);
      const ok = [], seen = new Set();
      for (const r of group) {
        if (locked.has(day)) r.skip = "Day off (daily loss limit hit)";
        else if (open.has(r.s.symbol) || seen.has(r.s.symbol)) r.skip = "Already in a trade on this coin";
        else if (open.size + ok.length >= o.maxTrades) r.skip = `Already ${o.maxTrades} trades open`;
        else { ok.push(r); seen.add(r.s.symbol); }
      }
      let per = cur, take = ok.length;
      if (o.splitRisk && take) {
        const inUse = [...open.values()].reduce((s, r) => s + (r.riskOn ? r.riskPct : 0), 0);
        const avail = Math.max(0, cur - inUse), min = cur * o.minShare;
        take = Math.min(take, Math.floor(avail / min + 1e-9));
        per = take ? avail / take : 0;
      }
      ok.forEach((r, k) => {
        if (k >= take) { r.skip = "Risk already in use (split rule)"; return; }
        r.taken = true; r.riskPct = per; r.riskUsd = eq * per / 100; r.riskOn = true; r.pnl = 0; r.reduced = reduced; r.split = per < cur - 1e-9;
        open.set(r.s.symbol, r);
      });
    }
    const taken = rows.filter((r) => r.taken), closed = taken.filter((r) => !r.v.open);
    const gp = taken.reduce((s, r) => s + Math.max(0, r.pnl), 0), gl = taken.reduce((s, r) => s + Math.max(0, -r.pnl), 0);
    const count = (k) => closed.filter((r) => r.outcome === k).length;
    const group = (f) => { const m = new Map(); for (const r of taken) { const k = f(r); const g = m.get(k) || { trades: 0, wins: 0, R: 0, pnl: 0 }; g.trades++; if (r.outcome === "Win") g.wins++; g.R += r.v.R; g.pnl += r.pnl; m.set(k, g); } return [...m.entries()]; };
    const stats = {
      plan: key, orders: signals.length, filled: filled.length, cancelled: signals.length - filled.length,
      trades: taken.length, closed: closed.length, wins: count("Win"), losses: count("Loss"), breakevens: count("Breakeven"),
      tp1Rate: taken.length ? taken.filter((r) => r.v.tp1Hit).length / taken.length : 0,
      winRate: closed.length ? count("Win") / closed.length : 0,
      start: o.balance, end: eq, returnPct: (eq / o.balance - 1) * 100, maxDDPct: maxDD * 100, maxDDusd,
      profitFactor: gl > 0 ? gp / gl : gp > 0 ? Infinity : 0, avgR: taken.length ? taken.reduce((s, r) => s + r.v.R, 0) / taken.length : 0,
      worstLosingRun: worstRun, unclear: taken.filter((r) => r.v.unclear).length, skipped: rows.length - taken.length, ...log,
      skipReasons: rows.filter((r) => !r.taken).reduce((m, r) => (m[r.skip] = (m[r.skip] || 0) + 1, m), {}),
    };
    return { stats, rows, curve, byTf: group((r) => r.s.tf), byDir: group((r) => r.s.dir), byMonth: group((r) => dayKey(r.s.fill.t, o.tz).slice(0, 7)) };
  }

  const API = { DEFAULTS, PLANS, METHODS, PLAN_CFG, variantKey, coinSignals, account, manage, trailLevel, tp1Price, pnlUnit, lossUnit, dayKey, outcome, rollingMedian, lastClosedBy };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.TaurianBT = API;
})(typeof self !== "undefined" ? self : this);
