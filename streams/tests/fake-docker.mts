// A program called `docker` that does nothing but write down its arguments, so a test sees every docker command a
// tool runs, on any system: it's this node, under that name, loading a script that records and ends. (Node takes the
// first argument for a file and gives its whole path, so that one is cut back to its name.)
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';

let folder = '';
function fakeDocker(): string {
  if (folder) return folder;
  folder = mkdtempSync(join(tmpdir(), 'fake-docker-'));
  const program = join(folder, process.platform === 'win32' ? 'docker.exe' : 'docker');
  try { linkSync(process.execPath, program); } catch { copyFileSync(process.execPath, program); }
  writeFileSync(join(folder, 'record.cjs'), "if (/^docker(\\.exe)?$/i.test(require('path').basename(process.argv0))) { require('fs').appendFileSync(process.env.FAKE_DOCKER_LOG, JSON.stringify([require('path').basename(process.argv[1]), ...process.argv.slice(2)]) + '\\n'); process.exit(0); }\n");
  return folder;
}

/** Runs a script (TypeScript, as a module) with the stand-in docker, and gives the docker commands it ran and what it said. */
export async function withFakeDocker(script: string, args: string[], env: Record<string, string> = {}): Promise<{ commands: string[][]; output: string; code: number | null }> {
  const docker = fakeDocker();
  const scratch = mkdtempSync(join(tmpdir(), 'fake-docker-run-'));
  const log = join(scratch, 'log');
  writeFileSync(join(scratch, 'script.mts'), script);
  const all: Record<string, string | undefined> = { ...process.env, ...env, FAKE_DOCKER_LOG: log, NODE_OPTIONS: `--require "${join(docker, 'record.cjs').replace(/\\/g, '/')}"` };
  // Windows spells it Path, and a second spelling would hide the first.
  const key = Object.keys(all).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  all[key] = `${docker}${delimiter}${all[key]}`;
  // Not spawnSync: the servers it asks (withHealth) answer from this process.
  const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', join(scratch, 'script.mts'), ...args], { env: all, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const code = await new Promise<number | null>((done) => { child.on('close', done); });
  const commands = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[]) : [];
  return { commands, output, code };
}

/** Calls `work` with a port where something answers 200 to everything, as a slot's server does to /api/health. */
export async function withHealth<T>(work: (port: number) => Promise<T>, port = 0): Promise<T> {
  const server = createServer((_, response) => { response.end('ok'); });
  // A port in use is a real Mailpit of that slot, which answers as well.
  const up = await new Promise<boolean>((done) => { server.once('error', () => done(false)); server.listen(port, '127.0.0.1', () => done(true)); });
  try { return await work(up ? (server.address() as AddressInfo).port : port); } finally { if (up) { server.closeAllConnections(); server.close(); } }
}

export function moduleUrl(...path: string[]): string {
  return pathToFileURL(join(...path)).href;
}
