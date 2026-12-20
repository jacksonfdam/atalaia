# Cert Spotter and RDAP Surface Sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The attack-surface collection gains a redundant Certificate Transparency source (Cert Spotter) and a registration watch (RDAP), with alerts on a changed nameserver set and on an approaching expiry.

**Architecture:** Two new files under `src/infrastructure/recon/surface/` registered in `surfaceSourceRegistry.js`. RDAP facts are surface items of four new kinds, so the existing diff and change history cover them. The runner stops excluding a failed source's kinds from the upsert (it only withholds removals), lets a source say "answered, nothing to report" (`unavailable`), and sends owed alerts drained from the database.

**Tech Stack:** Node 24 ES modules, Express, Postgres (`pg`), Jest (ESM) with `TEST_DATABASE_URL` for integration, React/TypeScript console.

**Spec:** `docs/superpowers/specs/2026-12-20-surface-sources-design.md`

## Global Constraints

- pnpm only; ES modules with explicit `.js` extensions; `#app/*` maps to `./src/*`; the domain layer imports nothing external; `ui/` never imports from `src/`.
- Registries over switches: a source is a file **and** one `REGISTRY` entry; the only kind list is `SURFACE_KINDS`.
- Passive and read-only outward: nothing is ever sent to an owned host; only the domain name goes to Cert Spotter and the registry's RDAP server.
- Owned domains only (existing runner rule). RDAP stores **no contact data**: only registrar name, nameserver hosts, status strings and the expiration date are read from a response.
- Secrets (the Cert Spotter key) go through `searchProviderConfig.js`: encrypted at rest, never returned.
- Nothing unverified is claimed: an RDAP answer that lacks a kind's data makes that kind *unavailable* (never "removed", never alerted); a failed source withholds removals; neither reads as a shrinking surface.
- Both new sources ship **off** (`defaultEnabled: false`). New settings: `reconMonitor.registrationAlertsEnabled` (env `RECON_REGISTRATION_ALERTS_ENABLED`, default `true`, only effective once RDAP is on) and `reconMonitor.expiryWarnDays` (env `RECON_EXPIRY_WARN_DAYS`, default `30`).
- Commits: English, microcommits (one concern each, explicit `git add` paths, never `-A`), **no assistant attribution of any kind** (the user's global rule overrides any attribution reminder), PR body without a footer.
- Migration number: this branch is cut from `main` (latest 026). PR 149 uses 027. Name the file `027_recon_surface_registration.sql` and **renumber at merge** to the next free number; say so in the PR.
- Expected, trivial merge conflict with PR 149 in `src/infrastructure/notifiers/reconNotify.js` (both append functions).
- Tests: `pnpm test -- <path>`; integration with `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54622/postgres`. Console: `pnpm --filter atalaia-console run typecheck|build|test`.

## Review Focus

Failure modes the main tests of each task would not otherwise exercise; each has a test in the task named in brackets.

1. **A source that returns nothing is never read as "removed"**: a registry that redacts or empties `nameservers`, a TLD with no RDAP server, a subdomain asset, and a failed Cert Spotter must each leave existing items untouched and raise no alert [Tasks 2, 4].
2. **Baseline and repetition**: the first RDAP observation of a domain never alerts on nameservers, but an expiry already inside the window does; a second run alerts on neither again; a renewal (new expiry value) re-arms the expiry alert [Tasks 1, 5].
3. **Alert delivery crash-safety**: owed alerts survive a restart between "mark" and "send"; all channels failing leaves them owed; no channel configured clears them (so they do not queue forever) [Task 5].
4. **Two CT sources**: the same certificate from both is one item owned by the first reporter with stable `details`; crt.sh down means Cert Spotter still adds items and nothing is removed; both up and one item missing from both is removed [Tasks 2, 3].
5. **Odd or hostile responses**: RDAP contact entities are never stored; a non-hostname or oversized value is dropped; a malformed or unreachable bootstrap file is a **failure**, not an empty answer; Cert Spotter paging is capped and a 429 stops the source for the rest of the run [Tasks 3, 4].

---

### Task 1: Migration, store and the kinds

**Files:**
- Create: `db/migrations/027_recon_surface_registration.sql`
- Modify: `src/infrastructure/recon/surfaceStore.js`, `src/infrastructure/recon/surfaceSourceRegistry.js` (only `SURFACE_KINDS`)
- Test: `tests/integration/recon/surface.test.js` (extend)

**Interfaces:**
- Produces: `SURFACE_KINDS = ['subdomain','certificate','port','service','registrar','nameserver','status','expiry']`.
- Produces: `owedSurfaceAlerts({ warnDays, now = new Date() }) → Promise<{ nameservers: Array<{ assetId: number, assetValue: string, runId: number|null, added: string[], removed: string[], changeIds: number[] }>, expiries: Array<{ itemId: number, assetId: number, assetValue: string, date: string, daysLeft: number }> }>` (`date` is `YYYY-MM-DD`; `daysLeft` negative when past).
- Produces: `clearSurfaceAlerts({ changeIds = [], itemIds = [] }) → Promise<void>` (clears `alert_owed` on the changes, sets `alerted_at = now()` on the items).
- `reconcileSurface({ assetId, runId, kinds, items })` keeps its signature and semantics, plus: nameserver changes are written with `alert_owed = true` when the asset already had a `nameserver` item first seen in an earlier run (checked before the upserts, inside the transaction).

- [ ] **Step 1: Write the failing integration tests** in `surface.test.js` (inside the existing `describe`, same schema helpers): `migration widens the kind check and old items survive`; `an item of each new kind can be reconciled`; `first nameserver observation owes no alert`; `a later added or removed nameserver owes one alert listing both sides, grouped by asset and run`; `clearSurfaceAlerts clears it and owedSurfaceAlerts is then empty`; `expiry inside warnDays is owed once, outside is not, past is owed`; `a renewed expiry (new value) is owed again after the old one was cleared`; `a removed expiry item is never owed`; `owed alerts exclude a non-owned asset`.
- [ ] **Step 2: Run** `TEST_DATABASE_URL=… pnpm test -- tests/integration/recon/surface.test.js`. Expected: FAIL (check constraint violation on `registrar`, missing exports).
- [ ] **Step 3: Write the migration**: drop and recreate the `kind` CHECK on `recon_surface_items` with the eight kinds; `ALTER TABLE recon_surface_items ADD COLUMN alerted_at timestamptz`; `ALTER TABLE recon_surface_changes ADD COLUMN alert_owed boolean NOT NULL DEFAULT false`; a partial index on `recon_surface_changes (alert_owed) WHERE alert_owed`. Idempotent (`IF NOT EXISTS` / named constraint drop), one transaction.
- [ ] **Step 4: Implement** the store changes and `SURFACE_KINDS` per the Interfaces block. Expiry value validity is checked in SQL (`value ~ '^\d{4}-\d{2}-\d{2}$'`) before casting, so a bad row can never throw.
- [ ] **Step 5: Run** the integration file and the whole `tests/integration/recon`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(recon): store registration facts as surface items, and the alerts they owe` (explicit paths).

---

### Task 2: The runner — redundancy, `unavailable`, rate-limit stop

**Files:**
- Create: `src/infrastructure/recon/surface/sourceErrors.js`
- Modify: `src/application/runSurfaceScan.js`
- Test: `tests/unit/application/runSurfaceScan.test.js` (extend and adjust)

**Interfaces:**
- Produces: `class SourceRateLimited extends Error` in `sourceErrors.js`, constructor `(message, { retryAfterSeconds = null } = {})`.
- Produces (collect contract, documented in the registry typedef): `collect(asset, context)` returns `Item[]` **or** `{ items: Item[], unavailable?: Record<string, string> }` where `unavailable` maps a kind to a human reason.
- Runner behaviour: (a) all found items are passed to `reconcileSurface` regardless of failures; (b) `kinds` passed = kinds where **every** source reporting the kind answered for this domain, none marked it `unavailable`, and none was stopped for the run; (c) the **first** item for a `(kind, value)` key is kept (registry order), not the last; (d) a source that throws `SourceRateLimited` is skipped for the remaining domains of this run and counts as failed for its kinds; (e) `unavailable` is **not** an error: the run stays `ok` and its `summary.unavailable` is `Array<{ domain: string, source: string, kind: string, reason: string }>`; (f) after the loop the runner calls `deps.sendSurfaceAlerts()` (Task 5) in a try/catch that only logs.

- [ ] **Step 1: Write the failing tests** (mock `reconcileSurface` as the existing ones do): `upserts items from a healthy source even when another source for the same kind failed, and withholds removal of that kind`; `the first source's item wins a shared key`; `an unavailable kind is not reconciled, not an error, and is listed in summary.unavailable`; `a kind answered by every source is reconciled`; `a SourceRateLimited source is not called for later domains and the run is partial`; `sendSurfaceAlerts failing does not fail the run`; `a single-source setup behaves exactly as before` (re-assert the existing happy-path expectations).
- [ ] **Step 2: Run** `pnpm test -- tests/unit/application/runSurfaceScan.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `sourceErrors.js` and the runner changes. Update the existing test that asserted a failed source's kinds are excluded from the upsert, to the new rule; keep its "partial with the reason" assertion.
- [ ] **Step 4: Run** the unit file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): redundant surface sources withhold removals, never additions` and, separately, `feat(recon): a source can say a domain has no data without failing the run` if the diff splits cleanly; otherwise one commit.

---

### Task 3: The Cert Spotter source

**Files:**
- Create: `src/infrastructure/recon/surface/certspotter.js`
- Modify: `src/infrastructure/recon/surfaceSourceRegistry.js` (descriptor, `keyOptional`, `describeSurfaceSources`, rename `surfaceSourceRequiresKey` → `surfaceSourceTakesKey`), `src/interface/http/reconSurfaceRoutes.js` (use the renamed helper)
- Test: `tests/unit/infrastructure/recon/certspotter.test.js`, `tests/unit/infrastructure/recon/surfaceSourceRegistry.test.js`

**Interfaces:**
- Produces: `export const kinds = ['subdomain', 'certificate']`; `parseIssuances(domain, issuances, { now = new Date() } = {}) → Array<{ kind, value, details }>` (pure); `collect(asset, { fetchPage = defaultFetchPage, resolveKey = resolveProviderKey } = {}) → Promise<Item[]>`.
- `fetchPage(url, { apiKey }) → Promise<{ status: number, retryAfter: string|null, body: any }>` is the injectable HTTP seam, built on `globalThis.fetch` directly (so status and `Retry-After` are readable; `requestJson` hides them).
- Descriptor: `{ name: 'certspotter', label: 'Cert Spotter (SSLMate CT)', kinds: ['subdomain','certificate'], requiresKey: false, keyOptional: true, defaultEnabled: false, note: … }`; the note states what is sent (the domain name), that a key is optional and without one queries are rate limited, and that terms have not been reviewed.
- Request: `https://api.certspotter.com/v1/issuances?domain=<d>&include_subdomains=true&expand=dns_names&expand=serial_number`, `Authorization: Bearer <key>` when a key exists, `after=<last id>` paging until an empty array, capped at `MAX_PAGES = 10` constant.
- Names extracted, scoped, hostname-validated, wildcard-reduced and capped exactly as `crtsh.js` (reuse its constants/regex by exporting them from a shared place rather than copying: move `HOSTNAME`, `MAX_SUBDOMAINS`, `MAX_CERTIFICATES`, `NAMES_KEPT` and the in-scope test into `surface/ctCommon.js`, imported by both; `crtsh.js` behaviour must not change). Only unexpired, non-revoked issuances yield certificates. `value` = the serial normalised to crt.sh's form (**decide from the fixtures**: compare real crt.sh `serial_number` and Cert Spotter `serial_number` strings; if they cannot be made identical, emit no `certificate` items and say so in the descriptor note — ledger the ruling).
- Errors: any non-2xx, network error or non-array body **throws**; status 429, or a non-2xx with `Retry-After`, throws `SourceRateLimited`.

- [ ] **Step 1: Write failing tests**: `parseIssuances` table tests from an inline fixture (subdomains scoped to the apex, wildcard reduced, out-of-scope and non-hostname names dropped, expired and revoked excluded, certificate details contain issuer and names but nothing else, caps honoured); `collect` with a fake `fetchPage`: pages until empty, stops at `MAX_PAGES`, sends the Bearer header only when a key resolves, 429 → `SourceRateLimited` with `retryAfterSeconds`, 500 → plain Error, a non-array body → Error; registry tests: both new descriptors load via `listSurfaceSources`, kinds are in `SURFACE_KINDS`, `describeSurfaceSources` marks `keyOptional` and never contains a key.
- [ ] **Step 2: Run** `pnpm test -- tests/unit/infrastructure/recon`. Expected: FAIL.
- [ ] **Step 3: Implement** `ctCommon.js` (move, no behaviour change; the existing crt.sh tests, wherever they live, stay green), `certspotter.js`, the registry entry and `keyOptional` plumbing, and the route rename.
- [ ] **Step 4: Run** the unit tests for recon and the route tests that touch `/surface/sources`. Expected: PASS.
- [ ] **Step 5: Commit** `refactor(recon): share the CT name extraction between sources`, then `feat(recon): Cert Spotter as a second Certificate Transparency source`.

---

### Task 4: The RDAP source

**Files:**
- Create: `src/infrastructure/recon/surface/rdap.js`
- Modify: `src/infrastructure/recon/surfaceSourceRegistry.js` (descriptor only)
- Test: `tests/unit/infrastructure/recon/rdap.test.js`

**Interfaces:**
- Produces: `export const kinds = ['registrar', 'nameserver', 'status', 'expiry']`; `baseUrlsFor(domain, bootstrap) → string[]` (pure; last label of the domain matched against `bootstrap.services[i][0]`, base URLs from `[i][1]`, `https` first, each normalised to end with `/`); `parseDomain(name, rdap) → { items: Item[], unavailable: Record<string,string> }` (pure); `collect(asset, { fetchJson = requestJson, getBootstrap = loadBootstrap } = {}) → Promise<{ items, unavailable }>`; `loadBootstrap({ fetchJson, now })` with a module-level 24 h cache and `resetBootstrapCache()` for tests.
- Descriptor: `{ name: 'rdap', label: 'RDAP (domain registration)', kinds, requiresKey: false, defaultEnabled: false, note: … }`; the note says the query goes to the domain's own registry, no contact data is read or stored, and the asset must be the registered domain.
- `parseDomain`: `registrar` ← name of the entity whose `roles` include `registrar` (from `vcardArray` `fn`, falling back to the entity `handle`); `nameserver` ← each `nameservers[].ldhName`, lower-cased, hostname-validated; `status` ← each string of `status`; `expiry` ← the `events` entry with `eventAction === 'expiration'`, as `YYYY-MM-DD`. A kind whose data is absent, empty or invalid goes to `unavailable[kind]` with a reason and yields no items. Items carry `details: {}`.
- `collect`: asset value not a valid hostname or no base URL for its TLD → everything unavailable with the reason (`no RDAP server for .tld`); HTTP 404 from the registry → everything unavailable (`the registry has no record for this exact name; add the registered domain to watch its registration`); bootstrap unreachable or malformed, or any other non-2xx or network error → **throw** (failure). Requests use `Accept: application/rdap+json`.

- [ ] **Step 1: Write failing tests** from inline fixtures: full response maps to the four kinds; contact entities with personal data present → **no item contains any of that data** (assert on the whole items JSON); redacted/empty/missing `nameservers` → `nameserver` unavailable and the other kinds still reported; missing expiration → `expiry` unavailable; two base URLs prefer `https`; `baseUrlsFor` for a TLD with several labels (`co.uk` asset → matches `uk`) and an unknown TLD → `[]`; bootstrap cached within 24 h and refetched after; malformed bootstrap throws; 404 → all unavailable and not an error; 500 throws; a subdomain asset gets whatever the registry says (404 in the test) → unavailable with the "registered domain" hint.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement** `rdap.js` and the registry descriptor.
- [ ] **Step 4: Run** `pnpm test -- tests/unit/infrastructure/recon`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): RDAP registration facts as surface items`.

---

### Task 5: Alerts

**Files:**
- Create: `src/application/sendSurfaceAlerts.js`
- Modify: `src/infrastructure/settings.js` (two settings), `src/infrastructure/notifiers/reconNotify.js` (append `summarizeSurfaceAlert`, `notifySurfaceAlert`), `src/interface/worker.js` or `src/infrastructure/queue/workers.js` only if the runner's default `sendSurfaceAlerts` needs wiring (it should not: Task 2's runner imports it)
- Test: `tests/unit/application/sendSurfaceAlerts.test.js`, `tests/unit/infrastructure/surfaceAlertNotify.test.js`

**Interfaces:**
- Produces: `summarizeSurfaceAlert(alert) → { title, text }` where `alert` is `{ type: 'nameservers', assetValue, added, removed }` or `{ type: 'expiry', assetValue, date, daysLeft }`; the nameserver text is marked urgent and lists both sides, the expiry text says "expires in N days" / "expired N days ago". Contains no contact data (there is none to hold).
- Produces: `notifySurfaceAlert(alert) → Promise<Array<{ channel: string, ok: boolean }>>` using the same channel helpers and `deliver` as `notifyReconFinding` (pass `{ id: 'surface-<type>-<assetValue>' }` where the helpers log `finding.id`).
- Produces: `sendSurfaceAlerts(deps = {}) → Promise<{ sent: number, failed: number }>`: returns `{ sent: 0, failed: 0 }` and does nothing unless `reconMonitor.registrationAlertsEnabled` is true; reads `owedSurfaceAlerts({ warnDays: await getSetting('reconMonitor.expiryWarnDays') })`; for each alert calls `notifySurfaceAlert`; **clears** (`clearSurfaceAlerts`) when the results array is empty (no channel configured) or any channel is `ok`; leaves it owed when every channel failed; one alert failing never stops the rest.
- Settings registered exactly as in Global Constraints, with `label` and `help` (help says "only effective while the RDAP source is on").

- [ ] **Step 1: Write failing tests**: `summarizeSurfaceAlert` text for both types, including singular day; `sendSurfaceAlerts`: disabled → no read, no send; sends one nameserver alert per asset/run and clears its `changeIds`; expiry sent once and cleared via `itemIds`; all channels failed → nothing cleared; no channels (empty results) → cleared; one throwing notify does not stop the others and is counted `failed`; `warnDays` comes from the setting; settings registry test that both keys exist with the stated env names and defaults.
- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement** the notifier additions (append only, no change to existing functions), the use case and the settings.
- [ ] **Step 4: Run** the new unit files plus `tests/unit/infrastructure` settings tests. Expected: PASS. Then extend `tests/integration/recon/surface.test.js` with `a crash between mark and send: owedSurfaceAlerts still returns the alert after a fresh process state` (call `owedSurfaceAlerts` twice without clearing) and `end to end: a run that changes the nameservers owes one alert, sendSurfaceAlerts with a stubbed notifier clears it, a second run owes none`.
- [ ] **Step 5: Commit** `feat(recon): alert on a changed nameserver set and an approaching expiry`.

---

### Task 6: API payload and console

**Files:**
- Modify: `src/interface/http/reconSurfaceRoutes.js` (nothing but the already-renamed helper if Task 3 left it; confirm `kind` validation accepts the new kinds through `SURFACE_KINDS`), `src/interface/mcp/tools.js` (only if a surface tool lists kinds literally: grep `subdomain` there and use `SURFACE_KINDS`)
- Modify: `ui/src/pages/recon/types.ts` (`SurfaceKind` gains the four kinds; source type gains `keyOptional: boolean`; run summary type gains `unavailable?: Array<{ domain: string; source: string; kind: string; reason: string }>`), `ui/src/pages/recon/ReconSurface.tsx`, `ui/src/pages/recon/SurfaceSources.tsx`
- Test: `tests/integration/recon/surface.test.js` (API), console typecheck/build/test

**Interfaces:**
- API: `GET /recon-monitor/surface?kind=nameserver` is accepted; the sources endpoint includes `keyOptional` per source; `GET /runs?kind=surface` returns `summary.unavailable` as stored. No new routes.
- Console: in each domain window, a **Registration** section after the existing kind sections, rendered from items of kinds `registrar|nameserver|status|expiry`: registrar name, nameservers (with **New** marks via the existing `isNew`), status flags, and the expiry date with "N days left" — highlighted (`warn` style) when within `reconMonitor.expiryWarnDays` or past (the console reads the setting from the existing settings payload; if that is not already loaded on this page, default the highlight to 30 days and say so in a comment). When the last run's `summary.unavailable` lists the domain, the section shows "No registration data: <reason>". The generic per-kind sections keep rendering only `subdomain|certificate|port|service`. `SurfaceSources.tsx` shows "key optional: without one, rate limited" for `keyOptional` sources and allows saving a key for them.

- [ ] **Step 1: Write failing API tests**: `/surface?kind=expiry` returns 200 and `?kind=bogus` still 400; `/surface/sources` lists `certspotter` and `rdap` with `keyOptional` true/false and no key material; `PUT /surface/sources/certspotter { apiKey }` is accepted (it takes an optional key), `PUT /surface/sources/rdap { apiKey }` is 400 (`rdap takes no key`); `GET /runs?kind=surface` returns a stored `summary.unavailable`.
- [ ] **Step 2: Run** the integration file. Expected: FAIL.
- [ ] **Step 3: Implement** the API bits (small) and the console changes.
- [ ] **Step 4: Run** the integration file, then `pnpm --filter atalaia-console run typecheck`, `build`, `test`. Expected: PASS.
- [ ] **Step 5: Look at the console** the way the dork-linter task did (a throwaway harness with `fetch` stubbed, deleted afterwards, any dev server you start stopped): seed one domain with registrar, two nameservers, one status, an expiry 10 days out, and a second domain listed in `summary.unavailable`; confirm the Registration section renders both, the near expiry is highlighted, and nothing else on the page changed. State plainly in the ledger that the real page behind the BFF session was not seen.
- [ ] **Step 6: Commit** `feat(console): show a domain's registration beside its surface` (and the API change in its own commit if it is more than a line).

