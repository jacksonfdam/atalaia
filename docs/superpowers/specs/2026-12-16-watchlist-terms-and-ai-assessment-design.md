# Watchlist terms in recon, and AI assessment of breach and recon hits — design

**Date:** 2026-12-16
**Status:** Draft, awaiting approval

## Intent

The Breach Monitor and the Recon Monitor exist so the operator can keep a watchlist — domains, keywords, emails, usernames — and be told when any of it turns up somewhere it should not: in a breach source, or in what a search engine indexes. Every hit appears in the console list and sends a notification. On top of that, one of the connected models should summarise each hit and assess its risk, so the operator can triage without opening the raw evidence.

Most of that loop already exists. Two gaps remain:

1. **Recon only watches domains.** `runReconScan.js` keeps `AssetKind.DOMAIN` assets and drops the rest, so a keyword or an email on the watchlist is never searched for.
2. **No model looks at breach or recon hits.** Only CVEs get a model explanation (`monitorVulns.js`). Breach incidents and dork findings carry the rule-based severity and nothing else.

## Goals

- Keyword, email and username assets the operator marks for recon are searched by the active recon scan, both on known leak/paste sites and inside the operator's own domains.
- Every new breach incident and every new dork finding gets a model-written assessment: a short summary, a risk rating with one line of reasoning, and suggested next steps.
- The assessment shows in the console and rides in the notification when it is ready in time.

## Non-goals

- The model does **not** decide severity or who gets notified. The existing rules (`classifyBreachSeverity`, `classifyDorkSeverity`, `notifyMinSeverity`, created/escalated) stay the only gate. The assessment is context.
- No open-web search for terms (dorks with no `site:` at all). Too noisy, too costly.
- No new breach sources. Breach collection already matches every asset kind.
- No assessment for re-sightings of an already known incident or finding.

## Anti-goals (a failure even if it works)

- **A secret reaching the model.** The model sees the masked `evidence_hint` only, never `evidence_cipher` decrypted. A hosted model is a third party.
- **A model problem delaying or dropping an alert.** Model down, slow, unconfigured or returning junk → the alert goes out without the assessment, exactly as it does today.
- **The model's risk read as the official severity.** The console and the alert label it as the model's assessment, beside — not instead of — the rule severity.
- **Scans slowed by the model.** `breach.collect` and `recon.scan` never wait on a model call.

## Constraints

- Clean Architecture boundaries; registries over switches; every new queue in `queue/jobs.js`.
- Secrets never leave encrypted storage except on deliberate operator reveal (existing rule).
- Search budget: `reconMonitor.maxQueriesPerRun` still bounds every query the scan sends.
- **Documented promise changes.** `docs/recon-monitor.md` says active mode "never queries a domain you have not added as an asset" and skips any dork that pins a foreign `site:`. Leak-site templates (below) pin foreign sites on purpose. They search the search engine's index of those sites for the operator's own terms; they never fetch or probe the foreign site. The promise must be reworded to say exactly that: domain dorks stay scoped to owned domains; term dorks may pin only sites on the curated leak-site list, and only ever carry the operator's own terms.

## Approaches considered

1. **Placeholder templates + an assessment job that also sends the alert (chosen).** Dork templates gain `{domain}` / `{term}` placeholders, so term queries live in the same catalog, same toggles, same rotation cursor. Recording a new hit enqueues one job that writes the assessment and then sends the notification, falling back to an alert without it. Scans stay fast; a slow model never stretches the exclusive scan jobs; regenerate has a natural home. Cost: alerts arrive seconds later, and the notify call moves out of the record step.
2. **Same templates, model call inline before notify.** The pattern `monitorVulns.js` uses for CVEs. Least code, but model calls run serially inside `breach.collect` / `recon.scan`, so a slow model or a burst of hits holds the scan.
3. **Term queries built in code, outside the catalog.** Faster to write, but a second, hidden list of queries the operator cannot browse, toggle or rotate — breaks "registries over switches".

The operator picked 1.

## Decided design

### A. Term dorks

**Which assets are terms:** `KEYWORD`, `EMAIL`, `USERNAME`. `EMAIL_PATTERN`, `HASH` and `IP_ADDRESS` stay breach-only (they do not make useful search queries).

