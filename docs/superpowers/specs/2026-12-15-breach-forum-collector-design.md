# Breach Forum Collector (Playwright) — Design

**Status:** Draft, awaiting approval
**Date:** 2026-12-15
**Author:** Atalaia maintainer

## Intent and why

Atalaia's Breach Monitor collects leaked-credential exposure from two kinds of
source today: `manual` (an operator pastes a page by hand) and `vendor` (a
licensed intel API — SpyCloud, Recorded Future, Flashpoint, Intel 471 — that
runs the restricted collection under its own compliance). Named credential
forums (BreachForums, XSS.is, Exploit.in) sit behind a login, so the only way to
feed them into Atalaia now is the manual paste path — one page at a time, by
hand.

This feature adds a third source kind, `browser`: an **operator-authorized,
credentialed Playwright collector** that logs into a forum with the operator's
own account, searches the monitored assets, scrapes the result pages, and feeds
them into the existing matcher. It automates the manual paste path for forums the
operator already has legitimate access to.

### Operator responsibility (read first)

This source deliberately crosses the boundary the `manual` source documents
(*"no crawler, no stored forum credential, no autonomous collection"*). It is
gated and scoped so that responsibility sits with the operator, not the software:

- The operator supplies **their own** forum account. Atalaia never creates,
  cracks, guesses, shares, or brute-forces access.
- The operator accepts each forum's Terms of Service and the legal footing of
  accessing and scraping it in their jurisdiction. Atalaia makes no claim that
  any given forum is lawful to scrape.
- Every `browser` source is **default-off**, opt-in per forum, and inert until
  the operator stores credentials.
- Collection is **rate-limited and polite** — one authenticated session, serial
  navigation, bounded pages per run. It is not, and must not become, a
  high-volume crawler or anything resembling a denial-of-service load.

## Goals

- A `browser` breach-source kind that drives Playwright in the worker container.
- Three built-in forum presets — BreachForums, XSS.is, Exploit.in — each a
  registry entry carrying a login/search **recipe** (URLs + selectors) in code.
- One **generic** `playwright` entry whose recipe the operator configures
  entirely (login URL, selectors, search-URL template, result selector), so a
  new forum can be added with no code change.
- Stored **username + password per source**, encrypted at rest (crypto.js),
  never returned over the API (masked hint only) — the auth model the operator
  chose.
- Reuse the existing collect pipeline unchanged: `fetch(assets)` returns the
  same `{text, ref, recordCount}` content items the matcher already consumes.
- Fit every existing breach convention: registry entry + status endpoint, env
  precedence, `409` on env-locked writes, soft enable/disable persisted in
  `breach_source_state`.

## Non-goals

- No CAPTCHA solving, no 2FA automation, no anti-bot evasion/stealth tooling.
  When a forum blocks headless login, the run fails cleanly with a reason and the
  operator falls back to the manual paste path (or the optional session escape
  hatch below). Atalaia does not try to defeat a bot wall.
- No account creation, no credential discovery, no invite acquisition.
- No change to how findings are matched, deduplicated, scored, or alerted — that
  pipeline is shared and stays as-is.
- Not wired into the active scan schedule by default; it runs in the breach
  collect job, opt-in.

## Anti-goals (these would make it a failure even if it "works")

- Becoming a general-purpose forum crawler that follows links beyond the
  configured search/target URLs.
- Storing or transmitting a forum password in any recoverable form outside the
  same AES-256-GCM envelope every other Atalaia secret uses.
- Any collection that runs without an operator having explicitly supplied
  credentials and enabled the source.

## Constraints

- ES modules, `#app/*` → `./src/*`, `.js` extensions in imports.
- `src/domain/` stays import-free; this is all infrastructure + application.
- Playwright + a Chromium build land in the **worker** image only (the API never
  launches a browser). Worker image grows ~400 MB–1 GB.
- Secrets encrypted at rest via `crypto.js`; writes refused with a clear error
  when `TOKEN_ENCRYPTION_KEY`/`API_KEY` is unset (`canEncrypt()` is false).
- One migration, applied on boot in filename order, one transaction.
- Long work is a job: collection runs in the worker under the existing breach
  collect queue, never in an HTTP request.

## Approaches considered

