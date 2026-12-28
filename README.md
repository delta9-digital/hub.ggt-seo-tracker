# GGT SEO Tracker

Staging (new) vs production (current) comparison and the SEO / GEO / AEO plan for goinggreentransport.com, served with GitHub Pages.

In `data.json` the keys `live` and `staging` mean production (current) and staging (new); the page shows those labels.

## Updating

Everything on the page comes from `data.json`. Edit it on GitHub (pencil icon) and commit; Pages redeploys in about a minute.

- **Plan task:** find it by `id` under `plan` and set `status` to `todo`, `doing`, `done` or `blocked`. Add a `note` if useful.
- **Post:** under `posts.forward` or `posts.backdated`, set `status` to `done` once published.
- **Redirect:** set `confirmed301` to `true` once `curl -I` shows a 301.
- **Comparison row:** `status` is `good`, `launch`, `warn` or `bad`.
- **Scores / crawl date:** `scores` and `meta.lastCrawl`.
- **Audits tab:** `audits` holds the Nov 20 production and staging audits (original reports in `audits/`). Each signal has `live` (production, current), `staging` (new) and `now` cells, each `{s, t}` with `s` one of `good`, `attention`, `critical`, `missing` (or null). Update `now` and `audits.nowDate` after a crawl; the crawl script never writes `audits`.
- Bump `meta.lastUpdated` and add a line to `changelog` when something ships.

Search engines are blocked (`robots.txt` and a noindex meta tag).

## Crawl

`npm run crawl` re-crawls production (current, `meta.live`) and staging (new, `meta.staging`) (Node 20+, Playwright Chromium: `npm ci && npx playwright install chromium` once) and rewrites only the crawl-derived parts of `data.json`:

- `meta.lastCrawl`
- `pages` (rebuilt from both sitemaps; existing `type` and `note` kept, new rows get a guessed `type`)
- `redirects[].confirmed301` (staging request with redirects off must return exactly 301 to `to`)
- the production/staging text (keys `live`/`staging`) of the comparison rows Pages in sitemap, Indexing, Canonical tags, Domain in schema, Open Graph image, Image alt attributes, Long titles (60+ chars), Blog posts. A note in parentheses is kept when the crawled value is the same. Statuses are never changed: the script prints every changed row so you can update the status by hand.

`scores`, `audits`, `plan`, `posts` and `changelog` are never touched. The full per-page records go to `crawls/YYYY-MM-DD.json` for diffing between crawls.

`node scripts/crawl.mjs --limit 3` is a quick test that writes nothing. `npm run check-page` opens the published page headless and checks every tab renders with no console errors.

The crawl is read-only (GETs, one at a time, 500 ms apart) and blocks analytics/ads requests so it doesn't show up as traffic. If a site's sitemap can't be read (for example once the WP Engine staging is gone), that site is skipped and its existing values are kept.

A GitHub Action (`.github/workflows/crawl.yml`) can run the crawl and commit any change as `chore: weekly crawl YYYY-MM-DD`. **Its weekly schedule is off:** production (current, GoDaddy cPanel) serves GitHub's runner IPs a bot-challenge page ("One moment, please..."), so from Actions only staging (new) can be crawled. Run `npm run crawl` locally (about 20 minutes) and push. The Action can still be started by hand from the Actions tab; when production blocks it, the script skips production and keeps its existing values.

`node scripts/crawl.mjs --from crawls/YYYY-MM-DD.json` rebuilds `data.json` from a saved crawl without hitting the sites. A second crawl on the same day is saved as `YYYY-MM-DD-2.json`.
