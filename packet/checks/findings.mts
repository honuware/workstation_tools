// What every check reports, and how a step says which findings it expects (plan 6b.4).

export type Source = 'layout' | 'axe' | 'layoutlens' | 'errors' | 'speed' | 'phone' | 'slow-phone' | 'email' | 'spelling'
  // 6d.3 and 6d.4: the site-wide checks (inline styles, the theme, studio phrases), the keyboard and
  // screen reader pass, text at 200%, and time zone and language.
  | 'platform' | 'keyboard' | 'text200' | 'locale'
  // 8.5: what the screenshot, frames and words batch requests found, written in by the kernel when the answers come back.
  | 'review';
export type Severity = 'error' | 'warning' | 'info';

export interface Finding {
  source: Source;
  /** layout-checks' kinds (overlap, tap-target, ...), axe's rule id, console-error, server-error, ... */
  kind: string;
  severity: Severity;
  selector?: string;
  detail: string;
  /** The step listed it as expected, so it is shown but doesn't count. */
  expected?: boolean;
}

export type Pattern = string | RegExp;

/**
 * What a step expects, by finding source. A string matches when the finding's text contains
 * it; a RegExp is tested against it. `layout` and `axe` match the kind and the selector too
 * ("tap-target .promo"); the rest match the finding's detail (`GET http://x/api/y 500`).
 */
export interface Expected {
  console?: Pattern[];
  uncaught?: Pattern[];
  requests?: Pattern[];
  slow?: Pattern[];
  layout?: Pattern[];
  axe?: Pattern[];
  layoutlens?: Pattern[];
  phone?: Pattern[];
  email?: Pattern[];
  platform?: Pattern[];
  keyboard?: Pattern[];
  text200?: Pattern[];
  locale?: Pattern[];
}

const EXPECTED_KEY: Record<string, keyof Expected | undefined> = {
  'console-error': 'console',
  'uncaught-exception': 'uncaught',
  'request-failed': 'requests',
  'client-error': 'requests',
  'server-error': 'requests',
  'slow-request': 'slow',
};

function expectedList(finding: Finding, expected: Expected): Pattern[] {
  const byKind = EXPECTED_KEY[finding.kind];
  if (byKind) return expected[byKind] ?? [];
  if (finding.source === 'layout') return expected.layout ?? [];
  if (finding.source === 'axe') return expected.axe ?? [];
  if (finding.source === 'layoutlens') return expected.layoutlens ?? [];
  if (finding.source === 'phone' || finding.source === 'slow-phone') return expected.phone ?? [];
  if (finding.source === 'email') return expected.email ?? [];
  if (finding.source === 'platform') return expected.platform ?? [];
  if (finding.source === 'keyboard') return expected.keyboard ?? [];
  if (finding.source === 'text200') return expected.text200 ?? [];
  if (finding.source === 'locale') return expected.locale ?? [];
  return [];
}

export function matches(pattern: Pattern, text: string): boolean {
  return typeof pattern === 'string' ? text.includes(pattern) : pattern.test(text);
}

/**
 * Marks each finding the step expected. Returns the findings (marked, same order) and the
 * expectations nothing matched: a step that lists an error it didn't get is worth a line too.
 */
export function applyExpected(findings: Finding[], expected: Expected = {}): { findings: Finding[]; unused: string[] } {
  const used = new Set<Pattern>();
  const marked = findings.map((f) => {
    const text = `${f.kind} ${f.selector ?? ''} ${f.detail}`;
    for (const p of expectedList(f, expected)) {
      if (matches(p, text)) { used.add(p); return { ...f, expected: true }; }
    }
    return f;
  });
  const unused: string[] = [];
  for (const [key, list] of Object.entries(expected) as [string, Pattern[] | undefined][]) {
    for (const p of list ?? []) if (!used.has(p)) unused.push(`${key}: ${String(p)}`);
  }
  return { findings: marked, unused };
}

/** The findings that count: not expected, and not just information. */
export function unexpectedFindings(findings: Finding[]): Finding[] {
  return findings.filter((f) => !f.expected && f.severity !== 'info');
}

/** Counts by source, over findings that count ("layout 2, axe 1"). */
export function countBySource(findings: Finding[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of findings) out[f.source] = (out[f.source] ?? 0) + 1;
  return out;
}
