/* Taurian Trader — tests for the new Cradle picker. Run: node tests/picker.test.js */
"use strict";
const G = require("../engine.js"), P = require("../picker.js");
let pass = 0, fail = 0; const ok = (n, c, d = "") => { c ? pass++ : fail++; console.log(`  ${c ? "ok  " : "FAIL"} ${n}${c ? "" : " " + d}`); };
const NOW = Date.UTC(2027, 0, 2, 2, 10), MS = { "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, D: 864e5, W: 6048e5 };
const data = (cl, wick = 0.2) => { const native = {}; for (const iv in MS) { const s = Math.floor(NOW / MS[iv]) * MS[iv]; let prev = cl[0]; native[iv] = cl.map((c, i) => { const o = prev; prev = c; const t = s - (cl.length - 1 - i) * MS[iv]; return { t, o, h: Math.max(o, c) + wick, l: Math.min(o, c) - wick, c, closed: i < cl.length - 1 }; }); } return { native, now: NOW }; };
const flat = (n, p = 200) => Array.from({ length: n }, (_, i) => p + Math.sin(i * 1.7) * 0.8);
const walk = (a, ...legs) => { const o = [...a]; let p = o[o.length - 1]; for (const [n, s] of legs) for (let i = 0; i < n; i++) o.push(p += s); return o; };
// a new downtrend: chop, two pushes down, still at the low (far from the zone)
const fresh = walk(flat(120), [7, -1], [4, 0.9], [9, -1.5]);
let r = P.readTf("X", "1H", data(fresh));
ok("new short trend at its low is Watching, not hidden", r.status === "Watching" && r.direction === "Short" && /pullback/.test(r.wait.join()), JSON.stringify(r));
ok("chop before the turn doesn't sink it", r.score >= P.CFG.floor, r.score);
// the same trend after it pulls back to the zone
r = P.readTf("X", "1H", data(walk(fresh, [5, 1.05])));
ok("pulled back to the zone is Ready", r.status === "Ready", JSON.stringify({ s: r.status, w: r.wait, k: r.skip, z: r.setup }));
// pulled back to the zone, then moved away without a new low
r = P.readTf("X", "1H", data(walk(fresh, [5, 1.4], [3, -1.5])));
ok("set up and left the zone is gone", !r.status && /left the zone/i.test(r.skip || ""), JSON.stringify({ s: r.status, k: r.skip, z: r.setup }));
r = P.readTf("X", "1H", data(flat(160)));
ok("sideways chop is never shown", !(r.status && r.score >= P.CFG.floor), JSON.stringify(r));
// owner, 2 Jan 2027: Ready only when price touches the zone; a broken higher timeframe invalidates it; sideways is out
r = P.readTf("X", "1H", data(walk(fresh, [2, 1.05])));
ok("pulling back but not touching the zone yet is Watching", r.status === "Watching" && /pullback/.test(r.wait.join()), JSON.stringify({ s: r.status, k: r.skip, z: r.setup }));
{ const d = data(walk(fresh, [5, 1.05])), h4 = data(walk(flat(120), [6, 1.5], [5, -1.6], [8, 2.2], [9, -2.6])).native["240"]; d.native["240"] = h4; r = P.readTf("X", "1H", d);
  ok("4H making a higher high then a lower low invalidates the short", !r.status && /^4H structure/.test(r.skip || ""), JSON.stringify({ s: r.status, k: r.skip })); }
r = P.readTf("X", "1H", data(walk(fresh, ...Array.from({ length: 7 }, () => [[1, 0.5], [1, -0.4]]).flat())));
ok("no new low for a long while is sideways, not a trend", !r.status && /sideways/i.test(r.skip || ""), JSON.stringify({ s: r.status, k: r.skip }));
// 0.3: the pullback came near the zone, never touched it and turned away: move up
{ const st = walk(fresh, [3, 1.05], [3, -0.35]); r = P.readTf("X", "1H", data(st));
  ok("a pullback that stalls short of the zone is moved up", !r.status && /stalled/.test(r.skip || ""), JSON.stringify({ s: r.status, k: r.skip, z: r.setup })); }
// still at its low, with the old low it broke between price and the zone
{ const d = data(walk(flat(60), [8, -1.5], [8, 1.2], ...Array.from({ length: 10 }, () => [[1, 0.5], [1, -0.5]]).flat(), [6, 0.4], [7, -1], [4, 0.9], [12, -1.5])); r = P.readTf("X", "1H", d);
  ok("the level it broke is found, and sits between price and the zone", r.status === "Watching" && r.level && r.level.price > r.price && r.level.price < r.zone[1] + r.trend.typ, JSON.stringify({ s: r.status, k: r.skip, l: r.level })); }
{ const mkc = (sc, b) => ({ symbol: "S" + sc, best: { symbol: "S" + sc, tf: "1H", score: sc, rank: b, status: "Watching", wait: [] } });
  ok("a coin moved up a timeframe keeps its place", P.shortlist([mkc(95, 95), mkc(88, 99)]).watching[0].symbol === "S88"); }
// 0.4: jagged candles make a trend worse; price drifting along the averages isn't a pullback
{ const base = walk(flat(120), [7, -1], [4, 0.9], [12, -1.5]), jag = base.map((x, i) => (i > 120 && i % 2 ? x + 1.9 : x)), a = P.readTf("X", "1H", data(base)), b = P.readTf("X", "1H", data(jag));
  ok("matching colours beat mixed colours", a.trend.match > b.trend.match + 0.05 && a.score > b.score, `${a.trend.match} ${b.trend?.match}`); }
r = P.readTf("X", "1H", data(walk(fresh, ...Array.from({ length: 3 }, () => [[1, 0.35], [1, -0.25]]).flat())));
ok("running alongside the averages is not a pullback", !r.status && /alongside/.test(r.skip || ""), JSON.stringify({ s: r.status, k: r.skip }));
// only the MACD's lows count in a downtrend, and a low still being made isn't divergence yet
{ const weak = walk(flat(120), [10, -3], [8, 1.2], [14, -0.9]), still = walk(flat(120), [7, -1], [4, 0.9], [9, -1.5]);
  const mac = (cl) => P.macdDiverges(G.mirror(G.barsFor("1H", data(cl).native, NOW)), G.trendCheck(G.mirror(G.barsFor("1H", data(cl).native, NOW)), { minPull: 3 }).sw);
  ok("a lower low on a clearly weaker MACD low is divergence once the line turns", mac(walk(weak, [5, 0.8])) === true);
  ok("a MACD still falling to a new low is not divergence", mac(still) === false); }
// 0.5: price stuck beside the averages has no room to pull back; a broken Daily costs points but doesn't rule it out
r = P.readTf("X", "1H", data(walk(flat(120), [7, -1], [4, 0.9], ...Array.from({ length: 9 }, () => [[1, -0.55], [1, 0.1]]).flat())));
ok("stuck beside the averages is not shown", !r.status && /alongside/.test(r.skip || ""), JSON.stringify({ s: r.status, k: r.skip, a: r.trend?.age }));
{ const d = data(fresh), good = P.readTf("X", "30m", d).score; d.native.D = data(walk(flat(120), [6, 1.5], [5, -1.6], [8, 2.2], [9, -2.6])).native.D; const b = P.readTf("X", "30m", d);
  ok("a broken Daily lowers the score but keeps the setup", b.status === "Watching" && b.dailyBroken && Math.abs(good - b.score - P.CFG.dailyCost) < 1e-6, JSON.stringify({ s: b.status, good, b: b.score, db: b.dailyBroken })); }
// shorts and longs are judged the same way
const up = fresh.map((x) => 400 - x), a = P.readTf("X", "1H", data(fresh)), b = P.readTf("X", "1H", data(up));
ok("a mirrored long scores the same as the short", b.direction === "Long" && Math.abs(a.score - b.score) < 1e-6 && a.status === b.status, `${a.score} ${b.score}`);
// the list: better but further away beats worse but closer
const mk = (symbol, score, status) => ({ symbol, best: { symbol, tf: "1H", score, status, wait: [] } });
const L = P.shortlist([mk("NEAR", 70, "Ready"), ...Array.from({ length: P.CFG.maxShown }, (_, i) => mk("FAR" + i, 90 - i, "Watching"))]);
ok("a weaker Ready coin doesn't push in front of better ones still far away", L.ready.length === 0 && L.watching.length === P.CFG.maxShown);
ok("nothing good enough means an empty list", (() => { const e = P.shortlist([mk("A", 50, "Ready")]); return !e.ready.length && !e.watching.length; })());
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
