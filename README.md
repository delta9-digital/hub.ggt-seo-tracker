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
- **Audit tabs:** `audits` is a list, one entry per audit, each shown on its own tab (SEO audit at `#seo-audit`, UI/UX audit at `#uiux-audit`; the old `#audits` link opens the SEO audit):
  - `kind: "seo"` (`seo-2026-12-28`): the Dec 28 SEO / GEO / AEO audit, the source of truth for staging (new). `sites.live` / `sites.staging` hold scores, a `scoreNote` and a summary; each signal under `sections[].rows` has `live` and `staging` cells, each `{s, t}` with `s` one of `good`, `attention`, `critical`, `missing` (or null), plus `future`. Update the cells after a crawl. (The Nov 20 audit was dropped on Dec 28; it is in git history.)
  - `kind: "uiux"` (`uiux-2026-12-28`): the Dec 28 UI/UX audit. `overall`, `scores[]` (`area`, `live`, `staging`, `note`; the Change badge is worked out from the two numbers), `pages[]`, `accessibility` (`columns`, `rows[].values`, `notCovered`) and `fixes[]`.
  - Each fix points at a plan task by id (`task`), and the page shows that task's current status, so update the status in `plan`, not in the audit. Three UI/UX fixes reuse existing tasks (`p1-9`, `p2-5`, `p1-11`); the rest are `ux-` tasks.
- **After the plan (future state):** each SEO signal has a `future` cell `{s, t, tasks}`, and each UI/UX score has `future` (a projected score) and `tasks`. UI/UX `pages[].tasks` and `accessibility.rows[].future` work the same way, and `overall.future` is the average of the area projections. The page shows each linked task's current status and marks a cell "Reached" once every linked task is `done`, so keep statuses current in `plan` and the future view follows. SEO/GEO/AEO projected scores are the `target` values in `scores`; UI/UX projections are estimates.
- **Task tags:** a plan task can carry `tags` (for example `"UI/UX audit"` or `"Nav plan"`; the `nav-` tasks come from the navigation plan, `docs/plans/03-ggt-nav-seo-uiux.md` in the site repo), shown as a small pill. Link to a task with `#task-<id>` (for example `#task-ux-1`); it opens the Plan tab at that task.
- **Overview scores:** `scores[]` items take `dim`, `live`, `staging` and an optional `target`.
- Bump `meta.lastUpdated` and add a line to `changelog` when something ships.

Search engines are blocked (`robots.txt` and a noindex meta tag).

## Crawl

`npm run crawl` re-crawls production (current, `meta.live`) and staging (new, `meta.staging`) (Node 20+, Playwright Chromium: `npm ci && npx playwright install chromium` once) and rewrites only the crawl-derived parts of `data.json`:

- `meta.lastCrawl`
- `pages` (rebuilt from both sitemaps; existing `type` and `note` kept, new rows get a guessed `type`)
- `redirects[].confirmed301` (staging request with redirects off must return exactly 301 to `to`)
- the production/staging text (keys `live`/`staging`) of the comparison rows Pages in sitemap, Indexing, Canonical tags, Domain in schema, Open Graph image, Image alt attributes, Long titles (60+ chars), Blog posts. A note in parentheses is kept when the crawled value is the same. Statuses are never changed: the script prints every changed row so you can update the status by hand.

`scores`, `audits`, `plan`, `posts` and `changelog` are never touched. The full per-page records go to `crawls/YYYY-MM-DD.json` for diffing between crawls.

Staging (new) is https://staging.goinggreentransport.com and sits behind HTTP basic auth. Give the crawl the login as `STAGING_AUTH=user:password npm run crawl`, or point `STAGING_AUTH_FILE` at a file holding `user:password`. It is sent to the staging host only (Playwright `httpCredentials` limited to that origin, plus an `Authorization` header on the script's own requests). Never commit it or put it in the workflow file: this repo is public. Without it, staging answers 401 and is skipped, keeping its existing values. The Action reads it from a `STAGING_AUTH` repository secret (not set yet).

`node scripts/crawl.mjs --limit 3` is a quick test that writes nothing. `npm run check-page` opens the published page headless and checks every tab renders with no console errors.

The crawl is read-only (GETs, one at a time, 500 ms apart) and blocks analytics/ads requests so it doesn't show up as traffic. If a site's sitemap can't be read (for example a 401 because `STAGING_AUTH` is missing), that site is skipped and its existing values are kept.

A GitHub Action (`.github/workflows/crawl.yml`) can run the crawl and commit any change as `chore: weekly crawl YYYY-MM-DD`. **Its weekly schedule is off:** production (current, GoDaddy cPanel) serves GitHub's runner IPs a bot-challenge page ("One moment, please..."), so from Actions only staging (new) can be crawled. Run `npm run crawl` locally (about 20 minutes) and push. The Action can still be started by hand from the Actions tab; when production blocks it, the script skips production and keeps its existing values.

`node scripts/crawl.mjs --from crawls/YYYY-MM-DD.json` rebuilds `data.json` from a saved crawl without hitting the sites. A second crawl on the same day is saved as `YYYY-MM-DD-2.json`.
