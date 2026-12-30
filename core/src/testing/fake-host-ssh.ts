// A stand-in for ssh (WST_SSH) for the slot tests, as WST_CLAUDE stands in for claude (cloud.ts's tests have their
// own, fake-ssh.ts; both read `[-o option]... alias command`): it runs the "remote" command here,
// on this machine, as the host note's folder sees it (the cloud design §7: the cloud machine is a second
// scratch folder). It takes ssh's own arguments and the alias, finds the host note with that alias, and
// runs the command words with a clean environment, WST_REMOTE_ROOT naming the host's folder.
//   - `node` is this node; `<root>/workstation_tools/...` is this workstation_tools (the scratch host has no copy).
//   - `true` and `false` answer at once; `git-upload-pack` and `git-receive-pack` are git's (for pushes and fetches).
//   - The RemoteForward isn't needed: "remote" and here are one machine, so the host's 127.0.0.1 is this one's.
//   - `<root>.down` (beside the host's folder) makes the host unreachable: ssh exits 255 at once, and a command
//     already running is stopped and ssh exits 255, as when a spot host is taken back mid-session.
//   - `<root>.broken` holds a text: each command containing it exits 1 with nothing written, the host still answering.
//   - `<root>.linger` drops them too, and leaves a helper behind that holds ssh's output open for 12 s.
//   - `<root>.calls`, when it's there, gets a line for each call: its options and its command.
//   - `<root>.drop` and `<root>.drop-once` drop the connection of the commands containing their text (below).
// git probes GIT_SSH_COMMAND with -G; this answers "not OpenSSH", so git uses the plain `host command` form.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadHosts } from '../hosts.ts';
import { toolsDir } from '../paths.ts';

const VALUE_OPTIONS = new Set('BbcDEeFIiJLlmOopQRSWw'.split(''));

/** The words a POSIX shell would split a plain command into: quotes and backslashes, nothing else. */
export function splitPosix(command: string): string[] {
  const words: string[] = [];
  let word = '';
  let has = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "'") {
      const close = command.indexOf("'", i + 1);
      if (close < 0) throw new Error('an unclosed single quote');
      word += command.slice(i + 1, close);
      i = close;
      has = true;
    } else if (c === '"') {
      for (i++; i < command.length && command[i] !== '"'; i++) {
        if (command[i] === '\\' && '$`"\\\n'.includes(command[i + 1] ?? '')) i++;
        word += command[i];
      }
      if (i >= command.length) throw new Error('an unclosed double quote');
      has = true;
    } else if (c === '\\') {
      word += command[++i] ?? '';
      has = true;
    } else if (/\s/.test(c)) {
      if (has) words.push(word);
      word = '';
      has = false;
    } else if (';&|<>$`()'.includes(c)) {
      throw new Error(`'${c}' outside quotes: the stand-in runs one plain command`);
    } else {
      word += c;
      has = true;
    }
  }
  if (has) words.push(word);
  return words;
}

function main(argv: string[]): void {
  if (argv.includes('-G')) process.exit(1);
  let i = 0;
  while (i < argv.length && argv[i].startsWith('-')) {
    const option = argv[i++];
    if (option.length === 2 && VALUE_OPTIONS.has(option[1])) i++;
  }
  const alias = argv[i];
  const command = argv.slice(i + 1).join(' ');
  const host = loadHosts().find((h) => h.ssh === alias);
  const root = host?.root ?? process.env.WST_FAKE_SSH_ROOT ?? '';
  if (!alias || !root) {
    process.stderr.write(`ssh: Could not resolve hostname ${alias ?? ''}: no host note has this alias\n`);
    process.exit(255);
  }
  if (fs.existsSync(`${root}.calls`)) fs.appendFileSync(`${root}.calls`, `${argv.join(' ')}\n`);
  const down = `${root}.down`;
  if (fs.existsSync(down)) {
    process.stderr.write(`ssh: connect to host ${alias} port 22: Connection timed out\n`);
    process.exit(255);
  }
  // `<root>.drop` holds a text: each command containing it loses its connection (exit 255), as when Session
  // Manager closes one; the host still answers the rest. `<root>.drop-once` does it once, and is then removed.
  for (const [file, once] of [[`${root}.drop`, false], [`${root}.drop-once`, true]] as const) {
    if (!fs.existsSync(file) || !command.includes(fs.readFileSync(file, 'utf8').trim())) continue;
    if (once) fs.rmSync(file, { force: true });
    process.stderr.write(`Connection to ${alias} closed by remote host.\n`);
    process.exit(255);
  }
  const linger = `${root}.linger`;
  if (fs.existsSync(linger) && command.includes(fs.readFileSync(linger, 'utf8').trim())) {
    spawn(process.execPath, ['-e', 'setTimeout(() => {}, 12000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true, windowsHide: true }).unref();
    process.exit(255);
  }
  const broken = `${root}.broken`;
  if (fs.existsSync(broken) && command.includes(fs.readFileSync(broken, 'utf8').trim())) process.exit(1);
  let words: string[];
  try {
    words = splitPosix(command);
  } catch (e) {
    process.stderr.write(`fake-host-ssh: ${(e as Error).message}: ${command}\n`);
    process.exit(127);
  }
  if (!words.length) process.exit(0);
  if (words[0] === 'true') process.exit(0);
  if (words[0] === 'false') process.exit(1);
  const tools = `${root}/workstation_tools`;
  words = words.map((w) => (w === tools || w.startsWith(tools + '/') ? toolsDir() + w.slice(tools.length) : w));
  const git = /^git-(upload-pack|receive-pack|upload-archive)$/.exec(words[0]);
  const [program, ...args] = git ? ['git', git[0].slice(4), ...words.slice(1)] : words[0] === 'node' ? [process.execPath, ...words.slice(1)] : words;

  // The host's own environment: nothing of this machine's folders, run or session.
  const env: NodeJS.ProcessEnv = { ...process.env, WST_REMOTE_ROOT: root };
  for (const k of ['WORKSTATION_WORK_VAULT', 'WORKSTATION_TOOLS_STATE', 'WST_OWNER_CONFIG', 'WORKSTATION_WORKTREE_ROOT', 'WST_WORKFLOW_DIR', 'WST_ITEM', 'WST_STAGE', 'WST_RUN', 'WST_CLAIM', 'WST_FORWARD_PORT', 'WST_FORWARD_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'WST_SSH', 'WST_AWS']) delete env[k];
  const child = spawn(program, args, { cwd: fs.existsSync(root) ? root : os.tmpdir(), env, stdio: 'inherit', windowsHide: true, detached: process.platform !== 'win32' });
  const watch = setInterval(() => {
    if (!fs.existsSync(down)) return;
    clearInterval(watch);
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
    process.stderr.write(`Connection to ${alias} closed by remote host.\n`);
    process.exit(255);
  }, 100);
  child.on('error', (e) => {
    process.stderr.write(`fake-host-ssh: ${e.message}\n`);
    process.exit(127);
  });
  child.on('exit', (code) => {
    clearInterval(watch);
    process.exit(code ?? 255);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main(process.argv.slice(2));
