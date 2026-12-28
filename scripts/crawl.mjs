// Re-crawl live and staging and refresh the crawl-derived parts of data.json.
//
//   npm run crawl                 both sites, writes data.json + crawls/YYYY-MM-DD.json
//   node scripts/crawl.mjs --limit 3   quick test: first 3 URLs per site, writes nothing
//   node scripts/crawl.mjs --from crawls/2026-12-28.json   re-derive data.json from a saved crawl
//
// Only these keys of data.json are written: meta.lastCrawl, pages, redirects[].confirmed301,
// and the live/staging text of the comparison rows in COMPARISON_ROWS. Everything else
// (scores, plan, posts, changelog, statuses, notes) is left alone.
//
// Read-only: GET requests only, one at a time. Analytics/ads requests are blocked in the
// browser so the crawl doesn't show up as traffic in the client's GA.
//
// Staging (new) sits behind HTTP basic auth. Pass it as STAGING_AUTH=user:password, or
// STAGING_AUTH_FILE=path/to/file holding user:password. It is sent to the staging host only.
// Never commit it: this repo is public.

import { chromium } from "playwright";
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "data.json");
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAUSE_MS = 500;
const SKIP_SITEMAPS = /\/(author|category)-[^/]*sitemap/i;
const EXTRA_REDIRECT_CHECKS = [
  "/contact/",
  "/author/rim/",
  "/services/cultivation-production-in-minnesota",
  "/services/Dispensary-Transportation-in-minnesota",
];
// Phrases counted per page (case-insensitive) so plan items can be checked from the raw crawl.
const PHRASES = ["Superior, WI", "Cash or compliant"];
const BLOCK_HOSTS =
  /(googletagmanager|google-analytics|analytics\.google|doubleclick|googleadservices|facebook\.net|connect\.facebook|clarity\.ms|hotjar|hs-analytics|hs-scripts|linkedin\.com\/px|snap\.licdn)/i;

const args = process.argv.slice(2);
const LIMIT = args.includes("--limit") ? Number(args[args.indexOf("--limit") + 1]) : 0;
const DRY = LIMIT > 0 || args.includes("--dry-run");
const FROM = args.includes("--from") ? args[args.indexOf("--from") + 1] : null;

// ---------- Staging basic auth (sent to the staging host only) ----------
let stagingAuth = process.env.STAGING_AUTH || "";
if (!stagingAuth && process.env.STAGING_AUTH_FILE) stagingAuth = (await readFile(process.env.STAGING_AUTH_FILE, "utf8")).trim();
const AUTH = stagingAuth.includes(":")
  ? { user: stagingAuth.slice(0, stagingAuth.indexOf(":")), pass: stagingAuth.slice(stagingAuth.indexOf(":") + 1) }
  : null;
let stagingHost = null; // set from data.meta.staging below
const authHeader = (url) =>
  AUTH && stagingHost && new URL(url).host === stagingHost
    ? { Authorization: "Basic " + Buffer.from(`${AUTH.user}:${AUTH.pass}`).toString("base64") }
    : {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let crawlDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const log = (...a) => console.log(...a);

// ---------- HTTP helpers (polite, retry once on 429) ----------
async function get(url, opts = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, { ...opts, headers: { "User-Agent": UA, ...authHeader(url) } });
    if (res.status !== 429 || attempt) return res;
    const wait = Math.min(Number(res.headers.get("retry-after")) || 30, 120) * 1000;
    log(`  429 on ${url}, waiting ${wait / 1000}s`);
    await sleep(wait);
  }
}

const challenge = (html) => /One moment, please|request is being verified|Just a moment\.\.\./i.test(html);
const locs = (xml) =>
  // <url><loc> and <sitemap><loc> only; image:loc entries are namespaced and don't match.
  [...xml.matchAll(/<(?:url|sitemap)>\s*<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) =>
    m[1].replace(/&amp;/g, "&"),
  );

