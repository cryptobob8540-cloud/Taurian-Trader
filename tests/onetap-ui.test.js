// Headless test of one-tap feedback (👍 / 👎 in the alert list, v0.14.0) against a fake Bybit API.
// Usage: node tests/onetap-ui.test.js .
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
  const recs = () => page.evaluate(() => window.TaurianFeedback.all());
  const tap = page.locator("#list .tap").first(), up = tap.locator('[data-vote="valid"]'), down = tap.locator('[data-vote="incorrect"]');
  const pressed = async () => [await up.getAttribute("aria-pressed"), await down.getAttribute("aria-pressed")].join();
  const saved = () => page.waitForFunction(() => /Saved ✓/.test(document.querySelector("#list .tap .tap-msg").textContent), null, { timeout: 10000 });
  if ((await page.$$("#list .tap")).length < 1) fail("no thumbs in the list");
  if (await tap.locator(".tap-shot").isVisible()) fail("screenshot button should wait for a thumb");
  // 1) one tap saves a full record, candles included, without opening the alert
  await down.click(); await saved();
  let r = await recs();
  if (r.length !== 1 || r[0].manual.type !== "incorrect" || !r[0].manual.quick) fail("👎 not saved: " + JSON.stringify(r.map((x) => x.manual)));
  if (!Object.values(r[0].technical.rawRows).some((x) => x.length > 30) || !r[0].scanner.original) fail("candles or scanner decision missing");
  if (r[0].technical.refetched) fail("should use the scan's own candles");
  if (await page.$("#fbPanel")) fail("a tap shouldn't open the alert");
  // 2) change of mind, then a fast double tap must not leave two records
  await up.click(); await saved(); r = await recs();
  if (r.length !== 1 || r[0].manual.type !== "valid") fail("changing to 👍 should update the same record");
  await page.evaluate(() => { const b = document.querySelector('#list .tap [data-vote="valid"]'); b.click(); });
  await page.waitForFunction(() => document.querySelector("#list .tap .tap-msg").textContent === "");
  if ((await recs()).length) fail("tapping the same thumb again should take it back");
  await page.evaluate(() => { const t = document.querySelector("#list .tap"); t.querySelector('[data-vote="incorrect"]').click(); t.querySelector('[data-vote="valid"]').click(); });
  await saved(); await page.waitForTimeout(300); r = await recs();
  if (r.length !== 1 || r[0].manual.type !== "valid") fail("double tap left " + JSON.stringify(r.map((x) => x.manual.type)));
  // 3) with the alert open: a tap shows in the panel and keeps the typed note; the panel's save updates the same record
  await page.click("#list .row"); await page.waitForSelector('#fbPanel [data-type="valid"][aria-pressed="true"]');
  await page.fill("#fbPanel .fb-notes", "typed note");
  await page.locator("#list .tap").first().locator('[data-vote="incorrect"]').click();
  await page.waitForSelector('#fbPanel [data-type="incorrect"][aria-pressed="true"]');
  if ((await page.inputValue("#fbPanel .fb-notes")) !== "typed note") fail("typed note lost");
  await page.click("#fbPanel .fb-save"); await page.waitForFunction(() => /Saved ✓/.test(document.querySelector("#fbPanel .fb-msg").textContent));
  // 4) screenshot from the list
  const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 300, height: 200 } });
  await page.setInputFiles("#list .tap input", { name: "chart.png", mimeType: "image/png", buffer: shot });
  await page.waitForFunction(() => /1/.test(document.querySelector("#list .tap .tap-shot").textContent));
  r = await recs();
  if (r.length !== 1 || r[0].manual.notes !== "typed note" || r[0].manual.images.length !== 1) fail("note or screenshot wrong: " + r.length);
  // a record with a note and screenshot isn't thrown away by tapping the same thumb
  await page.locator("#list .tap").first().locator('[data-vote="incorrect"]').click(); await saved();
  if ((await recs()).length !== 1) fail("a full assessment was deleted by a tap");
  // 5) remembered after a reload, and a tap then re-downloads the candles ending at the scan time
  await page.reload(); await page.waitForFunction(() => document.querySelector('#list .tap [data-vote="incorrect"]')?.getAttribute("aria-pressed") === "true", null, { timeout: 5000 }).catch(() => fail("thumb not remembered after reload"));
  await page.evaluate(async () => { for (const x of await window.TaurianFeedback.all()) await window.TaurianFeedback.remove(x.id); });
  await page.reload(); await page.waitForSelector("#list .tap"); endCalls.length = 0;
  await page.locator("#list .tap").first().locator('[data-vote="valid"]').click(); await saved(); r = await recs();
  if (r.length !== 1 || !r[0].technical.refetched || !endCalls.length || endCalls.some((e) => e > NOW)) fail("tap after reload should re-download as of the scan");
  // 6) phone width: thumbs fit
  await page.setViewportSize({ width: 390, height: 800 });
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) fail("page scrolls sideways on a phone");
  if (process.env.SHOT) { await page.setViewportSize({ width: 1400, height: 900 }); await page.screenshot({ path: process.env.SHOT }); }
  if (errs.length) fail("page errors: " + errs.join(" | "));
  await browser.close(); server.close();
  console.log(failures.length ? "FAILURES:\n" + failures.join("\n") : "One-tap feedback UI test passed");
  process.exit(failures.length ? 1 : 0);
})();
