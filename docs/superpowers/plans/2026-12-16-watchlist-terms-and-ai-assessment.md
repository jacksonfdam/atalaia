# Watchlist Terms in Recon + AI Assessment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let recon search opted-in keyword/email/username assets (on leak sites and inside owned domains), and give every new breach incident and dork finding a model-written assessment that rides in its alert.

**Architecture:** Dork templates gain a `target` (`domain`|`term`) and `{domain}`/`{term}` placeholders; the scan walks (template, asset[, domain]) work units with their own rotation cursor. Recording a new hit enqueues `intel.assessAndNotify` (singleton), which writes an `assessment` jsonb and then sends the existing notifier, with a bounded wait and a `notified_at` guard.

**Tech Stack:** Node 24 ES modules, Express, Postgres (`pg` via `db/pool.js`), pg-boss, Jest (`@jest/globals`, `jest.unstable_mockModule`), React + TypeScript console in `ui/`.

**Spec:** `docs/superpowers/specs/2026-12-16-watchlist-terms-and-ai-assessment-design.md`

## Global Constraints

- `src/domain/` has zero external imports. Explicit `.js` extensions in imports.
- Registries over switches: the new queue goes only in `queue/jobs.js`; the leak-site allow-list is one exported list; new settings only in `WRITABLE_SETTINGS`.
- The model never receives decrypted evidence: only `evidence_hint` (masked). No call to `revealEvidence` anywhere in the assessment path.
- A model problem never blocks or drops an alert. The model never changes `severity` or the notify decision.
- Term assets: `KEYWORD`, `EMAIL`, `USERNAME` only, and only when `recon_enabled = true`. Domain assets ignore `recon_enabled`.
- `term` templates may pin `site:` only from the leak-site allow-list; any other `site:` is skipped with a reason.
- Settings: `aiAssessment.enabled` (boolean, env `AI_ASSESSMENT_ENABLED`, default `true`), `aiAssessment.timeoutSeconds` (number, env `AI_ASSESSMENT_TIMEOUT_SECONDS`, default `20`), `aiAssessment.maxAlertDelaySeconds` (number, env `AI_ASSESSMENT_MAX_ALERT_DELAY_SECONDS`, default `60`).
- Queue `intel.assessAndNotify`: policy `singleton`, `retryLimit: 0`.
- Assessment `risk` enum: `CRITICAL|HIGH|MEDIUM|LOW|UNKNOWN`.
- Work on branch `feat/watchlist-ai-assessment`. Microcommits, explicit `git add` file lists, English messages, no assistant attribution of any kind.
- Tests: `pnpm test` (unit); integration needs `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54622/postgres pnpm test`. Console: `pnpm --filter atalaia-console run typecheck`.

## Review Focus

