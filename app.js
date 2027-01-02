/* Taurian Trader — Phase 1 app. Talks to Bybit's public API straight from the browser. */
(function () {
  "use strict";
  const G = window.GPEngine;
  const T = window.GPTrend; // v0.7: Trend Following strategy (owner, 13 Dec)
  const API = "https://api.bybit.com/v5/market/";
  const STORE = "gpth-v1";
  const CONCURRENCY = 8;
  const CHART_TF = [["30m", "30"], ["1H", "60"], ["2H", "120"], ["3H", "180"], ["4H", "240"], ["6H", "360"], ["8H", "480"], ["12H", "720"], ["16H", "960"], ["Daily", "D"], ["2D", "2D"], ["Weekly", "W"]];
  const $ = (id) => document.getElementById(id);
  const APP_VERSION = (document.getElementById("appVersion")?.textContent || "").trim() || "unknown";

  // ---------- Saved state ----------
  function load() { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } }
  function save() { try { localStorage.setItem(STORE, JSON.stringify(state.saved)); } catch { /* storage full or blocked */ } }
  const state = { saved: load(), running: false, abort: null, selected: null, rawCache: new Map() };
  state.saved.enabled ??= G.PRESETS.filter((p) => p.on).map((p) => p.entry);
  // v0.10.0 (owner, 18 Dec): "split the scan away from the tradfi tokens… have it so it can scan spot, tradfi and perps"
  state.saved.markets ??= { perp: true, tradfi: false, spot: false };
  state.saved.markets.usdc ??= false; // v0.10.1 (owner, 19 Dec): USDC perps as a separate option
  state.cat = new Map(); // symbol → Bybit category ("linear" / "spot") for candle downloads
  // v0.5.4 (owner, 11 Dec): always open on BTC (keeps the last chart timeframe you used).
  state.saved.chart = { symbol: "BTCUSDT", tf: state.saved.chart?.tf || "4H" };
  state.saved.showAll ??= false;
  state.saved.strategy ??= "cradle";
  // v0.11.0 (owner, 20 Dec): entry-chart pullbacks need 3 candles (backup 2). Switchable so missed trades can be compared.
  state.saved.entryPull ??= 3;
  G.CFG.entryPullbackCandles = state.saved.entryPull;
  // v0.11.4 (owner, 20 Dec): the trend is always judged from its start (v0.11.3); the switch was removed.
  G.CFG.persist.sideSinceStart = true; delete state.saved.sideSinceStart; delete state.saved.sideVer;
  const isTrend = () => state.saved.strategy === "trend";
  // v0.7.2 (owner, 14 Dec): take profit on/off, and quality filters (1 year+ of daily history, minimum 24h turnover).
  state.saved.trendOpts = { tp: true, minHistory: true, minTurnover: 10e6, ...(state.saved.trendOpts || {}) };
  const trendCfg = () => ({ ...window.GPTrend.CFG, tpPct: state.saved.trendOpts.tp ? 100 : null });
  // v0.3: switch the 15m on once for people who already had saved timeframes (owner, 3 Dec). After that it's their choice.
  if (!state.saved.v03) { if (!state.saved.enabled.includes("15m")) state.saved.enabled.unshift("15m"); state.saved.v03 = true; save(); }

  // ---------- Bybit ----------
  async function bybit(path, signal) {
    for (let attempt = 0; attempt < 4; attempt++) {
      let res;
      try { res = await fetch(API + path, { signal, credentials: "omit" }); }
      catch (e) { if (signal?.aborted) throw e; if (attempt === 3) throw new Error("Can't reach Bybit from this browser"); await sleep(800 * (attempt + 1)); continue; }
      if (res.status === 429 || res.status === 403) { await sleep(1500 * (attempt + 1)); continue; }
      if (!res.ok) throw new Error(`Bybit HTTP ${res.status}`);
      const body = await res.json();
      if (body.retCode === 10006) { await sleep(1500 * (attempt + 1)); continue; } // rate limit
      if (body.retCode !== 0) throw new Error(`Bybit: ${body.retMsg || body.retCode}`);
      return body;
    }
    throw new Error("Bybit rate limit — try again shortly");
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Bybit tags each linear contract with symbolType: "" (crypto), "innovation"/"adventure" (crypto zones) or
  // stock / commodity / forex / etf / index… (TradFi). Spot pairs that also have a perp being scanned are skipped
  // (same coin twice); spot xStocks count as TradFi.
  const CRYPTO_TYPES = new Set(["", "innovation", "adventure"]);
  const isTradfi = (i) => !CRYPTO_TYPES.has(String(i.symbolType || "").toLowerCase());
  async function instruments(category, signal) {
    const out = []; let cursor = "";
    for (let page = 0; page < 10; page++) {
      const b = await bybit(`instruments-info?category=${category}&limit=1000${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`, signal);
      out.push(...b.result.list); cursor = b.result.nextPageCursor; if (!cursor) break;
    }
    return out;
  }
  async function universe(signal) {
    const want = state.saved.markets, valid = new Map(), scannedBases = new Set();
    if (want.perp || want.tradfi || want.usdc) {
      const lin = (await instruments("linear", signal)).filter((i) => i.status === "Trading" && i.contractType === "LinearPerpetual");
      const usdtBases = new Set();
      for (const i of lin) {
        if (i.quoteCoin !== "USDT") continue;
        const market = isTradfi(i) ? "tradfi" : "perp";
        if (want[market]) { valid.set(i.symbol, { tick: +i.priceFilter.tickSize, market, cat: "linear" }); usdtBases.add(i.baseCoin); }
      }
      // USDC perps (BTCUSDC, older BTCPERP style): skipped when the same coin's USDT perp is already being scanned
      if (want.usdc) for (const i of lin) {
        if (i.quoteCoin !== "USDC" || usdtBases.has(i.baseCoin) || (isTradfi(i) && !want.tradfi)) continue;
        valid.set(i.symbol, { tick: +i.priceFilter.tickSize, market: "usdc", cat: "linear" }); scannedBases.add(i.baseCoin);
      }
      for (const b of usdtBases) scannedBases.add(b);
    }
    if (want.spot) {
      for (const i of await instruments("spot", signal)) {
        if (i.status !== "Trading" || i.quoteCoin !== "USDT" || valid.has(i.symbol) || scannedBases.has(i.baseCoin)) continue;
        if (isTradfi(i) && !want.tradfi) continue;
        valid.set(i.symbol, { tick: +i.priceFilter.tickSize, market: "spot", cat: "spot" });
      }
    }
    const tick = [];
    if (want.perp || want.tradfi || want.usdc) tick.push(...(await bybit("tickers?category=linear", signal)).result.list.map((x) => ({ ...x, cat: "linear" })));
    if (want.spot) tick.push(...(await bybit("tickers?category=spot", signal)).result.list.map((x) => ({ ...x, cat: "spot" })));
    const list = tick.filter((x) => valid.get(x.symbol)?.cat === x.cat).map((x) => {
      const v = valid.get(x.symbol); state.cat.set(x.symbol, v.cat);
      return { symbol: x.symbol, turnover: +x.turnover24h, tick: v.tick, market: v.market };
    });
    return list.sort((a, b) => b.turnover - a.turnover);
  }
  const catOf = (symbol) => state.cat.get(symbol) || "linear";
  const MARKET_LABEL = { spot: "Spot", tradfi: "TradFi", usdc: "USDC" };
  function marketOf(symbol) {
    const a = [...(state.saved.scan?.alerts || []), ...(state.saved.trendScan?.results || [])].find((x) => x.symbol === symbol && x.market);
    return a?.market || (catOf(symbol) === "spot" ? "spot" : "perp");
  }
  const tvSym = (symbol) => `BYBIT:${symbol}${marketOf(symbol) === "spot" ? "" : ".P"}`;

  async function fetchNative(symbol, intervals, signal, extra = "") {
    const out = { rows: {}, now: 0 };
    for (const iv of intervals) {
      const b = await bybit(`kline?category=${catOf(symbol)}&symbol=${symbol}&interval=${iv}&limit=${G.FETCH_LIMIT[iv]}${extra}`, signal);
      out.rows[iv] = b.result.list; out.now = Math.max(out.now, b.time);
    }
    return out;
  }
  // Recent 5m and 15m candles for the liquidity check (no start time: the latest ones).
  async function fetchLowTf(symbol, signal, extra = "") { const raw = await fetchNative(symbol, ["5", "15"], signal, extra); return parseAll(raw.rows, raw.now); }
  const IV_MS = { "5": 3e5, "15": 9e5, "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, "D": 864e5, "W": 6048e5 };
  function parseAll(rows, now) { const n = {}; for (const iv in rows) n[iv] = G.parseBybit(rows[iv], IV_MS[iv], now); return n; }

  async function pool(items, worker, signal, onDone) {
    let next = 0, done = 0;
    async function run() { while (next < items.length) { if (signal.aborted) return; const it = items[next++]; await worker(it); onDone(++done); } }
    await Promise.all(Array.from({ length: CONCURRENCY }, run));
  }

  // ---------- Scan ----------
  async function scan() {
    if (state.running) return;
    if (isTrend()) return scanTrend();
    const presets = G.PRESETS.filter((p) => state.saved.enabled.includes(p.entry));
    if (!presets.length) { $("progress").textContent = "Switch on at least one timeframe."; return; }
    const ctl = new AbortController(); state.abort = ctl; state.running = true; uiRunning(true);
    const tfs = new Set(); presets.forEach((p) => [p.entry, p.backup, p.context].forEach((t) => tfs.add(t)));
    const intervals = G.nativeNeeds([...tfs]);
    const results = [], errors = [], trending = { Long: 0, Short: 0 };
    const prev = state.saved.scan;
    let markets = [], completed = false;
    try {
      $("progress").textContent = "Loading Bybit market list…";
      markets = await universe(ctl.signal);
      state.rawCache.clear();
      await pool(markets, async (m) => {
        try {
          const raw = await fetchNative(m.symbol, intervals, ctl.signal);
          const data = { now: raw.now, native: parseAll(raw.rows, raw.now) };
          let keep = false;
          const all = presets.map((p) => G.evaluate(m.symbol, p, data));
          G.markAgainst(all);
          G.markCleanerTf(all);
          for (const r of all) {
            if (r.trending) trending[r.direction]++;
            if (r.alert) { r.turnover = m.turnover; r.tick = m.tick; r.market = m.market; r.dataNow = raw.now; results.push(r); keep = true; }
          }
          if (keep) state.rawCache.set(m.symbol, raw);
        } catch (e) { if (!ctl.signal.aborted) errors.push(`${m.symbol}: ${e.message}`); }
      }, ctl.signal, (n) => { $("progress").textContent = `Checked ${n} of ${markets.length} · ${results.length} alerts`; });
      completed = !ctl.signal.aborted;
    } catch (e) {
      if (!ctl.signal.aborted) { errors.unshift(e.message); $("progress").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
    }
    // v0.3: liquidity check (flat 5m/15m candles) once per alerted symbol; thin coins are dropped.
    let thin = 0;
    if (results.length && !ctl.signal.aborted) {
      const syms = [...new Set(results.map((r) => r.symbol))], liq = new Map();
      $("progress").textContent = `Checking liquidity on ${syms.length} coins…`;
      await pool(syms, async (sym) => { try { liq.set(sym, await fetchLowTf(sym, ctl.signal)); } catch { /* unknown = not checked */ } }, ctl.signal, () => {});
      for (const r of results) { const d = liq.get(r.symbol); r.liquidity = d ? G.liquidity(d["5"], d["15"], r.entry) : { pass: true, unknown: true, detail: "Liquidity not checked (data unavailable)" }; }
      const before = results.length;
      for (let i = results.length - 1; i >= 0; i--) if (!results[i].liquidity.pass) results.splice(i, 1);
      thin = before - results.length;
    }
    const market = G.applyMarketAsOne(results);
    if (results.length && !ctl.signal.aborted) {
      $("progress").textContent = "Checking lower timeframes for build-ups…";
      await pool(results, async (r) => {
        const p = G.PRESETS.find((x) => x.entry === r.entry);
        const ivs = G.nativeNeeds(p.lower);
        try {
          const raw = await fetchNative(r.symbol, ivs, ctl.signal, `&start=${r.live.t}`);
          r.bonuses.buildUp = G.evaluateBuildUp(r, p, parseAll(raw.rows, raw.now), raw.now);
        } catch { r.bonuses.buildUp = { met: false, detail: "Lower-TF data unavailable" }; }
      }, ctl.signal, () => {});
    }
    results.forEach((r) => { r.score = G.bonusScore(r); });
    // A stopped scan never wipes good alerts: keep earlier alerts for symbols this run didn't reach.
    let merged = results;
    if (!completed && prev?.alerts) {
      const seen = new Set(results.map((r) => r.symbol));
      merged = results.concat(prev.alerts.filter((a) => !seen.has(a.symbol)).map((a) => ({ ...a, stale: true })));
    }
    if (markets.length || merged.length) {
      state.saved.scan = { at: Date.now(), complete: completed, checked: markets.length, trending, market, thin, alerts: merged.map(slim), errors: errors.slice(0, 200) };
      save();
    }
    state.running = false; uiRunning(false);
    if (completed) $("progress").textContent = `Done · ${new Date().toLocaleTimeString()}`;
    else if (ctl.signal.aborted) $("progress").textContent = "Stopped — partial results kept, earlier alerts preserved.";
    render();
  }
  function slim(r) { const { checks, ...rest } = r; return { ...rest, checks: checks.map(({ tf, name, pass, detail }) => ({ tf, name, pass, detail })) }; }

  // ---------- Trend Following scan (v0.7) ----------
  // One request per market: up to 1000 daily candles, replayed through the strategy so the app knows
  // whether the system would be in a trade, where it entered, and what happens at the next open.
  async function fetchDaily(symbol, signal) { const raw = await fetchNative(symbol, ["D"], signal); return { raw, bars: G.parseBybit(raw.rows.D, IV_MS.D, raw.now) }; }
  async function scanTrend() {
    const ctl = new AbortController(); state.abort = ctl; state.running = true; uiRunning(true);
    const results = [], errors = [], prev = state.saved.trendScan;
    let markets = [], completed = false;
    try {
      $("progress").textContent = "Loading Bybit market list…";
      markets = await universe(ctl.signal);
      state.rawCache.clear();
      await pool(markets, async (m) => {
        try {
          const { raw, bars } = await fetchDaily(m.symbol, ctl.signal);
          const r = T.evaluate(m.symbol, bars, trendCfg());
          if (r.status !== "None") { r.turnover = m.turnover; r.market = m.market; results.push(r); state.rawCache.set(m.symbol, raw); }
        } catch (e) { if (!ctl.signal.aborted) errors.push(`${m.symbol}: ${e.message}`); }
      }, ctl.signal, (n) => { $("progress").textContent = `Checked ${n} of ${markets.length} · ${results.filter((r) => r.alert).length} signals`; });
      completed = !ctl.signal.aborted;
    } catch (e) {
      if (!ctl.signal.aborted) { errors.unshift(e.message); $("progress").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
    }
    let merged = results;
    if (!completed && prev?.results) {
      const seen = new Set(results.map((r) => r.symbol));
      merged = results.concat(prev.results.filter((a) => !seen.has(a.symbol)).map((a) => ({ ...a, stale: true })));
    }
    if (markets.length || merged.length) { state.saved.trendScan = { at: Date.now(), complete: completed, checked: markets.length, tp: state.saved.trendOpts.tp, results: merged, errors: errors.slice(0, 200) }; save(); }
    state.running = false; uiRunning(false);
    if (completed) $("progress").textContent = `Done · ${new Date().toLocaleTimeString()}`;
    else if (ctl.signal.aborted) $("progress").textContent = "Stopped — partial results kept, earlier results preserved.";
    render();
  }
  const TREND_GROUPS = [["Entry", "Enter long at next open", "gold"], ["Entry likely", "Likely entry at today's 11am close (live, unconfirmed)", "gold"], ["Exit", "Trade closed: hit the take profit or the 20-day low", ""], ["In trade", "In a trade (system position)", ""], ["Watch", "Watch: within 5% of a breakout", ""]];
  // Quality filters apply to the list without a rescan.
  function passesFilters(r) { const o = state.saved.trendOpts; return (!o.minHistory || (r.historyDays || 0) >= T.CFG.minHistory) && (r.turnover || 0) >= o.minTurnover; }
  function trendGroups(s) { const g = {}; for (const [k] of TREND_GROUPS) g[k] = []; for (const r of [...s.results].sort(T.sortResults)) if (g[r.status] && passesFilters(r)) g[r.status].push(r); return g; }
  function renderTrendOpts() {
    const o = state.saved.trendOpts, s = state.saved.trendScan;
    const TURN = [[0, "Any"], [5e6, "$5m+"], [10e6, "$10m+"], [20e6, "$20m+"], [50e6, "$50m+"], [100e6, "$100m+"]];
    $("trendOpts").innerHTML = `<span class="small muted">Rules:</span>
      <button class="chip" id="optTp" aria-pressed="${o.tp}" title="On = original rules (+100% limit order). Off = no take profit: ride until the 20-day closing low. Rescan after changing.">Take profit +100%</button>
      <span class="small muted" style="margin-left:6px">Filters:</span>
      <button class="chip" id="optHist" aria-pressed="${o.minHistory}" title="Hide coins with less than a year of daily candles on Bybit">1 year+ history</button>
      <select id="optTurn" aria-label="Minimum 24h turnover" title="Hide coins below this 24h turnover">${TURN.map(([v, n]) => `<option value="${v}" ${v === o.minTurnover ? "selected" : ""}>${n} turnover</option>`).join("")}</select>
      ${s && s.tp !== undefined && s.tp !== o.tp ? `<span class="small err">Rescan to apply the take-profit change</span>` : ""}`;
    $("optTp").addEventListener("click", () => { o.tp = !o.tp; save(); renderTrendOpts(); if (levelsMode()) renderChart(); });
    $("optHist").addEventListener("click", () => { o.minHistory = !o.minHistory; save(); render(); });
    $("optTurn").addEventListener("change", (e) => { o.minTurnover = +e.target.value; save(); render(); });
  }
  function trendBadge(st) { const c = st === "Entry" ? "b-entry" : st === "Exit" ? "b-exit" : st === "In trade" ? "b-zone" : st === "Watch" || st === "Entry likely" ? "b-appr" : "b-off"; return `<span class="badge ${c}">${esc(st)}</span>`; }
  const fp = (x) => (Number.isFinite(x) ? T.fmt(x) : "–");
  const pctS = (x) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
  function renderTrend() {
    renderTrendOpts();
    const s = state.saved.trendScan;
    if (!s) { $("stats").hidden = true; $("summary").innerHTML = "Trend Following: press Scan market to check every Bybit USDT perp on the daily chart."; $("errors").innerHTML = ""; $("list").innerHTML = ""; return; }
    const g = trendGroups(s);
    $("stats").hidden = false;
    $("stats").innerHTML = `<div class="stat"><div class="lbl">Markets scanned</div><div class="val cyan">${s.checked}</div></div>
      <div class="stat"><div class="lbl">New entries</div><div class="val long">${g.Entry.length}</div></div>
      <div class="stat"><div class="lbl">Exits</div><div class="val short">${g.Exit.length}</div></div>`;
    $("summary").innerHTML = `${s.complete ? "" : "<span>Partial scan</span>"}
      <span>Likely entries by 11am: <b>${g["Entry likely"].length}</b> · In a trade: <b>${g["In trade"].length}</b> · Watch: <b>${g.Watch.length}</b></span>
      <span>Daily close 11am Melb (00:00 UTC) · Scan ${new Date(s.at).toLocaleString("en-AU")}</span>`;
    $("errors").innerHTML = s.errors.length ? `<details><summary>${s.errors.length} symbols couldn't be checked</summary>${s.errors.map(esc).join("<br>")}</details>` : "";
    const shown = state.saved.showAll ? TREND_GROUPS : TREND_GROUPS.slice(0, 3);
    let html = "";
    const filtered = s.results.filter((r) => g[r.status] && !passesFilters(r)).length;
    if (filtered) html += `<div class="note">${filtered} coin(s) hidden by the filters (history / turnover).</div>`;
    // v0.9.6 (owner, 16 Dec, ANT): never hide a fresh signal silently — list entries/exits the filters removed, with why.
    const hiddenSig = s.results.filter((r) => (r.status === "Entry" || r.status === "Exit") && !passesFilters(r));
    if (hiddenSig.length) {
      const o = state.saved.trendOpts, why = (r) => [o.minHistory && (r.historyDays || 0) < T.CFG.minHistory ? `${r.historyDays || 0} days of history` : "", (r.turnover || 0) < o.minTurnover ? `$${((r.turnover || 0) / 1e6).toFixed(1)}m turnover` : ""].filter(Boolean).join(", ");
      html += `<details class="note" id="hiddenSignals"><summary>${hiddenSig.length} signal(s) hidden by the filters: ${hiddenSig.map((r) => esc(r.symbol.replace("USDT", "")) + (r.status === "Exit" ? " (exit)" : "")).join(", ")}</summary>
        ${hiddenSig.map((r) => `<button class="row panel" data-sym="${esc(r.symbol)}"><div class="top"><span class="sym">${esc(r.symbol.replace("USDT", ""))} <span class="long">Long</span></span></div>
          <div class="small">${trendBadge(r.status)}<span class="muted">hidden: ${esc(why(r))}</span></div></button>`).join("")}</details>`;
    }
    if (!state.saved.showAll) { const hid = g["In trade"].length + g.Watch.length; if (hid) html += `<div class="note">${hid} in-trade and watch coins hidden. Switch to "Everything" to see them.</div>`; }
    for (const [k, title, cls] of shown) {
      html += `<div class="group-title ${cls}">${title} · ${g[k].length}</div>`;
      if (!g[k].length) html += `<div class="muted small">None this scan.</div>`;
      for (const r of g[k]) {
        const line = k === "Entry" ? `Close ${fp(r.close)} · ${r.plan?.tp ? `TP ${fp(r.plan.tp)}` : "no TP"} · 20-day exit ${fp(r.exitLevel)}`
          : k === "Watch" ? `Close ${fp(r.close)} · breakout above ${fp(r.breakoutLevel)}`
          : k === "Entry likely" ? `Live ${fp(r.price)} · needs a close above ${fp(Math.max(r.liveLevel, r.liveSma))}`
          : r.trade ? `In ${r.trade.days}d · <span class="${r.trade.gain >= 0 ? "long" : "short"}">${pctS(r.trade.gain)}</span> · exit at ${fp(r.exitLevel)}` : "";
        html += `<button class="row panel ${state.selected?.symbol === r.symbol ? "active" : ""}" data-sym="${esc(r.symbol)}">
          <div class="top"><span class="sym">${esc(r.symbol.replace("USDT", ""))} <span class="long">Long</span></span>
          <span class="small muted" data-close="${r.nextClose}">${countdown(r.nextClose)}</span></div>
          <div class="small">${trendBadge(r.status)}<span class="muted">${line}</span></div>
          ${r.preview ? `<div class="small err">⏳ ${esc(r.preview)}</div>` : ""}
          ${r.stale ? `<div class="small muted">from earlier scan</div>` : ""}
        </button>`;
      }
    }
    $("list").innerHTML = html;
    $("list").querySelectorAll(".row").forEach((el) => el.addEventListener("click", () => select(el.dataset.sym)));
    if (state.selected) renderDetail();
  }
  function renderTrendDetail(a) {
    const h = a.history || {};
    const tradeRows = (a.recentTrades || []).map((x) => `<li>${T.dateStr(x.entryT)} → ${T.dateStr(x.exitT)} · ${fp(x.entry)} → ${fp(x.exit)} · <span class="${x.ret >= 0 ? "pass" : "fail"}">${pctS(x.ret)}</span> <span class="muted">(${esc(x.why)}, ${x.days}d)</span></li>`).join("");
    $("detail").innerHTML = `
      <h2 style="margin:0 0 4px;font-size:18px">${esc(a.symbol)} · <span class="long">Long</span> · Trend following${state.selected.checked ? ' <span class="badge">checked by hand</span>' : ""}</h2>
      <div class="small muted">Daily chart · 40-day closing-high breakout · exit when price hits the 20-day low · ${a.tpOn === false ? "no take profit" : "+100% take profit"} · ${a.historyDays || "?"} days of history${a.turnover ? ` · 24h turnover $${(a.turnover / 1e6).toFixed(1)}m` : ""}</div>
      <p>${trendBadge(a.status)} ${esc(a.statusDetail || a.reason || "No signal on the latest daily close.")}</p>
      ${a.preview ? `<p class="err small">⏳ ${esc(a.preview)}</p>` : ""}
      ${a.nextClose ? `<p class="small">Next daily close in <b data-close="${a.nextClose}">${countdown(a.nextClose)}</b>.</p>` : ""}
      ${a.plan ? `<h3 class="group-title">Plan</h3><ul class="small">
        <li>${a.fillOpen ? `Entry: today's daily open (11am Melbourne) = <b>${fp(a.fillOpen)}</b> — the price TradingView's Enter Long uses. Live price now ${fp(a.price)}.` : `Entry: market buy at the next daily open (≈ ${fp(a.plan.entry)})`}</li>
        ${a.plan.tp ? `<li>Take profit: limit order at +100% ≈ <b>${fp(a.plan.tp)}</b> (always placed in the original)</li>` : `<li>Take profit: off — ride the trend until price hits the 20-day low exit</li>`}
        <li>Exit: stop order at the 20-day low (now ${fp(a.exitLevel)}; it rises as the trend runs). Closes the moment price hits it</li>
        <li class="muted">20% reference stop ≈ ${fp(a.plan.refStop)}: drawn only; the original didn't place it</li>
        <li class="muted">Original sizing: position = 5% of the account (500 USDT on 10,000)</li></ul>` : ""}
      ${a.trade ? `<h3 class="group-title">System position</h3><ul class="small">
        <li>Entered ${T.dateStr(a.trade.entryT)} at ${fp(a.trade.entry)} · ${a.trade.days} day(s) · now <span class="${a.trade.gain >= 0 ? "pass" : "fail"}">${pctS(a.trade.gain)}</span></li>
        <li>${Number.isFinite(a.trade.tp) ? `Take profit ${fp(a.trade.tp)} · ` : "No take profit · "}closes if price hits ${fp(a.exitLevel)}</li>
        <li class="muted">This is where the rules would be, replayed from ${T.dateStr(h.fromT)}. It isn't your own position.</li></ul>` : ""}
      <h3 class="group-title">Checks (latest daily close)</h3>
      <ul class="checks small">${(a.checks || []).map((c) => `<li><span class="${c.pass ? "pass" : "fail"}">${c.pass ? "✓" : "✗"}</span> ${esc(c.name)} — <span class="muted">${esc(c.detail)}</span></li>`).join("")}</ul>
      <div class="small">Close ${fp(a.close)} · 50-day SMA ${fp(a.sma)} · next breakout level ${fp(a.breakoutLevel)} · next exit level ${fp(a.exitLevel)}</div>
      ${tradeRows ? `<h3 class="group-title">Recent system trades on this coin</h3><ul class="small">${tradeRows}</ul><div class="small muted">${h.wins}/${h.trades} winners since ${T.dateStr(h.fromT)}</div>` : ""}
      <div class="toolbar"><button id="exportBtn">Export candles</button><span class="small muted">Saves the daily candles behind this result.</span></div>
      <p class="note">Signals are rule checks on closed daily candles, not predictions. Anything marked ⏳ is the forming candle and isn't confirmed.</p>`;
    $("exportBtn").addEventListener("click", () => exportCandles(a));
    $("detail").scrollTop = 0;
  }

  // ---------- Rendering ----------
  function esc(s) { return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
  // v0.9 cleaner-timeframe flag (flag only: grading and sorting unchanged)
  function cleanerHtml(a) {
    if (!a.respectAll?.length) return "";
    const line = (x) => `${x.tf}: ${x.rejected} of ${x.touches} zone touches bounced${x.inside ? `, ${x.inside} closed inside` : ""}${x.through ? `, ${x.through} closed through the 20 EMA` : ""}${x.eligible ? "" : !x.contextOk ? " (backup/context not confirming)" : !x.isAlert ? " (not passing all rules)" : " (too few touches)"}`;
    const c = a.cleaner, wk = a.weaker;
    const head = wk
      ? `<p class="small"><b>Hidden from the list.</b> The ${esc(wk.tf)} respects the cradle zone more cleanly, but it isn't passing your rules yet${wk.contextOk ? "" : " (its backup/context isn't confirming)"}. Not one of the best setups right now.</p>`
      : c && !state.selected?.checked && hiddenFor(a, state.saved.scan?.alerts || [])
      ? `<p class="small"><b>Listed on the ${esc(c.tf)} instead.</b> Price respects the cradle zone more cleanly there and it passes all your rules there too, so the ${esc(c.tf)} is the one in your list.</p>`
      : c
      ? `<p class="cleaner"><b>↗ Trade the ${esc(c.tf)}?</b> Price is respecting the cradle zone more cleanly there, and it passes all your rules there too (backup, context, grade).${c.stage ? ` ${esc(c.tf)} is ${esc(c.stage.toLowerCase())}.` : ""}</p>`
      : `<p class="small muted">Zone respect: ${esc(a.entry)} is the cleanest nearby timeframe.</p>`;
    return `${head}<details class="small muted"><summary>Zone respect by timeframe</summary>${a.respectAll.map((x) => `<div${x.tf === a.entry ? ' style="color:var(--text)"' : ""}>${esc(line(x))}</div>`).join("")}</details>`;
  }
  function stageBadge(s) { const c = s === "In the zone" ? "b-zone" : s === "Approaching" ? "b-appr" : s === "Through the zone" ? "b-thru" : "b-off"; return `<span class="badge ${c}">${esc(s)}</span>`; }
  function countdown(t) { const ms = t - Date.now(); if (ms <= 0) return "now"; const h = Math.floor(ms / 36e5), m = Math.floor(ms / 6e4) % 60; return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : h ? `${h}h ${m}m` : `${m}m ${Math.floor(ms / 1000) % 60}s`; }
  const BONUS_NAMES = { buildUp: "Lower-TF build-up", round: "Round number", marketAsOne: "Trending as one", repeating: "Repeating pattern", backupZone: "Backup in zone" };

  // v0.9.7 (owner, 17 Dec, COIN/CONL): "I want the scan to just flag it on the clean TF". An alert is hidden when a
  // nearby timeframe is cleaner but not valid (weaker, v0.9.2), or cleaner AND a valid alert in this scan (cleaner):
  // then only the cleaner timeframe is listed.
  function hiddenFor(a, all) {
    if (a.weaker) return true;
    return !!a.cleaner && all.some((o) => o !== a && o.symbol === a.symbol && o.direction === a.direction && o.entry === a.cleaner.tf && !o.weaker);
  }
  function pickedOver(a, all) { return all.filter((o) => o.symbol === a.symbol && o.direction === a.direction && o.cleaner && o.cleaner.tf === a.entry && !o.weaker).map((o) => o.entry); }

  // The list's grouping and order, shared by the list and the TradingView export.
  function groupScan(s) {
    const bySymbol = new Map();
    for (const a of [...s.alerts].filter((x) => !hiddenFor(x, s.alerts)).sort(G.sortAlerts)) { if (!bySymbol.has(a.symbol)) bySymbol.set(a.symbol, []); bySymbol.get(a.symbol).push(a); }
    const groups = { "A-grade": [], "Be aware": [] };
    for (const [sym, list] of bySymbol) groups[list.some((a) => a.grade === "A-grade") ? "A-grade" : "Be aware"].push([sym, list]);
    return groups;
  }

  function rowHtml(sym, list) {
        const a = list[0], mixed = list.some((x) => x.direction !== a.direction);
        const dirTag = (x) => (mixed ? ` <span class="${x.direction === "Long" ? "long" : "short"}">${x.direction}</span>` : "");
        return `<div class="rowwrap"><button class="row panel ${state.selected?.symbol === sym ? "active" : ""}" data-sym="${esc(sym)}">
          <div class="top"><span class="sym">${esc(sym.replace(/USDT$|USDC$|PERP$/, ""))}${MARKET_LABEL[a.market] ? ` <span class="badge">${MARKET_LABEL[a.market]}</span>` : ""} <span class="${a.direction === "Long" ? "long" : "short"}">${a.direction}</span>${mixed ? ' <span class="small muted">(mixed)</span>' : ""}</span>
          <span class="small muted" data-close="${a.nextClose}">${countdown(a.nextClose)}</span></div>
          <div class="small">${list.map((x) => `${stageBadge(x.stage)}<span class="muted">${x.entry}/${x.backup}/${x.context}</span>${dirTag(x)}`).join(" ")}</div>
          ${list.some((x) => x.weaker) ? `<div class="small muted">${list.filter((x) => x.weaker).map((x) => `${x.entry}: cleaner on ${x.weaker.tf}, which isn't passing your rules yet`).join(" · ")}</div>` : ""}
          ${list.some((x) => x.cleaner) ? `<div class="small cleaner">↗ ${list.filter((x) => x.cleaner).map((x) => `${x.entry}: listed on the ${x.cleaner.tf} instead (cleaner there)`).join(" · ")}</div>` : ""}
          ${list.some((x) => pickedOver(x, state.saved.scan?.alerts || []).length) ? `<div class="small cleaner">✓ ${list.filter((x) => pickedOver(x, state.saved.scan?.alerts || []).length).map((x) => `Cleanest timeframe: ${x.entry} (picked over ${pickedOver(x, state.saved.scan.alerts).join(", ")})`).join(" · ")}</div>` : ""}
          ${list.some((x) => x.against) ? `<div class="small err">⚠ ${list.filter((x) => x.against).map((x) => `${x.entry} ${x.direction.toLowerCase()} is against the ${x.against} trend`).join(" · ")}</div>` : ""}
          <div class="small muted">${Object.entries(a.bonuses).filter(([, v]) => v.met).map(([k]) => `<span class="bonus-on">+ ${BONUS_NAMES[k]}</span>`).join(" · ") || "No bonuses"}${a.stale ? " · from earlier scan" : ""}</div>
        </button>${window.TaurianFeedback ? list.map((x) => tapHtml(x, list.length > 1)).join("") : ""}</div>`;
  }

  // v0.14.0 (owner, 1 Jan 2027: "the one tap is perfect"): 👍 / 👎 under every alert. Saves straight into the feedback
  // store with the candles; feedback only, never changes the scanner's rules.
  const FB = window.TaurianFeedback, votes = new Map(); // alert key → its saved assessment's type and screenshot count
  function tapHtml(a, showTf) {
    const k = FB.alertKey(a), v = votes.get(k), name = `${a.symbol} ${a.entry} ${a.direction}`;
    return `<div class="tap" data-key="${esc(k)}">${showTf ? `<span class="small muted">${a.entry}</span>` : ""}
      <button class="chip tap-up" data-vote="valid" aria-pressed="${v?.type === "valid"}" aria-label="${esc(name)}: I'd trade this" title="I'd trade this">👍</button>
      <button class="chip tap-down" data-vote="incorrect" aria-pressed="${v?.type === "incorrect"}" aria-label="${esc(name)}: I wouldn't trade this" title="I wouldn't trade this">👎</button>
      <label class="chip tap-shot" title="Add a screenshot (optional)"${v ? "" : " hidden"}>📎${v?.shots ? ` ${v.shots}` : ""}<input type="file" accept="image/*" multiple hidden></label>
      <span class="small muted tap-msg" role="status">${v ? (v.type === "borderline" ? "Borderline" : "Saved ✓") : ""}</span></div>`;
  }
  const setVote = (key, rec) => { if (rec) votes.set(key, { type: rec.manual.type, shots: (rec.manual.images || []).length }); else votes.delete(key); };
  function paintTap(key, text, err) {
    for (const el of $("list").querySelectorAll(".tap")) {
      if (el.dataset.key !== key) continue;
      const v = votes.get(key);
      el.querySelectorAll("[data-vote]").forEach((b) => b.setAttribute("aria-pressed", String(v?.type === b.dataset.vote)));
      const shot = el.querySelector(".tap-shot"); shot.hidden = !v; shot.firstChild.textContent = `📎${v?.shots ? ` ${v.shots}` : ""}`;
      const m = el.querySelector(".tap-msg"); m.textContent = text ?? (v ? (v.type === "borderline" ? "Borderline" : "Saved ✓") : ""); m.classList.toggle("err", !!err);
    }
  }
  if (FB) document.addEventListener("taurian-feedback", (e) => { setVote(e.detail.key, e.detail.rec); paintTap(e.detail.key); });
  function wireTaps(alerts) {
    if (!FB) return;
    const byKey = new Map(alerts.map((a) => [FB.alertKey(a), a]));
    $("list").querySelectorAll(".tap").forEach((el) => {
      const key = el.dataset.key, a = byKey.get(key); if (!a) return;
      const run = async (job) => { paintTap(key, "Saving…"); try { await job(); paintTap(key); } catch (e) { paintTap(key, `Couldn't save: ${e.message}`, true); } };
      el.querySelectorAll("[data-vote]").forEach((b) => b.addEventListener("click", () => run(() => FB.quickVote(a, feedbackCtx(a, false), b.dataset.vote))));
      el.querySelector("input").addEventListener("change", (e) => { const f = [...e.target.files]; e.target.value = ""; if (f.length) run(() => FB.quickShots(a, f)); });
      if (!votes.has(key)) FB.byKey(key).then((rec) => { if (rec) { setVote(key, rec); paintTap(key); } }).catch(() => {});
    });
  }
  function feedbackCtx(a, checked) {
    if (a.market && !state.cat.has(a.symbol)) state.cat.set(a.symbol, a.market === "spot" ? "spot" : "linear");
    const p = G.PRESETS.find((x) => x.entry === a.entry);
    return {
      getRaw: () => state.rawCache.get(a.symbol), scanAt: checked ? a.dataNow : state.saved.scan?.at,
      refetch: (end) => fetchNative(a.symbol, G.nativeNeeds([p.entry, p.backup, p.context]), undefined, `&end=${Math.floor(end)}`),
      version: APP_VERSION, tick: a.tick, qualityScore: a.persist ? +G.qualityScore(a).toFixed(2) : null, checkedByHand: !!checked,
      settings: { CFG: G.CFG, LIQ: G.LIQ, enabledTimeframes: state.saved.enabled, preset: p },
    };
  }

  function render() {
    if (isTrend()) return renderTrend();
    const s = state.saved.scan;
    if (!s) { $("stats").hidden = true; $("summary").textContent = "Press Scan market. Scans run only while this page is open."; $("errors").innerHTML = ""; $("list").innerHTML = ""; return; }
    const visible = s.alerts.filter((a) => !hiddenFor(a, s.alerts)), hiddenTf = s.alerts.filter((a) => hiddenFor(a, s.alerts));
    const longA = visible.filter((a) => a.direction === "Long").length, shortA = visible.length - longA;
    $("stats").hidden = false;
    $("stats").innerHTML = `<div class="stat"><div class="lbl">Markets scanned</div><div class="val cyan">${s.checked}</div></div>
      <div class="stat"><div class="lbl">Bullish trends</div><div class="val long">${s.trending.Long}</div></div>
      <div class="stat"><div class="lbl">Bearish trends</div><div class="val short">${s.trending.Short}</div></div>`;
    $("summary").innerHTML = `${s.complete ? "" : "<span>Partial scan</span>"}
      <span>Alerts: <b class="long">${longA} long</b> · <b class="short">${shortA} short</b></span>
      ${s.thin ? `<span>Dropped as too thin: <b>${s.thin}</b></span>` : ""}
      ${hiddenTf.length ? `<span>Hidden, cleaner on another timeframe: <b>${hiddenTf.length}</b></span>` : ""}
      ${s.market?.groups?.length ? `<span><b>Trending as one:</b> ${s.market.groups.slice(0, 3).map((g) => `${g.n} ${esc(g.key.split(" ")[1].toLowerCase())}s on the ${esc(g.key.split(" ")[0])}`).join(" · ")}</span>` : ""}
      <span>Scan ${new Date(s.at).toLocaleString("en-AU")}</span>`;
    $("errors").innerHTML = s.errors.length ? `<details><summary>${s.errors.length} symbols couldn't be checked</summary>${s.errors.map(esc).join("<br>")}</details>` : "";
    const groups = groupScan(s);
    let html = "";
    const shown = state.saved.showAll ? ["A-grade", "Be aware"] : ["A-grade"];
    if (!state.saved.showAll && groups["Be aware"].length) html += `<div class="note">${groups["Be aware"].length} "Be aware" trends hidden. Switch to "Everything that qualifies" to see them.</div>`;
    for (const g of shown) {
      html += `<div class="group-title ${g === "A-grade" ? "gold" : ""}">${g} · ${groups[g].length}</div>`;
      if (!groups[g].length) html += `<div class="muted small">None this scan.</div>`;
      for (const [sym, list] of groups[g]) html += rowHtml(sym, list);
    }
    if (hiddenTf.length) {
      const bySym = new Map();
      for (const a of [...hiddenTf].sort(G.sortAlerts)) { if (!bySym.has(a.symbol)) bySym.set(a.symbol, []); bySym.get(a.symbol).push(a); }
      html += `<details class="hidden-tf"${state.hiddenOpen ? " open" : ""}><summary class="group-title">Hidden: cleaner on another timeframe · ${hiddenTf.length}</summary>
        <div class="small muted" style="margin:4px 0 8px">A nearby timeframe respects the zone better. If that timeframe passes your rules it's listed above instead; if not, these aren't among the best setups yet.</div>
        ${[...bySym].map(([sym, list]) => rowHtml(sym, list)).join("")}</details>`;
    }
    $("list").innerHTML = html;
    $("list").querySelectorAll(".row").forEach((el) => el.addEventListener("click", () => select(el.dataset.sym)));
    wireTaps(s.alerts);
    const hd = $("list").querySelector("details.hidden-tf"); if (hd) hd.addEventListener("toggle", () => { state.hiddenOpen = hd.open; });
    if (state.selected) renderDetail();
  }

  function select(sym) {
    if (isTrend()) {
      const r = state.saved.trendScan.results.find((x) => x.symbol === sym); if (!r) return;
      state.selected = { symbol: sym, alerts: [r], idx: 0, trend: true };
      state.saved.chart = { symbol: sym, tf: "Daily" }; save();
      render(); renderDetail(); renderChart();
      if (window.innerWidth < 900) $("detail").scrollIntoView({ behavior: "smooth" });
      return;
    }
    const alerts = state.saved.scan.alerts.filter((a) => a.symbol === sym).sort(G.sortAlerts);
    state.selected = { symbol: sym, alerts, idx: 0 };
    state.saved.chart = { symbol: sym, tf: alerts[0].entry }; save();
    render(); renderDetail(); renderChart();
    if (window.innerWidth < 900) $("detail").scrollIntoView({ behavior: "smooth" });
  }

  function renderDetail() {
    for (const x of state.selected?.alerts || []) if (x.market && !state.cat.has(x.symbol)) state.cat.set(x.symbol, x.market === "spot" ? "spot" : "linear");
    const sel = state.selected; if (!sel) return;
    const a = sel.alerts[sel.idx];
    if (sel.trend) return renderTrendDetail(a);
    const tabs = sel.alerts.length > 1 ? `<div class="toolbar">${sel.alerts.map((x, i) => `<button class="chip" aria-pressed="${i === sel.idx}" data-i="${i}">${x.entry}</button>`).join("")}</div>` : "";
    const byTf = {}; a.checks.forEach((c) => (byTf[c.tf] ??= []).push(c));
    const verdict = a.alert
      ? `<p><b class="pass">Alert</b> · <span class="${a.grade === "A-grade" ? "grade-a" : ""}">${esc(a.grade)}</span> · ${stageBadge(a.stage)}</p>`
      : `<p><b class="fail">Not an alert</b> · ${esc(!a.trending ? "trend checks failed: " + (a.reason || "") : a.grade === "Reject" ? "price action rejected" : a.liquidity && !a.liquidity.pass ? "too thin to trade" : "outside the alert window (" + (a.stage || "") + ")")}</p>`;
    $("detail").innerHTML = `${tabs}
      <h2 style="margin:0 0 4px;font-size:18px">${esc(a.symbol)} · <span class="${a.direction === "Long" ? "long" : "short"}">${a.direction || ""}</span>${a.grade ? ` · <span class="${a.grade === "A-grade" ? "grade-a" : ""}">${esc(a.grade)}</span>` : ""}${sel.checked ? ' <span class="badge">checked by hand</span>' : ""}${a.asOf ? ` <span class="badge">as of ${esc(new Date(a.asOf).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" }))}</span>` : ""}</h2>
      <div class="small muted">Entry ${a.entry} · Backup ${a.backup} · Context ${a.context}${a.turnover ? ` · 24h turnover $${(a.turnover / 1e6).toFixed(1)}m` : ""}</div>
      ${verdict}
      ${cleanerHtml(a)}
      ${a.against ? `<p class="err small">⚠ Against the ${esc(a.against)} trend. Higher timeframes are usually the stronger trend; check that chart first.</p>` : ""}
      ${a.stage ? `<p>${stageBadge(a.stage)} ${esc(a.stageDetail)}. Next ${a.entry} close in <b data-close="${a.nextClose}">${countdown(a.nextClose)}</b>.</p>` : ""}
      ${a.persist ? `<div class="small">Quality score <b class="${a.grade === "A-grade" ? "grade-a" : ""}">${G.qualityScore(a).toFixed(1)}</b> <span class="muted">(trend ${G.trendScore(a).toFixed(1)} / 10 + bonuses ${G.bonusScore(a)} / 8; ranks setups on the same timeframe and stage)</span></div>` : ""}
      ${a.zone ? `<div class="small">Cradle zone ${fmtP(Math.min(a.zone.near, a.zone.far))} – ${fmtP(Math.max(a.zone.near, a.zone.far))}</div>` : ""}
      ${a.qualityNotes ? `<h3 class="group-title">Price action</h3><ul class="small">${a.qualityNotes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
      ${a.liquidity ? `<div class="small"><span class="${a.liquidity.pass ? (a.liquidity.unknown ? "muted" : "pass") : "fail"}">${a.liquidity.pass ? (a.liquidity.unknown ? "–" : "✓") : "✗"}</span> ${esc(a.liquidity.detail)}</div>` : ""}
      <h3 class="group-title">Checks</h3>
      ${Object.entries(byTf).map(([tf, cs]) => `<div class="small"><b>${tf}</b><ul class="checks">${cs.map((c) => `<li><span class="${c.pass ? "pass" : "fail"}">${c.pass ? "✓" : "✗"}</span> ${esc(c.name)} — <span class="muted">${esc(c.detail)}</span></li>`).join("")}</ul></div>`).join("")}
      ${a.bonuses ? `<h3 class="group-title">Bonus factors</h3>
      <ul class="small">${Object.entries(a.bonuses).map(([k, v]) => `<li class="${v.met ? "bonus-on" : "bonus-off"}">${v.met ? "✓" : "–"} ${BONUS_NAMES[k]} <span class="muted">${esc(v.detail)}</span></li>`).join("")}</ul>` : ""}
      <div class="toolbar"><button id="exportBtn">Export candles</button><span class="small muted">Saves the exact candles behind this result, for tuning.</span></div>
      ${a.alert && window.TaurianFeedback ? `<div id="fbPanel" class="fb-panel"></div>` : ""}
      <p class="note">Alerts are rule checks for you to review, not predictions. Watch the close and judge the cradle candle yourself.</p>`;
    $("detail").querySelectorAll("[data-i]").forEach((b) => b.addEventListener("click", () => { sel.idx = +b.dataset.i; state.saved.chart.tf = sel.alerts[sel.idx].entry; save(); renderDetail(); renderChart(); }));
    $("exportBtn").addEventListener("click", () => exportCandles(a));
    // v0.8 (owner, 15 Dec): Manual Assessment — feedback module only, never changes the scanner's rules
    if (a.alert && window.TaurianFeedback) {
      window.TaurianFeedback.mountPanel($("fbPanel"), a, feedbackCtx(a, sel.checked));
    }
    $("detail").scrollTop = 0;
  }

  // ---------- Check any chart (for calibration) ----------
  async function checkChart(e) {
    e.preventDefault();
    let sym = $("checkSym").value.trim().toUpperCase().replace(/\.P$/, "").replace(/^BYBIT:/, "");
    if (!sym) return;
    if (!/(USDT|USDC|PERP)$/.test(sym)) sym += "USDT";
    // v0.10.0: perp if Bybit lists one, otherwise the spot pair
    if (!state.cat.has(sym)) {
      try {
        const lin = await bybit(`instruments-info?category=linear&symbol=${sym}`);
        if (!lin.result.list.length) { const sp = await bybit(`instruments-info?category=spot&symbol=${sym}`); if (sp.result.list.length) state.cat.set(sym, "spot"); }
        else state.cat.set(sym, "linear");
      } catch { /* fall back to linear */ }
    }
    if (isTrend()) {
      $("progress").textContent = `Checking ${sym} daily…`;
      try {
        const { raw, bars } = await fetchDaily(sym);
        const r = T.evaluate(sym, bars, trendCfg()); state.rawCache.set(sym, raw);
        state.selected = { symbol: sym, alerts: [r], idx: 0, trend: true, checked: true };
        state.saved.chart = { symbol: sym, tf: "Daily" }; save();
        $("progress").textContent = `Checked ${sym} daily`;
        render(); renderDetail(); renderChart();
      } catch (err) { $("progress").innerHTML = `<span class="err">${esc(sym)}: ${esc(err.message)}</span>`; }
      return;
    }
    const p = G.PRESETS.find((x) => x.entry === $("checkTf").value);
    // v0.9.3 (owner, 16 Dec): "As of" date, to export candles from older examples (beyond ~300 candles back).
    const atMs = $("checkAt").value ? new Date($("checkAt").value).getTime() : null;
    const asOf = atMs && atMs < Date.now() - 6e4 ? atMs : null, endQ = asOf ? `&end=${asOf}` : "";
    const atText = asOf ? ` as of ${new Date(asOf).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" })}` : "";
    $("progress").textContent = `Checking ${sym} ${p.entry}${atText}…`;
    try {
      const ms = G.TF[p.entry].ms, near = G.PRESETS.filter((x) => G.TF[x.entry].ms <= ms * 2 && G.TF[x.entry].ms >= ms / 2);
      const ivs = G.nativeNeeds([...new Set(near.flatMap((x) => [x.entry, x.backup, x.context]))]);
      const raw = await fetchNative(sym, ivs, undefined, endQ);
      if (asOf) { raw.now = asOf; raw.asOf = asOf; }
      const data = { now: raw.now, native: parseAll(raw.rows, raw.now) };
      const r = G.evaluate(sym, p, data);
      try { G.markCleanerTf([r, ...near.filter((x) => x !== p).map((x) => G.evaluate(sym, x, data))]); } catch { /* flag is optional */ }
      r.dataNow = raw.now; if (asOf) r.asOf = asOf; if (catOf(sym) === "spot") r.market = "spot";
      try { const ins = await bybit(`instruments-info?category=${catOf(sym)}&symbol=${sym}`); r.tick = +ins.result.list[0].priceFilter.tickSize; } catch { /* tick unknown: order left out */ }
      state.rawCache.set(sym, raw);
      if (r.bonuses) {
        try { const lr = await fetchNative(sym, G.nativeNeeds(p.lower), undefined, `&start=${r.live.t}${endQ}`); r.bonuses.buildUp = G.evaluateBuildUp(r, p, parseAll(lr.rows, lr.now), lr.now); }
        catch { r.bonuses.buildUp = { met: false, detail: "Lower-TF data unavailable" }; }
        delete r.bonuses.marketAsOne;
      }
      try { const d = await fetchLowTf(sym, undefined, endQ); r.liquidity = G.liquidity(d["5"], d["15"], p.entry); }
      catch { r.liquidity = { pass: true, unknown: true, detail: "Liquidity not checked (data unavailable)" }; }
      if (r.alert && !r.liquidity.pass) r.alert = false;
      state.selected = { symbol: sym, alerts: [r], idx: 0, checked: true };
      state.saved.chart = { symbol: sym, tf: p.entry }; save();
      $("progress").textContent = `Checked ${sym} ${p.entry}${atText}${asOf ? " · the chart on the right still shows today; Export candles saves the candles as they were then" : ""}`;
      render(); renderDetail(); renderChart();
    } catch (err) {
      $("progress").innerHTML = `<span class="err">${esc(sym)}: ${esc(err.message)}</span>`;
    }
  }

  function fmtP(x) { return Number(x.toPrecision(6)).toString(); }

  // v0.9.9 (owner, 18 Dec: "its not letting me export"): candles are only kept in memory, so after a refresh the
  // export re-downloads them from Bybit ending at the alert's data time (as the scanner saw them; refetched: true).
  async function exportCandles(a) {
    let raw = state.rawCache.get(a.symbol);
    if (!raw && !state.selected?.trend && a.entry && a.dataNow) {
      try {
        alertNote(`Downloading ${a.symbol} candles as of the scan…`);
        const end = Math.min(a.dataNow, Date.now());
        const ms = G.TF[a.entry].ms, near = G.PRESETS.filter((x) => G.TF[x.entry].ms <= ms * 2 && G.TF[x.entry].ms >= ms / 2);
        raw = await fetchNative(a.symbol, G.nativeNeeds([...new Set([a.entry, a.backup, a.context, ...near.flatMap((x) => [x.entry, x.backup, x.context])])]), undefined, `&end=${end}`);
        raw.now = end; raw.refetched = true; if (a.asOf) raw.asOf = a.asOf;
        state.rawCache.set(a.symbol, raw);
        alertNote(`Exported ${a.symbol} ${a.entry} candles as of the scan`);
      } catch (e) { alertNote(`Couldn't download the candles: ${e.message}`); return; }
    }
    if (!raw) { alertNote("Candles are kept only for the latest scan in this tab. Run a scan, then export."); return; }
    const blob = new Blob([JSON.stringify({ symbol: a.symbol, entry: a.entry, backup: a.backup, context: a.context, now: raw.now, asOf: raw.asOf || null, refetched: !!raw.refetched, exportedAt: new Date().toISOString(), result: slim(a), bybitRows: raw.rows })], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob); link.download = `${a.symbol}_${a.entry}_${raw.asOf ? "asof_" : ""}${new Date(raw.asOf || Date.now()).toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`;
    document.body.appendChild(link); link.click(); link.remove();
  }
  function alertNote(t) { $("progress").textContent = t; }

  // ---------- Chart ----------
  // Recreated on every change with the same studies, so the EMAs and MACD are always there.
  let chartKey = "", tchart = null;
  // v0.7.3 (owner, 14 Dec): in Trend following mode the chart is Taurian's own levels chart (entry, TP,
  // 20-day-low trailing exit, 20% reference stop, 50 SMA, past trades), because the TradingView embed
  // can't draw custom lines. "Show TradingView chart" switches back to the embed.
  const levelsMode = () => isTrend() && !state.saved.trendTv;
  async function renderLevelsChart(symbol) {
    const key = `L|${symbol}|${state.saved.trendOpts.tp}`; if (key === chartKey && tchart) return; chartKey = key;
    if (tchart) { tchart.destroy(); tchart = null; }
    $("tv").innerHTML = `<p class="muted" style="padding:12px">Loading ${esc(symbol)} daily candles…</p>`;
    let raw = state.rawCache.get(symbol);
    if (!raw?.rows?.D) {
      try { raw = await fetchNative(symbol, ["D"]); state.rawCache.set(symbol, raw); }
      catch (e) { if (chartKey === key) $("tv").innerHTML = `<p class="err" style="padding:12px">${esc(symbol)}: ${esc(e.message)}. Use Open in TradingView.</p>`; return; }
    }
    if (chartKey !== key) return; // another coin was picked while loading
    const bars = G.parseBybit(raw.rows.D, IV_MS.D, raw.now);
    if (!window.TrendChart || bars.length < 2) { $("tv").innerHTML = `<p class="muted" style="padding:12px">Not enough daily candles to chart.</p>`; return; }
    tchart = window.TrendChart.create($("tv"));
    tchart.setData(T.chartData(bars, trendCfg()), symbol);
  }
  function renderChart() {
    const { symbol, tf } = state.saved.chart;
    $("chartTf").hidden = isTrend(); $("chartMode").hidden = !isTrend();
    $("chartMode").textContent = state.saved.trendTv ? "Show levels chart" : "Show TradingView chart";
    const iv = (CHART_TF.find(([n]) => n === tf) || ["4H", "240"])[1];
    $("chartTitle").textContent = symbol;
    $("chartTf").value = tf;
    $("tvLink").href = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(tvSym(symbol))}&interval=${encodeURIComponent(iv)}`;
    if (levelsMode()) { $("tvLink").href = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(tvSym(symbol))}&interval=D`; $("chartTitle").textContent = symbol; return renderLevelsChart(symbol); }
    const key = symbol + "|" + iv + "|" + state.saved.strategy; if (key === chartKey) return; chartKey = key;
    if (tchart) { tchart.destroy(); tchart = null; }
    if (!window.TradingView) { $("tv").innerHTML = `<p class="muted" style="padding:12px">Chart couldn't load. Use Open in TradingView.</p>`; return; }
    $("tv").innerHTML = "";
    new window.TradingView.widget({
      container_id: "tv", autosize: true, symbol: tvSym(symbol), interval: iv, timezone: "Australia/Melbourne",
      theme: "dark", style: "1", locale: "en", allow_symbol_change: false, hide_side_toolbar: false, withdateranges: true,
      hide_volume: true, // v0.4.1 (owner, 10 Dec): no volume pane on the chart
      studies_overrides: { "volume.volume.transparency": 100, "volume.volume ma.visible": false },
      // v0.5 theme: slightly brighter purple-tinted chart background, matching candles
      backgroundColor: "#141428", gridColor: "rgba(139,92,246,0.08)",
      overrides: {
        "paneProperties.background": "#141428", "paneProperties.backgroundType": "solid",
        "paneProperties.vertGridProperties.color": "rgba(139,92,246,0.08)", "paneProperties.horzGridProperties.color": "rgba(139,92,246,0.08)",
        "mainSeriesProperties.candleStyle.upColor": "#34e8ac", "mainSeriesProperties.candleStyle.downColor": "#ff4785",
        "mainSeriesProperties.candleStyle.borderUpColor": "#34e8ac", "mainSeriesProperties.candleStyle.borderDownColor": "#ff4785",
        "mainSeriesProperties.candleStyle.wickUpColor": "#34e8ac", "mainSeriesProperties.candleStyle.wickDownColor": "#ff4785",
      },
      studies: isTrend()
        ? [{ id: "MASimple@tv-basicstudies", inputs: { length: 50 } }] // v0.7: the trend filter (50-day SMA)
        : [
          { id: "MAExp@tv-basicstudies", inputs: { length: 10 } },
          { id: "MAExp@tv-basicstudies", inputs: { length: 20 } },
          { id: "MACD@tv-basicstudies", inputs: { fastLength: 12, slowLength: 26, MACDLength: 9 } },
        ],
    });
  }

  // ---------- Controls ----------
  function uiRunning(on) { $("scanBtn").disabled = on; $("stopBtn").hidden = !on; document.querySelectorAll("#tfToggles button, #stratSwitch button, #pullToggle").forEach((b) => (b.disabled = on)); }
  // v0.7: switch between the Cradle scanner and the Trend Following scanner. Each keeps its own last scan.
  function setStrategy(m) {
    state.saved.strategy = m; save();
    $("stratSwitch").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.strat === m)));
    const tr = m === "trend";
    $("tfToggles").hidden = tr; $("pullToggle").hidden = tr; $("btLink").hidden = tr; $("checkTf").hidden = tr; $("checkAt").hidden = tr; $("checkAtLbl").hidden = tr; $("trendOpts").hidden = !tr;
    $("showA").textContent = tr ? "Signals only" : "A-grade only";
    $("showAll").textContent = tr ? "Everything" : "Everything that qualifies";
    $("tvCopy").textContent = tr ? "Copy entries" : "Copy A-grade";
    $("tvCopy").title = tr ? "Copies today's new entries as BYBIT:XXXUSDT.P, comma-separated" : "Copies the A-grade coins as BYBIT:XXXUSDT.P, comma-separated. In TradingView open your coloured list, click +, paste, Enter.";
    $("tvCopyBoth").textContent = tr ? "Copy all" : "Copy both";
    state.selected = null;
    $("detail").innerHTML = `<span class="muted">${tr ? "Select a coin to see the trend-following signal and levels, or check any chart above." : "Select an alert to see why it qualified, or check any chart above."}</span>`;
    if (tr) state.saved.chart.tf = "Daily";
    render(); renderChart();
  }
  $("chartMode").addEventListener("click", () => { state.saved.trendTv = !state.saved.trendTv; save(); chartKey = ""; renderChart(); });
  $("stratSwitch").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { if (!state.running && b.dataset.strat !== state.saved.strategy) setStrategy(b.dataset.strat); }));
  function buildToggles() {
    $("tfToggles").innerHTML = G.PRESETS.map((p) => `<button class="chip" data-tf="${p.entry}" aria-pressed="${state.saved.enabled.includes(p.entry)}" title="${p.entry} entry · ${p.backup} backup · ${p.context} context">${p.entry}</button>`).join("");
    $("mktToggles").innerHTML = [["perp", "USDT perps"], ["usdc", "USDC perps"], ["tradfi", "TradFi"], ["spot", "Spot"]].map(([k, n]) => `<button class="chip" data-mkt="${k}" aria-pressed="${!!state.saved.markets[k]}" title="${{ perp: "Bybit USDT perpetuals on crypto coins", usdc: "Bybit USDC perpetuals (coins that aren't already scanned as USDT perps)", tradfi: "Stocks, commodities, forex and other TradFi contracts (and xStock spot tokens when Spot is on)", spot: "Bybit USDT spot pairs (only coins that aren't already scanned as perps)" }[k]}">${n}</button>`).join("");
    $("mktToggles").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      const k = b.dataset.mkt, on = !state.saved.markets[k];
      if (!on && Object.entries(state.saved.markets).filter(([x, v]) => v && x !== k).length === 0) return; // keep at least one
      state.saved.markets[k] = on; b.setAttribute("aria-pressed", String(on)); save();
    }));
    $("tfToggles").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      const tf = b.dataset.tf, on = state.saved.enabled.includes(tf);
      state.saved.enabled = on ? state.saved.enabled.filter((x) => x !== tf) : [...state.saved.enabled, tf];
      b.setAttribute("aria-pressed", String(!on)); save();
    }));
    const syncPull = () => { $("pullToggle").textContent = `Entry pullbacks: ${state.saved.entryPull}+ candles`; $("pullToggle").setAttribute("aria-pressed", String(state.saved.entryPull === 3)); };
    syncPull();
    $("pullToggle").addEventListener("click", () => {
      if (state.running) return;
      state.saved.entryPull = state.saved.entryPull === 3 ? 2 : 3; G.CFG.entryPullbackCandles = state.saved.entryPull; save(); syncPull();
    });
    $("chartTf").innerHTML = CHART_TF.map(([n]) => `<option>${n}</option>`).join("");
    $("chartTf").addEventListener("change", (e) => { state.saved.chart.tf = e.target.value; save(); renderChart(); });
  }
  $("scanBtn").addEventListener("click", scan);
  $("checkAt").max = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  const syncAt = () => { $("checkAtClear").hidden = !$("checkAt").value; };
  $("checkAt").addEventListener("input", syncAt);
  $("checkAtClear").addEventListener("click", () => { $("checkAt").value = ""; syncAt(); });
  $("checkTf").innerHTML = G.PRESETS.map((p) => `<option ${p.entry === "4H" ? "selected" : ""}>${p.entry}</option>`).join("");
  $("checkForm").addEventListener("submit", checkChart);
  function setFilter(all) { state.saved.showAll = all; save(); $("showA").setAttribute("aria-pressed", String(!all)); $("showAll").setAttribute("aria-pressed", String(all)); render(); }
  $("showA").addEventListener("click", () => setFilter(false));
  $("showAll").addEventListener("click", () => setFilter(true));
  setFilter(state.saved.showAll);
  // keep the layout's height in step with the header (it wraps on narrow screens)
  const fitHead = () => document.documentElement.style.setProperty("--head", document.querySelector("header").offsetHeight + "px");
  window.addEventListener("resize", fitHead); fitHead();
  $("stopBtn").addEventListener("click", () => state.abort?.abort());
  // v0.5.5 (owner, 11 Dec): export the coins currently shown in the list (A-grade only, or everything, as filtered),
  // in list order, as TradingView symbols. TradingView accepts a comma-separated paste in a watchlist's "+" box.
  // v0.5.6: buttons work regardless of the filter — A-grade only, or both lists (A-grade first, then Be aware).
  function tvGroups() {
    if (isTrend()) { const s = state.saved.trendScan; if (!s) return null; const g = trendGroups(s); const t = (l) => l.map((r) => tvSym(r.symbol));
      return { a: t([...g.Entry, ...g["Entry likely"]]), b: t([...g.Exit, ...g["In trade"], ...g.Watch]), la: "Entries (incl. likely)", lb: "Exits, in trade, watch" }; }
    const s = state.saved.scan; if (!s) return null; const g = groupScan(s); const t = (l) => l.map(([sym]) => tvSym(sym)); return { a: t(g["A-grade"]), b: t(g["Be aware"]), la: "A-grade", lb: "Be aware" };
  }
  async function tvCopy(both) {
    const g = tvGroups(); const syms = g ? (both ? [...g.a, ...g.b] : g.a) : [];
    if (!syms.length) { alertNote(g ? "No coins in that list this scan." : "Nothing to copy yet. Run a scan first."); return; }
    const text = syms.join(","), what = both ? `${g.a.length} ${g.la} + ${g.b.length} ${g.lb}` : `${g.a.length} ${g.la}`;
    try { await navigator.clipboard.writeText(text); $("tvText").hidden = true; alertNote(`Copied ${what} coins. In TradingView: open your coloured list → + → paste → Enter.`); }
    catch { $("tvText").hidden = false; $("tvText").value = text; $("tvText").select(); alertNote("Couldn't copy automatically. The list is selected in the box: press Ctrl+C."); }
  }
  $("tvCopy").addEventListener("click", () => tvCopy(false));
  $("tvCopyBoth").addEventListener("click", () => tvCopy(true));
  $("tvFile").addEventListener("click", () => {
    const g = tvGroups(); if (!g || !(g.a.length + g.b.length)) { alertNote("Nothing to export yet. Run a scan first."); return; }
    // TradingView's Import list understands ###Section headings
    const parts = []; if (g.a.length) parts.push("###" + g.la, ...g.a); if (g.b.length) parts.push("###" + g.lb, ...g.b);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([parts.join(",")], { type: "text/plain" }));
    link.download = `Taurian_${isTrend() ? "Trend_" : ""}${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(link); link.click(); link.remove();
    alertNote(`Downloaded ${g.a.length} ${g.la} + ${g.b.length} ${g.lb} coins (in two sections) for TradingView's Import list.`);
  });
  // v0.5.2 (owner, 10 Dec): Down / Up arrow keys step through the candidates in the list.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if (e.altKey || e.ctrlKey || e.metaKey || /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
    const syms = [...$("list").querySelectorAll(".row")].map((el) => el.dataset.sym);
    if (!syms.length) return;
    e.preventDefault();
    const cur = syms.indexOf(state.selected?.symbol);
    const next = cur < 0 ? 0 : Math.max(0, Math.min(syms.length - 1, cur + (e.key === "ArrowDown" ? 1 : -1)));
    if (next === cur) return;
    select(syms[next]);
    $("list").querySelector(`.row[data-sym="${CSS.escape(syms[next])}"]`)?.scrollIntoView({ block: "nearest" });
  });
  // v0.5.1: drag the bar under the chart to set its height; remembered on this device.
  (function chartResize() {
    const wrap = $("chartWrap"), grip = $("chartGrip"); if (!grip) return;
    if (state.saved.chartH) wrap.style.height = state.saved.chartH + "px";
    let startY = 0, startH = 0;
    const move = (e) => { const h = Math.max(220, Math.min(window.innerHeight - 120, startH + e.clientY - startY)); wrap.style.height = h + "px"; };
    const up = () => { document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", up); wrap.style.pointerEvents = "";
      state.saved.chartH = Math.round(wrap.getBoundingClientRect().height); save(); };
    grip.addEventListener("pointerdown", (e) => { e.preventDefault(); startY = e.clientY; startH = wrap.getBoundingClientRect().height;
      wrap.style.pointerEvents = "none"; // the TradingView iframe would otherwise swallow the drag
      document.addEventListener("pointermove", move); document.addEventListener("pointerup", up); });
    grip.addEventListener("dblclick", () => { wrap.style.height = ""; delete state.saved.chartH; save(); }); // double-click = back to default
  })();
  setInterval(() => document.querySelectorAll("[data-close]").forEach((el) => (el.textContent = countdown(+el.dataset.close))), 1000);

  buildToggles(); setStrategy(state.saved.strategy);
})();
