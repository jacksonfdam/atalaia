# Recon Checks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `recon_checks` store and job that evaluate each owned domain's DNS for dangling CNAMEs (subdomain takeover) and weak SPF/DMARC, producing auto-clearing, alerting findings.

**Architecture:** One check family per file under `src/infrastructure/recon/checks/` (`takeover.js`, `mail.js`), listed in `checkRegistry.js`, each a pure evaluation over an injectable DNS resolver that emits `pass | fail | unknown` per `(subject, checkId)`. A new `reconCheckStore` applies the lifecycle (open, refresh, reopen, auto-resolve); `runReconChecks` is the use case; it runs on its own exclusive queue `recon.checks`. REST, MCP and a console tab sit on top.

**Tech Stack:** Node 24 ESM, `node:dns/promises`, Express, pg-boss, Postgres, Jest (`pnpm test`), React console (`ui/`). No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-20-recon-checks-design.md` (read it first; this plan only records the decisions the spec leaves to the implementer).

## Global Constraints

- pnpm only; ES modules with explicit `.js` import extensions; `#app/*` maps to `./src/*`; `src/domain/` has zero external imports.
- No new runtime dependency. DNS only through `node:dns`; no test touches real DNS or network.
- Owned domains only: `AssetKind.DOMAIN` with `AssetOwnership.OWNED`, from `enabledAssets()`. Never a `third_party` asset.
- Off by default: `reconMonitor.checksEnabled` false, `reconMonitor.takeoverHttpProbe` false. The whole section sits behind `reconMonitor.enabled` (`403 feature_disabled`).
- Severity table, check ids and defaults exactly as in the spec: takeover `dangling_provider` HIGH confirmed, `dangling_cname` MEDIUM unverified, `provider_error_page` HIGH confirmed; mail ids/severities per the spec table; no-MX domains drop `spf_missing`, `spf_neutral`, `dmarc_missing`, `dkim_not_found` to LOW.
- Unverified findings are stored and shown, never alert. Alert threshold reuses `reconMonitor.notifyMinSeverity` (default `HIGH`). Alerts are not retroactive. `notified_at` is set once a send was attempted.
- Lifecycle statuses reuse `Status` (`OPEN → ACKNOWLEDGED → RESOLVED`); `resolved_by` is `'auto'` or `'operator'`; an operator-resolved finding is never reopened.
- A failed or ambiguous lookup is `unknown`: never clears a finding, never counts as a pass.
- Every `evaluate()` emits one result per owned `checkId` for every subject it evaluates.
- Tests: unit under `tests/unit/recon/checks/`, integration under `tests/integration/recon/` (own Postgres schema via `useSchema`, as `surface.test.js` does). Run one file: `pnpm test -- <path>`. Integration needs `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54622/postgres`; without it those suites skip, so Tasks 6-11 must be run with it.
- Commits: English, microcommits, explicit `git add <files>` (never `-A`), **no** `Co-Authored-By` or any assistant attribution trailer (the user's global rule overrides the default). Branch `feat/recon-checks`.
- Credit the upstream idea (`kicsiafaszom6-tech/osint-dork-generator`, MIT, reviewed at `978f50d`) in the provider list header comment and in the docs.

## Review Focus

Failure modes the spec implies but a straight reading would not test; each has a test in the owning task:

1. A long SPF/DKIM TXT record arrives as several 255-byte chunks; they must be joined before parsing (Task 3).
2. A CNAME loop or a chain longer than 8 hops must end as `unknown`, never hang or throw (Task 4).
3. Provider suffix matching is on a label boundary: `evilgithub.io` and `github.io.attacker.net` must not match `github.io` (Task 4).
4. An SPF `include` loop (a includes b includes a) or a lookup budget overrun ends as an unverified `spf_lookup_limit`, never a hang (Task 3).
5. DMARC tags are case- and whitespace-insensitive (`P=REJECT ; PCT=100`) and `v=DMARC1` must be the first tag (Task 3).

---

### Task 1: DNS resolver wrapper

**Files:**
- Create: `src/infrastructure/recon/checks/dnsResolver.js`
- Test: `tests/unit/recon/checks/dnsResolver.test.js`

**Interfaces:**
- Produces: `createResolver({ servers?: string[], timeoutMs?: number, backend?: DnsBackend }) -> Resolver`. `DnsBackend` is `{ resolveCname, resolveTxt, resolveMx, resolve4 }` (each `(host) => Promise<...>`, default: a `dns.promises.Resolver` with `setServers(servers)` when non-empty, else `dns.promises`). `Resolver` exposes `cname(host)`, `txt(host)`, `mx(host)`, `a(host)`, each resolving to one of `{ status: 'ok', records }`, `{ status: 'nxdomain' }`, `{ status: 'nodata' }`, `{ status: 'error', code }`. `txt` joins the chunks of each record into one string. `resolverFromSettings() -> Promise<Resolver>` reads `reconMonitor.checksResolvers` (comma-separated IPs, empty = system).

- [ ] **Step 1: Write failing tests.** `maps ENOTFOUND to nxdomain`, `maps ENODATA to nodata`, `maps ESERVFAIL, ETIMEOUT, ECONNREFUSED and a thrown timeout to error with the code`, `joins TXT chunks into one string per record`, `a call exceeding timeoutMs is error code ETIMEOUT` (stub backend that never resolves, `timeoutMs: 20`).
- [ ] **Step 2: Run** `pnpm test -- tests/unit/recon/checks/dnsResolver.test.js`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the signatures above in `dnsResolver.js`; one `classify(err)` helper; per-call timeout as `surface/hosts.js` does with `Promise.race`.
- [ ] **Step 4: Run** the same file. Expected: PASS.
- [ ] **Step 5: Commit** `git add src/infrastructure/recon/checks/dnsResolver.js tests/unit/recon/checks/dnsResolver.test.js && git commit -m "feat(recon): a DNS resolver that tells NXDOMAIN from a failed lookup"`

### Task 2: Check catalog, result contract, registry

**Files:**
- Create: `src/infrastructure/recon/checks/checkCatalog.js`, `checkResult.js`, `checkRegistry.js`
- Test: `tests/unit/recon/checks/checkCatalog.test.js`

**Interfaces:**
- Produces: `CHECK_CATALOG` (frozen map `checkId -> { family, title, defaultSeverity, remediation }`) for all 13 spec ids (`takeover.dangling_provider|dangling_cname|provider_error_page`, `mail.spf_missing|spf_multiple|spf_permissive|spf_neutral|spf_lookup_limit|dmarc_missing|dmarc_invalid|dmarc_monitor_only|dmarc_subdomain_open|dkim_not_found`); `checkInfo(checkId) -> entry | null`; `result({ checkId, subject, state, verdict = 'confirmed', severity, evidence = {}, reason = null }) -> CheckResult` (validates `state` in `pass|fail|unknown`, defaults `severity` to the catalog default, throws on an unknown `checkId`); `CHECK_FAMILIES` (array of `{ family, checks: string[], load: () => Promise<{ evaluate }> }`, initially empty, filled by Tasks 3 and 4); `SEVERITY_RANK = { UNKNOWN:0, LOW:1, MEDIUM:2, HIGH:3, CRITICAL:4 }`.

- [ ] **Step 1: Write failing tests.** `every catalog entry has a title, a default severity and a remediation of at least 20 characters`; `result() throws on an unknown checkId and on a bad state`; `result() defaults severity from the catalog`; `every checkId listed by a registry family exists in the catalog` (passes vacuously now, grows with Tasks 3-4).
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement** the three files. Remediation text: one or two sentences each, concrete (remove the dangling record; publish `v=spf1 ... -all`; move DMARC to `p=quarantine`/`reject`).
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): the check catalog, result contract and registry`

### Task 3: Mail security family

**Files:**
- Create: `src/infrastructure/recon/checks/mail.js`
- Modify: `src/infrastructure/recon/checks/checkRegistry.js` (register `mail`)
- Test: `tests/unit/recon/checks/mail.test.js`

**Interfaces:**
- Consumes: `Resolver` (Task 1), `result`, `CHECK_CATALOG` (Task 2).
- Produces: `evaluate(asset: { value: string }, { resolver }) -> Promise<CheckResult[]>` (one result for each of the ten `mail.*` ids, subject = `asset.value`); pure exports `parseSpf(txtRecords: string[]) -> { kind: 'none'|'multiple'|'ok', record?, all?: '+all'|'-all'|'~all'|'?all'|null, redirect?, terms }`, `parseDmarc(txtRecords: string[]) -> { kind: 'none'|'multiple'|'invalid'|'ok', policy?, subdomainPolicy? }`, `countSpfLookups(domain, resolver, { budget = 30, maxDepth = 10 }) -> Promise<{ count, complete }>`, and `DKIM_SELECTORS` (about 17 common selectors, e.g. `default`, `google`, `selector1`, `selector2`, `k1`, `s1`, `mail`, `dkim`).

- [ ] **Step 1: Write failing tests** (stub resolver keyed by host/type). One test per spec table row asserting the emitted `fail` result's `checkId`, `severity`, `verdict`; plus: `a replaced record passes the old check` (`+all` → none: `spf_permissive = pass`, `spf_missing = fail`); `v=spf1 -all and DMARC p=reject pass everything`; `a failed TXT lookup makes every check unknown`; `no MX or null MX drops spf_missing, spf_neutral, dmarc_missing and dkim_not_found to LOW`; `dkim_not_found is unverified and only when the domain has MX`; `~all is not a finding`; **Review Focus 1** `TXT chunks of a long SPF are joined before parsing`; **Review Focus 4** `an include loop and a budget overrun end as an unverified spf_lookup_limit`; **Review Focus 5** `P=REJECT ; PCT=100 parses as reject, and v=DMARC1 not first is dmarc_invalid`; `a subdomain asset inherits the parent DMARC (pass) and a co.uk-looking remainder is unverified`.
- [ ] **Step 2: Run** `pnpm test -- tests/unit/recon/checks/mail.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the signatures above. Parent-label fallback walks `_dmarc.<parent>` down to two labels and marks the result unverified when the remaining suffix is `co|com|org|net|gov|ac.<2-letter ccTLD>` shaped; no new dependency.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): SPF, DMARC and DKIM checks for owned domains`

### Task 4: Takeover family

**Files:**
- Create: `src/infrastructure/recon/checks/takeoverProviders.js`, `src/infrastructure/recon/checks/takeover.js`
- Modify: `src/infrastructure/recon/checks/checkRegistry.js` (register `takeover`)
- Test: `tests/unit/recon/checks/takeover.test.js`

**Interfaces:**
- Consumes: `Resolver`, `result`.
- Produces: `TAKEOVER_PROVIDERS` (array of `{ suffix, service, proof: 'nxdomain' | 'http', signature? }`, header comment credits upstream and states the list must stay vetted against a current public reference; ship only entries you could verify); `matchProvider(name) -> provider | null` (label-boundary suffix match, case-insensitive, trailing dot ignored); `NEEDS_PROBE = 'needs_probe'`; `evaluate(asset, { resolver, hosts: string[], probe?: (host, provider) => Promise<{ matched: boolean, status: number } | null> }) -> Promise<CheckResult[]>`, three results per host, at most 10 hosts in flight. Per host exactly one of the three ids may be `fail`; the others are `pass`. A resolving provider host that needs HTTP proof and has no `probe` yields `takeover.provider_error_page` = `unknown` with `reason: NEEDS_PROBE`.
- Behaviour pinned: walk `resolver.cname` up to 8 hops (loop or longer ⇒ all three `unknown`); the host itself NXDOMAIN ⇒ all `pass`; final target checked with `resolver.a`; NXDOMAIN must be seen on two consecutive queries, a differing second answer ⇒ `unknown`; provider + NXDOMAIN ⇒ `dangling_provider` fail; non-provider + NXDOMAIN ⇒ `dangling_cname` fail with verdict `unverified` and the spec reason; resolver `error` ⇒ `unknown`.

- [ ] **Step 1: Write failing tests**, one per behaviour above, using the spec's evidence strings, plus: **Review Focus 2** `a CNAME loop and a nine-hop chain are unknown`; **Review Focus 3** `evilgithub.io and github.io.attacker.net do not match github.io`; `healthy github.io CNAME with no probe is unknown needs_probe and produces no fail`; `probe match makes provider_error_page fail`; `a CNAME to a provider that now resolves and does not match passes`; `NXDOMAIN on the first query and a record on the second is unknown`; `at most 10 lookups are in flight` (counting stub).
- [ ] **Step 2: Run** `pnpm test -- tests/unit/recon/checks/takeover.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** per the pinned behaviour; a small bounded-concurrency helper inside `takeover.js`.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): dangling-CNAME takeover checks with a vetted provider list`

### Task 5: HTTP probe

**Files:**
- Create: `src/infrastructure/recon/checks/httpProbe.js`
- Test: `tests/unit/recon/checks/httpProbe.test.js`

**Interfaces:**
- Consumes: `isPublicIPv4` from `surface/hosts.js` (extend or add `isPublicAddress(ip)` in `httpProbe.js` for IPv6: refuse `::1`, `fc00::/7`, `fe80::/10`, IPv4-mapped private).
- Produces: `createProbe({ lookup?, request? }) -> (host, provider) => Promise<{ matched: boolean, status: number } | null>`. Resolves the host once, returns `null` (no request) when any address is not public, then requests **that validated address** (`servername`/`Host` = the name) with: https first (certificate errors tolerated, nothing sensitive is sent) then http, one GET to `/`, no redirect following, 8 s timeout, 100 KB body cap, `User-Agent: Atalaia-ReconChecks/1 (owned-domain check)`. `matched` = body contains `provider.signature`. `request` is injectable `(opts) => Promise<{ status, body }>` for tests.

- [ ] **Step 1: Write failing tests**: `refuses a host resolving to 10.0.0.5, 127.0.0.1, 169.254.169.254, ::1 and never calls request`; `requests the validated address, not the name` (assert `opts.address`); `does not follow a 301`; `truncates the body at 100 KB`; `matches the signature`; `falls back to http when https errors`; `sends the User-Agent`.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement**; default `request` built on `node:https`/`node:http` with a fixed `lookup: (_h, _o, cb) => cb(null, ip, family)`.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): an opt-in, address-pinned HTTP probe for takeover proof`

