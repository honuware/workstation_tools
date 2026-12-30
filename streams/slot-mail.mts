// Mailpit for each slot (plan 6b.3, D1, D18): a container that catches every email the slot's
// walkthrough server sends, so the kit can read them from its API instead of anything leaving
// the machine.
//
// The slot's ports follow D1's table: SMTP 21025 + 100 per slot (a: 21125, b: 21225) and the web
// page and API 28025 + 100 per slot (a: 28125, b: 28225). Your own checkout (slot 0) has none:
// your mail goes out as today. Both ports listen on 127.0.0.1 only.
// They were 1125 and 8125 until 12/11: this machine's dynamic port range is 1024 to 15000, and
// Hyper-V reserves blocks of 100 from it at boot, which took both. Ports from 15001 to 49151
// are outside both that range and Windows' default one (49152 up).
//
// The mail helper (honuware util/mail, mailio) is set to `login` and Mailpit is started to accept
// any login, over TLS from the first byte with a certificate it makes itself (MP_SMTP_REQUIRE_TLS):
// mailio's `smtps` opens the connection that way and doesn't check the certificate. A Mailpit
// without TLS answered it "500 Syntax error", and no email arrived (12/17, VAMP 1's signed copy).
// The database's mail secrets are then pointed at it (the placeholder password is what lets
// the server start: it refuses an empty one).
//
//   node --experimental-strip-types streams/slot-mail.mts start   <slot folder>
//   node --experimental-strip-types streams/slot-mail.mts stop    <slot folder>
//   node --experimental-strip-types streams/slot-mail.mts secrets <slot folder> <server program>
//   node --experimental-strip-types streams/slot-mail.mts ports   <slot folder>
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HeavyJobs } from '../dev/apps.mts';
import { runToTheEnd } from './keep-alive.mts';
import { testDatabase } from '../core/src/owner.ts';
import { requirePack } from '../core/src/packs.ts';

export const MAILPIT_IMAGE = 'axllent/mailpit:v1.34.1';
// This machine's slots and merge slot come first (a to e for knottyyoga); the cloud slots' follow (f to m, in
// Hosts\cloud-<n>.md), whose walkthroughs run there.
export const SLOT_LETTERS = 'abcdefghijklmnopqrstuvwxyz';
export const MAIL_HOST = '127.0.0.1';
export const SMTP_BASE = 21025;
export const WEB_BASE = 28025;
export const PLACEHOLDER_MAIL_PASSWORD = 'scratch-not-a-real-password';

export interface MailPorts { smtp: number; web: number }

/** A slot letter's Mailpit ports (D1). Throws for anything but a to z: your own checkout has no Mailpit. */
export function mailPorts(slot: string): MailPorts {
  const index = SLOT_LETTERS.indexOf(slot);
  if (slot.length !== 1 || index < 0) throw new Error(`A slot is a letter a to z, not '${slot}'.`);
  return { smtp: SMTP_BASE + 100 * (index + 1), web: WEB_BASE + 100 * (index + 1) };
}

export function containerName(slot: string): string {
  return `mailpit-${slot}`;
}

/** The Docker network the slot's server container is on (6e.3): Mailpit joins it, so the server reaches it as `mailpit-<slot>:1025`. */
export const mailNetwork = (): string => testDatabase().network;
export const MAIL_CONTAINER_SMTP = 1025;

/** docker's arguments to start a slot's Mailpit: ports on 127.0.0.1 only, any login accepted, TLS from the first byte; no volume, so its mail goes with it. */
export function runArguments(slot: string): string[] {
  const { smtp, web } = mailPorts(slot);
  return [
    'run', '-d', '--name', containerName(slot), '--network', mailNetwork(),
    '-p', `${MAIL_HOST}:${smtp}:1025`, '-p', `${MAIL_HOST}:${web}:8025`,
    '-e', 'MP_SMTP_AUTH_ACCEPT_ANY=1', '-e', 'MP_SMTP_REQUIRE_TLS=1',
    '-e', `MP_SMTP_TLS_CERT=sans:${containerName(slot)}`, '-e', `MP_SMTP_TLS_KEY=sans:${containerName(slot)}`, '-e', 'MP_MAX_MESSAGES=500',
    MAILPIT_IMAGE,
  ];
}

/** The config_secrets the walkthrough database gets so the server's mail goes to Mailpit. */
export function mailSecrets(slot: string): Record<string, string> {
  const { smtp } = mailPorts(slot);
  return {
    mail_server_name: MAIL_HOST,
    mail_server_port: String(smtp),
    mail_server_method: 'login',
    mail_smtp_username: '',
    mail_app_password: PLACEHOLDER_MAIL_PASSWORD,
  };
}

