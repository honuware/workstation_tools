// Runs one gate script with a time limit, in its own process: `node limited.ts <minutes> <script>`.
// A script still running at the limit is stopped with everything it started, and so is its container
// (stopping `docker run` leaves the container going). On 12/14 a copy step retried a locked file for
// eight hours, holding the build queue, and nothing said so. Exits with the script's code, or 124; 123 when a program
// of the script crashed and waited on Windows' error box (crash-box.ts).
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { crashBoxUnder } from './crash-box.ts';

const minutes = Number(process.argv[2]) || 120;
const file = process.argv[3];
const windows = process.platform === 'win32';
// A .sh script runs in bash even on Windows (a cloud slot's gate in the tests, where the host is played here):
// WST_BASH names one that works there (Git's; System32's bash is WSL's, which may have no distribution). Git's bash
// can't write to the log opened for appending, so there its output comes through here.
const child = windows && !file.endsWith('.sh')
  ? spawn('cmd.exe', ['/d', '/s', '/c', `"${file}"`], { stdio: 'inherit', windowsHide: true, windowsVerbatimArguments: true })
  : spawn(process.env.WST_BASH || 'bash', [file], { stdio: windows ? ['ignore', 'pipe', 'pipe'] : 'inherit', detached: !windows, windowsHide: true });
child.stdout?.pipe(process.stdout);
child.stderr?.pipe(process.stderr);

const stop = (why: string, code: number): void => {
  process.stdout.write(`\nSTOPPED: ${why}. This log's last lines show where.\n`);
  const containers = [...fs.readFileSync(file, 'utf8').matchAll(/^docker run .*?--name (\S+)/gm)].map((m) => m[1]);
  if (containers.length) spawnSync('docker', ['rm', '-f', ...containers], { stdio: 'inherit', windowsHide: true, timeout: 60_000 });
  if (windows) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else if (child.pid) process.kill(-child.pid, 'SIGKILL');
  process.exit(code);
};
const limit = setTimeout(() => stop(`still running after ${minutes} minutes, the limit for one gate`, 124), minutes * 60_000);
const boxes = windows ? setInterval(() => {
  const crashed = child.pid ? crashBoxUnder(child.pid) : '';
  if (crashed) stop(`${crashed} crashed, and waited on Windows' error box`, 123);
}, 60_000) : undefined;

child.on('error', (e) => {
  process.stderr.write(`${e.message}\n`);
  process.exit(127);
});
child.on('close', (code) => {
  clearTimeout(limit);
  clearInterval(boxes);
  process.exit(code ?? 1);
});
