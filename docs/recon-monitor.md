# Recon Monitor

The Breach Monitor asks "has any of our data leaked?". The Recon Monitor asks the question one step earlier: "what of ours is already indexed and findable?". It takes the Google Hacking Database tradition — the `filetype:`, `inurl:`, `intitle:` queries that surface exposed `.env` files, open directory listings, login portals and error pages — and turns it into a monitored, scheduled capability pointed at the domains you own.

It runs in two modes, and both ship:

- **Passive (checklist)** — on by default, outbound-free. It scopes every catalog dork to a domain you give it and renders a ready-to-click Google search URL. Your browser does the searching; Atalaia only builds the links. There is no key, no provider, and nothing leaves the box.
- **Active (scan)** — opt-in, off until you add a provider key. It runs the enabled dorks against a configured search API (SerpAPI, Bing, Google CSE) for every monitored domain, records what comes back as findings, and alerts on genuinely new exposures.

The feature flag is `RECON_MONITOR_ENABLED` (default **on** — the passive checklist is safe). The active scan has its own switch, `RECON_SCAN_ENABLED` (default **off**). While the feature is off every `/recon-monitor/*` route answers `403 feature_disabled`.

## What it does not do

The Recon Monitor **does not** scrape Google directly, solve CAPTCHAs, rotate proxies, or drive a headless browser against a search engine's bot detection. Scraped Google results are against Google's terms and trip its automation defences; Atalaia does not build that. Active mode goes through **sanctioned search APIs** only — the provider runs the query under its own terms and quota, and Atalaia queries that API for your domains. Passive mode does not query anything at all: it hands you a URL to open yourself.

Active mode also **never queries a domain you have not added as an asset**. Every dork is scoped to a monitored domain with an appended `site:<domain>`, and a catalog dork that pins its own foreign `site:` is skipped rather than run — you cannot aim the scanner at someone else's property.

## The dork catalog

A dork is one query template with a category. The catalog ships as a bundled snapshot (`src/infrastructure/recon/catalogData/seed.json`) and is imported idempotently:

```bash
curl -X POST -H "X-API-Key: $API_KEY" http://localhost:3000/api/v1/recon-monitor/catalog/refresh
# → { "imported": 16, "total": 16 }
```

Re-importing never clobbers your enable/disable choices: the upsert touches the template text, never the `enabled` flag. Categories group the catalog the way the Google Hacking Database does:

| Category | What it surfaces |
|----------|------------------|
| `FILES_JUICY_INFO` / `FILES_PASSWORDS` | exposed config, backups, credential files |
| `SENSITIVE_DIRECTORIES` | open directory listings |
| `LOGIN_PORTALS` | admin and login pages |
| `WEB_SERVER_DETECTION` | server banners and default pages |
| `ERROR_MESSAGES` | stack traces and SQL errors |
| `VULNERABLE_FILES` / `ADVISORIES_VULNS` | known-risky files and version strings |
| `NETWORK_VULN_DATA` / `FOOTHOLDS` / `ONLINE_DEVICES` | infrastructure and device exposure |

## The passive checklist

Give it a domain and it returns the enabled dorks, scoped and grouped, each with a Google search URL to open by hand. Because it is outbound-free it accepts any domain you type:

```bash
curl -H "X-API-Key: $API_KEY" \
  "http://localhost:3000/api/v1/recon-monitor/checklist?domain=example.com"
```

A dork that pins a foreign `site:` comes back `skipped` with a reason instead of a link.

## The active scan

Active mode needs at least one **search provider** with a key. All three ship off:

| Provider | Fidelity | Why it matters |
|----------|----------|----------------|
| SerpAPI | `high` | proxies real Google, so dork operators run intact — findings are `match` |
| Bing | `medium` | runs most operators |
| Google CSE | `low` | cheap but drops many operators — findings are `unverified` |

Fidelity decides a finding's **verdict**, not its severity. A high-fidelity provider ran the dork faithfully, so an on-domain hit is a confirmed `match`; a low-fidelity provider ran it degraded, so the hit is surfaced as `unverified` with a reason and never counted as confirmed. Store a key over the API (write-only — only a masked hint is ever returned):

```bash
curl -X PUT -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"apiKey":"<serpapi-key>"}' \
  http://localhost:3000/api/v1/recon-monitor/providers/serpapi
```

A key pinned by an environment variable (`SERPAPI_API_KEY`, `BING_API_KEY`, `GOOGLECSE_API_KEY`) makes the console field read-only and a write returns `409`, the same guard the rest of Atalaia uses. Google CSE needs its search-engine id (`cx`) alongside the key; it is carried in the provider's base-URL field.

Run a scan — detached, like every long job:

```bash
curl -X POST -H "X-API-Key: $API_KEY" http://localhost:3000/api/v1/recon-monitor/scan
# → 202 { "accepted": true, "jobId": "..." }   (409 if one is already running)
```

One scan runs at a time (`exclusive` queue policy), so two never spend the metered search quota twice. A scan walks templates **least-recently-scanned first** under the `RECON_MAX_QUERIES_PER_RUN` budget, stamping each as it goes — so coverage rotates across runs instead of always starting at the top of the catalog. The nightly cadence is `RECON_SCAN_CRON` (default every 12 hours), armed only while the scan switch is on.

## Findings

Matching obeys Atalaia's rule — **nothing unverified is claimed**. A result is recorded only when its host is the monitored domain or a subdomain of it; an off-domain row (which a widened low-fidelity query can return) is dropped. Each finding carries the lifecycle directly — `OPEN → ACKNOWLEDGED → RESOLVED` — on the `(asset, template, url)` that identifies it.

A result snippet can contain a credential, so it is **encrypted at rest** (`crypto.js`, AES-256-GCM) and only a masked hint is ever listed, logged or alerted. The raw snippet is returned only through a deliberate reveal call. A re-sighting of the same exposure upserts `observed_at` and leaves your status untouched — a `RESOLVED` finding reappearing in a later scan does **not** reopen, and never re-alerts. An alert fires once, on a genuinely new exposure at or above `RECON_NOTIFY_MIN_SEVERITY` (default `HIGH`), across the same channels the vulnerability and breach pipelines use.

Severity comes from the category of exposure: an exposed credential file is `CRITICAL`, a stack trace or risky file `HIGH`, a login portal or open directory `MEDIUM`, a server banner `LOW`.

## MCP tools

Agents at `/mcp` get four recon tools: `recon_list_dorks`, `recon_checklist` (outbound-free), `recon_list_findings` (masked — the raw snippet is never returned over MCP), and `recon_scan` (queues a scan).

## Configuration

| Variable | Default | What it does |
|----------|---------|--------------|
| `RECON_MONITOR_ENABLED` | `true` | the feature flag; off → every route `403` |
| `RECON_SCAN_ENABLED` | `false` | arms the active scan schedule |
| `RECON_SCAN_CRON` | `0 */12 * * *` | active scan cadence |
| `RECON_MAX_QUERIES_PER_RUN` | `200` | per-run query budget (the rotation cursor) |
| `RECON_NOTIFY_MIN_SEVERITY` | `HIGH` | lowest severity a new exposure alerts on |
| `SERPAPI_API_KEY` / `BING_API_KEY` / `GOOGLECSE_API_KEY` | — | pin a provider key (makes the console field read-only) |
