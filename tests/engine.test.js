/* Taurian Trader — rule tests. Run: node tests/engine.test.js
 * Synthetic charts shaped like the owner's examples (Screenshot log R31–R56). */
"use strict";
const G = require("../engine.js");
// v0.11.0: these examples were checked by the owner under the 2-candle entry rule; the 3-candle rule is tested separately.
G.CFG.entryPullbackCandles = 2;
let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; console.log("  ok  " + name); } catch (e) { fail++; console.log("  FAIL " + name + "\n       " + e.message); } }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg || ""} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }
function ok(c, msg) { if (!c) throw new Error(msg || "expected true"); }

const H = 3600000;
// Candles from a list of closes: open = previous close, small wicks.
function candles(closes, { wick = 0.15, start = 0, step = 4 * H, live = true } = {}) {
  const out = []; let prev = closes[0];
  closes.forEach((c, i) => { const o = prev; out.push({ t: start + i * step, o, c, h: Math.max(o, c) + wick, l: Math.min(o, c) - wick, closed: true }); prev = c; });
  if (live) out[out.length - 1].closed = false;
  return out;
}
// Clean uptrend: `cycles` x (up `up` candles, down `down` candles), from price 100.
function trend({ cycles = 7, up = 7, down = 4, upStep = 1, downStep = 0.9 } = {}) {
  const cl = []; let p = 100;
  for (let i = 0; i < 40; i++) { p += 0.4; cl.push(p); } // steady base so EMAs are seeded
  for (let k = 0; k < cycles; k++) { for (let i = 0; i < up; i++) { p += upStep; cl.push(p); } for (let i = 0; i < down; i++) { p -= downStep; cl.push(p); } }
  return cl;
}
// Trend ending at the top of a leg (so tails can be appended).
function trendToTop(opts) { const cl = trend(opts); const down = (opts && opts.down) || 4; return cl.slice(0, cl.length - down); }
function run(closes, extra) {
  const bars = candles(closes, extra);
  const closed = bars.filter((b) => b.closed), typ = G.typicalRange(closed), sw = G.swings(closed, typ);
  return { bars, typ, sw, st: G.stage(bars, typ, sw), q: G.quality(closed, sw, typ) };
}
const last = (a) => a[a.length - 1];

console.log("Alert window");
t("first candles off a fresh high, before touching the zone → Approaching", () => {
  const cl = trendToTop(); let p = last(cl); cl.push(p -= 0.9, p -= 0.9);
  const r = run(cl); eq(r.st.stage, "Approaching", r.st.detail);
});
t("pullback touching the zone → In the zone", () => {
  const cl = trendToTop(); let p = last(cl); for (let i = 0; i < 4; i++) cl.push(p -= 0.9);
  const r = run(cl); eq(r.st.stage, "In the zone", r.st.detail);
});
t("live candle making a new high → Extended (not yet)", () => {
  const cl = trendToTop(); cl.push(last(cl) + 1);
  const r = run(cl); eq(r.st.stage, "Extended", r.st.detail);
});
t("after the zone was touched, price moves away again → Left the zone (too late, R31/R36)", () => {
  const cl = trendToTop(); let p = last(cl); for (let i = 0; i < 4; i++) cl.push(p -= 0.9);
  cl.push(p += 1.4, p += 1.2, p += 0.2);
  const r = run(cl); eq(r.st.stage, "Left the zone", r.st.detail);
  ok(!G.ALERT_STAGES.includes(r.st.stage));
});
t("a big candle blowing through the 20 EMA ends the alert → Broken (R44)", () => {
  const cl = trendToTop(); let p = last(cl); for (let i = 0; i < 3; i++) cl.push(p -= 0.9);
  const bars = candles(cl.concat([p - 0.2, p - 0.3]));
  const k = bars.length - 2; bars[k].l -= 8; // long wick far past the 20 EMA, closed back up
  const closed = bars.filter((b) => b.closed), typ = G.typicalRange(closed), sw = G.swings(closed, typ);
  eq(G.stage(bars, typ, sw).stage, "Broken");
});
t("wick poking past the 20 EMA but closing in the zone → In the zone, not Through (R52/R56)", () => {
  const cl = trendToTop(); let p = last(cl); for (let i = 0; i < 4; i++) cl.push(p -= 0.9);
  const bars = candles(cl); const live = bars[bars.length - 1];
  const closes = bars.map((b) => b.c), e20 = G.ema(closes, 20), e10 = G.ema(closes, 10), n = bars.length - 1;
  live.l = e20[n] - 0.3; live.c = (e10[n] + e20[n]) / 2; live.o = Math.max(live.o, live.c);
  const closed = bars.filter((b) => b.closed), typ = G.typicalRange(closed), sw = G.swings(closed, typ);
  eq(G.stage(bars, typ, sw).stage, "In the zone");
});
t("price chopping around the zone with no new high → Sideways, wait (R32/R37/R49)", () => {
  const cl = trendToTop(); let p = last(cl); for (let i = 0; i < 4; i++) cl.push(p -= 0.9);
  for (let i = 0; i < 9; i++) cl.push(p += (i % 2 ? 0.3 : -0.3));
  const r = run(cl); eq(r.st.stage, "Sideways", r.st.detail);
});
t("a few small candles settling along the zone are still In the zone (R29)", () => {
  const cl = trendToTop(); let p = last(cl); for (let i = 0; i < 4; i++) cl.push(p -= 0.9);
  cl.push(p += 0.1, p -= 0.1, p += 0.05);
  const r = run(cl); ok(["In the zone", "Through the zone"].includes(r.st.stage), r.st.stage + ": " + r.st.detail);
});
t("shorts are mirrored: a clean downtrend pulling back up → Approaching", () => {
  const cl = trendToTop(); let p = last(cl); cl.push(p -= 0.9, p -= 0.9);
  const bars = G.mirror(candles(cl.map((x) => 400 - x)));
  const closed = bars.filter((b) => b.closed), typ = G.typicalRange(closed), sw = G.swings(closed, typ);
  eq(G.stage(bars, typ, sw).stage, "Approaching");
});