1. **Session-state replay (recommended at brainstorm, not chosen).** Operator
   logs in by hand once, exports Playwright `storageState` cookies; Atalaia
   stores those encrypted and replays the authenticated session. No stored
   password; survives CAPTCHA/2FA because a human clears them once. Rejected by
   the operator in favour of auto-login for simpler configuration. *Kept as an
   optional escape hatch (below), because it is the only thing that works when a
   forum's login is bot-walled.*

2. **Stored username+password auto-login (chosen).** Operator stores forum
   username + password per source; Playwright types them into the login form each
   run. Simplest to configure. Trade-off: breaks on CAPTCHA/2FA/Cloudflare, and
   keeps a decryptable forum password at rest. Both trade-offs are accepted; the
   password sits in the same encrypted envelope as every other Atalaia secret,
   and a blocked login fails cleanly.

3. **Separate collector microservice.** A dedicated browser container, API-
   triggered. Keeps the worker lean but adds a process and more surface to the
   `atalaia.sh` stack. Rejected: one deployable is simpler and the worker already
   owns long collection work.

**Chosen:** approach 2 for auth, running inside the worker container (approach 3
rejected), with approach 1's `storageState` as an optional per-source field so a
bot-walled forum is still reachable without defeating its protection.

## The design

### Source kind and registry

`breachSourceRegistry.js` gains a third `kind`, `'browser'`, alongside `manual`
and `vendor`. A `browser` source exports `fetch(assets)` (like a vendor) and
`unconfiguredReason()` (returns a reason until credentials are present). Four new
registry entries, all `defaultEnabled: false`, `tier: 'standard'`
(operator-sourced, not licensed-vetted):

| name | label | recipe |
|------|-------|--------|
| `breachforums` | BreachForums | built-in preset |
| `xss` | XSS.is | built-in preset |
| `exploit` | Exploit.in | built-in preset |
| `playwright` | Custom forum (Playwright) | operator-supplied recipe |

`collectableSources()` changes from "enabled **vendor** sources with a key" to
"enabled **autonomous** sources (`vendor` or `browser`) that are configured".
Configured for a `browser` source means credentials present (and, for
`playwright`, a recipe present). The manual source stays excluded, as now.

### The recipe

A recipe is the non-secret description of how to drive one forum:

```
{
  loginUrl:          string,   // GET here to reach the login form
  usernameSelector:  string,   // CSS selector for the username field
  passwordSelector:  string,   // CSS selector for the password field
  submitSelector:    string,   // CSS selector for the submit button
  loggedInSelector:  string,   // selector present only when logged in (login gate)
  searchUrlTemplate: string,   // e.g. https://forum/search?q={asset} ; {asset} substituted per asset
  resultSelector:    string,   // container whose text is extracted per result page
}
```

- For `breachforums`, `xss`, `exploit`: the recipe is a **code preset** in
  `src/infrastructure/breach/sources/forumRecipes.js`. The operator stores only
  credentials.
- For `playwright`: the recipe is **operator-supplied**, stored as non-secret
  JSON in a new `config_json` column (below).

Recipes are selectors against third-party HTML that changes without notice; the
presets are best-effort and a broken selector yields zero items with a logged
reason, never a crash (same defensive-mapping discipline as the vendor
connectors).

### Credentials and config storage

Reuse `breach_source_config` with a minimal migration:

- Store `{username, password}` as **encrypted JSON** in the existing
  `api_key_cipher` column (the column already holds an encrypted blob; its
  contents are opaque to everything but the connector). `api_key_hint` becomes
  the masked username.
- Add one column, `config_json jsonb`, for the non-secret recipe of the
  `playwright` entry, plus an optional `storage_state_cipher` for the escape
  hatch below.

`breachSourceConfig.js` gains browser-aware helpers mirroring the existing ones:
`saveBrowserCredentials(name, {username, password})`,
`resolveBrowserCredentials(name)` (connector-only, decrypts),
`saveBrowserRecipe(name, recipe)`, and `describeSource` extended to report
`hasCredentials` + masked username + whether a recipe is present — never the
password, never the cookies. Env precedence and `isEnvLocked`/`409` behaviour
carry over unchanged (`<NAME>_FORUM_USER` / `<NAME>_FORUM_PASSWORD` pin a
source).

