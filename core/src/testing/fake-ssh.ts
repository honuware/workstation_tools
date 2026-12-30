// A stand-in for ssh (WST_SSH, and git's GIT_SSH_COMMAND), for cloud.test.ts. Each host is a folder
// FAKE_CLOUD\<alias> that plays /home/ubuntu. It runs what cloudSetup sends: `true`, the copy of
// setup.sh, git's receive-pack (for real, into the host's folder) and setup.sh itself (only logged:
// its own tests are in setup.test.ts). Every call is appended to FAKE_SSH_LOG. A file
// `setup.sh install` names the slots it adds as the real one does, from the clones in the host's folder;
// with none missing and FAKE_AT_WORK set, it says that is at work there. A file
// `setup.sh check` prints FAKE_CHECK. With FAKE_NEEDS_KEY=1 a host refuses `true` until it was given a key. A file
// FAKE_CLOUD\<alias>.down holding a number N makes the next N calls fail as a lost host does (255).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function main(): void {
  const argv = process.argv.slice(2);
  let i = 0;
  while (i < argv.length && argv[i].startsWith('-')) i += ['-o', '-p', '-i', '-l', '-F'].includes(argv[i]) ? 2 : 1;
  const host = argv[i];
  const command = argv.slice(i + 1).join(' ');
  const cloud = process.env.FAKE_CLOUD!;
  const root = path.join(cloud, host);
  const remote = (p: string): string => path.join(root, p.replace(/^'|'$/g, '').replace(/^~\/?/, '').replace(/^\/home\/ubuntu\/?/, ''));
  const stdin = /cat >|^bash /.test(command) ? fs.readFileSync(0, 'utf8') : '';
  fs.appendFileSync(process.env.FAKE_SSH_LOG!, JSON.stringify({ host, command, options: argv.slice(0, i), stdinBytes: stdin.length }) + '\n');

  const down = path.join(cloud, `${host}.down`);
  if (fs.existsSync(down)) {
    const left = Number(fs.readFileSync(down, 'utf8')) - 1;
    if (left > 0) fs.writeFileSync(down, String(left));
    else fs.rmSync(down);
    fs.writeSync(2, 'Connection closed by UNKNOWN port 65535\n');
    process.exit(255);
  }
  const keys = path.join(root, '.ssh', 'authorized_keys');
  if (command === 'true') process.exit(process.env.FAKE_NEEDS_KEY === '1' && !fs.existsSync(keys) ? 255 : 0);
  // hostAdd's key: the command itself is a shell's, so only the line it adds is taken from it.
  const key = command.match(/ echo '([^']+)' >> ~\/\.ssh\/authorized_keys/);
  if (key) {
    if (process.env.FAKE_WRONG_PASSWORD === '1') process.exit(255);
    fs.mkdirSync(path.dirname(keys), { recursive: true });
    fs.appendFileSync(keys, key[1] + '\n');
    process.exit(0);
  }
  if (/setup\.sh check /.test(command)) {
    fs.writeSync(1, process.env.FAKE_CHECK ?? '');
    process.exit(0);
  }
  const pack = command.match(/^(git-receive-pack|git-upload-pack) (.+)$/);
  if (pack) {
    const r = spawnSync('git', [pack[1].slice(4), remote(pack[2])], { stdio: 'inherit' });
    process.exit(r.status ?? 1);
  }
  const copy = command.match(/^mkdir -p (\S+) && cat > (\S+)$/);
  if (copy) {
    fs.mkdirSync(remote(copy[1]), { recursive: true });
    fs.writeFileSync(remote(copy[2]), stdin);
    process.exit(0);
  }
  if (/^bash ~\/wst-setup\/setup\.sh /.test(command)) {
    fs.writeSync(1, `(the stand-in ran: ${command})\n`);
    fs.writeSync(2, `== progress of setup.sh ${command.split(' ')[2]}\n`);
    const slots = command.includes('setup.sh install ') ? [...command.matchAll(/--slot '([^']+)'/g)].map((m) => m[1]) : [];
    const missing = slots.filter((slot) => {
      const git = path.join(root, slot, '.git');
      return !fs.existsSync(git) || fs.existsSync(path.join(git, 'wst-not-warm')) || spawnSync('git', ['-C', path.join(root, slot), 'rev-parse', '--verify', '--quiet', 'HEAD']).status !== 0;
    });
    if (missing.length < slots.length) for (const slot of missing) fs.writeSync(1, `adding ${slot}\n`);
    if (slots.length && !missing.length && process.env.FAKE_AT_WORK) fs.writeSync(1, `at work: ${process.env.FAKE_AT_WORK}\n`);
    process.exit(Number(process.env.FAKE_SETUP_CODE ?? 0));
  }
  fs.writeSync(2, `fake-ssh: no such command here: ${command}\n`);
  process.exit(127);
}

if (process.argv[1]?.endsWith('fake-ssh.ts')) main();