console.log("Price-action quality");
t("clean repeating cycles → A-grade", () => {
  const cl = trendToTop(); let p = last(cl); for (let i = 0; i < 4; i++) cl.push(p -= 0.9);
  const r = run(cl); eq(r.q.grade, "A-grade", r.q.notes.join("; "));
});
t("same trend with repeated wicky spikes in its history → Reject, erratic (R50)", () => {
  const cl = trendToTop(); let p = last(cl); for (let i = 0; i < 4; i++) cl.push(p -= 0.9);
  const bars = candles(cl);
  [30, 45, 60, 75].forEach((i) => { bars[bars.length - i].h += 4; bars[bars.length - i].l -= 1; });
  const closed = bars.filter((b) => b.closed), typ = G.typicalRange(closed), sw = G.swings(closed, typ);
  eq(G.quality(closed, sw, typ).grade, "Reject");
});
t("one huge shock candle in the history → Reject (R15)", () => {
  const cl = trendToTop(); let p = last(cl); for (let i = 0; i < 4; i++) cl.push(p -= 0.9);
  const bars = candles(cl); bars[bars.length - 50].h += 12;
  const closed = bars.filter((b) => b.closed), typ = G.typicalRange(closed), sw = G.swings(closed, typ);
  eq(G.quality(closed, sw, typ).grade, "Reject");
});
// Flush + long wick at the fresh extreme, then a bounce toward the zone (5 Dec alt flush: DOS, 2Z, COW, OPN, NEWT, RED…)
function flushChart(wickDown = 0.5) {
  const bars = candles(trendToTop({ cycles: 6 }), { live: false });
  const add = (o, c, h, l) => bars.push({ t: bars.length * 4 * H, o, c, h, l, closed: true });
  let x = bars[bars.length - 1].c;
  for (let i = 0; i < 4; i++) { add(x, x + 1.2, x + 1.35, x - 0.15); x += 1.2; }
  add(x, x + 9, x + 9.2, x - 0.1); x += 9;
  add(x, x + 1, x + 8, x - wickDown); x += 1;
  add(x, x - 1.5, x + 0.3, x - 1.7); x -= 1.5; add(x, x - 2, x + 0.2, x - 2.2); x -= 2; add(x, x - 1.5, x + 0.2, x - 1.6);
  bars[bars.length - 1].closed = false;
  const closed = bars.filter((b) => b.closed), typ = G.typicalRange(closed), sw = G.swings(closed, typ);
  return { q: G.quality(closed, sw, typ), st: G.stage(bars, typ, sw) };
}
t("long wick at the fresh extreme is not erratic → not rejected (owner, 5 Dec)", () => {
  const r = flushChart(); ok(r.q.grade !== "Reject", r.q.notes.join("; ")); eq(r.st.stage, "Approaching", r.st.detail);
});
t("a wild candle at the extreme with big wicks both ways still rejects (PIEVERSE R15)", () => {
  eq(flushChart(7).q.grade, "Reject");
});
t("wick-dominated candles → not A-grade (R35/R55)", () => {
  const cl = trendToTop(); let p = last(cl); for (let i = 0; i < 4; i++) cl.push(p -= 0.9);
  const r = run(cl, { wick: 1.6 }); ok(r.q.grade !== "A-grade", r.q.grade + ": " + r.q.notes.join("; "));
});
t("flat drift where the EMAs catch up is not a pullback cycle (R51)", () => {
  const cl = []; let p = 100;
  for (let i = 0; i < 40; i++) cl.push(p += 0.4);
  for (let k = 0; k < 4; k++) { for (let i = 0; i < 5; i++) cl.push(p += 1.2); for (let i = 0; i < 10; i++) cl.push(p += (i % 2 ? 0.05 : -0.05)); }
  const r = run(cl); ok(r.q.cycles < 2, `counted ${r.q.cycles} cycles`); ok(r.q.grade !== "A-grade");
});