async function readSitemaps(base) {
  const res = await get(`${base}/sitemap_index.xml`);
  if (!res.ok) throw new Error(`sitemap_index.xml returned ${res.status}`);
  const xml = await res.text();
  // Bot-challenge pages (Imunify360 "One moment, please...") come back as 200 HTML.
  if (!/<sitemapindex/i.test(xml)) throw new Error(`sitemap_index.xml is not a sitemap (${challenge(xml) ? "bot challenge page" : xml.slice(0, 60)})`);
  const children = locs(xml).filter((u) => !SKIP_SITEMAPS.test(u));
  const urls = [];
  for (const child of children) {
    await sleep(PAUSE_MS);
    const r = await get(child);
    if (!r.ok) throw new Error(`${child} returned ${r.status}`);
    const kind = path.basename(new URL(child).pathname).replace(/-sitemap\d*\.xml$/, "");
    const body = await r.text();
    if (!/<urlset/i.test(body)) throw new Error(`${child} is not a sitemap${challenge(body) ? " (bot challenge page)" : ""}`);
    for (const u of locs(body)) urls.push({ url: u, sitemap: kind });
  }
  if (!urls.length) throw new Error("sitemaps list no URLs");
  return { children, urls };
}

// ---------- Per-page extraction (runs in the page) ----------
function extract(phrases) {
  const meta = (sel) => document.querySelector(sel)?.getAttribute("content") ?? null;
  const main = document.querySelector("main") || document.body;
  const text = main.innerText || "";
  const types = new Set();
  const sameAs = new Set();
  const persons = new Set();
  let wpe = false;
  let ldErrors = 0;
  let published = meta('meta[property="article:published_time"]');
  const walk = (n) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== "object") return;
    const t = n["@type"];
    (Array.isArray(t) ? t : t ? [t] : []).forEach((x) => types.add(x));
    if (n.sameAs) (Array.isArray(n.sameAs) ? n.sameAs : [n.sameAs]).forEach((s) => sameAs.add(s));
    if ((t === "Person" || (Array.isArray(t) && t.includes("Person"))) && n.name) persons.add(n.name);
    if (!published && n.datePublished) published = n.datePublished;
    Object.values(n).forEach(walk);
  };
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    // Any non-production host in the schema (old WP Engine staging, staging subdomain).
    if (/wpenginepowered\.com|staging\.goinggreentransport\.com/.test(s.textContent)) wpe = true;
    try {
      walk(JSON.parse(s.textContent));
    } catch {
      ldErrors++;
    }
  }
  const imgs = [...main.querySelectorAll("img")];
  const title = document.title || "";
  const count = (re) => (text.match(re) || []).length;
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return {
    title,
    titleLength: title.length,
    descriptionLength: (meta('meta[name="description"]') || "").length,
    canonical: document.querySelector('link[rel="canonical"]')?.href ?? null,
    robots: meta('meta[name="robots"]'),
    ogImage: !!meta('meta[property="og:image"]'),
    h1: [...document.querySelectorAll("h1")].map((h) => h.innerText.trim()),
    words: text.split(/\s+/).filter(Boolean).length,
    images: imgs.length,
    imagesMissingAlt: imgs.filter((i) => !i.hasAttribute("alt")).length,
    jsonLdTypes: [...types].sort(),
    sameAs: [...sameAs].sort(),
    personNames: [...persons].sort(),
    jsonLdWpe: wpe,
    jsonLdParseErrors: ldErrors,
    published,
    hemp: count(/\bhemp\b/gi),
    phrases: Object.fromEntries(phrases.map((p) => [p, count(new RegExp(esc(p), "gi"))])),
  };
}

async function crawlPage(page, url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await page.goto(url, { waitUntil: "load", timeout: 60000 }).catch((e) => e);
    if (res instanceof Error) return { url, status: null, error: res.message.split("\n")[0] };
    if (res.status() === 429 && !attempt) {
      log("  429, waiting 30s and retrying once");
      await sleep(30000);
      continue;
    }
    // NitroPack and scroll animations keep text hidden until it scrolls into view.
    await page.evaluate(async () => {
      const step = Math.max(400, innerHeight * 0.8);
      for (let y = 0; y < document.body.scrollHeight; y += step) {
        scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 120));
      }
      scrollTo(0, document.body.scrollHeight);
    });
    await page.waitForTimeout(800);
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    return { url, status: res.status(), finalUrl: page.url(), ...(await page.evaluate(extract, PHRASES)) };
  }
}