### Task 6: Migration and check store

**Files:**
- Create: `db/migrations/027_recon_checks.sql`, `src/infrastructure/recon/reconCheckStore.js`
- Modify: `src/infrastructure/recon/reconRunStore.js` (JSDoc kind `'dork'|'surface'|'checks'`)
- Test: `tests/integration/recon/checkStore.test.js`

**Interfaces:**
- Consumes: `checkInfo`, `Status`, `startRun`.
- Produces: migration widening `recon_runs.kind` to include `'checks'` and creating `recon_checks` exactly as the spec's Data section (unique `(asset_id, check_id, subject)`); `applyResults({ assetId, runId, results }) -> Promise<{ opened: Check[], reopened: Check[], upgraded: Check[], refreshed: number, resolved: number, unknown: number }>` (one transaction; lifecycle table and the extra rules in the spec: a repeat `fail` refreshes verdict/severity/evidence/reason; `upgraded` = a never-notified row that became `confirmed`); `openSubjects(assetId, family) -> Promise<string[]>` (subjects with OPEN/ACKNOWLEDGED findings of that family); `listChecks({ assetId?, status?, severity?, checkId?, limit = 200 }) -> Check[]` (excludes soft-deleted and `third_party` assets); `getCheck(id) -> Check | null`; `setStatus(id, status, { resolvedBy }) -> Check | null`; `markNotified(id, channels) -> Promise<void>`. `Check` fields: `id, assetId, assetValue, checkId, family, title, subject, severity, verdict, reason, evidence, status, resolvedBy, remediation (from the catalog), firstObservedAt, observedAt, acknowledgedAt, resolvedAt, notifiedAt, notifiedChannels`.