console.log("MACD");
t("higher high with a weaker MACD → divergent, fails (R33)", () => {
  const cl = trendToTop({ cycles: 5, up: 7, upStep: 1.5 }); let p = last(cl);
  for (let i = 0; i < 5; i++) cl.push(p -= 1.2);
  for (let i = 0; i < 12; i++) cl.push(p += 0.45); // slow grind to a marginal higher high
  for (let i = 0; i < 3; i++) cl.push(p -= 0.6);
  const bars = candles(cl, { live: false });
  const typ = G.typicalRange(bars), sw = G.swings(bars, typ);
  const cv = G.convergenceLong(bars, sw, G.macdLine(bars.map((b) => b.c)));
  eq(cv.pass, false, cv.detail);
});
t("clean trend whose latest leg is a bit stronger → MACD convergent", () => {
  // v0.10.3: no MACD allowance any more. A perfectly repeating synthetic zigzag gives equal MACD peaks (a tie at
  // the 4th decimal either way), so the test trend's last leg pushes a little harder, as real convergent trends do.
  const cl = trend(); let p = last(cl); for (let i = 0; i < 7; i++) cl.push(p += 1.3);
  const bars = candles(cl, { live: false });
  const typ = G.typicalRange(bars), sw = G.swings(bars, typ);
  eq(G.convergenceLong(bars, sw, G.macdLine(bars.map((b) => b.c))).pass, true);
});

t("v0.10.3: a MACD high only 1% lower than the previous one is divergent (no allowance)", () => {
  eq(G.CFG.macdTolerance, 0);
});

console.log("Liquidity");
const flatBars = (n, flat, step) => Array.from({ length: n }, (_, i) => ({ t: i * step, o: 1, c: 1, h: i >= n - flat ? 1 : 1.01, l: 1, closed: true }));
t("15m entry: one flat 15m candle → too thin (R38)", () => eq(G.liquidity(flatBars(200, 0, 3e5), flatBars(100, 1, 9e5), "15m").pass, false));
t("1H entry: 2 flat 5m candles, no flat 15m → ok", () => eq(G.liquidity(flatBars(200, 2, 3e5), flatBars(100, 0, 9e5), "1H").pass, true));
t("1H entry: 3 flat 5m candles → too thin", () => eq(G.liquidity(flatBars(200, 3, 3e5), flatBars(100, 0, 9e5), "1H").pass, false));
t("Daily entry tolerates a little thin low-TF trading (R40)", () => eq(G.liquidity(flatBars(200, 5, 3e5), flatBars(100, 2, 9e5), "Daily").pass, true));