async function crawlSite(browser, base, label) {
  log(`\n== ${label}: ${base}`);
  const robotsRes = await get(`${base}/robots.txt`);
  const robotsBody = robotsRes.ok ? await robotsRes.text() : "";
  const robotsTxt = /^\s*</.test(robotsBody) || !robotsRes.ok ? null : robotsBody;
  const { children, urls } = await readSitemaps(base);
  log(`  ${children.length} sitemaps, ${urls.length} URLs`);
  const host = new URL(base).host;
  const ctx = await browser.newContext({
    userAgent: UA,
    viewport: { width: 1366, height: 900 },
    // origin limits the credentials to this site; other hosts (fonts, CDNs) never see them.
    ...(AUTH && host === stagingHost ? { httpCredentials: { username: AUTH.user, password: AUTH.pass, origin: new URL(base).origin } } : {}),
  });
  await ctx.route("**/*", (r) => (BLOCK_HOSTS.test(r.request().url()) ? r.abort() : r.continue()));
  const page = await ctx.newPage();
  const pages = [];
  for (const [i, { url, sitemap }] of (LIMIT ? urls.slice(0, LIMIT) : urls).entries()) {
    const rec = await crawlPage(page, url);
    rec.path = new URL(url).pathname;
    rec.sitemap = sitemap;
    pages.push(rec);
    log(`  [${i + 1}/${urls.length}] ${rec.status} ${rec.path} ${rec.words ?? ""}w${rec.error ? " ERROR " + rec.error : ""}`);
    await sleep(PAUSE_MS);
  }
  await ctx.close();
  // Refuse a crawl that mostly hit errors or challenge pages, so it can't overwrite good data.
  const bad = pages.filter((p) => p.status !== 200 || challenge(p.title || "")).length;
  if (bad > Math.max(2, pages.length * 0.2)) throw new Error(`${bad} of ${pages.length} pages failed or were bot challenges`);
  return { base, robotsTxt, sitemaps: children, urlCount: urls.length, paths: urls.map((u) => new URL(u.url).pathname), pages };
}

async function checkRedirects(base, paths) {
  const out = [];
  for (const p of paths) {
    const res = await get(base + p, { redirect: "manual" }).catch((e) => ({ status: null, error: e.message }));
    const location = res.headers?.get("location") ?? null;
    out.push({ from: p, status: res.status, location, to: location ? new URL(location, base).pathname : null });
    log(`  ${res.status} ${p} -> ${location ?? "-"}`);
    await sleep(PAUSE_MS);
  }
  return out;
}

// ---------- Summaries for the comparison table ----------
const disallowsAll = (txt) =>
  !!txt && /user-agent:\s*\*\s*\n(?:[^\n]*\n)*?\s*disallow:\s*\/\s*(\n|$)/i.test(txt.replace(/\r/g, ""));
const ok = (s) => s.pages.filter((p) => p.status === 200);
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const fmtDate = (iso) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" });
// "Post, Service, Guide + 7 more": the most common page types first.
const topTypes = (types, k = 3) => {
  const c = {};
  types.forEach((t) => (c[t] = (c[t] || 0) + 1));
  const sorted = Object.keys(c).sort((a, b) => c[b] - c[a]);
  return sorted.slice(0, k).join(", ") + (sorted.length > k ? ` + ${sorted.length - k} more` : "");
};
const sameHost = (a, b) => new URL(a).host === new URL(b).host;
const normPath = (p) => (p || "").replace(/\/+$/, "") || "/";