---

### Task 7: Documentation

**Files:**
- Modify: `docs/recon-monitor.md` (sources table, a "Registration watch" paragraph, settings table, the redundancy rule, the API table's kinds), `README.md` (one line), `CLAUDE.md` (the "Nothing unverified is claimed" bullet and the recon-surface mention of kinds), `docs/queues.md` only if the runner's schedule text changes (it should not)

**Interfaces:** none.

- [ ] **Step 1: Write** the docs: the two sources with what is sent where and the licence/terms caveat for Cert Spotter; the redundancy rule ("a failed source withholds removals, never additions"); the Registration watch (what is read, **what is never stored**, the registered-domain requirement and the `no RDAP data` outcome, the two alert events, why the first nameserver observation never alerts, the two settings with their env names); `CLAUDE.md`: "an RDAP lookup with no data is `unavailable`, never an empty registration".
- [ ] **Step 2: Verify** `node docs/site/build.mjs` succeeds.
- [ ] **Step 3: Commit** `docs(recon): document Cert Spotter, RDAP and the registration alerts`.

---

### Final: whole-branch verification

- [ ] Run the full suite with the database (`TEST_DATABASE_URL=… pnpm test`), `pnpm --filter atalaia-console run typecheck|build|test`, `node docs/site/build.mjs`. Expected: all pass.
- [ ] Re-read the spec's Anti-goals against the diff: no contact data stored or returned, a second CT source never makes the surface fail more often, an outage never reads as shrinking, the first nameserver observation never alerts, nothing changes for an operator who enables neither source. Do **not** run `atalaia.sh up` against the user's running stack (it would apply the migration to their dev database) without asking.