1. A term containing quotes or `site:` (e.g. `acme" site:evil.com`) must not widen the query or pin a foreign site → pinned in Task 3.
2. A model reply wrapped in ```` ```json ```` fences or with prose around the JSON should still parse; anything else is stored as `{ error }` and the alert still goes → pinned in Task 7.
3. A row deleted (or asset soft-deleted) between enqueue and job → job ends quietly, no throw, no alert → pinned in Task 8.
4. Recon-enabled terms but zero domain assets → leak-site units still run, own-domain units simply don't exist → pinned in Task 6.
5. Term present in snippet with different case (`Alice@Acme.com` vs `alice@acme.com`) → `match`, not `unverified` → pinned in Task 5.

---

### Task 1: Schema migration and entity mapping

**Files:**
- Create: `db/migrations/018_watchlist_terms_ai_assessment.sql`
- Modify: `src/domain/entities/DorkTemplate.js`, `src/infrastructure/recon/dorkTemplateStore.js` (`toEntity`, `upsertTemplate`), `src/infrastructure/breach/monitoredAssetStore.js` (row mapper), `src/infrastructure/recon/dorkFindingStore.js` (row mapper), `src/infrastructure/breach/incidentStore.js` (row mapper)
- Test: `tests/integration/db/watchlistAssessmentMigration.test.js`

**Interfaces:**
- Produces columns: `dork_templates.target text NOT NULL DEFAULT 'domain' CHECK (target IN ('domain','term'))`; `monitored_assets.recon_enabled boolean NOT NULL DEFAULT false`; `breach_incidents.assessment jsonb NULL`, `breach_incidents.notified_at timestamptz NULL`; `dork_findings.assessment jsonb NULL`, `dork_findings.notified_at timestamptz NULL`.
- Produces table: `dork_scan_cursor (template_id bigint REFERENCES dork_templates ON DELETE CASCADE, asset_id bigint REFERENCES monitored_assets ON DELETE CASCADE, domain_asset_id bigint NOT NULL DEFAULT 0, last_scanned_at timestamptz NOT NULL, PRIMARY KEY (template_id, asset_id, domain_asset_id))`. `0` means "no domain" (a nullable column can't sit in a primary key).
- Produces entity fields: template `target`; asset `reconEnabled`; finding and incident `assessment` (object|null), `notifiedAt` (ISO string|null).
- Existing `breach_incidents` and `dork_findings` rows get `notified_at = created_at` in the migration, so nothing old is re-announced.

- [ ] **Step 1: Write the failing test** — following `tests/integration/db/breachBrowserMigration.test.js`: after migrations, assert each column exists with the stated default (`information_schema.columns`), `dork_scan_cursor` exists with the 3-column PK, inserting a template with `target = 'other'` fails the CHECK, and an existing-row backfill sets `notified_at` non-null.
- [ ] **Step 2: Run it, expect FAIL** — `TEST_DATABASE_URL=… pnpm test tests/integration/db/watchlistAssessmentMigration.test.js` → column missing.
- [ ] **Step 3: Write the migration and extend the four row mappers** with the fields above. `upsertTemplate` accepts `target` (default `'domain'`).
- [ ] **Step 4: Run the test and the existing recon/breach integration suites, expect PASS.**
- [ ] **Step 5: Commit** — `git add db/migrations/018_watchlist_terms_ai_assessment.sql src/domain/entities/DorkTemplate.js src/infrastructure/recon/dorkTemplateStore.js src/infrastructure/breach/monitoredAssetStore.js src/infrastructure/recon/dorkFindingStore.js src/infrastructure/breach/incidentStore.js tests/integration/db/watchlistAssessmentMigration.test.js` — `feat(db): add term targets, recon opt-in, scan cursor and assessment columns`

### Task 2: Recon opt-in on assets

**Files:**
- Modify: `src/infrastructure/breach/monitoredAssetStore.js` (`createAsset`, `updateAsset`, new `reconTermAssets`), `src/interface/http/breachRoutes.js` (`POST /assets`, `POST /assets/bulk`, `PATCH /assets/:id`)
- Modify: `src/domain/enums/AssetKind.js` — add export `RECON_TERM_KINDS = Object.freeze([AssetKind.KEYWORD, AssetKind.EMAIL, AssetKind.USERNAME])`
- Test: `tests/integration/api/breachRoutes.test.js`

**Interfaces:**
- Produces: `createAsset({ kind, value, pattern?, label?, reconEnabled? })`; `updateAsset(id, { …, reconEnabled? })`; `reconTermAssets(): Promise<Asset[]>` — live, enabled assets whose kind is in `RECON_TERM_KINDS` and `recon_enabled = true`.
- `POST /assets/bulk` body accepts `reconEnabled: boolean` applied to every created row.
- `reconEnabled` sent for a kind outside `RECON_TERM_KINDS` → `400 { error: 'recon_not_applicable' }`.

- [ ] **Step 1: Failing tests** — `POST /assets {kind:'EMAIL', value:'a@acme.com', reconEnabled:true}` → 201 with `reconEnabled: true`; same with `kind:'HASH'` → 400 `recon_not_applicable`; `PATCH /assets/:id {reconEnabled:false}` → 200 and false; bulk with `reconEnabled:true` → every created row true; store test: `reconTermAssets()` returns only the opted-in, enabled, live term rows.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(breach): let term assets opt in to recon searches`

### Task 3: Placeholder query building and the leak-site allow-list

**Files:**
- Create: `src/infrastructure/recon/leakSites.js`
- Modify: `src/application/reconQuery.js`
- Test: `tests/unit/application/reconQuery.test.js`

