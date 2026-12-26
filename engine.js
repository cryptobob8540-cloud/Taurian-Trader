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
    minPullbackCandles: 2,   // backup charts (and default): a pullback must take at least this many candles
    entryPullbackCandles: 3, // v0.11.0 (owner, 20 Dec): on the ENTRY chart, earlier pullbacks in the trend need 3 candles.
                             // The latest pullback (the one being entered on) still only needs 2, so alerts aren't later.
    minSwingTypical: 0.75,   // a swing leg must move at least this many typical candles
    typicalLookback: 20,     // typical candle = median range of the last N closed candles
    approachTypical: 3,      // "approaching" = within this many typical candles of the near EMA (v0.3: wider, owner wants to know earlier)
    structureLookback: 150,  // closed candles searched for swings
    minClosed: 60,           // minimum closed candles on entry/backup
    minContext: 30,          // minimum closed candles on context
    macdPeakWindow: 2,       // MACD peak searched within +-N candles of a price swing
    macdTolerance: 0,        // v0.10.3 (owner, 19 Dec: "there cant be any allowance really"): any lower MACD high (higher low for shorts) = divergent. Was 3%.
    awayTypical: 0.75,       // cycle: close this far beyond the zone counts as "moved away"
    overshootTypical: 1.0,   // a return that closes this far past the far EMA counts as an overshoot
    shockRangeTypical: 4,    // candle range >= N typical with a big wick = shock candle
    freakRangeTypical: 4,    // candle range >= N typical, any shape, against the trend or given straight back = freak candle
    respectWindow: 40, respectMinTouches: 10, respectMargin: 0.08, respectMarginSwitch: 0.05, // cleaner-timeframe flag (16 Dec)
    chainTolTypical: 0.25,   // erratic window: highs/lows this close (× typical) count as the same level (TNSR 2H)
    settledSwings: 2,        // spikes before the trend are ignored only after this many more clean swings
    wildLook: 20, wildRangeTypical: 3, wildCount: 3, // HEI 8H (13 Dec): ≥3 candles ≥3× normal in the last 20 = wild swings
    roundTolTypical: 1,      // round number must be within N typical candles of the pullback
    marketAsOneMin: 5,       // v0.10.2: ≥ 5 coins (incl. this one) on the same TF and direction ...
    marketAsOneCandles: 2,   // ... whose current leg made its fresh low/high within 2 candles of each other
    // v0.3 — alert window (R36, R44, R53): from the first candle off a fresh extreme until the cradle triggers.
    structFromTurn: true,  // v0.12.1 (owner, 27 Dec, STRK): highs from before the trend turned don't have to be beaten
    backupLowHighHL: true, // v0.12.1 (owner, 27 Dec, STRK 16H): backup passes on Low → High → Higher Low
    zoneFromDeepest: true, // v0.12.1 (owner, 27 Dec, STRK 4H): sideways count starts at the pullback's deepest point so far
    maxZoneCandles: 6,       // more closed candles than this in/around the zone without a new extreme = sideways, wait
    // v0.3 — cleanliness (R31, R35, R50, R51, R55)
    minPullbackTypical: 1.5, // a return only counts as a pullback if price dropped this far from the away high (not EMA drift)
    minPullbackShare: 0.3,   // ... and gave back at least this share of the move away
    historyLookback: 120,    // candles checked for erratic spikes
    spikeRangeTypical: 2.5,  // wicky spike = range >= N typical ...
    spikeWickShare: 0.6,     // ... and mostly wick
    maxSpikes: 2,            // more wicky spikes than this in the history = erratic, reject
    extremeWickMaxTypical: 6, // earlier flush-extreme wicks are exempt only up to this size (v0.4)
    birthCandles: 5,         // a shock candle within this many candles of the trend's start counts as a spike (v0.4)
    messyOverlap: 0.6, messyProgress: 4, messyWick: 0.65, // v0.12.1 (STRK 8H at 61%; no labelled chart changes)   // reject thresholds (last 30 candles; overlap = average shared range)
    // v0.4 persistence (tuned on 12 exported charts, 10 Dec): see quality()
    persist: { minAge: 20, // v0.11.5 (owner, 22 Dec): 20 candles is enough for HH-HL-HH-HL (was 30)
                minSide: 0.65, minSlope: 0.85, youngNet: 5, youngEff: 0.35, youngSlope: 0.9, sideSinceStart: true },
    contextLowHHHL: true,  // v0.11.5 (owner, 22 Dec, STRK): context passes on Low → HH → rising HLs (Rulebook §4)
    pullbackStillRunning: true, // v0.11.6 (owner, 22 Dec, CARV 1H): going past the last swing mid-pullback just extends the pullback
    outsideBarSwing: true,      // v0.11.6 (owner, 22 Dec, CARV 4H): a candle that is both swing high and low keeps its bigger end
    fromTurn: true, turnMinCandles: 20, turnCyclesFull: false, // v0.12.0 (owner, 27 Dec): judge the trend from where it turned
    oneTfPick: true, // v0.12.0 (owner, 27 Dec, CC): one timeframe per coin and direction
    againstMaxRatio: 4, // v0.10.4: "against the X trend" warning only from higher TFs up to 4× the entry TF
  };
  // v0.3 — liquidity (R38, R40): flat candles (high = low) mean nobody is trading.
  // Low-TF entries are strict; 8H and above tolerate a little thin low-TF trading.
  const LIQ = {
    strict:  { m15: 0, m5: 2 },
    relaxed: { m15: 2, m5: 8 },
    relaxedFrom: 8 * 3600000, // entry TFs this long or longer use the relaxed limits
    n15: 96, n5: 200,         // candles checked (about a day of 15m, a page of 5m)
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
    { entry: "15m", backup: "30m",   context: "4H",     on: true,  lower: ["5m"] }, // v0.3: on by default (owner, 3 Dec)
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
  function swings(bars, typ, minPull = CFG.minPullbackCandles) {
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
    // Rulebook §5: a pullback (swing high -> swing low, in the long view) must take at least 2 candles
    // (minPull; 3 on the entry chart from v0.11.0, except the latest pullback, which stays at 2).
    // Shorter "pullbacks" (incl. one candle that is both the high and the low) are not swings: drop the pair.
    // A rally leg (low -> high) just needs two different candles.
    let seq = alt, changed = true;
    while (changed) {
      changed = false;
      for (let k = 1; k < seq.length; k++) {
        const a = seq[k - 1], b = seq[k];
        // pullback candles = candles after the high up to the low, plus the high's own candle if it is already red
        const pullCandles = a.type === "H" ? (b.i - a.i) + (bars[a.i].c < bars[a.i].o ? 1 : 0) : 0;
        const latest = a.type === "H" && !seq.slice(k).some((x) => x.type === "H");
        const need = latest ? Math.min(2, minPull) : minPull;
        if ((a.type === "H" && pullCandles < need) || (a.type === "L" && b.i - a.i < 1)) {
          // v0.11.6 (owner, 22 Dec, CARV 4H): one big candle can be both a swing high and a swing low. Dropping both
          // lost CARV's 18 Dec high (0.02162), so its lower high read as a higher high. Keep the end with the bigger
          // leg to its other neighbour and drop only the other one.
          const prevS = seq[k - 2], nextS = seq[k + 1];
          if (CFG.outsideBarSwing && a.i === b.i && prevS && nextS) {
            const legA = Math.abs(a.p - prevS.p), legB = Math.abs(b.p - nextS.p);
            seq = seq.filter((x) => x !== (legA < legB ? a : b));
          } else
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
  function structureLong(bars, sw, turn = -1) {
    const highs = sw.filter((s) => s.type === "H"), lows = sw.filter((s) => s.type === "L");
    if (lows.length < 2 || highs.length < 1) return { pass: false, detail: "Not enough confirmed swings yet" };
    const L2 = lows[lows.length - 1], L1 = lows[lows.length - 2];
    if (!(L2.p > L1.p)) return { pass: false, detail: `Latest swing ${w("low", "high")} ${P(L2.p)} is not ${w("higher", "lower")} than ${P(L1.p)} (${w("lower low", "higher high")})` };
    // a higher high: the highest point after L1 must exceed the highest swing high before L1
    const before = highs.filter((h) => h.i < L1.i);
    const afterL1 = bars.slice(L1.i + 1).filter((b) => b.closed);
    const highAfter = afterL1.length ? Math.max(...afterL1.map((b) => b.h)) : -Infinity;
    // v0.12.1 (owner, 27 Dec, STRK 8H/16H): if L1 is where the trend turned (or earlier), highs from before the turn
    // belong to the old move, not this trend: the first leg of a new trend doesn't have to beat them (Rulebook §5).
    if (before.length && !(CFG.structFromTurn && turn >= 0 && L1.i <= turn)) {
      const ref = before[before.length - 1].p;
      if (!(highAfter > ref)) return { pass: false, detail: `No ${w("higher high", "lower low")}: ${P(highAfter)} has not ${w("beaten", "broken below")} ${P(ref)}` };
    }
    // no closed candle has broken below the latest swing low since it formed
    const broken = bars.slice(L2.i + 1).some((b) => b.closed && b.l < L2.p);
    // v0.11.6 (owner, 22 Dec, CARV 1H short): if no new high has been made since L2, the pullback is still running and
    // L2 was only a pause in it. Going past L2 just extends the pullback; the trend only breaks past L1 (Rulebook §5).
    if (broken && CFG.pullbackStillRunning) {
      const legHigh = Math.max(...bars.slice(L1.i, L2.i + 1).map((b) => b.h));
      const after = bars.slice(L2.i + 1).filter((b) => b.closed);
      const newHigh = after.some((b) => b.h > legHigh), runLow = Math.min(...after.map((b) => b.l));
      if (!newHigh && runLow > L1.p) return { pass: true, detail: `${w("Higher low", "Lower high")} so far ${P(runLow)} ${w(">", "<")} ${P(L1.p)} (pullback still running), ${w("higher high", "lower low")} made`, L1, L2: { ...L2, p: runLow }, highs, lows };
    }
    if (broken) return { pass: false, detail: `Price closed a candle ${w("below the last higher low", "above the last lower high")} ${P(L2.p)}` };
    return { pass: true, detail: `${w("Higher low", "Lower high")} ${P(L2.p)} ${w(">", "<")} ${P(L1.p)}, ${w("higher high", "lower low")} made`, L1, L2, highs, lows };
  }

  // v0.11.5 (owner, 22 Dec, STRK 4H / Daily context; Rulebook §4 "Uptrend = Low → Higher High → Higher Low", §5 an
  // internal lower high inside the pullback is fine if no prior swing low breaks): the context TF passes when its
  // latest higher high (a swing high above the one before it) is followed only by RISING lows, all above the low that
  // started that higher high, with no closed candle below the latest low since. A slow bleed of lower lows still fails.
  function contextLowHHHL(bars, sw) {
    const highs = sw.filter((s) => s.type === "H");
    for (let k = highs.length - 1; k >= 1; k--) {
      const HH = highs[k];
      if (!(HH.p > highs[k - 1].p)) continue;
      const base = [...sw].reverse().find((s) => s.type === "L" && s.i < HH.i);
      const after = sw.filter((s) => s.type === "L" && s.i > HH.i);
      if (!base) return null;
      if (!after.length) continue; // v0.12.1: newest higher high has no pullback low yet: judge the one before it
      for (let j = 0; j < after.length; j++) if (!(after[j].p > (j ? after[j - 1].p : base.p))) return null;
      const L2 = after[after.length - 1];
      if (bars.slice(L2.i + 1).some((b) => b.closed && b.l < L2.p)) return null;
      return { pass: true, detail: `${w("Low", "High")} ${P(base.p)} → ${w("higher high", "lower low")} ${P(HH.p)} → ${w("higher low", "lower high")} ${P(after[0].p)}${after.length > 1 ? ` (then ${P(L2.p)})` : ""}`, L1: base, L2, highs, lows: sw.filter((s) => s.type === "L") };
    }
    return null;
  }

  // v0.12.1 (owner, 27 Dec, STRK 16H: "As long as there is a low then High then higher low its fine for a back up"):
  // the backup TF passes on its latest swing low → a swing high → a higher low (confirmed, or the pullback running
  // since that high staying above the low), with no closed candle below that low since. No need to beat older highs.
  function backupLowHighHL(bars, sw) {
    const lows = sw.filter((s) => s.type === "L"), highs = sw.filter((s) => s.type === "H");
    if (!lows.length || !highs.length) return null;
    const lastL = lows[lows.length - 1], lastH = highs[highs.length - 1];
    let L, H, HL;
    if (lastH.i > lastL.i) { // low → high, pullback running
      L = lastL; H = lastH;
      const after = bars.slice(H.i + 1).filter((b) => b.closed);
      if (!after.length) return null;
      HL = Math.min(...after.map((b) => b.l));
    } else { // low → high → confirmed higher low
      if (lows.length < 2) return null;
      L = lows[lows.length - 2]; H = [...highs].reverse().find((h) => h.i > L.i && h.i < lastL.i); HL = lastL.p;
      if (!H || bars.slice(lastL.i + 1).some((b) => b.closed && b.l < lastL.p)) return null;
    }
    if (!(HL > L.p)) return null;
    return { pass: true, detail: `${w("Low", "High")} ${P(L.p)} → ${w("high", "low")} ${P(H.p)} → ${w("higher low", "lower high")} ${P(HL)}${lastH.i > lastL.i ? " so far" : ""}`, L1: L, L2: { i: lastL.i, p: HL }, highs, lows };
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
    const sw = swings(closed, typ, opts.minPull);
    let turnS = -1;
    if (CFG.structFromTurn) {
      const cl = closed.map((b) => b.c), a10 = ema(cl, 10), a20 = ema(cl, 20), nn = closed.length - 1;
      let ag = 0; for (let i = nn; i >= 0 && a10[i] > a20[i]; i--) ag++;
      if (ag > 0) { const lw = sw.filter((x) => x.type === "L" && x.i <= nn - ag + 1); turnS = lw.length ? lw[lw.length - 1].i : -1; }
    }
    let st = structureLong(closed, sw, turnS);
    if (opts.context && !st.pass && CFG.contextLowHHHL) { const alt = contextLowHHHL(closed, sw); if (alt) st = alt; }
    if (opts.backup && !st.pass && CFG.backupLowHighHL) { const alt = backupLowHighHL(closed, sw); if (alt) st = alt; }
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
  // v0.3 alert window (owner R36, R44, R53, R32):
  //   starts at the first candle off a fresh extreme (the leg's new high, for longs),
  //   ends when the cradle has triggered and price has left the zone, when a big candle blows through
  //   the 20 EMA, or when price goes sideways around the zone without a new extreme (one cradle per leg).
  // sw = swings on the closed candles (indices match barsL, whose last candle may be forming).
  const ALERT_STAGES = ["Approaching", "In the zone", "Through the zone"];
  function stage(barsL, typ, sw) {
    const closes = barsL.map((b) => b.c), e10 = ema(closes, 10), e20 = ema(closes, 20);
    const n = barsL.length - 1, live = barsL[n];
    const near = e10[n], far = e20[n];
    let legT = null; // v0.10.2: time of the current leg's fresh extreme (for "trending as one")
    const out = (stage, detail, extra) => ({ stage, detail, near, far, legT, ...extra });
    if (!(near > far)) return out("Dropped", "EMAs crossed on the live candle");
    const blow = CFG.overshootTypical * typ;

    // the current leg: from the last confirmed swing low to its highest point
    // The leg must be a fresh extreme: its high beats the swing high before the swing low it started from.
    // If the latest swing low is the low of the current pullback itself (already confirmed), the leg is the
    // one before it, so try the last two swing lows before calling it sideways.
    const lows = (sw || []).filter((s) => s.type === "L" && s.i < n);
    const legFrom = (low) => {
      const from = low ? low.i + 1 : Math.max(0, n - 30);
      let h = from; for (let i = from; i <= n; i++) if (barsL[i].h >= barsL[h].h) h = i;
      const prev = low ? [...sw].reverse().find((s) => s.type === "H" && s.i < low.i) : null;
      return { h, prev, fresh: !prev || barsL[h].h > prev.p };
    };
    let leg = legFrom(lows[lows.length - 1]);
    if (!leg.fresh && lows.length >= 2) { const older = legFrom(lows[lows.length - 2]); if (older.fresh) leg = older; }
    const h = leg.h; legT = barsL[h].t;
    if (h === n) return out("Extended", `Live candle is making a new ${w("high", "low")}; waiting for the first pullback candle`);
    if (!leg.fresh) return out("Sideways", `No new ${w("high", "low")} since the last pullback (${P(barsL[h].h)} vs ${P(leg.prev.p)}): wait for the next leg`);

    // what has happened since the leg's extreme (closed candles only)
    let firstTouch = -1;
    for (let k = h + 1; k < n; k++) {
      const b = barsL[k];
      if (!b.closed) continue;
      if (b.l < e20[k] - blow) return out("Broken", `A candle blew through the 20 EMA (${w("low", "high")} ${P(b.l)}): setup broken`);
      if (firstTouch < 0 && b.l <= e10[k]) firstTouch = k;
      else if (firstTouch >= 0 && b.c > e10[k] + CFG.awayTypical * typ) return out("Left the zone", "The pullback already reached the zone and price has moved away again: too late, wait for the next leg");
    }
    let zoneFrom = firstTouch;
    // v0.12.1 (owner, 27 Dec, STRK 4H): a pullback that keeps easing deeper into the zone is still a pullback, not
    // sideways. Count the "around the zone" candles from the pullback's lowest low (highest high on a short) so far.
    if (CFG.zoneFromDeepest && firstTouch >= 0) { let d = firstTouch; for (let k = firstTouch; k < n; k++) if (barsL[k].closed && barsL[k].l < barsL[d].l - 0.1 * typ) d = k; /* clearly deeper, not an equal low */ zoneFrom = d; }
    const zoneCandles = firstTouch < 0 ? 0 : n - zoneFrom;
    if (zoneCandles > CFG.maxZoneCandles) return out("Sideways", `${zoneCandles} candles around the zone without a new ${w("high", "low")}: wait for the next leg`);

    // the live candle
    if (live.l < far - blow) return out("Broken", `Live candle has blown through the 20 EMA ${P(far)}`);
    if (live.h < far) return out("Dropped", "Whole candle is beyond the 20 EMA");
    if (live.l <= near) {
      // only a close past the 20 EMA counts as "through"; a wick poking past it is still touching the zone (R52, R56)
      if (live.c < far) return out("Through the zone", `Live candle is ${w("closing below", "closing above")} the 20 EMA ${P(far)} but still touching the zone`);
      return out("In the zone", `Live ${w("low", "high")} ${P(live.l)} is touching the zone (${zoneText(near, far)})`);
    }
    if (firstTouch >= 0) return out("Left the zone", "Price touched the zone earlier in this pullback and is moving away: too late");
    const dist = live.l - near;
    if (dist <= CFG.approachTypical * typ) return out("Approaching", `Pulling back from the fresh ${w("high", "low")} ${P(barsL[h].h)}; ${(dist / typ).toFixed(1)} typical candles ${w("above", "below")} the 10 EMA`, { dist });
    return out("Extended", `Pulling back but still ${(dist / typ).toFixed(1)} typical candles from the zone`, { dist });
  }

  // ---------- Quality grading (Rulebook §7) ----------
  function quality(closedL, sw, typ) {
    const closes = closedL.map((b) => b.c), e10 = ema(closes, 10), e20 = ema(closes, 20), n = closedL.length - 1;
    // trend segment: the last two-to-three cycles = from the third-last swing low (max 120 candles)
    const lowsQ = sw.filter((s) => s.type === "L");
    let start = lowsQ.length ? lowsQ[Math.max(0, lowsQ.length - 3)].i : n - 60;
    start = Math.min(n, Math.max(20, n - 120, start));
    // v0.11.3 (owner, 20 Dec, BAT 2H: "scan from the start of the trend"): with sideSinceStart on, overshoots are only
    // counted from the trend's start (the candle before the 10 EMA crossed the 20), so the dump BEFORE the trend
    // (reached once 3-candle pullbacks drop the small swings) isn't read as an overshooting return.
    let trendStartQ = -1;
    if (CFG.persist.sideSinceStart) {
      let ageQ = 0; for (let i = n; i >= 0 && e10[i] > e20[i]; i--) ageQ++;
      trendStartQ = n - ageQ;
    }
    // v0.12.0 (owner, 22/27 Dec, CARV: "Its from the red vertical line"): the trend starts where it TURNED — the last
    // swing low (swing high on a short) at or before the 10 EMA crossed the 20. With CFG.fromTurn on, cycles, erratic
    // candles, messiness and the "normal" candle size are all judged only from that point.
    let turn = -1;
    if (CFG.fromTurn) {
      let ageT = 0; for (let i = n; i >= 0 && e10[i] > e20[i]; i--) ageT++;
      const cross = n - ageT + 1;
      const before = (sw || []).filter((s) => s.type === "L" && s.i <= cross);
      turn = before.length ? before[before.length - 1].i : Math.max(0, cross - 1);
      start = CFG.turnCyclesFull ? Math.max(0, Math.min(n, turn)) : Math.max(start, Math.min(n, turn));
    }
    const seg = closedL.slice(start);
    const notes = [];
    // cycles: away -> return -> away
    // overshoots are counted per return (an event), not per candle
    // v0.3: a return only counts if price actually pulled back (dropped >= minPullbackTypical from the away high),
    // not EMAs drifting up into flat price (R51); and the next "away" must make a new high, so sideways
    // consolidation doesn't count as cycles.
    // legBase = the low the move away started from; a pullback must give back a real share of that move.
    let state = "seek", cycles = 0, overshoots = 0, flagged = false, awayHigh = -Infinity, retHigh = -Infinity, legBase = Infinity;
    for (let i = start; i <= n; i++) {
      const b = closedL[i];
      const away = b.c - e10[i] > CFG.awayTypical * typ;
      const touch = b.l <= e10[i] + 0.15 * typ;
      if (state !== "away") legBase = Math.min(legBase, b.l);
      if (state === "seek" && away) { state = "away"; awayHigh = b.h; }
      else if (state === "away") {
        awayHigh = Math.max(awayHigh, b.h);
        // v0.12.0: from the turn, the first leg can be the whole trend so far; measure the pullback against the leg
        // since the latest swing low instead, so a long first leg doesn't hide every return after it.
        let lb = legBase;
        if (CFG.turnCyclesFull && turn >= 0) { const sl = lowsQ.filter((x) => x.i < i && x.i >= start).pop(); if (sl) lb = Math.max(lb, sl.p); }
        const need = Math.max(CFG.minPullbackTypical * typ, CFG.minPullbackShare * (awayHigh - lb));
        if (touch && awayHigh - b.l >= need) { state = "returned"; flagged = false; retHigh = awayHigh; legBase = b.l; }
      } else if (state === "returned" && away && b.h > retHigh) { cycles++; state = "away"; awayHigh = b.h; }
      if (state === "returned" && !flagged && i >= trendStartQ && b.c < e20[i] - CFG.overshootTypical * typ) { overshoots++; flagged = true; }
    }
    // v0.3: erratic history (R50, R15) — shock candles or repeated wicky spikes anywhere in the recent history,
    // measured against that history's own typical candle so an old volatile spell isn't excused.
    const hist = closedL.slice(-CFG.historyLookback);
    const typH = Math.max(typ, median(hist.map((b) => b.h - b.l)));
    // v0.3.1 (owner, 5 Dec): a long wick AT the fresh extreme (the flush low on a short, the blow-off high on a long)
    // is the end of the move, not erratic history: the stop goes beyond the pullback, not behind that wick.
    // Exempt candles within 2 of the leg's extreme whose wick points mainly toward the extreme.
    // Wicks mid-trend or against the trend (BIRB, PIEVERSE-style) still count.
    // v0.4 (SUN 12H, 10 Dec): this applies at EVERY swing extreme in the trend (each flush low on a short),
    // not only the latest one.
    const h0 = closedL.length - hist.length;
    let ext = h0; for (let i = h0; i <= n; i++) if (closedL[i].h >= closedL[ext].h) ext = i;
    const swingHighs = (sw || []).filter((s) => s.type === "H").map((s) => s.i);
    const atExtreme = (i) => {
      const b = closedL[i], up = b.h - Math.max(b.o, b.c), down = Math.min(b.o, b.c) - b.l;
      if (up < 2 * down) return false;
      if (n - ext <= 40 && Math.abs(i - ext) <= 2) return true;                 // the current fresh extreme (v0.3.1)
      // earlier flush extremes, unless the candle is freakishly large (PIEVERSE-style spikes still count)
      return swingHighs.some((x) => Math.abs(i - x) <= 2) && b.h - b.l <= CFG.extremeWickMaxTypical * typH;
    };
    // v0.4 (SUN/TRX 12H): one wild candle as a new trend is born (the break that starts it) is not "erratic
    // history"; it counts as a spike. Repeated spikes (BIRB) still reject.
    let trendAge = 0; for (let i = n; i >= 0 && e10[i] > e20[i]; i--) trendAge++;
    const birthFrom = n - trendAge + 1, birthTo = birthFrom + CFG.birthCandles;
    // v0.6.1 (owner, 12 Dec, ZKC 12H): erratic candles only count INSIDE the trend being traded — after the swing
    // low (swing high on a short) that starts the current chain of higher lows (lower highs). Whatever happened
    // before, e.g. a pump that topped out and started the downtrend, doesn't count.
    const chainLows = (sw || []).filter((s) => s.type === "L");
    // v0.9.4 (owner, 16 Dec, TNSR 2H): a "higher" high within CFG.chainTolTypical of the one before is the same
    // level in a tidy sideways patch, not a break of the chain of lower highs.
    let c0 = chainLows.length - 1; while (c0 > 0 && chainLows[c0 - 1].p < chainLows[c0].p + CFG.chainTolTypical * typH) c0--;
    // v0.6.2 (owner, 13 Dec, HEI 8H): only forgive what came before once the trend has settled — at least
    // CFG.settledSwings more higher lows (lower highs on a short) after the chain's start. Otherwise look back 120.
    const settled = chainLows.length && chainLows.length - 1 - c0 >= CFG.settledSwings;
    // v0.12.0: never from before the turn; the ZKC rule (after the start of a settled chain of higher lows) still applies
    const chainFrom = settled ? Math.max(h0, chainLows[c0].i + 1) : h0;
    const trendFrom = turn >= 0 ? Math.max(turn + 1, settled ? chainFrom : 0) : chainFrom;
    // "Normal" for freak/wild checks = median of the last 120 candles, so a chaotic stretch can't hide itself
    // by inflating the recent typical size (HEI 8H: pump looked 3.7× recent but 5.6× normal).
    // v0.12.0: "normal" candle = the SMALLER of the trend's own median (since the turn) and the last 120's, so neither a
    // wild old spell (SAHARA 2D) nor a wild new trend (BAN 2H) can hide big candles by inflating "normal".
    const base120 = median(hist.map((b) => b.h - b.l));
    const base = turn >= 0 ? Math.min(base120, median(closedL.slice(Math.min(turn, n - CFG.turnMinCandles + 1)).map((b) => b.h - b.l))) : base120;
    let shock = null, freak = null, spikes = 0, wild = 0;
    for (let i = Math.max(trendFrom, n - CFG.wildLook + 1); i <= n; i++) if (closedL[i].h - closedL[i].l >= CFG.wildRangeTypical * base) wild++;
    for (let i = trendFrom; i <= n; i++) {
      const b = closedL[i];
      const r = b.h - b.l; if (!(r > 0)) continue;
      // Freak candle (any shape, HEI 8H / LUNA2 2H): huge and against the trend, or huge with the trend but given
      // straight back (a close back past its open within 2 candles). A big flush with the trend that holds is fine.
      if (r >= CFG.freakRangeTypical * base && Math.abs(b.c - b.o) >= 0.5 * r) { // big body (wicky ones: shock rules below)
        const against = b.c < b.o;
        let givenBack = false; for (let k = i + 1; k <= Math.min(n, i + 2); k++) if (closedL[k].c <= b.o) givenBack = true;
        if ((against || givenBack) && !(i >= birthFrom && i <= birthTo)) { freak = freak || b; continue; }
      }
      if (atExtreme(i)) continue;
      const wick = (r - Math.abs(b.c - b.o)) / r;
      if (r >= CFG.shockRangeTypical * typH && wick >= 0.5) { if (i >= birthFrom && i <= birthTo) spikes++; else shock = shock || b; }
      else if (r >= CFG.spikeRangeTypical * typH && wick >= CFG.spikeWickShare) spikes++;
    }
    // messy: EMA crossings, overlap with little progress, or wick-dominated candles over the last 30
    const lookN = turn >= 0 ? Math.min(30, Math.max(CFG.turnMinCandles, n - turn + 1)) : 30;
    const look = closedL.slice(-lookN), le10 = e10.slice(-lookN), le20 = e20.slice(-lookN);
    let crosses = 0; for (let i = 1; i < look.length; i++) if ((le10[i] > le20[i]) !== (le10[i - 1] > le20[i - 1])) crosses++;
    // overlap = how much of each pair of neighbouring candles' combined range they share (0 = stepping cleanly, 1 = same range)
    const ov = []; for (let i = 1; i < look.length; i++) { const a = look[i], p = look[i - 1], u = Math.max(a.h, p.h) - Math.min(a.l, p.l); ov.push(u > 0 ? Math.max(0, Math.min(a.h, p.h) - Math.max(a.l, p.l)) / u : 1); }
    const overlapShare = ov.reduce((s, x) => s + x, 0) / Math.max(1, ov.length);
    const wickShare = median(look.map((b) => { const r = b.h - b.l; return r > 0 ? (r - Math.abs(b.c - b.o)) / r : 1; }));
    const progress = (look[look.length - 1].c - look[0].c) / typ;
    const messyWhy = crosses >= 3 ? `EMAs crossed ${crosses} times in ${lookN} candles`
      : overlapShare > CFG.messyOverlap && progress < CFG.messyProgress ? `crowded, overlapping candles (${pct(overlapShare)} overlap) with little progress`
      : wickShare > CFG.messyWick ? `candles are mostly wick (median ${pct(wickShare)})` : "";
    const messy = !!messyWhy;

    // v0.4 (owner, 10 Dec; tuned on 12 exported charts): what separates his passes from his fails is a clear,
    // SUSTAINED direction, not candle shape. Passes: EMAs in trend order for 37–87 candles, 70–100% of the last 60
    // closes on the trend side of the 20 EMA, 20 EMA moving the trend's way on 90–100% of the last 30 candles.
    // Fails (sideways / not moving in and out / AVGO): 10–22 candles, 43–70%, 53–90%.
    const P = CFG.persist;
    let age = 0; for (let i = n; i >= 0 && e10[i] > e20[i]; i--) age++;
    // v0.10.4 (owner, 20 Dec, APT 2H): count closes on the trend side only since the trend began (EMAs in order),
    // not over a fixed 60 candles, so a sideways spell BEFORE a fresh clean trend doesn't hold it back.
    const w60 = Math.min(P.sideSinceStart ? Math.max(P.minAge, Math.min(60, age)) : 60, n), w30 = Math.min(30, n);
    let side = 0; for (let i = n - w60; i <= n; i++) if (closedL[i].c > e20[i]) side++;
    const side60 = side / (w60 + 1);
    let up = 0; for (let i = n - w30 + 1; i <= n; i++) if (e20[i] > e20[i - 1]) up++;
    const slope30 = up / w30;
    let path = 0; for (let i = n - w30 + 1; i <= n; i++) path += Math.abs(closedL[i].c - closedL[i - 1].c);
    const net30 = (closedL[n].c - closedL[n - w30].c) / typ, eff30 = path > 0 ? (closedL[n].c - closedL[n - w30].c) / path : 0;
    const established = age >= P.minAge && side60 >= P.minSide && slope30 >= P.minSlope;
    // a young trend (e.g. just after a break) only counts if its move so far is strong and clean
    const strongYoung = !established && net30 >= P.youngNet && eff30 >= P.youngEff && slope30 >= P.youngSlope;
    const persistNote = `trend ${age} candles old, ${pct(side60)} of closes on the trend side, 20 EMA steady ${pct(slope30)}`;

    let grade;
    if (wild >= CFG.wildCount) { grade = "Reject"; notes.push(`Erratic: wild swings — ${wild} candles ≥ ${CFG.wildRangeTypical}× normal size in the last ${CFG.wildLook}`); }
    else if (freak) { grade = "Reject"; notes.push(`Erratic: freak candle (range ${((freak.h - freak.l) / base).toFixed(1)}× normal, ${freak.c < freak.o ? "against the trend" : "given straight back"}) in the last ${n - trendFrom + 1} candles`); }
    else if (shock) { grade = "Reject"; notes.push(`Erratic: shock candle (range ${((shock.h - shock.l) / typH).toFixed(1)}× normal, mostly wick) within this trend (last ${n - trendFrom + 1} candles)`); }
    else if (spikes > CFG.maxSpikes) { grade = "Reject"; notes.push(`Erratic: ${spikes} big wicky spikes within this trend (last ${n - trendFrom + 1} candles)`); }
    else if (messy) { grade = "Reject"; notes.push(`Messy: ${messyWhy}`); }
    else if (!established && !strongYoung) { grade = "Reject"; notes.push(`No clear, sustained direction: ${persistNote}`); }
    else if (established && cycles >= 1 && overshoots === 0) { grade = "A-grade"; notes.push(`Clear, sustained trend: ${persistNote}; ${cycles} clean move-away / return cycle${cycles === 1 ? "" : "s"}`); }
    else {
      grade = "Be aware";
      notes.push(established ? `Sustained trend: ${persistNote}` : `Young trend with a strong, clean move (${net30.toFixed(1)} typical candles, ${pct(eff30)} efficient)`);
      notes.push(`${cycles} completed cycle${cycles === 1 ? "" : "s"}`);
      if (overshoots) notes.push(`${overshoots} return${overshoots === 1 ? "" : "s"} closed well past the 20 EMA (overshoot risk)`);
    }
    return { grade, cycles, overshoots, messy, shock: !!shock, spikes, overlapShare, wickShare, age, side60, slope30, net30, eff30, notes };
  }

  // ---------- Bonuses (Rulebook §10) ----------
  // Round number inside (or within half a typical candle of) the cradle zone. Round step = half the price's
  // leading power of ten: 0.9979 -> 0.05 (0.95, 1.00), 0.0500 -> 0.005, 77,000 -> 5,000.
  // Lowest low (long view) from the candle after the latest swing high (the leg's extreme) to the live candle.
  function pullbackExtreme(E, sw) {
    const hs = (sw || []).filter((x) => x.type === "H"), from = hs.length ? hs[hs.length - 1].i + 1 : E.length - 1;
    let lo = Infinity; for (let i = Math.min(from, E.length - 1); i < E.length; i++) lo = Math.min(lo, E[i].l);
    return Number.isFinite(lo) ? lo : undefined;
  }
  // v0.7.1 (owner, 14 Dec, JTO 2D): the level must be where the pullback turned. The stop goes beyond the pullback's
  // extreme, so a round number only counts if the pullback reached it (within 1 typical candle) and didn't trade
  // through it. A wick through it, or a level price never got to, doesn't count.
  // pbExtreme = the pullback's extreme in the long view (lowest low since the leg's high), or undefined.
  function roundNumberBonus(liveL, near, far, typ, mirrored, pbExtreme) {
    const real = (x) => (mirrored ? -x : x);
    const p = Math.abs(liveL.c), step = Math.pow(10, Math.floor(Math.log10(p))) * 0.5;
    const tol = 0.5 * CFG.roundTolTypical * typ;
    const a = Math.min(real(near), real(far)) - tol, b = Math.max(real(near), real(far)) + tol;
    let broken = null;
    for (let lvl = Math.ceil(a / step - 1e-9) * step; lvl <= b + 1e-12; lvl += step) {
      if (!(lvl > 0)) continue;
      const L = mirrored ? -lvl : lvl; // long view
      if (pbExtreme === undefined) return { met: true, detail: `Round number ${trim(lvl)} sits in the cradle zone` };
      if (L > pbExtreme + 1e-12) { broken = broken ?? { lvl, why: `the pullback's ${mirrored ? "high" : "low"} ${trim(real(pbExtreme))} went through it` }; continue; }
      if (pbExtreme - L > CFG.roundTolTypical * typ) { broken = broken ?? { lvl, why: `the pullback ${mirrored ? "topped" : "bottomed"} at ${trim(real(pbExtreme))} and never reached it` }; continue; }
      return { met: true, detail: `Round number ${trim(lvl)}: the pullback reached it and it held` };
    }
    if (broken !== null) return { met: false, detail: `Round number ${trim(broken.lvl)} doesn't count: ${broken.why}` };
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
    return evaluateBars(symbol, preset, raw);
  }
  // Same as evaluate, with the entry / backup / context candles already built (used by the backtest replay).
  function evaluateBars(symbol, preset, raw) {
    const res = { symbol, entry: preset.entry, backup: preset.backup, context: preset.context, checks: [], qualifies: false, alert: false, trending: false };
    if (raw.entry.length < 30) { res.reason = "Not enough entry history"; return res; }
    // direction from the entry TF's closed EMAs
    const ec = raw.entry.filter((b) => b.closed).map((b) => b.c);
    const e10 = ema(ec, 10), e20 = ema(ec, 20), last = ec.length - 1;
    const long = e10[last] > e20[last];
    res.direction = long ? "Long" : "Short";
    SHORT = !long;
    try { evaluateDirected(res, preset, raw, long); } finally { SHORT = false; }
    try { res.respect = zoneRespect(raw.entry.filter((b) => b.closed), long); } catch { /* not enough data */ }
    return res;
  }
  function evaluateDirected(res, preset, raw, long) {
    const M = (bars) => (long ? bars : mirror(bars));
    const E = M(raw.entry), B = M(raw.backup), C = M(raw.context);

    const te = trendCheck(E, { minPull: CFG.entryPullbackCandles }), tb = trendCheck(B, { backup: true }), tc = trendCheck(C, { context: true });
    te.checks.forEach((c) => res.checks.push({ tf: preset.entry, ...c }));
    tb.checks.forEach((c) => res.checks.push({ tf: preset.backup, ...c }));
    tc.checks.forEach((c) => res.checks.push({ tf: preset.context, ...c, name: "Context structure" }));
    res.trending = te.pass && tb.pass && tc.pass;
    res.entryTrend = te.pass; // the entry TF on its own is trending this way (used to flag lower-TF alerts that go against it)
    if (!res.trending) res.reason = res.checks.find((c) => !c.pass)?.detail;
    // Still grade the entry chart when the trend checks fail, so "Check any chart" can show the full picture.
    if (!te.typ) return res;

    const st = stage(E, te.typ, te.sw);
    res.stage = st.stage; res.stageDetail = st.detail; res.legT = st.legT;
    res.zone = { near: long ? st.near : -st.near, far: long ? st.far : -st.far };
    const liveE = E[E.length - 1];
    res.live = raw.entry[raw.entry.length - 1];
    res.nextClose = liveE.t + TF[preset.entry].ms;
    res.typical = te.typ;

    const q = quality(te.closed, te.sw, te.typ);
    res.grade = q.grade; res.qualityNotes = q.notes;
    res.persist = { age: q.age, side60: q.side60, slope30: q.slope30, cycles: q.cycles }; // for the quality score (v0.5.3)

    const bst = tb.typ ? stage(B, tb.typ, tb.sw) : { stage: "not enough history" };
    res.bonuses = {
      round: roundNumberBonus(liveE, st.near, st.far, te.typ, !long, pullbackExtreme(E, te.sw)),
      repeating: repeatingBonus(te.closed, te.sw),
      backupZone: { met: ALERT_STAGES.includes(bst.stage), detail: `${preset.backup}: ${bst.stage}` },
      buildUp: { met: false, pending: true, detail: "Checked after the scan" },
      marketAsOne: { met: false, pending: true, detail: "Checked after the scan" },
    };
    res.alert = res.trending && ALERT_STAGES.includes(st.stage) && q.grade !== "Reject";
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

  // v0.3 liquidity (R38, R40). bars5/bars15: parsed recent 5m and 15m candles (real prices).
  function liquidity(bars5, bars15, entryTf) {
    const lim = TF[entryTf].ms >= LIQ.relaxedFrom ? LIQ.relaxed : LIQ.strict;
    const flat = (bars, n) => bars.filter((b) => b.closed).slice(-n).filter((b) => !(b.h > b.l)).length;
    const c15 = bars15?.length ? flat(bars15, LIQ.n15) : null, c5 = bars5?.length ? flat(bars5, LIQ.n5) : null;
    if (c15 === null && c5 === null) return { pass: true, unknown: true, detail: "Low-TF data unavailable; liquidity not checked" };
    const ok15 = c15 === null || c15 <= lim.m15, ok5 = c5 === null || c5 <= lim.m5;
    const txt = `${c15 ?? "?"} flat 15m candles (max ${lim.m15}), ${c5 ?? "?"} flat 5m (max ${lim.m5})${lim === LIQ.relaxed ? `, relaxed for a ${entryTf} entry` : ""}`;
    return { pass: ok15 && ok5, detail: (ok15 && ok5 ? "Liquid: " : "Too thin: ") + txt };
  }

  // v0.10.2 (owner, 19 Dec): "market moving as one" = many coins TRENDING the same way at the same time — the same
  // setup on the same timeframe (usually lower–mid TFs, e.g. 19 and 30 Oct, 5 Dec), not the overall market direction.
  // Measured as: alerts on the same entry TF and direction whose current leg made its fresh low (short) / high (long)
  // within CFG.marketAsOneCandles candles of each other. Bonus only; never lets a setup through.
  function applyMarketAsOne(results) {
    const alerts = results.filter((r) => r.alert);
    const longs = alerts.filter((r) => r.direction === "Long").length, shorts = alerts.length - longs;
    const groups = [];
    for (const r of alerts) {
      const ext = r.direction === "Long" ? "high" : "low";
      if (!r.legT) { r.bonuses.marketAsOne = { met: false, detail: "No fresh leg to compare" }; continue; }
      const win = CFG.marketAsOneCandles * TF[r.entry].ms;
      const same = alerts.filter((o) => o !== r && o.symbol !== r.symbol && o.entry === r.entry && o.direction === r.direction && o.legT && Math.abs(o.legT - r.legT) <= win);
      const n = new Set(same.map((o) => o.symbol)).size, met = n + 1 >= CFG.marketAsOneMin;
      r.bonuses.marketAsOne = { met, others: n, detail: met
        ? `Trending as one: ${n} other coin${n === 1 ? "" : "s"} on the ${r.entry} made the same ${ext} within ${CFG.marketAsOneCandles} candles and ${n === 1 ? "is" : "are"} pulling back together`
        : `${n} other coin${n === 1 ? "" : "s"} on the ${r.entry} made the same ${ext} within ${CFG.marketAsOneCandles} candles (needs ${CFG.marketAsOneMin - 1})` };
      if (met) groups.push(`${r.entry} ${r.direction}`);
    }
    const counts = {}; for (const g of groups) counts[g] = (counts[g] || 0) + 1;
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    return { longs, shorts, groups: top.map(([k, v]) => ({ key: k, n: v })), dominant: null };
  }

  const BONUS_WEIGHT = { buildUp: 3, round: 2, marketAsOne: 1, repeating: 1, backupZone: 1 };
  function bonusScore(r) { return Object.entries(r.bonuses || {}).reduce((s, [k, v]) => s + (v.met ? BONUS_WEIGHT[k] || 0 : 0), 0); }
  // v0.5.3 (owner, 10 Dec): Approaching before Through the zone.
  const STAGE_ORDER = { "In the zone": 0, "Approaching": 1, "Through the zone": 2 };
  // v0.5.3 quality score (0–10 trend + bonuses): how sustained the trend is (age up to 100 candles, closes on the
  // trend side, steady 20 EMA), clean cycles (up to 3), plus the weighted bonus factors (up to 8).
  function trendScore(r) {
    const p = r.persist; if (!p) return 0;
    return 3 * Math.min(1, p.age / 100) + 2.5 * p.side60 + 2.5 * p.slope30 + 2 * Math.min(3, p.cycles) / 3;
  }
  function qualityScore(r) { return trendScore(r) + bonusScore(r); }
  // Order (owner, 10 Dec): A-grade first; alerts against a higher-TF trend last (v0.3.2); higher TF first
  // (16H/2D no longer pushed down, v0.5.3); stage; then the quality score.
  function sortAlerts(a, b) {
    return (a.grade === "A-grade" ? 0 : 1) - (b.grade === "A-grade" ? 0 : 1) || (a.against ? 1 : 0) - (b.against ? 1 : 0)
      || TF[a.entry].ms - TF[b.entry].ms // v0.9.8 (owner, 18 Dec): smaller timeframes first
      || (STAGE_ORDER[a.stage] ?? 9) - (STAGE_ORDER[b.stage] ?? 9) || qualityScore(b) - qualityScore(a);
  }
  // results = every preset's result for ONE symbol. Marks alerts that go against a higher entry TF trending the other way.
  // v0.9 (owner, 16 Dec, ARX/RE 2H → 4H): "whatever TF has the cleaner structure, with price coming into and out
  // of the cradle zone and bouncing off it, is the time frame." Measured on the entry TF's own candles in the trend
  // (EMAs in order, last ≤ 40 candles): a candle whose wick reaches the zone (within 0.15 typical of the 10 EMA) and
  // closes back on the trend side of the 10 EMA = rejected (respected); closing inside the zone = not; closing
  // through the 20 EMA = the zone failed, counted twice. Score = (rejected + 1) / (touches + through + 2), so a
  // few lucky touches can't win.
  function zoneRespect(closed, long, maxN = CFG.respectWindow) {
    const C = long ? closed : mirror(closed), n = C.length - 1;
    if (n < 30) return null;
    const cl = C.map((b) => b.c), e10 = ema(cl, 10), e20 = ema(cl, 20), typ = typicalRange(C);
    let age = 0; for (let i = n; i >= 0 && e10[i] > e20[i]; i--) age++;
    const from = Math.max(20, n - Math.min(age, maxN) + 1), N = n - from + 1;
    let touches = 0, rejected = 0, inside = 0, through = 0;
    for (let i = from; i <= n; i++) {
      if (!(C[i].l <= e10[i] + 0.15 * typ)) continue;
      touches++;
      if (C[i].c >= e10[i]) rejected++; else if (C[i].c >= e20[i]) inside++; else through++;
    }
    return { candles: N, touches, rejected, inside, through, score: +((rejected + 1) / (touches + through + 2)).toFixed(3) };
  }
  // Flag an alert when another scanned timeframe of the same coin and direction respects the zone clearly better.
  // Candidates must pass the same rules as any alert: entry, backup AND context trends all confirming (owner, 16 Dec:
  // "if it doesn't [have 8H backup and Daily context], it's not abiding by the rules") — so the other timeframe must be a
  // full alert itself (trend, backup, context, grade, stage, quality checks), plus ≥ respectMinTouches.
  function markCleanerTf(results) {
    for (const r of results) {
      if (!r.alert) continue;
      // "off by only a little bit": compare timeframes within 2× either way (2H ↔ 1H, 3H, 4H)
      const ms = TF[r.entry].ms;
      const peers = results.filter((o) => o.direction === r.direction && o.respect && TF[o.entry].ms <= ms * 2 && TF[o.entry].ms >= ms / 2);
      r.respectAll = peers.sort((a, b) => TF[a.entry].ms - TF[b.entry].ms)
        .map((o) => ({ tf: o.entry, ...o.respect, eligible: !!o.alert && o.respect.touches >= CFG.respectMinTouches, contextOk: !!o.trending, isAlert: !!o.alert, ownTrend: !!o.entryTrend, stage: o.stage || null, grade: o.grade || null }));
      const mine = r.respect;
      const best = r.respectAll.filter((x) => x.eligible).sort((a, b) => b.score - a.score)[0];
      // v0.9.10 (owner, 18 Dec, ZEC 6H → 8H, 0.593 vs 0.667): switching between two VALID alerts uses a smaller
      // margin (respectMarginSwitch) — you still see the setup, just on the cleaner TF. Hiding (below) keeps the
      // bigger margin, since a 0.05 margin would have hidden ZEC 6H on 16 Dec, which the owner marked Valid.
      r.cleaner = mine && best && best.tf !== r.entry && best.score >= mine.score + CFG.respectMarginSwitch ? best : null;
      // v0.9.2 (owner, 16 Dec: "yeah hide them. Its just noise"): a nearby timeframe with its own trend in place
      // respects the zone clearly better but isn't a full alert by the rules → this alert is marked to be hidden.
      const rival = r.cleaner ? null : r.respectAll
        .filter((x) => x.tf !== r.entry && !x.isAlert && x.ownTrend && x.touches >= CFG.respectMinTouches && mine && x.score >= mine.score + CFG.respectMargin)
        .sort((a, b) => b.score - a.score)[0];
      r.weaker = rival || null;
    }
    // v0.12.0 (owner, 27 Dec, CC: 4H said "listed on the 8H", 6H said "listed on the 8H", but the 8H itself wasn't
    // listed): pick ONE timeframe per coin and direction and stick with it. Alerts on neighbouring timeframes (each
    // within 2× of the next) form one group; the shown timeframe is the one that respects the zone best (ties → the
    // smaller TF), and every other alert in the group is listed on it.
    if (!CFG.oneTfPick) return;
    for (const dir of ["Long", "Short"]) {
      const al = results.filter((r) => r.alert && r.direction === dir && !r.weaker && r.respect).sort((a, b) => TF[a.entry].ms - TF[b.entry].ms);
      const groups = []; for (const r of al) { const g = groups[groups.length - 1]; if (g && TF[r.entry].ms <= TF[g[g.length - 1].entry].ms * 2) g.push(r); else groups.push([r]); }
      for (const g of groups) {
        const el = g.filter((r) => r.respect.touches >= CFG.respectMinTouches);
        if (g.length < 2 || !el.length) { for (const r of g) r.cleaner = null; continue; }
        const win = el.reduce((b, r) => (r.respect.score > b.respect.score ? r : b));
        for (const r of g) r.cleaner = r === win ? null : { tf: win.entry, ...win.respect, eligible: true, contextOk: !!win.trending, isAlert: true, ownTrend: !!win.entryTrend, stage: win.stage || null, grade: win.grade || null };
      }
    }
  }
  function markAgainst(results) {
    for (const r of results) {
      if (!r.alert) continue;
      // v0.10.4 (owner, 20 Dec: "the 2d against the 1h or 2h is too far away anyway. Even against the daily a lot of the
      // time"): only an opposite trend on a NEARBY higher TF (up to againstMaxRatio × the entry TF, e.g. 2H ↔ 8H) counts.
      const opp = results.filter((o) => o.entryTrend && o.direction && o.direction !== r.direction && TF[o.entry].ms > TF[r.entry].ms
          && TF[o.entry].ms <= TF[r.entry].ms * CFG.againstMaxRatio)
        .sort((x, y) => TF[x.entry].ms - TF[y.entry].ms)[0];
      r.against = opp ? `${opp.entry} ${opp.direction.toLowerCase()}` : null;
    }
  }

  // Detail text is written for longs; while evaluating a short, prices are un-mirrored and words swapped.
  let SHORT = false;
  const w = (longWord, shortWord) => (SHORT ? shortWord : longWord);
  const P = (x) => fmt(SHORT ? -x : x);
  function zoneText(near, far) { const a = SHORT ? -near : near, b = SHORT ? -far : far; return `${fmt(Math.min(a, b))}–${fmt(Math.max(a, b))}`; }
  function fmt(x) { if (!Number.isFinite(x)) return String(x); const a = Math.abs(x); return (a >= 100 ? x.toFixed(2) : a >= 1 ? x.toFixed(4) : x.toPrecision(5)).replace(/^-/, "−"); }
  function trim(x) { return Number(x.toPrecision(8)).toString(); }
  function pct(x) { return `${Math.round(x * 100)}%`; }

  const API = { CFG, LIQ, ALERT_STAGES, liquidity, TF, PRESETS, FETCH_LIMIT, nativeNeeds, parseBybit, aggregate, barsFor, mirror, ema, macdLine, median, typicalRange, swings, structureLong, convergenceLong, trendCheck, stage, quality, roundNumberBonus, pullbackExtreme, repeatingBonus, buildUpLong, evaluate, evaluateBars, evaluateBuildUp, zoneRespect, markCleanerTf, applyMarketAsOne, bonusScore, trendScore, qualityScore, sortAlerts, markAgainst };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.GPEngine = API;
})(typeof self !== "undefined" ? self : this);
