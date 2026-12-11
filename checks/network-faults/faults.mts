// Judging one request made while the database link was faulty (plan D19.2.4, 6d.2). A clean refusal
// (a 5xx, or a timeout the client chose) is acceptable under a fault; what is not: a server that does
// not come back, a "success" that left nothing in the database, a request still hanging long after the
// fault, or data that breaks an invariant.

export interface Outcome {
  scenario: string;
  action: string;
  /** HTTP status, or 0 when the client gave up waiting. */
  status: number;
  seconds: number;
  /** The server answered /api/health within the wait after the fault was cleared. */
  recovered: boolean;
  /** The database holds what a 200 promised (the booking or the payment). Unknown when the request did not answer 200. */
  savedWhatItSaid: boolean | undefined;
  violations: string[];
  /** The same request made again once the fault was cleared answered 200 or a clean 4xx (not a 5xx). */
  retryClean: boolean;
}

export function judge(outcome: Outcome, hangSeconds: number): string[] {
  const problems: string[] = [];
  const where = `${outcome.action} during "${outcome.scenario}"`;
  if (!outcome.recovered) problems.push(`${where}: the server did not answer /api/health after the fault was cleared`);
  if (outcome.status === 0 && outcome.seconds >= hangSeconds) problems.push(`${where}: no answer in ${hangSeconds} seconds (the request hangs rather than failing)`);
  if (outcome.status === 401) problems.push(`${where}: answered 401 (sign in) to a signed-in member, so a database outage looks like being signed out`);
  if (outcome.status === 200 && outcome.savedWhatItSaid === false) problems.push(`${where}: answered 200 but the database holds nothing for it`);
  if (!outcome.retryClean) problems.push(`${where}: the same request after the fault answered a server error`);
  for (const violation of outcome.violations) problems.push(`${where}: data health: ${violation}`);
  return problems;
}

export function describeFaults(outcomes: Outcome[], problems: string[]): string {
  const scenarios = new Set(outcomes.map((outcome) => outcome.scenario)).size;
  return `${outcomes.length} requests under ${scenarios} faults, ${problems.length} problems` + (problems.length ? `: ${problems[0]}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ''}` : '');
}
