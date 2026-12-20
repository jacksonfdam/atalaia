# Extra surface sources: Cert Spotter and RDAP — design

Status: draft for approval. Wayback is a separate design and is out of scope here.

## Intent

The attack-surface collection (Recon Monitor, `RECON_SURFACE_ENABLED`) reads passive public sources about the operator's own domains and records what changed. Today it has one source for subdomains and certificates (crt.sh) and two for ports (Shodan). Two gaps matter to someone defending their own domains:

1. **crt.sh is the single point of failure for the subdomain list.** It is slow and often down, and the port lookups depend on the subdomains it finds. A second Certificate Transparency source (Cert Spotter) should keep new subdomains and certificates arriving when crt.sh is down.
2. **Nothing watches the domain registration itself.** A changed nameserver set is the signature of a registrar or DNS hijack, and a lapsing expiry is an outage waiting to happen. RDAP publishes both, from the registry, without a key.

## Goals

- Add a `certspotter` source reporting `subdomain` and `certificate` items, redundant with crt.sh.
- Add an `rdap` source reporting registration facts as new item kinds: `registrar`, `nameserver`, `status`, `expiry`.
- Make redundant sources actually redundant: an outage of one must not stop new items arriving from the other.
- Alert on exactly two registration events: the nameserver set changing, and the expiry falling within a warning window. Nothing else on the surface alerts.

## Non-goals

- Wayback Machine / historical URLs (own design).
- WHOIS over port 43, DNSSEC state, registrant or contact data, reseller chains.
- Falling back to WHOIS for a TLD with no RDAP server.
- Alerts for any other surface change (subdomains, certificates, ports stay console-only).
- Contacting any of the operator's own hosts. Every source stays passive.

## Anti-goals (a failure even if it technically works)

- Storing or returning registrant, admin or technical contact data. RDAP responses carry it; the source reads past it and keeps none.
- A second CT source making the surface *less* reliable (see the reconcile change below).
- A source outage reading as the surface shrinking, or an unscanned domain reading as clean.
- Alert noise: the first observation of a domain's nameserver set is a baseline, never an alert (an expiry already inside the warning window is a real, current condition and does alert), and one event alerts once.
- Changing behaviour for an operator who enables neither new source.

## Constraints

- Passive and opt-in like the rest of the surface: collection stays behind `reconMonitor.surfaceEnabled` (off by default); owned domains only; a third-party asset is never queried.
- Read-only outward; secrets (a Cert Spotter key) encrypted at rest and never returned, through the existing key machinery.
- Registries over switches: both sources are files under `src/infrastructure/recon/surface/` plus one entry each in `surfaceSourceRegistry.js`; the kind list stays the single `SURFACE_KINDS`.
- `docs/recon-monitor.md`, README and CLAUDE.md move in step with behaviour.

## What the research established (checked 2026-12-20)

Cert Spotter (SSLMate CT Search API v1): `GET https://api.certspotter.com/v1/issuances?domain=D&include_subdomains=true&expand=dns_names`, paged with `after=<last id>` until an empty array. Always present on an issuance: `id`, `pubkey_sha256`, `not_before`, `not_after`, `tbs_sha256`, `cert_sha256`, `revoked`; `dns_names`, `serial_number`, `issuer` only with `expand`. A key is optional and is sent as `Authorization: Bearer`. Unauthenticated queries are limited per hour for evaluation use; the page does not state the number or the error status, and the terms pages were not read, so the source ships off and treats any non-2xx as a failed source.

RDAP: the client finds the registry in IANA's bootstrap file `https://data.iana.org/rdap/dns.json` (TLD → base URL; a TLD can have several; some are plain `http`), then `GET {base}/domain/{name}`. A domain object has `status`, `nameservers[].ldhName`, `entities` (the registrar is the entity with role `registrar`) and `events` (`eventAction` such as `registration`, `last changed`, `expiration`). The RFC leaves redaction to registries. `rdap.org` refused an automated fetch (403) and is not used. Not established: which TLDs have no RDAP server, and the exact `rdap.org`-free behaviour for those — the builder checks the bootstrap file at implementation time.

## Approaches considered

**RDAP data model.**
1. *One `registration` item per domain with the facts in `details`.* Rejected: the store diffs items, not details, so a changed nameserver would be invisible, and the change history would never mention it.
2. *One item per fact* (`nameserver` per host, one `registrar`, one `status` per value, one `expiry` whose value is the date). **Chosen.** A changed nameserver set is one removal plus one addition in the existing change history, with no new diff machinery, and the console already knows how to show items and changes.

