// Runs one gate script with a time limit, in its own process: `node limited.ts <minutes> <script>`.
// A script still running at the limit is stopped with everything it started, and so is its container
// (stopping `docker run` leaves the container going). On 12/14 a copy step retried a locked file for
// eight hours, holding the build queue, and nothing said so. Exits with the script's code, or 124.
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';

const minutes = Number(process.argv[2]) || 120;
const file = process.argv[3];
const windows = process.platform === 'win32';
const child = windows
  ? spawn('cmd.exe', ['/d', '/s', '/c', `"${file}"`], { stdio: 'inherit', windowsHide: true, windowsVerbatimArguments: true })
  : spawn('bash', [file], { stdio: 'inherit', detached: true });

const limit = setTimeout(() => {
  process.stdout.write(`\nSTOPPED: still running after ${minutes} minutes, the limit for one gate. This log's last lines show where.\n`);
  const containers = [...fs.readFileSync(file, 'utf8').matchAll(/^docker run .*?--name (\S+)/gm)].map((m) => m[1]);
  if (containers.length) spawnSync('docker', ['rm', '-f', ...containers], { stdio: 'inherit', windowsHide: true, timeout: 60_000 });
  if (windows) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else if (child.pid) process.kill(-child.pid, 'SIGKILL');
  process.exit(124);
}, minutes * 60_000);

child.on('error', (e) => {
  process.stderr.write(`${e.message}\n`);
  process.exit(127);
});
child.on('exit', (code) => {
  clearTimeout(limit);
  process.exit(code ?? 1);
});
