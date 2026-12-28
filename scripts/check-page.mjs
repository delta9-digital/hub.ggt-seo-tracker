// Smoke test for the tracker page: every tab renders from data.json with no console errors.
// Usage: npm run check-page [-- <url>]   (default: the GitHub Pages URL)
import { chromium } from "playwright";

const url = process.argv[2] || "https://delta9-digital.github.io/hub.ggt-seo-tracker/";
const shots = process.env.SHOTS_DIR;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));

await page.goto(url, { waitUntil: "networkidle" });
const tabs = await page.$$eval("nav.tabs button", (bs) => bs.map((b) => [b.dataset.tab, b.textContent.trim()]));
let ok = tabs.length === 6;
for (const [id, label] of tabs) {
  await page.click(`nav.tabs button[data-tab="${id}"]`);
  const len = await page.$eval(`section#${id}`, (s) => (s.hidden ? -1 : s.innerText.trim().length));
  if (len < 50) ok = false;
  console.log(`${label.padEnd(18)} ${len < 0 ? "HIDDEN" : len + " chars"}`);
  if (shots) await page.screenshot({ path: `${shots}/tab-${id}.png`, fullPage: false });
}
await page.click("nav.tabs button >> nth=0");
const kpi = await page.$$eval(".kpi .l", (ls) => ls.map((l) => l.textContent.trim()));
console.log("KPIs:", kpi.join(" | "));
console.log("Console errors:", errors.length ? errors : "none");
await browser.close();
process.exit(ok && !errors.length ? 0 : 1);
