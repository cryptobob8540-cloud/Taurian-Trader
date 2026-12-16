/* Taurian Trader — levels chart for the Trend Following strategy (v0.7.3, owner 14 Dec 2026).
 * TradingView's free embed can't draw custom lines, so this canvas chart shows the strategy's own levels,
 * styled like the TF Breakout Pine script: green = entry, blue = take profit, red = 20% reference stop,
 * orange = 20-day closing-low exit (the trailing exit), grey = 50-day SMA, arrows for past entries and exits.
 * Wheel = zoom, drag = pan, double-click = reset. No dependencies.
 */
(function (root) {
  "use strict";
  const COL = {
    bg: "#141428", grid: "rgba(139,92,246,0.08)", text: "#9d99c2", textHi: "#ecebfa",
    up: "#34e8ac", down: "#ff4785", sma: "rgba(200,200,220,0.55)", exit: "#f59e0b",
    entry: "#22c55e", tp: "#3b82f6", stop: "#ef4444", markUp: "#3b82f6", markDn: "#d946ef", cross: "rgba(236,235,250,0.35)",
  };
  const AXIS_W = 78, AXIS_H = 22, TOP = 30, DEFAULT_BARS = 200;

  function fmt(x) { if (!Number.isFinite(x)) return "–"; const a = Math.abs(x); return a >= 1000 ? x.toFixed(1) : a >= 100 ? x.toFixed(2) : a >= 1 ? x.toFixed(4) : x.toPrecision(4); }
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function create(host) {
    host.innerHTML = "";
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "width:100%;height:100%;display:block;cursor:crosshair;touch-action:none";
    host.appendChild(canvas);
    const st = { data: null, title: "", count: DEFAULT_BARS, end: 0, hover: -1, drag: null };
    const ctx = canvas.getContext("2d");

    function setData(data, title) { st.data = data; st.title = title; st.count = Math.min(DEFAULT_BARS, data.bars.length); st.end = data.bars.length; draw(); }

    function draw() {
      const dpr = root.devicePixelRatio || 1, W = host.clientWidth, H = host.clientHeight;
      if (!W || !H) return;
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = COL.bg; ctx.fillRect(0, 0, W, H);
      const d = st.data; if (!d || !d.bars.length) return;
      const n = d.bars.length;
      st.count = Math.max(20, Math.min(st.count, n));
      st.end = Math.max(st.count, Math.min(st.end, n));
      const from = st.end - st.count, to = st.end; // [from, to)
      const plotW = W - AXIS_W, plotH = H - AXIS_H - TOP, slot = plotW / (st.count + 3); // a little room on the right
      const X = (i) => (i - from + 0.5) * slot;

      // y range: candles + exit level + SMA + open-trade entry/stop; TP only if it doesn't squash the candles
      let lo = Infinity, hi = -Infinity;
      for (let i = from; i < to; i++) { const b = d.bars[i]; lo = Math.min(lo, b.l); hi = Math.max(hi, b.h); for (const v of [d.exitLvl[i], d.sma[i]]) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
      const tradesIn = d.trades.filter((t) => t.exitIdx >= from && t.entryIdx < to);
      const active = [...tradesIn.map((t) => ({ ...t, open: false }))];
      if (d.pos) active.push({ entryIdx: d.pos.entryIdx, exitIdx: n - 1, entry: d.pos.entry, tp: d.pos.tp, open: true });
      const spanHi = hi;
      for (const t of active) { if (t.entryIdx >= to || t.exitIdx < from) continue; lo = Math.min(lo, t.entry * (1 - d.refStopPct / 100)); hi = Math.max(hi, t.entry); if (Number.isFinite(t.tp) && t.tp <= spanHi * 1.35) hi = Math.max(hi, t.tp); }
      const pad = (hi - lo) * 0.06 || hi * 0.05; lo -= pad; hi += pad;
      const Y = (p) => TOP + (hi - p) / (hi - lo) * plotH;

      // grid + price axis
      ctx.font = "11px system-ui, sans-serif"; ctx.textBaseline = "middle";
      const step = niceStep((hi - lo) / 6);
      ctx.strokeStyle = COL.grid; ctx.fillStyle = COL.text; ctx.lineWidth = 1;
      for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) { const y = Math.round(Y(p)) + 0.5; line(0, y, plotW, y); ctx.fillText(fmt(p), plotW + 6, y); }
      // date axis: first bar of each month (every other month when crowded)
      ctx.textBaseline = "alphabetic"; let lastM = -1, every = st.count > 260 ? 3 : st.count > 130 ? 2 : 1;
      for (let i = from; i < to; i++) { const dt = new Date(d.bars[i].t), m = dt.getUTCMonth(); if (m !== lastM) { lastM = m; if (m % every) continue; const x = Math.round(X(i)) + 0.5; ctx.strokeStyle = COL.grid; line(x, TOP, x, TOP + plotH); ctx.fillStyle = COL.text; ctx.fillText(m === 0 ? String(dt.getUTCFullYear()) : MON[m], x + 3, H - 7); } }

      ctx.save(); ctx.beginPath(); ctx.rect(0, TOP - 4, plotW, plotH + 8); ctx.clip();
      // SMA and orange exit level
      path(from, to, (i) => d.sma[i], COL.sma, 1.2, false);
      path(from, to, (i) => d.exitLvl[i], COL.exit, 1.4, true);
      // trade levels: entry (green), TP (blue), 20% reference stop (red, dashed) from entry to exit
      for (const t of active) {
        const a = Math.max(t.entryIdx, from), b = Math.min(t.exitIdx, to - 1) + (t.open ? 2 : 0); if (a > b) continue;
        hline(t.entry, a, b, COL.entry, []);
        if (Number.isFinite(t.tp)) hline(t.tp, a, b, COL.tp, []);
        hline(t.entry * (1 - d.refStopPct / 100), a, b, COL.stop, [4, 4]);
      }
      // candles (forming candle dimmed)
      const bw = Math.max(1, Math.min(14, slot * 0.7));
      for (let i = from; i < to; i++) {
        const b = d.bars[i], x = X(i), col = b.c >= b.o ? COL.up : COL.down;
        ctx.globalAlpha = b.closed ? 1 : 0.55; ctx.strokeStyle = col; ctx.fillStyle = col;
        line(Math.round(x) + 0.5, Y(b.h), Math.round(x) + 0.5, Y(b.l));
        const y1 = Y(Math.max(b.o, b.c)), y2 = Y(Math.min(b.o, b.c)); ctx.fillRect(x - bw / 2, y1, bw, Math.max(1, y2 - y1));
      }
      ctx.globalAlpha = 1;
      // entry / exit markers with labels
      ctx.font = "10px system-ui, sans-serif"; ctx.textAlign = "center";
      for (const t of active) {
        if (t.entryIdx >= from && t.entryIdx < to) { const b = d.bars[t.entryIdx], x = X(t.entryIdx), y = Y(b.l) + 6; arrow(x, y, true, COL.markUp); ctx.fillStyle = COL.textHi; ctx.fillText("Long " + fmt(t.entry), x, y + 22); }
        if (!t.open && t.exitIdx >= from && t.exitIdx < to) { const b = d.bars[t.exitIdx], x = X(t.exitIdx), y = Y(b.h) - 6; arrow(x, y, false, COL.markDn); ctx.fillStyle = t.ret >= 0 ? COL.up : COL.down; ctx.fillText(`${t.why.startsWith("Take") ? "TP" : "Exit"} ${t.ret >= 0 ? "+" : ""}${(t.ret * 100).toFixed(1)}%`, x, y - 16); }
      }
      // v0.9.5: a signal from the last closed candle fills at the next open. If today's candle has started, mark it
      // on today's candle at its open (same bar TradingView labels); otherwise one slot to the right.
      const liveNow = !d.bars[n - 1].closed, fi = liveNow ? n - 1 : n, fx = liveNow ? X(n - 1) : X(n - 1) + slot;
      if ((d.pendEntry || d.pendExit) && fi - (liveNow ? 0 : 1) >= from && fi - (liveNow ? 0 : 1) < to) {
        const ref = d.bars[n - 1], ent = d.pendEntry;
        const y = ent ? Y(ref.l) + 6 : Y(ref.h) - 6, txt = liveNow ? `${ent ? "Buy" : "Sell"} @ today's open ${fmt(ref.o)}` : `${ent ? "Buy" : "Sell"} next open`;
        arrow(fx, y, ent, ent ? COL.entry : COL.markDn); ctx.fillStyle = ent ? COL.entry : COL.markDn; ctx.textAlign = "right"; { const ty = ent ? y + 22 : y - 16, tw = ctx.measureText(txt).width; ctx.fillStyle = "rgba(20,20,40,0.88)"; ctx.fillRect(fx + 8 - tw - 4, ty - 11, tw + 6, 15); ctx.fillStyle = ent ? COL.entry : COL.markDn; ctx.fillText(txt, fx + 6, ty); } ctx.textAlign = "center";
        if (liveNow) { ctx.strokeStyle = ent ? COL.entry : COL.markDn; ctx.setLineDash([2, 3]); line(fx - slot, Y(ref.o), plotW, Y(ref.o)); ctx.setLineDash([]); }
      }
      ctx.textAlign = "left";
      ctx.restore();

      // right-axis tags: last price, and the open trade's levels
      const last = d.bars[n - 1];
      const tags = [[last.c, last.c >= last.o ? COL.up : COL.down, fmt(last.c)], [d.exitLvl[n - 1], COL.exit, "Exit " + fmt(d.exitLvl[n - 1])]];
      if (d.pos) { tags.push([d.pos.entry, COL.entry, "Entry " + fmt(d.pos.entry)]); if (Number.isFinite(d.pos.tp)) tags.push([d.pos.tp, COL.tp, "TP " + fmt(d.pos.tp)]); tags.push([d.pos.entry * (1 - d.refStopPct / 100), COL.stop, "20% " + fmt(d.pos.entry * (1 - d.refStopPct / 100))]); }
      ctx.font = "bold 10px system-ui, sans-serif"; ctx.textBaseline = "middle";
      for (const [p, c, txt] of tags) {
        if (!Number.isFinite(p)) continue;
        let y = Y(p), off = "";
        if (y < TOP) { y = TOP; off = " ↑"; } else if (y > TOP + plotH) { y = TOP + plotH; off = " ↓"; }
        ctx.fillStyle = c; ctx.fillRect(plotW + 1, y - 8, AXIS_W - 1, 16); ctx.fillStyle = "#0b0b19"; ctx.fillText(txt + off, plotW + 4, y);
      }

      // legend + hover readout
      ctx.textBaseline = "alphabetic"; ctx.font = "12px system-ui, sans-serif"; ctx.fillStyle = COL.textHi;
      const hb = st.hover >= from && st.hover < to ? d.bars[st.hover] : last, hi2 = st.hover >= from && st.hover < to ? st.hover : n - 1;
      const dt = new Date(hb.t).toISOString().slice(0, 10);
      ctx.fillText(`${st.title} · 1D · ${dt}  O ${fmt(hb.o)}  H ${fmt(hb.h)}  L ${fmt(hb.l)}  C ${fmt(hb.c)}${hb.closed ? "" : " (forming)"}`, 8, 16);
      ctx.font = "11px system-ui, sans-serif"; let lx = 8;
      for (const [c, t] of [[COL.entry, "Entry"], [COL.tp, Number.isFinite(d.tpPct) && d.tpPct ? "TP +" + d.tpPct + "%" : "TP off"], [COL.exit, "20-day low exit " + fmt(d.exitLvl[hi2])], [COL.stop, "20% ref stop"], [COL.sma, "50 SMA " + fmt(d.sma[hi2])]]) {
        ctx.fillStyle = c; ctx.fillRect(lx, TOP - 6, 10, 3); ctx.fillStyle = COL.text; ctx.fillText(t, lx + 13, TOP - 2); lx += ctx.measureText(t).width + 26;
      }
      if (st.hover >= from && st.hover < to) { ctx.strokeStyle = COL.cross; ctx.setLineDash([3, 3]); const x = Math.round(X(st.hover)) + 0.5; line(x, TOP, x, TOP + plotH); ctx.setLineDash([]); }

      function line(x1, y1, x2, y2) { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); }
      function path(a, b, f, col, w, stepped) {
        ctx.strokeStyle = col; ctx.lineWidth = w; ctx.beginPath(); let on = false, py = 0;
        for (let i = a; i < b; i++) { const v = f(i); if (!Number.isFinite(v)) { on = false; continue; } const x = X(i), y = Y(v);
          if (!on) { ctx.moveTo(x - slot / 2, y); on = true; } else if (stepped) { ctx.lineTo(x - slot / 2, py); ctx.lineTo(x - slot / 2, y); } else ctx.lineTo(x, y);
          if (stepped) ctx.lineTo(x + slot / 2, y); py = y; }
        ctx.stroke(); ctx.lineWidth = 1;
      }
      function hline(p, a, b, col, dash) { ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.setLineDash(dash); line(X(a) - slot / 2, Y(p), X(b) + slot / 2, Y(p)); ctx.setLineDash([]); ctx.lineWidth = 1; }
      function arrow(x, y, up, col) { ctx.fillStyle = col; ctx.beginPath(); if (up) { ctx.moveTo(x, y); ctx.lineTo(x - 5, y + 8); ctx.lineTo(x + 5, y + 8); } else { ctx.moveTo(x, y); ctx.lineTo(x - 5, y - 8); ctx.lineTo(x + 5, y - 8); } ctx.closePath(); ctx.fill(); }
    }

    function niceStep(raw) { const p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p; return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p; }
    function idxAt(clientX) { const r = canvas.getBoundingClientRect(), slot = (r.width - AXIS_W) / (st.count + 3); return st.end - st.count + Math.floor((clientX - r.left) / slot); }

    canvas.addEventListener("wheel", (e) => { if (!st.data) return; e.preventDefault(); const k = e.deltaY > 0 ? 1.15 : 1 / 1.15; st.count = Math.round(st.count * k); draw(); }, { passive: false });
    canvas.addEventListener("pointerdown", (e) => { st.drag = { x: e.clientX, end: st.end }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener("pointermove", (e) => {
      if (!st.data) return;
      if (st.drag) { const slot = (canvas.clientWidth - AXIS_W) / (st.count + 3); st.end = Math.round(st.drag.end - (e.clientX - st.drag.x) / slot); }
      st.hover = idxAt(e.clientX); draw();
    });
    canvas.addEventListener("pointerup", () => { st.drag = null; });
    canvas.addEventListener("pointerleave", () => { st.hover = -1; if (!st.drag) draw(); });
    canvas.addEventListener("dblclick", () => { if (!st.data) return; st.count = Math.min(DEFAULT_BARS, st.data.bars.length); st.end = st.data.bars.length; draw(); });
    const ro = root.ResizeObserver ? new root.ResizeObserver(() => draw()) : null; if (ro) ro.observe(host);
    return { setData, draw, destroy() { if (ro) ro.disconnect(); host.innerHTML = ""; } };
  }

  root.TrendChart = { create };
})(typeof window !== "undefined" ? window : globalThis);
