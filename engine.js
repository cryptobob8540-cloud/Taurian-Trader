/* Taurian Trader — Phase 1 scanner engine.
 * Implements GP Trading Rulebook v1.5. Plain script: works in the browser (window.GPEngine)
 * and in Node (module.exports) so the same code is tested and shipped.
 * Shorts are handled by mirroring candles (price -> -price), so every rule is written once, for longs.
 */
(function (root) {
  "use strict";

  // ---------- Tunable constants (all provisional; tune on real examples) ----------
  const CFG = {
    pivotSide: 2,            // candles each side of a swing point (also enforces 2-candle pullbacks)
    minSwingTypical: 0.75,   // a swing leg must move at least this many typical candles
    typicalLookback: 20,     // typical candle = median range of the last N closed candles
    approachTypical: 2,      // "approaching" = within this many typical candles of the near EMA
    structureLookback: 150,  // closed candles searched for swings
    minClosed: 60,           // minimum closed candles on entry/backup
    minContext: 30,          // minimum closed candles on context
    macdPeakWindow: 2,       // MACD peak searched within +-N candles of a price swing
    macdTolerance: 0.03,     // MACD high within 3% of the previous one still counts as matching (not divergent)
    awayTypical: 0.75,       // cycle: close this far beyond the zone counts as "moved away"
    overshootTypical: 1.0,   // a return that closes this far past the far EMA counts as an overshoot
    shockRangeTypical: 4,    // candle range >= N typical with a big wick = shock candle
    roundTolTypical: 1,      // round number must be within N typical candles of the pullback
    marketAsOneShare: 0.6,   // >= 60% of alerts in one direction ...
    marketAsOneMin: 10,      // ... and at least 10 of them
  };

  // ---------- Timeframes ----------
  const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
  // native: fetched directly from Bybit. built: aggregated from `from`.
  const TF = {
    "5m":  { ms: 5 * MIN,  native: "5" },
    "15m": { ms: 15 * MIN, native: "15" },
    "30m": { ms: 30 * MIN, native: "30" },
    "1H":  { ms: HOUR,     native: "60" },
    "2H":  { ms: 2 * HOUR, native: "120" },
    "3H":  { ms: 3 * HOUR, from: "1H" },
    "4H":  { ms: 4 * HOUR, native: "240" },
    "6H":  { ms: 6 * HOUR, native: "360" },
    "8H":  { ms: 8 * HOUR, from: "4H" },
    "12H": { ms: 12 * HOUR, native: "720" },
    "16H": { ms: 16 * HOUR, from: "4H" },
    "Daily": { ms: DAY,    native: "D" },
    "2D":  { ms: 2 * DAY,  from: "Daily" },
    "4D":  { ms: 4 * DAY,  from: "Daily" },
    "Weekly": { ms: 7 * DAY, native: "W" },
  };
  // How many candles to request for each native interval (Bybit max 1000).
  const FETCH_LIMIT = { "5": 200, "15": 300, "30": 300, "60": 1000, "120": 300, "240": 1000, "360": 300, "720": 300, "D": 1000, "W": 300 };

  const PRESETS = [
    { entry: "15m", backup: "30m",   context: "4H",     on: false, lower: ["5m"] },
    { entry: "30m", backup: "1H",    context: "4H",     on: true,  lower: ["5m"] },
    { entry: "1H",  backup: "2H",    context: "4H",     on: true,  lower: ["5m", "15m"] },
    { entry: "2H",  backup: "4H",    context: "4H",     on: true,  lower: ["15m", "30m"] },
    { entry: "3H",  backup: "6H",    context: "Daily",  on: true,  lower: ["15m", "30m"] },
    { entry: "4H",  backup: "8H",    context: "Daily",  on: true,  lower: ["15m", "30m", "1H"] },
    { entry: "6H",  backup: "12H",   context: "Daily",  on: true,  lower: ["30m", "1H"] },
    { entry: "8H",  backup: "16H",   context: "Daily",  on: true,  lower: ["30m", "1H"] },
    { entry: "12H", backup: "Daily", context: "Daily",  on: true,  lower: ["1H", "2H"] },
    { entry: "16H", backup: "Daily", context: "Weekly", on: true,  lower: ["1H", "2H"] },
    { entry: "Daily", backup: "2D",  context: "Weekly", on: true,  lower: ["2H", "4H"] },
    { entry: "2D",  backup: "4D",    context: "Weekly", on: true,  lower: ["4H"] },
  ];

  function nativeOf(tf) { const t = TF[tf]; return t.native ? tf : nativeOf(t.from); }
  function nativeNeeds(tfs) { const s = new Set(); tfs.forEach((tf) => s.add(TF[nativeOf(tf)].native)); return [...s]; }

  // ---------- Candles ----------
  // Bybit kline rows: [start, open, high, low, close, volume, turnover], newest first, newest may be forming.
  function parseBybit(rows, tfMs, now) {
    const bars = rows.map((r) => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4] }))
      .filter((b) => [b.t, b.o, b.h, b.l, b.c].every(Number.isFinite) && b.l > 0)
      .sort((a, b) => a.t - b.t);
    const out = [];
    for (const b of bars) { if (out.length && out[out.length - 1].t === b.t) continue; out.push(b); }
    out.forEach((b) => { b.closed = b.t + tfMs <= now; });
    return out;
  }

  // Aggregate base candles into a larger timeframe on fixed UTC (epoch) boundaries.
  // A bucket is closed only if its time has passed and every base candle is present and closed.
  function aggregate(base, baseMs, targetMs, now) {
    const groups = new Map();
    for (const b of base) {
      const k = Math.floor(b.t / targetMs) * targetMs;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(b);
    }
    const need = targetMs / baseMs, out = [];
    for (const [k, g] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
      g.sort((a, b) => a.t - b.t);
      const contiguous = g[0].t === k && g.every((b, i) => b.t === k + i * baseMs);
      const closed = k + targetMs <= now && g.length === need && contiguous && g.every((b) => b.closed);
      const forming = !closed && k + targetMs > now && contiguous;
      if (!closed && !forming) continue; // incomplete history at the start of the data
      out.push({ t: k, o: g[0].o, h: Math.max(...g.map((b) => b.h)), l: Math.min(...g.map((b) => b.l)), c: g[g.length - 1].c, closed });
    }
    return out;
  }

  // nativeData: { "60": bars, "240": bars, ... } parsed. Returns bars for any TF.
  function barsFor(tf, nativeData, now) {
    const t = TF[tf];
    if (t.native) return nativeData[t.native] || [];
    const src = barsFor(t.from, nativeData, now);
    return aggregate(src, TF[t.from].ms, t.ms, now);
  }

  function mirror(bars) { return bars.map((b) => ({ t: b.t, o: -b.o, h: -b.l, l: -b.h, c: -b.c, closed: b.closed })); }

  // ---------- Indicators ----------
  // EMA seeded with an SMA of the first `n` values (TradingView style).
  function ema(values, n) {
    const out = new Array(values.length).fill(NaN), k = 2 / (n + 1);
    if (values.length < n) return out;
    let s = 0; for (let i = 0; i < n; i++) s += values[i];
    out[n - 1] = s / n;
    for (let i = n; i < values.length; i++) out[i] = values[i] * k + out[i - 1] * (1 - k);
    return out;
  }
  function macdLine(closes) { const f = ema(closes, 12), s = ema(closes, 26); return closes.map((_, i) => f[i] - s[i]); }
  function median(a) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
  function typicalRange(bars) { return median(bars.slice(-CFG.typicalLookback).map((b) => b.h - b.l)); }

  // ---------- Swings ----------
  // Swing high: higher than `pivotSide` candles each side. Requiring 2 candles after the high that fail to
  // exceed it is what makes a one-candle pullback NOT count as a swing (Rulebook §5, HYPER 2H).
  // Swings are then made to alternate high/low, and legs smaller than `minSwingTypical` are merged away.
  function swings(bars, typ) {
    const p = CFG.pivotSide, raw = [];
    const start = Math.max(p, bars.length - CFG.structureLookback);
    for (let i = start; i < bars.length - p; i++) {
      let hi = true, lo = true;
      for (let j = i - p; j <= i + p; j++) {
        if (j === i) continue;
        // strictly beyond the left side, at least equal to the right side (ties happen on real charts)
        if (j < i ? !(bars[i].h > bars[j].h) : !(bars[i].h >= bars[j].h)) hi = false;
        if (j < i ? !(bars[i].l < bars[j].l) : !(bars[i].l <= bars[j].l)) lo = false;
      }
      if (hi) raw.push({ i, type: "H", p: bars[i].h });
      if (lo) raw.push({ i, type: "L", p: bars[i].l });
    }
    // alternate: keep the more extreme of consecutive same-type swings
    const alt = [];
    for (const s of raw) {
      const last = alt[alt.length - 1];
      if (last && last.type === s.type) {
        if ((s.type === "H" && s.p >= last.p) || (s.type === "L" && s.p <= last.p)) alt[alt.length - 1] = s;
      } else alt.push(s);
    }
    // Rulebook §5: a pullback (swing high -> swing low, in the long view) must take at least 2 candles.
    // Shorter "pullbacks" (incl. one candle that is both the high and the low) are not swings: drop the pair.
    // A rally leg (low -> high) just needs two different candles.
    let seq = alt, changed = true;
    while (changed) {
      changed = false;
      for (let k = 1; k < seq.length; k++) {
        const a = seq[k - 1], b = seq[k];
        // pullback candles = candles after the high up to the low, plus the high's own candle if it is already red
        const pullCandles = a.type === "H" ? (b.i - a.i) + (bars[a.i].c < bars[a.i].o ? 1 : 0) : 0;
        if ((a.type === "H" && pullCandles < 2) || (a.type === "L" && b.i - a.i < 1)) {
          seq = seq.filter((x) => x !== a && x !== b);
          // re-alternate after removal
          const re = [];
          for (const s of seq) { const l = re[re.length - 1]; if (l && l.type === s.type) { if ((s.type === "H" && s.p >= l.p) || (s.type === "L" && s.p <= l.p)) re[re.length - 1] = s; } else re.push(s); }
          seq = re; changed = true; break;
        }
      }
    }
    // drop tiny legs (noise) — remove both ends of a leg smaller than the threshold, re-alternate
    const minLeg = CFG.minSwingTypical * typ;
    changed = true;
    while (changed) {
      changed = false;
      for (let k = 1; k < seq.length; k++) {
        if (Math.abs(seq[k].p - seq[k - 1].p) < minLeg) {
          // remove the less significant pair member: keep extremes
          const a = seq[k - 1], b = seq[k];
          const prev = seq[k - 2], next = seq[k + 1];
          // remove b and its neighbour of a's type if that keeps alternation; simplest: remove the pair a,b
          // only when a is not the most extreme of its type among neighbours
          if (next && next.type === a.type) {
            const keepNext = (a.type === "H") ? next.p >= a.p : next.p <= a.p;
            seq = keepNext ? seq.filter((x) => x !== a && x !== b) : seq.filter((x) => x !== b && x !== next);
          } else if (prev && prev.type === b.type) {
            const keepPrev = (b.type === "H") ? prev.p >= b.p : prev.p <= b.p;
            seq = keepPrev ? seq.filter((x) => x !== a && x !== b) : seq.filter((x) => x !== prev && x !== a);
          } else seq = seq.filter((x) => x !== b);
          changed = true; break;
        }
      }
    }
    return seq;
  }

  // ---------- Structure (long) ----------
  // Rulebook §5: uptrend = a higher high and a higher low, and no lower low since. Internal lower highs are fine
  // as long as no earlier swing low is broken. Returns {pass, detail, lows, highs, hh}.
  function structureLong(bars, sw) {
    const highs = sw.filter((s) => s.type === "H"), lows = sw.filter((s) => s.type === "L");
    if (lows.length < 2 || highs.length < 1) return { pass: false, detail: "Not enough confirmed swings yet" };
    const L2 = lows[lows.length - 1], L1 = lows[lows.length - 2];
    if (!(L2.p > L1.p)) return { pass: false, detail: `Latest swing ${w("low", "high")} ${P(L2.p)} is not ${w("higher", "lower")} than ${P(L1.p)} (${w("lower low", "higher high")})` };
    // a higher high: the highest point after L1 must exceed the highest swing high before L1
    const before = highs.filter((h) => h.i < L1.i);
    const afterL1 = bars.slice(L1.i + 1).filter((b) => b.closed);
    const highAfter = afterL1.length ? Math.max(...afterL1.map((b) => b.h)) : -Infinity;
    if (before.length) {
      const ref = before[before.length - 1].p;
      if (!(highAfter > ref)) return { pass: false, detail: `No ${w("higher high", "lower low")}: ${P(highAfter)} has not ${w("beaten", "broken below")} ${P(ref)}` };
    }
    // no closed candle has broken below the latest swing low since it formed
    const broken = bars.slice(L2.i + 1).some((b) => b.closed && b.l < L2.p);
    if (broken) return { pass: false, detail: `Price closed a candle ${w("below the last higher low", "above the last lower high")} ${P(L2.p)}` };
    return { pass: true, detail: `${w("Higher low", "Lower high")} ${P(L2.p)} ${w(">", "<")} ${P(L1.p)}, ${w("higher high", "lower low")} made`, L1, L2, highs, lows };
  }

  // ---------- MACD convergence (long) ----------
  // Rulebook §3: at price's higher highs, the MACD line also makes a higher high. Lows don't matter for longs.
  function convergenceLong(bars, sw, macd) {
    const closedIdx = bars.length - 1 - (bars[bars.length - 1].closed ? 0 : 1);
    const highs = sw.filter((s) => s.type === "H");
    // include the current leg's running high if it is above the last confirmed swing high
    const lastLow = [...sw].reverse().find((s) => s.type === "L");
    const pts = highs.map((h) => ({ i: h.i, p: h.p }));
    if (lastLow) {
      let bi = -1, bp = -Infinity;
      for (let i = lastLow.i + 1; i <= closedIdx; i++) if (bars[i].h > bp) { bp = bars[i].h; bi = i; }
      if (bi > 0 && (!pts.length || (bi > pts[pts.length - 1].i && bp > pts[pts.length - 1].p))) pts.push({ i: bi, p: bp });
    }
    // the latest higher high and the swing high it beat
    for (let k = pts.length - 1; k >= 1; k--) {
      const H2 = pts[k];
      for (let j = k - 1; j >= 0; j--) {
        const H1 = pts[j];
        if (H2.p > H1.p) {
          const m1 = peak(macd, H1.i), m2 = peak(macd, H2.i, closedIdx);
          if (!Number.isFinite(m1) || !Number.isFinite(m2)) return { pass: false, detail: "Not enough history for MACD" };
          const pass = m2 >= m1 - CFG.macdTolerance * Math.abs(m1);
          return { pass, detail: pass ? `Price ${w("higher high", "lower low")} matched by a MACD ${w("higher high", "lower low")} (${P(m2)} vs ${P(m1)})` : `Divergent: price made a ${w("higher high", "lower low")} but MACD made a ${w("lower high", "higher low")} (${P(m2)} vs ${P(m1)})` };
        }
      }
      break; // most recent high is not a higher high of anything -> look no further back than the latest HH
    }
    return { pass: false, detail: `No ${w("higher high", "lower low")} yet to compare MACD against` };
  }
  function peak(macd, i, maxI) {
    const w = CFG.macdPeakWindow, hi = Math.min(macd.length - 1, i + w, maxI ?? Infinity);
    let m = -Infinity; for (let k = Math.max(0, i - w); k <= hi; k++) if (Number.isFinite(macd[k])) m = Math.max(m, macd[k]);
    return m;
  }

  // ---------- Trend check for one timeframe (long, mirrored for shorts) ----------
  function trendCheck(barsL, opts) {
    const closed = barsL.filter((b) => b.closed);
    const need = opts.context ? CFG.minContext : CFG.minClosed;
    if (closed.length < need) return { pass: false, checks: [{ name: "History", pass: false, detail: `Only ${closed.length} closed candles (need ${need})` }] };
    const typ = typicalRange(closed);
    const sw = swings(closed, typ);
    const st = structureLong(closed, sw);
    const checks = [{ name: "Structure", pass: st.pass, detail: st.detail }];
    if (!opts.context) {
      const closes = closed.map((b) => b.c), e10 = ema(closes, 10), e20 = ema(closes, 20), n = closed.length - 1;
      const emaOk = e10[n] > e20[n];
      checks.push({ name: `EMA 10 ${w("above", "below")} 20`, pass: emaOk, detail: `EMA10 ${P(e10[n])} vs EMA20 ${P(e20[n])}` });
      const cv = convergenceLong(closed, sw, macdLine(closes));
      checks.push({ name: "MACD convergence", pass: cv.pass, detail: cv.detail });
    }
    return { pass: checks.every((c) => c.pass), checks, typ, sw, closed, structure: st };
  }

  // ---------- Stage on the live candle (Rulebook §6) ----------
  function stage(barsL, typ) {
    const closes = barsL.map((b) => b.c), e10 = ema(closes, 10), e20 = ema(closes, 20);
    const n = barsL.length - 1, live = barsL[n];
    const near = e10[n], far = e20[n];
    if (!(near > far)) return { stage: "Dropped", detail: "EMAs crossed on the live candle", near, far };
    const recent = barsL.slice(Math.max(0, n - 6), n);
    const recentHigh = Math.max(...recent.map((b) => b.h));
    const pullingBack = live.h <= recentHigh || live.c < barsL[n - 1].c;
    if (live.l <= near && live.l >= far) return { stage: "In the zone", detail: `Live ${w("low", "high")} ${P(live.l)} is inside the zone (${zoneText(near, far)})`, near, far };
    if (live.l < far && live.h >= far) return { stage: "Through the zone", detail: `Poked past the 20 EMA ${P(far)} but still touching`, near, far };
    if (live.h < far) return { stage: "Dropped", detail: "Whole candle is beyond the 20 EMA", near, far };
    const dist = live.l - near;
    if (dist <= CFG.approachTypical * typ && pullingBack) return { stage: "Approaching", detail: `${(dist / typ).toFixed(1)} typical candles ${w("above", "below")} the 10 EMA and pulling back`, near, far, dist };
    return { stage: "Extended", detail: `${(dist / typ).toFixed(1)} typical candles from the zone`, near, far, dist };
  }

  // ---------- Quality grading (Rulebook §7) ----------
  function quality(closedL, sw, typ) {
    const closes = closedL.map((b) => b.c), e10 = ema(closes, 10), e20 = ema(closes, 20), n = closedL.length - 1;
    // trend segment: the last two-to-three cycles = from the third-last swing low (max 120 candles)
    const lowsQ = sw.filter((s) => s.type === "L");
    let start = lowsQ.length ? lowsQ[Math.max(0, lowsQ.length - 3)].i : n - 60;
    start = Math.min(n, Math.max(20, n - 120, start));
    const seg = closedL.slice(start);
    const notes = [];
    // cycles: away -> return -> away
    // overshoots are counted per return (an event), not per candle
    let state = "seek", cycles = 0, overshoots = 0, flagged = false;
    for (let i = start; i <= n; i++) {
      const b = closedL[i];
      const away = b.c - e10[i] > CFG.awayTypical * typ;
      const touch = b.l <= e10[i] + 0.15 * typ;
      if (state === "seek" && away) state = "away";
      else if (state === "away" && touch) { state = "returned"; flagged = false; }
      else if (state === "returned" && away) { cycles++; state = "away"; }
      if (state === "returned" && !flagged && b.c < e20[i] - CFG.overshootTypical * typ) { overshoots++; flagged = true; }
    }
    // shock candle in the current leg (since the last swing low)
    const lastLow = [...sw].reverse().find((s) => s.type === "L");
    const legStart = lastLow ? lastLow.i : start;
    let shock = null;
    for (let i = Math.max(legStart, start); i <= n; i++) {
      const b = closedL[i], r = b.h - b.l, body = Math.abs(b.c - b.o);
      if (r >= CFG.shockRangeTypical * typ && (r - body) / r >= 0.5) { shock = b; break; }
    }
    // messy: EMA crossings and heavy overlap with little progress over the last 30 candles
    const look = closedL.slice(-30), le10 = e10.slice(-30), le20 = e20.slice(-30);
    let crosses = 0; for (let i = 1; i < look.length; i++) if ((le10[i] > le20[i]) !== (le10[i - 1] > le20[i - 1])) crosses++;
    let overlap = 0; for (let i = 1; i < look.length; i++) if (Math.min(look[i].h, look[i - 1].h) > Math.max(look[i].l, look[i - 1].l)) overlap++;
    const overlapShare = overlap / Math.max(1, look.length - 1);
    const progress = (look[look.length - 1].c - look[0].c) / typ;
    const messy = crosses >= 3 || (overlapShare > 0.85 && progress < 3);

    let grade;
    if (shock) { grade = "Reject"; notes.push(`Shock candle (range ${(((shock.h - shock.l) / typ)).toFixed(1)}× normal, mostly wick) in the current leg`); }
    else if (messy) { grade = "Reject"; notes.push(crosses >= 3 ? `Messy: EMAs crossed ${crosses} times in 30 candles` : "Messy: crowded, overlapping candles with little progress"); }
    else if (cycles >= 2 && overshoots === 0) { grade = "A-grade"; notes.push(`${cycles} clean move-away / return cycles, no overshoots past the 20 EMA`); }
    else {
      grade = "Be aware";
      notes.push(`${cycles} completed cycle${cycles === 1 ? "" : "s"}`);
      if (overshoots) notes.push(`${overshoots} return${overshoots === 1 ? "" : "s"} closed well past the 20 EMA (overshoot risk)`);
    }
    return { grade, cycles, overshoots, messy, shock: !!shock, notes };
  }

  // ---------- Bonuses (Rulebook §10) ----------
  // Round number inside (or within half a typical candle of) the cradle zone. Round step = half the price's
  // leading power of ten: 0.9979 -> 0.05 (0.95, 1.00), 0.0500 -> 0.005, 77,000 -> 5,000.
  function roundNumberBonus(liveL, near, far, typ, mirrored) {
    const real = (x) => (mirrored ? -x : x);
    const p = Math.abs(liveL.c), step = Math.pow(10, Math.floor(Math.log10(p))) * 0.5;
    const tol = 0.5 * CFG.roundTolTypical * typ;
    const a = Math.min(real(near), real(far)) - tol, b = Math.max(real(near), real(far)) + tol;
    const lvl = Math.ceil(a / step) * step;
    if (lvl > 0 && lvl <= b) return { met: true, detail: `Round number ${trim(lvl)} sits in the cradle zone` };
    return { met: false, detail: `No round number (every ${trim(step)}) in the zone` };
  }
  function repeatingBonus(closedL, sw) {
    // compare the last two completed pullbacks (swing high -> swing low): depth and duration
    const legs = [];
    for (let k = 1; k < sw.length; k++) if (sw[k - 1].type === "H" && sw[k].type === "L") legs.push({ depth: sw[k - 1].p - sw[k].p, len: sw[k].i - sw[k - 1].i });
    if (legs.length < 2) return { met: false, detail: "Fewer than two completed pullbacks to compare" };
    const [a, b] = legs.slice(-2), sim = (x, y) => Math.min(x, y) / Math.max(x, y);
    const met = sim(a.depth, b.depth) >= 0.65 && sim(a.len, b.len) >= 0.5;
    return { met, detail: `Last two pullbacks: size match ${(sim(a.depth, b.depth) * 100).toFixed(0)}%, length match ${(sim(a.len, b.len) * 100).toFixed(0)}%` };
  }
  // Lower-TF build-up inside the live entry candle (long, on mirrored bars for shorts): repeated tests of a level
  // with rising lows, level not yet broken.
  function buildUpLong(lowerBars, entryStart) {
    const inside = lowerBars.filter((b) => b.t >= entryStart && b.closed);
    if (inside.length < 5) return { met: false, detail: `Only ${inside.length} closed lower-TF candles inside the entry candle` };
    const typ = median(inside.map((b) => b.h - b.l)) || 1e-12, tol = 0.35 * typ;
    const top = Math.max(...inside.map((b) => b.h));
    const tests = inside.filter((b) => top - b.h <= tol).length;
    // rising lows: lows of the second half above the lows of the first half
    const half = inside.length >> 1;
    const lo1 = Math.min(...inside.slice(0, half).map((b) => b.l)), lo2 = Math.min(...inside.slice(half).map((b) => b.l));
    const last = inside[inside.length - 1];
    const unbroken = last.c <= top;
    const met = tests >= 3 && lo2 > lo1 && unbroken;
    return { met, detail: `${tests} tests of ${trim(Math.abs(top))}${lo2 > lo1 ? w(" with rising lows", " with falling highs") : ""}${unbroken ? ", not yet broken" : ", already broken"}` };
  }

  // ---------- Evaluate one symbol on one preset ----------
  // data: { native: { "60": parsedBars, ... }, now }
  function evaluate(symbol, preset, data) {
    const now = data.now;
    const raw = { entry: barsFor(preset.entry, data.native, now), backup: barsFor(preset.backup, data.native, now), context: barsFor(preset.context, data.native, now) };
    const res = { symbol, entry: preset.entry, backup: preset.backup, context: preset.context, checks: [], qualifies: false, alert: false, trending: false };
    if (raw.entry.length < 30) { res.reason = "Not enough entry history"; return res; }
    // direction from the entry TF's closed EMAs
    const ec = raw.entry.filter((b) => b.closed).map((b) => b.c);
    const e10 = ema(ec, 10), e20 = ema(ec, 20), last = ec.length - 1;
    const long = e10[last] > e20[last];
    res.direction = long ? "Long" : "Short";
    SHORT = !long;
    try { return evaluateDirected(res, preset, raw, long); } finally { SHORT = false; }
  }
  function evaluateDirected(res, preset, raw, long) {
    const M = (bars) => (long ? bars : mirror(bars));
    const E = M(raw.entry), B = M(raw.backup), C = M(raw.context);

    const te = trendCheck(E, {}), tb = trendCheck(B, {}), tc = trendCheck(C, { context: true });
    te.checks.forEach((c) => res.checks.push({ tf: preset.entry, ...c }));
    tb.checks.forEach((c) => res.checks.push({ tf: preset.backup, ...c }));
    tc.checks.forEach((c) => res.checks.push({ tf: preset.context, ...c, name: "Context structure" }));
    res.trending = te.pass && tb.pass && tc.pass;
    if (!res.trending) res.reason = res.checks.find((c) => !c.pass)?.detail;
    // Still grade the entry chart when the trend checks fail, so "Check any chart" can show the full picture.
    if (!te.typ) return res;

    const st = stage(E, te.typ);
    res.stage = st.stage; res.stageDetail = st.detail;
    res.zone = { near: long ? st.near : -st.near, far: long ? st.far : -st.far };
    const liveE = E[E.length - 1];
    res.live = raw.entry[raw.entry.length - 1];
    res.nextClose = liveE.t + TF[preset.entry].ms;
    res.typical = te.typ;

    const q = quality(te.closed, te.sw, te.typ);
    res.grade = q.grade; res.qualityNotes = q.notes;

    const bst = tb.typ ? stage(B, tb.typ) : { stage: "not enough history" };
    res.bonuses = {
      round: roundNumberBonus(liveE, st.near, st.far, te.typ, !long),
      repeating: repeatingBonus(te.closed, te.sw),
      backupZone: { met: ["In the zone", "Approaching", "Through the zone"].includes(bst.stage), detail: `${preset.backup}: ${bst.stage}` },
      buildUp: { met: false, pending: true, detail: "Checked after the scan" },
      marketAsOne: { met: false, pending: true, detail: "Checked after the scan" },
    };
    res.alert = res.trending && ["Approaching", "In the zone", "Through the zone"].includes(st.stage) && q.grade !== "Reject";
    res.qualifies = res.alert;
    return res;
  }

  // Lower-TF build-up for an alert. lowerNative: { "5": bars, ... }; tries each lower TF, any one counts.
  function evaluateBuildUp(result, preset, lowerNative, now) {
    const details = [];
    for (const tf of preset.lower) {
      const bars = barsFor(tf, lowerNative, now);
      if (!bars.length) continue;
      const b = result.direction === "Long" ? bars : mirror(bars);
      SHORT = result.direction !== "Long";
      let r; try { r = buildUpLong(b, result.live.t); } finally { SHORT = false; }
      details.push(`${tf}: ${r.detail}`);
      if (r.met) return { met: true, detail: details.join("; ") };
    }
    return { met: false, detail: details.join("; ") || "No lower-TF data" };
  }

  function applyMarketAsOne(results) {
    const alerts = results.filter((r) => r.alert);
    const longs = alerts.filter((r) => r.direction === "Long").length, shorts = alerts.length - longs;
    const dom = longs >= shorts ? "Long" : "Short", domN = Math.max(longs, shorts);
    const on = alerts.length >= CFG.marketAsOneMin && domN / Math.max(1, alerts.length) >= CFG.marketAsOneShare;
    for (const r of alerts) r.bonuses.marketAsOne = { met: on && r.direction === dom, detail: `${longs} long / ${shorts} short alerts this scan` };
    return { longs, shorts, dominant: on ? dom : null };
  }

  const BONUS_WEIGHT = { buildUp: 3, round: 2, marketAsOne: 1, repeating: 1, backupZone: 1 };
  function bonusScore(r) { return Object.entries(r.bonuses || {}).reduce((s, [k, v]) => s + (v.met ? BONUS_WEIGHT[k] || 0 : 0), 0); }
  const STAGE_ORDER = { "In the zone": 0, "Through the zone": 1, "Approaching": 2 };
  function sortAlerts(a, b) {
    return (a.grade === "A-grade" ? 0 : 1) - (b.grade === "A-grade" ? 0 : 1) || STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] || bonusScore(b) - bonusScore(a);
  }

  // Detail text is written for longs; while evaluating a short, prices are un-mirrored and words swapped.
  let SHORT = false;
  const w = (longWord, shortWord) => (SHORT ? shortWord : longWord);
  const P = (x) => fmt(SHORT ? -x : x);
  function zoneText(near, far) { const a = SHORT ? -near : near, b = SHORT ? -far : far; return `${fmt(Math.min(a, b))}–${fmt(Math.max(a, b))}`; }
  function fmt(x) { if (!Number.isFinite(x)) return String(x); const a = Math.abs(x); return (a >= 100 ? x.toFixed(2) : a >= 1 ? x.toFixed(4) : x.toPrecision(5)).replace(/^-/, "−"); }
  function trim(x) { return Number(x.toPrecision(8)).toString(); }

  const API = { CFG, TF, PRESETS, FETCH_LIMIT, nativeNeeds, parseBybit, aggregate, barsFor, mirror, ema, macdLine, median, typicalRange, swings, structureLong, convergenceLong, trendCheck, stage, quality, roundNumberBonus, repeatingBonus, buildUpLong, evaluate, evaluateBuildUp, applyMarketAsOne, bonusScore, sortAlerts };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.GPEngine = API;
})(typeof self !== "undefined" ? self : this);
