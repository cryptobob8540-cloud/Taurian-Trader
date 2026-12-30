// Trend Following backtest (trendbt.js): node tests/trendbt.test.js
const TB = require("../trendbt.js"), T = require("../trend.js");
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log("  ✓ " + name); } catch (e) { fail++; console.log("  ✗ FAIL " + name + "\n      " + e.message); } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ""} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const near = (a, b, tol = 1e-9, m) => { if (Math.abs(a - b) > tol) throw new Error(`${m || ""} expected ≈${b}, got ${a}`); };
const DAY = 864e5;
// flat 100 for 80 days, breakout ramp to 250 (TP hit), keep climbing to 400, then fall
function bars(path) { return path.map((p, i) => ({ t: i * DAY, o: p.o ?? p.c, h: p.h ?? p.c, l: p.l ?? p.c, c: p.c, closed: true })); }
const path = [];
for (let i = 0; i < 80; i++) path.push({ c: 100 + (i % 2) * 0.5 });
for (let i = 1; i <= 60; i++) path.push({ c: 100 + i * 5 });   // to 400
for (let i = 1; i <= 40; i++) path.push({ c: 400 - i * 8 });   // down to 80
const B = bars(path);
const Z = { takerPct: 0, makerPct: 0 };
t("trail mode matches trend.js replay with no take profit (same entries and exits)", () => {
  const a = TB.simulate(B, "trail", Z).trades, b = T.replay(B, { ...T.CFG, tpPct: 0 }).trades;
  eq(a.length, b.length); a.forEach((x, k) => { eq(x.entryT, b[k].entryT); eq(x.exitT, b[k].exitT); near(x.ret, b[k].ret, 1e-9); });
});
t("tp100 mode matches trend.js replay with the +100% take profit", () => {
  const a = TB.simulate(B, "tp100", Z).trades, b = T.replay(B, T.CFG).trades;
  eq(a.length, b.length); a.forEach((x, k) => { eq(x.entryT, b[k].entryT); eq(x.exitT, b[k].exitT); near(x.ret, b[k].ret, 1e-9); });
  eq(a[0].why, "Take profit (+100%)"); near(a[0].ret, 1, 1e-9);
});
t("half mode = half of +100% plus half of the trail exit", () => {
  const h = TB.simulate(B, "half", Z).trades[0], tr = TB.simulate(B, "trail", Z).trades[0];
  eq(h.entryT, tr.entryT); eq(h.exitT, tr.exitT); near(h.ret, 0.5 * 1 + 0.5 * tr.ret, 1e-9); eq(h.tpHit, true);
});
t("fees lower the return: taker in and out on a 20-day-low exit", () => {
  const z = TB.simulate(B, "trail", Z).trades[0], f = TB.simulate(B, "trail", { takerPct: 0.1, makerPct: 0.02 }).trades[0];
  near(f.ret, (1 + z.ret) * 0.999 / 1.001 - 1, 1e-9);
});
t("stats: win rate, expectancy, profit factor, streak, drawdown; and top-trade removal", () => {
  const tr = [0.5, -0.1, -0.1, -0.1, 3, -0.2].map((r, k) => ({ ret: r, entryT: k, exitT: k + 1 }));
  const s = TB.stats(tr, 100);
  near(s.winRate, 2 / 6); near(s.expectancy, 3 / 6); near(s.profitFactor, 3.5 / 0.5); eq(s.worstStreak, 3); near(s.maxDD, 30, 1e-9);
  const w = TB.stats(TB.withoutTop(tr, 1), 100); eq(w.n, 5); near(w.profit, 0, 1e-9);
});
t("runAll: three modes, trades filtered by entry date, open trade reported separately", () => {
  const up = bars([...path.slice(0, 140)]); // still climbing at the end: open in trail/half
  const r = TB.runAll([{ symbol: "AAA", bars: B }, { symbol: "BBB", bars: up }], Z);
  eq(Object.keys(r).join(), "tp100,trail,half");
  eq(r.trail.open.length, 1); eq(r.trail.open[0].symbol, "BBB");
  // tp100 sold at +100%, then re-entered on a new breakout after the cooldown: that later trade is the open one
  eq(r.tp100.open.length, 1); if (!(r.tp100.open[0].entryT > r.trail.open[0].entryT)) throw new Error("tp100 open trade should be a re-entry");
  eq(TB.runAll([{ symbol: "AAA", bars: B }], { ...Z, fromT: 1e15 }).trail.trades.length, 0);
});
t("minHistory: no entries before the coin has that many days of history", () => {
  eq(TB.simulate(B, "trail", { ...Z, minHistory: 150 }).trades.length, 0); eq(TB.simulate(B, "trail", { ...Z, minHistory: 60 }).trades.length, 1);
});
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
