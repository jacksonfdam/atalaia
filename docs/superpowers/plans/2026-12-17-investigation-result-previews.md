# Investigation Result Previews Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Help the operator decide which investigation results to open in Tor Browser. Each result shows a masked snippet from its search engine, and a switch (off by default) adds an on-demand preview that fetches the page over Tor and stores nothing.

**Architecture:**
- Snippets are extracted in `searchOnion.extractResults`, masked by a new `snippet.js`, and stored inside the existing jsonb `results`.
- Previews go through a new route, `POST /darkweb/investigations/:id/preview`. It only accepts a URL that is already in that investigation's results, fetches it with the existing `torFetchText`, masks the text and returns it without writing anything.

**Tech Stack:** Node 24 ESM, Express, cheerio, Jest (unit tests plus integration tests with `TEST_DATABASE_URL`), React and TypeScript console.

**Spec:** `docs/superpowers/specs/2026-12-17-investigation-result-previews-design.md`

## Global Constraints

- Snippets are at most 300 characters. Preview text is at most 2,000 characters.
- The masking marker is `••••`. An email keeps the first character of its local part: `j•••@example.com`.
- Setting key `darkweb.previewEnabled`, environment variable `DARKWEB_PREVIEW_ENABLED`, off by default.
- Preview text is never written to the database or the logs. The log records only the investigation id and the host.
- Addresses stay copy-only: no `<a href>` to an onion address in the console.
- Snippets and previews render as plain text, never `dangerouslySetInnerHTML`.
- No assistant attribution in commits or PRs. Microcommits with explicit `git add` file lists.

## Review Focus

1. **An engine whose whole results list sits in one container.** The snippet must not become the text of every result. *Test:* `snippet is empty when the nearest container holds other results` (Task 1).
2. **A result URL that differs from the stored one only by a trailing slash or by case.** It is refused with 404, not normalised into a fetch. *Test:* `refuses a URL that only resembles a stored result` (Task 2).
3. **An abuse-filter hit that only appears in the page text.** The preview is withheld. *Test:* `withholds a page whose text matches the abuse filter` (Task 2).
4. **Old investigations with no `snippet` field.** The console must not render `undefined`. Covered by the optional `snippet?` type and `{r.snippet ? … : null}` (Task 1, typecheck).
5. **A preview of a page that redirects off the onion space or is not text.** The answer is 502 with the reason and the server keeps running. *Test:* `a fetch error is 502 with its message` (Task 2).

---

### Task 1: Engine snippets (issue A, PR A, branch `feat/investigation-result-snippets`)

**Files:**
- Create: `src/infrastructure/darkweb/snippet.js`
- Modify: `src/infrastructure/darkweb/searchOnion.js` (`extractResults`, the abuse check)
- Modify: `ui/src/types.ts` (`InvestigationResult`), `ui/src/pages/darkweb/DarkwebInvestigationDetail.tsx` (the Results table title cell)
- Modify: `docs/dark-web.md` ("What is stored, and what is not")
- Test: `tests/unit/darkweb/snippet.test.js` (new), `tests/unit/darkweb/searchOnion.test.js`

**Interfaces:**
- Produces `maskSnippet(text: string, max = 300) => string`. It collapses whitespace, masks, and cuts to `max` with a trailing `…` when cut.
- Produces `SNIPPET_MAX = 300`.
- `extractResults(html, engineHost)` returns `Array<{ url, title, snippet }>`, with `snippet` being `''` when there is none.
- `searchOnion` results gain `snippet`.

- [ ] **Step 1: Write the failing `snippet.test.js` tests.**
  - `maskSnippet('mail john.doe@acme.com now')` returns `'mail j•••@acme.com now'`.
  - A 40-character hex token becomes its first two characters followed by `••••`.
  - A 28-character base64-ish token `[A-Za-z0-9+/=_-]{24,}` that contains a digit becomes its first two characters followed by `••••`. This keeps long plain words from being masked.
  - `'login password=hunter2 ok'` becomes `'login password=•••• ok'`. The same applies to `pass:` and `pwd=`, case-insensitive.
  - A 500-character input comes back at 300 characters or fewer and ends with `…`.
- [ ] **Step 2: Run the new tests and watch them fail.**
  - Run: `pnpm test tests/unit/darkweb/snippet.test.js`
  - Expected: FAIL, cannot find module `snippet.js`.
- [ ] **Step 3: Implement `maskSnippet` in `snippet.js`.**
  - Apply regexes in this order: password, then email, then hex (≥32 characters), then base64-ish.
