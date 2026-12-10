const { chromium } = require("/opt/npm-tools/node_modules/playwright");
const NOW = Date.UTC(2026, 11, 2, 15, 7);
(async () => {
  const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const p = await b.newPage({ viewport: { width: 1920, height: 950 } });
  await p.route("**/s3.tradingview.com/**", (r) => r.fulfill({ body: "" }));
  await p.addInitScript(([now]) => {
    const mk = (s, d) => ({ symbol: s, direction: d, entry: "4H", backup: "8H", context: "Daily", grade: "A-grade", stage: "In the zone", nextClose: now + 1e6, bonuses: {}, checks: [], alert: true, trending: true });
    localStorage.setItem("gpth-v1", JSON.stringify({ v03: true, enabled: ["4H"], showAll: true, scan: { at: now, complete: true, checked: 3, trending: { Long: 1, Short: 2 }, market: {}, thin: 0, errors: [], alerts: [mk("AAAUSDT", "Short"), mk("BBBUSDT", "Short"), mk("CCCUSDT", "Long")] } }));
  }, [NOW]);
  await p.goto("file://" + require("path").resolve(__dirname, "../index.html") + "");
  const sel = () => p.$eval("#list .row.active", (e) => e.dataset.sym).catch(() => null);
  await p.keyboard.press("ArrowDown"); const a = await sel();
  await p.keyboard.press("ArrowDown"); const b2 = await sel();
  await p.keyboard.press("ArrowDown"); await p.keyboard.press("ArrowDown"); const c = await sel();
  await p.keyboard.press("ArrowUp"); const d = await sel();
  await p.click("#checkSym"); await p.keyboard.press("ArrowDown"); const e = await sel();
  const h = await p.$eval("#chartWrap", (x) => Math.round(x.getBoundingClientRect().height));
  console.log({ a, b: b2, c, d, typingIgnored: e, chartH: h });
  await b.close();
})();
