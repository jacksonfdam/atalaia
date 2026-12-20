import { OPERATORS, operatorByName } from './operators';
import type { Parsed, Span, Token } from './parse';

/**
 * The linter's rules. Each one is a small function over the parsed query with
 * a one-line `source`: the table or documentation its claim rests on. A rule
 * whose claim cannot be sourced is not added, because a false "this returns
 * nothing" teaches the operator to ignore the linter.
 */

export type Severity = 'error' | 'warn' | 'info';
/** `certain`: the construct is ignored or matches nothing. `likely`: it changes what the query means. */
export type Certainty = 'certain' | 'likely';

/** Replace `source[span]` with `text`. */
export interface Fix {
  label: string;
  span: Span;
  text: string;
}

export interface Finding {
  ruleId: string;
  severity: Severity;
  certainty: Certainty;
  span: Span;
  message: string;
  fix?: Fix;
}

export interface Rule {
  id: string;
  severity: Severity;
  certainty: Certainty;
  source: string;
  check(parsed: Parsed): Finding[];
}

/** When the rules were last checked against Google's behaviour; shown beside the findings. */
export const RULES_REVIEWED = '2026-12';

export function applyFix(source: string, fix: Fix): string {
  return source.slice(0, fix.span.start) + fix.text + source.slice(fix.span.end);
}

/** Build a finding that inherits the rule's severity and certainty. */
export function finding(rule: Rule, span: Span, message: string, fix?: Fix): Finding {
  return { ruleId: rule.id, severity: rule.severity, certainty: rule.certainty, span, message, ...(fix ? { fix } : {}) };
}

type OperatorToken = Extract<Token, { kind: 'operator' }>;
const operators = (p: Parsed): OperatorToken[] => p.tokens.filter((t): t is OperatorToken => t.kind === 'operator');

function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, k) => k);
  for (let i = 1; i <= a.length; i += 1) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = above;
    }
  }
  return prev[b.length];
}

/** The closest working operator within edit distance 2, when exactly one is closest. */
function nearestOperator(name: string): string | null {
  const candidates = OPERATORS.filter(o => o.name && o.status !== 'RETIRED').map(o => o.name as string);
  let best: string | null = null;
  let bestDistance = 3;
  let tie = false;
  for (const c of candidates) {
    const d = editDistance(name, c);
    if (d < bestDistance) {
      best = c;
      bestDistance = d;
      tie = false;
    } else if (d === bestDistance) {
      tie = true;
    }
  }
  return best && !tie ? best : null;
}

const retiredOperator: Rule = {
  id: 'retired-operator',
  severity: 'error',
  certainty: 'certain',
  source: 'Operator table (google-dorks.com/commands, reviewed 2026-10): cache:, link: and +term are RETIRED.',
  check(p) {
    const out: Finding[] = [];
    for (const t of operators(p)) {
      const info = operatorByName(t.name);
      if (info?.status === 'RETIRED') {
        out.push(finding(this, t.span, `\`${info.op}\` no longer works. ${info.meaning}`));
      }
    }
    const plus = OPERATORS.find(o => o.op === '+term');
    for (const t of p.tokens) {
      if (t.kind === 'word' && /^\+[A-Za-z]/.test(t.text)) {
        out.push(finding(this, t.span, `\`+term\` no longer works. ${plus?.meaning ?? ''}`.trim()));
      }
    }
    return out;
  },
};

const degradedOperator: Rule = {
  id: 'degraded-operator',
  severity: 'warn',
  certainty: 'likely',
  source: 'Operator table: info: and related: are DEGRADED (stripped in 2017 / announced for removal in 2023).',
  check(p) {
    const out: Finding[] = [];
    for (const t of operators(p)) {
      const info = operatorByName(t.name);
      if (info?.status === 'DEGRADED') out.push(finding(this, t.span, `\`${info.op}\` is degraded and may do nothing. ${info.meaning}`));
    }
    return out;
  },
};

const unknownOperator: Rule = {
  id: 'unknown-operator',
  severity: 'warn',
  certainty: 'likely',
  source: 'Operator table: any keyword: that is not in it is searched as ordinary text.',
  check(p) {
    const out: Finding[] = [];
    for (const t of operators(p)) {
      if (operatorByName(t.name)) continue;
      const near = nearestOperator(t.name);
      out.push(
        finding(
          this,
          t.span,
          near
            ? `\`${t.name}:\` is not an operator, so it is searched as text. Did you mean \`${near}:\`?`
            : `\`${t.name}:\` is not an operator, so it is searched as text.`,
          near ? { label: `Use ${near}:`, span: t.nameSpan, text: near } : undefined,
        ),
      );
    }
    return out;
  },
};

const allOperatorMixed: Rule = {
  id: 'all-operator-mixed',
  severity: 'warn',
  certainty: 'likely',
  source: 'Operator table: allintitle:/allinurl:/allintext: apply to every following term, so other operators after them are read as terms.',
  check(p) {
    const ops = operators(p);
    const all = ops.filter(t => t.name.startsWith('allin') && operatorByName(t.name));
    if (all.length === 0 || ops.length === all.length) return [];
    return all.map(t => finding(this, t.span, `\`${t.name}:\` applies to every following term, so the other operators in this query do not combine with it. Use the single-term operator instead.`));
  },
};