**Redundant sources.**
1. *Keep "reconcile a kind only when every source answered".* Rejected: with two CT sources either failing freezes both, which makes the surface fail more often, not less.
2. *Upsert always; mark removed only when every source for the kind answered.* **Chosen.** An outage never loses a new item and never reads as shrinking. An operator running only crt.sh sees no difference.

**RDAP alerting.**
1. *Console only.* Rejected by the operator's choice: an expiring domain nobody opens the tab for is the exact failure this prevents.
2. *Alert on the two actionable events through the existing notifiers.* **Chosen** (the operator accepted the recommendation).

## The design

### Cert Spotter source (`surface/certspotter.js`)

Descriptor: `name: 'certspotter'`, `kinds: ['subdomain', 'certificate']`, `defaultEnabled: false`, key optional. `collect(asset)` pages the issuances endpoint for the owned domain with subdomains, extracts names exactly as `crtsh.js` does (wildcards reduced, in-scope and hostname-valid only, caps kept), and keeps only unexpired, non-revoked certificates. Pure parsing is separate from the request (`parseIssuances`), like `parseCertificates`.

Both CT sources must produce the **same value for the same certificate**, or a certificate seen by both would be two items. `crtsh` keys certificates by lower-case serial. Cert Spotter must be keyed by the same, from `expand=serial_number`, normalised to crt.sh's form. If the two forms cannot be made identical from real responses, Cert Spotter reports subdomains only and says so in its note (my call; the builder decides from fixtures).

Paging stops at a fixed page cap (a constant, not an operator setting), and any non-2xx, network error or malformed page fails the source for that domain. A rate-limit style failure (HTTP 429, or any non-2xx that carries `Retry-After`) also stops the source for the **rest of the run**, so an unauthenticated run cannot hammer the API once per remaining domain; the run is `partial` with that reason. A key is stored and resolved through `resolveProviderKey`, like Shodan, but is optional: the descriptor gains a `keyOptional` flag next to `requiresKey`, `unconfiguredReason` ignores a missing key when it is set, and the sources endpoint and Providers page show it as "key optional: without one, rate limited".

### RDAP source (`surface/rdap.js`)

Descriptor: `name: 'rdap'`, `kinds: ['registrar', 'nameserver', 'status', 'expiry']`, no key, `defaultEnabled: false`. It ships off so that an operator who already has the surface collection on sees no change, and no domain name reaches a registry and no alert fires, until they switch it on (this honours the anti-goal; `registrationAlertsEnabled` only matters once the source is on). The asset's value is looked up **as written**: no public-suffix list and no mapping of a subdomain to its parent, because that could query a domain the operator never listed as owned. An owned asset that is a subdomain simply gets `no RDAP data` (the registry answers 404 for it); the docs tell the operator to add the registered domain to watch its registration.

Steps: load and cache the IANA bootstrap (24 h, in memory, with the fetch bounded), pick the base URL by the domain's TLD (prefer `https`, accept the first working one), `GET /domain/{name}`, then map:
- `registrar` → the name of the entity with role `registrar` (item value is the name).
- `nameserver` → each `ldhName`, lower-cased, one item each.
- `status` → each status string, one item each.
- `expiry` → the `expiration` event date as an ISO date (`YYYY-MM-DD`), one item.
Nothing else is read or stored; contact entities are ignored. A TLD with no RDAP server, or a registry that answers 404 for a domain, is **unavailable**, not failed and not empty: no kind is reconciled for that domain, so it never reads as "all nameservers removed". It is **not an error**: the run stays `ok`, and the run summary lists the domains with no registration data and the reason, so a permanent no-RDAP TLD never makes every scan `partial`. The same rule applies per kind inside a successful answer: if a response lacks the data for a kind (no `nameservers` array or an empty one, no `expiration` event, no `status`), that kind is unavailable for that domain this run and is neither reconciled nor alerted on. A registry that begins redacting nameservers therefore cannot raise a hijack alert. The console shows, per domain, "no registration data" with the reason, so an unwatched domain never reads as clean. The collect contract grows a small way to say this (a returned `unavailable` map of kind → reason, beside the items); the builder picks the exact shape.

### Reconcile change (`runSurfaceScan.js`, `surfaceStore.js`)

`reconcileSurface` gains `removeMissing` per kind. For each domain, the runner upserts everything found, and passes `removeMissing` only for kinds where every source reporting that kind answered. A failed source no longer excludes its kinds from the upsert. For a single-source kind (everything today) behaviour is identical. The run is still `partial` with the reason when any source failed.

When two sources report the same `(kind, value)`, one row exists and it belongs to the **first** reporter in registry order: the runner keeps the first item for a key instead of overwriting it, so `source` and `details` never flip between runs and are never merged. If the first source failed or did not list the item, the next one to report it owns it that run. (Recording both is deliberately not done.)

### Storage

