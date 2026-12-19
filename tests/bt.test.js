/* Backtest engine tests. Run: node tests/bt.test.js */
"use strict";
const fs = require("fs"), path = require("path"), G = require("../engine.js"), BT = require("../bt.js");
// v0.11.0: these examples were checked by the owner under the 2-candle entry rule; the 3-candle rule is tested separately.
G.CFG.entryPullbackCandles = 2;
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { cond ? pass++ : fail++; console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const mk = 0.00018, tk = 0.0005;

// ---- Order maths matches the owner's calculator ----
ok("EDGE short TP1 (Worst target at the limit) = calculator 0.14565", near(-BT.tp1Price(-0.166167, -0.1865, mk, tk, -1), 0.14565195, 5e-6));
{
  const E = 100, S = 95, tp = BT.tp1Price(E, S, mk, tk, 1), r = BT.lossUnit(E, S, mk, tk, 1);
  ok("full stop = exactly −1R incl. fees", near(BT.pnlUnit(E, S, tk, mk, 1) / r, -1, 1e-12));
  ok("50% at TP1 + 50% stopped = breakeven", near(0.5 * BT.pnlUnit(E, tp, mk, mk, 1) + 0.5 * BT.pnlUnit(E, S, tk, mk, 1), 0, 1e-9));
  const Es = -100, Ss = -105, tps = BT.tp1Price(Es, Ss, mk, tk, -1);
  ok("short (mirrored) breakeven too", near(0.5 * BT.pnlUnit(Es, tps, mk, mk, -1) + 0.5 * BT.pnlUnit(Es, Ss, tk, mk, -1), 0, 1e-9));
}

// ---- Trade management on a made-up path (long, mirrored space = real) ----
const bar = (t, o, h, l, c) => ({ t, o, h, l, c, closed: true });
{
  const tp = BT.tp1Price(100, 95, mk, tk, 1); // ≈ 105
  const path1 = [bar(0, 99, 100.5, 98.5, 100), bar(1, 100, tp + 1, 99.5, tp + 0.5), bar(2, tp, tp + 3, tp + 1, tp + 2.5),
    bar(3, tp + 2.5, tp + 3.5, tp + 1.8, tp + 3), bar(4, tp + 3, tp + 3.2, tp + 0.8, tp + 1), bar(5, tp + 1, tp + 4, tp + 0.9, tp + 3.8),
    bar(6, tp + 3.8, tp + 5, tp + 3, tp + 4.5), bar(7, tp + 4.5, tp + 4.6, tp - 2, tp - 1.5)];
  const v = BT.manage(path1, 0, 100, 95, 0.01, "trail", "swing", 0, mk, tk, 1, 1), vc = BT.manage(path1, 0, 100, 95, 0.01, "trail", "confirmed", 0, mk, tk, 1, 1);
  ok("confirmed trail also works on the clean path", vc.tp1Hit && vc.R > 0.5, `R ${vc.R}`);
  ok("TP1 then the runner trails a new swing low and is stopped above breakeven", v.tp1Hit && v.R > 0.5 && v.why === "Runner stopped", `R ${v.R}`);
  // ADA 2H (owner, 12 Dec): a higher low that never "moved on" must not move the stop; the next one that does, does.
  const ada = [bar(0, 99, 100.5, 98.5, 100), bar(1, 100, 106, 99.5, 105.5), bar(2, 105.5, 107, 105, 106.5), bar(3, 106.5, 106.8, 104, 104.5),
    bar(4, 104.5, 105.5, 104.2, 105.2), bar(5, 105.2, 105.4, 103, 103.2), bar(6, 103.2, 103.6, 102.5, 103.4), bar(7, 103.4, 104.5, 103, 104.3), bar(8, 104.3, 104.4, 102, 102.2)];
  const va = BT.manage(ada, 0, 100, 95, 0.01, "trail", "confirmed", 0, mk, tk, 1, 1);
  const last = va.realizations[va.realizations.length - 1];
  ok("trail waits for a confirmed swing (candle in our direction + a candle moving on), ignores the one that didn't move on", last.kind === "Runner stopped" && near(last.price, 102.49, 1e-9), `${last.kind} at ${last.price}`);
  const v100 = BT.manage(path1, 0, 100, 95, 0.01, "tp1", "swing", 0, mk, tk, 1, 1);
  ok("100% at TP1 ≈ +1R", near(v100.R, 1, 0.05), `R ${v100.R}`);
  // scale-outs (owner, 12 Dec): 25% of the original at 2R / 3R; no-TP plan moves the stop to entry at 1R
  const up = [bar(0, 99, 100.5, 98.5, 100)]; for (let k = 1; k <= 8; k++) up.push(bar(k, 100 + (k - 1) * 2, 100 + k * 2 + 0.5, 100 + (k - 1) * 2 - 0.2, 100 + k * 2));
  up.push(bar(9, 116, 116.2, 99, 99.5));
  const s2 = BT.manage(up, 0, 100, 95, 0.01, "s2R", "swing", 0, mk, tk, 1, 1), s3 = BT.manage(up, 0, 100, 95, 0.01, "s3R", "swing", 0, mk, tk, 1, 1);
  const at = (v, kind) => v.realizations.find((z) => z.kind === kind);
  ok("2R plan sells 25% at 2R (110)", at(s2, "2R scale-out") && near(at(s2, "2R scale-out").price, 110, 1e-9) && near(at(s2, "2R scale-out").R, 0.25 * BT.pnlUnit(100, 110, mk, mk, 1) / BT.lossUnit(100, 95, mk, tk, 1), 1e-9));
  ok("3R plan sells 25% at 3R (115)", at(s3, "3R scale-out") && near(at(s3, "3R scale-out").price, 115, 1e-9));
  ok("after the scale-out 25% is left for the trail", near(s2.realizations.reduce((x, z) => x + (z.kind === "TP1" ? 0.5 : z.kind.endsWith("scale-out") ? 0.25 : 0), 0), 0.75, 1e-9));
  const nt = BT.manage(up, 0, 100, 95, 0.01, "noTP", "swing", 0, mk, tk, 1, 1);
  ok("no-TP plan: nothing sold at 1R, the whole position rides on with the stop at entry", !at(nt, "TP1") && at(nt, "1R reached: stop to entry") && nt.realizations.length === 2, `R ${nt.R}`);
  const flat = [bar(0, 99, 100.5, 98.5, 100), bar(1, 100, 106, 99.6, 105.5), bar(2, 105.5, 105.6, 99, 99.2)];
  const ntBE = BT.manage(flat, 0, 100, 95, 0.01, "noTP", "swing", 0, mk, tk, 1, 1);
  ok("no-TP plan: if price falls back after 1R it's stopped at entry (≈0R minus fees)", ntBE.R < 0 && ntBE.R > -0.1, `R ${ntBE.R}`);
  const both = [bar(0, 99, 100.5, 98.5, 100), bar(1, 100, tp + 1, 94, 99)];
  ok("a candle hitting the stop and TP1 counts as stopped (conservative)", BT.manage(both, 0, 100, 95, 0.01, "trail", "swing", 0, mk, tk, 1, 1).R === -1);
  const slow = [bar(0, 99, 100.5, 98.5, 100), bar(1, 100, 101, 99, 100.5), bar(2, 100.5, 101, 99.5, 100.2), bar(3, 100, 100.4, 96, 96.5)];
  const two = BT.manage(slow, 0, 100, 95, 0.01, "trail", "swing", 2, mk, tk, 1, 1);
  ok("2-candle rule closes at the 2nd close after the fill when TP1 isn't hit", two.why === "2-candle rule" && two.exitI === 2 && Math.abs(two.R) < 0.1, `R ${two.R}`);
}

// ---- Abnormal candle filter (LUNA2 2H): a pump candle in the last 30 blocks entries ----
{
  const mkBars = (spike) => { const b = []; let p = 100;
    for (let i = 0; i < 130; i++) { const o = p; p += i % 9 < 6 ? 0.8 : -1.0; if (spike && i === 105) p += 12; b.push({ t: i * 36e5, o, h: Math.max(o, p) + 0.1, l: Math.min(o, p) - 0.1, c: p, closed: true }); }
    return b; };
  const F1 = {}, F2 = {};
  for (const [spike, F] of [[false, F1], [true, F2]]) { const bars = mkBars(spike); BT.coinSignals("T", 0.01, { "60": bars }, 130 * 36e5, [G.PRESETS.find((p) => p.entry === "1H")], { ...BT.DEFAULTS, funnel: F }, 0, Infinity); }
  const key = Object.keys(F2).find((k) => k.startsWith("Abnormal candle"));
  ok("a pump candle in the last 30 blocks entry candles; none blocked without it", key && F2[key] > 0 && !Object.keys(F1).some((k) => k.startsWith("Abnormal")), JSON.stringify(F2[key]));
}

// ---- Rule A2 by candle colour (owner, 13 Dec) — his labelled ZKC 12H candles + ID Daily ----
{
  const A2 = (o, h, l, c, short) => { // run the candle through the mirrored long check the way tfSignals does
    const X = short ? { o: -o, h: -l, l: -h, c: -c } : { o, h, l, c }, r = X.h - X.l, tradeWay = X.c > X.o;
    return X.h - X.c <= (tradeWay ? Math.max(BT.DEFAULTS.closeFrac, BT.DEFAULTS.closeFracWon) : BT.DEFAULTS.closeFrac) * r;
  };
  const cases = [ // [label, o, h, l, c, short?, owner's verdict]
    ["ID Daily (green, 29% up)", 0.03043, 0.03185, 0.03022, 0.03069, true, true],
    ["ZKC 8 Dec 23:00 his trade (red, 40%)", 0.01883, 0.01895, 0.01835, 0.01859, true, true],
    ["ZKC 19 Nov 23:00 bearish pass (red, 34%)", 0.02681, 0.02727, 0.02584, 0.02633, true, true],
    ["ZKC 20 Nov 11:00 bearish pass if small (red, 1%)", 0.02633, 0.02852, 0.02463, 0.02466, true, true],
    ["ZKC 20 Nov 23:00 bullish fail (red, 44%)", 0.02466, 0.02491, 0.02329, 0.024, false, false],
    ["ZKC 21 Nov 11:00 bullish pass (red hammer, 33% from top)", 0.024, 0.02412, 0.02235, 0.02354, false, true],
    ["ZKC 21 Nov 23:00 bearish pass (doji, 21%)", 0.02354, 0.0244, 0.02321, 0.02346, true, true],
    ["ZKC 22 Nov 11:00 bearish pass (red, 18%)", 0.02346, 0.02399, 0.02298, 0.02316, true, true],
    ["ZKC 22 Nov 23:00 bearish pass (red, 33%)", 0.02316, 0.02339, 0.02263, 0.02288, true, true],
    ["ZKC 23 Nov 11:00 'close to bullish' (red, 40%)", 0.02288, 0.02307, 0.02214, 0.02251, true, true],
    ["ZKC 23 Nov 23:00 bearish pass (green, 28%)", 0.02251, 0.02364, 0.02227, 0.02266, true, true],
    ["ZKC 24 Nov 11:00 bearish pass (green, 24%)", 0.02266, 0.02368, 0.02253, 0.02281, true, true],
    ["ZKC 24 Nov 23:00 bearish fail (red, 47%)", 0.02281, 0.02281, 0.0215, 0.02211, true, false],
    ["ZKC 24 Nov 23:00 bullish fail", 0.02281, 0.02281, 0.0215, 0.02211, false, false],
    ["ZKC 26 Nov 11:00 bearish pass (red, 16%)", 0.02213, 0.02251, 0.02189, 0.02199, true, true],
    ["ZKC 26 Nov 23:00 bearish fail (green, 50%)", 0.02199, 0.02273, 0.02185, 0.02229, true, false],
  ];
  for (const [label, o, h, l, c, short, want] of cases) ok(`A2: ${label} → ${want ? "pass" : "fail"}`, A2(o, h, l, c, short) === want);
}

// ---- Account: risk rules ----
const DAY = 864e5, T0 = Date.UTC(2026, 0, 5, 1); // 12:00 Melbourne
function sig(sym, tFill, R, opts = {}) {
  const tp1 = opts.tp1 ?? R > 0.1;
  const real = tp1 && R < 1.5 ? [{ t: tFill + 3600e3, R: 0.5, tp1: true }, { t: tFill + (opts.len || 7200e3), R: R - 0.5 }] : [{ t: tFill + (opts.len || 7200e3), R }];
  const v = { realizations: real, R, tp1Hit: tp1, open: false };
  return { symbol: sym, tf: opts.tf || "4H", dir: "Long", grade: "A-grade", score: opts.score || 5, fib: opts.fib || 0.5, fill: { t: tFill }, variants: { "trail|swing|0": v } };
}
const base = { ...BT.DEFAULTS, balance: 10000, riskPct: 1 };
{
  const a = BT.account([sig("A", T0, -1), sig("B", T0 + 3 * 3600e3, -1), sig("C", T0 + 5 * 3600e3, 2), sig("D", T0 + DAY, 2), sig("E", T0 + 2 * DAY, 2)], { ...base, splitRisk: false, maxTrades: 5, dailyLimitPct: 1.5 });
  const take = Object.fromEntries(a.rows.map((r) => [r.s.symbol, r.taken ? "taken" : r.skip]));
  ok("daily limit: after −2% on the day, the rest of the day is off", take.C.startsWith("Day off"));
  ok("…and the next day is a day off", take.D.startsWith("Day off"));
  ok("…trading resumes the day after", take.E === "taken");
  ok("daysOff counted once", a.stats.daysOff === 1);
}
{
  const a = BT.account([sig("A", T0, 2, { len: 10 * 3600e3, tp1: false }), sig("B", T0 + 3600e3, 2), sig("C", T0 + 3600e3, 2, { score: 9 })], { ...base, dailyLimitPct: 0 });
  const r = Object.fromEntries(a.rows.map((x) => [x.s.symbol, x]));
  ok("split rule: a 2nd trade while the 1st still carries risk is skipped", !r.B.taken && !r.C.taken && r.C.skip.includes("split"), r.C.skip);
  const b = BT.account([sig("B", T0, 2), sig("C", T0, 2)], { ...base, dailyLimitPct: 0 });
  ok("split rule: two entries at the same time share the risk (0.5% each)", b.rows.every((x) => x.taken && near(x.riskPct, 0.5, 1e-9)));
  const c = BT.account([sig("A", T0, 2), sig("B", T0 + 4 * 3600e3, 2)], { ...base, dailyLimitPct: 0 });
  ok("split rule: once the 1st trade's TP1 takes the risk off, the next gets full risk", c.rows[1].taken && near(c.rows[1].riskPct, 1, 1e-9));
  const d = BT.account([sig("B", T0, 2), sig("C", T0, 2), sig("D", T0, 2, { score: 9 })], { ...base, dailyLimitPct: 0, maxTrades: 2 });
  ok("max trades at once: the best two are taken", d.rows.find((x) => x.s.symbol === "D").taken && d.rows.filter((x) => x.taken).length === 2);
  const e = BT.account([sig("B", T0, 2, { tf: "1H" }), sig("B", T0, 2, { tf: "4H" })], { ...base, dailyLimitPct: 0 });
  ok("one trade per coin at a time (higher timeframe first)", e.rows.filter((x) => x.taken).length === 1 && e.rows.find((x) => x.taken).s.tf === "4H");
}
{
  const seq = [-1, -1, -1, 2, 2, 2, -1].map((R, k) => sig("S" + k, T0 + k * DAY, R));
  const a = BT.account(seq, { ...base, dailyLimitPct: 0, splitRisk: false, reduceTo: 0.5, winsBack: 2 });
  const risks = a.rows.map((r) => r.riskPct);
  ok("losing streak: after 3 losses risk halves, back to full after 2 wins", risks.join(",") === "1,1,1,0.5,0.5,1,1", risks.join(","));
  const seq2 = [-1, -1, 0, -1, -1].map((R, k) => sig("S" + k, T0 + k * DAY, R, { tp1: R === 0 }));
  const b = BT.account(seq2, { ...base, dailyLimitPct: 0, splitRisk: false });
  ok("a breakeven resets the losing streak (setting on)", b.stats.reductions === 0);
  const c = BT.account(seq2, { ...base, dailyLimitPct: 0, splitRisk: false, beResets: false });
  ok("…and doesn't when the setting is off", c.stats.reductions === 1);
}
{
  const a = BT.account([sig("A", T0, -1), sig("B", T0 + DAY, 2)], { ...base, dailyLimitPct: 0 });
  ok("equity and drawdown: −1% then +2%", near(a.stats.end, 10000 * 0.99 * 1.02, 0.01) && near(a.stats.maxDDPct, 1, 1e-9));
}

// ---- Replay on the real exported charts (smoke): runs, finds orders, never peeks ahead ----
{
  const IV = { "5": 3e5, "15": 9e5, "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, D: 864e5, W: 6048e5 };
  const dir = path.join(__dirname, "fixtures"); let orders = [], cut = null;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, f))), native = {};
    for (const iv in d.bybitRows) native[iv] = G.parseBybit(d.bybitRows[iv], IV[iv], d.now);
    const p = G.PRESETS.find((x) => x.entry === d.entry);
    const s = BT.coinSignals(d.symbol, 1e-7, native, d.now, [p], { ...BT.DEFAULTS, grades: "Both" }, 0, Infinity);
    orders = orders.concat(s);
    if (d.symbol === "HYPERUSDT") {
      // no look-ahead: cutting the data after the order's candle must give the same order
      const o = s[0], cutNow = o.placedT, nat2 = {};
      for (const iv in native) nat2[iv] = native[iv].filter((b) => b.t + IV[iv] <= cutNow).map((b) => ({ ...b, closed: true }));
      cut = { o, s2: BT.coinSignals(d.symbol, 1e-7, nat2, cutNow, [p], { ...BT.DEFAULTS, grades: "Both" }, 0, Infinity) };
    }
  }
  ok("replay finds orders on the real charts", orders.length >= 2, `${orders.length} orders`);
  ok("every order's TP1 sits within the 0.7 fib", orders.every((o) => o.fib <= 0.7));
  ok("no look-ahead: same order when the later candles are removed", cut && cut.s2.length && cut.s2[0].trigger === cut.o.trigger && cut.s2[0].stop === cut.o.stop && cut.s2[0].grade === cut.o.grade,
    cut ? `${cut.o.trigger} vs ${cut.s2[0]?.trigger}` : "");
}
// ---- ZKC 12H (owner's real trade, 12 Dec): the 17–18 Nov pump started the downtrend, so it isn't "erratic" ----
{
  const IV = { "720": 432e5, D: 864e5 };
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "ZKCUSDT_12H_2026-12-12-08-00.json"))), native = {};
  for (const iv in d.bybitRows) native[iv] = G.parseBybit(d.bybitRows[iv], IV[iv], d.now);
  const p = G.PRESETS.find((x) => x.entry === "12H");
  const s = BT.coinSignals(d.symbol, 1e-5, native, d.now, [p], { ...BT.DEFAULTS }, Date.UTC(2026, 11, 1), Date.UTC(2026, 11, 12));
  const o = s[0], v = o?.variants["trail|swing|0"];
  ok("ZKC: scanner A-grade despite the earlier pump; order = his trade (trigger 0.01834, stop 0.01899)", o && o.grade === "A-grade" && near(o.trigger, 0.01834, 1e-9) && o.stop === 0.01899, o ? `${o.grade} ${o.trigger} ${o.stop}` : "no order");
  ok("ZKC: TP1 hit, runner stopped at 0.01899 → breakeven, like his real trade", v && v.tp1Hit && Math.abs(v.R) < 0.05, v ? `R ${v.R}` : "");
}
// ---- HEI 8H (owner, 13 Dec): a pump-and-dump INSIDE the trend must reject (big bodies, not wicks) ----
{
  const IV = { "720": 432e5, D: 864e5 };
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "ZKCUSDT_12H_2026-12-12-08-00.json")));
  const rows = JSON.parse(JSON.stringify(d.bybitRows["720"]));
  // 2 Dec 00:00 UTC → big green pump candle; next candle dumps it all back (both mostly body)
  const k = rows.findIndex((r) => +r[0] === Date.UTC(2026, 11, 2));
  rows[k] = [rows[k][0], "0.0211", "0.0262", "0.0210", "0.0258", "1", "1"];
  rows[k - 1] = [rows[k - 1][0], "0.0258", "0.0259", "0.0205", "0.0210", "1", "1"];
  const native = { "720": G.parseBybit(rows, IV["720"], d.now), D: G.parseBybit(d.bybitRows.D, IV.D, d.now) };
  const p = G.PRESETS.find((x) => x.entry === "12H"), E = G.barsFor("12H", native, d.now).filter((b) => b.closed);
  const i = E.findIndex((b) => b.t === Date.UTC(2026, 11, 8, 12));
  const B = G.barsFor("Daily", native, d.now).filter((b) => b.closed && b.t + 864e5 <= E[i].t + 432e5);
  const r = G.evaluateBars(d.symbol, p, { entry: E.slice(Math.max(0, i - 299), i + 1), backup: B.slice(-300), context: B.slice(-300) });
  ok("pump-and-dump inside the trend (HEI-style) → Reject: freak candle / wild swings", r.grade === "Reject" && /freak|wild/.test((r.qualityNotes || []).join(" ")), `${r.grade} ${r.reason || ""}: ${(r.qualityNotes || []).join("; ")}`);
}
// ---- HEI 8H real export (13 Dec): repeated dumps and pumps inside the trend → Reject ----
{
  const IV = { "15": 9e5, "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, D: 864e5, W: 6048e5 };
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "HEIUSDT_8H_2026-12-13-03-48.json"))), native = {};
  for (const iv in d.bybitRows) native[iv] = G.parseBybit(d.bybitRows[iv], IV[iv], d.now);
  const r = G.evaluate(d.symbol, G.PRESETS.find((p) => p.entry === d.entry), { native, now: d.now });
  ok("HEI 8H: wild swings inside the trend → Reject (owner: 'way out of whack')", r.grade === "Reject" && /wild|freak/.test((r.qualityNotes || []).join(" ")), `${r.grade}: ${(r.qualityNotes || []).join("; ")}`);
}
// ---- Round number bonus: only where the pullback turned (owner, 14 Dec, JTO 2D short) ----
{
  const live = { c: -0.155 }; // short → long view (mirrored); round step 0.05 → 0.20 in the zone 0.185–0.235
  const never = G.roundNumberBonus(live, -0.185, -0.235, 0.01, true, -0.178);  // pullback topped at 0.178, never reached 0.20
  const through = G.roundNumberBonus(live, -0.185, -0.235, 0.01, true, -0.2065); // wick to 0.2065 went through 0.20
  const held = G.roundNumberBonus(live, -0.185, -0.235, 0.01, true, -0.1985);    // topped at 0.1985, just under 0.20
  ok("JTO-style: 0.20 doesn't count when the pullback topped at 0.178 (stop sits above 0.178)", !never.met, never.detail);
  ok("round number doesn't count when a wick went through it", !through.met && /went through/.test(through.detail), through.detail);
  ok("round number counts when the pullback reached it and turned", held.met, held.detail);
  const longHeld = G.roundNumberBonus({ c: 105 }, 101, 99, 2, false, 100.2), longBroke = G.roundNumberBonus({ c: 105 }, 101, 99, 2, false, 99.4);
  ok("long: round 100 counts when the pullback low turned just above it, not when it went below", longHeld.met && !longBroke.met, `${longHeld.detail} | ${longBroke.detail}`);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