const spaceAfterColon: Rule = {
  id: 'space-after-colon',
  severity: 'warn',
  certainty: 'likely',
  source: 'Google Search Help (support.google.com/websearch/answer/2466433): no spaces between the operator and the search term; "site: nytimes.com" does not work.',
  check(p) {
    const out: Finding[] = [];
    p.tokens.forEach((t, i) => {
      const next = p.tokens[i + 1];
      if (t.kind !== 'operator' || !t.spaceAfterColon || !operatorByName(t.name) || !next) return;
      if (next.kind !== 'word' && next.kind !== 'phrase') return;
      const joinable = !next.negated;
      out.push(
        finding(
          this,
          { start: t.span.start, end: next.span.end },
          `\`${t.name}:\` followed by a space is read as the word "${t.name}" plus a separate term. Remove the space.`,
          joinable ? { label: 'Remove the space', span: { start: t.nameSpan.end, end: next.span.start }, text: ':' } : undefined,
        ),
      );
    });
    return out;
  },
};

const lowercaseOr: Rule = {
  id: 'lowercase-or',
  severity: 'warn',
  certainty: 'likely',
  source: 'Operator tracker (google-dorks.com/commands): OR must be capitalised; a lowercase "or" is an ordinary word. Not stated on Google\'s own pages.',
  check(p) {
    const out: Finding[] = [];
    for (const t of p.tokens) {
      if (t.kind === 'or' && t.text !== 'OR' && t.text !== '|') {
        out.push(finding(this, t.span, `Lowercase \`${t.text}\` is searched as a word, not as "either". Use \`OR\`.`, { label: 'Use OR', span: t.span, text: 'OR' }));
      }
    }
    return out;
  },
};

/** Words that, right after an unquoted value, almost always belong to a phrase (`intitle:index of`). */
const FUNCTION_WORDS = new Set(['of', 'the', 'in', 'for', 'to', 'and', 'a', 'an', 'on', 'at', 'by', 'with']);
const SINGLE_TERM_OPERATORS = new Set(['intitle', 'inurl', 'intext']);

const unquotedMultiword: Rule = {
  id: 'unquoted-multiword-value',
  severity: 'warn',
  certainty: 'likely',
  source: 'Operator tracker: "Unquoted multi-word values" — `intitle:index of` applies the operator to "index" only. Flagged only before a function word, since `inurl:admin password` is a normal query.',
  check(p) {
    const out: Finding[] = [];
    p.tokens.forEach((t, i) => {
      const next = p.tokens[i + 1];
      if (t.kind !== 'operator' || !SINGLE_TERM_OPERATORS.has(t.name) || t.quoted || t.value === '') return;
      if (!next || next.kind !== 'word' || next.negated || !FUNCTION_WORDS.has(next.text.toLowerCase())) return;
      out.push(
        finding(
          this,
          { start: t.span.start, end: next.span.end },
          `\`${t.name}:\` covers only "${t.value}"; "${next.text}" is searched anywhere. To match the phrase, write \`${t.name}:"${t.value} ${next.text}"\`.`,
        ),
      );
    });
    return out;
  },
};

const DATE_OK = /^\d{4}(?:[-/]\d{2}[-/]\d{2})?$/;
const DATE_LOOSE = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/;

const badDate: Rule = {
  id: 'bad-date',
  severity: 'warn',
  certainty: 'likely',
  source: 'Google Search Help examples: a year, YYYY-MM-DD and YYYY/MM/DD. Other shapes (YYYY-MM, unpadded or dotted dates) are not documented.',
  check(p) {
    const out: Finding[] = [];
    for (const t of p.tokens) {
      if (t.kind !== 'operator' || (t.name !== 'after' && t.name !== 'before') || t.quoted || t.value === '') continue;
      if (DATE_OK.test(t.value)) continue;
      const m = DATE_LOOSE.exec(t.value);
      const valueSpan = { start: t.span.end - t.value.length, end: t.span.end };
      const fixText = m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : undefined;
      out.push(
        finding(
          this,
          t.span,
          `\`${t.name}:${t.value}\` is not a documented date shape. Google documents a year, YYYY-MM-DD and YYYY/MM/DD.`,
          fixText ? { label: `Use ${fixText}`, span: valueSpan, text: fixText } : undefined,
        ),
      );
    }
    return out;
  },
};

const unclosedQuote: Rule = {
  id: 'unclosed-quote',
  severity: 'warn',
  certainty: 'likely',
  source: 'Google Search Help: quotes mark an exact phrase; a quote that never closes cannot form one.',
  check(p) {
    const out: Finding[] = [];
    for (const t of p.tokens) {
      if ((t.kind === 'phrase' || t.kind === 'operator') && t.unclosed) {
        out.push(
          finding(this, t.span, 'This quote never closes, so it cannot match an exact phrase.', {
            label: 'Close the quote',
            span: { start: p.source.length, end: p.source.length },
            text: '"',
          }),
        );
      }
    }
    return out;
  },
};

export const RULES: Rule[] = [
  retiredOperator, degradedOperator, unknownOperator, allOperatorMixed,
  spaceAfterColon, lowercaseOr, unquotedMultiword, badDate, unclosedQuote,
];

export function runRules(parsed: Parsed): Finding[] {
  return RULES.flatMap(rule => rule.check(parsed)).sort(
    (a, b) => a.span.start - b.span.start || a.ruleId.localeCompare(b.ruleId),
  );
}
