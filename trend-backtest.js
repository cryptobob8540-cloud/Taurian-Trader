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
  const DEF = { coins: "100", period: "0", minHistory: 365, takerPct: TB.DEFAULTS.takerPct, makerPct: TB.DEFAULTS.makerPct, stake: 100 };
  let opts = { ...DEF };
  try { opts = { ...DEF, ...JSON.parse(localStorage.getItem(STORE) || "{}") }; } catch { /* blocked */ }
  const NUM = ["minHistory", "takerPct", "makerPct", "stake"], SEL = ["coins", "period"];
  const state = { coins: null, results: null, mode: "half", sort: "ret", running: false, ctrl: null, coinsKey: "" };
  function save() { try { localStorage.setItem(STORE, JSON.stringify(opts)); } catch { /* full */ } }
  for (const k of [...NUM, ...SEL]) {
    $(k).value = opts[k];
    $(k).addEventListener("change", () => {
      opts[k] = NUM.includes(k) ? Math.max(0, +$(k).value || 0) : $(k).value; save();
      if (k === "coins") { if (state.coins && !state.running) $("progress").textContent = "Coins changed: press Run backtest to download."; return; }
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
    return rows.map((r) => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4] }))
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
      if (+opts.coins) list = list.slice(0, +opts.coins);
      const coins = []; let done = 0, failed = 0;
      let next = 0;
      async function worker() {
        while (next < list.length && !signal.aborted) {
          const m = list[next++];
          try { const bars = await daily(m.symbol, signal); if (bars.length > 60) coins.push({ symbol: m.symbol, bars }); }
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
    state.results = TB.runAll(state.coins, { fromT, minHistory: opts.minHistory, takerPct: opts.takerPct, makerPct: opts.makerPct, stake: opts.stake });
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
          ${row("Still open (not counted above)", (r) => r.open.length, String, { hi: false, sep: true })}
        </tbody></table>
        <p class="note">Bold = best of the three. Returns include fees (taker ${opts.takerPct}%, maker ${opts.makerPct}%), no funding. Drawdown and streaks run in exit-date order across all coins. Past results on coins that still trade today, so delisted coins that crashed are missing; real results would likely be worse.</p>
        <div class="legend">${TB.MODES.map((m) => `<span><i style="background:${COLORS[m.key]}"></i>${esc(m.name)}</span>`).join("")}</div>
        ${curves(R)}` : `<p class="note">No trades with these settings.</p>`}
      </div>
      <div class="panel">
        <div class="toolbar tabs">${TB.MODES.map((m) => `<button class="chip" data-mode="${m.key}" aria-pressed="${state.mode === m.key}">${esc(m.short)}</button>`).join("")}
          <span class="small muted">Sort:</span><select id="sortBy"><option value="ret">Biggest return</option><option value="worst">Biggest loss</option><option value="date">Newest</option></select></div>
        <div class="scroll"><table><thead><tr><th>Coin</th><th>Entry</th><th>Exit</th><th class="num">Days</th><th class="num">Entry $</th><th class="num">Exit $</th><th class="num">Return</th><th class="num">Peak</th><th>How it ended</th></tr></thead>
          <tbody id="tradeRows">${tradeRows()}</tbody></table></div>
      </div>`;
    $("sortBy").value = state.sort;
    $("sortBy").addEventListener("change", () => { state.sort = $("sortBy").value; $("tradeRows").innerHTML = tradeRows(); });
    document.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => { state.mode = b.dataset.mode; render(); }));
  }
  function tradeRows() {
    const r = state.results[state.mode];
    const list = [...r.open, ...r.trades];
    list.sort(state.sort === "worst" ? (a, b) => a.ret - b.ret : state.sort === "date" ? (a, b) => b.entryT - a.entryT : (a, b) => b.ret - a.ret);
    return list.slice(0, 400).map((t) => `<tr${t.open ? ' class="skipped"' : ""} data-k="${esc(t.symbol)}"><td>${esc(t.symbol.replace(/USDT$/, ""))}</td><td>${day(t.entryT)}</td><td>${t.open ? "open" : day(t.exitT)}</td><td class="num">${t.days}</td><td class="num">${px(t.entry)}</td><td class="num">${px(t.exit)}</td><td class="num ${t.ret > 0 ? "pos" : "neg"}">${pct(t.ret)}</td><td class="num">${pct(t.peakRet, 0)}</td><td class="small">${esc(t.why)}</td></tr>`).join("")
      + (list.length > 400 ? `<tr><td colspan="9" class="note">Showing 400 of ${list.length}.</td></tr>` : "");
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
