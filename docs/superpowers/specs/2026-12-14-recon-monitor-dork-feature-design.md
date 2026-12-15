# Recon Monitor — Google Dork / GHDB feature (design)

**Date:** 2026-12-14
**Status:** Draft for approval
**Size:** Project (new subsystem)

## Intent and why

Atalaia watches public vulnerability feeds for the technologies the operator
ships and watches the operator's own assets for exposure in breach dumps (the
Breach Monitor). This feature adds the third watchtower view: **what a search
engine already indexes about the operator's own domains** — exposed files,
configuration, login portals, directory listings, error messages, and leaked
credentials, found through Google-dork queries (the Google Hacking Database and
curated dork collections).

The operator wants **both modes, configurable**:

- **Passive** — an always-available dork catalog (GHDB + collections): browse
  and search dorks by category, and generate a per-domain recon checklist of
  ready-to-run search URLs for manual reconnaissance. No outbound calls, no API
  keys.
- **Active** — a scheduled monitor that runs catalog dorks against a configured
  search-provider API for the operator's monitored domains, records hits as
  findings, classifies severity, and alerts on the existing channels.

The "why" is attack-surface awareness: the Breach Monitor answers "is our
leaked data for sale"; the Recon Monitor answers "what are we leaking in plain
sight, right now, that anyone with a search box can find." It turns the
reconnaissance an attacker runs first into something the operator runs on a
schedule against themselves.

## Goals

- A dork catalog (`dork_templates`) seeded from a bundled GHDB snapshot plus
  curated collections, browsable and searchable by category in the console.
- A checklist generator: given a domain, render every enabled template with the
  domain substituted into clickable search URLs. Pure, no outbound request.
- An active scan that runs enabled templates against enabled, configured search
  providers for enabled `MonitoredAsset` domains, records `DorkFinding`s,
  classifies severity, and notifies — mirroring the Breach Monitor's collect
  cycle.
- Search providers are **pluggable** via a registry (`searchProviderRegistry`),
  exactly like `feedRegistry` and `breachSourceRegistry`: add a file, register
  it, never a second list. Google Custom Search, SerpAPI and Bing are the first
  three.
- Passive is usable with zero configuration; active switches on only when a
  search provider is configured and enabled — the same degrade-safe behaviour a
  breach vendor source has with no key.
- Full reuse of established patterns: `MonitoredAsset` as targets, encrypted
  per-provider config with env precedence, enable/disable state that survives a
  restart, evidence encrypted at rest with a masked hint, the existing notifier
  layer, a detached exclusive queue job with `202`/`409`/progress semantics.

## Non-goals

- A new asset model. Recon targets reuse the existing `monitored_assets` table
  (`kind = DOMAIN`). Asset CRUD stays where it is.
- Raw Google scraping. Programmatic dorking goes through a search-provider API;
  Atalaia never scrapes `google.com/search` (ToS, and it gets blocked).
- Exploitation or active probing of what a dork surfaces. Atalaia reads search
  results and records them; it never fetches, tests, or interacts with the
  exposed resource. "Read-only outward" is preserved.
- Writing anything to any external service.

## Anti-goals (what would make this a failure even if it technically works)

- Letting an operator point active scans at domains they do not own. Active mode
  queries only `MonitoredAsset` domain values the operator has entered as their
  own. (The passive checklist generator may accept an arbitrary typed domain,
  because it makes no outbound call — it only builds URLs the operator clicks
  themselves. This boundary is deliberate and stated here so it is not blurred.)
- Storing a surfaced credential in the clear. A dork snippet can contain a leaked
  password; it is encrypted at rest and only a masked hint is rendered or sent.
- A runaway scan. `assets × templates` can be thousands of queries against a
  metered API. The run is bounded by enabled templates and an explicit per-run
  query budget.
- Claiming certainty Atalaia does not have. A low-fidelity provider (CSE) runs
  many dork operators degraded; every finding records the provider that found
  it, and an uncomparable/approximate result is `unverified` with a reason, not
  a clean hit.

## Constraints

