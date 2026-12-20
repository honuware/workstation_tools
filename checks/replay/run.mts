// A finding's replay (plan 8.3, `wst replay`; the repo note's `ky-replay` gate runs this):
//   node checks/replay/run.mts --slot <slot folder> --script <replay .mjs>[|<another>...] [--commit <commit>]
// Builds the slot's programs (at --commit when one is given, then puts the slot back), gives the
// slot a blank stream_* database and starts its server (and `npm run serve:stream` when the script
// uses the slot's ng serve port), runs the script, and prints one line:
//   REPLAY reproduced      the script failed: what it asserts doesn't hold, so the bug is there
//   REPLAY not reproduced  the script passed
// Several scripts run on the one build, each on a fresh database and a fresh server, each after a line
// `REPLAY SCRIPT <path>`: on 12/15 the pilot built the server again for each of 84 replays.
// A site that doesn't compile is a thing to find, so the scripts still run, with nothing on the UI port: one that
// looks for the site itself fails as it should, and one that can't connect is an error (`replayLine`).
// Anything that stops the replay itself (a build that fails, a server that doesn't answer) prints
// `REPLAY error: …` and exits 2, so it is never mistaken for a result.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { closeSync, cpSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { option, TOOLS } from '../shared/slot.mts';

type SlotServer = typeof import('../../streams/slot-server.mts');
type Docker = typeof import('../../dev/docker.mts');
type SlotOf = import('../../streams/slot-server.mts').Slot;

function git(folder: string, ...args: string[]): string {
  return execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' }).trim();
}

/** Where the slot is now, to put it back: its branch, else its commit. */
function position(folder: string): string {
  try {
    return git(folder, 'symbolic-ref', '-q', '--short', 'HEAD');
  } catch {
    return git(folder, 'rev-parse', 'HEAD');
  }
}

async function answers(port: number): Promise<boolean> {
  try { return (await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; }
}

/** Whether ng serve's output says the site doesn't compile: it then listens for a change, and never answers. */
export const doesNotCompile = (output: string): boolean => /Application bundle generation failed/.test(output);

/** Waits for ng serve: the site answers, or its output says it doesn't compile, or the time is up. */
async function waitForSite(port: number, seconds: number, output: string): Promise<'answers' | 'does not compile' | 'nothing'> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (await answers(port)) return 'answers';
    if (doesNotCompile(readFileSync(output, 'utf8'))) return 'does not compile';
    await new Promise((r) => setTimeout(r, 2000));
  }
  return 'nothing';
}

/**
 * Stops what listens on the slot's own UI port. The port is the slot's alone, and the slot is this replay's while it
 * runs, so it can only be a server an earlier session left behind (12/16: one hid VAMP 4's compile error, which blocked it).
 */
export function stopListener(port: number, log: (line: string) => void): void {
  const pids = process.platform === 'win32'
    ? (spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true }).stdout + spawnSync('netstat', ['-ano', '-p', 'TCPv6'], { encoding: 'utf8', windowsHide: true }).stdout)
      .split(/\r?\n/).map((l) => l.trim().split(/\s+/)).filter((c) => c[3] === 'LISTENING' && c[1].endsWith(`:${port}`)).map((c) => Number(c[4]))
    : spawnSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout?.split(/\s+/).map(Number) ?? [];
  for (const pid of new Set(pids.filter((p) => p > 0 && p !== process.pid))) {
    log(`  (stopped a server left on port ${port}, process ${pid})`);
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    else try { process.kill(pid); } catch { /* gone */ }
  }
}

/**
 * Why the replay can't start its own ng serve, or ''. Something already answering on the slot's UI port isn't
 * this build's site, and waiting for the port would take it as ours: on 12/16 a break-it session's patched copy
 * of the UI, left serving on 4220, answered a replay of "the UI does not compile", which read as not reproduced.
 */
