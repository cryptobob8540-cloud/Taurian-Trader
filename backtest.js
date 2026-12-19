/* Taurian Trader — backtest page (v0.6). Separate from the scanner: shares engine.js, changes nothing there. */
(function () {
  "use strict";
  const G = window.GPEngine, BT = window.TaurianBT;
  const API = "https://api.bybit.com/v5/market/";
  const STORE = "taurian-bt-v1", MARKS = "taurian-bt-marks";
  const CONCURRENCY = 6, WARM_BARS = 320, MAX_PAGES = 60;
  const IV_MS = { "5": 3e5, "15": 9e5, "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, D: 864e5, W: 6048e5 };
  const TV_IV = { "15m": "15", "30m": "30", "1H": "60", "2H": "120", "3H": "180", "4H": "240", "6H": "360", "8H": "480", "12H": "720", "16H": "960", "Daily": "D", "2D": "2D" };
  const DEFAULT_TFS = ["1H", "2H", "3H", "4H", "6H", "8H", "12H", "16H", "Daily", "2D"];
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- settings ----------
  const NUM = ["spikeMult", "closeFracWon", "closeFrac", "maxZone", "fibMax", "againstN", "makerPct", "takerPct", "slipPct", "twoN", "balance", "riskPct", "dailyLimitPct", "maxTrades", "streakN", "reduceTo", "winsBack"];
  const BOOL = ["twoCandle", "dayOff", "splitRisk", "beResets"];
  const SEL = ["grades", "dirMode", "exitPlan", "trailMethod", "months", "coins"];
  const ENTRY_KEYS = ["spikeMult", "closeFracWon", "closeFrac", "maxZone", "fibMax", "againstN", "makerPct", "takerPct", "slipPct", "twoN", "grades", "dirMode"]; // need a re-run of the replay
  function loadJSON(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch { return d; } }
  function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or blocked */ } }
  // v0.11.0: same entry-pullback setting as the scanner (3 by default, or 2 if switched back in the app)
  G.CFG.entryPullbackCandles = (loadJSON("gpth-v1", {}).entryPull) || 3;
  const saved = loadJSON(STORE, {});
  const opts = { ...BT.DEFAULTS, months: "12", coins: "100", tfs: DEFAULT_TFS, ...saved };
  if (!BT.PLANS[opts.exitPlan]) { if (/C$/.test(opts.exitPlan)) opts.trailMethod = "confirmed"; opts.exitPlan = BT.PLANS[opts.exitPlan.replace(/C$/, "")] ? opts.exitPlan.replace(/C$/, "") : "trail"; }
  if (!BT.METHODS[opts.trailMethod]) opts.trailMethod = "swing";
  const marks = loadJSON(MARKS, {});
  const state = { running: false, abort: null, cache: new Map(), universe: null, signals: null, funnel: null, ranWith: null, result: null, filter: "taken", sel: null, rows: [] };

  function buildForm() {
    $("exitPlan").innerHTML = Object.entries(BT.PLANS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
    $("trailMethod").innerHTML = Object.entries(BT.METHODS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
    $("tfs").innerHTML = G.PRESETS.map((p) => `<button class="chip" data-tf="${p.entry}" aria-pressed="${opts.tfs.includes(p.entry)}" title="${p.entry} entry · ${p.backup} backup · ${p.context} context">${p.entry}</button>`).join("");
    $("tfs").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      const tf = b.dataset.tf; opts.tfs = opts.tfs.includes(tf) ? opts.tfs.filter((x) => x !== tf) : [...opts.tfs, tf];
      b.setAttribute("aria-pressed", String(opts.tfs.includes(tf))); persist(); estimate(); staleNote();
    }));
    for (const k of NUM) { $(k).value = opts[k]; $(k).addEventListener("change", () => { const v = parseFloat($(k).value); if (Number.isFinite(v)) opts[k] = v; else $(k).value = opts[k]; changed(k); }); }
    for (const k of BOOL) { $(k).checked = !!opts[k]; $(k).addEventListener("change", () => { opts[k] = $(k).checked; changed(k); }); }
    for (const k of SEL) { $(k).value = String(opts[k]); $(k).addEventListener("change", () => { opts[k] = $(k).value; changed(k); }); }
  }
  function persist() { saveJSON(STORE, Object.fromEntries([...NUM, ...BOOL, ...SEL, "tfs"].map((k) => [k, opts[k]]))); }
  function changed(k) {
    persist();
    if (k === "months" || k === "coins") { estimate(); staleNote(); return; }
    if (ENTRY_KEYS.includes(k)) { if (state.signals && !state.running) replayCached(); return; }
    if (state.signals) recompute();
  }
  function staleNote() { if (state.signals && !state.running) $("progress").textContent = "Coins, period or timeframes changed: press Run backtest to update."; }
  function presets() { return G.PRESETS.filter((p) => opts.tfs.includes(p.entry)); }
  function intervals() { const s = new Set(); presets().forEach((p) => [p.entry, p.backup, p.context].forEach((t) => s.add(t))); return G.nativeNeeds([...s]); }
  // how far back each native interval must go: the test period plus warm-up for the largest timeframe built from it
  function needFrom(iv, fromT) {
    let ms = IV_MS[iv];
    presets().forEach((p) => [p.entry, p.backup, p.context].forEach((tf) => { if (nativeIv(tf) === iv) ms = Math.max(ms, G.TF[tf].ms); }));
    return fromT - WARM_BARS * ms;
  }
  function nativeIv(tf) { let t = tf; while (!G.TF[t].native) t = G.TF[t].from; return G.TF[t].native; }
  function estimate() {
    const n = +opts.coins || 500, from = Date.now() - opts.months * 30.4 * 864e5;
    const pages = intervals().reduce((s, iv) => s + Math.min(MAX_PAGES, Math.ceil((Date.now() - needFrom(iv, from)) / IV_MS[iv] / 1000)), 0);
    $("estimate").textContent = presets().length ? `This setup downloads about ${(n * pages).toLocaleString()} pages of candles (${pages} per coin). Lower timeframes and longer periods take longer.` : "Switch on at least one entry timeframe.";
  }

  // ---------- Bybit ----------
  async function bybit(path, signal) {
    for (let attempt = 0; attempt < 5; attempt++) {
      let res;
      try { res = await fetch(API + path, { signal, credentials: "omit" }); }
      catch (e) { if (signal?.aborted) throw e; if (attempt === 4) throw new Error("Can't reach Bybit from this browser"); await sleep(800 * (attempt + 1)); continue; }
      if (res.status === 429 || res.status === 403) { await sleep(1500 * (attempt + 1)); continue; }
      if (!res.ok) throw new Error(`Bybit HTTP ${res.status}`);
      const body = await res.json();
      if (body.retCode === 10006) { await sleep(1500 * (attempt + 1)); continue; }
      if (body.retCode !== 0) throw new Error(`Bybit: ${body.retMsg || body.retCode}`);
      return body;
    }
    throw new Error("Bybit rate limit — try again shortly");
  }
  async function universe(signal) {
    const valid = new Map(); let cursor = "";
    for (let page = 0; page < 10; page++) {
      const b = await bybit(`instruments-info?category=linear&limit=1000${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`, signal);
      for (const i of b.result.list) if (i.status === "Trading" && i.contractType === "LinearPerpetual" && i.quoteCoin === "USDT" && ["", "innovation", "adventure"].includes(String(i.symbolType || "").toLowerCase())) valid.set(i.symbol, +i.priceFilter.tickSize); // crypto perps only (v0.10.0: TradFi split off)
      cursor = b.result.nextPageCursor; if (!cursor) break;
    }
    const t = await bybit("tickers?category=linear", signal);
    return t.result.list.filter((x) => valid.has(x.symbol)).map((x) => ({ symbol: x.symbol, turnover: +x.turnover24h, tick: valid.get(x.symbol) })).sort((a, b) => b.turnover - a.turnover);
  }
  // All candles of one interval back to `from` (newest page first, walking back with `end`). Stored compactly.
  async function history(symbol, iv, from, signal) {
    const rows = []; let end = "", now = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const b = await bybit(`kline?category=linear&symbol=${symbol}&interval=${iv}&limit=1000${end}`, signal);
      now = Math.max(now, b.time || 0);
      const list = b.result.list; if (!list.length) break;
      rows.push(...list);
      const oldest = +list[list.length - 1][0];
      if (oldest <= from || list.length < 1000) break;
      end = `&end=${oldest - 1}`;
    }
    const bars = G.parseBybit(rows, IV_MS[iv], now || Date.now());
    const a = new Float64Array(bars.length * 5);
    bars.forEach((b, k) => { a[k * 5] = b.t; a[k * 5 + 1] = b.o; a[k * 5 + 2] = b.h; a[k * 5 + 3] = b.l; a[k * 5 + 4] = b.c; });
    return { from, now: now || Date.now(), a };
  }
  function unpack(h, iv, now) {
    const out = [], ms = IV_MS[iv];
    for (let k = 0; k < h.a.length; k += 5) out.push({ t: h.a[k], o: h.a[k + 1], h: h.a[k + 2], l: h.a[k + 3], c: h.a[k + 4], closed: h.a[k] + ms <= now });
    return out;
  }
  async function pool(items, worker, signal) {
    let next = 0;
    async function run() { while (next < items.length) { if (signal.aborted) return; await worker(items[next++]); } }
    await Promise.all(Array.from({ length: CONCURRENCY }, run));
  }

  // ---------- run ----------
  function window_() { const toT = Date.now(); return { fromT: toT - opts.months * 30.4 * 864e5, toT }; }
  function replayOpts() { return { ...opts, funnel: state.funnel }; }
  function replayCoin(m, w) {
    const c = state.cache.get(m.symbol); if (!c) return [];
    const native = {}; let now = 0;
    for (const iv in c) now = Math.max(now, c[iv].now);
    for (const iv in c) native[iv] = unpack(c[iv], iv, now);
    return BT.coinSignals(m.symbol, m.tick, native, now, presets(), replayOpts(), w.fromT, w.toT);
  }

  async function run() {
    if (state.running) return;
    if (!presets().length) { $("progress").textContent = "Switch on at least one entry timeframe."; return; }
    const ctl = new AbortController(); state.abort = ctl; uiRunning(true);
    const w = window_(), ivs = intervals(), errors = [];
    state.signals = []; state.funnel = {}; state.sel = null;
    try {
      $("progress").textContent = "Loading the Bybit market list…";
      state.universe = state.universe || await universe(ctl.signal);
      const coins = +opts.coins ? state.universe.slice(0, +opts.coins) : state.universe;
      let done = 0;
      const t0 = Date.now();
      await pool(coins, async (m) => {
        try {
          const c = state.cache.get(m.symbol) || {};
          for (const iv of ivs) {
            const from = needFrom(iv, w.fromT);
            if (!c[iv] || c[iv].from > from + IV_MS[iv] || Date.now() - c[iv].now > 30 * 60e3) c[iv] = await history(m.symbol, iv, from, ctl.signal);
          }
          state.cache.set(m.symbol, c);
          if (ctl.signal.aborted) return;
          state.signals.push(...replayCoin(m, w));
        } catch (e) { if (!ctl.signal.aborted) errors.push(`${m.symbol}: ${e.message}`); }
        done++;
        const left = done ? (Date.now() - t0) / done * (coins.length - done) / 1000 : 0;
        $("progress").textContent = `Coin ${done} of ${coins.length} · ${state.signals.length} orders so far${done > 3 && left > 5 ? ` · about ${left > 90 ? Math.round(left / 60) + " min" : Math.round(left) + " s"} left` : ""}`;
        await sleep(0);
      }, ctl.signal);
      state.ranWith = { coins: coins.map((m) => m.symbol), w, errors };
      $("progress").textContent = ctl.signal.aborted ? `Stopped after ${done} coins — results below are for those coins.` : `Done · ${coins.length} coins · ${new Date().toLocaleTimeString()}`;
    } catch (e) {
      if (!ctl.signal.aborted) $("progress").innerHTML = `<span class="neg">${esc(e.message)}</span>`;
    }
    uiRunning(false);
    if (state.signals.length || state.ranWith) recompute();
  }
  // entry settings changed: replay again on the candles already downloaded
  async function replayCached() {
    if (!state.ranWith) return;
    const ctl = new AbortController(); state.abort = ctl; uiRunning(true);
    state.signals = []; state.funnel = {};
    const coins = state.universe.filter((m) => state.ranWith.coins.includes(m.symbol));
    let k = 0;
    for (const m of coins) {
      if (ctl.signal.aborted) break;
      state.signals.push(...replayCoin(m, state.ranWith.w));
      if (++k % 5 === 0) { $("progress").textContent = `Re-running with the new entry settings… ${k} of ${coins.length}`; await sleep(0); }
    }
    $("progress").textContent = `Re-ran ${k} coins with the new entry settings · ${new Date().toLocaleTimeString()}`;
    uiRunning(false); recompute();
  }
  function uiRunning(on) { state.running = on; $("runBtn").disabled = on; $("stopBtn").hidden = !on; }

  // ---------- results ----------
  const fmtPct = (x, d = 2) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}%`;
  const fmtUsd = (x) => `${x < 0 ? "−" : x > 0 ? "+" : ""}$${Math.abs(x).toFixed(2)}`;
  const fmtR = (x) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}R`;
  const cls = (x) => (x > 0 ? "pos" : x < 0 ? "neg" : "");
  const dateFmt = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", day: "2-digit", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  const fmtT = (t) => dateFmt.format(new Date(t));
  const fmtP = (x) => (x == null || !Number.isFinite(x) ? "—" : Number(x.toPrecision(6)).toString());

  function recompute() {
    if (!state.signals) return;
    state.result = BT.account(state.signals, opts);
    state.compare = [];
    for (const plan of Object.keys(BT.PLANS)) for (const method of plan === "tp1" ? ["swing"] : Object.keys(BT.METHODS)) {
      const key = BT.variantKey(plan, method, opts.twoCandle); state.compare.push({ key, plan, method, s: BT.account(state.signals, opts, key).stats });
    }
    render();
  }

  function render() {
    const r = state.result, s = r.stats, ran = state.ranWith;
    $("intro").hidden = true;
    const pf = s.profitFactor === Infinity ? "∞" : s.profitFactor.toFixed(2);
    const period = ran ? `${fmtT(ran.w.fromT).slice(0, 9)} – ${fmtT(ran.w.toT).slice(0, 9)}` : "";
    let html = `<div class="panel">
      <div class="toolbar"><b>${esc(BT.PLANS[opts.exitPlan])}${opts.exitPlan !== "tp1" ? ` · ${esc(BT.METHODS[opts.trailMethod])}` : ""}${opts.twoCandle ? ` + ${opts.twoN}-candle rule` : ""}</b><span class="small muted">${ran ? `${ran.coins.length} coins · ${period} · ${presets().map((p) => p.entry).join(", ")}` : ""}</span></div>
      <div class="stats">
        <div class="stat"><div class="lbl">Return</div><div class="val ${cls(s.returnPct)}">${fmtPct(s.returnPct)}</div><div class="sub">$${s.start.toFixed(0)} → $${s.end.toFixed(2)}</div></div>
        <div class="stat"><div class="lbl">Max drawdown</div><div class="val neg">${s.maxDDPct.toFixed(2)}%</div><div class="sub">$${s.maxDDusd.toFixed(2)} on closed trades</div></div>
        <div class="stat"><div class="lbl">Trades taken</div><div class="val cyan">${s.trades}</div><div class="sub">${s.wins} wins · ${s.losses} losses · ${s.breakevens} breakeven</div></div>
        <div class="stat"><div class="lbl">Win rate</div><div class="val">${(s.winRate * 100).toFixed(1)}%</div><div class="sub">TP1 reached on ${(s.tp1Rate * 100).toFixed(0)}%</div></div>
        <div class="stat"><div class="lbl">Profit factor</div><div class="val">${pf}</div><div class="sub">average ${fmtR(s.avgR)} per trade</div></div>
        <div class="stat"><div class="lbl">Risk rules used</div><div class="val gold">${s.daysOff} · ${s.reductions}</div><div class="sub">days off · times risk was cut</div></div>
        <div class="stat"><div class="lbl">Worst losing run</div><div class="val">${s.worstLosingRun}</div><div class="sub">losses in a row</div></div>
        <div class="stat"><div class="lbl">Orders</div><div class="val">${s.orders}</div><div class="sub">${s.cancelled} never filled · ${s.skipped} skipped by risk rules</div></div>
      </div>
      ${curveSvg(r.curve, s.start)}
      ${s.unclear ? `<p class="note">${s.unclear} of the ${s.trades} trades hit the stop on a candle that also filled the order or reached TP1. One candle can't show which came first, so these are counted as losses (the cautious choice).</p>` : ""}
      ${s.trades < 50 ? `<p class="note">⚠ Only ${s.trades} trades: too few to trust the win rate or profit factor yet. More coins, timeframes or a longer period will help.</p>` : ""}
    </div>`;
    // exit plan comparison
    const best = state.compare.reduce((b, c) => (c.s.returnPct > b.s.returnPct ? c : b), state.compare[0]);
    html += `<div class="panel"><div class="group-title">Exit plans compared (same trades, same risk rules${opts.twoCandle ? `, ${opts.twoN}-candle rule on` : ""})</div>
      <table><thead><tr><th>Exit plan</th><th>Trailing stop</th><th class="num">Return</th><th class="num">Max DD</th><th class="num">Trades</th><th class="num">Win rate</th><th class="num">Profit factor</th><th class="num">Avg R</th></tr></thead><tbody>
      ${state.compare.map((c) => `<tr class="pick ${c.key === BT.variantKey(opts.exitPlan, opts.trailMethod, opts.twoCandle) ? "sel" : ""} ${c === best ? "best" : ""}" data-plan="${c.plan}" data-method="${c.method}">
        <td>${esc(BT.PLANS[c.plan])}</td><td>${c.plan === "tp1" ? "—" : esc(BT.METHODS[c.method])}</td><td class="num ${cls(c.s.returnPct)}">${fmtPct(c.s.returnPct)}</td><td class="num">${c.s.maxDDPct.toFixed(2)}%</td>
        <td class="num">${c.s.trades}</td><td class="num">${(c.s.winRate * 100).toFixed(0)}%</td><td class="num">${c.s.profitFactor === Infinity ? "∞" : c.s.profitFactor.toFixed(2)}</td><td class="num">${fmtR(c.s.avgR)}</td></tr>`).join("")}
      </tbody></table><p class="note">Click a row to use that plan. Gold = best return.</p></div>`;
    // breakdowns
    const table = (title, rows, label) => `<div><div class="group-title">${title}</div><table><thead><tr><th>${label}</th><th class="num">Trades</th><th class="num">Win %</th><th class="num">Total R</th><th class="num">P&amp;L</th></tr></thead><tbody>
      ${rows.map(([k, g]) => `<tr><td>${esc(k)}</td><td class="num">${g.trades}</td><td class="num">${g.trades ? Math.round(g.wins / g.trades * 100) : 0}%</td><td class="num ${cls(g.R)}">${fmtR(g.R)}</td><td class="num ${cls(g.pnl)}">${fmtUsd(g.pnl)}</td></tr>`).join("") || `<tr><td colspan="5" class="muted">None</td></tr>`}</tbody></table></div>`;
    const tfOrder = (a, b) => G.TF[b[0]].ms - G.TF[a[0]].ms;
    html += `<div class="panel cols">${table("By timeframe", r.byTf.sort(tfOrder), "Entry TF")}${table("By direction", r.byDir, "Direction")}${table("By month", r.byMonth.sort((a, b) => a[0] < b[0] ? -1 : 1), "Month")}</div>`;
    // funnel + skips
    const f = state.funnel || {}, touched = f["Touched the zone in a trend"] || 0;
    const fRows = Object.entries(f).filter(([k]) => k !== "Touched the zone in a trend").sort((a, b) => b[1] - a[1]);
    html += `<div class="panel cols"><div><div class="group-title">Why candles didn't become orders</div>
      <p class="small muted" style="margin:0 0 6px">${touched.toLocaleString()} candles touched the zone in a trend. Checked in this order: leg, zone time, Rule A, A2, B, then the full scanner.</p>
      <table><tbody>${fRows.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${v.toLocaleString()}</td><td style="width:35%"><div class="bar" style="width:${touched ? Math.max(1, v / touched * 100) : 0}%;${k === "Order placed" ? "background:var(--gold)" : ""}"></div></td></tr>`).join("")}</tbody></table></div>
      <div><div class="group-title">Orders not traded</div><table><tbody>
      ${Object.entries(cancelReasons()).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${v}</td></tr>`).join("")}
      ${Object.entries(s.skipReasons).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${v}</td></tr>`).join("") || ""}
      </tbody></table>${ran?.errors.length ? `<details class="note"><summary>${ran.errors.length} coins couldn't be downloaded</summary>${ran.errors.map(esc).join("<br>")}</details>` : ""}</div></div>`;
    // trade list
    html += `<div class="panel"><div class="toolbar"><span class="group-title" style="margin:0">Trades</span>
      ${[["taken", "Taken"], ["skipped", "Skipped by risk rules"], ["cancelled", "Never filled"], ["marked", "My marks"]].map(([k, l]) => `<button class="chip" data-filter="${k}" aria-pressed="${state.filter === k}">${l}</button>`).join("")}
      <button class="chip" id="exportMarks" title="Download the trades you marked, with their candles, so Claude can tune the rules">Export my marks (${Object.keys(marks).length})</button></div>
      <div id="tradeDetail"></div>
      <div class="scroll"><table><thead><tr><th>Filled (Melb)</th><th>Coin</th><th>TF</th><th>Dir</th><th>Grade</th><th class="num">Fib</th><th class="num">Fill</th><th class="num">Stop</th><th class="num">TP1</th><th>Result</th><th class="num">R</th><th class="num">Risk</th><th class="num">P&amp;L</th><th>Mark</th></tr></thead><tbody id="tradeRows"></tbody></table></div>
      <p class="note">Use ↓ / ↑ to step through the trades. Mark the ones you would or wouldn't have taken, then Export my marks and send me the file.</p></div>`;
    html += `<div class="panel note"><b>Keep in mind:</b> only coins listed on Bybit today are tested (coins that were delisted are missing, which flatters results a little).
      The liquidity check and the lower-timeframe build-up bonus need 5m/15m history, so they aren't used here. When one candle touches both the stop and a target, the stop is assumed to come first.
      Fills, stops and targets are worked out from candle highs and lows on the entry timeframe. Drawdown is measured on closed trades.</p>`;
    $("results").innerHTML = html;
    $("results").querySelectorAll("tr[data-plan]").forEach((tr) => tr.addEventListener("click", () => {
      opts.exitPlan = tr.dataset.plan; if (tr.dataset.plan !== "tp1") opts.trailMethod = tr.dataset.method; $("exitPlan").value = opts.exitPlan; $("trailMethod").value = opts.trailMethod; persist(); recompute();
    }));
    $("results").querySelectorAll("[data-filter]").forEach((b) => b.addEventListener("click", () => { state.filter = b.dataset.filter; render(); }));
    $("exportMarks").addEventListener("click", exportMarks);
    renderRows();
  }
  function cancelReasons() { return (state.signals || []).filter((x) => !x.fill).reduce((m, x) => (m["Never filled: " + x.cancel.toLowerCase()] = (m["Never filled: " + x.cancel.toLowerCase()] || 0) + 1, m), {}); }

  function rowsFor(filter) {
    const r = state.result;
    if (filter === "cancelled") return state.signals.filter((x) => !x.fill).sort((a, b) => b.placedT - a.placedT).map((s) => ({ s, cancelled: true }));
    let rows = r.rows;
    if (filter === "taken") rows = rows.filter((x) => x.taken);
    if (filter === "skipped") rows = rows.filter((x) => !x.taken);
    if (filter === "marked") { const ids = new Set(Object.keys(marks)); rows = rows.filter((x) => ids.has(x.s.id)); }
    return [...rows].sort((a, b) => b.s.fill.t - a.s.fill.t);
  }
  function renderRows() {
    state.rows = rowsFor(state.filter);
    const mk = (id) => (marks[id] ? `<span class="mark-${marks[id].take ? "take" : "skip"}">${marks[id].take ? "✓ take" : "✗ skip"}</span>` : "");
    $("tradeRows").innerHTML = state.rows.slice(0, 1500).map((x, k) => {
      const s = x.s;
      if (x.cancelled) return `<tr class="pick skipped ${state.sel === s.id ? "sel" : ""}" data-k="${k}"><td>${fmtT(s.placedT)} (order)</td><td>${esc(s.symbol.replace("USDT", ""))}</td><td>${s.tf}</td><td class="${s.dir === "Long" ? "long" : "short"}">${s.dir}</td><td>${esc(s.grade)}</td><td class="num">${s.fib}</td><td class="num">—</td><td class="num">${fmtP(s.stop)}</td><td class="num">${fmtP(s.tp1Planned)}</td><td>${esc(s.cancel)}</td><td></td><td></td><td></td><td>${mk(s.id)}</td></tr>`;
      return `<tr class="pick ${x.taken ? "" : "skipped"} ${state.sel === s.id ? "sel" : ""}" data-k="${k}"><td>${fmtT(s.fill.t)}</td><td>${esc(s.symbol.replace("USDT", ""))}</td><td>${s.tf}</td><td class="${s.dir === "Long" ? "long" : "short"}">${s.dir}</td><td>${esc(s.grade)}</td><td class="num">${s.fib}</td>
        <td class="num">${fmtP(s.fill.price)}</td><td class="num">${fmtP(s.stop)}</td><td class="num">${fmtP(s.tp1)}</td><td>${x.taken ? esc(x.v.why) : `<span class="muted">${esc(x.skip)}</span>`}</td>
        <td class="num ${cls(x.v.R)}">${fmtR(x.v.R)}</td><td class="num">${x.taken ? x.riskPct.toFixed(2) + "%" : ""}</td><td class="num ${x.taken ? cls(x.pnl) : ""}">${x.taken ? fmtUsd(x.pnl) : ""}</td><td>${mk(s.id)}</td></tr>`;
    }).join("") || `<tr><td colspan="14" class="muted">Nothing here.</td></tr>`;
    $("tradeRows").querySelectorAll("tr[data-k]").forEach((tr) => tr.addEventListener("click", () => pick(+tr.dataset.k)));
    if (state.sel) { const k = state.rows.findIndex((x) => x.s.id === state.sel); if (k >= 0) detail(state.rows[k]); else $("tradeDetail").innerHTML = ""; }
  }
  function pick(k) {
    const x = state.rows[k]; if (!x) return;
    state.sel = x.s.id;
    $("tradeRows").querySelectorAll("tr").forEach((tr) => tr.classList.toggle("sel", +tr.dataset.k === k));
    detail(x);
    $("tradeRows").querySelector(`tr[data-k="${k}"]`)?.scrollIntoView({ block: "nearest" });
  }
  function detail(x) {
    const s = x.s, v = x.v, m = marks[s.id] || {};
    const tv = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent("BYBIT:" + s.symbol + ".P")}&interval=${TV_IV[s.tf] || "240"}`;
    $("tradeDetail").innerHTML = `<div class="panel" style="background:var(--panel2)">
      <div class="toolbar"><b>${esc(s.symbol)} · ${s.tf} · <span class="${s.dir === "Long" ? "long" : "short"}">${s.dir}</span> · ${esc(s.grade)}</b>
        <span class="small muted">order ${fmtT(s.placedT)} · TP1 at fib ${s.fib} · quality ${s.score}${s.moves ? ` · entry moved ${s.moves}×` : ""}</span>
        <a href="${tv}" target="_blank" rel="noopener" class="small">Open in TradingView</a></div>
      ${tradeSvg(s, v)}
      <div class="small" style="margin:6px 0">${x.cancelled ? `Never filled: ${esc(s.cancel)}.` : `${x.taken ? `Taken with ${x.riskPct.toFixed(2)}% risk${x.split ? " (split)" : ""}${x.reduced ? " (reduced after a losing run)" : ""}` : `Skipped: ${esc(x.skip)}`}. ${v.realizations.map((z) => `${esc(z.kind)} ${fmtP(z.price)} (${fmtR(z.R)})`).join(" → ")} = <b class="${cls(v.R)}">${fmtR(v.R)}</b>`}</div>
      <div class="toolbar"><span class="small">Would you have taken it?</span>
        <button class="chip" id="mTake" aria-pressed="${m.take === true}">✓ I'd take it</button>
        <button class="chip" id="mSkip" aria-pressed="${m.take === false}">✗ I'd skip it</button>
        ${marks[s.id] ? `<button class="chip" id="mClear">Clear</button>` : ""}</div>
      <textarea id="mNote" rows="2" placeholder="Why? (optional) e.g. too deep a pullback, messy, entry candle too big…">${esc(m.note || "")}</textarea></div>`;
    const setMark = (take) => { marks[s.id] = { take, note: $("mNote").value, sig: slimSig(s), R: v?.R }; saveJSON(MARKS, marks); renderRows(); updateExportCount(); };
    $("mTake").addEventListener("click", () => setMark(true));
    $("mSkip").addEventListener("click", () => setMark(false));
    $("mClear")?.addEventListener("click", () => { delete marks[s.id]; saveJSON(MARKS, marks); renderRows(); updateExportCount(); });
    $("mNote").addEventListener("change", () => { if (marks[s.id]) { marks[s.id].note = $("mNote").value; saveJSON(MARKS, marks); } });
  }
  function updateExportCount() { const b = $("exportMarks"); if (b) b.textContent = `Export my marks (${Object.keys(marks).length})`; }
  function slimSig(s) { const { variants, ...rest } = s; return rest; }
  function exportMarks() {
    if (!Object.keys(marks).length) { $("progress").textContent = "No marks yet: open a trade and press I'd take it / I'd skip it."; return; }
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), settings: opts, marks }, null, 0)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `Taurian_backtest_marks_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
  }

  // ---------- charts (SVG) ----------
  function curveSvg(curve, start) {
    if (curve.length < 2) return `<p class="note">No closed trades yet.</p>`;
    const W = 900, H = 200, pad = 44, t0 = curve[0].t, t1 = curve[curve.length - 1].t || t0 + 1;
    const ys = curve.map((p) => p.eq), lo = Math.min(start, ...ys), hi = Math.max(start, ...ys), span = hi - lo || 1;
    const X = (t) => pad + (t - t0) / (t1 - t0 || 1) * (W - pad - 8), Y = (y) => 10 + (hi - y) / span * (H - 30);
    const pts = curve.map((p) => `${X(p.t).toFixed(1)},${Y(p.eq).toFixed(1)}`).join(" ");
    const last = ys[ys.length - 1], col = last >= start ? "#34e8ac" : "#ff4785";
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;margin-top:10px" role="img" aria-label="Account balance over the test">
      <line x1="${pad}" x2="${W - 8}" y1="${Y(start)}" y2="${Y(start)}" stroke="#2b2b4d" stroke-dasharray="4 4"/>
      <text x="4" y="${Y(hi) + 4}" fill="#9d99c2" font-size="11">$${hi.toFixed(0)}</text><text x="4" y="${Y(lo) + 4}" fill="#9d99c2" font-size="11">$${lo.toFixed(0)}</text>
      <polyline points="${pts}" fill="none" stroke="${col}" stroke-width="2"/>
      <text x="${pad}" y="${H - 4}" fill="#9d99c2" font-size="11">${fmtT(t0).slice(0, 9)}</text><text x="${W - 8}" y="${H - 4}" fill="#9d99c2" font-size="11" text-anchor="end">${fmtT(t1).slice(0, 9)}</text></svg>`;
  }
  function tradeSvg(s, v) {
    const bars = s.bars; if (!bars?.length) return "";
    const W = 900, H = 340, padR = 70, n = bars.length, cw = (W - padR - 6) / n;
    const lv = [s.stop, s.tp1 ?? s.tp1Planned, s.fill?.price ?? s.trigger].filter(Number.isFinite);
    let lo = Math.min(...bars.map((b) => b[3]), ...lv), hi = Math.max(...bars.map((b) => b[2]), ...lv);
    const padP = (hi - lo) * 0.04; lo -= padP; hi += padP;
    const Y = (p) => 8 + (hi - p) / (hi - lo) * (H - 28), Xc = (k) => 4 + k * cw + cw / 2;
    const idx = (t) => { let k = bars.findIndex((b) => b[0] >= t); return k < 0 ? n - 1 : k; };
    const tfMs = G.TF[s.tf].ms;
    const kOrder = idx(s.entryCandleT), kFill = s.fill ? idx(s.fill.t) : -1;
    let g = `<rect x="${Xc(kOrder) - cw / 2}" y="0" width="${cw}" height="${H - 20}" fill="rgba(255,209,102,.12)"/>`;
    const ema = (j) => bars.map((b, k) => `${Xc(k).toFixed(1)},${Y(b[j]).toFixed(1)}`).join(" ");
    const zone = bars.map((b, k) => `${Xc(k).toFixed(1)},${Y(b[5]).toFixed(1)}`).concat(bars.map((b, k) => [k, b]).reverse().map(([k, b]) => `${Xc(k).toFixed(1)},${Y(b[6]).toFixed(1)}`)).join(" ");
    g += `<polygon points="${zone}" fill="rgba(139,92,246,.18)"/>`;
    bars.forEach((b, k) => {
      const up = b[4] >= b[1], c = up ? "#34e8ac" : "#ff4785", x = Xc(k);
      g += `<line x1="${x}" x2="${x}" y1="${Y(b[2])}" y2="${Y(b[3])}" stroke="${c}" stroke-width="1"/>`;
      g += `<rect x="${x - cw * 0.35}" y="${Math.min(Y(b[1]), Y(b[4]))}" width="${Math.max(1, cw * 0.7)}" height="${Math.max(1, Math.abs(Y(b[1]) - Y(b[4])))}" fill="${c}"/>`;
    });
    g += `<polyline points="${ema(5)}" fill="none" stroke="#34e8ac" stroke-width="1.3" opacity=".9"/><polyline points="${ema(6)}" fill="none" stroke="#ff4785" stroke-width="1.3" opacity=".9"/>`;
    const endK = v ? idx(v.exitT - tfMs) : Math.min(n - 1, kOrder + 6);
    const line = (p, col, label, from = kOrder, to = endK) => Number.isFinite(p) ? `<line x1="${Xc(from)}" x2="${Xc(to)}" y1="${Y(p)}" y2="${Y(p)}" stroke="${col}" stroke-width="1.4" stroke-dasharray="5 3"/><text x="${W - padR + 4}" y="${Y(p) + 4}" fill="${col}" font-size="11">${label} ${fmtP(p)}</text>` : "";
    g += line(s.stop, "#ff4785", "Stop") + line(s.tp1 ?? s.tp1Planned, "#34e8ac", "TP1") + line(s.fill ? s.fill.price : s.trigger, "#22d3ee", s.fill ? "Fill" : "Trigger");
    if (kFill >= 0) g += `<circle cx="${Xc(kFill)}" cy="${Y(s.fill.price)}" r="4" fill="#22d3ee"/>`;
    (v?.realizations || []).forEach((z) => { const k = idx(z.t - tfMs); g += `<circle cx="${Xc(k)}" cy="${Y(z.price)}" r="4" fill="${z.R >= 0 ? "#ffd166" : "#ff4785"}" stroke="#0b0b19"/>`; });
    g += `<text x="4" y="${H - 4}" fill="#9d99c2" font-size="11">${fmtT(bars[0][0])}</text><text x="${W - padR}" y="${H - 4}" fill="#9d99c2" font-size="11" text-anchor="end">${fmtT(bars[n - 1][0])}</text>`;
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;background:#141428;border-radius:8px" role="img" aria-label="Trade chart">${g}</svg>
      <div class="small muted">Gold column = entry candle · purple band = cradle zone (10/20 EMA) · blue dot = fill · gold/red dots = exits</div>`;
  }

  // ---------- keys ----------
  document.addEventListener("keydown", (e) => {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || !state.rows.length) return;
    if (e.altKey || e.ctrlKey || e.metaKey || /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
    e.preventDefault();
    const cur = state.rows.findIndex((x) => x.s.id === state.sel);
    pick(cur < 0 ? 0 : Math.max(0, Math.min(state.rows.length - 1, cur + (e.key === "ArrowDown" ? 1 : -1))));
  });

  $("runBtn").addEventListener("click", run);
  $("stopBtn").addEventListener("click", () => state.abort?.abort());
  buildForm(); estimate();
})();
