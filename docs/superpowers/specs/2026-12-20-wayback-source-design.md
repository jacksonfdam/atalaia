# Wayback Machine as a surface source — design

Status: draft for approval. Branch `feat/wayback-source`, cut from `feat/surface-sources` (PR 152) because it builds on that branch's collect contract (`unavailable`, first-reporter-wins) and its migration. It cannot merge before PR 152 does.

## Intent

The surface sources Atalaia has today describe what a domain exposes *now*: Certificate Transparency lists hosts that have had a certificate, Shodan lists what it scanned, RDAP describes the registration. None of them remembers. The Internet Archive does: its capture index (the CDX server) lists every URL it has ever archived on a domain and its subdomains, including hosts that never had a certificate and paths nobody links to any more.

The operator wants two things from that memory:

1. **Forgotten hostnames.** A hostname that was once served and is no longer in any current source is the classic subdomain-takeover candidate: the DNS record outlived the service.
2. **Old URLs that exposed something.** An archived `.env`, SQL dump, `.git` directory, backup or admin panel is a record that the file was once public, and a prompt to check it is gone and the secret rotated.

## Goals

- A `wayback` source, **off by default**, no key, that reports two new kinds:
  - `archived_host`: a hostname below an owned domain that the archive captured.
  - `archived_url`: an archived URL (path only) that matches a sensitive-path rule.
- Both are always labelled *archived, liveness unknown*. Nothing here is ever described as currently live.
- Reuse the existing change history and console: a newly archived or newly found item shows as **New** like any other surface item.
- The URL rules come from the dork catalog, not from a second hand-kept list.

## Non-goals

