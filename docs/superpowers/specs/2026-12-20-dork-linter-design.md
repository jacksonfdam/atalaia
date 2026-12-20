# Dork linter — design

Status: draft for approval · 2026-12-20 · Scope: the Advanced Dork Builder (console only)

## Intent

Operators paste Google dorks from blog posts, GHDB entries and colleagues. Google accepts almost any
string, so a dork that uses a retired operator, a stray space or a contradiction does not fail: it
**silently returns nothing**, or something other than what was meant, and the operator concludes
"nothing exposed". In a monitor whose job is to say "nothing found", a false "nothing" is the
worst result.

The linter reads a query and says, before it is run, what in it will silently misbehave and how to
fix it. It also **parses the query back into the builder's fields**, so a pasted dork becomes
editable and well-formed instead of living in the free-text box.

Prompted by the review of `kicsiafaszom6-tech/osint-dork-generator` (MIT), which lints dorks.

## Goals

- Flag, with the offending span, a reason and a fix, the constructs that make a query match nothing
  or mean something other than it looks like.
- Parse a pasted query into the builder's fields (`site`, `filetype`, `intitle`, `inurl`, `intext`,
  `exclude`, `after`/`before`, `a OR b`, phrase, terms) and **lose nothing**: whatever has no field
  stays in free text and the result says so.
- One engine, used on three inputs: a pasted query, the builder's own output, and a dork loaded from
  the library (today a loaded dork is dumped unparsed into the `terms` field).
- Stay outbound-free, like the rest of the builder: pure browser code, no API, no database.

## Non-goals

- Predicting whether a query returns results. A clean lint means "no known silent failure", never
  "this will find something". The UI says so.
- Other engines. The active scan can run through Bing or Google CSE, whose operators differ. The
  linter is Google syntax only and is labelled that way.
- Server-side use: linting the catalog at import, or in the active scan. A possible follow-up.
- Blocking anything. Findings advise; Copy and Run on Google always work.

## Anti-goals (a failure even if it works)

- **A rule that cries wolf.** A false "this returns nothing" teaches the operator to ignore the
  linter. A rule ships only if its claim can be sourced (Google's help page, the operator tracker
  already cited in `ReconBuilder.tsx`, or a documented behaviour); a rule that cannot be sourced is
  dropped, not softened.
- **Overclaiming certainty.** Each finding is labelled `certain` (matches nothing / ignored) or
  `likely` (changes meaning). Wording never says "will return nothing" for a `likely` one.
- **Silent rewriting.** Parsing into fields never drops or alters a term without telling the
  operator; auto-fix only does mechanical, meaning-preserving edits, and only on a click.

## Approaches

| | What | Trade-off |
|---|------|-----------|
| A | A "Lint a query" paste box beside the form; findings listed per span | Smallest; pasted dorks stay unparsed |
| B | Make the builder's output editable and lint it live | One surface, but the builder stops being a one-way composer and must reconcile free edits with fields |
| **C (chosen)** | A, plus parsing the pasted query back into the fields, plus linting the builder's own output and library loads | Needs a real tokenizer/parser; in exchange one engine fixes pasting, the library and the output |

Chosen by the operator. The builder stays one-directional (fields → query); parsing is the only way
a query enters the fields, and it is explicit ("Load into builder").

## Design

### Module

`ui/src/lib/dorkLint/` — pure TypeScript, no React, no imports from `src/` (the console is its own
service).

- `operators.ts` — the one operator table. Today `OPERATORS` lives inline in `ReconBuilder.tsx`;
  it moves here so the reference table, the field badges and the rules read the same list
  (registries over lists).
- `parse.ts` — `parseQuery(text): Parsed`. Tokens with spans: bare word, `"phrase"`, `-` prefix,
  `operator:value` (value bare or quoted), `OR` / `|`, `(` `)`. **Never throws**; malformed input is
  represented (an unclosed quote is a token flagged `unclosed`), not rejected.
- `rules.ts` — a registry of rules: `{ id, severity: 'error'|'warn'|'info', certainty:
  'certain'|'likely', source, check(parsed) → Finding[] }`. A finding: `{ ruleId, span, message,
  fix?: { label, replacement } }`.
- `toFields.ts` — `toFields(parsed): { fields, leftover: Token[], reordered: boolean }`.
- `index.ts` — `lint(text)` → `{ findings, parsed }`.

### Candidate rules

Each is subject to the sourcing gate above; the builder drops any it cannot source and records which.

