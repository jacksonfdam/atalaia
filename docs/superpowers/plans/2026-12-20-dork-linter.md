# Dork Linter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Advanced Dork Builder lints a Google query (pasted, built or loaded from the library), says what will silently match nothing or change meaning, and can load a pasted query into its fields without losing anything.

**Architecture:** A pure TypeScript module `ui/src/lib/dorkLint/` (tokenizer/parser, a registry of sourced rules, a query-to-fields converter, a facade) used by `ReconBuilder.tsx`. Console only: no API, no database, no flag. Tests run with vitest, added as a console dev dependency.

**Tech Stack:** TypeScript 7 (strict), React 19, Vite 8, vitest (new, dev-only), pnpm 11.

**Spec:** `docs/superpowers/specs/2026-12-20-dork-linter-design.md`

## Global Constraints

- pnpm only; Node 24+. The console (`ui/`) has **no imports from `src/`**.
- The linter is pure and outbound-free: no `fetch`, no `window` access inside `ui/src/lib/dorkLint/`.
- `parseQuery` and `lint` **never throw**, whatever the input; every span lies within `[0, text.length]`.
- A rule ships only with a one-line `source` (Google's help page, the operator tracker cited in `ReconBuilder.tsx`, or documented behaviour). **A rule that cannot be sourced is dropped**, and the task records which.
- Findings are `certain` (matches nothing / ignored) or `likely` (changes meaning). Copy never says "will return nothing" for a `likely` one, and the panel always says a clean lint is not a promise of results.
- Loading a query into the fields normalises nothing: a value goes in as written or into `terms` verbatim. Only an explicit *Apply fix* edits text.
- Google syntax only; the panel says so and shows the date the rules were reviewed.
- Commits: English, microcommits, explicit `git add` paths, **no assistant attribution of any kind** (the user's global rule overrides any attribution reminder).
- Console checks that must stay green: `pnpm --filter atalaia-console run typecheck`, `pnpm --filter atalaia-console run build`, and root `pnpm test`.

## Review Focus

Inputs the tasks' main tests would not otherwise exercise; each has a test in the owning task.

1. **Operator with nothing after it** (`site:`, `-`, `intitle:"`) and **empty / whitespace-only input** never throw and give sane tokens (Task 2).
2. **Operator-looking text inside a quoted phrase** (`"site: x"`, `"cache:"`) is a phrase, so it produces no finding (Task 2, 3).
3. **Hyphens and dots that are not operators**: `e-mail`, `well-known`, `2020..2024`, `-1`, `a-b`; only a `-` that starts a token is a minus (Tasks 2, 4).
4. **Lawful queries produce zero findings**: `filetype:pdf OR filetype:doc`, `(site:a.com OR site:b.com) password`, `site:*.example.com`, `intitle:"index of"`, `a | b` (Task 4: the contradiction rule must respect `OR`, `|` and groups).
5. **Very long and non-ASCII input** (10 000 characters, emoji, RTL text) parses in linear time with in-bounds spans (Task 2).

---

### Task 1: Test runner and the shared operator table

**Files:**
- Modify: `ui/package.json` (`"test": "vitest run"`, devDependency `vitest`), `pnpm-lock.yaml`, `ui/vite.config.ts` (`test: { include: ['src/**/*.test.ts'] }`), `.github/workflows/ci.yml` (a "Console tests" step after "Console typecheck"), `ui/src/pages/recon/ReconBuilder.tsx` (import `OPERATORS`, `Status` instead of declaring them)
- Create: `ui/src/lib/dorkLint/operators.ts`, `ui/src/lib/dorkLint/operators.test.ts`

**Interfaces:**
- Produces: `export type OperatorStatus = 'DOCUMENTED' | 'UNDOCUMENTED' | 'UNRELIABLE' | 'DEGRADED' | 'RETIRED'`; `export interface OperatorInfo { op: string; name: string | null; status: OperatorStatus; meaning: string }` (`name` is the bare operator keyword such as `site`, `null` for `"phrase"`, `-term`, `OR`, `*`, `..`); `export const OPERATORS: readonly OperatorInfo[]` (the 22 current entries, text unchanged); `export function operatorByName(name: string): OperatorInfo | undefined` (case-insensitive).

- [ ] **Step 1: Write the failing test** `operators.test.ts`: `OPERATORS` has 22 entries; every `status` is one of the five; `operatorByName('SITE')` is `site:`'s entry; `operatorByName('cache')` has status `RETIRED`; `operatorByName('nope')` is `undefined`; `site`, `filetype`, `before`, `after` are `DOCUMENTED`.
- [ ] **Step 2: Add vitest.** `pnpm --filter atalaia-console add -D vitest`; use a version whose peer range accepts Vite 8 (check `pnpm why vite` after install and the install warnings; if no release supports it, stop and record a ruling to use `node:test` via `tsx` as the spec's fallback). Add the `test` script and the `test.include` config. Run `pnpm --filter atalaia-console test`. Expected: FAIL, "Cannot find module './operators'".
- [ ] **Step 3: Move the table.** Create `operators.ts` with the types and the 22 entries moved verbatim from `ReconBuilder.tsx` (add the `name` field); `ReconBuilder.tsx` imports `OPERATORS` and the `Status` type from it and deletes the inline copies. No visual change.
- [ ] **Step 4: Run** `pnpm --filter atalaia-console test` (PASS), `typecheck`, `build`.
- [ ] **Step 5: CI.** Add `- name: Console tests` / `run: pnpm --filter atalaia-console run test` after the console typecheck step in `ci.yml`.
- [ ] **Step 6: Commit** `build(console): vitest, and one shared table of Google operators` (add the files above explicitly).

---

### Task 2: The tokenizer / parser

**Files:**
- Create: `ui/src/lib/dorkLint/parse.ts`, `ui/src/lib/dorkLint/parse.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  ```ts
  export interface Span { start: number; end: number }          // [start, end) UTF-16 offsets into the source
  export type Token =
    | { kind: 'word'; text: string; negated: boolean; span: Span }
    | { kind: 'phrase'; text: string; negated: boolean; unclosed: boolean; span: Span }  // text without the quotes
    | { kind: 'operator'; name: string; negated: boolean; value: string; quoted: boolean; unclosed: boolean;
        spaceAfterColon: boolean; span: Span; nameSpan: Span }   // name lower-cased; value '' when nothing follows
    | { kind: 'or'; text: string; span: Span }                    // 'OR', 'or', '|'
    | { kind: 'and'; text: string; span: Span }                   // 'AND', 'and' (not an operator)
    | { kind: 'open' | 'close'; span: Span }                      // ( )
    | { kind: 'danglingMinus'; span: Span }                       // a '-' followed by whitespace
  export interface Parsed { source: string; tokens: Token[] }
  export function parseQuery(source: string): Parsed
  ```
- Rules the parser fixes (the tests pin each):
  - A token starts at a non-space character; `-` immediately followed by a non-space character negates the next token, and a `-` inside a word (`e-mail`) is part of the word.
  - `name:value` is an `operator` when the text before `:` is letters only; the value is a quoted phrase (`site:"a b"`) or the run up to whitespace. A colon followed by whitespace gives `value: ''` and `spaceAfterColon: true`; the following word stays its own token.
  - Inside quotes nothing is an operator, `OR`, a paren or a minus. An unclosed quote runs to the end of the input and sets `unclosed`.
  - `OR` and `|` are `or` tokens; only the uppercase `OR` is a real operator, but lowercase `or` is still tokenised as `or` so a rule can flag it (it is not a word). `AND`/`and` likewise become `and`.
  - `+term`, `*`, `AROUND(3)`, `2020..2024` are plain `word` tokens (no special kind); rules look at their text.

- [ ] **Step 1: Write the failing tests** `parse.test.ts`. Name each: `splits words, phrases and operators with exact spans`; `a colon followed by a space is an operator with an empty value and the next word separate`; `quoted text hides operator-looking content` (`"site: x"` is one phrase token) [Review Focus 2]; `an unclosed quote runs to the end and is flagged`; `hyphen inside a word is not a minus` (`e-mail`, `well-known`, `a-b`, `-1` is a negated word) [3]; `2020..2024 and * are plain words`; `OR | or AND and are or/and tokens`; `parentheses are tokens`; `a dangling minus is its own token` (`- draft`); `empty and whitespace-only input give no tokens`; `operators with nothing after them do not throw` (`site:`, `-`, `intitle:"`, `site:"`) [1]; `spans lie in bounds and are in order` over a fixed corpus of 30 real-looking dorks; `never throws, spans in bounds, over 2000 generated strings` (a seeded generator drawing from `a`, ` `, `"`, `(`, `)`, `:`, `-`, `|`, `OR`, `site`, emoji, RTL text, length 0–60) [1, 5]; `a 10 000 character input parses in under 200 ms` [5].
- [ ] **Step 2: Run** `pnpm --filter atalaia-console test`. Expected: FAIL, "Cannot find module './parse'".
- [ ] **Step 3: Implement** `parseQuery` in `parse.ts` as one left-to-right scan (index-based, no regex backtracking over the whole input), so cost is linear.
- [ ] **Step 4: Run** the tests, then `typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(console): a forgiving parser for Google queries`.

---

### Task 3: The rule engine and the operator-table rules

**Files:**
- Create: `ui/src/lib/dorkLint/rules.ts`, `ui/src/lib/dorkLint/rules.test.ts`

**Interfaces:**
- Consumes: `parseQuery`, `Token`, `Span`, `Parsed` (Task 2); `operatorByName`, `OPERATORS` (Task 1).
- Produces:
  ```ts
  export type Severity = 'error' | 'warn' | 'info'
  export type Certainty = 'certain' | 'likely'
  export interface Fix { label: string; span: Span; text: string }    // replace source[span] with text
  export interface Finding { ruleId: string; severity: Severity; certainty: Certainty; span: Span; message: string; fix?: Fix }
  export interface Rule { id: string; severity: Severity; certainty: Certainty; source: string; check(p: Parsed): Finding[] }
  export const RULES: Rule[]                 // the registry; Task 4 appends to it
  export function runRules(p: Parsed): Finding[]   // all rules, sorted by span.start then ruleId
  export function applyFix(source: string, fix: Fix): string
  export const RULES_REVIEWED = '2026-12'   // shown in the panel
  ```
- Rules in this task (all read the operator table; none bespoke):
  - `retired-operator`: an `operator` token whose `operatorByName(name)` is `RETIRED` (`cache`, `link`), and a `word` starting with `+` followed by a letter; `error`/`certain`; message says it no longer matches and, from the table's `meaning`, what replaces it. No auto-fix (removing may change intent).
  - `degraded-operator`: status `DEGRADED` (`info`, `related`); `warn`/`likely`.
  - `unknown-operator`: letters-only name not in the table (`intite:admin`); `warn`/`likely`; message "searched as text" plus a did-you-mean when a known name is within edit distance 2 (a small Levenshtein helper in this file; the fix replaces `nameSpan` with the suggestion).
  - `all-operator-mixed`: an `allintitle|allinurl|allintext` token in a query that also has any other operator token; `warn`/`likely`.
- Each rule's `source` string cites the table entry or tracker it relies on; a rule whose claim the table does not support is not added (record it in the commit body).

- [ ] **Step 1: Write the failing tests** `rules.test.ts`, table-driven: for every rule one `triggers` case and one `must not trigger` case, including: `cache:example.com` triggers, `"cache:"` (phrase) does not [Review Focus 2]; `+password` triggers, `c++` and `a+b` do not; `intite:admin` suggests `intitle`; `inurl:admin` and `site:*.example.com` do not trigger `unknown-operator`; `allintitle:x inurl:y` triggers, `allintitle:index of` alone does not; every finding's `span` lies in bounds; `applyFix` replaces exactly the fix span; `runRules` is sorted and stable.
- [ ] **Step 2: Run** `pnpm --filter atalaia-console test`. Expected: FAIL, "Cannot find module './rules'".
- [ ] **Step 3: Implement** the engine and the four rules.
- [ ] **Step 4: Run** the tests and `typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(console): a rule engine for dorks, starting with dead operators`.

---

### Task 4: The shape and value rules

**Files:**
- Modify: `ui/src/lib/dorkLint/rules.ts`
- Modify: `ui/src/lib/dorkLint/rules.test.ts`

**Interfaces:**
- Consumes: Task 3's `Rule`, `Finding`, `RULES`; Task 2's tokens.
- Produces: rules appended to `RULES`, each with a `source`:
  - `space-after-colon`: an `operator` with `spaceAfterColon` and a following word/phrase; `warn`/`likely`; fix joins them (`site: x.com` → `site:x.com`).
  - `space-after-minus`: a `danglingMinus` followed by a word; `warn`/`likely`; fix removes the space.
  - `lowercase-or`: an `or` token whose text is `or`; `warn`/`likely`; fix `OR`. `and-is-not-an-operator`: an `and` token; `info`/`likely`; no fix.
  - `unquoted-multiword-value`: an `operator` (`intitle`, `inurl`, `intext`) with an unquoted value immediately followed by a plain word that is not an operator, `or`, paren or negated; `warn`/`likely`; the message suggests quoting, **no auto-fix**.
  - `contradiction`: two `site:` operators with different hosts (compared case-insensitively, a path or `*.` wildcard counts as a different value) joined by implicit AND at the same group level and not separated by an `or` token; the same for two `filetype`/`ext` values; and `site:x` with `-site:x`; `error`/`certain`.
  - `bad-date`: `after`/`before` with a value that is not `YYYY`, `YYYY-MM-DD` (and, if the tracker documents it, `YYYY-MM`); `warn`/`likely`; fix only when the value is an unambiguous `YYYY/MM/DD` or `YYYY.MM.DD`.
  - `filetype-dot`: `filetype:`/`ext:` value starting with `.`; `warn`/`likely`; fix strips it. **Only if the tracker or Google's page supports that this fails**; otherwise drop the rule and say so in the commit body.
  - `unbalanced`: an unclosed quote, an unmatched `(` or `)`; `warn`/`likely`; fix closes the quote or paren at the end.
  - `site-with-scheme`: `site:` value starting `http://` or `https://`; **ship only if sourced** (same gate as above).
- The gate is part of the task: for `filetype-dot` and `site-with-scheme`, look the behaviour up (the tracker cited in `ReconBuilder.tsx`, Google's own help page); keep the rule when a source supports it, drop it and record "dropped: unsourced" in the commit body when none does.

- [ ] **Step 1: Write the failing tests**, table-driven, a triggering and a non-triggering case per rule: `site: x.com` / `site:x.com`; `- draft` / `-draft` and `a - b` is not flagged inside a phrase; `a or b` / `a OR b`; `intitle:index of` flagged, `intitle:"index of"` and `intitle:index -of` and `intitle:index OR of` not; `site:a.com site:b.com` flagged, `(site:a.com OR site:b.com) x`, `site:a.com | site:b.com` and `filetype:pdf OR filetype:doc` are not flagged [Review Focus 4]; `site:a.com site:a.com/docs` (same host, the path refines it) is not flagged either; `site:a.com -site:a.com` flagged; `after:2020/1/1` flagged with fix, `after:2020-01-01` and `after:2020` not; `after:2020..2024`-style ranges in plain words are not touched [3]; `"index of` flagged with a closing fix, `(a OR b` flagged; `site:*.example.com` produces nothing; and a **zero-findings corpus** of 20 lawful dorks (including every lawful example named in this plan) asserting `runRules(parseQuery(q))` is `[]` [4].
- [ ] **Step 2: Run** the tests. Expected: FAIL on the new cases.
- [ ] **Step 3: Implement** the rules (record the two sourcing outcomes).
- [ ] **Step 4: Run** the tests and `typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(console): lint the spacing, quoting and contradiction mistakes that return nothing`.

---

### Task 5: Query to fields, the facade, and the round trip

**Files:**
- Create: `ui/src/lib/dorkLint/toFields.ts`, `ui/src/lib/dorkLint/index.ts`, `ui/src/lib/dorkLint/toFields.test.ts`
- Modify: `ui/src/pages/recon/ReconBuilder.tsx` (export `FieldState`, `EMPTY`, `buildQuery` from a new `ui/src/lib/dorkLint/fields.ts` that holds them, so the library can use them; the page imports them back; behaviour unchanged)
- Create: `ui/src/lib/dorkLint/fields.ts`

**Interfaces:**
- Consumes: `parseQuery`, `Token` (Task 2), `runRules`, `Finding`, `applyFix` (Tasks 3-4).
- Produces:
  ```ts
  // fields.ts (moved verbatim from ReconBuilder.tsx)
  export interface FieldState { site; terms; phrase; filetype; ext; anyOf; intitle; inurl; intext; exclude; after; before: string }
  export const EMPTY: FieldState
  export const FILETYPES: readonly string[]
  export function buildQuery(f: FieldState): string
  // toFields.ts
  export interface LoadResult { fields: FieldState; leftover: Array<{ text: string; reason: string }>; reordered: boolean }
  export function toFields(p: Parsed): LoadResult
  // index.ts
  export interface LintResult { findings: Finding[]; parsed: Parsed }
  export function lint(text: string): LintResult
  export { buildQuery, EMPTY, FILETYPES, toFields, applyFix, OPERATORS, RULES_REVIEWED }
  export type { FieldState, Finding, Fix, LoadResult }
  ```
- Mapping (pinned by tests): one non-negated `site|intitle|inurl|intext|after|before` operator maps to its field; `filetype` maps to `filetype` when the value is in `FILETYPES` and otherwise to `ext`; `ext` to `ext`; one non-negated phrase to `phrase`; negated plain words to `exclude`; a parenthesised group of two or more words/phrases joined by `OR`/`|` to `anyOf` (comma-joined, quotes kept on multi-word items); remaining plain words to `terms`. **Everything else goes to `terms` verbatim with a `leftover` reason**: repeated operators, a second phrase, negated operators (`-site:x`), `+word`, `*`, `AROUND(n)`, `allin…:`, a lone single alternative, an operator with an empty value, and any value that does not fit (`after:2020/1/1`). `reordered` is true when `buildQuery(fields)` has the same tokens in a different order than the input. **Nothing is normalised.**

- [ ] **Step 1: Write the failing tests** `toFields.test.ts`: one case per mapping line above; `filetype:rtf` lands in `ext`; `-site:x` stays in `terms` with a reason; `after:2020/1/1` stays in `terms` verbatim; nothing is lost (every input token's text appears in `fields` or `leftover`); `reordered` true for `inurl:admin site:a.com`; **round trip** over a hand-rolled seeded generator of `FieldState` in the canonical domain (`terms` and `exclude` plain words only, `anyOf` of 0 or ≥2 plain items, each other field a plain value from small pools) asserting `toFields(parseQuery(buildQuery(f))).fields` equals `f`, with the domain written in a comment above the test; `lint('')` is `{ findings: [], … }`; `lint` of the 20-dork corpus from Task 4 is empty.
- [ ] **Step 2: Run** the tests. Expected: FAIL, "Cannot find module './toFields'".
- [ ] **Step 3: Implement** `fields.ts` (move, do not rewrite), `toFields.ts`, `index.ts`; point `ReconBuilder.tsx` at the moved names.
- [ ] **Step 4: Run** the tests, `typecheck`, `build`. Expected: PASS, and the builder renders exactly as before.
- [ ] **Step 5: Commit** `feat(console): load a Google query into the builder's fields without losing anything`.

---

### Task 6: The builder UI

**Files:**
- Create: `ui/src/pages/recon/LintFindings.tsx`
- Modify: `ui/src/pages/recon/ReconBuilder.tsx`, `ui/src/styles` (find the stylesheet with `.dork-output` and add the few classes needed; no new design tokens)

**Interfaces:**
- Consumes: `lint`, `toFields`, `applyFix`, `Finding`, `LoadResult`, `RULES_REVIEWED`, `EMPTY`, `buildQuery` from the relative path `../../lib/dorkLint`.
- Produces: `export function LintFindings({ source, findings, onApplyFix }: { source: string; findings: Finding[]; onApplyFix?: (f: Fix) => void })` — a list: severity + certainty badge, the offending text from `source.slice(span)`, the message, an *Apply fix* button only when `onApplyFix` and `finding.fix` are both present; under it the standing line "No known problem found does not mean the search returns results. Google syntax only. Rules reviewed {RULES_REVIEWED}."

- [ ] **Step 1: Build the panel in `ReconBuilder.tsx`.** A new `Window` "Paste a query" above the form: a textarea (state `pasted`), `LintFindings` for `lint(pasted)` with `onApplyFix` rewriting `pasted` via `applyFix`, and a **Load into builder** button that sets the fields from `toFields(parseQuery(pasted))`, then shows a notice from the `LoadResult`: what was kept as free text (with reasons) and "reordered" when true.
- [ ] **Step 2: Live findings on the built query.** Under `.dork-output`, `LintFindings` with `lint(query)` and **no** `onApplyFix` (read-only; the fix is to change the field).
- [ ] **Step 3: Library Load.** `load(dork)` now parses and loads through `toFields` instead of putting the text into `terms`, and stores `loaded = { source: dork, findings: lint(dork).findings, result }`; a "Found in what you loaded" `Window` shows `LintFindings` for it (read-only, spans into the original dork) and the leftover/reordered notice, until Reset or the next load. Findings are **not** recomputed from the rebuilt query.
- [ ] **Step 4: Verify.** `pnpm --filter atalaia-console run typecheck` and `build` pass. Then run the console client in the Browser pane (`pnpm --filter atalaia-console run dev:client`, started via `preview_start` with a `launch.json` entry; the page needs the BFF only for the catalog and the session, so if it cannot load without them, say so plainly and stop short of claiming it was seen). Paste `site: example.com cache:x intitle:index of or "admin` and check: four findings with the right spans, *Apply fix* joins `site: example.com`, **Load into builder** fills `site` and keeps the rest in `terms` with reasons, and a clean query shows the standing line with no findings. Report exactly what was seen.
- [ ] **Step 5: Commit** `feat(console): lint pasted, built and loaded dorks in the Advanced Dork Builder`.

---

### Task 7: Documentation

**Files:**
- Modify: `docs/recon-monitor.md` (the "Advanced Dork Builder" section), `CLAUDE.md` (one line under `ui/`: the console has vitest tests via `pnpm --filter atalaia-console test`, and the commands block)

**Interfaces:** none.

- [ ] **Step 1: Write** the docs: what the linter flags (the rules that survived the sourcing gate, listed by id with certain/likely), pasting and **Load into builder** (what stays free text, "reordered"), the read-only findings under the built query and after a library Load, "Google syntax only", the reviewed date, and that nothing leaves the browser. Add `pnpm --filter atalaia-console test` to the command list in `CLAUDE.md`.
- [ ] **Step 2: Verify** `node docs/site/build.mjs` succeeds.
- [ ] **Step 3: Commit** `docs(recon): document the dork linter`.

---

### Final: whole-branch verification

- [ ] Run `pnpm --filter atalaia-console test`, `typecheck`, `build`, and root `pnpm test` (with `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54622/postgres`). Expected: all pass.
- [ ] Re-read the spec's Anti-goals against the diff: no rule without a source, no `will return nothing` copy on a `likely` finding, no silent rewriting on load, no network call from `ui/src/lib/dorkLint/`.
