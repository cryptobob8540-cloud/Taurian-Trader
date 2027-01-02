/* Taurian Trader — Trend Following tests. Run: node tests/trend.test.js
 * The calibration test replays BTC daily candles and compares the trades with the original
 * strategy's published trade list (The Inspired Traders Trend Following Strategy, BTCUSDT 1D). */
"use strict";
const fs = require("fs"), path = require("path");
const T = require("../trend.js");
let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; console.log("  ok  " + name); } catch (e) { fail++; console.log("  FAIL " + name + "\n       " + e.message); } }
function ok(c, msg) { if (!c) throw new Error(msg || "expected true"); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg || ""} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }

const DAY = 864e5;
const btc = fs.readFileSync(path.join(__dirname, "fixtures/BTCUSDT_1D_binance_2017-2023.txt"), "utf8").split("\n")
  .filter((l) => /^\d{8} /.test(l)).map((l) => { const [d, o, h, lo, c] = l.split(" "); return { t: Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6)), o: +o, h: +h, l: +lo, c: +c, closed: true }; });
const day = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8));
const ORIG = [ // [entry fill, entry price, exit fill, exit price]
  ["2017-10-12", 4821.43, "2017-11-27", 9642.86], ["2017-12-07", 13545.53, "2017-12-23", 13326.61], ["2018-04-24", 8934.00, "2018-05-12", 8405.94],
  ["2018-07-20", 7468.86, "2018-08-07", 6935.00], ["2019-02-19", 3897.35, "2019-05-13", 7794.70], ["2019-05-27", 8612.54, "2019-06-10", 7627.57],
  ["2019-06-21", 9518.06, "2019-07-15", 10174.18], ["2020-01-07", 7758.90, "2020-02-26", 9316.48], ["2020-04-24", 7483.96, "2020-06-26", 9249.49],
  ["2020-07-26", 9700.42, "2020-08-26", 11318.42], ["2020-10-13", 11528.24, "2020-12-17", 23056.48], ["2020-12-27", 26493.40, "2021-01-22", 30851.99],
  ["2021-02-09", 46374.86, "2021-04-20", 55633.14], ["2021-07-28", 39456.61, "2021-09-09", 46048.31], ["2021-10-07", 55315.00, "2021-11-17", 60058.87],
  ["2022-02-16", 44544.85, "2022-04-11", 42158.85], ["2022-07-29", 23845.25, "2022-08-20", 20834.39], ["2022-10-27", 20771.61, "2022-11-09", 18545.38],
  ["2023-01-12", 17943.26, "2023-02-10", 21797.83], ["2023-02-21", 24843.89, "2023-03-08", 22198.56], ["2023-03-18", 27395.13, "2023-04-22", 27262.84],
];
const upTo = btc.filter((b) => b.t <= day("2023-05-16"));
const ORIGINAL = { ...T.CFG, touchExits: false }; // the original strategy exits on the close; the app closes on touch since v0.14.0
const r = T.replay(upTo, ORIGINAL);

t("BTC calibration: all 21 original entries on the same day (price within 0.1%)", () => {
  const got = new Map(r.trades.map((x) => [x.entryT, x.entry]));
  const miss = ORIG.filter(([d, p]) => Math.abs((got.get(day(d)) || 0) / p - 1) > 0.001).map(([d]) => d);
  eq(miss.length, 0, "missed entries " + miss.join(","));
});
t("BTC calibration: at least 20 of 21 original exits on the same day", () => {
  const got = new Set(r.trades.map((x) => x.exitT));
  const hit = ORIG.filter(([, , d]) => got.has(day(d))).length;
  ok(hit >= 20, `only ${hit}/21`);
});
t("BTC calibration: the three +100% take-profits fill at exactly double", () => {
  const tps = r.trades.filter((x) => x.why.startsWith("Take profit"));
  eq(tps.length, 3); tps.forEach((x) => ok(Math.abs(x.ret - 1) < 1e-9, "ret " + x.ret));
});
t("BTC calibration: no stop — Feb 2022 trade survives the >20% dip and exits 2022-04-11", () => {
  const x = r.trades.find((y) => y.entryT === day("2022-02-16"));
  ok(x && x.exitT === day("2022-04-11"), JSON.stringify(x));
});
t("BTC calibration: 22 trades (one extra in Oct 2018 where the breakout won by 25 cents)", () => eq(r.trades.length, 22));

t("Take profit off: Oct 2020 trade rides past the +100% level and exits on the 20-day low", () => {
  const r2 = T.replay(upTo, { ...T.CFG, tpPct: null });
  ok(!r2.trades.some((x) => x.why.startsWith("Take profit")), "no TP exits");
  const x = r2.trades.find((y) => y.entryT === day("2020-10-13"));
  ok(x && x.ret > 1 && x.exitT > day("2020-12-17"), JSON.stringify(x));
});
t("Coins report their days of daily history (for the 1 year+ filter)", () => {
  eq(T.evaluate("BTCUSDT", upTo.slice(-400)).historyDays, 400);
});

t("Chart data: trades carry bar indexes and TP, exit level per bar, open position", () => {
  const live = upTo.map((b, i) => ({ ...b, closed: i < upTo.length - 1 }));
  const d = T.chartData(live);
  eq(d.bars.length, live.length); eq(d.exitLvl.length, live.length); eq(d.sma.length, live.length);
  const x = d.trades.find((y) => y.entryT === day("2020-10-13"));
  ok(x && d.bars[x.entryIdx].t === x.entryT && d.bars[x.exitIdx].t === x.exitT && Math.abs(x.tp / x.entry - 2) < 1e-9, JSON.stringify(x));
});