- [ ] **Step 4: Add the failing tests to `searchOnion.test.js`.**
  - `reads the description beside a result as its snippet`. Markup is `<div class="r"><a href="http://aaaa…onion/x">Leak forum</a><p>Fresh dump of acme customers</p></div>`, repeated for two results. Each result's snippet is its own `<p>` text, and the title does not appear in it.
  - `snippet is empty when the nearest container holds other results`. A `<ul>` of bare `<li><a>` links with no description gives snippets that are all `''`.
  - `reads a table-row layout`. Markup is `<tr><td><a>T</a></td><td>desc</td></tr>`, and the snippet is `'desc'`.
  - `drops a result whose snippet names child abuse material`, using one pattern from the existing ABUSE list in the snippet only.
  - `snippet is masked`. An email inside the description comes back masked.
- [ ] **Step 5: Run the new tests and watch them fail.**
  - Run: `pnpm test tests/unit/darkweb/searchOnion.test.js`
  - Expected: the new tests FAIL because `snippet` is undefined.
- [ ] **Step 6: Implement snippet extraction in `extractResults`.**
  - From the anchor, walk up through `parent()` at most 4 levels.
  - Stop at the first ancestor whose `a[href]` descendants resolve, through `targetOf`, to exactly one distinct target, and whose text is longer than the anchor's.
  - If you reach an ancestor with a second distinct target before that, the snippet is `''`.
  - The snippet is that ancestor's text, with the title and the URL string removed, passed through `maskSnippet`.
  - `isAbuseMaterial` gets a `snippet` field, and it is included in the tested string.
- [ ] **Step 7: Run the whole darkweb unit suite.**
  - Run: `pnpm test tests/unit/darkweb`
  - Expected: PASS.
- [ ] **Step 8: Commit.** `git add src/infrastructure/darkweb/snippet.js src/infrastructure/darkweb/searchOnion.js tests/unit/darkweb/snippet.test.js tests/unit/darkweb/searchOnion.test.js`, with the message `feat(darkweb): keep a masked engine snippet per investigation result`.
- [ ] **Step 9: Update the console.**
  - Add `snippet?: string` to `InvestigationResult`.
  - In the title cell, after the existing spans, add `{r.snippet ? <div className="muted small">{r.snippet}</div> : null}`. Use whichever small or muted class already exists in the console CSS. Grep before adding one.
  - Run `pnpm --filter atalaia-console run typecheck`, then `run build`. Expected: both pass.
  - Commit: `feat(console): show the engine snippet under each investigation result`.
- [ ] **Step 10: Update the docs.**
  - In `docs/dark-web.md` "What is stored", add a line: "a masked excerpt of up to 300 characters that the search engine showed beside each result: the engine's text, not the page's".
  - Commit: `docs(dark-web): investigation results keep the engine's snippet`.
- [ ] **Step 11: Run the full suite.**
  - Run: `TEST_DATABASE_URL=… pnpm test`
  - Expected: all PASS.

### Task 2: Preview on click (issue B, PR B, branch `feat/investigation-result-preview`, based on Task 1's branch)

**Files:**
- Modify: `src/infrastructure/settings.js` (a new entry after `darkweb.investigationsEnabled`)
- Modify: `src/interface/http/darkwebRoutes.js` (the new route on `inv`)
- Modify: `ui/src/pages/darkweb/DarkwebInvestigationDetail.tsx`, `ui/src/types.ts`
- Modify: `docs/dark-web.md` (a new "Previewing a result" section), plus `docs/configuration.md` or whichever page lists the environment variables (grep `DARKWEB_INVESTIGATIONS_ENABLED`)
- Test: `tests/integration/api/darkwebPreview.test.js` (new, using the same harness as `darkwebInvestigations.test.js`)

**Interfaces:**
- Consumes `maskSnippet(text, max)` from Task 1, which is called with `max = 2000`.
- Consumes `torConfigured()` and `torFetchText(url) => { status, finalUrl, title, text }` from `src/infrastructure/tor/torHttp.js`.
- Consumes `isAbuseMaterial({ title, url, snippet })` from Task 1.
- Produces `POST /api/v1/darkweb/investigations/:id/preview`, with body `{ url: string }`. It answers:
  - `200 { title, text, finalUrl }`;
  - `404` when the switch is off, the investigation is unknown, or the URL is not in its results;
  - `409` when Tor is not configured;
  - `422 { withheld: true }` when the abuse filter matches;
  - `502 { error }` when the page cannot be fetched.
- Produces the setting `darkweb.previewEnabled`, a boolean exposed through `/settings` like the others.

