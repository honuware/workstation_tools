// Starts the site from its settings, which are environment variables (setup\setup.sh writes them; SETUP.md says what
// each is). It listens on this machine only: Caddy is what the world reaches.
import fs from 'node:fs';
import path from 'node:path';
import { GITHUB } from './github.ts';
import { BucketStore, FolderStore } from './media.ts';
import type { MediaStore } from './media.ts';
import { createSite } from './server.ts';
import type { SiteOptions } from './server.ts';
import { Store } from './store.ts';

export interface Settings { port: number; data: string; site: Omit<SiteOptions, 'store' | 'media' | 'temp'>; bucket: string; region: string }

/** The settings, or an error that names every one missing or wrong, never a value. */
export function readSettings(env: NodeJS.ProcessEnv): Settings {
  const wrong: string[] = [];
  const need = (name: string, shape: RegExp): string => {
    const value = (env[name] ?? '').trim();
    if (!shape.test(value)) wrong.push(name);
    return value;
  };
  const origin = need('REVIEW_ORIGIN', /^(https:\/\/[a-z0-9.-]+|http:\/\/(localhost|127\.0\.0\.1))(:\d+)?$/);
  const pcTokenHash = need('REVIEW_PC_TOKEN_SHA256', /^[0-9a-f]{64}$/);
  const github = { ...GITHUB, client: need('GITHUB_CLIENT_ID', /^\S+$/), secret: need('GITHUB_CLIENT_SECRET', /^\S+$/) };
  const data = need('REVIEW_DATA', /^.+$/);
  const bucket = (env.REVIEW_BUCKET ?? '').trim();
  const region = bucket ? need('REVIEW_REGION', /^[a-z0-9-]+$/) : '';
  if (bucket && !/^[a-z0-9-]{3,63}$/.test(bucket)) wrong.push('REVIEW_BUCKET');
  const timeZone = (env.REVIEW_TIME_ZONE ?? '').trim() || 'America/Los_Angeles';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    wrong.push('REVIEW_TIME_ZONE');
  }
  const port = Number(env.REVIEW_PORT || 8460);
  if (!Number.isInteger(port) || port < 1 || port > 65535) wrong.push('REVIEW_PORT');
  if (wrong.length) throw new Error(`These settings are missing or can't be used: ${wrong.join(', ')}.`);
  return { port, data, bucket, region, site: { origin, github, pcTokenHash, timeZone } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const s = readSettings(process.env);
  fs.mkdirSync(s.data, { recursive: true });
  const media: MediaStore = s.bucket ? new BucketStore(s.bucket, s.region) : new FolderStore(path.join(s.data, 'media'));
  const temp = path.join(s.data, 'temp');
  // What a stop in the middle of an upload left.
  fs.rmSync(temp, { recursive: true, force: true });
  const store = new Store(path.join(s.data, 'review.db'));
  const server = createSite({ ...s.site, store, media, temp });
  server.listen(s.port, '127.0.0.1', () => console.log(`The review site listens on 127.0.0.1:${s.port} for ${s.site.origin}.`));
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      server.close(() => {
        store.close();
        process.exit(0);
      });
      server.closeIdleConnections();
    });
  }
}