- [ ] **Step 1: Write failing integration tests** (lifecycle table, one test per row): `a fail inserts OPEN and returns it in opened`; `a repeat fail refreshes evidence and leaves status and acknowledged_at alone`; `an acknowledged finding stays acknowledged on a repeat fail`; `a pass auto-resolves OPEN and ACKNOWLEDGED with resolved_by auto`; `unknown never changes a row`; `an auto-resolved row reopens on fail, clears notified_at, appears in reopened`; `an operator-resolved row stays resolved on fail`; `a never-notified unverified row that becomes confirmed is returned in upgraded`; `a pass for a subject with no row is a no-op`; `listChecks hides a soft-deleted asset and a third_party asset`; `openSubjects returns only OPEN and ACKNOWLEDGED subjects`.
- [ ] **Step 2: Run** with `TEST_DATABASE_URL` set. Expected: FAIL.
- [ ] **Step 3: Write the migration and store**; named `@param` bindings; one `withTransaction`; `xmax = 0` for insert detection as `dorkFindingStore.js` does.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): the recon_checks table and its auto-clearing lifecycle`

### Task 7: Check alert

**Files:**
- Modify: `src/infrastructure/notifiers/reconNotify.js`
- Test: `tests/unit/notifiers/reconCheckNotify.test.js`

**Interfaces:**
- Produces: `summarizeCheck(check) -> { title, text }` (title `Recon check — <assetValue>`; lines: severity, check title, subject, evidence summary, `Fix: <remediation>`, `Note: <reason>` for unverified); `notifyReconCheck(check) -> Promise<Array<{ channel, ok }>>` reusing the four channel senders through `deliver`. Refactor the four `to*` senders to take a plain `{ id }` log context rather than a `DorkFinding` only if needed; do not change `notifyReconFinding` behaviour.

- [ ] **Step 1: Write failing tests**: `summarizeCheck lists severity, subject, evidence and the fix`; `an unverified check shows its reason`; `notifyReconCheck sends to every configured channel and isolates a failing one` (mock `axios` like existing notifier tests); `notifyReconFinding output is unchanged` (snapshot of `summarize`).
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file and `tests/unit/notifiers`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): alert on new recon checks across the existing channels`

