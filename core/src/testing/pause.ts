/**
 * Lets a test file's worker read its messages. A worker that waits on processes with spawnSync reads none meanwhile, and
 * after 60 seconds Vitest gives up on its own progress message (`Timeout calling "onTaskUpdate"`) and fails a run whose
 * tests all passed. breathe.ts calls it after every test; a test that is itself that long calls it between its parts.
 *
 * One turn of the event loop wasn't enough on 12/22, with two app gates beside it: the answer hadn't come yet when the
 * next test began, and all 815 passed in a failed run. The wait is long enough for it to come, the turn after reads it.
 */
export async function letWorkerRead(): Promise<void> {
  await new Promise<void>((resolve) => { setTimeout(resolve, 25); });
  await new Promise<void>((resolve) => { setImmediate(resolve); });
}