### Optional escape hatch — session state

Each `browser` source accepts an optional stored Playwright `storageState`
(cookies) in `storage_state_cipher`, encrypted. When present, the collector
**replays that session and skips the password login** entirely. This is how a
Cloudflare/CAPTCHA-walled forum stays reachable without Atalaia ever trying to
defeat the wall: the operator logs in by hand, exports the session, and Atalaia
reuses it until it expires. Not the primary path, but cheap to include and the
only thing that works against a bot wall.

### The Playwright collector engine

`src/infrastructure/breach/sources/browserCollector.js` — one shared engine the
four entries call with their recipe + credentials:

1. Launch Chromium (headless, bounded timeout, stable User-Agent).
2. If `storageState` is present, load it and verify `loggedInSelector`;
   otherwise navigate `loginUrl`, fill username/password, submit, and verify
   `loggedInSelector` is present (fail with a clear reason if not — likely a bot
   wall or wrong credentials).
3. For each queryable asset (DOMAIN / EMAIL / EMAIL_PATTERN), navigate
   `searchUrlTemplate` with the asset substituted, read `resultSelector`'s text.
4. Convert each result page to `{text, ref: pageUrl, recordCount}` (reusing the
   same HTML-to-text normalisation shape as `manualImport`), close the browser,
   return the items.

Bounded: a `maxPagesPerRun` cap, serial navigation, per-nav timeout. The engine
is the only place that touches Playwright, so the three presets and the generic
entry share it.

### Source modules

`sources/breachforums.js`, `sources/xss.js`, `sources/exploit.js`,
`sources/playwrightForum.js` — each tiny: it exports `unconfiguredReason()`
(credentials, and for the generic one a recipe, present?) and
`fetch(assets)` that resolves its recipe (preset or stored) + credentials and
delegates to `browserCollector`.

### Pipeline reuse

`collectBreachData` is unchanged: it already iterates `collectableSources()`,
calls `source.fetch(assets)`, and runs `evaluateExposure` → `recordExposure`.
Because the browser sources return the same content-item shape and are now
collectable, they flow through with no pipeline change. Matching, dedup,
severity, and alerting are untouched.

### API and console

`breachSourceRoutes` (the existing breach sources routes) gains, for `browser`
sources: a credentials write (`PUT .../sources/:name/credentials`, write-only,
`409` when env-locked), a recipe write for the generic entry, and an optional
session-state upload. The status endpoint reports `kind: 'browser'`,
`hasCredentials`, masked username, recipe-present, session-present — never a
secret. The console breach-sources page renders the new fields; disabled/enabled
toggle reuses the existing `breach_source_state` path.

### Infrastructure

- Add `playwright` as a dependency; install Chromium in the **worker**
  Dockerfile (`playwright install --with-deps chromium`). The API image is
  untouched.
- `atalaia.sh`/compose: worker image rebuild only; no new service.

### Security summary

- Forum password: AES-256-GCM at rest, same envelope as every secret, never
  returned, masked username hint only.
- Session cookies (if used): same envelope.
- Default-off, opt-in, credential-gated; `collectableSources` never returns an
  unconfigured browser source.
- No env/API path ever logs or echoes a credential; logs carry counts + actor
  only, matching the existing breach discipline.

## What's left to the builder

- Exact login/search selectors for the three presets (best-effort; verified
  against the live forums at build time, defensive on mismatch).
- Chromium launch flags and timeout tuning for the worker container.
- Whether `maxPagesPerRun` is a per-source config field or a single env
  (`BREACH_BROWSER_MAX_PAGES`); default suggested 20.
- The console form layout for credentials + recipe + session upload.

## Open decisions for the operator

1. **Preset selectors go stale.** The three presets will break whenever a forum
   changes its markup. Acceptable to ship best-effort presets that degrade to the
   generic recipe when they break? (Assumed yes.)
2. **Tier.** Browser sources default to `tier: 'standard'` (feeds the severity
   classifier like the manual source). Promote any to `premium`? (Assumed no.)
3. **Scheduling.** Run only on the existing breach collect job/cadence, same as
   vendors? (Assumed yes — no separate schedule.)