console.log("Timeframes");
t("15m is switched on by default", () => eq(G.PRESETS.find((p) => p.entry === "15m").on, true));
t("smaller timeframes sort first (owner, 18 Dec): 16H before Daily", () => {
  const a = { entry: "16H", grade: "A-grade", stage: "In the zone", bonuses: {} }, b = { entry: "Daily", grade: "A-grade", stage: "Approaching", bonuses: {} };
  eq([a, b].sort(G.sortAlerts)[0].entry, "16H");
});
t("v0.12.0 one timeframe per coin (owner, 27 Dec, CC): 4H, 6H, 8H alerts all point to the single best one, which is shown", () => {
  const mk = (entry, score) => ({ entry, direction: "Long", alert: true, entryTrend: true, trending: true, grade: "A-grade", stage: "Approaching", respect: { score, touches: 12 } });
  const res = [mk("4H", 0.6), mk("6H", 0.68), mk("8H", 0.7), mk("12H", 0.66)];
  G.markCleanerTf(res);
  eq(res[2].cleaner, null); eq(res[0].cleaner.tf, "8H"); eq(res[1].cleaner.tf, "8H"); eq(res[3].cleaner.tf, "8H");
  const far = [mk("30m", 0.5), mk("4H", 0.9)]; G.markCleanerTf(far); eq(far[0].cleaner, null); // not neighbours: both stay
});
t("1H long against a trending 4H short is flagged and sorted after a same-grade alert (EDGE, 10 Dec)", () => {
  const mk = (entry, direction, alert) => ({ entry, direction, alert, entryTrend: true, grade: "A-grade", stage: "In the zone", bonuses: {} });
  const res = [mk("1H", "Long", true), mk("4H", "Short", false), mk("2H", "Short", true)];
  G.markAgainst(res);
  eq(res[0].against, "2H short"); eq(res[2].against, null);
  eq([res[0], res[2]].sort(G.sortAlerts)[0].entry, "2H");
});
t("no 'against' warning from a far-off higher TF: 2H long vs 2D/Daily short (owner, 20 Dec, APT)", () => {
  const mk = (entry, direction, alert) => ({ entry, direction, alert, entryTrend: true, grade: "A-grade", stage: "In the zone", bonuses: {} });
  const res = [mk("2H", "Long", true), mk("2D", "Short", false), mk("Daily", "Short", false)];
  G.markAgainst(res); eq(res[0].against, null);
  const res2 = [mk("2H", "Long", true), mk("8H", "Short", false), mk("2D", "Short", false)];
  G.markAgainst(res2); eq(res2[0].against, "8H short");
});
t("sort order: Approaching before Through the zone; 16H/2D not pushed down; quality breaks ties (owner, 10 Dec)", () => {
  const mk = (entry, stage, age, cycles) => ({ entry, stage, grade: "A-grade", bonuses: {}, persist: { age, side60: 0.9, slope30: 0.9, cycles } });
  eq([mk("4H", "Through the zone", 80, 2), mk("4H", "Approaching", 80, 2)].sort(G.sortAlerts)[0].stage, "Approaching");
  eq([mk("4H", "In the zone", 80, 2), mk("2D", "In the zone", 40, 1)].sort(G.sortAlerts)[0].entry, "4H");
  eq([mk("16H", "In the zone", 30, 1), mk("12H", "In the zone", 90, 3)].sort(G.sortAlerts)[0].entry, "12H");
  const s = [mk("12H", "In the zone", 35, 1), mk("12H", "In the zone", 95, 3)].sort(G.sortAlerts);
  eq(s[0].persist.age, 95);
});
t("2D/4D aggregation still excludes incomplete buckets", () => {
  const D = 864e5, base = Array.from({ length: 10 }, (_, i) => ({ t: i * D, o: 1, h: 2, l: 0.5, c: 1.5, closed: true }));
  const agg = G.aggregate(base, D, 2 * D, 10 * D); eq(agg.length, 5); ok(agg.every((b) => b.closed));
});