One migration: widen the `recon_surface_items.kind` CHECK to the new kinds, and add `alerted_at timestamptz` to `recon_surface_items` plus `alert_owed boolean NOT NULL DEFAULT false` to `recon_surface_changes`. **The migration number must be the next free one at merge time:** PR 149 (`feat/recon-checks`) already uses 027 for `recon_checks`, so whichever merges second renumbers.

### Alerts

Two events, both for **owned** domains only, both through the existing channels via a new function in `reconNotify.js`:

1. **Nameserver set changed.** After a reconcile, if the domain already had at least one `nameserver` item in any earlier run (so this is not the baseline) and this run added or removed any, one alert lists what was removed and added. The alert is owed from the moment the changes are written: `alert_owed` is set on those change rows inside the reconcile transaction, and the runner then sends from the database (not from memory) and clears the flag only after the send succeeds, so a restart between the two neither loses the alert nor repeats it. This is self-contained and does not depend on PR 149's equivalent machinery; if both land, the two are independent.
2. **Expiry within the warning window.** After a reconcile, an active `expiry` item with `alerted_at IS NULL` whose date is within `reconMonitor.expiryWarnDays` (default 30) of now alerts once and sets `alerted_at`. A renewal changes the value, so it is a new item and can alert again next time. An expiry already in the past alerts the same way once.

Both are gated by `reconMonitor.registrationAlertsEnabled` (default **on**; only effective when the collection is on). The first observation of a domain's nameservers sets nothing owed (the baseline); an expiry already inside the window is owed on first sight. A failed or "no RDAP data" run alerts nothing and clears nothing. Severity wording: nameserver change reads as urgent, expiry as a warning.

New settings (registered in `settings.js`, env-pinnable like the rest): `reconMonitor.registrationAlertsEnabled`, `reconMonitor.expiryWarnDays`. The Cert Spotter key sits under the existing provider-key settings.

### API, MCP, console

- `SURFACE_KINDS` gains the four kinds; `GET /recon-monitor/surface?kind=` and the change history accept them; the sources endpoint lists both new sources with key status for Cert Spotter. No new routes.
- Console, Surface tab: each domain window gains a **Registration** section: registrar, nameservers, status flags, and the expiry date with days left (highlighted inside the warning window). The change history shows nameserver and status changes like any other kind. Providers page lists both sources with their switch and the Cert Spotter key field.
- MCP: no new tool; the existing surface listing returns the new kinds.

### Docs

`docs/recon-monitor.md`: the sources table, a "Registration watch" paragraph (what is read, what is never stored, what alerts and why the first look never does), the settings table, the redundancy rule change. README one line. CLAUDE.md: the "Nothing unverified is claimed" bullet gains "an RDAP lookup that returned nothing is `unavailable`, never an empty registration".

## Testing

- `parseIssuances` and RDAP mapping are pure and table-tested from recorded fixtures (a Cert Spotter page and an empty page; an RDAP response with contacts present, redacted, and absent; a registry with several base URLs; a TLD with none).
- Reconcile: upsert-always and removal-only-when-all-answered, with one source failing; unchanged behaviour with a single source.
- Alerts: baseline silent; added/removed nameserver alerts once; restart between mark and send does not lose or repeat; expiry alerts once at the threshold and again only after a renewal; "no RDAP data" never alerts or clears.
- Registry: both descriptors load, kinds are in `SURFACE_KINDS`, key never returned.
- Integration (with `TEST_DATABASE_URL`): migration applies on a database holding old items.
- Console: typecheck and build; the Registration section rendered through the same harness approach as before, with the limits of that check stated.

## Settled after the builder check

Calls made by the author on the builder-check questions, each open to reversal:
- **Independent of PR 149.** This branch is cut from `main`; the owed-alert mechanism is built here, self-contained. Only the migration number depends on merge order (027 is 149's; take the next free one at merge).
- **RDAP ships off** (see above), which keeps the "no behaviour change unless enabled" anti-goal testable.
- **No parent-domain mapping and no public-suffix list**; the asset is looked up as written.
- **"No RDAP data" is not an error**; it is a per-domain, per-kind `unavailable` with a reason on the run and in the console.
- **Missing or empty nameservers are unavailable, never "removed".**
- **First reporter owns a shared item**; `details` are never merged.
- **Cert Spotter fails fast** and stops for the rest of the run on a rate-limit style failure.
- **Optional keys** are a `keyOptional` descriptor flag, not a separate mechanism.

## Left to the builder

Fixture capture and the exact certificate-serial normalisation; the exact shape of the `unavailable` return; the page cap and request timeouts; the notifier message layout; where the Registration section sits in the existing windows; the `source` field's behaviour when two sources agree beyond "last wins".