### Task 8: `runReconChecks` use case

**Files:**
- Create: `src/application/runReconChecks.js`
- Test: `tests/unit/application/runReconChecks.test.js`

**Interfaces:**
- Consumes: `CHECK_FAMILIES`, `createResolver`/`resolverFromSettings`, `createProbe`, `applyResults`, `openSubjects`, `listSurface({ assetId, kind: 'subdomain' })`, `enabledAssets`, `startRun`/`finishRun`, `notifyReconCheck`, `markNotified`, `getSetting`, `SEVERITY_RANK`.
- Produces: `runReconChecks({ onProgress }, deps) -> Promise<{ skipped: string } | { runId, status, domains, opened, reopened, resolved, errors }>` with injectable `deps` (as `runSurfaceScan` does). Skips with `'checks are off'` / `'nothing to do'`. Per owned domain: `hosts` = (current non-removed `subdomain` items ∪ `openSubjects(asset.id,'takeover')`), capped at 1000 **after** the union is built with open subjects kept first; run every family with `Promise.allSettled` (a failing family never blocks the other; its results are not applied and it adds an error); `applyResults`; alert each of `opened ∪ reopened ∪ upgraded` that is `confirmed`, severity ≥ `reconMonitor.notifyMinSeverity`, and `notifiedAt` null, via `notifyReconCheck` then `markNotified`. Run summary per domain: `{ hosts, needsProbe, unknown, takeover: 'no subdomain inventory' | 'checked', mail: 'ok' | 'error' }`; run status `ok | partial | failed` by the same rule as the surface scan; probe is built only when `reconMonitor.takeoverHttpProbe` is true.

