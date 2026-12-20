/**
 * Where Google stands on each search operator, as one table the builder's
 * reference list, its field badges and the linter's rules all read.
 */
export type OperatorStatus = 'DOCUMENTED' | 'UNDOCUMENTED' | 'UNRELIABLE' | 'DEGRADED' | 'RETIRED';

export interface OperatorInfo {
  op: string;
  /** The bare keyword (`site`), or null for syntax that is not `keyword:`. */
  name: string | null;
  status: OperatorStatus;
  meaning: string;
}

/**
 * Every operator and where Google stands on it, as tracked by
 * google-dorks.com/commands (22 operators, reviewed 2026-10). DOCUMENTED is
 * Google's own help page; UNDOCUMENTED works but may go without notice;
 * UNRELIABLE returns unverified results; DEGRADED is stripped or announced for
 * removal; RETIRED no longer works. The builder only offers fields for operators
 * that still work, and this table says why the others are absent.
 */
export const OPERATORS: readonly OperatorInfo[] = [
  { op: '"phrase"', name: null, status: 'DOCUMENTED', meaning: 'Exact phrase.' },
  { op: 'site:', name: 'site', status: 'DOCUMENTED', meaning: 'Limit to a domain or path. site:*.example.com is an undocumented subdomain wildcard.' },
  { op: '-term', name: null, status: 'DOCUMENTED', meaning: 'Exclude a term.' },
  { op: 'filetype:', name: 'filetype', status: 'DOCUMENTED', meaning: 'Limit to a file extension.' },
  { op: 'before:', name: 'before', status: 'DOCUMENTED', meaning: 'Results updated before a date.' },
  { op: 'after:', name: 'after', status: 'DOCUMENTED', meaning: 'Results updated after a date.' },
  { op: 'intitle:', name: 'intitle', status: 'UNDOCUMENTED', meaning: 'Term in the page title.' },
  { op: 'allintitle:', name: 'allintitle', status: 'UNDOCUMENTED', meaning: 'Every following term in the title.' },
  { op: 'inurl:', name: 'inurl', status: 'UNDOCUMENTED', meaning: 'Term in the URL.' },
  { op: 'allinurl:', name: 'allinurl', status: 'UNDOCUMENTED', meaning: 'Every following term in the URL.' },
  { op: 'intext:', name: 'intext', status: 'UNDOCUMENTED', meaning: 'Term in the body.' },
  { op: 'allintext:', name: 'allintext', status: 'UNDOCUMENTED', meaning: 'Every following term in the body.' },
  { op: 'ext:', name: 'ext', status: 'UNDOCUMENTED', meaning: 'Alias of filetype:.' },
  { op: 'OR  |', name: null, status: 'UNDOCUMENTED', meaning: 'Either term. OR must be capitalised; group with parentheses.' },
  { op: '*', name: null, status: 'UNDOCUMENTED', meaning: 'Wildcard for one word inside a quoted phrase.' },
  { op: '..', name: null, status: 'UNDOCUMENTED', meaning: 'Inclusive numeric range, e.g. 2020..2024.' },
  { op: 'AROUND(n)', name: null, status: 'UNRELIABLE', meaning: 'Proximity search; results are unverified.' },
  { op: 'info:', name: 'info', status: 'DEGRADED', meaning: 'Stripped in 2017.' },
  { op: 'related:', name: 'related', status: 'DEGRADED', meaning: 'Announced for removal in July 2023.' },
  { op: 'cache:', name: 'cache', status: 'RETIRED', meaning: 'Documentation removed September 2024.' },
  { op: 'link:', name: 'link', status: 'RETIRED', meaning: 'Removed; confirmed in 2017.' },
  { op: '+term', name: null, status: 'RETIRED', meaning: 'Removed in 2011; use quotes instead.' },
];

/** Look an operator up by its keyword, case-insensitively (`SITE` finds `site:`). */
export function operatorByName(name: string): OperatorInfo | undefined {
  const lower = name.toLowerCase();
  return OPERATORS.find(o => o.name === lower);
}
