// Where recordings and screenshots live, behind one small interface: a private S3 bucket, or a folder on this
// machine for the tests and a site run by hand. A file is only ever reached through a link that stops working soon.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MEDIA_NAME, MEDIA_TYPES } from './protocol.ts';

export interface MediaStore {
  /** Keeps the file at `from` under `name`. */
  put(name: string, from: string): Promise<void>;
  remove(name: string): Promise<void>;
  /** An address that shows the file for `seconds`, and then doesn't. */
  link(name: string, seconds: number): Promise<string>;
  /** Where its links go, when that's another site: the pages' content policy lets pictures come from there. */
  readonly origin: string;
}

export const typeOf = (name: string): string => MEDIA_TYPES[name.slice(name.lastIndexOf('.') + 1)] ?? 'application/octet-stream';

// ---------------------------------------------------------------- a folder

export const FILES = '/files/';

/** The stand-in for the bucket: its links are this site's own, signed with a key made at each start. */
export class FolderStore implements MediaStore {
  readonly origin = '';
  private folder: string;
  private key = randomBytes(32);

  constructor(folder: string) {
    this.folder = folder;
    fs.mkdirSync(folder, { recursive: true });
  }

  private file(name: string): string {
    if (!MEDIA_NAME.test(name)) throw new Error('Not the name of a file here.');
    return path.join(this.folder, name);
  }

  private sign(name: string, until: string): Buffer {
    return createHmac('sha256', this.key).update(`${name}\n${until}`).digest();
  }

  async put(name: string, from: string): Promise<void> {
    await fs.promises.copyFile(from, this.file(name));
  }

  async remove(name: string): Promise<void> {
    await fs.promises.rm(this.file(name), { force: true });
  }

  async link(name: string, seconds: number): Promise<string> {
    const until = String(Math.floor(Date.now() / 1000) + seconds);
    return `${FILES}${name}?until=${until}&signature=${this.sign(name, until).toString('hex')}`;
  }

  /** The file a link names, or '' when the link isn't one of ours, or has stopped working. */
  open(name: string, query: URLSearchParams): string {
    const until = query.get('until') ?? '';
    if (!MEDIA_NAME.test(name) || !/^\d{1,12}$/.test(until) || Number(until) * 1000 < Date.now()) return '';
    const given = Buffer.from(query.get('signature') ?? '', 'hex');
    const right = this.sign(name, until);
    if (given.length !== right.length || !timingSafeEqual(given, right)) return '';
    return fs.existsSync(this.file(name)) ? this.file(name) : '';
  }
}

// ---------------------------------------------------------------- S3

export interface Credentials { id: string; secret: string; session: string; until: number }

const mac = (key: Buffer | string, text: string): Buffer => createHmac('sha256', key).update(text).digest();
const encode = (text: string): string => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** A signed S3 address (AWS Signature Version 4, in the query): one method on one key, until `seconds` from `at`. */
export function signedAddress(o: { method: string; host: string; region: string; key: string; seconds: number; at: Date; credentials: Pick<Credentials, 'id' | 'secret' | 'session'> }): string {
  const time = o.at.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = time.slice(0, 8);
  const scope = `${day}/${o.region}/s3/aws4_request`;
  const query = Object.entries({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${o.credentials.id}/${scope}`,
    'X-Amz-Date': time,
    'X-Amz-Expires': String(o.seconds),
    ...(o.credentials.session ? { 'X-Amz-Security-Token': o.credentials.session } : {}),
    'X-Amz-SignedHeaders': 'host',
  }).map(([k, v]) => `${encode(k)}=${encode(v)}`).sort().join('&');
  const place = `/${o.key.split('/').map(encode).join('/')}`;
  const request = [o.method, place, query, `host:${o.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', time, scope, createHash('sha256').update(request).digest('hex')].join('\n');
  const key = mac(mac(mac(mac(`AWS4${o.credentials.secret}`, day), o.region), 's3'), 'aws4_request');
  return `https://${o.host}${place}?${query}&X-Amz-Signature=${mac(key, toSign).toString('hex')}`;
}

const METADATA = 'http://169.254.169.254/latest';

/** The instance's own role, from its metadata service (version 2): no key is written down anywhere on the machine. */
export function instanceRole(fetcher: typeof fetch = fetch): () => Promise<Credentials> {
  let known: Credentials | null = null;
  return async () => {
    // A link lasts no longer than what signed it.
    if (known && known.until - Date.now() > 20 * 60_000) return known;
    const ask = async (route: string, init: RequestInit): Promise<string> => {
      const r = await fetcher(`${METADATA}${route}`, { ...init, signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`The instance's metadata answered ${r.status} for ${route}.`);
      return r.text();
    };
    const token = await ask('/api/token', { method: 'PUT', headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '300' } });
    const headers = { 'X-aws-ec2-metadata-token': token };
    const role = (await ask('/meta-data/iam/security-credentials/', { headers })).split('\n')[0].trim();
    const c = JSON.parse(await ask(`/meta-data/iam/security-credentials/${role}`, { headers }));
    known = { id: String(c.AccessKeyId), secret: String(c.SecretAccessKey), session: String(c.Token), until: Date.parse(c.Expiration) };
    return known;
  };
}

export class BucketStore implements MediaStore {
  readonly origin: string;
  private host: string;
  private region: string;
  private credentials: () => Promise<Credentials>;
  private fetcher: typeof fetch;

  constructor(bucket: string, region: string, credentials: () => Promise<Credentials> = instanceRole(), fetcher: typeof fetch = fetch) {
    this.host = `${bucket}.s3.${region}.amazonaws.com`;
    this.origin = `https://${this.host}`;
    this.region = region;
    this.credentials = credentials;
    this.fetcher = fetcher;
  }

  private async address(method: string, name: string, seconds: number): Promise<string> {
    if (!MEDIA_NAME.test(name)) throw new Error('Not the name of a file here.');
    return signedAddress({ method, host: this.host, region: this.region, key: `media/${name}`, seconds, at: new Date(), credentials: await this.credentials() });
  }

  private async ask(method: string, name: string, body?: Blob): Promise<void> {
    const r = await this.fetcher(await this.address(method, name, 300), { method, body, headers: body ? { 'Content-Type': typeOf(name) } : {}, signal: AbortSignal.timeout(280_000) });
    if (!r.ok) throw new Error(`The bucket answered ${r.status} to ${method} ${name}.`);
  }

  async put(name: string, from: string): Promise<void> {
    await this.ask('PUT', name, await fs.openAsBlob(from, { type: typeOf(name) }));
  }

  async remove(name: string): Promise<void> {
    await this.ask('DELETE', name);
  }

  link(name: string, seconds: number): Promise<string> {
    return this.address('GET', name, seconds);
  }
}
