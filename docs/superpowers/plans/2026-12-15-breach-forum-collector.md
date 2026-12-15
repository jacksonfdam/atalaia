# Breach Forum Collector (Playwright) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an operator-authorized, credentialed Playwright breach source (`browser` kind) that logs into forums with the operator's own account, searches the monitored assets, scrapes result pages, and feeds them into the existing breach matcher.

**Architecture:** A new `browser` source kind in `breachSourceRegistry.js`, three code-preset forums (BreachForums, XSS.is, Exploit.in) plus one operator-configured generic entry, all driving one shared `browserCollector` Playwright engine. Credentials (username+password) are stored encrypted in `breach_source_config`; the non-secret recipe and an optional session-state escape hatch ride in new columns. `fetch(assets)` returns the same `{text, ref, recordCount}` content items `collectBreachData` already consumes, so the matcher, dedup, severity, and alerting are untouched. Playwright + Chromium land in the worker image only.

**Tech Stack:** Node ESM, Express, Postgres (`pg`), pg-boss, Playwright (chromium), Jest (`--experimental-vm-modules`), React console.

**Spec:** docs/superpowers/specs/2026-12-15-breach-forum-collector-design.md

## Global Constraints

- ES modules, explicit `.js` import extensions, `#app/*` → `./src/*`.
- `src/domain/` stays import-free — this feature is infrastructure + application only.
- Secrets encrypted at rest via `crypto.js` (AES-256-GCM); a write is refused with a clear error when `canEncrypt()` is false. Credentials never returned over the API — masked username hint only, never the password, never cookies.
- Env precedence: `<NAME>_FORUM_USER` / `<NAME>_FORUM_PASSWORD` pin a source's credentials and make the console fields read-only; a write then returns `409` (same guard the rest of Atalaia uses).
- All browser sources `defaultEnabled: false`, `tier: 'standard'`, opt-in, inert until credentials present.
- Long work is a job: collection runs in the worker under the existing breach collect cycle. The API never launches a browser.
- Logs carry counts + actor only, never matched content or credentials.
- Migrations in `db/migrations/`, applied on boot in filename order, one transaction each. Next file is `017_`.
- `pnpm` only. Tests need `TEST_DATABASE_URL`; the Playwright test additionally needs a local Chromium (`npx playwright install chromium`) and skips with a clear message when absent, like the DB-less suites.
- The worktree jest quirk: run suites with `bash .superpowers/sdd/2026-12-14-recon-monitor/jest.sh <pattern>` is recon-specific; for this plan use the project runner with the config that does not ignore `/.claude/` — the executor confirms the exact command at setup and records it in the ledger.

## Review Focus

- **Silent login failure.** A forum login POST that returns 200 but is not actually authenticated (wrong password, bot wall) must be caught by asserting `loggedInSelector` is present after submit — otherwise the run scrapes the logged-out page and reports false-empty. Pinned in Task 4.
- **Expired session state.** A stored `storageState` that no longer authenticates must fail the same login gate cleanly (reason logged), never crash the collect cycle. Pinned in Task 4.
- **Credential round-trip integrity.** A password with unicode/`:`/quotes must survive encrypt → JSON → decrypt unchanged, and must never appear in `describeSource` output. Pinned in Task 2.
- **Unconfigured generic entry.** `collectableSources()` must exclude the generic `playwright` entry when it has credentials but no recipe (and any browser source with no credentials), so the engine never launches without a target. Pinned in Task 5.
- **Env-locked write.** A credentials `PUT` on a source pinned by `<NAME>_FORUM_USER`/`_PASSWORD` must return `409`, not silently no-op. Pinned in Task 6.

---

### Task 1: Migration — browser-source columns

**Files:**
- Create: `db/migrations/017_breach_browser_source.sql`
- Test: `tests/integration/db/breachBrowserMigration.test.js`

**Interfaces:**
- Produces: `breach_source_config` gains `config_json jsonb` (nullable) and `storage_state_cipher text` (nullable).

- [ ] **Step 1: Write the failing test** — applies migrations against the test schema, then asserts `information_schema.columns` shows `config_json` and `storage_state_cipher` on `breach_source_config`. Model it on the existing migration integration test.

- [ ] **Step 2: Run it, verify it fails** — columns absent.
Run: the project integration runner for `breachBrowserMigration`. Expected: FAIL (columns missing).