| Rule | Example | Certainty | Fix |
|------|---------|-----------|-----|
| retired operator | `cache:x.com`, `link:x.com`, `+term` | certain | remove; say what replaces it, if anything |
| degraded operator | `info:`, `related:` | likely | note it no longer works as documented |
| space after operator colon | `site: x.com` | likely | join (auto-fix) |
| space after minus | `- draft` | likely | join (auto-fix) |
| lowercase `or` / uppercase `AND` | `a or b` | likely | `OR`; `AND` is not an operator |
| unquoted multi-word value | `intitle:index of` | likely | suggest `intitle:"index of"` (not auto: intent is ambiguous) |
| contradiction | `site:a.com site:b.com`; `site:a.com -site:a.com` | certain | pick one / use `OR` |
| `allin…:` mixed with other operators | `allintitle:x inurl:y` | likely | use the single-term operator |
| malformed value | `after:2020/1/1`, `filetype:.pdf` | likely | normalise (auto-fix) |
| unbalanced quote / parenthesis | `"index of` | likely | close it |
| unknown operator | `intite:admin` | likely | "searched as text"; did-you-mean from the operator table |

### Parsing into fields

Single-occurrence operators with a field map to it. Everything else stays in `terms` **verbatim**,
and the result lists what was kept as free text: repeated operators, groups other than a
two-or-more-item `a OR b` list, `*`, `AROUND(n)`, `allin…:`, `-site:x` and other minus-operators
(the `exclude` field takes plain words only), a lone parenthesis-less alternative, and any value
that does not fit its field (`after:2020/1/1`). A `filetype:` outside the field's list goes to the
free-text `ext` field. *(Settled with the reviewer's questions — my calls.)*

**Loading normalises nothing.** A value goes into a field exactly as written or into `terms`
verbatim; the only edits to a query are the operator's own clicks on *Apply fix*. Loading may
reorder (the builder emits scope first) and the UI says so.

**Findings describe what was loaded.** Linting runs on the original text, and its findings are kept
as a "found in what you loaded" list with spans into that original string, separate from the live
findings on the builder's rebuilt output. So a dork that was repaired by loading it still shows what
was wrong with it, and loading never hides a problem.

**Round-trip.** `toFields(parse(buildQuery(f)))` equals `f` on the *canonical domain*: `terms`
holds plain words (no operators, quotes, `OR` or parentheses), `exclude` holds plain words, and
`anyOf` has zero or at least two items. Outside it the builder's emission is unchanged and the
parser keeps the query's meaning (a single `anyOf` item comes back in `terms`). The property test
generates states in that domain, and the domain is written down in the test.

### UI (`ReconBuilder.tsx`)

- A **Paste a query** panel: textarea, live findings with the span highlighted, an *Apply fix* on
  the mechanical ones (a text replacement in the textarea), and **Load into builder** (fills the
  fields, reports leftovers and reordering).
- Under the built query preview, the live findings on the rebuilt output. **Read-only**: the output
  is derived from the fields, so there is nothing for a fix to write into; the fix is to change the
  field, or to paste the query into the panel.
- A library **Load** (which now parses instead of dumping into `terms`) shows the "found in what you
  loaded" list, also read-only.
- A line under the findings: "No known problem found — that does not mean the search returns
  results." Google syntax only, rules reviewed on a date shown in the panel.

### Testing

- Table-driven: per rule, a query that triggers it and one that must not (the false-positive guard).
- Round-trip property over generated builder states.
- Robustness: `parseQuery` never throws and every span is in bounds, over random and adversarial strings.
- The console has no unit-test runner today. Adding **vitest** as a console dev dependency (same
  toolchain as the Vite build) is the proposal; it is a dev-only dependency and is the one new package,
  **pending the operator's approval**. The fallback is `node:test` through `tsx` (already a root dev
  tool). Either way the generators for the round-trip and never-throws tests are hand-rolled: no
  property-testing library. Tests run with `pnpm --filter atalaia-console test`; wiring it into CI is
  decided in the plan once the existing CI is read.

### Docs

Extend the Advanced Dork Builder section of `docs/recon-monitor.md`: what is linted, certain vs
likely, Google-only, outbound-free, the reviewed-on date.

## Left to the builder

Message wording, panel layout, rule severities where the source is ambiguous, the edit-distance
threshold for did-you-mean, and which candidate rules survive the sourcing gate.

## Rollout

Console-only, no flag, no migration, no API. One release; revert is removing the panel.
