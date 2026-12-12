// The one line a step gets in the Walkthrough section (plan 6b.4), made from the step's check
// results in walkthrough.json. The validator rebuilds it from the same facts, so the wording
// here is the format (workflow\templates\sections\walkthrough.md lists it).
import type { Finding } from './findings.mts';
import type { EmailResult } from './email.mts';

export interface CaptureResult {
  id: string;
  stepKey: string;
  size: string;
  engine: string;
  file: string;
  hash: string;
  baseline: 'new' | 'same' | 'changed';
  seen: { send: boolean; reason: string; earlierFindings: string[] };
  findings: Finding[];
  marked?: string;
  marks?: number;
}

export interface StepChecks {
  captures: CaptureResult[];
  emails: EmailResult[];
  slowPhone: Finding[];
  /** Findings from the live window (what happened while the script clicked), by the step they happened in. */
  live: Finding[];
  /** 6d.3 and 6d.4: inline styles, the theme, studio phrases, keyboard, text at 200%, time zone and language. */
  platform?: Finding[];
  /** Where the step's ARIA snapshot was written, and how it stands against its baseline. */
  aria?: { file: string; baseline: 'new' | 'same' | 'changed' }[];
  /** Expected findings the step listed that never happened. */
  unused: string[];
  contactSheet?: string;
  text?: string;
  frames?: string[];
  line?: string;
}

const SOURCE_ORDER: [string, string][] = [
  ['layout', 'layout'], ['axe', 'axe'], ['layoutlens', 'LayoutLens'], ['errors', 'errors'], ['phone', 'phone'],
  ['slow-phone', 'slow phone'], ['spelling', 'spelling'],
  ['platform', 'platform'], ['keyboard', 'keyboard'], ['text200', 'text at 200%'], ['locale', 'time zone and language'],
  ['review', 'model review'],
];

function distinctKey(f: Finding): string {
  // A slow request is the same one at every width, however many milliseconds it took each time.
  return `${f.source}|${f.kind}|${f.selector ?? ''}|${f.selector ? '' : f.detail.replace(/ \d+ ms$/, '')}`;
}

/** Every finding a step has, from every capture, the live window and the slow phone, each distinct one once. */
export function distinctFindings(checks: StepChecks): Finding[] {
  const all = [...checks.captures.flatMap((c) => c.findings), ...checks.live, ...checks.slowPhone, ...(checks.platform ?? []), ...checks.emails.flatMap((e) => e.findings)];
  const seen = new Map<string, Finding>();
  for (const f of all) if (!seen.has(distinctKey(f))) seen.set(distinctKey(f), f);
  return [...seen.values()];
}

export function stepLine(checks: StepChecks): string {
  const captures = checks.captures;
  const changed = captures.filter((c) => c.baseline === 'changed').length;
  const seen = captures.filter((c) => !c.seen.send).length;
  const parts: string[] = [];
  parts.push(`${captures.length} capture${captures.length === 1 ? '' : 's'}${changed ? `, ${changed} changed` : ''}${seen ? `, ${seen} seen before` : ''}.`);

  const distinct = distinctFindings(checks);
  const counting = distinct.filter((f) => !f.expected && f.severity !== 'info' && f.source !== 'email');
  const groups: string[] = [];
  for (const [source, label] of SOURCE_ORDER) {
    const mine = counting.filter((f) => f.source === source);
    if (!mine.length) continue;
    const kinds = [...new Set(mine.map((f) => f.kind))].slice(0, 4);
    groups.push(`${label} ${mine.length} (${kinds.join(', ')})`);
  }
  parts.push(`Findings: ${groups.length ? groups.join('; ') : 'none'}.`);

  const expected = distinct.filter((f) => f.expected).length;
  if (expected) parts.push(`Expected: ${expected}.`);

  const slow = distinct.filter((f) => f.source === 'speed');
  if (slow.length) {
    parts.push(`Slow requests: ${slow.slice(0, 3).map((f) => f.detail.replace(/ https?:\/\/[^/\s]+/, ' ')).join('; ')}${slow.length > 3 ? '; ...' : ''}.`);
  }

  if (checks.emails.length) {
    const placeholders = checks.emails.reduce((n, e) => n + e.placeholders.length, 0);
    const dead = checks.emails.reduce((n, e) => n + e.links.filter((l) => !l.ok).length, 0);
    parts.push(`Emails: ${checks.emails.length} (${placeholders} placeholder${placeholders === 1 ? '' : 's'}, ${dead} dead link${dead === 1 ? '' : 's'}).`);
  }
  return `Checks: ${parts.join(' ')}`;
}