/** The same, for a server running in a container on that network (6e.3): Mailpit by its container name and its own port. */
export function containerMailSecrets(slot: string): Record<string, string> {
  return { ...mailSecrets(slot), mail_server_name: containerName(slot), mail_server_port: String(MAIL_CONTAINER_SMTP) };
}

export interface StreamFile { slot: string; env?: Record<string, string>; repo?: string; server?: { port?: number }; heavyJobs?: HeavyJobs }

export function readStreamFile(folder: string): StreamFile {
  const path = join(folder, 'stream.json');
  if (!existsSync(path)) throw new Error(`No stream.json in ${folder}: not a slot's worktree.`);
  return JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, ''));
}

/** The test helper program beside the server (its build folder's src\test_helper\*_test_helper.exe). */
export function findTestHelper(serverProgram: string): string {
  const folder = join(dirname(serverProgram), 'src', 'test_helper');
  const found = existsSync(folder) ? readdirSync(folder).filter((f) => /_test_helper(\.exe)?$/.test(f)) : [];
  if (!found.length) throw new Error(`No *_test_helper program in ${folder}: build it (the gate's last steps do).`);
  return join(folder, found[0]);
}

export function setSecretArguments(key: string, value: string): string[] {
  return ['--command=set_secret', `--key=${key}`, `--value=${value}`];
}

function docker(args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8' });
}

export async function startMailpit(slot: string, log: (line: string) => void = console.log): Promise<MailPorts> {
  const ports = mailPorts(slot);
  try { docker(['rm', '-f', containerName(slot)]); } catch { /* none was running */ }
  docker(runArguments(slot));
  const url = `http://${MAIL_HOST}:${ports.web}/livez`;
  if (await waitForLive(url)) { log(`Mailpit ${containerName(slot)}: mail in at ${MAIL_HOST}:${ports.smtp}, web page and API at http://${MAIL_HOST}:${ports.web}`); return ports; }
  throw new Error(`${containerName(slot)} didn't answer at ${url} within 30 seconds.`);
}

/**
 * Waits for Mailpit's /livez to answer, up to `attempts` tries. Every wait here is a timer that keeps the process alive
 * (not AbortSignal.timeout, whose timer doesn't): a fetch to a port Docker has opened and nothing serves yet left a
 * caller with nothing to wait on, and Node ended it with a promise still pending (the nightly Windows run, 12/19 and 12/20,
 * in the test that starts a real Mailpit; the CLI had been held open by runToTheEnd, a caller of this function had not).
 */
export async function waitForLive(url: string, attempts = 60, pauseMs = 500, timeoutMs = 3000): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try { if ((await fetch(url, { signal: abort.signal })).ok) return true; } catch { /* not up yet */ } finally { clearTimeout(timer); }
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  return false;
}

export function stopMailpit(slot: string, log: (line: string) => void = console.log): void {
  try { docker(['rm', '-f', containerName(slot)]); log(`Stopped ${containerName(slot)}.`); } catch { log(`${containerName(slot)} wasn't running.`); }
}

/** Points the slot's database at its Mailpit, through the app's test helper (the same path an operator uses). */
export function configureMailSecrets(folder: string, serverProgram: string, log: (line: string) => void = console.log): void {
  const stream = readStreamFile(folder);
  const helper = findTestHelper(serverProgram);
  for (const [key, value] of Object.entries(mailSecrets(stream.slot))) {
    execFileSync(helper, setSecretArguments(key, value), { cwd: dirname(helper), env: { ...process.env, ...(stream.env ?? {}) }, stdio: 'pipe' });
  }
  log(`Mail secrets in ${stream.env?.HONUWARE_DB_NAME ?? 'the slot\'s database'} point at ${MAIL_HOST}:${mailPorts(stream.slot).smtp}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runToTheEnd(() => cli(process.argv.slice(2)), undefined, 'slot-mail');
}

/** The command line: returns the exit code, so runToTheEnd can hold the process open until it has one. */
export async function cli(argv: string[]): Promise<number> {
  const [command, folder, program] = argv;
  if (!command || !folder) { console.error('Usage: slot-mail.mts start|stop|ports <slot folder>, or secrets <slot folder> <server program>'); return 2; }
  requirePack('honuware', 'streams\\slot-mail.mts');
  const stream = readStreamFile(folder);
  if (command === 'start') await startMailpit(stream.slot);
  else if (command === 'stop') stopMailpit(stream.slot);
  else if (command === 'ports') console.log(JSON.stringify({ host: MAIL_HOST, ...mailPorts(stream.slot) }));
  else if (command === 'secrets') {
    if (!program) { console.error('secrets needs the server program: slot-mail.mts secrets <slot folder> <server program>'); return 2; }
    configureMailSecrets(folder, program);
  } else { console.error(`Unknown command '${command}'.`); return 2; }
  return 0;
}