1. **Search-provider fidelity.** Google Custom Search (CSE) is cheap but
   silently drops or weakens several dork operators (`inurl:`, operator combos),
   so some dorks run degraded. SerpAPI / proxied Google runs dorks faithfully but
   costs per query. The provider is therefore a pluggable registry entry with a
   `fidelity` tier; each finding records the provider so results stay
   interpretable. (Per-template operator gating — skipping a template a provider
   can't run faithfully — is noted as a later refinement, not built now.)
2. **Legal / ToS scoping.** Active scans run only against the operator's own
   monitored domains. No arbitrary target input reaches an outbound query.
3. **Metered cost and rate limits.** Active scan is a detached, exclusive,
   scheduled job, retried once and late (the usual failure is a provider rate
   limit), bounded by a query budget.
4. **Evidence discipline.** Snippets may carry secrets → AES-256-GCM at rest
   (`crypto.js`), masked hint for display, redacted alerts (URL, category,
   severity — never the raw snippet).
5. **Configuration precedence** unchanged: environment beats database beats
   `config.json`; an env-pinned provider key makes the console field read-only
   and a redundant write is refused `409`.
6. **Catalog provenance.** GHDB is published via Exploit-DB/OffSec; collections
   carry their own licenses. The bundled snapshot ships with attribution and a
   recorded `source` per template. (Exactly which snapshot and which collections
   to bundle is an operator decision — see Open decisions.)

## Approaches considered

- **A — Fold dorks into the Breach Monitor.** Dork providers become breach
  sources; a hit is emitted as a `BreachFinding`/`Incident`. Maximum reuse,
  least new code. *Rejected:* a dork hit is not a breach, and the dork catalog
  has no home in a breach model — it would read as bolted-on and bend working
  semantics.
- **B — New Recon Monitor, parallel to the Breach Monitor. (Chosen.)** Its own
  module, entities, provider registry, routes, console section and queue job,
  reusing the Breach Monitor's *patterns* (provider registry, encrypted config,
  `MonitoredAsset` targets, notifier, detached job) without overloading
  "breach." Passive and active are independently configurable: passive is always
  on, active is gated on a configured provider. More code than A, clean
  semantics, a proper home for the catalog.
- **C — Shared "OSINT finding" core under both Breach and Recon.** Generalize the
  breach finding/incident model into one core both subsystems consume. Cleanest
  long-term, but a real refactor of working breach code. *Rejected for now:*
  YAGNI; revisit if a third inward-facing monitor appears.

**Chosen: B.** It is the Breach Monitor's shape applied to a different question,
which is the pattern the codebase already rewards.

## The design

The Breach Monitor is the template throughout. Where a file below has a breach
counterpart, it mirrors that file's structure and discipline.

### Domain (`src/domain/`) — zero external imports

