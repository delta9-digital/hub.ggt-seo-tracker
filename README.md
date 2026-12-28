# GGT SEO Tracker

Staging vs live comparison and the SEO / GEO / AEO plan for goinggreentransport.com, served with GitHub Pages.

## Updating

Everything on the page comes from `data.json`. Edit it on GitHub (pencil icon) and commit; Pages redeploys in about a minute.

- **Plan task:** find it by `id` under `plan` and set `status` to `todo`, `doing`, `done` or `blocked`. Add a `note` if useful.
- **Post:** under `posts.forward` or `posts.backdated`, set `status` to `done` once published.
- **Redirect:** set `confirmed301` to `true` once `curl -I` shows a 301.
- **Comparison row:** `status` is `good`, `launch`, `warn` or `bad`.
- **Scores / crawl date:** `scores` and `meta.lastCrawl`.
- Bump `meta.lastUpdated` and add a line to `changelog` when something ships.

Search engines are blocked (`robots.txt` and a noindex meta tag).