- Verifying that an archived host or URL is live. That needs a request to the owned host, which Atalaia never makes. The operator's next step is theirs.
- Fetching the content of an archived capture (the archive's replay pages). Only the index is read.
- Feeding archived hosts into the takeover checks of PR 149. That is a follow-up once both PRs are merged, and is described below so it is not lost.
- Other archives (Common Crawl, archive.today), alerts of any kind, and subdomain or URL discovery by crawling.

## Anti-goals

- A dead host reading as live, or an archived URL reading as a current exposure. Wording, kind names and the console must say "archived".
- A secret stored by accident: archived URLs often carry tokens, session ids and API keys in the query string. **Query strings and fragments are never stored.**
- Alert noise: this source never alerts. It adds a list, nothing more.
- A change for an operator who does not enable it. Off by default, no schema behaviour change for existing kinds.
- Hammering a free public service. One paged query per domain per run, with delays and back-off.
- A truncated list read as a complete one. Truncation is recorded and shown.

## What the research established, and what it did not

From the CDX server README and the Archive's bot guide (read, not verified against a live response: the fetch from the research environment was refused):

- `matchType=domain` returns captures of the host and all its subdomains. `fl` picks fields; the defaults are `urlkey, timestamp, original, mimetype, statuscode, digest, length`. `collapse=urlkey` removes adjacent duplicate URLs. `filter=[!]field:regex` (Java regex) is repeatable. `limit` has a server maximum, documented as 150000 by default. `showResumeKey=true` gives a key to continue. `output=json` returns an array of arrays whose first row is a header, every value a string.
- The Archive's bot guide asks for a descriptive `User-Agent`, honouring `429` and `Retry-After`, delays for bulk work and exponential back-off. It gives no numeric limit. It does not mention the CDX endpoint by name, so whether it applies there is not confirmed; we behave as if it does.
- **Not stated anywhere read:** CDX rate limits, 429 or 503 behaviour for the CDX server, whether robots.txt exclusions remove captures, whether a query returns captures made *of other sites that link to* the domain (read as written: it returns captures of URLs matching the query), and any acceptable-use terms for API clients. The builder must capture real responses before writing fixtures, and the terms question goes in the source note as "not reviewed", as it did for Cert Spotter.

## Approaches considered

- **A. Two new kinds, `archived_host` and `archived_url` (chosen).** Reuses the diff history, change rows and console. Needs a runner rule for a kind that never removes.
- **B. Reuse `subdomain` with a last-captured marker.** Smallest change, but a dead host sits beside live ones and the counts and "added/removed" history mislead. Rejected.
- **C. A separate Archive table outside the surface items.** Keeps the surface clean, but needs its own storage, routes and tab, and makes the takeover link a special case. Rejected.

## Design

### The source

`src/infrastructure/recon/surface/wayback.js`, registered in `surfaceSourceRegistry.js`: `{ name: 'wayback', label: 'Wayback Machine (Internet Archive)', kinds: ['archived_host', 'archived_url'], requiresKey: false, defaultEnabled: false, accumulates: true, note }`. The note says what is sent (the domain name, to web.archive.org), that nothing is sent to the owned hosts, that its results are historical and say nothing about what is live, and that the Archive's terms for API clients were not reviewed.

Pure `parseCaptures(domain, rows, { rules })` plus `collect(asset, deps)`, in the shape of `crtsh.js` and `certspotter.js` (injectable fetch, injectable clock).

### The query

One CDX query per owned domain: `url=<domain>&matchType=domain&output=json&fl=original,timestamp,statuscode&collapse=urlkey&filter=statuscode:[23]..&limit=<page>&showResumeKey=true`, continued with `resumeKey` until no key is returned or the cap is reached. A 2xx or 3xx capture means the archive saw something served at that URL; captures of errors are noise. A `User-Agent` that names Atalaia and the project, a fixed delay between pages, and `SourceRateLimited` (from PR 152) on a `429` or any non-2xx carrying `Retry-After`, so the runner stops asking for the rest of the run. Any other non-2xx, a body that is not the documented array shape, or a network error fails the source for that domain.

Cap: at most `MAX_PAGES` pages of `PAGE_ROWS` rows per domain (the builder sets both, with `PAGE_ROWS` well under the documented server maximum). **Hitting the cap is not a failure here**: this source only adds, so a truncated list is safe. It is recorded as truncated and surfaced (below).

### The items

`archived_host`: one per distinct in-scope hostname (lower-cased, hostname-validated by the same rule as `ctCommon.js`, the apex excluded, port stripped). `details`: `{ firstCaptured }`, the earliest capture date (`YYYY-MM-DD`) among the host's rows in this run. There is no "last captured" and no capture count: `collapse=urlkey` keeps each URL's earliest capture, so only the first is known without a second query, and a count of rows would count distinct URLs.

`archived_url`: one per distinct archived URL that matches a rule. `value` is `scheme://host/path` with the host lower-cased, default ports removed, **and the query string and fragment dropped**. `details`: `{ category, title, severityHint, ruleId, firstCaptured, timestamp }`, where `timestamp` is that earliest capture's 14-digit stamp, kept so the console can link to the first archived copy (the copy most likely to show what was public when it first was). At most `MAX_URLS` (500) per domain, highest `severityHint` first, then most recently captured.

### The URL rules, from the dork catalog

The catalog's templates are Google queries, mostly with `intext:`, so they cannot be run against a URL as written. A rule is derived from each template's *URL-visible* operators only: `filetype:`/`ext:` becomes an extension test, `inurl:` becomes a path-substring test, all of a template's tests must hold. A template with no such operator (a pure `intitle:` or `intext:` query) yields no rule. `intext:` is dropped, so a rule is deliberately broader than its template: it flags "an archived `.sql` file", not "a `.sql` file containing `INSERT INTO`". The rule carries its template's `externalId`, category, title and `severityHint`. The derivation is a small pure function with its own tests, reading the catalog through the existing loader, so the catalog stays the only list. A rule matches against the URL's path (case-insensitive) after the query is removed.

### Runner: a kind that never removes

A descriptor flag `accumulates: true` marks a source whose kinds have no "gone". The runner always upserts what it finds and **never includes those kinds in `kinds`** (the list reconciled for removal), whether the source answered or not. Existing items keep their last-seen run, and a rerun that no longer returns an item (the Archive does not forget, but a filter or cap can change what a run returns) leaves it as it was. First-reporter-wins and the `unavailable` contract are unchanged. A failed or rate-limited source adds nothing and changes nothing, as for every other source.

### Storage

One migration widening the `recon_surface_items.kind` CHECK to include `archived_host` and `archived_url` (`recon_surface_changes.kind` has no CHECK). The number is the next free one at merge time (028 on top of PR 152's 027, renumbered if either lands in a different order). No other columns.

### API, MCP, console

`SURFACE_KINDS` gains the two kinds. The sources endpoint lists `wayback` with its note. The run summary gains `truncated: string[]` (domains whose list hit the cap). No new routes, no new MCP tool.

The Surface tab gets an **In the archive** section per domain, collapsed by default and never counted in the "N new" header badge of live changes (it has its own count):

- **Hosts only in the archive**: archived hosts that are *not* a current `subdomain` item, each with its first captured date. These are the takeover candidates. A host that is also a current subdomain is not repeated.
- **Archived URLs worth checking**: grouped by category, each with severity hint, first captured date and a link to the archived copy (`https://web.archive.org/web/<timestamp>/<url>`, opened by the operator's own browser, never fetched by Atalaia).
- A fixed line: "Archived items say a host or file was once public. They do not say it is still there." A truncated domain says so.

### Follow-up, not in this change

Once PR 149 (takeover checks) and this branch are both merged, `runReconChecks` can add `archived_host` items to the hosts its takeover check evaluates, so the check proves or clears each forgotten name by DNS. It is one line there and a test; it is left out because the two branches do not share a base yet and the check family belongs to PR 149.

## Constraints

- Passive and read-only outward: the only requests go to `web.archive.org`, carrying the domain name. Nothing is ever sent to an owned host, and archived copies are never fetched.
- Owned domains only; opt-in surface collection must be on, and the source itself is off by default.
- Nothing unverified is claimed: kind names, labels and the console say "archived"; there is no liveness field.
- Registries over switches: the source is one file plus one registry entry; the URL rules are derived from the existing catalog.
- Docs: `docs/recon-monitor.md` (sources table, an "In the archive" paragraph, the never-removes rule, the not-reviewed terms), README line, CLAUDE.md "Nothing unverified is claimed" bullet gains the archived-is-not-live clause.

## Testing

Table tests from fixtures captured from real CDX responses (the builder captures them from an environment that can reach the Archive): a normal page, an empty result, a page with a resume key, a row with a port and a query string, a host outside the domain. Rule derivation tests over the real seed catalog (every derived rule has an extension or path test, an `intext`-only template yields none, a known template like the `.env` one yields the expected rule). `parseCaptures` tests: query and fragment never survive (assert on the whole item JSON), apex and out-of-scope hosts dropped, caps and ordering. Runner tests: an `accumulates` kind is upserted and never reconciled for removal, with the source answering and failing; first reporter wins is unaffected. `collect` tests with a fake fetch: paging by resume key, cap is truncation not failure, 429 → `SourceRateLimited`, bad shape fails. Integration: migration on a database holding old items; API accepts the kinds. Console typecheck, build and vitest, and a harness render with the stated limits.

## Settled after the builder check

- **Which capture.** `collapse=urlkey` returns each URL's earliest capture, so the source records `firstCaptured` and the link goes to the first archived copy; "last captured" and capture counts are dropped (YAGNI, and they would be wrong).
- **Rule derivation grammar.** In a template, space-separated terms are AND; a parenthesised `OR` group is any-of; `ext:`/`filetype:` test the extension of the last path segment, where a dotfile such as `/.env` has extension `env`; `inurl:` is a case-insensitive path substring; `-` negations, `intitle:` and `intext:` are dropped. A template yields a rule only if it has at least one `ext`/`filetype` test or an `inurl` token of five or more characters. Generic rules (a bare `inurl:admin`) are accepted: the cap keeps the highest `severityHint` first, so they cannot crowd out a `.env`.
- **Truncation.** Recorded in the run summary only, as `truncated: [{ domain, source, what }]`, where `what` is `captures` (page cap) or `urls` (the 500 cut). The console shows it when the latest run carries it, as for `unavailable`; a later run without the source clears the note, which is accepted.
- **`details` across runs.** Overwritten each run (the store is unchanged). `firstCaptured` is per URL its own earliest capture, so it does not move; a host's date is the minimum over the URLs seen this run and may rise slightly under a capped run. Accepted, and described as "as of the latest run".
- **Live-change feeds.** Archived kinds stay in `/surface` and `/surface/changes` (labelled), but the live-change counts exclude them: the runner counts them in `summary.archivedAdded`, not `summary.added`, and the console's header badge ignores them. The first enabled run will insert many `archived_*` rows; they are New like any item and counted apart.
- **Host parsing.** `new URL(original)`; an item with userinfo (`user@host`) is dropped whole, as is anything that fails to parse or fails `HOSTNAME`; the port is dropped by construction; the path is re-built from the parsed URL, never from the raw string.
- **503.** A plain source failure for that domain. Only `429`, or any non-2xx carrying `Retry-After`, stops the source for the run.

## Settled calls (the author's, to check)

- Off by default, no key, no alerts.
- Status filter `[23]..` for both kinds, so a host is "seen served", not "seen as an error".
- Query strings and fragments are dropped before anything is stored, because archived URLs routinely carry secrets.
- URL rules derived from `filetype`/`ext`/`inurl` terms of the catalog, broader than the templates, with `intext` dropped on purpose.
- A truncated list is recorded, not an error, because this source only adds.
- Takeover integration deferred to after PR 149 and this branch merge.
- Hosts that are also a current subdomain are not repeated in the archive section.

## Left to the builder

Fixture capture and the exact `fl`/`filter` spelling against a real response; `PAGE_ROWS`, `MAX_PAGES`, the delay and the `User-Agent` string; the severity ordering for `MAX_URLS`; the exact console layout of the archive section; the migration number at merge time.