- [ ] **Step 3: Write the migration** — `ALTER TABLE breach_source_config ADD COLUMN config_json jsonb, ADD COLUMN storage_state_cipher text;` in one statement, matching the house migration style (comment header explaining the two columns).

- [ ] **Step 4: Run it, verify it passes.** Expected: PASS.

- [ ] **Step 5: Commit** — `git add db/migrations/017_breach_browser_source.sql tests/integration/db/breachBrowserMigration.test.js && git commit`.

---

### Task 2: Browser credentials + recipe in breachSourceConfig

**Files:**
- Modify: `src/infrastructure/breach/breachSourceConfig.js`
- Test: `tests/integration/api/breachSourceConfig.browser.test.js`

**Interfaces:**
- Consumes: `encrypt`/`decrypt`/`maskSecret`/`canEncrypt` from `crypto.js`; `breach_source_config` columns from Task 1.
- Produces:
  - `envCredsFor(name) -> { userVar: string, passVar: string }` (e.g. `BREACHFORUMS_FORUM_USER`, `BREACHFORUMS_FORUM_PASSWORD`).
  - `isCredsEnvLocked(name) -> boolean`.
  - `saveBrowserCredentials(name, { username, password }, changedBy) -> Promise<describe>` — stores `encrypt(JSON.stringify({username,password}))` in `api_key_cipher`, `maskSecret(username)` in `api_key_hint`; throws when env-locked or `!canEncrypt()`; empty strings clear.
  - `resolveBrowserCredentials(name) -> Promise<{ username, password } | null>` — env vars win; else decrypt; null when absent or undecryptable (reason logged).
  - `saveBrowserRecipe(name, recipe, changedBy) -> Promise<describe>` — stores recipe object in `config_json`.
  - `resolveBrowserRecipe(name) -> Promise<object | null>`.
  - `resolveStorageState(name)` / `saveStorageState(name, stateJson, changedBy)` — encrypted in `storage_state_cipher`, null when absent.
  - `describeSource(name)` extended with `hasCredentials`, `credsEnvLocked`, `hasRecipe`, `hasSession` — never the password, recipe secrets-free, never cookies.

- [ ] **Step 1: Write the failing tests** — `describeWithDatabase`:
  - store credentials with a unicode/`:`-bearing password → `resolveBrowserCredentials` round-trips it exactly; `describeSource` returns `hasCredentials: true` and a masked username and **no** `password` field anywhere in the object.
  - env vars `FOO_FORUM_USER`/`FOO_FORUM_PASSWORD` set → `resolveBrowserCredentials('foo')` returns them, `isCredsEnvLocked('foo')` true, `saveBrowserCredentials('foo', …)` throws.
  - `saveBrowserRecipe`/`resolveBrowserRecipe` round-trip a recipe object; `hasRecipe` reflects it.
  - `saveStorageState`/`resolveStorageState` round-trip; `hasSession` reflects it; cookies never in `describeSource`.

- [ ] **Step 2: Run, verify fail** — helpers undefined.

- [ ] **Step 3: Implement** the helpers in `breachSourceConfig.js`, mirroring the existing `saveSourceConfig`/`resolveSourceKey`/`describeSource` discipline (env precedence, `canEncrypt` guard, defensive decrypt).

- [ ] **Step 4: Run, verify pass.**

- [ ] **Step 5: Commit** config module + test.

---

### Task 3: Forum recipe presets

**Files:**
- Create: `src/infrastructure/breach/sources/forumRecipes.js`
- Test: `tests/unit/breach/forumRecipes.test.js`

**Interfaces:**
- Produces:
  - A `Recipe` shape: `{ loginUrl, usernameSelector, passwordSelector, submitSelector, loggedInSelector, searchUrlTemplate, resultSelector }`.
  - `getRecipe(name) -> Recipe | null` for `breachforums`, `xss`, `exploit`; null otherwise.
  - `REQUIRED_RECIPE_FIELDS` array, and `isCompleteRecipe(recipe) -> boolean` (every required field a non-empty string, `searchUrlTemplate` contains `{asset}`) — reused by the generic entry's config validation.

- [ ] **Step 1: Write the failing test** — each of the three presets returns a recipe where every `REQUIRED_RECIPE_FIELDS` entry is a non-empty string and `searchUrlTemplate` includes `{asset}`; `getRecipe('nope')` is null; `isCompleteRecipe` false on a recipe missing a field or a template without `{asset}`.

- [ ] **Step 2: Run, verify fail.**