export async function uiPortTaken(port: number): Promise<string> {
  return (await answers(port)) ? `REPLAY error: something already answers on port ${port} (a server left running?); it isn't this build's site, so nothing was replayed on it` : '';
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  else try { process.kill(-pid); } catch { /* gone */ }
}

/** Whether the script opens the slot's site: it reads REPLAY_UI_URL, or names the port. Its own fallback may be another slot's. */
export function usesUi(script: string, uiPort: number): boolean {
  return uiPort > 0 && (script.includes('REPLAY_UI_URL') || script.includes(`:${uiPort}`));
}

/**
 * A script's text with that of the scripts it imports from its own folder (`./lib.mjs`), and theirs: a break-it
 * session's helpers often read REPLAY_UI_URL for every script (12/19: a replay importing it from lib.mjs got no
 * ng serve, and ended "ERR_CONNECTION_REFUSED" with no result, twice).
 */
export function withLocalImports(script: string, seen = new Set<string>()): string {
  if (seen.has(script) || !existsSync(script)) return '';
  seen.add(script);
  const text = readFileSync(script, 'utf8');
  const local = [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => join(dirname(script), m[1]));
  return [text, ...local.map((f) => withLocalImports(f, seen))].join('\n');
}

/**
 * The line a finished script gives. A script that couldn't connect, or couldn't load, while the server still
 * answers has shown nothing: an error, not a bug (the pilot, 12/15: 14 of them read as "reproduced" with no
 * site running). One that brought the server down has found something.
 */
export function replayLine(status: number, output: string, serverAnswers: boolean): string {
  if (status === 0) return 'REPLAY not reproduced';
  const why = output.match(/ECONNREFUSED|ERR_CONNECTION_REFUSED|ERR_MODULE_NOT_FOUND|SyntaxError: .*/)?.[0];
  return why && (serverAnswers || !/REFUSED/.test(why)) ? `REPLAY error: the script stopped before it could tell (${why})` : 'REPLAY reproduced';
}

/**
 * A script's text with another slot's database of the same app (`stream_ky_b` run in slot a, whose database is
 * `stream_ky_a`) named as this slot's: the session that wrote it ran in its own slot, and the replay's server uses
 * this one's. Left as it was, its SQL changes a database nobody is serving, and it "reproduces" whatever the code
 * does (12/16: a sign-in 401 on both builds). Other names are left alone.
 */
export function onSlotDatabase(script: string, database: string): string {
  const prefix = database.match(/^(stream_.+_)[a-z]$/)?.[1];
  if (!prefix) return script;
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return script.replace(new RegExp(`\\b${escaped}[a-z]\\b`, 'g'), (name) => name === database ? name : database);
}

/**
 * A script's text with another slot's folder of the same app (`C:/Users/mason/wt/ky/c` run in slot b) named as this
 * slot's, in either kind of slash: a script that makes its test users with the slot's helper falls back to the folder
 * of the slot that wrote it, and then makes them in that slot's database (12/19: VAMP 10's four replays stopped on a
 * foreign key, read as "reproduced", and failed fix-replays on their fixes). Other folders are left alone.
 */
export function onSlotFolder(script: string, folder: string): string {
  const parts = folder.replace(/[\\/]+$/, '').split(/[\\/]+/);
  const own = parts.at(-1) ?? '';
  if (parts.length < 2 || !/^[a-z]$/.test(own)) return script;
  const slash = '(?:/|\\\\{1,2})';
  const parent = parts.slice(0, -1).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(slash);
  return script.replace(new RegExp(`(${parent}${slash})([a-z])(?![\\w.-])`, 'gi'), (_name, start: string) => start + own);
}

/**
 * The script to run: itself, or, when it (or a script it imports from its folder) names another slot's database or
 * folder, a copy of its folder's scripts in a scratch folder with this slot's (so its imports come along); and how to
 * clean that up.
 */