**Opt-in per asset (operator decision).** A term asset is searched in recon only when the operator marks it. `monitored_assets` gets `recon_enabled boolean NOT NULL DEFAULT false`. Only what the operator chose is ever sent to a search provider, which also keeps the budget manageable after a bulk import of hundreds of emails. The console's asset list and bulk import get a "search in recon" toggle; domain assets ignore the column (they are always recon targets, as today). *Builder-settled default:* new `KEYWORD` assets default to on in the console form; `EMAIL` and `USERNAME` default to off (they name people). The column default stays `false` so existing rows change nothing.

**Templates gain a target.** `dork_templates` gets a `target` column: `domain` (default; every existing row) or `term`. Template text may use placeholders:

- `domain` templates: today's behaviour, `site:{domain} <dork>` applied by `scopeDork`. Unchanged.
- `term` templates come in two shapes, both decided by the operator:
  - **Leak sites (A):** e.g. `site:pastebin.com "{term}"`, `site:github.com "{term}"`, `site:trello.com "{term}"`, `site:docs.google.com "{term}"`. Run once per term asset.
  - **Own domains (B):** `site:{domain} "{term}"`. Run once per (domain asset × term asset) pair.

A new curated seed set (`source: 'leak-sites'` or similar) ships beside `seed.json` and is imported through the existing catalog import path, so it is browsable and toggleable like any other template.

**Scope guard.** A `term` template may pin a `site:` only from a fixed allow-list of leak/paste hosts that ships with the code (one list, beside the seed). Anything else is skipped with a reason, the same way a foreign `site:` is skipped today. Term values are quoted and escaped when substituted.

**Scan.** `runReconScan` builds the work list from templates × applicable assets: `domain` templates × domain assets; leak-site `term` templates × recon-enabled term assets; own-domain `term` templates × (domain × recon-enabled term) pairs.

**Rotation per work unit (builder-settled, forced by the opt-in volumes).** The per-template `last_scanned_at` cursor cannot hold once one own-domain template can cost more than the whole per-run budget. The cursor moves to the work unit: a new table `dork_scan_cursor (template_id, asset_id, domain_asset_id NULL, last_scanned_at)`, primary key on the three ids. A run orders all applicable units least-recently-scanned first (never-scanned first), takes units until `maxQueriesPerRun` is spent (each unit costs `providers` queries), runs them and stamps them. Large lists are then covered across runs instead of stranding. `dork_templates.last_scanned_at` is kept for display (latest of its units) or dropped — builder's call.

**Evaluation.** `evaluateDorkResults` branches on template target:

- `domain`: unchanged (off-domain rows dropped).
- leak-site `term`: a row must be on the template's pinned host (else dropped); verdict `match` only when a high-fidelity provider returned it **and** the title or snippet contains the term (case-insensitive); otherwise `unverified` with a reason ("term not visible in result snippet" or the provider-fidelity reason).
- own-domain `term`: the existing on-domain filter, then the same term-visible rule.

Findings key on the term asset for leak-site hits (`asset_id` = term asset). For own-domain term hits, `asset_id` is the term asset and the domain is recoverable from the URL. The existing `UNIQUE (asset_id, template_id, url)` holds.

**Severity.** `classifyDorkSeverity` is by template category; term templates carry a category (e.g. `LEAKED_DATA`) whose rule severity is set in that classifier. Email and keyword hits on paste sites default to HIGH; this is a builder call, tunable in the classifier.

### B. AI assessment

**Storage.** `breach_incidents` and `dork_findings` each get `assessment jsonb` (nullable):

```json
{
  "summary": "…",
  "risk": "CRITICAL|HIGH|MEDIUM|LOW|UNKNOWN",
  "reasoning": "one line",
  "nextSteps": ["…", "…"],
  "model": "provider/model-id",
  "generatedAt": "timestamptz",
  "error": "present only when generation failed"
}
```

**Input to the model (both kinds):** asset kind and value, source or provider, match kind / template category and title, URL (recon), record count (breach), rule severity, verdict and reason, the masked `evidence_hint`. Never decrypted evidence.

**Prompts.** Two new files: `llm/prompts/assessBreachIncident.txt`, `llm/prompts/assessReconFinding.txt`. They ask for JSON matching the shape above. A reply that does not parse, or names a risk outside the enum, is stored as `{ error, model, generatedAt }` and the alert goes out without it.