**Interfaces:**
- Produces: `LEAK_SITES: readonly string[]` — `['pastebin.com','ghostbin.com','paste.ee','rentry.co','github.com','gist.github.com','gitlab.com','trello.com','docs.google.com','drive.google.com','s3.amazonaws.com','notion.site']` (builder may extend); `isLeakSite(host: string): boolean` (exact host or subdomain).
- Produces: `buildQuery(template: { dork, target }, { domain?: string, term?: string }): { query: string|null, skipped: boolean, reason?: string, pinnedHost?: string }`.
  - `target 'domain'` → delegates to existing `scopeDork(dork, domain)` (unchanged behaviour).
  - `target 'term'` → requires `term`; substitutes `{term}` with the term quoted: strip `"` from the term, wrap in `"…"`. Substitutes `{domain}` when present (requires `domain`). After substitution, every `site:` host must be either the given `domain` (for `{domain}` templates) or `isLeakSite`, else `{ skipped: true, reason: 'term template pins a site outside the leak-site list' }`. `pinnedHost` is the leak-site host when there is one.
  - Missing required placeholder value → `{ skipped: true, reason: 'missing {term}' | 'missing {domain}' }`.
- Keep `scopeDork` exported and unchanged.

- [ ] **Step 1: Failing tests:**

```js
test('leak-site term template quotes the term', () => {
  expect(buildQuery({ target: 'term', dork: 'site:pastebin.com {term}' }, { term: 'acme-internal' }))
    .toEqual({ query: 'site:pastebin.com "acme-internal"', skipped: false, pinnedHost: 'pastebin.com' });
});
test('own-domain term template', () => {
  expect(buildQuery({ target: 'term', dork: 'site:{domain} {term}' }, { domain: 'acme.com', term: 'a@acme.com' }).query)
    .toBe('site:acme.com "a@acme.com"');
});
test('a term cannot smuggle a foreign site', () => {
  const r = buildQuery({ target: 'term', dork: 'site:pastebin.com {term}' }, { term: 'acme" site:evil.com' });
  expect(r.query).toBe('site:pastebin.com "acme site:evil.com"');
});
test('term template pinning a non-leak site is skipped', () => {
  expect(buildQuery({ target: 'term', dork: 'site:evil.com {term}' }, { term: 'x' }).skipped).toBe(true);
});
test('domain template unchanged', () => {
  expect(buildQuery({ target: 'domain', dork: 'filetype:env' }, { domain: 'acme.com' }).query).toBe('site:acme.com filetype:env');
});
```

  The smuggling test passes because the quoted term is one phrase; the `site:` check runs on the template text with placeholders filled by the domain only, never on text inside the quoted term.
- [ ] **Step 2: Run `pnpm test tests/unit/application/reconQuery.test.js`, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(recon): build term queries from placeholders behind a leak-site allow-list`

### Task 4: Leak-site seed, category, severity, checklist exclusion

**Files:**
- Create: `src/infrastructure/recon/catalogData/leakSites.json`
- Modify: `src/domain/enums/DorkCategory.js` (add `LEAKED_DATA`), `src/application/classifyDorkSeverity.js` (`LEAKED_DATA → HIGH`), `src/infrastructure/recon/dorkCatalog.js` (`loadSeed` returns both files' templates), `src/application/generateReconChecklist.js` (drop `target === 'term'`)
- Test: `tests/unit/application/classifyDorkSeverity.test.js`, `tests/unit/application/generateReconChecklist.test.js`, `tests/integration/api/importDorkCatalog.test.js`

**Interfaces:**
- Seed shape matches `seed.json` plus `"target": "term"`; `source: "leak-sites"`; one template per `LEAK_SITES` host (`site:<host> {term}`, category `LEAKED_DATA`) plus one own-domain template `externalId: "own-domain-term"`, `dork: "site:{domain} {term}"`, category `LEAKED_DATA`.
- `loadSeed()` → existing templates (target defaulted to `'domain'`) followed by leak-site templates.

- [ ] **Step 1: Failing tests** — `classifyDorkSeverity({category:'LEAKED_DATA'})` → `'HIGH'`; `generateReconChecklist('acme.com', [domainTpl, termTpl])` returns only the domain template's entry; after `importDorkCatalog()`, `listTemplates()` includes `source:'leak-sites'` rows with `target:'term'`, and every one passes `buildQuery` with `{ domain:'acme.com', term:'x' }` without being skipped (this keeps the seed and the allow-list in step).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(recon): ship leak-site term templates and keep them out of the checklist`

