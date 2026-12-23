# Breach Monitor

The vulnerability pipeline watches the world's advisory feeds and asks "does any of this touch what we ship?". The Breach Monitor turns that question inward: it watches breach dumps, stealer logs, paste sites and licensed dark-web feeds, and asks "has any of **our** own data leaked?". Same shape — collect, match, deduplicate, notify — pointed at your domains, company emails, usernames, keywords and password hashes instead of at CVEs.

It is off by default. Set `BREACH_MONITOR_ENABLED=true` (or switch it on in the console) to expose the routes and arm the collection schedule. While it is off every `/breach-monitor/*` route answers `403 feature_disabled` and the schedule is unscheduled, so the capability is genuinely dormant, not merely hidden.

## What it does not do

The Breach Monitor **does not** log into forums for you, drive a stealth browser, rotate accounts to survive bans, or crawl marketplaces behind a pool of proxies. That is automated circumvention of other platforms' access controls and bot detection, and Atalaia does not build it — the account ownership, the pacing or the browser library do not change what it is. Exposure is found two legitimate ways instead, and both fit the same registry the feeds use:

- **Manual import** — you navigate in your own browser, to a thread or a paste you already have access to, and submit that page's text. Atalaia matches it. Your hands do the access; there is no crawler.
- **Free & open sources** (no corporate licence required):
  - **HIBP Pwned Passwords** (`pwnedpasswords`, on by default, no key) — checks `HASH` assets (SHA-1 and NTLM) against Troy Hunt's k-anonymity range API (`Add-Padding: true`); only the 5-char prefix leaves the host.
  - **Have I Been Pwned** (`hibp`, off by default) — queries HIBP v3 breached-account and domain-search APIs with an individual API key (`HIBP_API_KEY`); reports breach mentions (`MEDIUM`), never passwords.
  - **Local dataset** (`localdataset`, off by default) — streams breach dump files you already hold lawfully in `BREACH_LOCAL_DATASET_DIR` (walked recursively) line by line, offline, with no network or third party.
  - **Reddit** (`reddit`, off by default, no key) — reads a list of subreddit listings you configure in the console and matches each post against your monitored breach assets. Each entry is a bare subreddit (`netsec`, `r/netsec`), a combined listing, a saved search, or a full RSS URL — add and edit them on the source's card under **Breach → Sources**. Off until at least one subreddit is set. This is the breach-chatter source; the separate Reddit *vulnerability* feed (CVE-only) is unrelated.
  - **Ransomware.live** (`ransomwarelive`, off by default, no key) — asks ransomware.live's victim search about each monitored domain (yours or a third party's) and each keyword you opted in to recon, and keeps only the listings that name it: a domain by host (the domain or a subdomain, never a look-alike), a keyword by whole word. Nothing is fetched from the leak sites themselves. The free API is rate limited and its terms may restrict commercial use; store a PRO key (`RANSOMWARELIVE_API_KEY`, or the source's key field) to use the PRO API instead. One listing seen on several ransomware sources is **one** incident per monitored asset and group; a listing of the same asset by another group is a new incident and alerts. A resolved listing reopens and alerts again when the same group lists the asset again: a post the tracker dates after the resolution, or a sighting after 30 quiet days. A listing that simply stays up never goes quiet, so it stays resolved. A ransomware listing is `CRITICAL` for your own domain and `HIGH` for a third party's domain or a keyword.
  - **RansomLook** (`ransomlook`, off by default, no key) — RansomLook has no victim search, so the source reads its 200 most recent posts once a run and matches them locally: a domain when the post is titled with it, a keyword by whole word. Items link to the group's page on RansomLook, never to the onion site.
  - **Ransomware RSS feeds** (`ransomwarefeeds`, off by default, no key) — follows the RSS feeds the [dark-web catalog](#dark-web-catalog) lists next to ransomware groups. A post titled with a watched domain or opted-in keyword is a ransomware listing by that group, folded into the same incident the trackers raise. Clearweb feeds pass the network guard; onion feeds are read through Tor once it is configured, and skipped until then.
  - **Dark-web search** (`darkwebsearch`, off by default, no key) — looks every domain (owned or third-party) and every keyword, email or username opted into recon up on the onion search engines, over Tor. A result counts only when its title or address names the asset; the page itself is never opened. One incident per asset and onion host, labelled with the [dark-web catalog](#dark-web-catalog) category when the host is listed (a known market or forum, say). A run makes at most `DARKWEB_SEARCH_MAX_QUERIES` (default 20) asset × engine queries, least recently run first, so a few runs cover every pair; an engine the catalog marks offline is skipped. It needs Tor: without it the source says so and sends nothing anywhere (Ahmia's clearweb front end refuses automated searches, so a fallback would only send your watched names off-box to fail). A search that fails is retried first on the next run, and a run where every search fails is reported as a failed source. Results naming child abuse material are dropped before anything else sees them.
  - **Ransomware leak sites** (`ransomwareleaksites`, off by default, needs Tor) — reads the landing page of the ransomware group sites the [dark-web catalog](#dark-web-catalog) lists as online, over Tor, as text only (no images or scripts, size-capped, never stored). A watched domain or opted-in keyword named on the page becomes a ransomware listing by that group, folded into the same incident the trackers raise. Only the landing address is requested — no pagination, no opening posts, no downloads. At most `DARKWEB_LEAKSITE_MAX_PER_RUN` (default 25) sites per run, least recently read first, so the whole list is covered over successive runs. A site that refuses or times out is skipped and logged.
  - **Public breach disclosures** (`disclosurefeed`, off by default, no key) — reads Have I Been Pwned's public breach list (`/api/v3/breaches`; the request carries nothing of yours) and keeps disclosures added in the last 90 days, skipping fabricated and spam lists. This is the **vendor-breach watch**: it asks "was a service I depend on breached?". A disclosure raises a finding when it names a monitored `DOMAIN` or `KEYWORD`, or a service in your stack — see [Vendor breaches and the stack](#vendor-breaches-and-the-stack).
- **Licensed vendor APIs** — SpyCloud, Recorded Future, Flashpoint and Intel 471 run the restricted collection under their own compliance. Atalaia only queries their APIs for your assets.
- **Forum collectors** (`darkforums`, `xss`, `exploit`, `leakforum`, `darknetarmy`, the seized-and-likely-defunct `breachforums`, and a generic `playwright`, all off by default) — an operator-authorized, credentialed Playwright login into a forum **you have your own account on**. The opt-in, automated extension of manual import. See [Forum collector (Playwright)](#forum-collector-playwright).

## Monitored assets

An asset is a thing you want watched. Add them from the console or the API:

```bash
curl -X POST -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"kind":"email_pattern","value":"*@acme.com","label":"All staff"}' \
  http://localhost:3000/api/v1/breach-monitor/assets
```

| Kind | Matches |
|------|---------|
| `DOMAIN` | the domain and its subdomains (`acme.com`, `portal.acme.com`), and emails at it — but not `notacme.com` |
| `EMAIL` | one exact address |
| `EMAIL_PATTERN` | every address at a domain, written `*@acme.com` |
| `USERNAME` | a handle, on a word boundary; one shorter than four characters is reported as `unverified`, never claimed |
| `KEYWORD` | a term (a project name, an internal codename) |
| `HASH` | a password hash to spot in a dump |
| `TECHNOLOGY` | a vendor or service you depend on (`stripe`), matched by name in public breach disclosures; added by hand or created from your stack |
| `IP_ADDRESS` | an IPv4 or IPv6 address, matched **exactly** and never as a prefix — `192.168.1.1` does not match `192.168.1.10`, and `::1` does not match `::10` |

A `DOMAIN` asset is your own unless you mark it otherwise. Set `ownership` to `third_party` (or tick **Third party** in the console, or pass `ownership` on a bulk import to mark every domain in the list) for a supplier's or partner's domain. A third-party domain is matched by every breach and dark-web source exactly like your own, but recon never searches it, and a ransomware listing of it is `HIGH` rather than `CRITICAL`. Only domains can be third-party; the API answers `400` for any other kind.

Assets are soft-deleted, like repositories: removing one keeps its row so an import never silently resurrects it, and re-adding the same value revives it rather than colliding. Values are stored lower-cased; matching is case-insensitive.

To add many at once, paste or post a list — one value per line, or comma/semicolon separated, so a flat CSV row works too. Omit `kind` (or pass `AUTO`) to detect `EMAIL_PATTERN`, `EMAIL`, `IP_ADDRESS` or `DOMAIN` from each value's shape; pass a `kind` to force all of them to it (the only way to bulk-add usernames, keywords or hashes, which look like plain words). Blanks and in-batch duplicates are dropped, and values already monitored are skipped. The **Bulk import** control on the assets page does the same; the response reports what was added, skipped and rejected:

```bash
curl -X POST -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"text":"acme.com\nceo@acme.com\n*@acme.com"}' \
  http://localhost:3000/api/v1/breach-monitor/assets/bulk
```

## Matching and severity

Matching obeys the same rule as the advisory matcher — **nothing unverified is claimed**. A clear, bounded hit is a `match`; a plausible but unprovable one (a too-short username, a near-miss within one edit) is `unverified` with a reason; anything else is dropped and never becomes a finding. `application/breachExposure.js` is the single place that decides which content reaches which asset, so a dashboard count can never disagree with the findings under it.

Severity is read from the kind of data exposed: a plaintext credential is `CRITICAL`, a hashed one `HIGH`, a bare email/domain mention `MEDIUM`, a keyword-only mention `LOW`. A premium (vendor) source or a bulk dump nudges a mention up one step; a secret is already at the top and does not move.

### Vendor breaches and the stack

Your own assets are watched whatever your stack is: a leaked password for your domain is a finding whether or not the dump mentions a technology you use, so the stack never filters those. The stack applies to the other question, a breach at someone else.

When the disclosure source is on, each breached service is compared, by whole name, with the stack read from the imported repositories (languages, topics, ecosystems, package and image names; the same profile the recon checklist uses). A match — `trello` in a disclosure and a `trello` package in a repository — creates a `TECHNOLOGY` asset labelled *From your stack*, and from there it is an ordinary finding and incident with an alert. A breach at a service you do not use matches nothing and is dropped. With no repositories imported the stack is unknown and nothing is claimed.

A vendor breach is not a leak of your data, so a `TECHNOLOGY` mention is `LOW`, nudged to `MEDIUM` by a large record count. An asset you remove stays removed, and one you switch off stays off; the source never revives either. Add a `TECHNOLOGY` asset by hand for a service the repositories do not show (an SSO provider, a SaaS you only use through its dashboard).

## Findings, incidents and alerts

A **finding** is one match. Repeat sightings of the same asset from the same source fold into one **incident** (so the operator's list stays actionable): each sighting bumps the record count and escalates — never downgrades — severity. An incident carries the vulnerability status lifecycle, `OPEN → ACKNOWLEDGED → RESOLVED`:

```bash
curl -X POST -H "X-API-Key: $API_KEY" \
  http://localhost:3000/api/v1/breach-monitor/incidents/42/acknowledge
```

A **new or escalating** incident alerts every configured channel — Slack, Microsoft Teams, Discord and Telegram — each deciding for itself whether it is set up, each send isolated so one failing channel never blocks the rest. Routine repeats do not alert, so a busy feed cannot flood the channels.

Before the alert goes out, the configured model writes an **assessment** of the incident — a summary, its own risk opinion and next steps — which is stored on the incident and carried in the alert. The model sees the masked evidence hint only, never the encrypted evidence. It never changes the severity or the decision to alert, and a model that is missing, slow or broken never holds an alert back; see [Notifications](notifications.md#ai-assessment-of-breach-and-recon-hits).

## Secrets never leak

A breach finding can contain a plaintext password. It is encrypted at rest with the same AES-256-GCM key as the rest of Atalaia's secrets (`TOKEN_ENCRYPTION_KEY`, or `API_KEY` as a fallback), and **never** appears in a list response, in an alert, or in a log — those carry a masked hint (`you@acme.com:••••`) and counts only. Vendor API keys are stored the same way and the API returns only "configured + hint", like every other credential. An environment-pinned vendor key (`SPYCLOUD_API_KEY`, `FLASHPOINT_API_KEY`, …) makes its console field read-only and a write to it answers `409`.

## Collection

Manual import is immediate. Vendor collection is a detached job (`breach.collect`), exclusive so two runs never spend a metered quota twice, scheduled by `breachMonitor.collectCron` (default every six hours, `BREACH_COLLECT_CRON`) and gated by the feature flag. Trigger one by hand and poll its progress at the same path:

```bash
curl -X POST -H "X-API-Key: $API_KEY" http://localhost:3000/api/v1/breach-monitor/scan   # 202, or 409 if one is running
curl       -H "X-API-Key: $API_KEY" http://localhost:3000/api/v1/breach-monitor/scan   # progress
```

Every source a run reaches records how it ended, and the next run replaces it. The source's card under **Breach Monitor → Sources** and `lastRun` on `GET /sources` show it:

| Outcome | Meaning |
|---------|---------|
| `ok` | The source answered with items (the count is shown). Items that match none of your assets still count. |
| `EMPTY` | The source answered with nothing. That is not the same as healthy: a feed with no new posts and a source reading the wrong place look alike. |
| `failed` | The source threw, so it never answered. The card shows the reason, for example a Tor source where every read failed. |

A source that has not run yet reads *never run*. So does a source that is disabled or not configured, because those are not collected. A cycle with no enabled assets runs nothing, so the last real outcome stays on the card. Failures still go to the collection job's errors and the log too.

## Dark-web catalog

The ransomware and dark-web sources read a catalog built from [fastfire/deepdarkCTI](https://github.com/fastfire/deepdarkCTI): Markdown lists of onion search engines, ransomware leak sites and trackers, forums, markets, Telegram channels, defacement archives and a most-exploited CVE list, each marked ONLINE or OFFLINE. Atalaia reads those files from GitHub at runtime (`darkweb.catalog.refresh`, daily at 05:00, `DARKWEB_CATALOG_CRON`) and keeps the rows in Postgres. Nothing from them is copied into Atalaia's repository or images: deepdarkCTI is GPL-3.0 and Atalaia is MIT, so the lists are used, not redistributed.

A refresh never wipes the catalog. An unchanged file keeps its rows, a file that parses to nothing is recorded `EMPTY` and keeps its rows, an unreadable file is recorded `failed`, and a row that disappears upstream is marked removed rather than deleted. New entries are used on the next run with no approval step, so every web address from the catalog passes a network guard before the worker touches it: clearweb addresses must be `https` and resolve only to public addresses (checked again at connect time and on every redirect), and onion addresses are only ever reached through Tor. A refused address keeps the reason on its row.

The catalog's most-exploited CVE list also enriches vulnerabilities Atalaia already tracks: each published proof of concept is stored as a public exploit reference (`public_exploit_refs`), shown on the vulnerability page and in the MCP `get_vulnerability` result. It is kept apart from **Known exploited** on purpose — public exploit code is not evidence of exploitation in the wild — and a CVE Atalaia does not track is never created from it.

The console's **Dark Web → Catalog** page lists the rows by category with their status and any refusal, and refreshes on demand. Addresses are shown as text to copy, not as links. The API is `GET /api/v1/darkweb/catalog?category=&status=`, `GET …/catalog/state`, and `POST …/catalog/refresh` (`202`, `409` while one runs; progress on `GET …/catalog/refresh`), all behind the Breach Monitor flag.

## Forum collector (Playwright)

The forum sources (`darkforums`, `xss`, `exploit`, `leakforum`, `darknetarmy`, the seized `breachforums`, and a generic `playwright`) are the opt-in, automated extension of manual import: instead of pasting pages by hand, a worker-side Playwright session logs into a forum **you already have your own account on**, searches your monitored assets, and feeds the result pages into the same matcher. Everything else — matching, incident folding, severity, alerts — is unchanged.

**You are the operator, and the responsibility is yours.** Atalaia supplies no forum access: you provide your own account, and you accept each forum's terms of service and the legal footing of accessing and scraping it in your jurisdiction. Every forum source is **off by default** and inert until you store credentials. Collection is polite and bounded — one session, serial navigation, at most `BREACH_BROWSER_MAX_PAGES` assets a run. There is no CAPTCHA solving and no anti-bot evasion: a login that does not authenticate fails cleanly, and a stale selector yields zero items rather than a crash.

- **Auth.** Store your forum username and password (encrypted at rest, masked hint only, never returned). Environment variables `<NAME>_FORUM_USER` / `<NAME>_FORUM_PASSWORD` (e.g. `BREACHFORUMS_FORUM_USER`) pin them and make the console fields read-only — a write then answers `409`.
- **Recipe.** The named forums carry a best-effort login/search recipe in code (selectors against third-party markup that moves, so expect maintenance). The generic `playwright` entry takes an operator-supplied recipe: `loginUrl`, `usernameSelector`, `passwordSelector`, `submitSelector`, `loggedInSelector`, `searchUrlTemplate` (must contain `{asset}`) and `resultSelector`.
- **Session escape hatch.** A forum behind Cloudflare/CAPTCHA can't be auto-logged-in. Export a Playwright `storageState` after signing in by hand and store it (`PUT …/session`): the collector replays that session and skips the password login, until it expires — Atalaia never tries to defeat the wall. `darknetarmy` is the case in point: its login page carries a CAPTCHA, so use the session upload rather than a password.
- **Infrastructure.** Playwright and a Chromium build live in the **worker** image; the API never launches a browser. In the container Chromium is the system package, pointed at by `PLAYWRIGHT_CHROMIUM_PATH`.

```bash
# store forum credentials (write-only; 409 if pinned by env)
curl -X PUT -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"username":"your-account","password":"your-password"}' \
  http://localhost:3000/api/v1/breach-monitor/sources/breachforums/credentials

# the generic entry also needs a recipe
curl -X PUT -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"recipe":{"loginUrl":"https://forum/login","usernameSelector":"#u","passwordSelector":"#p","submitSelector":"#go","loggedInSelector":"#me","searchUrlTemplate":"https://forum/search?q={asset}","resultSelector":".result"}}' \
  http://localhost:3000/api/v1/breach-monitor/sources/playwright/recipe
```

Once enabled and configured, a forum source is collected by the same `breach.collect` job as the vendors.

## Endpoints

All under `/api/v1/breach-monitor`, all behind the API key and the feature flag.

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/overview` | dashboard: asset and incident counts, recent incidents, per-source status, scan state |
| `GET` `POST` | `/assets` | list, add |
| `PATCH` `DELETE` | `/assets/:id` | edit (including `reconEnabled` for keywords, emails and usernames, and `ownership` for domains), soft-delete |
| `POST` | `/assets/bulk` | add a pasted list (`reconEnabled` opts its keyword, email and username entries in to recon; `ownership` marks its domains) |
| `GET` | `/sources` | every source with its status, key state and last run outcome (`lastRun`: `ok`, `EMPTY` or `failed` with the reason) |
| `PATCH` | `/sources/:name` | enable / disable |
| `PUT` | `/sources/:name/config` | store a vendor API key (409 if env-pinned) |
| `PUT` | `/sources/:name/credentials` | store forum credentials for a browser source (409 if env-pinned) |
| `PUT` | `/sources/:name/recipe` | store the login/search recipe for the generic Playwright entry |
| `PUT` | `/sources/:name/session` | store a Playwright session-state escape hatch |
| `POST` | `/import` | manual import of a page or dump |
| `GET` | `/findings` | findings (masked evidence only) |
| `GET` | `/incidents`, `/incidents/:id` | incidents. The list takes `status`, `severity`, `source`, `assetId`, `kind` (`darkweb`, `ransomware` or `other`, read from the fingerprint; several comma-separated), `sort` (`recent`, the default, or `severity`: worst first, then open before acknowledged before resolved) and `limit` (1–500, default 200). An unknown value is a `400`, never an empty list. Each incident carries its `kind`, `notifiedAt` and `notifiedChannels` |
| `POST` | `/incidents/:id/acknowledge`, `/resolve`, `/dismiss` | status transitions. `/resolve` and `/dismiss` both move the incident to `RESOLVED`; the incident's `resolution` says which (`fixed` or `dismissed`, the latter for a false positive or noise). A reopened incident loses its old resolution. The list filters on it with `resolution=` |
| `POST` | `/incidents/:id/assessment` | regenerate the model's assessment (`202`; `409` when no model is ready or assessment is off); never re-alerts |
| `GET` `POST` | `/scan` | vendor collection progress / trigger |

## Console

The management console has a **Breach Monitor** section (shown only while the feature flag is on, the same gate the API applies). It opens on the incidents that need action: the counters (open, incidents, assets watched, assets total), the collection state with a *Collect now* trigger, and the leak list (`kind=other`; dark-web mentions and ransomware listings are triaged on the Dark Web page) ordered by severity, then status. It opens on `OPEN`, with quick filters for status, severity and source whose counts come from the same rows they filter, the acknowledged and resolved incidents folded away below the open ones, and per-source coverage below that. The asset chosen in the top bar scopes the list (`assetId`). An incident's page leads with the masked evidence and the asset it names, shows when its alert went out and to which channels (`notifiedAt` and `notifiedChannels` on the incident), a timeline built only from the incident's own timestamps, the status steps with the legal next action, and the fingerprint and identifiers in a side panel. The other tabs cover monitored-asset CRUD, source enable/disable with each source's last run outcome, vendor-key entry and forum-login credentials (with a recipe editor for the generic Playwright entry), and the manual-import form. Every call goes through the console's BFF so the API key never reaches the browser, and evidence stays masked throughout.

## Adding a connector

A source is one file plus one registry line — the feed registry's pattern.

1. Write `src/infrastructure/breach/sources/<name>.js` exporting:
   - `unconfiguredReason()` → a string when it cannot run (e.g. no key), or `null` when it is ready;
   - `fetch(assets)` → a `Promise` of content items `{ text, ref, recordCount }`, where `text` is a line the matcher reads (`email:password` for a credential). `queryableAssets`, `requestJson`, `recordToItem` and `pickSecret` in `sources/vendorClient.js` do the shared HTTP and mapping; a vendor with no key returns `[]` and never crashes the cycle.
2. Add one entry to `REGISTRY` in `src/infrastructure/breach/breachSourceRegistry.js`: `{ name, label, kind: 'open' | 'vendor' | 'browser', tier: 'standard' | 'premium', load: () => import('./sources/<name>.js'), defaultEnabled: false }`. A `browser` source authenticates with operator credentials over Playwright (see [Forum collector](#forum-collector-playwright)) rather than a key.

That is all: it appears in `/sources`, takes a key through `/sources/<name>/config`, and the collection job queries it. The matcher, the severity classifier, the incident folding and the alerts are already shared, so a connector never re-implements any of them.
