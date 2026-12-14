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
  - **Public breach disclosures** (`disclosurefeed`, off by default) — placeholder for a free public disclosure feed; registered but not yet implemented, so it is listed with a clear reason and never collected.
- **Licensed vendor APIs** — SpyCloud, Recorded Future, Flashpoint and Intel 471 run the restricted collection under their own compliance. Atalaia only queries their APIs for your assets.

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

Assets are soft-deleted, like repositories: removing one keeps its row so an import never silently resurrects it, and re-adding the same value revives it rather than colliding. Values are stored lower-cased; matching is case-insensitive.

## Matching and severity

Matching obeys the same rule as the advisory matcher — **nothing unverified is claimed**. A clear, bounded hit is a `match`; a plausible but unprovable one (a too-short username, a near-miss within one edit) is `unverified` with a reason; anything else is dropped and never becomes a finding. `application/breachExposure.js` is the single place that decides which content reaches which asset, so a dashboard count can never disagree with the findings under it.

Severity is read from the kind of data exposed: a plaintext credential is `CRITICAL`, a hashed one `HIGH`, a bare email/domain mention `MEDIUM`, a keyword-only mention `LOW`. A premium (vendor) source or a bulk dump nudges a mention up one step; a secret is already at the top and does not move.

## Findings, incidents and alerts

A **finding** is one match. Repeat sightings of the same asset from the same source fold into one **incident** (so the operator's list stays actionable): each sighting bumps the record count and escalates — never downgrades — severity. An incident carries the vulnerability status lifecycle, `OPEN → ACKNOWLEDGED → RESOLVED`:

```bash
curl -X POST -H "X-API-Key: $API_KEY" \
  http://localhost:3000/api/v1/breach-monitor/incidents/42/acknowledge
```

A **new or escalating** incident alerts every configured channel — Slack, Microsoft Teams, Discord and Telegram — each deciding for itself whether it is set up, each send isolated so one failing channel never blocks the rest. Routine repeats do not alert, so a busy feed cannot flood the channels.

## Secrets never leak

A breach finding can contain a plaintext password. It is encrypted at rest with the same AES-256-GCM key as the rest of Atalaia's secrets (`TOKEN_ENCRYPTION_KEY`, or `API_KEY` as a fallback), and **never** appears in a list response, in an alert, or in a log — those carry a masked hint (`you@acme.com:••••`) and counts only. Vendor API keys are stored the same way and the API returns only "configured + hint", like every other credential. An environment-pinned vendor key (`SPYCLOUD_API_KEY`, `FLASHPOINT_API_KEY`, …) makes its console field read-only and a write to it answers `409`.

## Collection

Manual import is immediate. Vendor collection is a detached job (`breach.collect`), exclusive so two runs never spend a metered quota twice, scheduled by `breachMonitor.collectCron` (default every six hours, `BREACH_COLLECT_CRON`) and gated by the feature flag. Trigger one by hand and poll its progress at the same path:

```bash
curl -X POST -H "X-API-Key: $API_KEY" http://localhost:3000/api/v1/breach-monitor/scan   # 202, or 409 if one is running
curl       -H "X-API-Key: $API_KEY" http://localhost:3000/api/v1/breach-monitor/scan   # progress
```

## Endpoints

All under `/api/v1/breach-monitor`, all behind the API key and the feature flag.

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/overview` | dashboard: asset and incident counts, recent incidents, per-source status, scan state |
| `GET` `POST` | `/assets` | list, add |
| `PATCH` `DELETE` | `/assets/:id` | edit, soft-delete |
| `GET` | `/sources` | every source with its status and key state |
| `PATCH` | `/sources/:name` | enable / disable |
| `PUT` | `/sources/:name/config` | store a vendor API key (409 if env-pinned) |
| `POST` | `/import` | manual import of a page or dump |
| `GET` | `/findings` | findings (masked evidence only) |
| `GET` | `/incidents`, `/incidents/:id` | incidents |
| `POST` | `/incidents/:id/acknowledge`, `/resolve` | status transitions |
| `GET` `POST` | `/scan` | vendor collection progress / trigger |

## Console

The management console has a **Breach Monitor** section (shown only while the feature flag is on, the same gate the API applies). Its tabs cover the whole surface above: an overview dashboard (asset and incident counts, recent incidents, per-source coverage, collection state with a *Collect now* trigger), monitored-asset CRUD, an incident list and detail with the acknowledge/resolve actions, source enable/disable and vendor-key entry, and the manual-import form. Every call goes through the console's BFF so the API key never reaches the browser, and evidence stays masked throughout.

## Adding a connector

A source is one file plus one registry line — the feed registry's pattern.

1. Write `src/infrastructure/breach/sources/<name>.js` exporting:
   - `unconfiguredReason()` → a string when it cannot run (e.g. no key), or `null` when it is ready;
   - `fetch(assets)` → a `Promise` of content items `{ text, ref, recordCount }`, where `text` is a line the matcher reads (`email:password` for a credential). `queryableAssets`, `requestJson`, `recordToItem` and `pickSecret` in `sources/vendorClient.js` do the shared HTTP and mapping; a vendor with no key returns `[]` and never crashes the cycle.
2. Add one entry to `REGISTRY` in `src/infrastructure/breach/breachSourceRegistry.js`: `{ name, label, kind: 'open' | 'vendor', tier: 'standard' | 'premium', load: () => import('./sources/<name>.js'), defaultEnabled: false }`.

That is all: it appears in `/sources`, takes a key through `/sources/<name>/config`, and the collection job queries it. The matcher, the severity classifier, the incident folding and the alerts are already shared, so a connector never re-implements any of them.