// Synthetic: flat base, then a breakout.
function series(closes, { live = true } = {}) {
  const out = []; let prev = closes[0];
  closes.forEach((c, i) => { out.push({ t: i * DAY, o: prev, h: Math.max(prev, c) * 1.002, l: Math.min(prev, c) * 0.998, c, closed: true }); prev = c; });
  if (live) out[out.length - 1].closed = false;
  return out;
}
const base = Array.from({ length: 80 }, (_, i) => 100 - i * 0.02 + 0.3 * Math.sin(i / 3));
t("Entry signal on the close that makes a 40-day closing high above the SMA", () => {
  const e = T.evaluate("XUSDT", series([...base, 108, 108.5]));
  eq(e.status, "Entry"); ok(e.alert); ok(e.checks.every((c) => c.pass), JSON.stringify(e.checks));
});
t("Forming candle above the breakout level → 'Entry likely' before the 11am close, never a confirmed Entry (v0.10.1)", () => {
  const e = T.evaluate("XUSDT", series([...base, 99.2, 112]));
  eq(e.status, "Entry likely"); ok(!e.alert); ok(/Unconfirmed until the close/.test(e.statusDetail), e.statusDetail);
  ok(e.liveLevel > 0 && e.liveSma > 0);
});
t("'Entry likely' also catches a coin that wasn't within 5% at yesterday's close", () => {
  const e = T.evaluate("XUSDT", series([...base, 90, 112]));
  eq(e.status, "Entry likely");
});
t("Live price below the breakout level → no 'Entry likely'", () => {
  const e = T.evaluate("XUSDT", series([...base, 99.2, 99.3]));
  ok(e.status !== "Entry likely", e.status);
});
t("In trade after the entry, then an Exit signal on a 20-day closing low", () => {
  const up = [...base, 108, 109, 110, 111, 112];
  eq(T.evaluate("XUSDT", series([...up, 112])).status, "In trade");
  eq(T.evaluate("XUSDT", series([...up, 95, 95])).status, "Exit");
});
t("Cooling off for 9 days after an exit", () => {
  const e = T.evaluate("XUSDT", series([...base, 108, 109, 110, 95, 94, 94]));
  eq(e.status, "Cooling off");
});
// v0.14.0 (owner, 2 Jan 2027): close the trade when price HITS the take profit or the stop line, not on a close beyond it.
const ride = (extra) => { // entry at the open after the 108 close, then candles given as [o, h, l, c]
  const b = series([...base, 108, 109, 110, 111, 112], { live: false }), n = b.length;
  extra.forEach(([o, h, l, c], k) => b.push({ t: (n + k) * DAY, o, h, l, c, closed: true }));
  return b;
};
const lineAt = (b) => Math.min(...b.slice(-19).map((x) => x.c));
t("Stop: a wick through the 20-day low line closes the trade at the line, even if the candle closes back above it", () => {
  const b = ride([]), line = lineAt(b), x = T.replay(ride([[112, 113, line * 0.97, 112]])).trades[0];
  ok(x && Math.abs(x.exit - line) < 1e-9 && /touched/.test(x.why), JSON.stringify(x));
  eq(T.replay(ride([[112, 113, line * 0.97, 112]]), ORIGINAL).trades.length, 0);
});
t("Stop: a day that opens below the line fills at the open, not at the line", () => {
  const line = lineAt(ride([])), x = T.replay(ride([[line * 0.9, line * 0.95, line * 0.85, line * 0.9]])).trades[0];
  ok(Math.abs(x.exit - line * 0.9) < 1e-9, JSON.stringify(x));
});
t("Take profit: a wick to +100% closes the trade at exactly +100%, and a candle hitting both levels counts as the stop", () => {
  const e = T.replay(ride([])).pos.entry, line = lineAt(ride([]));
  const x = T.replay(ride([[112, e * 2.1, 111, 115]])).trades[0]; ok(Math.abs(x.ret - 1) < 1e-9, JSON.stringify(x));
  const y = T.replay(ride([[112, e * 2.1, line * 0.9, 115]])).trades[0]; ok(/touched/.test(y.why), JSON.stringify(y));
});
t("Scanner: the live candle hitting either level shows Exit straight away, without waiting for the 11am close", () => {
  const e = T.replay(ride([])).pos.entry, line = lineAt(ride([]));
  const live = (c) => { const b = ride([c]); b[b.length - 1].closed = false; return T.evaluate("XUSDT", b); };
  const s = live([112, 113, line * 0.97, 112]); eq(s.status, "Exit"); ok(s.alert && /20-day low exit today/.test(s.statusDetail), s.statusDetail);
  const p = live([112, e * 2.1, 111, 115]); eq(p.status, "Exit"); ok(/take profit today/.test(p.statusDetail), p.statusDetail);
  eq(live([112, 113, 111, 112]).status, "In trade");
});
t("Too little history is reported, not guessed", () => {
  const e = T.evaluate("XUSDT", series(base.slice(0, 30)));
  eq(e.status, "None"); ok(/Needs/.test(e.reason));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
