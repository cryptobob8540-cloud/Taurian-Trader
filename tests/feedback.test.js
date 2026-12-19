/* Feedback module tests (pure parts). Run: node tests/feedback.test.js */
"use strict";
const fs = require("fs"), path = require("path"), G = require("../engine.js"), F = require("../feedback.js");
// v0.11.0: these examples were checked by the owner under the 2-candle entry rule; the 3-candle rule is tested separately.
G.CFG.entryPullbackCandles = 2;
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { cond ? pass++ : fail++; console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`); };
const IV = { "5": 3e5, "15": 9e5, "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, D: 864e5, W: 6048e5 };

// codes
const all = F.CODES.flatMap((c) => c.items.map(([k]) => k));
ok("60 rejection codes F01–F60, in order, no Missed Setup codes", all.length === 60 && all[0] === "F01" && all[59] === "F60" && all.every((k, i) => k === `F${String(i + 1).padStart(2, "0")}`) && !all.some((k) => k.startsWith("M")));
ok("3 assessment types only (amendment: no Missed Setup)", Object.keys(F.TYPES).join() === "valid,borderline,incorrect");

// snapshot of a real alert: ZKC 12H at the owner's entry close, with LATER candles present in the raw data
const d = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "ZKCUSDT_12H_2026-12-12-08-00.json")));
const cut = Date.UTC(2026, 11, 8, 12) + 6 * 36e5; // 8 Dec 18:00 UTC: the 8 Dec 12:00 candle is live
const rowsAt = (now) => { const o = {}; for (const iv in d.bybitRows) o[iv] = d.bybitRows[iv].filter((r) => +r[0] <= now).map((r) => { if (+r[0] + IV[iv] > now) return [r[0], r[1], r[2], r[3], r[1], r[5], r[6]]; return r; }); return o; };
const nativeAt = (now) => { const rows = rowsAt(now), n = {}; for (const iv in rows) n[iv] = G.parseBybit(rows[iv], IV[iv], now); return n; };
const p = G.PRESETS.find((x) => x.entry === "12H");
const a = G.evaluate("ZKCUSDT", p, { now: cut, native: nativeAt(cut) });
a.tick = 0.00001; a.dataNow = cut;
ok("ZKC 8 Dec 18:00 UTC is an A-grade short alert (setup)", a.alert && a.direction === "Short" && a.grade === "A-grade", `${a.alert} ${a.direction} ${a.grade} ${a.stage}`);

// (1) the scan's own download (exact)
const snap = F.snapshot(a, { rows: rowsAt(cut), now: cut }, false);
const maxT = (s) => Math.max(...Object.values(s.timeframes).flatMap((t) => t.bars.map((b) => b[0])));
ok("snapshot never contains a candle opening after the scan time", maxT(snap) <= cut);
const E = snap.timeframes["12H"];
ok("entry timeframe keeps ≥ 200 candles with EMA10/EMA20/MACD", E.bars.length >= 200 && E.bars.every((b) => b.length === 9), `${E.bars.length}`);
ok("last entry candle = the alert's live candle, marked not closed", E.bars[E.bars.length - 1][0] === a.live.t && E.bars[E.bars.length - 1][5] === 0);
ok("raw Bybit rows kept for full reconstruction (warm-up history)", snap.rawRows["720"].length >= 250 && snap.rawRows["720"].every((r) => +r[0] <= cut));

// (2) re-downloaded later: Bybit returns the FINAL values of candles that were still forming at the scan
const later = { rows: {}, now: cut }; for (const iv in d.bybitRows) later.rows[iv] = d.bybitRows[iv].filter((r) => +r[0] <= cut); // final OHLC, incl. forming ones
const snap2 = F.snapshot(a, later, true);
const live2 = snap2.timeframes["12H"].bars.at(-1);
ok("re-download: entry live candle restored from the alert (not its later final values)", live2[0] === a.live.t && live2[4] === a.live.c && live2[2] === a.live.h && live2[5] === 0, `${live2[4]} vs ${a.live.c}`);
const dailyLast = snap2.timeframes["Daily"].bars.at(-1);
ok("re-download: other timeframes keep only candles that had closed by the scan", dailyLast[5] === 1 && dailyLast[0] + IV.D <= cut);
ok("re-download is flagged in the record", snap2.refetched && snap2.notes.length === 1);

// (3) EMA values in the snapshot = engine's own values at that moment (not recomputed with later data)
const closes = G.barsFor("12H", nativeAt(cut), cut).map((b) => b.c), e20 = G.ema(closes, 20);
ok("EMA20 at the live candle matches the engine at scan time", Math.abs(E.bars.at(-1)[7] - e20.at(-1)) < 1e-9);

// measurements
const m = snap.measures;
ok("measurements: typical range, ATR, candle shape, EMA separation/slope, pullback depth", m.typicalRange > 0 && m.atr14 > 0 && m.liveCandle && m.ema.separationVsTypical >= 0 && m.pullback && m.pullback.depthVsTypical > 0, JSON.stringify(m.pullback));

// indicative order = owner's calculator (EDGE: trigger 0.1665, stop 0.1865 → limit 0.166167, TP1 0.14565)
const ord = F.indicativeOrder({ direction: "Short", live: { l: 0.1666, h: 0.17 } }, { measures: { pullback: { pullbackExtreme: 0.1864 } } }, 0.0001);
ok("indicative order matches the owner's calculator (EDGE)", Math.abs(ord.trigger - 0.1665) < 1e-9 && Math.abs(ord.limit - 0.166167) < 1e-9 && Math.abs(ord.stop - 0.1865) < 1e-9 && Math.abs(ord.tp1BreakevenAt1R - 0.14565) < 2e-5, JSON.stringify(ord));
const ordL = F.indicativeOrder({ direction: "Long", live: { l: 1, h: 1.05 } }, { measures: { pullback: { pullbackExtreme: 0.95 } } }, 0.01);
ok("long order: stop below the pullback, TP1 above the limit", ordL.stop === 0.94 && ordL.trigger === 1.06 && ordL.tp1BreakevenAt1R > ordL.limit);

// record + exports
const rec = F.buildRecord(a, { raw: { rows: rowsAt(cut), now: cut }, refetched: false, scanAt: cut + 60e3, version: "v0.8.0", settings: { CFG: G.CFG }, manual: { type: "incorrect", codes: ["F17", "F03"], notes: 'too deep, "messy"' } });
ok("record: general / scanner / technical / manual sections", rec.general.symbol === "ZKCUSDT" && rec.general.scannerVersion === "v0.8.0" && rec.scanner.classification === "A-grade" && rec.scanner.original.checks.length > 0 && rec.technical.timeframes["12H"] && rec.manual.codes.join() === "F03,F17");
ok("record key ties the assessment to this alert (symbol|TF|direction|signal candle)", rec.key === `ZKCUSDT|12H|Short|${a.live.t}`);
ok("record survives JSON round trip (export → import)", JSON.parse(F.toJSON([rec])).assessments[0].technical.timeframes["12H"].bars.length === E.bars.length);
const csv = F.toCSV([rec]).split("\n");
ok("CSV: header + 1 row, notes with quotes escaped", csv.length === 2 && csv[0].startsWith("id,assessedAt,symbol") && csv[1].includes('"too deep, ""messy"""'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
