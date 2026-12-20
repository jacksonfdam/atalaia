# Wayback Machine Surface Source Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `wayback` surface source that reports archived hostnames and sensitive archived URLs of owned domains, always labelled "archived, liveness unknown", never alerting and never removing.

**Architecture:** One new source file plus a pure rule-derivation module that turns the dork catalog's URL-visible operators into path rules. A descriptor flag `accumulates` makes the runner upsert a source's kinds but never reconcile them for removal. Two new surface kinds reuse the existing items, change history and console.

**Tech Stack:** Node 24 ES modules, Express, Postgres, Jest (ESM) with `TEST_DATABASE_URL`, React/TypeScript console with vitest.

**Spec:** `docs/superpowers/specs/2026-12-20-wayback-source-design.md` (read its "Settled after the builder check" section: it fixes the grammar and the field names used below).

## Global Constraints

- Branch `feat/wayback-source` is cut from `feat/surface-sources` (PR 152) and builds on its collect contract, `SourceRateLimited` and migration 027. Do not merge or rebase onto anything else.
- pnpm only; ES modules with explicit `.js` extensions; `#app/*` maps to `./src/*`; `ui/` never imports from `src/`; domain layer imports nothing external.
- Registries over switches: the source is one file plus one `REGISTRY` entry; the catalog stays the only list of sensitive-path rules.
- Passive and read-only outward: the only request goes to `web.archive.org` and carries the domain name. Nothing is sent to an owned host and archived copies are never fetched (the console only builds a link).
- Nothing unverified is claimed: kind names, labels and notes say "archived"; no liveness field exists.
- **Never store a query string, a fragment or userinfo.** Stored URLs are rebuilt from a parsed URL as `scheme://host/path`.
- The source is off by default, has no key and sends no alerts. New migration `028_recon_surface_archive.sql` (renumber at merge to the next free number, and say so in the PR).
- Commits: English, microcommits, explicit `git add` paths (never `-A`), **no assistant attribution of any kind** (the user's global rule overrides any attribution reminder), PR body without a footer.
- Tests: `pnpm test -- <path>`; integration with `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54622/postgres`. Console: `pnpm --filter atalaia-console run typecheck|build|test`.
- Fixtures: the research environment could not reach web.archive.org, so fixtures follow the CDX README's documented shape (header row, string values). The ledger and PR must say the shape was not verified against a live response.

## Review Focus

Each has a test in the task named in brackets.

1. **No secret survives**: archived URLs with `?token=…`, `#frag`, `user:pass@host` and an odd port must store only `scheme://host/path`, asserted on the whole item JSON [Task 3].
2. **A kind that never removes never removes**: with the source answering, failing, rate-limited and returning nothing, existing `archived_*` items are never marked removed, while sibling kinds keep their normal rules [Task 1].
3. **Rules cannot flood or misfire**: an `OR` group is any-of, `intext`-only templates yield no rule, a bare short `inurl` yields none, a dotfile `/.env` matches `ext:env`, and the 500-URL cap keeps the highest severity first [Task 2, Task 3].
4. **Hosts outside the domain or malformed** (other domains, the apex, `user@host`, garbage, uppercase) are dropped or normalised, never stored as-is [Task 3].
5. **Archive is not live in the UI and counts**: archived items never enter the live "N new" badge or `summary.added`; a host that is also a current subdomain is not repeated; truncation and the "archived" disclaimer show [Tasks 1, 4].

---

### Task 1: Kinds, migration and the `accumulates` runner rule

**Files:**
- Create: `db/migrations/028_recon_surface_archive.sql`
- Modify: `src/infrastructure/recon/surfaceSourceRegistry.js` (`SURFACE_KINDS`, typedef), `src/application/runSurfaceScan.js`
- Test: `tests/unit/application/runSurfaceScan.test.js` (extend), `tests/integration/recon/surface.test.js` (extend)

**Interfaces:**
- Produces: `SURFACE_KINDS` gains `'archived_host'`, `'archived_url'`.
- Produces (collect contract, extending PR 152's): `collect()` may return `{ items, unavailable?, truncated?: string[] }`; each `truncated` entry is `'captures'` or `'urls'`.
- Descriptor flag `accumulates?: boolean`: the runner upserts its items but never includes any kind it reports in the `kinds` passed to `reconcileSurface`, whatever the outcome. (A kind reported by both an accumulating and a normal source is not a case; do not handle it.)
- Run summary gains `archivedAdded: number` (items added of accumulating kinds; `added` counts only the others) and `truncated: Array<{ domain, source, what }>`.

- [ ] **Step 1: Write the failing tests.** Runner unit tests: `an accumulating source's items are upserted and its kinds are never reconciled`, `…even when it answered with nothing`, `…even when it failed` (kinds of sibling sources still reconcile normally), `archived items are counted in archivedAdded, not added`, `truncated entries are listed in summary.truncated with domain and source`, `a rate-limited accumulating source stops for the run` (reuse PR 152's behaviour). Integration: `the archived kinds are accepted by the check constraint and old items survive the migration`.
- [ ] **Step 2: Run** `pnpm test -- tests/unit/application/runSurfaceScan.test.js` and the integration file. Expected: FAIL (check constraint on `archived_host`; flag ignored).
- [ ] **Step 3: Implement** the migration (drop and recreate `recon_surface_items_kind_check` with all ten kinds, idempotent, one transaction), the `SURFACE_KINDS` entries, the typedef line, and the runner rule: compute the accumulating kind set from `sources.filter(s => s.accumulates)`, subtract it from `kinds`, split `outcome.added` by that set into `added` / `archivedAdded`, read `truncated` from a collect result next to `unavailable`.
- [ ] **Step 4: Run** the unit file, then `TEST_DATABASE_URL=… pnpm test -- tests/integration/recon`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): a surface kind that accumulates and is never reconciled for removal` (explicit paths).

---

### Task 2: URL rules derived from the dork catalog

**Files:**
- Create: `src/infrastructure/recon/surface/archiveRules.js`
- Test: `tests/unit/infrastructure/recon/archiveRules.test.js`

**Interfaces:**
- Produces: `parseUrlTests(dork: string) → Array<{ ext: string[] } | { inurl: string[] }>` (pure). Space-separated terms are AND; a parenthesised group with `OR` is any-of (its values merge into one test); `ext:`/`filetype:` values become `ext` tests (lower-case, no dot), `inurl:` values become `inurl` tests (lower-case, quotes stripped); `-` negations, `intitle:`, `intext:`, `site:` and bare words are dropped.
- Produces: `deriveRules(templates) → Rule[]` where `Rule = { ruleId: string, category: string, title: string, severityHint: string, tests: Array<{ ext: string[] } | { inurl: string[] }> }`. `ruleId` is the template's `externalId`. A template yields a rule only if it has at least one `ext` test or an `inurl` value of four or more characters (shorter `inurl` values are dropped from the test, and a template left with no tests yields none).
- Produces: `matchRule(rule, pathname: string) → boolean`: every test must hold; `ext` compares the extension of the last path segment (a leading-dot name such as `.env` has extension `env`); `inurl` is a case-insensitive substring of the pathname.
- Produces: `loadRules() → Rule[]`: `deriveRules(loadSeed())` from `dorkCatalog.js` (domain templates only: `target === 'domain'`).

- [ ] **Step 1: Write the failing tests** (names and assertions): `parseUrlTests` for `filetype:env DB_PASSWORD` → `[{ext:['env']}]`; `inurl:wp-config filetype:bak` → both tests; `(ext:bak OR ext:old OR ext:orig)` → one any-of `ext` test of three; `intext:"x" intitle:y` → `[]`; `-inurl:foo ext:sql` → only `ext`. `matchRule`: `/.env` matches `ext:env`; `/backup/db.SQL` matches `ext:sql`; `/a/wp-config.bak` needs both tests; `/x/ENV` does not match `ext:env`; an `inurl` substring is case-insensitive. `deriveRules` over the real seed: every rule has a non-empty `tests`; an `intext`-only template yields none; the `.env` template (`externalId: env-files`) yields a rule with `ext` `env` and `severityHint` `CRITICAL`; `loadRules()` is non-empty and contains no leak-site (`target !== 'domain'`) template.
- [ ] **Step 2: Run** the file. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `archiveRules.js` per the Interfaces block. A tokenizer that respects parentheses and double quotes is enough; do not build a general dork parser.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): derive archived-URL rules from the dork catalog`.

---

### Task 3: The Wayback source

**Files:**
- Create: `src/infrastructure/recon/surface/wayback.js`
- Modify: `src/infrastructure/recon/surfaceSourceRegistry.js` (descriptor, last in the list)
- Test: `tests/unit/infrastructure/recon/wayback.test.js`, `tests/unit/infrastructure/recon/surfaceSourceRegistry.test.js` (extend)

**Interfaces:**
- Consumes: `SourceRateLimited` (`./sourceErrors.js`), `HOSTNAME`, `normaliseName` helpers (`./ctCommon.js`), `loadRules`/`matchRule` (Task 2), `USER_AGENT` (`../../feeds/feedUtils.js`).
- Produces: `export const kinds = ['archived_host', 'archived_url']`; `export const MAX_URLS = 500`, `PAGE_ROWS`, `MAX_PAGES`, `PAGE_DELAY_MS` (builder sets values; `PAGE_ROWS` well under the documented server maximum of 150000).
- Produces: `parseCaptures(domain, rows, { rules }) → { items, truncatedUrls: boolean }` (pure). `rows` are the CDX JSON data rows `[original, timestamp, statuscode]` (header already removed). Rules for items below.
- Produces: `collect(asset, { fetchPage = defaultFetchPage, rules = loadRules(), sleep = defaultSleep } = {}) → Promise<{ items, truncated: string[] }>` where `fetchPage(url) → Promise<{ status: number, retryAfter: string|null, body: any }>`.
- Descriptor: `{ name: 'wayback', label: 'Wayback Machine (Internet Archive)', kinds, requiresKey: false, defaultEnabled: false, accumulates: true, note }`. The note states what is sent (the domain name, to web.archive.org), that nothing is sent to owned hosts, that results are historical and say nothing about what is live, and that the Archive's terms for API clients were not reviewed.

Behaviour: query `https://web.archive.org/cdx/search/cdx?url=<domain>&matchType=domain&output=json&fl=original,timestamp,statuscode&collapse=urlkey&filter=statuscode:[23]..&limit=<PAGE_ROWS>&showResumeKey=true`, continued with `resumeKey` (the documented trailing `[]` then one-element key array; no key means done), a delay between pages, at most `MAX_PAGES` pages. Reaching the cap is recorded as `'captures'` in `truncated` and is **not** an error. `429`, or any non-2xx carrying `Retry-After`, throws `SourceRateLimited`; any other non-2xx, a body that is not an array of arrays, or a network error throws a plain Error.

Items: each row's `original` is parsed with `new URL`; a row with userinfo, a failed parse, a non-http(s) scheme, a host that is the apex or outside the domain, or a host failing `HOSTNAME` is dropped. `archived_host`: one per host, `details: { firstCaptured }` (earliest `YYYY-MM-DD` among its rows). `archived_url`: for a row whose pathname matches a rule, `value = scheme://host/path` rebuilt from the parsed URL (query, fragment, userinfo never present, default ports removed), one per distinct value, `details: { category, title, severityHint, ruleId, firstCaptured, timestamp }`; at most `MAX_URLS` kept, highest `severityHint` first (CRITICAL > HIGH > MEDIUM > LOW > other), then earliest capture; cutting sets `truncatedUrls`, reported as `'urls'`.

- [ ] **Step 1: Write the failing tests** (inline fixtures in the CDX README shape): hosts and URLs from a mixed page; **no secret survives** (rows with `?token=abc`, `#frag`, `user:pass@host`, `:8080`; assert on the whole `JSON.stringify(items)` that none of `token`, `abc`, `frag`, `pass` appears and the port-less path form is stored); out-of-scope host, apex, `user@host`, garbage and upper-case host handled; a host also appearing in many rows has the earliest `firstCaptured`; a rule hit carries its category/title/severity/ruleId and the capture's timestamp; the 500 cap keeps CRITICAL before LOW and sets `truncated: ['urls']`; `collect` with a fake `fetchPage`: pages by resume key and stops without one, stops at `MAX_PAGES` with `truncated: ['captures']` and returns what it has, sleeps between pages, header row removed, `429` → `SourceRateLimited` with seconds, 503 without `Retry-After` → plain Error, bad body → Error, a failed later page fails the whole domain (no partial items). Registry: the descriptor is listed, off by default, `accumulates` true, all kinds in `SURFACE_KINDS`, listed after `rdap`.
- [ ] **Step 2: Run** `pnpm test -- tests/unit/infrastructure/recon`. Expected: FAIL.
- [ ] **Step 3: Implement** `wayback.js` and the registry entry. Default fetch uses `globalThis.fetch` with a timeout, the `User-Agent` from `feedUtils` and `Accept: application/json` (as `certspotter.js` does); the CDX body is parsed from JSON, with the first row discarded as the header.
- [ ] **Step 4: Run** the recon unit tests and the whole unit suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(recon): the Wayback Machine as a source of archived hosts and URLs`.

---

### Task 4: API payload and console

**Files:**
- Modify: `src/interface/http/reconSurfaceRoutes.js` (none expected: confirm the kind check uses `SURFACE_KINDS`), `ui/src/pages/recon/types.ts`, `ui/src/pages/recon/ReconSurface.tsx`, `ui/src/lib/registration.ts` or a new `ui/src/lib/archive.ts`, `ui/src/styles/app.css` only if a class is missing
- Test: `tests/integration/recon/surface.test.js` (extend), `ui/src/lib/archive.test.ts`

**Interfaces:**
- Console `SurfaceKind` gains the two kinds; the run summary type gains `archivedAdded?: number` and `truncated?: Array<{ domain: string; source: string; what: 'captures' | 'urls' }>`.
- Pure helpers in `ui/src/lib/archive.ts`: `archiveLink(item) → string` (`https://web.archive.org/web/<timestamp>/<url>`, only for `archived_url` items whose `details.timestamp` is 14 digits, else the item value's own text without a link: return `null`); `onlyInArchive(hosts, subdomains) → hosts not present among subdomain values`; `groupByCategory(urls) → Array<{ category, items }>` ordered by highest severity first; `truncationOf(summary, domain) → Array<'captures'|'urls'>`.
- Console: a collapsed **In the archive** section per domain, after Registration: *Hosts only in the archive* (value, first captured), *Archived URLs worth checking* grouped by category (value, severity badge, first captured, link text "first archived copy"), the fixed line "Archived items say a host or file was once public. They do not say it is still there.", and a "list was cut" note when `truncationOf` is non-empty. The existing "N new" badge and `changes` count exclude archived kinds; the section has its own count in its summary line. The generic kind sections keep rendering only the four live kinds.

- [ ] **Step 1: Write the failing tests.** API: `/surface?kind=archived_host` is accepted and `?kind=bogus` still 400; `/surface/sources` lists `wayback` off with no key. Console unit (`archive.test.ts`): `archiveLink` builds the link only for a 14-digit timestamp and returns null otherwise; `onlyInArchive` removes hosts that are current subdomains; `groupByCategory` orders CRITICAL before LOW; `truncationOf` reads only the matching domain and tolerates a missing or malformed summary.
- [ ] **Step 2: Run** the integration file and `pnpm --filter atalaia-console run test`. Expected: FAIL.
- [ ] **Step 3: Implement** the helpers, types and section.
- [ ] **Step 4: Run** the integration file, then `pnpm --filter atalaia-console run typecheck`, `build`, `test`. Expected: PASS.
- [ ] **Step 5: Look at the console** with a throwaway harness (`fetch` stubbed, deleted afterwards, any dev server you start stopped): one domain with an archive-only host, two archived URLs of different severity and a truncation note, plus a host that is also a current subdomain; confirm the section is collapsed, the badge ignores it, the disclaimer shows and the link text reads "first archived copy". Say plainly in the ledger that the real page behind the BFF session was not seen.
- [ ] **Step 6: Commit** `feat(console): list what the archive remembers about a domain`.

---

### Task 5: Documentation

**Files:**
- Modify: `docs/recon-monitor.md` (sources table row, an "In the archive" paragraph, the never-removes rule, kinds in the API table), `README.md` (extend the existing recon line), `CLAUDE.md` ("Nothing unverified is claimed" bullet)

- [ ] **Step 1: Write** the docs: what is sent where; that results are historical and never live; the stored-URL rule (path only, no query, fragment or userinfo, and why); the rule derivation from the catalog and that rules are broader than their templates (`intext` dropped); the cap and truncation note; the never-removes rule; no alerts; the not-reviewed terms; the takeover follow-up (after PR 149 and this branch merge, `runReconChecks` can add `archived_host` items to its host list). CLAUDE.md: "an archived host or URL says it was once public, never that it is live; accumulating kinds are never reconciled for removal".
- [ ] **Step 2: Verify** `node docs/site/build.mjs` succeeds.
- [ ] **Step 3: Commit** `docs(recon): document the Wayback source`.

---

### Final: whole-branch verification

- [ ] Full suite with the database, console typecheck/build/test, docs build. Expected: all pass.
- [ ] Re-read the spec's anti-goals against the diff: no liveness claim, no secret stored, no alerts, no behaviour change when off, one query per domain with a delay, truncation visible. Do not run `atalaia.sh up` against the user's running stack without asking.
