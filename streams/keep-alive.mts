// Holds a command open until its work has a result. Node ends a process whose event loop has nothing left to
// wait on, with exit code 0 and no output, even while a promise is still pending: a fetch to a port Docker is
// still opening has only AbortSignal.timeout's unreferenced timer behind it. On 12/18 every replay ended that
// way while the slot's Mailpit started, and on 12/17 so did the slot server's start (no server, no message).
// A top-level await ends the same way, with exit 13 and a warning that `--no-warnings` hides.

/** Runs the work with the process held open until it settles. */
export async function keepAlive<T>(work: () => Promise<T>): Promise<T> {
  const hold = setInterval(() => {}, 60_000);
  try { return await work(); } finally { clearInterval(hold); }
}

/**
 * Runs a command's main to its exit code, held open. Whatever ends the process before main has (a wait Node gave up
 * on) says so and exits 2, never 0 with nothing said; a main that throws says why and exits `failCode` (1, or 2 for the replay).
 * `say` is where the words go (the replay's go to stdout, as its verdict does).
 */
export function runToTheEnd(main: () => Promise<number>, say: (line: string) => void = (line) => console.error(line), who = 'The command', failCode = 1): void {
  let settled = false;
  process.on('exit', (code) => {
    if (settled) return;
    say(`${who} ended before it had a result`);
    process.exitCode = code || 2;
  });
  keepAlive(main).then(
    (code) => { settled = true; process.exitCode = code; },
    (error) => { settled = true; say((error as Error).message); process.exitCode = failCode; },
  );
}
