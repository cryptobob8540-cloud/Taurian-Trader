// Headless test of Manual Assessment (scanner panel) + Feedback dashboard against a fake Bybit API.
// Usage: node tests/feedback-ui.test.js .
const { chromium } = require("/opt/npm-tools/node_modules/playwright");
const path = require("path"), fs = require("fs");
const root = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const IV = { "5": 3e5, "15": 9e5, "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, "D": 864e5, "W": 6048e5 };
const NOW = Date.UTC(2026, 11, 2, 15, 7);
// Served over http like the real site (file:// pages in headless Chrome sometimes lose localStorage on reload).
const http = require("http");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json" };
const server = http.createServer((req, res) => { const p = path.join(root, decodeURIComponent(req.url.split("?")[0]).replace(/^\/+/, "") || "index.html"); if (!p.startsWith(root) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); } res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream" }); fs.createReadStream(p).pipe(res); });
let BASE = "";
function cleanCloses() { const cl = []; let p = 100; for (let i = 0; i < 40; i++) cl.push(p += 0.4); for (let k = 0; k < 7; k++) { for (let i = 0; i < 7; i++) cl.push(p += k === 6 ? 1.3 : 1); for (let i = 0; i < 4; i++) cl.push(p -= 0.9); } /* last leg a bit stronger: genuinely convergent MACD (v0.10.3, no allowance) */ cl.splice(cl.length - 2, 2); return cl; }
function rows(closes, iv, wick, limit, end) {
  const ms = IV[iv], liveStart = Math.floor(NOW / ms) * ms, n = Math.min(closes.length, limit);
  const cl = closes.slice(-n), out = []; let prev = cl[0];
  cl.forEach((c, i) => { const o = prev; prev = c; out.push([String(liveStart - (n - 1 - i) * ms), o, Math.max(o, c) + wick, Math.min(o, c) - wick, c, 1000, 1e6].map(String)); });
  return out.reverse().filter((r) => !end || +r[0] <= end);
}
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); BASE = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  const failures = [], endCalls = [];
  const fail = (m) => failures.push(m);
  await ctx.route("**/s3.tradingview.com/**", (r) => r.fulfill({ body: "" }));
  await ctx.route("https://api.bybit.com/**", (r) => {
    const u = new URL(r.request().url()), ep = u.pathname.split("/").pop(), q = u.searchParams;
    let result;
    if (ep === "instruments-info") result = { list: [{ symbol: "GOODUSDT", status: "Trading", contractType: "LinearPerpetual", quoteCoin: "USDT", priceFilter: { tickSize: "0.01" } }], nextPageCursor: "" };
    else if (ep === "tickers") result = { list: [{ symbol: "GOODUSDT", turnover24h: "5000000" }] };
    else if (ep === "kline") { if (q.get("end")) endCalls.push(+q.get("end")); result = { list: q.get("symbol") === "GOODUSDT" ? rows(cleanCloses(), q.get("interval"), 0.15, +q.get("limit") || 200, +q.get("end") || 0) : [] }; }
    r.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ retCode: 0, result, time: NOW }) });
  });
  await ctx.addInitScript(([now]) => { Date.now = () => now; if (!localStorage.getItem("gpth-v1")) localStorage.setItem("gpth-v1", JSON.stringify({ enabled: ["1H", "2H", "4H"], showAll: true })); }, [NOW]);
  const page = await ctx.newPage(); const errs = []; page.on("pageerror", (e) => errs.push(e.message));
  await page.goto(BASE + "/index.html");
  await page.click("#scanBtn");
  await page.waitForFunction(() => /Done/.test(document.getElementById("progress").textContent), null, { timeout: 30000 });
  await page.click("#list .row");
  await page.waitForSelector("#fbPanel [data-type]");
  const types = await page.$$eval("#fbPanel [data-type]", (b) => b.map((x) => x.textContent.trim()));
  if (types.length !== 3 || !/Valid Setup/.test(types[0]) || !/Borderline/.test(types[1]) || !/Incorrect Pass/.test(types[2])) fail(`3 buttons expected: ${types}`);
  const tabs = await page.$$eval("#detail [data-i]", (b) => b.length);
  // 1) Incorrect pass with codes found by search
  await page.click('#fbPanel [data-type="incorrect"]');
  await page.fill("#fbPanel .fb-search", "pullback");
  const shown = await page.$$eval("#fbPanel [data-code]", (c) => c.map((x) => x.dataset.code));
  if (!shown.includes("F17") || shown.includes("F01")) fail(`search 'pullback' shows ${shown.join(",")}`);
  await page.check('#fbPanel [data-code="F17"]');
  await page.fill("#fbPanel .fb-search", "");
  await page.click("#fbPanel .fb-cat >> nth=0 >> summary"); await page.check('#fbPanel [data-code="F03"]');
  await page.fill("#fbPanel .fb-notes", "too deep compared with the trend");
  // screenshots: one attached as a file, one pasted with Ctrl+V
  const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 300, height: 200 } });
  await page.setInputFiles("#fbPanel .fb-add input", { name: "chart.png", mimeType: "image/png", buffer: shot });
  await page.waitForFunction(() => document.querySelectorAll("#fbPanel .fb-shot img").length === 1);
  await page.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = 80; c.height = 50; c.getContext("2d").fillRect(0, 0, 40, 25);
    const blob = await new Promise((r) => c.toBlob(r, "image/png")), dt = new DataTransfer(); dt.items.add(new File([blob], "pasted.png", { type: "image/png" }));
    document.querySelector("#fbPanel .fb-notes").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => document.querySelectorAll("#fbPanel .fb-shot img").length === 2, null, { timeout: 5000 }).catch(() => fail("pasted screenshot not attached"));
  if ((await page.inputValue("#fbPanel .fb-notes")) !== "too deep compared with the trend") fail("note lost when attaching screenshots");
  await page.click("#fbPanel .fb-save");
  await page.waitForFunction(() => /Saved ✓/.test(document.querySelector("#fbPanel .fb-msg")?.textContent || ""), null, { timeout: 10000 });
  // 2) Reload: candles gone from memory, assessment must come back for editing
  await page.reload();
  await page.click("#list .row");
  await page.waitForSelector('#fbPanel [data-type="incorrect"][aria-pressed="true"]', { timeout: 10000 });
  const checked = await page.$$eval("#fbPanel [data-code]:checked", (c) => c.map((x) => x.dataset.code).sort().join());
  if (checked !== "F03,F17") fail(`after reload codes = ${checked}`);
  if (!/Your assessment from/.test(await page.textContent("#fbPanel"))) fail("no 'Your assessment from' note after reload");
  if ((await page.$$eval("#fbPanel .fb-shot img", (i) => i.length)) !== 2) fail("screenshots not kept after reload");
  await page.click('#fbPanel [data-type="borderline"]');
  await page.click("#fbPanel .fb-save");
  await page.waitForFunction(() => /Saved ✓/.test(document.querySelector("#fbPanel .fb-msg")?.textContent || ""), null, { timeout: 10000 });
  // 3) A second alert assessed after the reload → candles re-downloaded only up to the scan time
  if (tabs > 1) {
    await page.click('#detail [data-i="1"]');
    await page.waitForSelector('#fbPanel [data-type="valid"]');
    await page.click('#fbPanel [data-type="valid"]'); await page.click("#fbPanel .fb-save");
    await page.waitForFunction(() => /Saved ✓/.test(document.querySelector("#fbPanel .fb-msg")?.textContent || ""), null, { timeout: 15000 });
    if (!endCalls.length || endCalls.some((e) => e > NOW)) fail(`re-download should stop at the scan time: ${endCalls}`);
  } else fail("expected more than one GOOD alert tab for the re-download test");
  // 4) Feedback dashboard
  await page.click("#fbLink");
  await page.waitForSelector("#dash .stat");
  const reviewed = await page.textContent("#dash .stat .val");
  const rowsN = await page.$$eval("#dash tr[data-id]", (r) => r.length);
  if (reviewed.trim() !== "2" || rowsN !== 2) fail(`dashboard reviewed=${reviewed} rows=${rowsN}`);
  const bars = await page.textContent("#dash .bars");
  if (!/F17/.test(bars) || !/F03/.test(bars)) fail("top reasons chart missing F17/F03");
  if (!/not the scanner's overall accuracy/.test(await page.textContent("#dash"))) fail("reviewed-only label missing");
  await page.click("#dash tr[data-id]");
  await page.waitForSelector("#right svg");
  const det = await page.textContent("#right");
  if (!/Scanner's original decision/.test(det) || !/Your assessment/.test(det)) fail("detail sections missing");
  const shown2 = await page.$$eval("#right .shots img", (i) => i.length);
  if (shown2 !== 2) { await page.click("#dash tr[data-id] >> nth=1"); if ((await page.$$eval("#right .shots img", (i) => i.length)) !== 2) fail("dashboard doesn't show the screenshots"); }
  await page.selectOption("#fType", "borderline");
  if ((await page.$$eval("#dash tr[data-id]", (r) => r.length)) !== 1) fail("type filter");
  await page.selectOption("#fType", "");
  // exports
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#expAll")]);
  const backupPath = path.join("/tmp", "fb-backup.json"); await dl.saveAs(backupPath);
  const bk = JSON.parse(fs.readFileSync(backupPath, "utf8"));
  if (bk.assessments.length !== 2 || !bk.assessments.every((a) => a.technical.timeframes && Object.keys(a.technical.rawRows).length)) fail("backup lacks candles");
  if (bk.assessments.some((a) => Object.values(a.technical.timeframes).some((t) => t.bars.some((b) => b[0] > NOW)))) fail("backup has candles after the scan");
  if (!bk.assessments.some((a) => (a.manual.images || []).length === 2 && a.manual.images.every((im) => /^data:image\/jpeg;base64,/.test(im.dataUrl)))) fail("backup lacks the screenshots");
  const [dc] = await Promise.all([page.waitForEvent("download"), page.click("#expCsv")]);
  const csvPath = path.join("/tmp", "fb.csv"); await dc.saveAs(csvPath);
  if (fs.readFileSync(csvPath, "utf8").split("\n").length !== 3) fail("CSV rows");
  // delete (two clicks) then import the backup back
  await page.click("#dash tr[data-id]"); await page.click("#del"); await page.click("#del");
  await page.waitForFunction(() => document.querySelectorAll("#dash tr[data-id]").length === 1);
  await page.setInputFiles("#imp", backupPath);
  await page.waitForFunction(() => document.querySelectorAll("#dash tr[data-id]").length === 2, null, { timeout: 10000 });
  await page.screenshot({ path: "/tmp/fb-dash.png", fullPage: true });
  // 5) the panel is Cradle-only: Trend Following detail has none
  await page.goto(BASE + "/index.html");
  await page.click('#stratSwitch [data-strat="trend"]');
  if (await page.$("#fbPanel")) fail("feedback panel shown in Trend Following mode");
  // phone layout of the panel
  const ph = await ctx.newPage(); await ph.setViewportSize({ width: 390, height: 844 });
  await ph.goto(BASE + "/index.html"); await ph.click('#stratSwitch [data-strat="cradle"]'); await ph.click("#list .row");
  await ph.waitForSelector("#fbPanel [data-type]"); await ph.click('#fbPanel [data-type="incorrect"]');
  const overflow = await ph.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
  if (overflow) fail("phone: page wider than the screen with the panel open");
  await ph.locator("#fbPanel").screenshot({ path: "/tmp/fb-panel-phone.png" });
  if (errs.length) fail("page errors: " + errs.join(" | "));
  await browser.close(); server.close();
  console.log(failures.length ? "FAILURES:\n" + failures.join("\n") : "Feedback UI test passed");
  process.exit(failures.length ? 1 : 0);
})();