### Task 5: Evaluate term results

**Files:**
- Modify: `src/application/evaluateDorkResults.js`
- Test: `tests/unit/application/evaluateDorkResults.test.js`

**Interfaces:**
- Consumes: `buildQuery(...).pinnedHost` (Task 3).
- Changes signature to `evaluateDorkResults({ asset, template, rows, provider, domain?, pinnedHost? })`. `asset` is the asset the finding keys on (the term asset for term templates).
  - `target 'domain'`: unchanged.
  - `target 'term'` with `pinnedHost`: keep rows on `pinnedHost` (or its subdomain); drop the rest.
  - `target 'term'` with `domain`: keep rows on `domain`; drop the rest.
  - Term verdict: `match` only if `provider.fidelity === 'high'` **and** `title + ' ' + snippet` contains `asset.value` case-insensitively; else `unverified` with reason `'term not visible in result snippet'` (high fidelity) or the existing fidelity reason (low fidelity).

- [ ] **Step 1: Failing tests** — leak-site row on `pastebin.com` with snippet `"…Alice@Acme.com…"`, term `alice@acme.com`, high fidelity → one finding, `verdict:'match'`, `assetId` = term asset id; same row without the term in the snippet → `unverified`, reason `'term not visible in result snippet'`; row on `example.org` with `pinnedHost:'pastebin.com'` → dropped; own-domain row on `sub.acme.com` with `domain:'acme.com'` → kept; existing domain-template tests unchanged.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(recon): judge term hits by pinned host and visible term`

### Task 6: Work units and the scan cursor

**Files:**
- Create: `src/application/planReconWork.js`, `src/infrastructure/recon/dorkScanCursor.js`
- Modify: `src/application/runReconScan.js`, `src/infrastructure/recon/dorkTemplateStore.js` (remove `templatesForScan`/`stampScanned` use from the scan; keep `last_scanned_at` updated as "latest unit" via `stampUnits`)
- Test: `tests/unit/application/planReconWork.test.js`, `tests/integration/api/runReconScan.test.js`

**Interfaces:**
- `planReconWork({ templates, domains, terms, cursor, providers, budget }): Array<{ template, asset, domain: Asset|null }>` — pure. Units: `domain` templates × `domains` (asset = domain, domain = null); leak-site term templates (dork without `{domain}`) × `terms` (domain = null); `{domain}` term templates × `domains` × `terms` (asset = term, domain = domain). Order: `cursor` timestamp ascending, never-scanned first, then `template.id, asset.id, domain?.id ?? 0`. Take while `taken * providers <= budget`, at least one unit.
- `cursor` is `Map<string, string>` keyed `` `${templateId}:${assetId}:${domainAssetId ?? 0}` `` → ISO time.
- `dorkScanCursor.js`: `loadCursor(): Promise<Map<string,string>>`; `stampUnits(units: Array<{templateId, assetId, domainAssetId}>): Promise<void>` (upsert `now()`, and `UPDATE dork_templates SET last_scanned_at = now()` for those template ids).
- `runReconScan` loads `enabledAssets()` filtered to `AssetKind.DOMAIN` (domains) and `reconTermAssets()` (Task 2), enabled templates via `listTemplates({ enabledOnly: true })`, calls `planReconWork`, then per unit `buildQuery` → providers → `evaluateDorkResults({ …, domain: unit.domain?.value, pinnedHost })` → `recordDorkFindings`. Skipped units are stamped too (so they don't hog the front of the queue). Early exit now when `domains.length + terms.length === 0` or no providers.

- [ ] **Step 1: Failing unit tests** — 2 domains, 3 terms, 1 domain template, 1 leak-site template, 1 own-domain template, providers 1, budget 1000 → 2 + 3 + 6 = 11 units; budget 4 → 4 units, never-scanned first; a unit with an older cursor comes before a newer one; **zero domains, 2 terms** → only the 2 leak-site units (Review Focus 4); budget smaller than providers → 1 unit.
- [ ] **Step 2: Failing integration test** — with a stub provider (pattern already in `runReconScan.test.js`) and an opted-in EMAIL asset plus a non-opted EMAIL asset: the leak-site query for the opted-in one is sent, the other never appears in any sent query; a second run with budget for half the units runs the other half first.
- [ ] **Step 3: Run both, expect FAIL.**
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run, expect PASS.**
- [ ] **Step 6: Commit** — `feat(recon): rotate scans per template-and-asset unit and search opted-in terms`

### Task 7: Assessment generation

**Files:**
- Create: `src/application/assessFinding.js`, `src/infrastructure/llm/prompts/assessBreachIncident.txt`, `src/infrastructure/llm/prompts/assessReconFinding.txt`
- Modify: `src/infrastructure/settings.js` (three `aiAssessment.*` settings — Global Constraints)
- Test: `tests/unit/application/assessFinding.test.js`

**Interfaces:**
- `buildAssessmentInput(kind: 'breach'|'recon', row, asset: Asset|null): object` — breach: `{ assetKind, assetValue, sourceName, title, recordCount, severity, evidenceHint }` (asset kind/value from `asset`; `null` asset → both `"unknown"`); recon: `{ assetValue, category, templateTitle, url, provider, verdict, reason, severity, evidenceHint }`. Never includes `evidence_cipher`, `evidence`/`rawEvidence`, or a decrypted snippet.
- `parseAssessment(text: string): { summary, risk, reasoning, nextSteps } | null` — strips ```` ```json ```` fences, takes the first `{…}` block, requires `summary` string, `risk` in the enum, `reasoning` string, `nextSteps` string array; else `null`.
- `generateAssessment(kind, row, asset, { timeoutMs })`: Promise<Assessment>` where `Assessment = { summary, risk, reasoning, nextSteps, model, generatedAt } | { error, model, generatedAt }`. Uses `resolveLlmConfig()` for `model` name, `createLLMAdapter()`, `renderPrompt(file, input)`. Wraps `llm.complete` in a timeout; one in-handler retry on a thrown error while time remains. Returns `null` (no write) when `aiAssessment.enabled` is false or the config is not `ready`.
- Prompt files: ask for exactly the JSON object above, state that `risk` is the model's opinion of urgency, tell it the evidence is masked and not to guess hidden characters.

- [ ] **Step 1: Failing tests** (mock `llmAdapter.js` and `llmConfig.js` with `jest.unstable_mockModule`, as `generateExplanations.test.js` does):
  - `parseAssessment` accepts plain JSON, fenced JSON, and JSON with a leading sentence (Review Focus 2); rejects `risk:'SEVERE'` and missing `summary`.
  - `buildAssessmentInput('recon', rowWithEvidenceCipher)` → `JSON.stringify(result)` does not contain the cipher value or the word `evidence_cipher`; same for breach with `rawEvidence`.
  - `generateAssessment` with a model returning valid JSON → object with `model` and `generatedAt`; returning junk → `{ error: 'unparseable model reply', … }`; never resolving with `timeoutMs: 50` → `{ error: 'timed out', … }`; `aiAssessment.enabled` false → `null`; config not ready → `null`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(intel): generate a masked-input model assessment for breach and recon hits`

