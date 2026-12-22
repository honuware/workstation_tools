// A stand-in for ssh-keygen (WST_SSH_KEYGEN), for cloud.test.ts: writes a pretend private key and
// a real-shaped ed25519 public key line (its blob in SSH's wire format, so fingerprints work).
import crypto from 'node:crypto';
import fs from 'node:fs';

function main(): void {
  const argv = process.argv.slice(2);
  const file = argv[argv.indexOf('-f') + 1];
  const comment = argv[argv.indexOf('-C') + 1] ?? '';
  const part = (b: Buffer): Buffer => Buffer.concat([Buffer.from([0, 0, 0, b.length]), b]);
  const blob = Buffer.concat([part(Buffer.from('ssh-ed25519')), part(crypto.randomBytes(32))]);
  fs.writeFileSync(file, '-----BEGIN OPENSSH PRIVATE KEY-----\nTHE-STAND-IN-PRIVATE-KEY\n-----END OPENSSH PRIVATE KEY-----\n');
  fs.writeFileSync(`${file}.pub`, `ssh-ed25519 ${blob.toString('base64')} ${comment}\n`);
}

if (process.argv[1]?.endsWith('fake-keygen.ts')) main();
