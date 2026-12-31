// A Windows debug build that crashes opens the C++ runtime's error box and waits for a click. Nobody sees it in a
// gate: on 12/31 the creator app's nightly tests sat on one for two hours, alone in the queue as Windows gates are,
// with four other gates behind them. limited.ts asks here once a minute.
import { spawnSync } from 'node:child_process';

export const CRASH_BOX_TITLE = 'Microsoft Visual C++ Runtime Library';

/** The programs `tasklist /FO CSV /NH` lists. With none it prints a sentence, not a row. */
export function listedPrograms(csv: string): { name: string; pid: number }[] {
  return csv.split(/\r?\n/).map((l) => /^"([^"]+)","(\d+)",/.exec(l)).filter((m) => m !== null).map((m) => ({ name: m[1], pid: Number(m[2]) }));
}

/** Whether `pid` was started by `root`, itself or through others. `parents` is each process's parent. */
export function startedBy(root: number, pid: number, parents: Map<number, number>): boolean {
  const seen = new Set<number>();
  for (let at: number | undefined = pid; at !== undefined && !seen.has(at); at = parents.get(at)) {
    if (at === root) return true;
    seen.add(at);
  }
  return false;
}

const run = (command: string, args: string[]): string => spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000 }).stdout ?? '';

/** The program under `root` that waits on the runtime's error box, or ''. Another program's box isn't this gate's. */
export function crashBoxUnder(root: number, ask = run): string {
  const boxes = listedPrograms(ask('tasklist', ['/FI', `WINDOWTITLE eq ${CRASH_BOX_TITLE}`, '/FO', 'CSV', '/NH']));
  if (!boxes.length) return '';
  const lines = ask('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId),$($_.ParentProcessId)" }']);
  const parents = new Map(lines.split(/\r?\n/).filter((l) => /^\d+,\d+$/.test(l)).map((l) => l.split(',').map(Number) as [number, number]));
  return boxes.find((b) => startedBy(root, b.pid, parents))?.name ?? '';
}
