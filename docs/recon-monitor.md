# Recon Monitor

The Breach Monitor asks "has any of our data leaked?". The Recon Monitor asks the question one step earlier: "what of ours is already indexed and findable?". It takes the Google Hacking Database tradition — the `filetype:`, `inurl:`, `intitle:` queries that surface exposed `.env` files, open directory listings, login portals and error pages — and turns it into a monitored, scheduled capability pointed at the domains you own.

It runs in two modes, and both ship:

- **Passive (checklist)** — on by default, outbound-free. It scopes every catalog dork to a domain you give it and renders a ready-to-click Google search URL. Your browser does the searching; Atalaia only builds the links. There is no key, no provider, and nothing leaves the box.
- **Active (scan)** — opt-in, off until you add a provider key. It runs the enabled dorks against a configured search API (SerpAPI, Bing, Google CSE) for every monitored domain, records what comes back as findings, and alerts on genuinely new exposures.

A third, **attack surface**, is opt-in too (`RECON_SURFACE_ENABLED`, default **off**): it reads what public, passive sources already say about your owned domains — subdomains and certificates from Certificate Transparency logs, and, if you turn those sources on, the open ports and services Shodan has already seen and each domain's registration (RDAP) — and records what changed since the last run. See [Attack surface](#attack-surface).

A fourth, **checks**, is opt-in as well (`RECON_CHECKS_ENABLED`, default **off**): it looks for subdomains that could be taken over and for gaps in SPF, DMARC and DKIM, and clears a finding when a later run proves it fixed. See [Checks](#checks).

The feature flag is `RECON_MONITOR_ENABLED` (default **on** — the passive checklist is safe). The active scan has its own switch, `RECON_SCAN_ENABLED` (default **off**). While the feature is off every `/recon-monitor/*` route answers `403 feature_disabled`.

## What it does not do

The Recon Monitor **does not** scrape Google directly, solve CAPTCHAs, rotate proxies, or drive a headless browser against a search engine's bot detection. Scraped Google results are against Google's terms and trip its automation defences; Atalaia does not build that. Active mode goes through **sanctioned search APIs** only — the provider runs the query under its own terms and quota, and Atalaia queries that API for your domains. Passive mode does not query anything at all: it hands you a URL to open yourself.

Active mode **never aims a query at someone else's property**. Every catalog dork is scoped to a monitored domain with an appended `site:<domain>`, and a catalog dork that pins its own foreign `site:` is skipped rather than run. The one exception is deliberate and narrow: a **term** template (below) may pin a site from a fixed list of leak and paste sites shipped with the code (`src/infrastructure/recon/leakSites.js`), and it only ever carries your own keywords, emails or usernames that you opted in. That searches the search engine's index of those sites for your terms; nothing is fetched from the sites themselves. A term template that pins any other host is skipped.

## The dork catalog

A dork is one query template with a category. The catalog ships as a bundled snapshot (`src/infrastructure/recon/catalogData/seed.json`) and is imported idempotently:

```bash
curl -X POST -H "X-API-Key: $API_KEY" http://localhost:3000/api/v1/recon-monitor/catalog/refresh
# → { "imported": 43, "total": 43 }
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
| `BACKUPS` | `.bak`, `.old`, `.swp` and archive leftovers |
| `CONFIGURATION` | ini, yaml, compose and `.htpasswd` files holding secrets |
| `LOGS_DEBUG` | application and server logs reachable by URL |
| `DOCUMENTS` | internal documents and spreadsheets that are indexed |
| `SOURCE_CONTROL` | exposed `.git`, `.svn` and `.hg` metadata |
| `CLOUD_STORAGE` | public buckets and pages that point at them |

Severity follows the category: `BACKUPS`, `CONFIGURATION` and `SOURCE_CONTROL` are `CRITICAL`, `LOGS_DEBUG` and `CLOUD_STORAGE` `HIGH`, `DOCUMENTS` `MEDIUM`.

### Remediation

Every bundled dork carries a **remediation**: what to do about the exposure it finds, in a sentence or two. It is shown under each checklist item and catalog row ("How to fix"), on the finding's detail panel, as a `Fix:` line in the alert, and as `remediation` on the API and MCP responses. A finding reads it from its template when it is shown, so improving the text improves every open finding. A dork you add by hand may leave it empty.

## The passive checklist

Give it one domain or a whole list and it returns the enabled dorks, scoped and grouped per domain, each with a Google search URL to open by hand. Because it is outbound-free it accepts any domains you type. Paste them one per line or comma separated; URLs, `*.` wildcards, ports and paths are reduced to the host, duplicates collapse, and anything that is not a hostname comes back in `invalid` instead of being dropped (at most 100 per call):

```bash
curl -X POST -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"domains": "example.com\nexample.org"}' \
  "http://localhost:3000/api/v1/recon-monitor/checklist"
