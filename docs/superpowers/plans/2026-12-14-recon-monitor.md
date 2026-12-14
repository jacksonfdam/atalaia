# Recon Monitor (Google Dork / GHDB) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Recon Monitor subsystem to Atalaia — a passive dork catalog + per-domain recon checklist, plus a configurable active scan that runs catalog dorks against pluggable search-provider APIs for the operator's own monitored domains and raises findings.

**Architecture:** The Breach Monitor's shape applied to a new question. A provider registry (pluggable, like `feedRegistry`/`breachSourceRegistry`), encrypted per-provider config with env precedence, `MonitoredAsset` (`kind=DOMAIN`) as targets, a detached exclusive queue job with `202`/`409`/progress, evidence encrypted at rest with a masked hint, the existing notifier layer. Passive is always on; active is gated on a configured+enabled provider. Findings carry the `OPEN/ACK/RESOLVED` lifecycle directly (no separate incident table).

**Tech Stack:** Node 24+ ESM, Express, Postgres (`pg`), pg-boss queue, Jest (`--experimental-vm-modules`), React + BFF console. pnpm only.

**Spec:** `docs/superpowers/specs/2026-12-14-recon-monitor-dork-feature-design.md`

## Global Constraints

- pnpm only; Node 24+, pnpm 11+. Never `npm`/`yarn`.
- ES modules with explicit `.js` import extensions; `#app/*` maps to `./src/*`.
- `src/domain/` has **zero external imports**.
- Registries over switches: a new provider/queue/MCP tool means add the file **and** register it in the one list. Never a second list.
- Everything async. A promise where a value was expected is the trap: no async route/handler **factory**, nothing reads the DB at import time.
- Secrets encrypted at rest (`crypto.js`), never returned: API exposes `hasKey` + masked `hint` only.
- Config precedence env → database → `config.json`. An env-pinned value makes its console field read-only; a redundant write returns `409`.
- Read-only outward: recon only *reads* search results; never fetches/probes the exposed resource, never writes to any external service.
- Long work (the scan) is a detached job: `202`, refuse concurrent with `409`, report progress on `GET` at the same path.
- Active queries are scoped to the operator's own `MonitoredAsset` domains only.
- All written output (code, comments, docs, commits) in English. Commits carry **no** assistant attribution. Stage explicit file sets per commit.
- Integration suites need `TEST_DATABASE_URL`; each takes its own Postgres + pg-boss schema. Use the `describeWithDatabase` helper (see `tests/integration/api/breachRoutes.test.js`).

## Review Focus

- **Foreign-`site:` template in active mode.** A catalog dork that already pins a different `site:`/host must be skipped in active scanning (it cannot be scoped to the asset) — otherwise active mode queries a domain the operator does not own. Pinned in Task 12 and Task 14 tests.
- **Off-domain result row.** A low-fidelity provider (CSE) can widen a query and return rows whose host is not the queried domain or a subdomain; those must be dropped, never recorded. Pinned in Task 12.
- **RESOLVED finding reappears.** A re-sighting of a `RESOLVED` finding must not reopen it and must not re-notify; `observed_at` bumps, `status` stays. Pinned in Task 11 and Task 13.
- **Env-pinned provider key.** When `<NAME>_API_KEY` is set, the console field is read-only and a key write returns `409`. Pinned in Task 15.
- **Plaintext secret in a snippet.** A snippet carrying a credential must never appear in any API response or alert — encrypted at rest, masked hint only. Pinned in Task 11 and Task 13.

---

### Task 1: Domain — `DorkCategory` enum and `DorkTemplate`, `DorkFinding` entities

**Files:**
- Create: `src/domain/enums/DorkCategory.js`
- Create: `src/domain/entities/DorkTemplate.js`
- Create: `src/domain/entities/DorkFinding.js`
- Test: `tests/unit/domain/DorkCategory.test.js`, `tests/unit/domain/DorkTemplate.test.js`, `tests/unit/domain/DorkFinding.test.js`

