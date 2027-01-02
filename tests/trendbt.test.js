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
t("account: max open trades, biggest coin first, sizing from risk and stop, exits before entries", () => {
  const D = 864e5, tr = (sym, rank, e, x, ret) => ({ symbol: sym, rank, entryT: e * D, exitT: x * D, ret });
  const trades = [tr("A", 2, 1, 5, 1), tr("B", 0, 1, 3, -0.2), tr("C", 1, 1, 4, 0.5), tr("D", 3, 3, 6, 0.1)];
  const a = TB.account(trades, { start: 1000, riskPct: 1, stopPct: 20, maxOpen: 2 });
  // day 1: B (rank 0) and C (rank 1) taken, A skipped; day 3: B exits first, then D enters
  eq(a.taken, 3); eq(a.skipped, 1);
  // sizes: B, C = 1000*0.05 = 50 each; B loses 10 -> 990; D size 990*0.05 = 49.5; C +25 -> 1015; D +4.95
  near(a.end, 1000 - 10 + 25 + 4.95, 1e-9); near(a.maxDD, 10 / 1000, 1e-12); eq(a.worstStreak, 1); eq(a.maxConc, 2);
  eq(TB.account(trades, { start: 1000, maxOpen: 5, topN: 2 }).taken, 2); // only ranks 0 and 1
});
t("riskGrid picks the highest return within the drawdown limit", () => {
  const D = 864e5, tr = [];
  for (let k = 0; k < 40; k++) tr.push({ symbol: "S" + k, rank: 0, entryT: k * 2 * D, exitT: (k * 2 + 1) * D, ret: k % 3 === 0 ? 1 : -0.2 });
  const g = TB.riskGrid(tr, { start: 1000, maxOpen: 1, ddLimit: 0.1 });
  eq(g.rows.length, 7); if (!g.best || g.best.maxDD > 0.1) throw new Error("best breaks the limit");
  if (g.rows.some((r) => r.maxDD <= 0.1 && r.end > g.best.end)) throw new Error("not the best");
});
t("v0.14.0: a resting stop above the liquidation price fills before liquidation; a wick closes the trade at the line", () => {
  const ei = Math.round(TB.simulate(B, "tp100", Z).trades[0].entryT / DAY), P = path.map((x) => ({ ...x }));
  P[ei + 2] = { ...P[ei + 2], o: P[ei + 1].c, l: P[ei].c * 0.7 };
  const line = Math.min(...P.slice(ei + 2 - 19, ei + 2).map((x) => x.c)), x = TB.simulate(bars(P), "tp100", { ...Z, leverage: 5 }).trades[0];
  eq(x.why, "Touched the 20-day low"); near(x.exit, line); eq(!!x.liquidated, false);
});
t("deepest dip is recorded; leverage liquidates a trade whose low hits the liquidation price (owner, 31 Dec)", () => {
  const Z = { takerPct: 0, makerPct: 0, cfg: { touchExits: false } }; // no stop order, so the dip reaches the liquidation price
  const p2 = path.slice(0, 85).map((x) => ({ ...x }));
  const tr0 = TB.simulate(bars(path), "tp100", Z).trades[0], ei = Math.round(tr0.entryT / DAY);
  // a wick 30% under the entry two days after the fill, then the same rally to the +100% take profit
  const P = path.map((x) => ({ ...x })); P[ei + 2] = { ...P[ei + 2], l: tr0.entry * 0.7 };
  const BB = bars(P);
  const one = TB.simulate(BB, "tp100", Z).trades[0]; near(one.dip, -0.3, 1e-9); eq(one.why, "Take profit (+100%)");
  const x3 = TB.simulate(BB, "tp100", { ...Z, leverage: 3 }).trades[0]; eq(x3.why, "Take profit (+100%)"); // liq ≈ −66%
  const x5 = TB.simulate(BB, "tp100", { ...Z, leverage: 5 }).trades[0]; eq(x5.liquidated, true); near(x5.ret, -0.2, 1e-9); // liq ≈ −19.5%
  const s = TB.stats([one, x5]); eq(s.liquidated, 1); near(s.dip20, 1);
});
t("the +100% take profit can fill on the entry day (no fake +200% gap fill the next morning)", () => {
  const tr0 = TB.simulate(B, "tp100", Z).trades[0], ei = Math.round(tr0.entryT / DAY);
  const P = path.map((x) => ({ ...x })); P[ei] = { ...P[ei], o: tr0.entry, h: tr0.entry * 3.5, c: tr0.entry * 3 }; // doubles and more on the entry day
  const t1 = TB.simulate(bars(P), "tp100", Z).trades[0];
  eq(t1.days, 0); near(t1.ret, 1, 1e-9); eq(t1.why, "Take profit (+100%)");
});
t("turnover rank at the time: a coin that was small then counts as small, even if it's big today", () => {
  const D = 864e5, mk = (vf) => Array.from({ length: 100 }, (_, i) => ({ t: i * D, o: 1, h: 1, l: 1, c: 1, v: vf(i), closed: true }));
  const coins = [{ symbol: "OLD", rank: 1, bars: mk((i) => (i < 60 ? 1000 : 10)) }, { symbol: "NEW", rank: 0, bars: mk((i) => (i < 60 ? 10 : 1000)) }];
  const R = TB.turnoverRanker(coins);
  eq(R(1, 50 * D), 1); eq(R(0, 50 * D), 0);   // day 50: OLD was the bigger coin
  eq(R(1, 99 * D), 0);                        // day 99: NEW is bigger
  eq(R(0, 10 * D), Infinity);                 // not 30 days of history yet: not ranked
  const tr = [{ symbol: "NEW", rank: 0, rankThen: 1, entryT: 50 * D, exitT: 55 * D, ret: 1 }];
  eq(TB.account(tr, { topN: 1 }).taken, 0); eq(TB.account(tr, { topN: 1, rankBy: "today" }).taken, 1);
});
t("BTC market filter: no new entries while BTC closes below its SMA", () => {
  const down = bars(Array.from({ length: B.length }, (_, i) => ({ c: 1000 - i }))); // BTC falling the whole time
  const up = bars(Array.from({ length: B.length }, (_, i) => ({ c: 100 + i })));
  eq(TB.runAll([{ symbol: "AAA", bars: B }, { symbol: "BTCUSDT", bars: down }], { ...Z, btcSma: 50 }).tp100.trades.filter((t) => t.symbol === "AAA").length, 0);
  if (!TB.runAll([{ symbol: "AAA", bars: B }, { symbol: "BTCUSDT", bars: up }], { ...Z, btcSma: 50 }).tp100.trades.some((t) => t.symbol === "AAA")) throw new Error("BTC rising: AAA should trade");
  eq(TB.btcGate([{ symbol: "AAA", bars: B }], 50), null); // no BTC data: filter can't apply
});
t("minHistory: no entries before the coin has that many days of history", () => {
  eq(TB.simulate(B, "trail", { ...Z, minHistory: 150 }).trades.length, 0); eq(TB.simulate(B, "trail", { ...Z, minHistory: 60 }).trades.length, 1);
});
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