- [ ] **Step 1: Write failing tests** (all deps stubbed): `skips when checks are off`; `an open finding's host is evaluated even when it fell out of the inventory`; `open subjects survive the 1000-host cap`; `a failing family does not block the other and the run is partial`; `alerts only confirmed findings at or above the threshold`; `an unverified finding never alerts`; `an upgraded row alerts once`; `a domain with no inventory and no open findings reports no subdomain inventory`; `needsProbe is counted when the probe is off`; `a resolver error leaves findings untouched`.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): the checks run, with alerting and per-domain coverage`

### Task 9: Settings, queue, worker, schedule

**Files:**
- Modify: `src/infrastructure/settings.js`, `src/infrastructure/queue/jobs.js`, `src/infrastructure/queue/workers.js`, `docs/queues.md`
- Test: `tests/integration/queue/definitions.test.js` (extend if it enumerates queues)

**Interfaces:**
- Produces: settings `reconMonitor.checksEnabled` (boolean, env `RECON_CHECKS_ENABLED`, default false), `reconMonitor.checksCron` (string, env `RECON_CHECKS_CRON`, fallback `30 4 * * *`), `reconMonitor.takeoverHttpProbe` (boolean, env `RECON_TAKEOVER_HTTP_PROBE`, default false, help text states it sends one GET to your own subdomains), `reconMonitor.checksResolvers` (string, env `RECON_CHECKS_RESOLVERS`, default empty, help says pinned resolvers are told the checked names). `QUEUES.RECON_CHECKS = 'recon.checks'`, definition `{ policy: 'exclusive', retryLimit: 1, retryDelay: 600, expireInSeconds: 1800, why }`, a `SCHEDULES` entry with `setting: 'reconMonitor.checksCron'`, `enabledSetting: 'reconMonitor.checksEnabled'`. Worker handler mirrors the surface one and calls `runReconChecks`.

- [ ] **Step 1: Write failing test**: `the queue definitions test knows recon.checks as exclusive` and `schedule fallback is 30 4 * * *` (extend the existing assertions).
- [ ] **Step 2: Run** `pnpm test -- tests/integration/queue/definitions.test.js` with the DB. Expected: FAIL.
- [ ] **Step 3: Implement** the settings, queue, schedule, handler, and the `docs/queues.md` row.
- [ ] **Step 4: Run** that file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): the recon.checks queue, schedule and settings`

