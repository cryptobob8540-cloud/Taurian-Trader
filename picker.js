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
    floor: 60,            // below this the trend isn't good enough to show at all (0–100)
    maxShown: 8,          // never more than this many coins on the list
    minMove: 5,           // the move since the turn must be at least this many typical candles
    minAge: 5,            // EMAs in order for at least this many closed candles
    minPull: 1.5,         // a dip counts as a pullback from this size (typical candles)
    staleAfter: 8,       // no new high/low for more than this many candles = gone sideways (owner, 2 Jan: KITE Daily, 16 candles).
                          // His graded Valids: 8 at most, and 5 at most on his 2 Jan watchlist
    sameClean: 6, cleanPick: 20, readyEdge: 5, throughCost: 10, // choosing between one coin's timeframes (points)
    dailyCost: 6,         // points off when the Daily has broken the other way (30m to 4H setups)
    carry: 80,            // a coin moved up a timeframe gets that credit only if the bigger timeframe is this good itself
    tinyNew: 0.5,         // after the zone was touched, a new high/low this small is not a new setup
    turnLook: 30,         // the turn is searched up to this many candles before the EMAs crossed
  };
  // Pullback stalls (owner feedback for 0.3): it ran a while, came near the zone, and has turned away again.
  const STALL = { run: 4, near: 1.25, turned: 3, newPush: 1 };
  const STALLED = "The pullback stalled before a clean touch: look a timeframe up";
  const HUGGING = "Running alongside the averages, no clear pullback: look a timeframe up";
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
    const shape = Object.values(parts).reduce((a, b) => a + b, 0);
    const match = matching(C, turn, typ);
    const why = move < CFG.minMove ? "The move is too small" : since > CFG.staleAfter ? SIDEWAYS : null;
    // matching candle colours are 30% of the score (owner feedback for 0.4: what "cleaner" means)
    return { score: 0.7 * shape + 30 * ramp(match, 0.6, 0.9), shape, match, parts, why, age, move, since, smooth, holds, steps, wicks, worst, push, level, typ, turnT: C[turn].t, topT: liveTop ? live.t : C[top].t };
  }

  // Matching colours: on each leg since the turn, the share of candle body that goes the leg's way. A clean leg is one
  // colour; a jagged one is mixed (owner feedback for 0.4). A leg ends when price comes back 2 typical candles.
  function matching(C, turn, typ) {
    const legs = [], n = C.length - 1; let dir = 1, st = turn, ext = turn;
    for (let i = turn + 1; i <= n; i++) {
      const on = dir > 0 ? C[i].h >= C[ext].h : C[i].l <= C[ext].l, back = dir > 0 ? C[ext].h - C[i].l : C[i].h - C[ext].l;
      if (on) ext = i; else if (back >= 2 * typ) { legs.push([dir, st, ext]); st = ext; ext = i; dir = -dir; }
    }
    legs.push([dir, st, ext]);
    let sum = 0, len = 0;
    for (const [d, a, b] of legs) {
      if (b <= a) continue;
      let good = 0, all = 0;
      for (let i = a + 1; i <= b; i++) { const body = C[i].c - C[i].o, big = Math.abs(body) >= 0.1 * (C[i].h - C[i].l); all += Math.abs(body); if (big && Math.sign(body) === d) good += Math.abs(body); }
      sum += (all ? good / all : 1) * (b - a); len += b - a;
    }
    return len ? sum / len : 0.5;
  }

  // Price runs alongside the averages: they caught up with it, it didn't pull back to them (owner feedback for 0.4).
  function hugging(L, t) {
    const a10 = G.ema(L.map((b) => b.c), 10), n = L.length - 1, top = L.findIndex((b) => b.t === t.topT);
    // within a typical candle of the 10 EMA on 7 of the last 8 candles: no room for a pullback
    let near = 0; for (let i = n - 7; i <= n; i++) if ((L[i].l - a10[i]) / t.typ < 1) near++;
    if (near >= 7) return true;
    if (top < 1 || n - top < 5 || (L[n].l - a10[n]) / t.typ > 1.25) return false;
    const price = L[top].h - Math.min(L[n].c, L[n].o), averages = a10[n] - a10[top];
    return averages > 0 && price / (price + averages) < 0.4;
  }

  // Did the pullback stall on this timeframe? L is the long view, t the trend read.
  function stalled(L, t) {
    const a10 = G.ema(L.map((b) => b.c), 10), n = L.length - 1;
    const run = (from, to) => { // candles after the high at `from`, up to `to`
      let at = from + 1, best = Infinity; // at: the deepest candle of the pullback; best: the closest it got to the 10 EMA
      for (let i = from + 1; i <= to; i++) { if (L[i].l < L[at].l) at = i; best = Math.min(best, (L[i].l - a10[i]) / t.typ); }
      return { len: to - from, best, at };
    };
    const top = L.findIndex((b) => b.t === t.topT); if (top < 1) return false;
    const now = run(top, n), turnedAway = (x, to) => x.len >= STALL.run && x.best > 0 && x.best <= STALL.near && to - x.at >= STALL.turned;
    if (turnedAway(now, n)) return true;
    // it turned away and has only just poked to a new high: still the same stalled pullback
    if (n - top > 1) return false;
    let prev = -1; for (let i = top - 1; i >= Math.max(0, top - 12); i--) if (prev < 0 || L[i].h > L[prev].h) prev = i;
    if (prev < 0 || L[top].h - L[prev].h > STALL.newPush * t.typ) return false;
    return turnedAway(run(prev, top), top);
  }

  // The level this move broke: the nearest old swing high now under price, on the higher timeframes (owner feedback for 0.3).
  function brokenLevel(frames, price, far, typ, turnT) {
    let best = null;
    for (const f of frames) for (const s of f.sw) {
      if (s.type !== "H" || f.bars[s.i].t >= turnT) continue;
      if (s.p >= price - 0.5 * typ || s.p < far - typ) continue;
      if (!best || s.p > best.p) best = { p: s.p, tf: f.tf };
    }
    return best;
  }

  // MACD in the trend's direction only (owner feedback after 0.4): in a downtrend compare price's lows with the MACD's
  // lows; the MACD's highs don't count. The MACD bottoms a few candles after price, so each low is the lowest the line
  // reached from that price low until price's next swing, and the latest one isn't judged while the line is still going.
  function macdDiverges(L, sw) {
    const m = G.macdLine(L.map((b) => b.c)), n = L.length - 1, hs = sw.filter((s) => s.type === "H");
    const lastLow = [...sw].reverse().find((s) => s.type === "L"), pts = hs.map((s) => ({ i: s.i, p: s.p }));
    if (lastLow) { let b = -1; for (let i = lastLow.i + 1; i <= n; i++) if (b < 0 || L[i].h > L[b].h) b = i; if (b > 0 && (!pts.length || (b > pts[pts.length - 1].i && L[b].h > pts[pts.length - 1].p))) pts.push({ i: b, p: L[b].h }); }
    const cur = pts[pts.length - 1], prev = cur && [...pts].reverse().find((x) => x.i < cur.i && x.p < cur.p);
    if (!prev) return false;
    const top = (i, end) => { let v = -Infinity; for (let k = Math.max(0, i - 2); k <= end; k++) if (m[k] > v) v = m[k]; return v; };
    const nextLow = sw.find((s) => s.type === "L" && s.i > prev.i), was = top(prev.i, nextLow ? nextLow.i : prev.i), now = top(cur.i, n);
    return Number.isFinite(was) && now < was && m[n] < now; // the line has turned without getting past its last low/high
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
    // a wick into the zone with price still hovering beside it hasn't left yet (owner feedback for 0.3: wait for it
    // to come further into the zone so the stop fits)
    let hover = false;
    if (gone === "Left the zone" && st.stage === "Left the zone") {
      const a10 = G.ema(L.map((b) => b.c), 10), n = L.length - 1, touch = [0, 1, 2].filter((k) => L[n - k].l <= a10[n - k]);
      if (touch.length && away <= 0.75 && ![0, 1, 2, 3, 4, 5].some((k) => L[n - k].closed && L[n - k].c < a10[n - k])) { gone = null; hover = true; }
    }
    const tb = G.trendCheck(B, { backup: true }), tx = X ? G.trendCheck(X, { context: true }) : null;
    const order = (bars) => { const c = bars.filter((b) => b.closed).map((b) => b.c); if (c.length < 20) return null; return G.ema(c, 10)[c.length - 1] > G.ema(c, 20)[c.length - 1]; };
    const pass = {
      macd: !macdDiverges(L, swE.sw), backupMacd: !macdDiverges(B, tb.sw || []),
      backupOrder: order(B) === true,
      // structure on the higher timeframes, not just their averages (owner, 2 Jan: SLP 30m, the 4H made a higher high
      // and then a lower low, which invalidates it). On his 2 Jan watchlist 14 of 14 pass the first, 13 of 14 the second.
      backupStructure: !!get(tb, "Structure")?.pass,
      context: !tx || !!tx.pass,
    };
    // "no higher high yet" is a trend still to be confirmed; a broken swing is one that failed
    const cs = tx && get(tx, "Structure");
    const unconfirmed = !pass.context && !!cs && !cs.pass && /^No (higher high|lower low)/.test(cs.detail);
    return { stage: st.stage, gone, hover, unconfirmed, swB: tb.sw, swX: tx && tx.sw, away, near: st.near, far: st.far, pass };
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
    const B = M(G.barsFor(p.backup, data.native, data.now)), X = M(G.barsFor(p.context, data.native, data.now));
    const { swB, swX, ...s } = readSetup(L, B, X, te);
    out.setup = s;
    const lv = brokenLevel([{ tf: p.backup, bars: B, sw: swB || [] }, { tf: p.context, bars: X, sw: swX || [] }], L[L.length - 1].c, s.far, te.typ, t.turnT);
    if (lv) out.level = { price: Math.abs(lv.p), tf: lv.tf };
    out.price = raw[raw.length - 1].c; out.zone = long ? [s.near, s.far] : [-s.near, -s.far];
    // entry candle: the last closed candle is small, in the zone and closed the trend's way, and isn't broken yet
    const k = L.length - 1, e = L[k].closed ? L[k] : L[k - 1], cl = L.map((b) => b.c), a10 = G.ema(cl, 10), ei = L.indexOf(e);
    out.entryCandle = e.l <= a10[ei] && e.c > e.o && e.h - e.l <= te.typ && (e === L[k] || L[k].h <= e.h);
    out.nextClose = raw[raw.length - 1].t + G.TF[tf].ms;
    if (s.gone) return { ...out, skip: s.gone === "Left the zone" ? "Already set up and left the zone" : s.gone === "Sideways" ? "Drifting sideways around the zone" : "Went through the zone" };
    if (hugging(L, t)) return { ...out, skip: HUGGING };
    if (stalled(L, t)) return { ...out, skip: STALLED };
    if (!s.pass.context && !s.unconfirmed) return { ...out, skip: `${p.context} structure doesn't agree` };
    if (!s.pass.backupStructure) return { ...out, skip: `${p.backup} structure doesn't agree` };
    if (!s.pass.macd) return { ...out, skip: "MACD diverges" };
    const wait = [];
    if (s.hover) wait.push("only wicked into the zone: waiting for price to come further in");
    else if (s.stage !== "In the zone" && s.stage !== "Through the zone") wait.push(lv ? `waiting for the pullback, the level it broke is ${+out.level.price.toPrecision(4)}` : "waiting for the pullback");
    if (s.unconfirmed) wait.push(`${p.context} trend not confirmed yet`);
    if (!s.pass.backupMacd) wait.push(`${p.backup} MACD diverges`);
    if (!s.pass.backupOrder) wait.push(`${p.backup} averages not in order yet`);
    if (s.stage === "Through the zone") wait.push("live candle is through the zone");
    out.status = wait.length ? "Watching" : "Ready"; out.wait = wait;
    // the higher timeframes disagreeing makes it a worse trade, not just a later one
    // the Daily has broken the other way: it can still work, but a trend the Daily agrees with comes first
    let dailyBroken = false;
    if (G.TF[tf].ms <= G.TF["4H"].ms && p.context !== "Daily") {
      const D = M(G.barsFor("Daily", data.native, data.now));
      const st = D.filter((b) => b.closed).length >= 25 && G.trendCheck(D, { context: true }).checks.find((c) => c.name === "Structure");
      dailyBroken = !!st && !st.pass && !/^(No |Not enough)/.test(st.detail);
    }
    out.dailyBroken = dailyBroken;
    out.score = Math.max(0, t.score - (s.pass.backupOrder ? 0 : 8) - (s.pass.backupMacd ? 0 : 8) - (s.unconfirmed ? 15 : 0) - (dailyBroken ? CFG.dailyCost : 0));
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
    const val = (r) => r.score - r.trend.score + r.trend.shape + CFG.cleanPick * r.trend.match + (r.status === "Ready" ? CFG.readyEdge : 0) - (r.setup.stage === "Through the zone" ? CFG.throughCost : 0);
    const top = Math.max(...ok.map(val)), best = ok.find((r) => val(r) >= top - CFG.sameClean) || null; // ok runs small → big
    // Moved up because the smaller timeframe stalled: it is the same trend, so half its score there counts towards its place on the list. Its own score is still the one shown.
    if (best) {
      best.rank = best.score;
      for (const r of all) if ((r.skip === STALLED || r.skip === HUGGING) && r.direction === best.direction && G.TF[r.tf].ms * 2 === G.TF[best.tf].ms) { best.movedFrom = r.tf; if (best.score >= CFG.carry) best.rank = Math.max(best.rank, (best.score + r.score) / 2); }
    }
    return { symbol, all, best };
  }

  // ---------- 4. The list ----------
  // Ranked on trend quality alone. Being close to the zone never lifts a coin up the list.
  function shortlist(coins) {
    const ranked = coins.map((c) => c.best).filter((b) => b && b.score >= CFG.floor).sort((a, b) => (b.rank ?? b.score) - (a.rank ?? a.score) || (b.turnover || 0) - (a.turnover || 0));
    const shown = ranked.slice(0, CFG.maxShown);
    return { ready: shown.filter((r) => r.status === "Ready"), watching: shown.filter((r) => r.status === "Watching"), good: ranked.length, ranked };
  }

  const API = { CFG, macdDiverges, readTrend, readTf, readCoin, shortlist };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.TTPicker = API;
})(typeof self !== "undefined" ? self : this);