- [ ] **Step 3: Implement** `forumRecipes.js` with best-effort selectors for the three forums and the validator. Selectors are best-effort against live markup; document that a stale selector yields zero items, never a crash.

- [ ] **Step 4: Run, verify pass.**

- [ ] **Step 5: Commit.**

---

### Task 4: Playwright collector engine (+ dependency, worker image)

**Files:**
- Create: `src/infrastructure/breach/sources/browserCollector.js`
- Create: `tests/integration/breach/browserCollector.test.js` (local fake-forum HTTP server fixture)
- Modify: `package.json` (add `playwright`), worker Dockerfile (`playwright install --with-deps chromium`)

**Interfaces:**
- Consumes: `playwright` (chromium); a recipe (Task 3 shape); credentials `{username,password}` and/or a `storageState`.
- Produces: `collectFromForum({ recipe, credentials, storageState, assets, maxPages }) -> Promise<Array<{ text, ref, recordCount }>>`.
  - With `storageState`: load it, open a target, assert `loggedInSelector`; skip password login.
  - Else: navigate `loginUrl`, fill `usernameSelector`/`passwordSelector`, click `submitSelector`, then assert `loggedInSelector` — throw `Error('login gate not satisfied for <name>')` when absent.
  - For each queryable asset, navigate `searchUrlTemplate` with `{asset}` substituted (URL-encoded), read `resultSelector`'s text, map to one content item `{ text, ref: pageUrl, recordCount: lines }` (reuse the manualImport text-normalisation shape).
  - Bounded by `maxPages`; serial navigation; per-nav timeout; always closes the browser.

- [ ] **Step 1: Add the dependency** — `pnpm add playwright`; add the Chromium install line to the worker Dockerfile. (Build-time only; no behaviour yet.)

- [ ] **Step 2: Write the failing test** — a `describeWithBrowser` guard (skips with a clear message when chromium is unavailable). Start a local Express server serving: `/login` (a form posting to `/do-login` which sets a cookie and redirects to `/home` showing a `#me` element), and `/search?q=…` (a page whose `.result` shows `found: <q>:leaked`). Point a recipe at `http://127.0.0.1:<port>`. Assert:
  - correct creds → one item per asset whose `text` contains `<asset>:leaked` and `ref` is the search URL;
  - wrong password → the page lacks `#me` → `collectFromForum` throws the login-gate error;
  - passing the post-login `storageState` with `credentials: null` → items returned without hitting `/login`.

- [ ] **Step 3: Run, verify fail** — `collectFromForum` undefined.

- [ ] **Step 4: Implement** `browserCollector.js`.

- [ ] **Step 5: Run, verify pass** (and the skip path when chromium absent is clean).

- [ ] **Step 6: Commit** engine + test + `package.json`/lockfile + Dockerfile.

---

### Task 5: Source modules + registry wiring

**Files:**
- Create: `src/infrastructure/breach/sources/breachforums.js`, `xss.js`, `exploit.js`, `playwrightForum.js`
- Modify: `src/infrastructure/breach/breachSourceRegistry.js`
- Test: `tests/integration/api/breachSourceRegistry.browser.test.js`

**Interfaces:**
- Consumes: `getRecipe`/`isCompleteRecipe` (Task 3), `resolveBrowserCredentials`/`resolveBrowserRecipe`/`resolveStorageState` (Task 2), `collectFromForum` (Task 4).
- Produces:
  - Each source module exports `unconfiguredReason()` (credentials absent → a reason; for `playwright`, also recipe absent/incomplete → a reason; else null) and `fetch(assets)` (resolve recipe+creds+session, delegate to `collectFromForum`).
  - Registry: new `kind: 'browser'`, `tier: 'standard'` entries `breachforums`, `xss`, `exploit`, `playwright`, all `defaultEnabled: false`, each with a `disabledReason`.
  - `collectableSources()` now returns enabled **autonomous** sources (`vendor` **or** `browser`) whose `unconfiguredReason()` is null — manual still excluded.

- [ ] **Step 1: Write the failing tests** — stub `browserCollector` and the config resolvers with `jest.unstable_mockModule`:
  - `listSources()` includes the four browser entries, all disabled by default, `kind: 'browser'`.
  - `collectableSources()`: excludes a browser source with no credentials; excludes `playwright` with credentials but no complete recipe; includes `breachforums` once credentials resolve.
  - a configured source's `fetch(assets)` calls `collectFromForum` with the preset recipe and resolved credentials and returns its items.

