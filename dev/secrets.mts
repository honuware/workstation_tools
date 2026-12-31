// The environment Visual Studio gives each program, from the app's launch_defaults.local.json
// (its `all.env`, plus the `env` of every target whose pattern matches the program), so `wst dev`
// runs a program in a container with the same settings (plan 6e.4).
//
// The values never appear in a printed command: the container gets `-e NAME` and Docker reads
// the value from the environment of the docker process it's started from. Anything a program
// prints is passed through `redact`, which puts `***` where any of these values appears.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { App } from './apps.mts';

/** Where the database is, from Windows' side: the container's own values replace these. */
export const CONNECTION_KEYS = ['HONUWARE_DB_HOST', 'HONUWARE_DB_PORT', 'HONUWARE_DB_SSLMODE', 'KNOTTYYOGA_DB_HOST', 'KNOTTYYOGA_DB_PORT', 'KNOTTYYOGA_DB_SSLMODE'];

export function launchDefaultsPath(repoFolder: string, app: App): string {
  return join(repoFolder, 'server', app.serverFolder, 'launch_defaults.local.json');
}

interface LaunchDefaults { all?: { env?: Record<string, unknown> }; targets?: Record<string, { env?: Record<string, unknown> } | unknown> }

/** `*database_helper.exe*` against `knottyyoga_database_helper.exe`: `*` is any run of characters. */
export function targetMatches(pattern: string, program: string): boolean {
  const regex = new RegExp('^' + pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
  return regex.test(`${program}.exe`) || regex.test(program);
}

/** The env Visual Studio would give `program`, without the connection settings (the container has its own). */
export function programEnvironment(defaults: LaunchDefaults, program: string): Record<string, string> {
  const env: Record<string, string> = {};
  const add = (block: Record<string, unknown> | undefined) => {
    for (const [key, value] of Object.entries(block ?? {})) {
      if (CONNECTION_KEYS.includes(key) || typeof value !== 'string') continue;
      env[key] = value;
    }
  };
  add(defaults.all?.env);
  for (const [pattern, target] of Object.entries(defaults.targets ?? {})) {
    if (pattern.startsWith('_') || !target || typeof target !== 'object') continue;
    if (targetMatches(pattern, program)) add((target as { env?: Record<string, unknown> }).env);
  }
  return env;
}

export function readLaunchDefaults(path: string): LaunchDefaults {
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, '')) as LaunchDefaults;
}

/** The app's test keys (apps.json `testKeys`), read from its own code: each secret's name and value. Throws, naming the secret and the file, when one isn't there. */
export function readTestKeys(repoFolder: string, app: App): Record<string, string> {
  if (!app.testKeys) return {};
  const path = join(repoFolder, 'server', app.serverFolder, app.testKeys.file);
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const keys: Record<string, string> = {};
  for (const [name, pattern] of Object.entries(app.testKeys.secrets)) {
    const value = new RegExp(pattern).exec(text)?.[1];
    if (!value) throw new Error(`No value for ${name} in ${path}, so the new database would have no card form. Nothing was changed. Where it's written is ${app.name}'s testKeys in packs\\honuware\\apps.json.`);
    keys[name] = value;
  }
  return keys;
}

export const SECRET_KEY = /PASSWORD|SECRET|TOKEN|_KEY$/i;

/** The values to hide: every password, secret, token or key, except one that's also a plain setting's value (the local database's `docker` user and password). */
export function secretValues(env: Record<string, string>): string[] {
  const plain = new Set(Object.entries(env).filter(([key]) => !SECRET_KEY.test(key)).map(([, value]) => value));
  return Object.entries(env).filter(([key, value]) => SECRET_KEY.test(key) && value && !plain.has(value)).map(([, value]) => value);
}

/** Replaces every secret value in `text` with `***` (values under 4 characters are left: `1`, `true`). */
export function redact(text: string, secrets: Iterable<string>): string {
  let out = text;
  const values = [...new Set([...secrets].filter((value) => value.length >= 4))].sort((a, b) => b.length - a.length);
  for (const value of values) out = out.split(value).join('***');
  return out;
}