console.log("Cleaner timeframe flag (owner, 16 Dec: ARX/RE 2H vs 4H; same rules apply to the cleaner TF)");
{
  const fs = require("fs"), path = require("path");
  const IVMS = { "5": 3e5, "15": 9e5, "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, D: 864e5, W: 6048e5 };
  const run = (file) => {
    const d = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", file)));
    const native = {}; for (const iv in d.bybitRows) if (IVMS[iv]) native[iv] = G.parseBybit(d.bybitRows[iv], IVMS[iv], d.now);
    const all = G.PRESETS.filter((p) => ["1H", "2H", "3H", "4H", "6H", "8H"].includes(p.entry)).map((p) => G.evaluate(d.symbol, p, { native, now: d.now }));
    G.markCleanerTf(all); return all.find((r) => r.entry === "2H");
  };
  for (const f of ["ARXUSDT_2H_2026-12-16-12-11.json", "REUSDT_2H_2026-12-16-12-11.json"]) {
    t(`${f.split("_")[0]} 4H respects the zone best, but no flag: its Daily context isn't confirming (same rules apply)`, () => {
      const r = run(f); eq(r.alert, true);
      const four = r.respectAll.find((x) => x.tf === "4H"), best = [...r.respectAll].sort((a, b) => b.score - a.score)[0];
      eq(best.tf, "4H"); eq(four.through, 0); ok(r.respect.through > 0, "2H had closes through the 20 EMA");
      eq(four.contextOk, false); eq(four.eligible, false);
      if (f.startsWith("RE")) {
        // v0.11.5 (min trend age 20): RE 3H is now a full A-grade alert and respects the zone better, so 2H points to 3H
        eq(r.cleaner && r.cleaner.tf, "3H"); eq(r.weaker, null);
      } else {
        eq(r.cleaner, null);
        eq(r.weaker && r.weaker.tf, "4H"); // v0.9.2: hidden from the list (owner: "yeah hide them. Its just noise")
      }
      ok(r.respectAll.every((x) => ["1H", "2H", "3H", "4H"].includes(x.tf)), "only nearby timeframes compared");
    });
  }
  t("flag only: grade and alert are not changed by it", () => {
    const mk = (entry, score, touches) => ({ entry, direction: "Short", alert: entry === "2H", entryTrend: true, trending: true, grade: "A-grade", respect: { score, touches, rejected: touches, inside: 0, through: 0 } });
    const res = [mk("2H", 0.6, 20), mk("4H", 0.9, 4)]; G.markCleanerTf(res);
    eq(res[0].cleaner, null); // 4H has too few touches to count
    res[1].respect.touches = 12; res[1].alert = true; G.markCleanerTf(res); eq(res[0].cleaner.tf, "4H"); eq(res[0].grade, "A-grade"); eq(res[0].alert, true);
    res[1].alert = false; G.markCleanerTf(res); eq(res[0].cleaner, null); // 4H not a full alert by your rules: no flag
    eq(res[0].weaker.tf, "4H"); eq(res[0].alert, true); // …so the 2H is marked to hide (engine never deletes it)
    res[1].entryTrend = false; G.markCleanerTf(res); eq(res[0].weaker, null); // 4H's own trend broken: nothing to hide for
  });
}

console.log("Owner's good-trend examples (16 Dec, as-of exports)");
{
  const fs = require("fs"), path = require("path");
  const IVMS = { "5": 3e5, "15": 9e5, "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, D: 864e5, W: 6048e5 };
  const ev = (file) => { const d = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", file))); const native = {}; for (const iv in d.bybitRows) if (IVMS[iv]) native[iv] = G.parseBybit(d.bybitRows[iv], IVMS[iv], d.now); return G.evaluate(d.symbol, G.PRESETS.find((p) => p.entry === d.entry), { native, now: d.now }); };
  t("TNSR 2H (19 Oct): near-equal highs in a tidy sideways patch don't restart the trend, so the 12 Oct top spike is ignored → A-grade", () => {
    const r = ev("TNSRUSDT_2H_asof_2026-10-19-13-00.json"); eq(r.grade, "A-grade"); eq(r.alert, true);
  });
  t("v0.11.3 BAT 2H & APT 2H (owner Valid, 20 Dec): A-grade with 3-candle entry pullbacks when counted from the trend start; Be aware the old way", () => {
    G.CFG.entryPullbackCandles = 3;
    try {
      eq(G.CFG.persist.sideSinceStart, true);
      eq(ev("BATUSDT_2H_2026-12-19-22-31.json").grade, "A-grade"); eq(ev("APTUSDT_2H_2026-12-19-19-27.json").grade, "A-grade");
      G.CFG.persist.sideSinceStart = false; G.CFG.fromTurn = false;
      eq(ev("BATUSDT_2H_2026-12-19-22-31.json").grade, "Be aware"); eq(ev("APTUSDT_2H_2026-12-19-19-27.json").grade, "Be aware");
    } finally { G.CFG.persist.sideSinceStart = true; G.CFG.fromTurn = true; G.CFG.entryPullbackCandles = 2; }
  });
  t("v0.11.5 STRK 4H (22 Dec): Daily context Low 0.0245 -> HH 0.0726 -> HL 0.0362 passes; the old rule said 'No higher high'", () => {
    const ctx = () => ev("STRKUSDT_4H_2026-12-21-18-16.json").checks.find((x) => x.name === "Context structure");
    eq(ctx().pass, true); ok(/higher high 0\.072560/.test(ctx().detail), ctx().detail);
    G.CFG.contextLowHHHL = false; try { eq(ctx().pass, false); } finally { G.CFG.contextLowHHHL = true; }
  });
  t("v0.11.6 CARV 1H short (22 Dec): pullback still running + 4H High 0.02162 -> LH 0.02147 -> LL = A-grade alert in the zone", () => {
    const d = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "CARVUSDT_4H_2026-12-21-18-30.json"))); const native = {};
    for (const iv in d.bybitRows) if (IVMS[iv]) native[iv] = G.parseBybit(d.bybitRows[iv], IVMS[iv], d.now);
    const one = () => G.evaluate(d.symbol, G.PRESETS.find((p) => p.entry === "1H"), { native, now: d.now });
    G.CFG.entryPullbackCandles = 3; // live setting
    try {
    const r = one(); eq(r.alert, true); eq(r.grade, "A-grade"); eq(r.stage, "In the zone");
    ok(r.checks.some((c) => c.tf === "4H" && /0\.021470 < 0\.021620/.test(c.detail)), "4H lower high under the 18 Dec high");
    G.CFG.outsideBarSwing = false; try { eq(one().alert, false); } finally { G.CFG.outsideBarSwing = true; }
    G.CFG.pullbackStillRunning = false; try { eq(one().alert, false); } finally { G.CFG.pullbackStillRunning = true; }
    } finally { G.CFG.entryPullbackCandles = 2; }
  });
  t("v0.12.1 STRK 4H long (27 Dec): a pullback still easing deeper into the zone isn't 'Sideways'", () => {
    G.CFG.entryPullbackCandles = 3;
    try {
      const r = ev("STRKUSDT_4H_2026-12-26-23-35.json"); eq(r.alert, true); eq(r.grade, "A-grade"); eq(r.stage, "In the zone");
      // owner: "on the 8h its a banger!" — 4H, 6H, 8H all A-grade in the zone; the one-TF pick shows the 8H
      const d = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "STRKUSDT_4H_2026-12-26-23-35.json"))); const native = {};
      for (const iv in d.bybitRows) if (IVMS[iv]) native[iv] = G.parseBybit(d.bybitRows[iv], IVMS[iv], d.now);
      const all = G.PRESETS.map((p) => G.evaluate(d.symbol, p, { native, now: d.now })); G.markCleanerTf(all);
      const shown = all.filter((x) => x.alert && !x.cleaner && !x.weaker).map((x) => x.entry); eq(shown.join(), "8H");
      // owner: backup "should be read from here" — 16H Low 0.0375 (17 Dec) → high 0.06835 → higher low, not the 7 Dec spike
      const b16 = all.find((x) => x.entry === "8H").checks.find((c) => c.tf === "16H" && c.name === "Structure");
      eq(b16.pass, true); ok(/^Low 0\.037500 → high 0\.068350 → higher low/.test(b16.detail), b16.detail);
      G.CFG.zoneFromDeepest = false; try { eq(ev("STRKUSDT_4H_2026-12-26-23-35.json").stage, "Sideways"); } finally { G.CFG.zoneFromDeepest = true; }
    } finally { G.CFG.entryPullbackCandles = 2; }
  });
  t("LTC 2H (25 Oct, owner's clean trend) is an A-grade short", () => { const r = ev("LTCUSDT_2H_asof_2026-10-25-15-00.json"); eq(r.direction, "Short"); eq(r.grade, "A-grade"); });
}

