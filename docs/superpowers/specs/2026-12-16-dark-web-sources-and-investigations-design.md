# Dark-web sources and investigation reports — design

**Date:** 2026-12-16
**Status:** Approved 2026-12-16

## Intent

The operator wants Atalaia to see the dark web: to know when the company, a supplier or a watched term turns up on a ransomware leak site or in an onion search engine, and to run an analyst-style investigation that ends in a written report. Two outside projects shape this:

- **[apurvsinghgautam/robin](https://github.com/apurvsinghgautam/robin)** (MIT, Python) — an AI-assisted dark-web OSINT pipeline: refine query → search ~16 onion engines over Tor → model filters results → scrape the chosen pages over Tor → grounded Markdown report with presets, plus pivot queries. We port its **ideas and prompts' structure**, not its Python.
- **[fastfire/deepdarkCTI](https://github.com/fastfire/deepdarkCTI)** (GPL-3.0) — Markdown tables of dark-web CTI resources with an ONLINE/OFFLINE status: ~55 live onion search engines, ~520 live ransomware leak sites and trackers (some with RSS), forums, markets, Telegram channels, defacement archives, a most-exploited CVE list. The operator wants the **sites it lists used as sources and search resources** — not its text copied.

[apurvsinghgautam/dark-web-osint-tools](https://github.com/apurvsinghgautam/dark-web-osint-tools) is a README of links with no code; it is a reference only and nothing is ported from it.

## Goals

1. **Continuous monitoring.** Watched assets (domains, keywords) are checked against ransomware victim trackers, ransomware leak sites and onion search engines on a schedule. A hit becomes a breach incident through the existing matcher, severity, assessment and alert path.
2. **deepdarkCTI as a live source catalog.** Atalaia reads deepdarkCTI's lists at runtime, keeps them current, shows them in the console with status, and uses the entries as inputs: search engines to query, leak sites to read, RSS feeds to follow, defacement archives to dork, exploited CVEs to flag.
3. **On-demand investigations.** An operator (console, CLI or an agent over MCP) types a query, picks a preset, and gets a saved, grounded report with sources, artifacts, insights and pivot queries.

Order of delivery (operator's choice): **ransomware trackers → deepdarkCTI catalog and the sources it unlocks → Tor search → investigation reports.**

## Non-goals

- **No logging in, no account farming, no CAPTCHA solving, no anti-bot evasion, no proxy pools.** `docs/breach-monitor.md` already forbids this and it stays forbidden. Tor is used as the transport an onion address requires, not to hide from a block. A site that refuses, challenges or rate-limits is reported as failed and skipped.
- **No Telegram collection in this round.** 435 Telegram channels in deepdarkCTI are catalogued only. Reading them (even the public `t.me/s/` preview) is a later, separate decision.
- **No forum or market crawling.** Those entries are catalogued and used to *label* hosts in search results ("known market"). An operator who has their own account can already point the existing Playwright forum collector at one.
- **No running Robin itself**, no Python service, no Streamlit.
- **No downloading of files, images or archives** from any onion site, ever.

## Anti-goals (a failure even if it works)

- **Illegal media reaching disk or a model.** Onion pages are fetched as text only, size-capped, with `<img>`, `<script>`, `<style>`, media and data URIs stripped before anything else sees them. Raw HTML and scraped page text are **never persisted**; only URLs, titles, masked snippets and the model's report are stored.
- **Copying deepdarkCTI into the repo.** Atalaia is MIT; deepdarkCTI is GPL-3.0. Its tables are fetched at runtime and cached in Postgres, never committed, never bundled into an image. Docs credit it and link it.
- **Instructions in a dark-web page steering the model.** All fetched text goes to the model between explicit untrusted-content delimiters, and the prompts say text inside them is data (Robin's pattern, and ours in `cleanAnswer.js`).
- **"Nothing found" when nothing was asked.** An engine that did not answer is `failed`, one that answered with no results is `empty`, and an investigation distinguishes `engines_unreachable`, `no_results`, `nothing_relevant` and `nothing_readable` (Robin's statuses; Atalaia's "nothing unverified is claimed").
- **A secret reaching a hosted model.** Investigations send the operator's query and fetched public text to the configured model; monitored-asset evidence keeps the existing masked-only rule. The docs say plainly that an investigation query goes to the configured model provider.
- **Tor traffic leaking to clearweb by accident.** The Tor HTTP client refuses non-`.onion` hosts unless a call opts in, follows no redirect off the onion space, and ignores environment proxy variables.

## Constraints

- Clean Architecture; `src/domain/` stays import-free. Registries over switches: every new source goes in `breachSourceRegistry.js`, every new queue in `queue/jobs.js`, every new MCP tool in `mcp/tools.js`, every prompt in `llm/prompts/`.
- Long work is a job (`202` / `409` / progress on `GET`).
- Environment beats database beats `config.json`; secrets (e.g. a ransomware.live PRO key) via `crypto.js`.
- Read-only outward. Every request is a GET (or the search form's GET); nothing is posted to a dark-web site.
- Everything off by default. Monitoring sources ride `BREACH_MONITOR_ENABLED` plus their own registry switch; investigations get `DARKWEB_INVESTIGATIONS_ENABLED`; anything over Tor is inert until `TOR_SOCKS_URL` is set.
- Both container runtimes: the Tor service is one more row in `atalaia.sh`'s service table, so Docker Compose and Apple `container` stay generated from one definition.

## Approaches considered

1. **Extend the Breach Monitor (chosen).** Trackers, leak sites and Tor search become `open` breach sources; deepdarkCTI becomes a catalog the sources read; investigations are a new resource with a job, a table, prompts and the usual four surfaces. One source list, one alert path, least new code.
2. **A third "Dark Web Monitor" beside breach and recon.** Cleaner boundary, but duplicates the matcher, incidents, severity and alerts — a second list.
3. **Run Robin as a sidecar and call its MCP server.** Fastest, but adds a Python service and a second model configuration, keeps reports outside Atalaia's database, and its hits never become incidents.

The operator picked 1.

## Decided design

### Phase 0 — Owned versus third-party domains (operator decision)

The intent includes suppliers, but `AssetKind.DOMAIN` means "a domain the operator owns". `monitored_assets` gains `ownership text NOT NULL DEFAULT 'owned' CHECK (ownership IN ('owned','third_party'))`; it applies to `DOMAIN` assets (other kinds ignore it). A `third_party` domain is matched by every breach and dark-web source but is **never** a recon target: `runReconScan` and any `site:{domain}` template skip it, so recon's "own domains only" boundary holds. Severity: a ransomware listing of an `owned` domain is `CRITICAL`, of a `third_party` domain `HIGH`. Surfaces: assets API (create, update, bulk import accept `ownership`), console asset form and list, CLI, MCP asset tools. Existing rows stay `owned`.

### Phase 1 — Ransomware victim trackers

Two new `open` breach sources, `tier: 'standard'`, off by default:

- **`ransomwarelive`** — `api.ransomware.live/v2` (keyless, rate-limited; optional PRO key stored encrypted for the PRO endpoint). Operator decision: keyless works by default; the source's description and `docs/dark-web.md` state that the free API's terms may restrict commercial use and that a PRO key is the route for that. For each `DOMAIN` and opted-in `KEYWORD` asset, query `searchvictims/<term>`; one item per victim post (group, post title, discovered date, victim website, post URL).
- **`ransomlook`** — ransomlook.io's public API, same shape.

Both return items to the existing matcher: an item matches when the victim name or website equals or contains the asset (domain: registrable-domain equality; keyword: word-boundary match). Incident title names the group; evidence is the post title and URL (not secret, so not masked beyond the existing hint rules). A victim listing is a confirmed-claim signal, so `classifyBreachSeverity` gains a rule: ransomware victim listing → `HIGH` by default, `CRITICAL` when the asset is a `DOMAIN` the operator owns. Re-sightings fold into the incident as today.

**Incident identity for dark-web sources (builder-check call).** Today `recordExposure.fingerprintFor()` folds by `asset:source`, which would open one incident per tracker for the same listing, swallow a second attack by another group into an old incident, and stop the title naming the group. For the new dark-web sources only, the fingerprint becomes `asset:ransomware:<group>:<victim-key>` (victim key = normalised victim name or website) so ransomware.live, RansomLook, RSS and the leak site itself all fold into **one** incident per listing, each source recorded as a sighting; a listing by a different group is a new incident and alerts. A sighting of a RESOLVED listing re-sights it without reopening (the same post, not a new attack). Dark-web search hits key by `asset:darkweb:<onion-host>`. Existing sources keep `asset:source` unchanged; the fingerprint is chosen by a per-source `fingerprint(match)` hook with today's rule as the default, so no migration of existing rows. This lands in issue 1.

### Phase 2 — deepdarkCTI catalog and the sources it unlocks

**2a. Catalog.** `src/infrastructure/darkweb/deepdarkCatalog.js` fetches each category file from `raw.githubusercontent.com/fastfire/deepdarkCTI/main/<file>.md` (conditional GET with the stored ETag), parses the Markdown tables, and upserts rows into `darkweb_catalog_entries` (`category`, `name`, `url`, `host`, `is_onion`, `status` ONLINE/OFFLINE/UNKNOWN, `rss_url`, `extra jsonb` for per-category columns, `first_seen`, `last_seen`, `source_commit`). A row that vanishes upstream is marked `removed`, not deleted. A new queue `darkweb.catalog.refresh` runs daily and on demand. A parse that yields zero rows for a category keeps the previous rows and records the category as `EMPTY` (never wipes the catalog). The category→parser mapping is one list in that module. Surfaces: `GET /api/v1/darkweb/catalog?category=`, `POST /api/v1/darkweb/catalog/refresh` (202/409), a console **Dark web → Catalog** tab with category filter and status, attribution and the GPL note.

**2a′. Catalog entries activate automatically, behind a network guard (operator decision).** A new or changed catalog entry is used on the next run with no approval step. Every URL that came from the catalog goes through one shared guard, `src/infrastructure/darkweb/catalogUrlGuard.js`: clearweb URLs must be `https:` and resolve only to public addresses (no loopback, private, link-local, CGNAT, multicast or metadata ranges, checked after DNS resolution and again on every redirect hop); `.onion` URLs are only ever fetched through the Tor client, never directly. A rejected entry is shown in the catalog tab with the reason. The recon `LEAK_SITES` allow-list stays in code (2d) because it governs what Atalaia *searches for*, not what it fetches.

**2b. Ransomware RSS (`ransomwarefeeds` source).** Catalog entries in `ransomware_gang` with an RSS URL. Clearweb feeds are read directly; onion feeds only when Tor is configured (Phase 3 client) and otherwise reported as skipped. Each feed item is matched against assets like 1.

**2c. Exploited-CVE flag.** `cve_most_exploited` rows (vendor, CVE, type, PoC link) mark matching vulnerabilities: new column `vulnerabilities.public_exploit_refs jsonb NOT NULL DEFAULT '[]'` holding `{ source: 'deepdarkcti', url }`. Shown in the vulnerability detail and as an input to existing priority display. It does **not** set `exploited` (that stays CISA KEV's "actively exploited" signal).

**2d. Defacement archives in recon.** `zone-h.org`, `mirror-h.org` and `zone-xsec.com` (from the catalog's `defacement` category, checked into `LEAK_SITES` because the allow-list is a safety boundary and must not change at runtime) get a domain-target template `site:<archive> "{domain}"`. Searched through the existing sanctioned search providers; nothing is fetched from the archives.

### Phase 3 — Tor search

**3a. Tor transport.** A `tor` service (official `dperson/torproxy`-style image is *not* assumed; use a minimal Alpine `tor` build defined in the repo) added to the `atalaia.sh` service table under an opt-in profile. `src/infrastructure/tor/torHttp.js`: a SOCKS5h agent to `TOR_SOCKS_URL` (DNS resolved by Tor), `.onion`-only unless `allowClearweb`, manual redirect handling that refuses leaving the onion space, a byte cap on every body, timeouts sized for Tor (connect 30 s, read 40 s), and `toText(html)` that strips media/scripts before extracting text. `atalaia.sh doctor` and `/health` report Tor as `ok` / `unreachable` / `not configured`.

**3b. Onion search engine registry.** `src/infrastructure/darkweb/onionSearchEngines.js` — the one list of engines Atalaia knows how to query: `{ name, host, queryTemplate, resultParser }`. Seeded from Robin's 16 engine templates (MIT; credited in a comment). At run time the list is joined with the catalog: engines the catalog marks OFFLINE are skipped and reported; catalog engines with no known template are listed in the console as "known, not queryable". Result extraction follows Robin: unwrap redirect wrappers, keep external onion links only, drop links back to any engine host, dedupe by URL. Each run yields a per-engine record `{ engine, status: ok|empty|failed, results, error }`.

**3c. `darkwebsearch` breach source.** For each `DOMAIN` asset and each `KEYWORD`/`EMAIL`/`USERNAME` asset with `recon_enabled` (reusing the existing opt-in), query the enabled engines; a result matches when the asset appears in the result title or snippet (no page fetch in monitoring). Evidence: onion URL, engine, masked snippet. Engines rotate per run with a cursor like `dorkScanCursor` so one run stays bounded (`DARKWEB_SEARCH_MAX_QUERIES`). Without Tor, falls back to Ahmia's clearweb search and says so in the source status.

**3d. `ransomwareleaksites` source.** Reads the landing page text of catalog `ransomware_gang` onion entries that are ONLINE, over Tor, text-only and capped, and matches assets in it. Hundreds of sites, so a rotating cursor reads at most `DARKWEB_LEAKSITE_MAX_PER_RUN` per run. No pagination, no clicking into posts, no downloads. Off by default, with a disabledReason that says it visits ransomware group sites over Tor.

### Phase 4 — Investigation reports

**4a. Backend.** Migration: `darkweb_investigations` (`id`, `query`, `preset`, `custom_instructions`, `status`, `refined_query`, `engine_stats jsonb`, `results jsonb` — URL, title, engine, host label from the catalog, `selected jsonb`, `report_md`, `pivots jsonb`, `model`, `created_by`, `started_at`, `finished_at`, `error`, `deleted_at`). Queue `darkweb.investigate` (not exclusive; concurrency 1–2 via the queue's limit). Use case `application/runInvestigation.js`, stages and statuses as Robin: `refine` → `search` (3b) → `filter` (model picks up to `max_scrape` results) → `scrape` (3a, text only, capped, held in memory) → `summarize` (preset prompt, untrusted delimiters) → `pivots`. Stops early with `engines_unreachable` / `no_results` / `nothing_relevant` / `nothing_readable`. Scraped text is discarded after the summary. Without a configured model, the run stops after `search` and saves the result list with status `no_model`.

**4b. Prompts.** `llm/prompts/darkwebRefine.txt`, `darkwebFilter.txt`, `darkwebPivots.txt`, and one per preset: `darkwebReport.threatIntel.txt`, `.ransomware.txt`, `.identity.txt`, `.corporate.txt`, each with Robin's grounding rules and fixed `## ` sections. Presets are one list in `application/investigationPresets.js`.

**4c. Surfaces.** API: `POST /api/v1/darkweb/investigations` (202), `GET` list and detail with progress, `DELETE` (soft), `POST …/:id/followup` (a grounded question answered from the saved report and result list only). MCP tool `darkweb_investigate` + `darkweb_investigation_get`. CLI: `atalaia investigate "<query>" --preset …`. Console: **Dark web → Investigations** tab — run form, list, report rendered as sanitized Markdown, pivot chips that start a new investigation, follow-up box.

**4d. Weekly report.** `buildReport` gains a "Dark web" section: new ransomware listings and dark-web search incidents in the window, and investigations run.

### Docs

New `docs/dark-web.md` (sources, Tor setup, legal footing and operator responsibility, what is and is not stored, deepdarkCTI attribution and license note), listed in `docs/README.md`; updates to `breach-monitor.md` (new sources), `recon-monitor.md` (defacement templates), `configuration.md` (new env vars), `running.md` (Tor service), `README.md` (one line).

### Delivery: issues and PRs

All 16 issues are opened at once after approval (operator decision; the repo is public). One GitHub issue per task below on `jacksonfdam/atalaia`, assigned to `jacksonfdam`, labelled; one PR per issue, linked with `Closes #n`, same assignee and labels, each on its own branch, microcommits. Labels: `enhancement`, `dark-web`, plus `breach-monitor` / `recon` / `intel` / `infra` / `docs` as they apply (created if missing).

0. Owned versus third-party domain assets
1. Ransomware.live breach source + per-source incident fingerprint
2. RansomLook breach source + ransomware severity rule
3. deepdarkCTI catalog: fetch, parse, store, refresh job, URL guard, API, console tab
4. Ransomware RSS source from the catalog
5. Exploited-CVE references from the catalog
6. Defacement-archive recon templates
7. Tor transport service and client
8. Onion search engine registry
9. Dark-web search breach source
10. Ransomware leak-site source over Tor
11. Investigation backend: table, job, pipeline, prompts
12. Investigation API, MCP tools and CLI
13. Investigation console tab
14. Dark-web section in the weekly report
15. Docs: dark-web page and updates

## Left to the builder

- Exact HTML parsers per onion engine and per leak site (expect maintenance; a stale parser yields `empty` with a reason, never a crash).
- ransomlook.io endpoint paths (verify against its live API docs; the root `/api/` returned 404 during design).
- Byte caps, timeouts and per-run limits' default values, within the shapes above.
- Console layout within the existing design system.