function summarize(site, typeOf) {
  const pages = ok(site);
  const n = pages.length;
  const tally = (f) => pages.filter(f).length;

  const robotsMeta = {};
  for (const p of pages) {
    const k = (p.robots || "index, follow").split(",").slice(0, 2).map((s) => s.trim()).join(", ");
    robotsMeta[k] = (robotsMeta[k] || 0) + 1;
  }
  const metaKeys = Object.entries(robotsMeta).sort((a, b) => b[1] - a[1]);
  const metaText =
    metaKeys.length === 1 ? metaKeys[0][0] : metaKeys.map(([k, c]) => `${k} on ${c}`).join(", ");
  const indexing = `${metaText}; robots.txt ${site.robotsTxt == null ? "not read" : disallowsAll(site.robotsTxt) ? "Disallow: /" : "allows all"}`;

  const selfCanon = tally((p) => p.canonical && normPath(new URL(p.canonical).pathname) === normPath(new URL(p.finalUrl).pathname) && sameHost(p.canonical, p.finalUrl));
  const noCanon = tally((p) => !p.canonical);
  const canonical =
    selfCanon === n ? "Self-referencing on every page"
    : noCanon === n ? "None"
    : [selfCanon && `Self-referencing on ${selfCanon} of ${n}`, noCanon && `missing on ${noCanon}`, n - selfCanon - noCanon && `elsewhere on ${n - selfCanon - noCanon}`].filter(Boolean).join("; ");

  const wpe = tally((p) => p.jsonLdWpe);
  const domain = wpe ? (wpe === n ? new URL(site.base).host : `${new URL(site.base).host} on ${wpe} of ${n}`) : "goinggreentransport.com";

  const noOg = pages.filter((p) => !p.ogImage);
  const og = !noOg.length ? "On every page"
    : `Missing on ${noOg.length} of ${n} (${topTypes(noOg.map((p) => typeOf(p.path)))})`;

  const imgs = pages.reduce((a, p) => a + p.images, 0);
  const missing = pages.reduce((a, p) => a + p.imagesMissingAlt, 0);
  const alt = !missing ? "None missing" : `${missing} of ${imgs} images missing alt (${plural(tally((p) => p.imagesMissingAlt), "page")})`;

  const long = pages.filter((p) => p.titleLength >= 60);
  const longTitles = long.length ? `${long.length} (longest ${Math.max(...long.map((p) => p.titleLength))})` : "0";

  const posts = pages.filter((p) => p.sitemap === "post");
  const dates = posts.map((p) => p.published).filter(Boolean).sort();
  const blog = `${posts.length}${dates.length ? ` (last ${fmtDate(dates.at(-1))})` : ""}`;

  return {
    "Pages in sitemap": String(site.urlCount),
    Indexing: indexing,
    "Canonical tags": canonical,
    "Domain in schema": domain,
    "Open Graph image": og,
    "Image alt attributes": alt,
    "Long titles (60+ chars)": longTitles,
    "Blog posts": blog,
  };
}
const COMPARISON_ROWS = ["Pages in sitemap", "Indexing", "Canonical tags", "Domain in schema", "Open Graph image", "Image alt attributes", "Long titles (60+ chars)", "Blog posts"];

