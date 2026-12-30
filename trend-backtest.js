/* Taurian Trader — Trend Following backtest page (v0.13.0). Separate from the scanner; changes nothing there. */
(function () {
  "use strict";
  const TB = window.TaurianTrendBT;
  const API = "https://api.bybit.com/v5/market/";
  const STORE = "taurian-trendbt-v1", CONCURRENCY = 6, MAX_PAGES = 6, DAY = 864e5;
  const COLORS = { tp100: "#22d3ee", trail: "#ffd166", half: "#34e8ac" };
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pct = (x, d = 1) => (Number.isFinite(x) ? `${x >= 0 ? "+" : ""}${(x * 100).toFixed(d)}%` : "—");
  const usd = (x) => (Number.isFinite(x) ? `${x < 0 ? "−" : ""}$${Math.abs(x).toLocaleString(undefined, { maximumFractionDigits: 0 })}` : "—");
  const day = (t) => new Date(t).toISOString().slice(0, 10);
  const px = (x) => { const a = Math.abs(x); return a >= 100 ? x.toFixed(2) : a >= 1 ? x.toFixed(4) : x.toPrecision(5); };

  // ---------- settings ----------
  const DEF = { coins: "100", period: "0", minHistory: 365, btcSma: "0", takerPct: TB.DEFAULTS.takerPct, makerPct: TB.DEFAULTS.makerPct, stake: 100,
    leverage: "1", mmrPct: 0.5, start: 10000, riskPct: 1, stopPct: 20, maxOpen: 5, topN: "50", rankBy: "then", maxExposure: 100, ddLimit: 25 };
  let opts = { ...DEF };
  try { opts = { ...DEF, ...JSON.parse(localStorage.getItem(STORE) || "{}") }; } catch { /* blocked */ }
  const NUM = ["minHistory", "takerPct", "makerPct", "mmrPct", "stake", "start", "riskPct", "stopPct", "maxOpen", "maxExposure", "ddLimit"], SEL = ["coins", "period", "btcSma", "topN", "rankBy", "leverage"];
  const ACCT = ["start", "riskPct", "stopPct", "maxOpen", "topN", "rankBy", "maxExposure", "ddLimit"];
  const state = { coins: null, results: null, mode: "half", sort: "ret", running: false, ctrl: null, coinsKey: "" };
  function save() { try { localStorage.setItem(STORE, JSON.stringify(opts)); } catch { /* full */ } }
  for (const k of [...NUM, ...SEL]) {
    $(k).value = opts[k];
    $(k).addEventListener("change", () => {
      opts[k] = NUM.includes(k) ? Math.max(0, +$(k).value || 0) : $(k).value; save();
      if (k === "coins") { if (state.coins && !state.running) $("progress").textContent = "Coins changed: press Run backtest to download."; return; }
      if (state.coins && ACCT.includes(k)) { renderAccount(); return; }
      if (state.coins) { compute(); $("progress").textContent = `Re-ran on the ${state.coins.length} coins already downloaded.`; }
    });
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
    const valid = new Set(); let cursor = "";
    for (let page = 0; page < 10; page++) {
      const b = await bybit(`instruments-info?category=linear&limit=1000${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`, signal);
      for (const i of b.result.list) if (i.status === "Trading" && i.contractType === "LinearPerpetual" && i.quoteCoin === "USDT" && ["", "innovation", "adventure"].includes(String(i.symbolType || "").toLowerCase())) valid.add(i.symbol); // crypto USDT perps only
      cursor = b.result.nextPageCursor; if (!cursor) break;
    }
    const t = await bybit("tickers?category=linear", signal);
    return t.result.list.filter((x) => valid.has(x.symbol)).map((x) => ({ symbol: x.symbol, turnover: +x.turnover24h })).sort((a, b) => b.turnover - a.turnover);
  }
  // Every closed daily candle Bybit has for the coin, oldest first.
  async function daily(symbol, signal) {
    const rows = []; let end = "", now = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const b = await bybit(`kline?category=linear&symbol=${symbol}&interval=D&limit=1000${end}`, signal);
      now = Math.max(now, b.time || 0);
      const list = b.result.list; if (!list.length) break;
      rows.push(...list);
      if (list.length < 1000) break;
      end = `&end=${+list[list.length - 1][0] - 1}`;
    }
    now = now || Date.now();
    const seen = new Set();
    return rows.map((r) => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[6] || 0 }))
      .filter((b) => b.t + DAY <= now && !seen.has(b.t) && seen.add(b.t)).sort((a, b) => a.t - b.t);
  }

  // ---------- run ----------
  async function run() {
    if (state.running) return;
    state.running = true; state.ctrl = new AbortController(); ui(true);
    const signal = state.ctrl.signal;
    try {
      $("progress").textContent = "Loading the coin list…";
      let list = await universe(signal);
      if (+opts.coins) { const btc = list.find((x) => x.symbol === "BTCUSDT"); list = list.slice(0, +opts.coins); if (btc && !list.includes(btc)) list.push(btc); } // BTC is always needed for the market filter
      const coins = []; let done = 0, failed = 0;
      let next = 0;
      async function worker() {
        while (next < list.length && !signal.aborted) {
          const rank = next, m = list[next++];
          try { const bars = await daily(m.symbol, signal); if (bars.length > 60) coins.push({ symbol: m.symbol, bars, rank }); }
          catch (e) { if (signal.aborted) return; failed++; }
          done++; $("progress").textContent = `Downloading daily candles: ${done} / ${list.length} coins${failed ? ` (${failed} failed)` : ""}…`;
        }
      }
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      if (signal.aborted) { $("progress").textContent = "Stopped."; return; }
      state.coins = coins; compute();
      $("progress").textContent = `Done: ${coins.length} coins${failed ? `, ${failed} couldn't be downloaded` : ""}.`;
    } catch (e) { if (!signal.aborted) $("progress").textContent = e.message; }
    finally { state.running = false; ui(false); }
  }
  function ui(on) { $("runBtn").disabled = on; $("stopBtn").hidden = !on; }
  $("runBtn").addEventListener("click", run);
  $("stopBtn").addEventListener("click", () => state.ctrl?.abort());

  function compute() {
    const fromT = +opts.period ? Date.now() - +opts.period * 30.44 * DAY : 0;
    state.results = TB.runAll(state.coins, { fromT, minHistory: opts.minHistory, takerPct: opts.takerPct, makerPct: opts.makerPct, stake: opts.stake, leverage: +opts.leverage, mmrPct: opts.mmrPct, btcSma: +opts.btcSma });
    render();
  }

  // ---------- render ----------
  function render() {
    const R = state.results, keys = TB.MODES.map((m) => m.key);
    const best = (f, hi = true) => { const v = keys.map((k) => f(R[k])); const b = hi ? Math.max(...v.filter(Number.isFinite)) : Math.min(...v.filter(Number.isFinite)); return keys.filter((k, i) => v[i] === b); };
    const row = (label, f, fmt, { hi = true, cls, sep } = {}) => {
      const winners = best(f, hi);
      return `<tr${sep ? ' class="sep"' : ""}><td>${label}</td>${keys.map((k) => { const v = f(R[k]); const c = cls ? cls(v) : ""; return `<td class="num ${c}">${winners.includes(k) && keys.length > 1 ? "<b>" + fmt(v) + "</b>" : fmt(v)}</td>`; }).join("")}</tr>`;
    };
    const s = (k) => R[k].stats;
    const sign = (v) => (v > 0 ? "pos" : v < 0 ? "neg" : "");
    const n = s("tp100").n || s("trail").n;
    $("results").innerHTML = `
      <div class="panel">
        <div class="group-title" style="margin-top:0">Exits compared</div>
        ${n ? `<table class="cmp"><thead><tr><th></th>${TB.MODES.map((m) => `<th class="num" style="color:${COLORS[m.key]}">${esc(m.short)}</th>`).join("")}</tr></thead><tbody>
          ${row("Trades", (r) => r.stats.n || 0, String, { hi: false })}
          ${row("Win rate", (r) => r.stats.winRate, (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(0)}%` : "—"))}
          ${row("Average win", (r) => r.stats.avgWin, (v) => pct(v), { cls: sign })}
          ${row("Average loss", (r) => (r.stats.n && r.stats.avgLoss < 0 ? r.stats.avgLoss : NaN), (v) => (Number.isFinite(v) ? pct(v) : "no losses"), { cls: sign })}
          ${row("Average per trade", (r) => r.stats.expectancy, (v) => pct(v), { cls: sign })}
          ${row("Median trade", (r) => r.stats.median, (v) => pct(v), { cls: sign })}
          ${row("Profit factor", (r) => r.stats.profitFactor, (v) => (Number.isFinite(v) ? v.toFixed(2) : "∞"))}
          ${row(`Total profit ($${opts.stake} a trade)`, (r) => r.stats.profit, usd, { cls: sign })}
          ${row("Biggest drawdown", (r) => r.stats.maxDD, usd, { hi: false })}
          ${row("Worst losing streak", (r) => r.stats.worstStreak, String, { hi: false })}
          ${row("Best trade", (r) => r.stats.best, (v) => pct(v, 0), { cls: sign })}
          ${row("Total profit without the top trade", (r) => r.top1.profit, usd, { cls: sign, sep: true })}
          ${row("Total profit without the top 3 trades", (r) => r.top3.profit, usd, { cls: sign })}
          ${row("Average per trade without the top 3", (r) => r.top3.expectancy, (v) => pct(v), { cls: sign })}
          ${row("Average deepest dip from entry", (r) => r.stats.avgDip, (v) => pct(v), { cls: sign, sep: true })}
          ${row("Worst dip from entry", (r) => r.stats.worstDip, (v) => pct(v, 0), { cls: sign })}
          ${row("Trades that dipped past −20%", (r) => r.stats.dip20, (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(0)}%` : "—"), { hi: false })}
          ${row("Trades that dipped past −30%", (r) => r.stats.dip30, (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(0)}%` : "—"), { hi: false })}
          ${row("Trades that dipped past −50%", (r) => r.stats.dip50, (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(0)}%` : "—"), { hi: false })}
          ${row(`Liquidated at ${opts.leverage}x`, (r) => r.stats.liquidated || 0, String, { hi: false, cls: (v) => (v ? "neg" : "") })}
          ${row("Still open (not counted above)", (r) => r.open.length, String, { hi: false, sep: true })}
        </tbody></table>
        ${+opts.btcSma && !state.coins.some((c) => c.symbol === "BTCUSDT") ? `<p class="note neg">Market filter is on but BTCUSDT wasn't downloaded, so it isn't applied.</p>` : ""}
        <p class="note">${+opts.btcSma ? `<b>Market filter on:</b> new trades only while BTC closes above its ${opts.btcSma}-day SMA. ` : ""}Bold = best of the three. Returns include fees (taker ${opts.takerPct}%, maker ${opts.makerPct}%), no funding. ${+opts.leverage > 1 ? `At ${opts.leverage}x a trade is liquidated when a daily low falls ${((1 / +opts.leverage - opts.mmrPct / 100) * 100).toFixed(1)}% below its entry, losing its margin (on a take-profit day we assume the low came first).` : "At 1x nothing can be liquidated; dips only matter if they trigger the 20-day exit."} Drawdown and streaks run in exit-date order across all coins. Past results on coins that still trade today, so delisted coins that crashed are missing; real results would likely be worse.</p>
        <div class="legend">${TB.MODES.map((m) => `<span><i style="background:${COLORS[m.key]}"></i>${esc(m.name)}</span>`).join("")}</div>
        ${curves(R)}` : `<p class="note">No trades with these settings.</p>`}
      </div>
      <div class="panel" id="acct"></div>
      <div class="panel">
        <div class="toolbar tabs">${TB.MODES.map((m) => `<button class="chip" data-mode="${m.key}" aria-pressed="${state.mode === m.key}">${esc(m.short)}</button>`).join("")}
          <span class="small muted">Sort:</span><select id="sortBy"><option value="ret">Biggest return</option><option value="worst">Biggest loss</option><option value="date">Newest</option></select></div>
        <div class="scroll"><table><thead><tr><th>Coin</th><th>Entry</th><th>Exit</th><th class="num">Days</th><th class="num">Entry $</th><th class="num">Exit $</th><th class="num">Return</th><th class="num">Peak</th><th class="num">Deepest dip</th><th>How it ended</th></tr></thead>
          <tbody id="tradeRows">${tradeRows()}</tbody></table></div>
      </div>`;
    $("sortBy").value = state.sort;
    $("sortBy").addEventListener("change", () => { state.sort = $("sortBy").value; $("tradeRows").innerHTML = tradeRows(); });
    document.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => { state.mode = b.dataset.mode; render(); }));
    renderAccount();
  }
  function acctOpts() { return { start: opts.start, riskPct: opts.riskPct, stopPct: opts.stopPct, maxOpen: opts.maxOpen, topN: +opts.topN || Infinity, rankBy: opts.rankBy, maxExposure: opts.maxExposure / 100, ddLimit: opts.ddLimit / 100 }; }
  function renderAccount() {
    const el = $("acct"); if (!el || !state.results) return;
    const r = state.results[state.mode], o = acctOpts(), a = TB.account(r.trades, o), g = TB.riskGrid(r.trades, o);
    const P = (x, d = 1) => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : "—");
    const tile = (lbl, val, sub, cls = "") => `<div class="stat"><div class="lbl">${lbl}</div><div class="val ${cls}">${val}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>`;
    const all = TB.MODES.map((m) => ({ m, a: TB.account(state.results[m.key].trades, o), g: TB.riskGrid(state.results[m.key].trades, o) }));
    const setup = `${+opts.topN ? `Top ${opts.topN} ${opts.rankBy === "today" ? "today" : "at the time"}` : "All coins"} · ${opts.maxOpen} open · ${opts.riskPct}% risk · ${opts.leverage}x · market filter ${+opts.btcSma ? `BTC > ${opts.btcSma}-day SMA` : "off"}${+opts.period ? ` · last ${opts.period} months` : ""}`;
    const summary = `<div class="group-title" style="margin-top:0">All three exits, your settings</div>
      <p class="small muted" style="margin:0 0 6px">${esc(setup)}</p>
      <table class="cmp" id="acctCmp"><thead><tr><th>Exit</th><th class="num">A year</th><th class="num">Return</th><th class="num">Biggest drawdown</th><th class="num">Worst streak</th><th class="num">Trades</th><th class="num">Win rate</th><th class="num">Best risk within ${opts.ddLimit}%</th></tr></thead><tbody>
      ${all.map(({ m, a, g }) => `<tr><td style="color:${COLORS[m.key]}">${esc(m.short)}</td><td class="num ${a.cagr >= 0 ? "pos" : "neg"}">${Number.isFinite(a.cagr) ? pct(a.cagr, 0) : "—"}</td><td class="num">${pct(a.ret, 0)}</td><td class="num ${a.maxDD > o.ddLimit ? "neg" : ""}">${P(a.maxDD)}</td><td class="num">${a.worstStreak}</td><td class="num">${a.taken}</td><td class="num">${P(a.winRate, 0)}</td><td class="num">${g.best ? `${g.best.riskPct}% → ${Number.isFinite(g.best.cagr) ? pct(g.best.cagr, 0) : "—"} a year, ${P(g.best.maxDD)} DD` : "none"}</td></tr>`).join("")}
      </tbody></table>`;
    el.innerHTML = `${summary}<div class="toolbar tabs" style="margin-top:14px"><span class="group-title" style="margin:0 8px 0 0">Details</span>${TB.MODES.map((m) => `<button class="chip" data-amode="${m.key}" aria-pressed="${state.mode === m.key}">${esc(m.short)}</button>`).join("")}</div>
      <div class="stats">
        ${tile("End balance", usd(a.end), `from ${usd(a.start)}`, a.end >= a.start ? "pos" : "neg")}
        ${tile("Return", pct(a.ret, 0), Number.isFinite(a.cagr) ? `${pct(a.cagr, 0)} a year over ${a.years.toFixed(1)} yrs` : "", a.ret >= 0 ? "pos" : "neg")}
        ${tile("Biggest drawdown", P(a.maxDD), `your limit ${opts.ddLimit}%`, a.maxDD > o.ddLimit ? "neg" : "")}
        ${tile("Worst losing streak", a.worstStreak, "trades in a row")}
        ${tile("Trades taken", a.taken, `${a.skipped} skipped (max ${opts.maxOpen} open) · ${+opts.topN ? `top ${opts.topN} ${opts.rankBy === "today" ? "today" : "at the time"}` : "all coins"}`)}
        ${tile("Win rate", P(a.winRate, 0), `${a.stillOpen} still open at the end`)}
      </div>
      ${acctCurve(a)}
      <div class="group-title">Risk per trade, same rules</div>
      <table class="cmp"><thead><tr><th>Risk %</th><th class="num">End balance</th><th class="num">Return</th><th class="num">A year</th><th class="num">Biggest drawdown</th><th class="num">Worst streak</th></tr></thead><tbody>
        ${g.rows.map((x) => `<tr${g.best === x ? ' class="best"' : ""}><td>${x.riskPct}%${g.best === x ? " ← best within your limit" : ""}</td><td class="num ${x.end >= x.start ? "pos" : "neg"}">${usd(x.end)}</td><td class="num">${pct(x.ret, 0)}</td><td class="num">${Number.isFinite(x.cagr) ? pct(x.cagr, 0) : "—"}</td><td class="num ${x.maxDD > o.ddLimit ? "neg" : ""}">${P(x.maxDD)}</td><td class="num">${x.worstStreak}</td></tr>`).join("")}
      </tbody></table>
      <p class="note">${g.best ? `At <b>${g.best.riskPct}%</b> risk the biggest drawdown was ${P(g.best.maxDD)}, inside your ${opts.ddLimit}% limit.` : `Every risk level here went past your ${opts.ddLimit}% drawdown limit.`} Each trade is sized so a ${opts.stopPct}% drop loses the risk %; the strategy has no stop in the market, so a trade can lose more than that. Drawdown counts closed trades only (open trades aren't marked daily), so real swings would be a bit bigger. Past results, not a promise.</p>`;
    el.querySelectorAll("[data-amode]").forEach((b) => b.addEventListener("click", () => { state.mode = b.dataset.amode; render(); }));
  }
  function acctCurve(a) {
    if (a.curve.length < 2) return "";
    const W = 900, H = 180, pad = 64, c = a.curve, t0 = c[0].t, t1 = c[c.length - 1].t;
    const ys = c.map((p) => p.bal), lo = Math.min(a.start, ...ys), hi = Math.max(a.start, ...ys), span = hi - lo || 1;
    const X = (t) => pad + (t - t0) / (t1 - t0 || 1) * (W - pad - 8), Y = (y) => 10 + (hi - y) / span * (H - 30);
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;margin-top:10px" role="img" aria-label="Account balance over time">
      <line x1="${pad}" x2="${W - 8}" y1="${Y(a.start)}" y2="${Y(a.start)}" stroke="#2b2b4d" stroke-dasharray="4 4"/>
      <text x="4" y="${Y(hi) + 4}" fill="#9d99c2" font-size="11">${usd(hi)}</text><text x="4" y="${Y(lo) + 4}" fill="#9d99c2" font-size="11">${usd(lo)}</text>
      <polyline points="${c.map((p) => `${X(p.t).toFixed(1)},${Y(p.bal).toFixed(1)}`).join(" ")}" fill="none" stroke="${COLORS[state.mode]}" stroke-width="2"/>
      <text x="${pad}" y="${H - 4}" fill="#9d99c2" font-size="11">${day(t0)}</text><text x="${W - 8}" y="${H - 4}" fill="#9d99c2" font-size="11" text-anchor="end">${day(t1)}</text></svg>`;
  }
  function tradeRows() {
    const r = state.results[state.mode];
    const list = [...r.open, ...r.trades];
    list.sort(state.sort === "worst" ? (a, b) => a.ret - b.ret : state.sort === "date" ? (a, b) => b.entryT - a.entryT : (a, b) => b.ret - a.ret);
    return list.slice(0, 400).map((t) => `<tr${t.open ? ' class="skipped"' : ""} data-k="${esc(t.symbol)}"><td>${esc(t.symbol.replace(/USDT$/, ""))}</td><td>${day(t.entryT)}</td><td>${t.open ? "open" : day(t.exitT)}</td><td class="num">${t.days}</td><td class="num">${px(t.entry)}</td><td class="num">${px(t.exit)}</td><td class="num ${t.ret > 0 ? "pos" : "neg"}">${pct(t.ret)}</td><td class="num">${pct(t.peakRet, 0)}</td><td class="num ${t.dip <= -0.2 ? "neg" : ""}">${pct(t.dip, 0)}</td><td class="small ${t.liquidated ? "neg" : ""}">${esc(t.why)}</td></tr>`).join("")
      + (list.length > 400 ? `<tr><td colspan="10" class="note">Showing 400 of ${list.length}.</td></tr>` : "");
  }
  function curves(R) {
    const W = 900, H = 220, pad = 56;
    const all = TB.MODES.map((m) => R[m.key].stats.curve || []).filter((c) => c.length > 1);
    if (!all.length) return "";
    const ts = all.flat().map((p) => p.t), ys = all.flat().map((p) => p.eq);
    const t0 = Math.min(...ts), t1 = Math.max(...ts), lo = Math.min(0, ...ys), hi = Math.max(0, ...ys), span = hi - lo || 1;
    const X = (t) => pad + (t - t0) / (t1 - t0 || 1) * (W - pad - 8), Y = (y) => 10 + (hi - y) / span * (H - 30);
    const lines = TB.MODES.map((m) => { const c = R[m.key].stats.curve || []; return c.length > 1 ? `<polyline points="${c.map((p) => `${X(p.t).toFixed(1)},${Y(p.eq).toFixed(1)}`).join(" ")}" fill="none" stroke="${COLORS[m.key]}" stroke-width="2"/>` : ""; }).join("");
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;margin-top:10px" role="img" aria-label="Profit over time for each exit">
      <line x1="${pad}" x2="${W - 8}" y1="${Y(0)}" y2="${Y(0)}" stroke="#2b2b4d" stroke-dasharray="4 4"/>
      <text x="4" y="${Y(hi) + 4}" fill="#9d99c2" font-size="11">${usd(hi)}</text><text x="4" y="${Y(lo) + 4}" fill="#9d99c2" font-size="11">${usd(lo)}</text>
      ${lines}
      <text x="${pad}" y="${H - 4}" fill="#9d99c2" font-size="11">${day(t0)}</text><text x="${W - 8}" y="${H - 4}" fill="#9d99c2" font-size="11" text-anchor="end">${day(t1)}</text></svg>`;
  }
})();
