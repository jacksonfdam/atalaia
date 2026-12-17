# Investigation result previews — design

## Why

An investigation lists up to 50 onion results, but each one shows only a title, an address and an engine. The operator has to decide which addresses to copy into Tor Browser without seeing anything about the pages. Previews exist to make that decision: which results are worth opening by hand.

## Goals

- Give each result a short line of context in the Results table.
- Let the operator read one result's text on demand, without opening Tor Browser.

## Non-goals

- Archiving the pages or keeping their text.
- Changing which pages the model reads, or the report itself.
- Links that open in the operator's browser. Addresses stay copy-only.

## Anti-goals

These would make the feature a failure even if it worked:

- Atalaia becomes a general Tor proxy: any URL in, page out.
- Leaked credentials or other people's personal data end up stored in plain form, or shown unmasked.
- Child-abuse material gets through because a preview path skipped the existing filter.

## Approaches

These were offered in the conversation, and the operator picked 1 and 2.

1. **Engine snippets.** Keep the line of description the search engine prints under each link. All results get one. Nothing new is fetched. **Picked.**
2. **Preview on click.** Fetch one result over Tor when asked, show its text, store nothing. **Picked**, behind its own switch that is off by default.
3. **Store an excerpt of each page read.** Rejected: it only covers the pages the model read (often 1 of 50), and it reverses the "page text is never stored" rule.

## Design

### Part 1: Engine snippets (one PR)

**Extracting the snippet.**
- `extractResults` in `src/infrastructure/darkweb/searchOnion.js` returns `{ url, title, snippet }`.
- For each result anchor, walk up the tree to the nearest ancestor that still contains only this one result target. Take that ancestor's text, remove the anchor's own text and the bare address, collapse whitespace, and cut it to 300 characters. If there is no such ancestor, or the text is empty, the snippet is `''`.
- This is generic, so there is no per-engine parser. Engines that print no description get `''`.

**Masking.** A new `maskSnippet(text)` in `src/infrastructure/darkweb/snippet.js` hides:
- an email's local part: `j•••@example.com`;
- hash- or key-like tokens (hex of 32 or more characters, base64-ish of 24 or more): first two characters, then `••••`;
- anything after `pass`, `password` or `pwd` followed by `:` or `=`.

**Abuse filter.** `isAbuseMaterial` also checks the snippet. A match drops the whole result, as a title match does today.

**Storage.** Snippets are stored in the existing jsonb `results` column, so no migration is needed. Investigations run before this change have no snippet and show none.

**Console.** The Results table shows the snippet under the title in muted text. It renders as plain text, never as HTML.

**Docs.** In `docs/dark-web.md`, "What is stored" changes: Atalaia now keeps the masked excerpt of up to 300 characters that the search engine showed for each result. It is the engine's text, not the page's.

### Part 2: Preview on click (one PR)

**Setting.** A new setting `darkweb.previewEnabled`:
- Its environment variable is `DARKWEB_PREVIEW_ENABLED`.
- It is off by default and is registered in `settings.js` beside `darkweb.investigationsEnabled`.
- Its help text says that each preview fetches the page over Tor from the Atalaia server, and that the text is shown once and not saved.

**Endpoint.** `POST /darkweb/investigations/:id/preview`, with body `{ url }`.
- It returns `404` unless both `darkweb.investigationsEnabled` and `darkweb.previewEnabled` are on.
- It returns `404` unless `url` is exactly one of that investigation's stored `results[].url`. This is what stops Atalaia acting as an open proxy.
- It returns `409` when Tor is not configured.
- Otherwise it fetches the page with the existing `torFetchText`. That function only reaches onion addresses, refuses redirects off the onion space, caps the size, accepts only text content types, and strips media and scripts before reading.
- It answers `{ title, text, finalUrl }`, with `text` cut to 2,000 characters and passed through `maskSnippet`.
- If the abuse filter matches the title or text, the endpoint answers `422 { withheld: true }` and shows nothing.
- A page that fails to load answers `502` with the error message (timeout, not text, too large).
- Nothing is written to the database. The log records the investigation id and the host only, never the text.

**Console.**
- When the setting is on, each result row gets a **Preview** button.
- Clicking it expands the row with the masked text, marked "Read over Tor just now · not saved", and the address to copy. A second click collapses the row.
- While the page loads, the row shows a spinner. A preview usually takes 5–30 seconds over Tor.

**Docs.** `docs/dark-web.md` gets a "Previewing a result" section covering the switch, what is fetched and from where, and what is not stored.

## Decisions left to the builder (my calls, open to correction)

- **The preview is a synchronous request, not a queued job.** It is one page with the existing Tor timeout, and the operator is waiting on it. If it outgrows an HTTP timeout, it moves to the queue.
- **Snippets are not sent to the model when it picks which pages to read.** That would probably improve the "50 found, 1 read" choice, but it changes the prompt. It is a separate follow-up.
- **There is no per-user rate limit on previews.** The page fetch is the bottleneck, and the switch is off by default.

## Testing

**Unit tests.**
- `extractResults` on fixture markup in two or three engine layouts (a result in a `div` with a description `p`, a bare list of links, a table). Each fixture checks the snippet, the empty case, and the 300-character cut.
- `maskSnippet` on emails, hashes and `password=` patterns.
- The abuse filter on snippet text.

**Route tests.**
- `404` when either switch is off.
- `404` for a URL that is not among the investigation's results.
- `409` when Tor is not configured.
- `422` withheld when the page matches the abuse filter.
- The text is capped and masked.
- The store is never written.

**Console.** Typecheck and build. There is no test runner.

## Delivery

- There are two issues and two PRs, snippets first, each on its own branch.
- Both are assigned to jacksonfdam, with the labels `enhancement`, `dark-web` and `console`.
