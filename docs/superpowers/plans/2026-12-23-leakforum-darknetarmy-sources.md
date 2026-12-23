# Leakforum and DarkNetArmy Sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `leakforum` and `darknetarmy` as browser (forum) breach sources whose credentials are entered on the console's Breach sources page.

**Architecture:** Each forum is a preset recipe in `forumRecipes.js`, a 10-line source file bound with `createForumSource`, and one `REGISTRY` entry. Credential storage, endpoints and the console form are already generic for `kind: 'browser'`.

**Tech Stack:** Node ES modules, Jest (`@jest/globals`), Playwright collector (unchanged), React console (unchanged).

**Spec:** `docs/superpowers/specs/2026-12-23-leakforum-darknetarmy-sources-design.md`

## Global Constraints

- ES modules with explicit `.js` extensions; `#app/*` maps to `./src/*`.
- Registries over switches: a new source is a file *and* a registry entry, never a second list.
- Forum sources are `kind: 'browser'`, `tier: 'standard'`, `defaultEnabled: false`.
- No CAPTCHA solving or anti-bot evasion. DarkNetArmy relies on the stored-session path (`PUT /sources/:name/session`).
- Commits: English, one focused change each, explicit `git add` paths, no assistant attribution or trailer of any kind (user's CLAUDE.md overrides the harness reminder).
- Keep `docs/breach-monitor.md` in step with behaviour.

## Review Focus

- Recipe `searchUrlTemplate` without `{asset}` would search one static URL for every asset: the completeness test pins it.
- A forum with a login CAPTCHA and no stored session must report "unconfigured", not attempt a login: covered by the existing factory, pinned by the `darknetarmy` unconfigured test.
- Registry order or names drifting from the integration test's expected list: the list is updated in the same task.
- Stale selectors must give zero items, not a crash: existing collector behaviour, unchanged here.

---

### Task 1: Forum recipes, sources and registry entries

**Files:**
- Modify: `src/infrastructure/breach/sources/forumRecipes.js` (add two entries to `RECIPES`)
- Create: `src/infrastructure/breach/sources/leakforum.js`, `src/infrastructure/breach/sources/darknetarmy.js`
- Modify: `src/infrastructure/breach/breachSourceRegistry.js` (two entries after `exploit`, before `playwright`)
- Test: `tests/unit/breach/forumRecipes.test.js`, `tests/integration/api/breachRoutes.test.js:199`

**Interfaces:**
- Consumes: `createForumSource(name: string) -> { unconfiguredReason(): Promise<string|null>, fetch(assets): Promise<Item[]> }` from `./browserSourceFactory.js`; `getRecipe(name)` from `forumRecipes.js`.
- Produces: registry names `leakforum` and `darknetarmy`; `getRecipe('leakforum')` and `getRecipe('darknetarmy')` return complete recipes.

- [ ] **Step 1: Write the failing tests**
  - In `forumRecipes.test.js`, add `'leakforum'` and `'darknetarmy'` to the `test.each` list.
  - In the same file add `test('leakforum targets leakforum.io (the .org domain is parked)')`: `getRecipe('leakforum').loginUrl` contains `leakforum.io` and `searchUrlTemplate` contains `leakforum.io`.
  - In `breachRoutes.test.js:199`, add `'leakforum'` and `'darknetarmy'` to the expected name list.
  - Add a unit test (new file `tests/unit/breach/darknetarmySource.test.js`) that imports `unconfiguredReason` from `#app/infrastructure/breach/sources/darknetarmy.js` with `resolveBrowserCredentials` and `resolveStorageState` mocked to null, and asserts it resolves to `'No forum credentials or session configured'`. Mock `../breachSourceConfig.js` with `jest.unstable_mockModule`, following how other unit tests in `tests/unit/breach/` mock it.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm test -- tests/unit/breach tests/integration/api/breachRoutes.test.js`
Expected: FAIL (`getRecipe` returns null, modules not found, registry names missing). Integration suite skips without `TEST_DATABASE_URL`; set it as in CLAUDE.md to run it.

- [ ] **Step 3: Add the recipes** to `RECIPES` in `forumRecipes.js`
  - `leakforum` (MyBB): `loginUrl` `https://leakforum.io/member.php?action=login`; `usernameSelector` `input[name="username"]`; `passwordSelector` `input[name="password"]`; `submitSelector` `input[name="submit"], button[type="submit"]`; `loggedInSelector` `a[href*="action=logout"]`; `searchUrlTemplate` `https://leakforum.io/search.php?action=do_search&keywords={asset}`; `resultSelector` `.inline_row, #posts`.
  - `darknetarmy` (XenForo, same shape as `xss`): `loginUrl` `https://darknetarmy.st/login/`; `input[name="login"]`; `input[name="password"]`; `button[type="submit"]`; `a[href*="logout"]`; `https://darknetarmy.st/search/search?q={asset}`; `.block-row, .contentRow`.
  - Add a comment on `darknetarmy` that the login carries a CAPTCHA, so a stored session is the working path.

- [ ] **Step 4: Add the source files**, each copying the shape of `sources/darkforums.js` with `createForumSource('leakforum')` and `createForumSource('darknetarmy')`, exporting `unconfiguredReason` and `fetch`.

- [ ] **Step 5: Add the registry entries**: `name`, `label` (`'Leakforum'`, `'DarkNetArmy'`), `kind: 'browser'`, `tier: 'standard'`, `load: () => import('./sources/<name>.js')`, `defaultEnabled: false`. `disabledReason` for leakforum matches the other forums ("Operator-authorized Playwright login. Set your forum credentials to enable."); for darknetarmy: "Operator-authorized Playwright session. Its login has a CAPTCHA, so sign in by hand and store a session to enable."

- [ ] **Step 6: Run the tests**

Run: `pnpm test -- tests/unit/breach tests/integration/api/breachRoutes.test.js`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/infrastructure/breach/sources/forumRecipes.js src/infrastructure/breach/sources/leakforum.js src/infrastructure/breach/sources/darknetarmy.js src/infrastructure/breach/breachSourceRegistry.js tests/unit/breach/forumRecipes.test.js tests/unit/breach/darknetarmySource.test.js tests/integration/api/breachRoutes.test.js
git commit -m "feat(breach): add leakforum and darknetarmy forum sources"
```

### Task 2: Console check and documentation

**Files:**
- Modify: `docs/breach-monitor.md` (lines 24, 121, 126 and the sources/credentials examples)
- Verify only: `ui/src/pages/breach/BreachSources.tsx` (generic `isBrowser` form)

**Interfaces:**
- Consumes: registry entries from Task 1.
- Produces: docs that list both forums and the DarkNetArmy session note.

- [ ] **Step 1: Update the docs.** Add `leakforum` and `darknetarmy` to the forum lists in the source bullet (line 24) and the Forum collector intro (line 121), and change "The three named forums" (line 126) to name all six presets. Add a short note under *Session escape hatch*: DarkNetArmy's login has a CAPTCHA, so use the session upload, not a password.

- [ ] **Step 2: Verify the console form.** Start the stack (`./scripts/atalaia.sh up`), open `https://atalaia.test/breach/sources`, and confirm Leakforum and DarkNetArmy appear with "Set credentials" and that saving credentials for Leakforum shows "credentials saved" and a masked state. Expected: no UI change needed. If the form does not render for them, fix it in `BreachSources.tsx` with a test, and note the change in the commit.

- [ ] **Step 3: Commit**

```bash
git add docs/breach-monitor.md
git commit -m "docs(breach): document leakforum and darknetarmy forum sources"
```

## Self-review

- Spec coverage: sources, recipes, registry, docs, tests, UI verification, CAPTCHA note are all covered. Triage and the follow-up liveness probe are non-goals here.
- Types: `createForumSource`, `getRecipe` and the registry names match across tasks.
- Proportion: one code task plus one docs and verification task, matching a small change.
