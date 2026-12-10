/* Taurian Trader — real-chart regression test. Run: node tests/calibration.test.js
 * Charts exported from the app on 10 Dec 2026 with the owner's verdicts (project log Rounds 8–9).
 * pass = he wants it (A-grade); fail = shouldn't be A-grade or Be aware. */
"use strict";
const fs = require("fs"), path = require("path"), G = require("../engine.js");
const IV = { "5": 3e5, "15": 9e5, "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, D: 864e5, W: 6048e5 };
const VERDICT = { RENDER: "pass", HYPER: "pass", XAG: "pass", ORCL: "pass", GRASS: "pass", SUN: "pass",
  AVGO: "fail", MUBARAK: "fail", BAN: "fail", NET: "fail", MMT: "fail", RAVE: "fail" };
const dir = path.join(__dirname, "fixtures");
let pass = 0, fail = 0;
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
  const d = JSON.parse(fs.readFileSync(path.join(dir, f)));
  const sym = d.symbol.replace("USDT", ""), want = VERDICT[sym];
  if (!want) continue;
  const native = {}; for (const iv in d.bybitRows) native[iv] = G.parseBybit(d.bybitRows[iv], IV[iv], d.now);
  const r = G.evaluate(d.symbol, G.PRESETS.find((p) => p.entry === d.entry), { now: d.now, native });
  const ok = want === "pass" ? r.grade === "A-grade" : r.grade === "Reject" || !r.trending;
  ok ? pass++ : fail++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${sym} ${d.entry} (${want}) → ${r.grade}: ${(r.qualityNotes || []).join("; ")}`);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