// Keep a hand-written explanation in parentheses if the crawl-derived part is unchanged,
// e.g. "None (Yoast drops them on noindex)" stays when the crawl says "None".
const bare = (s) => String(s ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim();
const mergeText = (old, fresh) => (bare(old) === bare(fresh) ? old : fresh);

function guessType(p, sitemap) {
  if (/^\/cannabis-transport-in-[^/]+-mn\/?$/.test(p)) return "City";
  if (/guide/i.test(p)) return "Guide";
  if (sitemap === "post") return "Post";
  return "Page";
}

// ---------- Main ----------
const raw = await readFile(DATA, "utf8");
const data = JSON.parse(raw);
stagingHost = new URL(data.meta.staging).host;
if (!AUTH && !FROM) log(`No STAGING_AUTH set: ${stagingHost} will likely answer 401 and be skipped.`);
let sites = {};
let redirectChecks = null;
if (FROM) {
  // Re-derive data.json from a saved crawl without hitting the sites.
  const saved = JSON.parse(await readFile(path.resolve(FROM), "utf8"));
  ({ sites, redirectChecks } = saved);
  crawlDate = saved.date;
  log(`Using saved crawl ${FROM} (${crawlDate})`);
} else {
  const browser = await chromium.launch();
  for (const key of ["live", "staging"]) {
    try {
      sites[key] = await crawlSite(browser, data.meta[key].replace(/\/+$/, ""), key);
    } catch (e) {
      log(`  !! ${key} crawl failed: ${e.message}. Keeping the existing ${key} values.`);
    }
  }
  await browser.close();
}

if (sites.staging && !FROM) {
  const stagingPaths = new Set(sites.staging.paths);
  const fromLive = sites.live ? sites.live.paths.filter((p) => !stagingPaths.has(p)) : [];
  const toCheck = [...new Set([...data.redirects.map((r) => r.from), ...fromLive, ...EXTRA_REDIRECT_CHECKS])];
  log(`\n== Redirects on staging (${toCheck.length})`);
  redirectChecks = await checkRedirects(sites.staging.base, toCheck);
}

if (!sites.live && !sites.staging) {
  console.error("Both crawls failed; nothing written.");
  process.exit(1);
}

// pages
const oldRows = new Map(data.pages.map((r) => [r.path, r]));
const wordsBy = (key) => new Map((sites[key]?.pages || []).map((p) => [p.path, p.status === 200 ? p.words : null]));
const sitemapOf = new Map();
for (const key of ["live", "staging"]) for (const p of sites[key]?.pages || []) sitemapOf.set(p.path, p.sitemap);
const pathsIn = (key) => (sites[key] ? sites[key].paths : data.pages.filter((r) => r[key] != null).map((r) => r.path));
const allPaths = [...new Set([...data.pages.map((r) => r.path), ...pathsIn("live"), ...pathsIn("staging")])].filter(
  (p) => pathsIn("live").includes(p) || pathsIn("staging").includes(p),
);
const liveW = wordsBy("live");
const stgW = wordsBy("staging");
const newPages = allPaths.map((p) => {
  const old = oldRows.get(p);
  const col = (key, m) => (sites[key] ? (m.has(p) ? m.get(p) : null) : old?.[key] ?? null);
  return {
    path: p,
    type: old?.type ?? guessType(p, sitemapOf.get(p)),
    live: col("live", liveW),
    staging: col("staging", stgW),
    note: old?.note ?? null,
  };
});
const added = newPages.filter((r) => !oldRows.has(r.path)).map((r) => r.path);
const dropped = data.pages.filter((r) => !allPaths.includes(r.path)).map((r) => r.path);

// comparison
const typeOf = (p) => oldRows.get(p)?.type ?? guessType(p, sitemapOf.get(p));
const fresh = Object.fromEntries(Object.entries(sites).map(([k, s]) => [k, summarize(s, typeOf)]));
const changes = [];
for (const row of data.comparison) {
  if (!COMPARISON_ROWS.includes(row.signal)) continue;
  for (const key of ["live", "staging"]) {
    if (!fresh[key]) continue;
    const next = mergeText(row[key], fresh[key][row.signal]);
    if (next !== row[key]) changes.push(`  ${row.signal} [${key}]: "${row[key]}" -> "${next}"  (status: ${row.status})`);
    row[key] = next;
  }
}

// redirects
const redirectChanges = [];
if (redirectChecks) {
  for (const r of data.redirects) {
    const c = redirectChecks.find((x) => x.from === r.from);
    const confirmed = !!c && c.status === 301 && normPath(c.to) === normPath(r.to);
    if (confirmed !== r.confirmed301) redirectChanges.push(`  ${r.from}: confirmed301 ${r.confirmed301} -> ${confirmed}`);
    r.confirmed301 = confirmed;
  }
}

data.pages = newPages;
data.meta.lastCrawl = crawlDate;

// report
log(`\n== Summary (${crawlDate})`);
for (const [k, s] of Object.entries(sites)) {
  const bad = s.pages.filter((p) => p.status !== 200);
  log(`  ${k}: ${s.urlCount} URLs in sitemap, ${s.pages.length} crawled, ${bad.length} not 200${bad.length ? ": " + bad.map((p) => `${p.status} ${p.path}`).join(", ") : ""}`);
}
if (added.length) log(`  New page rows (type guessed, check it): ${added.join(", ")}`);
if (dropped.length) log(`  Rows dropped (in neither sitemap): ${dropped.join(", ")}`);
if (redirectChecks) {
  const unlisted = redirectChecks.filter((c) => !data.redirects.some((r) => r.from === c.from));
  if (unlisted.length) {
    log("  Redirect checks not in data.json redirects (add them by hand if wanted):");
    unlisted.forEach((c) => log(`    ${c.status} ${c.from} -> ${c.location ?? "-"}`));
  }
}
log(redirectChanges.length ? "  Redirect changes:\n" + redirectChanges.join("\n") : "  Redirects: no change");
log(changes.length ? "  Comparison text changed (update status/note by hand if needed):\n" + changes.join("\n") : "  Comparison: no text changes");

if (DRY) {
  log("\nDry run (--limit/--dry-run): nothing written.");
} else {
  await writeFile(DATA, JSON.stringify(data, null, 2) + (raw.endsWith("\n") ? "\n" : ""));
  if (FROM) {
    log("\nWrote data.json");
  } else {
    await mkdir(path.join(ROOT, "crawls"), { recursive: true });
    // Never overwrite an earlier crawl from the same day; add -2, -3, ...
    let out = path.join(ROOT, "crawls", `${crawlDate}.json`);
    for (let i = 2; await access(out).then(() => true, () => false); i++) out = path.join(ROOT, "crawls", `${crawlDate}-${i}.json`);
    await writeFile(out, JSON.stringify({ date: crawlDate, sites, redirectChecks }, null, 2) + "\n");
    log(`\nWrote data.json and ${path.relative(ROOT, out)}`);
  }
}
