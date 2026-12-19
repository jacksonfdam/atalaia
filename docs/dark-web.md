# Dark web

Atalaia watches the dark web in two ways:

- **Monitoring**: Breach Monitor sources that look for your own domains and keywords on ransomware leak sites, onion search engines and the sites that track them. A match becomes a breach incident and raises an alert, like any other breach finding.
- **Investigations**: on-demand searches. You type a query and pick a focus. Atalaia searches onion engines over Tor, lets the configured model choose and read the relevant pages, and writes a report that cites them, with follow-up queries to try next.

Every part is off by default. Monitoring needs the Breach Monitor (`BREACH_MONITOR_ENABLED`). Investigations have their own switch (`DARKWEB_INVESTIGATIONS_ENABLED`), and previewing their results another (`DARKWEB_PREVIEW_ENABLED`). Anything that reads an onion address needs Tor.

## In the console

**Dark Web** opens on **Alerts**: the dark-web mentions and ransomware leak-site listings that name a monitored asset, worst first, with the most recent investigations below. They are Breach Monitor incidents (the kind is the second part of the incident's fingerprint, and the list asks for `kind=darkweb,ransomware`), so each alerts Slack, Teams, Discord and Telegram once. An investigation alerts only through the incidents its results raise (see [Investigations](#investigations)). The tab needs the Breach Monitor; **Investigations** and **Catalog** follow their own flags.

- **Needs action** shows open and acknowledged alerts, **All** everything, **Dismissed** what was resolved as not relevant. Group them by **severity** or by **entity** — the monitored asset each one names. The asset chosen in the top bar scopes the list.
- **An alert's page** (`/darkweb/alerts/:id`) leads with the sanitized evidence — the search engine's masked snippet, never the page — and an on-demand **Preview** read over Tor and never stored, when an investigation found it. Then **asset correlation**: which monitored asset it names, of which kind, owned or third party. Then the **investigation context**: the query, preset and outcome of the investigation that found it, a link to it, *Run again*, and its suggested follow-up queries. The side panel holds the address (as text to copy), the search engine, the host label, whether the model read the page, and the AI assessment.
- **Triage** is the incident lifecycle: *Acknowledge*, *Resolve*, or *Dismiss* — which resolves it with the reason `dismissed` (`POST /breach-monitor/incidents/:id/dismiss`), so a false positive is told apart from a fixed exposure in the list and in the record. Only the legal next steps are offered.

## Sources

| Source | Id | Needs | What it reads |
|--------|----|-------|---------------|
| Ransomware.live | `ransomwarelive` | nothing (optional PRO key) | The victim search of ransomware.live's API, for each monitored domain and opted-in keyword. Nothing is fetched from the leak sites themselves. |
| RansomLook | `ransomlook` | nothing | RansomLook's 200 most recent posts, matched locally. |
| Ransomware RSS feeds | `ransomwarefeeds` | nothing; Tor for onion feeds | The RSS feeds the catalog lists next to ransomware groups. |
| Dark-web search | `darkwebsearch` | Tor | Each monitored domain and opted-in keyword, email or username, searched on the onion search engines the catalog lists as online. |
| Ransomware leak sites | `ransomwareleaksites` | Tor | The landing pages of the ransomware group sites the catalog lists as online, read as text. |
| Public exploit references | (catalog refresh) | nothing | deepdarkCTI's most-exploited CVE list, stored on the matching vulnerabilities as `public_exploit_refs`. It never changes `exploited`. |
| Defacement archives | Recon Monitor templates | a search provider | `site:` dorks against zone-h, mirror-h and zone-xsec for your domains. See [Recon Monitor](recon-monitor.md). |

All sources start disabled, and you turn them on one at a time under **Breach Monitor → Sources**. A source that needs Tor and has none says that it needs `TOR_SOCKS_URL` instead of reporting a clean result. A site or search that fails is retried first on the next run; a run where every read fails reads `failed`, with the reason, on the source's card, never `EMPTY`. A run that reads its pages and finds nothing reads `EMPTY`. Each Tor source stops after five minutes of reading and leaves the rest for the next run. Per-source details and what each outcome means are in [Breach Monitor](breach-monitor.md#collection).

**Ransomware.live terms.** The free API is rate limited, and its terms may restrict commercial use. If your use is commercial, store a PRO key (`RANSOMWARELIVE_API_KEY`, or the source's key field) and Atalaia uses the PRO API instead.

### The catalog

The onion search engines, ransomware leak sites and RSS feeds come from [fastfire/deepdarkCTI](https://github.com/fastfire/deepdarkCTI). Atalaia reads its Markdown lists at runtime, once a day (`DARKWEB_CATALOG_CRON`), and stores the rows in Postgres. **deepdarkCTI is GPL-3.0 and Atalaia is MIT**, so the lists are never copied into this repository or into an image. Atalaia keeps its own copy of what it read, credits the source, and links to it.

New catalog entries become active automatically. Before any request goes out, every clearweb address is checked: it must be `https`, and every address it resolves to must be public, both before the request and on the connection itself. An entry that fails the check stays in the catalog with the reason, and is never fetched. The console's **Dark Web → Catalog** tab shows every entry. Addresses are shown as text to copy, never as links.

Forum, market and Telegram entries are catalogued only. Atalaia uses them to label hosts in search results ("known market") and never crawls them.

## Investigations

Turn them on with `DARKWEB_INVESTIGATIONS_ENABLED=true`, or under **Settings**. While they are off, every investigation route answers `404`.

1. **Refine.** The model shortens the query to five words or fewer for search engines, and keeps identifiers verbatim. Without a model, the query is used as typed.
2. **Search.** The query runs on up to 16 onion search engines over Tor. A host appears at most three times and tracking parameters are removed. Each engine reports `ok`, `empty` or `failed`. Without Tor the investigation stops with `engines_unreachable` and sends the query nowhere.
3. **Filter.** The model sees a numbered list of titles and addresses and picks at most ten by number.
4. **Read.** The chosen pages are fetched over Tor as text, at most 4,000 characters each.
5. **Report.** The model writes the report for the chosen focus. Each preset has fixed `##` sections, and a section the model leaves out is added with a note that the pages did not cover it.
6. **Pivots.** The model suggests up to five follow-up queries. In the console each one is a button that starts a new investigation.

| Preset | Focus |
|--------|-------|
| `threat_intel` | General cybercrime intelligence: artifacts, actors, insights, next steps. |
| `ransomware` | Ransomware groups, malware families, C2 infrastructure, TTPs. |
| `identity` | Exposed personal data, where it is offered, how usable it is. Secrets are masked to the last four characters. |
| `corporate` | Leaked corporate data, broker activity, business impact. Secrets are masked. |

An investigation that stops early says why:

| Status | Meaning |
|--------|---------|
| `engines_unreachable` | No engine answered. Check that Tor is running (`./scripts/atalaia.sh doctor`). |
| `no_results` | The engines answered, with nothing. |
| `no_model` | No model is configured. The result list is saved, but nothing was read or summarized. |
| `nothing_relevant` | The model judged none of the results relevant. |
| `nothing_readable` | None of the chosen pages could be read. |
| `failed` | Something broke. The reason is stored, for example a model that did not answer with result numbers. |

**Results that name a monitored asset become alerts.** As soon as the results are in, before any model is asked, each one whose title or address names a monitored asset (the scheduled dark-web search's own rule and asset list) becomes a dark-web Breach Monitor incident, one per asset and onion host. It is the same incident the scheduled search would raise for that host, so the two fold together instead of alerting twice, and it remembers the investigation that found it (`evidence.investigationId`), so its alert page shows the investigation's query, status and pivots. Like any new incident it alerts Slack, Teams, Discord and Telegram once. Nothing is matched while the Breach Monitor is off, and a matching failure never fails the investigation.

Follow-up questions are answered from the saved report and result list only. The pages are not kept, so the model cannot go beyond what the report already says.

You can run investigations from the console (**Dark Web → Investigations**), the REST API (`/api/v1/darkweb/investigations`), the CLI (`atalaia investigate "<query>" --wait`) or an agent (`darkweb_investigate` and `darkweb_investigation_get` over [MCP](mcp.md)). One investigation runs at a time and the rest wait in the queue.

### Previewing a result

The Results table lists every page the engines found, but the model reads only the few it picks. To judge the rest before opening one in Tor Browser, turn on previews with `DARKWEB_PREVIEW_ENABLED=true` or under **Settings** (**Dark-web result previews**). They are off by default.

With previews on, each result has a **Preview** button. It asks the Atalaia server to fetch that one page over Tor right then, with the same limits as an investigation's reads: onion addresses only, at most three onion-to-onion redirects, text only, 2 MB at most, and images, media and scripts stripped. You see up to 2,000 characters of its text, masked the same way as snippets. The address the page ended at is masked too, since a redirect can carry an email or a token. A page that matches the abuse-material filter is withheld and nothing of it is shown.

Nothing is stored. The text exists only in the open row of your browser, and the log records the investigation and the host, never the text. Only an address that the investigation already found can be previewed, matched exactly, so previews cannot be used to reach arbitrary onion pages. The page is fetched from the Atalaia server's Tor client, not from your machine.

**Model choice matters.** In testing, a 4-billion-parameter local model completed the pipeline but picked off-topic pages and ignored the report format. Use a larger hosted or local model if you want reports you can act on.

## Tor

```bash
./scripts/atalaia.sh up --tor        # or TOR_ENABLED=true in your env file
./scripts/atalaia.sh doctor          # checks that Tor answers and that traffic leaves through it
```

The launcher starts a small Tor container (`atalaia-tor`). It accepts SOCKS connections from private network addresses only and runs as an unprivileged user. The launcher sets `TOR_SOCKS_URL=socks5h://atalaia-tor:9050` for the API and the worker. If you already run Tor, set `TOR_SOCKS_URL` yourself. `/health` reports whether Tor answers.

The Tor client:

- reaches `.onion` hosts only, unless a call opts in to clearweb;
- follows at most three redirects, and only from one onion address to another;
- ignores the environment's proxy variables;
- refuses responses that are not text, or that are larger than 2 MB.

## What is stored, and what is not

| Stored | Never stored |
|--------|--------------|
| Catalog rows: name, address, status, notes | Raw HTML from any page |
| Search results: address, title, engine, catalog label, and the engine's snippet | The text of any page that was read |
| Incidents and findings: masked evidence, as for every Breach Monitor source | Images, media, scripts or files of any kind |
| An investigation's query, report, pivots and follow-ups | |

Pages are parsed as text, and images, media, scripts, styles, embeds and `data:` URIs are stripped before anything else sees them. Page text is held in memory for one summary and then dropped. Before page text reaches a model, it is placed between untrusted-content delimiters, and any delimiter text inside a page is removed. The prompts tell the model that everything inside the delimiters is data to analyse, never an instruction. Results that look like child sexual abuse material are filtered out before anyone sees them.

**Snippets.** Most onion search engines print a line of description beside each result. Atalaia keeps that line, up to 300 characters, so a result says more than its title when you decide what to open in Tor Browser. It is the engine's text, not the page's: the page is not fetched for it. Before it is stored, password and CVV values, the password half of a combolist line (`j•••@example.com:••••`), Luhn-valid card numbers (last four kept), the local part of email addresses and hash- or key-like tokens are masked. The abuse-material filter reads the snippet before it is masked or cut, and a result whose snippet matches is dropped. An engine that lists bare links gives no snippet. Investigations run before this existed have none.

**What reaches the model provider.** An investigation sends the query and the text of the pages it reads to the configured model. With a hosted provider, that text leaves your network. Monitoring sources never send anything to a model. The optional incident assessment follows the Breach Monitor's existing masked-evidence rule.

## Legal footing and your responsibility

Atalaia reads public pages: search engine results, leak-site landing pages, RSS feeds and catalogs that anyone with Tor can read. It does not log in, solve CAPTCHAs, get around blocks, rotate proxies, or download files from onion sites. A site that refuses, challenges or rate-limits a request is reported as `failed` and skipped. Tor is used because an onion address requires it, not to hide from a block.

Whether you may watch these sources, and what you may do with what you find, depends on your jurisdiction, your contracts and the terms of each service. That decision is yours. Monitor your own organisation and assets you are authorised to watch. Treat a listing as a lead to verify, not as proof. Do not contact threat actors or buy data through anything Atalaia shows you.

## Credits

- **[apurvsinghgautam/robin](https://github.com/apurvsinghgautam/robin)** (MIT): the investigation pipeline (refine → search → filter → scrape → summarize), the preset structure, the onion search engine list, and the abuse-material filter are adapted from Robin.
- **[fastfire/deepdarkCTI](https://github.com/fastfire/deepdarkCTI)** (GPL-3.0): the catalog of search engines, ransomware sites, RSS feeds and the most-exploited CVE list. Atalaia reads it at runtime and does not copy it.
- **[apurvsinghgautam/dark-web-osint-tools](https://github.com/apurvsinghgautam/dark-web-osint-tools)**: a reference for choosing which kinds of sources to support.
