// A gate's log, read: the test counts, the steps and the library's source, and the one result line
// (8.3; ported from the PowerShell queue). The patterns are a repo
// note's `### Count patterns` yaml (`## Gates`); a note without one uses DEFAULT_PATTERNS, the
// same text. Which group of each pattern means what is fixed here, by the pattern's name.

export type Patterns = Record<string, string>;

/** What a repo note without a pattern of its own gets. */
export const DEFAULT_PATTERNS: Patterns = {
  ansi: '\\x1b\\[[0-9;?]*[A-Za-z]',
  gtest_total: '(?m)^\\[==========\\] (\\d+) tests? from \\d+ test (?:suites?|cases?) ran',
  gtest_passed: '(?m)^\\[  PASSED  \\] (\\d+) tests?\\.',
  gtest_failed: '(?m)^\\[  FAILED  \\] (\\d+) tests?, listed below',
  gtest_skipped: '(?m)^\\[  SKIPPED \\] (\\d+) tests?,',
  gtest_failed_names: '(?m)^\\[  FAILED  \\] ([A-Za-z_][\\w/.]*)(?:, where .*)?\\r?$',
  gtest_failed_lines: '\\[  FAILED  \\] ([A-Za-z_][\\w/.]*)(?:, where .*)? \\(\\d+ ms\\)',
  karma_total: 'TOTAL: (?:(\\d+) FAILED, )?(\\d+) SUCCESS',
  karma_executed: 'Executed (\\d+) of (\\d+)(?: \\((\\d+) FAILED\\))?(?: \\(skipped (\\d+)\\))?',
  karma_failed_names: '(?m)^\\S.*?\\) (.+?) FAILED\\r?$',
  vitest: '(?m)^\\s*Tests\\s+(?:(\\d+) failed \\| )?(\\d+) passed(?: \\| (\\d+) skipped)? \\((\\d+)\\)',
  night: '(?m)^NIGHT (passed|failed): (.+?)\\r?$',
  step: '(?m)^STEP (\\S+) (exit=(-?\\d+)|skipped (.*?))\\r?$',
};

/**
 * The lines that say which commit of its library an app was built with, and what the result line calls the library
 * (its note's `library_label`): `<LABEL> pinned <commit>` or `<LABEL> local <folder>`, else the build's own
 * `<label> : pinned SHA`. A note's yaml may name each after the label (`<label>`, `<label>_fallback_pinned`).
 */
export function libraryPatterns(label: string, note: Patterns = {}): Patterns {
  if (!label) return {};
  const l = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    library_label: label,
    library: note[label] ?? `(?m)^${l.toUpperCase()} (pinned \\w+|local .+?)\\r?$`,
    library_fallback_pinned: note[`${label}_fallback_pinned`] ?? `${l} : pinned SHA`,
    library_fallback_local: note[`${label}_fallback_local`] ?? `${l} : .*local override`,
  };
}

/** The note's yaml: `name: 'pattern'  # comment` lines (single quotes, '' for one); other lines are comments. */
export function parsePatterns(yaml: string): Patterns {
  const out: Patterns = {};
  for (const line of yaml.split(/\r?\n/)) {
    const m = line.match(/^([a-z_]+):\s*'((?:[^']|'')*)'/);
    if (m) out[m[1]] = m[2].replace(/''/g, "'");
  }
  return out;
}

/** .NET's leading (?m) becomes JavaScript's m flag; every pattern is global, to find each match. */
export function toRegExp(pattern: string): RegExp {
  let p = pattern;
  let flags = 'g';
  const lead = p.match(/^\(\?([a-z]+)\)/);
  if (lead) {
    p = p.slice(lead[0].length);
    for (const f of lead[1]) if ('ims'.includes(f) && !flags.includes(f)) flags += f;
  }
  return new RegExp(p, flags);
}

function all(text: string, pattern: string | undefined): RegExpExecArray[] {
  if (!pattern) return [];
  return [...text.matchAll(toRegExp(pattern))];
}

function last(text: string, pattern: string | undefined): RegExpExecArray | null {
  const found = all(text, pattern);
  return found.length ? found[found.length - 1] : null;
}

export interface Step { name: string; exit: number | null; skipped: string | null }

export interface GateSummary {
  kind: 'gtest' | 'karma' | 'vitest' | 'night' | null;
  total: number | null;
  passed: number | null;
  failed: number;
  skipped: number;
  failedTests: string[];
  steps: Step[];
  /** Which commit or folder of its library the app was built with (`pinned a3fd7ef`, `local <folder>`), and the library's name. */
  library: string | null;
  libraryLabel: string;
  stopped: number | null;
  night: string | null;
}

const unique = (xs: string[]): string[] => [...new Set(xs)];