**Switch (operator decision).** Assessment has its own switch, separate from CVE explanations, and uses the same configured model. Setting `aiAssessment.enabled` (default on; it does nothing until a model is configured), env pin `AI_ASSESSMENT_ENABLED` which turns the console field read-only and makes a conflicting write answer `409`, per the env > DB > config.json rule. Off → the job skips generation and sends the alert, exactly as with no model.

**Queue (builder-settled).** One new queue in `queue/jobs.js`, `intel.assessAndNotify`, policy `singleton` — one model call at a time, the same reason `vuln.explain` is a singleton (a local Ollama cannot take parallel calls; a hosted model rate-limits). `retryLimit: 0` at the pg-boss level. Payload `{ kind: 'breach'|'recon', id, notify: boolean, force?: boolean }`. Handler:

1. Load the row. If `notify` and the row's `notified_at` is already set, stop (a replayed job never sends twice).
2. **Bounded wait.** If the job is older than `aiAssessment.maxAlertDelaySeconds` (default 60) since the hit was recorded, skip the model: send the alert now, then generate the assessment afterwards for the console. A burst therefore drains fast instead of queueing alerts behind model calls.
3. Otherwise, if there is no assessment (or `force`), generate one under `aiAssessment.timeoutSeconds` (default 20), retrying a transient model error inside the handler while time remains. Store the result or `{ error }`.
4. If `notify`, send via `notifyBreachIncident` / `notifyReconFinding` with the summary and the model's risk (labelled as the model's) when present, then set `notified_at`. A notifier failure keeps today's behaviour (logged, isolated per channel).

`breach_incidents` and `dork_findings` each get `notified_at timestamptz NULL`. An escalated breach incident clears it before enqueueing, so the escalation alerts once.

Worst-case alert delay under a burst is roughly `maxAlertDelaySeconds + timeoutSeconds`; the docs state this.

**Record step changes.**

- `recordExposure.js`: on a created incident, enqueue `{ kind: 'breach', id, notify: true }` instead of calling the notifier. On an escalated incident, enqueue with `notify: true`; the handler keeps an existing assessment rather than regenerating.
- `recordDorkFindings.js`: on every inserted finding, enqueue `{ kind: 'recon', id, notify: <at or above notifyMinSeverity> }`. Below-threshold findings are still assessed (so the console has it) but not announced.
- Re-sightings enqueue nothing.

**No model configured.** The job skips generation and sends the alert. A model configured but disabled, or `aiAssessment.enabled` off, behaves the same.

**Passive checklist (builder-settled).** `generateReconChecklist` excludes `term` templates for now; they are active-mode only. Showing them per term asset would change the `/checklist` route and is left for later.

**Regenerate.** `POST /breach-monitor/incidents/:id/assessment` and `POST /recon-monitor/findings/:id/assessment` enqueue `{ notify: false }` with a force flag that overwrites the stored assessment; answer `202`. Also exposed as MCP tools if the existing MCP tool list covers breach/recon reads (builder checks `mcp/tools.js`).

**Console.** Incident detail and finding detail show the assessment block — summary, model risk badge visibly distinct from the rule-severity badge, reasoning, next steps, model name and time, regenerate button. List views get a small model-risk badge column. While pending: "Assessment pending". On error: "Assessment unavailable" with the reason.

**Notifications.** Breach and recon messages gain two optional lines: `AI risk (model): HIGH — <reasoning>` and `Summary: …`. Absent when there is no assessment.

### Docs

Update `docs/recon-monitor.md` (term dorks, the reworded scope promise, the leak-site allow-list), `docs/breach-monitor.md` (assessment), `docs/notifications.md`, `docs/queues.md` (new queue), `docs/api.md` (regenerate routes), `docs/configuration.md` (`aiAssessment.*` settings, `AI_ASSESSMENT_ENABLED`).

## Left to the builder

- Exact leak-site seed list and its categories/severity defaults.
- In-handler retry count; final values for the timeout and max alert delay defaults.
- Whether the term-visible check also accepts the term URL-encoded in the URL.
- Migration number and column defaults.
- Test layout, following `tests/unit` and `tests/integration` conventions (assessment job with a stub LLM adapter: success, timeout, unparseable, unconfigured; evaluation branches; scope guard; budget count).
