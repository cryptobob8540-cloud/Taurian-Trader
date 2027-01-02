/* Taurian Trader — page for the new Cradle picker (picker.html). Separate from the live scanner: shares no saved data with it. */
(function () {
  "use strict";
  const G = window.GPEngine, P = window.TTPicker, API = "https://api.bybit.com/v5/market/";
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const IV_MS = { "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, D: 864e5, W: 6048e5 };
  const LIMIT = { "30": 300, "60": 600, "120": 300, "240": 800, "360": 300, "720": 300, D: 400, W: 150 };
  const TV = { "30m": "30", "1H": "60", "2H": "120", "3H": "180", "4H": "240", "6H": "360", "8H": "480", "12H": "720", "16H": "960", Daily: "D", "2D": "2D" };
  const VERSION = $("ver").textContent.trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const S = { coins: new Map(), list: null, at: 0, running: false, stop: false, failed: [], sel: null };

  async function bybit(path) {
    for (let a = 0; a < 5; a++) {
      let res;
      try { res = await fetch(API + path, { credentials: "omit" }); } catch { if (a === 4) throw new Error("Can't reach Bybit from this browser"); await sleep(800 * (a + 1)); continue; }
      if (res.status === 429 || res.status === 403) { await sleep(1500 * (a + 1)); continue; }
      if (!res.ok) throw new Error(`Bybit HTTP ${res.status}`);
      const b = await res.json();
      if (b.retCode === 10006) { await sleep(1500 * (a + 1)); continue; }
      if (b.retCode !== 0) throw new Error(`Bybit: ${b.retMsg || b.retCode}`);
      return b;
    }
    throw new Error("Bybit is rate limiting, try again in a minute");
  }
  async function universe() {
    const info = []; let cur = "";
    for (let i = 0; i < 10; i++) { const b = await bybit(`instruments-info?category=linear&limit=1000${cur ? "&cursor=" + encodeURIComponent(cur) : ""}`); info.push(...b.result.list); cur = b.result.nextPageCursor; if (!cur) break; }
    const crypto = new Set(["", "innovation", "adventure"]), ok = new Map();
    for (const i of info) if (i.status === "Trading" && i.contractType === "LinearPerpetual" && i.quoteCoin === "USDT" && crypto.has(String(i.symbolType || "").toLowerCase())) ok.set(i.symbol, +i.priceFilter.tickSize);
    const t = (await bybit("tickers?category=linear")).result.list;
    return t.filter((x) => ok.has(x.symbol)).map((x) => ({ symbol: x.symbol, tick: ok.get(x.symbol), turnover: +x.turnover24h })).sort((a, b) => b.turnover - a.turnover);
  }

  // ---------- Snapshot packing: prices as whole ticks, each one stored as the change from the one before ----------
  function pack(rows, tick) {
    const r = [...rows].sort((a, b) => a[0] - b[0]), t = [], v = []; let pt = 0, pc = 0;
    for (const x of r) {
      const q = [1, 2, 3, 4].map((k) => Math.round(+x[k] / tick));
      t.push(+x[0] - pt); pt = +x[0];
      v.push(q[0] - pc, q[1] - q[0], q[2] - q[0], q[3] - q[0]); pc = q[3];
    }
    return { t, v };
  }
  function unpack(p, tick) {
    const out = []; let t = 0, c = 0; const dec = Math.max(0, Math.min(12, Math.ceil(-Math.log10(tick)) + 1)), f = (n) => (n * tick).toFixed(dec);
    for (let i = 0; i < p.t.length; i++) { t += p.t[i]; const o = c + p.v[4 * i]; c = o + p.v[4 * i + 3]; out.push([String(t), f(o), f(o + p.v[4 * i + 1]), f(o + p.v[4 * i + 2]), f(c)]); }
    return out.reverse();
  }
  const parsed = (coin) => { const native = {}; for (const iv in coin.rows) native[iv] = G.parseBybit(unpack(coin.rows[iv], coin.tick), IV_MS[iv], coin.now); return { native, now: coin.now }; };
  window.TTSnapshot = { pack, unpack };

  async function loadCoin(m) {
    const rows = {}; let now = 0;
    for (const iv in LIMIT) { const b = await bybit(`kline?category=linear&symbol=${encodeURIComponent(m.symbol)}&interval=${iv}&limit=${LIMIT[iv]}`); rows[iv] = pack(b.result.list, m.tick); now = Math.max(now, +b.time); }
    const coin = { tick: m.tick, turnover: m.turnover, now, rows };
    coin.read = P.readCoin(m.symbol, parsed(coin));
    if (coin.read.best) coin.read.best.turnover = m.turnover;
    return coin;
  }

  async function scan() {
    if (S.running) { S.stop = true; return; }
    S.running = true; S.stop = false; S.failed = []; $("scan").textContent = "Stop"; $("save").disabled = true;
    const fresh = new Map(); let ms = [], err = "";
    try {
      $("progress").textContent = "Loading the coin list…";
      ms = await universe(); let next = 0, done = 0;
      await Promise.all(Array.from({ length: 8 }, async () => {
        while (next < ms.length && !S.stop) { const m = ms[next++]; try { fresh.set(m.symbol, await loadCoin(m)); } catch (e) { S.failed.push(m.symbol); } $("progress").textContent = `Looked at ${++done} of ${ms.length} coins`; }
      }));
    } catch (e) { err = e.message; }
    S.running = false; $("scan").textContent = "Scan market";
    // a stopped or failed scan never replaces the last full list
    const full = !err && !S.stop && fresh.size > 0;
    if (full) { S.coins = fresh; S.at = Date.now(); S.list = P.shortlist([...fresh.values()].map((c) => c.read)); S.sel = null; }
    $("save").disabled = !S.coins.size;
    $("progress").textContent = err ? err : !full ? (S.stop ? "Stopped. Nothing changed." : "No coins could be loaded.") : `Done at ${new Date(S.at).toLocaleTimeString()} · ${fresh.size} coins${S.failed.length ? ` · ${S.failed.length} couldn't be loaded` : ""}`;
    render();
  }

  // ---------- List ----------
  const name = (s) => s.replace(/USDT$/, "");
  function reason(r) {
    const t = r.trend, bits = [];
    bits.push(t.steps <= 1 ? "New trend, first pullback" : `${t.steps} pushes ${r.direction === "Long" ? "up" : "down"}`);
    bits.push(t.match >= 0.82 ? "clean candles" : t.match >= 0.7 ? "fairly clean candles" : "jagged candles");
    if (r.movedFrom) bits.push(`moved up, the ${r.movedFrom} pullback wasn't clean`);
    if (r.dailyBroken) bits.push("Daily doesn't agree");
    if (t.level) bits.push("cleared older levels");
    return bits.join(", ");
  }
  function card(r) {
    return `<button class="row" data-sym="${esc(r.symbol)}" aria-pressed="${S.sel === r.symbol}"><span class="top"><b>${esc(name(r.symbol))} <span class="${r.direction === "Long" ? "long" : "short"}">${r.direction}</span></b><span class="tf">${r.tf}</span></span>
      <span class="why">${esc(reason(r))}</span>
      <span class="st">${r.status === "Ready" ? (r.entryCandle ? "Entry candle has formed" : "Touching the cradle zone") : esc(r.wait.join("; "))}</span></button>`;
  }
  function render() {
    const L = S.list; if (!L) return;
    const box = (title, cls, rows, empty) => `<h2 class="${cls}">${title} · ${rows.length}</h2>${rows.length ? rows.map(card).join("") : `<p class="muted">${empty}</p>`}`;
    $("list").innerHTML = box("Ready", "ready", L.ready, L.watching.length ? "Nothing good enough is ready. The best trends are still waiting below." : "Nothing good enough right now.") + box("Watching", "watch", L.watching, "Nothing to watch.")
      + (L.good > P.CFG.maxShown ? `<p class="muted">Only the best ${P.CFG.maxShown} are shown. ${L.good - P.CFG.maxShown} more passed but rank lower.</p>` : "");
    $("list").querySelectorAll("[data-sym]").forEach((b) => b.addEventListener("click", () => { S.sel = b.dataset.sym; render(); show(S.sel); }));
    if (!S.sel && (L.ready[0] || L.watching[0])) { S.sel = (L.ready[0] || L.watching[0]).symbol; render(); show(S.sel); }
  }

  // ---------- One coin ----------
  function show(sym, tf) {
    const coin = S.coins.get(sym); if (!coin) return;
    const all = coin.read.all, best = coin.read.best, r = all.find((x) => x.tf === (tf || best?.tf)) || [...all].sort((a, b) => (b.score || 0) - (a.score || 0))[0];
    const inList = S.list.ready.concat(S.list.watching).some((x) => x.symbol === sym), rank = S.list.ranked.findIndex((x) => x.symbol === sym) + 1;
    const verdict = inList ? `On the list on the ${best.tf}.` : rank ? `Not shown: it ranks ${rank}, and only the best ${P.CFG.maxShown} are shown.` : best ? `Not shown: its best timeframe (${best.tf}) scores ${Math.round(best.score)}, and ${P.CFG.floor} is needed.` : "Not shown: no timeframe has a good trend with a setup still to come.";
    $("detail").innerHTML = `<div class="dh"><h2>${esc(name(sym))} ${r.direction ? `<span class="${r.direction === "Long" ? "long" : "short"}">${r.direction}</span>` : ""} ${r.tf}</h2><a target="_blank" rel="noopener" href="https://www.tradingview.com/chart/?symbol=BYBIT:${encodeURIComponent(sym)}.P&interval=${TV[r.tf]}">Open in TradingView</a></div>
      <p>${esc(verdict)}</p><canvas id="cv" role="img" aria-label="${esc(name(sym))} ${r.tf} candles with the cradle zone and MACD line"></canvas>
      <div class="tw"><table><thead><tr><th>Timeframe</th><th>Way</th><th>Trend</th><th>Where it's at</th></tr></thead><tbody>${all.map((x) => `<tr class="${x.tf === r.tf ? "on" : ""}"><td><button class="link" data-tf="${x.tf}">${x.tf}</button></td><td>${x.direction || "–"}</td><td>${x.trend ? Math.round(x.score) : "–"}</td><td>${esc(x.status ? (x.status === "Ready" ? "Ready" : "Watching: " + x.wait.join("; ")) : x.skip)}</td></tr>`).join("")}</tbody></table></div>`;
    $("detail").querySelectorAll("[data-tf]").forEach((b) => b.addEventListener("click", () => show(sym, b.dataset.tf)));
    S.draw = () => draw(G.barsFor(r.tf, parsed(coin).native, coin.now), r.level?.price); S.draw();
  }
  function draw(bars, level) {
    const cv = $("cv"); if (!cv) return;
    const W = cv.clientWidth, H = cv.clientHeight, d = window.devicePixelRatio || 1, x = cv.getContext("2d"); cv.width = W * d; cv.height = H * d; x.scale(d, d); x.clearRect(0, 0, W, H);
    const cl = bars.map((b) => b.c), a = G.ema(cl, 10), b2 = G.ema(cl, 20), m = G.macdLine(cl), N = Math.min(bars.length, W < 500 ? 70 : 120), s = bars.length - N, V = bars.slice(s), pw = (W - 8) / (N + 4), ph = H * 0.76;
    if (!N) return;
    const hi = Math.max(...V.map((b) => b.h)), lo = Math.min(...V.map((b) => b.l)), Y = (p) => 8 + (ph - 16) * (hi - p) / (hi - lo || 1), X = (i) => 4 + (i + 0.5) * pw;
    const css = getComputedStyle(document.documentElement), col = (n) => css.getPropertyValue(n).trim();
    for (let i = 1; i < N; i++) { const k = s + i; if (!Number.isFinite(b2[k - 1])) continue; x.fillStyle = a[k] > b2[k] ? "rgba(52,232,172,.22)" : "rgba(255,71,133,.22)"; x.beginPath(); x.moveTo(X(i - 1), Y(a[k - 1])); x.lineTo(X(i), Y(a[k])); x.lineTo(X(i), Y(b2[k])); x.lineTo(X(i - 1), Y(b2[k - 1])); x.fill(); }
    V.forEach((b, i) => { x.fillStyle = x.strokeStyle = b.c >= b.o ? col("--green") : col("--red"); x.beginPath(); x.moveTo(X(i), Y(b.h)); x.lineTo(X(i), Y(b.l)); x.stroke(); x.fillRect(X(i) - pw * 0.35, Math.min(Y(b.o), Y(b.c)), Math.max(1, pw * 0.7), Math.max(1, Math.abs(Y(b.o) - Y(b.c)))); });
    if (level && level < hi && level > lo) { x.strokeStyle = x.fillStyle = col("--muted") || "#999"; x.setLineDash([5, 4]); x.beginPath(); x.moveTo(0, Y(level)); x.lineTo(W, Y(level)); x.stroke(); x.setLineDash([]); x.font = "11px sans-serif"; x.fillText("level it broke " + +level.toPrecision(4), 6, Y(level) - 4); }
    const mv = m.slice(s), f = mv.filter(Number.isFinite); if (!f.length) return;
    const mh = Math.max(...f, 0), ml = Math.min(...f, 0), MY = (v) => ph + 8 + (H - ph - 16) * (mh - v) / (mh - ml || 1);
    x.strokeStyle = col("--line"); x.beginPath(); x.moveTo(0, MY(0)); x.lineTo(W, MY(0)); x.stroke();
    x.strokeStyle = col("--cyan"); x.lineWidth = 1.5; x.beginPath(); let on = false; mv.forEach((v, i) => { if (!Number.isFinite(v)) return; on ? x.lineTo(X(i), MY(v)) : x.moveTo(X(i), MY(v)); on = true; }); x.stroke();
  }

  // ---------- Save market snapshot ----------
  async function saveSnapshot() {
    $("save").disabled = true; $("saveNote").textContent = "Packing…";
    try {
      const coins = {}; for (const [k, c] of S.coins) coins[k] = { tick: c.tick, turnover: c.turnover, now: c.now, rows: c.rows };
      const pick = (r) => ({ symbol: r.symbol, tf: r.tf, direction: r.direction, score: +r.score.toFixed(1), status: r.status, wait: r.wait });
      const body = JSON.stringify({ kind: "taurian-market-snapshot", v: 1, version: VERSION, at: S.at, failed: S.failed, shown: S.list.ready.concat(S.list.watching).map(pick), ranked: S.list.ranked.map(pick), coins });
      const gz = await new Response(new Blob([body]).stream().pipeThrough(new CompressionStream("gzip"))).blob();
      const d = new Date(S.at), z = (n) => String(n).padStart(2, "0"), a = document.createElement("a");
      a.download = `Taurian_market_${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}-${z(d.getMinutes())}.json.gz`;
      a.href = URL.createObjectURL(gz); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      $("saveNote").textContent = `Saved ${a.download} (${(gz.size / 1e6).toFixed(1)} MB) to your Downloads.`;
    } catch (e) { $("saveNote").textContent = "Couldn't save: " + e.message; }
    $("save").disabled = false;
  }

  $("scan").addEventListener("click", scan);
  $("save").addEventListener("click", saveSnapshot);
  $("find").addEventListener("submit", (e) => {
    e.preventDefault(); let q = $("sym").value.trim().toUpperCase().replace(/\.P$/, ""); if (!q) return; if (!q.endsWith("USDT")) q += "USDT";
    if (!S.coins.size) { $("progress").textContent = "Scan the market first, then look up a coin."; return; }
    if (!S.coins.has(q)) { $("progress").textContent = `${q} isn't in this scan.`; return; }
    S.sel = q; render(); show(q);
  });
  window.addEventListener("resize", () => S.draw && S.draw());
})();