console.log("Cleaner timeframe between two valid alerts (owner, 18 Dec: ZEC 6H is messy in one area, the 8H is the trade)");
{
  const fs = require("fs"), path = require("path");
  const IVMS = { "5": 3e5, "15": 9e5, "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, D: 864e5, W: 6048e5 };
  t("ZEC 6H is listed on the 8H instead (0.593 vs 0.667, both valid A-grade alerts)", () => {
    const d = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "ZECUSDT_6H_2026-12-18-00-54.json")));
    const native = {}; for (const iv in d.bybitRows) if (IVMS[iv]) native[iv] = G.parseBybit(d.bybitRows[iv], IVMS[iv], d.now);
    const all = G.PRESETS.filter((p) => ["3H", "4H", "6H", "8H", "12H"].includes(p.entry)).map((p) => G.evaluate(d.symbol, p, { native, now: d.now }));
    G.markCleanerTf(all); const r = all.find((x) => x.entry === "6H");
    eq(r.alert, true); eq(r.cleaner && r.cleaner.tf, "8H"); eq(r.weaker, null);
  });
}

console.log("Trending as one (owner, 19 Dec): many coins forming the same setup at the same time, not overall direction");
{
  const H = 36e5, T0 = Date.UTC(2026, 11, 5, 3);
  const mk = (sym, entry, dir, legT) => ({ symbol: sym, entry, direction: dir, alert: true, legT, bonuses: {} });
  t("5 coins on the 1H that made their low within 2 candles all get the bonus; a late one and another TF don't", () => {
    const res = [0, 1, 2, 1, 0].map((k, i) => mk("C" + i, "1H", "Short", T0 + k * H));
    res.push(mk("LATE", "1H", "Short", T0 + 6 * H), mk("OTHER", "4H", "Short", T0), mk("UP", "1H", "Long", T0));
    G.applyMarketAsOne(res);
    for (let i = 0; i < 5; i++) eq(res[i].bonuses.marketAsOne.met, true);
    ok(/Trending as one: 4 other coins on the 1H made the same low/.test(res[0].bonuses.marketAsOne.detail), res[0].bonuses.marketAsOne.detail);
    eq(res[5].bonuses.marketAsOne.met, false); eq(res[6].bonuses.marketAsOne.met, false); eq(res[7].bonuses.marketAsOne.met, false);
  });
  t("a one-sided market alone no longer counts (40 shorts spread over different times)", () => {
    const res = Array.from({ length: 40 }, (_, i) => mk("S" + i, "2H", "Short", T0 + i * 10 * 72e5));
    G.applyMarketAsOne(res); ok(res.every((r) => !r.bonuses.marketAsOne.met));
  });
}