export function readGateLog(raw: string, notePatterns: Patterns = {}): GateSummary {
  const p = { ...DEFAULT_PATTERNS, ...notePatterns };
  const t = raw.replace(toRegExp(p.ansi), '');
  const r: GateSummary = { kind: null, total: null, passed: null, failed: 0, skipped: 0, failedTests: [], steps: [], library: null, libraryLabel: p.library_label ?? '', stopped: null, night: null };
  const gtest = last(t, p.gtest_total);
  const karmaTotal = last(t, p.karma_total);
  const karmaRun = last(t, p.karma_executed);
  const vitest = last(t, p.vitest);
  const night = last(t, p.night);
  const n = (s: string | undefined): number => Number(s);

  if (night) {
    r.kind = 'night';
    r.night = night[2];
    r.total = 1;
    r.passed = night[1] === 'passed' ? 1 : 0;
    r.failed = night[1] === 'failed' ? 1 : 0;
  } else if (gtest) {
    r.kind = 'gtest';
    r.total = n(gtest[1]);
    const passed = last(t, p.gtest_passed);
    const failed = last(t, p.gtest_failed);
    const skipped = last(t, p.gtest_skipped);
    r.passed = passed ? n(passed[1]) : 0;
    if (failed) r.failed = n(failed[1]);
    if (skipped) r.skipped = n(skipped[1]);
    r.failedTests = unique(all(t, p.gtest_failed_names).map((m) => m[1]));
    // --gtest_brief=1 ends without the "listed below" list: each failure is only on its own line, with its time (12/25).
    if (!failed && r.passed < r.total) {
      r.failedTests = unique(all(t, p.gtest_failed_lines).map((m) => m[1]));
      r.failed = r.failedTests.length;
    }
  } else if (karmaTotal) {
    r.kind = 'karma';
    r.failed = karmaTotal[1] !== undefined ? n(karmaTotal[1]) : 0;
    r.passed = n(karmaTotal[2]);
    r.total = r.passed + r.failed;
    if (karmaRun?.[4] !== undefined) r.skipped = n(karmaRun[4]);
  } else if (karmaRun) {
    r.kind = 'karma';
    r.total = n(karmaRun[2]);
    r.failed = karmaRun[3] !== undefined ? n(karmaRun[3]) : 0;
    if (karmaRun[4] !== undefined) r.skipped = n(karmaRun[4]);
    const executed = n(karmaRun[1]);
    r.passed = executed - r.failed;
    // Karma stopped part-way (a crash, or the browser died): what never ran counts as failed.
    if (executed + r.skipped < r.total) {
      r.failed += r.total - executed - r.skipped;
      r.stopped = executed;
    }
  } else if (vitest) {
    r.kind = 'vitest';
    r.failed = vitest[1] !== undefined ? n(vitest[1]) : 0;
    r.passed = n(vitest[2]);
    if (vitest[3] !== undefined) r.skipped = n(vitest[3]);
    r.total = n(vitest[4]);
  }
  if (r.kind === 'karma') r.failedTests = unique(all(t, p.karma_failed_names).map((m) => m[1].trim()).filter((s) => !s.startsWith('Executed ')));

  for (const m of all(t, p.step)) {
    r.steps.push(m[3] !== undefined ? { name: m[1], exit: n(m[3]), skipped: null } : { name: m[1], exit: null, skipped: m[4] });
  }
  const source = last(t, p.library);
  if (source) r.library = source[1];
  else if (p.library_fallback_pinned && toRegExp(p.library_fallback_pinned).test(t)) r.library = 'pinned';
  else if (p.library_fallback_local && toRegExp(p.library_fallback_local).test(t)) r.library = 'local';
  return r;
}

/** One line: "<label> (<library>): <counts>[; <steps>]", FAILED before the counts when anything failed. */
export function formatGateResult(label: string, s: GateSummary, exitCode = 0): string {
  let name = label;
  if (s.library) name += ` (${s.library.startsWith('local') ? `local ${s.libraryLabel}` : s.library})`;
  if (s.kind === 'night') {
    // The check's own summary is the whole line; a non-zero exit with a "passed" summary still fails.
    const failed = s.failed > 0 || exitCode !== 0;
    return `${name}: ${failed ? 'FAILED: ' : ''}${s.night}${exitCode !== 0 && s.failed === 0 ? `; exit code ${exitCode}` : ''}`;
  }
  const parts: string[] = [];
  let failed = false;
  if (s.total === null) {
    parts.push('no test count in the log');
    failed = true;
  } else if (s.stopped !== null) {
    parts.push(`stopped after ${s.stopped} of ${s.total}`);
    failed = true;
  } else if (s.failed > 0) {
    const shown = s.failedTests.slice(0, 3);
    const more = s.failedTests.length - shown.length;
    parts.push(`${s.failed} of ${s.total} failed${shown.length ? ` (${shown.join(', ')}${more > 0 ? `, ${more} more` : ''})` : ''}`);
    failed = true;
  } else {
    parts.push(`${s.passed} passed`);
  }
  if (s.skipped > 0) parts[0] += `, ${s.skipped} skipped`;
  const stepFailures = s.steps.filter((x) => x.exit !== null && x.exit !== 0 && x.name !== 'tests');
  if (stepFailures.length) {
    parts.push(stepFailures.map((x) => `${x.name} failed`).join(', '));
    failed = true;
  }
  const skippedSteps = s.steps.filter((x) => x.skipped);
  if (skippedSteps.length) parts.push(skippedSteps.map((x) => `${x.name} not built (${x.skipped})`).join(', '));
  if (exitCode !== 0 && !failed) {
    parts.push(`exit code ${exitCode}`);
    failed = true;
  }
  return `${name}: ${failed ? 'FAILED: ' : ''}${parts.join('; ')}`;
}
