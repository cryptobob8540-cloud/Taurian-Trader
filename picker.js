/* Taurian Trader — new Cradle picker (test version, started 2 Jan 2027).
 * How it thinks, in order (owner, 2 Jan 2027):
 *   1. Find the best trends on every coin and timeframe, no matter how far price is from the zone.
 *   2. Keep one timeframe per coin: the one where the trend is cleanest.
 *   3. Then run the Cradle checklist and say where the setup is: Ready / Watching. Set up and left = gone.
 *   4. Show only the best few. A weaker coin never fills the gap because it happens to be closer.
 * Reuses the candle, swing, MACD and stage code in engine.js; engine.js itself is not changed.
 * Every rule is written for longs; shorts use mirrored candles. */
(function (root) {
  "use strict";
  const G = typeof module !== "undefined" && module.exports ? require("./engine.js") : root.GPEngine;

  const CFG = {
    tfs: ["30m", "1H", "2H", "3H", "4H", "6H", "8H", "12H", "16H", "Daily", "2D"],
    floor: 65,            // below this the trend isn't good enough to show at all (0–100)
    maxShown: 8,          // never more than this many coins on the list
    minMove: 5,           // the move since the turn must be at least this many typical candles
    minAge: 5,            // EMAs in order for at least this many closed candles
    minPull: 1.5,         // a dip counts as a pullback from this size (typical candles)
    staleAfter: 8,       // no new high/low for more than this many candles = gone sideways (owner, 2 Jan: KITE Daily, 16 candles).
                          // His graded Valids: 8 at most, and 5 at most on his 2 Jan watchlist
    sameClean: 3, readyEdge: 5, throughCost: 10, // choosing between one coin's timeframes (points)
    tinyNew: 0.5,         // after the zone was touched, a new high/low this small is not a new setup
    turnLook: 30,         // the turn is searched up to this many candles before the EMAs crossed
  };
  const SIDEWAYS = "No new push for a while: going sideways";
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ramp = (x, lo, hi) => clamp((x - lo) / (hi - lo));
  const presetFor = (tf) => G.PRESETS.find((p) => p.entry === tf);

  // ---------- 1. How good is the trend? Judged only from where it turned. ----------
  // L = long-view candles (mirrored for a short), last one may be forming.
  function readTrend(L) {
    const C = L.filter((b) => b.closed), n = C.length - 1;
    if (C.length < 60) return null;
    const cl = C.map((b) => b.c), e10 = G.ema(cl, 10), e20 = G.ema(cl, 20);
    let age = 0; for (let i = n; i >= 20 && e10[i] > e20[i]; i--) age++;
    if (age < CFG.minAge) return null;
    const cross = n - age + 1;
    let turn = cross; for (let i = cross; i >= Math.max(0, cross - CFG.turnLook); i--) if (C[i].l < C[turn].l) turn = i;
    const seg = C.slice(turn), typ = G.median(seg.slice(-60).map((b) => b.h - b.l)) || 1e-12;
    let top = turn; for (let i = turn; i <= n; i++) if (C[i].h >= C[top].h) top = i;
    const live = L[L.length - 1], liveTop = !live.closed && live.h > C[top].h;
    const move = (Math.max(C[top].h, liveTop ? live.h : -Infinity) - C[turn].l) / typ;
    const since = liveTop ? 0 : n - top;
    // smooth: how directly price travelled from the turn to its extreme
    let path = 0; for (let i = turn + 1; i <= top; i++) path += Math.abs(C[i].c - C[i - 1].c);
    const smooth = path > 0 ? (C[top].c - C[turn].c) / path : 0;
    // holds: closes on the trend side of the 20 EMA since the EMAs crossed (the 20 EMA moves the trend's way on
    // exactly those candles, so this covers "steady" too)
    let side = 0; for (let i = cross; i <= n; i++) if (C[i].c > e20[i]) side++;
    const holds = side / age;
    // steps: pushes to a new high separated by proper pullbacks that stay above the last pullback's low
    let hi = C[turn].h, lo = Infinity, hiI = turn, steps = 1, lastLow = C[turn].l, broke = 0;
    for (let i = turn + 1; i <= n; i++) {
      if (C[i].h > hi) {
        if (hi - lo >= CFG.minPull * typ && i - hiI >= 3) { steps++; if (lo <= lastLow) broke++; lastLow = lo; }
        hi = C[i].h; hiI = i; lo = Infinity;
      } else lo = Math.min(lo, C[i].l);
    }
    // rough: wicks and hard candles against the trend, in typical-candle units
    let wick = 0, worst = 0, rng = 0;
    for (const b of seg) { wick += b.h - b.l - Math.abs(b.c - b.o); rng += b.h - b.l; }
    for (let i = Math.max(turn + 1, cross - 3); i <= top; i++) worst = Math.max(worst, (C[i].o - C[i].c) / typ, C[i].h - C[i].l > 4 * typ ? (C[i].h - Math.max(C[i].o, C[i].c)) / typ : 0);
    const wicks = rng > 0 ? wick / rng : 1;
    // cleared an old level: the move went past everything in the 60 candles before the turn's own high
    const old = C.slice(Math.max(0, turn - 60), Math.max(0, turn - 3));
    const level = old.length >= 20 && C[top].h > Math.max(...old.map((b) => b.h));
    const push = (C[top].h - e10[top]) / typ; // how far the last push got away from the zone
    const parts = {
      strong: 15 * ramp(move, 4, 12),
      smooth: 15 * ramp(smooth, 0.15, 0.4), // one straight drop isn't better than a staircase
      holds: 25 * ramp(holds, 0.6, 0.95),
      steps: 20 * (steps >= 3 ? 1 : steps === 2 ? 0.7 : 0.5) * (broke ? 0.7 : 1), // the staircase: push, pullback, push
      push: 10 * ramp(push, 0.5, 2.5),
      tidy: 15 * (0.5 * (1 - ramp(wicks, 0.4, 0.65)) + 0.5 * (1 - ramp(worst, 1.5, 4))),
    };
    const score = Object.values(parts).reduce((a, b) => a + b, 0);
    const why = move < CFG.minMove ? "The move is too small" : since > CFG.staleAfter ? SIDEWAYS : null;
    return { score, parts, why, age, move, since, smooth, holds, steps, wicks, worst, push, level, typ, turnT: C[turn].t, topT: liveTop ? live.t : C[top].t };
  }

  // ---------- 3. Where is the setup, and does it pass the checklist? ----------
  const GONE = new Set(["Left the zone", "Broken", "Dropped", "Sideways"]);
  function readSetup(L, B, X, swE) {
    const st = G.stage(L, swE.typ, swE.sw), live = L[L.length - 1];
    const away = Math.max(0, (live.l - st.near) / swE.typ);
    let gone = GONE.has(st.stage) ? st.stage : null;
    // already bounced from the zone, and only just poked to a new high: the same setup, not a new one
    if (!gone) {
      const highs = swE.sw.filter((s) => s.type === "H"), e10 = G.ema(L.map((b) => b.c), 10);
      const h = L.findIndex((b) => b.t === st.legT), prev = [...highs].reverse().find((s) => s.i < h - 1);
      if (h > 0 && prev && L[h].h > prev.p && L[h].h - prev.p < CFG.tinyNew * swE.typ && L.slice(prev.i + 1, h).some((b, j) => b.l <= e10[prev.i + 1 + j])) gone = "Left the zone";
    }
    const get = (r, name) => r.checks.find((c) => c.name.startsWith(name));
    const tb = G.trendCheck(B, { backup: true }), tx = X ? G.trendCheck(X, { context: true }) : null;
    const order = (bars) => { const c = bars.filter((b) => b.closed).map((b) => b.c); if (c.length < 20) return null; return G.ema(c, 10)[c.length - 1] > G.ema(c, 20)[c.length - 1]; };
    const diverged = (r) => /^Divergent/.test(get(r, "MACD")?.detail || "");
    const pass = {
      macd: !diverged(swE), backupMacd: !diverged(tb),
      backupOrder: order(B) === true,
      // structure on the higher timeframes, not just their averages (owner, 2 Jan: SLP 30m, the 4H made a higher high
      // and then a lower low, which invalidates it). On his 2 Jan watchlist 14 of 14 pass the first, 13 of 14 the second.
      backupStructure: !!get(tb, "Structure")?.pass,
      context: !tx || !!tx.pass,
    };
    return { stage: st.stage, gone, away, near: st.near, far: st.far, pass };
  }

  // One coin on one timeframe.
  function readTf(symbol, tf, data) {
    const p = presetFor(tf), raw = G.barsFor(tf, data.native, data.now);
    const out = { symbol, tf, backup: p.backup, context: p.context };
    const c = raw.filter((b) => b.closed).map((b) => b.c);
    if (c.length < 60) return { ...out, skip: "Not enough history" };
    const long = G.ema(c, 10)[c.length - 1] > G.ema(c, 20)[c.length - 1];
    out.direction = long ? "Long" : "Short";
    const M = (b) => (long ? b : G.mirror(b)), L = M(raw);
    const t = readTrend(L);
    if (!t) return { ...out, skip: "EMAs only just crossed" };
    out.trend = t; out.score = t.score;
    if (t.why) return { ...out, skip: t.why };
    const te = G.trendCheck(L, { minPull: 3 });
    if (!te.typ) return { ...out, skip: "Not enough history" };
    const s = readSetup(L, M(G.barsFor(p.backup, data.native, data.now)), M(G.barsFor(p.context, data.native, data.now)), te);
    out.setup = s;
    out.price = raw[raw.length - 1].c; out.zone = long ? [s.near, s.far] : [-s.near, -s.far];
    // entry candle: the last closed candle is small, in the zone and closed the trend's way, and isn't broken yet
    const k = L.length - 1, e = L[k].closed ? L[k] : L[k - 1], cl = L.map((b) => b.c), a10 = G.ema(cl, 10), ei = L.indexOf(e);
    out.entryCandle = e.l <= a10[ei] && e.c > e.o && e.h - e.l <= te.typ && (e === L[k] || L[k].h <= e.h);
    out.nextClose = raw[raw.length - 1].t + G.TF[tf].ms;
    if (s.gone) return { ...out, skip: s.gone === "Left the zone" ? "Already set up and left the zone" : s.gone === "Sideways" ? "Drifting sideways around the zone" : "Went through the zone" };
    if (!s.pass.context) return { ...out, skip: `${p.context} structure doesn't agree` };
    if (!s.pass.backupStructure) return { ...out, skip: `${p.backup} structure doesn't agree` };
    if (!s.pass.macd) return { ...out, skip: "MACD diverges" };
    const wait = [];
    if (s.stage !== "In the zone" && s.stage !== "Through the zone") wait.push("waiting for the pullback");
    if (!s.pass.backupMacd) wait.push(`${p.backup} MACD diverges`);
    if (!s.pass.backupOrder) wait.push(`${p.backup} averages not in order yet`);
    if (s.stage === "Through the zone") wait.push("live candle is through the zone");
    out.status = wait.length ? "Watching" : "Ready"; out.wait = wait;
    // the higher timeframes disagreeing makes it a worse trade, not just a later one
    out.score = Math.max(0, t.score - (s.pass.backupOrder ? 0 : 8) - (s.pass.backupMacd ? 0 : 8));
    return out;
  }

  // ---------- 2. One timeframe per coin ----------
  function readCoin(symbol, data, tfs = CFG.tfs) {
    const all = tfs.map((tf) => { try { return readTf(symbol, tf, data); } catch (e) { return { symbol, tf, skip: "Couldn't read: " + e.message }; } });
    // the same sideways patch has half as many candles on a timeframe twice the size (KITE: 16 on the Daily, 8 on the 2D)
    const flat = all.filter((r) => r.skip === SIDEWAYS);
    for (const r of all) if (r.status && flat.some((f) => f.direction === r.direction && G.TF[f.tf].ms * 2 === G.TF[r.tf].ms)) { delete r.status; r.skip = SIDEWAYS; }
    const ok = all.filter((r) => r.status);
    // Within a few points the trends are equally clean: then the timeframe that is ready wins, and after that the
    // smaller one. If price has gone through the zone on a small timeframe, the setup moves up to a bigger one
    // (owner, 2 Jan, CFG: "i move up TFs and see if its valid").
    const val = (r) => r.score + (r.status === "Ready" ? CFG.readyEdge : 0) - (r.setup.stage === "Through the zone" ? CFG.throughCost : 0);
    const top = Math.max(...ok.map(val)), best = ok.find((r) => val(r) >= top - CFG.sameClean) || null; // ok runs small → big
    return { symbol, all, best };
  }

  // ---------- 4. The list ----------
  // Ranked on trend quality alone. Being close to the zone never lifts a coin up the list.
  function shortlist(coins) {
    const ranked = coins.map((c) => c.best).filter((b) => b && b.score >= CFG.floor).sort((a, b) => b.score - a.score || (b.turnover || 0) - (a.turnover || 0));
    const shown = ranked.slice(0, CFG.maxShown);
    return { ready: shown.filter((r) => r.status === "Ready"), watching: shown.filter((r) => r.status === "Watching"), good: ranked.length, ranked };
  }

  const API = { CFG, readTrend, readTf, readCoin, shortlist };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.TTPicker = API;
})(typeof self !== "undefined" ? self : this);