**Interfaces:**
- Produces: `DorkCategory` (frozen object), `isValidDorkCategory(c): boolean`, `normalizeDorkCategory(raw): string|null` — mirror `AssetKind.js`. Categories: `FILES_JUICY_INFO`, `FILES_PASSWORDS`, `SENSITIVE_DIRECTORIES`, `LOGIN_PORTALS`, `WEB_SERVER_DETECTION`, `ERROR_MESSAGES`, `VULNERABLE_FILES`, `ADVISORIES_VULNS`, `NETWORK_VULN_DATA`, `FOOTHOLDS`, `ONLINE_DEVICES`, `OTHER`.
- Produces: `DorkTemplate` entity with `{ id, source, externalId, category, title, dork, description, severityHint, tags, enabled, lastScannedAt, createdAt, updatedAt }`; normalizes `category` via `normalizeDorkCategory`, `enabled` to a real boolean.
- Produces: `DorkFinding` entity with `{ id, assetId, assetValue, templateId, category, provider, url, title, evidenceHint, verdict, reason, severity, status, firstObservedAt, observedAt, createdAt }`; normalizes `severity` via `normalizeSeverity`, `status` via `normalizeStatus`; `isVerified()` returns `verdict === 'match'`. Raw snippet is never a field.

- [ ] **Step 1: Write the failing tests**

```js
import { describe, test, expect } from '@jest/globals';
const { DorkCategory, normalizeDorkCategory } = await import('#app/domain/enums/DorkCategory.js');
// normalizeDorkCategory('login_portals') === DorkCategory.LOGIN_PORTALS
// normalizeDorkCategory('nonsense') === null
```
```js
const DorkTemplate = (await import('#app/domain/entities/DorkTemplate.js')).default;
// new DorkTemplate({ category: 'files_passwords', enabled: 1 }) → category FILES_PASSWORDS, enabled === true
```
```js
const DorkFinding = (await import('#app/domain/entities/DorkFinding.js')).default;
// new DorkFinding({ severity: 'high', status: 'open', verdict: 'match' }).isVerified() === true, severity 'HIGH', status 'OPEN'
// unknown verdict 'unverified' → isVerified() === false
```

- [ ] **Step 2: Run tests, verify they fail** — `pnpm test -- DorkCategory DorkTemplate DorkFinding` → FAIL (modules not found).
- [ ] **Step 3: Implement the enum and entities**, mirroring `src/domain/enums/AssetKind.js`, `src/domain/entities/MonitoredAsset.js` and `src/domain/entities/BreachFinding.js`. Domain files import only from `../enums/`.
- [ ] **Step 4: Run tests, verify they pass.**
- [ ] **Step 5: Commit** — `git add src/domain/enums/DorkCategory.js src/domain/entities/DorkTemplate.js src/domain/entities/DorkFinding.js tests/unit/domain/Dork*.test.js && git commit -m "feat(recon): add DorkCategory enum and Dork entities"`

---

### Task 2: Migration `016_recon_monitor.sql`

**Files:**
- Create: `db/migrations/016_recon_monitor.sql`
- Test: `tests/integration/api/reconMigration.test.js`

