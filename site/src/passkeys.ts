// A passkey's signature under a sign-off, and what's wrong with one. This PC runs it (core\src\review-site.ts), with its
// own list of passkeys and the address it has for the site: that's the check that counts. The site runs it too, only so
// that a sign-off which would be refused says so at once. node's own crypto, and no packages.
import { createHash, createPublicKey, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type { Answer, Passkey } from './protocol.ts';

const sha256 = (data: string | Buffer): Buffer => createHash('sha256').update(data).digest();

/**
 * What the device signs, in base64url: the kind of answer, the item, the commit, the person and the answer's own id.
 * Each id is dealt with once, so a signature is good for one answer only.
 */
export const challengeFor = (a: Pick<Answer, 'id' | 'item' | 'kind' | 'commit' | 'person'>): string =>
  sha256(JSON.stringify(['review-site answer 1', a.kind, a.item, a.commit, a.person, a.id])).toString('base64url');

/** Without the letters and digits that are read for one another. */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** The short code a passkey is confirmed and removed by, like `K7QF-2M9X`. Another person or another key gives another. */
export function codeOf(p: Pick<Passkey, 'id' | 'person' | 'key'>): string {
  const code = [...sha256(JSON.stringify(['review-site passkey 1', p.person, p.id, p.key])).subarray(0, 8)].map((b) => LETTERS[b % 32]).join('');
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** The public key, when it's of a kind that's asked for: P-256, or RSA of 2048 bits and up (Windows Hello). */
export function usableKey(key: string): KeyObject | null {
  try {
    const k = createPublicKey({ key: Buffer.from(key, 'base64url'), format: 'der', type: 'spki' });
    if (k.asymmetricKeyType === 'ec') return k.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? k : null;
    return k.asymmetricKeyType === 'rsa' && (k.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 ? k : null;
  } catch {
    return null;
  }
}

/** The device was touched, and it checked who touched it (a fingerprint, a face or a PIN). */
const PRESENT_AND_VERIFIED = 0x01 | 0x04;

/** Why this answer isn't signed as it has to be, or nothing when it is. `passkeys` are the confirmed ones, of everyone. */
export function whyNotSigned(a: Answer, passkeys: Passkey[], origin: string): string {
  const { proof } = a;
  if (!proof) return "It came without a passkey's signature, and every sign-off needs one.";
  const passkey = passkeys.find((p) => p.id === proof.passkey);
  if (!passkey) return "The passkey that signed it isn't confirmed on the computer that does the work, or was removed there.";
  if (passkey.person !== a.person) return "The passkey that signed it is someone else's.";
  const clientData = Buffer.from(proof.client, 'base64url');
  const authenticator = Buffer.from(proof.authenticator, 'base64url');
  let client: Record<string, unknown> = {};
  try {
    client = Object(JSON.parse(clientData.toString('utf8')));
  } catch {
    /* then it's for nothing at all, which the next line says */
  }
  if (client.type !== 'webauthn.get' || client.challenge !== challengeFor(a)) return 'What the passkey signed is not this sign-off: it was for another item, another version or another time.';
  // A device's own data: the site's hash (32 bytes), one byte of flags, a count (4), and what a device may add.
  if (client.origin !== origin || client.crossOrigin === true || authenticator.length < 37 || !authenticator.subarray(0, 32).equals(sha256(new URL(origin).hostname))) return "The passkey signed at another site's address.";
  if ((authenticator[32] & PRESENT_AND_VERIFIED) !== PRESENT_AND_VERIFIED) return "The device didn't check that it was you, with a fingerprint, a face or a PIN.";
  const key = usableKey(passkey.key);
  let holds = false;
  try {
    holds = !!key && verify('sha256', Buffer.concat([authenticator, sha256(clientData)]), key, Buffer.from(proof.signature, 'base64url'));
  } catch {
    /* no signature at all */
  }
  return holds ? '' : "The passkey's signature doesn't hold.";
}