function scriptForSlot(script: string, database: string, folder: string, log: (line: string) => void): { path: string; done: () => void } {
  const mine = (text: string): string => onSlotFolder(onSlotDatabase(text, database), folder);
  const text = withLocalImports(script);
  if (mine(text) === text) return { path: script, done: () => {} };
  const scratch = mkdtempSync(join(tmpdir(), 'wst-replay-'));
  cpSync(dirname(script), scratch, { recursive: true });
  for (const name of readdirSync(scratch).filter((n) => /\.(m?js|mts|ts)$/.test(n))) {
    const file = join(scratch, name);
    writeFileSync(file, mine(readFileSync(file, 'utf8')));
  }
  log(`  (the script names another slot's database or folder: run as a copy on ${database}, ${folder})`);
  return { path: join(scratch, basename(script)), done: () => rmSync(scratch, { recursive: true, force: true }) };
}

/** One script on a fresh database and a fresh server of the build that's there; the line it gives. */
async function replayOne(server: SlotServer, slot: ReturnType<SlotServer['readSlot']>, folder: string, script: string, uiPort: number, log: (line: string) => void): Promise<string> {
  server.stopAll(slot, log);
  server.makeDatabase(slot, log);
  await server.startServer(slot, log);
  if (!(await server.waitForHealth(`http://127.0.0.1:${slot.port}/api/health`))) return "REPLAY error: the slot's server didn't answer";
  const own = scriptForSlot(script, slot.database, folder, log);
  let run: ReturnType<typeof spawnSync>;
  try {
    run = spawnSync(process.execPath, [own.path], {
      cwd: join(folder, 'ui'), stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60_000,
      env: { ...process.env, REPLAY_SERVER_URL: `http://127.0.0.1:${slot.port}`, REPLAY_UI_URL: uiPort ? `http://localhost:${uiPort}` : '', REPLAY_DATABASE: slot.database, REPLAY_SLOT: folder },
    });
  } finally {
    own.done();
  }
  // Its own output is indented: a script that prints a line like ours is never read as a result.
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  log(output.trimEnd().replace(/^/gm, '  '));
  log(`STEP script exit=${run.status ?? 'timeout'}`);
  if (run.status === null) return 'REPLAY error: the script ran past 10 minutes';
  const answers = run.status === 0 || await fetch(`http://127.0.0.1:${slot.port}/api/health`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
  return replayLine(run.status, output, answers);
}

/** The slot's build, as its own build does it: a co-dev slot's volume is configured for the honuware it mounts. */
export function replayBuild<T>(build: (app: SlotOf['app'], folder: string, volume: string, honuware?: string) => T, slot: Pick<SlotOf, 'app' | 'volume' | 'honuware'>, folder: string): T {
  return build(slot.app, folder, slot.volume, slot.honuware);
}

/**
 * Runs the work with the process held open until it settles. Node ends a process whose event loop has nothing
 * left to wait on, with exit code 0 and no output, even while a promise is still pending: on 12/18 every replay of
 * several scripts ended that way while the slot's Mailpit started (a fetch to a port Docker was still opening, with
 * only AbortSignal.timeout's unreferenced timer behind it), printed no REPLAY line, skipped its clean-up, and the
 * gate read exit 0. Held open, the pending wait times out and the replay goes on, or says what stopped it.
 */
export async function keepAlive<T>(work: () => Promise<T>): Promise<T> {
  const hold = setInterval(() => {}, 60_000);
  try { return await work(); } finally { clearInterval(hold); }
}

export async function main(argv: string[]): Promise<number> {
  const folder = option(argv, 'slot');
  const scripts = option(argv, 'script').split('|').filter(Boolean);
  const commit = option(argv, 'commit', '');
  const server = await import(pathToFileURL(join(TOOLS, 'streams', 'slot-server.mts')).href) as SlotServer;
  const { buildCommand, formatCommand } = await import(pathToFileURL(join(TOOLS, 'dev', 'docker.mts')).href) as Docker;
  const log = (line: string): void => console.log(line);
  const gone = scripts.filter((s) => !existsSync(s));
  if (gone.length || !scripts.length) { console.log(`REPLAY error: no script ${gone.join(', ')}`); return 2; }
  const slot = server.readSlot(folder);
  const back = commit ? position(folder) : '';
  let ui: ReturnType<typeof spawn> | null = null;
  const serveLog = join(mkdtempSync(join(tmpdir(), 'wst-serve-')), 'ng-serve.log');
  try {
    if (commit) {
      if (git(folder, 'status', '--porcelain', '--untracked-files=no')) { console.log(`REPLAY error: ${folder} has uncommitted changes; a replay at ${commit} would lose them`); return 2; }
      git(folder, '-c', 'advice.detachedHead=false', 'checkout', '--detach', commit);
      log(`STEP checkout exit=0 (${git(folder, 'rev-parse', '--short', 'HEAD')})`);
    }
    const build = replayBuild(buildCommand, slot, folder);
    log(`> docker ${formatCommand(build.args)}`);
    const built = spawnSync('docker', build.args, { stdio: 'inherit' });
    log(`STEP build exit=${built.status ?? 1}`);
    if (built.status !== 0) { console.log('REPLAY error: the build failed'); return 2; }
    const stream = JSON.parse(readFileSync(join(folder, 'stream.json'), 'utf8').replace(/^\uFEFF/, '')) as { ui?: { port?: number } };
    const uiPort = stream.ui?.port ?? 0;
    if (scripts.some((s) => usesUi(withLocalImports(s), uiPort))) {
      if (await answers(uiPort)) {
        stopListener(uiPort, log);
        await new Promise((r) => setTimeout(r, 2000));
      }
      const taken = await uiPortTaken(uiPort);
      if (taken) { console.log(taken); return 2; }
      const output = openSync(serveLog, 'w');
      ui = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'serve:stream'], { cwd: join(folder, 'ui'), stdio: ['ignore', output, output], shell: process.platform === 'win32', windowsHide: true, detached: process.platform !== 'win32' });
      closeSync(output);
      const site = await waitForSite(uiPort, 240, serveLog);
      if (site === 'nothing') { console.log(`REPLAY error: ng serve didn't answer on ${uiPort}`); return 2; }
      if (site === 'does not compile') log(`  The site doesn't compile on this build, so nothing serves ${uiPort}:\n${(readFileSync(serveLog, 'utf8').match(/^.*\[ERROR\].*$/gm) ?? []).slice(0, 5).join('\n').replace(/^/gm, '  ')}`);
    }
    let code = 0;
    for (const script of scripts) {
      if (scripts.length > 1) console.log(`REPLAY SCRIPT ${script}`);
      let line: string;
      try { line = await replayOne(server, slot, folder, script, uiPort, log); } catch (e) { line = `REPLAY error: ${(e as Error).message.split(/\r?\n/)[0]}`; }
      console.log(line);
      if (line.startsWith('REPLAY error')) code = 2;
    }
    return code;
  } catch (e) {
    console.log(`REPLAY error: ${(e as Error).message.split(/\r?\n/)[0]}`);
    return 2;
  } finally {
    killTree(ui?.pid);
    try { rmSync(dirname(serveLog), { recursive: true, force: true }); } catch { /* still closing */ }
    try { server.stopAll(slot, () => {}); } catch { /* best effort */ }
    if (back) git(folder, '-c', 'advice.detachedHead=false', 'checkout', back.match(/^[0-9a-f]{40}$/) ? '--detach' : '--quiet', back);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let settled = false;
  // Never again an exit 0 with no REPLAY line: whatever ends the process before main has, says so and exits 2.
  process.on('exit', (code) => { if (!settled) { console.log('REPLAY error: the replay ended before it had a result'); process.exitCode = code || 2; } });
  keepAlive(() => main(process.argv.slice(2))).then((code) => { settled = true; process.exitCode = code; }, (e) => { settled = true; console.log(`REPLAY error: ${(e as Error).message.split(/\r?\n/)[0]}`); process.exitCode = 2; });
}
