// Readers for each static tool's output (plan N5): pure functions, tested on fixtures.

export interface ToolResult {
  name: string;
  ok: boolean; // false: the tool found something that fails the check
  count: number; // findings
  detail: string; // one phrase for the summary line
  lines: string[]; // up to ten example findings for the log
  skipped?: string; // why it didn't run
}

const SEVERITY_ORDER = ['critical', 'high', 'moderate', 'low', 'info'];

/** `npm audit --json`: counts by severity; high and critical fail. */
export function parseNpmAudit(json: string): ToolResult {
  const parsed = JSON.parse(json) as { metadata?: { vulnerabilities?: Record<string, number> }; vulnerabilities?: Record<string, { severity: string; name: string; fixAvailable?: unknown }>; error?: { summary?: string } };
  if (parsed.error) return { name: 'npm audit', ok: false, count: 0, detail: `the audit failed: ${parsed.error.summary ?? 'unknown'}`, lines: [] };
  const counts = parsed.metadata?.vulnerabilities ?? {};
  const high = (counts.high ?? 0) + (counts.critical ?? 0);
  const parts = SEVERITY_ORDER.filter((severity) => counts[severity]).map((severity) => `${counts[severity]} ${severity}`);
  const lines = Object.values(parsed.vulnerabilities ?? {})
    .filter((entry) => entry.severity === 'high' || entry.severity === 'critical')
    .slice(0, 10).map((entry) => `${entry.severity} ${entry.name}`);
  return { name: 'npm audit', ok: high === 0, count: high, detail: parts.length ? parts.join(', ') : 'none', lines };
}

/** gitleaks' JSON report: an array of findings (redacted). */
export function parseGitleaks(json: string): ToolResult {
  const trimmed = json.trim();
  const findings = (trimmed ? JSON.parse(trimmed) : []) as { RuleID: string; File: string; StartLine: number; Commit?: string }[];
  const lines = findings.slice(0, 10).map((finding) => `${finding.File}:${finding.StartLine} ${finding.RuleID} (${(finding.Commit ?? '').slice(0, 7)})`);
  return { name: 'gitleaks', ok: findings.length === 0, count: findings.length, detail: `${findings.length} leaks`, lines };
}

/** trivy's JSON: vulnerabilities and secrets in an image, high and critical. */
export function parseTrivy(json: string): ToolResult {
  const parsed = JSON.parse(json) as { Results?: { Target: string; Vulnerabilities?: { VulnerabilityID: string; PkgName: string; Severity: string; FixedVersion?: string }[]; Secrets?: unknown[] }[] };
  let critical = 0, high = 0, fixable = 0, secrets = 0;
  const lines: string[] = [];
  for (const result of parsed.Results ?? []) {
    secrets += result.Secrets?.length ?? 0;
    for (const vulnerability of result.Vulnerabilities ?? []) {
      if (vulnerability.Severity === 'CRITICAL') critical++;
      else if (vulnerability.Severity === 'HIGH') high++;
      else continue;
      if (vulnerability.FixedVersion) fixable++;
      if (lines.length < 10) lines.push(`${vulnerability.Severity} ${vulnerability.VulnerabilityID} ${vulnerability.PkgName}${vulnerability.FixedVersion ? ` (fixed in ${vulnerability.FixedVersion})` : ''}`);
    }
  }
  const count = critical + high + secrets;
  return { name: 'trivy', ok: count === 0, count, detail: `${critical} critical, ${high} high (${fixable} with a fix), ${secrets} secrets`, lines };
}

/** cppcheck with `--template={file}:{line}:{severity}:{id}:{message}`. */
export function parseCppcheck(text: string): ToolResult {
  const findings = text.split(/\r?\n/).map((line) => /^(.+?):(\d+):(error|warning|performance|portability|style):([\w.]+):(.*)$/.exec(line)).filter((m): m is RegExpExecArray => m !== null);
  const real = findings.filter((m) => m[3] === 'error' || m[3] === 'warning');
  return { name: 'cppcheck', ok: real.length === 0, count: real.length, detail: `${real.length} errors and warnings`, lines: real.slice(0, 10).map((m) => `${m[1]}:${m[2]} ${m[4]} ${m[5].trim()}`) };
}

/** clang-tidy's `file:line:col: warning: message [check]`; only our own files count. */
export function parseClangTidy(text: string): ToolResult {
  const seen = new Set<string>();
  const findings: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^(\/src\/.+?):(\d+):\d+: (warning|error): (.+) \[([\w.,-]+)\]$/.exec(line);
    if (!match || /\/(out|_deps)\//.test(match[1])) continue;
    const key = `${match[1]}:${match[2]}:${match[5]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push(`${match[1].replace('/src/', '')}:${match[2]} ${match[5]} ${match[4]}`);
  }
  return { name: 'clang-tidy', ok: findings.length === 0, count: findings.length, detail: `${findings.length} warnings`, lines: findings.slice(0, 10) };
}

/** The house-rule checker's lines (`file:line rule-id message (source)`) as counts per rule. */
export function countByRule(output: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const line of output.split(/\r?\n/)) {
    const match = /^\S+:\d+ ([\w.-]+) /.exec(line);
    if (match) counts[match[1]] = (counts[match[1]] ?? 0) + 1;
  }
  return counts;
}

/** Rules whose count grew past the baseline (a rule not in it starts at zero). */
export function overBaseline(counts: Record<string, number>, baseline: Record<string, number>): { rule: string; was: number; now: number }[] {
  return Object.entries(counts).filter(([rule, now]) => now > (baseline[rule] ?? 0)).map(([rule, now]) => ({ rule, was: baseline[rule] ?? 0, now }));
}

/** semgrep's JSON: errors and warnings (info ignored). */
export function parseSemgrep(json: string): ToolResult {
  const parsed = JSON.parse(json) as { results: { check_id: string; path: string; start: { line: number }; extra: { severity: string; message: string } }[] };
  const real = parsed.results.filter((result) => result.extra.severity === 'ERROR' || result.extra.severity === 'WARNING');
  return {
    name: 'semgrep', ok: real.length === 0, count: real.length, detail: `${real.length} findings`,
    lines: real.slice(0, 10).map((result) => `${result.path}:${result.start.line} ${result.check_id.slice(result.check_id.lastIndexOf('.') + 1)}`),
  };
}

export function summaryOf(results: ToolResult[]): string {
  return results.map((result) => result.skipped ? `${result.name} not run (${result.skipped})` : `${result.name} ${result.detail}`).join('; ');
}