- **Entity `DorkTemplate`** — one catalog dork: `id`, `source` (e.g.
  `ghdb`, `secops-collection`), `externalId`, `category`, `title`, `dork` (the
  raw query as published — standalone, not domain-parameterized; scoping to the
  operator's domain is appended at build time, see *Query scoping*),
  `description`, `severityHint`, `tags` (jsonb), `enabled`, `lastScannedAt`,
  `createdAt`, `updatedAt`.
- **Entity `DorkFinding`** — one hit, following `BreachFinding`'s discipline:
  `id`, `assetId`, `assetValue`, `templateId`, `category`, `provider`, `url`
  (the exposed resource), `title`, `evidenceHint` (masked snippet; the raw
  snippet never lives on the entity), `verdict` (`match` | `unverified`),
  `reason`, `severity`, `status` (`OPEN → ACKNOWLEDGED → RESOLVED`),
  `firstObservedAt`, `observedAt` (last sighting), `createdAt`. A no-match emits
  no finding. How `verdict`, re-sightings and the lifecycle behave is defined in
  *Finding semantics* below — a dork hit is not shaped like a breach match, so
  the breach matcher is not the reference there.
  - **Decision — findings carry the lifecycle directly, no separate incident.**
    A breach dump spawns many findings, so breach groups them into an `Incident`.
    A dork hit is already a single actionable URL — incident-grade on its own —
    so the `OPEN/ACK/RESOLVED` lifecycle lives on `DorkFinding`. Fewer tables,
    simpler model. *Trade:* no automatic grouping of related hits; if noise
    appears later, add clustering then (YAGNI now).
- **Enum `DorkCategory`** — the GHDB categories (Files Containing Juicy Info,
  Files Containing Passwords, Sensitive Directories, Login Portals, Web Server
  Detection, Error Messages, Vulnerable Files, Advisories and Vulnerabilities,
  Network/Vulnerability Data, Footholds, Various Online Devices, …), normalized
  like `AssetKind`. Drives filtering and the severity base.
- **Reused:** `MonitoredAsset` (targets), `Severity`, `Status`.
- **Port `SearchProviderPort`** — the one new port: `search(query, { limit }) →
  { results: Array<{ url, title, snippet }> }`. Mirrors `FeedPort`. `NotifierPort`
  is reused.

### Application (`src/application/`) — use cases

- **`importDorkCatalog.js`** (passive) — load/refresh `dork_templates` from the
  bundled snapshot + collection seeds. Idempotent upsert by `(source,
  externalId)`; never resurrects a template an operator disabled.
- **`generateReconChecklist.js`** (passive) — for a domain, render every enabled
  template scoped to that domain (see *Query scoping*) into clickable search
  URLs, grouped by category. Pure; no outbound request.
- **`runReconScan.js`** (active) — the scan cycle, mirroring
  `collectBreachData.js`: load enabled+configured providers and enabled
  `DOMAIN` assets; walk templates least-recently-scanned first (the budget
  cursor, see *Budget and fairness*), build the scoped query per template ×
  asset; run each provider under `Promise.allSettled` so one provider failing
  never blocks the others; turn result rows into findings under the *Finding
  semantics* rule, record, classify, notify. Returns
  `{ providers, queries, findings }` and reports progress.
- **`recordDorkFindings.js`** — upsert by `(assetId, templateId, url)` under the
  *Finding semantics* rule (bump `observedAt`, preserve operator status, notify
  only first sightings), encrypt the snippet, persist.
- **`classifyDorkSeverity.js`** (pure, like `classifyBreachSeverity.js`) —
  severity from category (passwords / juicy-info → CRITICAL/HIGH; login portals /
  sensitive directories → MEDIUM; server detection → LOW), nudged up by provider
  fidelity and result breadth. Exact mapping table is the builder's to fill from
  the category list (see Open decisions).
- **`acknowledgeReconFinding.js` / `resolveReconFinding.js`** — the lifecycle,
  mirroring the incident ack/resolve use cases.

### Query scoping, finding semantics, budget (resolved by builder-check)

These four points are where the Breach Monitor is *not* the reference, because a
dork result and a breach match are different shapes. Each is settled here as a
design call; a builder does not have to guess them.

**Query scoping.** GHDB dorks are mostly standalone (`filetype:env DB_PASSWORD`),
not domain-parameterized. Scoping is therefore **appended at build time, never
stored**: the query sent (and the checklist URL rendered) is `site:<domain>
<template.dork>`, with `<domain>` the `MonitoredAsset` value (passive checklist:
the typed domain). The stored `dork` stays verbatim. This is what makes active
mode obey Constraint 2 and the Anti-goals — every outbound query is constrained
to the operator's own domain, regardless of what the raw dork contains. A
template that *already* pins a different `site:`/host is skipped in active mode
(it cannot be scoped to the asset) and flagged in the catalog.

**Finding semantics (`verdict` + off-domain filter).** There is no breach-style
content matcher: the query encodes the match, so each result row is a candidate
hit. Two rules turn a row into a finding:
- *Off-domain filter.* A result whose host is not the queried domain or a
  subdomain of it is **dropped** — not recorded. A low-fidelity provider (CSE,
  Constraint 1) can widen a query and return off-domain rows; recording them
  would be the "claiming certainty Atalaia does not have" anti-goal. The host
  check is the one correctness gate every finding passes.
- *Verdict.* For an on-domain row, `verdict` follows provider fidelity:
  `match` from a faithful provider (SerpAPI/proxied Google), `unverified` with
  `reason` "provider runs dork operators degraded" from a low-fidelity provider
  (CSE). An `unverified` finding is surfaced but never counted as a confirmed
  exposure — the same discipline `BreachFinding` uses.

**Re-sighting and re-alert.** The `UNIQUE (asset_id, template_id, url)` key means
a standing exposure collides on the next scan, so `recordDorkFindings` **upserts,
never re-inserts**:
- A repeat sighting bumps `observed_at` only. `status` and any operator ACK/
  RESOLVE are left untouched — triage survives every scan.
- A `RESOLVED` finding whose URL reappears does **not** auto-reopen (that would
  re-flood channels every cycle); it stays `RESOLVED` with `observed_at` bumped,
  so a still-present-but-resolved exposure is visible without being noise. (If
  operators later want reappearance to reopen, it is a one-line change to the
  upsert — flagged, not built.)
- Notifications fire **only on the insert of a new row** (a genuinely new
  exposure above the severity threshold), never on a repeat sighting. A 12h scan
  of an unchanged surface sends nothing.

**Budget and fairness.** `assets × templates × providers` can exceed
`reconMonitor.maxQueriesPerRun`. The scan walks templates ordered by
`last_scanned_at` ascending (nulls first) and stamps each as it runs, so a run
that hits the budget resumes where it left off next time — coverage rotates
across scans instead of permanently stranding templates late in the catalog.
`last_scanned_at` lives on `dork_templates`.

### Infrastructure (`src/infrastructure/recon/`)

- **`dorkCatalog.js`** — read-through access to `dork_templates` and the bundled
  snapshot loader. Read-through cache like `settings.js`.
- **`catalogData/`** — the bundled GHDB snapshot (JSON) + curated collection
  seeds, with provenance/attribution per entry.
- **`searchProviderConfig.js`** — per-provider encrypted API keys + base URL,
  env precedence (`<NAME>_API_KEY`), masked `hint`, never returned in clear.
  Mirrors `breachSourceConfig.js`.
- **`searchProviderState.js`** — enable/disable overrides, persisted. Mirrors
  `breachSourceState.js`.
- **`searchProviderRegistry.js`** — the one list of providers (`googlecse`,
  `serpapi`, `bing`), each with `kind: 'search'`, a `fidelity` tier, `load()`,
  `defaultEnabled: false`, `disabledReason`. `collectableProviders()` returns
  enabled providers that are configured — the active-mode gate. Mirrors
  `breachSourceRegistry.js`.
- **`providers/googleCse.js`, `providers/serpApi.js`, `providers/bing.js`** —
  each exports `search(query, opts)` + `unconfiguredReason()`; defensive response
  mapping (an unexpected shape yields fewer results, never a crash), like the
  breach vendor connectors.
- **`dorkTemplateStore.js`**, **`dorkFindingStore.js`** — persistence; the
  finding store encrypts the snippet and exposes only the hint, like
  `breachFindingStore.js`.

### Queue (`src/infrastructure/queue/`)

- `jobs.js`: add `RECON_SCAN: 'recon.scan'` to `QUEUES` and a `QUEUE_DEFINITIONS`
  entry — `policy: 'exclusive'`, `retryLimit: 1`, `retryDelay: 300`,
  `expireInSeconds: 900`, `why:` two scans would query every provider for the
  same assets and spend the metered quota twice; retried once, late, because the
  usual failure is a provider rate limit. (Breach's exact posture.)
- A `SCHEDULES` entry: `{ queue: RECON_SCAN, setting:
  'reconMonitor.scanCron', fallback: '0 */12 * * *', enabledSetting:
  'reconMonitor.scanEnabled' }`.
- `workers.js`: register the `recon.scan` handler → `runReconScan` with progress.

### Interface (`src/interface/`)

- **`http/reconRoutes.js`**, mounted `router.use('/recon-monitor',
  createReconRoutes())` in `apiRoutes.js`. Routes:
  - Catalog: `GET /catalog` (list/search/filter by category), `GET
    /catalog/categories`, `PATCH /catalog/:id` (enable/disable a template),
    `POST /catalog/refresh` (re-run `importDorkCatalog`).
  - Checklist: `GET /checklist?domain=` → rendered URLs grouped by category.
  - Providers: `GET /providers`, `PUT /providers/:name` (configure key/base),
    `POST /providers/:name/enable|disable`, mirroring the breach sources routes
    (env-locked keys read-only, redundant write → `409`).
  - Findings: `GET /findings` (filter by asset/category/severity/status),
    `GET /findings/:id`, `POST /findings/:id/acknowledge`,
    `POST /findings/:id/resolve`.
  - Scan: `POST /scan` → `202` (or `409` if one is running), `GET /scan`
    returns progress — the detached long-work contract the fleet scan uses.
  - Guard `requireReconEnabled` on the section via `reconMonitor.enabled`.
- **`mcp/tools.js`** — add recon tools to the one list: list/search dorks,
  generate a checklist, list recon findings, trigger a scan. (Registries over
  switches.)

### Console (`ui/`) — BFF + React, no imports from `src/`

New `ui/src/pages/recon/`, mirroring `pages/breach/`:
`ReconTabs`, `ReconOverview`, `ReconCatalog` (browse/search dorks + the checklist
generator), `ReconProviders` (configure search providers; env-pinned keys render
read-only), `ReconFindings`, `ReconFindingDetail`. The BFF proxies `/recon-monitor`
server-side with the injected `X-API-Key`, exactly as the breach pages do.

### Database — `db/migrations/016_recon_monitor.sql`

One transaction, applied on boot in filename order (after `015_breach_monitor`):

- `dork_templates` — `id` identity PK, `source`, `external_id`, `category`,
  `title`, `dork`, `description`, `severity_hint`, `tags jsonb`, `enabled bool`,
  `last_scanned_at timestamptz` (the budget cursor — nulls scan first),
  `created_at timestamptz`, `updated_at timestamptz`; `UNIQUE (source,
  external_id)`.
- `dork_findings` — `id` identity PK, `asset_id` FK → `monitored_assets`,
  `asset_value`, `template_id` FK → `dork_templates`, `category`, `provider`,
  `url`, `title`, `evidence_cipher` (AES-256-GCM), `evidence_hint`, `verdict`,
  `reason`, `severity`, `status`, `first_observed_at`, `observed_at` (bumped on
  every re-sighting by the upsert), `created_at`, `acknowledged_at`,
  `resolved_at`; `UNIQUE (asset_id, template_id, url)` drives the re-sighting
  upsert.
- `search_provider_config` — `name` PK, `key_cipher`, `base_url`, `hint`,
  `updated_at`, `updated_by` (mirrors `breach_source_config`).
- `search_provider_state` — `name` PK, `enabled bool`, `updated_at`,
  `updated_by`.

Scan progress reuses the existing `job_progress` path (no new table), as the
breach collect does.

### Configurability — the "both, configurable" requirement, explicit

- **Passive** (catalog + checklist) is available whenever `reconMonitor.enabled`
  is on (default on). No keys, no outbound calls.
- **Active** additionally requires at least one **configured and enabled** search
  provider *and* `reconMonitor.scanEnabled`. With no provider, the operator has a
  fully working passive feature and nothing fires outward — the degrade-safe gate
  a breach vendor source already demonstrates.
- Per-provider keys, the scan cron, the scan-enabled flag and the per-run query
  budget all follow env → database → `config.json` precedence; an env-pinned
  value turns its console field read-only.

### Documentation

- New `docs/recon-monitor.md`, and a row added to the `docs/README.md` index
  table (a page not listed there does not exist on the published site), next to
  the Breach Monitor row.
- Update `README.md` and `CLAUDE.md`'s architecture notes to name the Recon
  Monitor alongside the Breach Monitor.

## What is left to the builder

- Confirm each search provider's live endpoint, auth header and response shape
  at enablement; keep the mapping defensive (the SpyCloud connector is the
  reference).
- Fill the `DorkCategory → Severity` mapping table from the category list, in
  `classifyDorkSeverity.js`.
- Produce the bundled catalog snapshot (sourcing + normalization into
  `dork_templates` rows) and the refresh mechanism, within the provenance
  decision below.
- Console styling/polish to match the existing breach pages.
- Tests mirroring the breach suites: pure unit tests for
  `classifyDorkSeverity` and the checklist renderer; integration tests for the
  catalog store, finding dedupe/encryption, and the routes mounted via
  `createApp()` with a stub provider (no outbound call, no port opened).

## Open decisions (operator's call — to confirm before/at build)

1. **Catalog provenance.** Which GHDB snapshot and which collections to bundle,
   given their licenses (attribution recorded per template either way).
2. **Default scan cadence and query budget.** Proposed: every 12h,
   `reconMonitor.maxQueriesPerRun` default sized to one page of results per
   enabled template per domain. Confirm the budget and cadence against expected
   provider cost.
3. **First search provider(s) to implement.** Proposed order: Google CSE (cheap,
   low fidelity) + SerpAPI (faithful, paid); Bing third.
4. **Checklist generator scope.** Proposed: accept any domain the operator types
   (passive, no outbound). Confirm that arbitrary domains are acceptable there,
   since active mode is strictly own-assets-only.