### Task 10: REST API

**Files:**
- Create: `src/interface/http/reconChecksRoutes.js`, `src/application/triageReconCheck.js`
- Modify: `src/interface/http/reconRoutes.js` (mount `createReconChecksRoutes()` next to the surface routes), `src/interface/http/reconSurfaceRoutes.js` (`/runs` accepts `kind=checks`)
- Test: `tests/integration/recon/checks.test.js`

**Interfaces:**
- Produces: `acknowledgeReconCheck(id, changedBy)` and `resolveReconCheck(id, changedBy)` (same guards and errors as `acknowledgeReconFinding`; resolve sets `resolvedBy: 'operator'`). Routes inside the recon router: `GET /checks` → `{ enabled, lastRun, coverage, checks }` (filters `assetId, status, severity, checkId`, validated; `coverage` = `lastRun.summary.domains` or `{}`), `GET /checks/:id` (404), `POST /checks/:id/acknowledge`, `POST /checks/:id/resolve` (404 / 409 as findings), `GET /checks/scan` (`queueState`), `POST /checks/scan` (`409` with a hint while off, `409` while running, else `202 { accepted, jobId }`). Route order: `/checks/scan` before `/checks/:id`.

- [ ] **Step 1: Write failing integration tests** (supertest, `createApp()`, schema `recon_checks_api`): list and each filter; `400` on a bad `assetId`/`severity`; `404` unknown id; acknowledge then resolve; resolve of a RESOLVED row `409`; `POST /checks/scan` `409` while off, `202` when on, `409` second time; `403 feature_disabled` when `reconMonitor.enabled` is off; `GET /runs?kind=checks` returns checks runs; `a check never exposes more than the Check fields`.
- [ ] **Step 2: Run** with the DB. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file and `tests/integration/recon/surface.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): REST routes for checks, triage and on-demand runs`