### Task 8: The assess-and-notify job

**Files:**
- Create: `src/application/assessAndNotify.js`
- Modify: `src/infrastructure/queue/jobs.js` (queue `INTEL_ASSESS_AND_NOTIFY: 'intel.assessAndNotify'` + definition), `src/infrastructure/queue/workers.js` (register handler), `src/infrastructure/breach/incidentStore.js` and `src/infrastructure/recon/dorkFindingStore.js` (each: `setAssessment(id, assessment)`, `markNotified(id)`, `clearNotified(id)`)
- Test: `tests/unit/application/assessAndNotify.test.js`, `tests/integration/queue/definitions.test.js`

**Interfaces:**
- `assessAndNotify({ kind, id, notify, force = false, enqueuedAt }, { now = () => Date.now() } = {}): Promise<{ assessed: boolean, notified: boolean, skipped?: string }>`. Steps exactly as the spec's handler list:
  1. Load (`getIncident` / `getFinding`), then `getAsset(row.assetId)` (may be null — a deleted asset still alerts). Row missing → `{ skipped: 'gone' }` (Review Focus 3).
  2. `notify && row.notifiedAt` → `{ skipped: 'already notified' }`.
  3. If `notify` and `now() - enqueuedAt > maxAlertDelaySeconds*1000`: notify first, `markNotified`, then generate (if missing) and `setAssessment`.
  4. Else: if `force` or no `row.assessment`, `generateAssessment` (Task 7) and `setAssessment` when non-null; then if `notify`, call the notifier with the updated row and `markNotified`.
  - Notifier throws → logged, `markNotified` still set (today's behaviour: channels are isolated inside the notifier; a total failure must not loop).
- `enqueueAssessment({ kind, id, notify, force? }): Promise<void>` exported from the same file; adds `enqueuedAt: Date.now()`.
- Queue definition: `policy: 'singleton', retryLimit: 0, retryDelay: 0, expireInSeconds: 300`, `why` stating the one-model-at-a-time reason.

- [ ] **Step 1: Failing tests** (mock stores, `assessFinding.js`, notifiers, settings):
  - fresh job, no assessment → generates, stores, notifies with the row carrying the assessment, marks notified.
  - row already `notifiedAt`, `notify:true` → nothing sent.
  - `enqueuedAt` 61s ago with `maxAlertDelaySeconds: 60` → notifier called **before** `generateAssessment` (assert call order).
  - `generateAssessment` returns `null` (disabled) → notifier still called, `setAssessment` not called.
  - row missing → `{ skipped:'gone' }`, no throw.
  - `notify:false, force:true` with an existing assessment → regenerated, notifier not called.
  - definitions test: queue present with `singleton`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(intel): queue assessment before alert with a bounded wait and send-once guard`

### Task 9: Route new hits through the job

**Files:**
- Modify: `src/application/recordExposure.js`, `src/application/recordDorkFindings.js`
- Test: `tests/integration/api/recordDorkFindings.test.js`, `tests/unit/application/recordExposure.test.js` (create)

**Interfaces:**
- Consumes: `enqueueAssessment` (Task 8), `clearNotified` (Task 8).
- `recordExposure`: on `created` → `enqueueAssessment({ kind:'breach', id, notify:true })`; on `escalated` (not created) → `clearNotified(id)` then enqueue with `notify:true`. No direct `notifyBreachIncident` call remains. Enqueue failure → logged, and fall back to calling `notifyBreachIncident` directly (an alert must not be lost because the queue is down).
- `recordDorkFindings`: every inserted finding → `enqueueAssessment({ kind:'recon', id, notify: rank >= threshold })`. Same fallback. Return shape `{ findings, inserted, notified }` keeps `notified` = number enqueued with `notify:true`.

- [ ] **Step 1: Failing tests** — mock `enqueueAssessment`: two new findings, one HIGH one LOW, threshold HIGH → two enqueues, `notify` true/false respectively, `notifyReconFinding` not called; re-sighting → no enqueue; enqueue throws → `notifyReconFinding` called for the HIGH one. Breach: created → enqueue `notify:true`; escalated → `clearNotified` then enqueue; same incident twice in one batch → one enqueue.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(intel): send breach and recon alerts through the assessment job`

### Task 10: Assessment lines in alerts

**Files:**
- Modify: `src/infrastructure/notifiers/breachNotify.js`, `src/infrastructure/notifiers/reconNotify.js` (export `summarize` for tests)
- Test: `tests/unit/infrastructure/assessmentAlertLines.test.js`

**Interfaces:**
- Both `summarize(row)` append, when `row.assessment?.summary` exists: `` `AI risk (${model}): ${risk} — ${reasoning}` `` and `` `Summary: ${summary}` ``. Nothing when assessment is null or has `error`. Telegram path escapes these via `escapeHtml` like the other lines.

- [ ] **Step 1: Failing tests** — with assessment `{risk:'HIGH', reasoning:'r', summary:'s', model:'m'}` the text contains `AI risk (m): HIGH — r` and `Summary: s`, and the existing `Severity:` line is unchanged; with `{ error:'timed out' }` neither line appears; with null neither appears.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(notify): include the model assessment in breach and recon alerts`

### Task 11: Regenerate routes

**Files:**
- Modify: `src/interface/http/breachRoutes.js`, `src/interface/http/reconRoutes.js`
- Test: `tests/integration/api/breachRoutes.test.js`, `tests/integration/api/reconRoutes.test.js`

**Interfaces:**
- `POST /breach-monitor/incidents/:id/assessment` and `POST /recon-monitor/findings/:id/assessment` → `enqueueAssessment({ kind, id, notify:false, force:true })`, answer `202 { queued: true }`; unknown id → `404`; no model ready or `aiAssessment.enabled` false → `409 { error: 'assessment_unavailable' }`.
- Existing GET detail/list responses already carry `assessment` via Task 1 mappers; assert it.
- MCP: no new tool. `recon_list_findings` returns `assessment` through the mapper; assert in `mcpRoutes.test.js` only if that test already snapshots finding fields, else skip.

- [ ] **Step 1: Failing tests** — 202 path (enqueue mocked, called with `force:true, notify:false`), 404, 409; `GET /recon-monitor/findings/:id` includes `assessment`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(api): regenerate a breach or recon assessment on demand`

### Task 12: Console

**Files:**
- Create: `ui/src/components/AssessmentPanel.tsx`
- Modify: `ui/src/pages/breach/BreachAssets.tsx` (recon toggle per row for term kinds; toggle in add form, default on for KEYWORD, off for EMAIL/USERNAME), `ui/src/pages/breach/BreachImport.tsx` or the bulk-import UI in `BreachAssets.tsx` (a "search in recon" checkbox), `ui/src/pages/breach/BreachIncidentDetail.tsx` (panel), `ui/src/pages/breach/BreachIncidents.tsx` and `ui/src/pages/recon/ReconFindings.tsx` (model-risk badge column; recon row expands to show the panel), `ui/src/pages/recon/types.ts`, `ui/src/types.ts`
- Test: `pnpm --filter atalaia-console run typecheck`; manual check in the running console.

**Interfaces:**
- `Assessment` TS type mirrors Task 7's union. `AssessmentPanel({ assessment, onRegenerate })` states: `null` → "Assessment pending"; `{error}` → "Assessment unavailable: <error>"; else summary, a badge labelled "AI risk" visually distinct from the rule-severity badge, reasoning, next steps list, `model · generatedAt`, Regenerate button calling the Task 11 route.
- Settings page: the three `aiAssessment.*` settings appear through the existing generic settings rendering (check; add labels/help in `WRITABLE_SETTINGS` in Task 7 if the page reads them from there).

- [ ] **Step 1: Implement the type and panel, then wire the four pages.**
- [ ] **Step 2: Run typecheck, expect clean.**
- [ ] **Step 3: Run `./scripts/atalaia.sh up`, open the console, confirm: toggle persists on an EMAIL asset; incident detail shows "Assessment pending" with no model; Regenerate answers 409 message when no model.**
- [ ] **Step 4: Commit** — `feat(console): show model assessments and the recon opt-in`

### Task 13: Docs

**Files:**
- Modify: `docs/recon-monitor.md`, `docs/breach-monitor.md`, `docs/notifications.md`, `docs/queues.md`, `docs/api.md`, `docs/configuration.md`

- [ ] **Step 1: Write:** recon — term dorks, opt-in, work-unit rotation, the reworded scope promise (domain dorks stay on owned domains; term dorks may pin only the leak-site list and only carry your own opted-in terms; nothing is fetched from those sites), the allow-list, checklist excludes term templates. Breach — assessment, masked-only input. Notifications — the two optional lines, worst-case delay ≈ `maxAlertDelaySeconds + timeoutSeconds`. Queues — `intel.assessAndNotify` and why singleton. API — the two regenerate routes and the `reconEnabled` asset field. Configuration — the three settings and env vars.
- [ ] **Step 2: Run `node docs/site/build.mjs` (or the site's build script) and confirm it builds.**
- [ ] **Step 3: Commit** — `docs: document term dorks, recon opt-in and model assessments`

### Final verification

- [ ] `pnpm test` and `TEST_DATABASE_URL=… pnpm test` both green; `pnpm --filter atalaia-console run typecheck` clean.
- [ ] Grep proves no `revealEvidence` or `evidence_cipher` reference in `src/application/assessFinding.js` or `src/application/assessAndNotify.js`.
