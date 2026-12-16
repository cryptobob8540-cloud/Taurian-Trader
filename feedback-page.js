/* Taurian Trader — Feedback dashboard (v0.8). Reads the Manual Assessments saved by feedback.js (IndexedDB). */
(function () {
  "use strict";
  const F = window.TaurianFeedback;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const fmtT = (t) => (t ? new Date(t).toLocaleString("en-AU", { day: "2-digit", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : "—");
  const fmtP = (x) => (x == null || !Number.isFinite(+x) ? "—" : Number((+x).toPrecision(6)).toString());
  const TV_IV = { "15m": "15", "30m": "30", "1H": "60", "2H": "120", "3H": "180", "4H": "240", "6H": "360", "8H": "480", "12H": "720", "16H": "960", "Daily": "D", "2D": "2D" };
  const st = { list: [], sel: null, armed: null };

  async function load() {
    try { st.list = (await F.all()).sort((a, b) => b.general.assessedAt - a.general.assessedAt); }
    catch (e) { $("dash").innerHTML = `<div class="panel neg">Couldn't open the feedback store: ${esc(e.message)}</div>`; return; }
    fillFilters(); render(); storage();
  }
  async function storage() {
    const i = await F.storageInfo();
    if (!i || !i.quota) { $("storage").textContent = ""; return; }
    const mb = (x) => (x / 1048576).toFixed(1);
    $("storage").innerHTML = `${st.list.length} saved · ${mb(i.usage)} MB used${i.share > 0.8 ? ` <b class="neg">— storage ${Math.round(i.share * 100)}% full: export a full backup</b>` : ""}`;
  }
  function fillFilters() {
    const uniq = (f) => [...new Set(st.list.map(f).filter(Boolean))];
    const keep = (id) => $(id).value;
    const opt = (id, first, vals, label = (v) => v) => { const v0 = keep(id); $(id).innerHTML = `<option value="">${first}</option>` + vals.map((v) => `<option value="${esc(v)}">${esc(label(v))}</option>`).join(""); $(id).value = vals.includes(v0) ? v0 : ""; };
    opt("fTf", "All timeframes", uniq((r) => r.general.entryTf));
    opt("fType", "All assessments", Object.keys(F.TYPES), (k) => `${F.TYPES[k].icon} ${F.TYPES[k].label}`);
    opt("fCode", "Any code", [...new Set(st.list.flatMap((r) => r.manual.codes))].sort(), (c) => `${c} ${F.CODE_NAME[c] || ""}`);
    opt("fVer", "All versions", uniq((r) => r.general.scannerVersion));
  }
  function filtered() {
    const sym = $("fSym").value.trim().toUpperCase(), tf = $("fTf").value, type = $("fType").value, code = $("fCode").value, ver = $("fVer").value;
    const from = $("fFrom").value ? new Date($("fFrom").value + "T00:00").getTime() : -Infinity, to = $("fTo").value ? new Date($("fTo").value + "T23:59:59").getTime() : Infinity;
    return st.list.filter((r) => (!sym || r.general.symbol.includes(sym)) && (!tf || r.general.entryTf === tf) && (!type || r.manual.type === type) && (!code || r.manual.codes.includes(code))
      && (!ver || r.general.scannerVersion === ver) && r.general.assessedAt >= from && r.general.assessedAt <= to);
  }
  const count = (l, t) => l.filter((r) => r.manual.type === t).length;
  function render() {
    const l = filtered(), n = l.length;
    if (!st.list.length) {
      $("dash").innerHTML = `<div class="panel"><p style="margin-top:0"><b>No assessments yet.</b></p><p class="small muted">On the scanner, select a Cradle alert, check it (in TradingView if you like), then use <b>Manual Assessment</b> at the bottom of the right-hand panel. Every assessment you save shows up here.</p></div>`;
      $("right").hidden = true; $("main").classList.remove("split"); return;
    }
    const v = count(l, "valid"), b = count(l, "borderline"), w = count(l, "incorrect");
    const codeCounts = {}; l.forEach((r) => r.manual.codes.forEach((c) => (codeCounts[c] = (codeCounts[c] || 0) + 1)));
    const top = Object.entries(codeCounts).sort((x, y) => y[1] - x[1]), max = top.length ? top[0][1] : 1;
    const breakdown = (title, f) => {
      const m = new Map(); l.forEach((r) => { const k = f(r) || "—"; const g = m.get(k) || { n: 0, v: 0, b: 0, w: 0 }; g.n++; g[r.manual.type === "valid" ? "v" : r.manual.type === "borderline" ? "b" : "w"]++; m.set(k, g); });
      return `<div><div class="group-title">${title}</div><table><thead><tr><th></th><th class="num">Reviewed</th><th class="num">🟢</th><th class="num">🟡</th><th class="num">🔴</th><th class="num">Agree</th></tr></thead><tbody>
        ${[...m.entries()].sort((x, y) => y[1].n - x[1].n).map(([k, g]) => `<tr><td>${esc(k)}</td><td class="num">${g.n}</td><td class="num">${g.v}</td><td class="num">${g.b}</td><td class="num">${g.w}</td><td class="num">${Math.round(g.v / g.n * 100)}%</td></tr>`).join("")}</tbody></table></div>`;
    };
    $("dash").innerHTML = `
      <div class="panel"><div class="stats">
        <div class="stat"><div class="lbl">Reviewed alerts</div><div class="val cyan">${n}</div></div>
        <div class="stat"><div class="lbl">🟢 Valid</div><div class="val pos">${v}</div></div>
        <div class="stat"><div class="lbl">🟡 Borderline</div><div class="val gold">${b}</div></div>
        <div class="stat"><div class="lbl">🔴 Incorrect pass</div><div class="val neg">${w}</div></div>
        <div class="stat"><div class="lbl">Agreement</div><div class="val">${n ? Math.round(v / n * 100) : 0}%</div></div>
      </div><p class="note">Agreement = Valid ÷ reviewed alerts. These numbers only describe the alerts you chose to review, not the scanner's overall accuracy. Setup quality is judged separately from whether the trade made money.</p></div>
      <div class="panel"><div class="group-title">Most frequent rejection reasons (Borderline + Incorrect pass)</div>
        <div class="bars">${top.length ? top.slice(0, 20).map(([c, k]) => `<div class="row"><span title="${esc(F.CODE_CAT[c] || "")}"><b>${c}</b> ${esc(F.CODE_NAME[c] || "")}</span><div class="bar" style="width:${Math.max(3, k / max * 100)}%"></div><span class="num">${k}</span></div>`).join("") : `<span class="small muted">No reason codes in this selection.</span>`}</div></div>
      <div class="panel cols">${breakdown("By timeframe", (r) => r.general.entryTf)}${breakdown("By direction", (r) => r.general.direction)}${breakdown("By scanner grade", (r) => r.scanner.classification)}${breakdown("By scanner version", (r) => r.general.scannerVersion)}</div>
      <div class="panel"><div class="group-title">Assessments (${n}${n !== st.list.length ? ` of ${st.list.length}` : ""})</div><div class="scroll"><table>
        <thead><tr><th>Assessed</th><th>Coin</th><th>TF</th><th>Dir</th><th>Scanner</th><th>You</th><th>Codes</th><th>Notes</th></tr></thead><tbody>
        ${l.map((r) => `<tr class="pick ${st.sel === r.id ? "sel" : ""}" data-id="${r.id}"><td>${fmtT(r.general.assessedAt)}</td><td>${esc(r.general.symbol.replace("USDT", ""))}</td><td>${esc(r.general.entryTf)}</td>
          <td class="${r.general.direction === "Long" ? "long" : "short"}">${esc(r.general.direction)}</td><td>${esc(r.scanner.classification)}</td>
          <td class="t-${r.manual.type}">${F.TYPES[r.manual.type]?.icon || ""} ${esc(F.TYPES[r.manual.type]?.label || r.manual.type)}</td>
          <td>${r.manual.codes.map((c) => `<span class="fb-tag" title="${esc(F.CODE_NAME[c])}">${c}</span>`).join("")}</td><td class="small muted">${(r.manual.images || []).length ? `📎${r.manual.images.length} ` : ""}${esc(r.manual.notes.slice(0, 60))}${r.manual.notes.length > 60 ? "…" : ""}</td></tr>`).join("") || `<tr><td colspan="8" class="muted">Nothing matches these filters.</td></tr>`}
        </tbody></table></div></div>`;
    $("dash").querySelectorAll("tr[data-id]").forEach((tr) => tr.addEventListener("click", () => { st.sel = tr.dataset.id; st.armed = null; render(); }));
    detail();
  }

  function detail() {
    const r = st.list.find((x) => x.id === st.sel);
    if (!r) { $("right").hidden = true; $("main").classList.remove("split"); return; }
    $("right").hidden = false; $("main").classList.add("split");
    const g = r.general, s = r.scanner, o = s.original, t = r.technical, m = r.manual, ord = s.order;
    const byTf = {}; (o.checks || []).forEach((c) => (byTf[c.tf] ??= []).push(c));
    const tv = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent("BYBIT:" + g.symbol + ".P")}&interval=${TV_IV[g.entryTf] || "240"}`;
    $("right").innerHTML = `<div class="panel">
      <div class="filters" style="justify-content:space-between"><b style="font-size:16px">${esc(g.symbol)} · ${esc(g.entryTf)} · <span class="${g.direction === "Long" ? "long" : "short"}">${esc(g.direction)}</span></b>
        <span><a href="${tv}" target="_blank" rel="noopener" class="small">Open in TradingView</a> <button id="del" class="${st.armed === r.id ? "danger" : ""} chip">${st.armed === r.id ? "Click again to delete" : "Delete"}</button></span></div>
      <div class="small muted">Signal candle ${fmtT(g.signalCandleT)} (not closed at scan) · data as of ${fmtT(t.dataNow)} · assessed ${fmtT(g.assessedAt)}${g.editedAt ? ` · edited ${fmtT(g.editedAt)}` : ""} · scanner ${esc(g.scannerVersion)}${g.checkedByHand ? " · from Check any chart" : ""}</div>
      ${chart(r)}
      <div class="small muted">Saved chart: ${esc(g.entryTf)} candles exactly as at the scan — no later candles. Gold = signal candle · purple band = cradle zone · lines = indicative order.</div>
      <h3 class="group-title" style="margin-top:12px">Your assessment</h3>
      <p class="t-${m.type}" style="margin:4px 0"><b>${F.TYPES[m.type]?.icon} ${esc(F.TYPES[m.type]?.label)}</b></p>
      ${m.codes.length ? `<ul class="small" style="margin:2px 0">${m.codes.map((c) => `<li><b>${c}</b> ${esc(F.CODE_NAME[c] || "")} <span class="muted">· ${esc(F.CODE_CAT[c] || "")}</span></li>`).join("")}</ul>` : ""}
      ${m.notes ? `<p class="small">“${esc(m.notes)}”</p>` : ""}
      ${(m.images || []).length ? `<div class="shots">${m.images.map((im, k) => `<img src="${im.dataUrl}" alt="Screenshot ${k + 1}" title="Click to enlarge">`).join("")}</div>` : ""}
      <p class="small muted">To change it, open this alert on the scanner while it's still listed, or delete it here.</p>
      <h3 class="group-title" style="margin-top:12px">Scanner's original decision</h3>
      <p class="small"><b>${esc(s.classification)}</b> · ${esc(s.status)}${s.qualityScore != null ? ` · quality score ${s.qualityScore}` : ""}${o.against ? ` · <span class="neg">against the ${esc(o.against)} trend</span>` : ""}<br><span class="muted">${esc(o.stageDetail || "")}</span></p>
      ${o.qualityNotes?.length ? `<ul class="small">${o.qualityNotes.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
      ${Object.entries(byTf).map(([tf, cs]) => `<div class="small"><b>${esc(tf)}</b><ul class="checks">${cs.map((c) => `<li><span class="${c.pass ? "pass" : "fail"}">${c.pass ? "✓" : "✗"}</span> ${esc(c.name)} — <span class="muted">${esc(c.detail)}</span></li>`).join("")}</ul></div>`).join("")}
      ${o.bonuses ? `<div class="small"><b>Bonus factors</b><ul class="checks">${Object.entries(o.bonuses).map(([k, b]) => `<li>${b.met ? '<span class="pass">✓</span>' : "–"} ${esc(k)} <span class="muted">${esc(b.detail)}</span></li>`).join("")}</ul></div>` : ""}
      ${o.liquidity ? `<div class="small muted">${esc(o.liquidity.detail)}</div>` : ""}
      <div class="small" style="margin-top:6px"><b>Indicative order</b> ${ord?.available ? `trigger ${fmtP(ord.trigger)} · limit ${fmtP(ord.limit)} · stop ${fmtP(ord.stop)} · TP1 (≈1R, breakeven) ${fmtP(ord.tp1BreakevenAt1R)} <span class="muted">(${esc(ord.basis)})</span>` : `<span class="muted">unavailable — ${esc(ord?.why || "")}</span>`}</div>
      ${t.unavailable?.length ? `<p class="note">Unavailable: ${esc(t.unavailable.join(", "))}</p>` : ""}${t.notes?.length ? `<p class="note">${esc(t.notes.join(" "))}</p>` : ""}
    </div>`;
    $("right").querySelectorAll(".shots img").forEach((im) => im.addEventListener("click", () => im.classList.toggle("big")));
    $("del").addEventListener("click", async () => {
      if (st.armed !== r.id) { st.armed = r.id; detail(); return; }
      await F.remove(r.id); st.list = st.list.filter((x) => x.id !== r.id); st.sel = null; st.armed = null; msg("Deleted."); fillFilters(); render(); storage();
    });
  }

  function chart(r) {
    const T = r.technical.timeframes?.[r.general.entryTf]; if (!T || !T.bars.length) return `<p class="note">No saved candles for this timeframe.</p>`;
    const bars = T.bars.slice(-110), W = 900, H = 330, padR = 74, n = bars.length, cw = (W - padR - 6) / n, ord = r.scanner.order;
    const lv = ord?.available ? [ord.stop, ord.trigger, ord.tp1BreakevenAt1R] : [];
    let lo = Math.min(...bars.map((b) => b[3]), ...lv), hi = Math.max(...bars.map((b) => b[2]), ...lv); const pad = (hi - lo) * 0.04; lo -= pad; hi += pad;
    const Y = (p) => 8 + (hi - p) / (hi - lo) * (H - 28), X = (k) => 4 + k * cw + cw / 2;
    const zone = bars.map((b, k) => `${X(k).toFixed(1)},${Y(b[6]).toFixed(1)}`).concat(bars.map((b, k) => [k, b]).reverse().map(([k, b]) => `${X(k).toFixed(1)},${Y(b[7]).toFixed(1)}`)).join(" ");
    let g = `<rect x="${X(n - 1) - cw / 2}" y="0" width="${cw}" height="${H - 20}" fill="rgba(255,209,102,.14)"/><polygon points="${zone}" fill="rgba(139,92,246,.2)"/>`;
    bars.forEach((b, k) => { const c = b[4] >= b[1] ? "#34e8ac" : "#ff4785", x = X(k); g += `<line x1="${x}" x2="${x}" y1="${Y(b[2])}" y2="${Y(b[3])}" stroke="${c}"/><rect x="${x - cw * 0.35}" y="${Math.min(Y(b[1]), Y(b[4]))}" width="${Math.max(1, cw * 0.7)}" height="${Math.max(1, Math.abs(Y(b[1]) - Y(b[4])))}" fill="${c}" ${b[5] ? "" : 'opacity=".55"'}/>`; });
    const line = (p, col, label) => `<line x1="${X(Math.max(0, n - 12))}" x2="${X(n - 1) + cw}" y1="${Y(p)}" y2="${Y(p)}" stroke="${col}" stroke-dasharray="5 3"/><text x="${W - padR + 4}" y="${Y(p) + 4}" fill="${col}" font-size="11">${label} ${fmtP(p)}</text>`;
    if (ord?.available) g += line(ord.stop, "#ff4785", "Stop") + line(ord.trigger, "#22d3ee", "Trig") + line(ord.tp1BreakevenAt1R, "#34e8ac", "TP1");
    g += `<text x="4" y="${H - 4}" fill="#9d99c2" font-size="11">${fmtT(bars[0][0])}</text><text x="${W - padR}" y="${H - 4}" fill="#9d99c2" font-size="11" text-anchor="end">${fmtT(bars[n - 1][0])}</text>`;
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;background:#141428;border-radius:8px;margin-top:8px" role="img" aria-label="Saved chart">${g}</svg>`;
  }

  function msg(t, err) { $("msg").textContent = t; $("msg").className = `small ${err ? "neg" : "pos"}`; }
  const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  $("expAll").addEventListener("click", () => { F.download(`Taurian_feedback_backup_${stamp()}.json`, F.toJSON(st.list, "backup"), "application/json"); msg(`Exported ${st.list.length} assessments.`); });
  $("expJson").addEventListener("click", () => { const l = filtered(); F.download(`Taurian_feedback_${stamp()}.json`, F.toJSON(l, "filtered"), "application/json"); msg(`Exported ${l.length} assessments.`); });
  $("expCsv").addEventListener("click", () => { const l = filtered(); F.download(`Taurian_feedback_${stamp()}.csv`, F.toCSV(l), "text/csv"); msg(`Exported ${l.length} rows.`); });
  $("imp").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { const k = await F.importJSON(await f.text()); msg(`Imported ${k} assessments.`); await load(); } catch (err) { msg(`Import failed: ${err.message}`, true); }
    e.target.value = "";
  });
  ["fSym", "fTf", "fType", "fCode", "fVer", "fFrom", "fTo"].forEach((id) => $(id).addEventListener(id === "fSym" ? "input" : "change", render));
  $("fClear").addEventListener("click", () => { ["fSym", "fTf", "fType", "fCode", "fVer", "fFrom", "fTo"].forEach((id) => ($(id).value = "")); render(); });
  load();
})();
