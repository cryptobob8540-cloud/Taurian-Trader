/* Taurian Trader — Cradle scanner feedback (v0.8, 15 Dec 2026).
 * Owner's spec "Cradle Scanner Feedback & Accuracy Improvement System" + amendment (no Missed Setup).
 * A separate diagnostic module: it never changes the scanner's rules, the Trend Following strategy or the backtest.
 * - CODES: F01–F60 rejection codes (diagnostic labels only; never turned into rules automatically)
 * - snapshot(): the market exactly as the scanner saw it at the alert — no later candles (no hindsight)
 * - IndexedDB storage, CSV/JSON export, import, and the Manual Assessment panel for the scanner page.
 * Pure parts run in Node for tests (module.exports); storage and UI need a browser.
 */
(function (root) {
  "use strict";
  const G = root.GPEngine || (typeof require !== "undefined" ? require("./engine.js") : null);

  const TYPES = {
    valid: { label: "Valid Setup", icon: "🟢", cls: "fb-valid", hint: "I agree with the scanner" },
    borderline: { label: "Borderline", icon: "🟡", cls: "fb-border", hint: "Questionable, needs more thought" },
    incorrect: { label: "Incorrect Pass", icon: "🔴", cls: "fb-wrong", hint: "The scanner passed something I would reject" },
  };
  const CODES = [
    { cat: "Market structure", items: [["F01", "Incorrect trend direction"], ["F02", "Invalid HH/HL or LH/LL structure"], ["F03", "Messy or overlapping price action"], ["F04", "Poor cyclicity"], ["F05", "Sideways or ranging market"], ["F06", "Trend insufficiently established"], ["F07", "Trend appears exhausted"], ["F08", "Previous structural swing has been broken"]] },
    { cat: "Moving averages and Cradle Zone", items: [["F09", "Incorrect EMA alignment"], ["F10", "EMAs too flat"], ["F11", "EMAs tangled or repeatedly crossing"], ["F12", "Excessive EMA separation"], ["F13", "Price hasn't reached the Cradle Zone"], ["F14", "Price has penetrated too far through the Cradle Zone"], ["F15", "Price repeatedly chopping through the EMAs"]] },
    { cat: "Pullback quality", items: [["F16", "Pullback too aggressive"], ["F17", "Pullback too deep"], ["F18", "Pullback too shallow"], ["F19", "Pullback too prolonged"], ["F20", "Pullback lacks clean structure"], ["F21", "Insufficient preceding impulsive move"], ["F22", "Potential reversal rather than continuation"]] },
    { cat: "Cradle candle quality", items: [["F23", "Cradle candle too large"], ["F24", "Excessive candle wicks"], ["F25", "Poor candle shape"], ["F26", "Incorrect candle location"], ["F27", "Incorrect candle identified as the Cradle candle"], ["F28", "No valid Cradle candle formed"], ["F29", "Candle hasn't closed or confirmed"]] },
    { cat: "MACD and momentum", items: [["F30", "No valid MACD convergence"], ["F31", "Incorrect MACD swing points compared"], ["F32", "MACD divergence against intended trade"], ["F33", "Insufficient trend momentum"], ["F34", "Excessive opposing momentum during pullback"]] },
    { cat: "Multiple timeframe analysis", items: [["F35", "Backup timeframe doesn't support trade"], ["F36", "Higher timeframe doesn't support trade"], ["F37", "Incorrect timeframe combination"], ["F38", "Higher timeframe structure conflicts with entry"], ["F39", "Lower timeframe price action is unsuitable"]] },
    { cat: "Trade quality and execution", items: [["F40", "Insufficient liquidity"], ["F41", "Excessively wick-heavy market"], ["F42", "Nearby support or resistance obstructing trade"], ["F43", "Insufficient room to achieve 1R"], ["F44", "Unsuitable stop-loss placement"], ["F45", "Entry has already triggered"], ["F46", "Signal generated too late"], ["F47", "Signal generated too early"], ["F48", "Excessive or abnormal volatility"]] },
    { cat: "Bonus factor errors", items: [["F49", "BF1 — Incorrect round number identification"], ["F50", "BF2 — Incorrect repeating Cradle pattern identification"], ["F51", "BF3 — Incorrect breakout and pullback identification"], ["F52", "BF4 — Incorrect clean cyclicity identification"], ["F53", "Incorrect backup timeframe bonus"], ["F54", "Incorrect lower timeframe build-up bonus"], ["F55", "Incorrect A-grade classification"], ["F56", "Incorrect Be Aware classification"]] },
    { cat: "Other", items: [["F57", "Technically qualifies but discretionary rejection"], ["F58", "Incorrect scanner status"], ["F59", "Duplicate or outdated signal"], ["F60", "Other — manual explanation required"]] },
  ];
  const CODE_NAME = Object.fromEntries(CODES.flatMap((c) => c.items));
  const CODE_CAT = Object.fromEntries(CODES.flatMap((c) => c.items.map(([k]) => [k, c.cat])));
  const IV_MS = { "5": 3e5, "15": 9e5, "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, D: 864e5, W: 6048e5 };
  const KEEP = 260; // derived candles kept per timeframe (≥200 asked for); raw rows keep the full warm-up history
  const FEES = { maker: 0.018, taker: 0.05, slip: 0.2 }; // owner's calculator (12 Dec)

  const alertKey = (a) => `${a.symbol}|${a.entry}|${a.direction}|${a.live?.t ?? "?"}`;
  const round = (x, d = 8) => (x == null || !Number.isFinite(x) ? null : Number(x.toPrecision(d)));

  // ---------- Snapshot: the market as the scanner saw it ----------
  // raw = { rows: {interval: bybit rows}, now } — the scan's own download, or a re-download that ended at the scan time.
  // refetched = true when re-downloaded later: then candles still forming at `now` are dropped (their values then are
  // unknown), except the entry candle, which is restored from the alert's own saved live candle.
  function snapshot(a, raw, refetched) {
    const now = raw.now, notes = [], unavailable = [];
    const rows = {};
    for (const iv in raw.rows) rows[iv] = raw.rows[iv].filter((r) => +r[0] <= now && (!refetched || +r[0] + IV_MS[iv] <= now));
    if (refetched) notes.push("Re-downloaded after the scan, ending at the scan time. Candles still forming then were dropped (except the entry candle, restored from the alert).");
    const native = {}; for (const iv in rows) native[iv] = G.parseBybit(rows[iv], IV_MS[iv], now);
    const long = a.direction !== "Short", real = (x) => (long ? x : -x);
    const tfs = {};
    for (const tf of [...new Set([a.entry, a.backup, a.context])]) {
      let bars;
      try { bars = G.barsFor(tf, native, now); } catch { unavailable.push(`${tf} candles`); continue; }
      if (refetched) bars = bars.filter((b) => b.closed);
      if (tf === a.entry && a.live && (!bars.length || bars[bars.length - 1].t < a.live.t)) bars.push({ t: a.live.t, o: a.live.o, h: a.live.h, l: a.live.l, c: a.live.c, closed: false });
      if (tf === a.entry && a.live && bars.length && bars[bars.length - 1].t === a.live.t) Object.assign(bars[bars.length - 1], { o: a.live.o, h: a.live.h, l: a.live.l, c: a.live.c, closed: false });
      if (bars.length < 30) { unavailable.push(`${tf} history (${bars.length} candles)`); }
      const closes = bars.map((b) => b.c), e10 = G.ema(closes, 10), e20 = G.ema(closes, 20), macd = G.macdLine(closes);
      const X = long ? bars : G.mirror(bars), closedX = X.filter((b) => b.closed);
      const typ = closedX.length >= 5 ? G.typicalRange(closedX) : null;
      let sw = [];
      try { sw = typ ? G.swings(closedX, typ) : []; } catch { unavailable.push(`${tf} swings`); }
      const from = Math.max(0, bars.length - KEEP);
      tfs[tf] = {
        role: tf === a.entry ? "entry" : tf === a.backup ? "backup" : "context",
        candles: bars.length, typical: round(typ),
        bars: bars.slice(from).map((b, k) => [b.t, b.o, b.h, b.l, b.c, b.closed ? 1 : 0, round(e10[from + k]), round(e20[from + k]), round(macd[from + k])]),
        barsFields: ["t", "o", "h", "l", "c", "closed", "ema10", "ema20", "macd"],
        swings: sw.slice(-16).map((s) => ({ type: long ? s.type : s.type === "H" ? "L" : "H", t: closedX[s.i]?.t, price: round(real(s.p)) })),
      };
    }
    const m = measures(a, tfs[a.entry], long);
    if (m.unavailable) unavailable.push(...m.unavailable);
    return { dataNow: now, refetched: !!refetched, notes, unavailable, rawRows: rows, timeframes: tfs, measures: m.values };
  }

  // Measurements on the entry timeframe (long view internally, reported in real prices)
  function measures(a, T, long) {
    const out = {}, un = [];
    if (!T || T.bars.length < 30 || !T.typical) return { values: out, unavailable: ["entry measurements"] };
    const B = T.bars.map(([t, o, h, l, c, closed, e10, e20]) => ({ t, o, h, l, c, closed, e10, e20 }));
    const X = long ? B : B.map((b) => ({ ...b, o: -b.o, h: -b.l, l: -b.h, c: -b.c, e10: -b.e10, e20: -b.e20 }));
    const n = X.length - 1, typ = T.typical, live = X[n], closed = X.filter((b) => b.closed);
    const shape = (b) => { const r = b.h - b.l; return r > 0 ? { range: round(r), rangeVsTypical: round(r / typ, 4), body: round(Math.abs(b.c - b.o) / r, 4), upperWick: round((b.h - Math.max(b.o, b.c)) / r, 4), lowerWick: round((Math.min(b.o, b.c) - b.l) / r, 4), closeFromLow: round((b.c - b.l) / r, 4), closedTradeWay: b.c > b.o } : null; };
    out.note = "Wick and close measurements are in the trade's direction (for shorts 'lower wick' is the wick toward the trade's side, i.e. the upper wick on the chart).";
    out.typicalRange = round(typ);
    const tr = []; for (let i = Math.max(1, closed.length - 14); i < closed.length; i++) tr.push(Math.max(closed[i].h - closed[i].l, Math.abs(closed[i].h - closed[i - 1].c), Math.abs(closed[i].l - closed[i - 1].c)));
    out.atr14 = tr.length ? round(tr.reduce((s, x) => s + x, 0) / tr.length) : null; if (!tr.length) un.push("ATR");
    out.liveCandle = shape(live); out.lastClosedCandle = closed.length ? shape(closed[closed.length - 1]) : null;
    out.ema = { ema10: round(long ? live.e10 : -live.e10), ema20: round(long ? live.e20 : -live.e20), separationVsTypical: round(Math.abs(live.e10 - live.e20) / typ, 4) };
    if (n >= 5) { out.ema.slope10PerCandleVsTypical = round((live.e10 - X[n - 5].e10) / 5 / typ, 4); out.ema.slope20PerCandleVsTypical = round((live.e20 - X[n - 5].e20) / 5 / typ, 4); }
    // pullback: since the latest swing high (long view) on the entry timeframe
    const sws = T.swings.map((s) => ({ ...s, lv: long ? s.price : -s.price, lt: long ? s.type : s.type === "H" ? "L" : "H" }));
    const hs = sws.filter((s) => s.lt === "H"), ls = sws.filter((s) => s.lt === "L");
    const legHi = hs[hs.length - 1];
    if (legHi) {
      const k = X.findIndex((b) => b.t === legHi.t);
      let pb = Infinity; for (let i = Math.max(0, k + 1); i <= n; i++) pb = Math.min(pb, X[i].l);
      if (!Number.isFinite(pb)) pb = live.l;
      const legLo = [...ls].reverse().find((s) => s.t < legHi.t);
      const leg = legLo ? legHi.lv - legLo.lv : null;
      out.pullback = { legExtreme: round(legHi.price), pullbackExtreme: round(long ? pb : -pb), candlesSinceLegExtreme: k >= 0 ? n - k : null,
        depthVsTypical: round((legHi.lv - pb) / typ, 4), depthShareOfLeg: leg > 0 ? round((legHi.lv - pb) / leg, 4) : null, legStart: legLo ? round(legLo.price) : null };
      if (!legLo) un.push("preceding leg start");
    } else un.push("pullback (no swing found)");
    return { values: out, unavailable: un };
  }

  // Indicative order from the owner's method (Rulebook §12 / GP_Entry_Calibration). The live candle was NOT closed at
  // scan time, so this is "if the candle closed as it was" — recorded as indicative, never as the scanner's decision.
  function indicativeOrder(a, snap, tick) {
    const m = snap.measures, live = a.live;
    if (!live || !m.pullback || !Number.isFinite(tick) || !(tick > 0)) return { available: false, why: "needs the live candle, the pullback extreme and the tick size" };
    const long = a.direction !== "Short", s = long ? 1 : -1, mk = FEES.maker / 100, tk = FEES.taker / 100;
    const stop = m.pullback.pullbackExtreme - s * tick, trig = (long ? live.h : live.l) + s * tick, lim = trig * (1 + s * FEES.slip / 100);
    if (long ? !(stop < trig) : !(stop > trig)) return { available: false, why: "stop not beyond the entry" };
    // TP1 = whole-trade breakeven: 50% at TP1 (maker) + 50% stopped (taker) = 0 (owner's calculator)
    const L = long ? stop * (1 - tk) - lim * (1 + mk) : lim * (1 - mk) - stop * (1 + tk); // P&L per unit if stopped (negative)
    const tp1 = long ? (lim * (1 + mk) - L) / (1 - mk) : (lim * (1 - mk) + L) / (1 + mk);
    return { available: true, basis: "indicative: the live candle as it stood at scan time (not closed)", trigger: round(trig), limit: round(lim), stop: round(stop), tp1BreakevenAt1R: round(tp1), riskPerUnitPct: round(-L / lim * 100, 4), fees: FEES };
  }

  function buildRecord(a, ctx) {
    const snap = snapshot(a, ctx.raw, ctx.refetched);
    const id = (root.crypto && root.crypto.randomUUID) ? root.crypto.randomUUID() : `fb-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const { checks, ...res } = a;
    return {
      id, key: alertKey(a), schema: 1,
      general: { symbol: a.symbol, exchange: "Bybit (USDT perpetual)", direction: a.direction, entryTf: a.entry, backupTf: a.backup, higherTf: a.context,
        scanAt: ctx.scanAt ?? null, dataNow: snap.dataNow, signalCandleT: a.live?.t ?? null, signalCandleClosed: false, assessedAt: Date.now(),
        scannerVersion: ctx.version || "unknown", settings: ctx.settings || null, checkedByHand: !!ctx.checkedByHand },
      scanner: { original: { ...res, checks: (checks || []).map(({ tf, name, pass, detail }) => ({ tf, name, pass, detail })) },
        classification: a.grade, status: a.stage, alert: !!a.alert, qualityScore: ctx.qualityScore ?? null,
        bonusesAwarded: Object.entries(a.bonuses || {}).filter(([, v]) => v.met).map(([k]) => k),
        thresholdsNote: "Measured values are in each check's detail text; thresholds are in general.settings (engine CFG / LIQ).",
        order: indicativeOrder(a, snap, a.tick ?? ctx.tick) },
      technical: snap,
      manual: { type: ctx.manual.type, codes: [...(ctx.manual.codes || [])].sort(), notes: ctx.manual.notes || "", images: ctx.manual.images || [] },
    };
  }

  // ---------- CSV / JSON ----------
  const CSV_COLS = ["id", "assessedAt", "symbol", "direction", "entryTf", "backupTf", "higherTf", "scannerVersion", "scannerGrade", "scannerStage", "qualityScore", "assessment", "codes", "codeNames", "notes", "screenshots", "signalCandleT", "dataNow", "refetched"];
  function csvRow(r) {
    const g = r.general, cell = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const iso = (t) => (t ? new Date(t).toISOString() : "");
    return [r.id, iso(g.assessedAt), g.symbol, g.direction, g.entryTf, g.backupTf, g.higherTf, g.scannerVersion, r.scanner.classification, r.scanner.status, r.scanner.qualityScore,
      TYPES[r.manual.type]?.label || r.manual.type, r.manual.codes.join(" "), r.manual.codes.map((c) => CODE_NAME[c] || c).join("; "), r.manual.notes, (r.manual.images || []).length, iso(g.signalCandleT), iso(r.technical.dataNow), r.technical.refetched].map(cell).join(",");
  }
  const toCSV = (list) => [CSV_COLS.join(","), ...list.map(csvRow)].join("\n");
  const toJSON = (list, kind) => JSON.stringify({ app: "Taurian Trader", kind: kind || "feedback", schema: 1, exportedAt: new Date().toISOString(), count: list.length,
    codes: CODES, readme: "Each assessment holds the scanner's original decision, the candles exactly as they were at the alert (rawRows = Bybit rows; timeframes = derived bars with EMA10/EMA20/MACD), measurements and the owner's manual assessment (manual.images = his screenshots as JPEG data URLs). No candles after the alert.", assessments: list });

  function shrink(file, maxW = 1920, q = 0.85) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const k = Math.min(1, maxW / img.naturalWidth), c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        const g = c.getContext("2d"); g.fillStyle = "#000"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        res({ name: file.name || "pasted screenshot", addedAt: Date.now(), width: c.width, height: c.height, dataUrl: c.toDataURL("image/jpeg", q) });
      };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("not an image")); };
      img.src = url;
    });
  }

  // ---------- IndexedDB (browser) ----------
  const DB = "taurian-feedback", STORE = "assessments";
  let dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => { const s = req.result.createObjectStore(STORE, { keyPath: "id" }); s.createIndex("key", "key", { unique: false }); };
      req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error);
    });
    return dbp;
  }
  const tx = async (mode, fn) => { const d = await db(); return new Promise((res, rej) => { const t = d.transaction(STORE, mode), s = t.objectStore(STORE); let out; const r = fn(s); if (r) r.onsuccess = () => (out = r.result); t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); }); };
  const put = (rec) => tx("readwrite", (s) => s.put(rec));
  const get = (id) => tx("readonly", (s) => s.get(id));
  const all = () => tx("readonly", (s) => s.getAll());
  const remove = (id) => tx("readwrite", (s) => s.delete(id));
  const byKey = (key) => tx("readonly", (s) => s.index("key").getAll(key)).then((l) => (l || []).sort((x, y) => y.general.assessedAt - x.general.assessedAt)[0] || null);
  async function importJSON(text) {
    const j = JSON.parse(text), list = Array.isArray(j) ? j : j.assessments;
    if (!Array.isArray(list)) throw new Error("Not a Taurian Trader feedback file");
    let n = 0; for (const r of list) if (r && r.id && r.general && r.manual) { await put(r); n++; }
    return n;
  }
  async function storageInfo() {
    try {
      if (navigator.storage?.persist) await navigator.storage.persist();
      const e = await navigator.storage.estimate();
      return { usage: e.usage || 0, quota: e.quota || 0, share: e.quota ? (e.usage || 0) / e.quota : 0 };
    } catch { return null; }
  }
  function download(name, text, type) {
    const blob = new Blob([text], { type }), a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // Candles as the scanner saw them: this scan's own download, or a re-download that ends at the scan time.
  async function captureRecord(a, ctx, manual, say) {
    let raw = ctx.getRaw && ctx.getRaw(), refetched = false;
    if (!raw || (a.dataNow && raw.now !== a.dataNow)) {
      if (say) say("Downloading the candles as they were at the scan…");
      const end = a.dataNow || ctx.scanAt || (a.live && a.live.t);
      raw = await ctx.refetch(end); raw.now = Math.min(raw.now || end, end); refetched = true;
    }
    return buildRecord(a, { ...ctx, raw, refetched, manual });
  }
  // Tells the list and the open panel that an assessment changed, so neither works from an old copy. rec = null: removed.
  function announce(key, rec, from) { document.dispatchEvent(new CustomEvent("taurian-feedback", { detail: { key, rec, from } })); }

  // One-tap feedback (v0.14.0; owner, 1 Jan 2027: "the one tap is perfect"). vote: "valid" (👍) or "incorrect" (👎).
  // Saves the same record as a full assessment, with the candles; no codes or notes needed. Tapping the same thumb again
  // takes it back, but only if it was a bare tap: anything with a note, code or screenshot is kept.
  const bareTap = (r) => !!r.manual.quick && !r.manual.codes.length && !r.manual.notes && !(r.manual.images || []).length;
  const busy = new Map(); // one save at a time per alert, so a double tap can't create two records
  function oneAtATime(key, job) { const p = (busy.get(key) || Promise.resolve()).catch(() => {}).then(job); busy.set(key, p); const done = () => { if (busy.get(key) === p) busy.delete(key); }; p.then(done, done); return p; }
  function quickVote(a, ctx, vote) {
    const key = alertKey(a);
    return oneAtATime(key, async () => {
      let rec = await byKey(key);
      if (rec && rec.manual.type === vote) { if (!bareTap(rec)) return rec; await remove(rec.id); announce(key, null); return null; }
      if (rec) {
        rec.manual = { ...rec.manual, type: vote, codes: vote === "valid" ? [] : rec.manual.codes }; rec.general.editedAt = Date.now();
        (rec.history ||= []).push({ at: Date.now(), manual: { ...rec.manual, images: (rec.manual.images || []).length } });
      } else {
        rec = await captureRecord(a, ctx, { type: vote }); rec.manual.quick = true;
      }
      await put(rec); announce(key, rec); return rec;
    });
  }
  // Adds screenshots to an alert that already has a thumb.
  function quickShots(a, files) {
    const key = alertKey(a);
    return oneAtATime(key, async () => {
      const rec = await byKey(key); if (!rec) throw new Error("tap 👍 or 👎 first");
      for (const f of files) rec.manual.images = [...(rec.manual.images || []), await shrink(f)];
      rec.general.editedAt = Date.now(); await put(rec); announce(key, rec); return rec;
    });
  }

  // ---------- Manual Assessment panel (scanner page, Cradle alerts only) ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  // ctx: { getRaw(), refetch(end) → raw, scanAt, version, settings, tick, qualityScore, checkedByHand }
  async function mountPanel(el, a, ctx) {
    if (!el) return;
    const key = alertKey(a);
    let existing = null; try { existing = await byKey(key); } catch { /* storage blocked */ }
    if (el.dataset.key && el.dataset.key !== key) return; // user moved on while loading
    el.dataset.key = key;
    const st = { type: existing?.manual.type || null, codes: new Set(existing?.manual.codes || []), notes: existing?.manual.notes || "", filter: "", images: [...(existing?.manual.images || [])] };
    const draw = () => {
      const needCodes = st.type === "borderline" || st.type === "incorrect";
      const f = st.filter.trim().toLowerCase();
      const cats = CODES.map((c) => {
        const items = c.items.filter(([k, n]) => !f || k.toLowerCase().includes(f) || n.toLowerCase().includes(f));
        if (!items.length) return "";
        const on = c.items.filter(([k]) => st.codes.has(k)).length;
        return `<details class="fb-cat" ${f || on ? "open" : ""}><summary>${esc(c.cat)}${on ? ` <span class="fb-count">${on}</span>` : ""}</summary>
          ${items.map(([k, n]) => `<label class="fb-code"><input type="checkbox" data-code="${k}" ${st.codes.has(k) ? "checked" : ""}> <b>${k}</b> ${esc(n)}</label>`).join("")}</details>`;
      }).join("");
      el.innerHTML = `<h3 class="group-title">Manual Assessment</h3>
        ${existing ? `<div class="small muted">Your assessment from ${new Date(existing.general.assessedAt).toLocaleString()}${existing.general.editedAt ? ` (edited ${new Date(existing.general.editedAt).toLocaleString()})` : ""} — change it and save to update.</div>` : `<div class="small muted">Do you agree with this alert? Check it in TradingView first if you like.</div>`}
        <div class="fb-types">${Object.entries(TYPES).map(([k, t]) => `<button class="chip ${t.cls}" data-type="${k}" aria-pressed="${st.type === k}" title="${esc(t.hint)}">${t.icon} ${t.label}</button>`).join("")}</div>
        ${needCodes ? `<div class="fb-codes"><input type="search" class="fb-search" placeholder="Search codes, e.g. F17 or pullback" value="${esc(st.filter)}">
          ${st.codes.size ? `<div class="small">Selected: ${[...st.codes].sort().map((c) => `<span class="fb-tag" title="${esc(CODE_NAME[c])}">${c}</span>`).join(" ")}</div>` : `<div class="small muted">Pick one or more reasons.</div>`}
          ${cats || `<div class="small muted">No code matches "${esc(st.filter)}".</div>`}</div>` : ""}
        <textarea class="fb-notes" rows="2" placeholder="Notes (optional): why you agree or disagree. Paste a screenshot here with Ctrl+V">${esc(st.notes)}</textarea>
        <div class="fb-shots">${st.images.map((im, k) => `<span class="fb-shot"><img src="${im.dataUrl}" alt="Screenshot ${k + 1}" data-big="${k}"><button class="fb-shot-x" data-rm="${k}" title="Remove this screenshot">×</button></span>`).join("")}
          <label class="chip fb-add" title="Attach chart screenshots (or paste with Ctrl+V)">📎 Add screenshot<input type="file" accept="image/*" multiple hidden></label></div>
        <div class="toolbar"><button class="primary fb-save" ${st.type ? "" : "disabled"}>${existing ? "Update assessment" : "Save Assessment"}</button><span class="small fb-msg" role="status"></span></div>`;
      el.querySelectorAll("[data-type]").forEach((b) => b.addEventListener("click", () => { st.notes = el.querySelector(".fb-notes").value; st.type = b.dataset.type; if (st.type === "valid") st.codes.clear(); draw(); }));
      el.querySelectorAll("[data-code]").forEach((c) => c.addEventListener("change", () => { st.notes = el.querySelector(".fb-notes").value; c.checked ? st.codes.add(c.dataset.code) : st.codes.delete(c.dataset.code); const pos = el.querySelector(".fb-codes")?.scrollTop; draw(); const fc = el.querySelector(".fb-codes"); if (fc && pos) fc.scrollTop = pos; }));
      const s = el.querySelector(".fb-search");
      if (s) s.addEventListener("input", () => { st.notes = el.querySelector(".fb-notes").value; st.filter = s.value; draw(); const s2 = el.querySelector(".fb-search"); s2.focus(); s2.setSelectionRange(s2.value.length, s2.value.length); });
      el.querySelector(".fb-notes").addEventListener("input", (e) => { st.notes = e.target.value; });
      el.querySelector(".fb-add input").addEventListener("change", async (e) => { await addImages([...e.target.files]); e.target.value = ""; });
      el.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => { st.notes = el.querySelector(".fb-notes").value; st.images.splice(+b.dataset.rm, 1); draw(); }));
      el.querySelectorAll("[data-big]").forEach((im) => im.addEventListener("click", () => im.parentElement.classList.toggle("big")));
      el.querySelector(".fb-save").addEventListener("click", save);
    };
    // Screenshots (owner, 16 Dec): pasted or attached; shrunk to ≤1920 px wide JPEG so the store and exports stay small.
    async function addImages(files) {
      const imgs = files.filter((f) => f && /^image\//.test(f.type));
      if (!imgs.length) return;
      st.notes = el.querySelector(".fb-notes")?.value ?? st.notes;
      for (const f of imgs) { try { st.images.push(await shrink(f)); } catch { msg(`Couldn't read ${f.name || "that image"}`, true); } }
      draw(); msg(`${st.images.length} screenshot${st.images.length === 1 ? "" : "s"} attached — press Save to keep ${st.images.length === 1 ? "it" : "them"}`);
    }
    // A thumb tapped in the list while this panel is open: take over the saved record, keep what is typed here.
    const onChange = (e) => {
      if (!el.isConnected || el.dataset.key !== key) { document.removeEventListener("taurian-feedback", onChange); return; }
      if (e.detail.key !== key || e.detail.from === el) return;
      const before = existing, rec = e.detail.rec; existing = rec;
      st.type = rec ? rec.manual.type : null; if (st.type === "valid") st.codes.clear();
      st.notes = el.querySelector(".fb-notes")?.value ?? st.notes;
      const old = new Set((before?.manual.images || []).map((i) => i.dataUrl)), have = new Set(st.images.map((i) => i.dataUrl));
      for (const im of rec?.manual.images || []) if (!old.has(im.dataUrl) && !have.has(im.dataUrl)) st.images.push(im);
      draw();
    };
    document.addEventListener("taurian-feedback", onChange);
    el.addEventListener("paste", (e) => {
      const files = [...(e.clipboardData?.items || [])].filter((i) => i.kind === "file").map((i) => i.getAsFile());
      if (files.some((f) => f && /^image\//.test(f.type))) { e.preventDefault(); addImages(files); }
    });
    const msg = (t, err) => { const m = el.querySelector(".fb-msg"); if (m) { m.textContent = t; m.className = `small fb-msg ${err ? "err" : "pass"}`; } };
    async function save() {
      if (!st.type) return;
      if ((st.type === "borderline" || st.type === "incorrect") && !st.codes.size && !st.notes.trim() && !st.images.length) { msg("Pick a reason code, write a note or add a screenshot.", true); return; }
      const btn = el.querySelector(".fb-save"); btn.disabled = true; msg("Saving…");
      try {
        const manual = { type: st.type, codes: [...st.codes].sort(), notes: st.notes.trim(), images: st.images };
        if (existing) {
          existing.manual = manual; existing.general.editedAt = Date.now();
          (existing.history ||= []).push({ at: Date.now(), manual: { ...manual, images: manual.images.length } });
          await put(existing);
        } else {
          existing = await captureRecord(a, ctx, manual, msg);
          await put(existing);
        }
        announce(key, existing, el);
        const info = await storageInfo();
        msg(`Saved ✓ ${new Date().toLocaleTimeString()}${info && info.share > 0.8 ? ` — warning: browser storage ${Math.round(info.share * 100)}% full, export a backup` : ""}`);
        btn.textContent = "Update assessment"; btn.disabled = false;
      } catch (e) { msg(`Couldn't save: ${e.message}`, true); btn.disabled = false; }
    }
    draw();
  }

  const API = { TYPES, CODES, CODE_NAME, CODE_CAT, alertKey, snapshot, measures, indicativeOrder, buildRecord, toCSV, toJSON, CSV_COLS,
    put, get, all, remove, byKey, importJSON, storageInfo, download, mountPanel, quickVote, quickShots, bareTap };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.TaurianFeedback = API;
})(typeof self !== "undefined" ? self : this);