# or, for one domain:  GET /recon-monitor/checklist?domain=example.com
```

A dork that pins a foreign `site:` comes back `skipped` with a reason instead of a link.

### Matched to your stack

A dork tagged for a technology (`jenkins`, `wordpress`, `phpmyadmin`, `phpinfo`, `apache`, `laravel`, `swagger`, `camera`, `iot`) is only listed when that technology is in what you ship. The stack is read from the imported repositories — languages, topics, dependency ecosystems, package and image names — and falls back to `config/technologies.json`, the same order the vulnerability filter uses. Dorks tagged only for a kind of exposure (`secrets`, `backup`, `listing`…) apply to any site and are always listed. With no repositories and no config the checklist cannot tell, so it lists everything and says so.

Nothing is hidden silently: the response's `stack.omitted` lists each dork left out with the reason, and `all=true` (`"all": true` on POST) returns the whole catalog. The active scan applies the same filter, so no query budget is spent on technology you do not run. The match table is `STACK_TAGS` in `src/application/reconStackRelevance.js`; a new technology-specific dork is supported by adding its tag there.

The catalog carries the verdict on every template (`relevant`, `relevanceReason`), and both the Catalog and the Builder's Dork library have an **Only my stack** filter.

## Advanced Dork Builder

The console carries an **Advanced Dork Builder** (Recon → Builder) for composing a one-off Google query by hand, outside the catalog. It assembles the query from labelled operator fields — `site`, free terms, an exact `"phrase"`, `filetype`, `intitle`, `inurl`, `intext`, an `exclude` term, and `after`/`before` dates — in the narrowing order Google recommends: scope first, then shape, then content, then subtraction, then dates. Values that contain spaces are quoted automatically.

It is **outbound-free, like the rest of the Recon Monitor**: the query is built entirely in the browser and nothing is sent anywhere until the operator clicks **Run on Google** and runs it themselves. Each operator carries a status badge taken from Google's own position — only six operators are `DOCUMENTED`; most of the rest work today but are `UNDOCUMENTED` and may be removed without notice, and a few are `UNRELIABLE`, `DEGRADED` or `RETIRED` — so you know what you are relying on. An **Operator reference** table on the same page lists all 22 operators with their state, including the retired ones (`cache:`, `link:`, `+term`) the builder deliberately has no field for. Besides the operators above, the builder offers `ext:` and a comma-separated **a OR b** field that is parenthesised for you.

### The dork linter

Dorks pasted from a blog or a cheat sheet often use syntax Google no longer honours, and Google does not say so: the search simply returns less than you meant, or nothing. The builder lints a query and says what it can see.

- **Paste a query** (top of the Builder page) lints what you paste as you type, marks each problem in the text, and offers **Apply fix** where the repair is mechanical (removing the space in `site: example.com`, `or` to `OR`, `after:2020/1/1` to `after:2020-01-01`, a misspelt operator name). **Load into builder** then parses the query into the fields.
- The query the builder assembles is linted too, under the preview. That list is read-only: the fix is to change the field.
- **Dork library → Load** parses the dork into the fields the same way and shows a **Found in what you loaded** list about the dork as it was written, not about the rebuilt query.

Loading **never rewrites** what you pasted. A value goes into a field only when the builder would write that same text back; anything else (a repeated operator, `-site:x`, a negated group `-(a OR b)`, an `allintitle:`, a group that is not a plain `(a OR b)` list or sits beside an `OR`, `*`, `AROUND(n)`; a query with an unclosed quote is kept whole) stays in the free-text terms exactly as written, and the page lists what was kept and why. The builder writes fields in its own order, so the loaded query can read differently from the pasted one; the page says so. The one rewrite is a `filetype:` outside the field's list, which moves to `ext:` (an alias).

Each finding is `certain` (Google ignores the construct) or `likely` (it changes what the query means). The rules, each one tied to a source (Google's search help, or the operator tracker the status badges come from):

| Rule | Flags | Certainty |
|------|-------|-----------|
| `retired-operator` | `cache:`, `link:`, `+term` | certain |
| `degraded-operator` | `info:`, `related:` | likely |
| `unknown-operator` | a near miss of a tracked operator (`intite:admin`), with a did-you-mean; other unfamiliar keywords are left alone, since some (`imagesize:`, `src:`) are real operators elsewhere in Google | likely |
| `all-operator-mixed` | `allintitle:` and friends beside other operators | likely |
| `space-after-colon` | `site: example.com` | likely |
| `lowercase-or` | `or` where `OR` was meant | likely |
| `unquoted-multiword-value` | `intitle:index of` (only before a function word, so `inurl:admin password` is left alone) | likely |
| `bad-date` | `after:`/`before:` values other than a year, `YYYY-MM-DD` or `YYYY/MM/DD` | likely |

The linter deliberately says nothing about constructs it cannot source. Two `site:` operators, `filetype:.pdf`, a space after a minus, a capital `AND`, and unbalanced quotes or parentheses are not flagged, because neither Google's pages nor the tracker state that they fail, and `site:https://…` is documented as working. A clean result reads "No known problem found" and says it is not a promise the search returns results. The linter knows **Google syntax only**, and shows the month its rules were last reviewed. It runs entirely in the browser: nothing you paste is sent anywhere.

