# Recon checks — subdomain takeover and mail spoofing (design)

**Date:** 2026-12-20
**Status:** Draft for approval
**Size:** Project (new store, job, API, MCP tool, console tab)

## Intent and why

The Recon Monitor answers "what of ours is indexed and findable" (dorks) and
"what does the public record say we expose" (attack surface). Both are
**inventory**: things that exist. Two of the most common real-world exposures on
an operator's own domains are not inventory, they are **verdicts about the DNS
the operator already publishes**:

- a subdomain whose CNAME still points at a deleted GitHub Pages / Heroku /
  Azure / S3 resource, which anyone can claim and then serve content under the
  operator's name (**subdomain takeover**);
- an apex with no SPF, a permissive SPF (`+all`), or a DMARC record that
  enforces nothing, which lets anyone send mail as the operator
  (**mail spoofing**).

The operator wants to find these on their **own domains** and be told, with the
fix, and have them clear on their own once fixed. The idea and the starting
provider fingerprint list come from
[`kicsiafaszom6-tech/osint-dork-generator`](https://github.com/kicsiafaszom6-tech/osint-dork-generator)
(MIT, reviewed at `978f50d`, `dork.py`: `takeover_check`, `mail_security`).
Nothing is copied: that tool is a Python CLI that prints results; Atalaia needs
stored, deduplicated, alerting, auto-clearing findings in JS.

## Goals

- Detect **dangling CNAMEs** on the owned domains' known subdomains, with proof
  rather than suspicion.
- Detect **weak or missing SPF / DMARC** on each owned domain, and report DKIM
  honestly (see below).
- A check is a **finding with severity, evidence and a fix**, triaged like a dork
  finding (acknowledge, resolve), alerted on the existing channels.
- A finding **clears itself** when a later run finds the problem gone, and
  **reopens** (and alerts again) if it comes back.
- Opt-in, off by default, no new runtime dependency.

## Non-goals

- Active web probing of sensitive paths (the other tool's `--webcheck`).
- Typosquat/lookalike domains, the dork linter, and extra surface sources
  (Wayback, RDAP, Cert Spotter): separate designs, same effort, later.
- AI assessment of check findings in v1 (see Alerts).
- A weekly-report section for checks (follow-up).
- Third-party domains. A `third_party` asset is never checked.

## Anti-goals (a failure even if it technically works)

- **A false "all clear".** A lookup that failed, timed out, or had no input must
  never read as a passing check, and must never auto-resolve an open finding.
- **A false takeover claim.** "Takeover" is asserted only with proof.
- **Alert noise.** Every legitimate `CNAME → github.io` must not alert. A re-run
  of an unchanged state sends nothing.
- **Contacting anything that is not the operator's.** No packet to a host that
  is not in an owned domain's inventory, and none to a private address.

## Constraints

- Clean Architecture, ES modules, `.js` import extensions, pnpm. `src/domain/`
  gains no external imports.
- Registries over switches: checks are one file per family, listed in one
  registry; the job and the console read that registry, never a second list.
- "Nothing unverified is claimed": an uncheckable item is `unverified` with a
  reason, or absent from the verdicts and counted as *not checked* in the run
  summary. An asset with no subdomain inventory says so rather than reading clean.
- Long work is a job: it runs in the worker on its own queue, answers `202`,
  refuses a concurrent run with `409`, reports progress on `GET`.
- Environment beats database beats `config.json`; a write with no effect is `409`.
- Tests with no database skip the integration suites; no test touches real DNS.

## Approaches considered

| | Idea | Verdict |
|---|---|---|
| A | New `recon_surface_items` kinds (`takeover`, `mail_issue`). Cheapest, fits the source registry, a fix shows as "removed". | No severity, no alert, no acknowledge/resolve: a takeover risk would sit silently in a tab. |
| B | Reuse `dork_findings` through synthetic "check" templates. Alerts and triage for free. | Bends a table built for search results (`template_id`, provider, encrypted snippet, URL key). Findings clear only by hand. |
| **C** | **A new `recon_checks` table and a job of its own: verdict, severity, evidence, lifecycle that auto-resolves.** | **Chosen.** Most code, but the semantics are right and nothing is bent. |

## Design

### The check model

A **check** is a pure evaluation over DNS facts. Each family is one file under
`src/infrastructure/recon/checks/` exporting:

```js
export const family = 'takeover';            // 'takeover' | 'mail'
export const checks = [/* ids it can emit */];
export async function evaluate(asset, context) -> Array<CheckResult>
// CheckResult: { checkId, subject, state: 'fail' | 'pass' | 'unknown',
//                verdict: 'confirmed' | 'unverified', severity, evidence, reason }
```

`checkRegistry.js` lists the families (the one list). `checkCatalog.js` maps each
`checkId` to `{ title, defaultSeverity, remediation }`; remediation is read from
the catalog when shown, never copied into rows (same rule as dork templates), and
a test fails the build if an emitted `checkId` has no catalog entry or fix.

`state` drives the lifecycle: `fail` upserts/reopens a finding, `pass` resolves
an open one, `unknown` changes nothing and is counted in the run summary.

**Contract: for every subject it evaluates, `evaluate()` emits one result for
every `checkId` the family owns** (a test enforces it). A check whose
precondition is gone is a `pass`, not silence: a domain that goes from `+all` to
no SPF at all gets `spf_permissive = pass` (that problem is gone) and
`spf_missing = fail`. When the lookup itself failed, all of that subject's
checks are `unknown`. This is what lets a finding clear when a record is
replaced or deleted, and never clear on a failed lookup.

DNS goes through an injectable `resolver` (default `node:dns/promises`) so tests
stub it. Distinguishing outcomes is part of the contract: `ENOTFOUND` (NXDOMAIN)
is a fact; `ESERVFAIL`, `ETIMEOUT`, `ECONNREFUSED` are `unknown`; `ENODATA` is
"name exists, no record of this type".

**Which resolver** (my call): the system resolver by default, which is what
`recon/surface/hosts.js` already uses. A split-horizon or filtering resolver can
return a wrong NXDOMAIN, and a wrong NXDOMAIN is a `confirmed` HIGH alert, so an
operator can pin public resolvers with `reconMonitor.checksResolvers`
(comma-separated IPs, empty = system; environment beats database). Pinning sends
the checked names to that resolver, which the docs say. A takeover NXDOMAIN is
always confirmed by a second query before it is believed.

### Takeover (`takeover.*`)

Input: the owned domain's `subdomain` items from `recon_surface_items`
(non-removed). The check **does not run its own discovery**; with no inventory it
reports *not checked: no subdomain inventory* in the run summary.

Per host: resolve the CNAME chain. No CNAME → `pass`. Otherwise take the final
target and apply, in order:

1. **`takeover.dangling_provider`** — target matches a provider in the
   takeover-prone list **and** resolving the target gives NXDOMAIN (re-queried
   once to rule out a resolver blip). `confirmed`, `HIGH`.
2. **`takeover.dangling_cname`** — target is *not* a known provider but gives
   NXDOMAIN. `unverified`, `MEDIUM`, reason: "target does not exist; a takeover
   needs the name to be claimable, which is not verified".
3. **`takeover.provider_error_page`** — HTTP probe only (below): the target
   resolves, the provider is in the list with a body signature, and the response
   contains it. `confirmed`, `HIGH`.

A CNAME to a provider that resolves and is **not** probed produces **no
finding** (that is every healthy GitHub Pages site). It is counted in the run
summary as "N hosts need the HTTP probe to be verified" so the console can say
the check is incomplete rather than clean.

**HTTP probe** is off by default (`reconMonitor.takeoverHttpProbe`). It is the one
place Atalaia sends a request to the operator's own host, so it is its own flag
with its own note in the docs. Guardrails: only hosts from the owned inventory;
resolve first, refuse loopback / private / link-local / metadata addresses, and
**connect to the address that was validated** (a pinned `lookup` on the HTTP
agent) so a second resolution cannot rebind to an internal address;
single GET, no redirect following, 8 s timeout, 100 KB body cap, `User-Agent`
that says what it is.

The provider list lives in `takeoverProviders.js` as data (suffix, service, proof
kind, signature). It is **seeded from the upstream list but must be vetted**:
the upstream list is short (~28 entries) and some entries are doubtful as
NXDOMAIN proofs. The builder checks each entry against a current public
reference of takeover-able services before shipping it.

### Mail security (`mail.*`)

Input: each owned domain as given (one check set per `DOMAIN` asset). Queries:
`TXT <domain>`, `TXT _dmarc.<domain>`, `MX <domain>`, and DKIM selectors.

| checkId | Fires when | Verdict | Severity |
|---|---|---|---|
| `mail.spf_missing` | no `v=spf1` TXT | confirmed | MEDIUM |
| `mail.spf_multiple` | more than one `v=spf1` record (permerror) | confirmed | MEDIUM |
| `mail.spf_permissive` | ends `+all` | confirmed | HIGH |
| `mail.spf_neutral` | ends `?all` or has no `all`/`redirect` | confirmed | MEDIUM |
| `mail.spf_lookup_limit` | more than 10 DNS-lookup terms (include/a/mx/ptr/exists/redirect), counted recursively with a depth and budget cap | confirmed, or unverified if the count could not be completed | MEDIUM |
| `mail.dmarc_missing` | no `v=DMARC1` at `_dmarc.<domain>` | confirmed | MEDIUM |
| `mail.dmarc_invalid` | multiple records, missing/unknown `p=` | confirmed | MEDIUM |
| `mail.dmarc_monitor_only` | `p=none` | confirmed | LOW |
| `mail.dmarc_subdomain_open` | `p` enforcing but `sp=none` | confirmed | LOW |
| `mail.dkim_not_found` | domain has MX but none of ~17 common selectors resolves | **unverified**, reason "selectors are arbitrary; this proves nothing" | LOW |

`~all` (softfail) is not a finding. **Domains that send no mail** (no MX, or a
null MX `0 .`) are still checked, because spoofing needs no MX, but
`spf_missing`, `spf_neutral`, `dmarc_missing` and `dkim_not_found` drop to LOW
for them so a parked domain does not fill the console with MEDIUM rows;
`v=spf1 -all` and a DMARC `p=reject` are a `pass` on every domain and are the
posture the remediation text recommends for a non-sending one. Severities are my starting point and live in
one table (`checkCatalog.js`). Consequence worth knowing: with the default alert
threshold (`HIGH`), only `+all` and confirmed takeovers alert; everything else is
visible in the console and API, and anything found after the operator lowers
`reconMonitor.notifyMinSeverity` alerts.

If an owned `DOMAIN` asset is a subdomain, a missing `_dmarc.<it>` may be
inherited from the parent organisational domain. Without a public-suffix list
that cannot be decided in general: the check also queries parent labels down to
two labels, and marks the result `unverified` when the remaining suffix looks
multi-part (e.g. `co.uk`). The builder checks whether a public-suffix package is
already a dependency before deciding.

### Data

`db/migrations/027_recon_checks.sql` (additive, one transaction, behind the
migration lock):

- Widen `recon_runs.kind` CHECK to include `'checks'`.
- `recon_checks`: `id` identity, `asset_id` FK cascade, `check_id`, `subject`
  (host or domain), `severity`, `verdict`, `reason`, `evidence jsonb` (public DNS
  records only, so no encryption), `status` (`OPEN → ACKNOWLEDGED → RESOLVED`,
  the existing enum), `resolved_by` (`'auto' | 'operator'`), `first_observed_at`,
  `observed_at`, `acknowledged_at`, `resolved_at`, `notified_at`,
  `notified_channels jsonb`. `UNIQUE (asset_id, check_id, subject)`. Timestamps
  `timestamptz`, real booleans, no 0/1 flags.

Lifecycle on each run, per `(asset, checkId, subject)`:

| Observed | Existing row | Result |
|---|---|---|
| `fail` | none | insert `OPEN`, alert if severity ≥ threshold **and** confirmed |
| `fail` | `OPEN`/`ACKNOWLEDGED` | bump `observed_at`; leave status alone |
| `fail` | `RESOLVED`, `resolved_by='auto'` | reopen `OPEN`, clear `notified_at`, alert again (a regression) |
| `fail` | `RESOLVED`, `resolved_by='operator'` | leave resolved (accepted risk, same as dork findings) |
| `pass` | `OPEN`/`ACKNOWLEDGED` | `RESOLVED`, `resolved_by='auto'` |
| `unknown` | any | untouched; counted in the run summary |

Unverified findings are stored and shown but **never alert**.

Rules the table does not show (my calls):

- **A repeat `fail` refreshes** `verdict`, `severity`, `evidence` and `reason`, so
  the console never shows stale evidence. If a row was never notified and a
  refresh makes it `confirmed` at or above the threshold (e.g.
  `spf_lookup_limit` completing its count, or a host moving from
  `dangling_cname` to `dangling_provider`), it alerts then. A refresh never
  clears `notified_at`.
- **One problem, one row.** The takeover checkIds for a host are mutually
  exclusive per run: the one that applies is `fail`, the others are `pass`, so
  the superseded row auto-resolves instead of leaving two rows for one host.
- **Subjects that drop out of the inventory.** A run evaluates the union of the
  current inventory and every subject that has an `OPEN`/`ACKNOWLEDGED` finding,
  so a finding is cleared by proof (the CNAME is gone, the target resolves)
  rather than by the host falling out of crt.sh, which excludes expired
  certificates and so proves nothing. The 1000-host cap never crowds out an open
  finding for the same reason. Findings of a soft-deleted asset, or one switched
  to `third_party`, are hidden from the lists and left as they are.
- **Alerts are not retroactive.** Lowering `notifyMinSeverity` affects findings
  created or reopened afterwards, like dork findings. `notified_at` is set once
  a send was attempted, even if every channel failed (the existing convention:
  a total failure retried in a loop would only spam the channels that work).

### Job, settings, API, MCP, console

- **Job.** Queue `RECON_CHECKS = 'recon.checks'` in `queue/jobs.js` with
  `exclusive` policy, schedule `reconMonitor.checksCron` (fallback
  `30 4 * * *`, after the 04:00 surface run), `enabledSetting:
  reconMonitor.checksEnabled`. Handler in `workers.js` calls a new
  `application/runReconChecks.js`, which records a `recon_runs` row
  (`kind='checks'`) with a summary per domain: hosts checked, hosts needing the
  probe, per-family `unknown` counts, errors. Status `ok | partial | failed` as
  the surface scan does. Concurrency capped (about 10 in-flight lookups) and
  subdomains capped (the surface store already caps at 1000).
- **Settings.** `reconMonitor.checksEnabled` (default off),
  `reconMonitor.checksCron`, `reconMonitor.takeoverHttpProbe` (default off),
  `reconMonitor.checksResolvers` (default empty = system resolver).
  Alert threshold reuses `reconMonitor.notifyMinSeverity`. Whole feature also
  sits behind `RECON_MONITOR_ENABLED`; routes answer `403 feature_disabled` as
  the rest do.
- **API** (inside the recon router): `GET /checks` (filters: assetId, status,
  severity, checkId; includes `lastRun` and per-domain coverage from its
  summary), `GET /checks/:id`, `POST /checks/:id/acknowledge`,
  `POST /checks/:id/resolve` (sets `resolved_by='operator'`), `GET|POST
  /checks/scan` (progress / `202` / `409` while running or off). Mirrors the
  dork finding and surface scan routes.
- **MCP.** `recon_list_checks`, `recon_run_checks`, registered in
  `mcp/tools.js`, same feature gate as the other recon tools.
- **Console.** A **Checks** tab in Recon beside Surface: findings grouped by
  severity, each row with subject, evidence, "How to fix", acknowledge/resolve,
  and a coverage line ("checked 41 hosts; 6 need the HTTP probe to be verified;
  no subdomain inventory for example.org"). It follows the existing Dork
  Findings tab.
- **Docs.** New "Checks" section in `docs/recon-monitor.md` (what runs, what it
  sends where, the probe flag, the fix for each check, the upstream credit);
  index entry unchanged (same page). README mentions it in one line.

### Alerts

`notifyReconCheck(check)` in `notifiers/reconNotify.js` reuses the channel
fan-out (`deliver`, `alertDelivery`) and a `summarize` shaped like the dork one
(severity, subject, check title, evidence, `Fix:`). In v1 it is sent **directly**
after the insert, guarded by `notified_at` (send-once, replay-safe), with **no
queue hop and no model assessment**: the alert never depended on the model
anyway, the evidence is a handful of DNS records, and the assess-and-notify
`KINDS` table is built around dork findings. Adding assessment later is a
registered `KINDS` entry.

## Rollout, rollback, observability

- Off by default; migration is additive; turning the setting off stops the
  schedule; dropping the table is the whole rollback.
- Every run logs a summary and writes it to `recon_runs`; a failing family never
  blocks the other (`Promise.allSettled`), and a failed lookup is an `unknown`,
  not a clear.

## Testing

- **Unit** (stub resolver, no network): SPF and DMARC parsers (multiple records,
  `+all`, `?all`, no `all`, `redirect=`, lookup counting incl. depth/budget cap,
  malformed tags); takeover decision table (provider + NXDOMAIN, non-provider
  NXDOMAIN, provider resolving unprobed, probe match, SERVFAIL/timeout =
  unknown, NXDOMAIN retried once); private-address refusal on the probe;
  catalog completeness (every emitted `checkId` has a title and a fix).
- **Integration** (Postgres, own schema): the lifecycle table above, in
  particular *unknown never resolves*, *operator-resolved stays resolved*,
  *auto-resolved reopens and re-alerts*, *unverified never alerts*, send-once.
- **HTTP** (`createApp()` with stub cache): list/filter, acknowledge/resolve,
  `409` while running and while off, `403` with the feature off, input
  validation.

## Left to the builder

Final provider list contents (vetted, see above); exact resolver timeouts,
retry and concurrency numbers; the public-suffix heuristic; the console layout
details; whether a CLI command is warranted (only if the surface scan has one);
severity tuning in `checkCatalog.js`.

## Delivery

Two reviewable steps: (1) engine, store, job, alerts, API, MCP, docs; (2) console
tab. Microcommits, one concern each, each buildable.