### Task 11: MCP tools

**Files:**
- Modify: `src/interface/mcp/tools.js`
- Test: the existing MCP tools test (find it with `grep -rl "recon_list_findings" tests`); add cases there.

**Interfaces:**
- Produces: `recon_list_checks` (read-only; inputs `assetId?`, `status?`, `severity?`, `checkId?`, `limit?`; returns `{ count, checks: [{ id, assetValue, checkId, title, subject, severity, verdict, reason, status, remediation, observedAt }] }`) and `recon_run_checks` (queues `QUEUES.RECON_CHECKS`; returns `{ accepted, jobId }` or `{ accepted: false, ...queueState }`). Both call `requireReconEnabled()`.

- [ ] **Step 1: Write failing tests**: tool names are registered; `recon_list_checks` honours the filters; `recon_run_checks` reports the running job; both throw when recon is disabled.
- [ ] **Step 2: Run** that test file. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): MCP tools to list and run recon checks`

### Task 12: Documentation

**Files:**
- Modify: `docs/recon-monitor.md`, `README.md`, `CLAUDE.md` (one line in the recon/queue description)

**Interfaces:**
- Produces: a "Checks" section in `docs/recon-monitor.md` covering what runs, exactly what each run sends where (system or pinned resolver; the probe's single GET to your own subdomains), each check id with severity and fix, the lifecycle (auto-clear, reopen, operator-resolve stays), the default alert behaviour (only `+all` and confirmed takeovers alert at `HIGH`), the four settings in the env table, and the upstream credit. One line in `README.md`.

- [ ] **Step 1: Write** the docs. No new page, so `docs/README.md` index is unchanged.
- [ ] **Step 2: Verify** `node docs/site/build.mjs` succeeds (the docs site builds from these files) and no link is broken.
- [ ] **Step 3: Commit** `docs(recon): document the takeover and mail-security checks`

### Task 13: Console tab

**Files:**
- Create: `ui/src/pages/recon/ReconChecks.tsx`
- Modify: `ui/src/pages/recon/types.ts` (`ReconCheckView`, `ChecksPayload`), `ui/src/pages/recon/ReconTabs.tsx` (tab `{ to: '/recon/checks', label: 'Checks' }` after Surface), `ui/src/App.tsx` (lazy `ReconChecks` page and `<Route path="/recon/checks" ...>`)

**Interfaces:**
- Consumes: `GET /recon-monitor/checks`, `POST /recon-monitor/checks/:id/acknowledge|resolve`, `POST /recon-monitor/checks/scan` (Task 10).
- Produces: a page following `ReconSurface.tsx`/`ReconFindings.tsx`: findings grouped by severity, each row showing subject, check title, evidence, "How to fix", status badge and acknowledge/resolve buttons; a coverage line per domain from `coverage` ("checked N hosts; M need the HTTP probe to be verified; no subdomain inventory for example.org"); a "Checks are off" notice naming `RECON_CHECKS_ENABLED`; a Run button wired to the scan route; asset scope from `useAssetScope()`.

- [ ] **Step 1: Implement** the types, page, tab and route by mirroring the Surface and Findings pages.
- [ ] **Step 2: Verify** `pnpm --filter atalaia-console run typecheck` and `pnpm --filter atalaia-console run build` both pass.
- [ ] **Step 3: Verify in the app** with `./scripts/atalaia.sh up`: enable `RECON_CHECKS_ENABLED`, add an owned domain, run a check, see the tab; report what was seen (a screenshot via the browser pane).
- [ ] **Step 4: Commit** `feat(console): a Checks tab with coverage, triage and a run button`

### Final: whole-branch verification

- [ ] Run the full suite with the DB: `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54622/postgres pnpm test`. Expected: all pass, no new skips.
- [ ] Re-read the spec's Goals and Anti-goals against the diff: no packet to a non-owned host, no private-address request, no auto-clear on a failed lookup.
