// A finding's replay in the toy repo (its note's `toy-replay` gate; `wst replay` runs it):
//   node replay.mjs --slot <slot folder> --script <replay .mjs> [--commit <commit>]
// The toy has no server or database, so a replay is: the slot at --commit (then put back), its page
// served on the slot's port (stream.json's ui.port), the script, and one line:
//   REPLAY reproduced      the script failed: what it asserts doesn't hold, so the bug is there
//   REPLAY not reproduced  the script passed
// Anything that stops the replay itself prints `REPLAY error: …` and exits 2.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';

const option = (name, fallback = '') => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
};
const git = (folder, ...args) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' }).trim();

async function main() {
  const folder = option('slot');
  const script = option('script');
  const commit = option('commit');
  if (!existsSync(script)) return console.log(`REPLAY error: no script ${script}`), 2;
  const streamFile = join(folder, 'stream.json');
  const port = existsSync(streamFile) ? JSON.parse(readFileSync(streamFile, 'utf8').replace(/^﻿/, '')).ui?.port : 0;
  if (!port) return console.log(`REPLAY error: ${streamFile} has no ui.port`), 2;
  let back = '';
  if (commit) {
    if (git(folder, 'status', '--porcelain', '--untracked-files=no')) return console.log(`REPLAY error: ${folder} has uncommitted changes`), 2;
    try { back = git(folder, 'symbolic-ref', '-q', '--short', 'HEAD'); } catch { back = git(folder, 'rev-parse', 'HEAD'); }
    git(folder, '-c', 'advice.detachedHead=false', 'checkout', '--detach', commit);
  }
  const page = spawn(process.execPath, [join(folder, 'serve.mjs')], { cwd: folder, stdio: 'ignore', windowsHide: true });
  try {
    let up = false;
    for (let i = 0; i < 30 && !up; i++) {
      try { up = (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) })).ok; } catch { await new Promise((r) => setTimeout(r, 500)); }
    }
    if (!up) return console.log(`REPLAY error: the page didn't answer on ${port}`), 2;
    // Run from inside the slot, so the script's `import 'playwright'` finds the slot's node_modules.
    const inSlot = join(folder, `.replay-${basename(script)}`);
    copyFileSync(script, inSlot);
    const run = spawnSync(process.execPath, [inSlot], { cwd: folder, stdio: 'inherit', timeout: 5 * 60_000, env: { ...process.env, REPLAY_UI_URL: `http://localhost:${port}`, REPLAY_SERVER_URL: '' } });
    rmSync(inSlot, { force: true });
    console.log(`STEP script exit=${run.status ?? 'timeout'}`);
    if (run.status === null) return console.log('REPLAY error: the script ran past 5 minutes'), 2;
    console.log(run.status === 0 ? 'REPLAY not reproduced' : 'REPLAY reproduced');
    return 0;
  } finally {
    page.kill();
    if (back) git(folder, '-c', 'advice.detachedHead=false', 'checkout', /^[0-9a-f]{40}$/.test(back) ? '--detach' : '--quiet', back);
  }
}

main().then((code) => { process.exitCode = code; });