- [ ] **Step 2: Run, verify fail.**

- [ ] **Step 3: Implement** the four modules and the registry changes. Keep `bind()` working for all kinds; `collectableSources` filters by kind-in-(vendor,browser) and null `unconfiguredReason`.

- [ ] **Step 4: Run, verify pass**, and run the existing breach registry/collect suites to confirm vendor/manual behaviour is unchanged.

- [ ] **Step 5: Commit.**

---

### Task 6: HTTP routes for browser sources

**Files:**
- Modify: `src/interface/http/breachSourceRoutes.js` (the existing breach-sources routes)
- Test: `tests/integration/api/breachSourceRoutes.browser.test.js`

**Interfaces:**
- Consumes: Task 2 config helpers, Task 5 registry.
- Produces:
  - `PUT /breach-monitor/sources/:name/credentials` `{ username, password }` — write-only; `409` when creds env-locked; `400` for a non-browser source.
  - `PUT /breach-monitor/sources/:name/recipe` `{ recipe }` — generic entry only; validates with `isCompleteRecipe`.
  - `PUT /breach-monitor/sources/:name/session` `{ storageState }` — stores encrypted.
  - Status payload for a browser source includes `kind`, `hasCredentials`, masked username, `hasRecipe`, `hasSession`, `credsEnvLocked` — never a secret.

- [ ] **Step 1: Write the failing tests** — mount `createApp()` with a stub cache (no port, no fetch):
  - `PUT …/credentials` then `GET` status → `hasCredentials: true`, masked username, response JSON contains no `password`.
  - with `BREACHFORUMS_FORUM_USER`/`_PASSWORD` set → `PUT …/credentials` returns `409`.
  - `PUT …/recipe` on `playwright` with an incomplete recipe → `400`; complete → `hasRecipe: true`.

- [ ] **Step 2: Run, verify fail.**

- [ ] **Step 3: Implement** the routes (factory **not** async; delegate to config helpers). Reuse the existing env-lock→409 pattern.

- [ ] **Step 4: Run, verify pass.**

- [ ] **Step 5: Commit.**

---

### Task 7: Console — browser-source fields

**Files:**
- Modify: `ui/src/pages/breach/*` (the breach-sources page/components) and `ui/src/.../types.ts`
- Test: `ui` typecheck (`pnpm --filter atalaia-console run typecheck`), plus a component test if the breach page already has one.

**Interfaces:**
- Consumes: the Task 6 status payload + endpoints via the BFF.
- Produces: a credentials form (username+password, write-only, masked-when-set), a recipe editor for the generic `playwright` entry, an optional session-state upload, and env-locked read-only state — mirroring how the vendor key field and the recon provider pages render.

- [ ] **Step 1:** add the browser fields to the breach-source view type(s).
- [ ] **Step 2:** render the credentials/recipe/session controls, gated by `kind === 'browser'`, reusing the existing masked-secret + env-locked patterns.
- [ ] **Step 3:** `pnpm --filter atalaia-console run typecheck` → passes; build the client.
- [ ] **Step 4: Commit.**

---

### Task 8: Documentation + env example

**Files:**
- Modify: `docs/breach-monitor.md` (new "Forum collector (Playwright)" section), `.env.example` (`BREACH_BROWSER_MAX_PAGES`, the `<NAME>_FORUM_USER`/`_PASSWORD` pattern), `README.md` if it enumerates breach sources.
- Modify: `docs/README.md` only if a new page were added (it is not — editing the existing page).

- [ ] **Step 1:** document the `browser` source kind: operator-responsibility note (own account, ToS/legal risk, default-off), stored-credential auth, the generic recipe, the session-state escape hatch, the worker-image cost, and the config/env vars. Keep the manual source's existing "out of scope" wording honest by noting the browser source is the opt-in, operator-authorized extension of it.
- [ ] **Step 2:** add the env vars to `.env.example`.
- [ ] **Step 3: Commit.**

---

## Notes for the executor

- Run the full breach suite (registry, collect, routes, config) after Task 5 and again at the end — the browser kind changes `collectableSources`, which the vendor path shares.
- The Playwright test is the one suite that needs a browser binary; keep it behind `describeWithBrowser` so a machine without chromium still gets a green run with a skip note, and say so in the ledger.
- Final whole-branch review on the most capable model before finishing, per executing-plans.