## The active scan

The scan only ever targets your own domains. A `DOMAIN` asset marked `third_party` (a supplier's, see [Monitored assets](breach-monitor.md#monitored-assets)) is skipped: it is watched by the breach and dark-web sources, never searched here.

Active mode needs at least one **search provider** with a key. All three ship off:

| Provider | Fidelity | Why it matters |
|----------|----------|----------------|
| SerpAPI | `high` | proxies real Google, so dork operators run intact — findings are `match` |
| Bing | `medium` | runs most operators |
| Google CSE | `low` | cheap but drops many operators — findings are `unverified` |

Fidelity decides a finding's **verdict**, not its severity. A high-fidelity provider ran the dork faithfully, so an on-domain hit is a confirmed `match`; a low-fidelity provider ran it degraded, so the hit is surfaced as `unverified` with a reason and never counted as confirmed. A key is write-only over the API — only a masked hint is ever returned.

A key pinned by an environment variable (`SERPAPI_API_KEY`, `BING_API_KEY`, `GOOGLECSE_API_KEY`) makes the console field read-only and a write returns `409`, the same guard the rest of Atalaia uses. Google CSE needs its search-engine id (`cx`) alongside the key; it is carried in the provider's base-URL field.

### Where to get a provider key

You only need one provider for active mode; SerpAPI is the simplest high-fidelity choice.

**SerpAPI** (`serpapi`, high fidelity)
1. Sign up at <https://serpapi.com/users/sign_up>.
2. Open the dashboard at <https://serpapi.com/manage-api-key> and copy **Your Private API Key**.
3. Store it as the provider's `apiKey`. The free plan allows 100 searches/month; paid plans lift the quota.

**Google Custom Search** (`googlecse`, low fidelity — needs two values: an API key *and* a `cx`)
1. In the [Google Cloud console](https://console.cloud.google.com/), pick or create a project and enable the **Custom Search API** (<https://console.cloud.google.com/apis/library/customsearch.googleapis.com>).
2. Under **APIs & Services → Credentials**, create an **API key** — that is the `apiKey`.
3. Create a search engine at the [Programmable Search Engine control panel](https://programmablesearchengine.google.com/controlpanel/create), turn on **Search the entire web**, and copy its **Search engine ID** — that is the `cx`.
4. Store the `apiKey`, and put the `cx` in the provider's **base-URL** field (over the API, send `cx` as `baseUrl`). Free tier is 100 queries/day, then metered.

**Bing Web Search** (`bing`, medium fidelity) — **retired.** Microsoft decommissioned the Bing Search APIs (Web and Custom Search v7) on **2025-08-11**, and new keys can no longer be created; the connector stays for anyone who still holds a pre-retirement Azure *Bing Search v7* resource key, or who points `baseUrl` at a drop-in gateway that exposes the `/v7.0/search` shape. For a fresh setup, use SerpAPI or Google CSE instead.

Store a provider key with a `PUT` (the Google CSE `cx` rides in `baseUrl`):

```bash
# SerpAPI
curl -X PUT -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"apiKey":"<serpapi-key>"}' \
  http://localhost:3000/api/v1/recon-monitor/providers/serpapi

# Google CSE — key plus cx
curl -X PUT -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"apiKey":"<google-api-key>","baseUrl":"<cx>"}' \
  http://localhost:3000/api/v1/recon-monitor/providers/googlecse
```

Run a scan — detached, like every long job:

```bash
curl -X POST -H "X-API-Key: $API_KEY" http://localhost:3000/api/v1/recon-monitor/scan
# → 202 { "accepted": true, "jobId": "..." }   (409 if one is already running)
```

One scan runs at a time (`exclusive` queue policy), so two never spend the metered search quota twice. A scan works in **units** — a template against one domain, one opted-in term, or one (domain, term) pair — and walks them **least-recently-scanned first** under the `RECON_MAX_QUERIES_PER_RUN` budget (each unit costs one query per enabled provider), stamping each one it takes. Coverage rotates across runs, so a watchlist with hundreds of terms is covered over several scans instead of the same few running every time. The nightly cadence is `RECON_SCAN_CRON` (default every 12 hours), armed only while the scan switch is on.

## Watched terms

Domains are always recon targets. Keywords, emails and usernames on the watchlist are searched too, but only the ones you **opt in** — the *Search in recon* toggle on the assets page, or `reconEnabled: true` on `POST /api/v1/breach-monitor/assets` and `/assets/bulk` (it applies to the keyword, email and username entries in a pasted list). New keywords default to on in the console; emails and usernames default to off, because they name people and every opted-in term is sent to your search provider. Email patterns, hashes and IP addresses never are.

Opted-in terms are searched two ways, both as one quoted phrase:

- **On leak sites** — `site:pastebin.com "acme-internal"`, and the same for each host on the leak-site list (paste sites, GitHub, GitLab, Trello, public Google Docs and Drive, S3, Notion).
- **Inside your own domains** — `site:acme.com "a@acme.com"`, for every monitored domain and every opted-in term.

These templates ship as the `leak-sites` source in the catalog (category `LEAKED_DATA`, severity `HIGH`), so you can browse and switch them off like any other. They are active-mode only and do not appear in the passive checklist.

A term hit is recorded only when it is on the host the query was aimed at, and it is a `match` only when a high-fidelity provider returned it **and** the term is visible in the result's title or snippet; otherwise it is `unverified` with a reason.

## Defacement archives

Three domain templates (source `defacement`, category `NETWORK_VULN_DATA`, severity `HIGH`) look your own domains up on archives of defaced websites: `site:zone-h.org "acme.com"`, and the same on `mirror-h.org` and `zone-xsec.com`. A hit means a page on the domain was recorded as defaced at some point; check whether it is current and how it happened. They appear in the passive checklist and run in the active scan like any domain template. Only these archive hosts may be pinned next to `{domain}`, and only domains marked owned are ever filled in, so a supplier's domain is never looked up.

## Findings

Matching obeys Atalaia's rule — **nothing unverified is claimed**. A result is recorded only when its host is the monitored domain or a subdomain of it; an off-domain row (which a widened low-fidelity query can return) is dropped. Each finding carries the lifecycle directly — `OPEN → ACKNOWLEDGED → RESOLVED` — on the `(asset, template, url)` that identifies it.

A result snippet can contain a credential, so it is **encrypted at rest** (`crypto.js`, AES-256-GCM) and only a masked hint is ever listed, logged or alerted. The raw snippet is returned only through a deliberate reveal call. A re-sighting of the same exposure upserts `observed_at` and leaves your status untouched — a `RESOLVED` finding reappearing in a later scan does **not** reopen, and never re-alerts. An alert fires once, on a genuinely new exposure at or above `RECON_NOTIFY_MIN_SEVERITY` (default `HIGH`), across the same channels the vulnerability and breach pipelines use.

In the console, **Recon** opens on the findings grouped by domain, worst first, with each domain's page listing its open findings beside the chosen one (finding, evidence with the deliberate reveal, how to fix, AI assessment) and when its alert went out (`notifiedAt`, null below the threshold). With the Breach Monitor on, the page also lists the domains that came back clean and the third-party domains Recon never searches.

Severity comes from the category of exposure: an exposed credential file is `CRITICAL`, a stack trace, risky file or watched term on a leak site `HIGH`, a login portal or open directory `MEDIUM`, a server banner `LOW`.

Every new finding also gets the configured model's **assessment** — a short summary, the model's own risk opinion and next steps — shown beside the rule severity and added to the alert. It never changes the severity or who is alerted; see [Notifications](notifications.md#ai-assessment-of-breach-and-recon-hits). `POST /api/v1/recon-monitor/findings/:id/assessment` regenerates it (`202`; `409` when no model is ready or assessment is off).

## Attack surface

Off by default: turn it on with `RECON_SURFACE_ENABLED=true` or under **Settings**. It runs on `RECON_SURFACE_CRON` (default daily at 04:00) and on demand (`POST /api/v1/recon-monitor/surface/scan`, `202`; `409` while one runs or while it is off), for every **owned** domain. A third-party domain is never a recon target.

Every source is **passive**: it reads a third party's published data and never sends a packet to your hosts. What each one is told is the domain names you watch, which is why the whole collection is opt-in.

| Source | Reports | Key | Notes |
|--------|---------|-----|-------|
| `crtsh` | subdomains, certificates | none | Searches the public Certificate Transparency logs through crt.sh. Every publicly trusted certificate is logged, so the names on your certificates map your subdomains, and an unexpected new certificate is worth a look. Only unexpired certificates are kept. |
| `certspotter` | subdomains | optional (`CERTSPOTTER_API_KEY`) | Cert Spotter (SSLMate): a second Certificate Transparency search, so a crt.sh outage no longer blinds the subdomain list. **Off by default.** Without a key, SSLMate rate limits the queries; a throttled run stops asking for the rest of that run and is marked `partial`. A domain with more than 10 pages of issuances fails honestly rather than returning a partial list. It reports subdomains only: its certificate serial format has not been checked against crt.sh's, and a mismatch would show every certificate as removed and added on every run. SSLMate's terms of use have not been reviewed: check them before enabling it in a commercial deployment. |
| `internetdb` | ports, services | none | Shodan InternetDB: the open ports, CPEs, tags and known CVEs Shodan's own scans saw on an address, refreshed weekly. **Off by default.** Free for non-commercial use only — a commercial deployment needs a Shodan licence, or the keyed source below. |
| `shodan` | ports, services | `SHODAN_API_KEY` | Shodan's host API under your own plan: each open port with its transport, product and version. **Off by default**; the key is encrypted at rest and never returned. |
| `rdap` | registrar, nameservers, status, expiry | none | The registry's own record of the domain, found through [IANA's RDAP bootstrap file](https://data.iana.org/rdap/dns.json). **Off by default.** See [Registration watch](#registration-watch). |
| `wayback` | archived hostnames and URLs | none | What the Internet Archive's capture index remembers about the domain. **Off by default.** See [In the archive](#in-the-archive). |

The port sources need addresses. Each run resolves the apex and the subdomains Certificate Transparency found (at most 50 names, IPv4) through the system resolver — the same DNS lookup any visitor makes — and asks InternetDB or Shodan about each public address. Private and reserved addresses are dropped before anything is asked. **No packet is ever sent to your hosts**: Atalaia does not port-scan, banner-grab or connect to them; what it reports is what Shodan already saw. Ports and services are only as fresh as Shodan's last scan, and a host Shodan has not scanned reports nothing rather than reading as closed.

Each run is recorded (`GET /recon-monitor/runs?kind=surface`, and `kind=dork` for the active scan, which is recorded the same way), and each item keeps the run it was first and last seen in. An item the sources stop returning is marked removed rather than deleted, and comes back as new if it reappears. Each appearance and disappearance is kept in the change history.

Redundant sources add; they never subtract. Whatever any source found is always recorded, and when two sources report the same item the first in registry order owns it (its details are never merged). A kind has its missing items marked removed only when **every** source that reports it answered for that domain, with data: a source that failed leaves that kind's existing items as they were, so an outage never reads as the surface shrinking, and the run is marked `partial` with the reason. With one source per kind this is the behaviour it always had.

### Registration watch

The `rdap` source records four facts per owned domain as surface items, so the change history covers them: the **registrar** name, each **nameserver**, each **status** flag, and the **expiry** date. It asks the domain's own registry, found through IANA's bootstrap file (cached for 24 hours), and the only thing sent is the domain name. **Contact data is never read, so none is stored**: the registrant, administrative and technical entities of a response are ignored.

The asset must be the registered domain: it is looked up as written, with no public-suffix list and no mapping from a subdomain to its parent. A subdomain, a top-level domain with no RDAP server, or a name the registry has no record of has **no registration data**. That is not an error and the run stays `ok`; the run's `summary.unavailable` lists each domain, source, kind and reason, the console shows it on the domain, and the kind is neither reconciled nor alerted. The same holds when a registry redacts or omits a fact (nameservers, say): that kind is unavailable for the run, and its existing items are left alone. A registry that answers badly (an error, a timeout, an unreachable bootstrap file) fails the source for that domain like any other.

Two events alert, through the same Slack, Teams, Discord and Telegram channels as exposures, for owned domains only:

- **The nameserver set changed.** One alert per domain and run, listing what was added and removed. The first observation of a domain's nameservers is the baseline and never alerts, and an unchanged set never alerts. A changed set is the classic sign of a hijacked domain.
- **The expiry is near.** Once an expiry date is within `RECON_EXPIRY_WARN_DAYS` days (default 30), or already past, it alerts once. A renewal is a new date and arms it again.

What is owed is recorded in the database in the same transaction as the change and cleared only after the alert went out, so a restart between the two neither loses nor repeats it. An alert stays owed while every configured channel fails; with no channel configured it is cleared rather than queued for ever. `RECON_REGISTRATION_ALERTS_ENABLED` (default on) switches the alerts off. While off, a nameserver change is dropped rather than kept, so it cannot fire a month later as if it were current. An expiry warning is sent only when the run that just finished confirmed the date through RDAP, so a stale date (RDAP off, failing or redacting, the domain renewed meanwhile) never alerts. Delivery is at least once: a crash between a successful send and clearing the record repeats the alert.

A source that always fails for a domain (Cert Spotter with more than 10 pages of issuances, or rate limited at the same domain every run) keeps that kind's removals withheld for the domain, and the run stays `partial`, until it recovers or the source is turned off.

| Method | Path | What it does |
|--------|------|--------------|
| `GET` | `/recon-monitor/surface?assetId=&kind=&changed=true` | The surface now; each item says whether the last run added it (`isNew`). `changed=true` keeps only those, and `removed` lists what the last run removed |
| `GET` | `/recon-monitor/surface/changes?assetId=&limit=` | The change history, newest first |
| `GET` `PUT` | `/recon-monitor/surface/sources`, `/surface/sources/:name` | The sources, and `{ enabled }` (and `apiKey` for a source that takes one; `409` when the environment pins it) |
| `GET` `POST` | `/recon-monitor/surface/scan` | Progress / queue a collection |
| `GET` | `/recon-monitor/runs?kind=dork\|surface&limit=` | The latest finished runs |

Surface changes do not alert: they are shown in the console, beside the findings.

### In the archive

The `wayback` source asks the Internet Archive's capture index (`web.archive.org`, the CDX server) what it has captured for an owned domain, and lists two things, always labelled **archived**:

- **Hosts only in the archive** (`archived_host`): hostnames the Archive once captured under the domain that no current subdomain item lists, with the date of their earliest capture. These are takeover candidates worth a look, not findings.
- **Archived URLs worth checking** (`archived_url`): archived URLs whose path matches a sensitive-path rule, grouped by category with the rule's severity hint, the date of the first capture and a link to the first archived copy.

What this does and does not say. An archived item says a host or a file **was once public**. It never says it is still there: Atalaia sends nothing to the host and never fetches an archived copy (the console only builds a link your browser opens). The only request goes to `web.archive.org` and carries the domain name. No key is needed, and the Archive's terms for API clients have not been reviewed, so check them before enabling this in a commercial deployment.

- **Query strings, fragments and credentials are never stored.** Archived URLs often carry tokens and session ids, so a stored URL is rebuilt from a parsed one as `scheme://host/path`; an archived URL with userinfo is dropped whole. Path parameters (`;jsessionid=…`) and anything after an encoded `?` or `#` are cut too, and a URL longer than 1024 characters is dropped. A token that is itself a plain path segment (`/reset/<token>`) cannot be told apart from a path and is stored as archived.
- **The rules come from the dork catalog.** A catalog template is mostly a content query (`intext:`), which cannot be tested against a URL, so a rule uses only the template's URL-visible operators: `ext:`/`filetype:` (the extension of the last path segment, where `/.env` has extension `env`) and `inurl:` (a path substring of four or more characters). Parenthesised `OR` groups are any-of. Rules are therefore broader than their templates: they flag "an archived `.sql` file", not "a `.sql` file containing `INSERT INTO`". A template with nothing URL-visible yields no rule.
- **It never removes and never alerts.** The Archive does not forget, so these kinds are upserted and never reconciled for removal, even when the source fails or answers with nothing. They are listed apart from the live surface: not in the *N new* badge, not in the change history unless asked for (`/surface/changes?archived=true`), and counted in the run summary as `archivedAdded`, not `added`.
- **Capped, and the cap shows.** At most 500 archived URLs are kept per domain (highest severity first), and the query reads a bounded number of pages. When either cap cuts the list the run summary records `truncated` and the console says the list was cut. A later run without the source clears that note.
- **One request per page, spaced out**, with a descriptive `User-Agent`. A `429`, or any error carrying `Retry-After`, stops the source for the run.

After the Recon checks and this source are both merged, the takeover check can take `archived_host` items as extra hosts to evaluate.

**In the console**, the Recon section's **Surface** tab shows one window per owned domain. It opens on *only what changed since the last scan*: subdomains, certificates, ports and services the last run added (marked **New**), what it no longer saw, and recon findings first seen since the last active scan, with *Acknowledge* and *Resolve* in place. Turn the filter off to see everything. A third-party domain is listed as such and never searched. Each domain also gets a **Registration** section (registrar, nameservers, status and the expiry with its days left, highlighted inside the warning window) when the `rdap` source is on. A domain's own page carries **Ports**, **Services**, **Certificates** and **Change history** tabs beside the finding's, so the surface is there even for a domain with no findings. The sources, their switches and the Shodan key are under **Recon → Providers**.

## Checks

Two kinds of finding about the DNS you already publish for your own domains: a **subdomain takeover** (a CNAME that points at something nobody owns, so anyone can claim the name) and **mail security** (an SPF, DMARC or DKIM setup that lets someone send mail as your domain). They are not search hits and not inventory: each is a verdict with a severity, the evidence and a fix, and it clears itself when a later run proves the problem gone.

Off by default: turn it on with `RECON_CHECKS_ENABLED=true` or under **Settings**. It runs on `RECON_CHECKS_CRON` (default daily at 04:30) and on demand (`POST /api/v1/recon-monitor/checks/scan`, `202`; `409` while one is queued or running, or while checks are off), for every **owned** domain. A third-party domain is never checked.

### What a run sends, and where

- **DNS lookups** (CNAME, A, TXT, MX) for your apex domain, `_dmarc.<domain>`, a short list of common DKIM selectors, and the subdomains the [attack surface](#attack-surface) collection already knows (at most 1000 per domain; hosts that still have an open finding are always included, so a finding is cleared by proof, not by a host dropping out of the inventory). Following an SPF record also looks up its include and redirect targets, a CNAME is followed up to 8 hops, and a subdomain's DMARC falls back to its parent's `_dmarc` name. They go to the system resolver, or to the resolvers in `RECON_CHECKS_RESOLVERS` when you pin them; a pinned resolver is told the names being checked. No packet goes to your hosts.
- **At most two HTTP GETs per candidate host** (one per scheme), only when `RECON_TAKEOVER_HTTP_PROBE=true` (default **off**), and only for a subdomain whose CNAME points at a provider that answers "this resource does not exist" instead of failing in DNS (S3, Bitbucket, Help Scout, Surge). It goes to your own subdomain, to a public address only: the name is resolved once, every address must be public (only global unicast IPv6 is accepted, and private, loopback, link-local, metadata, NAT64, 6to4 and Teredo addresses are refused), and the request connects to that validated address, so DNS cannot be rebound in between. HTTPS first, then HTTP when HTTPS did not show the provider's page; redirects are not followed; each request has an 8-second total deadline and a 100 KB cap. A reply other than 2xx/3xx (a 403, 429 or 503) proves nothing and leaves a finding as it was. Without the probe those hosts are reported as not covered (`needsProbe` in the run's coverage), never as clean.

### The checks

| Check | Severity | What it means | Fix |
|-------|----------|---------------|-----|
| `takeover.dangling_provider` | HIGH | Subdomain points at a deleted third-party resource | Delete the DNS record, or re-create the resource at the provider so the name is yours again. Until then anyone can claim it and serve content under your domain. |
| `takeover.dangling_cname` | MEDIUM | CNAME target does not exist | Remove the CNAME if nothing uses it. If the target name was yours, re-register it; if it belongs to a provider, confirm the resource still exists. |
| `takeover.provider_error_page` | HIGH | Subdomain serves a "resource not found" page from a takeover-prone provider | Delete the DNS record, or re-create the site or bucket at the provider under your account. The provider is telling visitors the name is unclaimed. |
| `mail.spf_missing` | MEDIUM | No SPF record | Publish a TXT record starting v=spf1 that lists the services allowed to send for the domain and ends in -all. A domain that sends no mail should publish v=spf1 -all. |
| `mail.spf_multiple` | MEDIUM | More than one SPF record | Merge the SPF records into one. Two v=spf1 records are a permanent error, so receivers ignore SPF for the domain. |
| `mail.spf_permissive` | HIGH | SPF allows every sender (+all) | Replace +all with -all (or ~all while you finish an audit). +all authorises anyone on the internet to send mail as this domain. |
| `mail.spf_neutral` | MEDIUM | SPF does not say what to do with other senders | End the record with -all (or ~all). A ?all ending, or none at all, tells receivers to treat unlisted senders as neutral. |
| `mail.spf_lookup_limit` | MEDIUM | SPF needs more than 10 DNS lookups | Flatten or trim the include chain. SPF allows 10 DNS-lookup terms; past that receivers treat the record as a permanent error and ignore it. |
| `mail.dmarc_missing` | MEDIUM | No DMARC record | Publish a TXT record at _dmarc.<domain> such as v=DMARC1; p=quarantine; rua=mailto:you@example.com. Start with p=none only to collect reports, then enforce. |
| `mail.dmarc_invalid` | MEDIUM | DMARC record is malformed | Publish exactly one record at _dmarc.<domain> that starts v=DMARC1 and carries a valid p= tag (none, quarantine or reject). |
| `mail.dmarc_monitor_only` | LOW | DMARC is in monitoring mode (p=none) | Move the policy to p=quarantine and then p=reject once the reports show your legitimate senders pass. p=none enforces nothing. |
| `mail.dmarc_subdomain_open` | LOW | DMARC enforces the domain but not its subdomains (sp=none) | Remove sp=none or set it to quarantine or reject, so mail from made-up subdomains is held to the same policy. |
| `mail.dkim_not_found` | LOW | No DKIM key found at the common selectors | Confirm your mail provider signs outgoing mail with DKIM and that its selector is published. This check only tries common selector names, so a miss is not proof of a problem. |

The takeover provider list is deliberately short. It only contains providers the public [can-i-take-over-xyz](https://github.com/EdOverflow/can-i-take-over-xyz) reference marks as vulnerable with a fingerprint that can be confirmed: the Azure family and AWS Elastic Beanstalk (proved by the CNAME target not existing), and Amazon S3, Bitbucket, Help Scout and Surge (proved by the probe). Providers the reference marks as an edge case or does not confirm, GitHub Pages and Heroku among them, are not claimed: a dangling CNAME to one of them is at best `takeover.dangling_cname` (unverified). A finding is `confirmed` only when it is proven; an `unverified` one carries the reason it was not.

### Lifecycle

| A run finds | The finding |
|-------------|-------------|
| the problem, new | is opened |
| the problem, again | has its evidence refreshed; status unchanged |
| the problem gone (proven) | is resolved automatically (`resolvedBy: auto`) |
| the problem back, after an automatic resolve | is reopened and alerts again |
| the problem, after *you* resolved it | stays resolved: that is an accepted risk |
| a lookup that failed | nothing: a failed lookup never clears a finding |

Acknowledge and resolve work as for any finding. A resolve by hand is final.

### Alerts

A new or reopened finding alerts through the same channels as recon findings, once, if it is `confirmed` and at or above `RECON_NOTIFY_MIN_SEVERITY` (default `HIGH`). With the default that means only an SPF `+all` and a confirmed takeover; lower the threshold to hear about mail gaps. Unverified findings never alert, and findings that exist when you first turn alerts on are not announced retroactively.

| Method | Path | What it does |
|--------|------|--------------|
| `GET` | `/recon-monitor/checks?assetId=&status=&severity=&checkId=` | The findings, the switch, the last run and its per-domain coverage |
| `GET` | `/recon-monitor/checks/:id` | One finding |
| `POST` | `/recon-monitor/checks/:id/acknowledge`, `/resolve` | Triage (`404` unknown, `409` bad transition) |
| `GET` `POST` | `/recon-monitor/checks/scan` | Progress / queue a run |
| `GET` | `/recon-monitor/runs?kind=checks` | The latest runs |

The idea for these checks came from reviewing the [osint-dork-generator](https://github.com/kicsiafaszom6-tech/osint-dork-generator) project (MIT); the takeover provider fingerprints come from can-i-take-over-xyz.

## MCP tools

Agents at `/mcp` get six recon tools: `recon_list_dorks`, `recon_checklist` (outbound-free; takes a `domains` array and reports what the stack filter left out), `recon_list_findings` (masked — the raw snippet is never returned over MCP), `recon_scan` (queues a scan), `recon_list_checks` and `recon_run_checks` (queues a checks run; refused while checks are off).

## Configuration

| Variable | Default | What it does |
|----------|---------|--------------|
| `RECON_MONITOR_ENABLED` | `true` | the feature flag; off → every route `403` |
| `RECON_SCAN_ENABLED` | `false` | arms the active scan schedule |
| `RECON_SCAN_CRON` | `0 */12 * * *` | active scan cadence |
| `RECON_MAX_QUERIES_PER_RUN` | `200` | per-run query budget (the rotation cursor) |
| `RECON_NOTIFY_MIN_SEVERITY` | `HIGH` | lowest severity a new exposure alerts on |
| `RECON_SURFACE_ENABLED` | `false` | arms the attack surface collection |
| `RECON_SURFACE_CRON` | `0 4 * * *` | attack surface cadence |
| `RECON_CHECKS_ENABLED` | `false` | arms the takeover and mail-security checks |
| `RECON_CHECKS_CRON` | `30 4 * * *` | checks cadence |
| `RECON_TAKEOVER_HTTP_PROBE` | `false` | lets the checks send one GET to your own subdomains to prove a takeover |
| `RECON_CHECKS_RESOLVERS` | empty | pinned DNS resolvers for the checks (comma-separated); empty uses the system resolver |
| `RECON_REGISTRATION_ALERTS_ENABLED` | `true` | alerts on a changed nameserver set and a near expiry (only while `rdap` is on) |
| `RECON_EXPIRY_WARN_DAYS` | `30` | how many days before expiry to alert, once |
| `CERTSPOTTER_API_KEY` | — | pins the optional Cert Spotter key (makes the console field read-only) |
| `SHODAN_API_KEY` | — | pins the Shodan source's key (makes the console field read-only) |
| `SERPAPI_API_KEY` / `BING_API_KEY` / `GOOGLECSE_API_KEY` | — | pin a provider key (makes the console field read-only) |