**Interfaces:**
- Produces four tables (exact columns from the spec's Database section): `dork_templates` (`UNIQUE (source, external_id)`, `last_scanned_at`), `dork_findings` (`UNIQUE (asset_id, template_id, url)`, `first_observed_at`, `observed_at`, `evidence_cipher`, `evidence_hint`, `status`), `search_provider_config`, `search_provider_state`. Mirror `db/migrations/015_breach_monitor.sql` column types (identity PKs, `timestamptz`, real booleans, `jsonb` for `tags`).

- [ ] **Step 1: Write the failing test** — a `describeWithDatabase` test that queries `information_schema.tables` for the four table names and `information_schema.columns` for `dork_templates.last_scanned_at` and `dork_findings.evidence_cipher`.
- [ ] **Step 2: Run it, verify it fails** — `TEST_DATABASE_URL=… pnpm test -- reconMigration` → FAIL (tables absent).
- [ ] **Step 3: Write the migration.** One transaction (the runner wraps each file). `CREATE TABLE IF NOT EXISTS`. FK `dork_findings.asset_id → monitored_assets(id)`, `dork_findings.template_id → dork_templates(id)`. Header comment in the style of `015` explaining the evidence-encryption discipline.
- [ ] **Step 4: Run it, verify it passes.**
- [ ] **Step 5: Commit** — `git add db/migrations/016_recon_monitor.sql tests/integration/api/reconMigration.test.js && git commit -m "feat(recon): add recon monitor schema migration"`

---

### Task 3: `dorkTemplateStore.js`

**Files:**
- Create: `src/infrastructure/recon/dorkTemplateStore.js`
- Test: `tests/integration/api/dorkTemplateStore.test.js`

**Interfaces:**
- Consumes: `pool.js` (`query`, `queryOne` — named `@param` bindings), `DorkTemplate`.
- Produces: `upsertTemplate(input): Promise<DorkTemplate>` (upsert by `(source, external_id)`; never clears an operator-set `enabled=false`), `listTemplates({ category?, search?, enabledOnly? }): Promise<DorkTemplate[]>`, `setTemplateEnabled(id, enabled): Promise<DorkTemplate>`, `templatesForScan(limit): Promise<DorkTemplate[]>` (enabled only, ordered `last_scanned_at ASC NULLS FIRST, id`), `stampScanned(ids: number[]): Promise<void>` (sets `last_scanned_at = now()`).

- [ ] **Step 1: Write the failing tests** — upsert twice with the same `(source, externalId)` yields one row and the second call's fields; `upsertTemplate` does not flip an existing `enabled=false` back to true; `templatesForScan(2)` returns the two least-recently-scanned enabled rows, nulls first; `stampScanned` moves a row to the back of that order.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement**, mirroring `src/infrastructure/breach/monitoredAssetStore.js` for the store shape and `@param` binding style.
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** — `… -m "feat(recon): add dork template store"`

---

### Task 4: Bundled catalog + `importDorkCatalog`

**Files:**
- Create: `src/infrastructure/recon/catalogData/seed.json` (a small curated starter set — ~20 dorks spanning the categories, each `{ source, externalId, category, title, dork, description, severityHint, tags }`, with provenance in `source`)
- Create: `src/infrastructure/recon/dorkCatalog.js` (reads `seed.json`; read-through access)
- Create: `src/application/importDorkCatalog.js`
- Test: `tests/integration/api/importDorkCatalog.test.js`

**Interfaces:**
- Consumes: `dorkTemplateStore.upsertTemplate`, the seed data.
- Produces: `importDorkCatalog(): Promise<{ imported: number, total: number }>` — idempotent; `loadSeed(): DorkTemplate[]` from `dorkCatalog.js`.

> The full GHDB/collection snapshot is an Open Decision in the spec; this task ships a curated starter seed so the feature works end-to-end. Replacing/expanding the seed is later, within that decision.

- [ ] **Step 1: Write the failing test** — running `importDorkCatalog()` twice leaves `listTemplates()` count equal to the seed length (idempotent).
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement.** `dorkCatalog.js` reads the JSON (not at import time — export a function). `importDorkCatalog` upserts each seed row.
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** — `… -m "feat(recon): seed and import the dork catalog"`

---

### Task 5: Query scoping + `generateReconChecklist`

**Files:**
- Create: `src/application/reconQuery.js` (pure scoping helper)
- Create: `src/application/generateReconChecklist.js`
- Test: `tests/unit/application/reconQuery.test.js`, `tests/unit/application/generateReconChecklist.test.js`

**Interfaces:**
- Produces: `scopeDork(dork: string, domain: string): { query: string | null, skipped: boolean, reason?: string }` — returns `query = \`site:${domain} ${dork}\`` normally; when `dork` already contains a `site:` pinning a different host, returns `{ query: null, skipped: true, reason: 'template pins a foreign site:' }`.
- Produces: `generateReconChecklist(domain, templates): { category, items: [{ title, query, url, skipped, reason? }] }[]` — groups enabled templates by category, applies `scopeDork`, builds `url = \`https://www.google.com/search?q=${encodeURIComponent(query)}\`` for non-skipped items. Pure; no I/O.

- [ ] **Step 1: Write the failing tests** — `scopeDork('filetype:env DB_PASSWORD', 'ex.com')` → `query === 'site:ex.com filetype:env DB_PASSWORD'`; `scopeDork('site:other.com inurl:admin', 'ex.com')` → `skipped === true`; `generateReconChecklist` groups by category and encodes the URL.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement** both. `src/domain/` stays untouched; these are application helpers.
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** — `… -m "feat(recon): scope dorks to a domain and build the recon checklist"`

---

### Task 6: `reconRoutes.js` — passive endpoints, gate, settings

**Files:**
- Create: `src/interface/http/reconRoutes.js`
- Modify: `src/interface/http/apiRoutes.js` (import + `router.use('/recon-monitor', createReconRoutes())`)
- Modify: `src/infrastructure/settings.js` (`WRITABLE_SETTINGS`: add `reconMonitor.enabled` default true, `reconMonitor.scanEnabled` default false, `reconMonitor.scanCron`, `reconMonitor.maxQueriesPerRun`)
- Test: `tests/integration/api/reconRoutes.test.js`

**Interfaces:**
- Consumes: `dorkTemplateStore`, `importDorkCatalog`, `generateReconChecklist`, `getSetting`.
- Produces: `createReconRoutes(): Router` (a **non-async** factory). Endpoints: `GET /catalog` (query `category`,`search`), `GET /catalog/categories`, `PATCH /catalog/:id` (`{enabled}`), `POST /catalog/refresh`, `GET /checklist?domain=`. `requireReconEnabled` middleware → `404` when `reconMonitor.enabled` is false, mirroring `requireBreachEnabled`.

- [ ] **Step 1: Write the failing tests** (`describeWithDatabase`, mounting `createApp()` with a stub cache like `breachRoutes.test.js`): with `reconMonitor.enabled=false`, `GET /recon-monitor/catalog` → 404; enabled, after import, `GET /catalog` lists templates and `GET /checklist?domain=ex.com` returns grouped scoped URLs.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement** the routes (factory **not** async — build handlers that await inside), mirroring `breachRoutes.js`. Register the mount and the settings keys.
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** — `… -m "feat(recon): serve the dork catalog and checklist over the API"`

---

### Task 7: Console — passive pages

**Files:**
- Create: `ui/src/pages/recon/ReconTabs.tsx`, `ReconOverview.tsx`, `ReconCatalog.tsx` (browse/search + checklist generator)
- Modify: the console router/nav to add the Recon section; the BFF to proxy `/recon-monitor`
- Test: `ui` typecheck + a light render test under `ui` (mirror an existing breach page test if present)

**Interfaces:**
- Consumes: the `/recon-monitor` BFF routes.

- [ ] **Step 1: Write the failing test** — a render test asserting `ReconCatalog` shows a checklist group heading given stub data (mirror the nearest existing breach page test; if none, a minimal mount test).
- [ ] **Step 2: Run, verify fail** — `pnpm --filter atalaia-console run test` (or the console's test command).
- [ ] **Step 3: Implement** the pages and BFF proxy, mirroring `ui/src/pages/breach/*` and its BFF proxy (inject `X-API-Key` server-side).
- [ ] **Step 4: Verify** — render test passes and `pnpm --filter atalaia-console run typecheck` is clean.
- [ ] **Step 5: Commit** — `… -m "feat(recon): add the passive recon console (catalog + checklist)"`

> Passive feature is now shippable end-to-end. Active mode follows.

---

### Task 8: `classifyDorkSeverity.js`

**Files:**
- Create: `src/application/classifyDorkSeverity.js`
- Test: `tests/unit/application/classifyDorkSeverity.test.js`

**Interfaces:**
- Produces: `classifyDorkSeverity({ category, providerFidelity, resultCount }): string` (a `Severity`). Base from category: `FILES_PASSWORDS`/`FILES_JUICY_INFO` → `CRITICAL`; `VULNERABLE_FILES`/`ERROR_MESSAGES`/`NETWORK_VULN_DATA` → `HIGH`; `LOGIN_PORTALS`/`SENSITIVE_DIRECTORIES`/`ADVISORIES_VULNS`/`FOOTHOLDS` → `MEDIUM`; `WEB_SERVER_DETECTION`/`ONLINE_DEVICES`/`OTHER` → `LOW`. Pure, like `classifyBreachSeverity.js`. (A low-fidelity provider does not raise severity; it only drives `verdict` in Task 12.)

- [ ] **Step 1: Write the failing tests** — one per base category band, asserting the `Severity` value.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement** (pure), mirroring `classifyBreachSeverity.js`.
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** — `… -m "feat(recon): classify dork finding severity"`

---

### Task 9: Provider config, state, registry

**Files:**
- Create: `src/infrastructure/recon/searchProviderConfig.js`, `searchProviderState.js`, `searchProviderRegistry.js`
- Test: `tests/integration/api/searchProviderRegistry.test.js`

**Interfaces:**
- Consumes: `crypto.js` (`encrypt`,`decrypt`,`maskSecret`,`canEncrypt`), `pool.js`.
- Produces (mirroring `breachSourceConfig.js`/`breachSourceState.js`/`breachSourceRegistry.js`):
  - config: `resolveProviderKey(name): Promise<{apiKey, baseUrl}>`, `describeProvider(name): Promise<{hasKey,hint,envLocked}>`, `saveProviderConfig(name,input,changedBy)`, `envKeyFor(name)`, `isEnvLocked(name)`.
  - state: `listOverrides`, `setEnabled`, `clearOverride`.
  - registry: `REGISTRY` with descriptors `googlecse` (fidelity `low`), `serpapi` (fidelity `high`), `bing` (fidelity `medium`), each `{ name, label, kind:'search', fidelity, load, defaultEnabled:false, disabledReason }`; `listProviders()`, `enabledProviders()`, `collectableProviders()` (enabled **and** configured), `getProvider(name)`, `describeProviderStatus(provider)`, `setProviderEnabled`, `resetProvider`.

- [ ] **Step 1: Write the failing tests** — `saveProviderConfig('serpapi',{apiKey:'x'})` then `describeProvider` returns `hasKey:true` and a masked hint, never the key; `collectableProviders()` excludes an enabled provider with no key; an env-pinned key makes `isEnvLocked` true.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement**, mirroring the three breach source modules.
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** — `… -m "feat(recon): add pluggable search-provider registry and config"`

---

### Task 10: Provider connectors

**Files:**
- Create: `src/infrastructure/recon/providers/googleCse.js`, `serpApi.js`, `bing.js`
- Test: `tests/unit/infrastructure/searchProviders.test.js`

**Interfaces:**
- Consumes: `resolveProviderKey`, a JSON request helper (reuse `vendorClient.requestJson` or a local one).
- Produces (each module): `search(query: string, { limit }): Promise<{ results: Array<{ url, title, snippet }> }>`, `unconfiguredReason(): Promise<string|null>`. Defensive mapping: an unexpected response yields fewer results, never a throw.

- [ ] **Step 1: Write the failing tests** — stub the request helper; assert each connector maps its provider's response shape to `{ url, title, snippet }[]` and that a malformed response yields `[]`; `unconfiguredReason` is non-null with no key.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement**, mirroring `src/infrastructure/breach/sources/spycloud.js` (defensive, per-item try, isolated failures). Exact endpoints confirmed at enablement; mapping stays defensive.
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** — `… -m "feat(recon): add Google CSE, SerpAPI and Bing connectors"`

---

### Task 11: `dorkFindingStore.js` — upsert + evidence encryption

**Files:**
- Create: `src/infrastructure/recon/dorkFindingStore.js`
- Test: `tests/integration/api/dorkFindingStore.test.js`

**Interfaces:**
- Consumes: `crypto.js`, `pool.js`, `DorkFinding`.
- Produces: `upsertFinding(input): Promise<{ finding: DorkFinding, inserted: boolean }>` — on new `(asset_id, template_id, url)`: INSERT, set `first_observed_at = observed_at = now()`, encrypt `snippet` → `evidence_cipher`, store masked `evidence_hint`, `status='OPEN'`. On conflict: UPDATE `observed_at = now()` only, leave `status`/`acknowledged_at`/`resolved_at` untouched; return `inserted:false`. `listFindings({...})`, `getFinding(id)`, `setStatus(id, status, at)`.

- [ ] **Step 1: Write the failing tests** — insert a finding with a plaintext snippet: `evidence_cipher` ≠ plaintext, `evidence_hint` is masked, response carries no plaintext; upsert the same key again → `inserted:false`, `observed_at` advanced, `first_observed_at` unchanged; set a finding `RESOLVED`, upsert again → stays `RESOLVED`, `observed_at` bumped.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement**, mirroring `breachFindingStore.js` for the encrypt-at-rest pattern; the upsert uses `ON CONFLICT (asset_id, template_id, url) DO UPDATE SET observed_at = now()`.
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** — `… -m "feat(recon): persist dork findings with re-sighting upsert and encrypted evidence"`

---

### Task 12: Finding semantics — off-domain filter + verdict

**Files:**
- Create: `src/application/evaluateDorkResults.js`
- Test: `tests/unit/application/evaluateDorkResults.test.js`

**Interfaces:**
- Consumes: `classifyDorkSeverity`, `DorkCategory`.
- Produces: `evaluateDorkResults({ asset, template, rows, provider }): Array<protoFinding>` where `protoFinding = { assetId, assetValue, templateId, category, provider: provider.name, url, title, snippet, verdict, reason, severity }`. Rules: **drop** any row whose host is not `asset.value` or a subdomain of it (returns fewer, never a finding); `verdict = provider.fidelity === 'high' ? 'match' : 'unverified'` with `reason` set for `unverified`; `severity` from `classifyDorkSeverity`.

- [ ] **Step 1: Write the failing tests** — a row on `sub.ex.com` for asset `ex.com` is kept; a row on `evil.com` is dropped; a `high`-fidelity provider yields `verdict:'match'`, a `low`-fidelity one `verdict:'unverified'` with a reason.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement** (pure). Host extraction via `new URL(row.url).hostname`; subdomain check is suffix match on `.${asset.value}` or exact.
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** — `… -m "feat(recon): filter off-domain results and set verdict by provider fidelity"`

---

### Task 13: `recordDorkFindings.js` + `reconNotify.js`

**Files:**
- Create: `src/application/recordDorkFindings.js`
- Create: `src/infrastructure/notifiers/reconNotify.js`
- Test: `tests/integration/api/recordDorkFindings.test.js`

**Interfaces:**
- Consumes: `dorkFindingStore.upsertFinding`, `reconNotify.notifyReconFinding`, `getSetting` (a severity threshold, reuse the breach threshold setting or add `reconMonitor.notifyMinSeverity`).
- Produces: `recordDorkFindings(protoFindings): Promise<{ findings: number, inserted: number, notified: number }>` — upsert each; notify **only** `inserted:true` findings at/above the threshold. `notifyReconFinding(finding)` fans out across channels like `breachNotify.js`, redacted (url, category, severity, hint — never the raw snippet).

- [ ] **Step 1: Write the failing tests** (axios stubbed, as in `breachRoutes.test.js`) — a new CRITICAL finding notifies once and the alert text contains no plaintext snippet; re-recording the same key does not notify; a LOW finding below threshold does not notify.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement**, mirroring `breachNotify.js` channel fan-out (each channel isolated in try/catch).
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** — `… -m "feat(recon): record findings and alert on new exposures only"`

---

### Task 14: `runReconScan.js` + queue wiring + scan routes

**Files:**
- Create: `src/application/runReconScan.js`
- Modify: `src/infrastructure/queue/jobs.js` (add `RECON_SCAN: 'recon.scan'`, a `QUEUE_DEFINITIONS` entry `policy:'exclusive', retryLimit:1, retryDelay:300, expireInSeconds:900`, a `SCHEDULES` entry `{ queue: RECON_SCAN, setting:'reconMonitor.scanCron', fallback:'0 */12 * * *', enabledSetting:'reconMonitor.scanEnabled' }`)
- Modify: `src/infrastructure/queue/workers.js` (register the `recon.scan` handler → `runReconScan` with `onProgress`)
- Modify: `src/interface/http/reconRoutes.js` (add `POST /scan` → `202`/`409`, `GET /scan` → progress)
- Test: `tests/integration/api/runReconScan.test.js`

**Interfaces:**
- Consumes: `collectableProviders`, `enabledAssets` (filtered to `DOMAIN`), `templatesForScan`, `stampScanned`, `scopeDork`, `evaluateDorkResults`, `recordDorkFindings`, `getSetting('reconMonitor.maxQueriesPerRun')`, `enqueue`/`queueState` (`boss.js`).
- Produces: `runReconScan({ onProgress }): Promise<{ providers, queries, findings }>`. Loop: `templatesForScan(budget)` (least-recently-scanned first), for each enabled `DOMAIN` asset build the scoped query (skip foreign-`site:` templates), run each provider under `Promise.allSettled`, `evaluateDorkResults`, `recordDorkFindings`; `stampScanned` the templates it ran. Mirrors `collectBreachData.js`.

- [ ] **Step 1: Write the failing tests** — with a stub provider and one `DOMAIN` asset + seed templates, a scan records findings and returns counts; a foreign-`site:` template is not queried (asserted via the stub's seen queries); the budget caps queries and the **next** scan advances the `last_scanned_at` cursor to the un-run templates; a second concurrent `POST /scan` returns `409`.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement** the use case, queue entries, worker handler, and scan routes (the detached `202`/`409`/progress contract, mirroring the breach collect route).
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** — `… -m "feat(recon): run the active dork scan as a detached, budgeted job"`

---

### Task 15: Findings + provider routes, ack/resolve, MCP tools

**Files:**
- Modify: `src/interface/http/reconRoutes.js` (providers: `GET /providers`, `PUT /providers/:name`, `POST /providers/:name/enable|disable`; findings: `GET /findings`, `GET /findings/:id`, `POST /findings/:id/acknowledge`, `POST /findings/:id/resolve`)
- Create: `src/application/acknowledgeReconFinding.js`, `src/application/resolveReconFinding.js`
- Modify: `src/interface/mcp/tools.js` (add recon tools to the one list)
- Test: extend `tests/integration/api/reconRoutes.test.js`

**Interfaces:**
- Consumes: `searchProviderRegistry`, `searchProviderConfig`, `dorkFindingStore`, the ack/resolve use cases.
- Produces: `acknowledgeReconFinding(id, by)`, `resolveReconFinding(id, by)` → `setStatus`. MCP tools: `recon_list_dorks`, `recon_checklist`, `recon_list_findings`, `recon_scan`.

- [ ] **Step 1: Write the failing tests** — `PUT /providers/serpapi` stores a key (response masked); with `SERPAPI_API_KEY` set, the same write returns `409` and `GET /providers` marks it env-locked/read-only; `POST /findings/:id/acknowledge` transitions `OPEN → ACKNOWLEDGED`; the MCP tool list includes the four recon tools.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement**, mirroring the breach source and incident routes and `mcp/tools.js` registration.
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** — `… -m "feat(recon): manage providers and findings over the API and MCP"`

---

### Task 16: Console — active pages

**Files:**
- Create: `ui/src/pages/recon/ReconProviders.tsx`, `ReconFindings.tsx`, `ReconFindingDetail.tsx`
- Modify: `ReconTabs.tsx` (add the tabs), the BFF (proxy the new routes)
- Test: `ui` render test + typecheck

**Interfaces:**
- Consumes: the provider/findings/scan `/recon-monitor` routes.

- [ ] **Step 1: Write the failing test** — a render test asserting `ReconProviders` shows an env-locked provider's key field as read-only given stub status (mirror `ui/src/pages/breach/BreachSources.tsx`'s test if present).
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement**, mirroring `ui/src/pages/breach/*`.
- [ ] **Step 4: Verify** — render test passes, `pnpm --filter atalaia-console run typecheck` clean.
- [ ] **Step 5: Commit** — `… -m "feat(recon): add the active recon console (providers, findings)"`

---

### Task 17: Documentation

**Files:**
- Create: `docs/recon-monitor.md`
- Modify: `docs/README.md` (add an index-table row next to Breach Monitor — a page not listed there does not exist on the published site)
- Modify: `README.md`, `CLAUDE.md` (name the Recon Monitor alongside the Breach Monitor in the architecture notes)

- [ ] **Step 1: Write `docs/recon-monitor.md`** — passive vs active, configuration (the `reconMonitor.*` settings and provider keys with env precedence), the own-domains-only scope, the evidence-redaction guarantee.
- [ ] **Step 2: Add the index row** in `docs/README.md` and the architecture mentions in `README.md`/`CLAUDE.md`.
- [ ] **Step 3: Verify** the docs site build if it runs locally (`docs/site/build.mjs`), else visually check the index table lists the page.
- [ ] **Step 4: Commit** — `… -m "docs(recon): document the recon monitor"`

---

## Self-Review

**Spec coverage:** Passive catalog → T3/T4/T6/T7; checklist + scoping → T5; active scan → T8–T14; providers (pluggable registry, env precedence) → T9/T10/T15; findings/lifecycle/evidence → T11/T12/T13/T15; queue/schedule → T14; console → T7/T16; migration → T2; docs → T17. The four builder-check resolutions: query scoping T5/T14, finding semantics T12, re-sighting upsert T11, budget cursor T3/T14. Open Decisions (provenance, cadence/budget value, provider order, checklist arbitrary domain) are left to the operator as the spec states.

**Review Focus coverage:** foreign-`site:` → T12/T14; off-domain drop → T12; RESOLVED re-sighting → T11/T13; env-pinned key → T15; plaintext secret never exposed → T11/T13. All five own a task test.

**Type consistency:** `scopeDork`, `evaluateDorkResults`, `upsertFinding({inserted})`, `templatesForScan`/`stampScanned`, `collectableProviders` names are used consistently across T5/T9/T11/T12/T14. `DorkFinding` fields match the migration columns in T2/T11.

**Proportion:** Signatures, test names and assertions carry the plan; bodies are left to the implementer except the three pinned algorithms (scoping, upsert conflict clause, off-domain host check). Breach counterparts are referenced, not transcribed.
