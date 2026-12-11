// Slow queries (plan N7, 6b.5): the ten slowest statements from `pg_stat_statements` after a fixed
// workload against a scratch database, compared with the last run's.

export interface Statement { query: string; calls: number; meanMs: number; totalMs: number; rows: number }

/** The SQL that reads them: by mean time, our own database only, without the extension's and psql's own statements. */
export const READ_STATEMENTS = `SELECT calls, round(mean_exec_time::numeric, 3), round(total_exec_time::numeric, 3), rows, regexp_replace(query, '[\\s]+', ' ', 'g')
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND query NOT ILIKE '%pg_stat_statements%' AND query NOT ILIKE 'SET %' AND query NOT ILIKE 'BEGIN%' AND query NOT ILIKE 'COMMIT%' AND query NOT ILIKE 'ROLLBACK%'
  AND calls >= 2
ORDER BY mean_exec_time DESC LIMIT 10`;

export function parseStatements(rows: string[][]): Statement[] {
  return rows.map((row) => ({ calls: Number(row[0]), meanMs: Number(row[1]), totalMs: Number(row[2]), rows: Number(row[3]), query: row.slice(4).join('\t') }));
}

/** A query's identity across runs: literals and parameters removed, so `id = $1` and `id = 7` are one. */
export function fingerprint(query: string): string {
  return query.replace(/\$\d+/g, '?').replace(/'[^']*'/g, '?').replace(/\b\d+\b/g, '?').replace(/\s+/g, ' ').trim().slice(0, 300);
}

export interface Change { query: string; was: number; now: number; percent: number }

/** Statements more than `threshold` slower than last time, and slower by at least `minimumMs` (a millisecond is noise). */
export function slowerThanLast(current: Statement[], last: Statement[], threshold = 0.2, minimumMs = 1): Change[] {
  const before = new Map(last.map((statement) => [fingerprint(statement.query), statement]));
  const changes: Change[] = [];
  for (const statement of current) {
    const old = before.get(fingerprint(statement.query));
    if (!old) continue;
    const grew = statement.meanMs - old.meanMs;
    if (grew >= minimumMs && statement.meanMs > old.meanMs * (1 + threshold)) changes.push({ query: statement.query, was: old.meanMs, now: statement.meanMs, percent: Math.round((statement.meanMs / old.meanMs - 1) * 100) });
  }
  return changes;
}

export function describeStatements(current: Statement[], changes: Change[], hadLast: boolean): string {
  const slowest = current[0];
  const head = `ten slowest queries${slowest ? `, slowest ${slowest.meanMs} ms on average over ${slowest.calls} calls` : ''}`;
  if (!hadLast) return `${head}, no earlier run to compare with (this one is saved)`;
  return changes.length ? `${head}, ${changes.length} more than 20% slower than last run` : `${head}, none slower than last run's by more than 20%`;
}