- [ ] **Step 1: Write the failing integration tests.**
  - Mock `#app/infrastructure/tor/torHttp.js` with `jest.unstable_mockModule` so that `torConfigured` and `torFetchText` are `jest.fn()`. Keep the axios mock from the existing file.
  - Seed an investigation with `store.create` and `store.update(id, { status: 'ok', results: [{ url: U, title: 'T', engine: 'X', hostLabel: null }] })`.
  - Set `DARKWEB_PREVIEW_ENABLED=true` in `beforeEach` and call `invalidateSettings()`.
  - The tests:
    - `is 404 while previews are off`.
    - `is 404 while investigations are off`.
    - `refuses a URL that is not one of the investigation's results`.
    - `refuses a URL that only resembles a stored result`, using `U + '/'` and an upper-cased host. It returns 404 and `torFetchText` is not called.
    - `is 409 when Tor is not configured`.
    - `returns the page text capped at 2,000 characters and masked`. The fetch returns 5,000 characters containing `john@acme.com`. Expect 200, `text.length <= 2000`, `j•••@acme.com` present, and `finalUrl` echoed.
    - `withholds a page whose text matches the abuse filter`. Expect 422 and `{ withheld: true }`, with no `text` key.
    - `a fetch error is 502 with its message`. The mock rejects with `new Error('not text')`, and the body's `error` is `'not text'`.
    - `writes nothing`. `store.get(id)` deep-equals its value from before the preview.
- [ ] **Step 2: Run the tests and watch them fail.**
  - Run: `TEST_DATABASE_URL=… pnpm test tests/integration/api/darkwebPreview.test.js`
  - Expected: FAIL with 404 on the enabled cases, because the route does not exist yet.
- [ ] **Step 3: Add the setting entry in `settings.js`.**
  - Key `darkweb.previewEnabled`, env `DARKWEB_PREVIEW_ENABLED`.
  - The fallback reads `cfg.darkweb?.previewEnabled === true`.
  - Label: `Dark-web result previews`.
  - Help text: `Off by default. When on, an investigation result can be previewed: Atalaia fetches that one page over Tor from its server and shows the text once. Nothing is saved.`
- [ ] **Step 4: Add the route in `darkwebRoutes.js`.**
  - Register it as `inv.post('/:id/preview', …)`. It is already behind `requireInvestigationsEnabled`.
  - Checks, in order: `getSetting('darkweb.previewEnabled')`, then `typeof url === 'string'` and an exact match with `row.results.some(r => r.url === url)`, then `torConfigured()`.
  - Fetch the page. Run the abuse check on `{ title, url: finalUrl, snippet: text }`.
  - Return `maskSnippet(text, 2000)` and `maskSnippet(title, 200)`.
  - Log `{ investigation: id, host }` at info level, never the text.
- [ ] **Step 5: Run the preview tests and the existing investigations suite.**
  - Run: `TEST_DATABASE_URL=… pnpm test tests/integration/api/darkweb`
  - Expected: PASS.
- [ ] **Step 6: Commit.** `git add src/infrastructure/settings.js src/interface/http/darkwebRoutes.js tests/integration/api/darkwebPreview.test.js`, with the message `feat(darkweb): preview one investigation result over Tor without storing it`.
- [ ] **Step 7: Build the console part.**
  - Fetch `/settings` the same way `DarkwebTabs.tsx` does, and read `darkweb.previewEnabled`.
  - When it is on, each result row gets a **Preview** button.
  - Clicking it sets the row to loading and calls `api.post(\`/darkweb/investigations/${id}/preview\`, { url })`. The response appears in an expanded `<tr><td colSpan={3}>`, as plain text in a `pre-wrap` block, under the caption `Read over Tor just now · not saved`.
  - A withheld answer shows `Withheld: this page matched the abuse-material filter.` An error shows its message.
  - A second click collapses the row. One preview is open at a time.
  - The `GeneralSettings` toggle appears on its own from the registry. Confirm it does, and add nothing if it is there.
  - Run typecheck and build. Expected: both pass.
  - Commit: `feat(console): preview an investigation result on demand`.
- [ ] **Step 8: Update the docs.**
  - Add a "Previewing a result" section to `docs/dark-web.md`: the switch, that the page is fetched from the Atalaia server over Tor, the 2,000-character masked text, the abuse filter, and that nothing is stored.
  - Add the environment variable row to the env reference page.
  - Commit: `docs(dark-web): previewing an investigation result`.
- [ ] **Step 9: Run the full suite.**
  - Run: `TEST_DATABASE_URL=… pnpm test`
  - Expected: all PASS.
