// A phone or PC with a passkey, as far as the review website and this PC can tell: it signs what a real one signs. What
// it signs with, for which address, and whether it checked the person can each be made wrong, for the refusals.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type { Passkey, Proof } from '../../../site/src/protocol.ts';

const sha256 = (data: string | Buffer): Buffer => createHash('sha256').update(data).digest();

export interface Wrong { origin?: string; type?: string; verified?: boolean; crossOrigin?: boolean; host?: string; short?: boolean }

export class StandInDevice {
  readonly passkey: Passkey;
  private secret: KeyObject;

  constructor(person: number, name = 'Phone', kind: 'ec' | 'rsa' = 'ec') {
    const made = kind === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('rsa', { modulusLength: 2048 });
    this.secret = made.privateKey;
    const key = made.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
    this.passkey = { id: randomBytes(16).toString('base64url'), person, key, name, at: '2026-12-26T17:00:00.000Z' };
  }

  /** Signs the challenge on a page of `origin`, as `navigator.credentials.get` does. */
  sign(challenge: string, origin: string, wrong: Wrong = {}): Proof {
    const client = Buffer.from(JSON.stringify({ type: wrong.type ?? 'webauthn.get', challenge, origin: wrong.origin ?? origin, crossOrigin: wrong.crossOrigin ?? false }));
    const authenticator = Buffer.concat([sha256(wrong.host ?? new URL(origin).hostname), Buffer.from([wrong.verified === false ? 0x01 : 0x05]), Buffer.alloc(wrong.short ? 3 : 4)]);
    const signature = sign('sha256', Buffer.concat([authenticator, sha256(client)]), this.secret);
    return { passkey: this.passkey.id, client: client.toString('base64url'), authenticator: authenticator.toString('base64url'), signature: signature.toString('base64url') };
  }
}