console.log("Entry-chart pullbacks need 3 candles, backup 2 (owner, 20 Dec, option A)");
{
  // Uptrend with an earlier 2-candle pullback and a latest 2-candle pullback. Long view.
  const mk = (path) => path.map(([h, l], i) => ({ t: i, o: l, h, l, c: h - 0.1, closed: true }));
  const P = [];
  let base = 10;
  const up = (n) => { for (let k = 0; k < n; k++) { base += 1; P.push([base + 0.5, base - 0.5]); } };
  const down = (n) => { for (let k = 0; k < n; k++) { base -= 0.8; P.push([base + 0.5, base - 0.5]); } };
  up(4); down(4); up(5); down(2); up(5); down(2); up(1); up(1); // last up(2) confirms the latest low
  const bars = mk(P);
  const lows = (n) => G.swings(bars, 1, n).filter((s) => s.type === "L").length;
  t("2-candle minimum keeps the earlier 2-candle pullback", () => eq(lows(2) > lows(3), true));
  t("3-candle minimum drops the earlier 2-candle pullback but keeps the latest one", () => { const sw = G.swings(bars, 1, 3); const lastL = sw.filter((s) => s.type === "L").pop(); eq(lastL.i >= bars.length - 4, true); });
  const fs = require("fs"), path = require("path");
  const IVMS = { "5": 3e5, "15": 9e5, "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, D: 864e5, W: 6048e5 };
  const ev = (file) => { const d = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", file))); const native = {}; for (const iv in d.bybitRows) if (IVMS[iv]) native[iv] = G.parseBybit(d.bybitRows[iv], IVMS[iv], d.now); return G.evaluate(d.symbol, G.PRESETS.find((p) => p.entry === d.entry), { native, now: d.now }); };
  G.CFG.entryPullbackCandles = 3;
  t("v0.12.0: LTC 2H (owner's clean trend) is A-grade again under the 3-candle rule once judged from the turn", () => { const r = ev("LTCUSDT_2H_asof_2026-10-25-15-00.json"); eq(r.grade, "A-grade"); });
  G.CFG.entryPullbackCandles = 2;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
