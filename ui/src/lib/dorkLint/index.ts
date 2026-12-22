import { parseQuery, type Parsed } from './parse';
import { runRules, type Finding } from './rules';

export interface LintResult {
  findings: Finding[];
  parsed: Parsed;
}

/** Lint a Google query. Never throws, whatever the text. */
export function lint(text: string): LintResult {
  const parsed = parseQuery(text);
  return { findings: runRules(parsed), parsed };
}

export { buildQuery, EMPTY, FILETYPES } from './fields';
export type { FieldState } from './fields';
export { applyFix, RULES_REVIEWED } from './rules';
export type { Finding, Fix } from './rules';
export { OPERATORS } from './operators';
export { parseQuery } from './parse';
export { toFields } from './toFields';
export type { LoadResult } from './toFields';
